import { Hono } from 'hono'
import { z } from 'zod'
import type { AppEnv } from '../app.ts'
import { requireUser } from '../auth/session.ts'
import {
  lookupOrCreateStore,
  resolveStoreFromMapsUrl,
  searchStores,
} from '../ai/storelink.ts'

const linkSchema = z.object({ mapsUrl: z.string().trim().min(8).max(500) })
const lookupSchema = z.object({ name: z.string().trim().min(1).max(80) })

/**
 * Store autocomplete, lookup (ID-Only Places), and Google Maps link resolution.
 * Compliance: ONLY place IDs and user-provided data (store names, shared menus,
 * user-submitted menu URLs) are persisted; Google Maps links are generated at
 * response time via mapsUrlForPlace().
 */
export const stores = new Hono<AppEnv>()

stores.use('*', requireUser)

stores.get('/search', async (c) => {
  const q = (c.req.query('q') ?? '').slice(0, 80)
  const list = await searchStores(c.env, q, 8)
  return c.json({ stores: list })
})

stores.post('/lookup', async (c) => {
  const parsed = lookupSchema.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return c.json({ error: 'invalid_body' }, 400)
  const result = await lookupOrCreateStore(c.env, parsed.data.name)
  return c.json(result)
})

stores.post('/resolve-link', async (c) => {
  const parsed = linkSchema.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return c.json({ error: 'invalid_body' }, 400)
  const linked = await resolveStoreFromMapsUrl(c.env, parsed.data.mapsUrl)
  if (!linked) return c.json({ error: 'unrecognized_link' }, 422)
  return c.json(linked)
})
