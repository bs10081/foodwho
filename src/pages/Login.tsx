import { useEffect, useState, type FormEvent } from 'react'
import { useNavigate, useSearchParams } from 'react-router'
import { useTranslation } from 'react-i18next'

import { api, ApiError } from '../lib/api.ts'
import {
  authClient,
  confirmTelegramEmailBind,
  exchangeTelegramInitData,
  useSession,
} from '../lib/auth-client.ts'
import { invalidateCache } from '../lib/cache.ts'
import {
  getTelegramInitData,
  isTelegramMiniApp,
  tgHapticImpact,
  tgHapticNotify,
} from '../lib/telegram.ts'
import {
  BrandLogo,
  IconCheck,
  IconChevronDown,
  IconMail,
  IconSchool,
  IconShield,
  IconTelegram,
  IconZap,
} from '../components/Icons.tsx'

export function LoginPage() {
  const { t } = useTranslation('auth')
  const [params] = useSearchParams()
  const navigate = useNavigate()
  const { data: session } = useSession()
  const rawNext = params.get('next') ?? '/'
  const next = rawNext.startsWith('/') && !rawNext.startsWith('//') ? rawNext : '/'

  function completeRedirect(target: string) {
    if (target.startsWith('/oauth/') || target.startsWith('/api/')) {
      window.location.assign(target)
      return
    }
    navigate(target, { replace: true })
  }

  useEffect(() => {
    if (session?.user) {
      if (next.startsWith('/oauth/') || next.startsWith('/api/')) {
        window.location.assign(next)
      } else {
        navigate(next, { replace: true })
      }
    }
  }, [session?.user, navigate, next])

  const inTelegram = isTelegramMiniApp()
  const [showMagicFallback, setShowMagicFallback] = useState(!inTelegram)

  // Standard Magic Link + 6-digit Login Code state
  const [email, setEmail] = useState('')
  const [state, setState] = useState<
    'idle' | 'sending' | 'sent' | 'error' | 'notConfigured' | 'network'
  >('idle')
  const [loginCode, setLoginCode] = useState('')
  const [codeBusy, setCodeBusy] = useState(false)
  const [codeError, setCodeError] = useState<string | null>(null)

  // Telegram existing-email 6-digit OTP binding state
  const [bindEmail, setBindEmail] = useState('')
  const [bindStep, setBindStep] = useState<'email' | 'otp'>('email')
  const [bindOtp, setBindOtp] = useState('')
  const [bindBusy, setBindBusy] = useState(false)
  const [bindError, setBindError] = useState<string | null>(null)

  // Telegram 1-tap instant signup state
  const [tgBusy, setTgBusy] = useState(false)
  const [tgError, setTgError] = useState<string | null>(null)

  async function onSubmit(e: FormEvent) {
    e.preventDefault()
    if (state === 'sending') return
    setState('sending')
    setCodeError(null)
    setLoginCode('')
    try {
      const { error } = await authClient.signIn.magicLink({
        email,
        callbackURL: next,
        newUserCallbackURL: next !== '/' ? next : '/welcome',
        errorCallbackURL: '/login?error=1',
      })
      if (!error) setState('sent')
      else if (error.status === 503 && error.code === 'EMAIL_NOT_CONFIGURED')
        setState('notConfigured')
      else setState('error')
    } catch {
      setState('network')
    }
  }

  async function onVerifyLoginCode(e: FormEvent) {
    e.preventDefault()
    if (codeBusy || loginCode.length < 6) return
    setCodeBusy(true)
    setCodeError(null)
    try {
      const res = await fetch('/api/auth/verify-login-code', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, code: loginCode, callbackURL: next }),
      })
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean
        redirectTo?: string
        error?: string
        attemptsRemaining?: number
      }
      if (res.ok && data.ok) {
        invalidateCache('/api/me')
        invalidateCache('/api/orders')
        invalidateCache('/api/notifications')
        invalidateCache('/api/posts')
        // Full navigation ensures WKWebView / In-App Browser & OAuth /oauth/authorize immediately pick up the new cookie
        window.location.assign(data.redirectTo || next)
        return
      }
      if (data.error === 'invalid_code' && typeof data.attemptsRemaining === 'number') {
        setCodeError(t('codeInvalid', { count: data.attemptsRemaining }))
      } else if (data.error === 'too_many_attempts') {
        setCodeError(t('codeLocked'))
      } else if (data.error === 'rate_limited') {
        setCodeError(t('codeRateLimited'))
      } else {
        setCodeError(t('codeExpired'))
      }
    } catch {
      setCodeError(t('networkError'))
    } finally {
      setCodeBusy(false)
    }
  }

  async function onTelegramQuickStart() {
    if (tgBusy) return
    setTgBusy(true)
    setTgError(null)
    tgHapticImpact('medium')
    const initData = getTelegramInitData()
    const res = await exchangeTelegramInitData(initData, 'signup')
    setTgBusy(false)
    if (res.status === 'authenticated') {
      tgHapticNotify('success')
      invalidateCache('/api/me')
      invalidateCache('/api/orders')
      invalidateCache('/api/notifications')
      invalidateCache('/api/posts')
      completeRedirect(next)
    } else {
      tgHapticNotify('error')
      setTgError(t('telegram.failed'))
    }
  }

  async function onSendBindOtp(e: FormEvent) {
    e.preventDefault()
    if (bindBusy) return
    setBindBusy(true)
    setBindError(null)
    try {
      await api('/api/telegram/link/email-request', {
        method: 'POST',
        body: { initData: getTelegramInitData(), email: bindEmail },
      })
      tgHapticNotify('success')
      setBindStep('otp')
    } catch (err) {
      tgHapticNotify('error')
      if (err instanceof ApiError && err.status === 503) {
        setBindError(t('notConfigured'))
      } else {
        setBindError(t('error'))
      }
    } finally {
      setBindBusy(false)
    }
  }

  async function onConfirmBindOtp(e: FormEvent) {
    e.preventDefault()
    if (bindBusy) return
    setBindBusy(true)
    setBindError(null)
    const res = await confirmTelegramEmailBind({
      initData: getTelegramInitData(),
      email: bindEmail,
      otp: bindOtp,
    })
    setBindBusy(false)
    if (res.ok) {
      tgHapticNotify('success')
      invalidateCache('/api/me')
      invalidateCache('/api/orders')
      invalidateCache('/api/notifications')
      invalidateCache('/api/posts')
      completeRedirect(next)
    } else {
      tgHapticNotify('error')
      setBindError(t('telegram.bindInvalid'))
    }
  }

  return (
    <div className="mx-auto max-w-md space-y-4 pt-4 sm:pt-8 animate-fw-fade-up">
      {inTelegram && (
        <div className="rounded-3xl border border-sky-200/80 bg-white p-6 shadow-sm dark:border-sky-500/30 dark:bg-stone-900 sm:p-7">
          <div className="flex items-center gap-3">
            <BrandLogo size={40} />
            <div className="min-w-0">
              <span className="inline-flex items-center gap-1 rounded-full bg-sky-100 px-2 py-0.5 text-[10px] font-bold text-sky-700 dark:bg-sky-500/20 dark:text-sky-300">
                <IconTelegram size={11} />
                {t('telegram.badge')}
              </span>
              <h1 className="mt-1 text-lg font-extrabold tracking-tight text-stone-900 dark:text-stone-50">
                {t('telegram.title')}
              </h1>
            </div>
          </div>

          <p className="mt-3 text-xs leading-relaxed text-stone-600 dark:text-stone-300">
            {t('telegram.subtitle')}
          </p>

          {/* Primary option for existing web users: bind existing email via 6-digit OTP */}
          <div className="mt-5 rounded-2xl border border-stone-200/90 bg-stone-50/80 p-4 dark:border-stone-800 dark:bg-stone-800/60">
            <div className="flex items-center gap-2 text-xs font-bold text-stone-900 dark:text-stone-100">
              <IconShield size={15} className="text-sky-600 dark:text-sky-400" />
              <span>{t('telegram.bindTitle')}</span>
            </div>
            <p className="mt-1.5 text-[11px] leading-relaxed text-stone-500 dark:text-stone-400">
              {t('telegram.bindDesc')}
            </p>

            {bindStep === 'email' ? (
              <form onSubmit={onSendBindOtp} className="mt-3 space-y-2.5">
                <div className="relative">
                  <IconMail
                    size={15}
                    className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-stone-400"
                  />
                  <input
                    type="email"
                    required
                    value={bindEmail}
                    onChange={(e) => setBindEmail(e.target.value)}
                    placeholder="you@ncnu.edu.tw"
                    className="w-full rounded-xl border border-stone-300 bg-white py-2 pl-9 pr-3 text-sm text-stone-900 focus:border-sky-500 focus:outline-none focus:ring-2 focus:ring-sky-500/20 dark:border-stone-700 dark:bg-stone-900 dark:text-stone-100"
                  />
                </div>
                <button
                  type="submit"
                  disabled={bindBusy}
                  className="flex w-full cursor-pointer items-center justify-center gap-1.5 rounded-xl bg-sky-600 px-3.5 py-2.5 text-xs font-bold text-white shadow-xs transition hover:bg-sky-700 active:scale-[0.99] disabled:opacity-50"
                >
                  <IconMail size={14} />
                  {bindBusy ? t('telegram.sendingCode') : t('telegram.sendCode')}
                </button>
              </form>
            ) : (
              <form onSubmit={onConfirmBindOtp} className="mt-3 space-y-2.5">
                <p className="rounded-xl bg-emerald-50 p-2.5 text-[11px] font-medium text-emerald-800 dark:bg-emerald-500/15 dark:text-emerald-300">
                  {t('telegram.codeSent')}
                </p>
                <input
                  type="text"
                  inputMode="numeric"
                  maxLength={6}
                  required
                  value={bindOtp}
                  onChange={(e) => setBindOtp(e.target.value.replace(/\D/g, '').slice(0, 6))}
                  placeholder={t('telegram.otpPlaceholder')}
                  className="w-full rounded-xl border border-stone-300 bg-white px-3 py-2 text-center font-mono text-base font-bold tracking-[0.35em] text-stone-900 focus:border-sky-500 focus:outline-none dark:border-stone-700 dark:bg-stone-900 dark:text-stone-100"
                />
                <div className="flex gap-2">
                  <button
                    type="submit"
                    disabled={bindBusy || bindOtp.length < 6}
                    className="flex-1 cursor-pointer rounded-xl bg-sky-600 px-3.5 py-2.5 text-xs font-bold text-white shadow-xs transition hover:bg-sky-700 disabled:opacity-50"
                  >
                    {bindBusy ? t('telegram.confirming') : t('telegram.confirmBind')}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setBindStep('email')
                      setBindOtp('')
                      setBindError(null)
                    }}
                    className="cursor-pointer rounded-xl border border-stone-200 bg-white px-3 py-2 text-xs font-semibold text-stone-600 dark:border-stone-700 dark:bg-stone-800 dark:text-stone-300"
                  >
                    ←
                  </button>
                </div>
              </form>
            )}
            {bindError && (
              <p role="alert" className="mt-2.5 text-xs font-medium text-red-600 dark:text-red-400">
                {bindError}
              </p>
            )}
          </div>

          <div className="my-4 flex items-center gap-3 text-[11px] font-semibold text-stone-400">
            <span className="h-px flex-1 bg-stone-200 dark:bg-stone-800" />
            <span>{t('telegram.orDivider')}</span>
            <span className="h-px flex-1 bg-stone-200 dark:bg-stone-800" />
          </div>

          {/* 1-tap instant Telegram signup */}
          <button
            type="button"
            disabled={tgBusy}
            onClick={() => void onTelegramQuickStart()}
            className="flex w-full cursor-pointer items-center justify-center gap-2 rounded-2xl bg-gradient-to-r from-orange-600 to-orange-500 px-4 py-3 text-sm font-bold text-white shadow-sm shadow-orange-600/25 transition hover:from-orange-700 hover:to-orange-600 active:scale-[0.99] disabled:opacity-50"
          >
            <IconZap size={16} />
            {tgBusy ? t('telegram.quickCreating') : t('telegram.quickCreateBtn')}
          </button>
          <p className="mt-2 text-[11px] leading-relaxed text-stone-500 dark:text-stone-400">
            {t('telegram.quickCreateHint')}
          </p>
          {tgError && (
            <p role="alert" className="mt-2 text-xs font-medium text-red-600 dark:text-red-400">
              {tgError}
            </p>
          )}

          <button
            type="button"
            onClick={() => setShowMagicFallback((v) => !v)}
            className="mt-4 inline-flex w-full cursor-pointer items-center justify-center gap-1 text-xs font-semibold text-stone-500 transition hover:text-stone-800 dark:text-stone-400 dark:hover:text-stone-200"
          >
            <span>{t('telegram.fallbackEmailToggle')}</span>
            <IconChevronDown
              size={14}
              className={`transition-transform ${showMagicFallback ? 'rotate-180' : ''}`}
            />
          </button>
        </div>
      )}

      {showMagicFallback && (
        <div className="rounded-3xl border border-stone-200/80 bg-white p-6 shadow-sm dark:border-stone-800 dark:bg-stone-900 sm:p-8">
          <div className="flex items-center gap-3">
            <BrandLogo size={38} />
            <div>
              <h1 className="text-xl font-extrabold tracking-tight text-stone-900 dark:text-stone-50">
                {t('title')}
              </h1>
              <p className="text-xs text-stone-500 dark:text-stone-400">Foodwho</p>
            </div>
          </div>

          <p className="mt-4 text-sm leading-relaxed text-stone-600 dark:text-stone-300">
            {t('subtitle')}
          </p>

          <div className="mt-3 flex items-start gap-2.5 rounded-2xl bg-amber-50/90 p-3 text-xs leading-relaxed text-amber-950 ring-1 ring-amber-200/70 dark:bg-amber-500/15 dark:text-amber-200 dark:ring-amber-500/30">
            <IconShield size={15} className="mt-0.5 shrink-0 text-amber-600 dark:text-amber-300" />
            <span>{t('inAppHint')}</span>
          </div>

          <div className="mt-3 flex items-start gap-2.5 rounded-2xl bg-indigo-50/80 p-3.5 text-xs leading-relaxed text-indigo-900 ring-1 ring-indigo-200/60 dark:bg-indigo-500/15 dark:text-indigo-200 dark:ring-indigo-500/30">
            <IconSchool size={16} className="mt-0.5 shrink-0 text-indigo-600 dark:text-indigo-300" />
            <span>{t('schoolRegisterNote')}</span>
          </div>

          <form onSubmit={onSubmit} className="mt-6 space-y-4">
            <label className="block">
              <span className="text-xs font-bold text-stone-700 dark:text-stone-300">
                {t('emailLabel')}
              </span>
              <div className="relative mt-1.5">
                <IconMail
                  size={16}
                  className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-stone-400"
                />
                <input
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="you@ncnu.edu.tw"
                  className="w-full rounded-xl border border-stone-300 bg-white py-2.5 pl-10 pr-3.5 text-sm text-stone-900 focus:border-orange-500 focus:outline-none focus:ring-2 focus:ring-orange-500/20 dark:border-stone-700 dark:bg-stone-800 dark:text-stone-100"
                />
              </div>
            </label>

            <button
              type="submit"
              disabled={state === 'sending'}
              className="flex w-full cursor-pointer items-center justify-center gap-2 rounded-2xl bg-gradient-to-r from-orange-600 to-orange-500 px-4 py-3 text-sm font-bold text-white shadow-sm shadow-orange-600/25 transition hover:from-orange-700 hover:to-orange-600 active:scale-[0.99] disabled:opacity-50"
            >
              <IconMail size={16} />
              {state === 'sending' ? t('sending') : state === 'sent' ? t('resendBtn') : t('submit')}
            </button>
          </form>

          {params.get('error') && state === 'idle' && (
            <p className="mt-4 rounded-xl bg-red-50 p-3 text-xs font-medium text-red-700 dark:bg-red-500/15 dark:text-red-300">
              {t('error')}
            </p>
          )}
          {state === 'sent' && (
            <div className="mt-4 space-y-3">
              <div
                role="status"
                className="flex items-start gap-2 rounded-2xl bg-emerald-50 p-3.5 text-sm text-emerald-900 ring-1 ring-emerald-200/70 dark:bg-emerald-500/15 dark:text-emerald-200 dark:ring-emerald-500/30"
              >
                <IconCheck size={17} className="mt-0.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
                <span>{t('sent')}</span>
              </div>

              <form onSubmit={onVerifyLoginCode} className="space-y-3 rounded-2xl border border-stone-200/90 bg-stone-50/80 p-4 dark:border-stone-800 dark:bg-stone-800/50">
                <label className="block">
                  <span className="text-xs font-bold text-stone-700 dark:text-stone-300">
                    {t('codeLabel')}
                  </span>
                  <input
                    type="text"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    maxLength={6}
                    required
                    value={loginCode}
                    onChange={(e) => setLoginCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                    placeholder={t('codePlaceholder')}
                    className="mt-1.5 w-full rounded-xl border border-stone-300 bg-white px-3 py-2.5 text-center font-mono text-xl font-bold tracking-[0.35em] text-stone-900 focus:border-orange-500 focus:outline-none focus:ring-2 focus:ring-orange-500/20 dark:border-stone-700 dark:bg-stone-900 dark:text-stone-100"
                  />
                </label>
                <button
                  type="submit"
                  disabled={codeBusy || loginCode.length < 6}
                  className="flex w-full cursor-pointer items-center justify-center gap-2 rounded-xl bg-stone-900 px-4 py-2.5 text-sm font-bold text-white shadow-xs transition hover:bg-stone-800 active:scale-[0.99] disabled:opacity-50 dark:bg-orange-600 dark:hover:bg-orange-500"
                >
                  {codeBusy ? t('verifyingCode') : t('verifyCodeBtn')}
                </button>
                {codeError && (
                  <p role="alert" className="text-xs font-medium text-red-600 dark:text-red-400">
                    {codeError}
                  </p>
                )}
              </form>
            </div>
          )}
          {state === 'error' && (
            <p role="alert" className="mt-4 rounded-xl bg-red-50 p-3 text-xs font-medium text-red-700 dark:bg-red-500/15 dark:text-red-300">
              {t('error')}
            </p>
          )}
          {state === 'network' && (
            <p role="alert" className="mt-4 rounded-xl bg-red-50 p-3 text-xs font-medium text-red-700 dark:bg-red-500/15 dark:text-red-300">
              {t('networkError')}
            </p>
          )}
          {state === 'notConfigured' && (
            <p
              role="alert"
              className="mt-4 rounded-2xl bg-amber-50 p-3.5 text-xs font-medium text-amber-900 dark:bg-amber-500/15 dark:text-amber-200"
            >
              {t('notConfigured')}
            </p>
          )}
        </div>
      )}
    </div>
  )
}
