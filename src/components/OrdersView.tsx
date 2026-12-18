import { useEffect, useMemo, useRef, useState } from 'react'
import { Link, useLocation, useSearchParams } from 'react-router'
import { useTranslation } from 'react-i18next'

import { api, ApiError, type OrderRow, type OrdersMine } from '../lib/api.ts'
import { compressMenuPhoto, MENU_IMAGE_ACCEPT } from '../lib/image-upload.ts'
import { invalidateCache, mutateCache, useCachedQuery } from '../lib/cache.ts'
import { tgHapticNotify, tgHapticSelection } from '../lib/telegram.ts'
import { useRealtime } from '../lib/use-realtime.ts'
import { formatClock, formatRelative } from '../lib/time.ts'
import { InlineTranslate } from './InlineTranslate.tsx'
import { APP_VERSION_LABEL } from '../lib/changelog.ts'
import { OrderExtras } from './OrderExtras.tsx'
import { OrderShareInfoCard } from './OrderShareInfoCard.tsx'
import { CutoffControlBar } from './CutoffControlBar.tsx'
import { ReputationModal } from './ReputationCard.tsx'
import { TranslateText } from './TranslateText.tsx'
import { UserAvatar } from './UserAvatar.tsx'
import {
  normalizeTargetLang,
  requestBatchTextTranslations,
  useAutoTranslate,
  type TranslateApiResponse,
  type TranslateContext,
} from '../lib/translate.ts'
import { useToast } from '../lib/toast-context.ts'
import {
  IconAlertCircle,
  IconCheck,
  IconCheckCircle,
  IconChevronDown,
  IconChevronRight,
  IconClock,
  IconDollar,
  IconMapPin,
  IconMinus,
  IconNavigation,
  IconPackageCheck,
  IconPencil,
  IconPlus,
  IconReceipt,
  IconShoppingBag,
  IconShoppingCart,
  IconSmile,
  IconSparkles,
  IconStar,
  IconThumbsUp,
  IconTruck,
  IconUsers,
  IconXCircle,
} from './Icons.tsx'

const STATUS_ICON_MAP: Record<string, typeof IconClock> = {
  requested: IconClock,
  accepted: IconCheck,
  buying: IconShoppingCart,
  bought: IconPackageCheck,
  at_pickup: IconNavigation,
  picked_up: IconShoppingBag,
  settled: IconCheckCircle,
  cancelled: IconXCircle,
  expired: IconClock,
}

const ACTION_NEXT_STATUS: Record<string, string> = {
  start_buying: 'buying',
  mark_bought: 'bought',
  arrived: 'at_pickup',
  picked_up: 'picked_up',
  settle: 'settled',
  cancel: 'cancelled',
  decline: 'cancelled',
  runner_released: 'cancelled',
}

const FLOW: string[] = ['accepted', 'buying', 'bought', 'at_pickup', 'picked_up', 'settled']
const ACTIVE_SET = new Set(['accepted', 'buying', 'bought', 'at_pickup', 'picked_up'])

function StatusSteps({ status, needsReview }: { status: string; needsReview?: boolean }) {
  const { t } = useTranslation('feed')
  const StatusIcon = STATUS_ICON_MAP[status] ?? IconClock
  if (status === 'cancelled' || status === 'expired') {
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-stone-100 px-2.5 py-1 text-xs font-semibold text-stone-500">
        <StatusIcon size={12} />
        {t(`orders.status.${status}`)}
      </span>
    )
  }
  const idx = FLOW.indexOf(status)
  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <span
            className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-bold ${
              status === 'settled'
                ? 'bg-emerald-50 text-emerald-700'
                : 'bg-orange-50 text-orange-700'
            }`}
          >
            <StatusIcon size={12} />
            {t(`orders.status.${status}`)}
          </span>
          {needsReview && (
            <span className="inline-flex items-center gap-0.5 rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-bold text-amber-800">
              <IconStar size={10} className="fill-amber-400 text-amber-500" />
              {t('orders.needsReviewBadge')}
            </span>
          )}
        </div>
        <span className="text-[11px] font-semibold text-stone-400 tabular-nums">
          {Math.max(1, idx + 1)}/{FLOW.length}
        </span>
      </div>
      <ol className="flex items-center gap-1" aria-label={t('orders.flowLabel')}>
        {FLOW.map((s, i) => (
          <li key={s} className="flex flex-1 items-center">
            <span
              title={t(`orders.status.${s}`)}
              className={`h-1.5 w-full rounded-full transition-colors ${
                i < idx
                  ? 'bg-emerald-500'
                  : i === idx
                    ? status === 'settled'
                      ? 'bg-emerald-500'
                      : 'bg-orange-500'
                    : 'bg-stone-200'
              }`}
            />
          </li>
        ))}
      </ol>
    </div>
  )
}

function OrderCard({
  row,
  lang,
  isFocused = false,
  focusNonce = '',
  defaultChatOpen = false,
  onAct,
  onProgress,
  onEditOrder,
  onRefresh,
}: {
  row: OrderRow
  lang: string
  isFocused?: boolean
  focusNonce?: string
  defaultChatOpen?: boolean
  onAct: (r: OrderRow, action: string, extra?: Record<string, unknown>) => Promise<void>
  onProgress: (r: OrderRow, body: Record<string, unknown>) => Promise<void>
  onEditOrder: (r: OrderRow, body: Record<string, unknown>) => Promise<void>
  onRefresh: () => Promise<void>
}) {
  const { t } = useTranslation('feed')
  const { toast } = useToast()
  const o = row.order
  const isActive = ACTIVE_SET.has(o.status)

  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [justSettled, setJustSettled] = useState(false)
  const [repOpen, setRepOpen] = useState(false)
  const [now] = useState(() => Date.now())

  // Unified Runner / Buyer progress + detail + bidirectional order editor
  const [panelMode, setPanelMode] = useState<
    'closed' | 'runner_progress' | 'buyer_complete' | 'note' | 'edit_order'
  >('closed')
  const [targetAction, setTargetAction] = useState<string>('progress_update')
  const [price, setPrice] = useState('')
  const [pickupLocation, setPickupLocation] = useState('')
  const [detailText, setDetailText] = useState('')
  const [etaMinutes, setEtaMinutes] = useState<number | null>(null)

  // Order-edit fields (both buyer & runner)
  const [editItem, setEditItem] = useState('')
  const [editQty, setEditQty] = useState(1)
  const [editNote, setEditNote] = useState('')
  const [editPriceEst, setEditPriceEst] = useState('')
  const [editPriceActual, setEditPriceActual] = useState('')
  const [editFee, setEditFee] = useState('')

  const buyerItemLocked =
    row.role === 'buyer' && o.status !== 'requested' && o.status !== 'accepted'
  const canEditFee =
    row.role === 'runner' ||
    (row.role === 'buyer' && !buyerItemLocked && row.post.kind === 'request')

  const counterparty = row.role === 'buyer' ? row.post.runner_name : row.post.buyer_name
  const postTarget = row.post.id == null ? '/requests' : `/p/${row.post.id}`

  function resetComposer() {
    setPanelMode('closed')
    setPrice('')
    setPickupLocation('')
    setDetailText('')
    setEtaMinutes(null)
    setError(null)
  }

  function openEditOrderPanel() {
    setEditItem(o.item_text ?? '')
    setEditQty(Math.max(1, o.qty || 1))
    setEditNote(o.note ?? '')
    setEditPriceEst(o.meal_price_est != null ? String(o.meal_price_est) : '')
    setEditPriceActual(o.meal_price_actual != null ? String(o.meal_price_actual) : '')
    setEditFee(String(o.fee_amount ?? 0))
    setError(null)
    setPanelMode('edit_order')
  }

  async function submitEditOrder(e: React.FormEvent) {
    e.preventDefault()
    setBusy(true)
    setError(null)
    try {
      const numEst =
        editPriceEst.trim() !== '' ? Math.max(0, Math.floor(Number(editPriceEst))) : null
      const numActual =
        editPriceActual.trim() !== '' ? Math.max(0, Math.floor(Number(editPriceActual))) : null
      const numFee = editFee.trim() !== '' ? Math.min(500, Math.max(0, Math.floor(Number(editFee)))) : 0

      const body: Record<string, unknown> = {
        note: editNote.trim() || null,
      }
      if (!buyerItemLocked) {
        body.itemText = editItem.trim() || null
        body.qty = Math.min(10, Math.max(1, editQty))
        body.mealPriceEst = numEst != null && !Number.isNaN(numEst) ? numEst : null
      }
      if (row.role === 'runner' || buyerItemLocked) {
        body.mealPriceActual = numActual != null && !Number.isNaN(numActual) ? numActual : null
      }
      if (canEditFee && !Number.isNaN(numFee)) {
        body.feeAmount = numFee
      }

      await onEditOrder(row, body)
      resetComposer()
      toast(t('orders.editedToast'))
    } catch (err) {
      if (err instanceof ApiError && err.code === 'capacity_full') {
        setError(t('postPage.capacityFull'))
      } else if (err instanceof ApiError && err.code === 'locked_after_buying') {
        setError(t('orders.lockedAfterBuying'))
      } else {
        setError(t('orders.actionFailed'))
      }
    } finally {
      setBusy(false)
    }
  }

  function openRunnerPanel(defaultAction: string) {
    setTargetAction(defaultAction)
    setPrice(
      o.meal_price_actual != null
        ? String(o.meal_price_actual)
        : o.meal_price_est != null
          ? String(o.meal_price_est)
          : '',
    )
    setPickupLocation(row.latest_detail?.pickup_location ?? row.post.pickup_point_name ?? '')
    setDetailText('')
    setEtaMinutes(null)
    setError(null)
    setPanelMode('runner_progress')
  }

  function openBuyerComplete() {
    setPrice(
      o.meal_price_actual != null
        ? String(o.meal_price_actual)
        : o.meal_price_est != null
          ? String(o.meal_price_est)
          : '',
    )
    setDetailText('')
    setError(null)
    setPanelMode('buyer_complete')
  }

  async function act(action: string, extra?: Record<string, unknown>) {
    setBusy(true)
    setError(null)
    try {
      await onAct(row, action, extra)
      resetComposer()
      if (action === 'settle') {
        setJustSettled(true)
        toast(t('orders.settledToast'))
      } else {
        toast(t('orders.updatedToast'))
      }
    } catch (err) {
      setError(err instanceof ApiError ? t('orders.actionFailed') : t('orders.actionFailed'))
    } finally {
      setBusy(false)
    }
  }

  async function submitProgressPanel(e: React.FormEvent) {
    e.preventDefault()
    const numPrice = price.trim() !== '' ? Math.max(0, Math.floor(Number(price))) : undefined
    const etaAt = etaMinutes != null ? Date.now() + etaMinutes * 60_000 : undefined
    const cleanDetail = detailText.trim() || undefined
    const cleanLoc = pickupLocation.trim() || undefined

    if (panelMode === 'buyer_complete') {
      await act('settle', {
        ...(numPrice !== undefined && !Number.isNaN(numPrice) ? { mealPriceActual: numPrice } : {}),
        ...(cleanDetail ? { detail: cleanDetail } : {}),
      })
      return
    }

    if (panelMode === 'note' || targetAction === 'progress_update') {
      if (!cleanDetail && numPrice === undefined && etaAt === undefined && !cleanLoc) {
        setError(t('orders.progressNeedContent'))
        return
      }
      setBusy(true)
      setError(null)
      try {
        await onProgress(row, {
          ...(cleanDetail ? { detail: cleanDetail } : {}),
          ...(numPrice !== undefined && !Number.isNaN(numPrice) ? { mealPriceActual: numPrice } : {}),
          ...(etaAt !== undefined ? { etaAt } : {}),
          ...(cleanLoc ? { pickupLocation: cleanLoc } : {}),
        })
        resetComposer()
        toast(t('orders.progressSentToast'))
      } catch {
        setError(t('orders.actionFailed'))
      } finally {
        setBusy(false)
      }
      return
    }

    // Runner advancing to a chosen stage with optional detail/price/ETA/location!
    if (targetAction === 'mark_bought' && (numPrice === undefined || Number.isNaN(numPrice))) {
      setError(t('orders.priceRequired'))
      return
    }
    await act(targetAction, {
      ...(numPrice !== undefined && !Number.isNaN(numPrice) ? { mealPriceActual: numPrice } : {}),
      ...(cleanDetail ? { detail: cleanDetail } : {}),
      ...(etaAt !== undefined ? { etaAt } : {}),
      ...(cleanLoc ? { pickupLocation: cleanLoc } : {}),
    })
  }

  // Forward actions available for the runner dropdown (excludes cancel/decline/runner_released).
  const runnerForwardActions = row.next_actions.filter(
    (a) => a === 'start_buying' || a === 'mark_bought' || a === 'arrived' || a === 'settle',
  )
  const primaryRunnerAction = runnerForwardActions[0] ?? null
  const windingActions = row.next_actions.filter(
    (a) => a === 'cancel' || a === 'decline' || a === 'runner_released',
  )

  const cardRef = useRef<HTMLElement>(null)
  useEffect(() => {
    if (!isFocused && !defaultChatOpen) return
    const timer = setTimeout(() => {
      cardRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' })
    }, 90)
    return () => clearTimeout(timer)
  }, [isFocused, defaultChatOpen, focusNonce])

  return (
    <article
      ref={cardRef}
      id={`order-${o.id}`}
      className={`rounded-2xl border bg-white p-4 shadow-[0_1px_2px_rgba(28,25,23,0.04)] transition hover:border-stone-300/80 ${
        defaultChatOpen
          ? 'animate-fw-focus-ring border-sky-400 ring-2 ring-sky-300/70'
          : isFocused
            ? 'animate-fw-focus-ring border-orange-400 ring-2 ring-orange-300/80'
            : 'border-stone-200/80'
      }`}
    >
      {/* Header */}
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            <span
              className={`shrink-0 whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-bold ${
                row.post.kind === 'offer'
                  ? 'bg-orange-100/90 text-orange-800'
                  : 'bg-sky-100/90 text-sky-800'
              }`}
            >
              {t(row.post.kind === 'offer' ? 'orders.kindOffer' : 'orders.kindRequest')}
            </span>
            {isActive && o.paid_at != null && (
              <span className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full bg-emerald-100/90 px-2 py-0.5 text-[10.5px] font-extrabold text-emerald-800">
                <IconDollar size={11} />
                {lang === 'en' ? 'Prepaid' : '已先付清'}
              </span>
            )}
            <Link
              to={postTarget}
              className="inline-flex min-w-0 flex-1 items-center gap-1 text-sm font-bold text-stone-900 hover:text-orange-700"
            >
              <span className="truncate">
                {row.post.id == null ? (
                  row.post.body ? (
                    <InlineTranslate text={row.post.body} targetLang={lang} linkify={false} />
                  ) : (
                    t('orders.privateRequestTitle')
                  )
                ) : row.post.store_name ? (
                  <InlineTranslate
                    text={row.post.store_name}
                    targetLang={lang}
                    showOriginalSubtle
                    linkify={false}
                  />
                ) : row.post.body ? (
                  <InlineTranslate text={row.post.body} targetLang={lang} linkify={false} />
                ) : (
                  row.post.id
                )}
              </span>
              <IconChevronRight size={14} className="shrink-0 text-stone-400" />
            </Link>
          </div>

          <div className="mt-2 flex items-center gap-2 text-xs text-stone-500">
            <button
              type="button"
              onClick={() => setRepOpen(true)}
              className="inline-flex max-w-full cursor-pointer items-center gap-2 rounded-full pr-2 transition hover:bg-stone-100"
              title={t('reputation.viewProfile')}
            >
              <UserAvatar
                name={counterparty}
                avatarUrl={row.post.counterparty_avatar_url}
                size="xs"
              />
              <span className="truncate">
                {row.role === 'buyer' ? t('orders.runnerLabel') : t('orders.buyerLabel')}：
                <span className="font-semibold text-stone-800 underline-offset-2 hover:underline">
                  {counterparty}
                </span>
              </span>
            </button>
          </div>
        </div>
      </div>

      {/* Step Progress */}
      <div className="mt-3">
        <StatusSteps status={o.status} needsReview={o.status === 'settled' && !row.my_review} />
      </div>

      {/* Live Progress Detail Banner (ETA / Location / Latest Note) */}
      {row.latest_detail && (
        <div className="mt-3 rounded-2xl border border-sky-200/80 bg-sky-50/60 px-3.5 py-2.5 text-xs">
          <div className="flex flex-wrap items-center gap-2 text-sky-950">
            {row.latest_detail.pickup_location && (
              <span className="inline-flex min-w-0 items-center gap-1 break-words font-bold">
                <IconMapPin size={12} className="shrink-0 text-sky-600" />
                {row.latest_detail.pickup_location}
              </span>
            )}
            {row.latest_detail.eta_at && (
              <span className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full bg-white px-2 py-0.5 font-bold text-sky-700 ring-1 ring-sky-200/80 tabular-nums">
                <IconClock size={11} className="shrink-0" />
                {t('orders.etaPrefix')} {formatClock(row.latest_detail.eta_at, lang)}
              </span>
            )}
            <span className="ml-auto shrink-0 whitespace-nowrap text-[10px] text-sky-700/70">
              {row.latest_detail.actor_name ? `${row.latest_detail.actor_name} · ` : ''}
              {formatRelative(row.latest_detail.at, now, lang)}
            </span>
          </div>
          {row.latest_detail.detail && (
            <TranslateText
              text={row.latest_detail.detail}
              cacheKey={`order-note:${o.id}:${row.latest_detail.at}`}
              targetLang={lang}
              variant="note"
              className="mt-1"
              textClassName="leading-relaxed text-sky-900"
              fetcher={(target) =>
                api<TranslateApiResponse>('/api/ai/translate', {
                  method: 'POST',
                  body: { text: row.latest_detail!.detail, lang: target, context: 'note' },
                })
              }
            />
          )}
        </div>
      )}

      {/* Details grid */}
      <div className="mt-3 grid grid-cols-2 gap-2 rounded-xl bg-stone-50/90 p-3 text-xs sm:grid-cols-3">
        {o.item_text && (
          <div className="col-span-2 min-w-0 sm:col-span-1">
            <span className="text-stone-400">{t('orders.itemLabel')}</span>
            <p className="mt-0.5 break-words font-semibold text-stone-900">
              <InlineTranslate
                text={o.item_text}
                targetLang={lang}
                showOriginalSubtle
                linkify={false}
              />
              {o.item_text.includes('+') ? (
                o.qty > 1 ? (
                  <span className="ml-1 whitespace-nowrap text-orange-600 tabular-nums">
                    {lang === 'en' ? `(${o.qty} items)` : `（共 ${o.qty} 份）`}
                  </span>
                ) : null
              ) : /[×xX*]\s*\d{1,2}\s*$/.test(o.item_text.trim()) ? null : (
                <>
                  {' '}
                  <span className="whitespace-nowrap text-orange-600 tabular-nums">×{o.qty}</span>
                </>
              )}
            </p>
          </div>
        )}
        {!o.item_text && (
          <div className="min-w-0">
            <span className="text-stone-400">{t('orders.qtyLabel')}</span>
            <p className="mt-0.5 font-semibold text-stone-900 tabular-nums">×{o.qty}</p>
          </div>
        )}
        {o.meal_price_actual != null ? (
          <div className="min-w-0">
            <span className="text-stone-400">{t('orders.actualLabel')}</span>
            <p className="mt-0.5 whitespace-nowrap font-bold text-stone-900 tabular-nums">
              NT${o.meal_price_actual}
            </p>
          </div>
        ) : o.meal_price_est != null ? (
          <div className="min-w-0">
            <span className="text-stone-400">{t('orders.estLabel')}</span>
            <p className="mt-0.5 whitespace-nowrap font-semibold text-stone-800 tabular-nums">
              ≈ NT${o.meal_price_est}
            </p>
          </div>
        ) : null}
        <div className="min-w-0">
          <span className="text-stone-400">{t('orders.feeLabel')}</span>
          <p className="mt-0.5 whitespace-nowrap font-semibold text-emerald-700 tabular-nums">NT${o.fee_amount}</p>
        </div>
        {o.note && (
          <div className="col-span-2 min-w-0 break-words sm:col-span-3">
            <span className="text-stone-400">{t('orders.noteLabel')}：</span>
            <span className="font-medium text-stone-700">
              <InlineTranslate text={o.note} targetLang={lang} />
            </span>
          </div>
        )}
        {row.post.pickup_at != null && (
          <div className="col-span-2 min-w-0 sm:col-span-3">
            <span className="inline-flex items-center gap-1 text-orange-700 dark:text-orange-300">
              <IconClock size={12} className="shrink-0" />
              <span className="font-semibold tabular-nums">
                {t('pickupTimeLabel')} {formatClock(row.post.pickup_at, lang)}
              </span>
            </span>
          </div>
        )}
        {row.post.pickup_point_name && (
          <div className="col-span-2 min-w-0 sm:col-span-3">
            <span className="inline-flex items-start gap-1 break-words text-stone-500">
              <IconMapPin size={12} className="mt-0.5 shrink-0 text-stone-400" />
              <span>
                {t('orders.pickupLabel')}：
                <span className="font-semibold text-stone-800">
                  <InlineTranslate
                    text={row.post.pickup_point_name}
                    targetLang={lang}
                    showOriginalSubtle
                    linkify={false}
                  />
                </span>
              </span>
            </span>
          </div>
        )}
      </div>

      {o.legacy && <p className="mt-2 text-xs text-stone-400">{t('orders.legacyNote')}</p>}

      {/* Rich Timeline (shows actor + price + location + ETA + note!) */}
      {row.events.length > 0 && (
        <details className="mt-2.5">
          <summary className="cursor-pointer text-xs font-medium text-stone-500 hover:text-stone-800">
            {t('orders.timeline', { count: row.events.length })}
          </summary>
          <ol className="mt-2 space-y-1.5 border-l-2 border-stone-200 pl-3 text-xs text-stone-500">
            {row.events.map((e) => (
              <li key={e.id} className="space-y-0.5">
                <div className="flex flex-wrap items-center gap-1.5">
                  {e.actor_name && (
                    <span className="font-bold text-stone-800">{e.actor_name}</span>
                  )}
                  <span className="font-medium text-stone-700">
                    {t(`orders.events.${e.type}`, { defaultValue: e.type })}
                  </span>
                  {e.data?.meal_price_actual != null && (
                    <span className="rounded bg-emerald-50 px-1.5 py-0.5 text-[10px] font-bold text-emerald-700 tabular-nums">
                      NT${e.data.meal_price_actual}
                    </span>
                  )}
                  {e.data?.pickup_location && (
                    <span className="inline-flex items-center gap-1 rounded bg-sky-50 px-1.5 py-0.5 text-[10px] font-semibold text-sky-700">
                      <IconMapPin size={10} />
                      {e.data.pickup_location}
                    </span>
                  )}
                  {e.data?.eta_at && (
                    <span className="inline-flex items-center gap-1 rounded bg-stone-100 px-1.5 py-0.5 text-[10px] font-semibold text-stone-600 tabular-nums">
                      <IconClock size={10} />
                      {formatClock(e.data.eta_at, lang)}
                    </span>
                  )}
                  <span className="text-[10px] text-stone-400 tabular-nums">
                    {new Date(e.at).toLocaleString()}
                  </span>
                </div>
                {e.data?.changes && (
                  <p className="text-[11px] text-stone-600">
                    {Object.entries(e.data.changes)
                      .map(([field, [prev, next]]) => {
                        const label = t(`orders.editFields.${field}`, { defaultValue: field })
                        return `${label}：${prev ?? '—'} → ${next ?? '—'}`
                      })
                      .join(' · ')}
                  </p>
                )}
                {e.data?.detail && (
                  <TranslateText
                    text={e.data.detail}
                    cacheKey={`order-ev:${e.id}`}
                    targetLang={lang}
                    variant="note"
                    textClassName="text-[11px] text-stone-600"
                    fetcher={(target) =>
                      api<TranslateApiResponse>('/api/ai/translate', {
                        method: 'POST',
                        body: { text: e.data!.detail, lang: target, context: 'note' },
                      })
                    }
                  />
                )}
              </li>
            ))}
          </ol>
        </details>
      )}

      {/* Bidirectional Action Controls */}
      {(isActive || o.status === 'settled') && (
        <div className="mt-3.5 space-y-2.5 border-t border-stone-100 pt-3">
          {panelMode === 'closed' ? (
            <div className="flex flex-wrap items-center gap-2">
              {/* BUYER CONTROLS: 1-click Complete & Review + optional Picked Up + Quick Note */}
              {row.role === 'buyer' && (
                <>
                  {row.next_actions.includes('settle') && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={openBuyerComplete}
                      className="inline-flex min-h-9 cursor-pointer items-center gap-1.5 rounded-xl bg-emerald-600 px-4 py-2 text-xs font-bold text-white shadow-xs transition hover:bg-emerald-700 disabled:opacity-50"
                    >
                      <IconCheck size={14} />
                      {t('orders.buyerCompleteCta')}
                    </button>
                  )}
                  {row.next_actions.includes('picked_up') && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void act('picked_up')}
                      className="min-h-9 cursor-pointer rounded-xl border border-stone-200 bg-white px-3 py-2 text-xs font-semibold text-stone-700 hover:bg-stone-50 disabled:opacity-50"
                    >
                      {t('orders.actions.picked_up')}
                    </button>
                  )}
                  {isActive && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={async () => {
                        setBusy(true)
                        setError(null)
                        try {
                          const nextPaid = o.paid_at == null
                          await onEditOrder(row, { paid: nextPaid })
                          toast(
                            nextPaid
                              ? lang === 'en'
                                ? 'Marked as prepaid'
                                : '已標記為「已先付清」'
                              : lang === 'en'
                                ? 'Cleared prepaid flag'
                                : '已取消先付清標記',
                          )
                        } catch {
                          setError(t('orders.actionFailed'))
                        } finally {
                          setBusy(false)
                        }
                      }}
                      className={`inline-flex min-h-9 cursor-pointer items-center gap-1 rounded-xl border px-3 py-2 text-xs font-bold transition disabled:opacity-50 ${
                        o.paid_at != null
                          ? 'border-emerald-300 bg-emerald-50 text-emerald-800 hover:bg-emerald-100'
                          : 'border-stone-200 bg-white text-stone-700 hover:border-emerald-300 hover:bg-emerald-50 hover:text-emerald-700'
                      }`}
                    >
                      <IconDollar size={13} />
                      <span>
                        {o.paid_at != null
                          ? lang === 'en'
                            ? 'Prepaid'
                            : '已收款'
                          : lang === 'en'
                            ? 'Mark prepaid'
                            : '標記已收款'}
                      </span>
                    </button>
                  )}
                  {isActive && (
                    <button
                      type="button"
                      onClick={openEditOrderPanel}
                      className="inline-flex min-h-9 cursor-pointer items-center gap-1 rounded-xl border border-stone-200 bg-white px-3 py-2 text-xs font-bold text-stone-700 hover:border-orange-300 hover:bg-orange-50 hover:text-orange-700"
                    >
                      <IconPencil size={12} />
                      {t('orders.editOrderBtn')}
                    </button>
                  )}
                  {isActive && (
                    <button
                      type="button"
                      onClick={() => {
                        setDetailText('')
                        setError(null)
                        setPanelMode('note')
                      }}
                      className="min-h-9 cursor-pointer rounded-xl border border-stone-200 bg-stone-50/80 px-3 py-2 text-xs font-semibold text-stone-600 hover:bg-stone-100"
                    >
                      {t('orders.addNoteBtn')}
                    </button>
                  )}
                </>
              )}

              {/* RUNNER CONTROLS: Primary next step + flexible progress/detail + edit order */}
              {row.role === 'runner' && (
                <>
                  {primaryRunnerAction && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() =>
                        primaryRunnerAction === 'start_buying'
                          ? void act('start_buying')
                          : openRunnerPanel(primaryRunnerAction)
                      }
                      className="min-h-9 cursor-pointer rounded-xl bg-orange-600 px-4 py-2 text-xs font-bold text-white shadow-xs transition hover:bg-orange-700 disabled:opacity-50"
                    >
                      {t(`orders.actions.${primaryRunnerAction}`)}
                    </button>
                  )}
                  {isActive && (
                    <button
                      type="button"
                      onClick={() => openRunnerPanel('progress_update')}
                      className="inline-flex min-h-9 cursor-pointer items-center gap-1 rounded-xl border border-orange-200 bg-orange-50/70 px-3 py-2 text-xs font-bold text-orange-800 transition hover:bg-orange-100/70"
                    >
                      <IconSparkles size={13} />
                      {t('orders.runnerProgressBtn')}
                    </button>
                  )}
                  {isActive && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={async () => {
                        setBusy(true)
                        setError(null)
                        try {
                          const nextPaid = o.paid_at == null
                          await onEditOrder(row, { paid: nextPaid })
                          toast(
                            nextPaid
                              ? lang === 'en'
                                ? 'Marked as prepaid'
                                : '已標記為「已先付清」'
                              : lang === 'en'
                                ? 'Cleared prepaid flag'
                                : '已取消先付清標記',
                          )
                        } catch {
                          setError(t('orders.actionFailed'))
                        } finally {
                          setBusy(false)
                        }
                      }}
                      className={`inline-flex min-h-9 cursor-pointer items-center gap-1 rounded-xl border px-3 py-2 text-xs font-bold transition disabled:opacity-50 ${
                        o.paid_at != null
                          ? 'border-emerald-300 bg-emerald-50 text-emerald-800 hover:bg-emerald-100'
                          : 'border-stone-200 bg-white text-stone-700 hover:border-emerald-300 hover:bg-emerald-50 hover:text-emerald-700'
                      }`}
                    >
                      <IconDollar size={13} />
                      <span>
                        {o.paid_at != null
                          ? lang === 'en'
                            ? 'Prepaid'
                            : '已收款'
                          : lang === 'en'
                            ? 'Mark prepaid'
                            : '標記已收款'}
                      </span>
                    </button>
                  )}
                  {isActive && (
                    <button
                      type="button"
                      onClick={openEditOrderPanel}
                      className="inline-flex min-h-9 cursor-pointer items-center gap-1 rounded-xl border border-stone-200 bg-white px-3 py-2 text-xs font-bold text-stone-700 hover:border-orange-300 hover:bg-orange-50 hover:text-orange-700"
                    >
                      <IconPencil size={12} />
                      {t('orders.editOrderBtn')}
                    </button>
                  )}
                </>
              )}

              {/* Winding down actions (cancel / decline / release) */}
              {windingActions.map((action) => (
                <button
                  key={action}
                  type="button"
                  onClick={() => void act(action)}
                  disabled={busy}
                  className="ml-auto cursor-pointer rounded-xl border border-stone-200 bg-white px-3 py-2 text-xs font-semibold text-stone-500 hover:border-red-200 hover:bg-red-50 hover:text-red-700 disabled:opacity-50"
                >
                  {t(`orders.actions.${action}`)}
                </button>
              ))}

              {o.status === 'settled' && (
                <span className="text-xs font-medium text-emerald-700">
                  {t('orders.settledNote')}
                </span>
              )}
            </div>
          ) : panelMode === 'edit_order' ? (
            /* Bidirectional Order Content Editor (Buyer & Runner) */
            <form
              onSubmit={(e) => void submitEditOrder(e)}
              className="animate-fw-fade-up space-y-2.5 rounded-2xl border border-sky-200/90 bg-sky-50/40 p-3.5 text-xs"
            >
              <div className="font-bold text-stone-900">{t('orders.editOrderTitle')}</div>
              {buyerItemLocked && (
                <p className="text-[11px] text-amber-800">{t('orders.lockedAfterBuyingHint')}</p>
              )}

              {!buyerItemLocked && (
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-[1fr_auto]">
                  <input
                    value={editItem}
                    onChange={(e) => setEditItem(e.target.value)}
                    maxLength={200}
                    placeholder={t('postPage.itemInputPlaceholder')}
                    className="rounded-xl border border-stone-300 bg-white px-3 py-2 text-xs focus:border-orange-500 focus:outline-none"
                  />
                  <div className="flex items-center justify-between rounded-xl border border-stone-300 bg-white px-2 py-1 sm:w-28">
                    <button
                      type="button"
                      onClick={() => setEditQty((q) => Math.max(1, q - 1))}
                      className="flex h-6 w-6 cursor-pointer items-center justify-center rounded text-stone-600 hover:bg-stone-100"
                    >
                      <IconMinus size={12} />
                    </button>
                    <span className="font-bold tabular-nums">×{editQty}</span>
                    <button
                      type="button"
                      onClick={() => setEditQty((q) => Math.min(10, q + 1))}
                      className="flex h-6 w-6 cursor-pointer items-center justify-center rounded text-stone-600 hover:bg-stone-100"
                    >
                      <IconPlus size={12} />
                    </button>
                  </div>
                </div>
              )}

              <input
                value={editNote}
                onChange={(e) => setEditNote(e.target.value)}
                maxLength={200}
                placeholder={t('postPage.notePlaceholder')}
                className="w-full rounded-xl border border-stone-300 bg-white px-3 py-2 text-xs focus:border-orange-500 focus:outline-none"
              />

              <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                {!buyerItemLocked && (
                  <label className="block">
                    <span className="text-[11px] font-semibold text-stone-500">
                      {t('orders.estLabel')}
                    </span>
                    <input
                      type="number"
                      min={0}
                      max={10000}
                      value={editPriceEst}
                      onChange={(e) => setEditPriceEst(e.target.value)}
                      placeholder="NT$"
                      className="mt-0.5 w-full rounded-xl border border-stone-300 bg-white px-2.5 py-1.5 text-xs focus:border-orange-500 focus:outline-none"
                    />
                  </label>
                )}
                {(row.role === 'runner' || buyerItemLocked) && (
                  <label className="block">
                    <span className="text-[11px] font-semibold text-stone-500">
                      {t('orders.actualLabel')}
                    </span>
                    <input
                      type="number"
                      min={0}
                      max={10000}
                      value={editPriceActual}
                      onChange={(e) => setEditPriceActual(e.target.value)}
                      placeholder="NT$"
                      className="mt-0.5 w-full rounded-xl border border-stone-300 bg-white px-2.5 py-1.5 text-xs focus:border-orange-500 focus:outline-none"
                    />
                  </label>
                )}
                {canEditFee && (
                  <label className="block">
                    <span className="text-[11px] font-semibold text-stone-500">
                      {t('orders.feeLabel')}
                    </span>
                    <input
                      type="number"
                      min={0}
                      max={500}
                      value={editFee}
                      onChange={(e) => setEditFee(e.target.value)}
                      placeholder="0"
                      className="mt-0.5 w-full rounded-xl border border-stone-300 bg-white px-2.5 py-1.5 text-xs focus:border-orange-500 focus:outline-none"
                    />
                  </label>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="submit"
                  disabled={busy}
                  className="inline-flex cursor-pointer items-center gap-1 rounded-xl bg-sky-600 px-4 py-1.5 text-xs font-bold text-white shadow-xs hover:bg-sky-700 disabled:opacity-50"
                >
                  <IconCheck size={13} />
                  {t('orders.saveEditBtn')}
                </button>
                <button
                  type="button"
                  onClick={resetComposer}
                  className="cursor-pointer rounded-xl border border-stone-200 bg-white px-3 py-1.5 text-xs font-semibold text-stone-600 hover:bg-stone-50"
                >
                  {t('orders.reviewCancel')}
                </button>
              </div>
            </form>
          ) : (
            /* Expanded Progress / Detail / Buyer Complete Form */
            <form
              onSubmit={(e) => void submitProgressPanel(e)}
              className="animate-fw-fade-up space-y-2.5 rounded-2xl border border-orange-200/80 bg-orange-50/40 p-3.5 text-xs"
            >
              <div className="font-bold text-stone-900">
                {panelMode === 'buyer_complete'
                  ? t('orders.buyerCompleteTitle')
                  : panelMode === 'note'
                    ? t('orders.addNoteTitle')
                    : t('orders.runnerProgressTitle')}
              </div>

              {/* Runner jump-to-stage selector */}
              {panelMode === 'runner_progress' && (
                <div className="flex flex-wrap gap-1.5">
                  <button
                    type="button"
                    onClick={() => setTargetAction('progress_update')}
                    className={`cursor-pointer rounded-full px-2.5 py-1 text-[11px] font-bold transition ${
                      targetAction === 'progress_update'
                        ? 'bg-stone-900 text-white'
                        : 'border border-stone-200 bg-white text-stone-600'
                    }`}
                  >
                    {t('orders.stageKeepCurrent')}
                  </button>
                  {runnerForwardActions.map((actKey) => (
                    <button
                      key={actKey}
                      type="button"
                      onClick={() => setTargetAction(actKey)}
                      className={`cursor-pointer rounded-full px-2.5 py-1 text-[11px] font-bold transition ${
                        targetAction === actKey
                          ? 'bg-orange-600 text-white'
                          : 'border border-stone-200 bg-white text-stone-600 hover:border-orange-300'
                      }`}
                    >
                      {t(`orders.actions.${actKey}`)}
                    </button>
                  ))}
                </div>
              )}

              {/* Actual meal price + pickup location */}
              {panelMode !== 'note' && (
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  <input
                    type="number"
                    min={0}
                    max={10000}
                    value={price}
                    onChange={(e) => setPrice(e.target.value)}
                    placeholder={
                      targetAction === 'mark_bought'
                        ? t('orders.pricePlaceholder')
                        : t('orders.priceOptionalPlaceholder')
                    }
                    className="rounded-xl border border-stone-300 bg-white px-3 py-2 text-xs focus:border-orange-500 focus:outline-none"
                  />
                  {panelMode === 'runner_progress' && (
                    <input
                      value={pickupLocation}
                      onChange={(e) => setPickupLocation(e.target.value)}
                      maxLength={120}
                      placeholder={t('orders.pickupLocPlaceholder')}
                      className="rounded-xl border border-stone-300 bg-white px-3 py-2 text-xs focus:border-orange-500 focus:outline-none"
                    />
                  )}
                </div>
              )}

              {/* Quick ETA chips for runner */}
              {panelMode === 'runner_progress' && (
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-[11px] font-semibold text-stone-500">
                    {t('orders.etaQuickLabel')}：
                  </span>
                  {[5, 10, 20, 30].map((m) => (
                    <button
                      key={m}
                      type="button"
                      onClick={() => setEtaMinutes(etaMinutes === m ? null : m)}
                      className={`cursor-pointer rounded-full px-2.5 py-0.5 text-[11px] font-semibold transition ${
                        etaMinutes === m
                          ? 'bg-sky-600 text-white'
                          : 'border border-stone-200 bg-white text-stone-600 hover:border-sky-300'
                      }`}
                    >
                      +{m}m
                    </button>
                  ))}
                </div>
              )}

              {/* Detail / Note input */}
              <input
                value={detailText}
                onChange={(e) => setDetailText(e.target.value)}
                maxLength={300}
                placeholder={
                  panelMode === 'buyer_complete'
                    ? t('orders.buyerCompleteNotePlaceholder')
                    : t('orders.detailPlaceholder')
                }
                className="w-full rounded-xl border border-stone-300 bg-white px-3 py-2 text-xs focus:border-orange-500 focus:outline-none"
              />

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="submit"
                  disabled={busy}
                  className={`inline-flex cursor-pointer items-center gap-1 rounded-xl px-4 py-1.5 text-xs font-bold text-white shadow-xs disabled:opacity-50 ${
                    panelMode === 'buyer_complete'
                      ? 'bg-emerald-600 hover:bg-emerald-700'
                      : 'bg-orange-600 hover:bg-orange-700'
                  }`}
                >
                  <IconCheck size={13} />
                  {panelMode === 'buyer_complete'
                    ? t('orders.buyerCompleteConfirm')
                    : t('orders.saveProgressBtn')}
                </button>
                <button
                  type="button"
                  onClick={resetComposer}
                  className="cursor-pointer rounded-xl border border-stone-200 bg-white px-3 py-1.5 text-xs font-semibold text-stone-600 hover:bg-stone-50"
                >
                  {t('orders.reviewCancel')}
                </button>
              </div>
            </form>
          )}
        </div>
      )}

      {/* Opt-in Payment & Contact Sharing (hidden on cancelled/expired) */}
      {o.status !== 'cancelled' && o.status !== 'expired' && (
        <div className="mt-3 border-t border-stone-100 pt-3">
          <OrderShareInfoCard compact orderId={o.id} />
        </div>
      )}

      {/* Review + Order Chat */}
      <OrderExtras
        orderId={o.id}
        orderStatus={o.status}
        role={row.role}
        counterpartyName={counterparty}
        currentUserId={row.role === 'buyer' ? o.buyer_id : o.runner_id}
        myReview={row.my_review}
        counterpartyReview={row.counterparty_review}
        unreadMessages={row.unread_messages ?? 0}
        defaultChatOpen={defaultChatOpen}
        autoOpenReview={justSettled}
        onReviewSaved={onRefresh}
        onChatRead={() => void onRefresh()}
      />

      {justSettled && <PostSettleMicroFeedback lang={lang} />}

      {error && (
        <p role="alert" className="mt-2 rounded-xl bg-red-50 px-3 py-2 text-xs font-medium text-red-700">
          {error}
        </p>
      )}

      <ReputationModal
        open={repOpen}
        onClose={() => setRepOpen(false)}
        userId={row.post.counterparty_id}
        fallbackName={counterparty}
        lang={lang}
      />
    </article>
  )
}

function RunnerGroupBatchBar({
  postId,
  label,
  count,
  groupOrders,
  onDone,
}: {
  postId: string
  label: string
  count: number
  groupOrders: { id: string; buyerName: string; itemText: string; qty: number; priceEst: number | null }[]
  onDone: () => Promise<void>
}) {
  const { t, i18n } = useTranslation('feed')
  const isEn = i18n.language === 'en'
  const { toast } = useToast()
  const [open, setOpen] = useState(false)
  const [action, setAction] = useState<'start_buying' | 'arrived' | 'settle' | 'progress_update'>(
    'start_buying',
  )
  const [etaMins, setEtaMins] = useState<number | null>(null)
  const [loc, setLoc] = useState('')
  const [detail, setDetail] = useState('')
  const [busy, setBusy] = useState(false)
  const receiptInputRef = useRef<HTMLInputElement>(null)
  const [receiptBusy, setReceiptBusy] = useState(false)
  const [applyingReceipt, setApplyingReceipt] = useState(false)
  const [receiptResult, setReceiptResult] = useState<{
    receiptTotal: number | null
    suggestions: { orderId: string; priceActual: number; reason: string }[]
  } | null>(null)

  async function handleReceiptFile(file: File | null) {
    if (!file || receiptBusy) return
    setReceiptBusy(true)
    setReceiptResult(null)
    try {
      const compressed = await compressMenuPhoto(file)
      const res = await api<{
        receiptTotal: number | null
        suggestions: { orderId: string; priceActual: number; reason: string }[]
      }>('/api/ai/receipt-split', {
        method: 'POST',
        body: {
          imageBase64: compressed.imageBase64,
          mimeType: compressed.mimeType,
          orders: groupOrders,
        },
      })
      if (res.suggestions.length === 0) {
        toast(
          isEn
            ? 'Could not match prices from this receipt photo.'
            : '這張收據照片無法對照到訂單品項，請改用手動填寫。',
          'error',
        )
      } else {
        setReceiptResult(res)
      }
    } catch {
      toast(
        isEn ? 'Receipt AI split failed.' : '收據 AI 辨識失敗，請稍後再試。',
        'error',
      )
    } finally {
      setReceiptBusy(false)
      if (receiptInputRef.current) receiptInputRef.current.value = ''
    }
  }

  async function applyReceiptSuggestions() {
    if (!receiptResult || applyingReceipt) return
    setApplyingReceipt(true)
    try {
      for (const s of receiptResult.suggestions) {
        await api(`/api/orders/${s.orderId}/progress`, {
          method: 'POST',
          body: { priceActual: s.priceActual },
        })
      }
      toast(
        isEn
          ? `Applied actual prices to ${receiptResult.suggestions.length} order(s)!`
          : `已自動回填 ${receiptResult.suggestions.length} 筆訂單的實價餐費！`,
      )
      setReceiptResult(null)
      await onDone()
    } catch {
      toast(t('orders.actionFailed'), 'error')
    } finally {
      setApplyingReceipt(false)
    }
  }

  const stageLabelMap: Record<'start_buying' | 'arrived' | 'settle', string> = {
    start_buying: t('orders.batchStep1'),
    arrived: t('orders.batchStep2'),
    settle: t('orders.batchStep3'),
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    setBusy(true)
    try {
      await api(`/api/orders/post/${postId}/batch-progress`, {
        method: 'POST',
        body: {
          action,
          ...(etaMins != null ? { etaAt: Date.now() + etaMins * 60_000 } : {}),
          ...(loc.trim() ? { pickupLocation: loc.trim() } : {}),
          ...(detail.trim() ? { detail: detail.trim() } : {}),
        },
      })
      setOpen(false)
      setEtaMins(null)
      setLoc('')
      setDetail('')
      toast(t('orders.batchUpdatedToast', { count }))
      await onDone()
    } catch {
      toast(t('orders.actionFailed'), 'error')
    } finally {
      setBusy(false)
    }
  }

  const canSubmit =
    !busy &&
    (action !== 'progress_update' || Boolean(loc.trim() || detail.trim() || etaMins != null))

  return (
    <div className="rounded-2xl border border-orange-200/80 bg-orange-50/55 p-3.5 text-xs dark:border-orange-500/30 dark:bg-orange-950/20">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-1 items-center gap-2 font-bold text-orange-950 dark:text-orange-100">
          <IconUsers size={15} className="shrink-0 text-orange-600 dark:text-orange-400" />
          <span className="min-w-0 truncate">{t('orders.batchTitle', { label, count })}</span>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <input
            ref={receiptInputRef}
            type="file"
            accept={MENU_IMAGE_ACCEPT}
            className="hidden"
            onChange={(e) => void handleReceiptFile(e.target.files?.[0] ?? null)}
          />
          <button
            type="button"
            disabled={receiptBusy}
            onClick={() => receiptInputRef.current?.click()}
            className="inline-flex shrink-0 cursor-pointer items-center gap-1 whitespace-nowrap rounded-xl border border-orange-200 bg-white px-2.5 py-1.5 text-[11px] font-bold text-orange-800 transition hover:bg-orange-100 disabled:opacity-50 dark:border-orange-500/40 dark:bg-stone-900 dark:text-orange-300"
          >
            <IconSparkles size={12} />
            {receiptBusy
              ? isEn
                ? 'Reading receipt...'
                : '辨識收據中…'
              : isEn
                ? 'Snap receipt'
                : '拍收據分帳'}
          </button>
          <button
            type="button"
            onClick={() => setOpen((v) => !v)}
            className={
              open
                ? 'shrink-0 cursor-pointer whitespace-nowrap rounded-xl border border-stone-200 bg-white px-2.5 py-1 text-[11px] font-semibold text-stone-600 transition hover:bg-stone-50 dark:border-stone-700 dark:bg-stone-900 dark:text-stone-300'
                : 'shrink-0 cursor-pointer whitespace-nowrap rounded-xl bg-orange-600 px-3 py-1.5 font-bold text-white shadow-2xs transition hover:bg-orange-700 active:scale-[0.98]'
            }
          >
            {open ? t('orders.batchCollapse') : t('orders.batchBtn')}
          </button>
        </div>
      </div>

      {receiptResult && (
        <div className="mt-3 space-y-2 rounded-xl border border-emerald-200/80 bg-white p-3 dark:border-emerald-500/30 dark:bg-stone-900">
          <div className="flex items-center justify-between gap-2">
            <span className="font-bold text-emerald-900 dark:text-emerald-200">
              {isEn ? 'AI Receipt Split Suggestions' : 'AI 收據實價建議'}
              {receiptResult.receiptTotal != null && (
                <span className="ml-1.5 font-normal text-stone-500 tabular-nums">
                  ({isEn ? 'Receipt total' : '收據總計'} NT${receiptResult.receiptTotal})
                </span>
              )}
            </span>
            <button
              type="button"
              onClick={() => setReceiptResult(null)}
              className="cursor-pointer text-[11px] text-stone-400 hover:text-stone-700"
            >
              {isEn ? 'Dismiss' : '取消'}
            </button>
          </div>
          <ul className="space-y-1">
            {receiptResult.suggestions.map((s) => {
              const ord = groupOrders.find((o) => o.id === s.orderId)
              return (
                <li
                  key={s.orderId}
                  className="flex items-center justify-between gap-2 rounded-lg bg-stone-50/80 px-2.5 py-1.5 dark:bg-stone-800/70"
                >
                  <div className="min-w-0 flex-1">
                    <span className="font-bold text-stone-900 dark:text-stone-100">
                      {ord?.buyerName ?? s.orderId}
                    </span>
                    <span className="ml-1.5 text-stone-500">{ord?.itemText}</span>
                    {s.reason && <p className="text-[10.5px] text-stone-400">{s.reason}</p>}
                  </div>
                  <span className="shrink-0 font-extrabold text-emerald-700 tabular-nums dark:text-emerald-300">
                    NT${s.priceActual}
                  </span>
                </li>
              )
            })}
          </ul>
          <button
            type="button"
            disabled={applyingReceipt}
            onClick={() => void applyReceiptSuggestions()}
            className="w-full cursor-pointer rounded-xl bg-emerald-600 px-3 py-2 text-xs font-extrabold text-white transition hover:bg-emerald-700 disabled:opacity-50"
          >
            {applyingReceipt
              ? isEn
                ? 'Applying...'
                : '套用中…'
              : isEn
                ? `Apply actual prices (${receiptResult.suggestions.length})`
                : `一鍵套用 ${receiptResult.suggestions.length} 筆實價餐費`}
          </button>
        </div>
      )}
      {open && (
        <form onSubmit={(e) => void submit(e)} className="mt-3 space-y-3 border-t border-orange-200/60 pt-3 dark:border-orange-500/20">
          {/* Logical step-by-step stage selector */}
          <div className="space-y-1.5">
            <p className="text-[11px] font-bold text-stone-600 dark:text-stone-300">
              {t('orders.batchStageHeading')}
            </p>
            <div className="flex flex-wrap gap-1.5">
              {(['start_buying', 'arrived', 'settle'] as const).map((k) => (
                <button
                  key={k}
                  type="button"
                  onClick={() => setAction(k)}
                  className={`cursor-pointer rounded-full px-3 py-1.5 text-[11.5px] font-bold transition ${
                    action === k
                      ? 'bg-stone-900 text-white shadow-2xs dark:bg-stone-100 dark:text-stone-900'
                      : 'border border-stone-200 bg-white text-stone-700 hover:border-orange-300 hover:bg-orange-50 dark:border-stone-700 dark:bg-stone-900 dark:text-stone-200'
                  }`}
                >
                  {stageLabelMap[k]}
                </button>
              ))}
            </div>
            <p className="text-[11px] text-stone-500 dark:text-stone-400">
              {t('orders.batchPriceHint')}
            </p>
          </div>

          {/* Separate non-transition announcement option */}
          <div>
            <button
              type="button"
              onClick={() => setAction('progress_update')}
              className={`cursor-pointer rounded-full px-3 py-1.5 text-[11.5px] font-bold transition ${
                action === 'progress_update'
                  ? 'bg-sky-700 text-white shadow-2xs dark:bg-sky-500 dark:text-stone-950'
                  : 'border border-sky-200 bg-white text-sky-800 hover:bg-sky-50 dark:border-sky-500/35 dark:bg-stone-900 dark:text-sky-300'
              }`}
            >
              {t('orders.batchNoteOnly')}
            </button>
          </div>

          {/* Quick ETA pills */}
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[11px] font-semibold text-stone-500 dark:text-stone-400">
              {t('orders.etaQuickLabel')}:
            </span>
            {[10, 20, 30].map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => setEtaMins((prev) => (prev === m ? null : m))}
                className={`cursor-pointer rounded-full px-2.5 py-0.5 text-[11px] font-semibold tabular-nums transition ${
                  etaMins === m
                    ? 'bg-orange-600 text-white'
                    : 'border border-stone-200 bg-white text-stone-600 hover:border-orange-300 dark:border-stone-700 dark:bg-stone-900 dark:text-stone-300'
                }`}
              >
                +{m}m
              </button>
            ))}
          </div>

          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <input
              value={loc}
              onChange={(e) => setLoc(e.target.value)}
              maxLength={120}
              placeholder={t('orders.pickupLocPlaceholder')}
              className="rounded-xl border border-stone-300 bg-white px-3 py-2 text-base sm:text-xs dark:border-stone-700 dark:bg-stone-900"
            />
            <input
              value={detail}
              onChange={(e) => setDetail(e.target.value)}
              maxLength={300}
              placeholder={t('orders.detailPlaceholder')}
              className="rounded-xl border border-stone-300 bg-white px-3 py-2 text-base sm:text-xs dark:border-stone-700 dark:bg-stone-900"
            />
          </div>

          <button
            type="submit"
            disabled={!canSubmit}
            className="w-full cursor-pointer rounded-xl bg-orange-600 px-4 py-2 text-xs font-bold text-white shadow-xs transition hover:bg-orange-700 active:scale-[0.99] disabled:opacity-45 sm:w-auto"
          >
            {action === 'progress_update'
              ? t('orders.batchApplyNote', { count })
              : t('orders.batchApplyStage', {
                  stage: stageLabelMap[action].replace(/^[①②③1-3.]\s*/, ''),
                  count,
                })}
          </button>
        </form>
      )}
    </div>
  )
}

const fetchOrdersMine = () => api<OrdersMine>('/api/orders/mine')

const MICRO_FB_COOLDOWN_KEY = 'fw:micro-fb-ts'
const MICRO_FB_COOLDOWN_MS = 14 * 24 * 3600_000

function PostSettleMicroFeedback({ lang }: { lang: string }) {
  const isEn = lang === 'en'
  const [dismissed, setDismissed] = useState(() => {
    try {
      const ts = Number(window.localStorage.getItem(MICRO_FB_COOLDOWN_KEY) ?? '0')
      return ts > 0 && Date.now() - ts < MICRO_FB_COOLDOWN_MS
    } catch {
      return false
    }
  })
  const [step, setStep] = useState<'ask' | 'rough_input' | 'thanks'>('ask')
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)

  if (dismissed) return null

  function markCooldown() {
    try {
      window.localStorage.setItem(MICRO_FB_COOLDOWN_KEY, String(Date.now()))
    } catch {
      /* ignore */
    }
  }

  async function sendRating(rating: 'great' | 'ok' | 'rough', bodyText: string) {
    setBusy(true)
    try {
      await api('/api/feedback', {
        method: 'POST',
        body: {
          category: rating === 'rough' ? 'ux' : 'other',
          visibility: 'private',
          rating,
          body: bodyText,
          pagePath: '/orders',
          appVersion: APP_VERSION_LABEL,
        },
      })
      markCooldown()
      setStep('thanks')
    } catch {
      markCooldown()
      setDismissed(true)
    } finally {
      setBusy(false)
    }
  }

  if (step === 'thanks') {
    return (
      <div className="mt-2.5 flex items-center justify-between rounded-xl border border-emerald-200/80 bg-emerald-50/70 px-3 py-2 text-[11.5px] font-semibold text-emerald-800 animate-fw-fade-up">
        <span className="inline-flex items-center gap-1.5">
          <IconCheckCircle size={14} className="shrink-0" />
          {isEn ? 'Thanks for the quick feedback!' : '感謝你的回饋！我們會持續越做越順'}
        </span>
        <button
          type="button"
          onClick={() => setDismissed(true)}
          className="cursor-pointer text-emerald-600 hover:underline"
        >
          {isEn ? 'Close' : '關閉'}
        </button>
      </div>
    )
  }

  return (
    <div className="mt-2.5 rounded-xl border border-orange-200/70 bg-orange-50/50 px-3 py-2.5 text-xs animate-fw-fade-up">
      {step === 'ask' ? (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="font-semibold text-stone-700">
            {isEn ? 'How smooth was this order?' : '這次順路代買流程順手嗎？'}
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={() => void sendRating('great', isEn ? 'Smooth order (great)' : '結清微回饋：超順')}
              className="inline-flex min-h-8 cursor-pointer items-center gap-1 rounded-full border border-stone-200 bg-white px-2.5 py-1 text-[11px] font-bold text-stone-700 transition hover:border-emerald-300 hover:bg-emerald-50"
            >
              <IconThumbsUp size={12} className="text-emerald-600" />
              {isEn ? 'Great' : '超順'}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => void sendRating('ok', isEn ? 'Order was okay' : '結清微回饋：還行')}
              className="inline-flex min-h-8 cursor-pointer items-center gap-1 rounded-full border border-stone-200 bg-white px-2.5 py-1 text-[11px] font-bold text-stone-700 transition hover:border-amber-300 hover:bg-amber-50"
            >
              <IconSmile size={12} className="text-amber-600" />
              {isEn ? 'Okay' : '還行'}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => setStep('rough_input')}
              className="inline-flex min-h-8 cursor-pointer items-center gap-1 rounded-full border border-stone-200 bg-white px-2.5 py-1 text-[11px] font-bold text-stone-700 transition hover:border-orange-300 hover:bg-orange-50"
            >
              <IconAlertCircle size={12} className="text-orange-600" />
              {isEn ? 'Rough' : '有點卡'}
            </button>
          </div>
        </div>
      ) : (
        <form
          onSubmit={(e) => {
            e.preventDefault()
            if (note.trim().length < 2) return
            void sendRating('rough', note.trim())
          }}
          className="space-y-2"
        >
          <p className="font-semibold text-stone-700">
            {isEn ? 'Where did it feel clunky? Tell us in one line:' : '哪個步驟覺得卡卡的？一句話告訴我們：'}
          </p>
          <div className="flex gap-2">
            <input
              value={note}
              onChange={(e) => setNote(e.target.value)}
              maxLength={300}
              placeholder={isEn ? 'e.g. hard to find the chat button...' : '例：剛剛找不太到填金額的地方…'}
              className="min-w-0 flex-1 rounded-xl border border-stone-300 bg-white px-3 py-1.5 text-base sm:text-xs focus:border-orange-500 focus:outline-none"
            />
            <button
              type="submit"
              disabled={busy || note.trim().length < 2}
              className="min-h-9 shrink-0 cursor-pointer rounded-xl bg-orange-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-orange-700 disabled:opacity-50"
            >
              {isEn ? 'Send' : '送出'}
            </button>
          </div>
        </form>
      )}
    </div>
  )
}

export function OrdersView({ empty }: { empty: string }) {
  const { t, i18n } = useTranslation('feed')
  const location = useLocation()
  const [searchParams] = useSearchParams()
  const focusChatOrderId = searchParams.get('chat')
  const focusOrderParam = searchParams.get('order')
  const focusOrderId = focusChatOrderId || focusOrderParam
  const focusScope = `${focusOrderId ?? ''}:${searchParams.get('n') ?? ''}:${location.key}`
  const [manualRoleState, setManualRoleState] = useState<{
    scope: string
    role: 'buyer' | 'runner'
  } | null>(null)
  const autoTranslate = useAutoTranslate()
  const targetLang = normalizeTargetLang(i18n.language)
  const q = useCachedQuery<OrdersMine>('/api/orders/mine', fetchOrdersMine, {
    ttlMs: 10_000,
    pollMs: 45_000,
  })

  useRealtime((ev) => {
    if (
      ev.scope === 'order' ||
      ev.scope === 'post' ||
      ev.scope === 'message' ||
      ev.reason === 'reconnect'
    ) {
      void q.refresh()
    }
  })

  const data = q.data ?? null

  // Deep-link `/orders?order=<id>` or `/orders?chat=<id>` takes top priority;
  // otherwise automatically land on the tab with active in-progress orders
  // (preferring the tab with the most recently updated active order when both have active ones).
  const manualRole = manualRoleState?.scope === focusScope ? manualRoleState.role : null
  const [pastExpandedByRole, setPastExpandedByRole] = useState<
    Partial<Record<'buyer' | 'runner', boolean>>
  >({})
  const [expandedPastOrderIds, setExpandedPastOrderIds] = useState<Record<string, boolean>>({})

  const derivedRole: 'buyer' | 'runner' = useMemo(() => {
    if (manualRole) return manualRole
    if (!data) return 'buyer'
    if (focusOrderId) {
      const inRunner = data.runner.some((r) => r.order.id === focusOrderId)
      const inBuyer = data.buyer.some((r) => r.order.id === focusOrderId)
      if (inRunner && !inBuyer) return 'runner'
      if (inBuyer && !inRunner) return 'buyer'
    }
    const isRowActive = (r: OrderRow) =>
      ACTIVE_SET.has(r.order.status) || r.order.status === 'requested'
    const buyerActive = data.buyer.filter(isRowActive)
    const runnerActive = data.runner.filter(isRowActive)
    if (runnerActive.length > 0 && buyerActive.length === 0) return 'runner'
    if (buyerActive.length > 0 && runnerActive.length === 0) return 'buyer'
    if (buyerActive.length > 0 && runnerActive.length > 0) {
      const latestTs = (list: OrderRow[]) =>
        Math.max(...list.map((r) => r.order.updated_at || r.order.created_at || 0))
      return latestTs(runnerActive) > latestTs(buyerActive) ? 'runner' : 'buyer'
    }
    if (data.runner.length > 0 && data.buyer.length === 0) return 'runner'
    return 'buyer'
  }, [manualRole, data, focusOrderId])
  const role = derivedRole

  // Batch-translate all visible order item names, notes, stores & pickup points when Auto-Translate is ON.
  useEffect(() => {
    if (!autoTranslate || !data) return
    const all = [...data.buyer, ...data.runner]
    if (all.length === 0) return
    const items: { text: string; context: TranslateContext }[] = []
    for (const r of all) {
      if (r.order.item_text) items.push({ text: r.order.item_text, context: 'item' })
      if (r.order.note) items.push({ text: r.order.note, context: 'note' })
      if (r.post.store_name) items.push({ text: r.post.store_name, context: 'place' })
      if (r.post.pickup_point_name) items.push({ text: r.post.pickup_point_name, context: 'place' })
      if (r.post.body) items.push({ text: r.post.body, context: 'post' })
    }
    void requestBatchTextTranslations(items, targetLang).catch(() => {})
  }, [autoTranslate, data, targetLang])

  async function act(row: OrderRow, action: string, extra?: Record<string, unknown>) {
    const optimisticStatus = ACTION_NEXT_STATUS[action]
    const rollback = optimisticStatus
      ? mutateCache<OrdersMine>('/api/orders/mine', (prev) => {
          const patchList = (list: OrderRow[]) =>
            list.map((r) =>
              r.order.id === row.order.id
                ? {
                    ...r,
                    order: {
                      ...r.order,
                      status: optimisticStatus,
                      ...(typeof extra?.mealPriceActual === 'number'
                        ? { meal_price_actual: extra.mealPriceActual }
                        : {}),
                    },
                  }
                : r,
            )
          return { ...prev, buyer: patchList(prev.buyer), runner: patchList(prev.runner) }
        })
      : () => {}

    try {
      await api(`/api/orders/${row.order.id}/transitions`, {
        method: 'POST',
        body: { action, ...extra },
      })
      tgHapticNotify('success')
      invalidateCache('/api/posts/')
      void q.refresh()
    } catch (err) {
      rollback()
      tgHapticNotify('error')
      throw err
    }
  }

  async function postProgress(row: OrderRow, body: Record<string, unknown>) {
    await api(`/api/orders/${row.order.id}/progress`, {
      method: 'POST',
      body,
    })
    invalidateCache('/api/posts/')
    await q.refresh()
  }

  async function editOrder(row: OrderRow, body: Record<string, unknown>) {
    await api(`/api/orders/${row.order.id}`, {
      method: 'PATCH',
      body,
    })
    invalidateCache('/api/posts/')
    await q.refresh()
  }

  const rows = data?.[role] ?? []
  const isRowActive = (r: OrderRow) =>
    ACTIVE_SET.has(r.order.status) || r.order.status === 'requested'
  const activeRows = rows.filter(isRowActive)
  const pastRows = rows.filter((r) => !isRowActive(r))
  const focusInPast = Boolean(focusOrderId && pastRows.some((r) => r.order.id === focusOrderId))
  const pastOpen =
    pastExpandedByRole[role] ?? (activeRows.length === 0 || focusInPast)
  const unratedPastCount = pastRows.filter(
    (r) => r.order.status === 'settled' && !r.my_review,
  ).length

  const counts = data ? { buyer: data.buyer.length, runner: data.runner.length } : null
  const activeCounts = data
    ? {
        buyer: data.buyer.filter(isRowActive).length,
        runner: data.runner.filter(isRowActive).length,
      }
    : null
  const unreadCounts = data
    ? {
        buyer: data.buyer.reduce((sum, r) => sum + (r.unread_messages ?? 0), 0),
        runner: data.runner.reduce((sum, r) => sum + (r.unread_messages ?? 0), 0),
      }
    : null

  // Group active runner orders by post_id to offer 1-click batch updates when >= 2 buyers joined,
  // and collect hosted group runs so hosts can extend cutoff or close early straight from /orders.
  const runnerOrders = data?.runner
  const runnerGroups = useMemo(() => {
    if (role !== 'runner' || !runnerOrders) return []
    const map = new Map<
      string,
      {
        postId: string
        label: string
        count: number
        orders: { id: string; buyerName: string; itemText: string; qty: number; priceEst: number | null }[]
      }
    >()
    for (const r of runnerOrders) {
      if (!r.post.id || !ACTIVE_SET.has(r.order.status)) continue
      const ordEntry = {
        id: r.order.id,
        buyerName: r.post.buyer_name,
        itemText: r.order.item_text || r.post.body || '',
        qty: r.order.qty,
        priceEst: r.order.meal_price_est,
      }
      const cur = map.get(r.post.id)
      if (cur) {
        cur.count += 1
        cur.orders.push(ordEntry)
      } else {
        map.set(r.post.id, {
          postId: r.post.id,
          label: r.post.store_name || r.post.body || r.post.id,
          count: 1,
          orders: [ordEntry],
        })
      }
    }
    return [...map.values()].filter((g) => g.count >= 2)
  }, [role, runnerOrders])

  const runnerHostedCutoffs = useMemo(() => {
    if (role !== 'runner' || !runnerOrders) return []
    const CLOSED_CUTOFF_GRACE_MS = 30 * 60 * 1000
    const POST_PURCHASE_STATUSES = new Set(['bought', 'arrived', 'delivered', 'settled'])
    const now = Date.now()
    const postAlreadyBuying = new Set<string>()
    for (const r of runnerOrders) {
      if (r.post.id && POST_PURCHASE_STATUSES.has(r.order.status)) {
        postAlreadyBuying.add(r.post.id)
      }
    }
    const map = new Map<
      string,
      { postId: string; label: string; status: string; cutoffAt: number | null }
    >()
    for (const r of runnerOrders) {
      if (
        !r.post.id ||
        !r.post.is_author ||
        !ACTIVE_SET.has(r.order.status) ||
        r.post.status === 'cancelled' ||
        r.post.status === 'claimed'
      ) {
        continue
      }
      const isClosedOrExpired = r.post.status === 'closed' || r.post.status === 'expired'
      if (isClosedOrExpired) {
        if (postAlreadyBuying.has(r.post.id)) continue
        const cutoffMs = r.post.cutoff_at ?? null
        if (!cutoffMs || now - cutoffMs > CLOSED_CUTOFF_GRACE_MS) continue
      }
      if (!map.has(r.post.id)) {
        map.set(r.post.id, {
          postId: r.post.id,
          label: r.post.store_name || r.post.body || r.post.id,
          status: r.post.status,
          cutoffAt: r.post.cutoff_at ?? null,
        })
      }
    }
    return [...map.values()]
  }, [role, runnerOrders])

  return (
    <div className="space-y-4">
      <div className="no-scrollbar inline-flex max-w-full overflow-x-auto rounded-2xl border border-stone-200/90 bg-stone-100/90 p-1">
        {(['buyer', 'runner'] as const).map((r) => (
          <button
            key={r}
            type="button"
            onClick={() => {
              tgHapticSelection()
              setManualRoleState({ scope: focusScope, role: r })
            }}
            className={`inline-flex shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-xl px-4 py-2 text-xs font-bold transition active:scale-95 ${
              role === r
                ? 'bg-white text-stone-900 shadow-xs'
                : 'text-stone-500 hover:text-stone-800'
            }`}
          >
            {r === 'buyer' ? <IconShoppingBag size={14} /> : <IconTruck size={14} />}
            {t(r === 'buyer' ? 'orders.roleBuyer' : 'orders.roleRunner')}
            {counts && (
              <span
                className={`rounded-full px-1.5 py-0.5 text-[11px] tabular-nums ${
                  activeCounts && activeCounts[r] > 0
                    ? role === r
                      ? 'bg-orange-100 text-orange-700'
                      : 'bg-orange-100/80 text-orange-700'
                    : role === r
                      ? 'bg-stone-200/80 text-stone-700'
                      : 'bg-stone-200/70 text-stone-500'
                }`}
              >
                {activeCounts && activeCounts[r] > 0 ? activeCounts[r] : counts[r]}
              </span>
            )}
            {unreadCounts && unreadCounts[r] > 0 && (
              <span className="inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-sky-600 px-1 text-[10px] font-extrabold text-white tabular-nums">
                {unreadCounts[r] > 9 ? '9+' : unreadCounts[r]}
              </span>
            )}
          </button>
        ))}
      </div>

      {runnerHostedCutoffs.length > 0 && (
        <div className="space-y-2">
          {runnerHostedCutoffs.map((h) => (
            <CutoffControlBar
              key={h.postId}
              postId={h.postId}
              label={h.label}
              status={h.status}
              cutoffAt={h.cutoffAt}
              compact
              onUpdated={q.refresh}
            />
          ))}
        </div>
      )}

      {runnerGroups.length > 0 && (
        <div className="space-y-2">
          {runnerGroups.map((g) => (
            <RunnerGroupBatchBar
              key={g.postId}
              postId={g.postId}
              label={g.label}
              count={g.count}
              groupOrders={g.orders}
              onDone={q.refresh}
            />
          ))}
        </div>
      )}

      {q.status === 'loading' && !data && (
        <div className="space-y-3" aria-busy="true">
          {[0, 1].map((i) => (
            <div key={i} className="h-44 rounded-2xl border border-stone-200/70 bg-white p-4">
              <div className="h-5 w-44 rounded-lg fw-skeleton" />
              <div className="mt-3 h-2 w-full rounded-full fw-skeleton" />
              <div className="mt-4 h-16 w-full rounded-xl fw-skeleton" />
            </div>
          ))}
        </div>
      )}

      {q.status === 'error' && !data && (
        <div className="rounded-2xl border border-red-200 bg-red-50 p-4 text-sm text-red-700">
          {t('orders.loadError')}
        </div>
      )}

      {data && rows.length === 0 && (
        <div className="rounded-3xl border border-dashed border-stone-300 bg-white/80 px-6 py-12 text-center">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-stone-100 text-stone-400">
            <IconReceipt size={22} />
          </div>
          <p className="mt-3 text-sm font-medium text-stone-600">{empty}</p>
          <Link
            to="/"
            className="mt-4 inline-block rounded-2xl bg-orange-600 px-5 py-2.5 text-sm font-bold text-white shadow-xs hover:bg-orange-700"
          >
            {t('emptyCta.explore')}
          </Link>
        </div>
      )}

      {data && rows.length > 0 && (
        <div className="space-y-4">
          {activeRows.length > 0 ? (
            <div className="space-y-3">
              {activeRows.map((row) => (
                <OrderCard
                  key={`${row.role}:${row.order.id}`}
                  row={row}
                  lang={i18n.language}
                  isFocused={focusOrderId === row.order.id}
                  focusNonce={focusScope}
                  defaultChatOpen={focusChatOrderId === row.order.id}
                  onAct={act}
                  onProgress={postProgress}
                  onEditOrder={editOrder}
                  onRefresh={q.refresh}
                />
              ))}
            </div>
          ) : (
            <div className="flex items-center justify-between gap-3 rounded-2xl border border-stone-200/80 bg-stone-50/70 px-4 py-3 text-xs text-stone-600 dark:border-stone-800 dark:bg-stone-800/50 dark:text-stone-300">
              <span>{t('orders.noActiveInTab')}</span>
              <Link
                to="/"
                className="shrink-0 rounded-full bg-orange-600 px-3 py-1 text-[11px] font-bold text-white transition hover:bg-orange-700"
              >
                {t('emptyCta.explore')}
              </Link>
            </div>
          )}

          {pastRows.length > 0 && (
            <section className="overflow-hidden rounded-2xl border border-stone-200/85 bg-white/90 shadow-2xs dark:border-stone-800 dark:bg-stone-900/80">
              <button
                type="button"
                onClick={() => {
                  tgHapticSelection()
                  setPastExpandedByRole((prev) => ({ ...prev, [role]: !pastOpen }))
                }}
                aria-expanded={pastOpen}
                className="flex w-full cursor-pointer items-center justify-between gap-2 bg-stone-50/75 px-4 py-2.5 text-left transition hover:bg-stone-100/80 dark:bg-stone-800/40 dark:hover:bg-stone-800/70"
              >
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-xs font-extrabold text-stone-700 dark:text-stone-200">
                    {t('orders.pastSectionTitle')}
                  </span>
                  <span className="rounded-full bg-stone-200/80 px-1.5 py-0.5 text-[10px] font-bold text-stone-600 tabular-nums dark:bg-stone-700 dark:text-stone-300">
                    {pastRows.length}
                  </span>
                  {unratedPastCount > 0 && (
                    <span className="inline-flex items-center gap-0.5 rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-bold text-amber-800 dark:bg-amber-500/20 dark:text-amber-300">
                      <IconStar size={10} className="fill-amber-400 text-amber-500" />
                      {t('orders.unratedCount', { count: unratedPastCount })}
                    </span>
                  )}
                </div>
                <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-stone-500 dark:text-stone-400">
                  <span>{pastOpen ? t('orders.collapsePast') : t('orders.expandPast')}</span>
                  <IconChevronDown
                    size={14}
                    className={`transition-transform duration-200 ${pastOpen ? 'rotate-180' : ''}`}
                  />
                </span>
              </button>

              {pastOpen && (
                <div className="divide-y divide-stone-100 border-t border-stone-100 dark:divide-stone-800 dark:border-stone-800">
                  {pastRows.map((row) => {
                    const key = `${row.role}:${row.order.id}`
                    const isCardOpen =
                      Boolean(expandedPastOrderIds[key]) || focusOrderId === row.order.id
                    if (isCardOpen) {
                      return (
                        <div key={key} className="p-3">
                          <div className="mb-2 flex justify-end">
                            <button
                              type="button"
                              onClick={() => {
                                tgHapticSelection()
                                setExpandedPastOrderIds((prev) => ({ ...prev, [key]: false }))
                              }}
                              className="inline-flex cursor-pointer items-center gap-1 rounded-full bg-stone-100 px-2.5 py-1 text-[11px] font-semibold text-stone-600 hover:bg-stone-200 dark:bg-stone-800 dark:text-stone-300"
                            >
                              {t('orders.collapseCard')}
                            </button>
                          </div>
                          <OrderCard
                            row={row}
                            lang={i18n.language}
                            isFocused={focusOrderId === row.order.id}
                            focusNonce={focusScope}
                            defaultChatOpen={focusChatOrderId === row.order.id}
                            onAct={act}
                            onProgress={postProgress}
                            onEditOrder={editOrder}
                            onRefresh={q.refresh}
                          />
                        </div>
                      )
                    }
                    const o = row.order
                    const counterparty =
                      row.role === 'buyer' ? row.post.runner_name : row.post.buyer_name
                    const title =
                      row.post.store_name ||
                      o.item_text ||
                      (row.post.body ? row.post.body.slice(0, 24) : t('orders.privateRequestTitle'))
                    const priceVal = o.meal_price_actual ?? o.meal_price_est
                    const totalVal =
                      priceVal != null ? priceVal + (o.fee_amount ?? 0) : null
                    const needsReview = o.status === 'settled' && !row.my_review
                    return (
                      <button
                        key={key}
                        type="button"
                        onClick={() => {
                          tgHapticSelection()
                          setExpandedPastOrderIds((prev) => ({ ...prev, [key]: true }))
                        }}
                        className="flex w-full cursor-pointer items-center gap-2.5 px-3.5 py-2.5 text-left transition hover:bg-stone-50/90 dark:hover:bg-stone-800/50"
                      >
                        <UserAvatar
                          name={counterparty || 'U'}
                          avatarUrl={row.post.counterparty_avatar_url}
                          size="sm"
                        />
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5 truncate text-xs">
                            <span className="truncate font-bold text-stone-800 dark:text-stone-100">
                              {title}
                            </span>
                            {o.item_text && row.post.store_name && (
                              <span className="hidden truncate text-stone-500 sm:inline dark:text-stone-400">
                                · {o.item_text}
                              </span>
                            )}
                            {totalVal != null && (
                              <span className="shrink-0 font-semibold text-stone-600 tabular-nums dark:text-stone-300">
                                NT${totalVal}
                              </span>
                            )}
                          </div>
                          <div className="mt-0.5 flex items-center gap-1.5 text-[11px] text-stone-400">
                            <span className="truncate">{counterparty}</span>
                            <span>·</span>
                            <span
                              className={`shrink-0 font-semibold ${
                                o.status === 'settled'
                                  ? 'text-emerald-700 dark:text-emerald-400'
                                  : 'text-stone-500 dark:text-stone-400'
                              }`}
                            >
                              {t(`orders.status.${o.status}`)}
                            </span>
                            <span>·</span>
                            <span className="shrink-0">
                              {formatRelative(o.updated_at || o.created_at, Date.now(), i18n.language)}
                            </span>
                          </div>
                        </div>
                        <div className="flex shrink-0 items-center gap-1.5">
                          {needsReview && (
                            <span className="inline-flex items-center gap-0.5 rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-bold text-amber-800 dark:bg-amber-500/20 dark:text-amber-300">
                              <IconStar size={10} className="fill-amber-400 text-amber-500" />
                              {t('orders.needsReviewBadge')}
                            </span>
                          )}
                          <IconChevronRight size={14} className="text-stone-400" />
                        </div>
                      </button>
                    )
                  })}
                </div>
              )}
            </section>
          )}
        </div>
      )}
    </div>
  )
}
