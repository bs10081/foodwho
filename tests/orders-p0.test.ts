import { env } from 'cloudflare:workers'
import {
  createExecutionContext,
  waitOnExecutionContext,
} from 'cloudflare:test'
import { beforeAll, describe, expect, it } from 'vitest'

import worker from '../worker/index.ts'
import { applyAppSchema } from './helpers/schema.ts'
import { seedSmtpTestConfig } from './helpers/auth.ts'

// P0 (Beta hotfix) contract tests - the counterexamples RegChien approved
// on 2026-11-01:
//  1. a REQUEST post's author (the buyer) may only cancel before buying;
//     the OFFER group host keeps the wide authority, and its pre-buying
//     cancel is an explicit DECLINE (event + notification).
//  2. a buyer declined by the group host cannot rejoin the same run.
//  4. terms consent API (0011 user_prefs.terms_accepted_at).
//  5. terminal orders no longer expose pickup_point_name.

const BASE = 'http://foodwho.test'
const IncomingRequest = Request<unknown, IncomingRequestCfProperties>

let annaCookie = ''
let benCookie = ''
let caraCookie = ''
let danCookie = ''
let annaId = ''
let benId = ''
let caraId = ''

async function call(
  cookie: string,
  method: string,
  path: string,
  body?: unknown,
) {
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

async function login(email: string): Promise<{ cookie: string; id: string }> {
  const start = await call('', 'POST', '/api/auth/sign-in/magic-link', {
    email,
    callbackURL: '/',
  })
  if (start.status !== 200) throw new Error(`sign-in failed: ${start.status}`)
  const row = await env.DB.prepare(
    `SELECT identifier FROM verification WHERE identifier LIKE 'magic-link:%' ORDER BY createdAt DESC LIMIT 1`,
  )
    .first<{ identifier: string }>()
  const token = row!.identifier.slice('magic-link:'.length)
  const verify = await call('', 'GET', `/api/auth/magic-link/verify?token=${token}`)
  const cookie = verify.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ')
  const user = await env.DB.prepare('SELECT id FROM user WHERE email = ?')
    .bind(email)
    .first<{ id: string }>()
  return { cookie, id: user!.id }
}

async function insertPost(p: {
  id: string
  kind: 'request' | 'offer'
  authorId: string
  status?: string
  cutoffAt?: number | null
  feeOffered?: number | null
  pickupPointId?: string | null
}) {
  await env.DB
    .prepare(
      `INSERT INTO posts (id, kind, lab_id, author_id, body, lang, cutoff_at, status,
                          created_at, fee_offered, pickup_point_id)
       VALUES (?, ?, NULL, ?, ?, 'zh-TW', ?, ?, ?, ?, ?)`,
    )
    .bind(
      p.id,
      p.kind,
      p.authorId,
      `P0 fixture ${p.id}`,
      p.cutoffAt ?? null,
      p.status ?? 'open',
      Date.now() - 3_600_000,
      p.feeOffered ?? null,
      p.pickupPointId ?? null,
    )
    .run()
}

async function orderRow(id: string) {
  return env.DB
    .prepare('SELECT id, status, buyer_id, runner_id FROM orders WHERE id = ?')
    .bind(id)
    .first<{ id: string; status: string; buyer_id: string; runner_id: string }>()
}

async function eventTypes(orderId: string) {
  const res = await env.DB
    .prepare('SELECT type, actor_id FROM order_events WHERE order_id = ? ORDER BY at, rowid')
    .bind(orderId)
    .all<{ type: string; actor_id: string | null }>()
  return res.results ?? []
}

async function joinReq(cookie: string, postId: string, body: Record<string, unknown> = { qty: 1 }) {
  return call(cookie, 'POST', `/api/posts/${postId}/join`, body)
}

async function transition(
  cookie: string,
  orderId: string,
  action: string,
  extra?: Record<string, unknown>,
) {
  return call(cookie, 'POST', `/api/orders/${orderId}/transitions`, { action, ...extra })
}

async function mineRows(cookie: string) {
  const res = await call(cookie, 'GET', '/api/orders/mine')
  const body = await res.json<{
    buyer: { order: { id: string }; post: Record<string, unknown>; next_actions: string[] }[]
    runner: { order: { id: string }; post: Record<string, unknown>; next_actions: string[] }[]
  }>()
  return body
}

beforeAll(async () => {
  await applyAppSchema()
  await seedSmtpTestConfig(env)
  const a = await login('anna-p0@example.test')
  const b = await login('ben-p0@example.test')
  const c = await login('cara-p0@example.test')
  const d = await login('dan-p0@example.test')
  annaCookie = a.cookie
  benCookie = b.cookie
  caraCookie = c.cookie
  danCookie = d.cookie
  annaId = a.id
  benId = b.id
  caraId = c.id
})

/** Claim fixture: request post + claims row -> author-side order (buyer=author, runner=helper). */
async function claimedRequest(pid: string, authorId: string, helperId: string) {
  await insertPost({ id: pid, kind: 'request', authorId, status: 'claimed' })
  await env.DB
    .prepare('INSERT INTO claims (post_id, responder_id, created_at) VALUES (?, ?, ?)')
    .bind(pid, helperId, Date.now() - 600_000)
    .run()
  const now = Date.now()
  const oid = `p0-claim:${pid}`
  await env.DB
    .prepare(
      `INSERT INTO orders (id, post_id, buyer_id, runner_id, qty, fee_amount, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, 1, 0, 'accepted', ?, ?)`,
    )
    .bind(oid, pid, authorId, helperId, now, now)
    .run()
  return oid
}

describe('P0-1 request post author (buyer) cannot cancel after buying starts', () => {
  it('author cancel at buying -> 409, order unchanged, no event/notification', async () => {
    const oid = await claimedRequest('p0-req-buying', annaId, benId)
    const start = await transition(benCookie, oid, 'start_buying')
    expect(start.status).toBe(200)
    const cancel = await transition(annaCookie, oid, 'cancel')
    expect(cancel.status).toBe(409)
    expect(await orderRow(oid)).toMatchObject({ status: 'buying' })
    expect((await eventTypes(oid)).map((e) => e.type)).toEqual(['start_buying'])
  })

  it('author cancel at accepted -> 200 cancelled (with a cancel event, NOT decline)', async () => {
    const oid = await claimedRequest('p0-req-accepted', annaId, benId)
    const cancel = await transition(annaCookie, oid, 'cancel')
    expect(cancel.status).toBe(200)
    expect(await orderRow(oid)).toMatchObject({ status: 'cancelled' })
    const evs = await eventTypes(oid)
    expect(evs.map((e) => e.type)).toEqual(['cancel'])
  })

  it('explicit decline action on a request order -> 409 (decline is offer-host only)', async () => {
    const oid = await claimedRequest('p0-req-decline', annaId, benId)
    const bad = await transition(annaCookie, oid, 'decline')
    expect(bad.status).toBe(409)
    expect(await orderRow(oid)).toMatchObject({ status: 'accepted' })
  })

  it('offer host keeps wide cancel: buying -> 200 (plain cancel event, no decline after buying)', async () => {
    const pid = 'p0-offer-buying'
    await insertPost({ id: pid, kind: 'offer', authorId: annaId, cutoffAt: Date.now() + 3_600_000 })
    const join = await joinReq(benCookie, pid)
    const oid = (await join.json<{ order_id: string }>()).order_id
    const start = await transition(annaCookie, oid, 'start_buying')
    expect(start.status).toBe(200)
    const cancel = await transition(annaCookie, oid, 'cancel')
    expect(cancel.status).toBe(200)
    expect(await orderRow(oid)).toMatchObject({ status: 'cancelled' })
    expect((await eventTypes(oid)).map((e) => e.type)).toEqual([
      'created',
      'accepted',
      'start_buying',
      'cancel',
    ])
  })
})

describe('P0-2 offer-host decline + same-run re-entry lock', () => {
  it('host decline at accepted -> cancelled + explicit decline event + buyer notification', async () => {
    const pid = 'p0-decline-basic'
    await insertPost({ id: pid, kind: 'offer', authorId: annaId, cutoffAt: Date.now() + 3_600_000 })
    const join = await joinReq(benCookie, pid)
    const oid = (await join.json<{ order_id: string }>()).order_id
    const decline = await transition(annaCookie, oid, 'decline')
    expect(decline.status).toBe(200)
    expect(await orderRow(oid)).toMatchObject({ status: 'cancelled' })
    const evs = await eventTypes(oid)
    expect(evs.map((e) => e.type)).toEqual(['created', 'accepted', 'decline'])
    const declineEv = evs.find((e) => e.type === 'decline')!
    expect(declineEv.actor_id).toBe(annaId)
    // exactly ONE in-app notification (the declined buyer), event-typed decline
    const row = await env.DB
      .prepare(
        `SELECT COUNT(*) AS n, SUM(json_extract(payload,'$.eventType')='decline') AS decline
         FROM notify_outbox WHERE kind='order_update'
           AND json_extract(payload,'$.orderId') = ?`,
      )
      .bind(oid)
      .first<{ n: number; decline: number }>()
    expect(row?.n).toBe(1)
    expect(row?.decline).toBe(1)
  })

  it('plain cancel from the host at accepted is recorded AS decline too', async () => {
    const pid = 'p0-decline-alias'
    await insertPost({ id: pid, kind: 'offer', authorId: annaId, cutoffAt: Date.now() + 3_600_000 })
    const join = await joinReq(caraCookie, pid)
    const oid = (await join.json<{ order_id: string }>()).order_id
    const cancel = await transition(annaCookie, oid, 'cancel')
    expect(cancel.status).toBe(200)
    expect((await eventTypes(oid)).map((e) => e.type)).toContain('decline')
  })

  it('after a block the host can still decline (winding down); other actions stay 403', async () => {
    const pid = 'p0-decline-blocked'
    await insertPost({ id: pid, kind: 'offer', authorId: annaId, cutoffAt: Date.now() + 3_600_000 })
    const join = await joinReq(danCookie, pid)
    const oid = (await join.json<{ order_id: string }>()).order_id
    const block = await call(danCookie, 'POST', '/api/guardrails/blocks', { userId: annaId })
    expect(block.status).toBe(200)
    const start = await transition(annaCookie, oid, 'start_buying')
    expect(start.status).toBe(403)
    expect((await start.json<{ error: string }>()).error).toBe('blocked')
    // decline is a winding-down action, same freeze exemption as cancel (P0)
    const decline = await transition(annaCookie, oid, 'decline')
    expect(decline.status).toBe(200)
    expect(await orderRow(oid)).toMatchObject({ status: 'cancelled' })
    expect((await eventTypes(oid)).map((e) => e.type)).toEqual(['created', 'accepted', 'decline'])
    // leave no block residue for the tests below
    await call(danCookie, 'DELETE', `/api/guardrails/blocks/${annaId}`)
  })

  it('declined buyer cannot rejoin the same run; another buyer still can', async () => {
    const pid = 'p0-decline-relock'
    await insertPost({ id: pid, kind: 'offer', authorId: annaId, cutoffAt: Date.now() + 3_600_000 })
    const join = await joinReq(benCookie, pid)
    const oid = (await join.json<{ order_id: string }>()).order_id
    expect((await transition(annaCookie, oid, 'decline')).status).toBe(200)
    const rejoin = await joinReq(benCookie, pid)
    expect(rejoin.status).toBe(409)
    expect((await rejoin.json<{ error: string }>()).error).toBe('declined_by_host')
    expect(await orderRow(oid)).toMatchObject({ status: 'cancelled' })
    const other = await joinReq(caraCookie, pid)
    expect(other.status).toBe(200)
  })

  it('buyer self-cancel does NOT lock re-entry (leave -> rejoin still works)', async () => {
    const pid = 'p0-selfcancel-rejoin'
    await insertPost({ id: pid, kind: 'offer', authorId: annaId, cutoffAt: Date.now() + 3_600_000 })
    const join = await joinReq(danCookie, pid)
    const oid = (await join.json<{ order_id: string }>()).order_id
    const leave = await call(danCookie, 'POST', `/api/posts/${pid}/leave`)
    expect(leave.status).toBe(200)
    const rejoin = await joinReq(danCookie, pid)
    expect(rejoin.status).toBe(200)
    expect((await rejoin.json<{ order_id: string }>()).order_id).toBe(oid)
  })

  it('next_actions: accepted offer shows decline (not cancel) to the host; request author only cancel; request runner has no cancel', async () => {
    const offerPid = 'p0-nav-offer'
    await insertPost({ id: offerPid, kind: 'offer', authorId: annaId, cutoffAt: Date.now() + 3_600_000 })
    const join = await joinReq(benCookie, offerPid)
    const offerOid = (await join.json<{ order_id: string }>()).order_id

    const reqOid = await claimedRequest('p0-nav-request', annaId, caraId)
    // after start_buying: request author gets NOTHING (P0); the runner advances
    const start = await transition(caraCookie, reqOid, 'start_buying')
    expect(start.status).toBe(200)

    const anna = await mineRows(annaCookie)
    const offerRow = anna.runner.find((x) => x.order.id === offerOid)!
    // Offer host at accepted can jump forward (start_buying/mark_bought/arrived) and decline (NOT cancel, NOT settle)
    expect(offerRow.next_actions).toEqual(['start_buying', 'mark_bought', 'arrived', 'decline'])
    expect(offerRow.next_actions).not.toContain('cancel')
    expect(offerRow.next_actions).not.toContain('settle')

    // Request author at buying STILL cannot cancel (P0-1 anti-abandonment),
    // while bidirectional progress lets them confirm receipt/completion.
    const reqRow = anna.buyer.find((x) => x.order.id === reqOid)!
    expect(reqRow.next_actions).toEqual(['picked_up', 'settle'])
    expect(reqRow.next_actions).not.toContain('cancel')
    expect(reqRow.next_actions).not.toContain('decline')

    const ben = await mineRows(benCookie)
    const benRow = ben.buyer.find((x) => x.order.id === offerOid)!
    expect(benRow.next_actions).toEqual(['cancel'])

    const cara = await mineRows(caraCookie)
    const caraRunner = cara.runner.find((x) => x.order.id === reqOid)!
    expect(caraRunner.next_actions).toEqual(['mark_bought', 'arrived', 'settle'])
    expect(caraRunner.next_actions).not.toContain('cancel')
  })
})

describe('P0-5 terminal orders no longer expose pickup_point_name', () => {
  it('active order exposes it; after cancel it is null', async () => {
    const ppId = 'pp-p0'
    await env.DB
      .prepare('INSERT INTO pickup_points (id, name, owner_id, created_at) VALUES (?, ?, ?, ?)')
      .bind(ppId, 'P0 取貨點', annaId, Date.now())
      .run()
    const pid = 'p0-pickup'
    await insertPost({
      id: pid,
      kind: 'offer',
      authorId: annaId,
      cutoffAt: Date.now() + 3_600_000,
      pickupPointId: ppId,
    })
    const join = await joinReq(benCookie, pid)
    const oid = (await join.json<{ order_id: string }>()).order_id

    const before = await mineRows(benCookie)
    const active = before.buyer.find((x) => x.order.id === oid)!
    expect(active.post.pickup_point_name).toBe('P0 取貨點')

    const cancel = await transition(benCookie, oid, 'cancel')
    expect(cancel.status).toBe(200)
    const after = await mineRows(benCookie)
    const terminal = after.buyer.find((x) => x.order.id === oid)!
    expect(terminal.post.pickup_point_name).toBeNull()
  })
})

describe('P0-4 terms consent (user_prefs.terms_accepted_at, migration 0011)', () => {
  it('fresh account: termsAccepted false', async () => {
    const res = await call(danCookie, 'GET', '/api/me')
    expect(res.status).toBe(200)
    const body = await res.json<{ prefs: { termsAccepted: boolean; termsAcceptedAt: number | null } }>()
    expect(body.prefs.termsAccepted).toBe(false)
    expect(body.prefs.termsAcceptedAt).toBeNull()
  })

  it('accept-terms records the timestamp; afterwards termsAccepted true (re-accept keeps the FIRST stamp)', async () => {
    const first = await call(danCookie, 'POST', '/api/me/accept-terms')
    expect(first.status).toBe(200)
    const { termsAcceptedAt } = await first.json<{ ok: boolean; termsAcceptedAt: number }>()
    expect(termsAcceptedAt).toBeGreaterThan(0)
    const res = await call(danCookie, 'GET', '/api/me')
    const body = await res.json<{ prefs: { termsAccepted: boolean; termsAcceptedAt: number | null } }>()
    expect(body.prefs.termsAccepted).toBe(true)
    expect(body.prefs.termsAcceptedAt).toBe(termsAcceptedAt)
    const again = await call(danCookie, 'POST', '/api/me/accept-terms')
    expect(again.status).toBe(200)
    const againBody = await again.json<{ ok: boolean; termsAcceptedAt: number }>()
    expect(againBody.termsAcceptedAt).toBe(termsAcceptedAt) // first consent is the audit record
  })

  it('accept-terms requires a session', async () => {
    const anon = await call('', 'POST', '/api/me/accept-terms')
    expect(anon.status).toBe(401)
  })
})
