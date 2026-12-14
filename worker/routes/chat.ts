import { Hono } from 'hono'
import { z } from 'zod'
import type { AppEnv } from '../app.ts'
import { requireUser } from '../auth/session.ts'
import { sendOrderChatMessage } from '../orders/transitions.ts'
import { isTranslateRateLimited, translateText, type TargetLang } from '../ai/translate.ts'
import { getOrderSmartReplies, loadOrderSmartReplyContext } from '../ai/smart-reply.ts'

/**
 * R3 Phase 7 chat: in-app conversation between the two parties of an order
 * (buyer + runner). v1 scope — one conversation per order, participants only,
 * no free-site DMs (smallest abuse surface). Settled/cancelled orders become
 * read-only. New messages broadcast via RealtimeHub (scope 'message').
 *
 * Messages are written directly to `messages` (the reliable outbox stays
 * post-bound; chat is best-effort in-app, same discipline as order_update).
 */

const messageSchema = z
  .object({
    body: z.string().trim().max(1000).optional().default(''),
    imageR2Key: z.string().min(1).max(200).optional(),
    imageWidth: z.number().int().min(1).max(10_000).nullable().optional(),
    imageHeight: z.number().int().min(1).max(10_000).nullable().optional(),
  })
  .refine((d) => d.body.trim().length > 0 || Boolean(d.imageR2Key), {
    message: 'empty_message',
  })

export const chat = new Hono<AppEnv>()

chat.use('*', requireUser)

type ConvRow = { id: string; order_id: string; created_at: number }

type InboxOrderRow = {
  order_id: string
  conversation_id: string | null
  post_id: string | null
  buyer_id: string
  runner_id: string
  buyer_name: string
  runner_name: string
  buyer_avatar_key: string | null
  runner_avatar_key: string | null
  item_text: string | null
  qty: number
  order_status: string
  order_updated_at: number
  store_name: string | null
  post_body: string | null
  last_message: string | null
  last_message_has_image: number | null
  last_message_sender_id: string | null
  last_message_at: number | null
  unread_count: number
}

/**
 * GET /api/chat/inbox — v0.7 standalone chat inbox (Option A: 1-on-1 order chats).
 * Lists all active orders (ready to chat immediately) plus past orders that have
 * at least one message, ordered by unread first, active first, then latest activity.
 */
chat.get('/inbox', async (c) => {
  const user = c.get('user')
  const res = await c.env.DB.prepare(
    `SELECT o.id AS order_id,
            cv.id AS conversation_id,
            o.post_id,
            o.buyer_id,
            o.runner_id,
            bu.name AS buyer_name,
            ru.name AS runner_name,
            bup.avatar_r2_key AS buyer_avatar_key,
            rup.avatar_r2_key AS runner_avatar_key,
            o.item_text,
            o.qty,
            o.status AS order_status,
            o.updated_at AS order_updated_at,
            s.canonical_name AS store_name,
            COALESCE(p.body, pr.body, '') AS post_body,
            (SELECT m.body FROM messages m WHERE m.conversation_id = cv.id ORDER BY m.created_at DESC LIMIT 1) AS last_message,
            (SELECT CASE WHEN m.image_r2_key IS NOT NULL OR m.image_expires_at IS NOT NULL THEN 1 ELSE 0 END FROM messages m WHERE m.conversation_id = cv.id ORDER BY m.created_at DESC LIMIT 1) AS last_message_has_image,
            (SELECT m.sender_id FROM messages m WHERE m.conversation_id = cv.id ORDER BY m.created_at DESC LIMIT 1) AS last_message_sender_id,
            (SELECT m.created_at FROM messages m WHERE m.conversation_id = cv.id ORDER BY m.created_at DESC LIMIT 1) AS last_message_at,
            (SELECT COUNT(*) FROM messages m WHERE m.conversation_id = cv.id AND m.sender_id != ?1 AND m.read_at IS NULL) AS unread_count
       FROM orders o
       JOIN user bu ON bu.id = o.buyer_id
       JOIN user ru ON ru.id = o.runner_id
       LEFT JOIN user_prefs bup ON bup.user_id = o.buyer_id
       LEFT JOIN user_prefs rup ON rup.user_id = o.runner_id
       LEFT JOIN conversations cv ON cv.order_id = o.id
       LEFT JOIN posts p ON p.id = o.post_id
       LEFT JOIN stores s ON s.id = p.store_id
       LEFT JOIN private_requests pr ON pr.id = o.private_request_id
      WHERE (o.buyer_id = ?1 OR o.runner_id = ?1)
        AND (
          o.status NOT IN ('settled', 'cancelled', 'expired')
          OR EXISTS (SELECT 1 FROM messages m WHERE m.conversation_id = cv.id)
        )
      ORDER BY COALESCE(last_message_at, o.updated_at) DESC
      LIMIT 80`,
  )
    .bind(user.id)
    .all<InboxOrderRow>()

  const threads = (res.results ?? [])
    .map((r) => {
      const myRole = r.buyer_id === user.id ? ('buyer' as const) : ('runner' as const)
      const counterpartyId = myRole === 'buyer' ? r.runner_id : r.buyer_id
      const counterpartyName = myRole === 'buyer' ? r.runner_name : r.buyer_name
      const counterpartyAvatarKey = myRole === 'buyer' ? r.runner_avatar_key : r.buyer_avatar_key
      const readOnly =
        r.order_status === 'settled' ||
        r.order_status === 'cancelled' ||
        r.order_status === 'expired'
      const unreadCount = Number(r.unread_count ?? 0)
      return {
        orderId: r.order_id,
        conversationId: r.conversation_id,
        myRole,
        counterpartyId,
        counterpartyName,
        counterpartyAvatarUrl: counterpartyAvatarKey ? `/api/media/${counterpartyAvatarKey}` : null,
        storeName: r.store_name ?? null,
        itemText: r.item_text ?? null,
        qty: Number(r.qty ?? 1),
        postId: r.post_id ?? null,
        postBody: (r.post_body ?? '').slice(0, 60),
        orderStatus: r.order_status,
        readOnly,
        lastMessage: r.last_message ?? null,
        lastMessageHasImage: Boolean(r.last_message_has_image),
        lastMessageSenderId: r.last_message_sender_id ?? null,
        lastMessageAt: r.last_message_at != null ? Number(r.last_message_at) : null,
        unreadCount,
        updatedAt: Number(r.last_message_at ?? r.order_updated_at),
      }
    })
    .sort((a, b) => {
      if ((b.unreadCount > 0 ? 1 : 0) !== (a.unreadCount > 0 ? 1 : 0)) {
        return (b.unreadCount > 0 ? 1 : 0) - (a.unreadCount > 0 ? 1 : 0)
      }
      if ((a.readOnly ? 1 : 0) !== (b.readOnly ? 1 : 0)) {
        return (a.readOnly ? 1 : 0) - (b.readOnly ? 1 : 0)
      }
      return b.updatedAt - a.updatedAt
    })

  const totalUnread = threads.reduce((acc, t) => acc + t.unreadCount, 0)
  return c.json({ threads, totalUnread })
})

/** Load the order + verify the user is a participant (buyer or runner). */
async function loadOrderAsParticipant(
  db: D1Database,
  orderId: string,
  userId: string,
): Promise<{
  id: string
  post_id: string | null
  buyer_id: string
  runner_id: string
  status: string
} | null> {
  const order = await db
    .prepare('SELECT id, post_id, buyer_id, runner_id, status FROM orders WHERE id = ?')
    .bind(orderId)
    .first<{
      id: string
      post_id: string | null
      buyer_id: string
      runner_id: string
      status: string
    }>()
  if (!order) return null
  if (order.buyer_id !== userId && order.runner_id !== userId) return null
  return order
}

/** GET /api/chat/orders/:orderId — get-or-create the conversation + messages. */
chat.get('/orders/:orderId', async (c) => {
  const user = c.get('user')
  const order = await loadOrderAsParticipant(c.env.DB, c.req.param('orderId') ?? '', user.id)
  if (!order) return c.json({ error: 'not_found' }, 404)

  let conv = await c.env.DB
    .prepare('SELECT id, order_id, created_at FROM conversations WHERE order_id = ?')
    .bind(order.id)
    .first<ConvRow>()
  if (!conv) {
    const id = crypto.randomUUID()
    await c.env.DB
      .prepare('INSERT INTO conversations (id, order_id, created_at) VALUES (?, ?, ?)')
      .bind(id, order.id, Date.now())
      .run()
    conv = { id, order_id: order.id, created_at: Date.now() }
  }

  const msgs = await c.env.DB
    .prepare(
      `SELECT m.id, m.sender_id, m.body, m.created_at, m.read_at,
              m.image_r2_key, m.image_width, m.image_height, m.image_expires_at,
              u.name AS sender_name,
              up.avatar_r2_key AS sender_avatar_key
         FROM messages m
         JOIN user u ON u.id = m.sender_id
         LEFT JOIN user_prefs up ON up.user_id = m.sender_id
        WHERE m.conversation_id = ?
        ORDER BY m.created_at ASC LIMIT 200`,
    )
    .bind(conv.id)
    .all<{
      id: string
      sender_id: string
      body: string
      created_at: number
      read_at: number | null
      image_r2_key: string | null
      image_width: number | null
      image_height: number | null
      image_expires_at: number | null
      sender_name: string
      sender_avatar_key: string | null
    }>()

  // Mark the counterparty's messages read (viewer just looked).
  await c.env.DB
    .prepare(
      'UPDATE messages SET read_at = ? WHERE conversation_id = ? AND sender_id != ? AND read_at IS NULL',
    )
    .bind(Date.now(), conv.id, user.id)
    .run()

  const now = Date.now()
  return c.json({
    conversationId: conv.id,
    readOnly: order.status === 'settled' || order.status === 'cancelled',
    messages: (msgs.results ?? []).map((m) => {
      const expired = m.image_expires_at != null && (m.image_r2_key == null || m.image_expires_at <= now)
      return {
        id: m.id,
        sender_id: m.sender_id,
        sender_name: m.sender_name,
        sender_avatar_url: m.sender_avatar_key ? `/api/media/${m.sender_avatar_key}` : null,
        body: m.body,
        created_at: m.created_at,
        image_url: !expired && m.image_r2_key ? `/api/media/${m.image_r2_key}` : null,
        image_width: m.image_width,
        image_height: m.image_height,
        image_expires_at: m.image_expires_at,
        image_expired: expired,
      }
    }),
  })
})

/** POST /api/chat/orders/:orderId/messages — send a message (participants). */
chat.post('/orders/:orderId/messages', async (c) => {
  const user = c.get('user')
  const parsed = messageSchema.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return c.json({ error: 'invalid_body' }, 400)

  const res = await sendOrderChatMessage(c.env, c.executionCtx, {
    orderId: c.req.param('orderId') ?? '',
    senderId: user.id,
    senderName: user.name,
    body: parsed.data.body,
    imageR2Key: parsed.data.imageR2Key,
    imageWidth: parsed.data.imageWidth,
    imageHeight: parsed.data.imageHeight,
  })
  if (!res.ok) return c.json({ error: res.error }, res.status)
  return c.json({ id: res.id, created_at: res.created_at }, 201)
})

/**
 * GET /api/chat/orders/:orderId/suggestions — Local-AI contextual quick-reply chips
 * for the Mini App & Web OrderChatPanel (shares KV cache with Telegram Bot alerts).
 */
chat.get('/orders/:orderId/suggestions', async (c) => {
  const user = c.get('user')
  const orderId = c.req.param('orderId') ?? ''
  const order = await loadOrderAsParticipant(c.env.DB, orderId, user.id)
  if (!order) return c.json({ error: 'not_found' }, 404)
  if (order.status === 'settled' || order.status === 'cancelled') {
    return c.json({ replies: [], source: 'preset', lastMessageId: null })
  }

  const langParam = c.req.query('lang')
  const langOverride = langParam === 'en' || langParam === 'zh-TW' ? langParam : undefined
  const replyCtx = await loadOrderSmartReplyContext(c.env.DB, order.id, user.id, langOverride)
  if (!replyCtx) return c.json({ replies: [], source: 'preset', lastMessageId: null })

  const smart = await getOrderSmartReplies(c.env, { ...replyCtx, timeoutMs: 5500 })
  return c.json({
    replies: smart.replies,
    source: smart.source,
    lastMessageId: replyCtx.lastMessageId,
  })
})

const translateChatMsgSchema = z.object({
  lang: z.enum(['zh-TW', 'en']),
  force: z.boolean().optional(),
})

const translateChatBatchSchema = z.object({
  lang: z.enum(['zh-TW', 'en']),
  messageIds: z.array(z.string().min(1).max(80)).min(1).max(20),
})

/** POST /api/chat/orders/:orderId/messages/:messageId/translate — translate one chat message. */
chat.post('/orders/:orderId/messages/:messageId/translate', async (c) => {
  const user = c.get('user')
  const order = await loadOrderAsParticipant(c.env.DB, c.req.param('orderId') ?? '', user.id)
  if (!order) return c.json({ error: 'not_found' }, 404)

  const parsed = translateChatMsgSchema.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return c.json({ error: 'invalid_body' }, 400)

  const msg = await c.env.DB
    .prepare(
      `SELECT m.id, m.body
         FROM messages m
         JOIN conversations cv ON cv.id = m.conversation_id
        WHERE m.id = ? AND cv.order_id = ?`,
    )
    .bind(c.req.param('messageId') ?? '', order.id)
    .first<{ id: string; body: string }>()
  if (!msg) return c.json({ error: 'not_found' }, 404)

  const day = Math.floor(Date.now() / 86_400_000)
  if (await isTranslateRateLimited(c.env.DB, `tr:user:${day}:${user.id}`, 300)) {
    return c.json({ error: 'rate_limited' }, 429)
  }

  try {
    const res = await translateText(c.env, msg.body, parsed.data.lang as TargetLang, {
      context: 'chat',
      force: Boolean(parsed.data.force),
    })
    if (!res) return c.json({ error: 'not_found' }, 404)
    return c.json(res)
  } catch (err) {
    console.error('[translate:chat] failed', String(err))
    return c.json({ error: 'translation_failed' }, 502)
  }
})

/**
 * POST /api/chat/orders/:orderId/translate — batch-translate up to 20 messages
 * in an order conversation (powers instant auto-translate when opening chat).
 */
chat.post('/orders/:orderId/translate', async (c) => {
  const user = c.get('user')
  const order = await loadOrderAsParticipant(c.env.DB, c.req.param('orderId') ?? '', user.id)
  if (!order) return c.json({ error: 'not_found' }, 404)

  const parsed = translateChatBatchSchema.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return c.json({ error: 'invalid_body' }, 400)

  const ids = [...new Set(parsed.data.messageIds)].slice(0, 20)
  const placeholders = ids.map(() => '?').join(',')
  const rows = await c.env.DB
    .prepare(
      `SELECT m.id, m.body
         FROM messages m
         JOIN conversations cv ON cv.id = m.conversation_id
        WHERE cv.order_id = ? AND m.id IN (${placeholders})`,
    )
    .bind(order.id, ...ids)
    .all<{ id: string; body: string }>()

  const day = Math.floor(Date.now() / 86_400_000)
  if (await isTranslateRateLimited(c.env.DB, `tr:user:${day}:${user.id}`, 300)) {
    return c.json({ error: 'rate_limited' }, 429)
  }

  const translations: Record<string, { translated: string; sourceLang: string; cached: boolean }> = {}
  let uncachedCount = 0
  for (const row of rows.results ?? []) {
    if (uncachedCount >= 8) break
    try {
      const res = await translateText(c.env, row.body, parsed.data.lang as TargetLang, {
        context: 'chat',
      })
      if (res && res.model !== 'noop') {
        translations[row.id] = {
          translated: res.translated,
          sourceLang: res.sourceLang,
          cached: res.cached,
        }
        if (!res.cached) uncachedCount += 1
      }
    } catch (err) {
      console.error('[translate:chat-batch] item failed', row.id, String(err))
    }
  }

  return c.json({ translations })
})