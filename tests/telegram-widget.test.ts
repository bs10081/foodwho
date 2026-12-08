import { deflateSync } from 'node:zlib'
import { env } from 'cloudflare:workers'
import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

import worker from '../worker/index.ts'
import {
  encodeOrderWidgetState,
  ORDER_WIDGET_HTML,
  WIDGET_MAX_RAW_BYTES,
  WIDGET_MAX_STATE_BYTES,
  WIDGET_MAX_ZLIB_BYTES,
} from '../worker/telegram/widgets/order-widget.ts'
import { syncTelegramOrderCards } from '../worker/telegram/sync.ts'
import { applyAppSchema } from './helpers/schema.ts'
import { seedSmtpTestConfig } from './helpers/auth.ts'

const BASE = 'http://foodwho.local'
const TEST_BOT_TOKEN = '123456789:TEST_WIDGET_TOKEN'
const TEST_WEBHOOK_SECRET = 'widget-wh-secret'
const IncomingRequest = Request<unknown, IncomingRequestCfProperties>

function tgEnv(mode: 'auto' | 'widget' | 'card'): Env {
  return {
    ...env,
    TELEGRAM_BOT_TOKEN: TEST_BOT_TOKEN,
    TELEGRAM_WEBHOOK_SECRET: TEST_WEBHOOK_SECRET,
    TELEGRAM_BOT_USERNAME: 'foodwho_bot',
    TELEGRAM_WIDGET_MODE: mode,
  }
}

beforeAll(async () => {
  await applyAppSchema()
  await seedSmtpTestConfig(env)
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('Direction 2B: Bot API 10.4 Native HTML Widget spec & auto-fallback', () => {
  it('enforces hard Telegram Widget size limits (raw <= 32KB, zlib <= 4KB, chat_data <= 1024B)', () => {
    const enc = new TextEncoder()
    const rawBytes = enc.encode(ORDER_WIDGET_HTML).length
    const zlibBytes = deflateSync(Buffer.from(ORDER_WIDGET_HTML, 'utf8'), { level: 9 }).length

    expect(rawBytes).toBeLessThanOrEqual(WIDGET_MAX_RAW_BYTES)
    expect(zlibBytes).toBeLessThanOrEqual(WIDGET_MAX_ZLIB_BYTES)

    // Worst-case heavy CJK payload must still fit strictly within 1,024 UTF-8 bytes
    const heavyState = encodeOrderWidgetState({
      orderId: crypto.randomUUID(),
      role: 'runner',
      lang: 'zh-TW',
      status: 'buying',
      storeOrTitle: '埔里超級無敵長店名招牌手工嫩仙草芋圓粉粿豆花專門店總店',
      itemText: '大杯珍珠厚鮮奶茶去冰微糖加椰果加布丁加仙草凍不要吸管',
      qty: 3,
      priceActual: 185,
      priceEst: 180,
      fee: 35,
      counterparty: '國立暨南國際大學資訊工程學系同學',
      pickupPoint: '管理學院一樓中庭大廳電梯旁座位區',
      latestNote: '正在排隊結帳中預計大約十分鐘後抵達一樓大廳請準備零錢謝謝',
      nextActions: ['mark_bought', 'arrived', 'settle', 'cancel'],
      openUrl: 'https://t.me/foodwho_bot?startapp=o_12345678-1234-1234-1234-1234567890ab',
    })
    expect(enc.encode(heavyState).length).toBeLessThanOrEqual(WIDGET_MAX_STATE_BYTES)
    expect(() => JSON.parse(heavyState)).not.toThrow()
  })

  it('sends native HTML widget in widget mode and handles widget_query + editMessageWidgetData', async () => {
    const calls: { method: string; body: Record<string, unknown> }[] = []
    let msgSeq = 500
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      const method = url.split('/').pop() ?? ''
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {}
      calls.push({ method, body })
      if (method === 'sendWidget' || method === 'sendMessage') {
        return new Response(
          JSON.stringify({ ok: true, result: { message_id: ++msgSeq, chat: { id: Number(body.chat_id) } } }),
          { status: 200 },
        )
      }
      return new Response(JSON.stringify({ ok: true, result: true }), { status: 200 })
    })

    const now = Date.now()
    const runnerId = crypto.randomUUID()
    const buyerId = crypto.randomUUID()
    const postId = crypto.randomUUID()
    const orderId = crypto.randomUUID()
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO user (id, name, email, emailVerified, lang, notifyEmail, createdAt, updatedAt)
         VALUES (?, 'WRunner', ?, 1, 'zh-TW', 0, ?, ?)`,
      ).bind(runnerId, `wr-${now}@example.com`, now, now),
      env.DB.prepare(
        `INSERT INTO user (id, name, email, emailVerified, lang, notifyEmail, createdAt, updatedAt)
         VALUES (?, 'WBuyer', ?, 1, 'zh-TW', 0, ?, ?)`,
      ).bind(buyerId, `wb-${now}@example.com`, now, now),
      env.DB.prepare(
        `INSERT INTO telegram_links (user_id, telegram_user_id, chat_id, username, first_name, notify_enabled, group_claim_mode, linked_at, updated_at)
         VALUES (?, '710001', '710001', 'w_runner', 'WRunner', 1, 'confirm', ?, ?)`,
      ).bind(runnerId, now, now),
      env.DB.prepare(
        `INSERT INTO telegram_links (user_id, telegram_user_id, chat_id, username, first_name, notify_enabled, group_claim_mode, linked_at, updated_at)
         VALUES (?, '710002', '710002', 'w_buyer', 'WBuyer', 1, 'confirm', ?, ?)`,
      ).bind(buyerId, now, now),
      env.DB.prepare(
        `INSERT INTO posts (id, kind, lab_id, author_id, body, lang, status, created_at)
         VALUES (?, 'offer', NULL, ?, '八方雲集水餃團', 'zh-TW', 'open', ?)`,
      ).bind(postId, runnerId, now),
      env.DB.prepare(
        `INSERT INTO orders (id, post_id, buyer_id, runner_id, item_text, qty, meal_price_est, fee_amount, status, created_at, updated_at)
         VALUES (?, ?, ?, ?, '招牌鍋貼 10 顆', 1, 75, 10, 'accepted', ?, ?)`,
      ).bind(orderId, postId, buyerId, runnerId, now, now),
    ])

    // Initial sync sends native Bot API 10.4 HTML widgets!
    await syncTelegramOrderCards(tgEnv('widget'), orderId)
    expect(calls.filter((c) => c.method === 'sendWidget').length).toBe(2)

    // Runner taps "Mark bought $80" inside the sandboxed HTML Widget -> widget_query!
    const request = new IncomingRequest(`${BASE}/api/telegram/webhook`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-telegram-bot-api-secret-token': TEST_WEBHOOK_SECRET,
      },
      body: JSON.stringify({
        update_id: 950001,
        widget_query: {
          id: 'wq-101',
          from: { id: 710001, first_name: 'WRunner' },
          data: JSON.stringify({ t: 'ord', id: orderId, a: 'mb', p: 80 }),
        },
      }),
    })
    const ctx = createExecutionContext()
    const res = await worker.fetch(request, tgEnv('widget'), ctx)
    await waitOnExecutionContext(ctx)
    expect(res.status).toBe(200)

    const updated = await env.DB.prepare('SELECT status, meal_price_actual FROM orders WHERE id = ?')
      .bind(orderId)
      .first<{ status: string; meal_price_actual: number | null }>()
    expect(updated).toEqual({ status: 'bought', meal_price_actual: 80 })
    expect(calls.some((c) => c.method === 'answerWidgetQuery' && c.body.widget_query_id === 'wq-101')).toBe(true)
    expect(calls.filter((c) => c.method === 'editMessageWidgetData').length).toBe(2)
  })

  it('auto-falls back seamlessly to Interactive Card when production returns INPUT_MEDIA_WIDGET_NOT_ALLOWED', async () => {
    // Clear any prior cooldown key
    await env.CACHE.delete('tg:widget:blocked')

    const calls: string[] = []
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      const method = url.split('/').pop() ?? ''
      calls.push(method)
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {}
      if (method === 'sendWidget') {
        return new Response(
          JSON.stringify({
            ok: false,
            error_code: 400,
            description: 'Bad Request: INPUT_MEDIA_WIDGET_NOT_ALLOWED',
          }),
          { status: 400 },
        )
      }
      return new Response(
        JSON.stringify({ ok: true, result: { message_id: 888, chat: { id: Number(body.chat_id) } } }),
        { status: 200 },
      )
    })

    const now = Date.now()
    const u1 = crypto.randomUUID()
    const u2 = crypto.randomUUID()
    const postId = crypto.randomUUID()
    const orderId = crypto.randomUUID()
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO user (id, name, email, emailVerified, lang, notifyEmail, createdAt, updatedAt)
         VALUES (?, 'AutoR', ?, 1, 'zh-TW', 0, ?, ?)`,
      ).bind(u1, `ar-${now}@example.com`, now, now),
      env.DB.prepare(
        `INSERT INTO user (id, name, email, emailVerified, lang, notifyEmail, createdAt, updatedAt)
         VALUES (?, 'AutoB', ?, 1, 'zh-TW', 0, ?, ?)`,
      ).bind(u2, `ab-${now}@example.com`, now, now),
      env.DB.prepare(
        `INSERT INTO telegram_links (user_id, telegram_user_id, chat_id, username, first_name, notify_enabled, group_claim_mode, linked_at, updated_at)
         VALUES (?, '720001', '720001', 'auto_r', 'AutoR', 1, 'confirm', ?, ?)`,
      ).bind(u1, now, now),
      env.DB.prepare(
        `INSERT INTO posts (id, kind, lab_id, author_id, body, lang, status, created_at)
         VALUES (?, 'offer', NULL, ?, '滷味團', 'zh-TW', 'open', ?)`,
      ).bind(postId, u1, now),
      env.DB.prepare(
        `INSERT INTO orders (id, post_id, buyer_id, runner_id, item_text, qty, fee_amount, status, created_at, updated_at)
         VALUES (?, ?, ?, ?, '王子麵＋高麗菜', 1, 10, 'accepted', ?, ?)`,
      ).bind(orderId, postId, u2, u1, now, now),
    ])

    await syncTelegramOrderCards(tgEnv('auto'), orderId)

    // Tried sendWidget once, got INPUT_MEDIA_WIDGET_NOT_ALLOWED, immediately fell back to sendMessage!
    expect(calls).toEqual(['sendWidget', 'sendMessage'])
    const tracked = await env.DB.prepare(
      'SELECT render_mode, message_id FROM telegram_order_messages WHERE order_id = ? AND user_id = ?',
    )
      .bind(orderId, u1)
      .first<{ render_mode: string; message_id: number }>()
    expect(tracked).toEqual({ render_mode: 'card', message_id: 888 })

    // Cooldown cached in KV so future messages skip sendWidget until expiry
    expect(await env.CACHE.get('tg:widget:blocked')).toBe('1')
  })
})
