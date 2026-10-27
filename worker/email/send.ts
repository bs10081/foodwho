import { createTransport } from 'nodemailer'
import { connect } from 'cloudflare:sockets'
import { loadSmtpConfig } from './config.ts'

export type EmailJob = { type: 'magic_link'; to: string; url: string }

export type MailInput = {
  to: string
  subject: string
  text: string
  html?: string
}

/**
 * Raised when an email is asked for but SMTP has not been configured.
 * Decision C (2026-10-26): no silent success — callers and the queue must
 * see an explicit, debuggable failure until smtp.* is set in app_config.
 */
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

export async function sendMail(env: Env, mail: MailInput): Promise<void> {
  const cfg = await loadSmtpConfig(env)
  if (!cfg) {
    // No SMTP -> fail loudly (queue will retry, API returns 502).
    // Log routing metadata ONLY: the body/URL of a magic-link mail
    // carries the sign-in token, which must never reach logs.
    console.warn('[email:not-configured]', JSON.stringify({ to: mail.to, subject: mail.subject }))
    throw new EmailNotConfiguredError()
  }

  // Workers' node:net compat path fails against CNAME-chained SMTP hosts
  // (workerd: "Invalid IP address: <cname target>") — observed live against
  // smtp.resend.com on 2026-10-27. Open the socket through cloudflare:sockets
  // (which resolves hostnames correctly) and hand nodemailer the connected
  // socket. secure=true → implicit TLS ('on'); otherwise STARTTLS upgrade is
  // driven by nodemailer over a starttls-capable socket.
  const sock = connect(
    { hostname: cfg.host, port: cfg.port },
    { secureTransport: cfg.secure ? 'on' : 'starttls', allowHalfOpen: false },
  )
  try {
    await sock.opened

    const transport = createTransport({
      socket: sock as never,
      secure: cfg.secure,
      auth: cfg.username ? { user: cfg.username, pass: cfg.password } : undefined,
      connectionTimeout: 10_000,
      greetingTimeout: 10_000,
      socketTimeout: 15_000,
      tls: { minVersion: 'TLSv1.2' },
    })

    await transport.sendMail({
      from: cfg.from,
      to: mail.to,
      subject: mail.subject,
      text: mail.text,
      html: mail.html,
    })
  } catch (err) {
    await sock.close().catch(() => {})
    throw err
  }
}

// ---------- templates ----------

const LOGIN_SUBJECT = 'Foodwho 登入連結 / Sign in'

export function loginEmailText(url: string): string {
  return [
    '你的 Foodwho 登入連結（15 分鐘內有效）：',
    url,
    '',
    'Your Foodwho sign-in link (valid 15 minutes):',
    url,
  ].join('\n')
}

export async function sendLoginEmail(env: Env, to: string, url: string): Promise<void> {
  await sendMail(env, {
    to,
    subject: LOGIN_SUBJECT,
    text: loginEmailText(url),
  })
}

export async function runEmailJob(env: Env, job: EmailJob): Promise<void> {
  switch (job.type) {
    case 'magic_link':
      await sendLoginEmail(env, job.to, job.url)
      return
  }
}
