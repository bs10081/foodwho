import { Hono } from 'hono'
import type { AppEnv } from '../app.ts'
import { sha256Hex } from '../auth/magic-rate-limit.ts'
import {
  executeOrderTransition,
  quickClaimRequestPost,
  respondPrivateRequest,
  sendOrderChatMessage,
  type ExecCtxLike,
  type TransitionAction,
} from '../orders/transitions.ts'
import {
  constantTimeEquals,
  telegramDirectLink,
  telegramStartLink,
  telegramWebAppUrl,
} from '../telegram/auth.ts'
import {
  tgAnswerCallbackQuery,
  tgAnswerInlineQuery,
  tgAnswerWidgetQuery,
  tgEditMessageText,
  tgSendMessage,
} from '../telegram/bot-api.ts'
import {
  escTgHtml,
  QUICK_REPLY_PRESETS,
  renderChatAlertCard,
  renderGroupPostCard,
  renderPrivateRequestCard,
} from '../telegram/cards.ts'
import {
  fallbackQuickReplies,
  loadTelegramReplyContext,
  loadTelegramSmartReplyToken,
  storeTelegramReplyContext,
} from '../ai/smart-reply.ts'
import {
  loadPublicPostForTelegramCard,
  syncTelegramOrderCards,
  upsertOrderTelegramMessage,
} from '../telegram/sync.ts'
import { SHORT_TO_ACTION } from '../telegram/widgets/order-widget.ts'
import { logEventAsync } from '../observability/logger.ts'

type TgUser = {
  id: number
  first_name?: string
  last_name?: string
  username?: string
  language_code?: string
}

type TgUpdate = {
  update_id: number
  message?: {
    message_id: number
    from?: TgUser
    chat: { id: number; type: string }
    text?: string
    reply_to_message?: { message_id: number }
  }
  callback_query?: {
    id: string
    from: TgUser
    message?: { message_id: number; chat: { id: number; type: string } }
    inline_message_id?: string
    data?: string
  }
  widget_query?: {
    id: string
    from: TgUser
    chat?: { id: number; type: string }
    message_id?: number
    inline_message_id?: string
    data?: string
  }
  inline_query?: {
    id: string
    from: TgUser
    query: string
  }
  chosen_inline_result?: {
    result_id: string
    from: TgUser
    inline_message_id?: string
    query: string
  }
}

type LinkedUser = {
  user_id: string
  name: string
  lang: string
  chat_id: string | null
  group_claim_mode: 'quick' | 'confirm'
}

async function lookupLinkedUser(db: D1Database, tgUserId: number): Promise<LinkedUser | null> {
  return db
    .prepare(
      `SELECT tl.user_id, u.name, COALESCE(u.lang, 'zh-TW') AS lang, tl.chat_id, tl.group_claim_mode
         FROM telegram_links tl
         JOIN user u ON u.id = tl.user_id
        WHERE tl.telegram_user_id = ?`,
    )
    .bind(String(tgUserId))
    .first<LinkedUser>()
}

function parseBotCommand(
  text: string,
  botUsername: string,
): { cmd: string; arg: string } | null {
  const m = text.trim().match(/^\/([a-zA-Z0-9_]+)(?:@([a-zA-Z0-9_]+))?(?:\s+([\s\S]*))?$/)
  if (!m) return null
  const targetBot = m[2]?.toLowerCase()
  if (targetBot && targetBot !== botUsername.toLowerCase()) return null
  return { cmd: m[1].toLowerCase(), arg: (m[3] ?? '').trim() }
}

function fmtCutoffShort(ms: number | null): string {
  if (!ms) return ''
  const d = new Date(ms + 8 * 3600 * 1000)
  const hh = String(d.getUTCHours()).padStart(2, '0')
  const mm = String(d.getUTCMinutes()).padStart(2, '0')
  return `${hh}:${mm}`
}

const TRANSITION_TOAST_ZH: Record<string, string> = {
  start_buying: '🛒 已更新為「購買中」',
  mark_bought: '✅ 已記錄買到與實際金額',
  arrived: '📍 已通知對方抵達取貨點',
  picked_up: '🛍 已標記取餐完成',
  settle: '💰 已確認結清！',
  cancel: '❌ 已取消訂單',
  decline: '❌ 已婉拒此訂單',
  runner_released: '↩ 已釋出代買委託',
}

const TRANSITION_TOAST_EN: Record<string, string> = {
  start_buying: '🛒 Marked as buying',
  mark_bought: '✅ Marked bought with price',
  arrived: '📍 Marked arrived at pickup',
  picked_up: '🛍 Marked picked up',
  settle: '💰 Order settled!',
  cancel: '❌ Order cancelled',
  decline: '❌ Order declined',
  runner_released: '↩ Errand released',
}

export const telegramWebhook = new Hono<AppEnv>()

telegramWebhook.post('/', async (c) => {
  // Fail-closed: refuse webhook processing unless BOTH token and secret are configured
  const botToken = c.env.TELEGRAM_BOT_TOKEN?.trim()
  const webhookSecret = c.env.TELEGRAM_WEBHOOK_SECRET?.trim()
  if (!botToken || !webhookSecret) {
    return c.json({ error: 'telegram_not_configured' }, 503)
  }

  const providedSecret = c.req.header('x-telegram-bot-api-secret-token') ?? ''
  if (!providedSecret || !constantTimeEquals(providedSecret, webhookSecret)) {
    return c.json({ error: 'forbidden' }, 403)
  }

  let update: TgUpdate | null = null
  try {
    update = (await c.req.json()) as TgUpdate
  } catch {
    return c.json({ error: 'invalid_json' }, 400)
  }
  if (!update || typeof update.update_id !== 'number') {
    return c.json({ ok: true })
  }

  // Deduplicate Telegram webhook retries via KV (5-min window)
  const dedupeKey = `tg:upd:${update.update_id}`
  try {
    const seen = await c.env.CACHE.get(dedupeKey)
    if (seen) return c.json({ ok: true, deduped: true })
    await c.env.CACHE.put(dedupeKey, '1', { expirationTtl: 300 })
  } catch {
    /* non-fatal: proceed even if KV hiccups */
  }

  const env = c.env
  let ctx: ExecCtxLike
  try {
    ctx = c.executionCtx
  } catch {
    ctx = { waitUntil: (p) => { void p } }
  }

  const updateKind = update.message
    ? 'message'
    : update.callback_query
      ? 'callback_query'
      : update.widget_query
        ? 'widget_query'
        : update.inline_query
          ? 'inline_query'
          : update.chosen_inline_result
            ? 'chosen_inline_result'
            : 'other'
  const tgMeta: Record<string, unknown> = {
    updateId: update.update_id,
    kind: updateKind,
    data: update.callback_query?.data?.slice(0, 64) ?? update.widget_query?.data?.slice(0, 64),
    command: update.message?.text?.startsWith('/') ? update.message.text.split(/\s+/)[0] : undefined,
  }
  logEventAsync(env, ctx, {
    requestId: c.get('requestId'),
    level: 'info',
    category: 'telegram',
    source: 'telegram_bot',
    method: 'WEBHOOK',
    path: `/api/telegram/webhook#${updateKind}`,
    message: `tg_${updateKind}`,
    meta: tgMeta,
  })

  if (update.message) {
    await handleMessage(env, ctx, update.message)
  } else if (update.callback_query) {
    await handleCallbackQuery(env, ctx, update.callback_query)
  } else if (update.widget_query) {
    await handleWidgetQuery(env, ctx, update.widget_query)
  } else if (update.inline_query) {
    await handleInlineQuery(env, update.inline_query)
  } else if (update.chosen_inline_result) {
    await handleChosenInlineResult(env, update.chosen_inline_result)
  }

  return c.json({ ok: true })
})

async function buildOpenFeedLines(env: Env): Promise<{ lines: string[]; count: number }> {
  const now = Date.now()
  const rows = await env.DB.prepare(
    `SELECT p.id, p.kind, p.body, p.cutoff_at, p.capacity,
            u.name AS author_name,
            s.canonical_name AS store_name,
            (SELECT COUNT(*) FROM orders o WHERE o.post_id = p.id AND o.status NOT IN ('cancelled','expired')) AS join_count
       FROM posts p
       JOIN user u ON u.id = p.author_id
       LEFT JOIN stores s ON s.id = p.store_id
      WHERE p.hidden_at IS NULL
        AND p.status = 'open'
        AND (p.cutoff_at IS NULL OR p.cutoff_at >= ?)
      ORDER BY p.created_at DESC
      LIMIT 5`,
  )
    .bind(now)
    .all<{
      id: string
      kind: 'offer' | 'request'
      body: string
      cutoff_at: number | null
      capacity: number | null
      author_name: string
      store_name: string | null
      join_count: number
    }>()

  const list = rows.results ?? []
  const lines = list.map((r, i) => {
    const icon = r.kind === 'offer' ? '🍱' : '🙋'
    const label = r.kind === 'offer' ? '順路團' : '求代買'
    const title = escTgHtml(r.store_name || r.body.replace(/\s+/g, ' ').trim().slice(0, 22))
    const cutoff = r.cutoff_at ? ` · ⏰${fmtCutoffShort(r.cutoff_at)}` : ''
    const cap =
      r.kind === 'offer'
        ? r.capacity
          ? ` · ${r.join_count}/${r.capacity}人`
          : r.join_count > 0
            ? ` · ${r.join_count}人`
            : ''
        : ''
    const link = telegramDirectLink(env, `p_${r.id}`)
    return `${i + 1}. ${icon} <a href="${link}"><b>[${label}] ${title}</b></a>（${escTgHtml(r.author_name)}${cutoff}${cap}）`
  })
  return { lines, count: list.length }
}

async function handleGroupMessage(
  env: Env,
  msg: NonNullable<TgUpdate['message']>,
): Promise<void> {
  if (!msg.from) return
  const botUsername = (env.TELEGRAM_BOT_USERNAME || 'foodwho_bot').replace(/^@/, '')
  const parsed = parseBotCommand(msg.text ?? '', botUsername)
  if (!parsed) return

  const chatIdStr = String(msg.chat.id)
  const replyParams = { message_id: msg.message_id, allow_sending_without_reply: true }
  const senderName = escTgHtml(msg.from.first_name || msg.from.username || '同學')

  if (parsed.cmd === 'feed' || parsed.cmd === 'runs') {
    const { lines, count } = await buildOpenFeedLines(env)
    const text =
      count === 0
        ? '🍱 目前沒有開放中的順路團或求代買，要當第一個開團的人嗎？'
        : [
            `<b>🍱 目前開放中的順路團／求代買（最新 ${count} 筆）</b>`,
            '',
            ...lines,
            '',
            `💡 輸入 <code>@${escTgHtml(botUsername)}</code> 可把單一團購卡片直接貼進群組！`,
          ].join('\n')
    await tgSendMessage(env, {
      chat_id: chatIdStr,
      text,
      reply_parameters: replyParams,
      reply_markup: {
        inline_keyboard: [
          [
            { text: '🍱 開啟 Foodwho 逛全部', url: telegramDirectLink(env, 'home') },
            { text: '➕ 開團／求代買', url: telegramDirectLink(env, 'publish') },
          ],
          [
            {
              text: '📤 貼單一團購卡到此群',
              switch_inline_query_current_chat: '',
            },
          ],
        ],
      },
    })
    return
  }

  if (parsed.cmd === 'orders') {
    const linked = await lookupLinkedUser(env.DB, msg.from.id)
    if (!linked) {
      await tgSendMessage(env, {
        chat_id: chatIdStr,
        text: `👋 <b>${senderName}</b>，你尚未連結 Foodwho 帳號。\n點下方開啟 Mini App 登入或綁定信箱後，就能即時檢視與操作訂單！`,
        reply_parameters: replyParams,
        reply_markup: {
          inline_keyboard: [
            [{ text: '📱 開啟我的訂單', url: telegramDirectLink(env, 'orders') }],
            [{ text: `💬 私訊啟動 @${botUsername}`, url: telegramStartLink(env, 'orders') }],
          ],
        },
      })
      return
    }

    const active = await env.DB.prepare(
      `SELECT id FROM orders
        WHERE (buyer_id = ? OR runner_id = ?)
          AND status IN ('requested','accepted','buying','bought','at_pickup','picked_up')
        ORDER BY updated_at DESC LIMIT 5`,
    )
      .bind(linked.user_id, linked.user_id)
      .all<{ id: string }>()
    const rows = active.results ?? []

    if (rows.length === 0) {
      await tgSendMessage(env, {
        chat_id: chatIdStr,
        text: `📋 <b>${senderName}</b>，你目前沒有進行中的訂單。\n可以輸入 <code>/feed@${escTgHtml(botUsername)}</code> 看看現在有哪些順路團，或直接開啟 Mini App！`,
        reply_parameters: replyParams,
        reply_markup: {
          inline_keyboard: [
            [
              { text: '🍱 逛逛順路團', url: telegramDirectLink(env, 'home') },
              { text: '➕ 開一團', url: telegramDirectLink(env, 'publish') },
            ],
          ],
        },
      })
      return
    }

    let dmSent = 0
    if (linked.chat_id) {
      for (const r of rows) {
        const ok = await upsertOrderTelegramMessage(env, r.id, linked.user_id, {
          forceSendNew: true,
        })
        if (ok) dmSent++
      }
    }

    if (dmSent > 0) {
      await tgSendMessage(env, {
        chat_id: chatIdStr,
        text: `📋 <b>${senderName}</b>，已將你的 <b>${dmSent} 筆</b>進行中訂單即時卡片傳送到 <b>@${escTgHtml(botUsername)} 私訊</b>（保護訂單隱私不洗版群組）！`,
        reply_parameters: replyParams,
        reply_markup: {
          inline_keyboard: [
            [
              { text: '💬 前往私訊操作', url: `https://t.me/${botUsername}` },
              { text: '📱 Mini App 訂單', url: telegramDirectLink(env, 'orders') },
            ],
          ],
        },
      })
    } else {
      await tgSendMessage(env, {
        chat_id: chatIdStr,
        text: `📋 <b>${senderName}</b>，你有 <b>${rows.length} 筆</b>進行中訂單！\n點下方直接開啟 Mini App，或先私訊啟動 Bot 接收互動訂單卡片。`,
        reply_parameters: replyParams,
        reply_markup: {
          inline_keyboard: [
            [{ text: '📱 在 Mini App 開啟訂單', url: telegramDirectLink(env, 'orders') }],
            [{ text: '💬 私訊接收訂單卡片', url: telegramStartLink(env, 'orders') }],
          ],
        },
      })
    }
    return
  }

  if (parsed.cmd === 'start' || parsed.cmd === 'help') {
    await tgSendMessage(env, {
      chat_id: chatIdStr,
      text: [
        '<b>🍱 Foodwho 校園順路團與代買媒合</b>',
        '免跳出 Telegram，直接在群組內揪團、+1 與追蹤訂單：',
        '',
        `• <code>/feed@${escTgHtml(botUsername)}</code> — 查看目前開放中的順路團／求代買`,
        `• <code>/orders@${escTgHtml(botUsername)}</code> — 將你的進行中訂單卡片送到私訊`,
        `• 輸入 <code>@${escTgHtml(botUsername)}</code> — 在群組貼出可即時更新的團購卡片`,
      ].join('\n'),
      reply_parameters: replyParams,
      reply_markup: {
        inline_keyboard: [
          [{ text: '🍱 開啟 Foodwho Mini App', url: telegramDirectLink(env, 'home') }],
          [
            { text: '➕ 開團／求代買', url: telegramDirectLink(env, 'publish') },
            { text: '📤 分享團購到此群', switch_inline_query_current_chat: '' },
          ],
        ],
      },
    })
  }
}

async function handleMessage(
  env: Env,
  ctx: ExecCtxLike,
  msg: NonNullable<TgUpdate['message']>,
): Promise<void> {
  if (!msg.from) return
  if (msg.chat.type === 'group' || msg.chat.type === 'supergroup') {
    await handleGroupMessage(env, msg)
    return
  }
  if (msg.chat.type !== 'private') return
  const text = (msg.text ?? '').trim()
  const tgIdStr = String(msg.from.id)
  const chatIdStr = String(msg.chat.id)
  const botUsername = (env.TELEGRAM_BOT_USERNAME || 'foodwho_bot').replace(/^@/, '')
  const parsed = parseBotCommand(text, botUsername)

  // Always opportunistically record private chat_id if already linked
  await env.DB.prepare(
    'UPDATE telegram_links SET chat_id = ?, username = ?, first_name = ?, updated_at = ? WHERE telegram_user_id = ?',
  )
    .bind(chatIdStr, msg.from.username ?? null, msg.from.first_name ?? null, Date.now(), tgIdStr)
    .run()
    .catch(() => {})

  // /start link_<token> -> consume one-time deep link token from Web Settings
  const linkMatch = text.match(/^\/start(?:@\S+)?\s+link_([a-fA-F0-9]{16,80})$/)
  if (linkMatch) {
    const rawToken = linkMatch[1]
    const tokenHash = await sha256Hex(`deep_link:${rawToken}`)
    const now = Date.now()
    const row = await env.DB.prepare(
      `SELECT user_id FROM telegram_link_tokens
        WHERE token_hash = ? AND kind = 'deep_link' AND used_at IS NULL AND expires_at > ?`,
    )
      .bind(tokenHash, now)
      .first<{ user_id: string }>()
    if (!row) {
      await tgSendMessage(env, {
        chat_id: chatIdStr,
        text: '⚠️ 這個綁定連結已過期或已使用，請回到 Foodwho 設定頁重新產生連結。',
      })
      return
    }

    const upd = await env.DB.prepare(
      'UPDATE telegram_link_tokens SET used_at = ? WHERE token_hash = ? AND used_at IS NULL',
    )
      .bind(now, tokenHash)
      .run()
    if ((upd.meta?.changes ?? 0) === 0) return

    await env.DB.batch([
      env.DB.prepare('DELETE FROM telegram_links WHERE telegram_user_id = ? AND user_id != ?').bind(
        tgIdStr,
        row.user_id,
      ),
      env.DB.prepare(
        `INSERT INTO telegram_links
           (user_id, telegram_user_id, chat_id, username, first_name, notify_enabled, group_claim_mode, linked_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 1, 'confirm', ?, ?)
         ON CONFLICT (user_id) DO UPDATE SET
           telegram_user_id = excluded.telegram_user_id,
           chat_id = excluded.chat_id,
           username = excluded.username,
           first_name = excluded.first_name,
           notify_enabled = 1,
           updated_at = excluded.updated_at`,
      ).bind(
        row.user_id,
        tgIdStr,
        chatIdStr,
        msg.from.username ?? null,
        msg.from.first_name ?? null,
        now,
        now,
      ),
    ])

    const u = await env.DB.prepare('SELECT name FROM user WHERE id = ?')
      .bind(row.user_id)
      .first<{ name: string }>()
    await tgSendMessage(env, {
      chat_id: chatIdStr,
      text: [
        `<b>✅ Telegram 帳號綁定成功！</b>`,
        `已連結至 Foodwho 帳號：<b>${escTgHtml(u?.name ?? 'Foodwho')}</b>`,
        '',
        '之後訂單狀態更新時，我會直接把即時卡片送到這個對話，點按鈕就能完成購買、抵達、取餐、結清與快速回覆！',
      ].join('\n'),
      reply_markup: {
        inline_keyboard: [
          [
            {
              text: '🍱 開啟 Foodwho Mini App',
              web_app: { url: telegramWebAppUrl(env, '/') },
            },
          ],
          [
            {
              text: '📋 查看我的訂單',
              web_app: { url: telegramWebAppUrl(env, '/orders') },
            },
          ],
        ],
      },
    })
    return
  }

  if (parsed?.cmd === 'feed' || parsed?.cmd === 'runs') {
    const { lines, count } = await buildOpenFeedLines(env)
    const feedText =
      count === 0
        ? '🍱 目前沒有開放中的順路團或求代買，你可以直接開一團！'
        : [`<b>🍱 目前開放中的順路團／求代買（最新 ${count} 筆）</b>`, '', ...lines].join('\n')
    await tgSendMessage(env, {
      chat_id: chatIdStr,
      text: feedText,
      reply_markup: {
        inline_keyboard: [
          [
            { text: '🍱 開啟 Foodwho 逛全部', web_app: { url: telegramWebAppUrl(env, '/') } },
            { text: '➕ 開團／求代買', web_app: { url: telegramWebAppUrl(env, '/publish') } },
          ],
        ],
      },
    })
    return
  }

  if (parsed?.cmd === 'orders' || (parsed?.cmd === 'start' && parsed.arg === 'orders')) {
    const linked = await lookupLinkedUser(env.DB, msg.from.id)
    if (!linked) {
      await tgSendMessage(env, {
        chat_id: chatIdStr,
        text: '你尚未綁定 Foodwho 帳號，先點下方開啟 Mini App 登入或綁定既有信箱！',
        reply_markup: {
          inline_keyboard: [
            [{ text: '🍱 開啟 Foodwho', web_app: { url: telegramWebAppUrl(env, '/login') } }],
          ],
        },
      })
      return
    }
    const active = await env.DB.prepare(
      `SELECT id FROM orders
        WHERE (buyer_id = ? OR runner_id = ?)
          AND status IN ('requested','accepted','buying','bought','at_pickup','picked_up')
        ORDER BY updated_at DESC LIMIT 5`,
    )
      .bind(linked.user_id, linked.user_id)
      .all<{ id: string }>()
    const rows = active.results ?? []
    if (rows.length === 0) {
      await tgSendMessage(env, {
        chat_id: chatIdStr,
        text: '目前沒有進行中的訂單。你可以直接打開 Foodwho 逛逛順路團或開一團！',
        reply_markup: {
          inline_keyboard: [
            [{ text: '🍱 逛逛順路團', web_app: { url: telegramWebAppUrl(env, '/') } }],
          ],
        },
      })
      return
    }
    for (const r of rows) {
      await upsertOrderTelegramMessage(env, r.id, linked.user_id, { forceSendNew: true })
    }
    return
  }

  // Default /start or /help welcome card
  if (parsed?.cmd === 'start' || parsed?.cmd === 'help') {
    const linked = await lookupLinkedUser(env.DB, msg.from.id)
    await tgSendMessage(env, {
      chat_id: chatIdStr,
      text: [
        '<b>🍱 歡迎來到 Foodwho 校園順路團與代買媒合</b>',
        linked
          ? `👋 你好，<b>${escTgHtml(linked.name)}</b>！你的帳號已連結完成。`
          : '不離開 Telegram 就能直接跟團 +1、發起代買、追蹤訂單進度與快速回覆。',
        '',
        '• 點下方按鈕直接開啟完整 Mini App',
        '• 輸入 <code>/feed</code> 看看目前開放中的順路團與求代買',
        '• 輸入 <code>/orders</code> 立刻列出進行中訂單的即時卡片',
        `• 在任何群組輸入 <code>@${escTgHtml(botUsername)}</code> 分享即時團購卡片`,
      ].join('\n'),
      reply_markup: {
        inline_keyboard: [
          [
            {
              text: '🍱 開啟 Foodwho Mini App',
              web_app: { url: telegramWebAppUrl(env, '/') },
            },
          ],
          [
            {
              text: '📋 我的訂單',
              web_app: { url: telegramWebAppUrl(env, '/orders') },
            },
            {
              text: '📤 分享到群組',
              switch_inline_query: '',
            },
          ],
        ],
      },
    })
    return
  }

  // Native Telegram swipe-to-reply / ForceReply forwarding into Foodwho order chat!
  if (!parsed && text.length > 0 && msg.reply_to_message?.message_id) {
    const replyCtx = await loadTelegramReplyContext(env, chatIdStr, msg.reply_to_message.message_id)
    if (!replyCtx) return
    const linked = await lookupLinkedUser(env.DB, msg.from.id)
    if (!linked) {
      await tgSendMessage(env, {
        chat_id: chatIdStr,
        text: '⚠️ 請先開啟 Foodwho Mini App 連結帳號，才能直接回覆訂單訊息。',
        reply_markup: {
          inline_keyboard: [
            [{ text: '🍱 開啟 Foodwho', web_app: { url: telegramWebAppUrl(env, '/login') } }],
          ],
        },
      })
      return
    }
    const isEn = linked.lang === 'en'
    const sent = await sendOrderChatMessage(env, ctx, {
      orderId: replyCtx.orderId,
      senderId: linked.user_id,
      senderName: linked.name,
      body: text.slice(0, 1000),
    })
    if (!sent.ok) {
      await tgSendMessage(env, {
        chat_id: chatIdStr,
        text:
          sent.error === 'read_only'
            ? isEn
              ? '⚠️ This order is already closed/settled; chat is read-only.'
              : '⚠️ 這筆訂單已結束，無法再傳送訊息。'
            : isEn
              ? '⚠️ Could not deliver your message. Please open the order chat.'
              : '⚠️ 傳送失敗，請改開啟訂單對話窗試試。',
      })
      return
    }
    const confirm = await tgSendMessage(env, {
      chat_id: chatIdStr,
      text: isEn
        ? `✅ Sent to <b>${escTgHtml(replyCtx.counterpartyName)}</b> (${escTgHtml(replyCtx.storeOrTitle)})`
        : `✅ 已傳送給 <b>${escTgHtml(replyCtx.counterpartyName)}</b>（${escTgHtml(replyCtx.storeOrTitle)}）`,
      reply_parameters: { message_id: msg.message_id, allow_sending_without_reply: true },
      reply_markup: {
        inline_keyboard: [
          [
            {
              text: isEn ? '💬 Open chat' : '💬 開啟完整對話窗',
              web_app: {
                url: telegramWebAppUrl(env, `/orders?chat=${encodeURIComponent(replyCtx.orderId)}`),
              },
            },
          ],
        ],
      },
    })
    if (confirm.ok) {
      await storeTelegramReplyContext(env, chatIdStr, confirm.result.message_id, replyCtx)
    }
  }
}

async function handleCallbackQuery(
  env: Env,
  ctx: ExecCtxLike,
  cq: NonNullable<TgUpdate['callback_query']>,
): Promise<void> {
  const data = cq.data ?? ''
  const parts = data.split(':')
  const kind = parts[0]

  // Group card refresh does NOT require linked user (public data only!)
  if (kind === 'prfr' && parts[1]) {
    const postId = parts[1]
    const post = await loadPublicPostForTelegramCard(env.DB, postId)
    if (!post) {
      await tgAnswerCallbackQuery(env, { callback_query_id: cq.id, text: '這篇貼文已不存在' })
      return
    }
    let claimMode: 'quick' | 'confirm' = 'confirm'
    if (cq.inline_message_id) {
      const saved = await env.DB.prepare(
        'SELECT claim_mode FROM telegram_post_cards WHERE inline_message_id = ?',
      )
        .bind(cq.inline_message_id)
        .first<{ claim_mode: 'quick' | 'confirm' }>()
      if (saved) claimMode = saved.claim_mode
    }
    const card = renderGroupPostCard(env, post, claimMode)
    if (cq.inline_message_id) {
      await tgEditMessageText(env, {
        inline_message_id: cq.inline_message_id,
        text: card.text,
        reply_markup: card.reply_markup,
      })
    } else if (cq.message) {
      await tgEditMessageText(env, {
        chat_id: cq.message.chat.id,
        message_id: cq.message.message_id,
        text: card.text,
        reply_markup: card.reply_markup,
      })
    }
    await tgAnswerCallbackQuery(env, { callback_query_id: cq.id, text: '🔄 已更新為最新狀態' })
    return
  }

  // All other actions require a linked Foodwho account
  const linked = await lookupLinkedUser(env.DB, cq.from.id)
  if (!linked) {
    await tgAnswerCallbackQuery(env, {
      callback_query_id: cq.id,
      text: '請先點「查看詳情」開啟 Foodwho Mini App 綁定或建立帳號！',
      show_alert: true,
    })
    return
  }
  const isEn = linked.lang === 'en'

  // Group card Mode A (quick claim): pclm:<postId>
  if (kind === 'pclm' && parts[1]) {
    const postId = parts[1]
    // Verify card was legitimately created in 'quick' mode if tracked
    if (cq.inline_message_id) {
      const saved = await env.DB.prepare(
        'SELECT claim_mode FROM telegram_post_cards WHERE inline_message_id = ?',
      )
        .bind(cq.inline_message_id)
        .first<{ claim_mode: 'quick' | 'confirm' }>()
      if (saved && saved.claim_mode !== 'quick') {
        await tgAnswerCallbackQuery(env, {
          callback_query_id: cq.id,
          text: '此貼文設定為需進 Mini App 確認後再接單',
          show_alert: true,
        })
        return
      }
    }

    const res = await quickClaimRequestPost(env, ctx, { postId, helperUserId: linked.user_id })
    if (!res.ok) {
      const errMap: Record<string, string> = {
        cannot_claim_self: '不能認領自己發起的委託喔',
        not_open: '這筆委託已被別人接走或截止了',
        blocked: '目前無法接這筆委託',
        suspended: '帳號目前暫停接單權限',
        not_found: '找不到這筆委託',
      }
      await tgAnswerCallbackQuery(env, {
        callback_query_id: cq.id,
        text: errMap[res.error] ?? '無法接單',
        show_alert: true,
      })
      return
    }
    // Update this inline message immediately even if chosen_inline_result wasn't recorded yet
    const post = await loadPublicPostForTelegramCard(env.DB, postId)
    if (post && cq.inline_message_id) {
      const card = renderGroupPostCard(env, post, 'quick')
      await tgEditMessageText(env, {
        inline_message_id: cq.inline_message_id,
        text: card.text,
        reply_markup: card.reply_markup,
      })
    }
    await tgAnswerCallbackQuery(env, {
      callback_query_id: cq.id,
      text: '✅ 接單成功！已傳送即時訂單卡片到你的 Bot 私訊',
    })
    return
  }

  // Order view switch: ov:<orderId>:d|p|q
  if (kind === 'ov' && parts[1] && parts[2]) {
    const orderId = parts[1]
    const mode = parts[2] === 'p' ? 'price_pick' : parts[2] === 'q' ? 'quick_reply' : 'default'
    await upsertOrderTelegramMessage(env, orderId, linked.user_id, { viewMode: mode })
    await tgAnswerCallbackQuery(env, { callback_query_id: cq.id })
    return
  }

  // Order transition: oa:<orderId>:<short>
  if (kind === 'oa' && parts[1] && parts[2]) {
    const orderId = parts[1]
    const action = SHORT_TO_ACTION[parts[2]] as TransitionAction | undefined
    if (!action) {
      await tgAnswerCallbackQuery(env, { callback_query_id: cq.id, text: '未知操作' })
      return
    }
    const res = await executeOrderTransition(env, ctx, {
      orderId,
      actorId: linked.user_id,
      action,
    })
    if (!res.ok) {
      await tgAnswerCallbackQuery(env, {
        callback_query_id: cq.id,
        text: isEn ? 'Action no longer valid' : '目前狀態無法執行此操作，已重新同步',
      })
      await upsertOrderTelegramMessage(env, orderId, linked.user_id)
      return
    }
    const toast = (isEn ? TRANSITION_TOAST_EN : TRANSITION_TOAST_ZH)[action] ?? '已更新'
    await tgAnswerCallbackQuery(env, { callback_query_id: cq.id, text: toast })
    return
  }

  // Order bought with quick price: op:<orderId>:<amount>
  if (kind === 'op' && parts[1] && parts[2]) {
    const orderId = parts[1]
    const amount = Number(parts[2])
    if (!Number.isInteger(amount) || amount < 0 || amount > 10_000) {
      await tgAnswerCallbackQuery(env, { callback_query_id: cq.id, text: '金額無效' })
      return
    }
    const res = await executeOrderTransition(env, ctx, {
      orderId,
      actorId: linked.user_id,
      action: 'mark_bought',
      mealPriceActual: amount,
    })
    if (!res.ok) {
      await tgAnswerCallbackQuery(env, {
        callback_query_id: cq.id,
        text: isEn ? 'Could not mark bought' : '目前無法標記已買到',
      })
      await upsertOrderTelegramMessage(env, orderId, linked.user_id)
      return
    }
    await tgAnswerCallbackQuery(env, {
      callback_query_id: cq.id,
      text: isEn ? `✅ Marked bought ($${amount})` : `✅ 已記錄買到（NT$${amount}）`,
    })
    return
  }

  // Direct-typing prompt (ForceReply): fr:<orderId>
  if (kind === 'fr' && parts[1] && cq.message) {
    const orderId = parts[1]
    const row = await env.DB.prepare(
      `SELECT o.id, o.buyer_id, o.runner_id, o.status,
              bu.name AS buyer_name, ru.name AS runner_name,
              COALESCE(s.canonical_name, p.body, pr.body, 'Foodwho') AS title
         FROM orders o
         LEFT JOIN posts p ON p.id = o.post_id
         LEFT JOIN private_requests pr ON pr.id = o.private_request_id
         LEFT JOIN stores s ON s.id = p.store_id
         JOIN user bu ON bu.id = o.buyer_id
         JOIN user ru ON ru.id = o.runner_id
        WHERE o.id = ?`,
    )
      .bind(orderId)
      .first<{
        id: string
        buyer_id: string
        runner_id: string
        status: string
        buyer_name: string
        runner_name: string
        title: string
      }>()
    if (!row || (row.buyer_id !== linked.user_id && row.runner_id !== linked.user_id)) {
      await tgAnswerCallbackQuery(env, {
        callback_query_id: cq.id,
        text: isEn ? 'Order not found' : '找不到這筆訂單',
      })
      return
    }
    if (row.status === 'settled' || row.status === 'cancelled') {
      await tgAnswerCallbackQuery(env, {
        callback_query_id: cq.id,
        text: isEn ? 'Order chat is closed' : '訂單已結束，無法傳訊',
      })
      return
    }
    const counterpartyName = row.buyer_id === linked.user_id ? row.runner_name : row.buyer_name
    const storeOrTitle = row.title.replace(/\s+/g, ' ').trim().slice(0, 24)
    const promptRes = await tgSendMessage(env, {
      chat_id: cq.message.chat.id,
      text: isEn
        ? `✏️ Reply directly to <b>${escTgHtml(counterpartyName)}</b> (${escTgHtml(storeOrTitle)}):`
        : `✏️ 請直接輸入要傳給 <b>${escTgHtml(counterpartyName)}</b>（${escTgHtml(storeOrTitle)}）的訊息：`,
      reply_markup: {
        force_reply: true,
        selective: true,
        input_field_placeholder: isEn
          ? `Message ${counterpartyName.slice(0, 28)}…`
          : `傳訊息給 ${counterpartyName.slice(0, 24)}…`,
      },
    })
    if (promptRes.ok) {
      await storeTelegramReplyContext(env, cq.message.chat.id, promptRes.result.message_id, {
        orderId: row.id,
        counterpartyName,
        storeOrTitle,
      })
    }
    await tgAnswerCallbackQuery(env, { callback_query_id: cq.id })
    return
  }

  // AI Smart Reply callback: sr:<token>:<idx>
  if (kind === 'sr' && parts[1] && parts[2] != null) {
    const stored = await loadTelegramSmartReplyToken(env, parts[1])
    const idx = Number(parts[2])
    const phrase = stored?.replies?.[idx]
    if (!stored || !phrase) {
      await tgAnswerCallbackQuery(env, {
        callback_query_id: cq.id,
        text: isEn ? 'Suggestion expired—swipe to reply!' : '快捷選項已過期，請直接滑動回覆或點「直接打字回覆」',
      })
      return
    }
    const res = await sendOrderChatMessage(env, ctx, {
      orderId: stored.orderId,
      senderId: linked.user_id,
      senderName: linked.name,
      body: phrase,
    })
    if (!res.ok) {
      await tgAnswerCallbackQuery(env, {
        callback_query_id: cq.id,
        text:
          res.error === 'read_only'
            ? isEn
              ? 'Order chat is closed'
              : '訂單已結束，無法傳訊'
            : isEn
              ? 'Failed to send'
              : '傳送失敗',
      })
      return
    }
    if (cq.message && stored.senderName && stored.storeOrTitle && stored.preview != null) {
      // Mark the Chat Alert card in place with the sent reply
      const updated = renderChatAlertCard(env, {
        orderId: stored.orderId,
        senderName: stored.senderName,
        storeOrTitle: stored.storeOrTitle,
        preview: stored.preview,
        lang: linked.lang,
        repliedText: phrase,
      })
      await tgEditMessageText(env, {
        chat_id: cq.message.chat.id,
        message_id: cq.message.message_id,
        text: updated.text,
        reply_markup: updated.reply_markup,
      })
    } else {
      // Tapped from Order Card quick-reply view -> return Order Card to default view
      await upsertOrderTelegramMessage(env, stored.orderId, linked.user_id, { viewMode: 'default' })
    }
    await tgAnswerCallbackQuery(env, {
      callback_query_id: cq.id,
      text: isEn ? `💬 Sent: ${phrase}` : `💬 已回覆「${phrase}」`,
    })
    return
  }

  // Order quick reply (role × status aware): qr:<orderId>:<presetIndex>
  if (kind === 'qr' && parts[1] && parts[2] != null) {
    const orderId = parts[1]
    const idx = Number(parts[2])
    const ordRow = await env.DB.prepare(
      'SELECT buyer_id, runner_id, status FROM orders WHERE id = ?',
    )
      .bind(orderId)
      .first<{ buyer_id: string; runner_id: string; status: string }>()
    const role: 'buyer' | 'runner' =
      ordRow && ordRow.runner_id === linked.user_id ? 'runner' : 'buyer'
    const presets = ordRow
      ? fallbackQuickReplies(role, ordRow.status, isEn ? 'en' : 'zh-TW')
      : [...QUICK_REPLY_PRESETS[isEn ? 'en' : 'zh-TW']]
    const phrase = presets[idx]
    if (!phrase) {
      await tgAnswerCallbackQuery(env, { callback_query_id: cq.id, text: '無效回覆' })
      return
    }
    const res = await sendOrderChatMessage(env, ctx, {
      orderId,
      senderId: linked.user_id,
      senderName: linked.name,
      body: phrase,
    })
    if (!res.ok) {
      await tgAnswerCallbackQuery(env, {
        callback_query_id: cq.id,
        text:
          res.error === 'read_only'
            ? isEn
              ? 'Order chat is closed'
              : '訂單已結束，無法傳訊'
            : isEn
              ? 'Failed to send'
              : '傳送失敗',
      })
      return
    }
    // Return order card back to default view after quick reply
    await upsertOrderTelegramMessage(env, orderId, linked.user_id, { viewMode: 'default' })
    await tgAnswerCallbackQuery(env, {
      callback_query_id: cq.id,
      text: isEn ? `💬 Sent: ${phrase}` : `💬 已回覆「${phrase}」`,
    })
    return
  }

  // Private request accept / decline: pr:<requestId>:a|d
  if (kind === 'pr' && parts[1] && (parts[2] === 'a' || parts[2] === 'd')) {
    const requestId = parts[1]
    const decision = parts[2] === 'a' ? 'accept' : 'decline'
    const res = await respondPrivateRequest(env, ctx, {
      requestId,
      actorId: linked.user_id,
      decision,
    })
    if (!res.ok) {
      await tgAnswerCallbackQuery(env, {
        callback_query_id: cq.id,
        text: isEn ? 'Request already handled or expired' : '這筆委託已處理或已過期',
      })
      return
    }
    // Update the private request message card in place
    if (cq.message) {
      const prRow = await env.DB.prepare(
        `SELECT pr.id, pr.kind, pr.body, pr.fee_offered, pr.status, fu.name AS from_name
           FROM private_requests pr JOIN user fu ON fu.id = pr.from_user_id
          WHERE pr.id = ?`,
      )
        .bind(requestId)
        .first<{
          id: string
          kind: 'ask_buy' | 'offer_run'
          body: string
          fee_offered: number | null
          status: string
          from_name: string
        }>()
      if (prRow) {
        const rendered = renderPrivateRequestCard(env, {
          requestId: prRow.id,
          kind: prRow.kind,
          fromName: prRow.from_name,
          body: prRow.body,
          feeOffered: prRow.fee_offered,
          status: prRow.status,
          lang: linked.lang,
        })
        await tgEditMessageText(env, {
          chat_id: cq.message.chat.id,
          message_id: cq.message.message_id,
          text: rendered.text,
          reply_markup: rendered.reply_markup,
        })
      }
    }
    await tgAnswerCallbackQuery(env, {
      callback_query_id: cq.id,
      text:
        decision === 'accept'
          ? isEn
            ? '✅ Accepted! Order card sent'
            : '✅ 已接受委託，訂單卡片已送出'
          : isEn
            ? '❌ Declined'
            : '❌ 已婉拒委託',
    })
    return
  }

  await tgAnswerCallbackQuery(env, { callback_query_id: cq.id })
}

/**
 * Bot API 10.4 Native HTML Widget query handler (`widget_query`).
 * Executes the exact same shared order/chat services and answers within Telegram's 15s window.
 */
type WidgetCommand = { t?: string; id?: string; a?: string; p?: number; i?: number }

async function handleWidgetQuery(
  env: Env,
  ctx: ExecCtxLike,
  wq: NonNullable<TgUpdate['widget_query']>,
): Promise<void> {
  const linked = await lookupLinkedUser(env.DB, wq.from.id)
  if (!linked) {
    await tgAnswerWidgetQuery(env, {
      widget_query_id: wq.id,
      data: JSON.stringify({ ok: false, msg: '請先綁定 Foodwho 帳號' }),
    })
    return
  }
  const isEn = linked.lang === 'en'

  let cmd: WidgetCommand | null = null
  try {
    cmd = JSON.parse(wq.data ?? '{}') as WidgetCommand
  } catch {
    cmd = null
  }
  if (!cmd?.id) {
    await tgAnswerWidgetQuery(env, {
      widget_query_id: wq.id,
      data: JSON.stringify({ ok: false, msg: 'Invalid request' }),
    })
    return
  }

  if (cmd.t === 'ord' && cmd.a) {
    const action = SHORT_TO_ACTION[cmd.a] as TransitionAction | undefined
    if (!action) {
      await tgAnswerWidgetQuery(env, {
        widget_query_id: wq.id,
        data: JSON.stringify({ ok: false, msg: 'Unknown action' }),
      })
      return
    }
    const res = await executeOrderTransition(env, ctx, {
      orderId: cmd.id,
      actorId: linked.user_id,
      action,
      mealPriceActual: typeof cmd.p === 'number' ? cmd.p : undefined,
    })
    if (!res.ok) {
      await tgAnswerWidgetQuery(env, {
        widget_query_id: wq.id,
        data: JSON.stringify({ ok: false, msg: isEn ? 'State changed' : '狀態已變更' }),
      })
      await syncTelegramOrderCards(env, cmd.id)
      return
    }
    const toast = (isEn ? TRANSITION_TOAST_EN : TRANSITION_TOAST_ZH)[action] ?? 'OK'
    await tgAnswerWidgetQuery(env, {
      widget_query_id: wq.id,
      data: JSON.stringify({ ok: true, msg: toast }),
    })
    return
  }

  if (cmd.t === 'qr' && typeof cmd.i === 'number') {
    const presets = QUICK_REPLY_PRESETS[isEn ? 'en' : 'zh-TW']
    const phrase = presets[cmd.i]
    if (!phrase) {
      await tgAnswerWidgetQuery(env, {
        widget_query_id: wq.id,
        data: JSON.stringify({ ok: false, msg: 'Invalid reply' }),
      })
      return
    }
    const res = await sendOrderChatMessage(env, ctx, {
      orderId: cmd.id,
      senderId: linked.user_id,
      senderName: linked.name,
      body: phrase,
    })
    await tgAnswerWidgetQuery(env, {
      widget_query_id: wq.id,
      data: JSON.stringify({
        ok: res.ok,
        msg: res.ok ? (isEn ? 'Sent!' : '已回覆！') : isEn ? 'Chat closed' : '無法傳訊',
      }),
    })
    return
  }

  await tgAnswerWidgetQuery(env, {
    widget_query_id: wq.id,
    data: JSON.stringify({ ok: false, msg: 'Unsupported' }),
  })
}

async function handleInlineQuery(
  env: Env,
  iq: NonNullable<TgUpdate['inline_query']>,
): Promise<void> {
  const linked = await lookupLinkedUser(env.DB, iq.from.id)
  const q = iq.query.trim().toLowerCase()
  const now = Date.now()

  const rows = await env.DB.prepare(
    `SELECT p.id, p.author_id, p.kind, p.body, p.cutoff_at, p.meet_at, p.status,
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
      WHERE p.hidden_at IS NULL
        AND p.status = 'open'
        AND (p.cutoff_at IS NULL OR p.cutoff_at >= ?)
      ORDER BY CASE WHEN p.author_id = ? THEN 0 ELSE 1 END, p.created_at DESC
      LIMIT 25`,
  )
    .bind(now, linked?.user_id ?? '')
    .all<{
      id: string
      author_id: string
      kind: 'offer' | 'request'
      body: string
      cutoff_at: number | null
      meet_at: number | null
      status: string
      area: string | null
      fee_offered: number | null
      capacity: number | null
      author_name: string
      store_name: string | null
      pickup_point_name: string | null
      pickup_visibility: string | null
      school_name: string | null
      join_count: number
      help_count: number
      claim_name: string | null
    }>()

  const filtered = (rows.results ?? []).filter((r) => {
    if (!q) return true
    const hay = `${r.store_name ?? ''} ${r.body} ${r.author_name} ${r.area ?? ''}`.toLowerCase()
    return hay.includes(q)
  })

  const results: Record<string, unknown>[] = []
  const preferredMode = linked?.group_claim_mode ?? 'confirm'

  for (const r of filtered.slice(0, 12)) {
    const publicPost = {
      id: r.id,
      kind: r.kind,
      status: r.status,
      body: r.body,
      cutoff_at: r.cutoff_at,
      meet_at: r.meet_at,
      area: r.area,
      pickup_point_name: r.pickup_visibility === 'public' ? r.pickup_point_name : null,
      fee_offered: r.fee_offered,
      capacity: r.capacity,
      author_name: r.author_name,
      store_name: r.store_name,
      school_name: r.school_name,
      join_count: Number(r.join_count ?? 0),
      help_count: Number(r.help_count ?? 0),
      claim_name: r.claim_name ?? null,
    }

    const headline = r.store_name || r.body.replace(/\s+/g, ' ').slice(0, 26)
    const isOwnRequest = r.kind === 'request' && linked?.user_id === r.author_id

    if (isOwnRequest) {
      // Offer BOTH Mode A (quick claim) & Mode B (confirm in Mini App), ordered by user's default preference
      const modes: ('quick' | 'confirm')[] =
        preferredMode === 'quick' ? ['quick', 'confirm'] : ['confirm', 'quick']
      for (const m of modes) {
        const card = renderGroupPostCard(env, publicPost, m)
        results.push({
          type: 'article',
          id: `p:${m === 'quick' ? 'q' : 'c'}:${r.id}`,
          title:
            m === 'quick'
              ? `⚡ [求代買・一鍵快搶] ${headline}`
              : `🛡 [求代買・進 App 確認] ${headline}`,
          description: r.body.replace(/\s+/g, ' ').slice(0, 90),
          input_message_content: {
            message_text: card.text,
            parse_mode: 'HTML',
            disable_web_page_preview: true,
          },
          reply_markup: card.reply_markup,
        })
      }
    } else {
      const card = renderGroupPostCard(env, publicPost, 'confirm')
      results.push({
        type: 'article',
        id: `p:c:${r.id}`,
        title: `${r.kind === 'offer' ? '🍱 [順路團]' : '🙋 [求代買]'} ${headline}`,
        description: `${r.author_name} · ${r.body.replace(/\s+/g, ' ').slice(0, 80)}`,
        input_message_content: {
          message_text: card.text,
          parse_mode: 'HTML',
          disable_web_page_preview: true,
        },
        reply_markup: card.reply_markup,
      })
    }
  }

  await tgAnswerInlineQuery(env, {
    inline_query_id: iq.id,
    results: results.slice(0, 20),
    cache_time: 5,
    is_personal: true,
    button: {
      text: '➕ 開啟 Foodwho 發起新團',
      web_app: { url: telegramWebAppUrl(env, '/publish') },
    },
  })
}

async function handleChosenInlineResult(
  env: Env,
  chosen: NonNullable<TgUpdate['chosen_inline_result']>,
): Promise<void> {
  if (!chosen.inline_message_id) return
  // result_id format: p:<q|c>:<postId>
  const match = chosen.result_id.match(/^p:(q|c):(.+)$/)
  if (!match) return
  const claimMode: 'quick' | 'confirm' = match[1] === 'q' ? 'quick' : 'confirm'
  const postId = match[2]
  const linked = await lookupLinkedUser(env.DB, chosen.from.id)
  const now = Date.now()
  await env.DB.prepare(
    `INSERT INTO telegram_post_cards (inline_message_id, post_id, shared_by_user_id, render_mode, claim_mode, created_at, updated_at)
     VALUES (?, ?, ?, 'card', ?, ?, ?)
     ON CONFLICT (inline_message_id) DO UPDATE SET
       claim_mode = excluded.claim_mode,
       updated_at = excluded.updated_at`,
  )
    .bind(chosen.inline_message_id, postId, linked?.user_id ?? null, claimMode, now, now)
    .run()
    .catch(() => {})
}
