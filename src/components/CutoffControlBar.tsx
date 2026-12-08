import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import { api, ApiError } from '../lib/api.ts'
import { invalidateCache } from '../lib/cache.ts'
import { tgHapticImpact, tgHapticNotify } from '../lib/telegram.ts'
import { formatClock } from '../lib/time.ts'
import { useToast } from '../lib/toast-context.ts'
import { IconClock } from './Icons.tsx'

function toLocalDatetimeInput(ms: number): string {
  const d = new Date(ms)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
}

/**
 * Author quick controls for extending cutoff (+15m / +30m / +1h / custom)
 * or closing early. Also reopens recently closed/expired posts when extended!
 */
export function CutoffControlBar({
  postId,
  label,
  status,
  cutoffAt,
  compact = false,
  onUpdated,
}: {
  postId: string
  label?: string
  status: string
  cutoffAt: number | null
  compact?: boolean
  onUpdated: () => Promise<void> | void
}) {
  const { t, i18n } = useTranslation('feed')
  const { toast } = useToast()
  const lang = i18n.language

  const [busy, setBusy] = useState(false)
  const [confirmEarly, setConfirmEarly] = useState(false)
  const [customOpen, setCustomOpen] = useState(false)
  const [customValue, setCustomValue] = useState('')
  const [error, setError] = useState<string | null>(null)

  const isOpen = status === 'open'
  const isClosedOrExpired = status === 'closed' || status === 'expired'

  async function runExtend(addMinutes: number) {
    if (busy) return
    setBusy(true)
    setError(null)
    setConfirmEarly(false)
    tgHapticImpact('light')
    try {
      const res = await api<{ cutoff_at: number; reopened?: boolean }>(
        `/api/posts/${postId}/cutoff`,
        {
          method: 'POST',
          body: { action: 'extend', addMinutes },
        },
      )
      tgHapticNotify('success')
      const clock = formatClock(res.cutoff_at, lang)
      toast(
        res.reopened
          ? t('cutoffControl.reopenedToast', { time: clock })
          : t('cutoffControl.extendedToast', { time: clock }),
      )
      invalidateCache('/api/posts/')
      invalidateCache('/api/orders/')
      await onUpdated()
    } catch (err) {
      tgHapticNotify('error')
      if (err instanceof ApiError && err.code === 'active_posts_limit') {
        setError(t('compose.activeLimit'))
      } else {
        setError(t('cutoffControl.failed'))
      }
    } finally {
      setBusy(false)
    }
  }

  async function submitCustom(e: React.FormEvent) {
    e.preventDefault()
    if (busy || !customValue) return
    const ms = new Date(customValue).getTime()
    if (!Number.isFinite(ms) || ms <= Date.now()) {
      setError(t('cutoffControl.mustBeFuture'))
      return
    }
    setBusy(true)
    setError(null)
    try {
      const res = await api<{ cutoff_at: number; reopened?: boolean }>(
        `/api/posts/${postId}/cutoff`,
        {
          method: 'POST',
          body: { action: 'set', cutoffAt: ms },
        },
      )
      tgHapticNotify('success')
      setCustomOpen(false)
      const clock = formatClock(res.cutoff_at, lang)
      toast(
        res.reopened
          ? t('cutoffControl.reopenedToast', { time: clock })
          : t('cutoffControl.extendedToast', { time: clock }),
      )
      invalidateCache('/api/posts/')
      invalidateCache('/api/orders/')
      await onUpdated()
    } catch (err) {
      tgHapticNotify('error')
      if (err instanceof ApiError && err.code === 'cutoff_must_be_future') {
        setError(t('cutoffControl.mustBeFuture'))
      } else if (err instanceof ApiError && err.code === 'active_posts_limit') {
        setError(t('compose.activeLimit'))
      } else {
        setError(t('cutoffControl.failed'))
      }
    } finally {
      setBusy(false)
    }
  }

  async function runCloseEarly() {
    if (busy) return
    setBusy(true)
    setError(null)
    tgHapticImpact('medium')
    try {
      await api(`/api/posts/${postId}/cutoff`, {
        method: 'POST',
        body: { action: 'close_early' },
      })
      tgHapticNotify('success')
      setConfirmEarly(false)
      toast(t('cutoffControl.closedEarlyToast'))
      invalidateCache('/api/posts/')
      invalidateCache('/api/orders/')
      await onUpdated()
    } catch {
      tgHapticNotify('error')
      setError(t('cutoffControl.failed'))
    } finally {
      setBusy(false)
    }
  }

  function openCustomPicker() {
    const base = Math.max(cutoffAt ?? Date.now(), Date.now()) + 30 * 60_000
    setCustomValue(toLocalDatetimeInput(base))
    setCustomOpen((v) => !v)
    setConfirmEarly(false)
    setError(null)
  }

  return (
    <div
      className={`rounded-2xl border border-amber-200/80 bg-amber-50/50 dark:border-amber-500/30 dark:bg-amber-950/25 ${
        compact ? 'p-3' : 'p-3.5'
      }`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5 text-xs font-bold text-amber-950 dark:text-amber-200">
          <IconClock size={14} className="shrink-0 text-orange-600 dark:text-orange-400" />
          <span className="truncate">
            {label
              ? t('cutoffControl.titleWithLabel', { label })
              : t('cutoffControl.title')}
          </span>
          {cutoffAt != null && isOpen && (
            <span className="shrink-0 rounded-full bg-white px-2 py-0.5 text-[11px] font-semibold text-stone-600 ring-1 ring-amber-200/80 tabular-nums dark:bg-stone-900 dark:text-stone-300 dark:ring-amber-500/30">
              {formatClock(cutoffAt, lang)}
            </span>
          )}
          {isClosedOrExpired && (
            <span className="shrink-0 rounded-full bg-stone-200/80 px-2 py-0.5 text-[10.5px] font-bold text-stone-600 dark:bg-stone-800 dark:text-stone-300">
              {t('cutoffControl.currentlyClosed')}
            </span>
          )}
        </div>
      </div>

      {isClosedOrExpired && (
        <p className="mt-1 text-[11px] leading-relaxed text-amber-900/80 dark:text-amber-300/85">
          {t('cutoffControl.reopenHint')}
        </p>
      )}

      <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
        {[15, 30, 60].map((mins) => (
          <button
            key={mins}
            type="button"
            disabled={busy}
            onClick={() => void runExtend(mins)}
            className="cursor-pointer rounded-xl border border-orange-200 bg-white px-2.5 py-1.5 text-xs font-bold text-orange-700 shadow-2xs transition hover:border-orange-300 hover:bg-orange-50 active:scale-[0.98] disabled:opacity-50 tabular-nums dark:border-orange-500/35 dark:bg-stone-900 dark:text-orange-300 dark:hover:bg-orange-500/15"
          >
            {mins === 60 ? t('cutoffControl.plus1h') : t('cutoffControl.plusMin', { mins })}
          </button>
        ))}

        <button
          type="button"
          disabled={busy}
          onClick={openCustomPicker}
          className="cursor-pointer rounded-xl border border-stone-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-stone-700 transition hover:bg-stone-50 disabled:opacity-50 dark:border-stone-700 dark:bg-stone-900 dark:text-stone-200 dark:hover:bg-stone-800"
        >
          {t('cutoffControl.customBtn')}
        </button>

        {isOpen && !confirmEarly && (
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              setConfirmEarly(true)
              setCustomOpen(false)
            }}
            className="ml-auto cursor-pointer rounded-xl border border-stone-300 bg-stone-900 px-3 py-1.5 text-xs font-bold text-white transition hover:bg-stone-800 active:scale-[0.98] disabled:opacity-50 dark:border-stone-600 dark:bg-stone-100 dark:text-stone-900 dark:hover:bg-white"
          >
            {t('cutoffControl.closeEarlyBtn')}
          </button>
        )}
      </div>

      {confirmEarly && isOpen && (
        <div className="mt-2.5 flex flex-wrap items-center gap-2 rounded-xl border border-amber-300/80 bg-white px-3 py-2 text-xs dark:border-amber-500/40 dark:bg-stone-900">
          <span className="flex-1 font-semibold text-stone-700 dark:text-stone-200">
            {t('cutoffControl.closeEarlyConfirm')}
          </span>
          <button
            type="button"
            disabled={busy}
            onClick={() => void runCloseEarly()}
            className="cursor-pointer rounded-lg bg-stone-900 px-3 py-1 font-bold text-white hover:bg-stone-800 disabled:opacity-50 dark:bg-stone-100 dark:text-stone-900 dark:hover:bg-white"
          >
            {t('cutoffControl.closeEarlyYes')}
          </button>
          <button
            type="button"
            onClick={() => setConfirmEarly(false)}
            className="cursor-pointer rounded-lg border border-stone-200 px-2.5 py-1 font-semibold text-stone-600 hover:bg-stone-50 dark:border-stone-700 dark:text-stone-300 dark:hover:bg-stone-800"
          >
            {t('orders.reviewCancel')}
          </button>
        </div>
      )}

      {customOpen && (
        <form
          onSubmit={(e) => void submitCustom(e)}
          className="mt-2.5 flex flex-wrap items-center gap-2 rounded-xl border border-stone-200 bg-white p-2.5"
        >
          <input
            type="datetime-local"
            required
            value={customValue}
            onChange={(e) => setCustomValue(e.target.value)}
            className="min-w-0 flex-1 rounded-lg border border-stone-300 bg-white px-2.5 py-1.5 text-xs text-stone-900 focus:border-orange-500 focus:outline-none"
          />
          <button
            type="submit"
            disabled={busy}
            className="cursor-pointer rounded-lg bg-orange-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-orange-700 disabled:opacity-50"
          >
            {t('cutoffControl.applyBtn')}
          </button>
        </form>
      )}

      {error && (
        <p role="alert" className="mt-2 text-xs font-medium text-red-700">
          {error}
        </p>
      )}
    </div>
  )
}
