/**
 * SMTP settings live in the `app_config` table (admin-editable).
 * The password is stored encrypted: AES-GCM, key from secret SMTP_ENC_KEY.
 * Stored value format: base64( 12-byte IV ‖ ciphertext ).
 */

export type SmtpConfig = {
  host: string
  port: number
  secure: boolean // retained admin field; unused on the Resend HTTPS path (see send.ts)
  username: string
  from: string
  password?: string
}

type Field = 'smtp.host' | 'smtp.port' | 'smtp.secure' | 'smtp.username' | 'smtp.from' | 'smtp.password'

const KEYS: Record<Field, string> = {
  'smtp.host': 'smtp.host',
  'smtp.port': 'smtp.port',
  'smtp.secure': 'smtp.secure',
  'smtp.username': 'smtp.username',
  'smtp.from': 'smtp.from',
  'smtp.password': 'smtp.password',
}

async function getConfigRows(env: Env): Promise<Map<string, string>> {
  const res = await env.DB.prepare(
    `SELECT key, value FROM app_config WHERE key IN ('${KEYS['smtp.host']}','${KEYS['smtp.port']}','${KEYS['smtp.secure']}','${KEYS['smtp.username']}','${KEYS['smtp.from']}','${KEYS['smtp.password']}')`,
  ).all<{ key: string; value: string }>()
  return new Map((res.results ?? []).map((r) => [r.key, r.value]))
}

export async function loadSmtpConfig(env: Env): Promise<SmtpConfig | null> {
  const rows = await getConfigRows(env)
  // 空白／只含空白列的 host 一律視為未設定（L1：登入守門與 admin API 同一來源）。
  const host = rows.get(KEYS['smtp.host'])?.trim()
  if (!host) return null

  const key = await getAesKey(env)
  let password: string | undefined
  const enc = rows.get(KEYS['smtp.password'])
  if (enc && key) {
    try {
      password = await decryptSecret(enc, key)
    } catch {
      password = undefined
    }
  }

  return {
    host,
    port: Number(rows.get(KEYS['smtp.port']) ?? 465),
    secure: rows.get(KEYS['smtp.secure']) !== 'false',
    username: rows.get(KEYS['smtp.username']) ?? '',
    from: rows.get(KEYS['smtp.from']) ?? rows.get(KEYS['smtp.username']) ?? host,
    password,
  }
}

export type SmtpInput = {
  host: string
  port: number
  secure: boolean
  username: string
  from: string
  password?: string // omit to keep existing
}

export async function saveSmtpConfig(env: Env, input: SmtpInput): Promise<void> {
  const stmts: D1PreparedStatement[] = [
    upsert(KEYS['smtp.host'], input.host),
    upsert(KEYS['smtp.port'], String(input.port)),
    upsert(KEYS['smtp.secure'], String(input.secure)),
    upsert(KEYS['smtp.username'], input.username),
    upsert(KEYS['smtp.from'], input.from),
  ]
  if (input.password) {
    const key = await getAesKey(env)
    if (!key) throw new Error('SMTP_ENC_KEY is not configured')
    stmts.push(upsert(KEYS['smtp.password'], await encryptSecret(input.password, key)))
  }
  await env.DB.batch(stmts)

  function upsert(key: string, value: string) {
    return env.DB.prepare(
      'INSERT INTO app_config (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
    ).bind(key, value)
  }
}

export function maskSmtpConfig(cfg: SmtpConfig) {
  return {
    configured: true,
    host: cfg.host,
    port: cfg.port,
    secure: cfg.secure,
    username: cfg.username,
    from: cfg.from,
    hasPassword: Boolean(cfg.password),
  }
}

// ---------- crypto ----------

let encKeyCache: { raw: string; key: CryptoKey } | null = null

async function getAesKey(env: Env): Promise<CryptoKey | null> {
  const raw = env.SMTP_ENC_KEY
  if (!raw) return null
  if (encKeyCache && encKeyCache.raw === raw) return encKeyCache.key
  const key = await crypto.subtle.importKey(
    'raw',
    decodeKeyMaterial(raw),
    { name: 'AES-GCM' },
    false,
    ['encrypt', 'decrypt'],
  )
  encKeyCache = { raw, key }
  return key
}

/**
 * SMTP_ENC_KEY convention: base64 (preferred, 16/24/32 bytes decoded),
 * hex, or a raw passphrase. Base64 wins if it decodes to a valid AES size.
 */
function decodeKeyMaterial(raw: string): Uint8Array {
  try {
    const bytes = Uint8Array.from(atob(raw), (ch) => ch.charCodeAt(0))
    if (bytes.length === 16 || bytes.length === 24 || bytes.length === 32) {
      return bytes
    }
  } catch {
    /* not base64 */
  }
  if (/^[0-9a-fA-F]+$/.test(raw) && [32, 48, 64].includes(raw.length)) {
    const bytes = new Uint8Array(raw.length / 2)
    for (let i = 0; i < bytes.length; i++) {
      bytes[i] = parseInt(raw.slice(i * 2, i * 2 + 2), 16)
    }
    return bytes
  }
  return new TextEncoder().encode(raw)
}

export async function encryptSecret(plaintext: string, key: CryptoKey): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const ct = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv },
    key,
    new TextEncoder().encode(plaintext),
  )
  const bytes = new Uint8Array(iv.byteLength + ct.byteLength)
  bytes.set(iv, 0)
  bytes.set(new Uint8Array(ct), iv.byteLength)
  return btoa(String.fromCharCode(...bytes))
}

export async function decryptSecret(blob: string, key: CryptoKey): Promise<string> {
  const bytes = Uint8Array.from(atob(blob), (ch) => ch.charCodeAt(0))
  const iv = bytes.slice(0, 12)
  const pt = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv },
    key,
    bytes.slice(12),
  )
  return new TextDecoder().decode(pt)
}
