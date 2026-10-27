import { useCallback, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { Compose } from '../components/Compose.tsx'
import { PostCard } from '../components/PostCard.tsx'
import { api, type Lab } from '../lib/api.ts'
import { useSession } from '../lib/auth-client.ts'
import type { FeedPost } from '../lib/feed-types.ts'

const POLL_MS = 45_000

export function HomePage() {
  const { t, i18n } = useTranslation('feed')
  const { data: session } = useSession()
  const me = session?.user

  const [labs, setLabs] = useState<Lab[]>([])
  const [activeLab, setActiveLab] = useState<string>(me?.labId ?? '')
  const [posts, setPosts] = useState<FeedPost[]>([])
  const [updatedAt, setUpdatedAt] = useState<number | null>(null)

  useEffect(() => {
    api<{ labs: Lab[] }>('/api/labs')
      .then((r) => {
        setLabs(r.labs)
        if (!activeLab) setActiveLab(me?.labId ?? r.labs[0]?.id ?? '')
      })
      .catch(() => setLabs([]))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const refresh = useCallback(async () => {
    if (!activeLab) return
    try {
      const r = await api<{ posts: FeedPost[] }>(
        `/api/posts/feed?lab=${activeLab}&lang=${encodeURIComponent(i18n.language)}`,
      )
      setPosts(r.posts)
      setUpdatedAt(Date.now())
    } catch {
      /* keep stale */
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeLab, i18n.language])

  useEffect(() => {
    void refresh()
    const id = setInterval(() => void refresh(), POLL_MS)
    return () => clearInterval(id)
  }, [refresh])

  if (!me) return null

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs font-semibold uppercase tracking-wide text-stone-500">
          {t('labsLabel')}
        </span>
        {labs.map((lab) => (
          <button
            key={lab.id}
            onClick={() => setActiveLab(lab.id)}
            className={
              activeLab === lab.id
                ? 'cursor-pointer rounded-full bg-stone-800 px-3 py-1 text-sm font-semibold text-white'
                : 'cursor-pointer rounded-full border border-stone-300 bg-white px-3 py-1 text-sm hover:bg-stone-100'
            }
          >
            {lab.name}
          </button>
        ))}
        <button
          onClick={() => void refresh()}
          className="ml-auto cursor-pointer text-xs text-stone-500 hover:text-stone-800"
        >
          {t('refresh')}
          {updatedAt
            ? ` · ${new Date(updatedAt).toLocaleTimeString(i18n.language === 'en' ? 'en-US' : 'zh-TW', { hour: '2-digit', minute: '2-digit' })}`
            : ''}
        </button>
      </div>

      <Compose labs={labs} defaultLabId={activeLab} onPosted={() => void refresh()} />

      {posts.length === 0 ? (
        <p className="py-10 text-center text-sm text-stone-400">{t('empty')}</p>
      ) : (
        <div className="space-y-3">
          {posts.map((p) => (
            <PostCard
              key={p.id}
              post={p}
              currentUserId={me.id}
              lang={i18n.language}
              onChanged={() => void refresh()}
            />
          ))}
        </div>
      )}
    </div>
  )
}
