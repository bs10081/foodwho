import { useEffect, useState } from 'react'
import { Link, useSearchParams } from 'react-router'
import { useTranslation } from 'react-i18next'

import { api } from '../lib/api.ts'
import { invalidateCache } from '../lib/cache.ts'
import { IconCheck, IconSchool } from '../components/Icons.tsx'

type Preview =
  | { valid: true; schoolName: string; maskedEmail: string; expiresAt: number }
  | { valid: false; reason: 'not_found' | 'expired' | 'already_verified'; schoolName?: string }

export function VerifySchoolPage() {
  const { t } = useTranslation('settings')
  const [params] = useSearchParams()
  const token = (params.get('token') ?? '').trim()

  const [preview, setPreview] = useState<Preview | null>(() =>
    token ? null : { valid: false, reason: 'not_found' },
  )
  const [confirming, setConfirming] = useState(false)
  const [confirmedSchool, setConfirmedSchool] = useState<string | null>(null)
  const [err, setErr] = useState<string | null>(null)

  useEffect(() => {
    if (!token) return
    let cancelled = false
    api<Preview>(`/api/schools/verify-preview?token=${encodeURIComponent(token)}`)
      .then((res) => {
        if (!cancelled) setPreview(res)
      })
      .catch(() => {
        if (!cancelled) setPreview({ valid: false, reason: 'not_found' })
      })
    return () => {
      cancelled = true
    }
  }, [token])

  async function confirm() {
    setConfirming(true)
    setErr(null)
    try {
      const res = await api<{ ok: boolean; schoolName: string }>('/api/schools/verify-confirm', {
        method: 'POST',
        body: { token },
      })
      setConfirmedSchool(res.schoolName)
      invalidateCache('/api/me')
    } catch {
      setErr(t('studentVerify.confirmPage.expired'))
    } finally {
      setConfirming(false)
    }
  }

  return (
    <div className="mx-auto max-w-md py-8 animate-fw-fade-up">
      <div className="rounded-3xl border border-stone-200/80 bg-white p-6 shadow-sm">
        <div className="flex items-center gap-2.5">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-indigo-50 text-indigo-600">
            <IconSchool size={20} />
          </span>
          <h1 className="min-w-0 text-lg font-extrabold text-stone-900">
            {t('studentVerify.confirmPage.title')}
          </h1>
        </div>

        {!preview ? (
          <p className="mt-4 text-sm text-stone-500">{t('studentVerify.confirmPage.loading')}</p>
        ) : confirmedSchool ? (
          <div className="mt-5 space-y-4">
            <div className="flex items-start gap-3 rounded-2xl bg-emerald-50 p-4 ring-1 ring-emerald-200/80">
              <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-emerald-600 text-white">
                <IconCheck size={16} />
              </span>
              <div>
                <p className="text-sm font-bold text-emerald-900">
                  {t('studentVerify.confirmPage.successTitle')}
                </p>
                <p className="mt-1 text-xs leading-relaxed text-emerald-800">
                  {t('studentVerify.confirmPage.successDesc', { school: confirmedSchool })}
                </p>
              </div>
            </div>
            <div className="flex flex-wrap gap-2">
              <Link
                to="/"
                className="inline-flex flex-1 items-center justify-center rounded-xl bg-orange-600 px-4 py-2.5 text-sm font-bold text-white hover:bg-orange-700"
              >
                {t('studentVerify.confirmPage.backHome')}
              </Link>
              <Link
                to="/me"
                className="inline-flex items-center justify-center rounded-xl border border-stone-200 bg-white px-4 py-2.5 text-sm font-bold text-stone-700 hover:bg-stone-50"
              >
                {t('studentVerify.confirmPage.backProfile')}
              </Link>
            </div>
          </div>
        ) : preview.valid ? (
          <div className="mt-4 space-y-4">
            <p className="text-sm leading-relaxed text-stone-600">
              {t('studentVerify.confirmPage.prompt', {
                email: preview.maskedEmail,
                school: preview.schoolName,
              })}
            </p>
            {err && <p className="text-xs font-medium text-red-700">{err}</p>}
            <button
              type="button"
              onClick={() => void confirm()}
              disabled={confirming}
              className="w-full cursor-pointer rounded-xl bg-orange-600 px-4 py-3 text-sm font-bold text-white shadow-xs hover:bg-orange-700 disabled:opacity-50"
            >
              {confirming
                ? t('studentVerify.confirmPage.confirming')
                : t('studentVerify.confirmPage.confirmButton')}
            </button>
          </div>
        ) : (
          <div className="mt-4 space-y-4">
            <p className="rounded-2xl bg-stone-50 p-4 text-sm leading-relaxed text-stone-700 ring-1 ring-stone-200/80">
              {preview.reason === 'already_verified'
                ? t('studentVerify.confirmPage.alreadyVerified', {
                    school: preview.schoolName ?? '',
                  })
                : preview.reason === 'expired'
                  ? t('studentVerify.confirmPage.expired')
                  : t('studentVerify.confirmPage.notFound')}
            </p>
            <div className="flex flex-wrap gap-2">
              <Link
                to="/me"
                className="inline-flex flex-1 items-center justify-center rounded-xl bg-orange-600 px-4 py-2.5 text-sm font-bold text-white hover:bg-orange-700"
              >
                {t('studentVerify.confirmPage.backProfile')}
              </Link>
              <Link
                to="/"
                className="inline-flex items-center justify-center rounded-xl border border-stone-200 bg-white px-4 py-2.5 text-sm font-bold text-stone-700 hover:bg-stone-50"
              >
                {t('studentVerify.confirmPage.backHome')}
              </Link>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
