import { env } from 'cloudflare:workers'
import {
  createExecutionContext,
  waitOnExecutionContext,
} from 'cloudflare:test'
import { describe, expect, it } from 'vitest'

import worker from '../worker/index.ts'

const IncomingRequest = Request<unknown, IncomingRequestCfProperties>

describe('health endpoint', () => {
  it('responds ok with every binding wired', async () => {
    const request = new IncomingRequest('http://foodwho.local/api/health')
    const ctx = createExecutionContext()
    const response = await worker.fetch(request, env, ctx)
    await waitOnExecutionContext(ctx)

    expect(response.status).toBe(200)
    expect(response.headers.get('x-request-id')).toBeTruthy()
    const body = await response.json<{
      ok: boolean
      bindings: Record<string, boolean>
      integrations: { telegram: boolean }
      db: boolean
    }>()

    expect(body.ok).toBe(true)
    expect(body.bindings).toEqual({
      d1: true,
      kv: true,
      r2: true,
      ai: true,
      do: true,
      queue: true,
    })
    expect(typeof body.integrations.telegram).toBe('boolean')
    expect(body.db).toBe(true)
  })

  it('returns json 404 for unknown api routes', async () => {
    const request = new IncomingRequest('http://foodwho.local/api/nope')
    const ctx = createExecutionContext()
    const response = await worker.fetch(request, env, ctx)
    await waitOnExecutionContext(ctx)

    expect(response.status).toBe(404)
  })
})
