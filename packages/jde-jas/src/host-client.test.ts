import {
  AisSessionExpiredError,
  createTypedSender,
  isAisSessionExpiredError,
  isOrchestrationTimeoutError,
  isOutcomeUnknownError,
  OrchestrationTimeoutError,
  OutcomeUnknownError,
  withIdentity,
  type AISBinaryUploadPart,
  type BinaryFileLike,
  type IdentitySnapshot,
  type AISServiceOptions,
  type OrchestrationClient,
} from '@tamesystems/jde-ais'
import {
  CAPABILITIES_SERVICE,
  DISCOVER_SERVICE,
  SERVICE_VERSION_2,
  SERVICE_VERSION_3,
} from '@tamesystems/jde-ais/discover'
import { fetchDataServiceNextPage } from '@tamesystems/jde-ais/data-service'
import { uploadMediaObjectFile } from '@tamesystems/jde-ais/media-objects'
import { executeWidget } from '@tamesystems/jde-ais/watchlist'
import { fetchJargonLabels } from '@tamesystems/jde-ais/jargon'
import { runTransportConformance, type TransportScenarioKind } from '@tamesystems/jde-ais/testing'
import { fetchUdcOptions } from '@tamesystems/jde-ais/udc'
import {
  defineOperation,
  JdeConfigurationError,
  isJdeConfigurationError,
  isJdeError,
  isNamedFormAck,
  jdeBrowseGrid,
  type StandardSchemaV1,
} from '@tamesystems/jde-wire'
import { afterEach, describe, expect, expectTypeOf, it, vi } from 'vite-plus/test'

import {
  connectHost,
  findHost,
  parseCafeOneMessagePayload,
  subscribeCafeOneInterconnect,
  type AISServiceCallback,
  type CafeOneInterconnectEvent,
  type EnterpriseOneHost,
  type HostWindowLike,
  type PageHelperWindow,
} from './index.ts'

interface FakeHostOptions {
  readonly userId?: string
  readonly userName?: string
  readonly environment?: string
  readonly userInfo?: Readonly<Record<string, unknown>>
  readonly respond?: (callback: AISServiceCallback, orchestration: string, payload: unknown) => void
  readonly respondService?: (
    callback: AISServiceCallback,
    service: string,
    payload: unknown,
    version?: string,
    method?: string,
    path?: readonly string[] | null,
  ) => void
  readonly respondFiles?: (
    callback: AISServiceCallback,
    orchestration: string,
    payload: unknown,
    files: readonly (BinaryFileLike | AISBinaryUploadPart)[] | null,
    isDownload: boolean,
  ) => void
  readonly enableRunE1App?: boolean
  readonly enableRunE1UBE?: boolean
  readonly enableLaunchE1Page?: boolean
}

function createLocalFakeHost(options: FakeHostOptions = {}) {
  const { userId = 'USER1', userName = 'User One', environment = 'JPD920', userInfo } = options
  const calls: [string, unknown][] = []
  const serviceCalls: {
    readonly service: string
    readonly payload: unknown
    readonly version?: string | undefined
    readonly method?: string | undefined
    readonly path?: readonly string[] | null | undefined
  }[] = []
  const appLaunches: Record<string, unknown>[] = []
  const ubeLaunches: Record<string, unknown>[] = []
  const pageLaunches: { readonly pageKey: string; readonly pageNav: string }[] = []

  const respond = options.respond ?? ((callback: AISServiceCallback) => callback({}))
  const proxy: EnterpriseOneHost['AISProxy'] = {
    callOrchestration(orchestration, payload, callback) {
      calls.push([orchestration, payload])
      respond(callback, orchestration, payload)
    },
  }
  if (options.respondService !== undefined) {
    const respondService = options.respondService
    proxy.callService = (input, service, callback, version, method, path) => {
      serviceCalls.push({ service, payload: input, version, method, path })
      respondService(callback, service, input, version, method, path)
    }
  }
  if (options.respondFiles !== undefined) {
    const respondFiles = options.respondFiles
    proxy.callOrchestrationHandleFiles = (input, files, isDownload, orchestration, callback) => {
      respondFiles(callback, orchestration, input, files, isDownload)
    }
  }

  const host: EnterpriseOneHost = {
    AISProxy: proxy,
    getUserId: () => userId,
    getUserName: () => userName,
    getEnvironment: () => environment,
    ...(userInfo === undefined ? {} : { getUserInfo: () => ({ ...userInfo }) }),
    ...(options.enableRunE1App === true
      ? {
          runE1App(
            appId: string,
            formId: string,
            version: string,
            menuSysCode: string,
            taskName: string,
            formDSTmpl: string,
            formDSData: string,
            mode?: number,
          ) {
            appLaunches.push({
              appId,
              formId,
              version,
              menuSysCode,
              taskName,
              formDSTmpl,
              formDSData,
              mode,
            })
          },
        }
      : {}),
    ...(options.enableRunE1UBE === true
      ? {
          runE1UBE(ubeId: string, launchAction: string, version: string, promptPO: string) {
            ubeLaunches.push({ ubeId, launchAction, version, promptPO })
          },
        }
      : {}),
    ...(options.enableLaunchE1Page === true
      ? {
          launchE1Page(pageKey: string, pageNav: string) {
            pageLaunches.push({ pageKey, pageNav })
          },
        }
      : {}),
  }

  return { host, calls, serviceCalls, appLaunches, ubeLaunches, pageLaunches }
}

function makeSimpleSchema<T>(
  predicate: (value: unknown) => value is T,
  message: string,
): StandardSchemaV1<T, T> {
  return {
    '~standard': {
      version: 1,
      vendor: 'jde-jas-test',
      validate(value: unknown) {
        if (predicate(value)) {
          return { value }
        }
        return { issues: [{ message }] }
      },
    },
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function createFakeMessageWindow(origin = 'https://jde.example') {
  const listeners = new Set<(event: CafeOneInterconnectEvent) => void>()
  const win: PageHelperWindow = {
    location: { origin },
    addEventListener(type, listener) {
      if (type === 'message') {
        listeners.add(listener)
      }
    },
    removeEventListener(type, listener) {
      if (type === 'message') {
        listeners.delete(listener)
      }
    },
  }
  return {
    win,
    listenerCount: () => listeners.size,
    dispatch(this: void, event: CafeOneInterconnectEvent) {
      for (const listener of Array.from(listeners)) {
        listener(event)
      }
    },
  }
}

describe('findHost & connectHost with injected hostWindow (zero global patching)', () => {
  it('discovers the host from an injected { top } window or a direct host without touching globals', () => {
    expect(typeof (globalThis as { window?: unknown }).window).toBe('undefined')
    const { host } = createLocalFakeHost()

    expect(findHost({ top: host })).toBe(host)
    expect(findHost(host)).toBe(host)
    expect(findHost()).toBeUndefined()
  })

  it('returns undefined when standalone, partial, null top, or cross-origin SecurityError', () => {
    expect(findHost({ top: {} })).toBeUndefined()
    expect(findHost({ top: { AISProxy: {}, getUserId: () => 'U' } })).toBeUndefined()
    expect(findHost({ top: { AISProxy: { callOrchestration() {} } } })).toBeUndefined()
    expect(findHost({ top: null })).toBeUndefined()
    expect(findHost({})).toBeUndefined()

    const crossOrigin: HostWindowLike = {
      get top(): never {
        throw new Error('Blocked SecurityError')
      },
    }
    expect(findHost(crossOrigin)).toBeUndefined()
  })

  it('connectHost(options) discovers host from injected hostWindow and fails closed with JdeConfigurationError when absent', async () => {
    const { host, calls } = createLocalFakeHost({
      respond: (cb) => cb('{"jde__status":"SUCCESS","orderNumber":"240118"}'),
    })
    const e1 = connectHost({ hostWindow: { top: host }, timeoutMs: 5_000 })
    expect(e1.user).toEqual({
      userId: 'USER1',
      userName: 'User One',
      environment: 'JPD920',
    })
    const reply = await e1.client.invoke('ORCH_LOOKUP', { inputs: [] })
    expect(reply).toEqual({ jde__status: 'SUCCESS', orderNumber: '240118' })
    expect(calls).toEqual([['ORCH_LOOKUP', { inputs: [] }]])

    let caught: unknown
    try {
      connectHost({ hostWindow: { top: {} } })
    } catch (error: unknown) {
      caught = error
    }
    expect(isJdeConfigurationError(caught)).toBe(true)
    expect((caught as { dispatch?: unknown }).dispatch).toBe('not-sent')
  })

  it('uses injected hostWindow as default pageWindow when pageWindow is omitted', async () => {
    const { host } = createLocalFakeHost()
    const helperCalls: unknown[][] = []
    const injectedWindow: HostWindowLike = {
      top: host,
      DISCOVER_SERVICE: '/discover.ais',
      callAISService(input: unknown, service: string, cb: AISServiceCallback) {
        helperCalls.push([input, service])
        cb({ orchestrations: [{ name: 'ORCH_INJECTED', inputs: [] }] })
      },
    }
    const e1 = connectHost({ hostWindow: injectedWindow })
    const list = await e1.client.discover!()
    expect(list.map((item) => item.name)).toEqual(['ORCH_INJECTED'])
    expect(helperCalls).toEqual([[{}, DISCOVER_SERVICE]])
  })

  it('preserves `this` binding on host and AISProxy methods', async () => {
    class Proxy {
      calls = 0
      callOrchestration(_: string, __: unknown, callback: AISServiceCallback) {
        this.calls += 1
        callback({ ok: true })
      }
    }
    class TopWindow implements EnterpriseOneHost {
      AISProxy = new Proxy()
      user = 'USER1'
      getUserId() {
        return this.user
      }
      getUserName() {
        return `${this.user} Name`
      }
    }
    const top = new TopWindow()
    const e1 = connectHost(top)
    expect(e1.user).toMatchObject({ userId: 'USER1', userName: 'USER1 Name' })
    await expect(e1.client.invoke('ORCH_THIS', {})).resolves.toEqual({ ok: true })
    expect(top.AISProxy.calls).toBe(1)
  })
})

describe('verbatim callback evidence & transport error semantics', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('preserves raw JSON replies verbatim without manufacturing HTTP 200 or business acks', async () => {
    const emptyHost = createLocalFakeHost({ respond: (cb) => cb('{}') })
    const emptyReply = await connectHost(emptyHost.host).client.invoke('ORCH_EMPTY', {
      inputs: [],
    })
    expect(emptyReply).toEqual({})
    expect(Object.keys(emptyReply as Record<string, unknown>)).toEqual([])

    const nullHost = createLocalFakeHost({ respond: (cb) => cb(null) })
    await expect(connectHost(nullHost.host).client.invoke('ORCH_NULL', {})).resolves.toBeNull()

    const errPayloadHost = createLocalFakeHost({
      respond: (cb) => cb(JSON.stringify({ jde__status: 'ERROR', message: 'Order held' })),
    })
    await expect(connectHost(errPayloadHost.host).client.invoke('ORCH_ERR', {})).resolves.toEqual({
      jde__status: 'ERROR',
      message: 'Order held',
    })
  })

  it('clones plain payloads before invoking AISProxy.callOrchestration', async () => {
    const { host } = createLocalFakeHost({
      respond: (cb, _orch, payload) => {
        ;(payload as Record<string, unknown>)['mutatedByProxy'] = true
        cb({ jde__status: 'SUCCESS' })
      },
    })
    const original = Object.freeze({ inputs: [{ name: 'Item', value: 'A1' }] })
    await expect(connectHost(host).client.invoke('ORCH_CLONE', original)).resolves.toEqual({
      jde__status: 'SUCCESS',
    })
    expect(original).toEqual({ inputs: [{ name: 'Item', value: 'A1' }] })
  })

  it('settles dropped/silent callbacks to OrchestrationTimeoutError (extending OutcomeUnknownError)', async () => {
    const { host } = createLocalFakeHost({ respond: () => {} })
    const pending = connectHost(host, { timeoutMs: 10 }).client.invoke('ORCH_SILENT', {})
    const err = await pending.catch((caught: unknown) => caught)
    expect(isOrchestrationTimeoutError(err)).toBe(true)
    expect(isOutcomeUnknownError(err)).toBe(true)
    expect(err).toBeInstanceOf(OrchestrationTimeoutError)
    expect((err as Error).message).toMatch(/may still have been processed/)
  })

  it('enforces the default 2-minute deadline', async () => {
    vi.useFakeTimers()
    const { host } = createLocalFakeHost({ respond: () => {} })
    const settled = vi.fn()
    connectHost(host).client.invoke('ORCH_DEFAULT_DEADLINE', {}).catch(settled)
    await vi.advanceTimersByTimeAsync(119_999)
    expect(settled).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(settled.mock.calls[0]?.[0]).toBeInstanceOf(OrchestrationTimeoutError)
  })

  it.each([
    ['malformed JSON', '{oops'],
    ['empty string', ''],
    ['HTML error page', '<html><body>502 Bad Gateway</body></html>'],
    ['oversized JSON string', `"${'x'.repeat(10_000_001)}"`],
  ])('settles %s callback replies to OutcomeUnknownError', async (_, rawReply) => {
    const { host } = createLocalFakeHost({ respond: (cb) => cb(rawReply) })
    const err = await connectHost(host)
      .client.invoke('ORCH_BAD', {})
      .catch((caught: unknown) => caught)
    expect(isOutcomeUnknownError(err)).toBe(true)
    expect(err).toBeInstanceOf(OutcomeUnknownError)
  })

  it('settles synchronous throws from AISProxy.callOrchestration to OutcomeUnknownError', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { host } = createLocalFakeHost({
      respond: () => {
        throw new Error('E1AJAX internal error')
      },
    })
    const err = await connectHost(host)
      .client.invoke('ORCH_THROW', {})
      .catch((caught: unknown) => caught)
    expect(isOutcomeUnknownError(err)).toBe(true)
    expect((err as Error).message).toMatch(/couldn’t send ORCH_THROW/)
    errorSpy.mockRestore()
  })

  it('detects Oracle SSO login HTML redirects via CheckForOracleSSOLoginPage as OutcomeUnknownError', async () => {
    const { host } = createLocalFakeHost({
      respond: (cb) => cb('<html><body>Oracle SSO Login</body></html>'),
    })
    host.CheckForOracleSSOLoginPage = (text: string) => text.includes('Oracle SSO Login')

    const err = await connectHost(host)
      .client.invoke('ORCH_SSO', {})
      .catch((caught: unknown) => caught)
    expect(isOutcomeUnknownError(err)).toBe(true)
    expect((err as Error).message).toMatch(/session appears to have expired/i)
  })

  it('rejects explicit invalid-token JSON envelopes with AisSessionExpiredError without fabricating HTTP status', async () => {
    const { host } = createLocalFakeHost({
      respond: (cb) => cb(JSON.stringify({ sysErrors: [{ TITLE: 'JAS_MSG317: Invalid Token' }] })),
    })
    const err = await connectHost(host)
      .client.invoke('ORCH_EXPIRED', {})
      .catch((caught: unknown) => caught)
    expect(isAisSessionExpiredError(err)).toBe(true)
    expect(isOutcomeUnknownError(err)).toBe(false)
    expect(err).toBeInstanceOf(AisSessionExpiredError)
    expect((err as AisSessionExpiredError).status).toBeUndefined()
  })
})

describe('AIS service calls, discovery, capabilities, and file orchestrations', () => {
  it('routes pageWindow callAISService/V2/V3 and delegates GET/path calls to native AISProxy.callService', async () => {
    const helperCalls: [string, unknown, string][] = []
    const { host, serviceCalls } = createLocalFakeHost({
      respondService(cb) {
        cb({ value: 99 })
      },
    })
    const pageWindow: PageHelperWindow = {
      DISCOVER_SERVICE: '/custom-discover.ais',
      callAISService(input: unknown, service: string, cb: AISServiceCallback) {
        helperCalls.push(['v1', input, service])
        cb({ orchestrations: [{ name: 'ORCH_1', inputs: [] }] })
      },
      callAISServiceV2(input: unknown, service: string, cb: AISServiceCallback) {
        helperCalls.push(['v2', input, service])
        cb({ v2: true })
      },
      callAISServiceV3(input: unknown, service: string, cb: AISServiceCallback) {
        helperCalls.push(['v3', input, service])
        cb({ v3: true })
      },
    }
    const e1 = connectHost(host, { pageWindow })

    expect(await e1.client.discover!()).toEqual([
      { name: 'ORCH_1', description: '', inputFormat: undefined, inputs: [] },
    ])
    expect(
      await e1.client.callAISService!(
        '/dataservice.ais',
        { targetName: 'F0005' },
        {
          version: SERVICE_VERSION_2,
        },
      ),
    ).toEqual({ v2: true })
    expect(
      await e1.client.callAISService!('/orch.ais', { ok: 1 }, { version: SERVICE_VERSION_3 }),
    ).toEqual({ v3: true })
    expect(
      await e1.client.callAISService!('/widget.ais', {}, { method: 'GET', path: ['WGT_1'] }),
    ).toEqual({ value: 99 })

    expect(helperCalls).toEqual([
      ['v1', {}, '/custom-discover.ais'],
      ['v2', { targetName: 'F0005' }, '/dataservice.ais'],
      ['v3', { ok: 1 }, '/orch.ais'],
    ])
    expect(serviceCalls).toEqual([
      { service: '/widget.ais', payload: {}, version: undefined, method: 'GET', path: ['WGT_1'] },
    ])
  })

  it('clones payload before AISProxy.callService mutates it', async () => {
    const { host, serviceCalls } = createLocalFakeHost({
      respondService(cb, _service, payload) {
        ;(payload as Record<string, unknown>)['aliasNaming'] = true
        cb({ fs_DATABROWSE_F4201: { data: { gridData: { rowset: [] } } } })
      },
    })
    const original = Object.freeze({ targetName: 'F4201', targetType: 'table' })
    const e1 = connectHost(host, { pageWindow: {} })
    await e1.client.callAISService!('/dataservice.ais', original, { version: SERVICE_VERSION_2 })
    expect(serviceCalls).toHaveLength(1)
    expect(serviceCalls[0]?.service).toBe('/dataservice.ais')
    expect(serviceCalls[0]?.version).toBe(SERVICE_VERSION_2)
    expect(original).toEqual({ targetName: 'F4201', targetType: 'table' })
  })

  it('supports capabilities(), host.callAISService fallback, and omits absent methods', async () => {
    const { host, serviceCalls } = createLocalFakeHost({
      respondService(cb, service) {
        if (service === CAPABILITIES_SERVICE) {
          cb({
            aisVersion: '9.2.26.2',
            keepJasSessionOpen: true,
            capabilityList: [{ name: 'orchestrator' }, { name: 'dataservice' }],
          })
          return
        }
        cb({})
      },
    })
    const e1 = connectHost(host, { pageWindow: {} })
    await expect(e1.client.capabilities!()).resolves.toEqual({
      aisVersion: '9.2.26.2',
      keepJasSessionOpen: true,
      capabilities: ['orchestrator', 'dataservice'],
    })
    expect(serviceCalls[0]?.service).toBe(CAPABILITIES_SERVICE)

    // host.callAISService fallback
    const hostFallback = createLocalFakeHost().host
    hostFallback.callAISService = (_input: unknown, service: string, cb: AISServiceCallback) => {
      cb({ from: 'host', service })
    }
    await expect(
      connectHost(hostFallback, { pageWindow: {} }).client.callAISService!(
        '/jargonservice.ais',
        {},
      ),
    ).resolves.toEqual({ from: 'host', service: '/jargonservice.ais' })

    // No service caller -> callAISService / discover / capabilities omitted
    const minimal = connectHost(createLocalFakeHost().host, { pageWindow: {} })
    expect('callAISService' in minimal.client).toBe(false)
    expect('discover' in minimal.client).toBe(false)
    expect('capabilities' in minimal.client).toBe(false)
    expect('invokeWithFiles' in minimal.client).toBe(false)
  })

  it('routes callAISService timeouts and sync throws to OutcomeUnknownError', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const silent = createLocalFakeHost({ respondService: () => {} })
    await expect(
      connectHost(silent.host, { timeoutMs: 10, pageWindow: {} }).client.callAISService!(
        '/dataservice.ais',
        {},
      ),
    ).rejects.toBeInstanceOf(OrchestrationTimeoutError)

    const throwing = createLocalFakeHost({
      respondService: () => {
        throw new Error('proxy crash')
      },
    })
    await expect(
      connectHost(throwing.host, { pageWindow: {} }).client.callAISService!('/dataservice.ais', {}),
    ).rejects.toBeInstanceOf(OutcomeUnknownError)
    errorSpy.mockRestore()
  })

  it('wires callOrchestrationHandleFiles with BinaryFileLike / AISBinaryUploadPart and timeout safety', async () => {
    const fileCalls: unknown[][] = []
    const { host } = createLocalFakeHost({
      respondFiles(cb, orchestration, payload, files, isDownload) {
        fileCalls.push([orchestration, payload, files?.length ?? 0, isDownload])
        cb({ jde__status: 'SUCCESS' })
      },
    })
    const part: AISBinaryUploadPart = {
      fileName: 'receipt.pdf',
      mimeType: 'application/pdf',
      bytes: new Uint8Array([1, 2, 3]),
    }
    const e1 = connectHost(host, { pageWindow: {} })
    await expect(
      e1.client.invokeWithFiles!('ORCH_UPLOAD', { inputs: [] }, [part], { isDownload: false }),
    ).resolves.toEqual({ jde__status: 'SUCCESS' })
    expect(fileCalls).toEqual([['ORCH_UPLOAD', { inputs: [] }, 1, false]])

    const silentFiles = createLocalFakeHost({ respondFiles: () => {} })
    await expect(
      connectHost(silentFiles.host, { timeoutMs: 10, pageWindow: {} }).client.invokeWithFiles!(
        'ORCH_UPLOAD',
        {},
        null,
      ),
    ).rejects.toBeInstanceOf(OrchestrationTimeoutError)
  })
})

describe('user profile hydration & shell capabilities', () => {
  it('hydrates full profile in a single getUserInfo() call without calling redundant getters', () => {
    const getUserIdSpy = vi.fn(() => 'FALLBACK')
    const getEnvSpy = vi.fn(() => 'FALLBACK_ENV')
    const { host } = createLocalFakeHost({
      userInfo: {
        userId: 'JDEUSER',
        fullName: 'Jane Analyst',
        env: 'JDV920',
        role: 'FIN_MGR',
        addressNumber: 4242,
        servicePack: '9.2.26.2',
        locale: 'en_US',
        country: 'US',
        lang: 'en',
        simpleDateFormat: 'MM/dd/yyyy',
        dateSeperator: '/',
        decimalFormat: '.',
        userTimeZone: 'America/New_York',
      },
    })
    host.getUserId = getUserIdSpy
    host.getEnvironment = getEnvSpy
    host.CHP_SP = {
      userHasCreateAuthority: true,
      userHasPublishAuthority: false,
      userHasReserveAuthority: true,
      activeE1page: { omwObjectName: 'E1P_TEST', prodCode: '55', name: 'Test Page' },
    }
    host.jdeMenuParent = { isRtlEnabled: true, isAccessibilityEnabled: true }

    const e1 = connectHost(host, { pageWindow: {} })
    expect(e1.user).toEqual({
      userId: 'JDEUSER',
      userName: 'Jane Analyst',
      environment: 'JDV920',
      role: 'FIN_MGR',
      addressNumber: '4242',
      servicePack: '9.2.26.2',
      locale: 'en_US',
      country: 'US',
      language: 'en',
      dateFormat: 'MM/dd/yyyy',
      dateSeparator: '/',
      decimalFormat: '.',
      timeZone: 'America/New_York',
      isRtl: true,
      accessibilityMode: true,
      udoAuthority: { canCreate: true, canPublish: false, canReserve: true },
      activePage: { omwObjectName: 'E1P_TEST', prodCode: '55', name: 'Test Page' },
    })
    expect(getUserIdSpy).not.toHaveBeenCalled()
    expect(getEnvSpy).not.toHaveBeenCalled()
  })

  it('handles optional/failing profile getters and rejects blank or non-string user IDs', () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const minimal: EnterpriseOneHost = {
      AISProxy: { callOrchestration() {} },
      getUserId: () => 'U1',
      getUserName: () => {
        throw new TypeError('unavailable')
      },
      getEnvironment: () => '',
      getLoginRole: () => 'OPS_ROLE',
    }
    expect(connectHost(minimal, { pageWindow: {} }).user).toEqual({
      userId: 'U1',
      userName: undefined,
      environment: undefined,
      role: 'OPS_ROLE',
    })

    for (const badId of ['   ', 42, null]) {
      const badHost: EnterpriseOneHost = {
        AISProxy: { callOrchestration() {} },
        getUserId: () => badId,
      }
      let caught: unknown
      try {
        connectHost(badHost, { pageWindow: {} })
      } catch (error: unknown) {
        caught = error
      }
      expect(isJdeConfigurationError(caught)).toBe(true)
      expect((caught as Error).message).toMatch(/didn’t provide a user ID/)
    }
    errorSpy.mockRestore()
  })

  it('wires runE1App (8-arg top, 7-arg pageWindow, UDO, query, watchlist), runE1UBE, and launchE1Page', () => {
    const { host, appLaunches, ubeLaunches, pageLaunches } = createLocalFakeHost({
      enableRunE1App: true,
      enableRunE1UBE: true,
      enableLaunchE1Page: true,
    })
    const queryLaunches: unknown[][] = []
    const udoLaunches: unknown[][] = []
    const watchlistLaunches: unknown[][] = []
    host.runE1AppWithQuery = (...args: unknown[]) => queryLaunches.push(args)
    host.runE1AppWithUDO = (...args: unknown[]) => udoLaunches.push(args)
    host.runE1AppFromWatchlist = (...args: unknown[]) => watchlistLaunches.push(args)

    const e1 = connectHost(host, { pageWindow: {} })
    expect(
      e1.openApp!({
        appId: 'p4210',
        formId: 'w4210e',
        version: 'zjde0001',
        params: { '1': '240118', '2': 'SO' },
        mode: 2,
      }),
    ).toBe(true)
    expect(appLaunches).toEqual([
      {
        appId: 'P4210',
        formId: 'W4210E',
        version: 'ZJDE0001',
        menuSysCode: '',
        taskName: '',
        formDSTmpl: '|1|2|',
        formDSData: '|240118|SO|',
        mode: 2,
      },
    ])

    expect(
      e1.openApp!({
        appId: 'P4210',
        formId: 'W4210E',
        adhocQueryJSON: { matchType: 'MATCH_ALL', condition: [] },
      }),
    ).toBe(true)
    expect(queryLaunches[0]?.[6]).toBe('{"matchType":"MATCH_ALL","condition":[]}')

    expect(
      e1.openApp!({
        appId: 'P4210',
        formId: 'W4210E',
        queryId: 'Q_HELD',
        personalFormId: 'PF_COMPACT',
      }),
    ).toBe(true)
    expect(udoLaunches).toEqual([['P4210', 'W4210E', '', '', 'Q_HELD', 'PF_COMPACT']])

    expect(e1.openApp!({ appId: 'P4210', formId: 'W4210E', watchlistId: 'WL_HELD' })).toBe(true)
    expect(watchlistLaunches).toEqual([['P4210', 'W4210E', '', 'WL_HELD']])

    expect(e1.runUbe!({ ubeId: 'r014021', version: 'xjde0001', launchAction: 'S' })).toBe(true)
    expect(ubeLaunches).toEqual([
      { ubeId: 'R014021', launchAction: 'S', version: 'XJDE0001', promptPO: '' },
    ])

    expect(e1.openPage!('E1P_EXAMPLE_0001', 'nav')).toBe(true)
    expect(e1.openPage!('   ')).toBe(false)
    expect(pageLaunches).toEqual([{ pageKey: 'E1P_EXAMPLE_0001', pageNav: 'nav' }])

    // Validation blocks invalid identifiers before reaching host
    expect(() => e1.openApp!({ appId: 'javascript:alert(1)', formId: 'W4210E' })).toThrow(
      /Application ID/i,
    )
    expect(() => e1.runUbe!({ ubeId: 'BAD UBE' })).toThrow(/Batch application ID/i)

    // 7-argument e1pagehelper.js window.runE1App
    const pageCalls: unknown[][] = []
    const e1PageHelper = connectHost(createLocalFakeHost().host, {
      pageWindow: {
        runE1App(...args: unknown[]) {
          pageCalls.push(args)
        },
      },
    })
    expect(
      e1PageHelper.openApp!({ appId: 'P01012', formId: 'W01012B', params: { '1': '4242' } }),
    ).toBe(true)
    expect(pageCalls).toEqual([['P01012', 'W01012B', '', '', '', '|1|', '|4242|']])
  })

  it('wires Fast Path, Work Center, email, meeting invite, recent reports, close guard, and CafeOne reader', () => {
    const fastPaths: string[] = []
    const closeGuards: boolean[] = []
    const emails: unknown[] = []
    const invites: unknown[] = []
    let msgCenter = 0
    let reports = 0
    const { host } = createLocalFakeHost()
    host.doFastPath = (cmd: string) => fastPaths.push(cmd)
    host.openMessageCenter = () => {
      msgCenter += 1
    }
    host.sendEmailRequest = (payload: unknown) => emails.push(payload)
    host.sendMeetingInviteRequest = (payload: unknown) => invites.push(payload)
    host.syncRecentReports = () => {
      reports += 1
    }
    host.setCloseMainWin = (allow: boolean) => closeGuards.push(allow)
    host.formInterconnectAvailable = () => true
    host.getFormInterconnectById = (id: string) => (id === '1' ? '240118' : '')
    host.getFormInterconnectByDesc = (desc: string) => (desc === 'OrderNumber' ? '240118' : '')

    const e1 = connectHost(host, { pageWindow: {} })
    expect(e1.openFastPath!('WSJ')).toBe(true)
    expect(fastPaths).toEqual(['WSJ'])
    expect(() => e1.openFastPath!('bad;rm')).toThrow(/Fast Path/i)
    expect(e1.openMessageCenter!()).toBe(true)
    expect(msgCenter).toBe(1)
    expect(
      e1.sendE1Email!({
        formTitle: 'Held Order',
        parameterizedURL: 'https://jde.example/jde/E1Menu.maf',
        recipients: 'buyer@example.com',
        mailtoInNewWindow: true,
      }),
    ).toBe(true)
    expect(emails).toEqual([
      {
        formTitle: 'Held Order',
        parameterizedURL: 'https://jde.example/jde/E1Menu.maf',
        emailReceipients: 'buyer@example.com',
        showParameterizedURL: true,
        mailtoInNewWindow: true,
      },
    ])
    expect(
      e1.sendE1MeetingInvite!({
        formTitle: 'Review',
        parameterizedURL: 'https://jde.example/jde/E1Menu.maf',
        recipients: 'planner@example.com',
      }),
    ).toBe(true)
    expect(invites).toEqual([
      {
        formTitle: 'Review',
        parameterizedURL: 'https://jde.example/jde/E1Menu.maf',
        meetingInviteReceipients: 'planner@example.com',
        showParameterizedURL: true,
        useThunderbird: false,
      },
    ])
    expect(e1.syncRecentReports!(true)).toBe(true)
    expect(reports).toBe(1)
    e1.setCloseGuard!(false)
    e1.setCloseGuard!(true)
    expect(closeGuards).toEqual([false, true])
    expect(e1.readCafeOneInterconnect!('1')).toBe('240118')
    expect(e1.readCafeOneInterconnect!('OrderNumber', true)).toBe('240118')
    expect(e1.readCafeOneInterconnect!('   ')).toBeUndefined()
  })
})

describe('CafeOne interconnect payload parsing & postMessage subscription', () => {
  it('parses all supported JAS CafeOne postMessage shapes and ignores unrelated messages', () => {
    expect(
      parseCafeOneMessagePayload({ cafeOneParams: { OrderNumber: 240118, Company: '00001' } }),
    ).toEqual({ OrderNumber: '240118', Company: '00001' })
    expect(
      parseCafeOneMessagePayload({ formInterconnect: { ' 1 ': 'SO', '': 'ignored', bad: {} } }),
    ).toEqual({ '1': 'SO' })
    expect(parseCafeOneMessagePayload({ type: 'e1:cafeone', params: { Branch: '  M30' } })).toEqual(
      { Branch: '  M30' },
    )
    expect(
      parseCafeOneMessagePayload({ type: 'cafeone:interconnect', params: { Line: 1 } }),
    ).toEqual({ Line: '1' })

    expect(parseCafeOneMessagePayload(null)).toBeUndefined()
    expect(parseCafeOneMessagePayload('hello')).toBeUndefined()
    expect(parseCafeOneMessagePayload({ type: 'other', params: { a: '1' } })).toBeUndefined()
    expect(parseCafeOneMessagePayload({ cafeOneParams: {} })).toBeUndefined()
  })

  it('subscribes with same-origin filtering and cleans up listeners cleanly via standalone helper and connectHost', () => {
    const fakeWin = createFakeMessageWindow('https://jde.example')
    const received: Readonly<Record<string, string>>[] = []

    const unsubscribe = subscribeCafeOneInterconnect((params) => {
      received.push(params)
    }, fakeWin.win)
    expect(fakeWin.listenerCount()).toBe(1)

    // Same-origin accepted
    fakeWin.dispatch({
      origin: 'https://jde.example',
      data: { type: 'e1:cafeone', params: { DOCO: 240118 } },
    })
    // Cross-origin blocked
    fakeWin.dispatch({
      origin: 'https://evil.example',
      data: { type: 'e1:cafeone', params: { DOCO: 999999 } },
    })
    // Unrelated payload ignored
    fakeWin.dispatch({ origin: 'https://jde.example', data: { hello: 'world' } })

    expect(received).toEqual([{ DOCO: '240118' }])
    unsubscribe()
    expect(fakeWin.listenerCount()).toBe(0)

    // No-op unsubscribe when window lacks addEventListener
    const noop = subscribeCafeOneInterconnect(() => {}, {})
    expect(() => noop()).not.toThrow()

    // Wired through connectHost
    const { host } = createLocalFakeHost()
    const e1 = connectHost(host, { pageWindow: fakeWin.win })
    const hostReceived: Readonly<Record<string, string>>[] = []
    const unsubHost = e1.subscribeCafeOneInterconnect!((params) => hostReceived.push(params))
    fakeWin.dispatch({
      origin: 'https://jde.example',
      data: { cafeOneParams: { AN8: '4242' } },
    })
    expect(hostReceived).toEqual([{ AN8: '4242' }])
    unsubHost()
    expect(fakeWin.listenerCount()).toBe(0)
  })
})

describe('integration with @tamesystems/jde-ais & @tamesystems/jde-wire', () => {
  const RELEASE_HOLD_OP = defineOperation({
    path: 'orchestrator/ORCH_RELEASE_HOLD',
    effect: 'mutation',
    encoding: 'tuples',
    inputs: makeSimpleSchema<{ readonly OrderNumber: string }>(
      (v): v is { readonly OrderNumber: string } =>
        isRecord(v) && typeof v['OrderNumber'] === 'string',
      'Expected OrderNumber string.',
    ),
    response: makeSimpleSchema<Record<string, unknown>>(
      (v): v is Record<string, unknown> => isNamedFormAck(v, 'fs_P43070_W43070A'),
      'Expected confirmed P43070 acknowledgement.',
    ),
    recoveryGrids: [jdeBrowseGrid('F4201', [1])],
  })

  it('works end-to-end with defineOperation, createTypedSender, withIdentity, and AIS servlet helpers', async () => {
    const { host } = createLocalFakeHost({
      respond(cb, orchestration) {
        if (orchestration === 'ORCH_RELEASE_HOLD') {
          cb({
            jde__status: 'SUCCESS',
            forms: [{ fs_P43070_W43070A: { data: {}, errors: [], warnings: [] } }],
          })
          return
        }
        cb({})
      },
      respondService(cb, service) {
        if (service === '/dataservice.ais') {
          cb({
            fs_DATABROWSE_F0005: {
              data: {
                gridData: {
                  rowset: [{ F0005_KY: 'C1', F0005_DL01: 'Credit Hold' }],
                },
              },
            },
          })
          return
        }
        if (service === '/jargonservice.ais') {
          cb({ requestedItems: [{ szDict: 'DOCO', colTitle: 'Order Number' }] })
          return
        }
        cb({})
      },
    })

    const e1 = connectHost({ hostWindow: { top: host } })
    const identity: IdentitySnapshot = {
      userId: e1.user.userId,
      environment: e1.user.environment,
    }
    const send = withIdentity(createTypedSender(e1.client), {
      getCurrentIdentity: () => identity,
      expected: identity,
    })

    const ack = await send(RELEASE_HOLD_OP, { OrderNumber: '240118' })
    expect(ack).toEqual({
      jde__status: 'SUCCESS',
      forms: [{ fs_P43070_W43070A: { data: {}, errors: [], warnings: [] } }],
    })

    const udcs = await fetchUdcOptions(e1.client, '42', 'HC')
    expect(udcs).toEqual([{ code: 'C1', description: 'Credit Hold' }])

    const labels = await fetchJargonLabels(e1.client, ['F4201_DOCO'])
    expect(labels).toEqual({ DOCO: 'Order Number' })
  })

  it('keeps a code-only expiry sent through a typed mutation', async () => {
    const { host, calls } = createLocalFakeHost({
      respond: (cb) => cb('{"errorCode":"SESSION_EXPIRED"}'),
    })
    const send = createTypedSender(connectHost(host).client)
    await expect(send(RELEASE_HOLD_OP, { OrderNumber: '240118' })).rejects.toMatchObject({
      name: 'AisSessionExpiredError',
      dispatch: 'sent',
      status: undefined,
    })
    expect(calls).toHaveLength(1)
  })

  it('never confirms an empty {} JAS callback as a mutation acknowledgement under createTypedSender', async () => {
    const { host } = createLocalFakeHost({ respond: (cb) => cb('{}') })
    const e1 = connectHost({ hostWindow: { top: host } })
    const send = createTypedSender(e1.client)

    const err = await send(RELEASE_HOLD_OP, { OrderNumber: '240118' }).catch(
      (caught: unknown) => caught,
    )
    expect(isJdeError(err)).toBe(true)
    expect((err as { code?: unknown }).code).toBe('uncertain')
    expect((err as { dispatch?: unknown }).dispatch).toBe('sent')
  })

  it('passes the full @tamesystems/jde-ais/testing transport conformance suite', async () => {
    const summary = await runTransportConformance('jde-jas Classic Page transport', (scenario) => {
      let dispatches = 0
      const respondFor = (kind: TransportScenarioKind): ((cb: AISServiceCallback) => void) => {
        switch (kind) {
          case 'dropped':
            return (cb) => cb('{truncated-json')
          case 'timeout':
            return () => {}
          case 'http-444':
          case 'expired-body':
            return (cb) => cb({ sysErrors: [{ TITLE: 'JAS_MSG317: Invalid Token' }] })
          case 'malformed-sibling':
            return (cb) =>
              cb({
                forms: [
                  {
                    fs_P4114_W4114A: { data: {}, errors: [], warnings: [] },
                    fs_OTHER_FORM: 'not-an-object',
                  },
                ],
              })
          case 'truncated-grid':
            return (cb) =>
              cb({
                fs_DATABROWSE_F41021: {
                  data: {
                    gridData: {
                      rowset: [{ F41021_LITM: 'OTHER' }],
                      summary: { records: 5, moreRecords: true },
                    },
                  },
                },
              })
          case 'confirmed-read':
            return (cb) => cb({ ok: true })
          case 'confirmed-mutation':
            return (cb) =>
              cb({
                jde__status: 'SUCCESS',
                forms: [{ fs_P4114_W4114A: { data: {}, errors: [], warnings: [] } }],
              })
        }
      }
      const responder = respondFor(scenario)
      const { host } = createLocalFakeHost({
        respond(cb) {
          dispatches += 1
          responder(cb)
        },
      })
      const e1 = connectHost({
        hostWindow: { top: host },
        timeoutMs: scenario === 'timeout' ? 15 : 5_000,
      })
      return {
        client: e1.client,
        dispatchCount: () => dispatches,
      }
    })
    expect(summary.passed).toBeGreaterThanOrEqual(8)
  })

  it('accepts browser Window and MessageEvent structurally without casts', () => {
    expectTypeOf<Window>().toExtend<HostWindowLike>()
    expectTypeOf<Window>().toExtend<PageHelperWindow>()
    expectTypeOf<MessageEvent>().toExtend<CafeOneInterconnectEvent>()
  })
})

const routes = ['orchestration', 'service', 'files'] as const

function dispatch(
  client: OrchestrationClient,
  route: (typeof routes)[number],
  options: AISServiceOptions = {},
  payload: Record<string, unknown> = {},
) {
  switch (route) {
    case 'orchestration':
      return client.invoke('O', payload, options)
    case 'service':
      return client.callAISService!('/service.ais', payload, options)
    case 'files':
      return client.invokeWithFiles!('O', payload, null, options)
  }
}

function allRoutes(respond: (callback: AISServiceCallback) => void) {
  return createLocalFakeHost({ respond, respondService: respond, respondFiles: respond })
}

function throwOnRead(target: object, key: PropertyKey) {
  return Object.defineProperty(target, key, {
    get() {
      throw new JdeConfigurationError('after handoff')
    },
  })
}

describe.each(routes)('%s dispatch', (route) => {
  it('treats both expiry codes as sent without an HTTP status', async () => {
    for (const code of ['SESSION_EXPIRED', 'INVALID_TOKEN']) {
      for (const key of ['errorCode', 'code']) {
        const { host } = allRoutes((cb) => cb({ [key]: code, jde__status: 'SUCCESS' }))
        await expect(dispatch(connectHost(host).client, route)).rejects.toMatchObject({
          name: 'AisSessionExpiredError',
          dispatch: 'sent',
          status: undefined,
        })
      }
    }
  })

  it('contains callback inspection and never adopts a thenable', async () => {
    for (const reply of [
      '<html>login</html>',
      throwOnRead({}, 'then'),
      throwOnRead({}, 'errorCode'),
      Promise.resolve({ ok: true }),
      { sysErrors: throwOnRead([], 0) },
    ]) {
      const { host } = allRoutes((cb) => queueMicrotask(() => cb(reply)))
      throwOnRead(host, 'CheckForOracleSSOLoginPage')
      await expect
        .soft(dispatch(connectHost(host).client, route))
        .rejects.toBeInstanceOf(OutcomeUnknownError)
    }
  })

  it('preserves business data when the host changes its reply after the callback', async () => {
    const { host } = allRoutes((cb) => {
      const reply = JSON.parse('{"then":"later"}') as object
      cb(reply)
      throwOnRead(reply, 'then')
      cb('<html>login</html>')
    })
    const check = vi.fn()
    host.CheckForOracleSSOLoginPage = check
    await expect(dispatch(connectHost(host).client, route)).resolves.toHaveProperty('then', 'later')
    expect(check).not.toHaveBeenCalled()
  })

  it('keeps a proxy throw uncertain even if diagnostics throw', async () => {
    const fail = () => {
      throw new JdeConfigurationError('after handoff')
    }
    const logging = vi.spyOn(console, 'error').mockImplementation(fail)
    try {
      await expect(
        dispatch(connectHost(allRoutes(fail).host).client, route),
      ).rejects.toBeInstanceOf(OutcomeUnknownError)
    } finally {
      logging.mockRestore()
    }
  })

  it('prepares once before checking authority and preserves a denied permit', async () => {
    const order: string[] = []
    const { host } = allRoutes((cb) => {
      order.push('send')
      cb({})
    })
    const { client } = connectHost(host)
    const payload = {
      get id() {
        order.push('prepare')
        return '001'
      },
    }
    const beforeSend = () => {
      order.push('guard')
    }
    await dispatch(client, route, { beforeSend }, payload)
    expect(order).toEqual(['prepare', 'guard', 'send'])
    order.length = 0
    const denied = new JdeConfigurationError('session changed')
    let current = true
    const changed = {
      get id() {
        current = false
        return '001'
      },
    }
    await expect(async () =>
      dispatch(
        client,
        route,
        {
          beforeSend() {
            if (!current) {
              throw denied
            }
          },
        },
        changed,
      ),
    ).rejects.toBe(denied)
    await expect(async () =>
      dispatch(
        client,
        route,
        { beforeSend },
        {
          get id(): never {
            throw denied
          },
        },
      ),
    ).rejects.toBe(denied)
    expect(order).toEqual([])
  })

  it('refuses a replaced proxy before consuming a permit', async () => {
    const respond = vi.fn((cb: AISServiceCallback) => cb({}))
    const { host } = allRoutes(respond)
    const { client } = connectHost(host)
    host.AISProxy = allRoutes(respond).host.AISProxy
    host.getUserId = () => 'USER2'
    const beforeSend = vi.fn()
    await expect(async () => dispatch(client, route, { beforeSend })).rejects.toBeInstanceOf(
      JdeConfigurationError,
    )
    expect(beforeSend).not.toHaveBeenCalled()
    expect(respond).not.toHaveBeenCalled()
  })

  it('refuses version and byte requirements before dispatch', async () => {
    const respond = vi.fn((cb: AISServiceCallback) => cb('{}'))
    const { client } = connectHost(allRoutes(respond).host)
    const beforeSend = vi.fn()
    for (const options of [
      { orchestrationVersion: 'v3', responseBytesMax: 1 },
      { orchestrationVersion: 'v3' },
      { responseBytesMax: 1 },
    ] as const) {
      await expect(async () =>
        dispatch(client, route, { ...options, beforeSend }),
      ).rejects.toBeInstanceOf(JdeConfigurationError)
    }
    expect(beforeSend).not.toHaveBeenCalled()
    expect(respond).not.toHaveBeenCalled()
  })
})

describe('host ownership and service fidelity', () => {
  it('rejects conflicting page and discovery hosts', () => {
    const { host } = createLocalFakeHost()
    const page = { top: createLocalFakeHost().host, callAISService: vi.fn() }
    expect(() => connectHost(host, { hostWindow: page })).toThrow(JdeConfigurationError)
    expect(() => connectHost(host, { pageWindow: page })).toThrow(JdeConfigurationError)
  })

  it('never borrows ambient helpers or switches an invalid explicit host', () => {
    const { host } = createLocalFakeHost()
    vi.stubGlobal('window', { top: createLocalFakeHost().host, callAISService: vi.fn() })
    try {
      expect.soft('callAISService' in connectHost(host).client).toBe(false)
      Reflect.deleteProperty(host.AISProxy, 'callOrchestration')
      expect.soft(() => connectHost(host)).toThrow(JdeConfigurationError)
      expect.soft(() => connectHost(host, {})).toThrow(JdeConfigurationError)
      Object.defineProperty(host, 'AISProxy', {
        get() {
          throw new Error('blocked')
        },
      })
      expect.soft(() => connectHost(host)).toThrow(JdeConfigurationError)
      expect.soft(() => connectHost(host, {})).toThrow(JdeConfigurationError)
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('refuses multipart and binary services before calling the host', async () => {
    const { host, serviceCalls } = createLocalFakeHost({ respondService: (cb) => cb({}) })
    const { client } = connectHost(host)
    const beforeSend = vi.fn()
    const part = { fileName: 'a.pdf', mimeType: 'application/pdf', bytes: new Uint8Array([1, 2]) }
    await expect
      .soft(
        uploadMediaObjectFile(client, { ...part, moStructure: 'GT', moKey: ['1'] }, { beforeSend }),
      )
      .rejects.toBeInstanceOf(JdeConfigurationError)
    for (const options of [
      { files: [part] },
      { payloadField: 'moAdd' },
      { responseType: 'binary' },
    ] as const) {
      await expect
        .soft(async () => dispatch(client, 'service', { ...options, beforeSend }))
        .rejects.toBeInstanceOf(JdeConfigurationError)
    }
    expect(beforeSend).not.toHaveBeenCalled()
    expect(serviceCalls).toEqual([])
  })

  it('binds a detached version-only helper without advertising metadata', async () => {
    const pageWindow = {
      callAISServiceV2(_input: unknown, _service: string, cb: AISServiceCallback) {
        cb({ bound: this === pageWindow })
      },
    }
    const { client } = connectHost(createLocalFakeHost().host, { pageWindow })
    await expect(dispatch(client, 'service', { version: SERVICE_VERSION_2 })).resolves.toEqual({
      bound: true,
    })
    expect('discover' in client).toBe(false)
    expect('capabilities' in client).toBe(false)
  })

  it('prepares file options and binds the file receiver before the guard', async () => {
    const { host } = createLocalFakeHost()
    const proxy = host.AISProxy
    const order: string[] = []
    proxy.callOrchestrationHandleFiles = function (input, files, download, name, cb) {
      order.push('send')
      cb({ bound: this === proxy, input, files, download, name })
    }
    const { client } = connectHost(host)
    const response = client.invokeWithFiles!('O', {}, null, {
      get isDownload() {
        order.push('download')
        return true
      },
      beforeSend() {
        order.push('guard')
      },
    })
    expect(order).toEqual(['download', 'guard', 'send'])
    await expect(response).resolves.toEqual({
      bound: true,
      input: {},
      files: null,
      download: true,
      name: 'O',
    })
  })

  it('requires an exact helper or native service route', async () => {
    const helper = vi.fn((_input: unknown, _service: string, cb: AISServiceCallback) => cb({}))
    const pageWindow = { callAISService: helper }
    const { host, serviceCalls } = createLocalFakeHost({ respondService: (cb) => cb({ ok: true }) })
    const native = connectHost(host, { pageWindow }).client
    await native.callAISService!('/service.ais', {}, { version: SERVICE_VERSION_3 })
    expect
      .soft(serviceCalls)
      .toEqual([{ service: '/service.ais', payload: {}, version: SERVICE_VERSION_3 }])
    const base = connectHost(createLocalFakeHost().host, { pageWindow }).client
    await expect
      .soft(fetchDataServiceNextPage(base, 'page=1'))
      .rejects.toBeInstanceOf(JdeConfigurationError)
    const v2 = connectHost(createLocalFakeHost().host, {
      pageWindow: { ...pageWindow, callAISServiceV2: helper },
    }).client
    await expect.soft(executeWidget(v2, 'W1')).rejects.toBeInstanceOf(JdeConfigurationError)
    const beforeSend = vi.fn()
    await expect
      .soft(async () => dispatch(base, 'service', { version: SERVICE_VERSION_2, beforeSend }))
      .rejects.toBeInstanceOf(JdeConfigurationError)
    expect(beforeSend).not.toHaveBeenCalled()
    expect(helper).not.toHaveBeenCalled()
  })

  it.each(['discover', 'capabilities'] as const)(
    'checks %s envelopes and accepts real empty lists',
    async (probe) => {
      const empty = probe === 'discover' ? { services: [] } : { capabilityList: [] }
      let reply: unknown = empty
      const { host } = createLocalFakeHost({ respondService: (cb) => cb(reply) })
      const { client } = connectHost(host)
      await expect(client[probe]!()).resolves.toEqual(
        probe === 'discover' ? [] : { capabilities: [] },
      )
      if (probe === 'discover') {
        reply = [{ name: 'O', description: 'Invalid Token' }]
        await expect.soft(client.discover!()).resolves.toMatchObject([{ name: 'O' }])
      }
      for (reply of [
        { status: 'ERROR', message: 'Access denied' },
        { ...empty, status: 'ERROR' },
        { unexpected: true },
      ]) {
        await expect.soft(client[probe]!()).rejects.toBeInstanceOf(OutcomeUnknownError)
        await expect(client.callAISService!('/raw', {})).resolves.toEqual(reply)
      }
    },
  )

  it('keeps login and token terms in business data verbatim', async () => {
    const check = vi.fn((text: string) => text.includes('Oracle Access Manager'))
    for (const reply of [
      { jde__status: 'SUCCESS', product: 'Oracle Access Manager' },
      { jde__status: 'SUCCESS', description: 'Invalid Token' },
    ]) {
      const { host } = createLocalFakeHost({
        respond: (cb) => cb('product' in reply ? JSON.stringify(reply) : reply),
      })
      host.CheckForOracleSSOLoginPage = check
      await expect.soft(connectHost(host).client.invoke('O', {})).resolves.toEqual(reply)
    }
    expect(check).not.toHaveBeenCalled()
  })
})

describe('profile evidence', () => {
  it.each([
    { userId: 42, env: 0, role: 7 },
    Object.create({ userId: 'OLD' }) as object,
    { displayOnly: true, userId: 'UNVERIFIED', role: 'ADMIN' },
  ])('requires a trusted fallback for an invalid profile %#', (info) => {
    const { host } = createLocalFakeHost({ userId: '' })
    host.getUserInfo = () => info
    expect.soft(() => connectHost(host)).toThrow(JdeConfigurationError)
    host.getUserId = () => '00042'
    expect(connectHost(host).user).toEqual({
      userId: '00042',
      userName: 'User One',
      environment: 'JPD920',
    })
  })

  it('accepts only own boolean authority and preserves address numbers', () => {
    const { host } = createLocalFakeHost()
    host.CHP_SP = Object.assign(Object.create({ userHasPublishAuthority: true }) as object, {
      userHasCreateAuthority: true,
      userHasReserveAuthority: 'true',
    })
    for (const addressNumber of [0, '00042']) {
      host.getUserInfo = () => ({ userId: ' 001 ', addressNumber })
      expect.soft(connectHost(host).user).toMatchObject({
        userId: ' 001 ',
        addressNumber: String(addressNumber),
        udoAuthority: { canCreate: true, canPublish: false, canReserve: false },
      })
    }
    host.CHP_SP = { userHasPublishAuthority: 1 }
    expect(connectHost(host).user.udoAuthority).toBeUndefined()
  })

  it('skips blank fallback fields and tries the next role getter', () => {
    const { host } = createLocalFakeHost({ environment: '\t', userName: ' ' })
    host.getLoginRole = () => '   '
    host.getRole = () => 'OPS'
    expect(connectHost(host).user).toStrictEqual({ userId: 'USER1', role: 'OPS' })
  })

  it('isolates unreadable optional properties and wraps a failed required ID lookup', () => {
    const { host } = createLocalFakeHost()
    host.getUserId = () => {
      throw new Error('missing')
    }
    expect(() => connectHost(host)).toThrow(JdeConfigurationError)
    host.getUserId = () => '001'
    for (const key of [
      'getUserName',
      'getUserInfo',
      'CHP_SP',
      'runE1UBE',
      'getFormInterconnectById',
    ]) {
      const partial = throwOnRead({ ...host }, key)
      expect.soft(() => connectHost(partial).user.userId, key).not.toThrow()
    }
    host.getUserInfo = () => throwOnRead({ userId: '002' }, 'fullName')
    expect(connectHost(host).user).toMatchObject({ userId: '002', userName: 'User One' })
  })

  it('keeps orchestration when optional proxy and page methods are unreadable', async () => {
    const { host } = createLocalFakeHost()
    const pageWindow: PageHelperWindow = {}
    for (const key of ['callService', 'callOrchestrationHandleFiles']) {
      throwOnRead(host.AISProxy, key)
      expect.soft(() => connectHost(host), key).not.toThrow()
    }
    for (const key of [
      'callAISService',
      'callAISServiceV2',
      'callAISServiceV3',
      'DISCOVER_SERVICE',
      'runE1App',
      'launchE1Page',
    ]) {
      throwOnRead(pageWindow, key)
    }
    const e1 = connectHost(host, { pageWindow })
    expect('callAISService' in e1.client).toBe(false)
    expect('invokeWithFiles' in e1.client).toBe(false)
    expect(e1.openApp).toBeUndefined()
    expect(e1.openPage).toBeUndefined()
    await expect(e1.client.invoke('O', {})).resolves.toEqual({})
  })

  it('snapshots each optional property once even when the host is the page', () => {
    const { host } = createLocalFakeHost()
    const getUserInfo = vi.fn(() => ({ userId: '0001' }))
    const reads = [
      ['getUserInfo', getUserInfo],
      ['CHP_SP', { userHasPublishAuthority: true }],
      ['runE1App', vi.fn()],
      ['callAISService', vi.fn()],
    ] as const
    const getters = reads.map(([key, value]) => {
      const get = vi.fn(() => value)
      Object.defineProperty(host, key, { get })
      return get
    })
    expect(connectHost({ hostWindow: host }).user.userId).toBe('0001')
    expect(getUserInfo).toHaveBeenCalledTimes(1)
    expect(getters.map((get) => get.mock.calls.length)).toEqual([1, 1, 1, 1])
  })
})

describe('exact app launches', () => {
  const app = { appId: 'P4210', formId: 'W4210E' }
  const watchlistId = 'WL_HELD'
  const params = { '1': '00001' }

  it('refuses missing and incompatible launch variants without fallback', () => {
    const { host } = createLocalFakeHost()
    const launch = vi.fn()
    host.runE1App = launch
    const ordinary = connectHost(host)
    for (const variant of [
      { watchlistId },
      { queryId: 'Q' },
      { personalFormId: 'PF' },
      { adhocQueryJSON: {} },
    ]) {
      expect.soft(ordinary.openApp!({ ...app, ...variant })).toBe(false)
    }
    host.runE1AppFromWatchlist = launch
    host.runE1AppWithUDO = launch
    host.runE1AppWithQuery = launch
    const full = connectHost(host)
    for (const variant of [
      { watchlistId, params },
      { watchlistId, queryId: 'Q' },
      { personalFormId: 'PF', adhocQueryJSON: {} },
      { personalFormId: 'PF', params },
      { queryId: 'Q', mode: 2 },
    ]) {
      expect.soft(full.openApp!({ ...app, ...variant })).toBe(false)
    }
    expect(launch).not.toHaveBeenCalled()
    expect(full.openApp!({ ...app, queryId: 'Q', params })).toBe(true)
    expect(launch).toHaveBeenCalledWith('P4210', 'W4210E', '', 'Q', '|1|', '|00001|', '')
  })

  it('exposes a watchlist-only launcher', () => {
    const { host } = createLocalFakeHost()
    const launch = vi.fn()
    host.runE1AppFromWatchlist = launch
    const e1 = connectHost(host)
    expect(e1.openApp?.({ ...app, watchlistId })).toBe(true)
    expect(e1.openApp!(app)).toBe(false)
    expect(launch).toHaveBeenCalledExactlyOnceWith('P4210', 'W4210E', '', watchlistId)
  })

  it('preserves explicit mode on the top host or refuses a helper-only launch', () => {
    const { host } = createLocalFakeHost()
    const helper = vi.fn()
    const pageWindow = { runE1App: helper }
    const request = { ...app, mode: 2 }
    expect.soft(connectHost(host, { pageWindow }).openApp!(request)).toBe(false)
    const top = vi.fn()
    host.runE1App = top
    for (const e1 of [connectHost({ hostWindow: host }), connectHost(host, { pageWindow })]) {
      expect(e1.openApp!(request)).toBe(true)
    }
    expect(top.mock.calls).toEqual(Array(2).fill(['P4210', 'W4210E', '', '', '', '', '', 2]))
    expect(helper).not.toHaveBeenCalled()
  })

  it('rejects ambiguous interconnects and preserves value padding', () => {
    const { host } = createLocalFakeHost()
    const launch = vi.fn()
    host.runE1App = launch
    const e1 = connectHost(host)
    const invalid: Record<string, string>[] = [
      { '1': 'SO|BAD' },
      { '1': 'A', '1|': 'B' },
      { '|': 'A' },
      { ' ': 'A' },
      { ' DOCO ': '1', DOCO: '2' },
    ]
    expect
      .soft(invalid.map((params) => e1.openApp!({ ...app, params })))
      .toEqual([false, false, false, false, false])
    expect.soft(launch).not.toHaveBeenCalled()
    expect(e1.openApp!({ ...app, params: { ...params, '2': '  M30', '3': '0' } })).toBe(true)
    expect(launch).toHaveBeenLastCalledWith(
      'P4210',
      'W4210E',
      '',
      '',
      '',
      '|1|2|3|',
      '|00001|  M30|0|',
      1,
    )
  })
})

describe('CafeOne boundaries', () => {
  const origin = 'https://jde.example'
  const data = { cafeOneParams: { DOCO: '00001' } }

  it('requires known matching origins for standalone and connected subscriptions', () => {
    const { host } = createLocalFakeHost()
    const receive = vi.fn()
    for (const value of [undefined, '', 'null']) {
      const { win, dispatch } = createFakeMessageWindow()
      win.location = value === undefined ? undefined : { origin: value }
      const unsubscribe = subscribeCafeOneInterconnect(receive, win)
      dispatch({ data, origin: value ?? 'https://other.example' })
      unsubscribe()
      expect
        .soft(connectHost(host, { pageWindow: win }).subscribeCafeOneInterconnect)
        .toBeUndefined()
    }
    const { win, dispatch } = createFakeMessageWindow()
    const unsubscribe = subscribeCafeOneInterconnect(receive, win)
    for (const value of [undefined, '', 'null', 'https://other.example', origin]) {
      dispatch({ data, origin: value })
    }
    unsubscribe()
    expect.soft(receive).toHaveBeenCalledExactlyOnceWith({ DOCO: '00001' })
    throwOnRead(win, 'location')
    expect(() => subscribeCafeOneInterconnect(receive, win)()).not.toThrow()
    expect(connectHost(host, { pageWindow: win }).subscribeCafeOneInterconnect).toBeUndefined()
  })

  it('uses only own data and rejects ambiguous map keys', () => {
    const map = parseCafeOneMessagePayload({ cafeOneParams: { ['__proto__']: '00001', DOCO: 0 } })!
    expect.soft(Object.getPrototypeOf(map)).toBeNull()
    expect.soft(map['__proto__']).toBe('00001')
    expect.soft(map['toString']).toBeUndefined()
    expect(map['DOCO']).toBe('0')
    expect
      .soft(parseCafeOneMessagePayload({ cafeOneParams: { ' DOCO ': 1, DOCO: 2 } }))
      .toBeUndefined()
    expect.soft(parseCafeOneMessagePayload(Object.create(data))).toBeUndefined()
    const get = vi.fn(() => {
      throw new Error('unreadable')
    })
    const trap = (key: string) => Object.defineProperty({}, key, { enumerable: true, get })
    expect(parseCafeOneMessagePayload(trap('cafeOneParams'))).toBeUndefined()
    expect(parseCafeOneMessagePayload({ cafeOneParams: trap('DOCO') })).toBeUndefined()
    expect(get).not.toHaveBeenCalled()
  })

  it('selects each reader and checks availability on its own receiver', () => {
    const { host } = createLocalFakeHost()
    const id = { getFormInterconnectById: () => 0 }
    const desc = { getFormInterconnectByDesc: () => '0042' }
    for (const [page, top] of [
      [id, desc],
      [desc, id],
    ] as const) {
      const available = vi.fn(() => true)
      const receiver = { ...host, ...top, formInterconnectAvailable: available }
      const e1 = connectHost({ hostWindow: { top: receiver, ...page } })
      expect.soft(e1.readCafeOneInterconnect!('Order', true)).toBe('0042')
      expect.soft(e1.readCafeOneInterconnect!('1')).toBe('0')
      expect.soft(available.mock.contexts).toEqual([receiver])
    }
    const same = connectHost(
      { ...host, ...id },
      { pageWindow: { ...id, formInterconnectAvailable: () => false } },
    )
    expect(same.readCafeOneInterconnect!('1')).toBeUndefined()
    const check = vi.fn(() => false)
    const getter = vi.fn(() => check)
    const pageWindow = Object.defineProperty({ ...id, ...desc }, 'formInterconnectAvailable', {
      get: getter,
    })
    const readers = connectHost(host, { pageWindow })
    expect(readers.readCafeOneInterconnect!('1')).toBeUndefined()
    check.mockReturnValue(true)
    expect(readers.readCafeOneInterconnect!('Order', true)).toBe('0042')
    expect(getter).toHaveBeenCalledTimes(1)
    const blocked = connectHost(host, {
      pageWindow: throwOnRead({ ...id }, 'formInterconnectAvailable'),
    })
    expect(blocked.readCafeOneInterconnect!('1')).toBeUndefined()
  })

  it('invalidates a removed subscriber during snapshot dispatch and removes once', () => {
    const { win, dispatch } = createFakeMessageWindow()
    const remove = vi.fn(win.removeEventListener!)
    win.removeEventListener = remove
    const first = subscribeCafeOneInterconnect(() => second(), win)
    const stale = vi.fn()
    const second = subscribeCafeOneInterconnect(stale, win)
    dispatch({ data, origin })
    second()
    expect.soft(stale).not.toHaveBeenCalled()
    expect(remove).toHaveBeenCalledTimes(1)
    first()
  })
})
