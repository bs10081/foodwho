import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { RouterProvider } from 'react-router'

import { initI18n } from './i18n/index.ts'
import { router } from './routes.tsx'
import { initTheme } from './lib/theme.ts'
import { isTelegramMiniApp } from './lib/telegram.ts'
import { prefetchSecondaryChunks } from './lib/cache.ts'
import { initClientTelemetry } from './lib/telemetry.ts'

import './index.css'

initTheme()
initI18n()
initClientTelemetry()

// R3 Phase 4: register the service worker (Web Push delivery + installability).
// Skip inside Telegram Mini App WebView (not supported there; Telegram Bot handles alerts).
if ('serviceWorker' in navigator && !isTelegramMiniApp()) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => {
      /* best-effort */
    })
  })
}

// Warm secondary route bundles on idle so tab & page switches feel instantaneous.
prefetchSecondaryChunks()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <RouterProvider router={router} />
  </StrictMode>,
)
