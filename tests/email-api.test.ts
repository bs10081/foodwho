import { env } from 'cloudflare:workers'
import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test'
import { beforeAll, describe, expect, it, vi } from 'vitest'

import worker from '../worker/index.ts'
import {
  EmailNotConfiguredError,
  EmailPermanentError,
  EmailTransientError,
  EmailTransportUnsupportedError,
  magicLinkIdempotencyKey,
  sendLoginEmail,
  sendMail,
} from '../worker/email/send.ts'
import { processNotification } from '../worker/notify/service.ts'
import { drainOutbox } from '../worker/notify/outbox.ts'
import { applyAppSchema } from './helpers/schema.ts'
import { clearSmtpConfig, seedSmtpTestConfig } from './helpers/auth.ts'

/**
 * A′ (production activation 2026-10-27): the email transport is the Resend
 * HTTPS API via native fetch (SMTP over workerd sockets was proven
 * non-viable live). These tests run fully mocked: NO real email is ever
 * sent. Coverage: request shape (Authorization / Idempotency-Key / body /
 * User-Agent), status classification (429/5xx/timeout transient;
 * 401/403/422/409-invalid permanent), unsupported host explicit failure,
 * 2xx-without-id is NOT accepted, log masking, and the consumer's permanent
 * path (ack + outbox dead, never delivered, never re-sent).
 */

// token-bearing sample: must never leak into logs or error messages.
const MAGIC_URL =
  'https://foodwho.example/api/auth/magic-link/verify?token=SUPERSecrettoken123&callbackURL=%2F'
const TOKEN = new URL(MAGIC_URL).searchParams.get('token') ?? ''

// The provider response body can contain addresses/sensitive text: tests
// assert its marker ("BODYSECRET...") never leaks into thrown messages.
const BODY_SECRET = 'BODYSECRET-sensitive-response-content'

let resendCfgRows: Array<[string, string]> = []

async function importAesKey(raw: string): Promise<CryptoKey> {
  // Mirrors worker/email/config.ts decodeKeyMaterial for the base64 case
  // (which is what .dev.vars uses in this repo).
  const bytes = Uint8Array.from(atob(raw), (ch) => ch.charCodeAt(0))
  return crypto.subtle.importKey('raw', bytes, { name: 'AES-GCM', length: 256 }, false, [
    'encrypt',
    'decrypt',
  ])
}

async function seedResendTestConfig(fakeKey: string): Promise<void> {
  const { encryptSecret } = await import('../worker/email/config.ts')
  const enc = await encryptSecret(fakeKey, await importAesKey(env.SMTP_ENC_KEY as string))
  resendCfgRows = [
    ['smtp.host', 'smtp.resend.com'],
    ['smtp.port', '465'],
    ['smtp.secure', 'true'],
    ['smtp.username', 'resend'],
    ['smtp.from', 'Foodwho <foodwho@test.invalid>'],
    ['smtp.password', enc],
  ]
  await clearSmtpConfig(env)
  await env.DB.batch(
    resendCfgRows.map(([key, value]) =>
      env.DB.prepare(
        'INSERT INTO app_config (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
      ).bind(key, value),
    ),
  )
}

type StubbedCall = { url: string; headers: Record<string, string>; body: Record<string, string> }
function stubFetch(responses: Array<{ status: number; json?: unknown }>): StubbedCall[] {
  const calls: StubbedCall[] = []
  let i = 0
  vi.stubGlobal(
    'fetch',
    async (input: unknown, init?: RequestInit) => {
      calls.push({
        url: String(input),
        headers: Object.fromEntries(
          Object.entries(init?.headers as Record<string, string>).map(([k, v]) => [k, String(v)]),
        ),
        body: JSON.parse(String(init?.body)) as Record<string, string>,
      })
      const r = responses[Math.min(i, responses.length - 1)]
      i++
      return new Response(r.json === undefined ? '' : JSON.stringify({ ...r.json, note: BODY_SECRET }), {
        status: r.status,
        headers: { 'content-type': 'application/json' },
      })
    },
  )
  return calls
}

function mockBatch(body: unknown) {
  let acked = 0
  const retryCalls: unknown[] = []
  const batch = {
    messages: [
      {
        id: 'm-api',
        timestamp: new Date(),
        attempts: 1,
        body,
        ack: () => {
          acked += 1
        },
        retry: (opts?: unknown) => {
          retryCalls.push(opts)
        },
      },
    ],
    ackAll: () => {},
    retryAll: () => {},
  } as unknown as MessageBatch<unknown>
  return { batch, ackCount: () => acked, retryCalls: () => retryCalls }
}

let authorId = ''

beforeAll(async () => {
  await applyAppSchema()
  await env.DB.prepare('DELETE FROM app_config').run()
  await env.DB
    .prepare('INSERT OR IGNORE INTO labs (id, name, created_at) VALUES (?, ?, ?)')
    .bind('lab-104', 'Lab 104', Date.now())
    .run()
  // create the author user through the real better-auth flow (same as
  // tests/outbox.test.ts), with the provider call mocked end-to-end.
  await seedResendTestConfig('re_TESTfakeKey_NOTreal')
  stubFetch([{ status: 200, json: { id: 'req_login_fixture' } }])
  try {
    await apiCall('POST', '/api/auth/sign-in/magic-link', {
      email: 'author@t.invalid',
      callbackURL: '/',
      newUserCallbackURL: '/welcome',
    })
    const row = await env.DB.prepare(
      `SELECT identifier FROM verification WHERE identifier LIKE 'magic-link:%' ORDER BY createdAt DESC LIMIT 1`,
    ).first<{ identifier: string }>()
    const token = row!.identifier.slice('magic-link:'.length)
    await apiCall('GET', `/api/auth/magic-link/verify?token=${token}`)
  } finally {
    vi.unstubAllGlobals()
  }
  const u = await env.DB
    .prepare("SELECT id FROM user WHERE email='author@t.invalid'")
    .first<{ id: string }>()
  authorId = u!.id
})

async function apiCall(method: string, path: string, body?: unknown) {
  const request = new Request(`http://foodwho.local${path}`, {
    method,
    headers: body !== undefined ? { 'content-type': 'application/json' } : undefined,
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const ctx = createExecutionContext()
  const res = await worker.fetch(request, env, ctx)
  await waitOnExecutionContext(ctx)
  return res
}

describe('A′ transport: request shape against api.resend.com (mocked)', () => {
  it('200 with id: correct Authorization, Idempotency-Key, body, User-Agent; accepted log has no token', async () => {
    await seedResendTestConfig('re_TESTfakeKey_NOTreal')
    const calls = stubFetch([{ status: 200, json: { id: 'req_mock_1' } }])
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    try {
      await sendLoginEmail(env, 'a@b.example', MAGIC_URL)
    } finally {
      vi.unstubAllGlobals()
    }
    const printed = log.mock.calls.map((a) => a.map(String).join(' ')).join('\n')
    log.mockRestore()

    expect(calls).length(1)
    expect(calls[0].url).toBe('https://api.resend.com/emails')
    expect(calls[0].headers['Authorization']).toBe('Bearer re_TESTfakeKey_NOTreal')
    // stable idempotency key derived from the verify token
    expect(calls[0].headers['Idempotency-Key']).toBe(`magic-link/${TOKEN}`)
    expect(calls[0].headers['User-Agent']).toContain('foodwho')
    expect(calls[0].body.from).toBe('Foodwho <foodwho@test.invalid>')
    expect(calls[0].body.to).toBe('a@b.example')
    expect(calls[0].body.subject).toContain('Foodwho')
    expect(calls[0].body.text).toContain(MAGIC_URL) // body legitimately carries the link (provider needs it)

    // accepted log: mentions the provider id, never the sign-in token
    expect(printed).toContain('[email:provider-accepted]')
    expect(printed).toContain('req_mock_1')
    expect(printed.includes(TOKEN)).toBe(false)
  })

  it('same logical email across retries reuses the SAME Idempotency-Key (dedupe window)', async () => {
    await seedResendTestConfig('re_TESTfakeKey_NOTreal')
    const calls = stubFetch([{ status: 200, json: { id: 'req_mock_2' } }])
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    try {
      await sendLoginEmail(env, 'a@b.example', MAGIC_URL)
      await sendLoginEmail(env, 'a@b.example', MAGIC_URL) // simulated redelivery
    } finally {
      vi.unstubAllGlobals()
      log.mockRestore()
    }
    expect(calls).length(2)
    expect(calls[0].headers['Idempotency-Key'] === calls[1].headers['Idempotency-Key']).toBe(true)
  })

  it('magicLinkIdempotencyKey: stable for token URLs, undefined without a token', () => {
    expect(magicLinkIdempotencyKey(MAGIC_URL)).toBe(`magic-link/${TOKEN}`)
    expect(magicLinkIdempotencyKey('https://x.example/no-token')).toBeUndefined()
  })
})

describe('A′ transport: failure classification (mocked, no real mail)', () => {
  it('429 and 5xx are transient (retryable) with safe reasons; body never leaks', async () => {
    await seedResendTestConfig('re_TESTfakeKey_NOTreal')
    for (const status of [429, 500, 503]) {
      stubFetch([{ status, json: { name: 'some_rate_or_server_error' } }])
      const err = await sendMail(env, { to: 'a@b.example', subject: 's', text: 't' }).then(
        () => null,
        (e: unknown) => e as Error,
      )
      vi.unstubAllGlobals()
      expect(err).toBeInstanceOf(EmailTransientError)
      expect(err!.message).toContain(`http_${status}`)
      expect(err!.message.includes(BODY_SECRET)).toBe(false)
    }
  })

  it('network failure/timeout is transient and never echoes the email body', async () => {
    await seedResendTestConfig('re_TESTfakeKey_NOTreal')
    vi.stubGlobal('fetch', () => Promise.reject(new Error('socket hang up')))
    const err = await sendMail(env, {
      to: 'a@b.example',
      subject: 's',
      text: MAGIC_URL,
    }).then(
      () => null,
      (e: unknown) => e as Error,
    )
    vi.unstubAllGlobals()
    expect(err).toBeInstanceOf(EmailTransientError)
    expect(err!.message).toContain('network_or_timeout')
    expect(err!.message.includes(TOKEN)).toBe(false)
  })

  it('401/403/422 are permanent: EmailPermanentError, safe reason, body never leaks', async () => {
    await seedResendTestConfig('re_TESTfakeKey_NOTreal')
    for (const [status, name] of [
      [401, 'invalid_api_key'],
      [403, 'domain_not_verified'],
      [422, 'validation_error'],
    ] as const) {
      stubFetch([{ status, json: { name } }])
      const err = await sendMail(env, { to: 'a@b.example', subject: 's', text: MAGIC_URL }).then(
        () => null,
        (e: unknown) => e as Error,
      )
      vi.unstubAllGlobals()
      expect(err).toBeInstanceOf(EmailPermanentError)
      expect(err!.message).toContain(`http_${status}/${name}`)
      expect(err!.message.includes(BODY_SECRET)).toBe(false)
      expect(err!.message.includes(TOKEN)).toBe(false)
    }
  })

  it('409 concurrent_idempotent_requests is transient; 409 invalid_idempotent_request is permanent', async () => {
    await seedResendTestConfig('re_TESTfakeKey_NOTreal')
    stubFetch([{ status: 409, json: { name: 'concurrent_idempotent_requests' } }])
    const transient = await sendMail(env, { to: 'a@b.example', subject: 's', text: 't' }).then(
      () => null,
      (e: unknown) => e as Error,
    )
    vi.unstubAllGlobals()
    expect(transient).toBeInstanceOf(EmailTransientError)

    stubFetch([{ status: 409, json: { name: 'invalid_idempotent_request' } }])
    const perm = await sendMail(env, { to: 'a@b.example', subject: 's', text: 't' }).then(
      () => null,
      (e: unknown) => e as Error,
    )
    vi.unstubAllGlobals()
    expect(perm).toBeInstanceOf(EmailPermanentError)
  })

  it('2xx WITHOUT id is not accepted: transient provider_accepted_without_id', async () => {
    await seedResendTestConfig('re_TESTfakeKey_NOTreal')
    stubFetch([{ status: 200 }])
    const err = await sendMail(env, { to: 'a@b.example', subject: 's', text: 't' }).then(
      () => null,
      (e: unknown) => e as Error,
    )
    vi.unstubAllGlobals()
    expect(err).toBeInstanceOf(EmailTransientError)
    expect(err!.message).toContain('provider_accepted_without_id')
  })

  it('configured host other than smtp.resend.com fails EXPLICITLY (no silent success, no fetch)', async () => {
    await seedSmtpTestConfig(env) // host smtp.test.invalid
    const calls = stubFetch([{ status: 200, json: { id: 'never' } }])
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const err = await sendMail(env, { to: 'a@b.example', subject: 's', text: 't' }).then(
      () => null,
      (e: unknown) => e as Error,
    )
    const logged = errSpy.mock.calls.map((a) => a.map(String).join(' ')).join('\n')
    errSpy.mockRestore()
    vi.unstubAllGlobals()
    expect(err).toBeInstanceOf(EmailTransportUnsupportedError)
    expect(err!.message).toContain('smtp_transport_unsupported_on_workers')
    expect(calls).length(0) // never dials the provider for a host we cannot serve
    expect(logged).toContain('[email:transport-unsupported]')
  })

  it('configured but missing/undecryptable key: EmailPermanentError, NOT treated as success or skipped', async () => {
    await seedResendTestConfig('re_TESTfakeKey_NOTreal')
    await env.DB
      .prepare("UPDATE app_config SET value='not-valid-base64-ciphertext!!' WHERE key='smtp.password'")
      .run()
    stubFetch([{ status: 200, json: { id: 'never' } }])
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const err = await sendMail(env, { to: 'a@b.example', subject: 's', text: 't' }).then(
      () => null,
      (e: unknown) => e as Error,
    )
    errSpy.mockRestore()
    vi.unstubAllGlobals()
    expect(err).toBeInstanceOf(EmailPermanentError)
    expect(err!.message).toContain('api_key_missing_or_undecryptable')
  })

  it('not-configured keeps its own class (EmailNotConfiguredError), unchanged semantics', async () => {
    await clearSmtpConfig(env)
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    await expect(
      sendMail(env, { to: 'a@b.example', subject: 's', text: 't' }),
    ).rejects.toBeInstanceOf(EmailNotConfiguredError)
    warn.mockRestore()
  })
})

describe('A′ consumer + service: permanent failures stop safely (mocked)', () => {
  it('magic_link job with permanent provider error: classified log + ack, no retry, token never logged', async () => {
    await seedResendTestConfig('re_TESTfakeKey_NOTreal')
    stubFetch([{ status: 403, json: { name: 'domain_not_verified' } }])
    const m = mockBatch({ type: 'magic_link', to: 'a@b.example', url: MAGIC_URL })
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      await worker.queue(m.batch, env)
    } finally {
      const logged = errSpy.mock.calls.map((a) => a.map(String).join(' ')).join('\n')
      errSpy.mockRestore()
      vi.unstubAllGlobals()
      expect(m.ackCount()).toBe(1) // stop: retrying cannot fix a config error
      expect(m.retryCalls()).length(0)
      expect(logged).toContain('[queue:email-permanent]')
      expect(logged).toContain('domain_not_verified')
      expect(logged.includes(TOKEN)).toBe(false)
    }
  })

  it('notification job with permanent error: outbox row -> dead with safe reason, never delivered, never re-sent by drain', async () => {
    await seedResendTestConfig('re_TESTfakeKey_NOTreal')
    // a post + outbox row to act on
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO posts (id, lab_id, author_id, kind, status, body, lang, cutoff_at, created_at)
         VALUES ('p-api-perm', 'lab-104', ?, 'request', 'expired', 'x', 'zh-TW', ?, ?)`,
      ).bind(authorId, Date.now() - 1000, Date.now() - 2000),
      env.DB.prepare(
        `INSERT INTO notify_outbox (id, kind, post_id, payload, created_at)
         VALUES ('ob-api-perm', 'request_unclaimed', 'p-api-perm', ?, ?)`,
      ).bind(
        JSON.stringify({
          type: 'notification',
          kind: 'request_unclaimed',
          postId: 'p-api-perm',
          outboxId: 'ob-api-perm',
        }),
        Date.now(),
      ),
    ])
    stubFetch([{ status: 401, json: { name: 'invalid_api_key' } }])
    const m = mockBatch({
      type: 'notification',
      kind: 'request_unclaimed',
      postId: 'p-api-perm',
      outboxId: 'ob-api-perm',
    })
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      await worker.queue(m.batch, env)
    } finally {
      errSpy.mockRestore()
      vi.unstubAllGlobals()
    }
    expect(m.ackCount()).toBe(1)
    expect(m.retryCalls()).length(0)

    const row = await env.DB
      .prepare('SELECT delivered_at, dead_at, last_error FROM notify_outbox WHERE id = ?')
      .bind('ob-api-perm')
      .first<{ delivered_at: number | null; dead_at: number | null; last_error: string | null }>()
    expect(row?.delivered_at).toBeNull() // NOT delivered
    expect(row?.dead_at).not.toBeNull() // terminal, with reason
    expect(row?.last_error).toContain('http_401/invalid_api_key')

    // the email row keeps email_sent_at NULL and its claim released:
    const note = await env.DB
      .prepare('SELECT email_sent_at, email_claim_token FROM notifications WHERE post_id = ?')
      .bind('p-api-perm')
      .first<{ email_sent_at: number | null; email_claim_token: string | null }>()
    expect(note).toBeTruthy()
    expect(note?.email_sent_at).toBeNull()
    expect(note?.email_claim_token).toBeNull()

    // drain never re-sends dead rows
    let sent = 0
    await drainOutbox(env.DB, { send: async () => { sent++ } }, { requeueAfterMs: 0, limit: 50 })
    expect(sent).toBe(0)
  })

  it('processNotification propagates the FIRST permanent failure after finishing in-app rows (never claims success)', async () => {
    await seedResendTestConfig('re_TESTfakeKey_NOTreal')
    stubFetch([{ status: 422, json: { name: 'invalid_from_address' } }])
    const err = await processNotification(env, {
      kind: 'request_unclaimed',
      postId: 'p-api-perm',
    }).then(
      () => null,
      (e: unknown) => e as Error,
    )
    vi.unstubAllGlobals()
    expect(err).toBeInstanceOf(EmailPermanentError)
    expect(err!.message).toContain('http_422/invalid_from_address')
  })
})
