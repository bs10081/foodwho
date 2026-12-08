/**
 * Telegram Mini App `initData` HMAC-SHA256 verification & deep-link helpers.
 * Pure Web Crypto (works natively on Cloudflare Workers with zero deps).
 *
 * Official algorithm (https://core.telegram.org/bots/webapps#validating-data-received-via-the-mini-app):
 *   secret_key = HMAC-SHA256(key = "WebAppData", data = bot_token)
 *   hash       = hex(HMAC-SHA256(key = secret_key, data = data_check_string))
 */

export type TelegramWebAppUser = {
  id: number
  is_bot?: boolean
  first_name: string
  last_name?: string
  username?: string
  language_code?: string
  photo_url?: string
}

export type VerifiedTelegramInitData = {
  user: TelegramWebAppUser
  authDate: number
  queryId?: string
  startParam?: string
  chatType?: string
  chatInstance?: string
}

export type InitDataVerifyResult =
  | { ok: true; data: VerifiedTelegramInitData }
  | {
      ok: false
      reason:
        | 'not_configured'
        | 'empty_init_data'
        | 'missing_hash'
        | 'invalid_signature'
        | 'expired_auth_date'
        | 'missing_user'
    }

const DEFAULT_MAX_AGE_SEC = 3600 // 1 hour replay window (supports anonymous browsing before sign-in)
const MAX_FUTURE_SKEW_SEC = 120
const ENC = new TextEncoder()

export function constantTimeEquals(a: string, b: string): boolean {
  if (a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i)
  }
  return diff === 0
}

async function hmacSha256(keyData: Uint8Array, msg: Uint8Array): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey(
    'raw',
    keyData as BufferSource,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  )
  const sig = await crypto.subtle.sign('HMAC', key, msg as BufferSource)
  return new Uint8Array(sig)
}

function bytesToHex(bytes: Uint8Array): string {
  let out = ''
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i].toString(16).padStart(2, '0')
  }
  return out
}

export async function computeInitDataHash(
  dataCheckString: string,
  botToken: string,
): Promise<string> {
  const secretKey = await hmacSha256(ENC.encode('WebAppData'), ENC.encode(botToken))
  const sig = await hmacSha256(secretKey, ENC.encode(dataCheckString))
  return bytesToHex(sig)
}

export async function verifyTelegramInitData(
  rawInitData: string,
  botToken: string | undefined,
  opts?: { maxAgeSec?: number; nowSec?: number },
): Promise<InitDataVerifyResult> {
  if (!botToken || botToken.trim().length === 0) {
    return { ok: false, reason: 'not_configured' }
  }
  const trimmed = rawInitData.trim()
  if (!trimmed) return { ok: false, reason: 'empty_init_data' }

  const params = new URLSearchParams(trimmed)
  const providedHash = params.get('hash')
  if (!providedHash) return { ok: false, reason: 'missing_hash' }

  const pairs: [string, string][] = []
  for (const [k, v] of params.entries()) {
    if (k === 'hash') continue
    pairs.push([k, v])
  }
  pairs.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
  const dataCheckString = pairs.map(([k, v]) => `${k}=${v}`).join('\n')

  const expectedHash = await computeInitDataHash(dataCheckString, botToken)
  if (!constantTimeEquals(expectedHash, providedHash.toLowerCase())) {
    return { ok: false, reason: 'invalid_signature' }
  }

  const authDate = Number(params.get('auth_date') ?? '0')
  const nowSec = opts?.nowSec ?? Math.floor(Date.now() / 1000)
  const maxAgeSec = opts?.maxAgeSec ?? DEFAULT_MAX_AGE_SEC
  if (
    !Number.isFinite(authDate) ||
    authDate <= 0 ||
    nowSec - authDate > maxAgeSec ||
    authDate - nowSec > MAX_FUTURE_SKEW_SEC
  ) {
    return { ok: false, reason: 'expired_auth_date' }
  }

  const userRaw = params.get('user')
  if (!userRaw) return { ok: false, reason: 'missing_user' }
  let user: TelegramWebAppUser
  try {
    const parsed = JSON.parse(userRaw) as Partial<TelegramWebAppUser>
    if (typeof parsed?.id !== 'number' || !Number.isFinite(parsed.id) || !parsed.first_name) {
      return { ok: false, reason: 'missing_user' }
    }
    user = {
      id: parsed.id,
      is_bot: parsed.is_bot,
      first_name: String(parsed.first_name),
      last_name: parsed.last_name ? String(parsed.last_name) : undefined,
      username: parsed.username ? String(parsed.username) : undefined,
      language_code: parsed.language_code ? String(parsed.language_code) : undefined,
      photo_url: parsed.photo_url ? String(parsed.photo_url) : undefined,
    }
  } catch {
    return { ok: false, reason: 'missing_user' }
  }

  return {
    ok: true,
    data: {
      user,
      authDate,
      queryId: params.get('query_id') ?? undefined,
      startParam: params.get('start_param') ?? undefined,
      chatType: params.get('chat_type') ?? undefined,
      chatInstance: params.get('chat_instance') ?? undefined,
    },
  }
}

export function telegramDisplayName(user: TelegramWebAppUser): string {
  const full = [user.first_name, user.last_name].filter(Boolean).join(' ').trim()
  if (full) return full.slice(0, 40)
  if (user.username) return `@${user.username}`.slice(0, 40)
  return `TG User ${String(user.id).slice(-4)}`
}

export function mapTelegramLang(languageCode?: string): 'zh-TW' | 'en' {
  if (!languageCode) return 'zh-TW'
  const lower = languageCode.toLowerCase()
  if (lower.startsWith('zh')) return 'zh-TW'
  return 'en'
}

export function telegramDirectLink(env: Env, startParam?: string): string {
  const bot = (env.TELEGRAM_BOT_USERNAME || 'foodwho_bot').replace(/^@/, '')
  const shortName = env.TELEGRAM_APP_SHORT_NAME?.trim()
  const base = shortName ? `https://t.me/${bot}/${shortName}` : `https://t.me/${bot}`
  if (!startParam) return base
  const safe = startParam.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 512)
  return `${base}?startapp=${safe}`
}

export function telegramStartLink(env: Env, startPayload: string): string {
  const bot = (env.TELEGRAM_BOT_USERNAME || 'foodwho_bot').replace(/^@/, '')
  const safe = startPayload.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 64)
  return `https://t.me/${bot}?start=${safe}`
}

export function telegramWebAppUrl(env: Env, path: string): string {
  const origin = (env.APP_URL || 'https://foodwho.shareby.cc').replace(/\/+$/, '')
  const normalized = path.startsWith('/') ? path : `/${path}`
  return `${origin}${normalized}`
}
