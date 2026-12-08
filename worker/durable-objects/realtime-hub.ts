import { DurableObject } from 'cloudflare:workers'

/**
 * R3+v0.7 realtime hub: a singleton Durable Object that fans out
 * "something changed" signals and deduplicated online presence counts to
 * connected browser clients over Hibernation WebSockets.
 *
 * It holds NO business state — D1 stays the source of truth, and every client
 * re-fetches over HTTP (with its own session) after a data signal, so
 * privacy/auth stay enforced by the existing routes.
 */

export type RealtimeEvent = {
  /** What kind of thing changed. */
  scope: 'feed' | 'post' | 'order' | 'private_request' | 'message' | 'presence'
  /** The id of the affected entity (post/order/request/conversation). */
  id?: string
  /** Free-form hint for clients/logs (e.g. 'joined', 'settled', 'new'). */
  reason?: string
  /** Deduplicated online count (present when scope === 'presence'). */
  count?: number
}

type SocketAttachment = {
  key: string
}

const HUB_NAME = 'hub'
const PRESENCE_THROTTLE_MS = 2_500

export function realtimeHubName(): string {
  return HUB_NAME
}

/**
 * Fire-and-forget broadcast helper for routes: schedule the RPC on the
 * execution context and swallow failures (clients still have the polling
 * heartbeat as fallback). Call AFTER the committed write, never inside a
 * batch that might roll back.
 */
export function broadcastRealtime(
  env: Env,
  ctx: { waitUntil(promise: Promise<unknown>): void },
  event: RealtimeEvent,
): void {
  const stub = env.REALTIME.get(env.REALTIME.idFromName(HUB_NAME))
  ctx.waitUntil(
    stub
      .broadcast(event)
      .catch((err: unknown) => console.error('[realtime] broadcast failed', String(err))),
  )
}

export class RealtimeHub extends DurableObject<Env> {
  private lastPresenceSentAt = 0
  private lastPresenceCount = -1

  constructor(state: DurableObjectState, env: Env) {
    super(state, env)
  }

  private countUniqueOnline(): number {
    const keys = new Set<string>()
    let fallbackIdx = 0
    for (const ws of this.ctx.getWebSockets()) {
      try {
        const att = ws.deserializeAttachment() as SocketAttachment | null
        if (att && typeof att.key === 'string' && att.key.length > 0) {
          keys.add(att.key)
        } else {
          keys.add(`anon:${fallbackIdx++}`)
        }
      } catch {
        keys.add(`anon:${fallbackIdx++}`)
      }
    }
    return keys.size
  }

  private maybeBroadcastPresence(force = false): void {
    const count = this.countUniqueOnline()
    const now = Date.now()
    if (!force && count === this.lastPresenceCount) return
    if (!force && now - this.lastPresenceSentAt < PRESENCE_THROTTLE_MS) return
    this.lastPresenceCount = count
    this.lastPresenceSentAt = now
    const payload = JSON.stringify({ scope: 'presence', count } satisfies RealtimeEvent)
    for (const ws of this.ctx.getWebSockets()) {
      try {
        ws.send(payload)
      } catch {
        // socket closing
      }
    }
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url)

    // Client WebSocket upgrade (Hibernation: accept and let the runtime
    // manage the socket; attachment survives hibernation).
    if (request.headers.get('Upgrade')?.toLowerCase() === 'websocket') {
      const pair = new WebSocketPair()
      const [client, server] = Object.values(pair)
      const presenceKey =
        request.headers.get('x-fw-presence')?.trim().slice(0, 80) || `s:${crypto.randomUUID()}`
      this.ctx.acceptWebSocket(server)
      try {
        server.serializeAttachment({ key: presenceKey } satisfies SocketAttachment)
      } catch {
        /* non-fatal in older runtimes */
      }

      const online = this.countUniqueOnline()
      try {
        server.send(JSON.stringify({ scope: 'presence', count: online } satisfies RealtimeEvent))
      } catch {
        /* ignore */
      }
      this.maybeBroadcastPresence(false)
      return new Response(null, { status: 101, webSocket: client })
    }

    // Ops/test helper: how many sockets & unique online users are connected.
    if (url.pathname === '/connected') {
      const sockets = this.ctx.getWebSockets().length
      return Response.json({ count: sockets, online: this.countUniqueOnline() })
    }

    return new Response(null, { status: 426 })
  }

  webSocketClose(_ws: WebSocket): void {
    this.maybeBroadcastPresence(false)
  }

  webSocketError(_ws: WebSocket): void {
    this.maybeBroadcastPresence(false)
  }

  async getPresenceCount(): Promise<{ online: number; sockets: number }> {
    const sockets = this.ctx.getWebSockets().length
    return { online: this.countUniqueOnline(), sockets }
  }

  /** Fan out a signal to every connected socket (fire-and-forget safe). */
  async broadcast(event: RealtimeEvent): Promise<{ sent: number }> {
    const data = JSON.stringify(event)
    let sent = 0
    for (const ws of this.ctx.getWebSockets()) {
      try {
        ws.send(data)
        sent++
      } catch {
        // socket already closing — skip
      }
    }
    return { sent }
  }
}
