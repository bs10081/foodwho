import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'

import { api } from '../lib/api.ts'
import { useToast } from '../lib/toast-context.ts'
import { IconFlag, IconX } from './Icons.tsx'

const CATEGORIES = ['troll', 'spam', 'prohibited', 'harassment', 'no_show', 'other'] as const
type Category = (typeof CATEGORIES)[number]

export function ReportModal({
  open,
  onClose,
  kind,
  targetId,
  targetPreview,
  onSubmitted,
}: {
  open: boolean
  onClose: () => void
  kind: 'post' | 'comment' | 'user'
  targetId: string
  targetPreview?: string
  onSubmitted?: () => void
}) {
  const { t } = useTranslation('feed')
  const { toast } = useToast()
  const [category, setCategory] = useState<Category>('troll')
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)

  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    const prev = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    window.addEventListener('keydown', onKey)
    return () => {
      document.body.style.overflow = prev
      window.removeEventListener('keydown', onKey)
    }
  }, [open, onClose])

  if (!open || typeof document === 'undefined') return null

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    setBusy(true)
    setErr(null)
    try {
      await api('/api/guardrails/reports', {
        method: 'POST',
        body: {
          kind,
          targetId,
          category,
          reason: reason.trim() || null,
        },
      })
      toast(t('guardrails.reportSuccess'), 'info')
      setReason('')
      onSubmitted?.()
      onClose()
    } catch {
      setErr(t('actions.reportFailed'))
    } finally {
      setBusy(false)
    }
  }

  return createPortal(
    <div
      className="fixed inset-0 z-[60] flex items-end justify-center bg-stone-950/50 p-0 backdrop-blur-[2px] sm:items-center sm:p-4"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label={t('reportModal.title')}
    >
      <div
        className="animate-fw-pop flex max-h-[88dvh] w-full max-w-md flex-col overflow-hidden rounded-t-3xl bg-white shadow-2xl ring-1 ring-stone-200/80 sm:rounded-3xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="shrink-0 px-5 pt-3 pb-3 sm:pt-5">
          <div className="mx-auto mb-3 h-1 w-10 rounded-full bg-stone-200 sm:hidden" />
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-center gap-2">
              <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-red-50 text-red-600">
                <IconFlag size={15} />
              </span>
              <div>
                <h2 className="text-base font-bold text-stone-900">{t('reportModal.title')}</h2>
                <p className="text-[11px] text-stone-500">{t('reportModal.subtitle')}</p>
              </div>
            </div>
            <button
              type="button"
              onClick={onClose}
              className="cursor-pointer rounded-full p-1.5 text-stone-400 hover:bg-stone-100 hover:text-stone-700"
              aria-label={t('share.close')}
            >
              <IconX size={18} />
            </button>
          </div>
        </div>

        <form
          onSubmit={(e) => void submit(e)}
          className="min-h-0 flex-1 space-y-3.5 overflow-y-auto px-5 pb-[calc(1.25rem+env(safe-area-inset-bottom))] sm:pb-5"
        >
          {targetPreview && (
            <p className="line-clamp-2 rounded-2xl bg-stone-50 px-3 py-2 text-xs text-stone-600 ring-1 ring-stone-200/70">
              {targetPreview}
            </p>
          )}

          <div>
            <p className="mb-2 text-xs font-bold text-stone-700">{t('reportModal.reasonLabel')}</p>
            <div className="grid grid-cols-2 gap-1.5">
              {CATEGORIES.map((cat) => (
                <button
                  key={cat}
                  type="button"
                  onClick={() => setCategory(cat)}
                  className={`cursor-pointer rounded-xl border px-3 py-2 text-left text-xs font-semibold transition ${
                    category === cat
                      ? 'border-orange-500 bg-orange-50 text-orange-800 shadow-2xs'
                      : 'border-stone-200 bg-white text-stone-600 hover:border-stone-300 hover:bg-stone-50'
                  }`}
                >
                  {t(`reportModal.categories.${cat}`)}
                </button>
              ))}
            </div>
          </div>

          <label className="block">
            <span className="text-xs font-bold text-stone-700">{t('reportModal.noteLabel')}</span>
            <textarea
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              maxLength={200}
              rows={2}
              placeholder={t('reportModal.notePlaceholder')}
              className="mt-1.5 w-full resize-none rounded-xl border border-stone-300 bg-white px-3 py-2 text-xs leading-relaxed focus:border-orange-500 focus:outline-none focus:ring-2 focus:ring-orange-500/20"
            />
          </label>

          <p className="text-[11px] leading-relaxed text-stone-400">
            {t('reportModal.reviewHint')}
          </p>

          {err && <p className="text-xs font-medium text-red-700">{err}</p>}

          <div className="flex justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={onClose}
              className="cursor-pointer rounded-xl border border-stone-200 bg-white px-4 py-2 text-xs font-semibold text-stone-600 hover:bg-stone-50"
            >
              {t('actions.cancel')}
            </button>
            <button
              type="submit"
              disabled={busy}
              className="cursor-pointer rounded-xl bg-red-600 px-4 py-2 text-xs font-bold text-white shadow-xs hover:bg-red-700 disabled:opacity-50"
            >
              {busy ? t('reportModal.submitting') : t('reportModal.submit')}
            </button>
          </div>
        </form>
      </div>
    </div>,
    document.body,
  )
}
