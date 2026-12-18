import { Hono } from 'hono'
import type { Context } from 'hono'
import { z } from 'zod'
import type { AppEnv } from '../app.ts'
import { getSessionUser, isAdminEmail, requireUser, type AppUser } from '../auth/session.ts'
import {
  REACTION_EMOJIS,
  emptyReactionCounts,
  getUserSuspension,
  loadEngagementForPosts,
  writeAuditLog,
  type ReactionEmoji,
} from '../moderation/guard.ts'
import {
  isSuspiciouslyTruncated,
  isTranslateRateLimited,
  translateBatch,
  translatePost,
  translateText,
  type TargetLang,
  type TranslateContext,
} from '../ai/translate.ts'
import { mapsUrlForPlace } from '../ai/mapslink.ts'
import { resolveMapsUrl } from '../ai/mapurl.ts'
import { resolveStore } from '../ai/extract.ts'
import { enrichStore, needsEnrichment } from '../ai/places.ts'
import { normalizeUserMapsUrl } from '../ai/storelink.ts'
import { clusterAreas, sanitizeArea, type AreaScope } from '../ai/areas.ts'
import {
  buildOrderConditionalOutboxInsert,
  outboxIdFor,
  sendOutboxJob,
  type NotificationJob,
} from '../notify/outbox.ts'
import {
  ACTIVE_SQL,
  MAX_CAPACITY,
  MEAL_PRICE_MAX,
  conditionalEventStmt,
  orderNotifyJob,
  type OrderStatus,
} from '../orders/core.ts'
import { listUserSchools } from '../auth/school.ts'
import { broadcastRealtime } from '../durable-objects/realtime-hub.ts'
import { sendPush } from '../push/send.ts'
import {
  refreshTelegramPostCards,
  sendTelegramSimpleNotice,
  syncTelegramOrderCards,
} from '../telegram/sync.ts'
import {
  checkGroupChatAccess,
  createGroupMessage,
  deleteGroupMessage,
  listGroupMessages,
  parseSinceMs,
  postGroupSystemMessage,
} from '../chat/group-messages.ts'

const POST_RATE_LIMIT_MS = 120_000 // 1 post / 2 min per user
const FEED_WINDOW_MS = 2 * 24 * 3600_000 // default 48h window for all posts
const RECENT_MATCHED_WINDOW_MS = 7 * 24 * 3600_000 // 7d window for open & matched social-proof posts
const FEED_STATS_KV_KEY = 'feed:stats:v1'
const FEED_STATS_TTL_SEC = 300

async function loadFeedStats(
  env: AppEnv['Bindings'],
  now: number,
): Promise<{ weekMatched: number; totalMatched: number }> {
  try {
    const cached = await env.CACHE.get(FEED_STATS_KV_KEY)
    if (cached) {
      const parsed = JSON.parse(cached) as { weekMatched?: unknown; totalMatched?: unknown }
      if (typeof parsed.weekMatched === 'number' && typeof parsed.totalMatched === 'number') {
        return { weekMatched: parsed.weekMatched, totalMatched: parsed.totalMatched }
      }
    }
  } catch {
    /* fall through to D1 */
  }
  try {
    const weekSince = now - RECENT_MATCHED_WINDOW_MS
    const row = await env.DB.prepare(
      `SELECT
         COALESCE(SUM(CASE WHEN created_at >= ?1 THEN 1 ELSE 0 END), 0) AS week_matched,
         COUNT(*) AS total_matched
       FROM orders
       WHERE status NOT IN ('cancelled', 'expired')`,
    )
      .bind(weekSince)
      .first<{ week_matched: number; total_matched: number }>()
    const stats = {
      weekMatched: Number(row?.week_matched ?? 0),
      totalMatched: Number(row?.total_matched ?? 0),
    }
    try {
      await env.CACHE.put(FEED_STATS_KV_KEY, JSON.stringify(stats), {
        expirationTtl: FEED_STATS_TTL_SEC,
      })
    } catch {
      /* non-fatal */
    }
    return stats
  } catch {
    return { weekMatched: 0, totalMatched: 0 }
  }
}

// R1.5 abuse caps (constants on purpose — raise deliberately, in one
// place, if the open marketplace legitimately needs more):
//   MAX_ACTIVE_POSTS_PER_USER: open/claimed posts one account may hold
//     at a time. MAX_FEE_OFFERED: sane upper bound for the errand fee
//     (NTD). Neither is a security boundary; both cap casual spam.
const MAX_ACTIVE_POSTS_PER_USER = 5
const MAX_FEE_OFFERED = 500

/** Durable-object channel id used to schedule posts without a community
 *  (R1). The DO scans all due posts from D1 regardless of channel, so
 *  this is scheduling-only and keeps the expired/closed terminal states
 *  for community-less posts too. */
const OPEN_MARKETPLACE_CHANNEL = 'open-marketplace'

const structuredItemSchema = z.object({
  name: z.string().trim().min(1).max(200),
  qty: z.number().int().min(1).max(20).default(1),
  price: z.number().int().min(0).max(MEAL_PRICE_MAX).nullable().optional(),
  note: z.string().trim().max(200).nullable().optional(),
  forName: z.string().trim().max(40).nullable().optional(),
  paid: z.boolean().optional(),
})

const menuItemSchema = z.object({
  name: z.string().trim().min(1).max(200),
  price: z.number().int().min(0).max(MEAL_PRICE_MAX).nullable().optional(),
  note: z.string().trim().max(200).nullable().optional(),
})

const menuImageSchema = z.object({
  r2Key: z.string().regex(/^menus\/[a-zA-Z0-9_-]{1,80}\/[a-zA-Z0-9_-]{1,80}\.(jpg|png|webp)$/),
  mimeType: z.enum(['image/jpeg', 'image/png', 'image/webp']),
  width: z.number().int().min(1).max(10_000).nullable().optional(),
  height: z.number().int().min(1).max(10_000).nullable().optional(),
})

/** Normalize & validate an optional external menu URL (strictly http/https). */
function normalizeMenuUrl(raw: string | null | undefined): { ok: true; value: string | null } | { ok: false } {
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

type NormalizedMenuItem = {
  name: string
  price: number | null
  note: string | null
}

function parseMenuItemsJson(raw: string | null | undefined): NormalizedMenuItem[] {
  if (!raw) return []
  try {
    const parsed = JSON.parse(raw) as unknown
    if (!Array.isArray(parsed)) return []
    const out: NormalizedMenuItem[] = []
    for (const it of parsed) {
      if (!it || typeof it !== 'object') continue
      const obj = it as { name?: unknown; price?: unknown; note?: unknown }
      if (typeof obj.name !== 'string' || !obj.name.trim()) continue
      let price: number | null =
        typeof obj.price === 'number' && Number.isFinite(obj.price) && obj.price >= 0
          ? Math.min(MEAL_PRICE_MAX, Math.floor(obj.price))
          : null
      let note: string | null =
        typeof obj.note === 'string' && obj.note.trim() ? obj.note.trim().slice(0, 200) : null
      // Legacy store_menu entries encoded price inside note like "NT$199".
      if (price == null && note) {
        const m = note.match(/^(?:NT\$|\$)?\s*(\d{1,5})\s*元?$/i)
        if (m) {
          price = Math.min(MEAL_PRICE_MAX, Number(m[1]))
          note = null
        }
      }
      out.push({ name: obj.name.trim().slice(0, 200), price, note })
    }
    return out
  } catch {
    return []
  }
}

const createSchema = z.object({
  kind: z.enum(['request', 'offer']),
  body: z.string().trim().min(5).max(500),
  lang: z.enum(['zh-TW', 'en']).default('zh-TW'),
  labId: z.string().regex(/^(lab|college)-[a-z0-9-]+$/).nullable().optional(),
  // R3: school scope. 'school' tags the post with the author's primary
  // school membership (403 without one); 'open' is the community-less
  // open-marketplace post. Omitted = legacy behavior (no school tag),
  // kept so old clients keep working during rollout.
  scope: z.enum(['school', 'open']).optional(),
  meetAt: z.number().int().positive().nullable().optional(),
  cutoffAt: z.number().int().positive().nullable().optional(),
  pickupAt: z.number().int().positive().nullable().optional(),
  storeId: z.string().nullable().optional(),
  storeName: z.string().trim().min(1).max(80).nullable().optional(),
  storeMapsUrl: z.string().trim().max(500).nullable().optional(),
  // R3+R4 AI enhancement: sync reference menu into the store's shared menu.
  updateMenu: z.boolean().optional(),
  area: z.string().trim().min(1).max(40).nullable().optional(),
  pickupPointId: z.string().max(64).nullable().optional(),
  feeOffered: z.number().int().min(0).max(MAX_FEE_OFFERED).nullable().optional(),
  // R2: offer runs may declare a hard seat cap (enforced at join time by a
  // single guarded write, see /:id/join). NULL/omitted = unlimited.
  capacity: z.number().int().min(1).max(MAX_CAPACITY).nullable().optional(),
  // Author's own personal items (included in shopping list / order-sheet).
  items: z.array(structuredItemSchema).max(30).optional(),
  // Dedicated reference menu for this post (browsable for +1, NEVER dumped into order-sheet).
  menuItems: z.array(menuItemSchema).max(300).optional(),
  // Optional external menu URL (e.g. restaurant website) & original uploaded menu images in R2.
  menuUrl: z.string().trim().max(500).nullable().optional(),
  menuImages: z.array(menuImageSchema).max(5).optional(),
})

const editPostSchema = z.object({
  body: z.string().trim().min(5).max(500).optional(),
  meetAt: z.number().int().positive().nullable().optional(),
  cutoffAt: z.number().int().positive().nullable().optional(),
  pickupAt: z.number().int().positive().nullable().optional(),
  area: z.string().trim().max(40).nullable().optional(),
  pickupPointId: z.string().max(64).nullable().optional(),
  feeOffered: z.number().int().min(0).max(MAX_FEE_OFFERED).nullable().optional(),
  capacity: z.number().int().min(1).max(MAX_CAPACITY).nullable().optional(),
  storeId: z.string().nullable().optional(),
  items: z.array(structuredItemSchema).max(30).optional(),
  menuItems: z.array(menuItemSchema).max(300).optional(),
  menuUrl: z.string().trim().max(500).nullable().optional(),
  menuImages: z.array(menuImageSchema).max(5).optional(),
  updateMenu: z.boolean().optional(),
})

const joinSchema = z.object({
  itemText: z.string().trim().max(400).nullable().optional(),
  qty: z.number().int().min(1).max(10).default(1),
  note: z.string().trim().max(200).nullable().optional(),
  priceEst: z.number().int().min(0).max(MEAL_PRICE_MAX).nullable().optional(),
})

function effectiveStatus(row: { status: string; cutoff_at: number | null }, now: number) {
  if (row.status === 'open' && row.cutoff_at != null && row.cutoff_at < now) {
    return 'expired'
  }
  return row.status
}

/**
 * Inbound lab validation: only ids that actually exist in the labs table
 * (currently the four onboarded labs, plus any created via POST /api/labs)
 * are accepted. Anything else -> 4xx at the route, so posts and feed
 * channels can never point at a ghost lab.
 */
async function labExists(env: Env, labId: string): Promise<boolean> {
  const row = await env.DB
    .prepare('SELECT 1 AS ok FROM labs WHERE id = ?')
    .bind(labId)
    .first<{ ok: number }>()
  return Boolean(row)
}

/** R3: inbound school validation (same spirit as labExists). */
async function schoolExists(env: Env, schoolId: string): Promise<boolean> {
  const row = await env.DB
    .prepare('SELECT 1 AS ok FROM schools WHERE id = ?')
    .bind(schoolId)
    .first<{ ok: number }>()
  return Boolean(row)
}

/**
 * R1.5 blocking (0009). A blocks B hides A's posts from B and stops B
 * acting on A's posts; hiding AND acting are applied BOTH ways (see
 * migration note) so a blocked pair neither surfaces each other's posts
 * nor transacts on them (join/help/claim).
 */
async function blockedEitherWay(
  db: D1Database,
  a: string,
  b: string,
): Promise<boolean> {
  const row = await db
    .prepare(
      `SELECT 1 AS ok FROM blocks
        WHERE (user_id = ?1 AND blocked_user_id = ?2)
           OR (user_id = ?2 AND blocked_user_id = ?1)`,
    )
    .bind(a, b)
    .first<{ ok: number }>()
  return Boolean(row)
}

async function assertRateLimit(env: Env, user: AppUser) {
  const last = await env.DB.prepare(
    'SELECT created_at FROM posts WHERE author_id = ? ORDER BY created_at DESC LIMIT 1',
  )
    .bind(user.id)
    .first<{ created_at: number }>()
  if (last && Date.now() - last.created_at < POST_RATE_LIMIT_MS) {
    return {
      limited: true as const,
      retryAfterMs: POST_RATE_LIMIT_MS - (Date.now() - last.created_at),
    }
  }
  return { limited: false as const }
}

/** R1.5: count posts of this author that are still live (open and not
 *  past cutoff, or claimed in-flight). Used for the per-account cap. */
async function countActivePosts(env: Env, userId: string): Promise<number> {
  const row = await env.DB
    .prepare(
      `SELECT COUNT(*) AS n FROM posts
        WHERE author_id = ?
          AND ((status = 'open' AND (cutoff_at IS NULL OR cutoff_at >= ?))
               OR status = 'claimed')`,
    )
    .bind(userId, Date.now())
    .first<{ n: number }>()
  return Number(row?.n ?? 0)
}

export const posts = new Hono<AppEnv>()

async function loadClusteredAreas(env: AppEnv['Bindings'], schoolParam?: string | null) {
  const since = Date.now() - RECENT_MATCHED_WINDOW_MS
  const scope: AreaScope =
    schoolParam === 'open' ? 'open' : schoolParam ? 'school' : 'all'
  const binds: (string | number)[] = [since]
  let postSchoolClause = ''
  if (schoolParam === 'open') {
    postSchoolClause = ' AND school_id IS NULL'
  } else if (schoolParam) {
    binds.push(schoolParam)
    postSchoolClause = ` AND school_id = ?${binds.length}`
  }

  const sql =
    schoolParam === 'open'
      ? `SELECT area, COUNT(*) AS n FROM posts
          WHERE area IS NOT NULL AND hidden_at IS NULL AND created_at > ?1${postSchoolClause}
          GROUP BY area`
      : `SELECT area, COUNT(*) AS n FROM posts
          WHERE area IS NOT NULL AND hidden_at IS NULL AND created_at > ?1${postSchoolClause}
          GROUP BY area
          UNION ALL
          SELECT area, 0 AS n FROM pickup_points
           WHERE visibility = 'public' AND archived_at IS NULL AND area IS NOT NULL`

  const [res, storeRows] = await Promise.all([
    env.DB.prepare(sql)
      .bind(...binds)
      .all<{ area: string; n: number }>(),
    env.DB.prepare('SELECT canonical_name FROM stores LIMIT 500')
      .all<{ canonical_name: string }>()
      .catch(() => ({ results: [] as { canonical_name: string }[] })),
  ])

  const rawRows = (res.results ?? []).map((r) => ({ area: r.area, posts: Number(r.n ?? 0) }))
  const knownStoreNames = new Set(
    (storeRows.results ?? []).map((s) => s.canonical_name).filter(Boolean),
  )
  return clusterAreas(env, rawRows, { scope, knownStoreNames })
}

/** Feed/order-sheet helper: prefers user-submitted store maps_url, otherwise
 *  derives a Google Maps link from the place ID we are allowed to keep (plus
 *  our own store name). Stores with neither return null. */
function mapsUrlForStore(p: Record<string, unknown>): string | null {
  const custom = p.store_maps_url
  if (typeof custom === 'string' && custom.trim().length > 0) return custom.trim()
  const pid = p.store_place_id
  if (typeof pid !== 'string' || pid.length === 0) return null
  return mapsUrlForPlace(pid, typeof p.store_name === 'string' ? p.store_name : '')
}

// R1.5: the anonymous surface is an explicit ROUTE WHITELIST (default
// deny). R1 used suffix matching, which silently made every future GET
// under /api/posts public. If a new read route must stay anonymous,
// add it here on purpose - anything else requires a session.
// CAVEAT (review C): the post-detail rule matches ANY single-segment
// path, so a future one-segment GET (e.g. /mine) would slip through as
// if it were a post id. Post ids are not one fixed format (legacy ids
// exist), so the match stays broad; when adding a one-segment GET route
// under /api/posts, decide its public/private status on purpose.
const PUBLIC_GET_ROUTES: RegExp[] = [
  /^\/api\/posts\/feed$/,
  /^\/api\/posts\/areas$/,
  /^\/api\/posts\/[^/]+$/,
  /^\/api\/posts\/[^/]+\/order-sheet$/,
  /^\/api\/posts\/[^/]+\/comments$/,
]
// Public, IP-rate-limited translation routes that only read stored public D1 text
// (non-hidden posts / non-deleted comments) so guests on / or /p/:id can translate.
const PUBLIC_POST_ROUTES: RegExp[] = [
  /^\/api\/posts\/[^/]+\/translate$/,
  /^\/api\/posts\/[^/]+\/translate-fields$/,
  /^\/api\/posts\/[^/]+\/comments\/[^/]+\/translate$/,
]
posts.use('*', async (c, next) => {
  const p = new URL(c.req.url).pathname
  const isPublic =
    ((c.req.method === 'GET' || c.req.method === 'HEAD') &&
      PUBLIC_GET_ROUTES.some((re) => re.test(p))) ||
    (c.req.method === 'POST' && PUBLIC_POST_ROUTES.some((re) => re.test(p)))
  if (isPublic) {
    const session = await getSessionUser(c.env, c.req.raw.headers)
    if (session?.user) c.set('user', session.user as unknown as AppUser)
    await next()
    return
  }
  return requireUser(c, next)
})

posts.get('/feed', async (c) => {
  const user = c.get('user') as AppUser | undefined
  const labParam = c.req.query('lab')
  const areaParam = c.req.query('area')
  const schoolParam = c.req.query('school')
  if (labParam != null && !(await labExists(c.env, labParam))) {
    return c.json({ error: 'invalid_lab' }, 400)
  }
  if (
    schoolParam != null &&
    schoolParam !== 'open' &&
    !(await schoolExists(c.env, schoolParam))
  ) {
    return c.json({ error: 'invalid_school' }, 400)
  }
  const uiLang = ['zh-TW', 'en'].includes(c.req.query('lang') ?? '')
    ? (c.req.query('lang') as string)
    : (user?.lang ?? 'zh-TW')
  const now = Date.now()
  const since = now - FEED_WINDOW_MS
  const matchedSince = now - RECENT_MATCHED_WINDOW_MS

  // Scope filter: ?lab= (optional community tag), ?school= (R3: school id
  // or 'open' for community-less posts), and/or ?area= (coarse region).
  // No parameters = the open marketplace feed (all recent posts).
  // Active open posts + 7-day matched posts (claimed/closed) stay visible
  // for social proof even after quiet weekends; active posts sort first.
  const where = [
    `(p.created_at > ?1 OR (p.status IN ('open', 'claimed', 'closed') AND p.created_at > ?2))`,
    'p.hidden_at IS NULL',
  ]
  const binds: (string | number)[] = [since, matchedSince, now]
  if (labParam != null) {
    binds.push(labParam)
    where.push(`p.lab_id = ?${binds.length}`)
  }
  if (schoolParam != null) {
    if (schoolParam === 'open') {
      where.push('p.school_id IS NULL')
    } else {
      binds.push(schoolParam)
      where.push(`p.school_id = ?${binds.length}`)
    }
  }
  if (areaParam != null && areaParam !== 'all') {
    const clustered = await loadClusteredAreas(c.env, schoolParam)
    const members = clustered.canonicalToRaw[areaParam]
    if (members && members.length > 0) {
      const placeholders = members.map((m) => {
        binds.push(m)
        return `?${binds.length}`
      })
      where.push(`p.area IN (${placeholders.join(', ')})`)
    } else {
      binds.push(areaParam)
      where.push(`p.area = ?${binds.length}`)
    }
  }
  binds.push(user?.id ?? '')
  const userIdIdx = binds.length
  binds.push(uiLang)
  const langIdx = binds.length
  // R1.5: a mutual block hides each side's posts from the other (see
  // blocks table). Anonymous binds '' and matches nothing, so nothing
  // is hidden for anonymous browsing.
  where.push(
    `(NOT EXISTS (SELECT 1 FROM blocks b WHERE (b.user_id = p.author_id AND b.blocked_user_id = ?${userIdIdx}) OR (b.user_id = ?${userIdIdx} AND b.blocked_user_id = p.author_id)))`,
  )
  const [res, stats] = await Promise.all([
    c.env.DB.prepare(
      `SELECT p.*, u.name AS author_name,
         (CASE WHEN aup.avatar_r2_key IS NOT NULL THEN '/api/media/' || aup.avatar_r2_key ELSE NULL END) AS author_avatar_url,
         s.canonical_name AS store_name,
         s.place_id AS store_place_id,
         s.maps_url AS store_maps_url,
         pp.name AS pickup_point_name,
         pp.visibility AS pickup_visibility,
         pp.owner_id AS pickup_owner_id,
         sch.name AS school_name,
         tr.body_translated AS body_translated,
         (SELECT COUNT(*) FROM orders o WHERE o.post_id = p.id AND o.status NOT IN ('cancelled','expired')) AS join_count,
         (SELECT COUNT(*) FROM responses r WHERE r.post_id = p.id AND r.kind = 'help') AS help_count,
         (SELECT COUNT(*) FROM orders o WHERE o.post_id = p.id AND o.buyer_id = ?${userIdIdx} AND o.status NOT IN ('cancelled','expired')) AS mine,
         (SELECT c.responder_id FROM claims c WHERE c.post_id = p.id) AS claim_responder_id,
         (SELECT u2.name FROM claims c JOIN user u2 ON u2.id = c.responder_id WHERE c.post_id = p.id) AS claim_name
       FROM posts p JOIN user u ON u.id = p.author_id
       LEFT JOIN user_prefs aup ON aup.user_id = p.author_id
       LEFT JOIN stores s ON s.id = p.store_id
       LEFT JOIN pickup_points pp ON pp.id = p.pickup_point_id
       LEFT JOIN schools sch ON sch.id = p.school_id
       LEFT JOIN post_translations tr ON tr.post_id = p.id AND tr.lang = ?${langIdx}
       WHERE ${where.join(' AND ')}
       ORDER BY
         CASE WHEN p.status = 'open' AND (p.cutoff_at IS NULL OR p.cutoff_at > ?3) THEN 0 ELSE 1 END,
         p.created_at DESC
       LIMIT 50`,
    )
      .bind(...binds)
      .all<Record<string, unknown>>(),
    loadFeedStats(c.env, now),
  ])

  const rawRows = res.results ?? []
  const authorIds = [...new Set(rawRows.map((p) => String(p.author_id)).filter(Boolean))]
  const postIds = rawRows.map((p) => String(p.id))
  const storeIds = [...new Set(rawRows.map((p) => (typeof p.store_id === 'string' ? p.store_id : '')).filter(Boolean))]
  const [engagement, repRows, postMenuRows, storeMenuRows, menuImageRows] = await Promise.all([
    loadEngagementForPosts(
      c.env.DB,
      postIds,
      user?.id ?? null,
    ),
    authorIds.length > 0
      ? c.env.DB
          .prepare(
            `SELECT ratee_id, COUNT(*) AS n, AVG(score) AS avg
               FROM reviews
              WHERE ratee_id IN (${authorIds.map(() => '?').join(', ')})
              GROUP BY ratee_id`,
          )
          .bind(...authorIds)
          .all<{ ratee_id: string; n: number; avg: number | null }>()
      : Promise.resolve({ results: [] as { ratee_id: string; n: number; avg: number | null }[] }),
    postIds.length > 0
      ? c.env.DB
          .prepare(`SELECT post_id, items FROM post_menu WHERE post_id IN (${postIds.map(() => '?').join(', ')})`)
          .bind(...postIds)
          .all<{ post_id: string; items: string }>()
          .catch(() => ({ results: [] as { post_id: string; items: string }[] }))
      : Promise.resolve({ results: [] as { post_id: string; items: string }[] }),
    storeIds.length > 0
      ? c.env.DB
          .prepare(`SELECT store_id, items FROM store_menu WHERE store_id IN (${storeIds.map(() => '?').join(', ')})`)
          .bind(...storeIds)
          .all<{ store_id: string; items: string }>()
          .catch(() => ({ results: [] as { store_id: string; items: string }[] }))
      : Promise.resolve({ results: [] as { store_id: string; items: string }[] }),
    postIds.length > 0
      ? c.env.DB
          .prepare(
            `SELECT post_id, COUNT(*) AS n FROM post_menu_images
              WHERE post_id IN (${postIds.map(() => '?').join(', ')})
              GROUP BY post_id`,
          )
          .bind(...postIds)
          .all<{ post_id: string; n: number }>()
          .catch(() => ({ results: [] as { post_id: string; n: number }[] }))
      : Promise.resolve({ results: [] as { post_id: string; n: number }[] }),
  ])
  const repByAuthor = new Map<string, { avgScore: number | null; reviewCount: number }>()
  for (const r of repRows.results ?? []) {
    const count = Number(r.n ?? 0)
    repByAuthor.set(r.ratee_id, {
      reviewCount: count,
      avgScore: count > 0 && r.avg != null ? Math.round(Number(r.avg) * 10) / 10 : null,
    })
  }
  const menuCountByPost = new Map<string, number>()
  for (const pm of postMenuRows.results ?? []) {
    menuCountByPost.set(pm.post_id, parseMenuItemsJson(pm.items).length)
  }
  const menuCountByStore = new Map<string, number>()
  for (const sm of storeMenuRows.results ?? []) {
    menuCountByStore.set(sm.store_id, parseMenuItemsJson(sm.items).length)
  }
  const menuImageCountByPost = new Map<string, number>()
  for (const mi of menuImageRows.results ?? []) {
    menuImageCountByPost.set(mi.post_id, Number(mi.n ?? 0))
  }
  const items = rawRows.map((p) => {
    const eng = engagement.get(String(p.id))
    const rep = repByAuthor.get(String(p.author_id)) ?? { avgScore: null, reviewCount: 0 }
    const postMenuCnt = menuCountByPost.get(String(p.id))
    const menuCount =
      postMenuCnt !== undefined
        ? postMenuCnt
        : typeof p.store_id === 'string'
          ? (menuCountByStore.get(p.store_id) ?? 0)
          : 0
    const rawTr = typeof p.body_translated === 'string' ? p.body_translated : null
    const safeBodyTr =
      rawTr && !isSuspiciouslyTruncated(String(p.body ?? ''), rawTr, uiLang as TargetLang)
        ? rawTr
        : null
    const item: Record<string, unknown> = {
      ...p,
      body_translated: safeBodyTr,
      // Maps links are derived at display time from the place ID we are
      // allowed to keep plus our own store name; legacy display JSON in
      // map_meta / map_meta_json is no longer rendered (B4) and its stored
      // values remain untouched pending an approved cleanup.
      store_maps_uri: mapsUrlForStore(p),
      status: effectiveStatus(p as never, now),
      comment_count: eng?.comment_count ?? 0,
      reactions: eng?.reactions ?? emptyReactionCounts(),
      my_reactions: eng?.my_reactions ?? [],
      latest_comments: eng?.latest_comments ?? [],
      author_reputation: rep,
      menu_count: menuCount,
      menu_image_count: menuImageCountByPost.get(String(p.id)) ?? 0,
    }
    // R1.5 privacy: a PRIVATE pickup point never travels with the post
    // except to the post author or the point's own owner; everyone else
    // (anonymous included) only sees the coarse area.
    const isAuthor = user != null && p.author_id === user.id
    const isPickupOwner = user != null && p.pickup_owner_id === user.id
    if (p.pickup_visibility !== 'public' && !isAuthor && !isPickupOwner) {
      item.pickup_point_name = null
      item.pickup_point_id = null
    }
    // Account ids travel only with signed-in viewers (the UI uses them
    // to mark my posts / claim state). Anonymous keeps display names.
    if (!user) {
      item.author_id = null
      item.claim_responder_id = null
      item.pickup_point_id = null
    }
    delete item.pickup_visibility
    delete item.pickup_owner_id
    return item
  })
  return c.json({ posts: items, stats })
})

posts.post('/', async (c) => {
  const user = c.get('user')
  const susp = await getUserSuspension(c.env.DB, user.id)
  if (susp.suspended) {
    return c.json(
      { error: 'user_suspended', suspendedUntil: susp.suspendedUntil, reason: susp.reason },
      403,
    )
  }
  const parsed = createSchema.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return c.json({ error: 'invalid_body', issues: parsed.error.issues }, 400)

  // R1: the community tag is OPTIONAL. Explicit null = no community (open
  // marketplace). Omitted = fall back to the account's tag when present.
  const labId =
    parsed.data.labId === null ? null : (parsed.data.labId ?? user.labId ?? null)
  if (labId && !(await labExists(c.env, labId))) {
    return c.json({ error: 'invalid_lab' }, 400)
  }

  // R3: school scope. 'school' requires a verified membership (primary =
  // earliest); 'open' (and omitted, for old clients) leaves school_id NULL.
  let schoolId: string | null = null
  if (parsed.data.scope === 'school') {
    const memberships = await listUserSchools(c.env.DB, user.id)
    if (memberships.length === 0) {
      return c.json({ error: 'no_school_membership' }, 403)
    }
    schoolId = memberships[0].id
  }

  // Pickup point: only the owner's own (un-archived) points or points
  // marked public may be referenced. The post's coarse area is then the
  // point's area (D4: coarse areas only, no GPS).
  let area = parsed.data.area ?? null
  let pickupId = parsed.data.pickupPointId ?? null
  if (pickupId) {
    const pp = await c.env.DB
      .prepare('SELECT owner_id, area, visibility, archived_at FROM pickup_points WHERE id = ?')
      .bind(pickupId)
      .first<{ owner_id: string; area: string | null; visibility: string; archived_at: number | null }>()
    if (!pp || pp.archived_at != null) return c.json({ error: 'invalid_pickup_point' }, 400)
    if (pp.owner_id !== user.id && pp.visibility !== 'public') {
      return c.json({ error: 'pickup_point_not_available' }, 403)
    }
    if (area == null) area = pp.area
  }
  if (area !== null && (area.length > 40 || area.trim() === '')) {
    return c.json({ error: 'invalid_area' }, 400)
  }
  if (area !== null) {
    const storeGuardNames: string[] = []
    if (parsed.data.storeName) storeGuardNames.push(parsed.data.storeName)
    if (parsed.data.storeId) {
      const stRow = await c.env.DB.prepare('SELECT canonical_name FROM stores WHERE id = ?')
        .bind(parsed.data.storeId)
        .first<{ canonical_name: string }>()
        .catch(() => null)
      if (stRow?.canonical_name) storeGuardNames.push(stRow.canonical_name)
    }
    const areaScope: AreaScope = schoolId ? 'school' : parsed.data.scope === 'open' ? 'open' : 'all'
    area = sanitizeArea(area, { storeNames: storeGuardNames, scope: areaScope })
  }

  const rl = await assertRateLimit(c.env, user)
  if (rl.limited) {
    return c.json({ error: 'rate_limited', retry_after_ms: rl.retryAfterMs }, 429)
  }

  // R1.5: cap how many live posts one account may hold at a time. The
  // constant is the dial; 429 carries it so the UI can explain.
  if ((await countActivePosts(c.env, user.id)) >= MAX_ACTIVE_POSTS_PER_USER) {
    return c.json(
      { error: 'active_posts_limit', limit: MAX_ACTIVE_POSTS_PER_USER },
      429,
    )
  }

  const menuUrlRes = normalizeMenuUrl(parsed.data.menuUrl)
  if (!menuUrlRes.ok) return c.json({ error: 'invalid_menu_url' }, 400)
  const menuImages = parsed.data.menuImages ?? []
  for (const img of menuImages) {
    if (!img.r2Key.startsWith(`menus/${user.id}/`)) {
      return c.json({ error: 'invalid_menu_image' }, 403)
    }
  }

  const now = Date.now()
  if (parsed.data.kind === 'offer') {
    if (!parsed.data.cutoffAt || parsed.data.cutoffAt <= now) {
      return c.json({ error: 'offer_requires_future_cutoff' }, 400)
    }
  }

  // Persist a brand-new shared store ONLY when the post is actually submitted
  // (after all validation, rate-limit and cutoff checks pass).
  let resolvedStoreId: string | null = parsed.data.storeId ?? null
  const normStoreMaps = normalizeUserMapsUrl(parsed.data.storeMapsUrl)
  const validStoreMapsUrl = normStoreMaps.ok ? normStoreMaps.value : null
  if (!resolvedStoreId && parsed.data.storeName) {
    const resolved = await resolveStore(c.env, parsed.data.storeName)
    resolvedStoreId = resolved.id
    if (needsEnrichment(resolved)) {
      c.executionCtx.waitUntil(enrichStore(c.env, resolved))
    }
  }
  if (resolvedStoreId && validStoreMapsUrl) {
    let extractedPlaceId: string | null = null
    try {
      const info = await resolveMapsUrl(validStoreMapsUrl)
      if (info.placeId) extractedPlaceId = info.placeId
    } catch {
      /* keep user maps_url */
    }
    await c.env.DB.prepare(
      `UPDATE stores
          SET maps_url = COALESCE(maps_url, ?1),
              place_id = COALESCE(place_id, ?2)
        WHERE id = ?3`,
    )
      .bind(validStoreMapsUrl, extractedPlaceId, resolvedStoreId)
      .run()
      .catch(() => {})
  }

  const id = crypto.randomUUID()
  const capacity = parsed.data.kind === 'offer' ? (parsed.data.capacity ?? null) : null
  const stmts: D1PreparedStatement[] = [
    c.env.DB.prepare(
      `INSERT INTO posts (id, kind, lab_id, author_id, body, lang, store_id, meet_at, cutoff_at, pickup_at, status, created_at, area, pickup_point_id, fee_offered, capacity, school_id, menu_url)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(
      id,
      parsed.data.kind,
      labId,
      user.id,
      parsed.data.body,
      parsed.data.lang,
      resolvedStoreId,
      parsed.data.meetAt ?? null,
      parsed.data.cutoffAt ?? null,
      parsed.data.pickupAt ?? null,
      now,
      area,
      pickupId,
      parsed.data.feeOffered ?? 0,
      capacity,
      schoolId,
      menuUrlRes.value,
    ),
  ]
  if (parsed.data.items?.length) {
    stmts.push(
      c.env.DB.prepare(
        'INSERT INTO structured (post_id, items, updated_at) VALUES (?, ?, ?)',
      ).bind(id, JSON.stringify(parsed.data.items), now),
    )
  }
  if (parsed.data.menuItems?.length) {
    stmts.push(
      c.env.DB.prepare(
        'INSERT INTO post_menu (post_id, items, updated_at) VALUES (?, ?, ?)',
      ).bind(id, JSON.stringify(parsed.data.menuItems), now),
    )
  }
  menuImages.forEach((img, idx) => {
    stmts.push(
      c.env.DB.prepare(
        `INSERT INTO post_menu_images (id, post_id, r2_key, mime_type, width, height, sort_order, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      ).bind(
        crypto.randomUUID(),
        id,
        img.r2Key,
        img.mimeType,
        img.width ?? null,
        img.height ?? null,
        idx,
        now,
      ),
    )
  })
  // R3+R4 shared-menu sync: prefers dedicated `menuItems`; falls back to legacy `items`
  // when older clients send `items` + `updateMenu: true`.
  const menuForSync = parsed.data.menuItems?.length
    ? parsed.data.menuItems.map((m) => ({
        name: m.name,
        qty: 1,
        price: m.price ?? null,
        note: m.note ?? (m.price != null ? `NT$${m.price}` : null),
      }))
    : parsed.data.items?.length
      ? parsed.data.items
      : null
  if (parsed.data.updateMenu && resolvedStoreId && menuForSync) {
    stmts.push(
      c.env.DB.prepare(
        `INSERT INTO store_menu (store_id, items, menu_url, updated_at, updated_by)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (store_id) DO UPDATE SET
           items = excluded.items,
           menu_url = COALESCE(excluded.menu_url, store_menu.menu_url),
           updated_at = excluded.updated_at,
           updated_by = excluded.updated_by`,
      ).bind(resolvedStoreId, JSON.stringify(menuForSync), menuUrlRes.value, now, user.id),
    )
  } else if (resolvedStoreId && menuUrlRes.value) {
    stmts.push(
      c.env.DB.prepare(
        `INSERT INTO store_menu (store_id, items, menu_url, updated_at, updated_by)
         VALUES (?, '[]', ?, ?, ?)
         ON CONFLICT (store_id) DO UPDATE SET
           menu_url = excluded.menu_url,
           updated_at = excluded.updated_at,
           updated_by = excluded.updated_by`,
      ).bind(resolvedStoreId, menuUrlRes.value, now, user.id),
    )
  }
  await c.env.DB.batch(stmts)

  if (parsed.data.cutoffAt) {
    // durable wake-up for cutoff/claim reminders. Community-less posts are
    // scheduled on the shared open-marketplace channel (the DO scans all
    // due posts from D1 regardless of channel id — scheduling only).
    const channelName = labId ?? OPEN_MARKETPLACE_CHANNEL
    const stub = c.env.FEED_CHANNELS.get(c.env.FEED_CHANNELS.idFromName(channelName))
    c.executionCtx.waitUntil(stub.scheduleWake(parsed.data.cutoffAt))
  }

  broadcastRealtime(c.env, c.executionCtx, { scope: 'feed', id, reason: 'created' })

  return c.json({ id }, 201)
})

// Area selector for the explore UI (D1 manual area filter): distinct
// coarse areas that currently appear on recent posts or public pickup
// points. Anonymous-capable (it is a GET under the shared middleware).
posts.get('/areas', async (c) => {
  const schoolParam = c.req.query('school') ?? null
  const clustered = await loadClusteredAreas(c.env, schoolParam)
  return c.json({
    areas: clustered.areas.map(({ area, posts: count }) => ({ area, posts: count })),
  })
})

posts.get('/:id', async (c) => {
  const viewer = c.get('user') as AppUser | undefined
  const postId = c.req.param('id') ?? ''
  const uiLang = ['zh-TW', 'en'].includes(c.req.query('lang') ?? '')
    ? (c.req.query('lang') as string)
    : (viewer?.lang ?? 'zh-TW')
  const post = await c.env.DB.prepare(
    `SELECT p.*, u.name AS author_name,
        (CASE WHEN aup.avatar_r2_key IS NOT NULL THEN '/api/media/' || aup.avatar_r2_key ELSE NULL END) AS author_avatar_url,
        s.canonical_name AS store_name,
        s.place_id AS store_place_id,
        s.maps_url AS store_maps_url,
        pp.name AS pickup_point_name,
        pp.visibility AS pickup_visibility,
        pp.owner_id AS pickup_owner_id,
        sch.name AS school_name,
        tr.body_translated AS body_translated,
        (SELECT COUNT(*) FROM orders o WHERE o.post_id = p.id AND o.status NOT IN ('cancelled','expired')) AS join_count,
        (SELECT COUNT(*) FROM responses r WHERE r.post_id = p.id AND r.kind = 'help') AS help_count,
        (SELECT COUNT(*) FROM orders o WHERE o.post_id = p.id AND o.buyer_id = ?2 AND o.status NOT IN ('cancelled','expired')) AS mine
       FROM posts p JOIN user u ON u.id = p.author_id
       LEFT JOIN user_prefs aup ON aup.user_id = p.author_id
       LEFT JOIN stores s ON s.id = p.store_id
       LEFT JOIN pickup_points pp ON pp.id = p.pickup_point_id
       LEFT JOIN schools sch ON sch.id = p.school_id
       LEFT JOIN post_translations tr ON tr.post_id = p.id AND tr.lang = ?3
      WHERE p.id = ?1`,
  )
    .bind(postId, viewer?.id ?? '', uiLang)
    .first<Record<string, unknown>>()
  if (!post) return c.json({ error: 'not_found' }, 404)
  const viewerIsAdmin = viewer != null && isAdminEmail(c.env, viewer.email)
  if (post.hidden_at != null && !viewerIsAdmin) {
    return c.json({ error: 'not_found' }, 404)
  }
  // R1.5: mutually blocked pairs do not see each other's posts at all.
  if (viewer && post.author_id != null && (await blockedEitherWay(c.env.DB, viewer.id, String(post.author_id)))) {
    return c.json({ error: 'not_found' }, 404)
  }

  // R2: participation is read from ORDERS - the single authority for who
  // is in a run (design review B-3). help rows stay responses-only: a
  // raised hand is not an order. Cancelled/expired orders dropped out.
  const [joinRows, helpRows, structured, postMenuRow, storeMenuRow, claim, repRow, menuImageRows] =
    await Promise.all([
      c.env.DB.prepare(
        `SELECT o.id, o.buyer_id AS user_id, 'join' AS kind, o.item_text, o.qty, o.note,
                COALESCE(o.meal_price_actual, o.meal_price_est) AS price_est,
                o.status AS order_status, o.fee_amount, o.created_at, u.name AS user_name,
                (CASE WHEN up.avatar_r2_key IS NOT NULL THEN '/api/media/' || up.avatar_r2_key ELSE NULL END) AS user_avatar_url
         FROM orders o JOIN user u ON u.id = o.buyer_id
         LEFT JOIN user_prefs up ON up.user_id = o.buyer_id
         WHERE o.post_id = ?1 AND o.status NOT IN ('cancelled','expired') ORDER BY o.created_at`,
      )
        .bind(postId)
        .all<Record<string, unknown>>(),
      c.env.DB.prepare(
        `SELECT r.id, r.user_id, r.kind, r.item_text, r.qty, r.note, r.price_est, r.created_at, u.name AS user_name,
                (CASE WHEN up.avatar_r2_key IS NOT NULL THEN '/api/media/' || up.avatar_r2_key ELSE NULL END) AS user_avatar_url
         FROM responses r JOIN user u ON u.id = r.user_id
         LEFT JOIN user_prefs up ON up.user_id = r.user_id
         WHERE r.post_id = ?1 AND r.kind = 'help' ORDER BY r.created_at`,
      )
        .bind(postId)
        .all<Record<string, unknown>>(),
      c.env.DB.prepare('SELECT items FROM structured WHERE post_id = ?')
        .bind(postId)
        .first<{ items: string }>(),
      c.env.DB.prepare('SELECT items FROM post_menu WHERE post_id = ?')
        .bind(postId)
        .first<{ items: string }>()
        .catch(() => null),
      typeof post.store_id === 'string' && post.store_id
        ? c.env.DB.prepare('SELECT items FROM store_menu WHERE store_id = ?')
            .bind(post.store_id)
            .first<{ items: string }>()
            .catch(() => null)
        : Promise.resolve(null),
      c.env.DB.prepare(
        `SELECT c.responder_id, c.created_at, u.name AS responder_name
         FROM claims c JOIN user u ON u.id = c.responder_id WHERE c.post_id = ?`,
      )
        .bind(postId)
        .first<{ responder_id: string; created_at: number; responder_name: string }>(),
      c.env.DB.prepare('SELECT COUNT(*) AS n, AVG(score) AS avg FROM reviews WHERE ratee_id = ?')
        .bind(String(post.author_id))
        .first<{ n: number; avg: number | null }>(),
      c.env.DB.prepare(
        `SELECT id, r2_key, mime_type, width, height, sort_order
           FROM post_menu_images
          WHERE post_id = ?
          ORDER BY sort_order ASC, created_at ASC`,
      )
        .bind(postId)
        .all<{
          id: string
          r2_key: string
          mime_type: string
          width: number | null
          height: number | null
          sort_order: number
        }>()
        .catch(() => ({
          results: [] as {
            id: string
            r2_key: string
            mime_type: string
            width: number | null
            height: number | null
            sort_order: number
          }[],
        })),
    ])

  // Coarse involvement & chat-eligibility flags
  const isAuthor = viewer != null && post.author_id === viewer.id
  const claimOrder =
    claim && (isAuthor || (viewer != null && claim.responder_id === viewer.id))
      ? await c.env.DB.prepare(
          `SELECT id, status FROM orders
            WHERE post_id = ? AND status NOT IN ('cancelled','expired')
            ORDER BY created_at DESC LIMIT 1`,
        )
          .bind(postId)
          .first<{ id: string; status: string }>()
      : null

  // Batch unread message counts for every order the viewer participates in on this post.
  const chatOrderIds: string[] = []
  if (viewer) {
    for (const jr of joinRows.results ?? []) {
      if (isAuthor || jr.user_id === viewer.id) {
        chatOrderIds.push(String(jr.id))
      }
    }
    if (claimOrder && !chatOrderIds.includes(claimOrder.id)) {
      chatOrderIds.push(claimOrder.id)
    }
  }
  const unreadByOrder = new Map<string, number>()
  if (viewer && chatOrderIds.length > 0) {
    try {
      const ph = chatOrderIds.map(() => '?').join(',')
      const unreadRows = await c.env.DB.prepare(
        `SELECT cv.order_id, COUNT(m.id) AS unread
           FROM messages m
           JOIN conversations cv ON cv.id = m.conversation_id
          WHERE cv.order_id IN (${ph})
            AND m.sender_id != ?
            AND m.read_at IS NULL
          GROUP BY cv.order_id`,
      )
        .bind(...chatOrderIds, viewer.id)
        .all<{ order_id: string; unread: number }>()
      for (const u of unreadRows.results ?? []) {
        unreadByOrder.set(u.order_id, Number(u.unread ?? 0))
      }
    } catch {
      /* pre-0016 fallback */
    }
  }

  // R2 detail privacy (PM decision, tighter than R1.5): per-person item
  // text, personal notes and per-person price estimates belong to the post
  // author, the claimed runner, and the row's own person ONLY. Same-group
  // others keep the activity shape (display name / qty / when); anonymous
  // loses item_text too (it still leaked in R1.5).
  const canSeeRow = (r: Record<string, unknown>) =>
    viewer != null &&
    (post.author_id === viewer.id ||
      claim?.responder_id === viewer.id ||
      r.user_id === viewer.id)
  const merged = [...(joinRows.results ?? []), ...(helpRows.results ?? [])].sort(
    (a, b) => Number(a.created_at) - Number(b.created_at),
  )
  const visibleResponses = merged.map((r) => {
    if (!canSeeRow(r)) {
      return {
        ...r,
        user_id: null,
        item_text: null,
        note: null,
        price_est: null,
        can_chat: false,
        unread_messages: 0,
      }
    }
    const canChat =
      r.kind === 'join' && viewer != null && (isAuthor || r.user_id === viewer.id)
    return {
      ...r,
      can_chat: canChat,
      unread_messages: canChat ? (unreadByOrder.get(String(r.id)) ?? 0) : 0,
    }
  })

  // Coarse involvement (account ids / structured notes) keeps R1.5 rules.
  const isPickupOwner = viewer != null && post.pickup_owner_id === viewer.id
  const viewerHelped =
    viewer != null && (helpRows.results ?? []).some((r) => r.user_id === viewer.id)
  const involved =
    viewer != null &&
    (isAuthor ||
      claim?.responder_id === viewer.id ||
      merged.some((r) => r.user_id === viewer.id))
  let visibleStructured: unknown = null
  if (structured) {
    const items = JSON.parse(structured.items) as {
      name?: string
      qty?: number
      note?: string | null
    }[]
    visibleStructured = involved
      ? items
      : items.map((it) => ({ ...it, note: null }))
  }

  const engagement = await loadEngagementForPosts(c.env.DB, [postId], viewer?.id ?? null)
  const eng = engagement.get(postId)
  const rawDetailTr = typeof post.body_translated === 'string' ? post.body_translated : null
  const safeDetailTr =
    rawDetailTr && !isSuspiciouslyTruncated(String(post.body ?? ''), rawDetailTr, uiLang as TargetLang)
      ? rawDetailTr
      : null
  const outPost: Record<string, unknown> = {
    ...post,
    body_translated: safeDetailTr,
    store_maps_uri: mapsUrlForStore(post),
    author_id: involved ? post.author_id : null,
    pickup_point_id: involved ? post.pickup_point_id : null,
    status: effectiveStatus(post as never, Date.now()),
    is_author: isAuthor,
    viewer_helped: viewerHelped,
    comment_count: eng?.comment_count ?? 0,
    reactions: eng?.reactions ?? emptyReactionCounts(),
    my_reactions: eng?.my_reactions ?? [],
  }
  if (post.pickup_visibility !== 'public' && !isAuthor && !isPickupOwner) {
    outPost.pickup_point_name = null
    outPost.pickup_point_id = null
  }
  delete outPost.pickup_visibility
  delete outPost.pickup_owner_id
  delete outPost.store_place_id
  delete outPost.store_maps_url

  const reviewCount = Number(repRow?.n ?? 0)
  const authorReputation = {
    reviewCount,
    avgScore: reviewCount > 0 && repRow?.avg != null ? Math.round(Number(repRow.avg) * 10) / 10 : null,
  }

  const menuItems = postMenuRow
    ? parseMenuItemsJson(postMenuRow.items)
    : storeMenuRow
      ? parseMenuItemsJson(storeMenuRow.items)
      : []

  const menuImages = (menuImageRows.results ?? []).map((img) => ({
    id: img.id,
    r2_key: img.r2_key,
    url: `/api/media/${img.r2_key}`,
    mime_type: img.mime_type,
    width: img.width,
    height: img.height,
  }))

  return c.json({
    post: outPost,
    responses: visibleResponses,
    structured: visibleStructured,
    menu: menuItems,
    menu_images: menuImages,
    claim: claim
      ? {
          ...claim,
          responder_id: involved ? claim.responder_id : null,
          order_id: claimOrder ? claimOrder.id : null,
          order_status: claimOrder ? claimOrder.status : null,
          unread_messages: claimOrder ? (unreadByOrder.get(claimOrder.id) ?? 0) : 0,
        }
      : null,
    author_reputation: authorReputation,
  })
})

/**
 * PATCH /api/posts/:id — author edits post details, reference menu (`menuItems`),
 * and/or their own personal items (`items`) without recreating the post or
 * losing existing participants / share link.
 */
posts.patch('/:id', async (c) => {
  const user = c.get('user')
  const postId = c.req.param('id') ?? ''
  const post = await c.env.DB.prepare('SELECT * FROM posts WHERE id = ?')
    .bind(postId)
    .first<{
      id: string
      kind: 'request' | 'offer'
      lab_id: string | null
      author_id: string
      body: string
      store_id: string | null
      meet_at: number | null
      cutoff_at: number | null
      pickup_at: number | null
      status: string
      area: string | null
      pickup_point_id: string | null
      fee_offered: number | null
      capacity: number | null
      menu_url: string | null
    }>()
  if (!post) return c.json({ error: 'not_found' }, 404)
  if (post.author_id !== user.id) return c.json({ error: 'forbidden' }, 403)
  if (post.status === 'cancelled' || post.status === 'expired') {
    return c.json({ error: 'post_terminal' }, 409)
  }

  const parsed = editPostSchema.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return c.json({ error: 'invalid_body', issues: parsed.error.issues }, 400)
  const d = parsed.data
  const now = Date.now()

  // Validate pickup point if changed
  let nextPickupId = post.pickup_point_id
  let nextArea = d.area !== undefined ? (d.area?.trim() || null) : post.area
  if (d.pickupPointId !== undefined) {
    if (d.pickupPointId) {
      const pp = await c.env.DB
        .prepare('SELECT owner_id, area, visibility, archived_at FROM pickup_points WHERE id = ?')
        .bind(d.pickupPointId)
        .first<{ owner_id: string; area: string | null; visibility: string; archived_at: number | null }>()
      if (!pp || pp.archived_at != null) return c.json({ error: 'invalid_pickup_point' }, 400)
      if (pp.owner_id !== user.id && pp.visibility !== 'public') {
        return c.json({ error: 'pickup_point_not_available' }, 403)
      }
      nextPickupId = d.pickupPointId
      if (d.area === undefined && nextArea == null) nextArea = pp.area
    } else {
      nextPickupId = null
    }
  }
  if (d.area !== undefined && nextArea !== null) {
    const targetStoreId = d.storeId !== undefined ? d.storeId : post.store_id
    const storeGuardNames: string[] = []
    if (targetStoreId) {
      const stRow = await c.env.DB.prepare('SELECT canonical_name FROM stores WHERE id = ?')
        .bind(targetStoreId)
        .first<{ canonical_name: string }>()
        .catch(() => null)
      if (stRow?.canonical_name) storeGuardNames.push(stRow.canonical_name)
    }
    nextArea = sanitizeArea(nextArea, { storeNames: storeGuardNames, scope: 'all' })
  }

  // Validate cutoffAt if changed on an open offer
  let nextCutoff = post.cutoff_at
  if (d.cutoffAt !== undefined) {
    if (post.kind === 'offer' && post.status === 'open') {
      if (!d.cutoffAt || d.cutoffAt <= now) {
        return c.json({ error: 'offer_requires_future_cutoff' }, 400)
      }
    }
    nextCutoff = d.cutoffAt
  }

  // Validate capacity if changed on an offer (must not drop below already joined qty)
  let nextCapacity = post.capacity
  if (d.capacity !== undefined && post.kind === 'offer') {
    if (d.capacity != null) {
      const joined = await c.env.DB
        .prepare(`SELECT COALESCE(SUM(qty), 0) AS n FROM orders WHERE post_id = ? AND status IN ${ACTIVE_SQL}`)
        .bind(postId)
        .first<{ n: number }>()
      if (Number(joined?.n ?? 0) > d.capacity) {
        return c.json({ error: 'capacity_below_joined', current: Number(joined?.n ?? 0) }, 409)
      }
    }
    nextCapacity = d.capacity
  }

  const nextBody = d.body ?? post.body
  const nextMeet = d.meetAt !== undefined ? d.meetAt : post.meet_at
  const nextPickupAt = d.pickupAt !== undefined ? d.pickupAt : post.pickup_at
  const nextFee =
    d.feeOffered !== undefined ? (d.feeOffered ?? 0) : post.fee_offered
  const nextStoreId = d.storeId !== undefined ? d.storeId : post.store_id
  let nextMenuUrl = post.menu_url ?? null
  if (d.menuUrl !== undefined) {
    const urlRes = normalizeMenuUrl(d.menuUrl)
    if (!urlRes.ok) return c.json({ error: 'invalid_menu_url' }, 400)
    nextMenuUrl = urlRes.value
  }

  let removedR2Keys: string[] = []
  if (d.menuImages !== undefined) {
    const existingRows = await c.env.DB.prepare(
      'SELECT r2_key FROM post_menu_images WHERE post_id = ?',
    )
      .bind(postId)
      .all<{ r2_key: string }>()
      .catch(() => ({ results: [] as { r2_key: string }[] }))
    const existingKeys = new Set((existingRows.results ?? []).map((r) => r.r2_key))
    for (const img of d.menuImages) {
      if (!img.r2Key.startsWith(`menus/${user.id}/`) && !existingKeys.has(img.r2Key)) {
        return c.json({ error: 'invalid_menu_image' }, 403)
      }
    }
    const nextKeys = new Set(d.menuImages.map((img) => img.r2Key))
    removedR2Keys = [...existingKeys].filter((k) => !nextKeys.has(k))
  }

  const stmts: D1PreparedStatement[] = [
    c.env.DB
      .prepare(
        `UPDATE posts
            SET body = ?, meet_at = ?, cutoff_at = ?, pickup_at = ?, area = ?, pickup_point_id = ?,
                fee_offered = ?, capacity = ?, store_id = ?, menu_url = ?
          WHERE id = ?`,
      )
      .bind(
        nextBody,
        nextMeet,
        nextCutoff,
        nextPickupAt,
        nextArea,
        nextPickupId,
        nextFee,
        nextCapacity,
        nextStoreId,
        nextMenuUrl,
        postId,
      ),
  ]

  if (d.body !== undefined && d.body !== post.body) {
    stmts.push(c.env.DB.prepare('DELETE FROM post_translations WHERE post_id = ?').bind(postId))
  }

  if (d.items !== undefined) {
    if (d.items.length > 0) {
      stmts.push(
        c.env.DB
          .prepare(
            `INSERT INTO structured (post_id, items, updated_at) VALUES (?, ?, ?)
             ON CONFLICT (post_id) DO UPDATE SET items = excluded.items, updated_at = excluded.updated_at`,
          )
          .bind(postId, JSON.stringify(d.items), now),
      )
    } else {
      stmts.push(c.env.DB.prepare('DELETE FROM structured WHERE post_id = ?').bind(postId))
    }
  }

  if (d.menuItems !== undefined) {
    if (d.menuItems.length > 0) {
      stmts.push(
        c.env.DB
          .prepare(
            `INSERT INTO post_menu (post_id, items, updated_at) VALUES (?, ?, ?)
             ON CONFLICT (post_id) DO UPDATE SET items = excluded.items, updated_at = excluded.updated_at`,
          )
          .bind(postId, JSON.stringify(d.menuItems), now),
      )
      if (d.updateMenu && nextStoreId) {
        const synced = d.menuItems.map((m) => ({
          name: m.name,
          qty: 1,
          price: m.price ?? null,
          note: m.note ?? (m.price != null ? `NT$${m.price}` : null),
        }))
        stmts.push(
          c.env.DB
            .prepare(
              `INSERT INTO store_menu (store_id, items, menu_url, updated_at, updated_by)
               VALUES (?, ?, ?, ?, ?)
               ON CONFLICT (store_id) DO UPDATE SET
                 items = excluded.items,
                 menu_url = COALESCE(excluded.menu_url, store_menu.menu_url),
                 updated_at = excluded.updated_at,
                 updated_by = excluded.updated_by`,
            )
            .bind(nextStoreId, JSON.stringify(synced), nextMenuUrl, now, user.id),
        )
      }
    } else {
      stmts.push(c.env.DB.prepare('DELETE FROM post_menu WHERE post_id = ?').bind(postId))
    }
  }

  if (d.menuImages !== undefined) {
    stmts.push(c.env.DB.prepare('DELETE FROM post_menu_images WHERE post_id = ?').bind(postId))
    d.menuImages.forEach((img, idx) => {
      stmts.push(
        c.env.DB.prepare(
          `INSERT INTO post_menu_images (id, post_id, r2_key, mime_type, width, height, sort_order, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        ).bind(
          crypto.randomUUID(),
          postId,
          img.r2Key,
          img.mimeType,
          img.width ?? null,
          img.height ?? null,
          idx,
          now,
        ),
      )
    })
  }

  await c.env.DB.batch(stmts)

  if (removedR2Keys.length > 0 && c.env.MEDIA) {
    c.executionCtx.waitUntil(
      (async () => {
        for (const key of removedR2Keys) {
          try {
            const stillRef = await c.env.DB.prepare(
              'SELECT 1 AS ok FROM post_menu_images WHERE r2_key = ? LIMIT 1',
            )
              .bind(key)
              .first<{ ok: number }>()
            if (!stillRef) {
              await c.env.MEDIA.delete(key)
            }
          } catch (err) {
            console.warn('[posts] cleanup removed R2 key failed', key, String(err))
          }
        }
      })(),
    )
  }

  if (d.cutoffAt !== undefined && nextCutoff && post.status === 'open') {
    const channelName = post.lab_id ?? OPEN_MARKETPLACE_CHANNEL
    const stub = c.env.FEED_CHANNELS.get(c.env.FEED_CHANNELS.idFromName(channelName))
    c.executionCtx.waitUntil(stub.scheduleWake(nextCutoff))
  }

  broadcastRealtime(c.env, c.executionCtx, { scope: 'post', id: postId, reason: 'edited' })
  broadcastRealtime(c.env, c.executionCtx, { scope: 'feed', id: postId, reason: 'edited' })
  c.executionCtx.waitUntil(refreshTelegramPostCards(c.env, postId))
  return c.json({ ok: true })
})

const cutoffControlSchema = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('extend'),
    addMinutes: z.number().int().min(5).max(1440),
  }),
  z.object({
    action: z.literal('set'),
    cutoffAt: z.number().int().positive(),
  }),
  z.object({
    action: z.literal('close_early'),
  }),
])

/**
 * POST /api/posts/:id/cutoff — Author quick cutoff controls:
 * - extend (+15m / +30m / +60m, even reopening a closed/expired post)
 * - set (exact future timestamp, reopening if closed/expired)
 * - close_early (close right now while preserving accepted orders)
 */
posts.post('/:id/cutoff', requireUser, async (c) => {
  const parsed = cutoffControlSchema.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return c.json({ error: 'invalid_body' }, 400)

  if (parsed.data.action === 'close_early') {
    return close(c, 'closed')
  }

  const user = c.get('user')
  const post = await loadPost(c, c.req.param('id'))
  if (!post) return c.json({ error: 'not_found' }, 404)
  if (post.author_id !== user.id) return c.json({ error: 'only_author' }, 403)
  if (post.status !== 'open' && post.status !== 'closed' && post.status !== 'expired') {
    return c.json({ error: 'invalid_state' }, 409)
  }

  const now = Date.now()
  const nextCutoff =
    parsed.data.action === 'extend'
      ? Math.max(post.cutoff_at ?? now, now) + parsed.data.addMinutes * 60_000
      : parsed.data.cutoffAt

  if (!Number.isFinite(nextCutoff) || nextCutoff <= now) {
    return c.json({ error: 'cutoff_must_be_future' }, 400)
  }
  if (nextCutoff > now + 7 * 86_400_000) {
    return c.json({ error: 'cutoff_too_far' }, 400)
  }

  const wasClosedOrExpired =
    post.status !== 'open' || (post.cutoff_at != null && post.cutoff_at < now)
  if (wasClosedOrExpired) {
    const active = await countActivePosts(c.env, user.id)
    if (active >= MAX_ACTIVE_POSTS_PER_USER) {
      return c.json({ error: 'active_posts_limit', limit: MAX_ACTIVE_POSTS_PER_USER }, 429)
    }
  }

  const upd = await c.env.DB.prepare(
    `UPDATE posts
        SET cutoff_at = ?, status = 'open', closed_at = NULL
      WHERE id = ? AND status IN ('open', 'closed', 'expired')`,
  )
    .bind(nextCutoff, post.id)
    .run()
  if ((upd.meta?.changes ?? 0) === 0) {
    return c.json({ error: 'invalid_state' }, 409)
  }

  const channelName = post.lab_id ?? OPEN_MARKETPLACE_CHANNEL
  const stub = c.env.FEED_CHANNELS.get(c.env.FEED_CHANNELS.idFromName(channelName))
  c.executionCtx.waitUntil(stub.scheduleWake(nextCutoff))

  broadcastRealtime(c.env, c.executionCtx, { scope: 'post', id: post.id, reason: 'cutoff_updated' })
  broadcastRealtime(c.env, c.executionCtx, { scope: 'feed', id: post.id, reason: 'cutoff_updated' })
  c.executionCtx.waitUntil(refreshTelegramPostCards(c.env, post.id))

  return c.json({
    ok: true,
    cutoff_at: nextCutoff,
    status: 'open',
    reopened: wasClosedOrExpired,
  })
})

// Lazy on-read / on-demand translation via local AI (cached per post+lang).
posts.post('/:id/translate', async (c) => {
  const req = (await c.req.json().catch(() => ({}))) as { lang?: string; force?: boolean }
  const lang = req.lang === 'en' || req.lang === 'zh-TW' ? req.lang : null
  if (!lang) return c.json({ error: 'invalid_lang' }, 400)

  const ip = c.req.raw.headers.get('cf-connecting-ip') ?? 'local'
  const hour = Math.floor(Date.now() / 3_600_000)
  if (await isTranslateRateLimited(c.env.DB, `tr:pub:${hour}:${ip}`, 160)) {
    return c.json({ error: 'rate_limited' }, 429)
  }

  try {
    const res = await translatePost(c.env, c.req.param('id') ?? '', lang, {
      force: Boolean(req.force),
    })
    if (!res) return c.json({ error: 'not_found' }, 404)
    return c.json(res)
  } catch (err) {
    console.error('[translate:post] failed', String(err))
    return c.json({ error: 'translation_failed' }, 502)
  }
})

/**
 * POST /api/posts/:id/translate-fields — batch-translate all visible structured
 * fields on a post (store, school, area, pickup, reference menu, author items,
 * participant items & notes, latest comments) while strictly respecting the
 * exact same privacy rules as GET /api/posts/:id.
 */
posts.post('/:id/translate-fields', async (c) => {
  const viewer = c.get('user') as AppUser | undefined
  const postId = c.req.param('id') ?? ''
  const req = (await c.req.json().catch(() => ({}))) as { lang?: string }
  const lang = req.lang === 'en' || req.lang === 'zh-TW' ? (req.lang as TargetLang) : null
  if (!lang) return c.json({ error: 'invalid_lang' }, 400)

  const post = await c.env.DB.prepare(
    `SELECT p.id, p.author_id, p.store_id, p.area, p.hidden_at,
            s.canonical_name AS store_name,
            pp.name AS pickup_point_name, pp.visibility AS pickup_visibility, pp.owner_id AS pickup_owner_id,
            sch.name AS school_name
       FROM posts p
       LEFT JOIN stores s ON s.id = p.store_id
       LEFT JOIN pickup_points pp ON pp.id = p.pickup_point_id
       LEFT JOIN schools sch ON sch.id = p.school_id
      WHERE p.id = ?`,
  )
    .bind(postId)
    .first<{
      id: string
      author_id: string
      store_id: string | null
      area: string | null
      hidden_at: number | null
      store_name: string | null
      pickup_point_name: string | null
      pickup_visibility: string | null
      pickup_owner_id: string | null
      school_name: string | null
    }>()
  const viewerIsAdmin = viewer != null && isAdminEmail(c.env, viewer.email)
  if (!post || (post.hidden_at != null && !viewerIsAdmin)) {
    return c.json({ error: 'not_found' }, 404)
  }
  if (viewer && (await blockedEitherWay(c.env.DB, viewer.id, post.author_id))) {
    return c.json({ error: 'not_found' }, 404)
  }

  const ip = c.req.raw.headers.get('cf-connecting-ip') ?? 'local'
  const hour = Math.floor(Date.now() / 3_600_000)
  const rlKey = viewer ? `tr:user:${Math.floor(Date.now() / 86_400_000)}:${viewer.id}` : `tr:pub:${hour}:${ip}`
  const rlLimit = viewer ? 300 : 160
  if (await isTranslateRateLimited(c.env.DB, rlKey, rlLimit)) {
    return c.json({ error: 'rate_limited' }, 429)
  }

  const [joinRows, structured, postMenuRow, storeMenuRow, claim, latestComments] = await Promise.all([
    c.env.DB.prepare(
      `SELECT o.buyer_id AS user_id, o.item_text, o.note
         FROM orders o
        WHERE o.post_id = ? AND o.status NOT IN ('cancelled','expired')`,
    )
      .bind(postId)
      .all<{ user_id: string; item_text: string | null; note: string | null }>(),
    c.env.DB.prepare('SELECT items FROM structured WHERE post_id = ?')
      .bind(postId)
      .first<{ items: string }>(),
    c.env.DB.prepare('SELECT items FROM post_menu WHERE post_id = ?')
      .bind(postId)
      .first<{ items: string }>()
      .catch(() => null),
    post.store_id
      ? c.env.DB.prepare('SELECT items FROM store_menu WHERE store_id = ?')
          .bind(post.store_id)
          .first<{ items: string }>()
          .catch(() => null)
      : Promise.resolve(null),
    c.env.DB.prepare('SELECT responder_id FROM claims WHERE post_id = ?')
      .bind(postId)
      .first<{ responder_id: string }>(),
    c.env.DB.prepare(
      `SELECT body FROM post_comments
        WHERE post_id = ? AND deleted_at IS NULL
        ORDER BY created_at DESC LIMIT 5`,
    )
      .bind(postId)
      .all<{ body: string }>()
      .catch(() => ({ results: [] as { body: string }[] })),
  ])

  const isAuthor = viewer != null && post.author_id === viewer.id
  const isPickupOwner = viewer != null && post.pickup_owner_id === viewer.id
  const canSeeRow = (uid: string) =>
    viewer != null && (isAuthor || claim?.responder_id === viewer.id || uid === viewer.id)
  const involved =
    viewer != null &&
    (isAuthor ||
      claim?.responder_id === viewer.id ||
      (joinRows.results ?? []).some((r) => r.user_id === viewer.id))

  const batchItems: { text: string; context: TranslateContext }[] = []
  const push = (val: string | null | undefined, context: TranslateContext) => {
    if (typeof val === 'string' && val.trim()) {
      batchItems.push({ text: val.trim(), context })
    }
  }

  push(post.store_name, 'place')
  push(post.school_name, 'place')
  push(post.area, 'place')
  if (post.pickup_visibility === 'public' || isAuthor || isPickupOwner) {
    push(post.pickup_point_name, 'place')
  }

  const menuList = postMenuRow
    ? parseMenuItemsJson(postMenuRow.items)
    : storeMenuRow
      ? parseMenuItemsJson(storeMenuRow.items)
      : []
  for (const m of menuList) {
    push(m.name, 'item')
    push(m.note, 'note')
  }

  if (structured?.items) {
    try {
      const items = JSON.parse(structured.items) as { name?: string; note?: string | null }[]
      for (const it of items) {
        push(it.name, 'item')
        if (involved) push(it.note, 'note')
      }
    } catch {
      /* ignore malformed JSON */
    }
  }

  for (const r of joinRows.results ?? []) {
    if (!canSeeRow(r.user_id)) continue
    push(r.item_text, 'item')
    push(r.note, 'note')
  }

  for (const cm of latestComments.results ?? []) {
    push(cm.body, 'comment')
  }

  try {
    const res = await translateBatch(c.env, batchItems, lang)
    return c.json({ translations: res.translations })
  } catch (err) {
    console.error('[translate:post-fields] failed', String(err))
    return c.json({ error: 'translation_failed' }, 502)
  }
})

// On-demand / auto translation for public post comments via local AI.
posts.post('/:id/comments/:commentId/translate', async (c) => {
  const req = (await c.req.json().catch(() => ({}))) as { lang?: string; force?: boolean }
  const lang = req.lang === 'en' || req.lang === 'zh-TW' ? req.lang : null
  if (!lang) return c.json({ error: 'invalid_lang' }, 400)

  const postId = c.req.param('id') ?? ''
  const commentId = c.req.param('commentId') ?? ''
  const row = await c.env.DB
    .prepare(
      `SELECT cm.body
         FROM post_comments cm
         JOIN posts p ON p.id = cm.post_id
        WHERE cm.id = ? AND cm.post_id = ? AND cm.deleted_at IS NULL AND p.hidden_at IS NULL`,
    )
    .bind(commentId, postId)
    .first<{ body: string }>()
  if (!row) return c.json({ error: 'not_found' }, 404)

  const ip = c.req.raw.headers.get('cf-connecting-ip') ?? 'local'
  const hour = Math.floor(Date.now() / 3_600_000)
  if (await isTranslateRateLimited(c.env.DB, `tr:pub:${hour}:${ip}`, 160)) {
    return c.json({ error: 'rate_limited' }, 429)
  }

  try {
    const res = await translateText(c.env, row.body, lang, {
      context: 'comment',
      force: Boolean(req.force),
    })
    if (!res) return c.json({ error: 'not_found' }, 404)
    return c.json(res)
  } catch (err) {
    console.error('[translate:comment] failed', String(err))
    return c.json({ error: 'translation_failed' }, 502)
  }
})

// OFFER: aggregated shopping list (order sheet) for whoever is going to buy.
// Groups active orders by item text; the author's own structured items are
// included under their name. Totals are best-effort from price hints.
posts.get('/:id/order-sheet', async (c) => {
  const viewer = c.get('user') as AppUser | undefined
  const post = await c.env.DB.prepare(
    `SELECT p.*, u.name AS author_name,
       s.canonical_name AS store_name,
       s.place_id AS store_place_id,
       s.maps_url AS store_maps_url
      FROM posts p JOIN user u ON u.id = p.author_id
      LEFT JOIN stores s ON s.id = p.store_id
      WHERE p.id = ?1`,
  )
    .bind(c.req.param('id'))
    .first<{
      id: string
      kind: 'request' | 'offer'
      status: string
      author_id: string
      cutoff_at: number | null
      author_name: string
      store_id: string | null
      store_name: string | null
      store_place_id: string | null
      store_maps_url: string | null
    }>()
  if (!post) return c.json({ error: 'not_found' }, 404)
  if (post.kind !== 'offer') return c.json({ error: 'not_an_offer' }, 409)
  // R1.5: mutually blocked pairs do not reach each other's sheets.
  if (viewer && (await blockedEitherWay(c.env.DB, viewer.id, post.author_id))) {
    return c.json({ error: 'not_found' }, 404)
  }

  type Buyer = {
    user_id?: string | null
    user_name: string
    qty: number
    note: string | null
    price_est: number | null
    paid?: boolean
    offline?: boolean
    is_me?: boolean
  }
  type LineAgg = { qty: number; subtotal: number | null; buyers: Buyer[] }
  const lines = new Map<string, LineAgg>()
  const addLine = (target: Map<string, LineAgg>, item: string | null, buyer: Buyer) => {
    const key = (item ?? '').trim()
    const line = target.get(key) ?? { qty: 0, subtotal: 0, buyers: [] }
    line.qty += buyer.qty
    if (buyer.price_est != null) {
      // 行內一旦被未知價格標記為 null 就恆為 null，不因後來者有價而復活（與順序無關）。
      if (line.subtotal !== null) {
        line.subtotal = line.subtotal + buyer.qty * buyer.price_est
      }
    } else {
      line.subtotal = null
    }
    line.buyers.push(buyer)
    target.set(key, line)
  }

  // The author's own confirmed item list (from compose / AI extraction / "+ 新增自己的餐點").
  const [structured, postMenuRow, storeMenuRow] = await Promise.all([
    c.env.DB.prepare('SELECT items FROM structured WHERE post_id = ?')
      .bind(post.id)
      .first<{ items: string }>(),
    c.env.DB.prepare('SELECT items FROM post_menu WHERE post_id = ?')
      .bind(post.id)
      .first<{ items: string }>()
      .catch(() => null),
    post.store_id
      ? c.env.DB.prepare('SELECT items FROM store_menu WHERE store_id = ?')
          .bind(post.store_id)
          .first<{ items: string }>()
          .catch(() => null)
      : Promise.resolve(null),
  ])
  const menuPriceByName = new Map<string, number>()
  for (const m of parseMenuItemsJson(storeMenuRow?.items)) {
    if (m.price != null) menuPriceByName.set(m.name.trim().toLowerCase(), m.price)
  }
  for (const m of parseMenuItemsJson(postMenuRow?.items)) {
    if (m.price != null) menuPriceByName.set(m.name.trim().toLowerCase(), m.price)
  }

  const authorRows: {
    name: string
    qty?: number
    price?: number | null
    note?: string | null
    forName?: string | null
    paid?: boolean
  }[] = structured
    ? (JSON.parse(structured.items) as {
        name: string
        qty?: number
        price?: number | null
        note?: string | null
        forName?: string | null
        paid?: boolean
      }[])
    : []

  for (const it of authorRows) {
    let priceEst: number | null =
      typeof it.price === 'number' && Number.isFinite(it.price) && it.price >= 0
        ? Math.floor(it.price)
        : null
    let cleanedNote: string | null = it.note?.trim() || null

    // Parse legacy/UI price-in-note like "NT$169", "$169", "169元", or "NT$169 · 微辣"
    if (priceEst == null && cleanedNote) {
      const exactPrice = cleanedNote.match(/^(?:NT\$|\$)\s*(\d{1,5})\s*元?$/i)
      const trailingYuan = cleanedNote.match(/^(\d{1,5})\s*元$/)
      const prefixPrice = cleanedNote.match(/^(?:NT\$|\$)\s*(\d{1,5})\s*(?:[·•,，/｜|]\s*)(.+)$/i)
      const suffixPrice = cleanedNote.match(/^(.+?)\s*(?:[·•,，/｜|]\s*)(?:NT\$|\$)\s*(\d{1,5})\s*元?$/i)
      if (exactPrice) {
        priceEst = Number(exactPrice[1])
        cleanedNote = null
      } else if (trailingYuan) {
        priceEst = Number(trailingYuan[1])
        cleanedNote = null
      } else if (prefixPrice) {
        priceEst = Number(prefixPrice[1])
        cleanedNote = prefixPrice[2].trim() || null
      } else if (suffixPrice) {
        priceEst = Number(suffixPrice[2])
        cleanedNote = suffixPrice[1].trim() || null
      }
    }

    // Fallback to matching item price on the post's reference menu
    if (priceEst == null && it.name) {
      const lookup = menuPriceByName.get(it.name.trim().toLowerCase())
      if (lookup != null) priceEst = lookup
    }

    const proxyName = it.forName?.trim() || null
    addLine(lines, it.name ?? '', {
      user_id: proxyName ? null : post.author_id,
      user_name: proxyName ?? post.author_name,
      qty: it.qty ?? 1,
      note: cleanedNote,
      price_est: priceEst,
      paid: Boolean(it.paid),
      offline: Boolean(proxyName),
    })
  }

  // R2+R4: group members are read from ORDERS in confirmed/completed states
  // (including `settled`, matching join_count/mine/responses so settling an
  // order never wipes it from the shopping list). Declined, cancelled, and
  // expired buyers dropped out and do not appear here (review B-3).
  const joins = await c.env.DB.prepare(
    `SELECT o.buyer_id AS user_id, o.item_text, o.qty, o.note, o.paid_at, o.status,
            COALESCE(o.meal_price_actual, o.meal_price_est) AS price_est, u.name AS user_name
     FROM orders o JOIN user u ON u.id = o.buyer_id
     WHERE o.post_id = ?1 AND o.status IN ('accepted','buying','bought','at_pickup','picked_up','settled')
     ORDER BY o.created_at`,
  )
    .bind(post.id)
    .all<{
      user_id: string
      item_text: string | null
      qty: number
      note: string | null
      paid_at: number | null
      status: string
      price_est: number | null
      user_name: string
    }>()
  const splitMultiOrder = (r: {
    item_text: string | null
    qty: number
    price_est: number | null
  }): { name: string; qty: number; price_est: number | null }[] => {
    const raw = (r.item_text ?? '').trim()
    const orderQty = Math.max(1, Number(r.qty) || 1)
    const rawParts = raw
      ? raw
          .split(/\s*\+\s*/)
          .map((s) => s.trim())
          .filter(Boolean)
      : []

    // Single-item order (no "+"): parse optional trailing "×N" (e.g. MCP "炒麵 ×3")
    // so the item merges cleanly by base name and never double-multiplies qty or total price.
    if (rawParts.length <= 1) {
      if (!raw) return [{ name: '', qty: orderQty, price_est: r.price_est }]
      const m = raw.match(/^(.+?)\s*[×xX*]\s*(\d{1,2})$/)
      const cleanName = m ? m[1].trim() : raw
      const itemQty = m ? Math.min(20, Math.max(1, Number(m[2]))) : orderQty
      const menuPrice = menuPriceByName.get(cleanName.toLowerCase()) ?? null
      let unitPrice: number | null
      if (r.price_est == null) {
        unitPrice = menuPrice
      } else if (itemQty === 1) {
        unitPrice = r.price_est
      } else if (m) {
        // Explicit "item ×N" (e.g. MCP) stores order total in meal_price_est unless equal to known unit price
        unitPrice = menuPrice != null && r.price_est === menuPrice ? menuPrice : r.price_est / itemQty
      } else if (menuPrice != null && r.price_est === menuPrice * itemQty) {
        // Order total stored without inline suffix
        unitPrice = menuPrice
      } else {
        // Legacy Web UI single-item join stores unit price in meal_price_est
        unitPrice = r.price_est
      }
      return [{ name: cleanName, qty: itemQty, price_est: unitPrice }]
    }

    // Multi-item order ("A + B" or "A ×2 + B"):
    // Each part carries its OWN quantity (default 1); NEVER multiply by order-level r.qty
    // (r.qty is the total item/slot count across the order, e.g. 2 for two 1x items),
    // and r.price_est is the order's total meal price (NEVER r.qty * r.price_est).
    const parts = rawParts.map((p) => {
      const m = p.match(/^(.+?)\s*[×xX*]\s*(\d{1,2})$/)
      const name = m ? m[1].trim() : p
      const partQty = m ? Math.min(20, Math.max(1, Number(m[2]))) : 1
      const menuPrice = menuPriceByName.get(name.toLowerCase()) ?? null
      return { name, qty: partQty, price_est: menuPrice }
    })
    const orderTotal = r.price_est
    if (orderTotal != null) {
      const unknownIdx = parts
        .map((p, idx) => (p.price_est == null ? idx : -1))
        .filter((idx) => idx >= 0)
      if (unknownIdx.length === 1) {
        const idx = unknownIdx[0]
        const knownSum = parts.reduce(
          (acc, p, i) => (i === idx ? acc : acc + (p.price_est ?? 0) * p.qty),
          0,
        )
        const rem = orderTotal - knownSum
        if (rem >= 0) {
          parts[idx].price_est = rem / parts[idx].qty
        }
      } else if (unknownIdx.length === 0) {
        const knownSum = parts.reduce((acc, p) => acc + (p.price_est ?? 0) * p.qty, 0)
        if (knownSum !== orderTotal) {
          const last = parts[parts.length - 1]
          const othersSum = knownSum - (last.price_est ?? 0) * last.qty
          const rem = orderTotal - othersSum
          if (rem >= 0) {
            last.price_est = rem / last.qty
          }
        }
      }
    }
    return parts
  }

  const joinList = joins.results ?? []
  for (const r of joinList) {
    const paid = Boolean(r.paid_at || r.status === 'settled')
    for (const part of splitMultiOrder(r)) {
      addLine(lines, part.name, {
        user_id: r.user_id,
        user_name: r.user_name,
        qty: part.qty,
        note: r.note,
        price_est: part.price_est,
        paid,
      })
    }
  }

  const publicSheet = {
    post_id: post.id,
    store_name: post.store_name ?? null,
    store_maps_uri: mapsUrlForStore({
      store_place_id: post.store_place_id,
      store_maps_url: post.store_maps_url,
      store_name: post.store_name,
    }),
    status: effectiveStatus(post, Date.now()),
    generated_at: Date.now(),
  }

  // 4-tier Order Sheet visibility:
  // 1. anonymous   -> nothing shown; frontend prompts login to view.
  // 2. author      -> full sheet (items, buyers, notes, prices, paid, subtotals, total).
  // 3. participant -> Scheme A: all merged items + qty + buyer display names;
  //                   other buyers' notes, prices, paid flags & subtotals stay private.
  // 4. signed_in   -> Scheme B: all merged items + aggregated qty only (no buyer names,
  //                   no notes, no prices/subtotals).
  if (!viewer) {
    return c.json({
      ...publicSheet,
      visibility: 'anonymous' as const,
      restricted: true,
      lines: [],
      others: null,
      total: null,
      partial: false,
    })
  }

  const isAuthor = post.author_id === viewer.id
  if (!isAuthor) {
    const isParticipant = joinList.some((r) => r.user_id === viewer.id)
    if (isParticipant) {
      const ordered = [...lines.entries()].map(([item, l]) => ({
        item: item === '' ? null : item,
        qty: l.qty,
        subtotal: null,
        buyers: l.buyers.map((b) => {
          const isMe = b.user_id === viewer.id
          return {
            user_name: b.user_name,
            qty: b.qty,
            note: isMe ? b.note : null,
            price_est: isMe ? b.price_est : null,
            ...(isMe && b.paid ? { paid: true } : {}),
            ...(isMe ? { is_me: true } : {}),
          }
        }),
      }))
      return c.json({
        ...publicSheet,
        visibility: 'participant' as const,
        restricted: true,
        lines: ordered,
        others: null,
        total: null,
        partial: false,
      })
    }

    // Signed-in non-participant (Scheme B): aggregated items & counts only, no names/notes/prices.
    const ordered = [...lines.entries()].map(([item, l]) => ({
      item: item === '' ? null : item,
      qty: l.qty,
      subtotal: null,
      buyers: [],
    }))
    const totalPeople = new Set(joinList.map((o) => o.user_id)).size
    const totalQty = [...lines.values()].reduce((s, l) => s + l.qty, 0)
    return c.json({
      ...publicSheet,
      visibility: 'signed_in' as const,
      restricted: true,
      lines: ordered,
      others: totalPeople > 0 ? { people: totalPeople, qty: totalQty } : null,
      total: null,
      partial: false,
    })
  }

  const ordered = [...lines.entries()].map(([item, l]) => ({
    item: item === '' ? null : item,
    qty: l.qty,
    subtotal: l.subtotal,
    buyers: l.buyers.map(({ user_id: _uid, ...rest }) => rest),
  }))

  let total: number | null = null
  let partial = false
  for (const l of ordered) {
    if (l.subtotal == null) partial = true
    else total = (total ?? 0) + l.subtotal
  }

  return c.json({
    ...publicSheet,
    visibility: 'author' as const,
    restricted: false,
    lines: ordered,
    others: null,
    total,
    partial,
  })
})

posts.post('/:id/join', async (c) => {
  const user = c.get('user')
  const post = await loadPost(c, c.req.param('id'))
  if (!post) return c.json({ error: 'not_found' }, 404)
  if (post.kind !== 'offer') return c.json({ error: 'not_an_offer' }, 409)
  if (post.author_id === user.id) return c.json({ error: 'cannot_join_own' }, 409)
  if (effectiveStatus(post, Date.now()) !== 'open') return c.json({ error: 'closed' }, 410)
  // R1.5: blocking applies BOTH ways on actions too - if either side
  // blocked the other, the actor cannot join the group they cannot see.
  if (await blockedEitherWay(c.env.DB, post.author_id, user.id)) {
    return c.json({ error: 'blocked' }, 403)
  }

  const parsed = joinSchema.safeParse(await c.req.json().catch(() => ({})))
  if (!parsed.success) return c.json({ error: 'invalid_body' }, 400)

  // R2: joining CREATES AN ORDER (PM-approved: auto-accepted, runner = the
  // offer author from creation). Seat capacity is enforced by ONE guarded
  // statement - the post-status/cutoff/capacity checks and the INSERT are
  // the same statement, and D1's single serialized writer makes concurrent
  // joins land one at a time (two racing joins for the last seat: exactly
  // one sees changes=1). Everything after it in the batch (events, the
  // author's notification) is itself conditional on the new order really
  // existing in 'accepted' (review A-1). ON CONFLICT DO NOTHING is
  // required: a plain INSERT colliding with UNIQUE would roll back the
  // whole batch.
  const db = c.env.DB
  const now = Date.now()
  const orderId = crypto.randomUUID()
  const createdEvtId = crypto.randomUUID()
  const acceptedEvtId = crypto.randomUUID()
  const notifyJob: NotificationJob = {
    type: 'notification',
    kind: 'join_notify',
    postId: post.id,
    actorName: user.name,
    itemText: parsed.data.itemText ?? undefined,
    // suffix = this join's event id + the recipient: a rejoin cycle
    // produces a FRESH notification instead of being deduped away.
    dedupeSuffix: acceptedEvtId,
    outboxId: outboxIdFor('join_notify', post.id, `${acceptedEvtId}:${post.author_id}`),
  }
  const guardedInsert = db.prepare(
    `INSERT INTO orders (id, post_id, buyer_id, runner_id, item_text, note, qty,
                         meal_price_est, fee_amount, status, created_at, updated_at)
     SELECT ?, ?, ?, (SELECT author_id FROM posts WHERE id = ?), ?, ?, ?, ?,
            (SELECT MIN(COALESCE(fee_offered, 0), ?) FROM posts WHERE id = ?),
            'accepted', ?, ?
     WHERE (SELECT status FROM posts WHERE id = ?) = 'open'
       AND ((SELECT cutoff_at FROM posts WHERE id = ?) IS NULL
            OR (SELECT cutoff_at FROM posts WHERE id = ?) >= ?)
       AND ((SELECT capacity FROM posts WHERE id = ?) IS NULL
            OR (SELECT COALESCE(SUM(qty), 0) FROM orders WHERE post_id = ?
                  AND status IN ${ACTIVE_SQL}) + ? <=
                (SELECT capacity FROM posts WHERE id = ?))
     ON CONFLICT (post_id, buyer_id) DO NOTHING`,
  )
  const insertRes = await db.batch([
    guardedInsert.bind(
      orderId,
      post.id,
      user.id,
      post.id,
      parsed.data.itemText ?? null,
      parsed.data.note ?? null,
      parsed.data.qty,
      parsed.data.priceEst ?? null,
      MAX_FEE_OFFERED,
      post.id,
      now,
      now,
      post.id,
      post.id,
      post.id,
      now,
      post.id,
      post.id,
      parsed.data.qty,
      post.id,
    ),
    conditionalEventStmt(
      db,
      { id: createdEvtId, orderId, type: 'created', actorId: null, at: now },
      orderId,
      'accepted',
    ),
    conditionalEventStmt(
      db,
      { id: acceptedEvtId, orderId, type: 'accepted', actorId: null, at: now },
      orderId,
      'accepted',
    ),
    buildOrderConditionalOutboxInsert(db, notifyJob, orderId, 'accepted'),
  ])
  if ((insertRes[0]?.meta?.changes ?? 0) === 1) {
    fireOutbox(c, [notifyJob])
    broadcastRealtime(c.env, c.executionCtx, { scope: 'post', id: post.id, reason: 'joined' })
    c.executionCtx.waitUntil(syncTelegramOrderCards(c.env, orderId))
    c.executionCtx.waitUntil(refreshTelegramPostCards(c.env, post.id))
    return c.json({ ok: true, order_id: orderId })
  }

  // Guard lost. Re-read to tell apart: not open anymore (410), seat taken
  // (409 capacity_full), already in (409 already_joined), or a cancelled /
  // expired row of mine -> rejoin (revive it with the same guarded rules).
  const existing = await db
    .prepare('SELECT id, status FROM orders WHERE post_id = ? AND buyer_id = ?')
    .bind(post.id, user.id)
    .first<{ id: string; status: OrderStatus }>()
  if (!existing) {
    const fresh = await loadPost(c, post.id)
    if (!fresh || effectiveStatus(fresh, Date.now()) !== 'open') {
      return c.json({ error: 'closed' }, 410)
    }
    return c.json({ error: 'capacity_full' }, 409)
  }
  if (existing.status !== 'cancelled' && existing.status !== 'expired') {
    return c.json({ error: 'already_joined' }, 409)
  }

  // P0-2 same-run re-entry lock: a buyer whose seat the group host
  // explicitly DECLINED (host cancel before buying, event type 'decline')
  // may not rejoin this run. Detected from order_events (no new column):
  // a decline event written by the run's own runner on this buyer's order.
  const declined = await db
    .prepare(
      `SELECT 1 AS ok
         FROM order_events e
         JOIN orders o ON o.id = e.order_id
        WHERE o.post_id = ? AND o.buyer_id = ? AND e.type = 'decline'
          AND e.actor_id = o.runner_id
        LIMIT 1`,
    )
    .bind(post.id, user.id)
    .first()
  if (declined) return c.json({ error: 'declined_by_host' }, 409)

  const reopenedEvtId = crypto.randomUUID()
  const rejoinJob: NotificationJob = {
    ...notifyJob,
    dedupeSuffix: reopenedEvtId,
    outboxId: outboxIdFor('join_notify', post.id, `${reopenedEvtId}:${post.author_id}`),
  }
  const rejoinUpd = await db
    .prepare(
      `UPDATE orders
         SET status = 'accepted', item_text = ?, note = ?, qty = ?, meal_price_est = ?,
             fee_amount = (SELECT MIN(COALESCE(fee_offered, 0), ?) FROM posts WHERE id = ?),
             updated_at = ?
       WHERE id = ? AND status IN ('cancelled','expired')
         AND (SELECT status FROM posts WHERE id = ?) = 'open'
         AND ((SELECT cutoff_at FROM posts WHERE id = ?) IS NULL
              OR (SELECT cutoff_at FROM posts WHERE id = ?) >= ?)
         AND ((SELECT capacity FROM posts WHERE id = ?) IS NULL
              OR (SELECT COALESCE(SUM(qty), 0) FROM orders WHERE post_id = ?
                    AND status IN ${ACTIVE_SQL}) + ? <=
                  (SELECT capacity FROM posts WHERE id = ?))`,
    )
    .bind(
      parsed.data.itemText ?? null,
      parsed.data.note ?? null,
      parsed.data.qty,
      parsed.data.priceEst ?? null,
      MAX_FEE_OFFERED,
      post.id,
      now,
      existing.id,
      post.id,
      post.id,
      post.id,
      now,
      post.id,
      post.id,
      parsed.data.qty,
      post.id,
    )
    .run()
  if ((rejoinUpd.meta?.changes ?? 0) === 1) {
    // Guard won: event + notification (still conditional as defense).
    await db.batch([
      conditionalEventStmt(
        db,
        { id: reopenedEvtId, orderId: existing.id, type: 'reopened', actorId: user.id, at: now },
        existing.id,
        'accepted',
      ),
      buildOrderConditionalOutboxInsert(db, rejoinJob, existing.id, 'accepted'),
    ])
    fireOutbox(c, [rejoinJob])
    broadcastRealtime(c.env, c.executionCtx, { scope: 'post', id: post.id, reason: 'rejoined' })
    c.executionCtx.waitUntil(syncTelegramOrderCards(c.env, existing.id))
    c.executionCtx.waitUntil(refreshTelegramPostCards(c.env, post.id))
    return c.json({ ok: true, order_id: existing.id })
  }
  const cur = await db
    .prepare('SELECT status FROM orders WHERE id = ?')
    .bind(existing.id)
    .first<{ status: OrderStatus }>()
  if (cur && cur.status === 'accepted') return c.json({ ok: true, order_id: existing.id })
  const fresh = await loadPost(c, post.id)
  if (!fresh || effectiveStatus(fresh, Date.now()) !== 'open') {
    return c.json({ error: 'closed' }, 410)
  }
  return c.json({ error: 'capacity_full' }, 409)
})

posts.post('/:id/leave', async (c) => {
  const user = c.get('user')
  const post = await loadPost(c, c.req.param('id'))
  if (!post) return c.json({ error: 'not_found' }, 404)
  // R2: leave is an ORDER operation (winding down my own seat), not a
  // response-row delete. Only requested/accepted orders may leave; an
  // order already buying (or past) is in motion and stays as it is
  // (review B-3). Legacy responses rows are deliberately NOT deleted -
  // expand/contract keeps old child rows; the read layer is orders-based
  // (mandatory design-review fix 2a).
  const order = await c.env.DB.prepare(
    'SELECT id, status FROM orders WHERE post_id = ? AND buyer_id = ?',
  )
    .bind(post.id, user.id)
    .first<{ id: string; status: OrderStatus }>()
  if (!order) return c.json({ ok: true }) // nothing of mine in this run
  if (order.status === 'cancelled') return c.json({ ok: true, idempotent: true })
  if (order.status !== 'requested' && order.status !== 'accepted') {
    return c.json({ error: 'invalid_transition' }, 409)
  }

  const db = c.env.DB
  const now = Date.now()
  const eventId = crypto.randomUUID()
  const job = orderNotifyJob(post.id, order.id, eventId, post.author_id, 'leave')
  // Guard first, downstream second (same pattern as /api/orders/:id/
  // transitions): the conditional UPDATE is the mutex; events/outbox are
  // only written by the request that actually flipped the order.
  const res = await db
    .prepare(
      "UPDATE orders SET status = 'cancelled', updated_at = ? WHERE id = ? AND status IN ('requested','accepted')",
    )
    .bind(now, order.id)
    .run()
  if ((res.meta?.changes ?? 0) === 0) {
    const cur = await db.prepare('SELECT status FROM orders WHERE id = ?')
      .bind(order.id)
      .first<{ status: OrderStatus }>()
    if (cur?.status === 'cancelled') return c.json({ ok: true, idempotent: true })
    return c.json({ error: 'invalid_transition' }, 409)
  }
  await db.batch([
    conditionalEventStmt(
      db,
      { id: eventId, orderId: order.id, type: 'cancel', actorId: user.id, at: now },
      order.id,
      'cancelled',
    ),
    buildOrderConditionalOutboxInsert(db, job, order.id, 'cancelled'),
  ])
  fireOutbox(c, [job])
  broadcastRealtime(c.env, c.executionCtx, { scope: 'post', id: post.id, reason: 'left' })
  c.executionCtx.waitUntil(syncTelegramOrderCards(c.env, order.id))
  c.executionCtx.waitUntil(refreshTelegramPostCards(c.env, post.id))
  return c.json({ ok: true })
})

// REQUEST: other users raise a hand to help.
posts.post('/:id/help', async (c) => {
  const user = c.get('user')
  const post = await loadPost(c, c.req.param('id'))
  if (!post) return c.json({ error: 'not_found' }, 404)
  if (post.kind !== 'request') return c.json({ error: 'not_a_request' }, 409)
  if (post.author_id === user.id) return c.json({ error: 'cannot_help_self' }, 409)
  if (effectiveStatus(post, Date.now()) !== 'open') return c.json({ error: 'closed' }, 410)
  // R1.5: same both-way block rule as join.
  if (await blockedEitherWay(c.env.DB, post.author_id, user.id)) {
    return c.json({ error: 'blocked' }, 403)
  }

  const now = Date.now()
  const ins = await c.env.DB.prepare(
    `INSERT INTO responses (id, post_id, user_id, kind, created_at)
     VALUES (?, ?, ?, 'help', ?)
     ON CONFLICT (post_id, user_id, kind) DO NOTHING`,
  )
    .bind(crypto.randomUUID(), post.id, user.id, now)
    .run()

  // Notify the requester across in-app bell, Web Push, and Telegram DM on first offer to help!
  if ((ins.meta?.changes ?? 0) > 0) {
    const postRow = await c.env.DB.prepare('SELECT body FROM posts WHERE id = ?')
      .bind(post.id)
      .first<{ body: string }>()
    const preview = (postRow?.body ?? '').replace(/\s+/g, ' ').trim().slice(0, 60)
    const dedupeKey = `help_offer:${post.id}:${user.id}`
    await c.env.DB.prepare(
      `INSERT INTO notifications (id, user_id, dedupe_key, kind, post_id, payload, created_at)
       VALUES (?, ?, ?, 'help_offer', ?, ?, ?)
       ON CONFLICT(dedupe_key) DO NOTHING`,
    )
      .bind(
        crypto.randomUUID(),
        post.author_id,
        dedupeKey,
        post.id,
        JSON.stringify({
          actorName: user.name,
          postId: post.id,
          preview,
        }),
        now,
      )
      .run()
      .catch(() => {})

    const path = `/p/${post.id}?focus=activity`
    const pushBody = preview
      ? `${user.name} 表示可以幫忙代買「${preview}」，快來選定代買人！`
      : `${user.name} 表示可以幫你代買，快來選定代買人！`
    c.executionCtx.waitUntil(
      Promise.allSettled([
        sendPush(c.env, post.author_id, {
          title: '🙋 有人願意幫你代買！',
          body: pushBody,
          url: path,
        }),
        sendTelegramSimpleNotice(c.env, post.author_id, {
          title: '有人願意幫你代買！',
          body: pushBody,
          path,
          buttonLabel: '立即挑選代買人',
        }),
        refreshTelegramPostCards(c.env, post.id),
      ]),
    )
  }

  broadcastRealtime(c.env, c.executionCtx, { scope: 'post', id: post.id, reason: 'helped' })
  broadcastRealtime(c.env, c.executionCtx, { scope: 'feed', id: post.id, reason: 'helped' })
  return c.json({ ok: true })
})

// REQUEST author picks one helper -> post becomes 'claimed'.
posts.post('/:id/claim', async (c) => {
  const user = c.get('user')
  const post = await loadPost(c, c.req.param('id'))
  if (!post) return c.json({ error: 'not_found' }, 404)
  if (post.author_id !== user.id) return c.json({ error: 'only_author_claims' }, 403)

  const body = (await c.req.json().catch(() => ({}))) as { responderId?: string }
  const responderId = body.responderId
  if (!responderId) return c.json({ error: 'responder_required' }, 400)
  // R1.5: a mutually-blocked pair cannot transact - the author may not
  // hand the job to someone who can no longer see the post.
  if (await blockedEitherWay(c.env.DB, post.author_id, responderId)) {
    return c.json({ error: 'blocked' }, 403)
  }

  if (post.kind !== 'request' || effectiveStatus(post, Date.now()) !== 'open') {
    // Idempotent replay: same author re-claims the same responder on a post
    // they already claimed -> ok, no second row, no state change.
    if (post.status === 'claimed') {
      const existing = await c.env.DB.prepare(
        'SELECT responder_id FROM claims WHERE post_id = ?',
      )
        .bind(post.id)
        .first<{ responder_id: string }>()
      if (existing?.responder_id === responderId) return c.json({ ok: true })
    }
    return c.json({ error: 'invalid_state' }, 409)
  }

  const helper = await c.env.DB.prepare(
    "SELECT id FROM responses WHERE post_id = ? AND user_id = ? AND kind = 'help'",
  )
    .bind(post.id, responderId)
    .first()
  if (!helper) return c.json({ error: 'responder_not_found' }, 404)

  // R2 pre-read: does the author already have an order on this post?
  // After runner_released that row is 'cancelled' - re-claiming REVIVES it
  // via the conditional UPDATE below instead of colliding with
  // UNIQUE(post_id, buyer_id) (mandatory design-review fix 3).
  const authorOrder = await c.env.DB.prepare(
    'SELECT id, status FROM orders WHERE post_id = ? AND buyer_id = ?',
  )
    .bind(post.id, user.id)
    .first<{ id: string; status: OrderStatus }>()

  // Atomic claim guard: the conditional UPDATE is the single authority for
  // "one buyer per post". SQLite serialises writes, so exactly one concurrent
  // request sees changes=1; everyone else sees changes=0 and cannot touch
  // claims. (batch() is not used as the mutex - its transaction semantics are
  // not identical local vs production, and the old last-write-wins
  // ON CONFLICT DO UPDATE let a second claimer silently replace the first.)
  const won = await c.env.DB.prepare(
    `UPDATE posts SET status = 'claimed'
      WHERE id = ? AND status = 'open'
        AND (cutoff_at IS NULL OR cutoff_at >= ?)`,
  )
    .bind(post.id, Date.now())
    .run()
  if ((won.meta?.changes ?? 0) === 0) {
    // Lost the race: state changed between the read and this write.
    const existing = await c.env.DB.prepare(
      'SELECT responder_id FROM claims WHERE post_id = ?',
    )
      .bind(post.id)
      .first<{ responder_id: string }>()
    if (existing?.responder_id === responderId) return c.json({ ok: true })
    return c.json({ error: 'invalid_state' }, 409)
  }

  // R2: claiming also creates the author's own order (they are the payer;
  // the claimed helper becomes runner_id). Same batch as the claims upsert,
  // all downstream writes conditional on the order really being accepted.
  const db = c.env.DB
  const now = Date.now()
  const reopen =
    authorOrder != null && (authorOrder.status === 'cancelled' || authorOrder.status === 'expired')
  const orderId = reopen ? authorOrder!.id : crypto.randomUUID()
  const createdEvtId = crypto.randomUUID()
  const acceptedEvtId = crypto.randomUUID()
  const job = orderNotifyJob(post.id, orderId, acceptedEvtId, responderId, 'claim_accepted')
  const stmts: D1PreparedStatement[] = [
    db.prepare(
      `INSERT INTO claims (post_id, responder_id, created_at)
       VALUES (?, ?, ?)
       ON CONFLICT(post_id) DO UPDATE SET responder_id = excluded.responder_id, created_at = excluded.created_at`,
    ).bind(post.id, responderId, now),
  ]
  if (reopen) {
    stmts.push(
      db
        .prepare(
          "UPDATE orders SET runner_id = ?, status = 'accepted', updated_at = ? WHERE id = ? AND status IN ('cancelled','expired')",
        )
        .bind(responderId, now, authorOrder!.id),
      conditionalEventStmt(
        db,
        { id: acceptedEvtId, orderId, type: 'reopened', actorId: user.id, at: now },
        orderId,
        'accepted',
      ),
    )
  } else if (authorOrder == null) {
    stmts.push(
      db
        .prepare(
          `INSERT INTO orders (id, post_id, buyer_id, runner_id, qty, fee_amount, status, created_at, updated_at)
           VALUES (?, ?, ?, ?, 1, (SELECT MIN(COALESCE(fee_offered, 0), ?) FROM posts WHERE id = ?), 'accepted', ?, ?)
           ON CONFLICT (post_id, buyer_id) DO NOTHING`,
        )
        .bind(orderId, post.id, user.id, responderId, MAX_FEE_OFFERED, post.id, now, now),
      conditionalEventStmt(
        db,
        { id: createdEvtId, orderId, type: 'created', actorId: user.id, at: now },
        orderId,
        'accepted',
      ),
      conditionalEventStmt(
        db,
        { id: acceptedEvtId, orderId, type: 'accepted', actorId: user.id, at: now },
        orderId,
        'accepted',
      ),
    )
  }
  stmts.push(buildOrderConditionalOutboxInsert(db, job, orderId, 'accepted'))
  await db.batch(stmts)
  fireOutbox(c, [job])
  broadcastRealtime(c.env, c.executionCtx, { scope: 'post', id: post.id, reason: 'claimed' })
  c.executionCtx.waitUntil(syncTelegramOrderCards(c.env, orderId))
  c.executionCtx.waitUntil(refreshTelegramPostCards(c.env, post.id))
  return c.json({ ok: true })
})

// Author closes/cancels. Offers normally close via cutoff (the DO alarm);
// early close is allowed. R2: winding a post down cascades into its
// orders - but only orders that were never promised a future transaction:
//   close/cutoff -> only 'requested' orders expire (B-2: accepted runs
//     complete normally, exactly like the DO does at cutoff);
//   cancel (author) -> 'requested' AND 'accepted' orders cancel (PM
//     decision) with an event + buyer notification; anything at buying or
//     later is already in motion and the parties finish it themselves.
posts.post('/:id/close', async (c) => close(c, 'closed'))
posts.post('/:id/cancel', async (c) => close(c, 'cancelled'))

async function close(c: Context<AppEnv>, status: 'closed' | 'cancelled') {
  const user = c.get('user')
  const post = await loadPost(c, c.req.param('id'))
  if (!post) return c.json({ error: 'not_found' }, 404)
  if (post.author_id !== user.id) return c.json({ error: 'only_author' }, 403)
  if (post.status !== 'open' && post.status !== 'claimed') {
    return c.json({ error: 'invalid_state' }, 409)
  }
  const db = c.env.DB
  const now = Date.now()
  const terminal: OrderStatus = status === 'cancelled' ? 'cancelled' : 'expired'
  const cascadeFrom =
    status === 'cancelled' ? "IN ('requested','accepted')" : "= 'requested'"
  // Guarded post close first (a concurrent close/cancel loses here, and
  // only the winner cascades into orders - otherwise both requests would
  // each write their own post_cancelled events).
  const postUpd = await db
    .prepare("UPDATE posts SET status = ?, closed_at = ? WHERE id = ? AND status IN ('open','claimed')")
    .bind(status, now, post.id)
    .run()
  if ((postUpd.meta?.changes ?? 0) === 0) {
    const cur = await loadPost(c, post.id)
    if (cur && cur.status === status) return c.json({ ok: true, idempotent: true })
    return c.json({ error: 'invalid_state' }, 409)
  }
  const affected = await db
    .prepare(`SELECT id, buyer_id FROM orders WHERE post_id = ? AND status ${cascadeFrom}`)
    .bind(post.id)
    .all<{ id: string; buyer_id: string }>()
  if ((affected.results ?? []).length === 0) {
    await postGroupSystemMessage(
      c.env,
      c.executionCtx,
      post.id,
      status === 'cancelled'
        ? '團主已取消本團，聊天室轉為唯讀。'
        : '團主已結單，停止接新單。',
    )
    broadcastRealtime(c.env, c.executionCtx, { scope: 'post', id: post.id, reason: status })
    broadcastRealtime(c.env, c.executionCtx, { scope: 'feed', id: post.id, reason: status })
    c.executionCtx.waitUntil(refreshTelegramPostCards(c.env, post.id))
    return c.json({ ok: true })
  }
  const stmts: D1PreparedStatement[] = [
    db
      .prepare(
        `UPDATE orders SET status = ?, updated_at = ? WHERE post_id = ? AND status ${cascadeFrom}`,
      )
      .bind(terminal, now, post.id),
  ]
  const jobs: NotificationJob[] = []
  for (const o of affected.results ?? []) {
    const evId = crypto.randomUUID()
    const evtType = status === 'cancelled' ? 'post_cancelled' : 'expire'
    stmts.push(
      conditionalEventStmt(
        db,
        {
          id: evId,
          orderId: o.id,
          type: evtType,
          actorId: status === 'cancelled' ? user.id : null,
          at: now,
          data: { post_status: status },
        },
        o.id,
        terminal,
      ),
    )
    const job = orderNotifyJob(post.id, o.id, evId, o.buyer_id, evtType)
    jobs.push(job)
    stmts.push(buildOrderConditionalOutboxInsert(db, job, o.id, terminal))
  }
  await db.batch(stmts)
  fireOutbox(c, jobs)
  await postGroupSystemMessage(
    c.env,
    c.executionCtx,
    post.id,
    status === 'cancelled'
      ? '團主已取消本團，聊天室轉為唯讀。'
      : '團主已結單，停止接新單。',
  )
  broadcastRealtime(c.env, c.executionCtx, { scope: 'post', id: post.id, reason: status })
  broadcastRealtime(c.env, c.executionCtx, { scope: 'feed', id: post.id, reason: status })
  c.executionCtx.waitUntil(refreshTelegramPostCards(c.env, post.id))
  c.executionCtx.waitUntil(
    Promise.all((affected.results ?? []).map((o) => syncTelegramOrderCards(c.env, o.id))),
  )
  return c.json({ ok: true })
}

const COMMENT_RATE_LIMIT_PER_HOUR = 30

const createCommentSchema = z.object({
  body: z.string().trim().min(1).max(500),
  replyToId: z.string().trim().min(1).max(64).nullable().optional(),
})

const deleteCommentSchema = z.object({
  reason: z.string().trim().max(200).nullable().optional(),
})

const reactionSchema = z.object({
  emoji: z.enum(REACTION_EMOJIS),
})

// GET /:id/comments — public read (anonymous-safe: strips author_id).
posts.get('/:id/comments', async (c) => {
  const viewer = c.get('user') as AppUser | undefined
  const postId = c.req.param('id') ?? ''
  const post = await loadPost(c, postId)
  if (!post) return c.json({ error: 'not_found' }, 404)
  const viewerIsAdmin = viewer != null && isAdminEmail(c.env, viewer.email)
  if (post.hidden_at != null && !viewerIsAdmin) {
    return c.json({ error: 'not_found' }, 404)
  }
  if (viewer && (await blockedEitherWay(c.env.DB, viewer.id, post.author_id))) {
    return c.json({ error: 'not_found' }, 404)
  }

  const vid = viewer?.id ?? ''
  const res = await c.env.DB
    .prepare(
      `SELECT c.id, c.post_id, c.author_id, c.reply_to_id, c.body, c.created_at,
              u.name AS author_name,
              (CASE WHEN up.avatar_r2_key IS NOT NULL THEN '/api/media/' || up.avatar_r2_key ELSE NULL END) AS author_avatar_url,
              (SELECT u2.name FROM post_comments p2 JOIN user u2 ON u2.id = p2.author_id WHERE p2.id = c.reply_to_id) AS reply_to_author_name,
              EXISTS (SELECT 1 FROM school_members sm WHERE sm.user_id = c.author_id) AS author_verified
         FROM post_comments c
         JOIN user u ON u.id = c.author_id
         LEFT JOIN user_prefs up ON up.user_id = c.author_id
        WHERE c.post_id = ?1
          AND c.deleted_at IS NULL
          AND NOT EXISTS (
            SELECT 1 FROM blocks b
             WHERE (b.user_id = c.author_id AND b.blocked_user_id = ?2)
                OR (b.user_id = ?2 AND b.blocked_user_id = c.author_id)
          )
        ORDER BY c.created_at ASC LIMIT 100`,
    )
    .bind(postId, vid)
    .all<{
      id: string
      post_id: string
      author_id: string
      reply_to_id: string | null
      body: string
      created_at: number
      author_name: string
      author_avatar_url: string | null
      reply_to_author_name: string | null
      author_verified: number
    }>()

  const comments = (res.results ?? []).map((r) => ({
    id: r.id,
    post_id: r.post_id,
    author_id: viewer ? r.author_id : null,
    author_name: r.author_name,
    author_avatar_url: r.author_avatar_url ?? null,
    reply_to_id: r.reply_to_id,
    reply_to_author_name: r.reply_to_author_name,
    body: r.body,
    created_at: r.created_at,
    is_post_author: r.author_id === post.author_id,
    author_verified: Boolean(r.author_verified),
    can_delete: viewer != null && (viewer.id === r.author_id || viewerIsAdmin),
  }))

  return c.json({ comments })
})

// POST /:id/comments — signed-in discussion comment with realtime + notifications.
posts.post('/:id/comments', async (c) => {
  const user = c.get('user')
  const susp = await getUserSuspension(c.env.DB, user.id)
  if (susp.suspended) {
    return c.json(
      { error: 'user_suspended', suspendedUntil: susp.suspendedUntil, reason: susp.reason },
      403,
    )
  }

  const postId = c.req.param('id') ?? ''
  const post = await loadPost(c, postId)
  if (!post || post.hidden_at != null) return c.json({ error: 'not_found' }, 404)
  if (await blockedEitherWay(c.env.DB, user.id, post.author_id)) {
    return c.json({ error: 'blocked' }, 403)
  }

  const parsed = createCommentSchema.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return c.json({ error: 'invalid_body', issues: parsed.error.issues }, 400)

  // Hourly per-user comment cap (prevents flood/spam while feeling unrestricted).
  const hour = Math.floor(Date.now() / 3_600_000)
  try {
    const rl = await c.env.DB
      .prepare(
        `INSERT INTO rate_limit_bucket (id, count, updated_at) VALUES (?, 1, ?)
         ON CONFLICT (id) DO UPDATE SET count = count + 1, updated_at = excluded.updated_at
         RETURNING count`,
      )
      .bind(`comment:user:${hour}:${user.id}`, Date.now())
      .first<{ count: number }>()
    if (Number(rl?.count ?? 1) > COMMENT_RATE_LIMIT_PER_HOUR) {
      return c.json({ error: 'rate_limited' }, 429)
    }
  } catch {
    /* fail open on counter error */
  }

  let replyToId: string | null = null
  let replyParentAuthorId: string | null = null
  let replyParentAuthorName: string | null = null
  if (parsed.data.replyToId) {
    const parent = await c.env.DB
      .prepare(
        `SELECT c.id, c.author_id, u.name AS author_name
           FROM post_comments c JOIN user u ON u.id = c.author_id
          WHERE c.id = ? AND c.post_id = ? AND c.deleted_at IS NULL`,
      )
      .bind(parsed.data.replyToId, postId)
      .first<{ id: string; author_id: string; author_name: string }>()
    if (!parent) return c.json({ error: 'reply_target_not_found' }, 404)
    replyToId = parent.id
    replyParentAuthorId = parent.author_id
    replyParentAuthorName = parent.author_name
  }

  const id = crypto.randomUUID()
  const now = Date.now()
  const preview = parsed.data.body.slice(0, 60)

  const stmts: D1PreparedStatement[] = [
    c.env.DB
      .prepare(
        `INSERT INTO post_comments (id, post_id, author_id, reply_to_id, body, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .bind(id, postId, user.id, replyToId, parsed.data.body, now),
  ]

  // Notify post author (if different from commenter).
  if (post.author_id !== user.id) {
    stmts.push(
      c.env.DB
        .prepare(
          `INSERT INTO notifications (id, user_id, dedupe_key, kind, post_id, payload, created_at)
           VALUES (?, ?, ?, 'post_comment', ?, ?, ?)
           ON CONFLICT (dedupe_key) DO NOTHING`,
        )
        .bind(
          crypto.randomUUID(),
          post.author_id,
          `comment:${id}:${post.author_id}`,
          postId,
          JSON.stringify({ actorName: user.name, preview }),
          now,
        ),
    )
  }

  // Notify replied-to commenter (if distinct from both commenter and post author).
  if (
    replyParentAuthorId &&
    replyParentAuthorId !== user.id &&
    replyParentAuthorId !== post.author_id
  ) {
    stmts.push(
      c.env.DB
        .prepare(
          `INSERT INTO notifications (id, user_id, dedupe_key, kind, post_id, payload, created_at)
           VALUES (?, ?, ?, 'comment_reply', ?, ?, ?)
           ON CONFLICT (dedupe_key) DO NOTHING`,
        )
        .bind(
          crypto.randomUUID(),
          replyParentAuthorId,
          `comment-reply:${id}:${replyParentAuthorId}`,
          postId,
          JSON.stringify({ actorName: user.name, preview }),
          now,
        ),
    )
  }

  await c.env.DB.batch(stmts)
  broadcastRealtime(c.env, c.executionCtx, { scope: 'post', id: postId, reason: 'comment' })

  const verifiedRow = await c.env.DB
    .prepare('SELECT 1 AS ok FROM school_members WHERE user_id = ? LIMIT 1')
    .bind(user.id)
    .first<{ ok: number }>()

  return c.json(
    {
      comment: {
        id,
        post_id: postId,
        author_id: user.id,
        author_name: user.name,
        reply_to_id: replyToId,
        reply_to_author_name: replyParentAuthorName,
        body: parsed.data.body,
        created_at: now,
        is_post_author: user.id === post.author_id,
        author_verified: Boolean(verifiedRow),
        can_delete: true,
      },
    },
    201,
  )
})

// DELETE /:id/comments/:commentId — author or admin soft-deletes a comment.
posts.delete('/:id/comments/:commentId', async (c) => {
  const user = c.get('user')
  const postId = c.req.param('id') ?? ''
  const commentId = c.req.param('commentId') ?? ''
  const comment = await c.env.DB
    .prepare('SELECT id, author_id, deleted_at FROM post_comments WHERE id = ? AND post_id = ?')
    .bind(commentId, postId)
    .first<{ id: string; author_id: string; deleted_at: number | null }>()
  if (!comment || comment.deleted_at != null) return c.json({ error: 'not_found' }, 404)

  const isAdmin = isAdminEmail(c.env, user.email)
  if (comment.author_id !== user.id && !isAdmin) {
    return c.json({ error: 'forbidden' }, 403)
  }

  const bodyParsed = deleteCommentSchema.safeParse(await c.req.json().catch(() => ({})))
  const reason = bodyParsed.success ? (bodyParsed.data.reason ?? null) : null

  await c.env.DB
    .prepare(
      'UPDATE post_comments SET deleted_at = ?, deleted_by = ?, delete_reason = ? WHERE id = ? AND deleted_at IS NULL',
    )
    .bind(Date.now(), user.id, reason, commentId)
    .run()

  if (isAdmin && comment.author_id !== user.id) {
    await writeAuditLog(c.env.DB, {
      adminId: user.id,
      action: 'delete_comment',
      targetKind: 'comment',
      targetId: commentId,
      note: reason,
    })
  }

  broadcastRealtime(c.env, c.executionCtx, { scope: 'post', id: postId, reason: 'comment_deleted' })
  return c.json({ ok: true })
})

// POST /:id/reactions — toggle 1-tap reaction emoji on a post.
posts.post('/:id/reactions', async (c) => {
  const user = c.get('user')
  const postId = c.req.param('id') ?? ''
  const post = await loadPost(c, postId)
  if (!post || post.hidden_at != null) return c.json({ error: 'not_found' }, 404)
  if (await blockedEitherWay(c.env.DB, user.id, post.author_id)) {
    return c.json({ error: 'blocked' }, 403)
  }

  const parsed = reactionSchema.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return c.json({ error: 'invalid_body' }, 400)
  const emoji = parsed.data.emoji

  const existing = await c.env.DB
    .prepare('SELECT 1 AS ok FROM post_reactions WHERE post_id = ? AND user_id = ? AND emoji = ?')
    .bind(postId, user.id, emoji)
    .first<{ ok: number }>()

  let active: boolean
  if (existing) {
    await c.env.DB
      .prepare('DELETE FROM post_reactions WHERE post_id = ? AND user_id = ? AND emoji = ?')
      .bind(postId, user.id, emoji)
      .run()
    active = false
  } else {
    await c.env.DB
      .prepare(
        `INSERT INTO post_reactions (post_id, user_id, emoji, created_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT (post_id, user_id, emoji) DO NOTHING`,
      )
      .bind(postId, user.id, emoji, Date.now())
      .run()
    active = true
  }

  const countRows = await c.env.DB
    .prepare('SELECT emoji, COUNT(*) AS n FROM post_reactions WHERE post_id = ? GROUP BY emoji')
    .bind(postId)
    .all<{ emoji: ReactionEmoji; n: number }>()
  const counts = emptyReactionCounts()
  for (const r of countRows.results ?? []) {
    if (r.emoji in counts) counts[r.emoji] = Number(r.n)
  }

  broadcastRealtime(c.env, c.executionCtx, { scope: 'post', id: postId, reason: 'reaction' })
  return c.json({ emoji, active, counts })
})

// ---------- Group Chatroom (participants-only, synced with Tokenbar & MCP) ----------

posts.get('/:id/group-messages', async (c) => {
  const user = c.get('user')
  const postId = c.req.param('id')
  const access = await checkGroupChatAccess(c.env.DB, postId, user.id)
  if (!access.ok) return c.json({ error: access.error }, access.status)

  const sinceMs = parseSinceMs(c.req.query('since'))
  const limit = Number(c.req.query('limit') ?? 50)
  const messages = await listGroupMessages(c.env.DB, postId, { sinceMs, limit })
  return c.json({
    postId,
    isHost: access.isHost,
    readOnly: access.readOnly,
    messages,
  })
})

posts.post('/:id/group-messages', async (c) => {
  const user = c.get('user')
  const postId = c.req.param('id')
  const payload = (await c.req.json().catch(() => null)) as { body?: unknown } | null
  const body = typeof payload?.body === 'string' ? payload.body : ''
  const origin = new URL(c.req.url).origin

  const result = await createGroupMessage(c.env, c.executionCtx, {
    postId,
    userId: user.id,
    userName: user.name,
    body,
    source: 'web',
    origin,
  })
  if (!result.ok) {
    return c.json(
      {
        error: result.error,
        ...(result.max ? { max: result.max } : {}),
        ...(result.limit_per_minute ? { limit_per_minute: result.limit_per_minute } : {}),
      },
      result.status,
    )
  }
  return c.json({ ok: true, message: result.message }, 201)
})

posts.delete('/:id/group-messages/:msgId', async (c) => {
  const user = c.get('user')
  const postId = c.req.param('id')
  const msgId = c.req.param('msgId')
  const res = await deleteGroupMessage(c.env, c.executionCtx, postId, msgId, user.id)
  if (!res.ok) return c.json({ error: res.error }, res.status)
  return c.json({ ok: true })
})

/**
 * Best-effort immediate enqueue for low latency; failures are observable
 * (attempts + last_error on the outbox row) and recoverable (bounded,
 * backed-off drain retries from the channel alarm). Any FeedChannel
 * instance drains the table-wide outbox, so the shared open-marketplace
 * channel is always a valid wake target.
 */
function fireOutbox(
  c: { env: Env; executionCtx: { waitUntil(promise: Promise<unknown>): void } },
  jobs: NotificationJob[],
) {
  c.executionCtx.waitUntil(
    (async () => {
      for (const job of jobs) {
        const outcome = await sendOutboxJob(c.env.DB, c.env.NOTIFY_QUEUE, job)
        if (outcome === 'retry') {
          console.error('[posts] queue send failed; outbox drain will retry', job.outboxId)
          const stub = c.env.FEED_CHANNELS.get(
            c.env.FEED_CHANNELS.idFromName(OPEN_MARKETPLACE_CHANNEL),
          )
          await stub.wakeSoon().catch((err: unknown) =>
            console.error('[posts] wakeSoon failed', String(err)),
          )
        } else if (outcome === 'dead') {
          console.error('[posts] outbox job is dead (in-app notification still exists)', job.outboxId)
        }
      }
    })(),
  )
}

async function loadPost(c: { env: Env }, id: string | undefined) {
  return c.env.DB.prepare('SELECT * FROM posts WHERE id = ?')
    .bind(id ?? '')
    .first<{
      id: string
      kind: 'request' | 'offer'
      lab_id: string | null
      author_id: string
      status: string
      cutoff_at: number | null
      hidden_at: number | null
    }>()
}
