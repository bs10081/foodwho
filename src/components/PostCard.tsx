import { memo, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Link, useNavigate } from 'react-router'

import { api, ApiError } from '../lib/api.ts'
import { invalidateCache, prefetchPost, primePostFromFeed, useMe } from '../lib/cache.ts'
import { isTelegramMiniApp, tgOpenExternalLink } from '../lib/telegram.ts'
import { storeMapsHref, type FeedPost, type OrderSheet, type PostDetail } from '../lib/feed-types.ts'
import { copyToClipboard } from '../lib/share.ts'
import {
  avatarInitial,
  avatarTone,
  formatClock,
  formatCountdown,
  formatRelative,
} from '../lib/time.ts'
import { CommentsThread, ReactionBar } from './CommentsSection.tsx'
import { CutoffControlBar } from './CutoffControlBar.tsx'
import { InlineTranslate } from './InlineTranslate.tsx'
import { ReputationBadge, ReputationModal } from './ReputationCard.tsx'
import { ReportModal } from './ReportModal.tsx'
import { ShareSheet } from './ShareSheet.tsx'
import { TranslateText } from './TranslateText.tsx'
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
  const [confirmHide, setConfirmHide] = useState(false)
  const [hiding, setHiding] = useState(false)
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
          {/* Card Header */}
          <header className="flex items-start justify-between gap-2 text-xs">
            <div className="flex min-w-0 flex-1 items-start gap-2">
              <span
                className={`mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[11px] font-bold ${avatarTone(post.author_name)}`}
              >
                {avatarInitial(post.author_name)}
              </span>

              <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setRepOpen(true)}
                  className="max-w-full cursor-pointer truncate font-bold text-stone-900 underline-offset-2 hover:underline"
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
                      ? 'whitespace-nowrap rounded-full bg-orange-100/90 px-2 py-0.5 text-[11px] font-bold text-orange-800'
                      : 'whitespace-nowrap rounded-full bg-sky-100/90 px-2 py-0.5 text-[11px] font-bold text-sky-800'
                  }
                >
                  {t(`kind.${post.kind}`)}
                </span>
                {post.school_name && (
                  <span className="inline-flex max-w-full items-center gap-0.5 rounded-full bg-indigo-50 px-2 py-0.5 text-[11px] font-medium text-indigo-700">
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
                  <span className="whitespace-nowrap rounded-full bg-emerald-50 px-2 py-0.5 text-[11px] font-bold text-emerald-700">
                    {t('mineBadge')}
                  </span>
                )}
              </div>
            </div>

            <div className="flex shrink-0 items-center gap-1.5">
              <span
                className={`inline-flex items-center gap-1 whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-semibold ring-1 ring-inset ${
                  STATUS_STYLE[effectiveStatus] ?? ''
                }`}
              >
                {effectiveStatus === 'open' && (
                  <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
                )}
                {t(`status.${effectiveStatus}`)}
              </span>
              <button
                type="button"
                onClick={() => setShareOpen(true)}
                className="flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-full text-stone-400 transition hover:bg-stone-100 hover:text-orange-600"
                title={t('share.button')}
                aria-label={t('share.button')}
              >
                <IconShare size={15} />
              </button>
            </div>
          </header>

          {/* Store pill + Google Maps button + Body */}
          <div className="mt-3">
            {post.store_name && (() => {
              const mapsHref = storeMapsHref(post.store_maps_uri, post.store_name)
              return (
                <div className="mb-1.5 flex flex-wrap items-center gap-1.5">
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
                      Google Maps
                      <IconExternalLink size={10} className="opacity-65" />
                    </a>
                  )}
                  {post.fee_offered != null && (
                    <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2.5 py-1 text-xs font-bold text-emerald-700 ring-1 ring-emerald-200/70 tabular-nums">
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
                  <p className="whitespace-pre-wrap break-words text-[14.5px] leading-relaxed text-stone-800 transition group-hover/link:text-stone-950">
                    {linkifiedNode}
                  </p>
                </div>
              )}
            />
          </div>

          {/* Metadata pills strip */}
          <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs text-stone-500">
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
                        ? 'bg-amber-100 text-amber-800'
                        : 'bg-orange-50 text-orange-700'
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
              <span className="inline-flex items-center gap-1 whitespace-nowrap rounded-full bg-emerald-50 px-2 py-0.5 font-bold text-emerald-700 ring-1 ring-emerald-200/70 tabular-nums">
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
              <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-stone-100">
                <div
                  className="h-full rounded-full bg-gradient-to-r from-orange-500 to-amber-400 transition-all"
                  style={{ width: `${seatPct}%` }}
                />
              </div>
              <span className="text-[11px] font-bold text-stone-500 tabular-nums">
                {post.join_count} / {post.capacity}
              </span>
            </div>
          )}

          {/* Action Row */}
          <footer className="mt-3.5 flex flex-wrap items-center gap-2 border-t border-stone-100 pt-3">
            {/* Primary interactive buttons */}
            {signedIn && !closedish && joinable && !joined && !joinOpen && (
              <button
                type="button"
                onClick={() => setJoinOpen(true)}
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl bg-gradient-to-r from-orange-600 to-orange-500 px-3.5 py-2 text-xs font-bold text-white shadow-xs transition hover:from-orange-700 hover:to-orange-600 active:scale-[0.98]"
              >
                <IconPlus size={14} />
                {t('actions.join')}
              </button>
            )}

            {signedIn && !closedish && joined && (
              <>
                <span className="inline-flex items-center gap-1 rounded-xl bg-emerald-50 px-3 py-1.5 text-xs font-bold text-emerald-700">
                  <IconCheck size={13} />
                  {t('actions.joined', { count: post.join_count })}
                </span>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void act('leave', undefined, t('postPage.leftToast'))}
                  className="cursor-pointer rounded-xl border border-stone-200 bg-white px-3 py-1.5 text-xs font-semibold text-stone-600 hover:bg-stone-50"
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
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl bg-sky-600 px-3.5 py-2 text-xs font-bold text-white shadow-xs transition hover:bg-sky-700"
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
                    className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl bg-sky-600 px-3 py-1.5 text-xs font-bold text-white shadow-xs transition hover:bg-sky-700 active:scale-[0.98]"
                  >
                    <span className="h-2 w-2 animate-pulse rounded-full bg-emerald-300" />
                    {t('actions.helpWaitingCta', { count: post.help_count })}
                  </button>
                )}
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void act('close', undefined, t('postPage.closedToast'))}
                  className="cursor-pointer rounded-xl border border-stone-200 bg-white px-3 py-1.5 text-xs font-semibold text-stone-600 hover:bg-stone-50"
                >
                  {t('actions.close')}
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void act('cancel', undefined, t('postPage.cancelledToast'))}
                  className="cursor-pointer rounded-xl border border-stone-200 bg-white px-3 py-1.5 text-xs font-semibold text-stone-500 hover:border-red-200 hover:bg-red-50 hover:text-red-700"
                >
                  {t('actions.cancel')}
                </button>
              </>
            )}

            {/* Stats & quick drawers */}
            {((post.menu_count ?? 0) > 0 || (post.menu_image_count ?? 0) > 0) && (
              <Link
                to={`/p/${post.id}`}
                className="inline-flex items-center gap-1 rounded-xl bg-amber-50 px-2.5 py-1.5 text-xs font-bold text-amber-800 transition hover:bg-amber-100"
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
                    {(post.menu_image_count ?? 0) > 0 ? ` · ${post.menu_image_count}📷` : ''}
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
                className="inline-flex items-center gap-1 rounded-xl border border-sky-200 bg-sky-50/70 px-2.5 py-1.5 text-xs font-bold text-sky-700 transition hover:bg-sky-100"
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
                className={`inline-flex cursor-pointer items-center gap-1 rounded-xl border px-2.5 py-1.5 text-xs font-semibold transition ${
                  cutoffOpen
                    ? 'border-orange-300 bg-orange-50 text-orange-700'
                    : 'border-amber-200 bg-amber-50/70 text-amber-800 hover:border-orange-300 hover:bg-orange-50 hover:text-orange-700'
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
                className="inline-flex items-center gap-1 rounded-xl border border-stone-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-stone-700 transition hover:border-orange-300 hover:bg-orange-50 hover:text-orange-700"
              >
                <IconPencil size={12} />
                {t('postEdit.shortBtn')}
              </Link>
            )}
            {isOffer && post.join_count > 0 && (
              <button
                type="button"
                onClick={() => (expanded ? setExpanded(false) : void loadDetail())}
                className="inline-flex cursor-pointer items-center gap-1 rounded-xl px-2.5 py-1.5 text-xs font-semibold text-stone-600 transition hover:bg-stone-100 hover:text-stone-900"
              >
                <IconUsers size={13} className="text-orange-600" />
                {t('actions.joinCount', { count: post.join_count })}
              </button>
            )}
            {isOffer && (post.join_count > 0 || isAuthor) && (
              <button
                type="button"
                onClick={() => void toggleSheet()}
                className="inline-flex cursor-pointer items-center gap-1 rounded-xl px-2.5 py-1.5 text-xs font-semibold text-stone-600 transition hover:bg-stone-100 hover:text-stone-900"
              >
                <IconList size={13} className="text-orange-600" />
                {t('actions.orderSheet')}
              </button>
            )}
            {!isOffer && post.help_count > 0 && (
              <button
                type="button"
                onClick={() => (expanded ? setExpanded(false) : void loadDetail())}
                className="inline-flex cursor-pointer items-center gap-1 rounded-xl px-2.5 py-1.5 text-xs font-semibold text-sky-700 hover:bg-sky-50"
              >
                <IconHand size={13} />
                {t('actions.helpCount', { count: post.help_count })}
              </button>
            )}

            {/* Open dedicated page + Comments toggle */}
            <div className="ml-auto flex shrink-0 items-center gap-1">
              <button
                type="button"
                onClick={() => setCommentsOpen((o) => !o)}
                className={`inline-flex shrink-0 cursor-pointer items-center gap-1 whitespace-nowrap rounded-xl px-2.5 py-1.5 text-xs font-semibold transition ${
                  commentsOpen
                    ? 'bg-orange-50 text-orange-700'
                    : 'text-stone-600 hover:bg-stone-100 hover:text-stone-900'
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
                className="inline-flex shrink-0 items-center gap-0.5 whitespace-nowrap rounded-xl px-2.5 py-1.5 text-xs font-semibold text-stone-500 transition hover:bg-stone-100 hover:text-stone-900"
              >
                {t('actions.openDetail')}
                <IconChevronRight size={14} />
              </Link>
            </div>
          </footer>

          {/* 1-tap campus reactions + inline latest comment preview */}
          <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2">
            <ReactionBar
              postId={post.id}
              initialCounts={post.reactions}
              initialMine={post.my_reactions}
              signedIn={signedIn}
            />
          </div>

          {!commentsOpen && post.latest_comments && post.latest_comments.length > 0 && (
            <div
              role="button"
              tabIndex={0}
              onClick={() => setCommentsOpen(true)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault()
                  setCommentsOpen(true)
                }
              }}
              className="mt-2.5 block w-full cursor-pointer rounded-2xl bg-stone-50/90 px-3 py-2 text-left text-xs transition hover:bg-stone-100/80"
            >
              <ul className="space-y-1">
                {post.latest_comments.map((cm) => (
                  <li key={cm.id} className="break-words text-stone-600">
                    <span className="font-bold text-stone-800">{cm.author_name}</span>{' '}
                    <InlineTranslate
                      text={cm.body}
                      targetLang={lang}
                      active={cardFieldsTranslated}
                    />
                  </li>
                ))}
              </ul>
              {commentCount > post.latest_comments.length && (
                <span className="mt-1 inline-block text-[11px] font-semibold text-orange-600">
                  {t('comments.viewAll', { count: commentCount })}
                </span>
              )}
            </div>
          )}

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
            <div className="animate-fw-fade-up mt-3 rounded-2xl border border-orange-200/80 bg-orange-50/40 p-3">
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-[1fr_auto]">
                <input
                  value={itemText}
                  onChange={(e) => setItemText(e.target.value)}
                  placeholder={t('actions.joinPrompt')}
                  autoFocus
                  className="min-w-0 w-full rounded-xl border border-stone-300 bg-white px-3 py-2 text-sm focus:border-orange-500 focus:outline-none focus:ring-2 focus:ring-orange-500/20"
                />
                <div className="flex items-center gap-2">
                  <div className="flex shrink-0 items-center rounded-xl border border-stone-300 bg-white px-1 py-1">
                    <button
                      type="button"
                      onClick={() => setQty((q) => Math.max(1, q - 1))}
                      className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-lg text-stone-500 hover:bg-stone-100"
                      aria-label="Decrease"
                    >
                      <IconMinus size={13} />
                    </button>
                    <span className="w-7 text-center text-xs font-bold tabular-nums">×{qty}</span>
                    <button
                      type="button"
                      onClick={() => setQty((q) => Math.min(10, q + 1))}
                      className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-lg text-stone-500 hover:bg-stone-100"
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
                    className="min-w-0 flex-1 rounded-xl border border-stone-300 bg-white px-2.5 py-2 text-sm focus:border-orange-500 focus:outline-none sm:w-24 sm:flex-none"
                  />
                </div>
              </div>
              <div className="mt-2.5 flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setJoinOpen(false)}
                  className="cursor-pointer rounded-xl px-3 py-1.5 text-xs font-semibold text-stone-500 hover:bg-stone-100"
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
                  className="cursor-pointer rounded-xl bg-orange-600 px-4 py-1.5 text-xs font-bold text-white shadow-xs hover:bg-orange-700 disabled:opacity-50"
                >
                  {t('actions.join')}
                </button>
              </div>
            </div>
          )}

          {/* Secondary actions: Private request / Report / Block / Inline Admin */}
          {(signedIn && ((!isAuthor && post.author_id != null) || isAdmin)) && (
            <div className="mt-2.5 flex flex-wrap items-center gap-3 text-[11px] text-stone-400">
              {!isAuthor && post.author_id != null && (
                <>
                  <Link
                    to={`/requests?to=${post.author_id}&toName=${encodeURIComponent(post.author_name)}&post=${post.id}`}
                    className="inline-flex items-center gap-1 font-semibold text-orange-600 hover:text-orange-700"
                  >
                    <IconSend size={11} />
                    {t('actions.sendRequest')}
                  </Link>
                  <button
                    type="button"
                    onClick={() => setReportOpen(true)}
                    disabled={reported}
                    className="inline-flex cursor-pointer items-center gap-1 hover:text-red-600 disabled:cursor-default"
                  >
                    <IconFlag size={11} />
                    {reported ? t('actions.reported') : t('actions.report')}
                  </button>
                  <button
                    type="button"
                    onClick={() => void blockAuthor()}
                    className="inline-flex cursor-pointer items-center gap-1 hover:text-stone-600"
                  >
                    <IconBan size={11} />
                    {t('actions.blockAuthor')}
                  </button>
                </>
              )}
              {isAdmin && (
                <div className="ml-auto flex items-center gap-1.5">
                  {confirmHide ? (
                    <>
                      <button
                        type="button"
                        disabled={hiding}
                        onClick={() => void adminHidePost()}
                        className="cursor-pointer rounded-lg bg-red-600 px-2 py-0.5 font-bold text-white hover:bg-red-700 disabled:opacity-50"
                      >
                        {t('adminMod.confirmHide')}
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmHide(false)}
                        className="cursor-pointer rounded-lg bg-stone-100 px-2 py-0.5 font-semibold text-stone-600 hover:bg-stone-200"
                      >
                        {t('actions.cancel')}
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setConfirmHide(true)}
                      className="inline-flex cursor-pointer items-center gap-1 rounded-lg bg-stone-100 px-2 py-0.5 font-semibold text-stone-600 hover:bg-red-50 hover:text-red-700"
                    >
                      <IconShield size={11} />
                      {t('adminMod.hidePost')}
                    </button>
                  )}
                </div>
              )}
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
            <div className="animate-fw-fade-up mt-3 border-t border-stone-100 pt-3">
              {detail.claim && (
                <p
                  role="status"
                  className="mb-2 rounded-xl bg-sky-50 px-3 py-1.5 text-xs font-semibold text-sky-800"
                >
                  {t('claimedBuyer', { name: detail.claim.responder_name })}
                </p>
              )}
              <ul className="space-y-1.5 text-xs">
                {detail.responses
                  .filter((r) => (isOffer ? r.kind === 'join' : r.kind === 'help'))
                  .map((r) => (
                  <li key={r.id} className="flex flex-wrap items-center gap-2 rounded-xl bg-stone-50/80 px-2.5 py-2">
                    <span className="font-bold text-stone-800">{r.user_name}</span>
                    {r.kind === 'join' && (
                      <span className="rounded bg-orange-100 px-1.5 py-0.5 font-bold text-orange-800 tabular-nums">
                        ×{r.qty}
                      </span>
                    )}
                    {r.item_text && (
                      <span className="text-stone-700">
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
                            : 'bg-sky-50 text-sky-700 hover:bg-sky-100'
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
            <div className="animate-fw-fade-up mt-3 rounded-2xl border border-orange-200/70 bg-orange-50/40 p-3.5 text-xs">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-bold text-orange-900">{t('orderSheetTitle')}</span>
                {sheet.store_name && <span className="text-stone-500">{sheet.store_name}</span>}
                <button
                  type="button"
                  onClick={copySheet}
                  className="ml-auto inline-flex cursor-pointer items-center gap-1 rounded-lg border border-orange-200 bg-white px-2.5 py-1 font-semibold text-orange-700 hover:bg-orange-50"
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
                    <div className="font-bold text-stone-900">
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
                    <ul className="ml-4 mt-0.5 text-stone-600">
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
                <p className="mt-2.5 border-t border-orange-200/60 pt-2 font-bold text-stone-900 tabular-nums">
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
