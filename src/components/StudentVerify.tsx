import { useCallback, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { api } from '../lib/api.ts'

type Status = {
  status: 'none' | 'pending' | 'verified'
  code?: string
  expiresAt?: number
  school?: string
}

/**
 * R3 student verification (inbound email). The user proves school-email
 * ownership by sending a one-time code FROM their school mailbox TO an
 * inbound address; an Email Worker matches it and auto-verifies. Avoids
 * relying on outbound magic-link delivery to school domains.
 */
export function StudentVerifyPanel() {
  const { t } = useTranslation('settings')
  const [st, setSt] = useState<Status | null>(null)
  const [email, setEmail] = useState('')
  const [busy, setBusy] = useState(false)
  const [checking, setChecking] = useState(false)
  const [checkedAt, setCheckedAt] = useState<number | null>(null)
  const [err, setErr] = useState<string | null>(null)

  const load = useCallback(() => {
    api<Status>('/api/me/verify-school')
      .then((r) => setSt(r))
      .catch(() => setSt(null))
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  async function request() {
    setBusy(true)
    setErr(null)
    try {
      const r = await api<Status>('/api/me/verify-school', {
        method: 'POST',
        body: { email },
      })
      setSt(r)
    } catch {
      setErr(t('studentVerify.failed'))
    } finally {
      setBusy(false)
    }
  }

  async function check() {
    setChecking(true)
    try {
      await load()
      setCheckedAt(Date.now())
    } finally {
      setChecking(false)
    }
  }

  if (!st) return null

  if (st.status === 'verified') {
    return (
      <section className="rounded-lg border border-emerald-200 bg-emerald-50 p-4">
        <p className="text-sm font-semibold text-emerald-800">
          🎓 {t('studentVerify.verified', { school: st.school ?? '' })}
        </p>
      </section>
    )
  }

  return (
    <section className="rounded-lg border border-stone-200 bg-white p-4">
      <h2 className="text-base font-semibold">{t('studentVerify.title')}</h2>
      <p className="mt-1 text-xs text-stone-500">{t('studentVerify.hint')}</p>
      {st.status === 'pending' && st.code ? (
        <div className="mt-3 space-y-2">
          <p className="rounded-md bg-amber-50 p-3 text-sm text-amber-900">
            {t('studentVerify.pendingInstructions')}
          </p>
          <p className="text-sm text-stone-700">
            {t('studentVerify.codeLabel')}：
            <code className="rounded bg-stone-100 px-2 py-0.5 font-mono text-stone-800">
              {st.code}
            </code>
          </p>
          <div className="flex items-center gap-2">
            <button
              onClick={() => void check()}
              disabled={checking}
              className="cursor-pointer rounded-md border border-stone-300 bg-white px-3 py-1.5 text-sm hover:bg-stone-50 disabled:opacity-50"
            >
              {checking ? t('studentVerify.checking') : t('studentVerify.check')}
            </button>
            {checkedAt != null && (
              <span className="text-xs text-stone-500">
                {t('studentVerify.stillPendingHint')}
              </span>
            )}
          </div>
        </div>
      ) : (
        <div className="mt-3 space-y-2">
          <input
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder={t('studentVerify.emailPlaceholder')}
            className="w-full rounded-md border border-stone-300 bg-white px-3 py-2 text-sm"
          />
          <button
            onClick={() => void request()}
            disabled={busy || !email}
            className="cursor-pointer rounded-md bg-orange-600 px-3 py-1.5 text-sm font-semibold text-white hover:bg-orange-700 disabled:opacity-50"
          >
            {t('studentVerify.request')}
          </button>
          {err && <p className="text-sm text-red-700">{err}</p>}
        </div>
      )}
    </section>
  )
}
