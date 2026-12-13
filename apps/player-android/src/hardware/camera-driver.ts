import {
  computeBoundedPhotoResize,
  createPhotoCaptureDriver,
  decodeBase64ToBytes,
  DEFAULT_PHOTO_MAX_BYTES,
  DEFAULT_PHOTO_MAX_DIMENSION,
  type CompressedImageResult,
  type PhotoCaptureAdapters,
  type PhotoCaptureDriver,
  type PickedImageAsset,
} from '@tamesystems/floor-native'

// Real Expo camera photo capture with aspect-ratio-preserving resize and adaptive JPEG
// compression so plant/warehouse photos stay safely under JD Edwards F00165 Media Object limits.

export const DEFAULT_F00165_MAX_BYTES = DEFAULT_PHOTO_MAX_BYTES
export { computeBoundedPhotoResize, decodeBase64ToBytes, DEFAULT_PHOTO_MAX_DIMENSION }
export type { CompressedImageResult, PhotoCaptureAdapters, PickedImageAsset }

export interface ExpoPhotoCaptureOptions {
  /** Maximum byte size for JD Edwards F00165 Media Object upload (default 1.5 MB). */
  readonly maxBytes?: number | undefined
  /** Maximum width or height in pixels before upload (default 1600px). */
  readonly maxDimension?: number | undefined
  readonly now?: (() => number) | undefined
  /** Optional adapter overrides for unit tests or custom native capture pipelines. */
  readonly adapters?: PhotoCaptureAdapters | undefined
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

/**
 * Creates a real Expo `PhotoCaptureDriver` backed by `expo-image-picker` and
 * `expo-image-manipulator`, automatically resizing and stepping down JPEG quality
 * until the payload fits safely under JD Edwards `F00165` Media Object limits.
 */
export function createExpoPhotoCaptureDriver(
  options: ExpoPhotoCaptureOptions = {},
): PhotoCaptureDriver {
  return createPhotoCaptureDriver({
    maxBytes: options.maxBytes ?? DEFAULT_F00165_MAX_BYTES,
    maxDimension: options.maxDimension ?? DEFAULT_PHOTO_MAX_DIMENSION,
    filenamePrefix: 'jde-photo',
    permissionDeniedMessage: 'Camera permission is required to capture photos for JD Edwards.',
    formatOversizeError: (kb, limitKb) =>
      `Captured photo (${kb} KB) exceeds the ${limitKb} KB JD Edwards attachment limit. Move closer or retake.`,
    now: options.now,
    adapters: options.adapters ?? buildDefaultAdapters(),
  })
}
