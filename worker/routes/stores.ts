import { Hono } from 'hono'
import { z } from 'zod'
import type { AppEnv } from '../app.ts'
import { getSessionUser, isAdminEmail, requireUser } from '../auth/session.ts'
import { resolveMapsUrl } from '../ai/mapurl.ts'
import {
  buildStoreMapsUrl,
  getMenu,
  lookupOrCreateStore,
  lookupStoreReadOnly,
  normalizeUserMapsUrl,
  previewStoreFromMapsUrl,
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

const menuItemInputSchema = z.object({
  name: z.string().trim().min(1).max(200),
  price: z.number().int().min(0).max(10000).nullable().optional(),
  note: z.string().trim().max(200).nullable().optional(),
})

const patchStoreSchema = z.object({
  name: z.string().trim().min(1).max(80).optional(),
  mapsUrl: z.string().trim().max(500).nullable().optional(),
  menuUrl: z.string().trim().max(500).nullable().optional(),
  menuItems: z.array(menuItemInputSchema).max(120).optional(),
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
const CONSENSUS_APPLY_THRESHOLD = 3
const CONSENSUS_REJECT_THRESHOLD = -3
const RECENT_BUYER_WINDOW_MS = 30 * 24 * 3600_000

const createProposalSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('identity'),
    name: z.string().trim().min(1).max(80),
    mapsUrl: z.string().trim().max(500).nullable().optional(),
    menuUrl: z.string().trim().max(500).nullable().optional(),
    note: z.string().trim().max(200).nullable().optional(),
  }),
  z.object({
    kind: z.literal('menu'),
    items: z.array(menuItemInputSchema).min(1).max(120),
    note: z.string().trim().max(200).nullable().optional(),
  }),
])

const voteProposalSchema = z.object({
  vote: z.union([z.literal(1), z.literal(-1)]),
})

async function computeVoteWeight(env: Env, userId: string, storeId: string): Promise<number> {
  const since = Date.now() - RECENT_BUYER_WINDOW_MS
  const row = await env.DB.prepare(
    `SELECT 1 AS ok
       FROM orders o
       JOIN posts p ON p.id = o.post_id
      WHERE p.store_id = ?1
        AND o.status = 'settled'
        AND o.updated_at >= ?2
        AND (o.buyer_id = ?3 OR o.runner_id = ?3)
      LIMIT 1`,
  )
    .bind(storeId, since, userId)
    .first<{ ok: number }>()
    .catch(() => null)
  return row ? 2 : 1
}

async function applyStoreProposal(
  env: Env,
  storeId: string,
  kind: 'identity' | 'menu',
  payload: Record<string, unknown>,
  actorUserId: string,
): Promise<void> {
  if (kind === 'identity') {
    const existing = await env.DB.prepare(
      'SELECT canonical_name, aliases FROM stores WHERE id = ?',
    )
      .bind(storeId)
      .first<{ canonical_name: string; aliases: string | null }>()
    if (!existing) return

    const nextName = typeof payload.name === 'string' ? payload.name.trim() : existing.canonical_name
    const sets: string[] = []
    const binds: (string | number | null)[] = []

    if (nextName && nextName !== existing.canonical_name) {
      const aliases = parseAliases(existing.aliases)
      if (
        existing.canonical_name &&
        !aliases.some((a) => a.toLowerCase() === existing.canonical_name.toLowerCase())
      ) {
        aliases.push(existing.canonical_name)
      }
      sets.push('canonical_name = ?', 'aliases = ?')
      binds.push(nextName, JSON.stringify(aliases.slice(0, 12)))
    }

    if ('mapsUrl' in payload) {
      const mUrl = typeof payload.mapsUrl === 'string' && payload.mapsUrl.trim() ? payload.mapsUrl.trim() : null
      sets.push('maps_url = ?')
      binds.push(mUrl)
      if (mUrl) {
        try {
          const info = await resolveMapsUrl(mUrl)
          if (info.placeId) {
            sets.push('place_id = ?')
            binds.push(info.placeId)
          }
        } catch {
          /* keep user maps_url */
        }
      }
    }

    if (sets.length > 0) {
      binds.push(storeId)
      await env.DB.prepare(`UPDATE stores SET ${sets.join(', ')} WHERE id = ?`)
        .bind(...binds)
        .run()
    }

    if ('menuUrl' in payload) {
      const menuUrl =
        typeof payload.menuUrl === 'string' && payload.menuUrl.trim() ? payload.menuUrl.trim() : null
      const existingMenu = await getMenu(env, storeId)
      if (menuUrl || (existingMenu?.items.length ?? 0) > 0) {
        await upsertMenu(env, storeId, existingMenu?.items ?? [], actorUserId, menuUrl)
      }
    }
  } else if (kind === 'menu') {
    const rawItems = Array.isArray(payload.items)
      ? (payload.items as { name: string; price?: number | null; note?: string | null }[])
      : []
    const existingMenu = await getMenu(env, storeId)
    await upsertMenu(env, storeId, rawItems, actorUserId, existingMenu?.menu_url ?? null)
  }
}

export const stores = new Hono<AppEnv>()

/** Public Shared Campus Store Wiki directory (anonymous-readable). */
stores.get('/wiki', async (c) => {
  const q = (c.req.query('q') ?? '').trim().toLowerCase()
  const rows = await c.env.DB.prepare(
    `SELECT s.id, s.canonical_name, s.aliases, s.place_id, s.maps_url,
            sm.menu_url AS sm_menu_url, sm.items AS sm_items,
            (SELECT COUNT(*) FROM posts p WHERE p.store_id = s.id AND p.hidden_at IS NULL) AS post_count,
            (SELECT COUNT(*) FROM store_proposals sp WHERE sp.store_id = s.id AND sp.status = 'open') AS open_proposals,
            (SELECT COUNT(DISTINCT pmi.r2_key) FROM post_menu_images pmi JOIN posts p ON p.id = pmi.post_id WHERE p.store_id = s.id AND p.hidden_at IS NULL) AS photo_count
       FROM stores s
       LEFT JOIN store_menu sm ON sm.store_id = s.id
      ORDER BY post_count DESC, open_proposals DESC, s.created_at DESC
      LIMIT 120`,
  )
    .all<{
      id: string
      canonical_name: string
      aliases: string | null
      place_id: string | null
      maps_url: string | null
      sm_menu_url: string | null
      sm_items: string | null
      post_count: number
      open_proposals: number
      photo_count: number
    }>()

  const list = (rows.results ?? [])
    .filter((s) => {
      if (!q) return true
      if (s.canonical_name.toLowerCase().includes(q)) return true
      return parseAliases(s.aliases).some((a) => a.toLowerCase().includes(q))
    })
    .map((s) => {
      let menuCount = 0
      if (s.sm_items) {
        try {
          const parsed = JSON.parse(s.sm_items) as unknown
          if (Array.isArray(parsed)) menuCount = parsed.length
        } catch {
          /* ignore */
        }
      }
      return {
        id: s.id,
        canonical_name: s.canonical_name,
        aliases: parseAliases(s.aliases),
        has_custom_maps: Boolean(s.maps_url),
        resolved_maps_url: buildStoreMapsUrl(s),
        menu_url: s.sm_menu_url ?? null,
        menu_count: menuCount,
        photo_count: Number(s.photo_count ?? 0),
        post_count: Number(s.post_count ?? 0),
        open_proposals: Number(s.open_proposals ?? 0),
      }
    })

  return c.json({ stores: list })
})

/** Public Shared Campus Store Wiki detail (current info + open & applied community proposals). */
stores.get('/:id/wiki', async (c) => {
  const storeId = c.req.param('id')
  const session = await getSessionUser(c.env, c.req.raw.headers)
  const uid = session?.user?.id ?? ''

  const store = await c.env.DB.prepare(
    'SELECT id, canonical_name, aliases, place_id, maps_url, created_at FROM stores WHERE id = ?',
  )
    .bind(storeId)
    .first<{
      id: string
      canonical_name: string
      aliases: string | null
      place_id: string | null
      maps_url: string | null
      created_at: number
    }>()
  if (!store) return c.json({ error: 'not_found' }, 404)

  const [resolvedMenu, imgRows, propRows, contribRows, myWeight] = await Promise.all([
    getMenu(c.env, storeId),
    c.env.DB.prepare(
      `SELECT DISTINCT pmi.r2_key, pmi.created_at
         FROM post_menu_images pmi
         JOIN posts p ON p.id = pmi.post_id
        WHERE p.store_id = ?1 AND p.hidden_at IS NULL
        ORDER BY pmi.created_at DESC
        LIMIT 8`,
    )
      .bind(storeId)
      .all<{ r2_key: string }>()
      .catch(() => ({ results: [] as { r2_key: string }[] })),
    c.env.DB.prepare(
      `SELECT sp.id, sp.kind, sp.payload, sp.note, sp.status, sp.applied_at, sp.created_at,
              u.name AS proposer_name,
              COALESCE((SELECT SUM(v.vote * v.weight) FROM store_proposal_votes v WHERE v.proposal_id = sp.id), 0) AS score,
              COALESCE((SELECT COUNT(*) FROM store_proposal_votes v WHERE v.proposal_id = sp.id AND v.vote = 1), 0) AS upvotes,
              COALESCE((SELECT COUNT(*) FROM store_proposal_votes v WHERE v.proposal_id = sp.id AND v.vote = -1), 0) AS downvotes,
              (SELECT v.vote FROM store_proposal_votes v WHERE v.proposal_id = sp.id AND v.user_id = ?2) AS my_vote
         FROM store_proposals sp
         JOIN user u ON u.id = sp.proposer_id
        WHERE sp.store_id = ?1 AND sp.status IN ('open', 'applied')
        ORDER BY CASE WHEN sp.status = 'open' THEN 0 ELSE 1 END, score DESC, sp.created_at DESC
        LIMIT 30`,
    )
      .bind(storeId, uid)
      .all<{
        id: string
        kind: 'identity' | 'menu'
        payload: string
        note: string | null
        status: string
        applied_at: number | null
        created_at: number
        proposer_name: string
        score: number
        upvotes: number
        downvotes: number
        my_vote: number | null
      }>()
      .catch(() => ({ results: [] as never[] })),
    c.env.DB.prepare(
      `SELECT DISTINCT u.name
         FROM store_proposals sp
         JOIN user u ON u.id = sp.proposer_id
        WHERE sp.store_id = ?1 AND sp.status = 'applied'
        ORDER BY sp.applied_at DESC
        LIMIT 8`,
    )
      .bind(storeId)
      .all<{ name: string }>()
      .catch(() => ({ results: [] as { name: string }[] })),
    uid ? computeVoteWeight(c.env, uid, storeId) : Promise.resolve(1),
  ])

  const proposals = (propRows.results ?? []).map((p) => {
    let parsedPayload: Record<string, unknown> = {}
    try {
      parsedPayload = JSON.parse(p.payload) as Record<string, unknown>
    } catch {
      /* ignore */
    }
    return {
      id: p.id,
      kind: p.kind,
      payload: parsedPayload,
      note: p.note,
      status: p.status,
      applied_at: p.applied_at,
      created_at: p.created_at,
      proposer_name: p.proposer_name,
      score: Number(p.score ?? 0),
      upvotes: Number(p.upvotes ?? 0),
      downvotes: Number(p.downvotes ?? 0),
      my_vote: p.my_vote === 1 ? 1 : p.my_vote === -1 ? -1 : 0,
    }
  })

  return c.json({
    store: {
      id: store.id,
      canonical_name: store.canonical_name,
      aliases: parseAliases(store.aliases),
      maps_url: store.maps_url ?? null,
      resolved_maps_url: buildStoreMapsUrl(store),
      menu_url: resolvedMenu?.menu_url ?? null,
      menu_items: resolvedMenu?.items ?? [],
      menu_images: (imgRows.results ?? []).map((im) => ({
        r2_key: im.r2_key,
        url: `/api/media/${im.r2_key}`,
      })),
      contributors: (contribRows.results ?? []).map((r) => r.name),
    },
    consensus_threshold: CONSENSUS_APPLY_THRESHOLD,
    my_vote_weight: myWeight,
    proposals,
  })
})

stores.use('*', requireUser)

/** Submit a community store proposal (cold-start or admin auto-applies; otherwise opens for consensus voting). */
stores.post('/:id/proposals', async (c) => {
  const user = c.get('user')
  const storeId = c.req.param('id')
  const parsed = createProposalSchema.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return c.json({ error: 'invalid_body', issues: parsed.error.issues }, 400)

  const store = await c.env.DB.prepare('SELECT id, maps_url FROM stores WHERE id = ?')
    .bind(storeId)
    .first<{ id: string; maps_url: string | null }>()
  if (!store) return c.json({ error: 'not_found' }, 404)

  let payloadObj: Record<string, unknown>
  let coldStart = false

  if (parsed.data.kind === 'identity') {
    const normMaps = normalizeUserMapsUrl(parsed.data.mapsUrl)
    if (!normMaps.ok) return c.json({ error: 'invalid_maps_url' }, 400)
    const normMenu = normalizeMenuUrl(parsed.data.menuUrl)
    if (!normMenu.ok) return c.json({ error: 'invalid_menu_url' }, 400)
    payloadObj = {
      name: parsed.data.name,
      mapsUrl: normMaps.value,
      menuUrl: normMenu.value,
    }
    coldStart = !store.maps_url && Boolean(normMaps.value)
  } else {
    payloadObj = { items: parsed.data.items }
    const existingMenu = await getMenu(c.env, storeId)
    coldStart = !existingMenu || existingMenu.items.length === 0
  }

  const now = Date.now()
  const proposalId = `sp-${crypto.randomUUID()}`
  const admin = isAdminEmail(c.env, user.email)
  const weight = await computeVoteWeight(c.env, user.id, storeId)
  const autoApply = admin || coldStart

  await c.env.DB.batch([
    c.env.DB.prepare(
      `INSERT INTO store_proposals (id, store_id, proposer_id, kind, payload, note, status, applied_at, created_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)`,
    ).bind(
      proposalId,
      storeId,
      user.id,
      parsed.data.kind,
      JSON.stringify(payloadObj),
      parsed.data.note?.trim() || null,
      autoApply ? 'applied' : 'open',
      autoApply ? now : null,
      now,
    ),
    c.env.DB.prepare(
      `INSERT OR IGNORE INTO store_proposal_votes (proposal_id, user_id, vote, weight, created_at)
       VALUES (?1, ?2, 1, ?3, ?4)`,
    ).bind(proposalId, user.id, weight, now),
  ])

  if (autoApply) {
    await applyStoreProposal(c.env, storeId, parsed.data.kind, payloadObj, user.id)
  }

  return c.json({ id: proposalId, status: autoApply ? 'applied' : 'open', weight, ok: true }, 201)
})

/** Cast or toggle a weighted vote (+1 / -1) on an open store proposal; auto-applies when consensus is reached. */
stores.post('/proposals/:proposalId/vote', async (c) => {
  const user = c.get('user')
  const proposalId = c.req.param('proposalId')
  const parsed = voteProposalSchema.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return c.json({ error: 'invalid_body' }, 400)

  const prop = await c.env.DB.prepare(
    'SELECT id, store_id, proposer_id, kind, payload, status FROM store_proposals WHERE id = ?',
  )
    .bind(proposalId)
    .first<{
      id: string
      store_id: string
      proposer_id: string
      kind: 'identity' | 'menu'
      payload: string
      status: string
    }>()
  if (!prop) return c.json({ error: 'not_found' }, 404)
  if (prop.status !== 'open') return c.json({ error: 'proposal_closed', status: prop.status }, 409)

  const existingVote = await c.env.DB.prepare(
    'SELECT vote FROM store_proposal_votes WHERE proposal_id = ? AND user_id = ?',
  )
    .bind(proposalId, user.id)
    .first<{ vote: number }>()

  const weight = await computeVoteWeight(c.env, user.id, prop.store_id)
  let myVote: number

  if (existingVote && existingVote.vote === parsed.data.vote) {
    await c.env.DB.prepare(
      'DELETE FROM store_proposal_votes WHERE proposal_id = ? AND user_id = ?',
    )
      .bind(proposalId, user.id)
      .run()
    myVote = 0
  } else {
    await c.env.DB.prepare(
      `INSERT INTO store_proposal_votes (proposal_id, user_id, vote, weight, created_at)
       VALUES (?1, ?2, ?3, ?4, ?5)
       ON CONFLICT (proposal_id, user_id) DO UPDATE SET
         vote = excluded.vote,
         weight = excluded.weight,
         created_at = excluded.created_at`,
    )
      .bind(proposalId, user.id, parsed.data.vote, weight, Date.now())
      .run()
    myVote = parsed.data.vote
  }

  const agg = await c.env.DB.prepare(
    `SELECT
       COALESCE(SUM(vote * weight), 0) AS score,
       COALESCE(SUM(CASE WHEN vote = 1 THEN 1 ELSE 0 END), 0) AS upvotes,
       COALESCE(SUM(CASE WHEN vote = -1 THEN 1 ELSE 0 END), 0) AS downvotes
     FROM store_proposal_votes
     WHERE proposal_id = ?`,
  )
    .bind(proposalId)
    .first<{ score: number; upvotes: number; downvotes: number }>()

  const score = Number(agg?.score ?? 0)
  let nextStatus = prop.status

  if (score >= CONSENSUS_APPLY_THRESHOLD) {
    const now = Date.now()
    const payloadObj = JSON.parse(prop.payload) as Record<string, unknown>
    await applyStoreProposal(c.env, prop.store_id, prop.kind, payloadObj, prop.proposer_id)
    await c.env.DB.batch([
      c.env.DB.prepare(
        `UPDATE store_proposals SET status = 'applied', applied_at = ?1 WHERE id = ?2 AND status = 'open'`,
      ).bind(now, proposalId),
      c.env.DB.prepare(
        `UPDATE store_proposals SET status = 'superseded'
          WHERE store_id = ?1 AND kind = ?2 AND id != ?3 AND status = 'open'`,
      ).bind(prop.store_id, prop.kind, proposalId),
    ])
    nextStatus = 'applied'
  } else if (score <= CONSENSUS_REJECT_THRESHOLD) {
    await c.env.DB.prepare(
      `UPDATE store_proposals SET status = 'rejected' WHERE id = ?1 AND status = 'open'`,
    )
      .bind(proposalId)
      .run()
    nextStatus = 'rejected'
  }

  return c.json({
    ok: true,
    status: nextStatus,
    score,
    upvotes: Number(agg?.upvotes ?? 0),
    downvotes: Number(agg?.downvotes ?? 0),
    my_vote: myVote,
    weight,
  })
})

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
      const resolvedMenu = await getMenu(c.env, s.id)
      const menuItems = resolvedMenu?.items ?? []
      const menuUrl = s.sm_menu_url ?? resolvedMenu?.menu_url ?? null

      const imgRows = await c.env.DB.prepare(
        `SELECT DISTINCT pmi.r2_key, pmi.created_at
           FROM post_menu_images pmi
           JOIN posts p ON p.id = pmi.post_id
          WHERE p.store_id = ?1 AND p.hidden_at IS NULL
          ORDER BY pmi.created_at DESC
          LIMIT 6`,
      )
        .bind(s.id)
        .all<{ r2_key: string }>()
        .catch(() => ({ results: [] as { r2_key: string }[] }))

      return {
        id: s.id,
        canonical_name: s.canonical_name,
        aliases: parseAliases(s.aliases),
        maps_url: s.maps_url ?? null,
        resolved_maps_url: buildStoreMapsUrl(s),
        menu_url: menuUrl,
        menu_count: menuItems.length,
        menu_items: menuItems.slice(0, 80),
        menu_images: (imgRows.results ?? []).map((im) => ({
          r2_key: im.r2_key,
          url: `/api/media/${im.r2_key}`,
        })),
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

  if (parsed.data.menuUrl !== undefined || parsed.data.menuItems !== undefined) {
    const normMenu =
      parsed.data.menuUrl !== undefined
        ? normalizeMenuUrl(parsed.data.menuUrl)
        : ({ ok: true as const, value: undefined })
    if (!normMenu.ok) return c.json({ error: 'invalid_menu_url' }, 400)
    const existingMenu = await getMenu(c.env, storeId)
    const nextItems = parsed.data.menuItems ?? existingMenu?.items ?? []
    const nextMenuUrl =
      normMenu.value !== undefined ? normMenu.value : (existingMenu?.menu_url ?? null)
    if (nextItems.length > 0 || nextMenuUrl) {
      await upsertMenu(c.env, storeId, nextItems, user.id, nextMenuUrl)
    } else {
      await c.env.DB.prepare('UPDATE store_menu SET menu_url = NULL, items = ? WHERE store_id = ?')
        .bind('[]', storeId)
        .run()
        .catch(() => {})
    }
  }

  // Ensure the edited store stays in the user's favorites list (skip for admin panel edits)
  if (!admin) {
    await c.env.DB.prepare(
      `INSERT INTO user_favorite_stores (user_id, store_id, created_at)
       VALUES (?, ?, ?)
       ON CONFLICT (user_id, store_id) DO NOTHING`,
    )
      .bind(user.id, storeId, Date.now())
      .run()
  }

  return c.json({ ok: true })
})

/** Admin-only: permanently delete a shared store (detaches any posts, removes menus/favorites/proposals). */
stores.delete('/admin/:id', async (c) => {
  const user = c.get('user')
  if (!isAdminEmail(c.env, user.email)) return c.json({ error: 'forbidden' }, 403)
  const storeId = c.req.param('id')

  const existing = await c.env.DB.prepare('SELECT id FROM stores WHERE id = ?')
    .bind(storeId)
    .first<{ id: string }>()
  if (!existing) return c.json({ error: 'not_found' }, 404)

  await c.env.DB.batch([
    c.env.DB.prepare('UPDATE posts SET store_id = NULL WHERE store_id = ?').bind(storeId),
    c.env.DB.prepare('DELETE FROM store_menu WHERE store_id = ?').bind(storeId),
    c.env.DB.prepare('DELETE FROM user_favorite_stores WHERE store_id = ?').bind(storeId),
    c.env.DB.prepare('DELETE FROM store_proposals WHERE store_id = ?').bind(storeId),
    c.env.DB.prepare('DELETE FROM stores WHERE id = ?').bind(storeId),
  ])

  return c.json({ ok: true, deleted: true })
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
  const result = await lookupStoreReadOnly(c.env, parsed.data.name)
  return c.json(result)
})

stores.post('/resolve-link', async (c) => {
  const parsed = linkSchema.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return c.json({ error: 'invalid_body' }, 400)
  const linked = await previewStoreFromMapsUrl(c.env, parsed.data.mapsUrl)
  if (!linked) return c.json({ error: 'unrecognized_link' }, 422)
  return c.json(linked)
})
