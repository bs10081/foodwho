import { env } from 'cloudflare:workers'
import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test'
import { describe, expect, it } from 'vitest'

// workd has no real filesystem - pull the file in through the bundler
import wranglerRaw from '../wrangler.jsonc?raw'
import worker from '../worker/index.ts'

/**
 * Production domain baseline: serve on custom domain `foodwho.shareby.cc`
 * while keeping `workers_dev: true` so legacy `foodwho.bs10081.workers.dev`
 * links redirect cleanly (301/308) to `https://foodwho.shareby.cc`.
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

describe('production custom domain & legacy workers.dev redirect config', () => {
  const json = loadWrangler()

  it('binds foodwho.shareby.cc as a custom domain route', () => {
    const routes = json.routes as Array<{ pattern?: string; custom_domain?: boolean }>
    expect(Array.isArray(routes)).toBe(true)
    expect(routes).toContainEqual({ pattern: 'foodwho.shareby.cc', custom_domain: true })
  })

  it('keeps workers_dev enabled so legacy workers.dev links can redirect', () => {
    expect(json.workers_dev).toBe(true)
  })

  it('APP_URL points at https://foodwho.shareby.cc (never legacy food.shareby.cc)', () => {
    const vars = json.vars as Record<string, string>
    expect(vars.APP_URL).toBe('https://foodwho.shareby.cc')
    expect(JSON.stringify(json)).not.toContain('food.shareby.cc')
  })

  it('redirects legacy foodwho.bs10081.workers.dev requests to https://foodwho.shareby.cc preserving path and query', async () => {
    const prodEnv = { ...env, APP_URL: 'https://foodwho.shareby.cc' }

    const getCtx = createExecutionContext()
    const getRes = await worker.fetch(
      new Request('https://foodwho.bs10081.workers.dev/p/abc123?created=1', { method: 'GET' }),
      prodEnv,
      getCtx,
    )
    await waitOnExecutionContext(getCtx)
    expect(getRes.status).toBe(301)
    expect(getRes.headers.get('location')).toBe('https://foodwho.shareby.cc/p/abc123?created=1')

    const rootCtx = createExecutionContext()
    const rootRes = await worker.fetch(
      new Request('https://foodwho.bs10081.workers.dev/', { method: 'GET' }),
      prodEnv,
      rootCtx,
    )
    await waitOnExecutionContext(rootCtx)
    expect(rootRes.status).toBe(301)
    expect(rootRes.headers.get('location')).toBe('https://foodwho.shareby.cc/')

    const postCtx = createExecutionContext()
    const postRes = await worker.fetch(
      new Request('https://foodwho.bs10081.workers.dev/api/schools/verify-confirm', {
        method: 'POST',
      }),
      prodEnv,
      postCtx,
    )
    await waitOnExecutionContext(postCtx)
    expect(postRes.status).toBe(308)
    expect(postRes.headers.get('location')).toBe(
      'https://foodwho.shareby.cc/api/schools/verify-confirm',
    )

    // Canonical custom domain must NOT redirect
    const canonicalCtx = createExecutionContext()
    const canonicalRes = await worker.fetch(
      new Request('https://foodwho.shareby.cc/api/health', { method: 'GET' }),
      prodEnv,
      canonicalCtx,
    )
    await waitOnExecutionContext(canonicalCtx)
    expect(canonicalRes.status).toBe(200)
  })
})

import sql0004 from '../migrations/0004_request_expired_status.sql?raw'
import sql0005 from '../migrations/0005_posts_expired_status.sql?raw'
import sql0006 from '../migrations/0006_notify_outbox.sql?raw'
import sql0007 from '../migrations/0007_delivery_claims.sql?raw'
import sql0026 from '../migrations/0026_telegram.sql?raw'
import sql0027 from '../migrations/0027_request_logs.sql?raw'

describe('migration-file harness conventions', () => {
  it('comment lines contain no semicolons (the vitest harness splits SQL on them)', () => {
    // the exact trap hit twice in the correction round
    for (const file of [sql0004, sql0005, sql0006, sql0007, sql0026, sql0027]) {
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
    for (const file of [sql0004, sql0005, sql0006, sql0007, sql0026, sql0027]) {
      expect(file.trimEnd().endsWith(';')).toBe(true)
    }
  })
})
