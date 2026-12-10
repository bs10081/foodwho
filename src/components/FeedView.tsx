import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Link } from 'react-router'

import { PostCard } from './PostCard.tsx'
import { openFeedbackModal } from './FeedbackModal.tsx'
import type { FeedPost, PostKind } from '../lib/feed-types.ts'
import type { FeedStats } from '../lib/use-feed.ts'
import { avatarInitial, avatarTone, formatRelative } from '../lib/time.ts'
import { tgHapticSelection } from '../lib/telegram.ts'
import {
  IconCheck,
  IconChevronDown,
  IconFlame,
  IconHand,
  IconMapPin,
  IconPlus,
  IconRefresh,
  IconShoppingBag,
  IconSparkles,
  IconStore,
} from './Icons.tsx'

/**
 * Compact, subtraction-first FilterBar:
 * - Single horizontal-scrollable strip for Kind + Area chips (44px-friendly touch targets)
 * - Compact select dropdown for Community/Lab only when present
 */
export function FilterBar({
  areas,
  labs,
  area,
  lab,
  kindFilter,
  onArea,
  onLab,
  onKindFilter,
}: {
  areas: { area: string; posts: number }[]
  labs: { id: string; name: string }[]
  area: string | null
  lab: string | null
  kindFilter?: PostKind | null
  onArea: (v: string | null) => void
  onLab: (v: string | null) => void
  onKindFilter?: (v: PostKind | null) => void
}) {
  const { t } = useTranslation('feed')
  const chip = (active: boolean) =>
    active
      ? 'inline-flex min-h-9 shrink-0 cursor-pointer items-center gap-1.5 rounded-full bg-stone-900 px-3.5 py-1.5 text-xs font-bold text-white shadow-xs transition active:scale-95 dark:bg-stone-100 dark:text-stone-900'
      : 'inline-flex min-h-9 shrink-0 cursor-pointer items-center gap-1.5 rounded-full border border-stone-200/90 bg-white px-3.5 py-1.5 text-xs font-semibold text-stone-600 transition hover:border-stone-300 hover:bg-stone-50 hover:text-stone-900 active:scale-95 dark:border-stone-700 dark:bg-stone-800/80 dark:text-stone-300 dark:hover:bg-stone-800'

  const hasKinds = Boolean(onKindFilter)
  const hasAreas = areas.length > 0

  if (!hasKinds && !hasAreas && labs.length === 0) return null

  return (
    <div className="flex flex-wrap items-center gap-2">
      {(hasKinds || hasAreas) && (
        <div className="no-scrollbar flex min-w-0 flex-1 items-center gap-2 overflow-x-auto pb-0.5">
          {onKindFilter && (
            <>
              <button
                type="button"
                className={chip(kindFilter === null)}
                onClick={() => {
                  tgHapticSelection()
                  onKindFilter(null)
                }}
              >
                <IconSparkles size={12} />
                {t('filter.allKinds')}
              </button>
              <button
                type="button"
                className={
                  kindFilter === 'offer'
                    ? 'inline-flex min-h-9 shrink-0 cursor-pointer items-center gap-1.5 rounded-full bg-orange-600 px-3.5 py-1.5 text-xs font-bold text-white shadow-xs transition active:scale-95'
                    : 'inline-flex min-h-9 shrink-0 cursor-pointer items-center gap-1.5 rounded-full border border-orange-200/80 bg-orange-50/60 px-3.5 py-1.5 text-xs font-semibold text-orange-800 transition hover:bg-orange-100/70 active:scale-95 dark:border-orange-500/30 dark:bg-orange-500/10 dark:text-orange-300'
                }
                onClick={() => {
                  tgHapticSelection()
                  onKindFilter(kindFilter === 'offer' ? null : 'offer')
                }}
              >
                <IconShoppingBag size={12} />
                {t('kind.offer')}
              </button>
              <button
                type="button"
                className={
                  kindFilter === 'request'
                    ? 'inline-flex min-h-9 shrink-0 cursor-pointer items-center gap-1.5 rounded-full bg-sky-600 px-3.5 py-1.5 text-xs font-bold text-white shadow-xs transition active:scale-95'
                    : 'inline-flex min-h-9 shrink-0 cursor-pointer items-center gap-1.5 rounded-full border border-sky-200/80 bg-sky-50/60 px-3.5 py-1.5 text-xs font-semibold text-sky-800 transition hover:bg-sky-100/70 active:scale-95 dark:border-sky-500/30 dark:bg-sky-500/10 dark:text-sky-300'
                }
                onClick={() => {
                  tgHapticSelection()
                  onKindFilter(kindFilter === 'request' ? null : 'request')
                }}
              >
                <IconHand size={12} />
                {t('kind.request')}
              </button>
            </>
          )}

          {hasKinds && hasAreas && (
            <span
              aria-hidden="true"
              className="mx-0.5 h-5 w-px shrink-0 bg-stone-200 dark:bg-stone-700"
            />
          )}

          {hasAreas && (
            <>
              {!hasKinds && (
                <button
                  type="button"
                  className={chip(area === null)}
                  onClick={() => {
                    tgHapticSelection()
                    onArea(null)
                  }}
                >
                  {t('filter.allAreas')}
                </button>
              )}
              {areas.map((a) => (
                <button
                  key={a.area}
                  type="button"
                  className={chip(area === a.area)}
                  onClick={() => {
                    tgHapticSelection()
                    onArea(area === a.area ? null : a.area)
                  }}
                >
                  <IconMapPin
                    size={12}
                    className={area === a.area ? 'text-orange-400' : 'text-stone-400'}
                  />
                  {a.area}
                  {a.posts > 0 && <span className="opacity-60 tabular-nums">{a.posts}</span>}
                </button>
              ))}
            </>
          )}
        </div>
      )}

      {labs.length > 0 && (
        <select
          aria-label={t('filter.community')}
          value={lab ?? ''}
          onChange={(e) => {
            tgHapticSelection()
            onLab(e.target.value || null)
          }}
          className="min-h-9 shrink-0 cursor-pointer rounded-full border border-stone-200/90 bg-white px-3 py-1.5 text-xs font-semibold text-stone-700 transition hover:border-stone-300 dark:border-stone-700 dark:bg-stone-800 dark:text-stone-200"
        >
          <option value="">{t('filter.allCommunities')}</option>
          {labs.map((l) => (
            <option key={l.id} value={l.id}>
              {l.name}
            </option>
          ))}
        </select>
      )}
    </div>
  )
}

export function FeedList({
  posts,
  state,
  currentUserId,
  signedIn,
  uiLang,
  onChanged,
  empty,
  emptyCta,
  splitMatched = false,
  stats = null,
}: {
  posts: FeedPost[]
  state: 'loading' | 'ready' | 'error'
  currentUserId: string
  signedIn: boolean
  uiLang: string
  onChanged: () => void
  empty: string
  emptyCta?: { to: string; label: string }
  /** Split active open posts (full cards) from recent matched posts (compact Mini-Rows). */
  splitMatched?: boolean
  stats?: FeedStats | null
}) {
  const { t } = useTranslation('feed')
  const [ledgerExpanded, setLedgerExpanded] = useState(false)

  if (state === 'loading') {
    return (
      <div className="grid grid-cols-1 gap-3.5 lg:grid-cols-2" aria-busy="true">
        {[0, 1, 2, 3].map((i) => (
          <div
            key={i}
            className="rounded-2xl border border-stone-200/70 bg-white p-4 shadow-2xs dark:border-stone-800 dark:bg-stone-900"
          >
            <div className="flex items-center gap-2.5">
              <div className="h-8 w-8 rounded-full fw-skeleton" />
              <div className="h-4 w-24 rounded-full fw-skeleton" />
              <div className="ml-auto h-5 w-16 rounded-full fw-skeleton" />
            </div>
            <div className="mt-3 h-4 w-4/5 rounded-lg fw-skeleton" />
            <div className="mt-2 h-4 w-3/5 rounded-lg fw-skeleton" />
            <div className="mt-4 flex gap-2 border-t border-stone-100 pt-3 dark:border-stone-800">
              <div className="h-9 w-24 rounded-xl fw-skeleton" />
              <div className="ml-auto h-9 w-16 rounded-xl fw-skeleton" />
            </div>
          </div>
        ))}
      </div>
    )
  }

  if (state === 'error') {
    return (
      <div className="rounded-2xl border border-red-200 bg-red-50/80 p-5 text-center text-sm text-red-800 dark:border-red-500/30 dark:bg-red-500/10 dark:text-red-300">
        <p className="font-semibold">{t('loadError')}</p>
        <div className="mt-3 flex flex-wrap items-center justify-center gap-2">
          <button
            type="button"
            onClick={onChanged}
            className="inline-flex min-h-10 cursor-pointer items-center gap-1.5 rounded-xl border border-red-300 bg-white px-4 py-2 text-xs font-bold text-red-700 hover:bg-red-50"
          >
            <IconRefresh size={13} />
            {t('retry')}
          </button>
          <button
            type="button"
            onClick={() => openFeedbackModal({ category: 'bug' })}
            className="inline-flex min-h-10 cursor-pointer items-center gap-1.5 rounded-xl border border-stone-200 bg-white px-3.5 py-2 text-xs font-semibold text-stone-600 hover:bg-stone-50"
          >
            {uiLang === 'en' ? 'Report issue' : '回報異常'}
          </button>
        </div>
      </div>
    )
  }

  if (splitMatched) {
    const activePosts = posts.filter((p) => p.status === 'open')
    const matchedPosts = posts
      .filter((p) => p.status === 'claimed' || p.status === 'closed')
      .slice(0, 15)
    const defaultVisible = activePosts.length === 0 ? 5 : 3
    const visibleMatched = ledgerExpanded
      ? matchedPosts
      : matchedPosts.slice(0, defaultVisible)
    const remainingMatched = Math.max(0, matchedPosts.length - defaultVisible)

    return (
      <div className="space-y-5">
        {activePosts.length > 0 ? (
          <div className="grid grid-cols-1 gap-3.5 lg:grid-cols-2">
            {activePosts.map((p) => (
              <PostCard
                key={p.id}
                post={p}
                currentUserId={currentUserId}
                signedIn={signedIn}
                lang={uiLang}
                onChanged={onChanged}
              />
            ))}
          </div>
        ) : (
          <div className="rounded-3xl border border-orange-200/70 bg-gradient-to-br from-orange-50/75 via-amber-50/35 to-white px-5 py-7 text-center shadow-2xs dark:border-orange-500/25 dark:from-orange-500/12 dark:via-stone-900 dark:to-stone-900">
            <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-2xl bg-orange-100/90 text-orange-600 dark:bg-orange-500/20 dark:text-orange-300">
              <IconStore size={20} />
            </div>
            <p className="mt-3 text-sm font-extrabold text-stone-900 dark:text-stone-100">
              {t('offPeak.title')}
            </p>
            <p className="mt-1 text-xs text-stone-500 dark:text-stone-400">
              {matchedPosts.length > 0 ? t('offPeak.subtitleWithHistory') : empty}
            </p>
            {signedIn ? (
              <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
                <Link
                  to="/publish?kind=offer"
                  onClick={() => tgHapticSelection()}
                  className="inline-flex cursor-pointer items-center gap-1.5 rounded-full bg-gradient-to-r from-orange-600 to-orange-500 px-4 py-2 text-xs font-bold text-white shadow-xs shadow-orange-600/20 transition hover:from-orange-700 hover:to-orange-600"
                >
                  <IconShoppingBag size={13} />
                  {t('offPeak.ctaOffer')}
                </Link>
                <Link
                  to="/publish?kind=request"
                  onClick={() => tgHapticSelection()}
                  className="inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-sky-200 bg-sky-50/80 px-4 py-2 text-xs font-bold text-sky-800 transition hover:bg-sky-100 dark:border-sky-500/40 dark:bg-sky-500/15 dark:text-sky-200"
                >
                  <IconHand size={13} />
                  {t('offPeak.ctaRequest')}
                </Link>
              </div>
            ) : (
              <Link
                to="/login"
                className="mt-4 inline-block cursor-pointer rounded-full border border-orange-600 bg-white px-5 py-2 text-xs font-bold text-orange-700 transition hover:bg-orange-50 dark:bg-stone-900 dark:text-orange-300"
              >
                {t('signInCta')}
              </Link>
            )}
          </div>
        )}

        {matchedPosts.length > 0 && (
          <section
            id="recent-matched"
            className="scroll-mt-20 overflow-hidden rounded-2xl border border-stone-200/85 bg-white/90 shadow-2xs dark:border-stone-800 dark:bg-stone-900/80"
          >
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-stone-100 bg-stone-50/75 px-4 py-2.5 dark:border-stone-800 dark:bg-stone-800/40">
              <div className="flex items-center gap-1.5">
                <IconFlame size={14} className="text-orange-500" />
                <h2 className="text-xs font-extrabold tracking-tight text-stone-800 dark:text-stone-100">
                  {t('ledger.title')}
                </h2>
                <span className="rounded-full bg-stone-200/80 px-1.5 py-0.5 text-[10px] font-bold text-stone-600 tabular-nums dark:bg-stone-700 dark:text-stone-300">
                  {matchedPosts.length}
                </span>
              </div>
              {stats && (stats.weekMatched > 0 || stats.totalMatched > 0) && (
                <span className="text-[11px] font-semibold text-stone-500 tabular-nums dark:text-stone-400">
                  {stats.weekMatched > 0
                    ? t('ledger.statsWeekTotal', {
                        week: stats.weekMatched,
                        total: stats.totalMatched,
                      })
                    : t('ledger.statsTotal', { total: stats.totalMatched })}
                </span>
              )}
            </div>

            <ul className="divide-y divide-stone-100 dark:divide-stone-800/80">
              {visibleMatched.map((p) => (
                <MatchedMiniRow key={p.id} post={p} signedIn={signedIn} uiLang={uiLang} />
              ))}
            </ul>

            {remainingMatched > 0 && (
              <button
                type="button"
                onClick={() => {
                  tgHapticSelection()
                  setLedgerExpanded((v) => !v)
                }}
                className="flex w-full cursor-pointer items-center justify-center gap-1.5 border-t border-stone-100 bg-stone-50/50 py-2.5 text-xs font-bold text-stone-600 transition hover:bg-stone-100/80 hover:text-stone-900 dark:border-stone-800 dark:bg-stone-800/30 dark:text-stone-300 dark:hover:bg-stone-800"
              >
                <span>
                  {ledgerExpanded
                    ? t('ledger.collapse')
                    : t('ledger.expandMore', { count: remainingMatched })}
                </span>
                <IconChevronDown
                  size={14}
                  className={`transition-transform duration-200 ${ledgerExpanded ? 'rotate-180' : ''}`}
                />
              </button>
            )}
          </section>
        )}
      </div>
    )
  }

  if (posts.length === 0) {
    return (
      <div className="rounded-3xl border border-dashed border-stone-300/90 bg-white/80 px-6 py-12 text-center">
        <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-orange-50 text-orange-600">
          <IconStore size={22} />
        </div>
        <p className="mt-3 text-sm font-medium text-stone-600">{empty}</p>
        {signedIn && emptyCta && (
          <Link
            to={emptyCta.to}
            className="mt-4 inline-flex cursor-pointer items-center gap-1.5 rounded-2xl bg-gradient-to-r from-orange-600 to-orange-500 px-5 py-2.5 text-sm font-bold text-white shadow-sm shadow-orange-600/20 transition hover:from-orange-700 hover:to-orange-600"
          >
            <IconPlus size={16} />
            {emptyCta.label}
          </Link>
        )}
        {!signedIn && (
          <Link
            to="/login"
            className="mt-4 inline-block cursor-pointer rounded-2xl border border-orange-600 bg-white px-5 py-2.5 text-sm font-bold text-orange-700 transition hover:bg-orange-50"
          >
            {t('signInCta')}
          </Link>
        )}
      </div>
    )
  }

  return (
    <div className="grid grid-cols-1 gap-3.5 lg:grid-cols-2">
      {posts.map((p) => (
        <PostCard
          key={p.id}
          post={p}
          currentUserId={currentUserId}
          signedIn={signedIn}
          lang={uiLang}
          onChanged={onChanged}
        />
      ))}
    </div>
  )
}

function MatchedMiniRow({
  post,
  signedIn,
  uiLang,
}: {
  post: FeedPost
  signedIn: boolean
  uiLang: string
}) {
  const { t } = useTranslation('feed')
  const nowMs = Date.now()
  const isOffer = post.kind === 'offer'
  const subject = post.store_name
    ? post.store_name
    : (post.body_translated || post.body).replace(/\s+/g, ' ').slice(0, 26)
  const detailMeta = isOffer
    ? post.join_count > 0
      ? t('ledger.joinCount', { count: post.join_count })
      : null
    : post.fee_offered != null && post.fee_offered > 0
      ? t('ledger.feeShort', { fee: post.fee_offered })
      : post.pickup_point_name || post.area || null
  const statusLabel =
    post.status === 'claimed' ? t('status.claimed') : t('status.closed')

  return (
    <li className="group flex items-center gap-2.5 px-3.5 py-2.5 transition hover:bg-stone-50/90 dark:hover:bg-stone-800/50">
      <Link
        to={`/p/${post.id}`}
        className="flex min-w-0 flex-1 items-center gap-2.5"
      >
        <span
          className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[11px] font-bold ${avatarTone(post.author_name)}`}
        >
          {avatarInitial(post.author_name)}
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5 truncate text-xs">
            <span className="shrink-0 font-bold text-stone-800 dark:text-stone-100">
              {post.author_name}
            </span>
            <span
              className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] font-bold ${
                isOffer
                  ? 'bg-orange-100/80 text-orange-800 dark:bg-orange-500/20 dark:text-orange-300'
                  : 'bg-sky-100/80 text-sky-800 dark:bg-sky-500/20 dark:text-sky-300'
              }`}
            >
              {isOffer ? t('ledger.kindOffer') : t('ledger.kindRequest')}
            </span>
            <span className="truncate font-semibold text-stone-700 dark:text-stone-200">
              {subject}
            </span>
            {detailMeta && (
              <span className="hidden shrink-0 text-[11px] text-stone-500 sm:inline dark:text-stone-400">
                · {detailMeta}
              </span>
            )}
          </div>
          <div className="mt-0.5 flex items-center gap-1.5 text-[11px] text-stone-400 sm:hidden">
            {detailMeta && <span className="truncate">{detailMeta}</span>}
            {detailMeta && <span>·</span>}
            <span className="inline-flex shrink-0 items-center gap-0.5 font-semibold text-emerald-700 dark:text-emerald-400">
              <IconCheck size={11} />
              {statusLabel}
            </span>
            <span>·</span>
            <span className="shrink-0">{formatRelative(post.created_at, nowMs, uiLang)}</span>
          </div>
        </div>
      </Link>

      <div className="flex shrink-0 items-center gap-2">
        <span className="hidden items-center gap-1 text-[11px] text-stone-400 sm:inline-flex">
          <span className="inline-flex items-center gap-0.5 font-semibold text-emerald-700 dark:text-emerald-400">
            <IconCheck size={11} />
            {statusLabel}
          </span>
          <span>·</span>
          <span>{formatRelative(post.created_at, nowMs, uiLang)}</span>
        </span>
        {signedIn && post.store_name && (
          <Link
            to={`/publish?store=${encodeURIComponent(post.store_name)}`}
            onClick={() => tgHapticSelection()}
            title={t('ledger.orderThisStoreTitle', { store: post.store_name })}
            className="shrink-0 rounded-full border border-orange-200/90 bg-orange-50/70 px-2.5 py-1 text-[11px] font-bold text-orange-700 transition hover:border-orange-300 hover:bg-orange-100 dark:border-orange-500/35 dark:bg-orange-500/15 dark:text-orange-300 dark:hover:bg-orange-500/25"
          >
            {t('ledger.orderThisStore')}
          </Link>
        )}
      </div>
    </li>
  )
}
