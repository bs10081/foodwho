/**
 * Low-level text completion. Providers: Workers AI (default) or an
 * OpenAI-compatible custom endpoint (our own local AI) via AI_CUSTOM_* secrets.
 */

const WORKERS_AI_MODEL = '@cf/meta/llama-3.2-3b-instruct'

export type ChatMessage = { role: 'system' | 'user' | 'assistant'; content: string }

export class AiTruncatedError extends Error {
  constructor(message = 'AI response truncated at max_tokens') {
    super(message)
    this.name = 'AiTruncatedError'
  }
}

export function aiModelName(env: Env): string {
  return env.AI_CUSTOM_MODEL || WORKERS_AI_MODEL
}

export async function complete(
  env: Env,
  messages: ChatMessage[],
  opts: {
    jsonMode?: boolean
    maxTokens?: number
    rejectTruncated?: boolean
    timeoutMs?: number
    retries?: number
  } = {},
): Promise<string> {
  return env.AI_CUSTOM_URL && env.AI_CUSTOM_MODEL
    ? completeCustom(env, messages, opts)
    : completeWorkersAi(env, messages, opts)
}

async function completeWorkersAi(
  env: Env,
  messages: ChatMessage[],
  opts: { jsonMode?: boolean; maxTokens?: number },
): Promise<string> {
  const res = await env.AI.run(WORKERS_AI_MODEL, {
    messages,
    max_tokens: opts.maxTokens ?? 512,
    ...(opts.jsonMode ? { response_format: { type: 'json_object' } } : {}),
  })
  const out = res as unknown as { response?: string }
  if (!out.response) throw new Error('empty AI response')
  return out.response
}

async function completeCustom(
  env: Env,
  messages: ChatMessage[],
  opts: {
    jsonMode?: boolean
    maxTokens?: number
    rejectTruncated?: boolean
    timeoutMs?: number
    retries?: number
  },
): Promise<string> {
  const res = await fetchWithRetry(
    `${env.AI_CUSTOM_URL}/chat/completions`,
    {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(env.AI_CUSTOM_TOKEN ? { authorization: `Bearer ${env.AI_CUSTOM_TOKEN}` } : {}),
      },
      body: JSON.stringify({
        model: env.AI_CUSTOM_MODEL,
        messages,
        ...(opts.jsonMode ? { response_format: { type: 'json_object' } } : {}),
        max_tokens: opts.maxTokens ?? 512,
        temperature: 0,
      }),
      ...(opts.timeoutMs ? { signal: AbortSignal.timeout(opts.timeoutMs) } : {}),
    },
    opts.retries ?? 3,
  )
  if (!res.ok) throw new Error(`custom AI endpoint ${res.status} ${await describeFailure(res)}`)
  const body = (await res.json()) as {
    choices?: { finish_reason?: string | null; message?: { content?: string | null } }[]
  }
  const choice = body.choices?.[0]
  if (opts.rejectTruncated && choice?.finish_reason === 'length') {
    throw new AiTruncatedError('custom AI response truncated at max_tokens')
  }
  const content = choice?.message?.content
  if (!content) throw new Error('empty custom AI response')
  return content
}

/**
 * Retry transient failures (5xx / network) with backoff — a single blip at
 * the admin's local-AI endpoint shouldn't kill an AI call.
 *
 * On non-ok we capture edge/origin diagnostics (cf-ray, server, body snippet)
 * so failures are traceable in `wrangler tail` — e.g. a 530 with body
 * "error code: 1016" means the endpoint hostname didn't resolve at the edge
 * (check the AI_CUSTOM_URL secret!).
 */
async function fetchWithRetry(
  url: string,
  init: RequestInit,
  attempts = 3,
): Promise<Response> {
  let lastErr: unknown
  for (let i = 0; i < attempts; i++) {
    try {
      const res = await fetch(url, init)
      if (res.status < 500) return res
      lastErr = new Error(`custom AI endpoint ${res.status} ${await describeFailure(res)}`)
    } catch (err) {
      lastErr = err
    }
    if (i < attempts - 1) await new Promise((r) => setTimeout(r, 300 * (i + 1)))
  }
  throw lastErr instanceof Error ? lastErr : new Error('custom AI fetch failed')
}

async function describeFailure(res: Response): Promise<string> {
  const ray = res.headers.get('cf-ray') ?? '?'
  const server = res.headers.get('server') ?? '?'
  let snippet = ''
  try {
    snippet = (await res.text()).replace(/\s+/g, ' ').trim().slice(0, 200)
  } catch {
    /* body unreadable */
  }
  return `(ray=${ray} server=${server} body=${snippet || '<empty>'})`
}

/**
 * R3 Phase 6 vision completion (menu OCR). Prefers the admin's own local AI
 * (AI_CUSTOM_URL, OpenAI-compatible multimodal) to cut cost; falls back to
 * the Workers AI vision model when no custom endpoint is configured. The
 * image is passed as a base64 data URL and is NEVER persisted — only the
 * extracted text comes back (same saving discipline as places: ID-only).
 */
const WORKERS_AI_VISION_MODEL = '@cf/meta/llama-3.2-11b-vision-instruct'

export async function completeVision(
  env: Env,
  prompt: string,
  imageBase64: string,
  mimeType: string,
  opts: { jsonMode?: boolean; maxTokens?: number } = {},
): Promise<string> {
  if (env.AI_CUSTOM_URL && env.AI_CUSTOM_MODEL) {
    // OpenAI-compatible multimodal content array.
    const res = await fetchWithRetry(`${env.AI_CUSTOM_URL}/chat/completions`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(env.AI_CUSTOM_TOKEN ? { authorization: `Bearer ${env.AI_CUSTOM_TOKEN}` } : {}),
      },
      body: JSON.stringify({
        model: env.AI_CUSTOM_MODEL,
        messages: [
          {
            role: 'user',
            content: [
              { type: 'text', text: prompt },
              { type: 'image_url', image_url: { url: `data:${mimeType};base64,${imageBase64}` } },
            ],
          },
        ],
        ...(opts.jsonMode ? { response_format: { type: 'json_object' } } : {}),
        max_tokens: opts.maxTokens ?? 2048,
        temperature: 0,
      }),
    })
    if (!res.ok) throw new Error(`custom AI endpoint ${res.status} ${await describeFailure(res)}`)
    const body = (await res.json()) as { choices?: { message?: { content?: string } }[] }
    const content = body.choices?.[0]?.message?.content
    if (!content) throw new Error('empty custom AI response')
    return content
  }
  // Workers AI vision fallback.
  const res = await env.AI.run(WORKERS_AI_VISION_MODEL, {
    image: `data:${mimeType};base64,${imageBase64}`,
    prompt,
    max_tokens: opts.maxTokens ?? 1024,
  })
  const out = res as unknown as { response?: string }
  if (!out.response) throw new Error('empty AI response')
  return out.response
}
