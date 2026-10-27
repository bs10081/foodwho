# P1 返工複驗：通過本段驗收

- 查核者：Ada；查核日期：2026-10-26，Asia/Taipei。
- Repo：`/Volumes/eSSD/workspace/foodwho`；分支 `master`，HEAD `7b3b437`。
- 本次只驗收 P1 返工，不簽整體發版 gate。產品原始碼未修改；未提交、部署、套用遷移、修改 secret／基礎設施或寄信。
- 已讀原交辦單、Ada 前次退件與 Pixel 返工證據；下列結果為 Ada 自行查核，不是轉述隊友報告。

## 程式與契約

- `src/lib/feed-types.ts:26–34` 與 `worker/routes/posts.ts:195–207` 的 claim 契約相符；明細以 `src/components/PostCard.tsx:375–377` 顯示選定代買人姓名。
- `src/components/PostCard.tsx:118–149`：409／404 與成功 POST 後，先標記狀態尚未確認，再依明細取得結果決定是否解除；取得失敗不得宣稱更新成功。
- `src/components/PostCard.tsx:104–115、152–156、359–369`：明細重新確認與畫面可見提示；純網路 POST 失敗保留重試。
- `src/components/PostCard.tsx:89–96、120–124、178–180、391–395`：局部截止排程、卸載清理、點擊即時截止守門、操作判斷與處理中停用。
- `src/i18n/locales/zh-TW/feed.ts:49–59`、`src/i18n/locales/en/feed.ts:49–59`：兩語系對應字串。

## 本輪自行執行指令

| 指令 | 結果 |
| --- | --- |
| `npm run build` | exit 0 |
| `npm run lint` | exit 0；仍有既有 `tests/notifications.test.ts:19` 未使用變數警告 |
| `npm test` | 9 檔、74 案例通過，exit 0；開始於 12:27:55 |
| `git diff --check` | exit 0 |

保留工具警告：build 的靜態／動態 import 提示；測試的 AI binding 遠端資源提示、Network connection lost、Vite 關閉逾時。未把警告宣稱已解決，也未將 exit 0 解讀為正式登入或發信可用。

## Ada 掛載瀏覽器複驗

使用本次自行 build 的 `dist/client`、OpenMausBot 內建瀏覽器與隔離 API；網址 `http://100.66.38.77:5298/`。測試替身位於 `/Users/bs10081/.hermes/cache/scratch/foodwho-p1-ada/recheck.mjs`，只提供靜態前端與模擬 API，不執行 Worker、不寫 D1、不寄信。

操作採實際 DOM 點擊與掛載瀏覽器 click 工具；搭配 DOM 文字、按鈕狀態、替身請求序列，不以靜態搜尋替代互動。以下為瀏覽器記錄逐筆檢核的 13 項檢查，程式彙整為 total 13、passed 13、failed 空陣列；不是新增 13 個 vitest 案例。

| 記錄識別碼 | 親測結果 |
| --- | --- |
| `conflict` | POST 409，後續 feed／明細皆 500；顯示狀態尚未確認，明細認領鈕 0 顆，不含「已重新載入」 |
| `conflict_recheck` | 替身復原後按重新確認，顯示 Carol；清除錯誤，仍不能改選 |
| `success_reload_failure` | POST 200，後續 feed／明細皆 500；顯示尚未確認，認領鈕 0 顆 |
| `success_recheck` | 復原後顯示 Bob，錯誤清除，不能改選 |
| `network_failure` | 持續斷線造成網路錯誤，明細保留 2 顆可用認領鈕 |
| `network_retry` | 復原後重試成功，顯示 Bob，認領鈕 0 顆 |
| `control_double_click` | 同步點 Bob、Carol，實際只有 1 個 POST，responderId 為 u2；最後顯示 Bob，無認領鈕 |
| `clock_real` | 截止前展開，2 顆認領鈕；真實經過約 4 秒、超過截止後變 0 顆，沒有認領 POST；沒有覆寫時鐘 |
| `clock_click` | 保留舊按鈕，將 API 替身與瀏覽器點擊時鐘推過截止；顯示已超過截止，認領 POST 為 0。瀏覽器 Date.now 已還原；替身後端會拒絕截止後 POST |
| `unmount_cleanup` | 截止前展開後切到空白實驗室卸載；監看局部 timer，delay 2997 ms，cleared true；等到原截止後仍 fired false，畫面 article 0 個。計時器監看已還原 |
| `notfound_reload_failure` | POST 404，feed／明細皆 500；顯示尚未確認，不能改選，不誤報更新成功 |
| `en_unconfirmed` | 英文模式顯示對應的尚未確認提示與 Recheck，認領鈕 0 顆 |
| `en_recheck` | 重新確認後顯示 Carol 的英文姓名提示，清除錯誤，不能改選 |

### 關鍵請求證據

```text
conflict:
  GET /api/posts/conflict → 200
  POST /api/posts/conflict/claim → 409
  GET /api/posts/feed → 500
  GET /api/posts/conflict → 500
  復原後 GET /api/posts/conflict → 200；顯示 Carol

success_reload_failure:
  GET /api/posts/success_reload_failure → 200
  POST /api/posts/success_reload_failure/claim → 200，responderId=u2
  GET /api/posts/feed → 500
  GET /api/posts/success_reload_failure → 500
  重新確認 GET /api/posts/success_reload_failure → 200；顯示 Bob

clock_real / clock_click:
  GET /api/posts/feed → 200
  GET /api/posts/clock_real 或 clock_click → 200
  認領 POST 0 筆
```

網路替身持續斷線時觀察到瀏覽器自動重送：復原前 3 次 connection_reset，復原後使用者重試 1 次 POST 200。沒有把這 3 次請求誤認為 UI 重複點擊，亦未宣稱此替身代表真正 SMTP／Worker 網路行為。

### 工具失敗與排除紀錄

- 首次使用匹配多個按鈕的 click selector 未回應；查核 DOM 確認沒有展開，改用唯一 selector 重做，不採用失敗呼叫。
- 一次跨多案例的瀏覽器 eval 持續忙碌，API 紀錄未出現新案例 reset／POST。重啟掛載瀏覽器後改用短、獨立步驟重跑；未將該次未完成呼叫列為通過。
- 初次語系切換仍被舊模擬 session 的 zh-TW 覆蓋，不採用那次結果；重新導航取得 lang=en 的測試 session 後再完成英文複驗。未測正式帳號的語系持久化。

## 範圍與證據限制

- UI 是 build 產物與模擬 API 的隔離互動；不是正式 Worker／D1 端到端、真實登入或真實寄信。
- API 契約與既有 workerd 測試分開查核；沒有新增元件測試依賴。螢幕閱讀器、完整無障礙與正式跨實例併發未測。
- 本次補上 Pixel 未做的真實停留跨截止與卸載執行期觀察；點擊即時守門另使用同步測試時鐘，明確區分兩種證據。
- 測試 TypeScript gate、登入 SMTP 同步失敗與 UI、小計仍屬後續 L1／P2／L2／L3，Rigel 的 Q1 尚未交辦。

## 原始碼快照

驗收前與 12:36:54 的檔案 SHA-256 比對：86 個 Git 已追蹤／未忽略未追蹤檔案沒有差異；排除憑證檔，不讀取其內容。新建本份報告前，產品與既有文件均未被本次驗收修改。

```text
b94ef32e77ab16384cd0b0b8aa19e19ae1f542ef92c22f50db0423aaf4edfbf9  src/components/PostCard.tsx
f467cc2de0fc0ada5e093b44d6c4072b266d3521f18ebc979c26f1c62f2c88d6  src/lib/feed-types.ts
5ec314072c93cdc772420b9e9080732632ac1686d747df1023e75778f1e05b43  src/i18n/locales/zh-TW/feed.ts
f455407933f482c6797caa2f50d1440be8c3e884e06494e38e9f05debc9395b9  src/i18n/locales/en/feed.ts
```

## 驗收決定與下一段

P1 通過本地分段驗收；兩項前次退件均已由 Ada 複驗修復。維持串行，下一段只交辦 Lin 的 L1，依 `docs/handoff-repair-2026-10-26.md:44–59`。不因 P1 通過就授權 P2／L2／L3／Q1、提交或部署。

12:38:54 收尾查核：隔離伺服器已停止，5298 監聽數為 0；HEAD 仍是 `7b3b437`。與驗收前快照相比，只有新建本報告 `docs/ada-p1-recheck-2026-10-26.md`，產品原始碼與既有文件未變。
