# P2 登入 UI：Ada 本地複驗通過

- 日期：2026-10-26，Asia/Taipei；查核者：Ada。
- Repo：`/Volumes/eSSD/workspace/foodwho`；分支 `master`，HEAD `7b3b437`。
- 依原交辦單 P2 與 `docs/ada-l1-recheck-2026-10-26.md` 驗收。Pixel 的報告是查核線索；以下為 Ada 親自執行的結果。

## 改動與範圍

- `src/pages/Login.tsx:15–33`：實際 better-auth client 的 503／`EMAIL_NOT_CONFIGURED`、其他 HTTP 錯誤與網路例外分流；處理中防止再次送出，例外不再永久停於 sending。
- `src/pages/Login.tsx:52–88`：處理中／已受理停用按鈕，失敗用 alert、受理用 status；一般登入畫面不再有 bootstrap 指引。
- `src/i18n/locales/zh-TW/auth.ts:3、6–9`、`src/i18n/locales/en/auth.ts:3–10`：一次性文案、請求受理與未啟用／網路提示，移除 console／bootstrap 指引。
- 已查 `node_modules/@better-fetch/fetch/dist/index.js:534–540`，錯誤回傳確實保留 JSON code 並附 status／statusText；不是猜測 client 的錯誤欄位。
- 與 L1 驗收快照比較，產品變更只有指定三檔；另有 Pixel 的登入證據檔與 Ada 前次 L1 複驗報告。P1、後端、依賴與設定未變。

## Ada 本次指令

| 指令 | 開始時間 | 結果 |
| --- | --- | --- |
| `npx --no-install vitest run tests/auth-email-gate.test.ts` | 13:04:42 | 1 檔、6 案例通過，exit 0 |
| `npm test` | 13:04:50 | 10 檔、80 案例通過，exit 0 |
| `npm run lint` | 13:05:11 | exit 0；既有 `tests/notifications.test.ts:20` 未使用變數警告 |
| `npm run build` | 13:05:12 | exit 0 |
| `npx --no-install tsc -p tests/tsconfig.json --noEmit` | 13:05:16 | exit 2，仍有 37 個錯誤，留待 L2 |
| `git diff --check` | 13:05:18 | exit 0 |

保留 AI binding 遠端資源提示、Network connection lost、Vite 關閉逾時與 build 的 import 提示。背景伺服器啟動時也有既有 Zsh／gitstatus 提示；沒有修改 shell 設定或宣稱這些警告已解決。

## 掛載瀏覽器複驗

使用 Ada 本次 build 的 `dist/client`、OpenMausBot 內建瀏覽器，以及 Ada 自建的隔離 Node HTTP 替身：`http://100.66.38.77:5296/login`。

- 替身只提供靜態前端、匿名 get-session 與模擬 magic-link HTTP 回應；不執行 Worker、不寫 D1、不入正式 Queue、不寄信。
- 請求經 repo 的真實 authClient；沒有覆寫 authClient 回傳值。操作使用掛載 fill／click 工具與掛載 eval 中的實際 DOM 輸入、點擊。
- 替身的 503 JSON 依 L1 已驗收契約；200 採 magic-link plugin 的 status=true 回應形狀。這是 HTTP 替身，不是正式 SMTP 成功證據。
- 語系以隔離 origin 的 `foodwho.lang` 設定為 zh-TW／en；沒有使用正式帳號或讀取 Cookie。

以下 20 筆觀察已寫入 `ui-evidence.json`，由 Python 核對識別碼集合、重複、每項 checks 與通過數：20 通過，失敗 0。這是 20 項瀏覽器檢查，不是新增 20 個 vitest 案例。

| 記錄 | 親測結果 |
| --- | --- |
| `zh_query_error`、`en_query_error` | 直接開啟 `/login?error=1`，顯示原通用錯誤，按鈕可用，沒有送登入 POST |
| `zh_tool_click_503` | 掛載 fill／click 實際送出請求，503 顯示未啟用 alert，沒有受理文案，可重試 |
| `zh_pending_disabled`、`en_pending_disabled` | 替身延遲 800 ms 回應，點擊約 100 ms 後按鈕停用，舊錯誤消失，沒有提前顯示成功 |
| `zh_pending_result`、`en_pending_result` | 同一筆延遲請求回 503 後顯示未啟用，按鈕恢復可用 |
| `zh_http400`、`en_http400` | JSON 400 顯示通用錯誤，可重試 |
| `zh_http500`、`en_http500` | 純文字 500 仍顯示通用錯誤，不誤判為網路失敗，可重試 |
| `zh_other503`、`en_other503` | 503 但 code 不同，顯示通用錯誤，不誤判 SMTP 未啟用 |
| `zh_unconfigured`、`en_unconfigured` | 503／EMAIL_NOT_CONFIGURED 顯示各語系未啟用提示，無成功 status，可重試 |
| `zh_network_failure`、`en_network_failure` | 持續中斷連線直到明確復原，顯示網路 alert，按鈕恢復可用 |
| `zh_network_retry`、`en_network_retry` | 在已觀察失敗畫面後復原，再點一次；200 顯示請求受理 status，錯誤清除，按鈕停用 |
| `en_control200` | 新載入的健康控制路徑，恰一筆 POST 200，顯示 Request accepted，不宣稱信已送達 |

全部觀察均確認畫面沒有 console／bootstrap 字樣；失敗不顯示受理 status。中文成功與英文未啟用畫面另由掛載截圖確認，未做螢幕閱讀器實測。

### 實際請求證據

共 18 筆登入 POST：503 為 7 筆、400 為 2 筆、500 為 2 筆、connection_reset 為 4 筆、200 為 3 筆。請求數與畫面觀察數不是同一個統計；pending 有開始／結束兩次觀察，query error 沒有 POST。

- 中文網路失敗：第 7、8 筆均 connection_reset；使用者重試第 9 筆 200。
- 英文網路失敗：第 15、16 筆均 connection_reset；使用者重試第 17 筆 200。
- 第 18 筆為獨立健康控制路徑 200。
- 連線中斷時觀察到瀏覽器自動重送，沒有把它當成 UI 重複點擊或假稱每次點擊都只有一筆 HTTP 請求。
- 所有登入 body 均保留 callbackURL=/settings、newUserCallbackURL=/welcome、errorCallbackURL=/login?error=1。信箱只使用 test.invalid 測試資料，沒有真實登入 token。

完整觀察與請求序列：`/Users/bs10081/.hermes/cache/scratch/foodwho-ada-p2/ui-evidence.json`；自建替身為同目錄 `server.mjs`。指令輸出為 `gates.json`、`gate-1.log` 至 `gate-6.log`。

## 限制與清理

- 本次沒有重建 Pixel 的舊版本紅測試；獨立驗證目前程式，並補上其未測的直接 query error 分支、英文 500／其他 503、處理中按鈕與獨立 200 控制路徑。
- 直接開啟 `/login?error=1` 不等於已驗證真實信件 token 驗證與 redirect；真實 Worker／D1／SMTP 收信、完整登入與無障礙仍未測。
- 未新增元件測試依賴，瀏覽器觀察不會計入 `npm test`。
- 自有隔離伺服器已停止；5296 監聽數由工具確認為 0，瀏覽器已離開測試頁面。
- 驗收期間，排除憑證檔後的 91 個 Git 已追蹤／未忽略未追蹤檔案 SHA-256 沒有差異；本次唯一 Repo 新增檔案是本報告。HEAD 仍為 `7b3b437`。

## 分段決定與下一段

P2 通過本地分段驗收；P1／L1 維持通過。整體發版 gate 尚未通過，不授權提交或部署。

下一段只交辦 Lin 的 L2，依 `docs/handoff-repair-2026-10-26.md:69–75`：只改 `tests/tsconfig.json` 與 `tests/**/*.ts` 的型別／基線未使用變數問題。修 raw SQL、Node 型別、nullable 與 `tests/email.test.ts:92` 的 queue 呼叫；實際 `worker/index.ts:17` 的 queue 只接受 batch、env 兩個參數。

不得弱化 strict、排除測試、增加 ignore、大量 any 或削弱安全／race／業務斷言；不修改 Worker／前端、依賴、migration 或基礎設施。先留測試 TypeScript gate 的紅結果，再最小修正；該 gate、完整測試、lint、build、diff check 全部 exit 0 才送 Ada 複驗。不開 L3 或 Q1，不寄真實信，不提交、部署或改 secret。全程臺灣繁體中文；不使用 claude 引擎。
