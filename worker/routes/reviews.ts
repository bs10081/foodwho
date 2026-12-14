import { Hono } from 'hono'
import { z } from 'zod'
import type { AppEnv } from '../app.ts'
import { requireUser } from '../auth/session.ts'
import { broadcastRealtime } from '../durable-objects/realtime-hub.ts'
import { isTranslateRateLimited, translateText, type TargetLang } from '../ai/translate.ts'

/**
 * R3 Phase 5 + R4 full review & campus reputation system:
 * - Mutual rating after an order settles (1 review per direction per order).
 * - Immediate visibility + `new_review` in-app notification for fast positive
 *   feedback loops (2026-12-07 product decision).
 * - 24h edit grace window (`PATCH /api/reviews/orders/:id`) in case a user
 *   mis-taps a star or wants to add tags/comments.
 * - Rich public reputation breakdown (avg score, 1–5 histogram, completed
 *   runner/buyer counts, top praise tags, recent reviews with role context).
 * - Privacy-safe `GET /api/reviews/posts/:postId/author` so anyone can inspect
 *   a post author's reputation without exposing raw user IDs to anonymous reads.
 */

const REVIEW_EDIT_WINDOW_MS = 24 * 3600_000

const reviewSchema = z.object({
  score: z.number().int().min(1).max(5),
  tags: z.array(z.string().trim().min(1).max(30)).max(6).optional(),
  comment: z.string().trim().max(300).nullable().optional(),
})

export const reviews = new Hono<AppEnv>()

function parseTags(raw: string | null): string[] {
  if (!raw) return []
  try {
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed.map((x) => String(x)) : []
  } catch {
    return []
  }
}

async function loadReputationForUser(db: D1Database, userId: string, includeUserId: boolean) {
  const [userRow, prefsRow, schoolRow, revRows, runnerRow, buyerRow] = await Promise.all([
    db.prepare('SELECT name FROM user WHERE id = ?').bind(userId).first<{ name: string }>(),
    db
      .prepare('SELECT avatar_r2_key, bio FROM user_prefs WHERE user_id = ?')
      .bind(userId)
      .first<{ avatar_r2_key: string | null; bio: string | null }>()
      .catch(() => null),
    db
      .prepare(
        `SELECT s.name FROM school_members sm JOIN schools s ON s.id = sm.school_id
          WHERE sm.user_id = ? AND s.is_active = 1
          ORDER BY sm.verified_at ASC LIMIT 1`,
      )
      .bind(userId)
      .first<{ name: string }>(),
    db
      .prepare('SELECT score, tags FROM reviews WHERE ratee_id = ?')
      .bind(userId)
      .all<{ score: number; tags: string | null }>(),
    db
      .prepare("SELECT COUNT(*) AS n FROM orders WHERE runner_id = ? AND status = 'settled'")
      .bind(userId)
      .first<{ n: number }>(),
    db
      .prepare("SELECT COUNT(*) AS n FROM orders WHERE buyer_id = ? AND status = 'settled'")
      .bind(userId)
      .first<{ n: number }>(),
  ])

  const allRevs = revRows.results ?? []
  const count = allRevs.length
  let sum = 0
  const breakdown: Record<'1' | '2' | '3' | '4' | '5', number> = {
    '1': 0,
    '2': 0,
    '3': 0,
    '4': 0,
    '5': 0,
  }
  const tagFreq = new Map<string, number>()

  for (const r of allRevs) {
    sum += r.score
    const key = String(Math.min(5, Math.max(1, Math.round(r.score)))) as '1' | '2' | '3' | '4' | '5'
    breakdown[key] += 1
    for (const tag of parseTags(r.tags)) {
      tagFreq.set(tag, (tagFreq.get(tag) ?? 0) + 1)
    }
  }

  const topTags = [...tagFreq.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 6)
    .map(([tag, n]) => ({ tag, count: n }))

  return {
    ...(includeUserId ? { userId } : {}),
    userName: userRow?.name ?? null,
    avatarUrl: prefsRow?.avatar_r2_key ? `/api/media/${prefsRow.avatar_r2_key}` : null,
    bio: prefsRow?.bio ?? null,
    schoolName: schoolRow?.name ?? null,
    reviewCount: count,
    avgScore: count > 0 ? Math.round((sum / count) * 10) / 10 : null,
    completedAsRunner: Number(runnerRow?.n ?? 0),
    completedAsBuyer: Number(buyerRow?.n ?? 0),
    scoreBreakdown: breakdown,
    topTags,
  }
}

async function loadRecentReviewsForUser(db: D1Database, userId: string) {
  const res = await db
    .prepare(
      `SELECT r.id, r.score, r.tags, r.comment, r.created_at, u.name AS rater_name,
              CASE WHEN o.runner_id = r.ratee_id THEN 'runner' ELSE 'buyer' END AS ratee_role
         FROM reviews r
         JOIN user u ON u.id = r.rater_id
         LEFT JOIN orders o ON o.id = r.order_id
        WHERE r.ratee_id = ?
        ORDER BY r.created_at DESC LIMIT 20`,
    )
    .bind(userId)
    .all<{
      id: string
      score: number
      tags: string | null
      comment: string | null
      created_at: number
      rater_name: string
      ratee_role: 'runner' | 'buyer'
    }>()
  return (res.results ?? []).map((r) => ({
    ...r,
    tags: parseTags(r.tags),
  }))
}

/** POST /api/reviews/orders/:id — rate the counterparty (settled only). */
reviews.post('/orders/:id', requireUser, async (c) => {
  const user = c.get('user')
  const orderId = c.req.param('id') ?? ''
  const parsed = reviewSchema.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return c.json({ error: 'invalid_body' }, 400)

  const order = await c.env.DB
    .prepare('SELECT id, post_id, buyer_id, runner_id, status FROM orders WHERE id = ?')
    .bind(orderId)
    .first<{ id: string; post_id: string | null; buyer_id: string; runner_id: string; status: string }>()
  if (!order) return c.json({ error: 'not_found' }, 404)
  if (order.status !== 'settled') return c.json({ error: 'not_settled' }, 409)

  const isBuyer = order.buyer_id === user.id
  const isRunner = order.runner_id === user.id
  if (!isBuyer && !isRunner) return c.json({ error: 'not_participant' }, 403)
  const rateeId = isBuyer ? order.runner_id : order.buyer_id

  const existing = await c.env.DB
    .prepare('SELECT 1 AS ok FROM reviews WHERE order_id = ? AND rater_id = ?')
    .bind(orderId, user.id)
    .first<{ ok: number }>()
  if (existing) return c.json({ error: 'already_reviewed' }, 409)

  const id = crypto.randomUUID()
  const now = Date.now()
  const tags = parsed.data.tags ?? []
  const comment = parsed.data.comment ?? null

  await c.env.DB.batch([
    c.env.DB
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
        tags.length > 0 ? JSON.stringify(tags) : null,
        comment,
        now,
      ),
    c.env.DB
      .prepare(
        `INSERT INTO notifications (id, user_id, dedupe_key, kind, post_id, payload, created_at)
         VALUES (?, ?, ?, 'new_review', ?, ?, ?)
         ON CONFLICT (dedupe_key) DO NOTHING`,
      )
      .bind(
        crypto.randomUUID(),
        rateeId,
        `review:${orderId}:${user.id}`,
        order.post_id,
        JSON.stringify({
          orderId,
          actorName: user.name,
          score: parsed.data.score,
          tags: tags.slice(0, 3),
          preview: comment ? comment.slice(0, 60) : '',
        }),
        now,
      ),
  ])

  broadcastRealtime(c.env, c.executionCtx, { scope: 'order', id: orderId, reason: 'review' })
  return c.json({ id }, 201)
})

/** PATCH /api/reviews/orders/:id — edit your own review within 24 hours. */
reviews.patch('/orders/:id', requireUser, async (c) => {
  const user = c.get('user')
  const orderId = c.req.param('id') ?? ''
  const parsed = reviewSchema.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return c.json({ error: 'invalid_body' }, 400)

  const existing = await c.env.DB
    .prepare('SELECT id, created_at FROM reviews WHERE order_id = ? AND rater_id = ?')
    .bind(orderId, user.id)
    .first<{ id: string; created_at: number }>()
  if (!existing) return c.json({ error: 'not_found' }, 404)
  if (Date.now() - existing.created_at >= REVIEW_EDIT_WINDOW_MS) {
    return c.json({ error: 'edit_window_expired' }, 409)
  }

  const tags = parsed.data.tags ?? []
  await c.env.DB
    .prepare('UPDATE reviews SET score = ?, tags = ?, comment = ? WHERE id = ?')
    .bind(
      parsed.data.score,
      tags.length > 0 ? JSON.stringify(tags) : null,
      parsed.data.comment ?? null,
      existing.id,
    )
    .run()

  broadcastRealtime(c.env, c.executionCtx, { scope: 'order', id: orderId, reason: 'review_edited' })
  return c.json({ ok: true, id: existing.id })
})

/** GET /api/reviews/users/:id/reputation — public aggregate + tags + completed runs. */
reviews.get('/users/:id/reputation', async (c) => {
  const userId = c.req.param('id') ?? ''
  const data = await loadReputationForUser(c.env.DB, userId, true)
  return c.json(data)
})

/** GET /api/reviews/users/:id — recent reviews ABOUT a user (public). */
reviews.get('/users/:id', async (c) => {
  const userId = c.req.param('id') ?? ''
  const items = await loadRecentReviewsForUser(c.env.DB, userId)
  return c.json({ reviews: items })
})

/**
 * GET /api/reviews/posts/:postId/author — privacy-safe public reputation card
 * for a post's author (never exposes raw author_id to anonymous visitors).
 */
reviews.get('/posts/:postId/author', async (c) => {
  const postId = c.req.param('postId') ?? ''
  const post = await c.env.DB
    .prepare('SELECT author_id FROM posts WHERE id = ? AND hidden_at IS NULL')
    .bind(postId)
    .first<{ author_id: string }>()
  if (!post) return c.json({ error: 'not_found' }, 404)

  const [reputation, list] = await Promise.all([
    loadReputationForUser(c.env.DB, post.author_id, false),
    loadRecentReviewsForUser(c.env.DB, post.author_id),
  ])
  return c.json({ reputation, reviews: list })
})

/** POST /api/reviews/:id/translate — translate a public review comment via local AI. */
reviews.post('/:id/translate', async (c) => {
  const req = (await c.req.json().catch(() => ({}))) as { lang?: string; force?: boolean }
  const lang = req.lang === 'en' || req.lang === 'zh-TW' ? (req.lang as TargetLang) : null
  if (!lang) return c.json({ error: 'invalid_lang' }, 400)

  const row = await c.env.DB
    .prepare('SELECT comment FROM reviews WHERE id = ?')
    .bind(c.req.param('id') ?? '')
    .first<{ comment: string | null }>()
  if (!row?.comment) return c.json({ error: 'not_found' }, 404)

  const ip = c.req.raw.headers.get('cf-connecting-ip') ?? 'local'
  const hour = Math.floor(Date.now() / 3_600_000)
  if (await isTranslateRateLimited(c.env.DB, `tr:pub:${hour}:${ip}`, 160)) {
    return c.json({ error: 'rate_limited' }, 429)
  }

  try {
    const res = await translateText(c.env, row.comment, lang, {
      context: 'review',
      force: Boolean(req.force),
    })
    if (!res) return c.json({ error: 'not_found' }, 404)
    return c.json(res)
  } catch (err) {
    console.error('[translate:review] failed', String(err))
    return c.json({ error: 'translation_failed' }, 502)
  }
})
