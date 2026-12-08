import { env } from 'cloudflare:workers'
import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test'
import { beforeAll, describe, expect, it } from 'vitest'

import worker from '../worker/index.ts'
import { extractDraft, extractHeuristics } from '../worker/ai/extract.ts'
import { encodeQrMatrix } from '../src/lib/qr.ts'
import { applyAppSchema } from './helpers/schema.ts'
import { seedSmtpTestConfig } from './helpers/auth.ts'

const BASE = 'http://foodwho.test'
const IncomingRequest = Request<unknown, IncomingRequestCfProperties>

let aliceCookie = ''
let bobCookie = ''
let offerId = ''
let requestId = ''

async function call(
  cookie: string,
  method: string,
  path: string,
  body?: unknown,
) {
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
  return verify.headers
    .getSetCookie()
    .map((c) => c.split(';')[0])
    .join('; ')
}

beforeAll(async () => {
  await applyAppSchema()
  await seedSmtpTestConfig(env)

  aliceCookie = await login('share-alice@example.test')
  bobCookie = await login('share-bob@example.test')
  await call(aliceCookie, 'PATCH', '/api/me', { name: '小明' })
  await call(bobCookie, 'PATCH', '/api/me', { name: '小美' })

  await env.DB.prepare(
    'INSERT INTO stores (id, canonical_name, aliases, created_at) VALUES (?, ?, ?, ?)',
  )
    .bind('store-50lan', '50嵐 埔里店', JSON.stringify(['50嵐', '五十嵐']), Date.now())
    .run()

  // Private pickup point (must NEVER leak in OG / anonymous preview)
  const privPp = await call(aliceCookie, 'POST', '/api/pickup-points', {
    name: '秘密宿舍房號999',
    area: '暨大校園',
    visibility: 'private',
  })
  const privPpId = (await privPp.json<{ id: string }>()).id

  // Public pickup point (safe to display)
  const pubPp = await call(bobCookie, 'POST', '/api/pickup-points', {
    name: '管院一樓大廳',
    area: '暨大校園',
    visibility: 'public',
  })
  const pubPpId = (await pubPp.json<{ id: string }>()).id

  // Create offer with store, private pickup point, structured items, and capacity
  const cutoffAt = Date.now() + 2 * 3600_000
  const createdOffer = await call(aliceCookie, 'POST', '/api/posts', {
    kind: 'offer',
    body: '12:15 我要去 50嵐 買飲料，大家快 +1！<script>alert(1)</script>',
    cutoffAt,
    storeId: 'store-50lan',
    area: '暨大校園',
    pickupPointId: privPpId,
    capacity: 5,
    items: [
      { name: '四季春珍波椰', qty: 1, note: 'author-secret-note' },
      { name: '波霸奶茶', qty: 1 },
    ],
  })
  expect(createdOffer.status).toBe(201)
  offerId = (await createdOffer.json<{ id: string }>()).id

  // Bob joins with a personal note & price estimate (must NEVER leak in OG)
  const joined = await call(bobCookie, 'POST', `/api/posts/${offerId}/join`, {
    itemText: '珍珠綠茶',
    qty: 1,
    note: 'bob-super-private-note-777',
    priceEst: 55,
  })
  expect(joined.status).toBe(200)

  // Create request with public pickup point & fee
  const createdReq = await call(bobCookie, 'POST', '/api/posts', {
    kind: 'request',
    body: '有人可以順路幫我帶一份埔里鹹油條嗎？',
    area: '暨大校園',
    pickupPointId: pubPpId,
    feeOffered: 40,
  })
  expect(createdReq.status).toBe(201)
  requestId = (await createdReq.json<{ id: string }>()).id
})

describe('shareable /p/:id Open Graph preview & privacy', () => {
  it('injects complete OG/Twitter metadata and bootstrap JSON for an offer while protecting privacy', async () => {
    const res = await call('', 'GET', `/p/${offerId}`)
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toContain('text/html')

    const html = await res.text()
    expect(html).toContain('property="og:title"')
    expect(html).toContain('50嵐 埔里店')
    expect(html).toContain('1/5 人')
    expect(html).toContain('property="og:description"')
    expect(html).toContain('小明 開團')
    expect(html).toContain('四季春珍波椰')
    expect(html).toContain(`property="og:image" content="${BASE}/api/og/post/${offerId}.png`)
    expect(html).toContain('property="og:image:width" content="1200"')
    expect(html).toContain('property="og:image:height" content="630"')
    expect(html).toContain('name="twitter:card" content="summary_large_image"')
    expect(html).toContain('id="__FOODWHO_POST__"')

    // Privacy & XSS guarantees
    expect(html).not.toContain('share-alice@example.test')
    expect(html).not.toContain('share-bob@example.test')
    expect(html).not.toContain('秘密宿舍房號999')
    expect(html).not.toContain('bob-super-private-note-777')
    expect(html).not.toContain('author-secret-note')
    expect(html).not.toContain('<script>alert(1)</script>')
  })

  it('includes public pickup point name and errand fee for requests', async () => {
    const res = await call('', 'GET', `/p/${requestId}`)
    expect(res.status).toBe(200)
    const html = await res.text()
    expect(html).toContain('跑腿費 $40')
    expect(html).toContain('管院一樓大廳')
    expect(html).toContain('小美 委託')
  })

  it('returns graceful fallback HTML for unknown post id', async () => {
    const res = await call('', 'GET', '/p/non-existent-post-id')
    expect(res.status).toBe(200)
    const html = await res.text()
    expect(html).toContain('Foodwho')
  })
})

describe('dynamic OG preview images (/api/og/post/:id.png & .svg)', () => {
  it('renders a valid 1200x630 PNG image for a post', async () => {
    const res = await call('', 'GET', `/api/og/post/${offerId}.png`)
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toBe('image/png')

    const bytes = new Uint8Array(await res.arrayBuffer())
    // PNG magic signature: 89 50 4E 47 0D 0A 1A 0A
    expect(Array.from(bytes.slice(0, 8))).toEqual([137, 80, 78, 71, 13, 10, 26, 10])
    // IHDR chunk width (bytes 16..19) & height (bytes 20..23)
    const view = new DataView(bytes.buffer)
    expect(view.getUint32(16)).toBe(1200)
    expect(view.getUint32(20)).toBe(630)
  })

  it('renders a full Traditional Chinese SVG card without leaking private data', async () => {
    const res = await call('', 'GET', `/api/og/post/${offerId}.svg`)
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toContain('image/svg+xml')
    const svg = await res.text()
    expect(svg).toContain('50嵐 埔里店')
    expect(svg).toContain('小明')
    expect(svg).not.toContain('秘密宿舍房號999')
    expect(svg).not.toContain('share-alice@example.test')
  })

  it('returns 404 for unknown post image', async () => {
    const res = await call('', 'GET', '/api/og/post/does-not-exist.png')
    expect(res.status).toBe(404)
  })
})

describe('enriched GET /api/posts/:id preserves privacy while powering /p/:id', () => {
  it('returns store_name, join_count, reputation, and masks private pickup point for anonymous', async () => {
    const anon = await call('', 'GET', `/api/posts/${offerId}`)
    expect(anon.status).toBe(200)
    const body = await anon.json<{
      post: {
        store_name: string | null
        pickup_point_name: string | null
        author_id: string | null
        join_count: number
        is_author: boolean
      }
      author_reputation: { reviewCount: number; avgScore: number | null }
    }>()
    expect(body.post.store_name).toBe('50嵐 埔里店')
    expect(body.post.pickup_point_name).toBeNull()
    expect(body.post.author_id).toBeNull()
    expect(body.post.join_count).toBe(1)
    expect(body.post.is_author).toBe(false)
    expect(body.author_reputation).toEqual({ reviewCount: 0, avgScore: null })

    // Author sees their private pickup point and is_author = true
    const host = await call(aliceCookie, 'GET', `/api/posts/${offerId}`)
    const hostBody = await host.json<{
      post: { pickup_point_name: string | null; is_author: boolean }
    }>()
    expect(hostBody.post.pickup_point_name).toBe('秘密宿舍房號999')
    expect(hostBody.post.is_author).toBe(true)
  })
})

describe('natural-language paragraph extraction (time, area, fee, capacity, kind)', () => {
  it('extracts cutoff, run time, area, capacity, and offer kind from a full Taiwanese paragraph', () => {
    // 2026-12-07 10:00 Asia/Taipei (= 02:00 UTC)
    const nowMs = Date.UTC(2026, 11, 7, 2, 0, 0)
    const h = extractHeuristics(
      '12:15 我要去埔里市區的 50嵐 買飲料，11:50 截止，回暨大管院一樓拿，最多順便帶 5 杯！',
      nowMs,
    )
    expect(h.cutoffAt).toBe(Date.UTC(2026, 11, 7, 3, 50, 0))
    expect(h.runAt).toBe(Date.UTC(2026, 11, 7, 4, 15, 0))
    expect(h.area).toBe('暨大管院')
    expect(h.capacity).toBe(5)
    expect(h.suggestedKind).toBe('offer')
  })

  it('extracts fee, area, time, and request kind from a request paragraph', () => {
    const nowMs = Date.UTC(2026, 11, 7, 2, 0, 0)
    const h = extractHeuristics(
      '有人今天中午 12:00 會下山去埔里市區嗎？想委託幫買雞腿便當送到暨大圖書館，跑腿費 30 元！',
      nowMs,
    )
    expect(h.runAt).toBe(Date.UTC(2026, 11, 7, 4, 0, 0))
    expect(h.area).toBe('暨大圖書館')
    expect(h.feeOffered).toBe(30)
    expect(h.suggestedKind).toBe('request')
  })

  it('merges store alias + heuristics cleanly when custom AI is unreachable', async () => {
    const draft = await extractDraft(
      {
        ...env,
        AI_CUSTOM_URL: 'http://127.0.0.1:1',
        AI_CUSTOM_MODEL: 'unavailable',
      },
      '30分鐘後截止！我要去 50嵐 買飲料回暨大管院，最多帶 4 杯',
    )
    expect(draft.storeName).toBe('50嵐 埔里店')
    expect(draft.area).toBe('暨大管院')
    expect(draft.capacity).toBe(4)
    expect(draft.cutoffAt).toBeGreaterThan(Date.now())
  })
})

describe('pure-TS QR code matrix generator', () => {
  it('encodes a shareable post URL into a valid square matrix with finder patterns', () => {
    const matrix = encodeQrMatrix('https://foodwho.shareby.cc/p/123e4567-e89b-12d3-a456-426614174000')
    expect(matrix).not.toBeNull()
    const n = matrix!.length
    expect(n).toBeGreaterThanOrEqual(21)
    expect(matrix!.every((row) => row.length === n)).toBe(true)
    // Top-left 7x7 finder outer border is dark
    for (let i = 0; i < 7; i++) {
      expect(matrix![0][i]).toBe(true)
      expect(matrix![6][i]).toBe(true)
      expect(matrix![i][0]).toBe(true)
      expect(matrix![i][6]).toBe(true)
    }
    // Center 3x3 of top-left finder is dark
    expect(matrix![3][3]).toBe(true)
    // Top-right and bottom-left finder centers are dark
    expect(matrix![3][n - 4]).toBe(true)
    expect(matrix![n - 4][3]).toBe(true)
  })
})
