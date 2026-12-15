import { useEffect, useState } from 'react'
import { Link, useNavigate } from 'react-router'
import { useTranslation } from 'react-i18next'

import { useSession } from '../lib/auth-client.ts'
import { api } from '../lib/api.ts'
import { invalidateCache } from '../lib/cache.ts'
import { markOnboardingSeenLocal } from '../lib/onboarding.ts'
import { tgHapticNotify, tgHapticSelection } from '../lib/telegram.ts'
import { useToast } from '../lib/toast-context.ts'
import {
  IconBookOpen,
  IconCheck,
  IconCheckCircle,
  IconClock,
  IconCopy,
  IconExternalLink,
  IconList,
  IconMapPin,
  IconMinus,
  IconPlus,
  IconSearch,
  IconShield,
  IconSparkles,
  IconTruck,
  IconUsers,
  IconWallet,
  IconX,
} from '../components/Icons.tsx'

type DemoStep = 'post' | 'order' | 'muse' | 'done'
type DemoCartItem = { name: string; price: number; qty: number }

const DEMO_MENU = [
  { name: '臭豆腐', price: 60, cat: '小菜' },
  { name: '控肉飯', price: 90, cat: '主食' },
  { name: '麻辣鴨血鍋', price: 150, cat: '鍋物' },
  { name: '大腸臭臭鍋', price: 170, cat: '鍋物' },
  { name: '燙魷魚', price: 60, cat: '小菜' },
  { name: '荷包蛋', price: 15, cat: '小菜' },
  { name: '紅茶冰', price: 25, cat: '飲料' },
  { name: '冬瓜檸檬', price: 40, cat: '飲料' },
] as const

const EXISTING_SHEET = [
  { item: '臭豆腐', qty: 2, buyers: ['Webber ×1', '傑瑞 ×1'], price: 120 },
  { item: '控肉飯', qty: 1, buyers: ['RegChien ×1'], price: 90 },
  { item: '燙魷魚', qty: 1, buyers: ['RegChien ×1'], price: 60 },
]

/**
 * /demo — Full-page realistic interactive walkthrough using Foodwho's ACTUAL page UI
 * (PostPage layout -> OrdersView card layout -> Muse MCP 2-step preview).
 * 100% local state, zero DB writes.
 */
export function DemoPage() {
  const { i18n } = useTranslation()
  const isEn = i18n.language === 'en'
  const navigate = useNavigate()
  const { data: session } = useSession()
  const { toast } = useToast()

  const [step, setStep] = useState<DemoStep>('post')
  const [cat, setCat] = useState<string>('ALL')
  const query = '臭豆腐＋控肉飯不要香菜，預算 200 內'
  const [cart, setCart] = useState<DemoCartItem[]>([])
  const [note, setNote] = useState('')
  const [submittedOrder, setSubmittedOrder] = useState(false)

  // Coordinate with real Shell navigation ("訂單" button in left rail / bottom bar)
  useEffect(() => {
    const waitingOrdersNav = step === 'post' && submittedOrder
    window.dispatchEvent(
      new CustomEvent('foodwho:demo-highlight-orders', { detail: { active: waitingOrdersNav } }),
    )
    return () => {
      window.dispatchEvent(
        new CustomEvent('foodwho:demo-highlight-orders', { detail: { active: false } }),
      )
    }
  }, [step, submittedOrder])

  useEffect(() => {
    const onGoOrders = () => {
      setStep('order')
      window.scrollTo({ top: 0, behavior: 'smooth' })
    }
    window.addEventListener('foodwho:demo-go-orders', onGoOrders)
    return () => window.removeEventListener('foodwho:demo-go-orders', onGoOrders)
  }, [])

  // Step 2 (OrdersView real card simulation)
  const [revealBank, setRevealBank] = useState(false)
  const [copiedBank, setCopiedBank] = useState(false)
  const [paid, setPaid] = useState(false)
  const [settled, setSettled] = useState(false)

  // Step 3 (Muse safe preview_order -> confirm_order)
  const [musePreviewed, setMusePreviewed] = useState(false)

  const cats = ['ALL', '鍋物', '主食', '小菜', '飲料']
  const filteredMenu = DEMO_MENU.filter((m) => {
    if (cat !== 'ALL' && m.cat !== cat) return false
    return true
  })

  // Truly merge user's submitted cart items into EXISTING_SHEET by item name
  const mergedSheet = (() => {
    const map = new Map<
      string,
      { item: string; qty: number; buyers: string[]; price: number; hasMe: boolean }
    >()
    for (const line of EXISTING_SHEET) {
      map.set(line.item, {
        item: line.item,
        qty: line.qty,
        buyers: [...line.buyers],
        price: line.price,
        hasMe: false,
      })
    }
    if (submittedOrder) {
      for (const c of cart) {
        const myLabel = `你 ×${c.qty}${note ? `（${note}）` : ''}`
        const cur = map.get(c.name)
        if (cur) {
          cur.qty += c.qty
          cur.buyers.push(myLabel)
          cur.price += c.price * c.qty
          cur.hasMe = true
        } else {
          map.set(c.name, {
            item: c.name,
            qty: c.qty,
            buyers: [myLabel],
            price: c.price * c.qty,
            hasMe: true,
          })
        }
      }
    }
    return [...map.values()]
  })()

  function finishDemo(target = '/') {
    markOnboardingSeenLocal()
    if (session?.user) {
      void api('/api/me/onboarding-seen', { method: 'POST' })
        .then(() => invalidateCache('/api/me'))
        .catch(() => {})
    }
    navigate(target)
  }

  function toggleItem(name: string, price: number) {
    tgHapticSelection()
    setCart((prev) => {
      const idx = prev.findIndex((c) => c.name === name)
      if (idx >= 0) {
        if (prev[idx]!.qty === 1) return prev.filter((_, i) => i !== idx)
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

  function runMockAiPick() {
    tgHapticNotify('success')
    setCart([
      { name: '臭豆腐', price: 60, qty: 1 },
      { name: '控肉飯', price: 90, qty: 1 },
    ])
    setNote('不要香菜')
    toast(isEn ? 'AI picked 2 items + note!' : 'AI 已解析輸入框並選好「臭豆腐＋控肉飯」，備註「不要香菜」！')
  }

  const cartMealTotal = cart.reduce((s, c) => s + c.price * c.qty, 0)
  const fee = 10
  const cartSummaryText =
    cart.length > 0 ? cart.map((c) => (c.qty > 1 ? `${c.name} ×${c.qty}` : c.name)).join(' + ') : '臭豆腐 + 控肉飯'

  return (
    <div className="mx-auto max-w-2xl space-y-4 pb-8 animate-fw-fade-up">
      {/* Persistent Sandbox Banner */}
      <div className="sticky top-[calc(var(--fw-safe-top)+3.75rem)] z-20 rounded-2xl border border-orange-300/90 bg-white/95 p-3 shadow-sm backdrop-blur-md dark:border-orange-500/40 dark:bg-stone-900/95">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span className="inline-flex items-center gap-1 rounded-full bg-orange-100 px-2.5 py-0.5 text-[11px] font-extrabold text-orange-800 dark:bg-orange-500/20 dark:text-orange-300">
              <IconSparkles size={11} />
              {isEn ? 'Interactive Sandbox' : '實境模擬模式'}
            </span>
            <span className="text-[11px] text-stone-500 dark:text-stone-400">
              {isEn ? 'Real UI · Zero real orders' : '真實介面操作 · 不會建立真實訂單'}
            </span>
          </div>
          <button
            type="button"
            onClick={() => finishDemo('/')}
            className="inline-flex cursor-pointer items-center gap-1 rounded-xl border border-stone-200 px-2.5 py-1 text-[11px] font-bold text-stone-600 hover:bg-stone-100 dark:border-stone-700 dark:text-stone-300 dark:hover:bg-stone-800"
          >
            <span>{isEn ? 'Exit demo' : '結束試玩'}</span>
            <IconX size={12} />
          </button>
        </div>

        {/* Stepper pills */}
        <div className="mt-2.5 grid grid-cols-3 gap-1.5 text-[11px]">
          {(
            [
              { id: 'post', label: isEn ? '1. Post & Menu' : '1. 貼文頁點餐' },
              { id: 'order', label: isEn ? '2. Order & Pay' : '2. 訂單追蹤結清' },
              { id: 'muse', label: isEn ? '3. Muse AI' : '3. Muse 安全點餐' },
            ] as const
          ).map((s) => {
            const active = step === s.id
            return (
              <button
                key={s.id}
                type="button"
                onClick={() => setStep(s.id)}
                className={`cursor-pointer rounded-xl px-2.5 py-1.5 text-center font-bold transition ${
                  active
                    ? 'bg-orange-600 text-white shadow-2xs'
                    : 'bg-stone-100 text-stone-600 hover:bg-stone-200/70 dark:bg-stone-800 dark:text-stone-300'
                }`}
              >
                {s.label}
              </button>
            )
          })}
        </div>
      </div>

      {/* ================= STEP 1: ACTUAL POST PAGE UI ================= */}
      {step === 'post' && (
        <div className="space-y-4">
          {/* Real Post Header Card */}
          <article className="rounded-3xl border border-stone-200/80 bg-white p-5 shadow-sm dark:border-stone-800 dark:bg-stone-900">
            <div className="flex flex-wrap items-center gap-2">
              <span className="rounded-full bg-orange-100 px-2.5 py-0.5 text-[11px] font-extrabold text-orange-800 dark:bg-orange-500/20 dark:text-orange-300">
                順路團
              </span>
              <span className="rounded-full bg-emerald-50 px-2.5 py-0.5 text-[11px] font-bold text-emerald-700 ring-1 ring-emerald-200/80 dark:bg-emerald-500/15 dark:text-emerald-300">
                進行中
              </span>
              <span className="rounded-full bg-indigo-50 px-2.5 py-0.5 text-[11px] font-semibold text-indigo-700 dark:bg-indigo-500/15 dark:text-indigo-200">
                國立暨南國際大學
              </span>
            </div>

            <div className="mt-2.5 flex flex-wrap items-center gap-2">
              <h1 className="text-xl font-extrabold text-stone-900 dark:text-stone-50">佩容小吃</h1>
              <span className="inline-flex items-center gap-1 rounded-full border border-stone-200 bg-stone-50 px-2.5 py-0.5 text-[11px] font-semibold text-stone-600 dark:border-stone-700 dark:bg-stone-800 dark:text-stone-300">
                <IconMapPin size={11} className="text-orange-500" />
                Google Maps
                <IconExternalLink size={10} />
              </span>
            </div>

            <p className="mt-2 text-sm leading-relaxed text-stone-700 dark:text-stone-300">
              順路團：去佩容小吃買晚餐，17:45 結單，18:00 帶回管理學院 R104，最多帶 10 人，跑腿費 NT$10。
            </p>

            {/* 3 real stat tiles */}
            <div className="mt-4 grid grid-cols-3 gap-2.5">
              <div className="rounded-2xl border border-stone-200/80 bg-stone-50/70 p-3 dark:border-stone-800 dark:bg-stone-800/50">
                <div className="flex items-center gap-1 text-[11px] text-stone-500">
                  <IconClock size={12} /> 截止
                </div>
                <div className="mt-1 text-base font-extrabold text-stone-900 tabular-nums dark:text-stone-50">
                  17:45
                </div>
                <div className="text-[10.5px] text-orange-600 dark:text-orange-400">預計取餐 18:00</div>
              </div>
              <div className="rounded-2xl border border-stone-200/80 bg-stone-50/70 p-3 dark:border-stone-800 dark:bg-stone-800/50">
                <div className="flex items-center gap-1 text-[11px] text-stone-500">
                  <IconMapPin size={12} /> 地點 / 取貨
                </div>
                <div className="mt-1 text-base font-extrabold text-stone-900 dark:text-stone-50">
                  管理學院
                </div>
                <div className="text-[10.5px] text-stone-500">R104</div>
              </div>
              <div className="rounded-2xl border border-stone-200/80 bg-stone-50/70 p-3 dark:border-stone-800 dark:bg-stone-800/50">
                <div className="flex items-center gap-1 text-[11px] text-stone-500">
                  <IconUsers size={12} /> 目前參與
                </div>
                <div className="mt-1 text-base font-extrabold text-stone-900 tabular-nums dark:text-stone-50">
                  {submittedOrder ? 4 : 3} / 10 人
                </div>
                <div className="text-[10.5px] font-bold text-emerald-600 dark:text-emerald-400">
                  跑腿費 $10
                </div>
              </div>
            </div>
          </article>

          {/* Real Reference Menu Card with Category Chips + Smart AI Order Bar */}
          <section className="rounded-3xl border border-amber-200/90 bg-white p-5 shadow-sm dark:border-amber-500/35 dark:bg-stone-900">
            <div className="flex items-center gap-2.5">
              <span className="flex h-7 w-7 items-center justify-center rounded-xl bg-amber-100 text-orange-600 dark:bg-amber-500/20 dark:text-amber-300">
                <IconBookOpen size={15} />
              </span>
              <h2 className="text-sm font-bold text-stone-900 dark:text-stone-50">
                參考菜單（共 {DEMO_MENU.length} 項）
              </h2>
            </div>
            <p className="mt-1 text-xs text-stone-500">
              點品項即可多選（數量 1 再點一次取消），或直接輸入自然語言按「AI 幫我點」。
            </p>

            {/* Category filter chips */}
            <div className="no-scrollbar mt-3 flex items-center gap-1.5 overflow-x-auto pb-0.5">
              {cats.map((c) => (
                <button
                  key={c}
                  type="button"
                  onClick={() => setCat(c)}
                  className={`shrink-0 cursor-pointer rounded-full px-3 py-1 text-[11px] font-bold transition ${
                    cat === c
                      ? 'bg-orange-600 text-white shadow-2xs'
                      : 'border border-stone-200/90 bg-stone-50 text-stone-600 hover:border-orange-300 dark:border-stone-700 dark:bg-stone-800 dark:text-stone-300'
                  }`}
                >
                  {c === 'ALL' ? `全部 (${DEMO_MENU.length})` : c}
                </button>
              ))}
            </div>

            {/* Smart Order Bar (pre-filled read-only demo prompt matching real input UI) */}
            <div className="mt-2.5 space-y-1">
              <div className="flex items-center gap-1.5">
                <div className="relative flex-1">
                  <IconSearch
                    size={14}
                    className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-orange-500"
                  />
                  <input
                    value={query}
                    readOnly
                    aria-label="AI 幫我點預設示範輸入"
                    className="w-full cursor-default rounded-xl border border-orange-300/80 bg-orange-50/50 py-2 pl-8.5 pr-20 text-base sm:text-xs font-medium text-stone-900 focus:outline-none dark:border-orange-500/40 dark:bg-orange-500/10 dark:text-stone-100"
                  />
                  <span className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 rounded-md bg-stone-200/80 px-1.5 py-0.5 text-[10px] font-bold text-stone-600 dark:bg-stone-800 dark:text-stone-300">
                    示範預填
                  </span>
                </div>
                <button
                  type="button"
                  onClick={runMockAiPick}
                  className="inline-flex shrink-0 cursor-pointer items-center gap-1 whitespace-nowrap rounded-xl bg-gradient-to-r from-orange-600 to-amber-500 px-3 py-2 text-xs font-extrabold text-white shadow-2xs transition hover:from-orange-700 hover:to-amber-600"
                >
                  <IconSparkles size={13} />
                  AI 幫我點
                </button>
              </div>
              <p className="text-[11px] text-stone-400">
                實境模擬已先幫你填好自然語言點餐範例（唯讀），直接按右側「AI 幫我點」體驗自動選品項與備註。
              </p>
            </div>

            {/* Menu Grid */}
            <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2">
              {filteredMenu.map((m) => {
                const hit = cart.find((c) => c.name === m.name)
                return (
                  <div
                    key={m.name}
                    onClick={() => toggleItem(m.name, m.price)}
                    className={`flex cursor-pointer items-center justify-between gap-2 rounded-2xl border px-3.5 py-2.5 text-xs transition ${
                      hit
                        ? 'border-orange-500 bg-orange-50 ring-1 ring-orange-400/40 dark:bg-orange-500/15'
                        : 'border-stone-200/80 bg-stone-50/70 hover:border-orange-300 dark:border-stone-700 dark:bg-stone-800/60'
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
                            className="flex h-6 w-6 cursor-pointer items-center justify-center rounded-md hover:bg-orange-700"
                          >
                            <IconMinus size={11} />
                          </button>
                          <span className="min-w-5 text-center text-[11px] font-extrabold tabular-nums">
                            {hit.qty}
                          </span>
                          <button
                            type="button"
                            onClick={() => stepQty(m.name, 1)}
                            className="flex h-6 w-6 cursor-pointer items-center justify-center rounded-md hover:bg-orange-700"
                          >
                            <IconPlus size={11} />
                          </button>
                        </div>
                      ) : (
                        <span className="rounded-lg bg-orange-600 px-2 py-0.5 text-[10px] font-bold text-white">
                          選這個
                        </span>
                      )}
                    </div>
                  </div>
                )
              })}
            </div>

            {/* Cart & Submit */}
            <div className="mt-4 rounded-2xl border border-orange-200/80 bg-orange-50/60 p-3.5 text-xs dark:border-orange-500/30 dark:bg-orange-500/10">
              {cart.length === 0 ? (
                <p className="text-stone-500 dark:text-stone-300">
                  👆 點選上方任意品項（或按「AI 幫我點」）試著把餐點放進購物車
                </p>
              ) : (
                <div className="space-y-2.5">
                  <div className="flex items-center justify-between font-bold text-orange-950 dark:text-orange-100">
                    <span>
                      已選：{cartSummaryText}
                      {note ? `（${note}）` : ''}
                    </span>
                    <span className="tabular-nums">預估 NT${cartMealTotal + fee}</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      tgHapticNotify('success')
                      setSubmittedOrder(true)
                      toast('模擬跟團成功！下滑看採購清單自動合併，或進入下一步追蹤訂單')
                    }}
                    className="flex w-full cursor-pointer items-center justify-center gap-1.5 rounded-xl bg-gradient-to-r from-orange-600 to-orange-500 px-4 py-2.5 text-xs font-extrabold text-white shadow-xs transition hover:from-orange-700 hover:to-orange-600"
                  >
                    <IconCheck size={14} />
                    {submittedOrder ? '已送出模擬訂單 ✓（可點下方前往訂單追蹤）' : '送出模擬跟團訂單（+1）'}
                  </button>
                </div>
              )}
            </div>
          </section>

          {/* Real Order Sheet Card */}
          <section className="rounded-3xl border border-stone-200/80 bg-white p-5 shadow-sm dark:border-stone-800 dark:bg-stone-900">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <IconList size={17} className="text-orange-600" />
                <h2 className="text-sm font-bold text-stone-900 dark:text-stone-50">採購清單（同品項自動合併）</h2>
              </div>
              <span className="rounded-full bg-emerald-50 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-700 ring-1 ring-emerald-200/70 dark:bg-emerald-500/15 dark:text-emerald-300">
                {submittedOrder ? '已跟團 · 可見全員明細' : '未跟團 · 僅見熱門預覽'}
              </span>
            </div>

            <div className="mt-3 space-y-2">
              {mergedSheet.map((line) => (
                <div
                  key={line.item}
                  className={`flex items-center justify-between rounded-2xl border px-3.5 py-2.5 text-xs ${
                    line.hasMe
                      ? 'border-emerald-300 bg-emerald-50/70 dark:border-emerald-500/40 dark:bg-emerald-500/15'
                      : 'border-stone-200/70 bg-stone-50/70 dark:border-stone-800 dark:bg-stone-800/50'
                  }`}
                >
                  <div>
                    <div className="font-bold text-stone-900 dark:text-stone-100">
                      {line.item}{' '}
                      <span className="text-orange-600 dark:text-orange-400">×{line.qty}</span>
                      {line.hasMe && (
                        <span className="ml-1.5 rounded-full bg-emerald-100 px-1.5 py-0.5 text-[10px] font-bold text-emerald-800 dark:bg-emerald-500/25 dark:text-emerald-200">
                          已合併你的餐點
                        </span>
                      )}
                    </div>
                    {submittedOrder && (
                      <div className="mt-0.5 text-[11px] text-stone-500 dark:text-stone-300">
                        {line.buyers.join(' · ')}
                      </div>
                    )}
                  </div>
                  <span className="font-bold text-stone-700 tabular-nums dark:text-stone-300">
                    NT${line.price}
                  </span>
                </div>
              ))}
            </div>

            {submittedOrder ? (
              <div className="mt-4 flex items-center gap-2.5 rounded-2xl border border-orange-300/90 bg-orange-50/80 px-4 py-3 text-xs font-bold text-orange-950 dark:border-orange-500/40 dark:bg-orange-500/15 dark:text-orange-100">
                <IconSparkles size={15} className="shrink-0 text-orange-600 dark:text-orange-400" />
                <span>
                  下一步：請直接點擊畫面左側（手機為底部）亮起的「<strong>訂單</strong>」導覽按鈕，體驗真實切換到訂單追蹤頁！
                </span>
              </div>
            ) : (
              <p className="mt-3 text-center text-[11px] text-stone-400">
                請先於上方參考菜單送出模擬跟團訂單，即可解鎖合併明細與下一步引導。
              </p>
            )}
          </section>
        </div>
      )}

      {/* ================= STEP 2: ACTUAL ORDERS VIEW CARD UI ================= */}
      {step === 'order' && (
        <article className="rounded-3xl border border-stone-200/80 bg-white p-5 shadow-sm dark:border-stone-800 dark:bg-stone-900">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <span className="rounded-full bg-orange-100 px-2.5 py-0.5 text-[11px] font-extrabold text-orange-800 dark:bg-orange-500/20 dark:text-orange-300">
                順路團
              </span>
              <h2 className="text-base font-extrabold text-stone-900 dark:text-stone-50">佩容小吃</h2>
            </div>
            <span className="text-xs font-bold text-stone-500 tabular-nums">{settled ? '6/6' : '4/6'}</span>
          </div>

          <div className="mt-2 flex items-center gap-2 text-xs text-stone-500">
            <IconTruck size={14} className="text-orange-500" />
            <span>跑腿者：RegChien</span>
          </div>

          {/* Real 6-segment progress bar */}
          <div className="mt-3 grid grid-cols-6 gap-1.5">
            {[0, 1, 2, 3, 4, 5].map((idx) => (
              <div
                key={idx}
                className={`h-1.5 rounded-full ${
                  settled
                    ? 'bg-emerald-500'
                    : idx < 3
                      ? 'bg-emerald-500'
                      : idx === 3
                        ? 'bg-orange-500'
                        : 'bg-stone-200 dark:bg-stone-700'
                }`}
              />
            ))}
          </div>

          {/* Real Sky Live Progress Banner */}
          <div className="mt-3 rounded-2xl border border-sky-200/80 bg-sky-50/60 px-3.5 py-2.5 text-xs">
            <div className="flex items-center justify-between gap-2 text-sky-950">
              <span className="inline-flex items-center gap-1 font-bold">
                <IconMapPin size={12} className="text-sky-600" />
                管理學院 R104（已送達取貨點）
              </span>
              <span className="text-[10.5px] text-sky-700/70">RegChien · 剛剛</span>
            </div>
          </div>

          {/* 3-column Order Summary */}
          <div className="mt-3 grid grid-cols-3 gap-2 rounded-2xl bg-stone-50/80 p-3.5 text-xs dark:bg-stone-800/50">
            <div>
              <div className="text-[11px] text-stone-500">品項</div>
              <div className="mt-0.5 font-bold text-stone-900 dark:text-stone-100">{cartSummaryText}</div>
            </div>
            <div>
              <div className="text-[11px] text-stone-500">實價餐費</div>
              <div className="mt-0.5 font-extrabold text-stone-900 tabular-nums dark:text-stone-100">
                NT${cartMealTotal || 150}
              </div>
            </div>
            <div>
              <div className="text-[11px] text-stone-500">跑腿費</div>
              <div className="mt-0.5 font-extrabold text-emerald-600 tabular-nums dark:text-emerald-400">
                NT$10
              </div>
            </div>
          </div>

          {/* Real One-Way Runner Payout Account Card */}
          <div className="mt-3.5 rounded-2xl border border-emerald-200/80 bg-emerald-50/55 p-3.5 text-xs dark:border-emerald-500/30 dark:bg-emerald-950/25">
            <div className="flex items-center gap-1.5 text-[11px] font-extrabold text-emerald-900 dark:text-emerald-200">
              <IconShield size={13} className="text-emerald-600 dark:text-emerald-400" />
              <span>RegChien 分享的收款資訊（僅跑腿者單向分享給買家）</span>
            </div>
            <div className="mt-2 rounded-xl border border-emerald-200/70 bg-white/95 p-3 dark:border-emerald-500/25 dark:bg-stone-900/90">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1 font-bold text-stone-700 dark:text-stone-200">
                  <IconWallet size={12} className="text-emerald-600" />
                  收款帳號 · 822 中國信託
                </span>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setRevealBank((v) => !v)}
                    className="cursor-pointer rounded-lg border border-stone-200 px-2 py-0.5 text-[10.5px] font-semibold text-stone-600 hover:bg-stone-50 dark:border-stone-700 dark:text-stone-300"
                  >
                    {revealBank ? '隱藏完整帳號' : '顯示完整帳號'}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      tgHapticSelection()
                      setCopiedBank(true)
                      toast('已複製模擬收款帳號！')
                    }}
                    className="inline-flex cursor-pointer items-center gap-1 rounded-lg bg-emerald-600 px-2 py-0.5 text-[10.5px] font-bold text-white hover:bg-emerald-700"
                  >
                    {copiedBank ? <IconCheck size={11} /> : <IconCopy size={11} />}
                    {copiedBank ? '已複製' : '複製帳號'}
                  </button>
                </div>
              </div>
              <p className="mt-1.5 font-mono text-sm font-extrabold tracking-wide text-stone-900 tabular-nums dark:text-stone-50">
                {revealBank ? '901540123456' : '••••••••3456'}
              </p>
            </div>
          </div>

          {/* Action buttons */}
          <div className="mt-4 flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => {
                tgHapticNotify('success')
                setPaid(true)
                toast('已標記付款，對方會收到通知！')
              }}
              className={`cursor-pointer rounded-xl px-3.5 py-2 text-xs font-bold transition ${
                paid
                  ? 'border border-emerald-300 bg-emerald-50 text-emerald-800 dark:border-emerald-500/40 dark:bg-emerald-500/15 dark:text-emerald-200'
                  : 'border border-stone-200 bg-stone-50 text-stone-700 hover:bg-stone-100 dark:border-stone-700 dark:bg-stone-800 dark:text-stone-200'
              }`}
            >
              {paid ? '✓ 已標記轉帳付款' : '標記已付款'}
            </button>
            <button
              type="button"
              onClick={() => {
                tgHapticNotify('success')
                setSettled(true)
                setStep('muse')
                window.scrollTo({ top: 0, behavior: 'smooth' })
              }}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl bg-orange-600 px-4 py-2 text-xs font-extrabold text-white shadow-xs transition hover:bg-orange-700"
            >
              <IconCheckCircle size={14} />
              確認取餐結清 → 下一步體驗 Muse AI
            </button>
          </div>
        </article>
      )}

      {/* ================= STEP 3: MUSE SAFE TWO-STEP ORDERING ================= */}
      {step === 'muse' && (
        <section className="rounded-3xl border border-indigo-200/80 bg-gradient-to-br from-indigo-50/70 via-white to-sky-50/55 p-5 shadow-sm dark:border-indigo-500/30 dark:from-indigo-500/12 dark:via-stone-900 dark:to-sky-500/10">
          <span className="inline-flex items-center gap-1 rounded-full bg-indigo-100 px-2.5 py-0.5 text-[11px] font-extrabold text-indigo-800 dark:bg-indigo-500/25 dark:text-indigo-200">
            <IconSparkles size={11} />
            Muse AI × MCP × Tokenbar 實境預覽
          </span>
          <h2 className="mt-2.5 text-base font-extrabold text-stone-900 dark:text-stone-50">
            下次懶得自己開網頁？讓你的 Muse 幫你安全點餐
          </h2>
          <p className="mt-1 text-xs leading-relaxed text-stone-600 dark:text-stone-300">
            透過 Foodwho Remote MCP 與 Tokenbar，你可以直接用一句話請 Muse 幫你查團、檢查預算並確認後送單。
          </p>

          <div className="mt-4 space-y-2.5">
            <div className="rounded-2xl border border-stone-200/80 bg-white/95 p-3.5 text-xs dark:border-stone-700 dark:bg-stone-900">
              <div className="font-bold text-stone-900 dark:text-stone-100">
                你 → Muse：「幫我看看佩容小吃團，點一份臭豆腐，預算 120 內。」
              </div>
              {!musePreviewed ? (
                <button
                  type="button"
                  onClick={() => {
                    tgHapticSelection()
                    setMusePreviewed(true)
                  }}
                  className="mt-3 inline-flex cursor-pointer items-center gap-1.5 rounded-xl bg-indigo-600 px-3.5 py-2 text-xs font-extrabold text-white transition hover:bg-indigo-700"
                >
                  <IconSparkles size={13} />
                  模擬 Muse 呼叫 preview_order
                </button>
              ) : (
                <div className="mt-3 rounded-xl border border-emerald-200/80 bg-emerald-50/60 p-3 dark:border-emerald-500/30 dark:bg-emerald-950/25">
                  <div className="flex items-center justify-between font-extrabold text-emerald-950 dark:text-emerald-100">
                    <span>🤖 Muse · 兩段式安全確認摘要</span>
                    <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] text-emerald-800 dark:bg-emerald-500/25 dark:text-emerald-200">
                      符合 NT$120 預算
                    </span>
                  </div>
                  <p className="mt-1.5 text-stone-700 dark:text-stone-200">
                    佩容小吃（RegChien 開團 · 17:45 截止）：臭豆腐 ×1（NT$60）＋ 跑腿費 NT$10 ＝ 預估 NT$70。
                  </p>
                  <p className="mt-1 flex items-center gap-1 text-[11px] text-stone-500">
                    <IconShield size={12} className="text-emerald-600" />
                    未經你確認前 AI 無法送單；金流與轉帳留在人類之間。
                  </p>
                  <button
                    type="button"
                    onClick={() => {
                      tgHapticNotify('success')
                      setStep('done')
                    }}
                    className="mt-3 w-full cursor-pointer rounded-xl bg-gradient-to-r from-indigo-600 to-sky-600 px-4 py-2 text-xs font-extrabold text-white transition hover:from-indigo-700 hover:to-sky-700"
                  >
                    確認品項與金額，讓 Muse 送出模擬單
                  </button>
                </div>
              )}
            </div>
          </div>
        </section>
      )}

      {/* ================= DONE ================= */}
      {step === 'done' && (
        <section className="rounded-3xl border border-emerald-200/90 bg-white p-6 text-center shadow-sm dark:border-emerald-500/30 dark:bg-stone-900">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-emerald-100 text-emerald-600 dark:bg-emerald-500/20 dark:text-emerald-300">
            <IconCheckCircle size={26} />
          </div>
          <h2 className="mt-3 text-lg font-extrabold text-stone-900 dark:text-stone-50">
            實境演練完成！你已經完全熟悉 Foodwho
          </h2>
          <p className="mt-1.5 text-xs leading-relaxed text-stone-600 dark:text-stone-300">
            剛才操作的就是 Foodwho 真實的貼文點餐頁、訂單追蹤卡與 Muse 兩段確認流程。現在就可以開始使用真實功能了！
          </p>
          <div className="mt-5 flex flex-wrap items-center justify-center gap-2.5">
            <button
              type="button"
              onClick={() => finishDemo('/')}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-2xl bg-gradient-to-r from-orange-600 to-orange-500 px-5 py-2.5 text-xs font-extrabold text-white shadow-xs transition hover:from-orange-700 hover:to-orange-600"
            >
              逛逛真實校園順路團
            </button>
            <Link
              to="/settings"
              onClick={() => markOnboardingSeenLocal()}
              className="inline-flex items-center gap-1.5 rounded-2xl border border-indigo-200 bg-indigo-50/80 px-4 py-2.5 text-xs font-bold text-indigo-800 hover:bg-indigo-100 dark:border-indigo-500/35 dark:bg-indigo-500/15 dark:text-indigo-200"
            >
              <IconSparkles size={13} />
              去設定串接我的 Muse
            </Link>
          </div>
        </section>
      )}
    </div>
  )
}
