import { describe, expect, it } from 'vitest'

// workd has no real filesystem - pull the file in through the bundler
import wranglerRaw from '../wrangler.jsonc?raw'

/**
 * B5 regression: local deploy baseline must stay on workers.dev.
 * food.shareby.cc DNS is not ready; a custom_domain route would make
 * `wrangler deploy` create DNS records without approval, and APP_URL in
 * magic links would point at an unusable domain.
 */

function stripJsonc(src: string): string {
  // remove // and /* */ comments outside of string literals
  let out = ''
  let inStr = false
  let strCh = ''
  for (let i = 0; i < src.length; i++) {
    const c = src[i]
    const n = src[i + 1]
    if (inStr) {
      out += c
      if (c === '\\') {
        out += src[++i] ?? ''
      } else if (c === strCh) {
        inStr = false
      }
      continue
    }
    if (c === '"' || c === "'") {
      inStr = true
      strCh = c
      out += c
      continue
    }
    if (c === '/' && n === '/') {
      while (i < src.length && src[i] !== '\n') i++
      out += '\n'
      continue
    }
    if (c === '/' && n === '*') {
      i += 2
      while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) i++
      i++
      continue
    }
    out += c
  }
  return out
}

function loadWrangler(): Record<string, unknown> {
  return JSON.parse(stripJsonc(wranglerRaw))
}

describe('B5: wrangler config keeps the workers.dev baseline', () => {
  const json = loadWrangler()

  it('has no custom_domain route (would create unapproved DNS on deploy)', () => {
    expect(json.routes).toBeUndefined()
    expect(JSON.stringify(json)).not.toContain('custom_domain')
  })

  it('explicitly enables workers_dev', () => {
    expect(json.workers_dev).toBe(true)
  })

  it('APP_URL points at workers.dev, not the pending custom domain', () => {
    const vars = json.vars as Record<string, string>
    expect(vars.APP_URL).toBe('https://foodwho.bs10081.workers.dev')
    // no CONFIG VALUE may target the unready domain (comments may discuss it)
    expect(JSON.stringify(json)).not.toContain('food.shareby.cc')
  })
})

import sql0004 from '../migrations/0004_request_expired_status.sql?raw'
import sql0005 from '../migrations/0005_posts_expired_status.sql?raw'
import sql0006 from '../migrations/0006_notify_outbox.sql?raw'
import sql0007 from '../migrations/0007_delivery_claims.sql?raw'

describe('migration-file harness conventions', () => {
  it('comment lines contain no semicolons (the vitest harness splits SQL on them)', () => {
    // the exact trap hit twice in the correction round
    for (const file of [sql0004, sql0005, sql0006, sql0007]) {
      for (const line of file.split('\n')) {
        if (line.trim().startsWith('--')) {
          expect(line.includes(';')).toBe(false)
        }
      }
    }
  })

  it('every migration file ends with a semicolon (wrangler appends its recording INSERT)', () => {
    // wrangler concatenates the d1_migrations INSERT after the file's last
    // statement - without a trailing ';' that becomes a syntax error
    for (const file of [sql0004, sql0005, sql0006, sql0007]) {
      expect(file.trimEnd().endsWith(';')).toBe(true)
    }
  })
})
