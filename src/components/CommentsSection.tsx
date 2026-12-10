import { useCallback, useEffect, useRef, useState } from 'react'
import { Link } from 'react-router'
import { useTranslation } from 'react-i18next'

import { api, ApiError } from '../lib/api.ts'
import type { PostComment, PostKind, ReactionCounts, ReactionEmoji } from '../lib/feed-types.ts'
import { tgHapticImpact } from '../lib/telegram.ts'
import { avatarInitial, avatarTone, formatRelative } from '../lib/time.ts'
import { useToast } from '../lib/toast-context.ts'
import { ReportModal } from './ReportModal.tsx'
import { TranslateText } from './TranslateText.tsx'
import type { TranslateApiResponse } from '../lib/translate.ts'
import { IconFlag, IconSchool, IconSend, IconX } from './Icons.tsx'

const REACTION_LIST: { key: ReactionEmoji; icon: string }[] = [
  { key: 'like', icon: '👍' },
  { key: 'laugh', icon: '😂' },
  { key: 'fire', icon: '🔥' },
  { key: 'eyes', icon: '👀' },
]

const EMPTY_COUNTS: ReactionCounts = { like: 0, laugh: 0, fire: 0, eyes: 0 }

export function ReactionBar({
  postId,
  initialCounts,
  initialMine,
  signedIn,
}: {
  postId: string
  initialCounts?: ReactionCounts
  initialMine?: ReactionEmoji[]
  signedIn: boolean
}) {
  const { t } = useTranslation('feed')
  const { toast } = useToast()
  const [localState, setLocalState] = useState<{
    postId: string
    counts: ReactionCounts
    mine: ReactionEmoji[]
  } | null>(null)
  const [busyKey, setBusyKey] = useState<ReactionEmoji | null>(null)

  const counts = localState?.postId === postId ? localState.counts : (initialCounts ?? EMPTY_COUNTS)
  const mine = localState?.postId === postId ? localState.mine : (initialMine ?? [])

  async function toggle(emoji: ReactionEmoji) {
    if (!signedIn) {
      toast(t('comments.signInToReact'), 'info')
      return
    }
    if (busyKey) return
    const wasActive = mine.includes(emoji)
    const prevCounts = counts
    const prevMine = mine

    // Optimistic update for 0ms feel + crisp Telegram haptic tick
    tgHapticImpact('light')
    const nextMine = wasActive ? mine.filter((e) => e !== emoji) : [...mine, emoji]
    const nextCounts: ReactionCounts = {
      ...counts,
      [emoji]: Math.max(0, (counts[emoji] ?? 0) + (wasActive ? -1 : 1)),
    }
    setLocalState({ postId, counts: nextCounts, mine: nextMine })
    setBusyKey(emoji)
    try {
      const res = await api<{ active: boolean; counts: ReactionCounts }>(
        `/api/posts/${postId}/reactions`,
        { method: 'POST', body: { emoji } },
      )
      setLocalState({
        postId,
        counts: res.counts,
        mine: res.active
          ? prevMine.includes(emoji)
            ? prevMine
            : [...prevMine, emoji]
          : prevMine.filter((e) => e !== emoji),
      })
    } catch {
      setLocalState({ postId, counts: prevCounts, mine: prevMine })
    } finally {
      setBusyKey(null)
    }
  }

  return (
    <div className="flex flex-wrap items-center gap-1">
      {REACTION_LIST.map(({ key, icon }) => {
        const count = counts[key] ?? 0
        const active = mine.includes(key)
        return (
          <button
            key={key}
            type="button"
            onClick={() => void toggle(key)}
            aria-pressed={active}
            title={t(`reactions.${key}`)}
            className={`inline-flex cursor-pointer items-center gap-1 rounded-full px-2 py-1 text-xs font-semibold transition active:scale-95 ${
              active
                ? 'bg-orange-100/90 text-orange-800 ring-1 ring-orange-300/80'
                : count > 0
                  ? 'bg-stone-100/90 text-stone-700 hover:bg-stone-200/70'
                  : 'bg-transparent text-stone-400 hover:bg-stone-100 hover:text-stone-700'
            }`}
          >
            <span className="text-[13px] leading-none">{icon}</span>
            {count > 0 && <span className="text-[11px] tabular-nums">{count}</span>}
          </button>
        )
      })}
    </div>
  )
}

export function CommentsThread({
  postId,
  postKind,
  signedIn,
  lang,
  onCountChange,
  compact = false,
  refreshTick = 0,
  draftMention = null,
}: {
  postId: string
  postKind: PostKind
  signedIn: boolean
  lang: string
  onCountChange?: (count: number) => void
  compact?: boolean
  refreshTick?: number
  draftMention?: { text: string; seq: number } | null
}) {
  const { t } = useTranslation('feed')
  const { toast } = useToast()
  const [comments, setComments] = useState<PostComment[] | null>(null)
  const [body, setBody] = useState('')
  const [replyTo, setReplyTo] = useState<{ id: string; authorName: string } | null>(null)
  const [sending, setSending] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const [reportTarget, setReportTarget] = useState<{ id: string; preview: string } | null>(null)
  const [now] = useState(() => Date.now())
  const inputRef = useRef<HTMLInputElement>(null)
  const lastMentionSeq = useRef(0)
  const onCountChangeRef = useRef(onCountChange)
  useEffect(() => {
    onCountChangeRef.current = onCountChange
  }, [onCountChange])

  useEffect(() => {
    if (!draftMention || draftMention.seq === lastMentionSeq.current) return
    lastMentionSeq.current = draftMention.seq
    setBody((prev) =>
      prev.startsWith(draftMention.text) ? prev : `${draftMention.text}${prev ? ' ' + prev : ''}`,
    )
    inputRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' })
    setTimeout(() => inputRef.current?.focus(), 180)
  }, [draftMention])

  const load = useCallback(async () => {
    try {
      const res = await api<{ comments: PostComment[] }>(`/api/posts/${postId}/comments`)
      setComments(res.comments)
      onCountChangeRef.current?.(res.comments.length)
    } catch {
      setComments([])
    }
  }, [postId])

  useEffect(() => {
    let active = true
    api<{ comments: PostComment[] }>(`/api/posts/${postId}/comments`)
      .then((res) => {
        if (!active) return
        setComments(res.comments)
        onCountChangeRef.current?.(res.comments.length)
      })
      .catch(() => {
        if (active) setComments([])
      })
    return () => {
      active = false
    }
  }, [postId, refreshTick])

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    const trimmed = body.trim()
    if (!trimmed || sending) return
    setSending(true)
    setErr(null)
    try {
      const res = await api<{ comment: PostComment }>(`/api/posts/${postId}/comments`, {
        method: 'POST',
        body: { body: trimmed, replyToId: replyTo?.id ?? null },
      })
      setComments((prev) => {
        const next = [...(prev ?? []), res.comment]
        onCountChange?.(next.length)
        return next
      })
      setBody('')
      setReplyTo(null)
    } catch (eVal) {
      if (eVal instanceof ApiError) {
        if (eVal.code === 'user_suspended') setErr(t('comments.suspendedError'))
        else if (eVal.code === 'rate_limited') setErr(t('comments.rateLimited'))
        else if (eVal.code === 'blocked') setErr(t('comments.blockedError'))
        else setErr(t('comments.sendFailed'))
      } else {
        setErr(t('comments.sendFailed'))
      }
    } finally {
      setSending(false)
    }
  }

  async function remove(commentId: string) {
    try {
      await api(`/api/posts/${postId}/comments/${commentId}`, { method: 'DELETE' })
      setComments((prev) => {
        const next = (prev ?? []).filter((c) => c.id !== commentId)
        onCountChange?.(next.length)
        return next
      })
      toast(t('comments.deletedToast'), 'info')
    } catch {
      toast(t('comments.deleteFailed'), 'error')
    }
  }

  const quickChips =
    postKind === 'offer'
      ? (t('comments.quickOffer', { returnObjects: true }) as string[])
      : (t('comments.quickRequest', { returnObjects: true }) as string[])

  return (
    <div className={compact ? 'mt-3 border-t border-stone-100 pt-3' : 'space-y-3'}>
      {comments === null ? (
        <div className="space-y-2" aria-busy="true">
          <div className="h-9 rounded-xl fw-skeleton" />
          <div className="h-9 w-3/4 rounded-xl fw-skeleton" />
        </div>
      ) : comments.length === 0 ? (
        <p className="text-xs text-stone-400">{t('comments.empty')}</p>
      ) : (
        <ul className="space-y-2.5">
          {comments.map((c) => (
            <li key={c.id} className="flex items-start gap-2.5 text-xs">
              <span
                className={`mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[10px] font-bold ${avatarTone(c.author_name)}`}
              >
                {avatarInitial(c.author_name)}
              </span>
              <div className="min-w-0 flex-1 rounded-2xl bg-stone-50/90 px-3 py-2 ring-1 ring-stone-100">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="break-words font-bold text-stone-900">{c.author_name}</span>
                  {c.is_post_author && (
                    <span className="whitespace-nowrap rounded-full bg-orange-100 px-1.5 py-0.5 text-[10px] font-bold text-orange-800">
                      {t('comments.opBadge')}
                    </span>
                  )}
                  {c.author_verified && (
                    <IconSchool
                      size={11}
                      className="shrink-0 text-indigo-500"
                      aria-label={t('comments.verifiedStudent')}
                    />
                  )}
                  {c.reply_to_author_name && (
                    <span className="text-[11px] text-stone-400">
                      {t('comments.replyingTo', { name: c.reply_to_author_name })}
                    </span>
                  )}
                  <span className="ml-auto shrink-0 whitespace-nowrap text-[10px] text-stone-400">
                    {formatRelative(c.created_at, now, lang)}
                  </span>
                </div>
                <TranslateText
                  text={c.body}
                  cacheKey={`comment:${c.id}`}
                  targetLang={lang}
                  variant="comment"
                  textClassName="mt-1 whitespace-pre-wrap break-words leading-relaxed text-stone-700"
                  fetcher={(target) =>
                    api<TranslateApiResponse>(`/api/posts/${postId}/comments/${c.id}/translate`, {
                      method: 'POST',
                      body: { lang: target },
                    })
                  }
                />
                {signedIn && (
                  <div className="mt-1.5 flex items-center gap-3 text-[11px] text-stone-400">
                    <button
                      type="button"
                      onClick={() => {
                        setReplyTo({ id: c.id, authorName: c.author_name })
                        inputRef.current?.focus()
                      }}
                      className="cursor-pointer font-semibold hover:text-orange-600"
                    >
                      {t('comments.reply')}
                    </button>
                    {!c.can_delete && (
                      <button
                        type="button"
                        onClick={() =>
                          setReportTarget({
                            id: c.id,
                            preview: `${c.author_name}：${c.body}`,
                          })
                        }
                        className="inline-flex cursor-pointer items-center gap-0.5 hover:text-red-600"
                      >
                        <IconFlag size={10} />
                        {t('actions.report')}
                      </button>
                    )}
                    {c.can_delete && (
                      <button
                        type="button"
                        onClick={() => void remove(c.id)}
                        className="cursor-pointer hover:text-red-600"
                      >
                        {t('comments.delete')}
                      </button>
                    )}
                  </div>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}

      {signedIn ? (
        <div className="mt-3 space-y-2">
          {/* Quick icebreaker chips when conversation hasn't started yet */}
          {comments !== null && comments.length === 0 && Array.isArray(quickChips) && (
            <div className="no-scrollbar flex items-center gap-1.5 overflow-x-auto pb-0.5">
              {quickChips.map((chip) => (
                <button
                  key={chip}
                  type="button"
                  onClick={() => {
                    setBody(chip)
                    inputRef.current?.focus()
                  }}
                  className="shrink-0 cursor-pointer rounded-full border border-stone-200 bg-white px-2.5 py-1 text-[11px] font-medium text-stone-600 transition hover:border-orange-300 hover:bg-orange-50 hover:text-orange-700"
                >
                  {chip}
                </button>
              ))}
            </div>
          )}

          {replyTo && (
            <div className="inline-flex items-center gap-1.5 rounded-full bg-orange-50 px-2.5 py-1 text-[11px] font-semibold text-orange-800">
              <span>{t('comments.replyingTo', { name: replyTo.authorName })}</span>
              <button
                type="button"
                onClick={() => setReplyTo(null)}
                className="cursor-pointer rounded-full p-0.5 hover:bg-orange-200/70"
                aria-label={t('actions.cancel')}
              >
                <IconX size={11} />
              </button>
            </div>
          )}

          <form onSubmit={(e) => void submit(e)} className="flex items-center gap-2">
            <input
              ref={inputRef}
              value={body}
              onChange={(e) => setBody(e.target.value)}
              maxLength={500}
              placeholder={t('comments.placeholder')}
              className="min-w-0 flex-1 rounded-xl border border-stone-200 bg-white px-3 py-2 text-xs text-stone-900 placeholder:text-stone-400 focus:border-orange-500 focus:outline-none focus:ring-2 focus:ring-orange-500/20"
            />
            <button
              type="submit"
              disabled={sending || !body.trim()}
              className="inline-flex shrink-0 cursor-pointer items-center gap-1 whitespace-nowrap rounded-xl bg-stone-900 px-3 py-2 text-xs font-bold text-white transition hover:bg-stone-800 disabled:opacity-40"
            >
              <IconSend size={12} />
              {t('comments.send')}
            </button>
          </form>
          {err && <p className="text-xs font-medium text-red-700">{err}</p>}
        </div>
      ) : (
        <p className="mt-3 text-xs text-stone-500">
          <Link to="/login" className="font-semibold text-orange-600 hover:underline">
            {t('comments.signInToComment')}
          </Link>
        </p>
      )}

      <ReportModal
        open={reportTarget != null}
        onClose={() => setReportTarget(null)}
        kind="comment"
        targetId={reportTarget?.id ?? ''}
        targetPreview={reportTarget?.preview}
        onSubmitted={() => void load()}
      />
    </div>
  )
}
