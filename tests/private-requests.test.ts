import { env } from 'cloudflare:workers'
import {
  createExecutionContext,
  waitOnExecutionContext,
} from 'cloudflare:test'
import { beforeAll, describe, expect, it } from 'vitest'

import worker from '../worker/index.ts'
import { applyAppSchema } from './helpers/schema.ts'
import { seedSmtpTestConfig } from './helpers/auth.ts'

const BASE = 'http://foodwho.local'
const IncomingRequest = Request<unknown, IncomingRequestCfProperties>

async function call(
  cookie: string,
  method: string,
  path: string,
  body?: unknown,
  headers?: Record<string, string>,
) {
  const request = new IncomingRequest(`${BASE}${path}`, {
    method,
    headers: {
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      ...(cookie ? { cookie } : {}),
      ...(headers ?? {}),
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

async function userId(email: string): Promise<string> {
  const u = await env.DB.prepare('SELECT id FROM user WHERE email = ?')
    .bind(email)
    .first<{ id: string }>()
  return u!.id
}

async function resetMagicLimits(): Promise<void> {
  await env.DB.prepare("DELETE FROM rate_limit_bucket WHERE id LIKE 'magic:%'").run()
}
async function resetPrivateLimits(): Promise<void> {
  await env.DB.prepare("DELETE FROM rate_limit_bucket WHERE id LIKE 'private:%'").run()
}

beforeAll(async () => {
  await applyAppSchema()
  await seedSmtpTestConfig(env)
})

describe('private request creation', () => {
  it('ask_buy creates a pending request and notifies the target', async () => {
    await resetMagicLimits()
    const alice = await login('alice-pr@example.com')
    const bob = await login('bob-pr@example.com')
    const bobId = await userId('bob-pr@example.com')

    const res = await call(alice, 'POST', '/api/private-requests', {
      toUserId: bobId,
      kind: 'ask_buy',
      body: '幫我帶一份雞腿飯，跑腿費 30',
      feeOffered: 30,
    })
    expect(res.status).toBe(201)
    const { id, status } = (await res.json()) as { id: string; status: string }
    expect(status).toBe('pending')

    // Target sees it in inbox.
    const inbox = await call(bob, 'GET', '/api/private-requests/inbox')
    const data = (await inbox.json()) as { requests: { id: string; from_name: string }[] }
    expect(data.requests.some((r) => r.id === id)).toBe(true)

    // Target got an in-app notification.
    const notifs = await call(bob, 'GET', '/api/notifications')
    const nd = (await notifs.json()) as { notifications: { kind: string }[] }
    expect(nd.notifications.some((n) => n.kind === 'private_request')).toBe(true)
  })

  it('cannot request yourself', async () => {
    const alice = await login('alice-pr2@example.com')
    const aliceId = await userId('alice-pr2@example.com')
    const res = await call(alice, 'POST', '/api/private-requests', {
      toUserId: aliceId,
      kind: 'ask_buy',
      body: '自己請求自己',
    })
    expect(res.status).toBe(400)
  })

  it('duplicate pending request within 24h is rejected', async () => {
    await resetMagicLimits()
    const a = await login('dup-a@example.com')
    const b = await login('dup-b@example.com')
    const bId = await userId('dup-b@example.com')
    const body = '重複請求測試內容'
    const first = await call(a, 'POST', '/api/private-requests', {
      toUserId: bId,
      kind: 'ask_buy',
      body,
    })
    expect(first.status).toBe(201)
    const second = await call(a, 'POST', '/api/private-requests', {
      toUserId: bId,
      kind: 'ask_buy',
      body,
    })
    expect(second.status).toBe(409)
  })

  it('blocked pair cannot send', async () => {
    await resetMagicLimits()
    const a = await login('blk-a@example.com')
    const b = await login('blk-b@example.com')
    const bId = await userId('blk-b@example.com')
    // A blocks B.
    await call(a, 'POST', '/api/guardrails/blocks', { userId: bId })
    const res = await call(a, 'POST', '/api/private-requests', {
      toUserId: bId,
      kind: 'ask_buy',
      body: '被封鎖的測試',
    })
    expect(res.status).toBe(403)
  })
})

describe('private request lifecycle', () => {
  async function seedRequest(body = '生命周期測試') {
    await resetMagicLimits()
    const stamp = Date.now() // one timestamp: login + userId must agree
    const from = await login(`life-from-${stamp}@example.com`)
    const to = await login(`life-to-${stamp}@example.com`)
    const toId = await userId(`life-to-${stamp}@example.com`)
    const res = await call(from, 'POST', '/api/private-requests', {
      toUserId: toId,
      kind: 'ask_buy',
      body,
    })
    const { id } = (await res.json()) as { id: string }
    return { from, to, id }
  }

  it('target accepts -> accepted, sender notified', async () => {
    const { from, to, id } = await seedRequest()
    const res = await call(to, 'POST', `/api/private-requests/${id}/accept`)
    expect(res.status).toBe(200)
    const data = (await res.json()) as { status: string }
    expect(data.status).toBe('accepted')

    const notifs = await call(from, 'GET', '/api/notifications')
    const nd = (await notifs.json()) as { notifications: { kind: string }[] }
    expect(nd.notifications.some((n) => n.kind === 'private_request_accepted')).toBe(true)
  })

  it('target declines -> declined', async () => {
    const { from, to, id } = await seedRequest()
    const res = await call(to, 'POST', `/api/private-requests/${id}/decline`)
    expect(res.status).toBe(200)
    const data = (await res.json()) as { status: string }
    expect(data.status).toBe('declined')
  })

  it('sender cancels -> cancelled', async () => {
    const { from, id } = await seedRequest()
    const res = await call(from, 'POST', `/api/private-requests/${id}/cancel`)
    expect(res.status).toBe(200)
    const data = (await res.json()) as { status: string }
    expect(data.status).toBe('cancelled')
  })

  it('non-target cannot accept (409)', async () => {
    const { from, id } = await seedRequest()
    const stranger = await login(`stranger-${Date.now()}@example.com`)
    const res = await call(stranger, 'POST', `/api/private-requests/${id}/accept`)
    expect(res.status).toBe(409)
  })

  it('already-responded request cannot be acted on again (409)', async () => {
    const { to, id } = await seedRequest()
    const first = await call(to, 'POST', `/api/private-requests/${id}/accept`)
    expect(first.status).toBe(200)
    const second = await call(to, 'POST', `/api/private-requests/${id}/accept`)
    expect(second.status).toBe(409)
  })

  it('expired pending request flips lazily on read', async () => {
    const { to, id } = await seedRequest()
    // Force-expire: set expires_at in the past.
    await env.DB.prepare('UPDATE private_requests SET expires_at = ? WHERE id = ?')
      .bind(Date.now() - 1000, id)
      .run()
    const inbox = await call(to, 'GET', '/api/private-requests/inbox')
    const data = (await inbox.json()) as { requests: { id: string; status: string }[] }
    const row = data.requests.find((r) => r.id === id)
    expect(row?.status).toBe('expired')
  })
})

describe('private request -> order integration (plan D4)', () => {
  async function seedPair(tag: string) {
    await resetMagicLimits()
    const stamp = Date.now()
    const from = await login(`oi-from-${tag}-${stamp}@example.com`)
    const to = await login(`oi-to-${tag}-${stamp}@example.com`)
    return {
      from,
      to,
      fromId: await userId(`oi-from-${tag}-${stamp}@example.com`),
      toId: await userId(`oi-to-${tag}-${stamp}@example.com`),
    }
  }

  it('accepting an ask_buy creates an order (buyer=sender, runner=target)', async () => {
    const { from, to, fromId, toId } = await seedPair('ask')
    const create = await call(from, 'POST', '/api/private-requests', {
      toUserId: toId,
      kind: 'ask_buy',
      body: '幫我帶一份雞腿飯',
      feeOffered: 30,
    })
    const { id: reqId } = (await create.json()) as { id: string }
    const accept = await call(to, 'POST', `/api/private-requests/${reqId}/accept`)
    expect(accept.status).toBe(200)
    const { orderId } = (await accept.json()) as { orderId: string }
    expect(orderId).toBeTruthy()

    const order = await env.DB.prepare(
      'SELECT post_id, private_request_id, source, buyer_id, runner_id, status, fee_amount FROM orders WHERE id = ?',
    )
      .bind(orderId)
      .first<{
        post_id: string | null
        private_request_id: string | null
        source: string
        buyer_id: string
        runner_id: string
        status: string
        fee_amount: number
      }>()
    expect(order?.post_id).toBeNull()
    expect(order?.private_request_id).toBe(reqId)
    expect(order?.source).toBe('private_request')
    expect(order?.buyer_id).toBe(fromId) // ask_buy: sender is buyer
    expect(order?.runner_id).toBe(toId) // ask_buy: target is runner
    expect(order?.status).toBe('accepted')
    expect(order?.fee_amount).toBe(30)
  })

  it('accepting an offer_run creates an order (runner=sender, buyer=target)', async () => {
    const { from, to, fromId, toId } = await seedPair('offer')
    const create = await call(from, 'POST', '/api/private-requests', {
      toUserId: toId,
      kind: 'offer_run',
      body: '我要去買午餐，你要不要一起',
    })
    const { id: reqId } = (await create.json()) as { id: string }
    const accept = await call(to, 'POST', `/api/private-requests/${reqId}/accept`)
    const { orderId } = (await accept.json()) as { orderId: string }
    const order = await env.DB.prepare(
      'SELECT buyer_id, runner_id, source FROM orders WHERE id = ?',
    )
      .bind(orderId)
      .first<{ buyer_id: string; runner_id: string; source: string }>()
    expect(order?.runner_id).toBe(fromId) // offer_run: sender is runner
    expect(order?.buyer_id).toBe(toId) // offer_run: target is buyer
    expect(order?.source).toBe('private_request')
  })
})
