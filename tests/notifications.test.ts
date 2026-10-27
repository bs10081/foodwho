import { env } from 'cloudflare:workers'
import {
  createExecutionContext,
  waitOnExecutionContext,
} from 'cloudflare:test'
import { beforeAll, describe, expect, it } from 'vitest'

import worker from '../worker/index.ts'
import { processNotification } from '../worker/notify/service.ts'
import { renderNotification } from '../worker/notify/templates.ts'
import sql0001 from '../migrations/0001_init.sql?raw'
import sql0002 from '../migrations/0002_domain.sql?raw'
import sql0003 from '../migrations/0003_order_sheet.sql?raw'
import { seedSmtpTestConfig } from './helpers/auth.ts'

const BASE = 'http://foodwho.local'
const IncomingRequest = Request<unknown, IncomingRequestCfProperties>

let cookie = ''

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
  cookie = await login('dave@example.edu')
  await call('PATCH', '/api/me', { name: 'Dave', labId: 'lab-104' })
})

describe('notifications', () => {
  it('renders both languages', () => {
    const zh = renderNotification('zh-TW', 'request_unclaimed', { preview: '豆漿' })
    const en = renderNotification('en', 'request_unclaimed', { preview: 'soy milk' })
    expect(zh.body).toContain('豆漿')
    expect(en.body).toContain('soy milk')
  })

  it('processNotification writes deduped rows and skips duplicates', async () => {
    const created = await call('POST', '/api/posts', {
      kind: 'request',
      body: '有人可以幫我帶杯咖啡嗎？',
      cutoffAt: Date.now() + 3_600_000,
    })
    const { id } = await created.json<{ id: string }>()

    const first = await processNotification(env, {
      kind: 'request_unclaimed',
      postId: id,
    })
    expect(first.created).toBe(1)

    const again = await processNotification(env, {
      kind: 'request_unclaimed',
      postId: id,
    })
    expect(again.created).toBe(0) // dedupe_key blocks duplicates
  })

  it('lists unread and marks read via API', async () => {
    const list = await call('GET', '/api/notifications')
    const body = await list.json<{ notifications: unknown[]; unread: number }>()
    expect(body.notifications.length).toBeGreaterThan(0)
    expect(body.unread).toBeGreaterThan(0)

    await call('POST', '/api/notifications/read-all')
    const after = await call('GET', '/api/notifications')
    const body2 = await after.json<{ unread: number }>()
    expect(body2.unread).toBe(0)
  })
})

describe('FeedChannel closes expired offers and enqueues notifications', () => {
  it('processDue closes an offer past its cutoff', async () => {
    // insert an offer already past cutoff directly (bypasses rate limit)
    await env.DB.prepare(
      `INSERT INTO posts (id, kind, lab_id, author_id, body, lang, cutoff_at, status, created_at)
       VALUES ('p-exp', 'offer', 'lab-104', (SELECT id FROM user WHERE email='dave@example.edu'),
               '已過截止的 offer', 'zh-TW', ?, 'open', ?)`,
    )
      .bind(Date.now() - 60_000, Date.now() - 3_600_000)
      .run()

    const id = env.FEED_CHANNELS.idFromName('lab-104')
    const stub = env.FEED_CHANNELS.get(id)
    const out = await stub.fetch(new Request('http://do/process-due'))
    const counts = (await out.json()) as { offersClosed: number }
    expect(counts.offersClosed).toBe(1)

    const row = await env.DB.prepare(
      "SELECT status FROM posts WHERE id = 'p-exp'",
    ).first<{ status: string }>()
    expect(row?.status).toBe('closed')
  })
})
