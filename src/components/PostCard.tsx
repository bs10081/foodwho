import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { api } from '../lib/api.ts'
import type { FeedPost, PostDetail } from '../lib/feed-types.ts'

function fmtTime(ms: number | null, lang: string): string {
  if (ms == null) return ''
  return new Date(ms).toLocaleTimeString(lang === 'en' ? 'en-US' : 'zh-TW', {
    hour: '2-digit',
    minute: '2-digit',
  })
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
  lang,
  onChanged,
}: {
  post: FeedPost
  currentUserId: string
  lang: string
  onChanged: () => void
}) {
  const { t } = useTranslation('feed')
  const [detail, setDetail] = useState<PostDetail | null>(null)
  const [expanded, setExpanded] = useState(false)
  const [itemText, setItemText] = useState('')
  const isAuthor = post.author_id === currentUserId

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

  async function act(path: string, body?: unknown) {
    await api(`/api/posts/${post.id}/${path}`, { method: 'POST', body: body ?? {} })
    onChanged()
    if (expanded) await loadDetail()
  }

  async function loadDetail() {
    const d = await api<PostDetail>(`/api/posts/${post.id}`)
    setDetail(d)
    setExpanded(true)
  }

  const joinable = post.kind === 'offer' && post.status === 'open' && !isAuthor
  const helpable = post.kind === 'request' && post.status === 'open' && !isAuthor
  const closedish = post.status !== 'open'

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
        {post.kind === 'request' && post.help_count > 0 && (
          <button
            onClick={loadDetail}
            className="cursor-pointer text-sky-700 underline-offset-2 hover:underline"
          >
            {t('actions.helpCount', { count: post.help_count })}
          </button>
        )}
      </div>

      {!closedish && (joinable || helpable || isAuthor) && (
        <footer className="mt-3 flex flex-wrap items-center gap-2">
          {joinable && (
            <>
              <input
                value={itemText}
                onChange={(e) => setItemText(e.target.value)}
                placeholder={t('actions.joinPrompt')}
                className="w-44 rounded-md border border-stone-300 bg-white px-2 py-1.5 text-sm"
              />
              <button
                onClick={() =>
                  act('join', { itemText: itemText || null, qty: 1 }).then(
                    () => setItemText(''),
                  )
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
              {post.kind === 'request' && post.help_count > 0 && (
                <button
                  onClick={async () => {
                    await loadDetail()
                  }}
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

      {expanded && detail && (
        <div className="mt-3 border-t border-stone-100 pt-3 text-sm">
          <table className="w-full text-left text-xs">
            <tbody>
              {detail.responses.map((r) => (
                <tr key={r.id} className="border-b border-stone-50 last:border-0">
                  <td className="py-1 pr-2 font-medium">{r.user_name}</td>
                  <td className="py-1 pr-2">{r.kind === 'join' ? `×${r.qty}` : ''}</td>
                  <td className="py-1">{r.item_text ?? ''}</td>
                  <td className="py-1 text-stone-500">{r.note ?? ''}</td>
                  {isAuthor && post.kind === 'request' && r.kind === 'help' && (
                    <td className="py-1 text-right">
                      <button
                        onClick={() => act('claim', { responderId: r.user_id })}
                        className="cursor-pointer rounded bg-sky-600 px-2 py-1 text-xs font-semibold text-white"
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
    </article>
  )
}
