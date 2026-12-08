import { useTranslation } from 'react-i18next'
import { Link } from 'react-router'

import { PostCard } from './PostCard.tsx'
import type { FeedPost, PostKind } from '../lib/feed-types.ts'
import { tgHapticSelection } from '../lib/telegram.ts'
import {
  IconHand,
  IconMapPin,
  IconPlus,
  IconRefresh,
  IconSchool,
  IconShoppingBag,
  IconSparkles,
  IconStore,
} from './Icons.tsx'

/**
 * Modern FilterBar: horizontal-scrollable chip rails on mobile + quick post kind filter.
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
      ? 'inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-full bg-stone-900 px-3.5 py-1.5 text-xs font-bold text-white shadow-xs transition active:scale-95 dark:bg-stone-100 dark:text-stone-900'
      : 'inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-full border border-stone-200/90 bg-white px-3.5 py-1.5 text-xs font-semibold text-stone-600 transition hover:border-stone-300 hover:bg-stone-50 hover:text-stone-900 active:scale-95'

  return (
    <div className="space-y-2.5">
      {onKindFilter && (
        <div className="no-scrollbar flex items-center gap-1.5 overflow-x-auto pb-0.5">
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
                ? 'inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-full bg-orange-600 px-3.5 py-1.5 text-xs font-bold text-white shadow-xs transition active:scale-95'
                : 'inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-full border border-orange-200/80 bg-orange-50/50 px-3.5 py-1.5 text-xs font-semibold text-orange-800 transition hover:bg-orange-100/70 active:scale-95'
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
                ? 'inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-full bg-sky-600 px-3.5 py-1.5 text-xs font-bold text-white shadow-xs transition active:scale-95'
                : 'inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-full border border-sky-200/80 bg-sky-50/50 px-3.5 py-1.5 text-xs font-semibold text-sky-800 transition hover:bg-sky-100/70 active:scale-95'
            }
            onClick={() => {
              tgHapticSelection()
              onKindFilter(kindFilter === 'request' ? null : 'request')
            }}
          >
            <IconHand size={12} />
            {t('kind.request')}
          </button>
        </div>
      )}

      {areas.length > 0 && (
        <div className="no-scrollbar flex items-center gap-1.5 overflow-x-auto pb-0.5">
          <span className="shrink-0 text-[11px] font-bold text-stone-400">{t('filter.area')}</span>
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
              <IconMapPin size={11} className={area === a.area ? 'text-orange-400' : 'text-stone-400'} />
              {a.area}
              {a.posts > 0 && <span className="opacity-60 tabular-nums">{a.posts}</span>}
            </button>
          ))}
        </div>
      )}

      {labs.length > 0 && (
        <div className="no-scrollbar flex items-center gap-1.5 overflow-x-auto pb-0.5">
          <span className="shrink-0 text-[11px] font-bold text-stone-400">
            {t('filter.community')}
          </span>
          <button
            type="button"
            className={chip(lab === null)}
            onClick={() => {
              tgHapticSelection()
              onLab(null)
            }}
          >
            {t('filter.allCommunities')}
          </button>
          {labs.map((l) => (
            <button
              key={l.id}
              type="button"
              className={chip(lab === l.id)}
              onClick={() => {
                tgHapticSelection()
                onLab(lab === l.id ? null : l.id)
              }}
            >
              <IconSchool size={11} className={lab === l.id ? 'text-orange-400' : 'text-stone-400'} />
              {l.name}
            </button>
          ))}
        </div>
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
}: {
  posts: FeedPost[]
  state: 'loading' | 'ready' | 'error'
  currentUserId: string
  signedIn: boolean
  uiLang: string
  onChanged: () => void
  empty: string
  emptyCta?: { to: string; label: string }
}) {
  const { t } = useTranslation('feed')

  if (state === 'loading') {
    return (
      <div className="space-y-3" aria-busy="true">
        {[0, 1, 2].map((i) => (
          <div
            key={i}
            className="rounded-2xl border border-stone-200/70 bg-white p-4 shadow-2xs"
          >
            <div className="flex items-center gap-2.5">
              <div className="h-7 w-7 rounded-full fw-skeleton" />
              <div className="h-4 w-24 rounded-full fw-skeleton" />
              <div className="ml-auto h-5 w-16 rounded-full fw-skeleton" />
            </div>
            <div className="mt-3 h-4 w-4/5 rounded-lg fw-skeleton" />
            <div className="mt-2 h-4 w-3/5 rounded-lg fw-skeleton" />
            <div className="mt-4 flex gap-2 border-t border-stone-100 pt-3">
              <div className="h-8 w-24 rounded-xl fw-skeleton" />
              <div className="ml-auto h-8 w-16 rounded-xl fw-skeleton" />
            </div>
          </div>
        ))}
      </div>
    )
  }

  if (state === 'error') {
    return (
      <div className="rounded-2xl border border-red-200 bg-red-50/80 p-5 text-center text-sm text-red-800">
        <p className="font-semibold">{t('loadError')}</p>
        <button
          type="button"
          onClick={onChanged}
          className="mt-3 inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-red-300 bg-white px-4 py-2 text-xs font-bold text-red-700 hover:bg-red-50"
        >
          <IconRefresh size={13} />
          {t('retry')}
        </button>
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
    <div className="space-y-3">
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
