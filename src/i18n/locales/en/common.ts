export default {
  brand: 'Foodwho',
  nav: {
    home: 'Home',
    tab: {
      explore: 'Explore',
      take: 'Take',
      publish: 'Post',
      orders: 'Orders',
      me: 'Me',
    },
    settings: 'Settings',
    login: 'Sign in',
    logout: 'Sign out',
    notifications: 'Notifications',
    noNotifications: 'No notifications yet.',
  },
  notify: {
    join_notify: 'Someone joined your offer',
    offer_cutoff: 'Order run closed — time to buy!',
    request_unclaimed: 'Your request was not claimed in time',
    order_update: 'Your order was updated',
  },
  time: {
    loading: 'Loading…',
  },
  errors: {
    generic: 'Something went wrong. Please try again.',
    unauthorized: 'Please sign in first.',
  },
  termsLink: 'House rules',
  terms: {
    title: 'House rules',
    intro: 'Foodwho is an open marketplace where people in the same area help each other bring lunch. By using it you understand and agree to the following:',
    item1: 'The platform does not collect money: the meal cost and errand fee are settled directly between the two parties. Foodwho only records these amounts in the post - it never touches payments and offers no refunds.',
    item2: 'Pay and hand over in person: meet at the pickup point to exchange food and money. Delays, change, or missed items are worked out between you.',
    item3: 'Food quality is not guaranteed: what to buy and how is up to the runner on the day. Write special requests (taste, temperature, portions) clearly in the post or notes.',
    item4: 'No abuse: posts should be about requesting or offering a meal run. You cannot delete other people\'s posts, but you can report an abusive or suspicious post or user and a moderator will handle it. You can also block someone: you will stop seeing their posts, and they cannot join your group.',
    closing: 'This service is still improving - please report any problem you run into.',
  },
} as const
