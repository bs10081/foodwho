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
 * Admin gate — FAIL CLOSED.
 *
 * ADMIN_EMAILS 是逗號分隔的帳號 email 清單（大小寫不敏感、忽略空格），
 * 以 wrangler 變數/secret 設定，例如：
 *   wrangler secret put ADMIN_EMAILS   # 值：alice@example.edu,bob@example.edu
 * （也可放 wrangler.jsonc 的 [vars]；本機放 .dev.vars。）
 * 空白名單／未設定＝沒有任何管理員：所有 admin 路由一律 403（fail closed）。
 * 2026-10-26 決議 C：正式環境在設定名單前管理功能不可用，這是預期行為。
 */
export const requireAdmin: MiddlewareHandler<AppEnv> = async (c, next) => {
  const user = c.get('user')
  if (!user) return c.json({ error: 'unauthorized' }, 401)
  const allow = (c.env.ADMIN_EMAILS ?? '')
    .split(',')
    .map((s: string) => s.trim().toLowerCase())
    .filter(Boolean)
  if (allow.length === 0) {
    // No admin allowlist configured -> nobody is an admin.
    return c.json({ error: 'forbidden' }, 403)
  }
  if (!allow.includes(user.email.toLowerCase())) {
    return c.json({ error: 'forbidden' }, 403)
  }
  await next()
}
