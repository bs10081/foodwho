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
    GOOGLE_MAPS_API_KEY?: string
    AI_CUSTOM_URL?: string
    AI_CUSTOM_MODEL?: string
    AI_CUSTOM_TOKEN?: string
  }
}

export {}
