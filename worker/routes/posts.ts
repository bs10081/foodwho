import { Hono } from 'hono'
import type { Context } from 'hono'
import { z } from 'zod'
import type { AppEnv } from '../app.ts'
import { getSessionUser, requireUser, type AppUser } from '../auth/session.ts'
import { translatePost } from '../ai/translate.ts'
import { mapsUrlForPlace } from '../ai/mapslink.ts'
import {
  buildOutboxInsert,
  outboxIdFor,
  sendOutboxJob,
  type NotificationJob,
} from '../notify/outbox.ts'

const POST_RATE_LIMIT_MS = 120_000 // 1 post / 2 min per user
const FEED_WINDOW_MS = 2 * 24 * 3600_000 // feed shows the last 2 days

/** Durable-object channel id used to schedule posts without a community
 *  (R1). The DO scans all due posts from D1 regardless of channel, so
 *  this is scheduling-only and keeps the expired/closed terminal states
 *  for community-less posts too. */
const OPEN_MARKETPLACE_CHANNEL = 'open-marketplace'

const createSchema = z.object({
  kind: z.enum(['request', 'offer']),
  body: z.string().trim().min(5).max(500),
  lang: z.enum(['zh-TW', 'en']).default('zh-TW'),
  labId: z.string().regex(/^lab-[a-z0-9-]+$/).nullable().optional(),
  meetAt: z.number().int().positive().nullable().optional(),
  cutoffAt: z.number().int().positive().nullable().optional(),
  storeId: z.string().nullable().optional(),
  area: z.string().trim().min(1).max(40).nullable().optional(),
  pickupPointId: z.string().max(64).nullable().optional(),
  feeOffered: z.number().int().min(0).max(100000).nullable().optional(),
  items: z
    .array(
      z.object({
        name: z.string().trim().min(1).max(200),
        qty: z.number().int().min(1).max(20).default(1),
        note: z.string().trim().max(200).nullable().optional(),
      }),
    )
    .max(30)
    .optional(),
})

const joinSchema = z.object({
  itemText: z.string().trim().max(200).nullable().optional(),
  qty: z.number().int().min(1).max(10).default(1),
  note: z.string().trim().max(200).nullable().optional(),
  priceEst: z.number().int().min(0).max(100000).nullable().optional(),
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

export const posts = new Hono<AppEnv>()

/** Feed/order-sheet helper: Google Maps link derived from the place ID we
 *  are allowed to keep (plus our own store name). Stores without a place
 *  ID (the manual path) simply have no link. */
function mapsUrlForStore(p: Record<string, unknown>): string | null {
  const pid = p.store_place_id
  if (typeof pid !== 'string' || pid.length === 0) return null
  return mapsUrlForPlace(pid, typeof p.store_name === 'string' ? p.store_name : '')
}

// R1: browsing is anonymous-capable ONLY on the read endpoints the open
// marketplace needs (GET /feed, GET /:id, GET /:id/order-sheet). Everything
// that acts on behalf of a user still requires a session.
posts.use('*', async (c, next) => {
  const p = new URL(c.req.url).pathname
  const isPublicRead =
    (c.req.method === 'GET' || c.req.method === 'HEAD') &&
    (p.endsWith('/feed') || /\/[^/]+$/.test(p) || p.includes('/order-sheet'))
  if (isPublicRead) {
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
  if (labParam != null && !(await labExists(c.env, labParam))) {
    return c.json({ error: 'invalid_lab' }, 400)
  }
  const uiLang = ['zh-TW', 'en'].includes(c.req.query('lang') ?? '')
    ? (c.req.query('lang') as string)
    : (user?.lang ?? 'zh-TW')
  const since = Date.now() - FEED_WINDOW_MS

  // Scope filter: ?lab= (optional community tag) and/or ?area= (coarse
  // region). No parameters = the open marketplace feed (all recent posts,
  // community-less posts visible). The old lab-scoped call keeps working.
  const where = ['p.created_at > ?1']
  const binds: (string | number)[] = [since]
  if (labParam != null) {
    binds.push(labParam)
    where.push(`p.lab_id = ?${binds.length}`)
  }
  if (areaParam != null && areaParam !== 'all') {
    binds.push(areaParam)
    where.push(`p.area = ?${binds.length}`)
  }
  binds.push(user?.id ?? '')
  const userIdIdx = binds.length
  binds.push(uiLang)
  const langIdx = binds.length
  const res = await c.env.DB.prepare(
    `SELECT p.*, u.name AS author_name,
       s.canonical_name AS store_name,
       s.place_id AS store_place_id,
       pp.name AS pickup_point_name,
       tr.body_translated AS body_translated,
       (SELECT COUNT(*) FROM responses r WHERE r.post_id = p.id AND r.kind = 'join') AS join_count,
       (SELECT COUNT(*) FROM responses r WHERE r.post_id = p.id AND r.kind = 'help') AS help_count,
       (SELECT COUNT(*) FROM responses r WHERE r.post_id = p.id AND r.user_id = ?${userIdIdx}) AS mine,
       (SELECT c.responder_id FROM claims c WHERE c.post_id = p.id) AS claim_responder_id,
       (SELECT u2.name FROM claims c JOIN user u2 ON u2.id = c.responder_id WHERE c.post_id = p.id) AS claim_name
     FROM posts p JOIN user u ON u.id = p.author_id
     LEFT JOIN stores s ON s.id = p.store_id
     LEFT JOIN pickup_points pp ON pp.id = p.pickup_point_id
     LEFT JOIN post_translations tr ON tr.post_id = p.id AND tr.lang = ?${langIdx}
     WHERE ${where.join(' AND ')}
     ORDER BY p.created_at DESC LIMIT 50`,
  )
    .bind(...binds)
    .all<Record<string, unknown>>()

  const now = Date.now()
  const items = (res.results ?? []).map((p) => ({
    ...p,
    // Maps links are derived at display time from the place ID we are
    // allowed to keep plus our own store name; legacy display JSON in
    // map_meta / map_meta_json is no longer rendered (B4) and its stored
    // values remain untouched pending an approved cleanup.
    store_maps_uri: mapsUrlForStore(p),
    status: effectiveStatus(p as never, now),
  }))
  return c.json({ posts: items })
})

posts.post('/', async (c) => {
  const user = c.get('user')
  const parsed = createSchema.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return c.json({ error: 'invalid_body', issues: parsed.error.issues }, 400)

  // R1: the community tag is OPTIONAL. Explicit null = no community (open
  // marketplace). Omitted = fall back to the account's tag when present.
  const labId =
    parsed.data.labId === null ? null : (parsed.data.labId ?? user.labId ?? null)
  if (labId && !(await labExists(c.env, labId))) {
    return c.json({ error: 'invalid_lab' }, 400)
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

  const rl = await assertRateLimit(c.env, user)
  if (rl.limited) {
    return c.json({ error: 'rate_limited', retry_after_ms: rl.retryAfterMs }, 429)
  }

  const now = Date.now()
  if (parsed.data.kind === 'offer') {
    if (!parsed.data.cutoffAt || parsed.data.cutoffAt <= now) {
      return c.json({ error: 'offer_requires_future_cutoff' }, 400)
    }
  }

  const id = crypto.randomUUID()
  const stmts: D1PreparedStatement[] = [
    c.env.DB.prepare(
      `INSERT INTO posts (id, kind, lab_id, author_id, body, lang, store_id, meet_at, cutoff_at, status, created_at, area, pickup_point_id, fee_offered)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?, ?, ?, ?)`,
    ).bind(
      id,
      parsed.data.kind,
      labId,
      user.id,
      parsed.data.body,
      parsed.data.lang,
      parsed.data.storeId ?? null,
      parsed.data.meetAt ?? null,
      parsed.data.cutoffAt ?? null,
      now,
      area,
      pickupId,
      parsed.data.feeOffered ?? null,
    ),
  ]
  if (parsed.data.items?.length) {
    stmts.push(
      c.env.DB.prepare(
        'INSERT INTO structured (post_id, items, updated_at) VALUES (?, ?, ?)',
      ).bind(id, JSON.stringify(parsed.data.items), now),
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

  return c.json({ id }, 201)
})

// Area selector for the explore UI (D1 manual area filter): distinct
// coarse areas that currently appear on recent posts or public pickup
// points. Anonymous-capable (it is a GET under the shared middleware).
posts.get('/areas', async (c) => {
  const since = Date.now() - FEED_WINDOW_MS
  const res = await c.env.DB
    .prepare(
      `SELECT area, COUNT(*) AS n FROM posts
        WHERE area IS NOT NULL AND created_at > ?1
        GROUP BY area
        UNION ALL
        SELECT area, 0 AS n FROM pickup_points
         WHERE visibility = 'public' AND archived_at IS NULL AND area IS NOT NULL
        ORDER BY 1`,
    )
    .bind(since)
    .all<{ area: string; n: number }>()
  const seen = new Set<string>()
  const areas: { area: string; posts: number }[] = []
  for (const r of res.results ?? []) {
    if (!r.area || seen.has(r.area)) continue
    seen.add(r.area)
    areas.push({ area: r.area, posts: r.n })
  }
  return c.json({ areas })
})

posts.get('/:id', async (c) => {
  const post = await c.env.DB.prepare(
    `SELECT p.*, u.name AS author_name FROM posts p JOIN user u ON u.id = p.author_id WHERE p.id = ?1`,
  )
    .bind(c.req.param('id'))
    .first<Record<string, unknown>>()
  if (!post) return c.json({ error: 'not_found' }, 404)

  const responses = await c.env.DB.prepare(
    `SELECT r.id, r.user_id, r.kind, r.item_text, r.qty, r.note, r.price_est, r.created_at, u.name AS user_name
     FROM responses r JOIN user u ON u.id = r.user_id WHERE r.post_id = ?1 ORDER BY r.created_at`,
  )
    .bind(c.req.param('id'))
    .all()

  const structured = await c.env.DB.prepare(
    'SELECT items FROM structured WHERE post_id = ?',
  )
    .bind(c.req.param('id'))
    .first<{ items: string }>()

  // Claim (assigned buyer) for the detail view. Feed list stays lean on purpose.
  const claim = await c.env.DB.prepare(
    `SELECT c.responder_id, c.created_at, u.name AS responder_name
     FROM claims c JOIN user u ON u.id = c.responder_id WHERE c.post_id = ?`,
  )
    .bind(c.req.param('id'))
    .first<{ responder_id: string; created_at: number; responder_name: string }>()

  return c.json({
    post: { ...post, status: effectiveStatus(post as never, Date.now()) },
    responses: responses.results ?? [],
    structured: structured ? JSON.parse(structured.items) : null,
    claim: claim ?? null,
  })
})

// Lazy on-read translation (cached per post+lang forever).
posts.post('/:id/translate', async (c) => {
  const req = (await c.req.json().catch(() => ({}))) as { lang?: string }
  const lang = req.lang === 'en' || req.lang === 'zh-TW' ? req.lang : null
  if (!lang) return c.json({ error: 'invalid_lang' }, 400)
  const translated = await translatePost(c.env, c.req.param('id') ?? '', lang)
  if (translated == null) return c.json({ error: 'not_found' }, 404)
  return c.json({ translated })
})

// OFFER: aggregated shopping list (order sheet) for whoever is going to buy.
// Groups join responses by item text; the author's own structured items are
// included under their name. Totals are best-effort from price_est hints.
posts.get('/:id/order-sheet', async (c) => {
  const post = await c.env.DB.prepare(
    `SELECT p.*, u.name AS author_name,
       s.canonical_name AS store_name,
       s.place_id AS store_place_id
     FROM posts p JOIN user u ON u.id = p.author_id
     LEFT JOIN stores s ON s.id = p.store_id
     WHERE p.id = ?1`,
  )
    .bind(c.req.param('id'))
    .first<{
      id: string
      kind: 'request' | 'offer'
      status: string
      cutoff_at: number | null
      author_name: string
      store_name: string | null
      store_place_id: string | null
    }>()
  if (!post) return c.json({ error: 'not_found' }, 404)
  if (post.kind !== 'offer') return c.json({ error: 'not_an_offer' }, 409)

  type Buyer = { user_name: string; qty: number; note: string | null; price_est: number | null }
  const lines = new Map<string, { qty: number; subtotal: number | null; buyers: Buyer[] }>()
  const addLine = (item: string | null, buyer: Buyer) => {
    const key = (item ?? '').trim()
    const line = lines.get(key) ?? { qty: 0, subtotal: 0, buyers: [] }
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
    lines.set(key, line)
  }

  // The author's own confirmed item list (from compose / AI extraction).
  const structured = await c.env.DB.prepare('SELECT items FROM structured WHERE post_id = ?')
    .bind(post.id)
    .first<{ items: string }>()
  if (structured) {
    const items = JSON.parse(structured.items) as { name: string; qty?: number; note?: string }[]
    for (const it of items) {
      addLine(it.name ?? '', {
        user_name: post.author_name,
        qty: it.qty ?? 1,
        note: it.note ?? null,
        price_est: null,
      })
    }
  }

  const joins = await c.env.DB.prepare(
    `SELECT r.item_text, r.qty, r.note, r.price_est, u.name AS user_name
     FROM responses r JOIN user u ON u.id = r.user_id
     WHERE r.post_id = ?1 AND r.kind = 'join' ORDER BY r.created_at`,
  )
    .bind(post.id)
    .all<{
      item_text: string | null
      qty: number
      note: string | null
      price_est: number | null
      user_name: string
    }>()
  for (const r of joins.results ?? []) {
    addLine(r.item_text, {
      user_name: r.user_name,
      qty: r.qty,
      note: r.note,
      price_est: r.price_est,
    })
  }

  const ordered = [...lines.entries()].map(([item, l]) => ({
    item: item === '' ? null : item,
    qty: l.qty,
    subtotal: l.subtotal,
    buyers: l.buyers,
  }))

  let total: number | null = null
  let partial = false
  for (const l of ordered) {
    if (l.subtotal == null) partial = true
    else total = (total ?? 0) + l.subtotal
  }

  return c.json({
    post_id: post.id,
    store_name: post.store_name ?? null,
    store_maps_uri: mapsUrlForStore({ store_place_id: post.store_place_id, store_name: post.store_name }),
    status: effectiveStatus(post, Date.now()),
    generated_at: Date.now(),
    lines: ordered,
    total,
    partial,
  })
})

// OFFER: other users +1 (join). Author of an offer cannot join their own.
posts.post('/:id/join', async (c) => {
  const user = c.get('user')
  const post = await loadPost(c, c.req.param('id'))
  if (!post) return c.json({ error: 'not_found' }, 404)
  if (post.kind !== 'offer') return c.json({ error: 'not_an_offer' }, 409)
  if (post.author_id === user.id) return c.json({ error: 'cannot_join_own' }, 409)
  if (effectiveStatus(post, Date.now()) !== 'open') return c.json({ error: 'closed' }, 410)

  const parsed = joinSchema.safeParse(await c.req.json().catch(() => ({})))
  if (!parsed.success) return c.json({ error: 'invalid_body' }, 400)

  // The join row and its notification outbox row are written in ONE batch:
  // if the queue send later fails, the job is still durable and the
  // FeedChannel drain (or the next join's wakeSoon) retries it. The
  // deterministic outbox id equals the notification dedupe shape, so a
  // retried send never double-notifies.
  const outboxId = outboxIdFor('join_notify', post.id, user.id)
  const job: NotificationJob = {
    type: 'notification',
    kind: 'join_notify',
    postId: post.id,
    actorName: user.name,
    itemText: parsed.data.itemText ?? undefined,
    dedupeSuffix: user.id,
    outboxId,
  }
  await c.env.DB.batch([
    c.env.DB.prepare(
      `INSERT INTO responses (id, post_id, user_id, kind, item_text, qty, note, price_est, created_at)
       VALUES (?, ?, ?, 'join', ?, ?, ?, ?, ?)
       ON CONFLICT (post_id, user_id, kind) DO UPDATE SET item_text = excluded.item_text, qty = excluded.qty, note = excluded.note, price_est = excluded.price_est`,
    ).bind(
      crypto.randomUUID(),
      post.id,
      user.id,
      parsed.data.itemText ?? null,
      parsed.data.qty,
      parsed.data.note ?? null,
      parsed.data.priceEst ?? null,
      Date.now(),
    ),
    buildOutboxInsert(c.env.DB, job),
  ])
  // Best-effort immediate enqueue for low latency; failures are observable
  // (count + last_error on the outbox row) and recoverable (bounded,
  // backed-off drain retries), which the old silent waitUntil(send) was not.
  c.executionCtx.waitUntil(
    (async () => {
      const outcome = await sendOutboxJob(c.env.DB, c.env.NOTIFY_QUEUE, job)
      if (outcome === 'retry') {
        console.error('[join] queue send failed; outbox drain will retry', job.outboxId)
        const stub = c.env.FEED_CHANNELS.get(
          c.env.FEED_CHANNELS.idFromName(post.lab_id ?? OPEN_MARKETPLACE_CHANNEL),
        )
        await stub.wakeSoon().catch((err: unknown) =>
          console.error('[join] wakeSoon failed', String(err)),
        )
      } else if (outcome === 'dead') {
        console.error('[join] outbox job is dead (in-app notification still exists)', job.outboxId)
      }
    })(),
  )
  return c.json({ ok: true })
})

posts.post('/:id/leave', async (c) => {
  const user = c.get('user')
  const post = await loadPost(c, c.req.param('id'))
  if (!post) return c.json({ error: 'not_found' }, 404)
  // Buyer list is frozen after close/cancel/cutoff (same 410 semantics as join).
  if (effectiveStatus(post, Date.now()) !== 'open') return c.json({ error: 'closed' }, 410)
  await c.env.DB.prepare(
    "DELETE FROM responses WHERE post_id = ? AND user_id = ? AND kind = 'join'",
  )
    .bind(post.id, user.id)
    .run()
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

  await c.env.DB.prepare(
    `INSERT INTO responses (id, post_id, user_id, kind, created_at)
     VALUES (?, ?, ?, 'help', ?)
     ON CONFLICT (post_id, user_id, kind) DO NOTHING`,
  )
    .bind(crypto.randomUUID(), post.id, user.id, Date.now())
    .run()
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

  // Atomic claim guard: the conditional UPDATE is the single authority for
  // "one buyer per post". SQLite serialises writes, so exactly one concurrent
  // request sees changes=1; everyone else sees changes=0 and cannot touch
  // claims. (batch() is not used as the mutex — its transaction semantics are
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
  await c.env.DB.prepare(
    'INSERT INTO claims (post_id, responder_id, created_at) VALUES (?, ?, ?) ON CONFLICT(post_id) DO NOTHING',
  )
    .bind(post.id, responderId, Date.now())
    .run()
  return c.json({ ok: true })
})

// Author closes/cancels. Offers normally close via cutoff (M5 alarm); early close allowed.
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
  await c.env.DB.prepare('UPDATE posts SET status = ?, closed_at = ? WHERE id = ?')
    .bind(status, Date.now(), post.id)
    .run()
  return c.json({ ok: true })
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
    }>()
}
