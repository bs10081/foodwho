import { Hono } from 'hono'
import { z } from 'zod'
import type { AppEnv } from '../app.ts'
import { requireUser } from '../auth/session.ts'
import { broadcastRealtime } from '../durable-objects/realtime-hub.ts'

/**
 * R3 Phase 7 chat: in-app conversation between the two parties of an order
 * (buyer + runner). v1 scope — one conversation per order, participants only,
 * no free-site DMs (smallest abuse surface). Settled/cancelled orders become
 * read-only. New messages broadcast via RealtimeHub (scope 'message').
 *
 * Messages are written directly to `messages` (the reliable outbox stays
 * post-bound; chat is best-effort in-app, same discipline as order_update).
 */

const messageSchema = z.object({
  body: z.string().trim().min(1).max(1000),
})

export const chat = new Hono<AppEnv>()

chat.use('*', requireUser)

type ConvRow = { id: string; order_id: string; created_at: number }

/** Load the order + verify the user is a participant (buyer or runner). */
async function loadOrderAsParticipant(
  db: D1Database,
  orderId: string,
  userId: string,
): Promise<{ id: string; buyer_id: string; runner_id: string; status: string } | null> {
  const order = await db
    .prepare('SELECT id, buyer_id, runner_id, status FROM orders WHERE id = ?')
    .bind(orderId)
    .first<{ id: string; buyer_id: string; runner_id: string; status: string }>()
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
      `SELECT m.id, m.sender_id, m.body, m.created_at, m.read_at, u.name AS sender_name
         FROM messages m JOIN user u ON u.id = m.sender_id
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
      sender_name: string
    }>()

  // Mark the counterparty's messages read (viewer just looked).
  await c.env.DB
    .prepare(
      'UPDATE messages SET read_at = ? WHERE conversation_id = ? AND sender_id != ? AND read_at IS NULL',
    )
    .bind(Date.now(), conv.id, user.id)
    .run()

  return c.json({
    conversationId: conv.id,
    readOnly: order.status === 'settled' || order.status === 'cancelled',
    messages: (msgs.results ?? []).map((m) => ({
      id: m.id,
      sender_id: m.sender_id,
      sender_name: m.sender_name,
      body: m.body,
      created_at: m.created_at,
    })),
  })
})

/** POST /api/chat/orders/:orderId/messages — send a message (participants). */
chat.post('/orders/:orderId/messages', async (c) => {
  const user = c.get('user')
  const order = await loadOrderAsParticipant(c.env.DB, c.req.param('orderId') ?? '', user.id)
  if (!order) return c.json({ error: 'not_found' }, 404)
  if (order.status === 'settled' || order.status === 'cancelled') {
    return c.json({ error: 'read_only' }, 409)
  }
  const parsed = messageSchema.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return c.json({ error: 'invalid_body' }, 400)

  let conv = await c.env.DB
    .prepare('SELECT id FROM conversations WHERE order_id = ?')
    .bind(order.id)
    .first<{ id: string }>()
  if (!conv) {
    const id = crypto.randomUUID()
    await c.env.DB
      .prepare('INSERT INTO conversations (id, order_id, created_at) VALUES (?, ?, ?)')
      .bind(id, order.id, Date.now())
      .run()
    conv = { id }
  }

  const id = crypto.randomUUID()
  const now = Date.now()
  await c.env.DB
    .prepare(
      'INSERT INTO messages (id, conversation_id, sender_id, body, created_at) VALUES (?, ?, ?, ?, ?)',
    )
    .bind(id, conv.id, user.id, parsed.data.body, now)
    .run()

  // Realtime + in-app notification for the counterparty (best-effort).
  const counterpartyId = order.buyer_id === user.id ? order.runner_id : order.buyer_id
  broadcastRealtime(c.env, c.executionCtx, { scope: 'message', id: conv.id, reason: 'new' })
  await c.env.DB
    .prepare(
      `INSERT INTO notifications (id, user_id, dedupe_key, kind, post_id, payload, created_at)
       VALUES (?, ?, ?, 'chat_message', NULL, ?, ?)
       ON CONFLICT (dedupe_key) DO NOTHING`,
    )
    .bind(
      crypto.randomUUID(),
      counterpartyId,
      `chat/${id}`,
      JSON.stringify({ conversationId: conv.id, orderId: order.id, preview: parsed.data.body.slice(0, 60) }),
      now,
    )
    .run()
    .catch((err) => console.error('[chat] notify failed', String(err)))

  return c.json({ id, created_at: now }, 201)
})