import { useCallback, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { api, ApiError } from '../lib/api.ts'

type ChatMessage = {
  id: string
  sender_id: string
  sender_name: string
  body: string
  created_at: number
}

/**
 * R3 Phase 5+7 order extras: a review form (settled orders) + a chat window
 * (buyer/runner conversation). Embedded in each order card. Both are
 * best-effort and collapse when not applicable.
 */
export function OrderExtras({
  orderId,
  orderStatus,
  currentUserId,
}: {
  orderId: string
  orderStatus: string
  currentUserId: string
}) {
  const { t } = useTranslation('feed')
  const settled = orderStatus === 'settled'
  const [showReview, setShowReview] = useState(false)
  const [score, setScore] = useState(5)
  const [comment, setComment] = useState('')
  const [reviewed, setReviewed] = useState(false)
  const [reviewBusy, setReviewBusy] = useState(false)
  const [reviewErr, setReviewErr] = useState<string | null>(null)

  const [showChat, setShowChat] = useState(false)
  const [messages, setMessages] = useState<ChatMessage[]>([])
  const [chatInput, setChatInput] = useState('')
  const [chatBusy, setChatBusy] = useState(false)
  const [chatReadOnly, setChatReadOnly] = useState(false)

  const loadChat = useCallback(async () => {
    try {
      const r = await api<{
        conversationId: string
        readOnly: boolean
        messages: ChatMessage[]
      }>(`/api/chat/orders/${orderId}`)
      setMessages(r.messages)
      setChatReadOnly(r.readOnly)
    } catch {
      /* chat is best-effort */
    }
  }, [orderId])

  useEffect(() => {
    if (showChat) void loadChat()
  }, [showChat, loadChat])

  async function submitReview() {
    setReviewBusy(true)
    setReviewErr(null)
    try {
      await api(`/api/reviews/orders/${orderId}`, {
        method: 'POST',
        body: { score, comment: comment.trim() || null },
      })
      setReviewed(true)
      setShowReview(false)
    } catch (err) {
      setReviewErr(err instanceof ApiError && err.status === 409 ? t('orders.reviewDone') : t('orders.reviewFailed'))
    } finally {
      setReviewBusy(false)
    }
  }

  async function sendChat() {
    const body = chatInput.trim()
    if (!body) return
    setChatBusy(true)
    try {
      await api(`/api/chat/orders/${orderId}/messages`, { method: 'POST', body: { body } })
      setChatInput('')
      await loadChat()
    } catch {
      /* best-effort */
    } finally {
      setChatBusy(false)
    }
  }

  return (
    <div className="mt-2 space-y-2">
      {/* Reviews (settled only) */}
      {settled && !reviewed && (
        <div>
          {showReview ? (
            <div className="rounded-md bg-stone-50 p-2">
              <div className="flex items-center gap-1">
                {[1, 2, 3, 4, 5].map((s) => (
                  <button
                    key={s}
                    onClick={() => setScore(s)}
                    className={s <= score ? 'cursor-pointer text-amber-500' : 'cursor-pointer text-stone-300'}
                    aria-label={`${s}`}
                  >
                    ★
                  </button>
                ))}
              </div>
              <input
                value={comment}
                onChange={(e) => setComment(e.target.value)}
                maxLength={300}
                placeholder={t('orders.reviewPlaceholder')}
                className="mt-1 w-full rounded-md border border-stone-300 bg-white px-2 py-1 text-sm"
              />
              <div className="mt-1 flex gap-2">
                <button
                  onClick={() => void submitReview()}
                  disabled={reviewBusy}
                  className="cursor-pointer rounded-md bg-orange-600 px-3 py-1 text-xs font-semibold text-white hover:bg-orange-700 disabled:opacity-50"
                >
                  {t('orders.reviewSubmit')}
                </button>
                <button
                  onClick={() => setShowReview(false)}
                  className="cursor-pointer rounded-md border border-stone-300 bg-white px-3 py-1 text-xs text-stone-600"
                >
                  {t('orders.reviewCancel')}
                </button>
              </div>
              {reviewErr && <p className="mt-1 text-xs text-red-700">{reviewErr}</p>}
            </div>
          ) : (
            <button
              onClick={() => setShowReview(true)}
              className="cursor-pointer text-xs text-orange-700 underline underline-offset-2"
            >
              {t('orders.reviewCta')}
            </button>
          )}
        </div>
      )}

      {/* Chat (both parties) */}
      <div>
        {showChat ? (
          <div className="rounded-md border border-stone-200 bg-stone-50 p-2">
            <div className="max-h-48 space-y-1 overflow-y-auto">
              {messages.length === 0 && (
                <p className="text-xs text-stone-400">{t('orders.chatEmpty')}</p>
              )}
              {messages.map((m) => (
                <p key={m.id} className="text-xs">
                  <span className="font-medium text-stone-700">
                    {m.sender_id === currentUserId ? t('orders.chatMe') : m.sender_name}：
                  </span>
                  <span className="text-stone-600">{m.body}</span>
                </p>
              ))}
            </div>
            {!chatReadOnly && (
              <div className="mt-1 flex gap-1">
                <input
                  value={chatInput}
                  onChange={(e) => setChatInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') void sendChat()
                  }}
                  maxLength={1000}
                  placeholder={t('orders.chatPlaceholder')}
                  className="flex-1 rounded-md border border-stone-300 bg-white px-2 py-1 text-xs"
                />
                <button
                  onClick={() => void sendChat()}
                  disabled={chatBusy}
                  className="cursor-pointer rounded-md bg-orange-600 px-2 py-1 text-xs font-semibold text-white disabled:opacity-50"
                >
                  {t('orders.chatSend')}
                </button>
              </div>
            )}
            <button
              onClick={() => setShowChat(false)}
              className="mt-1 cursor-pointer text-xs text-stone-400 underline"
            >
              {t('orders.chatClose')}
            </button>
          </div>
        ) : (
          <button
            onClick={() => setShowChat(true)}
            className="cursor-pointer text-xs text-sky-700 underline underline-offset-2"
          >
            {t('orders.chatCta')}
          </button>
        )}
      </div>
    </div>
  )
}
