import { Hono } from 'hono'
import { z } from 'zod'
import type { AppEnv } from '../app.ts'
import { isAdminEmail, requireUser } from '../auth/session.ts'
import { ensureSchoolMembership, listUserSchools, resolveSchoolForEmail } from '../auth/school.ts'

const LANGS = ['zh-TW', 'en'] as const

const profilePatch = z.object({
  name: z.string().trim().min(1).max(40).optional(),
  labId: z
    .string()
    .regex(/^lab-[a-z0-9-]+$/)
    .nullable()
    .optional(),
  lang: z.enum(LANGS).optional(),
  notifyEmail: z.boolean().optional(),
  // R1: default browsing area (coarse). Stored in user_prefs (0008), not
  // in the better-auth user table.
  defaultArea: z.string().trim().min(1).max(40).nullable().optional(),
})

export const me = new Hono<AppEnv>()

me.get('/', requireUser, async (c) => {
  const user = c.get('user')
  // user_prefs comes from 0008; on a pre-0008 database (or a transient
  // D1 error) report empty prefs instead of failing the profile read.
  let defaultArea: string | null = null
  let termsAcceptedAt: number | null = null
  try {
    const prefs = await c.env.DB
      .prepare('SELECT default_area, terms_accepted_at FROM user_prefs WHERE user_id = ?')
      .bind(user.id)
      .first<{ default_area: string | null; terms_accepted_at: number | null }>()
    defaultArea = prefs?.default_area ?? null
    termsAcceptedAt = prefs?.terms_accepted_at ?? null
  } catch {
    /* pre-0008 (or pre-0011) schema */
  }
  // R3: backstop for accounts that predate the school era (or whose
  // create-hook membership write failed): re-check the email domain here.
  // Idempotent, and failures must not break the profile read.
  let schools: { id: string; name: string; source: string; verifiedAt: number }[] = []
  try {
    await ensureSchoolMembership(c.env.DB, user.id, user.email)
    schools = await listUserSchools(c.env.DB, user.id)
  } catch {
    /* pre-0012 schema or transient D1 error */
  }
  return c.json({
    user: c.get('user'),
    isAdmin: isAdminEmail(c.env, user.email),
    prefs: { defaultArea, termsAcceptedAt, termsAccepted: termsAcceptedAt != null },
    schools,
  })
})

/**
 * P0-4: record consent to the (Beta) terms — the 居間媒合 positioning,
 * prohibited items, self-payment and the adult (or guardian-consent)
 * declaration. Required at registration/first login; existing accounts
 * are asked at their next login (terms_accepted_at stays NULL until
 * then). The timestamp is the audit record; there is no withdrawal in
 * Beta (re-accepting never overwrites the first consent timestamp; an
 * updated terms text will get its own terms_version gate in R3).
 */
me.post('/accept-terms', requireUser, async (c) => {
  const user = c.get('user')
  const now = Date.now()
  const row = await c.env.DB
    .prepare(
      `INSERT INTO user_prefs (user_id, default_area, terms_accepted_at, updated_at)
       VALUES (?, NULL, ?, ?)
       ON CONFLICT (user_id) DO UPDATE SET terms_accepted_at = COALESCE(terms_accepted_at, excluded.terms_accepted_at),
                                           updated_at = excluded.updated_at
       RETURNING terms_accepted_at`,
    )
    .bind(user.id, now, now)
    .first<{ terms_accepted_at: number }>()
  return c.json({ ok: true, termsAcceptedAt: row?.terms_accepted_at ?? now })
})

me.patch('/', requireUser, async (c) => {
  const parsed = profilePatch.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return c.json({ error: 'invalid_body' }, 400)

  const user = c.get('user')
  const name = parsed.data.name ?? user.name
  const labId = parsed.data.labId === undefined ? user.labId : parsed.data.labId
  const lang = parsed.data.lang ?? user.lang
  const notifyEmail = parsed.data.notifyEmail ?? user.notifyEmail

  // better-auth stores timestamps as numeric epoch ms in SQLite — match it.
  await c.env.DB.prepare(
    'UPDATE user SET name = ?, labId = ?, lang = ?, notifyEmail = ?, updatedAt = ? WHERE id = ?',
  )
    .bind(name, labId, lang, notifyEmail ? 1 : 0, Date.now(), user.id)
    .run()

  if (parsed.data.defaultArea !== undefined) {
    await c.env.DB.prepare(
      `INSERT INTO user_prefs (user_id, default_area, updated_at) VALUES (?, ?, ?)
       ON CONFLICT (user_id) DO UPDATE SET default_area = excluded.default_area, updated_at = excluded.updated_at`,
    )
      .bind(user.id, parsed.data.defaultArea, Date.now())
      .run()
  }

  return c.json({
    user: { ...user, name, labId, lang, notifyEmail },
  })
})

// R3 student verification (inbound email): mint a one-time code the user
// emails FROM their school mailbox TO verify@shareby.cc; the Email Worker
// matches code+sender and flips school_members automatically. Avoids relying
// on outbound magic-link delivery to school domains.
const verifySchoolSchema = z.object({
  email: z.string().trim().toLowerCase().email(),
})

me.post('/verify-school', requireUser, async (c) => {
  const user = c.get('user')
  const parsed = verifySchoolSchema.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return c.json({ error: 'invalid_body' }, 400)
  const email = parsed.data.email
  const school = await resolveSchoolForEmail(c.env.DB, email)
  if (!school) return c.json({ error: 'school_not_found' }, 400)

  // Already a member for this school?
  const member = await c.env.DB
    .prepare('SELECT 1 AS ok FROM school_members WHERE user_id = ? AND school_id = ?')
    .bind(user.id, school.id)
    .first<{ ok: number }>()
  if (member) return c.json({ status: 'verified', school: school.name })

  // Supersede any pending verification for this user+school, mint a new code.
  await c.env.DB
    .prepare(
      "UPDATE student_verifications SET status = 'expired' WHERE user_id = ? AND school_id = ? AND status = 'pending'",
    )
    .bind(user.id, school.id)
    .run()
  const code = crypto.randomUUID().replace(/-/g, '').slice(0, 10).toUpperCase()
  const now = Date.now()
  const expiresAt = now + 24 * 3600_000
  await c.env.DB
    .prepare(
      `INSERT INTO student_verifications (id, user_id, school_id, email, code, status, expires_at, created_at)
       VALUES (?, ?, ?, ?, ?, 'pending', ?, ?)`,
    )
    .bind(crypto.randomUUID(), user.id, school.id, email, code, expiresAt, now)
    .run()
  return c.json({ status: 'pending', code, address: 'verify@shareby.cc', expiresAt })
})

me.get('/verify-school', requireUser, async (c) => {
  const user = c.get('user')
  const pending = await c.env.DB
    .prepare(
      `SELECT code, expires_at FROM student_verifications
        WHERE user_id = ? AND status = 'pending' AND expires_at > ?
        ORDER BY created_at DESC LIMIT 1`,
    )
    .bind(user.id, Date.now())
    .first<{ code: string; expires_at: number }>()
  if (pending) {
    return c.json({ status: 'pending', code: pending.code, expiresAt: pending.expires_at })
  }
  const schools = await listUserSchools(c.env.DB, user.id)
  if (schools.length > 0) return c.json({ status: 'verified', school: schools[0].name })
  return c.json({ status: 'none' })
})
