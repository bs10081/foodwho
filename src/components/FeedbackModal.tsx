import { useEffect, useState, type FormEvent } from 'react'
import { createPortal } from 'react-dom'
import { useLocation } from 'react-router'
import { useTranslation } from 'react-i18next'

import { api, ApiError } from '../lib/api.ts'
import { APP_VERSION_LABEL } from '../lib/changelog.ts'
import { tgHapticNotify, tgHapticSelection } from '../lib/telegram.ts'
import { IconCheckCircle, IconSend, IconSparkles, IconX } from './Icons.tsx'

export type FeedbackCategory = 'bug' | 'feature' | 'ux' | 'other'
export type FeedbackVisibility = 'private' | 'public'

type OpenPayload = {
  category?: FeedbackCategory
  visibility?: FeedbackVisibility
  onSubmitted?: () => void
}

const FEEDBACK_EVENT = 'foodwho:open-feedback'
let pendingOnSubmitted: (() => void) | null = null

export function openFeedbackModal(opts: OpenPayload = {}): void {
  pendingOnSubmitted = opts.onSubmitted ?? null
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(FEEDBACK_EVENT, { detail: opts }))
  }
}

export function FeedbackModal({ signedIn }: { signedIn: boolean }) {
  const { i18n } = useTranslation('common')
  const { pathname } = useLocation()
  const isEn = i18n.language === 'en'

  const [open, setOpen] = useState(false)
  const [category, setCategory] = useState<FeedbackCategory>('feature')
  const [visibility, setVisibility] = useState<FeedbackVisibility>('private')
  const [title, setTitle] = useState('')
  const [body, setBody] = useState('')
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState(false)
  const [errMsg, setErrMsg] = useState<string | null>(null)

  useEffect(() => {
    const onOpen = (e: Event) => {
      const detail = (e as CustomEvent<OpenPayload>).detail ?? {}
      setCategory(detail.category ?? 'feature')
      setVisibility(signedIn && detail.visibility === 'public' ? 'public' : 'private')
      setTitle('')
      setBody('')
      setDone(false)
      setErrMsg(null)
      setOpen(true)
    }
    window.addEventListener(FEEDBACK_EVENT, onOpen)
    return () => window.removeEventListener(FEEDBACK_EVENT, onOpen)
  }, [signedIn])

  useEffect(() => {
    if (!open) return
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false)
    }
    window.addEventListener('keydown', onEsc)
    return () => window.removeEventListener('keydown', onEsc)
  }, [open])

  if (!open) return null

  const categories: { id: FeedbackCategory; emoji: string; label: string }[] = [
    { id: 'bug', emoji: '🐛', label: isEn ? 'Bug' : '遇到問題' },
    { id: 'feature', emoji: '✨', label: isEn ? 'Idea' : '功能許願' },
    { id: 'ux', emoji: '🎨', label: isEn ? 'UI / UX' : '介面建議' },
    { id: 'other', emoji: '💬', label: isEn ? 'Other' : '其他' },
  ]

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (body.trim().length < 2) return
    setBusy(true)
    setErrMsg(null)
    try {
      await api('/api/feedback', {
        method: 'POST',
        body: {
          category,
          visibility: signedIn ? visibility : 'private',
          title: title.trim() || null,
          body: body.trim(),
          pagePath: pathname,
          appVersion: APP_VERSION_LABEL,
        },
      })
      tgHapticNotify('success')
      setDone(true)
      pendingOnSubmitted?.()
      pendingOnSubmitted = null
    } catch (err) {
      tgHapticNotify('error')
      if (err instanceof ApiError && err.code === 'rate_limited') {
        setErrMsg(isEn ? 'Too many submissions today. Please try tomorrow.' : '今天送出次數已達上限，請明天再試。')
      } else {
        setErrMsg(isEn ? 'Failed to send. Please try again.' : '送出失敗，請稍後再試。')
      }
    } finally {
      setBusy(false)
    }
  }

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label={isEn ? 'Send feedback' : '意見回饋與許願'}
      className="fixed inset-0 z-[72] flex items-end justify-center bg-stone-950/55 p-3 backdrop-blur-xs sm:items-center"
      onClick={() => setOpen(false)}
    >
      <div
        className="animate-fw-pop w-full max-w-md overflow-hidden rounded-3xl border border-stone-200/90 bg-white shadow-2xl dark:border-stone-700 dark:bg-stone-900"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-stone-100 bg-gradient-to-r from-orange-50/80 via-amber-50/40 to-white px-5 py-3.5 dark:border-stone-800 dark:from-orange-500/15 dark:via-amber-500/5 dark:to-stone-900">
          <div className="flex items-center gap-2">
            <IconSparkles size={16} className="text-orange-600" />
            <h2 className="text-sm font-extrabold text-stone-900 dark:text-stone-50">
              {isEn ? 'Feedback & Wishlist' : '意見回饋／功能許願'}
            </h2>
          </div>
          <button
            type="button"
            onClick={() => setOpen(false)}
            className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-full text-stone-400 hover:bg-stone-100 hover:text-stone-700 dark:hover:bg-stone-800"
            aria-label="Close"
          >
            <IconX size={15} />
          </button>
        </div>

        {done ? (
          <div className="px-6 py-8 text-center animate-fw-pop">
            <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-emerald-100 text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-300">
              <IconCheckCircle size={26} />
            </div>
            <h3 className="mt-3 text-base font-extrabold text-stone-900 dark:text-stone-50">
              {isEn ? 'Thanks! We got your note.' : '收到囉！非常感謝你的回饋'}
            </h3>
            <p className="mt-1 text-xs leading-relaxed text-stone-500 dark:text-stone-300">
              {visibility === 'public'
                ? isEn
                  ? 'Your wish is now live in the Campus Wishlist so others can upvote it!'
                  : '你的許願已公開到「校園許願池」，其他同學也能一起 +1 投票！'
                : isEn
                  ? 'Our developer has been notified and will follow up once resolved.'
                  : '開發者已收到通知，處理完成後會透過站內通知與 Telegram 告訴你！'}
            </p>
            <button
              type="button"
              onClick={() => setOpen(false)}
              className="mt-5 cursor-pointer rounded-2xl bg-orange-600 px-5 py-2 text-xs font-bold text-white shadow-xs hover:bg-orange-700"
            >
              {isEn ? 'Done' : '完成'}
            </button>
          </div>
        ) : (
          <form onSubmit={submit} className="space-y-3.5 p-5">
            {/* Category selector */}
            <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-4">
              {categories.map((c) => (
                <button
                  key={c.id}
                  type="button"
                  onClick={() => {
                    tgHapticSelection()
                    setCategory(c.id)
                  }}
                  className={`flex cursor-pointer items-center justify-center gap-1 rounded-xl border px-2 py-2 text-xs font-bold transition ${
                    category === c.id
                      ? 'border-orange-400 bg-orange-50 text-orange-800 shadow-2xs dark:border-orange-500/60 dark:bg-orange-500/20 dark:text-orange-200'
                      : 'border-stone-200 bg-stone-50/70 text-stone-600 hover:bg-stone-100 dark:border-stone-700 dark:bg-stone-800/70 dark:text-stone-300'
                  }`}
                >
                  <span>{c.emoji}</span>
                  <span>{c.label}</span>
                </button>
              ))}
            </div>

            {/* Public Wishlist vs Private toggle (signed-in only) */}
            {signedIn && (
              <div className="flex items-center justify-between gap-2 rounded-xl border border-stone-200/80 bg-stone-50/70 px-3 py-2 text-xs dark:border-stone-700 dark:bg-stone-800/60">
                <span className="font-semibold text-stone-700 dark:text-stone-200">
                  {isEn ? 'Visibility' : '公開方式'}
                </span>
                <div className="inline-flex rounded-lg bg-stone-200/80 p-0.5 text-[11px] font-bold dark:bg-stone-900">
                  <button
                    type="button"
                    onClick={() => {
                      tgHapticSelection()
                      setVisibility('private')
                    }}
                    className={`cursor-pointer rounded-md px-2.5 py-1 transition ${
                      visibility === 'private'
                        ? 'bg-white text-stone-900 shadow-2xs dark:bg-stone-700 dark:text-stone-50'
                        : 'text-stone-500 dark:text-stone-400'
                    }`}
                  >
                    {isEn ? 'Private' : '私密給開發者'}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      tgHapticSelection()
                      setVisibility('public')
                    }}
                    className={`cursor-pointer rounded-md px-2.5 py-1 transition ${
                      visibility === 'public'
                        ? 'bg-white text-stone-900 shadow-2xs dark:bg-stone-700 dark:text-stone-50'
                        : 'text-stone-500 dark:text-stone-400'
                    }`}
                  >
                    {isEn ? 'Public Wishlist' : '公開到許願池'}
                  </button>
                </div>
              </div>
            )}

            {visibility === 'public' && (
              <input
                value={title}
                maxLength={80}
                onChange={(e) => setTitle(e.target.value)}
                placeholder={isEn ? 'Short title (optional)' : '一句話標題（例：希望可以收藏常買飲料品項）'}
                className="w-full rounded-xl border border-stone-300 bg-white px-3 py-2 text-xs focus:border-orange-500 focus:outline-none dark:border-stone-700 dark:bg-stone-800"
              />
            )}

            <textarea
              value={body}
              onChange={(e) => setBody(e.target.value)}
              rows={4}
              maxLength={1500}
              required
              placeholder={
                category === 'bug'
                  ? isEn
                    ? 'Tell us what went wrong and what you tapped...'
                    : '告訴我們哪裡怪怪的、剛剛點了什麼按鈕…（會自動附上目前頁面與版本號）'
                  : isEn
                    ? 'Share your idea or suggestion...'
                    : '說說你希望新增什麼功能，或哪裡覺得不好用…'
              }
              className="w-full resize-none rounded-xl border border-stone-300 bg-white px-3 py-2.5 text-xs leading-relaxed focus:border-orange-500 focus:outline-none dark:border-stone-700 dark:bg-stone-800"
            />

            <div className="flex items-center justify-between text-[11px] text-stone-400">
              <span>
                {isEn ? 'Context:' : '自動附帶：'} {pathname} · {APP_VERSION_LABEL}
              </span>
              <span className="tabular-nums">{body.length}/1500</span>
            </div>

            {errMsg && (
              <p role="alert" className="text-xs font-semibold text-red-600">
                {errMsg}
              </p>
            )}

            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setOpen(false)}
                className="cursor-pointer rounded-xl border border-stone-200 px-3.5 py-2 text-xs font-semibold text-stone-600 hover:bg-stone-50 dark:border-stone-700 dark:text-stone-300"
              >
                {isEn ? 'Cancel' : '取消'}
              </button>
              <button
                type="submit"
                disabled={busy || body.trim().length < 2}
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl bg-gradient-to-r from-orange-600 to-orange-500 px-4 py-2 text-xs font-bold text-white shadow-xs hover:from-orange-700 hover:to-orange-600 disabled:opacity-50"
              >
                <IconSend size={13} />
                {busy
                  ? isEn
                    ? 'Sending...'
                    : '送出中…'
                  : isEn
                    ? 'Send feedback'
                    : '送出回饋'}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>,
    document.body,
  )
}
