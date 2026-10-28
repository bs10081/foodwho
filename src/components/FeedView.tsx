import { useTranslation } from 'react-i18next'
import { Link } from 'react-router'

import { PostCard } from './PostCard.tsx'
import type { FeedPost } from '../lib/feed-types.ts'

/**
 * Shared R1 feed surface: area / community filter chips, the three load
 * states (載入／空／錯誤), and the post cards. Anonymous users browse
 * read-only and get a sign-in CTA instead of action buttons.
 */
export function FilterBar({
  areas,
  labs,
  area,
  lab,
  onArea,
  onLab,
}: {
  areas: { area: string; posts: number }[]
  labs: { id: string; name: string }[]
  area: string | null
  lab: string | null
  onArea: (v: string | null) => void
  onLab: (v: string | null) => void
}) {
  const { t } = useTranslation('feed')
  const chip = (active: boolean) =>
    active
      ? 'cursor-pointer rounded-full bg-stone-800 px-3 py-1 text-xs font-semibold text-white'
      : 'cursor-pointer rounded-full border border-stone-300 bg-white px-3 py-1 text-xs text-stone-600 hover:bg-stone-100'
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs font-semibold text-stone-500">{t('filter.area')}</span>
        <button className={chip(area === null)} onClick={() => onArea(null)}>
          {t('filter.allAreas')}
        </button>
        {areas.map((a) => (
          <button
            key={a.area}
            className={chip(area === a.area)}
            onClick={() => onArea(area === a.area ? null : a.area)}
          >
            📍 {a.area}
            <span className="ml-1 opacity-60">{a.posts}</span>
          </button>
        ))}
      </div>
      {labs.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs font-semibold text-stone-500">{t('filter.community')}</span>
          <button className={chip(lab === null)} onClick={() => onLab(null)}>
            {t('filter.allCommunities')}
          </button>
          {labs.map((l) => (
            <button
              key={l.id}
              className={chip(lab === l.id)}
              onClick={() => onLab(lab === l.id ? null : l.id)}
            >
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
        {[0, 1].map((i) => (
          <div key={i} className="h-28 animate-pulse rounded-lg border border-stone-200 bg-stone-100" />
        ))}
      </div>
    )
  }
  if (state === 'error') {
    return (
      <div className="rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-800">
        <p>{t('loadError')}</p>
        <button
          onClick={onChanged}
          className="mt-2 cursor-pointer rounded-md border border-red-300 bg-white px-3 py-1 text-xs hover:bg-red-100"
        >
          {t('retry')}
        </button>
      </div>
    )
  }
  if (posts.length === 0) {
    return (
      <div className="rounded-lg border border-dashed border-stone-300 bg-white p-8 text-center">
        <p className="text-sm text-stone-500">{empty}</p>
        {signedIn && emptyCta && (
          <Link
            to={emptyCta.to}
            className="mt-3 inline-block cursor-pointer rounded-md bg-orange-600 px-4 py-2 text-sm font-semibold text-white hover:bg-orange-700"
          >
            {emptyCta.label}
          </Link>
        )}
        {!signedIn && (
          <Link
            to="/login"
            className="mt-3 inline-block cursor-pointer rounded-md border border-orange-600 px-4 py-2 text-sm font-semibold text-orange-700 hover:bg-orange-50"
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
