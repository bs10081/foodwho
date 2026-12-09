import { Hono } from 'hono'
import { z } from 'zod'
import type { AppEnv } from '../app.ts'
import { getSessionUser, requireAdmin, requireUser } from '../auth/session.ts'
import { sendTelegramSimpleNotice } from '../telegram/sync.ts'

const createFeedbackSchema = z.object({
  category: z.enum(['bug', 'feature', 'ux', 'other']).default('feature'),
  visibility: z.enum(['private', 'public']).default('private'),
  title: z.string().trim().max(80).nullable().optional(),
  body: z.string().trim().min(2).max(1500),
  rating: z.enum(['great', 'ok', 'rough']).nullable().optional(),
  pagePath: z.string().trim().max(120).nullable().optional(),
  appVersion: z.string().trim().max(40).nullable().optional(),
})

const adminPatchSchema = z.object({
  status: z.enum(['open', 'reviewing', 'planned', 'done', 'dismissed']).optional(),
  visibility: z.enum(['private', 'public']).optional(),
  adminReply: z.string().trim().max(600).nullable().optional(),
})

const FEEDBACK_DAILY_LIMIT = 10

function todayBucket(): string {
  return new Date().toISOString().slice(0, 10)
}

async function checkFeedbackRateLimit(env: Env, actorKey: string): Promise<boolean> {
  const id = `feedback:${actorKey}:${todayBucket()}`
  const now = Date.now()
  const row = await env.DB.prepare('SELECT count FROM rate_limit_bucket WHERE id = ?')
    .bind(id)
    .first<{ count: number }>()
    .catch(() => null)
  if (row && Number(row.count) >= FEEDBACK_DAILY_LIMIT) return false
  await env.DB.prepare(
    `INSERT INTO rate_limit_bucket (id, count, reset_at)
     VALUES (?, 1, ?)
     ON CONFLICT (id) DO UPDATE SET count = count + 1`,
  )
    .bind(id, now + 24 * 3600_000)
    .run()
    .catch(() => {})
  return true
}

async function notifyAdminsTelegram(
  env: Env,
  authorName: string,
  category: string,
  visibility: string,
  title: string | null,
  body: string,
  pagePath: string | null,
): Promise<void> {
  const rawAdmins = (env.ADMIN_EMAILS ?? '')
    .split(',')
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean)
  if (rawAdmins.length === 0) return

  const placeholders = rawAdmins.map((_, i) => `?${i + 1}`).join(', ')
  const res = await env.DB.prepare(
    `SELECT id FROM user WHERE LOWER(email) IN (${placeholders})`,
  )
    .bind(...rawAdmins)
    .all<{ id: string }>()
    .catch(() => ({ results: [] as { id: string }[] }))

  const catLabels: Record<string, string> = {
    bug: '🐛 問題回報',
    feature: '✨ 功能許願',
    ux: '🎨 介面建議',
    other: '💬 其他意見',
  }
  const heading = `${catLabels[category] ?? '💬 意見回饋'}${visibility === 'public' ? '（公開許願）' : '（私密）'}`
  const detailLines = [
    `提報者：${authorName}`,
    ...(pagePath ? [`頁面：${pagePath}`] : []),
    ...(title ? [`標題：${title}`] : []),
    `內容：${body.slice(0, 300)}`,
  ]
  const text = detailLines.join('\n')

  for (const admin of res.results ?? []) {
    await sendTelegramSimpleNotice(env, admin.id, {
      title: heading,
      body: text,
      path: '/admin',
    }).catch(() => {})
  }
}

export const feedback = new Hono<AppEnv>()

/** Submit feedback, bug report, contextual micro-rating, or public feature wish. */
feedback.post('/', async (c) => {
  const session = await getSessionUser(c.env, c.req.raw.headers)
  const user = session?.user ?? null
  const parsed = createFeedbackSchema.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return c.json({ error: 'invalid_body', issues: parsed.error.issues }, 400)

  const ip = c.req.header('cf-connecting-ip') ?? 'anon'
  const actorKey = user?.id ?? `ip:${ip.slice(0, 48)}`
  const allowed = await checkFeedbackRateLimit(c.env, actorKey)
  if (!allowed) return c.json({ error: 'rate_limited' }, 429)

  // Only signed-in users can post to the public wishlist; anonymous stays private.
  const visibility = user && parsed.data.visibility === 'public' ? 'public' : 'private'
  const id = `fb-${crypto.randomUUID()}`
  const now = Date.now()
  const title = parsed.data.title?.trim() || null

  await c.env.DB.prepare(
    `INSERT INTO feedback
       (id, user_id, category, visibility, title, body, rating, page_path, app_version, status, created_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, 'open', ?10)`,
  )
    .bind(
      id,
      user?.id ?? null,
      parsed.data.category,
      visibility,
      title,
      parsed.data.body,
      parsed.data.rating ?? null,
      parsed.data.pagePath ?? null,
      parsed.data.appVersion ?? null,
      now,
    )
    .run()

  // Auto-upvote own public wish
  if (user && visibility === 'public') {
    await c.env.DB.prepare(
      'INSERT OR IGNORE INTO feedback_votes (feedback_id, user_id, created_at) VALUES (?, ?, ?)',
    )
      .bind(id, user.id, now)
      .run()
      .catch(() => {})
  }

  c.executionCtx.waitUntil(
    notifyAdminsTelegram(
      c.env,
      user?.name ?? '訪客',
      parsed.data.category,
      visibility,
      title,
      parsed.data.body,
      parsed.data.pagePath ?? null,
    ),
  )

  return c.json({ id, ok: true }, 201)
})

/** Public Campus Feature Wishlist (anonymous-readable, with vote counts & user's vote flag). */
feedback.get('/wishlist', async (c) => {
  const session = await getSessionUser(c.env, c.req.raw.headers)
  const uid = session?.user?.id ?? ''

  const rows = await c.env.DB.prepare(
    `SELECT f.id, f.category, f.title, f.body, f.status, f.admin_reply, f.replied_at, f.created_at,
            u.name AS author_name,
            (SELECT COUNT(*) FROM feedback_votes v WHERE v.feedback_id = f.id) AS votes,
            (SELECT COUNT(*) FROM feedback_votes v WHERE v.feedback_id = f.id AND v.user_id = ?1) AS voted_by_me
       FROM feedback f
       LEFT JOIN user u ON u.id = f.user_id
      WHERE f.visibility = 'public' AND f.status != 'dismissed'
      ORDER BY
        CASE WHEN f.status = 'done' THEN 1 ELSE 0 END,
        votes DESC,
        f.created_at DESC
      LIMIT 60`,
  )
    .bind(uid)
    .all<{
      id: string
      category: string
      title: string | null
      body: string
      status: string
      admin_reply: string | null
      replied_at: number | null
      created_at: number
      author_name: string | null
      votes: number
      voted_by_me: number
    }>()

  return c.json({
    items: (rows.results ?? []).map((r) => ({
      id: r.id,
      category: r.category,
      title: r.title,
      body: r.body,
      status: r.status,
      admin_reply: r.admin_reply,
      replied_at: r.replied_at,
      created_at: r.created_at,
      author_name: r.author_name ?? '同學',
      votes: Number(r.votes ?? 0),
      voted_by_me: Number(r.voted_by_me ?? 0) > 0,
    })),
  })
})

/** Toggle upvote (+1) on a public wishlist item. */
feedback.post('/:id/vote', requireUser, async (c) => {
  const user = c.get('user')
  const id = c.req.param('id')

  const target = await c.env.DB.prepare(
    `SELECT id FROM feedback WHERE id = ? AND visibility = 'public' AND status != 'dismissed'`,
  )
    .bind(id)
    .first<{ id: string }>()
  if (!target) return c.json({ error: 'not_found' }, 404)

  const existing = await c.env.DB.prepare(
    'SELECT 1 AS ok FROM feedback_votes WHERE feedback_id = ? AND user_id = ?',
  )
    .bind(id, user.id)
    .first<{ ok: number }>()

  let voted: boolean
  if (existing) {
    await c.env.DB.prepare(
      'DELETE FROM feedback_votes WHERE feedback_id = ? AND user_id = ?',
    )
      .bind(id, user.id)
      .run()
    voted = false
  } else {
    await c.env.DB.prepare(
      'INSERT OR IGNORE INTO feedback_votes (feedback_id, user_id, created_at) VALUES (?, ?, ?)',
    )
      .bind(id, user.id, Date.now())
      .run()
    voted = true
  }

  const countRow = await c.env.DB.prepare(
    'SELECT COUNT(*) AS n FROM feedback_votes WHERE feedback_id = ?',
  )
    .bind(id)
    .first<{ n: number }>()

  return c.json({ ok: true, voted, votes: Number(countRow?.n ?? 0) })
})

/** Admin inbox: view all private + public feedback. */
feedback.get('/admin', requireAdmin, async (c) => {
  const statusParam = c.req.query('status') ?? 'all'
  const where: string[] = []
  const binds: string[] = []
  if (statusParam !== 'all') {
    binds.push(statusParam)
    where.push(`f.status = ?${binds.length}`)
  }

  const rows = await c.env.DB.prepare(
    `SELECT f.*, u.name AS author_name, u.email AS author_email,
            (SELECT COUNT(*) FROM feedback_votes v WHERE v.feedback_id = f.id) AS votes
       FROM feedback f
       LEFT JOIN user u ON u.id = f.user_id
       ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
      ORDER BY f.created_at DESC
      LIMIT 100`,
  )
    .bind(...binds)
    .all<Record<string, unknown>>()

  return c.json({ items: rows.results ?? [] })
})

/** Admin update status & reply -> notifies the submitting user via in-app bell + Telegram. */
feedback.patch('/admin/:id', requireAdmin, async (c) => {
  const id = c.req.param('id')
  const parsed = adminPatchSchema.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return c.json({ error: 'invalid_body' }, 400)

  const existing = await c.env.DB.prepare(
    'SELECT id, user_id, title, body, status, admin_reply FROM feedback WHERE id = ?',
  )
    .bind(id)
    .first<{
      id: string
      user_id: string | null
      title: string | null
      body: string
      status: string
      admin_reply: string | null
    }>()
  if (!existing) return c.json({ error: 'not_found' }, 404)

  const sets: string[] = []
  const binds: (string | number | null)[] = []
  const now = Date.now()

  if (parsed.data.status !== undefined) {
    sets.push('status = ?')
    binds.push(parsed.data.status)
  }
  if (parsed.data.visibility !== undefined) {
    sets.push('visibility = ?')
    binds.push(parsed.data.visibility)
  }
  if (parsed.data.adminReply !== undefined) {
    sets.push('admin_reply = ?', 'replied_at = ?')
    binds.push(parsed.data.adminReply || null, parsed.data.adminReply ? now : null)
  }
  if (sets.length === 0) return c.json({ ok: true })

  binds.push(id)
  await c.env.DB.prepare(`UPDATE feedback SET ${sets.join(', ')} WHERE id = ?`)
    .bind(...binds)
    .run()

  // Notify reporter if admin replied or marked planned/done
  const replyChanged =
    parsed.data.adminReply != null &&
    parsed.data.adminReply.trim().length > 0 &&
    parsed.data.adminReply !== existing.admin_reply
  const statusPromoted =
    parsed.data.status != null &&
    parsed.data.status !== existing.status &&
    (parsed.data.status === 'planned' || parsed.data.status === 'done')

  if (existing.user_id && (replyChanged || statusPromoted)) {
    const statusLabel =
      parsed.data.status === 'done'
        ? '已上線／已處理'
        : parsed.data.status === 'planned'
          ? '已排入開發'
          : '開發者回覆了你的意見'
    const reason = parsed.data.adminReply?.trim()
      ? `${statusLabel}：${parsed.data.adminReply.trim()}`
      : `你的意見「${(existing.title || existing.body).slice(0, 36)}」${statusLabel}！`

    await c.env.DB.prepare(
      `INSERT OR IGNORE INTO notifications (id, user_id, kind, post_id, payload, dedupe_key, created_at)
       VALUES (?, ?, 'mod_notice', NULL, ?, ?, ?)`,
    )
      .bind(
        `n-fb-${crypto.randomUUID()}`,
        existing.user_id,
        JSON.stringify({ reason }),
        `fb-reply:${id}:${now}`,
        now,
      )
      .run()
      .catch(() => {})

    c.executionCtx.waitUntil(
      sendTelegramSimpleNotice(c.env, existing.user_id, {
        title: '💡 Foodwho 意見回饋更新',
        body: reason,
        path: '/changelog?tab=wishlist',
      }).catch(() => {}),
    )
  }

  return c.json({ ok: true })
})
