import { env } from 'cloudflare:workers'
import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test'
import { beforeAll, describe, expect, it } from 'vitest'

import worker from '../worker/index.ts'
import { applyAppSchema } from './helpers/schema.ts'
import { seedSmtpTestConfig } from './helpers/auth.ts'

const BASE = 'http://foodwho.test'
const IncomingRequest = Request<unknown, IncomingRequestCfProperties>

let runnerCookie = ''
let buyer1Cookie = ''
let buyer2Cookie = ''
let strangerCookie = ''
let runnerId = ''
let buyer1Id = ''
let buyer2Id = ''

async function call(cookie: string, method: string, path: string, body?: unknown) {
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

async function login(email: string, name?: string): Promise<{ cookie: string; id: string }> {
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
  if (name) {
    await env.DB.prepare('UPDATE user SET name = ? WHERE id = ?').bind(name, user!.id).run()
  }
  return { cookie, id: user!.id }
}

async function insertOffer(id: string, authorId: string) {
  await env.DB.prepare(
    `INSERT INTO posts (id, kind, lab_id, author_id, body, lang, cutoff_at, status, created_at)
     VALUES (?, 'offer', NULL, ?, ?, 'zh-TW', ?, 'open', ?)`,
  )
    .bind(id, authorId, `清真順路團 ${id}`, Date.now() + 3_600_000, Date.now() - 60_000)
    .run()
}

beforeAll(async () => {
  await applyAppSchema()
  await seedSmtpTestConfig(env)
  const r = await login('runner-v2@example.com', 'Jueruili')
  const b1 = await login('buyer1-v2@example.com', 'RegChien')
  const b2 = await login('buyer2-v2@example.com', 'Alex')
  const s = await login('stranger-v2@example.com', 'Stranger')
  runnerCookie = r.cookie
  runnerId = r.id
  buyer1Cookie = b1.cookie
  buyer1Id = b1.id
  buyer2Cookie = b2.cookie
  buyer2Id = b2.id
  strangerCookie = s.cookie
})

describe('Bidirectional order progress & details', () => {
  it('buyer can complete & settle directly from buying while P0-1 anti-cancel stays enforced', async () => {
    const pid = 'v2-buyer-settle-from-buying'
    await insertOffer(pid, runnerId)
    const join = await call(buyer1Cookie, 'POST', `/api/posts/${pid}/join`, {
      itemText: '羊肉面加面',
      qty: 1,
    })
    expect(join.status).toBe(200)
    const oid = (await join.json<{ order_id: string }>()).order_id

    // Cannot settle from accepted
    const earlySettle = await call(buyer1Cookie, 'POST', `/api/orders/${oid}/transitions`, {
      action: 'settle',
    })
    expect(earlySettle.status).toBe(409)

    // Runner enters buying
    const buying = await call(runnerCookie, 'POST', `/api/orders/${oid}/transitions`, {
      action: 'start_buying',
      detail: '排隊點餐中',
    })
    expect(buying.status).toBe(200)

    // P0-1: buyer still cannot cancel during buying
    const badCancel = await call(buyer1Cookie, 'POST', `/api/orders/${oid}/transitions`, {
      action: 'cancel',
    })
    expect(badCancel.status).toBe(409)

    // Buyer can settle directly from buying with optional actual price & note
    const settle = await call(buyer1Cookie, 'POST', `/api/orders/${oid}/transitions`, {
      action: 'settle',
      mealPriceActual: 130,
      detail: '已面交取餐並付款完成',
    })
    expect(settle.status).toBe(200)

    const mine = await (
      await call(buyer1Cookie, 'GET', '/api/orders/mine')
    ).json<{
      buyer: {
        order: { id: string; status: string; meal_price_actual: number | null }
        latest_detail: { detail: string | null; actor_name: string | null } | null
        events: { type: string; actor_name: string | null; data: { detail?: string } | null }[]
      }[]
    }>()
    const row = mine.buyer.find((x) => x.order.id === oid)!
    expect(row.order.status).toBe('settled')
    expect(row.order.meal_price_actual).toBe(130)
    expect(row.latest_detail?.detail).toBe('已面交取餐並付款完成')
    expect(row.latest_detail?.actor_name).toBeTruthy()
    expect(row.events.some((e) => e.type === 'settle' && e.data?.detail === '已面交取餐並付款完成')).toBe(true)

    // Regression: order-sheet MUST stay synced with settled orders and show updated actual price
    const sheetBuyer = await (
      await call(buyer1Cookie, 'GET', `/api/posts/${pid}/order-sheet`)
    ).json<{ lines: { item: string | null; qty: number; buyers: { price_est: number | null }[] }[] }>()
    expect(sheetBuyer.lines).toHaveLength(1)
    expect(sheetBuyer.lines[0].item).toBe('羊肉面加面')
    expect(sheetBuyer.lines[0].qty).toBe(1)
    expect(sheetBuyer.lines[0].buyers[0].price_est).toBe(130)

    const sheetHost = await (
      await call(runnerCookie, 'GET', `/api/posts/${pid}/order-sheet`)
    ).json<{ lines: { item: string | null; qty: number }[]; total: number | null }>()
    expect(sheetHost.lines).toHaveLength(1)
    expect(sheetHost.total).toBe(130)
  })

  it('runner can jump forward accepted -> arrived with location/ETA/detail and post standalone progress updates', async () => {
    const pid = 'v2-runner-jump-and-progress'
    await insertOffer(pid, runnerId)
    const join = await call(buyer1Cookie, 'POST', `/api/posts/${pid}/join`, {
      itemText: '乾拌麵',
      qty: 1,
    })
    const oid = (await join.json<{ order_id: string }>()).order_id

    // Empty standalone progress is rejected with 400
    const emptyProg = await call(runnerCookie, 'POST', `/api/orders/${oid}/progress`, {})
    expect(emptyProg.status).toBe(400)

    // Stranger cannot post progress
    const strangerProg = await call(strangerCookie, 'POST', `/api/orders/${oid}/progress`, {
      detail: 'hi',
    })
    expect(strangerProg.status).toBe(403)

    // Runner jumps directly from accepted -> arrived with full metadata
    const etaAt = Date.now() + 10 * 60_000
    const jump = await call(runnerCookie, 'POST', `/api/orders/${oid}/transitions`, {
      action: 'arrived',
      mealPriceActual: 95,
      pickupLocation: '管院一樓門口',
      etaAt,
      detail: '已到門口，餐點在塑膠袋裡',
    })
    expect(jump.status).toBe(200)

    // Buyer adds a standalone progress note without changing status
    const noteRes = await call(buyer1Cookie, 'POST', `/api/orders/${oid}/progress`, {
      detail: '馬上從三樓下來拿！',
    })
    expect(noteRes.status).toBe(200)

    const mine = await (
      await call(buyer1Cookie, 'GET', '/api/orders/mine')
    ).json<{
      buyer: {
        order: { id: string; status: string; meal_price_actual: number | null }
        latest_detail: {
          detail: string | null
          pickup_location: string | null
          eta_at: number | null
        } | null
        events: { type: string }[]
      }[]
    }>()
    const row = mine.buyer.find((x) => x.order.id === oid)!
    expect(row.order.status).toBe('at_pickup')
    expect(row.order.meal_price_actual).toBe(95)
    expect(row.latest_detail?.detail).toBe('馬上從三樓下來拿！')
    expect(row.events.some((e) => e.type === 'progress_update')).toBe(true)
  })

  it('runner batch-progress updates multiple active orders on the same group run at once', async () => {
    const pid = 'v2-batch-offer'
    await insertOffer(pid, runnerId)
    const j1 = await (
      await call(buyer1Cookie, 'POST', `/api/posts/${pid}/join`, { itemText: '紅茶', qty: 1 })
    ).json<{ order_id: string }>()
    const j2 = await (
      await call(buyer2Cookie, 'POST', `/api/posts/${pid}/join`, { itemText: '綠茶', qty: 1 })
    ).json<{ order_id: string }>()

    // Non-runner cannot batch update
    const forbidden = await call(buyer1Cookie, 'POST', `/api/orders/post/${pid}/batch-progress`, {
      action: 'arrived',
      pickupLocation: '圖書館門口',
    })
    expect(forbidden.status).toBe(404)

    // Runner batch-jumps both orders directly to arrived
    const batch = await call(runnerCookie, 'POST', `/api/orders/post/${pid}/batch-progress`, {
      action: 'arrived',
      pickupLocation: '圖書館大廳',
      detail: '全部買好送到圖書館了！',
    })
    expect(batch.status).toBe(200)
    const body = await batch.json<{ updated: number; total: number }>()
    expect(body.updated).toBe(2)
    expect(body.total).toBe(2)

    const b1Mine = await (await call(buyer1Cookie, 'GET', '/api/orders/mine')).json<{
      buyer: { order: { id: string; status: string }; latest_detail: { pickup_location: string | null } | null }[]
    }>()
    const b2Mine = await (await call(buyer2Cookie, 'GET', '/api/orders/mine')).json<{
      buyer: { order: { id: string; status: string }; latest_detail: { pickup_location: string | null } | null }[]
    }>()
    expect(b1Mine.buyer.find((x) => x.order.id === j1.order_id)?.order.status).toBe('at_pickup')
    expect(b2Mine.buyer.find((x) => x.order.id === j2.order_id)?.order.status).toBe('at_pickup')
    expect(b1Mine.buyer.find((x) => x.order.id === j1.order_id)?.latest_detail?.pickup_location).toBe('圖書館大廳')
  })
})

describe('Complete mutual review & campus reputation system', () => {
  it('supports mutual reviews, instant notifications, 24h edit window, rich reputation stats & privacy-safe post author endpoint', async () => {
    const pid = 'v2-review-flow'
    await insertOffer(pid, runnerId)
    const join = await call(buyer1Cookie, 'POST', `/api/posts/${pid}/join`, {
      itemText: '雞腿便當',
      qty: 1,
    })
    const oid = (await join.json<{ order_id: string }>()).order_id

    // Advance to settled
    await call(runnerCookie, 'POST', `/api/orders/${oid}/transitions`, { action: 'start_buying' })
    await call(buyer1Cookie, 'POST', `/api/orders/${oid}/transitions`, { action: 'settle' })

    // Buyer rates runner (5 stars + tags + comment)
    const rev1 = await call(buyer1Cookie, 'POST', `/api/reviews/orders/${oid}`, {
      score: 5,
      tags: ['punctual', 'friendly'],
      comment: '超快又熱騰騰！',
    })
    expect(rev1.status).toBe(201)

    // Runner received an instant new_review notification
    const notifRes = await call(runnerCookie, 'GET', '/api/notifications')
    const notifBody = await notifRes.json<{
      notifications: { kind: string; payload: string }[]
    }>()
    const revNotif = notifBody.notifications.find((n) => n.kind === 'new_review')
    expect(revNotif).toBeTruthy()
    expect(JSON.parse(revNotif!.payload)).toMatchObject({
      score: 5,
      preview: '超快又熱騰騰！',
    })

    // Runner rates buyer back
    const rev2 = await call(runnerCookie, 'POST', `/api/reviews/orders/${oid}`, {
      score: 5,
      tags: ['prompt_pickup', 'fast_pay'],
      comment: '取餐很準時',
    })
    expect(rev2.status).toBe(201)

    // Both reviews are visible on GET /api/orders/mine with editable flag
    const mine = await (await call(buyer1Cookie, 'GET', '/api/orders/mine')).json<{
      buyer: {
        order: { id: string }
        my_review: { score: number; tags: string[]; editable: boolean } | null
        counterparty_review: { score: number; rater_name: string; tags: string[] } | null
      }[]
    }>()
    const row = mine.buyer.find((x) => x.order.id === oid)!
    expect(row.my_review).toMatchObject({
      score: 5,
      tags: ['punctual', 'friendly'],
      editable: true,
    })
    expect(row.counterparty_review?.score).toBe(5)
    expect(row.counterparty_review?.tags).toEqual(['prompt_pickup', 'fast_pay'])

    // Edit review within 24h succeeds
    const editOk = await call(buyer1Cookie, 'PATCH', `/api/reviews/orders/${oid}`, {
      score: 4,
      tags: ['punctual', 'helpful'],
      comment: '修改後補充：袋子包得很用心',
    })
    expect(editOk.status).toBe(200)

    // Backdate created_at > 24h -> edit rejected with 409 edit_window_expired
    await env.DB.prepare('UPDATE reviews SET created_at = ? WHERE order_id = ? AND rater_id = ?')
      .bind(Date.now() - 25 * 3_600_000, oid, buyer1Id)
      .run()
    const editLate = await call(buyer1Cookie, 'PATCH', `/api/reviews/orders/${oid}`, {
      score: 3,
    })
    expect(editLate.status).toBe(409)
    expect((await editLate.json<{ error: string }>()).error).toBe('edit_window_expired')

    // Reputation endpoint returns rich breakdown + completed counts + topTags
    const repRes = await call('', 'GET', `/api/reviews/users/${runnerId}/reputation`)
    expect(repRes.status).toBe(200)
    const rep = await repRes.json<{
      userName: string | null
      avgScore: number | null
      reviewCount: number
      completedAsRunner: number
      completedAsBuyer: number
      scoreBreakdown: Record<string, number>
      topTags: { tag: string; count: number }[]
    }>()
    expect(rep.reviewCount).toBeGreaterThanOrEqual(1)
    expect(rep.completedAsRunner).toBeGreaterThanOrEqual(2)
    expect(rep.scoreBreakdown['4']).toBeGreaterThanOrEqual(1)
    expect(rep.topTags.some((x) => x.tag === 'punctual')).toBe(true)

    // Reviews list includes ratee_role
    const revList = await (await call('', 'GET', `/api/reviews/users/${buyer1Id}`)).json<{
      reviews: { ratee_role: string | null; score: number }[]
    }>()
    expect(revList.reviews.some((r) => r.ratee_role === 'buyer' && r.score === 5)).toBe(true)

    // Privacy-safe post author reputation endpoint works anonymously and never leaks userId
    const pubAuthor = await call('', 'GET', `/api/reviews/posts/${pid}/author`)
    expect(pubAuthor.status).toBe(200)
    const pubData = await pubAuthor.json<{
      reputation: Record<string, unknown>
      reviews: unknown[]
    }>()
    expect(pubData.reputation).not.toHaveProperty('userId')
    expect(Number(pubData.reputation.reviewCount)).toBeGreaterThanOrEqual(1)
    expect(pubData.reviews.length).toBeGreaterThanOrEqual(1)

    // Feed endpoint includes author_reputation on posts
    const feed = await (await call('', 'GET', '/api/posts/feed')).json<{
      posts: { id: string; author_reputation?: { avgScore: number | null; reviewCount: number } }[]
    }>()
    const feedPost = feed.posts.find((p) => p.id === pid)
    expect(feedPost?.author_reputation?.reviewCount).toBeGreaterThanOrEqual(1)
    expect(feedPost?.author_reputation?.avgScore).toBe(4)

    // Ensure buyer2Id is referenced cleanly (no unused variable warning)
    expect(buyer2Id).toBeTruthy()
  })
})
