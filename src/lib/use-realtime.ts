import { useEffect, useRef } from 'react'

/**
 * Shared singleton WebSocket client for RealtimeHub DO.
 *
 * Instead of tearing down and reconnecting a new WebSocket on every page
 * navigation, all mounted hooks subscribe to ONE shared socket with
 * exponential backoff (1s → 30s) and zero-warning React ref synchronization.
 */
export type RealtimeEvent = {
  scope: 'feed' | 'post' | 'order' | 'private_request' | 'message'
  id?: string
  reason?: string
}

type Listener = (event: RealtimeEvent) => void

const listeners = new Set<Listener>()
let sharedWs: WebSocket | null = null
let retryMs = 1000
let retryTimer: ReturnType<typeof setTimeout> | null = null

function realtimeUrl(): string {
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:'
  return `${proto}//${window.location.host}/api/realtime`
}

function broadcastLocal(event: RealtimeEvent) {
  for (const fn of listeners) {
    try {
      fn(event)
    } catch {
      /* isolate listener errors */
    }
  }
}

function scheduleRetry() {
  if (retryTimer || listeners.size === 0) return
  retryTimer = setTimeout(() => {
    retryTimer = null
    ensureConnected()
  }, retryMs)
  retryMs = Math.min(retryMs * 2, 30_000)
}

function ensureConnected() {
  if (sharedWs || listeners.size === 0 || typeof window === 'undefined') return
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
      if (listeners.size > 0) scheduleRetry()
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
  if (listeners.size > 0) return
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
