import { outboxIdFor, type NotificationJob } from '../notify/outbox.ts'

/**
 * R2 orders core: shared constants, statement builders and the transition
 * table used by both worker/routes/posts.ts (join/leave/claim/close) and
 * worker/routes/orders.ts (the my-orders timeline API).
 *
 * Every state change is a CONDITIONAL UPDATE keyed on the expected prior
 * status (D1 has one writer and SQLite serializes writes, so exactly one
 * concurrent caller sees changes=1). Everything written in the same batch
 * after it (events, outbox rows) is itself conditional on the order now
 * having the target status - statements in a batch are fixed before send,
 * so branching on results is not possible (design review A-1).
 */

// API-side meal-price bound. The DB CHECK keeps the historical 100000
// ceiling (backfilled rows must never be dropped by a CHECK); this constant
// is what NEW writes accept. Raise deliberately, in one place.
export const MEAL_PRICE_MAX = 10_000
// Seats an offer run may declare (posts.capacity). NULL = unlimited.
export const MAX_CAPACITY = 50

export type OrderStatus =
  | 'requested'
  | 'accepted'
  | 'buying'
  | 'bought'
  | 'at_pickup'
  | 'picked_up'
  | 'settled'
  | 'cancelled'
  | 'expired'

/** Orders that still occupy a seat in their run (capacity accounting). */
export const ACTIVE_STATUSES: OrderStatus[] = [
  'accepted',
  'buying',
  'bought',
  'at_pickup',
  'picked_up',
]
export const ACTIVE_SQL = `(${ACTIVE_STATUSES.map((s) => `'${s}'`).join(',')})`

export type OrderEvent = {
  id: string
  orderId: string
  type: string
  actorId: string | null
  at: number
  data?: unknown
}

function bindEvent(db: D1Database, ev: OrderEvent) {
  return db
    .prepare(
      'INSERT INTO order_events (id, order_id, type, actor_id, at, data) VALUES (?, ?, ?, ?, ?, ?)',
    )
    .bind(
      ev.id,
      ev.orderId,
      ev.type,
      ev.actorId,
      ev.at,
      ev.data === undefined ? null : JSON.stringify(ev.data),
    )
}

export function eventStmt(db: D1Database, ev: OrderEvent) {
  return bindEvent(db, ev)
}

/** Event that only lands when the guarded transition in the SAME batch
 *  won (the order really has `requireStatus` now). */
export function conditionalEventStmt(
  db: D1Database,
  ev: OrderEvent,
  requireOrderId: string,
  requireStatus: OrderStatus,
) {
  return db
    .prepare(
      `INSERT INTO order_events (id, order_id, type, actor_id, at, data)
       SELECT ?, ?, ?, ?, ?, ?
       WHERE EXISTS (SELECT 1 FROM orders WHERE id = ? AND status = ?)
       ON CONFLICT(id) DO NOTHING`,
    )
    .bind(
      ev.id,
      ev.orderId,
      ev.type,
      ev.actorId,
      ev.at,
      ev.data === undefined ? null : JSON.stringify(ev.data),
      requireOrderId,
      requireStatus,
    )
}

/**
 * In-app notification for one transition for one recipient. The outbox id
 * suffix is `<event id>:<recipient>`: each transition event is unique (so
 * a rejoin cycle never dedupes away a second notification), and an event
 * that notifies several participants produces one row per recipient
 * instead of swallowing all but the first (design review E-1).
 */
export function orderNotifyJob(
  postId: string,
  orderId: string,
  eventId: string,
  recipientId: string,
  eventType: string,
): NotificationJob {
  return {
    type: 'notification',
    kind: 'order_update',
    postId,
    orderId,
    recipientId,
    eventType,
    dedupeSuffix: eventId,
    outboxId: outboxIdFor('order_update', postId, `${eventId}:${recipientId}`),
  }
}

/** The counterparties of a transition: participants except the actor. */
export function counterpartRecipients(
  order: { buyer_id: string; runner_id: string },
  authorId: string,
  actorId: string,
): string[] {
  return [...new Set([order.buyer_id, order.runner_id, authorId])].filter(
    (id) => id !== actorId,
  )
}

export type OrderActorRole = 'buyer' | 'runner' | 'author'

export function roleOf(
  order: { buyer_id: string; runner_id: string },
  authorId: string,
  userId: string,
): OrderActorRole | null {
  if (order.buyer_id === userId) return 'buyer'
  if (order.runner_id === userId) return 'runner'
  if (authorId === userId) return 'author'
  return null
}

/**
 * The transition table (role x status x action), design §3.
 * `cancel` is intentionally absent: buyer and author may cancel from
 * different status sets, handled explicitly in the route.
 */
export const TRANSITIONS: Record<
  string,
  { from: OrderStatus[]; to: OrderStatus; roles: OrderActorRole[] }
> = {
  start_buying: { from: ['accepted'], to: 'buying', roles: ['runner'] },
  mark_bought: { from: ['buying'], to: 'bought', roles: ['runner'] },
  arrived: { from: ['bought'], to: 'at_pickup', roles: ['runner'] },
  picked_up: { from: ['at_pickup'], to: 'picked_up', roles: ['buyer'] },
  settle: { from: ['at_pickup', 'picked_up'], to: 'settled', roles: ['buyer', 'runner'] },
  decline: { from: ['requested'], to: 'cancelled', roles: ['author'] },
  // The claimed helper steps back before buying (B non-blocking-2): the
  // request returns to the author (or expires if past its cutoff).
  runner_released: { from: ['accepted'], to: 'cancelled', roles: ['runner'] },
}

/** Buyer cancel: only before buying started. The POST AUTHOR may cancel
 *  orders of their own post up to at_pickup (after handoff only settle
 *  remains - B non-blocking-1). Note for offer runs the author IS the
 *  runner, so the author flag - not the resolved role - carries that
 *  authority. Claim-order runners have no plain cancel: they step back
 *  via runner_released. */
export function cancelAllowed(
  role: OrderActorRole,
  status: OrderStatus,
  isPostAuthor = false,
): boolean {
  if (isPostAuthor)
    return ['requested', 'accepted', 'buying', 'bought', 'at_pickup'].includes(status)
  if (role === 'buyer') return status === 'requested' || status === 'accepted'
  return false
}

/** What the UI may offer this role for this order right now. */
export function nextActionsFor(
  role: OrderActorRole,
  status: OrderStatus,
  isClaimOrder: boolean,
  isPostAuthor = false,
): string[] {
  const actions: string[] = []
  for (const [action, rule] of Object.entries(TRANSITIONS)) {
    if (action === 'runner_released' && (!isClaimOrder || role !== 'runner')) continue
    if (rule.roles.includes(role) && rule.from.includes(status)) actions.push(action)
  }
  if (cancelAllowed(role, status, isPostAuthor)) actions.push('cancel')
  return actions
}
