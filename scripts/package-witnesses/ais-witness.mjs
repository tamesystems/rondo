// Packed-tarball consumer witness suite covering all 105 runtime exports across all 14 entry
// points of `@tamesystems/jde-ais`.

/** @typedef {import('../package-api-gate.ts').PackageWitnessContext} PackageWitnessContext */
/** @typedef {import('../package-api-gate.ts').PackageWitnessDefinition} PackageWitnessDefinition */
/** @typedef {typeof import('../package-api-gate.ts').definePackageWitness} DefinePackageWitness */
/** @typedef {import('../package-api-gate.ts').FakeHttpRequestRecord} FakeHttpRequestRecord */
/** @typedef {typeof import('../../packages/jde-ais/src/index.ts')} AisRootModule */
/** @typedef {typeof import('../../packages/jde-ais/src/app-stack.ts')} AisAppStackModule */
/** @typedef {typeof import('../../packages/jde-ais/src/auth.ts')} AisAuthModule */
/** @typedef {typeof import('../../packages/jde-ais/src/data-service.ts')} AisDataServiceModule */
/** @typedef {typeof import('../../packages/jde-ais/src/dev-proxy.ts')} AisDevProxyModule */
/** @typedef {typeof import('../../packages/jde-ais/src/discover.ts')} AisDiscoverModule */
/** @typedef {typeof import('../../packages/jde-ais/src/form-service.ts')} AisFormServiceModule */
/** @typedef {typeof import('../../packages/jde-ais/src/jargon.ts')} AisJargonModule */
/** @typedef {typeof import('../../packages/jde-ais/src/media-objects.ts')} AisMediaObjectsModule */
/** @typedef {typeof import('../../packages/jde-ais/src/reconcile.ts')} AisReconcileModule */
/** @typedef {typeof import('../../packages/jde-ais/src/testing.ts')} AisTestingModule */
/** @typedef {typeof import('../../packages/jde-ais/src/ube.ts')} AisUbeModule */
/** @typedef {typeof import('../../packages/jde-ais/src/udc.ts')} AisUdcModule */
/** @typedef {typeof import('../../packages/jde-ais/src/watchlist.ts')} AisWatchlistModule */
/** @typedef {typeof import('../../packages/jde-wire/src/index.ts')} JdeWireModule */
/** @typedef {import('../../packages/jde-ais/src/index.ts').AisTokenSession} AisTokenSession */
/** @typedef {import('../../packages/jde-ais/src/index.ts').OrchestrationClient} OrchestrationClient */
/** @typedef {import('../../packages/jde-ais/src/index.ts').IdentitySnapshot} IdentitySnapshot */
/** @typedef {import('../../packages/jde-ais/src/index.ts').DiscoveredOrchestration} DiscoveredOrchestration */
/** @typedef {import('../../packages/jde-ais/src/testing.ts').TransportScenarioKind} TransportScenarioKind */
/** @typedef {import('../../packages/jde-ais/src/testing.ts').TransportConformanceFixture} TransportConformanceFixture */
/** @typedef {import('../../packages/jde-ais/src/testing.ts').TransportConformanceFactory} TransportConformanceFactory */

/**
 * @param {PackageWitnessContext} ctx
 * @returns {Promise<AisRootModule>}
 */
async function loadAisRoot(ctx) {
  return /** @type {AisRootModule} */ (
    /** @type {unknown} */ (await ctx.importPackage('@tamesystems/jde-ais'))
  )
}

/**
 * @param {PackageWitnessContext} ctx
 * @returns {Promise<AisAppStackModule>}
 */
async function loadAisAppStack(ctx) {
  return /** @type {AisAppStackModule} */ (
    /** @type {unknown} */ (await ctx.importPackage('@tamesystems/jde-ais/app-stack'))
  )
}

/**
 * @param {PackageWitnessContext} ctx
 * @returns {Promise<AisAuthModule>}
 */
async function loadAisAuth(ctx) {
  return /** @type {AisAuthModule} */ (
    /** @type {unknown} */ (await ctx.importPackage('@tamesystems/jde-ais/auth'))
  )
}

/**
 * @param {PackageWitnessContext} ctx
 * @returns {Promise<AisDataServiceModule>}
 */
async function loadAisDataService(ctx) {
  return /** @type {AisDataServiceModule} */ (
    /** @type {unknown} */ (await ctx.importPackage('@tamesystems/jde-ais/data-service'))
  )
}

/**
 * @param {PackageWitnessContext} ctx
 * @returns {Promise<AisDevProxyModule>}
 */
async function loadAisDevProxy(ctx) {
  return /** @type {AisDevProxyModule} */ (
    /** @type {unknown} */ (await ctx.importPackage('@tamesystems/jde-ais/dev-proxy'))
  )
}

/**
 * @param {PackageWitnessContext} ctx
 * @returns {Promise<AisDiscoverModule>}
 */
async function loadAisDiscover(ctx) {
  return /** @type {AisDiscoverModule} */ (
    /** @type {unknown} */ (await ctx.importPackage('@tamesystems/jde-ais/discover'))
  )
}

/**
 * @param {PackageWitnessContext} ctx
 * @returns {Promise<AisFormServiceModule>}
 */
async function loadAisFormService(ctx) {
  return /** @type {AisFormServiceModule} */ (
    /** @type {unknown} */ (await ctx.importPackage('@tamesystems/jde-ais/form-service'))
  )
}

/**
 * @param {PackageWitnessContext} ctx
 * @returns {Promise<AisJargonModule>}
 */
async function loadAisJargon(ctx) {
  return /** @type {AisJargonModule} */ (
    /** @type {unknown} */ (await ctx.importPackage('@tamesystems/jde-ais/jargon'))
  )
}

/**
 * @param {PackageWitnessContext} ctx
 * @returns {Promise<AisMediaObjectsModule>}
 */
async function loadAisMediaObjects(ctx) {
  return /** @type {AisMediaObjectsModule} */ (
    /** @type {unknown} */ (await ctx.importPackage('@tamesystems/jde-ais/media-objects'))
  )
}

/**
 * @param {PackageWitnessContext} ctx
 * @returns {Promise<AisReconcileModule>}
 */
async function loadAisReconcile(ctx) {
  return /** @type {AisReconcileModule} */ (
    /** @type {unknown} */ (await ctx.importPackage('@tamesystems/jde-ais/reconcile'))
  )
}

/**
 * @param {PackageWitnessContext} ctx
 * @returns {Promise<AisTestingModule>}
 */
async function loadAisTesting(ctx) {
  return /** @type {AisTestingModule} */ (
    /** @type {unknown} */ (await ctx.importPackage('@tamesystems/jde-ais/testing'))
  )
}

/**
 * @param {PackageWitnessContext} ctx
 * @returns {Promise<AisUbeModule>}
 */
async function loadAisUbe(ctx) {
  return /** @type {AisUbeModule} */ (
    /** @type {unknown} */ (await ctx.importPackage('@tamesystems/jde-ais/ube'))
  )
}

/**
 * @param {PackageWitnessContext} ctx
 * @returns {Promise<AisUdcModule>}
 */
async function loadAisUdc(ctx) {
  return /** @type {AisUdcModule} */ (
    /** @type {unknown} */ (await ctx.importPackage('@tamesystems/jde-ais/udc'))
  )
}

/**
 * @param {PackageWitnessContext} ctx
 * @returns {Promise<AisWatchlistModule>}
 */
async function loadAisWatchlist(ctx) {
  return /** @type {AisWatchlistModule} */ (
    /** @type {unknown} */ (await ctx.importPackage('@tamesystems/jde-ais/watchlist'))
  )
}

/**
 * @param {PackageWitnessContext} ctx
 * @returns {Promise<JdeWireModule>}
 */
async function loadJdeWire(ctx) {
  return /** @type {JdeWireModule} */ (
    /** @type {unknown} */ (await ctx.importPackage('@tamesystems/jde-wire'))
  )
}

/**
 * @param {string} baseUrl
 * @returns {AisTokenSession}
 */
function makeTokenSession(baseUrl) {
  return {
    version: 1,
    endpoint: `${baseUrl}/jderest`,
    deviceName: 'witness-device-01',
    token: 'fake-ais-token-001',
    user: {
      userId: 'JDE',
      userName: 'Fake Operator',
      environment: 'JDV920',
      role: '*ALL',
    },
  }
}

/**
 * @param {AisRootModule} ais
 * @param {string} baseUrl
 * @returns {OrchestrationClient}
 */
function makeTokenRestClient(ais, baseUrl) {
  return ais.createAisRestClient({
    baseUrl,
    allowInsecureHttp: true,
    auth: { mode: 'token', session: makeTokenSession(baseUrl) },
    timeoutMs: 3_000,
  })
}

/**
 * @returns {OrchestrationClient}
 */
function makeInvokeOnlyClient() {
  return {
    invoke: async () => ({ ok: true }),
  }
}

/**
 * @param {Record<string, unknown>} payload
 * @returns {string}
 */
function makeUnsignedJwt(payload) {
  const header = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url')
  const claims = Buffer.from(JSON.stringify(payload)).toString('base64url')
  return `${header}.${claims}.sig`
}

/**
 * @param {unknown} value
 * @returns {value is Record<string, unknown>}
 */
function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * @param {DefinePackageWitness} definePackageWitness
 * @returns {PackageWitnessDefinition}
 */
function witnessRootErrorsAndDeadlines(definePackageWitness) {
  return definePackageWitness({
    id: 'jde-ais-root-errors-deadlines',
    symbols: [
      '@tamesystems/jde-ais#AisAuthError',
      '@tamesystems/jde-ais#AisSessionExpiredError',
      '@tamesystems/jde-ais#DEFAULT_TIMEOUT_MS',
      '@tamesystems/jde-ais#OrchestrationTimeoutError',
      '@tamesystems/jde-ais#OutcomeUnknownError',
      '@tamesystems/jde-ais#RESPONSE_CHARS_MAX',
      '@tamesystems/jde-ais#describeError',
      '@tamesystems/jde-ais#errorMessage',
      '@tamesystems/jde-ais#isAisAuthError',
      '@tamesystems/jde-ais#isAisSessionExpiredError',
      '@tamesystems/jde-ais#isOrchestrationTimeoutError',
      '@tamesystems/jde-ais#isOutcomeUnknownError',
      '@tamesystems/jde-ais#outcomeUnknown',
      '@tamesystems/jde-ais#withDeadline',
      '@tamesystems/jde-ais#withTimeout',
    ],
    async positive(ctx) {
      const ais = await loadAisRoot(ctx)
      ctx.assert.equal(ais.DEFAULT_TIMEOUT_MS, 120_000)
      ctx.assert.equal(ais.RESPONSE_CHARS_MAX, 10_000_000)

      const authErr = new ais.AisAuthError('credentials', 'Bad creds', {
        dispatch: 'sent',
        status: 401,
      })
      const expiredErr = new ais.AisSessionExpiredError('Expired', 444)
      const unknownErr = ais.outcomeUnknown('Connection dropped')
      const timeoutErr = new ais.OrchestrationTimeoutError('ORCH_SHIP', 5_000)

      ctx.assert.equal(ais.isAisAuthError(authErr), true)
      ctx.assert.equal(ais.isAisSessionExpiredError(expiredErr), true)
      ctx.assert.equal(ais.isOutcomeUnknownError(unknownErr), true)
      ctx.assert.equal(ais.isOutcomeUnknownError(new ais.OutcomeUnknownError('Ambiguous')), true)
      ctx.assert.equal(ais.isOrchestrationTimeoutError(timeoutErr), true)
      ctx.assert.equal(ais.isOutcomeUnknownError(timeoutErr), true)
      ctx.assert.equal(ais.errorMessage(new Error('Line 1')), 'Line 1')
      ctx.assert.equal(
        ais.describeError(new TypeError('Line 1\nLine 2')),
        'TypeError: Line 1 Line 2',
      )

      const fast = await ais.withDeadline(Promise.resolve('ok'), 500, () => new Error('late'))
      const timed = await ais.withTimeout(Promise.resolve(42), 'ORCH_FAST', 500)
      ctx.assert.equal(fast, 'ok')
      ctx.assert.equal(timed, 42)
    },
    async negativeControl(ctx) {
      const ais = await loadAisRoot(ctx)
      const expired = new ais.AisSessionExpiredError('Expired', 444)
      ctx.assert.equal(ais.isAisAuthError(new Error('plain')), false)
      ctx.assert.equal(ais.isAisSessionExpiredError(new Error('plain')), false)
      ctx.assert.equal(ais.isOutcomeUnknownError(expired), false)
      ctx.assert.equal(ais.isOrchestrationTimeoutError(ais.outcomeUnknown('drop')), false)
      ctx.assert.equal(ais.errorMessage(null), 'Unknown error')

      /** @type {Promise<string>} */
      const never = new Promise(() => undefined)
      await ctx.assert.rejects(
        () => ais.withDeadline(never, 15, () => new Error('deadline-fired')),
        /deadline-fired/,
      )
      await ctx.assert.rejects(
        () => ais.withTimeout(never, 'ORCH_SLOW', 15),
        (err) => ais.isOrchestrationTimeoutError(err) && err.orchestration === 'ORCH_SLOW',
      )
    },
  })
}

/**
 * @param {DefinePackageWitness} definePackageWitness
 * @returns {PackageWitnessDefinition}
 */
function witnessRootValidatorsAndParse(definePackageWitness) {
  return definePackageWitness({
    id: 'jde-ais-root-validators-parse',
    symbols: [
      '@tamesystems/jde-ais#isValidE1AppId',
      '@tamesystems/jde-ais#isValidE1FormId',
      '@tamesystems/jde-ais#isValidE1Version',
      '@tamesystems/jde-ais#parseResponse',
      '@tamesystems/jde-ais#resolveDiscoveredOrchestration',
      '@tamesystems/jde-ais#validateE1AppLaunch',
      '@tamesystems/jde-ais#validateE1UbeLaunch',
      '@tamesystems/jde-ais#validateFastPathCommand',
    ],
    async positive(ctx) {
      const ais = await loadAisRoot(ctx)
      ctx.assert.equal(ais.isValidE1AppId('P4210'), true)
      ctx.assert.equal(ais.isValidE1FormId('W4210E'), true)
      ctx.assert.equal(ais.isValidE1Version('ZJDE0001'), true)
      ctx.assert.equal(
        ais.validateE1AppLaunch({ appId: 'P4210', formId: 'W4210E', version: 'ZJDE0001' }),
        undefined,
      )
      ctx.assert.equal(
        ais.validateE1UbeLaunch({ ubeId: 'R014021', version: 'XJDE0001' }),
        undefined,
      )
      ctx.assert.equal(ais.validateFastPathCommand('P4210'), undefined)
      ctx.assert.deepEqual(ais.parseResponse('{"ok":true}'), { ok: true })
      ctx.assert.deepEqual(ais.parseResponse({ ok: 1 }), { ok: 1 })

      /** @type {readonly DiscoveredOrchestration[]} */
      const catalog = [
        {
          name: 'Receive PO',
          omwObjectName: 'ORCH_PO_RCV',
          description: 'Receive purchase order',
          inputFormat: 'JDE Standard',
          inputs: [],
        },
      ]
      const found = ais.resolveDiscoveredOrchestration(catalog, { omwObjectName: 'ORCH_PO_RCV' })
      ctx.assert.equal(found.status, 'found')
    },
    async negativeControl(ctx) {
      const ais = await loadAisRoot(ctx)
      ctx.assert.equal(ais.isValidE1AppId('123BAD'), false)
      ctx.assert.equal(ais.isValidE1FormId('BAD FORM!'), false)
      ctx.assert.equal(ais.isValidE1Version('BAD VERSION'), false)
      ctx.assert.ok(ais.validateE1AppLaunch({ appId: '1BAD', formId: 'W4210E' }))
      ctx.assert.ok(ais.validateE1UbeLaunch({ ubeId: 'R014021', version: 'BAD VER' }))
      ctx.assert.ok(ais.validateFastPathCommand('P4210;DROP'))
      ctx.assert.throws(() => ais.parseResponse('{broken'), SyntaxError)

      /** @type {readonly DiscoveredOrchestration[]} */
      const dupes = [
        {
          name: 'Duplicate',
          omwObjectName: 'ORCH_A',
          description: '',
          inputFormat: undefined,
          inputs: [],
        },
        {
          name: 'Duplicate',
          omwObjectName: 'ORCH_B',
          description: '',
          inputFormat: undefined,
          inputs: [],
        },
      ]
      ctx.assert.equal(
        ais.resolveDiscoveredOrchestration(dupes, { name: 'Missing' }).status,
        'not_found',
      )
      ctx.assert.equal(
        ais.resolveDiscoveredOrchestration(dupes, { name: 'Duplicate' }).status,
        'ambiguous',
      )
    },
  })
}

/**
 * @param {DefinePackageWitness} definePackageWitness
 * @returns {PackageWitnessDefinition}
 */
function witnessRootCacheAndTracker(definePackageWitness) {
  return definePackageWitness({
    id: 'jde-ais-root-cache-tracker',
    symbols: [
      '@tamesystems/jde-ais#createLatestTracker',
      '@tamesystems/jde-ais#createResourceCache',
    ],
    async positive(ctx) {
      const ais = await loadAisRoot(ctx)
      const tracker = ais.createLatestTracker()
      const first = tracker.begin()
      ctx.assert.equal(tracker.isCurrent(first), true)
      const second = tracker.begin()
      ctx.assert.equal(tracker.isCurrent(first), false)
      ctx.assert.equal(tracker.isCurrent(second), true)

      const cache = ais.createResourceCache({ maxEntries: 2, maxPrefetchInFlight: 1 })
      cache.set('item:1', 'alpha')
      ctx.assert.equal(cache.has('item:1'), true)
      ctx.assert.equal(cache.get('item:1'), 'alpha')
      let loads = 0
      const [a, b] = await Promise.all([
        cache.load('item:2', async () => {
          loads += 1
          return 'beta'
        }),
        cache.load('item:2', async () => {
          loads += 1
          return 'beta'
        }),
      ])
      ctx.assert.equal(loads, 1)
      ctx.assert.equal(a, 'beta')
      ctx.assert.equal(b, 'beta')
      cache.invalidate('item:')
      ctx.assert.equal(cache.size(), 0)
    },
    async negativeControl(ctx) {
      const ais = await loadAisRoot(ctx)
      const tracker = ais.createLatestTracker()
      const tok = tracker.begin()
      tracker.cancel()
      ctx.assert.equal(tracker.isCurrent(tok), false)

      ctx.assert.throws(() => ais.createResourceCache({ maxEntries: 0 }), RangeError)
      ctx.assert.throws(() => ais.createResourceCache({ maxPrefetchInFlight: 0 }), RangeError)

      const cache = ais.createResourceCache({ maxEntries: 2 })
      await ctx.assert.rejects(
        () => cache.load('bad', async () => Promise.reject(new Error('upstream-down'))),
        /upstream-down/,
      )
      ctx.assert.equal(cache.has('bad'), false)
    },
  })
}

/**
 * @param {DefinePackageWitness} definePackageWitness
 * @returns {PackageWitnessDefinition}
 */
function witnessRootJsonAndRestClient(definePackageWitness) {
  return definePackageWitness({
    id: 'jde-ais-root-json-rest-client',
    symbols: [
      '@tamesystems/jde-ais#connectAisRest',
      '@tamesystems/jde-ais#createAisRestClient',
      '@tamesystems/jde-ais#observeEnterpriseOneExpiry',
      '@tamesystems/jde-ais#sendAisJsonRequest',
      '@tamesystems/jde-ais#wrapOrchestrationClient',
    ],
    async positive(ctx) {
      const ais = await loadAisRoot(ctx)
      ctx.server.route('POST', '/jderest/orchestrator/ORCH_PING', (req) => ({
        status: 200,
        body: { jde__status: 'SUCCESS', echoed: req.json },
      }))
      ctx.server.route('POST', '/jderest/v3/orchestrator/ORCH_V3', () => ({
        status: 200,
        body: { jde__status: 'SUCCESS', version: 'v3' },
      }))

      const cfg = await ais.sendAisJsonRequest({
        url: ctx.server.url('/jderest/v2/defaultconfig'),
        method: 'GET',
        label: 'defaultconfig',
        timeoutMs: 3_000,
      })
      ctx.assert.equal(isRecord(cfg) && cfg['defaultEnvironment'], 'JDV920')

      const e1 = ais.connectAisRest({
        baseUrl: ctx.server.baseUrl,
        allowInsecureHttp: true,
        auth: { mode: 'token', session: makeTokenSession(ctx.server.baseUrl) },
        timeoutMs: 3_000,
      })
      ctx.assert.equal(e1.user.userId, 'JDE')
      ctx.assert.equal(e1.targetIdentity, `ais:${ctx.server.baseUrl}/jderest`)

      /** @type {string[]} */
      const seenTargets = []
      const observed = ais.observeEnterpriseOneExpiry(e1, () => {
        seenTargets.push('EXPIRED')
      })
      const wrapped = ais.wrapOrchestrationClient(observed.client, (call, next) => {
        seenTargets.push(`${call.kind}:${call.target}`)
        return next()
      })

      const pingReply = await wrapped.invoke('ORCH_PING', { inputs: [{ name: 'k', value: 'v' }] })
      ctx.assert.equal(isRecord(pingReply) && pingReply['jde__status'], 'SUCCESS')

      const v3Reply = await wrapped.invoke('ORCH_V3', {}, { orchestrationVersion: 'v3' })
      ctx.assert.equal(isRecord(v3Reply) && v3Reply['version'], 'v3')

      const bearerClient = ais.createAisRestClient({
        baseUrl: ctx.server.baseUrl,
        allowInsecureHttp: true,
        auth: {
          mode: 'bearer',
          getAccessToken: () => 'bearer-token-xyz',
          user: { userId: 'JDE_OAUTH' },
        },
      })
      const caps = await bearerClient.capabilities?.()
      ctx.assert.equal(caps?.aisVersion, '9.2.8.0')
      ctx.assert.deepEqual(seenTargets, ['orchestration:ORCH_PING', 'orchestration:ORCH_V3'])
      ctx.assert.equal(ctx.server.unexpectedRequests().length, 0)
    },
    async negativeControl(ctx) {
      const ais = await loadAisRoot(ctx)
      ctx.assert.throws(
        () =>
          ais.createAisRestClient({
            baseUrl: ctx.server.baseUrl,
            auth: { mode: 'token', session: makeTokenSession(ctx.server.baseUrl) },
          }),
        /https/i,
      )

      ctx.server.route('POST', '/jderest/orchestrator/ORCH_444', () => ({
        status: 444,
        body: { message: 'Session Expired' },
      }))
      ctx.server.route('POST', '/jderest/orchestrator/ORCH_500', () => ({
        status: 502,
        body: { message: 'Bad Gateway' },
      }))

      let jsonExpiredCount = 0
      await ctx.assert.rejects(
        () =>
          ais.sendAisJsonRequest({
            url: ctx.server.url('/jderest/orchestrator/ORCH_444'),
            body: {},
            label: 'json-444',
            onSessionExpired: () => {
              jsonExpiredCount += 1
            },
          }),
        (err) => ais.isAisSessionExpiredError(err),
      )
      ctx.assert.equal(jsonExpiredCount, 1)

      let observedExpiredCount = 0
      const e1 = ais.connectAisRest({
        baseUrl: ctx.server.baseUrl,
        allowInsecureHttp: true,
        auth: { mode: 'token', session: makeTokenSession(ctx.server.baseUrl) },
      })
      const observed = ais.observeEnterpriseOneExpiry(e1, () => {
        observedExpiredCount += 1
      })
      await ctx.assert.rejects(
        () => observed.client.invoke('ORCH_444', {}),
        (err) => ais.isAisSessionExpiredError(err),
      )
      ctx.assert.equal(observedExpiredCount, 1)

      await ctx.assert.rejects(
        () => observed.client.invoke('ORCH_500', {}),
        (err) => ais.isOutcomeUnknownError(err),
      )
      ctx.assert.equal(ctx.server.unexpectedRequests().length, 0)
    },
  })
}

/**
 * @param {DefinePackageWitness} definePackageWitness
 * @returns {PackageWitnessDefinition}
 */
function witnessRootTypedSenderAndIdentity(definePackageWitness) {
  return definePackageWitness({
    id: 'jde-ais-root-typed-sender-identity',
    symbols: [
      '@tamesystems/jde-ais#createTypedSender',
      '@tamesystems/jde-ais#sameIdentitySnapshot',
      '@tamesystems/jde-ais#withIdentity',
    ],
    async positive(ctx) {
      const ais = await loadAisRoot(ctx)
      const wire = await loadJdeWire(ctx)
      ctx.server.route('POST', '/jderest/orchestrator/ORCH_STOCK', () => ({
        status: 200,
        body: { jde__status: 'SUCCESS', qty: 12 },
      }))

      const op = wire.defineOperation({
        path: 'orchestrator/ORCH_STOCK',
        effect: 'read',
        encoding: 'tuples',
        inputs: {
          '~standard': {
            version: 1,
            vendor: 'witness',
            validate: (v) =>
              isRecord(v) && typeof v['item'] === 'string'
                ? { value: { item: v['item'] } }
                : { issues: [{ message: 'item required' }] },
          },
        },
        response: {
          '~standard': {
            version: 1,
            vendor: 'witness',
            validate: (v) =>
              isRecord(v) && typeof v['qty'] === 'number'
                ? { value: { qty: v['qty'] } }
                : { issues: [{ message: 'qty required' }] },
          },
        },
      })

      const client = makeTokenRestClient(ais, ctx.server.baseUrl)
      const sender = ais.createTypedSender(client, {
        capabilities: ['orchestrator'],
        requiredCapabilities: ['orchestrator'],
      })
      ctx.assert.equal(sender.fits(op, { item: 'ITEM-1' }), true)

      /** @type {IdentitySnapshot} */
      const expected = { userId: 'JDE', environment: 'JDV920', role: 'WAREHOUSE' }
      ctx.assert.equal(ais.sameIdentitySnapshot(expected, { ...expected }), true)

      const guarded = ais.withIdentity(sender, {
        expected,
        requiredRole: 'WAREHOUSE',
        getCurrentIdentity: () => expected,
      })
      guarded.assertCurrent()
      const reply = await guarded(op, { item: 'ITEM-1' })
      ctx.assert.equal(reply.qty, 12)
      ctx.assert.equal(ctx.server.unexpectedRequests().length, 0)
    },
    async negativeControl(ctx) {
      const ais = await loadAisRoot(ctx)
      const wire = await loadJdeWire(ctx)
      const client = makeTokenRestClient(ais, ctx.server.baseUrl)

      ctx.assert.throws(
        () => ais.createTypedSender(client, { requestBytesMax: 0 }),
        (err) => wire.isJdeConfigurationError(err),
      )

      const op = wire.defineOperation({
        path: 'orchestrator/ORCH_BLOCKED',
        effect: 'read',
        encoding: 'tuples',
        inputs: {
          '~standard': {
            version: 1,
            vendor: 'witness',
            validate: (v) =>
              isRecord(v) && typeof v['item'] === 'string'
                ? { value: { item: v['item'] } }
                : { issues: [{ message: 'item required' }] },
          },
        },
        response: {
          '~standard': {
            version: 1,
            vendor: 'witness',
            validate: (v) => ({ value: v }),
          },
        },
      })

      const missingCapSender = ais.createTypedSender(client, {
        capabilities: [],
        requiredCapabilities: ['missing-cap'],
      })
      await ctx.assert.rejects(
        () => missingCapSender(op, { item: 'X' }),
        (err) => wire.isJdeConfigurationError(err) && err.dispatch === 'not-sent',
      )

      /** @type {IdentitySnapshot} */
      const expected = { userId: 'JDE', environment: 'JDV920', role: 'WAREHOUSE' }
      ctx.assert.equal(
        ais.sameIdentitySnapshot({ userId: 'OTHER', environment: 'JDV920' }, expected),
        false,
      )

      /** @type {IdentitySnapshot | undefined} */
      let live = undefined
      const guarded = ais.withIdentity(ais.createTypedSender(client), {
        expected,
        requiredRole: 'WAREHOUSE',
        getCurrentIdentity: () => live,
      })
      await ctx.assert.rejects(
        () => guarded(op, { item: 'X' }),
        (err) => ais.isAisSessionExpiredError(err),
      )

      live = { userId: 'JDE', environment: 'JDV920', role: 'VIEWER' }
      ctx.assert.throws(() => guarded.assertCurrent(), /role|permission|authority|identity/i)
      ctx.assert.equal(ctx.server.requests().length, 0)
      ctx.assert.equal(ctx.server.unexpectedRequests().length, 0)
    },
  })
}

/**
 * @param {DefinePackageWitness} definePackageWitness
 * @returns {PackageWitnessDefinition}
 */
function witnessAppStackSubpath(definePackageWitness) {
  return definePackageWitness({
    id: 'jde-ais-app-stack',
    symbols: [
      '@tamesystems/jde-ais/app-stack#APP_STACK_SERVICE',
      '@tamesystems/jde-ais/app-stack#executeAisAppStack',
    ],
    async positive(ctx) {
      const ais = await loadAisRoot(ctx)
      const appStack = await loadAisAppStack(ctx)
      ctx.assert.equal(appStack.APP_STACK_SERVICE, '/appstack.ais')

      const client = makeTokenRestClient(ais, ctx.server.baseUrl)
      const res = await appStack.executeAisAppStack(client, {
        action: 'open',
        formRequest: { formName: 'P01012_W01012B', formServiceAction: 'R' },
      })
      ctx.assert.equal(res.stackId, 1)
      ctx.assert.equal(res.stateId, 1)
      ctx.assert.equal(res.rid, 'fake-rid-1')
      ctx.assert.equal(res.currentApp, 'P01012_W01012B')
      ctx.assert.equal(res.formResult.title, 'Work With Addresses')
      ctx.assert.equal(ctx.server.unexpectedRequests().length, 0)
    },
    async negativeControl(ctx) {
      const ais = await loadAisRoot(ctx)
      const appStack = await loadAisAppStack(ctx)
      const wire = await loadJdeWire(ctx)

      await ctx.assert.rejects(
        () => appStack.executeAisAppStack(makeInvokeOnlyClient(), { action: 'close', stackId: 1 }),
        (err) => wire.isJdeConfigurationError(err),
      )

      ctx.server.route('POST', '/jderest/v2/appstack', () => ({
        status: 444,
        body: { message: 'Session Expired' },
      }))
      const client = makeTokenRestClient(ais, ctx.server.baseUrl)
      await ctx.assert.rejects(
        () => appStack.executeAisAppStack(client, { action: 'execute', stackId: 1, stateId: 1 }),
        (err) => ais.isAisSessionExpiredError(err),
      )
      ctx.assert.equal(ctx.server.unexpectedRequests().length, 0)
    },
  })
}

/**
 * @param {DefinePackageWitness} definePackageWitness
 * @returns {PackageWitnessDefinition}
 */
function witnessAuthTokenSubpath(definePackageWitness) {
  return definePackageWitness({
    id: 'jde-ais-auth-token',
    symbols: [
      '@tamesystems/jde-ais/auth#AIS_AUTH_REQUEST_BYTES_MAX',
      '@tamesystems/jde-ais/auth#AIS_AUTH_RESPONSE_BYTES_MAX',
      '@tamesystems/jde-ais/auth#AIS_AUTH_TIMEOUT_MS',
      '@tamesystems/jde-ais/auth#AisAuthError',
      '@tamesystems/jde-ais/auth#AisSessionExpiredError',
      '@tamesystems/jde-ais/auth#createAisTokenAuthClient',
      '@tamesystems/jde-ais/auth#isAisAuthError',
      '@tamesystems/jde-ais/auth#isAisSessionExpiredError',
      '@tamesystems/jde-ais/auth#parseAisTokenSession',
    ],
    async positive(ctx) {
      const auth = await loadAisAuth(ctx)
      ctx.assert.equal(auth.AIS_AUTH_TIMEOUT_MS, 20_000)
      ctx.assert.equal(auth.AIS_AUTH_REQUEST_BYTES_MAX, 16_384)
      ctx.assert.equal(auth.AIS_AUTH_RESPONSE_BYTES_MAX, 65_536)

      const err = new auth.AisAuthError('network', 'Down', { dispatch: 'sent' })
      const exp = new auth.AisSessionExpiredError('Gone', 444)
      ctx.assert.equal(auth.isAisAuthError(err), true)
      ctx.assert.equal(auth.isAisSessionExpiredError(exp), true)

      ctx.server.route('POST', '/jderest/v2/tokenrequest/validate', () => ({
        status: 200,
        body: { isValidSession: true },
      }))

      const client = auth.createAisTokenAuthClient({
        baseUrl: ctx.server.baseUrl,
        allowInsecureHttp: true,
        deviceName: 'witness-handheld',
        environment: 'JDV920',
      })
      const session = await client.login({ username: 'JDE', password: 'secret' })
      ctx.assert.equal(session.token, 'fake-ais-token-001')
      ctx.assert.equal(session.user.userId, 'JDE')
      ctx.assert.equal(await client.validate(session), true)

      const restored = auth.parseAisTokenSession(JSON.parse(JSON.stringify(session)), {
        allowInsecureHttp: true,
      })
      ctx.assert.equal(restored.token, session.token)
      await client.logout(restored)
      ctx.assert.equal(ctx.server.unexpectedRequests().length, 0)
    },
    async negativeControl(ctx) {
      const auth = await loadAisAuth(ctx)
      ctx.assert.throws(
        () =>
          auth.createAisTokenAuthClient({
            baseUrl: ctx.server.baseUrl,
            allowInsecureHttp: true,
            deviceName: '   ',
          }),
        (err) => auth.isAisAuthError(err) && err.code === 'configuration',
      )
      ctx.assert.throws(
        () => auth.parseAisTokenSession({ version: 2 }),
        (err) => auth.isAisAuthError(err) && err.code === 'configuration',
      )

      ctx.server.route('POST', '/jderest/v2/tokenrequest', () => ({
        status: 401,
        body: { message: 'Invalid credentials' },
      }))
      ctx.server.route('POST', '/jderest/v2/tokenrequest/validate', () => ({
        status: 444,
        body: { message: 'Expired' },
      }))
      ctx.server.route('POST', '/jderest/v2/tokenrequest/logout', () => ({
        status: 500,
        body: { message: 'Logout error' },
      }))

      const client = auth.createAisTokenAuthClient({
        baseUrl: ctx.server.baseUrl,
        allowInsecureHttp: true,
        deviceName: 'witness-handheld',
      })
      await ctx.assert.rejects(
        () => client.login({ username: 'JDE', password: 'wrong' }),
        (err) => auth.isAisAuthError(err) && err.code === 'credentials',
      )
      const session = makeTokenSession(ctx.server.baseUrl)
      ctx.assert.equal(await client.validate(session), false)
      await ctx.assert.rejects(
        () => client.logout(session),
        (err) => auth.isAisAuthError(err) && err.code === 'protocol',
      )
      ctx.assert.equal(ctx.server.unexpectedRequests().length, 0)
    },
  })
}

/**
 * @param {DefinePackageWitness} definePackageWitness
 * @returns {PackageWitnessDefinition}
 */
function witnessAuthOidcSubpath(definePackageWitness) {
  return definePackageWitness({
    id: 'jde-ais-auth-oidc',
    symbols: [
      '@tamesystems/jde-ais/auth#createOidcTokenManager',
      '@tamesystems/jde-ais/auth#decodeJwtClaims',
      '@tamesystems/jde-ais/auth#discoverOidcProvider',
      '@tamesystems/jde-ais/auth#exchangeOidcAuthorizationCode',
      '@tamesystems/jde-ais/auth#extractOidcUser',
      '@tamesystems/jde-ais/auth#refreshOidcTokens',
    ],
    async positive(ctx) {
      const auth = await loadAisAuth(ctx)
      const idToken = makeUnsignedJwt({
        sub: 'sub-9',
        jde_user: 'JDE_OIDC',
        name: 'OIDC Operator',
      })
      const claims = auth.decodeJwtClaims(idToken)
      ctx.assert.equal(claims?.['jde_user'], 'JDE_OIDC')

      const identity = auth.extractOidcUser(
        { idToken, accessToken: 'acc' },
        { environment: 'JDV920' },
      )
      ctx.assert.equal(identity.displayOnly, true)
      ctx.assert.equal(identity.userId, 'JDE_OIDC')

      const issuer = `${ctx.server.baseUrl}/oidc`
      ctx.server.route('GET', '/oidc/.well-known/openid-configuration', () => ({
        status: 200,
        body: {
          issuer,
          authorization_endpoint: `${issuer}/authorize`,
          token_endpoint: `${issuer}/token`,
        },
      }))
      ctx.server.route('POST', '/oidc/token', (req) => {
        const isRefresh = req.body.includes('grant_type=refresh_token')
        return {
          status: 200,
          body: {
            access_token: isRefresh ? 'rotated-access' : 'initial-access',
            refresh_token: isRefresh ? 'rotated-refresh' : 'initial-refresh',
            id_token: idToken,
            token_type: 'Bearer',
            expires_in: 3_600,
          },
        }
      })

      const doc = await auth.discoverOidcProvider(issuer, { allowInsecureHttp: true })
      ctx.assert.equal(doc.tokenEndpoint, `${issuer}/token`)

      const exchanged = await auth.exchangeOidcAuthorizationCode({
        tokenEndpoint: doc.tokenEndpoint,
        clientId: 'client-1',
        code: 'code-1',
        codeVerifier: 'verifier-1',
        redirectUri: 'rondo://callback',
        allowInsecureHttp: true,
        now: () => 1_000_000,
      })
      ctx.assert.equal(exchanged.tokens.accessToken, 'initial-access')
      ctx.assert.equal(exchanged.user.userId, 'JDE_OIDC')

      const refreshed = await auth.refreshOidcTokens({
        tokenEndpoint: doc.tokenEndpoint,
        clientId: 'client-1',
        refreshToken: 'initial-refresh',
        allowInsecureHttp: true,
        now: () => 2_000_000,
      })
      ctx.assert.equal(refreshed.accessToken, 'rotated-access')

      let updatedCount = 0
      const manager = auth.createOidcTokenManager({
        tokenEndpoint: doc.tokenEndpoint,
        clientId: 'client-1',
        initialTokens: { ...exchanged.tokens, expiresAt: 1_000_010 },
        refreshSkewMs: 60_000,
        allowInsecureHttp: true,
        now: () => 1_000_000,
        onTokensUpdated: () => {
          updatedCount += 1
        },
      })
      ctx.assert.equal(await manager.getAccessToken(), 'rotated-access')
      ctx.assert.equal(updatedCount, 1)
      ctx.assert.equal(manager.currentTokens().accessToken, 'rotated-access')
      ctx.assert.equal(ctx.server.unexpectedRequests().length, 0)
    },
    async negativeControl(ctx) {
      const auth = await loadAisAuth(ctx)
      ctx.assert.equal(auth.decodeJwtClaims('not-a-jwt'), undefined)

      const issuer = `${ctx.server.baseUrl}/oidc`
      ctx.server.route('GET', '/oidc/.well-known/openid-configuration', () => ({
        status: 200,
        body: {
          issuer: 'https://wrong-issuer.example',
          authorization_endpoint: `${issuer}/authorize`,
          token_endpoint: `${issuer}/token`,
        },
      }))
      ctx.server.route('POST', '/oidc/token', () => ({
        status: 400,
        body: { error: 'invalid_grant', error_description: 'Refresh token revoked' },
      }))

      await ctx.assert.rejects(
        () => auth.discoverOidcProvider(issuer, { allowInsecureHttp: true }),
        (err) => auth.isAisAuthError(err) && err.code === 'configuration',
      )
      await ctx.assert.rejects(
        () =>
          auth.refreshOidcTokens({
            tokenEndpoint: `${issuer}/token`,
            clientId: 'client-1',
            refreshToken: 'revoked',
            allowInsecureHttp: true,
          }),
        (err) => auth.isAisSessionExpiredError(err),
      )

      let expiredNotified = 0
      const manager = auth.createOidcTokenManager({
        tokenEndpoint: `${issuer}/token`,
        clientId: 'client-1',
        initialTokens: { accessToken: 'stale', tokenType: 'Bearer', expiresAt: 1_000 },
        allowInsecureHttp: true,
        now: () => 2_000,
        onSessionExpired: () => {
          expiredNotified += 1
        },
      })
      await ctx.assert.rejects(
        () => manager.getAccessToken(),
        (err) => auth.isAisSessionExpiredError(err),
      )
      ctx.assert.equal(expiredNotified, 1)
      ctx.assert.equal(ctx.server.unexpectedRequests().length, 0)
    },
  })
}

/**
 * @param {DefinePackageWitness} definePackageWitness
 * @returns {PackageWitnessDefinition}
 */
function witnessAuthOidcVerifySubpath(definePackageWitness) {
  return definePackageWitness({
    id: 'jde-ais-auth-oidc-verify',
    symbols: [
      '@tamesystems/jde-ais/auth#fetchOidcJwks',
      '@tamesystems/jde-ais/auth#verifyOidcIdToken',
    ],
    async positive(ctx) {
      const auth = await loadAisAuth(ctx)
      const issuer = `${ctx.server.baseUrl}/oidc`
      const keyPair = await crypto.subtle.generateKey(
        { name: 'ECDSA', namedCurve: 'P-256' },
        true,
        ['sign', 'verify'],
      )
      const pubJwk = {
        ...(await crypto.subtle.exportKey('jwk', keyPair.publicKey)),
        kid: 'witness-k1',
        use: 'sig',
        alg: 'ES256',
      }
      ctx.server.route('GET', '/oidc/.well-known/jwks.json', () => ({
        status: 200,
        body: { keys: [pubJwk] },
      }))
      const enc = (v) => Buffer.from(JSON.stringify(v), 'utf8').toString('base64url')
      const hdr = enc({ alg: 'ES256', typ: 'JWT', kid: 'witness-k1' })
      const body = enc({
        iss: issuer,
        aud: 'client-1',
        sub: 'sub-9',
        jde_user: 'JDE_OIDC',
        exp: 2_000,
        iat: 1_000,
        nonce: 'nonce-1',
      })
      const sig = await crypto.subtle.sign(
        { name: 'ECDSA', hash: 'SHA-256' },
        keyPair.privateKey,
        new TextEncoder().encode(`${hdr}.${body}`),
      )
      const signedJwt = `${hdr}.${body}.${Buffer.from(sig).toString('base64url')}`
      const jwks = await auth.fetchOidcJwks(`${issuer}/.well-known/jwks.json`, {
        allowInsecureHttp: true,
      })
      ctx.assert.equal(jwks.keys.length, 1)
      const verified = await auth.verifyOidcIdToken({
        idToken: signedJwt,
        expectedIssuer: issuer,
        expectedAudience: 'client-1',
        expectedNonce: 'nonce-1',
        jwks,
        now: () => 1_500_000,
      })
      ctx.assert.equal(verified.userId, 'JDE_OIDC')
      ctx.assert.equal(ctx.server.unexpectedRequests().length, 0)
    },
    async negativeControl(ctx) {
      const auth = await loadAisAuth(ctx)
      const issuer = `${ctx.server.baseUrl}/oidc`
      await ctx.assert.rejects(
        () =>
          auth.verifyOidcIdToken({
            idToken: makeUnsignedJwt({ iss: issuer, aud: 'client-1', sub: 'sub-9', exp: 2_000 }),
            expectedIssuer: issuer,
            expectedAudience: 'client-1',
            jwks: { keys: [] },
            now: () => 1_500_000,
          }),
        (err) => auth.isAisAuthError(err),
      )
      ctx.assert.equal(ctx.server.unexpectedRequests().length, 0)
    },
  })
}

/**
 * @param {DefinePackageWitness} definePackageWitness
 * @returns {PackageWitnessDefinition}
 */
function witnessDataServiceSubpath(definePackageWitness) {
  return definePackageWitness({
    id: 'jde-ais-data-service',
    symbols: [
      '@tamesystems/jde-ais/data-service#DATA_SERVICE',
      '@tamesystems/jde-ais/data-service#DATA_SERVICE_NEXT',
      '@tamesystems/jde-ais/data-service#extractNextPageHref',
      '@tamesystems/jde-ais/data-service#fetchDataServiceNextPage',
    ],
    async positive(ctx) {
      const ais = await loadAisRoot(ctx)
      const ds = await loadAisDataService(ctx)
      ctx.assert.equal(ds.DATA_SERVICE, '/dataservice.ais')
      ctx.assert.equal(ds.DATA_SERVICE_NEXT, '/dataservice/next.ais')

      const href = ds.extractNextPageHref({
        fs_DATABROWSE_F0101: {
          links: [{ rel: 'next', href: '/jderest/v2/dataservice/next?stackId=9&token=evil' }],
        },
      })
      ctx.assert.equal(href, '/jderest/v2/dataservice/next?stackId=9&token=evil')

      ctx.server.route('GET', '/jderest/v2/dataservice/next', (req) => ({
        status: 200,
        body: { query: req.query, rows: [{ an8: 1001 }] },
      }))

      const client = makeTokenRestClient(ais, ctx.server.baseUrl)
      const next = await ds.fetchDataServiceNextPage(client, href ?? '')
      ctx.assert.equal(isRecord(next) && typeof next['query'] === 'string', true)
      if (isRecord(next) && typeof next['query'] === 'string') {
        ctx.assert.equal(next['query'].includes('stackId=9'), true)
        ctx.assert.equal(next['query'].includes('token=evil'), false)
      }
      ctx.assert.equal(ctx.server.unexpectedRequests().length, 0)
    },
    async negativeControl(ctx) {
      const ais = await loadAisRoot(ctx)
      const ds = await loadAisDataService(ctx)
      ctx.assert.equal(ds.extractNextPageHref(null), undefined)
      ctx.assert.equal(ds.extractNextPageHref({ links: [{ rel: 'prev', href: '/x' }] }), undefined)

      const client = makeTokenRestClient(ais, ctx.server.baseUrl)
      await ctx.assert.rejects(
        () => ds.fetchDataServiceNextPage(client, 'invalid-link-without-query'),
        /no valid query/i,
      )

      ctx.server.route('GET', '/jderest/v2/dataservice/next', () => ({
        status: 500,
        body: { message: 'Cursor failed' },
      }))
      await ctx.assert.rejects(
        () => ds.fetchDataServiceNextPage(client, 'stackId=9'),
        (err) => ais.isOutcomeUnknownError(err),
      )
      ctx.assert.equal(ctx.server.unexpectedRequests().length, 0)
    },
  })
}

/**
 * @param {DefinePackageWitness} definePackageWitness
 * @returns {PackageWitnessDefinition}
 */
function witnessDevProxySubpath(definePackageWitness) {
  return definePackageWitness({
    id: 'jde-ais-dev-proxy',
    symbols: [
      '@tamesystems/jde-ais/dev-proxy#createHttpOrchestrationClient',
      '@tamesystems/jde-ais/dev-proxy#parseDevProxy',
      '@tamesystems/jde-ais/dev-proxy#parseLink',
      '@tamesystems/jde-ais/dev-proxy#parseProxyPath',
      '@tamesystems/jde-ais/dev-proxy#readSetting',
    ],
    async positive(ctx) {
      const proxy = await loadAisDevProxy(ctx)
      const env = {
        VITE_AIS_PROXY_PATH: '/ais',
        AIS_URL: 'https://ais.example.com',
        AIS_USERNAME: 'JDE',
        AIS_PASSWORD: 'secret',
        AIS_INSECURE_TLS: 'false',
      }
      ctx.assert.equal(proxy.readSetting({ A: '  hello  ' }, 'A'), 'hello')
      ctx.assert.equal(proxy.parseLink(env, 'AIS_URL'), 'https://ais.example.com')
      ctx.assert.equal(proxy.parseProxyPath(env), '/ais')
      const parsed = proxy.parseDevProxy(env)
      ctx.assert.deepEqual(parsed, {
        path: '/ais',
        target: 'https://ais.example.com',
        insecureTls: false,
        auth: 'JDE:secret',
      })

      ctx.server.route('POST', '/ais/ORCH_PROXY', () => ({
        status: 200,
        body: { jde__status: 'SUCCESS', via: 'proxy' },
      }))
      ctx.server.route('POST', '/ais/__jderest/discover', () => ({
        status: 200,
        body: { orchestrations: [{ name: 'ORCH_PROXY', description: 'Proxy', inputs: [] }] },
      }))
      ctx.server.route('GET', '/ais/__jderest/v2/defaultconfig', () => ({
        status: 200,
        body: { aisVersion: '9.2.8.0', capabilityList: [{ name: 'grid' }] },
      }))

      const client = proxy.createHttpOrchestrationClient(ctx.server.url('/ais/'))
      const reply = await client.invoke('ORCH_PROXY', { inputs: [] })
      ctx.assert.equal(isRecord(reply) && reply['via'], 'proxy')
      const discovered = await client.discover?.()
      ctx.assert.equal(discovered?.length, 1)
      const caps = await client.capabilities?.()
      ctx.assert.equal(caps?.aisVersion, '9.2.8.0')
      ctx.assert.equal(ctx.server.unexpectedRequests().length, 0)
    },
    async negativeControl(ctx) {
      const ais = await loadAisRoot(ctx)
      const proxy = await loadAisDevProxy(ctx)
      ctx.assert.equal(proxy.readSetting({ A: '   ' }, 'A'), undefined)
      ctx.assert.throws(() => proxy.parseLink({ U: 'ftp://bad' }, 'U'), /http or https/i)
      ctx.assert.throws(() => proxy.parseProxyPath({ VITE_AIS_PROXY_PATH: '/ais/' }), /trailing/i)
      ctx.assert.throws(() => proxy.parseDevProxy({ VITE_AIS_PROXY_PATH: '/ais' }), /AIS_URL/i)
      ctx.assert.throws(
        () =>
          proxy.parseDevProxy({
            VITE_AIS_PROXY_PATH: '/ais',
            AIS_URL: 'https://ais.example.com',
            AIS_USERNAME: 'JDE',
          }),
        /AIS_PASSWORD/i,
      )

      ctx.server.route('POST', '/ais/ORCH_444', () => ({
        status: 444,
        body: { message: 'Session Expired' },
      }))
      ctx.server.route('POST', '/ais/ORCH_502', () => ({
        status: 502,
        body: { message: 'Bad Gateway' },
      }))

      const client = proxy.createHttpOrchestrationClient(ctx.server.url('/ais/'))
      await ctx.assert.rejects(() => client.invoke('..', {}), /Invalid orchestration name/i)
      await ctx.assert.rejects(
        () => client.invoke('ORCH_444', {}),
        (err) => ais.isAisSessionExpiredError(err),
      )
      await ctx.assert.rejects(
        () => client.invoke('ORCH_502', {}),
        (err) => ais.isOutcomeUnknownError(err),
      )
      ctx.assert.equal(ctx.server.unexpectedRequests().length, 0)
    },
  })
}

/**
 * @param {DefinePackageWitness} definePackageWitness
 * @returns {PackageWitnessDefinition}
 */
function witnessDiscoverSubpath(definePackageWitness) {
  return definePackageWitness({
    id: 'jde-ais-discover',
    symbols: [
      '@tamesystems/jde-ais/discover#CAPABILITIES_SERVICE',
      '@tamesystems/jde-ais/discover#DISCOVER_SERVICE',
      '@tamesystems/jde-ais/discover#SERVICE_VERSION_2',
      '@tamesystems/jde-ais/discover#SERVICE_VERSION_3',
      '@tamesystems/jde-ais/discover#parseCapabilitiesResponse',
      '@tamesystems/jde-ais/discover#parseDiscoverResponse',
      '@tamesystems/jde-ais/discover#resolveDiscoveredOrchestration',
    ],
    async positive(ctx) {
      const discover = await loadAisDiscover(ctx)
      ctx.assert.equal(discover.DISCOVER_SERVICE, '/discover.ais')
      ctx.assert.equal(discover.CAPABILITIES_SERVICE, '/capabilities.ais')
      ctx.assert.equal(discover.SERVICE_VERSION_2, 'v2')
      ctx.assert.equal(discover.SERVICE_VERSION_3, 'v3')

      const caps = discover.parseCapabilitiesResponse({
        aisVersion: '9.2.8.0',
        keepJasSessionOpen: true,
        capabilityList: [{ name: 'grid' }, { name: 'orchestrator' }],
      })
      ctx.assert.equal(caps.aisVersion, '9.2.8.0')
      ctx.assert.deepEqual(caps.capabilities, ['grid', 'orchestrator'])

      const list = discover.parseDiscoverResponse({
        orchestrations: [
          {
            name: 'Order Lookup',
            omwObjectName: 'ORCH_ORD',
            description: 'Find sales orders',
            inputFormat: 'JDE Standard',
            inputs: [{ name: 'orderNo', type: 'String', required: true }],
            outputs: [{ name: 'status', type: 'String' }],
          },
        ],
      })
      ctx.assert.equal(list.length, 1)
      const found = discover.resolveDiscoveredOrchestration(list, { omwObjectName: 'ORCH_ORD' })
      ctx.assert.equal(found.status, 'found')
    },
    async negativeControl(ctx) {
      const discover = await loadAisDiscover(ctx)
      ctx.assert.deepEqual(discover.parseCapabilitiesResponse(null).capabilities, [])
      ctx.assert.deepEqual(
        discover.parseDiscoverResponse({ orchestrations: [null, { name: '' }, 42] }),
        [],
      )
      const list = discover.parseDiscoverResponse({
        orchestrations: [
          { name: 'Same', omwObjectName: 'ORCH_1', inputs: [] },
          { name: 'Same', omwObjectName: 'ORCH_2', inputs: [] },
        ],
      })
      ctx.assert.equal(
        discover.resolveDiscoveredOrchestration(list, { name: 'None' }).status,
        'not_found',
      )
      ctx.assert.equal(
        discover.resolveDiscoveredOrchestration(list, { name: 'Same' }).status,
        'ambiguous',
      )
    },
  })
}

/**
 * @param {DefinePackageWitness} definePackageWitness
 * @returns {PackageWitnessDefinition}
 */
function witnessFormServiceSubpath(definePackageWitness) {
  return definePackageWitness({
    id: 'jde-ais-form-service',
    symbols: [
      '@tamesystems/jde-ais/form-service#FORM_SERVICE',
      '@tamesystems/jde-ais/form-service#callAisFormService',
      '@tamesystems/jde-ais/form-service#parseAisFormServiceResponse',
    ],
    async positive(ctx) {
      const ais = await loadAisRoot(ctx)
      const fsMod = await loadAisFormService(ctx)
      ctx.assert.equal(fsMod.FORM_SERVICE, '/formservice.ais')

      ctx.server.route('POST', '/jderest/v2/formservice', () => ({
        status: 200,
        body: {
          fs_P01012_W01012B: {
            title: 'Work With Addresses',
            data: {
              txtSearchType_54: { value: 'C' },
              gridData: { rowset: [{ z_AN8_19: { value: '4242' } }] },
            },
            errors: [],
            warnings: [{ CODE: 'W01', TITLE: 'Heads up', DESC: 'Minor warning' }],
          },
        },
      }))

      const client = makeTokenRestClient(ais, ctx.server.baseUrl)
      const res = await fsMod.callAisFormService(client, {
        formName: 'P01012_W01012B',
        formServiceAction: 'R',
        version: 'ZJDE0001',
      })
      ctx.assert.equal(res.title, 'Work With Addresses')
      ctx.assert.equal(res.fields['txtSearchType_54'], 'C')
      ctx.assert.equal(res.rows.length, 1)
      ctx.assert.equal(res.warnings.length, 1)

      const reparsed = fsMod.parseAisFormServiceResponse(res.raw, 'P01012_W01012B')
      ctx.assert.equal(reparsed.rows[0]?.['z_AN8_19'], '4242')
      ctx.assert.equal(ctx.server.unexpectedRequests().length, 0)
    },
    async negativeControl(ctx) {
      const ais = await loadAisRoot(ctx)
      const fsMod = await loadAisFormService(ctx)
      const wire = await loadJdeWire(ctx)

      const withErrors = fsMod.parseAisFormServiceResponse(
        {
          fs_P01012_W01012B: {
            title: 'Work With Addresses',
            errors: [{ CODE: '0002', TITLE: 'Invalid Address', DESC: 'Address not found' }],
            sysErrors: [{ CODE: 'SYS1', TITLE: 'System Failure', DESC: 'JAS fault' }],
          },
        },
        'P01012_W01012B',
      )
      ctx.assert.equal(withErrors.errors.length, 1)
      ctx.assert.equal(withErrors.sysErrors.length, 1)

      await ctx.assert.rejects(
        () =>
          fsMod.callAisFormService(makeInvokeOnlyClient(), {
            formName: 'P01012_W01012B',
            formServiceAction: 'R',
          }),
        (err) => wire.isJdeConfigurationError(err),
      )

      ctx.server.route('POST', '/jderest/v2/formservice', () => ({
        status: 444,
        body: { message: 'Session Expired' },
      }))
      const client = makeTokenRestClient(ais, ctx.server.baseUrl)
      await ctx.assert.rejects(
        () =>
          fsMod.callAisFormService(client, {
            formName: 'P01012_W01012B',
            formServiceAction: 'R',
          }),
        (err) => ais.isAisSessionExpiredError(err),
      )
      ctx.assert.equal(ctx.server.unexpectedRequests().length, 0)
    },
  })
}

/**
 * @param {DefinePackageWitness} definePackageWitness
 * @returns {PackageWitnessDefinition}
 */
function witnessJargonAndUdcSubpaths(definePackageWitness) {
  return definePackageWitness({
    id: 'jde-ais-jargon-udc',
    symbols: [
      '@tamesystems/jde-ais/jargon#JARGON_SERVICE',
      '@tamesystems/jde-ais/jargon#fetchJargonLabels',
      '@tamesystems/jde-ais/udc#fetchUdcOptions',
    ],
    async positive(ctx) {
      const ais = await loadAisRoot(ctx)
      const jargon = await loadAisJargon(ctx)
      const udc = await loadAisUdc(ctx)
      ctx.assert.equal(jargon.JARGON_SERVICE, '/jargonservice.ais')

      ctx.server.route('POST', '/jderest/v2/jargonservice', () => ({
        status: 200,
        body: {
          requestedItems: [
            { szDict: 'MCU', colTitle: 'Branch / Plant' },
            { szDict: 'LITM', rowDescription: '2nd Item Number' },
          ],
        },
      }))
      ctx.server.route('POST', '/jderest/v2/dataservice', () => ({
        status: 200,
        body: {
          fs_DATABROWSE_F0005: {
            data: {
              gridData: {
                rowset: [
                  { F0005_KY: { value: ' ' }, F0005_DL01: 'Released' },
                  { F0005_KY: { value: 'H' }, F0005_DL01: 'On Hold', F0005_DL02: 'QA' },
                ],
              },
            },
          },
        },
      }))

      const client = makeTokenRestClient(ais, ctx.server.baseUrl)
      const labels = await jargon.fetchJargonLabels(client, ['F41021.MCU', 'F4101_LITM'], '41')
      ctx.assert.deepEqual(labels, { MCU: 'Branch / Plant', LITM: '2nd Item Number' })

      const options = await udc.fetchUdcOptions(client, '41', 'L')
      ctx.assert.equal(options.length, 2)
      ctx.assert.equal(options[0]?.code, ' ')
      ctx.assert.equal(options[1]?.description2, 'QA')
      ctx.assert.equal(ctx.server.unexpectedRequests().length, 0)
    },
    async negativeControl(ctx) {
      const ais = await loadAisRoot(ctx)
      const jargon = await loadAisJargon(ctx)
      const udc = await loadAisUdc(ctx)
      const wire = await loadJdeWire(ctx)

      const client = makeTokenRestClient(ais, ctx.server.baseUrl)
      ctx.assert.deepEqual(await jargon.fetchJargonLabels(client, ['!', '']), {})
      ctx.assert.deepEqual(await udc.fetchUdcOptions(client, '', 'L'), [])
      ctx.assert.equal(ctx.server.requests().length, 0)

      await ctx.assert.rejects(
        () => jargon.fetchJargonLabels(makeInvokeOnlyClient(), ['MCU']),
        (err) => wire.isJdeConfigurationError(err),
      )

      ctx.server.route('POST', '/jderest/v2/dataservice', () => ({
        status: 444,
        body: { message: 'Session Expired' },
      }))
      await ctx.assert.rejects(
        () => udc.fetchUdcOptions(client, '41', 'L'),
        (err) => ais.isAisSessionExpiredError(err),
      )
      ctx.assert.equal(ctx.server.unexpectedRequests().length, 0)
    },
  })
}

/**
 * @param {DefinePackageWitness} definePackageWitness
 * @returns {PackageWitnessDefinition}
 */
function witnessMediaObjectsSubpath(definePackageWitness) {
  return definePackageWitness({
    id: 'jde-ais-media-objects',
    symbols: [
      '@tamesystems/jde-ais/media-objects#MEDIA_OBJECT_ADDTEXT_SERVICE',
      '@tamesystems/jde-ais/media-objects#MEDIA_OBJECT_DOWNLOAD_SERVICE',
      '@tamesystems/jde-ais/media-objects#MEDIA_OBJECT_LIST_SERVICE',
      '@tamesystems/jde-ais/media-objects#MEDIA_OBJECT_TEXT_SERVICE',
      '@tamesystems/jde-ais/media-objects#MEDIA_OBJECT_UPLOAD_SERVICE',
      '@tamesystems/jde-ais/media-objects#addMediaObjectText',
      '@tamesystems/jde-ais/media-objects#buildBinaryDataUri',
      '@tamesystems/jde-ais/media-objects#bytesToBase64',
      '@tamesystems/jde-ais/media-objects#classifyMediaObjectTextReply',
      '@tamesystems/jde-ais/media-objects#classifyMediaObjectUploadReply',
      '@tamesystems/jde-ais/media-objects#downloadMediaObjectFile',
      '@tamesystems/jde-ais/media-objects#getMediaObjectText',
      '@tamesystems/jde-ais/media-objects#listMediaObjects',
      '@tamesystems/jde-ais/media-objects#uploadMediaObjectFile',
    ],
    async positive(ctx) {
      const ais = await loadAisRoot(ctx)
      const mo = await loadAisMediaObjects(ctx)
      ctx.assert.equal(mo.MEDIA_OBJECT_LIST_SERVICE, '/file/list.ais')
      ctx.assert.equal(mo.MEDIA_OBJECT_TEXT_SERVICE, '/file/gettext.ais')
      ctx.assert.equal(mo.MEDIA_OBJECT_ADDTEXT_SERVICE, '/file/addtext.ais')
      ctx.assert.equal(mo.MEDIA_OBJECT_UPLOAD_SERVICE, '/file/upload.ais')
      ctx.assert.equal(mo.MEDIA_OBJECT_DOWNLOAD_SERVICE, '/file/download.ais')

      const sampleBytes = new Uint8Array([72, 105])
      ctx.assert.equal(mo.bytesToBase64(sampleBytes), 'SGk=')
      ctx.assert.equal(
        mo.buildBinaryDataUri(sampleBytes, 'text/plain'),
        'data:text/plain;base64,SGk=',
      )
      ctx.assert.equal(
        mo.classifyMediaObjectTextReply({ addTextStatus: 'Success' }).outcome,
        'confirmed',
      )
      ctx.assert.equal(mo.classifyMediaObjectUploadReply({ sequence: 3 }).outcome, 'confirmed')

      ctx.server.route('POST', '/jderest/v2/file/list', () => ({
        status: 200,
        body: { mediaObjects: [{ sequence: 1, itemName: 'photo.png', moType: 'FILE' }] },
      }))
      ctx.server.route('POST', '/jderest/v2/file/gettext', () => ({
        status: 200,
        body: { text: 'Dock note 1' },
      }))
      ctx.server.route('POST', '/jderest/v2/file/addtext', () => ({
        status: 200,
        body: { addTextStatus: 'Success' },
      }))
      ctx.server.route('POST', '/jderest/v2/file/upload', () => ({
        status: 200,
        body: { sequence: 2, file: 'photo.png' },
      }))
      ctx.server.route('POST', '/jderest/v2/file/download', () => ({
        status: 200,
        headers: {
          'content-type': 'image/png',
          'content-disposition': 'attachment; filename="photo.png"',
        },
        body: 'PNGDATA',
      }))

      const client = makeTokenRestClient(ais, ctx.server.baseUrl)
      const list = await mo.listMediaObjects(client, 'GT4211A', ['1001'])
      ctx.assert.equal(list[0]?.name, 'photo.png')
      ctx.assert.equal(await mo.getMediaObjectText(client, 'GT4211A', ['1001']), 'Dock note 1')
      const added = await mo.addMediaObjectText(client, 'GT4211A', ['1001'], 'Inspected')
      ctx.assert.equal(mo.classifyMediaObjectTextReply(added).outcome, 'confirmed')
      const uploaded = await mo.uploadMediaObjectFile(client, {
        moStructure: 'GT4211A',
        moKey: ['1001'],
        fileName: 'photo.png',
        mimeType: 'image/png',
        bytes: sampleBytes,
      })
      ctx.assert.equal(uploaded.outcome, 'confirmed')
      ctx.assert.equal(uploaded.sequence, 2)
      const downloaded = await mo.downloadMediaObjectFile(client, {
        moStructure: 'GT4211A',
        moKey: ['1001'],
        sequence: 2,
        fileName: 'photo.png',
      })
      ctx.assert.equal(downloaded.fileName, 'photo.png')
      ctx.assert.equal(downloaded.dataUri.startsWith('data:image/png;base64,'), true)
      ctx.assert.equal(ctx.server.unexpectedRequests().length, 0)
    },
    async negativeControl(ctx) {
      const ais = await loadAisRoot(ctx)
      const mo = await loadAisMediaObjects(ctx)
      ctx.assert.equal(mo.classifyMediaObjectTextReply({}).outcome, 'uncertain')
      ctx.assert.equal(
        mo.classifyMediaObjectUploadReply({ jde__status: 'ERROR', message: 'Denied' }).outcome,
        'rejected',
      )

      ctx.server.route('POST', '/jderest/v2/file/list', () => ({
        status: 444,
        body: { message: 'Session Expired' },
      }))
      ctx.server.route('POST', '/jderest/v2/file/download', () => ({
        status: 200,
        headers: { 'content-type': 'application/json' },
        body: { jde__status: 'ERROR', message: 'Attachment missing' },
      }))

      const client = makeTokenRestClient(ais, ctx.server.baseUrl)
      await ctx.assert.rejects(
        () => mo.listMediaObjects(client, 'GT4211A', ['1001']),
        (err) => ais.isAisSessionExpiredError(err),
      )
      await ctx.assert.rejects(
        () =>
          mo.downloadMediaObjectFile(client, {
            moStructure: 'GT4211A',
            moKey: ['1001'],
            sequence: 99,
          }),
        (err) => ais.isOutcomeUnknownError(err),
      )
      ctx.assert.equal(ctx.server.unexpectedRequests().length, 0)
    },
  })
}

/**
 * @param {PackageWitnessContext} ctx
 * @param {AisRootModule} ais
 * @returns {TransportConformanceFactory}
 */
function buildConformanceFactory(ctx, ais) {
  /** @type {TransportConformanceFactory} */
  return (scenario) => {
    let dispatches = 0
    ctx.server.reset()
    ctx.server.route(
      'POST',
      '/jderest/orchestrator/',
      (req) => {
        dispatches += 1
        return handleConformanceRoute(scenario, req)
      },
      { prefix: true },
    )

    /** @type {import('../../packages/jde-ais/src/index.ts').FetchLike} */
    const customFetch = async (url, init) => {
      if (scenario === 'dropped') {
        dispatches += 1
        throw new Error('ECONNRESET')
      }
      if (scenario === 'timeout') {
        dispatches += 1
        return await new Promise(() => undefined)
      }
      const res = await fetch(url, /** @type {RequestInit} */ (init))
      return /** @type {import('../../packages/jde-ais/src/index.ts').FetchResponseLike} */ (
        /** @type {unknown} */ (res)
      )
    }

    const client = ais.createAisRestClient({
      baseUrl: ctx.server.baseUrl,
      allowInsecureHttp: true,
      auth: { mode: 'token', session: makeTokenSession(ctx.server.baseUrl) },
      timeoutMs: scenario === 'timeout' ? 20 : 3_000,
      fetch: customFetch,
    })
    return { client, dispatchCount: () => dispatches }
  }
}

/**
 * @param {TransportScenarioKind} scenario
 * @param {FakeHttpRequestRecord} _req
 * @returns {import('../package-api-gate.ts').FakeHttpResponse}
 */
function handleConformanceRoute(scenario, _req) {
  if (scenario === 'http-444') {
    return { status: 444, body: { message: 'Session Expired' } }
  }
  if (scenario === 'expired-body') {
    return { status: 200, body: { message: 'Invalid Token', exception: 'JAS_MSG317' } }
  }
  if (scenario === 'malformed-sibling') {
    return {
      status: 200,
      body: {
        fs_P4114_W4114A: { data: {}, errors: [] },
        fs_P4114_W4114B: 'malformed-string-form',
      },
    }
  }
  if (scenario === 'truncated-grid') {
    return {
      status: 200,
      body: {
        fs_DATABROWSE_F41021: {
          data: { gridData: { rowset: [], summary: { records: 1, moreRecords: true } } },
        },
      },
    }
  }
  if (scenario === 'confirmed-mutation') {
    return {
      status: 200,
      body: {
        fs_P4114_W4114A: { data: { txtDoc_1: { value: '100' } }, errors: [], warnings: [] },
      },
    }
  }
  return { status: 200, body: { jde__status: 'SUCCESS', rows: [] } }
}

/** @param {AisReconcileModule} reconcile */
function makeItemKeyMatcher(reconcile) {
  return reconcile.createCorrelationRowMatcher({
    correlationPolicy: 'strict',
    correlationField: 'F41021_ITM',
    correlationKey: (/** @type {{ readonly item: string }} */ p) => p.item,
    matchesTuple: (row, p) => isRecord(row) && row['F41021_ITM'] === p.item,
  })
}

/**
 * @param {DefinePackageWitness} definePackageWitness
 * @returns {PackageWitnessDefinition}
 */
function witnessReconcileAndTestingSubpaths(definePackageWitness) {
  return definePackageWitness({
    id: 'jde-ais-reconcile-testing',
    symbols: [
      '@tamesystems/jde-ais/reconcile#createCorrelationRowMatcher',
      '@tamesystems/jde-ais/reconcile#createRecoveryGridReconciler',
      '@tamesystems/jde-ais/reconcile#createStrictRecoveryGridReconciler',
      '@tamesystems/jde-ais/testing#getTransportConformanceCases',
      '@tamesystems/jde-ais/testing#runTransportConformance',
    ],
    async positive(ctx) {
      const ais = await loadAisRoot(ctx)
      const reconcile = await loadAisReconcile(ctx)
      const testing = await loadAisTesting(ctx)

      ctx.server.route('POST', '/jderest/orchestrator/ORCH_RECON', () => ({
        status: 200,
        body: {
          fs_DATABROWSE_F41021: {
            data: {
              gridData: {
                rowset: [{ F41021_ITM: 'ITEM-1' }],
                summary: { records: 1, moreRecords: false },
              },
            },
          },
        },
      }))

      const client = makeTokenRestClient(ais, ctx.server.baseUrl)
      const reconciler = reconcile.createRecoveryGridReconciler({
        recoveryGrids: [{ form: 'fs_DATABROWSE_F41021', services: [1] }],
        client,
        orchestration: 'ORCH_RECON',
        buildPayload: (/** @type {{ readonly item: string }} */ p) => ({ item: p.item }),
        match: (rows, /** @type {{ readonly item: string }} */ p) =>
          rows.some((r) => isRecord(r) && r['F41021_ITM'] === p.item),
      })
      const confirmed = await reconciler({ payload: { item: 'ITEM-1' } })
      const absent = await reconciler({ payload: { item: 'ITEM-MISSING' } })
      ctx.assert.equal(confirmed.verdict, 'confirmed')
      ctx.assert.equal(absent.verdict, 'absent')

      const strictReconciler = reconcile.createStrictRecoveryGridReconciler({
        recoveryGrids: [{ form: 'fs_DATABROWSE_F41021', services: [1] }],
        client,
        orchestration: 'ORCH_RECON',
        buildPayload: () => ({}),
        match: makeItemKeyMatcher(reconcile),
      })
      const strictConfirmed = await strictReconciler({ payload: { item: 'ITEM-1' } })
      const strictAbsent = await strictReconciler({ payload: { item: 'ITEM-MISSING' } })
      ctx.assert.equal(strictConfirmed.verdict, 'confirmed')
      ctx.assert.equal(strictAbsent.verdict, 'absent')

      const factory = buildConformanceFactory(ctx, ais)
      const cases = testing.getTransportConformanceCases(factory)
      ctx.assert.equal(cases.length, 8)
      const summary = await testing.runTransportConformance('packed-ais-rest', factory)
      ctx.assert.equal(summary.passed, 8)

      /** @type {string[]} */
      const registered = []
      testing.runTransportConformance('packed-ais-runner', factory, {
        describe: (_name, fn) => fn(),
        it: (name) => {
          registered.push(name)
        },
      })
      ctx.assert.equal(registered.length, 8)
      ctx.assert.equal(ctx.server.unexpectedRequests().length, 0)
    },
    async negativeControl(ctx) {
      const reconcile = await loadAisReconcile(ctx)
      const testing = await loadAisTesting(ctx)

      const truncatedReconciler = reconcile.createRecoveryGridReconciler({
        recoveryGrids: [{ form: 'fs_DATABROWSE_F41021', services: [1] }],
        query: async () => ({
          fs_DATABROWSE_F41021: {
            data: {
              gridData: {
                rowset: [],
                summary: { records: 5, moreRecords: true },
              },
            },
          },
        }),
        match: () => false,
      })
      const truncatedResult = await truncatedReconciler({ payload: { item: 'X' } })
      ctx.assert.equal(truncatedResult.verdict, 'unknown')

      const unmarkedReconciler = reconcile.createStrictRecoveryGridReconciler({
        recoveryGrids: [{ form: 'fs_DATABROWSE_F41021', services: [1] }],
        query: async () => ({ fs_DATABROWSE_F41021: { rowset: [] } }),
        match: () => false,
      })
      const unmarkedResult = await unmarkedReconciler({ payload: { item: 'X' } })
      ctx.assert.equal(unmarkedResult.verdict, 'unknown')

      const row = { F41021_ITM: 'X' }
      const duplicated = makeItemKeyMatcher(reconcile)([row, row], { item: 'X' })
      ctx.assert.equal(duplicated.matched, 'unknown')
      ctx.assert.equal(duplicated.ambiguity?.kind, 'duplicate-correlation-key')

      /** @type {TransportConformanceFactory} */
      const brokenFactory = () => ({
        client: { invoke: async () => ({ ok: true }) },
        dispatchCount: () => 0,
      })
      await ctx.assert.rejects(
        () => testing.runTransportConformance('broken-transport', brokenFactory),
        /Transport conformance failure/i,
      )
    },
  })
}

/**
 * @param {DefinePackageWitness} definePackageWitness
 * @returns {PackageWitnessDefinition}
 */
function witnessUbeSubpath(definePackageWitness) {
  return definePackageWitness({
    id: 'jde-ais-ube',
    symbols: [
      '@tamesystems/jde-ais/ube#REPORT_DOWNLOAD_SERVICE',
      '@tamesystems/jde-ais/ube#REPORT_EXECUTE_SERVICE',
      '@tamesystems/jde-ais/ube#REPORT_STATUS_SERVICE',
      '@tamesystems/jde-ais/ube#classifyUbeSubmitReply',
      '@tamesystems/jde-ais/ube#downloadUbeReportPdf',
      '@tamesystems/jde-ais/ube#pollUbeJobStatus',
      '@tamesystems/jde-ais/ube#submitUbeReport',
    ],
    async positive(ctx) {
      const ais = await loadAisRoot(ctx)
      const ube = await loadAisUbe(ctx)
      ctx.assert.equal(ube.REPORT_EXECUTE_SERVICE, '/report/execute.ais')
      ctx.assert.equal(ube.REPORT_STATUS_SERVICE, '/report/status.ais')
      ctx.assert.equal(ube.REPORT_DOWNLOAD_SERVICE, '/report/download.ais')

      ctx.assert.equal(ube.classifyUbeSubmitReply({ jobNumber: '7701' }).outcome, 'confirmed')

      ctx.server.route('POST', '/jderest/v2/report/execute', () => ({
        status: 200,
        body: { jobNumber: 7701, executionServer: 'ENT01' },
      }))
      ctx.server.route('POST', '/jderest/v2/dataservice', () => ({
        status: 200,
        body: {
          fs_DATABROWSE_F986110: {
            data: {
              gridData: {
                rowset: [
                  {
                    F986110_JCJOBNBR: '7701',
                    F986110_JCJOBSTS: 'D',
                    F986110_JCFNDFUF2: 'R014021_XJDE0001',
                    F986110_JCEXEHOST: 'ENT01',
                  },
                ],
              },
            },
          },
        },
      }))
      ctx.server.route('POST', '/jderest/v2/report/download', () => ({
        status: 200,
        headers: {
          'content-type': 'application/pdf',
          'content-disposition': 'attachment; filename="R014021_7701.pdf"',
        },
        body: '%PDF-1.4\n%%EOF',
      }))

      const client = makeTokenRestClient(ais, ctx.server.baseUrl)
      const submitted = await ube.submitUbeReport(client, {
        reportName: 'R014021',
        reportVersion: 'XJDE0001',
      })
      ctx.assert.equal(submitted.outcome, 'confirmed')
      ctx.assert.equal(submitted.jobNumber, '7701')
      ctx.assert.equal(submitted.executionServer, 'ENT01')

      const status = await ube.pollUbeJobStatus(client, '7701')
      ctx.assert.equal(status.status, 'done')
      ctx.assert.equal(status.reportName, 'R014021')

      const pdf = await ube.downloadUbeReportPdf(client, {
        jobNumber: '7701',
        executionServer: 'ENT01',
        reportName: 'R014021',
      })
      ctx.assert.equal(pdf.mimeType, 'application/pdf')
      ctx.assert.equal(pdf.dataUri.startsWith('data:application/pdf;base64,'), true)
      ctx.assert.equal(ctx.server.unexpectedRequests().length, 0)
    },
    async negativeControl(ctx) {
      const ais = await loadAisRoot(ctx)
      const ube = await loadAisUbe(ctx)
      ctx.assert.equal(ube.classifyUbeSubmitReply({}).outcome, 'uncertain')
      ctx.assert.equal(
        ube.classifyUbeSubmitReply({ jde__status: 'ERROR', message: 'Bad version' }).outcome,
        'rejected',
      )

      ctx.server.route('POST', '/jderest/v2/report/execute', () => ({
        status: 444,
        body: { message: 'Session Expired' },
      }))
      ctx.server.route('POST', '/jderest/v2/report/download', () => ({
        status: 500,
        body: { message: 'Spool missing' },
      }))

      const client = makeTokenRestClient(ais, ctx.server.baseUrl)
      await ctx.assert.rejects(
        () => ube.submitUbeReport(client, { reportName: 'R014021', reportVersion: 'XJDE0001' }),
        (err) => ais.isAisSessionExpiredError(err),
      )
      await ctx.assert.rejects(
        () => ube.downloadUbeReportPdf(client, { jobNumber: '7701', executionServer: 'ENT01' }),
        (err) => ais.isOutcomeUnknownError(err),
      )
      ctx.assert.equal(ctx.server.unexpectedRequests().length, 0)
    },
  })
}

/**
 * @param {DefinePackageWitness} definePackageWitness
 * @returns {PackageWitnessDefinition}
 */
function witnessWatchlistSubpath(definePackageWitness) {
  return definePackageWitness({
    id: 'jde-ais-watchlist',
    symbols: [
      '@tamesystems/jde-ais/watchlist#NOTIFICATIONS_SERVICE',
      '@tamesystems/jde-ais/watchlist#WATCHLIST_SERVICE',
      '@tamesystems/jde-ais/watchlist#WIDGET_DISCOVERY_SERVICE',
      '@tamesystems/jde-ais/watchlist#WIDGET_EXECUTE_SERVICE',
      '@tamesystems/jde-ais/watchlist#discoverWidgets',
      '@tamesystems/jde-ais/watchlist#executeWidget',
      '@tamesystems/jde-ais/watchlist#fetchWatchlistCount',
      '@tamesystems/jde-ais/watchlist#listJdeNotifications',
      '@tamesystems/jde-ais/watchlist#pollWatchlistAlerts',
    ],
    async positive(ctx) {
      const ais = await loadAisRoot(ctx)
      const wl = await loadAisWatchlist(ctx)
      ctx.assert.equal(wl.WATCHLIST_SERVICE, '/watchlist.ais')
      ctx.assert.equal(wl.NOTIFICATIONS_SERVICE, '/notification/discover.ais')
      ctx.assert.equal(wl.WIDGET_DISCOVERY_SERVICE, '/widget/discover.ais')
      ctx.assert.equal(wl.WIDGET_EXECUTE_SERVICE, '/widget.ais')

      ctx.server.route('POST', '/jderest/v2/watchlist', () => ({
        status: 200,
        body: {
          name: 'Open POs',
          rowcount: { records: 14 },
          warningThreshold: 10,
          criticalThreshold: 20,
        },
      }))
      ctx.server.route('POST', '/jderest/v2/notification/discover', () => ({
        status: 200,
        body: {
          notifications: [
            { id: 'N1', subject: 'Order Held', body: 'Check PO 99', unread: true },
            { id: 'N2', subject: 'Archived', body: 'Done', unread: false },
          ],
        },
      }))
      ctx.server.route('POST', '/jderest/v2/widget/discover', () => ({
        status: 200,
        body: { widgets: [{ id: 'W_KPI', name: 'Inventory Turns', type: 'METRIC' }] },
      }))
      ctx.server.route('POST', '/jderest/v2/widget/W_KPI', () => ({
        status: 200,
        body: { value: 98.5 },
      }))

      const client = makeTokenRestClient(ais, ctx.server.baseUrl)
      const count = await wl.fetchWatchlistCount(client, 'WL_OPEN_PO')
      ctx.assert.equal(count.count, 14)
      ctx.assert.equal(count.status, 'warning')

      const poll = await wl.pollWatchlistAlerts(
        client,
        [{ watchlistId: 'WL_OPEN_PO', minCount: 10 }],
        { WL_OPEN_PO: 5 },
      )
      ctx.assert.equal(poll.alerts.length, 1)
      ctx.assert.equal(poll.nextCounts['WL_OPEN_PO'], 14)

      const notifs = await wl.listJdeNotifications(client, { unreadOnly: true })
      ctx.assert.equal(notifs.length, 1)
      ctx.assert.equal(notifs[0]?.id, 'N1')

      const widgets = await wl.discoverWidgets(client)
      ctx.assert.equal(widgets[0]?.id, 'W_KPI')
      const widgetOut = await wl.executeWidget(client, 'W_KPI', { branch: 'M30' })
      ctx.assert.equal(isRecord(widgetOut) && widgetOut['value'], 98.5)
      ctx.assert.equal(ctx.server.unexpectedRequests().length, 0)
    },
    async negativeControl(ctx) {
      const ais = await loadAisRoot(ctx)
      const wl = await loadAisWatchlist(ctx)

      ctx.server.route('POST', '/jderest/v2/watchlist', () => ({
        status: 200,
        body: { name: 'Missing count' },
      }))
      ctx.server.route('POST', '/jderest/v2/notification/discover', () => ({
        status: 444,
        body: { message: 'Session Expired' },
      }))
      ctx.server.route('POST', '/jderest/v2/widget/W_KPI', () => ({
        status: 500,
        body: { message: 'Widget engine fault' },
      }))

      const client = makeTokenRestClient(ais, ctx.server.baseUrl)
      await ctx.assert.rejects(
        () => wl.fetchWatchlistCount(client, 'WL_BROKEN'),
        /did not return a watchlist count/i,
      )
      await ctx.assert.rejects(
        () => wl.listJdeNotifications(client),
        (err) => ais.isAisSessionExpiredError(err),
      )
      await ctx.assert.rejects(
        () => wl.executeWidget(client, 'W_KPI'),
        (err) => ais.isOutcomeUnknownError(err),
      )
      ctx.assert.equal(ctx.server.unexpectedRequests().length, 0)
    },
  })
}

/**
 * @param {{ readonly definePackageWitness: DefinePackageWitness }} helpers
 * @returns {readonly PackageWitnessDefinition[]}
 */
export default function createAisWitnesses({ definePackageWitness }) {
  return [
    witnessRootErrorsAndDeadlines(definePackageWitness),
    witnessRootValidatorsAndParse(definePackageWitness),
    witnessRootCacheAndTracker(definePackageWitness),
    witnessRootJsonAndRestClient(definePackageWitness),
    witnessRootTypedSenderAndIdentity(definePackageWitness),
    witnessAppStackSubpath(definePackageWitness),
    witnessAuthTokenSubpath(definePackageWitness),
    witnessAuthOidcSubpath(definePackageWitness),
    witnessAuthOidcVerifySubpath(definePackageWitness),
    witnessDataServiceSubpath(definePackageWitness),
    witnessDevProxySubpath(definePackageWitness),
    witnessDiscoverSubpath(definePackageWitness),
    witnessFormServiceSubpath(definePackageWitness),
    witnessJargonAndUdcSubpaths(definePackageWitness),
    witnessMediaObjectsSubpath(definePackageWitness),
    witnessReconcileAndTestingSubpaths(definePackageWitness),
    witnessUbeSubpath(definePackageWitness),
    witnessWatchlistSubpath(definePackageWitness),
  ]
}
