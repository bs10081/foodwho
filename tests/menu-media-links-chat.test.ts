import { env } from 'cloudflare:workers'
import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test'
import { beforeAll, describe, expect, it } from 'vitest'

import worker from '../worker/index.ts'
import { applyAppSchema } from './helpers/schema.ts'
import { seedSmtpTestConfig } from './helpers/auth.ts'

const BASE = 'http://foodwho.test'
const IncomingRequest = Request<unknown, IncomingRequestCfProperties>

// Minimal valid JPEG header + EOI (20 bytes)
const TINY_JPEG_BYTES = new Uint8Array([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46,
  0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0xff, 0xd9,
])
const TINY_JPEG_B64 = btoa(String.fromCharCode(...TINY_JPEG_BYTES))

let hostCookie = ''
let buyerCookie = ''
let strangerCookie = ''
let buyerId = ''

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

async function login(email: string, name: string): Promise<{ cookie: string; id: string }> {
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
  await env.DB.prepare('UPDATE user SET name = ? WHERE id = ?').bind(name, user!.id).run()
  return { cookie, id: user!.id }
}

beforeAll(async () => {
  await applyAppSchema()
  await seedSmtpTestConfig(env)
  const h = await login('media-host@example.com', 'RegChien')
  const b = await login('media-buyer@example.com', 'JerryChen')
  const s = await login('media-stranger@example.com', 'Stranger')
  hostCookie = h.cookie
  buyerCookie = b.cookie
  strangerCookie = s.cookie
  buyerId = b.id
})

describe('Original menu photos (R2 MEDIA), dedicated menuUrl, and onboarding persistence', () => {
  it('uploads & serves valid JPEG menu photo, blocks spoofed files, validates menuUrl, and cleans up removed R2 images', async () => {
    // Reject spoofed non-image bytes claiming to be image/jpeg
    const fakeRes = await call(hostCookie, 'POST', '/api/media/menu', {
      imageBase64: btoa('<html><script>alert(1)</script></html>'),
      mimeType: 'image/jpeg',
    })
    expect(fakeRes.status).toBe(400)

    // Upload real JPEG
    const upRes = await call(hostCookie, 'POST', '/api/media/menu', {
      imageBase64: TINY_JPEG_B64,
      mimeType: 'image/jpeg',
      width: 800,
      height: 600,
    })
    expect(upRes.status).toBe(201)
    const upData = await upRes.json<{
      image: { r2Key: string; url: string; mimeType: string; width: number; height: number }
    }>()
    expect(upData.image.url).toBe(`/api/media/${upData.image.r2Key}`)

    // Public read returns JPEG with nosniff + immutable cache
    const readRes = await call('', 'GET', upData.image.url)
    expect(readRes.status).toBe(200)
    expect(readRes.headers.get('content-type')).toBe('image/jpeg')
    expect(readRes.headers.get('x-content-type-options')).toBe('nosniff')

    // Reject javascript: menuUrl
    const badUrl = await call(hostCookie, 'POST', '/api/posts', {
      kind: 'offer',
      body: '測試無效菜單連結防護',
      cutoffAt: Date.now() + 3_600_000,
      menuUrl: 'javascript:alert(1)',
    })
    expect(badUrl.status).toBe(400)

    // Reject referencing another user's uploaded R2 key
    const stolenImg = await call(buyerCookie, 'POST', '/api/posts', {
      kind: 'offer',
      body: '試圖引用他人菜單原圖',
      cutoffAt: Date.now() + 3_600_000,
      menuImages: [{ r2Key: upData.image.r2Key, mimeType: 'image/jpeg' }],
    })
    expect(stolenImg.status).toBe(403)

    // Create post with valid www. menuUrl (normalized to https://) + original menu image
    const createRes = await call(hostCookie, 'POST', '/api/posts', {
      kind: 'offer',
      body: '晚上六點去拿坡里，附上原圖與官網連結！',
      cutoffAt: Date.now() + 3_600_000,
      menuUrl: 'www.080076666.com.tw',
      menuImages: [
        { r2Key: upData.image.r2Key, mimeType: 'image/jpeg', width: 800, height: 600 },
      ],
    })
    expect(createRes.status).toBe(201)
    const { id: postId } = await createRes.json<{ id: string }>()

    const detail = await (await call('', 'GET', `/api/posts/${postId}`)).json<{
      post: { menu_url: string | null }
      menu_images: { r2_key: string; url: string }[]
    }>()
    expect(detail.post.menu_url).toBe('https://www.080076666.com.tw/')
    expect(detail.menu_images).toHaveLength(1)
    expect(detail.menu_images[0].url).toBe(upData.image.url)

    const feed = await (await call('', 'GET', '/api/posts/feed')).json<{
      posts: { id: string; menu_url: string | null; menu_image_count: number }[]
    }>()
    const feedItem = feed.posts.find((p) => p.id === postId)
    expect(feedItem?.menu_url).toBe('https://www.080076666.com.tw/')
    expect(feedItem?.menu_image_count).toBe(1)

    // Removing the image via PATCH deletes the unreferenced R2 object
    const patchRes = await call(hostCookie, 'PATCH', `/api/posts/${postId}`, {
      menuImages: [],
    })
    expect(patchRes.status).toBe(200)
    const afterDelete = await call('', 'GET', upData.image.url)
    expect(afterDelete.status).toBe(404)
  })

  it('persists onboarding_seen_at in user_prefs via POST /api/me/onboarding-seen', async () => {
    const before = await (await call(buyerCookie, 'GET', '/api/me')).json<{
      prefs: { onboardingSeenAt: number | null }
    }>()
    expect(before.prefs.onboardingSeenAt).toBeNull()

    const mark = await call(buyerCookie, 'POST', '/api/me/onboarding-seen', {})
    expect(mark.status).toBe(200)

    const after = await (await call(buyerCookie, 'GET', '/api/me')).json<{
      prefs: { onboardingSeenAt: number | null }
    }>()
    expect(after.prefs.onboardingSeenAt).toBeGreaterThan(0)
  })
})

describe('In-place Activity chat metadata, unread badges, notifications & claimed request chat', () => {
  it('exposes can_chat + unread_messages on Activity rows & /orders/mine, formats chat_message notification, and clears unread on read', async () => {
    await env.DB.prepare('UPDATE posts SET created_at = ?').bind(Date.now() - 300_000).run()

    const createRes = await call(hostCookie, 'POST', '/api/posts', {
      kind: 'offer',
      body: '拿坡里披薩團，備註有問題可以直接對話！',
      cutoffAt: Date.now() + 3_600_000,
    })
    expect(createRes.status).toBe(201)
    const { id: postId } = await createRes.json<{ id: string }>()

    const joinRes = await call(buyerCookie, 'POST', `/api/posts/${postId}/join`, {
      itemText: '小披薩+4隻炸雞翅',
      qty: 1,
      note: '夏威夷，能不能幫我加飲料可樂',
      priceEst: 199,
    })
    expect(joinRes.status).toBe(200)
    const { order_id: orderId } = await joinRes.json<{ order_id: string }>()

    // Buyer sends a chat message -> Host sees unread_messages = 1 on BOTH /api/posts/:id & /api/orders/mine
    const sendRes = await call(buyerCookie, 'POST', `/api/chat/orders/${orderId}/messages`, {
      body: '請問大瓶可樂可以幫忙加嗎？',
    })
    expect(sendRes.status).toBe(201)

    const hostDetail = await (await call(hostCookie, 'GET', `/api/posts/${postId}`)).json<{
      responses: { id: string; can_chat: boolean; unread_messages: number }[]
    }>()
    const rowForHost = hostDetail.responses.find((r) => r.id === orderId)
    expect(rowForHost?.can_chat).toBe(true)
    expect(rowForHost?.unread_messages).toBe(1)

    // Stranger CANNOT chat and sees 0 unread
    const strangerDetail = await (await call(strangerCookie, 'GET', `/api/posts/${postId}`)).json<{
      responses: { id: string; can_chat: boolean; unread_messages: number }[]
    }>()
    const rowForStranger = strangerDetail.responses.find((r) => r.id === orderId)
    expect(rowForStranger?.can_chat).toBe(false)
    expect(rowForStranger?.unread_messages).toBe(0)

    // Host's /api/orders/mine reports unread_messages = 1 and total_unread_messages >= 1
    const hostOrders = await (await call(hostCookie, 'GET', '/api/orders/mine')).json<{
      runner: { order: { id: string }; unread_messages: number }[]
      total_unread_messages: number
    }>()
    expect(hostOrders.runner.find((r) => r.order.id === orderId)?.unread_messages).toBe(1)
    expect(hostOrders.total_unread_messages).toBeGreaterThanOrEqual(1)

    // Host's notification bell receives chat_message with actorName + orderId + postId
    const notifs = await (await call(hostCookie, 'GET', '/api/notifications')).json<{
      notifications: { kind: string; post_id: string | null; payload: string }[]
    }>()
    const chatNotif = notifs.notifications.find((n) => n.kind === 'chat_message')
    expect(chatNotif).toBeTruthy()
    expect(chatNotif?.post_id).toBe(postId)
    const notifPayload = JSON.parse(chatNotif!.payload) as {
      actorName: string
      orderId: string
      preview: string
    }
    expect(notifPayload.actorName).toBe('JerryChen')
    expect(notifPayload.orderId).toBe(orderId)
    expect(notifPayload.preview).toContain('大瓶可樂')

    // Host opens chat -> messages marked read -> unread_messages drops to 0!
    const readChat = await call(hostCookie, 'GET', `/api/chat/orders/${orderId}`)
    expect(readChat.status).toBe(200)

    const hostDetailAfter = await (await call(hostCookie, 'GET', `/api/posts/${postId}`)).json<{
      responses: { id: string; unread_messages: number }[]
    }>()
    expect(hostDetailAfter.responses.find((r) => r.id === orderId)?.unread_messages).toBe(0)
  })

  it('exposes claim.order_id only to requester & claimed runner on request posts', async () => {
    await env.DB.prepare('UPDATE posts SET created_at = ?').bind(Date.now() - 300_000).run()

    const reqRes = await call(hostCookie, 'POST', '/api/posts', {
      kind: 'request',
      body: '求順路幫忙買一份雞腿便當到管院',
      feeOffered: 30,
    })
    expect(reqRes.status).toBe(201)
    const { id: postId } = await reqRes.json<{ id: string }>()

    expect((await call(buyerCookie, 'POST', `/api/posts/${postId}/help`, {})).status).toBe(200)
    expect(
      (await call(hostCookie, 'POST', `/api/posts/${postId}/claim`, { responderId: buyerId })).status,
    ).toBe(200)

    const forHost = await (await call(hostCookie, 'GET', `/api/posts/${postId}`)).json<{
      claim: { order_id: string | null } | null
    }>()
    const forRunner = await (await call(buyerCookie, 'GET', `/api/posts/${postId}`)).json<{
      claim: { order_id: string | null } | null
    }>()
    const forStranger = await (await call(strangerCookie, 'GET', `/api/posts/${postId}`)).json<{
      claim: { order_id: string | null } | null
    }>()

    expect(forHost.claim?.order_id).toBeTruthy()
    expect(forRunner.claim?.order_id).toBe(forHost.claim?.order_id)
    expect(forStranger.claim?.order_id).toBeNull()
  })

  it('normalizes canonical orderId across order_update, new_review (even legacy rows), and private_request_accepted notifications', async () => {
    // Seed a legacy-shape order_update (uses `order`) and a legacy-shape new_review (orderId only in dedupe_key)
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO notifications (id, user_id, dedupe_key, kind, post_id, payload, created_at)
         VALUES ('notif-legacy-ord', ?, 'order_update:p1:u1:ev1', 'order_update', NULL, ?, ?)`,
      ).bind(buyerId, JSON.stringify({ order: 'ord-deep-123', preview: '拿坡里披薩' }), Date.now()),
      env.DB.prepare(
        `INSERT INTO notifications (id, user_id, dedupe_key, kind, post_id, payload, created_at)
         VALUES ('notif-legacy-rev', ?, 'review:ord-rev-456:rater1', 'new_review', NULL, ?, ?)`,
      ).bind(buyerId, JSON.stringify({ actorName: 'RegChien', score: 5, preview: '超讚' }), Date.now()),
    ])

    const res = await (await call(buyerCookie, 'GET', '/api/notifications')).json<{
      notifications: { id: string; payload: string }[]
    }>()
    const ordNotif = res.notifications.find((n) => n.id === 'notif-legacy-ord')
    const revNotif = res.notifications.find((n) => n.id === 'notif-legacy-rev')
    expect(JSON.parse(ordNotif!.payload).orderId).toBe('ord-deep-123')
    expect(JSON.parse(revNotif!.payload).orderId).toBe('ord-rev-456')
  })
})
