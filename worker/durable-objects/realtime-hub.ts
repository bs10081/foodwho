import { DurableObject } from 'cloudflare:workers'

/**
 * R3 realtime hub (Phase 3): a singleton Durable Object that fans out
 * "something changed" signals to connected browser clients over Hibernation
 * WebSockets. It holds NO business state — D1 stays the source of truth, and
 * every client re-fetches over HTTP (with its own session) after a signal, so
 * privacy/auth are enforced by the existing routes, not here. This mirrors
 * FeedChannel's "scheduler/recovery only, state lives in D1" philosophy.
 *
 * Routes trigger broadcasts via DO RPC after a committed write
 * (`env.REALTIME.get('hub').broadcast(...)`), fire-and-forget: a failed
 * broadcast only logs — clients still have the polling heartbeat as fallback.
 *
 * v1 broadcasts to ALL connected sockets (no per-user targeting): the signals
 * carry ids (post/order/request), which are not sensitive — the client still
 * needs a session to fetch the actual data. Per-user targeting can come later.
 */

export type RealtimeEvent = {
  /** What kind of thing changed. */
  scope: 'feed' | 'post' | 'order' | 'private_request' | 'message'
  /** The id of the affected entity (post/order/request/conversation). */
  id?: string
  /** Free-form hint for clients/logs (e.g. 'joined', 'settled', 'new'). */
  reason?: string
}

const HUB_NAME = 'hub'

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
  constructor(state: DurableObjectState, env: Env) {
    super(state, env)
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url)

    // Client WebSocket upgrade (Hibernation: accept and let the runtime
    // manage the socket; no manual keep-alive needed).
    if (request.headers.get('Upgrade')?.toLowerCase() === 'websocket') {
      const pair = new WebSocketPair()
      const [client, server] = Object.values(pair)
      this.ctx.acceptWebSocket(server)
      return new Response(null, { status: 101, webSocket: client })
    }

    // Ops/test helper: how many sockets are connected.
    if (url.pathname === '/connected') {
      return Response.json({ count: this.ctx.getWebSockets().length })
    }

    return new Response(null, { status: 426 })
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
