# Foodwho

實驗室（104 / 107 / 106 / MOLi）之間的午餐代買媒合。**已上線：<https://foodwho.bs10081.workers.dev>**

Stack: React + Vite + `@cloudflare/vite-plugin`（SPA = Static Assets）· 單一 Worker（Hono）· D1 · KV · Queues · Durable Objects（alarms）· Workers AI。本地開發即使用真實 Workers runtime（Miniflare），deploy 只差 binding id。

## 上線運作（Production runbook）

- **第一次登入**（尚未設定 SMTP 前）：
  `curl "https://foodwho.bs10081.workers.dev/api/_bootstrap/magic-link?email=you@example.edu&key=$(cut -d= -f2 .bootstrap-prod-secret)"`
  → 開網址即登入。設定好 SMTP 後，一般使用者直接從 /login 收連結信。
- **設定 SMTP**：登入後開 /settings（**fail-closed**：`ADMIN_EMAILS` 未設定＝沒有人是 admin，管理功能不可用；設定逗號分隔名單後只有名單内的人可用）。Host/Port/username/From 存 D1，密碼以 AES-GCM 加密（金鑰＝secret `SMTP_ENC_KEY`），有連通性測試按鈕。
- **加 Google Maps enrichment**（選配）：`wrangler secret put GOOGLE_MAPS_API_KEY`。沒設定时店名擷取照常，只是沒有地圖卡。
- **改代買提醒時間**：feed 發文表單的截止時間就是 DO alarm 的觸發時間（cutoff 到 → 自動結單＋通知所有 +1 與作者；request 到時間無人認領 → 通知作者）。
- 部署：`npm run deploy`；遠端遷移：`npm run db:apply:remote`；線上日誌：`wrangler tail`。
- 成本：目前規模全程 Free Plan（$0）。

## 常用指令

| 指令 | 說明 |
|---|---|
| `npm run dev -- --port 5199` | 本地開發（vite + workerd）。`.dev.vars` 的 `APP_URL` 必須與 dev URL 一致（本 repo 慣用 5199 避開其他專案佔用 5173）。Local Explorer：`http://localhost:<port>/cdn-cgi/local/explorer/api` |
| `npm test` | 在 Workers runtime 內跑 vitest（`@cloudflare/vitest-plugin`） |
| `npm run db:new -- <title>` | 產生一個 D1 migration（`migrations/`） |
| `npm run db:apply:local` / `:remote` | 套用 migrations（本地 / 線上） |
| `npm run cf-typegen` | 重新生成 `worker-configuration.d.ts`（改動 `wrangler.jsonc` 後必跑） |
| `npm run deploy` | build + `wrangler deploy` |

## 首次部署流程（已執行；重覆執行冪等）

1. 建資源並把 id 填進 `wrangler.jsonc`（已完成）：
   `wrangler d1 create foodwho-db` / `wrangler kv namespace create CACHE` / `wrangler queues create foodwho-notify`
2. Secrets：`BETTER_AUTH_SECRET`、`BOOTSTRAP_SECRET`（值存本機 `.bootstrap-prod-secret`，已 gitignore）、`SMTP_ENC_KEY` 皆已 `wrangler secret put`；選配 `GOOGLE_MAPS_API_KEY`、`AI_CUSTOM_URL/MODEL/TOKEN`（接自己的本地 AI）。型別由 `worker/secrets-env.d.ts` 宣告（declaration merging），`APP_URL`/`ADMIN_EMAILS` 為 vars。
3. 遷移與種子：`npm run db:apply:remote`（已套用）、`npm run db:seed:remote`（lab 名單，冪等）。
4. 建 better-auth 表：`curl -X POST -H "x-bootstrap-key: $(cut -d= -f2 .bootstrap-prod-secret)" https://foodwho.bs10081.workers.dev/api/_bootstrap/auth-migrate`（已執行）。
5. Workers AI 免費額度（10,000 neurons/天）對內部 15–20 人綽綽有餘；超過會回 100xx 錯誤，屆時再評估升級或改用自有本地 AI（AI_CUSTOM_*）。

## Bindings（`wrangler.jsonc`）

| Binding | 服務 | 用途 |
|---|---|---|
| `DB` | D1 `foodwho-db` | 系統記錄（users / posts / claims / …） |
| `CACHE` | KV | Google Places 顯示欄位的短效快取（成功 30 天／失敗 1 天 TTL，可重建；店名 alias 在 D1 `stores.aliases`，不在 KV） |
| `AI` | Workers AI | 店名擷取、post 結構化、翻譯（都帶 provider 切換） |
| `NOTIFY_QUEUE` | Queue `foodwho-notify` | 通知 fan-out／寄信（consumer 是同一支 Worker） |
| `FEED_CHANNELS` | DO `FeedChannel`（per-lab） | 截止/未認領提醒的 durable alarm 排程器（狀態真相在 D1） |

## 慣例

- 後端程式放 `worker/`，測試放 `tests/`（跑在 workerd 內，可直接用 binding）。
- `GET /api/health` 會回報所有 binding 是否接上＋D1 可讀，部署後先打它。
- 状态持久化在 `.wrangler/state`（已 gitignore）；`npm run db:apply:local` 後才有表。
