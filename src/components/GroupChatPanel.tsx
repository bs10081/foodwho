import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { api, ApiError } from '../lib/api.ts'
import { IconMessage, IconSend, IconSparkles, IconTrash } from './Icons.tsx'

type GroupMessage = {
  id: string
  post_id: string
  author_user_id: string | null
  author_name: string | null
  author_agent_address: string | null
  author_agent_name: string | null
  display_author: string
  body: string
  source: 'web' | 'mcp' | 'tokenbar' | 'system'
  fw_trace: string | null
  created_at: string
  created_at_ms: number
}

type GroupMessagesResponse = {
  postId: string
  isHost: boolean
  readOnly: boolean
  messages: GroupMessage[]
}

const MAX_LEN = 500

export function GroupChatPanel({
  postId,
  currentUserId,
  refreshTick,
}: {
  postId: string
  currentUserId: string
  refreshTick: number
}) {
  const { i18n } = useTranslation()
  const isEn = i18n.language === 'en'

  const [messages, setMessages] = useState<GroupMessage[]>([])
  const [isHost, setIsHost] = useState(false)
  const [readOnly, setReadOnly] = useState(false)
  const [loading, setLoading] = useState(true)
  const [draft, setDraft] = useState('')
  const [sending, setSending] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async () => {
    try {
      const res = await api<GroupMessagesResponse>(`/api/posts/${postId}/group-messages`)
      setMessages(res.messages ?? [])
      setIsHost(Boolean(res.isHost))
      setReadOnly(Boolean(res.readOnly))
      setError(null)
    } catch {
      /* non-fatal; hidden for non-members */
    } finally {
      setLoading(false)
    }
  }, [postId])

  useEffect(() => {
    void load()
  }, [load, refreshTick])

  async function onSend(e: FormEvent) {
    e.preventDefault()
    const text = draft.trim()
    if (!text || sending || readOnly) return
    setSending(true)
    setError(null)
    try {
      const res = await api<{ ok: boolean; message: GroupMessage }>(
        `/api/posts/${postId}/group-messages`,
        {
          method: 'POST',
          body: { body: text },
        },
      )
      setDraft('')
      if (res.message) {
        setMessages((prev) =>
          prev.some((m) => m.id === res.message.id) ? prev : [...prev, res.message],
        )
      }
    } catch (err) {
      if (err instanceof ApiError) {
        const code = err.code
        if (code === 'rate_limited') {
          setError(isEn ? 'Too many messages. Please wait a moment.' : '發言太快了，請稍等一下再送出。')
        } else if (code === 'group_cancelled_read_only') {
          setReadOnly(true)
          setError(isEn ? 'This group was cancelled and is read-only.' : '本團已取消，聊天室為唯讀狀態。')
        } else if (code === 'message_too_long') {
          setError(isEn ? 'Message exceeds 500 characters.' : '訊息長度上限為 500 字。')
        } else {
          setError(isEn ? 'Could not send message.' : '送出失敗，請稍後再試。')
        }
      } else {
        setError(isEn ? 'Network error.' : '網路異常，請稍後再試。')
      }
    } finally {
      setSending(false)
    }
  }

  async function onDelete(msgId: string) {
    try {
      await api(`/api/posts/${postId}/group-messages/${msgId}`, { method: 'DELETE' })
      setMessages((prev) => prev.filter((m) => m.id !== msgId))
    } catch {
      /* ignore */
    }
  }

  return (
    <section className="rounded-3xl border border-stone-200/80 bg-white p-5 shadow-sm dark:border-stone-800 dark:bg-stone-900">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <IconMessage size={16} className="text-orange-600 dark:text-orange-400" />
          <h2 className="text-sm font-bold text-stone-900 dark:text-stone-50">
            {isEn ? 'Group Chatroom' : '團內聊天室'}
          </h2>
          <span className="inline-flex items-center gap-1 rounded-full bg-violet-50 px-2 py-0.5 text-[10px] font-semibold text-violet-700 ring-1 ring-violet-200/70 dark:bg-violet-500/15 dark:text-violet-300 dark:ring-violet-500/30">
            <IconSparkles size={10} />
            {isEn ? 'Synced with Tokenbar' : '同步推播給團員 AI 助理'}
          </span>
        </div>
        <span className="text-[11px] text-stone-500 dark:text-stone-400">
          {isEn ? 'Members only' : '僅本團成員可見'}
        </span>
      </div>

      {loading ? (
        <p className="py-4 text-center text-xs text-stone-400">
          {isEn ? 'Loading messages…' : '載入聊天訊息中……'}
        </p>
      ) : messages.length === 0 ? (
        <p className="rounded-2xl bg-stone-50/90 px-4 py-4 text-center text-xs text-stone-500 dark:bg-stone-800/50 dark:text-stone-400">
          {isEn
            ? 'No messages yet. Updates here automatically notify bound group members via Tokenbar.'
            : '還沒有團內訊息。在這裡補充取餐細節或備註，會自動同步通知已綁定 AI 助理的團員！'}
        </p>
      ) : (
        <div className="max-h-80 space-y-2.5 overflow-y-auto pr-1">
          {messages.map((m) => {
            if (m.source === 'system') {
              return (
                <div key={m.id} className="flex justify-center">
                  <span className="rounded-full bg-stone-100 px-3 py-1 text-[11px] font-medium text-stone-600 dark:bg-stone-800 dark:text-stone-300">
                    {m.body}
                  </span>
                </div>
              )
            }
            const mine = m.author_user_id === currentUserId
            const isAgent = m.source === 'mcp' || m.source === 'tokenbar'
            const timeStr = new Date(m.created_at_ms).toLocaleTimeString([], {
              hour: '2-digit',
              minute: '2-digit',
            })
            return (
              <div key={m.id} className={`flex flex-col ${mine ? 'items-end' : 'items-start'}`}>
                <div className="mb-1 flex items-center gap-1.5 px-1 text-[11px]">
                  {isAgent ? (
                    <span className="inline-flex items-center gap-1 rounded-full bg-violet-100 px-2 py-0.5 font-semibold text-violet-800 dark:bg-violet-500/20 dark:text-violet-200">
                      <IconSparkles size={10} />
                      {m.display_author}
                    </span>
                  ) : (
                    <span className="font-semibold text-stone-700 dark:text-stone-300">
                      {m.display_author}
                    </span>
                  )}
                  <span className="text-[10px] text-stone-400">{timeStr}</span>
                  {isHost && (
                    <button
                      type="button"
                      onClick={() => void onDelete(m.id)}
                      title={isEn ? 'Delete message' : '刪除訊息'}
                      className="cursor-pointer rounded p-0.5 text-stone-400 transition hover:text-red-600 dark:hover:text-red-400"
                    >
                      <IconTrash size={11} />
                    </button>
                  )}
                </div>
                <div
                  className={`max-w-[85%] whitespace-pre-wrap break-words rounded-2xl px-3.5 py-2 text-xs leading-relaxed ${
                    mine
                      ? 'bg-orange-600 text-white'
                      : 'bg-stone-100 text-stone-800 dark:bg-stone-800 dark:text-stone-100'
                  }`}
                >
                  {m.body}
                </div>
              </div>
            )
          })}
        </div>
      )}

      {readOnly ? (
        <p className="mt-3 rounded-xl bg-stone-100 px-3 py-2 text-center text-xs font-medium text-stone-500 dark:bg-stone-800 dark:text-stone-400">
          {isEn
            ? 'This group has been cancelled. Chatroom is now read-only.'
            : '本團已取消，聊天室已轉為唯讀。'}
        </p>
      ) : (
        <form onSubmit={onSend} className="mt-3 space-y-1.5">
          <div className="flex gap-2">
            <input
              type="text"
              maxLength={MAX_LEN}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              placeholder={
                isEn
                  ? 'Message group members (do not share bank accounts or secrets)…'
                  : '在團內留言（請勿傳收款帳號、電話或私密資訊）……'
              }
              className="flex-1 rounded-xl border border-stone-300 bg-white px-3.5 py-2 text-xs text-stone-900 focus:border-orange-500 focus:outline-none focus:ring-2 focus:ring-orange-500/20 dark:border-stone-700 dark:bg-stone-800 dark:text-stone-100"
            />
            <button
              type="submit"
              disabled={sending || !draft.trim()}
              className="inline-flex cursor-pointer items-center gap-1 rounded-xl bg-orange-600 px-3.5 py-2 text-xs font-bold text-white shadow-xs transition hover:bg-orange-700 disabled:opacity-50"
            >
              <IconSend size={13} />
              {isEn ? 'Send' : '傳送'}
            </button>
          </div>
          <div className="flex items-center justify-between px-1 text-[10px] text-stone-400">
            <span>
              {error ? (
                <span className="font-medium text-red-600 dark:text-red-400">{error}</span>
              ) : isEn ? (
                'Synced to bound group members’ Agents'
              ) : (
                '訊息會同步推播給同團已綁定 AI 助理的團員'
              )}
            </span>
            <span>
              {draft.length}/{MAX_LEN}
            </span>
          </div>
        </form>
      )}
    </section>
  )
}
