import { useCallback, useEffect, useState } from 'react'
import { Link } from 'react-router'
import { useTranslation } from 'react-i18next'

import { api, ApiError } from '../lib/api.ts'
import { useSession } from '../lib/auth-client.ts'
import { invalidateCache } from '../lib/cache.ts'
import { useToast } from '../lib/toast-context.ts'
import {
  IconCheck,
  IconExternalLink,
  IconFlag,
  IconRefresh,
  IconSchool,
  IconShield,
  IconUsers,
} from '../components/Icons.tsx'
import { AdminLogsPanel } from '../components/AdminLogsPanel.tsx'
import { AdminFeedbackPanel } from '../components/AdminFeedbackPanel.tsx'
import { AdminStoresPanel } from '../components/AdminStoresPanel.tsx'

type Stats = {
  users: { total: number; members: number; newThisWeek: number }
  orders: { total: number; active: number; settled: number; fromPrivateRequests: number }
  posts: { open: number }
  notifications: { outboxPending: number; outboxDead: number }
  reviews: { count: number; avgScore: number | null }
  moderation?: {
    openReports: number
    hiddenPosts: number
    suspendedUsers: number
    commentsTotal: number
    reactionsTotal: number
  }
}

type ReportRow = {
  id: string
  kind: 'post' | 'user' | 'comment'
  target_id: string
  category: string | null
  reason: string | null
  status: 'open' | 'resolved' | 'dismissed'
  resolved_at: number | null
  resolved_by_name: string | null
  resolution_note: string | null
  created_at: number
  reporter_name: string
  target_report_count: number
  target_label: string | null
  target_post_id: string | null
  target_author_id: string | null
  target_author_name: string | null
  target_hidden: number
}

type AdminPostRow = {
  id: string
  kind: 'offer' | 'request'
  status: string
  body: string
  area: string | null
  school_id: string | null
  school_name: string | null
  created_at: number
  hidden_at: number | null
  hidden_reason: string | null
  author_id: string
  author_name: string
  author_email: string
  comment_count: number
  open_reports: number
}

type AdminUserRow = {
  id: string
  name: string
  email: string
  created_at: string | number
  suspended_until: number | null
  mod_reason: string | null
  warn_count: number
  school_ids: string | null
  post_count: number
  comment_count: number
  open_reports: number
}

type AuditRow = {
  id: string
  action: string
  target_kind: string
  target_id: string
  note: string | null
  created_at: number
  admin_name: string
}

type InboundLog = {
  id: string
  envelope_from: string
  header_from: string | null
  envelope_to: string
  subject: string | null
  outcome: string
  detail: string | null
  received_at: number
}

type AdminTab = 'overview' | 'stores' | 'feedback' | 'logs' | 'reports' | 'posts' | 'users' | 'audit'

function Card({
  label,
  value,
  hint,
  tone = 'default',
}: {
  label: string
  value: string | number
  hint?: string
  tone?: 'default' | 'alert'
}) {
  return (
    <div
      className={`rounded-2xl border p-4 shadow-2xs ${
        tone === 'alert'
          ? 'border-red-200 bg-red-50/70'
          : 'border-stone-200/80 bg-white'
      }`}
    >
      <div
        className={`text-2xl font-extrabold tabular-nums ${
          tone === 'alert' ? 'text-red-700' : 'text-stone-900'
        }`}
      >
        {value}
      </div>
      <div className="mt-1 text-xs font-semibold text-stone-500">{label}</div>
      {hint && <div className="mt-0.5 text-[11px] font-medium text-orange-600">{hint}</div>}
    </div>
  )
}

export function AdminPage() {
  const { t } = useTranslation('settings')
  const { t: tf } = useTranslation('feed')
  const { data: session } = useSession()
  const { toast } = useToast()

  const [tab, setTab] = useState<AdminTab>('overview')
  const [reportFilter, setReportFilter] = useState<'open' | 'all'>('open')
  const [stats, setStats] = useState<Stats | null>(null)
  const [reports, setReports] = useState<ReportRow[]>([])
  const [posts, setPosts] = useState<AdminPostRow[]>([])
  const [users, setUsers] = useState<AdminUserRow[]>([])
  const [audit, setAudit] = useState<AuditRow[]>([])
  const [inboundLogs, setInboundLogs] = useState<InboundLog[]>([])
  const [busyId, setBusyId] = useState<string | null>(null)
  const [forbidden, setForbidden] = useState(false)
  const [error, setError] = useState(false)
  const [loadedAt, setLoadedAt] = useState(() => Date.now())

  const loadAll = useCallback(async () => {
    try {
      const [s, rep, ov, inb] = await Promise.all([
        api<Stats>('/api/admin/stats/stats'),
        api<{ reports: ReportRow[] }>('/api/guardrails/reports'),
        api<{ posts: AdminPostRow[]; users: AdminUserRow[]; audit: AuditRow[] }>(
          '/api/admin/mod/overview',
        ),
        api<{ logs: InboundLog[] }>('/api/admin/stats/inbound-emails'),
      ])
      setStats(s)
      setReports(rep.reports)
      setPosts(ov.posts)
      setUsers(ov.users)
      setAudit(ov.audit)
      setInboundLogs(inb.logs)
      setLoadedAt(Date.now())
    } catch (err) {
      if (err instanceof ApiError && err.status === 403) setForbidden(true)
      else setError(true)
    }
  }, [])

  useEffect(() => {
    if (!session?.user) return
    let active = true
    Promise.all([
      api<Stats>('/api/admin/stats/stats'),
      api<{ reports: ReportRow[] }>('/api/guardrails/reports'),
      api<{ posts: AdminPostRow[]; users: AdminUserRow[]; audit: AuditRow[] }>(
        '/api/admin/mod/overview',
      ),
      api<{ logs: InboundLog[] }>('/api/admin/stats/inbound-emails'),
    ])
      .then(([s, rep, ov, inb]) => {
        if (!active) return
        setStats(s)
        setReports(rep.reports)
        setPosts(ov.posts)
        setUsers(ov.users)
        setAudit(ov.audit)
        setInboundLogs(inb.logs)
        setLoadedAt(Date.now())
      })
      .catch((err) => {
        if (!active) return
        if (err instanceof ApiError && err.status === 403) setForbidden(true)
        else setError(true)
      })
    return () => {
      active = false
    }
  }, [session?.user])

  async function runAction(id: string, fn: () => Promise<unknown>, successMsg: string) {
    setBusyId(id)
    try {
      await fn()
      toast(successMsg, 'info')
      invalidateCache('/api/posts/feed')
      invalidateCache('/api/posts/areas')
      await loadAll()
    } catch {
      toast(t('admin.actionFailed'), 'error')
    } finally {
      setBusyId(null)
    }
  }

  if (!session?.user) return null
  if (forbidden) {
    return (
      <div className="mx-auto max-w-2xl">
        <h1 className="text-xl font-extrabold">{t('admin.title')}</h1>
        <p className="mt-3 text-sm text-stone-500">{t('admin.forbidden')}</p>
      </div>
    )
  }
  if (error) {
    return (
      <div className="mx-auto max-w-2xl">
        <h1 className="text-xl font-extrabold">{t('admin.title')}</h1>
        <p className="mt-3 text-sm text-red-700">{t('admin.loadError')}</p>
      </div>
    )
  }
  if (!stats) {
    return (
      <div className="mx-auto max-w-3xl" aria-busy="true">
        <h1 className="text-xl font-extrabold">{t('admin.title')}</h1>
        <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-3">
          {[0, 1, 2, 3, 4, 5].map((i) => (
            <div key={i} className="h-24 rounded-2xl fw-skeleton" />
          ))}
        </div>
      </div>
    )
  }

  const openReportCount = stats.moderation?.openReports ?? reports.filter((r) => r.status === 'open').length
  const visibleReports =
    reportFilter === 'open' ? reports.filter((r) => r.status === 'open') : reports

  const TABS: { key: AdminTab; label: string; badge?: number }[] = [
    { key: 'overview', label: t('admin.tabs.overview') },
    { key: 'stores', label: '共享店家' },
    { key: 'feedback', label: '意見回饋' },
    { key: 'logs', label: t('admin.tabs.logs') },
    { key: 'reports', label: t('admin.tabs.reports'), badge: openReportCount },
    { key: 'posts', label: t('admin.tabs.posts') },
    { key: 'users', label: t('admin.tabs.users') },
    { key: 'audit', label: t('admin.tabs.audit') },
  ]

  return (
    <div className="mx-auto max-w-3xl space-y-5 animate-fw-fade-up">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2.5">
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-2xl bg-stone-900 text-orange-400">
            <IconShield size={18} />
          </span>
          <div className="min-w-0">
            <h1 className="text-xl font-extrabold tracking-tight text-stone-900">
              {t('admin.title')}
            </h1>
            <p className="text-xs text-stone-500">{t('admin.subtitle')}</p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => void loadAll()}
          className="inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-stone-200 bg-white px-3 py-1.5 text-xs font-semibold text-stone-600 hover:bg-stone-50"
        >
          <IconRefresh size={13} />
          {t('admin.refresh')}
        </button>
      </div>

      {/* Navigation tabs */}
      <div className="no-scrollbar flex items-center gap-1 overflow-x-auto rounded-2xl border border-stone-200/90 bg-stone-100/90 p-1">
        {TABS.map((item) => (
          <button
            key={item.key}
            type="button"
            onClick={() => setTab(item.key)}
            className={`inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-bold transition ${
              tab === item.key
                ? 'bg-white text-stone-900 shadow-xs'
                : 'text-stone-500 hover:text-stone-800'
            }`}
          >
            {item.label}
            {item.badge != null && item.badge > 0 && (
              <span className="rounded-full bg-red-600 px-1.5 py-0.5 text-[10px] font-bold text-white tabular-nums">
                {item.badge}
              </span>
            )}
          </button>
        ))}
      </div>

      {/* TAB: Shared stores management */}
      {tab === 'stores' && <AdminStoresPanel />}

      {/* TAB: Feedback inbox */}
      {tab === 'feedback' && <AdminFeedbackPanel />}

      {/* TAB 1: Overview */}
      {tab === 'overview' && (
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
            <Card
              label={t('admin.openReports')}
              value={openReportCount}
              tone={openReportCount > 0 ? 'alert' : 'default'}
              hint={
                stats.moderation?.hiddenPosts
                  ? t('admin.hiddenPostsHint', { count: stats.moderation.hiddenPosts })
                  : undefined
              }
            />
            <Card label={t('admin.usersTotal')} value={stats.users.total} hint={`+${stats.users.newThisWeek} / 7d`} />
            <Card label={t('admin.members')} value={stats.users.members} />
            <Card
              label={t('admin.commentsTotal')}
              value={stats.moderation?.commentsTotal ?? 0}
              hint={
                stats.moderation?.reactionsTotal
                  ? t('admin.reactionsHint', { count: stats.moderation.reactionsTotal })
                  : undefined
              }
            />
            <Card label={t('admin.postsOpen')} value={stats.posts.open} />
            <Card label={t('admin.ordersActive')} value={stats.orders.active} />
            <Card label={t('admin.ordersSettled')} value={stats.orders.settled} />
            <Card
              label={t('admin.outboxPending')}
              value={stats.notifications.outboxPending}
              hint={
                stats.notifications.outboxDead > 0
                  ? `${stats.notifications.outboxDead} dead`
                  : undefined
              }
            />
            <Card
              label={t('admin.reviews')}
              value={stats.reviews.count}
              hint={stats.reviews.avgScore != null ? `avg ${stats.reviews.avgScore}` : undefined}
            />
          </div>

          {openReportCount > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-red-200 bg-red-50/70 px-4 py-3 text-xs">
              <div className="flex items-center gap-2 font-bold text-red-900">
                <IconFlag size={15} className="text-red-600" />
                {t('admin.pendingReportsBanner', { count: openReportCount })}
              </div>
              <button
                type="button"
                onClick={() => setTab('reports')}
                className="cursor-pointer rounded-xl bg-red-600 px-3 py-1.5 font-bold text-white hover:bg-red-700"
              >
                {t('admin.goReports')}
              </button>
            </div>
          )}
        </div>
      )}

      {/* TAB 1.5: Traffic & Debug Logs */}
      {tab === 'logs' && <AdminLogsPanel />}

      {/* TAB 2: Reports Triage Queue */}
      {tab === 'reports' && (
        <section className="space-y-3">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setReportFilter('open')}
              className={`cursor-pointer rounded-full px-3 py-1 text-xs font-bold ${
                reportFilter === 'open'
                  ? 'bg-stone-900 text-white'
                  : 'border border-stone-200 bg-white text-stone-600'
              }`}
            >
              {t('admin.reportsFilterOpen')} ({openReportCount})
            </button>
            <button
              type="button"
              onClick={() => setReportFilter('all')}
              className={`cursor-pointer rounded-full px-3 py-1 text-xs font-bold ${
                reportFilter === 'all'
                  ? 'bg-stone-900 text-white'
                  : 'border border-stone-200 bg-white text-stone-600'
              }`}
            >
              {t('admin.reportsFilterAll')} ({reports.length})
            </button>
          </div>

          {visibleReports.length === 0 ? (
            <div className="rounded-3xl border border-dashed border-stone-200 bg-white p-8 text-center text-xs text-stone-500">
              {t('admin.reportsEmpty')}
            </div>
          ) : (
            <ul className="space-y-3">
              {visibleReports.map((r) => {
                const isBusy = busyId === r.id
                return (
                  <li
                    key={r.id}
                    className="rounded-2xl border border-stone-200/80 bg-white p-4 shadow-2xs"
                  >
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      <span className="rounded-full bg-stone-100 px-2 py-0.5 font-bold text-stone-700">
                        {t(`adminReports.${r.kind}`)}
                      </span>
                      {r.category && (
                        <span className="rounded-full bg-amber-50 px-2 py-0.5 font-semibold text-amber-800 ring-1 ring-amber-200/70">
                          {tf(`reportModal.categories.${r.category}`)}
                        </span>
                      )}
                      {r.target_report_count >= 2 && (
                        <span className="rounded-full bg-red-100 px-2 py-0.5 font-bold text-red-700">
                          {t('admin.multiReported', { count: r.target_report_count })}
                        </span>
                      )}
                      <span
                        className={`ml-auto rounded-full px-2 py-0.5 text-[11px] font-bold ${
                          r.status === 'open'
                            ? 'bg-red-50 text-red-700'
                            : r.status === 'resolved'
                              ? 'bg-emerald-50 text-emerald-700'
                              : 'bg-stone-100 text-stone-500'
                        }`}
                      >
                        {t(`admin.reportStatus.${r.status}`)}
                      </span>
                    </div>

                    <p className="mt-2 break-words rounded-xl bg-stone-50 px-3 py-2 text-xs text-stone-800">
                      {r.target_author_name && (
                        <span className="mr-1.5 font-bold text-stone-900">
                          {r.target_author_name}：
                        </span>
                      )}
                      {r.target_label ?? r.target_id}
                    </p>

                    {r.reason && (
                      <p className="mt-1.5 text-xs text-stone-600">
                        {t('admin.reportNotePrefix')}：{r.reason}
                      </p>
                    )}

                    <div className="mt-2 flex flex-wrap items-center gap-2 text-[11px] text-stone-400">
                      <span>{t('adminReports.by', { name: r.reporter_name })}</span>
                      <span>·</span>
                      <span>{new Date(r.created_at).toLocaleString()}</span>
                      {r.target_post_id && (
                        <Link
                          to={`/p/${r.target_post_id}`}
                          className="ml-auto inline-flex items-center gap-1 font-semibold text-orange-600 hover:underline"
                        >
                          {t('admin.viewPost')}
                          <IconExternalLink size={11} />
                        </Link>
                      )}
                    </div>

                    {r.status === 'open' && (
                      <div className="mt-3 flex flex-wrap gap-2 border-t border-stone-100 pt-3">
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() =>
                            void runAction(
                              r.id,
                              () =>
                                api(`/api/admin/mod/reports/${r.id}/resolve`, {
                                  method: 'POST',
                                  body: { status: 'dismissed', note: 'keep_content' },
                                }),
                              t('admin.reportDismissedToast'),
                            )
                          }
                          className="cursor-pointer rounded-xl border border-stone-200 bg-white px-3 py-1.5 text-xs font-semibold text-stone-700 hover:bg-stone-50 disabled:opacity-50"
                        >
                          {t('admin.dismissReport')}
                        </button>
                        {(r.kind === 'post' || r.kind === 'comment') && !r.target_hidden && (
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() =>
                              void runAction(
                                r.id,
                                () =>
                                  api(`/api/admin/mod/reports/${r.id}/resolve`, {
                                    method: 'POST',
                                    body: {
                                      status: 'resolved',
                                      hideTarget: true,
                                      note: r.category ?? 'moderated',
                                    },
                                  }),
                                t('admin.targetRemovedToast'),
                              )
                            }
                            className="cursor-pointer rounded-xl bg-red-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-red-700 disabled:opacity-50"
                          >
                            {r.kind === 'post'
                              ? t('admin.hidePostAndResolve')
                              : t('admin.deleteCommentAndResolve')}
                          </button>
                        )}
                        {r.kind === 'user' && (
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() =>
                              void runAction(
                                r.id,
                                () =>
                                  api(`/api/admin/mod/reports/${r.id}/resolve`, {
                                    method: 'POST',
                                    body: { status: 'resolved', note: 'reviewed' },
                                  }),
                                t('admin.reportResolvedToast'),
                              )
                            }
                            className="cursor-pointer rounded-xl bg-stone-900 px-3 py-1.5 text-xs font-bold text-white hover:bg-stone-800 disabled:opacity-50"
                          >
                            {t('admin.markResolved')}
                          </button>
                        )}
                      </div>
                    )}
                  </li>
                )
              })}
            </ul>
          )}
        </section>
      )}

      {/* TAB 3: Posts Management */}
      {tab === 'posts' && (
        <section className="space-y-2.5">
          {posts.map((p) => {
            const isBusy = busyId === p.id
            const isHidden = p.hidden_at != null
            return (
              <div
                key={p.id}
                className={`rounded-2xl border p-4 shadow-2xs ${
                  isHidden ? 'border-red-200 bg-red-50/40' : 'border-stone-200/80 bg-white'
                }`}
              >
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <span className="font-bold text-stone-900">{p.author_name}</span>
                  <span className="break-all font-mono text-[11px] text-stone-400">{p.author_email}</span>
                  <span className="rounded-full bg-stone-100 px-2 py-0.5 text-[11px] font-semibold text-stone-600">
                    {p.status}
                  </span>
                  {p.school_name && (
                    <span className="rounded-full bg-indigo-50 px-2 py-0.5 text-[11px] font-semibold text-indigo-700">
                      {p.school_name}
                    </span>
                  )}
                  {p.open_reports > 0 && (
                    <span className="rounded-full bg-red-100 px-2 py-0.5 text-[11px] font-bold text-red-700">
                      {t('admin.multiReported', { count: p.open_reports })}
                    </span>
                  )}
                  {isHidden && (
                    <span className="rounded-full bg-red-600 px-2 py-0.5 text-[11px] font-bold text-white">
                      {t('admin.hiddenBadge')}
                    </span>
                  )}
                </div>

                <p className="mt-2 whitespace-pre-wrap break-words text-xs leading-relaxed text-stone-700">
                  {p.body}
                </p>

                <div className="mt-3 flex flex-wrap items-center gap-2 text-[11px] text-stone-400">
                  <span>{new Date(p.created_at).toLocaleString()}</span>
                  <span>·</span>
                  <span>{tf('comments.countLabel', { count: p.comment_count })}</span>
                  <div className="ml-auto flex items-center gap-2">
                    <Link
                      to={`/p/${p.id}`}
                      className="inline-flex items-center gap-1 rounded-lg border border-stone-200 bg-white px-2.5 py-1 font-semibold text-stone-600 hover:bg-stone-50"
                    >
                      {t('admin.viewPost')}
                    </Link>
                    {isHidden ? (
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() =>
                          void runAction(
                            p.id,
                            () => api(`/api/admin/mod/posts/${p.id}/restore`, { method: 'POST' }),
                            t('admin.postRestoredToast'),
                          )
                        }
                        className="cursor-pointer rounded-lg bg-emerald-600 px-2.5 py-1 font-bold text-white hover:bg-emerald-700 disabled:opacity-50"
                      >
                        {t('admin.restorePost')}
                      </button>
                    ) : (
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() =>
                          void runAction(
                            p.id,
                            () =>
                              api(`/api/admin/mod/posts/${p.id}/hide`, {
                                method: 'POST',
                                body: { reason: 'admin_console' },
                              }),
                            t('admin.postHiddenToast'),
                          )
                        }
                        className="cursor-pointer rounded-lg bg-red-600 px-2.5 py-1 font-bold text-white hover:bg-red-700 disabled:opacity-50"
                      >
                        {t('admin.hidePost')}
                      </button>
                    )}
                  </div>
                </div>
              </div>
            )
          })}
        </section>
      )}

      {/* TAB 4: Users & School Membership Management */}
      {tab === 'users' && (
        <section className="space-y-2.5">
          {users.map((u) => {
            const isBusy = busyId === u.id
            const isSelf = u.id === session.user.id
            const isSuspended = u.suspended_until != null && u.suspended_until > loadedAt
            const isNcnu = (u.school_ids ?? '').split(',').includes('ncnu')
            return (
              <div
                key={u.id}
                className={`rounded-2xl border p-4 shadow-2xs ${
                  isSuspended ? 'border-red-200 bg-red-50/40' : 'border-stone-200/80 bg-white'
                }`}
              >
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <IconUsers size={14} className="shrink-0 text-stone-400" />
                  <span className="font-bold text-stone-900">{u.name || '(未命名)'}</span>
                  <span className="break-all font-mono text-[11px] text-stone-500">{u.email}</span>
                  {isNcnu && (
                    <span className="inline-flex items-center gap-0.5 rounded-full bg-indigo-50 px-2 py-0.5 text-[11px] font-semibold text-indigo-700">
                      <IconSchool size={11} />
                      NCNU
                    </span>
                  )}
                  {isSuspended && (
                    <span className="rounded-full bg-red-600 px-2 py-0.5 text-[11px] font-bold text-white">
                      {t('admin.suspendedBadge')}
                    </span>
                  )}
                  {u.warn_count > 0 && (
                    <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-bold text-amber-800">
                      {t('admin.warnCount', { count: u.warn_count })}
                    </span>
                  )}
                </div>

                <div className="mt-1.5 flex flex-wrap gap-3 text-[11px] text-stone-500">
                  <span>{t('admin.userPosts', { count: u.post_count })}</span>
                  <span>{t('admin.userComments', { count: u.comment_count })}</span>
                  {u.open_reports > 0 && (
                    <span className="font-bold text-red-600">
                      {t('admin.multiReported', { count: u.open_reports })}
                    </span>
                  )}
                </div>

                <div className="mt-3 flex flex-wrap gap-1.5 border-t border-stone-100 pt-2.5 text-[11px]">
                  {isNcnu ? (
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() =>
                        void runAction(
                          u.id,
                          () =>
                            api('/api/schools/admin/school-members', {
                              method: 'DELETE',
                              body: { email: u.email, schoolId: 'ncnu' },
                            }),
                          t('admin.schoolRevokedToast'),
                        )
                      }
                      className="cursor-pointer rounded-lg border border-stone-200 bg-white px-2.5 py-1 font-semibold text-stone-600 hover:bg-stone-50 disabled:opacity-50"
                    >
                      {t('admin.revokeNcnu')}
                    </button>
                  ) : (
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() =>
                        void runAction(
                          u.id,
                          () =>
                            api('/api/schools/admin/school-members', {
                              method: 'POST',
                              body: { email: u.email, schoolId: 'ncnu' },
                            }),
                          t('admin.schoolGrantedToast'),
                        )
                      }
                      className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-indigo-200 bg-indigo-50 px-2.5 py-1 font-bold text-indigo-700 hover:bg-indigo-100 disabled:opacity-50"
                    >
                      <IconCheck size={11} />
                      {t('admin.grantNcnu')}
                    </button>
                  )}

                  {!isSelf && (
                    <>
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() =>
                          void runAction(
                            u.id,
                            () =>
                              api(`/api/admin/mod/users/${u.id}/moderate`, {
                                method: 'POST',
                                body: { action: 'warn', reason: '請遵守校園代買規範，避免發布無關或鬧場內容。' },
                              }),
                            t('admin.userWarnedToast'),
                          )
                        }
                        className="cursor-pointer rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-1 font-semibold text-amber-800 hover:bg-amber-100 disabled:opacity-50"
                      >
                        {t('admin.warnUser')}
                      </button>
                      {isSuspended ? (
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() =>
                            void runAction(
                              u.id,
                              () =>
                                api(`/api/admin/mod/users/${u.id}/moderate`, {
                                  method: 'POST',
                                  body: { action: 'unsuspend' },
                                }),
                              t('admin.userUnsuspendedToast'),
                            )
                          }
                          className="cursor-pointer rounded-lg bg-emerald-600 px-2.5 py-1 font-bold text-white hover:bg-emerald-700 disabled:opacity-50"
                        >
                          {t('admin.unsuspendUser')}
                        </button>
                      ) : (
                        <>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() =>
                              void runAction(
                                u.id,
                                () =>
                                  api(`/api/admin/mod/users/${u.id}/moderate`, {
                                    method: 'POST',
                                    body: { action: 'suspend_24h', reason: '違反社群規範（暫停發言 24 小時）' },
                                  }),
                                t('admin.userSuspendedToast'),
                              )
                            }
                            className="cursor-pointer rounded-lg border border-red-200 bg-red-50 px-2.5 py-1 font-semibold text-red-700 hover:bg-red-100 disabled:opacity-50"
                          >
                            {t('admin.suspend24h')}
                          </button>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() =>
                              void runAction(
                                u.id,
                                () =>
                                  api(`/api/admin/mod/users/${u.id}/moderate`, {
                                    method: 'POST',
                                    body: { action: 'suspend_7d', reason: '嚴重違反社群規範（暫停發言 7 天）' },
                                  }),
                                t('admin.userSuspendedToast'),
                              )
                            }
                            className="cursor-pointer rounded-lg bg-red-600 px-2.5 py-1 font-bold text-white hover:bg-red-700 disabled:opacity-50"
                          >
                            {t('admin.suspend7d')}
                          </button>
                        </>
                      )}
                    </>
                  )}
                </div>
              </div>
            )
          })}
        </section>
      )}

      {/* TAB 5: Audit Logs + Inbound Email Diagnostics */}
      {tab === 'audit' && (
        <div className="space-y-4">
          <section className="rounded-3xl border border-stone-200/80 bg-white p-5 shadow-2xs">
            <h2 className="text-sm font-bold text-stone-900">{t('admin.auditTitle')}</h2>
            {audit.length === 0 ? (
              <p className="mt-2 text-xs text-stone-500">{t('admin.auditEmpty')}</p>
            ) : (
              <ul className="mt-3 divide-y divide-stone-100 text-xs">
                {audit.map((a) => (
                  <li key={a.id} className="flex flex-wrap items-center gap-2 py-2">
                    <span className="font-bold text-stone-900">{a.admin_name}</span>
                    <span className="rounded-full bg-stone-100 px-2 py-0.5 font-mono text-[11px] font-semibold text-stone-700">
                      {a.action}
                    </span>
                    <span className="font-mono text-[11px] text-stone-500">
                      {a.target_kind}:{a.target_id.slice(0, 8)}
                    </span>
                    {a.note && <span className="text-stone-600">— {a.note}</span>}
                    <span className="ml-auto text-[11px] text-stone-400 tabular-nums">
                      {new Date(a.created_at).toLocaleString()}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className="rounded-3xl border border-stone-200/80 bg-white p-5 shadow-2xs">
            <h2 className="text-sm font-bold text-stone-900">{t('admin.inboundTitle')}</h2>
            {inboundLogs.length === 0 ? (
              <p className="mt-2 text-xs text-stone-500">{t('admin.inboundEmpty')}</p>
            ) : (
              <div className="mt-3 overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-stone-200 text-stone-500">
                    <tr>
                      <th className="py-2 pr-3 font-semibold">{t('admin.inboundFrom')}</th>
                      <th className="py-2 pr-3 font-semibold">{t('admin.inboundOutcome')}</th>
                      <th className="py-2 font-semibold">{t('admin.inboundTime')}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-stone-100">
                    {inboundLogs.map((row) => (
                      <tr key={row.id}>
                        <td className="py-2 pr-3 font-mono text-[11px] text-stone-800">
                          <div>{row.envelope_from || '(empty)'}</div>
                          {row.header_from && row.header_from !== row.envelope_from && (
                            <div className="text-stone-400">From: {row.header_from}</div>
                          )}
                        </td>
                        <td className="py-2 pr-3">
                          <span
                            className={`inline-block rounded-full px-2 py-0.5 font-mono text-[11px] font-semibold ${
                              row.outcome === 'verified'
                                ? 'bg-emerald-50 text-emerald-700'
                                : 'bg-amber-50 text-amber-800'
                            }`}
                          >
                            {row.outcome}
                          </span>
                          {row.detail && (
                            <div className="mt-0.5 text-[10px] text-stone-400">{row.detail}</div>
                          )}
                        </td>
                        <td className="py-2 whitespace-nowrap text-[11px] text-stone-500 tabular-nums">
                          {new Date(row.received_at).toLocaleString()}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </div>
      )}
    </div>
  )
}
