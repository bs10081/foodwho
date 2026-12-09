import { Hono } from 'hono'
import { z } from 'zod'
import type { AppEnv } from '../app.ts'
import { isAdminEmail, requireUser } from '../auth/session.ts'
import { resolveMapsUrl } from '../ai/mapurl.ts'
import {
  buildStoreMapsUrl,
  getMenu,
  lookupOrCreateStore,
  normalizeUserMapsUrl,
  resolveStoreFromMapsUrl,
  searchStores,
  upsertMenu,
} from '../ai/storelink.ts'

const linkSchema = z.object({ mapsUrl: z.string().trim().min(8).max(500) })
const lookupSchema = z.object({ name: z.string().trim().min(1).max(80) })

const createMyStoreSchema = z.object({
  name: z.string().trim().min(1).max(80),
  mapsUrl: z.string().trim().max(500).nullable().optional(),
  menuUrl: z.string().trim().max(500).nullable().optional(),
})

const patchStoreSchema = z.object({
  name: z.string().trim().min(1).max(80).optional(),
  mapsUrl: z.string().trim().max(500).nullable().optional(),
  menuUrl: z.string().trim().max(500).nullable().optional(),
})

function normalizeMenuUrl(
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
    if (!parsed.hostname || !parsed.hostname.includes('.')) return { ok: false }
    return { ok: true, value: parsed.toString() }
  } catch {
    return { ok: false }
  }
}

function parseAliases(raw: string | null | undefined): string[] {
  if (!raw) return []
  try {
    const parsed = JSON.parse(raw) as unknown
    return Array.isArray(parsed)
      ? parsed.filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
      : []
  } catch {
    return []
  }
}

/**
 * Store autocomplete, lookup (ID-Only Places), Google Maps link resolution,
 * and personal favorite stores management.
 * Compliance: ONLY place IDs and user-provided data (store names, user-pasted
 * Maps URLs, shared menus, user-submitted menu URLs) are persisted.
 */
export const stores = new Hono<AppEnv>()

stores.use('*', requireUser)

stores.get('/search', async (c) => {
  const q = (c.req.query('q') ?? '').slice(0, 80)
  const list = await searchStores(c.env, q, 8)
  return c.json({ stores: list })
})

/**
 * Personal favorite stores + stores the current user has posted with
 * (so users can easily edit official store names, Maps links & menu URLs).
 */
stores.get('/mine', async (c) => {
  const user = c.get('user')
  const rows = await c.env.DB.prepare(
    `SELECT s.id, s.canonical_name, s.aliases, s.place_id, s.maps_url,
            sm.menu_url AS sm_menu_url, sm.items AS sm_items,
            uf.created_at AS fav_at,
            (SELECT COUNT(*) FROM posts p WHERE p.store_id = s.id AND p.author_id = ?1 AND p.hidden_at IS NULL) AS my_posts,
            (SELECT MAX(p.created_at) FROM posts p WHERE p.store_id = s.id AND p.author_id = ?1 AND p.hidden_at IS NULL) AS last_used
       FROM stores s
       LEFT JOIN user_favorite_stores uf ON uf.store_id = s.id AND uf.user_id = ?1
       LEFT JOIN store_menu sm ON sm.store_id = s.id
      WHERE uf.user_id IS NOT NULL
         OR EXISTS (SELECT 1 FROM posts p WHERE p.store_id = s.id AND p.author_id = ?1 AND p.hidden_at IS NULL)
      ORDER BY (uf.created_at IS NULL), COALESCE(uf.created_at, last_used, s.created_at) DESC
      LIMIT 60`,
  )
    .bind(user.id)
    .all<{
      id: string
      canonical_name: string
      aliases: string | null
      place_id: string | null
      maps_url: string | null
      sm_menu_url: string | null
      sm_items: string | null
      fav_at: number | null
      my_posts: number
      last_used: number | null
    }>()

  const items = await Promise.all(
    (rows.results ?? []).map(async (s) => {
      let menuUrl = s.sm_menu_url ?? null
      let menuCount = 0
      if (s.sm_items) {
        try {
          const parsed = JSON.parse(s.sm_items) as unknown
          if (Array.isArray(parsed)) menuCount = parsed.length
        } catch {
          /* ignore */
        }
      }
      if (!menuUrl || menuCount === 0) {
        const fb = await getMenu(c.env, s.id)
        if (fb) {
          if (!menuUrl) menuUrl = fb.menu_url ?? null
          if (menuCount === 0) menuCount = fb.items.length
        }
      }
      return {
        id: s.id,
        canonical_name: s.canonical_name,
        aliases: parseAliases(s.aliases),
        maps_url: s.maps_url ?? null,
        resolved_maps_url: buildStoreMapsUrl(s),
        menu_url: menuUrl,
        menu_count: menuCount,
        is_favorite: s.fav_at != null,
        my_posts: Number(s.my_posts ?? 0),
      }
    }),
  )

  return c.json({ stores: items })
})

/** Create or bookmark a favorite store with optional user-submitted Google Maps & menu URLs. */
stores.post('/mine', async (c) => {
  const user = c.get('user')
  const parsed = createMyStoreSchema.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return c.json({ error: 'invalid_body' }, 400)

  const normMaps = normalizeUserMapsUrl(parsed.data.mapsUrl)
  if (!normMaps.ok) return c.json({ error: 'invalid_maps_url' }, 400)
  const normMenu = normalizeMenuUrl(parsed.data.menuUrl)
  if (!normMenu.ok) return c.json({ error: 'invalid_menu_url' }, 400)

  const resolved = await lookupOrCreateStore(c.env, parsed.data.name)
  const storeId = resolved.store.id

  // Update maps_url (and try extracting place_id from user-submitted Maps link)
  if (normMaps.value) {
    let extractedPlaceId: string | null = null
    try {
      const info = await resolveMapsUrl(normMaps.value)
      if (info.placeId) extractedPlaceId = info.placeId
    } catch {
      /* keep user maps_url even if short-link redirect fails */
    }
    await c.env.DB.prepare(
      `UPDATE stores
          SET maps_url = ?,
              place_id = COALESCE(?, place_id)
        WHERE id = ?`,
    )
      .bind(normMaps.value, extractedPlaceId, storeId)
      .run()
  }

  if (normMenu.value) {
    const existingMenu = await getMenu(c.env, storeId)
    await upsertMenu(c.env, storeId, existingMenu?.items ?? [], user.id, normMenu.value)
  }

  await c.env.DB.prepare(
    `INSERT INTO user_favorite_stores (user_id, store_id, created_at)
     VALUES (?, ?, ?)
     ON CONFLICT (user_id, store_id) DO NOTHING`,
  )
    .bind(user.id, storeId, Date.now())
    .run()

  return c.json({ id: storeId, ok: true }, 201)
})

/** Edit a store's official name, Google Maps URL, or online menu URL. */
stores.patch('/:id', async (c) => {
  const user = c.get('user')
  const storeId = c.req.param('id')
  const parsed = patchStoreSchema.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return c.json({ error: 'invalid_body' }, 400)

  const existing = await c.env.DB.prepare(
    'SELECT id, canonical_name, aliases, place_id, maps_url FROM stores WHERE id = ?',
  )
    .bind(storeId)
    .first<{
      id: string
      canonical_name: string
      aliases: string | null
      place_id: string | null
      maps_url: string | null
    }>()
  if (!existing) return c.json({ error: 'not_found' }, 404)

  const admin = isAdminEmail(c.env, user.email)
  if (!admin) {
    const allowed = await c.env.DB.prepare(
      `SELECT 1 AS ok
         WHERE EXISTS (SELECT 1 FROM user_favorite_stores WHERE user_id = ?1 AND store_id = ?2)
            OR EXISTS (SELECT 1 FROM posts WHERE author_id = ?1 AND store_id = ?2)`,
    )
      .bind(user.id, storeId)
      .first<{ ok: number }>()
    if (!allowed) return c.json({ error: 'forbidden' }, 403)
  }

  const sets: string[] = []
  const binds: (string | number | null)[] = []

  if (parsed.data.name !== undefined && parsed.data.name !== existing.canonical_name) {
    const aliases = parseAliases(existing.aliases)
    if (
      existing.canonical_name &&
      !aliases.some((a) => a.toLowerCase() === existing.canonical_name.toLowerCase())
    ) {
      aliases.push(existing.canonical_name)
    }
    sets.push('canonical_name = ?', 'aliases = ?')
    binds.push(parsed.data.name, JSON.stringify(aliases.slice(0, 12)))
  }

  if (parsed.data.mapsUrl !== undefined) {
    const normMaps = normalizeUserMapsUrl(parsed.data.mapsUrl)
    if (!normMaps.ok) return c.json({ error: 'invalid_maps_url' }, 400)
    sets.push('maps_url = ?')
    binds.push(normMaps.value)
    if (normMaps.value) {
      try {
        const info = await resolveMapsUrl(normMaps.value)
        if (info.placeId) {
          sets.push('place_id = ?')
          binds.push(info.placeId)
        }
      } catch {
        /* keep user-provided maps_url */
      }
    }
  }

  if (sets.length > 0) {
    binds.push(storeId)
    await c.env.DB.prepare(`UPDATE stores SET ${sets.join(', ')} WHERE id = ?`)
      .bind(...binds)
      .run()
  }

  if (parsed.data.menuUrl !== undefined) {
    const normMenu = normalizeMenuUrl(parsed.data.menuUrl)
    if (!normMenu.ok) return c.json({ error: 'invalid_menu_url' }, 400)
    const existingMenu = await getMenu(c.env, storeId)
    if (normMenu.value) {
      await upsertMenu(c.env, storeId, existingMenu?.items ?? [], user.id, normMenu.value)
    } else {
      await c.env.DB.prepare('UPDATE store_menu SET menu_url = NULL WHERE store_id = ?')
        .bind(storeId)
        .run()
        .catch(() => {})
    }
  }

  // Ensure the edited store stays in the user's favorites list
  await c.env.DB.prepare(
    `INSERT INTO user_favorite_stores (user_id, store_id, created_at)
     VALUES (?, ?, ?)
     ON CONFLICT (user_id, store_id) DO NOTHING`,
  )
    .bind(user.id, storeId, Date.now())
    .run()

  return c.json({ ok: true })
})

/** Remove a store from the user's favorites (and hard-delete if completely unreferenced). */
stores.delete('/mine/:id', async (c) => {
  const user = c.get('user')
  const storeId = c.req.param('id')

  await c.env.DB.prepare(
    'DELETE FROM user_favorite_stores WHERE user_id = ? AND store_id = ?',
  )
    .bind(user.id, storeId)
    .run()

  // Only hard-delete the store row if zero posts & zero other users reference it
  const refs = await c.env.DB.prepare(
    `SELECT
       (SELECT COUNT(*) FROM posts WHERE store_id = ?1) AS post_refs,
       (SELECT COUNT(*) FROM user_favorite_stores WHERE store_id = ?1) AS fav_refs`,
  )
    .bind(storeId)
    .first<{ post_refs: number; fav_refs: number }>()

  let deleted = false
  if (refs && Number(refs.post_refs) === 0 && Number(refs.fav_refs) === 0) {
    await c.env.DB.batch([
      c.env.DB.prepare('DELETE FROM store_menu WHERE store_id = ?').bind(storeId),
      c.env.DB.prepare('DELETE FROM stores WHERE id = ?').bind(storeId),
    ])
    deleted = true
  }

  return c.json({ ok: true, deleted })
})

stores.post('/lookup', async (c) => {
  const parsed = lookupSchema.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return c.json({ error: 'invalid_body' }, 400)
  const result = await lookupOrCreateStore(c.env, parsed.data.name)
  return c.json(result)
})

stores.post('/resolve-link', async (c) => {
  const parsed = linkSchema.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return c.json({ error: 'invalid_body' }, 400)
  const linked = await resolveStoreFromMapsUrl(c.env, parsed.data.mapsUrl)
  if (!linked) return c.json({ error: 'unrecognized_link' }, 422)
  return c.json(linked)
})
