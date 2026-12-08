import { Hono } from 'hono'
import { z } from 'zod'
import type { AppEnv } from '../app.ts'
import { requireAdmin, requireUser } from '../auth/session.ts'
import { REPORT_CATEGORIES } from '../moderation/guard.ts'

/**
 * R1.5 + R4 guardrails: structured reporting + blocking.
 *
 * reports  - any signed-in user may flag a post, comment, or user once each
 *            (UNIQUE on reporter+kind+target, so repeats are idempotent
 *            no-ops). Growth-friendly: reports NEVER auto-nuke content on a
 *            single flag; admins triage and act in /admin.
 * blocks   - A blocks B: both directions stop seeing each other's posts and
 *            comments, and neither can join/help/comment on the other's posts.
 */
export const guardrails = new Hono<AppEnv>()

guardrails.use('*', requireUser)

const reportSchema = z.object({
  kind: z.enum(['post', 'user', 'comment']),
  targetId: z.string().trim().min(1).max(64),
  category: z.enum(REPORT_CATEGORIES).nullable().optional(),
  reason: z.string().trim().max(200).nullable().optional(),
})

async function targetExists(
  db: D1Database,
  kind: 'post' | 'user' | 'comment',
  id: string,
): Promise<boolean> {
  if (kind === 'comment') {
    const row = await db
      .prepare('SELECT 1 AS ok FROM post_comments WHERE id = ? AND deleted_at IS NULL')
      .bind(id)
      .first<{ ok: number }>()
    return Boolean(row)
  }
  const table = kind === 'post' ? 'posts' : 'user'
  const row = await db
    .prepare(`SELECT 1 AS ok FROM ${table} WHERE id = ?`)
    .bind(id)
    .first<{ ok: number }>()
  return Boolean(row)
}

// POST /reports - idempotent flag (second call for the same target is a no-op).
guardrails.post('/reports', async (c) => {
  const user = c.get('user')
  const parsed = reportSchema.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return c.json({ error: 'invalid_body', issues: parsed.error.issues }, 400)
  if (parsed.data.kind === 'user' && parsed.data.targetId === user.id) {
    return c.json({ error: 'cannot_report_self' }, 400)
  }
  if (!(await targetExists(c.env.DB, parsed.data.kind, parsed.data.targetId))) {
    return c.json({ error: 'target_not_found' }, 404)
  }
  await c.env.DB
    .prepare(
      `INSERT INTO reports (id, kind, target_id, reporter_id, category, reason, status, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 'open', ?)
       ON CONFLICT (reporter_id, kind, target_id) DO NOTHING`,
    )
    .bind(
      crypto.randomUUID(),
      parsed.data.kind,
      parsed.data.targetId,
      user.id,
      parsed.data.category ?? null,
      parsed.data.reason ?? null,
      Date.now(),
    )
    .run()
  return c.json({ ok: true })
})

const blockSchema = z.object({ userId: z.string().trim().min(1).max(64) })

// GET /blocks - who I have blocked (display names for the settings UI).
guardrails.get('/blocks', async (c) => {
  const user = c.get('user')
  const res = await c.env.DB
    .prepare(
      `SELECT b.blocked_user_id, u.name AS blocked_name, b.created_at
       FROM blocks b JOIN user u ON u.id = b.blocked_user_id
       WHERE b.user_id = ? ORDER BY b.created_at DESC`,
    )
    .bind(user.id)
    .all()
  return c.json({ blocks: res.results ?? [] })
})

// POST /blocks - idempotent block.
guardrails.post('/blocks', async (c) => {
  const user = c.get('user')
  const parsed = blockSchema.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return c.json({ error: 'invalid_body' }, 400)
  if (parsed.data.userId === user.id) return c.json({ error: 'cannot_block_self' }, 400)
  if (!(await targetExists(c.env.DB, 'user', parsed.data.userId))) {
    return c.json({ error: 'target_not_found' }, 404)
  }
  await c.env.DB
    .prepare(
      'INSERT INTO blocks (user_id, blocked_user_id, created_at) VALUES (?, ?, ?) ON CONFLICT (user_id, blocked_user_id) DO NOTHING',
    )
    .bind(user.id, parsed.data.userId, Date.now())
    .run()
  return c.json({ ok: true })
})

// DELETE /blocks/:userId - un-block (idempotent).
guardrails.delete('/blocks/:userId', async (c) => {
  const user = c.get('user')
  await c.env.DB
    .prepare('DELETE FROM blocks WHERE user_id = ? AND blocked_user_id = ?')
    .bind(user.id, c.req.param('userId'))
    .run()
  return c.json({ ok: true })
})

// GET /reports - ADMIN ONLY, enriched moderation triage queue.
guardrails.get('/reports', requireAdmin, async (c) => {
  const statusFilter = c.req.query('status')
  const validStatus =
    statusFilter === 'open' || statusFilter === 'resolved' || statusFilter === 'dismissed'
      ? statusFilter
      : null

  const where = validStatus ? 'WHERE r.status = ?1' : ''
  const sql = `SELECT r.id, r.kind, r.target_id, r.category, r.reason, r.status,
              r.resolved_at, r.resolution_note, r.created_at,
              ru.name AS reporter_name,
              (SELECT u.name FROM user u WHERE u.id = r.resolved_by) AS resolved_by_name,
              (SELECT COUNT(*) FROM reports r2 WHERE r2.kind = r.kind AND r2.target_id = r.target_id) AS target_report_count,
              CASE r.kind
                WHEN 'post' THEN (SELECT substr(p.body, 1, 100) FROM posts p WHERE p.id = r.target_id)
                WHEN 'comment' THEN (SELECT substr(pc.body, 1, 100) FROM post_comments pc WHERE pc.id = r.target_id)
                ELSE (SELECT u.name FROM user u WHERE u.id = r.target_id)
              END AS target_label,
              CASE r.kind
                WHEN 'post' THEN r.target_id
                WHEN 'comment' THEN (SELECT pc.post_id FROM post_comments pc WHERE pc.id = r.target_id)
                ELSE NULL
              END AS target_post_id,
              CASE r.kind
                WHEN 'post' THEN (SELECT p.author_id FROM posts p WHERE p.id = r.target_id)
                WHEN 'comment' THEN (SELECT pc.author_id FROM post_comments pc WHERE pc.id = r.target_id)
                ELSE r.target_id
              END AS target_author_id,
              CASE r.kind
                WHEN 'post' THEN (SELECT u.name FROM posts p JOIN user u ON u.id = p.author_id WHERE p.id = r.target_id)
                WHEN 'comment' THEN (SELECT u.name FROM post_comments pc JOIN user u ON u.id = pc.author_id WHERE pc.id = r.target_id)
                ELSE (SELECT u.name FROM user u WHERE u.id = r.target_id)
              END AS target_author_name,
              CASE r.kind
                WHEN 'post' THEN (SELECT p.hidden_at IS NOT NULL FROM posts p WHERE p.id = r.target_id)
                WHEN 'comment' THEN (SELECT pc.deleted_at IS NOT NULL FROM post_comments pc WHERE pc.id = r.target_id)
                ELSE 0
              END AS target_hidden
       FROM reports r JOIN user ru ON ru.id = r.reporter_id
       ${where}
       ORDER BY CASE WHEN r.status = 'open' THEN 0 ELSE 1 END, r.created_at DESC
       LIMIT 100`

  const stmt = c.env.DB.prepare(sql)
  const res = validStatus ? await stmt.bind(validStatus).all() : await stmt.all()
  return c.json({ reports: res.results ?? [] })
})
