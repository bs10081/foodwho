import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { api } from '../lib/api.ts'
import { mutateCache, useCachedQuery } from '../lib/cache.ts'
import { tgHapticImpact } from '../lib/telegram.ts'
import { useRealtime } from '../lib/use-realtime.ts'
import {
  getCachedTranslation,
  needsTranslationFor,
  normalizeTargetLang,
  seedTranslation,
  setAutoTranslate,
  useAutoTranslate,
  type DetectedLang,
  type TranslateApiResponse,
} from '../lib/translate.ts'
import { TranslateText } from './TranslateText.tsx'
import { IconLanguages, IconMessage, IconSend, IconSparkles } from './Icons.tsx'

type ChatMessage = {
  id: string
  sender_id: string
  sender_name: string
  body: string
  created_at: number
}

type ChatPayload = {
  conversationId: string
  readOnly: boolean
  messages: ChatMessage[]
}

const EMPTY_MESSAGES: ChatMessage[] = []

/**
 * Reusable order-scoped 1-on-1 realtime chat panel (shared across OrdersView,
 * PostPage Activity rows, Buyer's joined banner, and Claimed request banner).
 * Features RealtimeHub instant updates, batch Local-AI bilingual translation,
 * and automatic clickable hyperlinks.
 */
export function OrderChatPanel({
  orderId,
  counterpartyName,
  currentUserId,
  compact = false,
  onRead,
}: {
  orderId: string
  counterpartyName: string
  currentUserId: string
  compact?: boolean
  onRead?: () => void
}) {
  const { t, i18n } = useTranslation(['feed', 'common'])
  const autoTranslate = useAutoTranslate()
  const uiLang = i18n.language
  const targetLang = normalizeTargetLang(uiLang)

  const [chatInput, setChatInput] = useState('')
  const [chatBusy, setChatBusy] = useState(false)
  const [suggestions, setSuggestions] = useState<{
    replies: string[]
    source: 'ai' | 'preset'
    forKey: string
  } | null>(null)
  const listEndRef = useRef<HTMLDivElement>(null)
  const onReadRef = useRef(onRead)
  useEffect(() => {
    onReadRef.current = onRead
  })

  const chatKey = `/api/chat/orders/${orderId}`
  const fetchChat = useCallback(
    () => api<ChatPayload>(`/api/chat/orders/${orderId}`),
    [orderId],
  )
  const chatQuery = useCachedQuery<ChatPayload>(chatKey, fetchChat, { ttlMs: 3_000 })

  // Notify parent once GET /api/chat/orders/:orderId completes (messages marked read on server).
  const loadedOnceRef = useRef(false)
  useEffect(() => {
    if (chatQuery.status === 'ready' && !loadedOnceRef.current) {
      loadedOnceRef.current = true
      onReadRef.current?.()
    }
  }, [chatQuery.status])

  useRealtime((ev) => {
    if (ev.scope === 'message' || ev.reason === 'reconnect') {
      void chatQuery.refresh().then(() => onReadRef.current?.())
    }
  })

  const messages = chatQuery.data?.messages ?? EMPTY_MESSAGES
  const chatReadOnly = chatQuery.data?.readOnly ?? false
  const lastMsg = messages.length > 0 ? messages[messages.length - 1] : null
  const suggestKey =
    chatQuery.status === 'ready' && !chatReadOnly
      ? lastMsg && !lastMsg.id.startsWith('optimistic-')
        ? `${lastMsg.id}:${lastMsg.sender_id}:${targetLang}`
        : !lastMsg
          ? `empty:${targetLang}`
          : null
      : null

  useEffect(() => {
    if (!suggestKey) return
    let active = true
    void api<{ replies: string[]; source: 'ai' | 'preset' }>(
      `/api/chat/orders/${orderId}/suggestions?lang=${encodeURIComponent(targetLang)}`,
    )
      .then((res) => {
        if (!active) return
        setSuggestions({
          replies: Array.isArray(res.replies) ? res.replies : [],
          source: res.source === 'ai' ? 'ai' : 'preset',
          forKey: suggestKey,
        })
      })
      .catch(() => {
        /* best-effort suggestions */
      })
    return () => {
      active = false
    }
  }, [orderId, suggestKey, targetLang])

  const visibleSuggestions =
    !chatReadOnly && suggestions && suggestions.forKey === suggestKey ? suggestions : null

  useEffect(() => {
    listEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
  }, [messages.length])

  // Batch auto-translate visible foreign-language chat messages in one request.
  const attemptedBatchRef = useRef<Set<string>>(new Set())
  useEffect(() => {
    if (!autoTranslate || messages.length === 0) return
    const pendingIds = messages
      .filter((m) => {
        if (!needsTranslationFor(m.body, targetLang)) return false
        const k = `chat:${m.id}`
        if (getCachedTranslation(k, targetLang)) return false
        const attemptKey = `${targetLang}:${m.id}`
        return !attemptedBatchRef.current.has(attemptKey)
      })
      .map((m) => m.id)
      .slice(0, 20)
    if (pendingIds.length === 0) return

    for (const id of pendingIds) attemptedBatchRef.current.add(`${targetLang}:${id}`)
    let active = true
    void api<{
      translations: Record<string, { translated: string; sourceLang?: DetectedLang }>
    }>(`/api/chat/orders/${orderId}/translate`, {
      method: 'POST',
      body: { lang: targetLang, messageIds: pendingIds },
    })
      .then((res) => {
        if (!active) return
        for (const [id, item] of Object.entries(res.translations ?? {})) {
          if (item?.translated) {
            seedTranslation(`chat:${id}`, targetLang, item.translated, item.sourceLang)
          }
        }
      })
      .catch(() => {
        for (const id of pendingIds) attemptedBatchRef.current.delete(`${targetLang}:${id}`)
      })
    return () => {
      active = false
    }
  }, [autoTranslate, messages, orderId, targetLang])

  async function sendChat(overrideText?: string) {
    const body = (overrideText ?? chatInput).trim()
    if (!body || chatBusy) return
    const tempId = `optimistic-${crypto.randomUUID()}`
    if (overrideText === undefined) setChatInput('')
    setChatBusy(true)
    tgHapticImpact('light')
    const rollback = mutateCache<ChatPayload>(chatKey, (prev) => ({
      ...prev,
      messages: [
        ...prev.messages,
        {
          id: tempId,
          sender_id: currentUserId,
          sender_name: '',
          body,
          created_at: 0,
        },
      ],
    }))
    try {
      await api(`/api/chat/orders/${orderId}/messages`, { method: 'POST', body: { body } })
      void chatQuery.refresh()
    } catch {
      rollback()
      if (overrideText === undefined) setChatInput(body)
    } finally {
      setChatBusy(false)
    }
  }

  return (
    <div
      className={`animate-fw-fade-up rounded-2xl border border-sky-200/80 bg-sky-50/40 ${
        compact ? 'p-2.5' : 'p-3'
      }`}
    >
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2 border-b border-sky-200/60 pb-1.5">
        <span className="inline-flex min-w-0 items-center gap-1 text-[11px] font-bold text-sky-900">
          <IconMessage size={12} className="shrink-0 text-sky-600" />
          <span className="truncate">{t('orders.chatWith', { name: counterpartyName })}</span>
        </span>
        <button
          type="button"
          onClick={() => void setAutoTranslate(!autoTranslate, true)}
          className={`inline-flex shrink-0 cursor-pointer items-center gap-1 whitespace-nowrap rounded-full px-2 py-0.5 text-[10.5px] font-semibold transition ${
            autoTranslate
              ? 'bg-sky-600 text-white'
              : 'bg-white text-stone-600 ring-1 ring-stone-200 hover:bg-stone-50'
          }`}
        >
          <IconLanguages size={11} />
          {autoTranslate
            ? t('translate.chatAutoOn', { ns: 'common' })
            : t('translate.chatAutoOff', { ns: 'common' })}
        </button>
      </div>

      <div className={`${compact ? 'max-h-48' : 'max-h-56'} space-y-1.5 overflow-y-auto pr-1`}>
        {chatQuery.status === 'loading' && messages.length === 0 ? (
          <p className="py-3 text-center text-xs text-stone-400">…</p>
        ) : messages.length === 0 ? (
          <p className="py-3 text-center text-xs text-stone-500">
            {t('orders.chatEmpty', { name: counterpartyName })}
          </p>
        ) : (
          messages.map((m) => {
            const mine = m.sender_id === currentUserId
            return (
              <div key={m.id} className={`flex flex-col ${mine ? 'items-end' : 'items-start'}`}>
                <div
                  className={`max-w-[85%] rounded-2xl px-3 py-1.5 text-xs ${
                    mine
                      ? 'bg-orange-600 text-white'
                      : 'bg-white text-stone-800 shadow-2xs ring-1 ring-stone-200/80'
                  }`}
                >
                  {!mine && (
                    <span className="mb-0.5 block text-[10px] font-bold text-stone-500">
                      {m.sender_name}
                    </span>
                  )}
                  <TranslateText
                    text={m.body}
                    cacheKey={`chat:${m.id}`}
                    targetLang={uiLang}
                    variant="chat"
                    mode="append"
                    bubbleTone={mine ? 'orange' : 'light'}
                    deferAutoFetch
                    textClassName="whitespace-pre-wrap break-words"
                    fetcher={(target) =>
                      api<TranslateApiResponse>(
                        `/api/chat/orders/${orderId}/messages/${m.id}/translate`,
                        { method: 'POST', body: { lang: target } },
                      )
                    }
                  />
                </div>
              </div>
            )
          })
        )}
        <div ref={listEndRef} />
      </div>

      {chatReadOnly ? (
        <p className="mt-2 text-center text-[11px] text-stone-400">{t('orders.chatReadOnly')}</p>
      ) : (
        <div className="mt-2 space-y-1.5">
          {visibleSuggestions && visibleSuggestions.replies.length > 0 && (
            <div
              className="no-scrollbar flex items-center gap-1.5 overflow-x-auto pb-0.5"
              aria-label={
                visibleSuggestions.source === 'ai'
                  ? t('orders.smartRepliesAi')
                  : t('orders.smartRepliesPreset')
              }
            >
              {visibleSuggestions.source === 'ai' && (
                <span
                  title={t('orders.smartRepliesAi')}
                  className="inline-flex shrink-0 items-center gap-0.5 rounded-full bg-orange-100/80 px-1.5 py-0.5 text-[10px] font-bold text-orange-700"
                >
                  <IconSparkles size={10} />
                  AI
                </span>
              )}
              {visibleSuggestions.replies.map((phrase) => (
                <button
                  key={phrase}
                  type="button"
                  disabled={chatBusy}
                  onClick={() => void sendChat(phrase)}
                  className="shrink-0 cursor-pointer whitespace-nowrap rounded-full border border-sky-200/90 bg-white px-2.5 py-1 text-[11px] font-semibold text-stone-700 shadow-2xs transition hover:border-orange-300 hover:bg-orange-50 hover:text-orange-700 active:scale-[0.97] disabled:opacity-50"
                >
                  {phrase}
                </button>
              ))}
            </div>
          )}
          <form
            onSubmit={(e) => {
              e.preventDefault()
              void sendChat()
            }}
            className="flex gap-1.5"
          >
            <input
              value={chatInput}
              onChange={(e) => setChatInput(e.target.value)}
              maxLength={1000}
              placeholder={t('orders.chatPlaceholder')}
              className="min-w-0 flex-1 rounded-xl border border-stone-300 bg-white px-3 py-1.5 text-xs focus:border-sky-500 focus:outline-none"
            />
            <button
              type="submit"
              disabled={chatBusy || !chatInput.trim()}
              aria-label={t('orders.chatSend')}
              className="inline-flex shrink-0 cursor-pointer items-center gap-1 whitespace-nowrap rounded-xl bg-sky-600 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-sky-700 disabled:opacity-50"
            >
              <IconSend size={12} />
              {t('orders.chatSend')}
            </button>
          </form>
        </div>
      )}
    </div>
  )
}
