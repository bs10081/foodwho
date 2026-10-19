import { DurableObject } from 'cloudflare:workers'

/**
 * One FeedChannel instance per lab channel.
 *
 * M5 role: a durable *wake-up* scheduler. It does NOT keep business state —
 * D1 is the source of truth. On each alarm it scans D1 for posts whose
 * cutoff has passed and enqueues notification jobs (idempotent via
 * notifications.dedupe_key in the consumer). New posts call scheduleWake().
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

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url)
    if (url.pathname === '/process-due') {
      return Response.json(await this.processDue())
    }
    return new Response('not found', { status: 404 })
  }

  async alarm(): Promise<void> {
    await this.processDue()
  }

  /** Scans D1 for due posts; returns counts (public for tests/ops). */
  async processDue(): Promise<{ offersClosed: number; requestsUnclaimed: number }> {
    const now = Date.now()
    const db = this.env.DB

    // Offers whose cutoff passed -> close them and notify the author.
    const expiredOffers = await db
      .prepare(
        `SELECT id, author_id, lab_id FROM posts
         WHERE kind = 'offer' AND status = 'open' AND cutoff_at IS NOT NULL AND cutoff_at <= ?`,
      )
      .bind(now)
      .all<{ id: string; author_id: string; lab_id: string }>()

    for (const p of expiredOffers.results ?? []) {
      await db.prepare("UPDATE posts SET status = 'closed', closed_at = ? WHERE id = ?")
        .bind(now, p.id)
        .run()
      await this.env.NOTIFY_QUEUE.send({
        type: 'notification',
        kind: 'offer_cutoff',
        postId: p.id,
      })
    }

    // Requests still unclaimed at their deadline -> notify the author.
    const unclaimed = await db
      .prepare(
        `SELECT id, author_id FROM posts
         WHERE kind = 'request' AND status = 'open' AND cutoff_at IS NOT NULL AND cutoff_at <= ?`,
      )
      .bind(now)
      .all<{ id: string; author_id: string }>()

    for (const p of unclaimed.results ?? []) {
      await this.env.NOTIFY_QUEUE.send({
        type: 'notification',
        kind: 'request_unclaimed',
        postId: p.id,
      })
    }

    // Schedule the next future cutoff, if any.
    const next = await db
      .prepare(
        `SELECT MIN(cutoff_at) AS t FROM posts
         WHERE status = 'open' AND cutoff_at IS NOT NULL AND cutoff_at > ?`,
      )
      .bind(now)
      .first<{ t: number | null }>()

    if (next?.t) {
      await this.ctx.storage.put('nextWake', next.t)
      this.ctx.storage.setAlarm(next.t)
    } else {
      await this.ctx.storage.delete('nextWake')
    }

    return {
      offersClosed: (expiredOffers.results ?? []).length,
      requestsUnclaimed: (unclaimed.results ?? []).length,
    }
  }
}
