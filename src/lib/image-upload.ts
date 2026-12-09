import { api } from './api.ts'
import type { MenuImage, MenuItem } from './feed-types.ts'

export type UploadedMenuResponse = {
  image: {
    r2Key: string
    url: string
    mimeType: string
    width: number | null
    height: number | null
  }
  storeName?: string | null
  store?: { id: string | null; canonical_name: string } | null
  items?: MenuItem[]
  ocrFailed?: boolean
}

/**
 * Resize & compress a user-selected menu photo on an offscreen canvas (max edge
 * 2000px so fine Taiwanese menu prices stay sharp while shrinking multi-MB
 * phone photos down to ~250–600 KB) and return base64 + natural dimensions.
 */
export async function compressMenuPhoto(file: File): Promise<{
  imageBase64: string
  mimeType: 'image/jpeg' | 'image/png' | 'image/webp'
  width: number
  height: number
}> {
  const dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result ?? ''))
    reader.onerror = () => reject(new Error('file_read_failed'))
    reader.readAsDataURL(file)
  })

  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image()
    el.onload = () => resolve(el)
    el.onerror = () => reject(new Error('image_decode_failed'))
    el.src = dataUrl
  })

  const maxEdge = 2000
  let w = img.naturalWidth || img.width
  let h = img.naturalHeight || img.height
  if (w > maxEdge || h > maxEdge) {
    const scale = maxEdge / Math.max(w, h)
    w = Math.max(1, Math.round(w * scale))
    h = Math.max(1, Math.round(h * scale))
  }

  const canvas = document.createElement('canvas')
  canvas.width = w
  canvas.height = h
  const ctx = canvas.getContext('2d')
  if (!ctx) {
    const clean = dataUrl.split(',')[1] ?? ''
    const mime =
      file.type === 'image/png' || file.type === 'image/webp' ? file.type : 'image/jpeg'
    return { imageBase64: clean, mimeType: mime, width: w, height: h }
  }
  ctx.fillStyle = '#ffffff'
  ctx.fillRect(0, 0, w, h)
  ctx.drawImage(img, 0, 0, w, h)

  const outDataUrl = canvas.toDataURL('image/jpeg', 0.86)
  const imageBase64 = outDataUrl.split(',')[1] ?? ''
  return { imageBase64, mimeType: 'image/jpeg', width: w, height: h }
}

/** Upload original menu photo to R2 (+ optional same-roundtrip local-AI OCR). */
export async function uploadMenuPhoto(
  file: File,
  opts: { runOcr?: boolean } = {},
): Promise<UploadedMenuResponse> {
  const compressed = await compressMenuPhoto(file)
  return api<UploadedMenuResponse>('/api/media/menu', {
    method: 'POST',
    body: {
      imageBase64: compressed.imageBase64,
      mimeType: compressed.mimeType,
      width: compressed.width,
      height: compressed.height,
      runOcr: opts.runOcr ?? false,
    },
  })
}

export function toMenuImage(img: UploadedMenuResponse['image']): MenuImage {
  return {
    r2_key: img.r2Key,
    url: img.url,
    mime_type: img.mimeType,
    width: img.width,
    height: img.height,
  }
}

export function menuImagePayload(images: MenuImage[]) {
  return images.map((img) => ({
    r2Key: img.r2_key,
    mimeType: img.mime_type as 'image/jpeg' | 'image/png' | 'image/webp',
    width: img.width ?? null,
    height: img.height ?? null,
  }))
}
