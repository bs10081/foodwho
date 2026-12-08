/**
 * Live countdown, localized clock, and deterministic avatar helpers.
 */

export function formatClock(ms: number | null | undefined, lang: string): string {
  if (ms == null) return ''
  return new Date(ms).toLocaleTimeString(lang === 'en' ? 'en-US' : 'zh-TW', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  })
}

export function formatDateTime(ms: number | null | undefined, lang: string): string {
  if (ms == null) return ''
  return new Date(ms).toLocaleString(lang === 'en' ? 'en-US' : 'zh-TW', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  })
}

export function formatCountdown(cutoffMs: number | null | undefined, nowMs: number, lang: string): {
  label: string
  urgent: boolean
  expired: boolean
} | null {
  if (cutoffMs == null) return null
  const diff = cutoffMs - nowMs
  if (diff <= 0) {
    return {
      label: lang === 'en' ? 'Cutoff passed' : '已截止',
      urgent: false,
      expired: true,
    }
  }
  const mins = Math.ceil(diff / 60_000)
  if (mins < 60) {
    return {
      label: lang === 'en' ? `${mins}m left` : `剩 ${mins} 分`,
      urgent: mins <= 15,
      expired: false,
    }
  }
  const hours = Math.floor(mins / 60)
  const rem = mins % 60
  if (hours < 24) {
    return {
      label:
        lang === 'en'
          ? rem > 0
            ? `${hours}h ${rem}m left`
            : `${hours}h left`
          : rem > 0
            ? `剩 ${hours} 小時 ${rem} 分`
            : `剩 ${hours} 小時`,
      urgent: false,
      expired: false,
    }
  }
  const days = Math.floor(hours / 24)
  return {
    label: lang === 'en' ? `${days}d left` : `剩 ${days} 天`,
    urgent: false,
    expired: false,
  }
}

export function formatRelative(createdMs: number, nowMs: number, lang: string): string {
  const diff = Math.max(0, nowMs - createdMs)
  const mins = Math.floor(diff / 60_000)
  if (mins < 1) return lang === 'en' ? 'Just now' : '剛剛'
  if (mins < 60) return lang === 'en' ? `${mins}m ago` : `${mins} 分鐘前`
  const hrs = Math.floor(mins / 60)
  if (hrs < 24) return lang === 'en' ? `${hrs}h ago` : `${hrs} 小時前`
  const days = Math.floor(hrs / 24)
  return lang === 'en' ? `${days}d ago` : `${days} 天前`
}

const AVATAR_TONES = [
  'bg-orange-100 text-orange-800',
  'bg-amber-100 text-amber-800',
  'bg-emerald-100 text-emerald-800',
  'bg-sky-100 text-sky-800',
  'bg-indigo-100 text-indigo-800',
  'bg-rose-100 text-rose-800',
  'bg-teal-100 text-teal-800',
] as const

export function avatarTone(name: string): string {
  let hash = 0
  for (let i = 0; i < name.length; i++) {
    hash = (hash * 31 + name.charCodeAt(i)) | 0
  }
  return AVATAR_TONES[Math.abs(hash) % AVATAR_TONES.length]
}

export function avatarInitial(name: string): string {
  const trimmed = name.trim()
  if (!trimmed) return '?'
  return Array.from(trimmed)[0]?.toUpperCase() ?? '?'
}
