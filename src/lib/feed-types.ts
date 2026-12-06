import type { AppLang } from '../i18n/index.ts'

export type PostKind = 'request' | 'offer'
export type PostStatus = 'open' | 'claimed' | 'closed' | 'cancelled' | 'expired'

export type FeedPost = {
  id: string
  kind: PostKind
  lab_id: string | null
  author_id: string
  author_name: string
  body: string
  lang: AppLang
  meet_at: number | null
  cutoff_at: number | null
  status: PostStatus
  created_at: number
  join_count: number
  help_count: number
  mine: number
  claim_name?: string | null
  claim_responder_id?: string | null
  area?: string | null
  pickup_point_name?: string | null
  fee_offered?: number | null
  store_name?: string | null
  store_maps_uri?: string | null
  body_translated?: string | null
  // R3: school tag (null = open marketplace post) + display name.
  school_id?: string | null
  school_name?: string | null
}

export type PostClaim = {
  responder_id: string
  responder_name: string
  created_at: number
}

export type PostDetail = {
  post: FeedPost & { store_id: string | null }
  claim: PostClaim | null
  responses: {
    id: string
    user_id: string
    kind: 'help' | 'join'
    item_text: string | null
    qty: number
    note: string | null
    price_est: number | null
    created_at: number
    user_name: string
  }[]
  structured: { name: string; qty?: number; note?: string }[] | null
}

export type OrderBuyer = {
  user_name: string
  qty: number
  note: string | null
  price_est: number | null
}

export type OrderLine = {
  item: string | null
  qty: number
  subtotal: number | null
  buyers: OrderBuyer[]
}

export type OrderSheet = {
  post_id: string
  store_name: string | null
  store_maps_uri: string | null
  status: string
  generated_at: number
  lines: OrderLine[]
  total: number | null
  partial: boolean
}
