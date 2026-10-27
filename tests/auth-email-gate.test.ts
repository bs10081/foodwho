import { env } from 'cloudflare:workers'
import {
  createExecutionContext,
  waitOnExecutionContext,
} from 'cloudflare:test'
import { beforeAll, describe, expect, it } from 'vitest'

import worker from '../worker/index.ts'
import initSql from '../migrations/0001_init.sql?raw'

// L1 契約：SMTP 未設定時 POST /api/auth/sign-in/magic-link 必須同步失敗
// （503 + EMAIL_NOT_CONFIGURED），不得建立 verification 紀錄、不得入隊；
// SMTP 設定存在時原入隊路徑不得退化。交辦單：docs/handoff-repair-2026-10-26.md L1。

const BASE = 'http://foodwho.local'
const EMAIL = 'gate@example.com'
const SignInPath = '/api/auth/sign-in/magic-link'

const IncomingRequest = Request<unknown, IncomingRequestCfProperties>

type QueuedJob = { type: string; to?: string; url?: string }

// 測試替身（非正式寄發證據）：隔離 NOTIFY_QUEUE，直接觀察登入請求有沒有入隊。
const sentJobs: QueuedJob[] = []
const testEnv: Env = {
  ...env,
  NOTIFY_QUEUE: {
    send: (message: QueuedJob) => {
      sentJobs.push(message)
    },
    sendBatch: (batch: QueuedJob[]) => {
      for (const m of batch) sentJobs.push(m)
    },
  } as unknown as Queue,
}

async function call(
  method: string,
  path: string,
  body?: unknown,
): Promise<Response> {
  const request = new IncomingRequest(`${BASE}${path}`, {
    method,
    headers: body !== undefined ? { 'content-type': 'application/json' } : {},
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const ctx = createExecutionContext()
  const response = await worker.fetch(request, testEnv, ctx)
  await waitOnExecutionContext(ctx)
  return response
}

async function execSql(sql: string) {
  for (const stmt of sql
    .split(';')
    .map((s) => s.trim())
    .filter((s) => s.length > 0)) {
    await env.DB.prepare(stmt).run()
  }
}

async function signIn() {
  return call('POST', SignInPath, {
    email: EMAIL,
    callbackURL: '/',
    newUserCallbackURL: '/welcome',
  })
}

async function verificationCount(): Promise<number> {
  const row = await env.DB.prepare(
    `SELECT COUNT(*) AS n FROM verification WHERE identifier LIKE 'magic-link:%'`,
  ).first<{ n: number }>()
  return row?.n ?? 0
}

async function setConfig(rows: Record<string, string>) {
  await env.DB.batch(
    Object.entries(rows).map(([key, value]) =>
      env.DB.prepare(
        'INSERT INTO app_config (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
      ).bind(key, value),
    ),
  )
}

// 測試替身設定：host 用保留的 invalid TLD，不會真的連外寄信。
async function seedSmtpTestConfig() {
  await setConfig({
    'smtp.host': 'smtp.test.invalid',
    'smtp.port': '465',
    'smtp.secure': 'true',
    'smtp.username': 'foodwho@test.invalid',
    'smtp.from': 'Foodwho <foodwho@test.invalid>',
  })
}

async function clearSmtpConfig() {
  await env.DB.prepare("DELETE FROM app_config WHERE key LIKE 'smtp.%'").run()
}

beforeAll(async () => {
  await execSql(initSql)
  const request = new IncomingRequest(`${BASE}/api/_bootstrap/auth-migrate`, {
    method: 'POST',
    headers: { 'x-bootstrap-key': env.BOOTSTRAP_SECRET },
  })
  const ctx = createExecutionContext()
  const migrate = await worker.fetch(request, testEnv, ctx)
  await waitOnExecutionContext(ctx)
  expect(migrate.status).toBe(200)
  // 明確前提：本檔起點是「SMTP 未設定」。
  await clearSmtpConfig()
  expect(await verificationCount()).toBe(0)
})

describe('L1: SMTP 未設定 → 登入同步 503，不建立紀錄、不入隊', () => {
  it('POST sign-in/magic-link 回 503 + code EMAIL_NOT_CONFIGURED + 可理解訊息', async () => {
    await clearSmtpConfig()
    sentJobs.length = 0
    const before = await verificationCount()
    const res = await signIn()
    expect(res.status).toBe(503)
    const body = await res.json<{ code: string; message: string }>()
    expect(body.code).toBe('EMAIL_NOT_CONFIGURED')
    expect(body.message).toContain('發信未啟用（SMTP 未設定）')
    // 公開文案不得引導一般使用者去取 bootstrap 登入連結（非一般使用者的操作指引）。
    expect(body.message).not.toContain('/api/_bootstrap')
    expect(body.message).not.toContain('bootstrap')
    // 不得先入隊、不得建立登入驗證紀錄。
    expect(sentJobs.length).toBe(0)
    expect(await verificationCount()).toBe(before)
  })

  it('host 存在但為空白＝仍未設定：同樣 503，不入隊', async () => {
    await clearSmtpConfig()
    await setConfig({ 'smtp.host': '   ', 'smtp.port': '465' })
    sentJobs.length = 0
    const before = await verificationCount()
    const res = await signIn()
    expect(res.status).toBe(503)
    const body = await res.json<{ code: string }>()
    expect(body.code).toBe('EMAIL_NOT_CONFIGURED')
    expect(sentJobs.length).toBe(0)
    expect(await verificationCount()).toBe(before)
    await clearSmtpConfig()
  })

  it('其他 auth 端點不被守門整批阻擋（非 503、無 EMAIL_NOT_CONFIGURED）', async () => {
    await clearSmtpConfig()
    const endpoints: Array<[string, string]> = [
      ['GET', '/api/auth/get-session'],
      ['POST', '/api/auth/sign-out'],
      ['GET', '/api/auth/magic-link/verify?token=gate-not-a-real-token'],
    ]
    for (const [method, path] of endpoints) {
      const res = await call(method, path)
      expect(res.status).not.toBe(503)
      const text = await res.text()
      expect(text).not.toContain('EMAIL_NOT_CONFIGURED')
    }
  })
})

describe('L1: SMTP 設定存在（測試替身）→ 原入隊與驗證路徑不退化', () => {
  it('sign-in 200：建立一筆 verification 且恰好入隊一筆 magic_link 工作', async () => {
    await seedSmtpTestConfig()
    sentJobs.length = 0
    const before = await verificationCount()
    const res = await signIn()
    expect(res.status).toBe(200)
    expect(await verificationCount()).toBe(before + 1)
    expect(sentJobs.length).toBe(1)
    const job = sentJobs[0]
    expect(job.type).toBe('magic_link')
    expect(job.to).toBe(EMAIL)
    // 不輸出 token 值，只斷言帶有 token 的 verify URL 存在。
    expect(typeof job.url).toBe('string')
    expect(/\/api\/auth\/magic-link\/verify\?token=[^&]+/.test(job.url ?? '')).toBe(true)
  })

  it('用該 token 完成 verify 並取得 session（端到端於隔離 binding，未連外寄信）', async () => {
    const row = await env.DB.prepare(
      `SELECT identifier FROM verification WHERE identifier LIKE 'magic-link:%' ORDER BY createdAt DESC LIMIT 1`,
    ).first<{ identifier: string }>()
    expect(row?.identifier).toMatch(/^magic-link:/)
    const token = row!.identifier.slice('magic-link:'.length)
    const verify = await call('GET', `/api/auth/magic-link/verify?token=${token}`)
    expect([200, 302]).toContain(verify.status)
    const cookie = verify.headers
      .getSetCookie()
      .map((c) => c.split(';')[0])
      .join('; ')
    expect(cookie).toContain('foodwho.')

    const request = new IncomingRequest(`${BASE}/api/me`, {
      method: 'GET',
      headers: { cookie },
    })
    const ctx = createExecutionContext()
    const me = await worker.fetch(request, testEnv, ctx)
    await waitOnExecutionContext(ctx)
    expect(me.status).toBe(200)
    const body = await me.json<{ user: { email: string } }>()
    expect(body.user.email).toBe(EMAIL)
  })

  it('設定後清除 → 下次登入又同步 503（不保留舊判定）', async () => {
    await clearSmtpConfig()
    sentJobs.length = 0
    const before = await verificationCount()
    const res = await signIn()
    expect(res.status).toBe(503)
    expect(sentJobs.length).toBe(0)
    expect(await verificationCount()).toBe(before)
  })
})
