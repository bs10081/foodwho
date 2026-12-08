import { env } from 'cloudflare:workers'
import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

import worker from '../worker/index.ts'
import {
  fallbackQuickReplies,
  parseSmartRepliesJson,
} from '../worker/ai/smart-reply.ts'
import { processNotification } from '../worker/notify/service.ts'
import { applyAppSchema } from './helpers/schema.ts'
import { seedSmtpTestConfig } from './helpers/auth.ts'

const BASE = 'http://foodwho.local'
const TEST_BOT_TOKEN = '123456789:TEST_BOT_SMART_REPLY'
const TEST_WEBHOOK_SECRET = 'wh-secret-smart-999'
const IncomingRequest = Request<unknown, IncomingRequestCfProperties>

function testEnv(overrides?: Partial<Env>): Env {
  return {
    ...env,
    TELEGRAM_BOT_TOKEN: TEST_BOT_TOKEN,
    TELEGRAM_WEBHOOK_SECRET: TEST_WEBHOOK_SECRET,
    TELEGRAM_BOT_USERNAME: 'foodwho_bot',
    TELEGRAM_WIDGET_MODE: 'card',
    AI_CUSTOM_URL: 'https://local-ai.test/v1',
    AI_CUSTOM_MODEL: 'qwen-local-test',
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
  const req = new IncomingRequest(`${BASE}${path}`, {
    method,
    headers: {
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const ctx = createExecutionContext()
  const res = await worker.fetch(req, customEnv ?? testEnv(), ctx)
  await waitOnExecutionContext(ctx)
  return res
}

async function loginMagic(email: string, name: string): Promise<{ cookie: string; userId: string }> {
  const start = await call({}, 'POST', '/api/auth/sign-in/magic-link', {
    email,
    name,
    callbackURL: '/',
  })
  expect(start.status).toBe(200)
  const ver = await env.DB.prepare(
    `SELECT identifier FROM verification WHERE identifier LIKE 'magic-link:%' ORDER BY createdAt DESC LIMIT 1`,
  ).first<{ identifier: string }>()
  const token = ver!.identifier.slice('magic-link:'.length)
  const vRes = await call({}, 'GET', `/api/auth/magic-link/verify?token=${encodeURIComponent(token)}`)
  const cookie = vRes.headers
    .getSetCookie()
    .map((c) => c.split(';')[0])
    .join('; ')
  const u = await env.DB.prepare('SELECT id FROM user WHERE email = ?')
    .bind(email)
    .first<{ id: string }>()
  return { cookie, userId: u!.id }
}

async function linkTelegram(userId: string, tgId: number, firstName: string) {
  const now = Date.now()
  await env.DB.prepare(
    `INSERT INTO telegram_links
       (user_id, telegram_user_id, chat_id, username, first_name, notify_enabled, group_claim_mode, linked_at, updated_at)
     VALUES (?, ?, ?, ?, ?, 1, 'confirm', ?, ?)
     ON CONFLICT (user_id) DO UPDATE SET telegram_user_id = excluded.telegram_user_id, chat_id = excluded.chat_id`,
  )
    .bind(userId, String(tgId), String(tgId), `${firstName}_tg`, firstName, now, now)
    .run()
}

beforeAll(async () => {
  await applyAppSchema()
  await seedSmtpTestConfig(env)
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('Smart quick replies: parser & role-aware fallbacks', () => {
  it('strips reasoning tags/fences and never gives buyer pickup phrases to a runner', () => {
    const parsed = parseSmartRepliesJson(
      '<think>buyer asked how to bind account</think>\n```json\n{"replies":["進設定頁點連結 TG","登入頁可綁信箱","等我一下我教你","進設定頁點連結 TG"]}\n```',
    )
    expect(parsed).toEqual(['進設定頁點連結 TG', '登入頁可綁信箱', '等我一下我教你'])

    for (const status of ['requested', 'accepted', 'buying', 'bought', 'at_pickup', 'picked_up']) {
      const runnerReplies = fallbackQuickReplies('runner', status, 'zh-TW')
      expect(runnerReplies.length).toBe(3)
      expect(runnerReplies.join(' ')).not.toContain('我馬上去拿')
    }

    const buyerAtPickup = fallbackQuickReplies('buyer', 'at_pickup', 'zh-TW')
    expect(buyerAtPickup[0]).toContain('馬上去拿')
  })
})

describe('End-to-end AI smart replies, ForceReply, swipe-to-reply, and join dedupe', () => {
  it('enriches Telegram chat alerts via Local AI, supports sr callback + ForceReply + swipe-to-reply + Mini App suggestions', async () => {
    const tgCalls: { method: string; body: Record<string, unknown> }[] = []
    let aiCallCount = 0
    let nextMsgId = 500

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {}
      if (url.startsWith('https://local-ai.test/')) {
        aiCallCount++
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    replies: ['進設定頁點連結 TG', '登入頁可綁信箱', '等我一下我教你'],
                  }),
                },
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        )
      }
      const method = url.split('/').pop() ?? ''
      tgCalls.push({ method, body })
      if (method === 'sendMessage') {
        return new Response(
          JSON.stringify({
            ok: true,
            result: { message_id: ++nextMsgId, chat: { id: Number(body.chat_id) || 1 } },
          }),
          { status: 200 },
        )
      }
      return new Response(JSON.stringify({ ok: true, result: true }), { status: 200 })
    })

    const runner = await loginMagic('sr-runner@foodwho.test', 'RegRunner')
    const buyer = await loginMagic('sr-buyer@foodwho.test', 'ShengBuyer')
    await linkTelegram(runner.userId, 88101, 'RegRunner')
    await linkTelegram(buyer.userId, 88102, 'ShengBuyer')

    const now = Date.now()
    const postId = 'sr-post-50lan'
    const orderId = 'sr-ord-50lan'
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO posts (id, lab_id, author_id, kind, body, cutoff_at, status, created_at)
         VALUES (?, NULL, ?, 'offer', '下班經過 50 嵐順路幫買', ?, 'open', ?)`,
      ).bind(postId, runner.userId, now + 3600_000, now),
      env.DB.prepare(
        `INSERT INTO orders (id, post_id, buyer_id, runner_id, item_text, note, qty, fee_amount, status, source, created_at, updated_at)
         VALUES (?, ?, ?, ?, '四季春青茶', '微糖微冰', 1, 0, 'accepted', 'post', ?, ?)`,
      ).bind(orderId, postId, buyer.userId, runner.userId, now, now),
    ])

    // 1) Buyer sends "怎麼綁定？" via chat API -> triggers 2-phase Telegram alert + Local AI enrichment
    const sendRes = await call({ cookie: buyer.cookie }, 'POST', `/api/chat/orders/${orderId}/messages`, {
      body: '怎麼綁定？',
    })
    expect(sendRes.status).toBe(201)

    // Phase 1 sent instant alert; Phase 2 called Local AI and patched buttons via editMessageReplyMarkup
    const initialSend = tgCalls.find(
      (c) => c.method === 'sendMessage' && String(c.body.chat_id) === '88101',
    )
    expect(initialSend).toBeTruthy()
    expect(String(initialSend!.body.text)).toContain('怎麼綁定？')

    const enrichedMarkupCall = tgCalls.find((c) => c.method === 'editMessageReplyMarkup')
    expect(enrichedMarkupCall).toBeTruthy()
    const markupStr = JSON.stringify(enrichedMarkupCall!.body.reply_markup)
    expect(markupStr).toContain('進設定頁點連結 TG')
    expect(markupStr).toContain('fr:' + orderId)

    // Extract sr:<token>:0 callback_data from enriched markup
    const srMatch = markupStr.match(/sr:[a-f0-9]+:0/)
    expect(srMatch?.[0]).toBeTruthy()
    const srCallback = srMatch![0]
    expect(aiCallCount).toBe(1)

    // 2) Runner opens Mini App suggestions API -> hits warm KV cache (no 2nd AI call!)
    const sugRes = await call(
      { cookie: runner.cookie },
      'GET',
      `/api/chat/orders/${orderId}/suggestions?lang=zh-TW`,
    )
    expect(sugRes.status).toBe(200)
    const sugJson = (await sugRes.json()) as { replies: string[]; source: string }
    expect(sugJson.source).toBe('ai')
    expect(sugJson.replies).toEqual(['進設定頁點連結 TG', '登入頁可綁信箱', '等我一下我教你'])
    expect(aiCallCount).toBe(1)

    // 3) Runner taps AI smart reply button sr:<token>:0 in Telegram
    const alertMsgId = Number(enrichedMarkupCall!.body.message_id)
    tgCalls.length = 0
    const cbRes = await call(
      { 'x-telegram-bot-api-secret-token': TEST_WEBHOOK_SECRET },
      'POST',
      '/api/telegram/webhook',
      {
        update_id: 950001,
        callback_query: {
          id: 'cq-sr-1',
          from: { id: 88101, first_name: 'RegRunner' },
          message: { message_id: alertMsgId, chat: { id: 88101, type: 'private' } },
          data: srCallback,
        },
      },
    )
    expect(cbRes.status).toBe(200)
    const editedAlert = tgCalls.find((c) => c.method === 'editMessageText')
    expect(editedAlert).toBeTruthy()
    expect(String(editedAlert!.body.text)).toContain('已回覆：')
    expect(String(editedAlert!.body.text)).toContain('進設定頁點連結 TG')

    // 4) Runner taps ForceReply button fr:<orderId> -> Bot sends force_reply prompt
    tgCalls.length = 0
    const frRes = await call(
      { 'x-telegram-bot-api-secret-token': TEST_WEBHOOK_SECRET },
      'POST',
      '/api/telegram/webhook',
      {
        update_id: 950002,
        callback_query: {
          id: 'cq-fr-1',
          from: { id: 88101, first_name: 'RegRunner' },
          message: { message_id: alertMsgId, chat: { id: 88101, type: 'private' } },
          data: `fr:${orderId}`,
        },
      },
    )
    expect(frRes.status).toBe(200)
    const forceReplyCall = tgCalls.find(
      (c) => c.method === 'sendMessage' && (c.body.reply_markup as { force_reply?: boolean })?.force_reply === true,
    )
    expect(forceReplyCall).toBeTruthy()
    const promptMsgId = nextMsgId // last allocated sendMessage id

    // 5) Runner swipe-replies directly in Telegram chat -> forwarded into Foodwho messages!
    tgCalls.length = 0
    const swipeRes = await call(
      { 'x-telegram-bot-api-secret-token': TEST_WEBHOOK_SECRET },
      'POST',
      '/api/telegram/webhook',
      {
        update_id: 950003,
        message: {
          message_id: 700,
          from: { id: 88101, first_name: 'RegRunner' },
          chat: { id: 88101, type: 'private' },
          text: '打開設定頁點一下連結 Telegram 就好囉！',
          reply_to_message: { message_id: promptMsgId },
        },
      },
    )
    expect(swipeRes.status).toBe(200)
    const dbMsgs = await env.DB.prepare(
      `SELECT m.body FROM messages m JOIN conversations c ON c.id = m.conversation_id WHERE c.order_id = ? ORDER BY m.created_at ASC`,
    )
      .bind(orderId)
      .all<{ body: string }>()
    const bodies = (dbMsgs.results ?? []).map((r) => r.body)
    expect(bodies).toContain('進設定頁點連結 TG')
    expect(bodies).toContain('打開設定頁點一下連結 Telegram 就好囉！')

    // 6) Deduplicate join_notify when runner already has a live Order Card for this post
    await env.DB.prepare(
      `INSERT INTO telegram_order_messages
         (id, order_id, user_id, chat_id, message_id, render_mode, role, last_status, created_at, updated_at)
       VALUES (?, ?, ?, '88101', 999, 'card', 'runner', 'accepted', ?, ?)`,
    )
      .bind(crypto.randomUUID(), orderId, runner.userId, now, now)
      .run()

    await env.DB.prepare('UPDATE user SET notifyEmail = 0 WHERE id = ?')
      .bind(runner.userId)
      .run()
    tgCalls.length = 0
    const notifRes = await processNotification(testEnv(), {
      kind: 'join_notify',
      postId,
      actorName: 'ShengBuyer',
      itemText: '四季春青茶',
      dedupeSuffix: 'dedupe-test-1',
    })
    expect(notifRes.created).toBe(1)
    // In-app row created, but NO duplicate Telegram sendMessage!
    expect(tgCalls.filter((c) => c.method === 'sendMessage').length).toBe(0)
  })
})
