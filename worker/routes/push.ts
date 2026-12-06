import { Hono } from 'hono'
import { z } from 'zod'
import type { AppEnv } from '../app.ts'
import { requireUser } from '../auth/session.ts'

/**
 * R3 Phase 4 web push subscription management. The browser stores these via
 * the service worker; the server only keeps them so sendPush can fan out.
 * Best-effort acceleration on top of email — no VAPID keys required here
 * (subscribing works regardless; sending is a no-op until keys are set).
 */

const subscribeSchema = z.object({
  endpoint: z.string().url(),
  keys: z.object({
    p256dh: z.string().min(1),
    auth: z.string().min(1),
  }),
})

export const push = new Hono<AppEnv>()

push.use('*', requireUser)

/** GET /api/push/key — the VAPID public key for client subscription (null if
 *  push is not configured). Public-ish: the VAPID public key is meant to be
 *  shared with browsers. */
push.get('/key', async (c) => {
  return c.json({ publicKey: c.env.VAPID_PUBLIC_KEY ?? null })
})

/** POST /api/push/subscribe — upsert a device subscription (by endpoint). */
push.post('/subscribe', async (c) => {
  const user = c.get('user')
  const parsed = subscribeSchema.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return c.json({ error: 'invalid_body' }, 400)
  const { endpoint, keys } = parsed.data

  await c.env.DB.prepare(
    `INSERT INTO push_subscriptions (id, user_id, endpoint, p256dh, auth, created_at)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT (endpoint) DO UPDATE SET user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth`,
  )
    .bind(crypto.randomUUID(), user.id, endpoint, keys.p256dh, keys.auth, Date.now())
    .run()
  return c.json({ ok: true }, 201)
})

/** DELETE /api/push/subscribe — remove a device subscription. */
push.delete('/subscribe', async (c) => {
  const user = c.get('user')
  const body = (await c.req.json().catch(() => null)) as { endpoint?: string } | null
  if (!body?.endpoint) return c.json({ error: 'invalid_body' }, 400)
  await c.env.DB.prepare('DELETE FROM push_subscriptions WHERE endpoint = ? AND user_id = ?')
    .bind(body.endpoint, user.id)
    .run()
  return c.json({ ok: true })
})
