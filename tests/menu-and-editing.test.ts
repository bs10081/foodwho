import { env } from 'cloudflare:workers'
import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test'
import { beforeAll, describe, expect, it } from 'vitest'

import worker from '../worker/index.ts'
import { applyAppSchema } from './helpers/schema.ts'
import { seedSmtpTestConfig } from './helpers/auth.ts'

const BASE = 'http://foodwho.test'
const IncomingRequest = Request<unknown, IncomingRequestCfProperties>

let hostCookie = ''
let buyerCookie = ''
let strangerCookie = ''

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
  const h = await login('menu-host@example.com', 'RegChien')
  const b = await login('menu-buyer@example.com', 'Alex')
  const s = await login('menu-stranger@example.com', 'Stranger')
  hostCookie = h.cookie
  buyerCookie = b.cookie
  strangerCookie = s.cookie
})

describe('Dedicated reference menu (post_menu) vs shopping list (order-sheet)', () => {
  it('stores OCR/reference menu items in post_menu WITHOUT polluting order-sheet', async () => {
    const createRes = await call(hostCookie, 'POST', '/api/posts', {
      kind: 'offer',
      body: '等等要去拿披薩，附上菜單給大家挑！',
      cutoffAt: Date.now() + 2 * 3_600_000,
      capacity: 3,
      menuItems: [
        { name: '三角骨1桶', price: 199 },
        { name: '小披薩+4隻炸雞翅', price: 199 },
        { name: '遊戲B餐', price: 869 },
      ],
    })
    expect(createRes.status).toBe(201)
    const { id: postId } = await createRes.json<{ id: string }>()

    // Dedicated menu is returned on GET /api/posts/:id; structured (author's own items) is null!
    const detail = await (await call(hostCookie, 'GET', `/api/posts/${postId}`)).json<{
      menu: { name: string; price: number | null }[]
      structured: unknown
    }>()
    expect(detail.menu).toHaveLength(3)
    expect(detail.menu[0]).toMatchObject({ name: '三角骨1桶', price: 199 })
    expect(detail.structured).toBeNull()

    // Feed shows menu_count = 3
    const feed = await (await call('', 'GET', '/api/posts/feed')).json<{
      posts: { id: string; menu_count: number }[]
    }>()
    expect(feed.posts.find((p) => p.id === postId)?.menu_count).toBe(3)

    // Shopping list (order-sheet) MUST be empty until someone actually orders!
    const sheet = await (await call(hostCookie, 'GET', `/api/posts/${postId}/order-sheet`)).json<{
      lines: unknown[]
    }>()
    expect(sheet.lines).toHaveLength(0)

    // Author edits post via PATCH /api/posts/:id: adds 1 personal item + edits menu + updates body
    const forbiddenEdit = await call(buyerCookie, 'PATCH', `/api/posts/${postId}`, {
      body: '未授權修改測試內容',
    })
    expect(forbiddenEdit.status).toBe(403)

    const patchRes = await call(hostCookie, 'PATCH', `/api/posts/${postId}`, {
      body: '等等 18:00 去拿披薩，附上最新菜單！',
      area: '暨大管院',
      items: [{ name: '三角骨1桶', qty: 1 }],
      menuItems: [
        { name: '三角骨1桶', price: 199 },
        { name: '義式肉醬起司炸餃', price: 70 },
      ],
    })
    expect(patchRes.status).toBe(200)

    const sheetAfter = await (
      await call(hostCookie, 'GET', `/api/posts/${postId}/order-sheet`)
    ).json<{ lines: { item: string; qty: number }[] }>()
    expect(sheetAfter.lines).toHaveLength(1)
    expect(sheetAfter.lines[0]).toMatchObject({ item: '三角骨1桶', qty: 1 })

    const detailAfter = await (await call(hostCookie, 'GET', `/api/posts/${postId}`)).json<{
      post: { body: string; area: string | null }
      menu: { name: string; price: number | null }[]
    }>()
    expect(detailAfter.post.body).toContain('18:00')
    expect(detailAfter.post.area).toBe('暨大管院')
    expect(detailAfter.menu).toHaveLength(2)

    // Clearing items: [] wipes author's personal items from order-sheet while preserving menu!
    const clearRes = await call(hostCookie, 'PATCH', `/api/posts/${postId}`, { items: [] })
    expect(clearRes.status).toBe(200)
    const sheetCleared = await (
      await call(hostCookie, 'GET', `/api/posts/${postId}/order-sheet`)
    ).json<{ lines: unknown[] }>()
    expect(sheetCleared.lines).toHaveLength(0)
  })
})

describe('Bidirectional order editing (PATCH /api/orders/:id) for buyers & runners', () => {
  it('lets buyer edit before buying (with capacity check), locks item/qty after buying, and lets runner edit anytime while active', async () => {
    // Backdate host's previous post to avoid 2-min rate limit
    await env.DB.prepare('UPDATE posts SET created_at = ?').bind(Date.now() - 300_000).run()

    const createRes = await call(hostCookie, 'POST', '/api/posts', {
      kind: 'offer',
      body: '50嵐順路團，最多帶 3 杯！',
      cutoffAt: Date.now() + 2 * 3_600_000,
      capacity: 3,
      menuItems: [{ name: '四季春珍波椰', price: 45 }],
    })
    expect(createRes.status).toBe(201)
    const { id: postId } = await createRes.json<{ id: string }>()

    const joinRes = await call(buyerCookie, 'POST', `/api/posts/${postId}/join`, {
      itemText: '四季春珍波椰',
      qty: 1,
      note: '微糖去冰',
      priceEst: 45,
    })
    expect(joinRes.status).toBe(200)
    const { order_id: orderId } = await joinRes.json<{ order_id: string }>()

    // Stranger cannot edit
    const strangerEdit = await call(strangerCookie, 'PATCH', `/api/orders/${orderId}`, {
      itemText: '惡意竄改',
    })
    expect(strangerEdit.status).toBe(403)

    // Buyer tries qty=5 (> capacity 3) -> 409 capacity_full
    const overCap = await call(buyerCookie, 'PATCH', `/api/orders/${orderId}`, { qty: 5 })
    expect(overCap.status).toBe(409)
    expect((await overCap.json<{ error: string }>()).error).toBe('capacity_full')

    // Host cannot lower capacity below already joined qty after buyer edits to qty=2
    const buyerEditOk = await call(buyerCookie, 'PATCH', `/api/orders/${orderId}`, {
      itemText: '波霸紅茶拿鐵',
      qty: 2,
      note: '無糖微冰',
      mealPriceEst: 60,
    })
    expect(buyerEditOk.status).toBe(200)

    const capTooLow = await call(hostCookie, 'PATCH', `/api/posts/${postId}`, { capacity: 1 })
    expect(capTooLow.status).toBe(409)
    expect((await capTooLow.json<{ error: string }>()).error).toBe('capacity_below_joined')

    // Order-sheet immediately reflects the edited item, qty, note, and subtotal!
    const sheet = await (
      await call(hostCookie, 'GET', `/api/posts/${postId}/order-sheet`)
    ).json<{ lines: { item: string; qty: number; subtotal: number | null }[] }>()
    expect(sheet.lines[0]).toMatchObject({ item: '波霸紅茶拿鐵', qty: 2, subtotal: 120 })

    // Runner enters buying -> buyer item/qty edit is now locked (409 locked_after_buying)
    await call(hostCookie, 'POST', `/api/orders/${orderId}/transitions`, { action: 'start_buying' })
    const lockedEdit = await call(buyerCookie, 'PATCH', `/api/orders/${orderId}`, {
      itemText: '偷換品項',
    })
    expect(lockedEdit.status).toBe(409)
    expect((await lockedEdit.json<{ error: string }>()).error).toBe('locked_after_buying')

    // Buyer can STILL edit note & actual price during buying
    const buyerNoteEdit = await call(buyerCookie, 'PATCH', `/api/orders/${orderId}`, {
      note: '到了幫我放一樓桌上',
    })
    expect(buyerNoteEdit.status).toBe(200)

    // Runner CAN edit itemText, qty, actual price, and fee during buying (e.g., item out of stock!)
    const runnerEdit = await call(hostCookie, 'PATCH', `/api/orders/${orderId}`, {
      itemText: '珍珠鮮奶茶（換購）',
      qty: 2,
      mealPriceActual: 130,
      feeAmount: 20,
    })
    expect(runnerEdit.status).toBe(200)

    // Timeline records order_edited events with exact diffs
    const mine = await (await call(buyerCookie, 'GET', '/api/orders/mine')).json<{
      buyer: {
        order: { id: string; item_text: string; meal_price_actual: number | null; fee_amount: number }
        events: { type: string; data: { changes?: Record<string, unknown> } | null }[]
      }[]
    }>()
    const row = mine.buyer.find((x) => x.order.id === orderId)!
    expect(row.order).toMatchObject({
      item_text: '珍珠鮮奶茶（換購）',
      meal_price_actual: 130,
      fee_amount: 20,
    })
    const editedEvents = row.events.filter((e) => e.type === 'order_edited')
    expect(editedEvents.length).toBeGreaterThanOrEqual(3)
    expect(editedEvents.some((e) => e.data?.changes && 'item_text' in e.data.changes)).toBe(true)

    // Terminal order rejects edit with 409 order_terminal
    await call(buyerCookie, 'POST', `/api/orders/${orderId}/transitions`, { action: 'settle' })
    const terminalEdit = await call(hostCookie, 'PATCH', `/api/orders/${orderId}`, {
      note: 'too late',
    })
    expect(terminalEdit.status).toBe(409)
    expect((await terminalEdit.json<{ error: string }>()).error).toBe('order_terminal')
  })
})
