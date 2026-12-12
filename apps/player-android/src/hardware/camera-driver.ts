import type { CapturedPhotoFile, PhotoCaptureDriver } from './scanner-driver.ts'

// Real Expo camera photo capture with aspect-ratio-preserving resize and adaptive JPEG
// compression so plant/warehouse photos stay safely under JD Edwards F00165 Media Object limits.

export const DEFAULT_F00165_MAX_BYTES = 1_500_000
export const DEFAULT_PHOTO_MAX_DIMENSION = 1_600
const COMPRESSION_STEPS = [0.78, 0.58, 0.42] as const
const BASE64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'

export interface PickedImageAsset {
  readonly uri: string
  readonly width?: number | undefined
  readonly height?: number | undefined
  readonly fileName?: string | null | undefined
}

export interface CompressedImageResult {
  readonly uri: string
  readonly base64?: string | undefined
}

export interface PhotoCaptureAdapters {
  readonly requestCameraPermission: () => Promise<boolean>
  readonly launchCamera: () => Promise<PickedImageAsset | undefined>
  readonly compressImage: (params: {
    readonly uri: string
    readonly resize?: { readonly width?: number; readonly height?: number } | undefined
    readonly compress: number
  }) => Promise<CompressedImageResult>
}

export interface ExpoPhotoCaptureOptions {
  /** Maximum byte size for JD Edwards F00165 Media Object upload (default 1.5 MB). */
  readonly maxBytes?: number | undefined
  /** Maximum width or height in pixels before upload (default 1600px). */
  readonly maxDimension?: number | undefined
  readonly now?: (() => number) | undefined
  /** Optional adapter overrides for unit tests or custom native capture pipelines. */
  readonly adapters?: PhotoCaptureAdapters | undefined
}

/** Computes a downscale target preserving aspect ratio; returns undefined if already within bounds. */
export function computeBoundedPhotoResize(
  width: number | undefined,
  height: number | undefined,
  maxDimension = DEFAULT_PHOTO_MAX_DIMENSION,
): { readonly width?: number; readonly height?: number } | undefined {
  if (
    width === undefined ||
    height === undefined ||
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    width <= 0 ||
    height <= 0
  ) {
    return { width: maxDimension }
  }
  if (width <= maxDimension && height <= maxDimension) {
    return undefined
  }
  return width >= height ? { width: maxDimension } : { height: maxDimension }
}

/** Pure base64 decoder returning raw image bytes without Node Buffer or fetch(). */
export function decodeBase64ToBytes(rawBase64: string): Uint8Array {
  const clean = rawBase64.replaceAll(/\s+/g, '')
  const out: number[] = []
  let buffer = 0
  let bits = 0
  for (let i = 0; i < clean.length; i += 1) {
    const ch = clean[i] ?? ''
    if (ch === '=') {
      break
    }
    const idx = BASE64_CHARS.indexOf(ch)
    if (idx < 0) {
      throw new Error('Captured photo data was not valid base64.')
    }
    buffer = (buffer << 6) | idx
    bits += 6
    if (bits >= 8) {
      bits -= 8
      out.push((buffer >> bits) & 0xff)
    }
  }
  return new Uint8Array(out)
}

function buildDefaultAdapters(): PhotoCaptureAdapters {
  return {
    async requestCameraPermission() {
      const picker = await import('expo-image-picker')
      const perm = await picker.requestCameraPermissionsAsync()
      return perm.granted
    },
    async launchCamera() {
      const picker = await import('expo-image-picker')
      const res = await picker.launchCameraAsync({
        mediaTypes: ['images'],
        quality: 0.9,
        exif: false,
      })
      if (res.canceled || res.assets.length === 0) {
        return undefined
      }
      const asset = res.assets[0]
      if (asset === undefined) {
        return undefined
      }
      return {
        uri: asset.uri,
        width: asset.width,
        height: asset.height,
        fileName: asset.fileName,
      }
    },
    async compressImage({ uri, resize, compress }) {
      const manip = await import('expo-image-manipulator')
      const context = manip.ImageManipulator.manipulate(uri)
      if (resize !== undefined) {
        context.resize(resize)
      }
      const rendered = await context.renderAsync()
      const saved = await rendered.saveAsync({
        format: manip.SaveFormat.JPEG,
        compress,
        base64: true,
      })
      return { uri: saved.uri, base64: saved.base64 }
    },
  }
}

function normalizePhotoFilename(rawName: string | null | undefined, nowMs: number): string {
  const stem = (rawName ?? '')
    .replace(/\.[^.]+$/, '')
    .replaceAll(/[^A-Za-z0-9_-]+/g, '-')
    .replaceAll(/^-+|-+$/g, '')
    .slice(0, 48)
  return `${stem || `jde-photo-${nowMs}`}.jpg`
}

/**
 * Creates a real Expo `PhotoCaptureDriver` backed by `expo-image-picker` and
 * `expo-image-manipulator`, automatically resizing and stepping down JPEG quality
 * until the payload fits safely under JD Edwards `F00165` Media Object limits.
 */
export function createExpoPhotoCaptureDriver(
  options: ExpoPhotoCaptureOptions = {},
): PhotoCaptureDriver {
  const maxBytes = options.maxBytes ?? DEFAULT_F00165_MAX_BYTES
  const maxDimension = options.maxDimension ?? DEFAULT_PHOTO_MAX_DIMENSION
  const now = options.now ?? Date.now
  const adapters = options.adapters ?? buildDefaultAdapters()

  return {
    async capturePhoto(): Promise<CapturedPhotoFile | undefined> {
      const granted = await adapters.requestCameraPermission()
      if (!granted) {
        throw new Error('Camera permission is required to capture photos for JD Edwards.')
      }
      const asset = await adapters.launchCamera()
      if (asset === undefined) {
        return undefined
      }
      const resize = computeBoundedPhotoResize(asset.width, asset.height, maxDimension)
      let lastSize = 0
      for (const quality of COMPRESSION_STEPS) {
        const compressed = await adapters.compressImage({
          uri: asset.uri,
          resize,
          compress: quality,
        })
        if (compressed.base64 === undefined || compressed.base64.trim() === '') {
          throw new Error('Compressed photo did not include image data.')
        }
        const bytes = decodeBase64ToBytes(compressed.base64)
        lastSize = bytes.byteLength
        if (bytes.byteLength <= maxBytes) {
          return {
            fileName: normalizePhotoFilename(asset.fileName, now()),
            mimeType: 'image/jpeg',
            bytes,
          }
        }
      }
      const kb = Math.ceil(lastSize / 1024)
      const limitKb = Math.floor(maxBytes / 1024)
      throw new Error(
        `Captured photo (${kb} KB) exceeds the ${limitKb} KB JD Edwards attachment limit. Move closer or retake.`,
      )
    },
  }
}
