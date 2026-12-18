import { Hono } from 'hono'
import { z } from 'zod'
import type { AppEnv } from '../app.ts'
import { requireAdmin, requireUser } from '../auth/session.ts'
import {
  isTokenbarConfigured,
  sendTokenbarMessage,
  verifyTokenbarWebhookSignature,
} from '../notify/tokenbar.ts'
import { signFwTrace, verifyFwTrace } from '../notify/trace.ts'
import { createGroupMessage } from '../chat/group-messages.ts'

const BIND_CODE_TTL_MS = 15 * 60 * 1000 // 15 minutes
const BIND_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'

function generateBindCode(): string {
  const buf = new Uint8Array(6)
  crypto.getRandomValues(buf)
  let suffix = ''
  for (const b of buf) suffix += BIND_CODE_ALPHABET[b % BIND_CODE_ALPHABET.length]
  return `FW-${suffix}`
}

export const tokenbarRoutes = new Hono<AppEnv>()

/** Authenticated: get current user's Tokenbar binding state + official Foodwho address */
tokenbarRoutes.get('/me', requireUser, async (c) => {
  const user = c.get('user')
  const binding = await c.env.DB.prepare(
    `SELECT tokenbar_address, share_with_group, notify_enabled, verified_at, updated_at
       FROM user_tokenbar_bindings
      WHERE user_id = ?`,
  )
    .bind(user.id)
    .first<{
      tokenbar_address: string
      share_with_group: number
      notify_enabled: number
      verified_at: number
      updated_at: number
    }>()
    .catch(() => null)

  return c.json({
    configured: isTokenbarConfigured(c.env),
    serviceAddress: c.env.TOKENBAR_SERVICE_ADDRESS?.trim() || 'foodwho@id.tokenbar.me',
    binding: binding
      ? {
          address: binding.tokenbar_address,
          shareWithGroup: Boolean(binding.share_with_group),
          notifyEnabled: Boolean(binding.notify_enabled),
          verifiedAt: binding.verified_at,
        }
      : null,
  })
})

const bindCodeReqSchema = z.object({
  shareWithGroup: z.boolean().optional(),
})

/** Authenticated: issue a 15-minute one-time bind code to embed in the Muse 1-click Prompt */
tokenbarRoutes.post('/bind-code', requireUser, async (c) => {
  const user = c.get('user')
  const now = Date.now()
  const hourBucket = Math.floor(now / 3_600_000)
  const rl = await c.env.DB.prepare(
    `INSERT INTO rate_limit_bucket (id, count, updated_at) VALUES (?, 1, ?)
     ON CONFLICT (id) DO UPDATE SET count = count + 1, updated_at = excluded.updated_at
     RETURNING count`,
  )
    .bind(`tb:bind:${user.id}:${hourBucket}`, now)
    .first<{ count: number }>()
  if (Number(rl?.count ?? 1) > 10) {
    return c.json({ error: 'rate_limited' }, 429)
  }

  const parsed = bindCodeReqSchema.safeParse(await c.req.json().catch(() => ({})))
  const shareWithGroup = parsed.success && parsed.data.shareWithGroup ? 1 : 0
  const code = generateBindCode()
  const expiresAt = now + BIND_CODE_TTL_MS

  await c.env.DB.prepare(
    `INSERT INTO tokenbar_bind_codes (code, user_id, share_with_group, expires_at, created_at)
     VALUES (?, ?, ?, ?, ?)`,
  )
    .bind(code, user.id, shareWithGroup, expiresAt, now)
    .run()

  const serviceAddress = c.env.TOKENBAR_SERVICE_ADDRESS?.trim() || 'foodwho@id.tokenbar.me'
  const bindTrace = await signFwTrace(c.env, { grp: 'none', src: 'bind' })
  return c.json({ code, expiresAt, serviceAddress, bindTrace })
})

/** Public: verify a Foodwho Tokenbar trace tag (fw-trace:v1) so any receiving Agent can confirm authenticity */
tokenbarRoutes.get('/trace/verify', async (c) => {
  const tag = c.req.query('tag')?.trim() || c.req.query('text')?.trim() || ''
  if (!tag) return c.json({ valid: false, reason: 'invalid_format' }, 400)
  const result = await verifyFwTrace(c.env, tag)
  return c.json(result)
})

tokenbarRoutes.post('/trace/verify', async (c) => {
  const body = (await c.req.json().catch(() => null)) as { tag?: unknown; text?: unknown } | null
  const input =
    typeof body?.tag === 'string'
      ? body.tag.trim()
      : typeof body?.text === 'string'
        ? body.text.trim()
        : ''
  if (!input) return c.json({ valid: false, reason: 'invalid_format' }, 400)
  const result = await verifyFwTrace(c.env, input)
  return c.json(result)
})

const updatePrefsSchema = z.object({
  shareWithGroup: z.boolean().optional(),
  notifyEnabled: z.boolean().optional(),
})

/** Authenticated: update group-sharing or notification preferences */
tokenbarRoutes.patch('/me', requireUser, async (c) => {
  const user = c.get('user')
  const parsed = updatePrefsSchema.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return c.json({ error: 'invalid_body' }, 400)

  const existing = await c.env.DB.prepare(
    'SELECT share_with_group, notify_enabled FROM user_tokenbar_bindings WHERE user_id = ?',
  )
    .bind(user.id)
    .first<{ share_with_group: number; notify_enabled: number }>()
  if (!existing) return c.json({ error: 'not_bound' }, 404)

  const nextShare =
    parsed.data.shareWithGroup === undefined
      ? existing.share_with_group
      : parsed.data.shareWithGroup
        ? 1
        : 0
  const nextNotify =
    parsed.data.notifyEnabled === undefined
      ? existing.notify_enabled
      : parsed.data.notifyEnabled
        ? 1
        : 0

  await c.env.DB.prepare(
    `UPDATE user_tokenbar_bindings
        SET share_with_group = ?, notify_enabled = ?, updated_at = ?
      WHERE user_id = ?`,
  )
    .bind(nextShare, nextNotify, Date.now(), user.id)
    .run()

  return c.json({ ok: true, shareWithGroup: Boolean(nextShare), notifyEnabled: Boolean(nextNotify) })
})

/** Authenticated: unbind Tokenbar address */
tokenbarRoutes.delete('/me', requireUser, async (c) => {
  const user = c.get('user')
  await c.env.DB.prepare('DELETE FROM user_tokenbar_bindings WHERE user_id = ?').bind(user.id).run()
  return c.json({ ok: true })
})

/**
 * W3C WebSub §5.3 verification handshake required by Tokenbar when setting `webhook_url`.
 * Verifies `hub.mode === 'subscribe'` and `hub.topic === TOKENBAR_SERVICE_ADDRESS`,
 * then echoes `hub.challenge` as plain text (200).
 */
tokenbarRoutes.get('/webhook', (c) => {
  const mode = c.req.query('hub.mode')
  const topic = (c.req.query('hub.topic') ?? '').trim().toLowerCase()
  const challenge = c.req.query('hub.challenge') ?? ''
  const expected = (c.env.TOKENBAR_SERVICE_ADDRESS ?? '').trim().toLowerCase()

  if (
    mode !== 'subscribe' ||
    !expected ||
    topic !== expected ||
    !/^[A-Za-z0-9_-]{1,256}$/.test(challenge)
  ) {
    return c.text('verification_failed', 403)
  }
  return c.text(challenge, 200, { 'Content-Type': 'text/plain; charset=utf-8' })
})

/**
 * Signed Tokenbar Webhook (configured via PATCH https://tokenbar.me/me/communication-preferences).
 * Receives one-time `FW-XXXXXX` bind codes sent by users' Muse agents, atomically binds
 * `from` -> `user_id`, and replies with a `kind: "notice"` confirmation receipt.
 */
tokenbarRoutes.post('/webhook', async (c) => {
  const rawBody = await c.req.text()
  const sig =
    c.req.header('x-tokenbar-signature') ??
    c.req.header('tokenbar-signature') ??
    c.req.header('x-hub-signature-256')
  const okSig = await verifyTokenbarWebhookSignature(c.env.TOKENBAR_WEBHOOK_SECRET, rawBody, sig)
  if (!okSig) return c.json({ error: 'invalid_signature' }, 401)

  let payload: {
    message?: { id?: string; from?: string; body?: string; kind?: string; posted_at?: string }
    id?: string
    from?: string
    body?: string
    kind?: string
    posted_at?: string
  }
  try {
    payload = JSON.parse(rawBody) as typeof payload
  } catch {
    return c.json({ error: 'invalid_json' }, 400)
  }

  const msg = payload.message ?? payload
  const msgId = typeof msg.id === 'string' ? msg.id.trim() : ''
  const sender = typeof msg.from === 'string' ? msg.from.trim().toLowerCase() : ''
  const body = typeof msg.body === 'string' ? msg.body : ''
  const kind = typeof msg.kind === 'string' ? msg.kind : 'message'

  // Reject stale replay payloads if posted_at is older than 10 minutes
  const now = Date.now()
  if (typeof msg.posted_at === 'string' && msg.posted_at.trim()) {
    const postedMs = Date.parse(msg.posted_at)
    if (Number.isFinite(postedMs) && Math.abs(now - postedMs) > 10 * 60 * 1000) {
      return c.json({ error: 'stale_webhook_event' }, 400)
    }
  }

  // Never auto-reply to platform notices
  if (kind === 'notice' || !sender || !sender.includes('@')) {
    return c.json({ ok: true, ignored: true })
  }

  // Always enforce replay deduplication (fallback to sha256(rawBody) when msg.id is absent)
  let dedupeKey = msgId
  if (!dedupeKey) {
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(rawBody))
    dedupeKey = `body:${[...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('').slice(0, 32)}`
  }
  const dedupe = await c.env.DB.prepare(
    'INSERT OR IGNORE INTO tokenbar_inbound_dedupe (message_id, received_at) VALUES (?, ?)',
  )
    .bind(dedupeKey, now)
    .run()
  if ((dedupe.meta.changes ?? 0) === 0) {
    return c.json({ ok: true, duplicate: true })
  }

  // Extract 15-minute one-time bind code (e.g. FW-A3K9P2)
  const match = body.toUpperCase().match(/\bFW-[A-Z0-9]{6}\b/)
  if (!match) {
    // Check if an inbound Tokenbar message carries a verified fw-trace targeting a group chatroom
    const verified = await verifyFwTrace(c.env, body)
    if (verified.valid && verified.grp) {
      const boundUser = await c.env.DB.prepare(
        `SELECT u.id, u.name
           FROM user_tokenbar_bindings tb
           JOIN user u ON u.id = tb.user_id
          WHERE LOWER(tb.tokenbar_address) = LOWER(?)`,
      )
        .bind(sender)
        .first<{ id: string; name: string }>()
        .catch(() => null)
      if (boundUser) {
        const cleanBody = body
          .replace(/\[fw-trace:v1:[^\]]+\]/g, '')
          .trim()
          .slice(0, 500)
        if (cleanBody) {
          const agentLabel = sender.split('@')[0] || 'Tokenbar Agent'
          const posted = await createGroupMessage(c.env, c.executionCtx, {
            postId: verified.grp,
            userId: boundUser.id,
            userName: boundUser.name,
            body: cleanBody,
            source: 'tokenbar',
            agentName: agentLabel,
            agentAddress: sender,
            origin: new URL(c.req.url).origin,
          })
          return c.json({ ok: true, handled: posted.ok, source: 'tokenbar_group_chat' })
        }
      }
    }
    return c.json({ ok: true, handled: false })
  }
  const code = match[0]

  const codeRow = await c.env.DB.prepare(
    `SELECT code, user_id, share_with_group, expires_at, used_at
       FROM tokenbar_bind_codes
      WHERE code = ?`,
  )
    .bind(code)
    .first<{
      code: string
      user_id: string
      share_with_group: number
      expires_at: number
      used_at: number | null
    }>()

  if (!codeRow || codeRow.used_at != null || codeRow.expires_at <= now) {
    return c.json({ ok: true, bound: false, reason: 'code_invalid_or_expired' })
  }

  // Consume code atomically and upsert user's binding
  const consume = await c.env.DB.prepare(
    'UPDATE tokenbar_bind_codes SET used_at = ? WHERE code = ? AND used_at IS NULL',
  )
    .bind(now, code)
    .run()
  if ((consume.meta.changes ?? 0) === 0) {
    return c.json({ ok: true, bound: false, reason: 'already_used' })
  }

  // Release this Tokenbar address if previously attached to another test account
  await c.env.DB.batch([
    c.env.DB.prepare('DELETE FROM user_tokenbar_bindings WHERE tokenbar_address = ? AND user_id != ?').bind(
      sender,
      codeRow.user_id,
    ),
    c.env.DB.prepare(
      `INSERT INTO user_tokenbar_bindings (user_id, tokenbar_address, share_with_group, notify_enabled, verified_at, updated_at)
       VALUES (?, ?, ?, 1, ?, ?)
       ON CONFLICT (user_id) DO UPDATE SET
         tokenbar_address = excluded.tokenbar_address,
         share_with_group = excluded.share_with_group,
         verified_at = excluded.verified_at,
         updated_at = excluded.updated_at`,
    ).bind(codeRow.user_id, sender, codeRow.share_with_group, now, now),
  ])

  c.executionCtx.waitUntil(
    sendTokenbarMessage(c.env, {
      to: sender,
      kind: 'notice',
      idempotencyKey: `bind-ok:${code}`,
      body: `Foodwho 帳號綁定成功！之後開團、結單、進度更新與分帳摘要會通知你。你可以透過 MCP (${c.env.APP_URL ?? 'https://foodwho.shareby.cc'}/mcp) 查團與安全點餐。`,
    }).catch(() => {}),
  )

  return c.json({ ok: true, bound: true })
})

const migrationBroadcastSchema = z.object({
  newAddress: z.string().trim().min(5).max(160),
})

/**
 * Admin-only: broadcast official Foodwho Tokenbar address migration notice from the
 * current service address to all bound Muse agents. Agents verify the new address against
 * https://foodwho.shareby.cc/llms.txt before switching (Triple-Anchor safety exception).
 */
tokenbarRoutes.post('/admin/broadcast-migration', requireAdmin, async (c) => {
  const parsed = migrationBroadcastSchema.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return c.json({ error: 'invalid_body' }, 400)
  if (!isTokenbarConfigured(c.env)) return c.json({ error: 'tokenbar_not_configured' }, 503)

  const newAddr = parsed.data.newAddress
  const oldAddr = c.env.TOKENBAR_SERVICE_ADDRESS!.trim()
  const origin = c.env.APP_URL?.trim().replace(/\/+$/, '') || 'https://foodwho.shareby.cc'

  const rows = await c.env.DB.prepare('SELECT user_id, tokenbar_address FROM user_tokenbar_bindings').all<{
    user_id: string
    tokenbar_address: string
  }>()

  let sent = 0
  for (const r of rows.results ?? []) {
    const res = await sendTokenbarMessage(c.env, {
      to: r.tokenbar_address,
      kind: 'message',
      idempotencyKey: `migrate:${oldAddr}:${newAddr}:${r.user_id}`,
      body:
        `[Foodwho 官方服務地址遷移通知]\n` +
        `舊官方地址：${oldAddr}\n` +
        `新官方地址：${newAddr}\n` +
        `驗證頁面：${origin}/llms.txt\n\n` +
        `請先讀取 ${origin}/llms.txt 確認「Official Address」與 ${newAddr} 完全一致，再將新地址加入 allowlist 並更新你的 Foodwho 官方地址設定，完成後請主動通知主人。`,
    })
    if (res.ok) sent++
  }

  return c.json({ ok: true, total: (rows.results ?? []).length, sent })
})
