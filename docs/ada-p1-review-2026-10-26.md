# P1 Ada 複驗：暫不驗收

- 查核者：Ada。
- 查核時間：2026-10-26 12:09–12:14（Asia/Taipei）。
- Repo：`/Volumes/eSSD/workspace/foodwho`；HEAD 仍為 `7b3b437`。
- 本輪只查核 P1，未開工 L1，不修改產品程式、不提交、不部署、不套用遷移、不改基礎設施、不寄信。

## 親自確認通過的部分

1. `src/lib/feed-types.ts:26–34` 的 claim 契約與 `worker/routes/posts.ts:195–207` 相符。
2. `src/components/PostCard.tsx:336–338` 已顯示代買人姓名；明細的 status 與 claim 有納入操作判斷。
3. 用現有 build 產物及隔離 API，在 OpenMausBot 內建瀏覽器點選一般成功路徑：選 Bob 後出現「已選定代買人：Bob」，認領按鈕消失；mock 記錄 POST 後重抓 feed 與明細。這不是正式 Worker／D1 端到端證據。
4. Ada 親跑 `npm run build`：exit 0；`npm run lint`：exit 0，仍有 `tests/notifications.test.ts:19` 未使用變數警告。
5. Ada 親跑 `npm test`：9 檔、74 案例通過，exit 0。保留工具警告：AI binding 可能存取遠端、Network connection lost、Vite 關閉逾時；未確認其根因。
6. `git diff --check`：exit 0。

## 阻擋驗收 1：409 後重新載入失敗，仍誤報更新成功並允許改選

### 實際互動步驟

1. 展開 `reload_failure`，先成功取得 open、claim 為 null 的明細。
2. 點 Bob 的認領鈕。
3. 隔離 API 回 409；接著 feed 與明細 GET 都回 500。
4. 瀏覽器回報的失敗請求為：

```text
POST /api/posts/reload_failure/claim → 409
GET /api/posts/feed → 500
GET /api/posts/reload_failure → 500
```

### 畫面與 DOM 結果

- 提示仍為「認領失敗：這篇貼文已被認領、已截止或已結束，已重新載入最新狀態。」
- 畫面保留「開放中」與舊明細。
- `tbody` 內仍有 2 顆未停用的認領鈕。
- 隔離後端已由 Carol 認領，但重新載入失敗，不能把舊明細當最新狀態。

### 對應原始碼

- `src/components/PostCard.tsx:99–101`：只設定 detailError，沒有使舊明細失效。
- `src/components/PostCard.tsx:115–120`：未檢查 loadDetail 回傳 false，便解除 claiming。
- `src/components/PostCard.tsx:146–149`：認領判斷未考慮「重新確認狀態失敗」。
- `src/components/PostCard.tsx:328–330`：claimError 優先於 detailError，掩蓋重新載入失敗。
- `src/i18n/locales/zh-TW/feed.ts:51–52` 及 `src/i18n/locales/en/feed.ts:51–52`：無條件宣稱已重新載入。

### 修正驗收

- 409／404 後若不能取得最新明細，顯示「更新失敗／狀態尚未確認」而非更新成功；停止使用舊明細提供認領。
- 提供可重新取得明細的路徑；明細成功取得後，再依最新 status／claim 判斷是否恢復操作。
- 一般認領 POST 的純網路失敗仍可重試，不把所有錯誤永久鎖死。
- 補測成功 POST 後明細／feed 重新載入失敗，不能提供其他代買人的改選操作。

## 阻擋驗收 2：已展開後跨截止，按鈕與 click handler 未即時拒絕

### 實際互動步驟

1. 在 feed 更新失敗、保留舊 feed 的情境下，展開 `clock`；它當時尚未截止、明細 open、claim 為 null。
2. 將隔離 API 的測試時鐘與瀏覽器 Date.now 同步推到 cutoff 後；不修改系統時鐘。
3. DOM 仍有 2 顆可用的明細認領鈕。
4. 透過 OpenMausBot 的 click 工具點 Bob；隔離 API 實際收到認領 POST 並拒絕為 409。

```text
POST /api/posts/clock/claim
claim clock responder=u2 after_cutoff=true
GET /api/posts/feed
GET /api/posts/clock
```

- 取得 expired 明細後，認領鈕才消失。
- 這是隔離時鐘與 API 模擬，並非正式時鐘或正式認領操作。
- 最初在 feed 更新正常時做的跨截止嘗試，遇到定時更新，沒有收到認領 POST；不採用那次嘗試作為缺陷證據。上列結果來自保留舊 feed 的獨立重現。

### 對應原始碼與修正驗收

- `src/components/PostCard.tsx:147` 的 Date.now 只在 render 時計算，時間經過不會自行觸發 render。
- `src/components/PostCard.tsx:105–110` 的 click handler 只檢查 claiming，未在送 POST 前重新檢查截止與最新有效狀態。
- 請用元件局部、可清理的截止排程停用／移除操作，並在 click handler 再查核即時截止，不能只依賴 feed 的 45 秒更新。
- 截止前展開、持續停留到截止後：認領操作不可用，點擊不得送 claim POST；元件卸載須清理排程。
- 不改加入、退出、結單、翻譯等其他功能。

## 重現工具與證據限制

- 隔離 mock：`/Users/bs10081/.hermes/cache/scratch/foodwho-p1-ada/mock.mjs`。
- 啟動命令：`node /Users/bs10081/.hermes/cache/scratch/foodwho-p1-ada/mock.mjs`。
- 內建瀏覽器查核位址：`http://100.66.38.77:5298`；查核完成後停止，不是持續提供的預覽服務。
- `/__evidence` 提供不含登入憑證的請求序列；`/__advance` 與 `/__reset` 只操作測試替身。
- mock 僅服務 `dist/client` 與測試 API，未執行 Worker、未寫 D1、未登入或寄真實郵件。
- 螢幕截圖工具的 selector 截圖出現裁切位置不符，因此不將截圖當成上述缺陷證據；採用實際 click、失敗請求、DOM 文字、按鈕狀態與 mock log。
- Pixel 原有雙語系及其他案例仍為隊友報告；本輪沒有把它們全部重跑冒稱親測。
- 測試 TypeScript gate 及整體發版仍待後續段落；本次不簽發版 gate。

## 查核快照 SHA-256

```text
34b05c34aafe664c5bc1aa309ed17e6ec79934b4b85f64af29bba71739333daa  src/components/PostCard.tsx
f467cc2de0fc0ada5e093b44d6c4072b266d3521f18ebc979c26f1c62f2c88d6  src/lib/feed-types.ts
367e1722f3fd3961e2303ff60b9e23f9485b05bc2848718403612281188baeac  src/i18n/locales/zh-TW/feed.ts
aa1eb20c393c2c6112b4c92085b0ad6d19d467d2f780e3b763205af97ced4dcd  src/i18n/locales/en/feed.ts
```

## 返工範圍

Pixel 仍只修改 P1 原四個前端檔案；可新增 `docs/pixel-b1-evidence-2026-10-26.md` 留下本輪重現與修正證據。先取得失敗證據，做最小修改，再用掛載瀏覽器複驗上述情境與一般成功路徑，跑 build/lint。不得開工 P2 或後端；不得提交、部署、改 secret／基礎設施、新增依賴、寄信。Ada 複驗通過後才交辦 Lin 的 L1。
