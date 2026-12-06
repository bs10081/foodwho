/**
 * Store resolution from a user-pasted Google Maps link + shared store-menu
 * read/write helpers (R3 AI enhancement).
 *
 * Compliance: everything persisted here is either a place ID (exempt from
 * Places storage limits) or USER-PROVIDED data (the slug inside the pasted
 * URL, menu items typed/OCR'd by authors). No Google response payload is
 * ever stored — see the storage rules in places.ts.
 */
import { resolveMapsUrl } from './mapurl.ts'
import { resolveStore } from './extract.ts'

export type StoreShape = {
  id: string
  canonical_name: string
  created: boolean
  place_id: string | null
  enriched_at: number | null
}

export type MenuShape = {
  items: { name: string; qty: number; note?: string | null }[]
  updated_at: number
  updated_by: string | null
}

async function findStoreByPlaceId(env: Env, placeId: string): Promise<StoreShape | null> {
  const row = await env.DB
    .prepare('SELECT id, canonical_name, place_id, enriched_at FROM stores WHERE place_id = ?')
    .bind(placeId)
    .first<StoreShape>()
  return row ?? null
}

/** Read a store's shared menu (null when none). */
export async function getMenu(env: Env, storeId: string): Promise<MenuShape | null> {
  const row = await env.DB
    .prepare('SELECT items, updated_at, updated_by FROM store_menu WHERE store_id = ?')
    .bind(storeId)
    .first<{ items: string; updated_at: number; updated_by: string | null }>()
  if (!row) return null
  let items: MenuShape['items']
  try {
    const parsed = JSON.parse(row.items) as unknown
    items = Array.isArray(parsed)
      ? parsed.filter(
          (it): it is { name: string; qty: number; note?: string | null } =>
            !!it && typeof (it as { name?: unknown }).name === 'string',
        )
      : []
  } catch {
    items = []
  }
  return { items, updated_at: row.updated_at, updated_by: row.updated_by }
}

/** Upsert a store's shared menu (any signed-in user may update). */
export async function upsertMenu(
  env: Env,
  storeId: string,
  items: MenuShape['items'],
  userId: string,
): Promise<void> {
  await env.DB
    .prepare(
      `INSERT INTO store_menu (store_id, items, updated_at, updated_by)
       VALUES (?, ?, ?, ?)
       ON CONFLICT (store_id) DO UPDATE SET
         items = excluded.items,
         updated_at = excluded.updated_at,
         updated_by = excluded.updated_by`,
    )
    .bind(storeId, JSON.stringify(items), Date.now(), userId)
    .run()
}

/**
 * Resolve a pasted Maps link to a store row (+ its menu).
 * Order: place-ID exact match → slug find-or-create (attaching the place ID
 * when newly created) → null when the link carries neither.
 */
export async function resolveStoreFromMapsUrl(
  env: Env,
  rawUrl: string,
): Promise<{ store: StoreShape; menu: MenuShape | null } | null> {
  const info = await resolveMapsUrl(rawUrl)
  if (!info.placeId && !info.slug) return null

  let store: StoreShape | null = info.placeId
    ? await findStoreByPlaceId(env, info.placeId)
    : null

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
  const menu = await getMenu(env, store.id)
  return { store, menu }
}