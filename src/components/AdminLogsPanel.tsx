import { useCallback, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { api } from '../lib/api.ts'
import { useToast } from '../lib/toast-context.ts'
import { IconRefresh, IconSearch, IconX } from './Icons.tsx'

type LogEntry = {
  id: string
  request_id: string
  level: 'debug' | 'info' | 'warn' | 'error'
  category: string
  method: string | null
  path: string | null
  status: number | null
  duration_ms: number | null
  source: string
  user_id: string | null
  ip_hash: string | null
  cf_ray: string | null
  user_agent: string | null
  message: string | null
  meta: unknown
  created_at: number
}

type LogSummary = {
  windowHours: number
  total: number
  errors: number
  warns: number
  avgMs: number | null
  p50Ms: number | null
  p95Ms: number | null
  bySource: Record<string, number>
  byCategory: Record<string, number>
  topErrorPaths: { path: string; n: number }[]
  topSlowPaths: { path: string; max_ms: number; avg_ms: number; n: number }[]
}

const LEVEL_STYLES: Record<string, string> = {
  error: 'bg-red-100 text-red-800 border border-red-200',
  warn: 'bg-amber-100 text-amber-800 border border-amber-200',
  info: 'bg-emerald-50 text-emerald-700 border border-emerald-200/70',
  debug: 'bg-stone-100 text-stone-600 border border-stone-200',
}

function statusBadge(status: number | null): string {
  if (status == null) return 'bg-stone-100 text-stone-500'
  if (status >= 500) return 'bg-red-600 text-white'
  if (status >= 400) return 'bg-amber-500 text-white'
  if (status >= 300) return 'bg-sky-100 text-sky-700'
  return 'bg-emerald-50 text-emerald-700'
}

function fmtTime(ts: number): string {
  const d = new Date(ts)
  const hh = String(d.getHours()).padStart(2, '0')
  const mm = String(d.getMinutes()).padStart(2, '0')
  const ss = String(d.getSeconds()).padStart(2, '0')
  const ms = String(d.getMilliseconds()).padStart(3, '0')
  return `${hh}:${mm}:${ss}.${ms}`
}

export function AdminLogsPanel() {
  const { t } = useTranslation('settings')
  const { toast } = useToast()

  const [level, setLevel] = useState('')
  const [category, setCategory] = useState('')
  const [source, setSource] = useState('')
  const [slowOnly, setSlowOnly] = useState(false)
  const [q, setQ] = useState('')
  const [live, setLive] = useState(false)

  const [logs, setLogs] = useState<LogEntry[]>([])
  const [summary, setSummary] = useState<LogSummary | null>(null)
  const [loading, setLoading] = useState(true)
  const [expandedId, setExpandedId] = useState<string | null>(null)
  const [traceId, setTraceId] = useState<string | null>(null)
  const [traceLogs, setTraceLogs] = useState<LogEntry[]>([])
  const [traceLoading, setTraceLoading] = useState(false)

  const buildQueryString = useCallback(() => {
    const p = new URLSearchParams()
    p.set('limit', '100')
    if (level) p.set('level', level)
    if (category) p.set('category', category)
    if (source) p.set('source', source)
    if (slowOnly) p.set('slowMs', '500')
    if (q.trim()) p.set('q', q.trim())
    return p.toString()
  }, [level, category, source, slowOnly, q])

  const loadLogs = useCallback(async () => {
    try {
      const data = await api<{ logs: LogEntry[]; summary: LogSummary | null }>(
        `/api/admin/logs?${buildQueryString()}`,
      )
      setLogs(data.logs)
      setSummary(data.summary)
    } catch {
      toast(t('admin.loadError'), 'error')
    } finally {
      setLoading(false)
    }
  }, [buildQueryString, toast, t])

  useEffect(() => {
    let active = true
    api<{ logs: LogEntry[]; summary: LogSummary | null }>(
      `/api/admin/logs?${buildQueryString()}`,
    )
      .then((data) => {
        if (!active) return
        setLogs(data.logs)
        setSummary(data.summary)
        setLoading(false)
      })
      .catch(() => {
        if (!active) return
        setLoading(false)
        toast(t('admin.loadError'), 'error')
      })
    return () => {
      active = false
    }
  }, [buildQueryString, toast, t])

  useEffect(() => {
    if (!live) return
    const timer = window.setInterval(() => {
      void loadLogs()
    }, 5000)
    return () => window.clearInterval(timer)
  }, [live, loadLogs])

  async function openTrace(requestId: string) {
    setTraceId(requestId)
    setTraceLoading(true)
    try {
      const data = await api<{ logs: LogEntry[] }>(
        `/api/admin/logs/trace/${encodeURIComponent(requestId)}`,
      )
      setTraceLogs(data.logs)
    } catch {
      setTraceLogs([])
    } finally {
      setTraceLoading(false)
    }
  }

  async function purgeOld() {
    try {
      const res = await api<{ deleted: number }>('/api/admin/logs?olderThanDays=7', {
        method: 'DELETE',
      })
      toast(t('admin.logs.purgedToast', { count: res.deleted }), 'info')
      void loadLogs()
    } catch {
      toast(t('admin.actionFailed'), 'error')
    }
  }

  const exportUrl = `/api/admin/logs/export?${buildQueryString()}`

  return (
    <section className="space-y-4">
      {/* 24h Traffic & Latency Summary */}
      {summary && (
        <div className="space-y-3">
          <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
            <div className="rounded-2xl border border-stone-200/80 bg-white p-3.5 shadow-2xs">
              <div className="text-xl font-extrabold text-stone-900 tabular-nums">
                {summary.total}
              </div>
              <div className="mt-0.5 text-[11px] font-semibold text-stone-500">
                {t('admin.logs.total24h')}
              </div>
            </div>
            <div
              className={`rounded-2xl border p-3.5 shadow-2xs ${
                summary.errors > 0
                  ? 'border-red-200 bg-red-50/70'
                  : 'border-stone-200/80 bg-white'
              }`}
            >
              <div
                className={`text-xl font-extrabold tabular-nums ${
                  summary.errors > 0 ? 'text-red-700' : 'text-stone-900'
                }`}
              >
                {summary.errors}
              </div>
              <div className="mt-0.5 text-[11px] font-semibold text-stone-500">
                {t('admin.logs.errors24h')} · {summary.warns} warn
              </div>
            </div>
            <div className="rounded-2xl border border-stone-200/80 bg-white p-3.5 shadow-2xs">
              <div className="text-xl font-extrabold text-stone-900 tabular-nums">
                {summary.p50Ms != null ? `${summary.p50Ms}ms` : '—'}
              </div>
              <div className="mt-0.5 text-[11px] font-semibold text-stone-500">
                P50 · P95 {summary.p95Ms != null ? `${summary.p95Ms}ms` : '—'}
              </div>
            </div>
            <div className="rounded-2xl border border-stone-200/80 bg-white p-3.5 shadow-2xs">
              <div className="flex flex-wrap gap-1 text-[11px] font-bold">
                <span className="rounded-md bg-stone-100 px-1.5 py-0.5 text-stone-700">
                  Web {summary.bySource.web ?? 0}
                </span>
                <span className="rounded-md bg-sky-50 px-1.5 py-0.5 text-sky-700">
                  TG App {summary.bySource.telegram_miniapp ?? 0}
                </span>
                <span className="rounded-md bg-indigo-50 px-1.5 py-0.5 text-indigo-700">
                  Bot {summary.bySource.telegram_bot ?? 0}
                </span>
              </div>
              <div className="mt-1 text-[11px] font-semibold text-stone-500">
                {t('admin.logs.trafficSources')}
              </div>
            </div>
          </div>

          {(summary.topErrorPaths.length > 0 || summary.topSlowPaths.length > 0) && (
            <div className="grid gap-3 sm:grid-cols-2">
              {summary.topErrorPaths.length > 0 && (
                <div className="rounded-2xl border border-red-200/70 bg-white p-3.5 shadow-2xs">
                  <div className="text-xs font-bold text-red-700">
                    {t('admin.logs.topErrors')}
                  </div>
                  <ul className="mt-2 space-y-1 text-[11px]">
                    {summary.topErrorPaths.map((ep) => (
                      <li key={ep.path} className="flex items-center justify-between gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            setLevel('error')
                            setQ(ep.path.split('?')[0])
                          }}
                          className="cursor-pointer truncate font-mono text-stone-700 hover:text-orange-600 hover:underline"
                        >
                          {ep.path}
                        </button>
                        <span className="shrink-0 rounded-full bg-red-100 px-1.5 py-0.5 font-bold text-red-700 tabular-nums">
                          {ep.n}
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              {summary.topSlowPaths.length > 0 && (
                <div className="rounded-2xl border border-stone-200/80 bg-white p-3.5 shadow-2xs">
                  <div className="text-xs font-bold text-stone-700">
                    {t('admin.logs.topSlow')}
                  </div>
                  <ul className="mt-2 space-y-1 text-[11px]">
                    {summary.topSlowPaths.map((sp) => (
                      <li key={sp.path} className="flex items-center justify-between gap-2">
                        <button
                          type="button"
                          onClick={() => setQ(sp.path.split('?')[0])}
                          className="cursor-pointer truncate font-mono text-stone-700 hover:text-orange-600 hover:underline"
                        >
                          {sp.path}
                        </button>
                        <span className="shrink-0 font-mono font-semibold text-amber-700 tabular-nums">
                          avg {sp.avg_ms}ms / max {sp.max_ms}ms
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* Filter & Action Toolbar */}
      <div className="space-y-2.5 rounded-2xl border border-stone-200/80 bg-white p-3.5 shadow-2xs">
        <div className="flex flex-wrap items-center gap-1.5">
          {(['', 'error', 'warn', 'info'] as const).map((lv) => (
            <button
              key={lv || 'all'}
              type="button"
              onClick={() => setLevel(lv)}
              className={`cursor-pointer rounded-full px-2.5 py-1 text-[11px] font-bold transition ${
                level === lv
                  ? 'bg-stone-900 text-white'
                  : 'border border-stone-200 bg-white text-stone-600 hover:bg-stone-50'
              }`}
            >
              {lv === '' ? t('admin.logs.levelAll') : lv.toUpperCase()}
            </button>
          ))}

          <select
            value={category}
            onChange={(e) => setCategory(e.target.value)}
            aria-label={t('admin.logs.category')}
            className="rounded-xl border border-stone-200 bg-stone-50 px-2 py-1 text-[11px] font-semibold text-stone-700"
          >
            <option value="">{t('admin.logs.catAll')}</option>
            <option value="http">HTTP</option>
            <option value="telegram">Telegram</option>
            <option value="auth">Auth</option>
            <option value="order">Order</option>
            <option value="queue">Queue</option>
            <option value="email">Email</option>
            <option value="client">Client</option>
            <option value="system">System</option>
          </select>

          <select
            value={source}
            onChange={(e) => setSource(e.target.value)}
            aria-label={t('admin.logs.source')}
            className="rounded-xl border border-stone-200 bg-stone-50 px-2 py-1 text-[11px] font-semibold text-stone-700"
          >
            <option value="">{t('admin.logs.srcAll')}</option>
            <option value="web">Web</option>
            <option value="telegram_miniapp">TG Mini App</option>
            <option value="telegram_bot">TG Bot</option>
            <option value="queue">Queue</option>
          </select>

          <label className="inline-flex cursor-pointer items-center gap-1 rounded-xl border border-stone-200 px-2 py-1 text-[11px] font-semibold text-stone-600">
            <input
              type="checkbox"
              checked={slowOnly}
              onChange={(e) => setSlowOnly(e.target.checked)}
              className="accent-orange-600"
            />
            {t('admin.logs.slowOnly')}
          </label>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="relative flex-1 min-w-[180px]">
            <IconSearch
              size={13}
              className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-stone-400"
            />
            <input
              type="text"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder={t('admin.logs.searchPlaceholder')}
              className="w-full rounded-xl border border-stone-200 bg-stone-50/70 py-1.5 pr-3 pl-8 text-xs text-stone-800 placeholder:text-stone-400"
            />
          </div>

          <button
            type="button"
            onClick={() => setLive((v) => !v)}
            className={`inline-flex cursor-pointer items-center gap-1.5 rounded-xl px-2.5 py-1.5 text-[11px] font-bold transition ${
              live
                ? 'bg-emerald-600 text-white'
                : 'border border-stone-200 bg-white text-stone-600 hover:bg-stone-50'
            }`}
          >
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                live ? 'bg-white animate-pulse' : 'bg-stone-400'
              }`}
            />
            {live ? t('admin.logs.liveOn') : t('admin.logs.liveOff')}
          </button>

          <button
            type="button"
            onClick={() => void loadLogs()}
            className="inline-flex cursor-pointer items-center gap-1 rounded-xl border border-stone-200 bg-white px-2.5 py-1.5 text-[11px] font-semibold text-stone-600 hover:bg-stone-50"
          >
            <IconRefresh size={12} />
            {t('admin.refresh')}
          </button>

          <a
            href={exportUrl}
            download
            className="inline-flex items-center rounded-xl border border-stone-200 bg-white px-2.5 py-1.5 text-[11px] font-semibold text-stone-700 hover:bg-stone-50"
          >
            {t('admin.logs.exportJsonl')}
          </a>

          <button
            type="button"
            onClick={() => void purgeOld()}
            className="cursor-pointer rounded-xl border border-stone-200 bg-white px-2.5 py-1.5 text-[11px] font-semibold text-stone-500 hover:bg-red-50 hover:text-red-700"
          >
            {t('admin.logs.purge7d')}
          </button>
        </div>
      </div>

      {/* Request Trace Drawer */}
      {traceId && (
        <div className="rounded-2xl border border-orange-200 bg-orange-50/40 p-4 shadow-2xs">
          <div className="flex items-center justify-between gap-2">
            <div className="text-xs font-bold text-stone-900">
              {t('admin.logs.traceTitle')}{' '}
              <code className="rounded bg-white px-1.5 py-0.5 font-mono text-[11px] text-orange-700">
                {traceId}
              </code>
            </div>
            <button
              type="button"
              onClick={() => setTraceId(null)}
              className="cursor-pointer rounded-lg p-1 text-stone-500 hover:bg-white"
              aria-label="Close trace"
            >
              <IconX size={14} />
            </button>
          </div>
          {traceLoading ? (
            <div className="mt-2 h-10 rounded-xl fw-skeleton" />
          ) : traceLogs.length === 0 ? (
            <p className="mt-2 text-xs text-stone-500">{t('admin.logs.empty')}</p>
          ) : (
            <ul className="mt-2.5 space-y-1.5">
              {traceLogs.map((tl) => (
                <li
                  key={tl.id}
                  className="rounded-xl border border-stone-200/80 bg-white px-3 py-2 text-[11px]"
                >
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="font-mono text-stone-400 tabular-nums">
                      {fmtTime(tl.created_at)}
                    </span>
                    <span
                      className={`rounded-full px-1.5 py-0.5 text-[10px] font-bold ${LEVEL_STYLES[tl.level]}`}
                    >
                      {tl.level}
                    </span>
                    <span className="rounded bg-stone-100 px-1.5 py-0.5 font-mono text-[10px] text-stone-600">
                      {tl.category}
                    </span>
                    {tl.status != null && (
                      <span
                        className={`rounded px-1.5 py-0.5 font-mono text-[10px] font-bold ${statusBadge(tl.status)}`}
                      >
                        {tl.status}
                      </span>
                    )}
                    <span className="font-mono font-semibold text-stone-800">
                      {tl.method} {tl.path}
                    </span>
                    {tl.duration_ms != null && (
                      <span className="ml-auto font-mono text-stone-500 tabular-nums">
                        {tl.duration_ms}ms
                      </span>
                    )}
                  </div>
                  {tl.message && <div className="mt-1 text-stone-600">{tl.message}</div>}
                  {tl.meta != null && (
                    <pre className="mt-1 overflow-x-auto rounded-lg bg-stone-50 p-2 font-mono text-[10px] text-stone-600">
                      {JSON.stringify(tl.meta, null, 2)}
                    </pre>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {/* Log Stream */}
      {loading && logs.length === 0 ? (
        <div className="space-y-2">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="h-14 rounded-2xl fw-skeleton" />
          ))}
        </div>
      ) : logs.length === 0 ? (
        <div className="rounded-3xl border border-dashed border-stone-200 bg-white p-8 text-center text-xs text-stone-500">
          {t('admin.logs.empty')}
        </div>
      ) : (
        <ul className="space-y-1.5">
          {logs.map((row) => {
            const expanded = expandedId === row.id
            return (
              <li
                key={row.id}
                className="rounded-2xl border border-stone-200/80 bg-white px-3.5 py-2.5 shadow-2xs transition hover:border-stone-300"
              >
                <div
                  role="button"
                  tabIndex={0}
                  onClick={() => setExpandedId(expanded ? null : row.id)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault()
                      setExpandedId(expanded ? null : row.id)
                    }
                  }}
                  className="flex cursor-pointer flex-wrap items-center gap-1.5 text-[11px]"
                >
                  <span className="font-mono text-stone-400 tabular-nums">
                    {fmtTime(row.created_at)}
                  </span>
                  <span
                    className={`rounded-full px-1.5 py-0.5 text-[10px] font-bold uppercase ${LEVEL_STYLES[row.level] ?? ''}`}
                  >
                    {row.level}
                  </span>
                  <span className="rounded bg-stone-100 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-stone-600">
                    {row.category}
                  </span>
                  <span className="rounded bg-sky-50 px-1.5 py-0.5 text-[10px] font-semibold text-sky-700">
                    {row.source}
                  </span>
                  {row.status != null && (
                    <span
                      className={`rounded px-1.5 py-0.5 font-mono text-[10px] font-bold tabular-nums ${statusBadge(row.status)}`}
                    >
                      {row.status}
                    </span>
                  )}
                  <span className="min-w-0 truncate font-mono font-semibold text-stone-800">
                    {row.method ? `${row.method} ` : ''}
                    {row.path ?? row.message ?? '—'}
                  </span>
                  <span className="ml-auto flex items-center gap-1.5">
                    {row.duration_ms != null && (
                      <span
                        className={`font-mono font-semibold tabular-nums ${
                          row.duration_ms >= 1000
                            ? 'text-red-600'
                            : row.duration_ms >= 400
                              ? 'text-amber-600'
                              : 'text-stone-400'
                        }`}
                      >
                        {row.duration_ms}ms
                      </span>
                    )}
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation()
                        void openTrace(row.request_id)
                      }}
                      title={t('admin.logs.traceTitle')}
                      className="cursor-pointer rounded bg-stone-100 px-1.5 py-0.5 font-mono text-[10px] text-stone-600 hover:bg-orange-100 hover:text-orange-700"
                    >
                      {row.request_id.slice(0, 14)}
                    </button>
                  </span>
                </div>

                {row.message && row.message !== 'ok' && (
                  <div className="mt-1 truncate text-xs text-stone-600">{row.message}</div>
                )}

                {expanded && (
                  <div className="mt-2.5 space-y-1.5 border-t border-stone-100 pt-2 text-[11px] text-stone-600">
                    <div className="flex flex-wrap gap-x-4 gap-y-1 font-mono text-[10px] text-stone-500">
                      <span>reqId: {row.request_id}</span>
                      {row.cf_ray && <span>cf-ray: {row.cf_ray}</span>}
                      {row.ip_hash && <span>ipHash: {row.ip_hash}</span>}
                      {row.user_id && <span>uid: {row.user_id}</span>}
                      <span>at: {new Date(row.created_at).toLocaleString()}</span>
                    </div>
                    {row.user_agent && (
                      <div className="break-all font-mono text-[10px] text-stone-400">
                        UA: {row.user_agent}
                      </div>
                    )}
                    {row.meta != null && (
                      <pre className="overflow-x-auto rounded-xl bg-stone-50 p-2.5 font-mono text-[10px] text-stone-700">
                        {JSON.stringify(row.meta, null, 2)}
                      </pre>
                    )}
                  </div>
                )}
              </li>
            )
          })}
        </ul>
      )}
    </section>
  )
}
