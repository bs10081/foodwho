export async function api<T = unknown>(
  path: string,
  opts: { method?: string; body?: unknown } = {},
): Promise<T> {
  const res = await fetch(path, {
    method: opts.method ?? 'GET',
    credentials: 'include',
    headers: opts.body !== undefined ? { 'content-type': 'application/json' } : undefined,
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
  })
  if (!res.ok) {
    const text = await res.text().catch(() => '')
    throw new ApiError(res.status, text)
  }
  return res.json() as Promise<T>
}

export class ApiError extends Error {
  status: number
  code: string | null
  constructor(status: number, body: string) {
    super(`HTTP ${status}: ${body}`)
    this.status = status
    try {
      const parsed = JSON.parse(body) as { error?: string }
      this.code = typeof parsed?.error === 'string' ? parsed.error : null
    } catch {
      this.code = null
    }
  }
}

export type Lab = { id: string; name: string }

export type PickupPoint = {
  id: string
  name: string
  area: string | null
  visibility: 'private' | 'public'
  owner: 'me' | 'other'
  created_at: number
  archived_at: number | null
}

export type AreaEntry = { area: string; posts: number }

// R2 orders (GET /api/orders/mine): rows for one role view + the server's
// per-row next actions (the state machine lives server-side; the UI only
// renders what the API says is allowed).
export type OrderView = {
  id: string
  post_id: string
  buyer_id: string
  runner_id: string
  item_text: string | null
  note: string | null
  qty: number
  meal_price_est: number | null
  meal_price_actual: number | null
  fee_amount: number
  status: string
  created_at: number
  updated_at: number
  legacy: boolean
}

export type OrderEventRow = {
  id: string
  type: string
  actor_id: string | null
  at: number
  data: unknown
}

export type OrderRow = {
  role: 'buyer' | 'runner'
  order: OrderView
  post: {
    id: string
    kind: 'request' | 'offer'
    body: string
    status: string
    store_name: string | null
    author_name: string
    runner_name: string
    buyer_name: string
    pickup_point_name: string | null
  }
  next_actions: string[]
  events: OrderEventRow[]
}

export type OrdersMine = { buyer: OrderRow[]; runner: OrderRow[] }

export type ProfilePatch = {
  name?: string
  labId?: string | null
  lang?: 'zh-TW' | 'en'
  notifyEmail?: boolean
  defaultArea?: string | null
}

export type SmtpSettings = {
  configured: boolean
  host?: string
  port?: number
  secure?: boolean
  username?: string
  from?: string
  hasPassword?: boolean
}
