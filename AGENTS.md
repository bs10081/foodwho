# Foodwho

實驗室午餐代買媒合：React SPA（Static Assets）＋ 單一 Cloudflare Worker（Hono）。上線與部署 runbook 見 `README.md`；此檔只列 agent 容易踩錯的慣例。

## 結構邊界

- `worker/` 後端：入口 `worker/index.ts`（fetch + queue handler）→ `worker/app.ts`（Hono，掛所有 `/api/*` 路由於 `worker/routes/`）。訂單狀態機在 `worker/orders/core.ts`，同時被 `routes/posts.ts`（join/leave/claim/close）與 `routes/orders.ts`（my-orders timeline）使用——改狀態邏輯兩邊都要顧。
- `src/` 前端 SPA：`src/main.tsx` → `src/routes.tsx`；API 一律走 `src/lib/api.ts`（`credentials: 'include'`）。
- `tests/` 測試跑在真實 workerd 內（`@cloudflare/vitest-plugin`），可直接用 binding。
- `run_worker_first: ["/api/*"]`：`/api/*` 以外的 path 由 SPA assets 處理。

## 指令

- 開發：`npm run dev -- --port 5199`。本 repo 慣用 5199（避開 5173），且 `.dev.vars` 的 `APP_URL` 必須與 dev URL 一致。
- 測試：`npm test`；單檔 `npx vitest run tests/posts.test.ts`。
- Lint 是 **oxlint**（`npm run lint`），不是 eslint。型別檢查沒有獨立 script，`npm run build` 內含 `tsc -b`。
- 改了 `wrangler.jsonc` 的 bindings 後**必跑** `npm run cf-typegen`（重新生成 `worker-configuration.d.ts`）。
- D1：`npm run db:new -- <title>` 產生 migration；本地開發前需 `npm run db:apply:local`（狀態在 `.wrangler/state`，才有表）；`db:apply:remote`／`db:seed:remote` 用於線上。
- 文字閘門：`npm run lint:zhtw`（`scripts/lint-zhtw.sh`，zhtw-mcp CLI）。**所有新增／修改的 zh-TW 文案（locale、郵件模板、條款）提交前必跑**；errors／新 warnings 會失敗，已知問題收在 `scripts/zhtw-baseline.txt`（確認現況後才用 `--update-baseline` 重產）。假陽性（如「一次性連結」被建議改「拋棄式」）留基線，不要改壞既有用詞。

## 文字閘門（zhtw-mcp）

- 工具：`~/.local/bin/zhtw-mcp`（MCP server＋CLI 雙模式）。agent 可用 MCP 工具 `zhtw`（UI 字串用 `relaxed: true`＋`content_type: "json"`；郵件文案用 `plain`/`markdown`）。
- 腳本：`scripts/lint-zhtw.sh` 掃 `src/i18n/locales/zh-TW/*.ts`＋`worker/notify/templates.ts`＋`worker/email/send.ts`；`--max-errors 0 --max-warnings 0`＋baseline 只擋新問題。
- 流程：新文案先過 zhtw-mcp 再進程式碼；每完成一個階段的 UI 文案，對改動的檔案跑一次；zh-TW 的每個 key 都要有 en 對應。
- 詞彙表（從现有 i18n 歸納的既定用詞，新文案沿用）：委託、揪團、順路團、跑腿費、跑腿者、買家、取貨點、結單、結清、貼文、平台、代買、居中媒介。避免中國用語（模組非模塊、使用者非用戶、電腦非計算機、檔案非文檔、機率非幾率、透過非通過）。

## 環境變數／Secrets

- Secrets（`BETTER_AUTH_SECRET`、`BOOTSTRAP_SECRET`、`SMTP_ENC_KEY` 等）**不是** wrangler vars，型別由 `worker/secrets-env.d.ts` 以 declaration merging 補進 `Env`；新增 secret 改這裡，不要放 `wrangler.jsonc` 的 `vars`。
- 本地 dev 需 `.dev.vars`（copy 自 `.dev.vars.example`）。

## 測試慣例（重要）

- 每個測試檔的 D1 是全新的：用 `tests/helpers/schema.ts` 的 `applyAppSchema()`（套 `migrations/0001–0011`；helper 已內含 0004 與 0005 之間的 `POST /api/_bootstrap/auth-migrate`，**不要自己重排順序**；**0005、0008（posts 重建，`PRAGMA defer_foreign_keys` 只在單一交易內有效）與 0010（backfill）經 `execBatch` 以單一交易套用**）。新增 migration 要同步加進 `schema.ts`，重建posts類檔用 `execBatch`、一般 DDL/DML 用 `execSql`。
- 登入用 magic-link 流程：`/api/auth/sign-in/magic-link` 後從 D1 `verification` 表取 token 再 verify（複製既有 `login()` helper 的寫法）。
- 業務限流：**同一作者 2 分鐘只能發一篇貼文**（`POST_RATE_LIMIT_MS`，429），且每帳號最多 5 篇進行中貼文（`MAX_ACTIVE_POSTS_PER_USER`）、fee 上限 500（`MAX_FEE_OFFERED`）。連續建文的測試要 backdate `posts.created_at` 或清 limit，否則會意外 429。magic-link 另有配額（`worker/auth/magic-rate-limit.ts`：每 email 5/hr、每 IP 10/hr、全域 80/day，計數在 D1 `rate_limit_bucket`、主體只存 SHA-256）——大量觸發登入信的測試要注意。

## 執行流 gotchas

- Magic-link 與通知郵件不直接寄：經 `NOTIFY_QUEUE` 送給**同一支 Worker** 的 `queue()` handler（job 形狀是 `worker/index.ts` 的 `QueueJob` union）。join 通知也走同一條 Queue，冪等靠 `notifications.dedupe_key`，不要在 route 裡直接呼叫 `processNotification`。SMTP 未設定時是 `EmailNotConfiguredError`，分類 ack（不重試）。
- **寄信只用 Resend HTTPS API**（A′ 2026-10-27，`worker/email/send.ts`：`fetch` → `https://api.resend.com/emails`），不走 SMTP——workerd 的 node:net 對 CNAME 鏈 SMTP 主機實證失敗，nodemailer／cloudflare:sockets 亦不相容（`nodemailer` 雖還在 package.json 但**未使用，別拿它寄信**）。設定 host 必須恰為 `smtp.resend.com`（其他值明確 `EmailTransportUnsupportedError`，不靜默成功）；password 欄（`SMTP_ENC_KEY` AES-GCM 加密）就是 API key 當 Bearer；port/secure/username 是保留欄位不使用。失敗分類：**429/5xx/網路/逾時/409-concurrent/2xx-無-id＝暫時性**（throw→consumer retry）；**401/403/400/409-invalid/422、key 缺或不可解密＝永久**（`EmailPermanentError`：magic_link 分類 log＋ack；notification 把 outbox 標 `dead`＋安全原因，不標 delivered 不重試）。只記 provider 狀態/錯誤 name/2xx 的 id，**不記 response body**。冪等：每封信帶 `Idempotency-Key`（`notif/<row-id>`／`magic-link/<token>`，Resend 24h 去重），但**不宣稱 exactly-once**（24h 窗口外或崩潰重來仍可能重寄）；保證是「不並發、至少一次」，重試由 `email_sent_at`＋claim lease 擋住不並發。
- 所有排程/關聯通知都先寫**持久 outbox**（`worker/notify/outbox.ts`＋`migrations/0006`）：狀態轉換與 outbox 列在**同一個 `env.DB.batch`** 內提交（用條件式 INSERT-SELECT，條件式 UPDATE 輸了就不產生 job），queue 失敗由 `FeedChannel` 的 drain 重送，consumer 完成後才標 `delivered_at`。不要用「只加 log」取代可靠派送。
- outbox 重送是**有界的**（0007）：`attempts` 就是總投遞預算（**只算 enqueue 次數，不論 consumer 成敗**），`sendOutboxJob` 投遞前先檢查預算——送成功但 consumer 永不完成的列也會在 `OUTBOX_MAX_ATTEMPTS` 後標 `dead_at`（附 `last_error`），drain 與 alarm 都不再送；失敗之間用 `next_attempt_at` 指數退避。outbox 只在超過 Queue 自身重試週期後才 re-enqueue，避免兩層同時跑同一 job。**寄信另有 claim lease**（0007 `email_claim_token`/`email_claimed_at`）：寄之前必須用條件式 UPDATE 搶到 token，成功/失敗都只能用自己的 token 更新；**搶不到他人有效 lease 時 consumer 不得標 delivered／ack，改走 `retry({delaySeconds})`（`ClaimBusyError`），否則持有者失敗會永久漏信；但 `email_sent_at` 已設定的冪等重送屬完成，可 ack**。寄成功後記錄前崩潰的窗口仍可能重寄（見上條 Resend 冪等說明），exactly-once 不成立，保證是「不並發、至少一次」。
- 新程式依賴 0006–0011 的表與欄位：**先 `db:apply` 再 deploy 新 Worker**；舊版 Worker 可在新 schema 上跑（皆為 expand-first，reverse-compatible）。SMTP 未設定期間的信件**永久略過**（補設定後只寄新事件），這是既定行為，不是 bug。
- 訂單狀態機鐵律（`worker/orders/core.ts`）：每個狀態變更都是**以預期前態為條件的 conditional UPDATE**（D1 單 writer、寫入序列化，同時只有一個人 changes=1）；同一 batch 裡後續的 event／outbox 列也必須**conditional on 訂單已到達目標狀態**（batch 語句在送出前就固定，無法 branch on results，見檔註 A-1）。餐價 API 上限是 `MEAL_PRICE_MAX=10000`，DB CHECK 故意寬到 100000（backfill 不得被 CHECK 丟列）——收緊只改常數，放寬要兩邊 deliberate。
- 開放市場（0008）：`posts.lab_id` 可為 NULL；無社群的貼文由新程式排到**共享 DO channel id `open-marketplace`**（DO 掃 D1 全部到期貼文，所以只是排程、不是狀態真相）。
- 使用者偏好（`default_area`、0011 `terms_accepted_at`）放 `user_prefs`，**不放 better-auth `user` 表**（auth-owned schema 不 drift 的慣例）；`terms_accepted_at` NULL＝沒同意過，前端 `TermsGate` 下次登入會再問。
- 截止／未認領提醒由 Durable Object `FeedChannel`（per-lab）的 alarm 排程，**狀態真相在 D1**，DO 只做排程器與 outbox 復送者。過期終態統一由 DO 寫入：offer→`closed`、未認領 request→`expired`（兩邊都是帶 `status='open'` 條件的條件式 UPDATE——cancelled 不會被覆寫；輸給 `/claim` 就不覆寫、不重複通知）。
- **D1 預設就會強制 FK**（官方：https://developers.cloudflare.com/d1/sql-api/foreign-keys/）。「D1 不強制 FK」是錯誤說法（2026-10-27 更正）。因此涉及被引用表重建的 migration 必須在同一交易 batch 內用 `PRAGMA defer_foreign_keys`（見 0005 與 `scripts/verify-migrations.sh` 的兩條演進線 proof）；測試裡逐條 `prepare().run()` 不共享 PRAGMA 範圍，要用 `env.DB.batch`。
- Google Places（New）保存規則：請求採 **ID-Only**（field mask 只請求 `places.id`）；**只有 place ID 可無限保存**（D1 `stores.place_id`），名稱/地址/URI/營業狀態等其他回應資料**不再新增到 KV 或 D1**（30 天是 lat/lng 的快取規定，不是通用保存許可）。KV 只在新 namespace `places:v2:id:<name>` 存 place_id 與負查詢；舊 `places:<name>` 條目**不讀、不寫、不刪**（覆寫舊 key 等於未批准刪資料），由原 TTL 自然過期；地圖連結由 `worker/ai/mapslink.ts` 在顯示時用 place ID＋自有店名生成（官方 Maps URL `query`＋`query_place_id` 表單）。D1 `map_meta`/KV 的歷史值**只停讀寫、未刪**，清除屬刪資料需君批准；不得宣稱歷史保存已全合規。
- Admin 權限：**fail closed**。`worker/auth/session.ts` 的 `isAdminEmail()` 是唯一判斷來源（`ADMIN_EMAILS` 逗號分隔、大小寫不敏感；空白／未設定＝沒有人是 admin）。`GET /api/me` 會回同一個 `isAdmin` 旗標，前端據此隱藏 admin-only 選項（例如建立實驗室），後端仍一律 403 守門。
- 部署後先打 `GET /api/health`，會回報所有 binding 是否接上＋D1 可讀。

## R3：校園化與私人請求（2026-12-06）

- **學校模型（0012）**：`schools`（目錄，domains JSON 陣列）＋`school_members`（user↔school，source=domain/admin）＋`posts.school_id`（可 NULL＝開放市場貼文，延续 0008 語義）。**lab_id 保留不動**＝legacy community tag，不迁移、頭向後相容。
- **成員驗證**：`worker/auth/school.ts` 的 `resolveSchoolForEmail()` 比對 email 網域（大小寫不敏感、**label 對齊**——`notncnu.edu.tw` 不會誤配 `ncnu.edu.tw`）。自動驗證兩道：better-auth `user.create` hook（新註冊）＋`GET /api/me` lazy backstop（既有帳號）。seed 在 `scripts/seed.sql`（暨大 `ncnu`）。admin 可手動核發/撤銷＋backfill（`worker/routes/schools.ts`）。
- **發文 scope**：`POST /api/posts` 的 `scope`（`school`｜`open`）；`school` 需 membership（無則 403 `no_school_membership`），`open`/省略＝`school_id` NULL（省略保留舊客戶端行為）。feed `?school=<id>` 或 `?school=open`（只回 `school_id IS NULL`）。
- **私人請求（0013＋0014）設計決策**：`private_requests` 有 own lifecycle（pending→accepted/declined/cancelled/expired）；**接受後建 orders 列接入既有狀態機**（follow plan D4，君 2026-12-06 確認重建方向）。`0014` 重建 orders：`post_id` 改可 NULL＋`private_request_id`＋`source`（'post'/'private_request'），用 `PRAGMA defer_foreign_keys` 單一交易（同 0005/0008 模式，child `order_events` 不断鏈）。
- **orders 整合語義**（`worker/routes/orders.ts`＋`private-requests.ts`）：接受時建 order（`source='private_request'`、`post_id=NULL`、status='accepted'＋`created` event）。buyer/runner 映射：**ask_buy→buyer=sender、runner=target；offer_run→runner=sender、buyer=target**。`loadOrderWithPost`/`/mine` 改 LEFT JOIN posts＋private_requests，**synthesize `post_kind`/`author_id`**（ask_buy→'request'/author=buyer；offer_run→'offer'/author=runner），所以 `roleOf`/`cancelAllowed`/`isHostDecline` **零改动**可用。
- **私人請求 orders 的通知**：transition 時 **post_id=NULL 的 order 跳過 outbox**（`notify_outbox.post_id NOT NULL` 綁死 posts，不動可靠性骨幹）；order_update 是 in-app only，且 accept/decline 已各自通知雙方。order_events 時間軸仍記錄每個 transition（/mine 看得到）。
- **私人請求慣例**：rate limit 20/day/人（`rate_limit_bucket`，id `private:request:<uid>:<day>`）；duplicate 守衛（同 sender→recipient+body、pending、24h 內→409）；block 雙向過濾；**請求本身的通知直接寫 `notifications` 表**（post_id NULL，kind=`private_request`/`_accepted`/`_declined`），不走 outbox。expire 是 **lazy**（讀 inbox/sent 時把過期 pending 翻成 expired，v1 無 DO alarm）。
- **前端**：`/requests` 頁（收到/已發 tabs）；PostCard「傳請求」→ `/requests?to=<author_id>&toName=<name>&post=<id>` 預填；Profile 有入口。i18n `requests` namespace（zh-TW/en）。
- **即時更新（Phase 3）**：`RealtimeHub` DO（singleton 'hub'，Hibernation WebSocket）只扇播「有新資料」訊號（`{scope,id,reason}`），**無業務狀態**——D1 是真相，client 收到訊號後走 HTTP 重 fetch（auth/privacy 由既有路由守）。`broadcastRealtime(env,ctx,event)` fire-and-forget（失敗只 log，輪詢兜底）。接線點：private-requests（create/accept/decline/cancel）＋orders transitions＋chat（new message）。`/api/realtime` route 轉發 WebSocket upgrade 到 DO。前端 `use-realtime.ts`（指數退避重連＋重連全量 refresh），HomePage/RequestsPage 接入，45s 輪詢降為 heartbeat。
- **評價（Phase 5）**：`reviews` 表（0015），settled 訂單雙方互評（UNIQUE order_id+rater_id），score 1–5＋tags＋comment。`worker/routes/reviews.ts`：POST 需 session（僅訂單參與者、settled only）；GET reputation/user reviews **公開**（星等顯示給匿名）。前端 `OrderExtras.tsx` 評價表單嵌進 OrdersView。信譽是 read-time 聚合（campus scale 小，no denormalized table）。
- **菜單 OCR 與原圖保存（Phase 6 ＋ R4）**：`complete.ts` 的 `completeVision`——**自有本地 AI 優先**（AI_CUSTOM_URL 多模態 `image_url`），Workers AI vision（`@cf/meta/llama-3.2-11b-vision-instruct`）fallback。`POST /api/media/menu` 可將使用者壓縮後的菜單原圖存至 Cloudflare R2 `MEDIA`（bucket `foodwho-media`，每篇上限 5 張、單張 5 MB、每人每日 30 張）並同步執行 OCR，`post_menu_images` 記錄對應 `r2_key`，貼文編輯移除圖片時以 `waitUntil` 清理未再引用的舊 R2 物件；舊端點 `POST /api/ai/menu-ocr` 仍只回抽取結果不落地。
- **站內聊天（Phase 7）**：`conversations`＋`messages`（0016），**只限訂單雙方**（buyer+runner），settled/cancelled 唯讀，無全站自由私訊。`worker/routes/chat.ts`。新訊息 broadcast（scope 'message'）＋站內通知直接寫 notifications（post-bound 訂單仍走 outbox、private-request 訂單 skip，同 order_update 規則）。前端 `OrderExtras.tsx` 對話窗。
- **Web Push／PWA（Phase 4）**：`push_subscriptions`（0017）。`worker/push/send.ts` 用 **web-push 函式庫**（VAPID＋RFC8291，nodejs_compat；**named exports** `setVapidDetails`/`sendNotification`，不是 default export）。**best-effort**：無 VAPID_PUBLIC_KEY/PRIVATE_KEY secrets 時 sendPush no-op（email 仍可靠路徑）。outbox consumer 送完 email 後 best-effort 推播。PWA：`public/manifest.webmanifest`＋`public/sw.js`（push＋notificationclick）＋main.tsx 註冊。Settings `PushPanel` 開關。VAPID keys 設定：`npx web-push generate-vapid-keys` → `wrangler secret put`。
- **管理儀表板（Phase 8）**：`worker/routes/admin-stats.ts`（requireAdmin fail-closed）。前端 `src/pages/Admin.tsx`（/admin，卡片統計：users/orders/posts/outbox/reviews）。Settings 管理員連結（isAdmin gating）。

## 程式碼慣例

- import 一定要寫 `.ts`/`.tsx` 副檔名（`allowImportingTsExtensions` + `verbatimModuleSyntax`）；`erasableSyntaxOnly` 表示不可用 enum／namespace。
- SQL schema 變更走 `migrations/`（wrangler D1 migrations），不要直接改既有 SQL 檔。**唯一例外**：已被套用过但設計有錯的 migration，可把它改成 no-op 並以新 migration 收斂（如 `0004`→SUPERSEDED、`0005` 承接），因為已套用的資料庫在 `D1_migrations` 記的是檔名；舊線資料庫需要一次性 realign 時寫成 `scripts/*.sql` 並用 `scripts/verify-migrations.sh` 證明兩條演進線收敛到同一 schema。檔案慣例：結尾必須有 `;`（wrangler 會在最後一個陳述後串上 d1_migrations 的記錄 INSERT），註解內不可出現 `;`（測試 harness 以 `;` 切字句）。涉及 `user` 表 FK 的 DML（如 0005 重建 posts）必須在 auth-migrate 之後套用（見 README 首次部署順序）。

## 版本與更新紀錄規範（必守）

- **採用語義化版本（SemVer，`MAJOR.MINOR.PATCH-beta`）**，同步維護以下位置：
  1. `package.json` 的 `"version"`（目前測試期一律帶 `-beta` 尾碼）
  2. `worker/routes/health.ts` 的 `version`（讓 `GET /api/health` 與前端版本一致）
  3. `src/lib/changelog.ts` 的 `APP_VERSION`
  4. `CHANGELOG.md` 的目前版本標頭
- **升版與更新紀錄規則**：
  - **小 hotfix／樣式微調／文案修正**：**最後一碼 PATCH 仍須 `+1`**（例如 `0.8.0-beta` → `0.8.1-beta`），但**不需要**在 `RELEASES_ZH`/`RELEASES_EN` 或 `CHANGELOG.md` 新增面向使用者的更新紀錄條目。
  - **實質新功能或成批發布**：**MINOR `+1`、PATCH 歸零**（例如 `0.8.x-beta` → `0.9.0-beta`），並於 `src/lib/changelog.ts`（`RELEASES_ZH`＋`RELEASES_EN`，`stage: 'Beta'`）與 `CHANGELOG.md` 頂端新增面向使用者的白話更新說明。
- **撰寫原則**：面向一般使用者，**全程使用白話人話**（避免寫低階實作細節如 KV、DO、schema、SQL、元件名稱），並遵守上方 `zhtw-mcp` 繁體中文用語規範。
- **部署節奏**：**未經使用者明確指示，不要每次修改完就直接 `npm run deploy`**；先在本地完成修改、lint 與測試驗證並囤積變更，等使用者確認要上線時再批次部署。
