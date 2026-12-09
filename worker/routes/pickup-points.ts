import { Hono } from 'hono'
import { z } from 'zod'
import type { AppEnv } from '../app.ts'
import { requireUser } from '../auth/session.ts'

/**
 * R1 pickup points (D4): user-defined meeting places, coarse area only —
 * never an exact home address in public responses. Private points are
 * visible and selectable only by their owner; public points expose just
 * id/name/area to everyone else.
 *
 * id shape mirrors lab ids (^[a-z0-9-]{1,40}$) so bucket-style ids like
 * `pp-<uuid>` also fit.
 */
const idSchema = z.string().regex(/^[a-z0-9-]{1,40}$/)
const areaSchema = z.string().trim().min(1).max(40)

const createSchema = z.object({
  name: z.string().trim().min(1).max(60),
  area: areaSchema.nullable().optional(),
  visibility: z.enum(['private', 'public']).default('private'),
})

const patchSchema = z.object({
  name: z.string().trim().min(1).max(60).optional(),
  area: areaSchema.nullable().optional(),
  visibility: z.enum(['private', 'public']).optional(),
  archived: z.boolean().optional(),
})

export const pickupPoints = new Hono<AppEnv>()

pickupPoints.use('*', requireUser)

function toPublic(row: Record<string, unknown>, isOwner: boolean) {
  return {
    id: row.id,
    name: row.name,
    area: row.area,
    // Other users only ever see public points; owner sees their own fully.
    visibility: row.visibility,
    owner: isOwner ? 'me' : 'other',
    created_at: row.created_at,
    archived_at: row.archived_at,
  }
}

pickupPoints.get('/', async (c) => {
  const user = c.get('user')
  const res = await c.env.DB
    .prepare(
      `SELECT * FROM pickup_points
        WHERE (owner_id = ?1) OR (visibility = 'public' AND archived_at IS NULL)
        ORDER BY archived_at IS NOT NULL, created_at DESC`,
    )
    .bind(user.id)
    .all<Record<string, unknown>>()
  const items = (res.results ?? []).map((r) => toPublic(r, r.owner_id === user.id))
  return c.json({ pickupPoints: items })
})

pickupPoints.post('/', async (c) => {
  const user = c.get('user')
  const parsed = createSchema.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return c.json({ error: 'invalid_body', issues: parsed.error.issues }, 400)

  const id = `pp-${crypto.randomUUID()}`
  await c.env.DB.prepare(
    'INSERT INTO pickup_points (id, name, area, visibility, owner_id, created_at) VALUES (?, ?, ?, ?, ?, ?)',
  )
    .bind(id, parsed.data.name, parsed.data.area ?? null, parsed.data.visibility, user.id, Date.now())
    .run()
  return c.json({ id }, 201)
})

/** Owner-only mutation. Archive (soft delete) keeps referencing posts intact. */
pickupPoints.patch('/:id', async (c) => {
  const user = c.get('user')
  const id = c.req.param('id')
  if (!idSchema.safeParse(id).success) return c.json({ error: 'invalid_id' }, 400)
  const parsed = patchSchema.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return c.json({ error: 'invalid_body', issues: parsed.error.issues }, 400)

  const existing = await c.env.DB
    .prepare('SELECT owner_id, archived_at FROM pickup_points WHERE id = ?')
    .bind(id)
    .first<{ owner_id: string; archived_at: number | null }>()
  if (!existing) return c.json({ error: 'not_found' }, 404)
  if (existing.owner_id !== user.id) return c.json({ error: 'only_owner' }, 403)

  const sets: string[] = []
  const binds: (string | number | null)[] = []
  if (parsed.data.name !== undefined) {
    sets.push('name = ?')
    binds.push(parsed.data.name)
  }
  if (parsed.data.area !== undefined) {
    sets.push('area = ?')
    binds.push(parsed.data.area)
  }
  if (parsed.data.visibility !== undefined) {
    sets.push('visibility = ?')
    binds.push(parsed.data.visibility)
  }
  if (parsed.data.archived === true) {
    sets.push('archived_at = ?')
    binds.push(Date.now())
  } else if (parsed.data.archived === false) {
    sets.push('archived_at = NULL')
  }
  if (!sets.length) return c.json({ ok: true })
  binds.push(id)
  await c.env.DB.prepare(`UPDATE pickup_points SET ${sets.join(', ')} WHERE id = ?`)
    .bind(...binds)
    .run()
  return c.json({ ok: true })
})

/** Owner-only hard delete. Detaches posts.pickup_point_id first so FK stays valid and old posts stay intact. */
pickupPoints.delete('/:id', async (c) => {
  const user = c.get('user')
  const id = c.req.param('id')
  if (!idSchema.safeParse(id).success) return c.json({ error: 'invalid_id' }, 400)

  const existing = await c.env.DB
    .prepare('SELECT owner_id FROM pickup_points WHERE id = ?')
    .bind(id)
    .first<{ owner_id: string }>()
  if (!existing) return c.json({ error: 'not_found' }, 404)
  if (existing.owner_id !== user.id) return c.json({ error: 'only_owner' }, 403)

  await c.env.DB.batch([
    c.env.DB.prepare('UPDATE posts SET pickup_point_id = NULL WHERE pickup_point_id = ?').bind(id),
    c.env.DB.prepare('DELETE FROM pickup_points WHERE id = ? AND owner_id = ?').bind(id, user.id),
  ])
  return c.json({ ok: true })
})
