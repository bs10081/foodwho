import { useCallback, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { api, type PickupPoint } from '../lib/api.ts'
import { invalidateCache } from '../lib/cache.ts'
import { IconMapPin, IconPlus, IconTrash } from './Icons.tsx'

export function PickupPointsPanel() {
  const { t } = useTranslation('settings')
  const [items, setItems] = useState<PickupPoint[]>([])
  const [name, setName] = useState('')
  const [area, setArea] = useState('')
  const [vis, setVis] = useState<'private' | 'public'>('private')
  const [busy, setBusy] = useState(false)
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null)
  const [deletingId, setDeletingId] = useState<string | null>(null)
  const [err, setErr] = useState(false)

  const load = useCallback(() => {
    return api<{ pickupPoints: PickupPoint[] }>('/api/pickup-points')
      .then((r) => setItems(r.pickupPoints))
      .catch(() => setErr(true))
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  async function create() {
    if (!name.trim()) return
    setBusy(true)
    setErr(false)
    try {
      await api('/api/pickup-points', {
        method: 'POST',
        body: { name: name.trim(), area: area.trim() || null, visibility: vis },
      })
      setName('')
      setArea('')
      invalidateCache('/api/pickup-points')
      await load()
    } catch {
      setErr(true)
    } finally {
      setBusy(false)
    }
  }

  async function archive(id: string, archived: boolean) {
    setErr(false)
    setConfirmDeleteId(null)
    try {
      await api(`/api/pickup-points/${id}`, { method: 'PATCH', body: { archived } })
      invalidateCache('/api/pickup-points')
      await load()
    } catch {
      setErr(true)
    }
  }

  async function remove(id: string) {
    setErr(false)
    setDeletingId(id)
    try {
      await api(`/api/pickup-points/${id}`, { method: 'DELETE' })
      setConfirmDeleteId(null)
      invalidateCache('/api/pickup-points')
      await load()
    } catch {
      setErr(true)
    } finally {
      setDeletingId(null)
    }
  }

  return (
    <div className="rounded-3xl border border-stone-200/80 bg-white p-5 shadow-xs">
      <div className="flex items-center gap-2">
        <IconMapPin size={16} className="text-orange-600" />
        <h2 className="text-sm font-bold text-stone-900">{t('pickup.title')}</h2>
      </div>
      <p className="mt-1 text-xs leading-relaxed text-stone-500">{t('pickup.hint')}</p>

      <div className="mt-3.5 grid grid-cols-1 gap-2 text-sm sm:flex sm:flex-wrap sm:items-center">
        <input
          value={name}
          maxLength={60}
          placeholder={t('pickup.namePlaceholder')}
          onChange={(e) => setName(e.target.value)}
          className="min-w-0 w-full rounded-xl border border-stone-300 bg-white px-3 py-2 text-xs focus:border-orange-500 focus:outline-none sm:min-w-40 sm:flex-1"
        />
        <div className="flex items-center gap-2 sm:contents">
          <input
            value={area}
            maxLength={40}
            placeholder={t('pickup.areaPlaceholder')}
            onChange={(e) => setArea(e.target.value)}
            className="min-w-0 flex-1 rounded-xl border border-stone-300 bg-white px-3 py-2 text-xs focus:border-orange-500 focus:outline-none sm:w-32 sm:flex-none"
          />
          <select
            value={vis}
            onChange={(e) => setVis(e.target.value as 'private' | 'public')}
            className="shrink-0 rounded-xl border border-stone-300 bg-white px-2.5 py-2 text-xs"
          >
            <option value="private">{t('pickup.private')}</option>
            <option value="public">{t('pickup.public')}</option>
          </select>
          <button
            type="button"
            onClick={() => void create()}
            disabled={busy || !name.trim()}
            className="inline-flex shrink-0 cursor-pointer items-center gap-1 whitespace-nowrap rounded-xl bg-orange-600 px-3.5 py-2 text-xs font-bold text-white shadow-xs hover:bg-orange-700 disabled:opacity-50"
          >
            <IconPlus size={13} />
            {t('pickup.add')}
          </button>
        </div>
      </div>

      {err && (
        <p role="alert" className="mt-2 text-xs font-medium text-red-700">
          {t('pickup.failed')}
        </p>
      )}

      <ul className="mt-3.5 divide-y divide-stone-100 text-xs">
        {items.length === 0 && <li className="py-2 text-stone-400">{t('pickup.empty')}</li>}
        {items.map((p) => (
          <li
            key={p.id}
            className={`flex flex-wrap items-center gap-2 py-2.5 ${p.archived_at ? 'text-stone-400' : 'text-stone-800'}`}
          >
            <span className="font-semibold">{p.name}</span>
            {p.area && (
              <span className="rounded-full bg-stone-100 px-2 py-0.5 text-[11px] text-stone-500">
                {p.area}
              </span>
            )}
            <span className="text-[11px] text-stone-400">
              {p.visibility === 'public' ? t('pickup.public') : t('pickup.private')}
            </span>
            {p.owner === 'me' && (
              <div className="ml-auto flex shrink-0 items-center gap-3">
                {confirmDeleteId === p.id ? (
                  <>
                    <button
                      type="button"
                      disabled={deletingId === p.id}
                      onClick={() => void remove(p.id)}
                      className="cursor-pointer rounded-full bg-red-600 px-2.5 py-0.5 text-[11px] font-bold text-white transition hover:bg-red-700 disabled:opacity-50"
                    >
                      {t('pickup.confirmDelete')}
                    </button>
                    <button
                      type="button"
                      disabled={deletingId === p.id}
                      onClick={() => setConfirmDeleteId(null)}
                      className="cursor-pointer font-semibold text-stone-500 hover:text-stone-900"
                    >
                      {t('pickup.cancelDelete')}
                    </button>
                  </>
                ) : (
                  <>
                    {!p.archived_at ? (
                      <button
                        type="button"
                        onClick={() => void archive(p.id, true)}
                        className="cursor-pointer font-semibold text-stone-500 hover:text-stone-900"
                      >
                        {t('pickup.archive')}
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => void archive(p.id, false)}
                        className="cursor-pointer font-semibold text-orange-600 hover:text-orange-800"
                      >
                        {t('pickup.unarchive')}
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => setConfirmDeleteId(p.id)}
                      aria-label={t('pickup.delete')}
                      title={t('pickup.delete')}
                      className="inline-flex cursor-pointer items-center gap-1 font-semibold text-red-600 transition hover:text-red-700"
                    >
                      <IconTrash size={12} />
                      <span>{t('pickup.delete')}</span>
                    </button>
                  </>
                )}
              </div>
            )}
          </li>
        ))}
      </ul>
    </div>
  )
}
