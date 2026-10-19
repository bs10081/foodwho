import { useState, type FormEvent } from 'react'
import { useTranslation } from 'react-i18next'

import { api, ApiError } from '../lib/api.ts'
import type { PostKind } from '../lib/feed-types.ts'

function toLocalInputValue(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
}

function defaultCutoff(): Date {
  const d = new Date()
  d.setMinutes(d.getMinutes() + 90)
  d.setSeconds(0, 0)
  return d
}

export function Compose({ onPosted }: { onPosted: () => void }) {
  const { t } = useTranslation('feed')
  const [kind, setKind] = useState<PostKind>('offer')
  const [body, setBody] = useState('')
  const [cutoffAt, setCutoffAt] = useState(() => toLocalInputValue(defaultCutoff()))
  const [meetAt, setMeetAt] = useState('')
  const [status, setStatus] = useState<'idle' | 'posting' | 'posted'>('idle')
  const [error, setError] = useState<string | null>(null)

  async function submit(e: FormEvent) {
    e.preventDefault()
    setStatus('posting')
    setError(null)
    try {
      await api('/api/posts', {
        method: 'POST',
        body: {
          kind,
          body,
          cutoffAt:
            kind === 'offer' || cutoffAt ? new Date(cutoffAt).getTime() : null,
          meetAt: meetAt ? new Date(meetAt).getTime() : null,
        },
      })
      setStatus('posted')
      setBody('')
      onPosted()
    } catch (err) {
      if (err instanceof ApiError && err.status === 429) {
        let sec = 120
        try {
          const parsed = JSON.parse(err.message.split(': ').slice(1).join(': ')) as {
            retry_after_ms?: number
          }
          if (parsed.retry_after_ms) sec = Math.ceil(parsed.retry_after_ms / 1000)
        } catch {
          /* keep default */
        }
        setError(t('compose.rateLimited', { sec }))
      } else {
        setError(t('compose.error'))
      }
      setStatus('idle')
    }
  }

  return (
    <form onSubmit={submit} className="rounded-lg border border-stone-200 bg-white p-4">
      <h2 className="text-sm font-semibold">{t('compose.title')}</h2>

      <div className="mt-3 flex gap-2">
        {(['offer', 'request'] as const).map((k) => (
          <button
            key={k}
            type="button"
            onClick={() => setKind(k)}
            className={
              kind === k
                ? 'cursor-pointer rounded-md bg-orange-600 px-3 py-1.5 text-sm font-semibold text-white'
                : 'cursor-pointer rounded-md border border-stone-300 bg-white px-3 py-1.5 text-sm hover:bg-stone-50'
            }
          >
            {t(`kind.${k}`)}
          </button>
        ))}
      </div>

      <textarea
        value={body}
        required
        minLength={5}
        maxLength={500}
        rows={3}
        onChange={(e) => setBody(e.target.value)}
        placeholder={t('compose.bodyPlaceholder')}
        className="mt-3 w-full rounded-md border border-stone-300 bg-white px-3 py-2 text-sm"
      />

      <div className="mt-3 flex flex-wrap items-center gap-4 text-sm">
        <label className="flex items-center gap-2">
          <span className="text-stone-600">{t('compose.cutoffLabel')}</span>
          <input
            type="datetime-local"
            value={cutoffAt}
            required={kind === 'offer'}
            onChange={(e) => setCutoffAt(e.target.value)}
            className="rounded-md border border-stone-300 bg-white px-2 py-1"
          />
        </label>
        <label className="flex items-center gap-2">
          <span className="text-stone-600">{t('compose.meetLabel')}</span>
          <input
            type="datetime-local"
            value={meetAt}
            onChange={(e) => setMeetAt(e.target.value)}
            className="rounded-md border border-stone-300 bg-white px-2 py-1"
          />
        </label>
        <button
          type="submit"
          disabled={status === 'posting'}
          className="ml-auto cursor-pointer rounded-md bg-orange-600 px-4 py-2 text-sm font-semibold text-white hover:bg-orange-700 disabled:opacity-50"
        >
          {t('compose.submit')}
        </button>
      </div>

      {status === 'posted' && (
        <p className="mt-2 text-sm text-emerald-700">{t('compose.posted')}</p>
      )}
      {error && <p className="mt-2 text-sm text-red-700">{error}</p>}
    </form>
  )
}
