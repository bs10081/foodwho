# L2 測試型別 gate：Ada 複驗通過

- 查核者：Ada；日期：2026-10-26，Asia/Taipei。
- Repo：`/Volumes/eSSD/workspace/foodwho`；分支 `master`，HEAD `7b3b437`。
- 本次驗收 L2，不簽整體發版 gate。以下指令與補充檢查均由 Ada 執行，不照抄 Lin 的報告。

## 範圍與程式核對

與 P2 驗收快照相比，L2 只修改下列測試路徑；另有 Ada 前次新增的 P2 報告。Worker、前端、依賴與其他文件未變。

- `tests/tsconfig.json:4–9`：新增 vite/client 與 node 型別。以 Git HEAD 的原設定做結構比較，除這兩個 types 條目外完全相同；include 未改、沒有新增 exclude。
- `tests/email.test.ts:91–94`：queue 改為 batch／env 兩參數，符合 `worker/index.ts:17`。重試一次／不 ack 的斷言保留並通過。
- `tests/notifications.test.ts:19–21`：移除原未使用 postId 變數，通知 payload 的 postId 欄位未刪除。
- `tests/helpers/db.ts:11–20`：firstRow 對 null／undefined 明確拋錯，再回傳非 null 型別；不是默默略過測試前提。
- `tests/auth.test.ts:231–236`、`tests/posts.test.ts:220–224、374–393、404–407、481–519、544–562`：D1 單列查詢改用 helper，保留原 SQL 與安全／race／claim 明細斷言。

沒有把 Lin 所稱「全 tests 沒有非 null 斷言」當作事實：既有 `body.claim!` 等仍保留。本段重點是沒有用新增 ignore、大量 any、跳過測試或弱化設定來讓 gate 通過。

## Ada 本次指令結果

| 指令 | 開始時間 | 結果 |
| --- | --- | --- |
| `npx --no-install vitest run tests/auth-email-gate.test.ts` | 13:19:37 | 1 檔、6 案例通過，exit 0 |
| `npm test` | 13:19:46 | 10 檔、80 案例通過，exit 0 |
| `npm run lint` | 13:20:16 | exit 0，沒有警告輸出 |
| `npm run build` | 13:20:17 | exit 0 |
| `npx --no-install tsc -p tests/tsconfig.json --noEmit` | 13:20:33 | exit 0，沒有型別錯誤輸出 |
| `git diff --check` | 13:20:34 | exit 0 |

既有 AI binding 遠端資源提示、Network connection lost、Vite 關閉逾時與 build import 提示仍在。只有原 oxlint 未使用變數警告已清除，不宣稱其他工具警告已解決。

### 紅結果的數字校正

Ada 前次保存的紅 gate 確實是 37 條，但 Lin 的分類數字不符該日誌。Python 逐條解析的實際分布為：TS2307 為 18、TS2591 為 2、TS2554 為 1、TS6133 為 1、TS18047 為 14、TS2531 為 1；nullable 合計 15。沒有採用「raw 20／nullable 13」作為驗收證據。

本次未重建舊版再跑紅 gate；紅證據沿用 Ada 在 P2 複驗時的實際日誌，綠證據是本次現行工作樹的獨立執行。

## 設定與 helper 補驗

### strict 實際生效

首次將 `tsc --showConfig` 中缺少 strict 欄位誤當成未啟用，造成 Ada 自建查核斷言失敗；這不是產品或 TypeScript gate 失敗。已讀當版 compiler 的 `getStrictOptionValue` 實作，並改用其實際選項解析複核。

實際 TypeScript 為 6.0.3。strictNullChecks、strictFunctionTypes、noImplicitAny、strictPropertyInitialization、useUnknownInCatchVariables 均為 true；noUnusedLocals 也為 true。型別 gate 包含全部 10 個測試檔案，沒有排除測試。

### firstRow 的失敗分支

`node /Users/bs10081/.hermes/cache/scratch/foodwho-ada-l2/verify-helper.mjs` 為 exit 0。直接讀取並轉譯 repo 的 helper 原始碼，於隔離 Node 執行器以查詢替身驗證 4 項，全部通過：

1. 既有列回傳同一物件，保留欄位且只查一次。
2. 查詢回 null 時明確拒絕，錯誤保留測試前提名稱。
3. 查詢回 undefined 時同樣拒絕。
4. 底層查詢拋錯時保留原錯誤，不假造成功或吞錯。

這 4 項是額外隔離 helper 檢查，不是新增 vitest 案例，也不代表正式 D1 的故障注入。正常 D1 helper 呼叫點另由 workerd 全套測試覆蓋。

指令日誌、目前快照與補驗程式位於 `/Users/bs10081/.hermes/cache/scratch/foodwho-ada-l2/`；補驗讀回結果為 `helper-verification.json`。前次紅日誌保留於 `foodwho-ada-p2/gate-5.log`。

## 分段決定與後續

L2 通過本地分段驗收：測試型別 gate 已由 37 錯誤轉為零錯誤，完整測試與 build／lint／diff check 均通過。P1／L1／P2 維持通過；L3 與 Rigel Q1 尚未開始。

下一段只交辦 Lin 的 L3，依 `docs/handoff-repair-2026-10-26.md:77–83`：只改 `worker/routes/posts.ts` 的 order-sheet 彙總與 `tests/posts.test.ts` 的回歸測試。任何同品項價格未知時 subtotal 維持 null，不受順序影響；partial=true，total 只加完整已知行，全未知維持 null，不回報總額 0。覆蓋 null 在前／後、跨行混合、全部已知與全部未知，保留合併規則、價格單位與 claim 邏輯。先紅測試，再最小修正，全套 gate 通過後交 Ada 複驗。

本次未修改產品／測試程式、提交、部署、套用遷移、改 secret／ADMIN_EMAILS／基礎設施或寄信。驗收期間以 SHA-256 監看 93 個 Git 已追蹤／未忽略未追蹤檔案，排除憑證檔；唯一預期 Repo 新增檔案是本報告。正式 Worker／D1／SMTP 端到端尚未驗證；整體發版仍待 L3 與 Q1，不授權提交或部署。
