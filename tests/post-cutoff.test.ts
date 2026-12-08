import { env } from 'cloudflare:workers'
import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test'
import { beforeAll, describe, expect, it } from 'vitest'

import worker from '../worker/index.ts'
import { applyAppSchema } from './helpers/schema.ts'
import { seedSmtpTestConfig } from './helpers/auth.ts'

const BASE = 'http://foodwho.local'
const IncomingRequest = Request<unknown, IncomingRequestCfProperties>

let aliceCookie = ''
let bobCookie = ''
let carolCookie = ''

async function call(cookie: string, method: string, path: string, body?: unknown) {
  const request = new IncomingRequest(`${BASE}${path}`, {
    method,
    headers: {
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      ...(cookie ? { cookie } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const ctx = createExecutionContext()
  const response = await worker.fetch(request, env, ctx)
  await waitOnExecutionContext(ctx)
  return response
}

async function login(email: string): Promise<string> {
  const start = await call('', 'POST', '/api/auth/sign-in/magic-link', {
    email,
    callbackURL: '/',
    newUserCallbackURL: '/welcome',
  })
  if (start.status !== 200) throw new Error(`sign-in failed: ${start.status}`)
  const row = await env.DB.prepare(
    `SELECT identifier FROM verification WHERE identifier LIKE 'magic-link:%' ORDER BY createdAt DESC LIMIT 1`,
  ).first<{ identifier: string }>()
  const token = row!.identifier.slice('magic-link:'.length)
  const verify = await call('', 'GET', `/api/auth/magic-link/verify?token=${token}`)
  const cookies = verify.headers.getSetCookie()
  return cookies.map((c) => c.split(';')[0]).join('; ')
}

beforeAll(async () => {
  await applyAppSchema()
  await seedSmtpTestConfig(env)
  aliceCookie = await login('alice-cutoff@example.com')
  bobCookie = await login('bob-cutoff@example.com')
  carolCookie = await login('carol-cutoff@example.com')
})

describe('POST /api/posts/:id/cutoff & Beta version health', () => {
  it('exposes Beta version metadata on GET /api/health', async () => {
    const res = await call('', 'GET', '/api/health')
    expect(res.status).toBe(200)
    const body = await res.json<{ ok: boolean; version: string; stage: string }>()
    expect(body.ok).toBe(true)
    expect(body.version).toBe('0.7.0-beta')
    expect(body.stage).toBe('beta')
  })

  it('lets host extend, close early, reopen, and set custom cutoff; blocks non-authors & invalid times', async () => {
    const initialCutoff = Date.now() + 20 * 60_000
    const created = await call(aliceCookie, 'POST', '/api/posts', {
      kind: 'offer',
      body: 'Going to 50Lan for drinks',
      storeName: '50嵐',
      cutoffAt: initialCutoff,
      scope: 'open',
    })
    expect(created.status).toBe(201)
    const { id: postId } = await created.json<{ id: string }>()

    // Bob joins the open offer
    const join1 = await call(bobCookie, 'POST', `/api/posts/${postId}/join`, {
      itemText: '四季春珍波椰',
      qty: 1,
    })
    expect(join1.status).toBe(200)

    // Runner's /api/orders/mine includes cutoff_at and is_author=true
    const mineRes = await call(aliceCookie, 'GET', '/api/orders/mine')
    expect(mineRes.status).toBe(200)
    const mine = await mineRes.json<{
      runner: Array<{ post: { id: string; cutoff_at: number | null; is_author: boolean } | null }>
    }>()
    const myOrder = mine.runner.find((o) => o.post?.id === postId)
    expect(myOrder?.post?.cutoff_at).toBe(initialCutoff)
    expect(myOrder?.post?.is_author).toBe(true)

    // Non-author gets 403
    const forbid = await call(bobCookie, 'POST', `/api/posts/${postId}/cutoff`, {
      action: 'extend',
      addMinutes: 15,
    })
    expect(forbid.status).toBe(403)
    expect((await forbid.json<{ error: string }>()).error).toBe('only_author')

    // Host extends +30m while open
    const ext = await call(aliceCookie, 'POST', `/api/posts/${postId}/cutoff`, {
      action: 'extend',
      addMinutes: 30,
    })
    expect(ext.status).toBe(200)
    const extBody = await ext.json<{ ok: boolean; status: string; cutoff_at: number; reopened: boolean }>()
    expect(extBody.ok).toBe(true)
    expect(extBody.status).toBe('open')
    expect(extBody.reopened).toBe(false)
    expect(extBody.cutoff_at).toBe(initialCutoff + 30 * 60_000)

    // Host closes early
    const closeEarly = await call(aliceCookie, 'POST', `/api/posts/${postId}/cutoff`, {
      action: 'close_early',
    })
    expect(closeEarly.status).toBe(200)
    const closedRow = await env.DB.prepare('SELECT status, closed_at FROM posts WHERE id = ?')
      .bind(postId)
      .first<{ status: string; closed_at: number | null }>()
    expect(closedRow?.status).toBe('closed')
    expect(closedRow?.closed_at).not.toBeNull()

    // Carol cannot join while closed
    const joinClosed = await call(carolCookie, 'POST', `/api/posts/${postId}/join`, {
      itemText: '波霸奶茶',
      qty: 1,
    })
    expect(joinClosed.status).toBe(410)

    // Bob's already accepted order stays accepted
    const bobOrder = await env.DB.prepare('SELECT status FROM orders WHERE post_id = ?')
      .bind(postId)
      .first<{ status: string }>()
    expect(bobOrder?.status).toBe('accepted')

    // Host extends +15m on closed post -> reopens!
    const reopen = await call(aliceCookie, 'POST', `/api/posts/${postId}/cutoff`, {
      action: 'extend',
      addMinutes: 15,
    })
    expect(reopen.status).toBe(200)
    const reopenBody = await reopen.json<{ ok: boolean; status: string; cutoff_at: number; reopened: boolean }>()
    expect(reopenBody.status).toBe('open')
    expect(reopenBody.reopened).toBe(true)
    expect(reopenBody.cutoff_at).toBeGreaterThan(Date.now())

    // Carol can now join the reopened post!
    const joinReopened = await call(carolCookie, 'POST', `/api/posts/${postId}/join`, {
      itemText: '波霸奶茶',
      qty: 1,
    })
    expect(joinReopened.status).toBe(200)

    // Custom time validation: past fails 400, >7d fails 400, valid future succeeds
    const pastRes = await call(aliceCookie, 'POST', `/api/posts/${postId}/cutoff`, {
      action: 'set',
      cutoffAt: Date.now() - 60_000,
    })
    expect(pastRes.status).toBe(400)
    expect((await pastRes.json<{ error: string }>()).error).toBe('cutoff_must_be_future')

    const farRes = await call(aliceCookie, 'POST', `/api/posts/${postId}/cutoff`, {
      action: 'set',
      cutoffAt: Date.now() + 9 * 24 * 60 * 60_000,
    })
    expect(farRes.status).toBe(400)
    expect((await farRes.json<{ error: string }>()).error).toBe('cutoff_too_far')

    const customTarget = Date.now() + 3 * 60 * 60_000
    const setRes = await call(aliceCookie, 'POST', `/api/posts/${postId}/cutoff`, {
      action: 'set',
      cutoffAt: customTarget,
    })
    expect(setRes.status).toBe(200)
    expect((await setRes.json<{ cutoff_at: number }>()).cutoff_at).toBe(customTarget)

    // Cancelled post cannot be extended
    const cancelRes = await call(aliceCookie, 'POST', `/api/posts/${postId}/cancel`, {})
    expect(cancelRes.status).toBe(200)
    const afterCancel = await call(aliceCookie, 'POST', `/api/posts/${postId}/cutoff`, {
      action: 'extend',
      addMinutes: 15,
    })
    expect(afterCancel.status).toBe(409)
    expect((await afterCancel.json<{ error: string }>()).error).toBe('invalid_state')
  })
})
