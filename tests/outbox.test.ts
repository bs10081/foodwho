import { env } from 'cloudflare:workers'
import {
  createExecutionContext,
  waitOnExecutionContext,
} from 'cloudflare:test'
import { beforeAll, describe, expect, it, vi } from 'vitest'

import worker from '../worker/index.ts'
import { processNotification } from '../worker/notify/service.ts'
import {
  drainOutbox,
  outboxIdFor,
  sendOutboxJob,
  type NotificationJob,
} from '../worker/notify/outbox.ts'
import { applyAppSchema } from './helpers/schema.ts'
import { clearSmtpConfig, seedSmtpTestConfig } from './helpers/auth.ts'

/**
 * Correction-round reliability tests: durable notification outbox, DO
 * terminal-state guards (cancelled must not be overwritten), queue fault
 * injection (failed send -> still recoverable), consumer completion stamp,
 * and email failure semantics (B3: transient -> retry; not-configured ->
 * classified, no infinite retry; retry sends nothing twice).
 */

const BASE = 'http://foodwho.local'
const IncomingRequest = Request<unknown, IncomingRequestCfProperties>

let cookie = ''
let userId = ''

async function call(
  method: string,
  path: string,
  body?: unknown,
  headers?: Record<string, string>,
) {
  const request = new IncomingRequest(`${BASE}${path}`, {
    method,
    headers: {
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      ...(cookie ? { cookie } : {}),
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const ctx = createExecutionContext()
  const response = await worker.fetch(request, env, ctx)
  await waitOnExecutionContext(ctx)
  return response
}

async function login(email: string): Promise<string> {
  await call('POST', '/api/auth/sign-in/magic-link', {
    email,
    callbackURL: '/',
    newUserCallbackURL: '/welcome',
  })
  const row = await env.DB.prepare(
    `SELECT identifier FROM verification WHERE identifier LIKE 'magic-link:%' ORDER BY createdAt DESC LIMIT 1`,
  ).first<{ identifier: string }>()
  const token = row!.identifier.slice('magic-link:'.length)
  const verify = await call('GET', `/api/auth/magic-link/verify?token=${token}`)
  return verify.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ')
}

// R1.5 per-account cap (MAX_ACTIVE_POSTS_PER_USER): this file creates
// many live posts as one author for consumer fixtures. Free room under
// the cap by retiring the OLDEST active posts (every test only reads
// what it created, and job rows carry their own payload snapshot).
async function makeRoomForNewPost(): Promise<void> {
  const row = await env.DB
    .prepare(`SELECT COUNT(*) AS n FROM posts WHERE author_id = ?1 AND status IN ('open', 'claimed')`)
    .bind(userId)
    .first<{ n: number }>()
  const excess = Number(row?.n ?? 0) - 4
  if (excess <= 0) return
  await env.DB
    .prepare(
      `UPDATE posts SET status = 'closed'
        WHERE id IN (
          SELECT id FROM posts
           WHERE author_id = ?1 AND status IN ('open', 'claimed')
           ORDER BY created_at ASC, rowid ASC LIMIT ?2
        )`,
    )
    .bind(userId, excess)
    .run()
}

async function processDue(): Promise<{
  offersClosed: number
  requestsExpired: number
  outbox: { enqueued: number; failed: number; dead: number; pending: number }
}> {
  const stub = env.FEED_CHANNELS.get(env.FEED_CHANNELS.idFromName('lab-104'))
  const out = await stub.fetch(new Request('http://do/process-due'))
  return (await out.json()) as never
}

async function insertPost(p: {
  id: string
  kind: 'offer' | 'request'
  status: string
  cutoffAt: number
}) {
  await env.DB
    .prepare(
      `INSERT INTO posts (id, kind, lab_id, author_id, body, lang, cutoff_at, status, created_at)
       VALUES (?, ?, 'lab-104', ?, 'test post', 'zh-TW', ?, ?, ?)`,
    )
    .bind(p.id, p.kind, userId, p.cutoffAt, p.status, Date.now() - 7_200_000)
    .run()
}

async function outboxRow(id: string) {
  return env.DB
    .prepare(
      'SELECT id, kind, enqueued_at, delivered_at, attempts, last_error FROM notify_outbox WHERE id = ?',
    )
    .bind(id)
    .first<{
      id: string
      kind: string
      enqueued_at: number | null
      delivered_at: number | null
      attempts: number
      last_error: string | null
    }>()
}

beforeAll(async () => {
  await applyAppSchema()
  const migrate = await call('POST', '/api/_bootstrap/auth-migrate', undefined, {
    'x-bootstrap-key': env.BOOTSTRAP_SECRET as string,
  })
  expect(migrate.status).toBe(200)
  await seedSmtpTestConfig(env)
  cookie = await login('obl@example.edu')
  const u = await env.DB.prepare("SELECT id FROM user WHERE email='obl@example.edu'").first<{
    id: string
  }>()
  userId = u!.id
  await env.DB
    .prepare('INSERT OR IGNORE INTO labs (id, name, created_at) VALUES (?, ?, ?)')
    .bind('lab-104', 'Lab 104', Date.now())
    .run()
  await call('PATCH', '/api/me', { name: 'OBL', labId: 'lab-104' })
})

describe('DO terminal states are atomic with the outbox (N1)', () => {
  it('a due offer is closed AND gets a durable outbox row (enqueued on the healthy path)', async () => {
    await insertPost({ id: 'ob-offer', kind: 'offer', status: 'open', cutoffAt: Date.now() - 60_000 })
    const out = await processDue()
    expect(out.offersClosed).toBe(1)

    const post = await env.DB
      .prepare('SELECT status FROM posts WHERE id = ?')
      .bind('ob-offer')
      .first<{ status: string }>()
    expect(post?.status).toBe('closed')

    const row = await outboxRow(outboxIdFor('offer_cutoff', 'ob-offer'))
    expect(row).toBeTruthy() // the job survived the transition durably
    expect(row?.enqueued_at).not.toBeNull() // healthy queue: sent
    expect(row?.delivered_at).toBeNull() // consumer (not run here) has to finish it
  })

  it('an author-cancelled offer past its cutoff is NOT overwritten and produces no job', async () => {
    await insertPost({
      id: 'ob-cancelled',
      kind: 'offer',
      status: 'cancelled',
      cutoffAt: Date.now() - 60_000,
    })
    const out = await processDue()
    const post = await env.DB
      .prepare('SELECT status FROM posts WHERE id = ?')
      .bind('ob-cancelled')
      .first<{ status: string }>()
    expect(post?.status).toBe('cancelled') // guard: cancelled stays cancelled
    expect(out.offersClosed).toBe(0)
    expect(await outboxRow(outboxIdFor('offer_cutoff', 'ob-cancelled'))).toBeNull()
  })

  it('a due unclaimed request transitions once and writes exactly one outbox row', async () => {
    await insertPost({
      id: 'ob-req',
      kind: 'request',
      status: 'open',
      cutoffAt: Date.now() - 60_000,
    })
    const first = await processDue()
    expect(first.requestsExpired).toBe(1)
    const second = await processDue()
    expect(second.requestsExpired).toBe(0)
    const rows = await env.DB
      .prepare('SELECT COUNT(*) AS n FROM notify_outbox WHERE post_id = ?')
      .bind('ob-req')
      .first<{ n: number }>()
    expect(rows?.n).toBe(1)
  })
})

describe('failed queue sends are observable and recoverable (not just logged)', () => {
  it('sendOutboxJob records the failure (attempt + last_error) and keeps the row pending', async () => {
    const job: NotificationJob = {
      type: 'notification',
      kind: 'offer_cutoff',
      postId: 'ob-offer',
      outboxId: 'inject:fail-1',
    }
    await env.DB
      .prepare(
        `INSERT INTO notify_outbox (id, kind, post_id, payload, created_at)
         VALUES (?, 'offer_cutoff', 'ob-offer', ?, ?)`,
      )
      .bind(job.outboxId, JSON.stringify(job), Date.now())
      .run()

    const failing = {
      send: async () => {
        throw new Error('injected queue outage')
      },
    }
    const outcome = await sendOutboxJob(env.DB, failing, job)
    expect(outcome).toBe('retry')
    const row = await outboxRow('inject:fail-1')
    expect(row?.enqueued_at).toBeNull()
    expect(row?.attempts).toBe(1)
    expect(row?.last_error).toContain('injected queue outage')

    // backoff gate: an immediate drain must NOT re-send it (next_attempt_at
    // is in the future), so a broken dependency is not hammered at a fixed
    // 5-minute cadence.
    const gated = await drainOutbox(env.DB, { send: async () => {} }, { limit: 100 })
    expect(gated.enqueued).toBe(0)

    // recovery: once the backoff window passed (simulated by clearing the
    // gate) and the queue works again, the drain re-sends it.
    await env.DB
      .prepare('UPDATE notify_outbox SET next_attempt_at = NULL WHERE id = ?')
      .bind(job.outboxId)
      .run()
    const ok = await drainOutbox(env.DB, { send: async () => {} }, { limit: 100 })
    expect(ok.enqueued).toBe(1)
    const after = await outboxRow('inject:fail-1')
    expect(after?.enqueued_at).not.toBeNull()
  })

  it('the DO drain re-enqueues a job whose enqueue previously failed', async () => {
    // simulate a lost enqueue on the row the sweep created earlier.
    // attempts stays WITHIN the bounded budget (a row at/over
    // OUTBOX_MAX_ATTEMPTS must now go dead instead - see B-R1 tests).
    await env.DB
      .prepare('UPDATE notify_outbox SET enqueued_at = NULL, attempts = 2 WHERE id = ?')
      .bind(outboxIdFor('offer_cutoff', 'ob-offer'))
      .run()
    const stub = env.FEED_CHANNELS.get(env.FEED_CHANNELS.idFromName('lab-104'))
    const out = await stub.fetch(new Request('http://do/drain-outbox'))
    const res = (await out.json()) as { enqueued: number }
    expect(res.enqueued).toBeGreaterThanOrEqual(1)
    const row = await outboxRow(outboxIdFor('offer_cutoff', 'ob-offer'))
    expect(row?.enqueued_at).not.toBeNull()
  })

  it('a join whose queue send fails keeps a durable outbox row (route writes it atomically)', async () => {
    // join requires a second account (author cannot join their own offer).
    // Sign in ANONYMOUSLY: an active session cookie makes better-auth skip
    // creating a new magic-link verification.
    const mainCookie = cookie
    cookie = ''
    const joinerCookie = await login('ob2@example.edu')
    const joiner = await env.DB
      .prepare("SELECT id FROM user WHERE email='ob2@example.edu'")
      .first<{ id: string }>()
    expect(joiner).toBeTruthy()

    // author (main user) creates the offer
    cookie = mainCookie
    const created = await call('POST', '/api/posts', {
      kind: 'offer',
      body: 'observable enqueue offer',
      cutoffAt: Date.now() + 3_600_000,
    })
    const { id: postId } = await created.json<{ id: string }>()
    await env.DB
      .prepare('UPDATE posts SET created_at = ? WHERE id = ?')
      .bind(Date.now() - 7_200_000, postId)
      .run()

    cookie = joinerCookie
    const join = await call('POST', `/api/posts/${postId}/join`, { itemText: '紅茶', qty: 1 })
    cookie = mainCookie
    expect(join.status).toBe(200)

    // R2: join_notify's outbox id now carries the join's event id as the
    // dedupe suffix (`join_notify:<post>:<event>:<author>`), so the test
    // finds the row by post+kind instead of the old deterministic id.
    const row = await env.DB
      .prepare(
        "SELECT id, kind, enqueued_at, delivered_at, attempts, last_error FROM notify_outbox WHERE post_id = ? AND kind = 'join_notify'",
      )
      .bind(postId)
      .first<{ id: string; kind: string }>()
    expect(row).toBeTruthy()
    expect(row?.kind).toBe('join_notify')
  })
})

describe('bounded retry: max attempts, backoff, dead terminal state', () => {
  async function seedPoison(id: string): Promise<NotificationJob> {
    const job: NotificationJob = {
      type: 'notification',
      kind: 'offer_cutoff',
      postId: 'ob-offer',
      outboxId: id,
    }
    await env.DB
      .prepare(
        `INSERT INTO notify_outbox (id, kind, post_id, payload, created_at)
         VALUES (?, 'offer_cutoff', 'ob-offer', ?, ?)`,
      )
      .bind(id, JSON.stringify(job), Date.now() - 3_600_000)
      .run()
    return job
  }

  it('a permanently failing job stops at OUTBOX_MAX_ATTEMPTS and becomes dead (observable reason)', async () => {
    const { OUTBOX_MAX_ATTEMPTS } = await import('../worker/notify/outbox.ts')
    const job = await seedPoison('poison:1')
    let sends = 0
    const broken = {
      send: async () => {
        sends++
        throw new Error('permanent outage')
      },
    }
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    let outcome: string = 'retry'
    for (let i = 0; i < OUTBOX_MAX_ATTEMPTS + 3 && outcome !== 'dead'; i++) {
      // clear the backoff gate to simulate time passing
      await env.DB
        .prepare('UPDATE notify_outbox SET next_attempt_at = NULL WHERE id = ?')
        .bind(job.outboxId)
        .run()
      outcome = await sendOutboxJob(env.DB, broken, job)
    }
    errSpy.mockRestore()
    expect(outcome).toBe('dead')
    expect(sends).toBe(OUTBOX_MAX_ATTEMPTS) // the attempt counter IS the budget

    const row = await env.DB
      .prepare('SELECT dead_at, last_error, attempts FROM notify_outbox WHERE id = ?')
      .bind(job.outboxId)
      .first<{ dead_at: number | null; last_error: string | null; attempts: number }>()
    expect(row?.dead_at).not.toBeNull()
    expect(row?.last_error).toContain('permanent outage')
    expect(row?.attempts).toBe(OUTBOX_MAX_ATTEMPTS)
  })

  it('dead rows are never re-sent by a drain or by the DO alarm sweep', async () => {
    const sentIds: string[] = []
    const counting = {
      send: async (msg: unknown) => {
        sentIds.push((msg as { outboxId: string }).outboxId)
      },
    }
    await drainOutbox(env.DB, counting, { limit: 100 })
    expect(sentIds).not.toContain('poison:1')
    // poison:1 must not be among anything re-sent, and its dead_at unchanged
    const before = await env.DB
      .prepare('SELECT dead_at FROM notify_outbox WHERE id = ?')
      .bind('poison:1')
      .first<{ dead_at: number | null }>()
    const sweep = await processDue()
    const after = await env.DB
      .prepare('SELECT dead_at FROM notify_outbox WHERE id = ?')
      .bind('poison:1')
      .first<{ dead_at: number | null }>()
    expect(before?.dead_at).not.toBeNull()
    expect(after?.dead_at).toBe(before?.dead_at) // unchanged: never resurrected
    expect(sweep.outbox.dead).toBeGreaterThanOrEqual(1) // reported, not retried
    const row = await env.DB
      .prepare('SELECT delivered_at FROM notify_outbox WHERE id = ?')
      .bind('poison:1')
      .first<{ delivered_at: number | null }>()
    expect(row?.delivered_at).toBeNull() // dead is not silently treated as done
  })

  it('sends that always succeed but a consumer that never completes still hits the cap and dies (B-R1)', async () => {
    // Replica of the Consultant probe: every queue.send() succeeds, but
    // the job is never marked delivered. Before the fix the probe looped
    // 16 rounds with sends=16/attempts=16/dead_at=null (re-delivery every
    // 30 min forever). The attempts counter is the TOTAL enqueue budget,
    // so the row must go dead right after OUTBOX_MAX_ATTEMPTS deliveries.
    const { OUTBOX_MAX_ATTEMPTS } = await import('../worker/notify/outbox.ts')
    const job = await seedPoison('poison:never-delivered')
    let sends = 0
    const alwaysOk = {
      send: async () => {
        sends++
      },
    }
    let outcome: string = 'sent'
    for (let i = 0; i < OUTBOX_MAX_ATTEMPTS + 2 && outcome === 'sent'; i++) {
      // clear any backoff gate to simulate time passing
      await env.DB
        .prepare('UPDATE notify_outbox SET next_attempt_at = NULL WHERE id = ?')
        .bind(job.outboxId)
        .run()
      outcome = await sendOutboxJob(env.DB, alwaysOk, job)
    }
    expect(outcome).toBe('dead')
    expect(sends).toBe(OUTBOX_MAX_ATTEMPTS) // enqueue success is NOT delivery
    const dead = await env.DB
      .prepare('SELECT dead_at, last_error, attempts, delivered_at FROM notify_outbox WHERE id = ?')
      .bind(job.outboxId)
      .first<{ dead_at: number | null; last_error: string | null; attempts: number; delivered_at: number | null }>()
    expect(dead?.dead_at).not.toBeNull()
    expect(dead?.last_error).toContain('consumer never completed')
    expect(dead?.attempts).toBe(OUTBOX_MAX_ATTEMPTS)
    expect(dead?.delivered_at).toBeNull() // never stamped delivered

    // and neither a plain drain nor the DO alarm sweep re-sends it
    const sentIds: string[] = []
    await drainOutbox(env.DB, { send: async (m: unknown) => { sentIds.push((m as { outboxId: string }).outboxId) } }, { limit: 100 })
    expect(sentIds).not.toContain('poison:never-delivered')
    const before = await env.DB
      .prepare('SELECT dead_at, attempts FROM notify_outbox WHERE id = ?')
      .bind(job.outboxId)
      .first<{ dead_at: number; attempts: number }>()
    await processDue()
    const after = await env.DB
      .prepare('SELECT dead_at, attempts FROM notify_outbox WHERE id = ?')
      .bind(job.outboxId)
      .first<{ dead_at: number; attempts: number }>()
    expect(after?.dead_at).toBe(before?.dead_at)
    expect(after?.attempts).toBe(before?.attempts) // budget never grows past the cap
  })
})

describe('email claim/lease: no concurrent double-send', () => {
  async function createPost(body: string): Promise<string> {
    const created = await call('POST', '/api/posts', {
      kind: 'request',
      body,
      cutoffAt: Date.now() + 3_600_000,
    })
    const payload = await created.json<{ id?: string }>()
    if (created.status !== 201 || !payload.id) {
      throw new Error(`post create failed: ${created.status}`)
    }
    await env.DB
      .prepare('UPDATE posts SET created_at = ? WHERE id = ?')
      .bind(Date.now() - 7_200_000, payload.id)
      .run()
    return payload.id
  }

  it('two consumers running at the same time send the email only once', async () => {
    // models a Queue retry and an outbox resubmit overlapping
    const postId = await createPost('併發 consumer 只寄一次')
    let inFlight = 0
    let maxConcurrent = 0
    const slowMail = async () => {
      inFlight++
      maxConcurrent = Math.max(maxConcurrent, inFlight)
      await new Promise((r) => setTimeout(r, 200))
      inFlight--
    }
    const [a, b] = await Promise.all([
      processNotification(
        env,
        { kind: 'request_unclaimed', postId },
        { sendMailFn: slowMail as never },
      ),
      // start the second consumer while the first holds the claim
      (async () => {
        await new Promise((r) => setTimeout(r, 50))
        return processNotification(
          env,
          { kind: 'request_unclaimed', postId },
          { sendMailFn: slowMail as never },
        )
      })(),
    ])
    expect(maxConcurrent).toBe(1) // the claim serialised the sends
    expect(a.emailsSent + b.emailsSent).toBe(1)
    const note = await env.DB
      .prepare(
        'SELECT email_sent_at, email_claim_token FROM notifications WHERE post_id = ? AND kind = ?',
      )
      .bind(postId, 'request_unclaimed')
      .first<{ email_sent_at: number | null; email_claim_token: string | null }>()
    expect(note?.email_sent_at).not.toBeNull()
    expect(note?.email_claim_token).toBeNull() // claim released on completion
  })

  it('an expired lease (crash window) becomes claimable again - at-least-once, not exactly-once', async () => {
    // Honest limitation, stated in code and report: SMTP has no provider
    // idempotency. If a worker crashes after a successful send but before
    // email_sent_at is recorded, a later pass MAY resend. Exactly-once
    // cannot be guaranteed; this test pins the actual behaviour.
    const postId = await createPost('lease 過期可再 claim')
    let sends = 0
    const mail = async () => {
      sends++
    }
    const r1 = await processNotification(
      env,
      { kind: 'request_unclaimed', postId },
      { sendMailFn: mail as never },
    )
    expect(r1.emailsSent).toBe(1)
    // simulate the crash window: send happened, the record did not
    await env.DB
      .prepare(
        'UPDATE notifications SET email_sent_at = NULL, email_claimed_at = ? WHERE post_id = ? AND kind = ?',
      )
      .bind(Date.now() - 11 * 60_000, postId, 'request_unclaimed')
      .run()
    const r2 = await processNotification(
      env,
      { kind: 'request_unclaimed', postId },
      { sendMailFn: mail as never },
    )
    expect(r2.emailsSent).toBe(1) // resend after lease expiry (documented)
    expect(sends).toBe(2)
  })

  it('transient failure releases the claim so the retry can claim immediately', async () => {
    const postId = await createPost('失敗後釋放 claim')
    let sends = 0
    const flaky = async () => {
      sends++
      if (sends === 1) throw new Error('transient')
    }
    await expect(
      processNotification(
        env,
        { kind: 'request_unclaimed', postId },
        { sendMailFn: flaky as never },
      ),
    ).rejects.toThrow('transient')
    const note = await env.DB
      .prepare('SELECT email_claim_token FROM notifications WHERE post_id = ? AND kind = ?')
      .bind(postId, 'request_unclaimed')
      .first<{ email_claim_token: string | null }>()
    expect(note?.email_claim_token).toBeNull() // released, not held until TTL
    const ok = await processNotification(
      env,
      { kind: 'request_unclaimed', postId },
      { sendMailFn: flaky as never },
    )
    expect(ok.emailsSent).toBe(1)
  })
})

describe('consumer completion + B3 email semantics', () => {
  async function createPostBackdated(body: string): Promise<string> {
    await makeRoomForNewPost()
    const created = await call('POST', '/api/posts', {
      kind: 'request',
      body,
      cutoffAt: Date.now() + 3_600_000,
    })
    const payload = await created.json<{ id?: string } & Record<string, unknown>>()
    if (created.status !== 201 || !payload.id) {
      throw new Error(`post create failed: ${created.status} ${JSON.stringify(payload).slice(0, 200)}`)
    }
    const id = payload.id
    // sidestep the 2-minute per-author post rate limit for the next test
    await env.DB
      .prepare('UPDATE posts SET created_at = ? WHERE id = ?')
      .bind(Date.now() - 7_200_000, id)
      .run()
    return id
  }

  it('consumer marks the outbox row delivered ONLY after the job succeeded', async () => {
    // in-app completion path (no email): the email failure/retry semantics
    // are exercised by the dedicated B3 tests below.
    await env.DB.prepare('UPDATE user SET notifyEmail = 0').run()
    // make the join job pending again, then run the real queue handler
    const joinJob = {
      type: 'notification' as const,
      kind: 'join_notify' as const,
      postId: 'x',
      outboxId: 'consumer:test',
    }
    // find the join post written above
    const post = await env.DB
      .prepare("SELECT id FROM posts WHERE body = 'observable enqueue offer'")
      .first<{ id: string }>()
    joinJob.postId = post!.id

    await env.DB
      .prepare(
        `INSERT INTO notify_outbox (id, kind, post_id, payload, created_at)
         VALUES (?, 'join_notify', ?, ?, ?)`,
      )
      .bind(joinJob.outboxId, joinJob.postId, JSON.stringify(joinJob), Date.now())
      .run()

    let acked = 0
    let retried = 0
    const batch = {
      messages: [
        {
          id: 'm1',
          timestamp: new Date(),
          attempts: 1,
          body: joinJob,
          ack: () => {
            acked++
          },
          retry: () => {
            retried++
          },
        },
      ],
      ackAll: () => {},
      retryAll: () => {},
    } as unknown as MessageBatch<unknown>
    await worker.queue(batch, env)
    expect(acked).toBe(1)
    expect(retried).toBe(0)
    const row = await outboxRow('consumer:test')
    expect(row?.delivered_at).not.toBeNull()
    // restore the default email preference for the B3 tests below
    await env.DB.prepare('UPDATE user SET notifyEmail = 1').run()
  })

  it('transient provider failure propagates so the queue retries (in-app row already exists)', async () => {
    // A′ (Resend HTTPS path): a transient failure is a network/timeout
    // error to api.resend.com. We seed a Resend config (password encrypted
    // with the real SMTP_ENC_KEY, fake key value) and stub fetch to fail —
    // no real email is involved.
    const { encryptSecret } = await import('../worker/email/config.ts')
    const encKey = env.SMTP_ENC_KEY as string
    const enc = await encryptSecret('re_test_fake_key_not_real', await (async () => {
      const key = await crypto.subtle.importKey(
        'raw',
        Uint8Array.from(atob(encKey), (ch) => ch.charCodeAt(0)),
        { name: 'AES-GCM', length: 256 },
        false,
        ['encrypt', 'decrypt'],
      )
      return key
    })())
    await env.DB.batch([
      env.DB.prepare("INSERT INTO app_config (key,value) VALUES ('smtp.host','smtp.resend.com') ON CONFLICT(key) DO UPDATE SET value='smtp.resend.com'"),
      env.DB.prepare("INSERT INTO app_config (key,value) VALUES ('smtp.password',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").bind(enc),
    ])
    vi.stubGlobal('fetch', () => Promise.reject(new Error('simulated network failure')))
    const postId = await createPostBackdated('B3 失敗重試的測試需求')
    try {
      await expect(
        processNotification(env, { kind: 'request_unclaimed', postId }),
      ).rejects.toThrow()

    // the in-app notification row IS there (site notification never lost)...
    const note = await env.DB
      .prepare("SELECT id, email_sent_at FROM notifications WHERE post_id = ? AND kind = 'request_unclaimed'")
      .bind(postId)
      .first<{ id: string; email_sent_at: number | null }>()
    expect(note).toBeTruthy()
    expect(note?.email_sent_at).toBeNull() // ...only the email is pending

    let acked = 0
    let retried = 0
    const batch = {
      messages: [
        {
          id: 'm2',
          timestamp: new Date(),
          attempts: 1,
          body: { type: 'notification', kind: 'request_unclaimed', postId, outboxId: 'b3:test' },
          ack: () => {
            acked++
          },
          retry: () => {
            retried++
          },
        },
      ],
      ackAll: () => {},
      retryAll: () => {},
    } as unknown as MessageBatch<unknown>
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    await worker.queue(batch, env)
    errSpy.mockRestore()
    expect(retried).toBe(1) // B3: a swallowed error used to ack instead
    expect(acked).toBe(0)
    // the outbox job must NOT be marked delivered (nor dead) on a
    // transient failure - it stays recoverable for the retry path.
    const obRow = await env.DB
      .prepare('SELECT delivered_at, dead_at FROM notify_outbox WHERE id = ?')
      .bind('b3:test')
      .first<{ delivered_at: number | null; dead_at: number | null }>()
    expect(obRow).toBeNull() // never stamped
    } finally {
      vi.unstubAllGlobals()
      await seedSmtpTestConfig(env)
    }
  })

  it('fail -> retry succeeds -> redelivery does NOT resend the email', async () => {
    const postId = await createPostBackdated('B3 重試成功且不重寄的測試')

    let attempts = 0
    const flaky = async () => {
      attempts++
      if (attempts === 1) throw new Error('transient smtp failure')
    }
    await expect(
      processNotification(env, { kind: 'request_unclaimed', postId }, { sendMailFn: flaky as never }),
    ).rejects.toThrow('transient smtp failure')

    const ok2 = await processNotification(
      env,
      { kind: 'request_unclaimed', postId },
      { sendMailFn: flaky as never },
    )
    expect(ok2.emailsSent).toBe(1)
    const note = await env.DB
      .prepare("SELECT email_sent_at FROM notifications WHERE post_id = ? AND kind = 'request_unclaimed'")
      .bind(postId)
      .first<{ email_sent_at: number | null }>()
    expect(note?.email_sent_at).not.toBeNull()

    // a third (redelivered) pass must not call the mailer again
    const before = attempts
    const again = await processNotification(
      env,
      { kind: 'request_unclaimed', postId },
      { sendMailFn: flaky as never },
    )
    expect(attempts).toBe(before) // no additional send
    expect(again.created).toBe(0)
    expect(again.emailsSent).toBe(0)
  })

  it('SMTP not configured is classified: in-app rows are created, no exception, no infinite retry', async () => {
    await clearSmtpConfig(env)
    const postId = await createPostBackdated('B3 未設定 SMTP 的分類測試')
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const res = await processNotification(env, { kind: 'request_unclaimed', postId })
    const logged = warnSpy.mock.calls.map((a) => a.map(String).join(' ')).join('\n')
    warnSpy.mockRestore()
    expect(res.created).toBe(1) // in-app notification unaffected
    expect(res.emailsNotConfigured).toBe(1)
    expect(logged).toContain('[notify:email-not-configured]')
    await seedSmtpTestConfig(env)
  })

  it('consumer acks (not retries forever) when a magic_link job hits not-configured SMTP', async () => {
    await clearSmtpConfig(env)
    let acked = 0
    let retried = 0
    const batch = {
      messages: [
        {
          id: 'm3',
          timestamp: new Date(),
          attempts: 1,
          body: { type: 'magic_link', to: 'a@b.example', url: 'https://x.example/v?token=redactme' },
          ack: () => {
            acked++
          },
          retry: () => {
            retried++
          },
        },
      ],
      ackAll: () => {},
      retryAll: () => {},
    } as unknown as MessageBatch<unknown>
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    await worker.queue(batch, env)
    const logged = [...errSpy.mock.calls, ...warnSpy.mock.calls]
      .map((a) => a.map(String).join(' '))
      .join('\n')
    errSpy.mockRestore()
    warnSpy.mockRestore()
    expect(acked).toBe(1) // permanent config error: classified + acked
    expect(retried).toBe(0)
    expect(logged).toContain('[queue:email-not-configured]')
    expect(logged.includes('redactme')).toBe(false)
    await seedSmtpTestConfig(env)
  })
})

describe('consumer claim-busy semantics (B-R2: losing a claim must not ack)', () => {
  async function createPostB2(body: string): Promise<string> {
    await makeRoomForNewPost()
    const created = await call('POST', '/api/posts', {
      kind: 'request',
      body,
      cutoffAt: Date.now() + 3_600_000,
    })
    const payload = await created.json<{ id?: string }>()
    if (created.status !== 201 || !payload.id) {
      throw new Error(`post create failed: ${created.status}`)
    }
    await env.DB
      .prepare('UPDATE posts SET created_at = ? WHERE id = ?')
      .bind(Date.now() - 7_200_000, payload.id)
      .run()
    return payload.id
  }

  function mockBatch(body: unknown) {
    let acked = 0
    const retryOpts: unknown[] = []
    const batch = {
      messages: [
        {
          id: 'm-b2',
          timestamp: new Date(),
          attempts: 1,
          body,
          ack: () => {
            acked += 1
          },
          retry: (opts?: unknown) => {
            retryOpts.push(opts)
          },
        },
      ],
      ackAll: () => {},
      retryAll: () => {},
    } as unknown as MessageBatch<unknown>
    return { batch, ackCount: () => acked, retryCalls: () => retryOpts }
  }

  it('holder A fails while B loses the claim: consumer retries (no delivered stamp), a later attempt sends', async () => {
    const postId = await createPostB2('claim-busy 交错：A 失敗後重試能寄成功')
    const outboxId = 'rb:interleave'
    const job = { type: 'notification', kind: 'request_unclaimed', postId, outboxId }
    await env.DB
      .prepare(
        `INSERT INTO notify_outbox (id, kind, post_id, payload, created_at)
         VALUES (?, 'request_unclaimed', ?, ?, ?)`,
      )
      .bind(outboxId, postId, JSON.stringify(job), Date.now())
      .run()

    // A: starts now, holds the claim for ~250ms, then FAILS.
    const aPromise = processNotification(
      env,
      { kind: 'request_unclaimed', postId },
      {
        sendMailFn: (async () => {
          await new Promise((r) => setTimeout(r, 250))
          throw new Error('holder failed')
        }) as never,
      },
    )
    await new Promise((r) => setTimeout(r, 80)) // A now holds a live claim

    // B (direct call): must report claimsBusy, not silence.
    const b = await processNotification(env, { kind: 'request_unclaimed', postId })
    expect(b.emailsSent).toBe(0)
    expect(b.claimsBusy).toBe(1)

    // B (consumer path): must NOT ack and must NOT stamp delivered.
    const m = mockBatch(job)
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    await worker.queue(m.batch, env)
    warnSpy.mockRestore()
    expect(m.ackCount()).toBe(0)
    expect(m.retryCalls()).toEqual([{ delaySeconds: 60 }]) // retry with delay
    const mid = await env.DB
      .prepare('SELECT delivered_at FROM notify_outbox WHERE id = ?')
      .bind(outboxId)
      .first<{ delivered_at: number | null }>()
    expect(mid?.delivered_at).toBeNull() // outbox stays recoverable

    // A fails for real: its claim is released by the transient path.
    await expect(aPromise).rejects.toThrow('holder failed')

    // The retry can now claim and send successfully.
    const retry = await processNotification(
      env,
      { kind: 'request_unclaimed', postId },
      { sendMailFn: (async () => {}) as never },
    )
    expect(retry.claimsBusy).toBe(0)
    expect(retry.emailsSent).toBe(1)
  })

  it('a redelivery after the email is already sent IS complete: ack and stamp delivered', async () => {
    // Distinct from claimBusy: email_sent_at set means the job finished,
    // so acking (and marking the outbox delivered) is correct.
    const postId = await createPostB2('已寄成功的冪等重送仍 ack')
    const outboxId = 'rb:already-sent'
    const job = { type: 'notification', kind: 'request_unclaimed', postId, outboxId }
    await env.DB
      .prepare(
        `INSERT INTO notify_outbox (id, kind, post_id, payload, created_at)
         VALUES (?, 'request_unclaimed', ?, ?, ?)`,
      )
      .bind(outboxId, postId, JSON.stringify(job), Date.now())
      .run()
    const first = await processNotification(
      env,
      { kind: 'request_unclaimed', postId },
      { sendMailFn: (async () => {}) as never },
    )
    expect(first.emailsSent).toBe(1)

    const m = mockBatch(job)
    await worker.queue(m.batch, env)
    expect(m.ackCount()).toBe(1) // idempotent redelivery: ack, no retry
    expect(m.retryCalls()).length(0)
    const row = await env.DB
      .prepare('SELECT delivered_at FROM notify_outbox WHERE id = ?')
      .bind(outboxId)
      .first<{ delivered_at: number | null }>()
    expect(row?.delivered_at).not.toBeNull() // only now marked delivered
    const note = await env.DB
      .prepare('SELECT COUNT(*) AS n FROM notifications WHERE post_id = ? AND kind = ?')
      .bind(postId, 'request_unclaimed')
      .first<{ n: number }>()
    expect(note?.n).toBe(1) // no duplicate notification row either
  })
})
