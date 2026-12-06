import i18n from 'i18next'
import { initReactI18next } from 'react-i18next'

import zhCommon from './locales/zh-TW/common.ts'
import zhAuth from './locales/zh-TW/auth.ts'
import zhSettings from './locales/zh-TW/settings.ts'
import zhHome from './locales/zh-TW/home.ts'
import zhFeed from './locales/zh-TW/feed.ts'
import zhRequests from './locales/zh-TW/requests.ts'
import enCommon from './locales/en/common.ts'
import enAuth from './locales/en/auth.ts'
import enSettings from './locales/en/settings.ts'
import enHome from './locales/en/home.ts'
import enFeed from './locales/en/feed.ts'
import enRequests from './locales/en/requests.ts'

export const SUPPORTED_LANGS = ['zh-TW', 'en'] as const
export type AppLang = (typeof SUPPORTED_LANGS)[number]

const STORAGE_KEY = 'foodwho.lang'

export function initI18n() {
  void i18n.use(initReactI18next).init({
    resources: {
      'zh-TW': {
        common: zhCommon,
        auth: zhAuth,
        settings: zhSettings,
        home: zhHome,
        feed: zhFeed,
        requests: zhRequests,
      },
      en: {
        common: enCommon,
        auth: enAuth,
        settings: enSettings,
        home: enHome,
        feed: enFeed,
        requests: enRequests,
      },
    },
    lng: readStoredLang() ?? 'zh-TW',
    fallbackLng: 'en',
    defaultNS: 'common',
    interpolation: { escapeValue: false },
  })
}

export function readStoredLang(): string | null {
  try {
    const v = localStorage.getItem(STORAGE_KEY)
    return (SUPPORTED_LANGS as readonly string[]).includes(v ?? '') ? v : null
  } catch {
    return null
  }
}

export function rememberLang(lang: string) {
  try {
    localStorage.setItem(STORAGE_KEY, lang)
  } catch {
    /* ignore */
  }
}
