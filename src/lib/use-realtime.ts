import { useEffect, useRef, useState } from 'react'

/**
 * Shared singleton WebSocket client for RealtimeHub DO.
 *
 * - All mounted hooks share ONE WebSocket with exponential backoff (1s → 30s).
 * - Deduplicates guest tabs via a stable client id (`cid`) so presence count
 *   reflects real active browsers/users rather than open tab count.
 * - Routes `{ scope: 'presence' }` exclusively to `useOnlineCount()` subscribers
 *   so presence ticks NEVER trigger data-refresh callbacks in feed/order hooks.
 */
export type RealtimeEvent = {
  scope: 'feed' | 'post' | 'order' | 'private_request' | 'message' | 'presence'
  id?: string
  reason?: string
  count?: number
}

type Listener = (event: RealtimeEvent) => void
type PresenceListener = (count: number) => void

const CID_KEY = 'fw:presence:cid'
const listeners = new Set<Listener>()
const presenceListeners = new Set<PresenceListener>()
let sharedWs: WebSocket | null = null
let retryMs = 1000
let retryTimer: ReturnType<typeof setTimeout> | null = null
let latestOnlineCount: number | null = null
let initialPresenceFetched = false

function getClientId(): string {
  try {
    const existing = localStorage.getItem(CID_KEY)
    if (existing && /^[a-zA-Z0-9_-]{6,48}$/.test(existing)) return existing
    const created =
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID().replace(/-/g, '').slice(0, 20)
        : Math.random().toString(36).slice(2, 18)
    localStorage.setItem(CID_KEY, created)
    return created
  } catch {
    return Math.random().toString(36).slice(2, 18)
  }
}

function realtimeUrl(): string {
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:'
  return `${proto}//${window.location.host}/api/realtime?cid=${encodeURIComponent(getClientId())}`
}

function hasAnySubscribers(): boolean {
  return listeners.size > 0 || presenceListeners.size > 0
}

function broadcastLocal(event: RealtimeEvent) {
  if (event.scope === 'presence') {
    if (typeof event.count === 'number' && Number.isFinite(event.count)) {
      latestOnlineCount = Math.max(0, Math.floor(event.count))
      for (const fn of presenceListeners) {
        try {
          fn(latestOnlineCount)
        } catch {
          /* isolate listener errors */
        }
      }
    }
    return
  }

  for (const fn of listeners) {
    try {
      fn(event)
    } catch {
      /* isolate listener errors */
    }
  }
}

function scheduleRetry() {
  if (retryTimer || !hasAnySubscribers()) return
  retryTimer = setTimeout(() => {
    retryTimer = null
    ensureConnected()
  }, retryMs)
  retryMs = Math.min(retryMs * 2, 30_000)
}

function ensureConnected() {
  if (sharedWs || !hasAnySubscribers() || typeof window === 'undefined') return
  try {
    const ws = new WebSocket(realtimeUrl())
    sharedWs = ws

    ws.onopen = () => {
      retryMs = 1000
      broadcastLocal({ scope: 'feed', reason: 'reconnect' })
    }

    ws.onmessage = (ev) => {
      try {
        const event = JSON.parse(ev.data as string) as RealtimeEvent
        broadcastLocal(event)
      } catch {
        /* ignore malformed frame */
      }
    }

    ws.onclose = () => {
      if (sharedWs === ws) sharedWs = null
      if (hasAnySubscribers()) scheduleRetry()
    }

    ws.onerror = () => {
      /* onclose follows */
    }
  } catch {
    sharedWs = null
    scheduleRetry()
  }
}

function maybeClose() {
  if (hasAnySubscribers()) return
  if (retryTimer) {
    clearTimeout(retryTimer)
    retryTimer = null
  }
  if (sharedWs) {
    sharedWs.onclose = null
    sharedWs.close()
    sharedWs = null
  }
}

export function useRealtime(onEvent: (event: RealtimeEvent) => void): void {
  const cbRef = useRef(onEvent)

  useEffect(() => {
    cbRef.current = onEvent
  }, [onEvent])

  useEffect(() => {
    const handler: Listener = (ev) => cbRef.current(ev)
    listeners.add(handler)
    ensureConnected()
    return () => {
      listeners.delete(handler)
      maybeClose()
    }
  }, [])
}

export function useOnlineCount(): number | null {
  const [count, setCount] = useState<number | null>(() => latestOnlineCount)

  useEffect(() => {
    const handler: PresenceListener = (n) => setCount(n)
    presenceListeners.add(handler)
    ensureConnected()

    if (!initialPresenceFetched && latestOnlineCount == null) {
      initialPresenceFetched = true
      void fetch('/api/realtime/presence', { credentials: 'include' })
        .then((r) => (r.ok ? (r.json() as Promise<{ online?: number }>) : null))
        .then((data) => {
          if (data && typeof data.online === 'number' && latestOnlineCount == null) {
            broadcastLocal({ scope: 'presence', count: Math.max(1, data.online) })
          }
        })
        .catch(() => {})
    }

    return () => {
      presenceListeners.delete(handler)
      maybeClose()
    }
  }, [])

  return count
}
