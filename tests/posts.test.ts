import { env } from 'cloudflare:workers'
import {
  createExecutionContext,
  waitOnExecutionContext,
} from 'cloudflare:test'
import { beforeAll, describe, expect, it } from 'vitest'

import worker from '../worker/index.ts'
import { applyAppSchema } from './helpers/schema.ts'
import { seedSmtpTestConfig } from './helpers/auth.ts'
import { firstRow } from './helpers/db.ts'

const BASE = 'http://foodwho.local'
const IncomingRequest = Request<unknown, IncomingRequestCfProperties>

let aliceCookie = ''
let bobCookie = ''
let carolCookie = ''
let labId = 'lab-104'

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
  const cookie = cookies.map((c) => c.split(';')[0]).join('; ')
  const u = await env.DB.prepare('SELECT id FROM user WHERE email = ?')
    .bind(email)
    .first<{ id: string }>()
  if (u) idsByCookie.set(cookie, u.id)
  return cookie
}

// R1.5 per-account cap (MAX_ACTIVE_POSTS_PER_USER): legacy tests build
// many preconditions per author across describes. Before creating a post,
// retire only as many of the author's OLDEST active posts as needed to
// stay under the cap. Recent posts (what nearby tests read) are kept;
// the retired ones belong to describes that already finished with them.
const idsByCookie = new Map<string, string>()
async function makeRoomForNewPost(cookie: string): Promise<void> {
  const uid = idsByCookie.get(cookie)
  if (!uid) return
  const row = await env.DB
    .prepare(`SELECT COUNT(*) AS n FROM posts WHERE author_id = ? AND status IN ('open', 'claimed')`)
    .bind(uid)
    .first<{ n: number }>()
  const excess = Number(row?.n ?? 0) - 4 // leave 4 live + this one < cap of 5
  if (excess <= 0) return
  await env.DB
    .prepare(
      `UPDATE posts SET status = 'closed'
        WHERE id IN (
          SELECT id FROM posts
           WHERE author_id = ?1 AND status IN ('open', 'claimed')
           ORDER BY created_at ASC, rowid ASC LIMIT ?2
        )`,
    )
    .bind(uid, excess)
    .run()
}

async function createPost(
  cookie: string,
  body: Record<string, unknown>,
  opts: { backdate?: boolean } = {},
) {
  await makeRoomForNewPost(cookie)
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
  await applyAppSchema()
  const migrate = await call('', 'POST', '/api/_bootstrap/auth-migrate', undefined, {
    'x-bootstrap-key': env.BOOTSTRAP_SECRET,
  })
  expect(migrate.status).toBe(200)

  // 測試前提（L1）：SMTP 未設定時 magic-link 登入同步 503；本檔靠 magic-link 登入，
  // 先建立 SMTP 測試替身設定（不寄真實信，見 tests/helpers/auth.ts）。
  await seedSmtpTestConfig(env)

  await env.DB.prepare(
    'INSERT OR IGNORE INTO labs (id, name, created_at) VALUES (?, ?, ?)',
  )
    .bind(labId, 'Lab 104', Date.now())
    .run()

  aliceCookie = await login('alice@example.edu')
  bobCookie = await login('bob@example.edu')
  carolCookie = await login('carol@example.edu')
  for (const [c, name] of [
    [aliceCookie, 'Alice'],
    [bobCookie, 'Bob'],
    [carolCookie, 'Carol'],
  ] as const) {
    await call(c, 'PATCH', '/api/me', { name, labId })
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

  it('bob joins; re-join is 409; leave + rejoin revives ONE order row (R2)', async () => {
    const join = await call(bobCookie, 'POST', `/api/posts/${postId}/join`, { itemText: '冰咖啡', qty: 1 })
    expect(join.status).toBe(200)
    const dup = await call(bobCookie, 'POST', `/api/posts/${postId}/join`, { itemText: '冰咖啡', qty: 1 })
    expect(dup.status).toBe(409)

    // R2 replaced the join-upsert with leave + rejoin (the order keeps its id).
    const leave = await call(bobCookie, 'POST', `/api/posts/${postId}/leave`)
    expect(leave.status).toBe(200)
    const again = await call(bobCookie, 'POST', `/api/posts/${postId}/join`, {
      itemText: '冰咖啡大杯',
      qty: 2,
      note: '去冰',
      priceEst: 60,
    })
    expect(again.status).toBe(200)

    const rows = await env.DB
      .prepare('SELECT COUNT(*) AS n FROM orders WHERE post_id = ? AND buyer_id = (SELECT id FROM user WHERE email=?)')
      .bind(postId, 'bob@example.edu')
      .first<{ n: number }>()
    expect(rows?.n).toBe(1)

    const detail = await call(aliceCookie, 'GET', `/api/posts/${postId}`)
    const body = await detail.json<{
      responses: { qty: number; user_name: string; price_est: number | null }[]
    }>()
    expect(body.responses.length).toBe(1)
    expect(body.responses[0]).toMatchObject({ qty: 2, user_name: 'Bob', price_est: 60 })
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
    const users = await firstRow<{ id: string }>(
      env.DB.prepare("SELECT id FROM user WHERE email='alice@example.edu'"),
      'alice 使用者列',
    )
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

describe('order sheet', () => {
  let offerId = ''

  it('creates an offer with the author\'s own items', async () => {
    const created = await createPost(aliceCookie, {
      kind: 'offer',
      body: '12:30 我要去 B 餐廳買自担飯，可以附冰咖啡',
      cutoffAt: Date.now() + 4 * 3600_000,
      items: [{ name: '自担飯', qty: 2 }],
    })
    expect(created.res.status).toBe(201)
    offerId = created.id!
  })

  it('groups joins by item text; unknown price marks partial', async () => {
    const j1 = await call(bobCookie, 'POST', `/api/posts/${offerId}/join`, {
      itemText: '冰咖啡大杯',
      qty: 2,
      priceEst: 60,
      note: '去冰',
    })
    expect(j1.status).toBe(200)
    const j2 = await call(carolCookie, 'POST', `/api/posts/${offerId}/join`, {
      itemText: '冰咖啡大杯',
      qty: 1,
    })
    expect(j2.status).toBe(200)

    const res = await call(aliceCookie, 'GET', `/api/posts/${offerId}/order-sheet`)
    expect(res.status).toBe(200)
    const sheet = await res.json<{
      lines: { item: string | null; qty: number; subtotal: number | null; buyers: { user_name: string }[] }[]
      total: number | null
      partial: boolean
    }>()
    const coffee = sheet.lines.find((l) => l.item === '冰咖啡大杯')
    expect(coffee).toMatchObject({ qty: 3, subtotal: null }) // one buyer has no price -> line unknown
    expect(coffee!.buyers.map((b) => b.user_name)).toEqual(['Bob', 'Carol'])
    const own = sheet.lines.find((l) => l.item === '自担飯')
    expect(own).toMatchObject({ qty: 2 })
    expect(own!.buyers[0].user_name).toBe('Alice')
    expect(sheet.partial).toBe(true)
  })

  it('carol leaves + rejoins with a price -> line subtotal appears (R2: no join PATCH)', async () => {
    const leave = await call(carolCookie, 'POST', `/api/posts/${offerId}/leave`)
    expect(leave.status).toBe(200)
    await call(carolCookie, 'POST', `/api/posts/${offerId}/join`, {
      itemText: '冰咖啡大杯',
      qty: 1,
      priceEst: 60,
    })
    const res = await call(aliceCookie, 'GET', `/api/posts/${offerId}/order-sheet`)
    const sheet = await res.json<{
      lines: { item: string | null; subtotal: number | null }[]
      total: number | null
    }>()
    const coffee = sheet.lines.find((l) => l.item === '冰咖啡大杯')
    expect(coffee!.subtotal).toBe(180)
    expect(sheet.total).toBe(180) // author's own items stay unpriced -> partial
  })

  it('bob leaves -> buyer removed from the line', async () => {
    await call(bobCookie, 'POST', `/api/posts/${offerId}/leave`)
    const res = await call(aliceCookie, 'GET', `/api/posts/${offerId}/order-sheet`)
    const sheet = await res.json<{
      lines: { item: string | null; qty: number; buyers: unknown[] }[]
    }>()
    const coffee = sheet.lines.find((l) => l.item === '冰咖啡大杯')
    expect(coffee).toMatchObject({ qty: 1 })
    expect(coffee!.buyers.length).toBe(1)
  })

  it('closed offer keeps its order sheet', async () => {
    const close = await call(aliceCookie, 'POST', `/api/posts/${offerId}/close`)
    expect(close.status).toBe(200)
    const res = await call(aliceCookie, 'GET', `/api/posts/${offerId}/order-sheet`)
    expect(res.status).toBe(200)
  })

  it('order sheet is offer-only (409 for requests)', async () => {
    const created = await createPost(bobCookie, { kind: 'request', body: '拜託幫我帶杯咖啡，謝謝！' })
    expect(created.res.status).toBe(201)
    const res = await call(bobCookie, 'GET', `/api/posts/${created.id}/order-sheet`)
    expect(res.status).toBe(409)
  })
})

// L3 回歸：同一品項只要有任何一筆價格未知，該行 subtotal 必須恆為 null，
// 不受加入順序影響；total 只加完整已知行，全未知不得宣稱總額 0。
describe('L3 回歸：未知價格小計與加入順序無關', () => {
  type Sheet = {
    lines: { item: string | null; qty: number; subtotal: number | null }[]
    total: number | null
    partial: boolean
  }
  let daveCookie = ''

  beforeAll(async () => {
    daveCookie = await login('dave@example.edu')
    await call(daveCookie, 'PATCH', '/api/me', { name: 'Dave', labId })
  })

  const newOffer = async (body: string): Promise<string> => {
    const created = await createPost(aliceCookie, {
      kind: 'offer',
      body,
      cutoffAt: Date.now() + 4 * 3600_000,
    })
    expect(created.res.status).toBe(201)
    return created.id!
  }

  // join 後明確排定 created_at，確保行內順序與測試意圖一致（未知在前／有價在前）。
  // R2: the read layer is orders-based, so the backdate moves the ORDER row.
  const joinAt = async (
    cookie: string,
    userName: string,
    offerId: string,
    createdAt: number,
    body: Record<string, unknown>,
  ) => {
    const j = await call(cookie, 'POST', `/api/posts/${offerId}/join`, body)
    expect(j.status).toBe(200)
    await env.DB.prepare(
      `UPDATE orders SET created_at = ?, updated_at = ?
       WHERE post_id = ? AND buyer_id = (SELECT id FROM user WHERE name = ?)`,
    )
      .bind(createdAt, createdAt, offerId, userName)
      .run()
  }

  const sheetOf = async (offerId: string): Promise<Sheet> => {
    const res = await call(aliceCookie, 'GET', `/api/posts/${offerId}/order-sheet`)
    expect(res.status).toBe(200)
    return (await res.json()) as Sheet
  }
  const lineOf = (sheet: Sheet, item: string) => sheet.lines.find((l) => l.item === item)

  it('unknown first, known second: subtotal stays null', async () => {
    const offerId = await newOffer('L3-1 我要去飲料店，先加入的價格未知、後加入的有價')
    await joinAt(bobCookie, 'Bob', offerId, Date.now() - 60_000, {
      itemText: 'A奶茶',
      qty: 1,
    })
    await joinAt(carolCookie, 'Carol', offerId, Date.now() - 30_000, {
      itemText: 'A奶茶',
      qty: 1,
      priceEst: 60,
    })
    const sheet = await sheetOf(offerId)
    expect(lineOf(sheet, 'A奶茶')).toMatchObject({ qty: 2, subtotal: null })
    expect(sheet.total).toBeNull()
    expect(sheet.partial).toBe(true)
  })

  it('known first, unknown second: subtotal likewise null', async () => {
    const offerId = await newOffer('L3-2 同一品項先加入的有價、後加入的價格未知')
    await joinAt(bobCookie, 'Bob', offerId, Date.now() - 60_000, {
      itemText: 'A奶茶',
      qty: 1,
      priceEst: 60,
    })
    await joinAt(carolCookie, 'Carol', offerId, Date.now() - 30_000, {
      itemText: 'A奶茶',
      qty: 1,
    })
    const sheet = await sheetOf(offerId)
    expect(lineOf(sheet, 'A奶茶')).toMatchObject({ qty: 2, subtotal: null })
    expect(sheet.total).toBeNull()
    expect(sheet.partial).toBe(true)
  })

  it('mixed across lines: known line unaffected, total only sums complete lines', async () => {
    const offerId = await newOffer('L3-3 跨行混合：A 行有未知價、B 行全已知')
    await joinAt(bobCookie, 'Bob', offerId, Date.now() - 60_000, {
      itemText: 'A奶茶',
      qty: 1,
    })
    await joinAt(carolCookie, 'Carol', offerId, Date.now() - 30_000, {
      itemText: 'A奶茶',
      qty: 1,
      priceEst: 60,
    })
    await joinAt(daveCookie, 'Dave', offerId, Date.now() - 20_000, {
      itemText: 'B咖啡',
      qty: 1,
      priceEst: 30,
    })
    const sheet = await sheetOf(offerId)
    expect(lineOf(sheet, 'A奶茶')).toMatchObject({ qty: 2, subtotal: null })
    expect(lineOf(sheet, 'B咖啡')).toMatchObject({ qty: 1, subtotal: 30 })
    expect(sheet.total).toBe(30)
    expect(sheet.partial).toBe(true)
  })

  it('all prices known: subtotal and total sum normally', async () => {
    const offerId = await newOffer('L3-4 全部已知價格的正向對照')
    await joinAt(bobCookie, 'Bob', offerId, Date.now() - 60_000, {
      itemText: 'C飯糰',
      qty: 2,
      priceEst: 60,
    })
    await joinAt(carolCookie, 'Carol', offerId, Date.now() - 30_000, {
      itemText: 'C飯糰',
      qty: 1,
      priceEst: 60,
    })
    const sheet = await sheetOf(offerId)
    expect(lineOf(sheet, 'C飯糰')).toMatchObject({ qty: 3, subtotal: 180 })
    expect(sheet.total).toBe(180)
    expect(sheet.partial).toBe(false)
  })

  it('all prices unknown: total stays null, never 0', async () => {
    const offerId = await newOffer('L3-5 全部未知價格，不得宣稱總額 0')
    await joinAt(bobCookie, 'Bob', offerId, Date.now() - 60_000, {
      itemText: 'D麵',
      qty: 1,
    })
    await joinAt(carolCookie, 'Carol', offerId, Date.now() - 30_000, {
      itemText: 'D麵',
      qty: 2,
    })
    const sheet = await sheetOf(offerId)
    expect(lineOf(sheet, 'D麵')).toMatchObject({ qty: 3, subtotal: null })
    expect(sheet.total).toBeNull()
    expect(sheet.partial).toBe(true)
  })

  it('known zero price must not be treated as unknown', async () => {
    const offerId = await newOffer('L3-6 已知 0 元（友人招待）不應被當成未知')
    await joinAt(carolCookie, 'Carol', offerId, Date.now() - 30_000, {
      itemText: 'E紅茶',
      qty: 2,
      priceEst: 0,
    })
    const sheet = await sheetOf(offerId)
    expect(lineOf(sheet, 'E紅茶')).toMatchObject({ qty: 2, subtotal: 0 })
    expect(sheet.total).toBe(0)
    expect(sheet.partial).toBe(false)
  })
})

describe('posts: lab 入站驗證（只接受實驗室表存在的 id）', () => {
  it('發文到不存在的實驗室 id → 400 invalid_lab', async () => {
    const res = await call(aliceCookie, 'POST', '/api/posts', {
      kind: 'offer',
      body: '這篇要發到不存在的實驗室！',
      cutoffAt: Date.now() + 3_600_000,
      labId: 'lab-ghost',
    })
    expect(res.status).toBe(400)
    expect((await res.json<{ error: string }>()).error).toBe('invalid_lab')
  })

  it('用戶 labId fallback 指向不存在的實驗室 → 400 invalid_lab', async () => {
    await env.DB.prepare('UPDATE user SET labId = ? WHERE email = ?')
      .bind('lab-ghost', 'carol@example.edu')
      .run()
    const res = await call(carolCookie, 'POST', '/api/posts', {
      kind: 'request',
      body: '拜託幫我帶一杯咖啡，謝謝！',
    })
    expect(res.status).toBe(400)
    expect((await res.json<{ error: string }>()).error).toBe('invalid_lab')
    await env.DB.prepare('UPDATE user SET labId = ? WHERE email = ?')
      .bind('lab-104', 'carol@example.edu')
      .run()
  })

  it('feed 的 ?lab= 參數不在實驗室表 → 400 invalid_lab', async () => {
    const res = await call(bobCookie, 'GET', '/api/posts/feed?lab=lab-ghost')
    expect(res.status).toBe(400)
    expect((await res.json<{ error: string }>()).error).toBe('invalid_lab')
  })
})

describe('posts: claim 檢查截止', () => {
  it('cutoff 已過（status 仍為 open）不得挑代買人 → 409', async () => {
    const past = Date.now() - 10 * 60_000
    await env.DB.prepare(
      `INSERT INTO posts (id, kind, lab_id, author_id, body, lang, cutoff_at, status, created_at)
       VALUES ('p-claim-past', 'request', 'lab-104',
         (SELECT id FROM user WHERE email='bob@example.edu'),
         '截止已過的 request', 'zh-TW', ?, 'open', ?)`,
    )
      .bind(past, Date.now() - 3_600_000)
      .run()
    const alice = await firstRow<{ id: string }>(
      env.DB.prepare("SELECT id FROM user WHERE email='alice@example.edu'"),
      'alice 使用者列',
    )
    await env.DB.prepare(
      `INSERT INTO responses (id, post_id, user_id, kind, created_at)
       VALUES ('r-claim-past', 'p-claim-past', ?, 'help', ?)`,
    )
      .bind(alice.id, Date.now() - 60_000)
      .run()

    const claim = await call(bobCookie, 'POST', '/api/posts/p-claim-past/claim', {
      responderId: alice.id,
    })
    expect(claim.status).toBe(409)
    const still = await firstRow<{ status: string }>(
      env.DB.prepare("SELECT status FROM posts WHERE id='p-claim-past'"),
      'p-claim-past 貼文列',
    )
    expect(still.status).toBe('open')
  })

  it('已被 DO 寫成 expired 終態的 request 不得挑代買人 → 409（M1 統一終態）', async () => {
    const past = Date.now() - 10 * 60_000
    await env.DB.prepare(
      `INSERT INTO posts (id, kind, lab_id, author_id, body, lang, cutoff_at, status, created_at)
       VALUES ('p-claim-expired', 'request', 'lab-104',
         (SELECT id FROM user WHERE email='bob@example.edu'),
         '已寫入 expired 終態的 request', 'zh-TW', ?, 'expired', ?)`,
    )
      .bind(past, Date.now() - 3_600_000)
      .run()
    const alice = await firstRow<{ id: string }>(
      env.DB.prepare("SELECT id FROM user WHERE email='alice@example.edu'"),
      'alice 使用者列',
    )
    await env.DB.prepare(
      `INSERT INTO responses (id, post_id, user_id, kind, created_at)
       VALUES ('r-claim-expired', 'p-claim-expired', ?, 'help', ?)`,
    )
      .bind(alice.id, Date.now() - 60_000)
      .run()

    const claim = await call(bobCookie, 'POST', '/api/posts/p-claim-expired/claim', {
      responderId: alice.id,
    })
    expect(claim.status).toBe(409)

    // 過期終態下的举手也一律 410（與 help/join 的截止語意一致）。
    const help = await call(carolCookie, 'POST', '/api/posts/p-claim-expired/help')
    expect(help.status).toBe(410)

    const feed = await call(bobCookie, 'GET', '/api/posts/feed?lab=lab-104')
    const body = await feed.json<{ posts: { id: string; status: string }[] }>()
    expect(body.posts.find((x) => x.id === 'p-claim-expired')?.status).toBe('expired')
  })
})

describe('posts: leave 是訂單操作（R2：只看 order 狀態，不碰 legacy responses）', () => {
  it('對不存在的貼文 leave → 404', async () => {
    const res = await call(bobCookie, 'POST', '/api/posts/p-does-not-exist/leave')
    expect(res.status).toBe(404)
  })

  it('accepted 訂單退出 → 200、order 轉 cancelled、legacy responses 列保留（expand/contract）', async () => {
    const bob = await firstRow<{ id: string }>(
      env.DB.prepare("SELECT id FROM user WHERE email='bob@example.edu'"),
      'bob 使用者列',
    )
    await env.DB.prepare(
      `INSERT INTO posts (id, kind, lab_id, author_id, body, lang, status, created_at, closed_at)
       VALUES ('p-leave-closed', 'offer', 'lab-104',
         (SELECT id FROM user WHERE email='alice@example.edu'),
         '已結單的 offer', 'zh-TW', 'closed', ?, ?)`,
    )
      .bind(Date.now() - 3_600_000, Date.now() - 60_000)
      .run()
    await env.DB.prepare(
      `INSERT INTO orders (id, post_id, buyer_id, runner_id, item_text, qty, fee_amount, status, created_at, updated_at)
       VALUES ('o-leave-closed', 'p-leave-closed', ?,
         (SELECT author_id FROM posts WHERE id='p-leave-closed'), '咖啡', 1, 0, 'accepted', ?, ?)`,
    )
      .bind(bob.id, Date.now() - 60_000, Date.now() - 60_000)
      .run()
    await env.DB.prepare(
      `INSERT INTO responses (id, post_id, user_id, kind, item_text, qty, created_at)
       VALUES ('r-leave-closed', 'p-leave-closed', ?, 'join', '咖啡', 1, ?)`,
    )
      .bind(bob.id, Date.now() - 60_000)
      .run()

    const res = await call(bobCookie, 'POST', '/api/posts/p-leave-closed/leave')
    expect(res.status).toBe(200)
    const order = await firstRow<{ status: string }>(
      env.DB.prepare("SELECT status FROM orders WHERE id='o-leave-closed'"),
      'leave 後的訂單列',
    )
    expect(order.status).toBe('cancelled')
    const row = await env.DB.prepare(
      "SELECT id FROM responses WHERE id='r-leave-closed'",
    ).first()
    expect(row).toBeTruthy()
  })

  it('終態訂單（expired）不得再退出 → 409；無訂單者 leave 冪等 200、不建立任何列', async () => {
    const bob = await firstRow<{ id: string }>(
      env.DB.prepare("SELECT id FROM user WHERE email='bob@example.edu'"),
      'bob 使用者列',
    )
    await env.DB.prepare(
      `INSERT INTO posts (id, kind, lab_id, author_id, body, lang, cutoff_at, status, created_at)
       VALUES ('p-leave-expired', 'offer', 'lab-104',
         (SELECT id FROM user WHERE email='alice@example.edu'),
         '截止已過的 offer', 'zh-TW', ?, 'open', ?)`,
    )
      .bind(Date.now() - 10 * 60_000, Date.now() - 3_600_000)
      .run()
    await env.DB.prepare(
      `INSERT INTO orders (id, post_id, buyer_id, runner_id, qty, fee_amount, status, created_at, updated_at)
       VALUES ('o-leave-expired', 'p-leave-expired', ?,
         (SELECT author_id FROM posts WHERE id='p-leave-expired'), 1, 0, 'expired', ?, ?)`,
    )
      .bind(bob.id, Date.now() - 60_000, Date.now() - 60_000)
      .run()

    const res = await call(bobCookie, 'POST', '/api/posts/p-leave-expired/leave')
    expect(res.status).toBe(409)
    const order = await firstRow<{ status: string }>(
      env.DB.prepare("SELECT status FROM orders WHERE id='o-leave-expired'"),
      '終態訂單列',
    )
    expect(order.status).toBe('expired')

    // carol 在此團沒有訂單：leave 是 no-op（冪等），不會建立任何列
    const before = await env.DB
      .prepare("SELECT COUNT(*) AS n FROM orders WHERE post_id='p-leave-expired'")
      .first<{ n: number }>()
    const res2 = await call(carolCookie, 'POST', '/api/posts/p-leave-expired/leave')
    expect(res2.status).toBe(200)
    const after = await env.DB
      .prepare("SELECT COUNT(*) AS n FROM orders WHERE post_id='p-leave-expired'")
      .first<{ n: number }>()
    expect(after?.n).toBe(before?.n)
  })
})

describe('posts: 認領原子性（同一貼文只有一個代買人）', () => {
  const POST_ID = 'p-claim-race'
  let aliceId = ''
  let carolId = ''

  beforeAll(async () => {
    const users = await env.DB.prepare(
      "SELECT id, email FROM user WHERE email IN ('alice@example.edu','carol@example.edu')",
    ).all<{ id: string; email: string }>()
    aliceId = users.results.find((u) => u.email === 'alice@example.edu')!.id
    carolId = users.results.find((u) => u.email === 'carol@example.edu')!.id
    await env.DB.prepare(
      `INSERT INTO posts (id, kind, lab_id, author_id, body, lang, status, created_at)
       VALUES (?, 'request', 'lab-104',
         (SELECT id FROM user WHERE email='bob@example.edu'),
         '誰幫我買午餐（race 測試）', 'zh-TW', 'open', ?)`,
    ).bind(POST_ID, Date.now() - 3_600_000).run()
    for (const [rid, uid] of [['r-race-a', aliceId], ['r-race-c', carolId]] as const) {
      await env.DB.prepare(
        `INSERT INTO responses (id, post_id, user_id, kind, created_at)
         VALUES (?, ?, ?, 'help', ?)`,
      ).bind(rid, POST_ID, uid, Date.now() - 60_000).run()
    }
  })

  it('兩人同時 claim → 只有一個成功，posts 與 claims 指向同一人', async () => {
    const [ra, rc] = await Promise.all([
      call(bobCookie, 'POST', `/api/posts/${POST_ID}/claim`, { responderId: aliceId }),
      call(bobCookie, 'POST', `/api/posts/${POST_ID}/claim`, { responderId: carolId }),
    ])
    const oks = [ra, rc].filter((r) => r.status === 200)
    const fails = [ra, rc].filter((r) => r.status >= 400 && r.status < 500)
    expect(oks).toHaveLength(1)
    expect(fails).toHaveLength(1)
    expect((await fails[0].json<{ error: string }>()).error).toBe('invalid_state')

    const post = await firstRow<{ status: string }>(
      env.DB.prepare('SELECT status FROM posts WHERE id = ?').bind(POST_ID),
      'race 貼文的 status 列',
    )
    expect(post.status).toBe('claimed')
    const claims = await env.DB.prepare('SELECT responder_id FROM claims WHERE post_id = ?')
      .bind(POST_ID).all<{ responder_id: string }>()
    expect(claims.results).toHaveLength(1)
    const winnerId = oks[0] === ra ? aliceId : carolId
    expect(claims.results[0].responder_id).toBe(winnerId)
  })

  it('已被認領後換人 claim → 409，代買人不變', async () => {
    const claimsBefore = await firstRow<{ responder_id: string }>(
      env.DB.prepare('SELECT responder_id FROM claims WHERE post_id = ?').bind(POST_ID),
      'race 貼文的 claims 列',
    )
    const loserId = claimsBefore.responder_id === aliceId ? carolId : aliceId
    const res = await call(bobCookie, 'POST', `/api/posts/${POST_ID}/claim`, { responderId: loserId })
    expect(res.status).toBe(409)
    expect((await res.json<{ error: string }>()).error).toBe('invalid_state')
    const claimsAfter = await env.DB.prepare('SELECT responder_id FROM claims WHERE post_id = ?')
      .bind(POST_ID).all<{ responder_id: string }>()
    expect(claimsAfter.results).toHaveLength(1)
    expect(claimsAfter.results[0].responder_id).toBe(claimsBefore.responder_id)
  })

  it('同一作者、同一 responder 重複 claim → 冪等 ok:true，不產生第二列', async () => {
    const winner = await firstRow<{ responder_id: string }>(
      env.DB.prepare('SELECT responder_id FROM claims WHERE post_id = ?').bind(POST_ID),
      'race 貼文的 winner claims 列',
    )
    const res = await call(bobCookie, 'POST', `/api/posts/${POST_ID}/claim`, { responderId: winner.responder_id })
    expect(res.status).toBe(200)
    expect((await res.json<{ ok: boolean }>()).ok).toBe(true)
    const claims = await env.DB.prepare('SELECT responder_id FROM claims WHERE post_id = ?')
      .bind(POST_ID).all<{ responder_id: string }>()
    expect(claims.results).toHaveLength(1)
    expect(claims.results[0].responder_id).toBe(winner.responder_id)
  })
})

describe('posts: 明細端點回傳 claim（已選定代買人）', () => {
  type Detail = {
    post: { id: string }
    claim: { responder_id: string; responder_name: string; created_at: number } | null
  }

  it('未認領的貼文 → claim 為 null', async () => {
    const { id } = await createPost(aliceCookie, {
      kind: 'request',
      body: '沒人認領的測試貼文',
      lang: 'zh-TW',
    })
    expect(id).toBeTruthy()
    const res = await call(aliceCookie, 'GET', `/api/posts/${id}`)
    expect(res.status).toBe(200)
    const body = await res.json<Detail>()
    expect(body.claim).toBeNull()
  })

  it('claim 成功後明細回 responder_id / responder_name / created_at', async () => {
    // 沿用 race 測試的貼文：已被認領，贏家只有一位。
    const winner = await firstRow<{ responder_id: string }>(
      env.DB.prepare('SELECT responder_id FROM claims WHERE post_id = ?').bind('p-claim-race'),
      'p-claim-race 的 winner claims 列',
    )
    expect(winner).toBeTruthy()

    const res = await call(bobCookie, 'GET', '/api/posts/p-claim-race')
    expect(res.status).toBe(200)
    const body = await res.json<Detail>()
    expect(body.claim).not.toBeNull()
    expect(body.claim!.responder_id).toBe(winner.responder_id)
    const aliceRow = await firstRow<{ id: string }>(
      env.DB.prepare("SELECT id FROM user WHERE email='alice@example.edu'"),
      'alice 使用者列',
    )
    expect(body.claim!.responder_name).toBe(
      winner.responder_id === aliceRow.id ? 'Alice' : 'Carol',
    )
    expect(typeof body.claim!.created_at).toBe('number')
  })
})

describe('B4: map links are derived from place_id — legacy Google JSON is never displayed', () => {
  let postId = ''

  beforeAll(async () => {
    const alice = await firstRow<{ id: string }>(
      env.DB.prepare("SELECT id FROM user WHERE email='alice@example.edu'"),
      'alice 使用者列',
    )
    await env.DB.batch([
      env.DB
        .prepare(
          `INSERT INTO stores (id, canonical_name, aliases, place_id, map_meta, enriched_at, created_at)
           VALUES ('store-b4', 'B4 舊資料店', '[]', 'ChIJ-B4-PLACE-ID', ?, ?, ?)`,
        )
        .bind(
          '{"googleMapsUri":"https://legacy.example/should-never-show","businessStatus":"OPERATIONAL"}',
          Date.now(),
          Date.now(),
        ),
      env.DB
        .prepare(
          `INSERT INTO stores (id, canonical_name, aliases, created_at)
           VALUES ('store-b4-manual', 'B4 手動店', '[]', ?)`,
        )
        .bind(Date.now()),
    ])
    // direct inserts bypass the per-author rate limit; created_at is fresh
    // so the 2-day feed window includes them
    await env.DB.batch([
      env.DB
        .prepare(
          `INSERT INTO posts (id, kind, lab_id, author_id, body, lang, store_id, cutoff_at, status, created_at)
           VALUES ('p-b4-map', 'offer', 'lab-104', ?, 'B4 連結測試', 'zh-TW', 'store-b4', ?, 'open', ?)`,
        )
        .bind(alice.id, Date.now() + 3_600_000, Date.now()),
      env.DB
        .prepare(
          `INSERT INTO posts (id, kind, lab_id, author_id, body, lang, store_id, cutoff_at, status, created_at)
           VALUES ('p-b4-manual', 'offer', 'lab-104', ?, 'B4 手動店測試', 'zh-TW', 'store-b4-manual', ?, 'open', ?)`,
        )
        .bind(alice.id, Date.now() + 3_600_000, Date.now()),
    ])
    postId = 'p-b4-map'
  })

  type FeedItem = {
    id: string
    store_maps_uri?: string | null
    store_business_status?: unknown
    [k: string]: unknown
  }

  it('feed 的 store_maps_uri 由 place_id 生成，不出現舊 googleMapsUri／businessStatus', async () => {
    const res = await call(bobCookie, 'GET', '/api/posts/feed?lab=lab-104')
    expect(res.status).toBe(200)
    const body = await res.json<{ posts: FeedItem[] }>()
    const item = body.posts.find((p) => p.id === postId)
    expect(item).toBeTruthy()
    const uri = item!.store_maps_uri ?? ''
    const u = new URL(uri)
    expect(u.origin + u.pathname).toBe('https://www.google.com/maps/search/')
    expect(u.searchParams.get('query_place_id')).toBe('ChIJ-B4-PLACE-ID')
    expect(uri.includes('legacy.example')).toBe(false) // 舊非授權 JSON 不再展示
    // 舊顯示欄位不再由 read layer 輸出
    expect('store_business_status' in item!).toBe(false)
    // 手動選店的店（無 place_id）沒有連結，但仍正常呈現
    const manual = body.posts.find((p) => p.id === 'p-b4-manual')
    expect(manual).toBeTruthy()
    expect(manual!.store_maps_uri).toBeNull()
  })

  it('order-sheet 同樣只用 place_id 生成連結', async () => {
    const res = await call(bobCookie, 'GET', `/api/posts/${postId}/order-sheet`)
    expect(res.status).toBe(200)
    const body = await res.json<{ store_maps_uri: string | null }>()
    const u = new URL(body.store_maps_uri ?? '')
    expect(u.searchParams.get('query_place_id')).toBe('ChIJ-B4-PLACE-ID')
    expect((body.store_maps_uri ?? '').includes('legacy.example')).toBe(false)
  })
})
