/**
 * 共用登入 fixture（L1 契約，交辦單 docs/handoff-repair-2026-10-26.md）。
 *
 * 決議 C／L1 之後：SMTP 未設定時，POST /api/auth/sign-in/magic-link 同步回
 * 503（EMAIL_NOT_CONFIGURED），不建立 verification、不入隊。因此凡靠 magic-link
 * 登入的測試，都必須明確建立「SMTP 已設定」的測試前提，不能再依賴缺設定回 200。
 *
 * seedSmtpTestConfig 寫入的是測試替身：host 用保留的 invalid TLD（.test.invalid），
 * 在 A′ 传输下會明確丟 EmailTransportUnsupportedError（不連外、不構成正式寄信證據）。
 * 寄信传输的完整分類驗證在 tests/email-api.test.ts（全 mock，不讓真信參與）；
 * 入隊契約在 tests/auth-email-gate.test.ts。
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
