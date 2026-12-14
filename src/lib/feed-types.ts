import type { AppLang } from '../i18n/index.ts'

export type PostKind = 'request' | 'offer'
export type PostStatus = 'open' | 'claimed' | 'closed' | 'cancelled' | 'expired'
export type ReactionEmoji = 'like' | 'laugh' | 'fire' | 'eyes'
export type ReactionCounts = Record<ReactionEmoji, number>

export type MenuItem = {
  name: string
  price?: number | null
  note?: string | null
}

export type MenuImage = {
  id?: string
  r2_key: string
  url: string
  mime_type: string
  width?: number | null
  height?: number | null
}

export type CommentPreview = {
  id: string
  author_name: string
  body: string
  created_at: number
}

export type PostComment = {
  id: string
  post_id: string
  author_id: string | null
  author_name: string
  author_avatar_url?: string | null
  reply_to_id: string | null
  reply_to_author_name: string | null
  body: string
  created_at: number
  is_post_author: boolean
  author_verified: boolean
  can_delete: boolean
}

export type FeedPost = {
  id: string
  kind: PostKind
  lab_id: string | null
  author_id: string | null
  author_name: string
  author_avatar_url?: string | null
  body: string
  lang: AppLang
  meet_at: number | null
  cutoff_at: number | null
  pickup_at?: number | null
  status: PostStatus
  created_at: number
  join_count: number
  help_count: number
  mine: number
  capacity?: number | null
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
  // Enriched detail-only convenience flags (never leak private IDs).
  is_author?: boolean
  viewer_helped?: boolean
  // R4 community engagement & moderation.
  comment_count?: number
  reactions?: ReactionCounts
  my_reactions?: ReactionEmoji[]
  latest_comments?: CommentPreview[]
  author_reputation?: { avgScore: number | null; reviewCount: number }
  menu_count?: number
  menu_url?: string | null
  menu_image_count?: number
  hidden_at?: number | null
}

export type PostClaim = {
  responder_id: string | null
  responder_name: string
  created_at: number
  order_id?: string | null
  order_status?: string | null
  unread_messages?: number
}

export type PostResponseRow = {
  id: string
  user_id: string | null
  kind: 'help' | 'join'
  item_text: string | null
  qty: number
  note: string | null
  price_est: number | null
  order_status?: string
  fee_amount?: number
  created_at: number
  user_name: string
  user_avatar_url?: string | null
  can_chat?: boolean
  unread_messages?: number
}

export type PostDetail = {
  post: FeedPost & { store_id: string | null; pickup_point_id?: string | null }
  claim: PostClaim | null
  responses: PostResponseRow[]
  structured:
    | {
        name: string
        qty?: number
        price?: number | null
        note?: string | null
        forName?: string | null
        paid?: boolean
      }[]
    | null
  menu?: MenuItem[]
  menu_images?: MenuImage[]
  author_reputation?: { avgScore: number | null; reviewCount: number }
}

export type OrderBuyer = {
  user_name: string
  qty: number
  note: string | null
  price_est: number | null
  paid?: boolean
  offline?: boolean
  is_me?: boolean
}

export type OrderLine = {
  item: string | null
  qty: number
  subtotal: number | null
  buyers: OrderBuyer[]
}

export type OrderSheetVisibility = 'author' | 'participant' | 'signed_in' | 'anonymous'

export type OrderSheet = {
  post_id: string
  store_name: string | null
  store_maps_uri: string | null
  status: string
  generated_at: number
  visibility?: OrderSheetVisibility
  restricted?: boolean
  others?: { people: number; qty: number } | null
  lines: OrderLine[]
  total: number | null
  partial: boolean
}

/**
 * Resolve a clickable Google Maps URL for a store:
 * prefers the backend place_id-derived URL when present, and otherwise
 * falls back to the official Google Maps Search URL using our own store name.
 */
export function storeMapsHref(
  storeMapsUri: string | null | undefined,
  storeName: string | null | undefined,
): string | null {
  if (storeMapsUri) return storeMapsUri
  const name = storeName?.trim()
  if (!name) return null
  const params = new URLSearchParams({ api: '1', query: name })
  return `https://www.google.com/maps/search/?${params.toString()}`
}
