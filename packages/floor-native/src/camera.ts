// Camera barcode bridge and bounded-size photo capture adapters for mobile handhelds.

import type { ScannerDriver, ScanSymbology } from '@tamesystems/floor-io'

import { createNativeScannerDriver } from './scanner.ts'

/**
 * Default industrial 1D/2D barcode symbologies enabled for camera viewfinder scanning.
 * @alpha
 */
export const INDUSTRIAL_BARCODE_TYPES: readonly [
  'code128',
  'code39',
  'code93',
  'ean13',
  'ean8',
  'upc_a',
  'upc_e',
  'itf14',
  'qr',
  'datamatrix',
  'pdf417',
] = [
  'code128',
  'code39',
  'code93',
  'ean13',
  'ean8',
  'upc_a',
  'upc_e',
  'itf14',
  'qr',
  'datamatrix',
  'pdf417',
] as const

/**
 * Default maximum photo payload size in bytes (1.5 MB).
 * @alpha
 */
export const DEFAULT_PHOTO_MAX_BYTES: number = 1_500_000

/**
 * Default maximum photo width or height in pixels before upload.
 * @alpha
 */
export const DEFAULT_PHOTO_MAX_DIMENSION: number = 1_600

const COMPRESSION_STEPS: readonly number[] = [0.78, 0.58, 0.42]
const BASE64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
const DEFAULT_CAMERA_DEDUPE_WINDOW_MS = 750

/**
 * Captured and compressed photo attachment ready for upload or local storage.
 * @alpha
 */
export interface CapturedPhotoFile {
  readonly fileName: string
  readonly mimeType: string
  readonly bytes: Uint8Array
}

/**
 * Platform-neutral photo capture port for mobile handheld workflows.
 * @alpha
 */
export interface PhotoCaptureDriver {
  readonly capturePhoto: () => Promise<CapturedPhotoFile | undefined>
}

/**
 * Raw camera image asset returned by a platform image picker.
 * @alpha
 */
export interface PickedImageAsset {
  readonly uri: string
  readonly width?: number | undefined
  readonly height?: number | undefined
  readonly fileName?: string | null | undefined
}

/**
 * Compressed image result returned by a platform image manipulator.
 * @alpha
 */
export interface CompressedImageResult {
  readonly uri: string
  readonly base64?: string | undefined
}

/**
 * Aspect-ratio-preserving single-axis resize instruction.
 * @alpha
 */
export interface PhotoResizeTarget {
  readonly width?: number
  readonly height?: number
}

/**
 * Platform adapter callbacks powering `createPhotoCaptureDriver` (for example Expo ImagePicker
 * and ImageManipulator or deterministic test doubles).
 * @alpha
 */
export interface PhotoCaptureAdapters {
  readonly requestCameraPermission: () => Promise<boolean>
  readonly launchCamera: () => Promise<PickedImageAsset | undefined>
  readonly compressImage: (params: {
    readonly uri: string
    readonly resize?: PhotoResizeTarget | undefined
    readonly compress: number
  }) => Promise<CompressedImageResult>
}

/**
 * Configuration options for `createPhotoCaptureDriver`.
 * @alpha
 */
export interface PhotoCaptureDriverOptions {
  /** Maximum byte size for captured photo payloads (default 1.5 MB). */
  readonly maxBytes?: number | undefined
  /** Maximum width or height in pixels before upload (default 1600px). */
  readonly maxDimension?: number | undefined
  /** Fallback filename prefix when the camera asset has no filename (default `'floor-photo'`). */
  readonly filenamePrefix?: string | undefined
  /** Optional custom message thrown when camera permission is denied. */
  readonly permissionDeniedMessage?: string | undefined
  /** Optional formatter for oversize photo errors. */
  readonly formatOversizeError?: ((actualKb: number, limitKb: number) => string) | undefined
  readonly now?: (() => number) | undefined
  readonly adapters: PhotoCaptureAdapters
}

/**
 * Configuration options for `createCameraScanBridge`.
 * @alpha
 */
export interface CameraScanBridgeOptions {
  /** Cooldown in milliseconds suppressing duplicate camera frames for the same barcode (default 750ms). */
  readonly dedupeWindowMs?: number | undefined
  readonly now?: (() => number) | undefined
}

/**
 * Software camera barcode bridge backed by a `ScannerDriver` (`kind: 'camera'`) with duplicate-frame
 * suppression for live viewfinder scanning.
 * @alpha
 */
export interface CameraScanBridge {
  readonly driver: ScannerDriver
  readonly handleCameraFrame: (barcode: string, symbology?: ScanSymbology) => boolean
  readonly reset: () => void
  readonly dispose: () => void
}

/**
 * Computes an aspect-ratio-preserving downscale target; returns `undefined` when the image is
 * already within `maxDimension`.
 * @alpha
 */
export function computeBoundedPhotoResize(
  width: number | undefined,
  height: number | undefined,
  maxDimension: number = DEFAULT_PHOTO_MAX_DIMENSION,
): PhotoResizeTarget | undefined {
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

/**
 * Pure ES2022 base64 decoder returning raw image bytes without Node `Buffer` or `atob`.
 * @alpha
 */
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

/**
 * Normalizes a captured camera filename into a safe ASCII `.jpg` filename.
 * @alpha
 */
export function normalizePhotoFilename(
  rawName: string | null | undefined,
  nowMs: number,
  prefix: string = 'floor-photo',
): string {
  const stem = (rawName ?? '')
    .replace(/\.[^.]+$/, '')
    .replaceAll(/[^A-Za-z0-9_-]+/g, '-')
    .replaceAll(/^-+|-+$/g, '')
    .slice(0, 48)
  return `${stem || `${prefix}-${nowMs}`}.jpg`
}

/**
 * Creates a `PhotoCaptureDriver` that requests camera permission, captures an image through
 * injected platform adapters, resizes preserving aspect ratio, and steps down JPEG quality until
 * the payload fits under `maxBytes`.
 * @alpha
 */
export function createPhotoCaptureDriver(options: PhotoCaptureDriverOptions): PhotoCaptureDriver {
  const maxBytes = options.maxBytes ?? DEFAULT_PHOTO_MAX_BYTES
  const maxDimension = options.maxDimension ?? DEFAULT_PHOTO_MAX_DIMENSION
  const filenamePrefix = options.filenamePrefix ?? 'floor-photo'
  const permissionDeniedMessage =
    options.permissionDeniedMessage ?? 'Camera permission is required to capture photos.'
  const formatOversizeError =
    options.formatOversizeError ??
    ((actualKb: number, limitKb: number): string =>
      `Captured photo (${actualKb} KB) exceeds the ${limitKb} KB attachment limit. Move closer or retake.`)
  const now = options.now ?? Date.now
  const { adapters } = options

  return {
    async capturePhoto(): Promise<CapturedPhotoFile | undefined> {
      const granted = await adapters.requestCameraPermission()
      if (!granted) {
        throw new Error(permissionDeniedMessage)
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
            fileName: normalizePhotoFilename(asset.fileName, now(), filenamePrefix),
            mimeType: 'image/jpeg',
            bytes,
          }
        }
      }
      const kb = Math.ceil(lastSize / 1024)
      const limitKb = Math.floor(maxBytes / 1024)
      throw new Error(formatOversizeError(kb, limitKb))
    },
  }
}

/**
 * Creates a debounced camera barcode scanning bridge backed by a `ScannerDriver` (`kind: 'camera'`).
 * Suppresses rapid duplicate viewfinder frames for the same barcode within `dedupeWindowMs`.
 * @alpha
 */
export function createCameraScanBridge(options?: CameraScanBridgeOptions): CameraScanBridge {
  const dedupeWindowMs = Math.max(0, options?.dedupeWindowMs ?? DEFAULT_CAMERA_DEDUPE_WINDOW_MS)
  const now = options?.now ?? Date.now
  const driver = createNativeScannerDriver('camera')
  let lastBarcode: string | undefined
  let lastAcceptedAt = -Infinity

  return {
    driver,
    handleCameraFrame(barcode: string, symbology?: ScanSymbology): boolean {
      const clean = barcode.trim()
      if (clean === '') {
        return false
      }
      const ts = now()
      if (lastBarcode === clean && ts - lastAcceptedAt < dedupeWindowMs) {
        return false
      }
      lastBarcode = clean
      lastAcceptedAt = ts
      driver.emit(clean, symbology)
      return true
    },
    reset(): void {
      lastBarcode = undefined
      lastAcceptedAt = -Infinity
    },
    dispose(): void {
      lastBarcode = undefined
      lastAcceptedAt = -Infinity
      driver.dispose()
    },
  }
}
