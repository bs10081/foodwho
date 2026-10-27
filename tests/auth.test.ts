import { env } from 'cloudflare:workers'
import {
  createExecutionContext,
  waitOnExecutionContext,
} from 'cloudflare:test'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import worker from '../worker/index.ts'
import initSql from '../migrations/0001_init.sql?raw'
import { clearSmtpConfig, seedSmtpTestConfig } from './helpers/auth.ts'
import { firstRow } from './helpers/db.ts'

const IncomingRequest = Request<unknown, IncomingRequestCfProperties>

const BASE = 'http://foodwho.local'
const EMAIL = 'alice@example.com'

let sessionCookie = ''

async function call(
  method: string,
  path: string,
  opts: { body?: unknown; headers?: Record<string, string> } = {},
) {
  const headers: Record<string, string> = { ...opts.headers }
  if (opts.body !== undefined) headers['content-type'] = 'application/json'
  if (sessionCookie) headers.cookie = sessionCookie
  const request = new IncomingRequest(`${BASE}${path}`, {
    method,
    headers,
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
  })
  const ctx = createExecutionContext()
  const response = await worker.fetch(request, env, ctx)
  await waitOnExecutionContext(ctx)
  return response
}

function captureCookies(response: Response) {
  const cookies = response.headers.getSetCookie()
  if (cookies.length > 0) {
    sessionCookie = cookies
      .map((c) => c.split(';')[0])
      .join('; ')
  }
}

async function execSql(sql: string) {
  for (const stmt of sql
    .split(';')
    .map((s) => s.trim())
    .filter((s) => s.length > 0)) {
    await env.DB.prepare(stmt).run()
  }
}

beforeAll(async () => {
  // app-owned tables (mirrors `wrangler d1 migrations apply --local`)
  await execSql(initSql)
  // better-auth tables via the bootstrap endpoint
  const migrate = await call('POST', '/api/_bootstrap/auth-migrate', {
    headers: { 'x-bootstrap-key': env.BOOTSTRAP_SECRET },
  })
  expect(migrate.status).toBe(200)
  // seed labs directly (the seed script inserts the same rows)
  for (const [id, name] of [
    ['lab-104', 'Lab 104'],
    ['lab-106', 'Lab 106'],
    ['lab-107', 'Lab 107'],
    ['lab-moli', 'MOLi'],
  ]) {
    await env.DB.prepare(
      'INSERT OR IGNORE INTO labs (id, name, created_at) VALUES (?, ?, ?)',
    )
      .bind(id, name, Date.now())
      .run()
  }
})

describe('magic-link auth flow', () => {
  it('unauthenticated /api/me is 401', async () => {
    const res = await call('GET', '/api/me')
    expect(res.status).toBe(401)
  })

  it('requests a magic link, verifies it, gets a session', async () => {
    // 測試前提（L1／決議 C）：SMTP 未設定時登入已同步回 503（契約由
    // tests/auth-email-gate.test.ts 專門驗證）。本檔後續流程需要 session，
    // 故先明確建立 SMTP 測試替身設定（不寄真實信）。
    await seedSmtpTestConfig(env)
    const start = await call('POST', '/api/auth/sign-in/magic-link', {
      body: {
        email: EMAIL,
        callbackURL: '/',
        newUserCallbackURL: '/welcome',
      },
    })
    expect(start.status).toBe(200)

    const row = await env.DB.prepare(
      `SELECT identifier FROM verification WHERE identifier LIKE 'magic-link:%' ORDER BY createdAt DESC LIMIT 1`,
    ).first<{ identifier: string }>()
    expect(row?.identifier).toMatch(/^magic-link:/)
    const token = row!.identifier.slice('magic-link:'.length)

    const verify = await call('GET', `/api/auth/magic-link/verify?token=${token}`)
    // In a browser this 302s to callbackURL; for API-style requests it
    // returns the session JSON — either way the session cookie is set.
    expect([200, 302]).toContain(verify.status)
    captureCookies(verify)
    expect(sessionCookie).toContain('foodwho.')

    const me = await call('GET', '/api/me')
    expect(me.status).toBe(200)
    const body = await me.json<{ user: { email: string; lang: string; notifyEmail: boolean } }>()
    expect(body.user.email).toBe(EMAIL)
    expect(body.user.lang).toBe('zh-TW') // default
    expect(body.user.notifyEmail).toBe(true) // default
  })

  it('updates profile (name/lab/lang/notifyEmail)', async () => {
    const patch = await call('PATCH', '/api/me', {
      body: { name: 'Alice', labId: 'lab-104', lang: 'en', notifyEmail: false },
    })
    expect(patch.status).toBe(200)

    const me = await call('GET', '/api/me')
    const body = await me.json<{ user: Record<string, unknown> }>()
    expect(body.user).toMatchObject({
      name: 'Alice',
      labId: 'lab-104',
      lang: 'en',
      notifyEmail: false,
    })
  })

  it('rejects invalid profile input', async () => {
    const bad = await call('PATCH', '/api/me', { body: { labId: 'lab-../../etc/passwd' } })
    expect(bad.status).toBe(400)
  })

  it('lists labs', async () => {
    const res = await call('GET', '/api/labs')
    expect(res.status).toBe(200)
    const body = await res.json<{ labs: unknown[] }>()
    expect(body.labs.length).toBe(4)
  })
})

describe('admin gate: ADMIN_EMAILS fail closed', () => {
  it('未設定 ADMIN_EMAILS：任何登入者都不是管理員（403）', async () => {
    const res = await call('GET', '/api/admin/settings/smtp')
    expect(res.status).toBe(403)
  })

  it('名單外的 email 被拒絕（403，read 與 write 都是）', async () => {
    env.ADMIN_EMAILS = 'someone-else@example.com'
    const res = await call('GET', '/api/admin/settings/smtp')
    expect(res.status).toBe(403)
    const put = await call('PUT', '/api/admin/settings/smtp', {
      body: { host: 'x.example', from: 'x@example.com' },
    })
    expect(put.status).toBe(403)
  })

  it('名單只有空白項目＝仍然沒有管理員（403）', async () => {
    env.ADMIN_EMAILS = ' , , '
    expect((await call('GET', '/api/admin/settings/smtp')).status).toBe(403)
  })

  it('名單內的 email 通過（大小寫不敏感、容忍多餘空格）（200）', async () => {
    env.ADMIN_EMAILS = ' someone-else@example.com , ALICE@Example.COM '
    const res = await call('GET', '/api/admin/settings/smtp')
    expect(res.status).toBe(200)
  })

  afterAll(() => {
    // Next describe (SMTP settings API) requires alice to be an admin.
    env.ADMIN_EMAILS = EMAIL
  })
})

describe('發信未設定時的明確失敗（決議 C：不得靜默成功）', () => {
  beforeAll(async () => {
    // 明確還原前提：本段要求「SMTP 未設定」。上方的登入流程已建立測試替身
    // 設定（見 seedSmtpTestConfig），在此清除，不依賴 leftover 狀態。
    await clearSmtpConfig(env)
  })

  it('GET /smtp 回報 configured:false', async () => {
    const res = await call('GET', '/api/admin/settings/smtp')
    expect(res.status).toBe(200)
    const body = await res.json<{ smtp: { configured: boolean } }>()
    expect(body.smtp.configured).toBe(false)
  })

  it('POST /smtp/test 回 502 且錯誤訊息可除錯（發信未啟用/未設定）', async () => {
    const res = await call('POST', '/api/admin/settings/smtp/test')
    expect(res.status).toBe(502)
    const body = await res.json<{ ok: boolean; error?: string }>()
    expect(body.ok).toBe(false)
    expect(body.error ?? '').toMatch(/email_not_configured|未設定/)
  })
})

describe('SMTP settings admin API', () => {
  it('saves config with encrypted password; GET is masked; DB has no plaintext', async () => {
    const put = await call('PUT', '/api/admin/settings/smtp', {
      body: {
        host: 'smtp.example.edu',
        port: 465,
        secure: true,
        username: 'foodwho@example.edu',
        from: 'Foodwho <foodwho@example.edu>',
        password: 's3cret-p@ss',
      },
    })
    expect(put.status).toBe(200)

    const get = await call('GET', '/api/admin/settings/smtp')
    const body = await get.json<{ smtp: Record<string, unknown> }>()
    expect(body.smtp).toMatchObject({
      configured: true,
      host: 'smtp.example.edu',
      port: 465,
      from: 'Foodwho <foodwho@example.edu>',
      hasPassword: true,
    })
    expect(JSON.stringify(body.smtp)).not.toContain('s3cret-p@ss')

    const row = await firstRow<{ value: string }>(
      env.DB.prepare(`SELECT value FROM app_config WHERE key = 'smtp.password'`),
      "app_config 的 smtp.password 密文列",
    )
    expect(row.value).toBeTruthy()
    expect(row.value).not.toContain('s3cret-p@ss')
  })

  it('rejects invalid SMTP body', async () => {
    const bad = await call('PUT', '/api/admin/settings/smtp', {
      body: { host: '', from: 'nope' },
    })
    expect(bad.status).toBe(400)
  })
})
