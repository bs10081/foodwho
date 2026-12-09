import { useCallback, useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { Link } from 'react-router'
import { useTranslation } from 'react-i18next'

import { api } from '../lib/api.ts'
import { invalidateCache } from '../lib/cache.ts'
import { markOnboardingSeenLocal } from '../lib/onboarding.ts'
import { tgHapticNotify, tgHapticSelection } from '../lib/telegram.ts'
import {
  BrandLogo,
  IconCheck,
  IconCheckCircle,
  IconChevronRight,
  IconMapPin,
  IconMessage,
  IconPlus,
  IconSparkles,
  IconStore,
  IconX,
} from './Icons.tsx'

type TourHotspot = 'publish' | 'orders' | 'chat'
type Stage = 'spotlight' | 'quest_join' | 'quest_reply' | 'quest_settle' | 'complete'

type RectBox = { top: number; left: number; width: number; height: number }

const HOTSPOTS: TourHotspot[] = ['publish', 'orders', 'chat']

function findVisibleRect(tourKey: TourHotspot): RectBox | null {
  if (typeof document === 'undefined') return null
  const nodes = document.querySelectorAll<HTMLElement>(`[data-tour="${tourKey}"]`)
  for (const el of nodes) {
    const r = el.getBoundingClientRect()
    if (r.width > 0 && r.height > 0) {
      const pad = 6
      return {
        top: Math.max(4, r.top - pad),
        left: Math.max(4, r.left - pad),
        width: r.width + pad * 2,
        height: r.height + pad * 2,
      }
    }
  }
  return null
}

/**
 * Interactive Game-Style Onboarding Quest + Live UI Spotlight:
 * 1. Highlights real buttons on screen (Publish / Orders / Chat) with a live spotlight cutout.
 * 2. Lets newcomers play through a 3-step zero-risk mock campus order (+1 -> Quick Reply -> Settle).
 * 3. Always skippable in 1 tap or Escape, zero DB writes during the sandbox quest.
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
  const { i18n } = useTranslation('common')
  const isEn = i18n.language === 'en'

  const [stage, setStage] = useState<Stage>('spotlight')
  const [hotspotIdx, setHotspotIdx] = useState(0)
  const [spotlightRect, setSpotlightRect] = useState<RectBox | null>(null)

  // Playable sandbox quest state (100% local, zero API writes)
  const [menuOpen, setMenuOpen] = useState(false)
  const [pickedDrink, setPickedDrink] = useState<{ name: string; price: number } | null>(null)
  const [repliedText, setRepliedText] = useState<string | null>(null)
  const [settled, setSettled] = useState(false)

  const resetSandbox = useCallback(() => {
    setStage('spotlight')
    setHotspotIdx(0)
    setMenuOpen(false)
    setPickedDrink(null)
    setRepliedText(null)
    setSettled(false)
  }, [])

  const dismiss = useCallback(() => {
    markOnboardingSeenLocal()
    if (signedIn) {
      void api('/api/me/onboarding-seen', { method: 'POST' })
        .then(() => invalidateCache('/api/me'))
        .catch(() => {})
    }
    onClose()
    setTimeout(resetSandbox, 150)
  }, [signedIn, onClose, resetSandbox])

  // Measure real UI target for Live Spotlight
  const activeHotspot = HOTSPOTS[hotspotIdx] ?? 'publish'
  useEffect(() => {
    if (!open || stage !== 'spotlight') {
      return
    }
    const measure = () => setSpotlightRect(findVisibleRect(activeHotspot))
    measure()
    window.addEventListener('resize', measure)
    window.addEventListener('scroll', measure, true)
    return () => {
      window.removeEventListener('resize', measure)
      window.removeEventListener('scroll', measure, true)
    }
  }, [open, stage, activeHotspot])

  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') dismiss()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, dismiss])

  if (!open) return null

  const progressIndex =
    stage === 'spotlight'
      ? 0
      : stage === 'quest_join'
        ? 1
        : stage === 'quest_reply'
          ? 2
          : stage === 'quest_settle'
            ? 3
            : 4

  const hotspotCopy: Record<TourHotspot, { badge: string; title: string; desc: string }> = {
    publish: isEn
      ? {
          badge: 'Live Highlight 1/3',
          title: 'Tap here to start a group run or request',
          desc: 'Paste one natural sentence (or a menu photo / Google Maps link) and AI fills the whole form for you.',
        }
      : {
          badge: '介面導覽 1/3',
          title: '點這裡發起「我要去買」或「求代買」',
          desc: '直接貼一句自然描述（或拍菜單、貼 Google Maps 連結），AI 會幫你自動填好整份團購表單！',
        },
    orders: isEn
      ? {
          badge: 'Live Highlight 2/3',
          title: 'Track active orders in real time',
          desc: 'Your in-progress orders jump straight to the front, with live status steps from Buying to Settled.',
        }
      : {
          badge: '介面導覽 2/3',
          title: '在「訂單」即時追蹤購買與取餐進度',
          desc: '開啟就會自動切到目前進行中的訂單，從開始購買、送達取貨點到結清一目了然。',
        },
    chat: isEn
      ? {
          badge: 'Live Highlight 3/3',
          title: 'Dedicated order chat with smart replies',
          desc: 'Coordinate pickup details, share bank/LINE info only when you choose, and reply in one tap.',
        }
      : {
          badge: '介面導覽 3/3',
          title: '點聊天氣泡隨時與跑腿者／買家聯繫',
          desc: '集中管理所有訂單對話，支援 AI 情境快捷回覆，必要時也能一鍵開啟收款或聯絡方式分享。',
        },
  }

  // Compute safe coachmark position for Live Spotlight
  const vh = typeof window !== 'undefined' ? window.innerHeight : 800
  const vw = typeof window !== 'undefined' ? window.innerWidth : 400
  const rect = stage === 'spotlight' ? spotlightRect : null
  const showCardAbove = rect ? rect.top > vh * 0.52 : false
  const coachStyle: React.CSSProperties | undefined = rect
    ? {
        position: 'fixed',
        left: Math.min(Math.max(12, rect.left + rect.width / 2 - 180), Math.max(12, vw - 372)),
        width: Math.min(360, vw - 24),
        ...(showCardAbove
          ? { bottom: Math.max(16, vh - rect.top + 14) }
          : { top: Math.min(vh - 240, rect.top + rect.height + 14) }),
      }
    : undefined

  // Stage 0: Live UI Spotlight overlay
  if (stage === 'spotlight') {
    const info = hotspotCopy[activeHotspot]
    const isLastHotspot = hotspotIdx >= HOTSPOTS.length - 1
    return createPortal(
      <div
        role="dialog"
        aria-modal="true"
        aria-label={isEn ? 'Interactive guide' : '互動式新手教學'}
        className="fixed inset-0 z-[70]"
      >
        {/* Dimmed backdrop when no target rect is visible */}
        {!rect && <div className="fixed inset-0 bg-stone-950/70 backdrop-blur-[2px]" />}

        {/* Real UI Spotlight Cutout */}
        {rect && (
          <div
            aria-hidden="true"
            className="pointer-events-none fixed rounded-2xl ring-2 ring-orange-400 transition-all duration-300"
            style={{
              top: rect.top,
              left: rect.left,
              width: rect.width,
              height: rect.height,
              boxShadow: '0 0 0 9999px rgba(12, 10, 9, 0.72), 0 0 24px rgba(249, 115, 22, 0.55)',
            }}
          />
        )}

        {/* Floating Coachmark Card */}
        <div
          style={coachStyle}
          className={`${
            rect ? '' : 'fixed left-1/2 top-1/2 w-[min(360px,calc(100vw-24px))] -translate-x-1/2 -translate-y-1/2'
          } animate-fw-pop z-[71] overflow-hidden rounded-3xl border border-stone-200/90 bg-white p-4 shadow-2xl dark:border-stone-700 dark:bg-stone-900`}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1 rounded-full bg-orange-100/90 px-2.5 py-0.5 text-[11px] font-extrabold text-orange-800 dark:bg-orange-500/20 dark:text-orange-300">
              <IconSparkles size={11} />
              {info.badge}
            </span>
            <button
              type="button"
              onClick={dismiss}
              className="inline-flex cursor-pointer items-center gap-1 rounded-full px-2 py-1 text-[11px] font-semibold text-stone-400 transition hover:bg-stone-100 hover:text-stone-700 dark:hover:bg-stone-800 dark:hover:text-stone-200"
            >
              <span>{isEn ? 'Skip' : '跳過教學'}</span>
              <IconX size={13} />
            </button>
          </div>

          <h3 className="mt-2.5 text-sm font-extrabold text-stone-900 dark:text-stone-50">
            {info.title}
          </h3>
          <p className="mt-1 text-xs leading-relaxed text-stone-500 dark:text-stone-300">
            {info.desc}
          </p>

          {/* Hotspot indicator pills */}
          <div className="mt-3 flex items-center gap-1.5">
            {HOTSPOTS.map((h, i) => (
              <button
                key={h}
                type="button"
                onClick={() => {
                  tgHapticSelection()
                  setHotspotIdx(i)
                }}
                className={`h-1.5 cursor-pointer rounded-full transition-all ${
                  i === hotspotIdx
                    ? 'w-6 bg-orange-500'
                    : 'w-2 bg-stone-200 hover:bg-stone-300 dark:bg-stone-700'
                }`}
                aria-label={h}
              />
            ))}
          </div>

          <div className="mt-3.5 flex items-center justify-between gap-2 border-t border-stone-100 pt-3 dark:border-stone-800">
            <button
              type="button"
              onClick={() => {
                tgHapticSelection()
                setStage('quest_join')
              }}
              className="cursor-pointer rounded-xl px-2.5 py-1.5 text-xs font-bold text-orange-700 transition hover:bg-orange-50 dark:text-orange-300 dark:hover:bg-orange-500/15"
            >
              {isEn ? 'Try 20s mini-quest' : '直接試玩 20 秒模擬下單'}
            </button>

            <button
              type="button"
              onClick={() => {
                tgHapticSelection()
                if (!isLastHotspot) {
                  setHotspotIdx((i) => i + 1)
                } else {
                  setStage('quest_join')
                }
              }}
              className="inline-flex cursor-pointer items-center gap-1 rounded-xl bg-gradient-to-r from-orange-600 to-orange-500 px-3.5 py-2 text-xs font-bold text-white shadow-xs transition hover:from-orange-700 hover:to-orange-600"
            >
              <span>
                {!isLastHotspot
                  ? isEn
                    ? 'Next tip'
                    : '下一個亮點'
                  : isEn
                    ? 'Start mini-quest'
                    : '開始模擬演練'}
              </span>
              <IconChevronRight size={14} />
            </button>
          </div>
        </div>
      </div>,
      document.body,
    )
  }

  // Stages 1..4: Playable Sandbox Quest Modal
  const mockDrinks = isEn
    ? [
        { name: 'Four Seasons Oolong (Less Sugar)', price: 35 },
        { name: 'Boba Milk Tea (Half Ice)', price: 55 },
      ]
    : [
        { name: '四季春青茶（微糖微冰）', price: 35 },
        { name: '波霸奶茶（半糖少冰）', price: 55 },
      ]

  const quickReplies = isEn
    ? ['On my way to pick it up!', 'Please leave it at the 1F table, thanks!']
    : ['好，我馬上去拿！', '麻煩放一樓桌上，謝謝！']

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label={isEn ? 'Interactive Sandbox Quest' : '互動式新手實戰教學'}
      className="fixed inset-0 z-[70] flex items-center justify-center bg-stone-950/65 p-3.5 backdrop-blur-sm"
      onClick={dismiss}
    >
      <div
        className="animate-fw-pop relative flex max-h-[92dvh] w-full max-w-[420px] flex-col overflow-hidden rounded-[28px] border border-stone-200/90 bg-white shadow-2xl dark:border-stone-700 dark:bg-stone-900"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Top quest progress bar + Skip */}
        <div className="border-b border-stone-100 bg-gradient-to-r from-orange-50/90 via-amber-50/50 to-white px-4 py-3 dark:border-stone-800 dark:from-orange-500/15 dark:via-amber-500/5 dark:to-stone-900">
          <div className="flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 text-xs font-extrabold text-orange-800 dark:text-orange-300">
              <BrandLogo size={18} />
              {isEn ? 'Foodwho Practice Mode' : 'Foodwho 模擬演練（不會真的下單）'}
            </span>
            <button
              type="button"
              onClick={dismiss}
              className="inline-flex cursor-pointer items-center gap-1 rounded-full px-2 py-1 text-[11px] font-semibold text-stone-500 transition hover:bg-stone-200/60 hover:text-stone-900 dark:text-stone-400 dark:hover:bg-stone-800 dark:hover:text-stone-100"
            >
              <span>{isEn ? 'Skip' : '跳過教學'}</span>
              <IconX size={13} />
            </button>
          </div>
          <div className="mt-2.5 flex gap-1.5">
            {[0, 1, 2, 3].map((idx) => (
              <span
                key={idx}
                className={`h-1.5 flex-1 rounded-full transition-all duration-300 ${
                  idx < progressIndex
                    ? 'bg-emerald-500'
                    : idx === progressIndex
                      ? 'bg-orange-500'
                      : 'bg-stone-200 dark:bg-stone-700'
                }`}
              />
            ))}
          </div>
        </div>

        {/* Quest stage body */}
        <div className="min-h-0 flex-1 overflow-y-auto p-4">
          {stage === 'quest_join' && (
            <div className="space-y-3.5 animate-fw-fade-up">
              <div>
                <span className="rounded-full bg-orange-100 px-2.5 py-0.5 text-[11px] font-extrabold text-orange-800 dark:bg-orange-500/20 dark:text-orange-300">
                  {isEn ? 'Quest 1/3 · Join a run' : '任務 1/3 · 體驗跟團 +1'}
                </span>
                <h2 className="mt-1.5 text-base font-extrabold text-stone-900 dark:text-stone-50">
                  {isEn ? 'Tap "+1 Join" and pick a drink!' : '點一下「+1 我要點」選一杯飲料試試！'}
                </h2>
              </div>

              {/* Realistic Mock Post Card */}
              <div className="rounded-2xl border-l-4 border-orange-500 border-y border-r border-stone-200/90 bg-white p-3.5 shadow-sm dark:border-stone-700 dark:bg-stone-800/70">
                <div className="flex items-center justify-between gap-2 text-xs">
                  <div className="flex items-center gap-2">
                    <span className="flex h-6 w-6 items-center justify-center rounded-full bg-orange-100 text-[11px] font-bold text-orange-800">
                      學
                    </span>
                    <span className="font-bold text-stone-900 dark:text-stone-100">
                      {isEn ? 'Alex (Demo)' : '學長（示範）'}
                    </span>
                    <span className="rounded-full bg-orange-50 px-2 py-0.5 text-[10px] font-bold text-orange-700">
                      {isEn ? 'Going to buy' : '我要去買'}
                    </span>
                  </div>
                  <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-[10px] font-bold text-emerald-700">
                    ● {isEn ? 'Open' : '開放中'}
                  </span>
                </div>

                <div className="mt-2 flex flex-wrap items-center gap-1.5">
                  <span className="inline-flex items-center gap-1 rounded-full bg-stone-100 px-2.5 py-0.5 text-[11px] font-bold text-stone-800 dark:bg-stone-700 dark:text-stone-100">
                    <IconStore size={11} className="text-orange-600" />
                    {isEn ? '50Lan Tea' : '50嵐'}
                  </span>
                  <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 text-[11px] font-bold text-emerald-700">
                    {isEn ? 'Fee $0' : '跑腿費 $0'}
                  </span>
                </div>

                <p className="mt-2 text-xs leading-relaxed text-stone-700 dark:text-stone-200">
                  {isEn
                    ? 'Heading past 50Lan around 11:50 — pickup at Management Bldg 1F around 12:10!'
                    : '中午 11:50 順路去買 50嵐，預計 12:10 在管院一樓面交，要喝飲料的直接 +1！'}
                </p>

                {!menuOpen && !pickedDrink && (
                  <div className="mt-3 flex items-center justify-between border-t border-stone-100 pt-3 dark:border-stone-700">
                    <span className="inline-flex items-center gap-1 text-[11px] text-stone-500">
                      <IconMapPin size={11} className="text-orange-500" />
                      {isEn ? 'Management 1F' : '管院一樓'}
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        tgHapticSelection()
                        setMenuOpen(true)
                      }}
                      className="relative inline-flex cursor-pointer items-center gap-1 rounded-full bg-gradient-to-r from-orange-600 to-orange-500 px-4 py-2 text-xs font-extrabold text-white shadow-md shadow-orange-600/30 ring-4 ring-orange-400/40 transition hover:from-orange-700 hover:to-orange-600 active:scale-95"
                    >
                      <IconPlus size={13} />
                      {isEn ? '+1 Join' : '+1 我要點'}
                    </button>
                  </div>
                )}

                {menuOpen && !pickedDrink && (
                  <div className="mt-3 space-y-1.5 rounded-xl border border-orange-200/80 bg-orange-50/50 p-2.5 animate-fw-fade-up">
                    <p className="text-[11px] font-bold text-orange-800">
                      {isEn ? 'Tap a menu item to order:' : '直接點一個餐點送出模擬訂單：'}
                    </p>
                    {mockDrinks.map((d) => (
                      <button
                        key={d.name}
                        type="button"
                        onClick={() => {
                          tgHapticNotify('success')
                          setPickedDrink(d)
                          setTimeout(() => setStage('quest_reply'), 700)
                        }}
                        className="flex w-full cursor-pointer items-center justify-between rounded-xl border border-stone-200 bg-white px-3 py-2 text-xs font-bold text-stone-800 transition hover:border-orange-400 hover:bg-orange-50 active:scale-[0.98] dark:border-stone-700 dark:bg-stone-900 dark:text-stone-100"
                      >
                        <span>{d.name}</span>
                        <span className="text-orange-600 tabular-nums">NT${d.price}</span>
                      </button>
                    ))}
                  </div>
                )}

                {pickedDrink && (
                  <div className="mt-3 flex items-center gap-2 rounded-xl bg-emerald-50 px-3 py-2 text-xs font-bold text-emerald-700 animate-fw-pop">
                    <IconCheckCircle size={15} />
                    <span>
                      {isEn
                        ? `Ordered ${pickedDrink.name}! Moving to Step 2...`
                        : `已點餐「${pickedDrink.name}」！進入下一步…`}
                    </span>
                  </div>
                )}
              </div>
            </div>
          )}

          {stage === 'quest_reply' && (
            <div className="space-y-3.5 animate-fw-fade-up">
              <div>
                <span className="rounded-full bg-sky-100 px-2.5 py-0.5 text-[11px] font-extrabold text-sky-800 dark:bg-sky-500/20 dark:text-sky-300">
                  {isEn ? 'Quest 2/3 · Live tracking & reply' : '任務 2/3 · 即時進度與快捷回覆'}
                </span>
                <h2 className="mt-1.5 text-base font-extrabold text-stone-900 dark:text-stone-50">
                  {isEn
                    ? 'Your drink arrived! Tap a quick reply:'
                    : '跑腿者送達管院一樓囉！點一下快捷回覆：'}
                </h2>
              </div>

              <div className="rounded-2xl border border-stone-200/90 bg-white p-3.5 shadow-sm dark:border-stone-700 dark:bg-stone-800/70">
                <div className="flex items-center justify-between text-xs">
                  <span className="rounded-full bg-orange-50 px-2.5 py-0.5 font-bold text-orange-700">
                    📍 {isEn ? 'At pickup point' : '已送達取貨點'}
                  </span>
                  <span className="text-[11px] font-semibold text-stone-400">4 / 6</span>
                </div>
                <div className="mt-2 flex gap-1">
                  {[0, 1, 2, 3, 4, 5].map((i) => (
                    <span
                      key={i}
                      className={`h-1.5 flex-1 rounded-full ${
                        i < 3 ? 'bg-emerald-500' : i === 3 ? 'bg-orange-500' : 'bg-stone-200 dark:bg-stone-700'
                      }`}
                    />
                  ))}
                </div>

                {/* Mini chat thread */}
                <div className="mt-3 space-y-2 rounded-xl bg-stone-50 p-2.5 text-xs dark:bg-stone-900/70">
                  <div className="flex items-start gap-2">
                    <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-orange-100 text-[10px] font-bold text-orange-800">
                      學
                    </span>
                    <div className="rounded-2xl rounded-tl-sm bg-white px-3 py-1.5 text-stone-800 shadow-2xs dark:bg-stone-800 dark:text-stone-100">
                      {isEn
                        ? `I'm at Management 1F with your ${pickedDrink?.name ?? 'drink'}!`
                        : `我已經把你的「${pickedDrink?.name ?? '四季春青茶'}」送到管院一樓囉！`}
                    </div>
                  </div>

                  {repliedText && (
                    <>
                      <div className="flex justify-end animate-fw-pop">
                        <div className="rounded-2xl rounded-tr-sm bg-orange-600 px-3 py-1.5 font-semibold text-white">
                          {repliedText}
                        </div>
                      </div>
                      <div className="flex items-start gap-2 animate-fw-pop">
                        <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-orange-100 text-[10px] font-bold text-orange-800">
                          學
                        </span>
                        <div className="rounded-2xl rounded-tl-sm bg-white px-3 py-1.5 text-stone-800 shadow-2xs dark:bg-stone-800 dark:text-stone-100">
                          {isEn ? 'Got it, see you right here! 🙌' : '收到！我在門口等你 🙌'}
                        </div>
                      </div>
                    </>
                  )}
                </div>

                {!repliedText && (
                  <div className="mt-3 space-y-1.5">
                    <p className="flex items-center gap-1 text-[11px] font-bold text-sky-700">
                      <IconMessage size={12} />
                      {isEn ? 'AI Smart Quick Replies:' : 'AI 情境快捷回覆（點一個試試）：'}
                    </p>
                    <div className="flex flex-wrap gap-1.5">
                      {quickReplies.map((reply) => (
                        <button
                          key={reply}
                          type="button"
                          onClick={() => {
                            tgHapticNotify('success')
                            setRepliedText(reply)
                            setTimeout(() => setStage('quest_settle'), 850)
                          }}
                          className="cursor-pointer rounded-full border border-sky-300 bg-sky-50 px-3 py-1.5 text-xs font-bold text-sky-800 ring-2 ring-sky-400/30 transition hover:bg-sky-100 active:scale-95"
                        >
                          {reply}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}

          {stage === 'quest_settle' && (
            <div className="space-y-3.5 animate-fw-fade-up">
              <div>
                <span className="rounded-full bg-emerald-100 px-2.5 py-0.5 text-[11px] font-extrabold text-emerald-800 dark:bg-emerald-500/20 dark:text-emerald-300">
                  {isEn ? 'Quest 3/3 · Confirm & settle' : '任務 3/3 · 確認取餐與結清'}
                </span>
                <h2 className="mt-1.5 text-base font-extrabold text-stone-900 dark:text-stone-50">
                  {isEn
                    ? 'Picked up and paid? Tap Settle to finish!'
                    : '拿到餐點並付清後，點一下「確認結清」就完成囉！'}
                </h2>
              </div>

              <div className="rounded-2xl border border-stone-200/90 bg-white p-3.5 shadow-sm dark:border-stone-700 dark:bg-stone-800/70">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-bold text-stone-900 dark:text-stone-100">
                    {pickedDrink?.name ?? (isEn ? 'Four Seasons Oolong' : '四季春青茶（微糖微冰）')}
                  </span>
                  <span className="rounded-full bg-stone-100 px-2.5 py-0.5 font-extrabold text-stone-800 tabular-nums dark:bg-stone-700 dark:text-stone-100">
                    NT${pickedDrink?.price ?? 35}
                  </span>
                </div>
                <p className="mt-1.5 text-[11px] text-stone-500">
                  {isEn
                    ? 'Tip: Both sides can also opt in to share bank account / LINE ID right inside the order.'
                    : '小提示：需要轉帳時，也能在訂單內手動開啟分享自己的收款帳號或 LINE，結清後會自動隱藏。'}
                </p>

                <button
                  type="button"
                  disabled={settled}
                  onClick={() => {
                    tgHapticNotify('success')
                    setSettled(true)
                    setTimeout(() => setStage('complete'), 550)
                  }}
                  className="mt-3.5 flex w-full cursor-pointer items-center justify-center gap-1.5 rounded-2xl bg-emerald-600 px-4 py-2.5 text-xs font-extrabold text-white shadow-md shadow-emerald-600/25 ring-4 ring-emerald-400/35 transition hover:bg-emerald-700 active:scale-[0.98] disabled:opacity-70"
                >
                  <IconCheck size={15} />
                  {settled
                    ? isEn
                      ? 'Settled!'
                      : '已結清！'
                    : isEn
                      ? 'Confirm pickup & settle'
                      : '確認取餐並結清'}
                </button>
              </div>
            </div>
          )}

          {stage === 'complete' && (
            <div className="py-3 text-center animate-fw-pop">
              <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-3xl bg-emerald-100 text-emerald-700 shadow-sm dark:bg-emerald-500/20 dark:text-emerald-300">
                <IconCheckCircle size={30} />
              </div>
              <h2 className="mt-3 text-lg font-extrabold text-stone-900 dark:text-stone-50">
                {isEn ? 'All set — you nailed it!' : '恭喜通關！你已經完全上手了'}
              </h2>
              <p className="mt-1.5 text-xs leading-relaxed text-stone-500 dark:text-stone-300">
                {isEn
                  ? 'You just practiced joining a run, replying in chat, and settling an order. You can replay this guide anytime from Quick Settings.'
                  : '你剛剛已經完整跑過跟團點餐、快捷回覆與確認結清！以後隨時都能從右上角「快速偏好 → 新手教學」再次練習。'}
              </p>

              <div className="mt-5 flex flex-col gap-2 sm:flex-row sm:justify-center">
                {signedIn && (
                  <Link
                    to="/publish"
                    onClick={dismiss}
                    className="inline-flex cursor-pointer items-center justify-center gap-1.5 rounded-2xl bg-gradient-to-r from-orange-600 to-orange-500 px-4 py-2.5 text-xs font-bold text-white shadow-sm shadow-orange-600/20 transition hover:from-orange-700 hover:to-orange-600"
                  >
                    <IconPlus size={14} />
                    {isEn ? 'Post my first run' : '立即發起第一篇貼文'}
                  </Link>
                )}
                <button
                  type="button"
                  onClick={dismiss}
                  className="cursor-pointer rounded-2xl border border-stone-200 bg-white px-4 py-2.5 text-xs font-bold text-stone-700 transition hover:bg-stone-50 dark:border-stone-700 dark:bg-stone-800 dark:text-stone-200"
                >
                  {isEn ? 'Start exploring' : '開始逛逛首頁'}
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Bottom quick-jump footer during quest */}
        {stage !== 'complete' && (
          <div className="flex items-center justify-between border-t border-stone-100 bg-stone-50/70 px-4 py-2.5 text-[11px] text-stone-500 dark:border-stone-800 dark:bg-stone-800/40">
            <button
              type="button"
              onClick={() => {
                tgHapticSelection()
                setStage('spotlight')
              }}
              className="cursor-pointer font-semibold hover:text-stone-800 dark:hover:text-stone-200"
            >
              {isEn ? '← Back to UI highlights' : '← 回到介面亮點導覽'}
            </button>
            <button
              type="button"
              onClick={dismiss}
              className="cursor-pointer font-semibold text-stone-400 hover:text-stone-700 dark:hover:text-stone-200"
            >
              {isEn ? 'Skip tutorial' : '先跳過'}
            </button>
          </div>
        )}
      </div>
    </div>,
    document.body,
  )
}
