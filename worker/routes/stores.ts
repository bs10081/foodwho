import { Hono } from 'hono'
import { z } from 'zod'
import type { AppEnv } from '../app.ts'
import { requireUser } from '../auth/session.ts'
import { resolveStoreFromMapsUrl } from '../ai/storelink.ts'

const linkSchema = z.object({ mapsUrl: z.string().trim().min(8).max(500) })

/**
 * R3 AI enhancement: resolve a pasted Google Maps link to a store row and
 * its shared menu, so repeated links/stores reuse stored data instead of
 * re-entering it. The URL is user input; only place IDs and user-provided
 * strings are persisted (see storelink.ts / places.ts storage rules).
 */
export const stores = new Hono<AppEnv>()

stores.use('*', requireUser)

stores.post('/resolve-link', async (c) => {
  const parsed = linkSchema.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return c.json({ error: 'invalid_body' }, 400)
  const linked = await resolveStoreFromMapsUrl(c.env, parsed.data.mapsUrl)
  if (!linked) return c.json({ error: 'unrecognized_link' }, 422)
  return c.json({ store: linked.store, menu: linked.menu })
})