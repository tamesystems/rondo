/** @jsxImportSource react */
import { act } from 'react'
import { DeviceEventEmitter, View } from 'react-native'
import { createRoot, type Root, type TestInstance } from 'test-renderer'
import { describe, expect, it, vi } from 'vite-plus/test'

import { NativeThemeProvider } from '@tamesystems/rondo-ui-native'

import {
  buildAndroidAppRestrictionsXml,
  buildHardwarePackageKt,
  buildHardwareScannerModuleKt,
  buildManagedConfigModuleKt,
  DEFAULT_HONEYWELL_ACTION,
  DEFAULT_ZEBRA_ACTION,
} from '../plugins/withE1HardwareAndMdm.ts'
import {
  computeBoundedPhotoResize,
  createExpoPhotoCaptureDriver,
  decodeBase64ToBytes,
} from './hardware/camera-driver.ts'
import { buildPcmWavDataUri, DEFAULT_OPERATOR_SOUNDS } from './feedback/operator-feedback.ts'
import { CameraScanModal } from './hardware/CameraScanModal.tsx'
import {
  createScannerDriver,
  provisionZebraDataWedgeProfile,
  type ScannerEvent,
} from './hardware/scanner-driver.ts'

vi.mock('expo-camera', () => ({
  CameraView: View,
  useCameraPermissions: () => [{ granted: false }, async () => ({ granted: true })],
}))

vi.mock('expo-image-picker', () => ({
  requestCameraPermissionsAsync: async () => ({ granted: true }),
  launchCameraAsync: async () => ({ canceled: false, assets: [{ uri: 'file:///capture.jpg' }] }),
}))

vi.mock('expo-image-manipulator', () => ({
  SaveFormat: { JPEG: 'jpeg' },
  ImageManipulator: {
    manipulate: () => ({
      renderAsync: async () => ({
        saveAsync: async () => ({
          uri: 'file:///saved.jpg',
          width: 320,
          height: 480,
          base64: 'TQ==',
        }),
      }),
    }),
  },
}))

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

function queryByTestId(root: Root, testID: string): TestInstance | undefined {
  return root.container.queryAll((node) => node.props.testID === testID)[0]
}

describe('Phase 8 native Android scanner plugin, camera compression, and barcode fallback', () => {
  it('generates native Kotlin BroadcastReceiver, DataWedge provisioning, and Android Enterprise MDM XML', () => {
    const scannerKt = buildHardwareScannerModuleKt(
      'org.e1pages.player',
      DEFAULT_ZEBRA_ACTION,
      DEFAULT_HONEYWELL_ACTION,
    )
    expect(scannerKt).toContain('package org.e1pages.player.hardware')
    expect(scannerKt).toContain('BroadcastReceiver')
    expect(scannerKt).toContain('Context.RECEIVER_EXPORTED')
    expect(scannerKt).toContain('com.tamesystems.floor.action.SCAN')
    expect(scannerKt).toContain('com.honeywell.decode.intent.action.SCAN')
    expect(scannerKt).toContain('ACTION_CLAIM_SCANNER')
    expect(scannerKt).toContain('ACTION_RELEASE_SCANNER')
    expect(scannerKt).toContain('provisionDataWedgeProfile')
    expect(scannerKt).toContain('keystroke_output_enabled')
    expect(scannerKt).not.toContain('com.honeywell.decode.intent.action.EDIT_DATA')

    const mdmKt = buildManagedConfigModuleKt('org.e1pages.player')
    expect(mdmKt).toContain('RestrictionsManager')
    expect(mdmKt).toContain('E1ManagedConfig')

    const pkgKt = buildHardwarePackageKt('org.e1pages.player')
    expect(pkgKt).toContain('E1HardwareScannerModule(reactContext)')
    expect(pkgKt).toContain('E1ManagedConfigModule(reactContext)')

    const xml = buildAndroidAppRestrictionsXml()
    expect(xml).toContain('android:key="aisBaseUrl"')
    expect(xml).toContain('android:key="lockServerUrl"')
    expect(xml).toContain('android:key="oidcIssuer"')
    expect(xml).toContain('android:key="scannerPreset"')
    expect(xml).toContain('android:key="trustManifest"')
  })

  it('bridges Zebra DataWedge & Honeywell intents via DeviceEventEmitter and provisions DataWedge', async () => {
    const zebraDriver = createScannerDriver('zebra-datawedge')
    const zebraEvents: ScannerEvent[] = []
    zebraDriver.subscribe((e) => zebraEvents.push(e))

    DeviceEventEmitter.emit(DEFAULT_ZEBRA_ACTION, {
      'com.symbol.datawedge.data_string': 'LOC-D42',
      'com.symbol.datawedge.label_type': 'LABEL-TYPE-CODE128',
    })
    expect(zebraEvents).toEqual([
      { barcode: 'LOC-D42', source: 'zebra-datawedge', symbology: 'LABEL-TYPE-CODE128' },
    ])
    zebraDriver.dispose()

    const honeywellDriver = createScannerDriver('honeywell-intent')
    const honeywellEvents: ScannerEvent[] = []
    honeywellDriver.subscribe((e) => honeywellEvents.push(e))

    DeviceEventEmitter.emit(DEFAULT_HONEYWELL_ACTION, {
      data: 'LOT-9981',
      codeId: 'j',
    })
    expect(honeywellEvents).toEqual([
      { barcode: 'LOT-9981', source: 'honeywell-intent', symbology: 'j' },
    ])
    honeywellDriver.dispose()

    // DataWedge provisioning calls native module when present and degrades safely when absent.
    expect(await provisionZebraDataWedgeProfile()).toBe(false)
    const calls: string[] = []
    const provisioned = await provisionZebraDataWedgeProfile({
      profileName: 'WarehouseProfile',
      nativeModule: {
        provisionDataWedgeProfile: async (name, action) => {
          calls.push(`${name}:${action}`)
          return true
        },
      },
    })
    expect(provisioned).toBe(true)
    expect(calls).toEqual([`WarehouseProfile:${DEFAULT_ZEBRA_ACTION}`])
  })

  it('resizes and adaptively compresses captured photos to stay under JDE F00165 limits', async () => {
    expect(computeBoundedPhotoResize(4000, 3000, 1600)).toEqual({ width: 1600 })
    expect(computeBoundedPhotoResize(2000, 3200, 1600)).toEqual({ height: 1600 })
    expect(computeBoundedPhotoResize(1200, 900, 1600)).toBeUndefined()
    expect(decodeBase64ToBytes(Buffer.from('JDE-PHOTO').toString('base64'))).toEqual(
      new Uint8Array(Buffer.from('JDE-PHOTO')),
    )

    const qualities: number[] = []
    const driver = createExpoPhotoCaptureDriver({
      maxBytes: 10,
      maxDimension: 1600,
      now: () => 123456,
      adapters: {
        requestCameraPermission: async () => true,
        launchCamera: async () => ({
          uri: 'file:///tmp/raw.jpg',
          width: 4032,
          height: 3024,
          fileName: 'IMG 001.PNG',
        }),
        compressImage: async ({ compress }) => {
          qualities.push(compress)
          // First quality pass is 16 bytes (> 10), second pass shrinks to 6 bytes (<= 10).
          const payload = compress > 0.7 ? '0123456789abcdef' : 'small!'
          return { uri: 'file:///tmp/out.jpg', base64: Buffer.from(payload).toString('base64') }
        },
      },
    })

    const photo = await driver.capturePhoto()
    expect(qualities).toEqual([0.78, 0.58])
    expect(photo?.fileName).toBe('IMG-001.jpg')
    expect(photo?.mimeType).toBe('image/jpeg')
    expect(photo?.bytes.byteLength).toBe(6)

    // Denied permission throws clear operator guidance.
    const deniedDriver = createExpoPhotoCaptureDriver({
      adapters: {
        requestCameraPermission: async () => false,
        launchCamera: async () => undefined,
        compressImage: async () => ({ uri: '' }),
      },
    })
    await expect(deniedDriver.capturePhoto()).rejects.toThrow(/Camera permission/i)
  })

  it('captures through Expo using the rendered dimensions when the picker omits them', async () => {
    const photo = await createExpoPhotoCaptureDriver().capturePhoto()
    expect(photo?.bytes).toEqual(new Uint8Array([77]))
  })

  it('renders CameraScanModal fallback and delivers a single debounced barcode scan', () => {
    const scanned: string[] = []
    let closed = 0
    let triggerScan: ((barcode: string, sym?: string) => void) | undefined
    const root = createRoot({ textComponentTypes: ['Text'] })

    act(() => {
      root.render(
        <NativeThemeProvider>
          <CameraScanModal
            onClose={() => {
              closed += 1
            }}
            onScanned={(barcode) => scanned.push(barcode)}
            open
            renderCamera={(onResult) => {
              triggerScan = onResult
              return <View testID="mock-camera-feed" />
            }}
          />
        </NativeThemeProvider>,
      )
    })

    expect(queryByTestId(root, 'camera-scan-viewfinder')).toBeDefined()
    expect(queryByTestId(root, 'camera-scan-reticle')).toBeDefined()
    const torchBtn = queryByTestId(root, 'camera-scan-torch')
    expect(torchBtn).toBeDefined()
    act(() => {
      torchBtn!.props['onPress']()
    })
    expect(triggerScan).toBeDefined()

    // Rapid duplicate camera frames only fire once before modal closes.
    act(() => {
      triggerScan!('ITEM-882', 'code128')
      triggerScan!('ITEM-882', 'code128')
    })
    expect(scanned).toEqual(['ITEM-882'])
    expect(closed).toBe(1)

    act(() => {
      root.unmount()
    })
  })

  it('generates valid default PCM WAV data URIs for out-of-the-box warehouse chimes', () => {
    const uri = buildPcmWavDataUri(880, 50)
    expect(uri.startsWith('data:audio/wav;base64,')).toBe(true)
    const raw = Buffer.from(uri.slice('data:audio/wav;base64,'.length), 'base64')
    expect(raw.subarray(0, 4).toString('ascii')).toBe('RIFF')
    expect(raw.subarray(8, 12).toString('ascii')).toBe('WAVE')
    expect(DEFAULT_OPERATOR_SOUNDS.success).toEqual(
      expect.objectContaining({ uri: expect.stringMatching(/^data:audio\/wav;base64,/) }),
    )
  })
})
