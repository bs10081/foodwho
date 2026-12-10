import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Link } from 'react-router'
import { useTranslation } from 'react-i18next'

import { api, ApiError, type Lab, type PickupPoint } from '../lib/api.ts'
import { CAMPUS_AREA_PRESETS, OPEN_AREA_PRESETS, isCampusAreaPreset } from '../lib/areas.ts'
import type { MenuImage, MenuItem, PostKind } from '../lib/feed-types.ts'
import { MENU_IMAGE_ACCEPT, menuImagePayload, toMenuImage, uploadMenuPhoto } from '../lib/image-upload.ts'
import { formatClock } from '../lib/time.ts'
import { ImageLightbox } from './ImageLightbox.tsx'
import {
  IconBookOpen,
  IconCamera,
  IconChevronDown,
  IconClock,
  IconDollar,
  IconExternalLink,
  IconGlobe,
  IconImage,
  IconLink,
  IconMapPin,
  IconMinus,
  IconPlus,
  IconSearch,
  IconSparkles,
  IconStore,
  IconUsers,
  IconX,
} from './Icons.tsx'

type StoreSearchItem = {
  id: string
  canonical_name: string
  maps_url: string
  has_place_id: boolean
  menu_url: string | null
  menu_count: number
  menu_items: { name: string; qty?: number; price?: number | null; note?: string | null }[]
}

type AiItem = { name: string; qty: number; note?: string | null }
type AiResult = {
  draft: {
    storeName: string | null
    items: AiItem[]
    cutoffAt: number | null
    runAt: number | null
    pickupAt?: number | null
    area?: string | null
    feeOffered?: number | null
    capacity?: number | null
    suggestedKind?: 'offer' | 'request' | null
  }
  store: { id: string | null; canonical_name: string } | null
  maps_url?: string | null
  menu_url?: string | null
  menu: { items: { name: string; qty?: number; price?: number | null; note?: string | null }[]; updated_at: number } | null
}

function normalizeMenuList(
  raw: { name: string; price?: number | null; note?: string | null }[] | undefined | null,
): MenuItem[] {
  if (!raw) return []
  return raw
    .filter((it) => it && typeof it.name === 'string' && it.name.trim())
    .map((it) => {
      let price =
        typeof it.price === 'number' && Number.isFinite(it.price) && it.price >= 0
          ? Math.floor(it.price)
          : null
      let note = it.note?.trim() || null
      if (price == null && note) {
        const m = note.match(/^(?:NT\$|\$)?\s*(\d{1,5})\s*元?$/i)
        if (m) {
          price = Number(m[1])
          note = null
        }
      }
      return { name: it.name.trim(), price, note }
    })
}

/** Compare menu items against a stored menu (name/price/note). */
function menuItemsEqual(a: MenuItem[], b: MenuItem[] | null): boolean {
  if (!b) return false
  if (a.length !== b.length) return false
  const norm = (it: MenuItem) => `${it.name.trim()}|${it.price ?? ''}|${it.note ?? ''}`
  return a.map(norm).sort().join('\n') === b.map(norm).sort().join('\n')
}

function toLocalInputValue(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
}

function defaultCutoff(): Date {
  const d = new Date()
  d.setMinutes(d.getMinutes() + 90)
  d.setSeconds(0, 0)
  return d
}

function presetCutoff(minutesFromNow?: number, fixedHour?: number): string {
  const d = new Date()
  if (minutesFromNow != null) {
    d.setMinutes(d.getMinutes() + minutesFromNow)
    d.setSeconds(0, 0)
    return toLocalInputValue(d)
  }
  if (fixedHour != null) {
    d.setHours(fixedHour, 0, 0, 0)
    if (d.getTime() <= Date.now() + 5 * 60_000) {
      d.setDate(d.getDate() + 1)
    }
    return toLocalInputValue(d)
  }
  return toLocalInputValue(defaultCutoff())
}

export function Compose({
  labs,
  defaultLabId,
  defaultArea,
  pickupPoints = [],
  suggestedAreas = [],
  primarySchool = null,
  initialKind = null,
  initialStore = null,
  onPosted,
}: {
  labs: Lab[]
  defaultLabId: string | null
  defaultArea?: string | null
  pickupPoints?: PickupPoint[]
  suggestedAreas?: string[]
  /** R3: the author's primary school membership (null = visitor). */
  primarySchool?: { id: string; name: string } | null
  initialKind?: PostKind | null
  initialStore?: string | null
  onPosted: (postId: string) => void
}) {
  const { t, i18n } = useTranslation('feed')
  const [kind, setKind] = useState<PostKind>(initialKind ?? 'offer')
  const [body, setBody] = useState('')
  const [cutoffAt, setCutoffAt] = useState(() => toLocalInputValue(defaultCutoff()))
  const [pickupAt, setPickupAt] = useState('')
  const [meetAt, setMeetAt] = useState('')
  const [scope, setScope] = useState<'school' | 'open'>(primarySchool ? 'school' : 'open')
  const [labOverride, setLabOverride] = useState<string | null>(null)
  const labId = labOverride ?? defaultLabId
  const [pickupPointId, setPickupPointId] = useState('')
  const [area, setArea] = useState(defaultArea ?? '')
  const [customAreaOpen, setCustomAreaOpen] = useState(false)
  const [fee, setFee] = useState('0')
  const [capacity, setCapacity] = useState('')
  const [status, setStatus] = useState<'idle' | 'posting' | 'posted'>('idle')
  const [error, setError] = useState<string | null>(null)
  const [showMoreOptions, setShowMoreOptions] = useState(false)

  // AI draft: strictly separate Reference Menu (`menuItems` + `menuImages` + `menuUrl`)
  // from Author's Own Order Items (`aiItems`)
  const [aiStore, setAiStore] = useState<AiResult['store']>(null)
  const [storeMapsPreview, setStoreMapsPreview] = useState<string | null>(null)
  const [storeQuery, setStoreQuery] = useState(initialStore ?? '')
  const [storeResults, setStoreResults] = useState<StoreSearchItem[]>([])
  const [storeDropdownOpen, setStoreDropdownOpen] = useState(false)
  const [storeLookupBusy, setStoreLookupBusy] = useState(false)
  const prefilledStoreRef = useRef(false)
  const [aiItems, setAiItems] = useState<AiItem[]>([])
  const [newOwnName, setNewOwnName] = useState('')
  const [newOwnQty, setNewOwnQty] = useState(1)
  const [newOwnPrice, setNewOwnPrice] = useState('')
  const [newOwnNote, setNewOwnNote] = useState('')
  const [menuItems, setMenuItems] = useState<MenuItem[]>([])
  const [menuImages, setMenuImages] = useState<MenuImage[]>([])
  const [menuUrl, setMenuUrl] = useState('')
  const [lightboxIdx, setLightboxIdx] = useState<number | null>(null)
  const [newMenuName, setNewMenuName] = useState('')
  const [newMenuPrice, setNewMenuPrice] = useState('')
  const [uploadError, setUploadError] = useState<string | null>(null)
  const [aiDraftMeta, setAiDraftMeta] = useState<{
    cutoffAt: number | null
    runAt: number | null
    pickupAt: number | null
    area: string | null
    feeOffered: number | null
    capacity: number | null
  } | null>(null)
  const [aiBusy, setAiBusy] = useState(false)
  const [mapsUrl, setMapsUrl] = useState('')
  const [storeSavedMenu, setStoreSavedMenu] = useState<MenuItem[] | null>(null)
  const [syncMenu, setSyncMenu] = useState(true)
  const [ocrBusy, setOcrBusy] = useState(false)

  // Track whether user manually touched each field so AI doesn't clobber explicit edits
  const kindTouched = useRef(false)
  const cutoffTouched = useRef(false)
  const pickupTouched = useRef(false)
  const meetTouched = useRef(false)
  const areaTouched = useRef(false)
  const feeTouched = useRef(false)
  const capTouched = useRef(false)
  const linkTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const aiTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const storeSearchTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const storeBoxRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!initialStore || prefilledStoreRef.current) return
    prefilledStoreRef.current = true
    const q = initialStore.trim()
    if (!q) return
    void (async () => {
      try {
        const r = await api<{ stores: StoreSearchItem[] }>(
          `/api/stores/search?q=${encodeURIComponent(q)}`,
        )
        const list = r.stores ?? []
        const exact =
          list.find((s) => s.canonical_name.trim().toLowerCase() === q.toLowerCase()) ?? list[0]
        if (exact) {
          selectStoreItem(exact)
        }
      } catch {
        /* ignore */
      }
    })()
  }, [initialStore])

  useEffect(() => {
    if (!storeDropdownOpen) return
    const onDocClick = (e: MouseEvent) => {
      if (storeBoxRef.current && !storeBoxRef.current.contains(e.target as Node)) {
        setStoreDropdownOpen(false)
      }
    }
    document.addEventListener('mousedown', onDocClick)
    return () => document.removeEventListener('mousedown', onDocClick)
  }, [storeDropdownOpen])

  function fetchStoreSuggestions(q: string) {
    if (storeSearchTimer.current) clearTimeout(storeSearchTimer.current)
    storeSearchTimer.current = setTimeout(async () => {
      try {
        const r = await api<{ stores: StoreSearchItem[] }>(
          `/api/stores/search?q=${encodeURIComponent(q.trim())}`,
        )
        setStoreResults(r.stores ?? [])
      } catch {
        /* ignore */
      }
    }, q.trim() ? 220 : 0)
  }

  function applyResolved(
    store: AiResult['store'],
    resolvedMenu: AiResult['menu'],
    resolvedMapsUrl?: string | null,
    resolvedMenuUrl?: string | null,
  ) {
    setAiStore(store)
    if (store) {
      setStoreQuery(store.canonical_name)
      if (resolvedMapsUrl) setStoreMapsPreview(resolvedMapsUrl)
      if (resolvedMenuUrl && !menuUrl.trim()) setMenuUrl(resolvedMenuUrl)
    } else {
      setStoreMapsPreview(null)
    }
    const norm = resolvedMenu ? normalizeMenuList(resolvedMenu.items) : null
    setStoreSavedMenu(norm)
    if (store && norm && norm.length > 0) {
      // Load into Reference Menu ONLY — never pollute author's personal shopping list!
      setMenuItems((prev) => (prev.length > 0 ? prev : norm))
    } else if (!store) {
      setStoreSavedMenu(null)
    }
  }

  function selectStoreItem(item: StoreSearchItem) {
    setStoreDropdownOpen(false)
    setAiStore({ id: item.id, canonical_name: item.canonical_name })
    setStoreQuery(item.canonical_name)
    setStoreMapsPreview(item.maps_url)
    if (item.menu_url && !menuUrl.trim()) {
      setMenuUrl(item.menu_url)
    }
    const norm = normalizeMenuList(item.menu_items)
    setStoreSavedMenu(norm.length > 0 ? norm : null)
    if (norm.length > 0) {
      setMenuItems(norm)
    }
  }

  async function lookupTypedStore(name: string) {
    const trimmed = name.trim()
    if (!trimmed || storeLookupBusy) return
    setStoreLookupBusy(true)
    setStoreDropdownOpen(false)
    try {
      const r = await api<{
        store: { id: string | null; canonical_name: string }
        maps_url: string
        menu_url: string | null
        menu: AiResult['menu']
      }>('/api/stores/lookup', {
        method: 'POST',
        body: { name: trimmed },
      })
      applyResolved(r.store, r.menu, r.maps_url, r.menu_url)
    } catch {
      /* advisory only */
    } finally {
      setStoreLookupBusy(false)
    }
  }

  function scheduleLinkResolve(urlValue: string) {
    if (linkTimer.current) clearTimeout(linkTimer.current)
    const url = urlValue.trim()
    if (!url) {
      setStoreSavedMenu(null)
      return
    }
    linkTimer.current = setTimeout(async () => {
      try {
        const r = await api<{
          store: AiResult['store']
          maps_url?: string | null
          menu_url?: string | null
          menu: AiResult['menu']
        }>('/api/stores/resolve-link', { method: 'POST', body: { mapsUrl: url } })
        applyResolved(r.store, r.menu, r.maps_url, r.menu_url)
      } catch {
        /* link resolution is advisory only */
      }
    }, 550)
  }

  async function runParseNow(text: string) {
    if (text.trim().length < 5) {
      if (!mapsUrl.trim()) {
        setAiStore(null)
        setAiItems([])
        setStoreSavedMenu(null)
        setAiDraftMeta(null)
      }
      return
    }
    setAiBusy(true)
    try {
      const r = await api<AiResult>('/api/ai/parse', {
        method: 'POST',
        body: { text, mapsUrl: mapsUrl.trim() || undefined },
      })
      if (r.store) {
        setAiStore(r.store)
        setStoreQuery((prev) => prev || r.store!.canonical_name)
        if (r.maps_url) setStoreMapsPreview(r.maps_url)
      }
      if (r.menu_url && !menuUrl.trim()) {
        setMenuUrl(r.menu_url)
      }
      const normStoreMenu = r.menu ? normalizeMenuList(r.menu.items) : null
      setStoreSavedMenu(normStoreMenu)
      if (normStoreMenu && normStoreMenu.length > 0) {
        setMenuItems((prev) => (prev.length > 0 ? prev : normStoreMenu))
      }
      // Author's own items come ONLY from natural-language draft items they wrote in the post!
      if (r.draft.items.length > 0) {
        setAiItems(r.draft.items)
      }
      setAiDraftMeta({
        cutoffAt: r.draft.cutoffAt ?? null,
        runAt: r.draft.runAt ?? null,
        pickupAt: r.draft.pickupAt ?? null,
        area: r.draft.area ?? null,
        feeOffered: r.draft.feeOffered ?? null,
        capacity: r.draft.capacity ?? null,
      })
      if (r.draft.suggestedKind && !kindTouched.current) {
        setKind(r.draft.suggestedKind)
      }
      if (r.draft.cutoffAt && !cutoffTouched.current) {
        setCutoffAt(toLocalInputValue(new Date(r.draft.cutoffAt)))
      }
      if (r.draft.pickupAt && !pickupTouched.current) {
        setPickupAt(toLocalInputValue(new Date(r.draft.pickupAt)))
      }
      if (r.draft.runAt && !meetTouched.current) {
        setMeetAt(toLocalInputValue(new Date(r.draft.runAt)))
      }
      if (r.draft.area && !areaTouched.current) {
        setArea(r.draft.area)
      }
      if (r.draft.feeOffered != null && !feeTouched.current) {
        setFee(String(r.draft.feeOffered))
      }
      if (r.draft.capacity != null && !capTouched.current) {
        setCapacity(String(r.draft.capacity))
      }
    } catch {
      /* AI is advisory only */
    } finally {
      setAiBusy(false)
    }
  }

  function scheduleParse(text: string) {
    if (aiTimer.current) clearTimeout(aiTimer.current)
    if (text.trim().length < 5) {
      if (!mapsUrl.trim()) {
        setAiStore(null)
        setAiItems([])
        setStoreSavedMenu(null)
        setAiDraftMeta(null)
      }
      return
    }
    aiTimer.current = setTimeout(() => {
      void runParseNow(text)
    }, 650)
  }

  useEffect(
    () => () => {
      if (aiTimer.current) clearTimeout(aiTimer.current)
      if (linkTimer.current) clearTimeout(linkTimer.current)
      if (storeSearchTimer.current) clearTimeout(storeSearchTimer.current)
    },
    [],
  )

  async function handleOcrFile(file: File) {
    if (menuImages.length >= 5) {
      setUploadError(t('menu.maxImagesHint'))
      return
    }
    setOcrBusy(true)
    setUploadError(null)
    try {
      const r = await uploadMenuPhoto(file, { runOcr: true })
      setMenuImages((prev) => [...prev, toMenuImage(r.image)].slice(0, 5))
      if (r.store && !aiStore) {
        setAiStore(r.store)
      }
      const norm = normalizeMenuList(r.items)
      if (norm.length > 0) {
        // OCR scans populate Reference Menu ONLY — never added to shopping list!
        setMenuItems((prev) => {
          const seen = new Set(prev.map((m) => m.name.trim()))
          const added = norm.filter((m) => !seen.has(m.name.trim()))
          return [...prev, ...added].slice(0, 100)
        })
      }
    } catch {
      setUploadError(t('menu.uploadFailed'))
    } finally {
      setOcrBusy(false)
    }
  }

  function addOwnItemManually() {
    const name = newOwnName.trim()
    if (!name) return
    const p = newOwnPrice.trim() !== '' ? Math.max(0, Math.floor(Number(newOwnPrice))) : null
    const extraNote = newOwnNote.trim()
    const combinedNote =
      p != null && !Number.isNaN(p)
        ? extraNote
          ? `NT$${p} · ${extraNote}`
          : `NT$${p}`
        : extraNote || undefined
    setAiItems((prev) => [
      ...prev,
      { name, qty: Math.min(20, Math.max(1, newOwnQty)), note: combinedNote },
    ])
    setNewOwnName('')
    setNewOwnQty(1)
    setNewOwnPrice('')
    setNewOwnNote('')
  }

  function addMenuItemManually() {
    const name = newMenuName.trim()
    if (!name) return
    const p = newMenuPrice.trim() !== '' ? Math.max(0, Math.floor(Number(newMenuPrice))) : null
    setMenuItems((prev) => [...prev, { name, price: p != null && !Number.isNaN(p) ? p : null, note: null }])
    setNewMenuName('')
    setNewMenuPrice('')
  }

  function addMenuDishToMyOrder(dish: MenuItem) {
    setAiItems((prev) => {
      const idx = prev.findIndex((it) => it.name.trim() === dish.name.trim())
      if (idx >= 0) {
        return prev.map((it, i) => (i === idx ? { ...it, qty: Math.min(20, it.qty + 1) } : it))
      }
      return [
        ...prev,
        { name: dish.name, qty: 1, note: dish.price != null ? `NT$${dish.price}` : (dish.note ?? undefined) },
      ]
    })
  }

  function applyExample(exampleKind: PostKind) {
    const sample =
      exampleKind === 'offer' ? t('compose.exampleOfferText') : t('compose.exampleRequestText')
    kindTouched.current = true
    cutoffTouched.current = false
    meetTouched.current = false
    areaTouched.current = false
    feeTouched.current = false
    capTouched.current = false
    setKind(exampleKind)
    setBody(sample)
    void runParseNow(sample)
  }

  async function submit(e: FormEvent) {
    e.preventDefault()
    setStatus('posting')
    setError(null)
    try {
      const effectiveStoreName =
        aiStore?.canonical_name?.trim() || storeQuery.trim() || null
      const res = await api<{ id: string }>('/api/posts', {
        method: 'POST',
        body: {
          kind,
          body,
          scope,
          labId: labId || null,
          cutoffAt: kind === 'offer' || cutoffAt ? new Date(cutoffAt).getTime() : null,
          pickupAt: pickupAt ? new Date(pickupAt).getTime() : null,
          meetAt: meetAt ? new Date(meetAt).getTime() : null,
          storeId: aiStore?.id ?? null,
          storeName: !aiStore?.id && effectiveStoreName ? effectiveStoreName : null,
          storeMapsUrl: mapsUrl.trim() || null,
          items: aiItems.length ? aiItems : undefined,
          menuItems: menuItems.length ? menuItems : undefined,
          menuUrl: menuUrl.trim() || null,
          menuImages: menuImages.length ? menuImagePayload(menuImages) : undefined,
          updateMenu:
            (aiStore || effectiveStoreName) &&
            menuItems.length > 0 &&
            syncMenu &&
            !menuItemsEqual(menuItems, storeSavedMenu)
              ? true
              : undefined,
          pickupPointId: pickupPointId || null,
          area: area.trim() || null,
          feeOffered:
            fee.trim() !== ''
              ? Math.min(500, Math.max(0, Math.floor(Number(fee)) || 0))
              : 0,
          capacity:
            kind === 'offer' && capacity !== ''
              ? Math.min(50, Math.max(1, Math.floor(Number(capacity)) || 1))
              : null,
        },
      })
      setStatus('posted')
      setBody('')
      setPickupAt('')
      setAiStore(null)
      setStoreQuery('')
      setStoreMapsPreview(null)
      setAiItems([])
      setMenuItems([])
      setMenuImages([])
      setMenuUrl('')
      setAiDraftMeta(null)
      setMapsUrl('')
      setStoreSavedMenu(null)
      setSyncMenu(true)
      setFee('0')
      setCapacity('')
      kindTouched.current = false
      cutoffTouched.current = false
      meetTouched.current = false
      areaTouched.current = false
      feeTouched.current = false
      capTouched.current = false
      onPosted(res.id)
    } catch (err) {
      if (err instanceof ApiError && err.status === 429) {
        const bodyText = err.message.split(': ').slice(1).join(': ')
        if (bodyText.includes('active_posts_limit')) {
          setError(t('compose.activeLimit'))
        } else {
          let sec = 120
          try {
            const parsed = JSON.parse(bodyText) as { retry_after_ms?: number }
            if (parsed.retry_after_ms) sec = Math.ceil(parsed.retry_after_ms / 1000)
          } catch {
            /* keep default */
          }
          setError(t('compose.rateLimited', { sec }))
        }
      } else if (err instanceof ApiError && err.code === 'invalid_menu_url') {
        setError(t('menu.invalidUrl'))
      } else {
        setError(t('compose.error'))
      }
      setStatus('idle')
    }
  }

  const hasAnyAi =
    aiBusy ||
    aiStore != null ||
    (aiDraftMeta != null &&
      (aiDraftMeta.cutoffAt != null ||
        aiDraftMeta.runAt != null ||
        aiDraftMeta.area != null ||
        aiDraftMeta.feeOffered != null ||
        aiDraftMeta.capacity != null))

  return (
    <form
      onSubmit={submit}
      className="overflow-hidden rounded-3xl border border-stone-200/80 bg-white shadow-sm"
    >
      {/* Kind toggle header */}
      <div className="border-b border-stone-100 bg-stone-50/70 p-4 sm:p-5">
        <div className="grid grid-cols-2 gap-2">
          {(['offer', 'request'] as const).map((k) => {
            const active = kind === k
            return (
              <button
                key={k}
                type="button"
                onClick={() => {
                  kindTouched.current = true
                  setKind(k)
                }}
                className={`flex min-w-0 cursor-pointer flex-col items-start rounded-2xl border p-3.5 text-left transition ${
                  active
                    ? k === 'offer'
                      ? 'border-orange-500 bg-gradient-to-br from-orange-50 to-white shadow-xs ring-1 ring-orange-500/20 dark:from-orange-500/15 dark:to-stone-900'
                      : 'border-sky-500 bg-gradient-to-br from-sky-50 to-white shadow-xs ring-1 ring-sky-500/20 dark:from-sky-500/15 dark:to-stone-900'
                    : 'border-stone-200 bg-white hover:border-stone-300 hover:bg-stone-50'
                }`}
              >
                <span
                  className={`text-sm font-extrabold ${
                    active
                      ? k === 'offer'
                        ? 'text-orange-700'
                        : 'text-sky-700'
                      : 'text-stone-800'
                  }`}
                >
                  {t(`kind.${k}`)}
                </span>
                <span className="mt-0.5 text-xs text-stone-500">
                  {t(`compose.kindDesc.${k}`)}
                </span>
              </button>
            )
          })}
        </div>
      </div>

      <div className="space-y-5 p-4 sm:p-6">
        {/* Crystal-clear Smart Natural-Language Paste Callout */}
        <div className="space-y-2.5">
          <div className="rounded-2xl border border-orange-200/70 bg-gradient-to-r from-orange-50/90 via-amber-50/60 to-white px-4 py-3 dark:border-orange-500/30 dark:from-orange-500/15 dark:via-amber-500/5 dark:to-stone-900">
            <div className="flex items-start gap-2.5">
              <span className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-lg bg-orange-600 text-white">
                <IconSparkles size={13} />
              </span>
              <div className="min-w-0 flex-1">
                <p className="text-xs font-bold text-stone-900">{t('compose.smartBannerTitle')}</p>
                <p className="mt-0.5 text-xs leading-relaxed text-stone-600">
                  {t('compose.smartBannerDesc')}
                </p>
                <div className="mt-2 flex flex-wrap gap-1.5 text-[11px] font-semibold">
                  <span className="inline-flex items-center gap-1 rounded-full bg-white px-2 py-0.5 text-orange-700 ring-1 ring-orange-200/70">
                    <IconClock size={11} />
                    {t('compose.smartTagTime')}
                  </span>
                  <span className="inline-flex items-center gap-1 rounded-full bg-white px-2 py-0.5 text-orange-700 ring-1 ring-orange-200/70">
                    <IconMapPin size={11} />
                    {t('compose.smartTagPlace')}
                  </span>
                  <span className="inline-flex items-center gap-1 rounded-full bg-white px-2 py-0.5 text-orange-700 ring-1 ring-orange-200/70">
                    <IconStore size={11} />
                    {t('compose.smartTagStore')}
                  </span>
                  <span className="inline-flex items-center gap-1 rounded-full bg-white px-2 py-0.5 text-orange-700 ring-1 ring-orange-200/70">
                    <IconDollar size={11} />
                    {t('compose.smartTagItems')}
                  </span>
                </div>
              </div>
            </div>
          </div>

          <div className="relative">
            <textarea
              value={body}
              required
              minLength={5}
              maxLength={500}
              rows={4}
              onChange={(e) => {
                setBody(e.target.value)
                scheduleParse(e.target.value)
              }}
              placeholder={
                kind === 'offer'
                  ? t('compose.bodyPlaceholderOffer')
                  : t('compose.bodyPlaceholderRequest')
              }
              className="w-full resize-y rounded-2xl border border-stone-300 bg-white px-4 py-3 text-base sm:text-[15px] leading-relaxed text-stone-900 placeholder:text-stone-400 focus:border-orange-500 focus:outline-none focus:ring-2 focus:ring-orange-500/20"
            />
            <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-[11px] text-stone-400">{t('compose.tryExampleLabel')}</span>
                <button
                  type="button"
                  onClick={() => applyExample('offer')}
                  className="cursor-pointer rounded-full border border-stone-200 bg-stone-50 px-2.5 py-0.5 text-[11px] font-semibold text-stone-600 transition hover:border-orange-300 hover:bg-orange-50 hover:text-orange-700"
                >
                  {t('compose.tryExampleOffer')}
                </button>
                <button
                  type="button"
                  onClick={() => applyExample('request')}
                  className="cursor-pointer rounded-full border border-stone-200 bg-stone-50 px-2.5 py-0.5 text-[11px] font-semibold text-stone-600 transition hover:border-sky-300 hover:bg-sky-50 hover:text-sky-700"
                >
                  {t('compose.tryExampleRequest')}
                </button>
              </div>
              <div className="flex items-center gap-2">
                {body.trim().length >= 5 && (
                  <button
                    type="button"
                    disabled={aiBusy}
                    onClick={() => void runParseNow(body)}
                    className="inline-flex cursor-pointer items-center gap-1 rounded-full bg-orange-50 px-2.5 py-0.5 text-[11px] font-bold text-orange-700 transition hover:bg-orange-100 disabled:opacity-50"
                  >
                    <IconSparkles size={11} />
                    {aiBusy ? t('compose.aiParsing') : t('compose.aiParseNow')}
                  </button>
                )}
                <span className="text-[11px] text-stone-400 tabular-nums">{body.length}/500</span>
              </div>
            </div>
          </div>

          {/* Live AI Extracted Summary Chips */}
          {hasAnyAi && (
            <div className="animate-fw-fade-up rounded-2xl border border-stone-200/80 bg-stone-50/90 p-3.5 text-xs">
              <div className="flex items-center gap-1.5 font-bold text-stone-700">
                <IconSparkles size={14} className={aiBusy ? 'animate-spin text-orange-500' : 'text-orange-600'} />
                <span>{aiBusy ? t('compose.aiParsing') : t('compose.aiHint')}</span>
              </div>

              {/* Auto-filled structured badges */}
              <div className="mt-2.5 flex flex-wrap gap-1.5">
                {aiStore && (
                  <span className="inline-flex items-center gap-1 rounded-full bg-stone-900 px-2.5 py-1 font-semibold text-white">
                    <IconStore size={12} />
                    {aiStore.canonical_name}
                    <button
                      type="button"
                      onClick={() => {
                        setAiStore(null)
                        setStoreSavedMenu(null)
                      }}
                      className="ml-0.5 cursor-pointer text-stone-400 hover:text-white"
                      aria-label="Remove store"
                    >
                      <IconX size={11} />
                    </button>
                  </span>
                )}
                {aiDraftMeta?.cutoffAt && (
                  <span className="inline-flex items-center gap-1 rounded-full bg-orange-100 px-2.5 py-1 font-semibold text-orange-800 tabular-nums">
                    <IconClock size={12} />
                    {t('cutoffLabel')} {formatClock(aiDraftMeta.cutoffAt, i18n.language)}
                  </span>
                )}
                {aiDraftMeta?.runAt && (
                  <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2.5 py-1 font-semibold text-amber-800 tabular-nums">
                    <IconClock size={12} />
                    {t('meetLabel', { time: formatClock(aiDraftMeta.runAt, i18n.language) })}
                  </span>
                )}
                {aiDraftMeta?.area && (
                  <span className="inline-flex items-center gap-1 rounded-full bg-sky-100 px-2.5 py-1 font-semibold text-sky-800">
                    <IconMapPin size={12} />
                    {aiDraftMeta.area}
                  </span>
                )}
                {aiDraftMeta?.feeOffered != null && (
                  <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100 px-2.5 py-1 font-semibold text-emerald-800 tabular-nums">
                    <IconDollar size={12} />
                    NT${aiDraftMeta.feeOffered}
                  </span>
                )}
                {aiDraftMeta?.capacity != null && (
                  <span className="inline-flex items-center gap-1 rounded-full bg-indigo-100 px-2.5 py-1 font-semibold text-indigo-800 tabular-nums">
                    <IconUsers size={12} />
                    {t('compose.capacityChip', { count: aiDraftMeta.capacity })}
                  </span>
                )}
              </div>
            </div>
          )}

          {/* Author's own personal order items — ALWAYS visible & manually editable! */}
          <div className="rounded-2xl border border-stone-200/80 bg-stone-50/70 p-3.5 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="font-bold text-stone-800">
                {kind === 'offer' ? t('compose.myItemsLabelOffer') : t('compose.myItemsLabelRequest')}
              </p>
              {aiItems.length > 0 && (
                <button
                  type="button"
                  onClick={() => setAiItems([])}
                  className="cursor-pointer text-[11px] font-semibold text-stone-400 hover:text-red-600"
                >
                  {t('postEdit.clearMyItems')}
                </button>
              )}
            </div>
            <p className="mt-0.5 text-[11px] text-stone-500">{t('compose.myItemsManualHint')}</p>

            {aiItems.length > 0 && (
              <ul className="mt-2 space-y-1.5">
                {aiItems.map((item, i) => (
                  <li
                    key={`${item.name}-${i}`}
                    className="flex items-center gap-2 rounded-xl border border-stone-200 bg-white px-2.5 py-1.5 shadow-2xs"
                  >
                    <div className="min-w-0 flex-1">
                      <span className="block truncate font-semibold text-stone-900">
                        {item.name}
                      </span>
                      {item.note && (
                        <span className="block truncate text-[11px] text-stone-400">
                          {item.note}
                        </span>
                      )}
                    </div>
                    <div className="flex shrink-0 items-center gap-1 rounded-lg border border-stone-200 px-1 py-0.5">
                      <button
                        type="button"
                        onClick={() =>
                          setAiItems((prev) =>
                            prev.map((x, idx) =>
                              idx === i ? { ...x, qty: Math.max(1, x.qty - 1) } : x,
                            ),
                          )
                        }
                        className="cursor-pointer p-0.5 text-stone-500 hover:text-stone-900"
                        aria-label="Decrease"
                      >
                        <IconMinus size={11} />
                      </button>
                      <span className="w-5 text-center font-bold tabular-nums">×{item.qty}</span>
                      <button
                        type="button"
                        onClick={() =>
                          setAiItems((prev) =>
                            prev.map((x, idx) =>
                              idx === i ? { ...x, qty: Math.min(20, x.qty + 1) } : x,
                            ),
                          )
                        }
                        className="cursor-pointer p-0.5 text-stone-500 hover:text-stone-900"
                        aria-label="Increase"
                      >
                        <IconPlus size={11} />
                      </button>
                    </div>
                    <button
                      type="button"
                      onClick={() => setAiItems(aiItems.filter((_, j) => j !== i))}
                      className="cursor-pointer text-stone-400 hover:text-red-600"
                      aria-label="Remove item"
                    >
                      <IconX size={12} />
                    </button>
                  </li>
                ))}
              </ul>
            )}

            <div className="mt-2.5 grid grid-cols-1 gap-1.5 sm:grid-cols-[1fr_auto_auto]">
              <input
                value={newOwnName}
                onChange={(e) => setNewOwnName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault()
                    addOwnItemManually()
                  }
                }}
                maxLength={200}
                placeholder={t('compose.addItem')}
                className="rounded-xl border border-stone-200 bg-white px-2.5 py-1.5 text-xs placeholder:text-stone-400 focus:border-orange-500 focus:outline-none"
              />
              <div className="flex items-center gap-1.5">
                <div className="flex items-center rounded-xl border border-stone-200 bg-white px-1 py-0.5">
                  <button
                    type="button"
                    onClick={() => setNewOwnQty((q) => Math.max(1, q - 1))}
                    className="flex h-6 w-6 cursor-pointer items-center justify-center rounded text-stone-500 hover:bg-stone-100"
                    aria-label="Decrease"
                  >
                    <IconMinus size={11} />
                  </button>
                  <span className="w-6 text-center text-xs font-bold tabular-nums">×{newOwnQty}</span>
                  <button
                    type="button"
                    onClick={() => setNewOwnQty((q) => Math.min(20, q + 1))}
                    className="flex h-6 w-6 cursor-pointer items-center justify-center rounded text-stone-500 hover:bg-stone-100"
                    aria-label="Increase"
                  >
                    <IconPlus size={11} />
                  </button>
                </div>
                <input
                  type="number"
                  min={0}
                  max={10000}
                  value={newOwnPrice}
                  onChange={(e) => setNewOwnPrice(e.target.value)}
                  placeholder={t('compose.addMenuPricePlaceholder')}
                  className="w-20 rounded-xl border border-stone-200 bg-white px-2 py-1.5 text-xs placeholder:text-stone-400 focus:border-orange-500 focus:outline-none"
                />
              </div>
              <button
                type="button"
                onClick={addOwnItemManually}
                disabled={!newOwnName.trim()}
                className="inline-flex cursor-pointer items-center justify-center gap-1 rounded-xl bg-stone-900 px-3 py-1.5 text-xs font-bold text-white transition hover:bg-stone-800 disabled:opacity-40"
              >
                <IconPlus size={12} />
                {t('compose.addMenuBtn')}
              </button>
            </div>
            {newOwnName.trim() && (
              <input
                value={newOwnNote}
                onChange={(e) => setNewOwnNote(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault()
                    addOwnItemManually()
                  }
                }}
                maxLength={120}
                placeholder={t('postPage.notePlaceholder')}
                className="mt-1.5 w-full rounded-xl border border-stone-200 bg-white px-2.5 py-1.5 text-xs placeholder:text-stone-400 focus:border-orange-500 focus:outline-none"
              />
            )}
          </div>

          {/* Dedicated Reference Menu Card (Original Menu Photos + OCR Items + Manual Items) */}
          {(menuItems.length > 0 || menuImages.length > 0) && (
            <div className="animate-fw-fade-up rounded-2xl border border-amber-200/90 bg-amber-50/40 p-3.5 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 font-bold text-amber-950">
                  <IconBookOpen size={14} className="text-orange-600" />
                  <span>{t('compose.menuSectionTitle', { count: menuItems.length })}</span>
                  {menuImages.length > 0 && (
                    <span className="inline-flex items-center gap-1 rounded-full bg-white px-2 py-0.5 text-[10px] font-bold text-amber-900 ring-1 ring-amber-200/80">
                      <IconImage size={11} />
                      {t('menu.photoCountBadge', { count: menuImages.length })}
                    </span>
                  )}
                </div>
                {menuItems.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setMenuItems([])}
                    className="cursor-pointer text-[11px] font-semibold text-stone-500 hover:text-red-600"
                  >
                    {t('compose.clearMenu')}
                  </button>
                )}
              </div>
              <p className="mt-1 text-[11px] leading-relaxed text-amber-900/80">
                {t('compose.menuSectionHint')}
              </p>

              {/* Original uploaded menu photo thumbnails */}
              {menuImages.length > 0 && (
                <div className="mt-2.5 flex flex-wrap gap-2">
                  {menuImages.map((img, i) => (
                    <div
                      key={img.r2_key}
                      className="group relative h-20 w-20 overflow-hidden rounded-xl border border-amber-200 bg-white shadow-2xs"
                    >
                      <img
                        src={img.url}
                        alt={t('menu.originalPhotoAlt', { n: i + 1 })}
                        onClick={() => setLightboxIdx(i)}
                        className="h-full w-full cursor-zoom-in object-cover transition group-hover:scale-105"
                      />
                      <button
                        type="button"
                        onClick={() => setMenuImages((prev) => prev.filter((_, j) => j !== i))}
                        aria-label="Remove photo"
                        className="absolute right-1 top-1 flex h-5 w-5 cursor-pointer items-center justify-center rounded-full bg-black/65 text-white hover:bg-red-600"
                      >
                        <IconX size={11} />
                      </button>
                    </div>
                  ))}
                </div>
              )}

              {menuItems.length > 0 && (
              <ul className="mt-2.5 grid max-h-56 grid-cols-1 gap-1.5 overflow-y-auto pr-0.5 sm:grid-cols-2">
                {menuItems.map((m, idx) => (
                  <li
                    key={`${m.name}-${idx}`}
                    className="flex items-center gap-1.5 rounded-xl border border-amber-200/70 bg-white px-2.5 py-1.5"
                  >
                    <span className="min-w-0 flex-1 truncate font-semibold text-stone-800">
                      {m.name}
                    </span>
                    {m.price != null && (
                      <span className="shrink-0 font-bold text-orange-700 tabular-nums">
                        NT${m.price}
                      </span>
                    )}
                    <button
                      type="button"
                      onClick={() => addMenuDishToMyOrder(m)}
                      title={t('compose.pickForMyself')}
                      className="shrink-0 cursor-pointer rounded-lg bg-orange-50 px-1.5 py-0.5 text-[10px] font-bold text-orange-700 hover:bg-orange-100"
                    >
                      {t('compose.pickForMyselfShort')}
                    </button>
                    <button
                      type="button"
                      onClick={() => setMenuItems(menuItems.filter((_, j) => j !== idx))}
                      className="shrink-0 cursor-pointer text-stone-400 hover:text-red-600"
                      aria-label="Remove menu item"
                    >
                      <IconX size={12} />
                    </button>
                  </li>
                ))}
              </ul>
              )}

              <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                <input
                  value={newMenuName}
                  onChange={(e) => setNewMenuName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault()
                      addMenuItemManually()
                    }
                  }}
                  placeholder={t('compose.addMenuNamePlaceholder')}
                  className="min-w-32 flex-1 rounded-xl border border-stone-200 bg-white px-2.5 py-1.5 text-xs focus:border-orange-500 focus:outline-none"
                />
                <input
                  type="number"
                  min={0}
                  max={10000}
                  value={newMenuPrice}
                  onChange={(e) => setNewMenuPrice(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault()
                      addMenuItemManually()
                    }
                  }}
                  placeholder={t('compose.addMenuPricePlaceholder')}
                  className="w-24 rounded-xl border border-stone-200 bg-white px-2.5 py-1.5 text-xs focus:border-orange-500 focus:outline-none"
                />
                <button
                  type="button"
                  onClick={addMenuItemManually}
                  className="shrink-0 cursor-pointer whitespace-nowrap rounded-xl bg-stone-900 px-3 py-1.5 text-xs font-bold text-white hover:bg-stone-800"
                >
                  {t('compose.addMenuBtn')}
                </button>
              </div>

              {aiStore && menuItems.length > 0 && !menuItemsEqual(menuItems, storeSavedMenu) && (
                <label className="mt-2.5 flex cursor-pointer items-center gap-2 text-xs text-stone-600">
                  <input
                    type="checkbox"
                    checked={syncMenu}
                    onChange={(e) => setSyncMenu(e.target.checked)}
                    className="accent-orange-600"
                  />
                  {t('compose.syncMenuLabel')}
                </label>
              )}
            </div>
          )}

          {/* Store Search Combobox: type store name -> auto Google Maps link + clickable shared menu */}
          <div ref={storeBoxRef} className="relative space-y-2">
            <div className="relative">
              <IconSearch
                size={14}
                className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-orange-500"
              />
              <input
                value={storeQuery}
                onFocus={() => {
                  setStoreDropdownOpen(true)
                  fetchStoreSuggestions(storeQuery)
                }}
                onChange={(e) => {
                  const val = e.target.value
                  setStoreQuery(val)
                  setStoreDropdownOpen(true)
                  if (!val.trim()) {
                    setAiStore(null)
                    setStoreMapsPreview(null)
                    setStoreSavedMenu(null)
                  }
                  fetchStoreSuggestions(val)
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && storeQuery.trim()) {
                    e.preventDefault()
                    const exact = storeResults.find(
                      (s) => s.canonical_name.toLowerCase() === storeQuery.trim().toLowerCase(),
                    )
                    if (exact) selectStoreItem(exact)
                    else void lookupTypedStore(storeQuery)
                  }
                }}
                maxLength={80}
                placeholder={t('compose.storeSearchPlaceholder')}
                className="w-full rounded-xl border border-stone-200 bg-stone-50/70 py-2.5 pl-8 pr-8 text-base sm:text-xs font-medium text-stone-900 placeholder:text-stone-400 focus:border-orange-500 focus:bg-white focus:outline-none focus:ring-2 focus:ring-orange-500/15"
              />
              {(storeQuery || aiStore) && (
                <button
                  type="button"
                  onClick={() => {
                    setStoreQuery('')
                    setAiStore(null)
                    setStoreMapsPreview(null)
                    setStoreSavedMenu(null)
                    setStoreDropdownOpen(false)
                  }}
                  aria-label="Clear store"
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 cursor-pointer text-stone-400 hover:text-stone-700"
                >
                  <IconX size={13} />
                </button>
              )}

              {storeDropdownOpen && (
                <div className="absolute inset-x-0 top-full z-20 mt-1.5 overflow-hidden rounded-2xl border border-stone-200 bg-white shadow-lg dark:border-stone-700 dark:bg-stone-900">
                  {storeResults.length > 0 && (
                    <ul className="max-h-52 divide-y divide-stone-100 overflow-y-auto dark:divide-stone-800">
                      {storeResults.map((s) => (
                        <li key={s.id}>
                          <button
                            type="button"
                            onClick={() => selectStoreItem(s)}
                            className="flex w-full cursor-pointer items-center justify-between gap-2 px-3 py-2.5 text-left text-xs transition hover:bg-orange-50/70 dark:hover:bg-stone-800"
                          >
                            <span className="flex min-w-0 items-center gap-1.5 font-bold text-stone-900 dark:text-stone-100">
                              <IconStore size={13} className="shrink-0 text-orange-500" />
                              <span className="truncate">{s.canonical_name}</span>
                            </span>
                            <span className="flex shrink-0 items-center gap-1.5">
                              {s.menu_count > 0 && (
                                <span className="rounded-full bg-amber-50 px-2 py-0.5 text-[10.5px] font-bold text-amber-800 dark:bg-amber-500/15 dark:text-amber-300">
                                  {t('compose.storeMenuCount', { count: s.menu_count })}
                                </span>
                              )}
                              <span className="rounded-full bg-sky-50 px-2 py-0.5 text-[10.5px] font-semibold text-sky-700 dark:bg-sky-500/15 dark:text-sky-300">
                                {t('compose.storeMapsReady')}
                              </span>
                            </span>
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                  {storeQuery.trim().length > 0 &&
                    !storeResults.some(
                      (s) => s.canonical_name.toLowerCase() === storeQuery.trim().toLowerCase(),
                    ) && (
                      <button
                        type="button"
                        onClick={() => void lookupTypedStore(storeQuery)}
                        className="flex w-full cursor-pointer items-center gap-1.5 border-t border-stone-100 bg-stone-50/80 px-3 py-2.5 text-left text-xs font-bold text-orange-700 hover:bg-orange-50 dark:border-stone-800 dark:bg-stone-800/80 dark:text-orange-300"
                      >
                        <IconMapPin size={13} className="shrink-0" />
                        <span className="truncate">
                          {t('compose.storeCreateAndLookup', { name: storeQuery.trim() })}
                        </span>
                      </button>
                    )}
                </div>
              )}
            </div>

            {storeLookupBusy && (
              <p className="text-[11px] font-medium text-stone-500">{t('compose.storeLookupBusy')}</p>
            )}

            {aiStore && storeMapsPreview && (
              <div className="flex flex-wrap items-center gap-2 rounded-xl border border-stone-200/80 bg-stone-50/70 px-3 py-2 text-xs">
                <span className="inline-flex items-center gap-1 font-bold text-stone-900">
                  <IconStore size={13} className="text-orange-600" />
                  {aiStore.canonical_name}
                </span>
                <a
                  href={storeMapsPreview}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 rounded-full bg-sky-50 px-2.5 py-0.5 text-[11px] font-bold text-sky-700 hover:bg-sky-100 dark:bg-sky-500/15 dark:text-sky-300"
                >
                  <IconMapPin size={11} />
                  Google Maps
                  <IconExternalLink size={10} />
                </a>
                {menuItems.length > 0 && (
                  <span className="rounded-full bg-amber-50 px-2 py-0.5 text-[11px] font-bold text-amber-800 dark:bg-amber-500/15 dark:text-amber-300">
                    {t('compose.storeMenuCount', { count: menuItems.length })}
                  </span>
                )}
              </div>
            )}
          </div>

          {/* Quick enrichment toolbar: Original Menu Photo + OCR + Menu URL + Maps Link */}
          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-stone-200 bg-stone-50/80 px-3 py-2 text-xs font-semibold text-stone-700 transition hover:border-orange-300 hover:bg-orange-50/60">
                <IconCamera size={14} className="text-orange-600" />
                {ocrBusy ? t('compose.ocrBusy') : t('compose.ocrButton')}
                <input
                  type="file"
                  accept={MENU_IMAGE_ACCEPT}
                  className="hidden"
                  onChange={(e) => {
                    const f = e.target.files?.[0]
                    if (f) void handleOcrFile(f)
                    e.target.value = ''
                  }}
                />
              </label>

              <div className="relative min-w-0 flex-1 basis-full sm:basis-48">
                <IconGlobe
                  size={14}
                  className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-orange-500"
                />
                <input
                  type="url"
                  value={menuUrl}
                  onChange={(e) => setMenuUrl(e.target.value)}
                  maxLength={500}
                  placeholder={t('menu.menuUrlPlaceholder')}
                  className="w-full min-w-0 rounded-xl border border-stone-200 bg-stone-50/70 py-2 pl-8 pr-3 text-base sm:text-xs text-stone-800 placeholder:text-stone-400 focus:border-orange-500 focus:bg-white focus:outline-none"
                />
              </div>
            </div>

            <div className="relative">
              <IconLink
                size={14}
                className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-stone-400"
              />
              <input
                type="url"
                value={mapsUrl}
                onChange={(e) => {
                  setMapsUrl(e.target.value)
                  scheduleLinkResolve(e.target.value)
                }}
                placeholder={t('compose.mapsLinkPlaceholder')}
                className="w-full rounded-xl border border-stone-200 bg-stone-50/70 py-2 pl-8 pr-3 text-base sm:text-xs text-stone-800 placeholder:text-stone-400 focus:border-orange-500 focus:bg-white focus:outline-none"
              />
            </div>

            {uploadError && (
              <p role="alert" className="text-xs font-medium text-red-700">
                {uploadError}
              </p>
            )}
          </div>

          <ImageLightbox
            images={menuImages}
            index={lightboxIdx}
            onClose={() => setLightboxIdx(null)}
            onChangeIndex={setLightboxIdx}
          />
        </div>

        {/* Core Structured Fields (auto-populated by AI, always tweakable) */}
        <div className="grid grid-cols-1 gap-3.5 rounded-2xl border border-stone-200/70 bg-stone-50/50 p-4 sm:grid-cols-2">
          {/* Cutoff time + quick presets */}
          <div className="min-w-0 sm:col-span-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label className="text-xs font-bold text-stone-700">
                {t('compose.cutoffLabel')}
              </label>
              <div className="flex flex-wrap gap-1">
                {[
                  { label: '+30m', val: () => presetCutoff(30) },
                  { label: '+1h', val: () => presetCutoff(60) },
                  { label: '12:00', val: () => presetCutoff(undefined, 12) },
                  { label: '18:00', val: () => presetCutoff(undefined, 18) },
                ].map((p) => (
                  <button
                    key={p.label}
                    type="button"
                    onClick={() => {
                      cutoffTouched.current = true
                      setCutoffAt(p.val())
                    }}
                    className="cursor-pointer rounded-full border border-stone-200 bg-white px-2.5 py-0.5 text-[11px] font-semibold text-stone-600 transition hover:border-orange-300 hover:bg-orange-50 hover:text-orange-700"
                  >
                    {p.label}
                  </button>
                ))}
              </div>
            </div>
            <input
              type="datetime-local"
              value={cutoffAt}
              required={kind === 'offer'}
              onChange={(e) => {
                cutoffTouched.current = true
                setCutoffAt(e.target.value)
              }}
              className="mt-1.5 block w-full min-w-0 max-w-full rounded-xl border border-stone-300 bg-white px-3 py-2 text-sm text-stone-900 focus:border-orange-500 focus:outline-none focus:ring-2 focus:ring-orange-500/20"
            />
          </div>

          {/* Estimated pickup / handover time (optional) */}
          <div className="min-w-0 sm:col-span-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label className="text-xs font-bold text-stone-700">
                {t('compose.pickupAtLabel')}
              </label>
              <div className="flex flex-wrap gap-1">
                {[
                  {
                    label: t('compose.pickupAfterCutoff30'),
                    val: () => {
                      const base = cutoffAt ? new Date(cutoffAt).getTime() : Date.now()
                      return toLocalInputValue(new Date((Number.isFinite(base) ? base : Date.now()) + 30 * 60_000))
                    },
                  },
                  {
                    label: t('compose.pickupAfterCutoff60'),
                    val: () => {
                      const base = cutoffAt ? new Date(cutoffAt).getTime() : Date.now()
                      return toLocalInputValue(new Date((Number.isFinite(base) ? base : Date.now()) + 60 * 60_000))
                    },
                  },
                  { label: '12:30', val: () => { const d = new Date(); d.setHours(12, 30, 0, 0); if (d.getTime() <= Date.now()) d.setDate(d.getDate() + 1); return toLocalInputValue(d) } },
                  { label: '18:30', val: () => { const d = new Date(); d.setHours(18, 30, 0, 0); if (d.getTime() <= Date.now()) d.setDate(d.getDate() + 1); return toLocalInputValue(d) } },
                ].map((p) => (
                  <button
                    key={p.label}
                    type="button"
                    onClick={() => {
                      pickupTouched.current = true
                      setPickupAt(p.val())
                    }}
                    className="cursor-pointer rounded-full border border-stone-200 bg-white px-2.5 py-0.5 text-[11px] font-semibold text-stone-600 transition hover:border-orange-300 hover:bg-orange-50 hover:text-orange-700"
                  >
                    {p.label}
                  </button>
                ))}
              </div>
            </div>
            <input
              type="datetime-local"
              value={pickupAt}
              onChange={(e) => {
                pickupTouched.current = true
                setPickupAt(e.target.value)
              }}
              className="mt-1.5 block w-full min-w-0 max-w-full rounded-xl border border-stone-300 bg-white px-3 py-2 text-sm text-stone-900 focus:border-orange-500 focus:outline-none focus:ring-2 focus:ring-orange-500/20"
            />
            <p className="mt-1 text-[11px] text-stone-400">{t('compose.pickupAtHint')}</p>
          </div>

          {/* Preset Area / Campus Zone Picker (prevents store-name pollution) */}
          <div className="min-w-0 sm:col-span-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-bold text-stone-700">{t('compose.areaLabel')}</span>
              {primarySchool && (
                <div className="inline-flex rounded-full border border-stone-200 bg-white p-0.5 text-[11px] font-bold">
                  <button
                    type="button"
                    onClick={() => {
                      setScope('school')
                      setCustomAreaOpen(false)
                      if (area && !isCampusAreaPreset(area)) setArea('')
                    }}
                    className={`cursor-pointer rounded-full px-2.5 py-0.5 transition ${
                      scope === 'school'
                        ? 'bg-stone-900 text-white'
                        : 'text-stone-500 hover:text-stone-800'
                    }`}
                  >
                    {primarySchool.name}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setScope('open')
                      if (area && isCampusAreaPreset(area)) setArea('暨大周邊')
                    }}
                    className={`cursor-pointer rounded-full px-2.5 py-0.5 transition ${
                      scope === 'open'
                        ? 'bg-orange-600 text-white'
                        : 'text-stone-500 hover:text-stone-800'
                    }`}
                  >
                    {t('compose.scopeOpen')}
                  </button>
                </div>
              )}
            </div>

            <div className="mt-2 flex flex-wrap gap-1.5">
              {(scope === 'school'
                ? [...CAMPUS_AREA_PRESETS]
                : [
                    ...new Set([
                      ...OPEN_AREA_PRESETS,
                      ...suggestedAreas.filter((a) => !isCampusAreaPreset(a)),
                    ]),
                  ]
              ).map((preset) => {
                const active = area === preset
                return (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => {
                      areaTouched.current = true
                      setArea(active ? '' : preset)
                      if (!active) setCustomAreaOpen(false)
                    }}
                    className={`inline-flex min-h-9 cursor-pointer items-center gap-1 rounded-full px-3 py-1 text-xs font-semibold transition active:scale-95 ${
                      active
                        ? 'bg-stone-900 font-bold text-white shadow-xs dark:bg-stone-100 dark:text-stone-900'
                        : 'border border-stone-200 bg-white text-stone-700 hover:border-orange-300 hover:bg-orange-50/70 hover:text-orange-800 dark:border-stone-700 dark:bg-stone-800 dark:text-stone-200'
                    }`}
                  >
                    <IconMapPin size={11} className={active ? 'text-orange-400' : 'text-stone-400'} />
                    {preset}
                  </button>
                )
              })}

              {scope === 'open' && (
                <button
                  type="button"
                  onClick={() => setCustomAreaOpen((v) => !v)}
                  className={`inline-flex min-h-9 cursor-pointer items-center gap-1 rounded-full border border-dashed px-3 py-1 text-xs font-semibold transition ${
                    customAreaOpen || (area && !(OPEN_AREA_PRESETS as readonly string[]).includes(area))
                      ? 'border-orange-400 bg-orange-50 text-orange-800'
                      : 'border-stone-300 bg-white text-stone-500 hover:border-stone-400 hover:text-stone-800'
                  }`}
                >
                  <IconPlus size={11} />
                  {t('compose.areaCustomBtn')}
                </button>
              )}
            </div>

            {scope === 'open' && (customAreaOpen || (area !== '' && !(OPEN_AREA_PRESETS as readonly string[]).includes(area) && !suggestedAreas.includes(area))) && (
              <input
                value={area}
                maxLength={20}
                onChange={(e) => {
                  areaTouched.current = true
                  setArea(e.target.value)
                }}
                placeholder={t('compose.areaPlaceholder')}
                className="mt-2 w-full rounded-xl border border-stone-300 bg-white px-3 py-2 text-base sm:text-sm text-stone-900 focus:border-orange-500 focus:outline-none focus:ring-2 focus:ring-orange-500/20"
              />
            )}

            <p className="mt-1.5 text-[11px] text-stone-400">
              {scope === 'school' ? t('compose.areaCampusHint') : t('compose.areaOpenHint')}
            </p>
          </div>

          {/* Errand fee (both offer & request, default 0) */}
          <div className="block min-w-0">
            <div className="flex flex-wrap items-center justify-between gap-1.5">
              <label htmlFor="compose-fee-input" className="text-xs font-bold text-stone-700">
                {t('compose.feeLabel')}
              </label>
              <div className="flex gap-1">
                {[0, 15, 30].map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => {
                      feeTouched.current = true
                      setFee(String(preset))
                    }}
                    className={`cursor-pointer rounded-full border px-2 py-0.5 text-[11px] font-semibold tabular-nums transition ${
                      fee === String(preset)
                        ? 'border-orange-400 bg-orange-50 text-orange-700'
                        : 'border-stone-200 bg-white text-stone-600 hover:border-orange-300 hover:bg-orange-50 hover:text-orange-700'
                    }`}
                  >
                    ${preset}
                  </button>
                ))}
              </div>
            </div>
            <input
              id="compose-fee-input"
              type="number"
              min={0}
              max={500}
              value={fee}
              onChange={(e) => {
                feeTouched.current = true
                setFee(e.target.value)
              }}
              placeholder="0"
              title={t('compose.feeHint')}
              className="mt-1.5 w-full rounded-xl border border-stone-300 bg-white px-3 py-2 text-sm text-stone-900 tabular-nums focus:border-orange-500 focus:outline-none focus:ring-2 focus:ring-orange-500/20"
            />
          </div>

          {/* Offer capacity */}
          {kind === 'offer' && (
            <label className="block min-w-0">
              <span className="text-xs font-bold text-stone-700">{t('compose.capacityLabel')}</span>
              <input
                type="number"
                min={1}
                max={50}
                value={capacity}
                onChange={(e) => {
                  capTouched.current = true
                  setCapacity(e.target.value)
                }}
                placeholder={t('compose.capacityPlaceholder')}
                title={t('compose.capacityHint')}
                className="mt-1.5 w-full rounded-xl border border-stone-300 bg-white px-3 py-2 text-sm text-stone-900 focus:border-orange-500 focus:outline-none focus:ring-2 focus:ring-orange-500/20"
              />
            </label>
          )}
        </div>

        {/* Progressive disclosure: Optional extra settings */}
        <div>
          <button
            type="button"
            onClick={() => setShowMoreOptions((v) => !v)}
            className="inline-flex cursor-pointer items-center gap-1.5 text-xs font-semibold text-stone-500 hover:text-stone-800"
          >
            <IconChevronDown
              size={14}
              className={`transition-transform ${showMoreOptions ? 'rotate-180' : ''}`}
            />
            {t('compose.moreOptions')}
          </button>

          {showMoreOptions && (
            <div className="mt-3 grid grid-cols-1 gap-3.5 rounded-2xl border border-stone-200/70 bg-stone-50/40 p-4 sm:grid-cols-2">
              <label className="block min-w-0">
                <span className="text-xs font-bold text-stone-700">{t('compose.meetLabel')}</span>
                <input
                  type="datetime-local"
                  value={meetAt}
                  onChange={(e) => {
                    meetTouched.current = true
                    setMeetAt(e.target.value)
                  }}
                  className="mt-1.5 block w-full min-w-0 max-w-full rounded-xl border border-stone-300 bg-white px-3 py-2 text-sm"
                />
              </label>

              {pickupPoints.length > 0 && (
                <label className="block">
                  <span className="text-xs font-bold text-stone-700">{t('compose.pickupLabel')}</span>
                  <select
                    value={pickupPointId}
                    onChange={(e) => {
                      setPickupPointId(e.target.value)
                      const pp = pickupPoints.find((x) => x.id === e.target.value)
                      if (pp?.area) {
                        areaTouched.current = true
                        setArea(pp.area)
                      }
                    }}
                    className="mt-1.5 w-full rounded-xl border border-stone-300 bg-white px-3 py-2 text-sm"
                  >
                    <option value="">{t('compose.pickupNone')}</option>
                    {pickupPoints
                      .filter((pp) => !pp.archived_at)
                      .map((pp) => (
                        <option key={pp.id} value={pp.id}>
                          {pp.name}
                          {pp.area ? `（${pp.area}）` : ''}
                        </option>
                      ))}
                  </select>
                </label>
              )}

              {primarySchool ? (
                <label className="block">
                  <span className="text-xs font-bold text-stone-700">{t('compose.scopeLabel')}</span>
                  <select
                    value={scope}
                    onChange={(e) => setScope(e.target.value as 'school' | 'open')}
                    className="mt-1.5 w-full rounded-xl border border-stone-300 bg-white px-3 py-2 text-sm"
                  >
                    <option value="school">
                      {t('compose.scopeSchool', { school: primarySchool.name })}
                    </option>
                    <option value="open">{t('compose.scopeOpen')}</option>
                  </select>
                </label>
              ) : (
                <p className="flex items-center text-xs text-stone-400">{t('compose.visitorNote')}</p>
              )}

              <label className="block">
                <span className="text-xs font-bold text-stone-700">{t('filter.community')}</span>
                <select
                  value={labId ?? ''}
                  onChange={(e) => setLabOverride(e.target.value)}
                  className="mt-1.5 w-full rounded-xl border border-stone-300 bg-white px-3 py-2 text-sm"
                >
                  <option value="">{t('filter.noCommunity')}</option>
                  {labs.map((lab) => (
                    <option key={lab.id} value={lab.id}>
                      {lab.name}
                    </option>
                  ))}
                </select>
              </label>
            </div>
          )}
        </div>

        {/* Submit bar */}
        <div className="flex flex-col gap-3 border-t border-stone-100 pt-4 sm:flex-row sm:items-center sm:justify-between">
          <p className="text-xs text-stone-400">
            {t('compose.termsBefore')}{' '}
            <Link to="/terms" className="text-stone-600 underline underline-offset-2 hover:text-stone-900">
              {t('termsLink', { ns: 'common' })}
            </Link>
          </p>
          <button
            type="submit"
            disabled={status === 'posting'}
            className="inline-flex min-h-11 cursor-pointer items-center justify-center gap-2 rounded-2xl bg-gradient-to-r from-orange-600 to-orange-500 px-6 py-3 text-sm font-bold text-white shadow-sm shadow-orange-600/25 transition hover:from-orange-700 hover:to-orange-600 active:scale-[0.98] disabled:opacity-50"
          >
            <IconPlus size={16} />
            {status === 'posting' ? t('compose.posting') : t('compose.submitAndShare')}
          </button>
        </div>

        {error && (
          <p role="alert" className="rounded-xl bg-red-50 px-3.5 py-2.5 text-sm font-medium text-red-700">
            {error}
          </p>
        )}
      </div>
    </form>
  )
}
