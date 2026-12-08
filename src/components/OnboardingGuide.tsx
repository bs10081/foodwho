import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Link } from 'react-router'
import { useTranslation } from 'react-i18next'

import { api } from '../lib/api.ts'
import { invalidateCache } from '../lib/cache.ts'
import { markOnboardingSeenLocal } from '../lib/onboarding.ts'
import {
  BrandLogo,
  IconCamera,
  IconCheck,
  IconChevronLeft,
  IconChevronRight,
  IconExternalLink,
  IconLanguages,
  IconMessage,
  IconPencil,
  IconPlus,
  IconSparkles,
  IconStar,
  IconX,
  IconZoomIn,
} from './Icons.tsx'

const STEPS = [
  { key: 'welcome', tint: 'from-orange-50 via-amber-50/80 to-white dark:from-orange-500/15 dark:via-amber-500/5 dark:to-stone-900', pill: 'bg-orange-100/90 text-orange-800 dark:bg-orange-500/20 dark:text-orange-200' },
  { key: 'publish', tint: 'from-amber-50 via-orange-50/70 to-white dark:from-amber-500/15 dark:via-orange-500/5 dark:to-stone-900', pill: 'bg-amber-100/90 text-amber-900 dark:bg-amber-500/20 dark:text-amber-200' },
  { key: 'joinEdit', tint: 'from-emerald-50 via-teal-50/70 to-white dark:from-emerald-500/15 dark:via-teal-500/5 dark:to-stone-900', pill: 'bg-emerald-100/90 text-emerald-800 dark:bg-emerald-500/20 dark:text-emerald-200' },
  { key: 'chatTrack', tint: 'from-sky-50 via-indigo-50/70 to-white dark:from-sky-500/15 dark:via-indigo-500/5 dark:to-stone-900', pill: 'bg-sky-100/90 text-sky-800 dark:bg-sky-500/20 dark:text-sky-200' },
  { key: 'translate', tint: 'from-violet-50 via-sky-50/70 to-white dark:from-violet-500/15 dark:via-sky-500/5 dark:to-stone-900', pill: 'bg-violet-100/90 text-violet-800 dark:bg-violet-500/20 dark:text-violet-200' },
] as const

type StepKey = (typeof STEPS)[number]['key']

/** Animated mini-UI visual stage per onboarding step (zero bloat, 60fps CSS). */
function StepAnimation({ stepKey }: { stepKey: StepKey }) {
  const { i18n } = useTranslation('common')
  const isEn = i18n.language === 'en'

  // Subtle interactive auto-loop toggle for Step 5 translation morph
  const [trFlipped, setTrFlipped] = useState(false)
  useEffect(() => {
    if (stepKey !== 'translate') return
    const timer = setInterval(() => setTrFlipped((v) => !v), 2000)
    return () => clearInterval(timer)
  }, [stepKey])

  if (stepKey === 'welcome') {
    return (
      <div className="relative flex h-48 w-full items-center justify-center overflow-hidden">
        {/* Expanding soft pulse rings */}
        <span className="animate-fw-pulse-ring absolute h-20 w-20 rounded-3xl border-2 border-orange-400/50" />
        <span
          className="animate-fw-pulse-ring absolute h-20 w-20 rounded-3xl border-2 border-amber-400/40"
          style={{ animationDelay: '0.8s' }}
        />

        {/* Floating campus order cards */}
        <div className="animate-fw-float absolute left-2.5 top-4 flex items-center gap-1 whitespace-nowrap rounded-2xl border border-stone-200/90 bg-white/95 px-2.5 py-1.5 text-[10.5px] font-bold text-stone-800 shadow-md sm:left-4 sm:gap-1.5 sm:px-3 sm:text-[11px]">
          <span>🍕</span>
          <span>{isEn ? 'Napoli · 17:00' : '拿坡里 · 17:00'}</span>
          <span className="rounded-full bg-orange-100 px-1.5 py-0.5 text-[10px] text-orange-700">+3</span>
        </div>

        <div className="animate-fw-float-delayed absolute right-2.5 top-7 flex items-center gap-1 whitespace-nowrap rounded-2xl border border-stone-200/90 bg-white/95 px-2.5 py-1.5 text-[10.5px] font-bold text-stone-800 shadow-md sm:right-4 sm:gap-1.5 sm:px-3 sm:text-[11px]">
          <span>🧋</span>
          <span>{isEn ? '50Lan Tea' : '50嵐順路'}</span>
          <span className="rounded-full bg-emerald-100 px-1.5 py-0.5 text-[10px] text-emerald-700">NT$0</span>
        </div>

        <div className="animate-fw-float absolute bottom-4 left-3 flex items-center gap-1 whitespace-nowrap rounded-2xl border border-stone-200/90 bg-white/95 px-2.5 py-1.5 text-[10.5px] font-bold text-stone-700 shadow-md sm:left-6 sm:gap-1.5 sm:px-3 sm:text-[11px]">
          <span>🍱</span>
          <span>{isEn ? 'Bento run' : '便當代買'}</span>
          <span className="text-[10px] text-amber-600">★ 5.0</span>
        </div>

        <div className="animate-fw-float-delayed absolute bottom-5 right-3 flex items-center gap-1 whitespace-nowrap rounded-full bg-stone-900 px-2.5 py-1 text-[10px] font-bold text-white shadow-md sm:right-6 sm:px-3 sm:text-[10.5px]">
          <IconSparkles size={11} className="text-amber-400" />
          <span>{isEn ? 'Share link' : '分享揪團'}</span>
        </div>

        {/* Center Brand Hub */}
        <div className="relative z-10 flex h-16 w-16 items-center justify-center rounded-3xl bg-white shadow-lg ring-1 ring-orange-200">
          <BrandLogo size={42} />
        </div>
      </div>
    )
  }

  if (stepKey === 'publish') {
    return (
      <div className="relative flex h-48 w-full items-center justify-center gap-2.5 px-3 sm:gap-3.5 sm:px-5">
        {/* Left: Original Menu Photo Card with live scan laser */}
        <div className="relative flex h-28 w-24 shrink-0 flex-col justify-between overflow-hidden rounded-2xl border border-amber-300/80 bg-white p-2.5 shadow-md">
          <div className="flex items-center justify-between text-[9px] font-bold text-amber-800">
            <span className="inline-flex items-center gap-0.5">
              <IconCamera size={10} />
              MENU
            </span>
            <IconZoomIn size={10} className="text-orange-500" />
          </div>
          <div className="space-y-1.5">
            <div className="h-1.5 w-14 rounded-full bg-stone-200" />
            <div className="h-1.5 w-16 rounded-full bg-stone-200" />
            <div className="h-1.5 w-11 rounded-full bg-amber-200" />
            <div className="h-1.5 w-15 rounded-full bg-stone-200" />
          </div>
          <div className="text-right text-[9px] font-bold text-orange-600">Original 2×</div>
          {/* Sweeping orange OCR scan bar */}
          <div className="animate-fw-scan pointer-events-none absolute inset-x-1 top-1 h-0.5 rounded-full bg-gradient-to-r from-transparent via-orange-500 to-transparent shadow-[0_0_8px_#f97316]" />
        </div>

        {/* Right: Extracted chips + clickable link pill */}
        <div className="flex min-w-0 flex-1 flex-col gap-2">
          <div
            className="animate-fw-chip-pop flex items-center justify-between gap-2 rounded-xl border border-stone-200/90 bg-white px-2.5 py-1.5 text-xs font-bold text-stone-800 shadow-xs sm:px-3"
            style={{ animationDelay: '0.12s' }}
          >
            <span className="truncate">{isEn ? 'Small Pizza + Wings' : '小披薩＋4雞翅'}</span>
            <span className="shrink-0 whitespace-nowrap text-orange-600 tabular-nums">$199</span>
          </div>
          <div
            className="animate-fw-chip-pop flex items-center justify-between gap-2 rounded-xl border border-stone-200/90 bg-white px-2.5 py-1.5 text-xs font-bold text-stone-800 shadow-xs sm:px-3"
            style={{ animationDelay: '0.26s' }}
          >
            <span className="truncate">{isEn ? 'Egg Tarts (6 pcs)' : '經典原味蛋塔'}</span>
            <span className="shrink-0 whitespace-nowrap text-orange-600 tabular-nums">$199</span>
          </div>
          <div
            className="animate-fw-chip-pop inline-flex max-w-full items-center gap-1.5 self-start rounded-full border border-sky-200 bg-sky-50 px-2.5 py-1 text-[11px] font-bold text-sky-700 shadow-2xs sm:px-3"
            style={{ animationDelay: '0.4s' }}
          >
            <span className="truncate">080076666.com.tw</span>
            <IconExternalLink size={11} className="shrink-0" />
          </div>
        </div>
      </div>
    )
  }

  if (stepKey === 'joinEdit') {
    return (
      <div className="relative flex h-48 w-full flex-col items-center justify-center gap-2.5 px-6">
        {/* Tappable menu chip with animated ripple */}
        <div className="animate-fw-chip-pop relative flex w-full max-w-[270px] items-center justify-between rounded-2xl border border-emerald-300 bg-white px-3.5 py-2.5 shadow-md">
          <div className="flex items-center gap-2 text-xs font-bold text-stone-900">
            <span className="flex h-6 w-6 items-center justify-center rounded-lg bg-orange-100 text-orange-700">
              <IconPlus size={13} />
            </span>
            <span>{isEn ? 'Lamb Noodles (Extra)' : '羊肉麵加麵'}</span>
          </div>
          <div className="relative">
            <span className="animate-fw-tap-ripple pointer-events-none absolute -inset-1 rounded-xl bg-orange-400/50" />
            <span className="relative inline-flex items-center rounded-lg bg-orange-600 px-2 py-0.5 text-[11px] font-extrabold text-white">
              +1
            </span>
          </div>
        </div>

        {/* Manual custom input + editable pill */}
        <div
          className="animate-fw-chip-pop flex w-full max-w-[270px] items-center justify-between gap-2 rounded-2xl border border-stone-200/90 bg-white/95 px-3.5 py-2 text-xs shadow-xs"
          style={{ animationDelay: '0.22s' }}
        >
          <span className="inline-flex items-center gap-1.5 font-semibold text-stone-600">
            <IconPencil size={12} className="text-emerald-600" />
            {isEn ? 'Any custom dish · Edit anytime' : '自由輸入餐點・隨時改單'}
          </span>
          <span className="inline-flex items-center gap-0.5 rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] font-bold text-emerald-700">
            <IconCheck size={10} />
            OK
          </span>
        </div>
      </div>
    )
  }

  if (stepKey === 'chatTrack') {
    return (
      <div className="relative flex h-48 w-full flex-col items-center justify-center gap-2 px-6">
        {/* Animated mini chat exchange */}
        <div className="w-full max-w-[280px] space-y-1.5">
          <div
            className="animate-fw-chip-pop flex items-end gap-1.5"
            style={{ animationDelay: '0.08s' }}
          >
            <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-sky-100 text-[10px] font-bold text-sky-800">
              J
            </span>
            <div className="rounded-2xl rounded-bl-sm border border-stone-200 bg-white px-3 py-1.5 text-[11.5px] font-medium text-stone-800 shadow-2xs">
              {isEn ? 'Can you add a Coke too? 🥤' : '能順便幫我加可樂嗎？🥤'}
            </div>
          </div>

          <div
            className="animate-fw-chip-pop flex justify-end"
            style={{ animationDelay: '0.32s' }}
          >
            <div className="inline-flex items-center gap-1 rounded-2xl rounded-br-sm bg-orange-600 px-3 py-1.5 text-[11.5px] font-semibold text-white shadow-xs">
              <IconMessage size={11} />
              {isEn ? 'Sure! Updated your order ✓' : '沒問題，已幫你改單 ✓'}
            </div>
          </div>
        </div>

        {/* Live animated progress bar + 5 stars */}
        <div
          className="animate-fw-chip-pop mt-1 w-full max-w-[280px] rounded-2xl border border-sky-200/80 bg-white/95 px-3.5 py-2 shadow-xs"
          style={{ animationDelay: '0.48s' }}
        >
          <div className="flex items-center justify-between text-[10px] font-bold text-stone-500">
            <span className="text-orange-600">{isEn ? 'Buying' : '購買中'}</span>
            <span className="text-sky-600">{isEn ? 'At pickup' : '已抵達'}</span>
            <span className="inline-flex items-center gap-0.5 text-amber-600">
              <IconStar size={10} className="fill-amber-400 text-amber-500" />
              5.0
            </span>
          </div>
          <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-stone-100">
            <div className="animate-fw-progress-fill h-full rounded-full bg-gradient-to-r from-orange-500 via-sky-500 to-emerald-500" />
          </div>
        </div>
      </div>
    )
  }

  // Step 5: Live Bilingual AI Translation morph
  return (
    <div className="relative flex h-48 w-full flex-col items-center justify-center gap-3 px-6">
      {/* Animated language pill */}
      <div className="inline-flex items-center gap-1.5 rounded-full border border-violet-200 bg-white px-3 py-1 text-xs font-bold shadow-xs">
        <IconLanguages size={14} className="text-violet-600" />
        <span className={trFlipped ? 'text-stone-400' : 'text-violet-700'}>中文</span>
        <span className="text-stone-300">⇄</span>
        <span className={trFlipped ? 'text-violet-700' : 'text-stone-400'}>EN</span>
        <span className="ml-1 rounded-full bg-sky-100 px-1.5 py-0.5 text-[10px] text-sky-700">
          AI
        </span>
      </div>

      {/* Morphing dish + note card */}
      <div className="w-full max-w-[280px] rounded-2xl border border-violet-200/80 bg-white p-3.5 shadow-md transition-all duration-300">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-extrabold text-stone-900 transition-opacity duration-300">
            {trFlipped ? 'Small Pizza + 4 Wings' : '小披薩＋4隻炸雞翅'}
          </span>
          <span className="rounded-full bg-orange-100 px-2 py-0.5 text-[10px] font-bold text-orange-700">
            NT$199
          </span>
        </div>
        <p className="mt-1 text-[11px] text-stone-500 transition-opacity duration-300">
          {trFlipped ? 'Hawaiian, could you add a Coke?' : '夏威夷，能不能幫我加飲料可樂'}
        </p>
        {trFlipped && (
          <span className="mt-1.5 inline-flex items-center gap-1 text-[10px] font-semibold text-sky-600">
            <IconSparkles size={10} />
            Local AI · Instant
          </span>
        )}
      </div>
    </div>
  )
}

/**
 * Sleek, animated, visual-first 5-step onboarding modal.
 * Minimal copy + 60fps CSS micro-UI scenes + directional slide & mobile swipe.
 */
export function OnboardingGuide({
  open,
  signedIn,
  onClose,
}: {
  open: boolean
  signedIn: boolean
  onClose: () => void
}) {
  const { t } = useTranslation('common')
  const [step, setStep] = useState(0)
  const [dir, setDir] = useState<'next' | 'prev'>('next')
  const touchStartX = useRef<number | null>(null)

  const goTo = (next: number) => {
    const clamped = Math.max(0, Math.min(STEPS.length - 1, next))
    if (clamped === step) return
    setDir(clamped > step ? 'next' : 'prev')
    setStep(clamped)
  }

  const dismiss = () => {
    markOnboardingSeenLocal()
    if (signedIn) {
      void api('/api/me/onboarding-seen', { method: 'POST', body: {} })
        .then(() => invalidateCache('/api/me'))
        .catch(() => {})
    }
    onClose()
  }

  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') dismiss()
      if (e.key === 'ArrowRight') goTo(step + 1)
      if (e.key === 'ArrowLeft') goTo(step - 1)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  if (!open) return null

  const current = STEPS[step]
  const isFirst = step === 0
  const isLast = step === STEPS.length - 1

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label={t('onboarding.modalTitle')}
      className="fixed inset-0 z-[65] flex items-center justify-center bg-stone-950/50 p-4 backdrop-blur-sm"
      onClick={dismiss}
    >
      <div
        className="animate-fw-pop relative flex max-h-[90dvh] w-full max-w-[390px] flex-col overflow-hidden rounded-[28px] border border-stone-200/90 bg-white shadow-2xl"
        onClick={(e) => e.stopPropagation()}
        onTouchStart={(e) => {
          touchStartX.current = e.touches[0]?.clientX ?? null
        }}
        onTouchEnd={(e) => {
          if (touchStartX.current == null) return
          const dx = (e.changedTouches[0]?.clientX ?? 0) - touchStartX.current
          touchStartX.current = null
          if (dx < -45) goTo(step + 1)
          else if (dx > 45) goTo(step - 1)
        }}
      >
        <div className="min-h-0 flex-1 overflow-y-auto">
        {/* Top sleek segmented progress bar + close */}
        <div className={`bg-gradient-to-b ${current.tint} px-5 pt-4`}>
          <div className="flex items-center gap-2">
            <div className="flex flex-1 gap-1.5">
              {STEPS.map((s, idx) => (
                <button
                  key={s.key}
                  type="button"
                  onClick={() => goTo(idx)}
                  aria-label={`Step ${idx + 1}`}
                  className="h-1.5 flex-1 cursor-pointer overflow-hidden rounded-full bg-stone-200/80"
                >
                  <span
                    className={`block h-full rounded-full bg-orange-500 transition-all duration-300 ${
                      idx <= step ? 'w-full' : 'w-0'
                    }`}
                  />
                </button>
              ))}
            </div>
            <button
              type="button"
              onClick={dismiss}
              className="flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-full text-stone-400 transition hover:bg-stone-200/60 hover:text-stone-700"
              aria-label={t('onboarding.skip')}
            >
              <IconX size={15} />
            </button>
          </div>

          {/* Animated visual stage */}
          <div
            key={current.key}
            className={dir === 'next' ? 'animate-fw-slide-next' : 'animate-fw-slide-prev'}
          >
            <StepAnimation stepKey={current.key} />
          </div>
        </div>

        {/* Minimal crisp copy */}
        <div
          key={`copy-${current.key}`}
          className={`px-6 pb-5 pt-2 text-center ${
            dir === 'next' ? 'animate-fw-slide-next' : 'animate-fw-slide-prev'
          }`}
        >
          <h2 className="text-lg font-extrabold tracking-tight text-stone-900">
            {t(`onboarding.steps.${current.key}.title`)}
          </h2>
          <p className="mt-1.5 text-sm leading-relaxed text-stone-500">
            {t(`onboarding.steps.${current.key}.subtitle`)}
          </p>

          <div className="mt-4 flex flex-wrap items-center justify-center gap-1.5">
            {(['tag1', 'tag2', 'tag3'] as const).map((tagKey, idx) => (
              <span
                key={tagKey}
                className={`animate-fw-chip-pop rounded-full px-2.5 py-1 text-[11px] font-bold ${current.pill}`}
                style={{ animationDelay: `${0.08 * (idx + 1)}s` }}
              >
                {t(`onboarding.steps.${current.key}.${tagKey}`)}
              </span>
            ))}
          </div>
        </div>
        </div>

        {/* Clean footer controls */}
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-stone-100 bg-stone-50/60 px-4 py-3.5 sm:px-5">
          {isFirst ? (
            <button
              type="button"
              onClick={dismiss}
              className="shrink-0 cursor-pointer whitespace-nowrap rounded-xl px-3 py-2 text-xs font-semibold text-stone-400 transition hover:bg-stone-100 hover:text-stone-700"
            >
              {t('onboarding.skip')}
            </button>
          ) : (
            <button
              type="button"
              onClick={() => goTo(step - 1)}
              className="inline-flex shrink-0 cursor-pointer items-center gap-1 whitespace-nowrap rounded-xl px-2.5 py-2 text-xs font-semibold text-stone-600 transition hover:bg-stone-100 sm:px-3"
            >
              <IconChevronLeft size={14} />
              {t('onboarding.prev')}
            </button>
          )}

          {isLast ? (
            <div className="ml-auto flex flex-wrap items-center justify-end gap-1.5 sm:gap-2">
              <Link
                to="/publish"
                onClick={dismiss}
                className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-xl border border-orange-200 bg-orange-50 px-2.5 py-2 text-xs font-bold text-orange-800 transition hover:bg-orange-100 sm:px-3"
              >
                <IconPlus size={13} />
                {t('onboarding.goPublish')}
              </Link>
              <button
                type="button"
                onClick={dismiss}
                className="shrink-0 cursor-pointer whitespace-nowrap rounded-xl bg-stone-900 px-3.5 py-2 text-xs font-bold text-white shadow-xs transition hover:bg-stone-800 active:scale-[0.98] sm:px-4"
              >
                {t('onboarding.start')}
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => goTo(step + 1)}
              className="ml-auto inline-flex shrink-0 cursor-pointer items-center gap-1 whitespace-nowrap rounded-xl bg-stone-900 px-4 py-2 text-xs font-bold text-white shadow-xs transition hover:bg-stone-800 active:scale-[0.98]"
            >
              {t('onboarding.next')}
              <IconChevronRight size={14} />
            </button>
          )}
        </div>
      </div>
    </div>,
    document.body,
  )
}
