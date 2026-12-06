import { Hono } from 'hono'
import { z } from 'zod'
import type { AppEnv } from '../app.ts'
import { requireAdmin, requireUser } from '../auth/session.ts'

const createSchema = z.object({
  name: z.string().trim().min(2).max(40),
})

/** Case/whitespace-insensitive key used to dedupe lab names. */
function normalizeName(name: string): string {
  return name.trim().replace(/\s+/g, ' ').toLowerCase()
}

export const labs = new Hono<AppEnv>()

// Public: the community (college) list is a browse filter for the public
// feed, same visibility as /api/posts/feed. Creation stays admin-only below.
labs.get('/', async (c) => {
  const res = await c.env.DB.prepare(
    'SELECT id, name FROM labs ORDER BY id',
  ).all<{ id: string; name: string }>()
  return c.json({ labs: res.results ?? [] })
})

/**
 * Lab creation is admin-only (君 2026-10-26 決議：選項 b)。
 * Combined with the fail-closed requireAdmin gate, an empty ADMIN_EMAILS
 * means nobody can create labs — that is the intended pilot state.
 * Reading the list stays open to any signed-in user. Same name
 * (case/whitespace-insensitive) returns the existing lab instead of
 * creating a near-duplicate.
 */
labs.post('/', requireUser, requireAdmin, async (c) => {
  const parsed = createSchema.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return c.json({ error: 'invalid_body' }, 400)
  const name = parsed.data.name

  const all = await c.env.DB.prepare('SELECT id, name FROM labs').all<{
    id: string
    name: string
  }>()
  const want = normalizeName(name)
  const existing = (all.results ?? []).find((l) => normalizeName(l.name) === want)
  if (existing) return c.json({ id: existing.id, name: existing.name, existed: true })

  // must satisfy the /^lab-[a-z0-9-]+$/ gate used by posts/me routes
  const id = `lab-${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`
  await c.env.DB.prepare('INSERT INTO labs (id, name, created_at) VALUES (?, ?, ?)')
    .bind(id, name, Date.now())
    .run()
  return c.json({ id, name, existed: false }, 201)
})
