// Packed-tarball consumer witness suite for @tamesystems/jde-wire and @tamesystems/jde-wire/zod.
// Covers the root and /zod runtime exports strictly via ctx.importPackage().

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
 * @typedef {{ readonly value: unknown; readonly issues?: undefined } | { readonly issues: readonly { readonly message: string }[] }} SchemaResult
 * @typedef {{ readonly '~standard': { readonly version: 1; readonly vendor: string; readonly validate: (value: unknown) => SchemaResult | Promise<SchemaResult> } }} SyncSchema
 * @typedef {{ readonly parse: (value: unknown) => unknown; readonly safeParse: (value: unknown) => { readonly success: boolean } }} ZodSchemaLike
 * @typedef {{ readonly z: { readonly object: (shape: Record<string, ZodSchemaLike>) => ZodSchemaLike } }} ZodMod
 * @typedef {{ readonly form: string; readonly services: readonly number[] }} BrowseGrid
 * @typedef {{ readonly outcome: string; readonly replyStatus?: string; readonly sequence?: number; readonly jobNumber?: string }} OutcomeLike
 * @typedef {{ readonly status: string }} ReplyLike
 * @typedef {{ readonly code: string; readonly dispatch: string; readonly status?: number; readonly businessMessage?: string; readonly domainCode?: string }} JdeErrorLike
 * @typedef {{ readonly partialCommit?: unknown }} OperationLike
 *
 * @typedef {{
 *   readonly assert: (cond: unknown, msg: string) => void
 *   readonly assertNever: (value: unknown) => never
 *   readonly JdeError: new (code: string, opts?: Record<string, unknown>) => JdeErrorLike
 *   readonly JdeConfigurationError: new (msg: string, opts?: Record<string, unknown>) => JdeErrorLike
 *   readonly isJdeError: (v: unknown) => boolean
 *   readonly isJdeConfigurationError: (v: unknown) => boolean
 *   readonly isJdeBlank: (v: unknown) => boolean
 *   readonly normalizeJdeText: (v: unknown) => string
 *   readonly jdeTrim: (v: string) => string
 *   readonly jdeNormalizedLot: (v: string | null | undefined) => string
 *   readonly jdeEquals: (a: unknown, b: unknown) => boolean
 *   readonly isJdeUnsetDate: (v: unknown) => boolean
 *   readonly parseJdeDateParts: (v: unknown, order?: string) => unknown
 *   readonly parseJdeDateIso: (v: unknown, order?: string) => string | undefined
 *   readonly parseJdeDateUtcMs: (v: unknown, order?: string) => number
 *   readonly parseJdeCalendarDate: (v: string) => Date | null
 *   readonly formatJdeDate: (d: Date, fmt: string) => string
 *   readonly formatJdeTime: (d: Date, fmt: string) => string
 *   readonly formatJdeDateOrder: (iso: string, order?: string) => string
 *   readonly REPLY_DEPTH_MAX: number
 *   readonly REPLY_NODES_MAX: number
 *   readonly RESPONSE_BYTES_MAX: number
 *   readonly classifyReply: (v: unknown, policy?: Record<string, unknown>) => ReplyLike
 *   readonly extractAisErrorMessage: (v: unknown) => string | undefined
 *   readonly hasContinueOnErrorWarning: (v: unknown) => boolean
 *   readonly isInvalidAisTokenReply: (v: unknown) => boolean
 *   readonly isJdeSuccess: (v: unknown, policy?: Record<string, unknown>) => boolean
 *   readonly classifyOutcome: (v: unknown, effect: string) => OutcomeLike
 *   readonly classifyReadOutcome: (v: unknown) => OutcomeLike
 *   readonly classifyMutationOutcome: (v: unknown) => OutcomeLike
 *   readonly GRID_PATH_MAX: number
 *   readonly GRID_ROWS_MAX: number
 *   readonly jdeBrowseGrid: (form: string, services?: readonly number[]) => BrowseGrid
 *   readonly extractJdeGridRows: (payload: unknown, path: readonly string[], opts?: Record<string, unknown>) => readonly unknown[]
 *   readonly isCompleteEnvelope: (v: unknown) => boolean
 *   readonly isFormlessEnvelope: (v: unknown) => boolean
 *   readonly isMutationAck: (v: unknown, evidence?: Record<string, unknown>) => boolean
 *   readonly isMutationConfirmationEvidence: (v: unknown) => boolean
 *   readonly isNamedFormAck: (v: unknown, key: string, pred?: (body: unknown) => boolean) => boolean
 *   readonly isStandardSchema: (v: unknown) => boolean
 *   readonly validateSync: (schema: SyncSchema, value: unknown, ctx?: string) => SchemaResult
 *   readonly defineOperation: (opts: Record<string, unknown>) => OperationLike
 *   readonly encodeOperationInputs: (op: OperationLike, input: unknown) => Record<string, unknown>
 *   readonly decodeOperationResponse: (op: OperationLike, raw: unknown) => OutcomeLike
 *   readonly evaluatePartialCommit: (policy: unknown, input: unknown) => { readonly partial: boolean }
 *   readonly commitsRowsSeparately: (input: { readonly rows: readonly unknown[] }) => boolean
 *   readonly parseAisEndpoint: (raw: string, opts?: Record<string, unknown>) => string
 *   readonly buildAisOrchestrationUrl: (base: string, orch: string, ver?: string) => string
 *   readonly mapAisServiceUrl: (base: string, svc: string, opts?: Record<string, unknown>) => string
 *   readonly toInputs: (values: Record<string, string>) => { readonly inputs: readonly unknown[] }
 *   readonly combineServletEvidence: (opts: Record<string, unknown>) => OutcomeLike
 *   readonly classifyFormServiceReply: (raw: unknown, effect: string) => OutcomeLike
 *   readonly classifyMediaObjectTextReply: (raw: unknown) => OutcomeLike
 *   readonly classifyMediaObjectUploadReply: (raw: unknown) => OutcomeLike
 *   readonly classifyUbeSubmitReply: (raw: unknown) => OutcomeLike
 *   readonly parseValidUbeJobNumber: (raw: unknown) => string | undefined
 *   readonly REDACTED_VALUE: string
 *   readonly createSecretString: (raw: string) => { readonly toString: () => string; readonly exposeSecret: () => string }
 *   readonly isSensitiveFieldKey: (key: string) => boolean
 *   readonly redactInlineSecrets: (text: string, opts?: Record<string, unknown>) => string
 *   readonly redactDiagnosticValue: (value: unknown, opts?: Record<string, unknown>) => unknown
 *   readonly pseudonymizeIdentifier: (value: string, salt: string, prefix?: string) => string
 * }} WireMod
 *
 * @typedef {{
 *   readonly calendarDateSchema: ZodSchemaLike
 *   readonly jdeCell: {
 *     readonly text: ZodSchemaLike
 *     readonly value: ZodSchemaLike
 *     readonly blank: ZodSchemaLike
 *     readonly key: ZodSchemaLike
 *     readonly number: ZodSchemaLike
 *     readonly yyyymmdd: ZodSchemaLike
 *   }
 *   readonly jdeIdentifierSchema: (max: number) => ZodSchemaLike
 *   readonly jdeInputSchema: (...names: string[]) => ZodSchemaLike
 *   readonly jdeGridSchema: (grid: BrowseGrid, row: ZodSchemaLike) => ZodSchemaLike
 *   readonly jdeGridResponse: (grid: BrowseGrid, rowOrBuild: ZodSchemaLike | ((g: BrowseGrid) => ZodSchemaLike)) => { readonly grid: BrowseGrid; readonly schema: ZodSchemaLike }
 *   readonly jdeCompleteEnvelopeSchema: ZodSchemaLike
 *   readonly jdeFormlessEnvelopeSchema: ZodSchemaLike
 *   readonly jdeSuccessStatusSchema: ZodSchemaLike
 *   readonly jdeMutationAckSchema: ZodSchemaLike
 *   readonly jdeNamedFormAck: (key: string, pred?: (body: unknown) => boolean) => ZodSchemaLike
 *   readonly jdeRequiredRowAck: (schema: ZodSchemaLike, pred: (row: Record<string, unknown>) => boolean) => ZodSchemaLike
 * }} WireZodMod
 */

const WIRE_SPEC = '@tamesystems/jde-wire'
const WIRE_ZOD_SPEC = '@tamesystems/jde-wire/zod'

/**
 * @param {WitnessCtx} ctx
 * @returns {Promise<WireMod>}
 */
async function loadWire(ctx) {
  return /** @type {WireMod} */ (/** @type {unknown} */ (await ctx.importPackage(WIRE_SPEC)))
}

/**
 * @param {WitnessCtx} ctx
 * @returns {Promise<WireZodMod>}
 */
async function loadWireZod(ctx) {
  return /** @type {WireZodMod} */ (/** @type {unknown} */ (await ctx.importPackage(WIRE_ZOD_SPEC)))
}

/**
 * @param {WitnessCtx} ctx
 * @returns {Promise<ZodMod>}
 */
async function loadZod(ctx) {
  return /** @type {ZodMod} */ (/** @type {unknown} */ (await ctx.importPackage('zod')))
}

/**
 * @param {(value: unknown) => SchemaResult | Promise<SchemaResult>} validate
 * @returns {SyncSchema}
 */
function makeSyncSchema(validate) {
  return {
    '~standard': {
      version: 1,
      vendor: 'package-witness',
      validate,
    },
  }
}

/**
 * @param {DefineWitness} definePackageWitness
 * @returns {WitnessDef}
 */
function makeAssertAndErrorsWitness(definePackageWitness) {
  return definePackageWitness({
    id: 'jde-wire-assert-and-errors',
    symbols: [
      '@tamesystems/jde-wire#assert',
      '@tamesystems/jde-wire#assertNever',
      '@tamesystems/jde-wire#JdeError',
      '@tamesystems/jde-wire#JdeConfigurationError',
      '@tamesystems/jde-wire#isJdeError',
      '@tamesystems/jde-wire#isJdeConfigurationError',
    ],
    async positive(ctx) {
      const wire = await loadWire(ctx)
      wire.assert(true, 'must hold')

      const err = new wire.JdeError('rejected', {
        status: 400,
        businessMessage: 'Invalid quantity',
        domainCode: 'ERR_QTY',
      })
      ctx.assert.equal(wire.isJdeError(err), true)
      ctx.assert.equal(wire.isJdeConfigurationError(err), false)
      ctx.assert.equal(err.code, 'rejected')
      ctx.assert.equal(err.dispatch, 'sent')
      ctx.assert.equal(err.status, 400)
      ctx.assert.equal(err.businessMessage, 'Invalid quantity')
      ctx.assert.equal(err.domainCode, 'ERR_QTY')

      const cfgErr = new wire.JdeConfigurationError('Invalid AIS URL')
      ctx.assert.equal(wire.isJdeError(cfgErr), true)
      ctx.assert.equal(wire.isJdeConfigurationError(cfgErr), true)
      ctx.assert.equal(cfgErr.code, 'configuration')
      ctx.assert.equal(cfgErr.dispatch, 'not-sent')
    },
    async negativeControl(ctx) {
      const wire = await loadWire(ctx)
      ctx.assert.throws(() => wire.assert(false, 'invariant failed'), /invariant failed/)
      ctx.assert.throws(() => wire.assertNever('unexpected-branch'))
      ctx.assert.equal(wire.isJdeError(new Error('plain')), false)
      ctx.assert.equal(wire.isJdeError(null), false)
      ctx.assert.equal(wire.isJdeConfigurationError(new wire.JdeError('network')), false)
    },
  })
}

/**
 * @param {DefineWitness} definePackageWitness
 * @returns {WitnessDef}
 */
function makeCodecsWitness(definePackageWitness) {
  return definePackageWitness({
    id: 'jde-wire-codecs-text-and-dates',
    symbols: [
      '@tamesystems/jde-wire#isJdeBlank',
      '@tamesystems/jde-wire#normalizeJdeText',
      '@tamesystems/jde-wire#jdeTrim',
      '@tamesystems/jde-wire#jdeNormalizedLot',
      '@tamesystems/jde-wire#jdeEquals',
      '@tamesystems/jde-wire#isJdeUnsetDate',
      '@tamesystems/jde-wire#parseJdeDateParts',
      '@tamesystems/jde-wire#parseJdeDateIso',
      '@tamesystems/jde-wire#parseJdeDateUtcMs',
      '@tamesystems/jde-wire#parseJdeCalendarDate',
      '@tamesystems/jde-wire#formatJdeDate',
      '@tamesystems/jde-wire#formatJdeTime',
      '@tamesystems/jde-wire#formatJdeDateOrder',
    ],
    async positive(ctx) {
      const wire = await loadWire(ctx)
      ctx.assert.equal(wire.isJdeBlank('   '), true)
      ctx.assert.equal(wire.isJdeBlank(null), true)
      ctx.assert.equal(wire.normalizeJdeText('  SKU-100  '), 'SKU-100')
      ctx.assert.equal(wire.jdeTrim('  M30  '), 'M30')
      ctx.assert.equal(wire.jdeNormalizedLot(' LOT-9 '), 'LOT-9')
      ctx.assert.equal(wire.jdeNormalizedLot(undefined), '')
      ctx.assert.equal(wire.jdeEquals('  ABC  ', 'ABC'), true)
      ctx.assert.equal(wire.isJdeUnsetDate('000000'), true)
      ctx.assert.equal(wire.isJdeUnsetDate(0), true)

      ctx.assert.deepEqual(wire.parseJdeDateParts('126074'), { year: 2026, month: 3, day: 15 })
      ctx.assert.equal(wire.parseJdeDateIso('15/03/2026', 'DMY'), '2026-03-15')
      ctx.assert.equal(wire.parseJdeDateUtcMs('2026-03-15'), Date.UTC(2026, 2, 15))
      const cal = wire.parseJdeCalendarDate('03/15/2026')
      ctx.assert.ok(cal instanceof Date)
      if (cal instanceof Date) {
        ctx.assert.equal(cal.getFullYear(), 2026)
      }

      const localDate = new Date(2026, 2, 15, 8, 5, 9)
      ctx.assert.equal(wire.formatJdeDate(localDate, 'MMDDYYYY'), '03152026')
      ctx.assert.equal(wire.formatJdeDate(localDate, 'MM/DD/YY'), '03/15/26')
      ctx.assert.equal(wire.formatJdeDate(localDate, 'MM/DD/YYYY'), '03/15/2026')
      ctx.assert.equal(wire.formatJdeDate(localDate, 'julian'), '126074')
      ctx.assert.equal(wire.formatJdeTime(localDate, 'HHmm'), '0805')
      ctx.assert.equal(wire.formatJdeTime(localDate, 'HHmmss'), '080509')
      ctx.assert.equal(wire.formatJdeDateOrder('2026-03-15', 'DMY'), '15/03/2026')
      ctx.assert.equal(wire.formatJdeDateOrder('2026-03-15', 'YMD'), '2026/03/15')
    },
    async negativeControl(ctx) {
      const wire = await loadWire(ctx)
      ctx.assert.equal(wire.isJdeBlank('A'), false)
      ctx.assert.equal(wire.jdeEquals('A', 'B'), false)
      ctx.assert.equal(wire.isJdeUnsetDate('2026-03-15'), false)
      ctx.assert.equal(wire.parseJdeDateParts('2026-02-30'), undefined)
      ctx.assert.equal(wire.parseJdeDateIso('00000000'), undefined)
      ctx.assert.equal(Number.isNaN(wire.parseJdeDateUtcMs('not-a-date')), true)
      ctx.assert.equal(wire.parseJdeCalendarDate('02/30/2026'), null)
      ctx.assert.throws(() => wire.formatJdeDate(new Date('invalid'), 'MMDDYYYY'), RangeError)
      ctx.assert.throws(() => wire.formatJdeDate(new Date(1800, 0, 1), 'julian'), RangeError)
      ctx.assert.throws(() => wire.formatJdeTime(new Date('invalid'), 'HHmm'), RangeError)
    },
  })
}

/**
 * @param {DefineWitness} definePackageWitness
 * @returns {WitnessDef}
 */
function makeReplyOutcomesWitness(definePackageWitness) {
  return definePackageWitness({
    id: 'jde-wire-reply-and-outcomes',
    symbols: [
      '@tamesystems/jde-wire#REPLY_DEPTH_MAX',
      '@tamesystems/jde-wire#REPLY_NODES_MAX',
      '@tamesystems/jde-wire#RESPONSE_BYTES_MAX',
      '@tamesystems/jde-wire#classifyReply',
      '@tamesystems/jde-wire#extractAisErrorMessage',
      '@tamesystems/jde-wire#hasContinueOnErrorWarning',
      '@tamesystems/jde-wire#isInvalidAisTokenReply',
      '@tamesystems/jde-wire#isJdeSuccess',
      '@tamesystems/jde-wire#classifyOutcome',
      '@tamesystems/jde-wire#classifyReadOutcome',
      '@tamesystems/jde-wire#classifyMutationOutcome',
    ],
    async positive(ctx) {
      const wire = await loadWire(ctx)
      ctx.assert.ok(Number.isInteger(wire.REPLY_DEPTH_MAX) && wire.REPLY_DEPTH_MAX > 0)
      ctx.assert.ok(Number.isInteger(wire.REPLY_NODES_MAX) && wire.REPLY_NODES_MAX > 0)
      ctx.assert.ok(Number.isInteger(wire.RESPONSE_BYTES_MAX) && wire.RESPONSE_BYTES_MAX > 0)

      const okReply = { jde__status: 'SUCCESS', rows: [{ sku: 'A-1' }] }
      ctx.assert.equal(wire.classifyReply(okReply).status, 'ok')
      ctx.assert.equal(wire.isJdeSuccess(okReply), true)
      ctx.assert.equal(wire.classifyOutcome(okReply, 'read').outcome, 'confirmed')
      ctx.assert.equal(wire.classifyReadOutcome(okReply).outcome, 'confirmed')
      ctx.assert.equal(wire.classifyMutationOutcome(okReply).outcome, 'confirmed')

      const errReply = { jde__status: 'ERROR', message: 'Branch plant locked' }
      ctx.assert.equal(wire.extractAisErrorMessage(errReply), 'Branch plant locked')
      ctx.assert.equal(wire.classifyMutationOutcome(errReply).outcome, 'rejected')

      const warnReply = { warnings: ['Continued on error during step 2'] }
      ctx.assert.equal(wire.hasContinueOnErrorWarning(warnReply), true)
      ctx.assert.equal(wire.classifyMutationOutcome(warnReply).outcome, 'uncertain')

      const expiredReply = { message: 'Token has expired' }
      ctx.assert.equal(wire.isInvalidAisTokenReply(expiredReply), true)
      ctx.assert.equal(wire.classifyReadOutcome(expiredReply).outcome, 'rejected')
      ctx.assert.equal(wire.classifyMutationOutcome(expiredReply).outcome, 'uncertain')
    },
    async negativeControl(ctx) {
      const wire = await loadWire(ctx)
      ctx.assert.equal(wire.isJdeSuccess({ jde__status: 'ERROR' }), false)
      ctx.assert.equal(wire.classifyMutationOutcome({}).outcome, 'uncertain')
      ctx.assert.equal(wire.classifyReadOutcome({}).outcome, 'uncertain')
      ctx.assert.equal(wire.classifyReply(null).status, 'invalid')
      ctx.assert.equal(wire.hasContinueOnErrorWarning({ jde__status: 'SUCCESS' }), false)
      ctx.assert.equal(wire.isInvalidAisTokenReply({ message: 'All good' }), false)

      /** @type {Record<string, unknown>} */
      let nested = { leaf: 1 }
      for (let i = 0; i <= wire.REPLY_DEPTH_MAX + 2; i += 1) {
        nested = { errorDescription: nested }
      }
      ctx.assert.equal(wire.classifyReply(nested).status, 'invalid')
      ctx.assert.equal(wire.classifyMutationOutcome(nested).outcome, 'uncertain')
    },
  })
}

/**
 * @param {DefineWitness} definePackageWitness
 * @returns {WitnessDef}
 */
function makeGridsAndEnvelopesWitness(definePackageWitness) {
  return definePackageWitness({
    id: 'jde-wire-grids-and-envelopes',
    symbols: [
      '@tamesystems/jde-wire#GRID_PATH_MAX',
      '@tamesystems/jde-wire#GRID_ROWS_MAX',
      '@tamesystems/jde-wire#jdeBrowseGrid',
      '@tamesystems/jde-wire#extractJdeGridRows',
      '@tamesystems/jde-wire#isCompleteEnvelope',
      '@tamesystems/jde-wire#isFormlessEnvelope',
      '@tamesystems/jde-wire#isMutationAck',
      '@tamesystems/jde-wire#isMutationConfirmationEvidence',
      '@tamesystems/jde-wire#isNamedFormAck',
    ],
    async positive(ctx) {
      const wire = await loadWire(ctx)
      ctx.assert.ok(Number.isInteger(wire.GRID_PATH_MAX) && wire.GRID_PATH_MAX > 0)
      ctx.assert.ok(Number.isInteger(wire.GRID_ROWS_MAX) && wire.GRID_ROWS_MAX > 0)

      const grid = wire.jdeBrowseGrid('F0101', [1])
      ctx.assert.equal(grid.form, 'fs_DATABROWSE_F0101')
      ctx.assert.deepEqual(grid.services, [1])

      const gridPayload = {
        jde__status: 'SUCCESS',
        ServiceRequest1: {
          fs_DATABROWSE_F0101: {
            data: {
              gridData: {
                rowset: [{ F0101_AN8: 6001 }],
                summary: { records: 1, moreRecords: false },
              },
            },
          },
        },
      }
      const rows = wire.extractJdeGridRows(gridPayload, ['ServiceRequest1', grid.form])
      ctx.assert.equal(rows.length, 1)
      ctx.assert.equal(wire.isCompleteEnvelope(gridPayload), true)
      ctx.assert.equal(wire.isFormlessEnvelope(gridPayload), true)
      ctx.assert.equal(wire.isMutationAck(gridPayload), true)
      const evidence = { requiredKeys: ['receipt'], minAffectedRows: 1 }
      ctx.assert.equal(wire.isMutationConfirmationEvidence(evidence), true)
      ctx.assert.equal(
        wire.isMutationAck({ jde__status: 'SUCCESS', receipt: 'R-1', affectedRows: 1 }, evidence),
        true,
      )

      const formAck = {
        ServiceRequest1: {
          forms: [{ fs_P01012_W01012A: { errors: [], data: { an8: 6001 } } }],
        },
      }
      ctx.assert.equal(wire.isCompleteEnvelope(formAck), true)
      ctx.assert.equal(wire.isMutationAck(formAck), true)
      ctx.assert.equal(
        wire.isNamedFormAck(formAck, 'fs_P01012_W01012A', (body) => {
          const rec = /** @type {{ data?: { an8?: number } } | null} */ (body)
          return rec?.data?.an8 === 6001
        }),
        true,
      )
    },
    async negativeControl(ctx) {
      const wire = await loadWire(ctx)
      ctx.assert.throws(() => wire.jdeBrowseGrid('  '), RangeError)
      ctx.assert.throws(() => wire.jdeBrowseGrid('F0101', [0]), RangeError)

      const truncated = {
        jde__status: 'SUCCESS',
        ServiceRequest1: {
          fs_DATABROWSE_F0101: {
            data: {
              gridData: {
                rowset: [{ F0101_AN8: 6001 }],
                summary: { records: 1, moreRecords: true },
              },
            },
          },
        },
      }
      ctx.assert.throws(
        () => wire.extractJdeGridRows(truncated, ['ServiceRequest1', 'fs_DATABROWSE_F0101']),
        RangeError,
      )
      ctx.assert.equal(wire.isCompleteEnvelope(truncated), false)
      ctx.assert.equal(wire.isMutationAck({}), false)
      ctx.assert.equal(wire.isMutationConfirmationEvidence({ minAffectedRows: 0 }), false)
      ctx.assert.equal(
        wire.isMutationAck({ jde__status: 'SUCCESS' }, { requiredKeys: ['receipt'] }),
        false,
      )

      const withForms = {
        ServiceRequest1: {
          forms: [{ fs_P01012_W01012A: { errors: ['Failed'] } }],
        },
      }
      ctx.assert.equal(wire.isFormlessEnvelope(withForms), false)
      ctx.assert.equal(wire.isNamedFormAck(withForms, 'fs_P01012_W01012A'), false)
    },
  })
}

/**
 * @param {DefineWitness} definePackageWitness
 * @returns {WitnessDef}
 */
function makeOperationsAndUrlsWitness(definePackageWitness) {
  return definePackageWitness({
    id: 'jde-wire-operations-and-urls',
    symbols: [
      '@tamesystems/jde-wire#isStandardSchema',
      '@tamesystems/jde-wire#validateSync',
      '@tamesystems/jde-wire#defineOperation',
      '@tamesystems/jde-wire#encodeOperationInputs',
      '@tamesystems/jde-wire#decodeOperationResponse',
      '@tamesystems/jde-wire#evaluatePartialCommit',
      '@tamesystems/jde-wire#commitsRowsSeparately',
      '@tamesystems/jde-wire#parseAisEndpoint',
      '@tamesystems/jde-wire#buildAisOrchestrationUrl',
      '@tamesystems/jde-wire#mapAisServiceUrl',
      '@tamesystems/jde-wire#toInputs',
    ],
    async positive(ctx) {
      const wire = await loadWire(ctx)
      const repeatingSchema = makeSyncSchema((v) =>
        v !== null && typeof v === 'object' ? { value: v } : { issues: [{ message: 'invalid' }] },
      )
      ctx.assert.equal(wire.isStandardSchema(repeatingSchema), true)
      const checked = wire.validateSync(repeatingSchema, { header: { mcu: 'M30' }, rows: [] })
      ctx.assert.equal(checked.issues, undefined)

      const op = wire.defineOperation({
        path: 'v3/orchestrator/ORCH_RECEIVE',
        inputs: repeatingSchema,
        response: repeatingSchema,
        effect: 'mutation',
        encoding: 'repeating',
        partialCommit: wire.commitsRowsSeparately,
      })
      const encoded = wire.encodeOperationInputs(op, {
        header: { mcu: 'M30' },
        rows: [{ sku: 'A-1', qty: '5' }],
      })
      const detailInputs =
        /** @type {readonly { readonly repeatingInputs: readonly unknown[] }[]} */ (
          encoded['detailInputs']
        )
      ctx.assert.equal(detailInputs[0]?.repeatingInputs.length, 1)

      const decoded = wire.decodeOperationResponse(op, { jde__status: 'SUCCESS', receipt: 'R-1' })
      ctx.assert.equal(decoded.outcome, 'confirmed')

      ctx.assert.equal(wire.commitsRowsSeparately({ rows: [{ a: 1 }] }), false)
      ctx.assert.equal(wire.commitsRowsSeparately({ rows: [{ a: 1 }, { a: 2 }] }), true)
      ctx.assert.equal(
        wire.evaluatePartialCommit(op.partialCommit, { header: {}, rows: [{ a: '1' }, { a: '2' }] })
          .partial,
        true,
      )

      ctx.assert.equal(
        wire.parseAisEndpoint('https://ais.example.com/jderest/'),
        'https://ais.example.com/jderest',
      )
      ctx.assert.equal(
        wire.buildAisOrchestrationUrl('https://ais.example.com', 'ORCH_RECEIVE', 'v3'),
        'https://ais.example.com/jderest/v3/orchestrator/ORCH_RECEIVE',
      )
      ctx.assert.equal(
        wire.mapAisServiceUrl('https://ais.example.com', '/dataservice.ais'),
        'https://ais.example.com/jderest/v2/dataservice',
      )
      ctx.assert.deepEqual(wire.toInputs({ MCU: 'M30' }), {
        inputs: [{ name: 'MCU', value: 'M30' }],
      })
    },
    async negativeControl(ctx) {
      const wire = await loadWire(ctx)
      ctx.assert.equal(wire.isStandardSchema({}), false)

      const asyncSchema = makeSyncSchema(async (v) => ({ value: v }))
      ctx.assert.throws(
        () => wire.validateSync(asyncSchema, { ok: true }),
        wire.isJdeConfigurationError,
      )

      const okSchema = makeSyncSchema((v) => ({ value: v }))
      ctx.assert.throws(
        () =>
          wire.defineOperation({
            path: 'invalid/path',
            inputs: okSchema,
            response: okSchema,
          }),
        wire.isJdeConfigurationError,
      )

      const mutOp = wire.defineOperation({
        path: 'orchestrator/ORCH_MUT',
        inputs: okSchema,
        response: okSchema,
        effect: 'mutation',
      })
      ctx.assert.equal(wire.decodeOperationResponse(mutOp, {}).outcome, 'uncertain')

      const throwingPolicy = wire.evaluatePartialCommit(() => {
        throw new Error('predicate boom')
      }, {})
      ctx.assert.equal(throwingPolicy.partial, true)

      ctx.assert.throws(
        () => wire.parseAisEndpoint('http://ais.example.com'),
        wire.isJdeConfigurationError,
      )
      ctx.assert.throws(
        () => wire.buildAisOrchestrationUrl('https://ais.example.com', '../secret'),
        wire.isJdeConfigurationError,
      )
      ctx.assert.throws(
        () => wire.mapAisServiceUrl('https://ais.example.com', '../escape'),
        wire.isJdeConfigurationError,
      )
    },
  })
}

/**
 * @param {DefineWitness} definePackageWitness
 * @returns {WitnessDef}
 */
function makeServletEvidenceWitness(definePackageWitness) {
  return definePackageWitness({
    id: 'jde-wire-servlet-evidence',
    symbols: [
      '@tamesystems/jde-wire#combineServletEvidence',
      '@tamesystems/jde-wire#classifyFormServiceReply',
      '@tamesystems/jde-wire#classifyMediaObjectTextReply',
      '@tamesystems/jde-wire#classifyMediaObjectUploadReply',
      '@tamesystems/jde-wire#classifyUbeSubmitReply',
      '@tamesystems/jde-wire#parseValidUbeJobNumber',
    ],
    async positive(ctx) {
      const wire = await loadWire(ctx)
      const wireOk = wire.classifyMutationOutcome({ jde__status: 'SUCCESS' })
      const combined = wire.combineServletEvidence({
        effect: 'mutation',
        wire: wireOk,
        endpoint: { positive: true, negative: false, ambiguous: false },
        messages: {
          rejectFallback: 'rejected',
          uncertainFallback: 'uncertain',
          contradictionFallback: 'contradiction',
          missingPositiveFallback: 'missing',
        },
      })
      ctx.assert.equal(combined.outcome, 'confirmed')

      const formOk = wire.classifyFormServiceReply(
        { fs_P01012_W01012A: { errors: [], data: { ok: true } } },
        'mutation',
      )
      ctx.assert.equal(formOk.outcome, 'confirmed')

      const uploadOk = wire.classifyMediaObjectUploadReply({
        jde__status: 'SUCCESS',
        fileUploaded: true,
        sequence: 3,
      })
      ctx.assert.equal(uploadOk.outcome, 'confirmed')
      ctx.assert.equal(uploadOk.sequence, 3)

      const noteOk = wire.classifyMediaObjectTextReply({
        jde__status: 'SUCCESS',
        addTextStatus: 'ok',
        sequence: 2,
      })
      ctx.assert.equal(noteOk.outcome, 'confirmed')
      ctx.assert.equal(noteOk.sequence, 2)

      ctx.assert.equal(wire.parseValidUbeJobNumber('004201'), '004201')
      const ubeOk = wire.classifyUbeSubmitReply({
        jde__status: 'SUCCESS',
        jobNumber: 4201,
        jobStatus: 'S',
      })
      ctx.assert.equal(ubeOk.outcome, 'confirmed')
      ctx.assert.equal(ubeOk.jobNumber, '4201')
    },
    async negativeControl(ctx) {
      const wire = await loadWire(ctx)
      // Contradictory signals on mutation MUST settle uncertain, never rejected or confirmed.
      ctx.assert.equal(
        wire.classifyMediaObjectUploadReply({
          jde__status: 'SUCCESS',
          sequence: 3,
          fileUploaded: false,
        }).outcome,
        'uncertain',
      )
      ctx.assert.equal(
        wire.classifyMediaObjectTextReply({
          jde__status: 'ERROR',
          sequence: 2,
          addTextStatus: true,
        }).outcome,
        'uncertain',
      )
      ctx.assert.equal(
        wire.classifyUbeSubmitReply({ jobNumber: 4201, jobStatus: 'ERROR' }).outcome,
        'uncertain',
      )
      ctx.assert.equal(
        wire.classifyFormServiceReply(
          {
            fs_P01012_W01012A: { errors: [] },
            fs_P01012_W01012B: { errors: ['Second form failed'] },
          },
          'mutation',
        ).outcome,
        'uncertain',
      )
      ctx.assert.equal(wire.parseValidUbeJobNumber('0'), undefined)
      ctx.assert.equal(wire.parseValidUbeJobNumber('unknown'), undefined)
    },
  })
}

/**
 * @param {DefineWitness} definePackageWitness
 * @returns {WitnessDef}
 */
function makeZodWitness(definePackageWitness) {
  return definePackageWitness({
    id: 'jde-wire-zod-schemas',
    symbols: [
      '@tamesystems/jde-wire/zod#calendarDateSchema',
      '@tamesystems/jde-wire/zod#jdeCell',
      '@tamesystems/jde-wire/zod#jdeIdentifierSchema',
      '@tamesystems/jde-wire/zod#jdeInputSchema',
      '@tamesystems/jde-wire/zod#jdeGridSchema',
      '@tamesystems/jde-wire/zod#jdeGridResponse',
      '@tamesystems/jde-wire/zod#jdeCompleteEnvelopeSchema',
      '@tamesystems/jde-wire/zod#jdeFormlessEnvelopeSchema',
      '@tamesystems/jde-wire/zod#jdeSuccessStatusSchema',
      '@tamesystems/jde-wire/zod#jdeMutationAckSchema',
      '@tamesystems/jde-wire/zod#jdeNamedFormAck',
      '@tamesystems/jde-wire/zod#jdeRequiredRowAck',
    ],
    async positive(ctx) {
      const [{ z }, wire, wz] = await Promise.all([loadZod(ctx), loadWire(ctx), loadWireZod(ctx)])

      ctx.assert.equal(wz.calendarDateSchema.parse('03/15/2026'), '03/15/2026')
      ctx.assert.equal(wz.jdeCell.text.parse('  ITEM  '), 'ITEM')
      ctx.assert.equal(wz.jdeCell.value.parse(42), '42')
      ctx.assert.equal(wz.jdeCell.blank.parse(null), '')
      ctx.assert.equal(wz.jdeCell.key.parse('  KEY1 '), 'KEY1')
      ctx.assert.equal(wz.jdeCell.number.parse(' 12.5 '), 12.5)
      ctx.assert.equal(wz.jdeCell.yyyymmdd.parse('20260315'), '03/15/2026')

      ctx.assert.equal(wz.jdeIdentifierSchema(12).parse('  M30  '), 'M30')
      ctx.assert.deepEqual(wz.jdeInputSchema('MCU', 'ITM').parse({ MCU: ' M30 ', ITM: 100 }), {
        MCU: 'M30',
        ITM: 100,
      })

      const grid = wire.jdeBrowseGrid('F0101', [1])
      const rowSchema = z.object({ F0101_AN8: wz.jdeCell.key })
      const gridSchema = wz.jdeGridSchema(grid, rowSchema)
      const gridResp = wz.jdeGridResponse(grid, rowSchema)
      const builtResp = wz.jdeGridResponse(grid, (g) => wz.jdeGridSchema(g, rowSchema))

      const payload = {
        jde__status: 'SUCCESS',
        ServiceRequest1: {
          fs_DATABROWSE_F0101: {
            data: {
              gridData: {
                rowset: [{ F0101_AN8: 6001 }],
                summary: { records: 1, moreRecords: false },
              },
            },
          },
        },
      }
      ctx.assert.deepEqual(gridSchema.parse(payload), [{ F0101_AN8: '6001' }])
      ctx.assert.deepEqual(gridResp.schema.parse(payload), [{ F0101_AN8: '6001' }])
      ctx.assert.deepEqual(builtResp.schema.parse(payload), [{ F0101_AN8: '6001' }])

      ctx.assert.ok(wz.jdeCompleteEnvelopeSchema.parse(payload))
      ctx.assert.ok(wz.jdeFormlessEnvelopeSchema.parse(payload))
      ctx.assert.equal(wz.jdeSuccessStatusSchema.parse(payload), true)
      ctx.assert.equal(wz.jdeMutationAckSchema.parse(payload), true)
      ctx.assert.equal(
        wz.jdeRequiredRowAck(gridSchema, (row) => row['F0101_AN8'] === '6001').parse(payload),
        true,
      )

      const formPayload = {
        ServiceRequest1: {
          forms: [{ fs_P01012_W01012A: { errors: [], data: { ok: true } } }],
        },
      }
      ctx.assert.equal(
        wz
          .jdeNamedFormAck('fs_P01012_W01012A', (b) => {
            const rec = /** @type {{ data?: { ok?: boolean } } | null} */ (b)
            return rec?.data?.ok === true
          })
          .parse(formPayload),
        true,
      )
    },
    async negativeControl(ctx) {
      const [{ z }, wire, wz] = await Promise.all([loadZod(ctx), loadWire(ctx), loadWireZod(ctx)])

      ctx.assert.equal(wz.calendarDateSchema.safeParse('02/30/2026').success, false)
      ctx.assert.equal(wz.jdeCell.yyyymmdd.safeParse('20260230').success, false)
      ctx.assert.throws(() => wz.jdeIdentifierSchema(0), RangeError)
      ctx.assert.equal(wz.jdeIdentifierSchema(10).safeParse('   ').success, false)
      ctx.assert.equal(wz.jdeInputSchema('MCU').safeParse({ UNKNOWN: '1' }).success, false)

      const grid = wire.jdeBrowseGrid('F0101', [1])
      const rowSchema = z.object({ F0101_AN8: wz.jdeCell.key })
      const gridSchema = wz.jdeGridSchema(grid, rowSchema)
      const truncated = {
        jde__status: 'SUCCESS',
        ServiceRequest1: {
          fs_DATABROWSE_F0101: {
            data: {
              gridData: {
                rowset: [{ F0101_AN8: 6001 }],
                summary: { records: 1, moreRecords: true },
              },
            },
          },
        },
      }
      ctx.assert.equal(gridSchema.safeParse(truncated).success, false)
      ctx.assert.equal(wz.jdeCompleteEnvelopeSchema.safeParse(truncated).success, false)
      ctx.assert.equal(wz.jdeSuccessStatusSchema.safeParse({}).success, false)
      ctx.assert.equal(wz.jdeMutationAckSchema.safeParse({}).success, false)
      ctx.assert.equal(
        wz.jdeFormlessEnvelopeSchema.safeParse({
          ServiceRequest1: { forms: [{ fs_A: { errors: [] } }] },
        }).success,
        false,
      )
      ctx.assert.equal(wz.jdeNamedFormAck('fs_P01012_W01012A').safeParse({}).success, false)
      ctx.assert.equal(
        wz
          .jdeRequiredRowAck(gridSchema, (row) => row['F0101_AN8'] === '9999')
          .safeParse({
            jde__status: 'SUCCESS',
            ServiceRequest1: {
              fs_DATABROWSE_F0101: {
                data: {
                  gridData: {
                    rowset: [{ F0101_AN8: 6001 }],
                    summary: { records: 1, moreRecords: false },
                  },
                },
              },
            },
          }).success,
        false,
      )
    },
  })
}

/**
 * @param {DefineWitness} definePackageWitness
 * @returns {WitnessDef}
 */
function makeRedactionWitness(definePackageWitness) {
  return definePackageWitness({
    id: 'jde-wire-secret-redaction',
    symbols: [
      '@tamesystems/jde-wire#REDACTED_VALUE',
      '@tamesystems/jde-wire#createSecretString',
      '@tamesystems/jde-wire#isSensitiveFieldKey',
      '@tamesystems/jde-wire#pseudonymizeIdentifier',
      '@tamesystems/jde-wire#redactDiagnosticValue',
      '@tamesystems/jde-wire#redactInlineSecrets',
    ],
    async positive(ctx) {
      const wire = await loadWire(ctx)
      ctx.assert.equal(wire.REDACTED_VALUE, '[REDACTED]')
      const secret = wire.createSecretString('secret-token-xyz')
      ctx.assert.equal(secret.toString(), '[REDACTED]')
      ctx.assert.equal(secret.exposeSecret(), 'secret-token-xyz')
      ctx.assert.equal(wire.isSensitiveFieldKey('password'), true)
      ctx.assert.equal(
        wire.redactInlineSecrets('Authorization: Bearer topsecret123'),
        'Authorization: [REDACTED]',
      )
      const scrubbed = /** @type {Record<string, unknown>} */ (
        wire.redactDiagnosticValue({ token: 'abc', note: 'PS_TOKEN=secretval' })
      )
      ctx.assert.equal(scrubbed['token'], '[REDACTED]')
      ctx.assert.equal(scrubbed['note'], 'PS_TOKEN=[REDACTED]')
      const pseudo = wire.pseudonymizeIdentifier('zebra-tc58-492', 'salt-1', 'dev')
      ctx.assert.match(pseudo, /^dev-[0-9a-f]{16}$/)
      ctx.assert.notEqual(pseudo, 'zebra-tc58-492')
    },
    async negativeControl(ctx) {
      const wire = await loadWire(ctx)
      ctx.assert.equal(wire.isSensitiveFieldKey('orderNumber'), false)
      ctx.assert.equal(wire.redactInlineSecrets('Order 240118 confirmed'), 'Order 240118 confirmed')
      ctx.assert.notEqual(
        wire.pseudonymizeIdentifier('zebra-a', 'salt-1', 'dev'),
        wire.pseudonymizeIdentifier('zebra-b', 'salt-1', 'dev'),
      )
    },
  })
}

/**
 * @param {{ readonly definePackageWitness: DefineWitness }} helpers
 * @returns {readonly WitnessDef[]}
 */
export default ({ definePackageWitness }) => [
  makeAssertAndErrorsWitness(definePackageWitness),
  makeCodecsWitness(definePackageWitness),
  makeReplyOutcomesWitness(definePackageWitness),
  makeGridsAndEnvelopesWitness(definePackageWitness),
  makeOperationsAndUrlsWitness(definePackageWitness),
  makeServletEvidenceWitness(definePackageWitness),
  makeRedactionWitness(definePackageWitness),
  makeZodWitness(definePackageWitness),
]
