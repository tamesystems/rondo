// @vitest-environment happy-dom
import { createRoot, type Handle, type RemixNode } from 'remix/component'
import { afterEach, describe, expect, it, vi } from 'vite-plus/test'

import { requestRender, type SelectOption } from '@tamesystems/rondo-ui'

import type { ScriptRuntimeAvailability } from './component-editor-primitives.tsx'
import { ConnectorEditor, type ConnectorEditorProps } from './connector-editor.tsx'
import { MASKED_SERVER_SECRET_LABEL, readConnectorEditorModel } from './connector-editor-model.ts'
import { applyWirePatches, diffWireTrees, readWirePath, type WirePatch } from './graph-ir.ts'

// happy-dom cannot parse `@layer` rules inserted by Remix `css()`.
CSSStyleSheet.prototype.insertRule = () => 0

function sample8OrchFixture(): Record<string, unknown> {
  return {
    name: 'SREQ_ConnOrch',
    omwObjectName: 'SREQ_08JDE',
    shortDesc: 'Local orch connector',
    vendorUnknownFlag: 'keep-me',
    serviceRequestSteps: [
      {
        type: 'connectorRequest',
        connectorRequest: {
          connectionKey: 'LOCAL',
          connectionType: 'ORCH',
          useConnectionSecurity: true,
          endpoint: '',
          endpointOMWObjectName: 'ORC_TARGET_1',
          endpointType: 'ORCH',
          inputFormat: 'JDE Standard',
          fireAndForget: false,
          numberThreads: 4,
          inputs: [{ name: 'Key', value: 'Val' }],
          outputs: [{ headerColumn: '', output: 'OrderNo', variableName: 'OutOrderNo' }],
        },
      },
    ],
  }
}

function sample25RestFixture(): Record<string, unknown> {
  return {
    name: 'SREQ_ConnRest',
    omwObjectName: 'SREQ_25JDE',
    shortDesc: 'External REST connector',
    serviceRequestSteps: [
      {
        type: 'connectorRequest',
        connectorRequest: {
          connectionKey: 'CONN_EXT',
          connectionType: 'REST',
          endpointType: 'REST',
          useConnectionSecurity: true,
          endpoint: '/v1/ship',
          httpMethod: 'POST',
          pathing: [{ value: 'v1', literal: true }],
          parameters: [{ key: 'env', value: 'JPD920' }],
          headers: [
            { key: 'Content-Type', value: 'application/json' },
            { key: 'Authorization', value: '********' },
          ],
          jsoncontentBody: '{"id":"${OrderId}"}',
          outputs: [{ headerColumn: '', output: 'status', variableName: 'ShipStatus' }],
        },
      },
    ],
  }
}

function flatPlantLabelFixture(): Record<string, unknown> {
  return {
    name: 'SREQ_PlantLabelConnector',
    description: 'Posts work order completion ZPL payloads to plant print gateway.',
    connectorType: 'rest',
    connectionName: 'CONN_PlantPrintGateway',
    httpMethod: 'POST',
    endpointPath: '/api/v1/labels/print',
    bodyTemplate: '{"workOrder":"${WorkOrder}","copies":1}',
    orchestrationSteps: [],
  }
}

function openApiFixture(): Record<string, unknown> {
  return {
    name: 'SREQ_OpenApiCarrier',
    serviceRequestSteps: [
      {
        type: 'connectorRequest',
        connectorRequest: {
          connectionKey: 'CONN_CARRIER_API',
          connectionType: 'OPENAPI',
          openApiDefinition: 'carrier-v2.yaml',
          operationId: 'createShipment',
          httpMethod: 'POST',
          endpoint: '/shipments',
        },
      },
    ],
  }
}

function databaseFixture(statement: string): Record<string, unknown> {
  return {
    name: 'SREQ_DbLookup',
    serviceRequestSteps: [
      {
        type: 'connectorRequest',
        connectorRequest: {
          connectionKey: 'CONN_DB_REPORTING',
          connectionType: 'DATABASE',
          statement,
          parameters: [{ name: 'mcu', value: '30', type: 'String' }],
          resultColumns: [
            { output: 'AN8', variableName: 'AddressNumber', headerColumn: 'Numeric' },
          ],
        },
      },
    ],
  }
}

function ftpFixture(): Record<string, unknown> {
  return {
    name: 'SREQ_FtpTransfer',
    serviceRequestSteps: [
      {
        type: 'connectorRequest',
        connectorRequest: {
          connectionKey: 'CONN_SFTP_WAREHOUSE',
          connectionType: 'FTP',
          ftpType: 'SFTP',
          send: true,
          sourceFileName: 'outbound/orders.csv',
          targetFileName: '/incoming/orders.csv',
          useTempLocation: true,
          removeFile: false,
          csvHeaders: true,
        },
      },
    ],
  }
}

function assertNoUnverifiedPatches(patches: readonly WirePatch[]): void {
  for (const patch of patches) {
    const joined = patch.path.map(String).join('.')
    expect(joined, `unverified path patched: ${joined}`).not.toMatch(
      /connectionType|endpointType|connectorType/,
    )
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
    settle: async (ms = 20) => {
      await new Promise((r) => setTimeout(r, ms))
      root.flush()
    },
  }
}

afterEach(() => {
  for (const { root, container } of mounted.splice(0)) {
    root.dispose()
    container.remove()
  }
  document.body.replaceChildren()
})

function findButton(container: ParentNode, label: string): HTMLButtonElement | undefined {
  return Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find(
    (b) => b.getAttribute('aria-label') === label || b.textContent?.trim() === label,
  )
}

function findButtonContaining(
  container: ParentNode,
  snippet: string,
): HTMLButtonElement | undefined {
  return Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find((b) =>
    (b.textContent ?? '').includes(snippet),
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

function rowEditorFor(btn: HTMLButtonElement): Element {
  const editor = btn.closest('[data-inspector-row]')?.nextElementSibling
  expect(editor).not.toBeNull()
  return editor!
}

interface HarnessProps {
  readonly initial: Record<string, unknown>
  readonly readOnly?: boolean | undefined
  readonly canReserve?: boolean | undefined
  readonly onReserve?: (() => void) | undefined
  readonly offline?: boolean | undefined
  readonly compactSelect?: boolean | undefined
  readonly scriptRuntimeAvailability?: ScriptRuntimeAvailability | undefined
  readonly connectionOptions?: readonly SelectOption[] | undefined
  readonly orchestrationOptions?: readonly SelectOption[] | undefined
  readonly serviceDefinitionOptions?: readonly SelectOption[] | undefined
  readonly operationOptions?: readonly SelectOption[] | undefined
  readonly onSelectOperation?: ((operationId: string) => void) | undefined
  readonly onTestConnection?: ((connectionName: string) => Promise<string | void>) | undefined
  readonly onPreviewDatabase?:
    | ((
        connectionName: string,
        statement: string,
      ) => Promise<readonly Readonly<Record<string, unknown>>[]>)
    | undefined
  readonly onPatches?:
    | ((patches: readonly WirePatch[], nextSnapshot: Record<string, unknown>) => void)
    | undefined
}

function ConnectorHarness(handle: Handle<HarnessProps>) {
  let snapshot = handle.props.initial
  return () => {
    const p = handle.props
    const props: ConnectorEditorProps = {
      rawSnapshot: snapshot,
      readOnly: p.readOnly,
      canReserve: p.canReserve,
      onReserve: p.onReserve,
      offline: p.offline,
      compactSelect: p.compactSelect,
      scriptRuntimeAvailability: p.scriptRuntimeAvailability,
      connectionOptions: p.connectionOptions,
      orchestrationOptions: p.orchestrationOptions,
      serviceDefinitionOptions: p.serviceDefinitionOptions,
      operationOptions: p.operationOptions,
      onSelectOperation: p.onSelectOperation,
      onTestConnection: p.onTestConnection,
      onPreviewDatabase: p.onPreviewDatabase,
      onPatchWire: (patches) => {
        assertNoUnverifiedPatches(patches)
        snapshot = applyWirePatches(snapshot, patches)
        p.onPatches?.(patches, snapshot)
        requestRender(handle)
      },
    }
    return <ConnectorEditor {...props} />
  }
}

describe('op1-b4b-2-connector-editor-shell', () => {
  it('AT1: renders Sample 8 Orchestration connector with disabled Mode bar, Target band (LOCAL, sign-in switch, guarded Test connection), Orchestration options, and Inputs to send / Values to keep row lists', async () => {
    const emitted: Array<{ patches: readonly WirePatch[]; next: Record<string, unknown> }> = []
    const onTestConnection = vi.fn(async (conn: string) => `Connected to ${conn} (200 OK)`)
    const { container, settle } = mount(
      <ConnectorHarness
        initial={sample8OrchFixture()}
        connectionOptions={[{ value: 'CONN_REMOTE_JDE', label: 'Remote JDE Server' }]}
        orchestrationOptions={[
          { value: 'ORC_TARGET_1', label: 'Target Order Flow' },
          { value: 'ORC_TARGET_2', label: 'Warehouse Dispatch' },
        ]}
        onTestConnection={onTestConnection}
        onPatches={(patches, next) => emitted.push({ patches, next })}
      />,
    )

    // 5-band surface present
    expect(container.querySelector('[data-component-editor-surface]')).not.toBeNull()

    // Mode bar shows all 5 options, Orchestration active and disabled per unverified connectionType
    const modeBand = container.querySelector<HTMLElement>('[data-editor-band="mode"]')
    expect(modeBand).not.toBeNull()
    const modeLabels = [
      'Orchestration',
      'REST service',
      'OpenAPI service',
      'Database',
      'File server',
    ]
    for (const label of modeLabels) {
      const btn = findButton(modeBand!, label)
      expect(btn, `missing mode option ${label}`).toBeDefined()
      expect(btn!.disabled).toBe(true)
    }
    expect(findButton(modeBand!, 'Orchestration')!.getAttribute('aria-pressed')).toBe('true')
    expect(modeBand!.textContent).toContain('Kept as saved')

    // Target band shows Connection (LOCAL / This server), Use the connection's sign-in, and Test connection to LOCAL
    const targetBand = container.querySelector<HTMLElement>('[data-editor-band="target"]')
    expect(targetBand).not.toBeNull()
    const connInput = findControlByLabel<HTMLInputElement>(targetBand!, 'Connection')
    expect(connInput).toBeDefined()
    expect(connInput!.getAttribute('role')).toBe('combobox')
    connInput!.focus()
    await settle()
    const firstOpt = targetBand!.querySelector<HTMLButtonElement>('[role="option"]')
    expect(firstOpt?.textContent).toContain('This server')
    expect(firstOpt?.textContent).toContain('LOCAL')
    connInput!.blur()
    await settle()

    const secSwitch = findControlByLabel<HTMLButtonElement>(
      targetBand!,
      "Use the connection's sign-in",
    )
    expect(secSwitch).toBeDefined()
    expect(secSwitch!.getAttribute('aria-checked')).toBe('true')

    const testBtn = findButton(targetBand!, 'Test connection to LOCAL')
    expect(testBtn).toBeDefined()
    testBtn!.click()
    await settle()
    expect(onTestConnection).toHaveBeenCalledWith('LOCAL')
    expect(targetBand!.textContent).toContain('Connected to LOCAL (200 OK)')

    // Toggle sign-in switch emits surgical WirePatch
    secSwitch!.click()
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      {
        op: 'set',
        path: ['serviceRequestSteps', 0, 'connectorRequest', 'useConnectionSecurity'],
        value: false,
      },
    ])

    // Orchestration controls: Call (disabled unverified endpointType), Orchestration picker, switches, threads
    const callGroup = container.querySelector<HTMLElement>('[aria-label="Call"]')
    expect(callGroup).not.toBeNull()
    expect(findButton(callGroup!, 'An orchestration')!.getAttribute('aria-pressed')).toBe('true')
    expect(findButton(callGroup!, 'An orchestration')!.disabled).toBe(true)
    expect(findButton(callGroup!, 'A notification')!.disabled).toBe(true)

    const orchPicker = findControlByLabel<HTMLInputElement>(container, 'Orchestration')
    expect(orchPicker).toBeDefined()
    orchPicker!.focus()
    await settle()
    findButtonContaining(container, 'Warehouse Dispatch')!.click()
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      {
        op: 'set',
        path: ['serviceRequestSteps', 0, 'connectorRequest', 'endpointOMWObjectName'],
        value: 'ORC_TARGET_2',
      },
    ])

    const ffSwitch = findControlByLabel<HTMLButtonElement>(container, "Don't wait for it to finish")
    expect(ffSwitch!.getAttribute('aria-checked')).toBe('false')
    ffSwitch!.click()
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      {
        op: 'set',
        path: ['serviceRequestSteps', 0, 'connectorRequest', 'fireAndForget'],
        value: true,
      },
    ])

    const fmtSwitch = findControlByLabel<HTMLButtonElement>(
      container,
      'Send all inputs as one object',
    )
    expect(fmtSwitch!.getAttribute('aria-checked')).toBe('true')
    fmtSwitch!.click()
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      {
        op: 'set',
        path: ['serviceRequestSteps', 0, 'connectorRequest', 'inputFormat'],
        value: 'Generic',
      },
    ])

    const threadsInput = findControlByLabel<HTMLInputElement>(container, 'Run up to')
    expect(threadsInput?.value).toBe('4')
    setInputValue(threadsInput!, '8')
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      {
        op: 'set',
        path: ['serviceRequestSteps', 0, 'connectorRequest', 'numberThreads'],
        value: 8,
      },
    ])

    // Side-by-side Inputs to send and Values to keep row lists
    const inputsPane = container.querySelector<HTMLElement>('[aria-label="Inputs to send"]')
    const outputsPane = container.querySelector<HTMLElement>('[aria-label="Values to keep"]')
    expect(inputsPane).not.toBeNull()
    expect(outputsPane).not.toBeNull()
    expect(inputsPane!.textContent).toContain('Inputs to send')
    expect(outputsPane!.textContent).toContain('Values to keep')

    const keyRowBtn = findButtonContaining(inputsPane!, 'Key')!
    keyRowBtn.click()
    await settle()
    setInputValue(findControlByLabel<HTMLInputElement>(rowEditorFor(keyRowBtn), 'Value')!, 'Val2')
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      {
        op: 'set',
        path: ['serviceRequestSteps', 0, 'connectorRequest', 'inputs', 0, 'value'],
        value: 'Val2',
      },
    ])
    findButton(inputsPane!, 'Add input')!.click()
    await settle()
    expect(readConnectorEditorModel(emitted.at(-1)!.next).inputs).toHaveLength(2)

    const outRowBtn = findButtonContaining(outputsPane!, 'OutOrderNo')!
    outRowBtn.click()
    await settle()
    setInputValue(
      findControlByLabel<HTMLInputElement>(rowEditorFor(outRowBtn), 'Save as')!,
      'NextOrderNo',
    )
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      {
        op: 'set',
        path: ['serviceRequestSteps', 0, 'connectorRequest', 'outputs', 0, 'variableName'],
        value: 'NextOrderNo',
      },
    ])
    findButton(outputsPane!, 'Add value')!.click()
    await settle()
    expect(readConnectorEditorModel(emitted.at(-1)!.next).outputs).toHaveLength(2)

    // KeptAsSavedSection renders preserved unverified & unknown keys
    const kept = container.querySelector('[aria-label="Kept as saved"]')
    expect(kept).not.toBeNull()

    // Responsive compactSelect renders a SelectField with all 5 modes
    const { container: compactC } = mount(
      <ConnectorHarness initial={sample8OrchFixture()} compactSelect />,
    )
    const compactSel = findControlByLabel<HTMLSelectElement>(compactC, 'This connector calls')
    expect(compactSel).toBeDefined()
    expect(compactSel!.tagName).toBe('SELECT')
    expect(compactSel!.value).toBe('orchestration')
    expect(Array.from(compactSel!.options).map((o) => o.textContent)).toEqual(modeLabels)
  })

  it('AT2: delegates Sample 25/26 REST, OpenAPI, and flat SREQ_PlantLabelConnector to renderConnectorRestSections and emits exact FamilySchema-resolved WirePatch[] via onPatchWire', async () => {
    const restEmitted: Array<{ patches: readonly WirePatch[]; next: Record<string, unknown> }> = []
    const { container: restC, settle: restSettle } = mount(
      <ConnectorHarness
        initial={sample25RestFixture()}
        connectionOptions={[
          { value: 'CONN_EXT', label: 'External Carrier' },
          { value: 'CONN_EXT_V2', label: 'External Carrier v2' },
        ]}
        onPatches={(patches, next) => restEmitted.push({ patches, next })}
      />,
    )

    expect(restC.querySelector('[data-connector-rest-sections]')).not.toBeNull()
    expect(restC.textContent).toContain(MASKED_SERVER_SECRET_LABEL)
    expect(findButton(restC, 'Test connection to CONN_EXT')).toBeDefined()

    // Switch Connection in Target band -> patches connectionKey
    const restConnInput = findControlByLabel<HTMLInputElement>(restC, 'Connection')!
    restConnInput.focus()
    await restSettle()
    findButtonContaining(restC, 'External Carrier v2')!.click()
    await restSettle()
    expect(restEmitted.at(-1)!.patches).toEqual([
      {
        op: 'set',
        path: ['serviceRequestSteps', 0, 'connectorRequest', 'connectionKey'],
        value: 'CONN_EXT_V2',
      },
    ])

    // Edit HTTP Method via delegated renderConnectorRestSections
    setSelectValue(findControlByLabel<HTMLSelectElement>(restC, 'Method')!, 'PUT')
    await restSettle()
    expect(restEmitted.at(-1)!.patches).toEqual([
      {
        op: 'set',
        path: ['serviceRequestSteps', 0, 'connectorRequest', 'httpMethod'],
        value: 'PUT',
      },
    ])

    // OpenAPI mode forwards Service definition and Operation props cleanly
    const onSelectOperation = vi.fn()
    const { container: oaC, settle: oaSettle } = mount(
      <ConnectorHarness
        initial={openApiFixture()}
        serviceDefinitionOptions={[{ value: 'carrier-v2.yaml', label: 'Carrier v2' }]}
        operationOptions={[
          { value: 'createShipment', label: 'Create shipment' },
          { value: 'cancelShipment', label: 'Cancel shipment' },
        ]}
        onSelectOperation={onSelectOperation}
      />,
    )
    expect(oaC.querySelector('[data-connector-rest-sections]')).not.toBeNull()
    const opInput = findControlByLabel<HTMLInputElement>(oaC, 'Operation')!
    opInput.focus()
    await oaSettle()
    findButtonContaining(oaC, 'Cancel shipment')!.click()
    await oaSettle()
    expect(onSelectOperation).toHaveBeenCalledWith('cancelShipment')

    // Flat SREQ_PlantLabelConnector emits exact flat FamilySchema paths with zero serviceRequestSteps fabrication
    const flatInit = flatPlantLabelFixture()
    const flatEmitted: Array<{ patches: readonly WirePatch[]; next: Record<string, unknown> }> = []
    const { container: flatC, settle: flatSettle } = mount(
      <ConnectorHarness
        initial={flatInit}
        connectionOptions={[{ value: 'CONN_LabelV2', label: 'Label Gateway v2' }]}
        onPatches={(patches, next) => flatEmitted.push({ patches, next })}
      />,
    )
    expect(flatC.querySelector('[data-connector-rest-sections]')).not.toBeNull()
    expect(findButton(flatC, 'Test connection to CONN_PlantPrintGateway')).toBeDefined()

    const flatConnInput = findControlByLabel<HTMLInputElement>(flatC, 'Connection')!
    flatConnInput.focus()
    await flatSettle()
    findButtonContaining(flatC, 'Label Gateway v2')!.click()
    await flatSettle()
    expect(diffWireTrees(flatInit, flatEmitted.at(-1)!.next).map((d) => d.path)).toEqual([
      'connectionName',
    ])
    expect(Object.hasOwn(flatEmitted.at(-1)!.next, 'serviceRequestSteps')).toBe(false)

    setSelectValue(findControlByLabel<HTMLSelectElement>(flatC, 'Method')!, 'PATCH')
    await flatSettle()
    expect(flatEmitted.at(-1)!.patches).toEqual([
      { op: 'set', path: ['httpMethod'], value: 'PATCH' },
    ])
    expect(Object.hasOwn(flatEmitted.at(-1)!.next, 'serviceRequestSteps')).toBe(false)
  })

  it('AT3: renders Database mode with guarded Preview results for SELECT and hides preview behind warning Banner for UPDATE, while patching Statement, Parameters, and Result columns', async () => {
    const emitted: Array<{ patches: readonly WirePatch[]; next: Record<string, unknown> }> = []
    const onPreviewDatabase = vi.fn(async () => [
      { AN8: 4242, ALPH: 'Capital Systems' },
      { AN8: 4300, ALPH: 'Apex Supply' },
    ])
    const { container, settle } = mount(
      <ConnectorHarness
        initial={databaseFixture('SELECT AN8, ALPH FROM F0101')}
        onPreviewDatabase={onPreviewDatabase}
        onPatches={(patches, next) => emitted.push({ patches, next })}
      />,
    )

    // SELECT renders Preview results button and NO mutation warning banner
    const previewBtn = findButton(container, 'Preview results from CONN_DB_REPORTING')
    expect(previewBtn).toBeDefined()
    expect(container.textContent).not.toContain(
      'This statement changes data. It runs only when an orchestration calls this connector',
    )

    // Clicking Preview invokes guarded callback and displays rows in ScrollingTable
    previewBtn!.click()
    await settle()
    expect(onPreviewDatabase).toHaveBeenCalledWith(
      'CONN_DB_REPORTING',
      'SELECT AN8, ALPH FROM F0101',
    )
    expect(container.textContent).toContain('Capital Systems')
    expect(container.textContent).toContain('Apex Supply')
    expect(container.textContent).toContain('2 rows')

    // Edit Parameters and Result columns -> surgical WirePatch[]
    const paramRow = findButtonContaining(container, 'mcu')!
    paramRow.click()
    await settle()
    setInputValue(findControlByLabel<HTMLInputElement>(rowEditorFor(paramRow), 'Value')!, 'M30')
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      {
        op: 'set',
        path: ['serviceRequestSteps', 0, 'connectorRequest', 'parameters', 0, 'value'],
        value: 'M30',
      },
    ])

    const colRow = findButtonContaining(container, 'AddressNumber')!
    colRow.click()
    await settle()
    setInputValue(
      findControlByLabel<HTMLInputElement>(rowEditorFor(colRow), 'Save as')!,
      'CustomerNumber',
    )
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      {
        op: 'set',
        path: ['serviceRequestSteps', 0, 'connectorRequest', 'resultColumns', 0, 'variableName'],
        value: 'CustomerNumber',
      },
    ])

    // Changing Statement to UPDATE hides Preview button & stale rows, shows warning Banner
    const sqlInput = findControlByLabel<HTMLTextAreaElement>(container, 'Statement')!
    expect(sqlInput.value).toBe('SELECT AN8, ALPH FROM F0101')
    setInputValue(sqlInput, "UPDATE F0101 SET ALPH = 'X'")
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      {
        op: 'set',
        path: ['serviceRequestSteps', 0, 'connectorRequest', 'statement'],
        value: "UPDATE F0101 SET ALPH = 'X'",
      },
    ])
    expect(findButton(container, 'Preview results from CONN_DB_REPORTING')).toBeUndefined()
    expect(container.textContent).not.toContain('Capital Systems')
    expect(container.textContent).toContain(
      'This statement changes data. It runs only when an orchestration calls this connector',
    )

    // Rendering directly with UPDATE also hides Preview and shows warning Banner
    const onPreviewWrite = vi.fn(async () => [])
    const { container: writeC } = mount(
      <ConnectorHarness
        initial={databaseFixture("UPDATE F0101 SET ALPH = 'X'")}
        onPreviewDatabase={onPreviewWrite}
      />,
    )
    expect(findButton(writeC, 'Preview results from CONN_DB_REPORTING')).toBeUndefined()
    expect(writeC.textContent).toContain(
      'This statement changes data. It runs only when an orchestration calls this connector',
    )
    expect(onPreviewWrite).not.toHaveBeenCalled()
  })

  it('AT4: renders File server FTP/SFTP mode and emits exact WirePatch[] when editing Action, sourceFileName, targetFileName, useTempLocation, removeFile, and csvHeaders', async () => {
    const emitted: Array<{ patches: readonly WirePatch[]; next: Record<string, unknown> }> = []
    const { container, settle } = mount(
      <ConnectorHarness
        initial={ftpFixture()}
        onPatches={(patches, next) => emitted.push({ patches, next })}
      />,
    )

    const actionGroup = container.querySelector<HTMLElement>('[aria-label="Action"]')
    expect(actionGroup).not.toBeNull()
    expect(findButton(actionGroup!, 'Send a file')!.getAttribute('aria-pressed')).toBe('true')

    // Switch Action: Send -> Receive -> List
    findButton(actionGroup!, 'Receive a file')!.click()
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      { op: 'set', path: ['serviceRequestSteps', 0, 'connectorRequest', 'send'], value: false },
    ])
    expect(findButton(actionGroup!, 'Receive a file')!.getAttribute('aria-pressed')).toBe('true')

    findButton(actionGroup!, 'List a folder')!.click()
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      {
        op: 'set',
        path: ['serviceRequestSteps', 0, 'connectorRequest', 'ftpType'],
        value: 'LIST',
      },
    ])
    expect(findButton(actionGroup!, 'List a folder')!.getAttribute('aria-pressed')).toBe('true')

    // Edit sourceFileName and targetFileName
    const srcInput = findControlByLabel<HTMLInputElement>(container, 'Source file')!
    expect(srcInput.value).toBe('outbound/orders.csv')
    setInputValue(srcInput, 'outbound/shipments.csv')
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      {
        op: 'set',
        path: ['serviceRequestSteps', 0, 'connectorRequest', 'sourceFileName'],
        value: 'outbound/shipments.csv',
      },
    ])

    const tgtInput = findControlByLabel<HTMLInputElement>(container, 'Target file')!
    expect(tgtInput.value).toBe('/incoming/orders.csv')
    setInputValue(tgtInput, '/incoming/shipments.csv')
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      {
        op: 'set',
        path: ['serviceRequestSteps', 0, 'connectorRequest', 'targetFileName'],
        value: '/incoming/shipments.csv',
      },
    ])

    // Toggle useTempLocation, removeFile, csvHeaders
    const tempSwitch = findControlByLabel<HTMLButtonElement>(container, 'Use the temporary folder')!
    expect(tempSwitch.getAttribute('aria-checked')).toBe('true')
    tempSwitch.click()
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      {
        op: 'set',
        path: ['serviceRequestSteps', 0, 'connectorRequest', 'useTempLocation'],
        value: false,
      },
    ])

    const rmSwitch = findControlByLabel<HTMLButtonElement>(
      container,
      'Remove the file after the transfer',
    )!
    expect(rmSwitch.getAttribute('aria-checked')).toBe('false')
    rmSwitch.click()
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      {
        op: 'set',
        path: ['serviceRequestSteps', 0, 'connectorRequest', 'removeFile'],
        value: true,
      },
    ])

    const csvSwitch = findControlByLabel<HTMLButtonElement>(
      container,
      'The file is a CSV with a header row',
    )!
    expect(csvSwitch.getAttribute('aria-checked')).toBe('true')
    csvSwitch.click()
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      {
        op: 'set',
        path: ['serviceRequestSteps', 0, 'connectorRequest', 'csvHeaders'],
        value: false,
      },
    ])

    expect(
      readWirePath(emitted.at(-1)!.next, [
        'serviceRequestSteps',
        0,
        'connectorRequest',
        'csvHeaders',
      ]).value,
    ).toBe(false)
  })

  it('AT5: enforces readOnly banner and control disabling, handles offline/failed Test connection and DB Preview honestly, and avoids zero-count noise', async () => {
    const onReserve = vi.fn()
    const { container: roC, settle: roSettle } = mount(
      <ConnectorHarness
        initial={sample8OrchFixture()}
        readOnly
        canReserve
        onReserve={onReserve}
        offline
      />,
    )

    // Band 1 Reserve banner renders and invokes onReserve
    expect(roC.textContent).toContain('Reserve this component to make changes')
    findButton(roC, 'Reserve')!.click()
    await roSettle()
    expect(onReserve).toHaveBeenCalledTimes(1)

    // Controls disabled and Add/Remove hidden
    expect(findControlByLabel<HTMLInputElement>(roC, 'Connection')!.disabled).toBe(true)
    expect(findButton(roC, 'Add input')).toBeUndefined()
    expect(findButton(roC, 'Add value')).toBeUndefined()

    // Offline Test connection surfaces honest info banner rather than fake success
    findButton(roC, 'Test connection to LOCAL')!.click()
    await roSettle()
    expect(roC.textContent).toContain('Connection test is unavailable offline')

    // Rejected DB preview surfaces honest warning banner
    const { container: errC, settle: errSettle } = mount(
      <ConnectorHarness
        initial={databaseFixture('SELECT AN8 FROM F0101')}
        onPreviewDatabase={async () => {
          throw new Error('ORA-00942 table does not exist')
        }}
      />,
    )
    findButton(errC, 'Preview results from CONN_DB_REPORTING')!.click()
    await errSettle()
    expect(errC.textContent).toContain("Couldn't preview results from CONN_DB_REPORTING")
    expect(errC.textContent).toContain('ORA-00942 table does not exist')

    // Empty Database connector omits zero-count noise
    const { container: empDb } = mount(
      <ConnectorHarness
        initial={{
          name: 'SREQ_EmptyDb',
          serviceRequestSteps: [
            {
              type: 'connectorRequest',
              connectorRequest: { connectionType: 'DATABASE', statement: 'SELECT 1 FROM DUAL' },
            },
          ],
        }}
      />,
    )
    expect(empDb.textContent).toContain('No parameters yet')
    expect(empDb.textContent).toContain('No result columns yet')
    expect(empDb.textContent).not.toMatch(/\b0 (?:parameters|columns)\b/)
  })
})
