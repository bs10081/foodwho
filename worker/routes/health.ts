import { Hono } from 'hono'
import type { AppEnv } from '../app.ts'

export const health = new Hono<AppEnv>()

health.get('/', async (c) => {
  const env = c.env
  const bindings = {
    d1: !!env.DB,
    kv: !!env.CACHE,
    ai: !!env.AI,
    do: !!env.FEED_CHANNELS,
    queue: !!env.NOTIFY_QUEUE,
  }

  let dbOk = false
  try {
    const row = await env.DB.prepare('SELECT 1 AS ok').first<{ ok: number }>()
    dbOk = row?.ok === 1
  } catch {
    dbOk = false
  }

  return c.json({
    ok: true,
    service: 'foodwho',
    time: new Date().toISOString(),
    bindings,
    db: dbOk,
  })
})
