import { env } from 'cloudflare:workers'
import {
  createExecutionContext,
  waitOnExecutionContext,
} from 'cloudflare:test'
import { beforeAll, describe, expect, it } from 'vitest'

import worker from '../worker/index.ts'
import sql0001 from '../migrations/0001_init.sql?raw'
import sql0002 from '../migrations/0002_domain.sql?raw'
import sql0003 from '../migrations/0003_order_sheet.sql?raw'
import sql0004 from '../migrations/0004_request_expired_status.sql?raw'
import { seedSmtpTestConfig } from './helpers/auth.ts'

const BASE = 'http://foodwho.local'
const IncomingRequest = Request<unknown, IncomingRequestCfProperties>

let cookie = ''
let postId = ''

async function execSql(sql: string) {
  for (const stmt of sql.split(';').map((s) => s.trim()).filter(Boolean)) {
    await env.DB.prepare(stmt).run()
  }
}

async function call(method: string, path: string, body?: unknown) {
  const request = new IncomingRequest(`${BASE}${path}`, {
    method,
    headers: {
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      ...(cookie ? { cookie } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const ctx = createExecutionContext()
  const res = await worker.fetch(request, env, ctx)
  await waitOnExecutionContext(ctx)
  return res
}

async function login(email: string): Promise<string> {
  await call('POST', '/api/auth/sign-in/magic-link', { email, callbackURL: '/' })
  const row = await env.DB.prepare(
    `SELECT identifier FROM verification WHERE identifier LIKE 'magic-link:%' ORDER BY createdAt DESC LIMIT 1`,
  ).first<{ identifier: string }>()
  const token = row!.identifier.slice('magic-link:'.length)
  const verify = await call('GET', `/api/auth/magic-link/verify?token=${token}`)
  return verify.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ')
}

beforeAll(async () => {
  await execSql(sql0001)
  await execSql(sql0002)
  await execSql(sql0003)
  await execSql(sql0004)
  const req = new IncomingRequest(`${BASE}/api/_bootstrap/auth-migrate`, {
    method: 'POST',
    headers: { 'x-bootstrap-key': env.BOOTSTRAP_SECRET },
  })
  const ctx = createExecutionContext()
  await worker.fetch(req, env, ctx)
  await waitOnExecutionContext(ctx)
  // 測試前提（L1）：magic-link 登入需要「SMTP 已設定」；用測試替身明確建立，
  // 不寄真實信（見 tests/helpers/auth.ts）。
  await seedSmtpTestConfig(env)

  await env.DB.prepare(
    'INSERT OR IGNORE INTO labs (id, name, created_at) VALUES (?, ?, ?)',
  )
    .bind('lab-104', 'Lab 104', Date.now())
    .run()
  cookie = await login('erin@example.edu')
  await call('PATCH', '/api/me', { name: 'Erin', labId: 'lab-104' })
})

describe('post translation (lazy + cached)', () => {
  it('creates a source post', async () => {
    const created = await call('POST', '/api/posts', {
      kind: 'request',
      body: '拜託幫我帶一杯熱的美而咖啡，加一份蛋餅，謝謝！',
      lang: 'zh-TW',
      cutoffAt: Date.now() + 3_600_000,
    })
    expect(created.status).toBe(201)
    ;({ id: postId } = await created.json<{ id: string }>())
  })

  it('translates to en once; second call is served from cache (identical)', async () => {
    const first = await call('POST', `/api/posts/${postId}/translate`, { lang: 'en' })
    expect(first.status).toBe(200)
    const b1 = await first.json<{ translated: string }>()
    expect(b1.translated.length).toBeGreaterThan(10)
    expect(b1.translated).not.toBe(
      '拜託幫我帶一杯熱的美而咖啡，加一份蛋餅，謝謝！',
    )

    const row = await env.DB.prepare(
      "SELECT model FROM post_translations WHERE post_id = ? AND lang = 'en'",
    )
      .bind(postId)
      .first<{ model: string }>()
    expect(row?.model).toBeTruthy()

    const second = await call('POST', `/api/posts/${postId}/translate`, { lang: 'en' })
    const b2 = await second.json<{ translated: string }>()
    expect(b2.translated).toBe(b1.translated) // from cache, no second model call
  })

  it('feed carries cached translation for en readers', async () => {
    const feed = await call('GET', '/api/posts/feed?lang=en')
    const body = await feed.json<{
      posts: { id: string; body_translated: string | null }[]
    }>()
    const p = body.posts.find((x) => x.id === postId)
    expect(p?.body_translated).toBeTruthy()
  })

  it('rejects invalid lang', async () => {
    const bad = await call('POST', `/api/posts/${postId}/translate`, { lang: 'fr' })
    expect(bad.status).toBe(400)
  })
})
