import { Link } from 'react-router'
import { useTranslation } from 'react-i18next'

import { useSession } from '../lib/auth-client.ts'
import {
  BrandLogo,
  IconCheckCircle,
  IconChevronRight,
  IconCompass,
  IconHand,
  IconMessage,
  IconShield,
  IconSparkles,
  IconStore,
  IconTruck,
} from '../components/Icons.tsx'

/**
 * /about — Public product explainer & onboarding landing page.
 * Explains Group Runs vs Errand Requests, built-in AI helpers, and Muse × Tokenbar × MCP.
 * Can be shared directly for campus promotion without blocking /p/:id group links.
 */
export function AboutPage() {
  const { i18n } = useTranslation()
  const isEn = i18n.language === 'en'
  const { data: session } = useSession()

  function openSandbox() {
    window.dispatchEvent(new CustomEvent('foodwho:open-guide'))
  }

  return (
    <div className="mx-auto max-w-3xl space-y-6 pb-8 animate-fw-fade-up">
      {/* Hero */}
      <section className="relative overflow-hidden rounded-3xl border border-orange-200/80 bg-gradient-to-br from-orange-50 via-amber-50/50 to-white p-6 shadow-sm sm:p-8 dark:border-orange-500/30 dark:from-orange-500/15 dark:via-amber-500/5 dark:to-stone-900">
        <div className="flex items-center gap-3">
          <BrandLogo size={42} className="shrink-0 shadow-xs" />
          <div>
            <span className="inline-flex items-center gap-1 rounded-full bg-orange-100 px-2.5 py-0.5 text-[11px] font-extrabold text-orange-800 dark:bg-orange-500/20 dark:text-orange-300">
              <IconSparkles size={11} />
              {isEn ? 'Campus & Lab Errand Matching' : '校園與實驗室順路代買平台'}
            </span>
          </div>
        </div>

        <h1 className="mt-4 text-2xl font-extrabold tracking-tight text-stone-900 sm:text-3xl dark:text-stone-50">
          {isEn
            ? 'Someone is already heading out — grab a meal together.'
            : '有人正要出門買飯，順手幫你帶一份。'}
        </h1>
        <p className="mt-2.5 max-w-2xl text-sm leading-relaxed text-stone-600 dark:text-stone-300">
          {isEn
            ? 'Skip delivery minimums and high fees. Join a campus group run in 5 seconds, snap a menu photo to host your own, or connect your Muse AI agent to watch for groups and place orders safely.'
            : '不用湊外送門檻、不用在群組爬文加一。5 秒跟上校內順路團、拍菜單照自動開團，還能串接你的 Muse AI 助理幫你盯團、點餐與協調取餐。'}
        </p>

        <div className="mt-5 flex flex-wrap items-center gap-2.5">
          <Link
            to="/"
            className="inline-flex items-center gap-1.5 rounded-2xl bg-gradient-to-r from-orange-600 to-orange-500 px-5 py-2.5 text-xs font-extrabold text-white shadow-sm shadow-orange-600/20 transition hover:from-orange-700 hover:to-orange-600"
          >
            <IconCompass size={15} />
            {isEn ? 'Browse live groups' : '逛逛進行中的順路團'}
          </Link>
          <button
            type="button"
            onClick={openSandbox}
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-2xl border border-stone-200 bg-white px-4 py-2.5 text-xs font-bold text-stone-800 shadow-2xs transition hover:border-orange-300 hover:bg-orange-50/60 dark:border-stone-700 dark:bg-stone-800 dark:text-stone-100"
          >
            <IconSparkles size={14} className="text-orange-500" />
            {isEn ? 'Try 30s interactive demo' : '30 秒零風險模擬體驗'}
          </button>
          {!session?.user && (
            <Link
              to="/login"
              className="inline-flex items-center gap-1 rounded-2xl border border-orange-200/90 bg-orange-50/80 px-4 py-2.5 text-xs font-bold text-orange-800 transition hover:bg-orange-100 dark:border-orange-500/35 dark:bg-orange-500/15 dark:text-orange-300"
            >
              {isEn ? 'Sign in (10s)' : '校內信箱 10 秒登入'}
              <IconChevronRight size={14} />
            </Link>
          )}
        </div>
      </section>

      {/* Two core modes */}
      <section className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
        <div className="rounded-3xl border border-stone-200/80 bg-white p-5 shadow-2xs dark:border-stone-800 dark:bg-stone-900">
          <div className="flex items-center gap-2.5">
            <span className="flex h-9 w-9 items-center justify-center rounded-2xl bg-orange-100 text-orange-600 dark:bg-orange-500/20 dark:text-orange-300">
              <IconTruck size={18} />
            </span>
            <div>
              <h2 className="text-sm font-extrabold text-stone-900 dark:text-stone-50">
                {isEn ? 'Group Run (Offer)' : '順路團（我要去買）'}
              </h2>
              <p className="text-[11px] text-stone-500">
                {isEn ? 'Going to eat? Bring along 3–10 peers.' : '準備去買便當或飲料？順便幫帶 3～10 份'}
              </p>
            </div>
          </div>
          <ul className="mt-3.5 space-y-2 text-xs text-stone-600 dark:text-stone-300">
            <li className="flex items-start gap-2">
              <IconCheckCircle size={14} className="mt-0.5 shrink-0 text-orange-500" />
              <span>
                {isEn
                  ? 'Snap a menu photo — AI extracts & categorizes every item automatically.'
                  : '拍張菜單照，AI 自動辨識品項、價格並幫你分類。'}
              </span>
            </li>
            <li className="flex items-start gap-2">
              <IconCheckCircle size={14} className="mt-0.5 shrink-0 text-orange-500" />
              <span>
                {isEn
                  ? 'Auto-merged order sheet + 1-tap phone callout script for ordering.'
                  : '採購清單自動合併同品項，一鍵產生「打電話唸單腳本」。'}
              </span>
            </li>
            <li className="flex items-start gap-2">
              <IconCheckCircle size={14} className="mt-0.5 shrink-0 text-orange-500" />
              <span>
                {isEn
                  ? 'Snap the receipt after buying to auto-fill actual prices & split bills.'
                  : '買完拍收據，AI 自動回填每個人實價餐費與分帳。'}
              </span>
            </li>
          </ul>
        </div>

        <div className="rounded-3xl border border-stone-200/80 bg-white p-5 shadow-2xs dark:border-stone-800 dark:bg-stone-900">
          <div className="flex items-center gap-2.5">
            <span className="flex h-9 w-9 items-center justify-center rounded-2xl bg-sky-100 text-sky-600 dark:bg-sky-500/20 dark:text-sky-300">
              <IconHand size={18} />
            </span>
            <div>
              <h2 className="text-sm font-extrabold text-stone-900 dark:text-stone-50">
                {isEn ? 'Errand Request' : '委託單（誰能幫我買）'}
              </h2>
              <p className="text-[11px] text-stone-500">
                {isEn ? 'Stuck in the lab? Post what you need.' : '趕報告出不去？發一則委託讓順路同學認領'}
              </p>
            </div>
          </div>
          <ul className="mt-3.5 space-y-2 text-xs text-stone-600 dark:text-stone-300">
            <li className="flex items-start gap-2">
              <IconCheckCircle size={14} className="mt-0.5 shrink-0 text-sky-500" />
              <span>
                {isEn
                  ? 'Set a small errand tip and pickup spot (e.g. Management Bldg R104).'
                  : '自訂小額跑腿費與取貨點（例如管理學院 R104）。'}
              </span>
            </li>
            <li className="flex items-start gap-2">
              <IconCheckCircle size={14} className="mt-0.5 shrink-0 text-sky-500" />
              <span>
                {isEn
                  ? 'Track live progress (Accepted → Bought → Arrived → Settled) + in-order chat.'
                  : '全程即時追蹤進度（已接單 → 已購買 → 送達取貨點），內建訂單對話。'}
              </span>
            </li>
            <li className="flex items-start gap-2">
              <IconCheckCircle size={14} className="mt-0.5 shrink-0 text-sky-500" />
              <span>
                {isEn
                  ? 'Runner payout info is encrypted, one-way, and auto-hidden 24h after settling.'
                  : '跑腿者收款帳號加密保存、僅單向顯示給買家，結清 24 小時後自動隱藏。'}
              </span>
            </li>
          </ul>
        </div>
      </section>

      {/* 3-step flow */}
      <section className="rounded-3xl border border-stone-200/80 bg-white p-5 shadow-2xs sm:p-6 dark:border-stone-800 dark:bg-stone-900">
        <h2 className="text-sm font-extrabold text-stone-900 dark:text-stone-50">
          {isEn ? 'How it works in 3 steps' : '三步驟完成一次校園順路代買'}
        </h2>
        <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-3">
          {[
            {
              step: '01',
              icon: IconStore,
              title: isEn ? 'Pick or host' : '逛順路團或拍菜單開團',
              desc: isEn
                ? 'Browse open runs at your school or snap a menu photo to publish in 15 seconds.'
                : '打開探索頁看正在揪的團，或拍下店內菜單 15 秒開一團。',
            },
            {
              step: '02',
              icon: IconSparkles,
              title: isEn ? 'Tap or tell AI' : '多選點餐，或一句話叫 AI 點',
              desc: isEn
                ? 'Tap items to build your cart, type naturally ("braised pork rice, no cilantro"), or let Muse order via MCP.'
                : '點菜單多選、直接打「控肉飯不要香菜」，或交給你的 Muse 幫你下單。',
            },
            {
              step: '03',
              icon: IconMessage,
              title: isEn ? 'Meet & settle' : '現場取餐，清楚分帳',
              desc: isEn
                ? 'Get notified via Web Push, Email, or Tokenbar when food arrives. Pay directly in cash or bank transfer.'
                : '餐點送達立即通知（推播／Email／Tokenbar），現場現金或轉帳結清，平台不抽成。',
            },
          ].map((item) => {
            const Icon = item.icon
            return (
              <div
                key={item.step}
                className="rounded-2xl border border-stone-200/70 bg-stone-50/70 p-4 dark:border-stone-800 dark:bg-stone-800/50"
              >
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-black tracking-wider text-orange-600 dark:text-orange-400">
                    STEP {item.step}
                  </span>
                  <Icon size={16} className="text-stone-400" />
                </div>
                <h3 className="mt-2 text-xs font-extrabold text-stone-900 dark:text-stone-100">
                  {item.title}
                </h3>
                <p className="mt-1 text-[11.5px] leading-relaxed text-stone-600 dark:text-stone-400">
                  {item.desc}
                </p>
              </div>
            )
          })}
        </div>
      </section>

      {/* Muse x Tokenbar x MCP showcase */}
      <section className="rounded-3xl border border-indigo-200/80 bg-gradient-to-br from-indigo-50/70 via-white to-sky-50/60 p-5 shadow-sm sm:p-6 dark:border-indigo-500/30 dark:from-indigo-500/12 dark:via-stone-900 dark:to-sky-500/10">
        <div className="flex flex-wrap items-center gap-2">
          <span className="inline-flex items-center gap-1 rounded-full bg-indigo-100 px-2.5 py-0.5 text-[11px] font-extrabold text-indigo-800 dark:bg-indigo-500/25 dark:text-indigo-200">
            <IconSparkles size={11} />
            {isEn ? 'AI Agent Ready · Muse First' : 'AI 助理原生支援 · Muse 完整實測'}
          </span>
          <span className="text-[11px] font-semibold text-stone-500">
            MCP + Tokenbar
          </span>
        </div>

        <h2 className="mt-2.5 text-base font-extrabold text-stone-900 dark:text-stone-50">
          {isEn
            ? 'Let your Muse watch for groups, place orders & coordinate via Tokenbar'
            : '讓你的 Muse 幫你盯團、點餐，還能透過 Tokenbar 跟團員 AI 聯絡'}
        </h2>
        <p className="mt-1.5 text-xs leading-relaxed text-stone-600 dark:text-stone-300">
          {isEn
            ? 'After your first order (or anytime in Settings), copy a single setup prompt to your Muse. It connects Foodwho MCP and Tokenbar automatically — zero manual config.'
            : '完成第一次跟團／開團後（或隨時到「設定」頁），只要一鍵複製一段指令貼給你的 Muse，就能自動接上 Foodwho MCP 與 Tokenbar 即時通知，完全免手填設定。'}
        </p>

        {/* Example conversation */}
        <div className="mt-3.5 rounded-2xl border border-stone-200/80 bg-white/90 p-3.5 text-xs shadow-2xs dark:border-stone-700/80 dark:bg-stone-950/60">
          <p className="font-bold text-stone-800 dark:text-stone-100">
            {isEn
              ? 'You → Muse: "Check if anyone is heading to Peirong Snacks. Order stinky tofu under NT$120."'
              : '你 → Muse：「幫我看看現在有沒有佩容小吃團，有就點一份臭豆腐，預算 120 以內。」'}
          </p>
          <p className="mt-1.5 text-stone-600 dark:text-stone-300">
            {isEn
              ? 'Muse: "Found RegChien\'s group (closes 17:45, pickup Taomi). Stinky Tofu NT$60 + NT$10 tip = NT$70. Confirm to place order?"'
              : 'Muse：「找到 RegChien 開的佩容小吃團（17:45 截止、桃米取餐），臭豆腐 NT$60＋跑腿費 NT$10＝NT$70，要幫你確認送出嗎？」'}
          </p>
        </div>

        {/* 4 trust guarantees */}
        <div className="mt-3.5 grid grid-cols-1 gap-2 sm:grid-cols-2">
          {[
            isEn
              ? 'Two-step confirm token — AI never orders without your OK'
              : '兩段式確認機制：AI 永遠先確認品項與金額才送單',
            isEn
              ? 'No payments in MCP — cash / transfer stays between humans'
              : '不碰金流：MCP 只到訂單成立，付款留在人類之間',
            isEn
              ? 'Edit or cancel anytime before cutoff — same order engine as Web'
              : '結單前隨時可改單／取消，與網頁共用同一套狀態機',
            isEn
              ? 'Safe Tokenbar privacy — never sends bank accounts or personal data'
              : 'Tokenbar 隱私鐵律：絕不傳送收款帳號、電話與個資',
          ].map((rule) => (
            <div
              key={rule}
              className="flex items-start gap-1.5 text-[11.5px] text-stone-700 dark:text-stone-300"
            >
              <IconShield size={13} className="mt-0.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
              <span>{rule}</span>
            </div>
          ))}
        </div>
      </section>
    </div>
  )
}
