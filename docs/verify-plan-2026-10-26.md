# Foodwho 發版驗證計畫（2026-10-26）

- 查核人：Rigel（QA and Release Engineer）。本計畫為獨立查核，不以任何其他成員的摘要代替證據。
- 依據決策：君 2026-10-26 選擇 C——**本輪不啟用發信，只做管理權限 fail-closed**（空名單＝無管理員；SMTP 未設定即明確失敗，不得靜默成功）。
- 本次工作範圍：唯讀檢查 repo、閱讀既有測試與 `docs/gap-analysis-2026-10-26.md`，**新增本檔**。未修改既有程式碼、未 commit、未部署、未執行任何 `d1 migrations apply`，也未重跑測試（理由見第 9 節）。
- 查核基準（工作樹）：branch `master`、`HEAD = 7b3b4371c985c0b54c07c3ae3914aca024299900`。`git diff HEAD --stat` 顯示 14 個檔案未提交（+482/−15）：M8 結單（含暫存區新增的 `migrations/0003_order_sheet.sql`）、實驗室自助新增、前端與測試變更。下文行號一律以**本次工作樹**為準，不是 HEAD，也不是正式環境。
- 對照文件：Ada 的 `docs/gap-analysis-2026-10-26.md`（同一查核基準）。本檔不重複其盤點，只把其中的缺口轉成可執行的測試、可重現步驟與分段發版 gate。

---

## 0. 查核期間工作樹被並行修改（重要：讀本檔前先看這節）

我 02:14 開始讀時的工作樹與 02:32 的工作樹**不是同一個版本**。Lin 在同時進行第一段範圍的實作，未提交、未部署：

| 時間 | 我觀察到的變更（`git diff` 實讀） |
|---|---|
| 02:14 | 基線：`session.ts` 的 `requireAdmin` 空名單放行；`email/send.ts` 無 SMTP 只記錄日誌；`posts.ts` 的 `leave` 無任何檢查；`claim` 用原始 status；無 lab 存在性檢查 |
| 02:31 | `session.ts` 已改為 fail closed（空名單→403）；`email/send.ts` 新增 `EmailNotConfiguredError`（訊息碼 `email_not_configured`）與 `redactUrlToken()`，`sendMail()` 改為 `throw`，日誌只剩 `to`/`subject`；`posts.ts` 新增 `labExists()` → feed 與發文回 **400 `invalid_lab`**；`leave` 已加 404 與 `effectiveStatus` 410；`claim` 已改用 `effectiveStatus`（回 **409 `invalid_state`**） |
| 02:31:47 | 我跑了一次 `npm test`：**8 檔、46 案例，2 failed / 44 passed**。失敗點正是我預測的兩處：`tests/auth.test.ts:156`（`expected 403 to be 200`）與 `tests/auth.test.ts:180`（`expected 403 to be 400`）。另有 `Network connection lost` 與 Vite `close timed out after 10000ms` 警告，不是乾淨結束 |
| 02:37 | 新增未追蹤檔 `tests/email.test.ts`，`tests/auth.test.ts` 被修改：新增 `describe('email: 發信未設定時必須明確失敗（決議 C，不得靜默成功）')`（含 throw、錯誤訊息、log 只含 to/subject、queue 走 retry）與 `describe('admin gate: ADMIN_EMAILS fail closed')`（未設定／名單外／只有空白項目 → 403，名單內 → 200，大小寫不敏感）。這正是斷言 A1、A3、B1–B3 要的覆蓋，做法比我建議的 unit 寫法更直接（在測試中改 `env.ADMIN_EMAILS`） |
| 02:38:30 | 我再跑一次 `npm test`：**9 檔、66 案例全綠**（46 → 66，新增 20 個案例）。同一輪仍有 `Network connection lost` 與 Vite 未正常關閉的警告 |

| 02:48:30 | 我再跑一次 `npm test`：**9 檔、66 案例全綠**。同期 `posts.test.ts` 新增 7 個案例，正好對應本檔的 R3a、R3c、R3f（用戶 labId fallback）、R6a、R2a、R2b、R2c；`me.ts` 仍無 lab 存在性檢查、`leave` 仍不檢查 `kind`、`addLine` 未修、`claim` 仍是讀後寫、`labs.ts` 無 admin 限制 |
| 02:50（唯讀查正式 D1，`changed_db:false`） | `SELECT id,email,labId FROM user` → **只有 1 列**（君自己，`labId=lab-104`），沒有幽靈 labId；`SELECT id,name FROM labs` → **正好四筆**（lab-104／106／107／lab-moli） |

**對第一段的意義**：斷言 A、B 的自動化到 02:38 為止已有測試且全綠，但它們仍在工作樹（未提交、未部署），且 A2（使用者端仍看到 200「已寄出」）沒有被這些測試涵蓋。下面各節的「無測試」描述以 02:31 為準，A、B 兩節另有更新。

對本檔的使用方式：所有「現況」都已改成標明「02:14 基線」或「02:31 已實作（未提交）」。已實作但**沒有測試**的項目，仍然算未通過——本輪的缺口現在是「缺驗證」，不只是「缺實作」。

---

## 1. 本輪 gate 的範圍

### 1.1 移出本輪發版 gate（不作為發版條件）

| 項目 | 本輪處理 | 報告時如何標記 |
|---|---|---|
| magic-link 實際送達任何信箱（登入信端到端） | 不做；不選 SMTP 供應商、不改 `wrangler secret`、不動基礎設施 | 一律標「未執行」，不得由既有測試推定可用 |
| 管理後台 SMTP 設定的正式收信驗證（`POST /api/admin/settings/smtp/test` 實際收到信） | 不做 | 同上 |
| 通知郵件（`offer_cutoff`／`request_unclaimed`／`join_notify`）實際送達 | 不做 | 同上 |
| Google Places、local AI 串接 | 不在本輪（屬 gap-analysis 第 8 節第 3、4 項） | 不在本輪 gate |

> 邊界：把發信移出 gate **不等於**宣稱登入可用。只要正式仍無 SMTP 設定，「四個實驗室可自行加入」這句話就不能出現在任何發版說明裡。

### 1.2 保留的兩條斷言（A、B）——本輪必過

這兩條是「不發信」決策下仍然要守住的失敗行為，屬於本輪 gate 的共同項（不分段）。

---

## 2. 斷言 A：SMTP 未設定時，登入信必須明確失敗且可除錯

**根因（非症狀）**：`worker/email/send.ts:13-19` 在 `loadSmtpConfig()` 回 `null` 時只 `console.log('[email:not-configured]', …)` 後 `return`，呼叫端視為成功。因此 better-auth 的 `sendMagicLink`（`worker/auth/auth.ts:43-47`）成功入隊、Queue consumer 成功 ack（`worker/index.ts:20-26`），整條路徑沒有任何一處失敗。這是**靜默成功**，同時把含 token 的完整登入連結寫進日誌。

**要求的契約（實現方式由 Lin 決定，observable 行為固定）**

| 編號 | 契約 | 現況 |
|---|---|---|
| A1 | 無 `smtp.*` 設定時，`sendMail()` / `runEmailJob()` 必須丟出帶可判別碼的例外（實際實作：`EmailNotConfiguredError`，訊息碼 `email_not_configured`），不得 `return` | 02:31 已實作（未提交）；**無對應測試**，因此仍視為未通過 |
| A2 | 呼叫端不得把未寄送當成成功：登入流程對使用者必須呈現明確失敗，且不得寫 `notifications.email_sent_at`（`worker/notify/service.ts:106-108` 的標記只能代表真的送過） | **仍未滿足（根因未除）**：`auth.ts:43-47` 只把信塞進 `NOTIFY_QUEUE`，sign-in 的 HTTP 回應仍是 200。現在 `sendMail` 會 throw，失敗只發生在 consumer，`worker/index.ts:27-30` 改為 `message.retry()`；`wrangler.jsonc` 沒有設定 `max_retries`／DLQ，重試上限與最終去向未確認 |
| A3 | 除錯資訊可判別、不外洩憑證：日誌不得含完整 magic-link URL／token | 02:31 已改為 `console.warn` 只含 `to`/`subject`；但新增的 `redactUrlToken()` 在 `worker/`、`tests/`、`src/` 都**沒有任何呼叫點**（我用 grep 查證）＝尚未接線 |

**可自動化（vitest + workerd，既有 `call()`/`env` 測試輔助可直接沿用）**

```ts
// 建議新增：tests/email-fail-closed.test.ts
import { env } from 'cloudflare:workers'
import { describe, expect, it, vi } from 'vitest'
import { sendMail, runEmailJob } from '../worker/email/send.ts'

describe('A: SMTP 未設定必須明確失敗', () => {
  it('A1 sendMail throws when no smtp.* config exists', async () => {
    const c = await env.DB
      .prepare("SELECT COUNT(*) AS c FROM app_config WHERE key LIKE 'smtp.%'")
      .first<{ c: number }>()
    expect(c!.c).toBe(0) // 隔離測試 DB 的前置條件
    await expect(sendMail(env, { to: 'a@b.tw', subject: 's', text: 't' }))
      .rejects.toThrow(/email_not_configured/i)
  })

  it('A1b queue job does not resolve silently', async () => {
    await expect(runEmailJob(env, { type: 'magic_link', to: 'a@b.tw', url: 'https://x/verify?token=t' }))
      .rejects.toThrow(/email_not_configured/i)
  })

  it('A3 the magic-link URL must not be logged verbatim', async () => {
    const log = vi.spyOn(console, 'warn') // 02:31 的實作已改用 console.warn
    await expect(sendMail(env, { to: 'a@b.tw', subject: 's', text: 't' })).rejects.toThrow()
    const text = log.calls.map((a) => a.map(String).join(' ')).join('\n')
    expect(text).not.toMatch(/token=|magic-link:/)
    log.mockRestore()
  })
})
```

注意（誠實標記）：`A3` 的 `vi.spyOn(console, 'warn')` 在 pool-worker/workerd 測試環境能否攔到 worker 的 `console` 尚未實測。若攔不到，改法是把斷言移到結構層——錯誤物件自帶 `code`，且實作不再記錄郵件本文；A3 的日誌部分改由人工驗（見下）。不得因為 spy 失敗就把 A3 當成通過。

**不能全自動的部分，人工驗（每輪發版後一次，唯讀）**

1. 在 dev／preview 環境確認 `app_config` 無 `smtp.*` 列（`wrangler d1 execute foodwho-db --local`，或本機 UI 未設定過 SMTP）。
2. 用一組新 email 請求登入；在**另一終端**跑 `wrangler tail`，要看到明確的失敗標記與錯誤碼，且**不含** `token=` 或完整 verify URL。
3. 瀏覽器端要看到可理解的錯誤訊息（不是白畫面、不是「已寄出」），並截圖留存。這一步需要 Pixel 確認 UI 狀態文字。

**會打破既有測試（已實測）**：`tests/auth.test.ts:144-181` 的兩個 admin 案例在 fail-closed 之後拿到 403。我在 02:31:47 跑 `npm test` 已看到 `auth.test.ts:156` 與 `:180` 失敗。與斷言 B 是同一個修正，見該節。

---

## 3. 斷言 B：`ADMIN_EMAILS` 空名單＝無管理員（fail closed）

**根因（02:14 基線）**：`worker/auth/session.ts` 的 `requireAdmin` 在清單長度為 0 時直接放行（註解寫「pilot bootstrap」）。Ada 已用 `wrangler versions view` 確認正式值為空，所以正式環境**任何成功登入者都有 SMTP 管理權限**（可改寄信主機、可觸發發信）。這是權限預設開放，不是功能缺口。
**02:31 狀態**：工作樹已改為 fail closed（空名單→403，`allow.length === 0` 先回 403），註解也標了「2026-10-26 決議 C」。
**02:38 更新（已驗證）**：`tests/auth.test.ts` 已新增 `admin gate: ADMIN_EMAILS fail closed` 五個案例，涵蓋我列的 B1（未設定／只有空白項目）、B2（名單內 200、大小寫與空格）、名單外 403；02:38:30 的 `npm test` 為 9 檔 66 案例全綠，舊的兩個 admin 案例也已配合修正。B 的自動化到此結案，剩下的只有「正式 `ADMIN_EMAILS` 是否設值」——見第 11 節，那是君的決定，不是測試問題。
我建議的 unit 寫法（寫法 1）現在不是必須，但保留作為分支覆蓋的備援寫法。

**要求的契約**

| 編號 | 契約 |
|---|---|
| B1 | `ADMIN_EMAILS` 未設定／空字串／只有空白與逗號 → 一律 403（不得因「還沒設定」而放行） |
| B2 | 名單非空時，只有名單內 email 通過；比對維持不分大小寫、前後空白忽略 |
| B3 | 未登入仍是 401（401 優先於 403，順序不可反） |

**可自動化（兩種寫法都要有）**

```ts
// 寫法 1：單位測試，不用改 wrangler 設定，能覆蓋全部分支
import { Hono } from 'hono'
import { requireAdmin } from '../worker/auth/session.ts'

const app = new Hono<{ Bindings: Env; Variables: { user: any } }>()
app.use('*', (c, next) => { c.set('user', { id: 'u', email: 'bob@ncnu.tw', name: 'Bob' }); return next() })
app.use('*', requireAdmin)
app.get('/probe', (c) => c.json({ ok: true }))

describe('B: admin 必須 fail closed', () => {
  const run = (ADMIN_EMAILS: string | undefined) =>
    app.request('/probe', {}, { ADMIN_EMAILS } as unknown as Env)

  it('B1 empty list denies', async () => expect((await run('')).status).toBe(403))
  it('B1b whitespace/commas only denies', async () => expect((await run(' , , ')).status).toBe(403))
  it('B1c undefined denies', async () => expect((await run(undefined)).status).toBe(403))
  it('B2 listed passes, case/space tolerant', async () => {
    expect((await run(' BOB@NCNU.TW ')).status).toBe(200)
    expect((await run('alice@ncnu.tw')).status).toBe(403)
  })
})
```

```ts
// 寫法 2：整合測試走真實路由（測試 binding 的 ADMIN_EMAILS 依 wrangler.jsonc vars 為 ""）
describe('B: admin 路由實際回應', () => {
  it('B1 non-admin gets 403 on all three endpoints', async () => {
    expect((await call(bobCookie, 'GET', '/api/admin/settings/smtp')).status).toBe(403)
    expect((await call(bobCookie, 'PUT', '/api/admin/settings/smtp',
      { host: 'smtp.example.edu', from: 'x <x@example.edu>' })).status).toBe(403)
    expect((await call(bobCookie, 'POST', '/api/admin/settings/smtp/test')).status).toBe(403)
  })
  it('B3 unauthenticated is 401 (not 403)', async () => {
    expect((await call('', 'GET', '/api/admin/settings/smtp')).status).toBe(401)
  })
})
```

**必須同期修正的既有測試（已實測，非推測）**：`tests/auth.test.ts:145`（`saves config …`，期望 `PUT` → 200）與 `tests/auth.test.ts:176`（期望 400）在 fail-closed 後得到 403——02:31:47 的 `npm test` 輸出為 `expected 403 to be 200`（`auth.test.ts:156`）與 `expected 403 to be 400`（`auth.test.ts:180`），`Test Files 1 failed | 7 passed`、`Tests 2 failed | 44 passed`。修正方向：把「能改設定的管理員」在測試內建立（寫法 1 的 unit 層覆蓋分支），或讓該案例先以管理員身份執行。**不得**用把 `ADMIN_EMAILS` 改回空字串來讓舊測試變綠。

**人工驗（正式環境，唯讀）**

1. `wrangler versions view` 讀 vars：`ADMIN_EMAILS` 若有值，逐字比對是不是君指定的名單（不要把名單貼進聊天或報告）。
2. 用一般帳號在瀏覽器開 `https://foodwho.bs10081.workers.dev/api/admin/settings/smtp` → 必須 403。
3. 用管理員帳號開同一 URL → 200，且回應不得含明文密碼（現有遮蔽測試已涵蓋，這裡只驗正式設定值）。

**設值程序（寫下來，讓部署回合不用臨場決定）**：本輪按君的既有範圍——不改正式設定、不部署，所以正式目前是「空名單＝沒有任何管理員」，這是**可接受的暫態**，不是缺陷。要啟用管理功能時，順序固定為：

1. 由君提供名單（我不需要、也不要求在聊天裡看到它）；執行者用 `wrangler secret put ADMIN_EMAILS`（值：逗號分隔的 email）或 `wrangler.jsonc` 的 `[vars]`，兩者擇一並保持一致，不要兩邊都設。
2. 設完立即跑第 7 節檢查的第 4 項（非管理員 → 403）與上面的人工驗第 2、3 項（名單外 → 403、名單內 → 200）。
3. 回滾方式：把該 secret 刪除／清空即可回到「無人可管」的安全狀態；管理權限不是可以重新放寬的功能旗標（fail closed 的含意就是如此）。
4. 測試端已用 `env.ADMIN_EMAILS = ...` 在案例內覆寫並在 `afterAll` 還原（02:37 的寫法），所以設定正式值不需要改測試。

---

## 4. 分段 gate（對應 Lin 的兩段交付）

兩段共用的硬性條件（每段都要）：

- **第 0 條**：`npm test` 必須在部署時是全綠。實測過程：02:31:47 紅（2 failed，fail-closed 已改但測試未改）→ 02:38:30 綠（9 檔、66 案例，Lin 補完測試）。這條的意義不是「現在紅所以不能做」，而是「任何時刻若有人把 `requireAdmin` 改回放行讓舊測試變綠，就要擋下來」。
- 只新增/修改該段範圍內的檔案；**本輪不得新增 migration、不得執行任何 `d1 migrations apply`**（君的硬約束）。需要 schema 的方案一律另開一輪。
- `npm test` 全綠，且新增案例數量列入報告。
- `npm run lint` 不得有新增 warning（現有 1 個：`tests/notifications.test.ts:19` 未使用的 `postId`，要一併處理或明確豁免）。
- `npx --no-install tsc -p tests/tsconfig.json --noEmit` 必須由目前狀態改為 exit 0（缺 `*.sql?raw` 型別等，屬第一段範圍）。否則「測試能編譯」不在 gate 內。
- 回滾劇本：記下部署前 version id；因兩段都不碰 schema，回滾＝`wrangler versions rollback` 回前一個 version，不需資料處置。回滾後重跑第 7 節的部署後檢查。
- 風險項目的根因修復不得只用前端隱藏症狀（例如把「退出」按鈕藏起來而 `leave` API 仍無檢查）；前端與 API 都要有門檻。

---

## 5. 風險項逐條（嚴重度／根因與症狀／可重現／自動化／人工驗）

嚴重度定義：**高**＝錯誤資料或金錢結果會直接發生在使用者身上，或寫入路徑失敗；**中**＝狀態不一致或結果誤導，需要人工發現；**低**＝可觀察性／濫用問題。

### R2（第一段）截止後仍能 `leave`，已結單的清單被改

- 嚴重度：**高**。
- 根因（02:14 基線）：`posts.ts` 的 `leave` 完全不載入貼文、不檢查 `kind`／`status`／`cutoff_at`，也不檢查貼文是否存在。症狀：截止或 `close` 之後，代買人看到的結單數量仍會變動；對不存在的 post id 也回 `{"ok":true}` 200。
- 02:31 狀態：已改為先 `loadPost`，不存在→404、`effectiveStatus !== 'open'`→410 `closed`。**方向與我的斷言一致，但仍無任何測試**，且 `kind` 仍未檢查（對 request 呼叫 leave 會回 200 但什麼都不刪）。R2d 因此仍必要。
- 可重現步驟：
  1. alice 建立 offer，`cutoffAt = now + 4h`；bob `join`（qty 2，itemText 相同）。
  2. 把 `cutoff_at` 改為 `now - 10min`（直接 D1 UPDATE，或用 `/process-due` 讓 DO 關閉，兩條路徑都要測）。
  3. bob `POST /api/posts/<id>/leave` → 02:14 為 200（清單被改）；02:31 起為 410，但**沒有測試證明**，所以我仍把它列為未驗證。
- 自動化斷言：

```ts
it('R2a leave after cutoff is 410', async () => {
  const leave = await call(bobCookie, 'POST', '/api/posts/p-expired/leave')
  expect(leave.status).toBe(410)
  const sheet = await (await call(aliceCookie, 'GET', '/api/posts/p-expired/order-sheet')).json()
  // 結單內容不得因 leave 而改變：比對 leave 前抓的快照
})
it('R2b leave after close is 410', async () => { /* close 後 leave → 410 */ })
it('R2c leave on unknown post is 404', async () => {
  expect((await call(bobCookie, 'POST', '/api/posts/does-not-exist/leave')).status).toBe(404)
})
it('R2d leave on a request is 409, not a silent 200', async () => {
  // 02:31 的實作仍未檢查 kind：對 request 呼叫 leave 會回 200 且沒刪任何東西
  expect((await call(bobCookie, 'POST', `/api/posts/${reqId}/leave`)).status).toBe(409)
})
```

- 我查過既有測試不會被這條打破：`tests/posts.test.ts:187-194` 的 `leave` 對的是仍 open 的貼文，`tests/posts.test.ts:294-303` 也是（02:31:47 那次執行中，`posts.test.ts` 的 leave 案例仍通過）。所以加 cutoff 門檻不需要改舊案例。
- 覆蓋狀態（02:48:30）：R2a、R2b、R2c **已有測試且綠**（`tests/posts.test.ts` 的「cutoff 已過（expired）的 offer 不得退出 → 410」、「已結單（closed）的 offer 不得退出 → 410，且參與紀錄保留」、「對不存在的貼文 leave → 404」）。R2d（對 request 呼叫 leave）仍無測試，實作仍回 200 且不刪任何東西。
- 人工驗（需要 UI 配合，Pixel 範圍）：手機上在截止後按「退出」→ 按鈕不出現或按了有明確「已截止」提示，且作者端清單與小計不變。以兩支裝置同時操作截圖。
- 不需要新 migration：`price_est` 已在 `migrations/0003_order_sheet.sql`，且正式 D1 已有該欄（Ada 已查）。

### R3（第一段）`labId` 不在四室範圍

- 嚴重度：**高**（寫入路徑失敗＋違反原始需求 R1 的四室範圍）。
- 根因（02:14 基線）：三處都只做格式檢查，沒有存在性／白名單檢查——`posts.ts:16`（`z.string().regex(/^lab-[a-z0-9-]+$/)`）、`me.ts:10-14`（同 regex）、`labs.ts:30-49`（任何登入者可建立實驗室）。症狀：非四室的 `labId` 進入 `INSERT INTO posts` 時由 D1 的外鍵擋下（`migrations/0002_domain.sql`：`lab_id TEXT NOT NULL REFERENCES labs (id)`），例外經 `app.onError`（`app.ts:34-36`）變成 `500 {"error":"internal_error"}`；`GET /feed?lab=lab-zzz` 則回 200 空清單，不報錯。
- 02:31 狀態：`posts.ts` 新增 `labExists()`，feed 與發文對不存在的 lab 回 **400 `invalid_lab`**（不是我原先猜的 `unknown_lab`）。這解決了 500 的症狀，但有兩點仍未處理：
  1. **它檢查的是「存在」不是「四室」**：任何登入者仍可 `POST /api/labs` 建第五個 lab，建完就能發文。但我 02:50 唯讀查過正式 D1：`labs` 表目前正好四筆，且自助新增 lab 尚未部署到正式（Ada 查正式資產未命中 `labCreate`）。所以「只准四室」現在是**靠資料湊巧成立，不是靠規則成立**——一旦自助新增上線或有人建第五室，它就會失效。要變成可驗證的規則，取決於第 11 節 (2) 的選項，該項標記為 TBD-君、不列入本輪 gate。
  2. **`me.ts` 沒有同步驗證**（我用 grep 查證：`me.ts`／`labs.ts` 都沒有 `labExists`／`invalid_lab`）。這是新引入的迴歸風險：若某使用者的 profile `labId` 指向不存在的 lab（歷史上可寫入），不帶 `?lab=` 的預設 feed 會直接回 400 `invalid_lab`，使用者看到的是錯誤而不是空清單。
- 文件依據（未在本機實測）：Cloudflare D1 預設強制外鍵，等同每個交易 `PRAGMA foreign_keys = on`（<https://developers.cloudflare.com/d1/sql-api/foreign-keys/>）。02:31 的路由層檢查已讓 API 不會再走到這條路徑，所以 500 只可能在直接寫 D1（seed／修資料）時出現；我保留這段作為「不要再靠 FK 當輸入驗證」的理由。
- 可重現步驟：
  1. `PATCH /api/me {"labId":"lab-zzz"}` → 200（02:31 仍未擋，個人資料可指向不存在的室）。
  2. `POST /api/posts {kind:"offer", body:"…", cutoffAt: now+4h, labId:"lab-zzz"}` → 02:31 起 400 `invalid_lab`，貼文未建立。
  3. `GET /api/posts/feed?lab=lab-zzz` → 02:31 起 400 `invalid_lab`（基線是 200 空陣列）。
  4. 把某測試使用者的 `user.labId` 直接寫成 `lab-zzz`，再打不帶參數的 `GET /api/posts/feed` → 400（就是上面說的迴歸）。
- 自動化斷言：

```ts
const FOUR = ['lab-104', 'lab-106', 'lab-107', 'lab-moli'] // 與 scripts/seed.sql 一致

it('R3a unknown lab on create is 400 with a clear code, not 500', async () => {
  const r = await createPost(aliceCookie, {
    kind: 'offer', body: '12:30 我去買飯，一起點！', cutoffAt: Date.now() + 4 * 3600_000, labId: 'lab-zzz',
  })
  expect(r.res.status).toBe(400)
  expect((await r.res.json()).error).toBe('invalid_lab')
  expect(await env.DB.prepare("SELECT id FROM posts WHERE lab_id='lab-zzz'").first()).toBeNull()
})
it('R3b profile labId must exist too (建議項，不是本輪 gate)', async () => {
  expect((await call(aliceCookie, 'PATCH', '/api/me', { labId: 'lab-zzz' })).status).toBe(400)
})
// 註：Lin 新增的「用戶 labId fallback 指向不存在的實驗室 → 400」把現狀固定成「讀取時才報錯」。
// 我建議改成「寫入時就擋」（me.ts 同套 labExists），理由是幽靈 labId 讓使用者一開 feed 就錯、
// 且沒有自助修復的出口；正式只有 1 個帳號（lab-104），所以本輪不會命中任何人，列為建議而非 blocking。
it('R3c feed with unknown lab is 400', async () => {
  expect((await call(aliceCookie, 'GET', '/api/posts/feed?lab=lab-zzz')).status).toBe(400)
})
it('R3f profile labId must exist, and a ghost profile lab must not 400 the feed', async () => {
  expect((await call(aliceCookie, 'PATCH', '/api/me', { labId: 'lab-zzz' })).status).toBe(400)
  await env.DB.prepare("UPDATE user SET labId = 'lab-zzz' WHERE email = 'alice@example.edu'").run()
  const feed = await call(aliceCookie, 'GET', '/api/posts/feed')
  expect(feed.status).toBe(200) // 空清單，不是錯誤
  expect((await feed.json()).posts).toEqual([])
})
it('R3e only the four labs are usable (依第 11 節決策)', async () => {
  const lab = await call(bobCookie, 'POST', '/api/labs', { name: '第五室' })
  // 決策 (a)/(b)：403 或 410；決策 (c)：可建立但發文要 400 invalid_lab
  expect([201, 403, 409, 410]).toContain(lab.status)
})
it('R3d the four seeded labs still work', async () => {
  for (const id of FOUR) {
    expect((await call(aliceCookie, 'GET', `/api/posts/feed?lab=${id}`)).status).toBe(200)
  }
})
```

- **gate 條件（白名單來源必須先定）**：02:31 的做法（查 `labs` 表存在性）符合「不需要新 migration」的硬約束，可以沿用，但它本身不等於「只准四室」；`POST /api/labs`（自助新增）的處置取決於君的決策（見第 11 節）。若採「lab 建立改為 admin 限定」或「移除自助新增」，也必須在同一第一段內完成——**「只准四室」與「任何登入者可建 lab」不能同時存在**。
- 人工驗：UI 的實驗室選單只出現四室；把 URL 的 `?lab=` 手動改成不存在的值，不出現 500、有可讀錯誤。個人資料頁目前仍可選中不存在的室（`me.ts` 未擋）→ 已在上面列為建議項。
- 覆蓋狀態（02:48:30）：R3a／R3c／R3f 已有測試且綠；R3b 沒有；R3e 依 TBD-君。

### R4（第一段）跨實驗室可見性 — **已定案：不隔離**，改為正向斷言

- 定案來源：Akari 2026-10-26 02:44 回答（依君的原始需求 R1「四個實驗室彼此幫忙代買」）。措辭上這是**隊友轉述的需求解讀，不是君的直接確認**；但它與 Ada 報告引用的原始需求文字一致，我按此撰寫斷言，並在第 11 節留一行的確認空間。
- 結論：現有行為（feed 可帶 `?lab=`、`join`/`help`/`claim` 無同室限制）**是產品核心，不是缺陷**。本項從風險清單改為**正向驗證項**，嚴重度不適用；它不再阻擋部署。
- 要防的只有一件事：跨室不等於任意字串——`labId` 仍必須存在於 `labs` 表（連到 R3）。
- 正向斷言（都要寫成測試；目前**全部未涵蓋**）：

```ts
// 前置：alice=lab-104、bob=lab-106、carol=lab-107（三個不同室）
it('R4a 跨室讀明細：別室使用者可讀 A 室貼文', async () => {
  const r = await call(bobCookie, 'GET', `/api/posts/${offerIdInLab104}`)
  expect(r.status).toBe(200)
  expect((await r.json()).post.lab_id).toBe('lab-104')
})
it('R4b 跨室 join 有效，且進入作者的結單', async () => {
  expect((await call(bobCookie, 'POST', `/api/posts/${offerIdInLab104}/join`,
    { itemText: '茶葉蛋', qty: 2, priceEst: 30 })).status).toBe(200)
  const sheet = await (await call(aliceCookie, 'GET', `/api/posts/${offerIdInLab104}/order-sheet`)).json()
  expect(sheet.lines.find((l) => l.item === '茶葉蛋')?.buyers.map((b) => b.user_name)).toContain('Bob')
})
it('R4c 跨室 help + 作者 claim 他人成功', async () => {
  expect((await call(carolCookie, 'POST', `/api/posts/${reqIdInLab104}/help`)).status).toBe(200)
  expect((await call(aliceCookie, 'POST', `/api/posts/${reqIdInLab104}/claim`,
    { responderId: carolId })).status).toBe(200)
})
it('R4d 瀏覽別室 feed 有效；不帶參數時是自己的室', async () => {
  expect((await call(bobCookie, 'GET', '/api/posts/feed?lab=lab-104')).status).toBe(200)
  const mine = await (await call(bobCookie, 'GET', '/api/posts/feed')).json()
  expect(mine.posts.every((x) => x.lab_id === 'lab-106')).toBe(true)
})
it('R4e 跨室不繞過其他守則：已截止的別室貼文仍 410、自己的貼文仍不能自加入', async () => {
  expect((await call(bobCookie, 'POST', `/api/posts/${expiredInLab104}/join`, { qty: 1 })).status).toBe(410)
  expect((await call(aliceCookie, 'POST', `/api/posts/${offerIdInLab104}/join`, { qty: 1 })).status).toBe(409)
})
```

- 說明：R4e 是我特別加的複合斷言——「不隔離」的決定不能被解讀成「跨室可以繞過 cutoff／自加入／限流」。這類交集最容易在後續修改中被悄悄放寬。
- 人工驗（需要兩個不同室的帳號，Pixel 配合）：A 室帳號在 B 室分頁看到貼文、按「加入」成功；A 室作者的結單裡出現 B 室買家；反向確認已截止的貼文按不動。截圖兩張。
- 不需要新 migration。

### R5（第一段）結單後小計不一致

- 嚴重度：**中**（估價誤導，可能直接被當成應付總額）。
- 根因（演算法，非資料層）：`posts.ts:223-234` 的 `addLine`——同一品項的第一位買家若無 `price_est`，小計先變 `null`；之後有價格的買家走 `line.subtotal = (line.subtotal ?? 0) + qty * price_est`，把 `null` 重新變成數字，**丟掉前面那位買家的金額**，順序決定結果。第二個根因（不同層）：品項以 `trim()` 後的字串做 key，不做大小寫／全半形正規化，`Coke` 與 `coke` 會分裂成兩行。
- 02:31 狀態：**未處理**（`git diff` 對 `order-sheet`／`addLine` 沒有變更），既有測試仍只覆蓋「有價格在前」的順序。
- 症狀：Ada 已在記憶體重現——同品項各 1 份，順序 `[null, 60]` → 小計 60（被當成完整估價）；`[60, null]` → 小計 `null`。既有測試 `tests/posts.test.ts:248-277` 只覆蓋後者（正確順序）。
- 可重現步驟：建 offer（不含 structured items）→ bob `join {itemText:'冰咖啡', qty:1, priceEst:null}` → carol `join {itemText:'冰咖啡', qty:1, priceEst:60}` → `GET /:id/order-sheet`。
- 自動化斷言：

```ts
it('R5a subtotal is unknown regardless of join order', async () => {
  for (const order of [['null-first'], ['priced-first']] as const) {
    const id = await makeOfferWithTwoJoins(order[0])
    const s = await (await call(aliceCookie, 'GET', `/api/posts/${id}/order-sheet`)).json()
    const line = s.lines.find((l) => l.item === '冰咖啡')
    expect(line).toMatchObject({ qty: 2, subtotal: null }) // 順序不得改變結果
    expect(s.partial).toBe(true)
    expect(s.total).not.toBe(60) // 絕不把不完整當完整
  }
})
it('R5b total only sums complete lines and keeps partial flag', async () => { /* A 行有價、B 行無價 → total=A、partial=true */ })
it('R5c item key normalisation (依決策)', async () => {
  // 決策 1（要合併）：'Coke' 與 'coke' 必須同一行、qty 相加
  // 決策 2（不合併）：兩行並存，且結單/UI 明示未合併
})
```

- 覆蓋狀態（02:48:30）：R5a／R5b／R5c **全無測試**；`addLine` 未修改（我 02:48 重讀過）。既有 `tests/posts.test.ts:248-293` 只固定「有價格在前 → 小計出現」與「無價格在後 → 小計 null」兩種順序，等於把缺陷的一半寫成規格。第一段若不放 R5，至少要把它標成已知缺陷並在 UI 顯示 partial。
- 人工驗：用真實兩筆只差大小寫／全形的品項在 UI 按「複製結單」，看是否出現重複行與總額缺失；確認不完整標記在 UI 上看得到，且不會被誤當成應付金額。
- 不需要新 migration。

### R6（第一段）過期但尚未持久化關閉的 Request 仍可被 `claim`

- 嚴重度：**高**（狀態機不一致：同一貼文在不同 API 顯示不同狀態）。
- 根因（02:14 基線）：`claim` 用 D1 的原始 `post.status`，而 `join`、`help`、feed、明細用 `effectiveStatus()`（`:39-44`）計算衍生的 `expired`。DO 的 `processDue()` 只把 **offer** 改成 `closed`（`feed-channel.ts:42-59`），request 保持 `open`（`:62-77`），所以過期 request 的 `claim` 一直可通過。
- 02:31 狀態：`claim` 已改用 `effectiveStatus`，過期後回 **409 `invalid_state`**。但由此出現新的不一致：同一個「已截止」條件，`join`／`help`／`leave` 回 **410 Gone**，`claim` 回 **409 Conflict**。兩個都能自圓其說，但必須寫成一張對外的狀態碼對應表，前端才能只用一種提示；我傾向全部用 410，理由是用戶端的判斷條件就是「已截止」。
- 可重現步驟：建 request 且 `cutoffAt = now - 10min`（status 仍 `open`）→ bob `help` → 410（正確）→ alice `claim {responderId: bobId}` → 02:14 為 200（不一致）；02:31 為 409（已擋，但無測試）。
- 覆蓋狀態（02:48:30）：R6a **已有測試且綠**（「cutoff 已過（status 仍為 open）不得挑代買人 → 409」）；409 已被測試固定，我建議改 410 的立場保留在第 10 節，需改就要連同該測試一起改。R6b（作者可關閉過期貼文）無測試。
- 自動化斷言：

```ts
it('R6a claim after cutoff is rejected (02:31 實作為 409；我建議改成 410 與其餘端一致)', async () => {
  const claim = await call(aliceCookie, 'POST', '/api/posts/r-expired/claim', { responderId: bobId })
  expect([409, 410]).toContain(claim.status) // 統一後只留一個值
})
it('R6b author may still close an expired post (lock the intended behaviour)', async () => {
  expect((await call(aliceCookie, 'POST', '/api/posts/r-expired/close')).status).toBe(200)
})
```

- gate 條件：`join`／`help`／`claim`／`close`／`leave` 必須共用同一個 cutoff 判定函式（同一處實作），不得各寫各的。
- 人工驗：手機上對已過期的需求按「找人幫買」→ 明確不可；作者仍能關閉/取消該貼文（這是要保留的正當行為，避免修過頭）。
- 不需要新 migration。

### R1（第二段）同一貼文多個代買人／認領原子性與 race

- 嚴重度：**中**（資料庫不會同時出現兩個代買人，但會**無聲換人**且指派不可見）。
- 02:31 狀態：**未處理**（`claim` 只改了 cutoff 判斷，仍是讀後寫、無條件式更新；`GET /api/posts/:id` 仍不回傳 claims）。
- 根因：`claims` 以 `post_id` 為主鍵（`migrations/0002_domain.sql`），所以「多個代買人」不會同時存在；真正的根因是 `claim`（`posts.ts:369-397`）為「先讀、後寫」，沒有條件式更新：狀態檢查與 `UPDATE posts SET status='claimed'` 之間沒有原子保護，第二次 claim 的 upsert（`ON CONFLICT(post_id) DO UPDATE`）靜默取代前一位，仍回 200；前一位的 `help` 列仍存在且已收過通知；`GET /api/posts/:id`（`:158-184`）不回傳 `claims`，前端無法顯示已指派誰（Ada 也列了這點）。
- 可重現步驟：
  1. alice 建 request → bob、carol 各自 `help`（都成功）。
  2. alice `claim {responderId: bobId}` → 200；再 `claim {responderId: carolId}` → **現況 200**，bob 被無聲取代。
  3. 併發：兩個 `claim`（不同 responder）同時送出 → **現況兩個都 200**，最後寫入者勝。
- 自動化斷言：

```ts
it('R1a second claim is rejected', async () => {
  expect((await call(aliceCookie, 'POST', `/api/posts/${reqId}/claim`, { responderId: carolId })).status).toBe(200)
  expect((await call(aliceCookie, 'POST', `/api/posts/${reqId}/claim`, { responderId: daveId })).status).toBe(409)
})
it('R1b concurrent claims: exactly one succeeds', async () => {
  const [a, b] = await Promise.all([
    call(aliceCookie, 'POST', `/api/posts/${reqId}/claim`, { responderId: carolId }),
    call(aliceCookie, 'POST', `/api/posts/${reqId}/claim`, { responderId: daveId }),
  ])
  expect([a.status, b.status].sort()).toEqual([200, 409])
  const c = await env.DB.prepare('SELECT COUNT(*) AS c FROM claims WHERE post_id = ?')
    .bind(reqId).first<{ c: number }>()
  expect(c!.c).toBe(1)
})
it('R1c non-author cannot claim', async () => {
  expect((await call(bobCookie, 'POST', `/api/posts/${reqId}/claim`, { responderId: daveId })).status).toBe(403)
})
it('R1d post detail exposes the assigned buyer', async () => {
  const d = await (await call(aliceCookie, 'GET', `/api/posts/${reqId}`)).json()
  expect(d.claim?.responder_id).toBeTruthy()
})
```

- 給 Lin 的根因修復方向（gate 條件，不是唯一實作）：`UPDATE posts SET status='claimed' WHERE id = ? AND status='open'` 後檢查 `meta.changes === 1`，並與 `INSERT INTO claims` 放在同一 `DB.batch()`（D1 batch 即單交易）。第二次的 409 必須來自這個條件式更新的結果，而不是靠另一次讀取。
- 第二段**不需要新 migration**：現有 `claims` 主鍵已保證單一代買人；R1d 只是回應欄位與 UI。
- 覆蓋狀態（02:48:30）：R1a–R1d **全無測試**；`claim` 仍是讀後寫（我 02:48 重讀確認），`GET /api/posts/:id` 仍不回傳 claims。既有測試只覆蓋「正常路徑一次 claim 成功」與「claimed 後不能再 help」。
- 人工驗（需要兩個帳號）：兩台裝置同時對同一貼文按「請你幫買」→ 一方失敗且能看到原因；重新整理後只有一位被標示為代買人；被取代的一方在自己的通知/貼文卡上看到的狀態明確。截圖兩張。

---

## 6. 各段的可部署條件

### 第一段（labId 白名單＋`claim`/`leave` 的 cutoff＋結單檢查）可部署，當且僅當

1. 第一段範圍的斷言全部有測試且綠。到 02:48:30 為止的實際進度（逐項狀態見第 12 節附錄）：
   - 已涵蓋且綠：R3a、R3c、R3f、R6a、R2a、R2b、R2c（Lin 02:4x 新增，`npm test` 9 檔 66 案例全綠）。
   - 仍缺：R4a–R4e（跨室正向斷言，**定案後才有的新項目**）、R5a–R5c（結單小計順序）、R2d、R6b、R3b（建議項）。
   - 既有案例不得被改壞：66 案例全綠即代表目前的 46 個舊案例仍綠（其中 2 個 admin 案例已依 fail-closed 語意改寫，這是本輪決策要求的修正，不算破壞）。
2. `tests/auth.test.ts` 的 admin 案例已依斷言 B 完成（02:38 後已有 5 個 fail-closed 案例，全綠）。
3. 斷言 A 的 A1、A3 與 B（B1–B3）已通過（`tests/email.test.ts` 7 案例＋`tests/auth.test.ts` 5 案例）。**A2 仍未結案**：sign-in 的 HTTP 回應仍是 200，失敗只出現在 Queue（我讀 `auth.ts:43-47` 與 `worker/index.ts` 確認；新增的 queue 案例只驗證走 retry，不是使用者端可見的錯誤）。
4. ~~`POST /api/labs` 依決策落地~~ → 移到 TBD-君，不列入本輪 gate；本輪只在報告保留現況與風險（第 11 節）。
5. `npm test`、`npm run lint`、三個 app/node/worker tsconfig 與 `tests/tsconfig.json` 的 `tsc --noEmit` 全部 exit 0。
6. 沒有新增 migration、沒有執行 `d1 migrations apply`（本輪）。若任何方案需要 schema，退回並另開一輪。
7. 已記錄回滾用的 version id。


### 第二段（認領原子性＋race）可部署，當且僅當

1. R1a–R1d 通過，且第一段案例仍全綠（第二段不該改變第一段行為）。
2. 第二次的 409 由條件式更新產生；`claims` 與 `posts.status` 在同一批次寫入。
3. 併發測試（`Promise.all`）在 CI 連跑 10 次結果穩定（race 測試不能只綠一次）。
4. 不需要、也沒有新增 migration。
5. 部署後第 7 節檢查全部通過。

### 兩段的共同非功能條件

- 本輪不改 SMTP/發信設定：報告要寫明「正式仍無 SMTP 設定 → 新使用者不能自行登入」。
- AI、Places、Queue 失敗復原、DO alarm 準時性不在本輪 gate，但必須寫在「未確認」清單。

---

## 7. 部署後檢查（唯讀，兩段各自執行）

| 順序 | 檢查 | 預期 |
|---|---|---|
| 1 | `GET /api/health` | 200（僅代表綁定存在，不可作為發信或 alarm 的證據） |
| 2 | `GET /api/posts/feed?lab=lab-104` 與 `?lab=lab-zzz` | 200／400 |
| 3 | 不在實驗室表的 labId 發文 | 400 `invalid_lab`，非 500 |
| 4 | 非管理員 `GET /api/admin/settings/smtp` | 403 |
| 5 | 對已截止貼文 `join`、`leave`、`claim` | 全部 410 |
| 6 | （第二段之後）同一貼文連續兩次 `claim` | 200／409；第一段之後仍是 200／200，這是已知未修項 |
| 7 | 已截止 offer 的 `order-sheet` 在 leave 之後 | 清單與小計不變（API 端已有測試，此處驗正式環境的實際行為） |
| 8 | `wrangler tail` 無含 token 的登入連結 | 是 |

---

## 8. 通過了什麼（本次實際做過的）

| 動作 | 實際結果 |
|---|---|
| 讀取工作樹 `posts.ts`、`labs.ts`、`me.ts`、`admin-settings.ts`、`session.ts`、`email/config.ts`、`email/send.ts`、`feed-channel.ts`、`notify/service.ts`、`app.ts`、`index.ts`、`bootstrap.ts` | 全部讀完，上文引用的行號來自這次閱讀 |
| 讀取 8 個測試檔的 `it()` 清單與 setup 輔助 | 與 Ada 第 7 節的 8 檔/46 案例一致；並逐條核對哪些舊案例會被本輪修正打破（`tests/auth.test.ts:145,176` 會；`tests/posts.test.ts` 的 leave/order-sheet 不會） |
| `npm test` 第 1 次（02:31:47，10.97s） | **2 failed / 44 passed（8 檔、46 案例）**，失敗點 = `tests/auth.test.ts:156`、`:180`，與我對 fail-closed 的預測一致；另有 `Network connection lost` 與 Vite `close timed out after 10000ms` 警告。這次跑的是 02:31 的工作樹快照，Lin 仍在改，數字可能隨之變動 |
| `grep` 查證 `redactUrlToken`／`EmailNotConfiguredError` 的呼叫點（02:32） | `EmailNotConfiguredError` 在 `sendMail()` 內被丟出；`redactUrlToken` 當時在 `worker/`、`tests/`、`src/` 無任何呼叫點（未接線）。02:37 後已被 `tests/email.test.ts` 的三個案例使用，屬於已處理 |
| `npm test` 第 2 次（02:38:30） | **9 檔、66 案例全綠**。這是 fail-closed 修正加上 Lin 新補的 A/B 測試之後的結果；仍是未提交的工作樹，不等同可部署 |
| `npm test` 第 3 次（02:48:30，26s） | 同上：**9 檔、66 案例全綠**（`Test Files 9 passed`）。仍有 Vite 未正常關閉的警告 |
| 逐檔列出全部 `it()` 標題（02:48） | 9 個測試檔、66 案例逐一對到本檔的斷言編號，結果做成第 12 節附錄。這是「誰已涵蓋、誰還缺」的依據，不是憑印象 |
| 唯讀查正式 D1（`--remote --command "SELECT …"`，02:50） | `user` 只有 1 列（君本人，`labId=lab-104`）→ 幽靈 labId 目前不會命中任何人；`labs` 正好四筆 → 「只准四室」目前由資料湊成、非規則保證。兩句都帶 `changed_db:false`，我沒有寫入正式資料、也沒有跑 migrations |
| `grep` 查證 `me.ts`／`labs.ts` 是否有 lab 存在性檢查 | 無（`labExists`／`invalid_lab` 只出現在 `posts.ts`）→ 支撐 R3f 的迴歸判斷 |
| `git diff` 逐檔讀 02:31 的變更（`session.ts`、`email/send.ts`、`posts.ts`） | 內容如第 0 節；確認 `order-sheet`/`addLine`/claim 原子性未動 |
| `git diff HEAD --stat` 與 `git diff HEAD -- worker/routes/posts.ts worker/routes/labs.ts` | 確認結單與自助新增 lab 皆未提交；M8 沒有已提交 commit |
| 讀 `docs/gap-analysis-2026-10-26.md` | 採用其正式環境證據（正式 version、`ADMIN_EMAILS` 為空、D1 已有 `price_est`）與 addLine 順序重現 |
| 新增本檔（唯一寫入） | `/Volumes/eSSD/workspace/foodwho/docs/verify-plan-2026-10-26.md` |

## 9. 還有哪些未確認（不得被解讀為通過）

1. 我跑過一次 `npm test`（02:31:47），結果見第 0/8 節：這是**並行修改中的一次快照**，不當作基線通過證明。Ada 在 01:40–01:45 測的是 46 全綠的舊工作樹；兩個數字都真，但對應的程式碼不同。真正的第一段基線要在 Lin 停止編輯後由他跑、我核對輸出與案例數。
1b. `npm test` 會在本機 workerd 內建 D1/DO（測試檔自行 `execSql` 建表）。我沒有執行 `wrangler d1 migrations apply`，也沒有寫入正式或本機持久化 DB；對正式 D1 我只下過兩句唯讀 `SELECT`（02:50，`changed_db:false`）。`npm run lint` 與各 tsconfig 的 `tsc --noEmit` 這輪我沒有重跑，其現況引用 Ada 第 7 節。
2. **D1 外鍵預設強制關閉僅引用官方文件，未在本機 workerd 實測**（02:31 後已不是主要路徑，仍屬未驗證），因此「未知 labId 會得到 500」是推定。R3a 就是為了把它變成事實或推翻它。
3. 本輪未驗證：正式 SMTP 設定、實際收信、DO alarm 是否準時觸發（既有測試只直接呼叫 `/process-due`）、Queue 失敗後的通知復原、跨 lab 的 DO 掃描（`feed-channel.ts` 三段查詢沒有 `lab_id` 條件）、AI/Places、rate limit 的原子性、正式版本 `2e532b76` 與工作樹的逐檔差異。
4. 前端狀態（截止後按鈕、跨室標示、指派誰）我這裡只能驗 API 契約；UI 的實際操作與截圖需要 Pixel 與兩個真實帳號，屬於人工驗，不在自動化 gate。
5. 我沒有讀取正式環境的 secret／vars 值（只引用 Ada 已記錄的 `ADMIN_EMAILS` 為空）。正式設定若要核對，屬發版後的第 3 節人工驗步驟 1。

## 10. 附加觀察（不在本輪 gate，但要在發版後處理）

- `help` 沒有撤回機制：`leave` 只刪 `kind='join'`（`posts.ts:342-343`），舉手者無法撤回，被取代者仍留 `help` 列。
- 發文限流是「先查後寫」（`posts.ts:46-59`），併發可同時通過；與 `labs.ts:35-41` 的 lab 名稱去重是同類 race。
- `POST /api/_bootstrap/magic-link` 的 key 可用 query 參數且沒有一次性關閉（`bootstrap.ts:5-8,30`）；正式使用時應停用。
- ~~`redactUrlToken()` 沒有呼叫點~~：02:31 如此，02:37 已由 `tests/email.test.ts` 涵蓋（已處理）。仍建議在實際會輸出 URL 的地方（通知／錯誤訊息）使用它，而不是只在測試裡用。
- SMTP 未設定時，`worker/index.ts` 的 consumer 會 `message.retry()`；`wrangler.jsonc` 的 consumer 沒有 `max_retries`／`dlq` 設定。每一筆 magic-link 信都會重試到 Cloudflare 預設上限後被丟棄，期間沒有 DLQ 可查。重試上限與最終去向**未驗證**。
- 使用者端仍看不到登入信失敗：sign-in 回 200、UI 顯示「已寄出」。這是斷言 A2 尚未結案的用戶端症狀，需要與 Pixel 一起定 UI 行為。
- `order-sheet` 的 `total` 為 best-effort（作者自己的 structured 品項 `price_est` 恆為 `null`），不應被顯示或複製成「應付總額」。

## 11. 決策狀態（2026-10-26 02:44 更新）

| # | 項目 | 狀態 | 對本計畫的影響 |
|---|---|---|---|
| 1 | 跨實驗室可見性 | **已答**：不隔離（Akari 02:44，依君原始需求 R1） | R4 改為正向斷言（R4a–R4e），不再是 blocking。我保留一句誠實標記：這是隊友轉述的需求解讀、不是君的直接確認；由於它與 Ada 引用的原始需求文字一致，我照此撰寫測試。若君日後改採隔離，R4 整節要重寫成 403/404 分支 |
| 2 | `POST /api/labs` 自助新增 | **TBD-君**（Akari 正在生成選項：a 移除／b 僅管理員／c 可建立不能發文） | 不列入本輪 gate。R3e 保留為佔位。若選 (b)，後續回合的 gate ＝非管理員 `POST /api/labs` → 403，且空 `ADMIN_EMAILS` 時所有人 403（這條已被現有 admin 測試涵蓋）；若選 (a)，要刪 `labs.ts:30-49` 與 `tests/labs.test.ts` 相關案例；若選 (c)，要在 `labExists` 之外加「可被發文使用」的標記欄位，那就需要新增 migration——本輪不允許，所以 (c) 必然在後續回合 |
| 3 | 正式 `ADMIN_EMAILS` 是否設值 | **已答**：本輪不改正式設定、不部署；值在部署回合由君提供後才設 | 本輪不需要 email 清單。我只要 fail-closed 斷言（已有測試且綠）＋設值程序（已寫在第 3 節末）。正式現況照實寫：空名單＝無人可改寄信設定，這是本輪預期的安全狀態 |

我這一輪不再有待君回答的問題；上面第 2 項是 Akari 正在進行的選項生成，不是我要追的 blocking。

---

## 12. 附錄：斷言 ↔ 現有測試對照（基準 02:48:30 的工作樹，66 案例全綠）

「已有且綠」＝我在 `tests/*.test.ts` 的 `it()` 標題裡讀到對應行為、且該次執行通過。「缺」＝沒有對應案例。這張表是第一段的實際進度，不是我對計畫的意見。

| 斷言 | 內容 | 狀態 | 對應現有案例（檔:行） |
|---|---|---|---|
| A1 | 無 SMTP 時 `sendMail` 明確丟出 | **已有且綠** | `tests/email.test.ts:37` |
| A2 | 登入流程不得靜默成功（使用者端） | **缺** | 只有 `email.test.ts:70`（queue 走 retry）與 `auth.test.ts:185`（admin test 端點 502）；sign-in 本身的 HTTP 結果無案例 |
| A3 | 日誌/錯誤不外洩 token | **已有且綠** | `email.test.ts:44`、`:60`、`:99`、`:105`、`:111` |
| B1–B3 | `ADMIN_EMAILS` fail closed | **已有且綠** | `auth.test.ts:145`、`:150`、`:160`、`:165` |
| R2a | 截止後不得 leave（410） | **已有且綠** | `posts.test.ts:419` |
| R2b | 已結單（closed）不得 leave，且保留參與紀錄 | **已有且綠** | `posts.test.ts:392` |
| R2c | 不存在的貼文 leave → 404 | **已有且綠** | `posts.test.ts:387` |
| R2d | 對 request 呼叫 leave 不得靜默 200 | **缺** | — （實作仍回 200 不刪東西） |
| R3a | 發文到未知 lab → 400 `invalid_lab` | **已有且綠** | `posts.test.ts:321` |
| R3c | feed `?lab=` 未知 → 400 | **已有且綠** | `posts.test.ts:347` |
| R3f | 幽靈 profile lab → feed 400 | **已有且綠**（現狀被固定成 400） | `posts.test.ts:332` |
| R3b | `PATCH /api/me` 的 labId 也要驗證 | **缺（建議項，非本輪 gate）** | `me.ts` 無檢查 |
| R3d | 四室仍可用 | 部分 | `auth.test.ts:136`（labs 清單為 4 筆）；各室 feed 可用無案例 |
| R3e | lab 建立權限邊界 | **TBD-君**（不在本輪 gate） | `labs.test.ts:86` 目前反而保證任何登入者可建 lab |
| R4a–R4e | 跨室可見與操作的**正向**斷言 | **全缺**（02:44 定案後新增的工作） | — |
| R5a | 小計與 join 順序無關 | **缺** | `posts.test.ts:248`、`:278` 只固定其中一種順序 |
| R5b | total 只加完整行並保留 partial | 部分 | `:248` 斷言 `partial=true`；跨行混合情境無案例 |
| R5c | 品項 key 正規化（大小寫／全形） | **缺**（且取決於未定的產品選擇） | — |
| R6a | 過期 request 不得 claim | **已有且綠**（實作選 409） | `posts.test.ts:355` |
| R6b | 作者仍可關閉過期貼文 | **缺** | `:187`、`:305` 只測未過期 |
| R1a | 第二次 claim 應被拒 | **缺** | — |
| R1b | 併發 claim 只一個成功、claims 只一列 | **缺** | — |
| R1c | 非作者 claim → 403 | **缺** | — |
| R1d | 貼文明細回傳已指派對象 | **缺** | `GET /api/posts/:id` 仍不回傳 claims |

**結論**：第一段（labId＋cutoff＋結單）的「labId 與 cutoff 一致性」兩條主線已有測試；**結單小計（R5）與跨室正向斷言（R4）完全沒有覆蓋**，第一段若要宣稱完成，這兩項要先補。第二段的四條（R1a–R1d）目前全缺，符合尚未開始的預期。

---

## 13. 最終發版 gate 彙總（2026-10-26 10:55 更新，Rigel；對應交辦 2c404ca6）

本節基準＝10:20 後的工作樹。我本人核對過：`find worker src tests -newermt '2026-10-26 10:20'` 只有 `worker/routes/posts.ts` 與 `tests/posts.test.ts` 兩檔（與 Akari 的 mtime 核對一致，無越界）。HEAD 仍 `7b3b437`，未 commit、未部署、未 apply migrations。

第 12 節中 **R1a／R1b 兩行已過時**：第二段已新增對應案例於 `tests/posts.test.ts` —— `:458`「兩人同時 claim → 只有一個成功，posts 與 claims 指向同一人」（`Promise.all` 雙 claim，斷言恰好一筆 200、一筆 409 `invalid_state`、claims 只一列且與贏家一致）、`:479`「已被認領後換人 claim → 409，代買人不變」、`:492`「同一作者、同一 responder 重複 claim → 冪等 ok:true，不產生第二列」。R1c（非作者 claim 403）仍無案例。**R1d（貼文明細回傳已指派對象）仍缺**，即下述 13.3(b)。

### 13.1 G-C1：正式 D1 跨實例並發 —— 新增人工驗收斷言（不阻擋部署，部署後 24h 內必做）

本地 race 測試（`tests/posts.test.ts:458-477`）只證明**單一 workerd 實例＋單一本機 D1** 內的互斥。正式環境「同一貼文只有一個代買人」的權威防線是 `worker/routes/posts.ts:427-433` 的條件式 UPDATE（SQLite 寫入序列化＋`meta.changes` 為唯一勝負判斷，:434-443），這條跨實例路徑 vitest 完全觸及不到。

| 項目 | 內容 |
|---|---|
| 嚴重度 | **中**（觸發機率低、失敗影響高：失敗形態正是本輪修的缺陷——代買人被無聲換掉） |
| 觸發條件 | `claim` 僅作者可呼叫（`posts.ts:394`），所以真實並發＝**作者連點兩下**（PostCard 的 Claim 按鈕無防抖）或作者同時在手機與電腦兩個 session 對同一貼文按 claim |
| 人工驗收步驟 | 1) 正式環境建一則 request，由兩個帳號分別 help；2) 作者在兩個裝置/無痕視窗同時開貼文明細；3) 同一秒內分別對兩個不同 helper 按 Claim；4) 斷言：只有一個動作生效、重新整理後貼文顯示「已有人認領」且內容與贏家一致（在前端顯示代買人尚未實作前，以「第二人按 claim 後無效、不覆蓋」為準）；5) 兩邊改按**同一** helper 重複送出 → 皆成功且不改變結果（冪等路徑） |
| 為何無法在 vitest 自動化 | 本地 miniflare/workerd 只有一個 D1 實例，無法模擬兩個 Worker 實例（多 PoP）同時寫同一個正式 D1；且 `batch()` 的事務語意本地與正式不同——本次實作（`posts.ts:421-426` 註解）已刻意不把 batch 當互斥保證，測它也沒有意義 |

### 13.2 G-C2：claim 的 400/409 次序行為差異 —— 已確認，接受，不阻擋

- **基準**（`git show 7b3b437:worker/routes/posts.ts`）:269-275 狀態守門（→409 `invalid_state`）在 `responder_required`（:275，→400）**之前** → 「空 body＋非 open 貼文」舊版回 **409**。
- **現況**（`worker/routes/posts.ts:396-412`）：`responder_required`（:398）移到狀態守門（:400）**之前** → 同一組合現在回 **400**。
- **根因**（非筆誤）：冪等重播判斷（:401-410）必須先拿到 `responderId` 才能進入狀態分支，次序調整是結構性必要。
- **相容性**：錯誤碼集合未新增（`invalid_state`/409、`responder_required`/400 皆既存在）；前端唯一 claim 呼叫點（`src/components/PostCard.tsx:310`）必帶 `responderId`，UI 不會走到這條路徑。
- **測試依賴查核**：`tests/` 內 `responder_required` 字串 0 命中；全部 `/claim` 呼叫（`posts.test.ts:215、375、460-461、483、495`）皆附 `responderId`——**沒有任何測試依賴「空 body＋非 open→409」**。
- **處置**：寫入發版說明的「無效輸入優先序變更」，不列 blocking。

### 13.3 G-C3：PostCard「選定代買人／已截止狀態」唯讀驗收（本節未改任何程式碼）

**(a) 已截止／已結單狀態顯示 — PASS**（驗證方式＝程式路徑＋API 欄位逐條對照；未實際開瀏覽器，理由見結論）
- 狀態徽章：`src/components/PostCard.tsx:31-37`（STATUS_STYLE 覆蓋 open/claimed/closed/cancelled/expired）＋ `:133-137` 渲染 `t('status.' + post.status)`。
- 兩語系字串齊備：`src/i18n/locales/zh-TW/feed.ts:10-16`（開放中／已有人認領／已結束／已取消／已截止）、`src/i18n/locales/en/feed.ts:11-15`（Open／Claimed／Closed／Cancelled／Cutoff passed）。
- 欄位確實來自 API：feed 列表（`worker/routes/posts.ts:107-111`）與明細（`:195-196`）都對 `status` 套用 `effectiveStatus`（過 cutoff 未持久化也回 `expired`）；前端 `PostCard.tsx:113` 以 `closedish = post.status !== 'open'` 在 `:211` 隱藏整個操作區 → 截止/結單後無法再 join/help/close/cancel。
- 判定說明：這條鏈是「effectiveStatus → JSON → 徽章＋操作區隱藏」，三段都有程式證據，靜態可判定；(b) 的 FAIL 也由「資料來源不存在」決定，開瀏覽器不可能翻案，故未花時間起 dev server（若要補拍截圖，後續回合補做即可）。

**(b) 顯示選定代買人 — FAIL（未實作，且是派工邊界缺口）**
- API 不回傳 claims：`GET /api/posts/:id` 回應只有 `post`/`responses`/`structured`（`worker/routes/posts.ts:195-199`）；`worker/**` 讀 claims 的三處（:405、:437、:444-448）都在 claim 路由內部，**沒有任何端點把代買人送給客戶端**。
- 前端無欄位也無顯示：`src/lib/feed-types.ts:26-40`（PostDetail）無 claims/responder；`src/**` 全文搜尋 `responder|claims` 只有 `PostCard.tsx:309-311`（claim 的請求參數，不是顯示）。
- 連帶缺陷：`PostCard.tsx:307-316` 在貼文已 claimed 後仍對**每個** helper 顯示 Claim 按鈕（該處無 `closedish` 守衛）→ 作者完成認領後看不出選了誰；誤點他人時 `src/lib/api.ts:11-14` 拋 `ApiError`，而 `PostCard.tsx:310` 的 onClick 沒有 catch → UI 無任何提示（靜默失敗）。
- 責任界線：這是原始交辦第 (3) 項的後半。根因在後端（明細端點缺欄位），前端缺顯示是後續。**Lin 的兩段與 Pixel 的範圍都沒涵蓋它**＝派工邊界缺口，不是任何人的實作失誤。
- 建議修法（下一輪照常分區）：Lin＝`GET /api/posts/:id` 增 `claim: { responder_id, responder_name } | null`（JOIN users 取自 claims）＋測試；Pixel＝明細顯示「已選代買人：X」、claimed 後隱藏 Claim 按鈕、`act()` 加錯誤提示。
- 嚴重度：**高**（原需求明列的驗收項，且影響作者對結果的信任——「我到底選了誰」在 UI 上無答案）。

### 13.4 不准部署的條件（最終 gate）

硬性前提（缺一不可，皆為本輪可機測）：
1. `npm test` 全綠（現況基準 9 檔 72 案例）；
2. `npm run lint` exit 0；
3. `npm run build`（含 `tsc -b`）exit 0。

**任一成立即不准部署（blocking）：**
- **B1**：13.3(b)——「貼文明細顯示選定代買人」未實作。除非君明確把它移出本輪（記錄為範圍刪減並另開交辦），否則第 (3) 項只完成一半，不得宣稱「四室媒合打通」全部驗收通過。
- **B2**：72 案例中任何一條變紅、lint 非 0、或 build 非 0。
- **B3**：race 測試（`posts.test.ts:458`）被刪除、跳過或弱化（斷言必須維持「恰好一成功一 4xx＋claims 與 posts 指向同一人」）。
- **B4**：部署回合未排入 `db:apply:remote`（`migrations/0003_order_sheet.sql` 仍 staged，而結單小計已依賴 `responses.price_est`）——runbook 少了這步就不得部署。
- **B5**：部署時順手改 `wrangler secret` 或 `ADMIN_EMAILS` 而未經君：本輪已定案空名單＝無管理員是預期安全態，設值要走程序。

**可部署、但部署後 24 小時內必做（非 blocking）：**
- G-C1 正式跨實例並發人工驗（13.1）。
- 第 7 節的 `GET /api/health`＋根路徑檢查照常執行。

**已接受並記錄（非 blocking）：**
- G-C2 claim 400/409 優先序變化（13.2），列入發版說明。

### 13.5 本輪實測記錄（Rigel 本人，10:52–10:55）

| 指令 | 結果 |
|---|---|
| `git rev-parse HEAD` | `7b3b4371c985…`（未變） |
| `find worker src tests -newermt '2026-10-26 10:20'` | 僅 `worker/routes/posts.ts`、`tests/posts.test.ts`（第二段範圍無越界） |
| `npx vitest run` | **Test Files 9 passed；Tests 72 passed (72)；TEST_EXIT=0**；尾端 `Network connection lost`／Vite 未退出為基線既有現象（與 Akari 10:4x、Lin 的獨立執行一致） |
| `npm run lint` | exit 0，僅既存 warning `tests/notifications.test.ts:19` |
| `git show 7b3b437:worker/routes/posts.ts` | 基準 claim 次序核對（:269-275 狀態守門在前）——支撐 13.2 |

**本輪我未做**：未起 dev server 拍 UI 截圖（判定依據見 13.3(a)）、未跑 `npm run build`（Lin 的回合已報 exit 0，我未重複）。

---

## 14. Q1-A：命令與 API／安全基線獨立複核（2026-10-26 13:45–13:48，Rigel）

### 14.1 範圍、版本與判定

- 本節是 Q1-A，不是 Q1-B，也不是整體可部署簽核。依 Ada 分段交辦，程式唯讀，只在本檔末尾追加；上面所有歷史記錄完整保留，舊數字與舊缺陷不可當成目前版本的結論。
- HEAD：`7b3b4371c985c0b54c07c3ae3914aca024299900`；驗證對象為未提交工作樹，不是 HEAD 的已提交程式，也不是正式 Worker。
- 指定六項命令均獨立執行一次，全部 exit 0。**命令 gate 通過；安全證據仍有一項缺口：token 遮罩測試的比對常數與 URL token 不符，不能簽為完整通過。**交 Ada 複核與決定後續補驗，不自行修程式。
- Q1-B 姓名／狀態守門／可見錯誤、登入 UI 與 subtotal=null／partial 畫面互動仍待另派；**不提前宣稱整體可部署或正式可用**。

### 14.2 本人執行的命令與原始日誌

時間均為 2026-10-26、Asia/Taipei（UTC+08:00），開始／結束採命令程序時間，不以 Vitest 內部 duration 代替完整結束時間。

| 指令 | 開始–結束 | 本次結果 | 結束碼 | 日誌 |
|---|---|---|---|---|
| `npx --no-install vitest run tests/posts.test.ts` | 13:45:53–13:46:01 | 1 檔、36 案例通過 | 0 | `gate-1.log:10–13` |
| `npm test` | 13:46:01–13:46:20 | 10 檔、86 案例通過 | 0 | `gate-2.log:59–66` |
| `npm run lint` | 13:46:20–13:46:20 | oxlint，零警告輸出 | 0 | `gate-3.log:1–4` |
| `npm run build` | 13:46:20–13:46:23 | `tsc -b && vite build` 完成；保留 import 提示 | 0 | `gate-4.log:3,28–41` |
| `npx --no-install tsc -p tests/tsconfig.json --noEmit` | 13:46:23–13:46:24 | 零錯誤、空輸出 | 0 | `gate-5.log` |
| `git diff --check` | 13:46:24–13:46:24 | 空輸出 | 0 | `gate-6.log` |

本輪獨立日誌目錄（未覆寫 Ada 或 Lin 日誌）：

`/private/var/folders/xb/dcdhjj2n0gb7vnhs44hz_tlr0000gn/T/opencode/rigel-q1-a-20261026-134553/`

另含 `gates.json`（精確 ISO 時間／exit code）、`head.log`、`git-status-before.log`、`snapshot-before.json`、`snapshot-check.json`、`token-assertion-audit.json`。命令前後對 git 已追蹤與非忽略未追蹤檔案做 SHA-256 比對，報告追加前 `changed_files=[]`；build 的忽略產物不在此證明範圍內。沒有還原、stash、提交或修改原始碼。

### 14.3 API／安全斷言逐項核對

下列 API 結果來自本人本輪執行的 Cloudflare Vitest／workerd 測試。`vitest.config.ts:1–12` 使用 `@cloudflare/vitest-plugin`；`tests/posts.test.ts:32–51,86–97` 經 `worker.fetch` 與隔離 binding，SQL 建表只在測試前提執行，並非 `db:apply:local` 或 `db:apply:remote`。

| 項目 | 實讀的契約與斷言證據 | Q1-A 結果／限制 |
|---|---|---|
| 明細 claim | `worker/routes/posts.ts:195–208` JOIN user 並回 `claim`；`tests/posts.test.ts:679–719` 驗未認領 null、贏家 ID、Alice／Carol 姓名與 created_at 為 number | API 案例通過；舊 13.3(b)「API 缺 claim」已不適用。UI 顯示與錯誤不可由 API 推定，留 Q1-B |
| SMTP 缺設定／空白 host | `worker/app.ts:28–42` 在 better-auth 之前回 503／EMAIL_NOT_CONFIGURED；`tests/auth-email-gate.test.ts:118–146` 驗 code、文案、無 bootstrap 指引、verification 零增量與入隊零次 | 本輪全套包含該檔 6 案例，均通過。NOTIFY_QUEUE 在 `:23–35` 是可觀察 send 的測試替身，並非正式 Queue |
| SMTP 有設定控制路徑 | `tests/auth-email-gate.test.ts:165–215` 驗 200、verification +1、恰一筆 magic_link、verify session、清除設定後重新 503 | 隔離路徑通過；host 為 `.invalid` 測試前提，200 只表示受理／入隊，不表示真實收信 |
| 未知價順序與總額 | `tests/posts.test.ts:380–481` 的六案例：未知前／後、跨行 total=30、全已知 180、全未知 null、已知零元 0；`worker/routes/posts.ts:248–261,309–314` 保留 null 並只加完整行 | 六案例通過；數量、價格單位與 trim 分組未因本輪 QA 更動。joinAt `:354–370` 明確設定排序；UI 留待 Q1-B |
| admin fail-closed | `tests/auth.test.ts:150–175` 驗空名單 403、名單外 GET／PUT 403、只有空白 403、名單內大小寫／空白容忍 200；`worker/auth/session.ts:39–53` 保留空名單拒絕 | 既有 API 案例通過；測試內變更的是 env 替身，不是正式 ADMIN_EMAILS |
| 認領 race／不換人／冪等 | `tests/posts.test.ts:626–675` 保留 Promise.all、恰一個 200、一個 4xx／invalid_state、posts.status=claimed、claims 恰一列且指向贏家；換人 409 不改贏家，同人重播 200 不增列 | 本輪 posts 聚焦與完整測試各執行一次均通過；未作 CI 連跑 10 次或正式跨實例並發 |
| 截止防護 | `tests/posts.test.ts:519–550` 仍驗過期 request claim=409 且 status 不變；`:553–598` 驗 leave 404／closed 410 保留參與列／expired 410 | 案例通過；舊第 7 節「全部 410」不能套用目前 claim 契約 |
| Queue 未設定 retry | `tests/email.test.ts:69–95` 以 MessageBatch 替身驗 retry=1、ack=0 | 替身控制流程通過，不等於正式 Queue 故障後可復原 |
| token 不外洩 | `tests/email.test.ts:13–15,56,65,101` 比對常數與 URL token 不一致 | **證據缺口，詳見 14.4；不能以 86 全綠簽為 token 防洩漏驗收通過** |

額外邊界：`worker/routes/posts.ts:406` 有非作者 claim 403；`worker/routes/admin-settings.ts:19` 依序 requireUser／requireAdmin，`worker/auth/session.ts:18–24,41` 有未登入 401。這些路徑已讀，但目前 `tests/` 搜尋沒有非作者 claim 或 admin 未登入 401 的專屬斷言；`tests/auth.test.ts:81–84` 只直接驗 `/api/me` 未登入 401。不把靜態守門存在說成上述端點已動態覆蓋。本次未新增測試，未刪、skip 或弱化原有斷言。

### 14.4 安全證據缺口：token 斷言比對錯誤

- 本人實讀 `tests/email.test.ts:15`：`TOKEN` 為遮蔽符號常數，並不是 `MAGIC_URL` 中的 token。與隊友先前「完整 token 比對」摘要不符，以目前檔案為準。
- 三處負向斷言為 `:56`（Error.message）、`:65`（warn 輸出）、`:101`（redactUrlToken 結果），不是四處；均使用 `not.toContain(TOKEN)`。
- 以唯讀 Python 解析這兩個常數、僅輸出布林值、不輸出 token：`TOKEN_matches_URL_token=false`；`unchanged_URL_passes_notToContain_TOKEN=true`。也就是**即使把未遮罩 MAGIC_URL 原封不動回傳，現有負向條件仍會通過**。反例保存於 `token-assertion-audit.json`。
- 根因是測試檢查了錯誤字串，症狀是測試全綠卻無法攔截完整 token 外洩。此項為測試證據不足，**不是已重現產品洩漏**：目前 `worker/email/send.ts:30–37,46–47` 的程式分別有 token 遮罩與只記錄 to／subject，但本輪不以靜態閱讀補簽安全驗收。
- 建議由 Ada 另派窄範圍修正與紅到綠補驗；Rigel 本輪不修產品或測試。未在文件／日誌／聊天揭露任何真實 token 或 secret。

### 14.5 保留的工具警告與舊紅日誌

- 本輪 `gate-1.log:4–6` 與 `gate-2.log:8–54` 有建立遠端連線、AI binding 可能使用遠端資源／產生費用提示。**隔離 D1／HTTP 替身不代表所有 binding 都保證離線**，不把它描述成正式 AI 功能通過，也不為消除提示改設定。
- `gate-2.log:57`：`Uncaught (in promise) ... Network connection lost.`；`:64–66`：`close timed out after 10000ms` 與 Vite 伺服器未退出提示。程序最後 exit 0／86 passed 為事實，但不稱工具乾淨結束；本輪未判定根因、未無限重跑。
- `gate-4.log:28`：`INEFFECTIVE_DYNAMIC_IMPORT`，auth.ts 同時有靜態／動態 import，不會另外分 chunk；build 仍 exit 0。lint 是零警告，不與此 build 提示混稱。
- 唯讀核對 Lin 的 `lin-l3/red.log:10–22` 有 `queryA ENOTFOUND smtp.test.invalid`，`:25` 有 Better Auth `Database schema mismatch`；`:85–86` 是 2 failed／34 passed。這是**Lin 保存的舊紅結果，不是 Rigel 重跑舊版**。DNS／schema 訊息本輪只列未判因，不能因目前綠燈就稱已修復；未為它們 apply schema 或修改產品。

### 14.6 B4 修正與未執行清單

- **B4 以本節取代舊 13.4 的盲目 apply 要求**：正式 D1 的 `0003_order_sheet.sql` schema 已由 Ada 先前唯讀查詢確認套用（原交辦單 `docs/handoff-repair-2026-10-26.md:95`、`docs/ada-l3-review-2026-10-26.md:67`）。本輪沒有重查正式 D1，這是有來源的先前確認，不冒充 Rigel 本次正式驗證。發版前置條件是確認 schema 相容，**不是看到 migration staged 就再次 apply**。
- **Q1-B 未執行／待另派**：掛載瀏覽器 UI 互動、姓名／狀態守門／可見錯誤、登入 503 不誤報成功與復原重試、兩語系、subtotal=null／partial 顯示。沒有開瀏覽器或啟動隔離 HTTP 伺服器。
- **正式健康未執行／待另輪**：`GET /api/health` 與正式根路徑；本地測試不代替正式 binding 健康。
- **真實登入／收信未執行／待另輪**：正式 SMTP、真正 magic-link 收信與點擊、管理員測試信、通知送達；本輪未寄真實信。
- **正式 D1 race 未執行／待另輪**：跨實例並發、連續操作與狀態一致性；另有 claim 的 UPDATE／INSERT 分開執行（`worker/routes/posts.ts:439–460`），中間故障的恢復未驗證，不以本地競爭通過推定故障原子性。
- **DO alarm／Queue 復原未執行／待另輪**：alarm 準時性、正式重試／最終去向、失敗後復原；既有 `/process-due` 或 batch 替身不是這些結果。
- 未提交、部署、套用持久化 migration、新增依賴、改 secret／ADMIN_EMAILS、新建 Worker／public hostname 或變更基礎設施。只追加本節與保存自有 QA 日誌；本輪結論交 Ada 複核，**整體發版 gate 保留待驗收**。

## 15. S1 獨立複核：更新 Q1-A token 證據缺口（2026-10-26 15:03–15:05，Rigel）

### 15.1 範圍與目前判定

- 依 `docs/ada-s1-review-2026-10-26.md:68–76`，本輪只複核 S1／原 Q1-A token 缺口。程式唯讀，唯一 repo 編輯是在本檔末尾追加本節，歷史內容保留；不執行 Q1-B，也不簽整體可部署。
- 驗證對象為目前未提交工作樹；HEAD 仍為 `7b3b4371c985c0b54c07c3ae3914aca024299900`。不是只驗 HEAD，也不是正式 Worker。
- **原 14.4 的錯誤 TOKEN 比對缺口可解除：目前 TOKEN 等於實際 MAGIC_URL 的非空完整 token，原始未遮罩 URL 會被真正比對值偵測，不能通過負向條件。**14.3／14.4 的舊判定保留作歷史，由本節更新目前狀態。
- 本次通過限於指定 fixture、缺 SMTP 設定的錯誤／紀錄路徑、Queue 替身及遮罩函式。不是所有輸入的安全證明，更不是已完成真實 SMTP、正式 Queue 或整體發版驗收。

### 15.2 從實際檔案獨立解析，不回顯原值

- 本人以 repo 既有 TypeScript AST 讀取 `tests/email.test.ts`，只抽取 `MAGIC_URL` 宣告（13–14 行）、`tokenFromUrl`（17–19 行）與 `TOKEN`（20 行），轉譯後於隔離 Node context 執行，再以獨立 `new URL(...).searchParams.get('token')` 解析比對。不以工具畫面的遮蔽文字或隊友結果取代原值。
- 同一探針抽取實際 `worker/email/send.ts:30–37` 的 `redactUrlToken` 執行有效 URL 與 fallback；沒有呼叫 sendMail、HTTP 或 SMTP。這是函式級 Node 探針，不冒充 workerd API 或正式端到端。
- 探針 exit 0；`source-proof.json` 只含布林、行號與檔案指紋：
  - `tokenNonempty=true`、`tokenMatchesFullUrlParameter=true`。
  - `rawUrlContainsActualToken=true`、`rawUrlWouldPassNegative=false`、`rawUrlWouldPassFullUrlNegative=false`。
  - `validUrlRemovesActualToken=true`、`validUrlHasPositiveMask=true`、`validUrlPreservesCallback=true`。
  - `fallbackRawContainsActualToken=true`、`fallbackRemovesActualToken=true`、`fallbackHasExactMask=true`。
- 正向遮罩值由 URL 參數解析及 fallback 完整結構比較確認，並同時要求輸出不含真正輸入 token；不是只看輸出是否有遮蔽符號。
- 受檢 `tests/email.test.ts` SHA-256：`8f2d077d18d570b41e903d2de0ccaf08d1e7039dda5e94268bd7bb67ec8bee3d`。診斷不含 token／fixture URL 原值；命令日誌保存時也針對這兩個原值作移除防護，其他工具訊息保留。

### 15.3 workerd 測試斷言核對與獨立 gate

| 項目 | 實際檔案與行號 | 本輪結果／邊界 |
|---|---|---|
| 非空、完整一致的比對前提 | `tests/email.test.ts:40–47` | 布林斷言通過；helper 對缺參數回空字串，不宣稱 helper 自動拋錯 |
| 原始未遮罩控制組 | `tests/email.test.ts:49–54` | 非空 token 存在於原始 URL 的正向檢查通過，另有 15.2 的負向條件反例 |
| 明確失敗及 Error.message | `tests/email.test.ts:57–80` | EmailNotConfiguredError、可除錯文案與完整 token／URL 不外洩檢查通過 |
| console.warn | `tests/email.test.ts:82–91` | 正向要求出現未設定紀錄標記，再以真正 TOKEN／MAGIC_URL 檢查紀錄不含原值 |
| Queue error／warn 與 retry | `tests/email.test.ts:93–129`；`worker/index.ts:17–29` | spies 合併收集 warn／error，完整原值負向檢查通過，retry=1、ack=0；MessageBatch 是測試替身，不是正式 Queue 復原 |
| 有效 URL 與 callbackURL | `tests/email.test.ts:133–143` | 真正 token 消失、輸出不同、token 參數為遮罩值與 callbackURL 保留，均通過 |
| 無 token URL 與非 URL fallback | `tests/email.test.ts:145–161` | 無 token URL 不變；fallback 基本結構及真正輸入 token 的正向控制／負向遮罩均通過 |

時間均為 2026-10-26、Asia/Taipei（UTC+08:00）；下表採程序開始／結束時間，精確 ISO 時間另存 `gates.json`。

| 本人實際執行指令 | 開始–結束 | 結果 | 結束碼 | 日誌 |
|---|---|---|---|---|
| `npx --no-install vitest run tests/email.test.ts` | 15:03:23–15:03:31 | 1 檔、10／10 案例通過 | 0 | `email.log` |
| `npm test` | 15:03:31–15:03:52 | 10 檔、89／89 案例通過 | 0 | `all.log` |
| `npx --no-install tsc -p tests/tsconfig.json --noEmit` | 15:03:52–15:03:54 | 零型別錯誤、空輸出 | 0 | `types.log` |
| `git diff --check`（報告追加前） | 15:03:54–15:03:54 | 空輸出 | 0 | `diff.log` |

本輪自有日誌目錄：

`/private/var/folders/xb/dcdhjj2n0gb7vnhs44hz_tlr0000gn/T/opencode/rigel-s1-20261026150323/`

另存 `source-proof.json`、`gates.json`、`snapshot-before.json`、`snapshot-check.json` 與報告追加前副本。命令前後 git 已追蹤／非忽略未追蹤檔案 SHA-256 比對為 `changedFiles=[]`；忽略產物不在此證明範圍。沒有覆寫 Ada／Lin 日誌、修改測試或產品。

追加後於 15:05:07 再核對：唯一變更為本報告，`historyPrefixPreserved=true`，原歷史 SHA-256 為 `2d9cec33d9c0510ceaf7465f4f5e16bf99998b77d3f34a368a11868e2097029c`；`git diff --check` 再次 exit 0。證據為 `final-proof.json` 與 `diff-final.log`。

### 15.4 警告、證據來源與未驗證事項

- 本輪 email 與完整測試仍有遠端連線／AI binding 可能使用遠端資源並產生費用提示；完整測試另有 `Network connection lost`、`close timed out after 10000ms` 與 Vite 未退出提示。原文保留於日誌；exit 0 不能描述成工具無警告或乾淨關閉，不改設定或反覆重跑消除訊息。
- 本次沒有重跑 lint／build，Ada 最後修改後的結果僅為 `docs/ada-s1-review-2026-10-26.md:59–62` 的他人證據；本輪不冒稱本人獨立執行。未採信 Lin 的正體字集 grep 作語言證據，本節直接核對新增文字。
- 紅到綠來源仍為 Lin 舊紅日誌與後續綠結果，Ada 報告 `:47–51` 已區分 9 與 10 案例；本人本輪未回復舊版或重跑紅測試，不冒稱同一測試集合。原 Q1-A 舊紅日誌的 DNS／schema 訊息沿用 14.5 的未判因狀態，不因此改產品或套 migration。
- **本輪未執行**：Q1-B 瀏覽器互動、兩語系、姓名／狀態守門／可見錯誤、登入 503 UI 與復原重試、subtotal=null／partial 畫面；正式健康與 binding；真正登入／SMTP 收信／通知；設定存在但真實 SMTP 故障；正式 D1 跨實例 race 與中間故障；DO alarm／正式 Queue 重試與復原。
- B4 沿用 14.6 的先前 `0003_order_sheet.sql` schema 確認，本輪未查正式 D1，也不盲目 apply。14.3 其他安全覆蓋限制仍保留，沒有因本段 token 通過而消除。
- 未提交、部署、套持久化 migration、新增依賴、改 secret／ADMIN_EMAILS、Worker／hostname 或基礎設施；未寄真實信。**S1 獨立複核通過、原 Q1-A token 比對缺口解除，交 Ada 複核；Q1-B 待另派，整體可部署結論仍保留。**

## 16. Q1-B 瀏覽器段：環境阻擋，尚未驗收（Rigel，2026-10-26）

- 執行時間：15:23–15:25，Asia/Taipei；Repo `/Volumes/eSSD/workspace/foodwho`，HEAD `7b3b437`。
- **判定：Q1-B BLOCKED，不是產品測試失敗，也不是通過；整體可部署結論保留，交 Ada 複核。** 沒有重跑已完成的 Q1-A 命令或 S1 測試。
- 已讀 `docs/ada-s1-review-2026-10-26.md` 與 `docs/handoff-repair-2026-10-26.md:85–96`；程式僅讀取。原 Q1-A token 證據缺口解除的歷史結論不變。

### 16.1 實際啟動、瀏覽器操作與請求序列

為避免任何 Worker／SMTP 副作用，以隔離、純前端 Vite 啟動來源頁面；`configFile:false` 不載入 repo 的 Cloudflare plugin。沒有啟動 Worker，沒有建立 API 替身或執行登入提交。

```sh
node --input-type=module -e 'import {createServer} from "vite"; import react from "@vitejs/plugin-react"; import tailwindcss from "@tailwindcss/vite"; const server=await createServer({configFile:false,plugins:[react(),tailwindcss()],server:{host:"127.0.0.1",port:5199,strictPort:true}}); await server.listen(); console.log("Q1-B isolated frontend PID="+process.pid); server.printUrls();'
```

依實際工具呼叫順序：

1. 純前端伺服器啟動，輸出 `Q1-B isolated frontend PID=60487`、`Local: http://127.0.0.1:5199/`。工具保留 `[vite] (client) Re-optimizing dependencies because vite config has changed`；這是開發工具的依賴快取重建，不是新增依賴或修改設定。
2. 已先告知在 Screen 面板的 Browser 分頁操作；內建 `agent_browser_open({url:'http://127.0.0.1:5199/login'})` 實際導航失敗：`Navigation failed: net::ERR_SOCKS_CONNECTION_FAILED`，並回報 `blocked: OpenMausBot's own service`。工具沒有提供數字結束碼，記為失敗狀態，**不得捏造 exit 0／HTTP 回應碼**。
3. `select_computer({})` 嘗試檢視可用環境，回覆 `Computer selection belongs to a direct bot conversation.`；本房間無法透過該呼叫選擇環境。沒有切換到其他瀏覽器、主機桌面、VM 或以代理／新 hostname 繞過限制。
4. 同一頁的 `agent_browser_snapshot({interactive:false,depth:3})` 成功取得錯誤頁：標題 `This site can’t be reached`、`ERR_SOCKS_CONNECTION_FAILED`，仍回報相同阻擋。快照成功不代表 Foodwho 頁面載入；沒有可操作的產品表單或明細。
5. 15:23:37 的主機端 Python `urllib.request.urlopen('http://127.0.0.1:5199/login')` 唯讀探針：`HOST_GET /login HTTP=200 HTML=True`，探針 exit 0。`lsof` 顯示 PID 60487 只監聽 `127.0.0.1:5199`。**這不是內建 Browser 的請求，也不是正式健康或 UI 通過證據**；僅證明該次主機端本地 HTML 可讀，瀏覽器失敗原因不擴張推論。
6. 檢查 PID 命令確為本輪自有 `createServer` 後送出 SIGTERM，停止探針 exit 0；背景伺服器結束碼 **143**（本輪主動終止），不是產品 gate 失敗。停止後另核對 5199 無監聽。

背景命令原始日誌由工具保存於：
`/Users/bs10081/.local/share/opencode/shell/d23ca1b17789682907db600a9b0f47b8c93e5d2f/sh_1771760a6001iVBOvmQmVGXog3.out`。
瀏覽器原始錯誤與快照在本輪對話工具回覆；未另外建立日誌檔，以遵守唯一可寫報告的範圍。

**實際請求序列只有 Browser 導航 `/login` → 網路層失敗，以及其後獨立主機 GET `/login` → 200。** 未觀察到產品 API 請求；不能把預定替身回應或來源碼推演寫成實測序列。

### 16.2 各項狀態（全部未執行，不填入虛構操作結果）

| 項目 | 實際產品操作／API 序列 | 可觀察結果與結束碼 | 判定 |
| --- | --- | --- | --- |
| B1 未認領：姓名與認領操作 | 未執行，無明細 GET／claim POST | 未載入產品；數字結束碼不適用 | BLOCKED |
| B1 已認領：姓名及守門 | 未執行，無明細 GET | 同上 | BLOCKED |
| B1 已過截止：不可認領 | 未執行，無明細 GET／claim POST | 同上 | BLOCKED |
| B1 409：重載、可見錯誤及狀態 | 未執行，無 claim 409／重載序列 | 同上 | BLOCKED |
| B1 網路失敗：可見錯誤與重試 | 未執行，未注入 claim 斷線 | 導航失敗不能代替產品 API 斷線案例 | BLOCKED |
| B1 英文姓名／狀態／錯誤 | 未執行，未切換產品語系 | 未觀察英文產品畫面 | BLOCKED |
| P2 登入 503 | 未執行，無 magic-link POST | 未觀察 SMTP 未設定提示；未寄信 | BLOCKED |
| P2 一般錯誤 | 未執行，無 magic-link POST | 未觀察產品錯誤提示 | BLOCKED |
| P2 斷線重試 | 未執行，無失敗後重送序列 | 導航失敗不是登入提交斷線／重試結果 | BLOCKED |
| P2 200 受理文案不誤稱寄出／送達 | 未執行，無 magic-link POST 200 | 未觀察成功文案 | BLOCKED |
| L3 subtotal=null 與 partial 畫面 | 未執行，無 order-sheet GET | 未觀察未知小計隱藏、已知行與部分總額提示 | BLOCKED |

來源定位僅供後續續驗，**不是瀏覽器通過證據**：`src/components/PostCard.tsx:104–157` 的明細／claim／重查、`:175–180` 的狀態守門、`:359–410` 的錯誤與姓名、`:429–453` 的 subtotal／partial；`src/pages/Login.tsx:15–33` 的提交分支、`:64–88` 的結果提示。未重做其他產品段落或修改功能。

### 16.3 歷史保留、整體 gate 與尚未驗證項

- 追加前報告長度 **77385 bytes**、SHA-256 `5fd31223853ecf0ad82e83ba6c5a371011a95d9991bcb2860bd4bf6df4c80ca5`。追加後依此長度重算前綴，確認歷史內容不變；`git diff --check` 另跑並記錄實際結束碼。
- 追加前已追蹤工作樹差異 SHA-256 `267c1d0c254d45ab6b28d8f8a09beab665a2b750d53d9c4be9d07b17fe348aa0`，index 差異 SHA-256 `30400651165fb6328291e36325ba283c5a9959ac034cd5dcf960939e6039da8c`；結束後再比對。既有使用者／隊友修改均保留；不宣稱這兩個指紋覆蓋所有未追蹤或忽略快取。
- Q1-A／S1 已完成的命令與安全證據沿用歷史章節，不冒稱本輪重跑；先前遠端 AI 提示、Network connection lost、Vite 關閉逾時、build import 提示與舊紅日誌 DNS／schema 未判因記錄全部保留。
- **仍未執行**：上表全部 Q1-B 產品互動、正式 Worker／D1／健康、真正登入與 SMTP 收信、正式 D1 race、DO alarm、正式 Queue 失敗復原。B4 沿用先前已確認 `0003_order_sheet.sql` schema 的前置條件，不查正式 D1、不盲目 apply。
- 未修改 Worker、前端、測試、依賴、migration、設定、secret／ADMIN_EMAILS 或 Ada 日誌；未提交、部署、建立 public hostname、改基礎設施或寄真實信。唯一人工編輯為本報告末尾。
- **交 Ada：需要可由房間內建 Browser 存取的隔離前端／API 替身環境，才可續驗；本輪不簽 Q1-B 通過或整體可部署。**

15:24:45 最後核對實際輸出：`HISTORY_PREFIX_SHA256=5fd31223853ecf0ad82e83ba6c5a371011a95d9991bcb2860bd4bf6df4c80ca5`、`TRACKED_WORKTREE_UNCHANGED=True`、`INDEX_UNCHANGED=True`、`PORT_5199_LSOF_EXIT=1 LISTENERS=0`（無監聽）、`DIFF_CHECK_EXIT=0`、`REPORT_SECTION_LINE=763`、`HEAD=7b3b437`；整支 Python 核對命令 exit 0。報告起始為本檔第 763 行；這些是實際核對結果，不是產品 UI gate 通過。

## 17. Q1-B 續驗 P2：本回合缺少 Local 掛載工具（Rigel，2026-10-26）

- 執行時間：16:24–16:26，Asia/Taipei；HEAD `7b3b437`。已讀本報告第 763–819 行；未重跑 Q1-A／S1。
- **判定：P2 四情境皆 BLOCKED／未執行；Q1-B 未驗收，整體可部署結論保留。** Ada 提供的 Safari 入口證據只列為隊友報告，未冒稱本人的畫面驗證。使用者已完成設定不等於本回合實際掛載成功。

### 17.1 實際工具檢查與限制

1. 從本回合 Code Mode 目錄探索 Local 工具：`search({namespace:'computer',limit:50})` 回 `items:[]`、`remaining:0`。
2. 完整工具目錄 `search({limit:1000})` 回 392 項、`remaining:0`；核對路徑及說明，沒有 `get_window_state`、`get_browser_state`、`list_windows` 或 Local 背景輸入工具。目錄有內建 `agent_browser_*`、Aside、REA、VM 工具，但不是本次要求的 Local Safari 背景操作介面，未以它們代替。
3. 獨立呼叫 `tools.agents.select_computer({})`，工具實際失敗回覆：`Computer selection belongs to a direct bot conversation.`。工具未提供數字結束碼，不編造 exit code。沒有請求新電腦或成功切換位置。
4. 未做頁面導航、AX 讀取、點擊、輸入、提交或截圖；沒有背景操作遭拒後轉前景，沒有重試舊 SOCKS 路線，也未用 shell／AppleScript／Aside／另開自動化瀏覽器繞路。

### 17.2 P2 四情境逐項結果

| 情境 | 實際操作與隔離 API 序列 | 畫面／診斷 | 判定 |
| --- | --- | --- | --- |
| `EMAIL_NOT_CONFIGURED` 503 | 未點擊、未提交；未建立替身，無本輪 auth POST 紀錄 | 缺少獲准的 Local 背景操作及讀回工具，未觀察 SMTP 未設定提示 | BLOCKED／未執行 |
| 一般錯誤 | 未點擊、未提交；無本輪 auth POST／錯誤回應紀錄 | 同上，未觀察一般錯誤提示 | BLOCKED／未執行 |
| 持續斷線、明確復原與重試 | 未注入斷線、未重試；無失敗→復原→重新提交序列 | 同上，未觀察重試能力；工具缺失不能當作產品斷線案例 | BLOCKED／未執行 |
| 200 僅受理文案 | 未點擊、未提交；無本輪 auth POST 200 紀錄 | 同上，未觀察成功文案，不能判定有無誤稱已寄出／送達 | BLOCKED／未執行 |

本輪沒有測試 email 輸入、token 診斷或 API 請求；沒有替換真實 `authClient`，也沒有建立 runner。未把來源碼、主機 HTTP 探針或隊友結果當成 UI／Queue／收信證據。

### 17.3 歷史保留、程序與 gate

- 16:25:06 追加前唯讀核對（Python 命令 exit 0）：報告 **84689 bytes**、SHA-256 `621a49cf9c6fdc74dc95e8297d0f81cd856c654b512da401e1a5285d1928c107`；末尾追加，歷史前綴須以該長度再次核對。
- 排除指定報告後的已追蹤工作樹差異 SHA-256 `267c1d0c254d45ab6b28d8f8a09beab665a2b750d53d9c4be9d07b17fe348aa0`；index 差異 SHA-256 `30400651165fb6328291e36325ba283c5a9959ac034cd5dcf960939e6039da8c`。指紋不宣稱涵蓋忽略快取或全部未追蹤檔案。
- `lsof -nP -iTCP:5199 -sTCP:LISTEN` 實際 exit 0，顯示 `node PID 23724` 監聽 `127.0.0.1:5199`。這是既有程序，未終止；本輪未啟動任何伺服器或瀏覽器程序，故自有程序清理不適用，不能要求 5199 歸零。未發送 HTTP 探針。
- 唯一人工修改為本報告末尾；未改產品、測試、依賴、migration、設定、secret／ADMIN_EMAILS 或 Ada 日誌；未提交、部署、新增 Worker／public hostname、連正式服務或寄信。
- 所有歷史工具警告保留，包括遠端 AI 提示、Network connection lost、Vite 關閉逾時、build import 提示、DNS／schema 未判因紀錄；本輪另保留上述工具選擇失敗，不推論產品根因。
- **尚未驗證：**P2 四案、B1／L3 瀏覽器段、正式 Worker／D1／健康、真實登入／SMTP 收信、正式 D1 race、DO alarm、正式 Queue 復原。本輪不簽整體可部署。
- 交 Ada 複核：續驗需讓 Rigel 的執行回合實際取得 Local Safari 背景讀取與操作工具；不要求關閉防護或重試已阻擋路線。

16:25:57 實際追加後核對（Python 命令 exit 0）：`HISTORY_PREFIX_UNCHANGED=True`、`TRACKED_EXCEPT_REPORT_UNCHANGED=True`、`INDEX_UNCHANGED=True`、`DIFF_CHECK_EXIT=0`、`REPORT_SECTION_LINE=821`；`PORT_5199_LSOF_EXIT=0`，仍為既有 `node PID 23724` 監聽，未停止。這些是報告完整性與唯讀程序核對，不是 P2 通過證據。

## 18. Ada 複核與 Local 實際續驗：背景輸入造成焦點異動，停止操作（2026-10-26）

- 執行時間：16:26–16:34，Asia/Taipei；Repo `/Volumes/eSSD/workspace/foodwho`，HEAD `7b3b437`。
- **判定：Local 的隔離登入頁可以載入；P2 四情境仍為 BLOCKED／未執行，Q1-B 與整體可部署結論保留。** 本輪取得入口及輸入證據，但因工具回報非預期焦點異動，沒有提交登入表單，不以工作回合結束或工具成功回覆當成 QA 通過。

### 18.1 Rigel 報告複核

- 已讀第 821–854 行；Rigel 的結果沒有產品點擊、登入提交或 API 序列，不補寫不存在的四情境結果。
- Ada 獨立重算第 17 節追加前的 84689 bytes 歷史前綴 SHA-256，與 `621a49cf9c6fdc74dc95e8297d0f81cd856c654b512da401e1a5285d1928c107` 相同；實際輸出 `HISTORY_PREFIX_UNCHANGED=True`。
- 重新核對已追蹤工作樹及 index 差異指紋，輸出 `TRACKED_EXCEPT_REPORT_UNCHANGED=True`、`INDEX_UNCHANGED=True`、`DIFF_CHECK_EXIT=0`。
- Rigel 沒有掛載 Local 工具的情況屬於該回合，不能推論 Ada 也沒有工具；同樣不能將 Ada 的可用工具當成 Rigel 已可操作。不再向相同、未確認工具掛載的房間回合重派。

### 18.2 Ada 的隔離入口及實際操作

1. 先告知在 Mac mini 的 Safari 工作。主機查到 Safari PID 26027；掛載 `list_windows` 找到標題 Foodwho、window_id 35152。`get_window_state` 及畫面確認既有 `127.0.0.1:5199/login` 登入標題、Email 欄與提交鈕；5199 仍是既有 PID 23724，未終止。
2. 掛載 `get_browser_state` 實際回 `browser_route_unavailable`：Safari 普通設定檔沒有可附加的 CDP endpoint，需要 WebKit 原生路線。未執行瀏覽器設定、另開自動化瀏覽器、重試 SOCKS 或解除防護；只使用現有掛載原生背景工具。
3. 先確認 5209 空閒，再建立自有隔離 runner：`/Users/bs10081/.hermes/cache/scratch/ada-q1b-p2-local-20261026/server.mjs`。`node --check` exit 0；背景工作 `proc_57f0ee1ddb42`、PID 73239，只監聽 `127.0.0.1:5209`。
4. Runner 用 repo 已有 Vite／React／Tailwind 套件、`configFile:false`，直接服務目前來源；不載入 Cloudflare plugin、不啟動 Worker、不新增依賴。保留實際 `authClient`，HTTP API 全由本機替身處理，未知 API 回 404，沒有正式 API 或 SMTP 代理。替身支援案例只是準備，不列為案例實測。
5. 背景 `set_value` 將原生網址欄讀回為 5209；其後 `AXConfirm` 回 `AXUIElementPerformAction(AXConfirm) returned -25204`。第一次背景 Return 後仍讀到 5199、頁面暫時空白，沒有誤判新入口已載入。
6. 以同一掛載工具背景 Command-L、原生網址欄 `type_text`、背景 Return 正常編輯網址。Command-L 曾回報新增 Safari 視窗；讀回可見網址建議面板與暫時的 `same_pid_keyboard_ambiguity`。僅在重新讀回路線可用後繼續，沒有前景或 shell 瀏覽器操作。
7. 最終 `get_window_state`、畫面與 HTTP 替身日誌確認 `127.0.0.1:5209/login` 已載入 Foodwho。實際 `authClient` 對本機 `/api/auth/get-session` 共發出 3 次 GET，均由替身回 200／null；這不是正式健康、登入成功或寄信證據。
8. 對 Email 欄呼叫一次背景 `type_text`，只輸入測試 email `unconf@p2.invalid`。工具回 `effect:unverifiable`、`route:synthetic_events`，並明確警告：`Action caused a different app to become frontmost.`。Ada 隨即告知焦點異動並停止這條輸入路線；未改用前景、像素重試、其他自動化或繼續按提交。
9. 停止後僅唯讀確認：AX 及畫面均可見測試 email，沒有成功／錯誤提示；不能靠 AXValue 斷言 React 已處理輸入。替身統計 `AUTH_DOUBLE_REQUESTS=0`，沒有 magic-link POST。無法取得頁面 console 的限制亦保留，不宣稱 console 無錯誤。

### 18.3 P2 狀態與證據

| 情境 | 本輪實際操作／請求 | 判定 |
| --- | --- | --- |
| `EMAIL_NOT_CONFIGURED` 503 | 已輸入測試 email，但因焦點異動停止，未提交，無 auth POST／503 | BLOCKED／未執行 |
| 一般錯誤 | 未提交，無 JSON 或純文字錯誤回應序列 | BLOCKED／未執行 |
| 持續斷線後明確復原及重試 | 未提交、未注入斷線、未復原或重試 | BLOCKED／未執行 |
| 200 僅受理文案 | 未提交，無 auth POST 200 或成功提示 | BLOCKED／未執行 |

- 畫面：`/Users/bs10081/.hermes/cache/scratch/ada-q1b-p2-local-20261026/input-stopped.png`，可見 5209 本機網址、登入表單及測試 email，沒有案例結果提示。
- 自有原始請求日誌：同資料夾的 `requests.jsonl`；快照與清理摘要：`pre-cleanup.json`、`cleanup.json`。掛載工具錯誤及焦點異動原文留在本輪工具回覆。
- 歷史工具警告保留；本輪新增 shell 的 `can't change option: monitor`／`gitstatus failed to initialize`、Vite 的 `envFile` 已棄用提示及依賴快取重建提示。未以這些警告猜測產品或焦點異動原因。

### 18.4 清理、範圍與續驗條件

- 經 `ps` 確認 PID 73239 的命令正是自有 runner，才用 `process_manage` 停止；工具狀態為 `killed`，沒有提供數字結束碼，不捏造 exit 0。
- 16:33:54 實際 `lsof`：5209 exit 1、無監聽；5199 exit 0，既有 PID 23724 保留。沒有終止 Safari 或既有前端程序，也沒有以新的輸入動作還原頁面，以避免再次改變焦點。
- 續驗前建立 98 個非憑證檔案的 SHA-256 快照；停止操作後比對 `REVIEWED_FILES_CHANGED=[]`。憑證檔及忽略快取不在這個證明範圍；本輪沒有讀取憑證。Repo 的人工編輯僅追加本節，歷史前綴以追加前 89180 bytes 再核對。
- 未重跑 Q1-A／S1；未改產品、測試、依賴、migration、設定、secret／ADMIN_EMAILS；未提交、部署、新增 Worker／public hostname、關閉防護、連正式服務或寄信。
- B1／L3、P2 四案、正式 Worker／D1／健康、真實登入／SMTP 收信、正式 D1 race、DO alarm、正式 Queue 復原仍未驗證。
- **續驗需要明確允許短暫前景操作 Safari，或先取得經驗證不會改變焦點的背景輸入能力。** 目前不擅自切換前景，也不要求再次操作已完成的 Local 設定；待使用者確認這個焦點影響範圍。

## 19. Ada 重開機後環境確認與 P2 前景實測（2026-10-26）

- 執行時間：18:09–18:20，Asia/Taipei。使用者已明確允許短暫前景操作 Safari，並告知 Mac mini 剛重開機。本節只續驗 P2，不重跑 Q1-A／S1，也不代替 Rigel 的獨立操作。
- **判定：P2 四情境在 Local Safari 與隔離 HTTP API 替身下通過；B1／L3 尚未驗收，Q1-B 與整體可部署結論仍保留。** 這是實際前端與 `authClient` 的本機整合證據，不是正式 Worker、Queue 入隊或收信證據。

### 19.1 重開機後的環境與操作路線

1. `date` 回 2026-10-26 18:09:16 CST；`uptime` 顯示開機 19 分鐘；`sw_vers` 回 macOS 27.0.1。Repo 存在，分支 `master`、HEAD `7b3b437`，既有 staged／modified／untracked 工作保留；Node v26.7.0、npm 11.19.0 可執行。
2. 5199 與本輪選用的 5219 起初皆無監聽（各 `lsof` exit 1、輸出空白）。沒有沿用或終止重開機前的 PID 23724，也沒有重啟既有 Worker。
3. `select_computer({})` 仍回 `Computer selection belongs to a direct bot conversation.`；`get_session` 回 `session is not visible to this transport`。但本輪掛載的 `list_windows`／`get_window_state`／前景輸入工具實際可用，沒有把這兩個錯誤推論成所有 Local 工具均不可用，沒有宣稱切換位置成功。
4. 初查沒有 Safari 視窗。透過掛載 `launch_app` 啟動 Safari，實際 PID 93862、Foodwho 視窗 415。`get_browser_state` 仍回 `browser_route_unavailable`，普通 Safari 設定檔無 CDP endpoint；未改瀏覽器設定、另開自動化瀏覽器、使用 shell／AppleScript／Aside 瀏覽器路線或重試 SOCKS。
5. 在空閒 5219 啟動自有純前端 runner：`/Users/bs10081/.hermes/cache/scratch/ada-q1b-p2-reboot-20261026/server.mjs`，PID 98345、背景工作 `proc_162352251a00`，只監聽 `127.0.0.1:5219`。使用 repo 現有 Vite／React／Tailwind 套件，`configFile:false`、`envFile:false`，快取放同一證據資料夾；直接服務目前來源，未載入 Cloudflare plugin，未啟動 Worker、D1 或 SMTP，未知 `/api/*` 一律回本機 404，不代理正式服務。
6. 主機 `/login` HTTP 200 只當就緒探針；其後掛載 AX、原生畫面及實際 `/api/auth/get-session` 替身請求共同確認 Foodwho 登入頁載入。沒有用主機 HTTP 200 代替 UI 證據。
7. 依獲准範圍使用 `delivery_mode:foreground`，並以 `bring_to_front` 取得 exact-window verified 後操作。輸入只使用 `@p2.invalid` 測試 email；`authClient` 未覆寫，錯誤解析走真實 HTTP 回應。

### 19.2 實際操作、請求序列與畫面

所有 auth 請求皆為本機 `POST /api/auth/sign-in/magic-link`；實際 payload 的 callback 欄位為 `callbackURL:"/"`、`newUserCallbackURL:"/welcome"`、`errorCallbackURL:"/login?error=1"`。診斷與日誌沒有 token 原值。

| P2 情境／補強案例 | 實際操作與替身序列 | 實際可見結果 | 判定 |
| --- | --- | --- | --- |
| SMTP 未設定 503 | 輸入 `unconf@p2.invalid`，前景按提交；序列 5，18:12:09，HTTP 503／`EMAIL_NOT_CONFIGURED` | 琥珀色提示「登入信功能尚未啟用，請聯絡管理員開啟後再試。」；未出現受理成功或 bootstrap 指引；提交鈕可再次使用 | 通過 |
| 一般錯誤：JSON 400 | 以掛載 `hotkey(["cmd","a"])` 全選欄位，輸入 `bad400@p2.invalid`，前景按提交；序列 8，18:14:52，HTTP 400／`INVALID_EMAIL` | 紅色提示「登入連結要求失敗，請確認 email 或稍後再試。」；沒有誤顯示 SMTP 未設定或成功 | 通過 |
| 一般錯誤：純文字 500 | 同樣替換為 `bad500@p2.invalid` 並前景按提交；序列 9，18:15:30，HTTP 500／`text/plain` | 同一一般錯誤提示；沒有將解析失敗誤報受理成功 | 通過 |
| 一般錯誤：同為 503、不同 code | 替換為 `other503@p2.invalid` 並前景按提交；序列 10，18:16:02，HTTP 503／`OTHER_UNAVAILABLE` | 一般錯誤提示，不是 SMTP 未設定提示 | 通過 |
| 持續斷線→明確復原→使用者重試 | 輸入 `network@p2.invalid` 並前景按一次提交；序列 11，18:16:42，`connection_reset`。替身持續保持 `healed:false`，另等 3 秒讀回確認沒有成功回應。18:17:04 對本機 `/__heal` 送控制 POST（序列 12），再以 GET `/__state` 讀回 `healed:true`；畫面仍停在斷線提示。18:17:18 再前景按提交，序列 13，HTTP 200 | 復原前顯示「無法連線，請檢查網路後再試一次。」；復原本身不自動變成功。明確重試後才顯示受理提示；本輪日誌只有一筆斷線請求與一筆重試成功，不將瀏覽器自動重送冒稱 UI 點擊 | 通過 |
| 200 正常控制組與受理文案 | 掛載 `hotkey(["cmd","r"])` 重新載入，讀回空白欄位後輸入 `ok@p2.invalid`，前景按提交；序列 16，18:18:33，HTTP 200／`{status:true}`。18:19 再按已停用的提交位置，GET `/__state` 確認 auth POST 數仍為 7 | 綠色提示「已受理寄送要求。若該 email 已註冊，請到信箱查看登入連結；信件可能需要一點時間。」；不誤稱已寄出或已送達，按鈕呈停用狀態且沒有新增請求 | 通過 |

- 以 Python 從本輪日誌彙整：auth POST 共 **7 次**；`unconf:1`、`bad400:1`、`bad500:1`、`other503:1`、`network:2`、`ok:1`。4 個 P2 主情境皆有實際操作；一般錯誤另外覆蓋三種格式／狀態契約。序列間的空號是 page／session／控制紀錄，不是缺漏的 auth 案例。
- 主要來源對照：`src/pages/Login.tsx:15–33`、`:52–55`、`:64–88`；`src/lib/auth-client.ts:4–18`；`src/i18n/locales/zh-TW/auth.ts:6–9`。讀檔只作來源定位，通過判定以本輪畫面與請求為準。
- 畫面與請求證據資料夾：`/Users/bs10081/.hermes/cache/scratch/ada-q1b-p2-reboot-20261026/`。保留 `01-entry.png`、`02-unconf.png`、`03-bad400.png`、`04-bad500.png`、`05-other503.png`、`06-network-outage.png`、`06b-healed-before-retry.png`、`07-network-retry-200.png`、`08-ok-200.png`、`09-disabled-no-extra-post.png`；原始日誌 `requests.jsonl`；狀態 `outage-state.json`、`healed-before-retry.json`、`final-state.json`；彙整 `requests-summary.json`。

### 19.3 工具警告與未驗證邊界

- 保留 `get_session`／`select_computer`／Safari CDP 拒絕與前景工具的 `effect:unverifiable`。沒有把工具「已傳送輸入」當 React 已收到；案例均讀回畫面並核對 auth 請求。
- 兩次 `press_key` 附 `modifiers:["cmd"]` 的全選嘗試未達預期，形成合併後的無效 email，畫面仍是原提示，且沒有新增 auth POST；這不是 400 API 案例。改用工具明確提供的 `hotkey` 組合鍵後，先確認完整 email，再取得真正 400 請求。保留新視窗與焦點異動工具提示，不推測根因。
- 首次自動產生 runner 的 Python 工具讀檔回覆沒有 `content` 欄位，回 `KeyError:'content'`，未生成檔案；改用 `write_file` 建立完整 runner，沒有修改舊證據。Vite 日誌保留 `envFile` 已棄用、建議 `envDir:false` 的警告，本輪已測 runner 不為消除警告而事後改寫。
- Safari 此路線沒有取得頁面 console，**console 未驗證**；沒有宣稱零 JavaScript 錯誤。P2 英文畫面、請求等待中的雙擊／連按亦未另測。
- 附件工具拒絕證據資料夾的隱藏路徑，回 `files in hidden folders or in the app's own data can't be attached`，後續呼叫受到暫停限制；本輪未成功附上截圖或請求 JSON，不宣稱附件已送達。原始證據仍保留上述本機資料夾，不為附件新增 Repo 檔案。
- 所有既有網路／Vite 關閉／遠端 AI 警告與歷史報告保留。B1／L3、正式 Worker／D1／健康、真實登入／SMTP 收信、正式 D1 race、DO alarm、正式 Queue 復原仍未驗證；不簽整體可部署。

### 19.4 清理、完整性與本輪 gate

- `node --check /Users/bs10081/.hermes/cache/scratch/ada-q1b-p2-reboot-20261026/server.mjs` 實際 exit 0；請求彙整與持續斷線／復原斷言 Python 命令皆 exit 0。沒有重跑或冒稱本輪跑過 S1、全套 test、lint、build 或測試 TypeScript。
- 18:19:34 追加前重算 98 個非憑證檔案的 SHA-256，實際 `REVIEWED_FILES_CHANGED=[]`、`INDEX_UNCHANGED=True`。基線 `baseline.json` 記錄報告 95547 bytes、SHA-256 `12cdb08c67cbe8a309515757fd0905276e5aca627b05fa4c94d604f335218f54`；追加後再核對這個歷史前綴與全部非報告檔案。
- 經 `ps` 精確確認 PID 98345 命令等於自有 runner 後才送 SIGTERM；18:20:06，5199 與 5219 各 `lsof` exit 1、監聽數 **0**，清理 Python 命令 exit 0。背景工作的 `process_manage poll` 實際回 `status:exited`、**exit 143**，不改寫為伺服器 exit 0；同時保留 shell 的 `can't change option: monitor`／`gitstatus failed to initialize` 警告。只停止自有伺服器，未終止 Safari 或其他程序。清理紀錄為 `cleanup.json`。
- 已以掛載工具將焦點交還原先的 Aside 應用程式；即時視窗 428 的 `exact_window_effect.verified:true`。沒有操作其網頁內容。
- Repo 唯一人工編輯為本報告末尾；未改產品、測試、依賴、migration、設定、secret／ADMIN_EMAILS，未提交、部署、新建 Worker／public hostname、關閉防護、連正式服務或寄信。
- 18:22:56 追加後實際複核（Python exit 0）：`HISTORY_PREFIX_UNCHANGED=true`、`NON_REPORT_CHANGED=[]`、`REVIEWED_PATH_SET_UNCHANGED=true`、`INDEX_UNCHANGED=true`、`HEAD_UNCHANGED=true`、`DIFF_CHECK_EXIT=0`；本節起於第 902 行。新增節的 Big5 探測、字元掃描及行尾空白檢查皆無待修項目；這是本節文字與範圍檢查，不宣稱整份歷史文案均合規。

## 20. Ada 接續 B1／L3 本機互動驗證（2026-10-26）

- 執行時間：19:12–19:29，Asia/Taipei。君要求 Continue；沿用已核准的 Local Safari 短暫前景操作，不重跑 Q1-A／S1，不連正式服務。
- **判定：B1 六個核心情境與兩條明細重新載入失敗路徑、L3 四種顯示情境均取得通過證據；另發現語系按鈕即時切換異常，列為待獨立複核。Q1-B 最終簽核與整體可部署結論仍保留。** 英文認領介面是在重新載入、取回英文 session 後驗證，不把語系按鈕本身列為通過。

### 20.1 環境與隔離範圍

1. 19:12 `date`、`git status --short`、`git branch --show-current` 確認 repo 與既有變更；分支為 `master`，HEAD 為 `7b3b4371c985c0b54c07c3ae3914aca024299900`。Node `v26.7.0`、npm `11.19.0`，主機已開機約 1 小時 23 分鐘。5199／5219 起初無監聽，未沿用舊 PID。
2. 掛載工具重新辨識 Safari PID 93862、Foodwho 視窗 415。`get_browser_state` 實際仍拒絕普通 Safari 的 CDP 附加，回 `browser_route_unavailable`；改用同一掛載介面的 AX 與已核准前景操作，沒有另開自動化瀏覽器、改 Safari 設定、使用 shell／AppleScript／Aside 操作頁面或繞過防護。
3. 自有 runner：`/Users/bs10081/.hermes/cache/scratch/ada-q1b-b1-l3-20261026/server.mjs`，PID 28771，背景工作 `proc_816c3cde23f2`。`node --check` exit 0；實際連接埠空閒檢查通過，僅監聽 `127.0.0.1:5220`。
4. 使用 repo 現有 Vite／React／Tailwind 套件、`configFile:false`、`envDir:false` 與隔離快取，直接服務目前 `src/`。HTTP 替身只提供測試 session、labs、notifications、feed、明細、認領與清單；未知 `/api/*` 一律本機 404，沒有代理。未啟動 Cloudflare plugin、Worker、D1、Queue 或 SMTP。
5. 測試 session 與資料皆為自有 fixture，使用 `author@q1b.invalid`，沒有登入 token／正式 Cookie。`authClient`、`api()`、`PostCard` 與 i18n 皆為原來源，未覆寫前端函式回傳值。替身的明細／認領與清單值不是正式後端證據；L3 後端彙總仍以既有 Q1-A 測試為準。
6. 以掛載工具導航至本機首頁，實際 AX、截圖與 `/api/auth/get-session`／feed 請求確認頁面。`bring_to_front` 回 exact-window verified；每次操作後重新取得快照，不將 `effect:unverifiable` 當作產品通過。

### 20.2 B1 實際操作與結果

下列 API 均為本機替身；明細路徑為 `GET /api/posts/isolated-post`，認領路徑為 `POST /api/posts/isolated-post/claim`。feed 故意保持 `open`，用以確認最新明細可以阻止過時 feed 的認領操作。

| 情境 | 實際操作／請求序列 | 可見結果與判定 |
| --- | --- | --- |
| 未認領可操作及成功後更新 | 按卡片「選定幫忙的人」，明細 GET 序列 11 回 200／claim null；按甲的列按鈕，認領 12 回 200；feed 13／明細 14 重新載入 | 顯示「已選定代買人：測試代買人甲」，認領按鈕消失；`01`–`03` 截圖，通過 |
| 已認領不能改選 | 切換 `claimed` fixture、重新載入，再按「2 人可以幫忙」展開明細 | 顯示甲姓名，沒有卡片或明細列認領按鈕；該情境認領 POST 為 0；`04-already-claimed.png`，通過 |
| 已過截止不可認領 | 切換 `expired` fixture、重新載入並展開明細 | 明細姓名仍可讀，但沒有認領按鈕；認領 POST 為 0；`05-expired-detail.png`，通過 |
| 409 可見提示與更新最新姓名 | 展開明細 46 回 200，按甲，認領 47 回 409；feed 48／明細 49 回 200，最新 claim 為乙 | 顯示認領衝突提示及乙姓名，認領按鈕消失；`06-conflict.png`，通過 |
| 持續斷線與使用者重試 | 按甲一次，認領 60 持續 `connection_reset`；保持 `healed:false`，額外等 3 秒核對；本機控制 API 明確復原，讀回 `healed:true`、未認領，再按甲，認領 64 回 200 | 斷線時有網路錯誤且按鈕可重試；單純復原不會清除錯誤或宣告成功，重試後才顯示甲姓名。實際只有 1 次斷線與 1 次重試；`07`–`09` 截圖，通過 |
| 英文認領介面 | 語系切換異常另列下節；重新載入取回 `lang:en` 後，實際按英文認領入口與甲列按鈕，409／明細失敗後再按英文重新確認 | 英文入口、未確認錯誤與重新確認按鈕可見；復原後顯示英文代買人提示及乙姓名，無認領按鈕。`14`–`16` 截圖，英文認領呈現通過，但即時語系切換未通過 |

補強路徑：

- **寫入成功＋重新載入失敗：**明細 76 回 200，認領 77 回 200，重新載入明細 79 回 500。畫面顯示結果尚未確認、提供重新確認，舊明細兩列皆不能認領。未復原時按重新確認，82 仍回 500，錯誤與守門維持；明確復原後再按，86 回 200，顯示甲姓名並清除錯誤。`10-success-reload-fail.png`、`11-recheck-still-fail.png`、`12-recheck-healed.png`，通過。
- **409＋重新載入失敗：**英文明細 102 回 200，認領 105 回 409，明細 107 回 500。畫面不謊稱已重新載入成功，顯示英文未確認提示並阻止再次認領；明確復原後按重新確認，109 回 200，顯示乙姓名。`15`／`16` 截圖，通過。
- **展開後實際跨截止：**本機 cutoff 設為 19:26:35.547，19:26:26 明細 169 回 200；`22-deadline-before.png` 檔案時間 19:26:35.235，當時列按鈕仍可見。沒有修改瀏覽器時鐘；`23-deadline-after.png` 於 19:27:03 顯示同一展開明細已無認領按鈕，認領 POST 為 0。**截止後 19:26:54 曾發生正常 feed 輪詢，因此這段只能證明實際跨截止後的守門畫面，不獨立證明 timer 是唯一原因。** 尚未做覆寫時鐘的即時 click 守門或 timer 卸載清理驗證。

### 20.3 L3 畫面呈現

每案以控制 API 設定 fixture、讀回、Safari 重新載入，再實際按「採購清單」。沒有直接對清單 endpoint 送主機請求代替點擊。

| fixture | 清單 GET 序列 | 替身契約與可見結果 | 判定 |
| --- | --- | --- | --- |
| `sheet-null-first` | 125／200 | 混合行先未知後已知，subtotal null；已知另一行小計 120。混合行無小計，合計顯示 120 與部分未估價提示 | 通過，`18-sheet-null-first.png` |
| `sheet-null-last` | 137／200 | 同一混合行改為先已知後未知，仍 subtotal null；畫面同樣不顯示混合行小計，合計 120 與部分未估價提示 | 通過，`19-sheet-null-last.png` |
| `sheet-all-null` | 147／200 | 全部未知、subtotal／total null、partial true；畫面沒有小計或合計 0 | 通過，`20-sheet-all-null.png` |
| `sheet-all-known` | 157／200 | 全部已知、小計／total 120、partial false；正常顯示 120 小計與合計，沒有部分未估價提示 | 通過，`21-sheet-all-known.png` |

此段是清單契約的實際 UI 呈現驗證，不重跑或冒稱本輪測了後端加入順序的 D1 彙總，也未測剪貼簿複製、清單 endpoint 斷線或英文清單。

### 20.4 新發現：語系按鈕未即時切換

- **實際可重現觀察，不先判根因：**19:20:35 按 `English`，序列 90 的本機 `PATCH /api/me` 回 200／`lang:en`，控制狀態讀回為 en。但 19:20:47 的 `13-english-selected.png` 與 AX 仍是中文，沒有英文代買人提示；重新載入並取得英文 session 後才顯示英文。
- 反向同樣發生：19:22:35 按「中文」，序列 113 回 200／`lang:zh-TW`；19:22:47 的 `17-language-toggle-back.png` 仍是英文。重新載入取回繁體中文 session 後才恢復中文。
- 初步來源定位為 `src/components/Shell.tsx:14–32` 與 `src/i18n/index.ts:20–41`，**讀檔不是根因證明**。須另核對真實 `/api/me` 回應與 session／react-i18next 行為，排除 HTTP 替身契約差異後才決定修復範圍；本輪未改產品檔案、未把此觀察描述為正式站故障。
- 這個異常不抹除已取得的英文認領呈現證據，也不以重新載入控制組掩蓋切換失敗。交前端獨立複核前，整體 gate 保留。

### 20.5 證據、警告、清理與完整性

- 證據根目錄：`/Users/bs10081/.hermes/cache/scratch/ada-q1b-b1-l3-20261026/`；原始 `requests.jsonl`、`final-state.json`、`network-outage-state.json`、`deadline-before-state.json`／`deadline-after-state.json`、`requests-summary.json`、runner、`server.log` 與 23 張截圖均保留。deadline 的兩個 state 檔實際都是截止後保存，不以檔名冒稱取得了截止前狀態。
- Python 從實際日誌彙整並斷言：認領 POST 共 **6 次**，序列為 12、47、60、64、77、105；依序狀態為 200、409、持續斷線、200、200、409。清單 GET 共 **4 次**。已認領／已截止／跨截止情境認領 POST 皆 0；登入發信 endpoint 請求 0；彙整命令 exit 0。
- AX 樹有 90／110／130／150 節點截斷警告，表格亦有 row／column 重複呈現；不把重複 AX 節點當額外控制項，不以查詢零命中單獨證明按鈕不存在。所有關鍵判定都核對可見截圖與請求序列。
- 保留 Safari CDP 拒絕、前景輸入 `effect:unverifiable` 與組合鍵開新視窗提示。此路線未取得 page console，**console 未驗證**。既有遠端 AI／網路／Vite 關閉警告保留，不宣稱已判因或消除。
- 19:28 經 `ps` 核對 PID 28771 的完整命令等於本輪 runner 後，才送 SIGTERM。`process_manage poll` 回 `status:exited`、**exit 143**；清理 Python exit 0，5199／5219／5220 監聽皆 **0**。保留背景 shell 的 `can't change option: monitor`／`gitstatus failed to initialize` 警告；未終止 Safari 或其他程序。
- 清理後首次 `list_windows` 被已結束的 implicit session 拒絕；透過原生 `start_session` 回 `revived:true`，再重新辨識原 Finder 視窗 288，掛載 `bring_to_front` 回 exact-window verified，焦點已交還；未讀取或操作其檔案內容。
- 19:13 建立 98 個非憑證 repo 檔案的指紋基線；19:27 追加前重新核對，實際 `BASELINE_CHANGED=[]`。沒有重跑 Q1-A／S1、全套 test、lint、build 或測試 TypeScript；先前綠色 gate 不描述為本輪新執行。
- 為可開啟的附件，將 4 張既有截圖複本放入本 bot 共用資料夾：`/Users/bs10081/.openmausbot/workspaces/18cd55f1-a93e-4925-b995-8d1a0f30b97b/q1b-b1-l3-20261026/`。各複本 SHA-256 與原圖一致；Repo 仍只追加本報告。
- 未改產品、測試、設定、依賴、migration、secret／ADMIN_EMAILS，未提交、部署、新增 Worker／public hostname、關閉防護、連正式服務或寄信。正式 Worker／D1／健康、真實登入／SMTP 收信、正式 D1 race、DO alarm、正式 Queue 復原與 Rigel 的獨立 UI 操作仍未驗證。
- 追加後完整性命令實際 exit 0：`HISTORY_PREFIX_UNCHANGED=true`、`NON_REPORT_CHANGED=[]`、`REVIEWED_PATH_SET_UNCHANGED=true`、`INDEX_UNCHANGED=true`、`HEAD_UNCHANGED=true`、`DIFF_CHECK_EXIT=0`，新增節行尾空白檢查通過；本節起於第 952 行，診斷存於 `integrity.json`。新增節 Big5 與簡體字元掃描均無待修項目，僅代表本節的輔助文案檢查，不延伸為歷史文件或所有 UI 文案合規。

## 21. 本輪部署授權與前置條件（2026-10-26 19:36）

- 君在本房間明確授權：「測試完成以後，可以直接部署到正式平台上。」這是本輪測試完成後部署的授權，不表示目前 gate 已通過，也不延伸為未來所有發版的永久授權。
- 19:36 實際重新讀取 `README.md`、`package.json`、`wrangler.jsonc` 與目前 git 狀態：既有正式 Worker 名稱為 `foodwho`，既有網址為 `https://foodwho.bs10081.workers.dev`；`npm run deploy` 執行 build 後才呼叫 `wrangler deploy`。沒有執行部署或連線正式服務。
- Q1-B 最終簽核與語系切換複核仍未完成；Pixel 的唯讀複核仍沿用既有交辦，不重複派工或以授權代替驗收。
- 部署條件：釐清或修復語系異常、完成必要 UI 補驗與 QA gate，並對最後版本完成測試、測試 TypeScript、lint 與 build。條件全部滿足後，Ada 可直接部署至既有正式 Worker，不需再詢問是否部署。
- 部署前須核對遠端 D1 schema 相容性。已讀取新增的 `migrations/0003_order_sheet.sql:2`，內容為加入 `responses.price_est` 欄位；目前沒有確認遠端是否已套用，不把一般健康回應當欄位已存在的證據。本輪部署授權不自行擴大成改 secret、ADMIN_EMAILS、基礎設施或未核准的遠端遷移。
- 部署後須讀回正式版本與 `/api/health`，核對首頁、binding／D1 健康及必要的非寄信檢查，取得實際結果才宣告上線完成；不寄真實 magic-link，不新增 Worker／public hostname。
- `README.md:12` 的舊版 pilot 權限敘述與本輪 fail-closed 紅線不一致，部署不採用該舊敘述；此回合未修改 README、產品、設定、migration、依賴，未提交或部署。



## 22. 語系切換還原問題修復（Pixel，2026-10-26）

- 範圍：產品程式只改 `src/components/Shell.tsx`（+7／−3）。未改 ProfileForm、`src/i18n/index.ts`、後端、測試、設定、依賴、migration、secret／ADMIN_EMAILS；未提交、部署、連正式服務或寄信。
- 根因（沿用 Ada 20.4 與本人複核）：`Shell.tsx` 原第 16–20 行的 effect 依賴 `[userLang, i18n]`。`useTranslation()` 在語系變動時會以 `createI18nWrapper` 重建 `i18n`（`node_modules/react-i18next/dist/es/useTranslation.js:127–157`），effect 因此重跑；此時 `session.user.lang` 仍是舊值（PATCH 後 session 不重抓），於是又切回舊語系。
- 修法：改引入 i18next 已初始化的單例 `import i18next from 'i18next'`（`src/i18n/index.ts:1` 即初始化此單例），effect 內改用 `i18next.language`／`i18next.changeLanguage`，依賴只剩 `[userLang]`（Shell.tsx:16–24）。`useTranslation` 仍供畫面與 `toggleLang`（第 26 行起）使用。未讀 `__original`、未加 lint 抑制、未新增依賴。
- 修前重現與修後回歸（隔離模擬，**不是實際 UI**）：自有 scratch `/Users/bs10081/.hermes/cache/scratch/pixel-lang-fix/`。以 esbuild 打包**真實的** Shell.tsx、ProfileForm.tsx、`src/i18n/index.ts` 與 react-i18next，用 jsdom（借用 `/Users/bs10081/.hermes/hermes-agent/node_modules/jsdom`，未裝進 repo）加 React `act` 實際渲染並派發 click／submit。只替換 `auth-client`（可控 session，PATCH 後不重抓，與真實 better-auth 行為一致）與 `api`（記錄請求）。以 `FeedProbe` 模擬 Home 依 `i18n.language` 重抓 feed 的請求。腳本 `harness.tsx`、`run.mjs`，輸出 `before.log`、`after.log`。
  - 修前（`Shell.before.tsx` 原檔）：`RESULT fails=8`。切換英文後 feed 序列 `en>zh-TW`、300ms 後語言仍被還原，與 Ada 原始請求 91→92 的現象一致；ProfileForm 儲存路徑同樣 `en>zh-TW`、儲存後被還原。
  - 修後：`RESULT fails=0`（17 項）。首次登入 session 由無變 `en` 即套用偏好（C1）；中→英、英→中各 300ms 後仍保持且 feed 序列僅 `en`／`zh-TW` 各一次（A1–A4、B1–B2）；切換後多次一般 re-render 不還原（D1）；session 重抓同值不變動（F1），session 的 `lang` 真的變動仍會套用（F2）；ProfileForm 儲存送出 `PATCH lang=en`、語言保持 en、feed 僅 `en`、localStorage 記住 en（E1–E4）。
- 靜態檢查（實際 exit code）：`npm run lint` exit 0；`npm run build`（`tsc -b && vite build`）exit 0，client 產出 `dist/client/assets/index-B31eWo9f.js`；`git diff --check` exit 0。build 仍有既有的 `INEFFECTIVE_DYNAMIC_IMPORT` 警告（`worker/auth/auth.ts`），與本次修改無關。`dist` 為 gitignored。
- 完整性：`HEAD` 仍為 `7b3b4371c985c0b54c07c3ae3914aca024299900`；index tree 仍為 `7b710bcdabb17e844e97d053523b06305a22640a`；`git diff --cached` 雜湊前後一致；Shell.tsx 以外的未暫存差異雜湊與修改前整體差異雜湊一致（`267c1d0c…`，修改前 Shell.tsx 相對 HEAD 為乾淨）。修改前原檔備份：`pixel-lang-fix/Shell.before.tsx`（SHA-256 `7952bb4a…`）。本節為唯一文件改動，追加於第 1028 行之後，既有內容未動。
- 未驗證／待 Ada 補驗：
  - 沒有掛載 UI 工具，**未在實際瀏覽器或 Local Safari 操作**；上述結果是 jsdom 隔離模擬，不等同實際 UI 通過。
  - 未用真實 Worker／better-auth 實測；`session.user.lang` 在 PATCH 後不重抓這點，來自替身與程式碼推論。
  - 未跑 `npm test`、測試 TypeScript、Q1-A／S1，先前綠色 gate 不算本輪新執行。
  - 請 Ada 用 Local 掛載 UI 重跑原情境：登入後按 English／中文，畫面應立即切換並保持，網路只有單次 `feed?lang=…`；重新載入後與伺服器值一致；Settings 儲存語系同樣立即生效。
  - 建議重新 build 的 client 產物供 Ada 實測；本輪沒有啟動任何伺服器，無自有程序需清理。

## 23. Ada 複核語系修復、Local UI 補驗與部署前置查核（2026-10-26）

### 23.1 修復與既有證據複核

- 親自讀取目前 `src/components/Shell.tsx:3,16–24` 與差異：新增穩定 i18next 單例，登入偏好 effect 僅依賴 userLang；畫面與切換仍使用 useTranslation。產品差異確為 +7／−3，未採用私有欄位或 lint 抑制。
- 原檔備份 `pixel-lang-fix/Shell.before.tsx` 與 HEAD 的 Shell 逐位元組相同。Shell 以外已追蹤未暫存差異 SHA-256 實際仍為 `267c1d0c254d45ab6b28d8f8a09beab665a2b750d53d9c4be9d07b17fe348aa0`；HEAD 與 index tree 亦分別符合 Pixel 第 22 節所列值。`doc.before.md` 是目前報告的完整前綴。
- 已讀 Pixel 的 harness、run.mjs 與修前／修後日誌。修前 FAIL 實際為 8；修後以 Python 統計 `PASS  ` 行，**實際為 16 項、fails=0，不是原報告寫的 17 項**。其 feed 是 FeedProbe，auth-client／api 有替換，不當作真實 Home、HTTP 或正式 Worker 整合證據；本回合未重跑或覆寫 Pixel 舊證據。

### 23.2 最後版本命令驗證

- 19:47 起直接執行：`npm test && npx tsc -p tests/tsconfig.json --noEmit && npm run lint && npm run build && git diff --check`，整串 **exit 0**；平台 `verification_evidence.status=passed`。
- vitest 實際 **10 檔、89 案例通過**；測試 TypeScript、lint、build、diff 檢查依序成功。此次不是沿用修復前的綠色結果。client 產物為 `dist/client/assets/index-B31eWo9f.js`。
- 保留 Cloudflare 遠端 AI binding／OAuth 提示、`Error: Network connection lost.`、`close timed out after 10000ms` 與 `INEFFECTIVE_DYNAMIC_IMPORT`。通過結束碼不表示這些警告已排除；未修改設定以消除提示。

### 23.3 獲准 Local Safari 實際互動

- 重新透過本回合掛載工具辨識 Safari PID 93862／Foodwho 視窗 415。browser bind 仍回 `browser_route_unavailable`；依君既有短暫前景操作授權，使用同一掛載介面的 AX、hotkey 與前景輸入，沒有另開自動化瀏覽器或變更防護。
- 自有純 Node HTTP runner：`/Users/bs10081/.hermes/cache/scratch/ada-lang-ui-20261026/server.mjs`，node --check 成功、空閒埠查核通過；PID 78411 僅監聽 `127.0.0.1:5221`。直接服務本輪 build 的 `dist/client`，JS 資產請求 SHA-256 與磁碟產物相同。保留真實 authClient、api、Home、Shell、ProfileForm 與 i18n；只替換 HTTP API。
- fixture 為 `author@q1b.invalid`，通知關閉；沒有正式 Cookie 或登入 token。PATCH 回應為 user 物件並校驗語系、labId，SMTP 管理 endpoint 明確 403；未知 API 本機 404、不代理。沒有 Worker、D1、Queue 或 SMTP 程序。

| 補驗項目 | 實際操作及 API 序列 | 畫面結果 |
| --- | --- | --- |
| 首次載入帳號偏好 | 以掛載工具導航新隔離站；get-session 6 回 lang=en，Home 初始化 feed 9 為 zh-TW、套用偏好後 10 為 en | 英文導覽、New post、中文切換鈕可見；01 截圖。初始化兩次 feed 不冒稱切換重複請求 |
| 英→中即時且保持 | 實際按中文；PATCH 12 回 zh-TW、feed 13 僅 zh-TW | 中文導覽與發文介面立即出現，English 按鈕可見；02 截圖 |
| 中文重新載入一致 | 實際 Cmd+R；get-session 18 為 zh-TW、feed 21 為 zh-TW | 重新載入後仍是中文；03 截圖 |
| 中→英即時且保持 | 實際按 English；PATCH 22 回 en、feed 23 僅 en | 英文導覽與發文介面出現，不緊接舊 zh-TW；04 截圖 |
| 一般重新 render 不還原 | 實際按 Refresh；feed 24 為 en；未重抓 session | 畫面仍英文；05 截圖 |
| 英文重新載入一致 | 實際 Cmd+R；get-session 29 為 en | 畫面仍英文；06 截圖 |
| Settings 儲存語系 | 實際按 Settings，開啟語系選單、按繁體中文與 Save；PATCH 36 回 zh-TW、notifyEmail=false，之後未重抓 session | 個人設定、English 切換鈕與已儲存提示可見；08 截圖。不是以 AXValue 單獨判定 React 接收輸入 |
| Settings 儲存後重新載入 | 實際 Cmd+R；get-session 41 為 zh-TW | 介面與語系選單仍繁體中文；09 截圖 |

- `set_value` 首次實際失敗，工具內部要求 Safari 啟用 Allow JavaScript from Apple Events；**未啟用此設定**。重新讀回選單仍 English，改用同一掛載介面的 AXPress 開選單、選取繁體中文並提交，以上 PATCH 證明實際送出。
- 實際本機 PATCH **3 次**，序列 12、22、36；magic-link endpoint 請求 **0 次**，其他 API POST／PUT／DELETE **0 次**。沒有寄信或宣告正式登入、Queue、SMTP 收信通過。
- 證據根目錄：`/Users/bs10081/.hermes/cache/scratch/ada-lang-ui-20261026/`，含 runner、requests.jsonl、final-state.json、gates.json、integrity.json 與 9 張截圖。選取的截圖另存本 bot 共用資料夾 `ada-lang-ui-20261026/`，複本 SHA-256 一致。
- AX 樹截斷、前景輸入 effect=unverifiable、Cmd+L 的新視窗提示與 Safari browser bind 拒絕均保留；所有關鍵判定核對截圖與請求。未取得 console，不宣稱 console 已驗證。

### 23.4 遠端 schema、清理與 gate

- 只讀既有正式 D1：`npx wrangler d1 execute foodwho-db --remote --command 'PRAGMA table_info(responses);' --json`，**exit 0**。實際 responses 有 `price_est INTEGER`、可為 null；meta 為 changed_db=false、changes=0、rows_written=0。已解除此欄位的部署相容性缺口，**沒有執行 migration**；摘要存於 remote-schema-check.json。
- 以 ps 核對 PID 78411 完整命令等於自有 runner 才送 SIGTERM；5199／5219／5220／5221 監聽皆 0。掛載 bring_to_front 讀回 Finder 原視窗 288 為 exact-window verified，焦點已交還，未操作其檔案。
- 本回合建立 98 個非憑證 repo 檔案指紋；追加前重新比對 `changed=[]`。未修改產品、測試、設定、依賴、migration、secret／ADMIN_EMAILS 或 index／HEAD，未部署或新建 Worker／公共主機名稱。
- **語系修復的必要 Local UI 補驗通過；最終 Q1-B／發版 gate 仍交 Rigel 獨立複核，不以 Ada 自測替代 QA 簽核。** 正式寄信、正式 D1 race、DO alarm、Queue 失敗復原仍未測；本輪禁止寄真實 magic-link，不把這些列成通過。

## 24. Rigel 最後版本獨立 QA／發版 gate（2026-10-26）

### 24.1 結論與驗收邊界

- **本輪必要 QA gate：PASS（限定目前工作樹與本輪驗收範圍）；Q1-B 的 P2／B1／L3 及語系修復證據複核通過，沒有新增的必要條件阻擋。** 可交 Ada 依第 21 節授權進入既有 Worker 的部署流程；最終發版決定及部署後版本／健康檢查由 Ada 執行。本人未部署，這不是正式站已上線或全部端到端功能皆可用的宣告。
- 19:58:40 建立來源基線；19:58:55–19:59:23 在目前來源獨立執行五項命令各一次。UI 部分是本人讀取既有原始截圖、runner 與請求日誌的**獨立證據複核**，不是本人重跑 Safari 點擊。不重試已受工具阻擋的操作、不另開瀏覽器或繞路。
- 自有命令、基線與彙整輸出：`/Users/bs10081/.hermes/cache/scratch/rigel-q1b-resume/`，檔名 `final-gates.json`、`final-test.log`、`final-tests-tsc.log`、`final-lint.log`、`final-build.log`、`final-diff-check.log`、`final-gate-baseline.json`、`final-evidence-review.json`、`final-integrity.json`。未覆寫 Ada／Pixel 的舊證據。

### 24.2 本人實際命令結果

| 命令 | 實際結果 | 證據 |
| --- | --- | --- |
| `npm test` | exit 0；`Test Files 10 passed (10)`、`Tests 89 passed (89)` | `final-test.log`；vitest v4.1.12、workerd／Cloudflare test plugin，設定 `vitest.config.ts:5–8` |
| `npx tsc -p tests/tsconfig.json --noEmit` | exit 0；無診斷輸出 | `final-tests-tsc.log` |
| `npm run lint` | exit 0；實際執行 oxlint | `final-lint.log`、`package.json:9` |
| `npm run build` | exit 0；`tsc -b && vite build`，Worker 與 client 均建置成功 | `final-build.log`、`package.json:8` |
| `git diff --check` | exit 0；無診斷輸出 | `final-diff-check.log` |

- 這 89 案例是本回合新跑結果；包含既有 S1／Q1-A 相關測試，但沒有另啟它們的舊診斷 runner 或冒稱補做正式環境實測。
- **警告未消除：**測試實際出現遠端 AI binding 提示、`Establishing remote connection...`、`Error: Network connection lost.`、`close timed out after 10000ms` 及 Vite 無法正常關閉的文字；build 出現 `INEFFECTIVE_DYNAMIC_IMPORT`（`worker/auth/auth.ts` 同時被靜態與動態匯入）。命令最後皆正常退出 0；不據此宣稱不存在背景非同步錯誤，也不推測警告根因。測試工具有遠端 binding 連線提示，因此不宣稱本輪完全沒有任何遠端網路連線；本人未呼叫產品正式 HTTP 服務、遠端 D1 或 SMTP。

### 24.3 UI 原始證據獨立複核

- 語系證據根目錄：`/Users/bs10081/.hermes/cache/scratch/ada-lang-ui-20261026/`。本人逐張讀取 `01`–`09` 九張截圖，均為 `127.0.0.1:5221`；英文導覽／New post、中文導覽／發文、Refresh 後英文、Settings 的英文選單、儲存後繁體中文與「已儲存」、重新載入後繁體中文均與請求一致。
- `requests.jsonl:12–13`：PATCH zh-TW 後僅一筆 zh-TW feed；`:22–24`：PATCH en 後一筆 en feed，之後 Refresh 再取 en，不出現舊 zh-TW；`:18,29,41` 的 get-session 分別為 zh-TW、en、zh-TW，與重新載入截圖一致。`:36` 的 Settings PATCH 為 zh-TW／notifyEmail=false，其後沒有 get-session 直到重新載入。首次載入 `:6,9–10` 有 zh-TW→en 初始化，不能誤算為切換後還原。
- 本人彙整：語系 PATCH 恰 **3 次**（12、22、36）；該站 magic-link endpoint **0 次**。讀取 `server.mjs:43–63,78` 確認只處理本機 HTTP 替身、不代理正式服務，使用真實 client 靜態產物；替身 SMTP 403 不是正式管理權限測試。
- 本人重建 JS `dist/client/assets/index-B31eWo9f.js` SHA-256 為 `0e122edd215298990ba1ea746a9f995f56f8c6fef97e54b4b5f9a0fd78a787a4`，與該日誌所有 JS 資產請求雜湊逐一相同，輸出 `CLIENT_UI_ASSET_MATCH=true`。最後版本和 UI 證據所載 client 一致，不只核對檔名。
- P2 根目錄：`/Users/bs10081/.hermes/cache/scratch/ada-q1b-p2-reboot-20261026/`。本人讀完整日誌，auth POST **7 次**，狀態依序 `503,400,500,503,connection_reset,200,200`；讀圖 `02-unconf`、`04-bad500`、`06-network-outage`、`06b-healed-before-retry`、`07-network-retry-200`、`08-ok-200`。未設定提示、一般失敗、復原前後仍維持網路錯誤、重試後才受理及 200 不冒稱已送達皆相符。控制序列 12 復原在斷線 11 與使用者重試 13 之間，不將控制 API 當登入請求。
- B1／L3 根目錄：`/Users/bs10081/.hermes/cache/scratch/ada-q1b-b1-l3-20261026/`。本人讀完整日誌，認領 POST **6 次**（12、47、60、64、77、105），狀態為 `200,409,connection_reset,200,200,409`；已認領／已截止／跨截止 fixture 認領 POST 為 0。讀圖 `03`–`07`、`09`、`10`、`12`、`15`、`16`、`23`，成功姓名、409 更新乙姓名、斷線可重試、明細重載失敗禁止再認領、英文 Recheck 與復原後姓名皆相符。曾因本人猜錯英文截圖檔名得到 File not found；列出實際目錄後讀取正確的 `15-english-conflict-unconfirmed.png`，不是原證據遺失。
- L3 本人讀 `18`–`21` 四張圖，對照清單 GET 125、137、147、157 的完整 sheet：未知在前／後皆無混合行小計、僅已知行合計 120 與部分未估價；全部未知不顯示合計 0；全部已知正常顯示 120、無部分提示。這是 UI 契約呈現，不是正式 D1 彙總。
- Pixel `before.log` 本人重算 **8 個 FAIL**；`after.log` 本人重算 **16 個 PASS、fails=0**，不是 17。未重跑 jsdom harness；FeedProbe／session／api 有替換，不當作真實 HTTP 或本人瀏覽器實測。第 22 節的舊統計保留，以本節及第 23 節更正。

### 24.4 紅線與 schema 查核

- **管理權限 fail-closed：**`worker/auth/session.ts:39–51` 對空名單回 403、名單外回 403，未登入回 401；`worker/routes/admin-settings.ts:19` 所有管理設定路由共用此 gate。新跑全套包含 `tests/labs.test.ts:79–105` 的未登入、空名單、名單外、管理員控制組。這是本機程式／隔離 binding 證據，不聲稱已核對正式 ADMIN_EMAILS 的實際值；本人未讀改 secret 或名單。
- **SMTP 未設定不得靜默成功：**`worker/app.ts:28–42` 在 better-auth 前同步回 503／EMAIL_NOT_CONFIGURED；`worker/email/config.ts:34–38` 空白 host 視為未設定。新跑 `tests/auth-email-gate.test.ts:117–146,208–215` 斷言不建立 verification、不入隊；`:165–205` 的設定存在控制組使用 invalid SMTP 與 Queue 替身，不是真實寄信。
- 發信層 `worker/email/send.ts:40–47` 明確 throw；新跑 `tests/email.test.ts:56–130` 包含未設定錯誤、token 不進日誌、Queue 消費者 retry 不 ack。正式 Queue 失敗復原仍未實測。
- 遠端 schema 僅複核 Ada 的 `ada-lang-ui-20261026/remote-schema-check.json:2–9`：PRAGMA exit 0，price_est INTEGER／nullable，changed_db=false／rows_written=0。接受為該欄位相容性證據，但這是摘要，不是本人再次連線或核對全部 migration 歷史；沒有執行遠端查詢或 apply。

### 24.5 刻意排除、殘餘風險與部署交接

- **刻意排除：**正式 magic-link 發信／收信、正式 Cookie／better-auth UI 登入、正式 SMTP 可用性、正式 D1 race、DO alarm 與正式 Queue 復原；不因禁止寄信而把它們冒稱通過。SMTP 未開通前一般登入不能使用、空 ADMIN_EMAILS 時無管理員，均是本輪預期限制，不是部署即會自動開通。
- **仍未驗證但非本輪必要條件阻擋：**Safari console、P2 英文／請求等待中連按、其他瀏覽器、清單複製／斷線／英文，以及截止 timer 的唯一因果與卸載清理。跨截止有 feed 輪詢，只能支持截止後守門畫面；不能證明 timer 是唯一原因。正式部署版本、首頁、bindings／D1 健康必須部署後實讀，尚未通過。
- 語系失敗回復與一般重新 render 的原阻擋已由最後 build 的畫面／序列解除；未新增已重現的產品缺陷。現存網路／關閉警告保留為追蹤風險，不能稱零風險發版。
- **交接 Ada：**只對本節指紋相符的來源發版；若產品、測試或設定再變，這份 gate 不自動沿用。沿用既有 Worker，不新增公共主機名稱、不改 secret／ADMIN_EMAILS／基礎設施、不執行未核准遠端 migration；正式版本與健康檢查完成後才能回報上線成功。

### 24.6 來源指紋、完整性與清理

- HEAD：`7b3b4371c985c0b54c07c3ae3914aca024299900`；index tree：`7b710bcdabb17e844e97d053523b06305a22640a`；cached diff SHA-256：`30400651165fb6328291e36325ba283c5a9959ac034cd5dcf960939e6039da8c`。
- Shell SHA-256：`8fd380d65b95ff32d1c68516a5f4dd4a59020d3b0c393878e44fe3000914e1b5`；本人產品／測試／migration／套件／wrangler 範圍未暫存 binary diff SHA-256：`5af1186614b4c51d3374f3651577ae91f11b82a564b26225dec5c609c5508131`。此 diff 指紋不包含 untracked；另以檔案快照涵蓋未追蹤檔。
- 基線涵蓋 **98 個非憑證檔案**（76 tracked、22 untracked，排除 secret／credential 名稱及 .dev.vars、忽略的 build／快取）。本人命令完成後 `BASELINE_CHANGED=[]`；另對 Ada 第 23 節基線全部非報告檔案重算，`ADA_NON_REPORT_CHANGED=[]`，最後 UI 驗證後產品沒有漂移。
- 追加前報告 **128700 bytes**，SHA-256 `6b16162d196db78413679ee9c5b6ff73400e3513589e0fe1751461dfa421b828`；追加後核對此前綴、所有非報告檔案、HEAD 與 index，結果存 `final-integrity.json`。只追加本節，保留全部歷史與既有 staged／unstaged 工作；build 的 ignored 產物不屬於「完全未產生檔案」宣告。
- 本人未啟動 UI runner 或常駐伺服器、未終止別人的程序；五項命令子程序皆已返回。獨立 `lsof` 核對 5199／5219／5220／5221 各 exit 1、監聽數 0；沒有執行廣泛清除。未修改產品、測試、依賴、設定、migration、secret／ADMIN_EMAILS，未提交、部署、新建 Worker 或寄真實信。
- 20:03:11 追加後完整性命令 exit 0，實際輸出 `HISTORY_PREFIX_UNCHANGED=true`、`NON_REPORT_CHANGED=[]`、`REVIEWED_PATH_SET_UNCHANGED=true`、`HEAD_UNCHANGED=true`、`INDEX_TREE_UNCHANGED=true`、`INDEX_DIFF_UNCHANGED=true`、`PRODUCT_DIFF_UNCHANGED=true`、`DIFF_CHECK_EXIT=0`；第 24 節起於第 **1090** 行。此補記後再核對相同歷史前綴及非報告指紋，不改寫舊結果。

## 25. Ada 最終驗收與既有正式 Worker 部署（2026-10-26）

### 25.1 發版決定與部署前查核

- Ada 親自讀取 Rigel 的第 24 節、五項原始命令日誌與指紋：10 檔／89 案例通過，測試 TypeScript、oxlint、build、diff 均 exit 0。重新核對 Shell、最後 client JS 及三份原始請求日誌的 SHA-256，全部相符。接受本輪限定範圍的 QA PASS，不擴張為正式 SMTP／DO／Queue 全功能通過。
- 部署前合併 Rigel 的 tracked／untracked 基線，實際共有 98 個非憑證檔案；排除持續追加的本報告後，**97 個檔案全部符合 QA 指紋**，HEAD 與 index tree 未變。部署的是已驗收工作樹，不是新增 commit。
- 讀取既有正式版本 `2e532b76-d730-45d5-b0e6-3d00d7b2e10a` 的版本資訊，僅輸出 binding 名稱／種類及非敏感比對布林；正式 ADMIN_EMAILS 與 APP_URL 都與現有設定相同。未讀取或呈現 secret 值。
- 正式部署前健康探針初次 HTTP 403；加入明確 User-Agent／Accept 後，同一 endpoint 回 200，ok／db／各 binding 皆 true。保留初次失敗，未判定根因或變更防護。現行版本／健康摘要存於 `ada-lang-ui-20261026/predeploy-baseline.json`；一次 execute_code 封裝重取逾時，改用直接 CLI 成功重取，沒有殘留該查詢程序。
- 已核對既有 Worker `foodwho`、D1／KV ID、Queue 名稱、DO class 與既有 public hostname；遠端 responses.price_est 的相容性已於第 23 節唯讀確認，未執行遷移。

### 25.2 實際部署

- 依第 21 節君的授權，執行 **`npm run deploy -- --keep-vars=true`，exit 0**。指令先重新 build，再使用既有 `.wrangler/deploy/config.json` 指向 `dist/foodwho/wrangler.json`，不修改 repo 設定。
- 使用 keep-vars 保留既有遠端變數，且已先確認設定內明列的 ADMIN_EMAILS／APP_URL 與正式值相同；沒有 secret put、secrets-file、遠端 migration、資源建立或新增 hostname 操作。
- 實際上傳 index.html、client JS 與 CSS；既有 Worker 更新成功，仍使用 `https://foodwho.bs10081.workers.dev` 及既有 foodwho-notify producer／consumer。build 的動態 import 警告仍保留。
- 部署回傳新版本 **`a7fbaaf6-a07d-469b-8555-563b012913c5`**。

### 25.3 正式讀回驗證

- 重新透過 `wrangler deployments list --name foodwho --json` 讀回，程式依 created_on 選最新部署：部署 ID **`88e3c057-a226-437c-ac60-bacfb93589b6`**、建立時間 `2026-10-26T12:09:02.590388Z`，新版本 `a7fbaaf6-a07d-469b-8555-563b012913c5` 的流量為 **100%**。不是只採用 deploy 成功訊息。
- 再讀新版本資訊，確認 ADMIN_EMAILS 仍空字串、APP_URL 仍既有正式網址；BETTER_AUTH_SECRET／BOOTSTRAP_SECRET／SMTP_ENC_KEY 的 secret binding 名稱均保留，沒有讀取值或宣稱比對過 secret 值。
- `GET /api/health`：**HTTP 200**，time=`2026-10-26T12:09:47.425Z`、ok=true、db=true，d1／kv／ai／do／queue binding 皆 true；這證明 binding 回報與 D1 可讀，不代替 Queue 寄信或 DO alarm 實測。
- `GET /`、`GET /login`：皆 **HTTP 200**，HTML 均引用最後 client JS／CSS。正式 `/assets/index-B31eWo9f.js` SHA-256=`0e122edd215298990ba1ea746a9f995f56f8c6fef97e54b4b5f9a0fd78a787a4`、CSS SHA-256=`455583a83433b01d398bb8c0717bc1e0d4c979dba1e37d1f906c6be3b737a192`，均與本機最後 build 相同。
- 未登入 `GET /api/auth/get-session`：HTTP 200／null；未登入 `GET /api/admin/settings/smtp`：HTTP 401／unauthorized。沒有 POST 登入、正式 Cookie 或真實寄信；登入 HTML 可讀不當作登入成功。
- **判定：本輪已驗收版本已部署至既有正式 Worker，版本、正式資產及必要健康讀回通過。** 空 ADMIN_EMAILS＝無管理員仍是預期限制；正式 SMTP 收信、D1 race、DO alarm、Queue 復原、Safari console 等第 24 節殘餘項目不冒稱通過。
- 未提交、改 secret／ADMIN_EMAILS、改基礎設施、新建 Worker／公共主機名稱或執行遠端遷移；保留所有既有使用者及隊友修改。

