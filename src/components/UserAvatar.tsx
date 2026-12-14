import { useState } from 'react'
import { avatarInitial, avatarTone } from '../lib/time.ts'

const SIZE_CLASSES = {
  xs: 'h-6 w-6 text-[10px]',
  sm: 'h-7 w-7 text-[11px]',
  md: 'h-8 w-8 text-xs',
  lg: 'h-10 w-10 text-sm',
  xl: 'h-14 w-14 text-xl',
  '2xl': 'h-16 w-16 text-2xl',
} as const

const SHAPE_CLASSES = {
  circle: 'rounded-full',
  squircle: 'rounded-2xl',
} as const

/**
 * Reusable user avatar with crisp image display + automatic fallback to
 * deterministic colored initial badge when no custom avatar is set or image fails.
 */
export function UserAvatar({
  name,
  avatarUrl,
  size = 'md',
  shape = 'circle',
  className = '',
}: {
  name: string
  avatarUrl?: string | null
  size?: keyof typeof SIZE_CLASSES
  shape?: keyof typeof SHAPE_CLASSES
  className?: string
}) {
  const [failedUrl, setFailedUrl] = useState<string | null>(null)
  const displayName = name.trim() || 'U'
  const showImage = Boolean(avatarUrl) && failedUrl !== avatarUrl

  if (showImage && avatarUrl) {
    return (
      <img
        src={avatarUrl}
        alt={displayName}
        loading="lazy"
        onError={() => setFailedUrl(avatarUrl)}
        className={`shrink-0 object-cover ring-1 ring-black/5 dark:ring-white/10 ${SIZE_CLASSES[size]} ${SHAPE_CLASSES[shape]} ${className}`}
      />
    )
  }

  return (
    <span
      aria-hidden="true"
      className={`flex shrink-0 items-center justify-center font-extrabold ${SIZE_CLASSES[size]} ${SHAPE_CLASSES[shape]} ${avatarTone(displayName)} ${className}`}
    >
      {avatarInitial(displayName)}
    </span>
  )
}
