/**
 * Context-aware Local AI smart quick replies + role/status fallback + KV helpers
 * shared by both Telegram Bot notifications and the Mini App / Web OrderChatPanel.
 *
 * Design:
 * - Local AI (`AI_CUSTOM_*`) first via `complete()`, Workers AI fallback.
 * - Strictly non-blocking & bounded timeout: falls back instantaneously to
 *   role × status presets on timeout or provider error.
 * - Cached in KV by `(orderId, lastMessageId, viewerRole, lang)` so opening
 *   the Mini App chat right after receiving a Telegram alert paints chips in ~5ms.
 */

import { complete } from './complete.ts'

export type SmartReplyRole = 'buyer' | 'runner'
export type SmartReplyLang = 'zh-TW' | 'en'

export type SmartReplyContextMessage = {
  senderRole: SmartReplyRole
  senderName: string
  body: string
}

export type SmartReplyInput = {
  orderId: string
  viewerRole: SmartReplyRole
  orderStatus: string
  storeOrTitle: string
  itemText: string | null
  note: string | null
  pickupPointName: string | null
  lang: string
  lastMessageId: string | null
  lastSenderRole: SmartReplyRole | null
  recentMessages: SmartReplyContextMessage[]
  timeoutMs?: number
}

export type SmartReplyResult = {
  replies: string[]
  source: 'ai' | 'preset'
}

export function fallbackQuickReplies(
  role: SmartReplyRole,
  status: string,
  lang: string,
): string[] {
  const isEn = lang === 'en'
  if (role === 'runner') {
    switch (status) {
      case 'buying':
        return isEn
          ? ['Buying right now!', 'Short wait in line', 'Sold out—swap ok?']
          : ['正在買了！', '現場要等一下下', '這個賣完了要換嗎？']
      case 'bought':
        return isEn
          ? ['Bought it, heading back!', 'About 10 min to pickup', 'Got it, no problem!']
          : ['買好了，正在回去！', '大約 10 分鐘到', '收到，沒問題！']
      case 'at_pickup':
        return isEn
          ? ["I'm at pickup now!", 'Waiting at the spot', 'No rush, take your time']
          : ['我到取貨點囉！', '我在這邊等你', '不急，慢慢來就好']
      case 'picked_up':
      case 'settled':
        return isEn
          ? ["You're welcome!", 'No problem!', 'See you next run!']
          : ['不客氣！', '好的沒問題～', '下次再一起揪！']
      default: // requested, accepted
        return isEn
          ? ['Got it, no problem!', "Sure, I'll grab it soon", "I'll update you shortly"]
          : ['收到，沒問題！', '好的，等一下幫你買', '了解，買好跟你說']
    }
  }

  // Buyer role
  switch (status) {
    case 'buying':
      return isEn
        ? ['Thanks, appreciate it!', 'No rush at all', 'Any similar swap works']
        : ['好的，麻煩你了！', '沒關係不用急', '賣完換類似的就好']
    case 'bought':
      return isEn
        ? ['Awesome, thank you!', 'Got it, ready to pick up', 'Thanks, see you soon!']
        : ['太好了謝謝你！', '收到，我準備去拿', '辛苦了，等等見！']
    case 'at_pickup':
      return isEn
        ? ['On my way right now!', 'Sorry, 3 min away!', 'Thanks so much!']
        : ['好，我馬上去拿！', '晚 3 分鐘到不好意思！', '辛苦了，謝謝你！']
    case 'picked_up':
    case 'settled':
      return isEn
        ? ['Got it, thank you!', 'Thanks so much!', 'Really appreciate it!']
        : ['拿到了，非常感謝！', '辛苦了，謝謝你！', '大感謝！']
    default: // requested, accepted
      return isEn
        ? ['Sounds good, thanks!', 'Thanks for picking up!', 'No problem!']
        : ['好的，麻煩你了！', '謝謝你幫買～', '好的沒問題！']
  }
}

export function parseSmartRepliesJson(raw: string, maxItems = 3): string[] {
  // Strip <think>...</think> blocks emitted by reasoning models and markdown fences
  const stripped = raw
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/```(?:json)?/gi, '')
    .replace(/```/g, '')
    .trim()

  const candidates: string[] = []
  const jsonMatch = stripped.match(/\{[\s\S]*\}/) || stripped.match(/\[[\s\S]*\]/)
  if (jsonMatch) {
    try {
      const parsed = JSON.parse(jsonMatch[0]) as unknown
      const arr = Array.isArray(parsed)
        ? parsed
        : parsed && typeof parsed === 'object' && Array.isArray((parsed as { replies?: unknown }).replies)
          ? (parsed as { replies: unknown[] }).replies
          : []
      for (const item of arr) {
        if (typeof item === 'string') candidates.push(item)
      }
    } catch {
      /* fallback line parsing below */
    }
  }

  const out: string[] = []
  const seen = new Set<string>()
  for (const rawItem of candidates) {
    const cleaned = rawItem
      .replace(/^[\d.\-*•\s"'「『]+/, '')
      .replace(/["'」』\s]+$/, '')
      .replace(/\s+/g, ' ')
      .trim()
    if (cleaned.length < 2 || cleaned.length > 26) continue
    const key = cleaned.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push(cleaned)
    if (out.length >= maxItems) break
  }
  return out
}

function smartReplyCacheKey(
  orderId: string,
  lastMessageId: string | null,
  role: SmartReplyRole,
  lang: SmartReplyLang,
): string {
  return `srep:v1:${orderId}:${lastMessageId ?? 'none'}:${role}:${lang}`
}

/**
 * Generate 3 concise, natural contextual quick replies using Local AI (with KV cache
 * and instant role × status preset fallback).
 */
export async function getOrderSmartReplies(
  env: Env,
  input: SmartReplyInput,
): Promise<SmartReplyResult> {
  const lang: SmartReplyLang = input.lang === 'en' ? 'en' : 'zh-TW'
  const fallback = fallbackQuickReplies(input.viewerRole, input.orderStatus, lang)

  // Only invoke AI when the counterparty sent the latest message
  if (
    input.recentMessages.length === 0 ||
    !input.lastMessageId ||
    input.lastSenderRole === input.viewerRole
  ) {
    return { replies: fallback, source: 'preset' }
  }

  const cacheKey = smartReplyCacheKey(input.orderId, input.lastMessageId, input.viewerRole, lang)
  try {
    const cached = await env.CACHE.get(cacheKey)
    if (cached) {
      const parsed = JSON.parse(cached) as SmartReplyResult
      if (Array.isArray(parsed?.replies) && parsed.replies.length >= 2) {
        return parsed
      }
    }
  } catch {
    /* ignore KV read issues */
  }

  const roleDesc =
    input.viewerRole === 'runner'
      ? '跑腿者（幫忙代買、帶餐的人）'
      : '買家（點餐、等待取餐的人）'
  const cpDesc = input.viewerRole === 'runner' ? '買家' : '跑腿者'
  const transcript = input.recentMessages
    .slice(-6)
    .map((m) => `${m.senderRole === input.viewerRole ? '我' : cpDesc}(${m.senderName}): ${m.body.slice(0, 140)}`)
    .join('\n')

  const systemPrompt =
    lang === 'en'
      ? [
          'You generate 3 ultra-short, natural, context-aware quick-reply button options for a campus meal-run order chat (Foodwho).',
          'App facts you may use if asked: users link Telegram or email in Settings or on the Login page; meal & errand fees are settled directly at pickup (platform does not collect money).',
          'Rules:',
          '- Respond strictly from the perspective of the RECIPIENT role (Runner vs Buyer). Never mix up roles.',
          '- Match the actual question/message directly (e.g., if they ask how to do something, give helpful answers; if they say "no thanks", give polite acknowledgments).',
          '- Each reply MUST be <= 24 characters, natural casual English, no quotes.',
          '- Output ONLY valid JSON: {"replies":["...","...","..."]}.',
        ].join('\n')
      : [
          '你是 Foodwho 校園代買／順路團訂單聊天的「智慧快捷回覆」產生器，要幫使用者產生 3 個可直接點選送出的短回覆按鈕。',
          'Foodwho 平台常識（若對方問到操作問題可參考）：可在「設定頁」點連結 Telegram，或在登入頁輸入信箱收 6 位數驗證碼綁定；餐費與跑腿費於面交時雙方自行收付。',
          '嚴格規則：',
          '- 必須完全站在「我方角色」（跑腿者或買家）的角度回覆，絕不可搞混角色（例如跑腿者絕不會說「好，我馬上去拿」）。',
          '- 必須針對「對方最後一句話」給出真正實用、切題的回覆（例如對方問問題就給簡短解答或安撫；對方說不用謝謝就給禮貌回應）。',
          '- 每則回覆必須是自然臺灣繁體中文口語、簡短精準（2～13 個中文字，不可超過 14 字），不要加引號或編號。',
          '- 只輸出合法 JSON：{"replies":["回覆1","回覆2","回覆3"]}。',
        ].join('\n')

  const userPrompt = [
    `我方角色：${roleDesc}`,
    `訂單狀態：${input.orderStatus}`,
    `店家／標題：${input.storeOrTitle}`,
    input.itemText ? `品項：${input.itemText}${input.note ? `（${input.note}）` : ''}` : null,
    input.pickupPointName ? `取貨點：${input.pickupPointName}` : null,
    '最近對話：',
    transcript,
  ]
    .filter(Boolean)
    .join('\n')

  try {
    const raw = await complete(
      env,
      [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userPrompt },
      ],
      {
        jsonMode: true,
        maxTokens: 1024,
        timeoutMs: input.timeoutMs ?? 6500,
        retries: 1,
      },
    )
    const parsed = parseSmartRepliesJson(raw, 3)
    if (parsed.length >= 2) {
      const result: SmartReplyResult = { replies: parsed, source: 'ai' }
      await env.CACHE.put(cacheKey, JSON.stringify(result), { expirationTtl: 3600 }).catch(() => {})
      return result
    }
  } catch (err) {
    console.warn('[smart-reply] AI fallback to preset', String(err).slice(0, 140))
  }

  return { replies: fallback, source: 'preset' }
}

// ---------- KV helpers for Telegram short callback tokens & swipe-to-reply ----------

export type StoredSmartReplyToken = {
  orderId: string
  replies: string[]
  senderName?: string
  storeOrTitle?: string
  preview?: string
}

export async function storeTelegramSmartReplyToken(
  env: Env,
  data: StoredSmartReplyToken,
): Promise<string> {
  const token = crypto.randomUUID().replace(/-/g, '').slice(0, 10)
  await env.CACHE.put(`tg:srep:${token}`, JSON.stringify(data), { expirationTtl: 86_400 }).catch(
    () => {},
  )
  return token
}

export async function loadTelegramSmartReplyToken(
  env: Env,
  token: string,
): Promise<StoredSmartReplyToken | null> {
  try {
    const raw = await env.CACHE.get(`tg:srep:${token}`)
    if (!raw) return null
    return JSON.parse(raw) as StoredSmartReplyToken
  } catch {
    return null
  }
}

export type TelegramReplyContext = {
  orderId: string
  counterpartyName: string
  storeOrTitle: string
}

export async function storeTelegramReplyContext(
  env: Env,
  chatId: string | number,
  messageId: number,
  ctx: TelegramReplyContext,
): Promise<void> {
  await env.CACHE.put(`tg:replyctx:${chatId}:${messageId}`, JSON.stringify(ctx), {
    expirationTtl: 172_800, // 48 hours
  }).catch(() => {})
}

export async function loadTelegramReplyContext(
  env: Env,
  chatId: string | number,
  messageId: number,
): Promise<TelegramReplyContext | null> {
  try {
    const raw = await env.CACHE.get(`tg:replyctx:${chatId}:${messageId}`)
    if (!raw) return null
    return JSON.parse(raw) as TelegramReplyContext
  } catch {
    return null
  }
}

/**
 * Helper to fetch recent messages + metadata for an order from D1 for smart reply generation.
 */
export async function loadOrderSmartReplyContext(
  db: D1Database,
  orderId: string,
  viewerUserId: string,
  langOverride?: string,
): Promise<SmartReplyInput | null> {
  const row = await db
    .prepare(
      `SELECT o.id, o.buyer_id, o.runner_id, o.status, o.item_text, o.note,
              COALESCE(s.canonical_name, p.body, pr.body, 'Foodwho') AS title,
              pp.name AS pickup_point_name,
              bu.lang AS buyer_lang, ru.lang AS runner_lang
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
    .first<{
      id: string
      buyer_id: string
      runner_id: string
      status: string
      item_text: string | null
      note: string | null
      title: string
      pickup_point_name: string | null
      buyer_lang: string | null
      runner_lang: string | null
    }>()
  if (!row) return null
  const viewerRole: SmartReplyRole | null =
    row.buyer_id === viewerUserId ? 'buyer' : row.runner_id === viewerUserId ? 'runner' : null
  if (!viewerRole) return null

  const msgRows = await db
    .prepare(
      `SELECT m.id, m.sender_id, m.body, u.name AS sender_name
         FROM messages m
         JOIN conversations cv ON cv.id = m.conversation_id
         JOIN user u ON u.id = m.sender_id
        WHERE cv.order_id = ?
        ORDER BY m.created_at DESC LIMIT 6`,
    )
    .bind(orderId)
    .all<{ id: string; sender_id: string; body: string; sender_name: string }>()

  const ordered = (msgRows.results ?? []).reverse()
  const last = ordered[ordered.length - 1]
  const recentMessages: SmartReplyContextMessage[] = ordered.map((m) => ({
    senderRole: m.sender_id === row.buyer_id ? 'buyer' : 'runner',
    senderName: m.sender_name,
    body: m.body,
  }))

  const lang =
    langOverride || (viewerRole === 'buyer' ? row.buyer_lang : row.runner_lang) || 'zh-TW'

  return {
    orderId: row.id,
    viewerRole,
    orderStatus: row.status,
    storeOrTitle: row.title.replace(/\s+/g, ' ').trim().slice(0, 28),
    itemText: row.item_text,
    note: row.note,
    pickupPointName: row.pickup_point_name,
    lang,
    lastMessageId: last?.id ?? null,
    lastSenderRole: last ? (last.sender_id === row.buyer_id ? 'buyer' : 'runner') : null,
    recentMessages,
  }
}
