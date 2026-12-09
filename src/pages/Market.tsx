import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Link, useNavigate, useSearchParams } from 'react-router'

import { FeedList, FilterBar } from '../components/FeedView.tsx'
import { Compose } from '../components/Compose.tsx'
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
  IconFlame,
  IconGlobe,
  IconHand,
  IconRefresh,
  IconSchool,
  IconSparkles,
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
  const labs = useColleges()
  const schools = useSchools()
  const me = useMe()
  const [area, setArea] = useState<string | null>(null)
  const [lab, setLab] = useState<string | null>(null)
  const [kindFilter, setKindFilter] = useState<PostKind | null>(null)
  const [tab, setTab] = useState<'all' | 'school' | 'open'>('all')
  const [refreshing, setRefreshing] = useState(false)

  const featuredSchool = me.data?.schools?.[0] ?? schools[0] ?? null
  const schoolFilter =
    tab === 'school' && featuredSchool ? featuredSchool.id : tab === 'open' ? 'open' : null
  const areas = useAreaList(schoolFilter)
  const feed = useFeed(45_000, { area, lab: tab === 'open' ? null : lab, school: schoolFilter }, uiLang)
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
    <div className="space-y-4 animate-fw-fade-up">
      {/* Quick AI Compose Prompt Card */}
      <Link
        to="/publish"
        className="group flex items-center gap-3 rounded-2xl border border-orange-200/80 bg-gradient-to-r from-orange-50/90 via-amber-50/40 to-white px-4 py-3.5 shadow-2xs transition hover:border-orange-300 hover:shadow-sm active:scale-[0.99] dark:border-orange-500/30 dark:from-orange-500/15 dark:via-amber-500/5 dark:to-stone-900"
      >
        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-orange-600 to-orange-500 text-white shadow-sm shadow-orange-600/20 transition group-hover:scale-105">
          <IconSparkles size={18} />
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-sm font-bold text-stone-900">{t('homeBanner.title')}</p>
          <p className="truncate text-xs text-stone-500">{t('homeBanner.subtitle')}</p>
        </div>
        <span className="shrink-0 whitespace-nowrap rounded-full bg-orange-600 px-3 py-1.5 text-xs font-bold text-white shadow-xs transition group-hover:bg-orange-700">
          {t('homeBanner.cta')}
        </span>
      </Link>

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
                setLab(null)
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
        labs={tab === 'open' ? [] : labs}
        area={area}
        lab={tab === 'open' ? null : lab}
        kindFilter={kindFilter}
        onArea={setArea}
        onLab={setLab}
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
        labs={[]}
        area={area}
        lab={null}
        onArea={setArea}
        onLab={() => {}}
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
  const { t } = useTranslation('feed')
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
  const { t } = useTranslation('feed')
  return (
    <div className="space-y-4 animate-fw-fade-up">
      <div>
        <h1 className="text-xl font-extrabold tracking-tight text-stone-900">{t('orders.title')}</h1>
        <p className="mt-0.5 text-xs text-stone-500">{t('orders.subtitle')}</p>
      </div>
      <OrdersView empty={t('empty.orders')} />
    </div>
  )
}
