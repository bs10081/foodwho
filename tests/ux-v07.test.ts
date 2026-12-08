import { env } from 'cloudflare:workers'
import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test'
import { beforeAll, describe, expect, it } from 'vitest'

import worker from '../worker/index.ts'
import { extractHeuristics } from '../worker/ai/extract.ts'
import { SETTLED_SHARE_WINDOW_MS } from '../worker/crypto/contact-payment.ts'
import { applyAppSchema } from './helpers/schema.ts'
import { seedSmtpTestConfig } from './helpers/auth.ts'

const BASE = 'http://foodwho.local'
const IncomingRequest = Request<unknown, IncomingRequestCfProperties>

let aliceCookie = ''
let bobCookie = ''
let carolCookie = ''
let aliceId = ''
let bobId = ''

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

async function login(email: string): Promise<{ cookie: string; userId: string }> {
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
  return { cookie, userId: u!.id }
}

beforeAll(async () => {
  await applyAppSchema()
  await seedSmtpTestConfig(env)
  const a = await login('alice-v07@example.com')
  const b = await login('bob-v07@example.com')
  const c = await login('carol-v07@example.com')
  aliceCookie = a.cookie
  aliceId = a.userId
  bobCookie = b.cookie
  bobId = b.userId
  carolCookie = c.cookie
})

describe('v0.7.0-beta UX, Presence, Stores, Encrypted Contact/Payment & Standalone Chat', () => {
  it('Phase A: help notifies OP once (help_offer), pickup_at persists, and extractHeuristics parses pickupAt', async () => {
    // 1. Heuristic extraction distinguishes buy time vs pickup time
    const nowMs = Date.UTC(2026, 11, 8, 2, 0, 0) // 10:00 Asia/Taipei
    const h = extractHeuristics('下午4點會去買50嵐，15:45截止，大概4點半會到學校面交取餐', nowMs)
    expect(h.cutoffAt).toBeDefined()
    expect(h.runAt).toBeDefined()
    expect(h.pickupAt).toBeDefined()
    expect(h.pickupAt!).toBeGreaterThan(h.runAt!)

    // 2. Create request with pickupAt
    const pickupAt = Date.now() + 90 * 60_000
    const created = await call(aliceCookie, 'POST', '/api/posts', {
      kind: 'request',
      body: '有人順路買清心烏龍綠嗎？',
      pickupAt,
      feeOffered: 30,
      scope: 'open',
      items: [{ name: '烏龍綠', qty: 1, note: 'NT$35' }],
    })
    expect(created.status).toBe(201)
    const { id: postId } = await created.json<{ id: string }>()

    // 3. Bob offers to help -> OP gets help_offer notification (idempotent on repeat)
    const help1 = await call(bobCookie, 'POST', `/api/posts/${postId}/help`, {})
    expect(help1.status).toBe(200)
    const help2 = await call(bobCookie, 'POST', `/api/posts/${postId}/help`, {})
    expect(help2.status).toBe(200)

    const notifs = await env.DB.prepare(
      `SELECT kind, post_id, payload FROM notifications WHERE user_id = ? AND kind = 'help_offer' AND post_id = ?`,
    )
      .bind(aliceId, postId)
      .all<{ kind: string; post_id: string; payload: string }>()
    expect((notifs.results ?? []).length).toBe(1)

    // 4. Alice claims Bob -> GET /api/posts/:id preserves pickup_at and tags help vs join
    const claimRes = await call(aliceCookie, 'POST', `/api/posts/${postId}/claim`, {
      responderId: bobId,
    })
    expect(claimRes.status).toBe(200)

    const detailRes = await call(aliceCookie, 'GET', `/api/posts/${postId}`)
    expect(detailRes.status).toBe(200)
    const detail = await detailRes.json<{
      post: { pickup_at: number | null }
      responses: { kind: string; user_id: string | null }[]
    }>()
    expect(detail.post.pickup_at).toBe(pickupAt)
    const helpers = detail.responses.filter((r) => r.kind === 'help')
    expect(helpers.length).toBe(1)
    expect(helpers[0].user_id).toBe(bobId)

    // 5. Alice can update pickupAt via PATCH
    const nextPickup = pickupAt + 20 * 60_000
    const patchRes = await call(aliceCookie, 'PATCH', `/api/posts/${postId}`, {
      pickupAt: nextPickup,
    })
    expect(patchRes.status).toBe(200)
    const afterPatch = await env.DB.prepare('SELECT pickup_at FROM posts WHERE id = ?')
      .bind(postId)
      .first<{ pickup_at: number | null }>()
    expect(afterPatch?.pickup_at).toBe(nextPickup)
  })

  it('Phase B: presence endpoint works & store search/lookup returns dynamic Maps URL + shared menu', async () => {
    const pres = await call('', 'GET', '/api/realtime/presence')
    expect(pres.status).toBe(200)
    const presBody = await pres.json<{ online: number }>()
    expect(typeof presBody.online).toBe('number')
    expect(presBody.online).toBeGreaterThanOrEqual(0)

    // Lookup/create a new store and sync a shared menu + menuUrl via post creation
    const lookupRes = await call(aliceCookie, 'POST', '/api/stores/lookup', {
      name: '五十嵐埔里店',
    })
    expect(lookupRes.status).toBe(200)
    const lookup = await lookupRes.json<{
      store: { id: string; canonical_name: string }
      maps_url: string
    }>()
    expect(lookup.store.canonical_name).toBe('五十嵐埔里店')
    expect(lookup.maps_url).toContain('https://www.google.com/maps/search/')

    // Backdate Alice's previous post so rate limit doesn't block creating the next post
    await env.DB.prepare('UPDATE posts SET created_at = created_at - 600000 WHERE author_id = ?')
      .bind(aliceId)
      .run()

    const postWithMenu = await call(aliceCookie, 'POST', '/api/posts', {
      kind: 'offer',
      body: '五十嵐順路開團大家快點',
      storeId: lookup.store.id,
      cutoffAt: Date.now() + 30 * 60_000,
      menuUrl: 'https://50lan.example.com/menu',
      menuItems: [
        { name: '四季春珍波椰', price: 45 },
        { name: '波霸奶茶', price: 55 },
      ],
      updateMenu: true,
      scope: 'open',
    })
    expect(postWithMenu.status).toBe(201)

    // Search returns the store with dynamic maps_url, shared menu_url, and clickable menu_items
    const searchRes = await call(bobCookie, 'GET', '/api/stores/search?q=%E4%BA%94%E5%8D%81%E5%B5%90')
    expect(searchRes.status).toBe(200)
    const search = await searchRes.json<{
      stores: Array<{
        id: string
        canonical_name: string
        maps_url: string
        menu_url: string | null
        menu_count: number
        menu_items: { name: string; price: number | null }[]
      }>
    }>()
    const hit = search.stores.find((s) => s.id === lookup.store.id)
    expect(hit).toBeDefined()
    expect(hit!.maps_url).toContain('https://www.google.com/maps/search/')
    expect(hit!.menu_url).toBe('https://50lan.example.com/menu')
    expect(hit!.menu_count).toBe(2)
    expect(hit!.menu_items[0].name).toBe('四季春珍波椰')
  })

  it('Phase C & D: encrypted contact/payment sharing (default OFF, per-order grant/revoke, 24h settled expiry) + standalone chat inbox', async () => {
    // Save Alice's bank account + contact info (default auto-share OFF)
    const saveRes = await call(aliceCookie, 'PUT', '/api/me/contact-payment', {
      payment: {
        bankCode: '700',
        bankName: '中華郵政',
        accountNumber: '00123456789012',
        accountHolder: 'Alice Test',
      },
      contact: {
        phone: '0912345678',
        lineId: 'alice_line_id',
        instagram: '@alice_ig',
      },
      autoSharePayment: false,
      autoShareContact: false,
    })
    expect(saveRes.status).toBe(200)

    // Verify D1 stores ONLY ciphertext (never plaintext account number or phone!)
    const rawRow = await env.DB.prepare(
      'SELECT encrypted_payload, auto_share_payment, auto_share_contact FROM user_contact_payment WHERE user_id = ?',
    )
      .bind(aliceId)
      .first<{ encrypted_payload: string; auto_share_payment: number; auto_share_contact: number }>()
    expect(rawRow?.encrypted_payload.startsWith('v1:')).toBe(true)
    expect(rawRow?.encrypted_payload).not.toContain('00123456789012')
    expect(rawRow?.encrypted_payload).not.toContain('0912345678')
    expect(rawRow?.encrypted_payload).not.toContain('alice_line_id')
    expect(rawRow?.auto_share_payment).toBe(0)
    expect(rawRow?.auto_share_contact).toBe(0)

    // Alice creates an offer, Bob joins -> active order created
    await env.DB.prepare('UPDATE posts SET created_at = created_at - 600000 WHERE author_id = ?')
      .bind(aliceId)
      .run()
    const offerRes = await call(aliceCookie, 'POST', '/api/posts', {
      kind: 'offer',
      body: '順路買八方雲集鍋貼',
      cutoffAt: Date.now() + 45 * 60_000,
      scope: 'open',
    })
    expect(offerRes.status).toBe(201)
    const { id: offerId } = await offerRes.json<{ id: string }>()

    const joinRes = await call(bobCookie, 'POST', `/api/posts/${offerId}/join`, {
      itemText: '招牌鍋貼10顆',
      qty: 1,
    })
    expect(joinRes.status).toBe(200)
    const orderRow = await env.DB.prepare(
      'SELECT id FROM orders WHERE post_id = ? AND buyer_id = ?',
    )
      .bind(offerId, bobId)
      .first<{ id: string }>()
    const orderId = orderRow!.id

    // By default, Bob CANNOT see Alice's bank account or contact info
    const bobBefore = await call(bobCookie, 'GET', `/api/orders/${orderId}/share-info`)
    expect(bobBefore.status).toBe(200)
    const bobBeforeJson = await bobBefore.json<{
      counterparty: { payment: unknown; contact: unknown }
    }>()
    expect(bobBeforeJson.counterparty.payment).toBeNull()
    expect(bobBeforeJson.counterparty.contact).toBeNull()

    // Non-participant Carol gets 404
    const carolCheck = await call(carolCookie, 'GET', `/api/orders/${orderId}/share-info`)
    expect(carolCheck.status).toBe(404)

    // Alice opts in to share payment ONLY for this order -> Bob sees payment, NOT contact
    const sharePay = await call(aliceCookie, 'PUT', `/api/orders/${orderId}/share-info`, {
      sharePayment: true,
    })
    expect(sharePay.status).toBe(200)

    const bobAfterShare = await call(bobCookie, 'GET', `/api/orders/${orderId}/share-info`)
    const bobAfterJson = await bobAfterShare.json<{
      counterparty: {
        payment: { bankCode?: string; accountNumber?: string } | null
        contact: { phone?: string } | null
      }
    }>()
    expect(bobAfterJson.counterparty.payment?.bankCode).toBe('700')
    expect(bobAfterJson.counterparty.payment?.accountNumber).toBe('00123456789012')
    expect(bobAfterJson.counterparty.contact).toBeNull()

    // Alice revokes -> immediately hidden from Bob
    await call(aliceCookie, 'PUT', `/api/orders/${orderId}/share-info`, {
      sharePayment: false,
    })
    const bobAfterRevoke = await (
      await call(bobCookie, 'GET', `/api/orders/${orderId}/share-info`)
    ).json<{ counterparty: { payment: unknown } }>()
    expect(bobAfterRevoke.counterparty.payment).toBeNull()

    // Re-share, then mark order settled > 24h ago -> auto-hidden!
    await call(aliceCookie, 'PUT', `/api/orders/${orderId}/share-info`, {
      sharePayment: true,
      shareContact: true,
    })
    const oldSettledAt = Date.now() - SETTLED_SHARE_WINDOW_MS - 60_000
    await env.DB.prepare("UPDATE orders SET status = 'settled', updated_at = ? WHERE id = ?")
      .bind(oldSettledAt, orderId)
      .run()
    const bobAfter24h = await (
      await call(bobCookie, 'GET', `/api/orders/${orderId}/share-info`)
    ).json<{
      shareWindowExpired: boolean
      counterparty: { payment: unknown; contact: unknown }
    }>()
    expect(bobAfter24h.shareWindowExpired).toBe(true)
    expect(bobAfter24h.counterparty.payment).toBeNull()
    expect(bobAfter24h.counterparty.contact).toBeNull()

    // Restore order to active to test standalone chat inbox & unread tracking
    await env.DB.prepare("UPDATE orders SET status = 'accepted', updated_at = ? WHERE id = ?")
      .bind(Date.now(), orderId)
      .run()

    // Bob sends a chat message -> Alice's /api/chat/inbox shows unreadCount = 1 & totalUnread >= 1
    const sendMsg = await call(bobCookie, 'POST', `/api/chat/orders/${orderId}/messages`, {
      body: '請問可以加辣醬嗎？',
    })
    expect(sendMsg.status).toBe(201)

    const aliceInboxRes = await call(aliceCookie, 'GET', '/api/chat/inbox')
    expect(aliceInboxRes.status).toBe(200)
    const aliceInbox = await aliceInboxRes.json<{
      totalUnread: number
      threads: Array<{
        orderId: string
        lastMessage: string | null
        unreadCount: number
        myRole: string
      }>
    }>()
    expect(aliceInbox.totalUnread).toBeGreaterThanOrEqual(1)
    const thread = aliceInbox.threads.find((t) => t.orderId === orderId)
    expect(thread).toBeDefined()
    expect(thread!.myRole).toBe('runner')
    expect(thread!.lastMessage).toBe('請問可以加辣醬嗎？')
    expect(thread!.unreadCount).toBe(1)

    // Carol's inbox does NOT see Alice & Bob's order
    const carolInbox = await (await call(carolCookie, 'GET', '/api/chat/inbox')).json<{
      threads: Array<{ orderId: string }>
    }>()
    expect(carolInbox.threads.some((t) => t.orderId === orderId)).toBe(false)

    // Alice opens chat -> unread clears to 0
    await call(aliceCookie, 'GET', `/api/chat/orders/${orderId}`)
    const aliceInboxAfterRead = await (await call(aliceCookie, 'GET', '/api/chat/inbox')).json<{
      threads: Array<{ orderId: string; unreadCount: number }>
    }>()
    expect(aliceInboxAfterRead.threads.find((t) => t.orderId === orderId)?.unreadCount).toBe(0)
  })
})
