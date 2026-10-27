# Q1-A 安全證據缺口：Ada 複核與 S1 修正交辦

- 日期：2026-10-26，Asia/Taipei；查核者：Ada。
- Repo：`/Volumes/eSSD/workspace/foodwho`；HEAD `7b3b437`。
- 判定：Q1-A 的命令與已覆蓋 API 基線通過，但 token 防外洩的測試證據不通過。先補 S1，Q1-B 暫緩；不簽整體可部署。

## 更正前次驗收

Ada 先前「完整 token 比對已驗收」的判斷不正確，該部分撤回並改列待補驗。L1 的同步 503、零 verification／零入隊與 admin fail-closed 不因此被推翻；本次確認的是 token 測試斷言不足，不是已證實產品洩漏。

不修改舊報告的歷史內容。本報告與 `docs/verify-plan-2026-10-26.md:679–685` 的新節更正先前敘述。

## Ada 獨立重現

`node /Users/bs10081/.hermes/cache/scratch/foodwho-ada-q1-a/probe-token.mjs` 為 exit 0。

- 直接由磁碟讀取 `tests/email.test.ts`，使用 repo 的 TypeScript AST 解析常數與負向斷言。沒有手抄工具畫面中的字串，也沒有讀取 `.env` 或憑證存放區。
- `MAGIC_URL` 位於 13 行，`TOKEN` 位於 15 行；實際負向斷言共 3 處，在 56、65、101 行。
- 只輸出布林值與行號：URL 有非空 token；TOKEN 是遮蔽符號，並非 URL 中的完整測試 token。
- `constantMatchesUrlToken=false`。
- `unchangedUrlPassesCurrentNegative=true`：原始未遮罩 URL 原封不動仍會通過目前的「不含 TOKEN」條件。
- `unchangedUrlContainsActualToken=true`：正確使用 URL 中的測試 token 就能辨識這個反例。

因此 Rigel 提出的證據缺口成立。修正方向是建立可被未遮罩輸出推翻的測試，不是靠更多次綠燈掩蓋錯誤比對值。

另抽取 `worker/email/send.ts:30–37` 的真正 redactUrlToken 函式，在隔離 Node 執行器驗證：目前有效 URL 的輸出已移除原測試 token 並使用遮罩值；格式不合法 URL 的 fallback 也移除原測試 token。這只證明該函式兩條隔離路徑，不能代替 sendMail 的 error／warn 動態斷言，更不是正式收信或全面憑證安全證明。

探針未呼叫 Worker、D1、Queue 或 SMTP；沒有送出 HTTP 或郵件，也沒有在輸出／檔案中保存原 token 值。結果只包含布林值與行號，位於同目錄 `token-probe.json`。

## Q1-A 的命令與文件核對

Ada 已讀回 Rigel 的 `gates.json` 與實際日誌；本次沒有重新執行相同全套命令。程式檔與 Ada 前次 L3 快照相同，因此不是用舊結果替目前的新程式背書。

- 聚焦 posts：36 案例通過。
- 完整測試：10 檔、86 案例通過。
- 指定 6 項命令均 exit 0；lint 警告命中 0、測試型別錯誤 0。
- 仍保留 AI 遠端提示、Network connection lost、Vite 關閉逾時、build import 提示；舊紅日誌 DNS／schema 訊息未判因。
- 與 L3 快照比較，只新增 Ada 的 L3 報告與更新指定 QA 報告，產品／測試沒有被 QA 修改。
- 指定 QA 報告在追加前的歷史位元組前綴 SHA-256 與 L3 快照完全相同，確定只追加新節，沒有覆寫歷史。

Rigel 的日誌目錄：`/private/var/folders/xb/dcdhjj2n0gb7vnhs44hz_tlr0000gn/T/opencode/rigel-q1-a-20261026-134553/`。Ada 的讀回證明為 `foodwho-ada-q1-a/qa-readback.json`。

另外，Rigel 在 `docs/verify-plan-2026-10-26.md:677` 記錄非作者 claim 與 admin 未登入端點缺少專屬動態斷言。這些是目前覆蓋限制，不把靜態守門存在冒充動態覆蓋，也不在 S1 順手擴大產品或其他測試修改範圍。

## S1｜Lin：只補 token 安全測試證據

唯一可改檔案：`tests/email.test.ts`。

1. 先補布林形式的紅測試：比對值必須與 MAGIC_URL 中非空 token 一致；同時證明原始未遮罩 URL 會被偵測，而不是通過防外洩條件。不得在失敗輸出回顯完整 token。
2. TOKEN 必須從既有 MAGIC_URL 解析取得，驗證非 null／非空；不得手抄遮蔽符號、改成空字串或修改 MAGIC_URL 來迎合錯誤比對。
3. 保留並補強 Error.message、warn 輸出與 redactUrlToken 三條路徑。可使用布林 includes 檢查避免測試失敗輸出敏感值；不能只刪除斷言或增加永遠通過的條件。
4. 對遮罩函式補正向結構檢查，涵蓋有效 URL 與格式不合法 URL fallback；使用原輸入 token 驗證輸出確實不含它。不得僅以輸出不含遮蔽符號作為成功條件。
5. 最小修正後自行執行相關 email 測試、npm test、測試 TypeScript gate、lint、build、diff check，回報最新實際案例數、時間與結束碼，不照抄 86。
6. 只用隔離測試 binding／替身。不修改 Worker、其他測試、依賴、migration 或設定；如果真正補強的斷言揭露產品缺陷，回報具體證據給 Ada，不越過白名單自行修產品。
7. 不提交、部署、套用遷移、改 secret／ADMIN_EMAILS／基礎設施或寄真實信；不使用 claude 引擎。全程臺灣繁體中文，不輸出 token 或其他憑證值。

S1 完成後由 Ada 複驗，再請 Rigel 獨立複核這項證據，通過後才啟動 Q1-B。正式健康、真實登入／收信、正式 D1 race、DO alarm／Queue 復原仍未執行；不把本地結果當成正式可用。

本次唯讀產品／測試，只新增本報告與自有隔離探針證據；未提交、部署、改基礎設施或寄信。
