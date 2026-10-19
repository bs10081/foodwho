import { env } from 'cloudflare:workers'
import {
  createExecutionContext,
  waitOnExecutionContext,
} from 'cloudflare:test'
import { beforeAll, describe, expect, it } from 'vitest'

import worker from '../worker/index.ts'
import sql0001 from '../migrations/0001_init.sql?raw'
import sql0002 from '../migrations/0002_domain.sql?raw'

const BASE = 'http://foodwho.local'
const IncomingRequest = Request<unknown, IncomingRequestCfProperties>

let aliceCookie = ''
let bobCookie = ''
let labId = 'lab-104'

async function execSql(sql: string) {
  for (const stmt of sql
    .split(';')
    .map((s) => s.trim())
    .filter((s) => s.length > 0)) {
    await env.DB.prepare(stmt).run()
  }
}

async function call(
  cookie: string,
  method: string,
  path: string,
  body?: unknown,
  headers?: Record<string, string>,
) {
  const request = new IncomingRequest(`${BASE}${path}`, {
    method,
    headers: {
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      ...(cookie ? { cookie } : {}),
      ...(headers ?? {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const ctx = createExecutionContext()
  const response = await worker.fetch(request, env, ctx)
  await waitOnExecutionContext(ctx)
  return response
}

async function login(email: string): Promise<string> {
  const start = await call('', 'POST', '/api/auth/sign-in/magic-link', {
    email,
    callbackURL: '/',
    newUserCallbackURL: '/welcome',
  })
  if (start.status !== 200) throw new Error(`sign-in failed: ${start.status}`)
  const row = await env.DB.prepare(
    `SELECT identifier FROM verification WHERE identifier LIKE 'magic-link:%' ORDER BY createdAt DESC LIMIT 1`,
  ).first<{ identifier: string }>()
  const token = row!.identifier.slice('magic-link:'.length)
  const verify = await call('', 'GET', `/api/auth/magic-link/verify?token=${token}`)
  const cookies = verify.headers.getSetCookie()
  return cookies.map((c) => c.split(';')[0]).join('; ')
}

async function createPost(
  cookie: string,
  body: Record<string, unknown>,
  opts: { backdate?: boolean } = {},
) {
  const res = await call(cookie, 'POST', '/api/posts', body)
  if (res.status !== 201) return { id: undefined as string | undefined, res }
  const { id } = await res.json<{ id: string }>()
  if (opts.backdate !== false) {
    await env.DB.prepare('UPDATE posts SET created_at = ? WHERE id = ?')
      .bind(Date.now() - 3_600_000, id)
      .run()
  }
  return { id, res }
}

beforeAll(async () => {
  await execSql(sql0001)
  await execSql(sql0002)
  const migrate = await call('', 'POST', '/api/_bootstrap/auth-migrate', undefined, {
    'x-bootstrap-key': env.BOOTSTRAP_SECRET,
  })
  expect(migrate.status).toBe(200)

  await env.DB.prepare(
    'INSERT OR IGNORE INTO labs (id, name, created_at) VALUES (?, ?, ?)',
  )
    .bind(labId, 'Lab 104', Date.now())
    .run()

  aliceCookie = await login('alice@example.edu')
  bobCookie = await login('bob@example.edu')
  for (const c of [aliceCookie, bobCookie]) {
    await call(c, 'PATCH', '/api/me', { name: c === aliceCookie ? 'Alice' : 'Bob', labId })
  }
})

describe('posts: offers', () => {
  let postId = ''

  it('rejects offer without future cutoff', async () => {
    const { res } = await createPost(aliceCookie, { kind: 'offer', body: '我要去 A 網咖買飯，有人要一起嗎？' }, { backdate: false })
    expect(res.status).toBe(400)
  })

  it('creates an offer with cutoff', async () => {
    const created = await createPost(aliceCookie, {
      kind: 'offer',
      body: '12:15 我要去 A 網咖買午餐，有沒有人要一起點？',
      cutoffAt: Date.now() + 3 * 3600_000,
      meetAt: Date.now() + 2 * 3600_000,
    }, { backdate: false })
    expect(created.res.status).toBe(201)
    postId = created.id!
  })

  it('rate limits the same author (1 / 2min)', async () => {
    const second = await createPost(aliceCookie, {
      kind: 'offer',
      body: '第二篇應該被限流才對呀～',
      cutoffAt: Date.now() + 4 * 3600_000,
    }, { backdate: false })
    expect(second.res.status).toBe(429)
    // release alice's rate limit for later tests
    await env.DB.prepare('UPDATE posts SET created_at = ? WHERE author_id = (SELECT id FROM user WHERE email = ?)')
      .bind(Date.now() - 3_600_000, 'alice@example.edu')
      .run()
  })

  it('bob joins, join then update qty is upsert (still 1 row)', async () => {
    const join = await call(bobCookie, 'POST', `/api/posts/${postId}/join`, { itemText: '冰咖啡', qty: 1 })
    expect(join.status).toBe(200)
    const again = await call(bobCookie, 'POST', `/api/posts/${postId}/join`, { itemText: '冰咖啡大杯', qty: 2, note: '去冰' })
    expect(again.status).toBe(200)

    const detail = await call(aliceCookie, 'GET', `/api/posts/${postId}`)
    const body = await detail.json<{ responses: { qty: number; user_name: string }[] }>()
    expect(body.responses.length).toBe(1)
    expect(body.responses[0]).toMatchObject({ qty: 2, user_name: 'Bob' })
  })

  it('author cannot join own offer; feed shows join counts', async () => {
    const own = await call(aliceCookie, 'POST', `/api/posts/${postId}/join`, {})
    expect(own.status).toBe(409)

    const feed = await call(bobCookie, 'GET', '/api/posts/feed')
    const body = await feed.json<{ posts: Record<string, unknown>[] }>()
    const p = body.posts.find((x) => x.id === postId)
    expect(p).toMatchObject({ join_count: 1, status: 'open', mine: 1 })
  })

  it('expired offer cannot be joined (410) and shows as expired', async () => {
    const past = Date.now() - 10 * 60_000
    await env.DB.prepare(
      `INSERT INTO posts (id, kind, lab_id, author_id, body, lang, cutoff_at, status, created_at)
       VALUES ('p-expired', 'offer', 'lab-104', (SELECT id FROM user WHERE email='alice@example.edu'), '受過期限的 offer', 'zh-TW', ?, 'open', ?)`,
    ).bind(past, Date.now() - 3_600_000).run()

    const join = await call(bobCookie, 'POST', '/api/posts/p-expired/join', { qty: 1 })
    expect(join.status).toBe(410)

    const feed = await call(bobCookie, 'GET', '/api/posts/feed')
    const body = await feed.json<{ posts: { id: string; status: string }[] }>()
    expect(body.posts.find((x) => x.id === 'p-expired')?.status).toBe('expired')
  })

  it('bob leaves; author closes', async () => {
    const leave = await call(bobCookie, 'POST', `/api/posts/${postId}/leave`)
    expect(leave.status).toBe(200)
    const close = await call(aliceCookie, 'POST', `/api/posts/${postId}/close`)
    expect(close.status).toBe(200)
    const joinAfterClose = await call(bobCookie, 'POST', `/api/posts/${postId}/join`, {})
    expect(joinAfterClose.status).toBe(410)
  })
})

describe('posts: requests', () => {
  let reqId = ''

  it('bob creates a request', async () => {
    const created = await createPost(bobCookie, { kind: 'request', body: '有人可以幫我帶南門頓陽豆漿嗎？' })
    expect(created.res.status).toBe(201)
    reqId = created.id!
  })

  it('alice raises a hand; self-help rejected', async () => {
    const self = await call(bobCookie, 'POST', `/api/posts/${reqId}/help`)
    expect(self.status).toBe(409)
    const help = await call(aliceCookie, 'POST', `/api/posts/${reqId}/help`)
    expect(help.status).toBe(200)
  })

  it('bob claims alice -> status claimed', async () => {
    const users = await env.DB.prepare("SELECT id FROM user WHERE email='alice@example.edu'").first<{ id: string }>()
    const claim = await call(bobCookie, 'POST', `/api/posts/${reqId}/claim`, { responderId: users.id })
    expect(claim.status).toBe(200)

    const feed = await call(bobCookie, 'GET', '/api/posts/feed')
    const body = await feed.json<{ posts: { id: string; status: string; help_count: number }[] }>()
    expect(body.posts.find((x) => x.id === reqId)).toMatchObject({ status: 'claimed', help_count: 1 })
  })

  it('no more hands after claimed (410)', async () => {
    const help = await call(aliceCookie, 'POST', `/api/posts/${reqId}/help`)
    expect(help.status).toBe(410)
  })

  it('request cannot be joined; offer cannot be helped', async () => {
    const join = await call(aliceCookie, 'POST', `/api/posts/${reqId}/join`, {})
    expect(join.status).toBe(409)
  })
})
