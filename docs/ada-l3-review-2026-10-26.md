# L3 結單未知價格：Ada 本地複驗通過

- 查核者：Ada；日期：2026-10-26，Asia/Taipei。
- Repo：`/Volumes/eSSD/workspace/foodwho`；分支 `master`，HEAD `7b3b437`。
- 本報告只驗收 L3，不代替 Rigel 的最後獨立 gate，不授權提交或部署。

## 修改範圍的獨立證明

本次與 L2 快照比對，只有 `worker/routes/posts.ts`、`tests/posts.test.ts` 變更，以及 Ada 前次新增的 L2 報告。

- 將目前 `tests/posts.test.ts` 的 L3 新增區塊從記憶體字串移除後，SHA-256 與 L2 時完全相同。新增區塊為 156 行；原測試、fixture、claim／race 與安全斷言沒有被修改。
- 將目前 Worker 的 addLine 分支在記憶體還原為已讀過的 L2 原片段後，SHA-256 與 L2 時完全相同。證明產品修改僅限 `worker/routes/posts.ts:252–259`，沒有變更其他路由、合併規則、價格單位或 claim 行為。
- 比對只在記憶體進行，沒有還原工作樹、stash、修改既有程式或重新套用遷移。

原本 subtotal 為 null 時，後續已知價格會透過 `subtotal ?? 0` 重新變成數字。現在只有 subtotal 非 null 才加總；任何一筆未知價格都使該行維持 null。總額迴圈 `worker/routes/posts.ts:309–314` 未改：只加完整已知行，全未知 total 維持 null。

## 實際回歸覆蓋

Ada 已讀取 `tests/posts.test.ts:329–483`，並自行在 workerd 執行，不以靜態搜尋代替測試：

| 情境 | 斷言位置 | 結果 |
| --- | --- | --- |
| 同品項未知在前、已知在後 | 392–394 | subtotal／total 為 null，partial=true |
| 同品項已知在前、未知在後 | 409–411 | 同樣 subtotal／total 為 null，partial=true |
| 跨行混合 | 431–434 | 未知行為 null，另一完整行維持 30；total=30，partial=true |
| 全部已知、含數量計價 | 450–452 | subtotal／total=180，partial=false |
| 全部未知 | 466–468 | subtotal／total 為 null，不回報總額 0 |
| 已知零元 | 479–481 | subtotal／total=0，partial=false，不把零元當未知 |

加入順序由 `joinAt` 在隔離 D1 明確設定 created_at（354–370 行），不靠碰巧相同的毫秒時鐘；其 join API 必須先回 200。新 offer 必須先回 201。未改既有發文限流處理與登入測試前提。

### 紅證據的來源

Ada 讀取 Lin 實際保存的 `/private/var/folders/xb/dcdhjj2n0gb7vnhs44hz_tlr0000gn/T/opencode/lin-l3/red.log`：13:34:06 的聚焦測試為 2 failed／34 passed，失敗在 392 與 431 行，收到 subtotal=60 而非 null。

這是已檢視的 Lin 紅日誌，不是 Ada 本次重跑舊版。Ada 本次綠結果如下。

## Ada 自行執行的 gate

| 指令 | 開始時間 | 結果 |
| --- | --- | --- |
| `npx --no-install vitest run tests/posts.test.ts` | 13:39:43 | 1 檔、36 案例通過，exit 0 |
| `npm test` | 13:39:57 | 10 檔、86 案例通過，exit 0 |
| `npm run lint` | 13:40:21 | exit 0，沒有警告輸出 |
| `npm run build` | 13:40:22 | exit 0 |
| `npx --no-install tsc -p tests/tsconfig.json --noEmit` | 13:40:29 | exit 0，型別錯誤 0 |
| `git diff --check` | 13:40:31 | exit 0 |

比 L2 的完整 80 案例多 6 案例；聚焦 posts 由 30 增至 36。保留 AI binding 遠端資源提示、Network connection lost、Vite 關閉逾時與 build import 提示，不把測試 exit 0 描述成沒有工具警告。

Lin 的紅日誌另有測試替身主機 smtp.test.invalid 的 DNS 失敗與 Better Auth schema mismatch。不能因本次綠燈就宣稱這些日誌的根因已解決，交 Q1 個別記錄與區分。

本次指令日誌與範圍證明位於 `/Users/bs10081/.hermes/cache/scratch/foodwho-ada-l3/`，包括 `gates.json`、`gate-1.log` 至 `gate-6.log`、`scope-proof.json` 與目前快照。

## 尚未驗證與下一段

- 真實 Worker／正式 D1 結單端到端未執行。
- 本次沒有互動驗證前端 subtotal=null／partial 的呈現；此項交由 Rigel 的瀏覽器段補驗，不能由 API 成功推定畫面正確。
- 真實登入／收信、正式 D1 跨實例 race、正式 DO alarm／Queue 故障復原仍不在本輪執行範圍。
- P1、L1、P2、L2、L3 已通過 Ada 的本地分段驗收；整體發版仍需 Q1，不是現在即可宣稱可用或可部署。

Q1 分為兩個有界段落，維持串行：

1. **Q1-A：命令與 API／安全基線獨立複驗。** Rigel 自行跑聚焦 posts、完整測試、lint、build、測試 TypeScript gate、diff check，核對明細 claim、SMTP 503 零紀錄／零入隊、未知價格、admin 與 race 斷言。只在 `docs/verify-plan-2026-10-26.md` 末尾追加本輪新節，保留歷史，不修程式。不得提前簽可部署。
2. **Q1-B：掛載瀏覽器互動與整體 gate。** 待 Ada 複核 Q1-A 後另行交辦，獨立補驗 B1 姓名／狀態守門／可見錯誤、登入不誤報成功、subtotal=null／partial 呈現；最後才提出整體技術判定。可以使用隔離 HTTP 替身，但必須標示不是正式後端，且保留真實 authClient 與實際 DOM／請求證據。

只可編輯指定驗證報告，不覆寫 Ada 的日誌。正式 D1 的 0003 先前已確認套用：舊 B4 更新為 schema 前置確認，不盲目再 apply。正式健康與真正收信等分列未執行／待另輪，不用本地結果冒充正式可用。

本次只有報告寫入，未提交、部署、套用遷移、修改 secret／ADMIN_EMAILS 或其他基礎設施，未寄真實信。
