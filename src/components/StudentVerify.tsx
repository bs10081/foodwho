import { useCallback, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { api, ApiError } from '../lib/api.ts'
import { invalidateCache } from '../lib/cache.ts'
import { copyToClipboard } from '../lib/share.ts'
import { useToast } from '../lib/toast-context.ts'
import {
  IconCheck,
  IconChevronDown,
  IconCopy,
  IconMail,
  IconRefresh,
  IconSchool,
  IconSend,
} from './Icons.tsx'

type Status = {
  status: 'none' | 'pending' | 'verified'
  email?: string
  school?: string
  code?: string
  address?: string
  expiresAt?: number
  outboundSent?: boolean
  hasOutbound?: boolean
}

export function StudentVerifyPanel() {
  const { t } = useTranslation('settings')
  const { toast } = useToast()
  const [st, setSt] = useState<Status | null>(null)
  const [email, setEmail] = useState('')
  const [otp, setOtp] = useState('')
  const [busy, setBusy] = useState(false)
  const [verifyingOtp, setVerifyingOtp] = useState(false)
  const [checking, setChecking] = useState(false)
  const [checkedAt, setCheckedAt] = useState<number | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const [otpErr, setOtpErr] = useState<string | null>(null)

  const load = useCallback(async () => {
    try {
      const r = await api<Status>('/api/me/verify-school')
      setSt(r)
      if (r.status === 'verified') {
        invalidateCache('/api/me')
      }
      return r
    } catch {
      setSt(null)
      return null
    }
  }, [])

  useEffect(() => {
    let active = true
    api<Status>('/api/me/verify-school')
      .then((r) => {
        if (!active) return
        setSt(r)
        if (r.status === 'verified') invalidateCache('/api/me')
      })
      .catch(() => {
        if (active) setSt(null)
      })
    return () => {
      active = false
    }
  }, [])

  // Auto-recheck when the user returns from their Mail app while pending.
  useEffect(() => {
    if (st?.status !== 'pending') return
    const onFocus = () => {
      if (document.visibilityState === 'visible') void load()
    }
    window.addEventListener('focus', onFocus)
    document.addEventListener('visibilitychange', onFocus)
    return () => {
      window.removeEventListener('focus', onFocus)
      document.removeEventListener('visibilitychange', onFocus)
    }
  }, [st?.status, load])

  async function requestFor(targetEmail: string) {
    const clean = targetEmail.trim()
    if (!clean) return
    setBusy(true)
    setErr(null)
    setOtpErr(null)
    setCheckedAt(null)
    try {
      const r = await api<Status>('/api/me/verify-school', {
        method: 'POST',
        body: { email: clean },
      })
      setSt(r)
      setOtp('')
      if (r.status === 'verified') {
        invalidateCache('/api/me')
        toast(t('studentVerify.verifiedToast'))
      }
    } catch (e) {
      if (e instanceof ApiError) {
        if (e.code === 'school_not_found') setErr(t('studentVerify.schoolNotFound'))
        else if (e.code === 'rate_limited') setErr(t('studentVerify.rateLimited'))
        else setErr(t('studentVerify.failed'))
      } else {
        setErr(t('studentVerify.failed'))
      }
    } finally {
      setBusy(false)
    }
  }

  async function confirmOtp(e: React.FormEvent) {
    e.preventDefault()
    if (!otp.trim()) return
    setVerifyingOtp(true)
    setOtpErr(null)
    try {
      const r = await api<Status>('/api/me/verify-school/confirm', {
        method: 'POST',
        body: { otp: otp.trim() },
      })
      setSt(r)
      invalidateCache('/api/me')
      toast(t('studentVerify.verifiedToast'))
    } catch (errVal) {
      if (errVal instanceof ApiError) {
        if (errVal.code === 'too_many_attempts') setOtpErr(t('studentVerify.otpTooMany'))
        else setOtpErr(t('studentVerify.otpInvalid'))
      } else {
        setOtpErr(t('studentVerify.otpInvalid'))
      }
    } finally {
      setVerifyingOtp(false)
    }
  }

  async function resetPending() {
    setBusy(true)
    setErr(null)
    setOtpErr(null)
    try {
      if (st?.email) setEmail(st.email)
      const r = await api<Status>('/api/me/verify-school', { method: 'DELETE' })
      setSt(r)
      setOtp('')
      setCheckedAt(null)
    } catch {
      setErr(t('studentVerify.failed'))
    } finally {
      setBusy(false)
    }
  }

  async function check() {
    setChecking(true)
    try {
      const r = await load()
      if (r?.status === 'verified') {
        toast(t('studentVerify.verifiedToast'))
      } else {
        setCheckedAt(Date.now())
      }
    } finally {
      setChecking(false)
    }
  }

  if (!st) return null

  if (st.status === 'verified') {
    return (
      <section className="flex items-center gap-3 rounded-3xl border border-emerald-200/80 bg-emerald-50/70 p-4">
        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-2xl bg-emerald-600 text-white">
          <IconCheck size={17} />
        </span>
        <p className="text-sm font-bold text-emerald-900">
          {t('studentVerify.verified', { school: st.school ?? '' })}
        </p>
      </section>
    )
  }

  const verifyAddress = st.address || 'verify@shareby.cc'
  const mailtoHref = st.code
    ? `mailto:${verifyAddress}?subject=${encodeURIComponent(`Foodwho 學生認證 ${st.code}`)}&body=${encodeURIComponent(st.code)}`
    : `mailto:${verifyAddress}`

  return (
    <section className="rounded-3xl border border-stone-200/80 bg-white p-5 shadow-xs">
      <div className="flex items-center gap-2">
        <IconSchool size={17} className="text-indigo-600" />
        <h2 className="text-sm font-bold text-stone-900">{t('studentVerify.title')}</h2>
      </div>
      <p className="mt-1 text-xs leading-relaxed text-stone-500">{t('studentVerify.hint')}</p>

      {st.status === 'pending' && st.code ? (
        <div className="mt-3.5 space-y-3.5">
          {/* Target email bar + change/resend controls */}
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl bg-stone-50 px-3 py-2 text-xs ring-1 ring-stone-200/70">
            <div className="flex min-w-0 items-center gap-1.5 text-stone-700">
              <IconMail size={14} className="shrink-0 text-stone-400" />
              <span className="shrink-0 whitespace-nowrap text-stone-500">
                {t('studentVerify.targetEmailLabel')}：
              </span>
              <span className="min-w-0 truncate font-semibold text-stone-900">{st.email}</span>
            </div>
            <div className="flex items-center gap-2">
              {st.email && (
                <button
                  type="button"
                  onClick={() => void requestFor(st.email!)}
                  disabled={busy}
                  className="inline-flex cursor-pointer items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-semibold text-orange-700 hover:bg-orange-50 disabled:opacity-50"
                >
                  <IconRefresh size={12} />
                  {t('studentVerify.resendEmail')}
                </button>
              )}
              <button
                type="button"
                onClick={() => void resetPending()}
                disabled={busy}
                className="cursor-pointer rounded-lg px-2 py-1 text-[11px] font-semibold text-stone-600 hover:bg-stone-200/70 disabled:opacity-50"
              >
                {t('studentVerify.changeEmail')}
              </button>
            </div>
          </div>

          {/* Primary path: 6-digit OTP emailed directly to school mailbox */}
          {st.hasOutbound ? (
            <div
              className={`rounded-2xl p-3.5 ring-1 ${
                st.outboundSent
                  ? 'bg-emerald-50/60 ring-emerald-200/80'
                  : 'bg-amber-50/70 ring-amber-200/80'
              }`}
            >
              <p
                className={`text-xs leading-relaxed font-medium ${
                  st.outboundSent ? 'text-emerald-950' : 'text-amber-950'
                }`}
              >
                {st.outboundSent
                  ? t('studentVerify.outboundSentBanner', { email: st.email ?? '' })
                  : t('studentVerify.outboundNotSentBanner', { email: st.email ?? '' })}
              </p>
              {st.outboundSent && (
                <form onSubmit={(e) => void confirmOtp(e)} className="mt-2.5 flex flex-wrap gap-2">
                  <input
                    type="text"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    maxLength={8}
                    value={otp}
                    onChange={(e) => setOtp(e.target.value)}
                    placeholder={t('studentVerify.otpPlaceholder')}
                    className="min-w-0 flex-1 basis-40 rounded-xl border border-emerald-300 bg-white px-3.5 py-2 font-mono text-sm font-bold tracking-widest text-stone-900 placeholder:font-sans placeholder:text-xs placeholder:font-normal placeholder:tracking-normal focus:border-orange-500 focus:outline-none"
                  />
                  <button
                    type="submit"
                    disabled={verifyingOtp || otp.replace(/\D/g, '').length < 6}
                    className="shrink-0 cursor-pointer whitespace-nowrap rounded-xl bg-orange-600 px-4 py-2 text-xs font-bold text-white shadow-xs hover:bg-orange-700 disabled:opacity-50"
                  >
                    {verifyingOtp ? t('studentVerify.otpVerifying') : t('studentVerify.otpSubmit')}
                  </button>
                  {otpErr && <p className="w-full text-xs font-medium text-red-700">{otpErr}</p>}
                </form>
              )}
            </div>
          ) : (
            st.email && (
              <button
                type="button"
                onClick={() => void requestFor(st.email!)}
                disabled={busy}
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl bg-orange-600 px-3.5 py-2 text-xs font-bold text-white shadow-xs hover:bg-orange-700 disabled:opacity-50"
              >
                <IconSend size={13} />
                {busy ? t('studentVerify.sending') : t('studentVerify.legacySwitchToOutbound')}
              </button>
            )
          )}

          {/* Fallback path: inbound email from school mailbox -> Cloudflare Email Routing */}
          <details
            open={!st.outboundSent}
            className="group rounded-2xl border border-stone-200/80 bg-stone-50/50 p-3.5"
          >
            <summary className="flex cursor-pointer list-none items-center justify-between gap-2 text-xs font-semibold text-stone-700">
              <span>{t('studentVerify.inboundToggle')}</span>
              <IconChevronDown
                size={15}
                className="text-stone-400 transition-transform group-open:rotate-180"
              />
            </summary>
            <div className="mt-3 space-y-3">
              <p className="rounded-xl bg-amber-50 p-2.5 text-xs leading-relaxed text-amber-900 ring-1 ring-amber-200/70">
                {t('studentVerify.pendingInstructions', { address: verifyAddress })}
              </p>

              <div className="flex flex-wrap items-center gap-2 text-xs text-stone-700">
                <span>{t('studentVerify.addressLabel')}：</span>
                <code className="break-all rounded-xl bg-white px-2.5 py-1 font-mono text-xs font-bold text-stone-900 ring-1 ring-stone-200">
                  {verifyAddress}
                </code>
                <button
                  type="button"
                  onClick={async () => {
                    if (await copyToClipboard(verifyAddress)) {
                      toast(t('studentVerify.addressCopied'))
                    }
                  }}
                  className="inline-flex cursor-pointer items-center gap-1 rounded-xl border border-stone-200 bg-white px-2.5 py-1 text-xs font-semibold text-stone-600 hover:bg-stone-50"
                >
                  <IconCopy size={12} />
                  {t('studentVerify.copyAddress')}
                </button>
              </div>

              <div className="flex flex-wrap items-center gap-2 text-xs text-stone-700">
                <span>{t('studentVerify.codeLabel')}：</span>
                <code className="rounded-xl bg-white px-3 py-1 font-mono text-sm font-bold text-stone-900 ring-1 ring-stone-200">
                  {st.code}
                </code>
                <button
                  type="button"
                  onClick={async () => {
                    if (st.code && (await copyToClipboard(st.code))) {
                      toast(t('studentVerify.codeCopied'))
                    }
                  }}
                  className="inline-flex cursor-pointer items-center gap-1 rounded-xl border border-stone-200 bg-white px-2.5 py-1 text-xs font-semibold text-stone-600 hover:bg-stone-50"
                >
                  <IconCopy size={12} />
                  {t('studentVerify.copyCode')}
                </button>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <a
                  href={mailtoHref}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-stone-900 px-3.5 py-2 text-xs font-bold text-white hover:bg-stone-800"
                >
                  <IconMail size={13} />
                  {t('studentVerify.openMailApp')}
                </a>
                <button
                  type="button"
                  onClick={() => void check()}
                  disabled={checking}
                  className="cursor-pointer rounded-xl border border-stone-200 bg-white px-3.5 py-2 text-xs font-bold text-stone-700 hover:bg-stone-50 disabled:opacity-50"
                >
                  {checking ? t('studentVerify.checking') : t('studentVerify.check')}
                </button>
                {checkedAt != null && (
                  <span className="text-xs text-stone-500">
                    {t('studentVerify.stillPendingHint', { address: verifyAddress })}
                  </span>
                )}
              </div>
            </div>
          </details>

          {err && <p className="text-xs font-medium text-red-700">{err}</p>}
        </div>
      ) : (
        <form
          onSubmit={(e) => {
            e.preventDefault()
            void requestFor(email)
          }}
          className="mt-3.5 space-y-2"
        >
          <div className="flex flex-wrap gap-2">
            <input
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder={t('studentVerify.emailPlaceholder')}
              className="min-w-0 flex-1 basis-44 rounded-xl border border-stone-300 bg-white px-3.5 py-2 text-xs focus:border-orange-500 focus:outline-none"
            />
            <button
              type="submit"
              disabled={busy || !email.trim()}
              className="inline-flex shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-xl bg-orange-600 px-4 py-2 text-xs font-bold text-white shadow-xs hover:bg-orange-700 disabled:opacity-50"
            >
              <IconSend size={13} />
              {busy ? t('studentVerify.sending') : t('studentVerify.request')}
            </button>
          </div>
          <p className="text-[11px] leading-relaxed text-stone-500">{t('studentVerify.emailTip')}</p>
          {err && <p className="text-xs font-medium text-red-700">{err}</p>}
        </form>
      )}
    </section>
  )
}
