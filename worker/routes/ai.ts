import { Hono } from 'hono'
import { z } from 'zod'
import type { AppEnv } from '../app.ts'
import { requireUser } from '../auth/session.ts'
import { extractDraft, findKnownStoreByAlias } from '../ai/extract.ts'
import { complete, completeVision } from '../ai/complete.ts'
import { lookupStoreReadOnly, previewStoreFromMapsUrl } from '../ai/storelink.ts'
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
  let mapsUrlOut: string | null = null
  let menu = null

  // Read-only draft resolution: NEVER insert into `stores` while typing/previewing!
  // New stores are persisted only when the user actually submits the post.
  if (parsed.data.mapsUrl) {
    const linked = await previewStoreFromMapsUrl(c.env, parsed.data.mapsUrl)
    if (linked) {
      store = linked.store
      mapsUrlOut = linked.maps_url
      menu = linked.menu
      if (!draft.storeName) draft.storeName = linked.store.canonical_name
    }
  }

  if (!store && draft.storeName) {
    const preview = await lookupStoreReadOnly(c.env, draft.storeName)
    store = preview.store
    mapsUrlOut = preview.maps_url
    menu = preview.menu
  }
  return c.json({
    draft,
    store,
    maps_url: mapsUrlOut,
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
    '{"storeName":"店名或null","items":[{"name":"品項","qty":1,"price":數字或null,"category":"主食|小菜|湯品|飲料|甜點|其他"}]}。' +
    '只列實際品項，不要編造；讀不清就留空 items。'
  let raw: string
  try {
    raw = await completeVision(c.env, prompt, imageBase64, mimeType, { jsonMode: true })
  } catch (err) {
    console.error('[menu-ocr] vision failed', String(err))
    return c.json({ error: 'ocr_failed' }, 502)
  }

  // Parse the JSON the model returned (jsonMode asks for an object).
  let result: {
    storeName?: string | null
    items?: { name?: string; qty?: number; price?: number | null; category?: string | null }[]
  }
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
      const category =
        typeof it.category === 'string' && it.category.trim().length > 0
          ? it.category.trim().slice(0, 20)
          : null
      return {
        name: it.name!.trim().slice(0, 200),
        qty: Math.min(20, Math.max(1, Math.floor(Number(it.qty) || 1))),
        price: priceNum,
        category,
        note: priceNum != null ? `NT$${priceNum}` : null,
      }
    })
  let store: { id: string | null; canonical_name: string } | null = null
  if (result.storeName && result.storeName.trim()) {
    try {
      const trimmed = result.storeName.trim()
      const known = await findKnownStoreByAlias(c.env, trimmed)
      store = known
        ? { id: known.id, canonical_name: known.canonical_name }
        : { id: null, canonical_name: trimmed }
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

const smartOrderSchema = z.object({
  query: z.string().trim().min(1).max(300),
  menu: z
    .array(
      z.object({
        name: z.string().trim().min(1).max(200),
        price: z.number().nullable().optional(),
        note: z.string().nullable().optional(),
      }),
    )
    .min(1)
    .max(120),
})

/**
 * POST /api/ai/smart-order — Natural-language menu ordering helper.
 * Parses sentences like "控肉飯不要香菜加荷包蛋，預算 120 內" into exact menu cart items,
 * extracted dietary/custom note, and budget guardrail warning.
 */
ai.post('/smart-order', async (c) => {
  const parsed = smartOrderSchema.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return c.json({ error: 'invalid_body' }, 400)

  const { query, menu } = parsed.data
  const qLower = query.toLowerCase()

  // Extract optional budget cap from natural language (e.g., "預算120", "120內", "under 120")
  const budgetMatch = query.match(/(?:預算|不超過|以內|under|max)\s*(?:NT\$|\$)?\s*(\d{2,5})/i)
    ?? query.match(/(\d{2,5})\s*(?:元|塊)?\s*(?:以內|內|以下)/)
  const budgetMax = budgetMatch ? Math.min(10_000, Number(budgetMatch[1])) : null

  // Deterministic fast-path: sort menu items longest-first so "大腸臭臭鍋" matches before "臭臭鍋"
  const sortedMenu = [...menu].sort((a, b) => b.name.length - a.name.length)
  const localHits: { name: string; qty: number; price: number | null }[] = []
  let residual = qLower
  for (const m of sortedMenu) {
    const key = m.name.toLowerCase()
    if (key.length >= 2 && residual.includes(key)) {
      const qtyRegex = new RegExp(`${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*(?:[*x×]\\s*(\\d+)|(\\d+)\\s*(?:份|碗|杯|個))`)
      const qm = residual.match(qtyRegex)
      const qty = qm ? Math.min(20, Math.max(1, Number(qm[1] || qm[2] || 1))) : 1
      localHits.push({ name: m.name, qty, price: m.price ?? null })
      residual = residual.replace(key, ' ')
    }
  }

  // Extract common dietary/custom phrases locally
  const noteParts: string[] = []
  for (const kw of [
    '不要香菜', '去香菜', '不加蔥', '不要蔥', '不要辣', '不辣', '微辣', '小辣', '中辣', '大辣',
    '少飯', '飯少', '加飯', '無糖', '微糖', '半糖', '少糖', '去冰', '微冰', '少冰', '溫', '熱',
    '素食', '蛋奶素', '全素', '加蛋', '不要洋蔥', '醬分開',
  ]) {
    if (query.includes(kw)) noteParts.push(kw)
  }

  if (localHits.length > 0) {
    const total = localHits.reduce((s, it) => s + (it.price ?? 0) * it.qty, 0)
    const budgetExceeded = budgetMax != null && total > budgetMax
    return c.json({
      source: 'local',
      items: localHits,
      note: noteParts.join('、') || null,
      budgetMax,
      estimatedTotal: localHits.some((it) => it.price != null) ? total : null,
      budgetExceeded,
    })
  }

  // LLM fallback for fuzzy / English / descriptive requests
  const menuListText = menu
    .slice(0, 80)
    .map((m, i) => `${i + 1}. ${m.name}${m.price != null ? ` (NT$${m.price})` : ''}`)
    .join('\n')
  try {
    const raw = await complete(
      c.env,
      [
        {
          role: 'system',
          content:
            '你是校園點餐助手。請把使用者的點餐需求對應到提供菜單中的「精確品項名稱」，回傳 JSON：' +
            '{"items":[{"name":"菜單上完全一致的品項名","qty":1}],"note":"客製化備註或null"}。' +
            '不要捏造菜單上沒有的品項；若完全找不到符合品項，items 回傳空陣列。',
        },
        {
          role: 'user',
          content: `菜單：\n${menuListText}\n\n使用者需求：${query}`,
        },
      ],
      { jsonMode: true, maxTokens: 320, timeoutMs: 12_000 },
    )
    const parsedAi = JSON.parse(raw) as { items?: { name?: string; qty?: number }[]; note?: string | null }
    const menuByName = new Map(menu.map((m) => [m.name.trim().toLowerCase(), m]))
    const matched: { name: string; qty: number; price: number | null }[] = []
    for (const it of parsedAi.items ?? []) {
      const m = menuByName.get((it.name ?? '').trim().toLowerCase())
      if (m) {
        matched.push({
          name: m.name,
          qty: Math.min(20, Math.max(1, Math.floor(Number(it.qty) || 1))),
          price: m.price ?? null,
        })
      }
    }
    const total = matched.reduce((s, it) => s + (it.price ?? 0) * it.qty, 0)
    const budgetExceeded = budgetMax != null && total > budgetMax
    return c.json({
      source: 'ai',
      items: matched,
      note: (parsedAi.note && parsedAi.note.trim()) || noteParts.join('、') || null,
      budgetMax,
      estimatedTotal: matched.some((it) => it.price != null) ? total : null,
      budgetExceeded,
    })
  } catch (err) {
    console.error('[ai:smart-order] fallback failed', String(err))
    return c.json({
      source: 'local',
      items: [],
      note: noteParts.join('、') || null,
      budgetMax,
      estimatedTotal: null,
      budgetExceeded: false,
    })
  }
})

const receiptSplitSchema = z.object({
  imageBase64: z.string().min(100),
  mimeType: z.enum(['image/jpeg', 'image/png', 'image/webp']),
  orders: z
    .array(
      z.object({
        id: z.string().min(1).max(120),
        buyerName: z.string().max(120),
        itemText: z.string().max(400),
        qty: z.number().int().min(1).max(99),
        priceEst: z.number().nullable().optional(),
      }),
    )
    .min(1)
    .max(40),
})

/**
 * POST /api/ai/receipt-split — Host snaps a receipt photo after buying;
 * AI matches receipt line items against active orders and suggests price_actual per order.
 */
ai.post('/receipt-split', async (c) => {
  const user = c.get('user')
  const parsed = receiptSplitSchema.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return c.json({ error: 'invalid_body' }, 400)
  const { imageBase64, mimeType, orders } = parsed.data
  if (imageBase64.length > OCR_MAX_BASE64_LEN) {
    return c.json({ error: 'image_too_large' }, 413)
  }

  const day = Math.floor(Date.now() / 86_400_000)
  const bucket = await c.env.DB
    .prepare(
      `INSERT INTO rate_limit_bucket (id, count, updated_at) VALUES (?, 1, ?)
       ON CONFLICT (id) DO UPDATE SET count = count + 1, updated_at = excluded.updated_at
       RETURNING count`,
    )
    .bind(`receipt-split:${user.id}:${day}`, Date.now())
    .first<{ count: number }>()
  if (Number(bucket?.count ?? 1) > OCR_PER_DAY) {
    return c.json({ error: 'rate_limited', limit: OCR_PER_DAY }, 429)
  }

  const orderLines = orders
    .map(
      (o, i) =>
        `${i + 1}. orderId=${o.id} | 買家=${o.buyerName} | 品項=${o.itemText} (×${o.qty})${o.priceEst != null ? ` | 預估=NT$${o.priceEst}` : ''}`,
    )
    .join('\n')

  const prompt =
    '這是一張外帶／餐飲收據或發票照片。請讀取收據上的品項金額與總計，並對照以下待分帳的訂單列表，回傳每筆訂單建議的實價餐費（整數新台幣，不含跑腿費）。\n' +
    `訂單列表：\n${orderLines}\n\n` +
    '只回傳 JSON：{"receiptTotal":數字或null,"suggestions":[{"orderId":"對應orderId","priceActual":整數金額,"reason":"簡短說明"}]}。' +
    '若某筆訂單在收據上找不到對應金額，請不要放進 suggestions。'

  let raw: string
  try {
    raw = await completeVision(c.env, prompt, imageBase64, mimeType, { jsonMode: true })
  } catch (err) {
    console.error('[ai:receipt-split] vision failed', String(err))
    return c.json({ error: 'receipt_ocr_failed' }, 502)
  }

  let parsedRes: {
    receiptTotal?: number | null
    suggestions?: { orderId?: string; priceActual?: number; reason?: string }[]
  }
  try {
    parsedRes = JSON.parse(raw) as typeof parsedRes
  } catch {
    return c.json({ error: 'receipt_unparseable' }, 502)
  }

  const validOrderIds = new Set(orders.map((o) => o.id))
  const suggestions = (parsedRes.suggestions ?? [])
    .filter(
      (s) =>
        s &&
        typeof s.orderId === 'string' &&
        validOrderIds.has(s.orderId) &&
        Number.isFinite(Number(s.priceActual)) &&
        Number(s.priceActual) >= 0,
    )
    .map((s) => ({
      orderId: s.orderId!,
      priceActual: Math.min(10_000, Math.round(Number(s.priceActual))),
      reason: typeof s.reason === 'string' ? s.reason.trim().slice(0, 120) : '',
    }))

  const receiptTotal =
    parsedRes.receiptTotal != null && Number.isFinite(Number(parsedRes.receiptTotal))
      ? Math.min(100_000, Math.round(Number(parsedRes.receiptTotal)))
      : null

  return c.json({ receiptTotal, suggestions })
})
