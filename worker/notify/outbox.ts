import type { NotificationKind } from './templates.ts'

/**
 * Durable notification outbox (correction round: DO/Queue reliability).
 *
 * Every scheduled notification job is written to notify_outbox in the SAME
 * D1 batch as the state transition that produced it. Queue sends are then
 * attempted from the outbox; failures stay in the table (attempts +
 * last_error) and are retried later with backoff, so a queue hiccup can no
 * longer silently lose a notification. Ids are deterministic
 * (kind:post[:suffix]) - the same shape as notifications.dedupe_key - so
 * redelivery never creates duplicate work, and the consumer stamps
 * delivered_at when the job actually finishes.
 *
 * Bounded retry (correction round 2): the attempts column IS the total
 * retry budget. After OUTBOX_MAX_ATTEMPTS enqueue attempts a row becomes
 * dead (dead_at + last_error, observable) and is never re-sent by any
 * drain or alarm - unbounded resubmission would effectively reset the
 * Queue's own retry budget forever. Failures between the first attempt and
 * dead use exponential backoff via next_attempt_at.
 *
 * Responsibility split with the Queue's own retries: a row is only
 * re-enqueued after QUEUE_RETRY_CYCLE_MS has passed since its last
 * enqueue, i.e. after the Queue's consumer retry policy can be assumed to
 * have finished. If the two layers still overlap, the conditional email
 * claim in worker/notify/service.ts (notifications.email_claim_token)
 * guarantees the same email is never sent concurrently by two workers.
 */

export type NotificationJob = {
  type: 'notification'
  kind: NotificationKind
  postId: string
  actorName?: string
  itemText?: string
  dedupeSuffix?: string
  outboxId: string
  // R2 order_update only: which order changed, who must be notified, and
  // which transition happened. The outbox id suffix is
  // `<order_events.id>:<recipient_id>` so one event with several recipients
  // (or a rejoin cycle revisiting the same status) never dedupes away a
  // notification that belongs to someone else.
  orderId?: string
  recipientId?: string
  eventType?: string
}

export const OUTBOX_MAX_ATTEMPTS = 8

/**
 * Upper bound of the Queue consumer's own retry cycle (wrangler default
 * policy: 3 receives with backoff). The outbox only re-enqueues after this
 * window so the two layers do not run the same job at the same time; the
 * email claim lease covers any residual overlap.
 */
const QUEUE_RETRY_CYCLE_MS = 30 * 60_000

const BACKOFF_BASE_MS = 60_000
const BACKOFF_CAP_MS = 60 * 60_000

export function outboxIdFor(
  kind: NotificationKind,
  postId: string,
  suffix?: string,
): string {
  return suffix ? `${kind}:${postId}:${suffix}` : `${kind}:${postId}`
}

/** Prepared statement for the outbox insert (idempotent). Use inside the
 *  same env.DB.batch as the state change it belongs to. */
export function buildOutboxInsert(db: D1Database, job: NotificationJob) {
  return db
    .prepare(
      `INSERT INTO notify_outbox (id, kind, post_id, payload, created_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(id) DO NOTHING`,
    )
    .bind(job.outboxId, job.kind, job.postId, JSON.stringify(job), Date.now())
}

/** Conditional version: insert only if the guarded transition in the SAME
 *  batch actually won (post now has the expected terminal status). Keeps a
 *  lost race (e.g. the author cancelled first) from producing a job. */
export function buildConditionalOutboxInsert(
  db: D1Database,
  job: NotificationJob,
  requireStatus: string,
) {
  return db
    .prepare(
      `INSERT INTO notify_outbox (id, kind, post_id, payload, created_at)
       SELECT ?, ?, ?, ?, ?
       WHERE (SELECT status FROM posts WHERE id = ?) = ?
       ON CONFLICT(id) DO NOTHING`,
    )
    .bind(
      job.outboxId,
      job.kind,
      job.postId,
      JSON.stringify(job),
      Date.now(),
      job.postId,
      requireStatus,
    )
}

/** Conditional version keyed on an ORDER instead of a post: insert only if
 *  the guarded transition in the SAME batch actually won (the order really
 *  has the expected status now). Used by every orders state-machine write,
 *  so the loser of a race (two concurrent settles, a lost capacity guard)
 *  never produces a notification. */
export function buildOrderConditionalOutboxInsert(
  db: D1Database,
  job: NotificationJob,
  orderId: string,
  requireStatus: string,
) {
  return db
    .prepare(
      `INSERT INTO notify_outbox (id, kind, post_id, payload, created_at)
       SELECT ?, ?, ?, ?, ?
       WHERE EXISTS (SELECT 1 FROM orders WHERE id = ? AND status = ?)
       ON CONFLICT(id) DO NOTHING`,
    )
    .bind(
      job.outboxId,
      job.kind,
      job.postId,
      JSON.stringify(job),
      Date.now(),
      orderId,
      requireStatus,
    )
}

export type QueueSender = { send(message: unknown): Promise<unknown> }

/** 'sent' went out; 'retry' failed and will be retried later (backoff);
 *  'dead' exhausted the retry budget and is terminal. */
export type SendOutcome = 'sent' | 'retry' | 'dead'

function backoffMs(attemptsSoFar: number): number {
  return Math.min(BACKOFF_BASE_MS * 2 ** Math.max(0, attemptsSoFar - 1), BACKOFF_CAP_MS)
}

/**
 * Try to send one outbox job now. Never throws for delivery problems.
 * On failure the attempt is counted, the reason recorded, and the row is
 * either gated for backoff or moved to the dead terminal state.
 *
 * The attempts counter is the TOTAL delivery budget - it counts every
 * enqueue, whether or not the queue accepted the message. A row whose
 * consumer never completes (send succeeds, but processing keeps failing
 * and the Queue eventually drops the message) still exhausts the budget:
 * before dialing the queue we check the budget first, so such a row
 * reaches the dead terminal state instead of being re-sent every
 * QUEUE_RETRY_CYCLE_MS forever. Concurrent enqueues can overshoot the
 * cap by a row or two (the pre-read is not a lock); the conditional
 * UPDATE keeps dead single-writer. The bound is on the re-send decision,
 * not a hard cap under races.
 */
export async function sendOutboxJob(
  db: D1Database,
  queue: QueueSender,
  job: NotificationJob,
): Promise<SendOutcome> {
  const cur = await db
    .prepare('SELECT attempts, dead_at FROM notify_outbox WHERE id = ?')
    .bind(job.outboxId)
    .first<{ attempts: number; dead_at: number | null }>()
  if (!cur) return 'retry' // row vanished (should not happen) - do not call it sent
  if (cur.dead_at != null) return 'dead' // already terminal: never re-send

  if (cur.attempts >= OUTBOX_MAX_ATTEMPTS) {
    // Budget exhausted even though every queue.send() succeeded: the
    // consumer never completed the job after OUTBOX_MAX_ATTEMPTS
    // deliveries. Enqueueing again would repeat forever - stop here.
    const reason = `delivery budget exhausted: consumer never completed after ${cur.attempts} enqueue attempts`
    await db
      .prepare(
        `UPDATE notify_outbox
         SET dead_at = ?, last_error = ?, next_attempt_at = NULL
         WHERE id = ? AND dead_at IS NULL`,
      )
      .bind(Date.now(), reason, job.outboxId)
      .run()
    console.error(
      '[outbox:dead]',
      JSON.stringify({ id: job.outboxId, attempts: cur.attempts, reason }),
    )
    return 'dead'
  }

  try {
    await queue.send(job)
    await db
      .prepare(
        `UPDATE notify_outbox
         SET enqueued_at = ?, attempts = attempts + 1, last_error = NULL, next_attempt_at = NULL
         WHERE id = ?`,
      )
      .bind(Date.now(), job.outboxId)
      .run()
    return 'sent'
  } catch (err) {
    const attempts = cur.attempts + 1
    const reason = String(err).slice(0, 200)
    if (attempts >= OUTBOX_MAX_ATTEMPTS) {
      await db
        .prepare(
          `UPDATE notify_outbox
           SET attempts = ?, last_error = ?, dead_at = ?, next_attempt_at = NULL
           WHERE id = ?`,
        )
        .bind(attempts, reason, Date.now(), job.outboxId)
        .run()
      console.error(
        '[outbox:dead]',
        JSON.stringify({ id: job.outboxId, attempts, reason }),
      )
      return 'dead'
    }
    await db
      .prepare(
        `UPDATE notify_outbox
         SET attempts = ?, last_error = ?, next_attempt_at = ?
         WHERE id = ?`,
      )
      .bind(attempts, reason, Date.now() + backoffMs(attempts), job.outboxId)
      .run()
    return 'retry'
  }
}

/**
 * Re-send everything that is due: never enqueued, or enqueued long enough
 * ago that the Queue's own retry cycle must have finished (see the
 * responsibility split above). Rows in backoff (next_attempt_at in the
 * future) and dead rows are skipped; dead rows are never re-sent again.
 * Never throws for delivery problems - it reports them.
 */
export async function drainOutbox(
  db: D1Database,
  queue: QueueSender,
  opts?: { requeueAfterMs?: number; limit?: number },
): Promise<{ enqueued: number; failed: number; dead: number; pending: number }> {
  const now = Date.now()
  const requeueAfterMs = opts?.requeueAfterMs ?? QUEUE_RETRY_CYCLE_MS
  const rows = await db
    .prepare(
      `SELECT id, payload, attempts FROM notify_outbox
       WHERE delivered_at IS NULL AND dead_at IS NULL
         AND (enqueued_at IS NULL OR enqueued_at < ?)
         AND (next_attempt_at IS NULL OR next_attempt_at <= ?)
       ORDER BY created_at LIMIT ?`,
    )
    .bind(now - requeueAfterMs, now, opts?.limit ?? 25)
    .all<{ id: string; payload: string; attempts: number }>()

  let enqueued = 0
  let failed = 0
  for (const row of rows.results ?? []) {
    let job: NotificationJob
    try {
      job = JSON.parse(row.payload) as NotificationJob
    } catch {
      // unparseable payload: terminal with an observable reason
      await db
        .prepare(
          `UPDATE notify_outbox
           SET last_error = 'unparseable payload', dead_at = ?, next_attempt_at = NULL
           WHERE id = ?`,
        )
        .bind(now, row.id)
        .run()
      continue
    }
    const outcome = await sendOutboxJob(db, queue, job)
    if (outcome === 'sent') enqueued++
    else if (outcome !== 'dead') failed++
  }

  const stats = await db
    .prepare(
      `SELECT
         SUM(CASE WHEN dead_at IS NOT NULL THEN 1 ELSE 0 END) AS dead,
         SUM(CASE WHEN dead_at IS NULL THEN 1 ELSE 0 END) AS pending
       FROM notify_outbox
       WHERE delivered_at IS NULL`,
    )
    .first<{ dead: number | null; pending: number | null }>()
  return {
    enqueued,
    failed,
    // dead/pending are table-wide outstanding counts (observability), not
    // just what this call touched - dead rows are never re-sent, only reported
    dead: stats?.dead ?? 0,
    pending: stats?.pending ?? 0,
  }
}

/** Consumer-side stamp: the job finished, nothing more to redeliver. */
export async function markOutboxDelivered(db: D1Database, outboxId?: string): Promise<void> {
  if (!outboxId) return // jobs enqueued before this migration may still be in flight
  await db
    .prepare('UPDATE notify_outbox SET delivered_at = ? WHERE id = ?')
    .bind(Date.now(), outboxId)
    .run()
}

/**
 * Consumer-side terminal stamp for PERMANENT failures (bad key, unverified
 * domain, unsupported host): the row becomes dead with a safe reason
 * instead of burning the retry budget on a request that can never succeed.
 * NOT delivered — the email was never accepted by the provider. Conditional
 * on dead_at IS NULL so a concurrent writer cannot double-terminal it.
 */
export async function markOutboxDead(db: D1Database, outboxId: string | undefined, reason: string): Promise<void> {
  if (!outboxId) return
  await db
    .prepare(
      `UPDATE notify_outbox
       SET dead_at = ?, last_error = ?, next_attempt_at = NULL
       WHERE id = ? AND dead_at IS NULL AND delivered_at IS NULL`,
    )
    .bind(Date.now(), reason.slice(0, 200), outboxId)
    .run()
}
