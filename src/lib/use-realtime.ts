import { useEffect, useRef } from 'react'

/**
 * R3 Phase 3 realtime hook: subscribe to the RealtimeHub DO over a WebSocket
 * and invoke `onEvent` whenever the server signals that something changed.
 *
 * Design (mirrors the backend): the socket carries only "something changed"
 * signals (scope + id + reason); the page re-fetches over HTTP after a signal
 * so auth/privacy stay enforced by the existing routes. Polling remains as a
 * heartbeat fallback — if the socket never connects, pages still refresh on
 * their interval. On (re)connect we fire one full refresh so the client
 * catches up on anything missed while disconnected.
 *
 * Reconnect uses exponential backoff (1s → 30s cap). The hook is safe to
 * mount unconditionally; a failed connection just means polling-only.
 */
export type RealtimeEvent = {
  scope: 'feed' | 'post' | 'order' | 'private_request'
  id?: string
  reason?: string
}

function realtimeUrl(): string {
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:'
  return `${proto}//${window.location.host}/api/realtime`
}

export function useRealtime(onEvent: (event: RealtimeEvent) => void): void {
  // Keep the latest callback without re-opening the socket on every render.
  const cbRef = useRef(onEvent)
  cbRef.current = onEvent

  useEffect(() => {
    let ws: WebSocket | null = null
    let closedByUnmount = false
    let retryMs = 1000
    let timer: ReturnType<typeof setTimeout> | null = null

    function connect() {
      if (closedByUnmount) return
      try {
        ws = new WebSocket(realtimeUrl())
      } catch {
        scheduleRetry()
        return
      }

      ws.onopen = () => {
        retryMs = 1000 // reset backoff on a successful open
        // Full refresh on (re)connect: catch up on anything missed while
        // the socket was down (or on the very first connect).
        cbRef.current({ scope: 'feed', reason: 'reconnect' })
      }

      ws.onmessage = (ev) => {
        try {
          const event = JSON.parse(ev.data as string) as RealtimeEvent
          cbRef.current(event)
        } catch {
          /* malformed frame — ignore, heartbeat polling covers us */
        }
      }

      ws.onclose = () => {
        ws = null
        if (!closedByUnmount) scheduleRetry()
      }

      ws.onerror = () => {
        // onclose usually follows; nothing extra to do here.
      }
    }

    function scheduleRetry() {
      if (closedByUnmount || timer) return
      timer = setTimeout(() => {
        timer = null
        connect()
      }, retryMs)
      retryMs = Math.min(retryMs * 2, 30_000)
    }

    connect()

    return () => {
      closedByUnmount = true
      if (timer) clearTimeout(timer)
      if (ws) {
        ws.onclose = null
        ws.close()
      }
    }
  }, [])
}
