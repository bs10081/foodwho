import { z } from 'zod'

/**
 * Store-name extraction + post structuring.
 * Providers: Workers AI (default) or a custom OpenAI-compatible endpoint
 * (AI_CUSTOM_URL / AI_CUSTOM_MODEL secrets) for our own local AI.
 * Always validated with zod + deterministic alias fallback.
 */

const WORKERS_AI_MODEL = '@cf/meta/llama-3.2-3b-instruct'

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
    const raw =
      env.AI_CUSTOM_URL && env.AI_CUSTOM_MODEL
        ? await completeCustom(env, prompt)
        : await completeWorkersAi(env, prompt)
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

async function completeWorkersAi(env: Env, prompt: string): Promise<string> {
  const res = await env.AI.run(WORKERS_AI_MODEL, {
    messages: [
      { role: 'system', content: SYSTEM_PROMPT },
      { role: 'user', content: prompt },
    ],
    max_tokens: 512,
    response_format: { type: 'json_object' },
  })
  const out = res as unknown as { response?: string }
  if (!out.response) throw new Error('empty AI response')
  return out.response
}

async function completeCustom(env: Env, prompt: string): Promise<string> {
  const res = await fetch(`${env.AI_CUSTOM_URL}/chat/completions`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(env.AI_CUSTOM_TOKEN ? { authorization: `Bearer ${env.AI_CUSTOM_TOKEN}` } : {}),
    },
    body: JSON.stringify({
      model: env.AI_CUSTOM_MODEL,
      messages: [
        { role: 'system', content: SYSTEM_PROMPT },
        { role: 'user', content: prompt },
      ],
      response_format: { type: 'json_object' },
      temperature: 0,
    }),
  })
  if (!res.ok) throw new Error(`custom AI endpoint ${res.status}`)
  const body = (await res.json()) as { choices?: { message?: { content?: string } }[] }
  const content = body.choices?.[0]?.message?.content
  if (!content) throw new Error('empty custom AI response')
  return content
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
): Promise<{ id: string; canonical_name: string } | null> {
  const stores = await env.DB.prepare(
    'SELECT id, canonical_name, aliases FROM stores LIMIT 500',
  ).all<{ id: string; canonical_name: string; aliases: string | null }>()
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
): Promise<{ id: string; canonical_name: string; created: boolean }> {
  const known = await findKnownStoreByAlias(env, storeName)
  if (known && normalize(known.canonical_name) === normalize(storeName)) {
    return { ...known, created: false }
  }
  if (known) return { ...known, created: false }

  const id = `store-${crypto.randomUUID()}`
  await env.DB.prepare(
    'INSERT INTO stores (id, canonical_name, aliases, created_at) VALUES (?, ?, ?, ?)',
  )
    .bind(id, storeName.trim(), '[]', Date.now())
    .run()
  return { id, canonical_name: storeName.trim(), created: true }
}
