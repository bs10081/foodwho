import type { MiddlewareHandler } from 'hono'
import type { AppEnv } from '../app.ts'
import { sha256Hex } from '../auth/magic-rate-limit.ts'

/**
 * Production-grade structured observability & log capture layer for Foodwho.
 *
 * Dual-sink:
 * 1. Structured JSON to Cloudflare Workers Observability stdout/stderr
 * 2. Rolling D1 persistence (`app_logs`) via `waitUntil` (zero latency added to responses)
 *
 * Privacy-by-design:
 * - Redacts sensitive keys (token/secret/password/cookie/authorization/initData/otp/hash)
 * - Strips sensitive query params from logged paths
 * - Stores only a 16-char SHA-256 prefix of client IP (no raw PII IPs)
 * - Never throws out to callers so logging can never break business requests
 */

export type LogLevel = 'debug' | 'info' | 'warn' | 'error'
export type LogCategory =
  | 'http'
  | 'telegram'
  | 'auth'
  | 'order'
  | 'queue'
  | 'email'
  | 'client'
  | 'system'
export type TrafficSource = 'web' | 'telegram_miniapp' | 'telegram_bot' | 'queue' | 'api'

export type LogEntryInput = {
  requestId?: string
  level: LogLevel
  category: LogCategory
  method?: string | null
  path?: string | null
  status?: number | null
  durationMs?: number | null
  source?: TrafficSource
  userId?: string | null
  ipHash?: string | null
  cfRay?: string | null
  userAgent?: string | null
  message?: string | null
  meta?: Record<string, unknown> | null
}

const SENSITIVE_KEY_RE =
  /token|secret|password|passwd|authorization|cookie|initdata|otp|api[_-]?key|credential|signature|private/i
const SENSITIVE_QUERY_KEYS = new Set([
  'token',
  'code',
  'otp',
  'hash',
  'initdata',
  'tgwebappdata',
  'secret',
  'key',
])

const RETENTION_MS = 14 * 86_400_000
const SLOW_REQUEST_MS = 1_500

export function sanitizePath(rawUrl: string): string {
  try {
    const u = new URL(rawUrl)
    const kept: string[] = []
    for (const [k, v] of u.searchParams.entries()) {
      if (SENSITIVE_QUERY_KEYS.has(k.toLowerCase())) {
        kept.push(`${k}=[redacted]`)
      } else {
        kept.push(`${k}=${v.slice(0, 60)}`)
      }
    }
    const qs = kept.length > 0 ? `?${kept.join('&')}` : ''
    return `${u.pathname}${qs}`.slice(0, 240)
  } catch {
    return rawUrl.slice(0, 240)
  }
}

export function sanitizeValue(value: unknown, depth = 0): unknown {
  if (value == null) return value
  if (depth > 3) return '[depth_limit]'
  if (typeof value === 'string') return value.slice(0, 400)
  if (typeof value === 'number' || typeof value === 'boolean') return value
  if (Array.isArray(value)) return value.slice(0, 12).map((v) => sanitizeValue(v, depth + 1))
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {}
    let count = 0
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (count++ >= 24) break
      if (SENSITIVE_KEY_RE.test(k)) {
        out[k] = '[redacted]'
      } else {
        out[k] = sanitizeValue(v, depth + 1)
      }
    }
    return out
  }
  return String(value).slice(0, 200)
}

export function sanitizeMeta(meta: Record<string, unknown> | null | undefined): string | null {
  if (!meta) return null
  try {
    const cleaned = sanitizeValue(meta, 0)
    const str = JSON.stringify(cleaned)
    return str.length > 2000 ? `${str.slice(0, 1990)}…"}` : str
  } catch {
    return null
  }
}

export function detectTrafficSource(req: Request, pathname: string): TrafficSource {
  if (pathname.startsWith('/api/telegram/webhook')) return 'telegram_bot'
  const clientHint = req.headers.get('x-foodwho-client')?.toLowerCase()
  if (clientHint === 'tg-miniapp') return 'telegram_miniapp'
  const ua = req.headers.get('user-agent')?.toLowerCase() ?? ''
  if (ua.includes('telegram')) return 'telegram_miniapp'
  if (pathname.startsWith('/api/')) return 'web'
  return 'web'
}

export function mintRequestId(req?: Request): string {
  const incoming = req?.headers.get('x-request-id')?.trim()
  if (incoming && /^[A-Za-z0-9_.:-]{6,64}$/.test(incoming)) return incoming
  const ray = req?.headers.get('cf-ray')?.split('-')[0]
  const rand = crypto.randomUUID().replace(/-/g, '').slice(0, 10)
  return ray ? `${ray}-${rand}` : `req-${rand}`
}

async function hashIpShort(ip: string | null): Promise<string | null> {
  if (!ip) return null
  try {
    const hex = await sha256Hex(`log-ip:${ip}`)
    return hex.slice(0, 16)
  } catch {
    return null
  }
}

/**
 * Emit structured JSON to Cloudflare Workers Observability AND persist to D1 `app_logs`.
 * Always best-effort; never throws.
 */
export async function recordLog(env: Env, entry: LogEntryInput): Promise<void> {
  const now = Date.now()
  const requestId = entry.requestId ?? `evt-${crypto.randomUUID().slice(0, 10)}`
  const metaJson = sanitizeMeta(entry.meta)
  const msg = entry.message ? String(entry.message).slice(0, 320) : null

  // 1) Structured JSON stdout/stderr for Cloudflare Workers Observability / wrangler tail
  const structured: Record<string, unknown> = {
    _tag: 'fw-log',
    ts: new Date(now).toISOString(),
    reqId: requestId,
    level: entry.level,
    cat: entry.category,
    src: entry.source ?? 'web',
  }
  if (entry.method) structured.method = entry.method
  if (entry.path) structured.path = entry.path
  if (entry.status != null) structured.status = entry.status
  if (entry.durationMs != null) structured.ms = entry.durationMs
  if (entry.userId) structured.uid = entry.userId
  if (entry.cfRay) structured.cfRay = entry.cfRay
  if (msg) structured.msg = msg
  if (metaJson) {
    try {
      structured.meta = JSON.parse(metaJson)
    } catch {
      structured.meta = metaJson
    }
  }
  if (entry.level === 'error') console.error(structured)
  else if (entry.level === 'warn') console.warn(structured)
  else console.log(structured)

  // 2) Persist to D1 `app_logs` (skip quietly on pre-0027 schemas or transient D1 errors)
  try {
    await env.DB.prepare(
      `INSERT INTO app_logs
         (id, request_id, level, category, method, path, status, duration_ms, source, user_id, ip_hash, cf_ray, user_agent, message, meta, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
      .bind(
        crypto.randomUUID(),
        requestId,
        entry.level,
        entry.category,
        entry.method ?? null,
        entry.path ?? null,
        entry.status ?? null,
        entry.durationMs ?? null,
        entry.source ?? 'web',
        entry.userId ?? null,
        entry.ipHash ?? null,
        entry.cfRay ?? null,
        entry.userAgent ? entry.userAgent.slice(0, 160) : null,
        msg,
        metaJson,
        now,
      )
      .run()

    // Probabilistic bounded retention cleanup (~2% of writes) keeps D1 fast & bounded
    if (Math.random() < 0.02) {
      await env.DB.prepare('DELETE FROM app_logs WHERE created_at < ?')
        .bind(now - RETENTION_MS)
        .run()
    }
  } catch {
    /* never break requests on logging storage errors */
  }
}

export function logEventAsync(
  env: Env,
  ctx: { waitUntil(p: Promise<unknown>): void } | undefined,
  entry: LogEntryInput,
): void {
  const p = recordLog(env, entry)
  if (ctx?.waitUntil) {
    ctx.waitUntil(p)
  } else {
    void p
  }
}

function shouldSkipHttpLog(method: string, pathname: string, status: number, durationMs: number): boolean {
  // Always persist errors, client errors, and slow requests
  if (status >= 400 || durationMs >= SLOW_REQUEST_MS) return false
  // Avoid self-amplifying admin log viewer polling & noisy health probes
  if (pathname.startsWith('/api/admin/logs')) return true
  if (pathname === '/api/health') return true
  if (pathname === '/api/client-logs') return true
  // Protect D1 free-tier daily row-write budget (each app_logs insert = 5 row writes
  // with 4 indexes): skip routine 2xx GET polling/read endpoints from D1 persistence.
  if (method === 'GET') {
    if (
      pathname === '/api/notifications' ||
      pathname === '/api/posts/feed' ||
      pathname === '/api/orders/mine' ||
      pathname === '/api/chat/inbox' ||
      pathname === '/api/me' ||
      pathname === '/api/schools' ||
      pathname === '/api/labs' ||
      pathname === '/api/stores/search' ||
      pathname.startsWith('/api/realtime') ||
      pathname.startsWith('/api/media/') ||
      pathname.startsWith('/api/og/') ||
      pathname.startsWith('/api/chat/orders/')
    ) {
      return true
    }
  }
  return false
}

function categoryForPath(pathname: string): LogCategory {
  if (pathname.startsWith('/api/telegram')) return 'telegram'
  if (pathname.startsWith('/api/auth')) return 'auth'
  if (pathname.startsWith('/api/orders')) return 'order'
  return 'http'
}

/**
 * Global Hono tracing middleware:
 * - Assigns correlation `x-request-id` on every request & response
 * - Captures traffic source (web / telegram_miniapp / telegram_bot), status, latency, cf-ray
 * - Persists asynchronously via waitUntil with 0ms impact on response latency
 */
export const requestLoggerMiddleware: MiddlewareHandler<AppEnv> = async (c, next) => {
  const reqId = mintRequestId(c.req.raw)
  c.set('requestId', reqId)
  c.header('x-request-id', reqId)
  const start = Date.now()
  const url = new URL(c.req.raw.url)
  const pathname = url.pathname

  try {
    await next()
  } finally {
    const durationMs = Date.now() - start
    const status = c.res.status
    try {
      if (!c.res.headers.has('x-request-id')) {
        c.res.headers.set('x-request-id', reqId)
      }
    } catch {
      /* response may be immutable (e.g. WebSocket upgrade) */
    }

    if (!shouldSkipHttpLog(c.req.method, pathname, status, durationMs)) {
      const level: LogLevel =
        status >= 500 ? 'error' : status >= 400 || durationMs >= SLOW_REQUEST_MS ? 'warn' : 'info'
      const user = c.get('user')
      const source = detectTrafficSource(c.req.raw, pathname)
      const cfRay = c.req.raw.headers.get('cf-ray')
      const country = c.req.raw.headers.get('cf-ipcountry')
      const ua = c.req.raw.headers.get('user-agent')
      const rawIp = c.req.raw.headers.get('cf-connecting-ip')

      const p = (async () => {
        const ipHash = await hashIpShort(rawIp)
        await recordLog(c.env, {
          requestId: reqId,
          level,
          category: categoryForPath(pathname),
          method: c.req.method,
          path: sanitizePath(c.req.raw.url),
          status,
          durationMs,
          source,
          userId: user?.id ?? null,
          ipHash,
          cfRay,
          userAgent: ua,
          message:
            status >= 500
              ? 'server_error'
              : status >= 400
                ? 'client_error'
                : durationMs >= SLOW_REQUEST_MS
                  ? 'slow_request'
                  : 'ok',
          meta: country ? { country } : null,
        })
      })()

      let scheduled = false
      try {
        c.executionCtx.waitUntil(p)
        scheduled = true
      } catch {
        scheduled = false
      }
      if (!scheduled) {
        await p
      }
    }
  }
}
