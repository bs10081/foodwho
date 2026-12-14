import { DurableObject } from 'cloudflare:workers'
import {
  buildConditionalOutboxInsert,
  buildOrderConditionalOutboxInsert,
  drainOutbox,
  outboxIdFor,
  type NotificationJob,
} from '../notify/outbox.ts'
import { conditionalEventStmt, orderNotifyJob } from '../orders/core.ts'
import { purgeExpiredR2Media } from '../lib/r2-retention.ts'

/**
 * One FeedChannel instance per lab channel.
 *
 * Role: a durable *wake-up* scheduler plus the recovery driver for the
 * notification outbox. It does NOT keep business state — D1 is the source
 * of truth. On each alarm it:
 *   1. transitions due posts to their terminal state and writes the matching
 *      outbox row in the SAME D1 batch (atomic — a queue failure can never
 *      lose the notification, and the conditional INSERT skips the job when
 *      the guarded update lost a race, e.g. the author cancelled first),
 *   2. drains undelivered outbox rows back into NOTIFY_QUEUE,
 *   3. schedules the next wake (next future cutoff, or shortly if the
 *      outbox still has pending work).
 */
export class FeedChannel extends DurableObject<Env> {
  constructor(state: DurableObjectState, env: Env) {
    super(state, env)
  }

  /** Nudge the alarm so a post with `cutoffAt` is processed on time. */
  async scheduleWake(cutoffAt: number): Promise<void> {
    const next = (await this.ctx.storage.get<number>('nextWake')) ?? Infinity
    if (cutoffAt < next) {
      await this.ctx.storage.put('nextWake', cutoffAt)
      this.ctx.storage.setAlarm(cutoffAt)
    }
  }

  /** Guarantee a near-term wake for outbox recovery even when no future
   *  cutoff exists (e.g. a join notification whose queue send failed). */
  async wakeSoon(delayMs = 30_000): Promise<void> {
    const t = Date.now() + delayMs
    const next = (await this.ctx.storage.get<number>('nextWake')) ?? Infinity
    if (t < next) {
      await this.ctx.storage.put('nextWake', t)
      this.ctx.storage.setAlarm(t)
    }
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url)
    if (url.pathname === '/process-due') {
      return Response.json(await this.processDue())
    }
    if (url.pathname === '/drain-outbox') {
      return Response.json(await drainOutbox(this.env.DB, this.env.NOTIFY_QUEUE))
    }
    if (url.pathname === '/clear-alarm') {
      // ops/test helper: cancel the scheduled wake (state stays in D1; the
      // next transition or drain re-arms it)
      await this.ctx.storage.delete('nextWake')
      this.ctx.storage.deleteAlarm()
      return Response.json({ ok: true })
    }
    return new Response('not found', { status: 404 })
  }

  async alarm(): Promise<void> {
    await this.processDue()
  }

  /** Transitions due posts (atomic with their outbox rows), then retries
   *  due (non-dead, non-backoff) jobs. Public for tests/ops via
   *  /process-due. */
  async processDue(): Promise<{
    offersClosed: number
    requestsExpired: number
    outbox: { enqueued: number; failed: number; dead: number; pending: number }
  }> {
    const now = Date.now()
    const db = this.env.DB

    // Offers whose cutoff passed -> close them and notify the author.
    // The guarded UPDATE must see status='open': an author-cancelled offer
    // is never overwritten to 'closed'. The outbox INSERT-SELECT is in the
    // same batch and only inserts when the post really is 'closed' now, so
    // a lost race produces neither the transition nor a notification.
    const dueOffers = await db
      .prepare(
        `SELECT id FROM posts
         WHERE kind = 'offer' AND status = 'open' AND cutoff_at IS NOT NULL AND cutoff_at <= ?`,
      )
      .bind(now)
      .all<{ id: string }>()

    let offersClosed = 0
    for (const p of dueOffers.results ?? []) {
      const job: NotificationJob = {
        type: 'notification',
        kind: 'offer_cutoff',
        postId: p.id,
        outboxId: outboxIdFor('offer_cutoff', p.id),
      }
      // R2 (review B-2): an offer reaching its cutoff becomes 'closed',
      // NOT 'expired' - and only orders that were never confirmed ('requested',
      // reserved for a future approval switch) expire here. Accepted orders
      // keep running: the runner has a seat and the parties finish it.
      const pendingOrders = await db
        .prepare("SELECT id, buyer_id FROM orders WHERE post_id = ? AND status = 'requested'")
        .bind(p.id)
        .all<{ id: string; buyer_id: string }>()
      const stmts = [
        db
          .prepare("UPDATE posts SET status = 'closed', closed_at = ? WHERE id = ? AND status = 'open'")
          .bind(now, p.id),
        db
          .prepare("UPDATE orders SET status = 'expired', updated_at = ? WHERE post_id = ? AND status = 'requested'")
          .bind(now, p.id),
        buildConditionalOutboxInsert(db, job, 'closed'),
      ]
      const results = await db.batch(stmts)
      // Only the pass whose cascade UPDATE actually flipped rows writes the
      // per-order events/notifications (two DO instances can processDue the
      // same post; the conditional INSERT alone cannot tell them apart).
      if ((results[1]?.meta?.changes ?? 0) > 0) {
        const evtStmts: D1PreparedStatement[] = []
        for (const o of pendingOrders.results ?? []) {
          const evId = crypto.randomUUID()
          evtStmts.push(
            conditionalEventStmt(
              db,
              { id: evId, orderId: o.id, type: 'expire', actorId: null, at: now, data: { post_cutoff: true } },
              o.id,
              'expired',
            ),
          )
          evtStmts.push(
            buildOrderConditionalOutboxInsert(
              db,
              orderNotifyJob(p.id, o.id, evId, o.buyer_id, 'expire'),
              o.id,
              'expired',
            ),
          )
        }
        if (evtStmts.length > 0) await db.batch(evtStmts)
      }
      if ((results[0]?.meta?.changes ?? 0) > 0) offersClosed++
    }

    // Requests still unclaimed at their deadline -> persist the terminal
    // state 'expired' (0005 migration) so DB status matches what the read
    // layer displays, and notify the author exactly once per transition.
    // Same pattern as above: the conditional UPDATE is the single authority
    // (if /claim won the race this sees changes=0), and the outbox row is
    // written in the same transaction, never after it.
    const unclaimed = await db
      .prepare(
        `SELECT id FROM posts
         WHERE kind = 'request' AND status = 'open' AND cutoff_at IS NOT NULL AND cutoff_at <= ?`,
      )
      .bind(now)
      .all<{ id: string }>()

    let requestsExpired = 0
    for (const p of unclaimed.results ?? []) {
      const job: NotificationJob = {
        type: 'notification',
        kind: 'request_unclaimed',
        postId: p.id,
        outboxId: outboxIdFor('request_unclaimed', p.id),
      }
      // A request past its deadline without a claim has no orders by
      // construction (claim only succeeds before the cutoff); the cascade
      // is here so the rule stays uniform if 'requested' orders ever exist.
      const pendingOrders = await db
        .prepare("SELECT id, buyer_id FROM orders WHERE post_id = ? AND status = 'requested'")
        .bind(p.id)
        .all<{ id: string; buyer_id: string }>()
      const stmts = [
        db
          .prepare("UPDATE posts SET status = 'expired', closed_at = ? WHERE id = ? AND status = 'open'")
          .bind(now, p.id),
        db
          .prepare("UPDATE orders SET status = 'expired', updated_at = ? WHERE post_id = ? AND status = 'requested'")
          .bind(now, p.id),
        buildConditionalOutboxInsert(db, job, 'expired'),
      ]
      const results = await db.batch(stmts)
      if ((results[1]?.meta?.changes ?? 0) > 0) {
        const evtStmts: D1PreparedStatement[] = []
        for (const o of pendingOrders.results ?? []) {
          const evId = crypto.randomUUID()
          evtStmts.push(
            conditionalEventStmt(
              db,
              { id: evId, orderId: o.id, type: 'expire', actorId: null, at: now, data: { post_cutoff: true } },
              o.id,
              'expired',
            ),
          )
          evtStmts.push(
            buildOrderConditionalOutboxInsert(
              db,
              orderNotifyJob(p.id, o.id, evId, o.buyer_id, 'expire'),
              o.id,
              'expired',
            ),
          )
        }
        if (evtStmts.length > 0) await db.batch(evtStmts)
      }
      if ((results[0]?.meta?.changes ?? 0) > 0) requestsExpired++
    }

    // R1.5 housekeeping: magic-link rate buckets are keyed by clock
    // window, so a row whose window is long over is dead weight. Prune
    // anything not touched for more than two days. This runs from every
    // channel alarm; the DELETE is idempotent and cheap. Best-effort on
    // purpose: a transient D1 error here must NOT abort the same pass
    // that drains the notification outbox (the next alarm retries).
    // (Notification emails deliberately do NOT go through this limiter
    // - noted in the delivery report.)
    try {
      await db
        .prepare('DELETE FROM rate_limit_bucket WHERE updated_at < ?')
        .bind(now - 2 * 24 * 3600_000)
        .run()
    } catch (err) {
      console.error('[feed-channel] rate bucket prune failed', String(err))
    }

    try {
      await purgeExpiredR2Media(this.env, 100)
    } catch (err) {
      console.error('[feed-channel] R2 retention prune failed', String(err))
    }

    // Retry anything due (never-enqueued rows, or rows whose queue cycle
    // AND backoff window have passed). Dead rows are terminal and never
    // re-sent here or by any later alarm.
    const outbox = await drainOutbox(db, this.env.NOTIFY_QUEUE)

    // Next wake: the next future cutoff, or the earliest scheduled outbox
    // retry (rows awaiting backoff carry next_attempt_at; rows that may be
    // re-enqueued once their queue cycle elapsed get a bounded probe).
    // Dead rows contribute nothing.
    const next = await db
      .prepare(
        `SELECT MIN(t) AS t FROM (
           SELECT MIN(cutoff_at) AS t FROM posts
            WHERE status = 'open' AND cutoff_at IS NOT NULL AND cutoff_at > ?
           UNION ALL
           SELECT MIN(
             CASE WHEN next_attempt_at IS NOT NULL THEN next_attempt_at
                  ELSE MAX(COALESCE(enqueued_at, 0) + 1800000, created_at)
             END) AS t
             FROM notify_outbox
            WHERE delivered_at IS NULL AND dead_at IS NULL
         )`,
      )
      .bind(now)
      .first<{ t: number | null }>()

    const wake = next?.t != null && next.t > now ? next.t : null
    if (wake != null) {
      await this.ctx.storage.put('nextWake', wake)
      this.ctx.storage.setAlarm(wake)
    } else {
      await this.ctx.storage.delete('nextWake')
    }

    return { offersClosed, requestsExpired, outbox }
  }
}
