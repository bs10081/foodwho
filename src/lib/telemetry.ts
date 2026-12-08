import { isTelegramMiniApp } from './telegram.ts'

let lastRequestId: string | null = null
let initialized = false
const recentSent: number[] = []
const MAX_PER_MINUTE = 6

export function trackLastRequestId(id: string | null): void {
  if (id) lastRequestId = id
}

export function getLastRequestId(): string | null {
  return lastRequestId
}

export function reportClientEvent(input: {
  level?: 'error' | 'warn' | 'info'
  message: string
  stack?: string
  meta?: Record<string, unknown>
}): void {
  if (typeof window === 'undefined') return
  const now = Date.now()
  while (recentSent.length > 0 && now - recentSent[0] > 60_000) recentSent.shift()
  if (recentSent.length >= MAX_PER_MINUTE) return
  recentSent.push(now)

  const payload = JSON.stringify({
    level: input.level ?? 'error',
    message: input.message.slice(0, 300),
    route: `${window.location.pathname}${window.location.search}`.slice(0, 180),
    lastRequestId: lastRequestId ?? undefined,
    stack: input.stack?.slice(0, 800),
    meta: {
      ...(input.meta ?? {}),
      tg: isTelegramMiniApp(),
      vp: `${window.innerWidth}x${window.innerHeight}`,
    },
  })

  const headers: Record<string, string> = { 'content-type': 'application/json' }
  if (isTelegramMiniApp()) headers['x-foodwho-client'] = 'tg-miniapp'

  try {
    void fetch('/api/client-logs', {
      method: 'POST',
      credentials: 'include',
      headers,
      body: payload,
      keepalive: true,
    }).catch(() => {
      /* never cascade errors from telemetry */
    })
  } catch {
    /* ignore */
  }
}

export function initClientTelemetry(): void {
  if (initialized || typeof window === 'undefined') return
  initialized = true

  window.addEventListener('error', (ev) => {
    const msg = ev.message || (ev.error instanceof Error ? ev.error.message : 'window_error')
    // Ignore benign ResizeObserver loop notices
    if (/ResizeObserver loop/i.test(msg)) return
    const stack = ev.error instanceof Error ? ev.error.stack : undefined
    reportClientEvent({
      level: 'error',
      message: msg,
      stack,
      meta: {
        kind: 'window_error',
        filename: ev.filename ? ev.filename.split('/').slice(-2).join('/') : undefined,
        line: ev.lineno || undefined,
      },
    })
  })

  window.addEventListener('unhandledrejection', (ev) => {
    const reason = ev.reason
    const msg =
      reason instanceof Error
        ? `${reason.name}: ${reason.message}`
        : typeof reason === 'string'
          ? reason
          : 'unhandled_rejection'
    const stack = reason instanceof Error ? reason.stack : undefined
    reportClientEvent({
      level: 'error',
      message: msg,
      stack,
      meta: { kind: 'unhandled_rejection' },
    })
  })
}
