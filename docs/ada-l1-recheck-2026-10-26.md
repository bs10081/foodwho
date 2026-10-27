# L1 返工複驗：通過本段驗收

- 查核者：Ada；2026-10-26，Asia/Taipei。
- Repo：`/Volumes/eSSD/workspace/foodwho`；分支 `master`，HEAD `7b3b437`。
- 本次只驗收 L1 返工；下列執行結果由 Ada 親跑。前次退件紀錄保留於 `docs/ada-l1-review-2026-10-26.md`，不覆蓋歷史證據。

## 返工核對

1. `worker/app.ts:28–42`：保留僅 magic-link 登入 POST 的 SMTP 守門、HTTP 503 與 `EMAIL_NOT_CONFIGURED`；第 37 行的公開訊息改為「發信未啟用（SMTP 未設定），請聯絡管理員開啟後再試。」不含 bootstrap 操作指引，未改 bootstrap 路由。
2. `tests/auth-email-gate.test.ts:123–132`：保留 503／code／未啟用文案斷言，新增排除 `/api/_bootstrap` 與 `bootstrap` 的有效斷言；零入隊與 verification 零增量仍保留並通過。
3. `tests/auth-email-gate.test.ts:135–216`：空白 host、其他 auth 端點、設定存在時原入隊及 session 流程、清設定後再次失敗，均於隔離 D1／Queue 替身通過。
4. `tests/auth-email-gate.test.ts:177`、`tests/auth.test.ts:185` 的本輪新增註解已改為繁體中文。
5. 與前次 Ada 快照相比，只有以上三個指定檔案變更，以及 Ada 自行新增的前次複驗報告；P1 與其他產品檔案未變，沒有重新派工 P1。

Lin 回報歷史紅測試為 1 失敗、5 通過，修正後 6 通過。本次未重建舊版本或重跑歷史紅測試；Ada 獨立驗證的是目前程式與新增斷言的綠結果。

## Ada 本次執行結果

| 指令 | 開始時間 | 結果 |
| --- | --- | --- |
| `npx --no-install vitest run tests/auth-email-gate.test.ts` | 12:59:22 | 1 檔、6 案例通過，exit 0 |
| `npm test` | 12:59:41 | 10 檔、80 案例通過，exit 0 |
| `npm run lint` | 13:00:03 | exit 0；既有 `tests/notifications.test.ts:20` 未使用變數警告 |
| `npm run build` | 13:00:03 | exit 0 |
| `npx --no-install tsc -p tests/tsconfig.json --noEmit` | 13:00:07 | exit 2，仍為 37 個型別錯誤，留待 L2 |
| `git diff --check` | 13:00:09 | exit 0 |

保留 AI binding 遠端資源提示、Network connection lost、Vite 關閉逾時、build 的靜態／動態 import 提示；沒有把測試通過當成警告已解決。

完整指令輸出與程式彙整在 `/Users/bs10081/.hermes/cache/scratch/foodwho-ada-l1-recheck/`，包含 `gates.json`、`gate-1.log` 至 `gate-6.log` 與驗收前 `snapshot.json`。舊輪日誌未覆蓋。

## 驗收決定

L1 通過本地分段驗收。缺設定／空白 host 同步失敗、不建立登入驗證紀錄、不入隊；公開訊息不再引導 bootstrap。設定存在的原入隊／session 路徑只在隔離環境通過，不代表 SMTP 已寄送或信件已送達。

P1 維持前次通過狀態；L2 測試型別、L3 未知價格小計、Rigel Q1 均未開工。整體發版 gate 尚未通過，提交與部署仍需君另外授權。

## 下一段：只交辦 Pixel 的 P2

依 `docs/handoff-repair-2026-10-26.md:61–67`，產品可改路徑僅：

- `src/pages/Login.tsx`
- `src/i18n/locales/zh-TW/auth.ts`
- `src/i18n/locales/en/auth.ts`

可另新增證據檔：`docs/pixel-login-evidence-2026-10-26.md`。

驗收重點：

1. 使用 repo 的實際 better-auth client／錯誤型別，不猜欄位；SMTP 503／`EMAIL_NOT_CONFIGURED` 必須顯示未啟用提示，不能顯示成功或已寄出。
2. HTTP 400／500 等其他錯誤仍顯示可見提示並可重試；真正網路失敗或拋出例外不能讓頁面永久停在 sending。處理中按鈕停用。
3. HTTP 200 只代表寄送請求已受理，不代表實際送達。成功文案不得誤稱已寄出，不能再說登入連結會出現在 console；移除一般登入畫面的 bootstrap 指引。中文的一次性登入連結文案需與英文原意一致。
4. 以隔離 HTTP API 替身搭配 OpenMausBot 掛載瀏覽器實際操作，不取正式 session、不發信；不可直接覆寫 authClient 回傳值當成 API 整合證據。
5. 留下修正前失敗與修正後通過的 DOM／請求證據，覆蓋未設定、一般 HTTP 錯誤、持續斷線後復原重試、200 控制路徑及兩語系；清除測試替身與自有伺服器。沒有實測的項目要明列。
6. 不新增依賴或變更後端；build、lint、diff check 各跑一次。完成交 Ada 複驗，再依序處理 L2／L3／Q1。

維持共同紅線：不提交、push、部署、套用遷移、新建 Worker／public hostname、改 secret／ADMIN_EMAILS／基礎設施或寄真實登入信；不使用 claude 引擎。所有回報用臺灣繁體中文。

## 本次驗收範圍

驗收期間以 SHA-256 比對 89 個 Git 已追蹤／未忽略未追蹤檔案，排除憑證檔；產品與既有文件沒有變更，Repo 唯一新增檔案為本報告。HEAD 保持 `7b3b437`。本次未修改產品程式、提交、部署、變更外部設定或寄信；正式 Worker／D1／SMTP 端到端尚未測試。
