/**
 * Env members provided by secrets (`wrangler secret put`) or `.dev.vars`,
 * NOT by wrangler vars. Merged into the typegen-generated `Env` interface
 * via declaration merging.
 */
declare global {
  interface Env {
    BETTER_AUTH_SECRET?: string
    BOOTSTRAP_SECRET?: string
    SMTP_ENC_KEY?: string
    PROFILE_ENC_KEY?: string
    GOOGLE_MAPS_API_KEY?: string
    AI_CUSTOM_URL?: string
    AI_CUSTOM_MODEL?: string
    AI_CUSTOM_TOKEN?: string
    // R3 Phase 4 web push (VAPID). Unset = push is a no-op (email stays the
    // reliable path). Generate a pair once: `npx web-push generate-vapid-keys`.
    VAPID_PUBLIC_KEY?: string
    VAPID_PRIVATE_KEY?: string
    VAPID_SUBJECT?: string
    // Optional override for inbound student-verification address (defaults to verify@shareby.cc).
    VERIFY_EMAIL_ADDRESS?: string
    // R5 Telegram Mini App + Bot interactive cards + Bot API 10.4 HTML widgets.
    // Unset = fail-closed on webhook/auth, no-op on outbound Telegram sync.
    TELEGRAM_BOT_TOKEN?: string
    TELEGRAM_WEBHOOK_SECRET?: string
    TELEGRAM_APP_SHORT_NAME?: string
    TELEGRAM_API_BASE?: string
    // Tokenbar service account (official Foodwho agent hosted directly inside this Worker)
    // Unset = Tokenbar outbound notifications are a no-op and webhook fails closed.
    TOKENBAR_SERVICE_ADDRESS?: string
    TOKENBAR_MASTER_TOKEN?: string
    TOKENBAR_WEBHOOK_SECRET?: string
    TOKENBAR_API_BASE?: string
  }
}

export {}
