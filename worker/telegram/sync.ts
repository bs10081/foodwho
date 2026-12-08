/**
 * Best-effort Telegram live card & Bot API 10.4 HTML Widget synchronization layer.
 *
 * Reliability contract (same as Web Push in worker/notify/service.ts):
 * - NEVER throws out to callers and NEVER blocks or weakens D1 state transitions,
 *   notify_outbox, or Resend email delivery.
 * - Supports dual-renderer via TELEGRAM_WIDGET_MODE:
 *     'off'    -> disabled
 *     'card'   -> Interactive Bot Card (editMessageText + InlineKeyboard)
 *     'auto'   -> tries Bot API 10.4 sendWidget; on INPUT_MEDIA_WIDGET_NOT_ALLOWED
 *                 caches a 6h KV cooldown and seamlessly falls back to 'card'
 *     'widget' -> forces sendWidget (for Telegram Test Server / local verification)
 */

import { nextActionsFor, type OrderStatus } from '../orders/core.ts'
import {
  getOrderSmartReplies,
  loadOrderSmartReplyContext,
  storeTelegramReplyContext,
  storeTelegramSmartReplyToken,
} from '../ai/smart-reply.ts'
import { telegramDirectLink, telegramWebAppUrl } from './auth.ts'
import {
  tgEditMessageReplyMarkup,
  tgEditMessageText,
  tgEditMessageWidgetData,
  tgSendMessage,
  tgSendWidget,
} from './bot-api.ts'
import {
  escTgHtml,
  renderChatAlertCard,
  renderGroupPostCard,
  renderOrderCard,
  renderPrivateRequestCard,
  type OrderCardInput,
  type OrderCardViewMode,
  type PublicPostCardData,
  type SmartReplyButtonSet,
} from './cards.ts'
import {
  encodeOrderWidgetState,
  ORDER_WIDGET_HTML,
} from './widgets/order-widget.ts'
import { recordLog } from '../observability/logger.ts'

const WIDGET_BLOCKED_KV_KEY = 'tg:widget:blocked'
const WIDGET_BLOCKED_TTL_SEC = 6 * 3600

export type WidgetMode = 'off' | 'card' | 'auto' | 'widget'

export function resolveWidgetMode(env: Env): WidgetMode {
  const raw = (env.TELEGRAM_WIDGET_MODE || 'auto').trim().toLowerCase()
  if (raw === 'off' || raw === 'card' || raw === 'auto' || raw === 'widget') return raw
  return 'auto'
}

export function isTelegramConfigured(env: Env): boolean {
  return Boolean(env.TELEGRAM_BOT_TOKEN?.trim())
}

async function shouldAttemptWidget(env: Env): Promise<boolean> {
  const mode = resolveWidgetMode(env)
  if (mode === 'off' || mode === 'card') return false
  if (mode === 'widget') return true
  // 'auto': check KV cooldown for INPUT_MEDIA_WIDGET_NOT_ALLOWED
  try {
    const blocked = await env.CACHE.get(WIDGET_BLOCKED_KV_KEY)
    return blocked == null
  } catch {
    return false
  }
}

async function markWidgetBlocked(env: Env): Promise<void> {
  try {
    await env.CACHE.put(WIDGET_BLOCKED_KV_KEY, '1', { expirationTtl: WIDGET_BLOCKED_TTL_SEC })
  } catch {
    /* ignore KV write errors */
  }
}

async function disableNotificationsIfBlocked(db: D1Database, userId: string): Promise<void> {
  await db
    .prepare('UPDATE telegram_links SET notify_enabled = 0, updated_at = ? WHERE user_id = ?')
    .bind(Date.now(), userId)
    .run()
    .catch(() => {})
}

type OrderSyncRow = {
  id: string
  post_id: string | null
  private_request_id: string | null
  buyer_id: string
  runner_id: string
  item_text: string | null
  note: string | null
  qty: number
  meal_price_est: number | null
  meal_price_actual: number | null
  fee_amount: number
  status: OrderStatus
  author_id: string
  post_kind: 'request' | 'offer'
  post_body: string | null
  store_name: string | null
  pickup_point_name: string | null
  buyer_name: string
  buyer_lang: string | null
  runner_name: string
  runner_lang: string | null
}

export async function loadOrderForTelegram(
  db: D1Database,
  orderId: string,
): Promise<{ order: OrderSyncRow; latestNote: string | null } | null> {
  const row = await db
    .prepare(
      `SELECT o.id, o.post_id, o.private_request_id, o.buyer_id, o.runner_id,
              o.item_text, o.note, o.qty, o.meal_price_est, o.meal_price_actual,
              o.fee_amount, o.status,
              CASE WHEN p.author_id IS NOT NULL THEN p.author_id
                   WHEN pr.kind = 'ask_buy' THEN o.buyer_id
                   ELSE o.runner_id END AS author_id,
              COALESCE(p.kind, CASE WHEN pr.kind = 'ask_buy' THEN 'request' ELSE 'offer' END) AS post_kind,
              COALESCE(p.body, pr.body) AS post_body,
              s.canonical_name AS store_name,
              pp.name AS pickup_point_name,
              bu.name AS buyer_name, bu.lang AS buyer_lang,
              ru.name AS runner_name, ru.lang AS runner_lang
         FROM orders o
         LEFT JOIN posts p ON p.id = o.post_id
         LEFT JOIN private_requests pr ON pr.id = o.private_request_id
         LEFT JOIN stores s ON s.id = p.store_id
         LEFT JOIN pickup_points pp ON pp.id = p.pickup_point_id
         JOIN user bu ON bu.id = o.buyer_id
         JOIN user ru ON ru.id = o.runner_id
        WHERE o.id = ?`,
    )
    .bind(orderId)
    .first<OrderSyncRow>()
  if (!row) return null

  const evs = await db
    .prepare(
      `SELECT data FROM order_events
        WHERE order_id = ? AND data IS NOT NULL
        ORDER BY at DESC, rowid DESC LIMIT 6`,
    )
    .bind(orderId)
    .all<{ data: string }>()

  let latestNote: string | null = null
  for (const e of evs.results ?? []) {
    try {
      const parsed = JSON.parse(e.data) as { detail?: string; pickup_location?: string }
      if (parsed?.detail || parsed?.pickup_location) {
        latestNote = [parsed.detail, parsed.pickup_location].filter(Boolean).join(' · ')
        break
      }
    } catch {
      /* skip malformed JSON */
    }
  }
  return { order: row, latestNote }
}

export function buildOrderCardInput(
  row: OrderSyncRow,
  latestNote: string | null,
  role: 'buyer' | 'runner',
): OrderCardInput {
  const userId = role === 'buyer' ? row.buyer_id : row.runner_id
  const lang = (role === 'buyer' ? row.buyer_lang : row.runner_lang) || 'zh-TW'
  const storeOrTitle =
    row.store_name ||
    (row.post_body ? row.post_body.replace(/\s+/g, ' ').trim().slice(0, 28) : 'Foodwho 訂單')
  return {
    orderId: row.id,
    role,
    lang,
    status: row.status,
    postKind: row.post_kind,
    isPostAuthor: row.author_id === userId,
    storeOrTitle,
    itemText: row.item_text,
    note: row.note,
    qty: row.qty,
    priceEst: row.meal_price_est,
    priceActual: row.meal_price_actual,
    feeAmount: row.fee_amount,
    counterpartyName: role === 'buyer' ? row.runner_name : row.buyer_name,
    pickupPointName: row.pickup_point_name,
    latestNote,
  }
}

/**
 * Push or edit in-place the live order card / HTML widget for one participant.
 */
export async function upsertOrderTelegramMessage(
  env: Env,
  orderId: string,
  userId: string,
  opts?: { viewMode?: OrderCardViewMode; forceSendNew?: boolean },
): Promise<boolean> {
  if (!isTelegramConfigured(env) || resolveWidgetMode(env) === 'off') return false

  const link = await env.DB.prepare(
    'SELECT chat_id, notify_enabled FROM telegram_links WHERE user_id = ?',
  )
    .bind(userId)
    .first<{ chat_id: string | null; notify_enabled: number }>()
  if (!link?.chat_id || !link.notify_enabled) return false

  const loaded = await loadOrderForTelegram(env.DB, orderId)
  if (!loaded) return false
  const { order, latestNote } = loaded

  const role: 'buyer' | 'runner' | null =
    order.buyer_id === userId ? 'buyer' : order.runner_id === userId ? 'runner' : null
  if (!role) return false

  const cardInput = buildOrderCardInput(order, latestNote, role)
  const existing = opts?.forceSendNew
    ? null
    : await env.DB.prepare(
        'SELECT id, chat_id, message_id, render_mode FROM telegram_order_messages WHERE order_id = ? AND user_id = ?',
      )
        .bind(orderId, userId)
        .first<{ id: string; chat_id: string; message_id: number; render_mode: 'card' | 'widget' }>()

  const widgetChatData = () => {
    const nextActions = nextActionsFor(
      cardInput.role,
      cardInput.status,
      cardInput.postKind === 'request',
      cardInput.isPostAuthor,
      cardInput.postKind,
    )
    return encodeOrderWidgetState({
      orderId: cardInput.orderId,
      role: cardInput.role,
      lang: cardInput.lang,
      status: cardInput.status,
      storeOrTitle: cardInput.storeOrTitle,
      itemText: cardInput.itemText,
      qty: cardInput.qty,
      priceActual: cardInput.priceActual,
      priceEst: cardInput.priceEst,
      fee: cardInput.feeAmount,
      counterparty: cardInput.counterpartyName,
      pickupPoint: cardInput.pickupPointName,
      latestNote: cardInput.latestNote,
      nextActions,
      openUrl: telegramDirectLink(env, `o_${cardInput.orderId}`),
    })
  }

  const loadCardSmartReplies = async (): Promise<SmartReplyButtonSet | null> => {
    if (opts?.viewMode !== 'quick_reply') return null
    try {
      const ctx = await loadOrderSmartReplyContext(env.DB, orderId, userId, cardInput.lang)
      if (!ctx) return null
      const res = await getOrderSmartReplies(env, { ...ctx, timeoutMs: 4500 })
      const token = await storeTelegramSmartReplyToken(env, {
        orderId,
        replies: res.replies,
      })
      return { token, replies: res.replies, source: res.source }
    } catch {
      return null
    }
  }

  // 1) Existing message -> edit in-place without spamming new chat bubbles
  if (existing) {
    if (existing.render_mode === 'widget') {
      const editRes = await tgEditMessageWidgetData(env, {
        chat_id: existing.chat_id,
        message_id: existing.message_id,
        chat_data: widgetChatData(),
      })
      if (editRes.ok || editRes.notModified) {
        await env.DB.prepare(
          'UPDATE telegram_order_messages SET last_status = ?, updated_at = ? WHERE id = ?',
        )
          .bind(order.status, Date.now(), existing.id)
          .run()
        await storeTelegramReplyContext(env, existing.chat_id, existing.message_id, {
          orderId,
          counterpartyName: cardInput.counterpartyName,
          storeOrTitle: cardInput.storeOrTitle,
        })
        return true
      }
      if (editRes.botBlocked) {
        await disableNotificationsIfBlocked(env.DB, userId)
        return false
      }
      if (!editRes.messageNotFound && !editRes.widgetNotAllowed) return false
    } else {
      const smartReplies = await loadCardSmartReplies()
      const card = renderOrderCard(env, cardInput, opts?.viewMode ?? 'default', smartReplies)
      const editRes = await tgEditMessageText(env, {
        chat_id: existing.chat_id,
        message_id: existing.message_id,
        text: card.text,
        reply_markup: card.reply_markup,
      })
      if (editRes.ok || editRes.notModified) {
        await env.DB.prepare(
          'UPDATE telegram_order_messages SET last_status = ?, updated_at = ? WHERE id = ?',
        )
          .bind(order.status, Date.now(), existing.id)
          .run()
        await storeTelegramReplyContext(env, existing.chat_id, existing.message_id, {
          orderId,
          counterpartyName: cardInput.counterpartyName,
          storeOrTitle: cardInput.storeOrTitle,
        })
        return true
      }
      if (editRes.botBlocked) {
        await disableNotificationsIfBlocked(env.DB, userId)
        return false
      }
      if (!editRes.messageNotFound) return false
    }
  }

  // 2) Send a new live message (try Bot API 10.4 HTML Widget first when enabled; auto-fallback to Card)
  let sentMessageId: number | null = null
  let finalMode: 'card' | 'widget' = 'card'

  if (!opts?.viewMode && (await shouldAttemptWidget(env))) {
    const wRes = await tgSendWidget(env, {
      chat_id: link.chat_id,
      html: ORDER_WIDGET_HTML,
      chat_data: widgetChatData(),
      width: 0,
      height: 0,
    })
    if (wRes.ok) {
      sentMessageId = wRes.result.message_id
      finalMode = 'widget'
    } else if (wRes.botBlocked) {
      await disableNotificationsIfBlocked(env.DB, userId)
      return false
    } else if (wRes.widgetNotAllowed) {
      await markWidgetBlocked(env)
      await recordLog(env, {
        level: 'warn',
        category: 'telegram',
        source: 'telegram_bot',
        method: 'BOT_API',
        path: 'telegram/sendWidget',
        message: 'widget_not_allowed_fallback_card',
        meta: { orderId, description: wRes.description },
      })
      // fall through immediately to Interactive Card!
    }
  }

  if (sentMessageId == null) {
    const smartReplies = await loadCardSmartReplies()
    const card = renderOrderCard(env, cardInput, opts?.viewMode ?? 'default', smartReplies)
    const cRes = await tgSendMessage(env, {
      chat_id: link.chat_id,
      text: card.text,
      reply_markup: card.reply_markup,
    })
    if (!cRes.ok) {
      if (cRes.botBlocked) await disableNotificationsIfBlocked(env.DB, userId)
      await recordLog(env, {
        level: cRes.botBlocked ? 'info' : 'warn',
        category: 'telegram',
        source: 'telegram_bot',
        method: 'BOT_API',
        path: 'telegram/sendMessage',
        status: cRes.errorCode ?? null,
        message: cRes.botBlocked ? 'bot_blocked_by_user' : 'tg_send_failed',
        meta: { orderId, description: cRes.description },
      })
      return false
    }
    sentMessageId = cRes.result.message_id
    finalMode = 'card'
  }

  const now = Date.now()
  await env.DB.prepare(
    `INSERT INTO telegram_order_messages
       (id, order_id, user_id, chat_id, message_id, render_mode, role, last_status, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (order_id, user_id) DO UPDATE SET
       chat_id = excluded.chat_id,
       message_id = excluded.message_id,
       render_mode = excluded.render_mode,
       role = excluded.role,
       last_status = excluded.last_status,
       updated_at = excluded.updated_at`,
  )
    .bind(
      crypto.randomUUID(),
      orderId,
      userId,
      link.chat_id,
      sentMessageId,
      finalMode,
      role,
      order.status,
      now,
      now,
    )
    .run()

  await storeTelegramReplyContext(env, link.chat_id, sentMessageId, {
    orderId,
    counterpartyName: cardInput.counterpartyName,
    storeOrTitle: cardInput.storeOrTitle,
  })

  return true
}

/**
 * Sync both buyer and runner live Telegram order cards after any order creation/transition.
 */
export async function syncTelegramOrderCards(env: Env, orderId: string): Promise<void> {
  if (!isTelegramConfigured(env) || resolveWidgetMode(env) === 'off') return
  try {
    const row = await env.DB.prepare('SELECT buyer_id, runner_id FROM orders WHERE id = ?')
      .bind(orderId)
      .first<{ buyer_id: string; runner_id: string }>()
    if (!row) return
    const participants = [...new Set([row.buyer_id, row.runner_id])]
    await Promise.all(
      participants.map((uid) =>
        upsertOrderTelegramMessage(env, orderId, uid).catch((err) => {
          console.error('[telegram:sync-order]', orderId, uid, String(err))
        }),
      ),
    )
  } catch (err) {
    console.error('[telegram:sync-order]', orderId, String(err))
  }
}

export async function notifyTelegramChatMessage(
  env: Env,
  input: { orderId: string; recipientId: string; senderName: string; body: string },
): Promise<void> {
  if (!isTelegramConfigured(env) || resolveWidgetMode(env) === 'off') return
  try {
    const row = await env.DB.prepare(
      `SELECT tl.chat_id, tl.notify_enabled, u.lang,
              COALESCE(s.canonical_name, p.body, pr.body, 'Foodwho') AS title
         FROM telegram_links tl
         JOIN user u ON u.id = tl.user_id
         JOIN orders o ON o.id = ?
         LEFT JOIN posts p ON p.id = o.post_id
         LEFT JOIN private_requests pr ON pr.id = o.private_request_id
         LEFT JOIN stores s ON s.id = p.store_id
        WHERE tl.user_id = ?`,
    )
      .bind(input.orderId, input.recipientId)
      .first<{ chat_id: string | null; notify_enabled: number; lang: string | null; title: string }>()
    if (!row?.chat_id || !row.notify_enabled) return

    const storeOrTitle = row.title.replace(/\s+/g, ' ').trim().slice(0, 24)
    const lang = row.lang || 'zh-TW'

    // Phase 1 (0ms instant delivery): send message immediately with direct-reply + open-chat actions
    const initialCard = renderChatAlertCard(env, {
      orderId: input.orderId,
      senderName: input.senderName,
      preview: input.body,
      storeOrTitle,
      lang,
    })
    const res = await tgSendMessage(env, {
      chat_id: row.chat_id,
      text: initialCard.text,
      reply_markup: initialCard.reply_markup,
    })
    if (!res.ok) {
      if (res.botBlocked) await disableNotificationsIfBlocked(env.DB, input.recipientId)
      return
    }

    const msgId = res.result.message_id
    // Record KV mapping so user can swipe-reply natively in Telegram to message counterparty directly
    await storeTelegramReplyContext(env, row.chat_id, msgId, {
      orderId: input.orderId,
      counterpartyName: input.senderName,
      storeOrTitle,
    })

    // Phase 2 (progressive enhancement): ask Local AI for 2-3 context-aware quick replies,
    // cache them for both Telegram & Mini App chat, and patch buttons onto the message in place!
    try {
      const replyCtx = await loadOrderSmartReplyContext(
        env.DB,
        input.orderId,
        input.recipientId,
        lang,
      )
      if (replyCtx) {
        const smart = await getOrderSmartReplies(env, { ...replyCtx, timeoutMs: 7000 })
        if (smart.replies.length > 0) {
          const token = await storeTelegramSmartReplyToken(env, {
            orderId: input.orderId,
            replies: smart.replies,
            senderName: input.senderName,
            storeOrTitle,
            preview: input.body.slice(0, 180),
          })
          const enriched = renderChatAlertCard(env, {
            orderId: input.orderId,
            senderName: input.senderName,
            preview: input.body,
            storeOrTitle,
            lang,
            smartReplies: { token, replies: smart.replies, source: smart.source },
          })
          await tgEditMessageReplyMarkup(env, {
            chat_id: row.chat_id,
            message_id: msgId,
            reply_markup: enriched.reply_markup,
          })
        }
      }
    } catch (err) {
      console.warn('[telegram:smart-reply-enrich]', input.orderId, String(err).slice(0, 120))
    }
  } catch (err) {
    console.error('[telegram:chat-notify]', input.orderId, String(err))
  }
}

export async function notifyTelegramPrivateRequest(env: Env, requestId: string): Promise<void> {
  if (!isTelegramConfigured(env) || resolveWidgetMode(env) === 'off') return
  try {
    const row = await env.DB.prepare(
      `SELECT pr.id, pr.kind, pr.body, pr.fee_offered, pr.status, pr.to_user_id,
              fu.name AS from_name, tu.lang AS to_lang,
              tl.chat_id, tl.notify_enabled
         FROM private_requests pr
         JOIN user fu ON fu.id = pr.from_user_id
         JOIN user tu ON tu.id = pr.to_user_id
         JOIN telegram_links tl ON tl.user_id = pr.to_user_id
        WHERE pr.id = ?`,
    )
      .bind(requestId)
      .first<{
        id: string
        kind: 'ask_buy' | 'offer_run'
        body: string
        fee_offered: number | null
        status: string
        to_user_id: string
        from_name: string
        to_lang: string | null
        chat_id: string | null
        notify_enabled: number
      }>()
    if (!row?.chat_id || !row.notify_enabled) return

    const card = renderPrivateRequestCard(env, {
      requestId: row.id,
      kind: row.kind,
      fromName: row.from_name,
      body: row.body,
      feeOffered: row.fee_offered,
      status: row.status,
      lang: row.to_lang || 'zh-TW',
    })
    const res = await tgSendMessage(env, {
      chat_id: row.chat_id,
      text: card.text,
      reply_markup: card.reply_markup,
    })
    if (!res.ok && res.botBlocked) {
      await disableNotificationsIfBlocked(env.DB, row.to_user_id)
    }
  } catch (err) {
    console.error('[telegram:pr-notify]', requestId, String(err))
  }
}

export async function loadPublicPostForTelegramCard(
  db: D1Database,
  postId: string,
): Promise<PublicPostCardData | null> {
  const row = await db
    .prepare(
      `SELECT p.id, p.kind, p.body, p.cutoff_at, p.meet_at, p.pickup_at, p.status,
              p.area, p.fee_offered, p.capacity,
              u.name AS author_name,
              s.canonical_name AS store_name,
              pp.name AS pickup_point_name,
              pp.visibility AS pickup_visibility,
              sch.name AS school_name,
              (SELECT COUNT(*) FROM orders o WHERE o.post_id = p.id AND o.status NOT IN ('cancelled','expired')) AS join_count,
              (SELECT COUNT(*) FROM responses r WHERE r.post_id = p.id AND r.kind = 'help') AS help_count,
              (SELECT u2.name FROM claims c JOIN user u2 ON u2.id = c.responder_id WHERE c.post_id = p.id) AS claim_name
         FROM posts p
         JOIN user u ON u.id = p.author_id
         LEFT JOIN stores s ON s.id = p.store_id
         LEFT JOIN pickup_points pp ON pp.id = p.pickup_point_id
         LEFT JOIN schools sch ON sch.id = p.school_id
        WHERE p.id = ? AND p.hidden_at IS NULL`,
    )
    .bind(postId)
    .first<
      PublicPostCardData & {
        pickup_visibility: string | null
      }
    >()
  if (!row) return null

  const status =
    row.status === 'open' && row.cutoff_at != null && row.cutoff_at < Date.now()
      ? 'expired'
      : row.status
  return {
    id: row.id,
    kind: row.kind,
    status,
    body: row.body,
    cutoff_at: row.cutoff_at,
    meet_at: row.meet_at,
    pickup_at: row.pickup_at ?? null,
    area: row.area,
    pickup_point_name: row.pickup_visibility === 'public' ? row.pickup_point_name : null,
    fee_offered: row.fee_offered,
    capacity: row.capacity,
    author_name: row.author_name,
    store_name: row.store_name,
    school_name: row.school_name,
    join_count: Number(row.join_count ?? 0),
    help_count: Number(row.help_count ?? 0),
    claim_name: row.claim_name ?? null,
  }
}

export async function refreshTelegramPostCards(env: Env, postId: string): Promise<void> {
  if (!isTelegramConfigured(env) || resolveWidgetMode(env) === 'off') return
  try {
    const cards = await env.DB.prepare(
      'SELECT inline_message_id, claim_mode FROM telegram_post_cards WHERE post_id = ? LIMIT 15',
    )
      .bind(postId)
      .all<{ inline_message_id: string; claim_mode: 'quick' | 'confirm' }>()
    const list = cards.results ?? []
    if (list.length === 0) return

    const post = await loadPublicPostForTelegramCard(env.DB, postId)
    if (!post) return

    await Promise.all(
      list.map(async (c) => {
        const rendered = renderGroupPostCard(env, post, c.claim_mode)
        await tgEditMessageText(env, {
          inline_message_id: c.inline_message_id,
          text: rendered.text,
          reply_markup: rendered.reply_markup,
        })
      }),
    )
  } catch (err) {
    console.error('[telegram:refresh-post-cards]', postId, String(err))
  }
}

export async function sendTelegramSimpleNotice(
  env: Env,
  userId: string,
  input: { title: string; body: string; path: string; buttonLabel?: string },
): Promise<void> {
  if (!isTelegramConfigured(env) || resolveWidgetMode(env) === 'off') return
  try {
    const link = await env.DB.prepare(
      'SELECT chat_id, notify_enabled FROM telegram_links WHERE user_id = ?',
    )
      .bind(userId)
      .first<{ chat_id: string | null; notify_enabled: number }>()
    if (!link?.chat_id || !link.notify_enabled) return

    const res = await tgSendMessage(env, {
      chat_id: link.chat_id,
      text: `<b>🔔 ${escTgHtml(input.title)}</b>\n${escTgHtml(input.body)}`,
      reply_markup: {
        inline_keyboard: [
          [
            {
              text: input.buttonLabel ?? '📱 開啟查看',
              web_app: { url: telegramWebAppUrl(env, input.path) },
            },
          ],
        ],
      },
    })
    if (!res.ok && res.botBlocked) {
      await disableNotificationsIfBlocked(env.DB, userId)
    }
  } catch (err) {
    console.error('[telegram:simple-notice]', userId, String(err))
  }
}
