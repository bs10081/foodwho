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
  },
  time: {
    loading: '載入中…',
  },
  errors: {
    generic: '操作失敗，請稍後再試。',
    unauthorized: '請先登入。',
  },
} as const
