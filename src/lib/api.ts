import { getTelegramSessionToken, isTelegramMiniApp } from './telegram.ts'
import { trackLastRequestId } from './telemetry.ts'

export async function api<T = unknown>(
  path: string,
  opts: { method?: string; body?: unknown } = {},
): Promise<T> {
  const headers: Record<string, string> = {}
  if (opts.body !== undefined) headers['content-type'] = 'application/json'
  if (isTelegramMiniApp()) headers['x-foodwho-client'] = 'tg-miniapp'
  const tgToken = getTelegramSessionToken()
  if (tgToken) headers['authorization'] = `Bearer ${tgToken}`

  const res = await fetch(path, {
    method: opts.method ?? 'GET',
    credentials: 'include',
    headers: Object.keys(headers).length > 0 ? headers : undefined,
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
  })
  const reqId = res.headers.get('x-request-id')
  trackLastRequestId(reqId)
  if (!res.ok) {
    const text = await res.text().catch(() => '')
    throw new ApiError(res.status, text, reqId)
  }
  return res.json() as Promise<T>
}

export class ApiError extends Error {
  status: number
  code: string | null
  requestId: string | null
  constructor(status: number, body: string, requestId: string | null = null) {
    super(`HTTP ${status}: ${body}`)
    this.status = status
    this.requestId = requestId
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
  paid_at?: number | null
  legacy: boolean
}

export type OrderEventRow = {
  id: string
  type: string
  actor_id: string | null
  actor_name?: string | null
  at: number
  data: {
    meal_price_actual?: number
    detail?: string
    eta_at?: number
    pickup_location?: string
    batch?: boolean
    actor_role?: string
    changes?: Record<string, [unknown, unknown]>
  } | null
}

export type OrderLatestDetail = {
  detail: string | null
  eta_at: number | null
  pickup_location: string | null
  at: number
  actor_name: string | null
}

export type OrderMyReview = {
  id: string
  score: number
  tags: string[]
  comment: string | null
  created_at: number
  editable: boolean
}

export type OrderCounterpartyReview = {
  id: string
  score: number
  tags: string[]
  comment: string | null
  created_at: number
  rater_name: string
}

export type OrderRow = {
  role: 'buyer' | 'runner'
  order: OrderView
  post: {
    id: string | null
    kind: 'request' | 'offer'
    body: string
    status: string
    cutoff_at?: number | null
    pickup_at?: number | null
    is_author?: boolean
    store_name: string | null
    author_name: string
    runner_name: string
    buyer_name: string
    counterparty_id?: string
    counterparty_avatar_url?: string | null
    pickup_point_name: string | null
  }
  next_actions: string[]
  latest_detail?: OrderLatestDetail | null
  my_review?: OrderMyReview | null
  counterparty_review?: OrderCounterpartyReview | null
  unread_messages?: number
  events: OrderEventRow[]
}

export type UserReputation = {
  userId?: string
  userName: string | null
  avatarUrl?: string | null
  bio?: string | null
  schoolName: string | null
  reviewCount: number
  avgScore: number | null
  completedAsRunner: number
  completedAsBuyer: number
  scoreBreakdown: Record<'1' | '2' | '3' | '4' | '5', number>
  topTags: { tag: string; count: number }[]
}

export type PublicReviewItem = {
  id: string
  score: number
  tags: string[]
  comment: string | null
  created_at: number
  rater_name: string
  ratee_role?: 'runner' | 'buyer'
}

export type OrdersMine = {
  buyer: OrderRow[]
  runner: OrderRow[]
  total_unread_messages?: number
}

export type ProfilePatch = {
  name?: string
  lang?: 'zh-TW' | 'en'
  notifyEmail?: boolean
  defaultArea?: string | null
  autoTranslate?: boolean
  bio?: string | null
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
