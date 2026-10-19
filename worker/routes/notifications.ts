import { Hono } from 'hono'
import type { AppEnv } from '../app.ts'
import { requireUser } from '../auth/session.ts'

export const notifications = new Hono<AppEnv>()

notifications.use('*', requireUser)

notifications.get('/', async (c) => {
  const user = c.get('user')
  const res = await c.env.DB.prepare(
    `SELECT id, kind, post_id, payload, read_at, created_at
     FROM notifications WHERE user_id = ?
     ORDER BY created_at DESC LIMIT 50`,
  )
    .bind(user.id)
    .all()
  const unread = await c.env.DB.prepare(
    'SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND read_at IS NULL',
  )
    .bind(user.id)
    .first<{ n: number }>()
  return c.json({ notifications: res.results ?? [], unread: unread?.n ?? 0 })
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
