# S1 token 安全測試：Ada 複驗通過

- 日期：2026-10-26，Asia/Taipei；Repo：`/Volumes/eSSD/workspace/foodwho`。
- 分支 `master`，HEAD `7b3b437`。
- 判定：S1 的本地分段驗收通過；仍須 Rigel 獨立複核並更新 Q1-A，通過後才交辦 Q1-B。不簽整體可部署。

## 範圍與最後修改

與 S1 前的非憑證檔快照比對，差異只有 `tests/email.test.ts` 與 Ada 前次新增的 Q1-A 複核報告。沒有其他受檢 Worker、前端、測試、依賴或設定變更。

Lin 完成 S1 測試邏輯。Ada 檢查發現第 12 行仍有簡體字，將該行的範例用字補正為臺灣繁體中文，沒有更動測試邏輯或 fixture 值；下面全部 gate 均在這次最後補正後重新執行。

Lin 使用正體字集並聲稱零匹配的敘述，不是有效的簡體字檢查證據。Ada 已另外對實際檔案執行 Big5 字元探測與簡體字表掃描，結果均無待複核命中。沒有新增 skip、ts-ignore 或 ts-nocheck。

查核開始的快照、probe 與 gate 期間再次比對相同；本次報告是查核後另寫的文件，不把報告新增當成產品修改。

## 安全證據的獨立複驗

### 實際檔案讀值

`node /Users/bs10081/.hermes/cache/scratch/foodwho-ada-s1/inspect-source.mjs`：exit 0。

使用 repo 的 TypeScript AST 讀取並抽取真正的 fixture 宣告，放在隔離 Node 執行器執行；不是拿工具畫面中的遮蔽文字作比對值。

- MAGIC_URL：13–14 行；tokenFromUrl：17–19 行；TOKEN：20 行。
- `tokenDerivedFromNonemptyUrlValue=true`：目前 TOKEN 等於實際 URL 的非空參數值。
- `unchangedRawUrlIsDetected=true`。
- `unchangedRawUrlWouldPassNegative=false`：原始未遮罩 URL 現在不能通過防外洩條件，原 Q1-A 的空洞負向斷言缺口已有可被反例推翻的證據。
- 探針只輸出布林、行號與程式檔指紋；供檢視的副本先去除測試 token 原值，不呼叫任何 SMTP／HTTP 服務。

### workerd 測試涵蓋

| 證據 | 檔案與行號 | 本次結果 |
| --- | --- | --- |
| 非空且一致的比對前提 | `tests/email.test.ts:40–47` | 通過 |
| 原始未遮罩 URL 控制組 | `tests/email.test.ts:49–54` | 通過 |
| 缺 SMTP 設定必須拋錯 | `tests/email.test.ts:57–62` | 通過 |
| Error.message 不含完整測試 token／URL | `tests/email.test.ts:64–80` | 通過 |
| console.warn 不含完整測試 token／URL | `tests/email.test.ts:82–91` | 通過 |
| Queue 的 warn／error 不含 token／URL，且 retry=1、ack=0 | `tests/email.test.ts:93–129` | 通過 |
| 有效 URL 的遮罩值與 callbackURL 語意 | `tests/email.test.ts:133–143` | 通過 |
| 不含 token 的 URL 維持不變 | `tests/email.test.ts:145–149` | 通過 |
| 非 URL fallback 的基本與完整測試值檢查 | `tests/email.test.ts:151–161` | 通過 |

所有防外洩檢查使用布林條件，避免失敗時藉由斷言回顯完整測試值。tokenFromUrl 的非空前提由 43–46 行的測試驗證；沒有聲稱它會對所有缺參數輸入拋錯。

## 紅證據的來源

Ada 讀取 Lin 保存的 `lin-s1/red.log`：14:08:06、1 failed／8 passed，共 9 案例；失敗在 `tests/email.test.ts:46`，診斷只有布林 false 與 true，沒有在該斷言輸出 token 值。

這是 Lin 的實際紅日誌，不是 Ada 本次重跑舊版。紅到綠之間另補 fallback 案例，因此綠結果為 10 案例；不把不同案例數描述成完全相同的測試集合。

## Ada 最後修改後自行執行的 gate

| 指令 | 開始時間 | 結果 |
| --- | --- | --- |
| `npx --no-install vitest run tests/email.test.ts` | 14:28:19 | 1 檔、10 案例通過，exit 0 |
| `npm test` | 14:28:28 | 10 檔、89 案例通過，exit 0 |
| `npm run lint` | 14:28:54 | exit 0，警告命中 0 |
| `npm run build` | 14:28:54 | exit 0 |
| `npx --no-install tsc -p tests/tsconfig.json --noEmit` | 14:28:59 | exit 0，型別錯誤 0 |
| `git diff --check` | 14:29:00 | exit 0 |

與 Q1-A 原完整 86 案例比對，現在 89 案例，淨增 3。仍保留 AI 遠端 binding 提示、Network connection lost、Vite 關閉逾時與 build 動態 import 提示，不把 exit 0 寫成沒有任何工具訊息。

自有日誌：`/Users/bs10081/.hermes/cache/scratch/foodwho-ada-s1/`，包括 `gates.json`、`gate-1.log` 至 `gate-6.log`、`source-proof.json`、`review-proof.json` 與快照。

## 下一段：Rigel 的 S1 獨立複核

- 唯讀程式；唯一可編輯 `docs/verify-plan-2026-10-26.md`，在末尾追加 S1 複核新節，保留歷史。
- 自行從真正的 fixture 解析比對值，確認非空前提、原始未遮罩反例、Error.message、warn、Queue error／retry、有效 URL 與 fallback 的證據，不照抄 Ada 的結果，也不以工具顯示的遮蔽值代替程式原值。
- 自行執行聚焦 email、完整測試與測試 TypeScript gate；附新時間、數字、結束碼與不含 token 原值的診斷。
- 只判定並更新原 Q1-A 的 token 測試缺口；不得提前做 Q1-B 或簽整體可部署，不再重做已核對的其他產品段落。
- 不修改 Worker、前端、測試、依賴、migration、設定或 Ada 日誌；不提交、部署、改 secret／ADMIN_EMAILS／基礎設施或寄真實信，不使用 claude 引擎。

本次證據只限隔離 workerd 與指定測試輸入。設定存在但真實 SMTP 故障、真正登入／收信、正式健康、正式 D1 race、DO alarm／Queue 復原與 Q1-B 瀏覽器互動仍未在本段執行；不把本地測試通過當成正式可用。
