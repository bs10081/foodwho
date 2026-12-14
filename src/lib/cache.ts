import { useCallback, useEffect, useSyncExternalStore } from 'react'
import { api, type OrdersMine, type PickupPoint } from './api.ts'
import type { FeedPost, PostDetail } from './feed-types.ts'
import { useSession } from './auth-client.ts'

/**
 * Lightweight Stale-While-Revalidate (SWR) client cache + in-flight request
 * deduplication. Built on useSyncExternalStore so switching tabs/filters
 * paints cached data in 0ms while refreshing silently in the background,
 * with zero cascading setState-in-effect warnings.
 */

type CacheEntry<T = unknown> = {
  data: T | undefined
  error: unknown
  updatedAt: number
  status: 'idle' | 'loading' | 'ready' | 'error'
}

const EMPTY_ENTRY: CacheEntry<undefined> = {
  data: undefined,
  error: null,
  updatedAt: 0,
  status: 'idle',
}

const store = new Map<string, CacheEntry>()
const lastGoodByPrefix = new Map<string, unknown>()
const inFlight = new Map<string, Promise<unknown>>()
const listeners = new Map<string, Set<() => void>>()
const fetchers = new Map<string, () => Promise<unknown>>()

function emit(key: string) {
  const set = listeners.get(key)
  if (!set) return
  for (const fn of set) fn()
}

function subscribe(key: string, listener: () => void) {
  let set = listeners.get(key)
  if (!set) {
    set = new Set()
    listeners.set(key, set)
  }
  set.add(listener)
  return () => {
    set?.delete(listener)
    if (set?.size === 0) listeners.delete(key)
  }
}

export function getCached<T>(key: string): CacheEntry<T> {
  return (store.get(key) as CacheEntry<T> | undefined) ?? (EMPTY_ENTRY as CacheEntry<T>)
}

/** Seed cache immediately (e.g. from SSR bootstrap JSON or optimistic updates). */
export function primeCache<T>(key: string, data: T, updatedAt = Date.now()) {
  store.set(key, { data, error: null, updatedAt, status: 'ready' })
  emit(key)
}

/** Optimistically update an existing cache entry in 0ms; returns a rollback closure. */
export function mutateCache<T>(key: string, updater: (prev: T) => T): () => void {
  const prev = store.get(key) as CacheEntry<T> | undefined
  if (!prev || prev.data === undefined) return () => {}
  store.set(key, { ...prev, data: updater(prev.data), updatedAt: Date.now() })
  emit(key)
  return () => {
    store.set(key, prev)
    emit(key)
  }
}

/**
 * Instant 0ms feed -> /p/:id transition: seed a skeleton-free PostDetail from
 * the FeedPost already on screen so PostPage paints immediately while the full
 * detail (orders/comments/images) refreshes in the background.
 */
export function primePostFromFeed(post: FeedPost, lang?: string) {
  const qs = lang ? `?lang=${encodeURIComponent(lang)}` : ''
  const key = `/api/posts/${post.id}${qs}`
  const existing = store.get(key)
  if (existing?.status === 'ready' && existing.data) return
  const seeded: PostDetail = {
    post: { ...post, store_id: null, pickup_point_id: null },
    structured: null,
    menu: [],
    menu_images: [],
    responses: [],
    claim: null,
    author_reputation: post.author_reputation,
  }
  // updatedAt=0 forces immediate background revalidation while painting synchronously!
  primeCache(key, seeded, 0)
}

/** Deduplicated fetch that updates the SWR store and notifies subscribers. */
export function fetchIntoCache<T>(
  key: string,
  fetcher: () => Promise<T>,
  opts?: { force?: boolean; ttlMs?: number },
): Promise<T> {
  fetchers.set(key, fetcher)
  const prev = store.get(key) as CacheEntry<T> | undefined
  const ttl = opts?.ttlMs ?? 15_000
  if (!opts?.force && prev?.status === 'ready' && Date.now() - prev.updatedAt < ttl) {
    return Promise.resolve(prev.data as T)
  }
  const existing = inFlight.get(key) as Promise<T> | undefined
  if (existing) return existing

  if (!prev || prev.status === 'idle' || prev.status === 'error') {
    store.set(key, {
      data: prev?.data,
      error: null,
      updatedAt: prev?.updatedAt ?? 0,
      status: prev?.data !== undefined ? 'ready' : 'loading',
    })
    emit(key)
  }

  const p = fetcher()
    .then((data) => {
      store.set(key, { data, error: null, updatedAt: Date.now(), status: 'ready' })
      emit(key)
      return data
    })
    .catch((err) => {
      const cur = store.get(key) as CacheEntry<T> | undefined
      store.set(key, {
        data: cur?.data,
        error: err,
        updatedAt: cur?.updatedAt ?? 0,
        status: cur?.data !== undefined ? 'ready' : 'error',
      })
      emit(key)
      throw err
    })
    .finally(() => {
      inFlight.delete(key)
    })

  inFlight.set(key, p)
  return p
}

/** Invalidate keys by prefix; active subscribers automatically revalidate. */
export function invalidateCache(prefix: string) {
  for (const [key, entry] of store.entries()) {
    if (key.startsWith(prefix)) {
      store.set(key, { ...entry, updatedAt: 0 })
      const f = fetchers.get(key)
      if (f && (listeners.get(key)?.size ?? 0) > 0) {
        void fetchIntoCache(key, f, { force: true }).catch(() => {})
      }
    }
  }
}

export function clearUserCache() {
  for (const key of Array.from(store.keys())) {
    if (
      key.startsWith('/api/me') ||
      key.startsWith('/api/orders') ||
      key.startsWith('/api/notifications') ||
      key.startsWith('/api/pickup-points') ||
      key.startsWith('/api/private-requests')
    ) {
      store.delete(key)
      emit(key)
    }
  }
}

export function useCachedQuery<T>(
  key: string | null,
  fetcher: () => Promise<T>,
  opts?: { ttlMs?: number; pollMs?: number; keepPreviousPrefix?: string },
) {
  const ttlMs = opts?.ttlMs ?? 15_000
  const pollMs = opts?.pollMs ?? 0
  const keepPrefix = opts?.keepPreviousPrefix

  const snap = useSyncExternalStore(
    useCallback(
      (cb) => (key ? subscribe(key, cb) : () => {}),
      [key],
    ),
    () => (key ? getCached<T>(key) : (EMPTY_ENTRY as CacheEntry<T>)),
  )

  useEffect(() => {
    if (!key) return
    void fetchIntoCache(key, fetcher, { ttlMs })
      .then((val) => {
        if (keepPrefix) lastGoodByPrefix.set(keepPrefix, val)
      })
      .catch(() => {})
    if (pollMs > 0) {
      const id = setInterval(() => {
        void fetchIntoCache(key, fetcher, { force: true })
          .then((val) => {
            if (keepPrefix) lastGoodByPrefix.set(keepPrefix, val)
          })
          .catch(() => {})
      }, pollMs)
      return () => clearInterval(id)
    }
  }, [key, fetcher, ttlMs, pollMs, keepPrefix])

  const refresh = useCallback(async () => {
    if (!key) return
    try {
      const val = await fetchIntoCache(key, fetcher, { force: true })
      if (keepPrefix) lastGoodByPrefix.set(keepPrefix, val)
    } catch {
      /* error captured in store */
    }
  }, [key, fetcher, keepPrefix])

  const fallback =
    snap.data === undefined && keepPrefix
      ? (lastGoodByPrefix.get(keepPrefix) as T | undefined)
      : undefined
  const data = snap.data ?? fallback
  const status = key
    ? snap.status === 'idle'
      ? fallback !== undefined
        ? 'ready'
        : 'loading'
      : snap.status === 'loading' && fallback !== undefined
        ? 'ready'
        : snap.status
    : 'idle'

  return {
    data,
    error: snap.error,
    status,
    isFallback: snap.data === undefined && fallback !== undefined,
    updatedAt: snap.updatedAt || null,
    refresh,
  }
}

// ---------- Shared domain hooks (deduplicated across the whole app) ----------

export type MeData = {
  user: {
    id: string
    name: string
    email: string
    labId?: string | null
    lang?: string
    notifyEmail?: boolean
    avatarUrl?: string | null
    bio?: string | null
  }
  isAdmin: boolean
  prefs: {
    defaultArea: string | null
    termsAcceptedAt: number | null
    termsAccepted: boolean
    autoTranslate?: boolean
    onboardingSeenAt?: number | null
    avatarUrl?: string | null
    bio?: string | null
  }
  schools: { id: string; name: string; source: string; verifiedAt: number }[]
  telegram?: {
    linked: boolean
    username: string | null
    notifyEnabled: boolean
    groupClaimMode: 'quick' | 'confirm'
  }
}

const fetchMe = () => api<MeData>('/api/me')
const fetchSchools = () =>
  api<{ schools: { id: string; name: string }[] }>('/api/schools').then((r) => r.schools)
const fetchLabs = () =>
  api<{ labs: { id: string; name: string }[] }>('/api/labs').then((r) =>
    r.labs.filter((l) => l.id.startsWith('college-')),
  )
const fetchMyPickupPoints = () =>
  api<{ pickupPoints: PickupPoint[] }>('/api/pickup-points').then((r) =>
    r.pickupPoints.filter((p) => p.owner === 'me' && !p.archived_at),
  )

export function useMe() {
  const { data: session } = useSession()
  const key = session?.user ? `/api/me:${session.user.id}` : null
  return useCachedQuery<MeData>(key, fetchMe, { ttlMs: 60_000 })
}

export function useSchools() {
  const q = useCachedQuery('/api/schools', fetchSchools, { ttlMs: 300_000 })
  return q.data ?? []
}

export function useColleges() {
  const q = useCachedQuery('/api/labs:colleges', fetchLabs, { ttlMs: 300_000 })
  return q.data ?? []
}

export function useAreaList(school?: string | null) {
  const key = school ? `/api/posts/areas?school=${encodeURIComponent(school)}` : '/api/posts/areas'
  const q = useCachedQuery(
    key,
    () => api<{ areas: { area: string; posts: number }[] }>(key).then((r) => r.areas),
    { ttlMs: 60_000 },
  )
  return q.data ?? []
}

export function useMyPickupPoints(enabled: boolean) {
  const q = useCachedQuery(enabled ? '/api/pickup-points:mine' : null, fetchMyPickupPoints, {
    ttlMs: 60_000,
  })
  return q.data ?? []
}

// ---------- Prefetchers for instant perceived speed ----------

export function prefetchPost(postId: string, lang?: string) {
  const qs = lang ? `?lang=${encodeURIComponent(lang)}` : ''
  const key = `/api/posts/${postId}${qs}`
  void fetchIntoCache(key, () => api<PostDetail>(key), { ttlMs: 10_000 }).catch(() => {})
}

export function prefetchOrders() {
  void fetchIntoCache('/api/orders/mine', () => api<OrdersMine>('/api/orders/mine'), {
    ttlMs: 10_000,
  }).catch(() => {})
}

let prefetchedChunks = false
/** Warm lazy route bundles during browser idle time so tab switches take 0ms. */
export function prefetchSecondaryChunks() {
  if (prefetchedChunks || typeof window === 'undefined') return
  prefetchedChunks = true
  const run = () => {
    void import('../pages/Profile.tsx').catch(() => {})
    void import('../pages/Requests.tsx').catch(() => {})
    void import('../pages/Settings.tsx').catch(() => {})
    void import('../pages/Login.tsx').catch(() => {})
  }
  if ('requestIdleCallback' in window) {
    ;(window as Window & { requestIdleCallback: (cb: () => void, opts?: { timeout: number }) => void })
      .requestIdleCallback(run, { timeout: 2500 })
  } else {
    setTimeout(run, 1200)
  }
}
