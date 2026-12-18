import { env } from 'cloudflare:workers'
import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test'
import { beforeAll, describe, expect, it } from 'vitest'

import worker from '../worker/index.ts'
import { applyAppSchema } from './helpers/schema.ts'
import { seedSmtpTestConfig } from './helpers/auth.ts'

const BASE = 'http://foodwho.local'
const IncomingRequest = Request<unknown, IncomingRequestCfProperties>

let hostCookie = ''
let buyerCookie = ''
let strangerCookie = ''
let hostId = ''

async function call(
  cookie: string,
  method: string,
  path: string,
  body?: unknown,
  extraHeaders?: Record<string, string>,
  overrideEnv?: Partial<Env>,
) {
  const isRawString = typeof body === 'string'
  const request = new IncomingRequest(`${BASE}${path}`, {
    method,
    headers: {
      ...(body !== undefined && !isRawString ? { 'content-type': 'application/json' } : {}),
      ...(cookie ? { cookie } : {}),
      ...(extraHeaders ?? {}),
    },
    body: body === undefined ? undefined : isRawString ? body : JSON.stringify(body),
  })
  const ctx = createExecutionContext()
  const runEnv = overrideEnv ? ({ ...env, ...overrideEnv } as Env) : env
  const response = await worker.fetch(request, runEnv, ctx)
  await waitOnExecutionContext(ctx)
  return response
}

async function login(email: string): Promise<{ cookie: string; userId: string }> {
  const start = await call('', 'POST', '/api/auth/sign-in/magic-link', {
    email,
    callbackURL: '/',
    newUserCallbackURL: '/welcome',
  })
  if (start.status !== 200) throw new Error(`sign-in failed: ${start.status}`)
  const row = await env.DB.prepare(
    `SELECT identifier FROM verification WHERE identifier LIKE 'magic-link:%' ORDER BY createdAt DESC LIMIT 1`,
  ).first<{ identifier: string }>()
  const token = row!.identifier.slice('magic-link:'.length)
  const verify = await call('', 'GET', `/api/auth/magic-link/verify?token=${token}`)
  const cookies = verify.headers.getSetCookie()
  const cookie = cookies.map((c) => c.split(';')[0]).join('; ')
  const u = await env.DB.prepare('SELECT id FROM user WHERE email = ?')
    .bind(email)
    .first<{ id: string }>()
  return { cookie, userId: u!.id }
}

async function pkceChallenge(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))
  let bin = ''
  for (const b of new Uint8Array(digest)) bin += String.fromCharCode(b)
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '')
}

async function hmacHex(secret: string, body: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  )
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(body))
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

async function issueMcpTokenFor(userCookie: string, scope = 'read order'): Promise<string> {
  const reg = await call('', 'POST', '/oauth/register', {
    client_name: 'Muse Test Agent',
    redirect_uris: ['https://muse.local/callback'],
  })
  expect(reg.status).toBe(201)
  const { client_id } = (await reg.json()) as { client_id: string }

  const verifier = 'test-verifier-1234567890-abcdefghijklmnopqrstuvwxyz'
  const challenge = await pkceChallenge(verifier)
  const form = new URLSearchParams({
    client_id,
    redirect_uri: 'https://muse.local/callback',
    code_challenge: challenge,
    scope,
    state: 'xyz',
    decision: 'approve',
  })
  const authRes = await call(userCookie, 'POST', '/oauth/authorize', form.toString(), {
    'content-type': 'application/x-www-form-urlencoded',
  })
  expect(authRes.status).toBe(302)
  const loc = new URL(authRes.headers.get('location')!)
  const code = loc.searchParams.get('code')!
  expect(code).toBeTruthy()

  const tokRes = await call('', 'POST', '/oauth/token', {
    grant_type: 'authorization_code',
    code,
    client_id,
    redirect_uri: 'https://muse.local/callback',
    code_verifier: verifier,
  })
  expect(tokRes.status).toBe(200)
  const tokData = (await tokRes.json()) as { access_token: string }
  expect(tokData.access_token).toMatch(/^fwm_/)
  return tokData.access_token
}

beforeAll(async () => {
  await applyAppSchema()
  await seedSmtpTestConfig(env)
  const h = await login('host-mcp@example.com')
  const b = await login('buyer-mcp@example.com')
  const s = await login('stranger-mcp@example.com')
  hostCookie = h.cookie
  hostId = h.userId
  buyerCookie = b.cookie
  strangerCookie = s.cookie
})

describe('v0.14.0-beta Remote MCP, Tokenbar & Smart Order', () => {
  it('exposes OAuth 2.1 metadata, dynamic /llms.txt with migration exception, and 401 WWW-Authenticate on /mcp', async () => {
    const pr = await call('', 'GET', '/.well-known/oauth-protected-resource')
    expect(pr.status).toBe(200)
    const prJson = (await pr.json()) as { resource: string; scopes_supported: string[] }
    expect(prJson.resource).toContain('/mcp')
    expect(prJson.scopes_supported).toContain('order')

    const asMeta = await call('', 'GET', '/.well-known/oauth-authorization-server')
    expect(asMeta.status).toBe(200)
    const asJson = (await asMeta.json()) as { registration_endpoint: string }
    expect(asJson.registration_endpoint).toContain('/oauth/register')

    const llms = await call('', 'GET', '/llms.txt', undefined, undefined, {
      TOKENBAR_SERVICE_ADDRESS: 'warm-bowl-77@id.tokenbar.me',
    })
    expect(llms.status).toBe(200)
    const llmsText = await llms.text()
    expect(llmsText).toContain('warm-bowl-77@id.tokenbar.me')
    expect(llmsText).toContain('Official Address Migration Exception')

    const unauthMcp = await call('', 'POST', '/mcp', { jsonrpc: '2.0', id: 1, method: 'ping' })
    expect(unauthMcp.status).toBe(401)
    expect(unauthMcp.headers.get('www-authenticate')).toContain('oauth-protected-resource')
  })

  it('completes OAuth 2.1 + PKCE, two-phase MCP ordering (test_order, budget guard, confirm_order + idempotency, cancel_my_order)', async () => {
    // Seed an open group run with reference menu
    const postRes = await call(hostCookie, 'POST', '/api/posts', {
      kind: 'offer',
      body: '去佩容小吃買晚餐',
      area: '桃米',
      feeOffered: 10,
      capacity: 5,
      cutoffAt: Date.now() + 60 * 60 * 1000,
    })
    expect(postRes.status).toBe(201)
    const { id: postId } = (await postRes.json()) as { id: string }

    await env.DB.prepare(
      `INSERT INTO post_menu (post_id, items, updated_at) VALUES (?, ?, ?)`,
    )
      .bind(
        postId,
        JSON.stringify([
          { name: '臭豆腐', price: 60 },
          { name: '控肉飯', price: 90 },
        ]),
        Date.now(),
      )
      .run()

    const buyerToken = await issueMcpTokenFor(buyerCookie, 'read order')
    const mcpCall = (method: string, params?: Record<string, unknown>) =>
      call(
        '',
        'POST',
        '/mcp',
        { jsonrpc: '2.0', id: 1, method, params },
        { authorization: `Bearer ${buyerToken}` },
      )

    // 1. list_open_groups
    const listRes = await mcpCall('tools/call', { name: 'list_open_groups', arguments: {} })
    expect(listRes.status).toBe(200)
    const listJson = (await listRes.json()) as { result: { content: { text: string }[] } }
    expect(listJson.result.content[0]!.text).toContain(postId)

    // 2. preview_order with test_order=true (zero DB writes)
    const testRes = await mcpCall('tools/call', {
      name: 'preview_order',
      arguments: {
        post_id: postId,
        items: [{ name: '臭豆腐', qty: 1 }],
        test_order: true,
      },
    })
    const testText = ((await testRes.json()) as { result: { content: { text: string }[] } }).result.content[0]!.text
    expect(testText).toContain('"test_order": true')

    // 3. preview_order exceeding budget_max -> rejected
    const budgetRes = await mcpCall('tools/call', {
      name: 'preview_order',
      arguments: {
        post_id: postId,
        items: [{ name: '控肉飯', qty: 2 }],
        budget_max: 100,
      },
    })
    const budgetOut = (await budgetRes.json()) as { result: { isError?: boolean; content: { text: string }[] } }
    expect(budgetOut.result.isError).toBe(true)
    expect(budgetOut.result.content[0]!.text).toContain('budget_exceeded')

    // 4. preview_order -> confirmation_token -> confirm_order + idempotent replay
    const prevRes = await mcpCall('tools/call', {
      name: 'preview_order',
      arguments: {
        post_id: postId,
        items: [{ name: '臭豆腐', qty: 1 }],
        note: '不要香菜',
        budget_max: 120,
      },
    })
    const prevPayload = JSON.parse(
      ((await prevRes.json()) as { result: { content: { text: string }[] } }).result.content[0]!.text,
    ) as { confirmation_token: string }
    expect(prevPayload.confirmation_token).toMatch(/^fwc_/)

    const conf1 = await mcpCall('tools/call', {
      name: 'confirm_order',
      arguments: { confirmation_token: prevPayload.confirmation_token, idempotency_key: 'idem-001' },
    })
    const conf1Data = JSON.parse(
      ((await conf1.json()) as { result: { content: { text: string }[] } }).result.content[0]!.text,
    ) as { ok: boolean; order_id: string }
    expect(conf1Data.ok).toBe(true)
    expect(conf1Data.order_id).toBeTruthy()

    // Idempotent replay returns same order_id
    const conf2 = await mcpCall('tools/call', {
      name: 'confirm_order',
      arguments: { confirmation_token: prevPayload.confirmation_token, idempotency_key: 'idem-001' },
    })
    const conf2Data = JSON.parse(
      ((await conf2.json()) as { result: { content: { text: string }[] } }).result.content[0]!.text,
    ) as { idempotent_replay: boolean; order_id: string }
    expect(conf2Data.idempotent_replay).toBe(true)
    expect(conf2Data.order_id).toBe(conf1Data.order_id)

    // 5. Bind host Tokenbar with share_with_group=1 via Signed Webhook, then verify get_group_agent_contacts
    const bindReq = await call(hostCookie, 'POST', '/api/tokenbar/bind-code', { shareWithGroup: true })
    expect(bindReq.status).toBe(200)
    const { code } = (await bindReq.json()) as { code: string }
    expect(code).toMatch(/^FW-[A-Z0-9]{6}$/)

    const webhookBody = JSON.stringify({
      message: {
        id: 'msg_test_001',
        from: 'host-muse@id.tokenbar.me',
        body: `Bind me please: ${code}`,
        kind: 'message',
      },
    })

    // Unsigned webhook fails closed (401)
    const badWh = await call('', 'POST', '/api/tokenbar/webhook', webhookBody, {
      'content-type': 'application/json',
      'x-tokenbar-signature': 'deadbeef',
    }, { TOKENBAR_WEBHOOK_SECRET: 'tb-secret-xyz' })
    expect(badWh.status).toBe(401)

    // Valid HMAC-SHA256 signature binds host's Tokenbar address
    const validSig = await hmacHex('tb-secret-xyz', webhookBody)
    const okWh = await call('', 'POST', '/api/tokenbar/webhook', webhookBody, {
      'content-type': 'application/json',
      'x-tokenbar-signature': `sha256=${validSig}`,
    }, { TOKENBAR_WEBHOOK_SECRET: 'tb-secret-xyz' })
    expect(okWh.status).toBe(200)
    const okWhJson = (await okWh.json()) as { bound: boolean }
    expect(okWhJson.bound).toBe(true)

    // Buyer (participant) CAN see host's opted-in Tokenbar address + signed fw_trace
    const contactsRes = await mcpCall('tools/call', {
      name: 'get_group_agent_contacts',
      arguments: { post_id: postId },
    })
    const contactsJson = JSON.parse(
      ((await contactsRes.json()) as { result: { content: { text: string }[] } }).result.content[0]!.text,
    ) as { contacts: { tokenbar_address: string; role: string }[]; fw_trace: string }
    expect(contactsJson.contacts.some((c) => c.tokenbar_address === 'host-muse@id.tokenbar.me' && c.role === 'host')).toBe(true)
    expect(contactsJson.fw_trace).toMatch(/^\[fw-trace:v1:grp=[^:]+:src=mcp_contacts:ts=\d+:sig=[0-9a-f]{16}\]$/)

    // Receiving Agent (e.g. Soda) verifies fw_trace via MCP verify_trace & public HTTP endpoint
    const sampleMsg = `請問有甜心卡嗎？\n${contactsJson.fw_trace}`
    const verifyMcpRes = await mcpCall('tools/call', {
      name: 'verify_trace',
      arguments: { tag: sampleMsg },
    })
    const verifyMcpJson = JSON.parse(
      ((await verifyMcpRes.json()) as { result: { content: { text: string }[] } }).result.content[0]!.text,
    ) as { valid: boolean; grp: string; src: string; display_label: string }
    expect(verifyMcpJson.valid).toBe(true)
    expect(verifyMcpJson.grp).toBe(postId)
    expect(verifyMcpJson.src).toBe('mcp_contacts')
    expect(verifyMcpJson.display_label).toContain('經 Foodwho 系統')

    const verifyHttpRes = await call(
      '',
      'GET',
      `/api/tokenbar/trace/verify?tag=${encodeURIComponent(contactsJson.fw_trace)}`,
    )
    expect(verifyHttpRes.status).toBe(200)
    const verifyHttpJson = (await verifyHttpRes.json()) as { valid: boolean; src: string }
    expect(verifyHttpJson.valid).toBe(true)
    expect(verifyHttpJson.src).toBe('mcp_contacts')

    // Forged signature is rejected
    const forgedTag = contactsJson.fw_trace.replace(/sig=[0-9a-f]{16}/, 'sig=0000000000000000')
    const forgedRes = await call(
      '',
      'GET',
      `/api/tokenbar/trace/verify?tag=${encodeURIComponent(forgedTag)}`,
    )
    const forgedJson = (await forgedRes.json()) as { valid: boolean; reason: string }
    expect(forgedJson.valid).toBe(false)
    expect(forgedJson.reason).toBe('invalid_signature')

    // Plain manual contact message without trace -> invalid_format
    const plainRes = await mcpCall('tools/call', {
      name: 'verify_trace',
      arguments: { tag: '嗨，今天中午要吃什麼？' },
    })
    const plainJson = JSON.parse(
      ((await plainRes.json()) as { result: { content: { text: string }[] } }).result.content[0]!.text,
    ) as { valid: boolean; reason: string }
    expect(plainJson.valid).toBe(false)
    expect(plainJson.reason).toBe('invalid_format')

    // Stranger (not in group) CANNOT see group agent contacts
    const strangerToken = await issueMcpTokenFor(strangerCookie, 'read')
    const strangerContacts = await call(
      '',
      'POST',
      '/mcp',
      { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'get_group_agent_contacts', arguments: { post_id: postId } } },
      { authorization: `Bearer ${strangerToken}` },
    )
    const strangerOut = (await strangerContacts.json()) as { result: { isError?: boolean; content: { text: string }[] } }
    expect(strangerOut.result.isError).toBe(true)
    expect(strangerOut.result.content[0]!.text).toContain('not_a_group_participant')

    // 6. Buyer can cancel before cutoff
    const cancelRes = await mcpCall('tools/call', {
      name: 'cancel_my_order',
      arguments: { order_id: conf1Data.order_id },
    })
    const cancelJson = JSON.parse(
      ((await cancelRes.json()) as { result: { content: { text: string }[] } }).result.content[0]!.text,
    ) as { ok: boolean; status: string }
    expect(cancelJson.ok).toBe(true)
    expect(cancelJson.status).toBe('cancelled')
    expect(hostId).toBeTruthy()
  })

  it('parses natural-language smart-order with budget guardrail locally in 0ms', async () => {
    const res = await call(buyerCookie, 'POST', '/api/ai/smart-order', {
      query: '我要臭豆腐＋控肉飯不要香菜，預算 120 內',
      menu: [
        { name: '臭豆腐', price: 60 },
        { name: '控肉飯', price: 90 },
        { name: '荷包蛋', price: 15 },
      ],
    })
    expect(res.status).toBe(200)
    const data = (await res.json()) as {
      source: string
      items: { name: string; qty: number; price: number | null }[]
      note: string | null
      budgetMax: number | null
      estimatedTotal: number | null
      budgetExceeded: boolean
    }
    expect(data.source).toBe('local')
    expect(data.items.map((i) => i.name).sort()).toEqual(['臭豆腐', '控肉飯'].sort())
    expect(data.note).toContain('不要香菜')
    expect(data.budgetMax).toBe(120)
    expect(data.estimatedTotal).toBe(150)
    expect(data.budgetExceeded).toBe(true)
  })

  it('supports whoami, search_stores (no 500), get_store_menu, create_group, close_early & settle via MCP', async () => {
    const storeId = crypto.randomUUID()
    await env.DB.prepare(
      `INSERT INTO stores (id, canonical_name, aliases, maps_url, created_at)
       VALUES (?, '小葫蘆鍋燒意麵', '["小葫蘆"]', 'https://maps.google.com/?q=小葫蘆', ?)`,
    )
      .bind(storeId, Date.now())
      .run()
    await env.DB.prepare(
      `INSERT INTO store_menu (store_id, items, menu_url, updated_at)
       VALUES (?, ?, 'https://example.com/menu', ?)`,
    )
      .bind(storeId, JSON.stringify([{ name: '原味鍋燒意麵', price: 85 }]), Date.now())
      .run()

    const hostToken = await issueMcpTokenFor(hostCookie, 'read order host')
    const hostMcp = (toolName: string, toolArgs: Record<string, unknown>) =>
      call(
        '',
        'POST',
        '/mcp',
        { jsonrpc: '2.0', id: 10, method: 'tools/call', params: { name: toolName, arguments: toolArgs } },
        { authorization: `Bearer ${hostToken}` },
      )

    // 1. whoami
    const who = await hostMcp('whoami', {})
    expect(who.status).toBe(200)
    const whoJson = JSON.parse(((await who.json()) as { result: { content: { text: string }[] } }).result.content[0]!.text) as {
      email: string
      scopes: string[]
      tokenbar: { bound: boolean }
    }
    expect(whoJson.email).toBe('host-mcp@example.com')
    expect(whoJson.scopes).toContain('host')
    expect(whoJson.tokenbar.bound).toBe(true)

    // 2. search_stores (both Chinese and ASCII query -> 200, never 500)
    const sr1 = await hostMcp('search_stores', { query: '小葫蘆' })
    expect(sr1.status).toBe(200)
    const sr1Json = JSON.parse(((await sr1.json()) as { result: { content: { text: string }[] } }).result.content[0]!.text) as {
      stores: { id: string; menu_item_count: number }[]
    }
    expect(sr1Json.stores.some((s) => s.id === storeId && s.menu_item_count === 1)).toBe(true)

    const sr2 = await hostMcp('search_stores', { query: 'test-ascii' })
    expect(sr2.status).toBe(200)

    // 3. get_store_menu
    const smRes = await hostMcp('get_store_menu', { store_id: storeId })
    expect(smRes.status).toBe(200)
    const smJson = JSON.parse(((await smRes.json()) as { result: { content: { text: string }[] } }).result.content[0]!.text) as {
      menu: { name: string; price: number }[]
    }
    expect(smJson.menu[0]?.name).toBe('原味鍋燒意麵')

    // 4. create_group from shared store_id
    const cgRes = await hostMcp('create_group', {
      store_id: storeId,
      area: '管理學院',
      cutoff_minutes: 45,
      fee_twd: 10,
      capacity: 6,
      scope: 'open',
    })
    expect(cgRes.status).toBe(200)
    const cgJson = JSON.parse(((await cgRes.json()) as { result: { content: { text: string }[] } }).result.content[0]!.text) as {
      ok: boolean
      post_id: string
      menu_item_count: number
    }
    expect(cgJson.ok).toBe(true)
    expect(cgJson.menu_item_count).toBe(1)

    // 5. close_early + settle
    const closeRes = await hostMcp('update_group_progress', {
      post_id: cgJson.post_id,
      action: 'close_early',
    })
    expect(closeRes.status).toBe(200)
    const settleRes = await hostMcp('update_group_progress', {
      post_id: cgJson.post_id,
      action: 'settle',
    })
    expect(settleRes.status).toBe(200)
  })

  it('supports store_name persistence, menu-less price estimate, cancel_group two-step, and errand requests', async () => {
    const hostToken = await issueMcpTokenFor(hostCookie, 'read order host')
    const buyerToken = await issueMcpTokenFor(buyerCookie, 'read order')
    const callMcp = async (token: string, name: string, args: Record<string, unknown>) => {
      const res = await call(
        '',
        'POST',
        '/mcp',
        { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } },
        { authorization: `Bearer ${token}` },
      )
      expect(res.status).toBe(200)
      const json = (await res.json()) as { result: { isError?: boolean; content: { text: string }[] } }
      return { isError: Boolean(json.result.isError), data: JSON.parse(json.result.content[0]!.text) }
    }

    // 1. create_group with store_name only (no store_id) -> persists store_name cleanly
    const created = await callMcp(hostToken, 'create_group', {
      store_name: '麥當勞',
      area: '管理學院',
      cutoff_minutes: 40,
      fee_twd: 0,
      scope: 'open',
    })
    expect(created.isError).toBe(false)
    expect(created.data.store_name).toBe('麥當勞')
    expect(created.data.store_id).toBeTruthy()
    const mcdPostId = created.data.post_id as string

    // list_open_groups returns store_name = '麥當勞' (not null)
    const listed = await callMcp(buyerToken, 'list_open_groups', { query: '麥當勞' })
    expect(listed.data.groups.some((g: { post_id: string; store_name: string }) => g.post_id === mcdPostId && g.store_name === '麥當勞')).toBe(true)

    // preview_order on menu-less group: store_name is '麥當勞' (never body), and estimated_price populates meal_price_est
    const prev = await callMcp(buyerToken, 'preview_order', {
      post_id: mcdPostId,
      items: [{ name: '大麥克套餐', qty: 1, estimated_price: 155 }],
      budget_max: 200,
      test_order: true,
    })
    expect(prev.isError).toBe(false)
    expect(prev.data.summary.store_name).toBe('麥當勞')
    expect(prev.data.summary.meal_price_est).toBe(155)
    expect(prev.data.summary.grand_total_est).toBe(155)
    expect(prev.data.summary.price_source).toBe('user_estimate')
    expect(prev.data.summary.price_unknown_warning).toBe(true)

    // 2. cancel_group two-step: preview first, then confirm=true
    const cancelPreview = await callMcp(hostToken, 'cancel_group', { post_id: mcdPostId })
    expect(cancelPreview.isError).toBe(false)
    expect(cancelPreview.data.requires_confirmation).toBe(true)
    expect(cancelPreview.data.store_name).toBe('麥當勞')

    const cancelDone = await callMcp(hostToken, 'cancel_group', { post_id: mcdPostId, confirm: true })
    expect(cancelDone.isError).toBe(false)
    expect(cancelDone.data.ok).toBe(true)
    expect(cancelDone.data.status).toBe('cancelled')

    // 3. create_request (errand / 求帶買) -> list_open_requests -> accept_request -> cancel_group
    const reqCreated = await callMcp(buyerToken, 'create_request', {
      store_name: '王哥爌肉飯',
      items: [{ name: '爌肉飯', qty: 1, price_est: 90, note: '少飯' }],
      area: '科技學院',
      budget_max: 150,
      fee_twd: 25,
      scope: 'open',
    })
    expect(reqCreated.isError).toBe(false)
    expect(reqCreated.data.kind).toBe('request')
    expect(reqCreated.data.store_name).toBe('王哥爌肉飯')
    expect(reqCreated.data.meal_price_est).toBe(90)
    const reqPostId = reqCreated.data.post_id as string

    const reqList = await callMcp(hostToken, 'list_open_requests', { query: '王哥' })
    expect(reqList.data.requests.some((r: { post_id: string; store_name: string }) => r.post_id === reqPostId && r.store_name === '王哥爌肉飯')).toBe(true)

    const accepted = await callMcp(hostToken, 'accept_request', { post_id: reqPostId, note: '20 分鐘後順路去買' })
    expect(accepted.isError).toBe(false)
    expect(accepted.data.status).toBe('offered_to_help')

    // Buyer can cancel their own errand request via cancel_group
    const cancelReq = await callMcp(buyerToken, 'cancel_group', { post_id: reqPostId, confirm: true })
    expect(cancelReq.isError).toBe(false)
    expect(cancelReq.data.status).toBe('cancelled')
  })

  it('supports McDonald’s combo workflow (create_group -> update_menu A-E -> preview_order combo_code -> cancel_group), create_store, serving-hour warning, and private errand isolation', async () => {
    const hostToken = await issueMcpTokenFor(hostCookie, 'read order host')
    const buyerToken = await issueMcpTokenFor(buyerCookie, 'read order host')
    const strangerToken = await issueMcpTokenFor(strangerCookie, 'read order host')

    const callMcp = async (token: string, name: string, args: Record<string, unknown>) => {
      const res = await call(
        '',
        'POST',
        '/mcp',
        { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } },
        { authorization: `Bearer ${token}` },
      )
      expect(res.status).toBe(200)
      const json = (await res.json()) as { result: { isError?: boolean; content: { text: string }[] } }
      return { isError: Boolean(json.result.isError), data: JSON.parse(json.result.content[0]!.text) }
    }

    // 1. create_store + update_store_menu
    const stRes = await callMcp(hostToken, 'create_store', {
      canonical_name: '麥當勞測試店',
      aliases: ['McDonalds', '老麥'],
      menu_url: 'https://www.mcdonalds.com/tw/zh-tw/full-menu.html',
      menu_items: [
        {
          name: '大麥克',
          price: 78,
          combos: [
            { code: 'A', name: '經典配餐', add_price: 70, includes: ['中薯', '38元冷/熱飲'] },
            { code: 'B', name: '清爽配餐', add_price: 75, includes: ['四季沙拉', '38元冷/熱飲'] },
            { code: 'C', name: '勁脆配餐', add_price: 89, includes: ['麥脆鷄腿', '38元冷/熱飲'] },
            { code: 'D', name: '炫冰配餐', add_price: 104, includes: ['冰炫風', '小薯', '38元冷/熱飲'] },
            { code: 'E', name: '豪吃配餐', add_price: 104, includes: ['六塊麥克鷄塊', '小薯', '38元冷/熱飲'] },
          ],
          source_url: 'https://www.mcdonalds.com/tw/zh-tw/full-menu.html',
          fetched_at: '2026-12-15T14:50:00Z',
          price_is_estimate: true,
        },
      ],
    })
    expect(stRes.isError).toBe(false)
    expect(stRes.data.ok).toBe(true)
    const storeId = stRes.data.store_id as string

    const updStore = await callMcp(hostToken, 'update_store_menu', {
      store_id: storeId,
      mode: 'append',
      menu_items: [{ name: '麥香魚', price: 52, price_is_estimate: true }],
    })
    expect(updStore.isError).toBe(false)
    expect(updStore.data.menu_item_count).toBe(2)

    // 2. Open group run without menu -> update_menu (no cancel/recreate!) with A-E combos + out-of-hours breakfast item
    const grp = await callMcp(hostToken, 'create_group', {
      store_name: '麥當勞無菜單團',
      area: '管理學院',
      cutoff_minutes: 40,
      fee_twd: 0,
      scope: 'open',
    })
    expect(grp.isError).toBe(false)
    const postId = grp.data.post_id as string

    // Compute a guaranteed out-of-hours window relative to current Taipei time
    const taipeiNow = new Date(Date.now() + 8 * 3600_000)
    const outStartH = (taipeiNow.getUTCHours() + 2) % 24
    const outEndH = (taipeiNow.getUTCHours() + 3) % 24
    const outFrom = `${String(outStartH).padStart(2, '0')}:00`
    const outTo = `${String(outEndH).padStart(2, '0')}:00`

    const updMenu = await callMcp(hostToken, 'update_menu', {
      post_id: postId,
      mode: 'replace',
      menu_items: [
        {
          name: '大麥克',
          price: 78,
          combos: [
            { code: 'A', name: '經典配餐', add_price: 70, includes: ['中薯', '38元冷/熱飲'] },
            { code: 'B', name: '清爽配餐', add_price: 75, includes: ['四季沙拉', '38元冷/熱飲'] },
            { code: 'C', name: '勁脆配餐', add_price: 89, includes: ['麥脆鷄腿', '38元冷/熱飲'] },
            { code: 'D', name: '炫冰配餐', add_price: 104, includes: ['冰炫風', '小薯', '38元冷/熱飲'] },
            { code: 'E', name: '豪吃配餐', add_price: 104, includes: ['六塊麥克鷄塊', '小薯', '38元冷/熱飲'] },
          ],
          source_url: 'https://www.mcdonalds.com/tw/zh-tw/full-menu.html',
          fetched_at: '2026-12-15T14:50:00Z',
          price_is_estimate: true,
        },
        {
          name: '豬肉滿福堡',
          price: 58,
          available_from: outFrom,
          available_to: outTo,
          price_is_estimate: true,
        },
      ],
    })
    expect(updMenu.isError).toBe(false)
    expect(updMenu.data.post_id).toBe(postId)
    expect(updMenu.data.menu_item_count).toBe(2)

    // 3. preview_order: 大麥克 + A 經典配餐 (+70) => 78 + 70 = 148, breakdown & reference price notice accurate
    const prev = await callMcp(buyerToken, 'preview_order', {
      post_id: postId,
      items: [
        { name: '大麥克', qty: 1, combo_code: 'A', addons: ['去酸黃瓜'] },
        { name: '豬肉滿福堡', qty: 1 },
      ],
      budget_max: 300,
      test_order: true,
    })
    expect(prev.isError).toBe(false)
    expect(prev.data.summary.meal_price_est).toBe(78 + 70 + 58)
    expect(prev.data.summary.grand_total_est).toBe(206)
    expect(prev.data.summary.reference_price_notice).toBe('參考價，以門市為準')
    expect(prev.data.summary.items_breakdown[0].combo.code).toBe('A')
    expect(prev.data.summary.items_breakdown[0].combo.add_price).toBe(70)
    expect(prev.data.summary.items_breakdown[0].unit_total).toBe(148)
    expect(prev.data.summary.items_breakdown[0].addons).toEqual(['去酸黃瓜'])
    expect(prev.data.summary.time_window_warnings.length).toBe(1)
    expect(prev.data.summary.time_window_warnings[0].item).toBe('豬肉滿福堡')

    // 4. Clean up via cancel_group
    const cleaned = await callMcp(hostToken, 'cancel_group', { post_id: postId, confirm: true })
    expect(cleaned.isError).toBe(false)
    expect(cleaned.data.status).toBe('cancelled')

    // 5. Private errand request: only target sees & accepts; stranger cannot see or accept
    const privReq = await callMcp(buyerToken, 'create_request', {
      store_name: '50嵐',
      items: [{ name: '四季春珍波椰', qty: 1, price_est: 50 }],
      area: '管理學院',
      fee_twd: 20,
      scope: 'private',
      target: 'host-mcp@example.com',
    })
    expect(privReq.isError).toBe(false)
    expect(privReq.data.scope).toBe('private')
    const prId = privReq.data.private_request_id as string

    // Stranger's list_open_requests does NOT leak the private request
    const strangerList = await callMcp(strangerToken, 'list_open_requests', {})
    expect(JSON.stringify(strangerList.data)).not.toContain(prId)

    // Stranger cannot accept it
    const strangerAccept = await callMcp(strangerToken, 'accept_request', { private_request_id: prId })
    expect(strangerAccept.isError).toBe(true)
    expect(strangerAccept.data.error).toBe('private_request_forbidden')

    // Host (target) sees it in private_inbox and can accept it directly into an order
    const hostList = await callMcp(hostToken, 'list_open_requests', {})
    expect(hostList.data.private_inbox.some((r: { private_request_id: string }) => r.private_request_id === prId)).toBe(true)

    const hostAccept = await callMcp(hostToken, 'accept_request', { private_request_id: prId })
    expect(hostAccept.isError).toBe(false)
    expect(hostAccept.data.status).toBe('accepted')
    expect(hostAccept.data.order_id).toBeTruthy()
  })

  it('releases capacity on cancel_my_order, allows same user to reorder (revive cancelled order), allows another buyer to claim freed slot, and returns distinct error codes', async () => {
    const hostToken = await issueMcpTokenFor(hostCookie, 'read order host')
    const buyerToken = await issueMcpTokenFor(buyerCookie, 'read order')
    const strangerToken = await issueMcpTokenFor(strangerCookie, 'read order')

    const callMcp = async (token: string, name: string, args: Record<string, unknown>) => {
      const res = await call(
        '',
        'POST',
        '/mcp',
        { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } },
        { authorization: `Bearer ${token}` },
      )
      expect(res.status).toBe(200)
      const json = (await res.json()) as { result: { isError?: boolean; content: { text: string }[] } }
      return { isError: Boolean(json.result.isError), data: JSON.parse(json.result.content[0]!.text) }
    }

    // 1. Open capacity=1 McDonald's group with combo C (+89)
    const grp = await callMcp(hostToken, 'create_group', {
      store_name: '麥當勞容量測試',
      area: '管理學院',
      cutoff_minutes: 40,
      fee_twd: 0,
      capacity: 1,
      scope: 'open',
      menu_items: [
        {
          name: '大麥克',
          price: 78,
          combos: [{ code: 'C', name: '勁脆配餐', add_price: 89, includes: ['麥脆鷄腿', '38元冷/熱飲'] }],
        },
      ],
    })
    expect(grp.isError).toBe(false)
    const postId = grp.data.post_id as string

    // 2. Buyer places initial order (single 大麥克)
    const p1 = await callMcp(buyerToken, 'preview_order', {
      post_id: postId,
      items: [{ name: '大麥克', qty: 1 }],
    })
    expect(p1.isError).toBe(false)
    const c1 = await callMcp(buyerToken, 'confirm_order', {
      confirmation_token: p1.data.confirmation_token,
    })
    expect(c1.isError).toBe(false)
    expect(c1.data.ok).toBe(true)
    const firstOrderId = c1.data.order_id as string

    // While buyer has active order:
    // - Same buyer trying to preview again -> distinct error 'already_joined'
    const dupPreview = await callMcp(buyerToken, 'preview_order', {
      post_id: postId,
      items: [{ name: '大麥克', qty: 1 }],
    })
    expect(dupPreview.isError).toBe(true)
    expect(dupPreview.data.error).toBe('already_joined')

    // - Another buyer trying to preview on full capacity=1 group -> distinct error 'capacity_full'
    const fullPreview = await callMcp(strangerToken, 'preview_order', {
      post_id: postId,
      items: [{ name: '大麥克', qty: 1 }],
    })
    expect(fullPreview.isError).toBe(true)
    expect(fullPreview.data.error).toBe('capacity_full')

    // 3. Buyer cancels order -> capacity=1 is released
    const cancelled = await callMcp(buyerToken, 'cancel_my_order', { order_id: firstOrderId })
    expect(cancelled.isError).toBe(false)
    expect(cancelled.data.status).toBe('cancelled')

    const statusAfterCancel = await callMcp(hostToken, 'get_group_status', { post_id: postId })
    expect(statusAfterCancel.data.joined_orders).toBe(0)
    expect(statusAfterCancel.data.remaining_slots).toBe(1)

    // 4. Same buyer re-orders with C 勁脆配餐 (+89) -> succeeds (revives cancelled row cleanly!)
    const p2 = await callMcp(buyerToken, 'preview_order', {
      post_id: postId,
      items: [{ name: '大麥克', qty: 1, combo_code: 'C' }],
    })
    expect(p2.isError).toBe(false)
    expect(p2.data.summary.grand_total_est).toBe(78 + 89)

    const c2 = await callMcp(buyerToken, 'confirm_order', {
      confirmation_token: p2.data.confirmation_token,
    })
    expect(c2.isError).toBe(false)
    expect(c2.data.ok).toBe(true)
    expect(c2.data.reopened).toBe(true)
    expect(c2.data.order_id).toBe(firstOrderId)
    expect(c2.data.meal_price_est).toBe(167)

    // 5. Buyer cancels again -> another user (stranger) CAN now claim the freed slot
    const cancelled2 = await callMcp(buyerToken, 'cancel_my_order', { order_id: firstOrderId })
    expect(cancelled2.isError).toBe(false)

    const p3 = await callMcp(strangerToken, 'preview_order', {
      post_id: postId,
      items: [{ name: '大麥克', qty: 1 }],
    })
    expect(p3.isError).toBe(false)
    const c3 = await callMcp(strangerToken, 'confirm_order', {
      confirmation_token: p3.data.confirmation_token,
    })
    expect(c3.isError).toBe(false)
    expect(c3.data.ok).toBe(true)

    // 6. Regression test: host progresses active order (start_buying -> arrived with pickup_location -> settle) atomically without order_events column error
    const buyingRes = await callMcp(hostToken, 'update_group_progress', {
      post_id: postId,
      action: 'start_buying',
    })
    expect(buyingRes.isError).toBe(false)
    expect(buyingRes.data.ok).toBe(true)
    expect(buyingRes.data.updated_orders).toBe(1)

    const arrivedRes = await callMcp(hostToken, 'update_group_progress', {
      post_id: postId,
      action: 'arrived',
      pickup_location: '管理學院一樓大廳',
      detail: '已抵達請來取餐',
    })
    expect(arrivedRes.isError).toBe(false)
    expect(arrivedRes.data.ok).toBe(true)
    expect(arrivedRes.data.updated_orders).toBe(1)

    const settleRes = await callMcp(hostToken, 'update_group_progress', {
      post_id: postId,
      action: 'settle',
    })
    expect(settleRes.isError).toBe(false)
    expect(settleRes.data.ok).toBe(true)
    expect(settleRes.data.settled_orders).toBe(1)
    expect(settleRes.data.post_status).toBe('closed')

    // Active orders for stranger should now be empty
    const strangerActive = await callMcp(strangerToken, 'get_my_orders', { active_only: true })
    expect(strangerActive.data.orders.some((o: { post_id: string }) => o.post_id === postId)).toBe(false)
  })

  it('supports up to 300 menu items (100 + 8 append = 108) and returns explicit menu_items_limit_exceeded error instead of silently truncating', async () => {
    const hostToken = await issueMcpTokenFor(hostCookie, 'read order host')
    const callMcp = async (name: string, args: Record<string, unknown>) => {
      const res = await call(
        '',
        'POST',
        '/mcp',
        { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } },
        { authorization: `Bearer ${hostToken}` },
      )
      expect(res.status).toBe(200)
      const json = (await res.json()) as { result: { isError?: boolean; content: { text: string }[] } }
      return { isError: Boolean(json.result.isError), data: JSON.parse(json.result.content[0]!.text) }
    }

    // 1. Create store with 100 items
    const first100 = Array.from({ length: 100 }, (_, i) => ({
      name: `快炒品項 ${i + 1}`,
      price: 100 + (i % 50),
    }))
    const created = await callMcp('create_store', {
      canonical_name: '尚好佳容量測試快炒',
      menu_items: first100,
    })
    expect(created.isError).toBe(false)
    expect(created.data.menu_item_count).toBe(100)
    const storeId = created.data.store_id as string

    // 2. Append 8 stir-fried noodles -> menu_item_count = 108
    const extra8 = [
      { name: '泡菜炒麵【豬】', price: 125 },
      { name: '泡菜炒麵【牛】', price: 135 },
      { name: '泡菜炒麵【羊】', price: 135 },
      { name: '泡菜炒麵【海鮮】', price: 140 },
      { name: '海皇XO炒麵【豬】', price: 130 },
      { name: '海皇XO炒麵【牛】', price: 135 },
      { name: '海皇XO炒麵【羊】', price: 134 },
      { name: '海皇XO炒麵【海鮮】', price: 140 },
    ]
    const appended = await callMcp('update_store_menu', {
      store_id: storeId,
      mode: 'append',
      menu_items: extra8,
    })
    expect(appended.isError).toBe(false)
    expect(appended.data.menu_item_count).toBe(108)

    // 3. Appending 200 more items (108 + 200 = 308 > 300) returns explicit error, no silent truncation
    const overflow200 = Array.from({ length: 200 }, (_, i) => ({
      name: `超出上限品項 ${i + 1}`,
      price: 90,
    }))
    const overflowRes = await callMcp('update_store_menu', {
      store_id: storeId,
      mode: 'append',
      menu_items: overflow200,
    })
    expect(overflowRes.isError).toBe(true)
    expect(overflowRes.data.error).toBe('menu_items_limit_exceeded')
    expect(overflowRes.data.max).toBe(300)
    expect(overflowRes.data.resulting_count).toBe(308)

    // Verify existing 108 items remained intact
    const menuCheck = await callMcp('get_store_menu', { store_id: storeId })
    expect(menuCheck.data.menu.length).toBe(108)

    // 4. create_store with 301 items fails explicitly before saving
    const tooMany = Array.from({ length: 301 }, (_, i) => ({ name: `品項 ${i + 1}`, price: 50 }))
    const createOverflow = await callMcp('create_store', {
      canonical_name: '超量店家',
      menu_items: tooMany,
    })
    expect(createOverflow.isError).toBe(true)
    expect(createOverflow.data.error).toBe('menu_items_limit_exceeded')
    expect(createOverflow.data.max).toBe(300)
  })

  it('aggregates order-sheet strictly by per-item qty (尚好佳 2-item order => NT$295, single-item ×3 & multi-order merge)', async () => {
    const hostToken = await issueMcpTokenFor(hostCookie, 'read order host')
    const buyerToken = await issueMcpTokenFor(buyerCookie, 'read order')
    const strangerToken = await issueMcpTokenFor(strangerCookie, 'read order')

    const callMcp = async (token: string, name: string, args: Record<string, unknown>) => {
      const res = await call(
        '',
        'POST',
        '/mcp',
        { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } },
        { authorization: `Bearer ${token}` },
      )
      expect(res.status).toBe(200)
      const json = (await res.json()) as { result: { isError?: boolean; content: { text: string }[] } }
      return { isError: Boolean(json.result.isError), data: JSON.parse(json.result.content[0]!.text) }
    }

    // 1. Open 尚好佳 group with exact menu prices
    const grp = await callMcp(hostToken, 'create_group', {
      store_name: '尚好佳採購清單測試',
      area: '管理學院',
      cutoff_minutes: 45,
      fee_twd: 0,
      capacity: 15,
      scope: 'open',
      menu_items: [
        { name: '沙茶炒麵【牛】', price: 135 },
        { name: '荷包蛋【半熟】', price: 20 },
        { name: '菜圃蛋炒飯', price: 140 },
      ],
    })
    expect(grp.isError).toBe(false)
    const postId = grp.data.post_id as string

    // 2. Host places 1 order with 2 items (each qty=1 => order.qty=2, meal_price_est=155)
    const hostPrev = await callMcp(hostToken, 'preview_order', {
      post_id: postId,
      items: [
        { name: '沙茶炒麵【牛】', qty: 1 },
        { name: '荷包蛋【半熟】', qty: 1 },
      ],
    })
    expect(hostPrev.isError).toBe(false)
    expect(hostPrev.data.summary.qty).toBe(2)
    expect(hostPrev.data.summary.meal_price_est).toBe(155)
    const hostConf = await callMcp(hostToken, 'confirm_order', {
      confirmation_token: hostPrev.data.confirmation_token,
    })
    expect(hostConf.isError).toBe(false)

    // 3. Buyer (Webber) orders 菜圃蛋炒飯 ×1 (NT$140)
    const buyerPrev = await callMcp(buyerToken, 'preview_order', {
      post_id: postId,
      items: [{ name: '菜圃蛋炒飯', qty: 1 }],
    })
    expect(buyerPrev.isError).toBe(false)
    const buyerConf = await callMcp(buyerToken, 'confirm_order', {
      confirmation_token: buyerPrev.data.confirmation_token,
    })
    expect(buyerConf.isError).toBe(false)

    // 4. Verify order-sheet: 沙茶炒麵【牛】×1 (135), 荷包蛋【半熟】×1 (20), 菜圃蛋炒飯×1 (140), total=NT$295 (NOT 450!)
    const sheetRes1 = await call(hostCookie, 'GET', `/api/posts/${postId}/order-sheet`)
    expect(sheetRes1.status).toBe(200)
    const sheet1 = (await sheetRes1.json()) as {
      total: number
      lines: { item: string; qty: number; subtotal: number }[]
    }
    const byItem1 = new Map(sheet1.lines.map((l) => [l.item, l]))
    expect(byItem1.get('沙茶炒麵【牛】')?.qty).toBe(1)
    expect(byItem1.get('沙茶炒麵【牛】')?.subtotal).toBe(135)
    expect(byItem1.get('荷包蛋【半熟】')?.qty).toBe(1)
    expect(byItem1.get('荷包蛋【半熟】')?.subtotal).toBe(20)
    expect(byItem1.get('菜圃蛋炒飯')?.qty).toBe(1)
    expect(byItem1.get('菜圃蛋炒飯')?.subtotal).toBe(140)
    expect(sheet1.total).toBe(295)

    // 5. Third buyer orders same item ×3 via MCP (item_text="沙茶炒麵【牛】 ×3", qty=3, meal_price_est=405)
    //    Must merge into 沙茶炒麵【牛】 ×4 (subtotal 540), grand total = 540 + 20 + 140 = 700
    const sPrev = await callMcp(strangerToken, 'preview_order', {
      post_id: postId,
      items: [{ name: '沙茶炒麵【牛】', qty: 3 }],
    })
    expect(sPrev.isError).toBe(false)
    expect(sPrev.data.summary.meal_price_est).toBe(405)
    const sConf = await callMcp(strangerToken, 'confirm_order', {
      confirmation_token: sPrev.data.confirmation_token,
    })
    expect(sConf.isError).toBe(false)

    const sheetRes2 = await call(hostCookie, 'GET', `/api/posts/${postId}/order-sheet`)
    expect(sheetRes2.status).toBe(200)
    const sheet2 = (await sheetRes2.json()) as {
      total: number
      lines: { item: string; qty: number; subtotal: number }[]
    }
    const byItem2 = new Map(sheet2.lines.map((l) => [l.item, l]))
    expect(byItem2.get('沙茶炒麵【牛】')?.qty).toBe(4)
    expect(byItem2.get('沙茶炒麵【牛】')?.subtotal).toBe(540)
    expect(byItem2.get('荷包蛋【半熟】')?.qty).toBe(1)
    expect(byItem2.get('荷包蛋【半熟】')?.subtotal).toBe(20)
    expect(byItem2.get('菜圃蛋炒飯')?.qty).toBe(1)
    expect(byItem2.get('菜圃蛋炒飯')?.subtotal).toBe(140)
    expect(sheet2.total).toBe(700)

    // Clean up
    await callMcp(hostToken, 'cancel_group', { post_id: postId, confirm: true })
  })
})
