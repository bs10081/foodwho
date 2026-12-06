import { betterAuth } from 'better-auth'
import { magicLink } from 'better-auth/plugins'
import { ensureSchoolMembership } from './school.ts'

/**
 * Better Auth (magic-link only) on Cloudflare D1.
 * better-auth >= 1.5 accepts the D1 binding directly (native dialect).
 * One instance per isolate — bindings are stable within an isolate.
 */
let cached: { env: Env; auth: ReturnType<typeof buildAuth> } | null = null

export function getAuth(env: Env) {
  if (cached?.env === env) return cached.auth

  const auth = buildAuth(env)

  cached = { env, auth }
  return auth
}

function buildAuth(env: Env) {
  return betterAuth({
    appName: 'foodwho',
    secret: env.BETTER_AUTH_SECRET,
    baseURL: env.APP_URL,
    trustedOrigins: [env.APP_URL],
    database: env.DB,
    advanced: { cookiePrefix: 'foodwho' },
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
      magicLink({
        expiresIn: 15 * 60,
        sendMagicLink: async ({ email, url }) => {
          // Never block the sign-in response on SMTP; deliver via queue.
          await env.NOTIFY_QUEUE.send({ type: 'magic_link', to: email, url })
        },
      }),
    ],
  })
}
