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
})

export const me = new Hono<AppEnv>()

me.get('/', requireUser, (c) =>
  c.json({ user: c.get('user'), isAdmin: isAdminEmail(c.env, c.get('user').email) }),
)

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

  return c.json({
    user: { ...user, name, labId, lang, notifyEmail },
  })
})
