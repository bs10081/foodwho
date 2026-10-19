import { Hono } from 'hono'
import type { AppUser } from './auth/session.ts'
import { getAuth } from './auth/auth.ts'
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
app.all('/api/auth/*', (c) => getAuth(c.env).handler(c.req.raw))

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
