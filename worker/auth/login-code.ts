import { getAuth } from './auth.ts'

export const LOGIN_CODE_TTL_MS = 10 * 60 * 1000 // 10 minutes
export const LOGIN_CODE_MAX_ATTEMPTS = 5
const LOGIN_CODE_VERIFY_IP_LIMIT_PER_HOUR = 20

const IDENTIFIER_PREFIX = 'login_code:'

async function sha256Hex(input: string): Promise<string> {
  const bytes = new TextEncoder().encode(input)
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

function timingSafeEqualStr(a: string, b: string): boolean {
  if (a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i)
  }
  return diff === 0
}

function generateSixDigitCode(): string {
  const buf = new Uint32Array(1)
  crypto.getRandomValues(buf)
  return String((buf[0] ?? 0) % 1_000_000).padStart(6, '0')
}

export function normalizeLoginEmail(email: string): string {
  return email.trim().toLowerCase()
}

export function isSafeRelativeRedirect(raw: unknown): string {
  if (typeof raw !== 'string') return '/'
  const s = raw.trim()
  if (!s || !s.startsWith('/') || s.startsWith('//')) return '/'
  return s
}

type StoredLoginCode = {
  codeHash: string
  magicToken: string
  attempts: number
}

/**
 * Generates a one-time 6-digit login code bound to `email` and `magicToken`,
 * stored in the existing D1 `verification` table (10-minute TTL, hashed).
 */
export async function createLoginCode(
  db: D1Database,
  email: string,
  magicToken: string,
): Promise<{ code: string }> {
  const normalized = normalizeLoginEmail(email)
  const code = generateSixDigitCode()
  const codeHash = await sha256Hex(`${normalized}:${code}`)
  const identifier = `${IDENTIFIER_PREFIX}${normalized}`
  const now = Date.now()
  const nowIso = new Date(now).toISOString()
  const expiresIso = new Date(now + LOGIN_CODE_TTL_MS).toISOString()
  const payload: StoredLoginCode = { codeHash, magicToken, attempts: 0 }

  await db.batch([
    db.prepare('DELETE FROM verification WHERE identifier = ?').bind(identifier),
    db
      .prepare(
        `INSERT INTO verification (id, identifier, value, expiresAt, createdAt, updatedAt)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .bind(crypto.randomUUID(), identifier, JSON.stringify(payload), expiresIso, nowIso, nowIso),
  ])

  return { code }
}

async function isVerifyIpRateLimited(db: D1Database, ip: string): Promise<boolean> {
  const hour = Math.floor(Date.now() / 3_600_000)
  const ipHash = (await sha256Hex(ip || 'unknown')).slice(0, 24)
  const key = `login_code_ip:${ipHash}:${hour}`
  const row = await db
    .prepare(
      `INSERT INTO rate_limit_bucket (id, count, updated_at) VALUES (?, 1, ?)
       ON CONFLICT (id) DO UPDATE SET count = count + 1, updated_at = excluded.updated_at
       RETURNING count`,
    )
    .bind(key, Date.now())
    .first<{ count: number }>()
    .catch(() => ({ count: 1 }))
  return Number(row?.count ?? 1) > LOGIN_CODE_VERIFY_IP_LIMIT_PER_HOUR
}

export async function handleVerifyLoginCode(env: Env, request: Request): Promise<Response> {
  const ip = request.headers.get('cf-connecting-ip') ?? 'unknown'
  if (await isVerifyIpRateLimited(env.DB, ip)) {
    return Response.json(
      { error: 'rate_limited', message: '嘗試次數過多，請稍後再試。' },
      { status: 429 },
    )
  }

  const body = (await request.json().catch(() => null)) as {
    email?: unknown
    code?: unknown
    callbackURL?: unknown
  } | null
  const email = typeof body?.email === 'string' ? normalizeLoginEmail(body.email) : ''
  const code = typeof body?.code === 'string' ? body.code.replace(/\s+/g, '') : ''
  const redirectTo = isSafeRelativeRedirect(body?.callbackURL)

  if (!email || !email.includes('@') || !/^\d{6}$/.test(code)) {
    return Response.json({ error: 'invalid_code_format' }, { status: 400 })
  }

  const identifier = `${IDENTIFIER_PREFIX}${email}`
  const row = await env.DB.prepare(
    'SELECT id, value, expiresAt FROM verification WHERE identifier = ? ORDER BY createdAt DESC LIMIT 1',
  )
    .bind(identifier)
    .first<{ id: string; value: string; expiresAt: string }>()

  if (!row) {
    return Response.json({ error: 'invalid_or_expired_code' }, { status: 400 })
  }

  const now = Date.now()
  if (Date.parse(row.expiresAt) <= now) {
    await env.DB.prepare('DELETE FROM verification WHERE id = ?').bind(row.id).run()
    return Response.json({ error: 'code_expired' }, { status: 400 })
  }

  let stored: StoredLoginCode
  try {
    stored = JSON.parse(row.value) as StoredLoginCode
  } catch {
    await env.DB.prepare('DELETE FROM verification WHERE id = ?').bind(row.id).run()
    return Response.json({ error: 'invalid_or_expired_code' }, { status: 400 })
  }

  if (stored.attempts >= LOGIN_CODE_MAX_ATTEMPTS) {
    await env.DB.prepare('DELETE FROM verification WHERE id = ?').bind(row.id).run()
    return Response.json({ error: 'too_many_attempts', attemptsRemaining: 0 }, { status: 429 })
  }

  const expectedHash = await sha256Hex(`${email}:${code}`)
  if (!timingSafeEqualStr(expectedHash, stored.codeHash)) {
    const nextAttempts = stored.attempts + 1
    if (nextAttempts >= LOGIN_CODE_MAX_ATTEMPTS) {
      await env.DB.prepare('DELETE FROM verification WHERE id = ?').bind(row.id).run()
      return Response.json({ error: 'too_many_attempts', attemptsRemaining: 0 }, { status: 429 })
    }
    const updated: StoredLoginCode = { ...stored, attempts: nextAttempts }
    await env.DB.prepare('UPDATE verification SET value = ?, updatedAt = ? WHERE id = ?')
      .bind(JSON.stringify(updated), new Date(now).toISOString(), row.id)
      .run()
    return Response.json(
      { error: 'invalid_code', attemptsRemaining: LOGIN_CODE_MAX_ATTEMPTS - nextAttempts },
      { status: 400 },
    )
  }

  // Atomically consume the 6-digit code so it cannot be replayed concurrently
  const consumed = await env.DB.prepare('DELETE FROM verification WHERE id = ?').bind(row.id).run()
  if ((consumed.meta?.changes ?? 0) === 0) {
    return Response.json({ error: 'invalid_or_expired_code' }, { status: 400 })
  }

  // Delegate session creation + cookie signing + new-user hooks to Better Auth
  const origin = env.APP_URL?.trim().replace(/\/+$/, '') || new URL(request.url).origin
  const verifyUrl = `${origin}/api/auth/magic-link/verify?token=${encodeURIComponent(stored.magicToken)}&callbackURL=${encodeURIComponent(redirectTo)}`
  const authRes = await getAuth(env).handler(
    new Request(verifyUrl, {
      method: 'GET',
      headers: {
        origin,
        cookie: request.headers.get('cookie') ?? '',
        'user-agent': request.headers.get('user-agent') ?? '',
      },
    }),
  )

  const setCookies =
    typeof authRes.headers.getSetCookie === 'function'
      ? authRes.headers.getSetCookie()
      : authRes.headers.get('set-cookie')
        ? [authRes.headers.get('set-cookie')!]
        : []

  if (setCookies.length === 0) {
    return Response.json({ error: 'code_expired' }, { status: 400 })
  }

  const outHeaders = new Headers({ 'Content-Type': 'application/json' })
  for (const sc of setCookies) {
    outHeaders.append('Set-Cookie', sc)
  }
  return new Response(JSON.stringify({ ok: true, redirectTo }), {
    status: 200,
    headers: outHeaders,
  })
}
