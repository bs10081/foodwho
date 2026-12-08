# 🍱 Foodwho

> **校園順路團與午餐代買媒合平台** — Web / PWA / Telegram Mini App 三端一致，免跳出聊天室即可開團、+1 點餐、追蹤進度與快速回覆。
>
> 🌐 **正式站**：<https://foodwho.shareby.cc>（舊網址 `foodwho.bs10081.workers.dev` 自動 301/308 跳轉）  
> 🤖 **Telegram Bot & Mini App**：[@foodwho_bot](https://t.me/foodwho_bot) · 📋 **給使用者的更新紀錄**：[CHANGELOG.md](./CHANGELOG.md)

---

## 目錄

- [核心功能](#-核心功能)
- [技術架構與目錄結構](#-技術架構與目錄結構)
- [本地開發快速開始](#-本地開發快速開始)
- [常用指令](#-常用指令)
- [Cloudflare Bindings 與環境變數](#-cloudflare-bindings-與環境變數)
- [Telegram Mini App 與 Bot 整合](#-telegram-mini-app-與-bot-整合)
- [上線維運 Runbook](#-上線維運-runbook)
- [流量追蹤與除錯紀錄](#-流量追蹤與除錯紀錄)

---

## ✨ 核心功能

### 1. 順路團、求代買與私人委託
- **順路團（Offer）與求代買（Request）**：雙方皆可自訂**跑腿費（預設 NT$0）**、截止時間、取貨點、名額上限與參考菜單；跟團／認領時自動將跑腿費快照至訂單。
- **完整訂單狀態機**：`accepted → buying → bought（實付金額）→ at_pickup → picked_up → settled`，搭配單一訂單雙方站內聊天、即時 WebSocket 推播與結清後雙向互評信譽。
- **校園認證與開放市場**：以學校為單位（首站：國立暨南國際大學 NCNU，並保留開放市場與既有實驗室標籤）。支援學校信箱自動驗證、6 位數 OTP 與 Cloudflare Email Routing 入站信雙軌認證。

### 2. Telegram Mini App 與單訊息內操作
- **匿名先逛、操作前登入**：在 Telegram 內打開即可直接瀏覽；需要開團／點餐時可選擇 **綁定既有 Email（6 位數驗證碼）** 或 **用 Telegram 快速開始**，並內建 `Authorization: Bearer` 備援以相容封鎖第三方 Cookie 的 `web.telegram.org` iframe。
- **單訊息原地更新卡片 ＋ Bot API 10.4 HTML Widget**：訂單進度更新時自動原地編輯（`editMessageText`）同一則互動卡片，提供動態狀態按鈕、快速實付金額挑選器與 3 組預設快速回覆；同時支援 Bot API 10.4 原生 HTML Widget（`TELEGRAM_WIDGET_MODE=auto`，遇平台限制自動冷卻回退至互動卡片）。
- **群組分享與免權限指令**：
  - 在任何群組輸入 `@foodwho_bot` 即可搜尋並貼出即時團購卡片；求代買作者可於設定頁與分享面板自選 **快速搶單模式** 或 **進 Mini App 確認模式**。
  - **免給 Bot 管理員權限**即可在群組使用 `/feed@foodwho_bot`（列出開放中順路團）、`/orders@foodwho_bot`（將個人進行中訂單卡片私訊送出，保護隱私不洗版群組）與 `/help@foodwho_bot`。

### 3. AI 智慧助手與使用體驗
- **自然語言發文與菜單 OCR**：輸入整段話自動解析店家、時間、品項、跑腿費與名額；上傳菜單照片可存至 R2（`MEDIA`）並自動辨識菜單品項；支援自建本地多模態 AI（`AI_CUSTOM_*`）優先、Workers AI 自動備援。
- **雙語自動翻譯**：支援繁體中文／英文介面，並可單鍵或自動翻譯貼文、留言與對話。
- **Warm Charcoal 深色模式**：支援淺色／深色／依系統設定，在 Telegram 內自動同步 Telegram 深淺主題與原生頂部／底部欄色彩。
- **極速前端體驗**：SWR 快取防白屏切換、首頁→詳情 0ms 預先渲染、訂單／聊天 0ms 樂觀更新與閒置路由預載。

---

## 🏗 技術架構與目錄結構

Foodwho 採用 **單一 Cloudflare Worker ＋ Static Assets SPA** 的全 Serverless 架構，在目前校園規模下可全程運行於 Cloudflare Free Plan。

- **前端**：React 19 · Vite 8 · Tailwind CSS v4 · React Router · i18next
- **後端**：Hono（Cloudflare Workers）· Better Auth（Magic Link + Telegram Mini App + Bearer）· Zod
- **儲存與排程**：Cloudflare D1（SQLite）· KV · R2 · Queues · Durable Objects（`FeedChannel` Alarm 排程 + `RealtimeHub` Hibernation WebSocket）· Workers AI

```text
foodwho/
├── src/                      # React SPA 前端
│   ├── components/           # 共用元件（Compose, PostCard, OrdersView, TelegramBridge, AdminLogsPanel...）
│   ├── pages/                # 路由頁面（Market, PostPage, Profile, Requests, Settings, Admin, Login...）
│   ├── lib/                  # API Client, SWR cache, Telegram bridge, Theme, Client telemetry
│   └── i18n/locales/         # 雙語語系檔（zh-TW / en，1-to-1 對應）
├── worker/                   # Cloudflare Worker 後端（入口：worker/index.ts → worker/app.ts）
│   ├── routes/               # 所有 /api/* 與 /p/* 路由
│   ├── orders/               # 訂單條件式狀態機（core.ts）與跨通道共用轉換服務（transitions.ts）
│   ├── telegram/             # initData 驗簽、Bot API Client、互動卡片、Bot API 10.4 HTML Widget、同步層
│   ├── auth/                 # Better Auth 設定、Session、Telegram 外掛、學校網域驗證與限流
│   ├── notify/               # 持久通知 Outbox、排程與 Web Push / Telegram 聯動
│   ├── email/                # Resend HTTPS API 寄信與入站驗證信解析
│   ├── ai/                   # 文字結構化、菜單 OCR、翻譯與 Maps ID-Only 連結產生器
│   ├── durable-objects/      # FeedChannel（截止提醒排程）與 RealtimeHub（即時扇播）
│   └── observability/        # 結構化流量與除錯紀錄中介層（x-request-id + 隱私遮罩）
├── migrations/               # Wrangler D1 SQL migrations（0001 ~ 0027）
├── tests/                    # 真實 workerd 環境測試套件（@cloudflare/vitest-plugin）
└── scripts/                  # 資料庫種子、繁中文字閘門（lint-zhtw.sh）與 migration 驗證腳本
```

---

## 🚀 本地開發快速開始

本地開發透過 `@cloudflare/vite-plugin` 直接運行真實 Workers runtime（Miniflare），無需額外啟動資料庫容器。

### 1. 安裝相依套件與設定環境變數

```bash
npm install
cp .dev.vars.example .dev.vars
```

編輯 `.dev.vars`，填入本地測試用隨機金鑰（注意：`.dev.vars` 已列入 `.gitignore`，切勿提交至版控）：

- `APP_URL=http://localhost:5199`（必須與下方 dev server port 一致）
- `BETTER_AUTH_SECRET`、`BOOTSTRAP_SECRET`、`SMTP_ENC_KEY`（任意隨機字串／base64 32 bytes）
- 選填：`ADMIN_EMAILS`、`TELEGRAM_BOT_TOKEN`、`TELEGRAM_WEBHOOK_SECRET`

### 2. 套用本地 D1 Migration 與種子資料

```bash
npm run db:apply:local
npm run db:seed:local
```

> 本地 D1／KV／R2 狀態持久化於 `.wrangler/state`（已 gitignore）。

### 3. 啟動開發伺服器

```bash
npm run dev -- --port 5199
```

開啟 <http://localhost:5199> 即可開始開發（本專案慣用 `5199` 避開其他服務常用的 `5173`）。  
本地資源檢視器：`http://localhost:5199/cdn-cgi/local/explorer/api`

---

## 🛠 常用指令

| 指令 | 說明 |
| :--- | :--- |
| `npm run dev -- --port 5199` | 啟動本地開發伺服器（Vite + workerd） |
| `npm test` | 在真實 workerd 內執行全部 Vitest 測試套件（單檔：`npx vitest run tests/posts.test.ts`） |
| `npm run lint` | 執行 `oxlint` 靜態檢查 |
| `npm run lint:zhtw` | 繁體中文文案品質閘門（`zhtw-mcp`；只阻擋新增問題，既有基線見 `scripts/zhtw-baseline.txt`） |
| `npm run build` | 型別檢查（`tsc -b`）並建置前端與 Worker 正式產物 |
| `npm run cf-typegen` | 修改 `wrangler.jsonc` 後重新生成 `worker-configuration.d.ts` |
| `npm run db:new -- <title>` | 建立新的 D1 migration SQL 檔（`migrations/`） |
| `npm run db:apply:local` / `:remote` | 套用 D1 migrations 至本地或遠端正式資料庫 |
| `npm run db:seed:local` / `:remote` | 寫入預設學校（暨大）與實驗室種子資料（冪等） |
| `npm run deploy` | 建置並部署至 Cloudflare Workers（`npm run build && wrangler deploy`） |

---

## ☁️ Cloudflare Bindings 與環境變數

### Bindings（`wrangler.jsonc`）

| Binding | 服務類型 | 用途 |
| :--- | :--- | :--- |
| `DB` | D1（`foodwho-db`） | 核心資料表（使用者、貼文、訂單、評價、聊天、Telegram 連結、流量紀錄等） |
| `CACHE` | KV | Google Places **ID-Only** 快取（`places:v2:id:*`）、Telegram Webhook 去重與 Widget 冷卻旗標 |
| `MEDIA` | R2（`foodwho-media`） | 貼文參考菜單原圖儲存（每篇上限 5 張、單張 5 MB、每人每日 30 張） |
| `NOTIFY_QUEUE` | Queue（`foodwho-notify`） | 登入信與事件通知非同步派送佇列（由同一支 Worker 消費） |
| `FEED_CHANNELS` | Durable Object（`FeedChannel`） | 截止自動結單、未認領提醒與 Outbox 補償排程（狀態真相在 D1） |
| `REALTIME` | Durable Object（`RealtimeHub`） | Hibernation WebSocket 訊號扇播（通知前端重新抓取最新資料） |
| `AI` | Workers AI | 店名／時間擷取、菜單 OCR 與自動翻譯（作為自建 AI 備援） |
| `ASSETS` | Static Assets | React SPA 靜態檔案託管 |

### Vars 與 Secrets

- **公開設定（`wrangler.jsonc` 的 `vars`）**：`APP_URL`、`ADMIN_EMAILS`、`TELEGRAM_BOT_USERNAME`、`TELEGRAM_WIDGET_MODE`（`auto` / `card` / `widget` / `off`）
- **機密金鑰（透過 `wrangler secret put` 設定，型別宣告於 `worker/secrets-env.d.ts`）**：
  - **必要**：`BETTER_AUTH_SECRET`、`BOOTSTRAP_SECRET`、`SMTP_ENC_KEY`
  - **Telegram（選配）**：`TELEGRAM_BOT_TOKEN`、`TELEGRAM_WEBHOOK_SECRET`
  - **推播與擴充（選配）**：`VAPID_PUBLIC_KEY`、`VAPID_PRIVATE_KEY`、`GOOGLE_MAPS_API_KEY`、`AI_CUSTOM_URL`、`AI_CUSTOM_MODEL`、`AI_CUSTOM_TOKEN`

---

## 🤖 Telegram Mini App 與 Bot 整合

部署完成並上傳 `TELEGRAM_BOT_TOKEN` 與 `TELEGRAM_WEBHOOK_SECRET` 後，呼叫 Telegram Bot API 完成綁定：

```bash
# 1. 設定 Webhook（請填入與 wrangler secret 相同的 secret_token）
curl -X POST "https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/setWebhook" \
  -H 'content-type: application/json' \
  -d '{
    "url": "https://foodwho.shareby.cc/api/telegram/webhook",
    "secret_token": "<YOUR_TELEGRAM_WEBHOOK_SECRET>",
    "allowed_updates": ["message","callback_query","inline_query","chosen_inline_result","widget_query","shared_widget_query"]
  }'

# 2. 設定私訊與群組指令選單
curl -X POST "https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/setMyCommands" \
  -H 'content-type: application/json' \
  -d '{"commands":[{"command":"feed","description":"查看目前開放中的順路團與求代買"},{"command":"orders","description":"檢視進行中訂單的即時互動卡片"},{"command":"start","description":"開啟 Foodwho 導覽與 Mini App 選單"},{"command":"help","description":"使用說明與群組分享方式"}]}'

curl -X POST "https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/setMyCommands" \
  -H 'content-type: application/json' \
  -d '{"scope":{"type":"all_group_chats"},"commands":[{"command":"feed","description":"列出目前開放中的順路團與求代買"},{"command":"orders","description":"將我的進行中訂單即時卡片送到私訊"},{"command":"help","description":"群組揪團與卡片分享說明"}]}'

# 3. 設定左下角 Mini App 快捷選單按鈕
curl -X POST "https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/setChatMenuButton" \
  -H 'content-type: application/json' \
  -d '{"menu_button":{"type":"web_app","text":"開啟 Foodwho","web_app":{"url":"https://foodwho.shareby.cc"}}}'
```

---

## 📋 上線維運 Runbook

### 例行部署順序（重要）

> ⚠️ **先套用資料庫遷移，再部署新版 Worker**：所有新增 migration 皆採 expand-first 向下相容設計，務必遵守以下順序。

```bash
npm run db:apply:remote   # 1. 先套用遠端 D1 migrations
npm run deploy            # 2. 建置並部署 Worker + Static Assets
curl -sS https://foodwho.shareby.cc/api/health   # 3. 驗證所有 bindings、D1 與 Telegram 狀態
```

### 首次建置全新環境順序

1. 建立 Cloudflare 資源並將 ID 填入 `wrangler.jsonc`：D1（`foodwho-db`）、KV（`CACHE`）、R2（`foodwho-media`）、Queue（`foodwho-notify`）。
2. 透過 `wrangler secret put` 上傳 `BETTER_AUTH_SECRET`、`BOOTSTRAP_SECRET`、`SMTP_ENC_KEY`（及選配之 Telegram / VAPID / AI / Google Maps secrets）。
3. **建置 Better Auth 資料表（全新資料庫必先執行）**：因 `0005` 重建帶 `REFERENCES user` 外部索引鍵的 `posts` 表，須先部署一次並執行 auth-migrate，再套用 migrations：
   ```bash
   curl -X POST -H "x-bootstrap-key: <BOOTSTRAP_SECRET>" \
     https://foodwho.shareby.cc/api/_bootstrap/auth-migrate
   npm run db:apply:remote
   npm run db:seed:remote
   ```
4. **首次管理員登入（尚未設定發信前）**：
   ```bash
   curl "https://foodwho.shareby.cc/api/_bootstrap/magic-link?email=you@example.edu&key=<BOOTSTRAP_SECRET>"
   ```
   開啟回傳網址即可登入，接著前往 `/settings` 完成發信設定。

### 關鍵設定與設計慣例

- **管理員權限（Fail-Closed）**：以 `ADMIN_EMAILS`（逗號分隔、大小寫不敏感）為唯一判斷來源；未設定或留空則無任何人具備管理權限。
- **寄信機制（Resend HTTPS API）**：於 `/settings` 設定；Host **必須為 `smtp.resend.com`**，密碼欄填入 Resend API Key（以 `SMTP_ENC_KEY` AES-GCM 加密存於 D1），系統會直接走 `https://api.resend.com/emails`（不走 SMTP socket）。
- **學校成員批次補建**：`@ncnu.edu.tw`（含 `mail.`／`mail1.` 子網域）會自動認證；既有帳號補建可由管理員呼叫 `POST /api/schools/admin/school-members/backfill`（冪等）。
- **Google Places 保存規範**：僅請求並保存 `place_id`（ID-Only），地圖連結於顯示時由 `place_id` ＋自有店名動態生成，不持久化 Google 回應中的地址／營業狀態等內容。
- **歷史 Migration 說明（`0004`–`0007`）**：`0004` 已標記為 no-op（保留檔名供 `D1_migrations` 對齊），實際重建位於 `0005`（單一交易 `PRAGMA defer_foreign_keys`）。極舊的本地資料庫若需對齊，可先執行 `scripts/legacy-0004-realign.sql`，演進驗證腳本見 `scripts/verify-migrations.sh`。

---

## 🔍 流量追蹤與除錯紀錄

系統內建雙寫觀測架構（`migrations/0027_request_logs.sql` ＋ `worker/observability/logger.ts`），在不增加 API 回應延遲的前提下提供完整除錯能力：

- **即時結構化紀錄**：同步輸出結構化 JSON 至 Cloudflare Workers Observability（支援 `wrangler tail` 與 Cloudflare Dashboard 欄位查詢）。
- **管理後台即時儀表板**：管理員登入後前往 **`/admin` →「流量與除錯紀錄」**，可即時檢視：
  - 24 小時流量總覽、錯誤／警告數、P50／P95 延遲、流量來源分佈（`web` / `telegram_miniapp` / `telegram_bot` / `queue`）、主要錯誤路徑與最慢路徑。
  - 依層級／分類／來源／慢請求／關鍵字篩選，並支援 5 秒自動更新與 `.jsonl` 下載匯出。
  - 點選任一 `x-request-id` 可展開該請求的端到端完整時間軸（串聯 HTTP、Telegram Webhook、Queue 與前端 `POST /api/client-logs` 錯誤回報）。
- **隱私保護**：自動遮罩 `token`、`otp`、`password`、`initData`、`authorization` 等敏感欄位為 `[redacted]`，IP 僅存 16 碼 SHA-256 雜湊，且 D1 紀錄採 14 天滾動自動清理。
