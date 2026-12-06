import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Link } from 'react-router'

import { api, ApiError } from '../lib/api.ts'
import type { FeedPost, OrderSheet, PostDetail } from '../lib/feed-types.ts'

function fmtTime(ms: number | null, lang: string): string {
  if (ms == null) return ''
  return new Date(ms).toLocaleTimeString(lang === 'en' ? 'en-US' : 'zh-TW', {
    hour: '2-digit',
    minute: '2-digit',
  })
}

function sheetToText(sheet: OrderSheet, t: (k: string) => string): string {
  const out = [`${t('orderSheetTitle')}${sheet.store_name ? ` — ${sheet.store_name}` : ''}`]
  for (const l of sheet.lines) {
    out.push(`- ${l.item ?? t('unspecifiedItem')} x${l.qty}`)
    for (const b of l.buyers) {
      const note = b.note ? ` (${b.note})` : ''
      const price = b.price_est != null ? ` $${b.price_est}x${b.qty}` : ''
      out.push(`    ${b.user_name} x${b.qty}${note}${price}`)
    }
  }
  if (sheet.total != null) {
    out.push(`${t('totalLabel')}${sheet.partial ? ' ~' : ':'} $${sheet.total}`)
  }
  return out.join('\n')
}

const STATUS_STYLE: Record<string, string> = {
  open: 'bg-emerald-100 text-emerald-800',
  claimed: 'bg-sky-100 text-sky-800',
  closed: 'bg-stone-200 text-stone-600',
  cancelled: 'bg-stone-200 text-stone-500',
  expired: 'bg-amber-100 text-amber-800',
}

export function PostCard({
  post,
  currentUserId,
  signedIn = true,
  lang,
  onChanged,
}: {
  post: FeedPost
  currentUserId: string
  signedIn?: boolean
  lang: string
  onChanged: () => void
}) {
  const { t } = useTranslation('feed')
  const [detail, setDetail] = useState<PostDetail | null>(null)
  const [expanded, setExpanded] = useState(false)
  const [itemText, setItemText] = useState('')
  const [qty, setQty] = useState('1')
  const [priceEst, setPriceEst] = useState('')
  const [sheet, setSheet] = useState<OrderSheet | null>(null)
  const [copied, setCopied] = useState(false)
  const [claiming, setClaiming] = useState(false)
  const [claimError, setClaimError] = useState<string | null>(null)
  const [detailError, setDetailError] = useState(false)
  const [stale, setStale] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)
  const [reported, setReported] = useState(false)
  const [muted, setMuted] = useState(false)
  const [now, setNow] = useState(() => Date.now())
  const claimingRef = useRef(false)
  const isAuthor = post.author_id === currentUserId
  const joined = post.kind === 'offer' && post.mine > 0

  // R1.5 guardrail actions (report / block author). Both are safe to
  // repeat server-side; the UI hides the card after a block.
  async function reportPost() {
    try {
      await api('/api/guardrails/reports', {
        method: 'POST',
        body: { kind: 'post', targetId: post.id },
      })
      setReported(true)
    } catch {
      setActionError(t('actions.reportFailed'))
    }
  }
  async function blockAuthor() {
    if (!post.author_id) return
    try {
      await api('/api/guardrails/blocks', {
        method: 'POST',
        body: { userId: post.author_id },
      })
      setMuted(true)
    } catch {
      setActionError(t('actions.reportFailed'))
    }
  }

  const needsTranslation = post.lang !== lang
  const [translation, setTranslation] = useState<string | null>(post.body_translated ?? null)
  const [showOriginal, setShowOriginal] = useState(false)

  useEffect(() => {
    if (!needsTranslation || translation || post.status === 'cancelled') return
    let cancelled = false
    void api<{ translated: string }>(`/api/posts/${post.id}/translate`, {
      method: 'POST',
      body: { lang },
    })
      .then((r) => {
        if (!cancelled) setTranslation(r.translated)
      })
      .catch(() => {
        /* keep original */
      })
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [post.id, needsTranslation])

  useEffect(() => {
    if (post.cutoff_at == null || post.cutoff_at < now) return
    const timer = setTimeout(
      () => setNow(Date.now()),
      Math.min(Math.max(post.cutoff_at - Date.now() + 1, 1), 2 ** 31 - 1),
    )
    return () => clearTimeout(timer)
  }, [post.cutoff_at, now])

  async function act(path: string, body?: unknown) {
    try {
      await api(`/api/posts/${post.id}/${path}`, { method: 'POST', body: body ?? {} })
      setActionError(null)
    } catch (e) {
      const status = e instanceof ApiError ? e.status : null
      if (status === 410) {
        setActionError(t('actionError.closed'))
        setNow(Date.now())
      } else if (status === 409 || status === 404) {
        setActionError(
          e instanceof ApiError && e.code === 'declined_by_host'
            ? t('actionError.declinedByHost')
            : t('actionError.stale'),
        )
      } else {
        setActionError(t('actionError.failed'))
      }
    }
    onChanged()
    if (expanded) await loadDetail()
  }

  async function loadDetail(): Promise<boolean> {
    try {
      const d = await api<PostDetail>(`/api/posts/${post.id}`)
      setDetail(d)
      setExpanded(true)
      setDetailError(false)
      setStale(false)
      return true
    } catch {
      setDetailError(true)
      return false
    }
  }

  async function claim(responderId: string) {
    if (claimingRef.current || stale) return
    if (post.cutoff_at != null && post.cutoff_at < Date.now()) {
      setNow(Date.now())
      setClaimError(t('claimError.expired'))
      return
    }
    claimingRef.current = true
    setClaiming(true)
    setClaimError(null)
    try {
      try {
        await api(`/api/posts/${post.id}/claim`, { method: 'POST', body: { responderId } })
      } catch (e) {
        const status = e instanceof ApiError ? e.status : null
        if (status === 409 || status === 404) {
          setStale(true)
          onChanged()
          const ok = await loadDetail()
          setClaimError(t(ok ? `claimError.${status === 409 ? 'conflict' : 'notFound'}` : 'claimError.unconfirmed'))
        } else {
          setClaimError(t(`claimError.${status === 403 ? 'forbidden' : status == null ? 'network' : 'generic'}`))
        }
        return
      }
      setStale(true)
      onChanged()
      if (!(await loadDetail())) setClaimError(t('claimError.unconfirmed'))
    } finally {
      claimingRef.current = false
      setClaiming(false)
    }
  }

  async function recheck() {
    if (await loadDetail()) {
      setClaimError(null)
      onChanged()
    }
  }

  async function loadSheet() {
    const s = await api<OrderSheet>(`/api/posts/${post.id}/order-sheet`)
    setSheet(s)
  }

  async function copySheet() {
    if (!sheet) return
    try {
      await navigator.clipboard.writeText(sheetToText(sheet, t))
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    } catch {
      /* clipboard unavailable */
    }
  }

  const joinable = post.kind === 'offer' && post.status === 'open' && !isAuthor
  const helpable = post.kind === 'request' && post.status === 'open' && !isAuthor
  const claimed = detail?.claim != null
  const pastCutoff = post.cutoff_at != null && post.cutoff_at < Math.max(now, Date.now())
  const closedish = post.status !== 'open' || (detail != null && detail.post.status !== 'open') || claimed
  const canClaim = isAuthor && post.kind === 'request' && !closedish && !pastCutoff && !stale

  if (muted) return null
  return (
    <article className="rounded-lg border border-stone-200 bg-white p-4">
      <header className="flex flex-wrap items-center gap-2 text-xs">
        <span
          className={
            post.kind === 'offer'
              ? 'rounded bg-orange-100 px-2 py-0.5 font-semibold text-orange-800'
              : 'rounded bg-sky-100 px-2 py-0.5 font-semibold text-sky-800'
          }
        >
          {t(`kind.${post.kind}`)}
        </span>
        <span className="font-medium">{post.author_name}</span>
        {post.school_name && (
          <span className="rounded bg-indigo-50 px-1.5 py-0.5 text-indigo-700">
            🏫 {post.school_name}
          </span>
        )}
        {post.mine > 0 && (
          <span className="rounded bg-stone-100 px-1.5 py-0.5 text-stone-500">
            {t('mineBadge')}
          </span>
        )}
        <span
          className={`ml-auto rounded px-2 py-0.5 font-medium ${STATUS_STYLE[post.status] ?? ''}`}
        >
          {t(`status.${post.status}`)}
        </span>
      </header>

      <p className="mt-2 whitespace-pre-wrap text-sm">
        {needsTranslation && translation && !showOriginal ? translation : post.body}
      </p>
      {needsTranslation && translation && (
        <p className="mt-1 text-xs text-stone-400">
          <button
            onClick={() => setShowOriginal(!showOriginal)}
            className="cursor-pointer underline underline-offset-2"
          >
            {showOriginal ? t('showTranslated') : t('showOriginal')}
          </button>
          <span className="ml-2">🤖 {t('aiTranslated')}</span>
        </p>
      )}

      {post.store_name && (
        <p className="mt-2">
          {post.store_maps_uri ? (
            <a
              href={post.store_maps_uri}
              target="_blank"
              rel="noreferrer"
              className="inline-block rounded bg-stone-800 px-2 py-1 text-xs font-medium text-white hover:bg-stone-700"
            >
              📍 {post.store_name}
            </a>
          ) : (
            <span className="inline-block rounded bg-stone-100 px-2 py-1 text-xs font-medium text-stone-700">
              📍 {post.store_name}
            </span>
          )}
        </p>
      )}

      <div className="mt-2 flex flex-wrap items-center gap-3 text-xs text-stone-500">
        {post.meet_at != null && (
          <span>
            {t('meetLabel')}: {fmtTime(post.meet_at, lang)}
          </span>
        )}
        {post.cutoff_at != null && (
          <span>
            {t('cutoffLabel')}: {fmtTime(post.cutoff_at, lang)}
          </span>
        )}
        {post.kind === 'offer' && post.join_count > 0 && (
          <button
            onClick={loadDetail}
            className="cursor-pointer text-orange-700 underline-offset-2 hover:underline"
          >
            {t('actions.joinCount', { count: post.join_count })}
          </button>
        )}
        {post.kind === 'offer' && (post.join_count > 0 || isAuthor) && (
          <button
            onClick={loadSheet}
            className="cursor-pointer text-orange-700 underline-offset-2 hover:underline"
          >
            {t('actions.orderSheet')}
          </button>
        )}
        {post.kind === 'request' && post.help_count > 0 && (
          <button
            onClick={loadDetail}
            className="cursor-pointer text-sky-700 underline-offset-2 hover:underline"
          >
            {t('actions.helpCount', { count: post.help_count })}
          </button>
        )}
      </div>

      {post.kind === 'request' && post.fee_offered != null && (
        <div className="mt-2">
          <span className="inline-block rounded bg-emerald-100 px-2 py-0.5 text-xs font-semibold text-emerald-800">
            {t('feeBadge', { fee: post.fee_offered })}
          </span>
        </div>
      )}
      {(post.area || post.pickup_point_name) && (
        <p className="mt-2 text-xs text-stone-500">
          {post.pickup_point_name && <span className="mr-2">📍 {post.pickup_point_name}</span>}
          {post.area && <span>🗺 {post.area}</span>}
        </p>
      )}

      {signedIn && !closedish && (joinable || helpable || joined || isAuthor) && (
        <footer className="mt-3 flex flex-wrap items-center gap-2">
          {joined && post.status === 'open' && (
            <>
              <span className="text-xs font-medium text-stone-500">
                {t('actions.joined', { count: post.join_count })}
              </span>
              <button
                onClick={() => act('leave')}
                className="cursor-pointer rounded-md border border-stone-300 bg-white px-3 py-1.5 text-sm font-medium text-stone-600 hover:bg-stone-50"
              >
                {t('actions.leave')}
              </button>
            </>
          )}
          {joinable && !joined && (
            <>
              <input
                value={itemText}
                onChange={(e) => setItemText(e.target.value)}
                placeholder={t('actions.joinPrompt')}
                className="w-44 rounded-md border border-stone-300 bg-white px-2 py-1.5 text-sm"
              />
              <input
                type="number"
                min={1}
                max={10}
                value={qty}
                onChange={(e) => setQty(e.target.value)}
                title={t('actions.qtyPrompt')}
                className="w-12 rounded-md border border-stone-300 bg-white px-1 py-1.5 text-sm"
              />
              <input
                type="number"
                min={0}
                value={priceEst}
                onChange={(e) => setPriceEst(e.target.value)}
                placeholder={t('actions.pricePrompt')}
                title={t('actions.pricePrompt')}
                className="w-20 rounded-md border border-stone-300 bg-white px-1 py-1.5 text-sm"
              />
              <button
                onClick={() =>
                  act('join', {
                    itemText: itemText || null,
                    qty: Math.min(10, Math.max(1, Number(qty) || 1)),
                    priceEst: priceEst && Number(priceEst) > 0 ? Math.floor(Number(priceEst)) : null,
                  }).then(() => {
                    setItemText('')
                    setQty('1')
                    setPriceEst('')
                  })
                }
                className="cursor-pointer rounded-md bg-orange-600 px-3 py-1.5 text-sm font-semibold text-white hover:bg-orange-700"
              >
                {t('actions.join')}
              </button>
            </>
          )}
          {helpable && (
            <button
              onClick={() => act('help')}
              className="cursor-pointer rounded-md bg-sky-600 px-3 py-1.5 text-sm font-semibold text-white hover:bg-sky-700"
            >
              {t('actions.help')}
            </button>
          )}
          {isAuthor && (
            <>
              {canClaim && post.help_count > 0 && (
                <button
                  onClick={() => void loadDetail()}
                  className="cursor-pointer rounded-md border border-sky-300 bg-white px-3 py-1.5 text-sm font-medium text-sky-700 hover:bg-sky-50"
                >
                  {t('actions.claim')}
                </button>
              )}
              <button
                onClick={() => act('close')}
                className="cursor-pointer rounded-md border border-stone-300 bg-white px-3 py-1.5 text-sm text-stone-600 hover:bg-stone-50"
              >
                {t('actions.close')}
              </button>
              <button
                onClick={() => act('cancel')}
                className="cursor-pointer rounded-md border border-stone-300 bg-white px-3 py-1.5 text-sm text-stone-600 hover:bg-stone-50"
              >
                {t('actions.cancel')}
              </button>
            </>
          )}
        </footer>
      )}

      {signedIn && !isAuthor && post.author_id != null && (
        <div className="mt-2 flex gap-3 text-xs text-stone-400">
          <Link
            to={`/requests?to=${post.author_id}&toName=${encodeURIComponent(post.author_name)}&post=${post.id}`}
            className="cursor-pointer text-orange-600 hover:text-orange-700"
          >
            {t('actions.sendRequest')}
          </Link>
          <button
            onClick={() => void reportPost()}
            disabled={reported}
            className="cursor-pointer hover:text-stone-600 disabled:cursor-default"
          >
            {reported ? t('actions.reported') : t('actions.report')}
          </button>
          <button onClick={() => void blockAuthor()} className="cursor-pointer hover:text-stone-600">
            {t('actions.blockAuthor')}
          </button>
        </div>
      )}

      {(claimError || detailError || actionError) && (
        <p role="alert" className="mt-2 flex flex-wrap items-center gap-2 rounded bg-red-50 px-2 py-1 text-xs text-red-700">
          <span>{claimError ?? actionError ?? t('claimError.detail')}</span>
          {stale && (
            <button
              onClick={() => void recheck()}
              className="cursor-pointer rounded border border-red-300 bg-white px-2 py-0.5 font-medium text-red-700 hover:bg-red-100"
            >
              {t('claimError.recheck')}
            </button>
          )}
        </p>
      )}

      {expanded && detail && (
        <div className="mt-3 border-t border-stone-100 pt-3 text-sm">
          {detail.claim && (
            <p role="status" className="mb-2 rounded bg-sky-50 px-2 py-1 text-xs font-medium text-sky-800">
              {t('claimedBuyer', { name: detail.claim.responder_name })}
            </p>
          )}
          <table className="w-full text-left text-xs">
            <tbody>
              {detail.responses.map((r) => (
                <tr key={r.id} className="border-b border-stone-50 last:border-0">
                  <td className="py-1 pr-2 font-medium">{r.user_name}</td>
                  <td className="py-1 pr-2">{r.kind === 'join' ? `×${r.qty}` : ''}</td>
                  <td className="py-1 pr-2">{r.item_text ?? ''}</td>
                  <td className="py-1 pr-2 text-stone-500">
                    {r.price_est != null ? `$${r.price_est}/件` : ''}
                  </td>
                  <td className="py-1 text-stone-500">{r.note ?? ''}</td>
                  {canClaim && r.kind === 'help' && (
                    <td className="py-1 text-right">
                      <button
                        onClick={() => void claim(r.user_id)}
                        disabled={claiming}
                        className="cursor-pointer rounded bg-sky-600 px-2 py-1 text-xs font-semibold text-white disabled:cursor-not-allowed disabled:opacity-50"
                      >
                        {t('actions.claim')}
                      </button>
                    </td>
                  )}
                </tr>
              ))}
              {detail.responses.length === 0 && (
                <tr>
                  <td className="py-1 text-stone-400">—</td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}

      {sheet && (
        <div className="mt-3 border-t border-orange-100 pt-3 text-sm">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs font-semibold text-orange-800">{t('orderSheetTitle')}</span>
            {sheet.store_name && <span className="text-xs text-stone-500">📍 {sheet.store_name}</span>}
            <button
              onClick={copySheet}
              className="ml-auto cursor-pointer rounded-md border border-orange-200 bg-white px-2 py-1 text-xs text-orange-700 hover:bg-orange-50"
            >
              {copied ? t('actions.copied') : t('actions.copyList')}
            </button>
          </div>
          {sheet.lines.length === 0 && (
            <p className="mt-2 text-xs text-stone-400">—</p>
          )}
          <ul className="mt-2 space-y-2">
            {sheet.lines.map((l, i) => (
              <li key={`${l.item ?? 'none'}-${i}`} className="text-xs">
                <div className="font-medium">
                  {i + 1}. {l.item ?? t('unspecifiedItem')} ×{l.qty}
                  {l.subtotal != null && <span className="ml-2 font-normal text-stone-500">${l.subtotal}</span>}
                </div>
                <ul className="ml-4 text-stone-600">
                  {l.buyers.map((b, j) => (
                    <li key={`${b.user_name}-${j}`}>
                      · {b.user_name} ×{b.qty}
                      {b.note ? `（${b.note}）` : ''}
                      {b.price_est != null && <span className="text-stone-400"> ${t('priceEach')} ${b.price_est}</span>}
                    </li>
                  ))}
                </ul>
              </li>
            ))}
          </ul>
          {sheet.total != null && (
            <p className="mt-2 text-xs font-semibold">
              {t('totalLabel')}
              {sheet.partial ? ' ≳' : ':'} ${sheet.total}
              {sheet.partial && <span className="ml-1 font-normal text-stone-400">{t('totalPartial')}</span>}
            </p>
          )}
        </div>
      )}
    </article>
  )
}
