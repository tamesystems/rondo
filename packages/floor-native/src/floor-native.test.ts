import { isLabelPrintNotSentError, LabelPrintNotSentError } from '@tamesystems/floor-io/zpl'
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
  type LabelPrinterSettings,
  type NativeEventEmitterLike,
  type NativeLabelPrinterModule,
  type PhotoCaptureAdapters,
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
        data: 'LOT-9981',
        codeId: 'j',
      }),
    ).toEqual({
      barcode: 'LOT-9981',
      source: 'honeywell-intent',
      symbology: 'j',
    })
    expect(
      extractHardwareIntentBarcode('honeywell-intent', {
        'com.honeywell.decode.intent.action.EDIT_DATA': 'LOT-9981',
      }),
    ).toBeUndefined()

    expect(extractHardwareIntentBarcode('zebra-datawedge', '  PLAIN-SCAN  ')).toEqual({
      barcode: 'PLAIN-SCAN',
      source: 'zebra-datawedge',
    })

    expect(extractHardwareIntentBarcode('zebra-datawedge', { data: '   ' })).toBeUndefined()
    expect(extractHardwareIntentBarcode('honeywell-intent', null)).toBeUndefined()
  })

  it('accepts barcode strings and own fields of plain intent records', () => {
    const decode = (payload: unknown) => extractHardwareIntentBarcode('zebra-datawedge', payload)
    expect(decode('0012')?.barcode).toBe('0012')
    expect(decode(Object.assign(Object.create(null), { data: '0012' }))?.barcode).toBe('0012')
    expect(decode(Object.create({ data: '0012' }))).toBeUndefined()
    expect(decode(Object.assign([], { barcode: '0012' }))).toBeUndefined()
    expect(decode(Object.assign(new Date(), { barcode: '0012' }))).toBeUndefined()
  })

  it('accepts only strings and plain EPC records in a native RFID burst', () => {
    const eventEmitter = createFakeEmitter()
    const reader = createNativeRfidReaderDriver('generic-rfid', { eventEmitter })
    const receive = vi.fn()
    reader.subscribe(receive)
    eventEmitter.emit(DEFAULT_ZEBRA_RFID_ACTION, [
      Object.create({ epc: '0001' }),
      Object.assign([], { epc: '0002' }),
      '0003',
    ])
    expect(receive.mock.calls).toEqual([[[{ epc: '0003' }]]])
  })

  it('drops RFID readings with an invalid RSSI and preserves zero and absent RSSI', () => {
    const eventEmitter = createFakeEmitter()
    const reader = createNativeRfidReaderDriver('generic-rfid', { eventEmitter })
    const receive = vi.fn()
    reader.subscribe(receive)
    const readings = [
      { epc: '0002', rssiDbm: NaN },
      { epc: '0003', rssiDbm: Infinity },
      { epc: '0004', rssiDbm: undefined },
      { epc: '0005', rssiDbm: 0 },
      { epc: '0006' },
    ]
    eventEmitter.emit(DEFAULT_ZEBRA_RFID_ACTION, [{ epc: '0001', rssiDbm: '-99' }, ...readings])
    reader.emitBurst(readings)
    const accepted = [{ epc: '0004' }, { epc: '0005', rssiDbm: 0 }, { epc: '0006' }]
    expect(receive.mock.calls).toStrictEqual([[accepted], [accepted]])
  })

  it.each([
    ['barcode', createZebraDataWedgeDriver, DEFAULT_ZEBRA_DATAWEDGE_ACTION, '0012'],
    [
      'RFID',
      (options: { eventEmitter: NativeEventEmitterLike }) =>
        createNativeRfidReaderDriver('generic-rfid', options),
      DEFAULT_ZEBRA_RFID_ACTION,
      ['0001'],
    ],
    [
      'scale',
      (options: { eventEmitter: NativeEventEmitterLike }) =>
        createNativeWeighScaleDriver('bluetooth-spp', options),
      DEFAULT_SCALE_WEIGHT_EVENT,
      'ST,GS,+00142.50 LB',
    ],
  ] as const)(
    'delivers each %s event once when a listener rebinds',
    (_kind, create, action, payload) => {
      const eventEmitter = createFakeEmitter()
      const driver = create({ eventEmitter })
      let calls = 0
      const receive = () => {
        calls++
        if (calls === 1) {
          unsubscribe()
          driver.subscribe(receive)
        }
      }
      const unsubscribe = driver.subscribe(receive)
      eventEmitter.emit(action, payload)
      expect(calls).toBe(1)
      eventEmitter.emit(action, payload)
      expect(calls).toBe(2)
    },
  )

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
  const job = { label: 'Pallet', zpl: '^XA^PQ1^XZ', copies: 1 }
  const saved = { transport: 'tcp', host: 'dock-a' } as const
  function printerModule() {
    const result = { sent: true, acknowledged: false }
    return {
      sendZplTcp: vi.fn().mockResolvedValue(result),
      sendZplBluetooth: vi.fn().mockResolvedValue(result),
      listPairedBluetoothPrinters: vi.fn(),
    }
  }

  it.each([
    ['tcp://dock-b:9100', 'dock-b', 9100],
    ['tcp://dock-b', 'dock-b', 9100],
    ['tcp://[2001:db8::2]:65535', '2001:db8::2', 65535],
    ['tcp://[::ffff:192.0.2.1]:1', '::ffff:192.0.2.1', 1],
  ] as const)('sends to the explicit TCP endpoint %s', async (endpoint, host, port) => {
    const nativeModule = printerModule()
    const driver = createNativeLabelPrinterDriver(() => saved, { nativeModule })
    await driver.printZpl({ ...job, endpoint })
    expect(nativeModule.sendZplTcp.mock.calls).toEqual([[host, port, job.zpl, 5000]])
    expect(nativeModule.sendZplBluetooth).not.toHaveBeenCalled()
  })

  it('uses the explicit paired Bluetooth printer without saved settings', async () => {
    const nativeModule = printerModule()
    const driver = createNativeLabelPrinterDriver(() => undefined, { nativeModule })
    await driver.printZpl({ ...job, endpoint: 'bt://aa:bb:cc:dd:ee:ff' })
    expect(nativeModule.sendZplBluetooth.mock.calls).toEqual([['aa:bb:cc:dd:ee:ff', job.zpl]])
    expect(nativeModule.sendZplTcp).not.toHaveBeenCalled()
  })

  it.each([
    '',
    'usb://dock',
    'tcp://',
    'tcp://a:0',
    'tcp://a:65536',
    'tcp://a:',
    'tcp://a/path',
    'tcp://a?x',
    'tcp://user@dock',
    'tcp://::1',
    'tcp://[dock]',
    'tcp://[1::2::3]',
    'tcp://256.1.1.1',
    'tcp:// leading-space',
    'bt://bad',
  ])('refuses invalid endpoint "%s" before sending', async (endpoint) => {
    const nativeModule = printerModule()
    const driver = createNativeLabelPrinterDriver(() => saved, { nativeModule })
    const refusal = driver.printZpl({ ...job, endpoint })
    await expect(refusal).rejects.toSatisfy(isLabelPrintNotSentError)
    await expect(refusal).rejects.toThrow(endpoint)
    expect(nativeModule.sendZplTcp).not.toHaveBeenCalled()
    expect(nativeModule.sendZplBluetooth).not.toHaveBeenCalled()
  })

  it.each([
    { transport: 'usb', bluetoothAddress: 'AA:BB:CC:DD:EE:FF' },
    { transport: 'tcp', host: 42 },
    { transport: 'bluetooth', bluetoothAddress: 42 },
    { transport: 'tcp', host: 'printer:9100' },
    { transport: 'tcp', host: ':' },
    { transport: 'tcp', host: 'dock-a', port: 0 },
  ])('refuses invalid saved settings %j before sending', async (input) => {
    const settings = input as LabelPrinterSettings
    const nativeModule = printerModule()
    const driver = createNativeLabelPrinterDriver(() => settings, { nativeModule })
    expect(validatePrinterSettings(settings)).toEqual(expect.any(String))
    await expect(driver.printZpl(job)).rejects.toSatisfy(isLabelPrintNotSentError)
    expect(nativeModule.sendZplTcp).not.toHaveBeenCalled()
    expect(nativeModule.sendZplBluetooth).not.toHaveBeenCalled()
  })

  it.each(['no settings', 'no module', 'settings lookup failed', 'module lookup failed'])(
    'reports zero handoffs when %s',
    async (failure) => {
      const nativeModule = printerModule()
      const driver = createNativeLabelPrinterDriver(
        () => {
          if (failure === 'settings lookup failed') {
            throw new Error('Storage unavailable')
          }
          return failure === 'no settings' ? undefined : saved
        },
        {
          getNativeModule: () => {
            if (failure === 'module lookup failed') {
              throw new Error('Bridge unavailable')
            }
            return failure === 'no module' ? undefined : nativeModule
          },
        },
      )
      await expect(driver.printZpl(job)).rejects.toSatisfy(isLabelPrintNotSentError)
      expect(nativeModule.sendZplTcp).not.toHaveBeenCalled()
      expect(nativeModule.sendZplBluetooth).not.toHaveBeenCalled()
    },
  )

  it.each([new Error('not sent'), new LabelPrintNotSentError()])(
    'keeps a native rejection uncertain after one handoff',
    async (cause) => {
      const nativeModule = printerModule()
      nativeModule.sendZplTcp.mockRejectedValue(cause)
      const driver = createNativeLabelPrinterDriver(() => saved, { nativeModule })
      await expect(driver.printZpl(job)).rejects.toMatchObject({ name: 'Error' })
      expect(nativeModule.sendZplTcp).toHaveBeenCalledTimes(1)
      expect(nativeModule.sendZplBluetooth).not.toHaveBeenCalled()
    },
  )

  it('keeps an incomplete accessory write uncertain without resending the prefix', async () => {
    const nativeModule = printerModule()
    const incomplete = Object.assign(new Error('Wrote 10 of 100 bytes'), {
      code: 'PRINTER_BT_INCOMPLETE',
    })
    nativeModule.sendZplBluetooth.mockRejectedValue(incomplete)
    const driver = createNativeLabelPrinterDriver(() => undefined, {
      nativeModule,
      bluetoothIdentifierKind: 'accessory',
    })
    const zpl = 'A'.repeat(100)
    await expect(
      driver.printZpl({ ...job, zpl, endpoint: 'bt://Zq521a123' }),
    ).rejects.toMatchObject({ name: 'Error', cause: incomplete })
    expect(nativeModule.sendZplBluetooth.mock.calls).toEqual([['Zq521a123', zpl]])
  })

  it.each(['2001:db8::1', '[2001:db8::1]'])('formats saved IPv6 host %s with brackets', (host) => {
    expect(validatePrinterSettings({ transport: 'tcp', host })).toBeUndefined()
    expect(formatPrinterSummary({ transport: 'tcp', host })).toBe('[2001:db8::1]:9100')
  })

  it.each([NaN, Infinity, 1.5, 0, 120001])('rejects timeout %s at construction', (timeoutMs) => {
    expect(() => createNativeLabelPrinterDriver(() => saved, { timeoutMs })).toThrow(/timeout/i)
  })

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
        { name: 'Serial only', address: 'ZQ521A123' },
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
    expect(await btDriver.printZpl({ label: 'Bin', zpl: '^XA^PQ2^XZ', copies: 2 })).toEqual({
      acknowledged: false,
    })
    expect(sendZplBluetooth).toHaveBeenCalledWith('AA:BB:CC:DD:EE:FF', '^XA^PQ2^XZ')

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
    Object.create({ sent: false, acknowledged: false }),
    Object.create({ sent: true, acknowledged: true }),
    Object.assign(Object.create({}), { sent: true, acknowledged: true }),
    Object.assign([], { sent: true, acknowledged: true }),
    'ok',
    { sent: true },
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
    ).rejects.toSatisfy(isLabelPrintNotSentError)
  })
})

describe('@tamesystems/floor-native camera scan and photo capture adapters', () => {
  const adapters: PhotoCaptureAdapters = {
    requestCameraPermission: async () => true,
    launchCamera: async () => ({ uri: 'original', width: 800, height: 600 }),
    compressImage: async () => ({ uri: 'x', base64: 'TQ==' }),
  }

  it.each(['=', 'A', 'TQ==junk', 'TQ=', 'TWE==', 'T Q==', 'TQ==\n', 'T-Q=', 'TR==', 'TWF='])(
    'rejects malformed capture data %j',
    async (base64) => {
      const driver = createPhotoCaptureDriver({
        adapters: { ...adapters, compressImage: async () => ({ uri: 'x', base64 }) },
      })
      await expect(driver.capturePhoto()).rejects.toThrow(
        'Captured photo data was not valid base64.',
      )
    },
  )

  it.each(['TQ', 'TQ==', 'TWE', 'TWE=', 'TWFu', '+/8='])(
    'decodes the complete standard base64 input %j',
    (input) => {
      expect(decodeBase64ToBytes(input)).toEqual(new Uint8Array(Buffer.from(input, 'base64')))
    },
  )

  it('skips oversized camera data before allocating a decoded buffer', async () => {
    const compressImage = vi
      .fn(adapters.compressImage)
      .mockResolvedValueOnce({ uri: 'large', base64: 'A'.repeat(40_000_000) })
    const sizes: number[] = []
    const constructor = new Proxy(Uint8Array, {
      construct(target, args: [number | ArrayLike<number>]) {
        sizes.push(typeof args[0] === 'number' ? args[0] : args[0].length)
        return Reflect.construct(target, args)
      },
    })
    vi.stubGlobal('Uint8Array', constructor)
    try {
      await createPhotoCaptureDriver({ adapters: { ...adapters, compressImage } }).capturePhoto()
    } finally {
      vi.unstubAllGlobals()
    }
    expect(sizes).toEqual([1])
    expect(compressImage).toHaveBeenCalledTimes(2)
  })

  it('uses measured portrait dimensions before resizing a partially described photo', async () => {
    const compressImage = vi
      .fn(adapters.compressImage)
      .mockResolvedValueOnce({ uri: 'measured', width: 800, height: 4000, base64: 'TQ==' })
    const driver = createPhotoCaptureDriver({
      adapters: {
        ...adapters,
        launchCamera: async () => ({ uri: 'original', height: 4000 }),
        compressImage,
      },
    })
    expect((await driver.capturePhoto())?.bytes).toEqual(new Uint8Array([77]))
    expect(compressImage.mock.calls.map(([{ uri, resize }]) => [uri, resize])).toEqual([
      ['original', undefined],
      ['original', { height: 1600 }],
    ])
  })

  it('keeps a measured photo within the box at its original size', async () => {
    const compressImage = vi
      .fn(adapters.compressImage)
      .mockResolvedValueOnce({ uri: 'measured', width: 320, height: 480, base64: 'TQ==' })
    const driver = createPhotoCaptureDriver({
      maxBytes: 1,
      adapters: { ...adapters, launchCamera: async () => ({ uri: 'original' }), compressImage },
    })
    expect((await driver.capturePhoto())?.bytes).toEqual(new Uint8Array([77]))
    expect(compressImage.mock.calls.map(([{ resize }]) => resize)).toEqual([undefined])
  })

  it('refuses a capture whose dimensions cannot be established', async () => {
    const driver = createPhotoCaptureDriver({
      adapters: { ...adapters, launchCamera: async () => ({ uri: 'original', height: 4000 }) },
    })
    await expect(driver.capturePhoto()).rejects.toThrow(
      'Could not determine the captured photo dimensions.',
    )
  })

  it('sanitizes and bounds fallback filenames', () => {
    expect(normalizePhotoFilename(null, 123, '../photos/é')).toBe('photos-123.jpg')
    expect(normalizePhotoFilename(null, 123, 'x'.repeat(200))).toMatch(/^x{1,48}-123\.jpg$/)
    expect(normalizePhotoFilename(null, 123, 'é')).toBe('floor-photo-123.jpg')
  })

  it('expires the previous scan after a clock rollback', () => {
    let clock = 10_000
    const bridge = createCameraScanBridge({ now: () => clock })
    expect(bridge.handleCameraFrame('A')).toBe(true)
    clock = 1_000
    expect(bridge.handleCameraFrame('A')).toBe(true)
    expect(bridge.handleCameraFrame('A')).toBe(false)
  })

  it.each([0, -1, 0.5, NaN, Infinity])(
    'rejects invalid photo limit %s at construction',
    (value) => {
      expect(() => createPhotoCaptureDriver({ adapters, maxDimension: value })).toThrow(
        /maxDimension/,
      )
      expect(() => createPhotoCaptureDriver({ adapters, maxBytes: value })).toThrow(/maxBytes/)
    },
  )

  it.each([-1, NaN, Infinity])('rejects invalid camera cooldown %s at construction', (value) => {
    expect(() => createCameraScanBridge({ dedupeWindowMs: value })).toThrow(/dedupeWindowMs/)
  })

  it('allows consecutive identical frames when dedupe is disabled', () => {
    const bridge = createCameraScanBridge({ dedupeWindowMs: 0, now: () => 1000 })
    expect(bridge.handleCameraFrame('A')).toBe(true)
    expect(bridge.handleCameraFrame('A')).toBe(true)
  })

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
    expect(() => computeBoundedPhotoResize(undefined, undefined, 1600)).toThrow(/dimensions/)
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
