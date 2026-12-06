import { Hono } from 'hono'
import { z } from 'zod'
import type { AppEnv } from '../app.ts'
import { requireUser } from '../auth/session.ts'
import { broadcastRealtime } from '../durable-objects/realtime-hub.ts'

/**
 * R3 private requests (D4): one-to-one requests between two users, both
 * directions. `ask_buy` = "help me buy X", `offer_run` = "I am going to
 * buy X, want in?".
 *
 * v1 design: private requests have their OWN lifecycle and do NOT join the
 * orders state machine (orders.post_id is NOT NULL and the orders stack is
 * coupled to posts; integrating would need a risky rebuild — see migration
 * 0013). Accepted requests are coordinated by the two parties directly.
 *
 * Notifications are in-app rows written directly to `notifications`
 * (post_id NULL); the reliable outbox stays post-bound and is untouched.
 * Expiry is LAZY: pending requests past `expires_at` flip to `expired`
 * when their owner reads inbox/sent (no DO alarm in v1).
 */

const MAX_FEE_OFFERED = 500 // same cap as posts
const EXPIRY_MS = 48 * 3600_000 // pending requests auto-expire after 48h
const MAX_PRIVATE_PER_DAY = 20 // spam guard per sender per day
const BODY_MIN = 5
const BODY_MAX = 500

const createSchema = z.object({
  toUserId: z.string().trim().min(1).max(64),
  kind: z.enum(['ask_buy', 'offer_run']),
  body: z.string().trim().min(BODY_MIN).max(BODY_MAX),
  postId: z.string().trim().max(64).nullable().optional(),
  feeOffered: z.number().int().min(0).max(MAX_FEE_OFFERED).nullable().optional(),
})

type PRRow = {
  id: string
  from_user_id: string
  to_user_id: string
  kind: string
  body: string
  post_id: string | null
  fee_offered: number | null
  status: string
  created_at: number
  expires_at: number
  responded_at: number | null
}

const PR_COLUMNS =
  'id, from_user_id, to_user_id, kind, body, post_id, fee_offered, status, created_at, expires_at, responded_at'

/** Qualified column list for queries that JOIN other tables (avoids the
 *  ambiguous `id` between private_requests and user). */
const PR_COLUMNS_Q = PR_COLUMNS.split(', ').map((col) => `pr.${col}`).join(', ')

/** Flip pending requests past expiry to `expired` (lazy, owner-scoped). */
async function expireStale(db: D1Database, userId: string): Promise<void> {
  await db
    .prepare(
      `UPDATE private_requests SET status = 'expired', responded_at = ?
        WHERE status = 'pending' AND expires_at < ?
          AND (from_user_id = ? OR to_user_id = ?)`,
    )
    .bind(Date.now(), Date.now(), userId, userId)
    .run()
}

/** Mutual-block check (same semantics as posts feed/detail). */
async function blockedEitherWay(
  db: D1Database,
  a: string,
  b: string,
): Promise<boolean> {
  const row = await db
    .prepare(
      `SELECT 1 AS ok FROM blocks
        WHERE (user_id = ?1 AND blocked_user_id = ?2)
           OR (user_id = ?2 AND blocked_user_id = ?1)`,
    )
    .bind(a, b)
    .first<{ ok: number }>()
  return Boolean(row)
}

/** Per-sender daily spam guard via the durable rate_limit_bucket table. */
async function assertPrivateRateLimit(
  db: D1Database,
  userId: string,
): Promise<boolean> {
  const day = Math.floor(Date.now() / 86_400_000)
  const row = await db
    .prepare(
      `INSERT INTO rate_limit_bucket (id, count, updated_at) VALUES (?, 1, ?)
       ON CONFLICT (id) DO UPDATE SET count = count + 1, updated_at = excluded.updated_at
       RETURNING count`,
    )
    .bind(`private:request:${userId}:${day}`, Date.now())
    .first<{ count: number }>()
  return Number(row?.count ?? 1) > MAX_PRIVATE_PER_DAY
}

/** In-app notification row for a private-request event (post_id NULL). */
async function notifyPrivate(
  db: D1Database,
  recipientId: string,
  requestId: string,
  kind: string,
  payload: Record<string, unknown>,
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO notifications (id, user_id, dedupe_key, kind, post_id, payload, created_at)
       VALUES (?, ?, ?, ?, NULL, ?, ?)
       ON CONFLICT (dedupe_key) DO NOTHING`,
    )
    .bind(
      crypto.randomUUID(),
      recipientId,
      `pr/${requestId}:${recipientId}:${kind}`,
      kind,
      JSON.stringify(payload),
      Date.now(),
    )
    .run()
}

export const privateRequests = new Hono<AppEnv>()

privateRequests.use('*', requireUser)

/** Create a private request (from = session user, to = target). */
privateRequests.post('/', async (c) => {
  const user = c.get('user')
  const parsed = createSchema.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return c.json({ error: 'invalid_body' }, 400)
  const { toUserId, kind, body, postId, feeOffered } = parsed.data

  if (toUserId === user.id) return c.json({ error: 'cannot_request_self' }, 400)

  // Target must exist.
  const target = await c.env.DB
    .prepare('SELECT id, name FROM user WHERE id = ?')
    .bind(toUserId)
    .first<{ id: string; name: string }>()
  if (!target) return c.json({ error: 'user_not_found' }, 404)

  // Mutual block hides both sides (same semantics as the feed).
  if (await blockedEitherWay(c.env.DB, user.id, toUserId)) {
    return c.json({ error: 'blocked' }, 403)
  }

  // Optional post link must exist.
  if (postId) {
    const post = await c.env.DB
      .prepare('SELECT 1 AS ok FROM posts WHERE id = ?')
      .bind(postId)
      .first<{ ok: number }>()
    if (!post) return c.json({ error: 'post_not_found' }, 404)
  }

  // Spam guard: per-sender daily cap.
  if (await assertPrivateRateLimit(c.env.DB, user.id)) {
    return c.json({ error: 'rate_limited', limit: MAX_PRIVATE_PER_DAY }, 429)
  }

  // Duplicate guard: same sender -> same recipient with the same body,
  // still pending, within the last 24h, is a no-op rejection.
  const dup = await c.env.DB
    .prepare(
      `SELECT 1 AS ok FROM private_requests
        WHERE from_user_id = ? AND to_user_id = ? AND body = ?
          AND status = 'pending' AND created_at > ?`,
    )
    .bind(user.id, toUserId, body, Date.now() - 86_400_000)
    .first<{ ok: number }>()
  if (dup) return c.json({ error: 'duplicate_request' }, 409)

  const id = crypto.randomUUID()
  const now = Date.now()
  await c.env.DB
    .prepare(
      `INSERT INTO private_requests
         (id, from_user_id, to_user_id, kind, body, post_id, fee_offered, status, created_at, expires_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)`,
    )
    .bind(id, user.id, toUserId, kind, body, postId ?? null, feeOffered ?? null, now, now + EXPIRY_MS)
    .run()

  // In-app notification for the target (best-effort; the request itself is
  // the durable artifact, a failed notify row never blocks creation).
  await notifyPrivate(c.env.DB, toUserId, id, 'private_request', {
    requestId: id,
    fromName: user.name,
    preview: body.slice(0, 60),
  }).catch((err) => console.error('[private-requests] notify failed', String(err)))

  // Realtime: tell connected clients so the target's /requests badge updates.
  broadcastRealtime(c.env, c.executionCtx, {
    scope: 'private_request',
    id,
    reason: 'created',
  })

  return c.json({ id, status: 'pending', expiresAt: now + EXPIRY_MS }, 201)
})

/** Inbox: requests sent TO me. Lazy-expires stale pending first. */
privateRequests.get('/inbox', async (c) => {
  const user = c.get('user')
  await expireStale(c.env.DB, user.id)
  const res = await c.env.DB
    .prepare(
      `SELECT ${PR_COLUMNS_Q}, u.name AS from_name
         FROM private_requests pr JOIN user u ON u.id = pr.from_user_id
        WHERE pr.to_user_id = ?
        ORDER BY pr.created_at DESC LIMIT 100`,
    )
    .bind(user.id)
    .all<PRRow & { from_name: string }>()
  return c.json({ requests: res.results ?? [] })
})

/** Sent: requests I sent. Lazy-expires stale pending first. */
privateRequests.get('/sent', async (c) => {
  const user = c.get('user')
  await expireStale(c.env.DB, user.id)
  const res = await c.env.DB
    .prepare(
      `SELECT ${PR_COLUMNS_Q}, u.name AS to_name
         FROM private_requests pr JOIN user u ON u.id = pr.to_user_id
        WHERE pr.from_user_id = ?
        ORDER BY pr.created_at DESC LIMIT 100`,
    )
    .bind(user.id)
    .all<PRRow & { to_name: string }>()
  return c.json({ requests: res.results ?? [] })
})

/**
 * Guarded status transition shared by accept/decline/cancel. Returns the
 * updated row, or null when the guarded UPDATE lost (already responded or
 * expired). Every transition is a conditional UPDATE keyed on the expected
 * prior status (same discipline as the orders state machine).
 */
async function transition(
  db: D1Database,
  requestId: string,
  actorId: string,
  fromStatus: string,
  toStatus: string,
  actorIsFrom: boolean,
): Promise<PRRow | null> {
  const now = Date.now()
  // Only the request's own parties may act, and only from `pending`.
  const res = await db
    .prepare(
      `UPDATE private_requests SET status = ?, responded_at = ?
        WHERE id = ? AND status = ?
          AND ${actorIsFrom ? 'from_user_id' : 'to_user_id'} = ?`,
    )
    .bind(toStatus, now, requestId, fromStatus, actorId)
    .run()
  if ((res.meta?.changes ?? 0) === 0) return null
  return db
    .prepare(`SELECT ${PR_COLUMNS} FROM private_requests WHERE id = ?`)
    .bind(requestId)
    .first<PRRow>()
}

/** Notify the counterparty of an accept/decline (in-app, best-effort). */
async function notifyCounterparty(
  env: Env,
  row: PRRow,
  actorId: string,
  kind: string,
): Promise<void> {
  const recipientId = actorId === row.from_user_id ? row.to_user_id : row.from_user_id
  await notifyPrivate(env.DB, recipientId, row.id, kind, {
    requestId: row.id,
    preview: row.body.slice(0, 60),
  }).catch((err) => console.error('[private-requests] notify failed', String(err)))
}

/**
 * Plan 2026-12-06 D4: an ACCEPTED private request joins the orders state
 * machine. Mapping by kind: ask_buy -> buyer=sender, runner=target;
 * offer_run -> runner=sender, buyer=target. post_id stays NULL; orders.ts
 * synthesizes post_kind/author_id so roleOf/cancelAllowed/isHostDecline work
 * unchanged. Order starts at `accepted` with a `created` timeline event.
 */
async function createOrderForRequest(db: D1Database, row: PRRow): Promise<string> {
  const now = Date.now()
  const orderId = crypto.randomUUID()
  const askBuy = row.kind === 'ask_buy'
  const buyerId = askBuy ? row.from_user_id : row.to_user_id
  const runnerId = askBuy ? row.to_user_id : row.from_user_id
  await db.batch([
    db.prepare(
      `INSERT INTO orders (id, post_id, private_request_id, source, buyer_id, runner_id, item_text, qty, fee_amount, status, created_at, updated_at)
       VALUES (?, NULL, ?, 'private_request', ?, ?, ?, 1, ?, 'accepted', ?, ?)`,
    ).bind(orderId, row.id, buyerId, runnerId, row.body, row.fee_offered ?? 0, now, now),
    db.prepare(
      `INSERT INTO order_events (id, order_id, type, actor_id, at, data) VALUES (?, ?, 'created', ?, ?, ?)`,
    ).bind(crypto.randomUUID(), orderId, buyerId, now, JSON.stringify({ source: 'private_request', requestId: row.id })),
  ])
  return orderId
}

/** Accept: the target agrees (pending -> accepted) and an order is created. */
privateRequests.post('/:id/accept', async (c) => {
  const user = c.get('user')
  const row = await transition(c.env.DB, c.req.param('id') ?? '', user.id, 'pending', 'accepted', false)
  if (!row) return c.json({ error: 'not_pending' }, 409)
  // Plan D4: accepted private requests join the orders state machine.
  const orderId = await createOrderForRequest(c.env.DB, row)
  await notifyCounterparty(c.env, row, user.id, 'private_request_accepted')
  broadcastRealtime(c.env, c.executionCtx, { scope: 'private_request', id: row.id, reason: 'accepted' })
  broadcastRealtime(c.env, c.executionCtx, { scope: 'order', id: orderId, reason: 'accepted' })
  return c.json({ id: row.id, status: row.status, orderId })
})

/** Decline: the target refuses (pending -> declined). */
privateRequests.post('/:id/decline', async (c) => {
  const user = c.get('user')
  const row = await transition(c.env.DB, c.req.param('id') ?? '', user.id, 'pending', 'declined', false)
  if (!row) return c.json({ error: 'not_pending' }, 409)
  await notifyCounterparty(c.env, row, user.id, 'private_request_declined')
  broadcastRealtime(c.env, c.executionCtx, { scope: 'private_request', id: row.id, reason: 'declined' })
  return c.json({ id: row.id, status: row.status })
})

/** Cancel: the sender withdraws (pending -> cancelled). */
privateRequests.post('/:id/cancel', async (c) => {
  const user = c.get('user')
  const row = await transition(c.env.DB, c.req.param('id') ?? '', user.id, 'pending', 'cancelled', true)
  if (!row) return c.json({ error: 'not_pending' }, 409)
  broadcastRealtime(c.env, c.executionCtx, { scope: 'private_request', id: row.id, reason: 'cancelled' })
  return c.json({ id: row.id, status: row.status })
})
