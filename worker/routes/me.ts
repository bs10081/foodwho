import { Hono } from 'hono'
import { z } from 'zod'
import type { AppEnv } from '../app.ts'
import { isAdminEmail, requireUser } from '../auth/session.ts'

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
  try {
    const prefs = await c.env.DB
      .prepare('SELECT default_area FROM user_prefs WHERE user_id = ?')
      .bind(user.id)
      .first<{ default_area: string | null }>()
    defaultArea = prefs?.default_area ?? null
  } catch {
    /* pre-0008 schema */
  }
  return c.json({
    user: c.get('user'),
    isAdmin: isAdminEmail(c.env, user.email),
    prefs: { defaultArea },
  })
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
