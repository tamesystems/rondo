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
  /** Rendered pixel width, used when the picker omits dimensions. */
  readonly width?: number | undefined
  /** Rendered pixel height, used when the picker omits dimensions. */
  readonly height?: number | undefined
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
  /** Cooldown in milliseconds suppressing duplicate camera frames for the same barcode (default 750ms, zero disables). */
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

function isDimension(value: number | undefined): value is number {
  return value !== undefined && Number.isFinite(value) && value > 0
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
  if (!isDimension(width) || !isDimension(height)) {
    throw new Error('Could not determine the captured photo dimensions.')
  }
  if (width <= maxDimension && height <= maxDimension) {
    return undefined
  }
  return width >= height ? { width: maxDimension } : { height: maxDimension }
}

function decodedPhotoSize(input: string): number {
  const padding = input.endsWith('==') ? 2 : Number(input.endsWith('='))
  const digits = input.length - padding
  const remainder = digits % 4
  const lastDigit = BASE64_CHARS.indexOf(input.charAt(digits - 1))
  if (
    !/^[A-Za-z0-9+/]+={0,2}$/.test(input) ||
    remainder === 1 ||
    (padding > 0 && input.length % 4 !== 0) ||
    (remainder === 2 && (lastDigit & 15) !== 0) ||
    (remainder === 3 && (lastDigit & 3) !== 0)
  ) {
    throw new Error('Captured photo data was not valid base64.')
  }
  return Math.floor((digits * 3) / 4)
}

function decodeValidatedPhoto(input: string, size: number): Uint8Array {
  const bytes = new Uint8Array(size)
  let buffer = 0
  let bits = 0
  let offset = 0
  for (let i = 0; offset < size; i += 1) {
    buffer = (buffer << 6) | BASE64_CHARS.indexOf(input.charAt(i))
    bits += 6
    if (bits >= 8) {
      bits -= 8
      bytes[offset++] = (buffer >> bits) & 0xff
    }
  }
  return bytes
}

/**
 * Decodes nonempty standard base64. Final groups of two or three digits may omit padding.
 * Complete four-digit groups need no padding. Whitespace and nonzero pad bits are invalid.
 * @alpha
 */
export function decodeBase64ToBytes(rawBase64: string): Uint8Array {
  return decodeValidatedPhoto(rawBase64, decodedPhotoSize(rawBase64))
}

function safePhotoStem(name: string): string {
  return name
    .replaceAll(/[^A-Za-z0-9_-]+/g, '-')
    .replaceAll(/^-+|-+$/g, '')
    .slice(0, 48)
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
  const stem = safePhotoStem((rawName ?? '').replace(/\.[^.]+$/, ''))
  return `${stem || `${safePhotoStem(prefix) || 'floor-photo'}-${nowMs}`}.jpg`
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
  if (!Number.isInteger(maxBytes) || maxBytes < 1) {
    throw new RangeError('maxBytes must be a positive integer.')
  }
  if (!Number.isInteger(maxDimension) || maxDimension < 1) {
    throw new RangeError('maxDimension must be a positive integer.')
  }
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
      let { width, height } = asset
      let lastSize = 0
      for (const quality of COMPRESSION_STEPS) {
        let measured: CompressedImageResult | undefined
        if (!isDimension(width) || !isDimension(height)) {
          measured = await adapters.compressImage({ uri: asset.uri, compress: quality })
          width = measured.width
          height = measured.height
        }
        const resize = computeBoundedPhotoResize(width, height, maxDimension)
        const compressed =
          measured !== undefined && resize === undefined
            ? measured
            : await adapters.compressImage({ uri: asset.uri, resize, compress: quality })
        const { base64 } = compressed
        if (base64 === undefined || base64 === '') {
          throw new Error('Compressed photo did not include image data.')
        }
        lastSize = decodedPhotoSize(base64)
        if (lastSize <= maxBytes) {
          return {
            fileName: normalizePhotoFilename(asset.fileName, now(), filenamePrefix),
            mimeType: 'image/jpeg',
            bytes: decodeValidatedPhoto(base64, lastSize),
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
  const dedupeWindowMs = options?.dedupeWindowMs ?? DEFAULT_CAMERA_DEDUPE_WINDOW_MS
  if (!Number.isFinite(dedupeWindowMs) || dedupeWindowMs < 0) {
    throw new RangeError('dedupeWindowMs must be finite and nonnegative.')
  }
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
      if (lastBarcode === clean && ts >= lastAcceptedAt && ts - lastAcceptedAt < dedupeWindowMs) {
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
