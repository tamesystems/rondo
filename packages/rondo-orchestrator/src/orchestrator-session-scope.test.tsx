// @vitest-environment happy-dom
import { createRoot } from 'remix/component'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test'
import { installTestWebLocks } from './test/web-locks.ts'

import type { EnterpriseOne } from '@tamesystems/rondo-host'
import { createMemoryCasKv } from '@tamesystems/rondo-stacks/testing'

import {
  buildScopedDraftStorageKey,
  createOfflineStudioClient,
  createOfflineStudioWriteClient,
  loadScopedDraft,
  OrchestratorStudio,
  type DraftScope,
  type StudioReadClient,
  type StudioSingleUdoResponse,
  type StudioWriteClient,
  type UdoCatalogItem,
} from './index.ts'

// happy-dom can't parse `@layer` rules Remix inserts for `css()`; styles aren't under test here.
const originalInsertRule = Object.getOwnPropertyDescriptor(CSSStyleSheet.prototype, 'insertRule')
  ?.value as ((rule: string, index?: number) => number) | undefined
CSSStyleSheet.prototype.insertRule = function (this: CSSStyleSheet, rule: string, index?: number) {
  try {
    return originalInsertRule ? originalInsertRule.call(this, rule, index) : 0
  } catch {
    return 0
  }
}

function flushMicrotasks(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 30))
}

function findButton(
  container: HTMLElement,
  text: string,
  role?: 'tab',
): HTMLButtonElement | undefined {
  const selector = role ? `button[role="${role}"]` : 'button'
  return Array.from(container.querySelectorAll<HTMLButtonElement>(selector)).find((b) =>
    b.textContent?.includes(text),
  )
}

function findExact(container: HTMLElement, text: string): HTMLButtonElement | undefined {
  return Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find(
    (b) => b.textContent?.trim() === text,
  )
}

function clickButton(container: HTMLElement, text: string, role?: 'tab'): void {
  const btn = findButton(container, text, role)
  expect(btn, `Expected button "${text}"`).toBeDefined()
  btn?.click()
}

function makeReadOnlyLexMeta(omwObjectName: string): Record<string, unknown> {
  return {
    name: omwObjectName,
    description: 'Read-only calculation logic extension',
    productCode: '41',
    lexDefinition: JSON.stringify({
      name: omwObjectName,
      description: 'Read-only calculation logic extension',
      parameters: [
        { name: 'InputQty', dataType: 'Numeric', ioType: 'in' },
        { name: 'OutputQty', dataType: 'Numeric', ioType: 'out' },
      ],
      variables: [],
      statements: [
        {
          id: 'stmt_assign_1',
          kind: 'assignment',
          label: 'Copy quantity',
          target: 'OutputQty',
          expression: 'InputQty',
        },
      ],
    }),
  }
}

function makeMutatingLexMeta(omwObjectName: string): Record<string, unknown> {
  return {
    name: omwObjectName,
    description: 'Mutating logic extension',
    productCode: '41',
    lexDefinition: JSON.stringify({
      name: omwObjectName,
      description: 'Mutating logic extension',
      parameters: [{ name: 'InputQty', dataType: 'Numeric', ioType: 'in' }],
      variables: [],
      statements: [
        {
          id: 'stmt_bsfn_1',
          kind: 'business_function',
          label: 'Post inventory update',
          functionName: 'B4100100',
          parameters: {},
        },
      ],
    }),
  }
}

function makeOrchCallingLex(omwObjectName: string, lexId: string): Record<string, unknown> {
  return {
    name: omwObjectName,
    description: `${omwObjectName} orchestration`,
    productCode: '41',
    inputTypes: [{ name: 'InputQty', type: 'Numeric' }],
    orchestrationSteps: [
      {
        id: 'step_lex_1',
        name: 'Run linked logic extension',
        type: 'LogicExtension',
        udoName: lexId,
      },
    ],
  }
}

function makeCatalogItem(
  componentId: UdoCatalogItem['componentId'],
  udoType: UdoCatalogItem['udoType'],
  omwObjectName: string,
  lifecycle: UdoCatalogItem['lifecycle'] = 'personal',
): UdoCatalogItem {
  return {
    componentId,
    udoType,
    omwObjectName,
    name: omwObjectName,
    description: `${omwObjectName} description`,
    productCode: '41',
    category: 'Warehouse',
    group: 'Personal',
    lifecycle,
    updatedAt: '2026-12-18 00:00:00',
    owner: 'JDE_DEV',
  }
}

function makeSingleUdo(
  udoType: StudioSingleUdoResponse['udoType'],
  omwObjectName: string,
  metaData: Record<string, unknown>,
  lifecycle: StudioSingleUdoResponse['lifecycle'] = 'personal',
): StudioSingleUdoResponse {
  return {
    omwObjectName,
    name: omwObjectName,
    udoType,
    description: `${omwObjectName} description`,
    productCode: '41',
    category: 'Warehouse',
    lifecycle,
    metaData: structuredClone(metaData),
    rawEnvelope: {},
  }
}

describe('OrchestratorStudio ConnectionScope and live read-only writer safety', () => {
  const roots: { dispose(): void }[] = []
  const originalInnerWidth = window.innerWidth
  let restoreLocks: (() => void) | undefined

  beforeEach(() => {
    restoreLocks = installTestWebLocks()
  })

  afterEach(() => {
    restoreLocks?.()
    restoreLocks = undefined
    for (const r of roots.splice(0)) {
      r.dispose()
    }
    Object.defineProperty(window, 'innerWidth', { value: originalInnerWidth, configurable: true })
    vi.restoreAllMocks()
    document.body.innerHTML = ''
    globalThis.localStorage?.clear()
  })

  it('disables Lifecycle & OMW writes in live mode without studioWriteClient and preserves document baseline and saved local draft', async () => {
    const base = createOfflineStudioClient()
    const orchItem = makeCatalogItem('orchestration', 'ORCH', 'ORCH_LiveReadOnly')
    const orchMeta = makeOrchCallingLex('ORCH_LiveReadOnly', 'LEX_ReadOnly')
    const liveClient: StudioReadClient = {
      ...base,
      mode: 'live',
      environment: 'JDV920',
      endpoint: 'https://live-ro.example.invalid',
      async listComponentTree(componentId) {
        return componentId === 'orchestration' ? [orchItem] : []
      },
      async getSingleUdo(udoType, omwObjectName) {
        if (omwObjectName === 'LEX_ReadOnly') {
          return makeSingleUdo('LEX', 'LEX_ReadOnly', makeReadOnlyLexMeta('LEX_ReadOnly'))
        }
        return makeSingleUdo(udoType, 'ORCH_LiveReadOnly', orchMeta)
      },
      async getDependencies() {
        return []
      },
    }

    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    roots.push(root)
    root.render(<OrchestratorStudio studioClient={liveClient} />)
    root.flush()
    await flushMicrotasks()
    await flushMicrotasks()
    root.flush()

    expect(container.textContent).toContain('Local draft · JDV920 read-only')
    expect(container.textContent).not.toContain('Authoring JDV920')

    // Make a local edit and persist it as a scoped draft in browser storage
    clickButton(container, 'Add Step')
    await flushMicrotasks()
    clickButton(container, '+ Rule')
    await flushMicrotasks()
    root.flush()
    expect(container.textContent).toContain('Review changes (1)')

    clickButton(container, 'Save draft')
    await flushMicrotasks()
    root.flush()

    const scope: DraftScope = {
      serverOrigin: liveClient.endpoint,
      environment: liveClient.environment,
      user: 'local',
      componentId: 'orchestration',
      omwObjectName: 'ORCH_LiveReadOnly',
    }
    const savedBefore = loadScopedDraft(scope)
    expect(savedBefore).toBeDefined()
    expect(savedBefore?.patches.length).toBeGreaterThan(0)

    // Open Lifecycle and publishing and verify every write action is disabled/read-only (never sandbox writer)
    clickButton(container, 'Lifecycle and publishing')
    await flushMicrotasks()
    root.flush()

    expect(container.textContent).toContain('Read-only (JDV920)')
    expect(container.textContent).not.toContain('Writes allowed')
    expect(container.textContent).not.toContain('SANDBOX')

    const reserveBtn = findExact(container, 'Reserve')
    const saveBtn = findButton(container, 'Save to JDV920')
    const unreserveBtn = findButton(container, 'Unreserve')
    const publishBtn = findButton(container, 'Request publication')
    const saveAsBtn = findButton(container, 'Save as a copy')
    expect(reserveBtn?.disabled).toBe(true)
    expect(saveBtn?.disabled).toBe(true)
    expect(unreserveBtn?.disabled).toBe(true)
    expect(publishBtn?.disabled).toBe(true)
    expect(saveAsBtn?.disabled).toBe(true)
    expect(findButton(container, 'Save Note')).toBeUndefined()

    // Attempting a write never mutates the open document baseline or deletes the saved local draft
    saveBtn?.click()
    reserveBtn?.click()
    await flushMicrotasks()
    await flushMicrotasks()
    root.flush()

    expect(container.textContent).not.toContain('Saved ORCH_LiveReadOnly')
    expect(container.textContent).not.toContain('Reserved ORCH_LiveReadOnly')
    expect(container.textContent).toContain('Review changes (1)')
    const savedAfter = loadScopedDraft(scope)
    expect(savedAfter).toEqual(savedBefore)
  })

  it('atomically replaces all connection-scoped state when studioClient changes before the next client loads', async () => {
    Object.defineProperty(window, 'innerWidth', { value: 1400, configurable: true })
    const base = createOfflineStudioClient()
    const itemA1 = makeCatalogItem('orchestration', 'ORCH', 'ORCH_ClientA')
    const itemA2 = makeCatalogItem('orchestration', 'ORCH', 'ORCH_ClientA_Error')
    const clientA: StudioReadClient = {
      ...base,
      mode: 'live',
      environment: 'JDV920',
      endpoint: 'https://client-a.example.invalid',
      async getStudioVersion() {
        return { version: '9.2.26.1', toolsRelease: '9.2.26.1' }
      },
      async getActionSecurity(udoType) {
        return {
          udoType,
          objectTypeEnabled: true,
          createAuthority: true,
          reserveAuthority: true,
          publishAuthority: true,
        }
      },
      async getJasMonitorUrl(kind) {
        return `https://client-a.example.invalid/jas/${kind}`
      },
      async listComponentTree(componentId) {
        return componentId === 'orchestration' ? [itemA1, itemA2] : []
      },
      async getSingleUdo(udoType, omwObjectName) {
        if (omwObjectName === 'ORCH_ClientA_Error') {
          throw new Error('Client A studio load failed')
        }
        if (omwObjectName === 'LEX_SharedComp') {
          return makeSingleUdo('LEX', 'LEX_SharedComp', makeReadOnlyLexMeta('LEX_SharedComp'))
        }
        return makeSingleUdo(
          udoType,
          'ORCH_ClientA',
          makeOrchCallingLex('ORCH_ClientA', 'LEX_SharedComp'),
        )
      },
      async getDependencies() {
        return []
      },
    }

    const onExportGitBundle = vi.fn()
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    roots.push(root)
    root.render(<OrchestratorStudio studioClient={clientA} onExportGitBundle={onExportGitBundle} />)
    root.flush()
    await flushMicrotasks()
    await flushMicrotasks()
    root.flush()

    // Verify all Client A connection-scoped data is populated in the UI
    expect(container.textContent).toContain('9.2.26.1')
    expect(container.textContent).toContain('Reads JDE data only')

    // Verify security & monitorUrl in Inspector no-selection Identity view
    container.querySelector<HTMLElement>('[aria-label="Close inspector"]')?.click()
    await flushMicrotasks()
    root.flush()
    expect(container.textContent).toContain('Identity')
    expect(container.textContent).toContain('Publish')
    expect(
      container.querySelector(
        'a[href="https://client-a.example.invalid/jde/ShortcutLauncher?OID=P980060X_W980060XB"]',
      ),
    ).not.toBeNull()

    // Verify all 3 JAS launch URLs in Ops tab
    clickButton(container, 'Ops', 'tab')
    await flushMicrotasks()
    root.flush()
    expect(
      container.querySelector(
        'a[href="https://client-a.example.invalid/jde/ShortcutLauncher?OID=P980060X_W980060XB"]',
      ),
    ).not.toBeNull()
    expect(
      container.querySelector(
        'a[href="https://client-a.example.invalid/jde/ShortcutLauncher?OID=P980080_W980080A"]',
      ),
    ).not.toBeNull()
    expect(
      container.querySelector(
        'a[href="https://client-a.example.invalid/jde/ShortcutLauncher?OID=P98860X_W98860XA"]',
      ),
    ).not.toBeNull()

    // Switch back to Flow, trigger both an error banner and a notice banner on Client A
    clickButton(container, 'Flow', 'tab')
    await flushMicrotasks()
    root.flush()
    clickButton(container, 'ClientA_Error')
    await flushMicrotasks()
    root.flush()
    expect(container.textContent).toContain('Client A studio load failed')

    clickButton(container, 'More')
    await flushMicrotasks()
    clickButton(container, 'Export Git review bundle')
    await flushMicrotasks()
    root.flush()
    expect(container.textContent).toContain('Exported Git review bundle')
    expect(container.textContent).toContain('Client A studio load failed')

    // Prepare Client B with deferred catalog + deferred mutating LEX_SharedComp and unavailable metadata
    let resolveClientBTree: ((items: readonly UdoCatalogItem[]) => void) | undefined
    let resolveClientBLex: ((single: StudioSingleUdoResponse) => void) | undefined
    const itemB = makeCatalogItem('orchestration', 'ORCH', 'ORCH_ClientB')
    const clientB: StudioReadClient = {
      ...base,
      mode: 'live',
      environment: 'JPY920',
      endpoint: 'https://client-b.example.invalid',
      async getStudioVersion() {
        throw new Error('Version endpoint unavailable on Client B')
      },
      async getActionSecurity() {
        throw new Error('Security endpoint unavailable on Client B')
      },
      async getJasMonitorUrl() {
        return undefined
      },
      listComponentTree(componentId) {
        if (componentId !== 'orchestration') {
          return Promise.resolve([])
        }
        return new Promise<readonly UdoCatalogItem[]>((resolve) => {
          resolveClientBTree = resolve
        })
      },
      getSingleUdo(udoType, omwObjectName) {
        if (omwObjectName === 'LEX_SharedComp') {
          return new Promise<StudioSingleUdoResponse>((resolve) => {
            resolveClientBLex = resolve
          })
        }
        return Promise.resolve(
          makeSingleUdo(
            udoType,
            'ORCH_ClientB',
            makeOrchCallingLex('ORCH_ClientB', 'LEX_SharedComp'),
          ),
        )
      },
      async getDependencies() {
        return []
      },
    }

    // Switch studioClient from Client A -> Client B BEFORE Client B resolves anything
    root.render(<OrchestratorStudio studioClient={clientB} onExportGitBundle={onExportGitBundle} />)
    root.flush()

    // Atomic replacement BEFORE Client B loads: zero Client A state remains in UI
    expect(container.textContent).not.toContain('9.2.26.1')
    expect(container.textContent).not.toContain('Client A studio load failed')
    expect(container.textContent).not.toContain('Exported Git review bundle')
    expect(container.textContent).not.toContain('ORCH_ClientA')
    expect(container.querySelector('a[href*="client-a.example.invalid"]')).toBeNull()

    // Let Client B's catalog and ORCH_ClientB resolve (while Client B's LEX_SharedComp is still pending)
    await flushMicrotasks()
    resolveClientBTree?.([itemB])
    await flushMicrotasks()
    await flushMicrotasks()
    root.flush()

    expect(container.textContent).toContain('ORCH_ClientB')
    // Client A's cached read-only LEX_SharedComp MUST NOT leak into Client B!
    expect(container.textContent).toContain('Unverified risk')
    expect(container.textContent).not.toContain('Read-only service')
    expect(container.textContent).not.toContain('Reads JDE data only')
    expect(container.textContent).not.toContain('9.2.26.1')
    expect(container.textContent).not.toContain('Client A studio load failed')
    expect(container.textContent).not.toContain('Exported Git review bundle')

    // Inspector no-selection Identity on Client B must NOT show Client A's security badges or monitorUrl
    container.querySelector<HTMLElement>('[aria-label="Close inspector"]')?.click()
    await flushMicrotasks()
    root.flush()
    expect(container.textContent).toContain('Identity')
    expect(container.textContent).not.toContain('Publish')
    expect(container.querySelector('a[href*="client-a.example.invalid"]')).toBeNull()

    // Ops tab on Client B must NOT show Client A's JAS monitor/stateful/workflow URLs
    clickButton(container, 'Ops', 'tab')
    await flushMicrotasks()
    root.flush()
    expect(container.querySelector('a[href*="client-a.example.invalid"]')).toBeNull()

    // Resolve Client B's mutating LEX_SharedComp -> Client B classifies ORCH_ClientB as Changes JD Edwards data
    resolveClientBLex?.(
      makeSingleUdo('LEX', 'LEX_SharedComp', makeMutatingLexMeta('LEX_SharedComp')),
    )
    await flushMicrotasks()
    await flushMicrotasks()
    root.flush()
    expect(container.textContent).toContain('Changes JD Edwards data')
  })

  it('invalidates cached resolvedDependencyMeta when a linked component UDO is saved with a newly mutating step', async () => {
    const base = createOfflineStudioClient()
    const baseWrite = createOfflineStudioWriteClient('JDV920')
    const orchItem = makeCatalogItem('orchestration', 'ORCH', 'ORCH_ParentRisk')
    const subOrchItem = makeCatalogItem('orchestration', 'ORCH', 'ORCH_LinkedSub')
    let serverSubOrchMeta: Record<string, unknown> = {
      name: 'ORCH_LinkedSub',
      description: 'Read-only sub-orchestration',
      productCode: '41',
      inputTypes: [{ name: 'InputQty', type: 'Numeric' }],
      orchestrationSteps: [],
      outputTypes: [],
    }
    const serverOrchMeta: Record<string, unknown> = {
      name: 'ORCH_ParentRisk',
      description: 'Parent calling linked sub-orchestration',
      productCode: '41',
      inputTypes: [{ name: 'InputQty', type: 'Numeric' }],
      orchestrationSteps: [
        {
          id: 'step_sub_1',
          name: 'Run linked sub-orchestration',
          type: 'Orchestration',
          udoName: 'ORCH_LinkedSub',
          transformations: [],
        },
      ],
      outputTypes: [],
    }

    const readClient: StudioReadClient = {
      ...base,
      mode: 'live',
      environment: 'JDV920',
      endpoint: 'https://dv.example.invalid',
      async getStudioVersion() {
        return { version: '9.2.26.2' }
      },
      async listComponentTree(componentId) {
        if (componentId === 'orchestration') {
          return [orchItem, subOrchItem]
        }
        return []
      },
      async getSingleUdo(udoType, omwObjectName) {
        if (omwObjectName === 'ORCH_LinkedSub') {
          return makeSingleUdo('ORCH', 'ORCH_LinkedSub', serverSubOrchMeta)
        }
        return makeSingleUdo(udoType, 'ORCH_ParentRisk', serverOrchMeta)
      },
      async getDependencies(_udoType, omwObjectName) {
        if (omwObjectName === 'ORCH_ParentRisk') {
          return [
            {
              omwObjectName: 'ORCH_LinkedSub',
              name: 'ORCH_LinkedSub',
              udoType: 'ORCH',
              direction: 'uses',
              lifecycle: 'personal',
            },
          ]
        }
        return []
      },
      async discoverOrchestrations() {
        return [
          {
            name: 'ORCH_ParentRisk',
            omwObjectName: 'ORCH_ParentRisk',
            description: 'Parent orchestration',
            inputFormat: 'inputs' as const,
            inputs: [{ name: 'InputQty', type: 'Numeric' }],
          },
        ]
      },
    }

    const writeClient: StudioWriteClient = {
      ...baseWrite,
      async saveUdo(udoType, doc, subType, options) {
        const res = await baseWrite.saveUdo(udoType, doc, subType, options)
        if (doc.omwObjectName === 'ORCH_LinkedSub') {
          serverSubOrchMeta =
            options?.metaData !== undefined
              ? (structuredClone(options.metaData) as Record<string, unknown>)
              : {
                  name: doc.name,
                  description: doc.description,
                  productCode: doc.productCode,
                  inputTypes: serverSubOrchMeta['inputTypes'],
                  orchestrationSteps: doc.steps.map((step) => ({
                    id: step.id,
                    name: step.name,
                    type: step.type === 'FormRequest' ? 'ServiceRequest' : step.type,
                    ...(step.type === 'FormRequest' ? { subType: 'FORM_REQUEST' } : {}),
                    udoName: step.udoName,
                  })),
                  outputTypes: [],
                }
        }
        return res
      },
    }

    const invoke = vi.fn<EnterpriseOne['client']['invoke']>(async (_name, _payload, options) => {
      options?.beforeSend?.()
      return { jde__status: 'SUCCESS', OutputQty: 1 }
    })
    const enterpriseOne: EnterpriseOne = {
      user: { userId: 'DEV_USER', environment: 'JDV920' },
      targetIdentity: 'ais:https://dv.example.invalid/jderest',
      client: {
        invoke,
        supportsDispatchBarrier: true,
        discover: async () => [...(await readClient.discoverOrchestrations())],
      },
    }

    Object.defineProperty(window, 'innerWidth', { value: 1400, configurable: true })
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    roots.push(root)
    root.render(
      <OrchestratorStudio
        studioClient={readClient}
        studioWriteClient={writeClient}
        enterpriseOne={enterpriseOne}
      />,
    )
    root.flush()
    await flushMicrotasks()
    await flushMicrotasks()
    root.flush()

    // 1. Initially, ORCH_ParentRisk resolves ORCH_LinkedSub as read-only and admits live run directly
    expect(container.textContent).toContain('Reads JDE data only')
    clickButton(container, 'Test', 'tab')
    await flushMicrotasks()
    root.flush()
    clickButton(container, 'Run live on JDV920')
    await flushMicrotasks()
    await flushMicrotasks()
    root.flush()
    expect(container.querySelector('dialog')).toBeNull()
    expect(invoke).toHaveBeenCalledTimes(1)

    // 2. Drill into linked sub-orchestration (ORCH_LinkedSub), add a mutating Form Request step, and Save to Studio
    clickButton(container, 'Flow', 'tab')
    await flushMicrotasks()
    root.flush()
    const subStep = container.querySelector<HTMLElement>('[data-step-id="step_sub_1"]')
    expect(subStep).not.toBeNull()
    subStep?.click()
    await flushMicrotasks()
    root.flush()

    clickButton(container, 'Open component')
    await flushMicrotasks()
    await flushMicrotasks()
    root.flush()
    expect(container.textContent).toContain('ORCH_LinkedSub')

    clickButton(container, 'Add Step')
    await flushMicrotasks()
    root.flush()
    clickButton(container, '+ FormRequest')
    await flushMicrotasks()
    root.flush()
    expect(container.textContent).toContain('Review changes (1)')

    clickButton(container, 'Lifecycle and publishing')
    await flushMicrotasks()
    root.flush()
    clickButton(container, 'Save to JDV920')
    await flushMicrotasks()
    await flushMicrotasks()
    root.flush()
    clickButton(container, 'Close')
    await flushMicrotasks()
    root.flush()

    // 3. Return to ORCH_ParentRisk -> risk assessment MUST reflect the updated mutating ORCH_LinkedSub
    clickButton(container, '← Back')
    await flushMicrotasks()
    await flushMicrotasks()
    root.flush()

    expect(container.textContent).toContain('ORCH_ParentRisk')
    expect(container.textContent).toContain('Changes JD Edwards data')

    clickButton(container, 'Test', 'tab')
    await flushMicrotasks()
    root.flush()
    clickButton(container, 'Run live on JDV920')
    await flushMicrotasks()
    await flushMicrotasks()
    root.flush()

    expect(container.querySelector('dialog')).not.toBeNull()
    expect(container.textContent).toContain('Run live now')
    expect(container.textContent).toContain('Risk: Changes JD Edwards data')
    expect(invoke).toHaveBeenCalledTimes(1)
  })

  it('resets tracked draft CAS revision and corrupt-draft state when switching studioClient', async () => {
    const sharedCasKv = createMemoryCasKv()
    const base = createOfflineStudioClient()
    const itemA = makeCatalogItem('orchestration', 'ORCH', 'ORCH_CasScopeA')
    const itemB = makeCatalogItem('orchestration', 'ORCH', 'ORCH_CasScopeB')
    const clientA: StudioReadClient = {
      ...base,
      mode: 'live',
      environment: 'JDV920',
      endpoint: 'https://cas-a.example.invalid',
      listComponentTree: async (id) => (id === 'orchestration' ? [itemA] : []),
      getSingleUdo: async (t, id) => makeSingleUdo(t, id, makeOrchCallingLex(id, 'LEX_ReadOnly')),
      getDependencies: async () => [],
    }
    const clientB: StudioReadClient = {
      ...base,
      mode: 'live',
      environment: 'JPY920',
      endpoint: 'https://cas-b.example.invalid',
      listComponentTree: async (id) => (id === 'orchestration' ? [itemB] : []),
      getSingleUdo: async (t, id) => makeSingleUdo(t, id, makeOrchCallingLex(id, 'LEX_ReadOnly')),
      getDependencies: async () => [],
    }
    const corruptKeyA = buildScopedDraftStorageKey({
      serverOrigin: clientA.endpoint,
      environment: clientA.environment,
      user: 'local',
      componentId: 'orchestration',
      omwObjectName: 'ORCH_CasScopeA',
    })
    const keyB = buildScopedDraftStorageKey({
      serverOrigin: clientB.endpoint,
      environment: clientB.environment,
      user: 'local',
      componentId: 'orchestration',
      omwObjectName: 'ORCH_CasScopeB',
    })
    sharedCasKv.seedRaw(corruptKeyA, '{corrupt-client-a')

    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    roots.push(root)
    root.render(<OrchestratorStudio studioClient={clientA} draftCasKv={sharedCasKv} />)
    root.flush()
    await flushMicrotasks()
    await flushMicrotasks()
    root.flush()
    expect(container.textContent).toContain('Saved local draft could not be loaded')

    // Switch to Client B -> corrupt state & revision from Client A MUST clear so Client B saves cleanly with ifMatch: null
    root.render(<OrchestratorStudio studioClient={clientB} draftCasKv={sharedCasKv} />)
    root.flush()
    await flushMicrotasks()
    await flushMicrotasks()
    root.flush()
    expect(container.textContent).not.toContain('Saved local draft could not be loaded')

    clickButton(container, 'Add Step')
    await flushMicrotasks()
    clickButton(container, '+ Rule')
    await flushMicrotasks()
    root.flush()
    clickButton(container, 'Save draft')
    await flushMicrotasks()
    root.flush()

    expect(container.textContent).toContain('Saved local draft')
    expect(sharedCasKv.snapshotRaw(keyB)).not.toBeNull()
    expect(sharedCasKv.snapshotRaw(corruptKeyA)?.value).toBe('{corrupt-client-a')
  })
})
