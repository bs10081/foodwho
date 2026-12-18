/**
 * Foodwho → Tokenbar verifiable message trace (`fw-trace:v1`).
 *
 * Format:
 *   [fw-trace:v1:grp=<post_id_or_none>:src=<source>:ts=<unix_sec>:sig=<16_hex>]
 *
 * Privacy invariant:
 *   Carries ONLY post_id (or "none"), source category, unix timestamp, and HMAC signature.
 *   Never carries order items, prices, phone numbers, or personal data.
 */

export const FW_TRACE_SOURCES = [
  'mcp_contacts',
  'system_notice',
  'bind',
  'private_request',
  'onboarding',
  'group_chat',
] as const

export type FwTraceSource = (typeof FW_TRACE_SOURCES)[number]

const FW_TRACE_SOURCE_SET = new Set<string>(FW_TRACE_SOURCES)
const TRACE_MAX_AGE_SECONDS = 7 * 24 * 60 * 60 // 7 days
const TRACE_RE =
  /\[fw-trace:v1:grp=([a-zA-Z0-9_-]{1,64}):src=([a-z_]{1,32}):ts=(\d{9,12}):sig=([0-9a-f]{16})\]/

function traceSecret(env: Env): string {
  return `fw-trace-v1:${env.BETTER_AUTH_SECRET || env.TOKENBAR_WEBHOOK_SECRET || 'dev-fallback'}`
}

async function computeTraceSig(env: Env, grp: string, src: string, ts: number): Promise<string> {
  const enc = new TextEncoder()
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(traceSecret(env)),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  )
  const payload = `fw-trace:v1:${grp}:${src}:${ts}`
  const mac = await crypto.subtle.sign('HMAC', key, enc.encode(payload))
  return [...new Uint8Array(mac)]
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')
    .slice(0, 16)
}

function timingSafeEqualStr(a: string, b: string): boolean {
  if (a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i)
  }
  return diff === 0
}

export async function signFwTrace(
  env: Env,
  opts: { grp?: string | null; src: FwTraceSource; ts?: number },
): Promise<string> {
  const grp = opts.grp && /^[a-zA-Z0-9_-]{1,64}$/.test(opts.grp.trim()) ? opts.grp.trim() : 'none'
  const ts = opts.ts ?? Math.floor(Date.now() / 1000)
  const sig = await computeTraceSig(env, grp, opts.src, ts)
  return `[fw-trace:v1:grp=${grp}:src=${opts.src}:ts=${ts}:sig=${sig}]`
}

export type VerifyFwTraceResult =
  | {
      valid: true
      version: 'v1'
      grp: string | null
      src: FwTraceSource
      ts: number
      issued_at: string
      display_label: string
    }
  | {
      valid: false
      reason: 'invalid_format' | 'unknown_source' | 'invalid_signature' | 'expired'
    }

export async function verifyFwTrace(
  env: Env,
  input: string,
  nowMs = Date.now(),
): Promise<VerifyFwTraceResult> {
  const match = input.match(TRACE_RE)
  if (!match) return { valid: false, reason: 'invalid_format' }
  const [, rawGrp, rawSrc, rawTs, rawSig] = match
  if (!rawGrp || !rawSrc || !rawTs || !rawSig) return { valid: false, reason: 'invalid_format' }
  if (!FW_TRACE_SOURCE_SET.has(rawSrc)) return { valid: false, reason: 'unknown_source' }

  const ts = Number(rawTs)
  if (!Number.isFinite(ts) || ts <= 0) return { valid: false, reason: 'invalid_format' }

  const expected = await computeTraceSig(env, rawGrp, rawSrc, ts)
  if (!timingSafeEqualStr(expected, rawSig.toLowerCase())) {
    return { valid: false, reason: 'invalid_signature' }
  }

  const nowSec = Math.floor(nowMs / 1000)
  if (nowSec - ts > TRACE_MAX_AGE_SECONDS || ts - nowSec > 300) {
    return { valid: false, reason: 'expired' }
  }

  const grp = rawGrp === 'none' ? null : rawGrp
  const shortGrp = grp ? grp.slice(0, 8) : null
  const displayLabel = shortGrp
    ? `經 Foodwho 系統（團 ${shortGrp} · ${rawSrc}）`
    : `經 Foodwho 系統（${rawSrc}）`

  return {
    valid: true,
    version: 'v1',
    grp,
    src: rawSrc as FwTraceSource,
    ts,
    issued_at: new Date(ts * 1000).toISOString(),
    display_label: displayLabel,
  }
}
