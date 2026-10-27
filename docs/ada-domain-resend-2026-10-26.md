# Foodwho 自訂網域與 Resend 開通

## 使用者授權（2026-10-26）

RegChien 指定網站使用 `food.shareby.cc`，寄信使用 Resend Free，寄件地址為 `no-reply@shareby.cc`。本輪核准的新增公共主機名稱只限 `food.shareby.cc`；不新建 Worker、不升級付費方案、不輪替既有 secrets、不擅自變更管理員名單。

## 已完成的準備

- 正式目標仍是既有 Worker `foodwho`，既有版本為 `a7fbaaf6-a07d-469b-8555-563b012913c5`。
- Ada 透過 `wrangler whoami` 確認既有 Cloudflare OAuth 可用，未讀取或輸出憑證值。
- 公開 DNS 查詢 `food.shareby.cc` 的 A／CNAME 均回 NXDOMAIN，尚未綁定；不把公開查詢當作完整帳號內資源盤點。
- `wrangler.jsonc` 新增單一 Custom Domain，`APP_URL` 改為 `https://food.shareby.cc`，以配合 better-auth 的 baseURL／trustedOrigins 與登入連結。
- `npm run cf-typegen` 與 `git diff --check` exit 0；生成的型別檔沒有 Git 差異。
- 尚未部署這次設定。

## Ada 最新本地查核（23:40，Asia/Taipei）

- `npm run test`：exit 0，10 檔／89 案例通過。
- `npx tsc -p tests/tsconfig.json --noEmit`：exit 0。
- `npm run lint`：exit 0。
- `npm run build`：exit 0。
- `git diff --check`：exit 0。
- 原始日誌與摘要：`/Users/bs10081/.hermes/cache/scratch/ada-domain-verify-20261026-234037.json` 及其列出的五份日誌。
- 仍出現既有 `Network connection lost`、Vite 關閉逾時、AI 遠端綁定提醒與 `INEFFECTIVE_DYNAMIC_IMPORT` 警告；未將 exit 0 說成零警告。
- 測試使用 `.dev.vars` 的本機環境；這不是正式新網域或 Resend 收信的端到端驗收。

## 目前人工前置步驟

OpenMausBot 掛載工具能發現這台電腦的 Safari，但 CDP 路線拒絕 Safari；同一視窗兩次 AX 查詢均回 ax_window_unresolved，背景輸入不可用。Ada 未改用其他瀏覽器或前景輸入。

需先在這台電腦的瀏覽器確認 Resend 的登入帳號與免費方案。原生 request_credential 的支援清單不含 Resend 金鑰，不能以其他服務的欄位代收，也不能要求使用者把 API key 貼在聊天室。尚未建立 Resend 網域、取得 DNS 驗證值、儲存 SMTP 憑證或寄信。

## Rigel：唯讀部署前 QA

1. 在 `/Volumes/eSSD/workspace/foodwho` 重新讀取 `wrangler.jsonc`、`worker/auth/auth.ts`、`vitest.config.ts`。
2. 獨立各跑一次 `npm test`、`npx tsc -p tests/tsconfig.json --noEmit`、`npm run lint`、`npm run build`、`git diff --check`。
3. 核對生成部署設定的 Custom Domain 與 APP_URL。核對 `ADMIN_EMAILS` 仍空、所有既有 D1／KV／Queue／DO／AI 綁定不變，沒有新增 Worker 或其他 hostname。
4. 明列測試是否使用 `.dev.vars` 的本機 APP_URL 覆寫；一般舊測試通過不直接等於新網域的登入端到端通過。檢查 canonical URL／trustedOrigins／cookie 的補驗需求。
5. 唯一可新增的 Repo 檔案為 `docs/rigel-domain-gate-2026-10-26.md`；其餘檔案唯讀，不修程式、不部署、不寄信、不連正式業務服務、不讀取憑證檔。
6. 報告實際案例數、每項 exit code、警告、判定與尚未驗證項目。正式 Resend 收信留為未驗證，不簽整體郵件開通成功。

## 驗收目標（尚未完成）

- 既有 Worker 綁定 `food.shareby.cc`；HTTPS 憑證有效；首頁、登入頁、健康檢查與資產符合已驗收版本。
- APP_URL 正式讀回為新網址，管理權限仍 fail-closed，原有資料與 secrets 保留。
- Resend Free 帳號中的 `shareby.cc` 發信驗證通過，只啟用必要寄送，不接管根網域收信、不改既有 MX。
- 寄件地址精確為 `no-reply@shareby.cc`；實際測試信送達、登入連結指向新網址且可完成登入。
- SMTP 缺設定／寄送失敗不能冒稱已送達；不得將登入 token 或服務金鑰寫入報告或日誌。
