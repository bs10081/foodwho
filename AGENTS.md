# Foodwho

實驗室午餐代買媒合：React SPA（Static Assets）＋ 單一 Cloudflare Worker（Hono）。上線與部署 runbook 見 `README.md`；此檔只列 agent 容易踩錯的慣例。

## 結構邊界

- `worker/` 後端：入口 `worker/index.ts`（fetch + queue handler）→ `worker/app.ts`（Hono，掛所有 `/api/*` 路由於 `worker/routes/`）。
- `src/` 前端 SPA：`src/main.tsx` → `src/routes.tsx`；API 一律走 `src/lib/api.ts`（`credentials: 'include'`）。
- `tests/` 測試跑在真實 workerd 內（`@cloudflare/vitest-plugin`），可直接用 binding。
- `run_worker_first: ["/api/*"]`：`/api/*` 以外的 path 由 SPA assets 處理。

## 指令

- 開發：`npm run dev -- --port 5199`。本 repo 慣用 5199（避開 5173），且 `.dev.vars` 的 `APP_URL` 必須與 dev URL 一致。
- 測試：`npm test`；單檔 `npx vitest run tests/posts.test.ts`。
- Lint 是 **oxlint**（`npm run lint`），不是 eslint。型別檢查沒有獨立 script，`npm run build` 內含 `tsc -b`。
- 改了 `wrangler.jsonc` 的 bindings 後**必跑** `npm run cf-typegen`（重新生成 `worker-configuration.d.ts`）。
- D1：`npm run db:new -- <title>` 產生 migration；本地開發前需 `npm run db:apply:local`（狀態在 `.wrangler/state`，才有表）；`db:apply:remote`／`db:seed:remote` 用於線上。

## 環境變數／Secrets

- Secrets（`BETTER_AUTH_SECRET`、`BOOTSTRAP_SECRET`、`SMTP_ENC_KEY` 等）**不是** wrangler vars，型別由 `worker/secrets-env.d.ts` 以 declaration merging 補進 `Env`；新增 secret 改這裡，不要放 `wrangler.jsonc` 的 `vars`。
- 本地 dev 需 `.dev.vars`（copy 自 `.dev.vars.example`）。

## 測試慣例（重要）

- 每個測試檔的 D1 是全新的：需自己 `import sql from '../migrations/000X_*.sql?raw'` 並在 `beforeAll` 逐條執行（見 `tests/posts.test.ts`），再 `POST /api/_bootstrap/auth-migrate`（header `x-bootstrap-key: env.BOOTSTRAP_SECRET`）建立 better-auth 的表，才跑得動登入。
- 登入用 magic-link 流程：`/api/auth/sign-in/magic-link` 後從 D1 `verification` 表取 token 再 verify（複製既有 `login()` helper 的寫法）。
- 業務限流：**同一作者 2 分鐘只能發一篇貼文**（`POST_RATE_LIMIT_MS`，429）。連續建文的測試要 backdate `posts.created_at` 或清 limit，否則會意外 429。

## 執行流 gotchas

- Magic-link 與通知郵件不直接寄：經 `NOTIFY_QUEUE` 送給**同一支 Worker** 的 `queue()` handler（job 形狀是 `worker/index.ts` 的 `QueueJob` union）。join 通知也走同一條 Queue（可重試），冪等靠 `notifications.dedupe_key`，不要在 route 裡直接呼叫 `processNotification`。
- 截止／未認領提醒由 Durable Object `FeedChannel`（per-lab）的 alarm 排程，**狀態真相在 D1**，DO 只做排程器。過期終態統一由 DO 寫入：offer→`closed`、未認領 request→`expired`（兩邊都是帶 `status='open'` 條件的條件式 UPDATE，輸給 `/claim` 就不覆寫、不重複通知）。
- Google Places（New）保存規則：field mask 一律帶 `places.` 前綴且必須請求 `places.id`；**只有 place ID 可無限保存**（D1 `stores.place_id`），其餘顯示欄位是可刷新的顯示快取（`map_meta_json`＋`map_meta_at` 時間戳，KV 成功 30 天／失敗 1 天 TTL）。不要把整個 Places 回應當成可永久保存的資料，也不要假設所有欄位都能存 30 天。
- Admin 權限：**fail closed**。`worker/auth/session.ts` 的 `isAdminEmail()` 是唯一判斷來源（`ADMIN_EMAILS` 逗號分隔、大小寫不敏感；空白／未設定＝沒有人是 admin）。`GET /api/me` 會回同一個 `isAdmin` 旗標，前端據此隱藏 admin-only 選項（例如建立實驗室），後端仍一律 403 守門。
- 部署後先打 `GET /api/health`，會回報所有 binding 是否接上＋D1 可讀。

## 程式碼慣例

- import 一定要寫 `.ts`/`.tsx` 副檔名（`allowImportingTsExtensions` + `verbatimModuleSyntax`）；`erasableSyntaxOnly` 表示不可用 enum／namespace。
- SQL schema 變更走 `migrations/`（wrangler D1 migrations），不要直接改既有 SQL 檔。
