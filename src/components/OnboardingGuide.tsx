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
  IconCopy,
  IconMapPin,
  IconMinus,
  IconPlus,
  IconShield,
  IconSparkles,
  IconStore,
  IconWallet,
  IconX,
} from './Icons.tsx'

type Stage = 'quest_order' | 'quest_track' | 'quest_muse' | 'complete'

type MockCartItem = { name: string; price: number; qty: number }

/**
 * Interactive Realistic Campus Sandbox (v0.14+):
 * Lets newcomers experience the actual Foodwho workflow with zero DB writes:
 * 1. Multi-select menu cart (tap ×1 to toggle off, −/+ stepper) + 1-tap "AI Pick" natural-language fill
 * 2. Live arrival progress + one-way runner payout copy + settle
 * 3. Muse AI two-step safe ordering preview (preview_order -> human confirm -> confirm_order)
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

  const [stage, setStage] = useState<Stage>('quest_order')
  const [cart, setCart] = useState<MockCartItem[]>([])
  const [orderNote, setOrderNote] = useState('')
  const [copiedBank, setCopiedBank] = useState(false)
  const [museConfirmed, setMuseConfirmed] = useState(false)

  const resetSandbox = useCallback(() => {
    setStage('quest_order')
    setCart([])
    setOrderNote('')
    setCopiedBank(false)
    setMuseConfirmed(false)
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

  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') dismiss()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, dismiss])

  if (!open) return null

  const mockMenu = isEn
    ? [
        { name: 'Stinky Tofu', price: 60 },
        { name: 'Braised Pork Rice', price: 90 },
        { name: 'Blanched Squid', price: 60 },
        { name: 'Fried Egg', price: 15 },
      ]
    : [
        { name: '臭豆腐', price: 60 },
        { name: '控肉飯', price: 90 },
        { name: '燙魷魚', price: 60 },
        { name: '荷包蛋', price: 15 },
      ]

  function toggleMenuItem(name: string, price: number) {
    tgHapticSelection()
    setCart((prev) => {
      const idx = prev.findIndex((c) => c.name === name)
      if (idx >= 0) {
        if (prev[idx]!.qty === 1) {
          return prev.filter((_, i) => i !== idx)
        }
        return prev.map((c, i) => (i === idx ? { ...c, qty: Math.min(5, c.qty + 1) } : c))
      }
      return [...prev, { name, price, qty: 1 }]
    })
  }

  function stepQty(name: string, delta: number) {
    tgHapticSelection()
    setCart((prev) =>
      prev
        .map((c) => (c.name === name ? { ...c, qty: c.qty + delta } : c))
        .filter((c) => c.qty > 0),
    )
  }

  function tryAiSmartPick() {
    tgHapticNotify('success')
    setCart([
      { name: mockMenu[0]!.name, price: mockMenu[0]!.price, qty: 1 },
      { name: mockMenu[1]!.name, price: mockMenu[1]!.price, qty: 1 },
    ])
    setOrderNote(isEn ? 'No cilantro' : '不要香菜')
  }

  const cartSubtotal = cart.reduce((s, c) => s + c.price * c.qty, 0)
  const fee = 10
  const grandTotal = cartSubtotal + fee
  const progressIdx =
    stage === 'quest_order' ? 0 : stage === 'quest_track' ? 1 : stage === 'quest_muse' ? 2 : 3

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label={isEn ? 'Interactive Foodwho simulation' : 'Foodwho 實戰模擬體驗'}
      className="fixed inset-0 z-[70] flex items-center justify-center bg-stone-950/70 p-3 backdrop-blur-xs sm:p-5"
      onClick={(e) => {
        if (e.target === e.currentTarget) dismiss()
      }}
    >
      <div className="animate-fw-pop relative max-h-[90dvh] w-full max-w-lg overflow-y-auto rounded-3xl border border-stone-200/90 bg-white shadow-2xl dark:border-stone-800 dark:bg-stone-900">
        {/* Header */}
        <div className="border-b border-stone-100 bg-gradient-to-r from-orange-50/90 via-amber-50/50 to-white px-5 py-3.5 dark:border-stone-800 dark:from-orange-500/15 dark:via-amber-500/5 dark:to-stone-900">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <BrandLogo size={26} />
              <div>
                <div className="text-xs font-extrabold text-stone-900 dark:text-stone-50">
                  {isEn ? '30s Realistic Campus Demo' : '30 秒校園實戰模擬體驗'}
                </div>
                <div className="text-[10.5px] text-stone-500 dark:text-stone-400">
                  {isEn
                    ? 'Zero real orders placed · Safe sandbox'
                    : '純本地沙盒模擬，不會真的送出任何訂單'}
                </div>
              </div>
            </div>
            <button
              type="button"
              onClick={dismiss}
              className="inline-flex cursor-pointer items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-semibold text-stone-500 transition hover:bg-stone-200/60 hover:text-stone-800 dark:text-stone-400 dark:hover:bg-stone-800 dark:hover:text-stone-100"
            >
              <span>{isEn ? 'Close' : '跳過'}</span>
              <IconX size={13} />
            </button>
          </div>

          {/* 3-step progress bar */}
          <div className="mt-3 grid grid-cols-3 gap-1.5">
            {[
              isEn ? '1. Multi-select & AI' : '1. 多選菜單＋AI 點',
              isEn ? '2. Track & Settle' : '2. 進度＋單向收款',
              isEn ? '3. Muse AI Order' : '3. Muse 安全點餐',
            ].map((label, i) => (
              <div key={label} className="space-y-1">
                <div
                  className={`h-1.5 rounded-full transition-colors ${
                    i < progressIdx
                      ? 'bg-emerald-500'
                      : i === progressIdx
                        ? 'bg-orange-500'
                        : 'bg-stone-200 dark:bg-stone-700'
                  }`}
                />
                <div
                  className={`truncate text-[10px] font-bold ${
                    i === progressIdx
                      ? 'text-orange-700 dark:text-orange-300'
                      : i < progressIdx
                        ? 'text-emerald-700 dark:text-emerald-300'
                        : 'text-stone-400'
                  }`}
                >
                  {label}
                </div>
              </div>
            ))}
          </div>
        </div>

        {/* Body */}
        <div className="p-5">
          {stage === 'quest_order' && (
            <div className="space-y-3.5">
              <div className="rounded-2xl border border-stone-200/80 bg-stone-50/70 p-3 dark:border-stone-800 dark:bg-stone-800/50">
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="inline-flex items-center gap-1.5 font-extrabold text-stone-900 dark:text-stone-50">
                    <IconStore size={14} className="text-orange-600" />
                    {isEn ? 'Peirong Snacks Group Run' : '佩容小吃 · 校園順路團'}
                  </span>
                  <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-[10.5px] font-bold text-emerald-800 dark:bg-emerald-500/20 dark:text-emerald-300">
                    {isEn ? 'Tip NT$10' : '跑腿費 NT$10'}
                  </span>
                </div>
                <p className="mt-1 text-[11.5px] text-stone-500 dark:text-stone-400">
                  {isEn
                    ? 'Tap multiple items below (tap again at ×1 to remove), or press AI Pick to try natural-language ordering!'
                    : '點選下方品項可複選（數量 1 再點一下就取消），也可以直接點「✨ 試用 AI 幫我點」！'}
                </p>
              </div>

              {/* 1-tap AI smart pick demo */}
              <button
                type="button"
                onClick={tryAiSmartPick}
                className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-2xl border border-orange-200/90 bg-gradient-to-r from-orange-50 to-amber-50/80 px-3.5 py-2.5 text-left text-xs transition hover:border-orange-400 dark:border-orange-500/35 dark:from-orange-500/15 dark:to-amber-500/10"
              >
                <div className="min-w-0">
                  <div className="inline-flex items-center gap-1 font-extrabold text-orange-800 dark:text-orange-200">
                    <IconSparkles size={13} />
                    {isEn ? 'Try AI Pick (1 tap)' : '試用「AI 幫我點」（點一下體驗）'}
                  </div>
                  <div className="mt-0.5 truncate text-[11px] text-stone-600 dark:text-stone-300">
                    {isEn
                      ? '"Stinky Tofu + Braised Pork Rice, no cilantro"'
                      : '輸入：「臭豆腐＋控肉飯不要香菜」→ 自動入購物車'}
                  </div>
                </div>
                <span className="shrink-0 rounded-xl bg-orange-600 px-2.5 py-1 text-[11px] font-bold text-white">
                  {isEn ? 'Auto-fill' : '一鍵帶入'}
                </span>
              </button>

              {/* Multi-select menu grid */}
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                {mockMenu.map((m) => {
                  const hit = cart.find((c) => c.name === m.name)
                  return (
                    <div
                      key={m.name}
                      onClick={() => toggleMenuItem(m.name, m.price)}
                      className={`flex cursor-pointer items-center justify-between gap-2 rounded-2xl border px-3 py-2.5 text-xs transition ${
                        hit
                          ? 'border-orange-500 bg-orange-50 ring-1 ring-orange-400/40 dark:bg-orange-500/15'
                          : 'border-stone-200/80 bg-white hover:border-orange-300 dark:border-stone-700 dark:bg-stone-800/70'
                      }`}
                    >
                      <span className="font-bold text-stone-900 dark:text-stone-100">{m.name}</span>
                      <div className="flex shrink-0 items-center gap-1.5">
                        <span className="font-extrabold text-orange-700 tabular-nums dark:text-orange-300">
                          NT${m.price}
                        </span>
                        {hit ? (
                          <div
                            className="inline-flex items-center gap-0.5 rounded-lg bg-orange-600 p-0.5 text-white"
                            onClick={(e) => e.stopPropagation()}
                          >
                            <button
                              type="button"
                              onClick={() => stepQty(m.name, -1)}
                              className="flex h-5 w-5 cursor-pointer items-center justify-center rounded hover:bg-orange-700"
                              aria-label="Decrease"
                            >
                              <IconMinus size={10} />
                            </button>
                            <span className="min-w-4 text-center text-[11px] font-extrabold tabular-nums">
                              {hit.qty}
                            </span>
                            <button
                              type="button"
                              onClick={() => stepQty(m.name, 1)}
                              className="flex h-5 w-5 cursor-pointer items-center justify-center rounded hover:bg-orange-700"
                              aria-label="Increase"
                            >
                              <IconPlus size={10} />
                            </button>
                          </div>
                        ) : (
                          <span className="rounded-lg bg-orange-600 px-2 py-0.5 text-[10px] font-bold text-white">
                            {isEn ? 'Pick' : '選這個'}
                          </span>
                        )}
                      </div>
                    </div>
                  )
                })}
              </div>

              {/* Live cart summary */}
              {cart.length > 0 && (
                <div className="rounded-2xl border border-orange-200/80 bg-orange-50/60 px-3.5 py-2.5 text-xs dark:border-orange-500/30 dark:bg-orange-500/10">
                  <div className="flex items-center justify-between font-bold text-orange-950 dark:text-orange-100">
                    <span>
                      {cart.map((c) => `${c.name} ×${c.qty}`).join(' + ')}
                    </span>
                    <span className="tabular-nums">NT${grandTotal}</span>
                  </div>
                  {orderNote && (
                    <div className="mt-1 text-[11px] text-stone-600 dark:text-stone-300">
                      {isEn ? `Note: ${orderNote}` : `備註：${orderNote}`}
                    </div>
                  )}
                </div>
              )}

              <button
                type="button"
                disabled={cart.length === 0}
                onClick={() => {
                  tgHapticNotify('success')
                  setStage('quest_track')
                }}
                className="flex w-full cursor-pointer items-center justify-center gap-1.5 rounded-2xl bg-gradient-to-r from-orange-600 to-orange-500 px-4 py-2.5 text-xs font-extrabold text-white shadow-xs transition hover:from-orange-700 hover:to-orange-600 disabled:cursor-not-allowed disabled:opacity-45"
              >
                <span>
                  {cart.length === 0
                    ? isEn
                      ? 'Pick at least 1 item above to continue'
                      : '請先點選上方任一品項（或按一鍵帶入）'
                    : isEn
                      ? `Submit mock order (NT$${grandTotal})`
                      : `送出模擬跟團訂單（含跑腿費 NT$${grandTotal}）`}
                </span>
                <IconChevronRight size={14} />
              </button>
            </div>
          )}

          {stage === 'quest_track' && (
            <div className="space-y-3.5">
              <div className="rounded-2xl border border-sky-200/80 bg-sky-50/65 p-3.5 text-xs dark:border-sky-500/30 dark:bg-sky-500/12">
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 font-extrabold text-sky-950 dark:text-sky-100">
                    <IconMapPin size={14} className="text-sky-600 dark:text-sky-400" />
                    {isEn ? 'Arrived at Management Bldg R104!' : '餐點已送達：管理學院 R104！'}
                  </span>
                  <span className="text-[10.5px] font-semibold text-sky-700/80 dark:text-sky-300">
                    {isEn ? 'Just now' : '剛剛更新'}
                  </span>
                </div>
                <p className="mt-1 text-[11.5px] text-stone-600 dark:text-stone-300">
                  {isEn
                    ? 'The runner marked your meal as arrived. You get notified via Web Push, Email, or Tokenbar.'
                    : '跑腿者買好送達會即時推播通知你（支援推播、Email 與 Tokenbar）。'}
                </p>
              </div>

              {/* One-way runner payout card */}
              <div className="rounded-2xl border border-emerald-200/80 bg-emerald-50/60 p-3.5 text-xs dark:border-emerald-500/30 dark:bg-emerald-950/25">
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 font-extrabold text-emerald-950 dark:text-emerald-100">
                    <IconWallet size={14} className="text-emerald-600 dark:text-emerald-400" />
                    {isEn ? 'Runner Payout Account (One-Way)' : '跑腿者分享的收款帳號（單向保護）'}
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      tgHapticSelection()
                      setCopiedBank(true)
                    }}
                    className="inline-flex cursor-pointer items-center gap-1 rounded-lg bg-emerald-600 px-2.5 py-1 text-[11px] font-bold text-white hover:bg-emerald-700"
                  >
                    {copiedBank ? <IconCheck size={11} /> : <IconCopy size={11} />}
                    {copiedBank ? (isEn ? 'Copied!' : '已複製') : isEn ? 'Copy account' : '複製帳號'}
                  </button>
                </div>
                <p className="mt-1.5 font-mono text-sm font-extrabold text-stone-900 tabular-nums dark:text-stone-50">
                  822 中國信託 · ••••••••1234
                </p>
                <p className="mt-1 text-[11px] text-emerald-900/80 dark:text-emerald-300/80">
                  {isEn
                    ? 'Only runners share payout info with buyers — buyers never expose theirs. Auto-hidden 24h after settling.'
                    : '只有跑腿者會分享收款帳號給買家（買家絕不會誤傳自己帳號），結清 24 小時後自動隱藏。'}
                </p>
              </div>

              <button
                type="button"
                onClick={() => {
                  tgHapticNotify('success')
                  setStage('quest_muse')
                }}
                className="flex w-full cursor-pointer items-center justify-center gap-1.5 rounded-2xl bg-gradient-to-r from-emerald-600 to-teal-600 px-4 py-2.5 text-xs font-extrabold text-white shadow-xs transition hover:from-emerald-700 hover:to-teal-700"
              >
                <IconCheckCircle size={15} />
                <span>
                  {isEn ? 'Mark paid & try Muse AI ordering next →' : '標記已付款結清 → 體驗 Muse AI 點餐'}
                </span>
              </button>
            </div>
          )}

          {stage === 'quest_muse' && (
            <div className="space-y-3.5">
              <div className="rounded-2xl border border-indigo-200/80 bg-indigo-50/65 p-3.5 text-xs dark:border-indigo-500/30 dark:bg-indigo-500/12">
                <div className="inline-flex items-center gap-1 rounded-full bg-indigo-100 px-2 py-0.5 text-[10.5px] font-extrabold text-indigo-800 dark:bg-indigo-500/25 dark:text-indigo-200">
                  <IconSparkles size={11} />
                  {isEn ? 'Bonus: Muse AI Two-Step Safe Ordering' : '彩蛋體驗：Muse AI 兩段式安全點餐'}
                </div>
                <p className="mt-2 font-bold text-stone-900 dark:text-stone-100">
                  {isEn
                    ? 'You → Muse: "Order Stinky Tofu from Peirong Snacks under NT$120."'
                    : '你 → Muse：「幫我看看佩容小吃團，點一份臭豆腐，預算 120 內。」'}
                </p>
              </div>

              {/* Simulated MCP preview_order confirmation card */}
              <div className="rounded-2xl border border-stone-200/90 bg-white p-3.5 text-xs shadow-2xs dark:border-stone-700 dark:bg-stone-800/80">
                <div className="flex items-center justify-between">
                  <span className="font-extrabold text-stone-900 dark:text-stone-50">
                    🤖 Muse · preview_order
                  </span>
                  <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] font-bold text-emerald-800 dark:bg-emerald-500/20 dark:text-emerald-300">
                    {isEn ? 'Within NT$120 budget' : '符合 NT$120 預算'}
                  </span>
                </div>
                <p className="mt-2 text-stone-700 dark:text-stone-200">
                  {isEn
                    ? 'Stinky Tofu ×1 (NT$60) + Errand Tip (NT$10) = NT$70. Pickup: Management Bldg R104.'
                    : '臭豆腐 ×1（NT$60）＋ 跑腿費 NT$10 ＝ 預估 NT$70，取餐地點：管理學院 R104。'}
                </p>
                <p className="mt-1.5 flex items-center gap-1 text-[11px] text-stone-500 dark:text-stone-400">
                  <IconShield size={12} className="shrink-0 text-emerald-600 dark:text-emerald-400" />
                  {isEn
                    ? 'AI cannot submit until you confirm. No payments happen inside MCP.'
                    : 'AI 必須等你點確認才會送出訂單，且全程不碰金流。'}
                </p>
              </div>

              <button
                type="button"
                onClick={() => {
                  tgHapticNotify('success')
                  setMuseConfirmed(true)
                  setStage('complete')
                }}
                className="flex w-full cursor-pointer items-center justify-center gap-1.5 rounded-2xl bg-gradient-to-r from-indigo-600 to-sky-600 px-4 py-2.5 text-xs font-extrabold text-white shadow-xs transition hover:from-indigo-700 hover:to-sky-700"
              >
                <IconCheck size={14} />
                <span>
                  {isEn ? 'Confirm & let Muse place mock order' : '確認品項無誤，讓 Muse 送出模擬單'}
                </span>
              </button>
            </div>
          )}

          {stage === 'complete' && (
            <div className="space-y-4 py-2 text-center">
              <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-emerald-100 text-emerald-600 dark:bg-emerald-500/20 dark:text-emerald-300">
                <IconCheckCircle size={26} />
              </div>
              <div>
                <h3 className="text-base font-extrabold text-stone-900 dark:text-stone-50">
                  {isEn ? 'You’re all set for Foodwho!' : '太棒了，你已經完全上手 Foodwho！'}
                </h3>
                <p className="mt-1 text-xs leading-relaxed text-stone-600 dark:text-stone-300">
                  {museConfirmed
                    ? isEn
                      ? 'You tried multi-select + AI ordering, live tracking, one-way payout copy, and safe Muse two-step ordering.'
                      : '你已經完整體驗了多選＋AI 點餐、即時進度、單向收款保護，以及 Muse 兩段式安全點餐。'
                    : isEn
                      ? 'Ready to browse real campus runs or host your own!'
                      : '現在就能去逛真實的校園順路團，或拍張菜單開一團！'}
                </p>
              </div>

              <div className="flex flex-wrap items-center justify-center gap-2">
                <button
                  type="button"
                  onClick={dismiss}
                  className="inline-flex cursor-pointer items-center gap-1.5 rounded-2xl bg-gradient-to-r from-orange-600 to-orange-500 px-5 py-2.5 text-xs font-extrabold text-white shadow-xs transition hover:from-orange-700 hover:to-orange-600"
                >
                  {isEn ? 'Start exploring' : '開始逛真實順路團'}
                </button>
                {signedIn && (
                  <Link
                    to="/settings"
                    onClick={dismiss}
                    className="inline-flex items-center gap-1 rounded-2xl border border-indigo-200 bg-indigo-50/80 px-4 py-2.5 text-xs font-bold text-indigo-800 transition hover:bg-indigo-100 dark:border-indigo-500/35 dark:bg-indigo-500/15 dark:text-indigo-200"
                  >
                    <IconSparkles size={13} />
                    {isEn ? 'Connect my Muse' : '去設定串接我的 Muse'}
                  </Link>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>,
    document.body,
  )
}
