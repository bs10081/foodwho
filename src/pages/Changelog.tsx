import { useCallback, useEffect, useState } from 'react'
import { Link, useSearchParams } from 'react-router'
import { useTranslation } from 'react-i18next'

import { api } from '../lib/api.ts'
import { useSession } from '../lib/auth-client.ts'
import {
  APP_STAGE,
  APP_VERSION_LABEL,
  getChangelogReleases,
  markChangelogSeen,
  type ChangelogSectionKind,
} from '../lib/changelog.ts'
import { formatRelative } from '../lib/time.ts'
import { tgHapticSelection } from '../lib/telegram.ts'
import { openFeedbackModal } from '../components/FeedbackModal.tsx'
import {
  BrandLogo,
  IconArrowLeft,
  IconCheckCircle,
  IconMessage,
  IconPlus,
  IconSparkles,
  IconZap,
} from '../components/Icons.tsx'

type WishlistItem = {
  id: string
  category: string
  title: string | null
  body: string
  status: string
  admin_reply: string | null
  replied_at: number | null
  created_at: number
  author_name: string
  votes: number
  voted_by_me: boolean
}

function sectionMeta(kind: ChangelogSectionKind, t: (k: string) => string) {
  switch (kind) {
    case 'new':
      return {
        label: t('changelog.sectionNew'),
        icon: IconSparkles,
        pillClass:
          'bg-orange-50 text-orange-700 ring-1 ring-orange-200/80 dark:bg-orange-500/15 dark:text-orange-300 dark:ring-orange-500/30',
        dotClass: 'bg-orange-500',
      }
    case 'improved':
      return {
        label: t('changelog.sectionImproved'),
        icon: IconZap,
        pillClass:
          'bg-sky-50 text-sky-700 ring-1 ring-sky-200/80 dark:bg-sky-500/15 dark:text-sky-300 dark:ring-sky-500/30',
        dotClass: 'bg-sky-500',
      }
    case 'fix':
      return {
        label: t('changelog.sectionFix'),
        icon: IconCheckCircle,
        pillClass:
          'bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200/80 dark:bg-emerald-500/15 dark:text-emerald-300 dark:ring-emerald-500/30',
        dotClass: 'bg-emerald-500',
      }
  }
}

export function ChangelogPage() {
  const { t, i18n } = useTranslation('common')
  const { data: session } = useSession()
  const [searchParams, setSearchParams] = useSearchParams()
  const isEn = i18n.language === 'en'
  const releases = getChangelogReleases(i18n.language)

  const activeTab: 'releases' | 'wishlist' =
    searchParams.get('tab') === 'wishlist' ? 'wishlist' : 'releases'

  const [wishlist, setWishlist] = useState<WishlistItem[]>([])
  const [wishlistLoading, setWishlistLoading] = useState(false)
  const [votingId, setVotingId] = useState<string | null>(null)
  const [now] = useState(() => Date.now())

  const loadWishlist = useCallback(async () => {
    setWishlistLoading(true)
    try {
      const r = await api<{ items: WishlistItem[] }>('/api/feedback/wishlist')
      setWishlist(r.items ?? [])
    } catch {
      /* ignore */
    } finally {
      setWishlistLoading(false)
    }
  }, [])

  useEffect(() => {
    markChangelogSeen()
  }, [])

  useEffect(() => {
    if (activeTab === 'wishlist') {
      void loadWishlist()
    }
  }, [activeTab, loadWishlist])

  async function toggleVote(id: string) {
    if (!session?.user) return
    tgHapticSelection()
    setVotingId(id)
    try {
      const r = await api<{ voted: boolean; votes: number }>(`/api/feedback/${id}/vote`, {
        method: 'POST',
      })
      setWishlist((prev) =>
        prev.map((it) =>
          it.id === id ? { ...it, voted_by_me: r.voted, votes: r.votes } : it,
        ),
      )
    } catch {
      /* ignore */
    } finally {
      setVotingId(null)
    }
  }

  function statusBadge(status: string) {
    if (status === 'done') {
      return {
        label: isEn ? 'Shipped' : '✅ 已上線',
        cls: 'bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200/80',
      }
    }
    if (status === 'planned') {
      return {
        label: isEn ? 'In progress' : '🚧 開發中',
        cls: 'bg-orange-50 text-orange-700 ring-1 ring-orange-200/80',
      }
    }
    if (status === 'reviewing') {
      return {
        label: isEn ? 'Reviewing' : '👀 評估中',
        cls: 'bg-sky-50 text-sky-700 ring-1 ring-sky-200/80',
      }
    }
    return {
      label: isEn ? 'Open' : '💡 許願中',
      cls: 'bg-stone-100 text-stone-600',
    }
  }

  return (
    <div className="mx-auto max-w-2xl space-y-5 animate-fw-fade-up">
      {/* Top back bar */}
      <div className="flex items-center justify-between gap-2">
        <Link
          to="/"
          className="inline-flex items-center gap-1.5 rounded-xl px-2.5 py-1.5 text-xs font-semibold text-stone-500 transition hover:bg-stone-100 hover:text-stone-900 dark:text-stone-400 dark:hover:bg-stone-800 dark:hover:text-stone-100"
        >
          <IconArrowLeft size={14} />
          {t('changelog.backHome')}
        </Link>
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={() =>
              openFeedbackModal({
                category: 'feature',
                visibility: activeTab === 'wishlist' ? 'public' : 'private',
                onSubmitted: () => {
                  if (activeTab === 'wishlist') void loadWishlist()
                },
              })
            }
            className="inline-flex cursor-pointer items-center gap-1 rounded-full bg-orange-600 px-3 py-1.5 text-xs font-bold text-white shadow-xs transition hover:bg-orange-700"
          >
            <IconPlus size={12} />
            {isEn ? 'Feedback / Wish' : '我要許願／回報'}
          </button>
        </div>
      </div>

      {/* Hero version card + Dual Tab Switcher */}
      <section className="rounded-3xl border border-stone-200/80 bg-white p-5 shadow-xs sm:p-6 dark:border-stone-800 dark:bg-stone-900">
        <div className="flex flex-wrap items-center gap-3">
          <BrandLogo size={44} className="shadow-xs" />
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-xl font-extrabold tracking-tight text-stone-900 dark:text-stone-50">
                {activeTab === 'wishlist'
                  ? isEn
                    ? 'Campus Wishlist'
                    : '校園許願池'
                  : t('changelog.title')}
              </h1>
              <span className="inline-flex items-center rounded-full bg-stone-100 px-2.5 py-0.5 text-xs font-bold text-stone-700 tabular-nums dark:bg-stone-800 dark:text-stone-200">
                {APP_VERSION_LABEL}
              </span>
              <span className="inline-flex items-center rounded-full bg-amber-100/90 px-2.5 py-0.5 text-[11px] font-extrabold tracking-wide text-amber-800 ring-1 ring-amber-300/70 dark:bg-amber-500/20 dark:text-amber-300 dark:ring-amber-500/35">
                {APP_STAGE}
              </span>
            </div>
            <p className="mt-1 text-xs leading-relaxed text-stone-500 dark:text-stone-400">
              {activeTab === 'wishlist'
                ? isEn
                  ? 'Upvote features you want next, or post your own idea — top voted ideas ship first!'
                  : '幫喜歡的功能點子按 +1 投票，或寫下你的新想法，票數高的會優先排進下個版本！'
                : t('changelog.subtitle')}
            </p>
          </div>
        </div>

        {/* Releases | Campus Wishlist segmented tabs */}
        <div className="mt-4 inline-flex rounded-2xl border border-stone-200/90 bg-stone-100/90 p-1">
          <button
            type="button"
            onClick={() => {
              tgHapticSelection()
              setSearchParams({})
            }}
            className={`inline-flex cursor-pointer items-center gap-1.5 rounded-xl px-4 py-1.5 text-xs font-bold transition ${
              activeTab === 'releases'
                ? 'bg-white text-stone-900 shadow-xs'
                : 'text-stone-500 hover:text-stone-800'
            }`}
          >
            <IconSparkles size={13} className={activeTab === 'releases' ? 'text-orange-500' : ''} />
            {isEn ? 'Updates' : '版本更新'}
          </button>
          <button
            type="button"
            onClick={() => {
              tgHapticSelection()
              setSearchParams({ tab: 'wishlist' })
            }}
            className={`inline-flex cursor-pointer items-center gap-1.5 rounded-xl px-4 py-1.5 text-xs font-bold transition ${
              activeTab === 'wishlist'
                ? 'bg-white text-stone-900 shadow-xs'
                : 'text-stone-500 hover:text-stone-800'
            }`}
          >
            <IconMessage size={13} className={activeTab === 'wishlist' ? 'text-sky-500' : ''} />
            {isEn ? 'Campus Wishlist' : '校園許願池'}
          </button>
        </div>

        {activeTab === 'releases' && (
          <div className="mt-4 rounded-2xl border border-amber-200/80 bg-amber-50/70 px-3.5 py-2.5 text-xs leading-relaxed text-amber-950 dark:border-amber-500/30 dark:bg-amber-950/30 dark:text-amber-200">
            {t('changelog.betaNotice')}
          </div>
        )}
      </section>

      {activeTab === 'wishlist' ? (
        <div className="space-y-3">
          {wishlistLoading && wishlist.length === 0 ? (
            <div className="rounded-2xl border border-stone-200/80 bg-white p-6 text-center text-xs text-stone-400">
              {isEn ? 'Loading...' : '載入中…'}
            </div>
          ) : wishlist.length === 0 ? (
            <div className="rounded-3xl border border-dashed border-stone-300 bg-white/90 px-6 py-10 text-center">
              <p className="text-sm font-bold text-stone-700">
                {isEn ? 'No public wishes yet!' : '許願池目前還是空的，當第一個許願的人吧！'}
              </p>
              <p className="mt-1 text-xs text-stone-500">
                {isEn
                  ? 'Share an idea and let classmates upvote it.'
                  : '寫下你最希望 Foodwho 新增的功能，大家一起投票決定下一個版本做什麼。'}
              </p>
              <button
                type="button"
                onClick={() =>
                  openFeedbackModal({
                    category: 'feature',
                    visibility: 'public',
                    onSubmitted: () => void loadWishlist(),
                  })
                }
                className="mt-4 inline-flex cursor-pointer items-center gap-1.5 rounded-full bg-orange-600 px-4 py-2 text-xs font-bold text-white shadow-xs hover:bg-orange-700"
              >
                <IconPlus size={13} />
                {isEn ? 'Post a wish' : '寫下第一個許願'}
              </button>
            </div>
          ) : (
            wishlist.map((item) => {
              const badge = statusBadge(item.status)
              return (
                <article
                  key={item.id}
                  className="flex items-start gap-3 rounded-2xl border border-stone-200/85 bg-white p-4 shadow-2xs dark:border-stone-800 dark:bg-stone-900"
                >
                  <button
                    type="button"
                    disabled={!session?.user || votingId === item.id}
                    onClick={() => void toggleVote(item.id)}
                    title={session?.user ? (isEn ? 'Upvote' : '投一票 +1') : (isEn ? 'Sign in to vote' : '登入即可投票')}
                    className={`flex w-12 shrink-0 cursor-pointer flex-col items-center justify-center rounded-2xl border py-2 text-xs font-extrabold transition active:scale-95 disabled:cursor-default ${
                      item.voted_by_me
                        ? 'border-orange-300 bg-orange-50 text-orange-700'
                        : 'border-stone-200 bg-stone-50/70 text-stone-600 hover:border-orange-300 hover:bg-orange-50/60'
                    }`}
                  >
                    <span className="text-[10px] leading-none">▲</span>
                    <span className="mt-0.5 tabular-nums">{item.votes}</span>
                  </button>

                  <div className="min-w-0 flex-1 space-y-1.5">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className={`rounded-full px-2 py-0.5 text-[10.5px] font-bold ${badge.cls}`}>
                        {badge.label}
                      </span>
                      <span className="text-[11px] font-semibold text-stone-500">
                        {item.author_name}
                      </span>
                      <span className="text-[11px] text-stone-400">
                        · {formatRelative(item.created_at, now, i18n.language)}
                      </span>
                    </div>
                    {item.title && (
                      <h3 className="text-sm font-extrabold text-stone-900 dark:text-stone-100">
                        {item.title}
                      </h3>
                    )}
                    <p className="whitespace-pre-wrap text-xs leading-relaxed text-stone-600 dark:text-stone-300">
                      {item.body}
                    </p>
                    {item.admin_reply && (
                      <div className="mt-2 rounded-xl border border-orange-200/70 bg-orange-50/60 px-3 py-2 text-xs text-orange-950">
                        <span className="font-extrabold text-orange-700">
                          {isEn ? 'Developer reply: ' : '開發者回覆：'}
                        </span>
                        <span>{item.admin_reply}</span>
                      </div>
                    )}
                  </div>
                </article>
              )
            })
          )}
        </div>
      ) : (
        /* Release timeline */
        <div className="space-y-4">
          {releases.map((rel, idx) => {
            const isLatest = idx === 0
            return (
              <article
                key={rel.version}
                className={`rounded-3xl border bg-white p-5 shadow-xs sm:p-6 dark:bg-stone-900 ${
                  isLatest
                    ? 'border-orange-200/90 ring-1 ring-orange-200/50 dark:border-orange-500/40 dark:ring-orange-500/20'
                    : 'border-stone-200/80 dark:border-stone-800'
                }`}
              >
                <header className="flex flex-wrap items-center gap-2">
                  <span className="inline-flex items-center rounded-full bg-stone-900 px-2.5 py-0.5 text-xs font-extrabold text-white tabular-nums dark:bg-stone-100 dark:text-stone-900">
                    {rel.version}
                  </span>
                  <span className="inline-flex items-center rounded-full bg-amber-100/90 px-2 py-0.5 text-[10.5px] font-bold text-amber-800 dark:bg-amber-500/20 dark:text-amber-300">
                    {rel.stage}
                  </span>
                  {isLatest && (
                    <span className="inline-flex items-center rounded-full bg-orange-100 px-2 py-0.5 text-[10.5px] font-bold text-orange-700 dark:bg-orange-500/20 dark:text-orange-300">
                      {t('changelog.latestBadge')}
                    </span>
                  )}
                  <time className="ml-auto text-xs font-medium text-stone-400 tabular-nums dark:text-stone-500">
                    {rel.date}
                  </time>
                </header>

                <h2 className="mt-3 text-base font-extrabold tracking-tight text-stone-900 sm:text-lg dark:text-stone-50">
                  {rel.title}
                </h2>
                <p className="mt-1 text-xs leading-relaxed text-stone-500 dark:text-stone-400">
                  {rel.summary}
                </p>

                <div className="mt-4 space-y-4">
                  {rel.sections.map((sec) => {
                    const meta = sectionMeta(sec.kind, t)
                    const IconComp = meta.icon
                    return (
                      <div key={sec.kind} className="space-y-2.5">
                        <span
                          className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-bold ${meta.pillClass}`}
                        >
                          <IconComp size={12} />
                          {meta.label}
                        </span>
                        <ul className="space-y-2.5">
                          {sec.items.map((item) => (
                            <li
                              key={item.title}
                              className="flex items-start gap-2.5 rounded-2xl bg-stone-50/85 px-3.5 py-3 dark:bg-stone-800/60"
                            >
                              <span
                                className={`mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full ${meta.dotClass}`}
                              />
                              <div className="min-w-0 flex-1">
                                <p className="text-sm font-bold text-stone-900 dark:text-stone-100">
                                  {item.title}
                                </p>
                                <p className="mt-0.5 text-xs leading-relaxed text-stone-600 dark:text-stone-300">
                                  {item.detail}
                                </p>
                              </div>
                            </li>
                          ))}
                        </ul>
                      </div>
                    )
                  })}
                </div>
              </article>
            )
          })}

          {/* Contextual feedback card at bottom of changelog */}
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-orange-200/80 bg-orange-50/60 px-4 py-3.5 text-xs">
            <span className="font-semibold text-stone-700">
              {isEn
                ? 'Have a feature idea or noticed something off in this version?'
                : '這個版本用起來還順手嗎？有想許願的新功能或問題歡迎告訴我們！'}
            </span>
            <button
              type="button"
              onClick={() => openFeedbackModal({ category: 'feature', visibility: 'public' })}
              className="shrink-0 cursor-pointer rounded-full bg-orange-600 px-3.5 py-1.5 font-bold text-white hover:bg-orange-700"
            >
              {isEn ? 'Share feedback' : '前往許願／回報'}
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
