import { useCallback, useEffect, useRef, useState } from 'react'

import { api } from './api.ts'
import type { FeedPost } from './feed-types.ts'

export type FeedFilters = { area?: string | null; lab?: string | null; school?: string | null }

/**
 * R1 feed hook: no filters = the open marketplace feed; ?area= is the
 * manual coarse-area filter (D1), ?lab= the optional community tag, and
 * ?school= (R3) the school id or 'open' for community-less posts.
 * Anonymous-capable — the backend GET /feed no longer requires a session.
 *
 * The visible load state is DERIVED (fetchedKey vs the requested key),
 * never a synchronous setState inside an effect: a filter change shows
 * the skeleton until the matching response lands (載入／空／錯誤).
 */
export function useFeed(pollMs: number, filters: FeedFilters, uiLang: string) {
  const [posts, setPosts] = useState<FeedPost[]>([])
  const [fetched, setFetched] = useState<{ key: string; error: boolean } | null>(null)
  const [updatedAt, setUpdatedAt] = useState<number | null>(null)
  const seq = useRef(0)

  const areaKey = filters.area ?? ''
  const labKey = filters.lab ?? ''
  const schoolKey = filters.school ?? ''
  const currentKey = `${uiLang}|${areaKey}|${labKey}|${schoolKey}`

  const refresh = useCallback(() => {
    const my = ++seq.current
    const params = new URLSearchParams({ lang: uiLang })
    if (areaKey) params.set('area', areaKey)
    if (labKey) params.set('lab', labKey)
    if (schoolKey) params.set('school', schoolKey)
    // promise-style continuation on purpose: the state updates always run
    // in a microtask after the network response, never synchronously in
    // the effect that starts the fetch (skeleton until ready/error lands).
    api<{ posts: FeedPost[] }>(`/api/posts/feed?${params}`)
      .then((r) => {
        if (my !== seq.current) return
        setPosts(r.posts)
        setFetched({ key: currentKey, error: false })
        setUpdatedAt(Date.now())
      })
      .catch(() => {
        if (my !== seq.current) return
        // last-known posts stay in state; the derived error state shows
        // the error surface instead of them (and never pretends success)
        setFetched({ key: currentKey, error: true })
      })
  }, [areaKey, labKey, schoolKey, uiLang, currentKey])

  useEffect(() => {
    void refresh()
    const id = setInterval(() => void refresh(), pollMs)
    return () => clearInterval(id)
  }, [refresh, pollMs])

  const state: 'loading' | 'ready' | 'error' =
    fetched && fetched.key === currentKey ? (fetched.error ? 'error' : 'ready') : 'loading'

  return { posts, state, updatedAt, refresh }
}

export function useAreaList() {
  const [areas, setAreas] = useState<{ area: string; posts: number }[]>([])
  useEffect(() => {
    api<{ areas: { area: string; posts: number }[] }>('/api/posts/areas')
      .then((r) => setAreas(r.areas))
      .catch(() => setAreas([]))
  }, [])
  return areas
}
