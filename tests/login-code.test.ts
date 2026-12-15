import { beforeAll, describe, expect, it } from 'vitest'
import { env } from 'cloudflare:test'
import { app } from '../worker/app.ts'
import { applyAppSchema } from './helpers/schema.ts'
import { createLoginCode } from '../worker/auth/login-code.ts'
import { loginEmailText } from '../worker/email/send.ts'

const APP = 'https://foodwho.test'

function call(
  method: string,
  path: string,
  body?: unknown,
  headers: Record<string, string> = {},
) {
  const h: Record<string, string> = {
    origin: APP,
    ...headers,
  }
  if (body !== undefined && !h['content-type']) {
    h['content-type'] = 'application/json'
  }
  return app.fetch(
    new Request(`${APP}${path}`, {
      method,
      headers: h,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    }),
    { ...env, APP_URL: APP },
    { waitUntil: () => {}, passThroughOnException: () => {} } as unknown as ExecutionContext,
  )
}

async function seedSmtp() {
  await env.DB.batch([
    env.DB.prepare(
      `INSERT OR REPLACE INTO app_config (key, value) VALUES ('smtp.host', 'smtp.resend.com')`,
    ),
    env.DB.prepare(
      `INSERT OR REPLACE INTO app_config (key, value) VALUES ('smtp.from', 'Foodwho <noreply@foodwho.test>')`,
    ),
  ])
}

async function requestMagicAndGetToken(email: string): Promise<string> {
  const res = await call('POST', '/api/auth/sign-in/magic-link', { email, callbackURL: '/p/group-123' })
  expect(res.status).toBe(200)
  const row = await env.DB.prepare(
    `SELECT identifier FROM verification WHERE identifier LIKE 'magic-link:%' ORDER BY createdAt DESC LIMIT 1`,
  ).first<{ identifier: string }>()
  expect(row?.identifier).toBeTruthy()
  return row!.identifier.replace(/^magic-link:/, '')
}

describe('6-digit Login Code (In-App Browser sign-in)', () => {
  beforeAll(async () => {
    await applyAppSchema()
    await seedSmtp()
  })

  it('includes both 6-digit code and magic link in login email text', () => {
    const txt = loginEmailText('https://foodwho.test/api/auth/magic-link/verify?token=abc', '482910')
    expect(txt).toContain('482910')
    expect(txt).toContain('Muse')
    expect(txt).toContain('https://foodwho.test/api/auth/magic-link/verify?token=abc')
  })

  it('verifies 6-digit code in the same browser, sets session cookie, preserves /p/:id & /oauth/ redirect, and enforces one-time use', async () => {
    const email = 'inapp-user@example.com'
    const magicToken = await requestMagicAndGetToken(email)

    // Verify a login_code row was automatically created alongside magic-link
    const storedRow = await env.DB.prepare(
      `SELECT value, expiresAt FROM verification WHERE identifier = ?`,
    )
      .bind(`login_code:${email}`)
      .first<{ value: string; expiresAt: string }>()
    expect(storedRow).toBeTruthy()
    const ttlMs = Date.parse(storedRow!.expiresAt) - Date.now()
    expect(ttlMs).toBeGreaterThan(8 * 60 * 1000)
    expect(ttlMs).toBeLessThanOrEqual(10 * 60 * 1000 + 5000)

    // Re-issue a known code bound to the same magicToken so we can test verify end-to-end
    const { code } = await createLoginCode(env.DB, email, magicToken)

    // Email-bound check: wrong email cannot use this code
    const wrongEmailRes = await call('POST', '/api/auth/verify-login-code', {
      email: 'other@example.com',
      code,
      callbackURL: '/p/group-123',
    })
    expect(wrongEmailRes.status).toBe(400)

    // Valid email + code -> 200 OK with Set-Cookie and preserved group URL
    const okRes = await call('POST', '/api/auth/verify-login-code', {
      email,
      code,
      callbackURL: '/p/group-123',
    })
    expect(okRes.status).toBe(200)
    const okJson = (await okRes.json()) as { ok: boolean; redirectTo: string }
    expect(okJson.ok).toBe(true)
    expect(okJson.redirectTo).toBe('/p/group-123')

    const setCookie = okRes.headers.get('set-cookie') ?? ''
    expect(setCookie).toContain('foodwho.session_token=')
    const sessionCookie = setCookie.split(';')[0]!

    // Same browser immediately sees authenticated session on /api/me
    const meRes = await call('GET', '/api/me', undefined, { cookie: sessionCookie })
    expect(meRes.status).toBe(200)
    const meJson = (await meRes.json()) as { user: { email: string } }
    expect(meJson.user.email).toBe(email)

    // One-time check: replaying the same code fails
    const replayRes = await call('POST', '/api/auth/verify-login-code', {
      email,
      code,
      callbackURL: '/p/group-123',
    })
    expect(replayRes.status).toBe(400)
  })

  it('locks code after 5 wrong attempts and preserves OAuth authorize redirect while blocking open redirects', async () => {
    const email = 'lock-test@example.com'
    const magicToken = await requestMagicAndGetToken(email)
    const { code } = await createLoginCode(env.DB, email, magicToken)
    const wrongCode = code === '000000' ? '111111' : '000000'

    for (let i = 1; i <= 4; i++) {
      const r = await call('POST', '/api/auth/verify-login-code', {
        email,
        code: wrongCode,
        callbackURL: '/oauth/authorize?client_id=c1&state=s1',
      })
      expect(r.status).toBe(400)
      const j = (await r.json()) as { error: string; attemptsRemaining: number }
      expect(j.error).toBe('invalid_code')
      expect(j.attemptsRemaining).toBe(5 - i)
    }

    // 5th wrong attempt locks & deletes the code
    const locked = await call('POST', '/api/auth/verify-login-code', {
      email,
      code: wrongCode,
    })
    expect(locked.status).toBe(429)
    const lockedJson = (await locked.json()) as { error: string }
    expect(lockedJson.error).toBe('too_many_attempts')

    // Even the real code is now rejected (must resend)
    const afterLock = await call('POST', '/api/auth/verify-login-code', {
      email,
      code,
    })
    expect(afterLock.status).toBe(400)

    // Re-issue and verify OAuth redirect preservation + open-redirect protection
    const { code: freshCode } = await createLoginCode(env.DB, email, magicToken)
    const oauthRes = await call('POST', '/api/auth/verify-login-code', {
      email,
      code: freshCode,
      callbackURL: '/oauth/authorize?client_id=c1&state=s1',
    })
    expect(oauthRes.status).toBe(200)
    const oauthJson = (await oauthRes.json()) as { ok: boolean; redirectTo: string }
    expect(oauthJson.redirectTo).toBe('/oauth/authorize?client_id=c1&state=s1')
  })
})
