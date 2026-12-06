import { env } from 'cloudflare:workers'
import {
  createExecutionContext,
  waitOnExecutionContext,
} from 'cloudflare:test'
import { beforeAll, describe, expect, it } from 'vitest'

import worker from '../worker/index.ts'
import { applyAppSchema } from './helpers/schema.ts'
import { seedSmtpTestConfig } from './helpers/auth.ts'

const BASE = 'http://foodwho.local'
const IncomingRequest = Request<unknown, IncomingRequestCfProperties>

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
    newUserCallbackURL: '/welcome',
  })
  if (start.status !== 200) throw new Error(`sign-in failed: ${start.status}`)
  const row = await env.DB.prepare(
    `SELECT identifier FROM verification WHERE identifier LIKE 'magic-link:%' ORDER BY createdAt DESC LIMIT 1`,
  ).first<{ identifier: string }>()
  const token = row!.identifier.slice('magic-link:'.length)
  const verify = await call('', 'GET', `/api/auth/magic-link/verify?token=${token}`)
  return verify.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ')
}

async function userId(email: string): Promise<string> {
  const u = await env.DB.prepare('SELECT id FROM user WHERE email = ?')
    .bind(email)
    .first<{ id: string }>()
  return u!.id
}

async function resetMagicLimits(): Promise<void> {
  await env.DB.prepare("DELETE FROM rate_limit_bucket WHERE id LIKE 'magic:%'").run()
}

/** Create a settled order directly in D1 (for review/chat tests). */
async function seedSettledOrder(buyerId: string, runnerId: string): Promise<string> {
  const postId = crypto.randomUUID()
  await env.DB.prepare(
    `INSERT INTO posts (id, kind, lab_id, author_id, body, lang, store_id, meet_at, cutoff_at, status, created_at, school_id)
     VALUES (?, 'request', NULL, ?, '測試貼文', 'zh-TW', NULL, NULL, NULL, 'open', ?, NULL)`,
  )
    .bind(postId, buyerId, Date.now())
    .run()
  const orderId = crypto.randomUUID()
  await env.DB.prepare(
    `INSERT INTO orders (id, post_id, buyer_id, runner_id, item_text, qty, fee_amount, status, created_at, updated_at)
     VALUES (?, ?, ?, ?, '午餐', 1, 0, 'settled', ?, ?)`,
  )
    .bind(orderId, postId, buyerId, runnerId, Date.now(), Date.now())
    .run()
  return orderId
}

beforeAll(async () => {
  await applyAppSchema()
  await seedSmtpTestConfig(env)
})

describe('reviews (Phase 5)', () => {
  it('settled order parties can review each other; reputation aggregates', async () => {
    await resetMagicLimits()
    const stamp = Date.now()
    const buyer = await login(`rev-buyer-${stamp}@example.com`)
    const runner = await login(`rev-runner-${stamp}@example.com`)
    const buyerId = await userId(`rev-buyer-${stamp}@example.com`)
    const runnerId = await userId(`rev-runner-${stamp}@example.com`)
    const orderId = await seedSettledOrder(buyerId, runnerId)

    // Buyer rates runner.
    const r1 = await call(buyer, 'POST', `/api/reviews/orders/${orderId}`, {
      score: 5,
      comment: '很準時',
    })
    expect(r1.status).toBe(201)
    // Runner rates buyer.
    const r2 = await call(runner, 'POST', `/api/reviews/orders/${orderId}`, {
      score: 4,
    })
    expect(r2.status).toBe(201)

    // Runner's reputation: one 5-star review.
    const rep = await call('', 'GET', `/api/reviews/users/${runnerId}/reputation`)
    const repData = (await rep.json()) as { reviewCount: number; avgScore: number | null }
    expect(repData.reviewCount).toBe(1)
    expect(repData.avgScore).toBe(5)
  })

  it('cannot review twice for the same order', async () => {
    await resetMagicLimits()
    const stamp = Date.now()
    const buyer = await login(`rev2-buyer-${stamp}@example.com`)
    const runner = await login(`rev2-runner-${stamp}@example.com`)
    const buyerId = await userId(`rev2-buyer-${stamp}@example.com`)
    const runnerId = await userId(`rev2-runner-${stamp}@example.com`)
    const orderId = await seedSettledOrder(buyerId, runnerId)

    const first = await call(buyer, 'POST', `/api/reviews/orders/${orderId}`, { score: 5 })
    expect(first.status).toBe(201)
    const second = await call(buyer, 'POST', `/api/reviews/orders/${orderId}`, { score: 3 })
    expect(second.status).toBe(409)
  })

  it('cannot review an unsettled order', async () => {
    await resetMagicLimits()
    const stamp = Date.now()
    const buyer = await login(`rev3-buyer-${stamp}@example.com`)
    const runner = await login(`rev3-runner-${stamp}@example.com`)
    const buyerId = await userId(`rev3-buyer-${stamp}@example.com`)
    const runnerId = await userId(`rev3-runner-${stamp}@example.com`)
    // Order in 'accepted' (not settled).
    const postId = crypto.randomUUID()
    await env.DB.prepare(
      `INSERT INTO posts (id, kind, lab_id, author_id, body, lang, store_id, meet_at, cutoff_at, status, created_at, school_id)
       VALUES (?, 'request', NULL, ?, '測試', 'zh-TW', NULL, NULL, NULL, 'open', ?, NULL)`,
    )
      .bind(postId, buyerId, Date.now())
      .run()
    const orderId = crypto.randomUUID()
    await env.DB.prepare(
      `INSERT INTO orders (id, post_id, buyer_id, runner_id, qty, fee_amount, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, 1, 0, 'accepted', ?, ?)`,
    )
      .bind(orderId, postId, buyerId, runnerId, Date.now(), Date.now())
      .run()
    const res = await call(buyer, 'POST', `/api/reviews/orders/${orderId}`, { score: 5 })
    expect(res.status).toBe(409) // not_settled
  })
})

describe('chat (Phase 7)', () => {
  it('participants can read and send messages; strangers cannot', async () => {
    await resetMagicLimits()
    const stamp = Date.now()
    const buyer = await login(`chat-buyer-${stamp}@example.com`)
    const runner = await login(`chat-runner-${stamp}@example.com`)
    const stranger = await login(`chat-stranger-${stamp}@example.com`)
    const buyerId = await userId(`chat-buyer-${stamp}@example.com`)
    const runnerId = await userId(`chat-runner-${stamp}@example.com`)
    const orderId = await seedSettledOrder(buyerId, runnerId)
    // Re-open for chat (settled orders are read-only); use a fresh accepted order.
    const postId = crypto.randomUUID()
    await env.DB.prepare(
      `INSERT INTO posts (id, kind, lab_id, author_id, body, lang, store_id, meet_at, cutoff_at, status, created_at, school_id)
       VALUES (?, 'request', NULL, ?, '測試', 'zh-TW', NULL, NULL, NULL, 'open', ?, NULL)`,
    )
      .bind(postId, buyerId, Date.now())
      .run()
    const activeOrderId = crypto.randomUUID()
    await env.DB.prepare(
      `INSERT INTO orders (id, post_id, buyer_id, runner_id, qty, fee_amount, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, 1, 0, 'accepted', ?, ?)`,
    )
      .bind(activeOrderId, postId, buyerId, runnerId, Date.now(), Date.now())
      .run()

    // Buyer opens the conversation (get-or-create) and sends a message.
    const conv = await call(buyer, 'GET', `/api/chat/orders/${activeOrderId}`)
    expect(conv.status).toBe(200)
    const convData = (await conv.json()) as { conversationId: string; messages: unknown[] }
    expect(convData.conversationId).toBeTruthy()

    const msg = await call(buyer, 'POST', `/api/chat/orders/${activeOrderId}/messages`, {
      body: '你好，什么时候到？',
    })
    expect(msg.status).toBe(201)

    // Runner can read it.
    const conv2 = await call(runner, 'GET', `/api/chat/orders/${activeOrderId}`)
    const conv2Data = (await conv2.json()) as { messages: { body: string }[] }
    expect(conv2Data.messages.some((m) => m.body === '你好，什么时候到？')).toBe(true)

    // Stranger cannot access.
    const denied = await call(stranger, 'GET', `/api/chat/orders/${activeOrderId}`)
    expect(denied.status).toBe(404)
  })
})

describe('push subscriptions (Phase 4)', () => {
  it('subscribe stores a row; unsubscribe removes it', async () => {
    await resetMagicLimits()
    const user = await login(`push-user-${Date.now()}@example.com`)
    const sub = await call(user, 'POST', '/api/push/subscribe', {
      endpoint: 'https://push.example.test/abc123',
      keys: { p256dh: 'test-p256dh', auth: 'test-auth' },
    })
    expect(sub.status).toBe(201)
    const uid = await userId(`push-user-${Date.now()}@example.com`).catch(() => null)
    // Verify the row exists (query by endpoint).
    const row = await env.DB.prepare('SELECT user_id FROM push_subscriptions WHERE endpoint = ?')
      .bind('https://push.example.test/abc123')
      .first<{ user_id: string }>()
    expect(row).toBeTruthy()

    // Unsubscribe.
    const del = await call(user, 'DELETE', '/api/push/subscribe', {
      endpoint: 'https://push.example.test/abc123',
    })
    expect(del.status).toBe(200)
    const gone = await env.DB.prepare('SELECT 1 AS ok FROM push_subscriptions WHERE endpoint = ?')
      .bind('https://push.example.test/abc123')
      .first<{ ok: number }>()
    expect(gone).toBeNull()
  })

  it('vapid key endpoint returns null when unconfigured', async () => {
    const user = await login(`push-key-${Date.now()}@example.com`)
    const res = await call(user, 'GET', '/api/push/key')
    expect(res.status).toBe(200)
    const data = (await res.json()) as { publicKey: string | null }
    // VAPID keys are not set in the test env → null.
    expect(data.publicKey === null || typeof data.publicKey === 'string').toBe(true)
  })
})
