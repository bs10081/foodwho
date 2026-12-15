import { betterAuth } from 'better-auth'
import { bearer, magicLink } from 'better-auth/plugins'
import { ensureSchoolMembership } from './school.ts'
import { telegramAuthPlugin } from './telegram-plugin.ts'
import { createLoginCode } from './login-code.ts'

/**
 * Better Auth (magic-link + Telegram Mini App + Bearer) on Cloudflare D1.
 * better-auth >= 1.5 accepts the D1 binding directly (native dialect).
 *
 * IMPORTANT (Cloudflare Workers `handle_cross_request_promise_resolution`):
 * NEVER cache a Better Auth instance across requests in module scope.
 * Better Auth 1.7 caches internal D1 promises (e.g. `checkSchema` verdict)
 * on its context; reusing an instance across requests poisons the isolate
 * with "This promise was created by a request that has since ended".
 * Disabling runtime `validateSchema` also eliminates redundant sqlite_master
 * queries on every cold request (schema is managed by D1 migrations).
 */
export function getAuth(env: Env) {
  return buildAuth(env)
}

function buildAuth(env: Env) {
  return betterAuth({
    appName: 'foodwho',
    secret: env.BETTER_AUTH_SECRET,
    baseURL: env.APP_URL,
    trustedOrigins: [env.APP_URL],
    database: env.DB,
    advanced: {
      cookiePrefix: 'foodwho',
      database: { validateSchema: false },
    },
    session: {
      expiresIn: 60 * 60 * 24 * 30, // 30 days: trusted internal users
      updateAge: 60 * 60 * 24,
      cookieCache: { enabled: false }, // D1 reads are cheap at our scale
    },
    user: {
      additionalFields: {
        labId: { type: 'string', required: false, input: false },
        lang: { type: 'string', required: false, defaultValue: 'zh-TW', input: false },
        notifyEmail: { type: 'boolean', required: false, defaultValue: true, input: false },
      },
    },
    // R3: auto-verify school membership by email domain when a user is
    // created (magic-link sign-up). Failures here must never block sign-in,
    // so the hook swallows errors (the GET /api/me backstop re-checks).
    databaseHooks: {
      user: {
        create: {
          after: async (user) => {
            try {
              await ensureSchoolMembership(env.DB, user.id, user.email)
            } catch (err) {
              console.error('[school] auto-membership failed', err)
            }
          },
        },
      },
    },
    plugins: [
      bearer(),
      telegramAuthPlugin(env),
      magicLink({
        expiresIn: 15 * 60,
        sendMagicLink: async ({ email, url, token }) => {
          // Issue a 10-minute 6-digit login code bound to this email + magic token
          // so In-App Browsers (e.g. iPhone Muse) can sign in without cross-browser hops.
          let resolvedToken = token
          if (!resolvedToken) {
            try {
              resolvedToken = new URL(url).searchParams.get('token') ?? ''
            } catch {
              resolvedToken = ''
            }
          }
          let code: string | undefined
          if (resolvedToken) {
            const issued = await createLoginCode(env.DB, email, resolvedToken)
            code = issued.code
          }
          // Never block the sign-in response on SMTP; deliver via queue.
          await env.NOTIFY_QUEUE.send({ type: 'magic_link', to: email, url, ...(code ? { code } : {}) })
        },
      }),
    ],
  })
}
