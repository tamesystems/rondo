// Packed-tarball consumer witnesses for @tamesystems/jde-testing (23 root + 1 /msw + 2 /node)
// and @tamesystems/jde (1 root JDE_SUBPATHS + all 38 umbrella subpaths with 1:1 identity parity).

/**
 * @param {string} umbrellaSubpath
 * @returns {string}
 */
function resolveUnderlyingSpecifier(umbrellaSubpath) {
  const rest = umbrellaSubpath.slice('@tamesystems/jde/'.length)
  const slash = rest.indexOf('/')
  const domain = slash === -1 ? rest : rest.slice(0, slash)
  const tail = slash === -1 ? '' : rest.slice(slash)
  if (domain === 'durable') {
    return `@tamesystems/durable-effects${tail}`
  }
  if (domain === 'floor') {
    return `@tamesystems/floor-io${tail}`
  }
  return `@tamesystems/jde-${domain}${tail}`
}

/**
 * Discovers all runtime symbols exported by `@tamesystems/jde` and its 38 packed subpaths.
 * @param {((specifier: string) => Promise<Record<string, unknown>>) | undefined} importPackage
 * @returns {Promise<readonly string[]>}
 */
async function collectUmbrellaRuntimeSymbolIds(importPackage) {
  /** @type {string[]} */
  const ids = ['@tamesystems/jde#JDE_SUBPATHS']
  if (typeof importPackage !== 'function') {
    return ids
  }
  const umbrella = await importPackage('@tamesystems/jde')
  const subpaths = Array.isArray(umbrella['JDE_SUBPATHS']) ? umbrella['JDE_SUBPATHS'] : []
  for (const subpath of subpaths) {
    if (typeof subpath !== 'string') {
      continue
    }
    const mod = await importPackage(subpath)
    for (const key of Object.keys(mod).sort()) {
      ids.push(`${subpath}#${key}`)
    }
  }
  return ids
}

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
 *   readonly consumerDir: string
 *   readonly importPackage: (specifier: string) => Promise<Record<string, unknown>>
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
 * @typedef {{
 *   readonly method: string
 *   readonly path: string
 *   readonly resolver: (info: Record<string, unknown>) => Promise<Record<string, unknown>>
 * }} FakeMswRoute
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

function createFakeMswHarness() {
  /** @type {FakeMswRoute[]} */
  const routes = []
  const http = {
    /**
     * @param {string} path
     * @param {FakeMswRoute['resolver']} resolver
     * @returns {FakeMswRoute}
     */
    post(path, resolver) {
      const entry = { method: 'POST', path, resolver }
      routes.push(entry)
      return entry
    },
    /**
     * @param {string} path
     * @param {FakeMswRoute['resolver']} resolver
     * @returns {FakeMswRoute}
     */
    get(path, resolver) {
      const entry = { method: 'GET', path, resolver }
      routes.push(entry)
      return entry
    },
  }
  const HttpResponse = {
    /**
     * @param {unknown} body
     * @param {Record<string, unknown>} [init]
     * @returns {Record<string, unknown>}
     */
    json(body, init = {}) {
      return {
        status: init['status'] ?? 200,
        statusText: init['statusText'] ?? 'OK',
        headers: init['headers'] ?? {},
        body,
      }
    },
  }
  return { routes, http, HttpResponse }
}

/**
 * @param {string} url
 * @param {unknown} payload
 * @param {string} [method]
 * @returns {Record<string, unknown>}
 */
function makeFakeMswRequest(url, payload, method = 'POST') {
  const serialized = payload === undefined ? '' : JSON.stringify(payload)
  return {
    url,
    method,
    headers: {
      /** @param {string} name */
      get(name) {
        return name.toLowerCase() === 'content-type' ? 'application/json' : null
      },
    },
    async json() {
      return /** @type {unknown} */ (JSON.parse(serialized))
    },
    async text() {
      return serialized
    },
  }
}

/**
 * @param {Map<string, FakeMswRoute['resolver']>} byPath
 * @param {string} routePath
 * @returns {FakeMswRoute['resolver']}
 */
function requireResolver(byPath, routePath) {
  const resolver = byPath.get(routePath)
  if (!resolver) {
    throw new Error(`Missing registered MSW route: ${routePath}`)
  }
  return resolver
}

/**
 * @param {WitnessCtx} ctx
 * @param {Record<string, unknown>} testing
 */
async function exerciseFakeClient(ctx, testing) {
  let barrierCalled = false
  const createClient = getFn(testing, 'createFakeOrchestrationClient')
  const fakeClient = asRecord(
    createClient(
      (/** @type {unknown} */ rawCall) => ({
        jde__status: 'SUCCESS',
        echoed: asRecord(rawCall)['orchestration'],
      }),
      {
        discovered: [
          { name: 'ORCH_DEMO', description: 'Demo', inputFormat: 'JDE Standard', inputs: [] },
        ],
        capabilities: { aisVersion: '9.2.8.0', capabilities: ['grid'] },
        serviceHandler: (/** @type {unknown} */ service, /** @type {unknown} */ payload) => ({
          service,
          payload,
        }),
        fileHandler: (
          /** @type {unknown} */ orch,
          /** @type {unknown} */ _payload,
          /** @type {unknown} */ files,
        ) => ({
          orch,
          fileCount: Array.isArray(files) ? files.length : 0,
        }),
      },
    ),
  )
  const client = asRecord(fakeClient['client'])
  const inv = asRecord(
    await getAsyncFn(client, 'invoke')(
      'ORCH_DEMO',
      { inputs: [] },
      {
        beforeSend() {
          barrierCalled = true
        },
      },
    ),
  )
  ctx.assert.equal(barrierCalled, true)
  ctx.assert.equal(inv['echoed'], 'ORCH_DEMO')
  ctx.assert.equal(asArray(fakeClient['calls']).length, 1)
  await getAsyncFn(client, 'callAISService')(
    'dataservice',
    { targetName: 'F0101' },
    { version: 'v2' },
  )
  ctx.assert.equal(asArray(fakeClient['serviceCalls']).length, 1)
  ctx.assert.equal(asArray(await getAsyncFn(client, 'discover')()).length, 1)
  ctx.assert.equal(asRecord(await getAsyncFn(client, 'capabilities')())['aisVersion'], '9.2.8.0')
  const fileRes = asRecord(
    await getAsyncFn(client, 'invokeWithFiles')('ORCH_FILE', {}, [
      { fileName: 'a.txt', mimeType: 'text/plain', bytes: new Uint8Array([65]) },
    ]),
  )
  ctx.assert.equal(fileRes['fileCount'], 1)
}

/**
 * @param {WitnessCtx} ctx
 * @param {Record<string, unknown>} testing
 */
async function exerciseFakeHostAndFetch(ctx, testing) {
  const createFakeHost = getFn(testing, 'createFakeHost')
  const embeddedHostWindow = getFn(testing, 'embeddedHostWindow')
  const createMockFetch = getFn(testing, 'createMockFetch')

  const fakeHost = asRecord(
    createFakeHost({
      userId: 'OP_1',
      userName: 'Operator One',
      environment: 'JDV920',
      role: '*ALL',
      userInfo: { addressNumber: 6001 },
      enableRunE1App: true,
      enableRunE1UBE: true,
      enableLaunchE1Page: true,
      enableFastPath: true,
      respond: (/** @type {unknown} */ cb, /** @type {unknown} */ orch) =>
        getFn({ cb }, 'cb')({ jde__status: 'SUCCESS', orch }),
      respondService: (/** @type {unknown} */ cb, /** @type {unknown} */ svc) =>
        getFn({ cb }, 'cb')({ svc }),
      respondFiles: (
        /** @type {unknown} */ cb,
        /** @type {unknown} */ orch,
        /** @type {unknown} */ _p,
        /** @type {unknown} */ files,
      ) => getFn({ cb }, 'cb')({ orch, count: Array.isArray(files) ? files.length : 0 }),
    }),
  )
  const host = asRecord(fakeHost['host'])
  const wrapped = asRecord(embeddedHostWindow(host))
  ctx.assert.equal(wrapped['top'], host)
  ctx.assert.equal(asRecord(fakeHost['hostWindow'])['top'], host)
  const hostClient = asRecord(fakeHost['client'])
  const hostReply = asRecord(await getAsyncFn(hostClient, 'invoke')('ORCH_HOST', { a: 1 }))
  ctx.assert.equal(hostReply['orch'], 'ORCH_HOST')
  ctx.assert.equal(asArray(fakeHost['calls']).length, 1)
  const svcReply = asRecord(
    await getAsyncFn(hostClient, 'callAISService')('formservice', { formName: 'P01012' }),
  )
  ctx.assert.equal(svcReply['svc'], 'formservice')
  ctx.assert.equal(asArray(fakeHost['serviceCalls']).length, 1)
  getFn(host, 'runE1App')('P01012', 'W01012B', 'ZJDE0001', '01', 'Task', '', '')
  getFn(host, 'runE1UBE')('R01401', '1', 'XJDE0001', '')
  getFn(host, 'launchE1Page')('PAGE_1', 'NAV_1')
  getFn(host, 'doFastPath')('P01012')
  ctx.assert.equal(asArray(fakeHost['appLaunches']).length, 1)
  ctx.assert.equal(asArray(fakeHost['ubeLaunches']).length, 1)
  ctx.assert.equal(asArray(fakeHost['pageLaunches']).length, 1)
  ctx.assert.deepEqual(fakeHost['fastPathCalls'], ['P01012'])

  const mockFetch = asRecord(
    createMockFetch((/** @type {unknown} */ rawReq) => {
      const req = asRecord(rawReq)
      return {
        status: 200,
        body: { seenMethod: req['method'], seenAuth: asRecord(req['headers'])['authorization'] },
      }
    }),
  )
  const res = asRecord(
    await getAsyncFn(mockFetch, 'fetch')('https://ais.example.com/jderest/v2/dataservice', {
      method: 'POST',
      headers: { Authorization: 'Bearer fake' },
      body: JSON.stringify({ targetName: 'F0101' }),
    }),
  )
  ctx.assert.equal(res['ok'], true)
  const textBody = asString(await getAsyncFn(res, 'text')())
  ctx.assert.equal(asRecord(JSON.parse(textBody))['seenAuth'], 'Bearer fake')
  const buf = await getAsyncFn(res, 'arrayBuffer')()
  ctx.assert.ok(buf instanceof ArrayBuffer && buf.byteLength > 0)
  const firstReq = asRecord(asArray(mockFetch['requests'])[0])
  ctx.assert.equal(asRecord(firstReq['body'])['targetName'], 'F0101')
}

/**
 * @param {DefineWitness} definePackageWitness
 * @returns {WitnessDef}
 */
function testingFakesWitness(definePackageWitness) {
  return definePackageWitness({
    id: 'jde-testing-fakes',
    symbols: [
      '@tamesystems/jde-testing#browseResponse',
      '@tamesystems/jde-testing#createFakeHost',
      '@tamesystems/jde-testing#createFakeOrchestrationClient',
      '@tamesystems/jde-testing#createMockFetch',
      '@tamesystems/jde-testing#embeddedHostWindow',
    ],
    async positive(ctx) {
      const testing = await ctx.importPackage('@tamesystems/jde-testing')
      const browse = asRecord(
        getFn(testing, 'browseResponse')('fs_DATABROWSE_F0101', [{ F0101_AN8: 1001 }], {
          serviceIndex: 2,
          summaryRecords: 1,
          moreRecords: false,
        }),
      )
      const gridData = asRecord(
        asRecord(asRecord(asRecord(browse['ServiceRequest2'])['fs_DATABROWSE_F0101'])['data'])[
          'gridData'
        ],
      )
      ctx.assert.equal(asArray(gridData['rowset']).length, 1)
      ctx.assert.equal(asRecord(gridData['summary'])['records'], 1)
      await exerciseFakeClient(ctx, testing)
      await exerciseFakeHostAndFetch(ctx, testing)
    },
    async negativeControl(ctx) {
      const testing = await ctx.importPackage('@tamesystems/jde-testing')
      const throwingClient = asRecord(
        getFn(
          testing,
          'createFakeOrchestrationClient',
        )(() => {
          throw new Error('simulated transport failure')
        }),
      )
      const client = asRecord(throwingClient['client'])
      await ctx.assert.rejects(
        () => getAsyncFn(client, 'invoke')('ORCH_FAIL', {}),
        /simulated transport failure/,
      )
      await ctx.assert.rejects(
        () =>
          getAsyncFn(client, 'invoke')(
            'ORCH_ABORTED',
            {},
            {
              beforeSend() {
                throw new Error('barrier blocked')
              },
            },
          ),
        /barrier blocked/,
      )
      ctx.assert.equal(asArray(throwingClient['calls']).length, 1)

      const errFetch = asRecord(
        getFn(testing, 'createMockFetch')(() => ({ status: 503, body: { error: 'down' } })),
      )
      const res = asRecord(
        await getAsyncFn(errFetch, 'fetch')('https://ais.example.com/jderest/test', {
          method: 'POST',
          body: 'not-json-text',
        }),
      )
      ctx.assert.equal(res['ok'], false)
      ctx.assert.equal(res['status'], 503)
      ctx.assert.equal(asRecord(asArray(errFetch['requests'])[0])['rawBody'], 'not-json-text')

      const defaultHost = asRecord(asRecord(getFn(testing, 'createFakeHost')())['host'])
      ctx.assert.equal(defaultHost['runE1App'], undefined)
      ctx.assert.equal(defaultHost['doFastPath'], undefined)
    },
  })
}

/**
 * @param {DefineWitness} definePackageWitness
 * @returns {WitnessDef}
 */
function testingSyntheticFixturesWitness(definePackageWitness) {
  return definePackageWitness({
    id: 'jde-testing-synthetic-fixtures',
    symbols: [
      '@tamesystems/jde-testing#SYNTHETIC_JDE_FIXTURES',
      '@tamesystems/jde-testing#buildSyntheticSuccessReply',
      '@tamesystems/jde-testing#buildSyntheticFormAck',
      '@tamesystems/jde-testing#buildSyntheticWarningReply',
      '@tamesystems/jde-testing#buildSyntheticErrorReply',
      '@tamesystems/jde-testing#buildSyntheticExpiredReply',
      '@tamesystems/jde-testing#buildSyntheticTruncatedGridReply',
      '@tamesystems/jde-testing#buildSyntheticRecordCountMismatchReply',
      '@tamesystems/jde-testing#buildSyntheticEmptyReply',
      '@tamesystems/jde-testing#buildSyntheticMalformedSiblingReply',
    ],
    async positive(ctx) {
      const testing = await ctx.importPackage('@tamesystems/jde-testing')
      const classify = getFn(testing, 'classifyFixtureReply')
      const fixtures = Object.values(asRecord(testing['SYNTHETIC_JDE_FIXTURES']))
      ctx.assert.equal(fixtures.length, 9)
      for (const rawFixture of fixtures) {
        const fixture = asRecord(rawFixture)
        const classified = asRecord(
          classify({ response: fixture['response'], status: fixture['status'] }),
        )
        ctx.assert.equal(classified['outcome'], fixture['expectedOutcome'])
        ctx.assert.equal(classified['replyStatus'], fixture['expectedReplyStatus'])
      }
      ctx.assert.equal(asRecord(getFn(testing, 'buildSyntheticSuccessReply')({ doc: 7 }))['doc'], 7)
      const formAck = asRecord(
        getFn(testing, 'buildSyntheticFormAck')('fs_P4210_W4210A', { z_DOCO: { value: '99' } }),
      )
      const form0 = asRecord(asArray(asRecord(formAck['ServiceRequest1'])['forms'])[0])
      ctx.assert.ok(form0['fs_P4210_W4210A'])
      ctx.assert.equal(
        asRecord(getFn(testing, 'buildSyntheticWarningReply')('Warned'))['CONTINUED_ON_ERROR'],
        true,
      )
      ctx.assert.equal(
        asRecord(getFn(testing, 'buildSyntheticErrorReply')('Bad item', '0099'))['errorCode'],
        '0099',
      )
      ctx.assert.equal(
        asRecord(getFn(testing, 'buildSyntheticExpiredReply')('Expired'))['exception'],
        'Invalid token',
      )
      const trunc = asRecord(
        getFn(testing, 'buildSyntheticTruncatedGridReply')('fs_DATABROWSE_F4101', [{ ITM: 1 }]),
      )
      const truncGrid = asRecord(
        asRecord(asRecord(asRecord(trunc['ServiceRequest1'])['fs_DATABROWSE_F4101'])['data'])[
          'gridData'
        ],
      )
      ctx.assert.equal(asRecord(truncGrid['summary'])['moreRecords'], true)
      const mismatch = asRecord(
        getFn(testing, 'buildSyntheticRecordCountMismatchReply')(
          'fs_DATABROWSE_F4101',
          [{ ITM: 1 }],
          9,
        ),
      )
      const misGrid = asRecord(
        asRecord(asRecord(asRecord(mismatch['ServiceRequest1'])['fs_DATABROWSE_F4101'])['data'])[
          'gridData'
        ],
      )
      ctx.assert.equal(asRecord(misGrid['summary'])['records'], 9)
      ctx.assert.deepEqual(getFn(testing, 'buildSyntheticEmptyReply')(), {})
      const malformed = asRecord(
        getFn(testing, 'buildSyntheticMalformedSiblingReply')('fs_P4114_W4114A', 'fs_P4114_W4114B'),
      )
      const sib = asRecord(
        asRecord(asArray(asRecord(malformed['ServiceRequest1'])['forms'])[0])['fs_P4114_W4114B'],
      )
      ctx.assert.equal(sib['errors'], undefined)
    },
    async negativeControl(ctx) {
      const testing = await ctx.importPackage('@tamesystems/jde-testing')
      const classify = getFn(testing, 'classifyFixtureReply')
      const nonConfirmed = [
        { response: getFn(testing, 'buildSyntheticEmptyReply')(), status: 200 },
        { response: getFn(testing, 'buildSyntheticWarningReply')(), status: 200 },
        { response: getFn(testing, 'buildSyntheticTruncatedGridReply')(), status: 200 },
        { response: getFn(testing, 'buildSyntheticRecordCountMismatchReply')(), status: 200 },
        { response: getFn(testing, 'buildSyntheticMalformedSiblingReply')(), status: 200 },
        { response: getFn(testing, 'buildSyntheticExpiredReply')(), status: 444 },
      ]
      for (const sample of nonConfirmed) {
        const result = asRecord(classify(sample))
        ctx.assert.notEqual(result['outcome'], 'confirmed')
      }
      const errResult = asRecord(
        classify({
          response: getFn(testing, 'buildSyntheticErrorReply')('Hard failure', '0400'),
          status: 200,
        }),
      )
      ctx.assert.equal(errResult['outcome'], 'rejected')
      ctx.assert.equal(errResult['replyStatus'], 'error')
    },
  })
}

/**
 * @param {DefineWitness} definePackageWitness
 * @returns {WitnessDef}
 */
function testingSanitizeWitness(definePackageWitness) {
  return definePackageWitness({
    id: 'jde-testing-sanitize-and-envelopes',
    symbols: [
      '@tamesystems/jde-testing#CAPTURE_ENVIRONMENTS',
      '@tamesystems/jde-testing#CAPTURE_KINDS',
      '@tamesystems/jde-testing#CAPTURE_OUTCOMES',
      '@tamesystems/jde-testing#sanitizeCapturedPayload',
      '@tamesystems/jde-testing#classifyFixtureReply',
      '@tamesystems/jde-testing#buildCapturedFixture',
      '@tamesystems/jde-testing#validateFixtureEnvelope',
      '@tamesystems/jde-testing#fixtureFilename',
    ],
    async positive(ctx) {
      const testing = await ctx.importPackage('@tamesystems/jde-testing')
      ctx.assert.ok(asArray(testing['CAPTURE_ENVIRONMENTS']).includes('JDV920'))
      ctx.assert.ok(asArray(testing['CAPTURE_KINDS']).includes('mutation'))
      ctx.assert.deepEqual(testing['CAPTURE_OUTCOMES'], ['confirmed', 'rejected', 'uncertain'])

      /** @type {Record<string, unknown>} */
      const cyclic = {
        jde__status: 'SUCCESS',
        token: 'raw-secret-token',
        addressNumber: 6001,
        note: 'Contact alice@corp.example at https://internal.corp.local/jderest?token=xyz',
      }
      cyclic['self'] = cyclic
      const cleaned = asRecord(getFn(testing, 'sanitizeCapturedPayload')(cyclic))
      ctx.assert.equal(cleaned['token'], '[REDACTED]')
      ctx.assert.equal(cleaned['addressNumber'], 0)
      ctx.assert.equal(cleaned['self'], '[Circular]')
      const cleanNote = asString(cleaned['note'])
      ctx.assert.ok(!cleanNote.includes('alice@corp.example'))
      ctx.assert.ok(!cleanNote.includes('internal.corp.local'))
      ctx.assert.ok(!cleanNote.includes('token=xyz'))

      const fixture = asRecord(
        getFn(
          testing,
          'buildCapturedFixture',
        )({
          page: 'Receive PO',
          orchestration: 'ORCH_RECEIVE_PO',
          environment: 'JDV920',
          kind: 'mutation',
          status: 200,
          capturedAt: '2026-12-23T00:00:00.000Z',
          response: { jde__status: 'SUCCESS', password: 'secret' },
        }),
      )
      ctx.assert.equal(fixture['expected'], 'confirmed')
      ctx.assert.equal(asRecord(fixture['response'])['password'], '[REDACTED]')
      const validated = asRecord(getFn(testing, 'validateFixtureEnvelope')(fixture))
      ctx.assert.equal(validated['valid'], true)
      ctx.assert.equal(
        getFn(testing, 'fixtureFilename')(fixture),
        'receive-po--orch-receive-po--mutation--confirmed.json',
      )
      const classify = getFn(testing, 'classifyFixtureReply')
      ctx.assert.equal(
        asRecord(classify({ response: { jde__status: 'SUCCESS' }, status: 503 }))['outcome'],
        'uncertain',
      )
      ctx.assert.equal(asRecord(classify({ response: {}, status: 400 }))['outcome'], 'rejected')
    },
    async negativeControl(ctx) {
      const testing = await ctx.importPackage('@tamesystems/jde-testing')
      const validate = getFn(testing, 'validateFixtureEnvelope')
      const nullCheck = asRecord(validate(null))
      ctx.assert.equal(nullCheck['valid'], false)
      ctx.assert.ok(asArray(nullCheck['errors']).length > 0)
      const brokenCheck = asRecord(
        validate({
          page: '',
          orchestration: '',
          kind: 'invalid-kind',
          expected: 'invalid-outcome',
          environment: 'PROD_UNLISTED',
          status: 999,
          capturedAt: 'not-a-date',
        }),
      )
      ctx.assert.equal(brokenCheck['valid'], false)
      ctx.assert.ok(asArray(brokenCheck['errors']).length >= 6)
      const sanitizedText = JSON.stringify(
        getFn(
          testing,
          'sanitizeCapturedPayload',
        )({
          authorization: 'Bearer eyJhbGciOi.payload.sig',
          nested: [{ name: 'PS_TOKEN', value: 'secret-ps-token' }],
        }),
      )
      ctx.assert.ok(!sanitizedText.includes('secret-ps-token'))
      ctx.assert.ok(!sanitizedText.includes('eyJhbGciOi'))
    },
  })
}

/**
 * @param {DefineWitness} definePackageWitness
 * @returns {WitnessDef}
 */
function testingMswWitness(definePackageWitness) {
  return definePackageWitness({
    id: 'jde-testing-msw-handlers',
    symbols: ['@tamesystems/jde-testing/msw#createAisMswHandlers'],
    async positive(ctx) {
      const mswMod = await ctx.importPackage('@tamesystems/jde-testing/msw')
      const { routes, http, HttpResponse } = createFakeMswHarness()
      const handlers = asArray(
        getFn(mswMod, 'createAisMswHandlers')(http, HttpResponse, {
          baseUrl: 'https://ais.example.com/jderest',
          defaultToken: 'tok-witness-123',
          defaultEnvironment: 'JDV920',
          defaultRole: '*ALL',
        }),
      )
      ctx.assert.equal(handlers.length, 6)
      ctx.assert.equal(routes.length, 6)

      const byPath = new Map(routes.map((r) => [r.path, r.resolver]))
      const loginReply = await requireResolver(
        byPath,
        'https://ais.example.com/jderest/v2/tokenrequest',
      )({
        request: makeFakeMswRequest('https://ais.example.com/jderest/v2/tokenrequest', {
          username: 'OP_1',
        }),
        params: {},
      })
      ctx.assert.equal(loginReply['status'], 200)
      ctx.assert.equal(
        asRecord(asRecord(loginReply['body'])['userInfo'])['token'],
        'tok-witness-123',
      )

      const validReply = await requireResolver(
        byPath,
        'https://ais.example.com/jderest/v2/tokenrequest/validate',
      )({
        request: makeFakeMswRequest('https://ais.example.com/jderest/v2/tokenrequest/validate', {
          token: 'tok-witness-123',
        }),
        params: {},
      })
      ctx.assert.equal(validReply['status'], 200)
      ctx.assert.equal(asRecord(validReply['body'])['isValidSession'], true)

      const logoutReply = await requireResolver(
        byPath,
        'https://ais.example.com/jderest/v2/tokenrequest/logout',
      )({
        request: makeFakeMswRequest('https://ais.example.com/jderest/v2/tokenrequest/logout', {
          token: 'tok-witness-123',
        }),
        params: {},
      })
      ctx.assert.equal(logoutReply['status'], 200)

      const v3Reply = await requireResolver(
        byPath,
        'https://ais.example.com/jderest/v3/orchestrator/:name',
      )({
        request: makeFakeMswRequest('https://ais.example.com/jderest/v3/orchestrator/ORCH_A', {}),
        params: { name: 'ORCH_A' },
      })
      ctx.assert.equal(asRecord(v3Reply['body'])['jde__status'], 'SUCCESS')

      const dsReply = await requireResolver(
        byPath,
        'https://ais.example.com/jderest/v2/dataservice',
      )({
        request: makeFakeMswRequest('https://ais.example.com/jderest/v2/dataservice', {}),
        params: {},
      })
      ctx.assert.equal(dsReply['status'], 200)
      ctx.assert.ok(asRecord(dsReply['body'])['fs_DATABROWSE_F41021'])
    },
    async negativeControl(ctx) {
      const mswMod = await ctx.importPackage('@tamesystems/jde-testing/msw')
      const { routes, http, HttpResponse } = createFakeMswHarness()
      getFn(mswMod, 'createAisMswHandlers')(http, HttpResponse, {
        baseUrl: 'https://ais.example.com',
        defaultToken: 'expected-token',
        onOrchestration: (/** @type {unknown} */ rawContext) => {
          const name = asString(asRecord(rawContext)['name'])
          return {
            status: 500,
            body: { jde__status: 'ERROR', message: `Failed ${name}` },
          }
        },
      })
      const byPath = new Map(routes.map((r) => [r.path, r.resolver]))
      const expired = await requireResolver(
        byPath,
        'https://ais.example.com/jderest/v2/tokenrequest/validate',
      )({
        request: makeFakeMswRequest('https://ais.example.com/jderest/v2/tokenrequest/validate', {
          token: 'wrong-token',
        }),
        params: {},
      })
      ctx.assert.equal(expired['status'], 444)
      ctx.assert.equal(asRecord(expired['body'])['exception'], 'Invalid token')

      const orchErr = await requireResolver(
        byPath,
        'https://ais.example.com/jderest/orchestrator/:name',
      )({
        request: makeFakeMswRequest('https://ais.example.com/jderest/orchestrator/ORCH_BOOM', {}),
        params: { name: 'ORCH_BOOM' },
      })
      ctx.assert.equal(orchErr['status'], 500)
      ctx.assert.equal(asRecord(orchErr['body'])['message'], 'Failed ORCH_BOOM')
    },
  })
}

/**
 * @param {DefineWitness} definePackageWitness
 * @returns {WitnessDef}
 */
function testingNodeWitness(definePackageWitness) {
  return definePackageWitness({
    id: 'jde-testing-node-fixture-audit',
    symbols: [
      '@tamesystems/jde-testing/node#captureJdeFixtureFile',
      '@tamesystems/jde-testing/node#auditFixtureDirectory',
    ],
    async positive(ctx) {
      const nodeMod = await ctx.importPackage('@tamesystems/jde-testing/node')
      const fsMod = await ctx.importPackage('node:fs')
      const pathMod = await ctx.importPackage('node:path')
      const readFileSync = getFn(fsMod, 'readFileSync')
      const writeFileSync = getFn(fsMod, 'writeFileSync')
      const join = getFn(pathMod, 'join')
      const capture = getFn(nodeMod, 'captureJdeFixtureFile')
      const audit = getFn(nodeMod, 'auditFixtureDirectory')
      const workDir = ctx.createTempDir('jde-testing-node-pos-')
      const rawPath = asString(join(workDir, 'raw-reply.json'))
      const outDir = asString(join(workDir, 'fixtures'))
      writeFileSync(
        rawPath,
        JSON.stringify({
          jde__status: 'SUCCESS',
          token: 'raw-secret-token',
          password: 'do-not-leak',
          documentNumber: '42001',
        }),
        'utf8',
      )
      const captured = asRecord(
        capture({
          inputPath: rawPath,
          outDir,
          page: 'cycle-count',
          orchestration: 'ORCH_COUNT',
          environment: 'JDV920',
          kind: 'mutation',
          status: 200,
          capturedAt: '2026-12-23T00:00:00.000Z',
        }),
      )
      ctx.assert.equal(asRecord(captured['fixture'])['expected'], 'confirmed')
      const diskText = asString(readFileSync(asString(captured['outputPath']), 'utf8'))
      ctx.assert.ok(!diskText.includes('raw-secret-token'))
      ctx.assert.ok(!diskText.includes('do-not-leak'))
      const report = asRecord(audit(outDir, { minCaptures: 1 }))
      ctx.assert.equal(report['checked'], 1)
      ctx.assert.deepEqual(report['failures'], [])
    },
    async negativeControl(ctx) {
      const nodeMod = await ctx.importPackage('@tamesystems/jde-testing/node')
      const fsMod = await ctx.importPackage('node:fs')
      const pathMod = await ctx.importPackage('node:path')
      const writeFileSync = getFn(fsMod, 'writeFileSync')
      const join = getFn(pathMod, 'join')
      const capture = getFn(nodeMod, 'captureJdeFixtureFile')
      const audit = getFn(nodeMod, 'auditFixtureDirectory')
      const workDir = ctx.createTempDir('jde-testing-node-neg-')
      ctx.assert.throws(() =>
        capture({
          inputPath: asString(join(workDir, 'does-not-exist.json')),
          outDir: asString(join(workDir, 'out')),
          page: 'missing',
          orchestration: 'ORCH_MISSING',
          environment: 'JDV920',
        }),
      )
      const emptyReport = asRecord(audit(asString(join(workDir, 'empty-dir')), { minCaptures: 2 }))
      ctx.assert.equal(emptyReport['checked'], 0)
      ctx.assert.ok(
        asArray(emptyReport['failures']).some((f) => asString(f).includes('Expected at least 2')),
      )

      const badDir = asString(join(workDir, 'bad-fixtures'))
      const drifted = {
        page: 'orders',
        orchestration: 'ORCH_ORD',
        kind: 'mutation',
        expected: 'confirmed',
        expectedReplyStatus: 'ok',
        status: 200,
        capturedAt: '2026-12-23T00:00:00.000Z',
        environment: 'JDV920',
        response: { jde__status: 'ERROR', message: 'Order rejected' },
      }
      const valid = {
        page: 'orders',
        orchestration: 'ORCH_OK',
        kind: 'read',
        expected: 'confirmed',
        expectedReplyStatus: 'ok',
        status: 200,
        capturedAt: '2026-12-23T00:00:00.000Z',
        environment: 'JDV920',
        response: { jde__status: 'SUCCESS' },
      }
      const rawGood = asString(join(workDir, 'seed.json'))
      writeFileSync(rawGood, JSON.stringify({ jde__status: 'SUCCESS' }), 'utf8')
      capture({
        inputPath: rawGood,
        outDir: badDir,
        page: 'orders',
        orchestration: 'ORCH_OK',
        environment: 'JDV920',
        kind: 'read',
        capturedAt: '2026-12-23T00:00:00.000Z',
      })
      writeFileSync(asString(join(badDir, '01-drifted.json')), JSON.stringify(drifted), 'utf8')
      writeFileSync(asString(join(badDir, '02-dup.json')), JSON.stringify(valid), 'utf8')
      writeFileSync(asString(join(badDir, '03-corrupt.json')), '{not-valid-json', 'utf8')

      const badReport = asRecord(audit(badDir))
      const failures = asArray(badReport['failures']).map(asString)
      ctx.assert.ok(failures.some((f) => f.includes('JDE contract drift')))
      ctx.assert.ok(failures.some((f) => f.includes('duplicate')))
      ctx.assert.ok(failures.some((f) => f.includes('invalid JSON')))
    },
  })
}

/**
 * @param {DefineWitness} definePackageWitness
 * @param {readonly string[]} umbrellaSymbols
 * @returns {WitnessDef}
 */
function jdeUmbrellaWitness(definePackageWitness, umbrellaSymbols) {
  return definePackageWitness({
    id: 'jde-umbrella-subpaths',
    symbols: umbrellaSymbols,
    async positive(ctx) {
      const umbrella = await ctx.importPackage('@tamesystems/jde')
      const subpaths = asArray(umbrella['JDE_SUBPATHS']).map(asString)
      ctx.assert.equal(subpaths.length, 38)
      ctx.assert.equal(new Set(subpaths).size, subpaths.length)

      /** @type {Map<string, Record<string, unknown>>} */
      const importedBySubpath = new Map()
      for (const subpath of subpaths) {
        ctx.assert.ok(subpath.startsWith('@tamesystems/jde/'))
        const mod = await ctx.importPackage(subpath)
        const directSpecifier = resolveUnderlyingSpecifier(subpath)
        const directMod = await ctx.importPackage(directSpecifier)
        const umbrellaKeys = Object.keys(mod).sort()
        const directKeys = Object.keys(directMod).sort()
        ctx.assert.ok(umbrellaKeys.length > 0, `Expected non-empty runtime exports from ${subpath}`)
        ctx.assert.deepEqual(
          umbrellaKeys,
          directKeys,
          `Runtime export keys mismatch between ${subpath} and ${directSpecifier}`,
        )
        for (const exportKey of umbrellaKeys) {
          ctx.assert.equal(
            mod[exportKey],
            directMod[exportKey],
            `Runtime export identity mismatch for ${subpath}#${exportKey} vs ${directSpecifier}#${exportKey}`,
          )
        }
        importedBySubpath.set(subpath, mod)
      }
      ctx.assert.equal(
        typeof importedBySubpath.get('@tamesystems/jde/wire')?.['classifyReply'],
        'function',
      )
      ctx.assert.equal(
        typeof importedBySubpath.get('@tamesystems/jde/ais')?.['createAisRestClient'],
        'function',
      )
      const ube = asRecord(importedBySubpath.get('@tamesystems/jde/ais/ube'))
      const directUbe = await ctx.importPackage('@tamesystems/jde-ais/ube')
      for (const name of [
        'submitUbeReport',
        'pollUbeJobStatus',
        'downloadUbeReportPdf',
        'classifyUbeSubmitReply',
      ]) {
        ctx.assert.equal(getFn(ube, name), getFn(directUbe, name), `UBE alias mismatch for ${name}`)
      }
      ctx.assert.equal(
        typeof importedBySubpath.get('@tamesystems/jde/orchestrator')?.[
          'parseOrchestrationMetadata'
        ],
        'function',
      )
      ctx.assert.equal(
        typeof importedBySubpath.get('@tamesystems/jde/orchestrator/studio')?.[
          'createStudioReadClient'
        ],
        'function',
      )
      ctx.assert.equal(
        typeof importedBySubpath.get('@tamesystems/jde/orchestrator/analyze')?.[
          'analyzeOrchestrationGraph'
        ],
        'function',
      )
      ctx.assert.equal(
        typeof importedBySubpath.get('@tamesystems/jde/testing')?.['createFakeHost'],
        'function',
      )
      ctx.assert.equal(
        typeof importedBySubpath.get('@tamesystems/jde/testing/msw')?.['createAisMswHandlers'],
        'function',
      )
      ctx.assert.equal(
        typeof importedBySubpath.get('@tamesystems/jde/testing/node')?.['auditFixtureDirectory'],
        'function',
      )
    },
    async negativeControl(ctx) {
      await ctx.assert.rejects(
        () => ctx.importPackage('@tamesystems/jde/nonexistent-subpath'),
        (err) =>
          err !== null &&
          typeof err === 'object' &&
          'code' in err &&
          asRecord(err)['code'] === 'ERR_PACKAGE_PATH_NOT_EXPORTED',
      )
    },
  })
}

/**
 * @param {{
 *   readonly definePackageWitness: DefineWitness
 *   readonly importPackage?: (specifier: string) => Promise<Record<string, unknown>>
 * }} helpers
 * @returns {Promise<readonly WitnessDef[]>}
 */
export default async ({ definePackageWitness, importPackage }) => [
  testingFakesWitness(definePackageWitness),
  testingSyntheticFixturesWitness(definePackageWitness),
  testingSanitizeWitness(definePackageWitness),
  testingMswWitness(definePackageWitness),
  testingNodeWitness(definePackageWitness),
  jdeUmbrellaWitness(definePackageWitness, await collectUmbrellaRuntimeSymbolIds(importPackage)),
]
