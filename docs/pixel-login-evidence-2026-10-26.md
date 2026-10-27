# P2 登入 UI 證據（Pixel，2026-10-26）

範圍：`src/pages/Login.tsx`、`src/i18n/locales/{zh-TW,en}/auth.ts`。未動後端、依賴、secret、基礎設施，未寄信。

## 方法
- 隔離 Node HTTP 替身（暫存目錄 `pixel-login/server.mjs`），只實作 `GET /api/auth/get-session`（null）與 `POST /api/auth/sign-in/magic-link`，依 email 前綴回應：
  `unconf`→503+`EMAIL_NOT_CONFIGURED`（同 `worker/app.ts:36–40` 契約）、`bad`→400 JSON、`boom`→500 純文字、`other503`→503 其他 code、`net`→持續 `socket.destroy()` 至 `/__heal`、其餘→200。
- 內建瀏覽器掛載實際 build（基準 5291／修正後 5292）真實輸入與點擊；經 repo 的 better-auth client，沒有覆寫 authClient。
- better-auth client 錯誤型別：`{error:{...body, status, statusText}}`（`@better-fetch/fetch` index.js:534–540），故以 `error.status===503 && error.code==='EMAIL_NOT_CONFIGURED'` 判定；網路例外由 try/catch 接。

## 修正前（基準 build）
- 503：顯示通用「登入連結要求失敗」，無未啟用提示。
- 持續斷線：fetch reject 無 catch，按鈕 `disabled=true` 永久停在 sending，且無任何提示。
- 200：仍寫「本地開發時連結會顯示在 console」，頁尾仍有「bootstrap 連結」引導。

## 修正後（zh-TW／en 各跑）
| 情境 | 結果 | 按鈕 |
|---|---|---|
| 503 EMAIL_NOT_CONFIGURED | `role=alert`「登入信功能尚未啟用，請聯絡管理員…」（en: Sign-in email is not enabled yet…），無成功文案 | 可再按 |
| 400 | 通用錯誤 alert | 可重試 |
| 500（zh） | 通用錯誤 alert | 可重試 |
| 503 其他 code（zh） | 通用錯誤（不誤判為未啟用） | 可重試 |
| 持續斷線 | `role=alert`「無法連線，請檢查網路後再試一次。」 | 可重試 |
| 斷線復原後重按 | 轉為受理文案 | 停用（已受理） |
| 200 | `role=status`「已受理寄送要求…信件可能需要一點時間」，不稱已送達，無 console／bootstrap | 停用 |

請求證據（替身 log）：每次點擊恰一筆 `POST magic-link`；斷線案例共 3 筆 net（zh 2 次失敗＋1 次復原後成功，Chrome 對被中斷 POST 另有自動重送，故 log 筆數可能多於點擊數）。

## 結果
- `npm run build` exit 0；`npm run lint` exit 0（僅既有 `tests/notifications.test.ts:20` 警告）；`git diff --check` exit 0。
- `grep -n "console|bootstrap"` 於三檔無命中。

## 限制／未驗證
- 未連真實 Worker／SMTP／D1；503 body 是依 L1 契約手寫的替身。
- 無元件測試（repo 無 DOM 測試工具、不得加依賴）；未重跑 `npm test`（未動後端）。
- 螢幕閱讀器未實測。
- `errorCallbackURL` 的 `/login?error=1` 分支與點信件連結後的流程未在本段驗證。
- 刪除頁尾 bootstrapHint 與 `Link` import；`bootstrapHint` 語系鍵已移除，全 repo 無其他引用。
