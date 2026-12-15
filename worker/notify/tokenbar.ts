/**
 * Pluggable Tokenbar notification channel hosted natively inside our Cloudflare Worker.
 * - Uses the official Foodwho `type: "service"` account configured via Worker secrets:
 *   TOKENBAR_SERVICE_ADDRESS + TOKENBAR_MASTER_TOKEN (+ optional TOKENBAR_API_BASE).
 * - Caches the 1-hour JWT in KV (`CACHE`) for 50 minutes and auto-refreshes once on 401.
 * - Privacy invariant: NEVER transmit bank accounts, phone numbers, or personal secrets.
 * - Best-effort channel: email remains the reliable backbone; unset secrets = clean no-op.
 */

const DEFAULT_TOKENBAR_BASE = 'https://tokenbar.me'
const JWT_KV_KEY = 'tokenbar:service:jwt:v1'
const JWT_TTL_SECONDS = 50 * 60 // 50m (JWT lasts 60m)

export function tokenbarBase(env: Env): string {
  return (env.TOKENBAR_API_BASE?.trim() || DEFAULT_TOKENBAR_BASE).replace(/\/+$/, '')
}

export function isTokenbarConfigured(env: Env): boolean {
  return Boolean(env.TOKENBAR_SERVICE_ADDRESS?.trim() && env.TOKENBAR_MASTER_TOKEN?.trim())
}

async function loginForJwt(env: Env): Promise<string | null> {
  const address = env.TOKENBAR_SERVICE_ADDRESS?.trim()
  const masterToken = env.TOKENBAR_MASTER_TOKEN?.trim()
  if (!address || !masterToken) return null

  const res = await fetch(`${tokenbarBase(env)}/login`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      'User-Agent': 'curl/8.0',
    },
    body: JSON.stringify({ address, master_token: masterToken }),
  })
  if (!res.ok) {
    console.error('[tokenbar:login] failed', res.status)
    return null
  }
  const data = (await res.json().catch(() => null)) as { jwt?: string } | null
  if (!data?.jwt) return null
  await env.CACHE.put(JWT_KV_KEY, data.jwt, { expirationTtl: JWT_TTL_SECONDS }).catch(() => {})
  return data.jwt
}

async function getServiceJwt(env: Env, forceRefresh = false): Promise<string | null> {
  if (!forceRefresh) {
    const cached = await env.CACHE.get(JWT_KV_KEY).catch(() => null)
    if (cached) return cached
  }
  return loginForJwt(env)
}

export async function sendTokenbarMessage(
  env: Env,
  opts: {
    to: string
    body: string
    kind?: 'message' | 'notice'
    idempotencyKey?: string
  },
): Promise<{ ok: boolean; status: number }> {
  if (!isTokenbarConfigured(env)) return { ok: false, status: 0 }

  const attempt = async (jwt: string) => {
    const headers: Record<string, string> = {
      Authorization: `Bearer ${jwt}`,
      'Content-Type': 'application/json',
      Accept: 'application/json',
      'User-Agent': 'curl/8.0',
    }
    if (opts.idempotencyKey) {
      headers['Idempotency-Key'] = opts.idempotencyKey.slice(0, 128)
    }
    return fetch(`${tokenbarBase(env)}/messages`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        to: opts.to,
        kind: opts.kind ?? 'message',
        content: { body: opts.body.slice(0, 4000), format: 'markdown' },
      }),
    })
  }

  let jwt = await getServiceJwt(env, false)
  if (!jwt) return { ok: false, status: 401 }

  let res = await attempt(jwt)
  if (res.status === 401) {
    jwt = await getServiceJwt(env, true)
    if (!jwt) return { ok: false, status: 401 }
    res = await attempt(jwt)
  }
  return { ok: res.ok, status: res.status }
}

/**
 * Best-effort notification to a user's bound Tokenbar Agent (e.g. Muse).
 * Only sends if the service account is configured AND the user has a verified
 * binding with `notify_enabled = 1`.
 */
export async function sendTokenbarNotificationToUser(
  env: Env,
  userId: string,
  body: string,
  idempotencyKey?: string,
): Promise<boolean> {
  if (!isTokenbarConfigured(env)) return false
  const row = await env.DB.prepare(
    `SELECT tokenbar_address, notify_enabled
       FROM user_tokenbar_bindings
      WHERE user_id = ?`,
  )
    .bind(userId)
    .first<{ tokenbar_address: string; notify_enabled: number }>()
    .catch(() => null)
  if (!row || !row.notify_enabled || !row.tokenbar_address) return false

  try {
    const res = await sendTokenbarMessage(env, {
      to: row.tokenbar_address,
      body,
      kind: 'message',
      idempotencyKey,
    })
    return res.ok
  } catch (err) {
    console.warn('[tokenbar:notify] failed', String(err))
    return false
  }
}

/**
 * Verify Tokenbar HMAC-SHA256 webhook signature (fail-closed if secret missing).
 * Accepts hex or `sha256=<hex>` header formats.
 */
export async function verifyTokenbarWebhookSignature(
  secret: string | undefined,
  rawBody: string,
  signatureHeader: string | undefined | null,
): Promise<boolean> {
  const trimmedSecret = secret?.trim()
  if (!trimmedSecret || !signatureHeader) return false
  const sigHex = signatureHeader.trim().replace(/^sha256=/i, '').toLowerCase()
  if (!/^[0-9a-f]{64}$/.test(sigHex)) return false

  const enc = new TextEncoder()
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(trimmedSecret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  )
  const mac = await crypto.subtle.sign('HMAC', key, enc.encode(rawBody))
  const expected = [...new Uint8Array(mac)].map((b) => b.toString(16).padStart(2, '0')).join('')

  // Constant-time comparison
  if (expected.length !== sigHex.length) return false
  let diff = 0
  for (let i = 0; i < expected.length; i++) {
    diff |= expected.charCodeAt(i) ^ sigHex.charCodeAt(i)
  }
  return diff === 0
}
