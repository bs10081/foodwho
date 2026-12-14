import { Hono } from 'hono'
import { z } from 'zod'
import type { AppEnv } from '../app.ts'
import { requireUser } from '../auth/session.ts'
import {
  buildOrderConditionalOutboxInsert,
  sendOutboxJob,
  type NotificationJob,
} from '../notify/outbox.ts'
import {
  ACTIVE_SQL,
  MEAL_PRICE_MAX,
  TRANSITIONS,
  conditionalEventStmt,
  counterpartRecipients,
  nextActionsFor,
  orderNotifyJob,
  roleOf,
  type OrderStatus,
} from '../orders/core.ts'
import {
  blockedAmongParticipants,
  executeOrderTransition,
  loadOrderWithPost,
} from '../orders/transitions.ts'
import { broadcastRealtime } from '../durable-objects/realtime-hub.ts'
import { getOrderShareInfo } from '../crypto/contact-payment.ts'
import { syncTelegramOrderCards } from '../telegram/sync.ts'

/**
 * R2 my-orders timeline API (design §8). Login-only by construction: this
 * router lives OUTSIDE the posts public-whitelist problem domain and every
 * route requires a session. Fields are enumerated explicitly (never p.* /
 * u.*), so email/address can never ride along by accident.
 *
 * GET  /api/orders/mine          -> { buyer: [...], runner: [...] } with
 *                                 server-computed next actions per role
 * POST /api/orders/:id/transitions -> guarded transition + event + outbox
 * GET  /api/orders/:id           -> participants only (others 404)
 */

const OPEN_MARKETPLACE_CHANNEL = 'open-marketplace'

const transitionSchema = z.object({
  action: z.enum([
    'start_buying',
    'mark_bought',
    'arrived',
    'picked_up',
    'settle',
    'cancel',
    'decline',
    'runner_released',
  ]),
  mealPriceActual: z.number().int().min(0).max(MEAL_PRICE_MAX).optional().nullable(),
  detail: z.string().trim().max(300).optional().nullable(),
  etaAt: z.number().int().positive().optional().nullable(),
  pickupLocation: z.string().trim().max(120).optional().nullable(),
})

const progressSchema = z.object({
  detail: z.string().trim().max(300).optional().nullable(),
  mealPriceActual: z.number().int().min(0).max(MEAL_PRICE_MAX).optional().nullable(),
  etaAt: z.number().int().positive().optional().nullable(),
  pickupLocation: z.string().trim().max(120).optional().nullable(),
})

const batchProgressSchema = z.object({
  action: z.enum(['start_buying', 'arrived', 'settle', 'progress_update']),
  detail: z.string().trim().max(300).optional().nullable(),
  etaAt: z.number().int().positive().optional().nullable(),
  pickupLocation: z.string().trim().max(120).optional().nullable(),
})

const editOrderSchema = z.object({
  itemText: z.string().trim().max(400).nullable().optional(),
  qty: z.number().int().min(1).max(10).optional(),
  note: z.string().trim().max(200).nullable().optional(),
  mealPriceEst: z.number().int().min(0).max(MEAL_PRICE_MAX).nullable().optional(),
  mealPriceActual: z.number().int().min(0).max(MEAL_PRICE_MAX).nullable().optional(),
  feeAmount: z.number().int().min(0).max(500).optional(),
  paid: z.boolean().optional(),
})

const REVIEW_EDIT_WINDOW_MS = 24 * 3600_000

/** Enqueue the just-written outbox jobs immediately (best effort, same
 *  recovery contract as join: failures stay in the table, bounded retry). */
type OutboxFire = {
  env: Env
  executionCtx: { waitUntil(promise: Promise<unknown>): void }
}

function fireJobs(c: OutboxFire, jobs: NotificationJob[]) {
  c.executionCtx.waitUntil(
    (async () => {
      for (const job of jobs) {
        const outcome = await sendOutboxJob(c.env.DB, c.env.NOTIFY_QUEUE, job)
        if (outcome === 'retry') {
          console.error('[orders] queue send failed; outbox drain will retry', job.outboxId)
          const stub = c.env.FEED_CHANNELS.get(
            c.env.FEED_CHANNELS.idFromName(OPEN_MARKETPLACE_CHANNEL),
          )
          await stub.wakeSoon().catch((err: unknown) => console.error('[orders] wakeSoon failed', String(err)))
        }
      }
    })(),
  )
}

export const orders = new Hono<AppEnv>()

orders.use('*', requireUser)

type OrderWithPost = NonNullable<Awaited<ReturnType<typeof loadOrderWithPost>>>

function toPublicOrder(o: OrderWithPost) {
  return {
    id: o.id,
    post_id: o.post_id,
    private_request_id: o.private_request_id,
    source: o.source,
    buyer_id: o.buyer_id,
    runner_id: o.runner_id,
    item_text: o.item_text,
    note: o.note,
    qty: o.qty,
    meal_price_est: o.meal_price_est,
    meal_price_actual: o.meal_price_actual,
    paid_at: o.paid_at ?? null,
    fee_amount: o.fee_amount,
    status: o.status,
    created_at: o.created_at,
    updated_at: o.updated_at,
    legacy: o.legacy_ref != null,
  }
}

function effectiveStatus(row: { post_status: string; cutoff_at: number | null }, now: number) {
  if (row.post_status === 'open' && row.cutoff_at != null && row.cutoff_at < now) {
    return 'expired'
  }
  return row.post_status
}

orders.get('/mine', async (c) => {
  const user = c.get('user')
  const db = c.env.DB

  const selectOrders = async (column: 'buyer_id' | 'runner_id') => {
    const res = await db
      .prepare(
        `SELECT o.id, o.post_id, o.private_request_id, o.source, o.buyer_id, o.runner_id, o.item_text, o.note, o.qty,
                o.meal_price_est, o.meal_price_actual, o.paid_at, o.fee_amount, o.status,
                o.created_at, o.updated_at, o.legacy_ref,
                CASE WHEN p.author_id IS NOT NULL THEN p.author_id
                     WHEN pr.kind = 'ask_buy' THEN o.buyer_id
                     ELSE o.runner_id END AS author_id,
                COALESCE(p.kind, CASE WHEN pr.kind = 'ask_buy' THEN 'request' ELSE 'offer' END) AS post_kind,
                COALESCE(p.status, 'open') AS post_status, p.cutoff_at, p.pickup_at,
                COALESCE(p.body, pr.body) AS post_body, s.canonical_name AS store_name,
                COALESCE(au.name, sender.name) AS author_name, ru.name AS runner_name, bu.name AS buyer_name,
                (CASE WHEN rup.avatar_r2_key IS NOT NULL THEN '/api/media/' || rup.avatar_r2_key ELSE NULL END) AS runner_avatar_url,
                (CASE WHEN bup.avatar_r2_key IS NOT NULL THEN '/api/media/' || bup.avatar_r2_key ELSE NULL END) AS buyer_avatar_url,
                pp.name AS pickup_point_name
         FROM orders o
         LEFT JOIN posts p ON p.id = o.post_id
         LEFT JOIN private_requests pr ON pr.id = o.private_request_id
         LEFT JOIN user au ON au.id = p.author_id
         LEFT JOIN user sender ON sender.id = pr.from_user_id
         JOIN user ru ON ru.id = o.runner_id
         JOIN user bu ON bu.id = o.buyer_id
         LEFT JOIN user_prefs rup ON rup.user_id = o.runner_id
         LEFT JOIN user_prefs bup ON bup.user_id = o.buyer_id
         LEFT JOIN stores s ON s.id = p.store_id
         LEFT JOIN pickup_points pp ON pp.id = p.pickup_point_id
         WHERE o.${column} = ?
         ORDER BY o.updated_at DESC LIMIT 50`,
      )
      .bind(user.id)
      .all<Record<string, unknown>>()
    return res.results ?? []
  }

  const [asBuyer, asRunner] = await Promise.all([
    selectOrders('buyer_id'),
    selectOrders('runner_id'),
  ])

  const ids = [...new Set([...asBuyer, ...asRunner].map((r) => String(r.id)))]
  const eventsByOrder = new Map<string, Record<string, unknown>[]>()
  const reviewsByOrder = new Map<
    string,
    {
      id: string
      order_id: string
      rater_id: string
      ratee_id: string
      score: number
      tags: string[]
      comment: string | null
      created_at: number
      rater_name: string
    }[]
  >()
  const unreadByOrder = new Map<string, number>()
  if (ids.length > 0) {
    const placeholders = ids.map(() => '?').join(',')
    const [evs, revs, unreads] = await Promise.all([
      db
        .prepare(
          `SELECT e.id, e.order_id, e.type, e.actor_id, u.name AS actor_name, e.at, e.data
             FROM order_events e
             LEFT JOIN user u ON u.id = e.actor_id
            WHERE e.order_id IN (${placeholders})
            ORDER BY e.at, e.rowid`,
        )
        .bind(...ids)
        .all<Record<string, unknown>>(),
      db
        .prepare(
          `SELECT r.id, r.order_id, r.rater_id, r.ratee_id, r.score, r.tags, r.comment, r.created_at, u.name AS rater_name
             FROM reviews r
             JOIN user u ON u.id = r.rater_id
            WHERE r.order_id IN (${placeholders})`,
        )
        .bind(...ids)
        .all<{
          id: string
          order_id: string
          rater_id: string
          ratee_id: string
          score: number
          tags: string | null
          comment: string | null
          created_at: number
          rater_name: string
        }>(),
      db
        .prepare(
          `SELECT cv.order_id, COUNT(m.id) AS unread
             FROM messages m
             JOIN conversations cv ON cv.id = m.conversation_id
            WHERE cv.order_id IN (${placeholders})
              AND m.sender_id != ?
              AND m.read_at IS NULL
            GROUP BY cv.order_id`,
        )
        .bind(...ids, user.id)
        .all<{ order_id: string; unread: number }>()
        .catch(() => ({ results: [] as { order_id: string; unread: number }[] })),
    ])
    for (const u of unreads.results ?? []) {
      unreadByOrder.set(u.order_id, Number(u.unread ?? 0))
    }
    for (const e of evs.results ?? []) {
      const list = eventsByOrder.get(String(e.order_id)) ?? []
      list.push(e)
      eventsByOrder.set(String(e.order_id), list)
    }
    for (const rev of revs.results ?? []) {
      const list = reviewsByOrder.get(rev.order_id) ?? []
      let tags: string[] = []
      if (rev.tags) {
        try {
          tags = JSON.parse(rev.tags) as string[]
        } catch {
          tags = []
        }
      }
      list.push({ ...rev, tags })
      reviewsByOrder.set(rev.order_id, list)
    }
  }

  const decorate = (rows: Record<string, unknown>[], role: 'buyer' | 'runner') => {
    const now = Date.now()
    return rows.map((r) => {
      const isClaimOrder = r.post_kind === 'request'
      const terminal = r.status === 'cancelled' || r.status === 'expired'
      const orderId = String(r.id)
      const parsedEvents = (eventsByOrder.get(orderId) ?? []).map((ev) => ({
        id: ev.id,
        type: ev.type,
        actor_id: ev.actor_id,
        actor_name: ev.actor_name ?? null,
        at: ev.at,
        data: ev.data ? safeParse(String(ev.data)) : null,
      }))

      // Extract the latest progress detail (note, ETA, or pickup location) for prominent display.
      let latestDetail: {
        detail: string | null
        eta_at: number | null
        pickup_location: string | null
        at: number
        actor_name: string | null
      } | null = null
      for (let i = parsedEvents.length - 1; i >= 0; i--) {
        const d = parsedEvents[i].data as Record<string, unknown> | null
        if (d && (d.detail || d.eta_at || d.pickup_location)) {
          latestDetail = {
            detail: typeof d.detail === 'string' ? d.detail : null,
            eta_at: typeof d.eta_at === 'number' ? d.eta_at : null,
            pickup_location: typeof d.pickup_location === 'string' ? d.pickup_location : null,
            at: Number(parsedEvents[i].at),
            actor_name:
              typeof parsedEvents[i].actor_name === 'string'
                ? (parsedEvents[i].actor_name as string)
                : null,
          }
          break
        }
      }

      const orderReviews = reviewsByOrder.get(orderId) ?? []
      const myRev = orderReviews.find((rv) => rv.rater_id === user.id) ?? null
      const cpRev = orderReviews.find((rv) => rv.rater_id !== user.id) ?? null

      return {
        role,
        order: toPublicOrder(r as never),
        post: {
          id: r.post_id,
          kind: r.post_kind,
          body: String(r.post_body ?? '').slice(0, 60),
          status: effectiveStatus(r as never, now),
          cutoff_at: r.cutoff_at != null ? Number(r.cutoff_at) : null,
          pickup_at: r.pickup_at != null ? Number(r.pickup_at) : null,
          is_author: String(r.author_id) === user.id,
          store_name: r.store_name ?? null,
          author_name: r.author_name,
          runner_name: r.runner_name,
          buyer_name: r.buyer_name,
          counterparty_id: role === 'buyer' ? String(r.runner_id) : String(r.buyer_id),
          counterparty_avatar_url:
            role === 'buyer' ? (r.runner_avatar_url ?? null) : (r.buyer_avatar_url ?? null),
          // participants of an ACTIVE order can always see the pickup
          // point (an accepted buyer must be able to find where to
          // collect). Terminal orders no longer expose it (P0: R2
          // non-blocking-4).
          pickup_point_name: terminal ? null : (r.pickup_point_name ?? null),
        },
        next_actions: nextActionsFor(
          role,
          r.status as OrderStatus,
          isClaimOrder,
          String(r.author_id) === user.id,
          r.post_kind as 'request' | 'offer',
        ),
        latest_detail: latestDetail,
        my_review: myRev
          ? {
              id: myRev.id,
              score: myRev.score,
              tags: myRev.tags,
              comment: myRev.comment,
              created_at: myRev.created_at,
              editable: now - myRev.created_at < REVIEW_EDIT_WINDOW_MS,
            }
          : null,
        counterparty_review: cpRev
          ? {
              id: cpRev.id,
              score: cpRev.score,
              tags: cpRev.tags,
              comment: cpRev.comment,
              created_at: cpRev.created_at,
              rater_name: cpRev.rater_name,
            }
          : null,
        unread_messages: unreadByOrder.get(orderId) ?? 0,
        events: parsedEvents,
      }
    })
  }

  let totalUnread = 0
  for (const n of unreadByOrder.values()) totalUnread += n
  return c.json({
    buyer: decorate(asBuyer, 'buyer'),
    runner: decorate(asRunner, 'runner'),
    total_unread_messages: totalUnread,
  })
})

function safeParse(s: string): unknown {
  try {
    return JSON.parse(s)
  } catch {
    return null
  }
}

orders.get('/:id', async (c) => {
  const user = c.get('user')
  const order = await loadOrderWithPost(c.env.DB, c.req.param('id') ?? '')
  if (!order) return c.json({ error: 'not_found' }, 404)
  // Participants only (buyer/runner/author). Same-group buyers get 404:
  // event payloads carry meal_price_actual, which belongs to the parties.
  if (!roleOf(order, order.author_id, user.id)) return c.json({ error: 'not_found' }, 404)
  if (await blockedAmongParticipants(c.env.DB, order, order.author_id)) {
    return c.json({ error: 'not_found' }, 404)
  }
  const evs = await c.env.DB
    .prepare(
      'SELECT id, order_id, type, actor_id, at, data FROM order_events WHERE order_id = ? ORDER BY at, rowid',
    )
    .bind(order.id)
    .all<{ id: string; order_id: string; type: string; actor_id: string | null; at: number; data: string | null }>()
  return c.json({
    order: toPublicOrder(order),
    events: (evs.results ?? []).map((e) => ({
      ...e,
      data: e.data ? safeParse(e.data) : null,
    })),
  })
})

orders.post('/:id/transitions', async (c) => {
  const user = c.get('user')
  const parsed = transitionSchema.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return c.json({ error: 'invalid_body', issues: parsed.error.issues }, 400)

  const res = await executeOrderTransition(c.env, c.executionCtx, {
    orderId: c.req.param('id') ?? '',
    actorId: user.id,
    action: parsed.data.action,
    mealPriceActual: parsed.data.mealPriceActual,
    detail: parsed.data.detail,
    etaAt: parsed.data.etaAt,
    pickupLocation: parsed.data.pickupLocation,
  })
  if (!res.ok) return c.json({ error: res.error }, res.status)
  if (res.idempotent) return c.json({ ok: true, idempotent: true })
  return c.json({ ok: true, order: toPublicOrder(res.order!) })
})

/**
 * POST /api/orders/:id/progress — post a live progress detail (ETA, pickup
 * location, note, or updated actual meal price) WITHOUT forcing a status step.
 * Available to both runner and buyer while the order is active.
 */
orders.post('/:id/progress', async (c) => {
  const user = c.get('user')
  const order = await loadOrderWithPost(c.env.DB, c.req.param('id') ?? '')
  if (!order) return c.json({ error: 'not_found' }, 404)
  const role = roleOf(order, order.author_id, user.id)
  if (!role) return c.json({ error: 'not_participant' }, 403)
  if (await blockedAmongParticipants(c.env.DB, order, order.author_id)) {
    return c.json({ error: 'blocked' }, 403)
  }
  if (order.status === 'settled' || order.status === 'cancelled' || order.status === 'expired') {
    return c.json({ error: 'order_terminal' }, 409)
  }

  const parsed = progressSchema.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return c.json({ error: 'invalid_body', issues: parsed.error.issues }, 400)
  const { detail, mealPriceActual, etaAt, pickupLocation } = parsed.data
  if (!detail && mealPriceActual == null && etaAt == null && !pickupLocation) {
    return c.json({ error: 'empty_progress' }, 400)
  }

  const now = Date.now()
  const eventId = crypto.randomUUID()
  const eventData: Record<string, unknown> = { actor_role: role }
  if (detail) eventData.detail = detail
  if (mealPriceActual != null) eventData.meal_price_actual = mealPriceActual
  if (etaAt != null) eventData.eta_at = etaAt
  if (pickupLocation) eventData.pickup_location = pickupLocation

  const db = c.env.DB
  const stmts: D1PreparedStatement[] = [
    db
      .prepare(
        `UPDATE orders
            SET meal_price_actual = ${mealPriceActual != null ? '?' : 'meal_price_actual'},
                updated_at = ?
          WHERE id = ?`,
      )
      .bind(...(mealPriceActual != null ? [mealPriceActual, now, order.id] : [now, order.id])),
    db
      .prepare(
        'INSERT INTO order_events (id, order_id, type, actor_id, at, data) VALUES (?, ?, ?, ?, ?, ?)',
      )
      .bind(eventId, order.id, 'progress_update', user.id, now, JSON.stringify(eventData)),
  ]

  const participants = counterpartRecipients(order, order.author_id, user.id)
  const jobs: NotificationJob[] = []
  if (order.post_id != null) {
    for (const recipientId of participants) {
      const job = orderNotifyJob(order.post_id, order.id, eventId, recipientId, 'progress_update')
      jobs.push(job)
      stmts.push(buildOrderConditionalOutboxInsert(db, job, order.id, order.status))
    }
  } else {
    for (const recipientId of participants) {
      stmts.push(
        db
          .prepare(
            `INSERT INTO notifications (id, user_id, dedupe_key, kind, post_id, payload, created_at)
             VALUES (?, ?, ?, 'order_update', NULL, ?, ?)
             ON CONFLICT (dedupe_key) DO NOTHING`,
          )
          .bind(
            crypto.randomUUID(),
            recipientId,
            `order_progress:${eventId}:${recipientId}`,
            JSON.stringify({ orderId: order.id, eventType: 'progress_update', detail: detail ?? '' }),
            now,
          ),
      )
    }
  }

  await db.batch(stmts)
  fireJobs(c, jobs)
  broadcastRealtime(c.env, c.executionCtx, { scope: 'order', id: order.id, reason: 'progress_update' })
  c.executionCtx.waitUntil(syncTelegramOrderCards(c.env, order.id))
  if (order.post_id && mealPriceActual != null) {
    broadcastRealtime(c.env, c.executionCtx, { scope: 'post', id: order.post_id, reason: 'order_price' })
  }
  return c.json({
    ok: true,
    order: toPublicOrder({
      ...order,
      meal_price_actual: mealPriceActual != null ? mealPriceActual : order.meal_price_actual,
      updated_at: now,
    }),
  })
})

/**
 * POST /api/orders/post/:postId/batch-progress — offer runner updates ALL
 * active orders in the same group run at once (e.g. "all started buying",
 * "all arrived at pickup + location note", or "broadcast progress note").
 */
orders.post('/post/:postId/batch-progress', async (c) => {
  const user = c.get('user')
  const postId = c.req.param('postId') ?? ''
  const parsed = batchProgressSchema.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return c.json({ error: 'invalid_body', issues: parsed.error.issues }, 400)
  const { action, detail, etaAt, pickupLocation } = parsed.data
  if (action === 'progress_update' && !detail && etaAt == null && !pickupLocation) {
    return c.json({ error: 'empty_progress' }, 400)
  }

  const db = c.env.DB
  const rows = await db
    .prepare(
      `SELECT id, buyer_id, runner_id, status FROM orders
        WHERE post_id = ? AND runner_id = ?
          AND status IN ('accepted', 'buying', 'bought', 'at_pickup', 'picked_up')`,
    )
    .bind(postId, user.id)
    .all<{ id: string; buyer_id: string; runner_id: string; status: OrderStatus }>()

  const targets = rows.results ?? []
  if (targets.length === 0) return c.json({ error: 'no_eligible_orders' }, 404)

  const now = Date.now()
  const eventData: Record<string, unknown> = { batch: true }
  if (detail) eventData.detail = detail
  if (etaAt != null) eventData.eta_at = etaAt
  if (pickupLocation) eventData.pickup_location = pickupLocation

  let updated = 0
  const allJobs: NotificationJob[] = []
  const rule = action === 'progress_update' ? null : TRANSITIONS[action]

  for (const o of targets) {
    if (rule && !rule.from.includes(o.status)) continue
    const targetStatus: OrderStatus = rule ? rule.to : o.status
    const eventId = crypto.randomUUID()

    if (rule) {
      const guardRes = await db
        .prepare(
          `UPDATE orders SET status = ?, updated_at = ?
            WHERE id = ? AND status IN (${rule.from.map((s) => `'${s}'`).join(',')})`,
        )
        .bind(targetStatus, now, o.id)
        .run()
      if ((guardRes.meta?.changes ?? 0) === 0) continue
    } else {
      await db.prepare('UPDATE orders SET updated_at = ? WHERE id = ?').bind(now, o.id).run()
    }

    const stmts: D1PreparedStatement[] = [
      conditionalEventStmt(
        db,
        {
          id: eventId,
          orderId: o.id,
          type: action,
          actorId: user.id,
          at: now,
          data: Object.keys(eventData).length > 0 ? eventData : undefined,
        },
        o.id,
        targetStatus,
      ),
    ]
    if (o.buyer_id !== user.id) {
      const job = orderNotifyJob(postId, o.id, eventId, o.buyer_id, action)
      allJobs.push(job)
      stmts.push(buildOrderConditionalOutboxInsert(db, job, o.id, targetStatus))
    }
    await db.batch(stmts)
    updated += 1
  }

  fireJobs(c, allJobs)
  if (updated > 0) {
    broadcastRealtime(c.env, c.executionCtx, { scope: 'order', id: postId, reason: action })
    broadcastRealtime(c.env, c.executionCtx, { scope: 'post', id: postId, reason: `order_${action}` })
    c.executionCtx.waitUntil(
      Promise.all(targets.map((t) => syncTelegramOrderCards(c.env, t.id))),
    )
  }
  return c.json({ ok: true, updated, total: targets.length })
})

/**
 * PATCH /api/orders/:id — bidirectional order editing for BOTH buyer (請購者)
 * and runner (代購者) while the order is active.
 * - Buyer before buying (`requested`/`accepted`): may edit itemText, qty
 *   (checked against offer capacity), note, mealPriceEst, and feeAmount (on requests).
 * - Buyer after buying starts (`buying`..`picked_up`): may still edit note and
 *   mealPriceActual, while itemText/qty changes require runner action (`409 locked_after_buying`).
 * - Runner (any active status): may edit itemText, qty (respects capacity),
 *   note, mealPriceEst, mealPriceActual, and feeAmount.
 * Records an `order_edited` timeline event with before/after diffs and syncs
 * both the order and its parent post's shopping list in real time.
 */
orders.patch('/:id', async (c) => {
  const user = c.get('user')
  const order = await loadOrderWithPost(c.env.DB, c.req.param('id') ?? '')
  if (!order) return c.json({ error: 'not_found' }, 404)
  const role = roleOf(order, order.author_id, user.id)
  if (!role) return c.json({ error: 'not_participant' }, 403)
  if (await blockedAmongParticipants(c.env.DB, order, order.author_id)) {
    return c.json({ error: 'blocked' }, 403)
  }
  if (order.status === 'settled' || order.status === 'cancelled' || order.status === 'expired') {
    return c.json({ error: 'order_terminal' }, 409)
  }

  const parsed = editOrderSchema.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return c.json({ error: 'invalid_body', issues: parsed.error.issues }, 400)
  const d = parsed.data

  const buyerPreBuying = order.status === 'requested' || order.status === 'accepted'
  const nextItem = d.itemText !== undefined ? (d.itemText?.trim() || null) : order.item_text
  const nextQty = d.qty !== undefined ? d.qty : order.qty
  const nextNote = d.note !== undefined ? (d.note?.trim() || null) : order.note
  const nextPriceEst = d.mealPriceEst !== undefined ? d.mealPriceEst : order.meal_price_est
  const nextPriceActual = d.mealPriceActual !== undefined ? d.mealPriceActual : order.meal_price_actual
  const nextFee = d.feeAmount !== undefined ? d.feeAmount : order.fee_amount
  const prevPaid = order.paid_at != null
  const nextPaid = d.paid !== undefined ? d.paid : prevPaid
  const now = Date.now()
  const nextPaidAt =
    d.paid === undefined ? (order.paid_at ?? null) : d.paid ? (order.paid_at ?? now) : null

  if (role === 'buyer' && nextPaid !== prevPaid) {
    return c.json({ error: 'paid_runner_only' }, 403)
  }
  if (role === 'buyer' && !buyerPreBuying) {
    const lockedChanged =
      nextItem !== order.item_text ||
      nextQty !== order.qty ||
      nextPriceEst !== order.meal_price_est ||
      nextFee !== order.fee_amount
    if (lockedChanged) {
      return c.json({ error: 'locked_after_buying' }, 409)
    }
  }
  if (role === 'buyer' && nextFee !== order.fee_amount && order.post_kind === 'offer') {
    return c.json({ error: 'fee_runner_only' }, 403)
  }

  const changes: Record<string, [unknown, unknown]> = {}
  if (nextItem !== order.item_text) changes.item_text = [order.item_text, nextItem]
  if (nextQty !== order.qty) changes.qty = [order.qty, nextQty]
  if (nextNote !== order.note) changes.note = [order.note, nextNote]
  if (nextPriceEst !== order.meal_price_est) changes.meal_price_est = [order.meal_price_est, nextPriceEst]
  if (nextPriceActual !== order.meal_price_actual) {
    changes.meal_price_actual = [order.meal_price_actual, nextPriceActual]
  }
  if (nextFee !== order.fee_amount) changes.fee_amount = [order.fee_amount, nextFee]
  if (nextPaid !== prevPaid) changes.paid = [prevPaid, nextPaid]

  if (Object.keys(changes).length === 0) {
    return c.json({ ok: true, unchanged: true, order: toPublicOrder(order) })
  }

  const db = c.env.DB
  const needsCapCheck =
    order.post_id != null &&
    order.post_kind === 'offer' &&
    order.capacity != null &&
    nextQty > order.qty

  const updateRes = needsCapCheck
    ? await db
        .prepare(
          `UPDATE orders
              SET item_text = ?, qty = ?, note = ?, meal_price_est = ?,
                  meal_price_actual = ?, fee_amount = ?, paid_at = ?, updated_at = ?
            WHERE id = ? AND status = ?
              AND ((SELECT COALESCE(SUM(qty), 0) FROM orders
                     WHERE post_id = ? AND status IN ${ACTIVE_SQL}) - qty + ?) <= ?`,
        )
        .bind(
          nextItem,
          nextQty,
          nextNote,
          nextPriceEst,
          nextPriceActual,
          nextFee,
          nextPaidAt,
          now,
          order.id,
          order.status,
          order.post_id,
          nextQty,
          order.capacity,
        )
        .run()
    : await db
        .prepare(
          `UPDATE orders
              SET item_text = ?, qty = ?, note = ?, meal_price_est = ?,
                  meal_price_actual = ?, fee_amount = ?, paid_at = ?, updated_at = ?
            WHERE id = ? AND status = ?`,
        )
        .bind(
          nextItem,
          nextQty,
          nextNote,
          nextPriceEst,
          nextPriceActual,
          nextFee,
          nextPaidAt,
          now,
          order.id,
          order.status,
        )
        .run()

  if ((updateRes.meta?.changes ?? 0) === 0) {
    return c.json({ error: needsCapCheck ? 'capacity_full' : 'conflict' }, 409)
  }

  const eventId = crypto.randomUUID()
  const stmts: D1PreparedStatement[] = [
    db
      .prepare(
        'INSERT INTO order_events (id, order_id, type, actor_id, at, data) VALUES (?, ?, ?, ?, ?, ?)',
      )
      .bind(
        eventId,
        order.id,
        'order_edited',
        user.id,
        now,
        JSON.stringify({ actor_role: role, changes }),
      ),
  ]

  const participants = counterpartRecipients(order, order.author_id, user.id)
  const jobs: NotificationJob[] = []
  if (order.post_id != null) {
    for (const recipientId of participants) {
      const job = orderNotifyJob(order.post_id, order.id, eventId, recipientId, 'order_edited')
      jobs.push(job)
      stmts.push(buildOrderConditionalOutboxInsert(db, job, order.id, order.status))
    }
  } else {
    for (const recipientId of participants) {
      stmts.push(
        db
          .prepare(
            `INSERT INTO notifications (id, user_id, dedupe_key, kind, post_id, payload, created_at)
             VALUES (?, ?, ?, 'order_update', NULL, ?, ?)
             ON CONFLICT (dedupe_key) DO NOTHING`,
          )
          .bind(
            crypto.randomUUID(),
            recipientId,
            `order_edited:${eventId}:${recipientId}`,
            JSON.stringify({ orderId: order.id, eventType: 'order_edited' }),
            now,
          ),
      )
    }
  }

  await db.batch(stmts)
  fireJobs(c, jobs)
  broadcastRealtime(c.env, c.executionCtx, { scope: 'order', id: order.id, reason: 'order_edited' })
  c.executionCtx.waitUntil(syncTelegramOrderCards(c.env, order.id))
  if (order.post_id) {
    broadcastRealtime(c.env, c.executionCtx, { scope: 'post', id: order.post_id, reason: 'order_edited' })
  }

  return c.json({
    ok: true,
    order: toPublicOrder({
      ...order,
      item_text: nextItem,
      qty: nextQty,
      note: nextNote,
      meal_price_est: nextPriceEst,
      meal_price_actual: nextPriceActual,
      fee_amount: nextFee,
      updated_at: now,
    }),
  })
})

const orderSharePatchSchema = z.object({
  sharePayment: z.boolean().nullable().optional(),
  shareContact: z.boolean().nullable().optional(),
})

/** v0.7: Fetch own sharing state + counterparty's explicitly shared payment/contact info. */
orders.get('/:id/share-info', async (c) => {
  const user = c.get('user')
  const orderId = c.req.param('id') ?? ''
  const info = await getOrderShareInfo(c.env, orderId, user.id)
  if (!info) return c.json({ error: 'not_found' }, 404)
  return c.json(info)
})

/** v0.7: Toggle per-order payment/contact sharing (grant or revoke anytime). */
orders.put('/:id/share-info', async (c) => {
  const user = c.get('user')
  const orderId = c.req.param('id') ?? ''
  const parsed = orderSharePatchSchema.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return c.json({ error: 'invalid_body' }, 400)

  const order = await c.env.DB.prepare('SELECT id, buyer_id, runner_id, status FROM orders WHERE id = ?')
    .bind(orderId)
    .first<{ id: string; buyer_id: string; runner_id: string; status: string }>()
  if (!order) return c.json({ error: 'not_found' }, 404)
  if (order.buyer_id !== user.id && order.runner_id !== user.id) {
    return c.json({ error: 'not_participant' }, 403)
  }

  const existing = await c.env.DB.prepare(
    'SELECT share_payment, share_contact FROM order_info_shares WHERE order_id = ? AND user_id = ?',
  )
    .bind(orderId, user.id)
    .first<{ share_payment: number | null; share_contact: number | null }>()
    .catch(() => null)

  const nextPay =
    parsed.data.sharePayment === undefined
      ? (existing?.share_payment ?? null)
      : parsed.data.sharePayment === null
        ? null
        : parsed.data.sharePayment
          ? 1
          : 0
  const nextContact =
    parsed.data.shareContact === undefined
      ? (existing?.share_contact ?? null)
      : parsed.data.shareContact === null
        ? null
        : parsed.data.shareContact
          ? 1
          : 0

  await c.env.DB.prepare(
    `INSERT INTO order_info_shares (order_id, user_id, share_payment, share_contact, updated_at)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (order_id, user_id) DO UPDATE SET
       share_payment = excluded.share_payment,
       share_contact = excluded.share_contact,
       updated_at = excluded.updated_at`,
  )
    .bind(orderId, user.id, nextPay, nextContact, Date.now())
    .run()

  broadcastRealtime(c.env, c.executionCtx, { scope: 'order', id: orderId, reason: 'share_info' })
  const info = await getOrderShareInfo(c.env, orderId, user.id)
  return c.json({ ok: true, ...(info ?? {}) })
})

