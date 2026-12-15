import { useState } from 'react'

import { IconSparkles, IconX } from './Icons.tsx'

/**
 * Lightweight, 1-time dismissible contextual tip banner ("Just-in-Time" onboarding).
 * Persisted in localStorage so newcomers learn features at the exact moment they use them,
 * without ever blocking their flow with a modal.
 */
export function ContextualTip({
  id,
  text,
  tone = 'amber',
}: {
  id: string
  text: string
  tone?: 'amber' | 'sky' | 'orange'
}) {
  const storageKey = `foodwho:tip_seen:${id}`
  const [dismissed, setDismissed] = useState<boolean>(() => {
    try {
      return localStorage.getItem(storageKey) === '1'
    } catch {
      return false
    }
  })

  if (dismissed) return null

  function close() {
    setDismissed(true)
    try {
      localStorage.setItem(storageKey, '1')
    } catch {
      /* ignore */
    }
  }

  const toneCls =
    tone === 'sky'
      ? 'border-sky-200/80 bg-sky-50/70 text-sky-900 dark:border-sky-500/30 dark:bg-sky-500/12 dark:text-sky-200'
      : tone === 'orange'
        ? 'border-orange-200/80 bg-orange-50/70 text-orange-900 dark:border-orange-500/30 dark:bg-orange-500/12 dark:text-orange-200'
        : 'border-amber-200/80 bg-amber-50/75 text-amber-900 dark:border-amber-500/30 dark:bg-amber-500/12 dark:text-amber-200'

  return (
    <div
      className={`flex items-center justify-between gap-2.5 rounded-2xl border px-3.5 py-2 text-[11.5px] leading-snug ${toneCls}`}
    >
      <div className="flex min-w-0 items-center gap-2">
        <IconSparkles size={13} className="shrink-0 opacity-85" />
        <span className="min-w-0 font-medium">{text}</span>
      </div>
      <button
        type="button"
        onClick={close}
        aria-label="Dismiss tip"
        className="flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-lg opacity-70 transition hover:bg-black/5 hover:opacity-100 dark:hover:bg-white/10"
      >
        <IconX size={12} />
      </button>
    </div>
  )
}
