# Foodwho 本輪修復交辦單

- 統籌：Ada（Tech Lead）。
- 授權來源：君於 2026-10-26 11:57 核准前一輪盤點的修復順序，要求開始排工。
- 共用 Repo：`/Volumes/eSSD/workspace/foodwho`。
- 基準：`master`，HEAD `7b3b437`；Ada 11:53 親跑 `npm test` 為 9 檔 74 案例通過，lint/build 為 exit 0；11:58 再查工作樹尚未變動。隊友須自行複核，不得直接把這些結果寫成自己的實測。
- 執行方式：分段串行。只執行 Ada 當次指派的段落；後續段落不因列在本檔就自動開工。

## 共同紅線

1. 不新增 Worker、public hostname、Cloudflare 資源、migration、套件或正式資料；不改 wrangler 設定、secret、ADMIN_EMAILS 或其他基礎設施。
2. 不提交、不 push、不部署、不執行任何 migrations apply。不重置、不移除既有暫存／未暫存／未追蹤內容。
3. 不啟用或測試真實 SMTP，不向任何真實信箱寄 magic-link。不讀取或輸出正式登入 token、Cookie、密碼或金鑰。
4. ADMIN_EMAILS 空名單仍必須拒絕；SMTP 缺設定必須明確失敗，不能用假成功維持登入測試。
5. 只改各段白名單路徑。需要越界先回報 Ada，不得自行改另一成員負責的檔案。
6. 使用臺灣繁體中文。import 保留 .ts/.tsx；型別與風格沿用 repo；不得用 claude 引擎。virtualtips/claude-* API 可用，禁止藉此變更模型或引擎。
7. 新行為先用聚焦測試／隔離重現取得預期失敗，再做最小修改，再確認通過；禁止刪除、skip、弱化既有 race、安全與業務斷言。測試可用隔離 D1 與明確標示的測試替身，但不能宣稱為正式端到端證據。
8. 工具或瀏覽器受限時說明未驗證，不得捏造截圖、測試或登入成功。只修改測試可控的環境；任何 UI 驗證以 OpenMausBot 掛載的瀏覽器為準。
9. 每段回報改動檔案與行號、測試命令／數字／結束碼、失敗到通過的證據、尚未驗證事項。不要把跑過 gate 當成已部署。

## P1｜Pixel：補完 B1 代買人明細

### 可改路徑

- `src/components/PostCard.tsx`
- `src/lib/feed-types.ts`
- `src/i18n/locales/zh-TW/feed.ts`
- `src/i18n/locales/en/feed.ts`
- 如需留驗證證據，只能另新增 `docs/pixel-b1-evidence-2026-10-26.md`；不改既有 QA 報告。

### 已存在的 API 契約

`GET /api/posts/:id` 已回傳 `claim`：未認領為 null；已認領包含 `responder_id`、`responder_name`、`created_at`，分別為字串、字串、數字。查 `worker/routes/posts.ts:195–207` 與 `tests/posts.test.ts:505–540` 自行確認。feed 不增加此欄位，不需要 Pixel 修改後端。

### 工作與驗收

1. `PostDetail` 補齊 claim 型別，明細顯示「已選定代買人：姓名」，兩個既有語系都補字串。
2. 非 open、或最新明細已有 claim 的貼文，不得顯示／啟用認領操作；不能只看可能過時的 feed props。
3. 認領失敗必須有畫面可見的錯誤，不再留下未處理 Promise；成功後更新明細，不能讓作者看不到已選定對象。
4. 沿用局部狀態與既有版型，不新增 toast／全域狀態架構。不要改寫加入、退出、結單或翻譯功能。
5. 用本地隔離資料／模擬 API 驗證「未認領可操作」「已認領顯示姓名且不能改選」「截止後不可操作」「API 409/網路失敗有提示」。若無可用 UI 測試工具，先回報實際缺口，不能以搜尋命中替代互動驗證。
6. 跑 `npm run build`、`npm run lint`；必要時跑既有測試，不新增依賴。截圖不得帶憑證。

## L1｜Lin：登入請求在 SMTP 缺設定時立即失敗

### 可改路徑

- `worker/app.ts`、`worker/auth/auth.ts`、`worker/email/config.ts`（限本段必要修改，不改管理設定流程）
- `tests/*.test.ts`（限新失敗契約與必要的隔離登入 fixture 調整；不得順手重構整套測試）
- 如需測試共用 helper，只能新增 `tests/helpers/auth.ts`。

### 契約與驗收

1. `POST /api/auth/sign-in/magic-link` 在 SMTP 未設定時，必須同步回 HTTP 503，JSON 的 `code` 為 `EMAIL_NOT_CONFIGURED`，`message` 為可理解的「發信未啟用（SMTP 未設定）」；不得先入隊再回成功。
2. 缺設定時不可建立新的登入驗證紀錄，不可呼叫 NOTIFY_QUEUE.send；其他登入／session／登出 API 不得被整批阻擋。
3. SMTP 是否設定沿用既有設定來源，無需新 secret 或 schema。檢查無效／空白 host，保留既有設定與登入設計；不改成同步寄信。
4. 設定存在時以隔離 binding＋測試替身驗證原入隊路徑，不連外 SMTP。既有業務測試登入 fixture 必須明確建立測試前提，不能偷偷繞過正式防護或仍斷言缺設定回 200。
5. 保留 admin fail-closed 與 token 不進日誌的斷言。若發現 TOKEN 遮罩測試其實沒有檢查完整測試 token，必須補成有效斷言，但不要在輸出／報告顯示 token。
6. 先取得新錯誤測試失敗，再修正並跑相關檔；最後 `npm test` 不得變紅。報告區分測試替身與真正寄送。

## P2｜Pixel：登入 UI 對應明確失敗

待 L1 契約通過後，由 Ada 另行交辦。

可改：`src/pages/Login.tsx`、`src/i18n/locales/zh-TW/auth.ts`、`src/i18n/locales/en/auth.ts`。

驗收：503／EMAIL_NOT_CONFIGURED 顯示未啟用提示，不顯示已寄出；其他錯誤仍可重試，網路例外不得讓狀態永久停留 sending；移除「本地登入連結顯示於 console」的誤導文案，不引導一般使用者取 bootstrap 連結。沿用 better-auth client 的實際錯誤型別，不猜欄位。模擬 API，不寄真實信。

## L2｜Lin：測試 TypeScript gate

待 L1 完成，由 Ada 另行交辦。

可改：`tests/tsconfig.json`、`tests/**/*.ts`，限型別修正與基線未使用變數警告。不要弱化 strict、排除測試、增加 ignore 或大量 any。

驗收：`npx --no-install tsc -p tests/tsconfig.json --noEmit` exit 0；正確補 Vite raw SQL／Node 與 Workers 測試型別，依實際 queue handler 簽章修呼叫、正確處理 nullable 查詢。`npm test`、`npm run lint`、`npm run build` 仍通過。

## L3｜Lin：結單未知價格順序一致性

待 L2 完成，由 Ada 另行交辦。

可改：`worker/routes/posts.ts`（僅 order-sheet 彙總）、`tests/posts.test.ts`（新增回歸測試，不碰既有 claim 邏輯）。

驗收：同品項任何一筆價格未知，該行 subtotal 必須維持 null，無論加入順序；partial 必須 true；total 僅加完整已知行。全未知不能宣稱總額 0；全部已知維持正常加總。至少覆蓋 null 在前／後、跨行混合、全部已知、全部未知。先重現紅測試再修，不改品項合併規則或價格單位。

## Q1｜Rigel：最後獨立 gate

待 P1、L1、P2、L2、L3 都完成且 Ada 親自核對後，另行交辦。不在程式仍修改時提前簽 gate。

唯讀程式，可改 `docs/verify-plan-2026-10-26.md`，只新增本輪新節，不覆蓋歷史證據。不得修產品程式、部署或變更外部設定。

1. 自行跑 `npm test`、`npm run lint`、`npm run build` 與測試 TypeScript gate，列最新案例數與全部 exit code，不照抄他人結果。
2. B1 必須同時通過 API、型別、UI 姓名／狀態守門／可見錯誤；登入 503 不入隊、UI 不誤報成功；未知價格所有順序都不漏算；既有 race 與 admin 防護不可弱化。
3. 保留既有工具關閉／網路警告，區分產品失敗與測試工具警告，沒有實測就不稱根因已解決。
4. 正式健康、真實登入／收信、跨正式 D1 實例並發、DO alarm／Queue 失敗復原分開列「未執行／待另輪」，不把本地通過當正式通過。
5. 正式 D1 的 0003 已於 Ada 本次唯讀查詢確認套用；更新舊報告 B4 為確認 schema 的發版前置檢查，不要求未經授權盲目再 apply。
6. 輸出可部署與否的技術判定，但任何部署／提交仍需君另外授權；最終驗收與回報由 Ada 決定。
