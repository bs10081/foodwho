import { useMemo, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router'
import { useTranslation } from 'react-i18next'

import { api } from '../lib/api.ts'
import { useSession } from '../lib/auth-client.ts'
import { invalidateCache, useCachedQuery } from '../lib/cache.ts'
import { tgHapticSelection } from '../lib/telegram.ts'
import { formatRelative } from '../lib/time.ts'
import { setAutoTranslate, useAutoTranslate } from '../lib/translate.ts'
import { useRealtime } from '../lib/use-realtime.ts'
import { OrderChatPanel } from '../components/OrderChatPanel.tsx'
import { OrderShareInfoCard } from '../components/OrderShareInfoCard.tsx'
import { UserAvatar } from '../components/UserAvatar.tsx'
import {
  IconArrowLeft,
  IconLanguages,
  IconMessage,
  IconReceipt,
  IconWallet,
} from '../components/Icons.tsx'

export type ChatInboxThread = {
  orderId: string
  conversationId: string | null
  myRole: 'buyer' | 'runner'
  counterpartyId: string
  counterpartyName: string
  counterpartyAvatarUrl?: string | null
  storeName: string | null
  itemText: string | null
  qty: number
  postId: string | null
  postBody: string
  orderStatus: string
  readOnly: boolean
  lastMessage: string | null
  lastMessageHasImage?: boolean
  lastMessageSenderId: string | null
  lastMessageAt: number | null
  unreadCount: number
  updatedAt: number
}

export type ChatInboxResponse = {
  threads: ChatInboxThread[]
  totalUnread: number
}

const fetchChatInbox = () => api<ChatInboxResponse>('/api/chat/inbox')
const EMPTY_THREADS: ChatInboxThread[] = []

const STATUS_DOT: Record<string, string> = {
  requested: 'bg-amber-400',
  accepted: 'bg-sky-500',
  buying: 'bg-orange-500',
  bought: 'bg-emerald-500',
  at_pickup: 'bg-emerald-600',
  picked_up: 'bg-teal-500',
  settled: 'bg-stone-400',
  cancelled: 'bg-stone-300',
  expired: 'bg-stone-300',
}

/**
 * v0.7 Standalone Chat Inbox & Room (Option A: Order 1-on-1 conversations).
 * Designed for calm simplicity:
 * - Desktop: clean 2-column inbox + full-height room
 * - Mobile / Telegram Mini App: clean inbox list -> focused full-screen room
 * - Collapsible Payment/Contact drawer keeps the conversation clutter-free.
 */
export function ChatPage() {
  const { orderId: paramOrderId } = useParams<{ orderId?: string }>()
  const navigate = useNavigate()
  const { t, i18n } = useTranslation(['common', 'feed', 'settings'])
  const { data: session } = useSession()
  const autoTranslate = useAutoTranslate()
  const uiLang = i18n.language

  const [tab, setTab] = useState<'active' | 'archive'>('active')
  const [now] = useState(() => Date.now())
  const [shareDrawerOrderId, setShareDrawerOrderId] = useState<string | null>(null)
  const shareDrawerOpen = Boolean(paramOrderId && shareDrawerOrderId === paramOrderId)

  const q = useCachedQuery<ChatInboxResponse>('/api/chat/inbox', fetchChatInbox, {
    ttlMs: 5_000,
    pollMs: 45_000,
  })

  useRealtime((ev) => {
    if (ev.scope === 'message' || ev.scope === 'order' || ev.reason === 'reconnect') {
      void q.refresh()
    }
  })

  const threads = q.data?.threads ?? EMPTY_THREADS
  const activeThreads = useMemo(() => threads.filter((x) => !x.readOnly), [threads])
  const archiveThreads = useMemo(() => threads.filter((x) => x.readOnly), [threads])
  const visibleThreads = tab === 'active' ? activeThreads : archiveThreads

  const selectedThread = useMemo(() => {
    if (paramOrderId) {
      return threads.find((x) => x.orderId === paramOrderId) ?? null
    }
    return null
  }, [paramOrderId, threads])

  if (!session?.user) return null
  const currentUserId = session.user.id

  const handleRead = () => {
    invalidateCache('/api/chat/inbox')
    invalidateCache('/api/orders/mine')
    void q.refresh()
  }

  const showMobileRoom = Boolean(paramOrderId)

  return (
    <div className="mx-auto w-full max-w-5xl animate-fw-fade-up">
      <div className="grid w-full grid-cols-1 overflow-clip rounded-3xl border border-stone-200/80 bg-white shadow-xs dark:border-stone-800 dark:bg-stone-900 md:h-[calc(100dvh-112px)] md:grid-cols-[260px_minmax(0,1fr)] lg:grid-cols-[288px_minmax(0,1fr)]">
        {/* Left pane: Inbox list (hidden on mobile when viewing a specific room) */}
        <aside
          className={`flex min-h-0 min-w-0 flex-col overflow-hidden border-stone-200/80 dark:border-stone-800 md:border-r ${
            showMobileRoom ? 'hidden md:flex' : 'flex min-h-[65dvh] md:min-h-0'
          }`}
        >
          <div className="flex min-w-0 items-center justify-between gap-2 border-b border-stone-100 px-3.5 py-3 dark:border-stone-800">
            <div className="flex min-w-0 items-center gap-2">
              <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-orange-50 text-orange-600 dark:bg-orange-500/15 dark:text-orange-400">
                <IconMessage size={16} />
              </span>
              <h1 className="truncate text-sm font-extrabold tracking-tight text-stone-900 dark:text-stone-50">
                {t('common:chatPage.title')}
              </h1>
            </div>

            <div className="inline-flex shrink-0 rounded-xl bg-stone-100 p-0.5 text-[11px] font-bold dark:bg-stone-800">
              <button
                type="button"
                onClick={() => {
                  tgHapticSelection()
                  setTab('active')
                }}
                className={`cursor-pointer rounded-lg px-2.5 py-1 transition ${
                  tab === 'active'
                    ? 'bg-white text-stone-900 shadow-2xs dark:bg-stone-700 dark:text-stone-50'
                    : 'text-stone-500 hover:text-stone-800 dark:text-stone-400'
                }`}
              >
                {t('common:chatPage.tabActive')}
                {activeThreads.length > 0 && (
                  <span className="ml-1 opacity-70 tabular-nums">{activeThreads.length}</span>
                )}
              </button>
              <button
                type="button"
                onClick={() => {
                  tgHapticSelection()
                  setTab('archive')
                }}
                className={`cursor-pointer rounded-lg px-2.5 py-1 transition ${
                  tab === 'archive'
                    ? 'bg-white text-stone-900 shadow-2xs dark:bg-stone-700 dark:text-stone-50'
                    : 'text-stone-500 hover:text-stone-800 dark:text-stone-400'
                }`}
              >
                {t('common:chatPage.tabArchive')}
              </button>
            </div>
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto divide-y divide-stone-100 dark:divide-stone-800/80">
            {q.status === 'loading' && threads.length === 0 ? (
              <div className="space-y-3 p-4">
                {[0, 1, 2].map((i) => (
                  <div key={i} className="flex items-center gap-3">
                    <div className="h-10 w-10 rounded-full fw-skeleton" />
                    <div className="flex-1 space-y-1.5">
                      <div className="h-3.5 w-28 rounded fw-skeleton" />
                      <div className="h-3 w-44 rounded fw-skeleton" />
                    </div>
                  </div>
                ))}
              </div>
            ) : visibleThreads.length === 0 ? (
              <div className="px-6 py-14 text-center">
                <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-2xl bg-stone-100 text-stone-400 dark:bg-stone-800">
                  <IconMessage size={20} />
                </div>
                <p className="mt-3 text-xs leading-relaxed text-stone-500 dark:text-stone-400">
                  {tab === 'active'
                    ? t('common:chatPage.emptyActive')
                    : t('common:chatPage.emptyArchive')}
                </p>
              </div>
            ) : (
              visibleThreads.map((th) => {
                const active = paramOrderId === th.orderId
                const label = th.storeName || th.postBody
                const statusLabel = t(`feed:orders.status.${th.orderStatus}`, {
                  defaultValue: th.orderStatus,
                })
                return (
                  <button
                    key={th.orderId}
                    type="button"
                    onClick={() => {
                      tgHapticSelection()
                      navigate(`/chat/${th.orderId}`)
                    }}
                    className={`flex w-full min-w-0 cursor-pointer items-center gap-2.5 px-3.5 py-3 text-left transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-orange-400/70 ${
                      active
                        ? 'bg-orange-50/85 dark:bg-orange-500/12'
                        : 'hover:bg-stone-50 dark:hover:bg-stone-800/60'
                    }`}
                  >
                    <div className="relative shrink-0">
                      <UserAvatar
                        name={th.counterpartyName}
                        avatarUrl={th.counterpartyAvatarUrl}
                        size="lg"
                      />
                      <span
                        className={`absolute -bottom-0.5 -right-0.5 h-3 w-3 rounded-full ring-2 ring-white dark:ring-stone-900 ${
                          STATUS_DOT[th.orderStatus] ?? 'bg-stone-400'
                        }`}
                      />
                    </div>

                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate text-sm font-bold text-stone-900 dark:text-stone-100">
                          {th.counterpartyName}
                        </span>
                        <span className="shrink-0 text-[10.5px] text-stone-400 tabular-nums">
                          {formatRelative(th.updatedAt, now, uiLang)}
                        </span>
                      </div>
                      <div className="mt-0.5 flex items-center gap-1.5 text-[11px] text-stone-500 dark:text-stone-400">
                        <span className="truncate font-medium">
                          {label}
                          {th.itemText ? ` · ${th.itemText}` : ''}
                        </span>
                        <span className="shrink-0 rounded bg-stone-100 px-1.5 py-0.2 text-[10px] font-semibold text-stone-600 dark:bg-stone-800 dark:text-stone-300">
                          {statusLabel}
                        </span>
                      </div>
                      <div className="mt-0.5 flex items-center justify-between gap-2">
                        <p
                          className={`truncate text-xs ${
                            th.unreadCount > 0
                              ? 'font-bold text-stone-900 dark:text-stone-100'
                              : 'text-stone-500 dark:text-stone-400'
                          }`}
                        >
                          {th.lastMessage || th.lastMessageHasImage
                            ? `${th.lastMessageSenderId === currentUserId ? t('common:chatPage.mePrefix') : ''}${
                                th.lastMessageHasImage
                                  ? `${t('common:chatPage.imagePreview')}${th.lastMessage ? ` ${th.lastMessage}` : ''}`
                                  : th.lastMessage
                              }`
                            : t('common:chatPage.noMessagesYet')}
                        </p>
                        {th.unreadCount > 0 && (
                          <span className="inline-flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full bg-orange-600 px-1.5 text-[10.5px] font-extrabold text-white tabular-nums">
                            {th.unreadCount > 9 ? '9+' : th.unreadCount}
                          </span>
                        )}
                      </div>
                    </div>
                  </button>
                )
              })
            )}
          </div>
        </aside>

        {/* Right pane: Focused conversation room */}
        <section
          className={`flex min-h-0 min-w-0 flex-col overflow-hidden ${
            showMobileRoom ? 'flex h-[calc(100dvh-138px)] md:h-auto' : 'hidden md:flex'
          }`}
        >
          {paramOrderId && selectedThread ? (
            <>
              {/* Calm slim conversation header */}
              <header className="flex min-w-0 items-center gap-2.5 border-b border-stone-200/80 bg-white px-3.5 py-3 dark:border-stone-800 dark:bg-stone-900">
                <Link
                  to="/chat"
                  aria-label={t('common:chatPage.backInbox')}
                  className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-stone-600 transition hover:bg-stone-100 dark:text-stone-300 dark:hover:bg-stone-800 md:hidden"
                >
                  <IconArrowLeft size={17} />
                </Link>
                <UserAvatar
                  name={selectedThread.counterpartyName}
                  avatarUrl={selectedThread.counterpartyAvatarUrl}
                  size="md"
                  className="h-9 w-9"
                />
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5">
                    <h2 className="truncate text-sm font-extrabold text-stone-900 dark:text-stone-50">
                      {selectedThread.counterpartyName}
                    </h2>
                    <span className="shrink-0 rounded-full bg-stone-100 px-2 py-0.5 text-[10px] font-bold text-stone-600 dark:bg-stone-800 dark:text-stone-300">
                      {t(`feed:orders.status.${selectedThread.orderStatus}`, {
                        defaultValue: selectedThread.orderStatus,
                      })}
                    </span>
                  </div>
                  <p className="truncate text-[11px] text-stone-500 dark:text-stone-400">
                    {selectedThread.storeName || selectedThread.postBody}
                    {selectedThread.itemText ? ` · ${selectedThread.itemText} ×${selectedThread.qty}` : ''}
                  </p>
                </div>

                <div className="flex shrink-0 items-center gap-1">
                  <button
                    type="button"
                    onClick={() => void setAutoTranslate(!autoTranslate, true)}
                    title={
                      autoTranslate
                        ? t('common:translate.chatAutoOn')
                        : t('common:translate.chatAutoOff')
                    }
                    className={`flex h-8 w-8 cursor-pointer items-center justify-center rounded-xl border transition ${
                      autoTranslate
                        ? 'border-sky-500 bg-sky-600 text-white'
                        : 'border-stone-200 bg-white text-stone-600 hover:bg-stone-50 dark:border-stone-700 dark:bg-stone-800 dark:text-stone-300'
                    }`}
                  >
                    <IconLanguages size={14} />
                  </button>
                  {selectedThread.orderStatus !== 'cancelled' &&
                    selectedThread.orderStatus !== 'expired' && (
                      <button
                        type="button"
                        onClick={() =>
                          setShareDrawerOrderId((prev) =>
                            prev === selectedThread.orderId ? null : selectedThread.orderId,
                          )
                        }
                        className={`inline-flex cursor-pointer items-center gap-1 rounded-xl border px-2.5 py-1.5 text-[11px] font-bold transition ${
                          shareDrawerOpen
                            ? 'border-emerald-300 bg-emerald-50 text-emerald-800 dark:border-emerald-500/40 dark:bg-emerald-500/15 dark:text-emerald-300'
                            : 'border-stone-200 bg-white text-stone-700 hover:bg-stone-50 dark:border-stone-700 dark:bg-stone-800 dark:text-stone-200'
                        }`}
                      >
                        <IconWallet size={13} />
                        <span className="hidden sm:inline">
                          {t('settings:contactPayment.orderCard.drawerBtn')}
                        </span>
                      </button>
                    )}
                  <Link
                    to={`/orders?order=${encodeURIComponent(selectedThread.orderId)}`}
                    className="inline-flex items-center gap-1 rounded-xl border border-stone-200 bg-white px-2.5 py-1.5 text-[11px] font-semibold text-stone-700 transition hover:bg-stone-50 dark:border-stone-700 dark:bg-stone-800 dark:text-stone-200"
                  >
                    <IconReceipt size={13} />
                    <span className="hidden sm:inline">{t('common:chatPage.viewOrder')}</span>
                  </Link>
                </div>
              </header>

              {/* On-demand collapsible Payment & Contact sharing drawer */}
              {shareDrawerOpen && (
                <div className="border-b border-stone-200/80 bg-stone-50/80 px-3.5 py-3 dark:border-stone-800 dark:bg-stone-900/80">
                  <OrderShareInfoCard compact orderId={selectedThread.orderId} />
                </div>
              )}

              <OrderChatPanel
                key={selectedThread.orderId}
                orderId={selectedThread.orderId}
                counterpartyName={selectedThread.counterpartyName}
                currentUserId={currentUserId}
                variant="standalone"
                onRead={handleRead}
              />
            </>
          ) : paramOrderId && q.status !== 'loading' ? (
            <div className="flex flex-1 flex-col items-center justify-center px-6 text-center">
              <p className="text-sm font-semibold text-stone-500">
                {t('common:chatPage.emptyActive')}
              </p>
              <Link
                to="/chat"
                className="mt-3 rounded-xl bg-stone-900 px-4 py-2 text-xs font-bold text-white"
              >
                {t('common:chatPage.backInbox')}
              </Link>
            </div>
          ) : (
            <div className="flex flex-1 flex-col items-center justify-center px-6 text-center">
              <span className="flex h-14 w-14 items-center justify-center rounded-3xl bg-orange-50 text-orange-500 dark:bg-orange-500/15 dark:text-orange-400">
                <IconMessage size={26} />
              </span>
              <p className="mt-3 text-sm font-semibold text-stone-600 dark:text-stone-300">
                {t('common:chatPage.selectThreadHint')}
              </p>
            </div>
          )}
        </section>
      </div>
    </div>
  )
}
