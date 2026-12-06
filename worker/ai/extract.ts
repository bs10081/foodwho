import { z } from 'zod'
import { complete, aiModelName } from './complete.ts'

/**
 * Store-name extraction + post structuring.
 * Always validated with zod; falls back to deterministic alias matching
 * when the model output is missing/invalid.
 */

const draftSchema = z.object({
  storeName: z.string().nullable().default(null),
  items: z
    .array(
      z.object({
        name: z.string(),
        qty: z.number().int().min(1).max(20).default(1),
        note: z.string().nullable().default(null),
      }),
    )
    .default([]),
  // R3 AI enhancement: advisory time extraction (epoch ms, Asia/Taipei).
  // cutoffAt = order deadline; runAt = when the author plans to buy/pick up.
  cutoffAt: z.number().int().positive().nullable().default(null),
  runAt: z.number().int().positive().nullable().default(null),
})

export type PostDraft = z.infer<typeof draftSchema>

const SYSTEM_PROMPT = `You extract structured data from a Chinese or English lunch-run post.
Return JSON exactly: {"storeName": string|null, "items":[{"name": string, "qty": int, "note": string|null}], "cutoffAt": int|null, "runAt": int|null}
- storeName: the shop/restaurant the person plans to visit or wants food from; null if none.
- items: what they want to order/buy; empty array if unspecified.
- cutoffAt: epoch milliseconds of the ORDER DEADLINE if the post states one (e.g. 截止12:00, 12:00前點); null if none.
- runAt: epoch milliseconds of the planned BUY/PICKUP time if stated (e.g. 12:15要去買, 中午去買); null if none.
- Resolve relative expressions (中午, 下課後, 今天下午) against the current time given in the user message (Asia/Taipei, UTC+8); round to the nearest sensible minute.
Output ONLY the JSON object.`

export async function extractDraft(env: Env, text: string): Promise<PostDraft> {
  const now = new Date()
  const prompt =
    `Now: ${now.getTime()} epoch ms (Asia/Taipei, UTC+8; local time ${now.toISOString()}).\n` +
    `Post:\n"""\n${text}\n"""`
  let draft: PostDraft | null = null

  try {
    const raw = await complete(env, [
      { role: 'system', content: SYSTEM_PROMPT },
      { role: 'user', content: prompt },
    ], { jsonMode: true, maxTokens: 2048 })
    const parsed = draftSchema.safeParse(JSON.parse(raw))
    if (parsed.success) draft = parsed.data
  } catch (err) {
    console.warn('[ai] extract failed, using fallback', String(err))
  }

  // deterministic fallback: known-store alias matching
  if (!draft?.storeName) {
    const known = await findKnownStoreByAlias(env, text)
    if (known) {
      draft = {
        storeName: known.canonical_name,
        items: draft?.items ?? [],
        cutoffAt: draft?.cutoffAt ?? null,
        runAt: draft?.runAt ?? null,
      }
    }
  }
  return draft ?? { storeName: null, items: [], cutoffAt: null, runAt: null }
}

// ---------- store resolution ----------

function normalize(s: string): string {
  return s
    .toLowerCase()
    .replace(/[\s#()（）]+/g, ' ')
    .replace(/[^\p{L}\p{N}\s]/gu, '')
    .trim()
}

async function findKnownStoreByAlias(
  env: Env,
  text: string,
): Promise<{ id: string; canonical_name: string; place_id: string | null; enriched_at: number | null } | null> {
  const stores = await env.DB.prepare(
    'SELECT id, canonical_name, aliases, place_id, enriched_at FROM stores LIMIT 500',
  ).all<{
    id: string
    canonical_name: string
    aliases: string | null
    place_id: string | null
    enriched_at: number | null
  }>()
  const haystack = normalize(text)
  for (const s of stores.results ?? []) {
    const names = [s.canonical_name, ...safeAliases(s.aliases)]
    for (const n of names) {
      if (n && haystack.includes(normalize(n))) return s
    }
  }
  return null
}

function safeAliases(json: string | null): string[] {
  try {
    const v = JSON.parse(json ?? '[]') as unknown
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []
  } catch {
    return []
  }
}

/** Resolve a draft storeName to a stores row (find-or-create). */
export async function resolveStore(
  env: Env,
  storeName: string,
): Promise<{
  id: string
  canonical_name: string
  created: boolean
  place_id: string | null
  enriched_at: number | null
}> {
  const known = await findKnownStoreByAlias(env, storeName)
  if (known) return { ...known, created: false }

  const id = `store-${crypto.randomUUID()}`
  await env.DB.prepare(
    'INSERT INTO stores (id, canonical_name, aliases, created_at) VALUES (?, ?, ?, ?)',
  )
    .bind(id, storeName.trim(), '[]', Date.now())
    .run()
  return { id, canonical_name: storeName.trim(), created: true, place_id: null, enriched_at: null }
}

export { aiModelName }
