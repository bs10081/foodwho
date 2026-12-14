import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'

import { api, type PublicReviewItem, type UserReputation } from '../lib/api.ts'
import { formatRelative } from '../lib/time.ts'
import type { TranslateApiResponse } from '../lib/translate.ts'
import { TranslateText } from './TranslateText.tsx'
import { UserAvatar } from './UserAvatar.tsx'
import { IconSchool, IconStar, IconX } from './Icons.tsx'

export function ReputationBadge({
  avgScore,
  reviewCount,
  onClick,
}: {
  avgScore: number | null
  reviewCount: number
  onClick?: () => void
}) {
  if (reviewCount <= 0 || avgScore == null) return null
  const cls =
    'inline-flex items-center gap-0.5 rounded-full bg-amber-50 px-2 py-0.5 text-[11px] font-bold text-amber-800 ring-1 ring-amber-200/70 tabular-nums transition'
  if (!onClick) {
    return (
      <span className={cls}>
        <IconStar size={11} className="fill-amber-400 text-amber-500" />
        {avgScore.toFixed(1)}
        <span className="font-medium text-amber-700/70">({reviewCount})</span>
      </span>
    )
  }
  return (
    <button
      type="button"
      onClick={onClick}
      className={`${cls} cursor-pointer hover:bg-amber-100`}
    >
      <IconStar size={11} className="fill-amber-400 text-amber-500" />
      {avgScore.toFixed(1)}
      <span className="font-medium text-amber-700/70">({reviewCount})</span>
    </button>
  )
}

function ReputationBody({
  rep,
  reviews,
  lang,
}: {
  rep: UserReputation
  reviews: PublicReviewItem[]
  lang: string
}) {
  const { t } = useTranslation('feed')
  const [now] = useState(() => Date.now())

  return (
    <div className="space-y-4">
      {/* Score hero + breakdown */}
      <div className="grid grid-cols-1 gap-3 rounded-2xl bg-amber-50/60 p-4 ring-1 ring-amber-200/70 sm:grid-cols-[auto_1fr]">
        <div className="flex flex-col items-center justify-center sm:pr-4 sm:border-r sm:border-amber-200/70">
          <div className="flex items-baseline gap-1">
            <span className="text-3xl font-black text-stone-900 tabular-nums">
              {rep.avgScore != null ? rep.avgScore.toFixed(1) : '—'}
            </span>
            <span className="text-xs font-semibold text-stone-500">/ 5.0</span>
          </div>
          <div className="mt-1 flex items-center gap-0.5">
            {[1, 2, 3, 4, 5].map((s) => (
              <IconStar
                key={s}
                size={13}
                className={
                  rep.avgScore != null && s <= Math.round(rep.avgScore)
                    ? 'fill-amber-400 text-amber-500'
                    : 'text-stone-300'
                }
              />
            ))}
          </div>
          <p className="mt-1 text-[11px] font-semibold text-stone-500">
            {t('reputation.totalReviews', { count: rep.reviewCount })}
          </p>
        </div>

        <div className="space-y-1.5">
          {(['5', '4', '3', '2', '1'] as const).map((star) => {
            const n = rep.scoreBreakdown[star] ?? 0
            const pct = rep.reviewCount > 0 ? Math.round((n / rep.reviewCount) * 100) : 0
            return (
              <div key={star} className="flex items-center gap-2 text-[11px]">
                <span className="w-6 text-right font-bold text-stone-600 tabular-nums">{star}★</span>
                <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-amber-100">
                  <div
                    className="h-full rounded-full bg-amber-400 transition-all"
                    style={{ width: `${pct}%` }}
                  />
                </div>
                <span className="w-6 text-right text-stone-400 tabular-nums">{n}</span>
              </div>
            )
          })}
        </div>
      </div>

      {/* Completed counts */}
      <div className="grid grid-cols-2 gap-2.5 text-center text-xs">
        <div className="rounded-2xl border border-stone-200/80 bg-white px-3 py-2.5">
          <div className="text-lg font-extrabold text-orange-600 tabular-nums">
            {rep.completedAsRunner}
          </div>
          <div className="text-[11px] font-semibold text-stone-500">
            {t('reputation.completedRunner')}
          </div>
        </div>
        <div className="rounded-2xl border border-stone-200/80 bg-white px-3 py-2.5">
          <div className="text-lg font-extrabold text-emerald-600 tabular-nums">
            {rep.completedAsBuyer}
          </div>
          <div className="text-[11px] font-semibold text-stone-500">
            {t('reputation.completedBuyer')}
          </div>
        </div>
      </div>

      {/* Top praise tags */}
      {rep.topTags.length > 0 && (
        <div>
          <p className="mb-2 text-xs font-bold text-stone-700">{t('reputation.topTagsTitle')}</p>
          <div className="flex flex-wrap gap-1.5">
            {rep.topTags.map((item) => (
              <span
                key={item.tag}
                className="inline-flex items-center gap-1 rounded-full bg-orange-50 px-2.5 py-1 text-xs font-semibold text-orange-800 ring-1 ring-orange-200/70"
              >
                {t(`orders.reviewTags.${item.tag}`, { defaultValue: item.tag })}
                <span className="text-[10px] text-orange-600/80 tabular-nums">×{item.count}</span>
              </span>
            ))}
          </div>
        </div>
      )}

      {/* Recent reviews */}
      <div>
        <p className="mb-2 text-xs font-bold text-stone-700">{t('reputation.recentTitle')}</p>
        {reviews.length === 0 ? (
          <p className="rounded-2xl bg-stone-50 p-4 text-center text-xs text-stone-400">
            {t('reputation.noReviewsYet')}
          </p>
        ) : (
          <ul className="space-y-2">
            {reviews.map((r) => (
              <li
                key={r.id}
                className="rounded-2xl border border-stone-100 bg-stone-50/70 p-3 text-xs"
              >
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="font-bold text-stone-900">{r.rater_name}</span>
                  {r.ratee_role && (
                    <span className="rounded-full bg-white px-2 py-0.5 text-[10px] font-semibold text-stone-500 ring-1 ring-stone-200/70">
                      {t(
                        r.ratee_role === 'runner'
                          ? 'reputation.asRunnerBadge'
                          : 'reputation.asBuyerBadge',
                      )}
                    </span>
                  )}
                  <span className="inline-flex items-center gap-0.5 text-amber-600">
                    {[1, 2, 3, 4, 5].map((s) => (
                      <IconStar
                        key={s}
                        size={11}
                        className={s <= r.score ? 'fill-amber-400 text-amber-500' : 'text-stone-300'}
                      />
                    ))}
                  </span>
                  <span className="ml-auto text-[10px] text-stone-400">
                    {formatRelative(r.created_at, now, lang)}
                  </span>
                </div>
                {r.tags.length > 0 && (
                  <div className="mt-1.5 flex flex-wrap gap-1">
                    {r.tags.map((tag) => (
                      <span
                        key={tag}
                        className="rounded-full bg-white px-2 py-0.5 text-[10px] font-semibold text-stone-600 ring-1 ring-stone-200/80"
                      >
                        {t(`orders.reviewTags.${tag}`, { defaultValue: tag })}
                      </span>
                    ))}
                  </div>
                )}
                {r.comment && (
                  <TranslateText
                    text={r.comment}
                    cacheKey={`review:${r.id}`}
                    targetLang={lang}
                    variant="review"
                    className="mt-1.5"
                    textClassName="leading-relaxed text-stone-700"
                    fetcher={(target) =>
                      api<TranslateApiResponse>(`/api/reviews/${r.id}/translate`, {
                        method: 'POST',
                        body: { lang: target },
                      })
                    }
                  />
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  )
}

export function ReputationModal({
  open,
  onClose,
  userId,
  postId,
  fallbackName,
  lang,
}: {
  open: boolean
  onClose: () => void
  userId?: string | null
  postId?: string | null
  fallbackName?: string
  lang: string
}) {
  const { t } = useTranslation('feed')
  const [data, setData] = useState<{ rep: UserReputation; reviews: PublicReviewItem[] } | null>(null)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    const prev = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    window.addEventListener('keydown', onKey)
    return () => {
      document.body.style.overflow = prev
      window.removeEventListener('keydown', onKey)
    }
  }, [open, onClose])

  useEffect(() => {
    if (!open) return
    let active = true
    const req = postId
      ? api<{ reputation: UserReputation; reviews: PublicReviewItem[] }>(
          `/api/reviews/posts/${postId}/author`,
        ).then((r) => ({ rep: r.reputation, reviews: r.reviews }))
      : userId
        ? Promise.all([
            api<UserReputation>(`/api/reviews/users/${userId}/reputation`),
            api<{ reviews: PublicReviewItem[] }>(`/api/reviews/users/${userId}`),
          ]).then(([rep, rev]) => ({ rep, reviews: rev.reviews }))
        : Promise.reject(new Error('missing_id'))

    req
      .then((res) => {
        if (active) {
          setData(res)
          setFailed(false)
        }
      })
      .catch(() => {
        if (active) setFailed(true)
      })
    return () => {
      active = false
    }
  }, [open, userId, postId])

  if (!open || typeof document === 'undefined') return null

  const displayName = data?.rep.userName || fallbackName || ''

  return createPortal(
    <div
      className="fixed inset-0 z-[60] flex items-end justify-center bg-stone-950/50 p-0 backdrop-blur-[2px] sm:items-center sm:p-4"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label={t('reputation.modalTitle')}
    >
      <div
        className="animate-fw-pop flex max-h-[88dvh] w-full max-w-md flex-col overflow-hidden rounded-t-3xl bg-white shadow-2xl ring-1 ring-stone-200/80 sm:rounded-3xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="shrink-0 px-5 pt-3 pb-3 sm:pt-5">
          <div className="mx-auto mb-3 h-1 w-10 rounded-full bg-stone-200 sm:hidden" />
          <div className="flex items-center justify-between gap-3">
            <div className="flex min-w-0 items-center gap-2.5">
              <UserAvatar
                name={displayName || 'U'}
                avatarUrl={data?.rep.avatarUrl}
                size="md"
                shape="squircle"
                className="h-9 w-9 text-sm"
              />
              <div className="min-w-0">
                <h2 className="truncate text-base font-bold text-stone-900">
                  {displayName || t('reputation.modalTitle')}
                </h2>
                {data?.rep.schoolName && (
                  <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-indigo-700">
                    <IconSchool size={11} />
                    {data.rep.schoolName}
                  </span>
                )}
                {data?.rep.bio && (
                  <p className="mt-0.5 line-clamp-2 text-[11px] leading-snug text-stone-500">
                    {data.rep.bio}
                  </p>
                )}
              </div>
            </div>
            <button
              type="button"
              onClick={onClose}
              className="cursor-pointer rounded-full p-1.5 text-stone-400 hover:bg-stone-100 hover:text-stone-700"
              aria-label={t('share.close')}
            >
              <IconX size={18} />
            </button>
          </div>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-[calc(1.25rem+env(safe-area-inset-bottom))] sm:pb-5">
          {failed ? (
            <p className="py-6 text-center text-xs text-stone-400">{t('reputation.loadError')}</p>
          ) : !data ? (
            <div className="space-y-3" aria-busy="true">
              <div className="h-28 rounded-2xl fw-skeleton" />
              <div className="h-16 rounded-2xl fw-skeleton" />
            </div>
          ) : (
            <ReputationBody rep={data.rep} reviews={data.reviews} lang={lang} />
          )}
        </div>
      </div>
    </div>,
    document.body,
  )
}

/** Embedded inside /me Profile page so every user can view their own campus reputation. */
export function MyReputationSection({ userId, lang }: { userId: string; lang: string }) {
  const { t } = useTranslation('feed')
  const [data, setData] = useState<{ rep: UserReputation; reviews: PublicReviewItem[] } | null>(null)

  useEffect(() => {
    let active = true
    Promise.all([
      api<UserReputation>(`/api/reviews/users/${userId}/reputation`),
      api<{ reviews: PublicReviewItem[] }>(`/api/reviews/users/${userId}`),
    ])
      .then(([rep, rev]) => {
        if (active) setData({ rep, reviews: rev.reviews })
      })
      .catch(() => {})
    return () => {
      active = false
    }
  }, [userId])

  if (!data) return null

  return (
    <section className="rounded-3xl border border-stone-200/80 bg-white p-5 shadow-xs">
      <div className="mb-3.5 flex items-center gap-2">
        <IconStar size={17} className="fill-amber-400 text-amber-500" />
        <h2 className="text-sm font-bold text-stone-900">{t('reputation.myTitle')}</h2>
      </div>
      <ReputationBody rep={data.rep} reviews={data.reviews} lang={lang} />
    </section>
  )
}
