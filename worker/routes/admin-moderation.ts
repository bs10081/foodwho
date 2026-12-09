import { Hono } from 'hono'
import { z } from 'zod'
import type { AppEnv } from '../app.ts'
import { requireAdmin, requireUser } from '../auth/session.ts'
import { broadcastRealtime } from '../durable-objects/realtime-hub.ts'
import { writeAuditLog } from '../moderation/guard.ts'

/**
 * R4 Admin Moderation Console API (/api/admin/mod/*).
 * Strictly fail-closed via requireUser + requireAdmin (ADMIN_EMAILS).
 * Every destructive/moderation action is reversible where appropriate and
 * written to `admin_audit_logs`.
 */
export const adminModeration = new Hono<AppEnv>()

adminModeration.use('*', requireUser, requireAdmin)

const PERM_SUSPEND_MS = 9_999_999_999_999

// GET /overview — posts, users, and audit trail for the /admin tabs.
adminModeration.get('/overview', async (c) => {
  const db = c.env.DB
  const [postsRes, usersRes, auditRes] = await Promise.all([
    db
      .prepare(
        `SELECT p.id, p.kind, p.status, p.body, p.area, p.school_id, p.created_at,
                p.hidden_at, p.hidden_reason,
                u.id AS author_id, u.name AS author_name, u.email AS author_email,
                sch.name AS school_name,
                (SELECT COUNT(*) FROM post_comments pc WHERE pc.post_id = p.id AND pc.deleted_at IS NULL) AS comment_count,
                (SELECT COUNT(*) FROM reports r WHERE r.kind = 'post' AND r.target_id = p.id AND r.status = 'open') AS open_reports
           FROM posts p
           JOIN user u ON u.id = p.author_id
           LEFT JOIN schools sch ON sch.id = p.school_id
          ORDER BY p.created_at DESC
          LIMIT 60`,
      )
      .all(),
    db
      .prepare(
        `SELECT u.id, u.name, u.email, u.createdAt AS created_at,
                um.suspended_until, um.reason AS mod_reason, COALESCE(um.warn_count, 0) AS warn_count,
                (SELECT GROUP_CONCAT(s.id) FROM school_members sm JOIN schools s ON s.id = sm.school_id WHERE sm.user_id = u.id) AS school_ids,
                (SELECT COUNT(*) FROM posts p WHERE p.author_id = u.id) AS post_count,
                (SELECT COUNT(*) FROM post_comments pc WHERE pc.author_id = u.id AND pc.deleted_at IS NULL) AS comment_count,
                (SELECT COUNT(*) FROM reports r WHERE r.kind = 'user' AND r.target_id = u.id AND r.status = 'open') AS open_reports
           FROM user u
           LEFT JOIN user_moderation um ON um.user_id = u.id
          ORDER BY u.createdAt DESC
          LIMIT 100`,
      )
      .all(),
    db
      .prepare(
        `SELECT a.id, a.action, a.target_kind, a.target_id, a.note, a.created_at,
                u.name AS admin_name
           FROM admin_audit_logs a
           JOIN user u ON u.id = a.admin_id
          ORDER BY a.created_at DESC
          LIMIT 50`,
      )
      .all(),
  ])

  return c.json({
    posts: postsRes.results ?? [],
    users: usersRes.results ?? [],
    audit: auditRes.results ?? [],
  })
})

const resolveReportSchema = z.object({
  status: z.enum(['resolved', 'dismissed']),
  note: z.string().trim().max(300).nullable().optional(),
  hideTarget: z.boolean().optional(),
})

// POST /reports/:id/resolve — triage a report (and sibling open reports on the same target).
adminModeration.post('/reports/:id/resolve', async (c) => {
  const admin = c.get('user')
  const reportId = c.req.param('id') ?? ''
  const parsed = resolveReportSchema.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return c.json({ error: 'invalid_body' }, 400)

  const report = await c.env.DB
    .prepare('SELECT id, kind, target_id FROM reports WHERE id = ?')
    .bind(reportId)
    .first<{ id: string; kind: 'post' | 'user' | 'comment'; target_id: string }>()
  if (!report) return c.json({ error: 'not_found' }, 404)

  const now = Date.now()
  const note = parsed.data.note ?? null
  const stmts: D1PreparedStatement[] = [
    // Resolve this report plus any other open reports pointing at the exact same target.
    c.env.DB
      .prepare(
        `UPDATE reports
            SET status = ?, resolved_at = ?, resolved_by = ?, resolution_note = ?
          WHERE id = ? OR (kind = ? AND target_id = ? AND status = 'open')`,
      )
      .bind(parsed.data.status, now, admin.id, note, report.id, report.kind, report.target_id),
  ]

  let broadcastPostId: string | null = null
  if (parsed.data.hideTarget) {
    if (report.kind === 'post') {
      stmts.push(
        c.env.DB
          .prepare('UPDATE posts SET hidden_at = ?, hidden_by = ?, hidden_reason = ? WHERE id = ?')
          .bind(now, admin.id, note ?? 'moderated_via_report', report.target_id),
      )
      broadcastPostId = report.target_id
    } else if (report.kind === 'comment') {
      const cm = await c.env.DB
        .prepare('SELECT post_id FROM post_comments WHERE id = ?')
        .bind(report.target_id)
        .first<{ post_id: string }>()
      stmts.push(
        c.env.DB
          .prepare(
            'UPDATE post_comments SET deleted_at = ?, deleted_by = ?, delete_reason = ? WHERE id = ?',
          )
          .bind(now, admin.id, note ?? 'moderated_via_report', report.target_id),
      )
      broadcastPostId = cm?.post_id ?? null
    }
  }

  await c.env.DB.batch(stmts)
  if (parsed.data.hideTarget && report.kind === 'post') {
    await pruneOrphanStoreForHiddenPost(c.env.DB, report.target_id).catch(() => false)
  }
  await writeAuditLog(c.env.DB, {
    adminId: admin.id,
    action: parsed.data.hideTarget
      ? `report_${parsed.data.status}_and_hide`
      : `report_${parsed.data.status}`,
    targetKind: report.kind,
    targetId: report.target_id,
    note,
  })

  if (broadcastPostId) {
    broadcastRealtime(c.env, c.executionCtx, {
      scope: 'post',
      id: broadcastPostId,
      reason: 'moderated',
    })
  }

  return c.json({ ok: true })
})

/**
 * When an admin hides/bans a post, remove its associated shared store if no
 * other visible (non-hidden) posts reference that store — so spam/troll posts
 * never leave junk entries in the Shared Stores Wiki.
 */
async function pruneOrphanStoreForHiddenPost(db: D1Database, postId: string): Promise<boolean> {
  const row = await db
    .prepare('SELECT store_id FROM posts WHERE id = ?')
    .bind(postId)
    .first<{ store_id: string | null }>()
  if (!row?.store_id) return false
  const storeId = row.store_id

  const otherVisible = await db
    .prepare(
      'SELECT 1 AS ok FROM posts WHERE store_id = ?1 AND id != ?2 AND hidden_at IS NULL LIMIT 1',
    )
    .bind(storeId, postId)
    .first<{ ok: number }>()
  if (otherVisible) return false

  await db.batch([
    db.prepare('UPDATE posts SET store_id = NULL WHERE store_id = ?').bind(storeId),
    db.prepare('DELETE FROM store_menu WHERE store_id = ?').bind(storeId),
    db.prepare('DELETE FROM user_favorite_stores WHERE store_id = ?').bind(storeId),
    db.prepare('DELETE FROM store_proposals WHERE store_id = ?').bind(storeId),
    db.prepare('DELETE FROM stores WHERE id = ?').bind(storeId),
  ])
  return true
}

const reasonSchema = z.object({
  reason: z.string().trim().max(300).nullable().optional(),
})

// POST /posts/:id/hide — soft-hide a post from public feeds/details/OG.
adminModeration.post('/posts/:id/hide', async (c) => {
  const admin = c.get('user')
  const postId = c.req.param('id') ?? ''
  const parsed = reasonSchema.safeParse(await c.req.json().catch(() => ({})))
  const reason = parsed.success ? (parsed.data.reason ?? null) : null

  const exists = await c.env.DB
    .prepare('SELECT id FROM posts WHERE id = ?')
    .bind(postId)
    .first<{ id: string }>()
  if (!exists) return c.json({ error: 'not_found' }, 404)

  const now = Date.now()
  await c.env.DB.batch([
    c.env.DB
      .prepare('UPDATE posts SET hidden_at = ?, hidden_by = ?, hidden_reason = ? WHERE id = ?')
      .bind(now, admin.id, reason, postId),
    c.env.DB
      .prepare(
        `UPDATE reports
            SET status = 'resolved', resolved_at = ?, resolved_by = ?, resolution_note = COALESCE(resolution_note, ?)
          WHERE kind = 'post' AND target_id = ? AND status = 'open'`,
      )
      .bind(now, admin.id, reason ?? 'post_hidden', postId),
  ])

  await pruneOrphanStoreForHiddenPost(c.env.DB, postId).catch(() => false)

  await writeAuditLog(c.env.DB, {
    adminId: admin.id,
    action: 'hide_post',
    targetKind: 'post',
    targetId: postId,
    note: reason,
  })
  broadcastRealtime(c.env, c.executionCtx, { scope: 'post', id: postId, reason: 'post_hidden' })
  return c.json({ ok: true })
})

// POST /posts/:id/restore — unhide a previously hidden post.
adminModeration.post('/posts/:id/restore', async (c) => {
  const admin = c.get('user')
  const postId = c.req.param('id') ?? ''
  const exists = await c.env.DB
    .prepare('SELECT id FROM posts WHERE id = ?')
    .bind(postId)
    .first<{ id: string }>()
  if (!exists) return c.json({ error: 'not_found' }, 404)

  await c.env.DB
    .prepare('UPDATE posts SET hidden_at = NULL, hidden_by = NULL, hidden_reason = NULL WHERE id = ?')
    .bind(postId)
    .run()

  await writeAuditLog(c.env.DB, {
    adminId: admin.id,
    action: 'restore_post',
    targetKind: 'post',
    targetId: postId,
  })
  broadcastRealtime(c.env, c.executionCtx, { scope: 'post', id: postId, reason: 'post_restored' })
  return c.json({ ok: true })
})

// DELETE /comments/:id — admin soft-deletes a comment.
adminModeration.delete('/comments/:id', async (c) => {
  const admin = c.get('user')
  const commentId = c.req.param('id') ?? ''
  const parsed = reasonSchema.safeParse(await c.req.json().catch(() => ({})))
  const reason = parsed.success ? (parsed.data.reason ?? null) : null

  const cm = await c.env.DB
    .prepare('SELECT id, post_id FROM post_comments WHERE id = ?')
    .bind(commentId)
    .first<{ id: string; post_id: string }>()
  if (!cm) return c.json({ error: 'not_found' }, 404)

  const now = Date.now()
  await c.env.DB.batch([
    c.env.DB
      .prepare('UPDATE post_comments SET deleted_at = ?, deleted_by = ?, delete_reason = ? WHERE id = ?')
      .bind(now, admin.id, reason, commentId),
    c.env.DB
      .prepare(
        `UPDATE reports
            SET status = 'resolved', resolved_at = ?, resolved_by = ?, resolution_note = COALESCE(resolution_note, ?)
          WHERE kind = 'comment' AND target_id = ? AND status = 'open'`,
      )
      .bind(now, admin.id, reason ?? 'comment_deleted', commentId),
  ])

  await writeAuditLog(c.env.DB, {
    adminId: admin.id,
    action: 'delete_comment',
    targetKind: 'comment',
    targetId: commentId,
    note: reason,
  })
  broadcastRealtime(c.env, c.executionCtx, { scope: 'post', id: cm.post_id, reason: 'comment_deleted' })
  return c.json({ ok: true })
})

const moderateUserSchema = z.object({
  action: z.enum(['warn', 'suspend_24h', 'suspend_7d', 'suspend_perm', 'unsuspend']),
  reason: z.string().trim().max(300).nullable().optional(),
})

// POST /users/:id/moderate — warn, temporarily suspend, or unsuspend a user.
adminModeration.post('/users/:id/moderate', async (c) => {
  const admin = c.get('user')
  const targetUserId = c.req.param('id') ?? ''
  const parsed = moderateUserSchema.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return c.json({ error: 'invalid_body' }, 400)
  if (targetUserId === admin.id) return c.json({ error: 'cannot_moderate_self' }, 400)

  const target = await c.env.DB
    .prepare('SELECT id FROM user WHERE id = ?')
    .bind(targetUserId)
    .first<{ id: string }>()
  if (!target) return c.json({ error: 'user_not_found' }, 404)

  const now = Date.now()
  const { action, reason } = parsed.data
  let suspendedUntil: number | null = null
  let bumpWarn = 0

  if (action === 'warn') {
    bumpWarn = 1
  } else if (action === 'suspend_24h') {
    suspendedUntil = now + 24 * 3600_000
    bumpWarn = 1
  } else if (action === 'suspend_7d') {
    suspendedUntil = now + 7 * 24 * 3600_000
    bumpWarn = 1
  } else if (action === 'suspend_perm') {
    suspendedUntil = PERM_SUSPEND_MS
    bumpWarn = 1
  } else if (action === 'unsuspend') {
    suspendedUntil = null
  }

  if (action === 'warn') {
    await c.env.DB
      .prepare(
        `INSERT INTO user_moderation (user_id, suspended_until, reason, warn_count, updated_by, updated_at)
         VALUES (?, NULL, ?, 1, ?, ?)
         ON CONFLICT (user_id) DO UPDATE SET
           reason = COALESCE(excluded.reason, user_moderation.reason),
           warn_count = user_moderation.warn_count + 1,
           updated_by = excluded.updated_by,
           updated_at = excluded.updated_at`,
      )
      .bind(targetUserId, reason ?? null, admin.id, now)
      .run()
  } else {
    await c.env.DB
      .prepare(
        `INSERT INTO user_moderation (user_id, suspended_until, reason, warn_count, updated_by, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT (user_id) DO UPDATE SET
           suspended_until = excluded.suspended_until,
           reason = excluded.reason,
           warn_count = user_moderation.warn_count + ?,
           updated_by = excluded.updated_by,
           updated_at = excluded.updated_at`,
      )
      .bind(targetUserId, suspendedUntil, reason ?? null, bumpWarn, admin.id, now, bumpWarn)
      .run()
  }

  // Gentle in-app notification so the user understands moderation feedback.
  if (action !== 'unsuspend') {
    await c.env.DB
      .prepare(
        `INSERT INTO notifications (id, user_id, dedupe_key, kind, post_id, payload, created_at)
         VALUES (?, ?, ?, 'mod_notice', NULL, ?, ?)
         ON CONFLICT (dedupe_key) DO NOTHING`,
      )
      .bind(
        crypto.randomUUID(),
        targetUserId,
        `mod:${targetUserId}:${now}:${action}`,
        JSON.stringify({ action, reason: reason ?? '' }),
        now,
      )
      .run()
  }

  await writeAuditLog(c.env.DB, {
    adminId: admin.id,
    action,
    targetKind: 'user',
    targetId: targetUserId,
    note: reason ?? null,
  })

  return c.json({ ok: true, suspendedUntil })
})
