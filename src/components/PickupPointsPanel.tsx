import { useCallback, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { api, type PickupPoint } from '../lib/api.ts'

/**
 * R1「我的」— manage your own pickup points (D4): coarse area only,
 * private by default; archiving (soft delete) keeps old posts readable.
 */
export function PickupPointsPanel() {
  const { t } = useTranslation('settings')
  const [items, setItems] = useState<PickupPoint[]>([])
  const [name, setName] = useState('')
  const [area, setArea] = useState('')
  const [vis, setVis] = useState<'private' | 'public'>('private')
  const [busy, setBusy] = useState(false)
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
      await load()
    } catch {
      setErr(true)
    } finally {
      setBusy(false)
    }
  }

  async function archive(id: string, archived: boolean) {
    setErr(false)
    try {
      await api(`/api/pickup-points/${id}`, { method: 'PATCH', body: { archived } })
      await load()
    } catch {
      setErr(true)
    }
  }

  return (
    <div className="rounded-lg border border-stone-200 bg-white p-4">
      <h2 className="text-sm font-semibold">{t('pickup.title')}</h2>
      <p className="mt-1 text-xs text-stone-500">{t('pickup.hint')}</p>

      <div className="mt-3 flex flex-wrap items-center gap-2 text-sm">
        <input
          value={name}
          maxLength={60}
          placeholder={t('pickup.namePlaceholder')}
          onChange={(e) => setName(e.target.value)}
          className="w-44 rounded-md border border-stone-300 bg-white px-2 py-1.5"
        />
        <input
          value={area}
          maxLength={40}
          placeholder={t('pickup.areaPlaceholder')}
          onChange={(e) => setArea(e.target.value)}
          className="w-28 rounded-md border border-stone-300 bg-white px-2 py-1.5"
        />
        <select
          value={vis}
          onChange={(e) => setVis(e.target.value as 'private' | 'public')}
          className="rounded-md border border-stone-300 bg-white px-2 py-1.5"
        >
          <option value="private">{t('pickup.private')}</option>
          <option value="public">{t('pickup.public')}</option>
        </select>
        <button
          onClick={() => void create()}
          disabled={busy || !name.trim()}
          className="cursor-pointer rounded-md bg-orange-600 px-3 py-1.5 text-sm font-semibold text-white hover:bg-orange-700 disabled:opacity-50"
        >
          {t('pickup.add')}
        </button>
      </div>

      {err && <p role="alert" className="mt-2 text-sm text-red-700">{t('pickup.failed')}</p>}

      <ul className="mt-3 space-y-1 text-sm">
        {items.length === 0 && <li className="text-stone-400">{t('pickup.empty')}</li>}
        {items.map((p) => (
          <li
            key={p.id}
            className={`flex flex-wrap items-center gap-2 rounded px-2 py-1 ${p.archived_at ? 'text-stone-400' : ''}`}
          >
            <span>📍 {p.name}</span>
            {p.area && <span className="text-xs text-stone-400">🗺 {p.area}</span>}
            <span className="text-xs text-stone-400">
              {p.visibility === 'public' ? t('pickup.public') : t('pickup.private')}
            </span>
            {p.owner === 'me' && !p.archived_at && (
              <button
                onClick={() => void archive(p.id, true)}
                className="ml-auto cursor-pointer text-xs text-stone-500 underline-offset-2 hover:underline"
              >
                {t('pickup.archive')}
              </button>
            )}
            {p.owner === 'me' && p.archived_at && (
              <button
                onClick={() => void archive(p.id, false)}
                className="ml-auto cursor-pointer text-xs text-stone-500 underline-offset-2 hover:underline"
              >
                {t('pickup.unarchive')}
              </button>
            )}
          </li>
        ))}
      </ul>
    </div>
  )
}
