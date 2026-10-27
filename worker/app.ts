import { Hono } from 'hono'
import type { AppUser } from './auth/session.ts'
import { getAuth } from './auth/auth.ts'
import { loadSmtpConfig } from './email/config.ts'
import { health } from './routes/health.ts'
import { me } from './routes/me.ts'
import { labs } from './routes/labs.ts'
import { adminSettings } from './routes/admin-settings.ts'
import { bootstrap } from './routes/bootstrap.ts'
import { ai } from './routes/ai.ts'
import { notifications } from './routes/notifications.ts'
import { posts } from './routes/posts.ts'

export type AppEnv = {
  Bindings: Env
  Variables: { user: AppUser }
}

export const app = new Hono<AppEnv>()

// better-auth handler: sign-in/magic-link endpoints, sessions, cookies
// Decision C (2026-10-26, L1): with SMTP unset, the magic-link sign-in must
// fail synchronously (503, EMAIL_NOT_CONFIGURED). Guarding BEFORE better-auth
// means no verification row is created and NOTIFY_QUEUE.send is never called.
// Only this endpoint is guarded; sessions/sign-out/verify keep working.
const MAGIC_LINK_SIGN_IN = '/api/auth/sign-in/magic-link'

app.all('/api/auth/*', async (c) => {
  if (
    c.req.method === 'POST' &&
    new URL(c.req.url).pathname === MAGIC_LINK_SIGN_IN &&
    !(await loadSmtpConfig(c.env))
  ) {
    return c.json(
      {
        code: 'EMAIL_NOT_CONFIGURED',
        message: '發信未啟用（SMTP 未設定），請聯絡管理員開啟後再試。',
      },
      503,
    )
  }
  return getAuth(c.env).handler(c.req.raw)
})

app.route('/api/health', health)
app.route('/api/_bootstrap', bootstrap)
app.route('/api/me', me)
app.route('/api/labs', labs)
app.route('/api/admin/settings', adminSettings)
app.route('/api/ai', ai)
app.route('/api/notifications', notifications)
app.route('/api/posts', posts)

app.notFound((c) => c.json({ error: 'not_found' }, 404))

app.onError((err, c) => {
  console.error(err)
  return c.json({ error: 'internal_error' }, 500)
})
