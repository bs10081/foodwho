import { Hono } from 'hono'
import type { AppEnv } from '../app.ts'
import { requireUser } from '../auth/session.ts'

export const notifications = new Hono<AppEnv>()

notifications.use('*', requireUser)

type NotifDbRow = {
  id: string
  dedupe_key: string
  kind: string
  post_id: string | null
  payload: string | null
  read_at: number | null
  created_at: number
}

/**
 * Enrich notification rows with canonical `orderId` when older rows stored it
 * only in `dedupe_key` (e.g. `review:<orderId>:<raterId>`) or under `order`,
 * so clicking ANY notification (new or historical) jumps straight to the exact order.
 */
function normalizeNotifPayload(row: NotifDbRow): string {
  try {
    const parsed = row.payload ? (JSON.parse(row.payload) as Record<string, unknown>) : {}
    if (!parsed.orderId) {
      if (typeof parsed.order === 'string' && parsed.order) {
        parsed.orderId = parsed.order
      } else if (row.kind === 'new_review' && row.dedupe_key.startsWith('review:')) {
        const parts = row.dedupe_key.split(':')
        if (parts.length >= 3 && parts[1]) {
          parsed.orderId = parts[1]
        }
      }
    }
    return JSON.stringify(parsed)
  } catch {
    return row.payload ?? '{}'
  }
}

notifications.get('/', async (c) => {
  const user = c.get('user')
  const res = await c.env.DB.prepare(
    `SELECT id, dedupe_key, kind, post_id, payload, read_at, created_at
     FROM notifications WHERE user_id = ? AND kind != 'chat_message'
     ORDER BY created_at DESC LIMIT 50`,
  )
    .bind(user.id)
    .all<NotifDbRow>()
  const unread = await c.env.DB.prepare(
    `SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND read_at IS NULL AND kind != 'chat_message'`,
  )
    .bind(user.id)
    .first<{ n: number }>()
  const rows = (res.results ?? []).map((r) => ({
    id: r.id,
    kind: r.kind,
    post_id: r.post_id,
    payload: normalizeNotifPayload(r),
    read_at: r.read_at,
    created_at: r.created_at,
  }))
  return c.json({ notifications: rows, unread: unread?.n ?? 0 })
})

notifications.post('/:id/read', async (c) => {
  const user = c.get('user')
  await c.env.DB.prepare(
    'UPDATE notifications SET read_at = ? WHERE id = ? AND user_id = ?',
  )
    .bind(Date.now(), c.req.param('id') ?? '', user.id)
    .run()
  return c.json({ ok: true })
})

notifications.post('/read-all', async (c) => {
  const user = c.get('user')
  await c.env.DB.prepare(
    'UPDATE notifications SET read_at = ? WHERE user_id = ? AND read_at IS NULL',
  )
    .bind(Date.now(), user.id)
    .run()
  return c.json({ ok: true })
})
