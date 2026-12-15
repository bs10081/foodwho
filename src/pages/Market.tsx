import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Link, useNavigate, useSearchParams } from 'react-router'

import { FeedList, FilterBar } from '../components/FeedView.tsx'
import { Compose } from '../components/Compose.tsx'
import { ContextualTip } from '../components/ContextualTip.tsx'
import { OrdersView } from '../components/OrdersView.tsx'
import {
  invalidateCache,
  useAreaList,
  useColleges,
  useMe,
  useMyPickupPoints,
  useSchools,
} from '../lib/cache.ts'
import type { PostKind } from '../lib/feed-types.ts'
import { useSession } from '../lib/auth-client.ts'
import { useFeed } from '../lib/use-feed.ts'
import { useOnlineCount, useRealtime } from '../lib/use-realtime.ts'
import {
  IconChevronRight,
  IconFlame,
  IconGlobe,
  IconHand,
  IconRefresh,
  IconSchool,
  IconSparkles,
  IconX,
} from '../components/Icons.tsx'
import { tgHapticSelection } from '../lib/telegram.ts'

function useUiLang(): string {
  const { i18n } = useTranslation()
  return i18n.language
}

/** 探索 (R1 home): anonymous-capable feed with instant SWR cache, area/kind filters + R3 school tabs. */
export function HomePage() {
  const { t } = useTranslation('feed')
  const { data: session } = useSession()
  const uiLang = useUiLang()
  const schools = useSchools()
  const me = useMe()
  const [area, setArea] = useState<string | null>(null)
  const [kindFilter, setKindFilter] = useState<PostKind | null>(null)
  const [tab, setTab] = useState<'all' | 'school' | 'open'>('all')
  const [refreshing, setRefreshing] = useState(false)
  const [heroDismissed, setHeroDismissed] = useState<boolean>(() => {
    try {
      return localStorage.getItem('foodwho:hero_dismissed_v1') === '1'
    } catch {
      return false
    }
  })

  function dismissHero() {
    setHeroDismissed(true)
    try {
      localStorage.setItem('foodwho:hero_dismissed_v1', '1')
    } catch {
      /* ignore */
    }
  }

  const featuredSchool = me.data?.schools?.[0] ?? schools[0] ?? null
  const schoolFilter =
    tab === 'school' && featuredSchool ? featuredSchool.id : tab === 'open' ? 'open' : null
  const areas = useAreaList(schoolFilter)
  const feed = useFeed(45_000, { area, school: schoolFilter }, uiLang)
  const onlineCount = useOnlineCount()

  useRealtime(() => {
    void feed.refresh()
  })

  const filteredPosts = useMemo(
    () => (kindFilter ? feed.posts.filter((p) => p.kind === kindFilter) : feed.posts),
    [feed.posts, kindFilter],
  )

  async function manualRefresh() {
    setRefreshing(true)
    await feed.refresh()
    setTimeout(() => setRefreshing(false), 300)
  }

  return (
    <div className="space-y-3.5 animate-fw-fade-up">
      {/* First-visit Hero Banner for signed-out visitors (never blocks /p/:id links, 1-tap dismissible) */}
      {!session?.user && !heroDismissed && (
        <section className="relative overflow-hidden rounded-3xl border border-orange-200/80 bg-gradient-to-br from-orange-50 via-amber-50/55 to-white p-4 shadow-2xs sm:p-5 dark:border-orange-500/30 dark:from-orange-500/14 dark:via-amber-500/5 dark:to-stone-900">
          <button
            type="button"
            onClick={dismissHero}
            aria-label={uiLang === 'en' ? 'Dismiss intro' : '收起介紹'}
            className="absolute right-3 top-3 flex h-7 w-7 cursor-pointer items-center justify-center rounded-full text-stone-400 transition hover:bg-stone-200/60 hover:text-stone-700 dark:hover:bg-stone-800 dark:hover:text-stone-200"
          >
            <IconX size={14} />
          </button>
          <div className="pr-8">
            <span className="inline-flex items-center gap-1 rounded-full bg-orange-100/90 px-2.5 py-0.5 text-[10.5px] font-extrabold text-orange-800 dark:bg-orange-500/20 dark:text-orange-300">
              <IconSparkles size={11} />
              {uiLang === 'en' ? 'Campus Group-Buy · AI Ready' : '校園順路代買 · 支援 Muse AI 點餐'}
            </span>
            <h1 className="mt-2 text-base font-extrabold tracking-tight text-stone-900 sm:text-lg dark:text-stone-50">
              {uiLang === 'en'
                ? 'Someone is heading out — grab a meal together, no delivery minimums.'
                : '有人正要去買飯，順手幫你帶一份，免湊外送門檻。'}
            </h1>
            <p className="mt-1 text-xs leading-relaxed text-stone-600 dark:text-stone-300">
              {uiLang === 'en'
                ? 'Browse live runs below, tap items to join, or connect your Muse agent via MCP + Tokenbar.'
                : '直接逛下方正在揪的順路團，5 秒跟團點餐；登入後也能拍菜單開團，或接上你的 Muse 自動盯團。'}
            </p>
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <Link
                to="/login"
                className="inline-flex items-center gap-1 rounded-xl bg-gradient-to-r from-orange-600 to-orange-500 px-3.5 py-1.5 text-xs font-extrabold text-white shadow-2xs transition hover:from-orange-700 hover:to-orange-600"
              >
                {uiLang === 'en' ? 'Sign in (10s)' : '10 秒登入開始使用'}
                <IconChevronRight size={13} />
              </Link>
              <Link
                to="/about"
                className="inline-flex items-center gap-1 rounded-xl border border-stone-200/90 bg-white/90 px-3 py-1.5 text-xs font-bold text-stone-700 transition hover:border-orange-300 hover:text-orange-700 dark:border-stone-700 dark:bg-stone-800 dark:text-stone-200"
              >
                {uiLang === 'en' ? 'How it works' : '30 秒看懂怎麼玩'}
              </Link>
              <button
                type="button"
                onClick={() => window.dispatchEvent(new CustomEvent('foodwho:open-guide'))}
                className="inline-flex cursor-pointer items-center gap-1 rounded-xl px-2.5 py-1.5 text-xs font-bold text-orange-700 transition hover:bg-orange-100/70 dark:text-orange-300 dark:hover:bg-orange-500/15"
              >
                <IconSparkles size={12} />
                {uiLang === 'en' ? 'Interactive demo' : '玩模擬體驗'}
              </button>
            </div>
          </div>
        </section>
      )}

      {/* All / School / Open Marketplace segmented switcher + refresh button */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        {featuredSchool ? (
          <div
            className="no-scrollbar inline-flex max-w-full overflow-x-auto rounded-2xl border border-stone-200/90 bg-stone-100/90 p-1"
            role="tablist"
          >
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'all'}
              onClick={() => {
                tgHapticSelection()
                setTab('all')
                setArea(null)
              }}
              className={`inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-xl px-3.5 py-1.5 text-xs font-bold transition ${
                tab === 'all'
                  ? 'bg-white text-stone-900 shadow-xs'
                  : 'text-stone-500 hover:text-stone-800'
              }`}
            >
              <IconFlame size={13} className={tab === 'all' ? 'text-orange-500' : ''} />
              {t('allMarketTab')}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'school'}
              onClick={() => {
                tgHapticSelection()
                setTab('school')
                setArea(null)
              }}
              className={`inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-xl px-3.5 py-1.5 text-xs font-bold transition ${
                tab === 'school'
                  ? 'bg-white text-stone-900 shadow-xs'
                  : 'text-stone-500 hover:text-stone-800'
              }`}
            >
              <IconSchool size={14} className={tab === 'school' ? 'text-indigo-600' : ''} />
              {featuredSchool.name}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'open'}
              onClick={() => {
                tgHapticSelection()
                setTab('open')
                setArea(null)
              }}
              className={`inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-xl px-3.5 py-1.5 text-xs font-bold transition ${
                tab === 'open'
                  ? 'bg-white text-stone-900 shadow-xs'
                  : 'text-stone-500 hover:text-stone-800'
              }`}
            >
              <IconGlobe size={14} className={tab === 'open' ? 'text-orange-600' : ''} />
              {t('openMarketTab')}
            </button>
          </div>
        ) : (
          <h1 className="text-lg font-extrabold tracking-tight text-stone-900">
            {t('openMarketTab')}
          </h1>
        )}

        <div className="flex shrink-0 items-center gap-1.5">
          {onlineCount != null && onlineCount >= 5 ? (
            <span
              className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border border-emerald-200/90 bg-emerald-50/85 px-2.5 py-1.5 text-[11px] font-bold text-emerald-800 tabular-nums dark:border-emerald-500/30 dark:bg-emerald-500/15 dark:text-emerald-300"
              title={t('onlineNow', { count: onlineCount })}
            >
              <span className="h-2 w-2 rounded-full bg-emerald-500 shadow-[0_0_0_2px_rgba(16,185,129,0.22)]" />
              {t('onlineNow', { count: onlineCount })}
            </span>
          ) : feed.stats && (feed.stats.weekMatched > 0 || feed.stats.totalMatched > 0) ? (
            <button
              type="button"
              onClick={() => {
                tgHapticSelection()
                document.getElementById('recent-matched')?.scrollIntoView({ behavior: 'smooth' })
              }}
              title={
                onlineCount != null && onlineCount > 0
                  ? t('onlineNow', { count: onlineCount })
                  : t('ledger.title')
              }
              className="inline-flex shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-full border border-orange-200/90 bg-orange-50/85 px-2.5 py-1.5 text-[11px] font-bold text-orange-800 tabular-nums transition hover:bg-orange-100/90 dark:border-orange-500/30 dark:bg-orange-500/15 dark:text-orange-300 dark:hover:bg-orange-500/25"
            >
              <IconFlame size={12} className="text-orange-500" />
              {feed.stats.weekMatched > 0
                ? t('activityPill.weekMatched', { count: feed.stats.weekMatched })
                : t('activityPill.totalMatched', { count: feed.stats.totalMatched })}
            </button>
          ) : onlineCount != null && onlineCount > 0 ? (
            <span
              className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border border-emerald-200/90 bg-emerald-50/85 px-2.5 py-1.5 text-[11px] font-bold text-emerald-800 tabular-nums dark:border-emerald-500/30 dark:bg-emerald-500/15 dark:text-emerald-300"
              title={t('onlineNow', { count: onlineCount })}
            >
              <span className="h-2 w-2 rounded-full bg-emerald-500 shadow-[0_0_0_2px_rgba(16,185,129,0.22)]" />
              {t('onlineNow', { count: onlineCount })}
            </span>
          ) : null}
          <button
            type="button"
            onClick={() => void manualRefresh()}
            className="inline-flex shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-full border border-stone-200 bg-white px-3 py-1.5 text-xs font-semibold text-stone-600 transition hover:border-stone-300 hover:bg-stone-50 hover:text-stone-900"
          >
            <IconRefresh size={13} className={refreshing ? 'animate-spin text-orange-600' : ''} />
            {t('refresh')}
          </button>
        </div>
      </div>

      <FilterBar
        areas={areas}
        area={area}
        kindFilter={kindFilter}
        onArea={setArea}
        onKindFilter={setKindFilter}
      />

      <FeedList
        posts={filteredPosts}
        state={feed.state}
        currentUserId={session?.user?.id ?? ''}
        signedIn={Boolean(session?.user)}
        uiLang={uiLang}
        onChanged={() => void feed.refresh()}
        empty={t('empty.open')}
        emptyCta={{ to: '/publish', label: t('emptyCta.publish') }}
        splitMatched
        stats={feed.stats}
      />
    </div>
  )
}

/** 接單: requests someone might still take (open, not yet claimed). */
export function TakePage() {
  const { t } = useTranslation('feed')
  const { data: session } = useSession()
  const uiLang = useUiLang()
  const areas = useAreaList()
  const [area, setArea] = useState<string | null>(null)
  const feed = useFeed(45_000, { area }, uiLang)

  useRealtime(() => {
    void feed.refresh()
  })

  const posts = useMemo(
    () =>
      feed.posts.filter(
        (p) =>
          p.kind === 'request' &&
          p.status === 'open' &&
          p.claim_name == null &&
          p.author_id !== (session?.user?.id ?? ''),
      ),
    [feed.posts, session?.user?.id],
  )

  return (
    <div className="space-y-4 animate-fw-fade-up">
      <div className="flex items-center gap-2.5">
        <span className="flex h-9 w-9 items-center justify-center rounded-2xl bg-sky-100 text-sky-700">
          <IconHand size={18} />
        </span>
        <div>
          <h1 className="text-lg font-extrabold tracking-tight text-stone-900">
            {t('takePage.title')}
          </h1>
          <p className="text-xs text-stone-500">{t('takePage.subtitle')}</p>
        </div>
      </div>

      <FilterBar
        areas={areas}
        area={area}
        onArea={setArea}
      />
      <FeedList
        posts={posts}
        state={feed.state}
        currentUserId={session?.user?.id ?? ''}
        signedIn={Boolean(session?.user)}
        uiLang={uiLang}
        onChanged={() => void feed.refresh()}
        empty={t('empty.take')}
        emptyCta={{ to: '/publish', label: t('emptyCta.offer') }}
      />
    </div>
  )
}

/** ＋發布: smart natural-language compose wizard → redirects to shareable /p/:id! */
export function PublishPage() {
  const { t, i18n } = useTranslation('feed')
  const isEn = i18n.language === 'en'
  const { data: session } = useSession()
  const navigate = useNavigate()
  const [searchParams] = useSearchParams()
  const labs = useColleges()
  const areas = useAreaList()
  const me = useMe()
  const points = useMyPickupPoints(Boolean(session?.user))

  const defaultArea = me.data?.prefs?.defaultArea ?? null
  const firstSchool = me.data?.schools?.[0]
  const primarySchool = firstSchool ? { id: firstSchool.id, name: firstSchool.name } : null
  const rawKind = searchParams.get('kind')
  const initialKind: PostKind | null =
    rawKind === 'offer' || rawKind === 'request' ? rawKind : null
  const initialStore = searchParams.get('store')?.trim() || null

  if (!session?.user) return null

  return (
    <div className="mx-auto max-w-2xl space-y-4 animate-fw-fade-up">
      <div>
        <h1 className="text-xl font-extrabold tracking-tight text-stone-900">
          {t('compose.title')}
        </h1>
        <p className="mt-0.5 text-xs text-stone-500">{t('compose.pageSubtitle')}</p>
      </div>
      <ContextualTip
        id="publish_ocr"
        tone="amber"
        text={
          isEn
            ? 'Tip: Snap a photo of the paper menu — AI extracts items & prices automatically.'
            : '小提示：直接拍下店內菜單照上傳，AI 會自動辨識品項、價格並幫你分類。'
        }
      />
      <Compose
        labs={labs}
        defaultLabId={session.user.labId ?? null}
        defaultArea={defaultArea}
        pickupPoints={points}
        suggestedAreas={areas.map((a) => a.area)}
        primarySchool={primarySchool}
        initialKind={initialKind}
        initialStore={initialStore}
        onPosted={(postId) => {
          invalidateCache('/api/posts/feed')
          invalidateCache('/api/posts/areas')
          navigate(`/p/${postId}?created=1`)
        }}
      />
      <p className="px-1 text-xs text-stone-400">{t('compose.safetyNote')}</p>
    </div>
  )
}

/** 訂單: my orders in both roles (R2 unified orders state machine). */
export function OrdersPage() {
  const { t, i18n } = useTranslation('feed')
  const isEn = i18n.language === 'en'
  return (
    <div className="space-y-4 animate-fw-fade-up">
      <div>
        <h1 className="text-xl font-extrabold tracking-tight text-stone-900">{t('orders.title')}</h1>
        <p className="mt-0.5 text-xs text-stone-500">{t('orders.subtitle')}</p>
      </div>
      <ContextualTip
        id="orders_batch_receipt"
        tone="sky"
        text={
          isEn
            ? 'Tip: Hosts can batch-update progress in 1 tap, or snap a receipt to auto-fill actual meal prices.'
            : '小提示：當團主時可一鍵批次更新進度，買完也能拍收據讓 AI 自動對照回填實價餐費。'
        }
      />
      <OrdersView empty={t('empty.orders')} />
    </div>
  )
}
