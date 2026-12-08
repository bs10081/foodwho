import { Hono } from 'hono'
import { z } from 'zod'
import type { AppEnv } from '../app.ts'
import { requireAdmin, requireUser } from '../auth/session.ts'
import { ensureSchoolMembership, listUserSchools } from '../auth/school.ts'

/**
 * R3 school routes.
 *
 * GET  /api/schools        — public directory (active schools only).
 * GET  /api/me/schools     — the signed-in user's memberships.
 * POST /api/admin/school-members    — admin grants membership (source=admin).
 * DELETE /api/admin/school-members  — admin revokes a membership.
 *
 * Domain-based auto-verification lives in the better-auth user-create hook
 * and the GET /api/me backstop (see worker/auth/school.ts); this route only
 * exposes the directory and the manual admin path.
 */
export const schools = new Hono<AppEnv>()

schools.get('/', async (c) => {
  const res = await c.env.DB
    .prepare('SELECT id, name FROM schools WHERE is_active = 1 ORDER BY id')
    .all<{ id: string; name: string }>()
  return c.json({ schools: res.results ?? [] })
})

schools.get('/me/schools', requireUser, async (c) => {
  const user = c.get('user')
  const list = await listUserSchools(c.env.DB, user.id)
  return c.json({ schools: list })
})

const grantSchema = z.object({
  email: z.string().trim().toLowerCase().email(),
  schoolId: z.string().trim().min(1).max(64),
})

/**
 * Admin grant: find the user by email, attach the school membership with
 * source='admin'. Works even when the email domain matches no school (the
 * admin override is the escape hatch for edge cases). Idempotent.
 */
schools.post('/admin/school-members', requireUser, requireAdmin, async (c) => {
  const parsed = grantSchema.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return c.json({ error: 'invalid_body' }, 400)
  const { email, schoolId } = parsed.data

  const school = await c.env.DB
    .prepare('SELECT id FROM schools WHERE id = ? AND is_active = 1')
    .bind(schoolId)
    .first<{ id: string }>()
  if (!school) return c.json({ error: 'school_not_found' }, 404)

  const target = await c.env.DB
    .prepare('SELECT id, email FROM user WHERE id = (SELECT id FROM user WHERE lower(email) = ? LIMIT 1)')
    .bind(email)
    .first<{ id: string; email: string }>()
  if (!target) return c.json({ error: 'user_not_found' }, 404)

  await c.env.DB
    .prepare(
      `INSERT INTO school_members (user_id, school_id, verified_at, source)
       VALUES (?, ?, ?, 'admin')
       ON CONFLICT (user_id, school_id) DO UPDATE SET source = 'admin'`,
    )
    .bind(target.id, schoolId, Date.now())
    .run()
  return c.json({ ok: true, userId: target.id, schoolId })
})

const revokeSchema = z.object({
  email: z.string().trim().toLowerCase().email(),
  schoolId: z.string().trim().min(1).max(64),
})

schools.delete('/admin/school-members', requireUser, requireAdmin, async (c) => {
  const parsed = revokeSchema.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return c.json({ error: 'invalid_body' }, 400)
  const { email, schoolId } = parsed.data

  const target = await c.env.DB
    .prepare('SELECT id FROM user WHERE lower(email) = ? LIMIT 1')
    .bind(email)
    .first<{ id: string }>()
  if (!target) return c.json({ error: 'user_not_found' }, 404)

  await c.env.DB
    .prepare('DELETE FROM school_members WHERE user_id = ? AND school_id = ?')
    .bind(target.id, schoolId)
    .run()
  return c.json({ ok: true })
})

/**
 * Backfill helper (admin): scan every user and create domain-verified
 * memberships for accounts that predate the school era. Idempotent.
 */
schools.post('/admin/school-members/backfill', requireUser, requireAdmin, async (c) => {
  const res = await c.env.DB.prepare('SELECT id, email FROM user').all<{ id: string; email: string }>()
  let created = 0
  for (const u of res.results ?? []) {
    const existing = await c.env.DB
      .prepare('SELECT 1 AS ok FROM school_members WHERE user_id = ?')
      .bind(u.id)
      .first<{ ok: number }>()
    if (existing) continue
    const schoolId = await ensureSchoolMembership(c.env.DB, u.id, u.email)
    if (schoolId) created++
  }
  return c.json({ ok: true, scanned: res.results?.length ?? 0, created })
})

function maskEmail(email: string): string {
  const [local, domain] = email.split('@')
  if (!local || !domain) return '***'
  const shown = local.length <= 2 ? local[0] ?? '*' : local.slice(0, 2)
  return `${shown}***@${domain}`
}

const TOKEN_RE = /^[a-f0-9]{32,64}$/i

/**
 * Public read-only preview for 1-click student verification link.
 * Intentionally GET-safe (never mutates state so email link-scanners cannot
 * consume the token) and masks the email so no PII leaks.
 */
schools.get('/verify-preview', async (c) => {
  const token = (c.req.query('token') ?? '').trim().toLowerCase()
  if (!TOKEN_RE.test(token)) return c.json({ valid: false, reason: 'not_found' })

  const row = await c.env.DB
    .prepare(
      `SELECT sv.email, sv.status, sv.expires_at, s.name AS school_name
         FROM student_verifications sv
         JOIN schools s ON s.id = sv.school_id
        WHERE sv.outbound_token = ? LIMIT 1`,
    )
    .bind(token)
    .first<{ email: string; status: string; expires_at: number; school_name: string }>()

  if (!row) return c.json({ valid: false, reason: 'not_found' })
  if (row.status === 'verified') {
    return c.json({ valid: false, reason: 'already_verified', schoolName: row.school_name })
  }
  if (row.status !== 'pending' || row.expires_at <= Date.now()) {
    return c.json({ valid: false, reason: 'expired', schoolName: row.school_name })
  }
  return c.json({
    valid: true,
    schoolName: row.school_name,
    maskedEmail: maskEmail(row.email),
    expiresAt: row.expires_at,
  })
})

const confirmTokenSchema = z.object({
  token: z.string().trim().regex(TOKEN_RE),
})

/**
 * Public POST confirmation for the 1-click verification link emailed to the
 * user's school inbox. Works even when opened inside a mobile mail app's
 * in-app browser without an active session cookie because the 192-bit token
 * was delivered exclusively to the school mailbox.
 */
schools.post('/verify-confirm', async (c) => {
  const parsed = confirmTokenSchema.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return c.json({ error: 'invalid_token' }, 400)
  const token = parsed.data.token.toLowerCase()

  const row = await c.env.DB
    .prepare(
      `SELECT sv.id, sv.user_id, sv.school_id, sv.status, sv.expires_at, s.name AS school_name
         FROM student_verifications sv
         JOIN schools s ON s.id = sv.school_id
        WHERE sv.outbound_token = ? LIMIT 1`,
    )
    .bind(token)
    .first<{
      id: string
      user_id: string
      school_id: string
      status: string
      expires_at: number
      school_name: string
    }>()

  if (!row) return c.json({ error: 'not_found' }, 404)
  if (row.status === 'verified') {
    return c.json({ ok: true, alreadyVerified: true, schoolName: row.school_name })
  }
  const now = Date.now()
  if (row.status !== 'pending' || row.expires_at <= now) {
    return c.json({ error: 'expired' }, 400)
  }

  await c.env.DB.batch([
    c.env.DB
      .prepare("UPDATE student_verifications SET status = 'verified' WHERE id = ? AND status = 'pending'")
      .bind(row.id),
    c.env.DB
      .prepare(
        `INSERT INTO school_members (user_id, school_id, verified_at, source)
         SELECT ?, ?, ?, 'domain'
         WHERE EXISTS (SELECT 1 FROM student_verifications WHERE id = ? AND status = 'verified')
         ON CONFLICT (user_id, school_id) DO NOTHING`,
      )
      .bind(row.user_id, row.school_id, now, row.id),
  ])

  return c.json({ ok: true, schoolName: row.school_name })
})
