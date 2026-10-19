# Foodwho

實驗室（104 / 107 / 106 / MOLi）之間的午餐代買媒合。計畫與里程碑見 `~/.opencode/plan/foodwho-plan.md`。

Stack: React + Vite + `@cloudflare/vite-plugin`（SPA = Static Assets）· 單一 Worker（Hono）· D1 · KV · Queues · Durable Objects（alarms）· Workers AI。本地開發即使用真實 Workers runtime（Miniflare），deploy 只差 binding id。

## 常用指令

| 指令 | 說明 |
|---|---|
| `npm run dev` | 本地開發（vite + workerd；Local Explorer: `http://localhost:5173/__local/workers`） |
| `npm test` | 在 Workers runtime 內跑 vitest（`@cloudflare/vitest-plugin`） |
| `npm run db:new -- <title>` | 產生一個 D1 migration（`migrations/`） |
| `npm run db:apply:local` / `:remote` | 套用 migrations（本地 / 線上） |
| `npm run cf-typegen` | 重新生成 `worker-configuration.d.ts`（改動 `wrangler.jsonc` 後必跑） |
| `npm run deploy` | build + `wrangler deploy` |

## 第一次部署前（M7）必做

1. `wrangler d1 create foodwho-db` → 把真實 `database_id` 填進 `wrangler.jsonc`（目前是 placeholder）。
2. `wrangler kv namespace create CACHE` → 填真實 `id`。
3. `wrangler queues create foodwho-notify`。
4. Secrets：`wrangler secret put GOOGLE_MAPS_API_KEY`、SMTP 相關（M1 會補 `wrangler secret put SMTP_ENC_KEY`）。

## Bindings（`wrangler.jsonc`）

| Binding | 服務 | 用途 |
|---|---|---|
| `DB` | D1 `foodwho-db` | 系統記錄（users / posts / claims / …） |
| `CACHE` | KV | Google Places 回應、店名 alias（只放 cache 型資料） |
| `AI` | Workers AI | 店名擷取、post 結構化、翻譯（都帶 provider 切換） |
| `NOTIFY_QUEUE` | Queue `foodwho-notify` | 通知 fan-out／寄信（consumer 是同一支 Worker） |
| `FEED_CHANNELS` | DO `FeedChannel`（per-lab） | 即時 feed（M5+）、per-post alarms |

## 慣例

- 後端程式放 `worker/`，測試放 `tests/`（跑在 workerd 內，可直接用 binding）。
- `GET /api/health` 會回報所有 binding 是否接上＋D1 可讀，部署後先打它。
- 状态持久化在 `.wrangler/state`（已 gitignore）；`npm run db:apply:local` 後才有表。
