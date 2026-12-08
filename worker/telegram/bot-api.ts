/**
 * Lightweight Cloudflare Workers fetch client for Telegram Bot API (incl. 10.4 Widgets).
 * Zero external dependencies; structured error taxonomy for auto-fallback & cleanup.
 */

export type TgInlineKeyboardButton = {
  text: string
  callback_data?: string
  url?: string
  web_app?: { url: string }
  switch_inline_query?: string
  switch_inline_query_current_chat?: string
}

export type TgInlineKeyboardMarkup = {
  inline_keyboard: TgInlineKeyboardButton[][]
}

export type TgForceReply = {
  force_reply: true
  input_field_placeholder?: string
  selective?: boolean
}

export type TgApiResult<T = unknown> =
  | { ok: true; result: T }
  | {
      ok: false
      errorCode?: number
      description?: string
      widgetNotAllowed?: boolean
      notModified?: boolean
      botBlocked?: boolean
      messageNotFound?: boolean
      notConfigured?: boolean
    }

const DEFAULT_API_BASE = 'https://api.telegram.org'
const TG_TIMEOUT_MS = 10_000

function buildEndpoint(env: Env, method: string): string | null {
  const token = env.TELEGRAM_BOT_TOKEN?.trim()
  if (!token) return null
  const rawBase = (env.TELEGRAM_API_BASE || DEFAULT_API_BASE).replace(/\/+$/, '')
  // Support Telegram Test Server base e.g. "https://api.telegram.org/test"
  if (rawBase.endsWith('/test')) {
    const host = rawBase.slice(0, -5)
    return `${host}/bot${token}/test/${method}`
  }
  return `${rawBase}/bot${token}/${method}`
}

export async function tgApiCall<T = unknown>(
  env: Env,
  method: string,
  payload: Record<string, unknown>,
): Promise<TgApiResult<T>> {
  const url = buildEndpoint(env, method)
  if (!url) return { ok: false, notConfigured: true }

  let res: Response
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(TG_TIMEOUT_MS),
    })
  } catch (err) {
    return { ok: false, description: `network_error: ${String(err).slice(0, 140)}` }
  }

  let json: { ok?: boolean; result?: T; error_code?: number; description?: string } | null = null
  try {
    json = (await res.json()) as {
      ok?: boolean
      result?: T
      error_code?: number
      description?: string
    }
  } catch {
    return { ok: false, errorCode: res.status, description: `http_${res.status}` }
  }

  if (json?.ok) {
    return { ok: true, result: json.result as T }
  }

  const desc = json?.description ?? `http_${res.status}`
  const lower = desc.toLowerCase()
  return {
    ok: false,
    errorCode: json?.error_code ?? res.status,
    description: desc,
    widgetNotAllowed:
      desc.includes('INPUT_MEDIA_WIDGET_NOT_ALLOWED') ||
      lower.includes('widget_not_allowed') ||
      lower.includes('widgets are not allowed'),
    notModified: lower.includes('message is not modified'),
    botBlocked:
      json?.error_code === 403 &&
      (lower.includes('blocked by the user') ||
        lower.includes('user is deactivated') ||
        lower.includes('chat not found')),
    messageNotFound:
      lower.includes('message to edit not found') ||
      lower.includes('message_id_invalid'),
  }
}

export type TgSentMessage = {
  message_id: number
  chat: { id: number }
}

export function tgSendMessage(
  env: Env,
  params: {
    chat_id: string | number
    text: string
    parse_mode?: 'HTML'
    reply_markup?: TgInlineKeyboardMarkup | TgForceReply
    disable_web_page_preview?: boolean
    reply_parameters?: { message_id: number; allow_sending_without_reply?: boolean }
  },
) {
  return tgApiCall<TgSentMessage>(env, 'sendMessage', {
    parse_mode: 'HTML',
    disable_web_page_preview: true,
    ...params,
  })
}

export function tgEditMessageReplyMarkup(
  env: Env,
  params: {
    chat_id?: string | number
    message_id?: number
    inline_message_id?: string
    reply_markup: TgInlineKeyboardMarkup
  },
) {
  return tgApiCall<TgSentMessage | boolean>(env, 'editMessageReplyMarkup', params)
}

export function tgEditMessageText(
  env: Env,
  params: {
    chat_id?: string | number
    message_id?: number
    inline_message_id?: string
    text: string
    parse_mode?: 'HTML'
    reply_markup?: TgInlineKeyboardMarkup
    disable_web_page_preview?: boolean
  },
) {
  return tgApiCall<TgSentMessage | boolean>(env, 'editMessageText', {
    parse_mode: 'HTML',
    disable_web_page_preview: true,
    ...params,
  })
}

export function tgAnswerCallbackQuery(
  env: Env,
  params: {
    callback_query_id: string
    text?: string
    show_alert?: boolean
    url?: string
  },
) {
  return tgApiCall<boolean>(env, 'answerCallbackQuery', params)
}

export function tgAnswerInlineQuery(
  env: Env,
  params: {
    inline_query_id: string
    results: Record<string, unknown>[]
    cache_time?: number
    is_personal?: boolean
    button?: { text: string; web_app?: { url: string }; start_parameter?: string }
  },
) {
  return tgApiCall<boolean>(env, 'answerInlineQuery', params)
}

export function tgSavePreparedInlineMessage(
  env: Env,
  params: {
    user_id: number | string
    result: Record<string, unknown>
    allow_user_chats?: boolean
    allow_bot_chats?: boolean
    allow_group_chats?: boolean
    allow_channel_chats?: boolean
  },
) {
  return tgApiCall<{ id: string; expiration_date: number }>(
    env,
    'savePreparedInlineMessage',
    {
      allow_user_chats: true,
      allow_group_chats: true,
      allow_channel_chats: true,
      ...params,
    },
  )
}

// ---------- Bot API 10.4 Native HTML Message Widgets ----------

export function tgSendWidget(
  env: Env,
  params: {
    chat_id: string | number
    html: string
    chat_data?: string
    public_data?: string
    width?: number
    height?: number
    caption?: string
    parse_mode?: 'HTML'
    reply_markup?: TgInlineKeyboardMarkup
  },
) {
  return tgApiCall<TgSentMessage>(env, 'sendWidget', params)
}

export function tgEditMessageWidgetData(
  env: Env,
  params: {
    chat_id?: string | number
    message_id?: number
    inline_message_id?: string
    chat_data?: string
    public_data?: string
  },
) {
  return tgApiCall<TgSentMessage | boolean>(env, 'editMessageWidgetData', params)
}

export function tgAnswerWidgetQuery(
  env: Env,
  params: {
    widget_query_id: string
    data?: string
  },
) {
  return tgApiCall<boolean>(env, 'answerWidgetQuery', params)
}

export function tgSetMyCommands(
  env: Env,
  commands: { command: string; description: string }[],
) {
  return tgApiCall<boolean>(env, 'setMyCommands', { commands })
}

export function tgSetChatMenuButton(
  env: Env,
  menu_button: { type: 'web_app'; text: string; web_app: { url: string } },
) {
  return tgApiCall<boolean>(env, 'setChatMenuButton', { menu_button })
}
