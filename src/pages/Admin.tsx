import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { api, ApiError } from '../lib/api.ts'
import { useSession } from '../lib/auth-client.ts'

type Stats = {
  users: { total: number; members: number; newThisWeek: number }
  orders: { total: number; active: number; settled: number; fromPrivateRequests: number }
  posts: { open: number }
  notifications: { outboxPending: number; outboxDead: number }
  reviews: { count: number; avgScore: number | null }
}

function Card({ label, value, hint }: { label: string; value: string | number; hint?: string }) {
  return (
    <div className="rounded-lg border border-stone-200 bg-white p-4">
      <div className="text-2xl font-bold text-stone-800">{value}</div>
      <div className="mt-1 text-xs font-medium text-stone-500">{label}</div>
      {hint && <div className="mt-0.5 text-xs text-stone-400">{hint}</div>}
    </div>
  )
}

/** R3 Phase 8 admin dashboard: read-only operational stats. Admin-only
 *  (the endpoint is requireAdmin; a 403 renders the forbidden state). */
export function AdminPage() {
  const { t } = useTranslation('settings')
  const { data: session } = useSession()
  const [stats, setStats] = useState<Stats | null>(null)
  const [forbidden, setForbidden] = useState(false)
  const [error, setError] = useState(false)

  useEffect(() => {
    if (!session?.user) return
    api<Stats>('/api/admin/stats/stats')
      .then((r) => setStats(r))
      .catch((err) => {
        if (err instanceof ApiError && err.status === 403) setForbidden(true)
        else setError(true)
      })
  }, [session?.user])

  if (!session?.user) return null
  if (forbidden) {
    return (
      <div className="mx-auto max-w-prose">
        <h1 className="text-xl font-bold">{t('admin.title')}</h1>
        <p className="mt-3 text-sm text-stone-500">{t('admin.forbidden')}</p>
      </div>
    )
  }
  if (error) {
    return (
      <div className="mx-auto max-w-prose">
        <h1 className="text-xl font-bold">{t('admin.title')}</h1>
        <p className="mt-3 text-sm text-red-700">{t('admin.loadError')}</p>
      </div>
    )
  }
  if (!stats) {
    return (
      <div className="mx-auto max-w-prose" aria-busy="true">
        <h1 className="text-xl font-bold">{t('admin.title')}</h1>
        <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-3">
          {[0, 1, 2, 3, 4, 5].map((i) => (
            <div key={i} className="h-20 animate-pulse rounded-lg border border-stone-200 bg-stone-100" />
          ))}
        </div>
      </div>
    )
  }

  return (
    <div className="mx-auto max-w-prose space-y-4">
      <h1 className="text-xl font-bold">{t('admin.title')}</h1>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
        <Card label={t('admin.usersTotal')} value={stats.users.total} />
        <Card label={t('admin.members')} value={stats.users.members} />
        <Card label={t('admin.newThisWeek')} value={stats.users.newThisWeek} />
        <Card label={t('admin.ordersActive')} value={stats.orders.active} />
        <Card label={t('admin.ordersSettled')} value={stats.orders.settled} />
        <Card
          label={t('admin.ordersPrivate')}
          value={stats.orders.fromPrivateRequests}
        />
        <Card label={t('admin.postsOpen')} value={stats.posts.open} />
        <Card
          label={t('admin.outboxPending')}
          value={stats.notifications.outboxPending}
          hint={stats.notifications.outboxDead > 0 ? `${stats.notifications.outboxDead} dead` : undefined}
        />
        <Card
          label={t('admin.reviews')}
          value={stats.reviews.count}
          hint={stats.reviews.avgScore != null ? `avg ${stats.reviews.avgScore}` : undefined}
        />
      </div>
    </div>
  )
}
