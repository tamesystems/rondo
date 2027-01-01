// Packed-tarball consumer witnesses for @tamesystems/jde-orchestrator
// (root + /studio + /studio/read + /analyze + /testing runtime symbols).

/**
 * @typedef {{
 *   readonly equal: (actual: unknown, expected: unknown, message?: string) => void
 *   readonly notEqual: (actual: unknown, expected: unknown, message?: string) => void
 *   readonly deepEqual: (actual: unknown, expected: unknown, message?: string) => void
 *   readonly ok: (value: unknown, message?: string) => void
 *   readonly throws: (fn: () => unknown, error?: RegExp | Function | ((err: unknown) => boolean)) => void
 *   readonly rejects: (
 *     fn: () => Promise<unknown>,
 *     error?: RegExp | Function | ((err: unknown) => boolean),
 *   ) => Promise<void>
 * }} AssertLike
 * @typedef {{
 *   readonly method: string
 *   readonly path: string
 *   readonly query: string
 *   readonly body: string
 *   readonly json: unknown
 *   readonly matched: boolean
 * }} FakeHttpRequest
 * @typedef {{
 *   readonly status?: number
 *   readonly headers?: Readonly<Record<string, string>>
 *   readonly body?: unknown
 * }} FakeHttpResponse
 * @typedef {{
 *   readonly baseUrl: string
 *   readonly port: number
 *   readonly url: (path: string) => string
 *   readonly requests: () => readonly FakeHttpRequest[]
 *   readonly unexpectedRequests: () => readonly FakeHttpRequest[]
 *   readonly route: (
 *     method: string,
 *     path: string,
 *     handler: (req: FakeHttpRequest) => FakeHttpResponse | Promise<FakeHttpResponse>,
 *     options?: { readonly prefix?: boolean },
 *   ) => void
 *   readonly reset: () => void
 * }} FakeServerLike
 * @typedef {{
 *   readonly consumerDir: string
 *   readonly importPackage: (specifier: string) => Promise<Record<string, unknown>>
 *   readonly server: FakeServerLike
 *   readonly createTempDir: (prefix?: string) => string
 *   readonly assert: AssertLike
 * }} WitnessCtx
 * @typedef {{
 *   readonly id: string
 *   readonly symbols: readonly string[]
 *   readonly positive: (ctx: WitnessCtx) => void | Promise<void>
 *   readonly negativeControl: (ctx: WitnessCtx) => void | Promise<void>
 * }} WitnessDef
 * @typedef {(def: WitnessDef) => WitnessDef} DefineWitness
 * @typedef {(...args: readonly unknown[]) => unknown} ExportFn
 * @typedef {(...args: readonly unknown[]) => Promise<unknown>} AsyncExportFn
 * @typedef {new (...args: readonly unknown[]) => unknown} ExportCtor
 * @typedef {{
 *   name: string
 *   description: string
 *   metaData: Record<string, unknown>
 * }} StudioMockState
 */

/**
 * @param {Record<string, unknown>} mod
 * @param {string} name
 * @returns {ExportFn}
 */
function getFn(mod, name) {
  const value = mod[name]
  if (typeof value !== 'function') {
    throw new TypeError(`Expected function export "${name}", got ${typeof value}`)
  }
  return /** @type {ExportFn} */ (value)
}

/**
 * @param {Record<string, unknown>} obj
 * @param {string} name
 * @returns {AsyncExportFn}
 */
function getAsyncFn(obj, name) {
  const value = obj[name]
  if (typeof value !== 'function') {
    throw new TypeError(`Expected async function "${name}", got ${typeof value}`)
  }
  return /** @type {AsyncExportFn} */ (value)
}

/**
 * @param {Record<string, unknown>} mod
 * @param {string} name
 * @returns {ExportCtor}
 */
function getCtor(mod, name) {
  const value = mod[name]
  if (typeof value !== 'function') {
    throw new TypeError(`${name} is not a constructor (got ${typeof value})`)
  }
  return /** @type {ExportCtor} */ (value)
}

/**
 * @param {unknown} value
 * @returns {Record<string, unknown>}
 */
function asRecord(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new TypeError('Expected a plain object record')
  }
  return /** @type {Record<string, unknown>} */ (value)
}

/**
 * @param {unknown} value
 * @returns {readonly unknown[]}
 */
function asArray(value) {
  if (!Array.isArray(value)) {
    throw new TypeError('Expected an array')
  }
  return value
}

/**
 * @param {unknown} value
 * @returns {string}
 */
function asString(value) {
  if (typeof value !== 'string') {
    throw new TypeError(`Expected string, got ${typeof value}`)
  }
  return value
}

/**
 * @param {unknown} value
 * @returns {Map<unknown, unknown>}
 */
function asMap(value) {
  if (!(value instanceof Map)) {
    throw new TypeError('Expected a Map')
  }
  return value
}

/** @returns {Record<string, unknown>} */
function sampleOrchSnapshot() {
  return {
    name: 'ORCH_WITNESS',
    description: 'Packed tarball witness orchestration',
    inputs: [
      { name: 'itemNumber', type: 'String', required: true },
      { name: 'quantity', type: 'Numeric', defaultValue: '1' },
      { name: 'expedite', type: 'Boolean', defaultValue: 'false' },
    ],
    outputs: [{ name: 'resultCode', source: 'STEP_2.status', type: 'String' }],
    steps: [
      {
        stepId: 1,
        name: 'CheckQuantity',
        type: 'Rule',
        udoName: 'RULE_CHECK_QTY',
        transformations: [{ source: 'quantity', target: 'qtyIn' }],
        trueActions: [
          {
            stepId: 2,
            name: 'LookupItem',
            type: 'ServiceRequest',
            subType: 'DATA_REQUEST',
            udoName: 'DR_F4101',
            continueOnError: true,
            transformations: [{ source: 'itemNumber', target: 'LITM' }],
          },
        ],
        falseActions: [
          {
            stepId: 3,
            name: 'NotifySkip',
            type: 'Notification',
            udoName: 'NTF_SKIP',
            transformations: [],
          },
        ],
      },
    ],
    vendorMarker: 'preserve-me',
  }
}

/** @returns {Record<string, unknown>} */
function sampleParseOptions() {
  return {
    omwObjectName: 'ORCH_WITNESS',
    name: 'ORCH_WITNESS',
    description: 'Packed tarball witness orchestration',
    productCode: '55',
    lifecycle: 'personal',
  }
}

/**
 * @param {string} baseUrl
 * @param {string} [environment]
 */
function sampleStudioSession(baseUrl, environment = 'JDV920') {
  return {
    endpoint: baseUrl,
    token: 'fake-studio-token-001',
    username: 'JDE_WITNESS',
    environment,
    role: '*ALL',
  }
}

/** @returns {Record<string, unknown>} */
function sampleLexSnapshot() {
  return {
    name: 'LEX_WITNESS',
    shortDesc: 'Logic extension sample',
    parameters: [{ name: 'qty', dataType: 'Numeric', ioType: 'in' }],
    statements: [
      { id: 'st-1', type: 'assignment', target: 'total', expression: 'qty * 2' },
      {
        id: 'st-2',
        type: 'if_else',
        condition: 'total > 0',
        thenStatements: [
          { id: 'st-3', type: 'diagnostics', level: 'info', message: 'Positive total' },
        ],
        elseStatements: [],
      },
    ],
  }
}

/**
 * @param {string} environment
 * @param {Map<string, Record<string, unknown>>} records
 * @param {Map<string, readonly Record<string, unknown>[]>} depsByKey
 */
function createFakeEnvSource(environment, records, depsByKey) {
  return {
    environment,
    /**
     * @param {string} udoType
     * @param {string} omwObjectName
     */
    async getSingleUdo(udoType, omwObjectName) {
      const key = `${udoType}:${omwObjectName}`
      const record = records.get(key)
      if (!record) {
        const err = Object.assign(new Error(`Not found: ${key}`), {
          code: 'UDO_NOT_FOUND',
          udoType,
          omwObjectName,
        })
        throw err
      }
      return record
    },
    /**
     * @param {string} udoType
     * @param {string} omwObjectName
     */
    async getDependencies(udoType, omwObjectName) {
      return depsByKey.get(`${udoType}:${omwObjectName}`) ?? []
    },
    /**
     * @param {string} udoType
     * @param {string} omwObjectName
     */
    async getDependenciesWithCoverage(udoType, omwObjectName) {
      const items = depsByKey.get(`${udoType}:${omwObjectName}`) ?? []
      return {
        items,
        coverage: {
          scope: `${udoType}/${omwObjectName}`,
          status: items.length > 0 ? 'ok' : 'empty',
          provenance: 'live',
          skippedCount: 0,
          diagnostic: '',
          direction: 'forward',
        },
      }
    },
  }
}

/**
 * @param {FakeServerLike} server
 * @param {StudioMockState} state
 */
function registerStudioReadRoutes(server, state) {
  server.route('GET', '/api/studio/__status', () => ({
    status: 200,
    body: {
      configured: true,
      environment: 'JDV920',
      writesAllowed: true,
      hasDevAuth: true,
      username: 'JDE_WITNESS',
    },
  }))
  server.route('POST', '/jderest/studio/getStudioVersion', () => ({
    status: 200,
    body: { version: '9.2.8.0', defaultThreads: '5', maxThreads: '20' },
  }))
  server.route(
    'POST',
    '/jderest/studio/udo/getActionSecurity/',
    () => ({
      status: 200,
      body: {
        udoType: 'ORCH',
        objectTypeEnabled: true,
        createAuthority: true,
        reserveAuthority: true,
        publishAuthority: true,
      },
    }),
    { prefix: true },
  )
  server.route('POST', '/jderest/studio/udo/getSingle/ORCH/ORCH_WITNESS', () => ({
    status: 200,
    body: {
      omwObjectName: 'ORCH_WITNESS',
      name: state.name,
      description: state.description,
      udoType: 'ORCH',
      productCode: '55',
      group: '0',
      metaData: JSON.stringify(state.metaData),
    },
  }))
  server.route('POST', '/jderest/studio/udo/dependencies/ORCH/ORCH_WITNESS', () => ({
    status: 200,
    body: { uses: [{ omwObjectName: 'DR_F4101', name: 'DR_F4101', udoType: 'SREQ' }] },
  }))
  server.route('POST', '/jderest/studio/udo/getTreeList/ORCH', () => ({
    status: 200,
    body: [
      {
        attr: { id: 'grp_personal', groupId: 'grp_personal', group: 'Personal' },
        children: [
          {
            attr: {
              id: '0:ORCH_WITNESS',
              omwObjectName: 'ORCH_WITNESS',
              name: 'ORCH_WITNESS',
              description: 'Packed tarball witness orchestration',
              prodCode: '55',
            },
          },
        ],
      },
    ],
  }))
}

/**
 * @param {FakeServerLike} server
 * @param {StudioMockState} state
 */
function registerStudioCatalogAndWriteRoutes(server, state) {
  server.route('GET', '/jderest/v3/open-api-catalog3', () => ({
    status: 200,
    body: {
      openapi: '3.0.1',
      paths: {
        '/jderest/v3/orchestrator/ORCH_WITNESS': {
          post: {
            summary: 'Run witness orchestration',
            requestBody: {
              content: {
                'application/json': {
                  schema: { properties: { itemNumber: { type: 'string' } } },
                },
              },
            },
            responses: {
              200: {
                content: {
                  'application/json': {
                    schema: { properties: { resultCode: { type: 'string' } } },
                  },
                },
              },
            },
          },
        },
      },
    },
  }))
  server.route('POST', '/jderest/studio/scheduler/getSchedulerData', () => ({
    status: 200,
    body: {
      f980059Available: true,
      scheduler: { isStarted: true, isResilient: true, isSchedulerServer: true },
      services: [
        {
          jobEndpointRequested: 'JOB_WITNESS',
          serviceLongEndpoint: 'ORCH_WITNESS',
          omwServiceObjectName: 'ORCH_WITNESS',
          omwScheduleLongName: 'Daily',
          scheduleCronString: '0 0 8 1/1 * ? *',
          autoStartJob: true,
        },
      ],
    },
  }))
  server.route('POST', '/jderest/studio/orchestrator/getAvailableOutputs', (req) => {
    const payload = asRecord(req.json)
    if (typeof payload['genericInput'] !== 'string') {
      return {
        status: 500,
        body: { message: 'argument "content" is null', exception: 'IllegalArgumentException' },
      }
    }
    return {
      status: 200,
      body: {
        array: [
          {
            attr: { id: '-2', stepType: 'orch_system_values', root: true },
            children: [
              {
                attr: {
                  id: '-2-0',
                  outputID: 'User Name',
                  field: 'User Name',
                  type: 'String',
                  root: false,
                },
              },
            ],
          },
        ],
      },
    }
  })
  server.route('POST', '/jderest/studio/udo/save/ORCH', (req) => {
    const payload = asRecord(req.json)
    state.name = asString(payload['name'])
    state.description = asString(payload['description'])
    state.metaData = asRecord(JSON.parse(asString(payload['metaData'])))
    return {
      status: 200,
      body: { success: true, status: 'SUCCESS', omwObjectName: 'ORCH_WITNESS' },
    }
  })
}

/**
 * @param {DefineWitness} definePackageWitness
 * @returns {WitnessDef}
 */
function catalogAndStepKindsWitness(definePackageWitness) {
  return definePackageWitness({
    id: 'jde-orchestrator-catalog-and-step-kinds',
    symbols: [
      '@tamesystems/jde-orchestrator#STUDIO_COMPONENTS',
      '@tamesystems/jde-orchestrator#findComponentDescriptor',
      '@tamesystems/jde-orchestrator#matchComponentByUdo',
      '@tamesystems/jde-orchestrator#normalizeLifecycleState',
      '@tamesystems/jde-orchestrator#formatLifecycleLabel',
      '@tamesystems/jde-orchestrator#STEP_KIND_TABLE',
      '@tamesystems/jde-orchestrator#getStepKindSpec',
      '@tamesystems/jde-orchestrator#toNativeStepDiscriminator',
      '@tamesystems/jde-orchestrator#fromNativeStepDiscriminator',
      '@tamesystems/jde-orchestrator#isValidNativeWireStepType',
    ],
    async positive(ctx) {
      const mod = await ctx.importPackage('@tamesystems/jde-orchestrator')
      ctx.assert.equal(asArray(mod['STUDIO_COMPONENTS']).length, 19)
      const formDesc = asRecord(getFn(mod, 'findComponentDescriptor')('form_request'))
      ctx.assert.equal(formDesc['udoType'], 'SREQ')
      ctx.assert.equal(formDesc['udoSubtype'], 'FORM_REQUEST')
      ctx.assert.equal(
        asRecord(getFn(mod, 'matchComponentByUdo')('SREQ', 'FORM_REQUEST'))['id'],
        'form_request',
      )
      ctx.assert.equal(getFn(mod, 'normalizeLifecycleState')(4), 'shared')
      ctx.assert.equal(getFn(mod, 'normalizeLifecycleState')('Pending Approval'), 'pendingApproval')
      ctx.assert.equal(getFn(mod, 'formatLifecycleLabel')('pendingApproval'), 'Pending Approval')
      ctx.assert.ok(asArray(mod['STEP_KIND_TABLE']).length >= 15)
      ctx.assert.equal(
        asRecord(getFn(mod, 'getStepKindSpec')('DataRequest'))['subType'],
        'DATA_REQUEST',
      )
      ctx.assert.deepEqual(getFn(mod, 'toNativeStepDiscriminator')('FormRequest'), {
        type: 'ServiceRequest',
        subType: 'FORM_REQUEST',
      })
      ctx.assert.equal(
        getFn(mod, 'fromNativeStepDiscriminator')('ServiceRequest', 'DATA_REQUEST'),
        'DataRequest',
      )
      ctx.assert.equal(getFn(mod, 'isValidNativeWireStepType')('ServiceRequest', 'CONNECTOR'), true)
      ctx.assert.equal(getFn(mod, 'isValidNativeWireStepType')('Rule'), true)
    },
    async negativeControl(ctx) {
      const mod = await ctx.importPackage('@tamesystems/jde-orchestrator')
      ctx.assert.equal(getFn(mod, 'matchComponentByUdo')('BOGUS_UDO_TYPE'), undefined)
      ctx.assert.equal(getFn(mod, 'normalizeLifecycleState')('unrecognized-status'), 'unknown')
      ctx.assert.equal(getFn(mod, 'getStepKindSpec')('Unknown'), undefined)
      ctx.assert.deepEqual(getFn(mod, 'toNativeStepDiscriminator')('Unknown'), { type: 'Unknown' })
      ctx.assert.equal(
        getFn(mod, 'fromNativeStepDiscriminator')('ServiceRequest', 'INVALID_SUB'),
        'Unknown',
      )
      ctx.assert.equal(getFn(mod, 'isValidNativeWireStepType')('ServiceRequest'), false)
      ctx.assert.equal(getFn(mod, 'isValidNativeWireStepType')('FormRequest'), false)
      ctx.assert.equal(getFn(mod, 'isValidNativeWireStepType')('Rule', 'UNEXPECTED'), false)
    },
  })
}

/**
 * @param {DefineWitness} definePackageWitness
 * @returns {WitnessDef}
 */
function wirePatchAndSecretsWitness(definePackageWitness) {
  return definePackageWitness({
    id: 'jde-orchestrator-wire-patch-and-secrets',
    symbols: [
      '@tamesystems/jde-orchestrator#applyWirePatch',
      '@tamesystems/jde-orchestrator#applyWirePatches',
      '@tamesystems/jde-orchestrator#readWirePath',
      '@tamesystems/jde-orchestrator#formatWirePath',
      '@tamesystems/jde-orchestrator#diffWireTrees',
      '@tamesystems/jde-orchestrator#parseOpenDomain',
      '@tamesystems/jde-orchestrator#openDomainToString',
      '@tamesystems/jde-orchestrator#MASKED_SERVER_SECRET_LABEL',
      '@tamesystems/jde-orchestrator#isMaskedServerSecret',
    ],
    async positive(ctx) {
      const mod = await ctx.importPackage('@tamesystems/jde-orchestrator')
      const base = {
        name: 'ORCH_A',
        items: ['a', 'b'],
        other: [],
        embedded: JSON.stringify({ flag: false }),
      }
      const afterSingle = asRecord(
        getFn(mod, 'applyWirePatch')(base, { op: 'set', path: ['name'], value: 'ORCH_B' }),
      )
      ctx.assert.equal(afterSingle['name'], 'ORCH_B')
      ctx.assert.equal(base.name, 'ORCH_A')
      const patched = asRecord(
        getFn(mod, 'applyWirePatches')(afterSingle, [
          { op: 'insert', path: ['items'], index: 1, value: 'mid' },
          { op: 'move', path: ['items'], fromIndex: 2, toIndex: 0 },
          { op: 'transfer', fromPath: ['items'], fromIndex: 0, path: ['other'], index: 0 },
          { op: 'set', path: [{ jsonKey: 'embedded' }, 'flag'], value: true },
        ]),
      )
      ctx.assert.deepEqual(patched['items'], ['a', 'mid'])
      ctx.assert.deepEqual(patched['other'], ['b'])
      ctx.assert.deepEqual(getFn(mod, 'readWirePath')(patched, [{ jsonKey: 'embedded' }, 'flag']), {
        present: true,
        value: true,
      })
      ctx.assert.equal(getFn(mod, 'formatWirePath')(['steps', 0, 'name']), 'steps[0].name')
      ctx.assert.equal(
        asArray(getFn(mod, 'diffWireTrees')({ a: 1, b: 2 }, { a: 1, c: 3 })).length,
        2,
      )
      const known = getFn(mod, 'parseOpenDomain')('select', ['select', 'aggregation'])
      ctx.assert.deepEqual(known, { kind: 'known', value: 'select' })
      ctx.assert.equal(getFn(mod, 'openDomainToString')(known), 'select')
      ctx.assert.deepEqual(getFn(mod, 'parseOpenDomain')('customOp', ['select']), {
        kind: 'raw',
        value: 'customOp',
      })
      ctx.assert.equal(mod['MASKED_SERVER_SECRET_LABEL'], 'Hidden by the server')
      ctx.assert.equal(getFn(mod, 'isMaskedServerSecret')('********'), true)
      ctx.assert.equal(getFn(mod, 'isMaskedServerSecret')({ isMasked: true, value: 'x' }), true)
    },
    async negativeControl(ctx) {
      const mod = await ctx.importPackage('@tamesystems/jde-orchestrator')
      ctx.assert.deepEqual(getFn(mod, 'readWirePath')({ a: 1 }, ['missing', 'leaf']), {
        present: false,
        value: undefined,
      })
      ctx.assert.throws(
        () =>
          getFn(mod, 'applyWirePatch')(
            { items: ['x'] },
            { op: 'delete', path: ['items'], index: 5 },
          ),
        RangeError,
      )
      ctx.assert.throws(
        () =>
          getFn(mod, 'applyWirePatch')(
            { items: ['x'] },
            { op: 'transfer', fromPath: ['items'], fromIndex: 0, path: ['__proto__'], index: 0 },
          ),
        TypeError,
      )
      /** @type {Record<string, unknown>} */
      const cyclic = {}
      cyclic['self'] = cyclic
      ctx.assert.throws(() => getFn(mod, 'diffWireTrees')(cyclic, {}), TypeError)
      ctx.assert.equal(getFn(mod, 'parseOpenDomain')('   ', ['select']), undefined)
      ctx.assert.equal(getFn(mod, 'openDomainToString')(undefined), '')
      ctx.assert.equal(getFn(mod, 'isMaskedServerSecret')('plain-visible-value'), false)
      ctx.assert.equal(getFn(mod, 'isMaskedServerSecret')(['********']), false)
    },
  })
}

/**
 * @param {DefineWitness} definePackageWitness
 * @returns {WitnessDef}
 */
function familySchemaWitness(definePackageWitness) {
  return definePackageWitness({
    id: 'jde-orchestrator-family-schema',
    symbols: [
      '@tamesystems/jde-orchestrator#STUDIO_FAMILY_SCHEMAS',
      '@tamesystems/jde-orchestrator#UNVERIFIED_WIRE_SPELLINGS',
      '@tamesystems/jde-orchestrator#getFamilySchema',
      '@tamesystems/jde-orchestrator#schemaFieldPath',
      '@tamesystems/jde-orchestrator#readSchemaField',
      '@tamesystems/jde-orchestrator#buildFieldPatches',
      '@tamesystems/jde-orchestrator#buildHeaderPatches',
      '@tamesystems/jde-orchestrator#isWirePathKnown',
      '@tamesystems/jde-orchestrator#isWirePathEditable',
      '@tamesystems/jde-orchestrator#isWirePathVerified',
      '@tamesystems/jde-orchestrator#extractKeptAsSavedEntries',
    ],
    async positive(ctx) {
      const mod = await ctx.importPackage('@tamesystems/jde-orchestrator')
      ctx.assert.equal(Object.keys(asRecord(mod['STUDIO_FAMILY_SCHEMAS'])).length, 19)
      ctx.assert.ok(Array.isArray(mod['UNVERIFIED_WIRE_SPELLINGS']))
      const schema = asRecord(getFn(mod, 'getFamilySchema')('data_request'))
      ctx.assert.equal(schema['componentId'], 'data_request')
      const snapshot = {
        name: 'DR_F0101',
        shortDesc: 'Read address book',
        targetName: 'F0101',
        targetType: 'table',
        customVendorAttr: { keep: 42 },
      }
      const targetSpec = asArray(schema['fields']).find((f) => asRecord(f)['id'] === 'targetName')
      ctx.assert.ok(targetSpec)
      ctx.assert.deepEqual(getFn(mod, 'schemaFieldPath')(targetSpec, snapshot), ['targetName'])
      ctx.assert.equal(getFn(mod, 'readSchemaField')(schema, snapshot, 'targetName'), 'F0101')
      const fieldPatches = asArray(
        getFn(mod, 'buildFieldPatches')(schema, snapshot, 'targetName', 'F4101'),
      )
      ctx.assert.ok(fieldPatches.length > 0)
      const headerPatches = asArray(
        getFn(mod, 'buildHeaderPatches')(snapshot, 'DR_F4101', 'Read item master', 'DR_F0101'),
      )
      const updated = asRecord(
        getFn(mod, 'applyWirePatches')(snapshot, [...fieldPatches, ...headerPatches]),
      )
      ctx.assert.equal(getFn(mod, 'readSchemaField')(schema, updated, 'targetName'), 'F4101')
      ctx.assert.equal(updated['name'], 'DR_F4101')
      ctx.assert.equal(updated['shortDesc'], 'Read item master')
      ctx.assert.equal(getFn(mod, 'isWirePathKnown')('data_request', 'targetName'), true)
      ctx.assert.equal(getFn(mod, 'isWirePathVerified')('data_request', 'targetName'), true)
      ctx.assert.equal(getFn(mod, 'isWirePathEditable')('data_request', 'targetName'), true)
      const kept = asArray(getFn(mod, 'extractKeptAsSavedEntries')('data_request', snapshot))
      ctx.assert.ok(
        kept.some((entry) => {
          const rec = asRecord(entry)
          return rec['path'] === 'customVendorAttr' && rec['reason'] === 'unmodeled'
        }),
      )
    },
    async negativeControl(ctx) {
      const mod = await ctx.importPackage('@tamesystems/jde-orchestrator')
      const schema = getFn(mod, 'getFamilySchema')('data_request')
      ctx.assert.throws(() => getFn(mod, 'readSchemaField')(schema, {}, 'nonExistentFieldId'))
      ctx.assert.throws(() =>
        getFn(mod, 'buildFieldPatches')(schema, {}, 'nonExistentFieldId', 'x'),
      )
      ctx.assert.equal(getFn(mod, 'isWirePathKnown')('data_request', 'totallyUnknownField'), false)
      ctx.assert.equal(
        getFn(mod, 'isWirePathVerified')('data_request', 'totallyUnknownField'),
        false,
      )
      ctx.assert.equal(
        getFn(mod, 'isWirePathEditable')('data_request', 'totallyUnknownField'),
        false,
      )
      const pendingList = asArray(mod['UNVERIFIED_WIRE_SPELLINGS'])
      if (pendingList.length > 0) {
        const firstPending = asRecord(pendingList[0])
        const pendingPath = asString(asArray(firstPending['wirePaths'])[0])
        ctx.assert.equal(
          getFn(mod, 'isWirePathKnown')(firstPending['componentId'], pendingPath),
          true,
        )
        ctx.assert.equal(
          getFn(mod, 'isWirePathVerified')(firstPending['componentId'], pendingPath),
          false,
        )
        ctx.assert.equal(
          getFn(mod, 'isWirePathEditable')(firstPending['componentId'], pendingPath),
          false,
        )
      }
    },
  })
}

/**
 * @param {DefineWitness} definePackageWitness
 * @returns {WitnessDef}
 */
function graphIrAndLintWitness(definePackageWitness) {
  return definePackageWitness({
    id: 'jde-orchestrator-graph-ir-and-lint',
    symbols: [
      '@tamesystems/jde-orchestrator#ORCHESTRATION_INPUT_TYPES',
      '@tamesystems/jde-orchestrator#ORCHESTRATION_SYSTEM_VALUES',
      '@tamesystems/jde-orchestrator#computeSourceFingerprint',
      '@tamesystems/jde-orchestrator#parseOrchestrationMetadata',
      '@tamesystems/jde-orchestrator#serializeOrchestrationMetadata',
      '@tamesystems/jde-orchestrator#diffOrchestrationDocuments',
      '@tamesystems/jde-orchestrator#diffOrchestrationToPatches',
      '@tamesystems/jde-orchestrator#extractEffectiveOrchestrationOutputs',
      '@tamesystems/jde-orchestrator#lintOrchestrationDocument',
      '@tamesystems/jde-orchestrator#walkOrchestrationSteps',
    ],
    async positive(ctx) {
      const mod = await ctx.importPackage('@tamesystems/jde-orchestrator')
      ctx.assert.equal(asArray(mod['ORCHESTRATION_INPUT_TYPES']).length, 7)
      ctx.assert.equal(asArray(mod['ORCHESTRATION_SYSTEM_VALUES']).length, 11)
      const snapshot = sampleOrchSnapshot()
      const doc = asRecord(getFn(mod, 'parseOrchestrationMetadata')(snapshot, sampleParseOptions()))
      const fp = asString(getFn(mod, 'computeSourceFingerprint')(snapshot))
      ctx.assert.equal(doc['sourceFingerprint'], fp)
      const serialized = asRecord(getFn(mod, 'serializeOrchestrationMetadata')(doc))
      ctx.assert.equal(serialized['vendorMarker'], 'preserve-me')
      ctx.assert.equal(getFn(mod, 'computeSourceFingerprint')(serialized), fp)
      const edited = { ...doc, description: 'Updated witness description' }
      ctx.assert.ok(asArray(getFn(mod, 'diffOrchestrationDocuments')(doc, edited)).length > 0)
      ctx.assert.ok(asArray(getFn(mod, 'diffOrchestrationToPatches')(edited)).length > 0)
      const outputs = asArray(getFn(mod, 'extractEffectiveOrchestrationOutputs')(doc))
      ctx.assert.ok(outputs.some((o) => asRecord(o)['name'] === 'resultCode'))
      /** @type {string[]} */
      const visited = []
      getFn(mod, 'walkOrchestrationSteps')(
        doc['steps'],
        (/** @type {unknown} */ step, /** @type {unknown} */ path) => {
          visited.push(`${asString(path)}:${asString(asRecord(step)['name'])}`)
        },
      )
      ctx.assert.equal(visited.length, 3)
      const issues = asArray(getFn(mod, 'lintOrchestrationDocument')(doc))
      ctx.assert.equal(issues.filter((i) => asRecord(i)['severity'] === 'error').length, 0)
    },
    async negativeControl(ctx) {
      const mod = await ctx.importPackage('@tamesystems/jde-orchestrator')
      ctx.assert.notEqual(
        getFn(mod, 'computeSourceFingerprint')({ a: 1 }),
        getFn(mod, 'computeSourceFingerprint')({ a: 2 }),
      )
      const badDoc = getFn(mod, 'parseOrchestrationMetadata')(
        {
          name: 'ORCH_BAD',
          inputs: [
            { name: 'dup', type: 'String' },
            { name: 'dup', type: 'String' },
          ],
          steps: [
            { stepId: 1, name: 'UnboundStep', type: 'ServiceRequest', subType: 'DATA_REQUEST' },
            { stepId: 1, name: 'DuplicateIdStep', type: 'Rule', udoName: 'R1' },
          ],
        },
        { omwObjectName: 'ORCH_BAD' },
      )
      const issues = asArray(getFn(mod, 'lintOrchestrationDocument')(badDoc))
      const codes = new Set(issues.map((i) => asString(asRecord(i)['code'])))
      ctx.assert.ok(codes.has('DUPLICATE_INPUT'))
      ctx.assert.ok(codes.has('DUPLICATE_STEP_ID'))
      ctx.assert.ok(codes.has('UNBOUND_STEP'))
      ctx.assert.equal(asArray(getFn(mod, 'diffOrchestrationDocuments')(badDoc, badDoc)).length, 0)
    },
  })
}

/**
 * @param {DefineWitness} definePackageWitness
 * @returns {WitnessDef}
 */
function componentCodecsWitness(definePackageWitness) {
  return definePackageWitness({
    id: 'jde-orchestrator-component-codecs',
    symbols: [
      '@tamesystems/jde-orchestrator#parseComponentDocument',
      '@tamesystems/jde-orchestrator#parseStudioComponentMetadata',
      '@tamesystems/jde-orchestrator#viewComponentDocument',
      '@tamesystems/jde-orchestrator#serializeComponentDocument',
      '@tamesystems/jde-orchestrator#serializeStudioComponentMetadata',
      '@tamesystems/jde-orchestrator#applyComponentPatches',
      '@tamesystems/jde-orchestrator#diffComponentDocuments',
      '@tamesystems/jde-orchestrator#diffComponentToPatches',
      '@tamesystems/jde-orchestrator#countLogicExtensionStatements',
    ],
    async positive(ctx) {
      const mod = await ctx.importPackage('@tamesystems/jde-orchestrator')
      ctx.assert.equal(mod['parseStudioComponentMetadata'], mod['parseComponentDocument'])
      ctx.assert.equal(mod['viewComponentDocument'], mod['parseComponentDocument'])
      ctx.assert.equal(mod['serializeStudioComponentMetadata'], mod['serializeComponentDocument'])
      const rawDataReq = {
        name: 'DR_F4101',
        shortDesc: 'Item master lookup',
        targetName: 'F4101',
        targetType: 'table',
        actionType: 'select',
        vendorKey: 'kept',
      }
      const parsed = asRecord(getFn(mod, 'parseComponentDocument')('data_request', rawDataReq))
      ctx.assert.equal(parsed['kind'], 'data_request')
      ctx.assert.equal(parsed['targetName'], 'F4101')
      const roundTrip = asRecord(getFn(mod, 'serializeComponentDocument')(parsed))
      ctx.assert.equal(roundTrip['vendorKey'], 'kept')
      const patched = asRecord(
        getFn(mod, 'applyComponentPatches')('data_request', rawDataReq, [
          { op: 'set', path: ['targetName'], value: 'F41021' },
        ]),
      )
      ctx.assert.equal(patched['targetName'], 'F41021')
      const diffs = asArray(getFn(mod, 'diffComponentDocuments')(parsed, patched))
      ctx.assert.ok(diffs.some((d) => asRecord(d)['path'] === 'targetName'))
      const editedDoc = { ...parsed, targetName: 'F41021' }
      ctx.assert.ok(asArray(getFn(mod, 'diffComponentToPatches')(editedDoc)).length > 0)
      const lexDoc = asRecord(
        getFn(mod, 'parseComponentDocument')('logic_extension', sampleLexSnapshot()),
      )
      ctx.assert.equal(lexDoc['kind'], 'logic_extension')
      ctx.assert.equal(getFn(mod, 'countLogicExtensionStatements')(lexDoc['statements']), 3)
    },
    async negativeControl(ctx) {
      const mod = await ctx.importPackage('@tamesystems/jde-orchestrator')
      const raw = { name: 'DR_1', targetName: 'F0101', returnFields: [] }
      const doc = getFn(mod, 'parseComponentDocument')('data_request', raw)
      ctx.assert.equal(asArray(getFn(mod, 'diffComponentDocuments')(doc, doc)).length, 0)
      ctx.assert.equal(getFn(mod, 'countLogicExtensionStatements')([]), 0)
      ctx.assert.throws(
        () =>
          getFn(mod, 'applyComponentPatches')('data_request', raw, [
            { op: 'delete', path: ['returnFields'], index: 3 },
          ]),
        RangeError,
      )
    },
  })
}

/**
 * @param {DefineWitness} definePackageWitness
 * @returns {WitnessDef}
 */
function contractSimAndGoldenTraceWitness(definePackageWitness) {
  return definePackageWitness({
    id: 'jde-orchestrator-contract-sim-and-golden-trace',
    symbols: [
      '@tamesystems/jde-orchestrator#buildSampleContractPayload',
      '@tamesystems/jde-orchestrator#validateAndSimulateContract',
      '@tamesystems/jde-orchestrator#sanitizeTracePayload',
      '@tamesystems/jde-orchestrator#captureGoldenTrace',
      '@tamesystems/jde-orchestrator#isRecordedGoldenTrace',
      '@tamesystems/jde-orchestrator#buildFlowStepTimingsMap',
      '@tamesystems/jde-orchestrator#serializeGoldenTraceJson',
      '@tamesystems/jde-orchestrator#parseGoldenTraceJson',
    ],
    async positive(ctx) {
      const mod = await ctx.importPackage('@tamesystems/jde-orchestrator')
      const doc = getFn(mod, 'parseOrchestrationMetadata')(
        sampleOrchSnapshot(),
        sampleParseOptions(),
      )
      const sample = asRecord(getFn(mod, 'buildSampleContractPayload')(doc))
      ctx.assert.equal(typeof sample['itemNumber'], 'string')
      /** @param {unknown} step */
      const stepKeyOf = (step) => `step:${asString(asRecord(step)['id'])}`
      const sim = asRecord(
        getFn(mod, 'validateAndSimulateContract')(doc, sample, { 'step:1': true }, stepKeyOf),
      )
      ctx.assert.equal(sim['valid'], true)
      ctx.assert.equal(asArray(sim['trace']).length, 2)
      const sanitized = asRecord(
        getFn(
          mod,
          'sanitizeTracePayload',
        )({
          itemNumber: '1001',
          password: 'top-secret-password',
          apiKey: 'ak_live_12345',
          email: 'operator@corp.example',
        }),
      )
      ctx.assert.equal(sanitized['itemNumber'], '1001')
      ctx.assert.equal(sanitized['password'], '[REDACTED]')
      ctx.assert.equal(sanitized['apiKey'], '[REDACTED]')
      ctx.assert.equal(sanitized['email'], '[REDACTED]')
      const trace = asRecord(
        getFn(mod, 'captureGoldenTrace')(doc, sample, {
          provenance: 'recorded',
          observedResponse: { jde__status: 'SUCCESS', resultCode: 'OK', token: 'leak-me' },
          environment: 'JDV920',
          capturedAt: '2026-12-23T00:00:00.000Z',
          ruleOverrides: { 'step:1': true },
          stepKeyOf,
          measuredStepMs: { 'step:1': 12, 'step:2': 45 },
        }),
      )
      ctx.assert.equal(getFn(mod, 'isRecordedGoldenTrace')(trace), true)
      ctx.assert.equal(asRecord(trace['observedResponse'])['token'], '[REDACTED]')
      const timings = asMap(getFn(mod, 'buildFlowStepTimingsMap')(trace, ['k1', 'k2']))
      ctx.assert.equal(asRecord(timings.get('k2'))['durationMs'], 45)
      const json = asString(getFn(mod, 'serializeGoldenTraceJson')(trace))
      const parsed = asRecord(getFn(mod, 'parseGoldenTraceJson')(json))
      ctx.assert.equal(parsed['ok'], true)
      ctx.assert.equal(asRecord(parsed['trace'])['omwObjectName'], 'ORCH_WITNESS')
    },
    async negativeControl(ctx) {
      const mod = await ctx.importPackage('@tamesystems/jde-orchestrator')
      const doc = getFn(mod, 'parseOrchestrationMetadata')(
        sampleOrchSnapshot(),
        sampleParseOptions(),
      )
      const invalidSim = asRecord(
        getFn(mod, 'validateAndSimulateContract')(
          doc,
          { quantity: 'not-a-number' },
          {},
          (/** @type {unknown} */ step) => asString(asRecord(step)['id']),
        ),
      )
      ctx.assert.equal(invalidSim['valid'], false)
      ctx.assert.ok(asArray(invalidSim['issues']).some((i) => asRecord(i)['severity'] === 'error'))
      ctx.assert.throws(() => getFn(mod, 'sanitizeTracePayload')(null), TypeError)
      ctx.assert.throws(
        () =>
          getFn(mod, 'captureGoldenTrace')(doc, { itemNumber: '1001' }, { provenance: 'recorded' }),
        /observedResponse/,
      )
      const synthetic = getFn(mod, 'captureGoldenTrace')(
        doc,
        { itemNumber: '1001' },
        { provenance: 'synthetic', capturedAt: '2026-12-23T00:00:00.000Z' },
      )
      ctx.assert.equal(getFn(mod, 'isRecordedGoldenTrace')(synthetic), false)
      ctx.assert.throws(() => getFn(mod, 'buildFlowStepTimingsMap')(synthetic, ['only-one']))
      const badParse = asRecord(getFn(mod, 'parseGoldenTraceJson')('{broken-json'))
      ctx.assert.equal(badParse['ok'], false)
    },
  })
}

/**
 * @param {DefineWitness} definePackageWitness
 * @returns {WitnessDef}
 */
function envCompareWitness(definePackageWitness) {
  return definePackageWitness({
    id: 'jde-orchestrator-env-compare',
    symbols: [
      '@tamesystems/jde-orchestrator#compareUdoSnapshotPair',
      '@tamesystems/jde-orchestrator#compareEnvironmentClosure',
    ],
    async positive(ctx) {
      const mod = await ctx.importPackage('@tamesystems/jde-orchestrator')
      const srcOrch = {
        omwObjectName: 'ORCH_PROMO',
        name: 'ORCH_PROMO',
        udoType: 'ORCH',
        lifecycle: 'shared',
        metaData: { name: 'ORCH_PROMO', description: 'v2', steps: [] },
      }
      const tgtOrch = {
        omwObjectName: 'ORCH_PROMO',
        name: 'ORCH_PROMO',
        udoType: 'ORCH',
        lifecycle: 'shared',
        metaData: { name: 'ORCH_PROMO', description: 'v1', steps: [] },
      }
      const pair = asRecord(getFn(mod, 'compareUdoSnapshotPair')(srcOrch, tgtOrch, 'PY920'))
      ctx.assert.equal(asRecord(pair['entry'])['status'], 'modified')
      ctx.assert.equal(asArray(pair['hazards']).length, 0)
      const srcDep = {
        omwObjectName: 'DR_DEP',
        name: 'DR_DEP',
        udoType: 'SREQ',
        lifecycle: 'shared',
        metaData: { name: 'DR_DEP', targetName: 'F0101' },
      }
      const sourceClient = createFakeEnvSource(
        'JDV920',
        new Map([
          ['ORCH:ORCH_PROMO', srcOrch],
          ['SREQ:DR_DEP', srcDep],
        ]),
        new Map([
          [
            'ORCH:ORCH_PROMO',
            [{ direction: 'uses', omwObjectName: 'DR_DEP', name: 'DR_DEP', udoType: 'SREQ' }],
          ],
        ]),
      )
      const targetClient = createFakeEnvSource(
        'PY920',
        new Map([['ORCH:ORCH_PROMO', tgtOrch]]),
        new Map(),
      )
      const report = asRecord(
        await getAsyncFn(
          mod,
          'compareEnvironmentClosure',
        )({
          sourceClient,
          targetClient,
          rootUdoType: 'ORCH',
          rootOmwObjectName: 'ORCH_PROMO',
          generatedAt: '2026-12-23T00:00:00.000Z',
        }),
      )
      ctx.assert.equal(report['truncated'], false)
      ctx.assert.deepEqual(report['truncationNotices'], [])
      ctx.assert.equal(report['readyToPromote'], true)
      ctx.assert.equal(asArray(report['entries']).length, 2)
      const manifest = asRecord(report['manifest'])
      ctx.assert.equal(manifest['totalObjects'], 2)
      ctx.assert.ok(asRecord(manifest['rollbackSnapshots'])['ORCH:ORCH_PROMO'])
    },
    async negativeControl(ctx) {
      const mod = await ctx.importPackage('@tamesystems/jde-orchestrator')
      const dvHardcoded = {
        omwObjectName: 'ORCH_LEAK',
        name: 'ORCH_LEAK',
        udoType: 'ORCH',
        lifecycle: 'personal',
        metaData: { name: 'ORCH_LEAK', endpoint: 'http://dv920.internal/jderest' },
      }
      const hazardPair = asRecord(
        getFn(mod, 'compareUdoSnapshotPair')(dvHardcoded, undefined, 'PD920'),
      )
      ctx.assert.ok(
        asArray(hazardPair['hazards']).some((h) => asRecord(h)['code'] === 'ENV_HARDCODED_DV_REF'),
      )
      ctx.assert.throws(
        () =>
          getFn(mod, 'compareUdoSnapshotPair')(
            dvHardcoded,
            { ...dvHardcoded, omwObjectName: 'OTHER_ORCH' },
            'PY920',
          ),
        TypeError,
      )
      const failingClient = {
        environment: 'JDV920',
        async getSingleUdo() {
          throw new Error('AIS unreachable')
        },
        async getDependencies() {
          return []
        },
      }
      await ctx.assert.rejects(
        () =>
          getAsyncFn(
            mod,
            'compareEnvironmentClosure',
          )({
            sourceClient: failingClient,
            targetClient: failingClient,
            rootUdoType: 'ORCH',
            rootOmwObjectName: 'ORCH_LEAK',
            maxDepth: -1,
          }),
        RangeError,
      )
      const failedReport = asRecord(
        await getAsyncFn(
          mod,
          'compareEnvironmentClosure',
        )({
          sourceClient: failingClient,
          targetClient: failingClient,
          rootUdoType: 'ORCH',
          rootOmwObjectName: 'ORCH_LEAK',
        }),
      )
      ctx.assert.equal(failedReport['readyToPromote'], false)
      ctx.assert.ok(
        asArray(failedReport['hazards']).some((h) => asRecord(h)['code'] === 'ENV_READ_FAILED'),
      )
    },
  })
}

/** @returns {Record<string, unknown>} */
function sampleCallerRegistry() {
  const provenance = {
    repo: 'witness-apps',
    file: 'src/orders.ts',
    line: 7,
    commit: 'abcdef0',
    capturedAt: '2026-12-23T00:00:00Z',
    extractor: 'witness',
  }
  /**
   * @param {string} id
   * @param {string} path
   */
  const caller = (id, path) => ({
    id,
    app: id,
    action: 'run',
    endpoint: { path, serviceVersion: 'v3' },
    effect: 'read',
    provenance,
  })
  return {
    schemaVersion: 1,
    registryId: 'witness',
    generatedAt: '2026-12-23T00:00:00Z',
    callers: [
      caller('app-a', '/jderest/v3/orchestrator/ORCH_WITNESS'),
      caller('app-b', '/api/witness'),
      caller('app-c', '/jderest/v3/orchestrator/ORCH_GONE'),
    ],
    aliases: [
      { alias: '/api/witness', target: 'ORCH_WITNESS', aliasKind: 'reverse-proxy', provenance },
    ],
  }
}

/**
 * @param {string} callerId
 * @param {string} path
 * @param {unknown} payload
 */
function sampleContractSet(callerId, path, payload) {
  return {
    callerId,
    contracts: [{ id: 'success', fields: [{ path, required: true, type: 'string' }] }],
    fixtureSets: [{ id: 'candidate', fixtures: [{ id: 'one', contractId: 'success', payload }] }],
  }
}

/**
 * @param {DefineWitness} definePackageWitness
 * @returns {WitnessDef}
 */
function callerImpactWitness(definePackageWitness) {
  const catalog = [{ omwObjectName: 'ORCH_WITNESS', name: 'ORCH_WITNESS' }]
  return definePackageWitness({
    id: 'jde-orchestrator-caller-impact',
    symbols: [
      '@tamesystems/jde-orchestrator#parseCallerRegistry',
      '@tamesystems/jde-orchestrator#resolveCallerMappings',
      '@tamesystems/jde-orchestrator#validateCallerContracts',
      '@tamesystems/jde-orchestrator#evaluateCallerImpact',
    ],
    async positive(ctx) {
      const mod = await ctx.importPackage('@tamesystems/jde-orchestrator')
      const parsed = asRecord(getFn(mod, 'parseCallerRegistry')(sampleCallerRegistry()))
      ctx.assert.equal(parsed['ok'], true)
      const registry = parsed['registry']
      const mappings = asArray(getFn(mod, 'resolveCallerMappings')(registry, catalog))
      ctx.assert.deepEqual(
        mappings.map((mapping) => asRecord(mapping)['kind']),
        ['exact', 'alias', 'unresolved'],
      )
      const payload = { resultCode: 'OK', rows: [{ id: '1' }] }
      const contractSets = [
        sampleContractSet('app-a', 'resultCode', payload),
        sampleContractSet('app-b', 'rows.*.id', payload),
      ]
      const reports = asArray(getFn(mod, 'validateCallerContracts')(contractSets))
      ctx.assert.deepEqual(
        reports.map((report) => asRecord(report)['status']),
        ['pass', 'pass'],
      )
      const parse = getFn(mod, 'parseOrchestrationMetadata')
      const before = parse(sampleOrchSnapshot(), sampleParseOptions())
      const after = parse({ ...sampleOrchSnapshot(), outputs: [] }, sampleParseOptions())
      const impact = asRecord(
        getFn(mod, 'evaluateCallerImpact')({ before, after, registry, catalog, contractSets }),
      )
      ctx.assert.deepEqual(
        asArray(impact['callers']).map((caller) => asRecord(caller)['status']),
        ['affected', 'unaffected', 'unknown'],
      )
    },
    async negativeControl(ctx) {
      const mod = await ctx.importPackage('@tamesystems/jde-orchestrator')
      const raw = sampleCallerRegistry()
      const bad = asRecord(getFn(mod, 'parseCallerRegistry')({ ...raw, schemaVersion: 2 }))
      ctx.assert.equal(bad['ok'], false)
      const registry = asRecord(getFn(mod, 'parseCallerRegistry')(raw))['registry']
      const unmapped = asArray(getFn(mod, 'resolveCallerMappings')(registry, []))
      ctx.assert.ok(unmapped.every((mapping) => asRecord(mapping)['kind'] === 'unresolved'))
      const broken = sampleContractSet('app-b', 'rows.*.id', { rows: [{ id: '1' }, {}] })
      const [report] = asArray(getFn(mod, 'validateCallerContracts')([broken]))
      const [failure] = asArray(asRecord(report)['failures'])
      ctx.assert.equal(asRecord(failure)['path'], 'rows.1.id')
      ctx.assert.throws(
        () =>
          getFn(mod, 'validateCallerContracts')([sampleContractSet('app-a', '__proto__.x', {})]),
        TypeError,
      )
      const same = getFn(mod, 'parseOrchestrationMetadata')(
        sampleOrchSnapshot(),
        sampleParseOptions(),
      )
      const input = { before: same, after: same, registry, catalog, contractSets: [broken] }
      const impact = asRecord(getFn(mod, 'evaluateCallerImpact')(input))
      ctx.assert.deepEqual(
        asArray(impact['callers']).map((caller) => asRecord(caller)['status']),
        ['unaffected', 'breaking', 'unknown'],
      )
      ctx.assert.throws(
        () =>
          getFn(
            mod,
            'evaluateCallerImpact',
          )({
            ...input,
            contractSets: [sampleContractSet('app-x', 'resultCode', {})],
          }),
        TypeError,
      )
    },
  })
}

/**
 * @param {DefineWitness} definePackageWitness
 * @returns {WitnessDef}
 */
function studioRoutesAndGuardsWitness(definePackageWitness) {
  return definePackageWitness({
    id: 'jde-orchestrator-studio-routes-and-guards',
    symbols: [
      '@tamesystems/jde-orchestrator/studio#STUDIO_AUTH_DEVICE',
      '@tamesystems/jde-orchestrator/studio#STUDIO_CANONICAL_ROUTES',
      '@tamesystems/jde-orchestrator/studio#STUDIO_READ_ROUTE_PREFIXES',
      '@tamesystems/jde-orchestrator/studio#STUDIO_GATEWAY_READ_ROUTE_PREFIXES',
      '@tamesystems/jde-orchestrator/studio#STUDIO_WRITE_ROUTE_PREFIXES',
      '@tamesystems/jde-orchestrator/studio#STUDIO_GATEWAY_WRITE_ROUTE_PREFIXES',
      '@tamesystems/jde-orchestrator/studio#STUDIO_EXECUTE_ROUTE_PREFIXES',
      '@tamesystems/jde-orchestrator/studio#classifyStudioRoute',
      '@tamesystems/jde-orchestrator/studio#isAllowedStudioReadPath',
      '@tamesystems/jde-orchestrator/studio#isAllowedStudioWritePath',
      '@tamesystems/jde-orchestrator/studio#isAllowedStudioExecutePath',
      '@tamesystems/jde-orchestrator/studio#isLiveExecutionAllowedEnvironment',
      '@tamesystems/jde-orchestrator/studio#isWriteAllowedEnvironment',
      '@tamesystems/jde-orchestrator/studio#buildJasLaunchUrl',
      '@tamesystems/jde-orchestrator/studio#assertOutgoingMetaDataSafe',
      '@tamesystems/jde-orchestrator/studio#StudioConflictError',
    ],
    async positive(ctx) {
      const studio = await ctx.importPackage('@tamesystems/jde-orchestrator/studio')
      const root = await ctx.importPackage('@tamesystems/jde-orchestrator')
      ctx.assert.equal(studio['STUDIO_AUTH_DEVICE'], 'JDE__Studio')
      ctx.assert.ok(asArray(studio['STUDIO_CANONICAL_ROUTES']).length > 20)
      ctx.assert.ok(
        asArray(studio['STUDIO_READ_ROUTE_PREFIXES']).includes('/jderest/studio/getStudioVersion'),
      )
      ctx.assert.ok(
        asArray(studio['STUDIO_GATEWAY_READ_ROUTE_PREFIXES']).includes('/jderest/studio/login'),
      )
      ctx.assert.ok(
        asArray(studio['STUDIO_WRITE_ROUTE_PREFIXES']).includes('/jderest/studio/udo/save/'),
      )
      ctx.assert.ok(
        asArray(studio['STUDIO_GATEWAY_WRITE_ROUTE_PREFIXES']).includes(
          '/jderest/studio/udo/save/',
        ),
      )
      ctx.assert.ok(
        asArray(studio['STUDIO_EXECUTE_ROUTE_PREFIXES']).includes(
          '/jderest/studio/client/orchestrator/',
        ),
      )
      const classify = getFn(studio, 'classifyStudioRoute')
      ctx.assert.equal(
        asRecord(classify('/jderest/studio/getStudioVersion', 'POST'))['kind'],
        'read',
      )
      ctx.assert.equal(asRecord(classify('/jderest/studio/udo/save/ORCH', 'POST'))['kind'], 'write')
      ctx.assert.equal(
        asRecord(classify('/jderest/studio/client/orchestrator/ORCH_1', 'POST'))['kind'],
        'execute',
      )
      ctx.assert.equal(
        getFn(studio, 'isAllowedStudioReadPath')('/jderest/studio/udo/getSingle/ORCH/A'),
        true,
      )
      ctx.assert.equal(
        getFn(studio, 'isAllowedStudioWritePath')('/jderest/studio/udo/save/ORCH'),
        true,
      )
      ctx.assert.equal(
        getFn(studio, 'isAllowedStudioExecutePath')('/jderest/studio/client/orchestrator/ORCH_1'),
        true,
      )
      ctx.assert.equal(getFn(studio, 'isWriteAllowedEnvironment')('JDV920'), true)
      ctx.assert.equal(
        getFn(studio, 'isWriteAllowedEnvironment')('JPD920', { allowNonDevEnvironments: true }),
        true,
      )
      const canLive = getFn(studio, 'isLiveExecutionAllowedEnvironment')
      ctx.assert.equal(canLive('JDV920'), true)
      ctx.assert.equal(canLive('JPD920', { allowNonDevEnvironments: true }), false)
      ctx.assert.equal(canLive('JPD920', { allowLiveExecutionEnvironments: ['JPD920'] }), true)
      ctx.assert.equal(
        getFn(studio, 'buildJasLaunchUrl')('https://e1.example.com/jde', 'monitor'),
        'https://e1.example.com/jde/ShortcutLauncher?OID=P980060X_W980060XB',
      )
      getFn(studio, 'assertOutgoingMetaDataSafe')(
        'CONNECTIONS',
        { name: 'CONN_1', password: '********' },
        { name: 'CONN_1', password: '********' },
      )
      const doc = getFn(root, 'parseOrchestrationMetadata')(
        sampleOrchSnapshot(),
        sampleParseOptions(),
      )
      const ConflictCtor = getCtor(studio, 'StudioConflictError')
      const conflict = asRecord(
        new ConflictCtor({
          omwObjectName: 'ORCH_WITNESS',
          expectedFingerprint: 'fp-old',
          actualFingerprint: 'fp-new',
          serverDoc: doc,
        }),
      )
      ctx.assert.equal(conflict['name'], 'StudioConflictError')
      ctx.assert.equal(conflict['expectedFingerprint'], 'fp-old')
      ctx.assert.equal(conflict['actualFingerprint'], 'fp-new')
      ctx.assert.equal(asRecord(conflict['serverDoc'])['omwObjectName'], 'ORCH_WITNESS')
    },
    async negativeControl(ctx) {
      const studio = await ctx.importPackage('@tamesystems/jde-orchestrator/studio')
      const classify = getFn(studio, 'classifyStudioRoute')
      ctx.assert.equal(classify('/jderest/studio/studioFormService', 'POST'), undefined)
      ctx.assert.equal(classify('/jderest/studio/udo/../save/ORCH', 'POST'), undefined)
      ctx.assert.equal(classify('/jderest/v3/open-api-catalog3', 'POST'), undefined)
      ctx.assert.equal(
        getFn(studio, 'isAllowedStudioReadPath')('/jderest/studio/udo/save/ORCH'),
        false,
      )
      ctx.assert.equal(
        getFn(studio, 'isAllowedStudioReadPath')('/jderest/studio/getStudioVersion?x=1'),
        false,
      )
      ctx.assert.equal(
        getFn(studio, 'isAllowedStudioWritePath')('/jderest/studio/getStudioVersion'),
        false,
      )
      ctx.assert.equal(
        getFn(studio, 'isAllowedStudioExecutePath')('/jderest/studio/udo/save/ORCH'),
        false,
      )
      ctx.assert.equal(getFn(studio, 'isWriteAllowedEnvironment')('JPD920'), false)
      ctx.assert.equal(getFn(studio, 'isWriteAllowedEnvironment')(''), false)
      ctx.assert.equal(
        getFn(studio, 'buildJasLaunchUrl')('javascript:alert(1)', 'e1Home'),
        undefined,
      )
      ctx.assert.throws(
        () =>
          getFn(studio, 'assertOutgoingMetaDataSafe')('ORCH', { secret: 'Hidden by the server' }),
        /masked-secret UI placeholder/,
      )
      ctx.assert.throws(
        () => getFn(studio, 'assertOutgoingMetaDataSafe')('CONNECTIONS', { password: '********' }),
        /does not match the server baseline/,
      )
    },
  })
}

/** Every runtime export of the read-only Studio entrypoint. */
const STUDIO_READ_NAMES = [
  'AisAuthError',
  'AisSessionExpiredError',
  'buildJasLaunchUrl',
  'classifyStudioReadError',
  'classifyStudioRoute',
  'createStudioReadClient',
  'isAllowedStudioReadPath',
  'parseOpenApiCatalog3',
  'parseStudioDependencies',
  'parseStudioDependenciesWithCoverage',
  'parseStudioSchedulerData',
  'parseStudioTreeList',
  'parseStudioTreeListWithCoverage',
  'probeStudioGatewayStatus',
  'readStudioComponentTree',
  'readStudioDependencies',
  'STUDIO_AUTH_DEVICE',
  'STUDIO_CANONICAL_ROUTES',
  'STUDIO_GATEWAY_READ_ROUTE_PREFIXES',
  'STUDIO_READ_ROUTE_PREFIXES',
]

/**
 * @param {DefineWitness} definePackageWitness
 * @returns {WitnessDef}
 */
function studioReadEntryWitness(definePackageWitness) {
  const spec = '@tamesystems/jde-orchestrator/studio/read'
  return definePackageWitness({
    id: 'jde-orchestrator-studio-read-entry',
    symbols: STUDIO_READ_NAMES.map((name) => `${spec}#${name}`),
    async positive(ctx) {
      const read = await ctx.importPackage(spec)
      const studio = await ctx.importPackage('@tamesystems/jde-orchestrator/studio')
      ctx.assert.deepEqual(Object.keys(read).sort(), [...STUDIO_READ_NAMES].sort())
      for (const name of STUDIO_READ_NAMES) {
        ctx.assert.equal(read[name], studio[name])
      }
      registerStudioReadRoutes(ctx.server, { name: 'ORCH_WITNESS', description: '', metaData: {} })
      let observations = 0
      const session = sampleStudioSession(ctx.server.baseUrl)
      const options = { session, allowInsecureHttp: true }
      const strictIdentity = {
        environment: 'jdv920',
        role: '*ALL',
        async observe() {
          observations += 1
          return { environment: 'JDV920', role: '*all' }
        },
      }
      const create = getFn(read, 'createStudioReadClient')
      for (const client of [create(options), create({ ...options, strictIdentity })]) {
        const version = await getAsyncFn(asRecord(client), 'getStudioVersion')()
        ctx.assert.equal(asRecord(version)['version'], '9.2.8.0')
      }
      ctx.assert.equal(observations, 1)
      ctx.assert.equal(ctx.server.requests().length, 2)
      ctx.assert.equal(ctx.server.unexpectedRequests().length, 0)
    },
    async negativeControl(ctx) {
      const read = await ctx.importPackage(spec)
      const studio = await ctx.importPackage('@tamesystems/jde-orchestrator/studio')
      for (const name of [
        'createStudioWriteClient',
        'createOfflineStudioWriteClient',
        'isAllowedStudioWritePath',
        'isAllowedStudioExecutePath',
        'isWriteAllowedEnvironment',
        'isLiveExecutionAllowedEnvironment',
        'assertOutgoingMetaDataSafe',
        'reconcileAmbiguousStudioWrite',
        'STUDIO_WRITE_ROUTE_PREFIXES',
        'STUDIO_GATEWAY_WRITE_ROUTE_PREFIXES',
        'STUDIO_EXECUTE_ROUTE_PREFIXES',
        'StudioConflictError',
      ]) {
        ctx.assert.ok(name in studio, name)
        ctx.assert.equal(name in read, false, name)
      }
      const create = getFn(read, 'createStudioReadClient')
      const session = sampleStudioSession(ctx.server.baseUrl)
      const AuthErrorCtor = getCtor(read, 'AisAuthError')
      /** @param {string} code @returns {(err: unknown) => boolean} */
      const refusedWith = (code) => (err) =>
        err instanceof AuthErrorCtor &&
        asRecord(err)['code'] === code &&
        asRecord(err)['dispatch'] === 'not-sent'
      const client = create({
        session,
        allowInsecureHttp: true,
        strictIdentity: {
          environment: 'JDV920',
          observe: async () => ({ environment: 'JPD920' }),
        },
      })
      await ctx.assert.rejects(
        () => getAsyncFn(asRecord(client), 'getStudioVersion')(),
        refusedWith('protocol'),
      )
      ctx.assert.equal(ctx.server.requests().length, 0)
      ctx.assert.throws(
        () =>
          create({ session, allowInsecureHttp: true, strictIdentity: { environment: 'JDV920' } }),
        refusedWith('configuration'),
      )
    },
  })
}

/**
 * @param {DefineWitness} definePackageWitness
 * @returns {WitnessDef}
 */
function studioParsersWitness(definePackageWitness) {
  return definePackageWitness({
    id: 'jde-orchestrator-studio-parsers',
    symbols: [
      '@tamesystems/jde-orchestrator/studio#parseOpenApiCatalog3',
      '@tamesystems/jde-orchestrator/studio#classifyStudioReadError',
      '@tamesystems/jde-orchestrator/studio#parseStudioTreeListWithCoverage',
      '@tamesystems/jde-orchestrator/studio#parseStudioDependenciesWithCoverage',
      '@tamesystems/jde-orchestrator/studio#parseStudioDependencies',
      '@tamesystems/jde-orchestrator/studio#parseStudioSchedulerData',
      '@tamesystems/jde-orchestrator/studio#parseStudioTreeList',
    ],
    async positive(ctx) {
      const studio = await ctx.importPackage('@tamesystems/jde-orchestrator/studio')
      const ops = asArray(
        getFn(
          studio,
          'parseOpenApiCatalog3',
        )({
          paths: {
            '/jderest/v3/orchestrator/ORCH_A': {
              post: {
                summary: 'Run A',
                requestBody: {
                  content: { 'application/json': { schema: { properties: { p1: {} } } } },
                },
                responses: {
                  200: {
                    content: { 'application/json': { schema: { properties: { r1: {} } } } },
                  },
                },
              },
            },
          },
        }),
      )
      ctx.assert.equal(ops.length, 1)
      ctx.assert.deepEqual(asRecord(ops[0])['requestProperties'], ['p1'])
      ctx.assert.deepEqual(asRecord(ops[0])['responseProperties'], ['r1'])
      const deps = asArray(
        getFn(
          studio,
          'parseStudioDependencies',
        )({
          uses: [{ omwObjectName: 'DR_1', name: 'DR_1', udoType: 'SREQ' }],
          usedBy: [
            { omwObjectName: 'ORCH_PARENT', name: 'ORCH_PARENT', typeCode: 'ORCH', group: 4 },
          ],
        }),
      )
      ctx.assert.equal(deps.length, 2)
      const sched = asRecord(
        getFn(
          studio,
          'parseStudioSchedulerData',
        )({
          schedulerRunning: true,
          autoStartScheduler: false,
          scheduledServices: [{ jobName: 'J1', serviceName: 'ORCH_A', status: 'running' }],
        }),
      )
      ctx.assert.equal(sched['engineStatus'], 'running')
      ctx.assert.equal(asArray(sched['services']).length, 1)
      const tree = asArray(
        getFn(studio, 'parseStudioTreeList')(
          [
            {
              attr: { id: 'grp_shared', groupId: 'grp_shared', group: 'Shared' },
              children: [
                {
                  attr: { id: '4:ORCH_A', omwObjectName: 'ORCH_A', name: 'ORCH_A', prodCode: '55' },
                },
              ],
            },
          ],
          'orchestration',
        ),
      )
      ctx.assert.equal(tree.length, 1)
      ctx.assert.equal(asRecord(tree[0])['lifecycle'], 'shared')
      const catalog = asRecord(
        getFn(studio, 'parseStudioTreeListWithCoverage')([{ id: '4:A' }], 'orchestration'),
      )
      ctx.assert.equal(asRecord(catalog['coverage'])['status'], 'ok')
      ctx.assert.equal(asRecord(asArray(catalog['items'])[0])['omwObjectName'], 'A')
      const edges = asRecord(
        getFn(studio, 'parseStudioDependenciesWithCoverage')({ uses: [], usedBy: [] }),
      )
      ctx.assert.equal(asRecord(edges['coverage'])['status'], 'empty')
      const denied = asRecord(
        getFn(studio, 'classifyStudioReadError')({ status: 403 }, 'ORCH/A', 'live'),
      )
      ctx.assert.equal(denied['status'], 'denied')
    },
    async negativeControl(ctx) {
      const studio = await ctx.importPackage('@tamesystems/jde-orchestrator/studio')
      ctx.assert.throws(() =>
        getFn(studio, 'parseStudioSchedulerData')({ provenance: 'sample', scheduledServices: [] }),
      )
      ctx.assert.throws(() => getFn(studio, 'parseStudioSchedulerData')({ success: false }))
      ctx.assert.throws(() => getFn(studio, 'parseStudioSchedulerData')({}))
      ctx.assert.deepEqual(getFn(studio, 'parseOpenApiCatalog3')(null), [])
      ctx.assert.deepEqual(getFn(studio, 'parseStudioDependencies')('invalid'), [])
      const catalog = asRecord(
        getFn(studio, 'parseStudioTreeListWithCoverage')([null, { id: 'A' }], 'orchestration'),
      )
      ctx.assert.equal(asRecord(catalog['coverage'])['status'], 'malformed')
      ctx.assert.equal(asRecord(catalog['coverage'])['skippedCount'], 1)
      ctx.assert.equal(asArray(catalog['items']).length, 1)
      const edges = asRecord(getFn(studio, 'parseStudioDependenciesWithCoverage')({ unknown: [] }))
      ctx.assert.equal(asRecord(edges['coverage'])['status'], 'malformed')
      const other = asRecord(
        getFn(studio, 'classifyStudioReadError')(new Error('private'), 'ORCH/A', 'sample'),
      )
      ctx.assert.equal(other['status'], 'malformed')
      ctx.assert.ok(!asString(other['diagnostic']).includes('private'))
      ctx.assert.deepEqual(
        getFn(studio, 'parseStudioTreeList')({ not: 'an-array' }, 'orchestration'),
        [],
      )
    },
  })
}

/**
 * @param {DefineWitness} definePackageWitness
 * @returns {WitnessDef}
 */
function studioAuthErrorClassesWitness(definePackageWitness) {
  return definePackageWitness({
    id: 'jde-orchestrator-studio-auth-error-classes',
    symbols: [
      '@tamesystems/jde-orchestrator/studio#AisAuthError',
      '@tamesystems/jde-orchestrator/studio#AisSessionExpiredError',
    ],
    async positive(ctx) {
      const studio = await ctx.importPackage('@tamesystems/jde-orchestrator/studio')
      const AuthErrorCtor = getCtor(studio, 'AisAuthError')
      const ExpiredErrorCtor = getCtor(studio, 'AisSessionExpiredError')
      const authErr = new AuthErrorCtor('credentials', 'Denied', {
        dispatch: 'sent',
        status: 401,
      })
      ctx.assert.ok(authErr instanceof Error)
      ctx.assert.equal(asRecord(authErr)['code'], 'credentials')
      ctx.assert.equal(asRecord(authErr)['status'], 401)
      const expErr = new ExpiredErrorCtor('Session timed out', 444)
      ctx.assert.ok(expErr instanceof AuthErrorCtor)
      ctx.assert.equal(asRecord(expErr)['code'], 'expired')
      ctx.assert.equal(asRecord(expErr)['status'], 444)
    },
    async negativeControl(ctx) {
      const studio = await ctx.importPackage('@tamesystems/jde-orchestrator/studio')
      const AuthErrorCtor = getCtor(studio, 'AisAuthError')
      const ExpiredErrorCtor = getCtor(studio, 'AisSessionExpiredError')
      const plainErr = new Error('generic failure')
      ctx.assert.equal(plainErr instanceof AuthErrorCtor, false)
      ctx.assert.equal(plainErr instanceof ExpiredErrorCtor, false)
      const authErr = new AuthErrorCtor('network', 'Offline', { dispatch: 'not-sent' })
      ctx.assert.equal(authErr instanceof ExpiredErrorCtor, false)
    },
  })
}

/**
 * @param {WitnessCtx} ctx
 * @param {Record<string, unknown>} studio
 * @param {Record<string, unknown>} root
 */
async function exerciseStudioOnlineFlow(ctx, studio, root) {
  const gw = asRecord(
    await getAsyncFn(studio, 'probeStudioGatewayStatus')(`${ctx.server.baseUrl}/api/studio`),
  )
  ctx.assert.equal(gw['environment'], 'JDV920')
  ctx.assert.equal(gw['writesAllowed'], true)

  const readClient = asRecord(
    getFn(
      studio,
      'createStudioReadClient',
    )({
      session: sampleStudioSession(ctx.server.baseUrl),
      allowInsecureHttp: true,
    }),
  )
  ctx.assert.equal(
    asRecord(await getAsyncFn(readClient, 'getStudioVersion')())['version'],
    '9.2.8.0',
  )
  ctx.assert.equal(
    asRecord(await getAsyncFn(readClient, 'getActionSecurity')('ORCH'))['createAuthority'],
    true,
  )
  const catalog = asRecord(
    await getAsyncFn(studio, 'readStudioComponentTree')(readClient, 'orchestration'),
  )
  const edges = asRecord(
    await getAsyncFn(studio, 'readStudioDependencies')(readClient, 'ORCH', 'ORCH_WITNESS'),
  )
  for (const read of [catalog, edges]) {
    ctx.assert.equal(asRecord(read['coverage'])['status'], 'ok')
    ctx.assert.equal(asRecord(read['coverage'])['provenance'], 'live')
    ctx.assert.equal(asArray(read['items']).length, 1)
  }
  const single = asRecord(await getAsyncFn(readClient, 'getSingleUdo')('ORCH', 'ORCH_WITNESS'))
  ctx.assert.equal(
    asArray(await getAsyncFn(readClient, 'getDependencies')('ORCH', 'ORCH_WITNESS')).length,
    1,
  )
  ctx.assert.equal(
    asArray(await getAsyncFn(readClient, 'listComponentTree')('orchestration')).length,
    1,
  )
  ctx.assert.equal(asArray(await getAsyncFn(readClient, 'getOpenApiCatalog')()).length, 1)
  ctx.assert.equal(
    asArray(asRecord(await getAsyncFn(readClient, 'getSchedulerData')())['services']).length,
    1,
  )

  const doc = asRecord(
    getFn(root, 'parseOrchestrationMetadata')(single['metaData'], {
      omwObjectName: single['omwObjectName'],
      name: single['name'],
      description: single['description'],
      productCode: single['productCode'],
      lifecycle: single['lifecycle'],
    }),
  )
  const editedDoc = { ...doc, description: 'Saved through packed write client' }
  const reconcile = getAsyncFn(studio, 'reconcileAmbiguousStudioWrite')
  ctx.assert.equal(
    asRecord(await reconcile(readClient, 'ORCH', 'ORCH_WITNESS', editedDoc))['status'],
    'not_committed',
  )

  const writeClient = asRecord(
    getFn(
      studio,
      'createStudioWriteClient',
    )({
      session: sampleStudioSession(ctx.server.baseUrl),
      readClient,
      allowInsecureHttp: true,
    }),
  )
  ctx.assert.equal(writeClient['canWriteInEnvironment'], true)
  const saved = asRecord(await getAsyncFn(writeClient, 'saveUdo')('ORCH', editedDoc))
  ctx.assert.equal(saved['omwObjectName'], 'ORCH_WITNESS')
  ctx.assert.equal(
    asRecord(await reconcile(readClient, 'ORCH', 'ORCH_WITNESS', editedDoc))['status'],
    'committed',
  )
  return doc
}

/**
 * @param {WitnessCtx} ctx
 * @param {Record<string,unknown>} studio
 */
async function checkDeniedReads(ctx, studio) {
  const restricted = {
    mode: 'live',
    async listComponentTree() {
      throw new Error('HTTP 403')
    },
    async getDependencies() {
      throw new Error('HTTP 401')
    },
  }
  const catalog = asRecord(
    await getAsyncFn(studio, 'readStudioComponentTree')(restricted, 'orchestration'),
  )
  const edges = asRecord(
    await getAsyncFn(studio, 'readStudioDependencies')(restricted, 'ORCH', 'A'),
  )
  for (const read of [catalog, edges]) {
    ctx.assert.equal(asRecord(read['coverage'])['status'], 'denied')
    ctx.assert.deepEqual(read['items'], [])
  }
}

/**
 * @param {WitnessCtx} ctx
 * @param {Record<string,unknown>} studio
 * @param {Record<string,unknown>} testing
 * @param {unknown} doc
 */
async function assertStudioContractAndOfflineWitness(ctx, studio, testing, doc) {
  const contractClient = getFn(
    studio,
    'createStudioReadClient',
  )({
    session: sampleStudioSession(ctx.server.baseUrl),
    allowInsecureHttp: true,
  })
  const contractReport = asRecord(
    await getAsyncFn(
      testing,
      'runStudioContractSuite',
    )({
      readClient: contractClient,
      maxSampleOrchs: 1,
    }),
  )
  ctx.assert.equal(contractReport['passed'], true)
  const offline = asRecord(getFn(studio, 'createOfflineStudioWriteClient')('SANDBOX'))
  const offSave = asRecord(await getAsyncFn(offline, 'saveUdo')('ORCH', doc))
  ctx.assert.equal(offSave['omwObjectName'], 'ORCH_WITNESS')
  const note = asRecord(await getAsyncFn(offline, 'updateNote')('ORCH', 'ORCH_WITNESS', 'Note'))
  ctx.assert.equal(asArray(await getAsyncFn(offline, 'getNotes')('ORCH', 'ORCH_WITNESS')).length, 1)
  await getAsyncFn(offline, 'deleteNote')('ORCH', 'ORCH_WITNESS', {
    noteSequence: note['noteSequence'],
  })
  ctx.assert.equal(asArray(await getAsyncFn(offline, 'getNotes')('ORCH', 'ORCH_WITNESS')).length, 0)
}

/**
 * @param {DefineWitness} definePackageWitness
 * @returns {WitnessDef}
 */
function studioClientsAndReconcileWitness(definePackageWitness) {
  return definePackageWitness({
    id: 'jde-orchestrator-studio-clients-and-reconcile',
    symbols: [
      '@tamesystems/jde-orchestrator/studio#probeStudioGatewayStatus',
      '@tamesystems/jde-orchestrator/studio#createStudioReadClient',
      '@tamesystems/jde-orchestrator/studio#readStudioComponentTree',
      '@tamesystems/jde-orchestrator/studio#readStudioDependencies',
      '@tamesystems/jde-orchestrator/studio#createStudioWriteClient',
      '@tamesystems/jde-orchestrator/studio#createOfflineStudioWriteClient',
      '@tamesystems/jde-orchestrator/studio#reconcileAmbiguousStudioWrite',
      '@tamesystems/jde-orchestrator/testing#runStudioContractSuite',
    ],
    async positive(ctx) {
      const studio = await ctx.importPackage('@tamesystems/jde-orchestrator/studio')
      const testing = await ctx.importPackage('@tamesystems/jde-orchestrator/testing')
      const root = await ctx.importPackage('@tamesystems/jde-orchestrator')
      const state = {
        name: 'ORCH_WITNESS',
        description: 'Packed tarball witness orchestration',
        metaData: sampleOrchSnapshot(),
      }
      registerStudioReadRoutes(ctx.server, state)
      registerStudioCatalogAndWriteRoutes(ctx.server, state)

      const doc = await exerciseStudioOnlineFlow(ctx, studio, root)
      await assertStudioContractAndOfflineWitness(ctx, studio, testing, doc)
      ctx.assert.equal(ctx.server.unexpectedRequests().length, 0)
    },
    async negativeControl(ctx) {
      const studio = await ctx.importPackage('@tamesystems/jde-orchestrator/studio')
      const root = await ctx.importPackage('@tamesystems/jde-orchestrator')
      await checkDeniedReads(ctx, studio)
      ctx.server.route('GET', '/api/unconfigured/__status', () => ({
        status: 200,
        body: { configured: false },
      }))
      ctx.assert.equal(
        await getAsyncFn(
          studio,
          'probeStudioGatewayStatus',
        )(`${ctx.server.baseUrl}/api/unconfigured`),
        undefined,
      )

      const readClient = asRecord(
        getFn(
          studio,
          'createStudioReadClient',
        )({
          session: sampleStudioSession(ctx.server.baseUrl),
          allowInsecureHttp: true,
        }),
      )
      await ctx.assert.rejects(
        () =>
          getAsyncFn(readClient, 'requestReadJson')('POST', '/jderest/studio/udo/save/ORCH', {}),
        /non-allowlisted/,
      )

      const doc = getFn(root, 'parseOrchestrationMetadata')(
        sampleOrchSnapshot(),
        sampleParseOptions(),
      )
      const prodWriteClient = asRecord(
        getFn(
          studio,
          'createStudioWriteClient',
        )({
          session: sampleStudioSession(ctx.server.baseUrl, 'JPD920'),
          readClient,
          allowInsecureHttp: true,
        }),
      )
      ctx.assert.equal(prodWriteClient['canWriteInEnvironment'], false)
      await ctx.assert.rejects(() => getAsyncFn(prodWriteClient, 'saveUdo')('ORCH', doc), /blocked/)

      ctx.server.route(
        'POST',
        '/jderest/studio/udo/getActionSecurity/',
        () => ({
          status: 200,
          body: {
            udoType: 'ORCH',
            objectTypeEnabled: true,
            createAuthority: true,
            reserveAuthority: true,
            publishAuthority: true,
          },
        }),
        { prefix: true },
      )
      ctx.server.route('POST', '/jderest/studio/udo/getSingle/ORCH/ORCH_WITNESS', () => ({
        status: 200,
        body: {
          omwObjectName: 'ORCH_WITNESS',
          name: 'ORCH_WITNESS',
          description: 'Changed remotely',
          udoType: 'ORCH',
          productCode: '55',
          group: '0',
          metaData: JSON.stringify({ ...sampleOrchSnapshot(), remoteChange: true }),
        },
      }))
      const ConflictCtor = getCtor(studio, 'StudioConflictError')
      const devWriteClient = asRecord(
        getFn(
          studio,
          'createStudioWriteClient',
        )({
          session: sampleStudioSession(ctx.server.baseUrl, 'JDV920'),
          readClient,
          allowInsecureHttp: true,
        }),
      )
      await ctx.assert.rejects(
        () => getAsyncFn(devWriteClient, 'saveUdo')('ORCH', doc),
        (err) => err instanceof ConflictCtor,
      )

      const unreachable = asRecord(
        await getAsyncFn(studio, 'reconcileAmbiguousStudioWrite')(
          {
            async getSingleUdo() {
              throw new Error('socket closed')
            },
          },
          'ORCH',
          'ORCH_WITNESS',
          doc,
        ),
      )
      ctx.assert.equal(unreachable['status'], 'unreachable')

      const offline = asRecord(getFn(studio, 'createOfflineStudioWriteClient')('SANDBOX'))
      await ctx.assert.rejects(
        () => getAsyncFn(offline, 'exportUdoZip')(['ORCH_WITNESS'], true),
        /unavailable/,
      )
      ctx.assert.equal(ctx.server.unexpectedRequests().length, 0)
    },
  })
}

/**
 * @param {DefineWitness} definePackageWitness
 * @returns {WitnessDef}
 */
function analyzeGraphAndScenariosWitness(definePackageWitness) {
  return definePackageWitness({
    id: 'jde-orchestrator-analyze-graph-and-scenarios',
    symbols: [
      '@tamesystems/jde-orchestrator/analyze#SCENARIO_DISPLAY_CAP',
      '@tamesystems/jde-orchestrator/analyze#composeScenarioPairs',
      '@tamesystems/jde-orchestrator/analyze#sumScenarioPairs',
      '@tamesystems/jde-orchestrator/analyze#countScenarioPairs',
      '@tamesystems/jde-orchestrator/analyze#formatScenarioTotal',
      '@tamesystems/jde-orchestrator/analyze#orchestrationToStatelyGraph',
      '@tamesystems/jde-orchestrator/analyze#compileOrchestrationToXStateConfig',
      '@tamesystems/jde-orchestrator/analyze#compileOrchestrationToXStateMachine',
      '@tamesystems/jde-orchestrator/analyze#analyzeOrchestrationGraph',
      '@tamesystems/jde-orchestrator/analyze#analyzeDependencyGraph',
      '@tamesystems/jde-orchestrator/analyze#diffOrchestrationGraphs',
    ],
    async positive(ctx) {
      const analyze = await ctx.importPackage('@tamesystems/jde-orchestrator/analyze')
      const root = await ctx.importPackage('@tamesystems/jde-orchestrator')
      ctx.assert.equal(analyze['SCENARIO_DISPLAY_CAP'], 1000n)
      ctx.assert.deepEqual(
        getFn(analyze, 'composeScenarioPairs')(
          { successful: 2n, failed: 1n },
          { successful: 3n, failed: 1n },
        ),
        { successful: 6n, failed: 3n },
      )
      ctx.assert.deepEqual(
        getFn(analyze, 'sumScenarioPairs')(
          { successful: 1n, failed: 1n },
          { successful: 2n, failed: 0n },
        ),
        { successful: 3n, failed: 1n },
      )
      ctx.assert.equal(getFn(analyze, 'formatScenarioTotal')(1500n), '1,000+')
      ctx.assert.equal(getFn(analyze, 'formatScenarioTotal')(42n), '42')

      const doc = asRecord(
        getFn(root, 'parseOrchestrationMetadata')(sampleOrchSnapshot(), sampleParseOptions()),
      )
      const scenarioCount = asRecord(getFn(analyze, 'countScenarioPairs')(doc['steps']))
      ctx.assert.equal(scenarioCount['kind'], 'exact')
      ctx.assert.equal(scenarioCount['total'], 3n)

      const graph = asRecord(getFn(analyze, 'orchestrationToStatelyGraph')(doc))
      const nodes = asArray(graph['nodes'])
      ctx.assert.ok(nodes.some((n) => asRecord(n)['id'] === 'start'))
      ctx.assert.ok(nodes.some((n) => asRecord(n)['id'] === 'complete'))

      const xConfig = asRecord(getFn(analyze, 'compileOrchestrationToXStateConfig')(doc))
      ctx.assert.equal(asRecord(asRecord(xConfig['states'])['complete'])['type'], 'final')
      const machine = asRecord(getFn(analyze, 'compileOrchestrationToXStateMachine')(doc))
      ctx.assert.equal(machine['id'], xConfig['id'])

      const report = asRecord(getFn(analyze, 'analyzeOrchestrationGraph')(doc))
      ctx.assert.equal(report['isAcyclic'], true)
      ctx.assert.equal(report['cycleCount'], 0)
      ctx.assert.equal(asArray(report['executionScenarios']).length, 3)
      ctx.assert.ok(asString(report['mermaidFlowchart']).includes('flowchart'))
      ctx.assert.ok(asString(report['mermaidState']).includes('stateDiagram'))

      const depGraph = asRecord(
        getFn(analyze, 'analyzeDependencyGraph')('ORCH_WITNESS', 'Witness', [
          { direction: 'uses', omwObjectName: 'DR_F4101', name: 'DR_F4101', udoType: 'SREQ' },
        ]),
      )
      ctx.assert.equal(depGraph['isAcyclic'], true)
      ctx.assert.equal(asArray(depGraph['cycles']).length, 0)

      const doc2 = getFn(root, 'parseOrchestrationMetadata')(
        {
          ...sampleOrchSnapshot(),
          steps: [
            ...asArray(sampleOrchSnapshot()['steps']),
            { stepId: 99, name: 'FinalPause', type: 'Pause', transformations: [] },
          ],
        },
        sampleParseOptions(),
      )
      const graphDiff = asRecord(getFn(analyze, 'diffOrchestrationGraphs')(doc, doc2))
      ctx.assert.ok(asArray(graphDiff['addedNodeIds']).length > 0)
    },
    async negativeControl(ctx) {
      const analyze = await ctx.importPackage('@tamesystems/jde-orchestrator/analyze')
      const root = await ctx.importPackage('@tamesystems/jde-orchestrator')
      const loopDoc = asRecord(
        getFn(root, 'parseOrchestrationMetadata')(
          {
            name: 'ORCH_LOOP',
            steps: [
              {
                stepId: 1,
                name: 'LoopStep',
                type: 'ServiceRequest',
                subType: 'DATA_REQUEST',
                udoName: 'DR_LOOP',
                iterateOver: 'rows',
              },
            ],
          },
          { omwObjectName: 'ORCH_LOOP' },
        ),
      )
      ctx.assert.equal(
        asRecord(getFn(analyze, 'countScenarioPairs')(loopDoc['steps']))['kind'],
        'unmodelled-loop',
      )
      const loopReport = asRecord(getFn(analyze, 'analyzeOrchestrationGraph')(loopDoc))
      ctx.assert.equal(loopReport['executionScenariosPartial'], true)
      ctx.assert.throws(
        () => getFn(analyze, 'analyzeOrchestrationGraph')(loopDoc, { maxExecutionScenarios: -1 }),
        RangeError,
      )
      const cyclicDeps = asRecord(
        getFn(analyze, 'analyzeDependencyGraph')('ORCH_A', 'A', [
          { direction: 'uses', omwObjectName: 'ORCH_B', name: 'B', udoType: 'ORCH' },
          { direction: 'usedBy', omwObjectName: 'ORCH_B', name: 'B', udoType: 'ORCH' },
        ]),
      )
      ctx.assert.equal(cyclicDeps['isAcyclic'], false)
      ctx.assert.ok(asArray(cyclicDeps['cycles']).length > 0)
      const emptyDiff = asRecord(getFn(analyze, 'diffOrchestrationGraphs')(loopDoc, loopDoc))
      ctx.assert.equal(asArray(emptyDiff['addedNodeIds']).length, 0)
      ctx.assert.equal(asArray(emptyDiff['removedNodeIds']).length, 0)
    },
  })
}

/**
 * @param {{ readonly definePackageWitness: DefineWitness }} helpers
 * @returns {readonly WitnessDef[]}
 */
export default ({ definePackageWitness }) => [
  catalogAndStepKindsWitness(definePackageWitness),
  wirePatchAndSecretsWitness(definePackageWitness),
  familySchemaWitness(definePackageWitness),
  graphIrAndLintWitness(definePackageWitness),
  componentCodecsWitness(definePackageWitness),
  contractSimAndGoldenTraceWitness(definePackageWitness),
  envCompareWitness(definePackageWitness),
  callerImpactWitness(definePackageWitness),
  studioRoutesAndGuardsWitness(definePackageWitness),
  studioReadEntryWitness(definePackageWitness),
  studioParsersWitness(definePackageWitness),
  studioAuthErrorClassesWitness(definePackageWitness),
  studioClientsAndReconcileWitness(definePackageWitness),
  analyzeGraphAndScenariosWitness(definePackageWitness),
]
