// @vitest-environment happy-dom
import { createRoot, type Handle, type RemixNode } from 'remix/component'
import { afterEach, describe, expect, it, vi } from 'vite-plus/test'

import { requestRender, type SelectOption } from '@tamesystems/rondo-ui'

import type { ScriptRuntimeAvailability } from './component-editor-primitives.tsx'
import { MASKED_SERVER_SECRET_LABEL, readConnectorEditorModel } from './connector-editor-model.ts'
import {
  renderConnectorRestSections,
  type ConnectorRestSectionsProps,
} from './connector-rest-sections.tsx'
import { applyWirePatches, diffWireTrees, readWirePath, type WirePatch } from './graph-ir.ts'

// happy-dom cannot parse `@layer` rules inserted by Remix `css()`.
CSSStyleSheet.prototype.insertRule = () => 0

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
          pathing: [
            { value: 'v1', literal: true },
            { value: 'OrderId', literal: false },
          ],
          appendPath: '/dispatch',
          parameters: [{ key: 'env', value: 'JPD920' }],
          headers: [
            { key: 'Content-Type', value: 'application/json' },
            { key: 'Authorization', value: '********' },
            { key: 'X-Secret', value: 'opaque', masked: true },
          ],
          jsoncontentBody: '{"id":"${OrderId}"}',
          outputs: [{ headerColumn: '', output: 'status', variableName: 'ShipStatus' }],
          includeResponseStatus: true,
          responseHeaders: [{ output: 'X-Request-Id', variableName: 'ReqId' }],
          outputToFile: false,
          fileOutputKeepTempFiles: false,
          fileOutputOverwriteFile: true,
          scriptLanguage: 'groovy',
          groovyScript: 'return output',
          arrayColumns: [{ output: 'items', variableName: 'ItemRows' }],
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
          pathing: [{ value: 'shipments', literal: true, fromDefinition: true }],
          parameters: [{ key: 'dryRun', value: 'false', fromDefinition: true }],
          headers: [
            { key: 'X-Api-Key', value: '****', fromDefinition: true },
            { key: 'X-Custom', value: 'yes' },
          ],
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

function rowEditorFor(btn: HTMLButtonElement): Element {
  const editor = btn.closest('[data-inspector-row]')?.nextElementSibling
  expect(editor).not.toBeNull()
  return editor!
}

function setSelectValue(select: HTMLSelectElement, value: string): void {
  select.value = value
  select.dispatchEvent(new Event('change', { bubbles: true }))
}

interface HarnessProps {
  readonly initial: Record<string, unknown>
  readonly connectorMode: 'rest' | 'openApi'
  readonly readOnly?: boolean | undefined
  readonly scriptRuntimeAvailability?: ScriptRuntimeAvailability | undefined
  readonly serviceDefinitionOptions?: readonly SelectOption[] | undefined
  readonly operationOptions?: readonly SelectOption[] | undefined
  readonly onSelectOperation?: ((operationId: string) => void) | undefined
  readonly onPatches?:
    | ((patches: readonly WirePatch[], nextSnapshot: Record<string, unknown>) => void)
    | undefined
}

function RestHarness(handle: Handle<HarnessProps>) {
  let snapshot = handle.props.initial
  return () => {
    const p = handle.props
    const props: ConnectorRestSectionsProps = {
      rawSnapshot: snapshot,
      connectorMode: p.connectorMode,
      readOnly: p.readOnly,
      scriptRuntimeAvailability: p.scriptRuntimeAvailability,
      serviceDefinitionOptions: p.serviceDefinitionOptions,
      operationOptions: p.operationOptions,
      onSelectOperation: p.onSelectOperation,
      onPatchWire: (patches) => {
        assertNoUnverifiedPatches(patches)
        snapshot = applyWirePatches(snapshot, patches)
        p.onPatches?.(patches, snapshot)
        requestRender(handle)
      },
    }
    return renderConnectorRestSections(props)
  }
}

describe('op1-b4b-1-connector-rest-sections', () => {
  it('AT1: displays Hidden by the server for masked headers and emits surgical WirePatch[] for HTTP method, path segments, parameters, and all Body modes on nested Sample 25/26 and flat SREQ_PlantLabelConnector without touching masked headers or unverified keys', async () => {
    const emitted: Array<{ patches: readonly WirePatch[]; next: Record<string, unknown> }> = []
    const { container, settle } = mount(
      <RestHarness
        initial={sample25RestFixture()}
        connectorMode="rest"
        onPatches={(patches, next) => emitted.push({ patches, next })}
      />,
    )

    // Masked headers display Hidden by the server and never expose raw masked values
    expect(container.textContent).toContain(MASKED_SERVER_SECRET_LABEL)
    expect(container.textContent).not.toContain('********')
    expect(container.textContent).not.toContain('opaque')

    // Edit HTTP method
    const methodSelect = findControlByLabel<HTMLSelectElement>(container, 'Method')
    expect(methodSelect).toBeDefined()
    expect(methodSelect!.value).toBe('POST')
    setSelectValue(methodSelect!, 'PUT')
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      {
        op: 'set',
        path: ['serviceRequestSteps', 0, 'connectorRequest', 'httpMethod'],
        value: 'PUT',
      },
    ])

    // Edit Add to the path (appendPath)
    const appendPathInput = findControlByLabel<HTMLInputElement>(container, 'Add to the path')
    expect(appendPathInput?.value).toBe('/dispatch')
    setInputValue(appendPathInput!, '/confirm')
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      {
        op: 'set',
        path: ['serviceRequestSteps', 0, 'connectorRequest', 'appendPath'],
        value: '/confirm',
      },
    ])

    // Edit a path segment and add a new path segment
    const pathRowBtn = findButtonContaining(container, 'OrderId')
    expect(pathRowBtn).toBeDefined()
    pathRowBtn!.click()
    await settle()
    const segValue = findControlByLabel<HTMLInputElement>(container, 'Value')
    expect(segValue?.value).toBe('OrderId')
    setInputValue(segValue!, 'ShipmentId')
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      {
        op: 'set',
        path: ['serviceRequestSteps', 0, 'connectorRequest', 'pathing', 1, 'value'],
        value: 'ShipmentId',
      },
    ])

    findButton(container, 'Add path segment')!.click()
    await settle()
    expect(readConnectorEditorModel(emitted.at(-1)!.next).pathing).toHaveLength(3)

    // Edit existing parameter
    const paramRowBtn = findButtonContaining(container, 'env')!
    paramRowBtn.click()
    await settle()
    const paramRowEditor = rowEditorFor(paramRowBtn)
    expect(findControlByLabel<HTMLInputElement>(paramRowEditor, 'Name')!.value).toBe('env')
    const paramVal = findControlByLabel<HTMLInputElement>(paramRowEditor, 'Value')!
    expect(paramVal.value).toBe('JPD920')
    setInputValue(paramVal, 'JDV920')
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      {
        op: 'set',
        path: ['serviceRequestSteps', 0, 'connectorRequest', 'parameters', 0, 'value'],
        value: 'JDV920',
      },
    ])

    // Expand masked header row, edit key only -> masked value remains untouched
    const authRowBtn = findButtonContaining(container, 'Authorization')!
    authRowBtn.click()
    await settle()
    const authEditor = rowEditorFor(authRowBtn)
    const authVal = findControlByLabel<HTMLInputElement>(authEditor, 'Value')!
    expect(authVal.value).toBe(MASKED_SERVER_SECRET_LABEL)
    expect(authVal.disabled).toBe(true)
    setInputValue(findControlByLabel<HTMLInputElement>(authEditor, 'Name')!, 'X-Auth')
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      {
        op: 'set',
        path: ['serviceRequestSteps', 0, 'connectorRequest', 'headers', 1, 'key'],
        value: 'X-Auth',
      },
    ])
    expect(
      readWirePath(emitted.at(-1)!.next, [
        'serviceRequestSteps',
        0,
        'connectorRequest',
        'headers',
        1,
        'value',
      ]).value,
    ).toBe('********')

    // Switch Body modes: JSON -> Text -> File -> Multipart -> None
    const bodyGroup = container.querySelector<HTMLElement>('[aria-label="Body type"]')!
    expect(findButton(bodyGroup, 'JSON')!.getAttribute('aria-pressed')).toBe('true')

    findButton(bodyGroup, 'Text')!.click()
    await settle()
    setInputValue(findControlByLabel<HTMLTextAreaElement>(container, 'Text body')!, 'plain payload')
    await settle()
    expect(
      readWirePath(emitted.at(-1)!.next, [
        'serviceRequestSteps',
        0,
        'connectorRequest',
        'messageBody',
      ]).value,
    ).toBe('plain payload')

    findButton(bodyGroup, 'File')!.click()
    await settle()
    setInputValue(findControlByLabel<HTMLInputElement>(container, 'File value')!, 'label.pdf')
    await settle()
    expect(
      readWirePath(emitted.at(-1)!.next, [
        'serviceRequestSteps',
        0,
        'connectorRequest',
        'binaryBody',
      ]).value,
    ).toBe('label.pdf')

    findButton(bodyGroup, 'Multipart')!.click()
    await settle()
    findButton(container, 'Add part')!.click()
    await settle()
    expect(readConnectorEditorModel(emitted.at(-1)!.next).multipartParts).toHaveLength(1)

    findButton(bodyGroup, 'None')!.click()
    await settle()
    expect(readConnectorEditorModel(emitted.at(-1)!.next).bodyMode).toBe('none')

    // Masked headers and unverified connectionType/endpointType were never overwritten
    const latest = emitted.at(-1)!.next
    expect(
      readWirePath(latest, ['serviceRequestSteps', 0, 'connectorRequest', 'headers', 1, 'value'])
        .value,
    ).toBe('********')
    expect(
      readWirePath(latest, ['serviceRequestSteps', 0, 'connectorRequest', 'headers', 2, 'value'])
        .value,
    ).toBe('opaque')
    expect(
      readWirePath(latest, ['serviceRequestSteps', 0, 'connectorRequest', 'connectionType']).value,
    ).toBe('REST')
    expect(
      readWirePath(latest, ['serviceRequestSteps', 0, 'connectorRequest', 'endpointType']).value,
    ).toBe('REST')

    // Flat SREQ_PlantLabelConnector patches flat FamilySchema paths without fabricating serviceRequestSteps
    const flatEmitted: Array<{ patches: readonly WirePatch[]; next: Record<string, unknown> }> = []
    const flatInit = flatPlantLabelFixture()
    const { container: flatC, settle: flatSettle } = mount(
      <RestHarness
        initial={flatInit}
        connectorMode="rest"
        onPatches={(patches, next) => flatEmitted.push({ patches, next })}
      />,
    )
    const flatMethod = findControlByLabel<HTMLSelectElement>(flatC, 'Method')!
    expect(flatMethod.value).toBe('POST')
    setSelectValue(flatMethod, 'PATCH')
    await flatSettle()
    expect(diffWireTrees(flatInit, flatEmitted.at(-1)!.next).map((d) => d.path)).toEqual([
      'httpMethod',
    ])
    expect(Object.hasOwn(flatEmitted.at(-1)!.next, 'serviceRequestSteps')).toBe(false)

    const flatJson = findControlByLabel<HTMLTextAreaElement>(flatC, 'JSON body')!
    setInputValue(flatJson, '{"workOrder":"WO-99"}')
    await flatSettle()
    expect(flatEmitted.at(-1)!.patches).toEqual([
      { op: 'set', path: ['bodyTemplate'], value: '{"workOrder":"WO-99"}' },
    ])
    expect(Object.hasOwn(flatEmitted.at(-1)!.next, 'serviceRequestSteps')).toBe(false)
    expect(Object.hasOwn(flatEmitted.at(-1)!.next, 'jsoncontentBody')).toBe(false)
  })

  it('AT2: toggles Response switches (Keep the status code, Save the response to a file, keep/overwrite temp files) and edits Values to keep (outputs[]) and Response headers to keep (responseHeaders[]) via surgical WirePatch[]', async () => {
    const emitted: Array<{ patches: readonly WirePatch[]; next: Record<string, unknown> }> = []
    const { container, settle } = mount(
      <RestHarness
        initial={sample25RestFixture()}
        connectorMode="rest"
        onPatches={(patches, next) => emitted.push({ patches, next })}
      />,
    )

    // Toggle Keep the status code off
    const statusSwitch = findControlByLabel<HTMLButtonElement>(container, 'Keep the status code')
    expect(statusSwitch).toBeDefined()
    expect(statusSwitch!.getAttribute('aria-checked')).toBe('true')
    statusSwitch!.click()
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      {
        op: 'set',
        path: ['serviceRequestSteps', 0, 'connectorRequest', 'includeResponseStatus'],
        value: false,
      },
    ])

    // Toggle Save the response to a file on -> reveals keep and overwrite switches
    const fileSwitch = findControlByLabel<HTMLButtonElement>(
      container,
      'Save the response to a file',
    )
    expect(fileSwitch).toBeDefined()
    expect(fileSwitch!.getAttribute('aria-checked')).toBe('false')
    fileSwitch!.click()
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      {
        op: 'set',
        path: ['serviceRequestSteps', 0, 'connectorRequest', 'outputToFile'],
        value: true,
      },
    ])

    const keepTemp = findControlByLabel<HTMLButtonElement>(container, 'Keep temporary files')
    const overwrite = findControlByLabel<HTMLButtonElement>(container, 'Overwrite existing files')
    expect(keepTemp).toBeDefined()
    expect(overwrite).toBeDefined()
    expect(keepTemp!.getAttribute('aria-checked')).toBe('false')
    expect(overwrite!.getAttribute('aria-checked')).toBe('true')

    keepTemp!.click()
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      {
        op: 'set',
        path: ['serviceRequestSteps', 0, 'connectorRequest', 'fileOutputKeepTempFiles'],
        value: true,
      },
    ])

    overwrite!.click()
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      {
        op: 'set',
        path: ['serviceRequestSteps', 0, 'connectorRequest', 'fileOutputOverwriteFile'],
        value: false,
      },
    ])

    // Edit Values to keep (outputs[]) and add a new value
    const outRowBtn = findButtonContaining(container, 'ShipStatus')
    expect(outRowBtn).toBeDefined()
    outRowBtn!.click()
    await settle()
    const outEditor = outRowBtn!.closest('[data-inspector-row]')?.nextElementSibling
    const outVar = outEditor
      ? findControlByLabel<HTMLInputElement>(outEditor, 'Save as')
      : undefined
    expect(outVar?.value).toBe('ShipStatus')
    setInputValue(outVar!, 'DeliveryStatus')
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      {
        op: 'set',
        path: ['serviceRequestSteps', 0, 'connectorRequest', 'outputs', 0, 'variableName'],
        value: 'DeliveryStatus',
      },
    ])

    findButton(container, 'Add value')!.click()
    await settle()
    expect(readConnectorEditorModel(emitted.at(-1)!.next).outputs).toHaveLength(2)

    // Edit Response headers to keep (responseHeaders[]) and add a new response header
    const rhRowBtn = findButtonContaining(container, 'X-Request-Id')
    expect(rhRowBtn).toBeDefined()
    rhRowBtn!.click()
    await settle()
    const rhEditor = rhRowBtn!.closest('[data-inspector-row]')?.nextElementSibling
    const rhVar = rhEditor ? findControlByLabel<HTMLInputElement>(rhEditor, 'Save as') : undefined
    expect(rhVar?.value).toBe('ReqId')
    setInputValue(rhVar!, 'TraceId')
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      {
        op: 'set',
        path: ['serviceRequestSteps', 0, 'connectorRequest', 'responseHeaders', 0, 'variableName'],
        value: 'TraceId',
      },
    ])

    findButton(container, 'Add response header')!.click()
    await settle()
    expect(readConnectorEditorModel(emitted.at(-1)!.next).responseHeaders).toHaveLength(2)
  })

  it('AT3: renders shared renderScriptRuntimeNotice warning banner when Groovy is not installed and emits surgical WirePatch[] when editing scriptLanguage, groovyScript, and Array columns', async () => {
    const emitted: Array<{ patches: readonly WirePatch[]; next: Record<string, unknown> }> = []
    const { container, settle } = mount(
      <RestHarness
        initial={sample25RestFixture()}
        connectorMode="rest"
        scriptRuntimeAvailability={{ status: 'known', installed: ['jython'] }}
        onPatches={(patches, next) => emitted.push({ patches, next })}
      />,
    )

    // Shared renderScriptRuntimeNotice warning banner renders
    expect(container.textContent).toContain('Groovy is not installed on this server')
    expect(container.textContent).toContain('Jython')

    // Language SelectField lists availability and patches scriptLanguage
    const langSelect = findControlByLabel<HTMLSelectElement>(container, 'Language')
    expect(langSelect).toBeDefined()
    expect(langSelect!.value).toBe('groovy')
    expect(
      Array.from(langSelect!.options).some((o) =>
        (o.textContent ?? '').includes('Groovy (not installed on this server)'),
      ),
    ).toBe(true)

    // Edit groovyScript via GroovyCodeEditor
    findButton(container, 'Edit Code')!.click()
    await settle()
    const codeArea = container.querySelector<HTMLTextAreaElement>(
      'textarea#conn-rest-groovy-script',
    )
    expect(codeArea).not.toBeNull()
    expect(codeArea!.value).toBe('return output')
    setInputValue(codeArea!, 'return [ok: true]')
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      {
        op: 'set',
        path: ['serviceRequestSteps', 0, 'connectorRequest', 'groovyScript'],
        value: 'return [ok: true]',
      },
    ])

    // Switch Language to installed Jython -> warning banner clears
    setSelectValue(langSelect!, 'jython')
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      {
        op: 'set',
        path: ['serviceRequestSteps', 0, 'connectorRequest', 'scriptLanguage'],
        value: 'jython',
      },
    ])
    expect(container.textContent).not.toContain('Groovy is not installed on this server')

    // Edit Array columns (arrayColumns[]) and add a new array column
    const arrRowBtn = findButtonContaining(container, 'ItemRows')
    expect(arrRowBtn).toBeDefined()
    arrRowBtn!.click()
    await settle()
    const arrEditor = arrRowBtn!.closest('[data-inspector-row]')?.nextElementSibling
    const arrVar = arrEditor
      ? findControlByLabel<HTMLInputElement>(arrEditor, 'Save as')
      : undefined
    expect(arrVar?.value).toBe('ItemRows')
    setInputValue(arrVar!, 'OrderLines')
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      {
        op: 'set',
        path: ['serviceRequestSteps', 0, 'connectorRequest', 'arrayColumns', 0, 'variableName'],
        value: 'OrderLines',
      },
    ])

    findButton(container, 'Add array column')!.click()
    await settle()
    expect(readConnectorEditorModel(emitted.at(-1)!.next).arrayColumns).toHaveLength(2)
  })

  it('AT4: renders Service definition and Operation LookupFields above REST sections in OpenAPI mode and shows neutral From the definition badges on generated rows', async () => {
    const emitted: Array<{ patches: readonly WirePatch[]; next: Record<string, unknown> }> = []
    const onSelectOperation = vi.fn()
    const { container, settle } = mount(
      <RestHarness
        initial={openApiFixture()}
        connectorMode="openApi"
        serviceDefinitionOptions={[
          { value: 'carrier-v2.yaml', label: 'Carrier API v2' },
          { value: 'carrier-v3.yaml', label: 'Carrier API v3' },
        ]}
        operationOptions={[
          { value: 'createShipment', label: 'Create shipment' },
          { value: 'cancelShipment', label: 'Cancel shipment' },
        ]}
        onSelectOperation={onSelectOperation}
        onPatches={(patches, next) => emitted.push({ patches, next })}
      />,
    )

    // Service definition and Operation LookupFields render above Request section
    const defInput = findControlByLabel<HTMLInputElement>(container, 'Service definition')
    const opInput = findControlByLabel<HTMLInputElement>(container, 'Operation')
    const methodSelect = findControlByLabel<HTMLSelectElement>(container, 'Method')
    expect(defInput).toBeDefined()
    expect(opInput).toBeDefined()
    expect(methodSelect).toBeDefined()
    expect(defInput!.getAttribute('role')).toBe('combobox')
    expect(opInput!.getAttribute('role')).toBe('combobox')
    expect(
      Boolean(defInput!.compareDocumentPosition(methodSelect!) & Node.DOCUMENT_POSITION_FOLLOWING),
    ).toBe(true)
    expect(
      Boolean(opInput!.compareDocumentPosition(methodSelect!) & Node.DOCUMENT_POSITION_FOLLOWING),
    ).toBe(true)

    // Generated rows show From the definition badge; non-generated row does not
    const pathRow = findButtonContaining(container, 'shipments')
    const paramRow = findButtonContaining(container, 'dryRun')
    const maskedGenHeader = findButtonContaining(container, 'X-Api-Key')
    const customHeader = findButtonContaining(container, 'X-Custom')
    expect(pathRow?.textContent).toContain('From the definition')
    expect(paramRow?.textContent).toContain('From the definition')
    expect(maskedGenHeader?.textContent).toContain('From the definition')
    expect(maskedGenHeader?.textContent).toContain(MASKED_SERVER_SECRET_LABEL)
    expect(customHeader?.textContent).not.toContain('From the definition')

    // Picking a new Service definition and Operation emits surgical WirePatches
    defInput!.focus()
    await settle()
    const defOpt = findButtonContaining(container, 'Carrier API v3')
    expect(defOpt).toBeDefined()
    defOpt!.click()
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      {
        op: 'set',
        path: ['serviceRequestSteps', 0, 'connectorRequest', 'openApiDefinition'],
        value: 'carrier-v3.yaml',
      },
    ])

    opInput!.focus()
    await settle()
    const opOpt = findButtonContaining(container, 'Cancel shipment')
    expect(opOpt).toBeDefined()
    opOpt!.click()
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      {
        op: 'set',
        path: ['serviceRequestSteps', 0, 'connectorRequest', 'operationId'],
        value: 'cancelShipment',
      },
    ])
    expect(onSelectOperation).toHaveBeenCalledWith('cancelShipment')

    // In REST mode, Service definition and Operation LookupFields do not render
    const { container: restC } = mount(
      <RestHarness initial={sample25RestFixture()} connectorMode="rest" />,
    )
    expect(findControlByLabel(restC, 'Service definition')).toBeUndefined()
    expect(findControlByLabel(restC, 'Operation')).toBeUndefined()
  })

  it('AT5: supports explicit masked header replacement, path reorder/remove, section collapse, empty states, and read-only enforcement', async () => {
    const emitted: Array<{ patches: readonly WirePatch[]; next: Record<string, unknown> }> = []
    const { container, settle } = mount(
      <RestHarness
        initial={sample25RestFixture()}
        connectorMode="rest"
        onPatches={(patches, next) => emitted.push({ patches, next })}
      />,
    )

    // Explicit replacement of masked header Authorization emits surgical value patch
    const authBtn = findButtonContaining(container, 'Authorization')!
    authBtn.click()
    await settle()
    findButton(container, 'Replace value')!.click()
    await settle()
    const newValInput = findControlByLabel<HTMLInputElement>(container, 'New value')!
    expect(newValInput.type).toBe('password')
    setInputValue(newValInput, 'Bearer live-token-99')
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      {
        op: 'set',
        path: ['serviceRequestSteps', 0, 'connectorRequest', 'headers', 1, 'value'],
        value: 'Bearer live-token-99',
      },
    ])

    // Explicit replacement of flagged masked header (masked: true) clears masked flag too
    const secBtn = findButtonContaining(container, 'X-Secret')!
    secBtn.click()
    await settle()
    findButton(container, 'Replace value')!.click()
    await settle()
    setInputValue(findControlByLabel<HTMLInputElement>(container, 'New value')!, 'new-secret')
    await settle()
    expect(readConnectorEditorModel(emitted.at(-1)!.next).headers[2]?.isMasked).toBe(false)

    // Move second path segment up, then remove a path segment
    const moveUpBtns = Array.from(
      container.querySelectorAll<HTMLButtonElement>('button[aria-label="Move up"]'),
    )
    moveUpBtns[1]!.click()
    await settle()
    expect(readConnectorEditorModel(emitted.at(-1)!.next).pathing[0]?.value).toBe('OrderId')

    const rmPathBtns = Array.from(
      container.querySelectorAll<HTMLButtonElement>('button[aria-label="Remove path segment"]'),
    )
    rmPathBtns[0]!.click()
    await settle()
    expect(readConnectorEditorModel(emitted.at(-1)!.next).pathing).toHaveLength(1)

    // Collapse and re-expand Request section
    const reqToggle = findButtonContaining(container, 'Request')!
    expect(reqToggle.getAttribute('aria-expanded')).toBe('true')
    reqToggle.click()
    await settle()
    expect(reqToggle.getAttribute('aria-expanded')).toBe('false')
    reqToggle.click()
    await settle()
    expect(reqToggle.getAttribute('aria-expanded')).toBe('true')

    // Read-only mode hides Add/Remove/Replace buttons and disables fields
    const { container: roC, settle: roSettle } = mount(
      <RestHarness initial={sample25RestFixture()} connectorMode="rest" readOnly />,
    )
    expect(findControlByLabel<HTMLSelectElement>(roC, 'Method')!.disabled).toBe(true)
    expect(findButton(roC, 'Add parameter')).toBeUndefined()
    expect(findButton(roC, 'Add header')).toBeUndefined()
    findButtonContaining(roC, 'Authorization')!.click()
    await roSettle()
    expect(findButton(roC, 'Replace value')).toBeUndefined()

    // Empty REST connector renders specific empty copy for each list with no zero-count summaries
    const { container: empC } = mount(
      <RestHarness
        initial={{
          name: 'SREQ_EmptyRest',
          serviceRequestSteps: [
            { type: 'connectorRequest', connectorRequest: { connectionType: 'REST' } },
          ],
        }}
        connectorMode="rest"
      />,
    )
    expect(empC.textContent).toContain('No path segments yet')
    expect(empC.textContent).toContain('No parameters yet')
    expect(empC.textContent).toContain('No headers yet')
    expect(empC.textContent).toContain('No response values kept yet')
    expect(empC.textContent).toContain('No response headers kept yet')
    expect(empC.textContent).toContain('No array columns yet')
    expect(empC.textContent).not.toMatch(/\b0 (?:segments|parameters|headers|values|columns)\b/)
  })
})
