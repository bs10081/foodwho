import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Link } from 'react-router'
import { useTranslation } from 'react-i18next'

import { api, ApiError, type Lab, type PickupPoint } from '../lib/api.ts'
import type { PostKind } from '../lib/feed-types.ts'

type AiItem = { name: string; qty: number; note?: string | null }
type AiResult = {
  draft: {
    storeName: string | null
    items: AiItem[]
    cutoffAt: number | null
    runAt: number | null
  }
  store: { id: string; canonical_name: string } | null
  menu: { items: AiItem[]; updated_at: number } | null
}

/** Compare item chips against a stored menu (name/qty/note). */
function menuItemsEqual(a: AiItem[], b: AiItem[] | null): boolean {
  if (!b) return false
  if (a.length !== b.length) return false
  const norm = (it: AiItem) => `${it.name.trim()}|${it.qty}|${it.note ?? ''}`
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

export function Compose({
  labs,
  defaultLabId,
  defaultArea,
  pickupPoints = [],
  suggestedAreas = [],
  primarySchool = null,
  onPosted,
}: {
  labs: Lab[]
  defaultLabId: string | null
  defaultArea?: string | null
  pickupPoints?: PickupPoint[]
  suggestedAreas?: string[]
  /** R3: the author's primary school membership (null = visitor). */
  primarySchool?: { id: string; name: string } | null
  onPosted: () => void
}) {
  const { t } = useTranslation('feed')
  const [kind, setKind] = useState<PostKind>('offer')
  const [body, setBody] = useState('')
  const [cutoffAt, setCutoffAt] = useState(() => toLocalInputValue(defaultCutoff()))
  const [meetAt, setMeetAt] = useState('')
  // R3: school scope. Members default to their school; visitors post to
  // the open marketplace. 'school' requires a membership server-side.
  const [scope, setScope] = useState<'school' | 'open'>(primarySchool ? 'school' : 'open')
  // R1: the community tag is OPTIONAL — the empty choice (开放媒合) is the
  // default; picking a community posts to that tag as well.
  const [labOverride, setLabOverride] = useState<string | null>(null)
  const labId = labOverride ?? defaultLabId
  // R1 pickup point + coarse area (D4) and self-set errand fee (D3).
  const [pickupPointId, setPickupPointId] = useState('')
  const [area, setArea] = useState(defaultArea ?? '')
  const [fee, setFee] = useState('')
  // R2: optional hard seat cap for offer runs (empty = unlimited).
  const [capacity, setCapacity] = useState('')
  const [status, setStatus] = useState<'idle' | 'posting' | 'posted'>('idle')
  const [error, setError] = useState<string | null>(null)

  // AI draft (confirmed by the author implicitly when posting)
  const [aiStore, setAiStore] = useState<AiResult['store']>(null)
  const [aiItems, setAiItems] = useState<AiItem[]>([])
  const [aiBusy, setAiBusy] = useState(false)
  // R3 AI enhancement: pasted Google Maps link → resolve to a known store and
  // reuse its saved menu; sync checkbox writes the post's items back.
  const [mapsUrl, setMapsUrl] = useState('')
  const [menu, setMenu] = useState<AiResult['menu']>(null)
  const [syncMenu, setSyncMenu] = useState(true)
  const cutoffTouched = useRef(false)
  const meetTouched = useRef(false)
  const linkTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  // R3 Phase 6: menu photo OCR (own local AI preferred, Workers AI fallback).
  const [ocrBusy, setOcrBusy] = useState(false)
  const aiTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  /** Apply a resolved store + menu: prefill store chip and (empty) items. */
  function applyResolved(store: AiResult['store'], menu: AiResult['menu']) {
    setAiStore(store)
    setMenu(menu)
    if (store && menu) {
      setAiItems((prev) => (prev.length > 0 ? prev : menu.items))
    } else if (!store) {
      setMenu(null)
    }
  }

  function scheduleLinkResolve() {
    if (linkTimer.current) clearTimeout(linkTimer.current)
    const url = mapsUrl.trim()
    if (!url) {
      setMenu(null)
      return
    }
    linkTimer.current = setTimeout(async () => {
      try {
        const r = await api<{ store: AiResult['store']; menu: AiResult['menu'] }>(
          '/api/stores/resolve-link',
          { method: 'POST', body: { mapsUrl: url } },
        )
        applyResolved(r.store, r.menu)
      } catch {
        /* link resolution is advisory only */
      }
    }, 600)
  }

  function scheduleParse(text: string) {
    if (aiTimer.current) clearTimeout(aiTimer.current)
    if (text.trim().length < 5) {
      if (!mapsUrl.trim()) {
        setAiStore(null)
        setAiItems([])
        setMenu(null)
      }
      return
    }
    aiTimer.current = setTimeout(async () => {
      setAiBusy(true)
      try {
        const r = await api<AiResult>('/api/ai/parse', {
          method: 'POST',
          body: { text, mapsUrl: mapsUrl.trim() || undefined },
        })
        setAiStore(r.store)
        setMenu(r.menu)
        setAiItems((prev) =>
          prev.length > 0 ? prev : r.draft.items.length > 0 ? r.draft.items : (r.menu?.items ?? []),
        )
        // Advisory time prefill: only until the author touches the fields.
        if (r.draft.cutoffAt && !cutoffTouched.current) {
          setCutoffAt(toLocalInputValue(new Date(r.draft.cutoffAt)))
        }
        if (r.draft.runAt && !meetTouched.current) {
          setMeetAt(toLocalInputValue(new Date(r.draft.runAt)))
        }
      } catch {
        /* AI is advisory only */
      } finally {
        setAiBusy(false)
      }
    }, 800)
  }

  useEffect(
    () => () => {
      if (aiTimer.current) clearTimeout(aiTimer.current)
      if (linkTimer.current) clearTimeout(linkTimer.current)
    },
    [],
  )

  // R3 Phase 6: read a menu photo, OCR it, and prefill the item chips.
  // Best-effort: a failure just means manual entry (the textarea still works).
  async function handleOcrFile(file: File) {
    setOcrBusy(true)
    try {
      const base64 = await readFileAsBase64(file)
      const mimeType =
        file.type === 'image/png' ? 'image/png' : file.type === 'image/webp' ? 'image/webp' : 'image/jpeg'
      const r = await api<{
        storeName: string | null
        items: { name: string; qty: number; note: string | null }[]
      }>('/api/ai/menu-ocr', { method: 'POST', body: { imageBase64: base64, mimeType } })
      if (r.items.length > 0) {
        setAiItems(
          r.items.map((it) => ({ name: it.name, qty: it.qty, note: it.note ?? undefined })),
        )
      }
    } catch {
      /* OCR is advisory only */
    } finally {
      setOcrBusy(false)
    }
  }

  function readFileAsBase64(file: File): Promise<string> {
    return new Promise((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => {
        const result = reader.result as string
        resolve(result.split(',')[1] ?? '')
      }
      reader.onerror = () => reject(reader.error)
      reader.readAsDataURL(file)
    })
  }

  async function submit(e: FormEvent) {
    e.preventDefault()
    setStatus('posting')
    setError(null)
    try {
      await api('/api/posts', {
        method: 'POST',
        body: {
          kind,
          body,
          scope,
          labId: labId || null,
          cutoffAt: kind === 'offer' || cutoffAt ? new Date(cutoffAt).getTime() : null,
          meetAt: meetAt ? new Date(meetAt).getTime() : null,
          storeId: aiStore?.id ?? null,
          items: aiItems.length ? aiItems : undefined,
          updateMenu:
            aiStore && aiItems.length > 0 && syncMenu && !menuItemsEqual(aiItems, menu?.items ?? null)
              ? true
              : undefined,
          pickupPointId: pickupPointId || null,
          area: area.trim() || null,
          feeOffered:
            kind === 'request' && fee !== ''
              ? Math.min(500, Math.max(0, Math.floor(Number(fee)) || 0))
              : null,
          capacity:
            kind === 'offer' && capacity !== ''
              ? Math.min(50, Math.max(1, Math.floor(Number(capacity)) || 1))
              : null,
        },
      })
      setStatus('posted')
      setBody('')
      setAiStore(null)
      setAiItems([])
      setMapsUrl('')
      setMenu(null)
      setSyncMenu(true)
      cutoffTouched.current = false
      meetTouched.current = false
      onPosted()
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
      } else {
        setError(t('compose.error'))
      }
      setStatus('idle')
    }
  }

  return (
    <form onSubmit={submit} className="rounded-lg border border-stone-200 bg-white p-4">
      <h2 className="text-sm font-semibold">{t('compose.title')}</h2>

      <div className="mt-3 flex gap-2">
        {(['offer', 'request'] as const).map((k) => (
          <button
            key={k}
            type="button"
            onClick={() => setKind(k)}
            className={
              kind === k
                ? 'cursor-pointer rounded-md bg-orange-600 px-3 py-1.5 text-sm font-semibold text-white'
                : 'cursor-pointer rounded-md border border-stone-300 bg-white px-3 py-1.5 text-sm hover:bg-stone-50'
            }
          >
            {t(`kind.${k}`)}
          </button>
        ))}
      </div>

      <textarea
        value={body}
        required
        minLength={5}
        maxLength={500}
        rows={3}
        onChange={(e) => {
          setBody(e.target.value)
          scheduleParse(e.target.value)
        }}
        placeholder={t('compose.bodyPlaceholder')}
        className="mt-3 w-full rounded-md border border-stone-300 bg-white px-3 py-2 text-sm"
      />

      {/* R3 Phase 6: menu photo OCR → prefill item chips. */}
      <label className="mt-2 inline-flex cursor-pointer items-center gap-1 rounded-md border border-stone-300 bg-white px-3 py-1.5 text-xs text-stone-600 hover:bg-stone-50">
        📷 {ocrBusy ? t('compose.ocrBusy') : t('compose.ocrButton')}
        <input
          type="file"
          accept="image/jpeg,image/png,image/webp"
          className="hidden"
          onChange={(e) => {
            const f = e.target.files?.[0]
            if (f) void handleOcrFile(f)
            e.target.value = ''
          }}
        />
      </label>

      {/* R3 AI enhancement: paste a Google Maps link → resolve store + menu. */}
      <input
        type="url"
        value={mapsUrl}
        onChange={(e) => {
          setMapsUrl(e.target.value)
          scheduleLinkResolve()
        }}
        placeholder={t('compose.mapsLinkPlaceholder')}
        className="mt-2 w-full rounded-md border border-stone-300 bg-white px-3 py-2 text-sm"
      />

      {(aiStore || aiItems.length > 0 || aiBusy) && (
        <div className="mt-2 rounded-md bg-stone-50 p-2 text-xs">
          <span className="text-stone-500">
            🤖 {aiBusy ? '…' : t('compose.aiHint')}
          </span>
          {aiStore && (
            <span className="ml-2 inline-block rounded bg-stone-800 px-2 py-0.5 font-medium text-white">
              📍 {aiStore.canonical_name}
            </span>
          )}
          {aiItems.length > 0 && (
            <div className="mt-2 flex flex-wrap items-center gap-2">
              {aiItems.map((item, i) => (
                <span
                  key={i}
                  className="inline-flex items-center gap-1 rounded-full border border-stone-300 bg-white px-2 py-0.5"
                >
                  {item.name}
                  {item.qty > 1 ? ` ×${item.qty}` : ''}
                  <button
                    type="button"
                    onClick={() => setAiItems(aiItems.filter((_, j) => j !== i))}
                    className="cursor-pointer text-stone-400 hover:text-red-600"
                  >
                    ✕
                  </button>
                </span>
              ))}
              <input
                placeholder={t('compose.addItem')}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault()
                    const name = e.currentTarget.value.trim()
                    if (name) {
                      setAiItems([...aiItems, { name, qty: 1 }])
                      e.currentTarget.value = ''
                    }
                  }
                }}
                className="w-32 rounded border border-stone-300 bg-white px-2 py-0.5"
              />
            </div>
          )}
          {aiStore && menu && !menuItemsEqual(aiItems, menu.items) && (
            <label className="mt-2 flex items-center gap-2 text-xs text-stone-600">
              <input
                type="checkbox"
                checked={syncMenu}
                onChange={(e) => setSyncMenu(e.target.checked)}
              />
              {t('compose.syncMenuLabel')}
            </label>
          )}
        </div>
      )}

      <div className="mt-3 flex flex-wrap items-center gap-4 text-sm">
        {primarySchool ? (
          <label className="flex items-center gap-2">
            <span className="text-stone-600">{t('compose.scopeLabel')}</span>
            <select
              value={scope}
              onChange={(e) => setScope(e.target.value as 'school' | 'open')}
              className="rounded-md border border-stone-300 bg-white px-2 py-1"
            >
              <option value="school">{t('compose.scopeSchool', { school: primarySchool.name })}</option>
              <option value="open">{t('compose.scopeOpen')}</option>
            </select>
          </label>
        ) : (
          <span className="text-xs text-stone-400">{t('compose.visitorNote')}</span>
        )}
        <label className="flex items-center gap-2">
          <span className="text-stone-600">{t('filter.community')}</span>
          <select
            value={labId ?? ''}
            onChange={(e) => setLabOverride(e.target.value)}
            className="rounded-md border border-stone-300 bg-white px-2 py-1"
          >
            <option value="">{t('filter.noCommunity')}</option>
            {labs.map((lab) => (
              <option key={lab.id} value={lab.id}>
                {lab.name}
              </option>
            ))}
          </select>
        </label>
        <label className="flex items-center gap-2">
          <span className="text-stone-600">{t('compose.areaLabel')}</span>
          <input
            value={area}
            list="compose-areas"
            maxLength={40}
            onChange={(e) => setArea(e.target.value)}
            placeholder={t('compose.areaPlaceholder')}
            className="w-32 rounded-md border border-stone-300 bg-white px-2 py-1"
          />
          <datalist id="compose-areas">
            {[...new Set([...suggestedAreas, area].filter(Boolean))].map((a) => (
              <option key={a} value={a} />
            ))}
          </datalist>
        </label>
        {pickupPoints.length > 0 && (
          <label className="flex items-center gap-2">
            <span className="text-stone-600">{t('compose.pickupLabel')}</span>
            <select
              value={pickupPointId}
              onChange={(e) => {
                setPickupPointId(e.target.value)
                const pp = pickupPoints.find((x) => x.id === e.target.value)
                if (pp?.area) setArea(pp.area)
              }}
              className="rounded-md border border-stone-300 bg-white px-2 py-1"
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
        {kind === 'request' && (
          <label className="flex items-center gap-2">
            <span className="text-stone-600">{t('compose.feeLabel')}</span>
            <input
              type="number"
              min={0}
              max={500}
              value={fee}
              onChange={(e) => setFee(e.target.value)}
              placeholder="0"
              title={t('compose.feeHint')}
              className="w-20 rounded-md border border-stone-300 bg-white px-2 py-1"
            />
          </label>
        )}
        {kind === 'offer' && (
          <label className="flex items-center gap-2">
            <span className="text-stone-600">{t('compose.capacityLabel')}</span>
            <input
              type="number"
              min={1}
              max={50}
              value={capacity}
              onChange={(e) => setCapacity(e.target.value)}
              placeholder={t('compose.capacityPlaceholder')}
              title={t('compose.capacityHint')}
              className="w-20 rounded-md border border-stone-300 bg-white px-2 py-1"
            />
          </label>
        )}
        <label className="flex items-center gap-2">
          <span className="text-stone-600">{t('compose.cutoffLabel')}</span>
          <input
            type="datetime-local"
            value={cutoffAt}
            required={kind === 'offer'}
            onChange={(e) => {
              cutoffTouched.current = true
              setCutoffAt(e.target.value)
            }}
            className="rounded-md border border-stone-300 bg-white px-2 py-1"
          />
        </label>
        <label className="flex items-center gap-2">
          <span className="text-stone-600">{t('compose.meetLabel')}</span>
          <input
            type="datetime-local"
            value={meetAt}
            onChange={(e) => {
              meetTouched.current = true
              setMeetAt(e.target.value)
            }}
            className="rounded-md border border-stone-300 bg-white px-2 py-1"
          />
        </label>
        <button
          type="submit"
          disabled={status === 'posting'}
          className="ml-auto cursor-pointer rounded-md bg-orange-600 px-4 py-2 text-sm font-semibold text-white hover:bg-orange-700 disabled:opacity-50"
        >
          {t('compose.submit')}
        </button>
      </div>

      {status === 'posted' && (
        <p className="mt-2 text-sm text-emerald-700">{t('compose.posted')}</p>
      )}
      <p className="mt-2 text-xs text-stone-500">
        {t('compose.termsBefore')}{' '}
        <Link to="/terms" className="underline hover:text-stone-700">
          {t('termsLink', { ns: 'common' })}
        </Link>
      </p>
      {error && <p className="mt-2 text-sm text-red-700">{error}</p>}
    </form>
  )
}
