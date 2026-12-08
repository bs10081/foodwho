import { createAuthClient } from 'better-auth/react'
import { inferAdditionalFields, magicLinkClient } from 'better-auth/client/plugins'
import {
  getTelegramSessionToken,
  isTelegramMiniApp,
  setTelegramSessionToken,
} from './telegram.ts'

export const authClient = createAuthClient({
  // same-origin app: the client defaults to `${location.origin}/api/auth`,
  // and a relative baseURL ("/api/auth") is rejected as invalid — omit it.
  fetchOptions: {
    auth: {
      type: 'Bearer',
      token: () => getTelegramSessionToken() ?? '',
    },
    onRequest: (ctx) => {
      if (isTelegramMiniApp()) {
        ctx.headers.set('x-foodwho-client', 'tg-miniapp')
      }
    },
    onResponse: (ctx) => {
      const token = ctx.response.headers.get('set-auth-token')
      if (token) setTelegramSessionToken(token)
    },
  },
  plugins: [
    magicLinkClient(),
    // mirrors worker/auth/auth.ts additionalFields
    inferAdditionalFields({
      user: {
        labId: { type: 'string', required: false },
        lang: { type: 'string' },
        notifyEmail: { type: 'boolean' },
      },
    }),
  ],
})

export const { signIn, useSession } = authClient

export async function signOut(...args: Parameters<typeof authClient.signOut>) {
  try {
    return await authClient.signOut(...args)
  } finally {
    setTelegramSessionToken(null)
  }
}

type SessionAtomState = {
  data?: { user?: unknown } | null
  refetch?: (queryParams?: { query?: { disableCookieCache?: boolean } }) => Promise<void>
}

/**
 * Force Better Auth's reactive `useSession()` nanostore atom to refetch immediately.
 * Calling `authClient.getSession()` alone does NOT update `useSession()` because
 * `/get-session` is not in Better Auth's `$sessionSignal` matcher list.
 */
export async function refreshAuthSession(): Promise<boolean> {
  const sessionAtom = authClient.$store.atoms.session
  const current = sessionAtom?.get() as SessionAtomState | undefined
  if (typeof current?.refetch === 'function') {
    await current.refetch({ query: { disableCookieCache: true } })
    const after = sessionAtom.get() as SessionAtomState | undefined
    if (after?.data?.user) return true
    // Retry once in case an overlapping mount/focus signal aborted the first flight
    await current.refetch({ query: { disableCookieCache: true } })
    const retried = sessionAtom.get() as SessionAtomState | undefined
    return Boolean(retried?.data?.user)
  }
  authClient.$store.notify('$sessionSignal')
  return false
}

export type TelegramExchangeResult =
  | { status: 'authenticated'; user: { id: string; name: string; email: string } }
  | { status: 'unlinked'; telegramUser: { id: string; name: string; username: string | null } }
  | { status: 'error'; error: string }

/**
 * Exchange verified Telegram Mini App `initData` for a real Better Auth session.
 * Captures `set-auth-token` header into in-memory Bearer storage so Telegram Web
 * iframes (which may block 3P cookies) work identically to mobile WebViews.
 */
export async function exchangeTelegramInitData(
  initData: string,
  mode: 'login' | 'signup' = 'login',
): Promise<TelegramExchangeResult> {
  try {
    const res = await fetch('/api/auth/telegram/exchange', {
      method: 'POST',
      credentials: 'include',
      headers: {
        'content-type': 'application/json',
        ...(isTelegramMiniApp() ? { 'x-foodwho-client': 'tg-miniapp' } : {}),
      },
      body: JSON.stringify({ initData, mode }),
    })
    const authToken = res.headers.get('set-auth-token')
    if (authToken) setTelegramSessionToken(authToken)
    const json = (await res.json().catch(() => ({}))) as {
      status?: string
      user?: { id: string; name: string; email: string }
      telegramUser?: { id: string; name: string; username: string | null }
      error?: string
    }
    if (!res.ok) return { status: 'error', error: json.error ?? `http_${res.status}` }
    if (json.status === 'authenticated' && json.user) {
      await refreshAuthSession().catch(() => {})
      return { status: 'authenticated', user: json.user }
    }
    if (json.status === 'unlinked' && json.telegramUser) {
      return { status: 'unlinked', telegramUser: json.telegramUser }
    }
    return { status: 'error', error: json.error ?? 'unexpected_response' }
  } catch {
    return { status: 'error', error: 'network_error' }
  }
}

export async function confirmTelegramEmailBind(input: {
  initData: string
  email: string
  otp: string
}): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    const res = await fetch('/api/auth/telegram/bind-email-confirm', {
      method: 'POST',
      credentials: 'include',
      headers: {
        'content-type': 'application/json',
        ...(isTelegramMiniApp() ? { 'x-foodwho-client': 'tg-miniapp' } : {}),
      },
      body: JSON.stringify(input),
    })
    const authToken = res.headers.get('set-auth-token')
    if (authToken) setTelegramSessionToken(authToken)
    const json = (await res.json().catch(() => ({}))) as { status?: string; error?: string }
    if (!res.ok || json.status !== 'authenticated') {
      return { ok: false, error: json.error ?? 'invalid_code' }
    }
    await refreshAuthSession().catch(() => {})
    return { ok: true }
  } catch {
    return { ok: false, error: 'network_error' }
  }
}
