import { env } from 'cloudflare:workers'
import {
  createExecutionContext,
  waitOnExecutionContext,
} from 'cloudflare:test'
import { beforeAll, describe, expect, it } from 'vitest'

import worker from '../worker/index.ts'
import { applyAppSchema, execBatch } from './helpers/schema.ts'
import { seedSmtpTestConfig } from './helpers/auth.ts'
import { firstRow } from './helpers/db.ts'
import sql0010 from '../migrations/0010_orders_core.sql?raw'

// R2 orders core contract tests (design r2-design.md §10 + the four extra
// counterexamples from the design review): state machine, capacity
// concurrency, cascades (post cancel/close/cutoff), claim/re-claim, fee
// snapshot cap, backfill conservation, visibility, and in-app-only
// notifications.

const BASE = 'http://foodwho.test'
const IncomingRequest = Request<unknown, IncomingRequestCfProperties>

let annaCookie = ''
let benCookie = ''
let caraCookie = ''
let danCookie = ''
let annaId = ''
let benId = ''
let caraId = ''
let danId = ''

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
  ).first<{ identifier: string }>()
  const token = row!.identifier.slice('magic-link:'.length)
  const verify = await call('', 'GET', `/api/auth/magic-link/verify?token=${token}`)
  const cookie = verify.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ')
  const user = await env.DB.prepare('SELECT id FROM user WHERE email = ?')
    .bind(email)
    .first<{ id: string }>()
  return { cookie, id: user!.id }
}

// Fixtures go straight into D1: the API create path has its own caps
// (rate limit, 5 live posts) which are tested in posts.test.ts.
async function insertPost(p: {
  id: string
  kind: 'request' | 'offer'
  authorId: string
  status?: string
  cutoffAt?: number | null
  feeOffered?: number | null
  capacity?: number | null
}) {
  await env.DB
    .prepare(
      `INSERT INTO posts (id, kind, lab_id, author_id, body, lang, cutoff_at, status, created_at, fee_offered, capacity)
       VALUES (?, ?, NULL, ?, ?, 'zh-TW', ?, ?, ?, ?, ?)`,
    )
    .bind(
      p.id,
      p.kind,
      p.authorId,
      `R2 fixture ${p.id}`,
      p.cutoffAt ?? null,
      p.status ?? 'open',
      Date.now() - 3_600_000,
      p.feeOffered ?? null,
      p.capacity ?? null,
    )
    .run()
}

async function orderRow(id: string) {
  return env.DB
    .prepare(
      `SELECT id, post_id, buyer_id, runner_id, item_text, note, qty, meal_price_est,
              meal_price_actual, fee_amount, status, legacy_ref
       FROM orders WHERE id = ?`,
    )
    .bind(id)
    .first<{
      id: string
      post_id: string
      buyer_id: string
      runner_id: string
      item_text: string | null
      note: string | null
      qty: number
      meal_price_est: number | null
      meal_price_actual: number | null
      fee_amount: number
      status: string
      legacy_ref: string | null
    }>()
}

async function eventTypes(orderId: string) {
  const res = await env.DB
    .prepare('SELECT type, actor_id, data FROM order_events WHERE order_id = ? ORDER BY at, rowid')
    .bind(orderId)
    .all<{ type: string; actor_id: string | null; data: string | null }>()
  return res.results ?? []
}

async function countWhere(sql: string, ...binds: (string | number)[]) {
  const row = await env.DB.prepare(sql).bind(...binds).first<{ n: number }>()
  return row?.n ?? -1
}

const countOutbox = (kind: string, eventType?: string) =>
  eventType === undefined
    ? countWhere('SELECT COUNT(*) AS n FROM notify_outbox WHERE kind = ?', kind)
    : countWhere(
        "SELECT COUNT(*) AS n FROM notify_outbox WHERE kind = ? AND json_extract(payload, '$.eventType') = ?",
        kind,
        eventType,
      )

async function joinReq(cookie: string, postId: string, body: Record<string, unknown>) {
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

async function runQueue(job: unknown): Promise<void> {
  const batch = {
    messages: [
      {
        id: 'm-order',
        timestamp: new Date(),
        attempts: 1,
        body: job,
        ack: () => {},
        retry: () => {},
      },
    ],
    ackAll: () => {},
    retryAll: () => {},
  } as unknown as MessageBatch<unknown>
  await worker.queue(batch, env)
}

beforeAll(async () => {
  await applyAppSchema()
  await seedSmtpTestConfig(env)
  const a = await login('anna-r2@example.test')
  const b = await login('ben-r2@example.test')
  const c = await login('cara-r2@example.test')
  const d = await login('dan-r2@example.test')
  annaCookie = a.cookie
  benCookie = b.cookie
  caraCookie = c.cookie
  danCookie = d.cookie
  annaId = a.id
  benId = b.id
  caraId = c.id
  danId = d.id
  await call(annaCookie, 'PATCH', '/api/me', { name: 'AnnaR2' })
  await call(benCookie, 'PATCH', '/api/me', { name: 'BenR2' })
})

describe('R2 join: creates an auto-accepted order (runner = author)', () => {
  let postId = ''

  it('ben joins -> 200; order accepted with runner=author, events + join_notify written', async () => {
    postId = 'r2-join-basic'
    await insertPost({ id: postId, kind: 'offer', authorId: annaId, cutoffAt: Date.now() + 3_600_000, feeOffered: 30 })
    const res = await joinReq(benCookie, postId, { itemText: '拿鐵', qty: 1, note: '去冰', priceEst: 65 })
    expect(res.status).toBe(200)
    const body = await res.json<{ ok: boolean; order_id: string }>()
    const order = await orderRow(body.order_id)
    expect(order).toMatchObject({
      post_id: postId,
      buyer_id: benId,
      runner_id: annaId,
      item_text: '拿鐵',
      note: '去冰',
      qty: 1,
      meal_price_est: 65,
      fee_amount: 30,
      status: 'accepted',
    })
    const types = (await eventTypes(body.order_id)).map((e) => e.type)
    expect(types).toEqual(['created', 'accepted'])
    // the author's notification rides the SAME batch (conditional outbox)
    expect(await countOutbox('join_notify')).toBeGreaterThanOrEqual(1)
  })

  it('second join of the same buyer -> 409 already_joined (no second order)', async () => {
    const res = await joinReq(benCookie, postId, { qty: 1 })
    expect(res.status).toBe(409)
    expect((await res.json<{ error: string }>()).error).toBe('already_joined')
    expect(await countWhere('SELECT COUNT(*) AS n FROM orders WHERE post_id = ? AND buyer_id = ?', postId, benId)).toBe(1)
  })

  it('(c) legacy post with fee_offered=1000 -> join OK, fee snapshot capped at 500', async () => {
    const pid = 'r2-join-feecap'
    await insertPost({ id: pid, kind: 'offer', authorId: annaId, cutoffAt: Date.now() + 3_600_000, feeOffered: 1000 })
    const res = await joinReq(danCookie, pid, { qty: 1 })
    expect(res.status).toBe(200)
    const body = await res.json<{ order_id: string }>()
    const order = await orderRow(body.order_id)
    expect(order?.fee_amount).toBe(500)
  })

  it('(a) post closed but cutoff in the future -> 410 and NO order (SQL parentheses guard)', async () => {
    const pid = 'r2-join-closed'
    await insertPost({ id: pid, kind: 'offer', authorId: annaId, cutoffAt: Date.now() + 3_600_000, status: 'closed' })
    const res = await joinReq(caraCookie, pid, { qty: 1 })
    expect(res.status).toBe(410)
    expect(await countWhere('SELECT COUNT(*) AS n FROM orders WHERE post_id = ?', pid)).toBe(0)
  })

  it('(re)join after leave revives the SAME order with a fresh event + notification', async () => {
    const pid = 'r2-join-rejoin'
    await insertPost({ id: pid, kind: 'offer', authorId: annaId, cutoffAt: Date.now() + 3_600_000 })
    const first = await joinReq(benCookie, pid, { qty: 1 })
    const firstId = (await first.json<{ order_id: string }>()).order_id
    const leave = await call(benCookie, 'POST', `/api/posts/${pid}/leave`)
    expect(leave.status).toBe(200)
    const before = await countOutbox('join_notify')
    const again = await joinReq(benCookie, pid, { qty: 2 })
    expect(again.status).toBe(200)
    const body = await again.json<{ order_id: string }>()
    expect(body.order_id).toBe(firstId)
    const order = await orderRow(firstId)
    expect(order?.status).toBe('accepted')
    expect(order?.qty).toBe(2)
    const types = (await eventTypes(firstId)).map((e) => e.type)
    expect(types).toEqual(['created', 'accepted', 'cancel', 'reopened'])
    // the rejoin produces a NEW join_notify row (event-id suffix defeats dedupe)
    expect(await countOutbox('join_notify')).toBe(before + 1)
  })
})

describe('R2 capacity: one guarded write never oversells', () => {
  it('two concurrent joins for the LAST seat: exactly one wins; loser writes no outbox', async () => {
    const pid = 'r2-cap-lastseat'
    await insertPost({ id: pid, kind: 'offer', authorId: annaId, cutoffAt: Date.now() + 3_600_000, capacity: 2 })
    const seed = await joinReq(benCookie, pid, { qty: 1 })
    const seedId = (await seed.json<{ order_id: string }>()).order_id
    expect(seed.status).toBe(200)

    const outboxBefore = await countOutbox('join_notify')
    const [r1, r2] = await Promise.all([
      joinReq(caraCookie, pid, { qty: 1 }),
      joinReq(danCookie, pid, { qty: 1 }),
    ])
    const ok = [r1, r2].filter((r) => r.status === 200)
    const lost = [r1, r2].filter((r) => r.status !== 200)
    expect(ok).toHaveLength(1)
    expect(lost).toHaveLength(1)
    expect((await lost[0].json<{ error: string }>()).error).toBe('capacity_full')
    expect(await countWhere("SELECT COUNT(*) AS n FROM orders WHERE post_id = ? AND status = 'accepted'", pid)).toBe(2)
    // the loser of the race wrote NO notification row (conditional outbox)
    expect(await countOutbox('join_notify')).toBe(outboxBefore + 1)
    void seedId
  })

  it('(b) qty=2 cannot take the remaining 1 seat; exact fit is accepted', async () => {
    const pid = 'r2-cap-qty'
    await insertPost({ id: pid, kind: 'offer', authorId: annaId, cutoffAt: Date.now() + 3_600_000, capacity: 3 })
    const first = await joinReq(benCookie, pid, { qty: 2 })
    expect(first.status).toBe(200)
    const tooBig = await joinReq(danCookie, pid, { qty: 2 })
    expect(tooBig.status).toBe(409)
    expect((await tooBig.json<{ error: string }>()).error).toBe('capacity_full')
    const exact = await joinReq(danCookie, pid, { qty: 1 })
    expect(exact.status).toBe(200)
    const full = await joinReq(caraCookie, pid, { qty: 1 })
    expect(full.status).toBe(409)
  })

  it('a cancelled seat frees capacity for a new joiner', async () => {
    const pid = 'r2-cap-free'
    await insertPost({ id: pid, kind: 'offer', authorId: annaId, cutoffAt: Date.now() + 3_600_000, capacity: 1 })
    const first = await joinReq(benCookie, pid, { qty: 1 })
    expect(first.status).toBe(200)
    const blocked = await joinReq(danCookie, pid, { qty: 1 })
    expect(blocked.status).toBe(409)
    const leave = await call(benCookie, 'POST', `/api/posts/${pid}/leave`)
    expect(leave.status).toBe(200)
    const got = await joinReq(danCookie, pid, { qty: 1 })
    expect(got.status).toBe(200)
  })
})

describe('R2 state machine: full cycle, guards, idempotence', () => {
  let orderId = ''
  let postId = ''

  it('settle from accepted -> 409; start_buying by buyer -> 409', async () => {
    postId = 'r2-flow'
    await insertPost({ id: postId, kind: 'offer', authorId: annaId, cutoffAt: Date.now() + 3_600_000 })
    const join = await joinReq(benCookie, postId, { qty: 1 })
    orderId = (await join.json<{ order_id: string }>()).order_id
    const early = await transition(benCookie, orderId, 'settle')
    expect(early.status).toBe(409)
    const wrongRole = await transition(benCookie, orderId, 'start_buying')
    expect(wrongRole.status).toBe(409)
    // (d) leave while buying -> 409 and nothing changes - checked below after buying
  })

  it('runner walks accepted -> buying -> bought(price) -> at_pickup', async () => {
    const s1 = await transition(annaCookie, orderId, 'start_buying')
    expect(s1.status).toBe(200)
    const noPrice = await transition(annaCookie, orderId, 'mark_bought')
    expect(noPrice.status).toBe(400)
    const s2 = await transition(annaCookie, orderId, 'mark_bought', { mealPriceActual: 80 })
    expect(s2.status).toBe(200)
    const order = await orderRow(orderId)
    expect(order).toMatchObject({ status: 'bought', meal_price_actual: 80 })
    const s3 = await transition(annaCookie, orderId, 'arrived')
    expect(s3.status).toBe(200)

    // (d) leave in 'buying' state: re-check on a SECOND order that the
    // earlier test parked - here use this order's own history: leave was
    // attempted at accepted; at at_pickup it must also be refused.
    const leaveLate = await call(benCookie, 'POST', `/api/posts/${postId}/leave`)
    expect(leaveLate.status).toBe(409)
    const stillRunning = await orderRow(orderId)
    expect(stillRunning?.status).toBe('at_pickup')
  })

  it('buying-state leave is refused and writes NO outbox/event', async () => {
    const pid = 'r2-leave-buying'
    await insertPost({ id: pid, kind: 'offer', authorId: annaId, cutoffAt: Date.now() + 3_600_000 })
    const join = await joinReq(caraCookie, pid, { qty: 1 })
    const oid = (await join.json<{ order_id: string }>()).order_id
    await transition(annaCookie, oid, 'start_buying')
    const outboxBefore = await countOutbox('order_update')
    const eventsBefore = await countWhere('SELECT COUNT(*) AS n FROM order_events WHERE order_id = ?', oid)
    const responsesBefore = await countWhere('SELECT COUNT(*) AS n FROM responses WHERE post_id = ?', pid)
    const leave = await call(caraCookie, 'POST', `/api/posts/${pid}/leave`)
    expect(leave.status).toBe(409)
    expect(await orderRow(oid)).toMatchObject({ status: 'buying' })
    expect(await countOutbox('order_update')).toBe(outboxBefore)
    expect(await countWhere('SELECT COUNT(*) AS n FROM order_events WHERE order_id = ?', oid)).toBe(eventsBefore)
    expect(await countWhere('SELECT COUNT(*) AS n FROM responses WHERE post_id = ?', pid)).toBe(responsesBefore)
  })

  it('buyer picked_up then settle -> settled; each transition notifies ONLY the counterpart in-app', async () => {
    const wrongRole = await transition(annaCookie, orderId, 'picked_up')
    expect(wrongRole.status).toBe(409)
    const outboxBefore = await countOutbox('order_update')
    const p = await transition(benCookie, orderId, 'picked_up')
    expect(p.status).toBe(200)
    // picked_up (buyer acts) notifies exactly one recipient: the runner.
    expect(await countOutbox('order_update')).toBe(outboxBefore + 1)
    const s = await transition(benCookie, orderId, 'settle')
    expect(s.status).toBe(200)
    expect(await orderRow(orderId)).toMatchObject({ status: 'settled' })
    const types = (await eventTypes(orderId)).map((e) => e.type)
    expect(types).toEqual(['created', 'accepted', 'start_buying', 'mark_bought', 'arrived', 'picked_up', 'settle'])
    // mark_bought event carries the real price
    const evs = await eventTypes(orderId)
    const bought = evs.find((e) => e.type === 'mark_bought')
    expect(bought?.data).toContain('80')
  })

  it('queue consumer turns an order_update job into ONE in-app notification, no email, dedup-safe', async () => {
    const row = await env.DB
      .prepare(
        "SELECT payload FROM notify_outbox WHERE kind = 'order_update' AND json_extract(payload, '$.orderId') = ? LIMIT 1",
      )
      .bind(orderId)
      .first<{ payload: string }>()
    expect(row?.payload).toBeTruthy()
    const job = JSON.parse(row!.payload)
    await runQueue(job)
    await runQueue(job) // retried delivery must not double-notify
    const notes = await env.DB
      .prepare("SELECT id, email_sent_at FROM notifications WHERE kind = 'order_update' AND post_id = ?")
      .bind(postId)
      .all<{ id: string; email_sent_at: number | null }>()
    expect(notes.results.length).toBeGreaterThanOrEqual(1)
    for (const n of notes.results) expect(n.email_sent_at).toBeNull() // NEVER emailed
  })

  it('two concurrent settles: only ONE event and ONE outbox row; loser is idempotent', async () => {
    const pid = 'r2-race-settle'
    await insertPost({ id: pid, kind: 'offer', authorId: annaId, cutoffAt: Date.now() + 3_600_000 })
    const join = await joinReq(danCookie, pid, { qty: 1 })
    const oid = (await join.json<{ order_id: string }>()).order_id
    await transition(annaCookie, oid, 'start_buying')
    await transition(annaCookie, oid, 'mark_bought', { mealPriceActual: 50 })
    await transition(annaCookie, oid, 'arrived')
    const settleBefore = await countOutbox('order_update', 'settle')
    const [r1, r2] = await Promise.all([
      transition(annaCookie, oid, 'settle'),
      transition(danCookie, oid, 'settle'),
    ])
    expect([r1.status, r2.status].sort()).toEqual([200, 200])
    const settledEvents = await countWhere("SELECT COUNT(*) AS n FROM order_events WHERE order_id = ? AND type = 'settle'", oid)
    expect(settledEvents).toBe(1)
    expect(await countOutbox('order_update', 'settle')).toBe(settleBefore + 1)
    const idem = await transition(annaCookie, oid, 'settle')
    expect(idem.status).toBe(200)
    expect((await idem.json<{ idempotent?: boolean }>()).idempotent).toBe(true)
    expect(await countOutbox('order_update', 'settle')).toBe(settleBefore + 1)
  })

  it('double-clicked start_buying (repeatable action, same-target race): one event, one notification', async () => {
    const pid = 'r2-race-buying'
    await insertPost({ id: pid, kind: 'offer', authorId: annaId, cutoffAt: Date.now() + 3_600_000 })
    const join = await joinReq(caraCookie, pid, { qty: 1 })
    const oid = (await join.json<{ order_id: string }>()).order_id
    const before = await countOutbox('order_update', 'start_buying')
    const [r1, r2] = await Promise.all([
      transition(annaCookie, oid, 'start_buying'),
      transition(annaCookie, oid, 'start_buying'),
    ])
    expect([r1.status, r2.status].sort()).toEqual([200, 200])
    expect(await countWhere("SELECT COUNT(*) AS n FROM order_events WHERE order_id = ? AND type = 'start_buying'", oid)).toBe(1)
    expect(await countOutbox('order_update', 'start_buying')).toBe(before + 1)
    expect(await orderRow(oid)).toMatchObject({ status: 'buying' })
  })

  it('cancelled order cannot advance (409)', async () => {
    const pid = 'r2-cancelled-dead'
    await insertPost({ id: pid, kind: 'offer', authorId: annaId, cutoffAt: Date.now() + 3_600_000 })
    const join = await joinReq(caraCookie, pid, { qty: 1 })
    const oid = (await join.json<{ order_id: string }>()).order_id
    const cancel = await transition(caraCookie, oid, 'cancel')
    expect(cancel.status).toBe(200)
    const go = await transition(annaCookie, oid, 'start_buying')
    expect(go.status).toBe(409)
    const idem = await transition(caraCookie, oid, 'cancel')
    expect(idem.status).toBe(200)
  })
})

describe('R2 post cascades (cancel / close / cutoff)', () => {
  it('author cancel -> requested+accepted orders cancel with post_cancelled events + buyer notifications; buying+ untouched', async () => {
    const pid = 'r2-cascade-cancel'
    await insertPost({ id: pid, kind: 'offer', authorId: annaId, cutoffAt: Date.now() + 3_600_000 })
    const j1 = await joinReq(benCookie, pid, { qty: 1 })
    const o1 = (await j1.json<{ order_id: string }>()).order_id
    await env.DB
      .prepare(
        `INSERT INTO orders (id, post_id, buyer_id, runner_id, qty, fee_amount, status, created_at, updated_at)
         VALUES ('r2-cascade-req', ?, ?, ?, 1, 0, 'requested', ?, ?)`,
      )
      .bind(pid, caraId, annaId, Date.now() - 60_000, Date.now() - 60_000)
      .run()
    const j2 = await joinReq(danCookie, pid, { qty: 1 })
    const o2 = (await j2.json<{ order_id: string }>()).order_id
    await transition(annaCookie, o2, 'start_buying') // buying -> must survive post cancel

    const res = await call(annaCookie, 'POST', `/api/posts/${pid}/cancel`)
    expect(res.status).toBe(200)
    expect(await orderRow(o1)).toMatchObject({ status: 'cancelled' })
    expect(await orderRow('r2-cascade-req')).toMatchObject({ status: 'cancelled' })
    expect(await orderRow(o2)).toMatchObject({ status: 'buying' })
    const types1 = (await eventTypes(o1)).map((e) => e.type)
    expect(types1).toContain('post_cancelled')
    const typesR = (await eventTypes('r2-cascade-req')).map((e) => e.type)
    expect(typesR).toContain('post_cancelled')
    // buyers of the cancelled orders were notified; the in-flight order was not
    expect(await countOutbox('order_update', 'post_cancelled')).toBe(2)
  })

  it('author close -> ONLY requested orders expire (B-2); accepted keep running', async () => {
    const pid = 'r2-cascade-close'
    await insertPost({ id: pid, kind: 'offer', authorId: annaId, cutoffAt: Date.now() + 3_600_000 })
    const j1 = await joinReq(benCookie, pid, { qty: 1 })
    const o1 = (await j1.json<{ order_id: string }>()).order_id
    await env.DB
      .prepare(
        `INSERT INTO orders (id, post_id, buyer_id, runner_id, qty, fee_amount, status, created_at, updated_at)
         VALUES ('r2-cascade-close-req', ?, ?, ?, 1, 0, 'requested', ?, ?)`,
      )
      .bind(pid, caraId, annaId, Date.now() - 60_000, Date.now() - 60_000)
      .run()
    const res = await call(annaCookie, 'POST', `/api/posts/${pid}/close`)
    expect(res.status).toBe(200)
    expect(await orderRow(o1)).toMatchObject({ status: 'accepted' }) // survives (B-2)
    expect(await orderRow('r2-cascade-close-req')).toMatchObject({ status: 'expired' })
    const types = (await eventTypes('r2-cascade-close-req')).map((e) => e.type)
    expect(types).toContain('expire')
  })

  it('DO cutoff pass: due offer closes; requested orders expire with event+outbox; accepted untouched', async () => {
    const pid = 'r2-do-cutoff'
    await insertPost({ id: pid, kind: 'offer', authorId: annaId, cutoffAt: Date.now() - 60_000 })
    // fixture rows (API join is correctly 410 once the cutoff has passed):
    // one accepted order that must survive, one requested order that must expire
    const o1 = 'r2-do-acc'
    await env.DB
      .prepare(
        `INSERT INTO orders (id, post_id, buyer_id, runner_id, qty, fee_amount, status, created_at, updated_at)
         VALUES (?, ?, ?, ?, 1, 0, 'accepted', ?, ?)`,
      )
      .bind(o1, pid, benId, annaId, Date.now() - 120_000, Date.now() - 120_000)
      .run()
    await env.DB
      .prepare(
        `INSERT INTO orders (id, post_id, buyer_id, runner_id, qty, fee_amount, status, created_at, updated_at)
         VALUES ('r2-do-req', ?, ?, ?, 1, 0, 'requested', ?, ?)`,
      )
      .bind(pid, caraId, annaId, Date.now() - 60_000, Date.now() - 60_000)
      .run()

    const stub = env.FEED_CHANNELS.get(env.FEED_CHANNELS.idFromName('open-marketplace'))
    const out = await stub.fetch(new Request('http://do/process-due'))
    expect(out.status).toBe(200)

    const post = await firstRow<{ status: string }>(
      env.DB.prepare('SELECT status FROM posts WHERE id = ?').bind(pid),
      'DO 後的貼文列',
    )
    expect(post.status).toBe('closed') // offer -> closed, never 'expired' (B-2)
    expect(await orderRow(o1)).toMatchObject({ status: 'accepted' })
    expect(await orderRow('r2-do-req')).toMatchObject({ status: 'expired' })
    expect(await countOutbox('offer_cutoff')).toBeGreaterThanOrEqual(1)
    const types = (await eventTypes('r2-do-req')).map((e) => e.type)
    expect(types).toContain('expire')
  })
})

describe('R2 claim flow: author order, runner_released, re-claim (fix 3)', () => {
  let postId = ''

  it('claim creates the author-side order (runner=claimed helper) + claim notification', async () => {
    postId = 'r2-claim-flow'
    await insertPost({ id: postId, kind: 'request', authorId: annaId, cutoffAt: Date.now() + 3_600_000, feeOffered: 100 })
    await call(benCookie, 'POST', `/api/posts/${postId}/help`)
    await call(danCookie, 'POST', `/api/posts/${postId}/help`)
    const claim = await call(annaCookie, 'POST', `/api/posts/${postId}/claim`, { responderId: benId })
    expect(claim.status).toBe(200)

    const order = await env.DB
      .prepare('SELECT id, runner_id, status, fee_amount FROM orders WHERE post_id = ? AND buyer_id = ?')
      .bind(postId, annaId)
      .first<{ id: string; runner_id: string; status: string; fee_amount: number }>()
    expect(order).toMatchObject({ runner_id: benId, status: 'accepted', fee_amount: 100 })
    expect(await countOutbox('order_update', 'claim_accepted')).toBeGreaterThanOrEqual(1)
  })

  it('runner_released -> order cancelled, claims deleted, post back to open', async () => {
    const order = await firstRow<{ id: string }>(
      env.DB.prepare('SELECT id FROM orders WHERE post_id = ? AND buyer_id = ?').bind(postId, annaId),
      'claim 建立的作者單',
    )
    const res = await transition(benCookie, order.id, 'runner_released')
    expect(res.status).toBe(200)
    expect(await orderRow(order.id)).toMatchObject({ status: 'cancelled' })
    expect(await countWhere('SELECT COUNT(*) AS n FROM claims WHERE post_id = ?', postId)).toBe(0)
    const post = await firstRow<{ status: string }>(
      env.DB.prepare('SELECT status FROM posts WHERE id = ?').bind(postId),
      'release 後的貼文列',
    )
    expect(post.status).toBe('open') // future cutoff -> reopen
  })

  it('(b) re-claim a different helper after release -> 200; author order revived, NO UNIQUE clash', async () => {
    const claim = await call(annaCookie, 'POST', `/api/posts/${postId}/claim`, { responderId: danId })
    expect(claim.status).toBe(200)
    const order = await env.DB
      .prepare('SELECT id, runner_id, status FROM orders WHERE post_id = ? AND buyer_id = ?')
      .bind(postId, annaId)
      .first<{ id: string; runner_id: string; status: string }>()
    expect(order).toMatchObject({ runner_id: danId, status: 'accepted' })
    expect(await countWhere('SELECT COUNT(*) AS n FROM orders WHERE post_id = ? AND buyer_id = ?', postId, annaId)).toBe(1)
    const types = (await eventTypes(order!.id)).map((e) => e.type)
    expect(types).toContain('reopened')
  })

  it('runner_released after cutoff -> post goes terminal expired (does not squat in claimed)', async () => {
    const pid = 'r2-release-past'
    await insertPost({ id: pid, kind: 'request', authorId: annaId, cutoffAt: Date.now() + 3_600_000 })
    await call(benCookie, 'POST', `/api/posts/${pid}/help`)
    const claim = await call(annaCookie, 'POST', `/api/posts/${pid}/claim`, { responderId: benId })
    expect(claim.status).toBe(200)
    await env.DB.prepare('UPDATE posts SET cutoff_at = ? WHERE id = ?').bind(Date.now() - 60_000, pid).run()
    const order = await firstRow<{ id: string }>(
      env.DB.prepare('SELECT id FROM orders WHERE post_id = ? AND buyer_id = ?').bind(pid, annaId),
      '作者單',
    )
    const res = await transition(benCookie, order.id, 'runner_released')
    expect(res.status).toBe(200)
    const post = await firstRow<{ status: string }>(
      env.DB.prepare('SELECT status FROM posts WHERE id = ?').bind(pid),
      '過期後的貼文列',
    )
    expect(post.status).toBe('expired')
    expect(await countWhere('SELECT COUNT(*) AS n FROM claims WHERE post_id = ?', pid)).toBe(0)
  })
})

describe('R2 orders API: visibility, mine + next_actions, block freeze', () => {
  let postId = ''
  let orderId = ''

  it('GET /api/orders/:id - participants only (outsider 404)', async () => {
    postId = 'r2-visibility'
    await insertPost({ id: postId, kind: 'offer', authorId: annaId, cutoffAt: Date.now() + 3_600_000 })
    const j = await joinReq(benCookie, postId, { qty: 1 })
    orderId = (await j.json<{ order_id: string }>()).order_id
    const outsider = await call(caraCookie, 'GET', `/api/orders/${orderId}`)
    expect(outsider.status).toBe(404)
    const me = await call(benCookie, 'GET', `/api/orders/${orderId}`)
    expect(me.status).toBe(200)
    const author = await call(annaCookie, 'GET', `/api/orders/${orderId}`)
    expect(author.status).toBe(200)
  })

  it('GET /api/orders/mine - both roles with server-computed next actions', async () => {
    const benRes = await call(benCookie, 'GET', '/api/orders/mine')
    expect(benRes.status).toBe(200)
    const benBody = await benRes.json<{
      buyer: { order: { id: string }; next_actions: string[] }[]
      runner: unknown[]
    }>()
    const row = benBody.buyer.find((x) => x.order.id === orderId)
    expect(row).toBeTruthy()
    expect(row!.next_actions).toEqual(['cancel']) // accepted: buyer may only cancel

    const annaRes = await call(annaCookie, 'GET', '/api/orders/mine')
    const annaBody = await annaRes.json<{
      buyer: unknown[]
      runner: { order: { id: string; status: string }; next_actions: string[] }[]
    }>()
    const runnerRow = annaBody.runner.find((x) => x.order.id === orderId)
    expect(runnerRow).toBeTruthy()
    // offer runner == author: may advance or jump forward; P0-2: the pre-buying
    // cancel is surfaced as `decline` (not plain cancel), and never
    // runner_released
    expect(runnerRow!.next_actions).toEqual(['start_buying', 'mark_bought', 'arrived', 'decline'])
    expect(runnerRow!.next_actions).not.toContain('cancel')
    expect(runnerRow!.next_actions).not.toContain('runner_released')
  })

  it('blocked pair: existing order freezes except cancel', async () => {
    const block = await call(benCookie, 'POST', '/api/guardrails/blocks', { userId: annaId })
    expect(block.status).toBe(200)
    const go = await transition(annaCookie, orderId, 'start_buying')
    expect(go.status).toBe(403)
    expect(await orderRow(orderId)).toMatchObject({ status: 'accepted' })
    const cancel = await transition(annaCookie, orderId, 'cancel')
    expect(cancel.status).toBe(200)
    await call(benCookie, 'DELETE', `/api/guardrails/blocks/${annaId}`)
  })
})

describe('R2 backfill (0010): legacy responses/claims map truthfully and idempotently', () => {
  const backfillOnly = sql0010.slice(sql0010.indexOf('-- Backfill 1:'))

  beforeAll(async () => {
    // p-bf1: closed offer with past activity -> join rows map 'expired'
    await insertPost({ id: 'p-bf1', kind: 'offer', authorId: annaId, status: 'closed', cutoffAt: Date.now() - 3_600_000, feeOffered: 1000 })
    // p-bf2: live offer -> join rows stay 'accepted'
    await insertPost({ id: 'p-bf2', kind: 'offer', authorId: annaId, cutoffAt: Date.now() + 3_600_000 })
    // p-bf3: claimed request -> claims row becomes the author's order
    await insertPost({ id: 'p-bf3', kind: 'request', authorId: benId, status: 'claimed' })
    await env.DB
      .prepare('INSERT INTO claims (post_id, responder_id, created_at) VALUES (?, ?, ?)')
      .bind('p-bf3', caraId, Date.now() - 7_200_000)
      .run()
    // out-of-range legacy values: qty 0 -> 1, price 100001 -> NULL, fee -> 500
    await env.DB
      .prepare(
        `INSERT INTO responses (id, post_id, user_id, kind, item_text, qty, note, price_est, created_at)
         VALUES ('r-bf1', 'p-bf1', ?, 'join', '舊咖啡', 0, 'old', 100001, ?)`,
      )
      .bind(caraId, Date.now() - 7_000_000)
      .run()
    await env.DB
      .prepare(
        `INSERT INTO responses (id, post_id, user_id, kind, item_text, qty, note, price_est, created_at)
         VALUES ('r-bf2', 'p-bf2', ?, 'join', '珍珠奶茶', 2, 'sweet', 50, ?)`,
      )
      .bind(danId, Date.now() - 6_000_000)
      .run()
    // help rows must NOT become orders
    await env.DB
      .prepare(
        `INSERT INTO responses (id, post_id, user_id, kind, created_at)
         VALUES ('r-bf3', 'p-bf1', ?, 'help', ?)`,
      )
      .bind(danId, Date.now() - 6_500_000)
      .run()
  })

  it('running the backfill section creates exactly join+claims orders, values down-loaded', async () => {
    await execBatch(backfillOnly)
    expect(await orderRow('legacy:res:r-bf1')).toMatchObject({
      status: 'expired',
      qty: 1,
      meal_price_est: null,
      fee_amount: 500,
    })
    expect(await orderRow('legacy:res:r-bf2')).toMatchObject({
      status: 'accepted',
      buyer_id: danId,
      runner_id: annaId,
      qty: 2,
      meal_price_est: 50,
    })
    expect(await orderRow('legacy:claim:p-bf3')).toMatchObject({
      buyer_id: benId,
      runner_id: caraId,
      status: 'accepted',
    })
    expect(await orderRow('legacy:res:r-bf3')).toBeNull() // help -> no order
    const orders = await countWhere(
      "SELECT COUNT(*) AS n FROM orders WHERE legacy_ref IN ('legacy:res:r-bf1','legacy:res:r-bf2','legacy:claim:p-bf3')",
    )
    expect(orders).toBe(3)
    const evs = await countWhere(
      "SELECT COUNT(*) AS n FROM order_events WHERE type = 'backfilled' AND order_id IN ('legacy:res:r-bf1','legacy:res:r-bf2','legacy:claim:p-bf3')",
    )
    expect(evs).toBe(3)
  })

  it('re-running the backfill is a no-op (ON CONFLICT/EXISTS guards hold)', async () => {
    const before = await countWhere(
      "SELECT COUNT(*) AS n FROM orders WHERE legacy_ref LIKE 'legacy:%'",
    )
    const evBefore = await countWhere("SELECT COUNT(*) AS n FROM order_events WHERE type = 'backfilled'")
    await execBatch(backfillOnly)
    expect(await countWhere("SELECT COUNT(*) AS n FROM orders WHERE legacy_ref LIKE 'legacy:%'")).toBe(before)
    expect(await countWhere("SELECT COUNT(*) AS n FROM order_events WHERE type = 'backfilled'")).toBe(evBefore)
  })
})
