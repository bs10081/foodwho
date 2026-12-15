import { Hono } from 'hono'
import { z } from 'zod'
import type { AppEnv } from '../app.ts'
import { getSessionUser, requireUser } from '../auth/session.ts'

const ALLOWED_SCOPES = new Set(['read', 'order', 'host'])
const CODE_TTL_MS = 5 * 60 * 1000
const TOKEN_TTL_MS = 30 * 24 * 60 * 60 * 1000

async function sha256Hex(input: string): Promise<string> {
  const bytes = new TextEncoder().encode(input)
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

async function pkceS256(verifier: string): Promise<string> {
  const bytes = new TextEncoder().encode(verifier)
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  let bin = ''
  for (const b of new Uint8Array(digest)) bin += String.fromCharCode(b)
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '')
}

function randomToken(bytes = 24): string {
  const buf = new Uint8Array(bytes)
  crypto.getRandomValues(buf)
  let bin = ''
  for (const b of buf) bin += String.fromCharCode(b)
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '')
}

function appOrigin(env: Env, reqUrl: string): string {
  const configured = env.APP_URL?.trim().replace(/\/+$/, '')
  if (configured) return configured
  const u = new URL(reqUrl)
  return `${u.protocol}//${u.host}`
}

function isValidRedirectUri(uri: string): boolean {
  try {
    const u = new URL(uri)
    if (u.protocol === 'https:') return true
    if (u.protocol === 'http:' && (u.hostname === 'localhost' || u.hostname === '127.0.0.1')) {
      return true
    }
    // Allow custom desktop/mobile app callback schemes (e.g. muse://, claude://)
    if (/^[a-z][a-z0-9+.-]*:$/.test(u.protocol) && u.protocol !== 'javascript:' && u.protocol !== 'data:') {
      return true
    }
    return false
  } catch {
    return false
  }
}

function normalizeScope(raw: string | undefined): string {
  const parts = (raw ?? 'read order')
    .split(/\s+/)
    .map((s) => s.trim())
    .filter((s) => ALLOWED_SCOPES.has(s))
  if (parts.length === 0) return 'read'
  return Array.from(new Set(parts)).join(' ')
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

export type VerifiedMcpToken = {
  userId: string
  userName: string
  userEmail: string
  scopes: Set<string>
  clientId: string
  tokenHash: string
}

export async function verifyMcpBearer(
  env: Env,
  authHeader: string | undefined | null,
): Promise<VerifiedMcpToken | null> {
  if (!authHeader || !authHeader.startsWith('Bearer ')) return null
  const raw = authHeader.slice(7).trim()
  if (!raw || raw.length < 16) return null
  const hash = await sha256Hex(raw)
  const now = Date.now()
  const row = await env.DB.prepare(
    `SELECT t.token_hash, t.client_id, t.user_id, t.scope, t.expires_at, t.revoked_at,
            u.name AS user_name, u.email AS user_email
       FROM mcp_oauth_tokens t
       JOIN user u ON u.id = t.user_id
      WHERE t.token_hash = ?`,
  )
    .bind(hash)
    .first<{
      token_hash: string
      client_id: string
      user_id: string
      scope: string
      expires_at: number
      revoked_at: number | null
      user_name: string
      user_email: string
    }>()

  if (!row || row.revoked_at != null || row.expires_at <= now) return null

  // Best-effort last_used_at update (non-blocking if it fails)
  await env.DB.prepare('UPDATE mcp_oauth_tokens SET last_used_at = ? WHERE token_hash = ?')
    .bind(now, hash)
    .run()
    .catch(() => {})

  return {
    userId: row.user_id,
    userName: row.user_name,
    userEmail: row.user_email,
    scopes: new Set(row.scope.split(/\s+/).filter(Boolean)),
    clientId: row.client_id,
    tokenHash: row.token_hash,
  }
}

export const mcpOauth = new Hono<AppEnv>()

/** RFC 9728: OAuth 2.0 Protected Resource Metadata for Remote MCP discovery */
mcpOauth.get('/.well-known/oauth-protected-resource', (c) => {
  const origin = appOrigin(c.env, c.req.url)
  return c.json({
    resource: `${origin}/mcp`,
    authorization_servers: [origin],
    scopes_supported: ['read', 'order', 'host'],
    bearer_methods_supported: ['header'],
  })
})

/** RFC 8414: OAuth 2.0 Authorization Server Metadata */
mcpOauth.get('/.well-known/oauth-authorization-server', (c) => {
  const origin = appOrigin(c.env, c.req.url)
  return c.json({
    issuer: origin,
    authorization_endpoint: `${origin}/oauth/authorize`,
    token_endpoint: `${origin}/oauth/token`,
    registration_endpoint: `${origin}/oauth/register`,
    response_types_supported: ['code'],
    grant_types_supported: ['authorization_code'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none'],
    scopes_supported: ['read', 'order', 'host'],
  })
})

const registerSchema = z.object({
  client_name: z.string().trim().min(1).max(120).optional(),
  redirect_uris: z.array(z.string().trim().min(1).max(500)).min(1).max(10),
})

/** RFC 7591: Dynamic Client Registration (open to Muse / Claude / ChatGPT / custom MCP clients) */
mcpOauth.post('/oauth/register', async (c) => {
  const ip = c.req.raw.headers.get('cf-connecting-ip') ?? 'local'
  const hourBucket = Math.floor(Date.now() / 3_600_000)
  const rl = await c.env.DB.prepare(
    `INSERT INTO rate_limit_bucket (id, count, updated_at) VALUES (?, 1, ?)
     ON CONFLICT (id) DO UPDATE SET count = count + 1, updated_at = excluded.updated_at
     RETURNING count`,
  )
    .bind(`mcp:dcr:${ip}:${hourBucket}`, Date.now())
    .first<{ count: number }>()
  if (Number(rl?.count ?? 1) > 20) {
    return c.json({ error: 'rate_limited' }, 429)
  }

  const parsed = registerSchema.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) {
    return c.json({ error: 'invalid_client_metadata' }, 400)
  }
  const validUris = parsed.data.redirect_uris.filter(isValidRedirectUri)
  if (validUris.length !== parsed.data.redirect_uris.length) {
    return c.json({ error: 'invalid_redirect_uri' }, 400)
  }
  const clientId = `fwc_${randomToken(12)}`
  const now = Date.now()
  await c.env.DB.prepare(
    `INSERT INTO mcp_oauth_clients (client_id, client_name, redirect_uris_json, created_at)
     VALUES (?, ?, ?, ?)`,
  )
    .bind(clientId, parsed.data.client_name ?? 'AI Agent', JSON.stringify(validUris), now)
    .run()

  return c.json(
    {
      client_id: clientId,
      client_name: parsed.data.client_name ?? 'AI Agent',
      redirect_uris: validUris,
      grant_types: ['authorization_code'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
    },
    201,
  )
})

/** OAuth 2.1 Authorization Consent Page (reuses Foodwho's existing magic-link / Telegram session) */
mcpOauth.get('/oauth/authorize', async (c) => {
  const clientId = c.req.query('client_id')?.trim() ?? ''
  const redirectUri = c.req.query('redirect_uri')?.trim() ?? ''
  const responseType = c.req.query('response_type')?.trim() ?? ''
  const codeChallenge = c.req.query('code_challenge')?.trim() ?? ''
  const codeChallengeMethod = c.req.query('code_challenge_method')?.trim() ?? 'S256'
  const state = c.req.query('state') ?? ''
  const scope = normalizeScope(c.req.query('scope'))

  if (!clientId || !redirectUri || responseType !== 'code' || !codeChallenge || codeChallengeMethod !== 'S256') {
    return c.text('Invalid OAuth 2.1 authorization request (PKCE S256 required).', 400)
  }

  const client = await c.env.DB.prepare(
    'SELECT client_id, client_name, redirect_uris_json FROM mcp_oauth_clients WHERE client_id = ?',
  )
    .bind(clientId)
    .first<{ client_id: string; client_name: string | null; redirect_uris_json: string }>()
  if (!client) return c.text('Unknown client_id.', 400)

  let allowedUris: string[] = []
  try {
    allowedUris = JSON.parse(client.redirect_uris_json) as string[]
  } catch {
    allowedUris = []
  }
  if (!allowedUris.includes(redirectUri)) {
    return c.text('redirect_uri is not registered for this client.', 400)
  }

  const sess = await getSessionUser(c.env, c.req.raw.headers)
  if (!sess?.user) {
    const reqUrl = new URL(c.req.url)
    const nextPath = `${reqUrl.pathname}${reqUrl.search}`
    return c.redirect(`/login?next=${encodeURIComponent(nextPath)}`, 302)
  }
  const user = sess.user

  const scopeLabels: Record<string, string> = {
    read: '查詢店家、菜單、進行中的順路團與你的訂單狀態',
    order: '預覽並經確認後送出、修改或取消你的跟團訂單（不含金流付款）',
    host: '以團主身分更新你發起之順路團進度',
  }
  const scopesHtml = scope
    .split(' ')
    .map((s) => `<li><strong>${escapeHtml(s)}</strong>：${escapeHtml(scopeLabels[s] ?? s)}</li>`)
    .join('')

  const html = `<!doctype html>
<html lang="zh-TW">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>授權 AI 助理存取 Foodwho</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, "PingFang TC", sans-serif; background: #faf8f5; color: #1c1917; margin: 0; padding: 24px; display: flex; min-height: 100vh; align-items: center; justify-content: center; }
    .card { background: #fff; border: 1px solid #e7e5e4; border-radius: 24px; padding: 28px; max-width: 420px; width: 100%; box-shadow: 0 8px 24px rgba(0,0,0,.06); }
    h1 { font-size: 18px; margin: 0 0 8px; }
    p { font-size: 13px; color: #57534e; line-height: 1.6; margin: 0 0 14px; }
    ul { font-size: 13px; color: #292524; padding-left: 18px; margin: 0 0 18px; line-height: 1.7; }
    .badge { display: inline-block; background: #ffedd5; color: #9a3412; font-size: 11px; font-weight: 700; padding: 3px 10px; border-radius: 999px; margin-bottom: 10px; }
    .actions { display: flex; gap: 10px; }
    button { flex: 1; padding: 11px 14px; border-radius: 14px; font-size: 13px; font-weight: 700; cursor: pointer; border: none; }
    .approve { background: #ea580c; color: #fff; }
    .deny { background: #f5f5f4; color: #57534e; border: 1px solid #e7e5e4; }
    .note { margin-top: 14px; font-size: 11.5px; color: #78716c; }
  </style>
</head>
<body>
  <div class="card">
    <span class="badge">Foodwho MCP OAuth 2.1</span>
    <h1>授權「${escapeHtml(client.client_name ?? 'AI 助理')}」存取你的帳號？</h1>
    <p>登入身分：<strong>${escapeHtml(user.name)}</strong>（${escapeHtml(user.email)}）</p>
    <p>回呼目標：<code>${escapeHtml(new URL(redirectUri).origin)}</code></p>
    <ul>${scopesHtml}</ul>
    <form method="POST" action="/oauth/authorize" class="actions">
      <input type="hidden" name="client_id" value="${escapeHtml(clientId)}" />
      <input type="hidden" name="redirect_uri" value="${escapeHtml(redirectUri)}" />
      <input type="hidden" name="code_challenge" value="${escapeHtml(codeChallenge)}" />
      <input type="hidden" name="scope" value="${escapeHtml(scope)}" />
      <input type="hidden" name="state" value="${escapeHtml(state)}" />
      <button type="submit" name="decision" value="deny" class="deny">取消</button>
      <button type="submit" name="decision" value="approve" class="approve">同意授權</button>
    </form>
    <p class="note">你可以隨時在 Foodwho「設定」頁撤銷此 AI 助理的授權。MCP 權杖不包含金流與收款密碼。</p>
  </div>
</body>
</html>`

  return c.html(html)
})

mcpOauth.post('/oauth/authorize', async (c) => {
  const sess = await getSessionUser(c.env, c.req.raw.headers)
  if (!sess?.user) return c.text('Authentication required.', 401)
  const user = sess.user

  const form = await c.req.parseBody()
  const clientId = String(form.client_id ?? '').trim()
  const redirectUri = String(form.redirect_uri ?? '').trim()
  const codeChallenge = String(form.code_challenge ?? '').trim()
  const scope = normalizeScope(String(form.scope ?? ''))
  const state = String(form.state ?? '')
  const decision = String(form.decision ?? '')

  const client = await c.env.DB.prepare(
    'SELECT client_id, redirect_uris_json FROM mcp_oauth_clients WHERE client_id = ?',
  )
    .bind(clientId)
    .first<{ client_id: string; redirect_uris_json: string }>()
  if (!client) return c.text('Unknown client_id.', 400)
  const allowedUris = JSON.parse(client.redirect_uris_json) as string[]
  if (!allowedUris.includes(redirectUri)) return c.text('Invalid redirect_uri.', 400)

  const target = new URL(redirectUri)
  if (decision !== 'approve') {
    target.searchParams.set('error', 'access_denied')
    if (state) target.searchParams.set('state', state)
    return c.redirect(target.toString(), 302)
  }

  const code = randomToken(24)
  const codeHash = await sha256Hex(code)
  await c.env.DB.prepare(
    `INSERT INTO mcp_oauth_codes (code_hash, client_id, user_id, redirect_uri, scope, code_challenge, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(codeHash, clientId, user.id, redirectUri, scope, codeChallenge, Date.now() + CODE_TTL_MS)
    .run()

  target.searchParams.set('code', code)
  if (state) target.searchParams.set('state', state)
  return c.redirect(target.toString(), 302)
})

/** OAuth 2.1 Token Exchange (PKCE S256 verification) */
mcpOauth.post('/oauth/token', async (c) => {
  let body: Record<string, string> = {}
  const ct = c.req.header('content-type') ?? ''
  if (ct.includes('application/json')) {
    body = (await c.req.json().catch(() => ({}))) as Record<string, string>
  } else {
    const parsed = await c.req.parseBody()
    for (const [k, v] of Object.entries(parsed)) {
      if (typeof v === 'string') body[k] = v
    }
  }

  if (body.grant_type !== 'authorization_code') {
    return c.json({ error: 'unsupported_grant_type' }, 400)
  }
  const code = (body.code ?? '').trim()
  const clientId = (body.client_id ?? '').trim()
  const redirectUri = (body.redirect_uri ?? '').trim()
  const codeVerifier = (body.code_verifier ?? '').trim()
  if (!code || !clientId || !redirectUri || !codeVerifier) {
    return c.json({ error: 'invalid_request' }, 400)
  }

  const codeHash = await sha256Hex(code)
  const row = await c.env.DB.prepare(
    `SELECT code_hash, client_id, user_id, redirect_uri, scope, code_challenge, expires_at, used_at
       FROM mcp_oauth_codes
      WHERE code_hash = ?`,
  )
    .bind(codeHash)
    .first<{
      code_hash: string
      client_id: string
      user_id: string
      redirect_uri: string
      scope: string
      code_challenge: string
      expires_at: number
      used_at: number | null
    }>()

  const now = Date.now()
  if (
    !row ||
    row.used_at != null ||
    row.expires_at <= now ||
    row.client_id !== clientId ||
    row.redirect_uri !== redirectUri
  ) {
    return c.json({ error: 'invalid_grant' }, 400)
  }

  const computed = await pkceS256(codeVerifier)
  if (computed !== row.code_challenge) {
    return c.json({ error: 'invalid_grant', error_description: 'PKCE verification failed' }, 400)
  }

  // Mark code used atomically
  const consumed = await c.env.DB.prepare(
    'UPDATE mcp_oauth_codes SET used_at = ? WHERE code_hash = ? AND used_at IS NULL',
  )
    .bind(now, codeHash)
    .run()
  if ((consumed.meta.changes ?? 0) === 0) {
    return c.json({ error: 'invalid_grant' }, 400)
  }

  const accessToken = `fwm_${randomToken(32)}`
  const tokenHash = await sha256Hex(accessToken)
  await c.env.DB.prepare(
    `INSERT INTO mcp_oauth_tokens (token_hash, client_id, user_id, scope, expires_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  )
    .bind(tokenHash, clientId, row.user_id, row.scope, now + TOKEN_TTL_MS, now)
    .run()

  return c.json({
    access_token: accessToken,
    token_type: 'Bearer',
    expires_in: Math.floor(TOKEN_TTL_MS / 1000),
    scope: row.scope,
  })
})

/** Authenticated user management endpoints: list & revoke MCP tokens from Settings */
export const mcpTokensApi = new Hono<AppEnv>()
mcpTokensApi.use('*', requireUser)

mcpTokensApi.get('/', async (c) => {
  const user = c.get('user')
  const rows = await c.env.DB.prepare(
    `SELECT t.token_hash, t.client_id, COALESCE(cl.client_name, 'AI Agent') AS client_name,
            t.scope, t.created_at, t.last_used_at, t.expires_at
       FROM mcp_oauth_tokens t
       LEFT JOIN mcp_oauth_clients cl ON cl.client_id = t.client_id
      WHERE t.user_id = ? AND t.revoked_at IS NULL AND t.expires_at > ?
      ORDER BY t.created_at DESC`,
  )
    .bind(user.id, Date.now())
    .all()
  return c.json({
    tokens: (rows.results ?? []).map((r) => ({
      id: String(r.token_hash).slice(0, 16),
      clientName: r.client_name,
      scope: r.scope,
      createdAt: r.created_at,
      lastUsedAt: r.last_used_at,
      expiresAt: r.expires_at,
    })),
  })
})

mcpTokensApi.delete('/:prefix', async (c) => {
  const user = c.get('user')
  const prefix = (c.req.param('prefix') ?? '').trim()
  if (prefix.length < 8) return c.json({ error: 'invalid_id' }, 400)
  await c.env.DB.prepare(
    `UPDATE mcp_oauth_tokens
        SET revoked_at = ?
      WHERE user_id = ? AND substr(token_hash, 1, 16) = ? AND revoked_at IS NULL`,
  )
    .bind(Date.now(), user.id, prefix)
    .run()
  return c.json({ ok: true })
})
