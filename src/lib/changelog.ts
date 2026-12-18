import { useEffect, useState } from 'react'

/**
 * Current Foodwho release metadata.
 * Keep in sync with `package.json`, `worker/routes/health.ts`, and `CHANGELOG.md`.
 */
export const APP_VERSION = '0.16.1-beta'
export const APP_VERSION_LABEL = `v${APP_VERSION}`
export const APP_STAGE = 'Beta'

const STORAGE_KEY = 'fw:changelog:seen'
const SEEN_EVENT = 'foodwho:changelog-seen'

export type ChangelogSectionKind = 'new' | 'improved' | 'fix'

export type ChangelogItem = {
  title: string
  detail: string
}

export type ChangelogSection = {
  kind: ChangelogSectionKind
  items: ChangelogItem[]
}

export type ChangelogRelease = {
  version: string
  stage: 'Beta'
  date: string
  title: string
  summary: string
  sections: ChangelogSection[]
}

const RELEASES_ZH: ChangelogRelease[] = [
  {
    version: 'v0.16.0-beta',
    stage: 'Beta',
    date: '2026-12-16',
    title: '團內聊天室與 Tokenbar AI 助理雙向同步、6 位數驗證碼登入',
    summary:
      '團員與團主現在有專屬團內聊天室，訊息會即時同步推播給同團已綁定的 AI 助理，AI 助理也能直接回寫團內聊天室並清楚標示代發身分；同時新增 6 位數驗證碼登入，讓 App 內建瀏覽器也能順暢登入。',
    sections: [
      {
        kind: 'new',
        items: [
          {
            title: '團內聊天室與 AI 助理雙向即時同步',
            detail:
              '只有已加入本團的團主與團員能進團內聊天室發言；在網頁發言會即時推播通知其他已綁定 AI 助理的團員，AI 助理回覆也會直接顯示在同一串聊天室並標示「由 AI 助理代使用者發言」。結單、取餐、付款與取消都會留下簡潔系統訊息，已取消的團自動轉為唯讀。',
          },
          {
            title: '6 位數驗證碼登入（支援 App 內建瀏覽器）',
            detail:
              '登入信現在同時提供 6 位數驗證碼（10 分鐘內有效）與登入連結，在 Muse 等 App 內建瀏覽器開啟時可直接輸入驗證碼原地登入，不再卡在跨瀏覽器跳轉。',
          },
          {
            title: 'Tokenbar 訊息來源識別標記與取消重下修正',
            detail:
              '透過 Foodwho 系統取得的聯絡與通知都會附帶可驗證來源標記，方便區分系統轉介與原本聯絡人；取消跟團訂單後立即釋放名額，本人與其他團員都能順利重新下單。',
          },
        ],
      },
    ],
  },
  {
    version: 'v0.15.0-beta',
    stage: 'Beta',
    date: '2026-12-15',
    title: 'AI 助理完整開團、套餐加價試算、即時編修菜單與私人求帶買',
    summary:
      '大幅擴充 AI 助理代辦能力：開團後可直接補改菜單免重開、支援主餐加購套餐與供應時段提醒、支援發起公開或指定對象的私人求帶買委託，以及兩段確認安全取消整團。',
    sections: [
      {
        kind: 'new',
        items: [
          {
            title: '開團後直接補改菜單，支援套餐配餐與供應時段提醒',
            detail:
              '團主開團後不用取消重開，可直接補上或更新菜單與共享店家菜單；主餐支援掛載套餐加價（例如配餐 A–E），下單預覽自動試算「單點＋配餐」總價、標示「參考價，以門市為準」，超過早餐／正餐供應時段也會主動提醒。',
          },
          {
            title: '支援公開與指定對象的私人「求帶買」委託',
            detail:
              'AI 助理現在不只可開順路團，也能發起求帶買委託單，或指定單一對象發送私人請求（只有對方看得到並可接單，不對外公開）。',
          },
          {
            title: '團主兩段確認取消整團與即時狀態結清',
            detail:
              '取消整團前會先列出受影響團員數與明細，經你明確確認後才執行；同時支援提早結單與一鍵標記結清。',
          },
        ],
      },
    ],
  },
  {
    version: 'v0.14.0-beta',
    stage: 'Beta',
    date: '2026-12-15',
    title: '全新引導體驗、全流程 AI 點餐分帳，以及 Muse × Tokenbar 原生串接',
    summary:
      '重構首次進站介紹與情境式新手引導，加入菜單分類、自然語言點餐、唸單腳本與拍收據分帳，並正式開放讓你的 Muse 幫你查團、安全下單與聯絡同團團員。',
    sections: [
      {
        kind: 'new',
        items: [
          {
            title: '全新「怎麼玩」介紹頁與未登入首頁導覽卡',
            detail:
              '第一次打開 Foodwho 就能 5 秒看懂順路團與委託單怎麼運作，不再一進站就被強制彈窗打斷；從好友分享的揪團連結進來依然零干擾直接點餐。',
          },
          {
            title: 'AI 幫我點、長菜單自動分類、電話唸單腳本與拍收據分帳',
            detail:
              '10 項以上長菜單自動分出鍋物、主食、小菜、飲料方便篩選；也能直接輸入「臭豆腐＋控肉飯不要香菜，預算 150 內」一鍵加入清單。團主更可一鍵複製「電話唸單版」，買完拍收據讓 AI 自動建議每個人實價餐費。',
          },
          {
            title: '支援 Muse AI 助理查團點餐與 Tokenbar 即時協調',
            detail:
              '跟團／開團後或隨時在「設定」頁，一鍵複製安裝指令貼給你的 Muse，即可完成帳號綁定與授權。AI 下單前一律先跟你確認品項與金額（支援試玩模式），不碰金流；開啟同團分享後，還能讓同團團員的 Muse 互相打招呼確認取餐進度。',
          },
        ],
      },
      {
        kind: 'improved',
        items: [
          {
            title: '全站視覺與深色模式質感大升級',
            detail:
              '頂部導覽列全面升級為 Apple 風格漸進式模糊，參考菜單與採購清單支援漸進模糊折疊與懸浮收合列，並補齊深色模式所有文字與輸入框對比度。',
          },
          {
            title: '更貼合實務的訂單與收款隱私體驗',
            detail:
              '收款帳號改為僅跑腿者單向分享給買家（聯絡方式維持雙向），已截止貼文的延長提示卡片只在截止後 30 分鐘內顯示，不再卡住訂單頁頂端。',
          },
        ],
      },
    ],
  },
  {
    version: 'v0.13.0-beta',
    stage: 'Beta',
    date: '2026-12-10',
    title: '自訂個人頭像與簡介、聊天室傳送圖片與 R2 7 天自動清理',
    summary: '個人檔案支援上傳專屬大頭貼與自我介紹，訂單聊天室新增圖片傳送與燈箱放大檢視，並建立 R2 暫存媒體 7 天自動清理機制。',
    sections: [
      {
        kind: 'new',
        items: [
          {
            title: '自訂個人頭像（支援手機裁切與 HEIC）＋ 自我介紹',
            detail:
              '在「我的」頁面可上傳、置換或移除大頭貼（自動方形裁切與 512px 壓縮），並編輯 160 字以內自我介紹；頭像會同步顯示於首頁、貼文、留言、訂單、信譽卡與聊天室。',
          },
          {
            title: '訂單聊天室傳送圖片與燈箱預覽',
            detail:
              '對話中可附上餐點實拍、菜單或取餐位置照片，送出前支援縮圖預覽與移除，訊息氣泡點擊可放大檢視，過期圖片會顯示友善佔位提示。',
          },
        ],
      },
      {
        kind: 'improved',
        items: [
          {
            title: 'R2 媒體生命週期管理（最多保留 7 天）',
            detail:
              '聊天室暫存圖片設定 7 天自動過期並由排程自動清除；更換或移除個人頭像時立即刪除舊檔，避免耗盡本地或雲端儲存額度。',
          },
        ],
      },
    ],
  },
  {
    version: 'v0.12.1-beta',
    stage: 'Beta',
    date: '2026-12-10',
    title: '地區分類標準化、店名誤植防呆與篩選列收斂',
    summary: '徹底解決餐廳店名與校名混進地區篩選的問題，發布頁改為一鍵點選分區膠囊，並將重複的學院下拉選單收斂至統一分區篩選列。',
    sections: [
      {
        kind: 'improved',
        items: [
          {
            title: '依分頁情境拆分「校內分區」與「開放市場生活圈」',
            detail:
              '校內分頁統一顯示標準取貨分區（管理學院、科技學院、圖書館、學生宿舍等），開放市場改顯示生活圈層級（埔里市區、暨大周邊、桃米、公館等），不再把校內大樓或重複校名混入開放市場。',
          },
          {
            title: '發布頁改為一鍵點選分區膠囊並收斂學院下拉選單',
            detail:
              '發文選地點不再需要手動打字，點選對應範圍的標準分區即可完成；探索頁也移除右側重複的學院下拉選單，畫面更精簡。',
          },
        ],
      },
      {
        kind: 'fix',
        items: [
          {
            title: 'AI 擷取與寫入／讀取三層防呆，徹底擋掉誤植店名',
            detail:
              '發文寫入、AI 欄位擷取與地區篩選列全面比對店家清單與餐飲名稱規則，防止餐廳或手搖飲店名出現在地區篩選列。',
          },
        ],
      },
    ],
  },
  {
    version: 'v0.12.0-beta',
    stage: 'Beta',
    date: '2026-12-10',
    title: '極簡減法設計系統升級與跨裝置瀏覽器體驗重構',
    summary: '全面精簡版面雜訊、釐清買家與跑腿者動線，並針對 iPhone Safari、Android Chrome、桌機 Chrome 與 Mac Safari 全面優化觸控與對比度。',
    sections: [
      {
        kind: 'improved',
        items: [
          {
            title: '首頁與探索動態做減法：重要順路團一眼看見',
            detail:
              '移除上方佔空間的大型橫幅，將篩選列收斂為單一橫向滑動條，電腦版升級為雙欄卡片格線；每張貼文卡精簡為「發起人／狀態」、「店家與時間名額」、「主要操作」三大區域，次要動作收入右上角選單。',
          },
          {
            title: '跨裝置與跨瀏覽器操作手感全面統一',
            detail:
              '全面補齊手機安全區間距、44px 舒適觸控按鈕、防止 iPhone Safari 點擊輸入框自動放大的字體設定，以及桌機鍵盤聚焦外框與手型游標。',
          },
          {
            title: '清除介面原生表情符號，改用統一向量圖示',
            detail:
              '將貼文、訂單與回饋按鈕上的雜亂表情符號替換為一致的向量圖示，在淺色與暖炭黑深色模式下都更乾淨好讀。',
          },
        ],
      },
    ],
  },
  {
    version: 'v0.11.0-beta',
    stage: 'Beta',
    date: '2026-12-09',
    title: '支援「已先付清」標記與面對面下單代登記',
    summary: '還沒去買但同學已經先給錢了？現在可以一鍵標記已先收款，也能幫面對面口頭點餐的同學一起記進採購清單！',
    sections: [
      {
        kind: 'new',
        items: [
          {
            title: '訂單新增「💰 已先付清」標記（獨立於購買與取餐進度）',
            detail:
              '還沒出發購買前若買家已先付現或轉帳，跑腿者可在訂單卡片點一下「標記已收款」，買家與採購清單會同步顯示「已先付清」徽章，面交不再重複收錢。',
          },
          {
            title: '採購清單支援「面對面代登記」＋ 預付狀態切換',
            detail:
              '開團者可在採購清單幫旁邊口頭點餐的同學登記姓名、餐點、備註與是否已先付清，複製採購清單時也會自動標註 [已付]。',
          },
        ],
      },
    ],
  },
  {
    version: 'v0.10.0-beta',
    stage: 'Beta',
    date: '2026-12-09',
    title: '校園共享店家 Wiki、公開許願池與意見回饋系統、菜單同步管理與採購合計修正',
    summary: '把 Foodwho 變成大家一起共創的校園平台：一起投票維護最新菜單、許願下個功能，採購清單計算也更準確。',
    sections: [
      {
        kind: 'new',
        items: [
          {
            title: '校園共享店家 Wiki ＋ 社群加權投票共治',
            detail:
              '全新「共享店家」專區讓全校同學一起維護周邊店家的正式店名、Google Maps 連結與最新菜單！提案達到共識票數會自動更新生效，最近 30 天內有在該店消費結清的同學投票權重 ×2。',
          },
          {
            title: '全站意見回饋抽屜 ＋ 公開「校園許願池」投票板',
            detail:
              '從右上角「快速偏好」或更新紀錄頁隨時可回報問題或公開許願新功能，全校同學可對許願按 +1 投票；開發者處理完成或回覆時會透過站內通知與 Telegram 通知你。',
          },
          {
            title: '關鍵時刻微回饋',
            detail:
              '剛完成訂單結清或遇到載入異常時，提供一鍵輕量回饋選項，不彈窗打斷操作也能快速反映體驗。',
          },
        ],
      },
      {
        kind: 'improved',
        items: [
          {
            title: '「我的常用店家」同步顯示菜單原圖與餐點清單',
            detail:
              '編輯常用店家時會直接帶出過去上傳過的菜單原圖縮圖與共享餐點清單，可就地新增或調整品項與價錢。',
          },
        ],
      },
      {
        kind: 'fix',
        items: [
          {
            title: '修正採購清單未將團主自己的餐點納入合計',
            detail:
              '採購清單現在會正確計算團主自己點選的餐點金額，預估合計與各項小計一致不再漏算。',
          },
        ],
      },
    ],
  },
  {
    version: 'v0.9.0-beta',
    stage: 'Beta',
    date: '2026-12-09',
    title: '常用店家管理、遊戲化新手實戰教學、AI 地區自動合併與深色模式升級',
    summary: '個人工具箱更完整、新手上手只要 20 秒、首頁地區篩選不再重複雜亂，夜間深色模式也更清晰好讀。',
    sections: [
      {
        kind: 'new',
        items: [
          {
            title: '「我的常用店家」管理（支援編輯正式店名與 Google Maps 連結）',
            detail:
              '在「我的」頁面可集中管理收藏與曾開過團的店家，隨時修正正式店名、貼上精準的 Google Maps 連結或線上菜單網址；修改店名時會自動保留舊別名，搜尋依然找得到。',
          },
          {
            title: '全新互動式「遊戲化新手實戰教學 ＋ 介面聚光燈」',
            detail:
              '直接圈出畫面上的關鍵按鈕（發布、訂單、聊天室），再帶你用 20 秒完整體驗一輪零風險的模擬點餐、快捷回覆與確認結清流程；每個步驟皆可隨時跳過。',
          },
          {
            title: '「我的取貨點」新增永久刪除功能',
            detail:
              '除了停用與恢復使用外，現在可以直接刪除不需要的取貨點（附防誤觸確認），且不會影響過往歷史貼文。',
          },
        ],
      },
      {
        kind: 'improved',
        items: [
          {
            title: 'AI 自動合併重複地區標籤',
            detail:
              '系統會自動整理並合併同義或帶有房號、過長前綴的地區名稱（例如將各種管院房號統一收斂為「管理學院」），讓地區篩選更精簡好找。',
          },
          {
            title: '外觀主題支援「淺色｜系統｜深色」三段切換',
            detail:
              '右上角「快速偏好」新增「系統」選項，可自動跟隨裝置與 Telegram 外觀即時切換。',
          },
        ],
      },
      {
        kind: 'fix',
        items: [
          {
            title: '全面強化深色模式對比度與可讀性',
            detail:
              '修正深色模式下分頁軌道、篩選膠囊、懸停按鈕與輔助文字對比不足的問題，夜間瀏覽更舒適。',
          },
        ],
      },
    ],
  },
  {
    version: 'v0.8.0-beta',
    stage: 'Beta',
    date: '2026-12-09',
    title: '首頁近期成交動態牆、極簡頂部導覽列、智慧訂單分頁與 Google 地圖按鈕修正',
    summary: '讓首頁更聚焦在「現在就能點」的團購、離峰也有熱度，訂單與導覽操作全面更清爽順手。',
    sections: [
      {
        kind: 'new',
        items: [
          {
            title: '首頁「進行中主舞台 ＋ 近期成交動態牆」',
            detail:
              '開放中的開團與求代買維持上方完整卡片；已認領與已結單濃縮為底部精簡的「近期成交動態」清單（預設露出 3 筆，超過可展開），離峰沒有進行中團購時則顯示暖場邀請並自動展開最近 5 筆成交紀錄。',
          },
          {
            title: '成交動態一鍵「點這家」快速開團',
            detail:
              '看到同學剛買完某家好店，直接點右側「點這家」就能帶入店名跳轉發布頁，並自動載入該店家的 Google 地圖連結與共享菜單。',
          },
          {
            title: '即時活躍度標籤（本週媒合數與在線人數）',
            detail:
              '首頁上方新增本週已媒合單數與即時在線人數標籤，點一下就能快速滑動到近期成交動態，隨時掌握校園最新動態。',
          },
        ],
      },
      {
        kind: 'improved',
        items: [
          {
            title: '統一手機與電腦版極簡頂部導覽列',
            detail:
              '將語言、自動翻譯、深淺色主題、快速導覽與更新紀錄收進右上角「快速偏好」選單，頂部只保留聊天室、通知與快速偏好三顆圖示，手機與 Telegram Mini App 不再擁擠裁切。',
          },
          {
            title: '「我的訂單」智慧切換分頁與歷史訂單摺疊',
            detail:
              '開啟訂單頁會自動跳到目前有進行中訂單的分頁（不再一律停在「我買的」）；「我買的」與「我幫買」皆將已結清／已取消的歷史訂單摺疊成精簡清單，有進行中訂單時畫面更專注，點任一歷史訂單即可展開完整明細或評價。',
          },
        ],
      },
      {
        kind: 'fix',
        items: [
          {
            title: '修正開團後找不到 Google Maps 按鈕',
            detail:
              '貼文卡片與貼文詳情頁現在只要有店家名稱，一律清楚顯示「Google Maps」開啟按鈕，無論是瀏覽器或 Telegram Mini App 都能直接開啟導航。',
          },
        ],
      },
    ],
  },
  {
    version: 'v0.7.0-beta',
    stage: 'Beta',
    date: '2026-12-08',
    title: '獨立聊天室、收款與聯絡方式安全分享、線上人數與店家自動菜單',
    summary: '根據同學實際使用回饋全面進化：找對話更輕鬆、轉帳聯絡更安心、開團選店與取單時間更直覺。',
    sections: [
      {
        kind: 'new',
        items: [
          {
            title: '獨立聊天室（頂部未讀紅點直達）',
            detail:
              '不用再到處翻訂單找對話！點選頂部聊天氣泡（或桌機左側欄「聊天室」）就能一次檢視全部進行中與歷史訂單對話，支援 AI 情境快捷回覆、自動翻譯與未讀提醒。',
          },
          {
            title: '自訂銀行收款帳號與聯絡方式（預設關閉、同意才分享）',
            detail:
              '在「我的」或「設定」加密存好常用銀行代碼、帳號、手機、LINE 或 IG；需要時再於單筆訂單或聊天室手動開啟分享（也可隨時收回），訂單結清 24 小時後自動隱藏以保護隱私。',
          },
          {
            title: '輸入店家自動帶出地圖連結與可點選餐點清單',
            detail:
              '發布時直接輸入店名就能搜尋已建立的店家，點選後自動帶出 Google 地圖連結與共享餐點清單，點一下就能加入自己的品項或讓團員直接點餐。',
          },
          {
            title: '新增「預計取單時間」設定',
            detail:
              '開團與求代買皆可設定預計取單／取餐時間（支援快速預設與貼文自動辨識），貼文卡、訂單與 Telegram 卡片都會清楚標示。',
          },
          {
            title: '即時線上人數顯示',
            detail:
              '首頁上方新增即時線上人數徽章，一眼就知道現在有多少同學正線上逛團，同一帳號開多分頁不會重複計算。',
          },
        ],
      },
      {
        kind: 'improved',
        items: [
          {
            title: '「有人可以幫忙」提醒大幅強化',
            detail:
              '有人點「我可以幫忙」時會立刻送出站內通知、推播與 Telegram 提醒，並在貼文頁最上方顯示醒目的挑選橫幅，點一下就能選定代買人。',
          },
          {
            title: '重設計同團批次進度面板',
            detail:
              '依真實購買流程重新排列為「① 開始購買 → ② 送達取貨點 → ③ 全部結清」，把「只發進度通知（不改狀態）」清楚分開並加入快速預計到達時間按鈕。',
          },
        ],
      },
      {
        kind: 'fix',
        items: [
          {
            title: '修正「願意幫忙的人」清單誤顯示原 PO',
            detail:
              '求代買認領後，「願意幫忙的人」不再誤列原 PO，並會替已選定的代買人加上標記。',
          },
        ],
      },
    ],
  },
  {
    version: 'v0.6.0-beta',
    stage: 'Beta',
    date: '2026-12-08',
    title: '彈性延長或提早截止、智慧快捷回覆與站內更新紀錄',
    summary: '開團時間更好掌控，聊天回覆更懂情境，並加入 Beta 版本顯示與更新紀錄頁面。',
    sections: [
      {
        kind: 'new',
        items: [
          {
            title: '自由延長截止時間、提早截止與延長重開',
            detail:
              '團主與發起人現在可在貼文卡片、貼文頁或「我的訂單」中，快速延長截止時間 +15 分鐘、+30 分鐘、+1 小時或自訂時間，收齊了也能隨時「提早截止」。就算剛錯過截止時間，點一下延長就能馬上重新開放接單！',
          },
          {
            title: '站內 Beta 版本與更新紀錄',
            detail:
              '在系統裡直接就能檢視 Foodwho 目前的 Beta 版本號碼與歷次更新重點，每次推出新功能不再需要到處問。',
          },
          {
            title: 'AI 懂對話的智慧快捷回覆',
            detail:
              '不管在 Telegram 通知或站內訂單對話窗，系統都會依照剛剛的對話內容、訂單進度，以及你是跑腿者還是買家，自動推薦 2～3 句最貼近當下的短回覆，點一下就能秒回。',
          },
          {
            title: '在 Telegram 直接滑動回覆就能聊天',
            detail:
              '收到訂單訊息通知時，不用特地打開 Mini App——直接在 Telegram 滑動回覆該則訊息（或點「直接打字回覆」），訊息立刻送到訂單對話窗。',
          },
          {
            title: '順路團與求代買皆可設定跑腿費（預設 0 元）',
            detail:
              '現在不論開順路團或發求代買都能自由設定跑腿費（預設 NT$0，附 $0／$15／$30 快速鍵），發文後開放期間也能隨時修改。',
          },
          {
            title: 'Telegram 群組指令上線（免管理員權限）',
            detail:
              '把 @foodwho_bot 拉進群組即可使用 /feed@foodwho_bot 看開放中的團、/orders@foodwho_bot 私訊自己的訂單卡片，以及 /help@foodwho_bot 檢視群組教學。',
          },
        ],
      },
      {
        kind: 'fix',
        items: [
          {
            title: '清理重複的跟團通知',
            detail: '有人跟團時若已送上即時互動卡片，就不再多跳一則重複的純文字通知。',
          },
          {
            title: '改善 Telegram Mini App 登入流程',
            detail: '登入或綁定帳號後會立刻切換為已登入狀態，不用再手動重新整理，也修復偶發的驗證失敗。',
          },
        ],
      },
    ],
  },
  {
    version: 'v0.5.0-beta',
    stage: 'Beta',
    date: '2026-12-07',
    title: 'Telegram Mini App、深色模式與全面提速',
    summary: '不用離開 Telegram 就能完成開團、接單與追蹤，全站支援護眼深色模式並大幅提升操作流暢度。',
    sections: [
      {
        kind: 'new',
        items: [
          {
            title: 'Foodwho Telegram Mini App 登場',
            detail:
              '在 @foodwho_bot 點左下角「開啟 Foodwho」即可先匿名逛團；準備點餐或開團時，可輸入 6 位數驗證碼綁定既有 Email 帳號，或直接用 Telegram 快速開始。',
          },
          {
            title: 'Telegram 單一互動訂單卡片',
            detail:
              '訂單進度更新時會直接在私訊原地更新同一張卡片，點按鈕即可推進「開始購買 → 填寫實價 → 抵達取貨點 → 取餐結清」。',
          },
          {
            title: '在任何群組貼出即時團購卡片（雙模式任選）',
            detail:
              '在群組輸入 @foodwho_bot 或從貼文點分享，即可貼出即時更新人數的團購卡片；求代買還可自由選擇「快速搶單」或「進 App 確認後再接單」。',
          },
          {
            title: '全站暖炭黑深色模式與新品牌標誌',
            detail:
              '支援淺色／深色／依系統設定，在 Telegram 內自動同步深淺主題，並換上重新設計的 Foodwho 標誌與介面圖示。',
          },
        ],
      },
      {
        kind: 'improved',
        items: [
          {
            title: '切換頁面與操作全面提速',
            detail: '切換分類不再閃白畫面，點進貼文、推進狀態與傳送訊息即時反應，滑起來更順手。',
          },
        ],
      },
    ],
  },
  {
    version: 'v0.4.0-beta',
    stage: 'Beta',
    date: '2026-12-06',
    title: '校園版升級：菜單拍照、雙語翻譯、公開留言與訂單聊天室',
    summary: '專為校園情境打造的全套互動體驗，看菜單、跨語言溝通、追蹤與評價一次到位。',
    sections: [
      {
        kind: 'new',
        items: [
          {
            title: '拍菜單自動辨識 ＋ 保留清晰原圖',
            detail:
              '上傳菜單照片就能自動整理出品項與價格，同時保留可放大檢視的原圖，也支援附上店家線上菜單連結。',
          },
          {
            title: '發文後隨時編輯內容與菜單',
            detail: '貼文開放期間，發起人可隨時補菜單、調整名額或修改說明。',
          },
          {
            title: '全站中英自動翻譯',
            detail:
              '貼文、餐點品項、留言與訂單對話皆可即時中英互譯，可在設定開啟自動翻譯或單則點按鈕翻譯。',
          },
          {
            title: '公開留言、訂單專屬聊天室與雙向評價',
            detail:
              '跟團前可公開留言發問或點表情互動；成單後提供買家與跑腿者兩人專屬聊天室，結清後可互相給星等評價累積校園信譽。',
          },
          {
            title: '暨大學生身分雙軌認證與學院標籤',
            detail:
              '支援學校信箱 6 位數驗證碼與回信認證，並以暨大各學院作為社群標籤，找同棟大樓的順路團更快。',
          },
        ],
      },
    ],
  },
  {
    version: 'v0.3.0-beta',
    stage: 'Beta',
    date: '2026-11-01',
    title: '隱私保護升級與友善社群守則',
    summary: '強化買賣雙方保障與個人資料隱私，打造更安心的校園代買互助環境。',
    sections: [
      {
        kind: 'improved',
        items: [
          {
            title: '更合理的取消與婉拒規則',
            detail: '明確區分開團者、買家與跑腿者的取消時機，減少買好餐後臨時跑單的困擾。',
          },
          {
            title: '進階隱私保護與檢舉／封鎖機制',
            detail: '未登入訪客不會看到私人取貨點與詳細品項，訂單結束後自動隱藏取貨細節，並提供檢舉與封鎖工具。',
          },
        ],
      },
    ],
  },
  {
    version: 'v0.2.0-beta',
    stage: 'Beta',
    date: '2026-10-28',
    title: '完整「我的訂單」追蹤與開放市場',
    summary: '從下單到面交結清一目了然，讓全校同學都能輕鬆依地區瀏覽與加入。',
    sections: [
      {
        kind: 'new',
        items: [
          {
            title: '全新「我的訂單」雙角色追蹤頁',
            detail: '清楚切換「我買的」與「我幫買」，完整記錄購買中、實付餐費、送達取貨點與結清時間軸。',
          },
          {
            title: '開放市場、自訂取貨點與名額上限',
            detail: '不再受限特定社群，可建立常用取貨點，開團也能設定人數上限防超收。',
          },
        ],
      },
    ],
  },
  {
    version: 'v0.1.0-beta',
    stage: 'Beta',
    date: '2026-10-19',
    title: 'Foodwho Beta 首次上線',
    summary: '校園順路代買與揪團平台誕生，免抽成、免密碼登入、貼一段話就能開團。',
    sections: [
      {
        kind: 'new',
        items: [
          {
            title: '順路團與求代買媒合',
            detail: '出門順路開一團讓大家 +1，或發求代買請順路同學幫忙帶一份。',
          },
          {
            title: 'AI 智慧填表與自動整理採購清單',
            detail: '整段文字貼上即自動抓出店家、截止時間、地點與品項，並自動彙整所有人的點餐清單。',
          },
          {
            title: '免密碼 Email 登入與自動截止提醒',
            detail: '點信箱登入連結即可使用，截止時間一到自動結單並寄信提醒大家。',
          },
        ],
      },
    ],
  },
]

const RELEASES_EN: ChangelogRelease[] = [
  {
    version: 'v0.16.0-beta',
    stage: 'Beta',
    date: '2026-12-16',
    title: 'Group Chatroom ↔ Tokenbar bidirectional sync & 6-digit login code',
    summary:
      'Adds a members-only Group Chatroom synced in real time with bound Tokenbar AI assistants (with clear agent-proxy attribution), plus 6-digit email sign-in codes for smooth in-app browser login.',
    sections: [
      {
        kind: 'new',
        items: [
          {
            title: 'Members-only Group Chatroom synced with AI assistants',
            detail:
              'Host and joined members can coordinate in a dedicated group chatroom. Web messages automatically notify other bound members’ assistants via Tokenbar, and assistant replies appear in the same thread labeled with the assistant and user name. Status updates leave concise system notices, and cancelled groups become read-only.',
          },
          {
            title: '6-digit email sign-in code for in-app browsers',
            detail:
              'Sign-in emails now include both a 10-minute 6-digit code and a magic link, allowing seamless sign-in inside in-app browsers like Muse without switching apps.',
          },
          {
            title: 'Verifiable Tokenbar trace tags & cancel-then-reorder fix',
            detail:
              'Foodwho-sourced Tokenbar messages carry verifiable trace tags for clear attribution, and cancelling an order now cleanly releases capacity for both the same user and other members.',
          },
        ],
      },
    ],
  },
  {
    version: 'v0.15.0-beta',
    stage: 'Beta',
    date: '2026-12-15',
    title: 'AI Assistant full hosting, combo pricing, live menu editing & private errand requests',
    summary:
      'Expands AI assistant workflows: edit menus on open group runs without recreating them, calculate main + combo set-meal totals with serving-hour warnings, create public or private target-only errand requests, and safely cancel groups with two-step confirmation.',
    sections: [
      {
        kind: 'new',
        items: [
          {
            title: 'Live menu editing, combo/set-meal pricing & serving-hour alerts',
            detail:
              'Hosts can add or update group and shared store menus without cancelling the run. Main items support combo add-ons (e.g. A–E), automatically calculating base + combo totals, showing reference-price notices, and warning when ordering outside breakfast/meal hours.',
          },
          {
            title: 'Public & private target-only buy-for-me requests',
            detail:
              'Assistants can now create both open campus errand requests and private requests addressed to a specific person (only visible and acceptable by the recipient).',
          },
          {
            title: 'Two-step group cancellation & full host lifecycle',
            detail:
              'Cancelling a group previews affected participants first and requires explicit confirmation, alongside early-close and settlement actions.',
          },
        ],
      },
    ],
  },
  {
    version: 'v0.14.0-beta',
    stage: 'Beta',
    date: '2026-12-15',
    title: 'Smarter onboarding, end-to-end AI ordering & splitting, and Muse × Tokenbar support',
    summary:
      'Introduces a welcoming /about explainer and non-intrusive tips, adds menu category filters, natural-language AI ordering, phone callout scripts, receipt-photo bill splitting, and native Muse agent support via MCP and Tokenbar.',
    sections: [
      {
        kind: 'new',
        items: [
          {
            title: 'New /about product intro & dismissible home welcome card',
            detail:
              'First-time visitors understand Group Runs and Errand Requests in 5 seconds without forced popups, while shared group links stay instant and distraction-free.',
          },
          {
            title: 'AI natural-language ordering, menu categories, callout script & receipt splitting',
            detail:
              'Long menus automatically show category pills; type naturally with a budget cap to auto-fill your cart. Hosts can copy a ready-to-read phone callout script and snap a receipt photo to auto-suggest actual meal prices.',
          },
          {
            title: 'Muse AI agent ordering & Tokenbar group coordination',
            detail:
              'Copy a 1-click setup prompt in Settings (or after your first order) to connect your Muse. Orders always require your two-step confirmation, payments stay between humans, and opted-in group members can let their agents coordinate pickup.',
          },
        ],
      },
      {
        kind: 'improved',
        items: [
          {
            title: 'Progressive blur polish & full dark-mode contrast audit',
            detail:
              'Upgraded the top navigation bar with Apple-style progressive blur, added collapsible menus and order sheets with sticky collapse headers, and fixed dark-mode contrast across all tints and inputs.',
          },
          {
            title: 'One-way payout sharing & cleaner expired cutoff controls',
            detail:
              'Payout accounts now auto-share only from runner to buyer (contact sharing remains two-way), and closed group cutoff banners hide automatically 30 minutes after cutoff or once buying begins.',
          },
        ],
      },
    ],
  },
  {
    version: 'v0.13.0-beta',
    stage: 'Beta',
    date: '2026-12-10',
    title: 'Custom Profile Avatars & Bio, Chat Image Sharing & 7-Day R2 Retention',
    summary: 'Upload custom cropped profile avatars and a short bio, share photos in 1-on-1 order chats with lightbox zoom, and automatically purge chat media after 7 days.',
    sections: [
      {
        kind: 'new',
        items: [
          {
            title: 'Custom profile avatars (square crop & HEIC support) + Bio',
            detail:
              'Upload, replace, or remove your profile avatar in Profile (auto-cropped and resized to 512px) and add a 160-character bio. Avatars appear across the feed, post pages, comments, orders, reputation cards, and chats.',
          },
          {
            title: 'Order chat image sharing & lightbox viewer',
            detail:
              'Send compressed photos in 1-on-1 order chats with a staged preview before sending, tap-to-zoom lightbox viewing, and clear expired placeholders.',
          },
        ],
      },
      {
        kind: 'improved',
        items: [
          {
            title: 'R2 storage lifecycle & 7-day retention',
            detail:
              'Chat photos automatically expire and purge from R2 and D1 after 7 days, while replaced or removed avatars are deleted immediately.',
          },
        ],
      },
    ],
  },
  {
    version: 'v0.12.1-beta',
    stage: 'Beta',
    date: '2026-12-10',
    title: 'Standardized Area Taxonomy, Store-Name Guardrails & Unified Filter Strip',
    summary: 'Prevents restaurant names and duplicate school labels from leaking into area filters, upgrades Publish to one-tap zone chips, and consolidates the redundant college dropdown.',
    sections: [
      {
        kind: 'improved',
        items: [
          {
            title: 'Scope-aware Campus Zones vs. Open Market neighborhoods',
            detail:
              'School tabs show clean campus pickup zones while Open Market shows neighborhood-level areas, mapping campus landmarks cleanly instead of mixing granularities.',
          },
          {
            title: 'One-tap area chips in Publish & unified Explore filter bar',
            detail:
              'Replaced free-text area typing with one-tap preset chips synced to School / Open Market scope, and merged the redundant college dropdown into the unified filter strip.',
          },
        ],
      },
      {
        kind: 'fix',
        items: [
          {
            title: 'End-to-end store-name & noise filtering',
            detail:
              'AI extraction, post creation/editing, and area clustering now reject store and restaurant names so area filters stay clean.',
          },
        ],
      },
    ],
  },
  {
    version: 'v0.12.0-beta',
    stage: 'Beta',
    date: '2026-12-10',
    title: 'Subtraction-First UI Design System & Cross-Browser Polish',
    summary: 'Removed visual clutter across the feed and shell, clarified buyer and runner flows, and tuned touch targets, focus rings, and safe areas for iPhone Safari, Android Chrome, PC Chrome, and Mac Safari.',
    sections: [
      {
        kind: 'improved',
        items: [
          {
            title: 'Cleaner Explore feed & 3-zone Post Cards',
            detail:
              'Removed the oversized home banner so open runs appear immediately above the fold, consolidated filters into a single scrollable strip, upgraded desktop feeds to a 2-column grid, and tucked secondary actions into a clean overflow menu.',
          },
          {
            title: 'Cross-browser & mobile ergonomics',
            detail:
              'Added consistent 44px touch targets, safe-area inset handling, 16px mobile inputs to prevent iOS Safari auto-zoom, crisp focus-visible rings, and consistent SVG icons replacing raw UI emojis.',
          },
        ],
      },
    ],
  },
  {
    version: 'v0.11.0-beta',
    stage: 'Beta',
    date: '2026-12-09',
    title: 'Prepaid Badge & In-Person Walk-Up Order Recording',
    summary: 'Track upfront payments before heading out to buy, and log face-to-face classmate orders right inside your Order Sheet.',
    sections: [
      {
        kind: 'new',
        items: [
          {
            title: 'Upfront "Prepaid" toggle on active orders',
            detail:
              'Runners can mark an order as prepaid at any active stage without prematurely settling it; both sides and the Order Sheet display a clear Prepaid badge.',
          },
          {
            title: 'In-person walk-up recording in Order Sheet',
            detail:
              'Hosts can log walk-up classmate orders with name, dish, custom notes, price, and prepaid status — automatically included when copying the shopping list.',
          },
        ],
      },
    ],
  },
  {
    version: 'v0.10.0-beta',
    stage: 'Beta',
    date: '2026-12-09',
    title: 'Campus Store Wiki & Voting, Feedback & Public Wishlist, Synced Store Menus & Order Sheet Fix',
    summary: 'Co-build Foodwho together: vote on campus store menus, upvote features in the public wishlist, manage synced menus, and get accurate order sheet totals.',
    sections: [
      {
        kind: 'new',
        items: [
          {
            title: 'Campus Store Wiki + weighted community voting',
            detail:
              'Browse and co-maintain campus stores, Maps links, and menus at /stores. Proposals auto-apply upon reaching consensus, and recent buyers at that store get ×2 vote weight.',
          },
          {
            title: 'In-app Feedback Sheet + public Campus Wishlist',
            detail:
              'Send private bug reports or post public feature wishes from Quick Settings or the Changelog page, upvote ideas from classmates, and get notified when your feedback is addressed.',
          },
          {
            title: 'Contextual micro-feedback prompts',
            detail:
              'Gentle one-tap feedback after settling an order or hitting a load error without intrusive popups.',
          },
        ],
      },
      {
        kind: 'improved',
        items: [
          {
            title: 'Synced menu photos & editable items in My Favorite Stores',
            detail:
              'View previously uploaded menu photos and edit shared menu items and prices directly inside your Profile store manager.',
          },
        ],
      },
      {
        kind: 'fix',
        items: [
          {
            title: 'Fixed author own items missing from Order Sheet totals',
            detail:
              'The host’s own selected items now properly calculate into line subtotals and the estimated Order Sheet total.',
          },
        ],
      },
    ],
  },
  {
    version: 'v0.9.0-beta',
    stage: 'Beta',
    date: '2026-12-09',
    title: 'Favorite Stores Manager, Interactive Practice Tutorial, AI Area Merging & Dark Mode Polish',
    summary: 'Manage official store names & Maps links, learn Foodwho in a 20-second interactive quest, enjoy cleaner AI-merged area filters, and browse comfortably in dark mode.',
    sections: [
      {
        kind: 'new',
        items: [
          {
            title: 'My Favorite Stores manager (edit official names & Google Maps links)',
            detail:
              'Manage saved and previously used stores right from your Profile page — fix official store names, paste exact Google Maps links, or attach online menu URLs while keeping old nicknames searchable.',
          },
          {
            title: 'Interactive game-style onboarding quest + live UI spotlight',
            detail:
              'Spotlights the real Publish, Orders, and Chat buttons on screen, then lets newcomers play through a 20-second zero-risk mock order (+1 -> Quick Reply -> Settle). Always skippable in one tap.',
          },
          {
            title: 'Permanent delete for My Pickup Points',
            detail:
              'Delete unused pickup points with inline confirmation without breaking historical posts.',
          },
        ],
      },
      {
        kind: 'improved',
        items: [
          {
            title: 'AI-powered coarse area merging',
            detail:
              'Automatically cleans room numbers and redundant prefixes and merges overlapping area tags so the area filter bar stays crisp and duplicate-free.',
          },
          {
            title: 'Three-way theme switcher (Light / Auto / Dark)',
            detail:
              'Quick Settings now supports following your OS or Telegram appearance automatically.',
          },
        ],
      },
      {
        kind: 'fix',
        items: [
          {
            title: 'Dark mode contrast and readability polish',
            detail:
              'Fixed bright tab tracks, translucent chips, hover flashes, and muted text contrast across dark mode.',
          },
        ],
      },
    ],
  },
  {
    version: 'v0.8.0-beta',
    stage: 'Beta',
    date: '2026-12-09',
    title: 'Recent Matches Ledger, Minimalist Header, Smart Orders Tab & Google Maps Button Fix',
    summary: 'Cleaner top chrome on mobile & desktop, active-first feed with social proof, smarter Orders navigation, and reliable Google Maps links.',
    sections: [
      {
        kind: 'new',
        items: [
          {
            title: 'Active-first feed + compact Recent Matches ledger',
            detail:
              'Open runs and requests stay as full cards on top, while claimed and closed posts fold into a sleek Recent Matches list below (3 rows by default, auto-expanding to 5 during quiet hours with a warm invite card).',
          },
          {
            title: 'One-tap "Order here" shortcut from recent matches',
            detail:
              'Spot a store someone just ordered from? Tap "Order here" on any recent match to jump straight to Publish with the store, Maps link, and shared menu preloaded.',
          },
          {
            title: 'Live campus activity pill',
            detail:
              'Shows weekly matched orders and live online activity at the top of the feed — tap it to jump straight to the Recent Matches section.',
          },
        ],
      },
      {
        kind: 'improved',
        items: [
          {
            title: 'Unified minimalist top header on mobile and desktop',
            detail:
              'Language, auto-translate, light/dark theme, quick guide, and changelog now live inside a clean Quick Settings popover, leaving only Chat, Notifications, and Quick Settings icons in the top bar.',
          },
          {
            title: 'Smart active-tab landing & collapsible past orders',
            detail:
              'Opening Orders now lands directly on the tab with active in-progress orders instead of always defaulting to Buying. Completed and cancelled orders collapse into compact rows in both Buying and Helping tabs, expandable on tap.',
          },
        ],
      },
      {
        kind: 'fix',
        items: [
          {
            title: 'Fixed missing Google Maps button on published posts',
            detail:
              'Feed cards and post detail pages now always display a clear Google Maps button whenever a store is set, opening cleanly in both browsers and Telegram Mini App.',
          },
        ],
      },
    ],
  },
  {
    version: 'v0.7.0-beta',
    stage: 'Beta',
    date: '2026-12-08',
    title: 'Standalone Chat Room, Opt-In Payout/Contact Sharing, Live Online Count & Store Autocomplete',
    summary: 'Built directly from campus feedback: cleaner order messaging, encrypted opt-in bank/contact sharing, instant store menus, and pickup times.',
    sections: [
      {
        kind: 'new',
        items: [
          {
            title: 'Dedicated standalone Chat inbox & room',
            detail:
              'Tap the chat bubble in the top header (or desktop sidebar) to manage all active and past order chats in one clean view, complete with unread badges, AI smart replies, and auto-translation.',
          },
          {
            title: 'Encrypted payout account & contact sharing (default OFF)',
            detail:
              'Save your bank account, phone, LINE, or Instagram once in Profile/Settings (encrypted at rest). Share per order only when you opt in, revoke anytime, and auto-hide 24 hours after settling.',
          },
          {
            title: 'Store autocomplete with auto Google Maps link & clickable menu',
            detail:
              'Type a store name while posting to instantly pick known shops with their Google Maps link, online menu URL, and clickable shared menu items.',
          },
          {
            title: 'Estimated pickup time option',
            detail:
              'Set an expected pickup/handover time with quick presets or natural-language auto-fill, displayed clearly across feed cards, post pages, orders, and Telegram live cards.',
          },
          {
            title: 'Live online count',
            detail:
              'See how many classmates are browsing Foodwho right now right from the home feed (deduplicated across multiple tabs).',
          },
        ],
      },
      {
        kind: 'improved',
        items: [
          {
            title: 'Unmistakable "Someone can help" alerts & picker banner',
            detail:
              'Offering to help on a request now triggers in-app, Web Push, and Telegram notifications, plus a prominent top banner on the post page to pick a helper in one tap.',
          },
          {
            title: 'Clearer group batch progress bar',
            detail:
              'Reordered steps chronologically (1. Start buying → 2. At pickup → 3. Settle all), separated "Send update only", toned down the collapse button, and added quick ETA presets.',
          },
        ],
      },
      {
        kind: 'fix',
        items: [
          {
            title: 'Removed OP from the "Helpers" list on requests',
            detail:
              'Claimed requests now display only actual helpers in the Helpers section, with a clear Selected badge on the chosen runner.',
          },
        ],
      },
    ],
  },
  {
    version: 'v0.6.0-beta',
    stage: 'Beta',
    date: '2026-12-08',
    title: 'Flexible Cutoff Controls, Smart Quick Replies & In-App Changelog',
    summary: 'Extend or close group runs anytime, reply smarter in context, and track Beta updates right in the app.',
    sections: [
      {
        kind: 'new',
        items: [
          {
            title: 'Extend cutoff, close early & instant reopen',
            detail:
              'Hosts can now tap +15m, +30m, +1h, set a custom time, or close early directly from the feed card, post page, or My Orders. Even if a post just closed or passed its cutoff, extending immediately reopens it for new orders.',
          },
          {
            title: 'Beta version badge & in-app changelog',
            detail:
              'See the current Foodwho Beta version and browse plain-language release notes anytime right inside the app.',
          },
          {
            title: 'Context-aware AI smart quick replies',
            detail:
              'Both Telegram chat alerts and the in-app order chat suggest 2–3 concise replies tailored to your recent conversation, order stage, and whether you are the runner or buyer.',
          },
          {
            title: 'Swipe-to-reply directly in Telegram',
            detail:
              'Reply straight to any order message notification in Telegram (or tap "Type a reply") without opening the Mini App — your message lands directly in the order chat.',
          },
          {
            title: 'Errand fees for both group runs & requests (default NT$0)',
            detail:
              'Both group runs and errand requests now support optional errand fees (default NT$0 with quick $0 / $15 / $30 buttons) and can be edited while open.',
          },
          {
            title: 'Telegram group commands (no admin permissions needed)',
            detail:
              'Invite @foodwho_bot to any group and use /feed@foodwho_bot to list open runs, /orders@foodwho_bot to DM your live order cards privately, or /help@foodwho_bot for tips.',
          },
        ],
      },
      {
        kind: 'fix',
        items: [
          {
            title: 'Cleaner join notifications',
            detail: 'Stopped sending duplicate plain-text join alerts when a live interactive order card is already delivered.',
          },
          {
            title: 'Smoother Telegram Mini App sign-in',
            detail: 'Signing in or linking an account now updates immediately without needing a manual reload, and fixed intermittent login verification errors.',
          },
        ],
      },
    ],
  },
  {
    version: 'v0.5.0-beta',
    stage: 'Beta',
    date: '2026-12-07',
    title: 'Telegram Mini App, Dark Mode & Major Speed Boost',
    summary: 'Browse, join, and manage orders without leaving Telegram, with Warm Charcoal Dark Mode everywhere.',
    sections: [
      {
        kind: 'new',
        items: [
          {
            title: 'Foodwho Telegram Mini App',
            detail:
              'Tap "Open Foodwho" inside @foodwho_bot to browse anonymously first, then link your existing email via a 6-digit code or start immediately with Telegram.',
          },
          {
            title: 'Single live Telegram order card',
            detail:
              'Each order updates in place inside your Telegram DM with one-tap buttons from Start Buying to Settled.',
          },
          {
            title: 'Share live cards to any group (two claim modes)',
            detail:
              'Type @foodwho_bot in any chat to drop live group order cards; requests let hosts choose between 1-tap grab or Confirm in App.',
          },
          {
            title: 'Warm Charcoal Dark Mode & refreshed brand mark',
            detail:
              'Light, Dark, and System themes across web and PWA (auto-syncing inside Telegram), paired with a redesigned logo and crisp icons.',
          },
        ],
      },
      {
        kind: 'improved',
        items: [
          {
            title: 'Faster navigation & instant feedback',
            detail: 'No more white flashes when switching filters; opening posts, updating orders, and sending chats respond immediately.',
          },
        ],
      },
    ],
  },
  {
    version: 'v0.4.0-beta',
    stage: 'Beta',
    date: '2026-12-06',
    title: 'Campus Upgrade: Menu Photos, Auto-Translation, Comments & Order Chat',
    summary: 'A full campus experience with zoomable menu photos, bilingual translation, order chat, and star reviews.',
    sections: [
      {
        kind: 'new',
        items: [
          {
            title: 'Menu photo OCR + original image viewer',
            detail:
              'Upload menu photos to extract items & prices automatically while keeping zoomable original photos and optional online menu links.',
          },
          {
            title: 'Edit posts & menus anytime while open',
            detail: 'Hosts can update text, seat caps, menus, and photos without reposting.',
          },
          {
            title: 'Automatic bilingual translation (中文 ↔ EN)',
            detail:
              'Translate posts, menu items, comments, and order chats automatically or on demand.',
          },
          {
            title: 'Public comments, private order chat & two-way reviews',
            detail:
              'Ask questions publicly before joining, coordinate in an order-only chat, and exchange star reviews after settling.',
          },
          {
            title: 'Dual-path student verification & college tags',
            detail:
              'Verify school emails with a 6-digit code or email reply, and browse runs by NCNU college.',
          },
        ],
      },
    ],
  },
  {
    version: 'v0.3.0-beta',
    stage: 'Beta',
    date: '2026-11-01',
    title: 'Stronger Privacy & Community Guardrails',
    summary: 'Fairer cancellation rules, tighter pickup privacy, and report/block tools.',
    sections: [
      {
        kind: 'improved',
        items: [
          {
            title: 'Clearer cancellation & decline rules',
            detail: 'Balanced cancellation windows for hosts, buyers, and runners so nobody gets stuck after food is already purchased.',
          },
          {
            title: 'Privacy protections & report/block controls',
            detail: 'Private pickup points stay hidden from guests and expire after completion, backed by reporting and blocking tools.',
          },
        ],
      },
    ],
  },
  {
    version: 'v0.2.0-beta',
    stage: 'Beta',
    date: '2026-10-28',
    title: 'Full Order Tracking & Open Marketplace',
    summary: 'Follow every order step from request to settlement across the whole campus.',
    sections: [
      {
        kind: 'new',
        items: [
          {
            title: 'My Orders timeline for buyers & runners',
            detail: 'Switch cleanly between orders you joined and runs you help with, tracking actual prices and pickup timestamps.',
          },
          {
            title: 'Open marketplace, custom pickup points & seat caps',
            detail: 'Browse by area, save frequent pickup spots, and cap group run seats to prevent overbooking.',
          },
        ],
      },
    ],
  },
  {
    version: 'v0.1.0-beta',
    stage: 'Beta',
    date: '2026-10-19',
    title: 'Foodwho Beta Launch',
    summary: 'Zero-fee campus meal runs and errand matching, powered by smart one-paragraph posting.',
    sections: [
      {
        kind: 'new',
        items: [
          {
            title: 'Group runs & errand requests',
            detail: 'Start a group run when heading out or ask someone nearby to grab a meal for you.',
          },
          {
            title: 'Smart paste-to-post & automatic shopping list',
            detail: 'Paste one natural message to auto-fill store, cutoff time, pickup spot, and items, then copy a clean grouped shopping list.',
          },
          {
            title: 'Passwordless email login & automatic cutoff reminders',
            detail: 'Sign in with a magic email link and get automatic cutoff notifications.',
          },
        ],
      },
    ],
  },
]

export function getChangelogReleases(lang: string): ChangelogRelease[] {
  return lang.startsWith('en') ? RELEASES_EN : RELEASES_ZH
}

export function hasUnseenChangelog(): boolean {
  try {
    return localStorage.getItem(STORAGE_KEY) !== APP_VERSION
  } catch {
    return false
  }
}

export function markChangelogSeen(): void {
  try {
    localStorage.setItem(STORAGE_KEY, APP_VERSION)
    window.dispatchEvent(new Event(SEEN_EVENT))
  } catch {
    /* private browsing / storage unavailable */
  }
}

export function useHasUnseenChangelog(): boolean {
  const [unseen, setUnseen] = useState(() => hasUnseenChangelog())
  useEffect(() => {
    const sync = () => setUnseen(hasUnseenChangelog())
    window.addEventListener(SEEN_EVENT, sync)
    window.addEventListener('storage', sync)
    return () => {
      window.removeEventListener(SEEN_EVENT, sync)
      window.removeEventListener('storage', sync)
    }
  }, [])
  return unseen
}
