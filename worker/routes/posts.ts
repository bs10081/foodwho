import { Hono } from 'hono'
import type { Context } from 'hono'
import { z } from 'zod'
import type { AppEnv } from '../app.ts'
import { requireUser, type AppUser } from '../auth/session.ts'
import { processNotification } from '../notify/service.ts'
import { translatePost } from '../ai/translate.ts'

const POST_RATE_LIMIT_MS = 120_000 // 1 post / 2 min per user
const FEED_WINDOW_MS = 2 * 24 * 3600_000 // feed shows the last 2 days

const createSchema = z.object({
  kind: z.enum(['request', 'offer']),
  body: z.string().trim().min(5).max(500),
  lang: z.enum(['zh-TW', 'en']).default('zh-TW'),
  labId: z.string().regex(/^lab-[a-z0-9-]+$/).optional(),
  meetAt: z.number().int().positive().nullable().optional(),
  cutoffAt: z.number().int().positive().nullable().optional(),
  storeId: z.string().nullable().optional(),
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
})

function effectiveStatus(row: { status: string; cutoff_at: number | null }, now: number) {
  if (row.status === 'open' && row.cutoff_at != null && row.cutoff_at < now) {
    return 'expired'
  }
  return row.status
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

posts.use('*', requireUser)

posts.get('/feed', async (c) => {
  const user = c.get('user')
  const labId = c.req.query('lab') ?? user.labId
  if (!labId) return c.json({ error: 'lab_required' }, 400)
  const uiLang = ['zh-TW', 'en'].includes(c.req.query('lang') ?? '')
    ? (c.req.query('lang') as string)
    : (user.lang ?? 'zh-TW')
  const since = Date.now() - FEED_WINDOW_MS

  const res = await c.env.DB.prepare(
    `SELECT p.*, u.name AS author_name,
       s.canonical_name AS store_name,
       json_extract(s.map_meta, '$.googleMapsUri') AS store_maps_uri,
       json_extract(s.map_meta, '$.businessStatus') AS store_business_status,
       tr.body_translated AS body_translated,
       (SELECT COUNT(*) FROM responses r WHERE r.post_id = p.id AND r.kind = 'join') AS join_count,
       (SELECT COUNT(*) FROM responses r WHERE r.post_id = p.id AND r.kind = 'help') AS help_count,
       (SELECT COUNT(*) FROM responses r WHERE r.post_id = p.id AND r.user_id = ?2) AS mine
     FROM posts p JOIN user u ON u.id = p.author_id
     LEFT JOIN stores s ON s.id = p.store_id
     LEFT JOIN post_translations tr ON tr.post_id = p.id AND tr.lang = ?4
     WHERE p.lab_id = ?1 AND p.created_at > ?3
     ORDER BY p.created_at DESC LIMIT 50`,
  )
    .bind(labId, user.id, since, uiLang)
    .all<Record<string, unknown>>()

  const now = Date.now()
  const items = (res.results ?? []).map((p) => ({
    ...p,
    status: effectiveStatus(p as never, now),
  }))
  return c.json({ posts: items })
})

posts.post('/', async (c) => {
  const user = c.get('user')
  const parsed = createSchema.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return c.json({ error: 'invalid_body', issues: parsed.error.issues }, 400)

  const labId = parsed.data.labId ?? user.labId
  if (!labId) return c.json({ error: 'lab_required' }, 400)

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
      `INSERT INTO posts (id, kind, lab_id, author_id, body, lang, store_id, meet_at, cutoff_at, status, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?)`,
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
    // durable wake-up for cutoff/claim reminders (per-lab channel DO)
    const stub = c.env.FEED_CHANNELS.get(
      c.env.FEED_CHANNELS.idFromName(labId),
    )
    c.executionCtx.waitUntil(stub.scheduleWake(parsed.data.cutoffAt))
  }

  return c.json({ id }, 201)
})

posts.get('/:id', async (c) => {
  const post = await c.env.DB.prepare(
    `SELECT p.*, u.name AS author_name FROM posts p JOIN user u ON u.id = p.author_id WHERE p.id = ?1`,
  )
    .bind(c.req.param('id'))
    .first<Record<string, unknown>>()
  if (!post) return c.json({ error: 'not_found' }, 404)

  const responses = await c.env.DB.prepare(
    `SELECT r.id, r.user_id, r.kind, r.item_text, r.qty, r.note, r.created_at, u.name AS user_name
     FROM responses r JOIN user u ON u.id = r.user_id WHERE r.post_id = ?1 ORDER BY r.created_at`,
  )
    .bind(c.req.param('id'))
    .all()

  const structured = await c.env.DB.prepare(
    'SELECT items FROM structured WHERE post_id = ?',
  )
    .bind(c.req.param('id'))
    .first<{ items: string }>()

  return c.json({
    post: { ...post, status: effectiveStatus(post as never, Date.now()) },
    responses: responses.results ?? [],
    structured: structured ? JSON.parse(structured.items) : null,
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

  await c.env.DB.prepare(
    `INSERT INTO responses (id, post_id, user_id, kind, item_text, qty, note, created_at)
     VALUES (?, ?, ?, 'join', ?, ?, ?, ?)
     ON CONFLICT (post_id, user_id, kind) DO UPDATE SET item_text = excluded.item_text, qty = excluded.qty, note = excluded.note`,
  )
    .bind(
      crypto.randomUUID(),
      post.id,
      user.id,
      parsed.data.itemText ?? null,
      parsed.data.qty,
      parsed.data.note ?? null,
      Date.now(),
    )
    .run()
  c.executionCtx.waitUntil(
    processNotification(c.env, {
      kind: 'join_notify',
      postId: post.id,
      actorName: user.name,
      itemText: parsed.data.itemText ?? undefined,
      dedupeSuffix: user.id,
    }),
  )
  return c.json({ ok: true })
})

posts.post('/:id/leave', async (c) => {
  const user = c.get('user')
  await c.env.DB.prepare(
    "DELETE FROM responses WHERE post_id = ? AND user_id = ? AND kind = 'join'",
  )
    .bind(c.req.param('id'), user.id)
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
  if (post.kind !== 'request' || post.status !== 'open') {
    return c.json({ error: 'invalid_state' }, 409)
  }

  const body = (await c.req.json().catch(() => ({}))) as { responderId?: string }
  const responderId = body.responderId
  if (!responderId) return c.json({ error: 'responder_required' }, 400)
  const helper = await c.env.DB.prepare(
    "SELECT id FROM responses WHERE post_id = ? AND user_id = ? AND kind = 'help'",
  )
    .bind(post.id, responderId)
    .first()
  if (!helper) return c.json({ error: 'responder_not_found' }, 404)

  await c.env.DB.batch([
    c.env.DB.prepare(
      'INSERT INTO claims (post_id, responder_id, created_at) VALUES (?, ?, ?) ON CONFLICT(post_id) DO UPDATE SET responder_id = excluded.responder_id, status = \'confirmed\'',
    )
      .bind(post.id, responderId, Date.now()),
    c.env.DB.prepare("UPDATE posts SET status = 'claimed' WHERE id = ?").bind(post.id),
  ])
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
      author_id: string
      status: string
      cutoff_at: number | null
    }>()
}
