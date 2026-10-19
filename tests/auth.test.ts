import { env } from 'cloudflare:workers'
import {
  createExecutionContext,
  waitOnExecutionContext,
} from 'cloudflare:test'
import { beforeAll, describe, expect, it } from 'vitest'

import worker from '../worker/index.ts'
import initSql from '../migrations/0001_init.sql?raw'

const IncomingRequest = Request<unknown, IncomingRequestCfProperties>

const BASE = 'http://foodwho.local'
const EMAIL = 'alice@example.com'

let sessionCookie = ''

async function call(
  method: string,
  path: string,
  opts: { body?: unknown; headers?: Record<string, string> } = {},
) {
  const headers: Record<string, string> = { ...opts.headers }
  if (opts.body !== undefined) headers['content-type'] = 'application/json'
  if (sessionCookie) headers.cookie = sessionCookie
  const request = new IncomingRequest(`${BASE}${path}`, {
    method,
    headers,
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
  })
  const ctx = createExecutionContext()
  const response = await worker.fetch(request, env, ctx)
  await waitOnExecutionContext(ctx)
  return response
}

function captureCookies(response: Response) {
  const cookies = response.headers.getSetCookie()
  if (cookies.length > 0) {
    sessionCookie = cookies
      .map((c) => c.split(';')[0])
      .join('; ')
  }
}

async function execSql(sql: string) {
  for (const stmt of sql
    .split(';')
    .map((s) => s.trim())
    .filter((s) => s.length > 0)) {
    await env.DB.prepare(stmt).run()
  }
}

beforeAll(async () => {
  // app-owned tables (mirrors `wrangler d1 migrations apply --local`)
  await execSql(initSql)
  // better-auth tables via the bootstrap endpoint
  const migrate = await call('POST', '/api/_bootstrap/auth-migrate', {
    headers: { 'x-bootstrap-key': env.BOOTSTRAP_SECRET },
  })
  expect(migrate.status).toBe(200)
  // seed labs directly (the seed script inserts the same rows)
  for (const [id, name] of [
    ['lab-104', 'Lab 104'],
    ['lab-106', 'Lab 106'],
    ['lab-107', 'Lab 107'],
    ['lab-moli', 'MOLi'],
  ]) {
    await env.DB.prepare(
      'INSERT OR IGNORE INTO labs (id, name, created_at) VALUES (?, ?, ?)',
    )
      .bind(id, name, Date.now())
      .run()
  }
})

describe('magic-link auth flow', () => {
  it('unauthenticated /api/me is 401', async () => {
    const res = await call('GET', '/api/me')
    expect(res.status).toBe(401)
  })

  it('requests a magic link, verifies it, gets a session', async () => {
    const start = await call('POST', '/api/auth/sign-in/magic-link', {
      body: {
        email: EMAIL,
        callbackURL: '/',
        newUserCallbackURL: '/welcome',
      },
    })
    expect(start.status).toBe(200)

    const row = await env.DB.prepare(
      `SELECT identifier FROM verification WHERE identifier LIKE 'magic-link:%' ORDER BY createdAt DESC LIMIT 1`,
    ).first<{ identifier: string }>()
    expect(row?.identifier).toMatch(/^magic-link:/)
    const token = row!.identifier.slice('magic-link:'.length)

    const verify = await call('GET', `/api/auth/magic-link/verify?token=${token}`)
    // In a browser this 302s to callbackURL; for API-style requests it
    // returns the session JSON — either way the session cookie is set.
    expect([200, 302]).toContain(verify.status)
    captureCookies(verify)
    expect(sessionCookie).toContain('foodwho.')

    const me = await call('GET', '/api/me')
    expect(me.status).toBe(200)
    const body = await me.json<{ user: { email: string; lang: string; notifyEmail: boolean } }>()
    expect(body.user.email).toBe(EMAIL)
    expect(body.user.lang).toBe('zh-TW') // default
    expect(body.user.notifyEmail).toBe(true) // default
  })

  it('updates profile (name/lab/lang/notifyEmail)', async () => {
    const patch = await call('PATCH', '/api/me', {
      body: { name: 'Alice', labId: 'lab-104', lang: 'en', notifyEmail: false },
    })
    expect(patch.status).toBe(200)

    const me = await call('GET', '/api/me')
    const body = await me.json<{ user: Record<string, unknown> }>()
    expect(body.user).toMatchObject({
      name: 'Alice',
      labId: 'lab-104',
      lang: 'en',
      notifyEmail: false,
    })
  })

  it('rejects invalid profile input', async () => {
    const bad = await call('PATCH', '/api/me', { body: { labId: 'lab-../../etc/passwd' } })
    expect(bad.status).toBe(400)
  })

  it('lists labs', async () => {
    const res = await call('GET', '/api/labs')
    expect(res.status).toBe(200)
    const body = await res.json<{ labs: unknown[] }>()
    expect(body.labs.length).toBe(4)
  })
})

describe('SMTP settings admin API', () => {
  it('saves config with encrypted password; GET is masked; DB has no plaintext', async () => {
    const put = await call('PUT', '/api/admin/settings/smtp', {
      body: {
        host: 'smtp.example.edu',
        port: 465,
        secure: true,
        username: 'foodwho@example.edu',
        from: 'Foodwho <foodwho@example.edu>',
        password: 's3cret-p@ss',
      },
    })
    expect(put.status).toBe(200)

    const get = await call('GET', '/api/admin/settings/smtp')
    const body = await get.json<{ smtp: Record<string, unknown> }>()
    expect(body.smtp).toMatchObject({
      configured: true,
      host: 'smtp.example.edu',
      port: 465,
      from: 'Foodwho <foodwho@example.edu>',
      hasPassword: true,
    })
    expect(JSON.stringify(body.smtp)).not.toContain('s3cret-p@ss')

    const row = await env.DB.prepare(
      `SELECT value FROM app_config WHERE key = 'smtp.password'`,
    ).first<{ value: string }>()
    expect(row.value).toBeTruthy()
    expect(row.value).not.toContain('s3cret-p@ss')
  })

  it('rejects invalid SMTP body', async () => {
    const bad = await call('PUT', '/api/admin/settings/smtp', {
      body: { host: '', from: 'nope' },
    })
    expect(bad.status).toBe(400)
  })
})
