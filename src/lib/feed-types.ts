import type { AppLang } from '../i18n/index.ts'

export type PostKind = 'request' | 'offer'
export type PostStatus = 'open' | 'claimed' | 'closed' | 'cancelled' | 'expired'

export type FeedPost = {
  id: string
  kind: PostKind
  lab_id: string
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
  store_name?: string | null
  store_maps_uri?: string | null
  body_translated?: string | null
}

export type PostDetail = {
  post: FeedPost & { store_id: string | null }
  responses: {
    id: string
    user_id: string
    kind: 'help' | 'join'
    item_text: string | null
    qty: number
    note: string | null
    created_at: number
    user_name: string
  }[]
  structured: { name: string; qty?: number; note?: string }[] | null
}
