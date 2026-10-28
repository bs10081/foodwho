import { Hono } from 'hono'
import { z } from 'zod'
import type { AppEnv } from '../app.ts'
import { requireAdmin, requireUser } from '../auth/session.ts'

/**
 * R1.5 guardrails: minimal reporting + blocking (0009 tables).
 *
 * reports  - any signed-in user may flag a post or a user once each
 *            (UNIQUE on reporter+kind+target, so repeats are idempotent
 *            no-ops). Admins get a read-only listing; R1.5 takes no
 *            automated action on reports.
 * blocks   - A blocks B: B stops seeing A's posts (both directions are
 *            hidden in feed/detail, see posts.ts) and B cannot join or
 *            help on A's posts.
 *
 * All endpoints require a session; the admin listing additionally
 * requires ADMIN_EMAILS membership.
 */
export const guardrails = new Hono<AppEnv>()

guardrails.use('*', requireUser)

const reportSchema = z.object({
  kind: z.enum(['post', 'user']),
  targetId: z.string().trim().min(1).max(64),
  reason: z.string().trim().max(200).nullable().optional(),
})

async function targetExists(
  db: D1Database,
  kind: 'post' | 'user',
  id: string,
): Promise<boolean> {
  const table = kind === 'post' ? 'posts' : 'user'
  const row = await db.prepare(`SELECT 1 AS ok FROM ${table} WHERE id = ?`).bind(id).first<{ ok: number }>()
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
  await c.env.DB.prepare(
    `INSERT INTO reports (id, kind, target_id, reporter_id, reason, created_at)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT (reporter_id, kind, target_id) DO NOTHING`,
  )
    .bind(crypto.randomUUID(), parsed.data.kind, parsed.data.targetId, user.id, parsed.data.reason ?? null, Date.now())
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
  await c.env.DB.prepare(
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

// GET /reports - ADMIN ONLY, read-only listing newest-first with display
// names and a short label for what was flagged. No mutations here.
guardrails.get('/reports', requireAdmin, async (c) => {
  const res = await c.env.DB
    .prepare(
      `SELECT r.id, r.kind, r.target_id, r.reason, r.created_at,
              ru.name AS reporter_name,
              CASE WHEN r.kind = 'post'
                THEN (SELECT substr(p.body, 1, 80) FROM posts p WHERE p.id = r.target_id)
                ELSE (SELECT u.name FROM user u WHERE u.id = r.target_id)
              END AS target_label
       FROM reports r JOIN user ru ON ru.id = r.reporter_id
       ORDER BY r.created_at DESC LIMIT 100`,
    )
    .all()
  return c.json({ reports: res.results ?? [] })
})
