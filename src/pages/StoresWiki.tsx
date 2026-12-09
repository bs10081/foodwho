import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { Link, useNavigate, useParams } from 'react-router'
import { useTranslation } from 'react-i18next'

import { api, ApiError } from '../lib/api.ts'
import { useSession } from '../lib/auth-client.ts'
import { formatRelative } from '../lib/time.ts'
import { isTelegramMiniApp, tgHapticNotify, tgHapticSelection, tgOpenExternalLink } from '../lib/telegram.ts'
import { useToast } from '../lib/toast-context.ts'
import {
  IconArrowLeft,
  IconCheckCircle,
  IconChevronRight,
  IconExternalLink,
  IconGlobe,
  IconImage,
  IconMapPin,
  IconPencil,
  IconPlus,
  IconSearch,
  IconSparkles,
  IconStore,
  IconTrash,
  IconX,
} from '../components/Icons.tsx'

type WikiDirectoryItem = {
  id: string
  canonical_name: string
  aliases: string[]
  has_custom_maps: boolean
  resolved_maps_url: string
  menu_url: string | null
  menu_count: number
  photo_count: number
  post_count: number
  open_proposals: number
}

type WikiMenuItem = {
  name: string
  price?: number | null
  note?: string | null
}

type WikiProposal = {
  id: string
  kind: 'identity' | 'menu'
  payload: Record<string, unknown>
  note: string | null
  status: 'open' | 'applied' | 'superseded' | 'rejected'
  applied_at: number | null
  created_at: number
  proposer_name: string
  score: number
  upvotes: number
  downvotes: number
  my_vote: -1 | 0 | 1
}

type WikiDetailPayload = {
  store: {
    id: string
    canonical_name: string
    aliases: string[]
    maps_url: string | null
    resolved_maps_url: string
    menu_url: string | null
    menu_items: WikiMenuItem[]
    menu_images: { r2_key: string; url: string }[]
    contributors: string[]
  }
  consensus_threshold: number
  my_vote_weight: number
  proposals: WikiProposal[]
}

export function StoresWikiDirectoryPage() {
  const { i18n } = useTranslation()
  const { data: session } = useSession()
  const isEn = i18n.language === 'en'

  const [query, setQuery] = useState('')
  const [stores, setStores] = useState<WikiDirectoryItem[]>([])
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    let active = true
    const timer = setTimeout(() => {
      void api<{ stores: WikiDirectoryItem[] }>(
        `/api/stores/wiki?q=${encodeURIComponent(query.trim())}`,
      )
        .then((r) => {
          if (active) setStores(r.stores ?? [])
        })
        .catch(() => {})
        .finally(() => {
          if (active) setLoading(false)
        })
    }, query ? 180 : 0)
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [query])

  return (
    <div className="mx-auto max-w-2xl space-y-4 animate-fw-fade-up">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2.5">
          <span className="flex h-10 w-10 items-center justify-center rounded-2xl bg-orange-100/90 text-orange-700 dark:bg-orange-500/20 dark:text-orange-300">
            <IconStore size={19} />
          </span>
          <div>
            <h1 className="text-xl font-extrabold tracking-tight text-stone-900 dark:text-stone-50">
              {isEn ? 'Campus Store Wiki' : '校園共享店家 Wiki'}
            </h1>
            <p className="text-xs text-stone-500">
              {isEn
                ? 'Community-maintained store names, Google Maps links & menus — vote to keep info fresh!'
                : '全校一起共編與投票維護最準的店名、Google Maps 連結與最新菜單'}
            </p>
          </div>
        </div>
        {session?.user && (
          <Link
            to="/me"
            className="inline-flex items-center gap-1 rounded-full border border-stone-200 bg-white px-3 py-1.5 text-xs font-semibold text-stone-600 hover:bg-stone-50"
          >
            <IconPlus size={12} />
            {isEn ? 'My stores' : '管理我的店家'}
          </Link>
        )}
      </div>

      <div className="relative">
        <IconSearch
          size={15}
          className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-stone-400"
        />
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={isEn ? 'Search campus stores...' : '搜尋校園周邊店家名稱或別名…'}
          className="w-full rounded-2xl border border-stone-200/90 bg-white py-2.5 pl-9 pr-4 text-sm shadow-2xs focus:border-orange-500 focus:outline-none"
        />
      </div>

      {loading && stores.length === 0 ? (
        <div className="space-y-2.5">
          {[0, 1, 2].map((i) => (
            <div key={i} className="h-20 rounded-2xl border border-stone-200/70 bg-white p-4 fw-skeleton" />
          ))}
        </div>
      ) : stores.length === 0 ? (
        <div className="rounded-3xl border border-dashed border-stone-300 bg-white/80 px-6 py-10 text-center text-xs text-stone-500">
          {isEn ? 'No matching stores found.' : '找不到符合的店家。'}
        </div>
      ) : (
        <div className="space-y-2.5">
          {stores.map((s) => (
            <div
              key={s.id}
              className="flex items-center gap-3 rounded-2xl border border-stone-200/85 bg-white p-4 shadow-2xs transition hover:border-orange-300/80 dark:border-stone-800 dark:bg-stone-900"
            >
              <Link to={`/stores/${s.id}`} className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-1.5">
                  <h2 className="text-sm font-extrabold text-stone-900 dark:text-stone-100">
                    {s.canonical_name}
                  </h2>
                  {s.aliases.length > 0 && (
                    <span className="rounded-full bg-stone-100 px-2 py-0.5 text-[10px] text-stone-500">
                      {s.aliases.slice(0, 2).join(' / ')}
                    </span>
                  )}
                  {s.open_proposals > 0 && (
                    <span className="rounded-full bg-orange-100 px-2 py-0.5 text-[10px] font-bold text-orange-800">
                      {isEn
                        ? `${s.open_proposals} voting`
                        : `${s.open_proposals} 筆提案投票中`}
                    </span>
                  )}
                </div>
                <div className="mt-1.5 flex flex-wrap items-center gap-2 text-[11px] text-stone-500">
                  {s.menu_count > 0 && (
                    <span className="rounded-full bg-amber-50 px-2 py-0.5 font-semibold text-amber-800">
                      {isEn ? `${s.menu_count} items` : `菜單 ${s.menu_count} 項`}
                    </span>
                  )}
                  {s.photo_count > 0 && (
                    <span className="inline-flex items-center gap-0.5 rounded-full bg-stone-100 px-2 py-0.5 font-semibold text-stone-600">
                      <IconImage size={10} />
                      {s.photo_count}
                    </span>
                  )}
                  {s.has_custom_maps && (
                    <span className="inline-flex items-center gap-0.5 font-semibold text-emerald-700">
                      <IconMapPin size={10} />
                      {isEn ? 'Verified Maps' : '已綁定地圖'}
                    </span>
                  )}
                  {s.post_count > 0 && (
                    <span>{isEn ? `${s.post_count} runs` : `開團 ${s.post_count} 次`}</span>
                  )}
                </div>
              </Link>

              <div className="flex shrink-0 items-center gap-1.5">
                {session?.user && (
                  <Link
                    to={`/publish?store=${encodeURIComponent(s.canonical_name)}`}
                    onClick={() => tgHapticSelection()}
                    className="rounded-full border border-orange-200/90 bg-orange-50/70 px-2.5 py-1 text-[11px] font-bold text-orange-700 hover:bg-orange-100"
                  >
                    {isEn ? 'Order' : '點這家'}
                  </Link>
                )}
                <Link
                  to={`/stores/${s.id}`}
                  className="inline-flex h-8 w-8 items-center justify-center rounded-full text-stone-400 hover:bg-stone-100 hover:text-stone-800"
                  aria-label="Open store wiki"
                >
                  <IconChevronRight size={16} />
                </Link>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

export function StoreWikiDetailPage() {
  const { id } = useParams<{ id: string }>()
  const navigate = useNavigate()
  const { i18n } = useTranslation()
  const { data: session } = useSession()
  const { toast } = useToast()
  const isEn = i18n.language === 'en'

  const [isAdmin, setIsAdmin] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [deleting, setDeleting] = useState(false)

  useEffect(() => {
    if (!session?.user) {
      setIsAdmin(false)
      return
    }
    let active = true
    void api<{ isAdmin?: boolean }>('/api/me')
      .then((r) => {
        if (active) setIsAdmin(Boolean(r.isAdmin))
      })
      .catch(() => {})
    return () => {
      active = false
    }
  }, [session?.user])

  async function handleAdminDelete() {
    if (!id || deleting) return
    setDeleting(true)
    try {
      await api(`/api/stores/admin/${id}`, { method: 'DELETE' })
      tgHapticNotify('success')
      toast(isEn ? 'Store deleted' : '已刪除共享店家', 'success')
      void navigate('/stores')
    } catch {
      toast(isEn ? 'Delete failed' : '刪除失敗，請稍後再試', 'error')
      setDeleting(false)
    }
  }

  const [detail, setDetail] = useState<WikiDetailPayload | null>(null)
  const [loading, setLoading] = useState(true)
  const [notFound, setNotFound] = useState(false)
  const [votingId, setVotingId] = useState<string | null>(null)
  const [now] = useState(() => Date.now())

  // Proposal composer state
  const [composerOpen, setComposerOpen] = useState(false)
  const [propKind, setPropKind] = useState<'identity' | 'menu'>('identity')
  const [propName, setPropName] = useState('')
  const [propMaps, setPropMaps] = useState('')
  const [propMenuUrl, setPropMenuUrl] = useState('')
  const [propItems, setPropItems] = useState<WikiMenuItem[]>([])
  const [newItemName, setNewItemName] = useState('')
  const [newItemPrice, setNewItemPrice] = useState('')
  const [propNote, setPropNote] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [submitErr, setSubmitErr] = useState<string | null>(null)

  const load = useCallback(async () => {
    if (!id) return
    try {
      const r = await api<WikiDetailPayload>(`/api/stores/${encodeURIComponent(id)}/wiki`)
      setDetail(r)
      setNotFound(false)
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) setNotFound(true)
    } finally {
      setLoading(false)
    }
  }, [id])

  useEffect(() => {
    void load()
  }, [load])

  function openComposer(kind: 'identity' | 'menu') {
    if (!detail) return
    tgHapticSelection()
    setPropKind(kind)
    setPropName(detail.store.canonical_name)
    setPropMaps(detail.store.maps_url ?? '')
    setPropMenuUrl(detail.store.menu_url ?? '')
    setPropItems([...detail.store.menu_items])
    setNewItemName('')
    setNewItemPrice('')
    setPropNote('')
    setSubmitErr(null)
    setComposerOpen(true)
  }

  function addPropItem() {
    const clean = newItemName.trim()
    if (!clean) return
    const p = newItemPrice.trim() !== '' ? Math.max(0, Math.floor(Number(newItemPrice))) : null
    setPropItems((prev) => [
      ...prev,
      { name: clean, price: p != null && !Number.isNaN(p) ? p : null, note: null },
    ])
    setNewItemName('')
    setNewItemPrice('')
  }

  async function submitProposal(e: FormEvent) {
    e.preventDefault()
    if (!id) return
    setSubmitting(true)
    setSubmitErr(null)
    try {
      const body =
        propKind === 'identity'
          ? {
              kind: 'identity',
              name: propName.trim(),
              mapsUrl: propMaps.trim() || null,
              menuUrl: propMenuUrl.trim() || null,
              note: propNote.trim() || null,
            }
          : {
              kind: 'menu',
              items: propItems,
              note: propNote.trim() || null,
            }
      const res = await api<{ status: string }>(`/api/stores/${encodeURIComponent(id)}/proposals`, {
        method: 'POST',
        body,
      })
      tgHapticNotify('success')
      setComposerOpen(false)
      toast(
        res.status === 'applied'
          ? isEn
            ? 'Proposal applied immediately!'
            : '提案已直接生效更新！'
          : isEn
            ? 'Proposal submitted for community vote!'
            : '提案已送出，等待同學投票共識！',
      )
      await load()
    } catch (err) {
      if (err instanceof ApiError && err.code === 'invalid_maps_url') {
        setSubmitErr(isEn ? 'Invalid Google Maps URL' : '請輸入有效的 Google Maps 連結')
      } else if (err instanceof ApiError && err.code === 'invalid_menu_url') {
        setSubmitErr(isEn ? 'Invalid menu URL' : '請輸入有效的線上菜單網址')
      } else {
        setSubmitErr(isEn ? 'Failed to submit proposal' : '送出失敗，請檢查欄位後重試')
      }
    } finally {
      setSubmitting(false)
    }
  }

  async function vote(proposalId: string, dir: 1 | -1) {
    if (!session?.user) return
    tgHapticSelection()
    setVotingId(proposalId)
    try {
      const res = await api<{ status: string }>(`/api/stores/proposals/${proposalId}/vote`, {
        method: 'POST',
        body: { vote: dir },
      })
      if (res.status === 'applied') {
        tgHapticNotify('success')
        toast(isEn ? 'Consensus reached — store updated!' : '🎉 達到共識票數，店家資料已自動更新！')
      }
      await load()
    } catch {
      /* ignore */
    } finally {
      setVotingId(null)
    }
  }

  if (loading) {
    return (
      <div className="mx-auto max-w-2xl space-y-4">
        <div className="h-44 rounded-3xl border border-stone-200/70 bg-white fw-skeleton" />
      </div>
    )
  }

  if (notFound || !detail) {
    return (
      <div className="mx-auto max-w-2xl rounded-3xl border border-stone-200 bg-white p-8 text-center">
        <p className="text-sm font-bold text-stone-700">{isEn ? 'Store not found' : '找不到這家店'}</p>
        <Link to="/stores" className="mt-3 inline-block text-xs font-bold text-orange-600 hover:underline">
          {isEn ? 'Back to Store Wiki' : '回到共享店家列表'}
        </Link>
      </div>
    )
  }

  const { store, proposals, consensus_threshold: threshold, my_vote_weight: myWeight } = detail
  const openProposals = proposals.filter((p) => p.status === 'open')
  const appliedProposals = proposals.filter((p) => p.status === 'applied')

  return (
    <div className="mx-auto max-w-2xl space-y-5 animate-fw-fade-up">
      <div className="flex items-center justify-between gap-2">
        <Link
          to="/stores"
          className="inline-flex items-center gap-1.5 rounded-xl px-2.5 py-1.5 text-xs font-semibold text-stone-500 hover:bg-stone-100 hover:text-stone-900"
        >
          <IconArrowLeft size={14} />
          {isEn ? 'All campus stores' : '所有共享店家'}
        </Link>
        {session?.user && (
          <Link
            to={`/publish?store=${encodeURIComponent(store.canonical_name)}`}
            className="inline-flex items-center gap-1 rounded-full bg-orange-600 px-3.5 py-1.5 text-xs font-bold text-white shadow-xs hover:bg-orange-700"
          >
            <IconPlus size={12} />
            {isEn ? 'Start a run here' : '開團點這家'}
          </Link>
        )}
      </div>

      {/* Active Official Store Card */}
      <section className="rounded-3xl border border-stone-200/85 bg-white p-5 shadow-xs space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h1 className="text-xl font-extrabold tracking-tight text-stone-900">
              {store.canonical_name}
            </h1>
            {store.aliases.length > 0 && (
              <p className="mt-1 text-xs text-stone-400">
                {isEn ? 'Also known as: ' : '別名：'}
                {store.aliases.join('、')}
              </p>
            )}
            {store.contributors.length > 0 && (
              <p className="mt-1 text-[11px] font-semibold text-emerald-700">
                <IconSparkles size={11} className="mr-1 inline" />
                {isEn
                  ? `Maintained by ${store.contributors.slice(0, 3).join(', ')}`
                  : `由 ${store.contributors.slice(0, 3).join('、')}${store.contributors.length > 3 ? ` 等 ${store.contributors.length} 位同學` : ''} 共同維護`}
              </p>
            )}
          </div>
          {session?.user && (
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => openComposer('identity')}
                className="inline-flex cursor-pointer items-center gap-1 rounded-full border border-orange-200 bg-orange-50/70 px-3 py-1.5 text-xs font-bold text-orange-700 hover:bg-orange-100"
              >
                <IconPencil size={12} />
                {isEn ? 'Propose edit' : '提案更新資料'}
              </button>
              {isAdmin &&
                (confirmDelete ? (
                  <>
                    <button
                      type="button"
                      disabled={deleting}
                      onClick={() => void handleAdminDelete()}
                      className="cursor-pointer rounded-full bg-red-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-red-700 disabled:opacity-50"
                    >
                      {isEn ? 'Confirm delete' : '確定刪除'}
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmDelete(false)}
                      className="cursor-pointer rounded-full border border-stone-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-stone-500 hover:bg-stone-50"
                    >
                      {isEn ? 'Cancel' : '取消'}
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    onClick={() => setConfirmDelete(true)}
                    className="inline-flex cursor-pointer items-center gap-1 rounded-full border border-red-200 bg-red-50/70 px-3 py-1.5 text-xs font-bold text-red-700 hover:bg-red-100"
                  >
                    <IconTrash size={12} />
                    {isEn ? 'Delete store' : '刪除店家'}
                  </button>
                ))}
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <a
            href={store.resolved_maps_url}
            target="_blank"
            rel="noopener noreferrer"
            onClick={(e) => {
              if (isTelegramMiniApp()) {
                e.preventDefault()
                tgOpenExternalLink(store.resolved_maps_url)
              }
            }}
            className="inline-flex items-center gap-1 rounded-full border border-stone-200 bg-stone-50 px-3 py-1 text-xs font-semibold text-stone-700 hover:border-orange-300 hover:bg-orange-50 hover:text-orange-700"
          >
            <IconMapPin size={12} className="text-orange-600" />
            Google Maps
            <IconExternalLink size={11} className="opacity-65" />
          </a>
          {store.menu_url && (
            <a
              href={store.menu_url}
              target="_blank"
              rel="noopener noreferrer"
              onClick={(e) => {
                if (isTelegramMiniApp() && store.menu_url) {
                  e.preventDefault()
                  tgOpenExternalLink(store.menu_url)
                }
              }}
              className="inline-flex items-center gap-1 rounded-full border border-sky-200 bg-sky-50 px-3 py-1 text-xs font-semibold text-sky-800 hover:bg-sky-100"
            >
              <IconGlobe size={12} className="text-sky-600" />
              {isEn ? 'Online menu' : '線上菜單'}
              <IconExternalLink size={11} className="opacity-65" />
            </a>
          )}
        </div>

        {/* Synced Menu Photos */}
        {store.menu_images.length > 0 && (
          <div>
            <h2 className="mb-2 flex items-center gap-1 text-xs font-bold text-stone-700">
              <IconImage size={13} className="text-orange-600" />
              {isEn ? `Menu photos (${store.menu_images.length})` : `實拍菜單原圖（${store.menu_images.length} 張）`}
            </h2>
            <div className="flex gap-2 overflow-x-auto pb-1">
              {store.menu_images.map((im) => (
                <a
                  key={im.r2_key}
                  href={im.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="h-20 w-20 shrink-0 overflow-hidden rounded-2xl border border-stone-200 bg-stone-100"
                >
                  <img
                    src={im.url}
                    alt={store.canonical_name}
                    loading="lazy"
                    className="h-full w-full object-cover"
                  />
                </a>
              ))}
            </div>
          </div>
        )}

        {/* Shared Menu Items */}
        <div>
          <div className="mb-2 flex items-center justify-between gap-2">
            <h2 className="text-xs font-bold text-stone-700">
              {isEn ? `Shared menu (${store.menu_items.length})` : `共享菜單（${store.menu_items.length} 項）`}
            </h2>
            {session?.user && (
              <button
                type="button"
                onClick={() => openComposer('menu')}
                className="cursor-pointer text-[11px] font-bold text-orange-700 hover:underline"
              >
                {isEn ? 'Price changed? Propose menu update' : '價錢變了？提案更新菜單'}
              </button>
            )}
          </div>
          {store.menu_items.length === 0 ? (
            <p className="rounded-xl border border-dashed border-stone-200 p-3 text-xs text-stone-400">
              {isEn ? 'No menu items yet — be the first to contribute!' : '目前還沒有文字菜單，當第一位貢獻者吧（首筆提案會直接生效）！'}
            </p>
          ) : (
            <div className="flex flex-wrap gap-1.5">
              {store.menu_items.map((it, idx) => (
                <span
                  key={`${it.name}-${idx}`}
                  className="inline-flex items-center gap-1 rounded-full border border-stone-200/80 bg-stone-50 px-2.5 py-1 text-xs font-medium text-stone-700"
                >
                  <span>{it.name}</span>
                  {it.price != null && (
                    <span className="font-bold text-orange-700 tabular-nums">${it.price}</span>
                  )}
                </span>
              ))}
            </div>
          )}
        </div>
      </section>

      {/* Proposal Composer Panel */}
      {composerOpen && (
        <form
          onSubmit={submitProposal}
          className="space-y-3 rounded-3xl border border-orange-300/80 bg-orange-50/40 p-5 shadow-xs animate-fw-fade-up"
        >
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-extrabold text-stone-900">
              {isEn ? 'Submit a community proposal' : '提交共享店家更新提案'}
            </h2>
            <button
              type="button"
              onClick={() => setComposerOpen(false)}
              className="cursor-pointer rounded-full p-1 text-stone-400 hover:bg-stone-200/60"
            >
              <IconX size={15} />
            </button>
          </div>

          <div className="inline-flex rounded-xl border border-stone-200 bg-stone-100/90 p-0.5 text-xs font-bold">
            <button
              type="button"
              onClick={() => setPropKind('identity')}
              className={`cursor-pointer rounded-lg px-3 py-1.5 ${
                propKind === 'identity' ? 'bg-white text-stone-900 shadow-2xs' : 'text-stone-500'
              }`}
            >
              {isEn ? 'Name & Links' : '店名與連結'}
            </button>
            <button
              type="button"
              onClick={() => setPropKind('menu')}
              className={`cursor-pointer rounded-lg px-3 py-1.5 ${
                propKind === 'menu' ? 'bg-white text-stone-900 shadow-2xs' : 'text-stone-500'
              }`}
            >
              {isEn ? 'Shared Menu' : '共享菜單'}
            </button>
          </div>

          {propKind === 'identity' ? (
            <div className="space-y-2">
              <input
                value={propName}
                onChange={(e) => setPropName(e.target.value)}
                maxLength={80}
                required
                placeholder={isEn ? 'Official store name' : '正式店名'}
                className="w-full rounded-xl border border-stone-300 bg-white px-3 py-2 text-xs"
              />
              <input
                value={propMaps}
                onChange={(e) => setPropMaps(e.target.value)}
                maxLength={500}
                placeholder={isEn ? 'Google Maps URL (optional)' : 'Google Maps 連結（選填）'}
                className="w-full rounded-xl border border-stone-300 bg-white px-3 py-2 text-xs"
              />
              <input
                value={propMenuUrl}
                onChange={(e) => setPropMenuUrl(e.target.value)}
                maxLength={500}
                placeholder={isEn ? 'Online menu URL (optional)' : '線上菜單網址（選填）'}
                className="w-full rounded-xl border border-stone-300 bg-white px-3 py-2 text-xs"
              />
            </div>
          ) : (
            <div className="space-y-2">
              {propItems.length > 0 && (
                <div className="flex max-h-44 flex-wrap gap-1.5 overflow-y-auto rounded-xl border border-stone-200 bg-white p-2">
                  {propItems.map((it, idx) => (
                    <span
                      key={`${it.name}-${idx}`}
                      className="inline-flex items-center gap-1 rounded-full border border-stone-200 bg-stone-50 px-2.5 py-0.5 text-[11px] font-medium"
                    >
                      <span>{it.name}</span>
                      {it.price != null && (
                        <span className="font-bold text-orange-700">${it.price}</span>
                      )}
                      <button
                        type="button"
                        onClick={() => setPropItems((prev) => prev.filter((_, i) => i !== idx))}
                        className="cursor-pointer text-stone-400 hover:text-red-600"
                      >
                        <IconX size={11} />
                      </button>
                    </span>
                  ))}
                </div>
              )}
              <div className="flex gap-1.5">
                <input
                  value={newItemName}
                  onChange={(e) => setNewItemName(e.target.value)}
                  maxLength={80}
                  placeholder={isEn ? 'Add menu item' : '新增品項名稱'}
                  className="min-w-0 flex-1 rounded-xl border border-stone-300 bg-white px-2.5 py-1.5 text-xs"
                />
                <input
                  value={newItemPrice}
                  onChange={(e) => setNewItemPrice(e.target.value)}
                  type="number"
                  min={0}
                  max={10000}
                  placeholder="$"
                  className="w-16 rounded-xl border border-stone-300 bg-white px-2.5 py-1.5 text-xs"
                />
                <button
                  type="button"
                  onClick={addPropItem}
                  disabled={!newItemName.trim()}
                  className="cursor-pointer rounded-xl border border-orange-300 bg-orange-50 px-3 py-1.5 text-xs font-bold text-orange-700 disabled:opacity-40"
                >
                  <IconPlus size={12} />
                </button>
              </div>
            </div>
          )}

          <input
            value={propNote}
            onChange={(e) => setPropNote(e.target.value)}
            maxLength={200}
            placeholder={isEn ? 'Reason (e.g. 2026 price update)' : '說明（選填，例：2026 新菜單調漲 $5）'}
            className="w-full rounded-xl border border-stone-300 bg-white px-3 py-2 text-xs"
          />

          {submitErr && <p className="text-xs font-semibold text-red-600">{submitErr}</p>}

          <div className="flex items-center justify-between gap-2 pt-1">
            <span className="text-[11px] text-stone-500">
              {myWeight > 1
                ? isEn
                  ? 'Your vote counts ×2 (recent buyer here!)'
                  : '✨ 你近期在這家消費過，你的投票權重 ×2！'
                : isEn
                  ? `Reaches ${threshold} net votes to auto-apply`
                  : `達 ${threshold} 淨票數即自動生效`}
            </span>
            <button
              type="submit"
              disabled={submitting || (propKind === 'menu' && propItems.length === 0)}
              className="cursor-pointer rounded-xl bg-orange-600 px-4 py-2 text-xs font-bold text-white hover:bg-orange-700 disabled:opacity-50"
            >
              {submitting ? (isEn ? 'Submitting...' : '送出中…') : (isEn ? 'Submit proposal' : '送出提案')}
            </button>
          </div>
        </form>
      )}

      {/* Community Voting Queue */}
      <section className="space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-extrabold text-stone-900">
            {isEn ? `Community Proposals (${openProposals.length})` : `待投票提案（${openProposals.length}）`}
          </h2>
          {session?.user && myWeight > 1 && (
            <span className="rounded-full bg-amber-100 px-2.5 py-0.5 text-[10.5px] font-bold text-amber-800">
              {isEn ? 'Verified buyer ×2 weight' : '近期消費過 · 投票權重 ×2'}
            </span>
          )}
        </div>

        {openProposals.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-stone-200 bg-white/80 p-6 text-center text-xs text-stone-400">
            {isEn ? 'No open proposals right now.' : '目前沒有待投票的提案。資料有誤或漲價時歡迎點上方「提案更新資料」！'}
          </div>
        ) : (
          openProposals.map((p) => {
            const pct = Math.min(100, Math.max(0, Math.round((p.score / threshold) * 100)))
            return (
              <div
                key={p.id}
                className="rounded-2xl border border-orange-200/80 bg-white p-4 shadow-2xs space-y-2.5"
              >
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <span className="rounded-full bg-orange-50 px-2 py-0.5 font-bold text-orange-700">
                    {p.kind === 'identity'
                      ? isEn
                        ? 'Name / Link'
                        : '店名與連結提案'
                      : isEn
                        ? 'Menu update'
                        : '共享菜單提案'}
                  </span>
                  <span className="font-semibold text-stone-700">{p.proposer_name}</span>
                  <span className="text-stone-400">
                    · {formatRelative(p.created_at, now, i18n.language)}
                  </span>
                  <span className="ml-auto font-extrabold text-orange-700 tabular-nums">
                    {p.score} / {threshold}
                  </span>
                </div>

                {p.note && <p className="text-xs font-medium text-stone-700">「{p.note}」</p>}

                <div className="rounded-xl bg-stone-50 p-2.5 text-xs text-stone-600 space-y-1">
                  {p.kind === 'identity' ? (
                    <>
                      {typeof p.payload.name === 'string' && (
                        <div>
                          <span className="font-bold text-stone-700">{isEn ? 'Name: ' : '正式店名：'}</span>
                          {p.payload.name}
                        </div>
                      )}
                      {typeof p.payload.mapsUrl === 'string' && p.payload.mapsUrl && (
                        <div className="truncate">
                          <span className="font-bold text-stone-700">Maps：</span>
                          {p.payload.mapsUrl}
                        </div>
                      )}
                      {typeof p.payload.menuUrl === 'string' && p.payload.menuUrl && (
                        <div className="truncate">
                          <span className="font-bold text-stone-700">{isEn ? 'Menu URL: ' : '線上菜單：'}</span>
                          {p.payload.menuUrl}
                        </div>
                      )}
                    </>
                  ) : (
                    <div>
                      {isEn
                        ? `Proposed ${Array.isArray(p.payload.items) ? p.payload.items.length : 0} menu items`
                        : `提案更新共 ${Array.isArray(p.payload.items) ? p.payload.items.length : 0} 項菜單品項`}
                    </div>
                  )}
                </div>

                <div className="h-1.5 w-full overflow-hidden rounded-full bg-stone-100">
                  <div
                    className="h-full rounded-full bg-orange-500 transition-all duration-300"
                    style={{ width: `${pct}%` }}
                  />
                </div>

                <div className="flex items-center gap-2 pt-0.5">
                  <button
                    type="button"
                    disabled={!session?.user || votingId === p.id}
                    onClick={() => void vote(p.id, 1)}
                    className={`cursor-pointer rounded-full border px-3 py-1 text-xs font-bold transition ${
                      p.my_vote === 1
                        ? 'border-emerald-400 bg-emerald-50 text-emerald-800'
                        : 'border-stone-200 bg-white text-stone-600 hover:border-emerald-300 hover:bg-emerald-50/70'
                    }`}
                  >
                    👍 {isEn ? 'Accurate' : '正確'} ({p.upvotes})
                  </button>
                  <button
                    type="button"
                    disabled={!session?.user || votingId === p.id}
                    onClick={() => void vote(p.id, -1)}
                    className={`cursor-pointer rounded-full border px-3 py-1 text-xs font-bold transition ${
                      p.my_vote === -1
                        ? 'border-red-400 bg-red-50 text-red-800'
                        : 'border-stone-200 bg-white text-stone-600 hover:border-red-300 hover:bg-red-50/70'
                    }`}
                  >
                    👎 {isEn ? 'Outdated' : '有誤'} ({p.downvotes})
                  </button>
                </div>
              </div>
            )
          })
        )}
      </section>

      {/* Applied History */}
      {appliedProposals.length > 0 && (
        <section className="space-y-2">
          <h2 className="text-xs font-bold text-stone-500">
            {isEn ? 'Recently applied updates' : '近期已生效的共編紀錄'}
          </h2>
          <div className="divide-y divide-stone-100 rounded-2xl border border-stone-200/80 bg-white text-xs">
            {appliedProposals.slice(0, 6).map((p) => (
              <div key={p.id} className="flex items-center justify-between gap-2 px-3.5 py-2.5">
                <div className="flex min-w-0 items-center gap-2">
                  <IconCheckCircle size={13} className="shrink-0 text-emerald-600" />
                  <span className="truncate font-semibold text-stone-700">
                    {p.proposer_name} ·{' '}
                    {p.kind === 'identity'
                      ? isEn
                        ? 'Updated store info'
                        : '更新店名／連結'
                      : isEn
                        ? 'Updated menu'
                        : '更新共享菜單'}
                    {p.note ? `（${p.note}）` : ''}
                  </span>
                </div>
                <span className="shrink-0 text-[11px] text-stone-400">
                  {formatRelative(p.applied_at ?? p.created_at, now, i18n.language)}
                </span>
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  )
}
