import { env } from 'cloudflare:workers'
import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test'
import { beforeAll, describe, expect, it } from 'vitest'

import worker from '../worker/index.ts'
import { sanitizeMeta, sanitizePath } from '../worker/observability/logger.ts'
import { applyAppSchema } from './helpers/schema.ts'
import { seedSmtpTestConfig } from './helpers/auth.ts'

const BASE = 'http://foodwho.local'
const ADMIN_EMAIL = 'admin-logs@foodwho.test'
const USER_EMAIL = 'regular-logs@foodwho.test'
const IncomingRequest = Request<unknown, IncomingRequestCfProperties>

function testEnv(): Env {
  return {
    ...env,
    ADMIN_EMAILS: ADMIN_EMAIL,
  }
}

async function call(
  method: string,
  path: string,
  opts?: { headers?: Record<string, string>; body?: unknown },
) {
  const req = new IncomingRequest(`${BASE}${path}`, {
    method,
    headers: {
      ...(opts?.body !== undefined ? { 'content-type': 'application/json' } : {}),
      ...(opts?.headers ?? {}),
    },
    body: opts?.body === undefined ? undefined : JSON.stringify(opts.body),
  })
  const ctx = createExecutionContext()
  const res = await worker.fetch(req, testEnv(), ctx)
  await waitOnExecutionContext(ctx)
  return res
}

async function loginCookie(email: string, name: string): Promise<string> {
  const res = await call('POST', '/api/auth/sign-in/magic-link', {
    body: { email, name, callbackURL: '/' },
  })
  expect(res.status).toBe(200)
  const ver = await env.DB.prepare(
    `SELECT identifier FROM verification WHERE identifier LIKE 'magic-link:%' ORDER BY createdAt DESC LIMIT 1`,
  ).first<{ identifier: string }>()
  expect(ver?.identifier).toBeTruthy()
  const token = ver!.identifier.slice('magic-link:'.length)
  const vRes = await call('GET', `/api/auth/magic-link/verify?token=${encodeURIComponent(token)}`)
  const cookies = vRes.headers.getSetCookie()
  const cookie = cookies.map((c) => c.split(';')[0]).join('; ')
  expect(cookie).toContain('session_token')
  return cookie
}

beforeAll(async () => {
  await applyAppSchema()
  await seedSmtpTestConfig(env)
})

describe('Structured Log Capture & Debug Tracing', () => {
  it('redacts sensitive query params and meta keys', () => {
    const cleanPath = sanitizePath(
      'https://foodwho.shareby.cc/api/auth/magic-link/verify?token=topsecret123&otp=999888&area=ncnu',
    )
    expect(cleanPath).toContain('token=[redacted]')
    expect(cleanPath).toContain('otp=[redacted]')
    expect(cleanPath).toContain('area=ncnu')
    expect(cleanPath).not.toContain('topsecret123')
    expect(cleanPath).not.toContain('999888')

    const cleanMeta = sanitizeMeta({
      safe: 'hello',
      password: 'p@ss',
      initData: 'auth_date=1&hash=abc',
      nested: { authorization: 'Bearer xyz', count: 3 },
    })
    expect(cleanMeta).toBeTruthy()
    expect(cleanMeta).toContain('"safe":"hello"')
    expect(cleanMeta).toContain('"password":"[redacted]"')
    expect(cleanMeta).toContain('"initData":"[redacted]"')
    expect(cleanMeta).toContain('"authorization":"[redacted]"')
    expect(cleanMeta).not.toContain('p@ss')
    expect(cleanMeta).not.toContain('Bearer xyz')
  })

  it('emits x-request-id, persists HTTP traffic with source tagging, and correlates client logs', async () => {
    // 1) Web request
    const webRes = await call('GET', '/api/posts/areas')
    expect(webRes.status).toBe(200)
    const webReqId = webRes.headers.get('x-request-id')
    expect(webReqId).toBeTruthy()

    // 2) Telegram Mini App error/mutating request (routine 2xx GETs are intentionally skipped from D1)
    const tgRes = await call('POST', '/api/posts', {
      headers: {
        'x-foodwho-client': 'tg-miniapp',
        'cf-connecting-ip': '203.0.113.42',
        'cf-ray': '8a1b2c3d4e5f-TPE',
      },
      body: {},
    })
    expect(tgRes.status).toBe(401)
    const tgReqId = tgRes.headers.get('x-request-id')
    expect(tgReqId).toContain('8a1b2c3d4e5f')

    // 3) Client crash report linked to tgReqId
    const clientRes = await call('POST', '/api/client-logs', {
      headers: { 'x-foodwho-client': 'tg-miniapp' },
      body: {
        level: 'error',
        message: 'TypeError: Cannot read properties of undefined',
        route: '/orders',
        lastRequestId: tgReqId!,
        stack: 'TypeError at OrdersView.tsx:42',
        meta: { secretToken: 'should-redact', screen: 'orders' },
      },
    })
    expect(clientRes.status).toBe(200)

    // Verify D1 stored both rows and redacted secrets
    const rows = await env.DB.prepare(
      'SELECT request_id, category, source, status, ip_hash, meta FROM app_logs WHERE request_id = ? ORDER BY created_at ASC',
    )
      .bind(tgReqId!)
      .all<{
        request_id: string
        category: string
        source: string
        status: number | null
        ip_hash: string | null
        meta: string | null
      }>()

    expect((rows.results ?? []).length).toBe(2)
    expect(rows.results![0].source).toBe('telegram_miniapp')
    expect(rows.results![0].status).toBe(401)
    expect(rows.results![0].ip_hash).toHaveLength(16)
    expect(rows.results![0].ip_hash).not.toContain('203.0.113.42')
    expect(rows.results![1].category).toBe('client')
    expect(rows.results![1].meta).toContain('[redacted]')
    expect(rows.results![1].meta).not.toContain('should-redact')
  })

  it('enforces fail-closed admin access and supports query, trace, export, and purge', async () => {
    // Anon -> 401
    const anonRes = await call('GET', '/api/admin/logs')
    expect(anonRes.status).toBe(401)

    // Regular user -> 403
    const userCookie = await loginCookie(USER_EMAIL, 'Regular User')
    const userRes = await call('GET', '/api/admin/logs', {
      headers: { cookie: userCookie },
    })
    expect(userRes.status).toBe(403)

    // Admin -> 200 with summary, trace, NDJSON export, and purge
    const adminCookie = await loginCookie(ADMIN_EMAIL, 'Admin Ops')

    const customTraceId = 'trace-e2e-verify-01'
    const trackedRes = await call('POST', '/api/posts', {
      headers: { 'x-request-id': customTraceId, 'x-foodwho-client': 'tg-miniapp' },
      body: {},
    })
    expect(trackedRes.headers.get('x-request-id')).toBe(customTraceId)

    const listRes = await call('GET', '/api/admin/logs?source=telegram_miniapp&limit=20', {
      headers: { cookie: adminCookie },
    })
    expect(listRes.status).toBe(200)
    const listData = (await listRes.json()) as {
      logs: Array<{ request_id: string; source: string }>
      summary: { total: number; bySource: Record<string, number> }
    }
    expect(listData.summary.total).toBeGreaterThan(0)
    expect(listData.summary.bySource.telegram_miniapp).toBeGreaterThan(0)
    expect(listData.logs.some((l) => l.request_id === customTraceId)).toBe(true)

    const traceRes = await call('GET', `/api/admin/logs/trace/${customTraceId}`, {
      headers: { cookie: adminCookie },
    })
    expect(traceRes.status).toBe(200)
    const traceData = (await traceRes.json()) as { logs: Array<{ request_id: string }> }
    expect(traceData.logs.length).toBeGreaterThanOrEqual(1)

    const exportRes = await call('GET', '/api/admin/logs/export?limit=10', {
      headers: { cookie: adminCookie },
    })
    expect(exportRes.status).toBe(200)
    expect(exportRes.headers.get('content-type')).toContain('application/x-ndjson')
    const ndjson = await exportRes.text()
    const firstLine = JSON.parse(ndjson.trim().split('\n')[0]) as { request_id: string }
    expect(firstLine.request_id).toBeTruthy()

    const purgeRes = await call('DELETE', '/api/admin/logs?olderThanDays=0', {
      headers: { cookie: adminCookie },
    })
    expect(purgeRes.status).toBe(200)
    const purgeData = (await purgeRes.json()) as { ok: boolean; deleted: number }
    expect(purgeData.ok).toBe(true)
    expect(purgeData.deleted).toBeGreaterThan(0)
  })
})
