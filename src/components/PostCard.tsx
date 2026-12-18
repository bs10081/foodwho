import { memo, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Link, useNavigate } from 'react-router'

import { api, ApiError } from '../lib/api.ts'
import { invalidateCache, prefetchPost, primePostFromFeed, useMe } from '../lib/cache.ts'
import { isTelegramMiniApp, tgOpenExternalLink } from '../lib/telegram.ts'
import { storeMapsHref, type FeedPost, type OrderSheet, type PostDetail } from '../lib/feed-types.ts'
import { copyToClipboard } from '../lib/share.ts'
import {
  formatClock,
  formatCountdown,
  formatRelative,
} from '../lib/time.ts'
import { CommentsThread } from './CommentsSection.tsx'
import { CutoffControlBar } from './CutoffControlBar.tsx'
import { InlineTranslate } from './InlineTranslate.tsx'
import { ReputationBadge, ReputationModal } from './ReputationCard.tsx'
import { ReportModal } from './ReportModal.tsx'
import { ShareSheet } from './ShareSheet.tsx'
import { TranslateText } from './TranslateText.tsx'
import { UserAvatar } from './UserAvatar.tsx'
import {
  normalizeTargetLang,
  requestPostFieldsTranslation,
  useAutoTranslate,
  type TranslateApiResponse,
} from '../lib/translate.ts'
import { useToast } from '../lib/toast-context.ts'
import {
  IconBan,
  IconBookOpen,
  IconCheck,
  IconChevronRight,
  IconClock,
  IconCopy,
  IconDollar,
  IconExternalLink,
  IconFlag,
  IconGlobe,
  IconHand,
  IconImage,
  IconList,
  IconMapPin,
  IconMessage,
  IconMinus,
  IconMoreHorizontal,
  IconPencil,
  IconPlus,
  IconSchool,
  IconSend,
  IconShare,
  IconShield,
  IconStore,
  IconUsers,
} from './Icons.tsx'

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
  open: 'bg-emerald-50 text-emerald-700 ring-emerald-200/80',
  claimed: 'bg-sky-50 text-sky-700 ring-sky-200/80',
  closed: 'bg-stone-100 text-stone-600 ring-stone-200/80',
  cancelled: 'bg-stone-100 text-stone-500 ring-stone-200/80',
  expired: 'bg-amber-50 text-amber-800 ring-amber-200/80',
}

export const PostCard = memo(function PostCard({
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
  const navigate = useNavigate()
  const { toast } = useToast()
  const me = useMe()
  const isAdmin = Boolean(me.data?.isAdmin)
  const autoTranslate = useAutoTranslate()
  const targetLang = normalizeTargetLang(lang)
  const [bodyWantsTranslated, setBodyWantsTranslated] = useState(false)
  const cardFieldsTranslated = bodyWantsTranslated || autoTranslate

  useEffect(() => {
    if (!cardFieldsTranslated) return
    void requestPostFieldsTranslation(post.id, targetLang).catch(() => {})
  }, [cardFieldsTranslated, post.id, targetLang])
  const [detail, setDetail] = useState<PostDetail | null>(null)
  const [expanded, setExpanded] = useState(false)
  const [joinOpen, setJoinOpen] = useState(false)
  const [cutoffOpen, setCutoffOpen] = useState(false)
  const [shareOpen, setShareOpen] = useState(false)
  const [commentsOpen, setCommentsOpen] = useState(false)
  const [commentCountOverride, setCommentCountOverride] = useState<{
    postId: string
    count: number
  } | null>(null)
  const commentCount =
    commentCountOverride?.postId === post.id ? commentCountOverride.count : (post.comment_count ?? 0)
  const [reportOpen, setReportOpen] = useState(false)
  const [repOpen, setRepOpen] = useState(false)
  const [moreOpen, setMoreOpen] = useState(false)
  const moreRef = useRef<HTMLDivElement>(null)
  const [confirmHide, setConfirmHide] = useState(false)
  const [hiding, setHiding] = useState(false)

  useEffect(() => {
    if (!moreOpen) return
    const onDocClick = (e: MouseEvent) => {
      if (moreRef.current && !moreRef.current.contains(e.target as Node)) {
        setMoreOpen(false)
        setConfirmHide(false)
      }
    }
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setMoreOpen(false)
        setConfirmHide(false)
      }
    }
    document.addEventListener('mousedown', onDocClick)
    window.addEventListener('keydown', onEsc)
    return () => {
      document.removeEventListener('mousedown', onDocClick)
      window.removeEventListener('keydown', onEsc)
    }
  }, [moreOpen])
  const [itemText, setItemText] = useState('')
  const [qty, setQty] = useState(1)
  const [priceEst, setPriceEst] = useState('')
  const [sheet, setSheet] = useState<OrderSheet | null>(null)
  const [copied, setCopied] = useState(false)
  const [busy, setBusy] = useState(false)
  const [claiming, setClaiming] = useState(false)
  const [claimError, setClaimError] = useState<string | null>(null)
  const [detailError, setDetailError] = useState(false)
  const [stale, setStale] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)
  const [reported, setReported] = useState(false)
  const [muted, setMuted] = useState(false)
  const [now, setNow] = useState(() => Date.now())
  const claimingRef = useRef(false)
  const isAuthor = Boolean(currentUserId) && post.author_id === currentUserId
  const joined = post.kind === 'offer' && post.mine > 0
  const isOffer = post.kind === 'offer'

  async function adminHidePost() {
    setHiding(true)
    try {
      await api(`/api/admin/mod/posts/${post.id}/hide`, {
        method: 'POST',
        body: { reason: 'hidden_from_feed' },
      })
      toast(t('adminMod.postHiddenToast'), 'info')
      invalidateCache('/api/posts/feed')
      invalidateCache('/api/posts/areas')
      onChanged()
    } catch {
      toast(t('actionError.failed'), 'error')
    } finally {
      setHiding(false)
      setConfirmHide(false)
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
      toast(t('guardrails.blockedSuccess'), 'info')
    } catch {
      setActionError(t('actions.reportFailed'))
    }
  }

  // Refresh countdown every 30s while open
  useEffect(() => {
    if (post.status !== 'open' || post.cutoff_at == null || post.cutoff_at < now) return
    const timer = setInterval(() => setNow(Date.now()), 30_000)
    return () => clearInterval(timer)
  }, [post.status, post.cutoff_at, now])

  async function act(path: string, body?: unknown, successToast?: string) {
    setBusy(true)
    try {
      await api(`/api/posts/${post.id}/${path}`, { method: 'POST', body: body ?? {} })
      setActionError(null)
      invalidateCache(`/api/posts/${post.id}`)
      invalidateCache('/api/orders/mine')
      if (successToast) toast(successToast)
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
    } finally {
      setBusy(false)
    }
    onChanged()
    if (expanded) await loadDetail()
    if (sheet) {
      try {
        setSheet(await api<OrderSheet>(`/api/posts/${post.id}/order-sheet`))
      } catch {
        /* ignore */
      }
    }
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
        toast(t('postPage.claimedToast'))
      } catch (e) {
        const status = e instanceof ApiError ? e.status : null
        if (status === 409 || status === 404) {
          setStale(true)
          onChanged()
          const ok = await loadDetail()
          setClaimError(
            t(ok ? `claimError.${status === 409 ? 'conflict' : 'notFound'}` : 'claimError.unconfirmed'),
          )
        } else {
          setClaimError(
            t(`claimError.${status === 403 ? 'forbidden' : status == null ? 'network' : 'generic'}`),
          )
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

  async function toggleSheet() {
    if (sheet) {
      setSheet(null)
      return
    }
    try {
      const s = await api<OrderSheet>(`/api/posts/${post.id}/order-sheet`)
      setSheet(s)
    } catch {
      /* ignore */
    }
  }

  async function copySheet() {
    if (!sheet) return
    if (await copyToClipboard(sheetToText(sheet, t))) {
      setCopied(true)
      toast(t('actions.copied'))
      setTimeout(() => setCopied(false), 2000)
    }
  }

  const joinable = isOffer && post.status === 'open' && !isAuthor
  const helpable = !isOffer && post.status === 'open' && !isAuthor
  const claimed = detail?.claim != null
  const pastCutoff = post.cutoff_at != null && post.cutoff_at < Math.max(now, Date.now())
  const effectiveStatus = post.status === 'open' && pastCutoff ? 'expired' : post.status
  const closedish = effectiveStatus !== 'open' || (detail != null && detail.post.status !== 'open') || claimed
  const canClaim = isAuthor && !isOffer && !closedish && !pastCutoff && !stale
  const countdown = formatCountdown(post.cutoff_at, now, lang)
  const seatPct =
    isOffer && post.capacity && post.capacity > 0
      ? Math.min(100, Math.round((post.join_count / post.capacity) * 100))
      : null

  if (muted) return null

  function warmPostDetail() {
    primePostFromFeed(post, lang)
    prefetchPost(post.id, lang)
  }

  return (
    <>
      <article
        onMouseEnter={warmPostDetail}
        onTouchStart={warmPostDetail}
        className="fw-card-cv group relative overflow-hidden rounded-2xl border border-stone-200/80 bg-white shadow-[0_1px_2px_rgba(28,25,23,0.04)] transition duration-150 hover:border-stone-300/90 hover:shadow-md dark:border-stone-800 dark:bg-stone-900 dark:hover:border-stone-700"
      >
        {/* Subtle left accent bar */}
        <div
          className={`absolute inset-y-0 left-0 w-1 ${
            closedish
              ? 'bg-stone-200'
              : isOffer
                ? 'bg-gradient-to-b from-orange-500 to-amber-400'
                : 'bg-gradient-to-b from-sky-500 to-cyan-400'
          }`}
        />

        <div className="p-4 pl-5">
          {/* Zone 1: Card Header */}
          <header className="flex items-start justify-between gap-2 text-xs">
            <div className="flex min-w-0 flex-1 items-center gap-2.5">
              <UserAvatar
                name={post.author_name}
                avatarUrl={post.author_avatar_url}
                size="md"
              />

              <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setRepOpen(true)}
                  className="max-w-full cursor-pointer truncate font-bold text-stone-900 underline-offset-2 hover:underline dark:text-stone-100"
                  title={t('reputation.viewProfile')}
                >
                  {post.author_name}
                </button>
                {post.author_reputation && post.author_reputation.reviewCount > 0 && (
                  <ReputationBadge
                    avgScore={post.author_reputation.avgScore}
                    reviewCount={post.author_reputation.reviewCount}
                    onClick={() => setRepOpen(true)}
                  />
                )}
                <span
                  className={
                    isOffer
                      ? 'whitespace-nowrap rounded-full bg-orange-100/90 px-2 py-0.5 text-[11px] font-bold text-orange-800 dark:bg-orange-500/20 dark:text-orange-300'
                      : 'whitespace-nowrap rounded-full bg-sky-100/90 px-2 py-0.5 text-[11px] font-bold text-sky-800 dark:bg-sky-500/20 dark:text-sky-300'
                  }
                >
                  {t(`kind.${post.kind}`)}
                </span>
                {post.school_name && (
                  <span className="inline-flex max-w-full items-center gap-0.5 rounded-full bg-indigo-50 px-2 py-0.5 text-[11px] font-medium text-indigo-700 dark:bg-indigo-500/15 dark:text-indigo-300">
                    <IconSchool size={11} className="shrink-0" />
                    <span className="truncate">
                      <InlineTranslate
                        text={post.school_name}
                        targetLang={lang}
                        active={cardFieldsTranslated}
                        linkify={false}
                      />
                    </span>
                  </span>
                )}
                {post.mine > 0 && (
                  <span className="whitespace-nowrap rounded-full bg-emerald-50 px-2 py-0.5 text-[11px] font-bold text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300">
                    {t('mineBadge')}
                  </span>
                )}
              </div>
            </div>

            <div className="flex shrink-0 items-center gap-1">
              {effectiveStatus !== 'open' && (
                <span
                  className={`inline-flex items-center gap-1 whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-semibold ring-1 ring-inset ${
                    STATUS_STYLE[effectiveStatus] ?? ''
                  }`}
                >
                  {t(`status.${effectiveStatus}`)}
                </span>
              )}
              <div ref={moreRef} className="relative">
                <button
                  type="button"
                  onClick={() => setMoreOpen((v) => !v)}
                  aria-expanded={moreOpen}
                  aria-label={t('share.button')}
                  className="flex h-9 w-9 shrink-0 cursor-pointer items-center justify-center rounded-full text-stone-400 transition hover:bg-stone-100 hover:text-stone-700 dark:hover:bg-stone-800 dark:hover:text-stone-200"
                >
                  <IconMoreHorizontal size={18} />
                </button>
                {moreOpen && (
                  <div className="animate-fw-pop absolute right-0 top-10 z-20 w-48 overflow-hidden rounded-2xl border border-stone-200/90 bg-white p-1.5 text-xs shadow-xl dark:border-stone-700 dark:bg-stone-900">
                    <button
                      type="button"
                      onClick={() => {
                        setMoreOpen(false)
                        setShareOpen(true)
                      }}
                      className="flex w-full cursor-pointer items-center gap-2 rounded-xl px-3 py-2 text-left font-semibold text-stone-700 transition hover:bg-stone-50 dark:text-stone-200 dark:hover:bg-stone-800"
                    >
                      <IconShare size={14} className="text-orange-500" />
                      {t('share.button')}
                    </button>
                    {signedIn && !isAuthor && post.author_id != null && (
                      <>
                        <Link
                          to={`/requests?to=${post.author_id}&toName=${encodeURIComponent(post.author_name)}&post=${post.id}`}
                          onClick={() => setMoreOpen(false)}
                          className="flex w-full items-center gap-2 rounded-xl px-3 py-2 font-semibold text-stone-700 transition hover:bg-stone-50 dark:text-stone-200 dark:hover:bg-stone-800"
                        >
                          <IconSend size={14} className="text-orange-500" />
                          {t('actions.sendRequest')}
                        </Link>
                        <button
                          type="button"
                          disabled={reported}
                          onClick={() => {
                            setMoreOpen(false)
                            setReportOpen(true)
                          }}
                          className="flex w-full cursor-pointer items-center gap-2 rounded-xl px-3 py-2 text-left font-semibold text-stone-600 transition hover:bg-red-50 hover:text-red-700 disabled:opacity-50 dark:text-stone-300 dark:hover:bg-red-500/15"
                        >
                          <IconFlag size={14} />
                          {reported ? t('actions.reported') : t('actions.report')}
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setMoreOpen(false)
                            void blockAuthor()
                          }}
                          className="flex w-full cursor-pointer items-center gap-2 rounded-xl px-3 py-2 text-left font-semibold text-stone-600 transition hover:bg-stone-100 dark:text-stone-300 dark:hover:bg-stone-800"
                        >
                          <IconBan size={14} />
                          {t('actions.blockAuthor')}
                        </button>
                      </>
                    )}
                    {signedIn && isAdmin && (
                      <div className="mt-1 border-t border-stone-100 pt-1 dark:border-stone-800">
                        {confirmHide ? (
                          <div className="flex items-center gap-1.5 px-2 py-1">
                            <button
                              type="button"
                              disabled={hiding}
                              onClick={() => void adminHidePost()}
                              className="flex-1 cursor-pointer rounded-lg bg-red-600 px-2 py-1.5 font-bold text-white hover:bg-red-700 disabled:opacity-50"
                            >
                              {t('adminMod.confirmHide')}
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmHide(false)}
                              className="cursor-pointer rounded-lg bg-stone-100 px-2 py-1.5 font-semibold text-stone-600 hover:bg-stone-200 dark:bg-stone-800 dark:text-stone-300"
                            >
                              {t('actions.cancel')}
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setConfirmHide(true)}
                            className="flex w-full cursor-pointer items-center gap-2 rounded-xl px-3 py-2 text-left font-semibold text-red-700 transition hover:bg-red-50 dark:text-red-400 dark:hover:bg-red-500/15"
                          >
                            <IconShield size={14} />
                            {t('adminMod.hidePost')}
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>
          </header>

          {/* Zone 2: Core Body */}
          <div className="mt-2.5">
            {post.store_name && (() => {
              const mapsHref = storeMapsHref(post.store_maps_uri, post.store_name)
              return (
                <div className="mb-2 flex flex-wrap items-center gap-1.5">
                  <span className="inline-flex items-center gap-1.5 rounded-full bg-stone-100 px-3 py-1 text-xs font-bold text-stone-800 dark:bg-stone-800 dark:text-stone-100">
                    <IconStore size={12} className="text-orange-600" />
                    <InlineTranslate
                      text={post.store_name}
                      targetLang={lang}
                      active={cardFieldsTranslated}
                      showOriginalSubtle
                      linkify={false}
                    />
                  </span>
                  {mapsHref && (
                    <a
                      href={mapsHref}
                      target="_blank"
                      rel="noopener noreferrer"
                      onClick={(e) => {
                        if (isTelegramMiniApp()) {
                          e.preventDefault()
                          tgOpenExternalLink(mapsHref)
                        }
                      }}
                      className="inline-flex items-center gap-1 rounded-full border border-stone-200/90 bg-white px-2.5 py-1 text-[11px] font-semibold text-stone-700 transition hover:border-orange-300 hover:bg-orange-50 hover:text-orange-700 dark:border-stone-700 dark:bg-stone-800/80 dark:text-stone-200 dark:hover:border-orange-500/50 dark:hover:text-orange-300"
                    >
                      <IconMapPin size={11} className="text-orange-600" />
                      Maps
                      <IconExternalLink size={10} className="opacity-65" />
                    </a>
                  )}
                  {post.fee_offered != null && (
                    <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2.5 py-1 text-xs font-bold text-emerald-700 ring-1 ring-emerald-200/70 tabular-nums dark:bg-emerald-500/15 dark:text-emerald-300 dark:ring-emerald-500/30">
                      <IconDollar size={12} />
                      {t('feeBadge', { fee: post.fee_offered })}
                    </span>
                  )}
                </div>
              )
            })()}

            <TranslateText
              text={post.body}
              cacheKey={`post:${post.id}`}
              targetLang={lang}
              prefetchedTranslation={post.body_translated}
              allowAuto={post.status !== 'cancelled'}
              variant="post"
              onDisplayChange={setBodyWantsTranslated}
              fetcher={(target, opts) =>
                api<TranslateApiResponse>(`/api/posts/${post.id}/translate`, {
                  method: 'POST',
                  body: { lang: target, ...(opts?.force ? { force: true } : {}) },
                })
              }
              renderText={(_displayText, linkifiedNode) => (
                <div
                  role="link"
                  tabIndex={0}
                  onClick={() => navigate(`/p/${post.id}`)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault()
                      navigate(`/p/${post.id}`)
                    }
                  }}
                  className="block cursor-pointer group/link"
                >
                  <p className="whitespace-pre-wrap break-words text-[14.5px] leading-relaxed text-stone-800 transition group-hover/link:text-stone-950 dark:text-stone-200 dark:group-hover/link:text-white">
                    {linkifiedNode}
                  </p>
                </div>
              )}
            />
          </div>

          {/* Single metadata line */}
          <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs text-stone-500 dark:text-stone-400">
            {post.cutoff_at != null && (
              <span className="inline-flex flex-wrap items-center gap-x-1.5 gap-y-1 tabular-nums">
                <span className="inline-flex items-center gap-1 whitespace-nowrap">
                  <IconClock size={13} className="shrink-0 text-stone-400" />
                  <span>
                    {t('cutoffLabel')} {formatClock(post.cutoff_at, lang)}
                  </span>
                </span>
                {countdown && !closedish && (
                  <span
                    className={`inline-flex shrink-0 items-center whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-bold leading-snug ${
                      countdown.urgent
                        ? 'bg-amber-100 text-amber-800 dark:bg-amber-500/20 dark:text-amber-300'
                        : 'bg-orange-50 text-orange-700 dark:bg-orange-500/15 dark:text-orange-300'
                    }`}
                  >
                    {countdown.label}
                  </span>
                )}
              </span>
            )}
            {post.pickup_at != null && (
              <span className="inline-flex items-center gap-1 whitespace-nowrap font-semibold text-orange-700 tabular-nums dark:text-orange-300">
                {t('pickupTimeLabel')} {formatClock(post.pickup_at, lang)}
              </span>
            )}
            {post.meet_at != null && (
              <span className="inline-flex items-center gap-1 whitespace-nowrap tabular-nums">
                {t('meetLabel', { time: formatClock(post.meet_at, lang) })}
              </span>
            )}
            {(post.pickup_point_name || post.area) && (
              <span className="inline-flex min-w-0 items-center gap-1 break-words">
                <IconMapPin size={13} className="shrink-0 text-stone-400" />
                <InlineTranslate
                  text={post.pickup_point_name || post.area}
                  targetLang={lang}
                  active={cardFieldsTranslated}
                  linkify={false}
                />
                {post.pickup_point_name && post.area ? (
                  <>
                    {' · '}
                    <InlineTranslate
                      text={post.area}
                      targetLang={lang}
                      active={cardFieldsTranslated}
                      linkify={false}
                    />
                  </>
                ) : null}
              </span>
            )}
            {!post.store_name && post.fee_offered != null && (
              <span className="inline-flex items-center gap-1 whitespace-nowrap rounded-full bg-emerald-50 px-2 py-0.5 font-bold text-emerald-700 ring-1 ring-emerald-200/70 tabular-nums dark:bg-emerald-500/15 dark:text-emerald-300">
                {t('feeBadge', { fee: post.fee_offered })}
              </span>
            )}
            <span className="ml-auto shrink-0 whitespace-nowrap text-[11px] text-stone-400">
              {formatRelative(post.created_at, now, lang)}
            </span>
          </div>

          {/* Capacity progress bar (when offer has seat cap) */}
          {seatPct != null && (
            <div className="mt-2.5 flex items-center gap-2.5">
              <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-stone-100 dark:bg-stone-800">
                <div
                  className="h-full rounded-full bg-gradient-to-r from-orange-500 to-amber-400 transition-all"
                  style={{ width: `${seatPct}%` }}
                />
              </div>
              <span className="text-[11px] font-bold text-stone-500 tabular-nums dark:text-stone-400">
                {post.join_count} / {post.capacity}
              </span>
            </div>
          )}

          {/* Zone 3: Primary Action Footer */}
          <footer className="mt-3.5 flex flex-wrap items-center gap-2 border-t border-stone-100 pt-3 dark:border-stone-800">
            {signedIn && !closedish && joinable && !joined && !joinOpen && (
              <button
                type="button"
                onClick={() => setJoinOpen(true)}
                className="inline-flex min-h-9 cursor-pointer items-center gap-1.5 rounded-xl bg-gradient-to-r from-orange-600 to-orange-500 px-3.5 py-2 text-xs font-bold text-white shadow-xs transition hover:from-orange-700 hover:to-orange-600 active:scale-[0.98]"
              >
                <IconPlus size={14} />
                {t('actions.join')}
              </button>
            )}

            {signedIn && !closedish && joined && (
              <>
                <span className="inline-flex min-h-9 items-center gap-1 rounded-xl bg-emerald-50 px-3 py-1.5 text-xs font-bold text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300">
                  <IconCheck size={13} />
                  {t('actions.joined', { count: post.join_count })}
                </span>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void act('leave', undefined, t('postPage.leftToast'))}
                  className="min-h-9 cursor-pointer rounded-xl border border-stone-200 bg-white px-3 py-1.5 text-xs font-semibold text-stone-600 hover:bg-stone-50 dark:border-stone-700 dark:bg-stone-800 dark:text-stone-300"
                >
                  {t('actions.leave')}
                </button>
              </>
            )}

            {signedIn && !closedish && helpable && (
              <button
                type="button"
                disabled={busy}
                onClick={() => void act('help', undefined, t('postPage.helpedToast'))}
                className="inline-flex min-h-9 cursor-pointer items-center gap-1.5 rounded-xl bg-sky-600 px-3.5 py-2 text-xs font-bold text-white shadow-xs transition hover:bg-sky-700"
              >
                <IconHand size={14} />
                {t('actions.help')}
              </button>
            )}

            {signedIn && !closedish && isAuthor && (
              <>
                {canClaim && post.help_count > 0 && (
                  <button
                    type="button"
                    onClick={() => void loadDetail()}
                    className="inline-flex min-h-9 cursor-pointer items-center gap-1.5 rounded-xl bg-sky-600 px-3 py-1.5 text-xs font-bold text-white shadow-xs transition hover:bg-sky-700 active:scale-[0.98]"
                  >
                    <span className="h-2 w-2 animate-pulse rounded-full bg-emerald-300" />
                    {t('actions.helpWaitingCta', { count: post.help_count })}
                  </button>
                )}
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void act('close', undefined, t('postPage.closedToast'))}
                  className="min-h-9 cursor-pointer rounded-xl border border-stone-200 bg-white px-3 py-1.5 text-xs font-semibold text-stone-600 hover:bg-stone-50 dark:border-stone-700 dark:bg-stone-800 dark:text-stone-300"
                >
                  {t('actions.close')}
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void act('cancel', undefined, t('postPage.cancelledToast'))}
                  className="min-h-9 cursor-pointer rounded-xl border border-stone-200 bg-white px-3 py-1.5 text-xs font-semibold text-stone-500 hover:border-red-200 hover:bg-red-50 hover:text-red-700 dark:border-stone-700 dark:bg-stone-800 dark:text-stone-400"
                >
                  {t('actions.cancel')}
                </button>
              </>
            )}

            {/* Menu & Quick Drawers */}
            {((post.menu_count ?? 0) > 0 || (post.menu_image_count ?? 0) > 0) && (
              <Link
                to={`/p/${post.id}`}
                className="inline-flex min-h-9 items-center gap-1 rounded-xl bg-amber-50 px-2.5 py-1.5 text-xs font-bold text-amber-800 transition hover:bg-amber-100 dark:bg-amber-500/15 dark:text-amber-300"
              >
                {(post.menu_image_count ?? 0) > 0 && (post.menu_count ?? 0) === 0 ? (
                  <>
                    <IconImage size={13} className="text-orange-600" />
                    {t('menu.photoCountBadge', { count: post.menu_image_count })}
                  </>
                ) : (
                  <>
                    <IconBookOpen size={13} className="text-orange-600" />
                    {t('actions.menuBadge', { count: post.menu_count ?? 0 })}
                    {(post.menu_image_count ?? 0) > 0 ? ` · ${post.menu_image_count}` : ''}
                  </>
                )}
              </Link>
            )}
            {post.menu_url && (
              <a
                href={post.menu_url}
                target="_blank"
                rel="noopener noreferrer"
                onClick={(e) => {
                  if (isTelegramMiniApp() && post.menu_url) {
                    e.preventDefault()
                    tgOpenExternalLink(post.menu_url)
                  }
                }}
                className="inline-flex min-h-9 items-center gap-1 rounded-xl border border-sky-200 bg-sky-50/70 px-2.5 py-1.5 text-xs font-bold text-sky-700 transition hover:bg-sky-100 dark:border-sky-500/30 dark:bg-sky-500/15 dark:text-sky-300"
              >
                <IconGlobe size={12} />
                {t('menu.onlineMenuBtn')}
                <IconExternalLink size={11} />
              </a>
            )}
            {signedIn && isAuthor && post.status !== 'cancelled' && post.status !== 'claimed' && (
              <button
                type="button"
                onClick={() => setCutoffOpen((o) => !o)}
                className={`inline-flex min-h-9 cursor-pointer items-center gap-1 rounded-xl border px-2.5 py-1.5 text-xs font-semibold transition ${
                  cutoffOpen
                    ? 'border-orange-300 bg-orange-50 text-orange-700'
                    : 'border-amber-200 bg-amber-50/70 text-amber-800 hover:border-orange-300 hover:bg-orange-50 hover:text-orange-700 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-300'
                }`}
              >
                <IconClock size={12} />
                {post.status === 'open'
                  ? t('cutoffControl.toggleBtn')
                  : t('cutoffControl.reopenBtn')}
              </button>
            )}
            {signedIn && isAuthor && post.status !== 'cancelled' && post.status !== 'expired' && (
              <Link
                to={`/p/${post.id}?edit=1`}
                className="inline-flex min-h-9 items-center gap-1 rounded-xl border border-stone-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-stone-700 transition hover:border-orange-300 hover:bg-orange-50 hover:text-orange-700 dark:border-stone-700 dark:bg-stone-800 dark:text-stone-200"
              >
                <IconPencil size={12} />
                {t('postEdit.shortBtn')}
              </Link>
            )}
            {isOffer && post.join_count > 0 && (
              <button
                type="button"
                onClick={() => (expanded ? setExpanded(false) : void loadDetail())}
                className="inline-flex min-h-9 cursor-pointer items-center gap-1 rounded-xl px-2.5 py-1.5 text-xs font-semibold text-stone-600 transition hover:bg-stone-100 hover:text-stone-900 dark:text-stone-300 dark:hover:bg-stone-800"
              >
                <IconUsers size={13} className="text-orange-600" />
                {t('actions.joinCount', { count: post.join_count })}
              </button>
            )}
            {isOffer && (post.join_count > 0 || isAuthor) && (
              <button
                type="button"
                onClick={() => void toggleSheet()}
                className="inline-flex min-h-9 cursor-pointer items-center gap-1 rounded-xl px-2.5 py-1.5 text-xs font-semibold text-stone-600 transition hover:bg-stone-100 hover:text-stone-900 dark:text-stone-300 dark:hover:bg-stone-800"
              >
                <IconList size={13} className="text-orange-600" />
                {t('actions.orderSheet')}
              </button>
            )}
            {!isOffer && post.help_count > 0 && (
              <button
                type="button"
                onClick={() => (expanded ? setExpanded(false) : void loadDetail())}
                className="inline-flex min-h-9 cursor-pointer items-center gap-1 rounded-xl px-2.5 py-1.5 text-xs font-semibold text-sky-700 hover:bg-sky-50 dark:text-sky-300 dark:hover:bg-sky-500/15"
              >
                <IconHand size={13} />
                {t('actions.helpCount', { count: post.help_count })}
              </button>
            )}

            <div className="ml-auto flex shrink-0 items-center gap-1">
              <button
                type="button"
                onClick={() => setCommentsOpen((o) => !o)}
                className={`inline-flex min-h-9 shrink-0 cursor-pointer items-center gap-1 whitespace-nowrap rounded-xl px-2.5 py-1.5 text-xs font-semibold transition ${
                  commentsOpen
                    ? 'bg-orange-50 text-orange-700 dark:bg-orange-500/15 dark:text-orange-300'
                    : 'text-stone-600 hover:bg-stone-100 hover:text-stone-900 dark:text-stone-300 dark:hover:bg-stone-800'
                }`}
              >
                <IconMessage size={13} className={commentsOpen ? 'text-orange-600' : 'text-stone-400'} />
                <span>
                  {commentCount > 0
                    ? t('comments.countLabel', { count: commentCount })
                    : t('comments.button')}
                </span>
              </button>
              <Link
                to={`/p/${post.id}`}
                className="inline-flex min-h-9 shrink-0 items-center gap-0.5 whitespace-nowrap rounded-xl px-2.5 py-1.5 text-xs font-semibold text-stone-500 transition hover:bg-stone-100 hover:text-stone-900 dark:text-stone-400 dark:hover:bg-stone-800 dark:hover:text-stone-100"
              >
                {t('actions.openDetail')}
                <IconChevronRight size={14} />
              </Link>
            </div>
          </footer>

          {commentsOpen && (
            <CommentsThread
              postId={post.id}
              postKind={post.kind}
              signedIn={signedIn}
              lang={lang}
              onCountChange={(count) => setCommentCountOverride({ postId: post.id, count })}
              compact
            />
          )}

          {/* Inline quick-join form drawer */}
          {signedIn && !closedish && joinable && !joined && joinOpen && (
            <div className="animate-fw-fade-up mt-3 rounded-2xl border border-orange-200/80 bg-orange-50/40 p-3 dark:border-orange-500/30 dark:bg-orange-500/10">
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-[1fr_auto]">
                <input
                  value={itemText}
                  onChange={(e) => setItemText(e.target.value)}
                  placeholder={t('actions.joinPrompt')}
                  autoFocus
                  className="min-h-10 min-w-0 w-full rounded-xl border border-stone-300 bg-white px-3 py-2 text-base focus:border-orange-500 focus:outline-none focus:ring-2 focus:ring-orange-500/20 sm:text-sm dark:border-stone-700 dark:bg-stone-900"
                />
                <div className="flex items-center gap-2">
                  <div className="flex shrink-0 items-center rounded-xl border border-stone-300 bg-white px-1 py-1 dark:border-stone-700 dark:bg-stone-900">
                    <button
                      type="button"
                      onClick={() => setQty((q) => Math.max(1, q - 1))}
                      className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg text-stone-500 hover:bg-stone-100 dark:hover:bg-stone-800"
                      aria-label="Decrease"
                    >
                      <IconMinus size={13} />
                    </button>
                    <span className="w-7 text-center text-xs font-bold tabular-nums">×{qty}</span>
                    <button
                      type="button"
                      onClick={() => setQty((q) => Math.min(10, q + 1))}
                      className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg text-stone-500 hover:bg-stone-100 dark:hover:bg-stone-800"
                      aria-label="Increase"
                    >
                      <IconPlus size={13} />
                    </button>
                  </div>
                  <input
                    type="number"
                    min={0}
                    value={priceEst}
                    onChange={(e) => setPriceEst(e.target.value)}
                    placeholder={t('actions.pricePrompt')}
                    className="min-h-10 min-w-0 flex-1 rounded-xl border border-stone-300 bg-white px-2.5 py-2 text-base focus:border-orange-500 focus:outline-none sm:w-24 sm:flex-none sm:text-sm dark:border-stone-700 dark:bg-stone-900"
                  />
                </div>
              </div>
              <div className="mt-2.5 flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setJoinOpen(false)}
                  className="min-h-9 cursor-pointer rounded-xl px-3 py-1.5 text-xs font-semibold text-stone-500 hover:bg-stone-100 dark:hover:bg-stone-800"
                >
                  {t('orders.reviewCancel')}
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() =>
                    void act(
                      'join',
                      {
                        itemText: itemText.trim() || null,
                        qty: Math.min(10, Math.max(1, qty)),
                        priceEst: priceEst && Number(priceEst) > 0 ? Math.floor(Number(priceEst)) : null,
                      },
                      t('postPage.joinedToast'),
                    ).then(() => {
                      setItemText('')
                      setQty(1)
                      setPriceEst('')
                      setJoinOpen(false)
                    })
                  }
                  className="min-h-9 cursor-pointer rounded-xl bg-orange-600 px-4 py-1.5 text-xs font-bold text-white shadow-xs hover:bg-orange-700 disabled:opacity-50"
                >
                  {t('actions.join')}
                </button>
              </div>
            </div>
          )}

          {cutoffOpen &&
            signedIn &&
            isAuthor &&
            post.status !== 'cancelled' &&
            post.status !== 'claimed' && (
              <div className="mt-2.5 animate-fw-fade-up">
                <CutoffControlBar
                  compact
                  postId={post.id}
                  status={post.status}
                  cutoffAt={post.cutoff_at}
                  onUpdated={() => {
                    setNow(Date.now())
                    onChanged()
                  }}
                />
              </div>
            )}

          {(claimError || detailError || actionError) && (
            <p
              role="alert"
              className="mt-2.5 flex flex-wrap items-center gap-2 rounded-xl bg-red-50 px-3 py-2 text-xs font-medium text-red-700"
            >
              <span>{claimError ?? actionError ?? t('claimError.detail')}</span>
              {stale && (
                <button
                  type="button"
                  onClick={() => void recheck()}
                  className="cursor-pointer rounded-lg border border-red-300 bg-white px-2 py-0.5 font-semibold text-red-700 hover:bg-red-100"
                >
                  {t('claimError.recheck')}
                </button>
              )}
            </p>
          )}

          {/* Expanded responses */}
          {expanded && detail && (
            <div className="animate-fw-fade-up mt-3 border-t border-stone-100 pt-3 dark:border-stone-800">
              {detail.claim && (
                <p
                  role="status"
                  className="mb-2 rounded-xl bg-sky-50 px-3 py-1.5 text-xs font-semibold text-sky-800 dark:bg-sky-500/15 dark:text-sky-300"
                >
                  {t('claimedBuyer', { name: detail.claim.responder_name })}
                </p>
              )}
              <ul className="space-y-1.5 text-xs">
                {detail.responses
                  .filter((r) => (isOffer ? r.kind === 'join' : r.kind === 'help'))
                  .map((r) => (
                  <li key={r.id} className="flex flex-wrap items-center gap-2 rounded-xl bg-stone-50/80 px-2.5 py-2 dark:bg-stone-800/60">
                    <span className="font-bold text-stone-800 dark:text-stone-100">{r.user_name}</span>
                    {r.kind === 'join' &&
                      !(r.item_text && !r.item_text.includes('+') && /[×xX*]\s*\d{1,2}\s*$/.test(r.item_text.trim())) && (
                      <span className="rounded bg-orange-100 px-1.5 py-0.5 font-bold text-orange-800 tabular-nums dark:bg-orange-500/20 dark:text-orange-300">
                        {r.item_text?.includes('+')
                          ? lang === 'en'
                            ? `${r.qty} items`
                            : `共 ${r.qty} 份`
                          : `×${r.qty}`}
                      </span>
                    )}
                    {r.item_text && (
                      <span className="text-stone-700 dark:text-stone-200">
                        <InlineTranslate
                          text={r.item_text}
                          targetLang={lang}
                          active={cardFieldsTranslated}
                          showOriginalSubtle
                          linkify={false}
                        />
                      </span>
                    )}
                    {r.price_est != null && (
                      <span className="text-stone-500 tabular-nums">NT${r.price_est}</span>
                    )}
                    {r.note && (
                      <span className="text-stone-400">
                        (
                        <InlineTranslate
                          text={r.note}
                          targetLang={lang}
                          active={cardFieldsTranslated}
                        />
                        )
                      </span>
                    )}
                    {r.can_chat && (
                      <Link
                        to={`/p/${post.id}?chat=${encodeURIComponent(r.id)}`}
                        className={`ml-auto inline-flex items-center gap-1 rounded-lg px-2 py-0.5 text-[11px] font-bold transition ${
                          (r.unread_messages ?? 0) > 0
                            ? 'bg-sky-600 text-white hover:bg-sky-700'
                            : 'bg-sky-50 text-sky-700 hover:bg-sky-100 dark:bg-sky-500/15 dark:text-sky-300'
                        }`}
                      >
                        <IconMessage size={11} />
                        {t('orders.chatCta')}
                        {(r.unread_messages ?? 0) > 0 && (
                          <span className="rounded-full bg-white px-1 text-[10px] text-sky-700">
                            {r.unread_messages}
                          </span>
                        )}
                      </Link>
                    )}
                    {canClaim && r.kind === 'help' && r.user_id && (
                      <button
                        type="button"
                        onClick={() => void claim(r.user_id!)}
                        disabled={claiming}
                        className="ml-auto cursor-pointer rounded-lg bg-sky-600 px-2.5 py-1 text-xs font-bold text-white hover:bg-sky-700 disabled:opacity-50"
                      >
                        {t('actions.claim')}
                      </button>
                    )}
                  </li>
                ))}
                {detail.responses.length === 0 && <li className="text-stone-400">—</li>}
              </ul>
            </div>
          )}

          {/* Inline Order Sheet */}
          {sheet && (
            <div className="animate-fw-fade-up mt-3 rounded-2xl border border-orange-200/70 bg-orange-50/40 p-3.5 text-xs dark:border-orange-500/30 dark:bg-orange-500/10">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-bold text-orange-900 dark:text-orange-200">{t('orderSheetTitle')}</span>
                {sheet.store_name && <span className="text-stone-500">{sheet.store_name}</span>}
                <button
                  type="button"
                  onClick={copySheet}
                  className="ml-auto inline-flex cursor-pointer items-center gap-1 rounded-lg border border-orange-200 bg-white px-2.5 py-1 font-semibold text-orange-700 hover:bg-orange-50 dark:border-orange-500/30 dark:bg-stone-900 dark:text-orange-300"
                >
                  {copied ? <IconCheck size={12} /> : <IconCopy size={12} />}
                  {copied ? t('actions.copied') : t('actions.copyList')}
                </button>
              </div>
              {sheet.lines.length === 0 && !sheet.others && (
                <p className="mt-2 text-stone-400">—</p>
              )}
              <ul className="mt-2 space-y-2">
                {sheet.lines.map((l, i) => (
                  <li key={`${l.item ?? 'none'}-${i}`}>
                    <div className="font-bold text-stone-900 dark:text-stone-100">
                      {i + 1}.{' '}
                      {l.item ? (
                        <InlineTranslate
                          text={l.item}
                          targetLang={lang}
                          active={cardFieldsTranslated}
                          showOriginalSubtle
                          linkify={false}
                        />
                      ) : (
                        t('unspecifiedItem')
                      )}{' '}
                      ×{l.qty}
                      {l.subtotal != null && (
                        <span className="ml-2 font-semibold text-stone-500 tabular-nums">
                          NT${l.subtotal}
                        </span>
                      )}
                    </div>
                    <ul className="ml-4 mt-0.5 text-stone-600 dark:text-stone-300">
                      {l.buyers.map((b, j) => (
                        <li key={`${b.user_name}-${j}`}>
                          · {b.user_name} ×{b.qty}
                          {b.note ? (
                            <>
                              （
                              <InlineTranslate
                                text={b.note}
                                targetLang={lang}
                                active={cardFieldsTranslated}
                              />
                              ）
                            </>
                          ) : null}
                          {b.price_est != null && (
                            <span className="text-stone-400"> NT${b.price_est}</span>
                          )}
                        </li>
                      ))}
                    </ul>
                  </li>
                ))}
              </ul>
              {sheet.others && (
                <p className="mt-2 text-stone-500">
                  {t('postPage.othersSummary', {
                    people: sheet.others.people,
                    qty: sheet.others.qty,
                  })}
                </p>
              )}
              {sheet.total != null && (
                <p className="mt-2.5 border-t border-orange-200/60 pt-2 font-bold text-stone-900 tabular-nums dark:border-orange-500/20 dark:text-stone-100">
                  {t('totalLabel')}
                  {sheet.partial ? ' ≈' : ':'} NT${sheet.total}
                  {sheet.partial && (
                    <span className="ml-1 font-normal text-stone-400">{t('totalPartial')}</span>
                  )}
                </p>
              )}
            </div>
          )}
        </div>
      </article>

      <ShareSheet
        post={post}
        lang={lang}
        items={detail?.structured}
        open={shareOpen}
        onClose={() => setShareOpen(false)}
      />

      <ReportModal
        open={reportOpen}
        onClose={() => setReportOpen(false)}
        kind="post"
        targetId={post.id}
        targetPreview={`${post.author_name}：${post.body}`}
        onSubmitted={() => setReported(true)}
      />

      <ReputationModal
        open={repOpen}
        onClose={() => setRepOpen(false)}
        postId={post.id}
        fallbackName={post.author_name}
        lang={lang}
      />
    </>
  )
})
