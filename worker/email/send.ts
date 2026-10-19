import { createTransport } from 'nodemailer'
import { loadSmtpConfig } from './config.ts'

export type EmailJob =
  | { type: 'magic_link'; to: string; url: string }
  | {
      type: 'notification'
      to: string
      subjectKey: string
      bodyKey: string
      vars: Record<string, string>
      lang: string
    }

export type MailInput = {
  to: string
  subject: string
  text: string
  html?: string
}

export async function sendMail(env: Env, mail: MailInput): Promise<void> {
  const cfg = await loadSmtpConfig(env)
  if (!cfg) {
    // Bootstrap fallback: no SMTP yet — surface the mail in logs so the
    // magic link can be relayed manually (wrangler tail / local console).
    console.log('[email:not-configured]', JSON.stringify(mail))
    return
  }

  const transport = createTransport({
    host: cfg.host,
    port: cfg.port,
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
    case 'notification':
      // Implemented in M5 (in-app + email notifications).
      console.log('[email:notification:not-implemented]', job.to, job.bodyKey)
      return
  }
}
