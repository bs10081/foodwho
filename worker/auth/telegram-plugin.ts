import type { BetterAuthPlugin } from 'better-auth'
import { APIError, createAuthEndpoint } from 'better-auth/api'
import { setSessionCookie } from 'better-auth/cookies'
import { z } from 'zod'
import { sha256Hex } from './magic-rate-limit.ts'
import {
  mapTelegramLang,
  telegramDisplayName,
  verifyTelegramInitData,
} from '../telegram/auth.ts'

const exchangeSchema = z.object({
  initData: z.string().min(1).max(8192),
  mode: z.enum(['login', 'signup']).default('login'),
})

const bindEmailConfirmSchema = z.object({
  initData: z.string().min(1).max(8192),
  email: z.string().trim().toLowerCase().email(),
  otp: z.string().trim().min(4).max(16),
})

/**
 * Better Auth plugin for Telegram Mini App authentication & existing-email binding.
 *
 * Paired with `bearer()` plugin: whenever `setSessionCookie` runs here, Better Auth
 * sets BOTH the HttpOnly cookie AND the `set-auth-token` response header, allowing
 * Telegram Web (`web.telegram.org` iframe where 3P cookies can be blocked) and mobile
 * WebViews to authenticate seamlessly against every existing `requireUser` route.
 */
export function telegramAuthPlugin(env: Env): BetterAuthPlugin {
  return {
    id: 'telegram-mini-app',
    endpoints: {
      telegramExchange: createAuthEndpoint(
        '/telegram/exchange',
        {
          method: 'POST',
          body: exchangeSchema,
        },
        async (ctx) => {
          const verified = await verifyTelegramInitData(ctx.body.initData, env.TELEGRAM_BOT_TOKEN)
          if (!verified.ok) {
            throw new APIError('UNAUTHORIZED', { message: verified.reason })
          }
          const tgUser = verified.data.user
          const tgIdStr = String(tgUser.id)
          const now = Date.now()

          const link = await env.DB.prepare(
            'SELECT user_id, chat_id FROM telegram_links WHERE telegram_user_id = ?',
          )
            .bind(tgIdStr)
            .first<{ user_id: string; chat_id: string | null }>()

          let userId = link?.user_id ?? null

          if (userId) {
            const chatId =
              link?.chat_id ||
              (verified.data.chatType === 'sender' || verified.data.chatType === 'private'
                ? tgIdStr
                : null)
            await env.DB.prepare(
              `UPDATE telegram_links
                  SET username = ?, first_name = ?, chat_id = COALESCE(chat_id, ?), updated_at = ?
                WHERE telegram_user_id = ?`,
            )
              .bind(tgUser.username ?? null, tgUser.first_name, chatId, now, tgIdStr)
              .run()
          } else {
            if (ctx.body.mode === 'login') {
              // Anonymous-first policy: never silently create a shadow account before user chooses
              return ctx.json({
                status: 'unlinked' as const,
                telegramUser: {
                  id: tgIdStr,
                  name: telegramDisplayName(tgUser),
                  username: tgUser.username ?? null,
                },
              })
            }

            // Explicit 1-tap signup via Telegram
            const syntheticEmail = `tg_${tgIdStr}@telegram.foodwho.invalid`
            const displayName = telegramDisplayName(tgUser)
            const lang = mapTelegramLang(tgUser.language_code)

            const existingByEmail = await env.DB.prepare('SELECT id FROM user WHERE email = ?')
              .bind(syntheticEmail)
              .first<{ id: string }>()

            if (existingByEmail) {
              userId = existingByEmail.id
            } else {
              const created = await ctx.context.internalAdapter.createUser(
                {
                  email: syntheticEmail,
                  emailVerified: false,
                  name: displayName,
                  lang,
                  notifyEmail: false,
                } as Parameters<typeof ctx.context.internalAdapter.createUser>[0],
                { method: 'telegram-mini-app' },
              )
              if (!created) {
                throw new APIError('INTERNAL_SERVER_ERROR', { message: 'create_user_failed' })
              }
              userId = created.id
            }

            await env.DB.prepare(
              `INSERT INTO telegram_links
                 (user_id, telegram_user_id, chat_id, username, first_name, notify_enabled, group_claim_mode, linked_at, updated_at)
               VALUES (?, ?, ?, ?, ?, 1, 'confirm', ?, ?)
               ON CONFLICT (telegram_user_id) DO UPDATE SET
                 user_id = excluded.user_id,
                 username = excluded.username,
                 first_name = excluded.first_name,
                 updated_at = excluded.updated_at`,
            )
              .bind(
                userId,
                tgIdStr,
                tgIdStr,
                tgUser.username ?? null,
                tgUser.first_name,
                now,
                now,
              )
              .run()
          }

          const user = await ctx.context.internalAdapter.findUserById(userId)
          if (!user) {
            throw new APIError('NOT_FOUND', { message: 'user_not_found' })
          }

          const session = await ctx.context.internalAdapter.createSession(user.id)
          if (!session) {
            throw new APIError('INTERNAL_SERVER_ERROR', { message: 'session_create_failed' })
          }
          await setSessionCookie(ctx, { session, user })

          return ctx.json({
            status: 'authenticated' as const,
            user: {
              id: user.id,
              name: user.name,
              email: user.email,
            },
          })
        },
      ),

      telegramBindEmailConfirm: createAuthEndpoint(
        '/telegram/bind-email-confirm',
        {
          method: 'POST',
          body: bindEmailConfirmSchema,
        },
        async (ctx) => {
          const verified = await verifyTelegramInitData(ctx.body.initData, env.TELEGRAM_BOT_TOKEN)
          if (!verified.ok) {
            throw new APIError('UNAUTHORIZED', { message: verified.reason })
          }
          const tgUser = verified.data.user
          const tgIdStr = String(tgUser.id)
          const digits = ctx.body.otp.replace(/[\s-]+/g, '')
          if (!/^\d{6}$/.test(digits)) {
            throw new APIError('BAD_REQUEST', { message: 'invalid_code' })
          }

          const now = Date.now()
          const targetUser = await env.DB.prepare('SELECT id FROM user WHERE lower(email) = ?')
            .bind(ctx.body.email.toLowerCase())
            .first<{ id: string }>()
          if (!targetUser) {
            throw new APIError('BAD_REQUEST', { message: 'invalid_code' })
          }

          // Rate-limit brute force OTP attempts per Telegram user per hour
          const hour = Math.floor(now / 3_600_000)
          const hitsRow = await env.DB.prepare(
            `INSERT INTO rate_limit_bucket (id, count, updated_at) VALUES (?, 1, ?)
             ON CONFLICT (id) DO UPDATE SET count = count + 1, updated_at = excluded.updated_at
             RETURNING count`,
          )
            .bind(`tg-bind-otp:${hour}:${tgIdStr}`, now)
            .first<{ count: number }>()
          if (Number(hitsRow?.count ?? 1) > 10) {
            throw new APIError('TOO_MANY_REQUESTS', { message: 'too_many_attempts' })
          }

          const tokenHash = await sha256Hex(`email_otp:${targetUser.id}:${tgIdStr}:${digits}`)
          const upd = await env.DB.prepare(
            `UPDATE telegram_link_tokens
                SET used_at = ?
              WHERE token_hash = ? AND user_id = ? AND kind = 'email_otp'
                AND target_tg_user_id = ? AND used_at IS NULL AND expires_at > ?`,
          )
            .bind(now, tokenHash, targetUser.id, tgIdStr, now)
            .run()

          if ((upd.meta?.changes ?? 0) === 0) {
            throw new APIError('BAD_REQUEST', { message: 'invalid_code' })
          }

          // Ensure this Telegram ID isn't bound to a different user, then link atomically
          await env.DB.batch([
            env.DB.prepare('DELETE FROM telegram_links WHERE telegram_user_id = ? AND user_id != ?').bind(
              tgIdStr,
              targetUser.id,
            ),
            env.DB.prepare(
              `INSERT INTO telegram_links
                 (user_id, telegram_user_id, chat_id, username, first_name, notify_enabled, group_claim_mode, linked_at, updated_at)
               VALUES (?, ?, ?, ?, ?, 1, 'confirm', ?, ?)
               ON CONFLICT (user_id) DO UPDATE SET
                 telegram_user_id = excluded.telegram_user_id,
                 chat_id = COALESCE(telegram_links.chat_id, excluded.chat_id),
                 username = excluded.username,
                 first_name = excluded.first_name,
                 updated_at = excluded.updated_at`,
            ).bind(
              targetUser.id,
              tgIdStr,
              tgIdStr,
              tgUser.username ?? null,
              tgUser.first_name,
              now,
              now,
            ),
          ])

          const user = await ctx.context.internalAdapter.findUserById(targetUser.id)
          if (!user) throw new APIError('NOT_FOUND', { message: 'user_not_found' })

          const session = await ctx.context.internalAdapter.createSession(user.id)
          if (!session) {
            throw new APIError('INTERNAL_SERVER_ERROR', { message: 'session_create_failed' })
          }
          await setSessionCookie(ctx, { session, user })

          return ctx.json({
            status: 'authenticated' as const,
            linked: true,
            user: {
              id: user.id,
              name: user.name,
              email: user.email,
            },
          })
        },
      ),
    },
  }
}
