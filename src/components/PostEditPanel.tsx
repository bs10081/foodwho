import { useState, type FormEvent } from 'react'
import { useTranslation } from 'react-i18next'

import { api, ApiError } from '../lib/api.ts'
import type { MenuImage, MenuItem, PostDetail } from '../lib/feed-types.ts'
import { MENU_IMAGE_ACCEPT, menuImagePayload, toMenuImage, uploadMenuPhoto } from '../lib/image-upload.ts'
import { useToast } from '../lib/toast-context.ts'
import { ImageLightbox } from './ImageLightbox.tsx'
import {
  IconBookOpen,
  IconCamera,
  IconCheck,
  IconGlobe,
  IconMinus,
  IconPlus,
  IconX,
} from './Icons.tsx'

type OwnItem = { name: string; qty: number; note?: string | null }

function toLocalInput(ms: number | null | undefined): string {
  if (!ms) return ''
  const d = new Date(ms)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
}

function extractPriceFromNote(note?: string | null): number | null {
  if (!note) return null
  const m = note.match(/(\d{1,5})/)
  return m ? Number(m[1]) : null
}

/**
 * Inline Post + Reference Menu + Author's Own Items editor for the post author
 * (supports both offer hosts and request authors via PATCH /api/posts/:id).
 */
export function PostEditPanel({
  detail,
  onCancel,
  onSaved,
}: {
  detail: PostDetail
  onCancel: () => void
  onSaved: () => Promise<void>
}) {
  const { t } = useTranslation('feed')
  const { toast } = useToast()
  const post = detail.post
  const isOffer = post.kind === 'offer'
  const isOpen = post.status === 'open'

  const [body, setBody] = useState(post.body)
  const [cutoffAt, setCutoffAt] = useState(() => toLocalInput(post.cutoff_at))
  const [pickupAt, setPickupAt] = useState(() => toLocalInput(post.pickup_at))
  const [meetAt, setMeetAt] = useState(() => toLocalInput(post.meet_at))
  const [area, setArea] = useState(post.area ?? '')
  const [capacity, setCapacity] = useState(post.capacity != null ? String(post.capacity) : '')
  const [feeOffered, setFeeOffered] = useState(
    post.fee_offered != null ? String(post.fee_offered) : '0',
  )
  const [menuUrl, setMenuUrl] = useState(post.menu_url ?? '')
  const [menuImages, setMenuImages] = useState<MenuImage[]>(() => detail.menu_images ?? [])
  const [lightboxIdx, setLightboxIdx] = useState<number | null>(null)

  const [menuItems, setMenuItems] = useState<MenuItem[]>(() =>
    (detail.menu ?? []).map((m) => ({
      name: m.name,
      price: m.price ?? null,
      note: m.note ?? null,
    })),
  )
  const [myItems, setMyItems] = useState<OwnItem[]>(() =>
    (detail.structured ?? []).map((it) => ({
      name: it.name,
      qty: Math.max(1, it.qty ?? 1),
      note: it.note ?? null,
    })),
  )

  const [newMenuName, setNewMenuName] = useState('')
  const [newMenuPrice, setNewMenuPrice] = useState('')
  const [newOwnName, setNewOwnName] = useState('')
  const [newOwnPrice, setNewOwnPrice] = useState('')
  const [newOwnNote, setNewOwnNote] = useState('')
  const [syncMenu, setSyncMenu] = useState(true)
  const [ocrBusy, setOcrBusy] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function handleOcrFile(file: File) {
    if (menuImages.length >= 5) {
      setError(t('menu.maxImagesHint'))
      return
    }
    setOcrBusy(true)
    setError(null)
    try {
      const r = await uploadMenuPhoto(file, { runOcr: true })
      setMenuImages((prev) => [...prev, toMenuImage(r.image)].slice(0, 5))
      if (r.items && r.items.length > 0) {
        const added: MenuItem[] = r.items.map((it) => ({
          name: it.name.trim(),
          price: it.price ?? extractPriceFromNote(it.note),
          note: null,
        }))
        setMenuItems((prev) => {
          const seen = new Set(prev.map((m) => m.name.trim()))
          return [...prev, ...added.filter((a) => !seen.has(a.name))].slice(0, 100)
        })
      }
    } catch {
      setError(t('menu.uploadFailed'))
    } finally {
      setOcrBusy(false)
    }
  }

  function addMenuRow() {
    const name = newMenuName.trim()
    if (!name) return
    const p = newMenuPrice.trim() !== '' ? Math.max(0, Math.floor(Number(newMenuPrice))) : null
    setMenuItems((prev) => [...prev, { name, price: p != null && !Number.isNaN(p) ? p : null, note: null }])
    setNewMenuName('')
    setNewMenuPrice('')
  }

  function addOwnRow() {
    const name = newOwnName.trim()
    if (!name) return
    const p = newOwnPrice.trim() !== '' ? Math.max(0, Math.floor(Number(newOwnPrice))) : null
    const extra = newOwnNote.trim()
    const note =
      p != null && !Number.isNaN(p)
        ? extra
          ? `NT$${p} · ${extra}`
          : `NT$${p}`
        : extra || null
    setMyItems((prev) => [...prev, { name, qty: 1, note }])
    setNewOwnName('')
    setNewOwnPrice('')
    setNewOwnNote('')
  }

  function moveOwnItemsToMenu() {
    if (myItems.length === 0) return
    const converted: MenuItem[] = myItems.map((it) => ({
      name: it.name.trim(),
      price: extractPriceFromNote(it.note),
      note: it.note && !extractPriceFromNote(it.note) ? it.note : null,
    }))
    setMenuItems((prev) => {
      const existing = new Set(prev.map((m) => m.name.trim()))
      const fresh = converted.filter((c) => !existing.has(c.name))
      return [...prev, ...fresh].slice(0, 100)
    })
    setMyItems([])
    toast(t('postEdit.movedToMenuToast'), 'info')
  }

  async function save(e: FormEvent) {
    e.preventDefault()
    setBusy(true)
    setError(null)
    try {
      const payload: Record<string, unknown> = {
        body: body.trim(),
        area: area.trim() || null,
        meetAt: meetAt ? new Date(meetAt).getTime() : null,
        pickupAt: pickupAt ? new Date(pickupAt).getTime() : null,
        items: myItems.map((it) => ({ name: it.name.trim(), qty: it.qty, note: it.note ?? null })),
        menuItems: menuItems.map((m) => ({
          name: m.name.trim(),
          price: m.price ?? null,
          note: m.note ?? null,
        })),
        menuUrl: menuUrl.trim() || null,
        menuImages: menuImagePayload(menuImages),
        updateMenu: Boolean(post.store_id && menuItems.length > 0 && syncMenu),
      }
      if (isOpen) {
        if (cutoffAt) payload.cutoffAt = new Date(cutoffAt).getTime()
        else if (!isOffer) payload.cutoffAt = null
      }
      if (isOffer) {
        payload.capacity =
          capacity.trim() !== '' ? Math.min(50, Math.max(1, Math.floor(Number(capacity)) || 1)) : null
      }
      if (isOpen) {
        payload.feeOffered =
          feeOffered.trim() !== '' ? Math.min(500, Math.max(0, Math.floor(Number(feeOffered)) || 0)) : 0
      }

      await api(`/api/posts/${post.id}`, { method: 'PATCH', body: payload })
      toast(t('postEdit.savedToast'))
      await onSaved()
    } catch (err) {
      if (err instanceof ApiError && err.code === 'capacity_below_joined') {
        setError(t('postEdit.capacityBelowJoined'))
      } else if (err instanceof ApiError && err.code === 'offer_requires_future_cutoff') {
        setError(t('postEdit.cutoffMustBeFuture'))
      } else if (err instanceof ApiError && err.code === 'invalid_menu_url') {
        setError(t('menu.invalidUrl'))
      } else {
        setError(t('postEdit.saveFailed'))
      }
    } finally {
      setBusy(false)
    }
  }

  return (
    <form
      onSubmit={(e) => void save(e)}
      className="animate-fw-fade-up space-y-4 rounded-3xl border-2 border-orange-300/90 bg-white p-5 shadow-md"
    >
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-base font-extrabold text-stone-900">{t('postEdit.title')}</h2>
        <button
          type="button"
          onClick={onCancel}
          className="cursor-pointer rounded-full p-1 text-stone-400 hover:bg-stone-100 hover:text-stone-700"
          aria-label={t('actions.cancel')}
        >
          <IconX size={18} />
        </button>
      </div>

      {/* Post body */}
      <label className="block">
        <span className="text-xs font-bold text-stone-700">{t('postEdit.bodyLabel')}</span>
        <textarea
          value={body}
          onChange={(e) => setBody(e.target.value)}
          required
          minLength={5}
          maxLength={500}
          rows={3}
          className="mt-1 w-full rounded-xl border border-stone-300 bg-white px-3 py-2 text-sm focus:border-orange-500 focus:outline-none focus:ring-2 focus:ring-orange-500/20"
        />
      </label>

      {/* Core metadata fields */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        {isOpen && (
          <label className="block min-w-0">
            <span className="text-xs font-bold text-stone-700">{t('compose.cutoffLabel')}</span>
            <input
              type="datetime-local"
              value={cutoffAt}
              required={isOffer}
              onChange={(e) => setCutoffAt(e.target.value)}
              className="mt-1 block w-full min-w-0 max-w-full rounded-xl border border-stone-300 bg-white px-3 py-2 text-xs focus:border-orange-500 focus:outline-none"
            />
          </label>
        )}
        <label className="block min-w-0">
          <span className="text-xs font-bold text-stone-700">{t('compose.pickupAtLabel')}</span>
          <input
            type="datetime-local"
            value={pickupAt}
            onChange={(e) => setPickupAt(e.target.value)}
            className="mt-1 block w-full min-w-0 max-w-full rounded-xl border border-stone-300 bg-white px-3 py-2 text-xs focus:border-orange-500 focus:outline-none"
          />
        </label>
        <label className="block min-w-0">
          <span className="text-xs font-bold text-stone-700">{t('compose.meetLabel')}</span>
          <input
            type="datetime-local"
            value={meetAt}
            onChange={(e) => setMeetAt(e.target.value)}
            className="mt-1 block w-full min-w-0 max-w-full rounded-xl border border-stone-300 bg-white px-3 py-2 text-xs focus:border-orange-500 focus:outline-none"
          />
        </label>
        <label className="block min-w-0">
          <span className="text-xs font-bold text-stone-700">{t('compose.areaLabel')}</span>
          <input
            value={area}
            maxLength={40}
            onChange={(e) => setArea(e.target.value)}
            placeholder={t('compose.areaPlaceholder')}
            className="mt-1 w-full rounded-xl border border-stone-300 bg-white px-3 py-2 text-xs focus:border-orange-500 focus:outline-none"
          />
        </label>
        {isOffer && (
          <label className="block">
            <span className="text-xs font-bold text-stone-700">{t('compose.capacityLabel')}</span>
            <input
              type="number"
              min={1}
              max={50}
              value={capacity}
              onChange={(e) => setCapacity(e.target.value)}
              placeholder={t('compose.capacityPlaceholder')}
              className="mt-1 w-full rounded-xl border border-stone-300 bg-white px-3 py-2 text-xs focus:border-orange-500 focus:outline-none"
            />
          </label>
        )}
        {isOpen && (
          <label className="block">
            <span className="text-xs font-bold text-stone-700">{t('compose.feeLabel')}</span>
            <input
              type="number"
              min={0}
              max={500}
              value={feeOffered}
              onChange={(e) => setFeeOffered(e.target.value)}
              placeholder="0"
              className="mt-1 w-full rounded-xl border border-stone-300 bg-white px-3 py-2 text-xs tabular-nums focus:border-orange-500 focus:outline-none"
            />
          </label>
        )}
      </div>

      {/* Section 1: Reference Menu Editor */}
      <div className="rounded-2xl border border-amber-200/90 bg-amber-50/40 p-3.5 text-xs">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="inline-flex items-center gap-1.5 font-bold text-amber-950">
            <IconBookOpen size={14} className="text-orange-600" />
            {t('compose.menuSectionTitle', { count: menuItems.length })}
          </span>
          <div className="flex flex-wrap items-center gap-2">
            <label className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-amber-300 bg-white px-2.5 py-1 text-[11px] font-bold text-amber-900 hover:bg-amber-50">
              <IconCamera size={12} />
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
        </div>
        <p className="mt-1 text-[11px] text-amber-900/80">{t('compose.menuSectionHint')}</p>

        {/* External menu URL */}
        <div className="relative mt-2.5">
          <IconGlobe
            size={13}
            className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-orange-500"
          />
          <input
            type="url"
            value={menuUrl}
            onChange={(e) => setMenuUrl(e.target.value)}
            maxLength={500}
            placeholder={t('menu.menuUrlPlaceholder')}
            className="w-full rounded-xl border border-amber-200/90 bg-white py-1.5 pl-8 pr-3 text-xs text-stone-800 placeholder:text-stone-400 focus:border-orange-500 focus:outline-none"
          />
        </div>

        {/* Original uploaded menu images */}
        {menuImages.length > 0 && (
          <div className="mt-2.5 flex flex-wrap gap-2">
            {menuImages.map((img, idx) => (
              <div
                key={img.r2_key}
                className="group relative h-18 w-18 overflow-hidden rounded-xl border border-amber-200 bg-white shadow-2xs"
              >
                <img
                  src={img.url}
                  alt={t('menu.originalPhotoAlt', { n: idx + 1 })}
                  onClick={() => setLightboxIdx(idx)}
                  className="h-full w-full cursor-zoom-in object-cover transition group-hover:scale-105"
                />
                <button
                  type="button"
                  onClick={() => setMenuImages((prev) => prev.filter((_, j) => j !== idx))}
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
          <ul className="mt-2.5 grid max-h-48 grid-cols-1 gap-1.5 overflow-y-auto pr-0.5 sm:grid-cols-2">
            {menuItems.map((m, idx) => (
              <li
                key={`${m.name}-${idx}`}
                className="flex items-center gap-1.5 rounded-xl border border-amber-200/70 bg-white px-2.5 py-1.5"
              >
                <span className="min-w-0 flex-1 truncate font-semibold text-stone-800">{m.name}</span>
                {m.price != null && (
                  <span className="shrink-0 font-bold text-orange-700 tabular-nums">NT${m.price}</span>
                )}
                <button
                  type="button"
                  onClick={() => setMenuItems(menuItems.filter((_, j) => j !== idx))}
                  className="shrink-0 cursor-pointer text-stone-400 hover:text-red-600"
                >
                  <IconX size={12} />
                </button>
              </li>
            ))}
          </ul>
        )}

        <div className="mt-2.5 flex flex-wrap gap-1.5">
          <input
            value={newMenuName}
            onChange={(e) => setNewMenuName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault()
                addMenuRow()
              }
            }}
            placeholder={t('compose.addMenuNamePlaceholder')}
            className="min-w-32 flex-1 rounded-xl border border-stone-200 bg-white px-2.5 py-1.5 text-xs"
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
                addMenuRow()
              }
            }}
            placeholder={t('compose.addMenuPricePlaceholder')}
            className="w-24 rounded-xl border border-stone-200 bg-white px-2.5 py-1.5 text-xs"
          />
          <button
            type="button"
            onClick={addMenuRow}
            className="shrink-0 cursor-pointer whitespace-nowrap rounded-xl bg-stone-900 px-3 py-1.5 text-xs font-bold text-white hover:bg-stone-800"
          >
            {t('compose.addMenuBtn')}
          </button>
        </div>

        {post.store_id && menuItems.length > 0 && (
          <label className="mt-2 flex cursor-pointer items-center gap-2 text-[11px] text-stone-600">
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

      {/* Section 2: Author's Own Items (in Shopping List / order-sheet) */}
      <div className="rounded-2xl border border-stone-200 bg-stone-50/80 p-3.5 text-xs">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="font-bold text-stone-800">
            {isOffer ? t('compose.myItemsLabelOffer') : t('compose.myItemsLabelRequest')}
          </span>
          {myItems.length > 0 && (
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={moveOwnItemsToMenu}
                className="cursor-pointer rounded-lg bg-amber-100 px-2 py-0.5 text-[11px] font-bold text-amber-900 hover:bg-amber-200"
              >
                {t('postEdit.moveAllToMenu')}
              </button>
              <button
                type="button"
                onClick={() => setMyItems([])}
                className="cursor-pointer text-[11px] font-semibold text-stone-500 hover:text-red-600"
              >
                {t('postEdit.clearMyItems')}
              </button>
            </div>
          )}
        </div>

        {myItems.length > 0 && (
          <ul className="mt-2 space-y-1.5">
            {myItems.map((it, idx) => (
              <li
                key={`${it.name}-${idx}`}
                className="flex items-center gap-2 rounded-xl border border-stone-200 bg-white px-2.5 py-1.5"
              >
                <div className="min-w-0 flex-1">
                  <span className="block truncate font-semibold text-stone-800">{it.name}</span>
                  {it.note && (
                    <span className="block truncate text-[11px] text-stone-400">{it.note}</span>
                  )}
                </div>
                <div className="flex shrink-0 items-center gap-1 rounded-lg border border-stone-200 px-1 py-0.5">
                  <button
                    type="button"
                    onClick={() =>
                      setMyItems((prev) =>
                        prev.map((x, i) => (i === idx ? { ...x, qty: Math.max(1, x.qty - 1) } : x)),
                      )
                    }
                    className="cursor-pointer p-0.5 text-stone-500 hover:text-stone-900"
                  >
                    <IconMinus size={11} />
                  </button>
                  <span className="w-5 text-center font-bold tabular-nums">×{it.qty}</span>
                  <button
                    type="button"
                    onClick={() =>
                      setMyItems((prev) =>
                        prev.map((x, i) => (i === idx ? { ...x, qty: Math.min(20, x.qty + 1) } : x)),
                      )
                    }
                    className="cursor-pointer p-0.5 text-stone-500 hover:text-stone-900"
                  >
                    <IconPlus size={11} />
                  </button>
                </div>
                <button
                  type="button"
                  onClick={() => setMyItems(myItems.filter((_, j) => j !== idx))}
                  className="cursor-pointer text-stone-400 hover:text-red-600"
                >
                  <IconX size={12} />
                </button>
              </li>
            ))}
          </ul>
        )}

        <div className="mt-2 flex flex-wrap gap-1.5">
          <input
            value={newOwnName}
            onChange={(e) => setNewOwnName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault()
                addOwnRow()
              }
            }}
            placeholder={t('compose.addItem')}
            className="min-w-32 flex-1 rounded-xl border border-stone-200 bg-white px-2.5 py-1.5 text-xs"
          />
          <input
            type="number"
            min={0}
            max={10000}
            value={newOwnPrice}
            onChange={(e) => setNewOwnPrice(e.target.value)}
            placeholder={t('compose.addMenuPricePlaceholder')}
            className="w-20 rounded-xl border border-stone-200 bg-white px-2 py-1.5 text-xs"
          />
          <input
            value={newOwnNote}
            onChange={(e) => setNewOwnNote(e.target.value)}
            placeholder={t('postPage.notePlaceholder')}
            className="min-w-28 flex-1 rounded-xl border border-stone-200 bg-white px-2.5 py-1.5 text-xs"
          />
          <button
            type="button"
            onClick={addOwnRow}
            className="shrink-0 cursor-pointer whitespace-nowrap rounded-xl border border-stone-300 bg-white px-3 py-1.5 text-xs font-bold text-stone-700 hover:bg-stone-100"
          >
            {t('compose.addMenuBtn')}
          </button>
        </div>
      </div>

      {error && <p role="alert" className="text-xs font-medium text-red-700">{error}</p>}

      <div className="flex flex-wrap items-center gap-2 pt-1">
        <button
          type="submit"
          disabled={busy}
          className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl bg-orange-600 px-5 py-2.5 text-xs font-bold text-white shadow-xs hover:bg-orange-700 disabled:opacity-50"
        >
          <IconCheck size={14} />
          {t('postEdit.saveBtn')}
        </button>
        <button
          type="button"
          onClick={onCancel}
          className="cursor-pointer rounded-xl border border-stone-200 bg-white px-4 py-2.5 text-xs font-semibold text-stone-600 hover:bg-stone-50"
        >
          {t('actions.cancel')}
        </button>
      </div>
      <ImageLightbox
        images={menuImages}
        index={lightboxIdx}
        onClose={() => setLightboxIdx(null)}
        onChangeIndex={setLightboxIdx}
      />
    </form>
  )
}
