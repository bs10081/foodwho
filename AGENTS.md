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

- 每個測試檔的 D1 是全新的：用 `tests/helpers/schema.ts` 的 `applyAppSchema()`（套用 `migrations/000X_*.sql?raw`；**0005 必須經 `env.DB.batch` 以單一交易套用**，因為它用 `PRAGMA defer_foreign_keys` 保護有子列的 posts 重建），再 `POST /api/_bootstrap/auth-migrate`（header `x-bootstrap-key: env.BOOTSTRAP_SECRET`）建立 better-auth 的表，才跑得動登入。
- 登入用 magic-link 流程：`/api/auth/sign-in/magic-link` 後從 D1 `verification` 表取 token 再 verify（複製既有 `login()` helper 的寫法）。
- 業務限流：**同一作者 2 分鐘只能發一篇貼文**（`POST_RATE_LIMIT_MS`，429）。連續建文的測試要 backdate `posts.created_at` 或清 limit，否則會意外 429。

## 執行流 gotchas

- Magic-link 與通知郵件不直接寄：經 `NOTIFY_QUEUE` 送給**同一支 Worker** 的 `queue()` handler（job 形狀是 `worker/index.ts` 的 `QueueJob` union）。join 通知也走同一條 Queue，冪等靠 `notifications.dedupe_key`，不要在 route 裡直接呼叫 `processNotification`。**寄信传输（A′ 2026-10-27）：只用 Resend HTTPS API（`fetch` → `https://api.resend.com/emails`），不走 SMTP**——workerd 的 node:net 對 CNAME 鏈 SMTP 主機實證失敗，nodemailer 與 cloudflare:sockets 實證不相容（三個線上版本試過）。`smtp.host` 必須恰為 `smtp.resend.com`，`smtp.password`（加密值）就是 API key 當 Bearer；`smtp.port/secure/username` 是保留欄位此路徑不使用；其他 host 明確 `EmailTransportUnsupportedError`（不靜默成功）。失敗分類：**429/5xx/網路/逾時/409-concurrent/2xx-無-id = 暫時性**（throw→consumer retry）；**401/403/400/409-invalid/422、key 缺或不可解密 = 永久**（`EmailPermanentError`：magic_link 分類 log＋ack；notification job 把 outbox 標 `dead`＋安全原因，**不標 delivered 不重試**）；**SMTP 未設定**仍是原有 `EmailNotConfiguredError` 分類 ack。只記 provider 狀態/錯誤 `name`/2xx 的 `id`，**不記 response body**。冪等：notification 信帶 `notif/<row-id>`、magic-link 信帶 `magic-link/<token>` 的 `Idempotency-Key`（Resend 24h 去重，重試重播不會重寄）；**仍不宣稱 exactly-once**（24h 窗口外或不同 key 的崩潰重來仍可能重寄）。重試由 `email_sent_at`＋claim lease 保证站内不並發。
- 所有排程/關聯通知都先寫**持久 outbox**（`worker/notify/outbox.ts`＋`migrations/0006`）：狀態轉換與 outbox 列在**同一個 `env.DB.batch`** 內提交（用條件式 INSERT-SELECT，條件式 UPDATE 輸了就不產生 job），queue 失敗由 `FeedChannel` 的 drain 重送，consumer 完成後才標 `delivered_at`。不要用「只加 log」取代可靠派送。
- outbox 重送是**有界的**（0007）：`attempts` 就是總投遞預算（**只算 enqueue 次數，不论 consumer 成敗**），`sendOutboxJob` 投遞前先檢查預算——送成功但 consumer 永不完成的列也會在 `OUTBOX_MAX_ATTEMPTS` 後標 `dead_at`（附 `last_error`），drain 與 alarm 都不再送；失敗之間用 `next_attempt_at` 指數退避。outbox 只在超過 Queue 自身重試週期後才 re-enqueue，避免兩層同時跑同一 job。**寄信另有 claim lease**（0007 `email_claim_token`/`email_claimed_at`）：寄之前必須用條件式 UPDATE 抢到 token，成功/失敗都只能用自己的 token 更新；**搶不到他人有效 lease 時 consumer 不得標 delivered／ack，改走 `retry({delaySeconds})`（`ClaimBusyError`），否則持有者失敗會永久漏信；但 `email_sent_at` 已設定的冪等重送屬完成，可 ack**。**SMTP 沒有 provider idempotency，寄成功後記錄前崩潰的窗口可能重寄，exactly-once 不成立，保證是「不並發、至少一次」**。
- 新程式依賴 0006/0007 的表與欄位：**先 `db:apply`（0004–0007）再 deploy 新 Worker**；舊版 Worker 可在新 schema 上跑（反向相容）。SMTP 未設定期間的信件**永久略過**（補設定後只寄新事件），這是既定行為，不是 bug。
- 截止／未認領提醒由 Durable Object `FeedChannel`（per-lab）的 alarm 排程，**狀態真相在 D1**，DO 只做排程器與 outbox 復送者。過期終態統一由 DO 寫入：offer→`closed`、未認領 request→`expired`（兩邊都是帶 `status='open'` 條件的條件式 UPDATE——cancelled 不會被覆寫；輸給 `/claim` 就不覆寫、不重複通知）。
- **D1 預設就會強制 FK**（官方：https://developers.cloudflare.com/d1/sql-api/foreign-keys/）。「D1 不強制 FK」是錯誤說法（2026-10-27 更正）。因此涉及被引用表重建的 migration 必須在同一交易 batch 內用 `PRAGMA defer_foreign_keys`（見 0005 與 `scripts/verify-migrations.sh` 的兩條演進線 proof）；測試裡逐條 `prepare().run()` 不共享 PRAGMA 範圍，要用 `env.DB.batch`。
- Google Places（New）保存規則：請求採 **ID-Only**（field mask 只請求 `places.id`）；**只有 place ID 可無限保存**（D1 `stores.place_id`），名稱/地址/URI/營業狀態等其他回應資料**不再新增到 KV 或 D1**（30 天是 lat/lng 的快取規定，不是通用保存許可）。KV 只在新 namespace `places:v2:id:<name>` 存 place_id 與負查詢；舊 `places:<name>` 條目**不讀、不寫、不刪**（覆寫舊 key 等於未批准刪資料），由原 TTL 自然過期；地圖連結由 `worker/ai/mapslink.ts` 在顯示時用 place ID＋自有店名生成（官方 Maps URL `query`＋`query_place_id` 表單）。D1 `map_meta`/KV 的歷史值**只停讀寫、未刪**，清除屬刪資料需君批准；不得宣稱歷史保存已全合規。
- Admin 權限：**fail closed**。`worker/auth/session.ts` 的 `isAdminEmail()` 是唯一判斷來源（`ADMIN_EMAILS` 逗號分隔、大小寫不敏感；空白／未設定＝沒有人是 admin）。`GET /api/me` 會回同一個 `isAdmin` 旗標，前端據此隱藏 admin-only 選項（例如建立實驗室），後端仍一律 403 守門。
- 部署後先打 `GET /api/health`，會回報所有 binding 是否接上＋D1 可讀。

## 程式碼慣例

- import 一定要寫 `.ts`/`.tsx` 副檔名（`allowImportingTsExtensions` + `verbatimModuleSyntax`）；`erasableSyntaxOnly` 表示不可用 enum／namespace。
- SQL schema 變更走 `migrations/`（wrangler D1 migrations），不要直接改既有 SQL 檔。**唯一例外**：已被套用过但設計有錯的 migration，可把它改成 no-op 並以新 migration 收斂（如 `0004`→SUPERSEDED、`0005` 承接），因為已套用的資料庫在 `D1_migrations` 記的是檔名；舊線資料庫需要一次性 realign 時寫成 `scripts/*.sql` 並用 `scripts/verify-migrations.sh` 證明兩條演進線收敛到同一 schema。檔案慣例：結尾必須有 `;`（wrangler 會在最後一個陳述後串上 d1_migrations 的記錄 INSERT），註解內不可出現 `;`（測試 harness 以 `;` 切字句）。涉及 `user` 表 FK 的 DML（如 0005 重建 posts）必須在 auth-migrate 之後套用（見 README 首次部署順序）。
