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
  BUYER_CANCEL_FROM,
  MEAL_PRICE_MAX,
  OFFER_HOST_CANCEL_FROM,
  TRANSITIONS,
  cancelAllowed,
  conditionalEventStmt,
  counterpartRecipients,
  isHostDecline,
  nextActionsFor,
  orderNotifyJob,
  roleOf,
  type OrderStatus,
} from '../orders/core.ts'
import { broadcastRealtime } from '../durable-objects/realtime-hub.ts'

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
})

async function blockedAmongParticipants(
  db: D1Database,
  order: { buyer_id: string; runner_id: string },
  authorId: string,
): Promise<boolean> {
  const pair = async (a: string, b: string) =>
    a !== b &&
    Boolean(
      await db
        .prepare(
          `SELECT 1 AS ok FROM blocks
            WHERE (user_id = ?1 AND blocked_user_id = ?2)
               OR (user_id = ?2 AND blocked_user_id = ?1)`,
        )
        .bind(a, b)
        .first(),
    )
  return (
    (await pair(order.buyer_id, authorId)) ||
    (await pair(order.buyer_id, order.runner_id)) ||
    (await pair(order.runner_id, authorId))
  )
}

async function loadOrderWithPost(db: D1Database, orderId: string) {
  return db
    .prepare(
      `SELECT o.id, o.post_id, o.private_request_id, o.source, o.buyer_id, o.runner_id, o.item_text, o.note, o.qty,
              o.meal_price_est, o.meal_price_actual, o.fee_amount, o.status,
              o.created_at, o.updated_at, o.legacy_ref,
              CASE WHEN p.author_id IS NOT NULL THEN p.author_id
                   WHEN pr.kind = 'ask_buy' THEN o.buyer_id
                   ELSE o.runner_id END AS author_id,
              COALESCE(p.kind, CASE WHEN pr.kind = 'ask_buy' THEN 'request' ELSE 'offer' END) AS post_kind,
              COALESCE(p.status, 'open') AS post_status, p.cutoff_at,
              pr.kind AS pr_kind, pr.body AS pr_body
       FROM orders o
       LEFT JOIN posts p ON p.id = o.post_id
       LEFT JOIN private_requests pr ON pr.id = o.private_request_id
       WHERE o.id = ?`,
    )
    .bind(orderId)
    .first<
      {
        id: string
        post_id: string | null
        private_request_id: string | null
        source: string
        buyer_id: string
        runner_id: string
        item_text: string | null
        note: string | null
        qty: number
        meal_price_est: number | null
        meal_price_actual: number | null
        fee_amount: number
        status: OrderStatus
        created_at: number
        updated_at: number
        legacy_ref: string | null
        author_id: string
        post_kind: 'request' | 'offer'
        post_status: string
        cutoff_at: number | null
        pr_kind: 'ask_buy' | 'offer_run' | null
        pr_body: string | null
      }
    >()
}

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
                o.meal_price_est, o.meal_price_actual, o.fee_amount, o.status,
                o.created_at, o.updated_at, o.legacy_ref,
                CASE WHEN p.author_id IS NOT NULL THEN p.author_id
                     WHEN pr.kind = 'ask_buy' THEN o.buyer_id
                     ELSE o.runner_id END AS author_id,
                COALESCE(p.kind, CASE WHEN pr.kind = 'ask_buy' THEN 'request' ELSE 'offer' END) AS post_kind,
                COALESCE(p.status, 'open') AS post_status, p.cutoff_at,
                COALESCE(p.body, pr.body) AS post_body, s.canonical_name AS store_name,
                COALESCE(au.name, sender.name) AS author_name, ru.name AS runner_name, bu.name AS buyer_name,
                pp.name AS pickup_point_name
         FROM orders o
         LEFT JOIN posts p ON p.id = o.post_id
         LEFT JOIN private_requests pr ON pr.id = o.private_request_id
         LEFT JOIN user au ON au.id = p.author_id
         LEFT JOIN user sender ON sender.id = pr.from_user_id
         JOIN user ru ON ru.id = o.runner_id
         JOIN user bu ON bu.id = o.buyer_id
         LEFT JOIN stores s ON s.id = p.store_id
         LEFT JOIN pickup_points pp ON pp.id = p.pickup_point_id
         WHERE o.${column} = ?
         ORDER BY o.updated_at DESC LIMIT 50`,
      )
      .bind(user.id)
      .all<Record<string, unknown>>()
    return res.results ?? []
  }

  const asBuyer = await selectOrders('buyer_id')
  const asRunner = await selectOrders('runner_id')

  const ids = [...new Set([...asBuyer, ...asRunner].map((r) => String(r.id)))]
  const eventsByOrder = new Map<string, unknown[]>()
  if (ids.length > 0) {
    const placeholders = ids.map(() => '?').join(',')
    const evs = await db
      .prepare(
        `SELECT id, order_id, type, actor_id, at, data FROM order_events
          WHERE order_id IN (${placeholders}) ORDER BY at, rowid`,
      )
      .bind(...ids)
      .all<Record<string, unknown>>()
    for (const e of evs.results ?? []) {
      const list = eventsByOrder.get(String(e.order_id)) ?? []
      list.push(e)
      eventsByOrder.set(String(e.order_id), list)
    }
  }

  const decorate = (rows: Record<string, unknown>[], role: 'buyer' | 'runner') => {
    const now = Date.now()
    return rows.map((r) => {
      const isClaimOrder = r.post_kind === 'request'
      const terminal = r.status === 'cancelled' || r.status === 'expired'
      return {
        role,
        order: toPublicOrder(r as never),
        post: {
          id: r.post_id,
          kind: r.post_kind,
          body: String(r.post_body ?? '').slice(0, 60),
          status: effectiveStatus(r as never, now),
          store_name: r.store_name ?? null,
          author_name: r.author_name,
          runner_name: r.runner_name,
          buyer_name: r.buyer_name,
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
        events: (eventsByOrder.get(String(r.id)) ?? []).map((e) => {
          const ev = e as Record<string, unknown>
          return {
            id: ev.id,
            type: ev.type,
            actor_id: ev.actor_id,
            at: ev.at,
            data: ev.data ? safeParse(String(ev.data)) : null,
          }
        }),
      }
    })
  }

  return c.json({ buyer: decorate(asBuyer, 'buyer'), runner: decorate(asRunner, 'runner') })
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
  const order = await loadOrderWithPost(c.env.DB, c.req.param('id') ?? '')
  if (!order) return c.json({ error: 'not_found' }, 404)
  const role = roleOf(order, order.author_id, user.id)
  if (!role) return c.json({ error: 'not_participant' }, 403)

  const parsed = transitionSchema.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return c.json({ error: 'invalid_body', issues: parsed.error.issues }, 400)
  const { action, mealPriceActual } = parsed.data

  // A block between participants freezes an existing order: only winding it
  // down (cancel, or the offer host's decline — same winding-down
  // semantics, P0) remains (PM decision, R1.5 block semantics).
  if (
    action !== 'cancel' &&
    action !== 'decline' &&
    (await blockedAmongParticipants(c.env.DB, order, order.author_id))
  ) {
    return c.json({ error: 'blocked' }, 403)
  }

  // Resolve the transition (role + from -> to). `cancel`/`decline` have
  // post-kind and role-specific status sets (P0); everything else is the
  // table in orders/core.ts. The request author (who IS the buyer of
  // their post's order) may only cancel before buying starts; the offer
  // group host keeps wide cancel authority, and their pre-buying cancel
  // is recorded as an explicit `decline` (P0-2).
  const isPostAuthor = order.author_id === user.id
  const postKind = order.post_kind
  let fromList: OrderStatus[]
  let to: OrderStatus
  let eventType = action
  if (action === 'cancel' || action === 'decline') {
    const decline = isHostDecline(postKind, isPostAuthor, role, order.status)
    if (order.status === 'cancelled') return c.json({ ok: true, idempotent: true })
    if (action === 'decline') {
      if (!decline) return c.json({ error: 'invalid_transition' }, 409)
      fromList = BUYER_CANCEL_FROM
    } else {
      const declineAlias = decline && ['requested', 'accepted'].includes(order.status)
      if (
        !declineAlias &&
        !cancelAllowed(postKind, isPostAuthor, role, order.status)
      ) {
        return c.json({ error: 'invalid_transition' }, 409)
      }
      fromList = declineAlias
        ? BUYER_CANCEL_FROM
        : postKind === 'offer' && isPostAuthor
          ? OFFER_HOST_CANCEL_FROM
          : role === 'buyer'
            ? BUYER_CANCEL_FROM
            : []
    }
    if (fromList.length === 0) return c.json({ error: 'invalid_transition' }, 409)
    if (decline && action === 'cancel') eventType = 'decline'
    to = 'cancelled'
  } else {
    const rule = TRANSITIONS[action]
    if (!rule || !rule.roles.includes(role)) {
      return c.json({ error: 'invalid_transition' }, 409)
    }
    if (action === 'runner_released' && order.post_kind !== 'request') {
      // offer runners ARE the author; "stepping back" only exists in the
      // claimed-request flow.
      return c.json({ error: 'invalid_transition' }, 409)
    }
    if (order.status === rule.to) {
      // idempotent resend: already there (e.g. the other party settled
      // first) - 200 without duplicating events or notifications.
      return c.json({ ok: true, idempotent: true })
    }
    if (!rule.from.includes(order.status)) {
      return c.json({ error: 'invalid_transition' }, 409)
    }
    fromList = rule.from
    to = rule.to
  }

  if (action === 'mark_bought' && mealPriceActual == null) {
    return c.json({ error: 'price_required' }, 400)
  }

  const db = c.env.DB
  const now = Date.now()
  const eventId = crypto.randomUUID()
  const participants = counterpartRecipients(order, order.author_id, user.id)

  // The guarded UPDATE IS the mutex - run it alone first and branch on the
  // result. Downstream writes (event, outbox, cascade) then go in a second
  // batch. Why not one batch: statements inside a batch are fixed before
  // execution, so a conditional INSERT only sees "the order now has the
  // target status" - and when the CONCURRENT LOSER of a same-target race
  // (double-clicked settle) evaluates that condition after the winner
  // committed, it would duplicate the event and the notification. Splitting
  // the batch is what lets us branch on the guard, which is the only
  // correct gate for "I am the one who transitioned this order".
  // The downstream statements STILL carry their WHERE EXISTS guards
  // (defense in depth, per design A-1).
  const guard = db
    .prepare(
      `UPDATE orders
         SET status = ?,
             meal_price_actual = ${action === 'mark_bought' ? '?' : 'meal_price_actual'},
             updated_at = ?
       WHERE id = ? AND status IN (${fromList.map((s) => `'${s}'`).join(',')})`,
    )
    .bind(
      ...(action === 'mark_bought'
        ? [to, mealPriceActual as number, now, order.id]
        : [to, now, order.id]),
    )
  const guardRes = await guard.run()
  if ((guardRes.meta?.changes ?? 0) === 0) {
    const cur = await loadOrderWithPost(db, order.id)
    if (!cur) return c.json({ error: 'not_found' }, 404)
    if (cur.status === to) return c.json({ ok: true, idempotent: true })
    return c.json({ error: 'invalid_transition' }, 409)
  }

  const stmts: D1PreparedStatement[] = [
    conditionalEventStmt(
      db,
      {
        id: eventId,
        orderId: order.id,
        type: eventType,
        actorId: user.id,
        at: now,
        data: action === 'mark_bought' ? { meal_price_actual: mealPriceActual } : undefined,
      },
      order.id,
      to,
    ),
  ]

  if (action === 'runner_released') {
    // Everything downstream is bound to THIS order winning (mandatory fix
    // from the design review): the claims delete and the post reopening
    // only fire when our order really moved to 'cancelled'. A post past
    // its cutoff does NOT sit in 'claimed' occupying the author's cap -
    // it goes to its terminal 'expired' state instead.
    // (P0: the bound condition's ids are parameter-bound, not interpolated.)
    const bound =
      "EXISTS (SELECT 1 FROM orders WHERE id = ? AND status = 'cancelled' AND runner_id = ?)"
    const boundArgs = [order.id, user.id]
    stmts.push(
      db.prepare(
        `DELETE FROM claims WHERE post_id = ? AND responder_id = ? AND ${bound}`,
      ).bind(order.post_id, user.id, ...boundArgs),
      db.prepare(
        `UPDATE posts SET status = 'open'
          WHERE id = ? AND status = 'claimed'
            AND (cutoff_at IS NULL OR cutoff_at >= ?)
            AND ${bound}`,
      ).bind(order.post_id, now, ...boundArgs),
      db.prepare(
        `UPDATE posts SET status = 'expired', closed_at = ?
          WHERE id = ? AND status = 'claimed'
            AND cutoff_at IS NOT NULL AND cutoff_at < ?
            AND ${bound}`,
      ).bind(now, order.post_id, now, ...boundArgs),
    )
  }

  const jobs: NotificationJob[] = []
  if (order.post_id != null) {
    // Post-based orders notify through the reliable outbox (post-bound).
    for (const recipientId of participants) {
      const job = orderNotifyJob(order.post_id, order.id, eventId, recipientId, eventType)
      jobs.push(job)
      stmts.push(buildOrderConditionalOutboxInsert(db, job, order.id, to))
    }
  }
  // Private-request orders (post_id NULL) skip the outbox: order_update is
  // in-app only, and the accept/decline already notified both parties. The
  // order_events timeline still records every transition for /mine.

  await db.batch(stmts)
  fireJobs(c, jobs)
  // Realtime: signal the order changed (clients re-fetch /mine or the order).
  broadcastRealtime(c.env, c.executionCtx, { scope: 'order', id: order.id, reason: eventType })
  return c.json({ ok: true, order: toPublicOrder({ ...order, status: to, updated_at: now }) })
})

