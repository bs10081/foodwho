export default {
  brand: 'Foodwho',
  nav: {
    home: '首頁',
    tab: {
      explore: '探索',
      take: '接單',
      publish: '發布',
      orders: '訂單',
      me: '我的',
    },
    settings: '設定',
    login: '登入',
    logout: '登出',
    notifications: '通知',
    noNotifications: '目前沒有通知。',
  },
  notify: {
    join_notify: '有人加入了你的揪團',
    offer_cutoff: '揪團已截止 — 去買吧！',
    request_unclaimed: '你的需求到時間還沒人認領',
    order_update: '你的訂單有更新',
  },
  time: {
    loading: '載入中…',
  },
  errors: {
    generic: '操作失敗，請稍後再試。',
    unauthorized: '請先登入。',
  },
  termsLink: '使用規則',
  terms: {
    title: '使用規則',
    intro: 'Foodwho 是一個讓同地區的人互相幫忙帶午餐的公開平台。使用即代表了解並同意以下幾點：',
    item1: '平台不代收款：餐費與跑腿費由委託人與跑腿者雙方直接交付，Foodwho 只在貼文中記錄這些金額，不經手任何金流，也不提供退款。',
    item2: '雙方自行付款與交付：請相約在取貨點當面交還餐點與費用；延遲、少找、漏買等情況由雙方自行沟通协调。',
    item3: '不保證餐點品質：買哪家、怎麼買、能不能買到，由跑腿者依實際情況尽力；有特殊需求（口味、溫度、份額）請在貼文或備註寫清楚。',
    item4: '禁止濫用：貼文請用於「代買／順路帶餐」相關內容。你無法刪除他人的貼文，但可以檢舉濫用或可疑的貼文與使用者，由管理員處理；你也可以封鎖某人，之後你看不到對方的貼文，對方也無法加入你的團。',
    closing: '這是一個還在持續改進的服務，若遇到問題歡迎檢舉或回報。',
  },
} as const
