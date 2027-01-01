// @vitest-environment happy-dom
import { createRoot } from 'remix/component'
import { afterEach, describe, expect, it, vi } from 'vite-plus/test'

import {
  computeSourceFingerprint,
  type EnvCompareSource,
  type StudioComponentId,
  type StudioUdoType,
  type UdoSnapshotRecord,
} from '@tamesystems/jde-orchestrator'
import { effectsOf } from './effects.ts'
import {
  compareEnvironmentClosure,
  connectLiveTargetEnvClient,
  createOfflineStudioClient,
  createOfflineTargetEnvClient,
  createOfflineStudioWriteClient,
  createSnapshotTargetEnvClient,
  createStudioReadClient,
  formatCncCompareReportMarkdown,
  LifecycleModal,
  openWorkbenchDoc,
  OrchestratorStudio,
  type EnvComparisonReport,
  type StudioReadClient,
  type WorkbenchAsyncTicket,
} from './index.ts'

// happy-dom can't parse `@layer` rules Remix inserts for `css()`; styles aren't under test here.
CSSStyleSheet.prototype.insertRule = () => 0

function flushMicrotasks(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 35))
}

function extractUrl(input: string | URL | Request): string {
  if (typeof input === 'string') {
    return input
  }
  return input instanceof URL ? input.href : input.url
}

function clickButton(container: HTMLElement, text: string): HTMLButtonElement {
  const btn = Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find((b) =>
    b.textContent?.includes(text),
  )
  expect(btn, `Expected button "${text}"`).toBeDefined()
  btn!.click()
  return btn!
}

function setFieldValue(container: HTMLElement, selector: string, value: string): void {
  const el = container.querySelector<HTMLInputElement | HTMLTextAreaElement>(selector)
  expect(el, `Expected field "${selector}"`).not.toBeNull()
  el!.value = value
  el!.dispatchEvent(new Event('input', { bubbles: true }))
}

function setSelectValue(container: HTMLElement, selector: string, value: string): void {
  const el = container.querySelector<HTMLSelectElement>(selector)
  expect(el, `Expected select "${selector}"`).not.toBeNull()
  el!.value = value
  el!.dispatchEvent(new Event('change', { bubbles: true }))
}

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

interface FakeUdoEntry {
  readonly metaData: Record<string, unknown>
  readonly name?: string | undefined
  readonly description?: string | undefined
  readonly productCode?: string | undefined
  readonly category?: string | undefined
  readonly subType?: string | undefined
}

function isFakeUdoEntry(entry: Record<string, unknown> | FakeUdoEntry): entry is FakeUdoEntry {
  return (
    'metaData' in entry &&
    entry['metaData'] !== null &&
    typeof entry['metaData'] === 'object' &&
    !Array.isArray(entry['metaData'])
  )
}

function handleGetSingleUdo(
  url: string,
  udos: Readonly<Record<string, Record<string, unknown> | FakeUdoEntry>>,
): Response | undefined {
  const match = /\/jderest\/studio\/udo\/getSingle\/([^/]+)\/([^/]+)$/.exec(url)
  if (!match) {
    return undefined
  }
  const omwId = decodeURIComponent(match[2] ?? '')
  const entry = udos[omwId]
  if (!entry) {
    return jsonResponse({ message: `${omwId} not found` }, 404)
  }
  const { metaData, ...rest } = isFakeUdoEntry(entry) ? entry : { metaData: entry }
  const defaultName = typeof metaData['name'] === 'string' ? metaData['name'] : omwId
  return jsonResponse({
    omwObjectName: omwId,
    udoType: decodeURIComponent(match[1] ?? 'ORCH'),
    group: 'Shared',
    ...rest,
    name: rest.name ?? defaultName,
    metaData: JSON.stringify(metaData),
  })
}

function handleTokenRequest(
  body: string | undefined,
  environment: string,
  issuedToken: string,
): Response {
  const parsed = JSON.parse(body ?? '{}') as { username?: string; environment?: string }
  return jsonResponse({
    username: parsed.username ?? 'PY_AUDITOR',
    environment: parsed.environment ?? environment,
    role: '*ALL',
    userInfo: { token: issuedToken, alphaName: 'PY Auditor' },
  })
}

function createFakeTargetAisFetch(options: {
  readonly environment: string
  readonly token?: string
  readonly udos: Readonly<Record<string, Record<string, unknown> | FakeUdoEntry>>
  readonly calls: { method: string; url: string; body?: string }[]
  readonly loginDelay?: Promise<void>
}): typeof globalThis.fetch {
  const issuedToken = options.token ?? 'TARGET_PY_TOKEN_001'
  return async (input, init) => {
    const url = extractUrl(input)
    const body = typeof init?.body === 'string' ? init.body : undefined
    options.calls.push({
      method: init?.method ?? 'GET',
      url,
      ...(body !== undefined ? { body } : {}),
    })
    if (url.endsWith('/jderest/v2/tokenrequest')) {
      await options.loginDelay
      return handleTokenRequest(body, options.environment, issuedToken)
    }
    if (url.endsWith('/jderest/v2/tokenrequest/logout')) {
      return jsonResponse({ deprecated: false })
    }
    return (
      handleGetSingleUdo(url, options.udos) ?? jsonResponse({ message: `Unexpected ${url}` }, 404)
    )
  }
}

function makeLiveSourceClient(options: {
  readonly environment?: string
  readonly delaySingle?: Promise<void>
}): StudioReadClient {
  const offline = createOfflineStudioClient()
  return {
    ...offline,
    mode: 'live',
    environment: options.environment ?? 'JDV920',
    username: 'JDE_DEV',
    endpoint: 'https://dv-ais.example.com',
    async getSingleUdo(udoType, omwObjectName) {
      if (options.delaySingle) {
        await options.delaySingle
      }
      return offline.getSingleUdo(udoType, omwObjectName)
    },
  }
}

describe('live-env-compare acceptance tests', () => {
  const roots: { dispose(): void }[] = []

  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    for (const r of roots.splice(0)) {
      r.dispose()
    }
    document.body.innerHTML = ''
  })

  it('rejects withheld or unrecognized manifests before reading rollback snapshots', () => {
    const manifest = { targetEnv: 'JPY920', rollbackSnapshots: {} }
    for (const status of ['withheld', 'READY', '', 'unknown', null, 0, {}]) {
      expect(() => createSnapshotTargetEnvClient(JSON.stringify({ ...manifest, status }))).toThrow(
        'Use a ready promotion manifest.',
      )
    }
    for (const status of [undefined, 'ready']) {
      expect(createSnapshotTargetEnvClient(JSON.stringify({ ...manifest, status })).format).toBe(
        'manifest',
      )
    }
  })

  it('keeps unverified reads visible in the changed filter and withholds the manifest', async () => {
    const sourceClient = makeLiveSourceClient({})
    const targetClient = {
      ...sourceClient,
      environment: 'JPY920',
      async getSingleUdo(type: Parameters<StudioReadClient['getSingleUdo']>[0], id: string) {
        if (id === 'ORCH_260101001') {
          throw new Error('Access denied')
        }
        return sourceClient.getSingleUdo(type, id)
      },
    }
    const report = await compareEnvironmentClosure({
      sourceClient,
      targetClient,
      rootUdoType: 'ORCH',
      rootOmwObjectName: 'ORCH_260101001',
    })
    expect(formatCncCompareReportMarkdown(report)).toContain(
      '| unverified | withheld | Not verified |',
    )
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    roots.push(root)
    root.render(
      <OrchestratorStudio
        studioClient={sourceClient}
        targetEnvClients={{ JPY920: targetClient }}
      />,
    )
    root.flush()
    await flushMicrotasks()
    await flushMicrotasks()
    clickButton(container, 'Lifecycle and publishing')
    await flushMicrotasks()
    clickButton(container, 'Compare environments')
    await flushMicrotasks()
    setSelectValue(container, '#lc-compare-injected-target', 'JPY920')
    await flushMicrotasks()
    clickButton(container, 'Compare with JPY920')
    await flushMicrotasks()
    await flushMicrotasks()
    root.flush()
    expect(container.textContent).toContain('0 changed')
    expect(container.textContent).toContain('1 unverified')
    const list = container.querySelector('[aria-label="Compared objects"]')!
    expect(list.textContent).toContain('Identical')
    const toggle = list.parentElement!.querySelector<HTMLButtonElement>('[role="switch"]')!
    toggle.click()
    await flushMicrotasks()
    root.flush()
    expect(list.textContent).not.toContain('Identical')
    expect(list.textContent).toContain('Unverified')
    expect(clickButton(container, 'Promotion manifest withheld').disabled).toBe(true)
  })

  it('AT1: connects read-only to a live AIS target via createAisTokenAuthClient, diffs real target UDOs, and logs out on disconnect', async () => {
    const sourceClient = makeLiveSourceClient({ environment: 'JDV920' })
    const rootUdo = await sourceClient.getSingleUdo('ORCH', 'ORCH_260101001')
    const dataReqUdo = await sourceClient.getSingleUdo('SREQ', 'SREQ_260101010')

    const calls: { method: string; url: string; body?: string }[] = []
    const pyMeta: Record<string, unknown> = {
      ...structuredClone(rootUdo.metaData),
      description: 'Prior JPY920 production-candidate transfer description',
      category: 'LegacyWarehouse',
    }
    const fakeFetch = createFakeTargetAisFetch({
      environment: 'JPY920',
      udos: {
        ORCH_260101001: pyMeta,
        SREQ_260101010: {
          name: dataReqUdo.name,
          description: dataReqUdo.description,
          productCode: dataReqUdo.productCode,
          category: dataReqUdo.category,
          subType: dataReqUdo.udoSubtype,
          metaData: structuredClone(dataReqUdo.metaData),
        },
      },
      calls,
    })

    const connection = await connectLiveTargetEnvClient({
      endpoint: 'https://py-ais.example.com',
      environment: 'JPY920',
      username: 'PY_AUDITOR',
      password: 'secret-password',
      fetch: fakeFetch,
    })

    expect(connection.client.mode).toBe('live')
    expect(connection.client.environment).toBe('JPY920')
    expect(calls[0]?.url).toBe('https://py-ais.example.com/jderest/v2/tokenrequest')

    // Read-only Gate 2 boundary: target client must refuse Studio write routes
    await expect(
      connection.client.requestReadJson('POST', '/jderest/studio/udo/save/ORCH', {}),
    ).rejects.toThrow(/refused non-allowlisted path/i)

    const report = await compareEnvironmentClosure({
      sourceClient,
      targetClient: connection.client,
      rootUdoType: 'ORCH',
      rootOmwObjectName: 'ORCH_260101001',
    })

    expect(report.sourceEnv).toBe('JDV920')
    expect(report.targetEnv).toBe('JPY920')
    const rootEntry = report.entries.find((e) => e.omwObjectName === 'ORCH_260101001')
    const identicalEntry = report.entries.find((e) => e.omwObjectName === 'SREQ_260101010')
    expect(rootEntry?.status).toBe('modified')
    expect(rootEntry?.fieldDiffs.length).toBeGreaterThanOrEqual(2)
    expect(identicalEntry?.status).toBe('identical')
    // GC-12.3: Confirmed live HTTP 404 on /udo/getSingle classifies absent target UDO as missing_in_target + create.
    const missingRule = report.entries.find((e) => e.omwObjectName === 'RULE_260101011')
    expect(missingRule?.status).toBe('missing_in_target')
    expect(report.manifest.objectsToPromote).toContainEqual(
      expect.objectContaining({ omwObjectName: 'RULE_260101011', action: 'create' }),
    )

    await connection.disconnect()
    expect(
      calls.some((c) => c.url === 'https://py-ais.example.com/jderest/v2/tokenrequest/logout'),
    ).toBe(true)

    // Pre-issued token path also creates a live read-only client without hitting /tokenrequest
    const tokenCalls: { method: string; url: string; body?: string }[] = []
    const tokenConn = await connectLiveTargetEnvClient({
      endpoint: 'https://pd-ais.example.com',
      environment: 'JPD920',
      username: 'PD_VIEWER',
      token: 'PREISSUED_TOKEN_99',
      fetch: createFakeTargetAisFetch({
        environment: 'JPD920',
        udos: { ORCH_260101001: pyMeta },
        calls: tokenCalls,
      }),
    })
    expect(tokenConn.client.environment).toBe('JPD920')
    expect(tokenCalls.length).toBe(0)
    const tokenSingle = await tokenConn.client.getSingleUdo('ORCH', 'ORCH_260101001')
    expect(tokenSingle.omwObjectName).toBe('ORCH_260101001')
    await tokenConn.disconnect()
  })

  it('AT2: compares offline against target snapshot bundle JSON and OmwPromotionManifest rollbackSnapshots, and rejects malformed JSON', async () => {
    const sourceClient = makeLiveSourceClient({ environment: 'JDV920' })
    const rootUdo = await sourceClient.getSingleUdo('ORCH', 'ORCH_260101001')
    const dataReqUdo = await sourceClient.getSingleUdo('SREQ', 'SREQ_260101010')

    // 1. Exported snapshot bundle ({ environment, objects })
    const bundleJson = JSON.stringify({
      environment: 'JPY920',
      objects: [
        {
          omwObjectName: 'ORCH_260101001',
          name: rootUdo.name,
          udoType: 'ORCH',
          lifecycle: 'shared',
          metaData: {
            ...structuredClone(rootUdo.metaData),
            description: 'Snapshot PY description',
          },
        },
        {
          omwObjectName: 'SREQ_260101010',
          name: dataReqUdo.name,
          udoType: 'SREQ',
          description: dataReqUdo.description,
          productCode: dataReqUdo.productCode,
          category: dataReqUdo.category,
          udoSubtype: dataReqUdo.udoSubtype,
          lifecycle: 'shared',
          metaData: structuredClone(dataReqUdo.metaData),
        },
      ],
    })

    const bundleClient = createSnapshotTargetEnvClient(bundleJson)
    const bundleReport = await compareEnvironmentClosure({
      sourceClient,
      targetClient: bundleClient,
      rootUdoType: 'ORCH',
      rootOmwObjectName: 'ORCH_260101001',
    })
    expect(bundleReport.targetEnv).toBe('JPY920')
    expect(bundleReport.entries.find((e) => e.omwObjectName === 'ORCH_260101001')?.status).toBe(
      'modified',
    )
    expect(bundleReport.entries.find((e) => e.omwObjectName === 'SREQ_260101010')?.status).toBe(
      'identical',
    )
    expect(bundleReport.entries.find((e) => e.omwObjectName === 'RULE_260101011')?.status).toBe(
      'missing_in_target',
    )
    expect(bundleReport.hazards.some((h) => h.code === 'ENV_MISSING_IN_TARGET')).toBe(true)

    // 2. OmwPromotionManifest JSON with rollbackSnapshots (round-tripped from bundleReport.manifest)
    expect(bundleReport.manifest.status).toBe('withheld')
    expect(() => createSnapshotTargetEnvClient(bundleReport.manifest)).toThrow(
      'Use a ready promotion manifest.',
    )
    const manifestClient = createSnapshotTargetEnvClient(
      JSON.stringify({ ...bundleReport.manifest, status: 'ready' }),
    )
    const manifestReport = await compareEnvironmentClosure({
      sourceClient,
      targetClient: manifestClient,
      rootUdoType: 'ORCH',
      rootOmwObjectName: 'ORCH_260101001',
    })
    expect(manifestReport.targetEnv).toBe('JPY920')
    expect(manifestReport.entries.find((e) => e.omwObjectName === 'ORCH_260101001')?.status).toBe(
      'modified',
    )
    const manifestSreq = manifestReport.entries.find((e) => e.omwObjectName === 'SREQ_260101010')
    expect(manifestSreq?.sourceFingerprint).toBe(manifestSreq?.targetFingerprint)
    expect(manifestSreq?.fieldDiffs.every((d) => d.path.startsWith('envelope.'))).toBe(true)
    expect(manifestReport.entries.find((e) => e.omwObjectName === 'RULE_260101011')?.status).toBe(
      'missing_in_target',
    )

    // 3. Rejects malformed JSON or unsupported shape with a clear error
    expect(() => createSnapshotTargetEnvClient('{not valid json')).toThrow(/json/i)
    expect(() => createSnapshotTargetEnvClient('[]')).toThrow(/object|bundle|manifest/i)
    expect(() => createSnapshotTargetEnvClient(JSON.stringify({ hello: 'world' }))).toThrow(
      /bundle|manifest|rollbackSnapshots/i,
    )
    expect(() =>
      createSnapshotTargetEnvClient(JSON.stringify({ environment: 'JPY920', objects: [{}] })),
    ).toThrow(/omwObjectName/i)
  })

  it('AT3: live readClient opens Live AIS setup without auto-connect or offline fallback, clears password after connect, supports targetEnvClients, shows Live AIS provenance badge and all field diffs', async () => {
    const sourceClient = makeLiveSourceClient({ environment: 'JDV920' })
    const rootUdo = await sourceClient.getSingleUdo('ORCH', 'ORCH_260101001')
    const deps = await sourceClient.getDependencies('ORCH', 'ORCH_260101001')
    const doc = openWorkbenchDoc({ family: 'orchestration', single: rootUdo })
    const ticket: WorkbenchAsyncTicket = {
      sessionId: 1,
      docLoadId: 1,
      family: 'orchestration',
      omwObjectName: rootUdo.omwObjectName,
      revision: 0,
      baseFingerprint: doc.baseFingerprint,
    }

    const calls: { method: string; url: string; body?: string }[] = []
    const pyTargetMeta: Record<string, unknown> = {
      ...structuredClone(rootUdo.metaData),
      description: 'Old PY description',
      category: 'OldCategory',
    }
    vi.stubGlobal(
      'fetch',
      createFakeTargetAisFetch({
        environment: 'JPY920',
        udos: { ORCH_260101001: pyTargetMeta },
        calls,
      }),
    )

    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    roots.push(root)
    root.render(
      <LifecycleModal
        canvasAttention={[]}
        doc={doc}
        dependencies={deps}
        usages={[]}
        readClient={sourceClient}
        writeClient={createOfflineStudioWriteClient('JDV920')}
        captureTicket={() => ticket}
        isDocumentTicketCurrent={() => true}
        onAppliedWrite={() => {}}
        onClose={() => {}}
      />,
    )
    root.flush()
    await flushMicrotasks()

    clickButton(container, 'Compare environments')
    await flushMicrotasks()
    root.flush()

    // Shows Live AIS setup, never auto-connects, never offers/falls back to Offline sample
    expect(container.textContent).toContain('Live AIS')
    expect(container.textContent).not.toContain('Offline sample')
    expect(calls.length).toBe(0)

    // Connect read-only to live AIS target
    setFieldValue(container, '#lc-live-endpoint', 'https://py-ais.example.com')
    setFieldValue(container, '#lc-live-env', 'JPY920')
    setFieldValue(container, '#lc-live-user', 'PY_AUDITOR')
    setFieldValue(container, '#lc-live-password', 'super-secret-pw')
    await flushMicrotasks()
    root.flush()
    clickButton(container, 'Connect read-only')
    await flushMicrotasks()
    await flushMicrotasks()
    root.flush()

    // Password was sent to tokenrequest and immediately cleared from state/DOM; zero writes sent
    expect(calls.some((c) => c.url.endsWith('/jderest/v2/tokenrequest'))).toBe(true)
    expect(calls.some((c) => /\/(save|reserve|delete|requestpublish)\b/i.test(c.url))).toBe(false)
    expect(container.textContent).toContain('JPY920')
    expect(container.querySelector('#lc-live-password')).toBeNull()

    // Run closure compare against the connected Live AIS target
    clickButton(container, 'Compare with JPY920')
    await flushMicrotasks()
    await flushMicrotasks()
    root.flush()

    // Shows Live AIS provenance badge and renders ALL per-UDO field diffs (not just fieldDiffs[0] + "(+1 more)")
    expect(container.textContent).toContain('Live AIS')
    expect(container.textContent).not.toContain('(+1 more)')
    expect(container.textContent).toContain('description')
    expect(container.textContent).toContain('category')

    // Disconnect and verify password field returns empty (was cleared from state)
    clickButton(container, 'Disconnect')
    await flushMicrotasks()
    root.flush()
    const pwInputAfter = container.querySelector<HTMLInputElement>('#lc-live-password')
    expect(pwInputAfter).not.toBeNull()
    expect(pwInputAfter!.value).toBe('')

    // Also verify OrchestratorStudio passes pre-injected targetEnvClients through to LifecycleModal
    const injectedCalls: { method: string; url: string; body?: string }[] = []
    const injectedPyClient = createStudioReadClient({
      session: {
        endpoint: 'https://py-injected.example.com',
        token: 'INJECTED_TOK',
        username: 'INJ_USER',
        environment: 'JPY920',
        role: '*ALL',
      },
      fetch: createFakeTargetAisFetch({
        environment: 'JPY920',
        udos: { ORCH_260101001: pyTargetMeta },
        calls: injectedCalls,
      }),
    })
    const studioContainer = document.createElement('div')
    document.body.append(studioContainer)
    const studioRoot = createRoot(studioContainer)
    roots.push(studioRoot)
    studioRoot.render(
      <OrchestratorStudio
        studioClient={sourceClient}
        targetEnvClients={{ JPY920: injectedPyClient }}
      />,
    )
    studioRoot.flush()
    await flushMicrotasks()
    await flushMicrotasks()
    studioRoot.flush()

    clickButton(studioContainer, 'Lifecycle and publishing')
    await flushMicrotasks()
    clickButton(studioContainer, 'Compare environments')
    await flushMicrotasks()
    setSelectValue(studioContainer, '#lc-compare-injected-target', 'JPY920')
    await flushMicrotasks()
    clickButton(studioContainer, 'Compare with JPY920')
    await flushMicrotasks()
    await flushMicrotasks()
    studioRoot.flush()

    expect(injectedCalls.some((c) => c.url.includes('/getSingle/ORCH/ORCH_260101001'))).toBe(true)
    expect(studioContainer.textContent).toContain('Live AIS')
    expect(studioContainer.textContent).toContain('category')
  })

  it('AT4: Snapshot mode parses pasted target snapshot or rollback manifest JSON and labels report provenance as Snapshot', async () => {
    const sourceClient = makeLiveSourceClient({ environment: 'JDV920' })
    const rootUdo = await sourceClient.getSingleUdo('ORCH', 'ORCH_260101001')
    const deps = await sourceClient.getDependencies('ORCH', 'ORCH_260101001')
    const doc = openWorkbenchDoc({ family: 'orchestration', single: rootUdo })
    const ticket: WorkbenchAsyncTicket = {
      sessionId: 1,
      docLoadId: 1,
      family: 'orchestration',
      omwObjectName: rootUdo.omwObjectName,
      revision: 0,
      baseFingerprint: doc.baseFingerprint,
    }

    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    roots.push(root)
    root.render(
      <LifecycleModal
        canvasAttention={[]}
        doc={doc}
        dependencies={deps}
        usages={[]}
        readClient={sourceClient}
        writeClient={createOfflineStudioWriteClient('JDV920')}
        captureTicket={() => ticket}
        isDocumentTicketCurrent={() => true}
        onAppliedWrite={() => {}}
        onClose={() => {}}
      />,
    )
    root.flush()
    await flushMicrotasks()

    clickButton(container, 'Compare environments')
    await flushMicrotasks()
    clickButton(container, 'Snapshot')
    await flushMicrotasks()
    root.flush()

    const manifestJson = JSON.stringify({
      status: 'ready',
      generatedAt: '2026-12-18T00:00:00.000Z',
      sourceEnv: 'JDV920',
      targetEnv: 'JPD920',
      rootOmwObjectName: 'ORCH_260101001',
      rootName: rootUdo.name,
      totalObjects: 1,
      objectsToPromote: [
        { omwObjectName: 'ORCH_260101001', name: rootUdo.name, udoType: 'ORCH', action: 'update' },
      ],
      rollbackSnapshots: {
        ORCH_260101001: {
          ...structuredClone(rootUdo.metaData),
          description: 'JPD920 snapshot baseline',
        },
      },
    } satisfies EnvComparisonReport['manifest'])

    setFieldValue(container, '#lc-compare-snapshot-json', manifestJson)
    await flushMicrotasks()
    clickButton(container, 'Compare with snapshot')
    await flushMicrotasks()
    await flushMicrotasks()
    root.flush()

    expect(container.textContent).toContain('Snapshot')
    expect(clickButton(container, 'Promotion manifest withheld').disabled).toBe(true)
    expect(container.textContent).toContain('description')
  })

  it('AT5: offline readClient defaults to Offline sample, labels report provenance as Offline sample, and keeps Compare Closure button label', async () => {
    const offlineClient = createOfflineStudioClient()
    const rootUdo = await offlineClient.getSingleUdo('ORCH', 'ORCH_260101001')
    const deps = await offlineClient.getDependencies('ORCH', 'ORCH_260101001')
    const doc = openWorkbenchDoc({ family: 'orchestration', single: rootUdo })
    const ticket: WorkbenchAsyncTicket = {
      sessionId: 1,
      docLoadId: 1,
      family: 'orchestration',
      omwObjectName: rootUdo.omwObjectName,
      revision: 0,
      baseFingerprint: doc.baseFingerprint,
    }

    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    roots.push(root)
    root.render(
      <LifecycleModal
        canvasAttention={[]}
        doc={doc}
        dependencies={deps}
        usages={[]}
        readClient={offlineClient}
        writeClient={createOfflineStudioWriteClient('SANDBOX')}
        captureTicket={() => ticket}
        isDocumentTicketCurrent={() => true}
        onAppliedWrite={() => {}}
        onClose={() => {}}
      />,
    )
    root.flush()
    await flushMicrotasks()

    clickButton(container, 'Compare environments')
    await flushMicrotasks()
    clickButton(container, 'Compare with JPY920')
    await flushMicrotasks()
    await flushMicrotasks()
    root.flush()

    expect(container.textContent).toContain('Offline sample')
    expect(container.textContent).toContain('Download promotion manifest + rollback')
  })

  it('AT6: discards late connect and compare responses when the open document ticket becomes stale', async () => {
    let releaseLogin!: () => void
    const loginDelay = new Promise<void>((resolve) => {
      releaseLogin = resolve
    })
    let releaseSourceRead!: () => void
    const sourceReadDelay = new Promise<void>((resolve) => {
      releaseSourceRead = resolve
    })

    const baseOffline = createOfflineStudioClient()
    const rootUdo = await baseOffline.getSingleUdo('ORCH', 'ORCH_260101001')
    const deps = await baseOffline.getDependencies('ORCH', 'ORCH_260101001')
    const doc = openWorkbenchDoc({ family: 'orchestration', single: rootUdo })

    // Case A: stale in-flight Live AIS connect
    let ticketCurrentA = true
    const ticketA: WorkbenchAsyncTicket = {
      sessionId: 1,
      docLoadId: 1,
      family: 'orchestration',
      omwObjectName: rootUdo.omwObjectName,
      revision: 0,
      baseFingerprint: doc.baseFingerprint,
    }
    vi.stubGlobal(
      'fetch',
      createFakeTargetAisFetch({
        environment: 'JPY920',
        udos: { ORCH_260101001: structuredClone(rootUdo.metaData) },
        calls: [],
        loginDelay,
      }),
    )

    const containerA = document.createElement('div')
    document.body.append(containerA)
    const rootA = createRoot(containerA)
    roots.push(rootA)
    rootA.render(
      <LifecycleModal
        canvasAttention={[]}
        doc={doc}
        dependencies={deps}
        usages={[]}
        readClient={makeLiveSourceClient({ environment: 'JDV920' })}
        writeClient={createOfflineStudioWriteClient('JDV920')}
        captureTicket={() => ticketA}
        isDocumentTicketCurrent={() => ticketCurrentA}
        onAppliedWrite={() => {}}
        onClose={() => {}}
      />,
    )
    rootA.flush()
    await flushMicrotasks()

    clickButton(containerA, 'Compare environments')
    await flushMicrotasks()
    setFieldValue(containerA, '#lc-live-endpoint', 'https://py-ais.example.com')
    setFieldValue(containerA, '#lc-live-env', 'JPY920')
    setFieldValue(containerA, '#lc-live-user', 'PY_AUDITOR')
    setFieldValue(containerA, '#lc-live-password', 'secret')
    await flushMicrotasks()
    rootA.flush()
    clickButton(containerA, 'Connect read-only')
    await flushMicrotasks()

    // Document ticket becomes stale before connect resolves
    ticketCurrentA = false
    releaseLogin()
    await flushMicrotasks()
    await flushMicrotasks()
    rootA.flush()

    expect(containerA.textContent).not.toContain('Connected read-only')

    // Case B: stale in-flight Snapshot compare
    let ticketCurrentB = true
    const ticketB: WorkbenchAsyncTicket = { ...ticketA, docLoadId: 2 }
    const slowSourceClient = makeLiveSourceClient({
      environment: 'JDV920',
      delaySingle: sourceReadDelay,
    })

    const containerB = document.createElement('div')
    document.body.append(containerB)
    const rootB = createRoot(containerB)
    roots.push(rootB)
    rootB.render(
      <LifecycleModal
        canvasAttention={[]}
        doc={doc}
        dependencies={deps}
        usages={[]}
        readClient={slowSourceClient}
        writeClient={createOfflineStudioWriteClient('JDV920')}
        captureTicket={() => ticketB}
        isDocumentTicketCurrent={() => ticketCurrentB}
        onAppliedWrite={() => {}}
        onClose={() => {}}
      />,
    )
    rootB.flush()
    await flushMicrotasks()

    clickButton(containerB, 'Compare environments')
    await flushMicrotasks()
    clickButton(containerB, 'Snapshot')
    await flushMicrotasks()
    setFieldValue(
      containerB,
      '#lc-compare-snapshot-json',
      JSON.stringify({
        environment: 'JPY920',
        objects: [
          {
            omwObjectName: 'ORCH_260101001',
            name: rootUdo.name,
            udoType: 'ORCH',
            lifecycle: 'shared',
            metaData: structuredClone(rootUdo.metaData),
          },
        ],
      }),
    )
    await flushMicrotasks()
    clickButton(containerB, 'Compare with snapshot')
    await flushMicrotasks()

    ticketCurrentB = false
    releaseSourceRead()
    await flushMicrotasks()
    await flushMicrotasks()
    rootB.flush()

    expect(containerB.textContent).not.toContain('Download promotion manifest + rollback')
  })
})

it('distinguishes sample dependency coverage from snapshots without a dependency list', async () => {
  const sourceClient = createOfflineStudioClient()
  const id = 'ORCH_260101001'
  const offline = createOfflineTargetEnvClient()
  expect(await offline.getDependenciesWithCoverage?.('ORCH', id)).toMatchObject({
    items: await offline.getDependencies('ORCH', id),
    coverage: { provenance: 'sample', status: 'ok' },
  })
  const targetClient = createSnapshotTargetEnvClient({
    environment: 'JPY920',
    objects: [await sourceClient.getSingleUdo('ORCH', id)],
  })
  expect(await targetClient.getDependenciesWithCoverage?.('ORCH', id)).toMatchObject({
    coverage: { provenance: 'snapshot', status: 'truncated' },
  })
  const report = await compareEnvironmentClosure({
    sourceClient,
    targetClient,
    rootUdoType: 'ORCH',
    rootOmwObjectName: id,
  })
  expect(report.truncated).toBe(true)
  expect(report.readyToPromote).toBe(false)
  expect(report.truncationNotices).toContainEqual(expect.stringContaining('snapshot'))
})

it('R10.6 parity: family × edge-field matrix guarantees every effectsOf dependency edge is derived or fails closed, with passing controls for standard SREQ leaves', async () => {
  interface FamilyFixture {
    readonly family: StudioComponentId
    readonly udoType: StudioUdoType
    readonly udoSubtype?: string
    readonly baseMeta: Record<string, unknown>
    readonly baseSupplied?: { readonly udoType: StudioUdoType; readonly omwObjectName: string }
  }

  const families: readonly FamilyFixture[] = [
    {
      family: 'orchestration',
      udoType: 'ORCH',
      baseMeta: { steps: [{ type: 'Rule', omwObjectName: 'R_OK' }] },
      baseSupplied: { udoType: 'RULE', omwObjectName: 'R_OK' },
    },
    {
      family: 'notification',
      udoType: 'NTF',
      baseMeta: { scheduleUDOName: 'SCH_OK', orchestrationSteps: [] },
      baseSupplied: { udoType: 'SCHEDULE', omwObjectName: 'SCH_OK' },
    },
    {
      family: 'connector',
      udoType: 'SREQ',
      udoSubtype: 'CONNECTOR',
      baseMeta: { connectionName: 'CONN_OK', connectorType: 'rest', endpointPath: '/v1/items' },
      baseSupplied: { udoType: 'CONNECTIONS', omwObjectName: 'CONN_OK' },
    },
    {
      family: 'schedule',
      udoType: 'SCHEDULE',
      baseMeta: { orchestrationName: 'ORCH_OK' },
      baseSupplied: { udoType: 'ORCH', omwObjectName: 'ORCH_OK' },
    },
    {
      family: 'workflow',
      udoType: 'WORKFLOW',
      baseMeta: { workflowTasks: [{ orchestrationName: 'ORCH_OK' }] },
      baseSupplied: { udoType: 'ORCH', omwObjectName: 'ORCH_OK' },
    },
    {
      family: 'logic_extension',
      udoType: 'LEX',
      baseMeta: { statements: [] },
      baseSupplied: { udoType: 'RULE', omwObjectName: 'R_OK' },
    },
    {
      family: 'data_request',
      udoType: 'SREQ',
      udoSubtype: 'DATA_REQUEST',
      baseMeta: { serviceRequestSteps: [{ dataRequest: { tableName: 'F0101' } }] },
      baseSupplied: { udoType: 'RULE', omwObjectName: 'R_OK' },
    },
    {
      family: 'report',
      udoType: 'SREQ',
      udoSubtype: 'REPORT',
      baseMeta: { serviceRequestSteps: [{ launchUBERequest: { reportName: 'R014021' } }] },
      baseSupplied: { udoType: 'RULE', omwObjectName: 'R_OK' },
    },
    {
      family: 'form_request',
      udoType: 'SREQ',
      udoSubtype: 'FORM_REQUEST',
      baseMeta: { serviceRequestSteps: [{ appOID: 'P4101', formActions: [] }] },
      baseSupplied: { udoType: 'RULE', omwObjectName: 'R_OK' },
    },
    {
      family: 'message',
      udoType: 'SREQ',
      udoSubtype: 'MESSAGE',
      baseMeta: { serviceRequestSteps: [{ messageRequest: { messageSubject: 'Alert' } }] },
      baseSupplied: { udoType: 'RULE', omwObjectName: 'R_OK' },
    },
    {
      family: 'watchlist_request',
      udoType: 'SREQ',
      udoSubtype: 'WATCHLISTS',
      baseMeta: { serviceRequestSteps: [{ watchlistRequest: { query: 'F41021' } }] },
      baseSupplied: { udoType: 'RULE', omwObjectName: 'R_OK' },
    },
  ]

  const edgeMutations: readonly {
    readonly label: string
    readonly patch: Record<string, unknown>
  }[] = [
    {
      label: 'steps orchestration edge',
      patch: { steps: [{ type: 'Orchestration', omwObjectName: 'ORCH_GONE' }] },
    },
    {
      label: 'orchestrationSteps edge',
      patch: { orchestrationSteps: [{ type: 'Orchestration', omwObjectName: 'ORCH_GONE' }] },
    },
    {
      label: 'step errorHandler',
      patch: {
        steps: [
          {
            type: 'Rule',
            omwObjectName: 'R_OK',
            exceptionProcessType: 'NTF',
            errorHandler: 'NTF_GONE',
          },
        ],
      },
    },
    {
      label: 'step whileLoop array',
      patch: {
        steps: [
          {
            type: 'Rule',
            omwObjectName: 'R_OK',
            whileLoop: [{ type: 'Orchestration', omwObjectName: 'ORCH_GONE' }],
          },
        ],
      },
    },
    {
      label: 'step whileActions array',
      patch: {
        steps: [
          {
            type: 'Rule',
            omwObjectName: 'R_OK',
            whileActions: [{ type: 'Orchestration', omwObjectName: 'ORCH_GONE' }],
          },
        ],
      },
    },
    { label: 'scheduleUDOName', patch: { scheduleUDOName: 'SCH_GONE' } },
    { label: 'scheduleName', patch: { scheduleName: 'SCH_GONE' } },
    { label: 'inputOrchestration', patch: { inputOrchestration: 'ORCH_GONE' } },
    { label: 'watchlistRequest', patch: { watchlistRequest: { omwObjectName: 'WL_GONE' } } },
    { label: 'watchlist string', patch: { watchlist: 'WL_GONE' } },
    { label: 'connectionName', patch: { connectionName: 'CONN_GONE' } },
    { label: 'workflowTasks', patch: { workflowTasks: [{ orchestrationName: 'ORCH_GONE' }] } },
    {
      label: 'statements lex-call',
      patch: { statements: [{ kind: 'orchestration', omwObjectName: 'ORCH_GONE' }] },
    },
    {
      label: 'second serviceRequestSteps row',
      patch: {
        serviceRequestSteps: [
          { connectorRequest: { connectionName: 'CONN_OK', connectorType: 'rest' } },
          { inputOrchestration: 'ORCH_GONE' },
        ],
      },
    },
    {
      label: 'conflicting row vs nested connector target',
      patch: {
        serviceRequestSteps: [
          {
            connectorType: 'orchestration',
            endpointOMWObjectName: 'ORCH_GONE',
            connectorRequest: {
              connectionKey: 'CONN_OK',
              connectionType: 'ORCH',
              endpointOMWObjectName: 'ORCH_OK',
            },
          },
        ],
      },
    },
    {
      label: 'conflicting row connectionName vs nested connectionKey',
      patch: {
        serviceRequestSteps: [
          {
            connectionName: 'CONN_GONE',
            connectorRequest: {
              connectionKey: 'CONN_OK',
              connectionType: 'REST',
            },
          },
        ],
      },
    },
    {
      label: 'row-level watchlistRequest targeting another watchlist',
      patch: {
        serviceRequestSteps: [{ watchlistRequest: { omwObjectName: 'WL_GONE' } }],
      },
    },
  ]

  let checkedMatrixPairs = 0
  for (const f of families) {
    for (const m of edgeMutations) {
      const metaData = { ...f.baseMeta, ...m.patch }
      const goneEdges = effectsOf(f.family, metaData, 'ROOT').filter(
        (e) => e.kind === 'dependency-edge' && e.edge?.omwObjectName.endsWith('_GONE'),
      )
      if (goneEdges.length === 0) {
        continue
      }
      checkedMatrixPairs += 1
      const supplied = f.baseSupplied ?? { udoType: 'RULE', omwObjectName: 'R_OK' }
      const rootRec: UdoSnapshotRecord = {
        omwObjectName: 'ROOT',
        name: 'ROOT',
        udoType: f.udoType,
        ...(f.udoSubtype ? { udoSubtype: f.udoSubtype } : {}),
        lifecycle: 'shared',
        metaData,
      }
      const suppliedRec: UdoSnapshotRecord = {
        omwObjectName: supplied.omwObjectName,
        name: supplied.omwObjectName,
        udoType: supplied.udoType,
        lifecycle: 'shared',
        metaData:
          supplied.udoType === 'SCHEDULE' ? { orchestrationName: 'ROOT' } : { name: 'SUPPLIED' },
      }
      const byId = new Map<string, UdoSnapshotRecord>([
        [`${rootRec.udoType}:${rootRec.omwObjectName}`, rootRec],
        [`${suppliedRec.udoType}:${suppliedRec.omwObjectName}`, suppliedRec],
      ])
      const makeSource = (environment: string, failRootDeps: boolean): EnvCompareSource => ({
        environment,
        async getSingleUdo(udoType, id) {
          const rec = byId.get(`${udoType}:${id}`)
          if (!rec) {
            throw new Error('404 Not Found')
          }
          return rec
        },
        async getDependencies(_udoType, id) {
          if (failRootDeps && id === 'ROOT') {
            throw new Error('Request timed out')
          }
          return []
        },
        async getDependenciesWithCoverage(_udoType, id) {
          if (failRootDeps && id === 'ROOT') {
            return {
              items: [],
              coverage: {
                status: 'timeout',
                skippedCount: 1,
                provenance: 'live',
                diagnostic: 'timeout',
                scope: 'dependencies',
              },
            }
          }
          return {
            items: [],
            coverage: {
              status: 'ok',
              skippedCount: 0,
              provenance: 'live',
              direction: 'both',
              diagnostic: '',
              scope: 'dependencies',
            },
          }
        },
      })
      const report = await compareEnvironmentClosure({
        sourceClient: makeSource('JDV920', true),
        targetClient: makeSource('JPY920', false),
        rootUdoType: f.udoType,
        rootOmwObjectName: 'ROOT',
        supplementalDependencies: [
          {
            from: { udoType: f.udoType, omwObjectName: 'ROOT' },
            to: supplied,
            scope: 'complete-forward',
            source: 'manual',
            verifiedBy: 'parity-test',
            verifiedAt: '2026-12-18T00:00:00Z',
            sourceFingerprint: computeSourceFingerprint(metaData),
          },
        ],
      })
      const tag = `${f.family} + ${m.label}`
      expect(report.readyToPromote, `${tag} must not promote`).toBe(false)
      expect(report.hazards, `${tag} must emit ENV_SUPPLEMENT_REJECTED`).toContainEqual(
        expect.objectContaining({ severity: 'error', code: 'ENV_SUPPLEMENT_REJECTED' }),
      )
    }
  }
  expect(checkedMatrixPairs).toBeGreaterThanOrEqual(80)

  // Passing controls: standard SREQ leaf families inside `serviceRequestSteps` and empty `orchestrationSteps: []`
  // must still reach readyToPromote: true under live reverse-only dependency coverage.
  const leafControls: readonly {
    readonly label: string
    readonly udoSubtype: string
    readonly stepSubType: string
    readonly metaData: Record<string, unknown>
  }[] = [
    {
      label: 'data_request in serviceRequestSteps',
      udoSubtype: 'DATA_REQUEST',
      stepSubType: 'DATA_REQUEST',
      metaData: { serviceRequestSteps: [{ dataRequest: { tableName: 'F0101' } }] },
    },
    {
      label: 'report in serviceRequestSteps',
      udoSubtype: 'REPORT',
      stepSubType: 'REPORT',
      metaData: { serviceRequestSteps: [{ launchUBERequest: { reportName: 'R014021' } }] },
    },
    {
      label: 'form_request in serviceRequestSteps',
      udoSubtype: 'FORM_REQUEST',
      stepSubType: 'FORM_REQUEST',
      metaData: { serviceRequestSteps: [{ appOID: 'P4101', formActions: [] }] },
    },
    {
      label: 'message in serviceRequestSteps',
      udoSubtype: 'MESSAGE',
      stepSubType: 'MESSAGE',
      metaData: { serviceRequestSteps: [{ messageRequest: { messageSubject: 'Hi' } }] },
    },
    {
      label: 'watchlist_request in serviceRequestSteps',
      udoSubtype: 'WATCHLISTS',
      stepSubType: 'WATCHLISTS',
      metaData: { serviceRequestSteps: [{ watchlistRequest: { query: 'F41021' } }] },
    },
    {
      label: 'attachment_request in serviceRequestSteps',
      udoSubtype: 'ATTACHMENTS',
      stepSubType: 'ATTACHMENTS',
      metaData: { serviceRequestSteps: [{ moStructure: 'GT4101', attachmentAction: 'LIST' }] },
    },
    {
      label: 'data_request with empty orchestrationSteps: [] and empty connectorRequest: {}',
      udoSubtype: 'DATA_REQUEST',
      stepSubType: 'DATA_REQUEST',
      metaData: {
        serviceRequestSteps: [{ dataRequest: { tableName: 'F0101' }, connectorRequest: {} }],
        orchestrationSteps: [],
      },
    },
  ]

  for (const ctrl of leafControls) {
    const byId = new Map<string, UdoSnapshotRecord>([
      [
        'ORCH:ORCH_CTRL',
        {
          omwObjectName: 'ORCH_CTRL',
          name: 'ORCH_CTRL',
          udoType: 'ORCH',
          lifecycle: 'shared',
          metaData: {
            orchestrationSteps: [
              {
                id: '1',
                type: 'ServiceRequest',
                subType: ctrl.stepSubType,
                omwObjectName: 'SREQ_D',
              },
            ],
          },
        },
      ],
      [
        'SREQ:SREQ_D',
        {
          omwObjectName: 'SREQ_D',
          name: 'SREQ_D',
          udoType: 'SREQ',
          udoSubtype: ctrl.udoSubtype,
          lifecycle: 'shared',
          metaData: ctrl.metaData,
        },
      ],
    ])
    const reverseOnly = (environment: string): EnvCompareSource => ({
      environment,
      async getSingleUdo(udoType, id) {
        const rec = byId.get(`${udoType}:${id}`)
        if (!rec) {
          throw new Error('404 Not Found')
        }
        return rec
      },
      async getDependencies() {
        return [{ direction: 'usedBy', udoType: 'ORCH', omwObjectName: 'CALLER', name: 'CALLER' }]
      },
      async getDependenciesWithCoverage() {
        return {
          items: [
            { direction: 'usedBy', udoType: 'ORCH', omwObjectName: 'CALLER', name: 'CALLER' },
          ],
          coverage: {
            status: 'ok',
            skippedCount: 0,
            provenance: 'live',
            direction: 'reverse',
            diagnostic: '',
            scope: 'dependencies',
          },
        }
      },
    })
    const report = await compareEnvironmentClosure({
      sourceClient: reverseOnly('JDV920'),
      targetClient: reverseOnly('JPY920'),
      rootUdoType: 'ORCH',
      rootOmwObjectName: 'ORCH_CTRL',
    })
    expect(report.readyToPromote, `${ctrl.label} must stay ready`).toBe(true)
    expect(
      report.hazards.filter((h) => h.severity === 'error'),
      ctrl.label,
    ).toEqual([])
  }

  // Explicit fail-closed checks for leaf connectorRequest payloads (row + root),
  // conflicting connector targets/connections, and foreign watchlistRequest targets.
  const explicitRejections: readonly {
    readonly label: string
    readonly udoSubtype: string
    readonly metaData: Record<string, unknown>
    readonly suppliedTo: { readonly udoType: StudioUdoType; readonly omwObjectName: string }
  }[] = [
    {
      label: 'DATA_REQUEST leaf row with connectorRequest',
      udoSubtype: 'DATA_REQUEST',
      metaData: {
        serviceRequestSteps: [
          {
            type: 'connectorRequest',
            connectorRequest: {
              connectionKey: 'CONN_GONE',
              connectionType: 'ORCH',
              endpointOMWObjectName: 'ORCH_GONE',
            },
          },
        ],
      },
      suppliedTo: { udoType: 'RULE', omwObjectName: 'R_OK' },
    },
    {
      label: 'DATA_REQUEST leaf root with connectorRequest',
      udoSubtype: 'DATA_REQUEST',
      metaData: {
        connectorRequest: { connectionKey: 'CONN_GONE', connectionType: 'REST' },
      },
      suppliedTo: { udoType: 'RULE', omwObjectName: 'R_OK' },
    },
    {
      label: 'CONNECTOR conflicting row endpointOMWObjectName vs nested REST connectorRequest',
      udoSubtype: 'CONNECTOR',
      metaData: {
        serviceRequestSteps: [
          {
            endpointOMWObjectName: 'ORCH_GONE',
            connectorRequest: { connectionKey: 'CONN_OK', connectionType: 'REST' },
          },
        ],
      },
      suppliedTo: { udoType: 'CONNECTIONS', omwObjectName: 'CONN_OK' },
    },
    {
      label: 'CONNECTOR conflicting root connectionKey vs connectionName',
      udoSubtype: 'CONNECTOR',
      metaData: {
        connectionName: 'CONN_GONE',
        connectionKey: 'CONN_OK',
        connectorType: 'rest',
      },
      suppliedTo: { udoType: 'CONNECTIONS', omwObjectName: 'CONN_OK' },
    },
    {
      label: 'WATCHLIST_REQUEST root foreign watchlistRequest target',
      udoSubtype: 'WATCHLISTS',
      metaData: { watchlistRequest: { omwObjectName: 'WL_GONE' } },
      suppliedTo: { udoType: 'RULE', omwObjectName: 'R_OK' },
    },
    {
      label: 'DATA_REQUEST leaf carrying only connectionKey',
      udoSubtype: 'DATA_REQUEST',
      metaData: { connectionKey: 'CONN_GONE' },
      suppliedTo: { udoType: 'RULE', omwObjectName: 'R_OK' },
    },
    {
      label: 'DATA_REQUEST leaf row carrying only connectionKey',
      udoSubtype: 'DATA_REQUEST',
      metaData: {
        serviceRequestSteps: [{ dataRequest: { tableName: 'F0101' }, connectionKey: 'CONN_GONE' }],
      },
      suppliedTo: { udoType: 'RULE', omwObjectName: 'R_OK' },
    },
    {
      label: 'CONNECTOR conflicting row connectionKey vs nested connectionKey',
      udoSubtype: 'CONNECTOR',
      metaData: {
        serviceRequestSteps: [
          {
            connectionKey: 'CONN_GONE',
            connectorRequest: { connectionKey: 'CONN_OK', connectionType: 'REST' },
          },
        ],
      },
      suppliedTo: { udoType: 'CONNECTIONS', omwObjectName: 'CONN_OK' },
    },
    {
      label: 'CONNECTOR root connectorRequest ORCH with endpoint-only target',
      udoSubtype: 'CONNECTOR',
      metaData: {
        connectorRequest: {
          connectionKey: 'CONN_OK',
          connectionType: 'ORCH',
          endpoint: 'ORCH_GONE',
        },
      },
      suppliedTo: { udoType: 'CONNECTIONS', omwObjectName: 'CONN_OK' },
    },
    {
      label: 'CONNECTOR root ORCH connectorRequest conflicting with nested REST request',
      udoSubtype: 'CONNECTOR',
      metaData: {
        connectorRequest: {
          connectionKey: 'CONN_OK',
          connectionType: 'ORCH',
          endpoint: 'ORCH_GONE',
        },
        serviceRequestSteps: [
          { connectorRequest: { connectionKey: 'CONN_OK', connectionType: 'REST' } },
        ],
      },
      suppliedTo: { udoType: 'CONNECTIONS', omwObjectName: 'CONN_OK' },
    },
    {
      label:
        'CONNECTOR row orchestration type with endpoint-only target around nested REST request',
      udoSubtype: 'CONNECTOR',
      metaData: {
        serviceRequestSteps: [
          {
            connectorType: 'orchestration',
            endpoint: 'ORCH_GONE',
            connectorRequest: { connectionKey: 'CONN_OK', connectionType: 'REST' },
          },
        ],
      },
      suppliedTo: { udoType: 'CONNECTIONS', omwObjectName: 'CONN_OK' },
    },
    {
      label: 'CONNECTOR root connectorRequest NTFN with endpoint-only target',
      udoSubtype: 'CONNECTOR',
      metaData: {
        connectorRequest: {
          connectionKey: 'CONN_OK',
          connectionType: 'NTFN',
          endpoint: 'GONE',
        },
      },
      suppliedTo: { udoType: 'CONNECTIONS', omwObjectName: 'CONN_OK' },
    },
    {
      label: 'CONNECTOR conflicting connectionType REST vs endpointType ORCH',
      udoSubtype: 'CONNECTOR',
      metaData: {
        connectionKey: 'CONN_OK',
        connectionType: 'REST',
        endpointType: 'ORCH',
      },
      suppliedTo: { udoType: 'CONNECTIONS', omwObjectName: 'CONN_OK' },
    },
    {
      label: 'CONNECTOR non-string connectorType',
      udoSubtype: 'CONNECTOR',
      metaData: {
        connectionKey: 'CONN_OK',
        connectorType: 5,
      },
      suppliedTo: { udoType: 'CONNECTIONS', omwObjectName: 'CONN_OK' },
    },
  ]
  for (const rej of explicitRejections) {
    const byId = new Map<string, UdoSnapshotRecord>([
      [
        'SREQ:ROOT',
        {
          omwObjectName: 'ROOT',
          name: 'ROOT',
          udoType: 'SREQ',
          udoSubtype: rej.udoSubtype,
          lifecycle: 'shared',
          metaData: rej.metaData,
        },
      ],
      [
        `${rej.suppliedTo.udoType}:${rej.suppliedTo.omwObjectName}`,
        {
          omwObjectName: rej.suppliedTo.omwObjectName,
          name: rej.suppliedTo.omwObjectName,
          udoType: rej.suppliedTo.udoType,
          lifecycle: 'shared',
          metaData: { name: rej.suppliedTo.omwObjectName },
        },
      ],
    ])
    const makeSrc = (environment: string, failRoot: boolean): EnvCompareSource => ({
      environment,
      async getSingleUdo(udoType, id) {
        const rec = byId.get(`${udoType}:${id}`)
        if (!rec) {
          throw new Error('404 Not Found')
        }
        return rec
      },
      async getDependencies() {
        return []
      },
      async getDependenciesWithCoverage(_udoType, id) {
        if (failRoot && id === 'ROOT') {
          return {
            items: [],
            coverage: {
              status: 'timeout',
              skippedCount: 1,
              provenance: 'live',
              diagnostic: 'timeout',
              scope: 'dependencies',
            },
          }
        }
        return {
          items: [],
          coverage: {
            status: 'ok',
            skippedCount: 0,
            provenance: 'live',
            direction: 'both',
            diagnostic: '',
            scope: 'dependencies',
          },
        }
      },
    })
    const report = await compareEnvironmentClosure({
      sourceClient: makeSrc('JDV920', true),
      targetClient: makeSrc('JPY920', false),
      rootUdoType: 'SREQ',
      rootOmwObjectName: 'ROOT',
      supplementalDependencies: [
        {
          from: { udoType: 'SREQ', omwObjectName: 'ROOT' },
          to: rej.suppliedTo,
          scope: 'complete-forward',
          source: 'manual',
          verifiedBy: 'parity-test',
          verifiedAt: '2026-12-18T00:00:00Z',
          sourceFingerprint: computeSourceFingerprint(rej.metaData),
        },
      ],
    })
    expect(report.readyToPromote, `${rej.label} must not promote`).toBe(false)
    expect(report.hazards, `${rej.label} must emit ENV_SUPPLEMENT_REJECTED`).toContainEqual(
      expect.objectContaining({ severity: 'error', code: 'ENV_SUPPLEMENT_REJECTED' }),
    )
  }
})
