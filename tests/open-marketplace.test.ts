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

// R1 open-marketplace contract: community (lab) tags become OPTIONAL,
// browsing is anonymous-capable, coarse areas + user pickup points power
// the explore filter, and magic-link emails are rate-limited to protect
// the Resend Free daily quota. No real mail is ever sent here (the SMTP
// row is the tests/helpers/auth.ts stand-in).

const BASE = 'http://foodwho.test'
const IncomingRequest = Request<unknown, IncomingRequestCfProperties>

let annaCookie = ''
let benCookie = ''
let annaId = ''
let benId = ''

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

async function login(email: string): Promise<{ cookie: string; id: string }> {
  const start = await call('', 'POST', '/api/auth/sign-in/magic-link', {
    email,
    callbackURL: '/',
  })
  if (start.status !== 200) throw new Error(`sign-in failed: ${start.status}`)
  const row = await env.DB.prepare(
    `SELECT identifier FROM verification WHERE identifier LIKE 'magic-link:%' ORDER BY createdAt DESC LIMIT 1`,
  ).first<{ identifier: string }>()
  const token = row!.identifier.slice('magic-link:'.length)
  const verify = await call('', 'GET', `/api/auth/magic-link/verify?token=${token}`)
  const cookie = verify.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ')
  const user = await env.DB.prepare('SELECT id FROM user WHERE email = ?')
    .bind(email)
    .first<{ id: string }>()
  return { cookie, id: user!.id }
}

// Business rule: one post per author per 2 minutes. Tests create several
// posts, so every post is backdated right away (same convention as
// tests/posts.test.ts createPost).
async function createPost(cookie: string, body: Record<string, unknown>) {
  const res = await call(cookie, 'POST', '/api/posts', body)
  if (res.status !== 201) return { id: '', res }
  const { id } = await res.json<{ id: string }>()
  await env.DB.prepare('UPDATE posts SET created_at = ? WHERE id = ?')
    .bind(Date.now() - 3_600_000, id)
    .run()
  return { id, res }
}

let sharedNoLabPostId = ''

beforeAll(async () => {
  await applyAppSchema()
  await seedSmtpTestConfig(env)
  await env.DB.prepare('INSERT OR IGNORE INTO labs (id, name, created_at) VALUES (?, ?, ?)')
    .bind('lab-104', 'Lab 104', Date.now())
    .run()
  const a = await login('anna@example.test')
  const b = await login('ben@example.test')
  annaCookie = a.cookie
  benCookie = b.cookie
  annaId = a.id
  benId = b.id
  await call(annaCookie, 'PATCH', '/api/me', { name: 'Anna' })
  await call(benCookie, 'PATCH', '/api/me', { name: 'Ben' })
})

describe('r1 schema (0008): community is optional at the DDL level', () => {
  it('posts.lab_id accepts NULL and child rows still reference the rebuilt table', async () => {
    const id = crypto.randomUUID()
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO posts (id, kind, lab_id, author_id, body, lang, created_at)
         VALUES (?, 'request', NULL, ?, '無社群標籤的貼文', 'zh-TW', ?)`,
      ).bind(id, annaId, Date.now() - 3_600_000),
      env.DB.prepare(
        `INSERT INTO responses (id, post_id, user_id, kind, created_at)
         VALUES (?, ?, ?, 'help', ?)`,
      ).bind(crypto.randomUUID(), id, benId, Date.now()),
    ])
    const post = await firstRow(
      env.DB.prepare('SELECT id, lab_id FROM posts WHERE id = ?').bind(id),
      'the community-less post',
    )
    expect(post.lab_id).toBeNull()
    const child = await firstRow(
      env.DB.prepare('SELECT COUNT(*) AS n FROM responses WHERE post_id = ?').bind(id),
      'the child response',
    )
    expect(Number(child.n)).toBe(1)
  })

  it('the community FK survived the rebuild: a ghost lab is still rejected', async () => {
    await expect(
      env.DB.prepare(
        `INSERT INTO posts (id, kind, lab_id, author_id, body, lang, created_at)
         VALUES (?, 'request', 'lab-ghost', ?, 'x', 'zh-TW', 1)`,
      )
        .bind(crypto.randomUUID(), annaId)
        .run(),
    ).rejects.toThrow()
  })
})

describe('r1 posts: publish without a community, with area/pickup/fee', () => {
  it('explicit labId:null posts with no community → 201', async () => {
    const { id, res } = await createPost(annaCookie, {
      kind: 'offer',
      body: '我要去公館那買午餐，誰要＋1？（沒有社群標籤）',
      cutoffAt: Date.now() + 2 * 3_600_000,
      labId: null,
      area: '公館',
      feeOffered: null,
    })
    expect(res.status).toBe(201)
    sharedNoLabPostId = id
    const row = await firstRow(
      env.DB.prepare('SELECT lab_id, area FROM posts WHERE id = ?').bind(id),
      'the community-less post',
    )
    expect(row.lab_id).toBeNull()
    expect(row.area).toBe('公館')
  })

  it('a request can carry a self-set errand fee incl. 0 (D3)', async () => {
    const a = await createPost(benCookie, {
      kind: 'request',
      body: '拜託幫我帶一杯手沖咖啡，感謝！',
      labId: null,
      area: '公館',
      feeOffered: 50,
    })
    expect(a.res.status).toBe(201)
    const b = await createPost(benCookie, {
      kind: 'request',
      body: '順便幫我帶瓶水就好，謝謝！',
      labId: null,
      area: '公館',
      feeOffered: 0,
    })
    expect(b.res.status).toBe(201)
    const rows = await env.DB.prepare('SELECT fee_offered FROM posts WHERE id IN (?, ?)')
      .bind(a.id, b.id)
      .all<{ fee_offered: number }>()
    expect(rows.results.map((r) => r.fee_offered).sort((x, y) => x - y)).toEqual([0, 50])
  })

  it('offers also support errand fee (default 0), editing feeOffered, and snapshotting into joined orders', async () => {
    const defOffer = await createPost(annaCookie, {
      kind: 'offer',
      body: '下山買五十嵐，不收跑腿費預設 0 元！',
      cutoffAt: Date.now() + 2 * 3_600_000,
      labId: null,
    })
    expect(defOffer.res.status).toBe(201)
    const defRow = await firstRow(
      env.DB.prepare('SELECT fee_offered FROM posts WHERE id = ?').bind(defOffer.id),
      'default offer fee',
    )
    expect(defRow.fee_offered).toBe(0)

    const paidOffer = await createPost(annaCookie, {
      kind: 'offer',
      body: '騎車去埔里市區買雞排，酌收一點油錢！',
      cutoffAt: Date.now() + 2 * 3_600_000,
      labId: null,
      feeOffered: 25,
    })
    expect(paidOffer.res.status).toBe(201)

    // Author can edit offer feeOffered from 25 -> 15
    const patchRes = await call(annaCookie, 'PATCH', `/api/posts/${paidOffer.id}`, {
      feeOffered: 15,
    })
    expect(patchRes.status).toBe(200)
    const updatedRow = await firstRow(
      env.DB.prepare('SELECT fee_offered FROM posts WHERE id = ?').bind(paidOffer.id),
      'edited offer fee',
    )
    expect(updatedRow.fee_offered).toBe(15)

    // Buyer joining snapshots fee_amount = 15 onto the order
    const joinRes = await call(benCookie, 'POST', `/api/posts/${paidOffer.id}/join`, {
      itemText: '香雞排小辣',
      qty: 1,
    })
    expect(joinRes.status).toBe(200)
    const ordRow = await firstRow(
      env.DB.prepare('SELECT fee_amount FROM orders WHERE post_id = ?').bind(paidOffer.id),
      'joined order fee snapshot',
    )
    expect(ordRow.fee_amount).toBe(15)
  })

  it('unknown pickup point → 400; someone else\'s private point → 403', async () => {
    const ghost = await call(annaCookie, 'POST', '/api/posts', {
      kind: 'offer',
      body: '測試不存在的取貨點應該要失敗！',
      cutoffAt: Date.now() + 2 * 3_600_000,
      labId: null,
      pickupPointId: 'pp-does-not-exist',
    })
    expect(ghost.status).toBe(400)

    const pp = await call(annaCookie, 'POST', '/api/pickup-points', {
      name: '公館大廳（Anna 私人）',
      area: '公館',
    })
    expect(pp.status).toBe(201)
    const ppId = (await pp.json<{ id: string }>()).id
    const res = await call(benCookie, 'POST', '/api/posts', {
      kind: 'offer',
      body: '借用別人的私人取貨點應該被拒絕！',
      cutoffAt: Date.now() + 2 * 3_600_000,
      labId: null,
      pickupPointId: ppId,
    })
    expect(res.status).toBe(403)
  })

  it('the owner can use their own point and the post inherits its area', async () => {
    const points = await call(annaCookie, 'GET', '/api/pickup-points')
    expect(points.status).toBe(200)
    const mine = (await points.json<{ pickupPoints: { id: string }[] }>()).pickupPoints
    const ppId = mine[0]!.id
    const own = await createPost(annaCookie, {
      kind: 'offer',
      body: '在自己的取貨點交貨，地區會自動帶入。',
      cutoffAt: Date.now() + 2 * 3_600_000,
      labId: null,
      pickupPointId: ppId,
    })
    expect(own.res.status).toBe(201)
    const row = await firstRow(
      env.DB.prepare('SELECT area, pickup_point_id FROM posts WHERE id = ?').bind(own.id),
      'the pickup-linked post',
    )
    expect(row.area).toBe('公館')
    expect(row.pickup_point_id).toBe(ppId)
  })
})

describe('r1 feed: anonymous browsing + area/community filters, no PII leak', () => {
  it('anonymous GET /feed sees community-less posts (open marketplace)', async () => {
    const res = await call('', 'GET', '/api/posts/feed')
    expect(res.status).toBe(200)
    const { posts } = await res.json<{ posts: { id: string }[] }>()
    expect(posts.some((p) => p.id === sharedNoLabPostId)).toBe(true)
  })

  it('area filter only returns posts of that coarse area', async () => {
    const res = await call('', 'GET', '/api/posts/feed?area=公館')
    expect(res.status).toBe(200)
    const { posts } = await res.json<{ posts: { area: string | null }[] }>()
    expect(posts.length).toBeGreaterThan(0)
    expect(posts.every((p) => p.area === '公館')).toBe(true)
    const none = await call('', 'GET', '/api/posts/feed?area=' + encodeURIComponent('不存在區'))
    expect(((await none.json<{ posts: unknown[] }>()).posts).length).toBe(0)
  })

  it('?lab= keeps the old lab-scoped behaviour and still validates ghosts', async () => {
    const ok = await call('', 'GET', '/api/posts/feed?lab=lab-104')
    expect(ok.status).toBe(200)
    const ghost = await call('', 'GET', '/api/posts/feed?lab=lab-ghost')
    expect(ghost.status).toBe(400)
  })

  it('anonymous writes are rejected (only GET/HEAD are public)', async () => {
    const post = await call('', 'POST', '/api/posts', {
      kind: 'request',
      labId: null,
      body: '匿名不能發文',
      lang: 'zh-TW',
    })
    expect(post.status).toBe(401)
    const patch = await call('', 'PATCH', `/api/posts/${sharedNoLabPostId}`, { body: 'x' })
    expect(patch.status).toBe(401)
  })

  it('public feed responses never contain email addresses', async () => {
    const res = await call('', 'GET', '/api/posts/feed')
    const text = JSON.stringify(await res.json())
    expect(text).not.toContain('@example.test')
    expect(text).not.toContain('anna@example')
  })

  it('GET /api/posts/areas lists coarse areas with counts (anonymous)', async () => {
    const res = await call('', 'GET', '/api/posts/areas')
    expect(res.status).toBe(200)
    const { areas } = await res.json<{ areas: { area: string; posts: number }[] }>()
    expect(areas.some((a) => a.area === '公館' && a.posts >= 1)).toBe(true)
  })
})

describe('r1 scheduling: community-less posts still reach terminal states', () => {
  it('a lab_id NULL post with a past cutoff is expired via the open-marketplace DO channel', async () => {
    const past = Date.now() - 60_000
    await env.DB.prepare(
      `INSERT INTO posts (id, kind, lab_id, author_id, body, lang, cutoff_at, status, created_at, area)
       VALUES ('p-open-exp', 'request', NULL, ?,
               '無社群標籤、已過截止', 'zh-TW', ?, 'open', ?, '公館')`,
    )
      .bind(annaId, past, Date.now() - 3_600_000)
      .run()

    // the DO scans D1 globally; the channel name only drives scheduling
    const stub = env.FEED_CHANNELS.get(env.FEED_CHANNELS.idFromName('open-marketplace'))
    const out = await stub.fetch(new Request('http://do/process-due'))
    expect(out.status).toBe(200)

    const row = await env.DB.prepare('SELECT status FROM posts WHERE id = ?').bind('p-open-exp').first<{ status: string }>()
    expect(row?.status).toBe('expired')
  })
})

describe('r1 pickup points: ownership + visibility', () => {
  let ppId = ''
  it('owner sees their private point; others do not', async () => {
    const mine = await call(annaCookie, 'GET', '/api/pickup-points')
    expect(mine.status).toBe(200)
    const list = (await mine.json<{ pickupPoints: { id: string }[] }>()).pickupPoints
    ppId = list[0]!.id
    expect(ppId).not.toBe('')
    const theirs = await call(benCookie, 'GET', '/api/pickup-points')
    const other = (await theirs.json<{ pickupPoints: { id: string }[] }>()).pickupPoints
    expect(other.some((p) => p.id === ppId)).toBe(false)
  })

  it('only the owner can patch; public exposure stays minimal; archiving is soft', async () => {
    const denied = await call(benCookie, 'PATCH', `/api/pickup-points/${ppId}`, {
      visibility: 'public',
    })
    expect(denied.status).toBe(403)
    const pub = await call(annaCookie, 'PATCH', `/api/pickup-points/${ppId}`, {
      visibility: 'public',
    })
    expect(pub.status).toBe(200)
    const theirs = await call(benCookie, 'GET', '/api/pickup-points')
    const seen = (await theirs.json<{ pickupPoints: Record<string, unknown>[] }>()).pickupPoints.find(
      (p) => p.id === ppId,
    )
    expect(seen?.visibility).toBe('public')
    // Public exposure is minimal: no owner email anywhere in the payload.
    expect(JSON.stringify(seen)).not.toContain('@example.test')
    const arch = await call(annaCookie, 'PATCH', `/api/pickup-points/${ppId}`, { archived: true })
    expect(arch.status).toBe(200)
    const after = await call(benCookie, 'GET', '/api/pickup-points')
    expect(
      (await after.json<{ pickupPoints: { id: string }[] }>()).pickupPoints.some(
        (p) => p.id === ppId,
      ),
    ).toBe(false)
    // Archived points can no longer be referenced by new posts.
    const useArchived = await call(annaCookie, 'POST', '/api/posts', {
      kind: 'offer',
      body: '已停用的取貨點不能再被選取！',
      cutoffAt: Date.now() + 2 * 3_600_000,
      labId: null,
      pickupPointId: ppId,
    })
    expect(useArchived.status).toBe(400)
  })
})

describe('r1 me/prefs: default browsing area', () => {
  it('GET /api/me returns prefs, PATCH round-trips defaultArea', async () => {
    const before = await call(annaCookie, 'GET', '/api/me')
    expect(before.status).toBe(200)
    expect(
      (await before.json<{ prefs: { defaultArea: string | null } }>()).prefs.defaultArea,
    ).toBeNull()
    const patch = await call(annaCookie, 'PATCH', '/api/me', { defaultArea: '公館' })
    expect(patch.status).toBe(200)
    const after = await call(annaCookie, 'GET', '/api/me')
    expect((await after.json<{ prefs: { defaultArea: string | null } }>()).prefs.defaultArea).toBe(
      '公館',
    )
    const clear = await call(annaCookie, 'PATCH', '/api/me', { defaultArea: null })
    expect(clear.status).toBe(200)
    const cleared = await call(annaCookie, 'GET', '/api/me')
    expect(
      (await cleared.json<{ prefs: { defaultArea: string | null } }>()).prefs.defaultArea,
    ).toBeNull()
  })
})

describe('r1 magic-link rate limiting (Resend Free quota guard)', () => {
  it('per-email hourly cap: 6th request in the hour → 429 EMAIL_RATE_LIMITED', async () => {
    const email = `hammer-${Date.now()}@example.test`
    let last: Response | null = null
    for (let i = 0; i < 6; i++) {
      last = await call('', 'POST', '/api/auth/sign-in/magic-link', { email, callbackURL: '/' })
    }
    expect(last!.status).toBe(429)
    expect((await last!.json<{ code: string }>()).code).toBe('EMAIL_RATE_LIMITED')
  })

  it('a different email is not affected by the first one being capped', async () => {
    const email = `fresh-${Date.now()}@example.test`
    const res = await call('', 'POST', '/api/auth/sign-in/magic-link', { email, callbackURL: '/' })
    expect(res.status).toBe(200)
  })

  it('per-IP hourly cap: same IP across fresh emails caps at 10', async () => {
    const ip = '198.51.100.77'
    let last: Response | null = null
    for (let i = 0; i < 11; i++) {
      last = await call('', 'POST', '/api/auth/sign-in/magic-link',
        { email: `ipcap-${i}-${Date.now()}@example.test`, callbackURL: '/' },
        { 'cf-connecting-ip': ip })
    }
    expect(last!.status).toBe(429)
    expect((await last!.json<{ code: string }>()).code).toBe('EMAIL_RATE_LIMITED')
  })

  it('fails open when the bucket table is unavailable (quota guard, not a security boundary)', async () => {
    const probe = await env.DB.prepare('SELECT 1 AS ok').all()
    expect(probe.results.length).toBe(1) // D1 reachable
    try {
      await env.DB.batch([env.DB.prepare('DROP TABLE rate_limit_bucket')])
    } catch {
      /* the point is that the bucket store is unavailable afterwards */
    }
    const res = await call('', 'POST', '/api/auth/sign-in/magic-link', {
      email: `failopen-${Date.now()}@example.test`,
      callbackURL: '/',
    })
    // the request is NOT blocked as rate-limited even though counting failed
    expect(res.status).toBe(200)
  })
})
