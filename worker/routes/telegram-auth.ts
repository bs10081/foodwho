import { Hono } from 'hono'
import { z } from 'zod'
import type { AppEnv } from '../app.ts'
import { sha256Hex } from '../auth/magic-rate-limit.ts'
import { requireUser } from '../auth/session.ts'
import { loadSmtpConfig } from '../email/config.ts'
import {
  EmailNotConfiguredError,
  EmailPermanentError,
  sendTelegramLinkEmail,
} from '../email/send.ts'
import {
  telegramDisplayName,
  telegramStartLink,
  verifyTelegramInitData,
} from '../telegram/auth.ts'
import { tgSavePreparedInlineMessage } from '../telegram/bot-api.ts'
import { renderGroupPostCard } from '../telegram/cards.ts'
import {
  isTelegramConfigured,
  loadPublicPostForTelegramCard,
} from '../telegram/sync.ts'

const LINK_TOKEN_TTL_MS = 10 * 60_000
const EMAIL_OTP_HOUR_LIMIT = 5

const prefsSchema = z.object({
  notifyEnabled: z.boolean().optional(),
  groupClaimMode: z.enum(['quick', 'confirm']).optional(),
})

const emailRequestSchema = z.object({
  initData: z.string().min(1).max(8192),
  email: z.string().trim().toLowerCase().email(),
})

const preparedShareSchema = z.object({
  postId: z.string().trim().min(1).max(80),
  claimMode: z.enum(['quick', 'confirm']).optional(),
})

function mintSixDigitOtp(): string {
  const buf = new Uint32Array(1)
  crypto.getRandomValues(buf)
  return String(buf[0] % 1_000_000).padStart(6, '0')
}

function mintUrlSafeToken(): string {
  const bytes = new Uint8Array(18)
  crypto.getRandomValues(bytes)
  let out = ''
  for (let i = 0; i < bytes.length; i++) out += bytes[i].toString(16).padStart(2, '0')
  return out
}

export const telegramRoutes = new Hono<AppEnv>()

/** GET /api/telegram/status — current user's Telegram link status & preferences. */
telegramRoutes.get('/status', requireUser, async (c) => {
  const user = c.get('user')
  const configured = isTelegramConfigured(c.env)
  const botUsername = (c.env.TELEGRAM_BOT_USERNAME || 'foodwho_bot').replace(/^@/, '')

  const link = await c.env.DB.prepare(
    `SELECT telegram_user_id, chat_id, username, first_name, notify_enabled, group_claim_mode, linked_at
       FROM telegram_links WHERE user_id = ?`,
  )
    .bind(user.id)
    .first<{
      telegram_user_id: string
      chat_id: string | null
      username: string | null
      first_name: string | null
      notify_enabled: number
      group_claim_mode: 'quick' | 'confirm'
      linked_at: number
    }>()
    .catch(() => null)

  return c.json({
    configured,
    botUsername,
    linked: Boolean(link),
    telegramUserId: link?.telegram_user_id ?? null,
    username: link?.username ?? null,
    firstName: link?.first_name ?? null,
    hasBotChat: Boolean(link?.chat_id),
    notifyEnabled: link ? Boolean(link.notify_enabled) : true,
    groupClaimMode: link?.group_claim_mode ?? 'confirm',
    linkedAt: link?.linked_at ?? null,
    isSyntheticAccount: user.email.endsWith('@telegram.foodwho.invalid'),
  })
})

/** POST /api/telegram/link/start — mint a 10-min one-time deep link for Web Settings -> Bot binding. */
telegramRoutes.post('/link/start', requireUser, async (c) => {
  if (!isTelegramConfigured(c.env)) {
    return c.json({ error: 'telegram_not_configured' }, 503)
  }
  const user = c.get('user')
  const rawToken = mintUrlSafeToken()
  const tokenHash = await sha256Hex(`deep_link:${rawToken}`)
  const now = Date.now()
  const expiresAt = now + LINK_TOKEN_TTL_MS

  await c.env.DB.prepare(
    `INSERT INTO telegram_link_tokens (token_hash, user_id, kind, target_tg_user_id, expires_at, created_at)
     VALUES (?, ?, 'deep_link', NULL, ?, ?)`,
  )
    .bind(tokenHash, user.id, expiresAt, now)
    .run()

  return c.json({
    deepLink: telegramStartLink(c.env, `link_${rawToken}`),
    expiresAt,
  })
})

/**
 * POST /api/telegram/link/email-request — unauthenticated inside Telegram Mini App,
 * authenticated by signed Telegram `initData`. Sends a 6-digit OTP to an EXISTING
 * Foodwho email so the user can bind without creating a duplicate account.
 */
telegramRoutes.post('/link/email-request', async (c) => {
  const parsed = emailRequestSchema.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return c.json({ error: 'invalid_body' }, 400)

  const verified = await verifyTelegramInitData(parsed.data.initData, c.env.TELEGRAM_BOT_TOKEN)
  if (!verified.ok) return c.json({ error: verified.reason }, 401)

  if (!(await loadSmtpConfig(c.env))) {
    return c.json({ error: 'email_not_configured' }, 503)
  }

  const tgUser = verified.data.user
  const tgIdStr = String(tgUser.id)
  const email = parsed.data.email
  const now = Date.now()
  const hour = Math.floor(now / 3_600_000)

  const hits = await c.env.DB.prepare(
    `INSERT INTO rate_limit_bucket (id, count, updated_at) VALUES (?, 1, ?)
     ON CONFLICT (id) DO UPDATE SET count = count + 1, updated_at = excluded.updated_at
     RETURNING count`,
  )
    .bind(`tg-bind-req:${hour}:${tgIdStr}`, now)
    .first<{ count: number }>()
  if (Number(hits?.count ?? 1) > EMAIL_OTP_HOUR_LIMIT) {
    return c.json({ error: 'rate_limited' }, 429)
  }

  const existingUser = await c.env.DB.prepare('SELECT id, email FROM user WHERE lower(email) = ?')
    .bind(email)
    .first<{ id: string; email: string }>()

  // Constant response to prevent account email enumeration
  if (!existingUser) {
    return c.json({ ok: true, sent: true })
  }

  const otp = mintSixDigitOtp()
  const tokenHash = await sha256Hex(`email_otp:${existingUser.id}:${tgIdStr}:${otp}`)
  const expiresAt = now + LINK_TOKEN_TTL_MS

  await c.env.DB.prepare(
    `INSERT INTO telegram_link_tokens (token_hash, user_id, kind, target_tg_user_id, expires_at, created_at)
     VALUES (?, ?, 'email_otp', ?, ?, ?)`,
  )
    .bind(tokenHash, existingUser.id, tgIdStr, expiresAt, now)
    .run()

  try {
    await sendTelegramLinkEmail(c.env, {
      id: `${existingUser.id}:${now}`,
      to: existingUser.email,
      otpCode: otp,
      telegramName: telegramDisplayName(tgUser),
    })
  } catch (err) {
    if (err instanceof EmailNotConfiguredError) {
      return c.json({ error: 'email_not_configured' }, 503)
    }
    if (err instanceof EmailPermanentError) {
      console.error('[telegram:link-email] permanent failure', err.reason)
      return c.json({ error: 'email_send_failed' }, 502)
    }
    console.error('[telegram:link-email] transient failure', String(err))
    return c.json({ error: 'email_send_failed' }, 502)
  }

  return c.json({ ok: true, sent: true })
})

/** PATCH /api/telegram/prefs — toggle Telegram notifications or default group claim mode. */
telegramRoutes.patch('/prefs', requireUser, async (c) => {
  const user = c.get('user')
  const parsed = prefsSchema.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return c.json({ error: 'invalid_body' }, 400)

  const link = await c.env.DB.prepare(
    'SELECT notify_enabled, group_claim_mode FROM telegram_links WHERE user_id = ?',
  )
    .bind(user.id)
    .first<{ notify_enabled: number; group_claim_mode: 'quick' | 'confirm' }>()
  if (!link) return c.json({ error: 'not_linked' }, 404)

  const nextNotify =
    parsed.data.notifyEnabled === undefined
      ? link.notify_enabled
      : parsed.data.notifyEnabled
        ? 1
        : 0
  const nextClaimMode = parsed.data.groupClaimMode ?? link.group_claim_mode

  await c.env.DB.prepare(
    'UPDATE telegram_links SET notify_enabled = ?, group_claim_mode = ?, updated_at = ? WHERE user_id = ?',
  )
    .bind(nextNotify, nextClaimMode, Date.now(), user.id)
    .run()

  return c.json({
    ok: true,
    notifyEnabled: Boolean(nextNotify),
    groupClaimMode: nextClaimMode,
  })
})

/** DELETE /api/telegram/link — unlink Telegram from this account. */
telegramRoutes.delete('/link', requireUser, async (c) => {
  const user = c.get('user')
  if (user.email.endsWith('@telegram.foodwho.invalid')) {
    return c.json({ error: 'synthetic_account_cannot_unlink' }, 409)
  }
  await c.env.DB.prepare('DELETE FROM telegram_links WHERE user_id = ?').bind(user.id).run()
  return c.json({ ok: true })
})

/**
 * POST /api/telegram/prepared-share — generate a native shareable Telegram group card
 * via Bot API `savePreparedInlineMessage` for `Telegram.WebApp.shareMessage(id)`.
 *
 * Security invariant: `claimMode === 'quick'` is ONLY honored when the caller IS the
 * author of a `request` post (never letting third parties bypass helper approval).
 */
telegramRoutes.post('/prepared-share', requireUser, async (c) => {
  if (!isTelegramConfigured(c.env)) {
    return c.json({ error: 'telegram_not_configured' }, 503)
  }
  const user = c.get('user')
  const parsed = preparedShareSchema.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return c.json({ error: 'invalid_body' }, 400)

  const link = await c.env.DB.prepare(
    'SELECT telegram_user_id, group_claim_mode FROM telegram_links WHERE user_id = ?',
  )
    .bind(user.id)
    .first<{ telegram_user_id: string; group_claim_mode: 'quick' | 'confirm' }>()
  if (!link) return c.json({ error: 'telegram_not_linked' }, 400)

  const [post, meta] = await Promise.all([
    loadPublicPostForTelegramCard(c.env.DB, parsed.data.postId),
    c.env.DB.prepare('SELECT author_id, kind FROM posts WHERE id = ? AND hidden_at IS NULL')
      .bind(parsed.data.postId)
      .first<{ author_id: string; kind: 'offer' | 'request' }>(),
  ])
  if (!post || !meta) return c.json({ error: 'not_found' }, 404)

  const requestedMode = parsed.data.claimMode ?? link.group_claim_mode
  const effectiveClaimMode: 'quick' | 'confirm' =
    meta.kind === 'request' && meta.author_id === user.id && requestedMode === 'quick'
      ? 'quick'
      : 'confirm'

  const card = renderGroupPostCard(c.env, post, effectiveClaimMode)
  const title = post.store_name
    ? `${post.kind === 'offer' ? '順路團' : '求代買'} · ${post.store_name}`
    : `${post.kind === 'offer' ? '順路團' : '求代買'} · ${post.body.slice(0, 24)}`

  const prepared = await tgSavePreparedInlineMessage(c.env, {
    user_id: Number(link.telegram_user_id),
    result: {
      type: 'article',
      id: `p:${effectiveClaimMode === 'quick' ? 'q' : 'c'}:${post.id}`,
      title,
      description: post.body.replace(/\s+/g, ' ').slice(0, 90),
      input_message_content: {
        message_text: card.text,
        parse_mode: 'HTML',
        disable_web_page_preview: true,
      },
      reply_markup: card.reply_markup,
    },
  })

  if (!prepared.ok) {
    console.error('[telegram:prepared-share] failed', prepared.description)
    return c.json({ error: 'telegram_share_failed' }, 502)
  }

  return c.json({
    ok: true,
    preparedMessageId: prepared.result.id,
    expiresAt: prepared.result.expiration_date * 1000,
    claimMode: effectiveClaimMode,
  })
})
