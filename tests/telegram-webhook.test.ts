import { env } from 'cloudflare:workers'
import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

import worker from '../worker/index.ts'
import { applyAppSchema } from './helpers/schema.ts'
import { seedSmtpTestConfig } from './helpers/auth.ts'

const BASE = 'http://foodwho.local'
const TEST_BOT_TOKEN = '123456789:TEST_BOT_TOKEN_WEBHOOK'
const TEST_WEBHOOK_SECRET = 'wh-secret-xyz-123'
const IncomingRequest = Request<unknown, IncomingRequestCfProperties>

function tgEnv(overrides?: Partial<Env>): Env {
  return {
    ...env,
    TELEGRAM_BOT_TOKEN: TEST_BOT_TOKEN,
    TELEGRAM_WEBHOOK_SECRET: TEST_WEBHOOK_SECRET,
    TELEGRAM_BOT_USERNAME: 'foodwho_bot',
    TELEGRAM_WIDGET_MODE: 'card',
    ...overrides,
  }
}

async function call(
  headers: Record<string, string>,
  method: string,
  path: string,
  body?: unknown,
  customEnv?: Env,
) {
  const request = new IncomingRequest(`${BASE}${path}`, {
    method,
    headers: {
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const ctx = createExecutionContext()
  const response = await worker.fetch(request, customEnv ?? tgEnv(), ctx)
  await waitOnExecutionContext(ctx)
  return response
}

async function seedLinkedUser(label: string, tgId: number, claimMode: 'quick' | 'confirm' = 'confirm') {
  const id = crypto.randomUUID()
  const now = Date.now()
  await env.DB.prepare(
    `INSERT INTO user (id, name, email, emailVerified, lang, notifyEmail, createdAt, updatedAt)
     VALUES (?, ?, ?, 1, 'zh-TW', 0, ?, ?)`,
  )
    .bind(id, label, `${label}-${now}@example.com`, now, now)
    .run()
  await env.DB.prepare(
    `INSERT INTO telegram_links
       (user_id, telegram_user_id, chat_id, username, first_name, notify_enabled, group_claim_mode, linked_at, updated_at)
     VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?)`,
  )
    .bind(id, String(tgId), String(tgId), `${label}_tg`, label, claimMode, now, now)
    .run()
  return { userId: id, tgId }
}

type MockCall = { method: string; body: Record<string, unknown> }

function mockTelegramFetch(): MockCall[] {
  const calls: MockCall[] = []
  let nextMsgId = 100
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
    const method = url.split('/').pop() ?? ''
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {}
    calls.push({ method, body })
    if (method === 'sendMessage' || method === 'sendWidget') {
      return new Response(
        JSON.stringify({ ok: true, result: { message_id: ++nextMsgId, chat: { id: Number(body.chat_id) || 1 } } }),
        { status: 200 },
      )
    }
    return new Response(JSON.stringify({ ok: true, result: true }), { status: 200 })
  })
  return calls
}

beforeAll(async () => {
  await applyAppSchema()
  await seedSmtpTestConfig(env)
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('Telegram webhook security & deduplication', () => {
  it('fails closed when secret is unset (503) or invalid (403) and dedupes update_id', async () => {
    const noSecretRes = await call(
      {},
      'POST',
      '/api/telegram/webhook',
      { update_id: 1 },
      { ...env, TELEGRAM_BOT_TOKEN: '', TELEGRAM_WEBHOOK_SECRET: '' },
    )
    expect(noSecretRes.status).toBe(503)

    const badSecret = await call(
      { 'x-telegram-bot-api-secret-token': 'wrong-secret' },
      'POST',
      '/api/telegram/webhook',
      { update_id: 1 },
    )
    expect(badSecret.status).toBe(403)

    mockTelegramFetch()
    const ok1 = await call(
      { 'x-telegram-bot-api-secret-token': TEST_WEBHOOK_SECRET },
      'POST',
      '/api/telegram/webhook',
      { update_id: 910001 },
    )
    expect(ok1.status).toBe(200)

    const dup = await call(
      { 'x-telegram-bot-api-secret-token': TEST_WEBHOOK_SECRET },
      'POST',
      '/api/telegram/webhook',
      { update_id: 910001 },
    )
    expect(dup.status).toBe(200)
    expect(await dup.json()).toEqual({ ok: true, deduped: true })
  })
})

describe('Direction 2A: Single-message order lifecycle, quick reply & group Mode A/B cards', () => {
  it('drives a full order lifecycle & quick reply purely via Telegram callback_query and edits cards in place', async () => {
    const calls = mockTelegramFetch()
    const runner = await seedLinkedUser('RunnerBob', 610001)
    const buyer = await seedLinkedUser('BuyerAlice', 610002)

    // Seed an offer post + accepted order
    const postId = crypto.randomUUID()
    const orderId = crypto.randomUUID()
    const now = Date.now()
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO posts (id, kind, lab_id, author_id, body, lang, status, created_at)
         VALUES (?, 'offer', NULL, ?, '五十嵐順路團', 'zh-TW', 'open', ?)`,
      ).bind(postId, runner.userId, now),
      env.DB.prepare(
        `INSERT INTO orders (id, post_id, buyer_id, runner_id, item_text, qty, meal_price_est, fee_amount, status, created_at, updated_at)
         VALUES (?, ?, ?, ?, '四季春微糖微冰', 1, 45, 10, 'accepted', ?, ?)`,
      ).bind(orderId, postId, buyer.userId, runner.userId, now, now),
    ])

    let updId = 920000
    const sendCb = (fromTgId: number, data: string) =>
      call(
        { 'x-telegram-bot-api-secret-token': TEST_WEBHOOK_SECRET },
        'POST',
        '/api/telegram/webhook',
        {
          update_id: ++updId,
          callback_query: {
            id: `cq-${updId}`,
            from: { id: fromTgId, first_name: 'U' },
            data,
          },
        },
      )

    // 1) Runner starts buying -> sends initial cards to both participants
    expect((await sendCb(runner.tgId, `oa:${orderId}:sb`)).status).toBe(200)
    let row = await env.DB.prepare('SELECT status, meal_price_actual FROM orders WHERE id = ?')
      .bind(orderId)
      .first<{ status: string; meal_price_actual: number | null }>()
    expect(row?.status).toBe('buying')
    expect(calls.filter((c) => c.method === 'sendMessage').length).toBeGreaterThanOrEqual(2)

    // 2) Runner opens quick price picker -> edits existing message in place (not spamming new messages!)
    const sendsBeforeEdit = calls.filter((c) => c.method === 'sendMessage').length
    expect((await sendCb(runner.tgId, `ov:${orderId}:p`)).status).toBe(200)
    expect(calls.filter((c) => c.method === 'editMessageText').length).toBeGreaterThanOrEqual(1)
    expect(calls.filter((c) => c.method === 'sendMessage').length).toBe(sendsBeforeEdit)

    // 3) Runner picks $50 actual price -> buying -> bought
    expect((await sendCb(runner.tgId, `op:${orderId}:50`)).status).toBe(200)
    row = await env.DB.prepare('SELECT status, meal_price_actual FROM orders WHERE id = ?')
      .bind(orderId)
      .first<{ status: string; meal_price_actual: number | null }>()
    expect(row?.status).toBe('bought')
    expect(row?.meal_price_actual).toBe(50)

    // 4) Runner sends quick reply preset #0 -> lands in `messages` + notifies buyer
    expect((await sendCb(runner.tgId, `qr:${orderId}:0`)).status).toBe(200)
    const msgRow = await env.DB.prepare(
      `SELECT m.body, m.sender_id FROM messages m
         JOIN conversations cv ON cv.id = m.conversation_id
        WHERE cv.order_id = ?`,
    )
      .bind(orderId)
      .first<{ body: string; sender_id: string }>()
    expect(msgRow?.sender_id).toBe(runner.userId)
    expect(msgRow?.body).toBeTruthy()

    // 5) Runner arrives -> Buyer picks up -> Buyer settles
    expect((await sendCb(runner.tgId, `oa:${orderId}:ar`)).status).toBe(200)
    expect((await sendCb(buyer.tgId, `oa:${orderId}:pu`)).status).toBe(200)
    expect((await sendCb(buyer.tgId, `oa:${orderId}:se`)).status).toBe(200)
    row = await env.DB.prepare('SELECT status, meal_price_actual FROM orders WHERE id = ?')
      .bind(orderId)
      .first<{ status: string; meal_price_actual: number | null }>()
    expect(row?.status).toBe('settled')

    // 6) Settled order chat is read-only even from quick reply button
    const prevCount = await env.DB.prepare(
      `SELECT COUNT(*) AS n FROM messages m JOIN conversations cv ON cv.id = m.conversation_id WHERE cv.order_id = ?`,
    )
      .bind(orderId)
      .first<{ n: number }>()
    expect((await sendCb(buyer.tgId, `qr:${orderId}:1`)).status).toBe(200)
    const afterCount = await env.DB.prepare(
      `SELECT COUNT(*) AS n FROM messages m JOIN conversations cv ON cv.id = m.conversation_id WHERE cv.order_id = ?`,
    )
      .bind(orderId)
      .first<{ n: number }>()
    expect(afterCount?.n).toBe(prevCount?.n)
  })

  it('supports user-selectable Mode A (1-tap quick grab) and Mode B (confirm) on group request cards without leaking private data', async () => {
    const calls = mockTelegramFetch()
    const author = await seedLinkedUser('ReqAuthor', 620001, 'quick')
    const helper = await seedLinkedUser('HelperCarol', 620002, 'confirm')

    // Private pickup point MUST NOT appear in group card!
    const ppId = crypto.randomUUID()
    const postId = crypto.randomUUID()
    const now = Date.now()
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO pickup_points (id, name, area, visibility, owner_id, created_at)
         VALUES (?, 'SECRET_DORM_ROOM_404', '埔里', 'private', ?, ?)`,
      ).bind(ppId, author.userId, now),
      env.DB.prepare(
        `INSERT INTO posts (id, kind, lab_id, author_id, body, lang, area, pickup_point_id, fee_offered, status, created_at)
         VALUES (?, 'request', NULL, ?, '求幫買一份池上雞腿便當', 'zh-TW', '埔里', ?, 35, 'open', ?)`,
      ).bind(postId, author.userId, ppId, now),
    ])

    // Inline query by author returns BOTH quick & confirm options, and never leaks private pickup point
    const iqRes = await call(
      { 'x-telegram-bot-api-secret-token': TEST_WEBHOOK_SECRET },
      'POST',
      '/api/telegram/webhook',
      {
        update_id: 930001,
        inline_query: {
          id: 'iq-1',
          from: { id: author.tgId, first_name: 'ReqAuthor' },
          query: '雞腿便當',
        },
      },
    )
    expect(iqRes.status).toBe(200)
    const iqCall = calls.find((c) => c.method === 'answerInlineQuery')
    expect(iqCall).toBeTruthy()
    const results = (iqCall!.body.results as { id: string; input_message_content: { message_text: string } }[]) ?? []
    expect(results.some((r) => r.id === `p:q:${postId}`)).toBe(true)
    expect(results.some((r) => r.id === `p:c:${postId}`)).toBe(true)
    expect(JSON.stringify(results)).not.toContain('SECRET_DORM_ROOM_404')
    expect(JSON.stringify(results)).not.toContain('@example.com')

    // Author chooses Mode A (quick) -> chosen_inline_result persists claim_mode='quick'
    await call(
      { 'x-telegram-bot-api-secret-token': TEST_WEBHOOK_SECRET },
      'POST',
      '/api/telegram/webhook',
      {
        update_id: 930002,
        chosen_inline_result: {
          result_id: `p:q:${postId}`,
          from: { id: author.tgId, first_name: 'ReqAuthor' },
          inline_message_id: 'inl-msg-quick-1',
          query: '雞腿便當',
        },
      },
    )

    // Helper Carol taps 1-tap quick claim in group -> claims post & creates order!
    const claimRes = await call(
      { 'x-telegram-bot-api-secret-token': TEST_WEBHOOK_SECRET },
      'POST',
      '/api/telegram/webhook',
      {
        update_id: 930003,
        callback_query: {
          id: 'cq-quick-claim',
          from: { id: helper.tgId, first_name: 'HelperCarol' },
          inline_message_id: 'inl-msg-quick-1',
          data: `pclm:${postId}`,
        },
      },
    )
    expect(claimRes.status).toBe(200)

    const updatedPost = await env.DB.prepare('SELECT status FROM posts WHERE id = ?')
      .bind(postId)
      .first<{ status: string }>()
    expect(updatedPost?.status).toBe('claimed')

    const createdOrder = await env.DB.prepare(
      'SELECT buyer_id, runner_id, status FROM orders WHERE post_id = ?',
    )
      .bind(postId)
      .first<{ buyer_id: string; runner_id: string; status: string }>()
    expect(createdOrder).toEqual({
      buyer_id: author.userId,
      runner_id: helper.userId,
      status: 'accepted',
    })
  })

  it('responds to /help, /feed, and /orders@foodwho_bot in groups without admin permission and keeps personal orders private', async () => {
    const calls = mockTelegramFetch()
    const member = await seedLinkedUser('GroupUser', 31001)
    const runner = await seedLinkedUser('GroupRunner', 31002)
    const sendWebhook = (payload: Record<string, unknown>) =>
      call({ 'x-telegram-bot-api-secret-token': TEST_WEBHOOK_SECRET }, 'POST', '/api/telegram/webhook', payload)

    // Seed an open offer post + active order for member
    const postId = 'grp-cmd-post-1'
    const orderId = 'grp-cmd-ord-1'
    const now = Date.now()
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO posts (id, lab_id, author_id, kind, body, cutoff_at, status, created_at)
         VALUES (?, NULL, ?, 'offer', '50 嵐珍珠鮮奶茶團', ?, 'open', ?)`,
      ).bind(postId, runner.userId, now + 3600_000, now),
      env.DB.prepare(
        `INSERT INTO orders (id, post_id, buyer_id, runner_id, item_text, qty, fee_amount, status, source, created_at, updated_at)
         VALUES (?, ?, ?, ?, '秘密備註波霸微糖', 1, 15, 'accepted', 'post', ?, ?)`,
      ).bind(orderId, postId, member.userId, runner.userId, now, now),
    ])

    // 1) /help@foodwho_bot in supergroup -> replies in group using Direct Link URLs (never web_app!)
    const helpRes = await sendWebhook({
      update_id: 940001,
      message: {
        message_id: 77,
        from: { id: member.tgId, first_name: 'GroupUser' },
        chat: { id: -100999888, type: 'supergroup' },
        text: '/help@foodwho_bot',
      },
    })
    expect(helpRes.status).toBe(200)
    const helpSend = calls.find(
      (c) => c.method === 'sendMessage' && String(c.body.chat_id) === '-100999888',
    )
    expect(helpSend).toBeTruthy()
    expect(JSON.stringify(helpSend!.body.reply_markup)).not.toContain('"web_app"')
    expect(JSON.stringify(helpSend!.body.reply_markup)).toContain('t.me/foodwho_bot')

    // 2) /feed@foodwho_bot in supergroup -> lists open posts
    calls.length = 0
    const feedRes = await sendWebhook({
      update_id: 940002,
      message: {
        message_id: 78,
        from: { id: member.tgId, first_name: 'GroupUser' },
        chat: { id: -100999888, type: 'supergroup' },
        text: '/feed@foodwho_bot',
      },
    })
    expect(feedRes.status).toBe(200)
    const feedSend = calls.find(
      (c) => c.method === 'sendMessage' && String(c.body.chat_id) === '-100999888',
    )
    expect(feedSend).toBeTruthy()
    expect(String(feedSend!.body.text)).toContain('50 嵐')

    // 3) /orders@foodwho_bot in supergroup -> sends private card to DM, privacy-safe reply to group
    calls.length = 0
    const ordRes = await sendWebhook({
      update_id: 940003,
      message: {
        message_id: 79,
        from: { id: member.tgId, first_name: 'GroupUser' },
        chat: { id: -100999888, type: 'supergroup' },
        text: '/orders@foodwho_bot',
      },
    })
    expect(ordRes.status).toBe(200)
    const dmSend = calls.find(
      (c) => c.method === 'sendMessage' && String(c.body.chat_id) === String(member.tgId),
    )
    const grpSend = calls.find(
      (c) => c.method === 'sendMessage' && String(c.body.chat_id) === '-100999888',
    )
    expect(dmSend).toBeTruthy()
    expect(String(dmSend!.body.text)).toContain('秘密備註波霸微糖')
    expect(grpSend).toBeTruthy()
    expect(String(grpSend!.body.text)).toContain('私訊')
    expect(String(grpSend!.body.text)).not.toContain('秘密備註波霸微糖')

    // 4) /orders@other_bot -> ignored completely
    calls.length = 0
    const otherRes = await sendWebhook({
      update_id: 940004,
      message: {
        message_id: 80,
        from: { id: member.tgId, first_name: 'GroupUser' },
        chat: { id: -100999888, type: 'supergroup' },
        text: '/orders@someone_else_bot',
      },
    })
    expect(otherRes.status).toBe(200)
    expect(calls.length).toBe(0)
  })
})
