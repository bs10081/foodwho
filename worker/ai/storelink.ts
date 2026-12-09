/**
 * Store resolution from a user-pasted Google Maps link + shared store-menu
 * read/write helpers + store search/lookup (R3 + v0.7).
 *
 * Compliance: everything persisted here is either a place ID (exempt from
 * Places storage limits) or USER-PROVIDED data (the slug inside the pasted
 * URL, menu items typed/OCR'd by authors, user-submitted menu URLs). No Google
 * response display payload is ever stored — see the storage rules in places.ts.
 */
import { resolveMapsUrl } from './mapurl.ts'
import { findKnownStoreByAlias, resolveStore } from './extract.ts'
import { mapsUrlForPlace } from './mapslink.ts'
import { enrichStore, needsEnrichment } from './places.ts'

export type StoreShape = {
  id: string
  canonical_name: string
  created: boolean
  place_id: string | null
  maps_url?: string | null
  enriched_at: number | null
}

export type PreviewStoreShape = {
  id: string | null
  canonical_name: string
  created: boolean
  place_id: string | null
  maps_url?: string | null
  enriched_at: number | null
}

export type MenuItemRow = {
  name: string
  qty?: number
  price?: number | null
  note?: string | null
}

export type MenuShape = {
  items: MenuItemRow[]
  menu_url?: string | null
  updated_at: number
  updated_by: string | null
}

/** Validate & normalize a user-submitted Google Maps URL. */
export function normalizeUserMapsUrl(
  raw: string | null | undefined,
): { ok: true; value: string | null } | { ok: false } {
  if (raw == null) return { ok: true, value: null }
  const trimmed = raw.trim()
  if (!trimmed) return { ok: true, value: null }
  if (trimmed.length > 500) return { ok: false }
  const withScheme = /^www\./i.test(trimmed) ? `https://${trimmed}` : trimmed
  try {
    const parsed = new URL(withScheme)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return { ok: false }
    const host = parsed.hostname.toLowerCase()
    const isGoogleMapsHost =
      host === 'maps.app.goo.gl' ||
      host === 'goo.gl' ||
      host === 'maps.google.com' ||
      host === 'maps.google.com.tw' ||
      /(^|\.)google\.[a-z.]{2,}$/.test(host)
    if (!isGoogleMapsHost) return { ok: false }
    return { ok: true, value: parsed.toString() }
  } catch {
    return { ok: false }
  }
}

export function buildStoreMapsUrl(store: {
  canonical_name: string
  place_id: string | null
  maps_url?: string | null
}): string {
  if (store.maps_url && store.maps_url.trim()) {
    return store.maps_url.trim()
  }
  if (store.place_id) {
    return mapsUrlForPlace(store.place_id, store.canonical_name)
  }
  const params = new URLSearchParams({
    api: '1',
    query: store.canonical_name,
  })
  return `https://www.google.com/maps/search/?${params.toString()}`
}

async function findStoreByPlaceId(env: Env, placeId: string): Promise<StoreShape | null> {
  const row = await env.DB
    .prepare('SELECT id, canonical_name, place_id, enriched_at FROM stores WHERE place_id = ?')
    .bind(placeId)
    .first<StoreShape>()
  return row ?? null
}

function parseMenuItems(raw: string | null | undefined): MenuItemRow[] {
  if (!raw) return []
  try {
    const parsed = JSON.parse(raw) as unknown
    if (!Array.isArray(parsed)) return []
    return parsed
      .filter(
        (it): it is MenuItemRow =>
          !!it && typeof it === 'object' && typeof (it as { name?: unknown }).name === 'string' && Boolean((it as { name: string }).name.trim()),
      )
      .map((it) => ({
        name: it.name.trim(),
        qty: typeof it.qty === 'number' && it.qty >= 1 ? Math.floor(it.qty) : 1,
        price: typeof it.price === 'number' && Number.isFinite(it.price) ? Math.floor(it.price) : null,
        note: typeof it.note === 'string' && it.note.trim() ? it.note.trim() : null,
      }))
  } catch {
    return []
  }
}

/**
 * Read a store's shared menu (falls back to the most recent post's reference
 * menu / menu_url for that store if store_menu is empty).
 */
export async function getMenu(env: Env, storeId: string): Promise<MenuShape | null> {
  let row: { items: string; menu_url?: string | null; updated_at: number; updated_by: string | null } | null = null
  try {
    row = await env.DB
      .prepare('SELECT items, menu_url, updated_at, updated_by FROM store_menu WHERE store_id = ?')
      .bind(storeId)
      .first<{ items: string; menu_url: string | null; updated_at: number; updated_by: string | null }>()
  } catch {
    row = await env.DB
      .prepare('SELECT items, updated_at, updated_by FROM store_menu WHERE store_id = ?')
      .bind(storeId)
      .first<{ items: string; updated_at: number; updated_by: string | null }>()
  }

  let items = parseMenuItems(row?.items)
  let menuUrl = row?.menu_url ?? null
  let updatedAt = row?.updated_at ?? 0
  const updatedBy = row?.updated_by ?? null

  // Fallback to the latest post's reference menu / online menu URL for this store
  if (items.length === 0 || !menuUrl) {
    const recent = await env.DB
      .prepare(
        `SELECT pm.items AS post_items, pm.updated_at AS pm_updated_at, p.menu_url AS post_menu_url
           FROM posts p
           LEFT JOIN post_menu pm ON pm.post_id = p.id
          WHERE p.store_id = ? AND p.hidden_at IS NULL
            AND (pm.items IS NOT NULL OR p.menu_url IS NOT NULL)
          ORDER BY p.created_at DESC
          LIMIT 1`,
      )
      .bind(storeId)
      .first<{ post_items: string | null; pm_updated_at: number | null; post_menu_url: string | null }>()
      .catch(() => null)
    if (recent) {
      if (items.length === 0 && recent.post_items) {
        items = parseMenuItems(recent.post_items)
        if (!updatedAt && recent.pm_updated_at) updatedAt = recent.pm_updated_at
      }
      if (!menuUrl && recent.post_menu_url) {
        menuUrl = recent.post_menu_url
      }
    }
  }

  if (items.length === 0 && !menuUrl) return null
  return { items, menu_url: menuUrl, updated_at: updatedAt || Date.now(), updated_by: updatedBy }
}

/** Upsert a store's shared menu (any signed-in user may update). */
export async function upsertMenu(
  env: Env,
  storeId: string,
  items: MenuItemRow[],
  userId: string,
  menuUrl?: string | null,
): Promise<void> {
  await env.DB
    .prepare(
      `INSERT INTO store_menu (store_id, items, menu_url, updated_at, updated_by)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (store_id) DO UPDATE SET
         items = excluded.items,
         menu_url = COALESCE(excluded.menu_url, store_menu.menu_url),
         updated_at = excluded.updated_at,
         updated_by = excluded.updated_by`,
    )
    .bind(storeId, JSON.stringify(items), menuUrl ?? null, Date.now(), userId)
    .run()
}

export type StoreSearchResult = {
  id: string
  canonical_name: string
  maps_url: string
  has_place_id: boolean
  menu_url: string | null
  menu_count: number
  menu_items: MenuItemRow[]
}

/** Search our own D1 stores catalog (+ dynamically generated Maps URL & shared menu). */
export async function searchStores(env: Env, rawQuery: string, limit = 8): Promise<StoreSearchResult[]> {
  const q = rawQuery.trim().toLowerCase()
  const rows = await env.DB
    .prepare(
      `SELECT s.id, s.canonical_name, s.aliases, s.place_id, s.maps_url,
              sm.items AS sm_items, sm.menu_url AS sm_menu_url,
              (SELECT COUNT(*) FROM posts p WHERE p.store_id = s.id AND p.hidden_at IS NULL) AS post_count,
              (SELECT MAX(p.created_at) FROM posts p WHERE p.store_id = s.id AND p.hidden_at IS NULL) AS last_used
         FROM stores s
         LEFT JOIN store_menu sm ON sm.store_id = s.id
        ORDER BY last_used DESC NULLS LAST, post_count DESC, s.created_at DESC
        LIMIT 200`,
    )
    .all<{
      id: string
      canonical_name: string
      aliases: string | null
      place_id: string | null
      maps_url: string | null
      sm_items: string | null
      sm_menu_url: string | null
      post_count: number
      last_used: number | null
    }>()

  const all = rows.results ?? []
  const matched = q
    ? all
        .filter((s) => {
          if (s.canonical_name.toLowerCase().includes(q)) return true
          if (s.aliases) {
            try {
              const arr = JSON.parse(s.aliases) as unknown
              if (Array.isArray(arr)) {
                return arr.some((a) => typeof a === 'string' && a.toLowerCase().includes(q))
              }
            } catch {
              /* ignore */
            }
          }
          return false
        })
        .sort((a, b) => {
          // Exact / prefix matches float to the top
          const aName = a.canonical_name.toLowerCase()
          const bName = b.canonical_name.toLowerCase()
          const aRank = aName === q ? 0 : aName.startsWith(q) ? 1 : 2
          const bRank = bName === q ? 0 : bName.startsWith(q) ? 1 : 2
          if (aRank !== bRank) return aRank - bRank
          return (b.post_count ?? 0) - (a.post_count ?? 0)
        })
    : all

  const top = matched.slice(0, limit)
  const out: StoreSearchResult[] = []
  for (const s of top) {
    let items = parseMenuItems(s.sm_items)
    let menuUrl = s.sm_menu_url ?? null
    if (items.length === 0 || !menuUrl) {
      const fb = await getMenu(env, s.id)
      if (fb) {
        if (items.length === 0) items = fb.items
        if (!menuUrl) menuUrl = fb.menu_url ?? null
      }
    }
    out.push({
      id: s.id,
      canonical_name: s.canonical_name,
      maps_url: buildStoreMapsUrl(s),
      has_place_id: Boolean(s.place_id),
      menu_url: menuUrl,
      menu_count: items.length,
      menu_items: items.slice(0, 60),
    })
  }
  return out
}

/**
 * Read-only store lookup for compose drafts: searches existing stores by name/alias
 * without inserting into D1 so half-typed drafts never pollute the shared stores catalog.
 */
export async function lookupStoreReadOnly(
  env: Env,
  name: string,
): Promise<{ store: PreviewStoreShape; maps_url: string; menu_url: string | null; menu: MenuShape | null }> {
  const trimmed = name.trim()
  const known = await findKnownStoreByAlias(env, trimmed)
  if (known) {
    const refreshedRow = await env.DB
      .prepare('SELECT maps_url FROM stores WHERE id = ?')
      .bind(known.id)
      .first<{ maps_url: string | null }>()
      .catch(() => null)
    const store: PreviewStoreShape = {
      ...known,
      created: false,
      maps_url: refreshedRow?.maps_url ?? null,
    }
    const menu = await getMenu(env, known.id)
    return {
      store,
      maps_url: buildStoreMapsUrl(store),
      menu_url: menu?.menu_url ?? null,
      menu,
    }
  }
  const preview: PreviewStoreShape = {
    id: null,
    canonical_name: trimmed,
    created: false,
    place_id: null,
    maps_url: null,
    enriched_at: null,
  }
  return {
    store: preview,
    maps_url: buildStoreMapsUrl(preview),
    menu_url: null,
    menu: null,
  }
}

/**
 * Read-only preview of a pasted Google Maps link for compose drafts:
 * matches an existing store by place_id or slug if present, otherwise returns
 * a preview object (id: null) without writing to D1.
 */
export async function previewStoreFromMapsUrl(
  env: Env,
  rawUrl: string,
): Promise<{ store: PreviewStoreShape; maps_url: string; menu_url: string | null; menu: MenuShape | null } | null> {
  const info = await resolveMapsUrl(rawUrl)
  if (!info.placeId && !info.slug) return null

  const normalizedLink = normalizeUserMapsUrl(rawUrl)
  const validUserUrl = normalizedLink.ok ? normalizedLink.value : null

  let known: StoreShape | null = info.placeId
    ? await findStoreByPlaceId(env, info.placeId)
    : null
  if (!known && info.slug) {
    const byAlias = await findKnownStoreByAlias(env, info.slug)
    if (byAlias) known = { ...byAlias, created: false }
  }

  if (known) {
    const refreshedRow = await env.DB
      .prepare('SELECT maps_url FROM stores WHERE id = ?')
      .bind(known.id)
      .first<{ maps_url: string | null }>()
      .catch(() => null)
    const store: PreviewStoreShape = {
      ...known,
      maps_url: refreshedRow?.maps_url ?? validUserUrl ?? null,
    }
    const menu = await getMenu(env, known.id)
    return {
      store,
      maps_url: buildStoreMapsUrl(store),
      menu_url: menu?.menu_url ?? null,
      menu,
    }
  }

  if (!info.slug) return null
  const preview: PreviewStoreShape = {
    id: null,
    canonical_name: info.slug.trim(),
    created: false,
    place_id: info.placeId ?? null,
    maps_url: validUserUrl,
    enriched_at: null,
  }
  return {
    store: preview,
    maps_url: validUserUrl ?? buildStoreMapsUrl(preview),
    menu_url: null,
    menu: null,
  }
}

/** Resolve or create a store by typed name, enrich ID-Only if needed, and return link + menu. */
export async function lookupOrCreateStore(
  env: Env,
  name: string,
): Promise<{ store: StoreShape; maps_url: string; menu_url: string | null; menu: MenuShape | null }> {
  const store: StoreShape = await resolveStore(env, name.trim())
  if (needsEnrichment(store)) {
    await enrichStore(env, store).catch(() => {})
    const refreshed = await env.DB
      .prepare('SELECT id, canonical_name, place_id, enriched_at FROM stores WHERE id = ?')
      .bind(store.id)
      .first<{ id: string; canonical_name: string; place_id: string | null; enriched_at: number | null }>()
    if (refreshed) {
      store.place_id = refreshed.place_id
      store.enriched_at = refreshed.enriched_at
    }
  }
  const refreshedRow = await env.DB
    .prepare('SELECT maps_url FROM stores WHERE id = ?')
    .bind(store.id)
    .first<{ maps_url: string | null }>()
    .catch(() => null)
  if (refreshedRow) store.maps_url = refreshedRow.maps_url
  const menu = await getMenu(env, store.id)
  return {
    store,
    maps_url: buildStoreMapsUrl(store),
    menu_url: menu?.menu_url ?? null,
    menu,
  }
}

/**
 * Resolve a pasted Maps link to a store row (+ its menu).
 * Order: place-ID exact match → slug find-or-create (attaching the place ID
 * when newly created) → null when the link carries neither.
 */
export async function resolveStoreFromMapsUrl(
  env: Env,
  rawUrl: string,
): Promise<{ store: StoreShape; maps_url: string; menu_url: string | null; menu: MenuShape | null } | null> {
  const info = await resolveMapsUrl(rawUrl)
  if (!info.placeId && !info.slug) return null

  let store: StoreShape | null = info.placeId
    ? await findStoreByPlaceId(env, info.placeId)
    : null

  const normalizedLink = normalizeUserMapsUrl(rawUrl)
  const validUserUrl = normalizedLink.ok ? normalizedLink.value : null

  if (!store) {
    if (!info.slug) return null // place ID without a name and unknown store
    store = await resolveStore(env, info.slug)
    if (store.created && info.placeId) {
      await env.DB
        .prepare('UPDATE stores SET place_id = ?, enriched_at = ? WHERE id = ? AND place_id IS NULL')
        .bind(info.placeId, Date.now(), store.id)
        .run()
      store.place_id = info.placeId
    }
  }
  if (validUserUrl) {
    await env.DB
      .prepare('UPDATE stores SET maps_url = COALESCE(maps_url, ?) WHERE id = ?')
      .bind(validUserUrl, store.id)
      .run()
      .catch(() => {})
    store.maps_url = store.maps_url ?? validUserUrl
  }
  const menu = await getMenu(env, store.id)
  return {
    store,
    maps_url: buildStoreMapsUrl(store),
    menu_url: menu?.menu_url ?? null,
    menu,
  }
}
