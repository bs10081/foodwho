/**
 * Outbound email transport (A′, 2026-10-27 production activation).
 *
 * Why not SMTP: workerd's node:net path fails against CNAME-chained SMTP
 * hosts ("Invalid IP address: <cname target>" — observed live against
 * smtp.resend.com), and nodemailer is fundamentally incompatible with
 * cloudflare:sockets ("this._socket.on is not a function" — observed live).
 * Both attempts exhausted the first three production sends. The supported
 * path is therefore the provider's HTTPS API via native fetch, which never
 * touches node:net/sockets. nodemailer is kept in package.json but unused.
 *
 * Scope (PM/Consultant decision): ONLY Resend. smtp.host must be exactly
 * `smtp.resend.com`; any other configured host fails explicitly with
 * EmailTransportUnsupportedError (never a silent success). smtp.port /
 * smtp.secure / smtp.username are retained in the admin config but unused
 * on this path. The decrypted smtp.password value IS the Resend API key
 * (Resend's SMTP password is the API key), used here as the Bearer token.
 *
 * Failure taxonomy (must line up with the queue/outbox semantics):
 * - transient (queue retries): HTTP 429 / 5xx / network / timeout,
 *   409 concurrent_idempotent_requests, and 2xx-without-id (the provider
 *   likely accepted; resending risks a duplicate more than stopping does,
 *   but we never claim accepted without an id),
 * - permanent (stop retrying): 401/403 (key missing/invalid), 400/422
 *   (invalid payload/domain), 409 invalid_idempotent_request, and a
 *   configured-but-undecryptable/missing API key. Logged with status +
 *   provider error NAME ONLY — never the response body, which can carry
 *   addresses or other sensitive content.
 *
 * Provider idempotency (Resend docs "Idempotency Keys"): an Idempotency-Key
 * header is deduplicated for 24h; a replay returns the ORIGINAL response
 * without sending again. We derive stable keys (notification row id /
 * magic-link token), which closes most of the old "sent but crashed before
 * recording" duplicate window. Exactly-once still cannot be promised:
 * retries after the 24h window, or a crash between provider-accept and our
 * bookkeeping outside the same key, can resend.
 */

export type EmailJob = { type: 'magic_link'; to: string; url: string; code?: string }

export type MailInput = {
  to: string
  subject: string
  text: string
  html?: string
  /** Stable per logical email; reused across retries so Resend dedupes. */
  idempotencyKey?: string
}

/** Raised when an email is asked for but SMTP has not been configured.
 *  Decision C (2026-10-26): no silent success — callers and the queue must
 *  see an explicit, debuggable failure until smtp.* is set in app_config. */
export class EmailNotConfiguredError extends Error {
  constructor() {
    super(
      'email_not_configured: 發信未啟用（SMTP 未設定）— ' +
        '請管理員於 /settings 或 app_config 設定 smtp.*（需 SMTP_ENC_KEY）；' +
        '開通前可用 GET /api/_bootstrap/magic-link 取登入連結。',
    )
    this.name = 'EmailNotConfiguredError'
  }
}

/**
 * Permanent (non-retryable) send failure: the request is well-formed but the
 * provider configuration/credentials/domain are wrong, or the transport for
 * this host is not supported on Workers. Carries ONLY safe details (status,
 * provider error name) — never the provider response body.
 */
export class EmailPermanentError extends Error {
  readonly reason: string
  constructor(reason: string) {
    super(`email_permanent_failure: ${reason}`)
    this.name = 'EmailPermanentError'
    this.reason = reason
  }
}

/** Configured host that this Workers transport cannot serve. Permanent. */
export class EmailTransportUnsupportedError extends EmailPermanentError {
  constructor(host: string) {
    super(
      `smtp_transport_unsupported_on_workers: host "${host}" — ` +
        '目前僅支援 smtp.resend.com（Resend HTTPS API）。',
    )
    this.name = 'EmailTransportUnsupportedError'
  }
}

/** Transient send failure (429/5xx/network/timeout) — safe to log & retry. */
export class EmailTransientError extends Error {
  readonly reason: string
  constructor(reason: string) {
    super(`email_send_failed_transient: ${reason}`)
    this.name = 'EmailTransientError'
    this.reason = reason
  }
}

/** Mask the magic-link token so it never lands in logs or error output. */
export function redactUrlToken(url: string): string {
  try {
    const u = new URL(url)
    if (u.searchParams.has('token')) u.searchParams.set('token', '[redacted]')
    return u.toString()
  } catch {
    return url.replace(/([?&]token=)[^&\s]+/g, '$1[redacted]')
  }
}

/** Stable idempotency key for a magic-link email: the same verify URL token
 *  is reused across queue retries of the same job, so a replayed request is
 *  deduplicated by Resend instead of sending a second email. */
export function magicLinkIdempotencyKey(url: string): string | undefined {
  try {
    const token = new URL(url).searchParams.get('token')
    return token ? `magic-link/${token}` : undefined
  } catch {
    return undefined
  }
}

const RESEND_HOST = 'smtp.resend.com'
const RESEND_API_URL = 'https://api.resend.com/emails'
const RESEND_TIMEOUT_MS = 15_000

// Load lazily so this module has no import cycle pressure and tests can
// configure app_config rows directly.
async function loadSmtpConfigLazy(env: Env) {
  const { loadSmtpConfig } = await import('./config.ts')
  return loadSmtpConfig(env)
}

export async function sendMail(env: Env, mail: MailInput): Promise<void> {
  const cfg = await loadSmtpConfigLazy(env)
  if (!cfg) {
    // No SMTP -> fail loudly (queue will retry, API returns 503 upstream).
    // Log routing metadata ONLY: the body/URL of a magic-link mail
    // carries the sign-in token, which must never reach logs.
    console.warn('[email:not-configured]', JSON.stringify({ to: mail.to, subject: mail.subject }))
    throw new EmailNotConfiguredError()
  }
  if (cfg.host.trim().toLowerCase() !== RESEND_HOST) {
    // Explicit, permanent, observable: never pretend success for a host we
    // cannot serve from Workers.
    console.error('[email:transport-unsupported]', JSON.stringify({ host: cfg.host }))
    throw new EmailTransportUnsupportedError(cfg.host)
  }
  if (!cfg.password) {
    // Configured but the API key is missing or fails to decrypt with
    // SMTP_ENC_KEY — an invalid configuration, NOT a success and NOT a
    // silently-skipped email.
    console.error('[email:key-unavailable]', JSON.stringify({ reason: 'missing-or-undecryptable' }))
    throw new EmailPermanentError('api_key_missing_or_undecryptable')
  }

  const headers: Record<string, string> = {
    Authorization: `Bearer ${cfg.password}`,
    'Content-Type': 'application/json',
    // Resend rejects requests without User-Agent (403, error 1010). The
    // Workers runtime supplies one automatically; we set it explicitly so
    // the contract does not depend on runtime defaults.
    'User-Agent': 'foodwho/1.0 (cloudflare-worker)',
  }
  if (mail.idempotencyKey) headers['Idempotency-Key'] = mail.idempotencyKey

  const body: Record<string, string> = {
    from: cfg.from,
    to: mail.to,
    subject: mail.subject,
    text: mail.text,
  }
  if (mail.html) body.html = mail.html

  let res: Response
  try {
    res = await fetch(RESEND_API_URL, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(RESEND_TIMEOUT_MS),
    })
  } catch (err) {
    // network error / timeout — transient by definition. Message is from
    // fetch itself and cannot contain the response or the mail contents.
    throw new EmailTransientError(`network_or_timeout: ${String(err).slice(0, 160)}`)
  }

  if (res.ok) {
    let id: string | undefined
    try {
      const json = (await res.json()) as { id?: string }
      id = typeof json.id === 'string' && json.id.length > 0 ? json.id : undefined
    } catch {
      id = undefined
    }
    if (!id) {
      // 2xx but no provider id: we may NOT claim provider-accepted. The send
      // probably succeeded, so a retry is the lesser risk (idempotency key
      // makes the replay a no-op within 24h). Treat as transient.
      throw new EmailTransientError('provider_accepted_without_id')
    }
    // Provider accepted. Only the provider id is logged (safe lookup key in
    // the Resend dashboard); never the response body.
    console.log('[email:provider-accepted]', JSON.stringify({ id }))
    return
  }

  // Error classification from status + provider error name ONLY.
  let name: string | undefined
  try {
    const j = (await res.json()) as { name?: string }
    name = typeof j.name === 'string' ? j.name : undefined
  } catch {
    name = undefined
  }
  const status = res.status
  if (status === 429 || status >= 500) {
    throw new EmailTransientError(`http_${status}${name ? `/${name}` : ''}`)
  }
  if (status === 409 && name === 'concurrent_idempotent_requests') {
    // The same request is in flight — retrying later gets the original
    // response. Transient, and safe thanks to the shared idempotency key.
    throw new EmailTransientError('concurrent_idempotent_requests')
  }
  // 400 (incl. invalid_idempotency_key / invalid_idempotent_request), 401,
  // 403, 404, 422: permanent configuration or request defects.
  throw new EmailPermanentError(`http_${status}${name ? `/${name}` : ''}`)
}

// ---------- templates ----------

const LOGIN_SUBJECT = 'Foodwho 登入驗證碼與連結 / Sign in'

export function loginEmailText(url: string, code?: string): string {
  if (code) {
    return [
      `你的 Foodwho 登入驗證碼（10 分鐘內有效）：${code}`,
      '（若你在 App 內建瀏覽器開啟，例如 Muse，請直接回到原頁面輸入上方 6 位數驗證碼登入）',
      '',
      '或是直接點選單次登入連結（15 分鐘內有效）：',
      url,
      '',
      '---',
      `Your Foodwho sign-in code (valid 10 minutes): ${code}`,
      '(Recommended when opening inside an in-app browser like Muse)',
      '',
      'Or open this one-time sign-in link (valid 15 minutes):',
      url,
    ].join('\n')
  }
  return [
    '你的 Foodwho 登入連結（15 分鐘內有效）：',
    url,
    '',
    'Your Foodwho sign-in link (valid 15 minutes):',
    url,
  ].join('\n')
}

export async function sendLoginEmail(env: Env, to: string, url: string, code?: string): Promise<void> {
  const esc = (s: string) =>
    s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
  const appHost = (() => {
    try {
      return new URL(env.APP_URL || url).host
    } catch {
      return 'foodwho.shareby.cc'
    }
  })()
  const subject = code ? `Foodwho 登入驗證碼：${code}` : LOGIN_SUBJECT
  const html = code
    ? `<!doctype html>
<html lang="zh-TW">
<body style="margin:0;padding:0;background:#f5f5f4;font-family:-apple-system,BlinkMacSystemFont,'Noto Sans TC','Segoe UI',Roboto,sans-serif;color:#111827;">
  <div style="max-width:560px;margin:0 auto;background:#ffffff;border-top:6px solid #ea580c;">
    <div style="padding:28px 28px 36px;">
      <div style="font-size:17px;font-weight:800;letter-spacing:0.04em;color:#111827;margin:0 0 28px;">
        <span style="color:#ea580c;">●</span> FOODWHO
      </div>

      <h1 style="margin:0 0 14px;font-size:18px;font-weight:700;line-height:1.4;color:#111827;">
        你的 Foodwho 登入驗證碼
      </h1>
      <div style="margin:0 0 16px;font-size:32px;font-weight:400;letter-spacing:0.04em;line-height:1.2;color:#111827;font-variant-numeric:tabular-nums;">
        ${esc(code)}
      </div>
      <p style="margin:0 0 32px;font-size:14px;line-height:1.6;color:#374151;">
        此驗證碼將於 10 分鐘後失效，或於你重新索取新驗證碼時失效。<br/>
        <span style="color:#6b7280;font-size:12px;">在 App 內建瀏覽器（如 Muse）開啟時，建議直接輸入上方驗證碼登入。</span>
      </p>

      <h2 style="margin:0 0 6px;font-size:17px;font-weight:700;line-height:1.4;color:#111827;">
        不想輸入驗證碼？
      </h2>
      <p style="margin:0 0 18px;font-size:14px;line-height:1.6;color:#374151;">
        點選下方按鈕即可直接登入 ${esc(appHost)}（15 分鐘內有效）。
      </p>
      <div style="margin:0;">
        <a href="${esc(url)}" style="display:inline-block;padding:10px 28px;border-radius:6px;background:#ea580c;color:#ffffff;font-size:14px;font-weight:600;text-decoration:none;">
          立即登入
        </a>
      </div>
    </div>

    <div style="background:#f5f5f4;padding:20px 28px;text-align:center;">
      <p style="margin:0 0 6px;font-size:12px;color:#78716c;">
        Foodwho · <a href="https://${esc(appHost)}" style="color:#78716c;text-decoration:none;">${esc(appHost)}</a>
      </p>
      <p style="margin:0;font-size:11px;color:#a8a29e;">
        如果這不是你本人的操作，請直接忽略這封信。<br/>
        If you did not request this sign-in, you can safely ignore this email.
      </p>
    </div>
  </div>
</body>
</html>`
    : undefined

  await sendMail(env, {
    to,
    subject,
    text: loginEmailText(url, code),
    ...(html ? { html } : {}),
    idempotencyKey: magicLinkIdempotencyKey(url),
  })
}

export async function sendStudentVerifyEmail(
  env: Env,
  input: {
    id: string
    to: string
    schoolName: string
    otpCode: string
    confirmUrl: string
  },
): Promise<void> {
  const { id, to, schoolName, otpCode, confirmUrl } = input
  const subject = `Foodwho 學生身分驗證碼：${otpCode}`
  const text = [
    `你好，你正在進行「${schoolName}」的 Foodwho 學生認證。`,
    '',
    `方法一：在 Foodwho 頁面輸入這組 6 位數驗證碼：${otpCode}`,
    `方法二：直接點選下方連結完成認證（24 小時內有效）：`,
    confirmUrl,
    '',
    '如果這不是你本人的操作，請直接忽略這封信。',
    '',
    `---`,
    `Hi, you requested student verification for "${schoolName}" on Foodwho.`,
    `Option 1: Enter this 6-digit code in Foodwho: ${otpCode}`,
    `Option 2: Open this link to confirm (valid 24 hours): ${confirmUrl}`,
  ].join('\n')

  const esc = (s: string) =>
    s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

  const html = `<!doctype html>
<html lang="zh-TW">
<body style="margin:0;padding:24px;background:#faf8f5;font-family:-apple-system,BlinkMacSystemFont,'Noto Sans TC','Segoe UI',sans-serif;color:#1c1917;">
  <div style="max-width:480px;margin:0 auto;background:#ffffff;border:1px solid #e7e5e4;border-radius:20px;padding:28px;">
    <div style="font-size:13px;font-weight:700;color:#ea580c;letter-spacing:0.04em;">FOODWHO 學生認證</div>
    <h1 style="margin:8px 0 12px;font-size:20px;line-height:1.35;">確認你的「${esc(schoolName)}」學生身分</h1>
    <p style="margin:0 0 18px;font-size:14px;line-height:1.6;color:#57534e;">
      請在 Foodwho 頁面輸入下方 6 位數驗證碼，或直接點選按鈕完成認證（24 小時內有效）：
    </p>
    <div style="margin:0 0 20px;padding:16px;border-radius:14px;background:#fff7ed;border:1px solid #fed7aa;text-align:center;">
      <div style="font-size:11px;font-weight:600;color:#9a3412;margin-bottom:6px;">6 位數驗證碼</div>
      <div style="font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:30px;font-weight:800;letter-spacing:0.25em;color:#1c1917;">${esc(otpCode)}</div>
    </div>
    <div style="text-align:center;margin:0 0 22px;">
      <a href="${esc(confirmUrl)}" style="display:inline-block;padding:12px 24px;border-radius:12px;background:#ea580c;color:#ffffff;font-size:14px;font-weight:700;text-decoration:none;">立即完成學生認證</a>
    </div>
    <p style="margin:0;font-size:12px;line-height:1.6;color:#78716c;">
      若按鈕無法開啟，請複製此連結到瀏覽器：<br/>
      <span style="word-break:break-all;color:#57534e;">${esc(confirmUrl)}</span>
    </p>
    <hr style="border:none;border-top:1px solid #f5f5f4;margin:18px 0;" />
    <p style="margin:0;font-size:11px;color:#a8a29e;">
      如果這不是你本人的操作，請直接忽略這封信。<br/>
      If you did not request this verification, you can safely ignore this email.
    </p>
  </div>
</body>
</html>`

  await sendMail(env, {
    to,
    subject,
    text,
    html,
    idempotencyKey: `student-verify/${id}`,
  })
}

export async function sendTelegramLinkEmail(
  env: Env,
  input: {
    id: string
    to: string
    otpCode: string
    telegramName: string
  },
): Promise<void> {
  const { id, to, otpCode, telegramName } = input
  const subject = `Foodwho Telegram 帳號綁定驗證碼：${otpCode}`
  const text = [
    `你好，你正在將 Telegram 帳號「${telegramName}」綁定至既有的 Foodwho 帳號。`,
    '',
    `請在 Foodwho Telegram Mini App 內輸入這組 6 位數驗證碼（10 分鐘內有效）：${otpCode}`,
    '',
    '如果這不是你本人的操作，請直接忽略這封信，你的帳號不會受到任何影響。',
    '',
    '---',
    `Hi, you requested to link Telegram account "${telegramName}" to your existing Foodwho account.`,
    `Enter this 6-digit code in the Telegram Mini App (valid 10 minutes): ${otpCode}`,
  ].join('\n')

  const esc = (s: string) =>
    s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

  const html = `<!doctype html>
<html lang="zh-TW">
<body style="margin:0;padding:24px;background:#faf8f5;font-family:-apple-system,BlinkMacSystemFont,'Noto Sans TC','Segoe UI',sans-serif;color:#1c1917;">
  <div style="max-width:480px;margin:0 auto;background:#ffffff;border:1px solid #e7e5e4;border-radius:20px;padding:28px;">
    <div style="font-size:13px;font-weight:700;color:#ea580c;letter-spacing:0.04em;">FOODWHO × TELEGRAM</div>
    <h1 style="margin:8px 0 12px;font-size:20px;line-height:1.35;">綁定你的 Telegram 帳號</h1>
    <p style="margin:0 0 18px;font-size:14px;line-height:1.6;color:#57534e;">
      你正在將 Telegram 帳號 <strong>${esc(telegramName)}</strong> 連結至既有的 Foodwho 帳號，請在 Telegram Mini App 輸入以下 6 位數驗證碼（10 分鐘內有效）：
    </p>
    <div style="margin:0 0 20px;padding:16px;border-radius:14px;background:#fff7ed;border:1px solid #fed7aa;text-align:center;">
      <div style="font-size:11px;font-weight:600;color:#9a3412;margin-bottom:6px;">6 位數綁定驗證碼</div>
      <div style="font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:30px;font-weight:800;letter-spacing:0.25em;color:#1c1917;">${esc(otpCode)}</div>
    </div>
    <p style="margin:0;font-size:11px;color:#a8a29e;">
      如果這不是你本人的操作，請直接忽略這封信。<br/>
      If you did not request this, you can safely ignore this email.
    </p>
  </div>
</body>
</html>`

  await sendMail(env, {
    to,
    subject,
    text,
    html,
    idempotencyKey: `tg-link/${id}`,
  })
}

export async function runEmailJob(env: Env, job: EmailJob): Promise<void> {
  switch (job.type) {
    case 'magic_link':
      await sendLoginEmail(env, job.to, job.url, job.code)
      return
  }
}
