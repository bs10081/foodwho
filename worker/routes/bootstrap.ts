import { Hono } from 'hono'
import type { Context } from 'hono'
import type { AppEnv } from '../app.ts'

function bootstrapKeyOk(c: Context<AppEnv>): boolean {
  const provided = c.req.header('x-bootstrap-key') ?? c.req.query('key')
  return Boolean(c.env.BOOTSTRAP_SECRET) && provided === c.env.BOOTSTRAP_SECRET
}

export const bootstrap = new Hono<AppEnv>()

/** One-shot: create better-auth's tables (user/session/account/verification). */
bootstrap.post('/auth-migrate', async (c) => {
  if (!bootstrapKeyOk(c)) return c.json({ error: 'forbidden' }, 403)
  const { getMigrations } = await import('better-auth/db/migration')
  const { toBeCreated, runMigrations } = await getMigrations(
    (await import('../auth/auth.ts')).getAuth(c.env).options,
  )
  await runMigrations()
  return c.json({
    ok: true,
    created: toBeCreated.map((t) => t.table),
  })
})

/**
 * First-login bootstrap: mint a magic link without SMTP and return its URL.
 * Use once, then configure SMTP in /settings.
 */
bootstrap.get('/magic-link', async (c) => {
  if (!bootstrapKeyOk(c)) return c.json({ error: 'forbidden' }, 403)
  const email = c.req.query('email')
  if (!email || !email.includes('@')) return c.json({ error: 'invalid_email' }, 400)

  const { getAuth } = await import('../auth/auth.ts')
  await getAuth(c.env).api.signInMagicLink({
    body: { email, callbackURL: '/', newUserCallbackURL: '/welcome' },
    headers: c.req.raw.headers,
  })

  const row = await c.env.DB.prepare(
    `SELECT identifier FROM verification WHERE identifier LIKE 'magic-link:%' ORDER BY createdAt DESC LIMIT 1`,
  ).first<{ identifier: string }>()
  const token = row?.identifier.slice('magic-link:'.length)
  if (!token) return c.json({ error: 'token_not_found' }, 500)

  // Include the callback params: the verify endpoint only 302-redirects into
  // the SPA when they are present (otherwise it returns the session JSON).
  return c.json({
    url:
      `${c.env.APP_URL}/api/auth/magic-link/verify?token=${token}` +
      '&callbackURL=%2F&newUserCallbackURL=%2Fwelcome',
  })
})
