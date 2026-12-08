import { Hono } from 'hono'
import { z } from 'zod'
import type { AppEnv } from '../app.ts'
import { sha256Hex } from '../auth/magic-rate-limit.ts'
import { getSessionUser, requireAdmin, requireUser } from '../auth/session.ts'
import {
  detectTrafficSource,
  recordLog,
  type LogLevel,
} from '../observability/logger.ts'

/**
 * Admin-only traffic & debug log explorer (`/api/admin/logs/*`, FAIL CLOSED)
 * plus a rate-limited client telemetry receiver (`/api/client-logs`).
 */

export const adminLogs = new Hono<AppEnv>()
adminLogs.use('*', requireUser, requireAdmin)

type LogRow = {
  id: string
  request_id: string
  level: LogLevel
  category: string
  method: string | null
  path: string | null
  status: number | null
  duration_ms: number | null
  source: string
  user_id: string | null
  ip_hash: string | null
  cf_ray: string | null
  user_agent: string | null
  message: string | null
  meta: string | null
  created_at: number
}

function buildWhere(query: URLSearchParams): { sql: string; binds: (string | number)[] } {
  const conds: string[] = []
  const binds: (string | number)[] = []

  const level = query.get('level')?.trim()
  if (level && ['debug', 'info', 'warn', 'error'].includes(level)) {
    conds.push('level = ?')
    binds.push(level)
  }

  const category = query.get('category')?.trim()
  if (category && /^[a-z_]{2,24}$/.test(category)) {
    conds.push('category = ?')
    binds.push(category)
  }

  const source = query.get('source')?.trim()
  if (source && /^[a-z_]{2,24}$/.test(source)) {
    conds.push('source = ?')
    binds.push(source)
  }

  const statusMin = Number(query.get('statusMin') ?? '')
  if (Number.isInteger(statusMin) && statusMin >= 100 && statusMin <= 599) {
    conds.push('status >= ?')
    binds.push(statusMin)
  }

  const slowMs = Number(query.get('slowMs') ?? '')
  if (Number.isInteger(slowMs) && slowMs > 0) {
    conds.push('duration_ms >= ?')
    binds.push(slowMs)
  }

  const before = Number(query.get('before') ?? '')
  if (Number.isFinite(before) && before > 0) {
    conds.push('created_at < ?')
    binds.push(before)
  }

  const q = query.get('q')?.trim()
  if (q) {
    const like = `%${q.slice(0, 80)}%`
    conds.push('(path LIKE ? OR request_id LIKE ? OR message LIKE ? OR meta LIKE ? OR cf_ray LIKE ?)')
    binds.push(like, like, like, like, like)
  }

  return {
    sql: conds.length > 0 ? `WHERE ${conds.join(' AND ')}` : '',
    binds,
  }
}

adminLogs.get('/', async (c) => {
  const url = new URL(c.req.url)
  const limit = Math.min(200, Math.max(10, Number(url.searchParams.get('limit') ?? '80') || 80))
  const where = buildWhere(url.searchParams)
  const dayAgo = Date.now() - 86_400_000

  try {
    const [rowsRes, summaryRes, bySourceRes, byCatRes, latRes, topErrRes, topSlowRes] =
      await Promise.all([
        c.env.DB.prepare(
          `SELECT id, request_id, level, category, method, path, status, duration_ms,
                  source, user_id, ip_hash, cf_ray, user_agent, message, meta, created_at
             FROM app_logs
             ${where.sql}
            ORDER BY created_at DESC
            LIMIT ?`,
        )
          .bind(...where.binds, limit)
          .all<LogRow>(),
        c.env.DB.prepare(
          `SELECT COUNT(*) AS total,
                  SUM(CASE WHEN level = 'error' THEN 1 ELSE 0 END) AS errors,
                  SUM(CASE WHEN level = 'warn' THEN 1 ELSE 0 END) AS warns,
                  AVG(duration_ms) AS avg_ms
             FROM app_logs WHERE created_at >= ?`,
        )
          .bind(dayAgo)
          .first<{ total: number; errors: number | null; warns: number | null; avg_ms: number | null }>(),
        c.env.DB.prepare(
          `SELECT source, COUNT(*) AS n FROM app_logs WHERE created_at >= ? GROUP BY source`,
        )
          .bind(dayAgo)
          .all<{ source: string; n: number }>(),
        c.env.DB.prepare(
          `SELECT category, COUNT(*) AS n FROM app_logs WHERE created_at >= ? GROUP BY category`,
        )
          .bind(dayAgo)
          .all<{ category: string; n: number }>(),
        c.env.DB.prepare(
          `SELECT duration_ms FROM app_logs
            WHERE created_at >= ? AND duration_ms IS NOT NULL
            ORDER BY duration_ms ASC LIMIT 1000`,
        )
          .bind(dayAgo)
          .all<{ duration_ms: number }>(),
        c.env.DB.prepare(
          `SELECT path, COUNT(*) AS n FROM app_logs
            WHERE created_at >= ? AND level = 'error' AND path IS NOT NULL
            GROUP BY path ORDER BY n DESC LIMIT 5`,
        )
          .bind(dayAgo)
          .all<{ path: string; n: number }>(),
        c.env.DB.prepare(
          `SELECT path, MAX(duration_ms) AS max_ms, ROUND(AVG(duration_ms)) AS avg_ms, COUNT(*) AS n
             FROM app_logs
            WHERE created_at >= ? AND duration_ms IS NOT NULL AND path IS NOT NULL
            GROUP BY path ORDER BY avg_ms DESC LIMIT 5`,
        )
          .bind(dayAgo)
          .all<{ path: string; max_ms: number; avg_ms: number; n: number }>(),
      ])

    const durs = (latRes.results ?? []).map((r) => Number(r.duration_ms))
    const pct = (p: number) =>
      durs.length > 0 ? durs[Math.min(durs.length - 1, Math.floor(durs.length * p))] : null

    const bySource: Record<string, number> = {}
    for (const r of bySourceRes.results ?? []) bySource[r.source] = Number(r.n)
    const byCategory: Record<string, number> = {}
    for (const r of byCatRes.results ?? []) byCategory[r.category] = Number(r.n)

    return c.json({
      logs: (rowsRes.results ?? []).map((r) => ({
        ...r,
        meta: r.meta ? safeParseJson(r.meta) : null,
      })),
      summary: {
        windowHours: 24,
        total: Number(summaryRes?.total ?? 0),
        errors: Number(summaryRes?.errors ?? 0),
        warns: Number(summaryRes?.warns ?? 0),
        avgMs: summaryRes?.avg_ms != null ? Math.round(Number(summaryRes.avg_ms)) : null,
        p50Ms: pct(0.5),
        p95Ms: pct(0.95),
        bySource,
        byCategory,
        topErrorPaths: topErrRes.results ?? [],
        topSlowPaths: topSlowRes.results ?? [],
      },
    })
  } catch (err) {
    console.error('[admin-logs] query failed', String(err))
    return c.json({ logs: [], summary: null })
  }
})

/** GET /api/admin/logs/trace/:requestId — full correlated timeline for one request ID. */
adminLogs.get('/trace/:requestId', async (c) => {
  const reqId = c.req.param('requestId') ?? ''
  if (!reqId) return c.json({ logs: [] })
  const res = await c.env.DB.prepare(
    `SELECT id, request_id, level, category, method, path, status, duration_ms,
            source, user_id, ip_hash, cf_ray, user_agent, message, meta, created_at
       FROM app_logs
      WHERE request_id = ?
      ORDER BY created_at ASC LIMIT 100`,
  )
    .bind(reqId)
    .all<LogRow>()
  return c.json({
    requestId: reqId,
    logs: (res.results ?? []).map((r) => ({
      ...r,
      meta: r.meta ? safeParseJson(r.meta) : null,
    })),
  })
})

/** GET /api/admin/logs/export — download filtered logs as NDJSON/JSONL for offline debugging. */
adminLogs.get('/export', async (c) => {
  const url = new URL(c.req.url)
  const where = buildWhere(url.searchParams)
  const limit = Math.min(1000, Math.max(10, Number(url.searchParams.get('limit') ?? '500') || 500))
  const res = await c.env.DB.prepare(
    `SELECT id, request_id, level, category, method, path, status, duration_ms,
            source, user_id, ip_hash, cf_ray, user_agent, message, meta, created_at
       FROM app_logs
       ${where.sql}
      ORDER BY created_at DESC LIMIT ?`,
  )
    .bind(...where.binds, limit)
    .all<LogRow>()

  const lines = (res.results ?? []).map((r) =>
    JSON.stringify({ ...r, meta: r.meta ? safeParseJson(r.meta) : null }),
  )
  return new Response(lines.join('\n') + '\n', {
    status: 200,
    headers: {
      'content-type': 'application/x-ndjson; charset=utf-8',
      'content-disposition': `attachment; filename="foodwho-logs-${Date.now()}.jsonl"`,
      'cache-control': 'no-store',
    },
  })
})

/** DELETE /api/admin/logs — prune old logs (default olderThanDays=7; 0 clears all). */
adminLogs.delete('/', async (c) => {
  const days = Number(new URL(c.req.url).searchParams.get('olderThanDays') ?? '7')
  if (!Number.isFinite(days) || days < 0) return c.json({ error: 'invalid_days' }, 400)
  const res =
    days === 0
      ? await c.env.DB.prepare('DELETE FROM app_logs').run()
      : await c.env.DB.prepare('DELETE FROM app_logs WHERE created_at < ?')
          .bind(Date.now() - days * 86_400_000)
          .run()
  return c.json({ ok: true, deleted: res.meta?.changes ?? 0 })
})

// ---------- Client-side error & perf telemetry intake ----------

const clientLogSchema = z.object({
  level: z.enum(['warn', 'error', 'info']).default('error'),
  message: z.string().trim().min(1).max(320),
  route: z.string().trim().max(180).optional(),
  lastRequestId: z.string().trim().max(80).optional(),
  stack: z.string().max(900).optional(),
  meta: z.record(z.string(), z.unknown()).optional(),
})

export const clientLogs = new Hono<AppEnv>()

clientLogs.post('/', async (c) => {
  const parsed = clientLogSchema.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return c.json({ error: 'invalid_body' }, 400)

  const rawIp = c.req.raw.headers.get('cf-connecting-ip') ?? 'unknown'
  const ipHash = (await sha256Hex(`log-ip:${rawIp}`)).slice(0, 16)
  const hour = Math.floor(Date.now() / 3_600_000)
  const rl = await c.env.DB.prepare(
    `INSERT INTO rate_limit_bucket (id, count, updated_at) VALUES (?, 1, ?)
     ON CONFLICT (id) DO UPDATE SET count = count + 1, updated_at = excluded.updated_at
     RETURNING count`,
  )
    .bind(`client-log:${hour}:${ipHash}`, Date.now())
    .first<{ count: number }>()
    .catch(() => ({ count: 1 }))
  if (Number(rl?.count ?? 1) > 30) {
    return c.json({ error: 'rate_limited' }, 429)
  }

  const session = await getSessionUser(c.env, c.req.raw.headers).catch(() => null)
  const source = detectTrafficSource(c.req.raw, '/api/client-logs')
  const reqId = parsed.data.lastRequestId || c.get('requestId') || `cli-${crypto.randomUUID().slice(0, 10)}`

  const p = recordLog(c.env, {
    requestId: reqId,
    level: parsed.data.level,
    category: 'client',
    method: 'CLIENT',
    path: parsed.data.route ?? '/',
    source,
    userId: session?.user?.id ?? null,
    ipHash,
    cfRay: c.req.raw.headers.get('cf-ray'),
    userAgent: c.req.raw.headers.get('user-agent'),
    message: parsed.data.message,
    meta: {
      ...(parsed.data.meta ?? {}),
      ...(parsed.data.stack ? { stack: parsed.data.stack.slice(0, 400) } : {}),
    },
  })
  let scheduled = false
  try {
    c.executionCtx.waitUntil(p)
    scheduled = true
  } catch {
    scheduled = false
  }
  if (!scheduled) await p

  return c.json({ ok: true, requestId: reqId })
})

function safeParseJson(s: string): unknown {
  try {
    return JSON.parse(s)
  } catch {
    return s
  }
}
