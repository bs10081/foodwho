/**
 * AES-GCM encryption-at-rest helper for sensitive user profile data
 * (bank payout accounts & personal contact handles).
 *
 * Key derivation:
 * - Prefers dedicated Worker secret `PROFILE_ENC_KEY`.
 * - Falls back via HKDF-SHA256 with a domain-separated info string from
 *   `SMTP_ENC_KEY` or `BETTER_AUTH_SECRET`, ensuring distinct subkeys even
 *   before a dedicated secret is rotated in.
 * - Stored format: "v1:" + base64(12-byte IV || AES-GCM ciphertext+tag).
 */

const VAULT_PREFIX = 'v1:'
const HKDF_SALT = new TextEncoder().encode('foodwho:user-vault:salt:v1')
const HKDF_INFO = new TextEncoder().encode('foodwho:contact-payment:aes-256-gcm:v1')

let cachedVaultKey: { fingerprint: string; key: CryptoKey } | null = null

async function getVaultKey(env: Env): Promise<CryptoKey | null> {
  const source = env.PROFILE_ENC_KEY || env.SMTP_ENC_KEY || env.BETTER_AUTH_SECRET
  if (!source) return null
  const fingerprint = `${env.PROFILE_ENC_KEY ? 'P' : env.SMTP_ENC_KEY ? 'S' : 'B'}:${source.length}:${source.slice(0, 6)}:${source.slice(-4)}`
  if (cachedVaultKey && cachedVaultKey.fingerprint === fingerprint) {
    return cachedVaultKey.key
  }

  const baseKey = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(source),
    'HKDF',
    false,
    ['deriveKey'],
  )
  const key = await crypto.subtle.deriveKey(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt: HKDF_SALT,
      info: HKDF_INFO,
    },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  )
  cachedVaultKey = { fingerprint, key }
  return key
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = ''
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i])
  }
  return btoa(binary)
}

function base64ToBytes(b64: string): Uint8Array {
  const binary = atob(b64)
  const out = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i)
  }
  return out
}

export async function encryptVaultJson(env: Env, value: unknown): Promise<string> {
  const key = await getVaultKey(env)
  if (!key) throw new Error('vault_key_not_configured')
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const plaintext = new TextEncoder().encode(JSON.stringify(value))
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, plaintext)
  const combined = new Uint8Array(iv.byteLength + ct.byteLength)
  combined.set(iv, 0)
  combined.set(new Uint8Array(ct), iv.byteLength)
  return VAULT_PREFIX + bytesToBase64(combined)
}

export async function decryptVaultJson<T>(env: Env, blob: string): Promise<T | null> {
  const key = await getVaultKey(env)
  if (!key || !blob.startsWith(VAULT_PREFIX)) return null
  try {
    const raw = base64ToBytes(blob.slice(VAULT_PREFIX.length))
    if (raw.byteLength <= 12) return null
    const iv = raw.slice(0, 12)
    const ct = raw.slice(12)
    const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, ct)
    return JSON.parse(new TextDecoder().decode(pt)) as T
  } catch {
    return null
  }
}
