import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router'
import { useTranslation } from 'react-i18next'

import { api } from '../lib/api.ts'
import { mutateCache, useCachedQuery } from '../lib/cache.ts'
import type { MenuImage } from '../lib/feed-types.ts'
import { MENU_IMAGE_ACCEPT, uploadChatPhoto } from '../lib/image-upload.ts'
import { tgHapticImpact } from '../lib/telegram.ts'
import { formatClock } from '../lib/time.ts'
import { useToast } from '../lib/toast-context.ts'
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
import { ImageLightbox } from './ImageLightbox.tsx'
import { TranslateText } from './TranslateText.tsx'
import { UserAvatar } from './UserAvatar.tsx'
import {
  IconArrowUpRight,
  IconImage,
  IconLanguages,
  IconLoader,
  IconMessage,
  IconSend,
  IconSparkles,
  IconX,
} from './Icons.tsx'

type ChatMessage = {
  id: string
  sender_id: string
  sender_name: string
  sender_avatar_url?: string | null
  body: string
  image_url?: string | null
  image_width?: number | null
  image_height?: number | null
  image_expires_at?: number | null
  image_expired?: boolean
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
 * Features RealtimeHub instant updates, photo attachments (7-day R2 retention),
 * batch Local-AI bilingual translation, and automatic clickable hyperlinks.
 */
export function OrderChatPanel({
  orderId,
  counterpartyName,
  currentUserId,
  compact = false,
  variant = 'inline',
  onRead,
}: {
  orderId: string
  counterpartyName: string
  currentUserId: string
  compact?: boolean
  variant?: 'inline' | 'standalone'
  onRead?: () => void
}) {
  const { t, i18n } = useTranslation(['feed', 'common'])
  const { toast } = useToast()
  const autoTranslate = useAutoTranslate()
  const uiLang = i18n.language
  const targetLang = normalizeTargetLang(uiLang)

  const [chatInput, setChatInput] = useState('')
  const [chatBusy, setChatBusy] = useState(false)
  const [stagedPhoto, setStagedPhoto] = useState<{ file: File; previewUrl: string } | null>(null)
  const [lightboxIndex, setLightboxIndex] = useState<number | null>(null)
  const [suggestions, setSuggestions] = useState<{
    replies: string[]
    source: 'ai' | 'preset'
    forKey: string
  } | null>(null)
  const listEndRef = useRef<HTMLDivElement>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const onReadRef = useRef(onRead)
  useEffect(() => {
    onReadRef.current = onRead
  })

  useEffect(() => {
    return () => {
      if (stagedPhoto) URL.revokeObjectURL(stagedPhoto.previewUrl)
    }
  }, [stagedPhoto])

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

  const chatImages = useMemo<MenuImage[]>(
    () =>
      messages
        .filter((m) => Boolean(m.image_url) && !m.image_expired)
        .map((m) => ({
          r2_key: m.id,
          url: m.image_url!,
          mime_type: 'image/jpeg',
          width: m.image_width ?? null,
          height: m.image_height ?? null,
        })),
    [messages],
  )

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
        if (!m.body.trim() || !needsTranslationFor(m.body, targetLang)) return false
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

  function handlePickPhoto(file: File | undefined) {
    if (!file) return
    const previewUrl = URL.createObjectURL(file)
    setStagedPhoto((prev) => {
      if (prev) URL.revokeObjectURL(prev.previewUrl)
      return { file, previewUrl }
    })
    if (fileInputRef.current) fileInputRef.current.value = ''
  }

  function clearStagedPhoto() {
    setStagedPhoto((prev) => {
      if (prev) URL.revokeObjectURL(prev.previewUrl)
      return null
    })
  }

  async function sendChat(overrideText?: string) {
    const body = (overrideText ?? chatInput).trim()
    const photoToSend = overrideText === undefined ? stagedPhoto : null
    if ((!body && !photoToSend) || chatBusy) return

    setChatBusy(true)
    tgHapticImpact('light')

    if (photoToSend) {
      try {
        const uploaded = await uploadChatPhoto(orderId, photoToSend.file)
        if (overrideText === undefined) setChatInput('')
        clearStagedPhoto()
        await api(`/api/chat/orders/${orderId}/messages`, {
          method: 'POST',
          body: {
            body,
            imageR2Key: uploaded.image.r2Key,
            imageWidth: uploaded.image.width,
            imageHeight: uploaded.image.height,
          },
        })
        void chatQuery.refresh()
      } catch {
        toast(t('orders.chatPhotoUploadFailed'))
      } finally {
        setChatBusy(false)
      }
      return
    }

    const tempId = `optimistic-${crypto.randomUUID()}`
    if (overrideText === undefined) setChatInput('')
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

  const isStandalone = variant === 'standalone'
  const canSend = Boolean(chatInput.trim() || stagedPhoto) && !chatBusy

  return (
    <div
      className={
        isStandalone
          ? 'flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-[#faf8f5]/60 dark:bg-stone-950/40'
          : `animate-fw-fade-up rounded-2xl border border-sky-200/80 bg-sky-50/40 ${
              compact ? 'p-2.5' : 'p-3'
            }`
      }
    >
      {!isStandalone && (
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2 border-b border-sky-200/60 pb-1.5">
          <span className="inline-flex min-w-0 items-center gap-1 text-[11px] font-bold text-sky-900">
            <IconMessage size={12} className="shrink-0 text-sky-600" />
            <span className="truncate">{t('orders.chatWith', { name: counterpartyName })}</span>
          </span>
          <div className="flex shrink-0 items-center gap-1.5">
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
            <Link
              to={`/chat/${orderId}`}
              className="inline-flex shrink-0 items-center gap-0.5 whitespace-nowrap rounded-full bg-white px-2 py-0.5 text-[10.5px] font-semibold text-sky-700 ring-1 ring-sky-200/80 transition hover:bg-sky-50"
            >
              {t('chatPage.openStandalone', { ns: 'common' })}
              <IconArrowUpRight size={10} />
            </Link>
          </div>
        </div>
      )}

      <div
        className={
          isStandalone
            ? 'min-h-0 flex-1 space-y-2.5 overflow-y-auto px-4 py-4'
            : `${compact ? 'max-h-48' : 'max-h-56'} space-y-1.5 overflow-y-auto pr-1`
        }
      >
        {chatQuery.status === 'loading' && messages.length === 0 ? (
          <p className="py-6 text-center text-xs text-stone-400">…</p>
        ) : messages.length === 0 ? (
          <p className="py-8 text-center text-xs text-stone-500">
            {t('orders.chatEmpty', { name: counterpartyName })}
          </p>
        ) : (
          messages.map((m) => {
            const mine = m.sender_id === currentUserId
            const hasImage = Boolean(m.image_url) && !m.image_expired
            const hasText = m.body.trim().length > 0
            return (
              <div
                key={m.id}
                className={`flex items-end gap-2 ${mine ? 'justify-end' : 'justify-start'}`}
              >
                {!mine && isStandalone && (
                  <UserAvatar
                    name={m.sender_name || counterpartyName}
                    avatarUrl={m.sender_avatar_url}
                    size="xs"
                    className="mb-0.5"
                  />
                )}
                <div className={`flex max-w-[82%] flex-col ${mine ? 'items-end' : 'items-start'}`}>
                  <div
                    className={`overflow-hidden rounded-2xl ${
                      isStandalone
                        ? 'px-3.5 py-2 text-[13px] leading-relaxed'
                        : 'px-3 py-1.5 text-xs'
                    } ${
                      mine
                        ? 'rounded-br-md bg-orange-600 text-white shadow-2xs'
                        : 'rounded-bl-md bg-white text-stone-800 shadow-2xs ring-1 ring-stone-200/80 dark:bg-stone-800 dark:text-stone-100 dark:ring-stone-700'
                    }`}
                  >
                    {!mine && !isStandalone && (
                      <div className="mb-1 flex items-center gap-1.5">
                        <UserAvatar
                          name={m.sender_name || counterpartyName}
                          avatarUrl={m.sender_avatar_url}
                          size="xs"
                          className="h-4 w-4 text-[9px]"
                        />
                        <span className="text-[10px] font-bold text-stone-500">
                          {m.sender_name}
                        </span>
                      </div>
                    )}

                    {m.image_expired ? (
                      <div
                        className={`flex items-center gap-1.5 rounded-xl px-2.5 py-2 text-[11px] ${
                          mine
                            ? 'bg-orange-700/60 text-orange-100'
                            : 'bg-stone-100 text-stone-500 dark:bg-stone-700/60 dark:text-stone-300'
                        }`}
                      >
                        <IconImage size={13} className="shrink-0 opacity-70" />
                        <span>{t('orders.chatPhotoExpired')}</span>
                      </div>
                    ) : hasImage ? (
                      <button
                        type="button"
                        onClick={() => {
                          const idx = chatImages.findIndex((img) => img.r2_key === m.id)
                          if (idx >= 0) setLightboxIndex(idx)
                        }}
                        className={`block cursor-pointer overflow-hidden rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/80 ${
                          hasText ? 'mb-1.5' : ''
                        }`}
                      >
                        <img
                          src={m.image_url!}
                          alt={t('orders.chatImageLabel')}
                          loading="lazy"
                          className="max-h-60 w-auto max-w-full rounded-xl object-cover transition hover:opacity-95"
                        />
                      </button>
                    ) : null}

                    {hasText && (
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
                    )}
                  </div>
                  {isStandalone && m.created_at > 0 && (
                    <span className="mt-0.5 px-1 text-[10px] text-stone-400 tabular-nums">
                      {formatClock(m.created_at, uiLang)}
                    </span>
                  )}
                </div>
              </div>
            )
          })
        )}
        <div ref={listEndRef} />
      </div>

      {chatReadOnly ? (
        <p
          className={
            isStandalone
              ? 'border-t border-stone-200/80 bg-white/90 px-4 py-3 text-center text-xs text-stone-400 dark:border-stone-800 dark:bg-stone-900'
              : 'mt-2 text-center text-[11px] text-stone-400'
          }
        >
          {t('orders.chatReadOnly')}
        </p>
      ) : (
        <div
          className={
            isStandalone
              ? 'space-y-2 border-t border-stone-200/80 bg-white px-3.5 pb-3 pt-2.5 dark:border-stone-800 dark:bg-stone-900'
              : 'mt-2 space-y-1.5'
          }
        >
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
                  className="inline-flex shrink-0 items-center gap-0.5 rounded-full bg-orange-100/80 px-1.5 py-0.5 text-[10px] font-bold text-orange-700 dark:bg-orange-500/20 dark:text-orange-300"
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
                  className="shrink-0 cursor-pointer whitespace-nowrap rounded-full border border-stone-200/90 bg-stone-50/90 px-3 py-1 text-[11.5px] font-semibold text-stone-700 transition hover:border-orange-300 hover:bg-orange-50 hover:text-orange-700 active:scale-[0.97] disabled:opacity-50 dark:border-stone-700 dark:bg-stone-800 dark:text-stone-200 dark:hover:border-orange-500/50 dark:hover:text-orange-300"
                >
                  {phrase}
                </button>
              ))}
            </div>
          )}

          {stagedPhoto && (
            <div className="flex items-center gap-2.5 rounded-2xl border border-stone-200/90 bg-stone-50/90 p-2 dark:border-stone-700 dark:bg-stone-800/80">
              <img
                src={stagedPhoto.previewUrl}
                alt={t('orders.chatPhotoPreview')}
                className="h-12 w-12 shrink-0 rounded-xl object-cover ring-1 ring-black/10"
              />
              <div className="min-w-0 flex-1">
                <p className="truncate text-xs font-semibold text-stone-800 dark:text-stone-100">
                  {t('orders.chatPhotoPreview')}
                </p>
                <p className="text-[11px] text-stone-500 dark:text-stone-400">
                  {t('orders.chatPhotoRetention')}
                </p>
              </div>
              <button
                type="button"
                onClick={clearStagedPhoto}
                disabled={chatBusy}
                aria-label={t('orders.chatPhotoRemove')}
                className="flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-full text-stone-500 transition hover:bg-stone-200/70 hover:text-stone-800 dark:text-stone-400 dark:hover:bg-stone-700"
              >
                <IconX size={15} />
              </button>
            </div>
          )}

          <form
            onSubmit={(e) => {
              e.preventDefault()
              void sendChat()
            }}
            className="flex items-center gap-2"
          >
            <input
              ref={fileInputRef}
              type="file"
              accept={MENU_IMAGE_ACCEPT}
              className="hidden"
              onChange={(e) => handlePickPhoto(e.target.files?.[0])}
            />
            <button
              type="button"
              disabled={chatBusy}
              onClick={() => fileInputRef.current?.click()}
              aria-label={t('orders.chatAttachPhoto')}
              title={t('orders.chatAttachPhoto')}
              className={
                isStandalone
                  ? 'inline-flex h-10 w-10 shrink-0 cursor-pointer items-center justify-center rounded-2xl border border-stone-200 bg-stone-50 text-stone-600 transition hover:border-orange-300 hover:bg-orange-50 hover:text-orange-600 active:scale-95 disabled:opacity-45 dark:border-stone-700 dark:bg-stone-800 dark:text-stone-300'
                  : 'inline-flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-xl border border-stone-300 bg-white text-stone-600 transition hover:border-sky-400 hover:bg-sky-50 hover:text-sky-600 disabled:opacity-45'
              }
            >
              <IconImage size={isStandalone ? 17 : 15} />
            </button>
            <input
              value={chatInput}
              onChange={(e) => setChatInput(e.target.value)}
              maxLength={1000}
              placeholder={t('orders.chatPlaceholder')}
              className={
                isStandalone
                  ? 'min-w-0 flex-1 rounded-2xl border border-stone-300 bg-stone-50/70 px-3.5 py-2 text-base sm:text-sm text-stone-900 placeholder:text-stone-400 focus:border-orange-500 focus:bg-white focus:outline-none dark:border-stone-700 dark:bg-stone-800 dark:text-stone-100'
                  : 'min-w-0 flex-1 rounded-xl border border-stone-300 bg-white px-3 py-1.5 text-base sm:text-xs focus:border-sky-500 focus:outline-none'
              }
            />
            <button
              type="submit"
              disabled={!canSend}
              aria-label={t('orders.chatSend')}
              className={
                isStandalone
                  ? 'inline-flex h-10 shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-2xl bg-orange-600 px-4 text-xs font-bold text-white shadow-xs transition hover:bg-orange-700 active:scale-95 disabled:opacity-45'
                  : 'inline-flex h-8 shrink-0 cursor-pointer items-center gap-1 whitespace-nowrap rounded-xl bg-sky-600 px-3 text-xs font-semibold text-white transition hover:bg-sky-700 disabled:opacity-50'
              }
            >
              {chatBusy ? (
                <IconLoader size={13} className="animate-spin" />
              ) : (
                <IconSend size={13} />
              )}
              {t('orders.chatSend')}
            </button>
          </form>
        </div>
      )}

      {lightboxIndex !== null && chatImages.length > 0 && (
        <ImageLightbox
          images={chatImages}
          index={lightboxIndex}
          onClose={() => setLightboxIndex(null)}
          onChangeIndex={(next) => setLightboxIndex(next)}
        />
      )}
    </div>
  )
}
