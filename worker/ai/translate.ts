import { sha256Hex } from '../auth/magic-rate-limit.ts'
import { AiTruncatedError, aiModelName, complete } from './complete.ts'

export type TargetLang = 'zh-TW' | 'en'
export type DetectedLang = 'zh-TW' | 'en' | 'other' | 'neutral'
export type TranslateContext =
  | 'post'
  | 'comment'
  | 'chat'
  | 'request'
  | 'note'
  | 'review'
  | 'item'
  | 'place'

export type TranslationResult = {
  translated: string
  sourceLang: DetectedLang
  targetLang: TargetLang
  model: string
  cached: boolean
}

const LANG_NAMES: Record<TargetLang, string> = {
  'zh-TW': 'Traditional Chinese as used in Taiwan (臺灣繁體中文，自然親切口語，避免中國用語)',
  en: 'natural, casual English',
}

const CONTEXT_HINTS: Record<TranslateContext, string> = {
  post: 'a campus meal-run / group-order post',
  comment: 'a short public discussion comment on a campus meal-run post',
  chat: 'a direct chat message between a buyer and a runner coordinating a meal pickup',
  request: 'a direct 1-on-1 campus errand request message',
  note: 'an order progress status update or buyer customization note',
  review: 'a short peer review after a campus meal run',
  item: 'a Taiwanese food/drink menu item or order dish name',
  place: 'a Taiwanese restaurant, school, or campus pickup location name',
}

/**
 * Lightweight, deterministic script-based language detection for user text.
 * Unlike trusting `post.lang` (which only captures the poster's UI language),
 * inspecting the actual text detects English posts written on a zh-TW UI and
 * Chinese chat replies written on an English UI.
 */
export function detectTextLang(raw: string): DetectedLang {
  const cleaned = raw
    .replace(/https?:\/\/\S+/gi, ' ')
    .replace(/[@#][\w-]+/g, ' ')
    .trim()
  if (!cleaned) return 'neutral'

  let han = 0
  let latin = 0
  let otherLetters = 0
  for (const ch of cleaned) {
    const cp = ch.codePointAt(0) ?? 0
    if (
      (cp >= 0x4e00 && cp <= 0x9fff) ||
      (cp >= 0x3400 && cp <= 0x4dbf) ||
      (cp >= 0x3100 && cp <= 0x312f) // Bopomofo
    ) {
      han += 1
    } else if ((cp >= 0x41 && cp <= 0x5a) || (cp >= 0x61 && cp <= 0x7a)) {
      latin += 1
    } else if (
      (cp >= 0x3040 && cp <= 0x30ff) || // Hiragana / Katakana
      (cp >= 0xac00 && cp <= 0xd7af) || // Hangul
      (cp >= 0x0e00 && cp <= 0x0e7f) || // Thai
      (cp >= 0x0400 && cp <= 0x04ff) || // Cyrillic
      (cp >= 0x0600 && cp <= 0x06ff) || // Arabic
      (cp >= 0x00c0 && cp <= 0x024f) || // Latin Extended (Vietnamese, European)
      (cp >= 0x1e00 && cp <= 0x1eff)
    ) {
      otherLetters += 1
    }
  }

  if (otherLetters >= 2 && otherLetters >= han) return 'other'
  if (han >= 2 || (han >= 1 && latin < 4)) return 'zh-TW'
  if (latin >= 3) return 'en'
  if (otherLetters >= 1) return 'other'
  return 'neutral'
}

function countScripts(text: string): { han: number; latin: number } {
  let han = 0
  let latin = 0
  for (const ch of text) {
    const cp = ch.codePointAt(0) ?? 0
    if ((cp >= 0x4e00 && cp <= 0x9fff) || (cp >= 0x3400 && cp <= 0x4dbf)) {
      han += 1
    } else if ((cp >= 0x41 && cp <= 0x5a) || (cp >= 0x61 && cp <= 0x7a)) {
      latin += 1
    }
  }
  return { han, latin }
}

/**
 * Guardrail against thinking/reasoning models (e.g. qwen3/qwen4) exhausting
 * max_tokens mid-thought and emitting a single stray word like "Heading" or an
 * unclosed <think> tag. Suspicious results must NEVER be cached.
 */
export function isSuspiciouslyTruncated(
  source: string,
  translated: string,
  targetLang: TargetLang,
): boolean {
  const tr = translated.trim()
  if (!tr) return true
  if (/<\/?think>/i.test(tr)) return true
  if (source.trim().length >= 15 && /^(?:heading|title|translation|output|text|result|note|summary)\.?$/i.test(tr)) {
    return true
  }

  const src = countScripts(source)
  const dst = countScripts(tr)

  if (targetLang === 'en') {
    if (src.han >= 12) {
      const words = tr.split(/\s+/).filter(Boolean).length
      if (tr.length < 12 || words < 3) return true
    }
    if (src.han >= 25 && tr.length < Math.floor(src.han * 0.7)) {
      return true
    }
  } else if (targetLang === 'zh-TW') {
    if (src.latin >= 45 && dst.han < 4) {
      return true
    }
  }

  return false
}

/** Clean up common LLM artifacts (<think> blocks, wrapper quotes, preambles). */
export function cleanModelTranslation(raw: string): string {
  let out = raw.replace(/<think>[\s\S]*?<\/think>/gi, '').trim()
  out = out.replace(/^```(?:\w+)?\s*/i, '').replace(/\s*```$/i, '').trim()
  out = out.replace(/^(?:Translation|Translated(?:\s+text)?|譯文|翻譯)\s*[:：]\s*/i, '').trim()
  if (
    (out.startsWith('"""') && out.endsWith('"""') && out.length > 6) ||
    (out.startsWith('"') && out.endsWith('"') && out.length > 2) ||
    (out.startsWith('「') && out.endsWith('」') && out.length > 2 && !raw.includes('「'))
  ) {
    out = out.replace(/^"""|"""$/g, '').replace(/^"|"$/g, '').trim()
  }
  return out.slice(0, 2000)
}

/**
 * Translate arbitrary in-app text using our configured local AI model
 * (`AI_CUSTOM_URL` + `AI_CUSTOM_MODEL`, with Workers AI fallback only if unset).
 * Cached permanently in D1 `text_translations` keyed by SHA-256(text) + targetLang.
 */
export async function translateText(
  env: Env,
  rawText: string,
  targetLang: TargetLang,
  opts: { context?: TranslateContext; force?: boolean } = {},
): Promise<TranslationResult | null> {
  const text = rawText.trim().slice(0, 1500)
  if (!text) return null

  const sourceLang = detectTextLang(text)
  if (!opts.force && (sourceLang === targetLang || sourceLang === 'neutral')) {
    return {
      translated: text,
      sourceLang,
      targetLang,
      model: 'noop',
      cached: true,
    }
  }

  const hash = await sha256Hex(text)
  if (!opts.force) {
    try {
      const cached = await env.DB.prepare(
        'SELECT translated, source_lang, model FROM text_translations WHERE content_hash = ? AND target_lang = ?',
      )
        .bind(hash, targetLang)
        .first<{ translated: string; source_lang: string | null; model: string | null }>()
      if (cached?.translated && !isSuspiciouslyTruncated(text, cached.translated, targetLang)) {
        return {
          translated: cached.translated,
          sourceLang: (cached.source_lang as DetectedLang | null) ?? sourceLang,
          targetLang,
          model: cached.model ?? aiModelName(env),
          cached: true,
        }
      }
    } catch {
      /* pre-0023 schema — fall through to live translate */
    }
  }

  const hint = CONTEXT_HINTS[opts.context ?? 'post']
  const baseMax = Math.min(3072, Math.max(2048, text.length * 10))
  const attempts = [baseMax, 3584]

  let cleaned = ''
  let lastErr: unknown = null
  for (let i = 0; i < attempts.length; i++) {
    try {
      const rawOut = await complete(
        env,
        [
          {
            role: 'system',
            content:
              `You translate ${hint}. ` +
              'Keep the friendly natural tone; preserve shop/brand names, campus building names, times, URLs, emojis, quantities, and NT$ amounts accurately. ' +
              'Output ONLY the complete translated text with no explanation, no quotes, and no preamble.' +
              (i > 0 ? ' Output the complete translation immediately without lengthy reasoning.' : ''),
          },
          {
            role: 'user',
            content: `Target language: ${LANG_NAMES[targetLang]}\nText:\n${text}`,
          },
        ],
        { maxTokens: attempts[i], rejectTruncated: true },
      )
      const candidate = cleanModelTranslation(rawOut)
      if (!isSuspiciouslyTruncated(text, candidate, targetLang)) {
        cleaned = candidate
        break
      }
      lastErr = new AiTruncatedError('translation output failed completeness check')
    } catch (err) {
      lastErr = err
      if (!(err instanceof AiTruncatedError) && i === 0) {
        throw err
      }
    }
  }

  if (!cleaned) {
    throw lastErr instanceof Error ? lastErr : new Error('translation_truncated')
  }

  const model = aiModelName(env)
  try {
    await env.DB.prepare(
      `INSERT INTO text_translations (content_hash, target_lang, source_lang, translated, model, created_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT (content_hash, target_lang) DO UPDATE SET
         translated = excluded.translated,
         model = excluded.model,
         created_at = excluded.created_at`,
    )
      .bind(hash, targetLang, sourceLang, cleaned, model, Date.now())
      .run()
  } catch {
    /* pre-0023 schema or transient write error — still return translation */
  }

  return {
    translated: cleaned,
    sourceLang,
    targetLang,
    model,
    cached: false,
  }
}

const MAX_BATCH_ITEMS = 200
const CACHE_QUERY_CHUNK = 80
const LLM_CHUNK_SIZE = 20
const LLM_CONCURRENCY = 3

type BatchEntry = { text: string; context: TranslateContext; hash: string }

/** Translate one chunk via a single structured JSON call; returns translated map. */
async function translateChunkOnce(
  env: Env,
  chunk: BatchEntry[],
  targetLang: TargetLang,
  maxTokens: number,
): Promise<Map<number, string>> {
  const inputObj: Record<string, string> = {}
  chunk.forEach((item, idx) => {
    inputObj[String(idx)] = item.text
  })

  const rawOut = await complete(
    env,
    [
      {
        role: 'system',
        content:
          'You are a precise bilingual translator for a Taiwanese university group-order meal app (Foodwho). ' +
          `Translate EVERY value in the input JSON object into ${LANG_NAMES[targetLang]}. ` +
          'Inputs include Taiwanese food/drink dishes, combo names, store names, campus buildings/areas, and short buyer notes. ' +
          'Preserve quantities, emojis, URLs, and NT$ amounts accurately. ' +
          'Return ONLY a valid JSON object mapping ALL the exact same string keys ("0", "1", ...) to their translated strings. No markdown, no commentary.',
      },
      {
        role: 'user',
        content: JSON.stringify(inputObj),
      },
    ],
    { jsonMode: true, maxTokens, rejectTruncated: true },
  )

  const stripped = rawOut.replace(/<think>[\s\S]*?<\/think>/gi, '').trim()
  const jsonMatch = stripped.match(/\{[\s\S]*\}/)
  const out = new Map<number, string>()
  if (!jsonMatch) return out
  const parsed = JSON.parse(jsonMatch[0]) as Record<string, unknown>

  for (let idx = 0; idx < chunk.length; idx++) {
    const val = parsed[String(idx)]
    if (typeof val !== 'string') continue
    const cleaned = cleanModelTranslation(val)
    if (!cleaned || isSuspiciouslyTruncated(chunk[idx].text, cleaned, targetLang)) continue
    out.set(idx, cleaned)
  }
  return out
}

/**
 * Translate a chunk with automatic half-split retry if a reasoning model hits
 * max_tokens or drops keys on a dense menu chunk.
 */
async function translateChunkResilient(
  env: Env,
  chunk: BatchEntry[],
  targetLang: TargetLang,
  depth = 0,
): Promise<{ entry: BatchEntry; translated: string }[]> {
  let matched = new Map<number, string>()
  try {
    matched = await translateChunkOnce(env, chunk, targetLang, 4096)
  } catch (err) {
    console.warn('[translate:batch] chunk attempt failed', { size: chunk.length, depth }, String(err))
  }

  const results: { entry: BatchEntry; translated: string }[] = []
  const missed: BatchEntry[] = []
  for (let idx = 0; idx < chunk.length; idx++) {
    const tr = matched.get(idx)
    if (tr) {
      results.push({ entry: chunk[idx], translated: tr })
    } else {
      missed.push(chunk[idx])
    }
  }

  // Retry any missed items once by splitting into smaller sub-chunks (≤ 10 items)
  if (missed.length > 0 && depth < 1) {
    const subSize = Math.max(1, Math.min(10, Math.ceil(missed.length / 2)))
    for (let i = 0; i < missed.length; i += subSize) {
      const sub = missed.slice(i, i + subSize)
      const retried = await translateChunkResilient(env, sub, targetLang, depth + 1)
      results.push(...retried)
    }
  }

  return results
}

/**
 * Batch-translate up to 200 short strings (full beverage/restaurant menus,
 * ordered dishes, buyer notes, store names, pickup points) using chunked D1
 * cache lookups and parallel resilient local-AI JSON batches.
 */
export async function translateBatch(
  env: Env,
  rawItems: { text: string; context?: TranslateContext }[],
  targetLang: TargetLang,
): Promise<{ translations: Record<string, string>; uncachedCount: number }> {
  const uniqueMap = new Map<string, TranslateContext>()
  for (const item of rawItems) {
    const trimmed = item.text.trim().slice(0, 500)
    if (!trimmed) continue
    const detected = detectTextLang(trimmed)
    if (detected === targetLang || detected === 'neutral') continue
    if (!uniqueMap.has(trimmed)) {
      uniqueMap.set(trimmed, item.context ?? 'item')
    }
    if (uniqueMap.size >= MAX_BATCH_ITEMS) break
  }

  if (uniqueMap.size === 0) {
    return { translations: {}, uncachedCount: 0 }
  }

  const entries = [...uniqueMap.entries()].map(([text, context]) => ({ text, context }))
  const hashes = await Promise.all(entries.map((e) => sha256Hex(e.text)))

  const translations: Record<string, string> = {}
  const missing: BatchEntry[] = []

  // Chunked D1 lookup (80 hashes per query to stay safely below SQLite's bind limit)
  const cachedByHash = new Map<string, string>()
  try {
    const queryPromises: Promise<D1Result<{ content_hash: string; translated: string }>>[] = []
    for (let offset = 0; offset < hashes.length; offset += CACHE_QUERY_CHUNK) {
      const slice = hashes.slice(offset, offset + CACHE_QUERY_CHUNK)
      const placeholders = slice.map(() => '?').join(',')
      queryPromises.push(
        env.DB.prepare(
          `SELECT content_hash, translated FROM text_translations
            WHERE target_lang = ? AND content_hash IN (${placeholders})`,
        )
          .bind(targetLang, ...slice)
          .all<{ content_hash: string; translated: string }>(),
      )
    }
    const results = await Promise.all(queryPromises)
    for (const res of results) {
      for (const r of res.results ?? []) {
        if (r.translated) cachedByHash.set(r.content_hash, r.translated)
      }
    }
  } catch {
    /* pre-0023 schema — fall through */
  }

  for (let i = 0; i < entries.length; i++) {
    const { text, context } = entries[i]
    const hash = hashes[i]
    const hit = cachedByHash.get(hash)
    if (hit && !isSuspiciouslyTruncated(text, hit, targetLang)) {
      translations[text] = hit
    } else {
      missing.push({ text, context, hash })
    }
  }

  if (missing.length === 0) {
    return { translations, uncachedCount: 0 }
  }

  // Split missing strings into chunks of 20 and process with bounded parallelism (3 concurrent)
  const chunks: BatchEntry[][] = []
  for (let offset = 0; offset < missing.length; offset += LLM_CHUNK_SIZE) {
    chunks.push(missing.slice(offset, offset + LLM_CHUNK_SIZE))
  }

  const fresh: { entry: BatchEntry; translated: string }[] = []
  for (let i = 0; i < chunks.length; i += LLM_CONCURRENCY) {
    const wave = chunks.slice(i, i + LLM_CONCURRENCY)
    const waveResults = await Promise.all(
      wave.map((chunk) => translateChunkResilient(env, chunk, targetLang)),
    )
    for (const chunkRes of waveResults) {
      fresh.push(...chunkRes)
    }
  }

  const model = aiModelName(env)
  const now = Date.now()
  const writeStmts: D1PreparedStatement[] = []
  for (const { entry, translated } of fresh) {
    translations[entry.text] = translated
    const sourceLang = detectTextLang(entry.text)
    writeStmts.push(
      env.DB.prepare(
        `INSERT INTO text_translations (content_hash, target_lang, source_lang, translated, model, created_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT (content_hash, target_lang) DO UPDATE SET
           translated = excluded.translated,
           model = excluded.model,
           created_at = excluded.created_at`,
      ).bind(entry.hash, targetLang, sourceLang, translated, model, now),
    )
  }

  if (writeStmts.length > 0) {
    try {
      for (let i = 0; i < writeStmts.length; i += 50) {
        await env.DB.batch(writeStmts.slice(i, i + 50))
      }
    } catch {
      /* transient write failure — still return in-memory translations */
    }
  }

  return { translations, uncachedCount: fresh.length }
}

/**
 * Lazy, cached post-body translation. Checks `post_translations` first (used by
 * feed/detail SQL joins for 0ms reads), then delegates to `translateText` and
 * mirrors the result into `post_translations`.
 */
export async function translatePost(
  env: Env,
  postId: string,
  targetLang: TargetLang,
  opts: { force?: boolean } = {},
): Promise<TranslationResult | null> {
  const post = await env.DB.prepare('SELECT body, lang, hidden_at FROM posts WHERE id = ?')
    .bind(postId)
    .first<{ body: string; lang: string; hidden_at: number | null }>()
  if (!post || post.hidden_at != null) return null

  const sourceLang = detectTextLang(post.body)

  if (!opts.force) {
    const cached = await env.DB.prepare(
      'SELECT body_translated, model FROM post_translations WHERE post_id = ? AND lang = ?',
    )
      .bind(postId, targetLang)
      .first<{ body_translated: string; model: string | null }>()
    if (
      cached?.body_translated &&
      !isSuspiciouslyTruncated(post.body, cached.body_translated, targetLang)
    ) {
      return {
        translated: cached.body_translated,
        sourceLang,
        targetLang,
        model: cached.model ?? aiModelName(env),
        cached: true,
      }
    }
  }

  const res = await translateText(env, post.body, targetLang, {
    context: 'post',
    force: opts.force,
  })
  if (!res) return null

  if (res.model !== 'noop') {
    await env.DB.prepare(
      `INSERT INTO post_translations (post_id, lang, body_translated, model, created_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (post_id, lang) DO UPDATE SET
         body_translated = excluded.body_translated,
         model = excluded.model`,
    )
      .bind(postId, targetLang, res.translated, res.model, Date.now())
      .run()
  }

  return res
}

/** Simple D1 sliding-bucket rate guard for uncached translation requests. */
export async function isTranslateRateLimited(
  db: D1Database,
  bucketKey: string,
  limit: number,
): Promise<boolean> {
  try {
    const row = await db
      .prepare(
        `INSERT INTO rate_limit_bucket (id, count, updated_at) VALUES (?, 1, ?)
         ON CONFLICT (id) DO UPDATE SET count = count + 1, updated_at = excluded.updated_at
         RETURNING count`,
      )
      .bind(bucketKey, Date.now())
      .first<{ count: number }>()
    return Number(row?.count ?? 1) > limit
  } catch {
    return false
  }
}
