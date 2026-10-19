/**
 * Low-level text completion. Providers: Workers AI (default) or an
 * OpenAI-compatible custom endpoint (our own local AI) via AI_CUSTOM_* secrets.
 */

const WORKERS_AI_MODEL = '@cf/meta/llama-3.2-3b-instruct'

export type ChatMessage = { role: 'system' | 'user' | 'assistant'; content: string }

export function aiModelName(env: Env): string {
  return env.AI_CUSTOM_MODEL || WORKERS_AI_MODEL
}

export async function complete(
  env: Env,
  messages: ChatMessage[],
  opts: { jsonMode?: boolean; maxTokens?: number } = {},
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
  opts: { jsonMode?: boolean; maxTokens?: number },
): Promise<string> {
  const res = await fetch(`${env.AI_CUSTOM_URL}/chat/completions`, {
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
  })
  if (!res.ok) throw new Error(`custom AI endpoint ${res.status}`)
  const body = (await res.json()) as { choices?: { message?: { content?: string } }[] }
  const content = body.choices?.[0]?.message?.content
  if (!content) throw new Error('empty custom AI response')
  return content
}
