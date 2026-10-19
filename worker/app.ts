import { Hono } from 'hono'
import { health } from './routes/health.ts'

export type AppEnv = {
  Bindings: Env
}

export const app = new Hono<AppEnv>()

app.route('/api/health', health)

app.notFound((c) => c.json({ error: 'not_found' }, 404))

app.onError((err, c) => {
  console.error(err)
  return c.json({ error: 'internal_error' }, 500)
})
