# Q1-B 連線阻擋：Ada 複核與待確認事項

日期：2026-10-26；Repo：`/Volumes/eSSD/workspace/foodwho`；HEAD：`7b3b437`。

## 判定

**Q1-B 維持 BLOCKED／未完成，整體可部署結論保留。**

Ada 已核對 Rigel 的 `docs/verify-plan-2026-10-26.md:763–819`，並另做既有主機位址的正常直連探針。主機 HTTP 200 不是內建 Browser 通過證據；B1、P2、L3 的產品互動仍全部未執行。

## Rigel 報告的複核

- 第 780–783 行記錄 loopback 導航遭阻擋、停留錯誤頁，以及主機端 GET 200；來源與判定有明確區分，沒有把網路層失敗當成登入／認領 API 的斷線案例。
- Ada 依報告的原歷史長度 77385 bytes，重新計算目前檔案的歷史前綴 SHA-256，與報告所列 `5fd31223853ecf0ad82e83ba6c5a371011a95d9991bcb2860bd4bf6df4c80ca5` 相同。
- Ada 本輪起始檢查 5199 無監聽，與 Rigel 的停止結果一致；沒有重新啟動或終止 Rigel 的處理程序。

## Ada 的獨立連線探針

1. 先在 Screen 面板的 Browser 分頁檢視目前頁面。工具告知先前閒置頁面已關閉，目前是 `about:blank`，因此不沿用舊元素參照。
2. 從主機既有 Tailscale CLI 的狀態解析，確認目前 IPv4 位址為 `100.66.38.77`；不是臆測網址或新建網域名稱。
3. 使用 repo 既有 Vite、React 與 Tailwind 外掛，啟動 `configFile:false` 的純前端伺服器。只綁定 `100.66.38.77:5199`，不載入 Cloudflare plugin、不啟動 Worker、不建立 API 替身，也不提交登入。
4. 主機端 GET `http://100.66.38.77:5199/login` 為 HTTP 200；`lsof` 確認自有 Node PID 64176 只監聽該 Tailscale 位址。
5. 同一個掛載 Browser 以 `agent_browser_open` 導航相同網址，工具仍回報 `ERR_SOCKS_CONNECTION_FAILED`，並標示 `blocked: OpenMausBot's own service`。
6. 導航後的 `agent_browser_snapshot` 顯示 `This site can’t be reached` 與相同錯誤，未載入 Foodwho。沒有登入、認領或訂單 API 請求序列可作驗收。

**可以確認：**只將自有伺服器從 loopback 改為主機既有 Tailscale 位址的正常直連，沒有解除此掛載 Browser 的連線阻擋。失敗發生在 Browser 到測試入口的連線層，尚未進入產品互動。

**不能推論：**所有瀏覽器都不可用、Foodwho 產品功能已失敗，或已定位 SOCKS／存取防護內部的實作原因。保留工具的阻擋原文，不猜測內部設定。

## 清理與範圍

- 本輪自有背景工作：`proc_8407686c1912`，PID 64176。
- 由 `process_manage` 停止，工具狀態為 `killed`；另以 `lsof` 複核 5199 剩餘監聽數為 0。沒有杜撰本輪伺服器的數字結束碼。
- 寫本報告前，與 S1 非憑證檔快照比對，差異仍只有既有的 `docs/ada-s1-review-2026-10-26.md` 與 Rigel 更新的 `docs/verify-plan-2026-10-26.md`；產品、測試與依賴的受檢檔案指紋未變。忽略產物與憑證檔不在此指紋證明範圍。
- 本輪只診斷連線，未重跑 Q1-A／S1 的測試；既有綠燈是先前證據，不冒稱新執行。
- 沒有更動持久化設定、存取防護、proxy、DNS 或基礎設施；沒有改用其他瀏覽器／電腦自動化路徑，沒有新建 public hostname。
- 未改產品程式、未提交、未部署、未套遷移、未連正式 Worker／D1／SMTP，也未寄真實信。

## 需要使用者確認的工作位置

目前不能在既定掛載 Browser 完成 Q1-B，暫不盲目重新派工。

請在 Screen 面板指定能合法存取隔離測試站的工作位置；若房間不能調整，請在 Ada 的 1:1 對話設定後再告知。需要的是可用且獲准的測試位置，不是關閉安全防護。未取得確認前，不新增公共主機名稱、不以代理或其他自動化路徑繞過阻擋。
