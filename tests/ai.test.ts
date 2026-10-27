import { env } from 'cloudflare:workers'
import {
  createExecutionContext,
  waitOnExecutionContext,
} from 'cloudflare:test'
import { beforeAll, describe, expect, it } from 'vitest'

import worker from '../worker/index.ts'
import { extractDraft } from '../worker/ai/extract.ts'
import sql0001 from '../migrations/0001_init.sql?raw'
import sql0002 from '../migrations/0002_domain.sql?raw'
import sql0003 from '../migrations/0003_order_sheet.sql?raw'
import sql0004 from '../migrations/0004_request_expired_status.sql?raw'
import { seedSmtpTestConfig } from './helpers/auth.ts'

const BASE = 'http://foodwho.local'
const IncomingRequest = Request<unknown, IncomingRequestCfProperties>

let cookie = ''

async function execSql(sql: string) {
  for (const stmt of sql
    .split(';')
    .map((s) => s.trim())
    .filter((s) => s.length > 0)) {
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
  const response = await worker.fetch(request, env, ctx)
  await waitOnExecutionContext(ctx)
  return response
}

async function login(email: string): Promise<string> {
  await call('POST', '/api/auth/sign-in/magic-link', {
    email,
    callbackURL: '/',
    newUserCallbackURL: '/welcome',
  })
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
  await fetchWithKeyOrThrow()
  // 測試前提（L1）：magic-link 登入需要「SMTP 已設定」；用測試替身明確建立，
  // 不寄真實信（見 tests/helpers/auth.ts）。
  await seedSmtpTestConfig(env)

  await env.DB.prepare(
    'INSERT OR IGNORE INTO labs (id, name, created_at) VALUES (?, ?, ?)',
  )
    .bind('lab-104', 'Lab 104', Date.now())
    .run()
  cookie = await login('carol@example.edu')
  await call('PATCH', '/api/me', { name: 'Carol', labId: 'lab-104' })

  // seed a known store with aliases
  await env.DB.prepare(
    'INSERT INTO stores (id, canonical_name, aliases, created_at) VALUES (?, ?, ?, ?)',
  )
    .bind('store-aca', 'A 網咖', JSON.stringify(['a網咖', 'a-cafe']), Date.now())
    .run()
})

async function fetchWithKeyOrThrow() {
  const request = new IncomingRequest(`${BASE}/api/_bootstrap/auth-migrate`, {
    method: 'POST',
    headers: { 'x-bootstrap-key': env.BOOTSTRAP_SECRET },
  })
  const ctx = createExecutionContext()
  const res = await worker.fetch(request, env, ctx)
  await waitOnExecutionContext(ctx)
  if (res.status !== 200) throw new Error(`auth-migrate failed: ${res.status}`)
  return res
}

describe('store extraction', () => {
  it('falls back to deterministic alias matching when AI is unavailable', async () => {
    // point the custom provider at a dead endpoint -> extract must not throw
    const draft = await extractDraft(
      {
        ...env,
        AI_CUSTOM_URL: 'http://127.0.0.1:1',
        AI_CUSTOM_MODEL: 'unavailable',
      },
      '12:15 我要去 a網咖 買可頌跟拿鐵，有人要一起嗎？',
    )
    expect(draft.storeName).toBe('A 網咖')
  })

  it('returns a draft + store for unknown-but-parsable names (live AI)', async () => {
    const res = await call('POST', '/api/ai/parse', {
      text: '有沒有人可以幫我帶兩杯 裕傳咖啡 的拿鐵？',
    })
    expect(res.status).toBe(200)
    const body = await res.json<{
      draft: { storeName: string | null; items: unknown[] }
      store: { id: string } | null
    }>()
    // AI is advisory: shape must be well-formed even if it returns null
    expect(body.draft).toBeDefined()
    expect(Array.isArray(body.draft.items)).toBe(true)
  })
})

describe('posts with store + structured items', () => {
  it('creates a post bound to a known store and persists items', async () => {
    const res = await call('POST', '/api/posts', {
      kind: 'offer',
      body: '我要去 A 網咖，幫大家點',
      cutoffAt: Date.now() + 2 * 3600_000,
      storeId: 'store-aca',
      items: [
        { name: '可頌', qty: 2 },
        { name: '拿鐵', qty: 1, note: '去冰' },
      ],
    })
    expect(res.status).toBe(201)
    const { id } = await res.json<{ id: string }>()

    const detail = await call('GET', `/api/posts/${id}`)
    const body = await detail.json<{
      post: { store_id: string | null }
      structured: { name: string; qty: number }[]
    }>()
    expect(body.post.store_id).toBe('store-aca')
    expect(body.structured).toMatchObject([
      { name: '可頌', qty: 2 },
      { name: '拿鐵', qty: 1 },
    ])

    const feed = await call('GET', '/api/posts/feed')
    const feedBody = await feed.json<{
      posts: { id: string; store_name: string | null }[]
    }>()
    const createdId = await lastPostId()
    expect(
      feedBody.posts.find((p) => p.id === createdId)?.store_name,
    ).toBe('A 網咖')
  })
})

async function lastPostId(): Promise<string> {
  const row = await env.DB.prepare(
    "SELECT id FROM posts WHERE store_id = 'store-aca' ORDER BY created_at DESC LIMIT 1",
  ).first<{ id: string }>()
  return row!.id
}
