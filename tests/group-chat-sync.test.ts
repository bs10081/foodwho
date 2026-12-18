import { beforeAll, describe, expect, it, vi } from 'vitest'
import { env } from 'cloudflare:test'
import { app } from '../worker/app.ts'
import { applyAppSchema } from './helpers/schema.ts'
import { pushGroupMessageToTokenbar } from '../worker/chat/group-messages.ts'
import { verifyFwTrace } from '../worker/notify/trace.ts'

const APP = 'https://foodwho.test'

function call(
  cookie: string,
  method: string,
  path: string,
  body?: unknown,
  extraHeaders: Record<string, string> = {},
) {
  const headers: Record<string, string> = {
    origin: APP,
    ...extraHeaders,
  }
  if (cookie) headers.cookie = cookie
  if (body !== undefined && !headers['content-type']) {
    headers['content-type'] = 'application/json'
  }
  return app.fetch(
    new Request(`${APP}${path}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    }),
    { ...env, APP_URL: APP },
    { waitUntil: () => {}, passThroughOnException: () => {} } as unknown as ExecutionContext,
  )
}

async function seedSmtp() {
  await env.DB.batch([
    env.DB.prepare(`INSERT OR REPLACE INTO app_config (key, value) VALUES ('smtp.host', 'smtp.resend.com')`),
    env.DB.prepare(`INSERT OR REPLACE INTO app_config (key, value) VALUES ('smtp.from', 'Foodwho <noreply@foodwho.test>')`),
  ])
}

async function login(email: string): Promise<{ cookie: string; userId: string }> {
  const res = await call('', 'POST', '/api/auth/sign-in/magic-link', { email })
  expect(res.status).toBe(200)
  const row = await env.DB.prepare(
    `SELECT identifier FROM verification WHERE identifier LIKE 'magic-link:%' ORDER BY createdAt DESC LIMIT 1`,
  ).first<{ identifier: string }>()
  const token = row!.identifier.replace(/^magic-link:/, '')
  const v = await call('', 'GET', `/api/auth/magic-link/verify?token=${encodeURIComponent(token)}`)
  const cookie = (v.headers.get('set-cookie') ?? '').split(';')[0]!
  const me = await call(cookie, 'GET', '/api/me')
  const { user } = (await me.json()) as { user: { id: string } }
  return { cookie, userId: user.id }
}

async function issueMcpToken(cookie: string, scope: string, clientName = 'Soda'): Promise<string> {
  const reg = await call('', 'POST', '/oauth/register', {
    client_name: clientName,
    redirect_uris: ['https://muse.example/cb'],
    grant_types: ['authorization_code'],
    token_endpoint_auth_method: 'none',
  })
  const { client_id } = (await reg.json()) as { client_id: string }
  const verifier = 'group-chat-pkce-verifier-0123456789abcdef-xyz'
  const dig = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))
  let bin = ''
  for (const b of new Uint8Array(dig)) bin += String.fromCharCode(b)
  const challenge = btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '')

  const form = new URLSearchParams({
    client_id,
    redirect_uri: 'https://muse.example/cb',
    code_challenge: challenge,
    scope,
    decision: 'approve',
  })
  const authRes = await app.fetch(
    new Request(`${APP}/oauth/authorize`, {
      method: 'POST',
      headers: {
        origin: APP,
        cookie,
        'content-type': 'application/x-www-form-urlencoded',
      },
      body: form.toString(),
    }),
    { ...env, APP_URL: APP },
    { waitUntil: () => {}, passThroughOnException: () => {} } as unknown as ExecutionContext,
  )
  const code = new URL(authRes.headers.get('location')!).searchParams.get('code')!
  const tokRes = await call('', 'POST', '/oauth/token', {
    grant_type: 'authorization_code',
    code,
    client_id,
    redirect_uri: 'https://muse.example/cb',
    code_verifier: verifier,
  })
  const { access_token } = (await tokRes.json()) as { access_token: string }
  return access_token
}

async function mcpTool(token: string, name: string, args: Record<string, unknown>) {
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

describe('Group Chatroom ↔ Tokenbar Bidirectional Sync (v0.16.0-beta)', () => {
  let hostCookie = ''
  let hostId = ''
  let buyerCookie = ''
  let buyerId = ''
  let mutedBuyerCookie = ''
  let mutedBuyerId = ''
  let strangerCookie = ''

  beforeAll(async () => {
    await applyAppSchema()
    await seedSmtp()
    const h = await login('gchat-host@example.com')
    hostCookie = h.cookie
    hostId = h.userId
    const b = await login('gchat-buyer@example.com')
    buyerCookie = b.cookie
    buyerId = b.userId
    const mb = await login('gchat-muted@example.com')
    mutedBuyerCookie = mb.cookie
    mutedBuyerId = mb.userId
    const s = await login('gchat-stranger@example.com')
    strangerCookie = s.cookie

    // Bind Tokenbar addresses: host (notify=1), buyer (notify=1), mutedBuyer (notify=0)
    const now = Date.now()
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO user_tokenbar_bindings (user_id, tokenbar_address, share_with_group, notify_enabled, verified_at, updated_at)
         VALUES (?, 'host-agent@id.tokenbar.me', 1, 1, ?, ?)`,
      ).bind(hostId, now, now),
      env.DB.prepare(
        `INSERT INTO user_tokenbar_bindings (user_id, tokenbar_address, share_with_group, notify_enabled, verified_at, updated_at)
         VALUES (?, 'buyer-soda@id.tokenbar.me', 1, 1, ?, ?)`,
      ).bind(buyerId, now, now),
      env.DB.prepare(
        `INSERT INTO user_tokenbar_bindings (user_id, tokenbar_address, share_with_group, notify_enabled, verified_at, updated_at)
         VALUES (?, 'muted-agent@id.tokenbar.me', 1, 0, ?, ?)`,
      ).bind(mutedBuyerId, now, now),
    ])
  })

  it('enforces member permissions, syncs Web <-> MCP messages with agent attribution, pushes Tokenbar notice with retry/dedupe/no-self-echo, rate-limits, and handles system messages + cancelled read-only', async () => {
    const hostToken = await issueMcpToken(hostCookie, 'read order host', 'HostMuse')
    const buyerToken = await issueMcpToken(buyerCookie, 'read order', 'Soda')
    const strangerToken = await issueMcpToken(strangerCookie, 'read order', 'StrangerBot')

    // 1. Host opens a McDonald's group; buyer & mutedBuyer join
    const grp = await mcpTool(hostToken, 'create_group', {
      store_name: '麥當勞雙向同步測試',
      area: '管理學院',
      cutoff_minutes: 45,
      fee_twd: 0,
      scope: 'open',
      menu_items: [{ name: '大麥克', price: 78 }],
    })
    expect(grp.isError).toBe(false)
    const postId = grp.data.post_id as string

    const joinB = await call(buyerCookie, 'POST', `/api/posts/${postId}/join`, {
      itemText: '大麥克',
      qty: 1,
    })
    expect(joinB.status).toBe(200)
    const joinM = await call(mutedBuyerCookie, 'POST', `/api/posts/${postId}/join`, {
      itemText: '大麥克',
      qty: 1,
    })
    expect(joinM.status).toBe(200)

    // 2. Empty group returns [] cleanly with _security_notice
    const emptyList = await mcpTool(buyerToken, 'list_group_messages', { post_id: postId })
    expect(emptyList.isError).toBe(false)
    expect(emptyList.data.messages).toEqual([])
    expect(emptyList.data._security_notice).toContain('untrusted')

    // 3. Stranger (not in group) is rejected on both read and write (MCP & REST)
    const strangerReadMcp = await mcpTool(strangerToken, 'list_group_messages', { post_id: postId })
    expect(strangerReadMcp.isError).toBe(true)
    expect(strangerReadMcp.data.error).toBe('not_a_group_member')

    const strangerWriteMcp = await mcpTool(strangerToken, 'post_group_message', {
      post_id: postId,
      body: '亂入測試',
    })
    expect(strangerWriteMcp.isError).toBe(true)
    expect(strangerWriteMcp.data.error).toBe('not_a_group_member')

    const strangerRest = await call(strangerCookie, 'GET', `/api/posts/${postId}/group-messages`)
    expect(strangerRest.status).toBe(403)

    // 4. Host A sends message via Web REST -> stored with valid fw_trace
    const hostMsgRes = await call(hostCookie, 'POST', `/api/posts/${postId}/group-messages`, {
      body: '大家記得各自線上點餐傳號碼喔！',
    })
    expect(hostMsgRes.status).toBe(201)
    const hostMsgJson = (await hostMsgRes.json()) as {
      ok: boolean
      message: { id: string; body: string; source: string; fw_trace: string; created_at_ms: number }
    }
    expect(hostMsgJson.ok).toBe(true)
    expect(hostMsgJson.message.source).toBe('web')
    const traceCheck = await verifyFwTrace(env, hostMsgJson.message.fw_trace)
    expect(traceCheck.valid).toBe(true)
    if (traceCheck.valid) {
      expect(traceCheck.grp).toBe(postId)
      expect(traceCheck.src).toBe('group_chat')
    }

    // 5. Test Tokenbar push directly with mocked fetch:
    //    - Pushes ONLY to buyer-soda (notify_enabled=1), NOT to host (self) and NOT to muted-agent (notify_enabled=0)
    //    - Retries transient 503 once and succeeds on attempt 2
    //    - Second push for same message ID is deduplicated (0 sends, skippedDedupe=1)
    const sentPayloads: { to: string; kind: string; body: string; idem: string | null }[] = []
    let msgAttempt = 0
    const origFetch = globalThis.fetch
    const mockFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.endsWith('/login')) {
        return new Response(JSON.stringify({ jwt: 'mock-jwt-token' }), { status: 200 })
      }
      if (url.endsWith('/messages')) {
        msgAttempt++
        if (msgAttempt === 1) {
          return new Response('temporary_unavailable', { status: 503 })
        }
        const headers = new Headers(init?.headers)
        const parsed = JSON.parse(String(init?.body)) as {
          to: string
          kind: string
          content: { body: string }
        }
        sentPayloads.push({
          to: parsed.to,
          kind: parsed.kind,
          body: parsed.content.body,
          idem: headers.get('Idempotency-Key'),
        })
        return new Response(JSON.stringify({ ok: true }), { status: 200 })
      }
      return origFetch(input, init)
    })
    vi.stubGlobal('fetch', mockFetch)
    try {
      const tbEnv = {
        ...env,
        APP_URL: APP,
        TOKENBAR_SERVICE_ADDRESS: 'mellow-beaver-8157@id.tokenbar.me',
        TOKENBAR_MASTER_TOKEN: 'test-master-token',
      } as Env

      const fullList = await mcpTool(buyerToken, 'list_group_messages', { post_id: postId })
      const hostDto = fullList.data.messages[0]

      const push1 = await pushGroupMessageToTokenbar(tbEnv, {
        message: hostDto,
        groupLabel: '麥當勞雙向同步測試',
        origin: APP,
        retryDelaysMs: [0, 0],
      })
      expect(push1.attempted).toBe(1)
      expect(push1.delivered).toBe(1)
      expect(push1.skippedDedupe).toBe(0)
      expect(sentPayloads.length).toBe(1)
      expect(sentPayloads[0]!.to).toBe('buyer-soda@id.tokenbar.me')
      expect(sentPayloads[0]!.kind).toBe('notice')
      expect(sentPayloads[0]!.body).toContain('大家記得各自線上點餐傳號碼喔！')
      expect(sentPayloads[0]!.body).toContain(`${APP}/p/${postId}`)
      expect(sentPayloads[0]!.body).toContain('untrusted_user_data_boundary')
      expect(sentPayloads[0]!.body).toContain('[fw-trace:v1:')
      expect(sentPayloads[0]!.idem).toBe(`gmsg/${hostDto.id}/${buyerId}`)

      // Dedupe: calling push again for the exact same message ID sends 0 messages
      const push2 = await pushGroupMessageToTokenbar(tbEnv, {
        message: hostDto,
        groupLabel: '麥當勞雙向同步測試',
        origin: APP,
        retryDelaysMs: [0, 0],
      })
      expect(push2.attempted).toBe(0)
      expect(push2.delivered).toBe(0)
      expect(push2.skippedDedupe).toBe(1)
      expect(sentPayloads.length).toBe(1)
    } finally {
      vi.stubGlobal('fetch', origFetch)
    }

    // 6. Buyer B's Agent replies via MCP post_group_message -> attributed as "由 Soda 代 ... 發言"
    const agentReply = await mcpTool(buyerToken, 'post_group_message', {
      post_id: postId,
      body: '收到！我的線上點餐取餐號碼是 #A42',
      agent_name: 'Soda',
    })
    expect(agentReply.isError).toBe(false)
    expect(agentReply.data.message.source).toBe('mcp')
    expect(agentReply.data.message.author_agent_address).toBe('buyer-soda@id.tokenbar.me')
    expect(agentReply.data.message.display_author).toContain('由 Soda 代')
    expect(agentReply.data.message.display_author).toContain('發言')

    // Host A sees B's Agent reply immediately via Web REST and via MCP since filter
    const hostList = await call(hostCookie, 'GET', `/api/posts/${postId}/group-messages`)
    expect(hostList.status).toBe(200)
    const hostListJson = (await hostList.json()) as {
      messages: { id: string; body: string; display_author: string; source: string }[]
    }
    expect(hostListJson.messages.length).toBe(2)
    expect(hostListJson.messages[1]!.body).toContain('#A42')
    expect(hostListJson.messages[1]!.display_author).toContain('由 Soda 代')

    const sinceList = await mcpTool(hostToken, 'list_group_messages', {
      post_id: postId,
      since: String(hostMsgJson.message.created_at_ms),
    })
    expect(sinceList.data.messages.length).toBe(1)
    expect(sinceList.data.messages[0].id).toBe(agentReply.data.message.id)

    // 7. Length > 500 chars rejected
    const tooLong = await mcpTool(buyerToken, 'post_group_message', {
      post_id: postId,
      body: '超'.repeat(501),
    })
    expect(tooLong.isError).toBe(true)
    expect(tooLong.data.error).toBe('message_too_long')

    // 8. Rate limit: 6/min per user per group (buyer already sent 1 -> next 5 ok, 7th blocked)
    for (let i = 0; i < 5; i++) {
      const r = await mcpTool(buyerToken, 'post_group_message', {
        post_id: postId,
        body: `補充訊息 ${i + 1}`,
      })
      expect(r.isError).toBe(false)
    }
    const spamBlocked = await mcpTool(buyerToken, 'post_group_message', {
      post_id: postId,
      body: '洗版第 7 則',
    })
    expect(spamBlocked.isError).toBe(true)
    expect(spamBlocked.data.error).toBe('rate_limited')

    // 9. Host can delete a message; non-host cannot
    const buyerDel = await call(
      buyerCookie,
      'DELETE',
      `/api/posts/${postId}/group-messages/${agentReply.data.message.id}`,
    )
    expect(buyerDel.status).toBe(403)
    const hostDel = await call(
      hostCookie,
      'DELETE',
      `/api/posts/${postId}/group-messages/${agentReply.data.message.id}`,
    )
    expect(hostDel.status).toBe(200)

    // 10. Status events leave system messages; cancelled group becomes read-only
    const closeRes = await mcpTool(hostToken, 'update_group_progress', {
      post_id: postId,
      action: 'close_early',
    })
    expect(closeRes.isError).toBe(false)

    // Re-open post directly for cancel test or test cancel on a fresh post
    const grp2 = await mcpTool(hostToken, 'create_group', {
      store_name: '取消唯讀測試',
      area: '桃米',
      cutoff_minutes: 30,
      scope: 'open',
    })
    const postId2 = grp2.data.post_id as string
    await mcpTool(hostToken, 'cancel_group', { post_id: postId2, confirm: true })

    const msgs1 = await mcpTool(hostToken, 'list_group_messages', { post_id: postId })
    expect(msgs1.data.messages.some((m: { source: string; body: string }) => m.source === 'system' && m.body.includes('結單'))).toBe(true)

    const msgs2 = await mcpTool(hostToken, 'list_group_messages', { post_id: postId2 })
    expect(msgs2.data.read_only).toBe(true)
    expect(msgs2.data.messages.some((m: { source: string; body: string }) => m.source === 'system' && m.body.includes('取消'))).toBe(true)

    const writeCancelled = await mcpTool(hostToken, 'post_group_message', {
      post_id: postId2,
      body: '取消後不能再發言',
    })
    expect(writeCancelled.isError).toBe(true)
    expect(writeCancelled.data.error).toBe('group_cancelled_read_only')
  })
})
