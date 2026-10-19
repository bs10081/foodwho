import { Hono } from 'hono'
import type { AppEnv } from '../app.ts'
import { requireUser } from '../auth/session.ts'

export const labs = new Hono<AppEnv>()

labs.get('/', requireUser, async (c) => {
  const res = await c.env.DB.prepare(
    'SELECT id, name FROM labs ORDER BY id',
  ).all<{ id: string; name: string }>()
  return c.json({ labs: res.results ?? [] })
})
