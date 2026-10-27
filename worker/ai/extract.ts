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
})

export type PostDraft = z.infer<typeof draftSchema>

const SYSTEM_PROMPT = `You extract structured data from a Chinese or English lunch-run post.
Return JSON exactly: {"storeName": string|null, "items":[{"name": string, "qty": int, "note": string|null}]}
- storeName: the shop/restaurant the person plans to visit or wants food from; null if none.
- items: what they want to order/buy; empty array if unspecified.
Output ONLY the JSON object.`

export async function extractDraft(env: Env, text: string): Promise<PostDraft> {
  const prompt = `Post:\n"""\n${text}\n"""`
  let draft: PostDraft | null = null

  try {
    const raw = await complete(env, [
      { role: 'system', content: SYSTEM_PROMPT },
      { role: 'user', content: prompt },
    ])
    const parsed = draftSchema.safeParse(JSON.parse(raw))
    if (parsed.success) draft = parsed.data
  } catch (err) {
    console.warn('[ai] extract failed, using fallback', String(err))
  }

  // deterministic fallback: known-store alias matching
  if (!draft?.storeName) {
    const known = await findKnownStoreByAlias(env, text)
    if (known) {
      draft = { storeName: known.canonical_name, items: draft?.items ?? [] }
    }
  }
  return draft ?? { storeName: null, items: [] }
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
): Promise<{ id: string; canonical_name: string; place_id: string | null; map_meta_at: number | null } | null> {
  const stores = await env.DB.prepare(
    'SELECT id, canonical_name, aliases, place_id, map_meta_at FROM stores LIMIT 500',
  ).all<{
    id: string
    canonical_name: string
    aliases: string | null
    place_id: string | null
    map_meta_at: number | null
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
  map_meta_at: number | null
}> {
  const known = await findKnownStoreByAlias(env, storeName)
  if (known) return { ...known, created: false }

  const id = `store-${crypto.randomUUID()}`
  await env.DB.prepare(
    'INSERT INTO stores (id, canonical_name, aliases, created_at) VALUES (?, ?, ?, ?)',
  )
    .bind(id, storeName.trim(), '[]', Date.now())
    .run()
  return { id, canonical_name: storeName.trim(), created: true, place_id: null, map_meta_at: null }
}

export { aiModelName }
