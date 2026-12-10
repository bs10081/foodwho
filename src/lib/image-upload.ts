import { api } from './api.ts'
import type { MenuImage, MenuItem } from './feed-types.ts'

/**
 * Use `image/*,.heic,.heif` so iOS Photos picker can auto-transcode library photos
 * when possible while still allowing raw `.heic` / `.heif` files from the Files app.
 */
export const MENU_IMAGE_ACCEPT = 'image/*,.heic,.heif'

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

const HEIF_BRANDS = new Set([
  'heic',
  'heix',
  'hevc',
  'hevx',
  'heim',
  'heis',
  'hevm',
  'hevs',
  'mif1',
  'msf1',
])

async function isHeifFile(file: File): Promise<boolean> {
  if (/^image\/(heic|heif)(-sequence)?$/i.test(file.type)) return true
  if (/\.(heic|heif)$/i.test(file.name)) return true
  // Inspect ISO Base Media File Format header (`....ftyp<brand>`) in case iOS
  // strips both MIME type and filename extension.
  try {
    const header = new Uint8Array(await file.slice(0, 32).arrayBuffer())
    if (header.byteLength >= 12) {
      const box = String.fromCharCode(header[4], header[5], header[6], header[7])
      if (box === 'ftyp') {
        const major = String.fromCharCode(header[8], header[9], header[10], header[11]).toLowerCase()
        if (HEIF_BRANDS.has(major)) return true
        for (let off = 16; off + 4 <= header.byteLength; off += 4) {
          const compat = String.fromCharCode(
            header[off],
            header[off + 1],
            header[off + 2],
            header[off + 3],
          ).toLowerCase()
          if (HEIF_BRANDS.has(compat)) return true
        }
      }
    }
  } catch {
    /* ignore */
  }
  return false
}

function loadBlobViaObjectUrl(blob: Blob): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob)
    const img = new Image()
    img.onload = () => {
      URL.revokeObjectURL(url)
      resolve(img)
    }
    img.onerror = () => {
      URL.revokeObjectURL(url)
      reject(new Error('image_decode_failed'))
    }
    img.src = url
  })
}

function loadBlobViaDataUrl(blob: Blob): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      const img = new Image()
      img.onload = () => resolve(img)
      img.onerror = () => reject(new Error('image_decode_failed'))
      img.src = String(reader.result ?? '')
    }
    reader.onerror = () => reject(new Error('file_read_failed'))
    reader.readAsDataURL(blob)
  })
}

async function decodeDrawable(
  blob: Blob,
): Promise<{ source: CanvasImageSource; width: number; height: number; close?: () => void }> {
  if (typeof createImageBitmap === 'function') {
    try {
      const bmp = await createImageBitmap(blob)
      return { source: bmp, width: bmp.width, height: bmp.height, close: () => bmp.close() }
    } catch {
      /* fall through to HTMLImageElement */
    }
  }
  try {
    const img = await loadBlobViaObjectUrl(blob)
    return {
      source: img,
      width: img.naturalWidth || img.width,
      height: img.naturalHeight || img.height,
    }
  } catch {
    const img = await loadBlobViaDataUrl(blob)
    return {
      source: img,
      width: img.naturalWidth || img.width,
      height: img.naturalHeight || img.height,
    }
  }
}

async function convertHeifToJpegBlob(file: File): Promise<Blob> {
  // Modern libheif WASM decoder (supports iOS 17/18+ 10-bit HEIC/HEIF).
  // Dynamically imported so it adds 0 KB to the initial bundle.
  const { heicTo } = await import('heic-to')
  return heicTo({
    blob: file,
    type: 'image/jpeg',
    quality: 0.9,
  })
}

/**
 * Resize & compress a user-selected menu photo (JPEG/PNG/WebP/iOS HEIC/HEIF)
 * on an offscreen canvas (max edge 2000px so fine Taiwanese menu prices stay
 * sharp while shrinking multi-MB phone photos down to ~250–600 KB) and return
 * standard JPEG base64 + natural dimensions so all browsers and Vision OCR
 * models can read it reliably.
 */
export async function compressMenuPhoto(file: File): Promise<{
  imageBase64: string
  mimeType: 'image/jpeg' | 'image/png' | 'image/webp'
  width: number
  height: number
}> {
  let decoded: { source: CanvasImageSource; width: number; height: number; close?: () => void }
  try {
    // Fast native path: JPEG/PNG/WebP and Safari-decoded HEIF.
    decoded = await decodeDrawable(file)
  } catch (err) {
    if (!(await isHeifFile(file))) throw err
    // Fallback for iOS WKWebView / Chrome / Firefox / Android / Windows:
    // decode HEIC/HEIF via modern libheif WASM (`heic-to`).
    const jpegBlob = await convertHeifToJpegBlob(file)
    decoded = await decodeDrawable(jpegBlob)
  }

  try {
    const maxEdge = 2000
    let w = decoded.width
    let h = decoded.height
    if (w > maxEdge || h > maxEdge) {
      const scale = maxEdge / Math.max(w, h)
      w = Math.max(1, Math.round(w * scale))
      h = Math.max(1, Math.round(h * scale))
    }

    const canvas = document.createElement('canvas')
    canvas.width = w
    canvas.height = h
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('canvas_unavailable')
    ctx.fillStyle = '#ffffff'
    ctx.fillRect(0, 0, w, h)
    ctx.drawImage(decoded.source, 0, 0, w, h)

    const outDataUrl = canvas.toDataURL('image/jpeg', 0.86)
    const imageBase64 = outDataUrl.split(',')[1] ?? ''
    if (!imageBase64) throw new Error('image_encode_failed')
    return { imageBase64, mimeType: 'image/jpeg', width: w, height: h }
  } finally {
    decoded.close?.()
  }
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
