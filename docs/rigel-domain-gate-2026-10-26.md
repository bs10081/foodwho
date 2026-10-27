# Rigel：自訂網域部署前 QA gate（2026-10-26）

## 1. 判定與範圍

**PASS：限目前來源與生成部署設定的部署前 gate。**可交 Ada 進入既有 Worker 的自訂網域部署流程；不代表網域已綁定、正式登入可用或 Resend 已開通。

依 `docs/ada-domain-resend-2026-10-26.md:33–40` 執行唯讀複核；唯一新增 Repo 檔案是本報告。未修改產品、設定、依賴或 migration；未提交、部署、寄信、查詢正式業務 HTTP／遠端 D1，亦未讀取憑證檔。五項命令各執行一次。

測試工具自行建立遠端開發連線，且 AI binding 有遠端資源提醒；本輪不能宣稱完全離線或完全沒有外連。這不是正式 Foodwho 業務服務驗收，也不是郵件寄送證據。

## 2. 獨立命令結果

工作目錄：`/Volumes/eSSD/workspace/foodwho`。vitest 起始時間：2026-10-26 23:43:21（本機）。

| 命令 | exit code | 實際結果 | 原始日誌 |
|---|---:|---|---|
| `npm test` | 0 | **10 檔／89 案例通過** | `test.log` |
| `npx tsc -p tests/tsconfig.json --noEmit` | 0 | 測試 TypeScript 通過、無輸出 | `test-types.log` |
| `npm run lint` | 0 | oxlint 通過 | `lint.log` |
| `npm run build` | 0 | `tsc -b` 與 Worker／client 建置通過 | `build.log` |
| `git diff --check` | 0 | 無空白差異錯誤、無輸出 | `diff-check.log` |

原始命令證據目錄（本機暫存，不含憑證檔副本）：
`/private/var/folders/xb/dcdhjj2n0gb7vnhs44hz_tlr0000gn/T/opencode/rigel-domain-qa-20261026/`。
每項 exit code、耗時與絕對日誌路徑見該目錄 `gates.json`。

可核對輸出：

```text
Test Files  10 passed (10)
     Tests  89 passed (89)
```

出處：`test.log:59–62`。不是沿用 Ada 的結果。

### 保留警告

- `test.log:8–17`：建立遠端開發連線並載入 `.dev.vars`。
- `test.log:18–54`：AI bindings always access remote resources，可能計費。
- `test.log:57`：`Uncaught (in promise): Error: Network connection lost.`
- `test.log:64–65`：`close timed out after 10000ms`，Vite server 關閉阻塞；命令仍 exit 0。
- `build.log:28`：`INEFFECTIVE_DYNAMIC_IMPORT`，`worker/auth/auth.ts` 同時被靜態／動態 import。

以上為本輪實際觀察，不將 exit 0 解讀為沒有警告；未修改設定以壓掉警告。

## 3. 原始與生成部署設定

- `wrangler.jsonc:7–13`：既有 Worker `foodwho`；routes 只有一筆 `{ pattern: 'food.shareby.cc', custom_domain: true }`。
- `wrangler.jsonc:92–95`：`APP_URL=https://food.shareby.cc`、`ADMIN_EMAILS=''`。
- 重新 build 後讀取 `dist/foodwho/wrangler.json:1`，上述 Worker 名稱、單一 Custom Domain、新 APP_URL 與空管理名單均相符。assets 仍為 SPA 並先處理 `/api/*`，public 目錄是 `../client`。
- 使用 TypeScript JSONC parser 與 `HEAD:wrangler.jsonc` 做結構比較：除新增 routes 與 APP_URL 外，原始設定完全相同。`worker-configuration.d.ts` 沒有 Git 差異，且本輪檔案雜湊不變；未再跑 typegen。
- 生成設定的 KV、Queue producer／consumer、DO、DO migrations、AI、相容日期與 flags 均與目前原始設定相同；原始設定這些欄位又與 HEAD 相同。
- D1 的 binding `DB`、database_name `foodwho-db` 與 database_id 相同；生成 `migrations_dir=../../migrations` 是相對 `dist/foodwho` 的等價路徑，未新增遷移。
- 既有 binding 證據：`wrangler.jsonc:31–76`。未新增其他主機名稱、Worker、email binding 或服務 binding。生成 `send_email=[]`，不可誤認已接上 Resend。

結構比較的實際布林輸出保存於證據目錄 `config-review.json`：`only_authorized_source_delta=true`、所有 `generated_fields_match=true`、`d1_identity_match=true`、`ADMIN_EMAILS_empty=true`。

## 4. 登入 origin、APP_URL 與 cookie 補驗

- `vitest.config.ts:6–8` 使用目前 wrangler 設定，但本輪 `test.log:17` 明確顯示載入 `.dev.vars`。因此存在本機 vars 覆寫路徑；依唯讀且不讀憑證檔的限制，本輪**未讀取 `.dev.vars`，未獨立確認其 APP_URL 的實際字串**。不能以生成正式設定的新 APP_URL 當成 workerd 測試的有效 APP_URL 證據。
- `tests/auth.test.ts:15,20–35` 與 `tests/auth-email-gate.test.ts:15,37–50` 的請求基底仍是 `http://foodwho.local`；登入測試直接呼叫 Worker 並手動帶 cookie，不是新網域瀏覽器驗收。`tests/auth.test.ts:39–45` 只取 cookie 名稱／值，沒有驗證瀏覽器的 Secure／SameSite／Domain／Path 接受行為。
- `worker/auth/auth.ts:24–27`：better-auth 的 baseURL 與 trustedOrigins 都取 `env.APP_URL`，cookiePrefix 為 `foodwho`。`src/lib/auth-client.ts:4–7` 客戶端走頁面同源；`src/lib/api.ts:5–9` 帶 `credentials: 'include'`。設定方向正確，但實際跨網址行為尚未驗證。

部署後必要補驗：

1. 讀回正式版本的 APP_URL 確實為新網址，既有 bindings 與空 ADMIN_EMAILS 保留；不要把本機設定值當作正式讀回證據。
2. `food.shareby.cc` 的 DNS／HTTPS 憑證、首頁、登入頁、健康檢查與靜態資產符合部署產物。
3. SMTP 未開通時，新網址登入應明確顯示 503／EMAIL_NOT_CONFIGURED；不是登入成功。
4. SMTP 開通後，從新網址瀏覽器送出登入請求，Origin 接受、信中 verify URL 與 callback 指向新網址、不繞回 workers.dev；實際點信登入後 `/api/me`、重新載入與登出正常。
5. 檢查實際 session cookie 的 Secure／SameSite／Domain／Path 與瀏覽器儲存／傳送；舊 workers.dev 的 cookie 不可假定能移轉到新 hostname。舊網址是否轉導或拒絕登入也須記錄，並驗證未授權外部 callback／Origin 被拒絕。

## 5. 管理權限與 SMTP 紅線

- 空管理名單仍 fail-closed：`worker/auth/session.ts:42–51` 空名單／名單外帳號回 403；`tests/labs.test.ts:85–99` 有空名單與名單外測試，本輪全套通過。
- SMTP host 缺失／空白時，`worker/email/config.ts:34–38` 回 null；`worker/app.ts:21–40` 在 better-auth 前同步回 503／EMAIL_NOT_CONFIGURED。
- `tests/auth-email-gate.test.ts:117–146` 斷言 503、不建立 verification、不入隊；本輪全套通過。`tests/auth-email-gate.test.ts:165–205` 用 queue 替身與測試 SMTP 設定驗證 session，不是正式寄信。
- `worker/email/send.ts:40–67` 缺 SMTP 拋明確錯誤，設定存在時 await 寄送；`worker/routes/admin-settings.ts:37–47` 測試寄送失敗回 502。
- SMTP 設定介面受 `worker/routes/admin-settings.ts:19` 的 requireUser／requireAdmin 保護。**ADMIN_EMAILS 仍空，所以現有管理介面不能拿來開通 SMTP**；此為開通流程的待處理前置，不可偷偷新增管理員以繞過。

## 6. 正式 Resend：未驗證，不能簽開通成功

本輪未登入 Resend、未取得／讀取服務憑證、未寫 SMTP、未寄信。尚缺：

- 帳號與 Free 方案確認、shareby.cc 必要寄送 DNS 驗證通過；不擅自接管收信或改既有根網域 MX。
- SMTP 安全設定途徑及既有 SMTP_ENC_KEY 可用性確認（不讀出 secret、不輪替）；空管理名單的前置問題交 Ada 處理。
- 實際寄件精確為 `no-reply@shareby.cc`，收件端收到郵件，檢查 SPF／DKIM／DMARC 結果。
- 新網址登入信送達且連結完成登入；Queue 寄送失敗／重試與額度限制情境不能靜默成功。SMTP 接受或 Queue 入隊不等於信件送達。

## 7. 完整性與交接

前後 SHA-256 比對 92 個範圍內非憑證檔（src／worker／tests／migrations／docs 與明列根設定檔）全部相同。既有 docs 歷史沒有改動。僅在檢查完成後新增本報告。

- HEAD：`7b3b4371c985c0b54c07c3ae3914aca024299900`，前後相同。
- index tree：`7b710bcdabb17e844e97d053523b06305a22640a`，前後相同。
- 前後證據：證據目錄 `before.json`／`integrity.json`；`changed_files=[]`、`head_unchanged=true`、`index_unchanged=true`。
- build 產生 ignored 的 dist／快取不等於產品 source 修改。build 日誌列有 `dist/foodwho/.dev.vars`；未讀取該檔，亦未打包分享整個 dist。檔名檢查確認 `dist/client` 不含 `.dev.vars`，正式 public assets 指向該 client 目錄。

**交接 Ada：部署前來源與設定 gate 通過；正式網域／登入／Resend gate 仍待部署與開通後的實際驗收。Rigel 未部署，未新增或清理非自有程序。**
