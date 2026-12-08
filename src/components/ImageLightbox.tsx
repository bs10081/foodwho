import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'

import type { MenuImage } from '../lib/feed-types.ts'
import {
  IconChevronLeft,
  IconChevronRight,
  IconExternalLink,
  IconX,
  IconZoomIn,
} from './Icons.tsx'

/**
 * Full-screen zoomable lightbox for original uploaded menu photos.
 * Portals to document.body (z-[70]) with keyboard navigation (Esc, Left, Right)
 * and 1x / 2x click-to-zoom so users can inspect dense Taiwanese menu text.
 */
export function ImageLightbox({
  images,
  index,
  onClose,
  onChangeIndex,
}: {
  images: MenuImage[]
  index: number | null
  onClose: () => void
  onChangeIndex: (next: number) => void
}) {
  const { t } = useTranslation('feed')
  const [zoomed, setZoomed] = useState(false)
  const open = index != null && index >= 0 && index < images.length

  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
      if (e.key === 'ArrowLeft' && images.length > 1 && index != null) {
        setZoomed(false)
        onChangeIndex((index - 1 + images.length) % images.length)
      }
      if (e.key === 'ArrowRight' && images.length > 1 && index != null) {
        setZoomed(false)
        onChangeIndex((index + 1) % images.length)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, index, images.length, onClose, onChangeIndex])

  if (!open || index == null) return null
  const current = images[index]

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label={t('menu.originalPhotoViewer')}
      className="fixed inset-0 z-[70] flex flex-col bg-stone-950/92 text-white backdrop-blur-sm"
      onClick={onClose}
    >
      {/* Top bar */}
      <div
        className="flex items-center justify-between gap-2 px-3 py-3 text-xs sm:gap-3 sm:px-4"
        onClick={(e) => e.stopPropagation()}
      >
        <span className="min-w-0 truncate font-semibold text-stone-200 tabular-nums">
          {t('menu.originalPhotosTitle')} ({index + 1} / {images.length})
        </span>
        <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">
          <button
            type="button"
            onClick={() => setZoomed((z) => !z)}
            className="inline-flex shrink-0 cursor-pointer items-center gap-1 whitespace-nowrap rounded-full bg-white/15 px-2.5 py-1.5 font-semibold text-white transition hover:bg-white/25 sm:px-3"
          >
            <IconZoomIn size={13} />
            {zoomed ? '1×' : '2×'}
          </button>
          <a
            href={current.url}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full bg-white/15 px-2.5 py-1.5 font-semibold text-white transition hover:bg-white/25 sm:px-3"
            aria-label={t('menu.openOriginalNewTab')}
          >
            <IconExternalLink size={13} />
            <span className="hidden sm:inline">{t('menu.openOriginalNewTab')}</span>
          </a>
          <button
            type="button"
            onClick={onClose}
            aria-label={t('actions.cancel')}
            className="flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-full bg-white/15 text-white transition hover:bg-white/25"
          >
            <IconX size={16} />
          </button>
        </div>
      </div>

      {/* Main image stage */}
      <div
        className="relative flex flex-1 items-center justify-center overflow-auto p-4"
        onClick={(e) => e.stopPropagation()}
      >
        {images.length > 1 && (
          <button
            type="button"
            onClick={() => {
              setZoomed(false)
              onChangeIndex((index - 1 + images.length) % images.length)
            }}
            aria-label="Previous"
            className="fixed left-3 top-1/2 z-10 flex h-10 w-10 -translate-y-1/2 cursor-pointer items-center justify-center rounded-full bg-black/55 text-white transition hover:bg-black/80"
          >
            <IconChevronLeft size={22} />
          </button>
        )}

        <img
          src={current.url}
          alt={t('menu.originalPhotoAlt', { n: index + 1 })}
          onClick={() => setZoomed((z) => !z)}
          className={
            zoomed
              ? 'max-w-none cursor-zoom-out rounded-lg shadow-2xl'
              : 'max-h-[82vh] max-w-[92vw] cursor-zoom-in rounded-lg object-contain shadow-2xl'
          }
          style={zoomed ? { width: 'min(1600px, 185vw)' } : undefined}
        />

        {images.length > 1 && (
          <button
            type="button"
            onClick={() => {
              setZoomed(false)
              onChangeIndex((index + 1) % images.length)
            }}
            aria-label="Next"
            className="fixed right-3 top-1/2 z-10 flex h-10 w-10 -translate-y-1/2 cursor-pointer items-center justify-center rounded-full bg-black/55 text-white transition hover:bg-black/80"
          >
            <IconChevronRight size={22} />
          </button>
        )}
      </div>

      {/* Bottom thumbnail strip */}
      {images.length > 1 && (
        <div
          className="flex items-center justify-center gap-2 overflow-x-auto px-4 pb-4"
          onClick={(e) => e.stopPropagation()}
        >
          {images.map((img, i) => (
            <button
              key={img.r2_key}
              type="button"
              onClick={() => {
                setZoomed(false)
                onChangeIndex(i)
              }}
              className={`h-12 w-12 shrink-0 cursor-pointer overflow-hidden rounded-lg border-2 transition ${
                i === index ? 'border-orange-400 ring-2 ring-orange-400/50' : 'border-white/20 opacity-60 hover:opacity-100'
              }`}
            >
              <img src={img.url} alt="" className="h-full w-full object-cover" />
            </button>
          ))}
        </div>
      )}
    </div>,
    document.body,
  )
}
