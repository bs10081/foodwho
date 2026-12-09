import { useCallback, useEffect, useState } from 'react'
import { Link } from 'react-router'
import { useTranslation } from 'react-i18next'

import { api, ApiError } from '../lib/api.ts'
import { invalidateCache } from '../lib/cache.ts'
import { isTelegramMiniApp, tgHapticSelection, tgOpenExternalLink } from '../lib/telegram.ts'
import {
  IconExternalLink,
  IconGlobe,
  IconImage,
  IconMapPin,
  IconPencil,
  IconPlus,
  IconStore,
  IconTrash,
  IconX,
} from './Icons.tsx'

type StoreMenuItem = {
  name: string
  price?: number | null
  note?: string | null
}

type MyStoreRow = {
  id: string
  canonical_name: string
  aliases: string[]
  maps_url: string | null
  resolved_maps_url: string
  menu_url: string | null
  menu_count: number
  menu_items?: StoreMenuItem[]
  menu_images?: { r2_key: string; url: string }[]
  is_favorite: boolean
  my_posts: number
}

export function FavoriteStoresPanel() {
  const { t } = useTranslation('settings')
  const [items, setItems] = useState<MyStoreRow[]>([])
  const [name, setName] = useState('')
  const [mapsUrl, setMapsUrl] = useState('')
  const [menuUrl, setMenuUrl] = useState('')
  const [busy, setBusy] = useState(false)
  const [errMsg, setErrMsg] = useState<string | null>(null)

  const [editingId, setEditingId] = useState<string | null>(null)
  const [editName, setEditName] = useState('')
  const [editMapsUrl, setEditMapsUrl] = useState('')
  const [editMenuUrl, setEditMenuUrl] = useState('')
  const [editMenuItems, setEditMenuItems] = useState<StoreMenuItem[]>([])
  const [newItemName, setNewItemName] = useState('')
  const [newItemPrice, setNewItemPrice] = useState('')
  const [savingId, setSavingId] = useState<string | null>(null)
  const [confirmRemoveId, setConfirmRemoveId] = useState<string | null>(null)

  const load = useCallback(() => {
    return api<{ stores: MyStoreRow[] }>('/api/stores/mine')
      .then((r) => setItems(r.stores ?? []))
      .catch(() => setErrMsg(t('stores.failed')))
  }, [t])

  useEffect(() => {
    void load()
  }, [load])

  function mapError(err: unknown): string {
    if (err instanceof ApiError) {
      if (err.code === 'invalid_maps_url') return t('stores.invalidMapsUrl')
      if (err.code === 'invalid_menu_url') return t('stores.invalidMenuUrl')
    }
    return t('stores.failed')
  }

  async function create() {
    if (!name.trim()) return
    setBusy(true)
    setErrMsg(null)
    try {
      await api('/api/stores/mine', {
        method: 'POST',
        body: {
          name: name.trim(),
          mapsUrl: mapsUrl.trim() || null,
          menuUrl: menuUrl.trim() || null,
        },
      })
      setName('')
      setMapsUrl('')
      setMenuUrl('')
      invalidateCache('/api/posts/')
      await load()
    } catch (err) {
      setErrMsg(mapError(err))
    } finally {
      setBusy(false)
    }
  }

  function startEdit(s: MyStoreRow) {
    tgHapticSelection()
    setErrMsg(null)
    setConfirmRemoveId(null)
    setEditingId(s.id)
    setEditName(s.canonical_name)
    setEditMapsUrl(s.maps_url ?? '')
    setEditMenuUrl(s.menu_url ?? '')
    setEditMenuItems(s.menu_items ? [...s.menu_items] : [])
    setNewItemName('')
    setNewItemPrice('')
  }

  function addEditMenuItem() {
    const clean = newItemName.trim()
    if (!clean) return
    const p = newItemPrice.trim() !== '' ? Math.max(0, Math.floor(Number(newItemPrice))) : null
    setEditMenuItems((prev) => [
      ...prev,
      { name: clean, price: p != null && !Number.isNaN(p) ? p : null, note: null },
    ])
    setNewItemName('')
    setNewItemPrice('')
  }

  async function saveEdit(id: string) {
    if (!editName.trim()) return
    setSavingId(id)
    setErrMsg(null)
    try {
      await api(`/api/stores/${id}`, {
        method: 'PATCH',
        body: {
          name: editName.trim(),
          mapsUrl: editMapsUrl.trim() || null,
          menuUrl: editMenuUrl.trim() || null,
          menuItems: editMenuItems,
        },
      })
      setEditingId(null)
      invalidateCache('/api/posts/')
      await load()
    } catch (err) {
      setErrMsg(mapError(err))
    } finally {
      setSavingId(null)
    }
  }

  async function removeFavorite(id: string) {
    setSavingId(id)
    setErrMsg(null)
    try {
      await api(`/api/stores/mine/${id}`, { method: 'DELETE' })
      setConfirmRemoveId(null)
      await load()
    } catch (err) {
      setErrMsg(mapError(err))
    } finally {
      setSavingId(null)
    }
  }

  return (
    <div className="rounded-3xl border border-stone-200/80 bg-white p-5 shadow-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <IconStore size={16} className="text-orange-600" />
          <h2 className="text-sm font-bold text-stone-900">{t('stores.title')}</h2>
        </div>
        <Link
          to="/stores"
          className="text-xs font-bold text-orange-600 transition hover:text-orange-700 hover:underline"
        >
          {t('stores.browseWiki')} →
        </Link>
      </div>
      <p className="mt-1 text-xs leading-relaxed text-stone-500">{t('stores.hint')}</p>

      <div className="mt-3.5 space-y-2 text-sm">
        <div className="flex flex-col gap-2 sm:flex-row">
          <input
            value={name}
            maxLength={80}
            placeholder={t('stores.namePlaceholder')}
            onChange={(e) => setName(e.target.value)}
            className="min-w-0 flex-1 rounded-xl border border-stone-300 bg-white px-3 py-2 text-xs focus:border-orange-500 focus:outline-none"
          />
          <button
            type="button"
            onClick={() => void create()}
            disabled={busy || !name.trim()}
            className="inline-flex shrink-0 cursor-pointer items-center justify-center gap-1 whitespace-nowrap rounded-xl bg-orange-600 px-3.5 py-2 text-xs font-bold text-white shadow-xs hover:bg-orange-700 disabled:opacity-50"
          >
            <IconPlus size={13} />
            {t('stores.add')}
          </button>
        </div>
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          <input
            value={mapsUrl}
            maxLength={500}
            placeholder={t('stores.mapsPlaceholder')}
            onChange={(e) => setMapsUrl(e.target.value)}
            className="min-w-0 rounded-xl border border-stone-300 bg-white px-3 py-2 text-xs focus:border-orange-500 focus:outline-none"
          />
          <input
            value={menuUrl}
            maxLength={500}
            placeholder={t('stores.menuPlaceholder')}
            onChange={(e) => setMenuUrl(e.target.value)}
            className="min-w-0 rounded-xl border border-stone-300 bg-white px-3 py-2 text-xs focus:border-orange-500 focus:outline-none"
          />
        </div>
      </div>

      {errMsg && (
        <p role="alert" className="mt-2 text-xs font-medium text-red-700">
          {errMsg}
        </p>
      )}

      <ul className="mt-3.5 divide-y divide-stone-100 text-xs">
        {items.length === 0 && <li className="py-2 text-stone-400">{t('stores.empty')}</li>}
        {items.map((s) => {
          const isEditing = editingId === s.id
          return (
            <li key={s.id} className="py-2.5">
              {isEditing ? (
                <div className="space-y-2 rounded-2xl border border-orange-200/80 bg-orange-50/40 p-3">
                  <div>
                    <label className="mb-1 block text-[11px] font-bold text-stone-600">
                      {t('stores.editNameLabel')}
                    </label>
                    <input
                      value={editName}
                      maxLength={80}
                      onChange={(e) => setEditName(e.target.value)}
                      className="w-full rounded-xl border border-stone-300 bg-white px-3 py-1.5 text-xs focus:border-orange-500 focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[11px] font-bold text-stone-600">
                      {t('stores.editMapsLabel')}
                    </label>
                    <input
                      value={editMapsUrl}
                      maxLength={500}
                      placeholder={t('stores.mapsPlaceholder')}
                      onChange={(e) => setEditMapsUrl(e.target.value)}
                      className="w-full rounded-xl border border-stone-300 bg-white px-3 py-1.5 text-xs focus:border-orange-500 focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[11px] font-bold text-stone-600">
                      {t('stores.editMenuLabel')}
                    </label>
                    <input
                      value={editMenuUrl}
                      maxLength={500}
                      placeholder={t('stores.menuPlaceholder')}
                      onChange={(e) => setEditMenuUrl(e.target.value)}
                      className="w-full rounded-xl border border-stone-300 bg-white px-3 py-1.5 text-xs focus:border-orange-500 focus:outline-none"
                    />
                  </div>

                  {/* Synced menu photos */}
                  {s.menu_images && s.menu_images.length > 0 && (
                    <div>
                      <label className="mb-1 flex items-center gap-1 text-[11px] font-bold text-stone-600">
                        <IconImage size={11} className="text-orange-600" />
                        {t('stores.syncedPhotos', { count: s.menu_images.length })}
                      </label>
                      <div className="flex gap-2 overflow-x-auto pb-1">
                        {s.menu_images.map((im) => (
                          <a
                            key={im.r2_key}
                            href={im.url}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="h-14 w-14 shrink-0 overflow-hidden rounded-xl border border-stone-200 bg-stone-100"
                          >
                            <img
                              src={im.url}
                              alt={s.canonical_name}
                              loading="lazy"
                              className="h-full w-full object-cover"
                            />
                          </a>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* Synced & editable shared menu items */}
                  <div>
                    <label className="mb-1 block text-[11px] font-bold text-stone-600">
                      {t('stores.syncedMenuItems', { count: editMenuItems.length })}
                    </label>
                    {editMenuItems.length > 0 && (
                      <div className="mb-2 flex max-h-40 flex-wrap gap-1.5 overflow-y-auto rounded-xl border border-stone-200/80 bg-white p-2">
                        {editMenuItems.map((it, idx) => (
                          <span
                            key={`${it.name}-${idx}`}
                            className="inline-flex items-center gap-1 rounded-full border border-stone-200 bg-stone-50 px-2.5 py-0.5 text-[11px] font-medium text-stone-700"
                          >
                            <span>{it.name}</span>
                            {it.price != null && (
                              <span className="font-bold text-orange-700 tabular-nums">
                                ${it.price}
                              </span>
                            )}
                            <button
                              type="button"
                              onClick={() =>
                                setEditMenuItems((prev) => prev.filter((_, i) => i !== idx))
                              }
                              className="ml-0.5 cursor-pointer text-stone-400 hover:text-red-600"
                              aria-label="Remove item"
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
                        maxLength={80}
                        placeholder={t('stores.addItemPlaceholder')}
                        onChange={(e) => setNewItemName(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault()
                            addEditMenuItem()
                          }
                        }}
                        className="min-w-0 flex-1 rounded-xl border border-stone-300 bg-white px-2.5 py-1.5 text-xs focus:border-orange-500 focus:outline-none"
                      />
                      <input
                        value={newItemPrice}
                        type="number"
                        min={0}
                        max={10000}
                        placeholder="$"
                        onChange={(e) => setNewItemPrice(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault()
                            addEditMenuItem()
                          }
                        }}
                        className="w-16 shrink-0 rounded-xl border border-stone-300 bg-white px-2 py-1.5 text-xs tabular-nums focus:border-orange-500 focus:outline-none"
                      />
                      <button
                        type="button"
                        onClick={addEditMenuItem}
                        disabled={!newItemName.trim()}
                        className="shrink-0 cursor-pointer rounded-xl border border-orange-300 bg-orange-50 px-2.5 py-1.5 text-xs font-bold text-orange-700 hover:bg-orange-100 disabled:opacity-40"
                      >
                        <IconPlus size={12} />
                      </button>
                    </div>
                  </div>
                  <div className="flex items-center justify-end gap-2 pt-1">
                    <button
                      type="button"
                      disabled={savingId === s.id}
                      onClick={() => setEditingId(null)}
                      className="cursor-pointer rounded-xl border border-stone-200 bg-white px-3 py-1.5 text-xs font-semibold text-stone-600 hover:bg-stone-50"
                    >
                      {t('stores.cancel')}
                    </button>
                    <button
                      type="button"
                      disabled={savingId === s.id || !editName.trim()}
                      onClick={() => void saveEdit(s.id)}
                      className="cursor-pointer rounded-xl bg-orange-600 px-3.5 py-1.5 text-xs font-bold text-white hover:bg-orange-700 disabled:opacity-50"
                    >
                      {t('stores.save')}
                    </button>
                  </div>
                </div>
              ) : (
                <div className="flex flex-wrap items-center gap-2">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-semibold text-stone-800">{s.canonical_name}</span>
                      {s.aliases.length > 0 && (
                        <span className="rounded-full bg-stone-100 px-2 py-0.5 text-[10px] text-stone-500">
                          {s.aliases.slice(0, 2).join(' / ')}
                        </span>
                      )}
                      {s.menu_count > 0 && (
                        <span className="rounded-full bg-amber-50 px-2 py-0.5 text-[10px] font-semibold text-amber-800">
                          {t('stores.menuItemsCount', { count: s.menu_count })}
                        </span>
                      )}
                    </div>
                    <div className="mt-1 flex flex-wrap items-center gap-2">
                      <a
                        href={s.resolved_maps_url}
                        target="_blank"
                        rel="noopener noreferrer"
                        onClick={(e) => {
                          if (isTelegramMiniApp()) {
                            e.preventDefault()
                            tgOpenExternalLink(s.resolved_maps_url)
                          }
                        }}
                        className="inline-flex items-center gap-1 text-[11px] font-semibold text-stone-600 hover:text-orange-700"
                      >
                        <IconMapPin size={11} className="text-orange-600" />
                        <span>{s.maps_url ? t('stores.customMapsLinked') : 'Google Maps'}</span>
                        <IconExternalLink size={10} className="opacity-65" />
                      </a>
                      {s.menu_url && (
                        <a
                          href={s.menu_url}
                          target="_blank"
                          rel="noopener noreferrer"
                          onClick={(e) => {
                            if (isTelegramMiniApp() && s.menu_url) {
                              e.preventDefault()
                              tgOpenExternalLink(s.menu_url)
                            }
                          }}
                          className="inline-flex items-center gap-1 text-[11px] font-semibold text-sky-700 hover:underline"
                        >
                          <IconGlobe size={11} />
                          <span>{t('stores.onlineMenu')}</span>
                          <IconExternalLink size={10} className="opacity-65" />
                        </a>
                      )}
                    </div>
                  </div>

                  <div className="ml-auto flex shrink-0 items-center gap-3">
                    {confirmRemoveId === s.id ? (
                      <>
                        <button
                          type="button"
                          disabled={savingId === s.id}
                          onClick={() => void removeFavorite(s.id)}
                          className="cursor-pointer rounded-full bg-red-600 px-2.5 py-0.5 text-[11px] font-bold text-white hover:bg-red-700 disabled:opacity-50"
                        >
                          {t('stores.confirmRemove')}
                        </button>
                        <button
                          type="button"
                          disabled={savingId === s.id}
                          onClick={() => setConfirmRemoveId(null)}
                          className="cursor-pointer font-semibold text-stone-500 hover:text-stone-900"
                        >
                          {t('stores.cancel')}
                        </button>
                      </>
                    ) : (
                      <>
                        <button
                          type="button"
                          onClick={() => startEdit(s)}
                          className="inline-flex cursor-pointer items-center gap-1 font-semibold text-stone-600 hover:text-orange-700"
                        >
                          <IconPencil size={12} />
                          <span>{t('stores.edit')}</span>
                        </button>
                        {s.is_favorite && (
                          <button
                            type="button"
                            onClick={() => setConfirmRemoveId(s.id)}
                            className="inline-flex cursor-pointer items-center gap-1 font-semibold text-red-600 hover:text-red-700"
                          >
                            <IconTrash size={12} />
                            <span>{t('stores.remove')}</span>
                          </button>
                        )}
                      </>
                    )}
                  </div>
                </div>
              )}
            </li>
          )
        })}
      </ul>
    </div>
  )
}
