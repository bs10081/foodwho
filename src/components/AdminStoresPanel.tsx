import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { Link } from 'react-router'
import { useTranslation } from 'react-i18next'

import { api, ApiError } from '../lib/api.ts'
import { useToast } from '../lib/toast-context.ts'
import {
  IconCheck,
  IconExternalLink,
  IconMapPin,
  IconPencil,
  IconRefresh,
  IconSearch,
  IconStore,
  IconTrash,
  IconX,
} from './Icons.tsx'

type WikiStoreRow = {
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

export function AdminStoresPanel() {
  const { i18n } = useTranslation()
  const isEn = i18n.language === 'en'
  const { toast } = useToast()

  const [stores, setStores] = useState<WikiStoreRow[]>([])
  const [loading, setLoading] = useState(true)
  const [query, setQuery] = useState('')
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null)
  const [busyId, setBusyId] = useState<string | null>(null)

  const [editingId, setEditingId] = useState<string | null>(null)
  const [editName, setEditName] = useState('')
  const [editMapsUrl, setEditMapsUrl] = useState('')
  const [editMenuUrl, setEditMenuUrl] = useState('')
  const [editErr, setEditErr] = useState<string | null>(null)

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const r = await api<{ stores: WikiStoreRow[] }>('/api/stores/wiki')
      setStores(r.stores ?? [])
    } catch {
      /* ignore */
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  function startEdit(s: WikiStoreRow) {
    setEditingId(s.id)
    setEditName(s.canonical_name)
    setEditMapsUrl(s.has_custom_maps ? s.resolved_maps_url : '')
    setEditMenuUrl(s.menu_url ?? '')
    setEditErr(null)
    setConfirmDeleteId(null)
  }

  async function saveEdit(e: FormEvent, storeId: string) {
    e.preventDefault()
    if (!editName.trim()) return
    setBusyId(storeId)
    setEditErr(null)
    try {
      await api(`/api/stores/${storeId}`, {
        method: 'PATCH',
        body: {
          name: editName.trim(),
          mapsUrl: editMapsUrl.trim() || null,
          menuUrl: editMenuUrl.trim() || null,
        },
      })
      setEditingId(null)
      toast(isEn ? 'Store updated' : '已更新店家資料', 'success')
      await load()
    } catch (err) {
      if (err instanceof ApiError && err.code === 'invalid_maps_url') {
        setEditErr(isEn ? 'Please enter a valid Google Maps URL.' : '請填入有效的 Google Maps 連結。')
      } else if (err instanceof ApiError && err.code === 'invalid_menu_url') {
        setEditErr(isEn ? 'Please enter a valid menu URL.' : '請填入有效的菜單網址。')
      } else {
        setEditErr(isEn ? 'Update failed.' : '更新失敗，請稍後再試。')
      }
    } finally {
      setBusyId(null)
    }
  }

  async function deleteStore(s: WikiStoreRow) {
    setBusyId(s.id)
    try {
      await api(`/api/stores/admin/${s.id}`, { method: 'DELETE' })
      setStores((prev) => prev.filter((item) => item.id !== s.id))
      setConfirmDeleteId(null)
      toast(
        isEn ? `Deleted "${s.canonical_name}"` : `已刪除「${s.canonical_name}」`,
        'success',
      )
    } catch {
      toast(isEn ? 'Delete failed' : '刪除失敗，請稍後再試', 'error')
    } finally {
      setBusyId(null)
    }
  }

  const q = query.trim().toLowerCase()
  const filtered = q
    ? stores.filter(
        (s) =>
          s.canonical_name.toLowerCase().includes(q) ||
          s.aliases.some((a) => a.toLowerCase().includes(q)),
      )
    : stores

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <IconStore size={16} className="text-orange-600" />
          <h2 className="text-sm font-extrabold text-stone-900">
            {isEn ? `Shared Stores (${stores.length})` : `共享店家管理（共 ${stores.length} 間）`}
          </h2>
        </div>
        <button
          type="button"
          onClick={() => void load()}
          className="inline-flex cursor-pointer items-center gap-1 rounded-full border border-stone-200 bg-white px-2.5 py-1 text-xs font-semibold text-stone-600 hover:bg-stone-50"
        >
          <IconRefresh size={12} />
          {isEn ? 'Reload' : '重新整理'}
        </button>
      </div>

      <div className="relative">
        <IconSearch
          size={14}
          className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-stone-400"
        />
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={isEn ? 'Filter stores by name or alias...' : '搜尋店名或別名…'}
          className="w-full rounded-xl border border-stone-200 bg-white py-2 pl-8 pr-3 text-xs focus:border-orange-500 focus:outline-none"
        />
      </div>

      {loading && stores.length === 0 ? (
        <div className="space-y-2">
          {[0, 1, 2].map((i) => (
            <div key={i} className="h-16 rounded-2xl border border-stone-200/70 bg-white fw-skeleton" />
          ))}
        </div>
      ) : filtered.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-stone-200 bg-white p-8 text-center text-xs text-stone-500">
          {isEn ? 'No stores found.' : '目前沒有符合的店家。'}
        </div>
      ) : (
        <ul className="space-y-2.5">
          {filtered.map((s) => {
            const isBusy = busyId === s.id
            const isEditing = editingId === s.id
            const isConfirming = confirmDeleteId === s.id
            return (
              <li
                key={s.id}
                className="rounded-2xl border border-stone-200/85 bg-white p-4 shadow-2xs"
              >
                {isEditing ? (
                  <form onSubmit={(e) => void saveEdit(e, s.id)} className="space-y-2.5">
                    <div>
                      <label className="mb-1 block text-[11px] font-bold text-stone-600">
                        {isEn ? 'Official store name' : '正式店名'}
                      </label>
                      <input
                        value={editName}
                        onChange={(e) => setEditName(e.target.value)}
                        maxLength={80}
                        required
                        className="w-full rounded-xl border border-stone-200 bg-stone-50/70 px-3 py-1.5 text-xs focus:border-orange-500 focus:bg-white focus:outline-none"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-[11px] font-bold text-stone-600">
                        {isEn ? 'Google Maps URL (optional)' : 'Google Maps 連結（選填）'}
                      </label>
                      <input
                        value={editMapsUrl}
                        onChange={(e) => setEditMapsUrl(e.target.value)}
                        placeholder="https://maps.app.goo.gl/..."
                        className="w-full rounded-xl border border-stone-200 bg-stone-50/70 px-3 py-1.5 text-xs focus:border-orange-500 focus:bg-white focus:outline-none"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-[11px] font-bold text-stone-600">
                        {isEn ? 'Online menu URL (optional)' : '線上菜單連結（選填）'}
                      </label>
                      <input
                        value={editMenuUrl}
                        onChange={(e) => setEditMenuUrl(e.target.value)}
                        placeholder="https://..."
                        className="w-full rounded-xl border border-stone-200 bg-stone-50/70 px-3 py-1.5 text-xs focus:border-orange-500 focus:bg-white focus:outline-none"
                      />
                    </div>
                    {editErr && <p className="text-[11px] font-semibold text-red-600">{editErr}</p>}
                    <div className="flex items-center gap-2 pt-1">
                      <button
                        type="submit"
                        disabled={isBusy}
                        className="inline-flex cursor-pointer items-center gap-1 rounded-xl bg-orange-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-orange-700 disabled:opacity-50"
                      >
                        <IconCheck size={12} />
                        {isEn ? 'Save' : '儲存'}
                      </button>
                      <button
                        type="button"
                        onClick={() => setEditingId(null)}
                        className="inline-flex cursor-pointer items-center gap-1 rounded-xl border border-stone-200 bg-white px-3 py-1.5 text-xs font-semibold text-stone-600 hover:bg-stone-50"
                      >
                        <IconX size={12} />
                        {isEn ? 'Cancel' : '取消'}
                      </button>
                    </div>
                  </form>
                ) : (
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <Link
                          to={`/stores/${s.id}`}
                          className="text-sm font-extrabold text-stone-900 hover:text-orange-600 hover:underline"
                        >
                          {s.canonical_name}
                        </Link>
                        {s.aliases.length > 0 && (
                          <span className="rounded-full bg-stone-100 px-2 py-0.5 text-[10px] text-stone-500">
                            {s.aliases.join(' / ')}
                          </span>
                        )}
                      </div>
                      <div className="mt-1.5 flex flex-wrap items-center gap-2 text-[11px] text-stone-500">
                        <span
                          className={`rounded-full px-2 py-0.5 font-semibold ${
                            s.post_count > 0
                              ? 'bg-emerald-50 text-emerald-700'
                              : 'bg-stone-100 text-stone-500'
                          }`}
                        >
                          {isEn ? `${s.post_count} posts` : `貼文 ${s.post_count} 篇`}
                        </span>
                        <span className="rounded-full bg-amber-50 px-2 py-0.5 font-semibold text-amber-800">
                          {isEn ? `${s.menu_count} menu items` : `菜單 ${s.menu_count} 項`}
                        </span>
                        {s.open_proposals > 0 && (
                          <span className="rounded-full bg-orange-100 px-2 py-0.5 font-bold text-orange-800">
                            {isEn ? `${s.open_proposals} proposals` : `${s.open_proposals} 筆提案`}
                          </span>
                        )}
                        <a
                          href={s.resolved_maps_url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-0.5 font-semibold text-stone-600 hover:text-orange-600"
                        >
                          <IconMapPin size={11} />
                          {s.has_custom_maps
                            ? isEn
                              ? 'Verified Maps'
                              : '已綁定地圖'
                            : isEn
                              ? 'Search Maps'
                              : '搜尋地圖'}
                          <IconExternalLink size={10} />
                        </a>
                      </div>
                    </div>

                    <div className="flex shrink-0 items-center gap-1.5">
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => startEdit(s)}
                        className="inline-flex cursor-pointer items-center gap-1 rounded-xl border border-stone-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-stone-700 hover:bg-stone-50 disabled:opacity-50"
                      >
                        <IconPencil size={12} />
                        {isEn ? 'Edit' : '編輯'}
                      </button>

                      {isConfirming ? (
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => void deleteStore(s)}
                            className="cursor-pointer rounded-xl bg-red-600 px-2.5 py-1.5 text-xs font-bold text-white hover:bg-red-700 disabled:opacity-50"
                          >
                            {isEn ? 'Confirm delete' : '確定刪除'}
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteId(null)}
                            className="cursor-pointer rounded-xl border border-stone-200 bg-white px-2 py-1.5 text-xs font-semibold text-stone-500 hover:bg-stone-50"
                          >
                            {isEn ? 'Cancel' : '取消'}
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => setConfirmDeleteId(s.id)}
                          className="inline-flex cursor-pointer items-center gap-1 rounded-xl border border-red-200 bg-red-50/70 px-2.5 py-1.5 text-xs font-semibold text-red-700 hover:bg-red-100 disabled:opacity-50"
                        >
                          <IconTrash size={12} />
                          {isEn ? 'Delete' : '刪除'}
                        </button>
                      )}
                    </div>
                  </div>
                )}
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}
