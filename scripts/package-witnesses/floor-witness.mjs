// Packed-tarball consumer witness suite for @tamesystems/floor-io (+ /geo, /rfid, /scale,
// /signature, /zpl) and @tamesystems/floor-native. Covers all 64 runtime exports.

/**
 * @typedef {{
 *   readonly ok: (value: unknown, message?: string) => void
 *   readonly equal: (actual: unknown, expected: unknown, message?: string) => void
 *   readonly notEqual: (actual: unknown, expected: unknown, message?: string) => void
 *   readonly deepEqual: (actual: unknown, expected: unknown, message?: string) => void
 *   readonly match: (value: string, regExp: RegExp, message?: string) => void
 *   readonly throws: (fn: () => unknown, error?: unknown) => void
 *   readonly rejects: (fn: () => Promise<unknown>, error?: unknown) => Promise<void>
 * }} AssertLike
 *
 * @typedef {{
 *   readonly consumerDir: string
 *   readonly importPackage: (specifier: string) => Promise<Record<string, unknown>>
 *   readonly createTempDir: (prefix?: string) => string
 *   readonly assert: AssertLike
 * }} WitnessCtx
 *
 * @typedef {{
 *   readonly id: string
 *   readonly symbols: readonly string[]
 *   readonly positive: (ctx: WitnessCtx) => void | Promise<void>
 *   readonly negativeControl: (ctx: WitnessCtx) => void | Promise<void>
 * }} WitnessDef
 *
 * @typedef {(def: WitnessDef) => WitnessDef} DefineWitness
 *
 * @typedef {{
 *   readonly notify: (kind: 'error' | 'success') => void
 *   readonly speak?: (text: string) => void
 *   readonly trigger: (kind: 'error' | 'success') => Promise<void>
 *   readonly dispose: () => void
 * }} FeedbackLike
 *
 * @typedef {{
 *   readonly SCAN_PATTERN_MAX_CHARS: number
 *   readonly evaluateScanSubmission: (raw: string, suffix?: string) => unknown
 *   readonly validateScanRulePattern: (pattern: string) => string | undefined
 *   readonly classifyScannedBarcode: (raw: string, rules?: readonly Record<string, unknown>[]) => { readonly value: string; readonly rule?: { readonly id: string } }
 *   readonly normalizeScannedBarcode: (raw: string, steps: readonly Record<string, unknown>[]) => unknown
 *   readonly parseGs1Barcode: (raw: string) => { readonly gtin?: string; readonly lot?: string; readonly expiryDate?: string; readonly quantity?: string } | undefined
 *   readonly positiveQuantityMessage: string
 *   readonly parseQuantity: (input: string, precision: number) => { readonly kind: string; readonly value?: number }
 *   readonly parseQuantityWithRule: (input: string, rule: Record<string, unknown>) => unknown
 *   readonly formatQuantity: (val: number | string, unit?: string) => string
 *   readonly DEFAULT_ERROR_VIBRATION_PATTERN: readonly number[]
 *   readonly SILENT_OPERATOR_FEEDBACK: { readonly notify: (kind: 'error' | 'success') => void }
 *   readonly createOperatorFeedback: (opts: Record<string, unknown>) => FeedbackLike
 *   readonly createAudioHapticFeedback: (opts: Record<string, unknown>) => FeedbackLike
 * }} FloorMod
 *
 * @typedef {{ readonly latitude: number; readonly longitude: number }} GeoPointLike
 * @typedef {{
 *   readonly haversineDistanceMeters: (a: GeoPointLike, b: GeoPointLike) => number
 *   readonly evaluateGeofence: (pt: GeoPointLike, fence: GeoPointLike & { readonly radiusMeters: number }) => { readonly inside: boolean; readonly distanceMeters: number }
 *   readonly parseLocationValue: (raw: unknown) => GeoPointLike | undefined
 *   readonly formatLocationSummary: (pt: GeoPointLike | undefined) => string
 * }} GeoMod
 *
 * @typedef {{
 *   readonly normalizeRfidEpc: (raw: string) => string
 *   readonly parseRfidBurstInput: (raw: string) => readonly { readonly epc: string }[]
 *   readonly readRfidBatchState: (raw: unknown) => readonly string[]
 *   readonly mergeRfidBatch: (existing: readonly string[], incoming: readonly unknown[], opts?: Record<string, unknown>) => { readonly epcs: readonly string[]; readonly added: number; readonly ignored: number; readonly overCapacity?: true }
 * }} RfidMod
 *
 * @typedef {{ readonly grossWeight: number; readonly tareWeight: number; readonly netWeight: number; readonly unit: string; readonly stable: boolean }} ScaleReadingLike
 * @typedef {{
 *   readonly isScaleWeightUnit: (val: string) => boolean
 *   readonly parseScaleWeightValue: (raw: unknown) => ScaleReadingLike | undefined
 *   readonly validateScaleWeightReading: (reading: ScaleReadingLike | undefined, bounds?: Record<string, unknown>) => { readonly valid: boolean }
 *   readonly formatScaleWeightSummary: (reading: ScaleReadingLike) => string
 * }} ScaleMod
 *
 * @typedef {{
 *   readonly encodeSignatureRasterPng: (strokes: readonly (readonly { readonly x: number; readonly y: number }[])[], opts?: Record<string, unknown>) => { readonly mimeType: string; readonly fileName: string; readonly strokeCount: number; readonly bytes: Uint8Array; readonly dataUri: string }
 * }} SignatureMod
 *
 * @typedef {{
 *   readonly MAX_LABEL_COPIES: number
 *   readonly clampLabelCopies: (raw: unknown) => number
 *   readonly LabelPrintNotSentError: new (msg?: string) => { readonly dispatch: string }
 *   readonly isLabelPrintNotSentError: (v: unknown) => boolean
 *   readonly readZplPath: (src: unknown, path: string) => unknown
 *   readonly sanitizeZplValue: (raw: unknown) => string
 *   readonly prepareZplLabel: (tpl: string, vals: Record<string, unknown>, copies?: unknown) => { readonly zpl: string; readonly copies: number } | { readonly error: string }
 *   readonly renderZplLabel: (tpl: string, vals: Record<string, unknown>, copies?: number) => string
 * }} ZplMod
 *
 * @typedef {{ readonly subscribe: (fn: (event: { readonly barcode: string }) => void) => () => void; readonly emit: (barcode: string, sym?: string) => void; readonly dispose: () => void }} ScannerDriverLike
 * @typedef {{ readonly subscribe: (fn: (tags: readonly { readonly epc: string }[]) => void) => () => void; readonly dispose: () => void }} RfidDriverLike
 * @typedef {{ readonly subscribe: (fn: (reading: ScaleReadingLike) => void) => () => void; readonly emitRawPacket: (pkt: string) => ScaleReadingLike | undefined; readonly dispose: () => void }} ScaleDriverLike
 * @typedef {{ readonly printZpl: (req: Record<string, unknown>) => Promise<{ readonly acknowledged: boolean }> }} PrinterDriverLike
 * @typedef {PrinterDriverLike & { readonly jobs: readonly unknown[]; readonly clear: () => void }} MockPrinterDriverLike
 * @typedef {{ readonly driver: ScannerDriverLike; readonly handleCameraFrame: (barcode: string, sym?: string) => boolean; readonly reset: () => void; readonly dispose: () => void }} CameraBridgeLike
 * @typedef {{ readonly capturePhoto: () => Promise<{ readonly fileName: string; readonly mimeType: string; readonly bytes: Uint8Array } | undefined> }} PhotoDriverLike
 *
 * @typedef {{
 *   readonly DEFAULT_ZEBRA_DATAWEDGE_ACTION: string
 *   readonly DEFAULT_HONEYWELL_SCAN_ACTION: string
 *   readonly DEFAULT_ZEBRA_RFID_ACTION: string
 *   readonly DEFAULT_SCALE_WEIGHT_EVENT: string
 *   readonly provisionZebraDataWedgeProfile: (opts?: Record<string, unknown>) => Promise<boolean>
 *   readonly extractHardwareIntentBarcode: (kind: string, payload: unknown) => { readonly barcode: string } | undefined
 *   readonly createNativeScannerDriver: (kind?: string, opts?: Record<string, unknown>) => ScannerDriverLike
 *   readonly createZebraDataWedgeDriver: (opts?: Record<string, unknown>) => ScannerDriverLike
 *   readonly createHoneywellIntentDriver: (opts?: Record<string, unknown>) => ScannerDriverLike
 *   readonly createKeyboardWedgeDriver: () => ScannerDriverLike
 *   readonly createNativeRfidReaderDriver: (kind?: string, opts?: Record<string, unknown>) => RfidDriverLike
 *   readonly createNativeWeighScaleDriver: (kind?: string, opts?: Record<string, unknown>) => ScaleDriverLike
 *   readonly DEFAULT_ZPL_TCP_PORT: number
 *   readonly DEFAULT_ZPL_TCP_TIMEOUT_MS: number
 *   readonly DEFAULT_TEST_LABEL_ZPL: string
 *   readonly resolveNativeLabelPrinterModule: (cand: unknown) => unknown
 *   readonly parseZebraHostStatusReply: (raw: string) => { readonly acknowledged: boolean; readonly fault?: string }
 *   readonly validatePrinterSettings: (settings: Record<string, unknown>) => string | undefined
 *   readonly formatPrinterSummary: (settings: Record<string, unknown> | undefined) => string
 *   readonly listPairedBluetoothPrinters: (mod?: unknown) => Promise<readonly unknown[]>
 *   readonly createNativeLabelPrinterDriver: (getSettings: () => Record<string, unknown> | undefined, opts?: Record<string, unknown>) => PrinterDriverLike
 *   readonly createMockLabelPrinterDriver: (opts?: Record<string, unknown>) => MockPrinterDriverLike
 *   readonly INDUSTRIAL_BARCODE_TYPES: readonly string[]
 *   readonly DEFAULT_PHOTO_MAX_BYTES: number
 *   readonly DEFAULT_PHOTO_MAX_DIMENSION: number
 *   readonly computeBoundedPhotoResize: (w: number | undefined, h: number | undefined, max?: number) => unknown
 *   readonly decodeBase64ToBytes: (raw: string) => Uint8Array
 *   readonly normalizePhotoFilename: (name: string | null | undefined, nowMs: number) => string
 *   readonly createPhotoCaptureDriver: (opts: Record<string, unknown>) => PhotoDriverLike
 *   readonly createCameraScanBridge: (opts?: Record<string, unknown>) => CameraBridgeLike
 * }} NativeMod
 */

const FLOOR_SPEC = '@tamesystems/floor-io'
const GEO_SPEC = '@tamesystems/floor-io/geo'
const RFID_SPEC = '@tamesystems/floor-io/rfid'
const SCALE_SPEC = '@tamesystems/floor-io/scale'
const SIG_SPEC = '@tamesystems/floor-io/signature'
const ZPL_SPEC = '@tamesystems/floor-io/zpl'
const NATIVE_SPEC = '@tamesystems/floor-native'

/**
 * @param {WitnessCtx} ctx
 * @returns {Promise<FloorMod>}
 */
async function loadFloor(ctx) {
  return /** @type {FloorMod} */ (/** @type {unknown} */ (await ctx.importPackage(FLOOR_SPEC)))
}

/**
 * @param {WitnessCtx} ctx
 * @returns {Promise<GeoMod>}
 */
async function loadGeo(ctx) {
  return /** @type {GeoMod} */ (/** @type {unknown} */ (await ctx.importPackage(GEO_SPEC)))
}

/**
 * @param {WitnessCtx} ctx
 * @returns {Promise<RfidMod>}
 */
async function loadRfid(ctx) {
  return /** @type {RfidMod} */ (/** @type {unknown} */ (await ctx.importPackage(RFID_SPEC)))
}

/**
 * @param {WitnessCtx} ctx
 * @returns {Promise<ScaleMod>}
 */
async function loadScale(ctx) {
  return /** @type {ScaleMod} */ (/** @type {unknown} */ (await ctx.importPackage(SCALE_SPEC)))
}

/**
 * @param {WitnessCtx} ctx
 * @returns {Promise<SignatureMod>}
 */
async function loadSignature(ctx) {
  return /** @type {SignatureMod} */ (/** @type {unknown} */ (await ctx.importPackage(SIG_SPEC)))
}

/**
 * @param {WitnessCtx} ctx
 * @returns {Promise<ZplMod>}
 */
async function loadZpl(ctx) {
  return /** @type {ZplMod} */ (/** @type {unknown} */ (await ctx.importPackage(ZPL_SPEC)))
}

/**
 * @param {WitnessCtx} ctx
 * @returns {Promise<NativeMod>}
 */
async function loadNative(ctx) {
  return /** @type {NativeMod} */ (/** @type {unknown} */ (await ctx.importPackage(NATIVE_SPEC)))
}

function createFakeEmitter() {
  /** @type {Map<string, Set<(payload: unknown) => void>>} */
  const listeners = new Map()
  let removed = 0
  return {
    get removedCount() {
      return removed
    },
    /**
     * @param {string} eventName
     * @param {(payload: unknown) => void} listener
     */
    addListener(eventName, listener) {
      let set = listeners.get(eventName)
      if (set === undefined) {
        set = new Set()
        listeners.set(eventName, set)
      }
      set.add(listener)
      return {
        remove() {
          if (set.delete(listener)) {
            removed += 1
          }
        },
      }
    },
    /**
     * @param {string} eventName
     * @param {unknown} payload
     */
    emit(eventName, payload) {
      const set = listeners.get(eventName)
      if (set !== undefined) {
        for (const fn of Array.from(set)) {
          fn(payload)
        }
      }
    },
  }
}

/**
 * @param {DefineWitness} definePackageWitness
 * @returns {WitnessDef}
 */
function makeScanAndQuantityWitness(definePackageWitness) {
  return definePackageWitness({
    id: 'floor-io-scan-and-quantity',
    symbols: [
      '@tamesystems/floor-io#SCAN_PATTERN_MAX_CHARS',
      '@tamesystems/floor-io#evaluateScanSubmission',
      '@tamesystems/floor-io#validateScanRulePattern',
      '@tamesystems/floor-io#classifyScannedBarcode',
      '@tamesystems/floor-io#normalizeScannedBarcode',
      '@tamesystems/floor-io#parseGs1Barcode',
      '@tamesystems/floor-io#positiveQuantityMessage',
      '@tamesystems/floor-io#parseQuantity',
      '@tamesystems/floor-io#parseQuantityWithRule',
      '@tamesystems/floor-io#formatQuantity',
    ],
    async positive(ctx) {
      const floor = await loadFloor(ctx)
      ctx.assert.equal(floor.SCAN_PATTERN_MAX_CHARS, 200)
      ctx.assert.deepEqual(floor.evaluateScanSubmission('  LOT-42  '), {
        kind: 'scan',
        value: 'LOT-42',
      })
      ctx.assert.deepEqual(floor.evaluateScanSubmission('PART1-', '-'), { kind: 'accumulate' })
      ctx.assert.equal(floor.validateScanRulePattern('^LOT-[0-9]+$'), undefined)

      const classified = floor.classifyScannedBarcode('LOT-42', [
        { id: 'lot', label: 'Lot', prefix: 'LOT-', pattern: '^LOT-\\d+$', stripPrefix: true },
      ])
      ctx.assert.equal(classified.value, '42')
      ctx.assert.equal(classified.rule?.id, 'lot')

      const lookupSteps = [
        { kind: 'padStart', length: 13, fill: '0', whenLength: 12, digitsOnly: true },
      ]
      const rawValue = '123456789012'
      const normalizedValue = '0123456789012'
      const appliedSteps = [{ kind: 'padStart', before: rawValue, after: normalizedValue }]
      ctx.assert.deepEqual(floor.normalizeScannedBarcode(rawValue, lookupSteps), {
        rawValue,
        normalizedValue,
        changed: true,
        appliedSteps,
      })
      const lookup = { id: 'lookup', label: 'Lookup', pattern: '^\\d{12}$', normalize: lookupSteps }
      ctx.assert.deepEqual(floor.classifyScannedBarcode(` ${rawValue} `, [lookup]), {
        rawValue: ` ${rawValue} `,
        value: normalizedValue,
        normalizedValue,
        appliedSteps,
        rule: lookup,
      })

      const gs1 = floor.parseGs1Barcode('(01)00012345678905(10)LOT9(17)261231(37)24')
      ctx.assert.equal(gs1?.gtin, '00012345678905')
      ctx.assert.equal(gs1?.lot, 'LOT9')
      ctx.assert.equal(gs1?.expiryDate, '2026-12-31')
      ctx.assert.equal(gs1?.quantity, '24')

      ctx.assert.equal(typeof floor.positiveQuantityMessage, 'string')
      ctx.assert.ok(floor.positiveQuantityMessage.length > 0)
      ctx.assert.deepEqual(floor.parseQuantity('12.50', 2), { kind: 'valid', value: 12.5 })
      ctx.assert.deepEqual(
        floor.parseQuantityWithRule(' 012.50 ', {
          syntax: 'decimal',
          precision: 2,
          allowZero: false,
        }),
        { kind: 'valid', rawValue: ' 012.50 ', normalizedValue: '012.50', value: 12.5 },
      )
      ctx.assert.equal(floor.formatQuantity(24, 'EA'), '24\u00A0EA')
    },
    async negativeControl(ctx) {
      const floor = await loadFloor(ctx)
      ctx.assert.deepEqual(floor.evaluateScanSubmission('   '), { kind: 'ignore' })
      ctx.assert.equal(typeof floor.validateScanRulePattern('[unclosed'), 'string')
      ctx.assert.equal(
        typeof floor.validateScanRulePattern('a'.repeat(floor.SCAN_PATTERN_MAX_CHARS + 1)),
        'string',
      )
      ctx.assert.equal(floor.parseGs1Barcode('not-gs1-barcode'), undefined)
      ctx.assert.equal(floor.parseQuantity('1e5', 2).kind, 'invalid')
      ctx.assert.throws(() => floor.parseQuantity('10', 7), RangeError)
      ctx.assert.throws(
        () => floor.normalizeScannedBarcode('abc', [{ kind: 'prepend', whenLength: 12 }]),
        RangeError,
      )
      ctx.assert.throws(
        () => floor.normalizeScannedBarcode('ß'.repeat(4096), [{ kind: 'case', to: 'upper' }]),
        RangeError,
      )
      ctx.assert.deepEqual(
        floor.parseQuantityWithRule('1.25', { syntax: 'integer', allowZero: true }),
        {
          kind: 'invalid',
          rawValue: '1.25',
          normalizedValue: '1.25',
          reason: 'integer-only',
          message: 'Enter a whole number.',
        },
      )
      ctx.assert.throws(
        () => floor.parseQuantityWithRule('1', { syntax: 'decimal', allowZero: 'false' }),
        RangeError,
      )
      ctx.assert.throws(() => floor.formatQuantity(Number.NaN, 'EA'), RangeError)
    },
  })
}

/**
 * @param {DefineWitness} definePackageWitness
 * @returns {WitnessDef}
 */
function makeFeedbackWitness(definePackageWitness) {
  return definePackageWitness({
    id: 'floor-io-feedback',
    symbols: [
      '@tamesystems/floor-io#DEFAULT_ERROR_VIBRATION_PATTERN',
      '@tamesystems/floor-io#SILENT_OPERATOR_FEEDBACK',
      '@tamesystems/floor-io#createOperatorFeedback',
      '@tamesystems/floor-io#createAudioHapticFeedback',
    ],
    async positive(ctx) {
      const floor = await loadFloor(ctx)
      ctx.assert.deepEqual(floor.DEFAULT_ERROR_VIBRATION_PATTERN, [0, 400, 150, 400])
      floor.SILENT_OPERATOR_FEEDBACK.notify('success')

      /** @type {string[]} */
      const events = []
      /** @type {string[]} */
      const spoken = []
      const fb = floor.createOperatorFeedback({
        channels: [
          {
            /** @param {string} kind */
            trigger(kind) {
              events.push(kind)
            },
            dispose() {
              events.push('disposed')
            },
          },
        ],
        /** @param {string} text */
        speak(text) {
          spoken.push(text)
        },
      })
      await fb.trigger('success')
      fb.speak?.('Ready')
      fb.dispose()
      ctx.assert.deepEqual(events, ['success', 'disposed'])
      ctx.assert.deepEqual(spoken, ['Ready'])

      /** @type {string[]} */
      const played = []
      /** @type {string[]} */
      const hapticsCalls = []
      let removed = 0
      const ah = floor.createAudioHapticFeedback({
        isNativePlatform: () => true,
        sources: { success: 'ok.wav', error: 'err.wav' },
        loadAudio: async () => ({
          setAudioModeAsync: async () => undefined,
          /** @param {string} src */
          createAudioPlayer: (src) => ({
            seekTo: async () => undefined,
            play: () => {
              played.push(src)
            },
            remove: () => {
              removed += 1
            },
          }),
        }),
        loadHaptics: async () => ({
          NotificationFeedbackType: { Success: 'OK', Error: 'ERR' },
          /** @param {string} t */
          notificationAsync: async (t) => {
            hapticsCalls.push(t)
          },
        }),
      })
      await ah.trigger('success')
      ah.dispose()
      ctx.assert.deepEqual(played, ['ok.wav'])
      ctx.assert.deepEqual(hapticsCalls, ['OK'])
      ctx.assert.equal(removed, 1)
    },
    async negativeControl(ctx) {
      const floor = await loadFloor(ctx)
      /** @type {string[]} */
      const secondHits = []
      const fb = floor.createOperatorFeedback({
        channels: [
          {
            trigger() {
              throw new Error('broken speaker')
            },
          },
          {
            /** @param {string} kind */
            trigger(kind) {
              secondHits.push(kind)
            },
          },
        ],
      })
      await fb.trigger('error')
      fb.dispose()
      await fb.trigger('success')
      ctx.assert.deepEqual(secondHits, ['error'])

      /** @type {(readonly number[])[]} */
      const vibrated = []
      const ah = floor.createAudioHapticFeedback({
        isNativePlatform: () => true,
        sources: { success: 'ok.wav', error: 'err.wav' },
        loadAudio: async () => {
          throw new Error('audio unavailable')
        },
        loadHaptics: async () => {
          throw new Error('haptics unavailable')
        },
        /** @param {readonly number[]} pattern */
        vibrate: (pattern) => {
          vibrated.push(pattern)
        },
      })
      await ah.trigger('error')
      ctx.assert.deepEqual(vibrated, [floor.DEFAULT_ERROR_VIBRATION_PATTERN])
    },
  })
}

/**
 * @param {DefineWitness} definePackageWitness
 * @returns {WitnessDef}
 */
function makeGeoWitness(definePackageWitness) {
  return definePackageWitness({
    id: 'floor-io-geo',
    symbols: [
      '@tamesystems/floor-io/geo#haversineDistanceMeters',
      '@tamesystems/floor-io/geo#evaluateGeofence',
      '@tamesystems/floor-io/geo#parseLocationValue',
      '@tamesystems/floor-io/geo#formatLocationSummary',
    ],
    async positive(ctx) {
      const geo = await loadGeo(ctx)
      const pt = geo.parseLocationValue('39.9612, -82.9988')
      ctx.assert.ok(pt !== undefined)
      if (pt !== undefined) {
        ctx.assert.deepEqual(pt, { latitude: 39.9612, longitude: -82.9988 })
        ctx.assert.equal(geo.formatLocationSummary(pt), '39.96120, -82.99880')
        ctx.assert.equal(geo.haversineDistanceMeters(pt, pt), 0)

        const inside = geo.evaluateGeofence(pt, {
          latitude: 39.9613,
          longitude: -82.9988,
          radiusMeters: 200,
        })
        ctx.assert.equal(inside.inside, true)
        ctx.assert.ok(inside.distanceMeters < 200)
      }
    },
    async negativeControl(ctx) {
      const geo = await loadGeo(ctx)
      ctx.assert.equal(geo.parseLocationValue({ latitude: 95, longitude: 0 }), undefined)
      ctx.assert.equal(geo.parseLocationValue('bad-coords'), undefined)
      ctx.assert.equal(geo.formatLocationSummary(undefined), '')

      const outside = geo.evaluateGeofence(
        { latitude: 40.7128, longitude: -74.006 },
        { latitude: 39.9612, longitude: -82.9988, radiusMeters: 500 },
      )
      ctx.assert.equal(outside.inside, false)
      ctx.assert.ok(outside.distanceMeters > 500)
    },
  })
}

/**
 * @param {DefineWitness} definePackageWitness
 * @returns {WitnessDef}
 */
function makeRfidWitness(definePackageWitness) {
  return definePackageWitness({
    id: 'floor-io-rfid',
    symbols: [
      '@tamesystems/floor-io/rfid#normalizeRfidEpc',
      '@tamesystems/floor-io/rfid#parseRfidBurstInput',
      '@tamesystems/floor-io/rfid#readRfidBatchState',
      '@tamesystems/floor-io/rfid#mergeRfidBatch',
    ],
    async positive(ctx) {
      const rfid = await loadRfid(ctx)
      ctx.assert.equal(rfid.normalizeRfidEpc(' 0034 abcd '), '0034ABCD')
      const burst = rfid.parseRfidBurstInput('0034aa, 0034bb\n0034cc')
      ctx.assert.deepEqual(
        burst.map((r) => r.epc),
        ['0034AA', '0034BB', '0034CC'],
      )
      ctx.assert.deepEqual(rfid.readRfidBatchState(['0034aa']), ['0034AA'])

      const merged = rfid.mergeRfidBatch(['0034AA'], [{ epc: '0034bb', rssiDbm: -45 }], {
        epcPrefix: '0034',
        minRssiDbm: -60,
        maxTags: 10,
      })
      ctx.assert.deepEqual(merged.epcs, ['0034AA', '0034BB'])
      ctx.assert.equal(merged.added, 1)
      ctx.assert.equal(merged.ignored, 0)
    },
    async negativeControl(ctx) {
      const rfid = await loadRfid(ctx)
      ctx.assert.deepEqual(rfid.readRfidBatchState(12345), [])
      const merged = rfid.mergeRfidBatch(
        ['0034AA', '0034BB'],
        [
          { epc: '0034AA', rssiDbm: -40 },
          { epc: '9999ZZ', rssiDbm: -40 },
          { epc: '0034CC', rssiDbm: -90 },
        ],
        { epcPrefix: '0034', minRssiDbm: -60, maxTags: 1 },
      )
      ctx.assert.equal(merged.added, 0)
      ctx.assert.equal(merged.ignored, 3)
      ctx.assert.equal(merged.overCapacity, true)
    },
  })
}

/**
 * @param {DefineWitness} definePackageWitness
 * @returns {WitnessDef}
 */
function makeScaleWitness(definePackageWitness) {
  return definePackageWitness({
    id: 'floor-io-scale',
    symbols: [
      '@tamesystems/floor-io/scale#isScaleWeightUnit',
      '@tamesystems/floor-io/scale#parseScaleWeightValue',
      '@tamesystems/floor-io/scale#validateScaleWeightReading',
      '@tamesystems/floor-io/scale#formatScaleWeightSummary',
    ],
    async positive(ctx) {
      const scale = await loadScale(ctx)
      ctx.assert.equal(scale.isScaleWeightUnit('LB'), true)
      const reading = scale.parseScaleWeightValue('ST,GS,+00142.50 LB')
      ctx.assert.ok(reading !== undefined)
      if (reading !== undefined) {
        ctx.assert.deepEqual(reading, {
          grossWeight: 142.5,
          tareWeight: 0,
          netWeight: 142.5,
          unit: 'LB',
          stable: true,
        })
        ctx.assert.deepEqual(
          scale.validateScaleWeightReading(reading, {
            expectedUnit: 'LB',
            minNetWeight: 0,
            maxNetWeight: 500,
          }),
          { valid: true },
        )
        ctx.assert.equal(scale.formatScaleWeightSummary(reading), '142.5 LB · Stable')
      }
    },
    async negativeControl(ctx) {
      const scale = await loadScale(ctx)
      ctx.assert.equal(scale.isScaleWeightUnit('TON'), false)
      ctx.assert.equal(scale.parseScaleWeightValue('not-a-weight'), undefined)
      ctx.assert.equal(
        scale.parseScaleWeightValue({
          grossWeight: 10,
          tareWeight: 2,
          netWeight: 5,
          unit: 'LB',
          stable: true,
        }),
        undefined,
      )
      const unstable = scale.parseScaleWeightValue('US,NT,12.4 KG')
      ctx.assert.equal(
        scale.validateScaleWeightReading(unstable, { expectedUnit: 'KG' }).valid,
        false,
      )
      ctx.assert.equal(
        scale.validateScaleWeightReading(undefined, { expectedUnit: 'LB' }).valid,
        false,
      )
    },
  })
}

/**
 * @param {DefineWitness} definePackageWitness
 * @returns {WitnessDef}
 */
function makeSignatureWitness(definePackageWitness) {
  return definePackageWitness({
    id: 'floor-io-signature',
    symbols: ['@tamesystems/floor-io/signature#encodeSignatureRasterPng'],
    async positive(ctx) {
      const sig = await loadSignature(ctx)
      const png = sig.encodeSignatureRasterPng(
        [
          [
            { x: 10, y: 20 },
            { x: 90, y: 50 },
          ],
        ],
        { width: 160, height: 80, fileName: 'dock-sign.png' },
      )
      ctx.assert.equal(png.mimeType, 'image/png')
      ctx.assert.equal(png.fileName, 'dock-sign.png')
      ctx.assert.equal(png.strokeCount, 1)
      ctx.assert.deepEqual(Array.from(png.bytes.slice(0, 8)), [137, 80, 78, 71, 13, 10, 26, 10])
      ctx.assert.ok(png.dataUri.startsWith('data:image/png;base64,'))
    },
    async negativeControl(ctx) {
      const sig = await loadSignature(ctx)
      ctx.assert.throws(
        () => sig.encodeSignatureRasterPng([[{ x: Number.NaN, y: 10 }]]),
        RangeError,
      )
      ctx.assert.throws(
        () => sig.encodeSignatureRasterPng([[{ x: 0, y: Number.POSITIVE_INFINITY }]]),
        RangeError,
      )
    },
  })
}

/**
 * @param {DefineWitness} definePackageWitness
 * @returns {WitnessDef}
 */
function makeZplWitness(definePackageWitness) {
  return definePackageWitness({
    id: 'floor-io-zpl',
    symbols: [
      '@tamesystems/floor-io/zpl#MAX_LABEL_COPIES',
      '@tamesystems/floor-io/zpl#clampLabelCopies',
      '@tamesystems/floor-io/zpl#LabelPrintNotSentError',
      '@tamesystems/floor-io/zpl#isLabelPrintNotSentError',
      '@tamesystems/floor-io/zpl#readZplPath',
      '@tamesystems/floor-io/zpl#sanitizeZplValue',
      '@tamesystems/floor-io/zpl#prepareZplLabel',
      '@tamesystems/floor-io/zpl#renderZplLabel',
    ],
    async positive(ctx) {
      const zpl = await loadZpl(ctx)
      ctx.assert.equal(zpl.MAX_LABEL_COPIES, 50)
      ctx.assert.equal(zpl.clampLabelCopies(200), 50)

      const notSent = new zpl.LabelPrintNotSentError('Printer offline')
      ctx.assert.equal(notSent.dispatch, 'not-sent')
      ctx.assert.equal(zpl.isLabelPrintNotSentError(notSent), true)

      ctx.assert.equal(zpl.readZplPath({ item: { sku: 'SKU-1' } }, 'item.sku'), 'SKU-1')
      ctx.assert.equal(zpl.sanitizeZplValue('^XA~HS\nSKU-1'), 'XAHS SKU-1')

      const prepared = zpl.prepareZplLabel('^XA^FD{{item.sku}}^FS^XZ', { item: { sku: 'A^1' } }, 3)
      ctx.assert.equal('error' in prepared, false)
      if (!('error' in prepared)) {
        ctx.assert.equal(prepared.copies, 3)
        ctx.assert.ok(prepared.zpl.includes('^FDA1^FS'))
        ctx.assert.ok(prepared.zpl.includes('^PQ3'))
      }

      const rendered = zpl.renderZplLabel('^XA^FD{{sku}}^FS^XZ', { sku: 'B-2' }, 2)
      ctx.assert.ok(rendered.includes('^PQ2'))
    },
    async negativeControl(ctx) {
      const zpl = await loadZpl(ctx)
      ctx.assert.equal(zpl.isLabelPrintNotSentError(new Error('plain')), false)
      ctx.assert.equal(zpl.readZplPath({}, '__proto__.toString'), undefined)

      const overLimit = zpl.prepareZplLabel('^XA^PQ999^XZ', {}, 1)
      ctx.assert.equal('error' in overLimit, true)
      const badCopies = zpl.prepareZplLabel('^XA^XZ', {}, { bad: true })
      ctx.assert.equal('error' in badCopies, true)
      ctx.assert.throws(() => zpl.renderZplLabel('^XA^PQ0^XZ', {}, 1), RangeError)
    },
  })
}

/**
 * @param {DefineWitness} definePackageWitness
 * @returns {WitnessDef}
 */
function makeNativeScannersWitness(definePackageWitness) {
  return definePackageWitness({
    id: 'floor-native-scanners-rfid-scale',
    symbols: [
      '@tamesystems/floor-native#DEFAULT_ZEBRA_DATAWEDGE_ACTION',
      '@tamesystems/floor-native#DEFAULT_HONEYWELL_SCAN_ACTION',
      '@tamesystems/floor-native#DEFAULT_ZEBRA_RFID_ACTION',
      '@tamesystems/floor-native#DEFAULT_SCALE_WEIGHT_EVENT',
      '@tamesystems/floor-native#provisionZebraDataWedgeProfile',
      '@tamesystems/floor-native#extractHardwareIntentBarcode',
      '@tamesystems/floor-native#createNativeScannerDriver',
      '@tamesystems/floor-native#createZebraDataWedgeDriver',
      '@tamesystems/floor-native#createHoneywellIntentDriver',
      '@tamesystems/floor-native#createKeyboardWedgeDriver',
      '@tamesystems/floor-native#createNativeRfidReaderDriver',
      '@tamesystems/floor-native#createNativeWeighScaleDriver',
    ],
    async positive(ctx) {
      const fn = await loadNative(ctx)
      ctx.assert.equal(fn.DEFAULT_ZEBRA_DATAWEDGE_ACTION, 'com.tamesystems.floor.action.SCAN')
      ctx.assert.notEqual(
        fn.DEFAULT_ZEBRA_DATAWEDGE_ACTION,
        'com.symbol.datawedge.api.RESULT_ACTION',
      )
      ctx.assert.ok(fn.DEFAULT_HONEYWELL_SCAN_ACTION.includes('honeywell'))
      ctx.assert.ok(fn.DEFAULT_ZEBRA_RFID_ACTION.includes('rfid'))
      ctx.assert.ok(fn.DEFAULT_SCALE_WEIGHT_EVENT.includes('SCALE'))

      const provisioned = await fn.provisionZebraDataWedgeProfile({
        nativeModule: { provisionDataWedgeProfile: async () => true },
      })
      ctx.assert.equal(provisioned, true)

      const extracted = fn.extractHardwareIntentBarcode('zebra-datawedge', {
        'com.symbol.datawedge.data_string': '001234',
        'com.symbol.datawedge.label_type': 'code128',
      })
      ctx.assert.equal(extracted?.barcode, '001234')

      const emitter = createFakeEmitter()
      const zebra = fn.createZebraDataWedgeDriver({ eventEmitter: emitter })
      const honeywell = fn.createHoneywellIntentDriver({ eventEmitter: emitter })
      const wedge = fn.createKeyboardWedgeDriver()
      const generic = fn.createNativeScannerDriver('camera')
      const rfid = fn.createNativeRfidReaderDriver('zebra-rfd40', { eventEmitter: emitter })
      const scale = fn.createNativeWeighScaleDriver('bluetooth-spp', { eventEmitter: emitter })

      /** @type {string[]} */
      const seen = []
      zebra.subscribe((e) => seen.push(`z:${e.barcode}`))
      honeywell.subscribe((e) => seen.push(`h:${e.barcode}`))
      wedge.subscribe((e) => seen.push(`w:${e.barcode}`))
      generic.subscribe((e) => seen.push(`c:${e.barcode}`))
      rfid.subscribe((tags) => seen.push(`r:${tags[0]?.epc ?? ''}`))
      scale.subscribe((w) => seen.push(`s:${w.netWeight}`))

      emitter.emit(fn.DEFAULT_ZEBRA_DATAWEDGE_ACTION, { data: 'Z1' })
      emitter.emit(fn.DEFAULT_HONEYWELL_SCAN_ACTION, { data: 'H1' })
      wedge.emit('W1')
      generic.emit('C1')
      emitter.emit(fn.DEFAULT_ZEBRA_RFID_ACTION, ['0034aa'])
      emitter.emit(fn.DEFAULT_SCALE_WEIGHT_EVENT, 'ST,GS,+15.5 LB')

      ctx.assert.deepEqual(seen, ['z:Z1', 'h:H1', 'w:W1', 'c:C1', 'r:0034AA', 's:15.5'])
      zebra.dispose()
      honeywell.dispose()
      wedge.dispose()
      generic.dispose()
      rfid.dispose()
      scale.dispose()
    },
    async negativeControl(ctx) {
      const fn = await loadNative(ctx)
      ctx.assert.equal(await fn.provisionZebraDataWedgeProfile(), false)
      ctx.assert.equal(
        fn.extractHardwareIntentBarcode('zebra-datawedge', { data: '   ' }),
        undefined,
      )

      const emitter = createFakeEmitter()
      const zebra = fn.createZebraDataWedgeDriver({ eventEmitter: emitter })
      /** @type {unknown[]} */
      const received = []
      zebra.subscribe((e) => received.push(e))
      zebra.emit('   ')
      zebra.dispose()
      emitter.emit(fn.DEFAULT_ZEBRA_DATAWEDGE_ACTION, { data: 'AFTER-DISPOSE' })
      ctx.assert.equal(received.length, 0)
      ctx.assert.equal(emitter.removedCount, 1)

      const scale = fn.createNativeWeighScaleDriver('serial-rs232')
      ctx.assert.equal(scale.emitRawPacket('bad-packet'), undefined)
    },
  })
}

/**
 * @param {DefineWitness} definePackageWitness
 * @returns {WitnessDef}
 */
function makeNativePrintersWitness(definePackageWitness) {
  return definePackageWitness({
    id: 'floor-native-printers',
    symbols: [
      '@tamesystems/floor-native#DEFAULT_ZPL_TCP_PORT',
      '@tamesystems/floor-native#DEFAULT_ZPL_TCP_TIMEOUT_MS',
      '@tamesystems/floor-native#DEFAULT_TEST_LABEL_ZPL',
      '@tamesystems/floor-native#resolveNativeLabelPrinterModule',
      '@tamesystems/floor-native#parseZebraHostStatusReply',
      '@tamesystems/floor-native#validatePrinterSettings',
      '@tamesystems/floor-native#formatPrinterSummary',
      '@tamesystems/floor-native#listPairedBluetoothPrinters',
      '@tamesystems/floor-native#createNativeLabelPrinterDriver',
      '@tamesystems/floor-native#createMockLabelPrinterDriver',
    ],
    async positive(ctx) {
      const fn = await loadNative(ctx)
      ctx.assert.equal(fn.DEFAULT_ZPL_TCP_PORT, 9100)
      ctx.assert.equal(fn.DEFAULT_ZPL_TCP_TIMEOUT_MS, 5000)
      ctx.assert.ok(fn.DEFAULT_TEST_LABEL_ZPL.startsWith('^XA'))
      const hsReady =
        '\u0002030,0,0,0124,000,0,0,0,000,0,0,0\u0003\u0002000,0,0,0,1,2,4,0,00000000,1,000\u0003'
      ctx.assert.equal(fn.parseZebraHostStatusReply(hsReady).acknowledged, true)
      ctx.assert.equal(fn.parseZebraHostStatusReply('').acknowledged, false)

      const nativeMod = {
        sendZplTcp: async () => ({ sent: true, acknowledged: true }),
        sendZplBluetooth: async () => ({ sent: true, acknowledged: false }),
        listPairedBluetoothPrinters: async () => [
          { name: 'Zebra ZQ521', address: 'AA:BB:CC:DD:EE:FF' },
        ],
      }
      ctx.assert.equal(fn.resolveNativeLabelPrinterModule(nativeMod), nativeMod)

      const tcpSettings = { transport: 'tcp', host: '192.168.1.50', port: 9100 }
      ctx.assert.equal(fn.validatePrinterSettings(tcpSettings), undefined)
      ctx.assert.equal(fn.formatPrinterSummary(tcpSettings), '192.168.1.50:9100')

      const paired = await fn.listPairedBluetoothPrinters(nativeMod)
      ctx.assert.equal(paired.length, 1)

      const nativeDriver = fn.createNativeLabelPrinterDriver(() => tcpSettings, {
        nativeModule: nativeMod,
      })
      const receipt = await nativeDriver.printZpl({
        label: 'Test',
        zpl: fn.DEFAULT_TEST_LABEL_ZPL,
        copies: 1,
      })
      ctx.assert.equal(receipt.acknowledged, true)

      const mockDriver = fn.createMockLabelPrinterDriver({ acknowledged: true })
      await mockDriver.printZpl({ label: 'Mock', zpl: '^XA^XZ', copies: 1 })
      ctx.assert.equal(mockDriver.jobs.length, 1)
      mockDriver.clear()
      ctx.assert.equal(mockDriver.jobs.length, 0)
    },
    async negativeControl(ctx) {
      const [zpl, fn] = await Promise.all([loadZpl(ctx), loadNative(ctx)])
      ctx.assert.equal(fn.resolveNativeLabelPrinterModule({}), undefined)
      ctx.assert.equal(
        typeof fn.validatePrinterSettings({ transport: 'tcp', host: 'bad host', port: 99999 }),
        'string',
      )
      ctx.assert.deepEqual(await fn.listPairedBluetoothPrinters(undefined), [])

      ctx.assert.throws(
        () => fn.createNativeLabelPrinterDriver(() => undefined, { timeoutMs: 0 }),
        RangeError,
      )
      const unconfigured = fn.createNativeLabelPrinterDriver(() => undefined)
      await ctx.assert.rejects(
        () => unconfigured.printZpl({ label: 'Test', zpl: '^XA^XZ', copies: 1 }),
        zpl.isLabelPrintNotSentError,
      )

      const contradictory = fn.createNativeLabelPrinterDriver(
        () => ({ transport: 'tcp', host: '127.0.0.1', port: 9100 }),
        {
          nativeModule: {
            sendZplTcp: async () => ({ sent: false, acknowledged: true }),
            sendZplBluetooth: async () => ({ sent: false, acknowledged: false }),
            listPairedBluetoothPrinters: async () => [],
          },
        },
      )
      await ctx.assert.rejects(
        () => contradictory.printZpl({ label: 'Test', zpl: '^XA^XZ', copies: 1 }),
        /could not confirm/i,
      )
    },
  })
}

/**
 * @param {DefineWitness} definePackageWitness
 * @returns {WitnessDef}
 */
function makeNativeCameraWitness(definePackageWitness) {
  return definePackageWitness({
    id: 'floor-native-camera-and-photo',
    symbols: [
      '@tamesystems/floor-native#INDUSTRIAL_BARCODE_TYPES',
      '@tamesystems/floor-native#DEFAULT_PHOTO_MAX_BYTES',
      '@tamesystems/floor-native#DEFAULT_PHOTO_MAX_DIMENSION',
      '@tamesystems/floor-native#computeBoundedPhotoResize',
      '@tamesystems/floor-native#decodeBase64ToBytes',
      '@tamesystems/floor-native#normalizePhotoFilename',
      '@tamesystems/floor-native#createPhotoCaptureDriver',
      '@tamesystems/floor-native#createCameraScanBridge',
    ],
    async positive(ctx) {
      const fn = await loadNative(ctx)
      ctx.assert.ok(fn.INDUSTRIAL_BARCODE_TYPES.includes('code128'))
      ctx.assert.equal(fn.DEFAULT_PHOTO_MAX_BYTES, 1_500_000)
      ctx.assert.equal(fn.DEFAULT_PHOTO_MAX_DIMENSION, 1_600)

      ctx.assert.deepEqual(fn.computeBoundedPhotoResize(3200, 1600, 1600), { width: 1600 })
      ctx.assert.equal(fn.computeBoundedPhotoResize(800, 600, 1600), undefined)

      const decoded = fn.decodeBase64ToBytes('SGVsbG8=')
      ctx.assert.equal(new TextDecoder().decode(decoded), 'Hello')
      ctx.assert.equal(fn.normalizePhotoFilename('IMG 01.HEIC', 1000), 'IMG-01.jpg')

      const photoDriver = fn.createPhotoCaptureDriver({
        now: () => 5000,
        adapters: {
          requestCameraPermission: async () => true,
          launchCamera: async () => ({
            uri: 'file://img.jpg',
            width: 800,
            height: 600,
            fileName: 'dock photo.png',
          }),
          /** @param {{ readonly uri: string }} params */
          compressImage: async ({ uri }) => ({ uri, base64: 'SGVsbG8=' }),
        },
      })
      const captured = await photoDriver.capturePhoto()
      ctx.assert.equal(captured?.fileName, 'dock-photo.jpg')
      ctx.assert.equal(captured?.mimeType, 'image/jpeg')
      ctx.assert.equal(captured?.bytes.length, 5)

      let clock = 1000
      const bridge = fn.createCameraScanBridge({ dedupeWindowMs: 500, now: () => clock })
      /** @type {string[]} */
      const scanned = []
      bridge.driver.subscribe((e) => scanned.push(e.barcode))
      ctx.assert.equal(bridge.handleCameraFrame('LOT-1', 'code128'), true)
      ctx.assert.equal(bridge.handleCameraFrame('LOT-1', 'code128'), false)
      clock = 1600
      ctx.assert.equal(bridge.handleCameraFrame('LOT-1', 'code128'), true)
      bridge.reset()
      ctx.assert.equal(bridge.handleCameraFrame('LOT-1', 'code128'), true)
      bridge.dispose()
      ctx.assert.deepEqual(scanned, ['LOT-1', 'LOT-1', 'LOT-1'])
    },
    async negativeControl(ctx) {
      const fn = await loadNative(ctx)
      ctx.assert.throws(() => fn.computeBoundedPhotoResize(undefined, 100))
      ctx.assert.throws(() => fn.decodeBase64ToBytes('not!valid!base64'))

      const dummyAdapters = {
        requestCameraPermission: async () => false,
        launchCamera: async () => undefined,
        /** @param {{ readonly uri: string }} params */
        compressImage: async ({ uri }) => ({ uri, base64: '' }),
      }
      ctx.assert.throws(
        () => fn.createPhotoCaptureDriver({ maxBytes: 0, adapters: dummyAdapters }),
        RangeError,
      )
      const deniedDriver = fn.createPhotoCaptureDriver({
        adapters: dummyAdapters,
        permissionDeniedMessage: 'Camera denied',
      })
      await ctx.assert.rejects(() => deniedDriver.capturePhoto(), /Camera denied/)

      const oversizeDriver = fn.createPhotoCaptureDriver({
        maxBytes: 2,
        adapters: {
          requestCameraPermission: async () => true,
          launchCamera: async () => ({ uri: 'file://big.jpg', width: 400, height: 300 }),
          /** @param {{ readonly uri: string }} params */
          compressImage: async ({ uri }) => ({ uri, base64: 'SGVsbG8=' }),
        },
      })
      await ctx.assert.rejects(() => oversizeDriver.capturePhoto(), /exceeds/)

      ctx.assert.throws(() => fn.createCameraScanBridge({ dedupeWindowMs: -1 }), RangeError)
      const bridge = fn.createCameraScanBridge()
      ctx.assert.equal(bridge.handleCameraFrame('   '), false)
      bridge.dispose()
    },
  })
}

/**
 * @param {{ readonly definePackageWitness: DefineWitness }} helpers
 * @returns {readonly WitnessDef[]}
 */
export default ({ definePackageWitness }) => [
  makeScanAndQuantityWitness(definePackageWitness),
  makeFeedbackWitness(definePackageWitness),
  makeGeoWitness(definePackageWitness),
  makeRfidWitness(definePackageWitness),
  makeScaleWitness(definePackageWitness),
  makeSignatureWitness(definePackageWitness),
  makeZplWitness(definePackageWitness),
  makeNativeScannersWitness(definePackageWitness),
  makeNativePrintersWitness(definePackageWitness),
  makeNativeCameraWitness(definePackageWitness),
]
