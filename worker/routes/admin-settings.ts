import { Hono } from 'hono'
import { z } from 'zod'
import type { AppEnv } from '../app.ts'
import { requireAdmin, requireUser } from '../auth/session.ts'
import { loadSmtpConfig, maskSmtpConfig, saveSmtpConfig } from '../email/config.ts'
import { sendMail } from '../email/send.ts'

const smtpPut = z.object({
  host: z.string().trim().min(1).max(255),
  port: z.coerce.number().int().min(1).max(65535).default(465),
  secure: z.boolean().default(true),
  username: z.string().trim().max(255).default(''),
  from: z.string().trim().min(3).max(255),
  password: z.string().min(1).max(255).optional(),
})

export const adminSettings = new Hono<AppEnv>()

adminSettings.use('*', requireUser, requireAdmin)

adminSettings.get('/smtp', async (c) => {
  const cfg = await loadSmtpConfig(c.env)
  return c.json({ smtp: cfg ? maskSmtpConfig(cfg) : { configured: false } })
})

adminSettings.put('/smtp', async (c) => {
  const parsed = smtpPut.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return c.json({ error: 'invalid_body', issues: parsed.error.issues }, 400)
  try {
    await saveSmtpConfig(c.env, parsed.data)
  } catch (err) {
    return c.json({ error: String(err) }, 500)
  }
  return c.json({ ok: true })
})

adminSettings.post('/smtp/test', async (c) => {
  const user = c.get('user')
  try {
    await sendMail(c.env, {
      to: user.email,
      subject: 'Foodwho SMTP test',
      text: 'SMTP 設定成功 / SMTP configured successfully.',
    })
    return c.json({ ok: true, sentTo: user.email })
  } catch (err) {
    return c.json({ ok: false, error: String(err) }, 502)
  }
})
