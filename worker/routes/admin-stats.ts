import { Hono } from 'hono'
import type { AppEnv } from '../app.ts'
import { requireUser, requireAdmin } from '../auth/session.ts'

/**
 * R3 Phase 8 admin dashboard: read-only operational stats. FAIL CLOSED via
 * requireAdmin (ADMIN_EMAILS unset = nobody). All counts are computed on
 * read — campus scale is small, no materialized views needed.
 */

export const adminStats = new Hono<AppEnv>()

adminStats.use('*', requireUser, requireAdmin)

adminStats.get('/stats', async (c) => {
  const db = c.env.DB
  const n = async (sql: string, ...binds: (string | number)[]): Promise<number> => {
    const row = await db.prepare(sql).bind(...binds).first<{ n: number | string | null }>()
    return Number(row?.n ?? 0)
  }

  const weekAgo = Date.now() - 7 * 86_400_000

  const [
    users,
    members,
    newUsersWeek,
    ordersTotal,
    ordersActive,
    ordersSettled,
    ordersPrivate,
    postsOpen,
    outboxPending,
    outboxDead,
    reviewsCount,
  ] = await Promise.all([
    n('SELECT COUNT(*) AS n FROM user'),
    n('SELECT COUNT(*) AS n FROM school_members'),
    n('SELECT COUNT(*) AS n FROM user WHERE createdAt >= ?', weekAgo),
    n('SELECT COUNT(*) AS n FROM orders'),
    n(
      "SELECT COUNT(*) AS n FROM orders WHERE status IN ('accepted','buying','bought','at_pickup','picked_up')",
    ),
    n("SELECT COUNT(*) AS n FROM orders WHERE status = 'settled'"),
    n("SELECT COUNT(*) AS n FROM orders WHERE source = 'private_request'"),
    n("SELECT COUNT(*) AS n FROM posts WHERE status = 'open'"),
    n('SELECT COUNT(*) AS n FROM notify_outbox WHERE delivered_at IS NULL AND dead_at IS NULL'),
    n('SELECT COUNT(*) AS n FROM notify_outbox WHERE dead_at IS NOT NULL'),
    n('SELECT COUNT(*) AS n FROM reviews'),
  ])

  const avgRow = await db
    .prepare('SELECT AVG(score) AS avg FROM reviews')
    .first<{ avg: number | null }>()

  return c.json({
    users: { total: users, members, newThisWeek: newUsersWeek },
    orders: { total: ordersTotal, active: ordersActive, settled: ordersSettled, fromPrivateRequests: ordersPrivate },
    posts: { open: postsOpen },
    notifications: { outboxPending, outboxDead },
    reviews: { count: reviewsCount, avgScore: avgRow?.avg != null ? Math.round(Number(avgRow.avg) * 100) / 100 : null },
  })
})
