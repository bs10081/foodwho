/**
 * 共用登入 fixture（L1 契約，交辦單 docs/handoff-repair-2026-10-26.md）。
 *
 * 決議 C／L1 之後：SMTP 未設定時，POST /api/auth/sign-in/magic-link 同步回
 * 503（EMAIL_NOT_CONFIGURED），不建立 verification、不入隊。因此凡靠 magic-link
 * 登入的測試，都必須明確建立「SMTP 已設定」的測試前提，不能再依賴缺設定回 200。
 *
 * seedSmtpTestConfig 寫入的是測試替身：host 用保留的 invalid TLD（.test.invalid），
 * 永遠不會真的連外寄信，不構成正式寄信證據。寄信與隊列行為的獨立驗證在
 * tests/email.test.ts（明確失敗＋重試）與 tests/auth-email-gate.test.ts（入隊契約）。
 */

const TEST_ROWS: Record<string, string> = {
  'smtp.host': 'smtp.test.invalid',
  'smtp.port': '465',
  'smtp.secure': 'true',
  'smtp.username': 'foodwho@test.invalid',
  'smtp.from': 'Foodwho <foodwho@test.invalid>',
}

export async function seedSmtpTestConfig(env: Env): Promise<void> {
  await env.DB.batch(
    Object.entries(TEST_ROWS).map(([key, value]) =>
      env.DB.prepare(
        'INSERT INTO app_config (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
      ).bind(key, value),
    ),
  )
}

export async function clearSmtpConfig(env: Env): Promise<void> {
  await env.DB.prepare("DELETE FROM app_config WHERE key LIKE 'smtp.%'").run()
}
