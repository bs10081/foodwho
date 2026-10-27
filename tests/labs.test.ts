import { env } from 'cloudflare:workers'
import {
  createExecutionContext,
  waitOnExecutionContext,
} from 'cloudflare:test'
import { beforeAll, describe, expect, it } from 'vitest'

import worker from '../worker/index.ts'
import sql0001 from '../migrations/0001_init.sql?raw'
import sql0002 from '../migrations/0002_domain.sql?raw'
import sql0003 from '../migrations/0003_order_sheet.sql?raw'
import sql0004 from '../migrations/0004_request_expired_status.sql?raw'
import { seedSmtpTestConfig } from './helpers/auth.ts'

const BASE = 'http://foodwho.local'
const IncomingRequest = Request<unknown, IncomingRequestCfProperties>

let aliceCookie = ''

async function execSql(sql: string) {
  for (const stmt of sql
    .split(';')
    .map((s) => s.trim())
    .filter((s) => s.length > 0)) {
    await env.DB.prepare(stmt).run()
  }
}

async function call(
  cookie: string,
  method: string,
  path: string,
  body?: unknown,
) {
  const request = new IncomingRequest(`${BASE}${path}`, {
    method,
    headers: {
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      ...(cookie ? { cookie } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const ctx = createExecutionContext()
  const response = await worker.fetch(request, env, ctx)
  await waitOnExecutionContext(ctx)
  return response
}

async function login(email: string): Promise<string> {
  await call('', 'POST', '/api/auth/sign-in/magic-link', {
    email,
    callbackURL: '/',
    newUserCallbackURL: '/welcome',
  })
  const row = await env.DB.prepare(
    `SELECT identifier FROM verification WHERE identifier LIKE 'magic-link:%' ORDER BY createdAt DESC LIMIT 1`,
  ).first<{ identifier: string }>()
  const token = row!.identifier.slice('magic-link:'.length)
  const verify = await call('', 'GET', `/api/auth/magic-link/verify?token=${token}`)
  return verify.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ')
}

beforeAll(async () => {
  await execSql(sql0001)
  await execSql(sql0002)
  await execSql(sql0003)
  await execSql(sql0004)
  const migrate = await call(
    '',
    'POST',
    `/api/_bootstrap/auth-migrate?key=${env.BOOTSTRAP_SECRET}`,
    undefined,
  )
  expect(migrate.status).toBe(200)
  // 測試前提（L1）：magic-link 登入需要「SMTP 已設定」；用測試替身明確建立，
  // 不寄真實信（見 tests/helpers/auth.ts）。
  await seedSmtpTestConfig(env)
  aliceCookie = await login('alice@example.edu')
})

describe('labs: admin-only creation（君 2026-10-26 選項 b＋fail closed）', () => {
  it('rejects unauthenticated creation', async () => {
    const res = await call('', 'POST', '/api/labs', { name: 'Lab 302' })
    expect(res.status).toBe(401)
  })

  it('未設定 ADMIN_EMAILS：登入者也不能建立實驗室（403）', async () => {
    const res = await call(aliceCookie, 'POST', '/api/labs', { name: 'Lab 302' })
    expect(res.status).toBe(403)
  })

  it('名單外的登入者被拒絕（403），且不會動到名字驗證', async () => {
    env.ADMIN_EMAILS = 'someone-else@example.edu'
    const res = await call(aliceCookie, 'POST', '/api/labs', { name: 'Lab 302' })
    expect(res.status).toBe(403)
  })

  it('read 不受管理閘限制：名單外的人仍可列出現有實驗室', async () => {
    const list = await call(aliceCookie, 'GET', '/api/labs')
    expect(list.status).toBe(200)
    env.ADMIN_EMAILS = ''
  })

  it('管理員建立時名字驗證仍生效（invalid -> 400）', async () => {
    env.ADMIN_EMAILS = 'alice@example.edu'
    const res = await call(aliceCookie, 'POST', '/api/labs', { name: 'a' })
    expect(res.status).toBe(400)
  })

  it('creates a lab that shows up in the list', async () => {
    const created = await call(aliceCookie, 'POST', '/api/labs', { name: 'Lab 302' })
    expect(created.status).toBe(201)
    const lab = await created.json<{ id: string; name: string; existed: boolean }>()
    expect(lab).toMatchObject({ name: 'Lab 302', existed: false })
    expect(lab.id).toMatch(/^lab-[a-z0-9-]+$/)

    const list = await call(aliceCookie, 'GET', '/api/labs')
    const body = await list.json<{ labs: { id: string; name: string }[] }>()
    expect(body.labs).toContainEqual({ id: lab.id, name: 'Lab 302' })
  })

  it('same name in different case/whitespace returns the same lab', async () => {
    const again = await call(aliceCookie, 'POST', '/api/labs', { name: '  lab   302 ' })
    expect(again.status).toBe(200)
    const body = await again.json<{ id: string; name: string; existed: boolean }>()
    expect(body.existed).toBe(true)
    expect(body.name).toBe('Lab 302')

    const list = await call(aliceCookie, 'GET', '/api/labs')
    const all = await list.json<{ labs: { name: string }[] }>()
    expect(all.labs.filter((l) => l.name.toLowerCase() === 'lab 302')).toHaveLength(1)
  })

  it('the new lab is accepted as a profile labId', async () => {
    const created = await call(aliceCookie, 'POST', '/api/labs', { name: 'Lab 404' })
    const lab = await created.json<{ id: string }>()
    const patch = await call(aliceCookie, 'PATCH', '/api/me', { labId: lab.id })
    expect(patch.status).toBe(200)
  })
})

describe('me: isAdmin 與 admin 閘門一致（M1，前端據此隱藏建立 lab 選項）', () => {
  it('ADMIN_EMAILS 空白（fail closed）時 isAdmin=false', async () => {
    env.ADMIN_EMAILS = ''
    const res = await call(aliceCookie, 'GET', '/api/me')
    expect(res.status).toBe(200)
    const body = await res.json<{ isAdmin: boolean }>()
    expect(body.isAdmin).toBe(false)
  })

  it('名單內（大小寫不敏感）isAdmin=true；名單外=false', async () => {
    env.ADMIN_EMAILS = ' ALICE@Example.EDU '
    const inList = await call(aliceCookie, 'GET', '/api/me')
    expect((await inList.json<{ isAdmin: boolean }>().catch(() => null))?.isAdmin).toBe(true)

    env.ADMIN_EMAILS = 'someone-else@example.edu'
    const out = await call(aliceCookie, 'GET', '/api/me')
    expect((await out.json<{ isAdmin: boolean }>()).isAdmin).toBe(false)

    // 與 POST /api/labs 的 403 保持同一判斷
    const lab = await call(aliceCookie, 'POST', '/api/labs', { name: 'Lab 999' })
    expect(lab.status).toBe(403)
    env.ADMIN_EMAILS = ''
  })
})
