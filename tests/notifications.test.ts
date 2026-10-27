import { env } from 'cloudflare:workers'
import {
  createExecutionContext,
  waitOnExecutionContext,
} from 'cloudflare:test'
import { beforeAll, describe, expect, it } from 'vitest'

import worker from '../worker/index.ts'
import { processNotification } from '../worker/notify/service.ts'
import { renderNotification } from '../worker/notify/templates.ts'
import sql0001 from '../migrations/0001_init.sql?raw'
import sql0002 from '../migrations/0002_domain.sql?raw'
import sql0003 from '../migrations/0003_order_sheet.sql?raw'
import sql0004 from '../migrations/0004_request_expired_status.sql?raw'
import { seedSmtpTestConfig } from './helpers/auth.ts'

const BASE = 'http://foodwho.local'
const IncomingRequest = Request<unknown, IncomingRequestCfProperties>

let cookie = ''

async function execSql(sql: string) {
  for (const stmt of sql.split(';').map((s) => s.trim()).filter(Boolean)) {
    await env.DB.prepare(stmt).run()
  }
}

async function call(method: string, path: string, body?: unknown) {
  const request = new IncomingRequest(`${BASE}${path}`, {
    method,
    headers: {
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      ...(cookie ? { cookie } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const ctx = createExecutionContext()
  const res = await worker.fetch(request, env, ctx)
  await waitOnExecutionContext(ctx)
  return res
}

async function login(email: string): Promise<string> {
  await call('POST', '/api/auth/sign-in/magic-link', { email, callbackURL: '/' })
  const row = await env.DB.prepare(
    `SELECT identifier FROM verification WHERE identifier LIKE 'magic-link:%' ORDER BY createdAt DESC LIMIT 1`,
  ).first<{ identifier: string }>()
  const token = row!.identifier.slice('magic-link:'.length)
  const verify = await call('GET', `/api/auth/magic-link/verify?token=${token}`)
  return verify.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ')
}

beforeAll(async () => {
  await execSql(sql0001)
  await execSql(sql0002)
  await execSql(sql0003)
  await execSql(sql0004)
  const req = new IncomingRequest(`${BASE}/api/_bootstrap/auth-migrate`, {
    method: 'POST',
    headers: { 'x-bootstrap-key': env.BOOTSTRAP_SECRET },
  })
  const ctx = createExecutionContext()
  await worker.fetch(req, env, ctx)
  await waitOnExecutionContext(ctx)
  // 測試前提（L1）：magic-link 登入需要「SMTP 已設定」；用測試替身明確建立，
  // 不寄真實信（見 tests/helpers/auth.ts）。
  await seedSmtpTestConfig(env)

  await env.DB.prepare(
    'INSERT OR IGNORE INTO labs (id, name, created_at) VALUES (?, ?, ?)',
  )
    .bind('lab-104', 'Lab 104', Date.now())
    .run()
  cookie = await login('dave@example.edu')
  await call('PATCH', '/api/me', { name: 'Dave', labId: 'lab-104' })
})

describe('notifications', () => {
  it('renders both languages', () => {
    const zh = renderNotification('zh-TW', 'request_unclaimed', { preview: '豆漿' })
    const en = renderNotification('en', 'request_unclaimed', { preview: 'soy milk' })
    expect(zh.body).toContain('豆漿')
    expect(en.body).toContain('soy milk')
  })

  it('processNotification writes deduped rows and skips duplicates', async () => {
    const created = await call('POST', '/api/posts', {
      kind: 'request',
      body: '有人可以幫我帶杯咖啡嗎？',
      cutoffAt: Date.now() + 3_600_000,
    })
    const { id } = await created.json<{ id: string }>()

    const first = await processNotification(env, {
      kind: 'request_unclaimed',
      postId: id,
    })
    expect(first.created).toBe(1)

    const again = await processNotification(env, {
      kind: 'request_unclaimed',
      postId: id,
    })
    expect(again.created).toBe(0) // dedupe_key blocks duplicates
  })

  it('lists unread and marks read via API', async () => {
    const list = await call('GET', '/api/notifications')
    const body = await list.json<{ notifications: unknown[]; unread: number }>()
    expect(body.notifications.length).toBeGreaterThan(0)
    expect(body.unread).toBeGreaterThan(0)

    await call('POST', '/api/notifications/read-all')
    const after = await call('GET', '/api/notifications')
    const body2 = await after.json<{ unread: number }>()
    expect(body2.unread).toBe(0)
  })
})

describe('FeedChannel closes expired offers and enqueues notifications', () => {
  it('processDue closes an offer past its cutoff', async () => {
    // insert an offer already past cutoff directly (bypasses rate limit)
    await env.DB.prepare(
      `INSERT INTO posts (id, kind, lab_id, author_id, body, lang, cutoff_at, status, created_at)
       VALUES ('p-exp', 'offer', 'lab-104', (SELECT id FROM user WHERE email='dave@example.edu'),
               '已過截止的 offer', 'zh-TW', ?, 'open', ?)`,
    )
      .bind(Date.now() - 60_000, Date.now() - 3_600_000)
      .run()

    const id = env.FEED_CHANNELS.idFromName('lab-104')
    const stub = env.FEED_CHANNELS.get(id)
    const out = await stub.fetch(new Request('http://do/process-due'))
    const counts = (await out.json()) as { offersClosed: number }
    expect(counts.offersClosed).toBe(1)

    const row = await env.DB.prepare(
      "SELECT status FROM posts WHERE id = 'p-exp'",
    ).first<{ status: string }>()
    expect(row?.status).toBe('closed')
  })
})

describe('FeedChannel unifies the expired-request terminal state (M1)', () => {
  async function processDue(): Promise<{ offersClosed: number; requestsExpired: number }> {
    const id = env.FEED_CHANNELS.idFromName('lab-104')
    const stub = env.FEED_CHANNELS.get(id)
    const out = await stub.fetch(new Request('http://do/process-due'))
    return (await out.json()) as { offersClosed: number; requestsExpired: number }
  }

  it('an unclaimed request past its cutoff is persisted as expired, exactly once', async () => {
    await env.DB.prepare(
      `INSERT INTO posts (id, kind, lab_id, author_id, body, lang, cutoff_at, status, created_at)
       VALUES ('p-req-exp', 'request', 'lab-104', (SELECT id FROM user WHERE email='dave@example.edu'),
               '已過截止未認領的 request', 'zh-TW', ?, 'open', ?)`,
    )
      .bind(Date.now() - 60_000, Date.now() - 3_600_000)
      .run()

    const first = await processDue()
    expect(first.requestsExpired).toBe(1)

    const row = await env.DB
      .prepare("SELECT status, closed_at FROM posts WHERE id = 'p-req-exp'")
      .first<{ status: string; closed_at: number | null }>()
    expect(row?.status).toBe('expired')
    expect(row?.closed_at).not.toBeNull()

    // The DO alarm is at-least-once: a second pass must not transition or
    // re-count the same request again.
    const second = await processDue()
    expect(second.requestsExpired).toBe(0)

    // Notification delivery itself goes through NOTIFY_QUEUE (the consumer
    // is exercised directly in the queue test below, and its dedupe via
    // notifications.dedupe_key is covered by the processNotification test).
    // What this test pins is the sweep's own idempotence: exactly one
    // transition per request, so at most one job is ever enqueued.
    const third = await processDue()
    expect(third.requestsExpired).toBe(0)
  })

  it('a claimed request is never overwritten by the expiry sweep (claim wins races)', async () => {
    const author = await env.DB
      .prepare("SELECT id FROM user WHERE email='dave@example.edu'")
      .first<{ id: string }>()
    await env.DB.prepare(
      `INSERT INTO posts (id, kind, lab_id, author_id, body, lang, cutoff_at, status, created_at)
       VALUES ('p-req-claimed', 'request', 'lab-104', ?, '已被認領但 cutoff 已過', 'zh-TW', ?, 'claimed', ?)`,
    )
      .bind(author!.id, Date.now() - 60_000, Date.now() - 3_600_000)
      .run()
    await env.DB
      .prepare('INSERT INTO claims (post_id, responder_id, created_at) VALUES (?, ?, ?)')
      .bind('p-req-claimed', author!.id, Date.now())
      .run()

    const out = await processDue()
    expect(out.requestsExpired).toBe(0)

    const row = await env.DB
      .prepare("SELECT status FROM posts WHERE id = 'p-req-claimed'")
      .first<{ status: string }>()
    expect(row?.status).toBe('claimed')
  })
})

describe('join notifications go through the retryable queue (M1)', () => {
  async function runQueue(job: unknown): Promise<void> {
    const batch = {
      messages: [
        {
          id: 'm-join',
          timestamp: new Date(),
          attempts: 1,
          body: job,
          ack: () => {},
          retry: () => {},
        },
      ],
      ackAll: () => {},
      retryAll: () => {},
    } as unknown as MessageBatch<unknown>
    await worker.queue(batch, env)
  }

  it('queue jobs carry actor/item fields through to a deduped notification', async () => {
    const author = await env.DB
      .prepare("SELECT id FROM user WHERE email='dave@example.edu'")
      .first<{ id: string }>()
    await env.DB.prepare(
      `INSERT INTO posts (id, kind, lab_id, author_id, body, lang, cutoff_at, status, created_at)
       VALUES ('p-joinq', 'offer', 'lab-104', ?, 'queue 通知的 offer', 'zh-TW', ?, 'open', ?)`,
    )
      .bind(author!.id, Date.now() + 3_600_000, Date.now())
      .run()

    const job = {
      type: 'notification',
      kind: 'join_notify',
      postId: 'p-joinq',
      actorName: 'Bob',
      itemText: '冰咖啡',
      dedupeSuffix: 'joiner-id',
    }
    await runQueue(job)
    // A retried delivery of the same job must not double-notify.
    await runQueue(job)

    const rows = await env.DB
      .prepare(
        "SELECT payload FROM notifications WHERE post_id = 'p-joinq' AND kind = 'join_notify'",
      )
      .all<{ payload: string }>()
    expect(rows.results.length).toBe(1)
    expect(rows.results[0]!.payload).toContain('Bob')
    expect(rows.results[0]!.payload).toContain('冰咖啡')
  })
})
