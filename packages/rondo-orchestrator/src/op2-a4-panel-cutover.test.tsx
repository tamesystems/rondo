// @vitest-environment happy-dom
import { createRoot, type Handle, type RemixNode } from 'remix/component'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test'

import * as gateway from '@tamesystems/rondo-stacks/core'
import { requestRender } from '@tamesystems/rondo-ui'

import {
  ComponentEditorPanel,
  type ComponentEditorPanelProps,
  type EditableComponentCodecDocument,
} from './ComponentEditorPanel.tsx'
import { applyWirePatches, parseComponentDocument, type WirePatch } from './component-codecs.ts'
import { MASKED_SERVER_SECRET_LABEL } from './connection-editor-model.ts'
import { OrchestratorStudio } from './OrchestratorStudio.tsx'
import { createOfflineStudioClient } from './sample-studio.ts'
import type { StudioReadClient, StudioSingleUdoResponse } from './studio-client.ts'
import { createOfflineStudioWriteClient, type StudioWriteClient } from './studio-write-client.ts'
import { STUDIO_COMPONENTS, type StudioUdoType, type UdoLifecycleState } from './udo-catalog.ts'
import type { JetCapabilityInput } from './widget-editor-model.ts'
import {
  currentWireSnapshot,
  isEditableComponentFamily,
  openWorkbenchDoc,
  outgoingWireDiffs,
  pushWorkbenchPatches,
  redoWorkbenchDoc,
  undoWorkbenchDoc,
  viewEditableComponentDraft,
  type ComponentWorkbenchDoc,
} from './workbench-doc.ts'
import type { WorkflowCatalogEntry } from './workflow-editor-model.ts'
import { installTestWebLocks } from './test/web-locks.ts'

// happy-dom cannot parse `@layer` rules inserted by Remix `css()`.
CSSStyleSheet.prototype.insertRule = () => 0

type Op2Family = 'workflow' | 'widget' | 'connection'

function workflowSnapshot(status = 'Draft'): Record<string, unknown> {
  return {
    name: 'WF_OrderApproval',
    omwObjectName: 'WF_260101050',
    processName: 'K43APPR',
    version: '1',
    action: 'START',
    status,
    vendorWfTag: 'keep-wf-root',
    tasks: [
      {
        id: 't-review',
        name: 'Manager Approval',
        type: 'approval',
        recipient: 'MGR_GROUP',
        message: 'Approve order',
        escalationMinutes: 60,
        transitions: [],
      },
    ],
  }
}

function widgetSnapshot(): Record<string, unknown> {
  return {
    name: 'WDG_OpenTransfers',
    omwObjectName: 'WDG_260101055',
    widgetType: 'badge',
    title: 'Open Transfers',
    subtitle: 'Branch M30',
    orchestrationName: 'ORCH_InventoryTransfer',
    refreshIntervalSeconds: 60,
    vendorWidgetTag: 'keep-widget-root',
    inputMappings: [{ name: 'BranchPlant', value: 'M30' }],
    outputFields: [
      { field: 'DocumentNumber', label: 'Last Transfer', format: 'text', visible: true },
    ],
  }
}

function connectionSnapshot(): Record<string, unknown> {
  return {
    name: 'CONN_VaultGateway',
    omwObjectName: 'CONN_260101060',
    connectionType: 'REST',
    endpoint: 'https://vault.example.com/api',
    environment: 'JDV920',
    role: '*ALL',
    owner: 'SEC_ADMIN',
    user: 'SVC_USER',
    softCodingKey: 'SC_VAULT',
    password: '****',
    policy: {
      timeoutMs: 12000,
      maxRetries: 2,
      useConnectionSecurity: true,
      securityPolicy: 'MTLS',
    },
    oauth: {
      enabled: true,
      grantType: 'client_credentials',
      tokenUrl: 'https://vault.example.com/oauth/token',
      clientId: 'vault-app',
      scope: 'orders:read',
      clientSecret: '••••',
    },
    proxy: {
      enabled: true,
      host: 'proxy.corp.example.com',
      port: 3128,
      user: 'proxy-user',
      nonProxyHosts: '*.internal',
      proxyPassword: { value: 'opaque-proxy-ref', isMasked: true, keyVersion: 4 },
    },
    provider: {
      providerType: 'CUSTOM',
      driverClass: 'com.example.VaultDriver',
      properties: [
        { key: 'region', value: 'us-east-1' },
        { key: 'webhookSecret', value: '****', refId: 'srv-1' },
      ],
    },
    vendorConnTag: 'keep-conn-root',
  }
}

function jetDevelopmentSnapshot(): Record<string, unknown> {
  return {
    name: 'JET_WarehouseBoard',
    omwObjectName: 'JET_260101070',
    application: 'P4113',
    formName: 'W4113A',
    version: 'ZJDE0001',
    entryPoint: 'jet/warehouse-board/index.html',
  }
}

const mounted: Array<{ root: ReturnType<typeof createRoot>; container: HTMLElement }> = []

function mount(node: RemixNode): {
  container: HTMLElement
  settle: (ms?: number) => Promise<void>
} {
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  root.render(node)
  root.flush()
  mounted.push({ root, container })
  return {
    container,
    settle: async (ms = 40) => {
      await new Promise((r) => setTimeout(r, ms))
      root.flush()
    },
  }
}

function findButton(container: ParentNode, label: string): HTMLButtonElement | undefined {
  return Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find(
    (b) => b.getAttribute('aria-label') === label || b.textContent?.trim() === label,
  )
}

function setInputValue(input: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  input.value = value
  input.dispatchEvent(new Event('input', { bubbles: true }))
}

function setSelectValue(select: HTMLSelectElement, value: string): void {
  select.value = value
  select.dispatchEvent(new Event('change', { bubbles: true }))
}

function makeSingle(
  omwObjectName: string,
  udoType: StudioUdoType,
  metaData: Record<string, unknown>,
  udoSubtype?: string,
): StudioSingleUdoResponse {
  return {
    omwObjectName,
    name: typeof metaData['name'] === 'string' ? metaData['name'] : omwObjectName,
    description: '',
    udoType,
    udoSubtype,
    productCode: '41',
    lifecycle: 'shared',
    metaData,
    rawEnvelope: metaData,
  }
}

function parseOp2Doc(
  family: Op2Family,
  snapshot: Readonly<Record<string, unknown>>,
  fallbackName: string,
): EditableComponentCodecDocument {
  const parsed = parseComponentDocument(family, snapshot, fallbackName)
  if (parsed.kind !== family) {
    throw new Error(`Expected ${family} document, got ${parsed.kind}`)
  }
  return parsed as EditableComponentCodecDocument
}

interface PanelHarnessProps {
  readonly family: Op2Family
  readonly initial: Record<string, unknown>
  readonly studioClient: StudioReadClient
  readonly studioWriteClient?: StudioWriteClient | undefined
  readonly omwObjectName?: string | undefined
  readonly lifecycle?: UdoLifecycleState | undefined
  readonly jetCapability?: JetCapabilityInput | undefined
  readonly workflowItems?: readonly WorkflowCatalogEntry[] | undefined
  readonly environment?: string | undefined
  readonly readOnly?: boolean | undefined
  readonly mode?: 'patchWire' | 'fallbackOnChange' | undefined
  readonly onPatches?: ((patches: readonly WirePatch[]) => void) | undefined
  readonly onDocChange?: ((next: EditableComponentCodecDocument) => void) | undefined
}

function PanelHarness(handle: Handle<PanelHarnessProps>) {
  const initialName = handle.props.initial['name']
  let doc: EditableComponentCodecDocument = parseOp2Doc(
    handle.props.family,
    handle.props.initial,
    typeof initialName === 'string' ? initialName : 'TEST_COMPONENT',
  )
  return () => {
    const p = handle.props
    const props: ComponentEditorPanelProps = {
      doc,
      studioClient: p.studioClient,
      studioWriteClient: p.studioWriteClient,
      omwObjectName: p.omwObjectName,
      lifecycle: p.lifecycle,
      jetCapability: p.jetCapability,
      workflowItems: p.workflowItems,
      environment: p.environment,
      readOnly: p.readOnly,
      onChange: (next) => {
        doc = next
        p.onDocChange?.(next)
        requestRender(handle)
      },
      ...((p.mode ?? 'patchWire') === 'patchWire'
        ? {
            onPatchWire: (patches) => {
              p.onPatches?.(patches)
              doc = parseOp2Doc(p.family, applyWirePatches(doc.rawSnapshot, patches), doc.name)
              requestRender(handle)
            },
          }
        : {}),
      captureEditTicket: () => ({
        sessionId: 1,
        docLoadId: 1,
        family: p.family,
        omwObjectName: p.omwObjectName ?? doc.name,
        revision: 0,
      }),
      isEditTicketCurrent: () => true,
      commitComponentEditWithTicket: () => 'applied',
    }
    return <ComponentEditorPanel {...props} />
  }
}

describe('op2-a4-panel-cutover', () => {
  const originalInnerWidth = window.innerWidth

  let restoreLocks: (() => void) | undefined

  beforeEach(() => {
    restoreLocks = installTestWebLocks()
    Object.defineProperty(window, 'innerWidth', { value: 1440, configurable: true, writable: true })
  })

  afterEach(() => {
    restoreLocks?.()
    restoreLocks = undefined
    for (const { root, container } of mounted.splice(0)) {
      root.dispose()
      container.remove()
    }
    vi.restoreAllMocks()
    Object.defineProperty(window, 'innerWidth', {
      value: originalInnerWidth,
      configurable: true,
      writable: true,
    })
    document.body.replaceChildren()
    globalThis.localStorage?.clear()
  })

  it('AT1: promotes workflow, widget, and connection into EditableComponentFamily with lossless round-trip and leaves jet_development as the sole ReadOnlyComponentFamily', () => {
    const promoted: readonly Op2Family[] = ['workflow', 'widget', 'connection']
    for (const family of promoted) {
      expect(isEditableComponentFamily(family), `${family} should be editable`).toBe(true)
    }

    const nonOrchReadOnly = STUDIO_COMPONENTS.map((d) => d.id).filter(
      (id) => id !== 'orchestration' && !isEditableComponentFamily(id),
    )
    expect(nonOrchReadOnly).toEqual(['jet_development'])

    const cases: readonly {
      readonly family: Op2Family
      readonly udoType: StudioUdoType
      readonly udoSubtype?: string
      readonly metaData: Record<string, unknown>
      readonly patch: WirePatch
      readonly expectedDiffPath: string
      readonly preservedKey: string
      readonly forbiddenShadowKeys: readonly string[]
    }[] = [
      {
        family: 'workflow',
        udoType: 'WORKFLOW',
        udoSubtype: 'WORKFLOW',
        metaData: workflowSnapshot(),
        patch: { op: 'set', path: ['version'], value: '2' },
        expectedDiffPath: 'version',
        preservedKey: 'vendorWfTag',
        forbiddenShadowKeys: ['workflowName', 'workflowTasks'],
      },
      {
        family: 'widget',
        udoType: 'WIDGET',
        metaData: widgetSnapshot(),
        patch: { op: 'set', path: ['refreshIntervalSeconds'], value: 120 },
        expectedDiffPath: 'refreshIntervalSeconds',
        preservedKey: 'vendorWidgetTag',
        forbiddenShadowKeys: ['dataSource', 'dataSourceName'],
      },
      {
        family: 'connection',
        udoType: 'CONNECTIONS',
        udoSubtype: 'CONNECTION',
        metaData: connectionSnapshot(),
        patch: { op: 'set', path: ['role'], value: 'WAREHOUSE' },
        expectedDiffPath: 'role',
        preservedKey: 'vendorConnTag',
        forbiddenShadowKeys: ['uri', 'username'],
      },
    ]

    for (const tc of cases) {
      const omw = String(tc.metaData['omwObjectName'])
      const opened = openWorkbenchDoc({
        family: tc.family,
        single: makeSingle(omw, tc.udoType, tc.metaData, tc.udoSubtype),
      })
      expect(opened.editable).toBe(true)

      const editableDoc = opened as ComponentWorkbenchDoc
      const initialView = viewEditableComponentDraft(editableDoc)
      expect(initialView.kind).toBe(tc.family)

      const patched = pushWorkbenchPatches(editableDoc, [tc.patch])
      expect(outgoingWireDiffs(patched).map((d) => d.path)).toEqual([tc.expectedDiffPath])

      const snap = currentWireSnapshot(patched)
      expect(snap[tc.preservedKey]).toBe(tc.metaData[tc.preservedKey])
      for (const forbidden of tc.forbiddenShadowKeys) {
        expect(Object.hasOwn(snap, forbidden), `${tc.family} shadow key ${forbidden}`).toBe(false)
      }

      const patchedView = viewEditableComponentDraft(patched as ComponentWorkbenchDoc)
      expect(patchedView.kind).toBe(tc.family)

      const undone = undoWorkbenchDoc(patched)
      expect(outgoingWireDiffs(undone)).toEqual([])
      expect(currentWireSnapshot(undone)).toEqual(tc.metaData)

      const redone = redoWorkbenchDoc(undone)
      expect(outgoingWireDiffs(redone).map((d) => d.path)).toEqual([tc.expectedDiffPath])
    }

    const jetMeta = jetDevelopmentSnapshot()
    const jetOpened = openWorkbenchDoc({
      family: 'jet_development',
      single: makeSingle('JET_260101070', 'WLST', jetMeta, 'FORM_REQUEST'),
    })
    expect(jetOpened.editable).toBe(false)
    expect(jetOpened.patches).toEqual([])
    expect(jetOpened.cursor).toBe(0)
    const attempted = pushWorkbenchPatches(jetOpened, [
      { op: 'set', path: ['entryPoint'], value: 'jet/other/index.html' },
    ])
    expect(attempted).toBe(jetOpened)
    expect(outgoingWireDiffs(attempted)).toEqual([])
  })

  it('AT2: ComponentEditorPanel renders WorkflowEditor, emits minimal WirePatch[], routes create/activate/deactivate strictly through runStudioDurableIntent in JDV920, and fails closed in PY/PD/blank', async () => {
    const readClient = createOfflineStudioClient()
    const dvWriteClient = createOfflineStudioWriteClient('JDV920')
    const dispatchWorkflowActionSpy = vi.spyOn(dvWriteClient, 'dispatchWorkflowAction')
    const durableSpy = vi.spyOn(gateway, 'runStudioDurableIntent')
    const compileSpy = vi.spyOn(gateway, 'compileStudioWorkflowActionIntent')
    const emitted: Array<readonly WirePatch[]> = []
    const workflowItems: readonly WorkflowCatalogEntry[] = [
      {
        omwObjectName: 'WF_260101050',
        name: 'WF_OrderApproval',
        status: 'Active',
        version: '1',
        componentId: 'workflow',
      },
      {
        omwObjectName: 'WF_260101051',
        name: 'WF_ArchivedFlow',
        status: 'Inactive',
        version: '2',
        componentId: 'workflow',
      },
    ]

    // Draft workflow in confirmed DV (JDV920): edit field + Create + Activate
    const draftView = mount(
      <PanelHarness
        family="workflow"
        initial={workflowSnapshot('Draft')}
        studioClient={readClient}
        studioWriteClient={dvWriteClient}
        omwObjectName="WF_260101050"
        lifecycle="draft"
        workflowItems={workflowItems}
        environment="JDV920"
        onPatches={(ps) => emitted.push(ps)}
      />,
    )
    await draftView.settle()

    expect(draftView.container.querySelectorAll('[data-component-editor-surface]')).toHaveLength(1)
    // Create workflow on clean saved draft -> routes through runStudioDurableIntent + compileStudioWorkflowActionIntent
    const createBtn = findButton(draftView.container, 'Create workflow')
    expect(createBtn?.disabled).toBe(false)
    createBtn!.click()
    await draftView.settle(80)
    expect(compileSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'create',
        processName: 'K43APPR',
        version: '1',
        environment: 'JDV920',
        omwObjectName: 'WF_260101050',
      }),
    )
    expect(durableSpy).toHaveBeenCalledTimes(1)
    expect(dispatchWorkflowActionSpy).toHaveBeenCalledTimes(1)
    expect(draftView.container.textContent).toContain('Workflow created')

    // Activate workflow -> routes through runStudioDurableIntent
    const activateBtn = findButton(draftView.container, 'Activate workflow')
    expect(activateBtn?.disabled).toBe(false)
    activateBtn!.click()
    await draftView.settle(80)
    expect(compileSpy).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'activate', environment: 'JDV920' }),
    )
    expect(durableSpy).toHaveBeenCalledTimes(2)
    expect(draftView.container.textContent).toContain('Workflow activated')

    // Editing version emits a minimal WirePatch[]
    const versionInput = draftView.container.querySelector<HTMLInputElement>('#wf-version')
    expect(versionInput?.value).toBe('1')
    setInputValue(versionInput!, '2')
    await draftView.settle()
    expect(emitted.at(-1)).toEqual([{ op: 'set', path: ['version'], value: '2' }])

    // Workflow tree view displays threaded workflowItems
    findButton(draftView.container, 'Workflow tree')!.click()
    await draftView.settle()
    expect(draftView.container.textContent).toContain('WF_OrderApproval')
    expect(draftView.container.textContent).toContain('WF_ArchivedFlow')

    // Active workflow in confirmed DV (JDV920): Deactivate routes through runStudioDurableIntent
    const activeView = mount(
      <PanelHarness
        family="workflow"
        initial={workflowSnapshot('Active')}
        studioClient={readClient}
        studioWriteClient={dvWriteClient}
        omwObjectName="WF_260101050"
        lifecycle="shared"
        environment="JDV920"
      />,
    )
    await activeView.settle()
    const deactivateBtn = findButton(activeView.container, 'Deactivate workflow')
    expect(deactivateBtn?.disabled).toBe(false)
    deactivateBtn!.click()
    await activeView.settle(80)
    expect(compileSpy).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'deactivate', environment: 'JDV920' }),
    )
    expect(durableSpy).toHaveBeenCalledTimes(3)
    expect(activeView.container.textContent).toContain('Workflow deactivated')

    // Fail-closed in PY, PD, and blank environments
    const callsBeforeBlocked = durableSpy.mock.calls.length
    for (const blockedEnv of ['JPY920', 'JPD920', ''] as const) {
      const blockedWrite = createOfflineStudioWriteClient(blockedEnv)
      const blocked = mount(
        <PanelHarness
          family="workflow"
          initial={workflowSnapshot('Draft')}
          studioClient={readClient}
          studioWriteClient={blockedWrite}
          omwObjectName="WF_260101050"
          environment={blockedEnv}
        />,
      )
      await blocked.settle()
      expect(findButton(blocked.container, 'Create workflow')?.disabled).toBe(true)
      expect(findButton(blocked.container, 'Activate workflow')?.disabled).toBe(true)
      expect(findButton(blocked.container, 'Deactivate workflow')?.disabled).toBe(true)
      expect(blocked.container.textContent).toContain('Workflow lifecycle actions are blocked')
    }
    expect(durableSpy).toHaveBeenCalledTimes(callsBeforeBlocked)
  })

  it('AT3: ComponentEditorPanel renders WidgetEditor with fail-closed JET capability gating, Sample data offline Preview, and JET enabled when confirmed', async () => {
    const offlineClient = createOfflineStudioClient()

    const blockedCaps: readonly (JetCapabilityInput | undefined)[] = [
      undefined,
      { capabilityStatus: 'unavailable' },
      { capabilityStatus: 'loading' },
      { capabilityStatus: 'known', capabilities: ['orchestrator', 'scheduler'] },
    ]

    for (const jetCapability of blockedCaps) {
      const view = mount(
        <PanelHarness
          family="widget"
          initial={widgetSnapshot()}
          studioClient={offlineClient}
          environment="JDV920"
          jetCapability={jetCapability}
        />,
      )
      await view.settle()
      expect(view.container.querySelectorAll('[data-component-editor-surface]')).toHaveLength(1)
      const typeSelect = view.container.querySelector<HTMLSelectElement>('#widget-type')
      expect(typeSelect).not.toBeNull()
      const values = Array.from(typeSelect!.options).map((o) => o.value)
      expect(values).not.toContain('jet')
    }

    // Offline Preview displays Sample data
    const previewView = mount(
      <PanelHarness
        family="widget"
        initial={widgetSnapshot()}
        studioClient={offlineClient}
        environment="JDV920"
        jetCapability={{ capabilityStatus: 'unavailable' }}
      />,
    )
    await previewView.settle()
    findButton(previewView.container, 'Preview')!.click()
    await previewView.settle()
    expect(previewView.container.querySelector('[data-widget-preview]')).not.toBeNull()
    expect(previewView.container.textContent).toContain('Sample data')

    // Confirmed JET token enables JET selection and emits minimal WirePatch[]
    const emitted: Array<readonly WirePatch[]> = []
    const jetView = mount(
      <PanelHarness
        family="widget"
        initial={widgetSnapshot()}
        studioClient={offlineClient}
        environment="JDV920"
        jetCapability={{ capabilityStatus: 'known', capabilities: ['orchestrator', 'jet'] }}
        onPatches={(ps) => emitted.push(ps)}
      />,
    )
    await jetView.settle()
    const jetSelect = jetView.container.querySelector<HTMLSelectElement>('#widget-type')
    expect(jetSelect).not.toBeNull()
    const jetOptionValues = Array.from(jetSelect!.options).map((o) => o.value)
    expect(jetOptionValues).toContain('jet')

    setSelectValue(jetSelect!, 'jet')
    await jetView.settle()
    expect(emitted.at(-1)).toEqual([{ op: 'set', path: ['widgetType'], value: 'jet' }])
  })

  it('AT4: ComponentEditorPanel renders ConnectionEditor with masked secrets untouched on edit in JDV920 and fails closed without a writable client or on PY/PD/blank', async () => {
    const readClient = createOfflineStudioClient()
    const dvWriteClient = createOfflineStudioWriteClient('JDV920')
    const initial = connectionSnapshot()
    const emitted: Array<readonly WirePatch[]> = []

    const editable = mount(
      <PanelHarness
        family="connection"
        initial={initial}
        studioClient={readClient}
        studioWriteClient={dvWriteClient}
        environment="JDV920"
        onPatches={(ps) => emitted.push(ps)}
      />,
    )
    await editable.settle()

    expect(editable.container.querySelectorAll('[data-component-editor-surface]')).toHaveLength(1)
    expect(editable.container.querySelector<HTMLInputElement>('#cm-password')?.value).toBe(
      MASKED_SERVER_SECRET_LABEL,
    )
    expect(editable.container.textContent).not.toContain('opaque-proxy-ref')

    // Check OAuth, Proxy, and Provider masked secrets display Hidden by the server
    findButton(editable.container, 'OAuth')!.click()
    await editable.settle()
    expect(editable.container.querySelector<HTMLInputElement>('#cm-clientSecret')?.value).toBe(
      MASKED_SERVER_SECRET_LABEL,
    )

    findButton(editable.container, 'Proxy')!.click()
    await editable.settle()
    expect(editable.container.querySelector<HTMLInputElement>('#cm-proxyPassword')?.value).toBe(
      MASKED_SERVER_SECRET_LABEL,
    )

    const providerTab = Array.from(
      editable.container.querySelectorAll<HTMLButtonElement>('button[role="tab"]'),
    ).find((b) => (b.textContent ?? '').includes('Provider'))
    expect(providerTab).toBeDefined()
    providerTab!.click()
    await editable.settle()
    expect(editable.container.textContent).toContain(MASKED_SERVER_SECRET_LABEL)

    // Edit non-secret field -> emits minimal WirePatch[], all 4 masked secrets remain byte-for-byte untouched
    const roleInput = editable.container.querySelector<HTMLInputElement>('#cm-role')
    expect(roleInput?.disabled).toBe(false)
    setInputValue(roleInput!, 'WAREHOUSE')
    await editable.settle()
    expect(emitted).toEqual([[{ op: 'set', path: ['role'], value: 'WAREHOUSE' }]])

    const patchedSnapshot = applyWirePatches(initial, emitted.flat())
    expect(patchedSnapshot['password']).toEqual(initial['password'])
    expect((patchedSnapshot['oauth'] as Record<string, unknown>)['clientSecret']).toEqual(
      (initial['oauth'] as Record<string, unknown>)['clientSecret'],
    )
    expect((patchedSnapshot['proxy'] as Record<string, unknown>)['proxyPassword']).toEqual(
      (initial['proxy'] as Record<string, unknown>)['proxyPassword'],
    )
    expect((patchedSnapshot['provider'] as Record<string, unknown>)['properties']).toEqual(
      (initial['provider'] as Record<string, unknown>)['properties'],
    )

    // Fail-closed: no studioWriteClient, non-writable client, PY, PD, and blank environment
    const blockedCases: readonly {
      readonly label: string
      readonly environment: string
      readonly studioWriteClient?: StudioWriteClient | undefined
    }[] = [
      { label: 'no write client', environment: 'JDV920', studioWriteClient: undefined },
      {
        label: 'read-only write client',
        environment: 'JDV920',
        studioWriteClient: { ...dvWriteClient, canWriteInEnvironment: false },
      },
      {
        label: 'PY environment',
        environment: 'JPY920',
        studioWriteClient: createOfflineStudioWriteClient('JPY920'),
      },
      {
        label: 'PD environment',
        environment: 'JPD920',
        studioWriteClient: createOfflineStudioWriteClient('JPD920'),
      },
      {
        label: 'blank environment',
        environment: '',
        studioWriteClient: dvWriteClient,
      },
    ]

    for (const bc of blockedCases) {
      const blockedPatches: Array<readonly WirePatch[]> = []
      const view = mount(
        <PanelHarness
          family="connection"
          initial={connectionSnapshot()}
          studioClient={readClient}
          studioWriteClient={bc.studioWriteClient}
          environment={bc.environment}
          onPatches={(ps) => blockedPatches.push(ps)}
        />,
      )
      await view.settle()
      expect(view.container.textContent, bc.label).toContain('Connection editing is blocked')
      const input = view.container.querySelector<HTMLInputElement>('#cm-role')
      expect(input?.disabled, bc.label).toBe(true)
      setInputValue(input!, 'SHOULD_NOT_EMIT')
      await view.settle()
      expect(blockedPatches, bc.label).toEqual([])
    }
  })

  it('AT5: OrchestratorStudio offline opens dedicated 5-band editors for workflow, widget, and connection while keeping jet_development in read-only inspection mode with Save/Reserve disabled', async () => {
    const client = createOfflineStudioClient()
    const { container, settle } = mount(<OrchestratorStudio studioClient={client} />)
    await settle(80)

    const familySelect = container.querySelector<HTMLSelectElement>('#orch-component-type')
    expect(familySelect).not.toBeNull()

    // 1. Workflow -> WorkflowEditor
    setSelectValue(familySelect!, 'workflow')
    await settle(80)
    expect(container.querySelectorAll('[data-component-editor-surface]')).toHaveLength(1)
    expect(container.textContent).not.toContain('is for inspection only')
    const wfProcess = container.querySelector<HTMLInputElement>('#wf-processName')
    expect(wfProcess?.value).toBe('K03BCRED')
    setInputValue(wfProcess!, 'K03BNEW')
    await settle(60)
    expect(container.textContent).toContain('Review changes (1)')

    // 2. Widget -> WidgetEditor (JET unavailable offline, Sample data in Preview)
    setSelectValue(familySelect!, 'widget')
    await settle(80)
    expect(container.querySelectorAll('[data-component-editor-surface]')).toHaveLength(1)
    expect(container.textContent).not.toContain('is for inspection only')
    const widgetType = container.querySelector<HTMLSelectElement>('#widget-type')
    expect(widgetType).not.toBeNull()
    expect(Array.from(widgetType!.options).map((o) => o.value)).not.toContain('jet')
    findButton(container, 'Preview')!.click()
    await settle(40)
    expect(container.textContent).toContain('Sample data')

    // 3. Connection -> ConnectionEditor with masked secret hidden by server
    setSelectValue(familySelect!, 'connection')
    await settle(80)
    expect(container.querySelectorAll('[data-component-editor-surface]')).toHaveLength(1)
    expect(container.textContent).not.toContain('is for inspection only')
    expect(container.querySelector<HTMLInputElement>('#cm-password')?.value).toBe(
      MASKED_SERVER_SECRET_LABEL,
    )
    const connRole = container.querySelector<HTMLInputElement>('#cm-role')
    expect(connRole?.disabled).toBe(false)
    setInputValue(connRole!, 'PLANT_OPS')
    await settle(60)
    expect(container.textContent).toContain('Review changes (1)')

    // 4. JET Development -> read-only inspection mode with Save/Reserve disabled
    setSelectValue(familySelect!, 'jet_development')
    await settle(80)
    expect(container.textContent).toContain('is for inspection only')
    expect(container.querySelectorAll('[data-component-editor-surface]')).toHaveLength(0)

    const lcBtn = Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find((b) =>
      b.textContent?.includes('Lifecycle and publishing'),
    )
    expect(lcBtn).toBeDefined()
    lcBtn!.click()
    await settle(60)
    expect(container.textContent).toContain('This component is for inspection only')

    const saveBtn = Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find((b) =>
      b.textContent?.includes('Save to SANDBOX'),
    )
    const reserveBtn = Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find(
      (b) => b.textContent?.trim() === 'Reserve',
    )
    expect(saveBtn?.disabled).toBe(true)
    expect(reserveBtn?.disabled).toBe(true)
  })
})
