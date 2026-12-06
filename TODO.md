# TODO

## 地點用詞巡檢（所有頁面都要是暨大／埔里，不可出現公館／臺電大樓／NTU／Taipei）

> 背景：app 已校園化為國立暨南國際大學（埔里）。所有地點／地區示例、placeholder、
> 預設地區、取貨點示例都應以暨大／埔里為單位。2026-12-06 已把 i18n 的
> `areaPlaceholder`／`defaultAreaPlaceholder` 從「公館／台電大樓」「Gongguan / NTU」
> 改為「暨大校園／埔里市區」「NCNU campus / Puli town」。以下逐頁巡檢確認無殘留。

巡檢清單（逐頁打開確認地點字眼）：

- [ ] `/` 探索（HomePage／FeedView／FilterBar）：地區 chips、area 篩選示例
- [ ] `/take` 接單（TakePage）：FilterBar 地區示例
- [ ] `/publish` 發布（Compose）：粗略地區 placeholder、area 欄、發布範圍示例
- [ ] `/orders` 訂單（OrdersView／OrderExtras）：取貨點／pickup 標籤示例
- [ ] `/me` 我的（Profile／ProfileForm／PickupPointsPanel）：預設瀏覽地區 placeholder、取貨點示例
- [ ] `/settings` 設定：defaultAreaPlaceholder、pickup 示例
- [ ] `/welcome`：驗證提示內的地點字眼
- [ ] `/login`：提示內的地點字眼
- [ ] `/terms`：條款內的地點字眼
- [ ] `/requests`：私人請求頁地点字眼
- [ ] `/admin`：儀表板地点字眼
- [ ] 元件級：PostCard、FeedView、Compose、OrdersView、OrderExtras、PickupPointsPanel、ProfileForm、Shell
- [ ] 后端 seed／migration 內的地點示例（pickup_points seed、area 預設）
- [ ] 全站搜尋殘留：`公館`、`台電`、`臺電`、`Gongguan`、`NTU`、`Taipei`、`doubleyonghe` 等

## 其他待辦

- [ ] 學生認證（inbound email）：migration 0019 已建表 `student_verifications`；
      待補：Email Worker（verify@shareby.cc 入站比對代碼＋From→自動標記）、
      `POST /api/me/verify-school`（產生代碼）、個人頁「學生認證」區塊、i18n。
      前置：Cloudflare dashboard 為 shareby.cc 開 Email Routing＋把 verify@ 路由到 foodwho worker。
- [ ] Web Push 實際送達驗證（需 VAPID keys＋真機）。
