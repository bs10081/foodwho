import { Hono } from 'hono'
import { z } from 'zod'
import type { AppEnv } from '../app.ts'
import { requireUser } from '../auth/session.ts'
import { extractDraft, resolveStore } from '../ai/extract.ts'
import { enrichStore, needsEnrichment } from '../ai/places.ts'

const parseSchema = z.object({ text: z.string().trim().min(5).max(500) })

export const ai = new Hono<AppEnv>()

ai.use('*', requireUser)

/**
 * Draft-only: parse a post's text into store + items. Nothing is persisted
 * here; the author confirms and the values go through POST /api/posts.
 */
ai.post('/parse', async (c) => {
  const parsed = parseSchema.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return c.json({ error: 'invalid_body' }, 400)

  const draft = await extractDraft(c.env, parsed.data.text)
  let store = null
  if (draft.storeName) {
    const resolved = await resolveStore(c.env, draft.storeName)
    store = resolved
    // New stores and display caches older than ENRICH_FRESH_MS get a
    // refresh; the place_id itself is kept permanently. Enrichment is
    // best-effort: when it fails or GOOGLE_MAPS_API_KEY is unset the
    // author still confirms a plain store name (manual path unchanged).
    if (needsEnrichment(resolved)) {
      c.executionCtx.waitUntil(enrichStore(c.env, resolved))
    }
  }
  return c.json({ draft, store })
})
