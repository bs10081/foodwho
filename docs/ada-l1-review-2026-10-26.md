# L1 複驗：核心契約通過，公開錯誤文案需返工

- 查核者：Ada；日期：2026-10-26，Asia/Taipei。
- Repo：`/Volumes/eSSD/workspace/foodwho`；分支 `master`，HEAD `7b3b437`。
- 本次只驗收 Lin 的 L1；P1 不重新派工，P2／L2／L3／Q1 尚未開工。以下指令由 Ada 自行執行，不是轉述隊友數字。

## 已確認的核心行為

- `worker/app.ts:28–44`：僅 magic-link 登入 POST 於 SMTP 缺設定時回 503，code 為 `EMAIL_NOT_CONFIGURED`；守門在 better-auth 前。
- `worker/email/config.ts:34–38`：沿用 app_config 設定來源，host 先 trim，空白視為未設定。
- `tests/auth-email-gate.test.ts:117–159`：缺設定／空白 host 的 503、verification 零增量、Queue 替身未入隊、其他 auth API 不受此守門阻擋，親跑通過。
- `tests/auth-email-gate.test.ts:162–213`：隔離 D1 與 Queue 替身下，設定存在時 200、建立一筆 verification、恰一筆登入工作、verify 取得 session、清設定後再次 503，親跑通過。
- `tests/helpers/auth.ts:13–33` 與六個登入測試檔的呼叫點：明確建立 SMTP 測試前提，未使用正式 SMTP；`tests/auth.test.ts:182–187` 明確還原缺設定前提。
- `tests/auth.test.ts:149–179` 的管理員拒絕測試、`tests/email.test.ts:57、66、101` 的完整測試 token 排除斷言仍存在，完整測試通過。未在本報告顯示 token。

## Ada 本次指令結果

| 指令 | 開始時間 | 結果 |
| --- | --- | --- |
| `npx --no-install vitest run tests/auth-email-gate.test.ts` | 12:52:54 | 1 檔、6 案例通過，exit 0 |
| `npm test` | 12:53:03 | 10 檔、80 案例通過，exit 0 |
| `npm run lint` | 12:53:24 | exit 0；既有 `tests/notifications.test.ts:20` 未使用變數警告 |
| `npm run build` | 12:53:25 | exit 0 |
| `npx --no-install tsc -p tests/tsconfig.json --noEmit` | 12:53:29 | exit 2，37 個型別錯誤，留待 L2 |
| `git diff --check` | 12:53:30 | exit 0 |

型別錯誤不僅是 raw SQL／nullable：TS2307 為 18 條、TS18047 為 14 條、TS2531 為 1 條、TS2554 為 1 條、TS6133 為 1 條、TS2591 為 2 條。包括 queue 呼叫參數、未使用變數與 Node 型別；本段不擴張成 L2 修復。

保留工具警告：AI binding 遠端資源提示、Network connection lost、Vite 關閉逾時，以及 build 的靜態／動態 import 提示。測試 exit 0 不代表這些警告已解決。

原始指令輸出與程式彙整：`/Users/bs10081/.hermes/cache/scratch/foodwho-ada-l1/gates.json`、`gate-1.log` 至 `gate-6.log`。Lin 回報的先紅後綠歷史，本次沒有重建舊版本獨立重跑；Ada 親測的是目前工作樹的綠結果。

## 本段返工條件

### 1. 公開登入錯誤不得引導一般使用者取 bootstrap 登入連結

`worker/app.ts:37–39` 新增的公開 503 message 仍指示取得 bootstrap 登入連結，並包含管理設定細節。這與既定「bootstrap 不作一般登入方式」及交辦單 P2 的方向不一致；不能把只需聯絡管理員的登入失敗訊息寫成初始化操作指引。

請在 L1 白名單內最小修正：

1. 先補一個會失敗的斷言，確認公開 503 message 不含 `/api/_bootstrap` 操作指引。
2. 保留 HTTP 503、`EMAIL_NOT_CONFIGURED` 與「發信未啟用（SMTP 未設定）」；文案僅提示聯絡管理員，不改 bootstrap 端點、管理設定流程或 secret。
3. 保留缺設定時 verification／Queue 零增量、設定存在原路徑與管理防護。

### 2. 本輪新增註解遵守臺灣繁體中文

`tests/auth-email-gate.test.ts:174`、`tests/auth.test.ts:185` 的本輪新增註解有簡體字混入，只修正這兩處，不順手重寫舊檔。

返工只允許：`worker/app.ts`、`tests/auth-email-gate.test.ts`，以及 `tests/auth.test.ts` 該處新註解。不開 P2／L2／L3；不改 `worker/email/send.ts` 或其他段落。

完成時提供新文案斷言的紅到綠證據，相關測試與 `npm test`、lint、build、diff check 各跑一次；不得提交、部署、套用遷移、新增依賴、改 secret／基礎設施或寄真實信。由 Ada 複驗後再交辦 P2。

## 範圍與限制

- 真實 Worker 部署、正式 D1、SMTP 收信、DO alarm／Queue 真實失敗復原均未測；隔離入隊／session 成功不是收信成功。
- SMTP 設定存在但服務故障，仍由既有 Queue 處理；本段不改成同步寄信。
- L1 核心契約通過，但公開文案返工完成前不簽本段最終驗收，也不簽整體發版 gate。
- 本次驗收期間，排除憑證檔後的 88 個 Git 已追蹤／未忽略未追蹤檔案 SHA-256 沒有差異；P1 四個原始碼檔案與前次 Ada 驗收雜湊完全相同，因此不重做已涵蓋的 P1 互動驗證。
- 本次未改產品原始碼、提交、部署、套用遷移、修改外部設定或寄信；唯一預期 Repo 新增檔案是本報告。
