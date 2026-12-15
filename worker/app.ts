import { Hono } from 'hono'
import { getSessionUser, type AppUser } from './auth/session.ts'
import { getAuth } from './auth/auth.ts'
import { handleVerifyLoginCode } from './auth/login-code.ts'
import { magicLinkRateLimited } from './auth/magic-rate-limit.ts'
import { loadSmtpConfig } from './email/config.ts'
import { health } from './routes/health.ts'
import { me } from './routes/me.ts'
import { labs } from './routes/labs.ts'
import { schools } from './routes/schools.ts'
import { adminSettings } from './routes/admin-settings.ts'
import { bootstrap } from './routes/bootstrap.ts'
import { ai } from './routes/ai.ts'
import { notifications } from './routes/notifications.ts'
import { posts } from './routes/posts.ts'
import { stores } from './routes/stores.ts'
import { orders } from './routes/orders.ts'
import { pickupPoints } from './routes/pickup-points.ts'
import { guardrails } from './routes/guardrails.ts'
import { privateRequests } from './routes/private-requests.ts'
import { reviews } from './routes/reviews.ts'
import { chat } from './routes/chat.ts'
import { adminStats } from './routes/admin-stats.ts'
import { adminModeration } from './routes/admin-moderation.ts'
import { push } from './routes/push.ts'
import { media } from './routes/media.ts'
import { feedback } from './routes/feedback.ts'
import { ogRoutes, sharePageRoutes } from './routes/share.ts'
import { telegramRoutes } from './routes/telegram-auth.ts'
import { telegramWebhook } from './routes/telegram-webhook.ts'
import { mcpOauth, mcpTokensApi } from './mcp/oauth.ts'
import { mcpServer } from './mcp/server.ts'
import { tokenbarRoutes } from './routes/tokenbar.ts'
import { adminLogs, clientLogs } from './routes/admin-logs.ts'
import {
  detectTrafficSource,
  logEventAsync,
  requestLoggerMiddleware,
  sanitizePath,
} from './observability/logger.ts'

export type AppEnv = {
  Bindings: Env
  Variables: { user: AppUser; requestId?: string }
}

export const app = new Hono<AppEnv>()

app.use('*', requestLoggerMiddleware)

// better-auth handler: sign-in/magic-link endpoints, sessions, cookies
// Decision C (2026-10-26, L1): with SMTP unset, the magic-link sign-in must
// fail synchronously (503, EMAIL_NOT_CONFIGURED). Guarding BEFORE better-auth
// means no verification row is created and NOTIFY_QUEUE.send is never called.
// Only this endpoint is guarded; sessions/sign-out/verify keep working.
const MAGIC_LINK_SIGN_IN = '/api/auth/sign-in/magic-link'

app.post('/api/auth/verify-login-code', async (c) => {
  return handleVerifyLoginCode(c.env, c.req.raw)
})

app.all('/api/auth/*', async (c) => {
  const isMagicSignIn =
    c.req.method === 'POST' &&
    new URL(c.req.url).pathname === MAGIC_LINK_SIGN_IN
  if (isMagicSignIn && !(await loadSmtpConfig(c.env))) {
    return c.json(
      {
        code: 'EMAIL_NOT_CONFIGURED',
        message: '發信未啟用（SMTP 未設定），請聯絡管理員開啟後再試。',
      },
      503,
    )
  }
  if (isMagicSignIn) {
    // R1 quota guard (open signup makes magic-link emails the abuse
    // surface): per-IP / per-email hourly plus a global daily cap that
    // stays under the Resend Free daily limit. Body is re-streamed for
    // better-auth unchanged.
    let email = ''
    let bodyText = ''
    try {
      bodyText = await c.req.text()
      const parsed = JSON.parse(bodyText) as { email?: unknown }
      if (typeof parsed?.email === 'string') email = parsed.email
    } catch {
      /* better-auth will produce its own validation error */
    }
    if (email) {
      const ip = c.req.raw.headers.get('cf-connecting-ip') ?? 'unknown'
      const rl = await magicLinkRateLimited(c.env.DB, ip, email)
      if (rl.limited) {
        return c.json(
          {
            code: 'EMAIL_RATE_LIMITED',
            message: '登入信寄太多次了，請稍後再試或直接檢查信箱（含垃圾信）。',
          },
          429,
        )
      }
    }
    return getAuth(c.env).handler(
      // Body was already read for the email check. Rebuild the request
      // with that exact string body (no stream re-read: Hono locks the
      // raw body, and clone() after c.req.text() throws). The cast keeps
      // `duplex` (WHATWG RequestInit) out of the Workers type error.
      new Request(c.req.raw.url, {
        method: c.req.raw.method,
        headers: c.req.raw.headers,
        body: bodyText,
        duplex: 'half',
      } as RequestInit),
    )
  }
  return getAuth(c.env).handler(c.req.raw)
})

app.route('/api/health', health)
app.route('/api/_bootstrap', bootstrap)
app.route('/api/me', me)
app.route('/api/labs', labs)
app.route('/api/schools', schools)
app.route('/api/admin/settings', adminSettings)
app.route('/api/ai', ai)
app.route('/api/notifications', notifications)
app.route('/api/posts', posts)
app.route('/api/stores', stores)
app.route('/api/orders', orders)
app.route('/api/pickup-points', pickupPoints)
app.route('/api/guardrails', guardrails)
app.route('/api/private-requests', privateRequests)
app.route('/api/reviews', reviews)
app.route('/api/chat', chat)
app.route('/api/admin/stats', adminStats)
app.route('/api/admin/mod', adminModeration)
app.route('/api/admin/logs', adminLogs)
app.route('/api/client-logs', clientLogs)
app.route('/api/push', push)
app.route('/api/media', media)
app.route('/api/feedback', feedback)
app.route('/api/telegram/webhook', telegramWebhook)
app.route('/api/telegram', telegramRoutes)
app.route('/api/mcp/tokens', mcpTokensApi)
app.route('/api/tokenbar', tokenbarRoutes)
app.route('/api/og', ogRoutes)
app.route('/p', sharePageRoutes)
// Remote MCP Server (Streamable HTTP) + OAuth 2.1 / PKCE / DCR + dynamic /llms.txt
app.route('/', mcpOauth)
app.route('/', mcpServer)

// R3 Phase 3 + v0.7 presence: WebSocket endpoint for realtime signals & deduplicated
// online user count. Non-upgrade requests get 426.
app.get('/api/realtime/presence', async (c) => {
  try {
    const stub = c.env.REALTIME.get(c.env.REALTIME.idFromName('hub'))
    const stats = await stub.getPresenceCount()
    return c.json({ online: stats.online })
  } catch {
    return c.json({ online: 0 })
  }
})

app.all('/api/realtime', async (c) => {
  if (c.req.header('Upgrade')?.toLowerCase() === 'websocket') {
    const sess = await getSessionUser(c.env, c.req.raw.headers).catch(() => null)
    const rawCid = (c.req.query('cid') ?? '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 48)
    const presenceKey = sess?.user?.id
      ? `u:${sess.user.id}`
      : rawCid
        ? `g:${rawCid}`
        : `s:${crypto.randomUUID()}`
    const headers = new Headers(c.req.raw.headers)
    headers.set('x-fw-presence', presenceKey)
    const forwarded = new Request(c.req.raw.url, {
      method: c.req.raw.method,
      headers,
    })
    const stub = c.env.REALTIME.get(c.env.REALTIME.idFromName('hub'))
    return stub.fetch(forwarded)
  }
  return c.json({ error: 'websocket_required' }, 426)
})

app.notFound((c) => c.json({ error: 'not_found' }, 404))

app.onError((err, c) => {
  console.error(err)
  let ctx: { waitUntil(p: Promise<unknown>): void } | undefined
  try {
    ctx = c.executionCtx
  } catch {
    ctx = undefined
  }
  const pathname = (() => {
    try {
      return new URL(c.req.raw.url).pathname
    } catch {
      return '/'
    }
  })()
  logEventAsync(c.env, ctx, {
    requestId: c.get('requestId'),
    level: 'error',
    category: 'system',
    source: detectTrafficSource(c.req.raw, pathname),
    method: c.req.method,
    path: sanitizePath(c.req.raw.url),
    status: 500,
    cfRay: c.req.raw.headers.get('cf-ray'),
    userId: c.get('user')?.id ?? null,
    message: err instanceof Error ? `${err.name}: ${err.message}` : String(err),
    meta: err instanceof Error && err.stack ? { stack: err.stack.split('\n').slice(0, 5).join('\n') } : null,
  })
  return c.json({ error: 'internal_error', requestId: c.get('requestId') }, 500)
})
