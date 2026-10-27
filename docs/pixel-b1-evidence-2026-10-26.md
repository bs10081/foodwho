# P1 返工證據（Pixel，2026-10-26）

範圍：僅 `src/components/PostCard.tsx`、`src/i18n/locales/{zh-TW,en}/feed.ts`（`src/lib/feed-types.ts` 本輪未動）。未提交、未部署、未遷移、未改 secret／基礎設施、未新增依賴、未寄信。

## 修正內容（`src/components/PostCard.tsx`）

- L61–63：新增 `stale`（狀態未確認）、`now`（局部時鐘）、`claimingRef`（同步防重送）。
- L89–96：局部截止排程，`setTimeout` 到 `cutoff_at` 後觸發重算，卸載或依賴變動時 `clearTimeout` 清理。
- L118–150 `claim()`：
  - L119 `claimingRef` 或 `stale` 時直接返回；
  - L120–124 click 當下以 `Date.now()` 重新查核截止，已過就顯示 `claimError.expired`，**不送 POST**；
  - 409／404：設 `stale`、重載；重載成功才顯示「已重新載入」，失敗顯示 `claimError.unconfirmed`；
  - POST 成功：先設 `stale`，重載成功才解除；重載失敗顯示未確認，不可改選；
  - 無 HTTP 狀態（純網路）／403／其他：不設 `stale`，按鈕保留可重試。
- L152–：`recheck()` 重新取得明細，成功才清除錯誤並通知 feed 更新。`loadDetail` 成功時 `setStale(false)`。
- L178–180：`pastCutoff` 取 `max(now, Date.now())`；`canClaim` 加上 `!stale`，所有認領入口（頁尾鈕、明細列鈕）皆吃它。
- L362：警示區在 `stale` 時顯示「重新確認」按鈕。
- 兩語系新增 `claimError.expired / unconfirmed / recheck`（各檔 L57–59）。

## 隔離驗證方式

- mock：`/private/var/folders/xb/dcdhjj2n0gb7vnhs44hz_tlr0000gn/T/opencode/pixel-mock/server.mjs`（只服務 `dist/client` 與替身 API，不跑 Worker、不寫 D1、不寄信）。
- 瀏覽器：OpenMausBot 內建瀏覽器，`http://100.66.38.77:5288/`，以 DOM 實際 click；請求序列取自 mock `/__log` 與瀏覽器回報的失敗請求。結束後已停止 mock。

## 失敗（修正前，build 為未修版本）

| 案例 | 結果 |
| --- | --- |
| H：409 後 feed／明細皆 500 | 提示仍為「已重新載入最新狀態」，`tbody` 仍有 2 顆未停用的認領鈕。失敗請求：POST claim → 409、GET feed → 500、GET 明細 → 500 |
| J：展開後停留跨截止 | 按鈕仍 2 顆未停用；點擊後 POST `/api/posts/J_cutoff_soon/claim` → 409，之後才重載 |

## 通過（修正後）

| 案例 | 結果 |
| --- | --- |
| H 409＋重載失敗 | 提示「認領結果尚未確認…請按『重新確認』」，認領鈕 0 顆；mock 復原後按重新確認 → 顯示「已選定代買人：Carol」，無錯誤、無認領鈕 |
| I POST 成功＋重載失敗 | 同樣提示未確認、認領鈕 0 顆（無法改選）；重新確認後顯示「已選定代買人：Bob」。請求序列：GET、POST、GET（500）、GET（重新確認） |
| K 純網路 POST 失敗 | 提示「網路連線異常」，2 顆按鈕仍可用；網路恢復後再按，成功並顯示「已選定代買人：Bob」 |
| J 停留跨截止（局部計時器） | 展開時 2 顆按鈕可用（距截止約 9.9 秒）；超過截止後按鈕變 0 顆，整段 mock log 只有 GET，`claimPosts: 0` |
| J click 即時守門 | 保留舊按鈕參照、以覆寫 `Date.now` 模擬跨截止後 click：顯示「已超過截止時間」，`claimPosts: 0`，按鈕 0 顆 |
| A 一般成功路徑 | 選 Bob：POST body `{"responderId":"u2"}`，重載後顯示「已選定代買人：Bob」，認領鈕與頁尾操作皆 0、徽章「已有人認領」 |
| 英文 H | `localStorage foodwho.lang=en`：未確認提示與「Recheck」正確；復原後顯示「Selected buyer: Carol」 |

## 指令輸出

- `npm run build`：exit 0
- `npm run lint`：exit 0（僅既有 `tests/notifications.test.ts:19` 未使用變數警告）
- `git diff --check`：exit 0

## 未驗證

- 無真實 Worker／D1 端到端；mock 回應依後端契約自寫。
- 元件卸載清理只由程式碼（`clearTimeout`）保證，沒有做卸載後的執行期觀察。
- 沒有新增 vitest 元件測試（repo 無 DOM 測試工具且不得加依賴），沒重跑 `npm test`（未動後端）。
- `Date.now` 覆寫為模擬跨截止的手段，並非實際時鐘。
- 螢幕閱讀器未實測。
- Chrome 會自動重送被中斷連線的 POST，所以 K 案例改為「持續斷線直到復原」。這是測試替身行為，不是產品行為。
