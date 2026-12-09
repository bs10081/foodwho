import { useCallback, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { api } from '../lib/api.ts'
import { useToast } from '../lib/toast-context.ts'
import { formatRelative } from '../lib/time.ts'
import { IconRefresh, IconSend } from './Icons.tsx'

type AdminFeedbackRow = {
  id: string
  user_id: string | null
  category: 'bug' | 'feature' | 'ux' | 'other'
  visibility: 'private' | 'public'
  title: string | null
  body: string
  rating: string | null
  page_path: string | null
  app_version: string | null
  status: 'open' | 'reviewing' | 'planned' | 'done' | 'dismissed'
  admin_reply: string | null
  replied_at: number | null
  created_at: number
  author_name: string | null
  author_email: string | null
  votes: number
}

const STATUS_OPTS: { value: AdminFeedbackRow['status']; label: string }[] = [
  { value: 'open', label: '待處理' },
  { value: 'reviewing', label: '評估中' },
  { value: 'planned', label: '開發中' },
  { value: 'done', label: '已上線／已修' },
  { value: 'dismissed', label: '略過' },
]

export function AdminFeedbackPanel() {
  const { i18n } = useTranslation()
  const { toast } = useToast()
  const [items, setItems] = useState<AdminFeedbackRow[]>([])
  const [filter, setFilter] = useState<string>('all')
  const [loading, setLoading] = useState(true)
  const [replyDrafts, setReplyDrafts] = useState<Record<string, string>>({})
  const [busyId, setBusyId] = useState<string | null>(null)
  const [now] = useState(() => Date.now())

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const r = await api<{ items: AdminFeedbackRow[] }>(
        `/api/feedback/admin?status=${encodeURIComponent(filter)}`,
      )
      setItems(r.items ?? [])
    } catch {
      /* ignore */
    } finally {
      setLoading(false)
    }
  }, [filter])

  useEffect(() => {
    void load()
  }, [load])

  async function updateItem(
    id: string,
    patch: { status?: AdminFeedbackRow['status']; adminReply?: string },
  ) {
    setBusyId(id)
    try {
      await api(`/api/feedback/admin/${id}`, { method: 'PATCH', body: patch })
      toast('已更新回饋狀態')
      await load()
    } catch {
      toast('更新失敗')
    } finally {
      setBusyId(null)
    }
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap gap-1.5">
          {[{ value: 'all', label: '全部' }, ...STATUS_OPTS].map((opt) => (
            <button
              key={opt.value}
              type="button"
              onClick={() => setFilter(opt.value)}
              className={`cursor-pointer rounded-full px-3 py-1 text-xs font-bold transition ${
                filter === opt.value
                  ? 'bg-stone-900 text-white dark:bg-stone-100 dark:text-stone-900'
                  : 'border border-stone-200 bg-white text-stone-600 hover:bg-stone-50'
              }`}
            >
              {opt.label}
            </button>
          ))}
        </div>
        <button
          type="button"
          onClick={() => void load()}
          className="inline-flex cursor-pointer items-center gap-1 rounded-full border border-stone-200 bg-white px-3 py-1 text-xs font-semibold text-stone-600 hover:bg-stone-50"
        >
          <IconRefresh size={12} />
          重新整理
        </button>
      </div>

      {loading && items.length === 0 ? (
        <div className="rounded-2xl border border-stone-200 bg-white p-6 text-center text-xs text-stone-400">
          載入中…
        </div>
      ) : items.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-stone-200 bg-white p-8 text-center text-xs text-stone-400">
          目前沒有符合條件的意見回饋。
        </div>
      ) : (
        <div className="space-y-3">
          {items.map((it) => {
            const replyVal = replyDrafts[it.id] ?? it.admin_reply ?? ''
            return (
              <div
                key={it.id}
                className="rounded-2xl border border-stone-200/80 bg-white p-4 shadow-2xs space-y-2.5"
              >
                <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                  <span className="rounded-full bg-orange-50 px-2 py-0.5 font-bold text-orange-800">
                    {it.category}
                  </span>
                  <span className="rounded-full bg-stone-100 px-2 py-0.5 font-semibold text-stone-600">
                    {it.visibility === 'public' ? `公開許願 · ▲ ${it.votes}` : '私密回報'}
                  </span>
                  {it.rating && (
                    <span className="rounded-full bg-emerald-50 px-2 py-0.5 font-semibold text-emerald-700">
                      微回饋：{it.rating}
                    </span>
                  )}
                  <span className="font-semibold text-stone-700">
                    {it.author_name ?? '訪客'}
                  </span>
                  {it.page_path && (
                    <span className="font-mono text-[10px] text-stone-400">{it.page_path}</span>
                  )}
                  {it.app_version && (
                    <span className="text-stone-400">{it.app_version}</span>
                  )}
                  <span className="ml-auto text-stone-400">
                    {formatRelative(it.created_at, now, i18n.language)}
                  </span>
                </div>

                {it.title && <p className="text-sm font-bold text-stone-900">{it.title}</p>}
                <p className="whitespace-pre-wrap text-xs leading-relaxed text-stone-700">
                  {it.body}
                </p>

                <div className="flex flex-wrap items-center gap-2 border-t border-stone-100 pt-2.5">
                  <select
                    value={it.status}
                    disabled={busyId === it.id}
                    onChange={(e) =>
                      void updateItem(it.id, {
                        status: e.target.value as AdminFeedbackRow['status'],
                      })
                    }
                    className="rounded-xl border border-stone-300 bg-white px-2.5 py-1.5 text-xs font-semibold"
                  >
                    {STATUS_OPTS.map((o) => (
                      <option key={o.value} value={o.value}>
                        {o.label}
                      </option>
                    ))}
                  </select>

                  <input
                    value={replyVal}
                    onChange={(e) =>
                      setReplyDrafts((prev) => ({ ...prev, [it.id]: e.target.value }))
                    }
                    maxLength={600}
                    placeholder="輸入回覆（送出會通知提報者）"
                    className="min-w-44 flex-1 rounded-xl border border-stone-300 bg-white px-3 py-1.5 text-xs focus:border-orange-500 focus:outline-none"
                  />
                  <button
                    type="button"
                    disabled={busyId === it.id || !replyVal.trim()}
                    onClick={() => void updateItem(it.id, { adminReply: replyVal.trim() })}
                    className="inline-flex cursor-pointer items-center gap-1 rounded-xl bg-orange-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-orange-700 disabled:opacity-45"
                  >
                    <IconSend size={12} />
                    回覆並通知
                  </button>
                </div>
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
