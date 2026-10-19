import type { MiddlewareHandler } from 'hono'
import { getAuth } from './auth.ts'
import type { AppEnv } from '../app.ts'

export type AppUser = {
  id: string
  email: string
  name: string
  labId: string | null
  lang: string
  notifyEmail: boolean
}

export function getSessionUser(env: Env, headers: Headers) {
  return getAuth(env).api.getSession({ headers })
}

export const requireUser: MiddlewareHandler<AppEnv> = async (c, next) => {
  const session = await getAuth(c.env).api.getSession({
    headers: c.req.raw.headers,
  })
  if (!session?.user) {
    return c.json({ error: 'unauthorized' }, 401)
  }
  c.set('user', session.user as unknown as AppUser)
  await next()
}

/**
 * Admin gate. When ADMIN_EMAILS is configured, only those emails pass.
 * While empty (pilot bootstrap), any signed-in user passes — flip it in
 * wrangler vars once the lab is onboarded.
 */
export const requireAdmin: MiddlewareHandler<AppEnv> = async (c, next) => {
  const user = c.get('user')
  if (!user) return c.json({ error: 'unauthorized' }, 401)
  const allow = (c.env.ADMIN_EMAILS ?? '')
    .split(',')
    .map((s: string) => s.trim().toLowerCase())
    .filter(Boolean)
  if (allow.length > 0 && !allow.includes(user.email.toLowerCase())) {
    return c.json({ error: 'forbidden' }, 403)
  }
  await next()
}
