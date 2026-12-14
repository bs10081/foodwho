import { Hono } from 'hono'
import { z } from 'zod'
import type { AppEnv } from '../app.ts'
import { sha256Hex } from '../auth/magic-rate-limit.ts'
import { isAdminEmail, requireUser } from '../auth/session.ts'
import { ensureSchoolMembership, listUserSchools, resolveSchoolForEmail } from '../auth/school.ts'
import {
  contactPaymentSchema,
  loadUserContactPayment,
  saveUserContactPayment,
} from '../crypto/contact-payment.ts'
import {
  EmailNotConfiguredError,
  EmailPermanentError,
  sendStudentVerifyEmail,
} from '../email/send.ts'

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
  // R4: opt-in X-style automatic translation for foreign-language posts & chats.
  autoTranslate: z.boolean().optional(),
  // v0.13: optional short bio
  bio: z.string().trim().max(160).nullable().optional(),
})

export const me = new Hono<AppEnv>()

me.get('/', requireUser, async (c) => {
  const user = c.get('user')

  const loadPrefs = async () => {
    let defaultArea: string | null = null
    let termsAcceptedAt: number | null = null
    let autoTranslate = false
    let onboardingSeenAt: number | null = null
    let avatarR2Key: string | null = null
    let bio: string | null = null
    try {
      const prefs = await c.env.DB.prepare(
        'SELECT default_area, terms_accepted_at, auto_translate, onboarding_seen_at, avatar_r2_key, bio FROM user_prefs WHERE user_id = ?',
      )
        .bind(user.id)
        .first<{
          default_area: string | null
          terms_accepted_at: number | null
          auto_translate: number | null
          onboarding_seen_at: number | null
          avatar_r2_key: string | null
          bio: string | null
        }>()
      defaultArea = prefs?.default_area ?? null
      termsAcceptedAt = prefs?.terms_accepted_at ?? null
      autoTranslate = Boolean(prefs?.auto_translate)
      onboardingSeenAt = prefs?.onboarding_seen_at ?? null
      avatarR2Key = prefs?.avatar_r2_key ?? null
      bio = prefs?.bio ?? null
    } catch {
      try {
        const prefs = await c.env.DB.prepare(
          'SELECT default_area, terms_accepted_at, auto_translate, onboarding_seen_at FROM user_prefs WHERE user_id = ?',
        )
          .bind(user.id)
          .first<{
            default_area: string | null
            terms_accepted_at: number | null
            auto_translate: number | null
            onboarding_seen_at: number | null
          }>()
        defaultArea = prefs?.default_area ?? null
        termsAcceptedAt = prefs?.terms_accepted_at ?? null
        autoTranslate = Boolean(prefs?.auto_translate)
        onboardingSeenAt = prefs?.onboarding_seen_at ?? null
      } catch {
        try {
          const prefs = await c.env.DB.prepare(
            'SELECT default_area, terms_accepted_at FROM user_prefs WHERE user_id = ?',
          )
            .bind(user.id)
            .first<{ default_area: string | null; terms_accepted_at: number | null }>()
          defaultArea = prefs?.default_area ?? null
          termsAcceptedAt = prefs?.terms_accepted_at ?? null
        } catch {
          /* pre-0008 fallback */
        }
      }
    }
    const avatarUrl = avatarR2Key ? `/api/media/${avatarR2Key}` : null
    return {
      defaultArea,
      termsAcceptedAt,
      termsAccepted: termsAcceptedAt != null,
      autoTranslate,
      onboardingSeenAt,
      avatarUrl,
      bio,
    }
  }

  const loadSchools = async () => {
    try {
      await ensureSchoolMembership(c.env.DB, user.id, user.email)
      return await listUserSchools(c.env.DB, user.id)
    } catch {
      return [] as { id: string; name: string; source: string; verifiedAt: number }[]
    }
  }

  const loadTelegram = async () => {
    try {
      const row = await c.env.DB.prepare(
        'SELECT username, notify_enabled, group_claim_mode FROM telegram_links WHERE user_id = ?',
      )
        .bind(user.id)
        .first<{ username: string | null; notify_enabled: number; group_claim_mode: 'quick' | 'confirm' }>()
      return {
        linked: Boolean(row),
        username: row?.username ?? null,
        notifyEnabled: row ? Boolean(row.notify_enabled) : true,
        groupClaimMode: (row?.group_claim_mode ?? 'confirm') as 'quick' | 'confirm',
      }
    } catch {
      return {
        linked: false,
        username: null,
        notifyEnabled: true,
        groupClaimMode: 'confirm' as const,
      }
    }
  }

  const [prefs, schools, telegram] = await Promise.all([loadPrefs(), loadSchools(), loadTelegram()])

  return c.json({
    user: { ...c.get('user'), avatarUrl: prefs.avatarUrl, bio: prefs.bio },
    isAdmin: isAdminEmail(c.env, user.email),
    prefs,
    schools,
    telegram,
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

/** R4: persist first-run interactive onboarding guide dismissal in user_prefs. */
me.post('/onboarding-seen', requireUser, async (c) => {
  const user = c.get('user')
  const now = Date.now()
  const row = await c.env.DB
    .prepare(
      `INSERT INTO user_prefs (user_id, onboarding_seen_at, updated_at)
       VALUES (?, ?, ?)
       ON CONFLICT (user_id) DO UPDATE SET
         onboarding_seen_at = COALESCE(onboarding_seen_at, excluded.onboarding_seen_at),
         updated_at = excluded.updated_at
       RETURNING onboarding_seen_at`,
    )
    .bind(user.id, now, now)
    .first<{ onboarding_seen_at: number }>()
  return c.json({ ok: true, onboardingSeenAt: row?.onboarding_seen_at ?? now })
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

  if (parsed.data.autoTranslate !== undefined) {
    const val = parsed.data.autoTranslate ? 1 : 0
    await c.env.DB.prepare(
      `INSERT INTO user_prefs (user_id, auto_translate, updated_at) VALUES (?, ?, ?)
       ON CONFLICT (user_id) DO UPDATE SET auto_translate = excluded.auto_translate, updated_at = excluded.updated_at`,
    )
      .bind(user.id, val, Date.now())
      .run()
  }

  if (parsed.data.bio !== undefined) {
    const bioVal = parsed.data.bio?.trim() || null
    await c.env.DB.prepare(
      `INSERT INTO user_prefs (user_id, bio, updated_at) VALUES (?, ?, ?)
       ON CONFLICT (user_id) DO UPDATE SET bio = excluded.bio, updated_at = excluded.updated_at`,
    )
      .bind(user.id, bioVal, Date.now())
      .run()
  }

  return c.json({
    user: { ...user, name, labId, lang, notifyEmail },
    ...(parsed.data.autoTranslate !== undefined ? { autoTranslate: parsed.data.autoTranslate } : {}),
  })
})

/** v0.7: Read current user's own encrypted payment & contact profile. */
me.get('/contact-payment', requireUser, async (c) => {
  const user = c.get('user')
  const data = await loadUserContactPayment(c.env, user.id)
  return c.json(data)
})

/** v0.7: Save current user's encrypted payment & contact profile (sharing defaults OFF). */
me.put('/contact-payment', requireUser, async (c) => {
  const user = c.get('user')
  const parsed = contactPaymentSchema.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return c.json({ error: 'invalid_body', issues: parsed.error.issues }, 400)
  const saved = await saveUserContactPayment(c.env, user.id, parsed.data)
  return c.json({ ok: true, ...saved })
})

// R3 student verification (dual-path):
// 1. Outbound primary path: send a 6-digit OTP + 1-click confirm link directly
//    to the user's school mailbox via Resend (never exposed in the HTTP response).
// 2. Inbound fallback path: mint a 10-char code the user can email FROM any
//    mailbox belonging to the same school TO `verifyInboundAddress(env)`
//    (routed via Cloudflare Email Routing to `handleInboundEmail`).
const VERIFY_HOUR_MS = 3_600_000
const VERIFY_REQUEST_LIMIT_USER = 6
const VERIFY_REQUEST_LIMIT_EMAIL = 5
const VERIFY_OTP_ATTEMPT_LIMIT = 10

function verifyInboundAddress(env: Env): string {
  return (env.VERIFY_EMAIL_ADDRESS || 'verify@shareby.cc').trim()
}

function mintSixDigitOtp(): string {
  const buf = new Uint32Array(1)
  crypto.getRandomValues(buf)
  return String(buf[0] % 1_000_000).padStart(6, '0')
}

function constantTimeEquals(a: string, b: string): boolean {
  if (a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return diff === 0
}

async function bumpVerifyBucket(db: D1Database, id: string): Promise<number> {
  try {
    const row = await db
      .prepare(
        `INSERT INTO rate_limit_bucket (id, count, updated_at) VALUES (?, 1, ?)
         ON CONFLICT (id) DO UPDATE SET count = count + 1, updated_at = excluded.updated_at
         RETURNING count`,
      )
      .bind(id, Date.now())
      .first<{ count: number }>()
    return row?.count ?? 1
  } catch {
    return 1
  }
}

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

  // Abuse guard: bound outbound sends per user & per target school mailbox.
  const hour = Math.floor(Date.now() / VERIFY_HOUR_MS)
  const userHits = await bumpVerifyBucket(c.env.DB, `verify-school:user:${hour}:${user.id}`)
  if (userHits > VERIFY_REQUEST_LIMIT_USER) {
    return c.json({ error: 'rate_limited' }, 429)
  }
  const emailHash = await sha256Hex(email)
  const emailHits = await bumpVerifyBucket(c.env.DB, `verify-school:email:${hour}:${emailHash}`)
  if (emailHits > VERIFY_REQUEST_LIMIT_EMAIL) {
    return c.json({ error: 'rate_limited' }, 429)
  }

  // Supersede any pending verification for this user+school, mint new secrets.
  await c.env.DB
    .prepare(
      "UPDATE student_verifications SET status = 'expired' WHERE user_id = ? AND school_id = ? AND status = 'pending'",
    )
    .bind(user.id, school.id)
    .run()

  const id = crypto.randomUUID()
  const code = crypto.randomUUID().replace(/-/g, '').slice(0, 10).toUpperCase()
  const outboundCode = mintSixDigitOtp()
  const outboundToken =
    crypto.randomUUID().replace(/-/g, '') + crypto.randomUUID().replace(/-/g, '').slice(0, 16)
  const now = Date.now()
  const expiresAt = now + 24 * 3600_000

  await c.env.DB
    .prepare(
      `INSERT INTO student_verifications
         (id, user_id, school_id, email, code, status, expires_at, created_at, outbound_code, outbound_token)
       VALUES (?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?)`,
    )
    .bind(id, user.id, school.id, email, code, expiresAt, now, outboundCode, outboundToken)
    .run()

  // Attempt immediate outbound delivery via Resend. Never fail the whole request
  // if SMTP is unconfigured or transiently unavailable — the inbound email
  // fallback remains ready immediately.
  let outboundSent = false
  let outboundError: string | null = null
  const appUrl = (c.env.APP_URL || new URL(c.req.url).origin).replace(/\/+$/, '')
  const confirmUrl = `${appUrl}/verify-school?token=${outboundToken}`
  try {
    await sendStudentVerifyEmail(c.env, {
      id,
      to: email,
      schoolName: school.name,
      otpCode: outboundCode,
      confirmUrl,
    })
    outboundSent = true
    await c.env.DB
      .prepare('UPDATE student_verifications SET outbound_sent_at = ? WHERE id = ?')
      .bind(Date.now(), id)
      .run()
  } catch (err) {
    if (err instanceof EmailNotConfiguredError) {
      outboundError = 'not_configured'
    } else if (err instanceof EmailPermanentError) {
      outboundError = err.reason.slice(0, 120)
    } else {
      outboundError = 'send_failed'
    }
    console.warn('[verify-school] outbound send failed, inbound fallback active', outboundError)
    await c.env.DB
      .prepare('UPDATE student_verifications SET outbound_error = ? WHERE id = ?')
      .bind(outboundError, id)
      .run()
  }

  return c.json({
    status: 'pending',
    email,
    school: school.name,
    code,
    address: verifyInboundAddress(c.env),
    expiresAt,
    outboundSent,
    hasOutbound: true,
  })
})

const confirmOtpSchema = z.object({
  otp: z.string().trim().min(4).max(16),
})

me.post('/verify-school/confirm', requireUser, async (c) => {
  const user = c.get('user')
  const parsed = confirmOtpSchema.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return c.json({ error: 'invalid_body' }, 400)

  const digits = parsed.data.otp.replace(/[\s-]+/g, '')
  if (!/^\d{6}$/.test(digits)) return c.json({ error: 'invalid_code' }, 400)

  const hour = Math.floor(Date.now() / VERIFY_HOUR_MS)
  const attempts = await bumpVerifyBucket(c.env.DB, `verify-school-otp:user:${hour}:${user.id}`)
  if (attempts > VERIFY_OTP_ATTEMPT_LIMIT) {
    return c.json({ error: 'too_many_attempts' }, 429)
  }

  const now = Date.now()
  const pending = await c.env.DB
    .prepare(
      `SELECT sv.id, sv.school_id, sv.outbound_code, s.name AS school_name
         FROM student_verifications sv
         JOIN schools s ON s.id = sv.school_id
        WHERE sv.user_id = ? AND sv.status = 'pending' AND sv.expires_at > ? AND sv.outbound_code IS NOT NULL
        ORDER BY sv.created_at DESC LIMIT 1`,
    )
    .bind(user.id, now)
    .first<{ id: string; school_id: string; outbound_code: string; school_name: string }>()

  if (!pending || !constantTimeEquals(digits, pending.outbound_code)) {
    return c.json({ error: 'invalid_code' }, 400)
  }

  await c.env.DB.batch([
    c.env.DB
      .prepare("UPDATE student_verifications SET status = 'verified' WHERE id = ? AND status = 'pending'")
      .bind(pending.id),
    c.env.DB
      .prepare(
        `INSERT INTO school_members (user_id, school_id, verified_at, source)
         SELECT ?, ?, ?, 'domain'
         WHERE EXISTS (SELECT 1 FROM student_verifications WHERE id = ? AND status = 'verified')
         ON CONFLICT (user_id, school_id) DO NOTHING`,
      )
      .bind(user.id, pending.school_id, now, pending.id),
  ])

  return c.json({ status: 'verified', school: pending.school_name })
})

me.delete('/verify-school', requireUser, async (c) => {
  const user = c.get('user')
  await c.env.DB
    .prepare("UPDATE student_verifications SET status = 'expired' WHERE user_id = ? AND status = 'pending'")
    .bind(user.id)
    .run()
  return c.json({ status: 'none', address: verifyInboundAddress(c.env) })
})

me.get('/verify-school', requireUser, async (c) => {
  const user = c.get('user')
  const address = verifyInboundAddress(c.env)
  const schools = await listUserSchools(c.env.DB, user.id)
  if (schools.length > 0) return c.json({ status: 'verified', school: schools[0].name })

  const pending = await c.env.DB
    .prepare(
      `SELECT sv.code, sv.email, sv.expires_at, sv.outbound_sent_at, sv.outbound_code, s.name AS school_name
         FROM student_verifications sv
         JOIN schools s ON s.id = sv.school_id
        WHERE sv.user_id = ? AND sv.status = 'pending' AND sv.expires_at > ?
        ORDER BY sv.created_at DESC LIMIT 1`,
    )
    .bind(user.id, Date.now())
    .first<{
      code: string
      email: string
      expires_at: number
      outbound_sent_at: number | null
      outbound_code: string | null
      school_name: string
    }>()
  if (pending) {
    return c.json({
      status: 'pending',
      email: pending.email,
      school: pending.school_name,
      code: pending.code,
      address,
      expiresAt: pending.expires_at,
      outboundSent: pending.outbound_sent_at != null,
      hasOutbound: pending.outbound_code != null,
    })
  }
  return c.json({ status: 'none', address })
})
