import { useCallback } from 'react'
import { api } from './api.ts'
import type { FeedPost } from './feed-types.ts'
import { useAreaList, useCachedQuery } from './cache.ts'

export type FeedFilters = { area?: string | null; lab?: string | null; school?: string | null }

/**
 * High-speed SWR feed hook with keepPreviousPrefix:
 * - Instant 0ms render from cache when switching tabs/filters
 * - Keeps previous posts painted while a brand-new filter key loads (zero blank skeleton flash!)
 * - Deduplicates concurrent requests & silently revalidates on realtime signals
 */
export function useFeed(pollMs: number, filters: FeedFilters, uiLang: string) {
  const areaKey = filters.area ?? ''
  const labKey = filters.lab ?? ''
  const schoolKey = filters.school ?? ''

  const params = new URLSearchParams({ lang: uiLang })
  if (areaKey) params.set('area', areaKey)
  if (labKey) params.set('lab', labKey)
  if (schoolKey) params.set('school', schoolKey)
  const url = `/api/posts/feed?${params}`

  const fetcher = useCallback(
    () => api<{ posts: FeedPost[] }>(url).then((r) => r.posts),
    [url],
  )

  const q = useCachedQuery<FeedPost[]>(url, fetcher, {
    ttlMs: 12_000,
    pollMs,
    keepPreviousPrefix: `feed:${uiLang}`,
  })

  const state: 'loading' | 'ready' | 'error' =
    q.status === 'error' ? 'error' : q.status === 'ready' ? 'ready' : 'loading'

  return {
    posts: q.data ?? [],
    state,
    refreshing: q.isFallback,
    updatedAt: q.updatedAt,
    refresh: q.refresh,
  }
}

export { useAreaList }
