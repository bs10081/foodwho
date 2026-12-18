import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router'
import { useTranslation } from 'react-i18next'

import { api, ApiError } from '../lib/api.ts'
import { useSession } from '../lib/auth-client.ts'
import { invalidateCache, useCachedQuery, useMe } from '../lib/cache.ts'
import { storeMapsHref, type FeedPost, type OrderSheet, type PostDetail } from '../lib/feed-types.ts'
import { isTelegramMiniApp, tgOpenExternalLink } from '../lib/telegram.ts'
import { buildShareInviteText, copyToClipboard, postShareUrl } from '../lib/share.ts'
import {
  formatClock,
  formatCountdown,
  formatRelative,
} from '../lib/time.ts'
import { useRealtime } from '../lib/use-realtime.ts'
import { CommentsThread, ReactionBar } from '../components/CommentsSection.tsx'
import { GroupChatPanel } from '../components/GroupChatPanel.tsx'
import { ImageLightbox } from '../components/ImageLightbox.tsx'
import { InlineTranslate } from '../components/InlineTranslate.tsx'
import { OrderChatPanel } from '../components/OrderChatPanel.tsx'
import { AgentConnectCard } from '../components/AgentConnectCard.tsx'
import { PostEditPanel } from '../components/PostEditPanel.tsx'
import { ContextualTip } from '../components/ContextualTip.tsx'
import { CutoffControlBar } from '../components/CutoffControlBar.tsx'
import { ReputationBadge, ReputationModal } from '../components/ReputationCard.tsx'
import { ReportModal } from '../components/ReportModal.tsx'
import { UserAvatar } from '../components/UserAvatar.tsx'
import { ShareSheet } from '../components/ShareSheet.tsx'
import { TranslateText } from '../components/TranslateText.tsx'
import {
  normalizeTargetLang,
  requestPostFieldsTranslation,
  useAutoTranslate,
  type TranslateApiResponse,
} from '../lib/translate.ts'
import { useToast } from '../lib/toast-context.ts'
import {
  IconArrowLeft,
  IconBookOpen,
  IconCheck,
  IconChevronDown,
  IconClock,
  IconCopy,
  IconDollar,
  IconExternalLink,
  IconFlag,
  IconGlobe,
  IconHand,
  IconImage,
  IconLanguages,
  IconLink,
  IconList,
  IconMapPin,
  IconMessage,
  IconMinus,
  IconPencil,
  IconPlus,
  IconReceipt,
  IconSchool,
  IconSearch,
  IconSend,
  IconShare,
  IconShield,
  IconSparkles,
  IconStore,
  IconUsers,
  IconX,
  IconZoomIn,
} from '../components/Icons.tsx'

type BootstrappedPost = {
  id: string
  kind: 'offer' | 'request'
  status: FeedPost['status']
  body: string
  lang: FeedPost['lang']
  meet_at: number | null
  cutoff_at: number | null
  pickup_at?: number | null
  created_at: number
  area: string | null
  pickup_point_name: string | null
  fee_offered: number | null
  capacity: number | null
  author_name: string
  store_name: string | null
  store_maps_uri: string | null
  school_name: string | null
  join_count: number
  help_count: number
  claim_name: string | null
  items: { name: string; qty: number }[]
}

function readBootstrappedPost(id: string): PostDetail | null {
  try {
    const el = document.getElementById('__FOODWHO_POST__')
    if (!el?.textContent) return null
    const raw = JSON.parse(el.textContent) as BootstrappedPost
    if (raw.id !== id) return null
    return {
      post: {
        id: raw.id,
        kind: raw.kind,
        lab_id: null,
        author_id: null,
        author_name: raw.author_name,
        body: raw.body,
        lang: raw.lang,
        meet_at: raw.meet_at,
        cutoff_at: raw.cutoff_at,
        pickup_at: raw.pickup_at ?? null,
        status: raw.status,
        created_at: raw.created_at,
        join_count: raw.join_count,
        help_count: raw.help_count,
        mine: 0,
        capacity: raw.capacity,
        claim_name: raw.claim_name,
        area: raw.area,
        pickup_point_name: raw.pickup_point_name,
        fee_offered: raw.fee_offered,
        store_name: raw.store_name,
        store_maps_uri: raw.store_maps_uri,
        school_name: raw.school_name,
        store_id: null,
      },
      claim: raw.claim_name
        ? { responder_id: null, responder_name: raw.claim_name, created_at: raw.created_at }
        : null,
      responses: [],
      structured: raw.items.length > 0 ? raw.items : null,
    }
  } catch {
    return null
  }
}

function sheetToText(sheet: OrderSheet, t: (k: string) => string): string {
  const out = [`${t('orderSheetTitle')}${sheet.store_name ? ` — ${sheet.store_name}` : ''}`]
  for (const l of sheet.lines) {
    out.push(`- ${l.item ?? t('unspecifiedItem')} x${l.qty}`)
    for (const b of l.buyers) {
      const note = b.note ? ` (${b.note})` : ''
      const price = b.price_est != null ? ` $${b.price_est}x${b.qty}` : ''
      const paid = b.paid ? ' [已付]' : ''
      out.push(`    ${b.user_name} x${b.qty}${note}${price}${paid}`)
    }
  }
  if (sheet.total != null) {
    out.push(`${t('totalLabel')}${sheet.partial ? ' ~' : ':'} $${sheet.total}`)
  }
  return out.join('\n')
}

function sheetToCalloutText(sheet: OrderSheet, isEn: boolean): string {
  const totalQty = sheet.lines.reduce((s, l) => s + l.qty, 0)
  const parts = sheet.lines.map((l) => {
    const name = l.item || (isEn ? 'unspecified item' : '未指定品項')
    const notesMap = new Map<string, number>()
    for (const b of l.buyers) {
      const n = (b.note ?? '').trim()
      if (n) notesMap.set(n, (notesMap.get(n) ?? 0) + b.qty)
    }
    const noteSummary = [...notesMap.entries()]
      .map(([n, q]) => (isEn ? `${q}x ${n}` : `${q} 份${n}`))
      .join('、')
    if (isEn) {
      return `${name} x${l.qty}${noteSummary ? ` (${noteSummary})` : ''}`
    }
    return `${name} ${l.qty} 份${noteSummary ? `（${noteSummary}）` : ''}`
  })
  if (isEn) {
    const totalStr = sheet.total != null ? `, est. NT$${sheet.total}` : ''
    return `Hi, I'd like to order for takeout (${totalQty} items${totalStr}): ${parts.join(', ')}. Thank you!`
  }
  const totalStr = sheet.total != null ? `，預估約 NT$${sheet.total}` : ''
  return `老闆你好，我要外帶（共 ${totalQty} 份${totalStr}）：\n${parts.join('、\n')}，謝謝！`
}

function inferMenuCategory(name: string): string {
  const s = name.toLowerCase()
  if (/鍋|煲/.test(s)) return '鍋物'
  if (/飯|麵|冬粉|粄條|米粉|意麵|粥|便當|丼|吐司|漢堡|三明治|蛋餅|炒|燴|河粉|烏龍|拉麵|義大利麵|水餃|鍋貼|抓餅/.test(s)) {
    return '主食'
  }
  if (/湯|羹|味噌/.test(s)) return '湯品'
  if (/茶|奶|拿鐵|咖啡|汁|飲|可樂|雪碧|汽水|冬瓜|青茶|烏龍|多多|冰沙|豆漿|鮮乳|歐蕾/.test(s)) {
    return '飲料'
  }
  if (/豆花|布丁|蛋糕|冰|仙草|愛玉|鬆餅|甜/.test(s)) return '甜點'
  if (/蛋|豆腐|燙|炸|滷|青菜|小菜|薯條|雞塊|甜不辣|米血|豬血|魷魚|嘴邊肉|肝連|海帶|豆干|毛豆|泡菜|皮蛋/.test(s)) {
    return '小菜'
  }
  return '其他'
}

const DRAFT_KEY = (id: string) => `foodwho.joinDraft.${id}`

const STATUS_BADGE: Record<string, string> = {
  open: 'bg-emerald-50 text-emerald-700 ring-emerald-200/80',
  claimed: 'bg-sky-50 text-sky-700 ring-sky-200/80',
  closed: 'bg-stone-100 text-stone-600 ring-stone-200/80',
  cancelled: 'bg-stone-100 text-stone-500 ring-stone-200/80',
  expired: 'bg-amber-50 text-amber-800 ring-amber-200/80',
}

export function PostPage() {
  const { id = '' } = useParams()
  const [searchParams, setSearchParams] = useSearchParams()
  const navigate = useNavigate()
  const { t, i18n } = useTranslation('feed')
  const { data: session } = useSession()
  const me = useMe()
  const isAdmin = Boolean(me.data?.isAdmin)
  const { toast } = useToast()

  const uiLang = i18n.language
  const targetLang = normalizeTargetLang(uiLang)
  const autoTranslate = useAutoTranslate()
  const [bodyWantsTranslated, setBodyWantsTranslated] = useState(false)
  const [manualFieldsTranslated, setManualFieldsTranslated] = useState(false)
  const [fieldsDoneKey, setFieldsDoneKey] = useState('')
  const fieldsTranslated = bodyWantsTranslated || manualFieldsTranslated || autoTranslate

  const justCreated = searchParams.get('created') === '1'
  const detailKey = id ? `/api/posts/${id}?lang=${encodeURIComponent(uiLang)}` : null
  const fetchDetail = useCallback(() => api<PostDetail>(detailKey!), [detailKey])
  const detailQuery = useCachedQuery<PostDetail>(detailKey, fetchDetail, {
    ttlMs: 5_000,
    pollMs: 45_000,
  })

  const bootstrap = useMemo(() => (id ? readBootstrappedPost(id) : null), [id])
  const detail = detailQuery.data ?? bootstrap
  const post = detail?.post ?? null

  const fieldsReqKey = `${id}:${targetLang}:${detail?.responses?.length ?? 0}:${detail?.menu?.length ?? 0}`
  const fieldsBusy = fieldsTranslated && Boolean(id) && fieldsDoneKey !== fieldsReqKey

  const isOffer = post?.kind === 'offer'
  const isAuthor = Boolean(
    post?.is_author || (session?.user?.id && post?.author_id && post.author_id === session.user.id),
  )

  const sheetKey =
    id && isOffer && (isAuthor || (post?.join_count ?? 0) > 0)
      ? `/api/posts/${id}/order-sheet`
      : null
  const fetchSheet = useCallback(() => api<OrderSheet>(sheetKey!), [sheetKey])
  const sheetQuery = useCachedQuery<OrderSheet>(sheetKey, fetchSheet, {
    ttlMs: 8_000,
    pollMs: 45_000,
  })

  // Tick live countdown every 15s
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 15_000)
    return () => clearInterval(timer)
  }, [])

  const [commentsRefreshTick, setCommentsRefreshTick] = useState(0)
  const [groupChatRefreshTick, setGroupChatRefreshTick] = useState(0)

  // Batch-translate all visible structured fields (store, menu, shopping list, activity, notes)
  // whenever Auto-Translate is active or the user clicked "Translate post / items".
  useEffect(() => {
    if (!id || !fieldsTranslated) return
    let alive = true
    void requestPostFieldsTranslation(id, targetLang)
      .catch(() => {})
      .finally(() => {
        if (alive) setFieldsDoneKey(fieldsReqKey)
      })
    return () => {
      alive = false
    }
  }, [id, fieldsTranslated, targetLang, fieldsReqKey])

  // Realtime live updates for this post!
  useRealtime((ev) => {
    if ((ev.scope === 'post' && ev.id === id) || ev.scope === 'order' || ev.scope === 'message') {
      void detailQuery.refresh()
      if (sheetKey) void sheetQuery.refresh()
      if (ev.reason === 'comment' || ev.reason === 'comment_deleted' || ev.reason === 'moderated') {
        setCommentsRefreshTick((n) => n + 1)
      }
      if (
        ev.reason === 'group_message_created' ||
        ev.reason === 'group_message_deleted' ||
        ev.reason === 'cancelled' ||
        ev.reason === 'closed' ||
        ev.reason === 'mcp_host_close_early' ||
        ev.reason === 'mcp_host_progress'
      ) {
        setGroupChatRefreshTick((n) => n + 1)
      }
    } else if (ev.reason === 'reconnect') {
      void detailQuery.refresh()
      if (sheetKey) void sheetQuery.refresh()
      setCommentsRefreshTick((n) => n + 1)
      setGroupChatRefreshTick((n) => n + 1)
    }
  })

  // Join composer state (restores draft saved before login bounce!)
  const [itemText, setItemText] = useState(() => {
    try {
      const saved = id ? sessionStorage.getItem(DRAFT_KEY(id)) : null
      return saved ? (JSON.parse(saved) as { itemText?: string }).itemText ?? '' : ''
    } catch {
      return ''
    }
  })
  const [qty, setQty] = useState(() => {
    try {
      const saved = id ? sessionStorage.getItem(DRAFT_KEY(id)) : null
      return saved ? Math.max(1, Number((JSON.parse(saved) as { qty?: number }).qty) || 1) : 1
    } catch {
      return 1
    }
  })
  const [priceEst, setPriceEst] = useState(() => {
    try {
      const saved = id ? sessionStorage.getItem(DRAFT_KEY(id)) : null
      return saved ? (JSON.parse(saved) as { priceEst?: string }).priceEst ?? '' : ''
    } catch {
      return ''
    }
  })
  const [note, setNote] = useState(() => {
    try {
      const saved = id ? sessionStorage.getItem(DRAFT_KEY(id)) : null
      return saved ? (JSON.parse(saved) as { note?: string }).note ?? '' : ''
    } catch {
      return ''
    }
  })
  type JoinCartItem = { name: string; qty: number; price: number | null }
  const [cartItems, setCartItems] = useState<JoinCartItem[]>(() => {
    try {
      const saved = id ? sessionStorage.getItem(DRAFT_KEY(id)) : null
      const parsed = saved ? (JSON.parse(saved) as { cartItems?: JoinCartItem[] }).cartItems : null
      return Array.isArray(parsed)
        ? parsed.filter((x) => x && typeof x.name === 'string' && x.name.trim())
        : []
    } catch {
      return []
    }
  })

  const [shareOpen, setShareOpen] = useState(false)
  const [reportOpen, setReportOpen] = useState(false)
  const [repOpen, setRepOpen] = useState(false)
  const [editingPost, setEditingPost] = useState(() => searchParams.get('edit') === '1')
  const [editingMyOrder, setEditingMyOrder] = useState(false)
  const [editOrderItem, setEditOrderItem] = useState('')
  const [editOrderQty, setEditOrderQty] = useState(1)
  const [editOrderNote, setEditOrderNote] = useState('')
  const [editOrderPrice, setEditOrderPrice] = useState('')
  const [editOrderBusy, setEditOrderBusy] = useState(false)
  const [editOrderErr, setEditOrderErr] = useState<string | null>(null)
  const joinFormRef = useRef<HTMLElement>(null)
  const hostNoteInputRef = useRef<HTMLInputElement>(null)

  // R4: Original menu photo lightbox, host inline manual meal add, in-place Activity chat & host quick-edit
  const [lightboxIdx, setLightboxIdx] = useState<number | null>(null)
  const [menuExpanded, setMenuExpanded] = useState(false)
  const [menuSearch, setMenuSearch] = useState('')
  const [menuCategory, setMenuCategory] = useState<string>('ALL')
  const [smartOrderBusy, setSmartOrderBusy] = useState(false)
  const [copiedCallout, setCopiedCallout] = useState(false)
  const [sheetExpanded, setSheetExpanded] = useState(false)
  const focusChatParam = searchParams.get('chat')
  const [manualChatOrderId, setManualChatOrderId] = useState<string | null | undefined>(undefined)
  const openChatOrderId = manualChatOrderId !== undefined ? manualChatOrderId : focusChatParam
  const setOpenChatOrderId = (next: string | null) => setManualChatOrderId(next)
  const [showJoinedChat, setShowJoinedChat] = useState(false)
  const [showClaimChat, setShowClaimChat] = useState(false)
  const [draftMention, setDraftMention] = useState<{ text: string; seq: number } | null>(null)

  const [hostAddOpen, setHostAddOpen] = useState(false)
  const [hostItemName, setHostItemName] = useState('')
  const [hostItemQty, setHostItemQty] = useState(1)
  const [hostItemPrice, setHostItemPrice] = useState('')
  const [hostItemNote, setHostItemNote] = useState('')
  const [hostItemForName, setHostItemForName] = useState('')
  const [hostItemPaid, setHostItemPaid] = useState(false)

  const [hostEditOrderId, setHostEditOrderId] = useState<string | null>(null)
  const [hostEditItem, setHostEditItem] = useState('')
  const [hostEditQty, setHostEditQty] = useState(1)
  const [hostEditPrice, setHostEditPrice] = useState('')
  const [hostEditNote, setHostEditNote] = useState('')
  const [hostEditBusy, setHostEditBusy] = useState(false)
  const [hostEditErr, setHostEditErr] = useState<string | null>(null)

  const focusSection = searchParams.get('focus')
  const focusNotifKey = `${focusSection ?? ''}:${searchParams.get('n') ?? ''}`
  const activitySectionRef = useRef<HTMLElement>(null)
  const commentsSectionRef = useRef<HTMLElement>(null)
  const activityRowRefs = useRef<Record<string, HTMLLIElement | null>>({})
  useEffect(() => {
    if (!focusChatParam) return
    const timer = setTimeout(() => {
      activityRowRefs.current[focusChatParam]?.scrollIntoView({
        behavior: 'smooth',
        block: 'center',
      })
    }, 220)
    return () => clearTimeout(timer)
  }, [focusChatParam, detail?.responses?.length])

  useEffect(() => {
    if (!focusSection || !post) return
    const target =
      focusSection === 'comments'
        ? commentsSectionRef.current
        : focusSection === 'activity'
          ? activitySectionRef.current
          : null
    if (!target) return
    const timer = setTimeout(() => {
      target.scrollIntoView({ behavior: 'smooth', block: 'center' })
    }, 160)
    return () => clearTimeout(timer)
  }, [focusSection, focusNotifKey, post])
  const [commentCountOverride, setCommentCountOverride] = useState<{
    postId: string
    count: number
  } | null>(null)
  const commentCount =
    commentCountOverride?.postId === id ? commentCountOverride.count : (post?.comment_count ?? 0)
  const handleCommentCount = useCallback(
    (count: number) => setCommentCountOverride({ postId: id, count }),
    [id],
  )

  async function toggleAdminHide() {
    if (!post) return
    setBusy(true)
    try {
      const path = post.hidden_at
        ? `/api/admin/mod/posts/${post.id}/restore`
        : `/api/admin/mod/posts/${post.id}/hide`
      await api(path, {
        method: 'POST',
        body: post.hidden_at ? {} : { reason: 'hidden_from_post_page' },
      })
      toast(post.hidden_at ? t('adminMod.postRestoredToast') : t('adminMod.postHiddenToast'), 'info')
      invalidateCache('/api/posts/feed')
      invalidateCache('/api/posts/areas')
      await detailQuery.refresh()
    } catch {
      toast(t('actionError.failed'), 'error')
    } finally {
      setBusy(false)
    }
  }
  const [busy, setBusy] = useState(false)
  const [confirmHostAction, setConfirmHostAction] = useState<'close' | 'cancel' | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [copiedSheet, setCopiedSheet] = useState(false)
  const claimingRef = useRef(false)

  // Update browser document title smoothly on client navigation
  useEffect(() => {
    if (!post) return
    const head = post.store_name ?? post.body.slice(0, 24)
    document.title = `${head}｜Foodwho`
    return () => {
      document.title = 'Foodwho｜校園順路團與代買媒合'
    }
  }, [post])

  if (detailQuery.status === 'error' && !post) {
    return (
      <div className="mx-auto max-w-2xl animate-fw-fade-up py-12 text-center">
        <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-stone-100 text-stone-400">
          <IconStore size={26} />
        </div>
        <h1 className="mt-4 text-lg font-bold text-stone-900">{t('postPage.notFoundTitle')}</h1>
        <p className="mt-1 text-sm text-stone-500">{t('postPage.notFoundDesc')}</p>
        <Link
          to="/"
          className="mt-5 inline-flex items-center gap-1.5 rounded-xl bg-orange-600 px-4 py-2.5 text-sm font-semibold text-white shadow-sm hover:bg-orange-700"
        >
          <IconArrowLeft size={16} />
          {t('postPage.backHome')}
        </Link>
      </div>
    )
  }

  if (!post || !detail) {
    return (
      <div className="mx-auto max-w-2xl space-y-4" aria-busy="true">
        <div className="h-6 w-28 rounded-lg fw-skeleton" />
        <div className="h-72 rounded-3xl border border-stone-200/70 bg-white p-6">
          <div className="h-5 w-24 rounded-full fw-skeleton" />
          <div className="mt-4 h-8 w-2/3 rounded-xl fw-skeleton" />
          <div className="mt-3 h-16 w-full rounded-xl fw-skeleton" />
          <div className="mt-5 grid grid-cols-3 gap-3">
            <div className="h-20 rounded-2xl fw-skeleton" />
            <div className="h-20 rounded-2xl fw-skeleton" />
            <div className="h-20 rounded-2xl fw-skeleton" />
          </div>
        </div>
      </div>
    )
  }

  const signedIn = Boolean(session?.user)
  const pastCutoff = post.cutoff_at != null && post.cutoff_at < now
  const effectiveStatus = post.status === 'open' && pastCutoff ? 'expired' : post.status
  const isOpen = effectiveStatus === 'open' && detail.claim == null
  const joined = post.kind === 'offer' && post.mine > 0
  const viewerHelped = Boolean(post.viewer_helped)
  const myResponse = signedIn
    ? detail.responses.find((r) => r.user_id === session?.user?.id && r.kind === 'join')
    : null
  // Strictly separate offer participants (kind='join') from request helpers (kind='help')
  // so the OP's own claimed order row NEVER appears inside "願意幫忙的人".
  const activityResponses = isOffer
    ? detail.responses.filter((r) => r.kind === 'join')
    : detail.responses.filter((r) => r.kind === 'help')
  const countdown = formatCountdown(post.cutoff_at, now, uiLang)
  const seatPct =
    post.capacity && post.capacity > 0
      ? Math.min(100, Math.round((post.join_count / post.capacity) * 100))
      : null

  async function refreshAll() {
    invalidateCache('/api/posts/feed')
    invalidateCache('/api/orders/mine')
    await detailQuery.refresh()
    if (sheetKey) await sheetQuery.refresh()
  }

  function syncCartPrice(nextCart: JoinCartItem[]) {
    if (nextCart.length === 0) {
      setPriceEst('')
      return
    }
    if (nextCart.length === 1) {
      // Single item: keep unit price (multiplied by qty in order-sheet)
      setPriceEst(nextCart[0].price != null ? String(nextCart[0].price) : '')
      return
    }
    // Multiple items: sum all known prices so qty=1 * priceEst equals exact total
    const hasAnyPrice = nextCart.some((it) => it.price != null)
    if (!hasAnyPrice) {
      setPriceEst('')
      return
    }
    const total = nextCart.reduce((acc, it) => acc + (it.price ?? 0) * it.qty, 0)
    setPriceEst(total > 0 ? String(total) : '')
  }

  function updateCartItemQty(name: string, delta: number) {
    setCartItems((prev) => {
      const key = name.trim()
      const next = prev
        .map((it) =>
          it.name.trim() === key
            ? { ...it, qty: Math.min(10, Math.max(0, it.qty + delta)) }
            : it,
        )
        .filter((it) => it.qty > 0)
      syncCartPrice(next)
      return next
    })
  }

  function removeCartItem(name: string) {
    setCartItems((prev) => {
      const key = name.trim()
      const next = prev.filter((it) => it.name.trim() !== key)
      syncCartPrice(next)
      return next
    })
  }

  function addCustomInputToCart() {
    const clean = itemText.trim()
    if (!clean) return
    const parsedPrice =
      priceEst.trim() !== '' && Number(priceEst) > 0 && cartItems.length === 0
        ? Math.floor(Number(priceEst))
        : null
    setCartItems((prev) => {
      const idx = prev.findIndex((it) => it.name.trim() === clean)
      const next =
        idx >= 0
          ? prev.map((it, i) =>
              i === idx ? { ...it, qty: Math.min(10, it.qty + Math.max(1, qty)) } : it,
            )
          : [...prev, { name: clean, qty: Math.min(10, Math.max(1, qty)), price: parsedPrice }]
      syncCartPrice(next)
      return next
    })
    setItemText('')
    setQty(1)
  }

  async function handleJoin() {
    if (!post) return
    if (!signedIn) {
      try {
        sessionStorage.setItem(
          DRAFT_KEY(post.id),
          JSON.stringify({ itemText, qty, priceEst, note, cartItems }),
        )
      } catch {
        /* ignore */
      }
      navigate(`/login?next=${encodeURIComponent(`/p/${post.id}`)}`)
      return
    }
    // Combine multi-selected cart items with any extra free-text item typed in the input
    const extraClean = itemText.trim()
    const combined: JoinCartItem[] = [...cartItems]
    if (extraClean) {
      const idx = combined.findIndex((it) => it.name.trim() === extraClean)
      if (idx >= 0) {
        combined[idx] = {
          ...combined[idx],
          qty: Math.min(10, combined[idx].qty + Math.max(1, qty)),
        }
      } else {
        combined.push({ name: extraClean, qty: Math.min(10, Math.max(1, qty)), price: null })
      }
    }

    let finalItemText: string | null = null
    let finalQty = Math.min(10, Math.max(1, qty))
    let finalPriceEst: number | null =
      priceEst && Number(priceEst) > 0 ? Math.floor(Number(priceEst)) : null

    if (combined.length === 1) {
      finalItemText = combined[0].name
      finalQty = Math.min(10, Math.max(1, combined[0].qty))
      if (finalPriceEst == null && combined[0].price != null) {
        finalPriceEst = combined[0].price
      }
    } else if (combined.length > 1) {
      finalItemText = combined
        .map((it) => (it.qty > 1 ? `${it.name}×${it.qty}` : it.name))
        .join(' + ')
        .slice(0, 400)
      finalQty = 1
      if (finalPriceEst == null) {
        const sum = combined.reduce((acc, it) => acc + (it.price ?? 0) * it.qty, 0)
        if (sum > 0) finalPriceEst = sum
      }
    }

    setBusy(true)
    setActionError(null)
    try {
      await api(`/api/posts/${post.id}/join`, {
        method: 'POST',
        body: {
          itemText: finalItemText,
          qty: finalQty,
          note: note.trim() || null,
          priceEst: finalPriceEst,
        },
      })
      try {
        sessionStorage.removeItem(DRAFT_KEY(post.id))
      } catch {
        /* ignore */
      }
      setCartItems([])
      setItemText('')
      setQty(1)
      setPriceEst('')
      setNote('')
      toast(t('postPage.joinedToast'))
      await refreshAll()
    } catch (e) {
      const status = e instanceof ApiError ? e.status : null
      if (status === 410) setActionError(t('actionError.closed'))
      else if (status === 409 && e instanceof ApiError && e.code === 'declined_by_host') {
        setActionError(t('actionError.declinedByHost'))
      } else if (status === 409 && e instanceof ApiError && e.code === 'capacity_full') {
        setActionError(t('postPage.capacityFull'))
      } else if (status === 409) {
        setActionError(t('actionError.stale'))
      } else {
        setActionError(t('actionError.failed'))
      }
      await refreshAll()
    } finally {
      setBusy(false)
    }
  }

  async function handleSimpleAction(path: 'leave' | 'help' | 'close' | 'cancel', toastMsg: string) {
    if (!post) return
    if (!signedIn) {
      navigate(`/login?next=${encodeURIComponent(`/p/${post.id}`)}`)
      return
    }
    setBusy(true)
    setActionError(null)
    try {
      await api(`/api/posts/${post.id}/${path}`, { method: 'POST', body: {} })
      setConfirmHostAction(null)
      toast(toastMsg)
      await refreshAll()
    } catch (e) {
      const status = e instanceof ApiError ? e.status : null
      if (status === 410) setActionError(t('actionError.closed'))
      else if (status === 409) setActionError(t('actionError.stale'))
      else setActionError(t('actionError.failed'))
      await refreshAll()
    } finally {
      setBusy(false)
    }
  }

  async function handleClaim(responderId: string) {
    if (!post || claimingRef.current) return
    claimingRef.current = true
    setBusy(true)
    setActionError(null)
    try {
      await api(`/api/posts/${post.id}/claim`, { method: 'POST', body: { responderId } })
      toast(t('postPage.claimedToast'))
      await refreshAll()
    } catch {
      setActionError(t('claimError.conflict'))
      await refreshAll()
    } finally {
      claimingRef.current = false
      setBusy(false)
    }
  }

  async function quickCopyInvite() {
    if (!post) return
    const ok = await copyToClipboard(buildShareInviteText(post, uiLang, detail?.structured))
    if (ok) toast(t('share.copiedInvite'))
  }

  async function quickCopyLink() {
    if (!post) return
    const ok = await copyToClipboard(postShareUrl(post.id))
    if (ok) toast(t('share.copiedLink'))
  }

  function pickMenuItem(name: string, price?: number | null, itemNote?: string | null) {
    let resolvedPrice: number | null = price != null ? price : null
    if (resolvedPrice == null && itemNote) {
      const m = itemNote.match(/(\d{2,4})/)
      if (m) resolvedPrice = Number(m[1])
    }
    if (editingMyOrder) {
      const clean = name.trim()
      setEditOrderItem((prev) => {
        const cur = prev.trim()
        if (!cur) return clean
        return `${cur} + ${clean}`.slice(0, 400)
      })
      if (resolvedPrice != null) {
        setEditOrderPrice((prev) => {
          const curNum = prev.trim() !== '' && Number(prev) > 0 ? Math.floor(Number(prev)) : 0
          return String(curNum + resolvedPrice!)
        })
      }
      return
    }
    // Multi-select cart: tap unselected item to add (qty 1); tap again when qty === 1
    // to toggle off; when qty >= 2 keep using +/- stepper so users don't accidentally drop it.
    const clean = name.trim()
    setCartItems((prev) => {
      const idx = prev.findIndex((it) => it.name.trim() === clean)
      let next: JoinCartItem[]
      if (idx >= 0) {
        if (prev[idx].qty === 1) {
          next = prev.filter((_, i) => i !== idx)
        } else {
          return prev
        }
      } else {
        next = [...prev, { name: clean, qty: 1, price: resolvedPrice }]
      }
      syncCartPrice(next)
      return next
    })
  }

  async function submitHostCart(e: React.FormEvent) {
    e.preventDefault()
    if (!post || !detail || cartItems.length === 0) return
    setBusy(true)
    try {
      const extraNote = hostItemNote.trim() || null
      const forName = hostItemForName.trim() || null
      const cur = (detail.structured ?? []).map((it) => ({
        name: it.name,
        qty: Math.max(1, it.qty ?? 1),
        price: it.price ?? null,
        note: it.note ?? null,
        forName: it.forName ?? null,
        paid: Boolean(it.paid),
      }))
      const added = cartItems.map((ci) => ({
        name: ci.name.trim(),
        qty: Math.min(20, Math.max(1, ci.qty)),
        price: ci.price != null ? Math.max(0, Math.floor(ci.price)) : null,
        note: extraNote,
        forName,
        paid: hostItemPaid,
      }))
      await api(`/api/posts/${post.id}`, { method: 'PATCH', body: { items: [...cur, ...added] } })
      const summaryLabel =
        added.length === 1
          ? added[0].name
          : uiLang === 'en'
            ? `${added.length} items`
            : `${added.length} 項餐點`
      setCartItems([])
      setHostItemNote('')
      setHostItemForName('')
      setHostItemPaid(false)
      toast(t('postPage.addedToMySheetToast', { name: summaryLabel }))
      await refreshAll()
    } catch {
      toast(t('actionError.failed'), 'error')
    } finally {
      setBusy(false)
    }
  }

  async function addHostManualMeal(e: React.FormEvent) {
    e.preventDefault()
    const cleanName = hostItemName.trim()
    if (!post || !detail || !cleanName) return
    setBusy(true)
    try {
      const p = hostItemPrice.trim() !== '' ? Math.max(0, Math.floor(Number(hostItemPrice))) : null
      const validPrice = p != null && !Number.isNaN(p) ? p : null
      const extraNote = hostItemNote.trim() || null
      const forName = hostItemForName.trim() || null
      const cur = (detail.structured ?? []).map((it) => ({
        name: it.name,
        qty: Math.max(1, it.qty ?? 1),
        price: it.price ?? null,
        note: it.note ?? null,
        forName: it.forName ?? null,
        paid: Boolean(it.paid),
      }))
      const next = [
        ...cur,
        {
          name: cleanName,
          qty: Math.min(20, Math.max(1, hostItemQty)),
          price: validPrice,
          note: extraNote,
          forName,
          paid: hostItemPaid,
        },
      ]
      await api(`/api/posts/${post.id}`, { method: 'PATCH', body: { items: next } })
      setHostItemName('')
      setHostItemQty(1)
      setHostItemPrice('')
      setHostItemNote('')
      setHostItemForName('')
      setHostItemPaid(false)
      setHostAddOpen(false)
      toast(t('postPage.addedToMySheetToast', { name: cleanName }))
      await refreshAll()
    } catch {
      toast(t('actionError.failed'), 'error')
    } finally {
      setBusy(false)
    }
  }

  async function toggleHostStructuredPaid(idx: number) {
    if (!post || !detail?.structured) return
    setBusy(true)
    try {
      const next = detail.structured.map((it, i) => ({
        name: it.name,
        qty: Math.max(1, it.qty ?? 1),
        price: it.price ?? null,
        note: it.note ?? null,
        forName: it.forName ?? null,
        paid: i === idx ? !it.paid : Boolean(it.paid),
      }))
      await api(`/api/posts/${post.id}`, { method: 'PATCH', body: { items: next } })
      await refreshAll()
    } catch {
      toast(t('actionError.failed'), 'error')
    } finally {
      setBusy(false)
    }
  }

  async function removeHostStructuredItem(index: number) {
    if (!post || !detail?.structured) return
    setBusy(true)
    try {
      const next = detail.structured
        .filter((_, idx) => idx !== index)
        .map((it) => ({
          name: it.name,
          qty: Math.max(1, it.qty ?? 1),
          price: it.price ?? null,
          note: it.note ?? null,
          forName: it.forName ?? null,
          paid: Boolean(it.paid),
        }))
      await api(`/api/posts/${post.id}`, { method: 'PATCH', body: { items: next } })
      toast(t('postEdit.savedToast'))
      await refreshAll()
    } catch {
      toast(t('actionError.failed'), 'error')
    } finally {
      setBusy(false)
    }
  }

  function openHostOrderEdit(r: PostDetail['responses'][number]) {
    setHostEditOrderId(r.id)
    setHostEditItem(r.item_text ?? '')
    setHostEditQty(Math.max(1, r.qty || 1))
    setHostEditPrice(r.price_est != null ? String(r.price_est) : '')
    setHostEditNote(r.note ?? '')
    setHostEditErr(null)
  }

  async function saveHostOrderEdit(e: React.FormEvent, orderId: string, orderStatus?: string) {
    e.preventDefault()
    setHostEditBusy(true)
    setHostEditErr(null)
    try {
      const numPrice =
        hostEditPrice.trim() !== '' ? Math.max(0, Math.floor(Number(hostEditPrice))) : null
      const isBoughtOrLater =
        orderStatus === 'bought' || orderStatus === 'at_pickup' || orderStatus === 'picked_up'
      const body: Record<string, unknown> = {
        itemText: hostEditItem.trim() || null,
        qty: Math.min(10, Math.max(1, hostEditQty)),
        note: hostEditNote.trim() || null,
        ...(isBoughtOrLater
          ? { mealPriceActual: numPrice != null && !Number.isNaN(numPrice) ? numPrice : null }
          : { mealPriceEst: numPrice != null && !Number.isNaN(numPrice) ? numPrice : null }),
      }
      await api(`/api/orders/${orderId}`, { method: 'PATCH', body })
      setHostEditOrderId(null)
      toast(t('orders.editedToast'))
      await refreshAll()
    } catch (err) {
      if (err instanceof ApiError && err.code === 'capacity_full') {
        setHostEditErr(t('postPage.capacityFull'))
      } else {
        setHostEditErr(t('orders.actionFailed'))
      }
    } finally {
      setHostEditBusy(false)
    }
  }

  function mentionHelperInComments(name: string) {
    setDraftMention((prev) => ({ text: `@${name} `, seq: (prev?.seq ?? 0) + 1 }))
  }

  function startEditMyOrder() {
    if (!myResponse) return
    setEditOrderItem(myResponse.item_text ?? '')
    setEditOrderQty(Math.max(1, myResponse.qty || 1))
    setEditOrderNote(myResponse.note ?? '')
    setEditOrderPrice(myResponse.price_est != null ? String(myResponse.price_est) : '')
    setEditOrderErr(null)
    setEditingMyOrder(true)
  }

  async function saveMyOrderEdit(e: React.FormEvent) {
    e.preventDefault()
    if (!myResponse) return
    const lockedAfterBuying =
      myResponse.order_status != null &&
      myResponse.order_status !== 'requested' &&
      myResponse.order_status !== 'accepted'
    setEditOrderBusy(true)
    setEditOrderErr(null)
    try {
      const numPrice =
        editOrderPrice.trim() !== '' ? Math.max(0, Math.floor(Number(editOrderPrice))) : null
      const body = lockedAfterBuying
        ? {
            note: editOrderNote.trim() || null,
            ...(numPrice != null && !Number.isNaN(numPrice) ? { mealPriceActual: numPrice } : {}),
          }
        : {
            itemText: editOrderItem.trim() || null,
            qty: Math.min(10, Math.max(1, editOrderQty)),
            note: editOrderNote.trim() || null,
            mealPriceEst: numPrice != null && !Number.isNaN(numPrice) ? numPrice : null,
          }
      await api(`/api/orders/${myResponse.id}`, { method: 'PATCH', body })
      setEditingMyOrder(false)
      toast(t('orders.editedToast'))
      await refreshAll()
    } catch (err) {
      if (err instanceof ApiError && err.code === 'capacity_full') {
        setEditOrderErr(t('postPage.capacityFull'))
      } else if (err instanceof ApiError && err.code === 'locked_after_buying') {
        setEditOrderErr(t('orders.lockedAfterBuying'))
      } else {
        setEditOrderErr(t('orders.actionFailed'))
      }
    } finally {
      setEditOrderBusy(false)
    }
  }

  const sheet = sheetQuery.data ?? null
  const menuList = detail.menu ?? []
  const menuImages = detail.menu_images ?? []
  let menuUrlHost: string | null = null
  if (post.menu_url) {
    try {
      menuUrlHost = new URL(post.menu_url).hostname.replace(/^www\./, '')
    } catch {
      menuUrlHost = post.menu_url
    }
  }
  const hasMenuCard = menuList.length > 0 || menuImages.length > 0 || Boolean(post.menu_url)
  const canAuthorEdit = isAuthor && post.status !== 'cancelled' && post.status !== 'expired'
  const myOrderEditable =
    myResponse != null &&
    myResponse.order_status !== 'settled' &&
    myResponse.order_status !== 'cancelled' &&
    myResponse.order_status !== 'expired'
  const myOrderLockedItem =
    myResponse?.order_status != null &&
    myResponse.order_status !== 'requested' &&
    myResponse.order_status !== 'accepted'

  return (
    <div className="mx-auto max-w-2xl space-y-4 animate-fw-fade-up">
      {/* Top breadcrumb bar */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Link
          to="/"
          className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-xl px-2.5 py-1.5 text-sm font-medium text-stone-600 transition hover:bg-stone-200/60 hover:text-stone-900"
        >
          <IconArrowLeft size={16} className="shrink-0" />
          {t('postPage.backFeed')}
        </Link>

        <div className="ml-auto flex flex-wrap items-center justify-end gap-2">
          {canAuthorEdit && !editingPost && (
            <button
              type="button"
              onClick={() => setEditingPost(true)}
              className="inline-flex shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-xl border border-stone-200 bg-white px-3 py-2 text-xs font-bold text-stone-700 shadow-2xs transition hover:border-orange-300 hover:bg-orange-50 hover:text-orange-700"
            >
              <IconPencil size={13} className="shrink-0" />
              {t('postEdit.editBtn')}
            </button>
          )}
          <button
            type="button"
            onClick={() => setShareOpen(true)}
            className="inline-flex shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-xl bg-stone-900 px-3.5 py-2 text-xs font-semibold text-white shadow-xs transition hover:bg-stone-800 active:scale-[0.98]"
          >
            <IconShare size={14} className="shrink-0" />
            {t('share.button')}
          </button>
        </div>
      </div>

      {/* Post-publish instant share celebration banner */}
      {justCreated && session?.user && <AgentConnectCard mode="compact" />}
      {justCreated && (
        <div className="rounded-2xl border border-orange-200 bg-gradient-to-br from-orange-50 via-amber-50/70 to-white p-4 shadow-xs dark:border-orange-500/30 dark:from-orange-500/15 dark:via-amber-500/5 dark:to-stone-900">
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-start gap-2.5">
              <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-orange-600 text-white shadow-sm">
                <IconSparkles size={16} />
              </span>
              <div>
                <h2 className="text-sm font-bold text-stone-900">{t('postPage.createdBannerTitle')}</h2>
                <p className="mt-0.5 text-xs leading-relaxed text-stone-600">
                  {t('postPage.createdBannerDesc')}
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setSearchParams({}, { replace: true })}
              aria-label="Close"
              className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-lg text-stone-400 hover:bg-stone-100 hover:text-stone-600"
            >
              <IconX size={14} />
            </button>
          </div>
          <div className="mt-3 flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => void quickCopyInvite()}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl bg-orange-600 px-3.5 py-2 text-xs font-semibold text-white shadow-xs transition hover:bg-orange-700"
            >
              <IconCopy size={14} />
              {t('share.copyInviteBtn')}
            </button>
            <button
              type="button"
              onClick={() => void quickCopyLink()}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-orange-200 bg-white px-3 py-2 text-xs font-semibold text-orange-800 transition hover:bg-orange-50"
            >
              <IconLink size={14} />
              {t('share.copyLink')}
            </button>
            <button
              type="button"
              onClick={() => setShareOpen(true)}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-stone-200 bg-white px-3 py-2 text-xs font-semibold text-stone-700 transition hover:bg-stone-50"
            >
              <IconShare size={14} />
              {t('share.moreOptions')}
            </button>
          </div>
        </div>
      )}

      {/* Hero Order Card */}
      <article className="overflow-hidden rounded-3xl border border-stone-200/80 bg-white shadow-sm">
        {/* Accent top ribbon */}
        <div
          className={`h-2 w-full ${
            !isOpen
              ? 'bg-stone-300'
              : isOffer
                ? 'bg-gradient-to-r from-orange-600 via-orange-500 to-amber-400'
                : 'bg-gradient-to-r from-sky-600 via-sky-500 to-cyan-400'
          }`}
        />

        <div className="p-5 sm:p-6">
          {/* Header badges */}
          <div className="flex flex-wrap items-center gap-2">
            <span
              className={`inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-2.5 py-1 text-xs font-bold ${
                isOffer ? 'bg-orange-100 text-orange-800' : 'bg-sky-100 text-sky-800'
              }`}
            >
              {t(`kind.${post.kind}`)}
            </span>

            <span
              className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 py-1 text-xs font-semibold ring-1 ring-inset ${
                STATUS_BADGE[effectiveStatus] ?? STATUS_BADGE.closed
              }`}
            >
              {effectiveStatus === 'open' && (
                <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-500" />
              )}
              {t(`status.${effectiveStatus}`)}
            </span>

            {post.school_name && (
              <span className="inline-flex max-w-full items-center gap-1 rounded-full bg-indigo-50 px-2.5 py-1 text-xs font-medium text-indigo-700">
                <IconSchool size={13} className="shrink-0" />
                <span className="truncate">
                  <InlineTranslate
                    text={post.school_name}
                    targetLang={uiLang}
                    active={fieldsTranslated}
                    linkify={false}
                  />
                </span>
              </span>
            )}

            <span className="ml-auto shrink-0 whitespace-nowrap text-xs text-stone-400">
              {formatRelative(post.created_at, now, uiLang)}
            </span>
          </div>

          {/* Store / Headline */}
          {post.store_name && (
            <div className="mt-4 flex flex-wrap items-center gap-2.5">
              <h1 className="text-2xl font-extrabold tracking-tight text-stone-900">
                <InlineTranslate
                  text={post.store_name}
                  targetLang={uiLang}
                  active={fieldsTranslated}
                  showOriginalSubtle
                  linkify={false}
                  originalClassName="ml-2 text-sm font-medium text-stone-400"
                />
              </h1>
              {(() => {
                const mapsHref = storeMapsHref(post.store_maps_uri, post.store_name)
                if (!mapsHref) return null
                return (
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
                    className="inline-flex items-center gap-1 rounded-full border border-stone-200 bg-stone-50 px-2.5 py-1 text-xs font-semibold text-stone-700 transition hover:border-orange-300 hover:bg-orange-50 hover:text-orange-700 dark:border-stone-700 dark:bg-stone-800 dark:text-stone-200 dark:hover:border-orange-500/50 dark:hover:text-orange-300"
                  >
                    <IconMapPin size={13} className="text-orange-600" />
                    Google Maps
                    <IconExternalLink size={12} className="text-stone-400" />
                  </a>
                )
              })()}
              {post.menu_url && (
                <a
                  href={post.menu_url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 rounded-full border border-sky-200 bg-sky-50 px-2.5 py-1 text-xs font-semibold text-sky-800 transition hover:bg-sky-100"
                >
                  <IconGlobe size={13} className="text-sky-600" />
                  {t('menu.onlineMenuBtn')}
                  <IconExternalLink size={12} className="text-sky-500" />
                </a>
              )}
            </div>
          )}

          {/* Author row */}
          <div className="mt-3 flex flex-wrap items-center gap-2.5">
            <UserAvatar name={post.author_name} avatarUrl={post.author_avatar_url} size="md" />
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <button
                type="button"
                onClick={() => setRepOpen(true)}
                className="cursor-pointer font-semibold text-stone-900 underline-offset-2 hover:underline"
                title={t('reputation.viewProfile')}
              >
                {post.author_name}
              </button>
              {detail.author_reputation && detail.author_reputation.reviewCount > 0 && (
                <ReputationBadge
                  avgScore={detail.author_reputation.avgScore}
                  reviewCount={detail.author_reputation.reviewCount}
                  onClick={() => setRepOpen(true)}
                />
              )}
            </div>
          </div>

          {/* Post body with X-style Local AI translation */}
          <TranslateText
            text={post.body}
            cacheKey={`post:${post.id}`}
            targetLang={uiLang}
            prefetchedTranslation={post.body_translated}
            allowAuto={post.status !== 'cancelled'}
            variant="post"
            className="mt-4"
            textClassName="whitespace-pre-wrap break-words text-[15px] leading-relaxed text-stone-800"
            onDisplayChange={setBodyWantsTranslated}
            fetcher={(target, opts) =>
              api<TranslateApiResponse>(`/api/posts/${post.id}/translate`, {
                method: 'POST',
                body: { lang: target, ...(opts?.force ? { force: true } : {}) },
              })
            }
          />

          {/* Telemetry bento grid */}
          <div className="mt-5 grid grid-cols-2 gap-2.5 sm:grid-cols-3">
            {/* Time tile */}
            <div className="min-w-0 rounded-2xl border border-stone-200/70 bg-stone-50/80 p-3">
              <div className="flex items-center gap-1.5 text-[11px] font-semibold text-stone-500">
                <IconClock size={13} className="shrink-0" />
                <span className="truncate">{t('cutoffLabel')}</span>
              </div>
              <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 tabular-nums">
                <span className="shrink-0 whitespace-nowrap text-lg font-extrabold leading-tight text-stone-900">
                  {post.cutoff_at ? formatClock(post.cutoff_at, uiLang) : '—'}
                </span>
                {countdown && isOpen && (
                  <span
                    className={`inline-flex shrink-0 items-center whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-bold leading-snug ${
                      countdown.urgent
                        ? 'bg-amber-100 text-amber-800'
                        : 'bg-emerald-100/90 text-emerald-800'
                    }`}
                  >
                    {countdown.label}
                  </span>
                )}
              </div>
              {post.pickup_at && (
                <div className="mt-1.5 whitespace-nowrap text-[11px] font-semibold text-orange-700 tabular-nums dark:text-orange-300">
                  {t('pickupTimeLabel')} {formatClock(post.pickup_at, uiLang)}
                </div>
              )}
              {post.meet_at && (
                <div className="mt-1 whitespace-nowrap text-[11px] text-stone-500 tabular-nums">
                  {t('meetLabel', { time: formatClock(post.meet_at, uiLang) })}
                </div>
              )}
            </div>

            {/* Location tile */}
            <div className="min-w-0 rounded-2xl border border-stone-200/70 bg-stone-50/80 p-3">
              <div className="flex items-center gap-1.5 text-[11px] font-semibold text-stone-500">
                <IconMapPin size={13} className="shrink-0" />
                <span className="truncate">{t('postPage.locationTile')}</span>
              </div>
              <div className="mt-1 line-clamp-2 break-words text-sm font-bold leading-snug text-stone-900">
                {post.pickup_point_name || post.area ? (
                  <InlineTranslate
                    text={post.pickup_point_name || post.area}
                    targetLang={uiLang}
                    active={fieldsTranslated}
                    linkify={false}
                  />
                ) : (
                  t('postPage.locationFlexible')
                )}
              </div>
              {post.pickup_point_name && post.area && (
                <div className="mt-0.5 truncate text-[11px] text-stone-500">
                  <InlineTranslate
                    text={post.area}
                    targetLang={uiLang}
                    active={fieldsTranslated}
                    linkify={false}
                  />
                </div>
              )}
            </div>

            {/* Participants OR Fee tile */}
            <div className="col-span-2 min-w-0 rounded-2xl border border-stone-200/70 bg-stone-50/80 p-3 sm:col-span-1">
              {isOffer ? (
                <>
                  <div className="flex items-center gap-1.5 text-[11px] font-semibold text-stone-500">
                    <IconUsers size={13} />
                    {t('postPage.participantsTile')}
                  </div>
                  <div className="mt-1 flex items-baseline gap-1 tabular-nums">
                    <span className="text-lg font-extrabold text-stone-900">
                      {post.capacity != null ? `${post.join_count} / ${post.capacity}` : post.join_count}
                    </span>
                    <span className="text-xs text-stone-500">{t('postPage.peopleUnit')}</span>
                  </div>
                  {seatPct != null && (
                    <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-stone-200">
                      <div
                        className="h-full rounded-full bg-gradient-to-r from-orange-500 to-amber-500 transition-all"
                        style={{ width: `${seatPct}%` }}
                      />
                    </div>
                  )}
                  <div className="mt-1.5 inline-flex items-center gap-1 text-[11px] font-bold text-emerald-700 tabular-nums">
                    <IconDollar size={12} />
                    {t('feeBadge', { fee: post.fee_offered ?? 0 })}
                  </div>
                </>
              ) : (
                <>
                  <div className="flex items-center gap-1.5 text-[11px] font-semibold text-stone-500">
                    <IconDollar size={13} />
                    {t('orders.feeLabel')}
                  </div>
                  <div className="mt-1 text-lg font-extrabold text-emerald-700 tabular-nums">
                    {post.fee_offered != null ? `NT$${post.fee_offered}` : t('postPage.feeDiscuss')}
                  </div>
                  <div className="mt-0.5 text-[11px] text-stone-500">
                    {t('actions.helpCount', { count: post.help_count })}
                  </div>
                </>
              )}
            </div>
          </div>

          {detail.claim && (
            <div className="mt-4 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl bg-sky-50 px-3.5 py-2.5 text-xs font-semibold text-sky-900 ring-1 ring-sky-200/70">
                <span className="inline-flex items-center gap-2">
                  <IconCheck size={15} className="text-sky-600" />
                  {t('claimedBuyer', { name: detail.claim.responder_name })}
                </span>
                {signedIn && detail.claim.order_id && (
                  <button
                    type="button"
                    onClick={() => setShowClaimChat((v) => !v)}
                    className={`inline-flex cursor-pointer items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-bold transition ${
                      (detail.claim.unread_messages ?? 0) > 0 && !showClaimChat
                        ? 'bg-sky-600 text-white shadow-xs hover:bg-sky-700'
                        : 'bg-white text-sky-700 ring-1 ring-sky-200 hover:bg-sky-100/70'
                    }`}
                  >
                    <IconMessage size={13} />
                    {showClaimChat ? t('orders.chatClose') : t('postPage.openOrderChat')}
                    {(detail.claim.unread_messages ?? 0) > 0 && !showClaimChat && (
                      <span className="inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-white px-1 text-[10px] font-extrabold text-sky-700">
                        {detail.claim.unread_messages}
                      </span>
                    )}
                  </button>
                )}
              </div>
              {showClaimChat && signedIn && session?.user?.id && detail.claim.order_id && (
                <OrderChatPanel
                  orderId={detail.claim.order_id}
                  counterpartyName={isAuthor ? detail.claim.responder_name : post.author_name}
                  currentUserId={session.user.id}
                  compact
                  onRead={() => void detailQuery.refresh()}
                />
              )}
            </div>
          )}

          {/* Reactions + Report / Admin quick actions */}
          <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-stone-100 pt-3">
            <ReactionBar
              postId={post.id}
              initialCounts={post.reactions}
              initialMine={post.my_reactions}
              signedIn={signedIn}
            />
            <div className="flex items-center gap-2 text-xs">
              {signedIn && !isAuthor && (
                <button
                  type="button"
                  onClick={() => setReportOpen(true)}
                  className="inline-flex cursor-pointer items-center gap-1 rounded-lg px-2 py-1 text-stone-400 hover:bg-red-50 hover:text-red-600"
                >
                  <IconFlag size={12} />
                  {t('actions.report')}
                </button>
              )}
              {isAdmin && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void toggleAdminHide()}
                  className="inline-flex cursor-pointer items-center gap-1 rounded-lg bg-stone-100 px-2.5 py-1 font-semibold text-stone-700 hover:bg-red-50 hover:text-red-700 disabled:opacity-50"
                >
                  <IconShield size={12} />
                  {post.hidden_at ? t('adminMod.restorePost') : t('adminMod.hidePost')}
                </button>
              )}
            </div>
          </div>
        </div>
      </article>

      {/* Inline Post + Menu + Personal Items Editor (Author only) */}
      {canAuthorEdit && editingPost && (
        <PostEditPanel
          detail={detail}
          onCancel={() => {
            setEditingPost(false)
            if (searchParams.get('edit')) setSearchParams({}, { replace: true })
          }}
          onSaved={async () => {
            setEditingPost(false)
            if (searchParams.get('edit')) setSearchParams({}, { replace: true })
            await refreshAll()
          }}
        />
      )}

      {/* Dedicated Reference Menu Card (Original Photos + Menu URL + Clickable Items) */}
      {hasMenuCard && (
        <section className="rounded-3xl border border-amber-200/90 bg-white p-5 shadow-sm">
          <div className="space-y-2">
            <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between">
              <div className="flex min-w-0 items-center gap-2.5">
                <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-xl bg-amber-100 text-orange-600">
                  <IconBookOpen size={15} />
                </span>
                <h2 className="min-w-0 text-sm font-bold text-stone-900">
                  {menuList.length > 0
                    ? t('postPage.menuTitle', { count: menuList.length })
                    : t('menu.sectionTitleSimple')}
                </h2>
              </div>
              <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  disabled={fieldsBusy}
                  onClick={() => setManualFieldsTranslated((v) => !v)}
                  className={`inline-flex shrink-0 cursor-pointer items-center gap-1 whitespace-nowrap rounded-xl border px-2.5 py-1.5 text-xs font-semibold transition ${
                    fieldsTranslated
                      ? 'border-sky-200 bg-sky-50 text-sky-700'
                      : 'border-stone-200 bg-white text-stone-600 hover:bg-stone-50'
                  }`}
                >
                  <IconLanguages size={12} className="shrink-0" />
                  {fieldsBusy
                    ? t('common:translate.translating')
                    : fieldsTranslated
                      ? t('common:translate.showOriginal')
                      : t('menu.translateItemsBtn')}
                </button>
                {canAuthorEdit && !editingPost && (
                  <button
                    type="button"
                    onClick={() => setEditingPost(true)}
                    className="inline-flex shrink-0 cursor-pointer items-center gap-1 whitespace-nowrap rounded-xl border border-amber-200 bg-amber-50 px-2.5 py-1.5 text-xs font-bold text-amber-900 hover:bg-amber-100"
                  >
                    <IconPencil size={12} className="shrink-0" />
                    {t('postEdit.editMenuBtn')}
                  </button>
                )}
              </div>
            </div>
            <p className="text-xs leading-relaxed text-stone-500">
              {isAuthor
                ? t('postPage.menuHintHost')
                : isOffer && isOpen
                  ? t('postPage.menuHintBuyer')
                  : t('postPage.menuHintReadOnly')}
            </p>
          </div>

          {/* Dedicated External Online Menu Link */}
          {post.menu_url && (
            <a
              href={post.menu_url}
              target="_blank"
              rel="noopener noreferrer"
              className="mt-3 flex items-center justify-between gap-2 rounded-2xl border border-sky-200/90 bg-sky-50/70 px-3.5 py-2.5 text-xs font-bold text-sky-900 transition hover:bg-sky-100/70"
            >
              <span className="inline-flex min-w-0 items-center gap-2">
                <IconGlobe size={15} className="shrink-0 text-sky-600" />
                <span className="truncate">{t('menu.openOnlineMenuCta')}</span>
                {menuUrlHost && (
                  <span className="truncate font-normal text-sky-700/80">({menuUrlHost})</span>
                )}
              </span>
              <IconExternalLink size={14} className="shrink-0 text-sky-600" />
            </a>
          )}

          {/* Original Uploaded Menu Photos (Zoomable Gallery) */}
          {menuImages.length > 0 && (
            <div className="mt-3">
              <div className="mb-1.5 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11px] font-bold text-stone-600">
                <IconImage size={13} className="shrink-0 text-orange-600" />
                <span>
                  {t('menu.originalPhotosTitle')} ({menuImages.length})
                </span>
                <span className="font-normal text-stone-400">· {t('menu.tapToZoom')}</span>
              </div>
              <div className="flex gap-2.5 overflow-x-auto pb-1">
                {menuImages.map((img, i) => (
                  <button
                    key={img.r2_key}
                    type="button"
                    onClick={() => setLightboxIdx(i)}
                    className="group relative h-28 w-28 shrink-0 cursor-zoom-in overflow-hidden rounded-2xl border border-amber-200/90 bg-stone-100 shadow-2xs transition hover:border-orange-400"
                  >
                    <img
                      src={img.url}
                      alt={t('menu.originalPhotoAlt', { n: i + 1 })}
                      loading="lazy"
                      className="h-full w-full object-cover transition duration-200 group-hover:scale-105"
                    />
                    <span className="absolute bottom-1.5 right-1.5 flex h-6 w-6 items-center justify-center rounded-full bg-black/60 text-white backdrop-blur-xs">
                      <IconZoomIn size={12} />
                    </span>
                  </button>
                ))}
              </div>
            </div>
          )}

          {menuList.length > 0 && (() => {
            const MENU_PREVIEW_LIMIT = 6
            const q = menuSearch.trim().toLowerCase()
            const canSmartOrder =
              Boolean(session?.user) &&
              isOffer &&
              isOpen &&
              ((!isAuthor && !joined) || (isAuthor && canAuthorEdit))
            const categorized = menuList.map((m) => ({
              item: m,
              category: inferMenuCategory(m.name),
            }))
            const distinctCats = Array.from(new Set(categorized.map((c) => c.category)))
            const showCategoryBar = menuList.length >= 10 && distinctCats.length >= 2
            const activeCat =
              menuCategory !== 'ALL' && distinctCats.includes(menuCategory) ? menuCategory : 'ALL'
            const filteredMenu = categorized
              .filter((c) => (activeCat === 'ALL' ? true : c.category === activeCat))
              .map((c) => c.item)
              .filter((m) =>
                q
                  ? m.name.toLowerCase().includes(q) || (m.note?.toLowerCase().includes(q) ?? false)
                  : true,
              )
            const needsMenuCollapse = !q && activeCat === 'ALL' && filteredMenu.length > MENU_PREVIEW_LIMIT
            const isMenuCollapsed = needsMenuCollapse && !menuExpanded
            const visibleMenu = isMenuCollapsed
              ? filteredMenu.slice(0, MENU_PREVIEW_LIMIT + 2)
              : filteredMenu
            const hiddenMenuCount = Math.max(0, filteredMenu.length - MENU_PREVIEW_LIMIT)

            async function handleSmartOrder() {
              if (!menuSearch.trim() || smartOrderBusy) return
              setSmartOrderBusy(true)
              try {
                const res = await api<{
                  items: { name: string; qty: number; price: number | null }[]
                  note: string | null
                  budgetMax: number | null
                  estimatedTotal: number | null
                  budgetExceeded: boolean
                }>('/api/ai/smart-order', {
                  method: 'POST',
                  body: {
                    query: menuSearch.trim(),
                    menu: menuList.map((m) => ({ name: m.name, price: m.price, note: m.note })),
                  },
                })
                if (res.items.length === 0) {
                  toast(
                    uiLang === 'en'
                      ? 'Could not match items from this menu — try picking directly.'
                      : '菜單上找不到對應品項，建議直接點選或調整說法。',
                    'error',
                  )
                  return
                }
                setCartItems((prev) => {
                  const next = [...prev]
                  for (const hit of res.items) {
                    const idx = next.findIndex((c) => c.name.trim() === hit.name.trim())
                    if (idx >= 0) {
                      next[idx] = { ...next[idx], qty: Math.min(20, next[idx].qty + hit.qty) }
                    } else {
                      next.push({ name: hit.name, qty: hit.qty, price: hit.price })
                    }
                  }
                  return next
                })
                if (res.note && !isAuthor) {
                  setNote((prev) => (prev ? `${prev}、${res.note}` : res.note!))
                }
                setMenuSearch('')
                if (res.budgetExceeded && res.budgetMax != null && res.estimatedTotal != null) {
                  toast(
                    uiLang === 'en'
                      ? `Added ${res.items.length} item(s), but est. NT$${res.estimatedTotal} exceeds your NT$${res.budgetMax} budget.`
                      : `已加入 ${res.items.length} 項，但預估 NT$${res.estimatedTotal} 超過你的 NT$${res.budgetMax} 預算！`,
                    'error',
                  )
                } else {
                  toast(
                    uiLang === 'en'
                      ? `Added ${res.items.length} item(s) to your order!`
                      : `已幫你把 ${res.items.length} 個品項加入點餐清單！`,
                  )
                }
              } catch {
                toast(
                  uiLang === 'en' ? 'Smart order failed, please pick manually.' : 'AI 解析失敗，請直接點選品項。',
                  'error',
                )
              } finally {
                setSmartOrderBusy(false)
              }
            }

            return (
              <div className="mt-3.5 space-y-2.5">
                {canSmartOrder && (
                  <ContextualTip
                    id="post_multiselect"
                    tone="orange"
                    text={
                      uiLang === 'en'
                        ? 'Tip: Tap items to multi-select (tap again at ×1 to remove), or type naturally and press AI Pick.'
                        : '小提示：點菜單可複選多項（數量 1 再點一下即取消），也可直接輸入「控肉飯不要香菜加蛋」按 AI 幫我點！'
                    }
                  />
                )}

                {showCategoryBar && (
                  <div className="no-scrollbar flex items-center gap-1.5 overflow-x-auto pb-0.5">
                    <button
                      type="button"
                      onClick={() => setMenuCategory('ALL')}
                      className={`shrink-0 cursor-pointer rounded-full px-3 py-1 text-[11px] font-bold transition ${
                        activeCat === 'ALL'
                          ? 'bg-orange-600 text-white shadow-2xs'
                          : 'border border-stone-200/90 bg-stone-50 text-stone-600 hover:border-orange-300 dark:border-stone-700 dark:bg-stone-800 dark:text-stone-300'
                      }`}
                    >
                      {uiLang === 'en' ? `All (${menuList.length})` : `全部 (${menuList.length})`}
                    </button>
                    {distinctCats.map((cat) => {
                      const count = categorized.filter((c) => c.category === cat).length
                      const active = activeCat === cat
                      return (
                        <button
                          key={cat}
                          type="button"
                          onClick={() => setMenuCategory(cat)}
                          className={`shrink-0 cursor-pointer rounded-full px-3 py-1 text-[11px] font-bold transition ${
                            active
                              ? 'bg-orange-600 text-white shadow-2xs'
                              : 'border border-stone-200/90 bg-stone-50 text-stone-600 hover:border-orange-300 dark:border-stone-700 dark:bg-stone-800 dark:text-stone-300'
                          }`}
                        >
                          {cat} ({count})
                        </button>
                      )
                    })}
                  </div>
                )}

                {(menuList.length >= 10 || canSmartOrder) && (
                  <div className="flex items-center gap-1.5">
                    <div className="relative flex-1">
                      <IconSearch
                        size={14}
                        className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-stone-400"
                      />
                      <input
                        value={menuSearch}
                        onChange={(e) => setMenuSearch(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' && canSmartOrder && menuSearch.trim().length >= 2) {
                            e.preventDefault()
                            void handleSmartOrder()
                          }
                        }}
                        placeholder={
                          canSmartOrder
                            ? uiLang === 'en'
                              ? 'Search menu or type "stinky tofu + braised pork rice under 150"...'
                              : `搜尋品項，或直接說「臭豆腐＋控肉飯不要香菜，預算 150 內」…`
                            : uiLang === 'en'
                              ? `Search ${menuList.length} menu items...`
                              : `搜尋菜單品項（共 ${menuList.length} 項）…`
                        }
                        className="w-full rounded-xl border border-stone-200/90 bg-stone-50/80 py-2 pl-8.5 pr-8 text-base sm:text-xs text-stone-900 placeholder:text-stone-400 focus:border-orange-500 focus:bg-white focus:outline-none"
                      />
                      {menuSearch && (
                        <button
                          type="button"
                          onClick={() => setMenuSearch('')}
                          aria-label="Clear menu search"
                          className="absolute right-2.5 top-1/2 -translate-y-1/2 cursor-pointer text-stone-400 hover:text-stone-700"
                        >
                          <IconX size={13} />
                        </button>
                      )}
                    </div>
                    {canSmartOrder && menuSearch.trim().length >= 2 && (
                      <button
                        type="button"
                        disabled={smartOrderBusy}
                        onClick={() => void handleSmartOrder()}
                        className="inline-flex shrink-0 cursor-pointer items-center gap-1 whitespace-nowrap rounded-xl bg-gradient-to-r from-orange-600 to-amber-500 px-3 py-2 text-xs font-extrabold text-white shadow-2xs transition hover:from-orange-700 hover:to-amber-600 disabled:opacity-50"
                      >
                        <IconSparkles size={13} />
                        {smartOrderBusy
                          ? uiLang === 'en'
                            ? 'Picking...'
                            : '解析中…'
                          : uiLang === 'en'
                            ? 'AI Pick'
                            : 'AI 幫我點'}
                      </button>
                    )}
                  </div>
                )}

                {needsMenuCollapse && menuExpanded && (
                  <div className="sticky top-[calc(var(--fw-safe-top)+3.75rem)] z-20 mb-2.5 flex items-center justify-between gap-2 rounded-2xl border border-stone-200/80 bg-white/90 px-3 py-1.5 shadow-sm backdrop-blur-md dark:border-stone-700/80 dark:bg-stone-900/90">
                    <span className="text-[11px] font-bold text-stone-600 dark:text-stone-300">
                      {uiLang === 'en'
                        ? `Menu · ${filteredMenu.length} items`
                        : `參考菜單 · 共 ${filteredMenu.length} 項`}
                    </span>
                    <button
                      type="button"
                      onClick={() => setMenuExpanded(false)}
                      className="inline-flex cursor-pointer items-center gap-1 rounded-xl bg-stone-100 px-2.5 py-1 text-[11px] font-bold text-stone-700 transition hover:bg-orange-50 hover:text-orange-700 dark:bg-stone-800 dark:text-stone-200 dark:hover:bg-orange-500/20 dark:hover:text-orange-300"
                    >
                      <span>{uiLang === 'en' ? 'Collapse' : '收合菜單'}</span>
                      <IconChevronDown size={13} className="rotate-180" />
                    </button>
                  </div>
                )}

                {filteredMenu.length === 0 ? (
                  <p className="rounded-2xl border border-dashed border-stone-200 py-5 text-center text-xs text-stone-400">
                    {uiLang === 'en' ? 'No matching menu items.' : '找不到符合的菜單品項。'}
                  </p>
                ) : (
                  <div className="relative">
                    <div
                      className={`grid grid-cols-1 gap-2 sm:grid-cols-2 ${
                        isMenuCollapsed ? 'max-h-[300px] sm:max-h-[260px] overflow-hidden' : ''
                      }`}
                    >
                      {visibleMenu.map((m, idx) => {
                        const clickableBuyer = !isAuthor && ((isOffer && isOpen && !joined) || editingMyOrder)
                        const clickableHost = isAuthor && canAuthorEdit && isOffer
                        const canPick = clickableBuyer || clickableHost
                        const usesCart = (!isAuthor && isOffer && isOpen && !joined) || clickableHost
                        const cartMatch = usesCart
                          ? cartItems.find((ci) => ci.name.trim() === m.name.trim())
                          : undefined
                        const selected =
                          Boolean(cartMatch) ||
                          (!isAuthor && !joined && itemText.trim() === m.name.trim()) ||
                          (editingMyOrder && editOrderItem.includes(m.name.trim()))
                        const canTapCard = canPick && (!cartMatch || cartMatch.qty === 1)
                        return (
                          <div
                            key={`${m.name}-${idx}`}
                            onClick={
                              canTapCard
                                ? () => pickMenuItem(m.name, m.price, m.note)
                                : undefined
                            }
                            className={`flex items-center justify-between gap-2 rounded-2xl border px-3.5 py-2.5 text-xs transition ${
                              selected
                                ? `${canTapCard ? 'cursor-pointer ' : ''}border-orange-500 bg-orange-50 ring-1 ring-orange-400/40`
                                : canPick
                                  ? 'cursor-pointer border-stone-200/80 bg-stone-50/70 hover:border-orange-300 hover:bg-orange-50/50'
                                  : 'border-stone-200/70 bg-stone-50/60'
                            }`}
                          >
                            <div className="min-w-0 flex-1">
                              <div className="break-words font-bold text-stone-900">
                                <InlineTranslate
                                  text={m.name}
                                  targetLang={uiLang}
                                  active={fieldsTranslated}
                                  showOriginalSubtle
                                  linkify={false}
                                />
                              </div>
                              {m.note && (
                                <div className="break-words text-[11px] text-stone-500">
                                  <InlineTranslate
                                    text={m.note}
                                    targetLang={uiLang}
                                    active={fieldsTranslated}
                                  />
                                </div>
                              )}
                            </div>
                            <div className="flex shrink-0 items-center gap-1.5">
                              {m.price != null && (
                                <span className="whitespace-nowrap font-extrabold text-orange-700 tabular-nums">
                                  NT${m.price}
                                </span>
                              )}
                              {canPick && cartMatch ? (
                                <div
                                  className="inline-flex items-center gap-0.5 rounded-lg bg-orange-600 p-0.5 text-white shadow-2xs"
                                  onClick={(e) => e.stopPropagation()}
                                >
                                  <button
                                    type="button"
                                    onClick={() => updateCartItemQty(m.name, -1)}
                                    aria-label="Decrease item quantity"
                                    className="flex h-6 w-6 cursor-pointer items-center justify-center rounded-md hover:bg-orange-700"
                                  >
                                    <IconMinus size={11} />
                                  </button>
                                  <span className="min-w-5 text-center text-[11px] font-extrabold tabular-nums">
                                    {cartMatch.qty}
                                  </span>
                                  <button
                                    type="button"
                                    onClick={() => updateCartItemQty(m.name, 1)}
                                    aria-label="Increase item quantity"
                                    className="flex h-6 w-6 cursor-pointer items-center justify-center rounded-md hover:bg-orange-700"
                                  >
                                    <IconPlus size={11} />
                                  </button>
                                </div>
                              ) : canPick ? (
                                <span className="whitespace-nowrap rounded-lg bg-orange-600 px-2 py-0.5 text-[10px] font-bold text-white">
                                  {editingMyOrder
                                    ? uiLang === 'en'
                                      ? '+ Add'
                                      : '+ 加入'
                                    : t('postPage.menuPickBtn')}
                                </span>
                              ) : null}
                            </div>
                          </div>
                        )
                      })}
                    </div>

                    {/* Progressive blur + gradient fade when collapsed */}
                    {isMenuCollapsed && (
                      <>
                        <div
                          aria-hidden="true"
                          className="pointer-events-none absolute inset-x-0 bottom-0 h-24 backdrop-blur-[2.5px] [mask-image:linear-gradient(to_bottom,transparent_0%,black_75%)] [-webkit-mask-image:linear-gradient(to_bottom,transparent_0%,black_75%)]"
                        />
                        <div
                          aria-hidden="true"
                          className="pointer-events-none absolute inset-x-0 bottom-0 h-24 bg-gradient-to-t from-white via-white/85 to-transparent dark:from-[#1c1917] dark:via-[#1c1917]/85 dark:to-transparent"
                        />
                      </>
                    )}
                  </div>
                )}

                {needsMenuCollapse && (
                  <button
                    type="button"
                    onClick={() => setMenuExpanded((v) => !v)}
                    className="mt-2 flex w-full cursor-pointer items-center justify-center gap-1.5 rounded-2xl border border-stone-200/90 bg-stone-50/90 px-4 py-2 text-xs font-bold text-stone-700 transition hover:border-orange-300 hover:bg-orange-50/60 hover:text-orange-700"
                  >
                    <span>
                      {menuExpanded
                        ? uiLang === 'en'
                          ? 'Collapse menu'
                          : '收合菜單'
                        : uiLang === 'en'
                          ? `Show full menu (+${hiddenMenuCount} more)`
                          : `展開完整菜單（還有 ${hiddenMenuCount} 項）`}
                    </span>
                    <IconChevronDown
                      size={14}
                      className={`transition-transform duration-200 ${menuExpanded ? 'rotate-180' : ''}`}
                    />
                  </button>
                )}
              </div>
            )
          })()}

          {/* Host unified multi-select confirmation card right below the menu */}
          {isAuthor && canAuthorEdit && isOffer && cartItems.length > 0 && (
            <form
              onSubmit={(e) => void submitHostCart(e)}
              className="mt-3 space-y-2.5 rounded-2xl border border-orange-200/90 bg-orange-50/70 p-3.5 text-xs"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="font-bold text-orange-950">
                  {uiLang === 'en'
                    ? `Selected ${cartItems.length} item(s) (${cartItems.reduce((s, it) => s + it.qty, 0)} total)`
                    : `已選 ${cartItems.length} 種共 ${cartItems.reduce((s, it) => s + it.qty, 0)} 份`}
                  {cartItems.some((it) => it.price != null) && (
                    <span className="ml-1.5 text-orange-700 tabular-nums">
                      · ≈ NT${cartItems.reduce((s, it) => s + (it.price ?? 0) * it.qty, 0)}
                    </span>
                  )}
                </span>
                <button
                  type="button"
                  onClick={() => setCartItems([])}
                  className="cursor-pointer text-[11px] font-semibold text-stone-500 hover:text-red-600"
                >
                  {uiLang === 'en' ? 'Clear all' : '全部清空'}
                </button>
              </div>

              <div className="flex flex-wrap gap-1.5">
                {cartItems.map((ci) => (
                  <span
                    key={ci.name}
                    className="inline-flex items-center gap-1 rounded-full bg-white px-2.5 py-1 text-[11px] font-bold text-stone-800 ring-1 ring-orange-200/80"
                  >
                    <span>
                      {ci.name} ×{ci.qty}
                    </span>
                    <button
                      type="button"
                      onClick={() => removeCartItem(ci.name)}
                      aria-label="Remove item"
                      className="cursor-pointer text-stone-400 hover:text-red-600"
                    >
                      <IconX size={11} />
                    </button>
                  </span>
                ))}
              </div>

              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <input
                  value={hostItemNote}
                  onChange={(e) => setHostItemNote(e.target.value)}
                  maxLength={200}
                  placeholder={t('postPage.notePlaceholder')}
                  className="w-full rounded-xl border border-stone-200 bg-white px-3 py-2 text-base sm:text-xs focus:border-orange-500 focus:outline-none"
                />
                <input
                  value={hostItemForName}
                  onChange={(e) => setHostItemForName(e.target.value)}
                  maxLength={40}
                  placeholder={
                    uiLang === 'en'
                      ? 'For someone else? Name (optional)'
                      : '幫別人面對面代登記？（填姓名，留空為自己）'
                  }
                  className="w-full rounded-xl border border-stone-200 bg-white px-3 py-2 text-base sm:text-xs focus:border-orange-500 focus:outline-none"
                />
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2">
                <label className="inline-flex cursor-pointer items-center gap-1.5 text-[11px] font-semibold text-emerald-800">
                  <input
                    type="checkbox"
                    checked={hostItemPaid}
                    onChange={(e) => setHostItemPaid(e.target.checked)}
                    className="h-4 w-4 rounded accent-emerald-600"
                  />
                  <span>
                    💰 {uiLang === 'en' ? 'Already paid upfront' : '已先付清'}
                  </span>
                </label>
                <button
                  type="submit"
                  disabled={busy}
                  className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl bg-orange-600 px-4 py-2 text-xs font-bold text-white shadow-xs hover:bg-orange-700 disabled:opacity-50"
                >
                  <IconPlus size={13} />
                  {uiLang === 'en' ? 'Add to order sheet' : '加入採購清單'}
                </button>
              </div>
            </form>
          )}

          {/* Multi-select quick jump bar right below the menu */}
          {!isAuthor && isOffer && isOpen && !joined && cartItems.length > 0 && (
            <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-orange-200 bg-orange-50/80 px-3.5 py-2.5 text-xs">
              <span className="font-bold text-orange-900">
                {uiLang === 'en'
                  ? `Selected ${cartItems.reduce((s, it) => s + it.qty, 0)} item(s)`
                  : `已選 ${cartItems.length} 種共 ${cartItems.reduce((s, it) => s + it.qty, 0)} 份`}
                {cartItems.some((it) => it.price != null) && (
                  <span className="ml-1.5 text-orange-700 tabular-nums">
                    · ≈ NT${cartItems.reduce((s, it) => s + (it.price ?? 0) * it.qty, 0)}
                  </span>
                )}
              </span>
              <button
                type="button"
                onClick={() =>
                  joinFormRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' })
                }
                className="cursor-pointer rounded-xl bg-orange-600 px-3 py-1.5 text-[11px] font-bold text-white shadow-2xs hover:bg-orange-700"
              >
                {uiLang === 'en' ? 'Review & join ↓' : '去填備註並送出 ↓'}
              </button>
            </div>
          )}
        </section>
      )}

      {/* Actionable Panel: Join Offer / Help Request / Joined State */}
      {isOffer && !isAuthor && isOpen && !joined && (
        <section ref={joinFormRef} className="rounded-3xl border border-orange-200/80 bg-white p-5 shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-base font-bold text-stone-900">{t('postPage.joinCardTitle')}</h2>
            {!signedIn && (
              <span className="whitespace-nowrap rounded-full bg-orange-50 px-2.5 py-0.5 text-[11px] font-semibold text-orange-700">
                {t('postPage.signInAfterFill')}
              </span>
            )}
          </div>

          {/* Quick-pick chips fallback when no dedicated menu exists but author listed own items */}
          {menuList.length === 0 && detail.structured && detail.structured.length > 0 && (
            <div className="mt-3">
              <p className="text-xs font-medium text-stone-500">{t('postPage.quickPickMenu')}</p>
              <div className="mt-2 flex flex-wrap gap-1.5">
                {detail.structured.map((it, idx) => {
                  const active =
                    cartItems.some((ci) => ci.name.trim() === it.name.trim()) ||
                    itemText.trim() === it.name.trim()
                  return (
                    <button
                      key={`${it.name}-${idx}`}
                      type="button"
                      onClick={() => pickMenuItem(it.name, null, it.note)}
                      className={`cursor-pointer rounded-full px-3 py-1.5 text-xs font-semibold transition ${
                        active
                          ? 'bg-orange-600 text-white shadow-xs'
                          : 'border border-stone-200 bg-stone-50 text-stone-700 hover:border-orange-300 hover:bg-orange-50'
                      }`}
                    >
                      <InlineTranslate
                        text={it.name}
                        targetLang={uiLang}
                        active={fieldsTranslated}
                        linkify={false}
                      />
                      {it.note ? (
                        <>
                          {' · '}
                          <InlineTranslate
                            text={it.note}
                            targetLang={uiLang}
                            active={fieldsTranslated}
                            linkify={false}
                          />
                        </>
                      ) : null}
                    </button>
                  )
                })}
              </div>
            </div>
          )}

          <div className="mt-4 space-y-3">
            {/* Multi-selected items cart */}
            {cartItems.length > 0 && (
              <div className="rounded-2xl border border-orange-200/80 bg-orange-50/50 p-3 space-y-2">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-bold text-orange-950">
                    {uiLang === 'en'
                      ? `Selected items (${cartItems.length})`
                      : `已選品項（${cartItems.length} 種）`}
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setCartItems([])
                      setPriceEst('')
                    }}
                    className="cursor-pointer text-[11px] font-semibold text-stone-500 hover:text-red-600"
                  >
                    {uiLang === 'en' ? 'Clear all' : '全部清空'}
                  </button>
                </div>
                <ul className="space-y-1.5">
                  {cartItems.map((ci) => (
                    <li
                      key={ci.name}
                      className="flex items-center justify-between gap-2 rounded-xl bg-white px-3 py-2 text-xs shadow-2xs ring-1 ring-orange-200/60"
                    >
                      <div className="min-w-0 flex-1">
                        <span className="break-words font-bold text-stone-900">{ci.name}</span>
                        {ci.price != null && (
                          <span className="ml-1.5 text-[11px] font-semibold text-orange-700 tabular-nums">
                            NT${ci.price * ci.qty}
                          </span>
                        )}
                      </div>
                      <div className="flex shrink-0 items-center gap-1">
                        <button
                          type="button"
                          onClick={() => updateCartItemQty(ci.name, -1)}
                          aria-label="Decrease quantity"
                          className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-lg border border-stone-200 bg-stone-50 text-stone-700 hover:bg-stone-100"
                        >
                          <IconMinus size={11} />
                        </button>
                        <span className="min-w-6 text-center font-bold text-stone-900 tabular-nums">
                          ×{ci.qty}
                        </span>
                        <button
                          type="button"
                          onClick={() => updateCartItemQty(ci.name, 1)}
                          aria-label="Increase quantity"
                          className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-lg border border-stone-200 bg-stone-50 text-stone-700 hover:bg-stone-100"
                        >
                          <IconPlus size={11} />
                        </button>
                        <button
                          type="button"
                          onClick={() => removeCartItem(ci.name)}
                          aria-label="Remove item"
                          className="ml-0.5 flex h-7 w-7 cursor-pointer items-center justify-center rounded-lg text-stone-400 hover:bg-red-50 hover:text-red-600"
                        >
                          <IconX size={12} />
                        </button>
                      </div>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-[1fr_auto]">
              <input
                value={itemText}
                onChange={(e) => setItemText(e.target.value)}
                maxLength={200}
                placeholder={
                  cartItems.length > 0
                    ? uiLang === 'en'
                      ? 'Add another custom item (optional)...'
                      : '還要加點其他品項嗎？（可自填或直接點上方菜單）'
                    : t('postPage.itemInputPlaceholder')
                }
                className="w-full rounded-xl border border-stone-300 bg-white px-3.5 py-2.5 text-base sm:text-sm text-stone-900 placeholder:text-stone-400 focus:border-orange-500 focus:outline-none focus:ring-2 focus:ring-orange-500/20"
              />
              {cartItems.length > 0 ? (
                <button
                  type="button"
                  disabled={!itemText.trim()}
                  onClick={addCustomInputToCart}
                  className="inline-flex h-11 cursor-pointer items-center justify-center gap-1 rounded-xl border border-orange-300 bg-orange-50 px-3.5 text-xs font-bold text-orange-700 hover:bg-orange-100 disabled:opacity-40"
                >
                  <IconPlus size={13} />
                  {uiLang === 'en' ? 'Add item' : '加入品項'}
                </button>
              ) : (
                /* Qty stepper */
                <div className="flex items-center justify-between rounded-xl border border-stone-300 bg-stone-50 px-2 py-1 sm:w-32">
                  <button
                    type="button"
                    onClick={() => setQty((q) => Math.max(1, q - 1))}
                    className="flex h-9 w-9 cursor-pointer items-center justify-center rounded-lg text-stone-600 hover:bg-white hover:shadow-xs"
                    aria-label="Decrease quantity"
                  >
                    <IconMinus size={14} />
                  </button>
                  <span className="text-sm font-bold text-stone-900 tabular-nums">×{qty}</span>
                  <button
                    type="button"
                    onClick={() => setQty((q) => Math.min(10, q + 1))}
                    className="flex h-9 w-9 cursor-pointer items-center justify-center rounded-lg text-stone-600 hover:bg-white hover:shadow-xs"
                    aria-label="Increase quantity"
                  >
                    <IconPlus size={14} />
                  </button>
                </div>
              )}
            </div>

            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              <input
                value={note}
                onChange={(e) => setNote(e.target.value)}
                maxLength={200}
                placeholder={t('postPage.notePlaceholder')}
                className="w-full rounded-xl border border-stone-200 bg-stone-50/70 px-3.5 py-2 text-base sm:text-sm text-stone-900 placeholder:text-stone-400 focus:border-orange-500 focus:bg-white focus:outline-none focus:ring-2 focus:ring-orange-500/20"
              />
              <input
                type="number"
                min={0}
                max={10000}
                value={priceEst}
                onChange={(e) => setPriceEst(e.target.value)}
                placeholder={t('actions.pricePrompt')}
                className="w-full rounded-xl border border-stone-200 bg-stone-50/70 px-3.5 py-2 text-base sm:text-sm text-stone-900 placeholder:text-stone-400 focus:border-orange-500 focus:bg-white focus:outline-none focus:ring-2 focus:ring-orange-500/20"
              />
            </div>

            <button
              type="button"
              disabled={busy}
              onClick={() => void handleJoin()}
              className="flex w-full cursor-pointer items-center justify-center gap-2 rounded-2xl bg-gradient-to-r from-orange-600 to-orange-500 px-5 py-3 text-sm font-bold text-white shadow-sm shadow-orange-600/20 transition hover:from-orange-700 hover:to-orange-600 active:scale-[0.99] disabled:opacity-50"
            >
              <IconPlus size={16} />
              {signedIn ? t('postPage.joinSubmit') : t('postPage.loginToJoin')}
            </button>
          </div>
        </section>
      )}

      {/* Already joined state (with inline Buyer Order Editor!) */}
      {isOffer && joined && (
        <>
        {!justCreated && session?.user && <AgentConnectCard mode="compact" />}
        <section className="rounded-3xl border border-emerald-200 bg-emerald-50/70 p-5">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex min-w-0 flex-1 items-start gap-2.5">
              <span className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-2xl bg-emerald-600 text-white">
                <IconCheck size={18} />
              </span>
              <div className="min-w-0">
                <h2 className="text-sm font-bold text-emerald-950">{t('postPage.alreadyJoinedTitle')}</h2>
                {myResponse && (
                  <p className="break-words text-xs text-emerald-800">
                    {myResponse.item_text ? (
                      <InlineTranslate
                        text={myResponse.item_text}
                        targetLang={uiLang}
                        active={fieldsTranslated}
                        showOriginalSubtle
                        linkify={false}
                      />
                    ) : (
                      t('unspecifiedItem')
                    )}
                    {myResponse.item_text?.includes('+')
                      ? myResponse.qty > 1
                        ? uiLang === 'en'
                          ? ` (${myResponse.qty} items)`
                          : `（共 ${myResponse.qty} 份）`
                        : ''
                      : myResponse.item_text && /[×xX*]\s*\d{1,2}\s*$/.test(myResponse.item_text.trim())
                        ? ''
                        : ` ×${myResponse.qty}`}
                    {myResponse.note ? (
                      <>
                        （
                        <InlineTranslate
                          text={myResponse.note}
                          targetLang={uiLang}
                          active={fieldsTranslated}
                        />
                        ）
                      </>
                    ) : null}
                    {myResponse.price_est != null ? ` · NT$${myResponse.price_est}` : ''}
                  </p>
                )}
              </div>
            </div>
            <div className="flex shrink-0 flex-wrap items-center gap-2">
              {myResponse?.can_chat && (
                <button
                  type="button"
                  onClick={() => setShowJoinedChat((v) => !v)}
                  className={`inline-flex cursor-pointer items-center gap-1.5 rounded-xl px-3 py-2 text-xs font-bold transition ${
                    (myResponse.unread_messages ?? 0) > 0 && !showJoinedChat
                      ? 'bg-sky-600 text-white shadow-xs hover:bg-sky-700'
                      : 'border border-sky-200 bg-white text-sky-700 hover:bg-sky-50'
                  }`}
                >
                  <IconMessage size={13} />
                  {showJoinedChat ? t('orders.chatClose') : t('postPage.chatWithHost')}
                  {(myResponse.unread_messages ?? 0) > 0 && !showJoinedChat && (
                    <span className="inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-white px-1 text-[10px] font-extrabold text-sky-700">
                      {myResponse.unread_messages}
                    </span>
                  )}
                </button>
              )}
              {myOrderEditable && !editingMyOrder && (
                <button
                  type="button"
                  onClick={startEditMyOrder}
                  className="inline-flex cursor-pointer items-center gap-1 rounded-xl border border-emerald-300 bg-white px-3 py-2 text-xs font-bold text-emerald-900 hover:bg-emerald-50"
                >
                  <IconPencil size={12} />
                  {t('orders.editOrderBtn')}
                </button>
              )}
              <Link
                to="/orders"
                className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-700 px-3.5 py-2 text-xs font-semibold text-white hover:bg-emerald-800"
              >
                <IconReceipt size={14} />
                {t('postPage.goOrders')}
              </Link>
              {isOpen && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleSimpleAction('leave', t('postPage.leftToast'))}
                  className="cursor-pointer rounded-xl border border-emerald-300 bg-white px-3 py-2 text-xs font-semibold text-emerald-900 hover:bg-emerald-50 disabled:opacity-50"
                >
                  {t('actions.leave')}
                </button>
              )}
            </div>
          </div>

          {editingMyOrder && myResponse && (
            <form
              onSubmit={(e) => void saveMyOrderEdit(e)}
              className="animate-fw-fade-up mt-3.5 space-y-2.5 rounded-2xl border border-emerald-200 bg-white p-3.5 text-xs"
            >
              <div className="font-bold text-stone-900">{t('orders.editOrderTitle')}</div>
              {myOrderLockedItem && (
                <p className="text-[11px] text-amber-800">{t('orders.lockedAfterBuyingHint')}</p>
              )}
              {!myOrderLockedItem && (
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-[1fr_auto]">
                  <input
                    value={editOrderItem}
                    onChange={(e) => setEditOrderItem(e.target.value)}
                    maxLength={200}
                    placeholder={t('postPage.itemInputPlaceholder')}
                    className="rounded-xl border border-stone-300 px-3 py-2 text-xs focus:border-orange-500 focus:outline-none"
                  />
                  <div className="flex items-center justify-between rounded-xl border border-stone-300 bg-stone-50 px-2 py-1 sm:w-28">
                    <button
                      type="button"
                      onClick={() => setEditOrderQty((q) => Math.max(1, q - 1))}
                      className="flex h-6 w-6 cursor-pointer items-center justify-center rounded text-stone-600 hover:bg-white"
                    >
                      <IconMinus size={12} />
                    </button>
                    <span className="font-bold tabular-nums">×{editOrderQty}</span>
                    <button
                      type="button"
                      onClick={() => setEditOrderQty((q) => Math.min(10, q + 1))}
                      className="flex h-6 w-6 cursor-pointer items-center justify-center rounded text-stone-600 hover:bg-white"
                    >
                      <IconPlus size={12} />
                    </button>
                  </div>
                </div>
              )}
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <input
                  value={editOrderNote}
                  onChange={(e) => setEditOrderNote(e.target.value)}
                  maxLength={200}
                  placeholder={t('postPage.notePlaceholder')}
                  className="rounded-xl border border-stone-300 px-3 py-2 text-xs focus:border-orange-500 focus:outline-none"
                />
                <input
                  type="number"
                  min={0}
                  max={10000}
                  value={editOrderPrice}
                  onChange={(e) => setEditOrderPrice(e.target.value)}
                  placeholder={
                    myOrderLockedItem ? t('orders.priceOptionalPlaceholder') : t('actions.pricePrompt')
                  }
                  className="rounded-xl border border-stone-300 px-3 py-2 text-xs focus:border-orange-500 focus:outline-none"
                />
              </div>
              {editOrderErr && <p className="text-xs font-medium text-red-700">{editOrderErr}</p>}
              <div className="flex gap-2">
                <button
                  type="submit"
                  disabled={editOrderBusy}
                  className="inline-flex cursor-pointer items-center gap-1 rounded-xl bg-emerald-600 px-4 py-1.5 font-bold text-white hover:bg-emerald-700 disabled:opacity-50"
                >
                  <IconCheck size={13} />
                  {t('orders.saveEditBtn')}
                </button>
                <button
                  type="button"
                  onClick={() => setEditingMyOrder(false)}
                  className="cursor-pointer rounded-xl border border-stone-200 px-3 py-1.5 font-semibold text-stone-600 hover:bg-stone-50"
                >
                  {t('actions.cancel')}
                </button>
              </div>
            </form>
          )}

          {showJoinedChat && myResponse && session?.user?.id && (
            <div className="mt-3.5">
              <OrderChatPanel
                orderId={myResponse.id}
                counterpartyName={post.author_name}
                currentUserId={session.user.id}
                compact
                onRead={() => void detailQuery.refresh()}
              />
            </div>
          )}
        </section>
        </>
      )}

      {/* Request help CTA */}
      {!isOffer && !isAuthor && isOpen && (
        <section className="rounded-3xl border border-sky-200/80 bg-white p-5 shadow-sm">
          {viewerHelped ? (
            <div className="flex flex-col gap-2.5 text-sm font-semibold text-sky-800 sm:flex-row sm:items-center sm:justify-between">
              <span className="inline-flex min-w-0 items-center gap-2">
                <IconCheck size={18} className="shrink-0 text-sky-600" />
                <span>{t('postPage.helpedWaiting')}</span>
              </span>
              <button
                type="button"
                onClick={() => mentionHelperInComments(post.author_name)}
                className="inline-flex shrink-0 cursor-pointer items-center gap-1 self-start whitespace-nowrap rounded-xl border border-sky-200 bg-sky-50 px-3 py-1.5 text-xs font-bold text-sky-700 hover:bg-sky-100 sm:self-auto"
              >
                <IconMessage size={13} />
                {t('postPage.askInComments')}
              </button>
            </div>
          ) : (
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <div className="min-w-0">
                <h2 className="text-base font-bold text-stone-900">{t('postPage.helpCardTitle')}</h2>
                <p className="mt-0.5 text-xs leading-relaxed text-stone-500">{t('postPage.helpCardDesc')}</p>
              </div>
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleSimpleAction('help', t('postPage.helpedToast'))}
                className="inline-flex shrink-0 cursor-pointer items-center justify-center gap-2 whitespace-nowrap rounded-2xl bg-sky-600 px-5 py-3 text-sm font-bold text-white shadow-sm transition hover:bg-sky-700 disabled:opacity-50"
              >
                <IconHand size={16} />
                {signedIn ? t('actions.help') : t('postPage.loginToHelp')}
              </button>
            </div>
          )}
        </section>
      )}

      {/* Prominent top banner for request OP when helpers are waiting to be picked! */}
      {isAuthor && !isOffer && isOpen && activityResponses.length > 0 && (
        <section className="animate-fw-fade-up rounded-3xl border-2 border-sky-300 bg-gradient-to-br from-sky-50 via-white to-emerald-50/40 p-5 shadow-sm dark:border-sky-500/45 dark:from-sky-950/40 dark:via-stone-900 dark:to-emerald-950/20">
          <div className="flex items-start gap-3">
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-sky-600 text-white shadow-xs">
              <IconHand size={19} />
            </span>
            <div className="min-w-0 flex-1">
              <h2 className="text-base font-extrabold text-sky-950 dark:text-sky-100">
                {t('postPage.helpersWaitingBannerTitle', { count: activityResponses.length })}
              </h2>
              <p className="mt-0.5 text-xs leading-relaxed text-sky-800/80 dark:text-sky-300/85">
                {t('postPage.helpersWaitingBannerDesc')}
              </p>
              <ul className="mt-3 space-y-2">
                {activityResponses.map((h) => (
                  <li
                    key={h.id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-sky-200/80 bg-white/95 px-3.5 py-2.5 shadow-2xs dark:border-sky-500/30 dark:bg-stone-900/90"
                  >
                    <div className="flex min-w-0 items-center gap-2.5">
                      <UserAvatar name={h.user_name} avatarUrl={h.user_avatar_url} size="sm" />
                      <span className="truncate text-sm font-bold text-stone-900 dark:text-stone-100">
                        {h.user_name}
                      </span>
                    </div>
                    {h.user_id && (
                      <div className="flex shrink-0 items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => mentionHelperInComments(h.user_name)}
                          className="cursor-pointer rounded-xl border border-sky-200 bg-sky-50 px-2.5 py-1.5 text-xs font-semibold text-sky-700 hover:bg-sky-100 dark:border-sky-500/35 dark:bg-sky-500/15 dark:text-sky-300"
                        >
                          {t('postPage.askHelperFirst')}
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleClaim(h.user_id!)}
                          className="cursor-pointer rounded-xl bg-sky-600 px-3.5 py-1.5 text-xs font-bold text-white shadow-xs transition hover:bg-sky-700 active:scale-[0.98] disabled:opacity-50"
                        >
                          {t('postPage.pickHelperBtn', { name: h.user_name })}
                        </button>
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          </div>
        </section>
      )}

      {/* Author controls (open, claimed, or closed so host can always edit menu/items & cutoff!) */}
      {canAuthorEdit && (
        <section className="space-y-3.5 rounded-3xl border border-stone-200/80 bg-white p-5 shadow-sm">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="min-w-0">
              <h2 className="text-sm font-bold text-stone-900">{t('postPage.hostControls')}</h2>
              <p className="mt-0.5 text-xs leading-relaxed text-stone-500">{t('postPage.hostControlsDesc')}</p>
            </div>
            <div className="flex shrink-0 flex-wrap items-center gap-2">
              {confirmHostAction ? (
                <>
                  <span className="text-xs font-semibold text-amber-800">
                    {confirmHostAction === 'close'
                      ? t('postPage.confirmClose')
                      : t('postPage.confirmCancel')}
                  </span>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() =>
                      void handleSimpleAction(
                        confirmHostAction,
                        confirmHostAction === 'close'
                          ? t('postPage.closedToast')
                          : t('postPage.cancelledToast'),
                      )
                    }
                    className="cursor-pointer rounded-xl bg-stone-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-stone-800"
                  >
                    {t('postPage.confirmYes')}
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmHostAction(null)}
                    className="cursor-pointer rounded-xl border border-stone-200 px-3 py-1.5 text-xs font-medium text-stone-600 hover:bg-stone-50"
                  >
                    {t('orders.reviewCancel')}
                  </button>
                </>
              ) : (
                <>
                  {!editingPost && (
                    <button
                      type="button"
                      onClick={() => setEditingPost(true)}
                      className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-orange-200 bg-orange-50/70 px-3 py-2 text-xs font-bold text-orange-800 hover:bg-orange-100"
                    >
                      <IconPencil size={13} />
                      {t('postEdit.editBtn')}
                    </button>
                  )}
                  <Link
                    to="/orders"
                    className="inline-flex items-center gap-1.5 rounded-xl bg-stone-100 px-3 py-2 text-xs font-semibold text-stone-800 hover:bg-stone-200/80"
                  >
                    <IconReceipt size={14} />
                    {t('postPage.manageOrders')}
                  </Link>
                  {isOpen && (
                    <button
                      type="button"
                      onClick={() => setConfirmHostAction('cancel')}
                      className="cursor-pointer rounded-xl border border-red-200 bg-white px-3 py-2 text-xs font-semibold text-red-700 hover:bg-red-50"
                    >
                      {t('actions.cancel')}
                    </button>
                  )}
                </>
              )}
            </div>
          </div>

          {post.status !== 'cancelled' && post.status !== 'claimed' && (
            <CutoffControlBar
              postId={post.id}
              status={effectiveStatus}
              cutoffAt={post.cutoff_at}
              onUpdated={async () => {
                setNow(Date.now())
                await detailQuery.refresh()
                if (sheetKey) await sheetQuery.refresh()
              }}
            />
          )}
        </section>
      )}

      {actionError && (
        <div
          role="alert"
          className="rounded-2xl border border-red-200 bg-red-50 px-4 py-3 text-sm font-medium text-red-800"
        >
          {actionError}
        </div>
      )}

      {/* Aggregated Order Sheet (4-tier visibility: author / participant / signed_in / anonymous) */}
      {isOffer && sheet && (
        <section className="rounded-3xl border border-stone-200/80 bg-white p-5 shadow-sm">
          <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex flex-wrap items-center gap-2">
              <IconList size={17} className="shrink-0 text-orange-600" />
              <h2 className="text-sm font-bold text-stone-900">
                {sheet.visibility === 'signed_in'
                  ? uiLang === 'en'
                    ? 'What others ordered'
                    : '大家點了什麼'
                  : t('orderSheetTitle')}
              </h2>
              {sheet.visibility === 'participant' && (
                <span className="whitespace-nowrap rounded-full bg-emerald-50 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-700 ring-1 ring-emerald-200/70">
                  {uiLang === 'en' ? 'Group members' : '同團清單'}
                </span>
              )}
              {sheet.visibility === 'signed_in' && (
                <span className="whitespace-nowrap rounded-full bg-amber-50 px-2.5 py-0.5 text-[11px] font-semibold text-amber-800 ring-1 ring-amber-200/70">
                  {uiLang === 'en' ? 'Popular items' : '熱門品項預覽'}
                </span>
              )}
              {sheet.visibility === 'anonymous' && (
                <span className="whitespace-nowrap rounded-full bg-stone-100 px-2.5 py-0.5 text-[11px] font-medium text-stone-500">
                  {uiLang === 'en' ? 'Sign in required' : '需登入查看'}
                </span>
              )}
            </div>
            <div className="flex shrink-0 flex-wrap items-center gap-2">
              {isAuthor && canAuthorEdit && (
                <button
                  type="button"
                  onClick={() => setHostAddOpen((v) => !v)}
                  className="inline-flex shrink-0 cursor-pointer items-center gap-1 whitespace-nowrap rounded-xl bg-orange-600 px-3 py-1.5 text-xs font-bold text-white shadow-2xs transition hover:bg-orange-700"
                >
                  <IconPlus size={13} />
                  {t('postPage.hostAddOwnMealBtn')}
                </button>
              )}
              {sheet.visibility !== 'anonymous' && sheet.lines.length > 0 && (
                <>
                  {(sheet.visibility === 'author' || sheet.visibility === 'participant') && (
                    <button
                      type="button"
                      onClick={async () => {
                        if (await copyToClipboard(sheetToCalloutText(sheet, uiLang === 'en'))) {
                          setCopiedCallout(true)
                          toast(
                            uiLang === 'en'
                              ? 'Phone callout script copied!'
                              : '已複製電話／現場唸單腳本！',
                          )
                          setTimeout(() => setCopiedCallout(false), 2000)
                        }
                      }}
                      className="inline-flex shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-xl border border-sky-200 bg-sky-50/70 px-3 py-1.5 text-xs font-semibold text-sky-800 transition hover:bg-sky-100"
                    >
                      {copiedCallout ? <IconCheck size={13} /> : <IconSparkles size={13} />}
                      {copiedCallout
                        ? t('actions.copied')
                        : uiLang === 'en'
                          ? 'Callout script'
                          : '唸單腳本'}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={async () => {
                      if (await copyToClipboard(sheetToText(sheet, t))) {
                        setCopiedSheet(true)
                        toast(t('actions.copied'))
                        setTimeout(() => setCopiedSheet(false), 2000)
                      }
                    }}
                    className="inline-flex shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-xl border border-orange-200 bg-orange-50/70 px-3 py-1.5 text-xs font-semibold text-orange-800 transition hover:bg-orange-100"
                  >
                    {copiedSheet ? <IconCheck size={13} /> : <IconCopy size={13} />}
                    {copiedSheet ? t('actions.copied') : t('actions.copyList')}
                  </button>
                </>
              )}
            </div>
          </div>

          {/* Host inline manual add-meal form (NOT restricted to menu items!) */}
          {isAuthor && canAuthorEdit && hostAddOpen && (
            <form
              onSubmit={(e) => void addHostManualMeal(e)}
              className="animate-fw-fade-up mt-3 space-y-2 rounded-2xl border border-orange-200/90 bg-orange-50/50 p-3.5 text-xs"
            >
              <div className="font-bold text-orange-950">{t('postPage.hostAddOwnMealTitle')}</div>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-[1fr_auto]">
                <input
                  value={hostItemName}
                  onChange={(e) => setHostItemName(e.target.value)}
                  required
                  maxLength={200}
                  placeholder={t('postPage.itemInputPlaceholder')}
                  className="rounded-xl border border-stone-300 bg-white px-3 py-2 text-xs focus:border-orange-500 focus:outline-none"
                />
                <div className="flex items-center justify-between rounded-xl border border-stone-300 bg-white px-2 py-1 sm:w-28">
                  <button
                    type="button"
                    onClick={() => setHostItemQty((q) => Math.max(1, q - 1))}
                    className="flex h-6 w-6 cursor-pointer items-center justify-center rounded text-stone-600 hover:bg-stone-100"
                  >
                    <IconMinus size={12} />
                  </button>
                  <span className="font-bold tabular-nums">×{hostItemQty}</span>
                  <button
                    type="button"
                    onClick={() => setHostItemQty((q) => Math.min(20, q + 1))}
                    className="flex h-6 w-6 cursor-pointer items-center justify-center rounded text-stone-600 hover:bg-stone-100"
                  >
                    <IconPlus size={12} />
                  </button>
                </div>
              </div>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <input
                  ref={hostNoteInputRef}
                  value={hostItemNote}
                  onChange={(e) => setHostItemNote(e.target.value)}
                  maxLength={120}
                  placeholder={t('postPage.notePlaceholder')}
                  className="rounded-xl border border-stone-300 bg-white px-3 py-2 text-xs focus:border-orange-500 focus:outline-none"
                />
                <input
                  type="number"
                  min={0}
                  max={10000}
                  value={hostItemPrice}
                  onChange={(e) => setHostItemPrice(e.target.value)}
                  placeholder={t('actions.pricePrompt')}
                  className="rounded-xl border border-stone-300 bg-white px-3 py-2 text-xs focus:border-orange-500 focus:outline-none"
                />
              </div>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <input
                  value={hostItemForName}
                  onChange={(e) => setHostItemForName(e.target.value)}
                  maxLength={40}
                  placeholder={
                    uiLang === 'en'
                      ? 'Ordered by (blank = me, or walk-up classmate name)'
                      : '點餐人（留空＝自己，可填面對面同學名字）'
                  }
                  className="rounded-xl border border-stone-300 bg-white px-3 py-2 text-xs focus:border-orange-500 focus:outline-none"
                />
                <label className="flex cursor-pointer items-center gap-2 rounded-xl border border-emerald-200/80 bg-white px-3 py-2 text-xs font-bold text-emerald-800">
                  <input
                    type="checkbox"
                    checked={hostItemPaid}
                    onChange={(e) => setHostItemPaid(e.target.checked)}
                    className="h-4 w-4 accent-emerald-600"
                  />
                  <span className="inline-flex items-center gap-1">
                    <IconDollar size={13} />
                    {uiLang === 'en' ? 'Already prepaid' : '已先付清'}
                  </span>
                </label>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="submit"
                  disabled={busy || !hostItemName.trim()}
                  className="inline-flex cursor-pointer items-center gap-1 rounded-xl bg-orange-600 px-4 py-1.5 font-bold text-white hover:bg-orange-700 disabled:opacity-50"
                >
                  <IconCheck size={13} />
                  {t('postPage.hostAddOwnMealSubmit')}
                </button>
                <button
                  type="button"
                  onClick={() => setHostAddOpen(false)}
                  className="cursor-pointer rounded-xl border border-stone-200 bg-white px-3 py-1.5 font-semibold text-stone-600 hover:bg-stone-50"
                >
                  {t('actions.cancel')}
                </button>
              </div>
              {detail.structured && detail.structured.length > 0 && (
                <div className="border-t border-orange-200/70 pt-2">
                  <p className="mb-1 text-[11px] font-semibold text-stone-500">
                    {t('postPage.hostOwnItemsList')}
                  </p>
                  <div className="flex flex-wrap gap-1.5">
                    {detail.structured.map((it, i) => (
                      <span
                        key={`${it.name}-${i}`}
                        className="inline-flex items-center gap-1 rounded-full border border-stone-200 bg-white px-2.5 py-0.5 text-[11px] font-semibold text-stone-700"
                      >
                        {it.forName && (
                          <span className="rounded bg-stone-100 px-1 text-[10px] text-stone-500">
                            {it.forName}
                          </span>
                        )}
                        {it.name} ×{it.qty ?? 1}
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void toggleHostStructuredPaid(i)}
                          className={`cursor-pointer rounded-full px-1.5 py-0.2 text-[10px] font-bold transition ${
                            it.paid
                              ? 'bg-emerald-100 text-emerald-800'
                              : 'bg-stone-100 text-stone-500 hover:bg-emerald-50 hover:text-emerald-700'
                          }`}
                          title={uiLang === 'en' ? 'Toggle prepaid' : '切換已先付清'}
                        >
                          {it.paid
                            ? uiLang === 'en'
                              ? 'Paid'
                              : '已付'
                            : uiLang === 'en'
                              ? 'Unpaid'
                              : '未付'}
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void removeHostStructuredItem(i)}
                          className="cursor-pointer text-stone-400 hover:text-red-600"
                          aria-label="Remove"
                        >
                          <IconX size={11} />
                        </button>
                      </span>
                    ))}
                  </div>
                </div>
              )}
            </form>
          )}

          {sheet.visibility === 'anonymous' ? (
            <div className="mt-3.5 flex flex-col items-center gap-3 rounded-2xl border border-dashed border-stone-200 bg-stone-50/70 px-5 py-6 text-center">
              <span className="flex h-11 w-11 items-center justify-center rounded-2xl bg-orange-50 text-orange-600 ring-1 ring-orange-200/70">
                <IconShield size={20} />
              </span>
              <div className="space-y-1">
                <p className="text-sm font-bold text-stone-900">
                  {uiLang === 'en' ? 'Sign in to see what people ordered' : '登入查看大家點了什麼'}
                </p>
                <p className="mx-auto max-w-xs text-xs leading-relaxed text-stone-500">
                  {uiLang === 'en'
                    ? 'Sign in to preview popular items in this run. Join the run to see who ordered what.'
                    : '登入即可查看本團熱門品項統計；跟團後可看到同團成員的完整點餐清單。'}
                </p>
              </div>
              <Link
                to={`/login?next=${encodeURIComponent(`/p/${post.id}`)}`}
                className="inline-flex items-center gap-1.5 rounded-xl bg-gradient-to-r from-orange-600 to-orange-500 px-5 py-2.5 text-xs font-bold text-white shadow-xs shadow-orange-600/20 transition hover:from-orange-700 hover:to-orange-600 active:scale-[0.98]"
              >
                {uiLang === 'en' ? 'Sign in to view' : '立即登入查看'}
              </Link>
            </div>
          ) : sheet.lines.length === 0 && !sheet.others ? (
            <p className="mt-3 text-xs text-stone-400">{t('postPage.noOrdersYet')}</p>
          ) : (
            (() => {
              const SHEET_PREVIEW_LIMIT = 4
              const needsSheetCollapse = sheet.lines.length > SHEET_PREVIEW_LIMIT
              const isSheetCollapsed = needsSheetCollapse && !sheetExpanded
              const visibleSheetLines = isSheetCollapsed
                ? sheet.lines.slice(0, SHEET_PREVIEW_LIMIT + 1)
                : sheet.lines
              const hiddenSheetCount = Math.max(0, sheet.lines.length - SHEET_PREVIEW_LIMIT)
              return (
                <div className="mt-3 space-y-2.5">
                  {needsSheetCollapse && sheetExpanded && (
                    <div className="sticky top-[calc(var(--fw-safe-top)+3.75rem)] z-20 flex items-center justify-between gap-2 rounded-2xl border border-stone-200/80 bg-white/90 px-3 py-1.5 shadow-sm backdrop-blur-md dark:border-stone-700/80 dark:bg-stone-900/90">
                      <span className="text-[11px] font-bold text-stone-600 dark:text-stone-300">
                        {uiLang === 'en'
                          ? `Order list · ${sheet.lines.length} items`
                          : `採購清單 · 共 ${sheet.lines.length} 項`}
                      </span>
                      <button
                        type="button"
                        onClick={() => setSheetExpanded(false)}
                        className="inline-flex cursor-pointer items-center gap-1 rounded-xl bg-stone-100 px-2.5 py-1 text-[11px] font-bold text-stone-700 transition hover:bg-orange-50 hover:text-orange-700 dark:bg-stone-800 dark:text-stone-200 dark:hover:bg-orange-500/20 dark:hover:text-orange-300"
                      >
                        <span>{uiLang === 'en' ? 'Collapse' : '收合清單'}</span>
                        <IconChevronDown size={13} className="rotate-180" />
                      </button>
                    </div>
                  )}
                  <div className="relative">
                    <div
                      className={`space-y-2.5 ${
                        isSheetCollapsed ? 'max-h-[300px] overflow-hidden' : ''
                      }`}
                    >
                      {visibleSheetLines.map((l, idx) => {
                        const canQuickOrderPopular =
                          sheet.visibility === 'signed_in' &&
                          isOffer &&
                          isOpen &&
                          !isAuthor &&
                          !joined &&
                          Boolean(l.item)
                        const popularCartMatch =
                          canQuickOrderPopular && l.item
                            ? cartItems.find((ci) => ci.name.trim() === l.item!.trim())
                            : undefined
                        const matchedMenu =
                          l.item
                            ? menuList.find(
                                (m) => m.name.trim().toLowerCase() === l.item!.trim().toLowerCase(),
                              )
                            : undefined
                        return (
                        <div
                          key={`${l.item ?? 'none'}-${idx}`}
                          className={`rounded-2xl border p-3 transition ${
                            popularCartMatch
                              ? 'border-orange-300 bg-orange-50/50'
                              : 'border-stone-100 bg-stone-50/70'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2 text-sm font-bold text-stone-900">
                            <span className="min-w-0 break-words">
                              {l.item ? (
                                <InlineTranslate
                                  text={l.item}
                                  targetLang={uiLang}
                                  active={fieldsTranslated}
                                  showOriginalSubtle
                                  linkify={false}
                                />
                              ) : (
                                t('unspecifiedItem')
                              )}{' '}
                              <span className="whitespace-nowrap text-orange-600 tabular-nums">×{l.qty}</span>
                            </span>
                            <div className="flex shrink-0 items-center gap-2">
                              {l.subtotal != null && (
                                <span className="whitespace-nowrap text-xs font-semibold text-stone-600 tabular-nums">
                                  NT${l.subtotal}
                                </span>
                              )}
                              {canQuickOrderPopular && l.item && (
                                popularCartMatch ? (
                                  <button
                                    type="button"
                                    onClick={() => pickMenuItem(l.item!, matchedMenu?.price ?? null, matchedMenu?.note ?? null)}
                                    className="inline-flex cursor-pointer items-center gap-1 whitespace-nowrap rounded-lg bg-orange-600 px-2.5 py-1 text-[11px] font-bold text-white shadow-2xs hover:bg-orange-700"
                                  >
                                    <IconCheck size={11} />
                                    {uiLang === 'en'
                                      ? `Added ×${popularCartMatch.qty}`
                                      : `已選 ×${popularCartMatch.qty}`}
                                  </button>
                                ) : (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      pickMenuItem(l.item!, matchedMenu?.price ?? null, matchedMenu?.note ?? null)
                                      toast(
                                        uiLang === 'en'
                                          ? `Added "${l.item}"`
                                          : `已將「${l.item}」加入待選清單`,
                                      )
                                    }}
                                    className="inline-flex cursor-pointer items-center gap-1 whitespace-nowrap rounded-lg border border-orange-200 bg-white px-2.5 py-1 text-[11px] font-bold text-orange-700 transition hover:bg-orange-50"
                                  >
                                    <IconPlus size={11} />
                                    {uiLang === 'en' ? '+1 this' : '也點這道'}
                                  </button>
                                )
                              )}
                            </div>
                          </div>
                          {l.buyers.length > 0 && (
                            <ul className="mt-1.5 space-y-1 text-xs text-stone-600">
                              {l.buyers.map((b, j) => (
                                <li key={`${b.user_name}-${j}`} className="flex flex-wrap items-center gap-1.5">
                                  <span className="font-medium text-stone-800">{b.user_name}</span>
                                  {b.is_me && (
                                    <span className="rounded bg-orange-100 px-1.5 py-0.2 text-[10px] font-bold text-orange-800">
                                      {uiLang === 'en' ? 'Me' : '我'}
                                    </span>
                                  )}
                                  <span className="whitespace-nowrap text-stone-400 tabular-nums">×{b.qty}</span>
                                  {b.offline && (
                                    <span className="rounded bg-amber-50 px-1.5 py-0.5 text-[10px] font-bold text-amber-800 ring-1 ring-amber-200/70">
                                      {uiLang === 'en' ? 'In-person' : '面對面'}
                                    </span>
                                  )}
                                  {b.paid && (
                                    <span className="inline-flex items-center gap-0.5 rounded bg-emerald-50 px-1.5 py-0.5 text-[10px] font-extrabold text-emerald-700 ring-1 ring-emerald-200/70">
                                      <IconDollar size={10} />
                                      {uiLang === 'en' ? 'Prepaid' : '已付清'}
                                    </span>
                                  )}
                                  {b.note && (
                                    <span className="max-w-full break-words rounded bg-white px-1.5 py-0.5 text-[11px] text-stone-600 ring-1 ring-stone-200/70">
                                      <InlineTranslate
                                        text={b.note}
                                        targetLang={uiLang}
                                        active={fieldsTranslated}
                                      />
                                    </span>
                                  )}
                                  {b.price_est != null && (
                                    <span className="ml-auto shrink-0 whitespace-nowrap text-stone-500 tabular-nums">
                                      NT${b.price_est}
                                    </span>
                                  )}
                                </li>
                              ))}
                            </ul>
                          )}
                        </div>
                        )
                      })}
                    </div>

                    {/* Progressive blur + gradient fade when collapsed */}
                    {isSheetCollapsed && (
                      <>
                        <div
                          aria-hidden="true"
                          className="pointer-events-none absolute inset-x-0 bottom-0 h-24 backdrop-blur-[2.5px] [mask-image:linear-gradient(to_bottom,transparent_0%,black_75%)] [-webkit-mask-image:linear-gradient(to_bottom,transparent_0%,black_75%)]"
                        />
                        <div
                          aria-hidden="true"
                          className="pointer-events-none absolute inset-x-0 bottom-0 h-24 bg-gradient-to-t from-white via-white/85 to-transparent dark:from-[#1c1917] dark:via-[#1c1917]/85 dark:to-transparent"
                        />
                      </>
                    )}
                  </div>

                  {needsSheetCollapse && (
                    <button
                      type="button"
                      onClick={() => setSheetExpanded((v) => !v)}
                      className="flex w-full cursor-pointer items-center justify-center gap-1.5 rounded-2xl border border-stone-200/90 bg-stone-50/90 px-4 py-2 text-xs font-bold text-stone-700 transition hover:border-orange-300 hover:bg-orange-50/60 hover:text-orange-700"
                    >
                      <span>
                        {sheetExpanded
                          ? uiLang === 'en'
                            ? 'Collapse order sheet'
                            : '收合清單'
                          : uiLang === 'en'
                            ? `Show all items (+${hiddenSheetCount} more)`
                            : `展開完整清單（還有 ${hiddenSheetCount} 項）`}
                      </span>
                      <IconChevronDown
                        size={14}
                        className={`transition-transform duration-200 ${sheetExpanded ? 'rotate-180' : ''}`}
                      />
                    </button>
                  )}

                  {sheet.visibility === 'signed_in' && (
                    <p className="flex items-center gap-1.5 rounded-xl bg-stone-50 px-3 py-2 text-[11px] text-stone-500">
                      <IconShield size={12} className="shrink-0 text-stone-400" />
                      <span>
                        {uiLang === 'en'
                          ? 'Join this run to see who ordered each item. Notes, prices & payment status remain private to you and the host.'
                          : '跟團後可查看同團成員的點餐名單；個人備註、金額與付款狀態僅開團者與本人可見。'}
                      </span>
                    </p>
                  )}
                  {sheet.visibility === 'participant' && (
                    <p className="flex items-center gap-1.5 rounded-xl bg-stone-50 px-3 py-2 text-[11px] text-stone-500">
                      <IconShield size={12} className="shrink-0 text-emerald-600" />
                      <span>
                        {uiLang === 'en'
                          ? 'Only you and the host can see your note, price, and payment status.'
                          : '個人備註、金額與已付清狀態僅開團者與本人可見。'}
                      </span>
                    </p>
                  )}
                  {sheet.total != null && (
                    <div className="flex items-center justify-between border-t border-stone-100 pt-3 text-sm font-bold text-stone-900">
                      <span>
                        {t('totalLabel')}
                        {sheet.partial && (
                          <span className="ml-1 text-xs font-normal text-stone-400">
                            {t('totalPartial')}
                          </span>
                        )}
                      </span>
                      <span className="text-base text-orange-700 tabular-nums">
                        {sheet.partial ? '≈ ' : ''}NT${sheet.total}
                      </span>
                    </div>
                  )}
                </div>
              )
            })()
          )}
        </section>
      )}

      {/* Participants / Helpers List */}
      <section
        ref={activitySectionRef}
        className={`rounded-3xl border bg-white p-5 shadow-sm transition ${
          focusSection === 'activity'
            ? 'animate-fw-focus-ring border-orange-400 ring-2 ring-orange-300/70'
            : 'border-stone-200/80'
        }`}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-bold text-stone-900">
            {isOffer
              ? t('postPage.participantsHeading', { count: activityResponses.length })
              : t('postPage.helpersHeading', { count: activityResponses.length })}
          </h2>
          {signedIn && !isAuthor && post.author_id && (
            <Link
              to={`/requests?to=${post.author_id}&toName=${encodeURIComponent(post.author_name)}&post=${post.id}`}
              className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap text-xs font-semibold text-orange-700 hover:text-orange-800"
            >
              <IconSend size={13} />
              {t('actions.sendRequest')}
            </Link>
          )}
        </div>

        {activityResponses.length === 0 ? (
          <p className="mt-3 text-xs text-stone-400">
            {isOffer ? t('postPage.noParticipantsYet') : t('postPage.noHelpersYet')}
          </p>
        ) : (
          <ul className="mt-3 divide-y divide-stone-100">
            {activityResponses.map((r) => {
              const isSelectedHelper =
                !isOffer &&
                detail.claim != null &&
                ((r.user_id != null && detail.claim.responder_id === r.user_id) ||
                  (r.user_id == null && detail.claim.responder_name === r.user_name))
              const chatOpen = openChatOrderId === r.id
              const hostEditingThis = hostEditOrderId === r.id
              const canHostEditRow =
                isAuthor &&
                r.kind === 'join' &&
                r.order_status !== 'settled' &&
                r.order_status !== 'cancelled' &&
                r.order_status !== 'expired'
              const unread = r.unread_messages ?? 0
              return (
                <li
                  key={r.id}
                  ref={(el) => {
                    activityRowRefs.current[r.id] = el
                  }}
                  className="space-y-2.5 py-3"
                >
                  <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between sm:gap-3">
                    <div className="flex min-w-0 flex-1 items-start gap-2.5">
                      <UserAvatar
                        name={r.user_name}
                        avatarUrl={r.user_avatar_url}
                        size="sm"
                        className="mt-0.5"
                      />
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-1.5 text-sm">
                          <span className="font-semibold text-stone-900">{r.user_name}</span>
                          {isSelectedHelper && (
                            <span className="inline-flex items-center gap-1 whitespace-nowrap rounded-full bg-emerald-50 px-2 py-0.5 text-[11px] font-bold text-emerald-700 ring-1 ring-emerald-200/80 dark:bg-emerald-500/15 dark:text-emerald-300 dark:ring-emerald-500/30">
                              <IconCheck size={11} />
                              {t('postPage.claimedHelperBadge')}
                            </span>
                          )}
                          {r.kind === 'join' &&
                            !(r.item_text && !r.item_text.includes('+') && /[×xX*]\s*\d{1,2}\s*$/.test(r.item_text.trim())) && (
                            <span className="whitespace-nowrap rounded-full bg-orange-50 px-2 py-0.5 text-xs font-bold text-orange-700 tabular-nums">
                              {r.item_text?.includes('+')
                                ? uiLang === 'en'
                                  ? `${r.qty} items`
                                  : `共 ${r.qty} 份`
                                : `×${r.qty}`}
                            </span>
                          )}
                          {r.item_text && (
                            <span className="break-words text-stone-700">
                              <InlineTranslate
                                text={r.item_text}
                                targetLang={uiLang}
                                active={fieldsTranslated}
                                showOriginalSubtle
                                linkify={false}
                              />
                            </span>
                          )}
                          {r.price_est != null && (
                            <span className="whitespace-nowrap text-xs text-stone-500 tabular-nums">
                              NT${r.price_est}
                            </span>
                          )}
                        </div>
                        {r.note && (
                          <p className="mt-0.5 break-words text-xs leading-relaxed text-stone-500">
                            <InlineTranslate
                              text={r.note}
                              targetLang={uiLang}
                              active={fieldsTranslated}
                            />
                          </p>
                        )}
                      </div>
                    </div>

                    {/* Contextual row actions: In-place order chat, host quick edit, or request helper actions */}
                    {(r.can_chat ||
                      canHostEditRow ||
                      (isAuthor && !isOffer && isOpen && r.kind === 'help' && r.user_id)) && (
                    <div className="flex shrink-0 flex-wrap items-center gap-1.5 pl-9 sm:pl-0">
                      {r.can_chat && (
                        <button
                          type="button"
                          onClick={() => setOpenChatOrderId(chatOpen ? null : r.id)}
                          className={`inline-flex shrink-0 cursor-pointer items-center gap-1 whitespace-nowrap rounded-xl px-2.5 py-1.5 text-xs font-bold transition ${
                            unread > 0 && !chatOpen
                              ? 'bg-sky-600 text-white shadow-xs hover:bg-sky-700'
                              : chatOpen
                                ? 'bg-sky-100 text-sky-900'
                                : 'bg-sky-50 text-sky-700 hover:bg-sky-100'
                          }`}
                        >
                          <IconMessage size={12} />
                          {chatOpen ? t('orders.chatClose') : t('orders.chatCta')}
                          {unread > 0 && !chatOpen && (
                            <span className="inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-white px-1 text-[10px] font-extrabold text-sky-700 tabular-nums">
                              {unread > 9 ? '9+' : unread}
                            </span>
                          )}
                        </button>
                      )}

                      {canHostEditRow && (
                        <button
                          type="button"
                          onClick={() =>
                            hostEditingThis ? setHostEditOrderId(null) : openHostOrderEdit(r)
                          }
                          className="inline-flex shrink-0 cursor-pointer items-center gap-1 whitespace-nowrap rounded-xl border border-stone-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-stone-700 transition hover:border-orange-300 hover:bg-orange-50 hover:text-orange-700"
                        >
                          <IconPencil size={11} />
                          {t('postPage.hostQuickEditBtn')}
                        </button>
                      )}

                      {isAuthor && !isOffer && isOpen && r.kind === 'help' && r.user_id && (
                        <>
                          <button
                            type="button"
                            onClick={() => mentionHelperInComments(r.user_name)}
                            className="inline-flex shrink-0 cursor-pointer items-center gap-1 whitespace-nowrap rounded-xl border border-sky-200 bg-sky-50 px-2.5 py-1.5 text-xs font-semibold text-sky-700 hover:bg-sky-100"
                          >
                            <IconMessage size={12} />
                            {t('postPage.askHelperFirst')}
                          </button>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void handleClaim(r.user_id!)}
                            className="shrink-0 cursor-pointer whitespace-nowrap rounded-xl bg-sky-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-sky-700 disabled:opacity-50"
                          >
                            {t('actions.claim')}
                          </button>
                        </>
                      )}
                    </div>
                    )}
                  </div>

                  {/* Host inline quick-edit form for a buyer's order (right beside chat!) */}
                  {hostEditingThis && (
                    <form
                      onSubmit={(e) => void saveHostOrderEdit(e, r.id, r.order_status)}
                      className="animate-fw-fade-up ml-0 space-y-2 rounded-2xl border border-orange-200/90 bg-orange-50/40 p-3 text-xs sm:ml-9"
                    >
                      <div className="font-bold text-stone-900">
                        {t('postPage.hostQuickEditTitle', { name: r.user_name })}
                      </div>
                      <div className="grid grid-cols-1 gap-2 sm:grid-cols-[1fr_auto]">
                        <input
                          value={hostEditItem}
                          onChange={(e) => setHostEditItem(e.target.value)}
                          maxLength={200}
                          placeholder={t('postPage.itemInputPlaceholder')}
                          className="rounded-xl border border-stone-300 bg-white px-2.5 py-1.5 text-xs focus:border-orange-500 focus:outline-none"
                        />
                        <div className="flex items-center justify-between rounded-xl border border-stone-300 bg-white px-1.5 py-0.5 sm:w-28">
                          <button
                            type="button"
                            onClick={() => setHostEditQty((q) => Math.max(1, q - 1))}
                            className="flex h-6 w-6 cursor-pointer items-center justify-center rounded text-stone-600 hover:bg-stone-100"
                          >
                            <IconMinus size={11} />
                          </button>
                          <span className="font-bold tabular-nums">×{hostEditQty}</span>
                          <button
                            type="button"
                            onClick={() => setHostEditQty((q) => Math.min(10, q + 1))}
                            className="flex h-6 w-6 cursor-pointer items-center justify-center rounded text-stone-600 hover:bg-stone-100"
                          >
                            <IconPlus size={11} />
                          </button>
                        </div>
                      </div>
                      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                        <input
                          value={hostEditNote}
                          onChange={(e) => setHostEditNote(e.target.value)}
                          maxLength={200}
                          placeholder={t('postPage.notePlaceholder')}
                          className="rounded-xl border border-stone-300 bg-white px-2.5 py-1.5 text-xs focus:border-orange-500 focus:outline-none"
                        />
                        <input
                          type="number"
                          min={0}
                          max={10000}
                          value={hostEditPrice}
                          onChange={(e) => setHostEditPrice(e.target.value)}
                          placeholder={t('actions.pricePrompt')}
                          className="rounded-xl border border-stone-300 bg-white px-2.5 py-1.5 text-xs focus:border-orange-500 focus:outline-none"
                        />
                      </div>
                      {hostEditErr && (
                        <p className="text-xs font-medium text-red-700">{hostEditErr}</p>
                      )}
                      <div className="flex gap-2">
                        <button
                          type="submit"
                          disabled={hostEditBusy}
                          className="inline-flex cursor-pointer items-center gap-1 rounded-xl bg-orange-600 px-3.5 py-1.5 font-bold text-white hover:bg-orange-700 disabled:opacity-50"
                        >
                          <IconCheck size={12} />
                          {t('orders.saveEditBtn')}
                        </button>
                        <button
                          type="button"
                          onClick={() => setHostEditOrderId(null)}
                          className="cursor-pointer rounded-xl border border-stone-200 bg-white px-3 py-1.5 font-semibold text-stone-600 hover:bg-stone-50"
                        >
                          {t('actions.cancel')}
                        </button>
                      </div>
                    </form>
                  )}

                  {/* In-place 1-on-1 Order Chat directly inside Activity row! */}
                  {chatOpen && r.can_chat && session?.user?.id && (
                    <div className="ml-0 sm:ml-9">
                      <OrderChatPanel
                        orderId={r.id}
                        counterpartyName={isAuthor ? r.user_name : post.author_name}
                        currentUserId={session.user.id}
                        compact
                        onRead={() => void detailQuery.refresh()}
                      />
                    </div>
                  )}
                </li>
              )
            })}
          </ul>
        )}
      </section>

      {/* Group Chatroom (participants & host only, synced with Tokenbar & MCP) */}
      {session?.user?.id && (isAuthor || Boolean(myResponse) || detail.claim?.responder_id === session.user.id) && (
        <GroupChatPanel
          postId={post.id}
          currentUserId={session.user.id}
          refreshTick={groupChatRefreshTick}
        />
      )}

      {/* Public Comments / Campus Discussion */}
      <section
        ref={commentsSectionRef}
        className={`rounded-3xl border bg-white p-5 shadow-sm transition ${
          focusSection === 'comments'
            ? 'animate-fw-focus-ring border-orange-400 ring-2 ring-orange-300/70'
            : 'border-stone-200/80'
        }`}
      >
        <div className="mb-3 flex items-center gap-2">
          <IconMessage size={16} className="text-orange-600" />
          <h2 className="text-sm font-bold text-stone-900">
            {t('comments.heading', { count: commentCount })}
          </h2>
        </div>
        <CommentsThread
          postId={post.id}
          postKind={post.kind}
          signedIn={signedIn}
          lang={uiLang}
          onCountChange={handleCommentCount}
          refreshTick={commentsRefreshTick}
          draftMention={draftMention}
        />
      </section>

      <ImageLightbox
        images={menuImages}
        index={lightboxIdx}
        onClose={() => setLightboxIdx(null)}
        onChangeIndex={setLightboxIdx}
      />

      <ShareSheet
        post={post}
        lang={uiLang}
        items={detail.structured}
        open={shareOpen}
        onClose={() => setShareOpen(false)}
      />

      <ReportModal
        open={reportOpen}
        onClose={() => setReportOpen(false)}
        kind="post"
        targetId={post.id}
        targetPreview={`${post.author_name}：${post.body}`}
      />

      <ReputationModal
        open={repOpen}
        onClose={() => setRepOpen(false)}
        postId={post.id}
        fallbackName={post.author_name}
        lang={uiLang}
      />
    </div>
  )
}
