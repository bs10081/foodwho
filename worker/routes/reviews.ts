import { Hono } from 'hono'
import { z } from 'zod'
import type { AppEnv } from '../app.ts'
import { requireUser } from '../auth/session.ts'

/**
 * R3 Phase 5 reviews: mutual rating after an order settles. One review per
 * direction per order (UNIQUE order_id+rater_id in 0015). Only settled
 * orders; only the two participants rate each other. Reputation computed
 * on read (campus scale is small — no denormalized table in v1).
 */

const reviewSchema = z.object({
  score: z.number().int().min(1).max(5),
  tags: z.array(z.string().trim().min(1).max(30)).max(6).optional(),
  comment: z.string().trim().max(300).nullable().optional(),
})

export const reviews = new Hono<AppEnv>()

// GET reputation / user reviews are PUBLIC (star ratings show on profiles &
// posts to anonymous viewers). Only writing a review needs a session.

/** POST /api/reviews/orders/:id — rate the counterparty (settled only). */
reviews.post('/orders/:id', requireUser, async (c) => {
  const user = c.get('user')
  const orderId = c.req.param('id') ?? ''
  const parsed = reviewSchema.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return c.json({ error: 'invalid_body' }, 400)

  const order = await c.env.DB
    .prepare('SELECT id, buyer_id, runner_id, status FROM orders WHERE id = ?')
    .bind(orderId)
    .first<{ id: string; buyer_id: string; runner_id: string; status: string }>()
  if (!order) return c.json({ error: 'not_found' }, 404)
  if (order.status !== 'settled') return c.json({ error: 'not_settled' }, 409)

  const isBuyer = order.buyer_id === user.id
  const isRunner = order.runner_id === user.id
  if (!isBuyer && !isRunner) return c.json({ error: 'not_participant' }, 403)
  const rateeId = isBuyer ? order.runner_id : order.buyer_id

  // Idempotent: a second review for the same (order, rater) is rejected.
  const existing = await c.env.DB
    .prepare('SELECT 1 AS ok FROM reviews WHERE order_id = ? AND rater_id = ?')
    .bind(orderId, user.id)
    .first<{ ok: number }>()
  if (existing) return c.json({ error: 'already_reviewed' }, 409)

  const id = crypto.randomUUID()
  await c.env.DB
    .prepare(
      `INSERT INTO reviews (id, order_id, rater_id, ratee_id, score, tags, comment, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      id,
      orderId,
      user.id,
      rateeId,
      parsed.data.score,
      parsed.data.tags ? JSON.stringify(parsed.data.tags) : null,
      parsed.data.comment ?? null,
      Date.now(),
    )
    .run()
  return c.json({ id }, 201)
})

/** GET /api/reviews/users/:id/reputation — public aggregate (avg + count). */
reviews.get('/users/:id/reputation', async (c) => {
  const row = await c.env.DB
    .prepare(
      `SELECT COUNT(*) AS n, AVG(score) AS avg FROM reviews WHERE ratee_id = ?`,
    )
    .bind(c.req.param('id'))
    .first<{ n: number; avg: number | null }>()
  const count = Number(row?.n ?? 0)
  return c.json({
    userId: c.req.param('id'),
    reviewCount: count,
    avgScore: count > 0 && row?.avg != null ? Math.round(Number(row.avg) * 10) / 10 : null,
  })
})

/** GET /api/reviews/users/:id — recent reviews ABOUT a user (public). */
reviews.get('/users/:id', async (c) => {
  const res = await c.env.DB
    .prepare(
      `SELECT r.id, r.score, r.tags, r.comment, r.created_at, u.name AS rater_name
         FROM reviews r JOIN user u ON u.id = r.rater_id
        WHERE r.ratee_id = ?
        ORDER BY r.created_at DESC LIMIT 20`,
    )
    .bind(c.req.param('id'))
    .all<{
      id: string
      score: number
      tags: string | null
      comment: string | null
      created_at: number
      rater_name: string
    }>()
  const items = (res.results ?? []).map((r) => ({
    ...r,
    tags: r.tags ? (JSON.parse(r.tags) as string[]) : [],
  }))
  return c.json({ reviews: items })
})
