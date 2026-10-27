# Foodwho 技術棧盤點與原始需求差距分析

- 查核人：Ada（Tech Lead）。本報告為獨立查核，不以其他成員的摘要代替證據。
- 查核日期：2026-10-26，Asia/Taipei；主要檢查於 01:40–01:45 執行。
- Repo：`/Volumes/eSSD/workspace/foodwho`。
- Demo：<https://foodwho.bs10081.workers.dev>。
- 工作範圍：唯讀檢查既有檔案、執行測試／Lint／不輸出檔案的型別檢查、查詢正式環境設定與 D1、新增本報告。未修改既有程式碼、未 commit、未部署、未執行任何 `d1 migrations apply`。
- 下文檔案路徑皆相對於上述 Repo；行號以本次查核的工作樹為準。

## 1. 技術結論

**不需要重做技術棧。Request、Offer 與 Cloudflare 主體已具備；距離原始 MVP 的主要缺口是一般使用者登入、跨實驗室發文的一致性、正式環境店家資訊、本地 AI 串接，以及推薦／菜單。**

目前是具備交易流程的 demo，不是已完成原始需求的午餐推薦媒合服務。尤其正式 D1 沒有 SMTP 設定，且正式 Worker 的 `ADMIN_EMAILS` 為空；前者阻擋新使用者自行登入，後者讓任何成功登入者都有 SMTP 管理權限。優先處理這兩點，再補功能。

### 工作樹與線上版本不能混為一談

- `git branch --show-current`：`master`。
- `git rev-parse HEAD`：`7b3b4371c985c0b54c07c3ae3914aca024299900`。
- `git log -12 --oneline` 顯示 M0–M7、部署說明與白畫面修正；**沒有已提交的 M8 commit**。M8 的結單功能與 `migrations/0003_order_sheet.sql` 已在工作樹／暫存區；另有未暫存的實驗室自助新增功能與未追蹤的 `tests/labs.test.ts`、`AGENTS.md`。本次全部保留原狀。
- `wrangler deployments list` 與 `wrangler versions view`：目前正式版本為 `2e532b76-d730-45d5-b0e6-3d00d7b2e10a`，建立於 `2026-10-19T17:45:57.374Z`，部署比例 100%。該版本沒有提供可直接對應本機 commit 的標記。
- 正式 D1 已有 `0003_order_sheet.sql` 遷移與 `responses.price_est` 欄位；正式前端 `/assets/index-C_wKxsQl.js` 含 `order-sheet`、`/api/ai/parse`。這支持部分 M8 已部署，**不證明工作樹與正式 Worker 完全相同**。
- 正式資產未命中 `labCreate` 標籤識別字；工作樹內的自助新增實驗室不能直接宣稱已在正式版可用。

## 2. 原始需求差距矩陣

### 範圍與假設

- 以任務提供的 7 條原始需求為準；沒有把付款、報帳、聊天或任意實驗室擴充當成必要驗收項目。
- 原文未指定發文分頁的語意。第 8 節建議「目前分頁就是發文目的實驗室」；若產品選擇只發到個人實驗室，最小替代是清楚顯示實際目的地。缺少四個實驗室總覽不是單獨判定未完成的理由，現有切換分頁已提供跨實驗室瀏覽。
- 推薦／菜單的最小提案先採有來源的官方連結與核准品項，不等於自動抓取任意網站完整菜單。這是降低維護與錯誤價格風險的取捨，全面自動抓菜單不列入第一版。
- 假設 lab104 能提供核准的 OpenAI-compatible HTTPS 入口；本次沒有查驗該入口或模型，不能直接使用記憶中的位址宣稱已接通。

「已實作」表示有可檢查的程式碼與對應行為，不代表正式環境所有登入後操作都已完成端到端驗證。「部分」表示有基礎，但仍存在直接影響需求的功能／正式設定缺口。「超出原需求」另列，避免將額外功能當成原始需求完成度。

| 原始需求 | 狀態 | 已確認的證據 | 缺口、風險與影響 |
|---|---|---|---|
| R1：Lab 104、107、106、MOLi 之間午餐代買媒合 | 部分 | `scripts/seed.sql:1–5`；正式 D1 `SELECT id,name FROM labs` 確認四筆；`src/pages/Home.tsx:60–72` 可切換實驗室；`worker/routes/posts.ts:65–97` 的 `GET /api/posts/feed?lab=…`；join/help/claim 沒有同實驗室限制 | 可跨實驗室瀏覽、回應，但沒有整合四個實驗室的總覽。`Home.tsx:84` 沒把目前選取的實驗室傳給 Compose，`Compose.tsx:68–77` 發文也不送 `labId`；因此發文落在個人所屬實驗室，不是目前瀏覽的分頁。再加上正式 SMTP 未設定，新使用者無法自行加入。 |
| R2：Request 說出想吃什麼、徵求幫忙，也給不知道吃什麼的人 idea | 部分 | `worker/routes/posts.ts:100–155` 建立 `kind=request`；`/:id/help`、`/:id/claim`；`migrations/0002_domain.sql` 的 responses/claims；`PostCard.tsx:257–275,294–327` 有舉手與選人；`tests/posts.test.ts:197–231` 覆蓋基本流程 | 看別人的需求即可取得點餐靈感，這部分已具備；不是個人化推薦。claim 只檢查 D1 的 `status=open`，未檢查截止時間；已過期但尚未改狀態的 Request 仍可被 API 認領。明細 API 未回傳 claims 的已選代買人，UI 不能清楚區分誰已被指派。 |
| R3：Offer 主動說今天去哪裡買飯、邀大家一起點 | 已實作（基本流程） | `Compose.tsx:107–121` 切換 Offer；`worker/routes/posts.ts:114–117` 必須有未來截止；`/:id/join`、`/:id/leave`、`/:id/order-sheet`；`PostCard.tsx:193–199,213–254,329–370`；`tests/posts.test.ts` 的 Offer 與結單案例；正式 JS 含 `order-sheet` | 基本發起、加入、數量、退出、清單、結單都有。尚未做正式登入後端到端測試。截止後仍可透過 leave API 更動已結單清單；通知失敗復原與估價加總另有缺陷，見第 6 節。 |
| R4：自動抓取店名 | 已實作（草稿抽取） | `Compose.tsx:40–58` 輸入後 800 ms 自動呼叫 `POST /api/ai/parse`；`worker/ai/extract.ts:31–53` AI＋已知別名降級；`:92–106` 店名 find-or-create；`tests/ai.test.ts` 的降級與結構儲存案例 | 能從文字抽出店名，不等於確認真實分店。成功解析未知店名的測試只斷言資料形狀，不保證抓到指定名稱。正式 stores 為空，未驗證正式抽取品質。草稿解析其實會新增 stores，與 routes/ai.ts 的「不持久化」註解不符；連續輸入可能留下未使用店家。 |
| R5：提供推薦建議，抓 Google Maps 資訊、菜單等 | 部分（Maps 有骨架；菜單／推薦未實作） | `worker/ai/places.ts` 有 Places Text Search＋KV；`posts.ts:75–78` 回傳 Maps URI／營業狀態；`PostCard.tsx:155–171` 顯示店名／地圖連結。對 `worker/`、`src/` 搜尋 `menu`、`菜單`、`suggest`、`recommend`，各為 0 命中；目前 schema 也沒有菜單／推薦資料 | 正式缺 `GOOGLE_MAPS_API_KEY`，enrichment 直接 no-op。即使補 key，現有 Text Search field mask 缺 `places.` 前綴、未要求 `places.id`，且含不符合目前文件的 `currentOpeningDateTime`／`regularOpeningHours.openNow`；不能視為只缺 key。沒有推薦 endpoint、候選排序、菜單來源或菜單 UI。 |
| R6：背後可呼叫我們的 local AI | 部分（介面已預留；正式未接） | `worker/ai/complete.ts:19–21,39–62` 支援 OpenAI-compatible `/chat/completions`；`worker/secrets-env.d.ts:12–14` 宣告 `AI_CUSTOM_URL`、`AI_CUSTOM_MODEL`、`AI_CUSTOM_TOKEN`；正式 `secret list`／`versions view` 沒有這三個值 | 正式也沒有同名 vars，因此實際選擇預設 Workers AI 模型 `@cf/meta/llama-3.2-3b-instruct`。未驗證 lab104 現況、模型名稱、對外入口或認證。Cloudflare Worker 不能把一般 Tailscale `100.x` 位址當成公開可達的 upstream；需要受保護的 HTTPS 入口。現有自訂 AI 呼叫沒有 timeout，且失敗不會自動改呼叫 Workers AI。 |
| R7：整套建置於 Cloudflare（Workers、D1、KV 等） | 已實作（應用與資料層） | `wrangler.jsonc:7–89`；正式 `versions view` 確認 fetch/queue、D1、KV、Queue、DO、AI 綁定；`GET /api/health` HTTP 200，`db=true` 與五種 binding 都為 true | 不需要額外常駐 Node 伺服器。health 對 D1 只做 `SELECT 1`，其他僅檢查綁定是否存在；不是寄信、AI、Queue 消費或 DO alarm 的端到端健康檢查。Maps、SMTP 與自有 AI 仍屬外部依賴。 |

### 已有但超出原需求的功能

| 狀態 | 功能 | 證據 | 取捨 |
|---|---|---|---|
| 超出原需求 | Magic-link 登入、個人資料、管理員 SMTP UI | `worker/auth/auth.ts`、`worker/routes/me.ts`、`worker/routes/admin-settings.ts`、`src/pages/Settings.tsx` | 有助識別訂餐者，但 SMTP 成為加入服務的必要依賴，不能把 bootstrap 當成一般登入方式。 |
| 超出原需求 | zh-TW/en 介面、貼文自動翻譯與永久快取 | `src/i18n/`、`worker/ai/translate.ts`、`POST /api/posts/:id/translate` | 目前先維持，不再擴大多語功能；翻譯不等於推薦。 |
| 超出原需求 | 鈴鐺通知、截止提醒與通知郵件 | `worker/durable-objects/feed-channel.ts`、`worker/notify/`、`src/components/Shell.tsx` | 保留，但要補失敗重試與敏感登入連結的日誌保護。 |
| 超出原需求 | 結單彙整、估計單價、小計、複製清單 | `migrations/0003_order_sheet.sql`、`GET /api/posts/:id/order-sheet`、`PostCard.tsx` | 有實際幫助；目前不是付款／帳務系統，不應把不完整的估價當成應付總額。 |
| 超出原需求 | 登入者自行新增實驗室 | 工作樹的 `worker/routes/labs.ts:30–49`、`ProfileForm.tsx`、`tests/labs.test.ts` | 不必先擴大到任意實驗室；現有去重為讀後再寫，沒有唯一正規化名稱約束與專用限流，併發可產生重複名稱。正式是否已部署未驗證。 |

## 3. 技術棧與資料模型

### 實際安裝版本

以下由 `npm ls --depth=0` 取得，不是只抄 `package.json` 的版本範圍。

| 層次 | 套件／服務 | 實際版本與證據 |
|---|---|---|
| 前端 | React、React DOM、React Router | `19.3.1`、`19.3.1`、`8.4.0`；`src/main.tsx`／`src/routes.tsx` 定義 SPA 入口與頁面 |
| 建置／樣式 | Vite、Cloudflare Vite 外掛、Tailwind | `8.3.4`、`1.64.0`、`4.3.3`；`vite.config.ts:9` 啟用三個外掛 |
| 後端 | Hono、Zod、TypeScript | `4.13.13`、`4.6.7`、`6.0.3`；單一 Worker，`worker/index.ts` 提供 fetch 與 queue |
| 登入／郵件 | better-auth、nodemailer | `1.7.11`、`10.1.7`；D1 session、15 分鐘登入連結、30 天 session、Queue 寄信 |
| 多語 | i18next、react-i18next | `26.5.2`、`17.1.0`；zh-TW/en |
| 測試／檢查 | Vitest、Cloudflare Vitest 外掛、oxlint、Wrangler | `4.1.12`、`1.4.4`、`1.88.0`、`4.151.1` |
| Cloudflare | Static Assets、D1、KV、Queues、Durable Objects、Workers AI | 正式版本有相應綁定；`nodejs_compat`、compatibility date `2026-10-06` |

資料／請求流：SPA → 同來源 `/api/*` → Hono → D1；草稿店名與翻譯 → `complete()` → Workers AI 或自訂 AI；新店家 → Places → KV／D1；截止 → FeedChannel → Queue → 通知紀錄／SMTP。

- SPA：`wrangler.jsonc` 的 `not_found_handling=single-page-application`、`run_worker_first=["/api/*"]`。
- D1 `foodwho-db`：主要狀態與設定。
- KV `CACHE`：目前實際用於 Places 查詢快取；店名 alias 的實作仍讀 D1，不是讀 KV。README 宣稱 KV 存 alias 與程式不完全一致。
- Queue `foodwho-notify`：最大 batch 5、timeout 5 秒；消費者就是同一支 Worker，逐封處理。
- DO `FeedChannel`：配置為每個實驗室一個排程器，但實際 SQL 仍掃全域，詳見第 5 節。
- Workers AI：不是推薦系統；目前用途為店名／品項抽取及翻譯。

### Schema

| 表 | 來源／用途 |
|---|---|
| labs、app_config | `migrations/0001_init.sql`；實驗室與 SMTP 設定 |
| stores | `0002_domain.sql:3–11`；店名、aliases、place_id、map_meta、enriched_at |
| posts | `0002_domain.sql:13–30`；request/offer、實驗室、作者、本文、集合／截止時間、狀態 |
| structured | `0002_domain.sql:32–36`；作者確認的 JSON 品項 |
| responses | `0002_domain.sql:38–48`；help/join；`0003_order_sheet.sql` 加入 `price_est` |
| claims | `0002_domain.sql:50–55`；選定代買人，一篇一筆 |
| post_translations | `0002_domain.sql:57–64`；每篇／語言翻譯快取 |
| notifications | `0002_domain.sql:66–76`；去重、已讀、email_sent_at |
| user、session、account、verification | better-auth bootstrap 建立；正式 D1 查詢確認存在 |

正式 D1 唯讀查詢另外確認：四個預期實驗室都有；三個 migration 已記錄；`stores_total=0`（因此 `stores_enriched` 的 SUM 為 null）；`smtp_config_fields=0`。所有查詢 `rows_written=0`、`changed_db=false`。

## 4. 完整手寫路由清單

由 `worker/app.ts` 的掛載與 `worker/routes/*.ts` 的方法呼叫逐一程式化整理：**25 條手寫 HTTP 路由，另有 better-auth wildcard**。以下反映工作樹，非宣稱每條都已在正式版登入後驗證。

| 方法 | Endpoint | 權限／用途 | 檔案與行號 |
|---|---|---|---|
| GET | `/api/health` | 公開；綁定與 D1 基本檢查 | `routes/health.ts:6` |
| POST | `/api/_bootstrap/auth-migrate` | bootstrap secret；建立登入表 | `routes/bootstrap.ts:13` |
| GET | `/api/_bootstrap/magic-link` | bootstrap secret；產生登入連結 | `routes/bootstrap.ts:30` |
| GET | `/api/me` | 登入；個人資料 | `routes/me.ts:21` |
| PATCH | `/api/me` | 登入；更新 name/labId/lang/notifyEmail | `routes/me.ts:23` |
| GET | `/api/labs` | 登入；實驗室清單 | `routes/labs.ts:17` |
| POST | `/api/labs` | 登入；自助新增（目前工作樹） | `routes/labs.ts:30` |
| GET | `/api/admin/settings/smtp` | 登入＋admin；遮蔽 SMTP 密碼的設定 | `routes/admin-settings.ts:21` |
| PUT | `/api/admin/settings/smtp` | 登入＋admin；儲存 SMTP | `routes/admin-settings.ts:26` |
| POST | `/api/admin/settings/smtp/test` | 登入＋admin；寄測試信 | `routes/admin-settings.ts:37` |
| POST | `/api/ai/parse` | 登入；抽取草稿，可能建立店家 | `routes/ai.ts:18` |
| GET | `/api/notifications` | 登入；自己的最近 50 筆與未讀數 | `routes/notifications.ts:9` |
| POST | `/api/notifications/:id/read` | 登入；只更新自己的通知 | `routes/notifications.ts:26` |
| POST | `/api/notifications/read-all` | 登入；自己的全部通知標記已讀 | `routes/notifications.ts:36` |
| GET | `/api/posts/feed` | 登入；lab/lang 篩選，最近兩天，最多 50 篇 | `routes/posts.ts:65` |
| POST | `/api/posts` | 登入；建立 Request/Offer | `routes/posts.ts:100` |
| GET | `/api/posts/:id` | 登入；貼文／回應／作者品項 | `routes/posts.ts:158` |
| POST | `/api/posts/:id/translate` | 登入；zh-TW/en 翻譯 | `routes/posts.ts:187` |
| GET | `/api/posts/:id/order-sheet` | 登入；Offer 結單彙整 | `routes/posts.ts:199` |
| POST | `/api/posts/:id/join` | 登入、非作者、未截止 Offer；upsert | `routes/posts.ts:301` |
| POST | `/api/posts/:id/leave` | 登入；刪除自己的 join | `routes/posts.ts:340` |
| POST | `/api/posts/:id/help` | 登入、非作者、未截止 Request；舉手 | `routes/posts.ts:351` |
| POST | `/api/posts/:id/claim` | 作者；選定已有 help 的使用者 | `routes/posts.ts:370` |
| POST | `/api/posts/:id/close` | 作者；open/claimed → closed | `routes/posts.ts:400` |
| POST | `/api/posts/:id/cancel` | 作者；open/claimed → cancelled | `routes/posts.ts:401` |

表格內 `routes/` 皆指 `worker/routes/`。

另外：

- `ALL /api/auth/*` 在 `worker/app.ts:21` 交給 better-auth。Repo 實際使用的登入相關路徑有 `POST /api/auth/sign-in/magic-link`、`GET /api/auth/magic-link/verify`、`GET /api/auth/get-session`、`POST /api/auth/sign-out`；這不是宣稱列完套件內所有可註冊 API。
- DO 內部 `fetch /process-due` 與 `scheduleWake()`、`processDue()` 不是外部 Hono 路由，只有綁定呼叫；目前沒有公開 `/api/process-due`。
- SPA 頁面：`/login`、`/`、`/welcome`、`/settings`，未知前端路徑導回 `/`；後三頁由 RequireAuth 包覆。未操作瀏覽器實際登入畫面。
- 未知 `/api/*`：JSON 404；未處理例外：JSON 500 並記錄 console error。

## 5. FeedChannel、狀態機、admin 與限流

### 狀態機

D1 的 `posts.status` 只允許 `open`、`claimed`、`closed`、`cancelled`；`expired` 是 API 依截止時間計算的衍生狀態，不會寫進 D1。

| 情境 | 狀態變化／限制 | 證據 |
|---|---|---|
| 建立 Request/Offer | → open；Offer 必須有未來 cutoff | `posts.ts:114–124` |
| Offer 加入／Request 舉手 | 不改貼文狀態；effectiveStatus 非 open 回 410 | `posts.ts:301–307,350–357` |
| 作者選定 Request 代買人 | open → claimed；寫 claims；未套用 effectiveStatus | `posts.ts:369–395` |
| 作者提前關閉／取消 | open 或 claimed → closed/cancelled | `posts.ts:399–413` |
| open 貼文過 cutoff，尚未持久化關閉 | API 顯示 expired | `posts.ts:39–43` |
| DO 處理過期 Offer | open → closed；之後通知作者與加入者 | `feed-channel.ts:42–59`、`notify/service.ts:32–47` |
| DO 處理未認領 Request | D1 仍維持 open，只排通知給作者 | `feed-channel.ts:62–77` |
| 已 claimed Request | 不會被未認領提醒掃描；作者可以關閉／取消 | 上述 Request SQL 與 close 函式 |

沒有 delivered/completed、付款、報帳等狀態；原始需求沒有明確要求，不建議現在擴大實作。

### alarm 排程

1. 建文有 `cutoffAt` 時，以 `idFromName(labId)` 取得 DO，透過 `waitUntil(scheduleWake(cutoffAt))` 排程。沒有 cutoff 的 Request 不排提醒。
2. `scheduleWake()` 讀 DO storage 的 `nextWake`；只有新截止更早才更新 storage 並 `setAlarm(cutoffAt)`。
3. alarm 呼叫 `processDue()`，先關閉所有到期 open Offer、逐筆 enqueue；再 enqueue 所有到期未認領 Request。
4. 查所有未來 open 貼文最早 cutoff，更新 `nextWake`／alarm；沒有就刪 `nextWake`。
5. 雖然 DO 以實驗室命名，三段 D1 查詢均沒有 `lab_id` 條件，因此每個 DO 都可能掃到其他實驗室；不是 WebSocket 即時 feed，前端使用 45 秒輪詢。
6. Request 未寫已提醒標記，後續 alarm 會再次 enqueue；consumer 的 `notifications.dedupe_key` 防止重複通知列，不防止重複排 Queue。
7. `setAlarm()` 未 await；實際 alarm 準時性／排程失敗尚未驗證。測試只直接呼叫 `/process-due`，不能證明時間到了自動執行。

### admin 與登入安全

- `requireUser` 以 D1 session 驗證，未登入回 401。
- `requireAdmin` 將 `ADMIN_EMAILS` 拆成小寫清單；**空清單時放行所有已登入者**。本次正式 `versions view` 確認值為空，不是僅從本機設定推論。
- better-auth 目前沒有實驗室成員白名單／網域限制；不能把「登入」等同「已驗證為四個實驗室成員」。
- SMTP 密碼以 AES-GCM 存 D1；GET 僅回 `hasPassword`，相關測試有檢查不是明文。
- bootstrap 允許 header `x-bootstrap-key` 或 query `key`，沒有一次性關閉機制。query 可能進入 URL／紀錄；一般操作不應使用。
- `sendMail()` 未設定 SMTP 時，會把整封郵件寫 console；登入信包含登入連結。**本次沒有讀取正式日誌或取出連結／憑證。** 此路徑應停用或遮蔽，不能作為正式寄信替代。

### 限流

- 唯一明確的業務限流：`POST /api/posts`，每位作者 120 秒一篇，從 D1 查最後建立時間；回 429 和 `retry_after_ms`。沒有標準 `Retry-After` header。
- 這是「先查、再 insert」，沒有原子門檻；同一使用者併發送出可能同時通過。
- AI parse、翻譯、新增實驗室、加入／舉手等沒有 Repo 自訂的專用限流。Compose 的 800 ms debounce 是前端節流，不是伺服器端防濫用。
- better-auth 的套件預設限流不是本次已驗證的部署能力；程式沒有明確設定持久化限流策略。

## 6. 額外發現與可重現證據

下列是真實程式碼的查核結果，不能以「測試全通過」掩蓋。

| 風險 | 證據／實際驗證 | 影響 |
|---|---|---|
| 一般登入未完成 | 正式 D1 `smtp_config_fields=0`；`email/send.ts:13–19` 無 SMTP 只記錄日誌；正式 bootstrap 無 key 回 403 | 新使用者拿不到登入信。不能宣稱四個實驗室已能自行使用。 |
| Places 補 key 後仍可能無法工作 | `places.ts:1–9,28–40` 的 mask 與 Google 官方 Text Search 文件不符；更新 place_id 卻未要求 id | 缺的不只是 secret；需修正協定並實測 Google 回應。未拿真實 key 呼叫 Google，因此不宣稱已觀察到正式 Google 400。 |
| 舊店家不會自動補資訊 | `routes/ai.ts:27–29` 只有 `resolved.created` 才 enrich | 加 key 後，已存在但尚未 enriched 的店家不會在解析時重試。 |
| 排 Queue 失敗會永久遺失 Offer 截止通知 | `feed-channel.ts:51–59` 先寫 closed，再 send；重試只查 open | 本次從原檔取出 class、在記憶體用 TypeScript 轉譯，以模擬 D1／Queue 執行：第一次 send 拋錯後狀態 closed；第二次 `processDue()` 回 `offersClosed=0`，send 總嘗試仍為 1。這是隔離模擬，不是正式 Queue 故障注入。 |
| 通知郵件失敗不會讓 Queue 重試 | `notify/service.ts:99–111` 吞掉 SMTP 例外；`worker/index.ts:26` 因而 ack | 紀錄可能有通知但沒有郵件；是否能重寄取決於之後剛好再收到相同事件。join_notify 又直接放 waitUntil，不透過 Queue 重試。 |
| Request 過期仍可 claim | `posts.ts:375` 用原始 status，而 help/feed 用 effectiveStatus | API／畫面狀態不一致，且並行 claim 沒有條件式更新，可能最後寫入者覆蓋前一個代買人。 |
| Offer 結單後仍能 leave | `posts.ts:340–347` 不載入貼文、不檢查狀態／cutoff | 代買人在採買時，已結單清單仍可能被更動。 |
| 估價小計受輸入順序影響 | `posts.ts:223–233` 的 `(subtotal ?? 0)` 會把先前 unknown 重設成數字 | 本次從原檔取出 addLine、在記憶體轉譯執行。兩位同品項各 1 份，價格順序 `[null,60]` → 小計 60；`[60,null]` → 小計 null。前者可能被錯誤視為完整估價。現有測試只涵蓋已知價格在前的順序。 |
| Compose 可能套到過時 AI 結果 | `Compose.tsx:47–52` 沒有請求取消／序號，且已有 items 就沿用 prev | 連續修改文字時，較舊請求可能覆蓋店家或保留前一版品項。這是靜態檢查，未做瀏覽器競速測試。 |

Places 官方依據：<https://developers.google.com/maps/documentation/places/web-service/text-search#fieldmask>。本次抓取文件並核對：Text Search 範例為 `places.displayName,places.formattedAddress`；有 `places.id`、`places.currentOpeningHours`、`places.openingDate`。現有程式不是 Place Details API，不能沿用沒有 `places.` 的 field mask。另應在上線前確認 Google 資料顯示、儲存／更新政策與計費，不把目前 30 天 KV TTL＋永久 D1 map_meta 直接當成合規設計。

## 7. 測試涵蓋與本次執行結果

### 實際讀過的全部測試檔

以 Python 逐檔整理 `it()`，與 Vitest 執行輸出交叉核對：8 個檔案、46 個案例。

| 測試檔 | 案例數 | 實際斷言的行為 | 沒有證明的事 |
|---|---:|---|---|
| `tests/health.test.ts` | 2 | 綁定存在、D1 可讀、未知 API 404 | SMTP、Queue 消費、AI／DO 真正可用 |
| `tests/runtime-spike.test.ts` | 3 | node:net/node:tls connect 存在；nodemailer transport 可建立 | 真正連 SMTP／TLS 成功 |
| `tests/auth.test.ts` | 7 | 未登入 401；magic-link 建 session；更新 profile；錯誤 profile；四個 labs；SMTP 加密／遮蔽；錯誤 SMTP 輸入 | 正式收信、非 admin 403、bootstrap 關閉、登入白名單 |
| `tests/posts.test.ts` | 18 | Offer 必須有截止、建立、作者限流、join upsert／數量／估價、自訂 feed 計數、自加入拒絕、過期 join 410、退出／關閉；Request 建立／help／claim／claimed 後拒絕；結單分組、估價、退出、關閉後保留、僅 Offer 可結單 | 跨 lab UI、非作者 claim/close、cancel 分支、過期 Request claim、截止後 leave、併發；案例標題雖提 Offer 不能 help，實際只測 Request 不能 join |
| `tests/ai.test.ts` | 3 | 自訂 upstream 不可用時 alias 降級；parse 回傳形狀；店家／structured 儲存與 feed 名稱 | 未知店名一定抓對、Google Places、local AI 正式串接、推薦／菜單 |
| `tests/notifications.test.ts` | 4 | 雙語模板、去重通知列、未讀／read-all、直接呼叫 DO processDue 關閉 Offer | 真正 alarm 排程、通知 Queue 到 SMTP、send 失敗重試、跨 DO 併發 |
| `tests/translation.test.ts` | 4 | 建文、翻譯為非原文且有內容、第二次相同、feed 有快取、拒絕 fr | 語意準確、實際模型呼叫次數、local AI；相同回應不是計數器式的「只呼叫一次」證明 |
| `tests/labs.test.ts` | 5 | 新增需登入、名稱檢查、新增後列出、大小寫／空白去重、新 lab 可設為 profile | 正式已部署、併發去重、防濫用；本檔原本就是未追蹤檔案 |

### 執行結果

| 指令 | 實際結果 |
|---|---|
| `npm test` | 8 檔、46 測試全通過，exit 0；11.17 秒測試執行。另出現 `Network connection lost` 與 Vite 關閉 10 秒逾時警告，不能描述為沒有警告的乾淨結束。 |
| `npm run lint` | exit 0；1 個警告：`tests/notifications.test.ts:19` 未使用的 postId。 |
| `npx --no-install tsc -p tsconfig.app.json --noEmit --incremental false` | exit 0。 |
| 同上，`tsconfig.node.json` | exit 0。 |
| 同上，`tsconfig.worker.json` | exit 0。 |
| 同上，`tests/tsconfig.json` | exit 2：缺 `*.sql?raw` 型別、測試 types 沒包含 node/Vite、row/users 可能 null、未使用 postId。這是額外檢查，不是既有 npm test 的失敗；根 tsconfig 也未包含 tests。 |
| 原始 addLine／FeedChannel 記憶體模擬 | exit 0，重現第 6 節的估價順序與 enqueue 遺失問題；沒有寫入測試檔或正式資料。 |

測試使用真正 workerd；D1／DO 為測試隔離實例。Wrangler 警告指出 AI 綁定仍連遠端資源，可能計入用量；因此不能稱所有測試完全離線，也不能把這次測試等同正式環境業務驗收。未跑 `npm run build`，避免產生／覆寫建置產物；已分別檢查其 TypeScript 子專案，但沒有重新驗證 Vite 打包。

## 8. 最小可上線補齊：排序不超過 5 項

以下為**建議分工，尚未委派，也未開始實作**。採聚焦、可逐項停用的變更；不增加支付、聊天、通用爬蟲或新技術棧。

### 1）先完成正式登入與管理權限封口

- **負責人**：Lin 負責程式；Akari 負責與君確認管理員名單／取得指定 SMTP 資源；Rigel 驗證權限與實際收信。
- **改動範圍**：`worker/auth/session.ts`、`worker/email/send.ts`、`worker/routes/bootstrap.ts`、正式 `ADMIN_EMAILS`／SMTP 設定、`tests/auth.test.ts`。admin 空值改為拒絕；一般登入不得依賴日誌登入連結；bootstrap 在初始化完成後停用，取消 query key；SMTP 缺失明確報錯並避免記錄敏感內容。補會員登入範圍與 AI parse／翻譯的伺服器端費用限流。
- **外部資源／secret**：指定寄信帳號、SMTP host/port/from 與安全輸入的 SMTP 憑證；既有 `SMTP_ENC_KEY`／`BETTER_AUTH_SECRET`；明確管理員電子郵件清單。不要輪替既有加密金鑰而破壞已儲存設定。
- **驗收**：一般使用者實際收到登入信；非 admin 對 SMTP GET/PUT/test 為 403；沒有登入連結進日誌；AI API 超額被明確限制。
- **回滾**：保留先前 Worker 版本與加密設定備份；若郵件提供者有問題先停用新登入並切回前一個可用 SMTP，而不是恢復公開管理權限或日誌登入。權限安全修正不作為可重新放寬的功能旗標。

### 2）修正媒合一致性與截止失敗復原

- **負責人**：Pixel 負責分頁／指派 UI；Lin 負責狀態與排程；Rigel 負責跨 lab、併發與失敗測試。
- **改動範圍**：`src/pages/Home.tsx`、`src/components/Compose.tsx`／`PostCard.tsx`、`src/lib/feed-types.ts`、`worker/routes/posts.ts`、`worker/durable-objects/feed-channel.ts`、`worker/notify/service.ts`，對應 posts/notifications 測試與測試型別設定。Compose 明確送目前選取的 `labId`，發文前顯示目的實驗室；詳細資料回傳選定代買人；claim／close 使用條件式更新且一致檢查截止；結單後不允許 leave；修正 unknown 估價順序。DO 記錄 lab 身分並依 lab 查詢，`setAlarm` 必須 await；關閉狀態與「通知待送」同批持久化，再交 Queue。
- **外部資源／secret**：沒有新 secret。若採 outbox，僅新增一個加法式 D1 migration 建立待送事件表；不修改舊 migration，不刪既有資料。部署時需處理舊 DO 的既有 alarm，避免新舊排程器重複掃描。
- **驗收**：104 成員在 107 分頁發文落於 107；其他實驗室可以回應；認領結果可見；截止後不能改人／退出；兩個 claim 只成功一個；Queue 失敗後仍可補通知；未知價格無論順序都保留不完整標記；測試 TypeScript 也通過。
- **回滾**：前後端以相容欄位逐步發布；回退 Worker／UI 即可忽略新增欄位與 outbox 表，保留資料、不反向刪表。暫停新 outbox 派送器時保留待送事件；發版前驗證老版能讀保留的 schema。

### 3）把既有 AI provider 接到受保護的 local AI

- **負責人**：Lin 負責 adapter／逾時與降級；Akari 與 lab104 維運者確認模型、公開入口與權限；Rigel 驗證從正式 Worker 可達。
- **改動範圍**：優先沿用 `worker/ai/complete.ts`；加明確 timeout、錯誤分類與 provider 可觀察資訊，不記錄憑證。抽取失敗保留 alias／手動輸入；Compose 加請求序號／取消，避免舊抽取覆蓋新文字。
- **外部資源／secret**：`AI_CUSTOM_URL`、`AI_CUSTOM_MODEL`、`AI_CUSTOM_TOKEN`。URL 是 HTTPS 的 OpenAI-compatible API base，例如 `https://<核准的-AI-入口>/v1`，**不是完整 `/chat/completions` URL**；目前程式會自行附加路徑。lab104 需提供受保護的 Cloudflare Tunnel／反向代理入口，限制本服務可用的模型與操作，使用本服務獨立 Bearer 憑證；一般 Tailscale IP 不足。若前置採 Cloudflare Access，需另外實作其要求的 header，不能把 Access service token 當成現在的 Bearer 認證直接套用。
- **驗收**：從正式 Worker 完成一筆可追溯 local AI 模型的店名抽取與翻譯；超時不卡住發文；不靠 health 的 ai=true 當證據。
- **回滾**：移除／停用 `AI_CUSTOM_URL` 與 `AI_CUSTOM_MODEL` 即回到既有 Workers AI 選擇邏輯。自動把貼文轉送另一個 AI provider 須先確認資料處理範圍；未確認前只降級為已知 alias／手動操作。

### 4）啟用可驗證的店家資料，而非只補 Google key

- **負責人**：Lin 負責 Places adapter；Vega 負責官方欄位／政策與候選店家查證；Pixel 顯示來源與待確認狀態；Rigel 驗證錯誤分支。
- **改動範圍**：`worker/ai/places.ts`、`worker/routes/ai.ts`、店家資訊型別與卡片、AI 測試。修成 Text Search 有效的 `places.*` mask 並要求 id；只抓必要欄位，加入明確校園周邊位置偏好與待確認分店；未 enriched／過期資料能重試；快取失效／配額不足仍可發文。先不做泛用網頁抓取。
- **外部資源／secret**：`GOOGLE_MAPS_API_KEY`、已啟用 Places API (New) 的 Google Cloud 專案／計費、使用上限與核准服務範圍；以實際核准地點設定偏好，不猜經緯度。確認 Maps 顯示、歸屬與儲存政策。
- **驗收**：至少一間核准店家取得真實 place id、名稱、地址與 Maps URI；前端可看來源；舊店家／錯誤 key／429／無結果各可降級；不把 current open 狀態快取 30 天當作即時營業資訊。
- **回滾**：停用 Google key 或 enrichment 功能即回到純店名；保留 stores／posts，清除或忽略該功能自己的快取，不刪交易資料。

### 5）補最小推薦與有來源的菜單

- **負責人**：Vega 整理核准店家／官方菜單來源；Lin 做候選查詢與推薦 endpoint；Pixel 做「不知道吃什麼」卡片；Rigel 驗證推薦來源與降級。
- **改動範圍**：新增唯讀 `GET /api/recommendations` 與 feed 小區塊；加法式 stores／menu metadata 或獨立表，保留 `source_url`、最後確認時間。先用近期 Request、已知店家與可確認營業資訊產生少量候選；local AI 只根據這些資料寫推薦理由，不創造店家、菜名、價錢。菜單先採核准店家的官方菜單連結／允許取得的內容與少量人工確認品項；沒有來源就不顯示菜單價格，不以 Places 欄位冒充完整菜單。
- **外部資源／secret**：依賴第 3、4 項，不必增加另一組 AI key；需要少量核准店家與官方菜單來源。若網站不允許抓取，改用連結與人工確認資料，明確顯示限制。
- **驗收**：不知道吃什麼時有可操作候選、來源／更新時間；可以帶入 Request/Offer；沒 AI／Maps／菜單時仍能依近期需求給基本靈感且不誤稱來源已確認。
- **回滾**：停用推薦 UI／endpoint 即回到既有 feed；新增資料表保留不使用，既有媒合流程不依賴它。這不是要先造通用 Google Maps／菜單爬蟲。

## 9. 查核指令、證據與未驗證範圍

### 正式環境唯讀檢查

- `npx --no-install wrangler secret list`：只有 `BETTER_AUTH_SECRET`、`BOOTSTRAP_SECRET`、`SMTP_ENC_KEY`。
- `npx --no-install wrangler deployments list`。
- `npx --no-install wrangler versions view 2e532b76-d730-45d5-b0e6-3d00d7b2e10a`：正式 `ADMIN_EMAILS=""`；APP_URL 符合 demo；沒有 `GOOGLE_MAPS_API_KEY` 或 `AI_CUSTOM_*` vars／secrets。
- `npx --no-install wrangler d1 execute foodwho-db --remote --json --command="…"`，僅以下查詢，沒有 apply／寫入：

```sql
SELECT name FROM sqlite_master WHERE type='table' ORDER BY name;
SELECT id,name FROM labs ORDER BY id;
PRAGMA table_info(responses);
SELECT name FROM d1_migrations ORDER BY id;
SELECT COUNT(*) AS stores_total,
       SUM(CASE WHEN enriched_at IS NOT NULL THEN 1 ELSE 0 END) AS stores_enriched
FROM stores;
SELECT COUNT(*) AS smtp_config_fields
FROM app_config WHERE key LIKE 'smtp.%';
```

沒有讀使用者姓名／郵件、session、verification token 或 SMTP 密碼內容；只查表名、schema、實驗室名與彙總數。

### HTTP 回讀

初次 Python urllib 對各 URL 回 403 純文字，不能判定服務壞掉。改用本機 curl 後取得如下真實結果；沒有依賴其他成員宣稱的 health。

| 路徑 | HTTP／結果 |
|---|---|
| `/` | 200，SPA HTML；script `/assets/index-C_wKxsQl.js` |
| `/api/health` | 200；ok=true、db=true；d1/kv/ai/do/queue 均 true |
| `/api/me` | 401 unauthorized |
| `/api/labs` | 401 unauthorized |
| `/api/posts/feed` | 401 unauthorized |
| `/api/admin/settings/smtp` | 401 unauthorized |
| `/api/notifications` | 401 unauthorized |
| `/api/_bootstrap/magic-link`（沒有 key） | 403 forbidden；沒有產生登入連結 |
| `/api/nope` | 404 not_found |

health 回應時間：`2026-10-25T17:43:13.487Z`。curl 只讀未登入頁面／API，沒有建立貼文、使用 bootstrap 登入、寄信或更改正式資料。

### 實際檢閱檔案

- `AGENTS.md`、`README.md`、`package.json`、`wrangler.jsonc`、`vite.config.ts`、`vitest.config.ts`、根／app／node／worker／tests TypeScript 設定。
- `worker/app.ts`、`worker/index.ts`、`worker/secrets-env.d.ts`。
- `worker/routes/health.ts`、`bootstrap.ts`、`me.ts`、`labs.ts`、`admin-settings.ts`、`ai.ts`、`notifications.ts`、`posts.ts`（全部手寫路由）。
- `worker/auth/auth.ts`、`session.ts`；`worker/ai/complete.ts`、`extract.ts`、`places.ts`、`translate.ts`。
- `worker/durable-objects/feed-channel.ts`；`worker/notify/service.ts`、`templates.ts`；`worker/email/config.ts`、`send.ts`。
- `migrations/0001_init.sql`、`0002_domain.sql`、`0003_order_sheet.sql`、`scripts/seed.sql`。
- `src/routes.tsx`、`pages/Home.tsx`、`pages/Settings.tsx`、`components/Compose.tsx`、`PostCard.tsx`、`ProfileForm.tsx`、`Shell.tsx`、`lib/api.ts`、`lib/auth-client.ts`。
- 第 7 節列出的全部 8 個 `tests/*.test.ts`。

### 保留邊界與未驗證

- 查核前建立 80 個既有追蹤／未追蹤檔案的 SHA-256 基線，於寫報告前確認全部 unchanged，HEAD 與 git status 也一致。交付時再比對；本次 Repo 唯一新增交付檔為本報告，既有暫存／未暫存內容不被重置。
- 工具可能產生忽略中的測試／Wrangler 快取，與隔離測試 D1；沒有產生新的產品程式碼或修改既有程式碼／文件。
- 未在正式環境登入、發文、join/help/claim、觸發 alarm、寄信；未做瀏覽器 UX／無障礙／多裝置測試。
- 未驗證 lab104 upstream、Google 真實 key／Places API、菜單可抓取範圍、正式成本或流量額度。README 的「全程 $0」不是本次核實的帳務結論。
- 未使用正式登入秘密／讀取正式登入信內容，沒有協調其他成員參與；上面的分工是後續建議，不是已發生的審查或實作。

**上線判準**：先讓核准成員能自行登入、不能取得管理權限，兩種媒合在跨 lab／截止／失敗條件下保持一致；再以可查證的店家資料與核准 local AI 補出推薦／菜單。既有 Cloudflare 架構可沿用，不必以重構代替補齊這些缺口。
