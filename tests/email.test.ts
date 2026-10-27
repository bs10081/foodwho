import { env } from 'cloudflare:workers'
import { beforeAll, describe, expect, it, vi } from 'vitest'

import worker from '../worker/index.ts'
import {
  EmailNotConfiguredError,
  redactUrlToken,
  sendMail,
} from '../worker/email/send.ts'
import sql0001 from '../migrations/0001_init.sql?raw'

// 帶 token 的範例：任何 log／錯誤訊息都不得出現這個 secret。
const MAGIC_URL =
  'https://foodwho.example/api/auth/magic-link/verify?token=SUPERSecrettoken123&callbackURL=%2F'

// 從既有 MAGIC_URL 解析出真正的測試 token（S1：不得手抄遮蔽符號當作比對值）。
function tokenFromUrl(url: string): string {
  return new URL(url).searchParams.get('token') ?? ''
}
const TOKEN = tokenFromUrl(MAGIC_URL)

async function execSql(sql: string) {
  for (const stmt of sql
    .split(';')
    .map((s) => s.trim())
    .filter((s) => s.length > 0)) {
    await env.DB.prepare(stmt).run()
  }
}

async function ensureSmtpUnset() {
  await env.DB.prepare("DELETE FROM app_config WHERE key LIKE 'smtp.%'").run()
}

beforeAll(async () => {
  await execSql(sql0001)
  await ensureSmtpUnset()
})

describe('email: token 比對前提（S1）', () => {
  it('TOKEN 必須等於 MAGIC_URL 解析出的非空 token（布林比較，不外顯 token 值）', () => {
    const parsed = tokenFromUrl(MAGIC_URL)
    // 前提 1：MAGIC_URL 帶有非空 token。
    expect(parsed.length > 0).toBe(true)
    // 前提 2：比對值 TOKEN 就是那個完整 token，而非遮蔽符號或空字串。
    expect(TOKEN === parsed).toBe(true)
  })

  it('控制組：原始未遮罩 URL 會被「輸出不得含 token」守門條件偵測', () => {
    const parsed = tokenFromUrl(MAGIC_URL)
    // 若任何輸出原封不動帶出 MAGIC_URL，includes(parsed) 必為 true（即可被擋下）。
    expect(parsed.length > 0 && MAGIC_URL.includes(parsed)).toBe(true)
  })
})

describe('email: 發信未設定時必須明確失敗（決議 C，不得靜默成功）', () => {
  it('sendMail 拋出 EmailNotConfiguredError，而不是靜默 return', async () => {
    await ensureSmtpUnset()
    await expect(
      sendMail(env, { to: 'a@b.example', subject: 'Foodwho 登入連結', text: MAGIC_URL }),
    ).rejects.toBeInstanceOf(EmailNotConfiguredError)
  })

  it('錯誤訊息可除錯（寫明發信未啟用/未設定）且不包含 token', async () => {
    await ensureSmtpUnset()
    const err = await sendMail(env, {
      to: 'a@b.example',
      subject: 'Foodwho 登入連結',
      text: MAGIC_URL,
    }).then(
      () => null,
      (e: unknown) => e as Error,
    )
    expect(err).toBeTruthy()
    expect(err!.message).toContain('email_not_configured')
    expect(err!.message).toMatch(/未設定/)
    // 布林 form 的防外洩檢查：失敗時只顯示 true/false，不回顯 token。
    expect(err!.message.includes(TOKEN)).toBe(false)
    expect(err!.message.includes(MAGIC_URL)).toBe(false)
  })

  it('未設定時寫入 log 的只有路由欄位（to/subject），token 不進 log', async () => {
    await ensureSmtpUnset()
    const warn = vi.spyOn(console, 'warn')
    await sendMail(env, { to: 'a@b.example', subject: 's', text: MAGIC_URL }).catch(() => {})
    const printed = warn.mock.calls.map((args) => args.map(String).join(' ')).join('\n')
    expect(printed).toContain('[email:not-configured]')
    expect(printed.includes(TOKEN)).toBe(false)
    expect(printed.includes(MAGIC_URL)).toBe(false)
    warn.mockRestore()
  })

  it('queue 消費者對未設定 SMTP 的 magic_link 任務：明確分類後 ack（不無限重試）', async () => {
    // B3（2026-10-27 修正輪）：未設定 SMTP 是永久性設定錯誤。舊行為是
    // retry 到永遠；新行為是分類 log（[queue:email-not-configured]）後 ack，
    // 可觀測但不燒重试预算。暂时性故障仍走 retry（見 tests/outbox.test.ts）。
    await ensureSmtpUnset()
    let acked = 0
    let retried = 0
    const batch = {
      messages: [
        {
          id: 'm1',
          timestamp: new Date(),
          attempts: 1,
          body: { type: 'magic_link', to: 'a@b.example', url: MAGIC_URL },
          ack: () => {
            acked += 1
          },
          retry: () => {
            retried += 1
          },
        },
      ],
      ackAll: () => {},
      retryAll: () => {},
    } as unknown as MessageBatch<unknown>
    // worker/index.ts 的 queue 簽章只有 (batch, env) 兩參數。
    const warn = vi.spyOn(console, 'warn')
    const error = vi.spyOn(console, 'error')
    await worker.queue(batch, env)
    const printed = [...warn.mock.calls, ...error.mock.calls]
      .map((args) => args.map(String).join(' '))
      .join('\n')
    // token 不得進入任何 log。
    expect(printed.includes(TOKEN)).toBe(false)
    expect(printed.includes(MAGIC_URL)).toBe(false)
    // 必須出現明確分類標記，且任務被 ack 而不是無限 retry。
    expect(printed).toContain('[queue:email-not-configured]')
    warn.mockRestore()
    error.mockRestore()
    expect(acked).toBe(1)
    expect(retried).toBe(0)
  })
})

describe('email: token 遮罩', () => {
  it('redactUrlToken 移除真實 token 並保留 URL 其餘結構（有效 URL 分支）', () => {
    const redacted = redactUrlToken(MAGIC_URL)
    // 以原輸入的真實 token 驗證輸出確切不含它（布林 form，失敗不外顯 token）。
    expect(redacted.includes(TOKEN)).toBe(false)
    expect(redacted === MAGIC_URL).toBe(false)
    expect(redacted).toContain('/api/auth/magic-link/verify')
    // 正向結構檢查：token 參數被換成遮罩值，其餘參數原樣保留。
    const u = new URL(redacted)
    expect(u.searchParams.get('token') === '[redacted]').toBe(true)
    expect(u.searchParams.get('callbackURL')).toBe('/')
  })

  it('redactUrlToken 對不含 token 的 URL 不做任何改動', () => {
    expect(redactUrlToken('https://x.example/feed?lab=lab-104')).toBe(
      'https://x.example/feed?lab=lab-104',
    )
  })

  it('redactUrlToken 對非 URL 字串退回 regex 遮罩', () => {
    expect(redactUrlToken('not-a-url?token=abc&x=1')).toBe('not-a-url?token=[redacted]&x=1')
  })

  it('格式不合法 fallback 同樣遮掉真實 token（以原輸入 token 驗證）', () => {
    const input = `not-a-url?token=${TOKEN}&x=1`
    expect(input.includes(TOKEN)).toBe(true)
    const redacted = redactUrlToken(input)
    expect(redacted.includes(TOKEN)).toBe(false)
    expect(redacted === 'not-a-url?token=[redacted]&x=1').toBe(true)
  })
})
