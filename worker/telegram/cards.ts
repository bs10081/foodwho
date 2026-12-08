/**
 * Rich HTML card & InlineKeyboard renderers for Telegram private chats & group shares.
 *
 * Privacy invariant (matches worker/routes/share.ts):
 * - Group cards NEVER include email, user IDs, private pickup point names,
 *   or per-buyer item_text / notes / meal_price_actual.
 */

import { nextActionsFor, type OrderStatus } from '../orders/core.ts'
import { fallbackQuickReplies } from '../ai/smart-reply.ts'
import { telegramDirectLink, telegramWebAppUrl } from './auth.ts'
import type { TgInlineKeyboardButton, TgInlineKeyboardMarkup } from './bot-api.ts'
import { ACTION_TO_SHORT } from './widgets/order-widget.ts'

export const QUICK_REPLY_PRESETS = {
  'zh-TW': ['好，我馬上去拿！', '辛苦了，謝謝你！', '不好意思，晚 5 分鐘到！'],
  en: ['On my way to pick up!', 'Thanks so much!', 'Sorry, running 5 min late!'],
} as const

export type SmartReplyButtonSet = {
  token: string
  replies: string[]
  source: 'ai' | 'preset'
}

/**
 * Pack quick-reply buttons cleanly for mobile screens:
 * short replies (<= 8 chars) share a 2-button row; longer replies get full-width rows.
 */
function buildQuickReplyRows(
  replies: string[],
  makeCallback: (idx: number) => string,
  prefix = '',
): TgInlineKeyboardButton[][] {
  const rows: TgInlineKeyboardButton[][] = []
  let i = 0
  while (i < replies.length) {
    const a = replies[i]
    const b = replies[i + 1]
    if (b && a.length <= 8 && b.length <= 8) {
      rows.push([
        { text: `${prefix}${a}`, callback_data: makeCallback(i) },
        { text: `${prefix}${b}`, callback_data: makeCallback(i + 1) },
      ])
      i += 2
    } else {
      rows.push([{ text: `${prefix}${a}`, callback_data: makeCallback(i) }])
      i += 1
    }
  }
  return rows
}

export function escTgHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

const TAIPEI_OFFSET_MS = 8 * 3600_000

function fmtTaipeiClock(ms: number | null): string | null {
  if (ms == null) return null
  const d = new Date(ms + TAIPEI_OFFSET_MS)
  const hh = String(d.getUTCHours()).padStart(2, '0')
  const mm = String(d.getUTCMinutes()).padStart(2, '0')
  return `${hh}:${mm}`
}

const ORDER_STATUS_LABEL = {
  'zh-TW': {
    requested: '⏳ 待確認',
    accepted: '🤝 已接單',
    buying: '🛒 購買中',
    bought: '✅ 已買到',
    at_pickup: '📍 已抵達取貨點',
    picked_up: '🛍 已取餐',
    settled: '💰 已結清',
    cancelled: '❌ 已取消',
    expired: '⌛ 已逾期',
  },
  en: {
    requested: '⏳ Requested',
    accepted: '🤝 Accepted',
    buying: '🛒 Buying',
    bought: '✅ Bought',
    at_pickup: '📍 At pickup',
    picked_up: '🛍 Picked up',
    settled: '💰 Settled',
    cancelled: '❌ Cancelled',
    expired: '⌛ Expired',
  },
} as const

const ACTION_BTN_LABEL = {
  'zh-TW': {
    start_buying: '🛒 開始購買',
    mark_bought: '✅ 已買到（填金額）',
    arrived: '📍 抵達取貨點',
    picked_up: '🛍 我已取餐',
    settle: '💰 確認結清',
    cancel: '❌ 取消訂單',
    decline: '❌ 婉拒此單',
    runner_released: '↩ 釋出代買',
  },
  en: {
    start_buying: '🛒 Start buying',
    mark_bought: '✅ Mark bought ($)',
    arrived: '📍 At pickup',
    picked_up: '🛍 Picked up',
    settle: '💰 Settle',
    cancel: '❌ Cancel',
    decline: '❌ Decline',
    runner_released: '↩ Release',
  },
} as const

const STEP_INDEX: Record<string, number> = {
  requested: 0,
  accepted: 1,
  buying: 2,
  bought: 3,
  at_pickup: 4,
  picked_up: 4,
  settled: 5,
}

function progressBar(status: string): string {
  if (status === 'cancelled' || status === 'expired') return '▫▫▫▫▫'
  const idx = STEP_INDEX[status] ?? 0
  return '🟧'.repeat(idx) + '⬜'.repeat(Math.max(0, 5 - idx))
}

export type OrderCardInput = {
  orderId: string
  role: 'buyer' | 'runner'
  lang: string
  status: OrderStatus
  postKind: 'request' | 'offer'
  isPostAuthor: boolean
  storeOrTitle: string
  itemText: string | null
  note: string | null
  qty: number
  priceEst: number | null
  priceActual: number | null
  feeAmount: number
  counterpartyName: string
  pickupPointName: string | null
  latestNote: string | null
}

export type OrderCardViewMode = 'default' | 'price_pick' | 'quick_reply'

export function renderOrderCard(
  env: Env,
  input: OrderCardInput,
  viewMode: OrderCardViewMode = 'default',
  smartReplies?: SmartReplyButtonSet | null,
): { text: string; reply_markup: TgInlineKeyboardMarkup; nextActions: string[] } {
  const isEn = input.lang === 'en'
  const locale = isEn ? 'en' : 'zh-TW'
  const statusText = ORDER_STATUS_LABEL[locale][input.status] ?? input.status
  const roleLabel =
    input.role === 'runner' ? (isEn ? 'Runner' : '跑腿者') : isEn ? 'Buyer' : '買家'
  const cpLabel =
    input.role === 'runner' ? (isEn ? 'Buyer' : '買家') : isEn ? 'Runner' : '跑腿者'

  const lines: string[] = [
    `<b>🍱 ${escTgHtml(input.storeOrTitle)}</b>`,
    `${progressBar(input.status)}  <b>${escTgHtml(statusText)}</b>`,
    '',
    `👤 ${roleLabel} · ${cpLabel}：<b>${escTgHtml(input.counterpartyName)}</b>`,
  ]

  if (input.itemText) {
    lines.push(
      `📝 ${isEn ? 'Item' : '品項'}：${escTgHtml(input.itemText)}${input.qty > 1 ? ` ×${input.qty}` : ''}`,
    )
  }
  if (input.note) {
    lines.push(`💬 ${isEn ? 'Note' : '備註'}：${escTgHtml(input.note)}`)
  }

  const priceParts: string[] = []
  if (input.priceActual != null) {
    priceParts.push(isEn ? `Actual NT$${input.priceActual}` : `實付 NT$${input.priceActual}`)
  } else if (input.priceEst != null) {
    priceParts.push(isEn ? `Est. NT$${input.priceEst}` : `預估 NT$${input.priceEst}`)
  }
  if (input.feeAmount > 0) {
    priceParts.push(isEn ? `Fee NT$${input.feeAmount}` : `跑腿費 NT$${input.feeAmount}`)
  }
  if (priceParts.length > 0) {
    lines.push(`💵 ${priceParts.join(' · ')}`)
  }

  if (input.pickupPointName && input.status !== 'cancelled' && input.status !== 'expired') {
    lines.push(`📍 ${isEn ? 'Pickup' : '取貨點'}：${escTgHtml(input.pickupPointName)}`)
  }
  if (input.latestNote) {
    lines.push(`🔔 ${isEn ? 'Update' : '最新進度'}：<i>${escTgHtml(input.latestNote)}</i>`)
  }

  const nextActions = nextActionsFor(
    input.role,
    input.status,
    input.postKind === 'request',
    input.isPostAuthor,
    input.postKind,
  )

  const rows: TgInlineKeyboardButton[][] = []
  const terminal =
    input.status === 'settled' || input.status === 'cancelled' || input.status === 'expired'

  if (viewMode === 'price_pick' && nextActions.includes('mark_bought')) {
    lines.push('')
    lines.push(
      isEn
        ? '👇 Pick actual meal price (or tap Custom to enter in Mini App):'
        : '👇 請點選實際餐費金額（或開啟 Mini App 輸入自訂金額）：',
    )
    const candidates = new Set<number>()
    if (input.priceEst != null && input.priceEst > 0) candidates.add(input.priceEst)
    for (const p of [60, 80, 100, 120, 150, 200]) {
      if (candidates.size < 6) candidates.add(p)
    }
    const sorted = [...candidates].sort((a, b) => a - b)
    for (let i = 0; i < sorted.length; i += 3) {
      rows.push(
        sorted.slice(i, i + 3).map((amt) => ({
          text:
            amt === input.priceEst
              ? isEn
                ? `Est $${amt}`
                : `同預估 $${amt}`
              : `$${amt}`,
          callback_data: `op:${input.orderId}:${amt}`,
        })),
      )
    }
    rows.push([
      {
        text: isEn ? '✏️ Custom in App' : '✏️ 自訂金額（開 App）',
        web_app: { url: telegramWebAppUrl(env, `/orders?order=${encodeURIComponent(input.orderId)}`) },
      },
      {
        text: isEn ? '← Back' : '← 返回',
        callback_data: `ov:${input.orderId}:d`,
      },
    ])
  } else if (viewMode === 'quick_reply' && !terminal) {
    lines.push('')
    lines.push(
      smartReplies?.source === 'ai'
        ? isEn
          ? '✨ AI suggested replies (or tap Type reply):'
          : '✨ AI 依對話推薦快捷回覆（或直接打字回覆）：'
        : isEn
          ? '💬 Tap a quick reply to send to counterparty:'
          : '💬 點選一句快捷回覆直接傳給對方：',
    )
    if (smartReplies && smartReplies.replies.length > 0) {
      const prefix = smartReplies.source === 'ai' ? '✨ ' : ''
      rows.push(
        ...buildQuickReplyRows(
          smartReplies.replies,
          (idx) => `sr:${smartReplies.token}:${idx}`,
          prefix,
        ),
      )
    } else {
      const rolePresets = fallbackQuickReplies(input.role, input.status, locale)
      rows.push(...buildQuickReplyRows(rolePresets, (idx) => `qr:${input.orderId}:${idx}`))
    }
    rows.push([
      {
        text: isEn ? '✏️ Type reply' : '✏️ 直接打字回覆',
        callback_data: `fr:${input.orderId}`,
      },
      {
        text: isEn ? '💬 Full chat' : '💬 開啟對話窗',
        web_app: { url: telegramWebAppUrl(env, `/orders?chat=${encodeURIComponent(input.orderId)}`) },
      },
    ])
    rows.push([
      {
        text: isEn ? '← Back' : '← 返回',
        callback_data: `ov:${input.orderId}:d`,
      },
    ])
  } else {
    // Primary action buttons (2 per row)
    for (let i = 0; i < nextActions.length; i += 2) {
      rows.push(
        nextActions.slice(i, i + 2).map((act) => {
          const short = ACTION_TO_SHORT[act] ?? act
          const label =
            ACTION_BTN_LABEL[locale][act as keyof (typeof ACTION_BTN_LABEL)['zh-TW']] ?? act
          if (act === 'mark_bought') {
            return { text: label, callback_data: `ov:${input.orderId}:p` }
          }
          return { text: label, callback_data: `oa:${input.orderId}:${short}` }
        }),
      )
    }

    const bottomRow: TgInlineKeyboardButton[] = []
    if (!terminal) {
      bottomRow.push({
        text: isEn ? '💬 Quick reply' : '💬 快速回覆',
        callback_data: `ov:${input.orderId}:q`,
      })
    }
    bottomRow.push({
      text: isEn ? '📱 Open details' : '📱 開啟完整明細',
      web_app: { url: telegramWebAppUrl(env, `/orders?order=${encodeURIComponent(input.orderId)}`) },
    })
    rows.push(bottomRow)
  }

  return {
    text: lines.join('\n'),
    reply_markup: { inline_keyboard: rows },
    nextActions,
  }
}

export function renderPrivateRequestCard(
  env: Env,
  input: {
    requestId: string
    kind: 'ask_buy' | 'offer_run'
    fromName: string
    body: string
    feeOffered: number | null
    status: string
    lang: string
  },
): { text: string; reply_markup: TgInlineKeyboardMarkup } {
  const isEn = input.lang === 'en'
  const kindLabel =
    input.kind === 'ask_buy'
      ? isEn
        ? 'Private Errand Request'
        : '私人代買委託'
      : isEn
        ? 'Private Group-Run Invite'
        : '私人順路邀請'

  const statusSuffix =
    input.status === 'accepted'
      ? isEn
        ? ' · ✅ Accepted'
        : ' · ✅ 已接受'
      : input.status === 'declined'
        ? isEn
          ? ' · ❌ Declined'
          : ' · ❌ 已婉拒'
        : input.status === 'cancelled'
          ? isEn
            ? ' · ❌ Cancelled'
            : ' · ❌ 已取消'
          : ''

  const lines = [
    `<b>✉️ ${kindLabel}${statusSuffix}</b>`,
    `👤 ${isEn ? 'From' : '來自'}：<b>${escTgHtml(input.fromName)}</b>`,
    `📝 ${escTgHtml(input.body.slice(0, 220))}`,
  ]
  if (input.feeOffered != null && input.feeOffered > 0) {
    lines.push(`💰 ${isEn ? 'Errand fee' : '跑腿費'}：NT$${input.feeOffered}`)
  }

  const rows: TgInlineKeyboardButton[][] = []
  if (input.status === 'pending') {
    rows.push([
      { text: isEn ? '✅ Accept' : '✅ 接受委託', callback_data: `pr:${input.requestId}:a` },
      { text: isEn ? '❌ Decline' : '❌ 婉拒', callback_data: `pr:${input.requestId}:d` },
    ])
  }
  rows.push([
    {
      text: isEn ? '📱 View in Foodwho' : '📱 在 Foodwho 查看',
      web_app: {
        url: telegramWebAppUrl(env, `/requests?req=${encodeURIComponent(input.requestId)}&tab=inbox`),
      },
    },
  ])
  return { text: lines.join('\n'), reply_markup: { inline_keyboard: rows } }
}

export function renderChatAlertCard(
  env: Env,
  input: {
    orderId: string
    senderName: string
    preview: string
    storeOrTitle: string
    lang: string
    smartReplies?: SmartReplyButtonSet | null
    repliedText?: string | null
  },
): { text: string; reply_markup: TgInlineKeyboardMarkup } {
  const isEn = input.lang === 'en'
  const lines = [
    `<b>💬 ${escTgHtml(input.senderName)}</b>（${escTgHtml(input.storeOrTitle)}）`,
    `「${escTgHtml(input.preview.slice(0, 180))}」`,
  ]
  if (input.repliedText) {
    lines.push(
      isEn
        ? `✅ <b>Replied:</b> "${escTgHtml(input.repliedText.slice(0, 120))}"`
        : `✅ <b>已回覆：</b>「${escTgHtml(input.repliedText.slice(0, 120))}」`,
    )
  } else {
    lines.push(
      isEn
        ? '<i>↩️ Swipe-reply to this message to type directly</i>'
        : '<i>↩️ 滑動回覆這則訊息即可直接打字傳給對方</i>',
    )
  }

  const rows: TgInlineKeyboardButton[][] = []
  if (!input.repliedText && input.smartReplies && input.smartReplies.replies.length > 0) {
    const prefix = input.smartReplies.source === 'ai' ? '✨ ' : ''
    rows.push(
      ...buildQuickReplyRows(
        input.smartReplies.replies,
        (idx) => `sr:${input.smartReplies!.token}:${idx}`,
        prefix,
      ),
    )
  }

  rows.push([
    {
      text: input.repliedText
        ? isEn
          ? '✏️ Reply again'
          : '✏️ 繼續回覆'
        : isEn
          ? '✏️ Type reply'
          : '✏️ 直接打字回覆',
      callback_data: `fr:${input.orderId}`,
    },
    {
      text: isEn ? '💬 Open chat' : '💬 開啟對話窗',
      web_app: {
        url: telegramWebAppUrl(env, `/orders?chat=${encodeURIComponent(input.orderId)}`),
      },
    },
  ])

  return {
    text: lines.join('\n'),
    reply_markup: { inline_keyboard: rows },
  }
}

export type PublicPostCardData = {
  id: string
  kind: 'offer' | 'request'
  status: string
  body: string
  cutoff_at: number | null
  meet_at: number | null
  pickup_at?: number | null
  area: string | null
  pickup_point_name: string | null // PUBLIC pickup point only!
  fee_offered: number | null
  capacity: number | null
  author_name: string
  store_name: string | null
  school_name: string | null
  join_count: number
  help_count: number
  claim_name: string | null
}

const POST_STATUS_ZH: Record<string, string> = {
  open: '🟢 開放中',
  claimed: '🤝 已認領',
  closed: '🔒 已結單',
  cancelled: '❌ 已取消',
  expired: '⌛ 已截止',
}

/**
 * Group-safe live post card (for Inline Mode & savePreparedInlineMessage).
 * Supports user-selected `claimMode` ('quick' | 'confirm') for `request` posts!
 * Uses Direct Link Mini App URLs (works in ALL groups & channels).
 */
export function renderGroupPostCard(
  env: Env,
  post: PublicPostCardData,
  claimMode: 'quick' | 'confirm' = 'confirm',
): { text: string; reply_markup: TgInlineKeyboardMarkup } {
  const isOffer = post.kind === 'offer'
  const statusLabel = POST_STATUS_ZH[post.status] ?? post.status
  const kindLabel = isOffer ? '順路團' : '求代買'
  const headline = post.store_name
    ? post.store_name
    : post.body.replace(/\s+/g, ' ').slice(0, 26) + (post.body.length > 26 ? '…' : '')

  const lines: string[] = [
    `<b>🍱【${kindLabel}・${statusLabel}】${escTgHtml(headline)}</b>`,
    `👤 ${isOffer ? '開團' : '委託'}：<b>${escTgHtml(post.author_name)}</b>`,
  ]

  const cutoffClock = fmtTaipeiClock(post.cutoff_at)
  const meetClock = fmtTaipeiClock(post.meet_at)
  const pickupClock = fmtTaipeiClock(post.pickup_at ?? null)
  if (cutoffClock || meetClock || pickupClock) {
    const bits: string[] = []
    if (cutoffClock) bits.push(`截止 ${cutoffClock}`)
    if (meetClock) bits.push(`預計購買 ${meetClock}`)
    if (pickupClock) bits.push(`預計取單 ${pickupClock}`)
    lines.push(`⏰ ${bits.join(' · ')}`)
  }

  const loc = [post.pickup_point_name, post.area, post.school_name].filter(Boolean)
  if (loc.length > 0) lines.push(`📍 ${escTgHtml(loc.join(' · '))}`)

  if (isOffer) {
    const cap =
      post.capacity != null
        ? `已點 <b>${post.join_count}/${post.capacity}</b> 人`
        : `已有 <b>${post.join_count}</b> 人 +1`
    lines.push(`👥 ${cap}`)
    if (post.fee_offered != null) lines.push(`💰 跑腿費：<b>NT$${post.fee_offered}</b>`)
  } else {
    if (post.fee_offered != null) lines.push(`💰 跑腿費：<b>NT$${post.fee_offered}</b>`)
    if (post.status === 'claimed' && post.claim_name) {
      lines.push(`✅ 已由 <b>${escTgHtml(post.claim_name)}</b> 認領幫買`)
    } else if (post.help_count > 0) {
      lines.push(`🙋 已有 ${post.help_count} 人表示可幫忙`)
    }
  }

  const cleanBody = post.body.replace(/\s+/g, ' ').trim()
  lines.push(`📝 ${escTgHtml(cleanBody.length > 110 ? `${cleanBody.slice(0, 109)}…` : cleanBody)}`)

  const directUrl = telegramDirectLink(env, `p_${post.id}`)
  const rows: TgInlineKeyboardButton[][] = []

  if (isOffer) {
    rows.push([
      {
        text: post.status === 'open' ? '🍱 +1 點餐 / 查看詳情' : '📄 查看團購明細',
        url: directUrl,
      },
      {
        text: '🔄 更新狀態',
        callback_data: `prfr:${post.id}`,
      },
    ])
  } else if (post.status === 'open' && claimMode === 'quick') {
    // Mode A: 1-tap quick grab directly in group chat + view details in Mini App
    rows.push([
      {
        text: '✋ 我要幫買（一鍵接單）',
        callback_data: `pclm:${post.id}`,
      },
    ])
    rows.push([
      { text: '📄 查看詳情', url: directUrl },
      { text: '🔄 更新狀態', callback_data: `prfr:${post.id}` },
    ])
  } else {
    // Mode B: Open Mini App to review details before claiming
    rows.push([
      {
        text: post.status === 'open' ? '🍱 查看詳情 / 幫買' : '📄 查看委託明細',
        url: directUrl,
      },
      {
        text: '🔄 更新狀態',
        callback_data: `prfr:${post.id}`,
      },
    ])
  }

  return { text: lines.join('\n'), reply_markup: { inline_keyboard: rows } }
}
