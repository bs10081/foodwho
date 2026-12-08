import { useEffect, useRef, useState } from 'react'
import { Link, useLocation, useSearchParams } from 'react-router'
import { useTranslation } from 'react-i18next'

import { api, ApiError } from '../lib/api.ts'
import { useSession } from '../lib/auth-client.ts'
import { useCachedQuery } from '../lib/cache.ts'
import { useRealtime } from '../lib/use-realtime.ts'
import { avatarInitial, avatarTone, formatDateTime } from '../lib/time.ts'
import { useToast } from '../lib/toast-context.ts'
import { TranslateText } from '../components/TranslateText.tsx'
import type { TranslateApiResponse } from '../lib/translate.ts'
import { IconCheck, IconMessage, IconPlus, IconSend, IconX } from '../components/Icons.tsx'

type PrivateRequest = {
  id: string
  from_user_id: string
  to_user_id: string
  kind: 'ask_buy' | 'offer_run'
  body: string
  post_id: string | null
  order_id?: string | null
  fee_offered: number | null
  status: 'pending' | 'accepted' | 'declined' | 'cancelled' | 'expired'
  created_at: number
  expires_at: number
  responded_at: number | null
  from_name?: string
  to_name?: string
}

function ComposeForm({
  presetTo,
  presetToName,
  presetPost,
  onDone,
}: {
  presetTo: string
  presetToName: string
  presetPost: string | null
  onDone: () => void
}) {
  const { t } = useTranslation('requests')
  const { data: session } = useSession()
  const { toast } = useToast()
  const [to, setTo] = useState(presetTo)
  const [kind, setKind] = useState<'ask_buy' | 'offer_run'>('ask_buy')
  const [body, setBody] = useState('')
  const [fee, setFee] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    if (!to.trim()) {
      setError(t('compose.needRecipient'))
      return
    }
    setBusy(true)
    setError(null)
    try {
      await api('/api/private-requests', {
        method: 'POST',
        body: {
          toUserId: to.trim(),
          kind,
          body,
          postId: presetPost,
          feeOffered:
            kind === 'ask_buy' && fee !== ''
              ? Math.min(500, Math.max(0, Math.floor(Number(fee)) || 0))
              : null,
        },
      })
      setBody('')
      setFee('')
      toast(t('compose.sentToast'))
      onDone()
    } catch (err) {
      if (err instanceof ApiError) {
        if (err.status === 429) setError(t('compose.rateLimited'))
        else if (err.status === 409) setError(t('compose.duplicate'))
        else if (err.status === 403) setError(t('compose.blocked'))
        else if (err.status === 404) setError(t('compose.userNotFound'))
        else setError(t('compose.failed'))
      } else {
        setError(t('compose.failed'))
      }
    } finally {
      setBusy(false)
    }
  }

  return (
    <form
      onSubmit={submit}
      className="animate-fw-fade-up rounded-2xl border border-stone-200/90 bg-white p-5 shadow-sm"
    >
      <h2 className="text-sm font-bold text-stone-900">{t('compose.title')}</h2>
      {presetToName && (
        <p className="mt-1 text-xs font-medium text-orange-700">
          {t('compose.to', { name: presetToName })}
        </p>
      )}
      <div className="mt-3 flex flex-wrap gap-2">
        {(['ask_buy', 'offer_run'] as const).map((k) => (
          <button
            key={k}
            type="button"
            onClick={() => setKind(k)}
            className={
              kind === k
                ? 'shrink-0 cursor-pointer whitespace-nowrap rounded-xl bg-orange-600 px-3.5 py-2 text-xs font-bold text-white shadow-xs'
                : 'shrink-0 cursor-pointer whitespace-nowrap rounded-xl border border-stone-200 bg-white px-3.5 py-2 text-xs font-semibold text-stone-600 hover:bg-stone-50'
            }
          >
            {t(`kind.${k}`)}
          </button>
        ))}
      </div>
      {!presetTo && (
        <input
          value={to}
          onChange={(e) => setTo(e.target.value)}
          placeholder={t('compose.recipientPlaceholder')}
          className="mt-3 w-full rounded-xl border border-stone-300 bg-white px-3.5 py-2 text-sm focus:border-orange-500 focus:outline-none"
        />
      )}
      <textarea
        value={body}
        required
        minLength={5}
        maxLength={500}
        rows={3}
        onChange={(e) => setBody(e.target.value)}
        placeholder={t('compose.bodyPlaceholder')}
        className="mt-3 w-full rounded-xl border border-stone-300 bg-white px-3.5 py-2.5 text-sm focus:border-orange-500 focus:outline-none focus:ring-2 focus:ring-orange-500/20"
      />
      {kind === 'ask_buy' && (
        <label className="mt-3 flex items-center gap-2 text-xs font-semibold text-stone-600">
          <span>{t('compose.feeLabel')}</span>
          <input
            type="number"
            min={0}
            max={500}
            value={fee}
            onChange={(e) => setFee(e.target.value)}
            placeholder="0"
            className="w-24 rounded-xl border border-stone-300 bg-white px-2.5 py-1.5 text-sm"
          />
        </label>
      )}
      <div className="mt-4 flex items-center gap-3">
        <button
          type="submit"
          disabled={busy}
          className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl bg-orange-600 px-4 py-2 text-xs font-bold text-white shadow-xs hover:bg-orange-700 disabled:opacity-50"
        >
          <IconSend size={13} />
          {t('compose.submit')}
        </button>
        {!session?.user && <span className="text-xs text-stone-400">{t('compose.needLogin')}</span>}
      </div>
      {error && (
        <p role="alert" className="mt-2.5 text-xs font-medium text-red-700">
          {error}
        </p>
      )}
    </form>
  )
}

const STATUS_STYLE: Record<string, string> = {
  pending: 'bg-amber-50 text-amber-800 ring-amber-200/80',
  accepted: 'bg-emerald-50 text-emerald-800 ring-emerald-200/80',
  declined: 'bg-stone-100 text-stone-500 ring-stone-200/80',
  cancelled: 'bg-stone-100 text-stone-500 ring-stone-200/80',
  expired: 'bg-stone-100 text-stone-400 ring-stone-200/80',
}

function RequestCard({
  req,
  inbox,
  isFocused = false,
  focusNonce = '',
  onChanged,
}: {
  req: PrivateRequest
  inbox: boolean
  isFocused?: boolean
  focusNonce?: string
  onChanged: () => void
}) {
  const { t, i18n } = useTranslation('requests')
  const [busy, setBusy] = useState(false)
  const cardRef = useRef<HTMLElement>(null)
  const lang = i18n.language
  const otherName = (inbox ? req.from_name : req.to_name) ?? '?'

  useEffect(() => {
    if (!isFocused) return
    const timer = setTimeout(() => {
      cardRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' })
    }, 90)
    return () => clearTimeout(timer)
  }, [isFocused, focusNonce])

  async function act(action: 'accept' | 'decline' | 'cancel') {
    setBusy(true)
    try {
      await api(`/api/private-requests/${req.id}/${action}`, { method: 'POST' })
      onChanged()
    } catch {
      /* list refresh shows latest state */
    } finally {
      setBusy(false)
    }
  }

  return (
    <article
      ref={cardRef}
      id={`req-${req.id}`}
      className={`rounded-2xl border bg-white p-4 shadow-[0_1px_2px_rgba(28,25,23,0.04)] transition ${
        isFocused
          ? 'animate-fw-focus-ring border-orange-400 ring-2 ring-orange-300/80'
          : 'border-stone-200/80'
      }`}
    >
      <header className="flex flex-wrap items-center gap-2 text-xs">
        <span
          className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[11px] font-bold ${avatarTone(otherName)}`}
        >
          {avatarInitial(otherName)}
        </span>
        <span
          className={
            req.kind === 'offer_run'
              ? 'shrink-0 whitespace-nowrap rounded-full bg-orange-100 px-2.5 py-0.5 font-bold text-orange-800'
              : 'shrink-0 whitespace-nowrap rounded-full bg-sky-100 px-2.5 py-0.5 font-bold text-sky-800'
          }
        >
          {t(`kind.${req.kind}`)}
        </span>
        <span className="min-w-0 break-words font-semibold text-stone-800">
          {inbox ? t('card.from', { name: otherName }) : t('card.to', { name: otherName })}
        </span>
        {req.fee_offered != null && (
          <span className="shrink-0 whitespace-nowrap rounded-full bg-emerald-50 px-2 py-0.5 font-bold text-emerald-700 tabular-nums">
            {t('card.fee', { fee: req.fee_offered })}
          </span>
        )}
        <span
          className={`ml-auto shrink-0 whitespace-nowrap rounded-full px-2.5 py-0.5 font-semibold ring-1 ring-inset ${STATUS_STYLE[req.status] ?? ''}`}
        >
          {t(`status.${req.status}`)}
        </span>
      </header>
      <TranslateText
        text={req.body}
        cacheKey={`private-request:${req.id}`}
        targetLang={lang}
        variant="request"
        className="mt-3"
        textClassName="whitespace-pre-wrap break-words text-sm leading-relaxed text-stone-800"
        fetcher={(target) =>
          api<TranslateApiResponse>(`/api/private-requests/${req.id}/translate`, {
            method: 'POST',
            body: { lang: target },
          })
        }
      />
      <p className="mt-2 text-xs text-stone-400 tabular-nums">
        {formatDateTime(req.created_at, lang)}
        {req.status === 'pending' &&
          ` · ${t('card.expires', { time: formatDateTime(req.expires_at, lang) })}`}
      </p>
      {req.status === 'pending' && (
        <footer className="mt-3 flex flex-wrap gap-2 border-t border-stone-100 pt-3">
          {inbox ? (
            <>
              <button
                type="button"
                onClick={() => void act('accept')}
                disabled={busy}
                className="inline-flex cursor-pointer items-center gap-1 rounded-xl bg-emerald-600 px-3.5 py-1.5 text-xs font-bold text-white shadow-xs hover:bg-emerald-700 disabled:opacity-50"
              >
                <IconCheck size={13} />
                {t('actions.accept')}
              </button>
              <button
                type="button"
                onClick={() => void act('decline')}
                disabled={busy}
                className="cursor-pointer rounded-xl border border-stone-200 bg-white px-3.5 py-1.5 text-xs font-semibold text-stone-600 hover:bg-stone-50 disabled:opacity-50"
              >
                {t('actions.decline')}
              </button>
            </>
          ) : (
            <button
              type="button"
              onClick={() => void act('cancel')}
              disabled={busy}
              className="cursor-pointer rounded-xl border border-stone-200 bg-white px-3.5 py-1.5 text-xs font-semibold text-stone-600 hover:bg-stone-50 disabled:opacity-50"
            >
              {t('actions.cancel')}
            </button>
          )}
        </footer>
      )}
      {req.status === 'accepted' && (
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-xl bg-emerald-50 px-3 py-2 text-xs font-medium text-emerald-800">
          <span>{t('card.acceptedNote')}</span>
          <Link
            to={req.order_id ? `/orders?chat=${encodeURIComponent(req.order_id)}` : '/orders'}
            className="inline-flex items-center gap-1 rounded-lg bg-emerald-700 px-2.5 py-1 text-[11px] font-bold text-white transition hover:bg-emerald-800"
          >
            <IconMessage size={12} />
            {t('card.openOrderChat')}
          </Link>
        </div>
      )}
    </article>
  )
}

const fetchPrivateRequests = async () => {
  const [i, s] = await Promise.all([
    api<{ requests: PrivateRequest[] }>('/api/private-requests/inbox'),
    api<{ requests: PrivateRequest[] }>('/api/private-requests/sent'),
  ])
  return { inbox: i.requests, sent: s.requests }
}

/** 私人請求 page: cached inbox/sent tabs + compose + realtime sync. */
export function RequestsPage() {
  const { t } = useTranslation('requests')
  const { data: session } = useSession()
  const location = useLocation()
  const [params, setParams] = useSearchParams()
  const focusReqId = params.get('req')
  const paramTab = params.get('tab') === 'sent' ? 'sent' : params.get('tab') === 'inbox' ? 'inbox' : null
  const focusScope = `${focusReqId ?? ''}:${paramTab ?? ''}:${params.get('n') ?? ''}:${location.key}`
  const [manualTabState, setManualTabState] = useState<{
    scope: string
    tab: 'inbox' | 'sent'
  } | null>(null)
  const [composing, setComposing] = useState(params.get('to') != null)

  const presetTo = params.get('to') ?? ''
  const presetToName = params.get('toName') ?? ''
  const presetPost = params.get('post')

  const q = useCachedQuery(
    session?.user ? `/api/private-requests:${session.user.id}` : null,
    fetchPrivateRequests,
    { ttlMs: 10_000, pollMs: 45_000 },
  )

  useRealtime((ev) => {
    if (ev.scope === 'private_request' || ev.reason === 'reconnect') {
      void q.refresh()
    }
  })

  if (!session?.user) return null

  const inbox = q.data?.inbox ?? []
  const sent = q.data?.sent ?? []
  const manualTab = manualTabState?.scope === focusScope ? manualTabState.tab : null
  const derivedTab: 'inbox' | 'sent' =
    manualTab ??
    (focusReqId && sent.some((r) => r.id === focusReqId) && !inbox.some((r) => r.id === focusReqId)
      ? 'sent'
      : paramTab ?? 'inbox')
  const tab = derivedTab
  const setTab = (next: 'inbox' | 'sent') => setManualTabState({ scope: focusScope, tab: next })
  const pendingCount = inbox.filter((r) => r.status === 'pending').length
  const list = tab === 'inbox' ? inbox : sent

  return (
    <div className="space-y-4 animate-fw-fade-up">
      <div className="flex flex-wrap items-center gap-2">
        <h1 className="text-xl font-extrabold tracking-tight text-stone-900">{t('title')}</h1>
        <button
          type="button"
          onClick={() => {
            setComposing((v) => !v)
            if (!composing) setParams({}, { replace: true })
          }}
          className="ml-auto inline-flex cursor-pointer items-center gap-1.5 rounded-xl bg-orange-600 px-3.5 py-2 text-xs font-bold text-white shadow-xs hover:bg-orange-700"
        >
          {composing ? <IconX size={14} /> : <IconPlus size={14} />}
          {composing ? t('actions.closeCompose') : t('actions.newRequest')}
        </button>
      </div>

      {composing && (
        <ComposeForm
          presetTo={presetTo}
          presetToName={presetToName}
          presetPost={presetPost}
          onDone={() => {
            setComposing(false)
            void q.refresh()
          }}
        />
      )}

      <div
        className="no-scrollbar inline-flex max-w-full overflow-x-auto rounded-2xl border border-stone-200/90 bg-stone-100/90 p-1"
        role="tablist"
      >
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'inbox'}
          onClick={() => setTab('inbox')}
          className={`inline-flex shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-xl px-4 py-2 text-xs font-bold transition ${
            tab === 'inbox'
              ? 'bg-white text-stone-900 shadow-xs'
              : 'text-stone-500 hover:text-stone-800'
          }`}
        >
          {t('tabs.inbox')}
          {pendingCount > 0 && (
            <span className="rounded-full bg-orange-600 px-1.5 py-0.5 text-[10px] text-white tabular-nums">
              {pendingCount}
            </span>
          )}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'sent'}
          onClick={() => setTab('sent')}
          className={`inline-flex shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-xl px-4 py-2 text-xs font-bold transition ${
            tab === 'sent'
              ? 'bg-white text-stone-900 shadow-xs'
              : 'text-stone-500 hover:text-stone-800'
          }`}
        >
          {t('tabs.sent')}
        </button>
      </div>

      {q.status === 'loading' && !q.data && (
        <div className="space-y-3" aria-busy="true">
          {[0, 1].map((i) => (
            <div key={i} className="h-28 rounded-2xl border border-stone-200/70 bg-white p-4">
              <div className="h-4 w-32 rounded-lg fw-skeleton" />
              <div className="mt-3 h-10 w-full rounded-xl fw-skeleton" />
            </div>
          ))}
        </div>
      )}
      {q.status === 'error' && !q.data && (
        <div className="rounded-2xl border border-red-200 bg-red-50 p-4 text-sm text-red-800">
          {t('loadError')}
        </div>
      )}
      {q.data && list.length === 0 && (
        <div className="rounded-3xl border border-dashed border-stone-300 bg-white/80 p-10 text-center">
          <p className="text-sm text-stone-500">
            {tab === 'inbox' ? t('empty.inbox') : t('empty.sent')}
          </p>
        </div>
      )}
      {q.data && list.length > 0 && (
        <div className="space-y-3">
          {list.map((r) => (
            <RequestCard
              key={r.id}
              req={r}
              inbox={tab === 'inbox'}
              isFocused={focusReqId === r.id}
              focusNonce={focusScope}
              onChanged={() => void q.refresh()}
            />
          ))}
        </div>
      )}
    </div>
  )
}
