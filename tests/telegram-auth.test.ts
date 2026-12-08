import { env } from 'cloudflare:workers'
import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

import worker from '../worker/index.ts'
import { saveSmtpConfig } from '../worker/email/config.ts'
import { computeInitDataHash, verifyTelegramInitData } from '../worker/telegram/auth.ts'
import { applyAppSchema } from './helpers/schema.ts'
import { seedSmtpTestConfig } from './helpers/auth.ts'

const BASE = 'http://foodwho.local'
const TEST_BOT_TOKEN = '123456789:TEST_BOT_TOKEN_FOR_VITEST'
const TEST_WEBHOOK_SECRET = 'test-webhook-secret-999'
const IncomingRequest = Request<unknown, IncomingRequestCfProperties>

function tgEnv(overrides?: Partial<Env>): Env {
  return {
    ...env,
    TELEGRAM_BOT_TOKEN: TEST_BOT_TOKEN,
    TELEGRAM_WEBHOOK_SECRET: TEST_WEBHOOK_SECRET,
    TELEGRAM_BOT_USERNAME: 'foodwho_bot',
    TELEGRAM_WIDGET_MODE: 'card',
    ...overrides,
  }
}

async function buildSignedInitData(
  user: { id: number; first_name: string; last_name?: string; username?: string; language_code?: string },
  opts?: { authDate?: number; botToken?: string; startParam?: string; chatType?: string },
): Promise<string> {
  const authDate = opts?.authDate ?? Math.floor(Date.now() / 1000)
  const params = new URLSearchParams()
  params.set('auth_date', String(authDate))
  params.set('user', JSON.stringify(user))
  if (opts?.startParam) params.set('start_param', opts.startParam)
  if (opts?.chatType) params.set('chat_type', opts.chatType)

  const pairs = [...params.entries()].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
  const checkStr = pairs.map(([k, v]) => `${k}=${v}`).join('\n')
  const hash = await computeInitDataHash(checkStr, opts?.botToken ?? TEST_BOT_TOKEN)
  params.set('hash', hash)
  return params.toString()
}

async function call(
  headers: Record<string, string>,
  method: string,
  path: string,
  body?: unknown,
  customEnv?: Env,
) {
  const request = new IncomingRequest(`${BASE}${path}`, {
    method,
    headers: {
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const ctx = createExecutionContext()
  const response = await worker.fetch(request, customEnv ?? tgEnv(), ctx)
  await waitOnExecutionContext(ctx)
  return response
}

async function loginMagic(email: string): Promise<string> {
  const start = await call({}, 'POST', '/api/auth/sign-in/magic-link', {
    email,
    callbackURL: '/',
    newUserCallbackURL: '/welcome',
  })
  if (start.status !== 200) throw new Error(`magic sign-in failed: ${start.status}`)
  const row = await env.DB.prepare(
    `SELECT identifier FROM verification WHERE identifier LIKE 'magic-link:%' ORDER BY createdAt DESC LIMIT 1`,
  ).first<{ identifier: string }>()
  const token = row!.identifier.slice('magic-link:'.length)
  const verify = await call({}, 'GET', `/api/auth/magic-link/verify?token=${token}`)
  return verify.headers
    .getSetCookie()
    .map((c) => c.split(';')[0])
    .join('; ')
}

beforeAll(async () => {
  await applyAppSchema()
  await seedSmtpTestConfig(env)
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('Telegram initData verification', () => {
  it('verifies valid signature and rejects tampered or expired initData', async () => {
    const valid = await buildSignedInitData({
      id: 10001,
      first_name: 'Alice',
      username: 'alice_tg',
      language_code: 'zh-hant',
    })
    const okRes = await verifyTelegramInitData(valid, TEST_BOT_TOKEN)
    expect(okRes.ok).toBe(true)
    if (okRes.ok) {
      expect(okRes.data.user.id).toBe(10001)
      expect(okRes.data.user.username).toBe('alice_tg')
    }

    // Tamper user name after signing
    const tampered = valid.replace('Alice', 'Malice')
    const badSig = await verifyTelegramInitData(tampered, TEST_BOT_TOKEN)
    expect(badSig).toEqual({ ok: false, reason: 'invalid_signature' })

    // Expired auth_date (2 hours old)
    const expired = await buildSignedInitData(
      { id: 10001, first_name: 'Alice' },
      { authDate: Math.floor(Date.now() / 1000) - 7200 },
    )
    const expRes = await verifyTelegramInitData(expired, TEST_BOT_TOKEN)
    expect(expRes).toEqual({ ok: false, reason: 'expired_auth_date' })
  })
})

describe('Telegram Mini App auth, Bearer fallback, and account linking', () => {
  it('stays anonymous on login mode when unlinked, then creates session + Bearer on signup mode', async () => {
    const initData = await buildSignedInitData({
      id: 551001,
      first_name: 'Wei',
      last_name: 'Chen',
      username: 'weichen',
      language_code: 'zh-TW',
    })

    // Anonymous-first: login mode does NOT create a user
    const check = await call({}, 'POST', '/api/auth/telegram/exchange', {
      initData,
      mode: 'login',
    })
    expect(check.status).toBe(200)
    const checkJson = (await check.json()) as { status: string; telegramUser?: { id: string } }
    expect(checkJson.status).toBe('unlinked')
    expect(checkJson.telegramUser?.id).toBe('551001')

    const noRow = await env.DB.prepare(
      'SELECT 1 FROM telegram_links WHERE telegram_user_id = ?',
    )
      .bind('551001')
      .first()
    expect(noRow).toBeNull()

    // Explicit signup creates user + link + Cookie + Bearer set-auth-token
    const signup = await call({}, 'POST', '/api/auth/telegram/exchange', {
      initData,
      mode: 'signup',
    })
    expect(signup.status).toBe(200)
    const bearerToken = signup.headers.get('set-auth-token')
    expect(bearerToken).toBeTruthy()
    const signupJson = (await signup.json()) as { status: string; user: { id: string; name: string } }
    expect(signupJson.status).toBe('authenticated')
    expect(signupJson.user.name).toBe('Wei Chen')

    // Simulate web.telegram.org iframe (NO Cookie, ONLY Authorization: Bearer)
    const meRes = await call({ authorization: `Bearer ${bearerToken}` }, 'GET', '/api/me')
    expect(meRes.status).toBe(200)
    const meJson = (await meRes.json()) as {
      user: { id: string }
      telegram: { linked: boolean; username: string | null; groupClaimMode: string }
    }
    expect(meJson.user.id).toBe(signupJson.user.id)
    expect(meJson.telegram.linked).toBe(true)
    expect(meJson.telegram.username).toBe('weichen')
    expect(meJson.telegram.groupClaimMode).toBe('confirm')

    // Preferences update (quick claim mode + notifications toggle)
    const patchRes = await call(
      { authorization: `Bearer ${bearerToken}` },
      'PATCH',
      '/api/telegram/prefs',
      { notifyEnabled: false, groupClaimMode: 'quick' },
    )
    expect(patchRes.status).toBe(200)
    const patchJson = (await patchRes.json()) as { notifyEnabled: boolean; groupClaimMode: string }
    expect(patchJson.notifyEnabled).toBe(false)
    expect(patchJson.groupClaimMode).toBe('quick')

    // Synthetic TG-only account cannot unlink itself (lockout protection)
    const unlinkRes = await call(
      { authorization: `Bearer ${bearerToken}` },
      'DELETE',
      '/api/telegram/link',
    )
    expect(unlinkRes.status).toBe(409)
  })

  it('links existing Web account via 6-digit email OTP inside Telegram without duplicate accounts', async () => {
    const email = `existing-bind-${Date.now()}@example.com`
    await saveSmtpConfig(env, {
      host: 'smtp.resend.com',
      port: 465,
      secure: true,
      username: 'resend',
      from: 'Foodwho <no-reply@shareby.cc>',
      password: 're_test_mock_key',
    })
    await loginMagic(email)
    const existingRow = await env.DB.prepare('SELECT id FROM user WHERE email = ?')
      .bind(email)
      .first<{ id: string }>()
    expect(existingRow).toBeTruthy()

    let capturedOtp = ''
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      if (url.includes('api.resend.com/emails')) {
        const payload = JSON.parse(String(init?.body ?? '{}')) as { text?: string }
        const m = payload.text?.match(/(\d{6})/)
        if (m) capturedOtp = m[1]
        return new Response(JSON.stringify({ id: 'resend-mock-id' }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      }
      return new Response(JSON.stringify({ ok: true, result: true }), { status: 200 })
    })

    const initData = await buildSignedInitData({
      id: 552002,
      first_name: 'ExistingUser',
      username: 'existing_tg',
    })

    const reqOtp = await call({}, 'POST', '/api/telegram/link/email-request', {
      initData,
      email,
    })
    expect(reqOtp.status).toBe(200)
    expect(capturedOtp).toMatch(/^\d{6}$/)

    // Wrong OTP rejected
    const wrong = await call({}, 'POST', '/api/auth/telegram/bind-email-confirm', {
      initData,
      email,
      otp: '000000',
    })
    expect(wrong.status).toBe(400)

    // Correct OTP links & logs directly into the existing Web user!
    const ok = await call({}, 'POST', '/api/auth/telegram/bind-email-confirm', {
      initData,
      email,
      otp: capturedOtp,
    })
    expect(ok.status).toBe(200)
    const okJson = (await ok.json()) as { status: string; user: { id: string; email: string } }
    expect(okJson.status).toBe('authenticated')
    expect(okJson.user.id).toBe(existingRow!.id)
    expect(okJson.user.email).toBe(email)

    // OTP cannot be replayed
    const replay = await call({}, 'POST', '/api/auth/telegram/bind-email-confirm', {
      initData,
      email,
      otp: capturedOtp,
    })
    expect(replay.status).toBe(400)
  })

  it('links existing Web account via one-time deep link token + /start link_<token> and enforces quick-share ownership', async () => {
    const email = `deeplink-${Date.now()}@example.com`
    const cookie = await loginMagic(email)
    const otherEmail = `other-${Date.now()}@example.com`
    const otherCookie = await loginMagic(otherEmail)

    const startRes = await call({ cookie }, 'POST', '/api/telegram/link/start')
    expect(startRes.status).toBe(200)
    const startJson = (await startRes.json()) as { deepLink: string }
    const tokenMatch = startJson.deepLink.match(/start=(link_[a-f0-9]+)/)
    expect(tokenMatch).toBeTruthy()

    const tgCalls: { url: string; body: Record<string, unknown> }[] = []
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {}
      tgCalls.push({ url, body })
      if (url.includes('savePreparedInlineMessage')) {
        return new Response(
          JSON.stringify({ ok: true, result: { id: 'prep-msg-123', expiration_date: 9999999999 } }),
          { status: 200 },
        )
      }
      return new Response(JSON.stringify({ ok: true, result: { message_id: 42, chat: { id: 777001 } } }), {
        status: 200,
      })
    })

    // User taps deep link in Telegram -> webhook receives /start link_<token>
    const whRes = await call(
      { 'x-telegram-bot-api-secret-token': TEST_WEBHOOK_SECRET },
      'POST',
      '/api/telegram/webhook',
      {
        update_id: 800001,
        message: {
          message_id: 1,
          from: { id: 777001, first_name: 'DeepUser', username: 'deep_u' },
          chat: { id: 777001, type: 'private' },
          text: `/start ${tokenMatch![1]}`,
        },
      },
    )
    expect(whRes.status).toBe(200)
    expect(tgCalls.some((c) => c.url.includes('sendMessage'))).toBe(true)

    // Create a request post by `otherEmail` and verify `email` CANNOT force quick-claim mode on someone else's post
    const postRes = await call({ cookie: otherCookie }, 'POST', '/api/posts', {
      kind: 'request',
      body: '有人順路買便當嗎？想吃雞腿飯',
      feeOffered: 30,
      scope: 'open',
    })
    expect(postRes.status).toBe(201)
    const { id: otherPostId } = (await postRes.json()) as { id: string }

    const shareThirdParty = await call({ cookie }, 'POST', '/api/telegram/prepared-share', {
      postId: otherPostId,
      claimMode: 'quick',
    })
    expect(shareThirdParty.status).toBe(200)
    const thirdJson = (await shareThirdParty.json()) as { preparedMessageId: string; claimMode: string }
    expect(thirdJson.preparedMessageId).toBe('prep-msg-123')
    // Authorization guard forced third-party share to 'confirm'!
    expect(thirdJson.claimMode).toBe('confirm')

    // Author CAN share their own request post in 'quick' mode
    const ownPostRes = await call({ cookie }, 'POST', '/api/posts', {
      kind: 'request',
      body: '幫我買一杯五十嵐紅茶拿鐵微糖微冰',
      feeOffered: 25,
      scope: 'open',
    })
    expect(ownPostRes.status).toBe(201)
    const { id: ownPostId } = (await ownPostRes.json()) as { id: string }

    const shareOwn = await call({ cookie }, 'POST', '/api/telegram/prepared-share', {
      postId: ownPostId,
      claimMode: 'quick',
    })
    expect(shareOwn.status).toBe(200)
    const ownJson = (await shareOwn.json()) as { claimMode: string }
    expect(ownJson.claimMode).toBe('quick')
  })
})
