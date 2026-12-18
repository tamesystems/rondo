import { describe, expect, it, vi } from 'vite-plus/test'

import {
  computeBoundedPhotoResize,
  createCameraScanBridge,
  createHoneywellIntentDriver,
  createKeyboardWedgeDriver,
  createMockLabelPrinterDriver,
  createNativeLabelPrinterDriver,
  createNativeRfidReaderDriver,
  createNativeScannerDriver,
  createNativeWeighScaleDriver,
  createPhotoCaptureDriver,
  createZebraDataWedgeDriver,
  decodeBase64ToBytes,
  DEFAULT_HONEYWELL_SCAN_ACTION,
  DEFAULT_SCALE_WEIGHT_EVENT,
  DEFAULT_TEST_LABEL_ZPL,
  DEFAULT_ZEBRA_DATAWEDGE_ACTION,
  DEFAULT_ZEBRA_RFID_ACTION,
  DEFAULT_ZPL_TCP_PORT,
  extractHardwareIntentBarcode,
  formatPrinterSummary,
  INDUSTRIAL_BARCODE_TYPES,
  listPairedBluetoothPrinters,
  normalizePhotoFilename,
  provisionZebraDataWedgeProfile,
  resolveNativeLabelPrinterModule,
  validatePrinterSettings,
  type NativeEventEmitterLike,
  type NativeLabelPrinterModule,
  type RfidTagReading,
  type ScaleWeightReading,
  type ScannerEvent,
} from './index.ts'

function createFakeEmitter(): NativeEventEmitterLike & {
  readonly emit: (eventName: string, payload: unknown) => void
  readonly listenerCount: (eventName: string) => number
} {
  const buckets = new Map<string, Set<(payload: unknown) => void>>()
  return {
    addListener(eventName, listener) {
      let bucket = buckets.get(eventName)
      if (bucket === undefined) {
        bucket = new Set()
        buckets.set(eventName, bucket)
      }
      bucket.add(listener)
      return {
        remove() {
          bucket.delete(listener)
        },
      }
    },
    emit(eventName, payload) {
      const bucket = buckets.get(eventName)
      if (bucket === undefined) {
        return
      }
      for (const listener of Array.from(bucket)) {
        listener(payload)
      }
    },
    listenerCount(eventName) {
      return buckets.get(eventName)?.size ?? 0
    },
  }
}

describe('@tamesystems/floor-native scanner, RFID, and scale adapters', () => {
  it('extracts Zebra DataWedge and Honeywell intent payloads with symbology', () => {
    expect(
      extractHardwareIntentBarcode('zebra-datawedge', {
        'com.symbol.datawedge.data_string': '  LOC-D42  ',
        'com.symbol.datawedge.label_type': 'LABEL-TYPE-CODE128',
      }),
    ).toEqual({
      barcode: 'LOC-D42',
      source: 'zebra-datawedge',
      symbology: 'LABEL-TYPE-CODE128',
    })

    expect(
      extractHardwareIntentBarcode('zebra-datawedge', {
        'com.motorolasolutions.emdk.datawedge.data_string': 'SAMPLE-123',
      }),
    ).toEqual({
      barcode: 'SAMPLE-123',
      source: 'zebra-datawedge',
    })

    expect(
      extractHardwareIntentBarcode('honeywell-intent', {
        'com.honeywell.decode.intent.action.EDIT_DATA': 'LOT-9981',
        codeId: 'j',
      }),
    ).toEqual({
      barcode: 'LOT-9981',
      source: 'honeywell-intent',
      symbology: 'j',
    })

    expect(extractHardwareIntentBarcode('zebra-datawedge', '  PLAIN-SCAN  ')).toEqual({
      barcode: 'PLAIN-SCAN',
      source: 'zebra-datawedge',
    })

    expect(extractHardwareIntentBarcode('zebra-datawedge', { data: '   ' })).toBeUndefined()
    expect(extractHardwareIntentBarcode('honeywell-intent', null)).toBeUndefined()
  })

  it('bridges Zebra DataWedge, Honeywell, and keyboard-wedge ScannerDriver ports cleanly', () => {
    const emitter = createFakeEmitter()
    const zebra = createZebraDataWedgeDriver({ eventEmitter: emitter })
    const zebraEvents: ScannerEvent[] = []
    const unsub = zebra.subscribe((event) => zebraEvents.push(event))

    expect(zebra.kind).toBe('zebra-datawedge')
    expect(zebra.scannerMode).toBe(true)
    expect(emitter.listenerCount(DEFAULT_ZEBRA_DATAWEDGE_ACTION)).toBe(1)

    emitter.emit(DEFAULT_ZEBRA_DATAWEDGE_ACTION, {
      'com.symbol.datawedge.data_string': 'ITEM-001',
      'com.symbol.datawedge.label_type': 'code128',
    })
    zebra.emit('  ')
    zebra.emit('ITEM-002', 'qr')
    unsub()
    zebra.emit('IGNORED-AFTER-UNSUB')

    expect(zebraEvents).toEqual([
      { barcode: 'ITEM-001', source: 'zebra-datawedge', symbology: 'code128' },
      { barcode: 'ITEM-002', source: 'zebra-datawedge', symbology: 'qr' },
    ])

    zebra.dispose()
    expect(emitter.listenerCount(DEFAULT_ZEBRA_DATAWEDGE_ACTION)).toBe(0)

    const honeywell = createHoneywellIntentDriver({ eventEmitter: emitter })
    const honeywellEvents: ScannerEvent[] = []
    honeywell.subscribe((event) => honeywellEvents.push(event))
    emitter.emit(DEFAULT_HONEYWELL_SCAN_ACTION, { data: 'BIN-A1', symbology: 'datamatrix' })
    expect(honeywellEvents).toEqual([
      { barcode: 'BIN-A1', source: 'honeywell-intent', symbology: 'datamatrix' },
    ])
    honeywell.dispose()

    const wedge = createKeyboardWedgeDriver()
    const wedgeEvents: ScannerEvent[] = []
    wedge.subscribe((event) => wedgeEvents.push(event))
    wedge.emit('PALLET-77')
    expect(wedge.kind).toBe('keyboard-wedge')
    expect(wedge.scannerMode).toBe(true)
    expect(wedgeEvents).toEqual([{ barcode: 'PALLET-77', source: 'keyboard-wedge' }])
    wedge.dispose()

    const cameraScanner = createNativeScannerDriver('camera')
    expect(cameraScanner.scannerMode).toBe(false)
    cameraScanner.dispose()
  })

  it('provisions Zebra DataWedge profiles safely when native module is present or absent', async () => {
    expect(await provisionZebraDataWedgeProfile()).toBe(false)
    const calls: string[] = []
    const ok = await provisionZebraDataWedgeProfile({
      profileName: 'DockScanner',
      intentAction: 'com.example.SCAN',
      nativeModule: {
        provisionDataWedgeProfile: async (name, action) => {
          calls.push(`${name}:${action}`)
          return true
        },
      },
    })
    expect(ok).toBe(true)
    expect(calls).toEqual(['DockScanner:com.example.SCAN'])
  })

  it('normalizes UHF RFID bursts preserving leading zeros and cleans up listeners', () => {
    const emitter = createFakeEmitter()
    const rfid = createNativeRfidReaderDriver('zebra-rfd40', { eventEmitter: emitter })
    const batches: (readonly RfidTagReading[])[] = []
    rfid.subscribe((readings) => batches.push(readings))

    emitter.emit(DEFAULT_ZEBRA_RFID_ACTION, [
      ' 0034ab 12 ',
      { epc: '0099ff', rssiDbm: -52, seenAt: '2026-12-13T10:00:00Z' },
      { epc: '   ' },
      42,
    ])
    rfid.emitBurst(['0001aa', { epc: '0002bb', rssiDbm: -61 }])

    expect(batches).toEqual([
      [{ epc: '0034AB12' }, { epc: '0099FF', rssiDbm: -52, seenAt: '2026-12-13T10:00:00Z' }],
      [{ epc: '0001AA' }, { epc: '0002BB', rssiDbm: -61 }],
    ])

    rfid.dispose()
    expect(emitter.listenerCount(DEFAULT_ZEBRA_RFID_ACTION)).toBe(0)
  })

  it('parses weigh scale frames from native broadcasts and direct packets', () => {
    const emitter = createFakeEmitter()
    const scale = createNativeWeighScaleDriver('bluetooth-spp', { eventEmitter: emitter })
    const readings: ScaleWeightReading[] = []
    scale.subscribe((reading) => readings.push(reading))

    emitter.emit(DEFAULT_SCALE_WEIGHT_EVENT, 'ST,GS,+00142.50 LB')
    emitter.emit(DEFAULT_SCALE_WEIGHT_EVENT, 'garbage')
    const direct = scale.emitRawPacket('US,NT,12.4 kg')

    expect(direct).toEqual({
      grossWeight: 12.4,
      tareWeight: 0,
      netWeight: 12.4,
      unit: 'KG',
      stable: false,
    })
    expect(readings).toEqual([
      {
        grossWeight: 142.5,
        tareWeight: 0,
        netWeight: 142.5,
        unit: 'LB',
        stable: true,
      },
      {
        grossWeight: 12.4,
        tareWeight: 0,
        netWeight: 12.4,
        unit: 'KG',
        stable: false,
      },
    ])

    scale.dispose()
    expect(emitter.listenerCount(DEFAULT_SCALE_WEIGHT_EVENT)).toBe(0)
  })
})

describe('@tamesystems/floor-native ZPL printer adapters', () => {
  it('validates settings, formats summaries, resolves native modules, and lists paired Bluetooth printers', async () => {
    expect(
      validatePrinterSettings({ transport: 'tcp', host: '192.168.1.50', port: 9100 }),
    ).toBeUndefined()
    expect(validatePrinterSettings({ transport: 'tcp', host: '' })).toMatch(/valid printer IP/i)
    expect(validatePrinterSettings({ transport: 'tcp', host: '10.0.0.1', port: 70000 })).toMatch(
      /TCP port/i,
    )
    expect(
      validatePrinterSettings({ transport: 'bluetooth', bluetoothAddress: 'AA:BB:CC:DD:EE:FF' }),
    ).toBeUndefined()
    expect(
      validatePrinterSettings({ transport: 'bluetooth', bluetoothAddress: 'bad-mac' }),
    ).toMatch(/MAC address/i)

    expect(formatPrinterSummary(undefined)).toBe('Not set')
    expect(formatPrinterSummary({ transport: 'tcp', host: '10.0.0.8' })).toBe(
      `10.0.0.8:${DEFAULT_ZPL_TCP_PORT}`,
    )
    expect(
      formatPrinterSummary({
        transport: 'bluetooth',
        bluetoothAddress: 'AA:BB:CC:DD:EE:FF',
        printerName: 'ZQ521 Dock 3',
      }),
    ).toBe('ZQ521 Dock 3')

    expect(resolveNativeLabelPrinterModule(null)).toBeUndefined()
    expect(resolveNativeLabelPrinterModule({ sendZplTcp: vi.fn() })).toBeUndefined()

    const nativeMod: NativeLabelPrinterModule = {
      sendZplTcp: vi.fn().mockResolvedValue({ sent: true, acknowledged: false }),
      sendZplBluetooth: vi.fn().mockResolvedValue({ sent: true, acknowledged: false }),
      listPairedBluetoothPrinters: vi.fn().mockResolvedValue([
        { name: 'ZQ521', address: 'AA:BB:CC:DD:EE:FF' },
        { name: 'Invalid', address: '   ' },
      ]),
    }
    expect(resolveNativeLabelPrinterModule(nativeMod)).toBe(nativeMod)
    expect(await listPairedBluetoothPrinters(undefined)).toEqual([])
    expect(await listPairedBluetoothPrinters(nativeMod)).toEqual([
      { name: 'ZQ521', address: 'AA:BB:CC:DD:EE:FF' },
    ])
  })

  it('dispatches TCP and Bluetooth ZPL jobs and records jobs in the mock printer driver', async () => {
    const sendZplTcp = vi.fn().mockResolvedValue({ sent: true, acknowledged: false })
    const sendZplBluetooth = vi.fn().mockResolvedValue({ sent: true, acknowledged: false })
    const nativeModule: NativeLabelPrinterModule = {
      sendZplTcp,
      sendZplBluetooth,
      listPairedBluetoothPrinters: vi.fn().mockResolvedValue([]),
    }

    const tcpDriver = createNativeLabelPrinterDriver(
      () => ({ transport: 'tcp', host: '192.168.10.55', port: 9100 }),
      { nativeModule, timeoutMs: 2500 },
    )
    expect(
      await tcpDriver.printZpl({ label: 'Pallet', zpl: DEFAULT_TEST_LABEL_ZPL, copies: 1 }),
    ).toEqual({ acknowledged: false })
    expect(sendZplTcp).toHaveBeenCalledWith('192.168.10.55', 9100, DEFAULT_TEST_LABEL_ZPL, 2500)

    const btDriver = createNativeLabelPrinterDriver(
      () => ({ transport: 'bluetooth', bluetoothAddress: 'AA:BB:CC:DD:EE:FF' }),
      { getNativeModule: () => nativeModule },
    )
    expect(await btDriver.printZpl({ label: 'Bin', zpl: '^XA^XZ', copies: 2 })).toEqual({
      acknowledged: false,
    })
    expect(sendZplBluetooth).toHaveBeenCalledWith('AA:BB:CC:DD:EE:FF', '^XA^XZ')

    const unconfigured = createNativeLabelPrinterDriver(() => undefined, { nativeModule })
    await expect(
      unconfigured.printZpl({ label: 'Test', zpl: '^XA^XZ', copies: 1 }),
    ).rejects.toThrow(/No thermal label printer configured/i)

    const missingMod = createNativeLabelPrinterDriver(() => ({
      transport: 'tcp',
      host: '10.0.0.1',
    }))
    await expect(missingMod.printZpl({ label: 'Test', zpl: '^XA^XZ', copies: 1 })).rejects.toThrow(
      /unavailable/i,
    )

    const onPrint = vi.fn()
    const mockPrinter = createMockLabelPrinterDriver({ onPrint })
    expect(
      await mockPrinter.printZpl({ label: 'Preview', zpl: '^XA^FDHELLO^FS^XZ', copies: 1 }),
    ).toEqual({ acknowledged: false })
    expect(mockPrinter.jobs).toHaveLength(1)
    expect(onPrint).toHaveBeenCalledTimes(1)
    mockPrinter.clear()
    expect(mockPrinter.jobs).toHaveLength(0)

    const acknowledgedPrinter = createMockLabelPrinterDriver({ acknowledged: true })
    expect(
      await acknowledgedPrinter.printZpl({
        label: 'Preview',
        zpl: '^XA^FDHELLO^FS^XZ',
        copies: 1,
      }),
    ).toEqual({ acknowledged: true })
  })

  it.each([
    {},
    { sent: false, acknowledged: true },
    { sent: false },
    { acknowledged: true },
    { sent: true, acknowledged: 'false' },
    null,
  ])('keeps ambiguous native print evidence %j unconfirmed', async (reply) => {
    const driver = createNativeLabelPrinterDriver(() => ({ transport: 'tcp', host: 'printer' }), {
      nativeModule: {
        sendZplTcp: vi.fn().mockResolvedValue(reply),
        sendZplBluetooth: vi.fn(),
        listPairedBluetoothPrinters: vi.fn(),
      },
    })
    await expect(
      driver.printZpl({ label: 'Pallet', zpl: '^XA^XZ', copies: 1 }),
    ).rejects.toMatchObject({
      name: 'Error',
      message: 'The printer bridge could not confirm whether the label was sent.',
    })
  })

  it('maps native send receipts to acknowledgement and rejects a job the bridge did not send', async () => {
    const makeDriver = (result: { readonly sent: boolean; readonly acknowledged: boolean }) =>
      createNativeLabelPrinterDriver(() => ({ transport: 'tcp', host: '192.168.10.55' }), {
        nativeModule: {
          sendZplTcp: vi.fn().mockResolvedValue(result),
          sendZplBluetooth: vi.fn().mockResolvedValue(result),
          listPairedBluetoothPrinters: vi.fn().mockResolvedValue([]),
        },
      })

    expect(
      await makeDriver({ sent: true, acknowledged: false }).printZpl({
        label: 'Pallet',
        zpl: '^XA^XZ',
        copies: 1,
      }),
    ).toEqual({ acknowledged: false })
    expect(
      await makeDriver({ sent: true, acknowledged: true }).printZpl({
        label: 'Pallet',
        zpl: '^XA^XZ',
        copies: 1,
      }),
    ).toEqual({ acknowledged: true })
    await expect(
      makeDriver({ sent: false, acknowledged: false }).printZpl({
        label: 'Pallet',
        zpl: '^XA^XZ',
        copies: 1,
      }),
    ).rejects.toThrow(/not sent/i)
  })
})

describe('@tamesystems/floor-native camera scan and photo capture adapters', () => {
  it('debounces rapid duplicate camera frames while allowing distinct scans or post-cooldown rescans', () => {
    let clock = 1_000
    const bridge = createCameraScanBridge({ dedupeWindowMs: 500, now: () => clock })
    const events: ScannerEvent[] = []
    bridge.driver.subscribe((event) => events.push(event))

    expect(INDUSTRIAL_BARCODE_TYPES).toContain('code128')
    expect(bridge.driver.kind).toBe('camera')
    expect(bridge.driver.scannerMode).toBe(false)

    expect(bridge.handleCameraFrame('  ')).toBe(false)
    expect(bridge.handleCameraFrame('ITEM-882', 'code128')).toBe(true)
    clock = 1_200
    expect(bridge.handleCameraFrame('ITEM-882', 'code128')).toBe(false)
    expect(bridge.handleCameraFrame('ITEM-883', 'code128')).toBe(true)
    clock = 1_800
    expect(bridge.handleCameraFrame('ITEM-883', 'code128')).toBe(true)

    bridge.reset()
    expect(bridge.handleCameraFrame('ITEM-883', 'code128')).toBe(true)

    expect(events).toEqual([
      { barcode: 'ITEM-882', source: 'camera', symbology: 'code128' },
      { barcode: 'ITEM-883', source: 'camera', symbology: 'code128' },
      { barcode: 'ITEM-883', source: 'camera', symbology: 'code128' },
      { barcode: 'ITEM-883', source: 'camera', symbology: 'code128' },
    ])
    bridge.dispose()
  })

  it('resizes, decodes base64, normalizes filenames, and adaptively compresses captured photos', async () => {
    expect(computeBoundedPhotoResize(4000, 3000, 1600)).toEqual({ width: 1600 })
    expect(computeBoundedPhotoResize(2000, 3200, 1600)).toEqual({ height: 1600 })
    expect(computeBoundedPhotoResize(1200, 900, 1600)).toBeUndefined()
    expect(computeBoundedPhotoResize(undefined, undefined, 1600)).toEqual({ width: 1600 })
    expect(normalizePhotoFilename('IMG 001.PNG', 555)).toBe('IMG-001.jpg')
    expect(normalizePhotoFilename(null, 555, 'jde-photo')).toBe('jde-photo-555.jpg')

    const sampleB64 = Buffer.from('FLOOR-PHOTO').toString('base64')
    expect(decodeBase64ToBytes(sampleB64)).toEqual(new Uint8Array(Buffer.from('FLOOR-PHOTO')))
    expect(() => decodeBase64ToBytes('%%%invalid%%%')).toThrow(/not valid base64/i)

    const qualities: number[] = []
    const driver = createPhotoCaptureDriver({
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

    const canceled = createPhotoCaptureDriver({
      adapters: {
        requestCameraPermission: async () => true,
        launchCamera: async () => undefined,
        compressImage: async () => ({ uri: '' }),
      },
    })
    expect(await canceled.capturePhoto()).toBeUndefined()

    const oversize = createPhotoCaptureDriver({
      maxBytes: 4,
      adapters: {
        requestCameraPermission: async () => true,
        launchCamera: async () => ({ uri: 'file:///tmp/big.jpg', width: 800, height: 600 }),
        compressImage: async () => ({
          uri: 'file:///tmp/big.jpg',
          base64: Buffer.from('0123456789').toString('base64'),
        }),
      },
    })
    await expect(oversize.capturePhoto()).rejects.toThrow(/exceeds/i)
  })
})
