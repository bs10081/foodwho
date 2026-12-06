import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { RouterProvider } from 'react-router'

import { initI18n } from './i18n/index.ts'
import { router } from './routes.tsx'

import './index.css'

initI18n()

// R3 Phase 4: register the service worker (Web Push delivery + installability).
// Best-effort: a failed registration just means no push (email still works).
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => {
      /* best-effort */
    })
  })
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <RouterProvider router={router} />
  </StrictMode>,
)
