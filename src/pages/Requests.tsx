import { useCallback, useEffect, useState } from 'react'
import { useSearchParams } from 'react-router'
import { useTranslation } from 'react-i18next'

import { api, ApiError } from '../lib/api.ts'
import { useSession } from '../lib/auth-client.ts'
import { useRealtime } from '../lib/use-realtime.ts'

type PrivateRequest = {
  id: string
  from_user_id: string
  to_user_id: string
  kind: 'ask_buy' | 'offer_run'
  body: string
  post_id: string | null
  fee_offered: number | null
  status: 'pending' | 'accepted' | 'declined' | 'cancelled' | 'expired'
  created_at: number
  expires_at: number
  responded_at: number | null
  from_name?: string
  to_name?: string
}

function fmtTime(ms: number, lang: string): string {
  return new Date(ms).toLocaleString(lang === 'en' ? 'en-US' : 'zh-TW', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  })
}

/** Compose form for a new private request (recipient pre-filled from ?to). */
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
    <form onSubmit={submit} className="rounded-lg border border-stone-200 bg-white p-4">
      <h2 className="text-sm font-semibold">{t('compose.title')}</h2>
      {presetToName && (
        <p className="mt-1 text-xs text-stone-500">
          {t('compose.to', { name: presetToName })}
        </p>
      )}
      <div className="mt-2 flex gap-2">
        {(['ask_buy', 'offer_run'] as const).map((k) => (
          <button
            key={k}
            type="button"
            onClick={() => setKind(k)}
            className={
              kind === k
                ? 'cursor-pointer rounded-md bg-orange-600 px-3 py-1.5 text-sm font-semibold text-white'
                : 'cursor-pointer rounded-md border border-stone-300 bg-white px-3 py-1.5 text-sm hover:bg-stone-50'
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
          className="mt-2 w-full rounded-md border border-stone-300 bg-white px-3 py-2 text-sm"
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
        className="mt-2 w-full rounded-md border border-stone-300 bg-white px-3 py-2 text-sm"
      />
      {kind === 'ask_buy' && (
        <label className="mt-2 flex items-center gap-2 text-sm">
          <span className="text-stone-600">{t('compose.feeLabel')}</span>
          <input
            type="number"
            min={0}
            max={500}
            value={fee}
            onChange={(e) => setFee(e.target.value)}
            placeholder="0"
            className="w-20 rounded-md border border-stone-300 bg-white px-2 py-1"
          />
        </label>
      )}
      <div className="mt-3 flex items-center gap-3">
        <button
          type="submit"
          disabled={busy}
          className="cursor-pointer rounded-md bg-orange-600 px-4 py-2 text-sm font-semibold text-white hover:bg-orange-700 disabled:opacity-50"
        >
          {t('compose.submit')}
        </button>
        <span className="text-xs text-stone-400">
          {session?.user ? '' : t('compose.needLogin')}
        </span>
      </div>
      {error && (
        <p role="alert" className="mt-2 text-sm text-red-700">
          {error}
        </p>
      )}
    </form>
  )
}

const STATUS_STYLE: Record<string, string> = {
  pending: 'bg-amber-100 text-amber-800',
  accepted: 'bg-emerald-100 text-emerald-800',
  declined: 'bg-stone-200 text-stone-500',
  cancelled: 'bg-stone-200 text-stone-500',
  expired: 'bg-stone-100 text-stone-400',
}

/** One request card with role-aware actions. */
function RequestCard({
  req,
  inbox,
  onChanged,
}: {
  req: PrivateRequest
  inbox: boolean
  onChanged: () => void
}) {
  const { t, i18n } = useTranslation('requests')
  const [busy, setBusy] = useState(false)
  const lang = i18n.language
  const otherName = inbox ? req.from_name : req.to_name

  async function act(action: 'accept' | 'decline' | 'cancel') {
    setBusy(true)
    try {
      await api(`/api/private-requests/${req.id}/${action}`, { method: 'POST' })
      onChanged()
    } catch {
      /* stale or already responded — the list refresh shows truth */
    } finally {
      setBusy(false)
    }
  }

  return (
    <article className="rounded-lg border border-stone-200 bg-white p-4">
      <header className="flex flex-wrap items-center gap-2 text-xs">
        <span
          className={
            req.kind === 'offer_run'
              ? 'rounded bg-orange-100 px-2 py-0.5 font-semibold text-orange-800'
              : 'rounded bg-sky-100 px-2 py-0.5 font-semibold text-sky-800'
          }
        >
          {t(`kind.${req.kind}`)}
        </span>
        <span className="font-medium">
          {inbox ? t('card.from', { name: otherName ?? '?' }) : t('card.to', { name: otherName ?? '?' })}
        </span>
        {req.fee_offered != null && (
          <span className="rounded bg-emerald-100 px-1.5 py-0.5 text-emerald-800">
            {t('card.fee', { fee: req.fee_offered })}
          </span>
        )}
        <span
          className={`ml-auto rounded px-2 py-0.5 font-medium ${STATUS_STYLE[req.status] ?? ''}`}
        >
          {t(`status.${req.status}`)}
        </span>
      </header>
      <p className="mt-2 whitespace-pre-wrap text-sm">{req.body}</p>
      <p className="mt-2 text-xs text-stone-400">
        {fmtTime(req.created_at, lang)}
        {req.status === 'pending' && ` · ${t('card.expires', { time: fmtTime(req.expires_at, lang) })}`}
      </p>
      {req.status === 'pending' && (
        <footer className="mt-3 flex flex-wrap gap-2">
          {inbox ? (
            <>
              <button
                onClick={() => void act('accept')}
                disabled={busy}
                className="cursor-pointer rounded-md bg-emerald-600 px-3 py-1.5 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
              >
                {t('actions.accept')}
              </button>
              <button
                onClick={() => void act('decline')}
                disabled={busy}
                className="cursor-pointer rounded-md border border-stone-300 bg-white px-3 py-1.5 text-sm text-stone-600 hover:bg-stone-50 disabled:opacity-50"
              >
                {t('actions.decline')}
              </button>
            </>
          ) : (
            <button
              onClick={() => void act('cancel')}
              disabled={busy}
              className="cursor-pointer rounded-md border border-stone-300 bg-white px-3 py-1.5 text-sm text-stone-600 hover:bg-stone-50 disabled:opacity-50"
            >
              {t('actions.cancel')}
            </button>
          )}
        </footer>
      )}
      {req.status === 'accepted' && (
        <p className="mt-2 rounded bg-emerald-50 px-2 py-1 text-xs text-emerald-800">
          {t('card.acceptedNote')}
        </p>
      )}
    </article>
  )
}

/** 私人請求 page: received / sent tabs + compose. */
export function RequestsPage() {
  const { t } = useTranslation('requests')
  const { data: session } = useSession()
  const [params, setParams] = useSearchParams()
  const [tab, setTab] = useState<'inbox' | 'sent'>('inbox')
  const [inbox, setInbox] = useState<PrivateRequest[]>([])
  const [sent, setSent] = useState<PrivateRequest[]>([])
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading')
  const [composing, setComposing] = useState(params.get('to') != null)

  const presetTo = params.get('to') ?? ''
  const presetToName = params.get('toName') ?? ''
  const presetPost = params.get('post')

  const load = useCallback(async () => {
    try {
      const [i, s] = await Promise.all([
        api<{ requests: PrivateRequest[] }>('/api/private-requests/inbox'),
        api<{ requests: PrivateRequest[] }>('/api/private-requests/sent'),
      ])
      setInbox(i.requests)
      setSent(s.requests)
      setState('ready')
    } catch {
      setState('error')
    }
  }, [])

  useEffect(() => {
    if (!session?.user) return
    void load()
    const id = setInterval(() => void load(), 45_000)
    return () => clearInterval(id)
  }, [session?.user, load])

  // R3 Phase 3: realtime signals refresh the inbox/sent lists immediately.
  useRealtime(() => {
    void load()
  })

  if (!session?.user) return null

  const pendingCount = inbox.filter((r) => r.status === 'pending').length
  const list = tab === 'inbox' ? inbox : sent

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <h1 className="text-xl font-bold">{t('title')}</h1>
        <button
          onClick={() => {
            setComposing((v) => !v)
            if (!composing) {
              // opening compose clears the prefill so the user can pick anyone
              setParams({}, { replace: true })
            }
          }}
          className="ml-auto cursor-pointer rounded-md bg-orange-600 px-3 py-1.5 text-sm font-semibold text-white hover:bg-orange-700"
        >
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
            void load()
          }}
        />
      )}

      <div className="flex gap-2" role="tablist">
        <button
          role="tab"
          aria-selected={tab === 'inbox'}
          onClick={() => setTab('inbox')}
          className={
            tab === 'inbox'
              ? 'cursor-pointer rounded-md bg-stone-800 px-3 py-1.5 text-sm font-semibold text-white'
              : 'cursor-pointer rounded-md border border-stone-300 bg-white px-3 py-1.5 text-sm text-stone-600 hover:bg-stone-100'
          }
        >
          {t('tabs.inbox')}
          {pendingCount > 0 && (
            <span className="ml-1 rounded-full bg-orange-600 px-1.5 text-xs text-white">
              {pendingCount}
            </span>
          )}
        </button>
        <button
          role="tab"
          aria-selected={tab === 'sent'}
          onClick={() => setTab('sent')}
          className={
            tab === 'sent'
              ? 'cursor-pointer rounded-md bg-stone-800 px-3 py-1.5 text-sm font-semibold text-white'
              : 'cursor-pointer rounded-md border border-stone-300 bg-white px-3 py-1.5 text-sm text-stone-600 hover:bg-stone-100'
          }
        >
          {t('tabs.sent')}
        </button>
      </div>

      {state === 'loading' && (
        <div className="space-y-3" aria-busy="true">
          {[0, 1].map((i) => (
            <div key={i} className="h-24 animate-pulse rounded-lg border border-stone-200 bg-stone-100" />
          ))}
        </div>
      )}
      {state === 'error' && (
        <div className="rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-800">
          {t('loadError')}
        </div>
      )}
      {state === 'ready' && list.length === 0 && (
        <div className="rounded-lg border border-dashed border-stone-300 bg-white p-8 text-center">
          <p className="text-sm text-stone-500">
            {tab === 'inbox' ? t('empty.inbox') : t('empty.sent')}
          </p>
        </div>
      )}
      {state === 'ready' && list.length > 0 && (
        <div className="space-y-3">
          {list.map((r) => (
            <RequestCard key={r.id} req={r} inbox={tab === 'inbox'} onChanged={() => void load()} />
          ))}
        </div>
      )}
    </div>
  )
}
