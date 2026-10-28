export async function api<T = unknown>(
  path: string,
  opts: { method?: string; body?: unknown } = {},
): Promise<T> {
  const res = await fetch(path, {
    method: opts.method ?? 'GET',
    credentials: 'include',
    headers: opts.body !== undefined ? { 'content-type': 'application/json' } : undefined,
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
  })
  if (!res.ok) {
    const text = await res.text().catch(() => '')
    throw new ApiError(res.status, text)
  }
  return res.json() as Promise<T>
}

export class ApiError extends Error {
  status: number
  constructor(status: number, body: string) {
    super(`HTTP ${status}: ${body}`)
    this.status = status
  }
}

export type Lab = { id: string; name: string }

export type PickupPoint = {
  id: string
  name: string
  area: string | null
  visibility: 'private' | 'public'
  owner: 'me' | 'other'
  created_at: number
  archived_at: number | null
}

export type AreaEntry = { area: string; posts: number }

export type ProfilePatch = {
  name?: string
  labId?: string | null
  lang?: 'zh-TW' | 'en'
  notifyEmail?: boolean
  defaultArea?: string | null
}

export type SmtpSettings = {
  configured: boolean
  host?: string
  port?: number
  secure?: boolean
  username?: string
  from?: string
  hasPassword?: boolean
}
