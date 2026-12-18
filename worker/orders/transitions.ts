/**
 * Shared domain execution services for order transitions, order chat messages,
 * private request accept/decline, and group quick-claim.
 *
 * Used identically by HTTP API routes (Web + Mini App) AND Telegram Webhook
 * (callback_query + Bot API 10.4 widget_query) so every channel obeys the
 * exact same conditional-UPDATE state machine, block checks, outbox, and
 * realtime broadcast invariants.
 */

import { broadcastRealtime } from '../durable-objects/realtime-hub.ts'
import { postGroupSystemMessage } from '../chat/group-messages.ts'
import { getUserSuspension } from '../moderation/guard.ts'
import {
  buildOrderConditionalOutboxInsert,
  sendOutboxJob,
  type NotificationJob,
} from '../notify/outbox.ts'
import {
  BUYER_CANCEL_FROM,
  OFFER_HOST_CANCEL_FROM,
  TRANSITIONS,
  cancelAllowed,
  conditionalEventStmt,
  counterpartRecipients,
  isHostDecline,
  orderNotifyJob,
  roleOf,
  type OrderStatus,
} from './core.ts'
import {
  notifyTelegramChatMessage,
  refreshTelegramPostCards,
  syncTelegramOrderCards,
} from '../telegram/sync.ts'

const OPEN_MARKETPLACE_CHANNEL = 'open-marketplace'
const MAX_FEE_OFFERED = 500

export type ExecCtxLike = {
  waitUntil(promise: Promise<unknown>): void
}

export type OrderWithPostRow = {
  id: string
  post_id: string | null
  private_request_id: string | null
  source: string
  buyer_id: string
  runner_id: string
  paid_at?: number | null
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
  capacity: number | null
  pr_kind: 'ask_buy' | 'offer_run' | null
  pr_body: string | null
}

export async function loadOrderWithPost(
  db: D1Database,
  orderId: string,
): Promise<OrderWithPostRow | null> {
  return db
    .prepare(
      `SELECT o.id, o.post_id, o.private_request_id, o.source, o.buyer_id, o.runner_id, o.item_text, o.note, o.qty,
              o.meal_price_est, o.meal_price_actual, o.paid_at, o.fee_amount, o.status,
              o.created_at, o.updated_at, o.legacy_ref,
              CASE WHEN p.author_id IS NOT NULL THEN p.author_id
                   WHEN pr.kind = 'ask_buy' THEN o.buyer_id
                   ELSE o.runner_id END AS author_id,
              COALESCE(p.kind, CASE WHEN pr.kind = 'ask_buy' THEN 'request' ELSE 'offer' END) AS post_kind,
              COALESCE(p.status, 'open') AS post_status, p.cutoff_at, p.capacity,
              pr.kind AS pr_kind, pr.body AS pr_body
       FROM orders o
       LEFT JOIN posts p ON p.id = o.post_id
       LEFT JOIN private_requests pr ON pr.id = o.private_request_id
       WHERE o.id = ?`,
    )
    .bind(orderId)
    .first<OrderWithPostRow>()
}

export async function blockedAmongParticipants(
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

export function fireOutboxJobs(env: Env, ctx: ExecCtxLike, jobs: NotificationJob[]) {
  if (jobs.length === 0) return
  ctx.waitUntil(
    (async () => {
      for (const job of jobs) {
        const outcome = await sendOutboxJob(env.DB, env.NOTIFY_QUEUE, job)
        if (outcome === 'retry') {
          console.error('[orders] queue send failed; outbox drain will retry', job.outboxId)
          const stub = env.FEED_CHANNELS.get(env.FEED_CHANNELS.idFromName(OPEN_MARKETPLACE_CHANNEL))
          await stub
            .wakeSoon()
            .catch((err: unknown) => console.error('[orders] wakeSoon failed', String(err)))
        }
      }
    })(),
  )
}

export type TransitionAction =
  | 'start_buying'
  | 'mark_bought'
  | 'arrived'
  | 'picked_up'
  | 'settle'
  | 'cancel'
  | 'decline'
  | 'runner_released'

export type TransitionResult =
  | {
      ok: true
      idempotent?: boolean
      order?: OrderWithPostRow
      toStatus?: OrderStatus
    }
  | { ok: false; status: 400 | 403 | 404 | 409; error: string }

export async function executeOrderTransition(
  env: Env,
  ctx: ExecCtxLike,
  input: {
    orderId: string
    actorId: string
    action: TransitionAction
    mealPriceActual?: number | null
    detail?: string | null
    etaAt?: number | null
    pickupLocation?: string | null
  },
): Promise<TransitionResult> {
  const db = env.DB
  const order = await loadOrderWithPost(db, input.orderId)
  if (!order) return { ok: false, status: 404, error: 'not_found' }

  const role = roleOf(order, order.author_id, input.actorId)
  if (!role) return { ok: false, status: 403, error: 'not_participant' }

  const { action, mealPriceActual, detail, etaAt, pickupLocation } = input

  if (
    action !== 'cancel' &&
    action !== 'decline' &&
    (await blockedAmongParticipants(db, order, order.author_id))
  ) {
    return { ok: false, status: 403, error: 'blocked' }
  }

  const isPostAuthor = order.author_id === input.actorId
  const postKind = order.post_kind
  let fromList: OrderStatus[]
  let to: OrderStatus
  let eventType: string = action

  if (action === 'cancel' || action === 'decline') {
    const decline = isHostDecline(postKind, isPostAuthor, role, order.status)
    if (order.status === 'cancelled') return { ok: true, idempotent: true, toStatus: 'cancelled' }
    if (action === 'decline') {
      if (!decline) return { ok: false, status: 409, error: 'invalid_transition' }
      fromList = BUYER_CANCEL_FROM
    } else {
      const declineAlias = decline && ['requested', 'accepted'].includes(order.status)
      if (!declineAlias && !cancelAllowed(postKind, isPostAuthor, role, order.status)) {
        return { ok: false, status: 409, error: 'invalid_transition' }
      }
      fromList = declineAlias
        ? BUYER_CANCEL_FROM
        : postKind === 'offer' && isPostAuthor
          ? OFFER_HOST_CANCEL_FROM
          : role === 'buyer'
            ? BUYER_CANCEL_FROM
            : []
    }
    if (fromList.length === 0) return { ok: false, status: 409, error: 'invalid_transition' }
    if (decline && action === 'cancel') eventType = 'decline'
    to = 'cancelled'
  } else {
    const rule = TRANSITIONS[action]
    if (!rule || !rule.roles.includes(role)) {
      return { ok: false, status: 409, error: 'invalid_transition' }
    }
    if (action === 'runner_released' && order.post_kind !== 'request') {
      return { ok: false, status: 409, error: 'invalid_transition' }
    }
    if (order.status === rule.to) {
      return { ok: true, idempotent: true, toStatus: rule.to }
    }
    if (!rule.from.includes(order.status)) {
      return { ok: false, status: 409, error: 'invalid_transition' }
    }
    fromList = rule.from
    to = rule.to
  }

  if (action === 'mark_bought' && mealPriceActual == null) {
    return { ok: false, status: 400, error: 'price_required' }
  }

  const now = Date.now()
  const eventId = crypto.randomUUID()
  const participants = counterpartRecipients(order, order.author_id, input.actorId)

  const updatePrice =
    mealPriceActual != null &&
    (action === 'mark_bought' || action === 'arrived' || action === 'picked_up' || action === 'settle')

  const guard = db
    .prepare(
      `UPDATE orders
          SET status = ?,
              meal_price_actual = ${updatePrice ? '?' : 'meal_price_actual'},
              updated_at = ?
        WHERE id = ? AND status IN (${fromList.map((s) => `'${s}'`).join(',')})`,
    )
    .bind(
      ...(updatePrice
        ? [to, mealPriceActual as number, now, order.id]
        : [to, now, order.id]),
    )
  const guardRes = await guard.run()
  if ((guardRes.meta?.changes ?? 0) === 0) {
    const cur = await loadOrderWithPost(db, order.id)
    if (!cur) return { ok: false, status: 404, error: 'not_found' }
    if (cur.status === to) return { ok: true, idempotent: true, toStatus: to }
    return { ok: false, status: 409, error: 'invalid_transition' }
  }

  const eventData: Record<string, unknown> = {}
  if (updatePrice) eventData.meal_price_actual = mealPriceActual
  if (detail) eventData.detail = detail
  if (etaAt != null) eventData.eta_at = etaAt
  if (pickupLocation) eventData.pickup_location = pickupLocation

  const stmts: D1PreparedStatement[] = [
    conditionalEventStmt(
      db,
      {
        id: eventId,
        orderId: order.id,
        type: eventType,
        actorId: input.actorId,
        at: now,
        data: Object.keys(eventData).length > 0 ? eventData : undefined,
      },
      order.id,
      to,
    ),
  ]

  if (action === 'runner_released') {
    const bound =
      "EXISTS (SELECT 1 FROM orders WHERE id = ? AND status = 'cancelled' AND runner_id = ?)"
    const boundArgs = [order.id, input.actorId]
    stmts.push(
      db
        .prepare(`DELETE FROM claims WHERE post_id = ? AND responder_id = ? AND ${bound}`)
        .bind(order.post_id, input.actorId, ...boundArgs),
      db
        .prepare(
          `UPDATE posts SET status = 'open'
            WHERE id = ? AND status = 'claimed'
              AND (cutoff_at IS NULL OR cutoff_at >= ?)
              AND ${bound}`,
        )
        .bind(order.post_id, now, ...boundArgs),
      db
        .prepare(
          `UPDATE posts SET status = 'expired', closed_at = ?
            WHERE id = ? AND status = 'claimed'
              AND cutoff_at IS NOT NULL AND cutoff_at < ?
              AND ${bound}`,
        )
        .bind(now, order.post_id, now, ...boundArgs),
    )
  }

  const jobs: NotificationJob[] = []
  if (order.post_id != null) {
    for (const recipientId of participants) {
      const job = orderNotifyJob(order.post_id, order.id, eventId, recipientId, eventType)
      jobs.push(job)
      stmts.push(buildOrderConditionalOutboxInsert(db, job, order.id, to))
    }
  }

  await db.batch(stmts)
  fireOutboxJobs(env, ctx, jobs)
  broadcastRealtime(env, ctx, { scope: 'order', id: order.id, reason: eventType })
  if (order.post_id) {
    broadcastRealtime(env, ctx, { scope: 'post', id: order.post_id, reason: `order_${eventType}` })
    if (action === 'runner_released') {
      ctx.waitUntil(refreshTelegramPostCards(env, order.post_id))
    }
    if (to === 'at_pickup') {
      ctx.waitUntil(
        postGroupSystemMessage(
          env,
          ctx,
          order.post_id,
          `餐點已送達取貨點${pickupLocation ? `（${pickupLocation}）` : ''}，請團員前往取餐。`,
        ),
      )
    } else if (to === 'settled') {
      ctx.waitUntil(
        postGroupSystemMessage(env, ctx, order.post_id, '已有訂單完成取餐與付款結清。'),
      )
    } else if (to === 'picked_up') {
      ctx.waitUntil(
        postGroupSystemMessage(env, ctx, order.post_id, '已有團員完成取餐。'),
      )
    }
  }
  ctx.waitUntil(syncTelegramOrderCards(env, order.id))

  return {
    ok: true,
    toStatus: to,
    order: {
      ...order,
      status: to,
      meal_price_actual: updatePrice ? (mealPriceActual as number) : order.meal_price_actual,
      updated_at: now,
    },
  }
}

export async function sendOrderChatMessage(
  env: Env,
  ctx: ExecCtxLike,
  input: {
    orderId: string
    senderId: string
    senderName: string
    body: string
    imageR2Key?: string | null
    imageWidth?: number | null
    imageHeight?: number | null
  },
): Promise<
  | { ok: true; id: string; created_at: number }
  | { ok: false; status: 400 | 404 | 409; error: string }
> {
  const trimmed = input.body.trim()
  const imageR2Key = input.imageR2Key?.trim() || null
  if ((!trimmed && !imageR2Key) || trimmed.length > 1000) {
    return { ok: false, status: 400, error: 'invalid_body' }
  }
  const order = await env.DB.prepare(
    'SELECT id, post_id, buyer_id, runner_id, status FROM orders WHERE id = ?',
  )
    .bind(input.orderId)
    .first<{
      id: string
      post_id: string | null
      buyer_id: string
      runner_id: string
      status: string
    }>()
  if (!order) return { ok: false, status: 404, error: 'not_found' }
  if (order.buyer_id !== input.senderId && order.runner_id !== input.senderId) {
    return { ok: false, status: 404, error: 'not_found' }
  }
  if (order.status === 'settled' || order.status === 'cancelled') {
    return { ok: false, status: 409, error: 'read_only' }
  }

  let imageExpiresAt: number | null = null
  if (imageR2Key) {
    const tracked = await env.DB.prepare(
      `SELECT r2_key, expires_at
         FROM r2_media_objects
        WHERE r2_key = ? AND kind = 'chat' AND owner_id = ? AND order_id = ?`,
    )
      .bind(imageR2Key, input.senderId, order.id)
      .first<{ r2_key: string; expires_at: number | null }>()
    if (!tracked) {
      return { ok: false, status: 400, error: 'invalid_image' }
    }
    imageExpiresAt = tracked.expires_at ?? Date.now() + 7 * 24 * 3600_000
  }

  let conv = await env.DB.prepare('SELECT id FROM conversations WHERE order_id = ?')
    .bind(order.id)
    .first<{ id: string }>()
  if (!conv) {
    const convId = crypto.randomUUID()
    await env.DB.prepare('INSERT INTO conversations (id, order_id, created_at) VALUES (?, ?, ?)')
      .bind(convId, order.id, Date.now())
      .run()
    conv = { id: convId }
  }

  const id = crypto.randomUUID()
  const now = Date.now()
  await env.DB.prepare(
    `INSERT INTO messages
       (id, conversation_id, sender_id, body, created_at, image_r2_key, image_width, image_height, image_expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      id,
      conv.id,
      input.senderId,
      trimmed,
      now,
      imageR2Key,
      input.imageWidth ?? null,
      input.imageHeight ?? null,
      imageExpiresAt,
    )
    .run()

  const counterpartyId = order.buyer_id === input.senderId ? order.runner_id : order.buyer_id
  broadcastRealtime(env, ctx, { scope: 'message', id: order.id, reason: 'new' })

  const notifyBody = imageR2Key ? (trimmed ? `${trimmed} [圖片]` : '[傳送了一張圖片]') : trimmed
  ctx.waitUntil(
    notifyTelegramChatMessage(env, {
      orderId: order.id,
      recipientId: counterpartyId,
      senderName: input.senderName,
      body: notifyBody,
    }),
  )

  return { ok: true, id, created_at: now }
}

/**
 * Respond to a pending private request (accept creates an order + syncs Telegram cards).
 */
export async function respondPrivateRequest(
  env: Env,
  ctx: ExecCtxLike,
  input: { requestId: string; actorId: string; decision: 'accept' | 'decline' },
): Promise<
  | { ok: true; status: 'accepted' | 'declined'; orderId?: string }
  | { ok: false; status: 409; error: string }
> {
  const toStatus = input.decision === 'accept' ? 'accepted' : 'declined'
  const now = Date.now()
  const res = await env.DB.prepare(
    `UPDATE private_requests SET status = ?, responded_at = ?
      WHERE id = ? AND status = 'pending' AND to_user_id = ?`,
  )
    .bind(toStatus, now, input.requestId, input.actorId)
    .run()
  if ((res.meta?.changes ?? 0) === 0) {
    return { ok: false, status: 409, error: 'not_pending' }
  }

  const row = await env.DB.prepare(
    'SELECT id, from_user_id, to_user_id, kind, body, fee_offered FROM private_requests WHERE id = ?',
  )
    .bind(input.requestId)
    .first<{
      id: string
      from_user_id: string
      to_user_id: string
      kind: 'ask_buy' | 'offer_run'
      body: string
      fee_offered: number | null
    }>()
  if (!row) return { ok: false, status: 409, error: 'not_pending' }

  let orderId: string | undefined
  if (input.decision === 'accept') {
    orderId = crypto.randomUUID()
    const askBuy = row.kind === 'ask_buy'
    const buyerId = askBuy ? row.from_user_id : row.to_user_id
    const runnerId = askBuy ? row.to_user_id : row.from_user_id
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO orders (id, post_id, private_request_id, source, buyer_id, runner_id, item_text, qty, fee_amount, status, created_at, updated_at)
         VALUES (?, NULL, ?, 'private_request', ?, ?, ?, 1, ?, 'accepted', ?, ?)`,
      ).bind(orderId, row.id, buyerId, runnerId, row.body, row.fee_offered ?? 0, now, now),
      env.DB.prepare(
        `INSERT INTO order_events (id, order_id, type, actor_id, at, data) VALUES (?, ?, 'created', ?, ?, ?)`,
      ).bind(
        crypto.randomUUID(),
        orderId,
        buyerId,
        now,
        JSON.stringify({ source: 'private_request', requestId: row.id }),
      ),
    ])
  }

  const kind =
    input.decision === 'accept' ? 'private_request_accepted' : 'private_request_declined'
  await env.DB.prepare(
    `INSERT INTO notifications (id, user_id, dedupe_key, kind, post_id, payload, created_at)
     VALUES (?, ?, ?, ?, NULL, ?, ?)
     ON CONFLICT (dedupe_key) DO NOTHING`,
  )
    .bind(
      crypto.randomUUID(),
      row.from_user_id,
      `pr/${row.id}:${row.from_user_id}:${kind}`,
      kind,
      JSON.stringify({
        requestId: row.id,
        preview: row.body.slice(0, 60),
        ...(orderId ? { orderId } : {}),
      }),
      now,
    )
    .run()
    .catch(() => {})

  broadcastRealtime(env, ctx, { scope: 'private_request', id: row.id, reason: toStatus })
  if (orderId) {
    broadcastRealtime(env, ctx, { scope: 'order', id: orderId, reason: 'accepted' })
    ctx.waitUntil(syncTelegramOrderCards(env, orderId))
  }
  return { ok: true, status: toStatus, orderId }
}

/**
 * Mode A ('quick') Telegram Group 1-tap claim for an open REQUEST post.
 * Only reachable when the card was explicitly shared in 'quick' mode by the post author.
 * Atomic conditional UPDATE guarantees exactly one runner wins the race.
 */
export async function quickClaimRequestPost(
  env: Env,
  ctx: ExecCtxLike,
  input: { postId: string; helperUserId: string },
): Promise<
  | { ok: true; orderId: string }
  | { ok: false; error: 'not_found' | 'not_open' | 'cannot_claim_self' | 'blocked' | 'suspended' }
> {
  const db = env.DB
  const susp = await getUserSuspension(db, input.helperUserId)
  if (susp.suspended) return { ok: false, error: 'suspended' }

  const post = await db
    .prepare(
      'SELECT id, kind, author_id, status, cutoff_at FROM posts WHERE id = ? AND hidden_at IS NULL',
    )
    .bind(input.postId)
    .first<{
      id: string
      kind: 'offer' | 'request'
      author_id: string
      status: string
      cutoff_at: number | null
    }>()
  if (!post || post.kind !== 'request') return { ok: false, error: 'not_found' }
  if (post.author_id === input.helperUserId) return { ok: false, error: 'cannot_claim_self' }

  const blocked = await db
    .prepare(
      `SELECT 1 AS ok FROM blocks
        WHERE (user_id = ?1 AND blocked_user_id = ?2)
           OR (user_id = ?2 AND blocked_user_id = ?1)`,
    )
    .bind(post.author_id, input.helperUserId)
    .first()
  if (blocked) return { ok: false, error: 'blocked' }

  const now = Date.now()
  if (post.status !== 'open' || (post.cutoff_at != null && post.cutoff_at < now)) {
    return { ok: false, error: 'not_open' }
  }

  // Record helper interest first (idempotent)
  await db
    .prepare(
      `INSERT INTO responses (id, post_id, user_id, kind, created_at)
       VALUES (?, ?, ?, 'help', ?)
       ON CONFLICT (post_id, user_id, kind) DO NOTHING`,
    )
    .bind(crypto.randomUUID(), post.id, input.helperUserId, now)
    .run()

  // Atomic mutex: flip post open -> claimed
  const won = await db
    .prepare(
      `UPDATE posts SET status = 'claimed'
        WHERE id = ? AND status = 'open'
          AND (cutoff_at IS NULL OR cutoff_at >= ?)`,
    )
    .bind(post.id, now)
    .run()
  if ((won.meta?.changes ?? 0) === 0) {
    return { ok: false, error: 'not_open' }
  }

  const authorOrder = await db
    .prepare('SELECT id, status FROM orders WHERE post_id = ? AND buyer_id = ?')
    .bind(post.id, post.author_id)
    .first<{ id: string; status: OrderStatus }>()

  const reopen =
    authorOrder != null && (authorOrder.status === 'cancelled' || authorOrder.status === 'expired')
  const orderId = reopen ? authorOrder.id : crypto.randomUUID()
  const createdEvtId = crypto.randomUUID()
  const acceptedEvtId = crypto.randomUUID()
  const notifyAuthorJob = orderNotifyJob(
    post.id,
    orderId,
    acceptedEvtId,
    post.author_id,
    'claim_accepted',
  )

  const stmts: D1PreparedStatement[] = [
    db
      .prepare(
        `INSERT INTO claims (post_id, responder_id, created_at)
         VALUES (?, ?, ?)
         ON CONFLICT(post_id) DO UPDATE SET responder_id = excluded.responder_id, created_at = excluded.created_at`,
      )
      .bind(post.id, input.helperUserId, now),
  ]

  if (reopen) {
    stmts.push(
      db
        .prepare(
          "UPDATE orders SET runner_id = ?, status = 'accepted', updated_at = ? WHERE id = ? AND status IN ('cancelled','expired')",
        )
        .bind(input.helperUserId, now, orderId),
      conditionalEventStmt(
        db,
        { id: acceptedEvtId, orderId, type: 'reopened', actorId: input.helperUserId, at: now },
        orderId,
        'accepted',
      ),
    )
  } else if (authorOrder == null) {
    stmts.push(
      db
        .prepare(
          `INSERT INTO orders (id, post_id, buyer_id, runner_id, qty, fee_amount, status, created_at, updated_at)
           VALUES (?, ?, ?, ?, 1, (SELECT MIN(COALESCE(fee_offered, 0), ?) FROM posts WHERE id = ?), 'accepted', ?, ?)
           ON CONFLICT (post_id, buyer_id) DO NOTHING`,
        )
        .bind(
          orderId,
          post.id,
          post.author_id,
          input.helperUserId,
          MAX_FEE_OFFERED,
          post.id,
          now,
          now,
        ),
      conditionalEventStmt(
        db,
        { id: createdEvtId, orderId, type: 'created', actorId: input.helperUserId, at: now },
        orderId,
        'accepted',
      ),
      conditionalEventStmt(
        db,
        { id: acceptedEvtId, orderId, type: 'accepted', actorId: input.helperUserId, at: now },
        orderId,
        'accepted',
      ),
    )
  }
  stmts.push(buildOrderConditionalOutboxInsert(db, notifyAuthorJob, orderId, 'accepted'))

  await db.batch(stmts)
  fireOutboxJobs(env, ctx, [notifyAuthorJob])
  broadcastRealtime(env, ctx, { scope: 'post', id: post.id, reason: 'claimed' })
  broadcastRealtime(env, ctx, { scope: 'order', id: orderId, reason: 'accepted' })
  ctx.waitUntil(syncTelegramOrderCards(env, orderId))
  ctx.waitUntil(refreshTelegramPostCards(env, post.id))

  return { ok: true, orderId }
}
