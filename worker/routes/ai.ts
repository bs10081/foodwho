import { Hono } from 'hono'
import { z } from 'zod'
import type { AppEnv } from '../app.ts'
import { requireUser } from '../auth/session.ts'
import { extractDraft, resolveStore } from '../ai/extract.ts'
import { enrichStore, needsEnrichment } from '../ai/places.ts'
import { completeVision } from '../ai/complete.ts'
import { buildStoreMapsUrl, resolveStoreFromMapsUrl, getMenu } from '../ai/storelink.ts'
import {
  isTranslateRateLimited,
  translateBatch,
  translateText,
  type TargetLang,
  type TranslateContext,
} from '../ai/translate.ts'

const parseSchema = z.object({
  text: z.string().trim().min(5).max(500),
  // R3 AI enhancement: optional Google Maps link the author pasted; resolved
  // to a known store (place-ID match) or a new one (name slug) server-side.
  mapsUrl: z.string().trim().max(500).optional(),
})

// R3 Phase 6 menu OCR: base64 image in, structured items out. The image is
// never persisted (only the extraction result is used to prefill the compose
// form). Size cap ~5MB base64; per-user daily cap via rate_limit_bucket.
const ocrSchema = z.object({
  imageBase64: z.string().min(100),
  mimeType: z.enum(['image/jpeg', 'image/png', 'image/webp']),
})
const OCR_MAX_BASE64_LEN = 7_000_000 // ~5MB binary
const OCR_PER_DAY = 30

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
  let menu = null

  // R3 AI enhancement: a pasted Maps link is authoritative when present —
  // place-ID match first, slug find-or-create second (see storelink.ts).
  if (parsed.data.mapsUrl) {
    const linked = await resolveStoreFromMapsUrl(c.env, parsed.data.mapsUrl)
    if (linked) {
      store = linked.store
      menu = linked.menu
      if (!draft.storeName) draft.storeName = linked.store.canonical_name
    }
  }

  if (!store && draft.storeName) {
    const resolved = await resolveStore(c.env, draft.storeName)
    store = resolved
    menu = await getMenu(c.env, resolved.id)
    // New stores and display caches older than ENRICH_FRESH_MS get a
    // refresh; the place_id itself is kept permanently. Enrichment is
    // best-effort: when it fails or GOOGLE_MAPS_API_KEY is unset the
    // author still confirms a plain store name (manual path unchanged).
    if (needsEnrichment(resolved)) {
      c.executionCtx.waitUntil(enrichStore(c.env, resolved))
    }
  }
  return c.json({
    draft,
    store,
    maps_url: store ? buildStoreMapsUrl(store) : null,
    menu_url: menu?.menu_url ?? null,
    menu,
  })
})

/**
 * R3 Phase 6 menu OCR: photo → structured items to prefill the compose form.
 * Image is processed in-memory and never stored. Own local AI preferred
 * (AI_CUSTOM_URL), Workers AI vision as fallback. Per-user daily cap.
 */
ai.post('/menu-ocr', async (c) => {
  const user = c.get('user')
  const parsed = ocrSchema.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return c.json({ error: 'invalid_body' }, 400)
  const { imageBase64, mimeType } = parsed.data
  if (imageBase64.length > OCR_MAX_BASE64_LEN) {
    return c.json({ error: 'image_too_large' }, 413)
  }

  // Per-user daily cap (durable counter, same table as magic-link limits).
  const day = Math.floor(Date.now() / 86_400_000)
  const bucket = await c.env.DB
    .prepare(
      `INSERT INTO rate_limit_bucket (id, count, updated_at) VALUES (?, 1, ?)
       ON CONFLICT (id) DO UPDATE SET count = count + 1, updated_at = excluded.updated_at
       RETURNING count`,
    )
    .bind(`menu-ocr:${user.id}:${day}`, Date.now())
    .first<{ count: number }>()
  if (Number(bucket?.count ?? 1) > OCR_PER_DAY) {
    return c.json({ error: 'rate_limited', limit: OCR_PER_DAY }, 429)
  }

  const prompt =
    '這是菜單照片。請讀出店名與所有餐點／飲料品項，回傳 JSON：' +
    '{"storeName":"店名或null","items":[{"name":"品項","qty":1,"price":數字或null}]}。' +
    '只列實際品項，不要編造；讀不清就留空 items。'
  let raw: string
  try {
    raw = await completeVision(c.env, prompt, imageBase64, mimeType, { jsonMode: true })
  } catch (err) {
    console.error('[menu-ocr] vision failed', String(err))
    return c.json({ error: 'ocr_failed' }, 502)
  }

  // Parse the JSON the model returned (jsonMode asks for an object).
  let result: { storeName?: string | null; items?: { name?: string; qty?: number; price?: number | null }[] }
  try {
    result = JSON.parse(raw) as typeof result
  } catch {
    return c.json({ error: 'ocr_unparseable' }, 502)
  }
  const items = (result.items ?? [])
    .filter((it) => it && typeof it.name === 'string' && it.name.trim().length > 0)
    .slice(0, 100)
    .map((it) => {
      const priceNum =
        it.price != null && Number.isFinite(Number(it.price)) && Number(it.price) >= 0
          ? Math.min(10_000, Math.floor(Number(it.price)))
          : null
      return {
        name: it.name!.trim().slice(0, 200),
        qty: Math.min(20, Math.max(1, Math.floor(Number(it.qty) || 1))),
        price: priceNum,
        note: priceNum != null ? `NT$${priceNum}` : null,
      }
    })
  let store: { id: string; canonical_name: string } | null = null
  if (result.storeName && result.storeName.trim()) {
    try {
      const resolved = await resolveStore(c.env, result.storeName.trim())
      store = { id: resolved.id, canonical_name: resolved.canonical_name }
    } catch {
      /* advisory only */
    }
  }
  return c.json({ storeName: result.storeName ?? null, store, items })
})

const translateBodySchema = z.object({
  text: z.string().trim().min(1).max(1500),
  lang: z.enum(['zh-TW', 'en']),
  context: z.enum(['post', 'comment', 'chat', 'request', 'note', 'review', 'item', 'place']).optional(),
  force: z.boolean().optional(),
})

const translateBatchSchema = z.object({
  lang: z.enum(['zh-TW', 'en']),
  items: z
    .array(
      z.object({
        text: z.string().trim().min(1).max(500),
        context: z
          .enum(['post', 'comment', 'chat', 'request', 'note', 'review', 'item', 'place'])
          .optional(),
      }),
    )
    .min(1)
    .max(200),
})

/**
 * POST /api/ai/translate — authenticated translation via our local AI model
 * with D1 content-hash caching (used for order progress details, timeline notes,
 * and authenticated in-app text).
 */
ai.post('/translate', async (c) => {
  const user = c.get('user')
  const parsed = translateBodySchema.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return c.json({ error: 'invalid_body' }, 400)

  const day = Math.floor(Date.now() / 86_400_000)
  if (await isTranslateRateLimited(c.env.DB, `tr:user:${day}:${user.id}`, 300)) {
    return c.json({ error: 'rate_limited' }, 429)
  }

  try {
    const res = await translateText(c.env, parsed.data.text, parsed.data.lang as TargetLang, {
      context: (parsed.data.context ?? 'note') as TranslateContext,
      force: Boolean(parsed.data.force),
    })
    if (!res) return c.json({ error: 'invalid_body' }, 400)
    return c.json(res)
  } catch (err) {
    console.error('[ai:translate] failed', String(err))
    return c.json({ error: 'translation_failed' }, 502)
  }
})

/**
 * POST /api/ai/translate-batch — batch-translate up to 200 short in-app texts
 * (full menus, ordered items, notes, store names, pickup points, comments)
 * with chunked D1 cache deduplication and parallel local-AI batches.
 */
ai.post('/translate-batch', async (c) => {
  const user = c.get('user')
  const parsed = translateBatchSchema.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return c.json({ error: 'invalid_body' }, 400)

  const day = Math.floor(Date.now() / 86_400_000)
  if (await isTranslateRateLimited(c.env.DB, `tr:user:${day}:${user.id}`, 300)) {
    return c.json({ error: 'rate_limited' }, 429)
  }

  try {
    const res = await translateBatch(
      c.env,
      parsed.data.items.map((it) => ({
        text: it.text,
        context: (it.context ?? 'item') as TranslateContext,
      })),
      parsed.data.lang as TargetLang,
    )
    return c.json({ translations: res.translations })
  } catch (err) {
    console.error('[ai:translate-batch] failed', String(err))
    return c.json({ error: 'translation_failed' }, 502)
  }
})
