import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import {
  api,
  ApiError,
  type OrderCounterpartyReview,
  type OrderMyReview,
} from '../lib/api.ts'
import { useToast } from '../lib/toast-context.ts'
import type { TranslateApiResponse } from '../lib/translate.ts'
import { OrderChatPanel } from './OrderChatPanel.tsx'
import { TranslateText } from './TranslateText.tsx'
import { IconCheck, IconMessage, IconStar } from './Icons.tsx'

const RUNNER_TAGS = ['punctual', 'intact', 'friendly', 'helpful', 'fair_price', 'careful'] as const
const BUYER_TAGS = ['prompt_pickup', 'fast_pay', 'smooth_chat', 'clear_order', 'polite'] as const

/**
 * R3+R4 order extras:
 * - Role-aware star + tag mutual reviews (auto-opens after settling, persists
 *   across reloads from server `my_review` / `counterparty_review`, 24h edit).
 * - Order-scoped realtime chat panel with unread count badge.
 */
export function OrderExtras({
  orderId,
  orderStatus,
  role,
  counterpartyName,
  currentUserId,
  myReview = null,
  counterpartyReview = null,
  unreadMessages = 0,
  defaultChatOpen = false,
  autoOpenReview = false,
  onReviewSaved,
  onChatRead,
}: {
  orderId: string
  orderStatus: string
  role: 'buyer' | 'runner'
  counterpartyName: string
  currentUserId: string
  myReview?: OrderMyReview | null
  counterpartyReview?: OrderCounterpartyReview | null
  unreadMessages?: number
  defaultChatOpen?: boolean
  autoOpenReview?: boolean
  onReviewSaved?: () => Promise<void> | void
  onChatRead?: () => void
}) {
  const { t, i18n } = useTranslation(['feed', 'common'])
  const { toast } = useToast()
  const settled = orderStatus === 'settled'
  const uiLang = i18n.language

  const [manualOpenReview, setManualOpenReview] = useState(false)
  const [editing, setEditing] = useState(false)
  const [score, setScore] = useState(myReview?.score ?? 5)
  const [selectedTags, setSelectedTags] = useState<string[]>(myReview?.tags ?? [])
  const [comment, setComment] = useState(myReview?.comment ?? '')
  const [reviewBusy, setReviewBusy] = useState(false)
  const [reviewErr, setReviewErr] = useState<string | null>(null)

  const [chatToggleOverride, setChatToggleOverride] = useState<boolean | null>(null)
  const [clearedUnread, setClearedUnread] = useState(false)

  const showChat = chatToggleOverride ?? defaultChatOpen
  const effectiveUnread = clearedUnread ? 0 : unreadMessages
  const tagOptions = role === 'buyer' ? RUNNER_TAGS : BUYER_TAGS
  const formOpen = settled && ((!myReview && (manualOpenReview || autoOpenReview)) || editing)

  function toggleTag(tag: string) {
    setSelectedTags((prev) =>
      prev.includes(tag) ? prev.filter((x) => x !== tag) : prev.length < 6 ? [...prev, tag] : prev,
    )
  }

  function startEdit() {
    if (!myReview) return
    setScore(myReview.score)
    setSelectedTags(myReview.tags)
    setComment(myReview.comment ?? '')
    setReviewErr(null)
    setEditing(true)
  }

  async function submitReview() {
    setReviewBusy(true)
    setReviewErr(null)
    try {
      await api(`/api/reviews/orders/${orderId}`, {
        method: editing ? 'PATCH' : 'POST',
        body: {
          score,
          tags: selectedTags,
          comment: comment.trim() || null,
        },
      })
      setEditing(false)
      setManualOpenReview(false)
      toast(editing ? t('orders.reviewUpdatedToast') : t('orders.reviewThanks'))
      await onReviewSaved?.()
    } catch (err) {
      if (err instanceof ApiError && err.code === 'edit_window_expired') {
        setReviewErr(t('orders.reviewEditExpired'))
      } else if (err instanceof ApiError && err.status === 409) {
        setReviewErr(t('orders.reviewDone'))
      } else {
        setReviewErr(t('orders.reviewFailed'))
      }
    } finally {
      setReviewBusy(false)
    }
  }

  return (
    <div className="mt-3 space-y-2.5 border-t border-stone-100 pt-2.5">
      <div className="flex flex-wrap items-center gap-2.5">
        <button
          type="button"
          onClick={() => setChatToggleOverride(!showChat)}
          className={`inline-flex cursor-pointer items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-semibold transition ${
            effectiveUnread > 0 && !showChat
              ? 'bg-sky-600 text-white shadow-xs hover:bg-sky-700'
              : 'bg-sky-50 text-sky-700 hover:bg-sky-100'
          }`}
        >
          <IconMessage size={13} />
          {showChat ? t('orders.chatClose') : t('orders.chatCta')}
          {effectiveUnread > 0 && !showChat && (
            <span className="inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-white px-1 text-[10px] font-extrabold text-sky-700 tabular-nums">
              {effectiveUnread > 9 ? '9+' : effectiveUnread}
            </span>
          )}
        </button>

        {settled && !myReview && !formOpen && (
          <button
            type="button"
            onClick={() => setManualOpenReview(true)}
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl bg-amber-100/90 px-3 py-1.5 text-xs font-bold text-amber-900 transition hover:bg-amber-200/80"
          >
            <IconStar size={13} className="fill-amber-400 text-amber-500" />
            {t('orders.reviewCta')}
          </button>
        )}
      </div>

      {/* Interactive Review Form (create or 24h edit) */}
      {formOpen && (
        <div className="animate-fw-fade-up rounded-2xl border border-amber-200/90 bg-gradient-to-br from-amber-50/80 to-orange-50/40 p-3.5 dark:border-amber-500/30 dark:from-amber-500/15 dark:to-orange-500/10">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="min-w-0 break-words text-xs font-bold text-stone-900">
              {editing
                ? t('orders.reviewEditTitle', { name: counterpartyName })
                : t('orders.reviewPromptTitle', { name: counterpartyName })}
            </p>
            <span className="shrink-0 whitespace-nowrap text-[11px] font-bold text-amber-700">
              {t(`orders.reviewScoreLabels.${score}`)}
            </span>
          </div>

          <div className="mt-2 flex items-center gap-1.5">
            {[1, 2, 3, 4, 5].map((s) => (
              <button
                key={s}
                type="button"
                onClick={() => setScore(s)}
                className="cursor-pointer p-0.5 transition hover:scale-110 active:scale-95"
                aria-label={`${s}`}
              >
                <IconStar
                  size={24}
                  className={s <= score ? 'fill-amber-400 text-amber-500' : 'text-stone-300'}
                />
              </button>
            ))}
          </div>

          <div className="mt-2.5 flex flex-wrap gap-1.5">
            {tagOptions.map((tag) => {
              const active = selectedTags.includes(tag)
              return (
                <button
                  key={tag}
                  type="button"
                  onClick={() => toggleTag(tag)}
                  className={`cursor-pointer rounded-full px-2.5 py-1 text-[11px] font-semibold transition ${
                    active
                      ? 'bg-orange-600 text-white shadow-2xs'
                      : 'border border-amber-200 bg-white text-stone-700 hover:border-orange-300 hover:bg-orange-50'
                  }`}
                >
                  {t(`orders.reviewTags.${tag}`)}
                </button>
              )
            })}
          </div>

          <input
            value={comment}
            onChange={(e) => setComment(e.target.value)}
            maxLength={300}
            placeholder={t('orders.reviewPlaceholder')}
            className="mt-2.5 w-full rounded-xl border border-stone-300 bg-white px-3 py-2 text-xs focus:border-orange-500 focus:outline-none focus:ring-2 focus:ring-orange-500/20"
          />

          <div className="mt-2.5 flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void submitReview()}
              disabled={reviewBusy}
              className="inline-flex cursor-pointer items-center gap-1 rounded-xl bg-orange-600 px-4 py-1.5 text-xs font-bold text-white shadow-xs hover:bg-orange-700 disabled:opacity-50"
            >
              <IconCheck size={13} />
              {editing ? t('orders.reviewSaveEdit') : t('orders.reviewSubmit')}
            </button>
            <button
              type="button"
              onClick={() => {
                setEditing(false)
                setManualOpenReview(false)
              }}
              className="cursor-pointer rounded-xl border border-stone-200 bg-white px-3 py-1.5 text-xs font-semibold text-stone-600 hover:bg-stone-50"
            >
              {t('orders.reviewCancel')}
            </button>
          </div>
          {reviewErr && <p className="mt-1.5 text-xs font-medium text-red-700">{reviewErr}</p>}
        </div>
      )}

      {/* Mutual reviews summary (visible once submitted!) */}
      {settled && (myReview || counterpartyReview) && !editing && (
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          {myReview && (
            <div className="rounded-2xl border border-amber-200/70 bg-amber-50/40 p-3 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="min-w-0 font-bold text-stone-800">{t('orders.myReviewTitle')}</span>
                <div className="flex shrink-0 items-center gap-1.5">
                  <span className="inline-flex items-center gap-0.5">
                    {[1, 2, 3, 4, 5].map((s) => (
                      <IconStar
                        key={s}
                        size={11}
                        className={
                          s <= myReview.score ? 'fill-amber-400 text-amber-500' : 'text-stone-300'
                        }
                      />
                    ))}
                  </span>
                  {myReview.editable && (
                    <button
                      type="button"
                      onClick={startEdit}
                      className="cursor-pointer text-[11px] font-semibold text-orange-700 hover:underline"
                    >
                      {t('orders.reviewEditBtn')}
                    </button>
                  )}
                </div>
              </div>
              {myReview.tags.length > 0 && (
                <div className="mt-1.5 flex flex-wrap gap-1">
                  {myReview.tags.map((tag) => (
                    <span
                      key={tag}
                      className="rounded-full bg-white px-2 py-0.5 text-[10px] font-semibold text-amber-900 ring-1 ring-amber-200/70"
                    >
                      {t(`orders.reviewTags.${tag}`, { defaultValue: tag })}
                    </span>
                  ))}
                </div>
              )}
              {myReview.comment && (
                <TranslateText
                  text={myReview.comment}
                  cacheKey={`review:${myReview.id}`}
                  targetLang={uiLang}
                  variant="review"
                  className="mt-1.5"
                  textClassName="text-stone-700"
                  fetcher={(target) =>
                    api<TranslateApiResponse>(`/api/reviews/${myReview.id}/translate`, {
                      method: 'POST',
                      body: { lang: target },
                    })
                  }
                />
              )}
            </div>
          )}

          {counterpartyReview && (
            <div className="rounded-2xl border border-emerald-200/70 bg-emerald-50/40 p-3 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="min-w-0 break-words font-bold text-emerald-950">
                  {t('orders.receivedReviewTitle', { name: counterpartyReview.rater_name })}
                </span>
                <span className="inline-flex shrink-0 items-center gap-0.5">
                  {[1, 2, 3, 4, 5].map((s) => (
                    <IconStar
                      key={s}
                      size={11}
                      className={
                        s <= counterpartyReview.score
                          ? 'fill-amber-400 text-amber-500'
                          : 'text-stone-300'
                      }
                    />
                  ))}
                </span>
              </div>
              {counterpartyReview.tags.length > 0 && (
                <div className="mt-1.5 flex flex-wrap gap-1">
                  {counterpartyReview.tags.map((tag) => (
                    <span
                      key={tag}
                      className="rounded-full bg-white px-2 py-0.5 text-[10px] font-semibold text-emerald-800 ring-1 ring-emerald-200/70"
                    >
                      {t(`orders.reviewTags.${tag}`, { defaultValue: tag })}
                    </span>
                  ))}
                </div>
              )}
              {counterpartyReview.comment && (
                <TranslateText
                  text={counterpartyReview.comment}
                  cacheKey={`review:${counterpartyReview.id}`}
                  targetLang={uiLang}
                  variant="review"
                  className="mt-1.5"
                  textClassName="text-stone-700"
                  fetcher={(target) =>
                    api<TranslateApiResponse>(`/api/reviews/${counterpartyReview.id}/translate`, {
                      method: 'POST',
                      body: { lang: target },
                    })
                  }
                />
              )}
            </div>
          )}
        </div>
      )}

      {/* Shared Realtime + Bilingual Order Chat Panel */}
      {showChat && (
        <OrderChatPanel
          orderId={orderId}
          counterpartyName={counterpartyName}
          currentUserId={currentUserId}
          onRead={() => {
            setClearedUnread(true)
            onChatRead?.()
          }}
        />
      )}
    </div>
  )
}
