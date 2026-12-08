# Foodwho

校園午餐代買媒合（以學校為單位，第一所：國立暨南國際大學；保留開放市場與舊實驗室標籤 104 / 107 / 106 / MOLi）。**已上線：<https://foodwho.shareby.cc>**（舊網址 `foodwho.bs10081.workers.dev` 自動 301/308 跳轉）

Stack: React + Vite + `@cloudflare/vite-plugin`（SPA = Static Assets）· 單一 Worker（Hono）· D1 · KV · Queues · Durable Objects（alarms）· Workers AI。本地開發即使用真實 Workers runtime（Miniflare），deploy 只差 binding id。

## 上線運作（Production runbook）

- **第一次登入**（尚未設定 SMTP 前）：
  `curl "https://foodwho.shareby.cc/api/_bootstrap/magic-link?email=you@example.edu&key=$(cut -d= -f2 .bootstrap-prod-secret)"`
  → 開網址即登入。設定好 SMTP 後，一般使用者直接從 /login 收連結信。
- **設定寄信**：登入後開 /settings（**fail-closed**：`ADMIN_EMAILS` 未設定＝沒有人是 admin，管理功能不可用；設定逗號分隔名單後只有名單内的人可用）。**目前仅支援 Resend（HTTPS API，非泛用 SMTP）**：Host 填 `smtp.resend.com`，密碼欄＝Resend API key（以 AES-GCM 加密存 D1，金鑰＝secret `SMTP_ENC_KEY`）；port／隱式 TLS／username 為保留欄位，此路徑不使用；其他 Host 會明確報錯。有連通性測試按鈕。
- **學校成員（R3）**：`@ncnu.edu.tw`（含 `mail.`／`mail1.` 子網域）郵件在註冊／登入時自動驗證為成員；其他網域仍可註冊但為訪客（發文進開放市場）。既有帳號批量補建：admin 打 `POST /api/schools/admin/school-members/backfill`（冪等）。
- **加 Google Maps enrichment**（選配）：`wrangler secret put GOOGLE_MAPS_API_KEY`。沒設定时店名擷取照常，只是沒有地圖卡。
- **改代買提醒時間**：feed 發文表單的截止時間就是 DO alarm 的觸發時間（cutoff 到 → 自動結單＋通知所有 +1 與作者；request 到時間無人認領 → 通知作者）。
- 部署：`npm run deploy`；遠端遷移：`npm run db:apply:remote`；線上日誌：`wrangler tail`。
- 成本：目前規模全程 Free Plan（$0）。

## 常用指令

| 指令 | 說明 |
|---|---|
| `npm run dev -- --port 5199` | 本地開發（vite + workerd）。`.dev.vars` 的 `APP_URL` 必須與 dev URL 一致（本 repo 慣用 5199 避開其他專案佔用 5173）。Local Explorer：`http://localhost:<port>/cdn-cgi/local/explorer/api` |
| `npm test` | 在 Workers runtime 內跑 vitest（`@cloudflare/vitest-plugin`） |
| `npm run lint:zhtw` | 文字閘門（zhtw-mcp）：zh-TW 文案＋郵件模板，只擋新問題（基線在 `scripts/zhtw-baseline.txt`） |
| `npm run db:new -- <title>` | 產生一個 D1 migration（`migrations/`） |
| `npm run db:apply:local` / `:remote` | 套用 migrations（本地 / 線上） |
| `npm run cf-typegen` | 重新生成 `worker-configuration.d.ts`（改動 `wrangler.jsonc` 後必跑） |
| `npm run deploy` | build + `wrangler deploy` |

## 首次部署流程（已執行；重覆執行冪等）

1. 建資源並把 id 填進 `wrangler.jsonc`（已完成）：
   `wrangler d1 create foodwho-db` / `wrangler kv namespace create CACHE` / `wrangler queues create foodwho-notify`
2. Secrets：`BETTER_AUTH_SECRET`、`BOOTSTRAP_SECRET`（值存本機 `.bootstrap-prod-secret`，已 gitignore）、`SMTP_ENC_KEY` 皆已 `wrangler secret put`；選配 `GOOGLE_MAPS_API_KEY`、`AI_CUSTOM_URL/MODEL/TOKEN`（接自己的本地 AI）。型別由 `worker/secrets-env.d.ts` 宣告（declaration merging），`APP_URL`/`ADMIN_EMAILS` 為 vars。
3. 遷移與種子：`npm run db:apply:remote`、`npm run db:seed:remote`（lab 名單＋學校目錄（暨大），冪等）。
4. 建 better-auth 表：`curl -X POST -H "x-bootstrap-key: $(cut -d= -f2 .bootstrap-prod-secret)" https://foodwho.shareby.cc/api/_bootstrap/auth-migrate`。
   **注意（全新資料庫必須照這個順序）**：0005 會重建帶 `REFERENCES user` 的 posts 表，D1 要求 FK 父表存在，所以要**先跑 auth-migrate（上列 curl）再 `db:apply`**；既有線上 DB 已有 user 表，不受影響。
5. Workers AI 免費額度（10,000 neurons/天）對內部 15–20 人綽綽有餘；超過會回 100xx 錯誤，屆時再評估升級或改用自有本地 AI（AI_CUSTOM_*）。

### Migration 演進（2026-10-27 修正輪）

- `0004` 已被 **SUPERSEDED 為 no-op**（原版在有子列的 posts 上會 FK 失敗、且破壞性 rename 了 `stores.map_meta`）。真正的變更在 `0005`（同一交易內 `PRAGMA defer_foreign_keys` 重建 posts，保留原 FK/CHECK/index）、`0006`（持久通知 outbox）與 `0007`（outbox 退避／dead 欄位＋寄信 claim lease）。**不要改 0004 的檔名**：已套過原 0004 的資料庫在 `D1_migrations` 記的是這個名字。
- **Schema／部署順序規則（重要）**：新程式依賴 `notify_outbox`（0006）與 claim／退避欄位（0007）——join 寫 outbox、DO 截止處理都用到，**缺 0006 時 join 會 500、截止 batch 會整个 rollback**。因此順序是：**先 `db:apply`（0004–0007）再 deploy 新 Worker**。反向相容：舊版 Worker 只讀 `map_meta` 等保留欄位，可以在新 schema 上繼續跑；程式退回舊版不需要動 schema。
- 本地在修正輪之前套過原 0004 的開發資料庫，先跑一次 `npx wrangler d1 execute foodwho-db --local --file=scripts/legacy-0004-realign.sql`，再 `npm run db:apply:local`。兩條演進線（全新線／原 0004 線）收斂到同一 schema 的證明腳本：`scripts/verify-migrations.sh`（用真正的 wrangler 執行器＋含 FK 子列的 fixture；全部在暫存副本上操作，成功或失敗都不會動到專案工作樹）。

## Bindings（`wrangler.jsonc`）

| Binding | 服務 | 用途 |
|---|---|---|
| `DB` | D1 `foodwho-db` | 系統記錄（users / posts / claims / …） |
| `CACHE` | KV | Google Places **name→place_id 對照＋負查詢**的快取（ID 本身無保存限制；只存 ID，不存回應內容。可重建） |
| `AI` | Workers AI | 店名擷取、post 結構化、翻譯（都帶 provider 切換） |
| `NOTIFY_QUEUE` | Queue `foodwho-notify` | 通知 fan-out／寄信（consumer 是同一支 Worker） |
| `FEED_CHANNELS` | DO `FeedChannel`（per-lab） | 截止/未認領提醒的 durable alarm 排程器（狀態真相在 D1） |

## 慣例

- 後端程式放 `worker/`，測試放 `tests/`（跑在 workerd 內，可直接用 binding）。
- `GET /api/health` 會回報所有 binding 是否接上＋D1 可讀，部署後先打它。
- 状态持久化在 `.wrangler/state`（已 gitignore）；`npm run db:apply:local` 後才有表。
