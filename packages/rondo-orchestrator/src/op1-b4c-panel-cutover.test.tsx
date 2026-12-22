// @vitest-environment happy-dom
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

import { createRoot, type Handle, type RemixNode } from 'remix/component'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test'

import { requestRender } from '@tamesystems/rondo-ui'

import {
  ComponentEditorPanel,
  type ComponentEditorPanelProps,
  type EditableComponentCodecDocument,
} from './ComponentEditorPanel.tsx'
import { applyWirePatches, parseComponentDocument, type WirePatch } from './component-codecs.ts'
import type { ScriptRuntimeAvailability } from './component-editor-primitives.tsx'
import { OrchestratorStudio } from './OrchestratorStudio.tsx'
import { createOfflineStudioClient } from './sample-studio.ts'
import type { StudioReadClient } from './studio-client.ts'
import type { StudioComponentId, UdoCatalogItem } from './udo-catalog.ts'

// happy-dom cannot parse `@layer` rules inserted by Remix `css()`.
CSSStyleSheet.prototype.insertRule = () => 0

function nativeRestConnectorSnapshot(): Record<string, unknown> {
  return {
    name: 'CONN_RestShipping',
    omwObjectName: 'SREQ_CONN_REST1',
    vendorConnectorTag: 'keep-conn',
    serviceRequestSteps: [
      {
        type: 'connectorRequest',
        connectorRequest: {
          connectionName: 'CONN_ShipGateway',
          connectionType: 'rest',
          httpMethod: 'POST',
          scriptLanguage: 'groovy',
          pathing: [{ value: '/v1/shipments' }],
          headers: [{ key: 'X-Tenant', value: 'ACME' }],
        },
      },
    ],
  }
}

function nativeOrchConnectorSnapshot(): Record<string, unknown> {
  return {
    name: 'CONN_CallSubOrch',
    omwObjectName: 'SREQ_CONN_ORCH1',
    serviceRequestSteps: [
      {
        type: 'connectorRequest',
        connectorRequest: {
          connectionName: 'LOCAL',
          connectionType: 'orchestration',
          endpointOMWObjectName: 'ORCH_260101001',
          fireAndForget: false,
        },
      },
    ],
  }
}

function nativeScriptCustomSnapshot(): Record<string, unknown> {
  return {
    name: 'SREQ_CustomGroovyNative',
    omwObjectName: 'SREQ_CUST_NAT1',
    vendorCustomTag: 'keep-custom',
    serviceRequestSteps: [
      {
        type: 'customServiceRequest',
        scriptLanguage: 'groovy',
        groovyMethod: 'return [status: "OK"]',
        attributesToSet: [{ name: 'Item', input: 'ItemIn', defaultValue: '100' }],
        outputs: [{ output: 'status', variableName: 'StatusOut' }],
      },
    ],
  }
}

function nativeMessageSnapshot(): Record<string, unknown> {
  return {
    name: 'MSG_OrderNotice',
    omwObjectName: 'SREQ_MSG_NAT1',
    vendorMessageTag: 'keep-msg',
    serviceRequestSteps: [
      {
        type: 'messageRequest',
        messageRequest: {
          messageDetails: {
            send_message_ext: {
              to: [{ type: 'EMAIL', address: 'ops@example.com' }],
              subject: 'Order ${OrderNo} ready',
              message_text: 'Shipment is ready for pickup.',
              msgAsRichText: false,
              shortcut: {
                application: 'P4210',
                form_name: 'W4210E',
                version: 'ZJDE0001',
              },
            },
          },
        },
      },
    ],
  }
}

function flatMessageSnapshot(): Record<string, unknown> {
  return {
    name: 'MSG_FlatAlert',
    subject: 'Flat alert ${Item}',
    body: 'Check flat inventory.',
    shortcutApp: 'P4113',
    shortcutForm: 'W4113A',
  }
}

function nativeNotificationSnapshot(): Record<string, unknown> {
  return {
    name: 'NTF_LowStockNative',
    omwObjectName: 'NTF_NAT_1',
    notificationType: 'Simple',
    vendorNtfTag: 'keep-ntf',
    oncePerSubscriber: true,
    allowSubscriberOverrides: false,
    ruleUDOName: 'RULE_260101010',
    ruleName: 'RULE_LotHoldCheck',
    inputTypes: [{ name: 'Item', type: 'String', required: true }],
    messageSubject: 'Low stock for ${Item}',
    messageBody: 'Replenish warehouse aisle 4.',
    monitorOnStart: true,
    monitorAllEnvironments: false,
    monitorEnvironments: ['JPY920'],
    monitorAllUsers: true,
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

function findControlByLabel<T extends HTMLElement>(
  container: ParentNode,
  labelText: string,
): T | undefined {
  const label = Array.from(container.querySelectorAll<HTMLLabelElement>('label')).find(
    (el) => el.textContent?.trim() === labelText,
  )
  const id = label?.getAttribute('for')
  return id
    ? ((container.querySelector<T>(`#${CSS.escape(id)}`) ?? undefined) as T | undefined)
    : undefined
}

function setInputValue(input: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  input.value = value
  input.dispatchEvent(new Event('input', { bubbles: true }))
}

function setSelectValue(select: HTMLSelectElement, value: string): void {
  select.value = value
  select.dispatchEvent(new Event('change', { bubbles: true }))
}

type CutoverFamily = 'connector' | 'custom_request' | 'message' | 'notification'

function parseCutoverDoc(
  family: CutoverFamily,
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
  readonly family: CutoverFamily
  readonly initial: Record<string, unknown>
  readonly studioClient: StudioReadClient
  readonly mode: 'patchWire' | 'fallbackOnChange'
  readonly readOnly?: boolean | undefined
  readonly environment?: string | undefined
  readonly scriptRuntimeAvailability?: ScriptRuntimeAvailability | undefined
  readonly onSearchComponents?:
    | ((family: StudioComponentId, query: string) => Promise<readonly UdoCatalogItem[]>)
    | undefined
  readonly onOpenComponent?: ((item: UdoCatalogItem) => void) | undefined
  readonly onPatches?: ((patches: readonly WirePatch[]) => void) | undefined
  readonly onDocChange?: ((next: EditableComponentCodecDocument) => void) | undefined
}

function PanelHarness(handle: Handle<PanelHarnessProps>) {
  const initialName = handle.props.initial['name']
  let doc: EditableComponentCodecDocument = parseCutoverDoc(
    handle.props.family,
    handle.props.initial,
    typeof initialName === 'string' ? initialName : 'TEST_COMPONENT',
  )
  return () => {
    const p = handle.props
    const props: ComponentEditorPanelProps = {
      doc,
      studioClient: p.studioClient,
      environment: p.environment ?? 'JDV920',
      readOnly: p.readOnly,
      scriptRuntimeAvailability: p.scriptRuntimeAvailability,
      onSearchComponents: p.onSearchComponents,
      onOpenComponent: p.onOpenComponent,
      onChange: (next) => {
        doc = next
        p.onDocChange?.(next)
        requestRender(handle)
      },
      ...(p.mode === 'patchWire'
        ? {
            onPatchWire: (patches) => {
              p.onPatches?.(patches)
              doc = parseCutoverDoc(p.family, applyWirePatches(doc.rawSnapshot, patches), doc.name)
              requestRender(handle)
            },
          }
        : {}),
      captureEditTicket: () => ({
        sessionId: 1,
        docLoadId: 1,
        family: p.family,
        omwObjectName: doc.name,
        revision: 0,
      }),
      isEditTicketCurrent: () => true,
      commitComponentEditWithTicket: () => 'applied',
    }
    return <ComponentEditorPanel {...props} />
  }
}

describe('op1-b4c-b5c-b6c-panel-cutover', () => {
  const originalInnerWidth = window.innerWidth

  beforeEach(() => {
    Object.defineProperty(window, 'innerWidth', { value: 1440, configurable: true, writable: true })
  })

  afterEach(() => {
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

  it('AT1a: ComponentEditorPanel renders ConnectorEditor directly for native and flat sample-studio fixtures with WirePatch[], fallback onChange, runtime availability, search forwarding, and readOnly', async () => {
    const client = createOfflineStudioClient()
    const runtimeAvail: ScriptRuntimeAvailability = { status: 'known', installed: ['jython'] }
    const emitted: Array<readonly WirePatch[]> = []
    const onChangeSpy = vi.fn()
    const onSearchComponents = vi.fn<
      (family: StudioComponentId, query: string) => Promise<readonly UdoCatalogItem[]>
    >(async (family) =>
      family === 'connection'
        ? [
            {
              omwObjectName: 'CONN_260101099',
              name: 'CONN_LiveWarehouse',
              description: 'Warehouse connection',
              componentId: 'connection',
              udoType: 'CONNECTIONS',
              productCode: '41',
              group: 'Shared',
              lifecycle: 'shared',
            },
          ]
        : [
            {
              omwObjectName: 'ORCH_260101077',
              name: 'ORCH_ShipConfirm',
              description: 'Ship confirm flow',
              componentId: 'orchestration',
              udoType: 'ORCH',
              productCode: '42',
              group: 'Shared',
              lifecycle: 'shared',
            },
          ],
    )

    // 1. Native nested REST connector via onPatchWire
    const nativeRest = mount(
      <PanelHarness
        family="connector"
        initial={nativeRestConnectorSnapshot()}
        studioClient={client}
        mode="patchWire"
        scriptRuntimeAvailability={runtimeAvail}
        onSearchComponents={onSearchComponents}
        onPatches={(ps) => emitted.push(ps)}
        onDocChange={onChangeSpy}
      />,
    )
    await nativeRest.settle()

    expect(nativeRest.container.querySelectorAll('[data-component-editor-surface]')).toHaveLength(1)
    expect(nativeRest.container.querySelector('#codec-conn-name')).toBeNull()
    expect(nativeRest.container.textContent).not.toContain('Connector Configuration')
    expect(nativeRest.container.querySelector('#conn-target-connection')).not.toBeNull()
    expect(nativeRest.container.querySelector('[data-editor-mode-bar]')).not.toBeNull()

    // Change HTTP method in REST mode -> emits surgical WirePatch[] without calling onChange
    const methodSelect = findControlByLabel<HTMLSelectElement>(nativeRest.container, 'Method')
    expect(methodSelect).toBeDefined()
    setSelectValue(methodSelect!, 'PUT')
    await nativeRest.settle()
    expect(emitted.at(-1)).toEqual([
      {
        op: 'set',
        path: ['serviceRequestSteps', 0, 'connectorRequest', 'httpMethod'],
        value: 'PUT',
      },
    ])
    expect(onChangeSpy).not.toHaveBeenCalled()

    // Forwarded scriptRuntimeAvailability annotates Groovy runtime options in REST output/script language
    expect(nativeRest.container.textContent).toContain('Groovy (not installed on this server)')

    // Forwarded onSearchComponents backs Connection lookup
    const connCombo =
      nativeRest.container.querySelector<HTMLInputElement>('#conn-target-connection')
    expect(connCombo).not.toBeNull()
    connCombo!.dispatchEvent(new FocusEvent('focus', { bubbles: true }))
    setInputValue(connCombo!, 'Live')
    await nativeRest.settle(220)
    expect(onSearchComponents).toHaveBeenCalledWith('connection', 'Live')

    // 2. Native Orchestration connector forwards onSearchComponents to target lookup
    const nativeOrch = mount(
      <PanelHarness
        family="connector"
        initial={nativeOrchConnectorSnapshot()}
        studioClient={client}
        mode="patchWire"
        onSearchComponents={onSearchComponents}
      />,
    )
    await nativeOrch.settle()
    const targetCombo = nativeOrch.container.querySelector<HTMLInputElement>('#conn-orch-target')
    expect(targetCombo).not.toBeNull()
    targetCombo!.dispatchEvent(new FocusEvent('focus', { bubbles: true }))
    setInputValue(targetCombo!, 'Ship')
    await nativeOrch.settle(220)
    expect(onSearchComponents).toHaveBeenCalledWith('orchestration', 'Ship')

    // 3. Flat sample-studio.ts connector fixture with onPatchWire omitted falls back to onChange
    const connItems = await client.listComponentTree('connector')
    const connUdo = await client.getSingleUdo('SREQ', connItems[0]!.omwObjectName)
    const fallbackDocs: EditableComponentCodecDocument[] = []
    const flatConn = mount(
      <PanelHarness
        family="connector"
        initial={{ ...connUdo.metaData }}
        studioClient={client}
        mode="fallbackOnChange"
        onDocChange={(next) => fallbackDocs.push(next)}
      />,
    )
    await flatConn.settle()
    expect(flatConn.container.querySelectorAll('[data-component-editor-surface]')).toHaveLength(1)
    expect(flatConn.container.querySelector('#conn-target-connection')).not.toBeNull()
    const flatMethod = findControlByLabel<HTMLSelectElement>(flatConn.container, 'Method')
    expect(flatMethod?.value).toBe('POST')
    setSelectValue(flatMethod!, 'PATCH')
    await flatConn.settle()
    expect(fallbackDocs).toHaveLength(1)
    expect(fallbackDocs[0]?.kind).toBe('connector')
    expect(fallbackDocs[0]?.rawSnapshot['httpMethod']).toBe('PATCH')
    expect(Object.hasOwn(fallbackDocs[0]!.rawSnapshot, 'serviceRequestSteps')).toBe(false)

    // 4. Read-only mode shows banner and disables inputs
    const readOnlyView = mount(
      <PanelHarness
        family="connector"
        initial={nativeRestConnectorSnapshot()}
        studioClient={client}
        mode="patchWire"
        readOnly
      />,
    )
    await readOnlyView.settle()
    expect(readOnlyView.container.textContent).toContain('Reserve this component to make changes')
    expect(findControlByLabel<HTMLSelectElement>(readOnlyView.container, 'Method')?.disabled).toBe(
      true,
    )
  })

  it('AT1b: ComponentEditorPanel renders CustomRequestEditor directly for native and flat sample-studio fixtures with WirePatch[], fallback onChange, scriptRuntimeAvailability, environment, and readOnly', async () => {
    const client = createOfflineStudioClient()
    const runtimeAvail: ScriptRuntimeAvailability = { status: 'known', installed: ['jython'] }
    const emitted: Array<readonly WirePatch[]> = []
    const onChangeSpy = vi.fn()

    // 1. Native nested Custom Request (Script mode) via onPatchWire
    const nativeCustom = mount(
      <PanelHarness
        family="custom_request"
        initial={nativeScriptCustomSnapshot()}
        studioClient={client}
        mode="patchWire"
        environment="JDV920"
        scriptRuntimeAvailability={runtimeAvail}
        onPatches={(ps) => emitted.push(ps)}
        onDocChange={onChangeSpy}
      />,
    )
    await nativeCustom.settle()

    expect(nativeCustom.container.querySelectorAll('[data-component-editor-surface]')).toHaveLength(
      1,
    )
    expect(nativeCustom.container.querySelector('[data-custom-script]')).not.toBeNull()
    expect(nativeCustom.container.querySelector('#codec-custom-groovy')).toBeNull()
    expect(nativeCustom.container.textContent).toContain('Groovy is not installed on this server')

    // Switch script language -> emits surgical WirePatch[] without calling onChange
    const langSelect = findControlByLabel<HTMLSelectElement>(nativeCustom.container, 'Language')
    expect(langSelect).toBeDefined()
    setSelectValue(langSelect!, 'jython')
    await nativeCustom.settle()
    expect(emitted.at(-1)).toEqual([
      {
        op: 'set',
        path: ['serviceRequestSteps', 0, 'scriptLanguage'],
        value: 'jython',
      },
    ])
    expect(onChangeSpy).not.toHaveBeenCalled()

    // 2. Flat sample-studio.ts custom_request fixture with onPatchWire omitted falls back to onChange
    const customItems = await client.listComponentTree('custom_request')
    const customUdo = await client.getSingleUdo('SREQ', customItems[0]!.omwObjectName)
    const fallbackDocs: EditableComponentCodecDocument[] = []
    const flatCustom = mount(
      <PanelHarness
        family="custom_request"
        initial={{ ...customUdo.metaData }}
        studioClient={client}
        mode="fallbackOnChange"
        onDocChange={(next) => fallbackDocs.push(next)}
      />,
    )
    await flatCustom.settle()
    expect(flatCustom.container.querySelectorAll('[data-component-editor-surface]')).toHaveLength(1)
    expect(flatCustom.container.querySelector('[data-custom-script]')).not.toBeNull()
    findButton(flatCustom.container, 'Edit Code')!.click()
    await flatCustom.settle()
    const codeArea =
      flatCustom.container.querySelector<HTMLTextAreaElement>('#custom-groovy-method')
    expect(codeArea).not.toBeNull()
    setInputValue(codeArea!, 'return [normalizedLot: "LOT99"]')
    await flatCustom.settle()
    expect(fallbackDocs).toHaveLength(1)
    expect(fallbackDocs[0]?.kind).toBe('custom_request')
    expect(fallbackDocs[0]?.rawSnapshot['scriptBody']).toBe('return [normalizedLot: "LOT99"]')

    // 3. Read-only mode shows banner and disables Language selector
    const readOnlyCustom = mount(
      <PanelHarness
        family="custom_request"
        initial={nativeScriptCustomSnapshot()}
        studioClient={client}
        mode="patchWire"
        readOnly
      />,
    )
    await readOnlyCustom.settle()
    expect(readOnlyCustom.container.textContent).toContain('Reserve this component to make changes')
    expect(
      findControlByLabel<HTMLSelectElement>(readOnlyCustom.container, 'Language')?.disabled,
    ).toBe(true)
  })

  it('AT1c: ComponentEditorPanel renders MessageEditor directly (separate from NotificationEditor) for native and flat fixtures with WirePatch[], fallback onChange, and readOnly', async () => {
    const client = createOfflineStudioClient()
    const emitted: Array<readonly WirePatch[]> = []
    const onChangeSpy = vi.fn()

    // 1. Native nested Message via onPatchWire
    const nativeMsg = mount(
      <PanelHarness
        family="message"
        initial={nativeMessageSnapshot()}
        studioClient={client}
        mode="patchWire"
        onPatches={(ps) => emitted.push(ps)}
        onDocChange={onChangeSpy}
      />,
    )
    await nativeMsg.settle()

    expect(nativeMsg.container.querySelectorAll('[data-component-editor-surface]')).toHaveLength(1)
    expect(nativeMsg.container.querySelector('[data-message-editor]')).not.toBeNull()
    expect(nativeMsg.container.querySelector('[data-notification-editor]')).toBeNull()
    expect(nativeMsg.container.querySelector('#codec-ntf-subject')).toBeNull()
    expect(nativeMsg.container.textContent).toContain('ops@example.com')

    const subjInput = nativeMsg.container.querySelector<HTMLInputElement>('#message-subject')
    expect(subjInput?.value).toBe('Order ${OrderNo} ready')
    setInputValue(subjInput!, 'Order ${OrderNo} dispatched')
    await nativeMsg.settle()
    expect(emitted.at(-1)).toEqual([
      {
        op: 'set',
        path: [
          'serviceRequestSteps',
          0,
          'messageRequest',
          'messageDetails',
          'send_message_ext',
          'subject',
        ],
        value: 'Order ${OrderNo} dispatched',
      },
    ])
    expect(onChangeSpy).not.toHaveBeenCalled()

    // 2. Flat Message fixture with onPatchWire omitted falls back to onChange without fabricating serviceRequestSteps
    const fallbackDocs: EditableComponentCodecDocument[] = []
    const flatMsg = mount(
      <PanelHarness
        family="message"
        initial={flatMessageSnapshot()}
        studioClient={client}
        mode="fallbackOnChange"
        onDocChange={(next) => fallbackDocs.push(next)}
      />,
    )
    await flatMsg.settle()
    expect(flatMsg.container.querySelectorAll('[data-component-editor-surface]')).toHaveLength(1)
    expect(flatMsg.container.querySelector('[data-message-editor]')).not.toBeNull()
    const flatSubj = flatMsg.container.querySelector<HTMLInputElement>('#message-subject')
    expect(flatSubj?.value).toBe('Flat alert ${Item}')
    setInputValue(flatSubj!, 'Updated flat alert')
    await flatMsg.settle()
    expect(fallbackDocs).toHaveLength(1)
    expect(fallbackDocs[0]?.kind).toBe('message')
    expect(fallbackDocs[0]?.rawSnapshot['subject']).toBe('Updated flat alert')
    expect(Object.hasOwn(fallbackDocs[0]!.rawSnapshot, 'serviceRequestSteps')).toBe(false)

    // 3. Read-only mode shows banner and disables subject
    const readOnlyMsg = mount(
      <PanelHarness
        family="message"
        initial={nativeMessageSnapshot()}
        studioClient={client}
        mode="patchWire"
        readOnly
      />,
    )
    await readOnlyMsg.settle()
    expect(readOnlyMsg.container.textContent).toContain('Reserve this component to make changes')
    expect(
      readOnlyMsg.container.querySelector<HTMLInputElement>('#message-subject')?.disabled,
    ).toBe(true)
  })

  it('AT1d: ComponentEditorPanel renders NotificationEditor directly (separate from MessageEditor) for native and flat sample-studio fixtures with WirePatch[], fallback onChange, environment, onSearchComponents, onOpenComponent, and readOnly', async () => {
    const client = createOfflineStudioClient()
    const emitted: Array<readonly WirePatch[]> = []
    const onChangeSpy = vi.fn()
    const onOpenComponent = vi.fn<(item: UdoCatalogItem) => void>()
    const onSearchComponents = vi.fn<
      (family: StudioComponentId, query: string) => Promise<readonly UdoCatalogItem[]>
    >(async () => [
      {
        omwObjectName: 'RULE_260101099',
        name: 'RULE_PriorityCheck',
        description: 'Priority rule',
        componentId: 'rule',
        udoType: 'RULE',
        productCode: '41',
        group: 'Shared',
        lifecycle: 'shared',
      },
    ])

    // 1. Native Notification via onPatchWire
    const nativeNtf = mount(
      <PanelHarness
        family="notification"
        initial={nativeNotificationSnapshot()}
        studioClient={client}
        mode="patchWire"
        environment="JDV920"
        onSearchComponents={onSearchComponents}
        onOpenComponent={onOpenComponent}
        onPatches={(ps) => emitted.push(ps)}
        onDocChange={onChangeSpy}
      />,
    )
    await nativeNtf.settle()

    expect(nativeNtf.container.querySelectorAll('[data-component-editor-surface]')).toHaveLength(1)
    expect(nativeNtf.container.querySelector('[data-notification-editor]')).not.toBeNull()
    expect(nativeNtf.container.querySelector('[data-message-editor]')).toBeNull()
    expect(nativeNtf.container.querySelector('#codec-ntf-subject')).toBeNull()

    // Environment forwarded to Monitoring environments list
    expect(nativeNtf.container.textContent).toContain('JDV920')

    // Edit Subject -> emits surgical root Notification WirePatch[] without calling onChange
    const subjInput = nativeNtf.container.querySelector<HTMLInputElement>('#ntf-message-subject')
    expect(subjInput?.value).toBe('Low stock for ${Item}')
    setInputValue(subjInput!, 'Urgent stock alert for ${Item}')
    await nativeNtf.settle()
    expect(emitted.at(-1)).toEqual([
      {
        op: 'set',
        path: ['messageSubject'],
        value: 'Urgent stock alert for ${Item}',
      },
    ])
    expect(onChangeSpy).not.toHaveBeenCalled()

    // Forwarded onOpenComponent opens bound Rule
    const openBtn = findButton(nativeNtf.container, 'Open component')
    expect(openBtn).toBeDefined()
    openBtn!.click()
    expect(onOpenComponent).toHaveBeenCalledTimes(1)
    expect(onOpenComponent.mock.calls[0]?.[0]).toMatchObject({
      omwObjectName: 'RULE_260101010',
      name: 'RULE_LotHoldCheck',
      componentId: 'rule',
    })

    // Forwarded onSearchComponents searches Rule catalog via LookupField
    const ruleCombo = findControlByLabel<HTMLInputElement>(nativeNtf.container, 'Rule')
    expect(ruleCombo).toBeDefined()
    ruleCombo!.dispatchEvent(new FocusEvent('focus', { bubbles: true }))
    setInputValue(ruleCombo!, 'Priority')
    await nativeNtf.settle(220)
    expect(onSearchComponents).toHaveBeenCalledWith('rule', 'Priority')

    // 2. Flat sample-studio.ts notification fixture with onPatchWire omitted falls back to onChange
    const ntfItems = await client.listComponentTree('notification')
    const ntfUdo = await client.getSingleUdo('NTF', ntfItems[0]!.omwObjectName)
    const fallbackDocs: EditableComponentCodecDocument[] = []
    const flatNtf = mount(
      <PanelHarness
        family="notification"
        initial={{ ...ntfUdo.metaData }}
        studioClient={client}
        mode="fallbackOnChange"
        onDocChange={(next) => fallbackDocs.push(next)}
      />,
    )
    await flatNtf.settle()
    expect(flatNtf.container.querySelectorAll('[data-component-editor-surface]')).toHaveLength(1)
    expect(flatNtf.container.querySelector('[data-notification-editor]')).not.toBeNull()
    const flatSubj = flatNtf.container.querySelector<HTMLInputElement>('#ntf-message-subject')
    expect(flatSubj?.value).toContain('Inventory Shortage')
    setInputValue(flatSubj!, 'Lot Hold Notice')
    await flatNtf.settle()
    expect(fallbackDocs).toHaveLength(1)
    expect(fallbackDocs[0]?.kind).toBe('notification')
    expect(fallbackDocs[0]?.rawSnapshot['subject']).toBe('Lot Hold Notice')

    // 3. Read-only mode shows banner and disables subject
    const readOnlyNtf = mount(
      <PanelHarness
        family="notification"
        initial={nativeNotificationSnapshot()}
        studioClient={client}
        mode="patchWire"
        readOnly
      />,
    )
    await readOnlyNtf.settle()
    expect(readOnlyNtf.container.textContent).toContain('Reserve this component to make changes')
    expect(
      readOnlyNtf.container.querySelector<HTMLInputElement>('#ntf-message-subject')?.disabled,
    ).toBe(true)
  })

  it('AT2: ComponentEditorPanel.tsx deletes legacy renderConnectorEditor, renderCustomEditor, and shared renderNotificationEditor and cleanly separates the message editor from the notification editor', () => {
    const source = readFileSync(resolve(import.meta.dirname, 'ComponentEditorPanel.tsx'), 'utf8')
    expect(source).not.toContain('renderConnectorEditor')
    expect(source).not.toContain('renderCustomEditor')
    expect(source).not.toContain('renderNotificationEditor')
    expect(source).not.toContain('codec-conn-')
    expect(source).not.toContain('codec-custom-')
    expect(source).not.toContain('codec-ntf-')
    expect(source).not.toContain('sectionBand')
    expect(source).not.toContain('cardTitle')
    expect(source).not.toContain('fieldGrid')
    expect(source).toMatch(/\bmessage: \([^)]*\) =>[\s(]*<MessageEditor\b/)
    expect(source).toMatch(/\bnotification: \([^)]*\) =>[\s(]*<NotificationEditor\b/)
    expect(source).not.toMatch(/\bnotification:\s*(?:message\b|[A-Za-z_$][\w$]*\s*[,}])/)
    expect(source).not.toMatch(/\bmessage:\s*(?:notification\b|[A-Za-z_$][\w$]*\s*[,}])/)
  })

  it('AT3: OrchestratorStudio switches across Connector, Custom Request, and Notification offline fixtures using dedicated editors with single surfaces', async () => {
    const client = createOfflineStudioClient()
    const { container, settle } = mount(<OrchestratorStudio studioClient={client} />)
    await settle(60)

    const familySelect = container.querySelector<HTMLSelectElement>('#orch-component-type')
    expect(familySelect).not.toBeNull()

    // Connector
    setSelectValue(familySelect!, 'connector')
    await settle(60)
    expect(container.querySelectorAll('[data-component-editor-surface]')).toHaveLength(1)
    expect(container.querySelector('#conn-target-connection')).not.toBeNull()
    expect(container.querySelector('#codec-conn-name')).toBeNull()

    // Custom Request
    setSelectValue(familySelect!, 'custom_request')
    await settle(60)
    expect(container.querySelectorAll('[data-component-editor-surface]')).toHaveLength(1)
    expect(container.querySelector('[data-custom-script]')).not.toBeNull()
    expect(container.querySelector('#codec-custom-groovy')).toBeNull()

    // Notification
    setSelectValue(familySelect!, 'notification')
    await settle(60)
    expect(container.querySelectorAll('[data-component-editor-surface]')).toHaveLength(1)
    expect(container.querySelector('[data-notification-editor]')).not.toBeNull()
    expect(container.querySelector('#codec-ntf-subject')).toBeNull()
  })
})
