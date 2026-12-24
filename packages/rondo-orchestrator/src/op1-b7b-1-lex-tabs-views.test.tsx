// @vitest-environment happy-dom
import { createRoot, type Handle, type RemixNode } from 'remix/component'
import { afterEach, describe, expect, it, vi } from 'vite-plus/test'

import { requestRender, type SelectOption } from '@tamesystems/rondo-ui'

import { applyWirePatches, type WirePatch } from './graph-ir.ts'
import { readLexDefinitionModel } from './lex-editor-model.ts'
import {
  renderLexStructureTab,
  renderLexTabHeader,
  renderLexTestsTab,
  renderLexVariablesTab,
  type LexTabId,
} from './lex-tabs-views.tsx'

// happy-dom cannot parse `@layer` rules inserted by Remix `css()`.
CSSStyleSheet.prototype.insertRule = () => 0

interface Sample23Overrides {
  readonly isValid?: boolean | undefined
  readonly structure?: readonly Record<string, unknown>[] | undefined
  readonly variables?: readonly Record<string, unknown>[] | undefined
  readonly testSuite?: readonly Record<string, unknown>[] | undefined
}

function makeSample23Wire(overrides: Sample23Overrides = {}): Record<string, unknown> {
  const lexDef = {
    isValid: overrides.isValid ?? true,
    specVersion: '2',
    maxControlId: 6,
    maxStructId: 2,
    maxVarId: 0,
    name: 'LEX_Sample23',
    structure: overrides.structure ?? [
      { id: 1, name: 'InputAmt', dataType: 'Numeric', ioType: 'IN', dict: 'AEXP', required: true },
      { id: 2, name: 'OutStatus', dataType: 'String', ioType: 'OUT', dict: 'EV01' },
    ],
    variables: overrides.variables ?? [],
    statements: [
      {
        type: 'assign',
        lineNumber: 1,
        title: 'Init',
        parameters: { target: { dict: 'EV01' }, source: { value: '0' } },
      },
      {
        type: 'tableIO',
        lineNumber: 2,
        title: 'Fetch F0101',
        parameters: { name: 'F0101', operation: 'fetchSingle' },
      },
      {
        type: 'if',
        lineNumber: 3,
        title: 'Check Amt',
        parameters: {
          condition: { left: { dict: 'InputAmt' }, operation: '>', right: { value: '0' } },
          if: { statements: [] },
          else: { statements: [] },
        },
      },
      {
        type: 'while',
        lineNumber: 4,
        title: 'Loop Rows',
        parameters: {
          condition: { left: { dict: 'WhileLoop1' }, operation: '<', right: { value: '10' } },
          statements: [],
        },
      },
      {
        type: 'bsfn',
        lineNumber: 5,
        title: 'Call BSFN',
        parameters: { templateName: 'B4200310', name: 'BeginDoc' },
      },
      {
        type: 'error',
        lineNumber: 6,
        title: 'Emit Error',
        description: 'Invalid amount',
        parameters: { level: 'error' },
      },
    ],
    testSuite: overrides.testSuite ?? [],
  }
  return {
    name: 'LEX_Sample23',
    shortDesc: 'Six-statement LEX',
    description: 'Native lexDefinition fixture',
    studioVersion: '9.2.26.2',
    udoDependencies: [],
    lexDefinition: JSON.stringify(lexDef),
  }
}

function decodeLex(wire: Readonly<Record<string, unknown>>): Record<string, unknown> {
  return JSON.parse(String(wire['lexDefinition'])) as Record<string, unknown>
}

const DD_OPTIONS: readonly SelectOption[] = [
  { value: 'AEXP', label: 'Amount Extended Price' },
  { value: 'EV01', label: 'EnterpriseOne Event Point 01' },
  { value: 'MATH01', label: 'Math Numeric 01' },
  { value: 'CRCD', label: 'Currency Code' },
]

const mounted: Array<{ root: ReturnType<typeof createRoot>; container: HTMLElement }> = []

function mount(node: RemixNode): { container: HTMLElement; flush: () => void } {
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  root.render(node)
  root.flush()
  mounted.push({ root, container })
  return { container, flush: () => root.flush() }
}

afterEach(() => {
  for (const { root, container } of mounted.splice(0)) {
    root.dispose()
    container.remove()
  }
  document.body.replaceChildren()
})

function findButton(container: ParentNode, text: string): HTMLButtonElement | undefined {
  return Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find(
    (b) => b.getAttribute('aria-label') === text || b.textContent?.trim() === text,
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

function setInputValue(input: HTMLInputElement, value: string): void {
  input.value = value
  input.dispatchEvent(new Event('input', { bubbles: true }))
}

function setSelectValue(select: HTMLSelectElement, value: string): void {
  select.value = value
  select.dispatchEvent(new Event('change', { bubbles: true }))
}

function pickLookupOption(
  container: HTMLElement,
  labelText: string,
  optionSnippet: string,
  flush: () => void,
): void {
  const combo = findControlByLabel<HTMLInputElement>(container, labelText)
  expect(combo).toBeDefined()
  combo!.dispatchEvent(new Event('focus', { bubbles: true }))
  flush()
  const optBtn = Array.from(container.querySelectorAll<HTMLButtonElement>('[role="option"]')).find(
    (el) => (el.textContent ?? '').includes(optionSnippet),
  )
  expect(optBtn).toBeDefined()
  optBtn!.click()
  flush()
}

function assertNoCodecCountersVisible(container: HTMLElement): void {
  const text = container.textContent ?? ''
  expect(text).not.toContain('maxControlId')
  expect(text).not.toContain('maxStructId')
  expect(text).not.toContain('maxVarId')
  expect(text).not.toContain('specVersion')
}

function assertAllLexJsonKeyPatches(patches: readonly WirePatch[]): void {
  expect(patches.length).toBeGreaterThan(0)
  for (const patch of patches) {
    expect('path' in patch).toBe(true)
    if ('path' in patch) {
      expect(patch.path[0]).toEqual({ jsonKey: 'lexDefinition' })
    }
  }
}

interface StructureHarnessProps {
  readonly initial: Record<string, unknown>
  readonly readOnly?: boolean | undefined
  readonly onPatches?:
    | ((patches: readonly WirePatch[], next: Record<string, unknown>) => void)
    | undefined
}

function StructureHarness(handle: Handle<StructureHarnessProps>) {
  let snapshot = handle.props.initial
  return () => {
    const p = handle.props
    return renderLexStructureTab({
      rawSnapshot: snapshot,
      readOnly: p.readOnly,
      dataDictionaryOptions: DD_OPTIONS,
      onPatchWire: (patches) => {
        snapshot = applyWirePatches(snapshot, patches)
        p.onPatches?.(patches, snapshot)
        requestRender(handle)
      },
    })
  }
}

interface VariablesHarnessProps {
  readonly initial: Record<string, unknown>
  readonly readOnly?: boolean | undefined
  readonly onPatches?:
    | ((patches: readonly WirePatch[], next: Record<string, unknown>) => void)
    | undefined
}

function VariablesHarness(handle: Handle<VariablesHarnessProps>) {
  let snapshot = handle.props.initial
  return () => {
    const p = handle.props
    return renderLexVariablesTab({
      rawSnapshot: snapshot,
      readOnly: p.readOnly,
      dataDictionaryOptions: DD_OPTIONS,
      onPatchWire: (patches) => {
        snapshot = applyWirePatches(snapshot, patches)
        p.onPatches?.(patches, snapshot)
        requestRender(handle)
      },
    })
  }
}

describe('op1-b7b-1-lex-tabs-views: Logic Extension 4-tab bar, Inputs/Outputs, Variables, and Tests views', () => {
  it('AT1: renders 4 labelled tabs with non-zero badges only and Valid / Has errors StatusBadge from Sample 23', () => {
    const onTabChange = vi.fn<(next: LexTabId) => void>()
    const validView = readLexDefinitionModel(makeSample23Wire())

    const { container } = mount(
      renderLexTabHeader({
        view: validView,
        activeTab: 'logic',
        onTabChange,
        idPrefix: 'sample23',
      }),
    )

    const tablist = container.querySelector('[role="tablist"]')
    expect(tablist).not.toBeNull()

    const tabs = Array.from(container.querySelectorAll<HTMLButtonElement>('[role="tab"]'))
    expect(tabs).toHaveLength(4)

    const tabData = tabs.map((tab) => {
      const spans = Array.from(tab.querySelectorAll('span')).map((s) => s.textContent?.trim() ?? '')
      return {
        label: spans[0],
        badge: spans[1],
        selected: tab.getAttribute('aria-selected'),
        controls: tab.getAttribute('aria-controls'),
      }
    })
    expect(tabData).toEqual([
      {
        label: 'Inputs and outputs',
        badge: '2',
        selected: 'false',
        controls: 'sample23-panel-structure',
      },
      {
        label: 'Variables',
        badge: undefined,
        selected: 'false',
        controls: 'sample23-panel-variables',
      },
      {
        label: 'Logic',
        badge: '6',
        selected: 'true',
        controls: 'sample23-panel-logic',
      },
      {
        label: 'Tests',
        badge: undefined,
        selected: 'false',
        controls: 'sample23-panel-tests',
      },
    ])

    // StatusBadge displays Valid when isValid is true
    expect(container.textContent).toContain('Valid')
    expect(container.textContent).not.toContain('Has errors')
    assertNoCodecCountersVisible(container)

    // Clicking an inactive tab invokes onTabChange
    tabs[0]!.click()
    expect(onTabChange).toHaveBeenCalledWith('structure')

    // Non-zero Variables and Tests counts display badges, and invalid lexDefinition shows Has errors
    const populatedInvalidView = readLexDefinitionModel(
      makeSample23Wire({
        isValid: false,
        variables: [
          { id: 1, name: 'V1', dataType: 'String' },
          { id: 2, name: 'V2', dataType: 'Numeric' },
        ],
        testSuite: [{ name: 'Smoke', inputs: {}, expected: {} }],
      }),
    )
    const invalidMount = mount(
      renderLexTabHeader({ view: populatedInvalidView, activeTab: 'structure', onTabChange }),
    )
    const popBadges = Array.from(
      invalidMount.container.querySelectorAll<HTMLButtonElement>('[role="tab"]'),
    ).map((t) => Array.from(t.querySelectorAll('span'))[1]?.textContent?.trim())
    expect(popBadges).toEqual(['2', '2', '6', '1'])
    expect(invalidMount.container.textContent).toContain('Has errors')
    expect(invalidMount.container.textContent).not.toContain('Valid')
    expect(
      invalidMount.container.querySelector('[role="tab"]')?.getAttribute('aria-controls'),
    ).toBe('lex-editor-panel-structure')
    assertNoCodecCountersVisible(invalidMount.container)
  })

  it('AT2: adds, edits (name, dataType, ioType In/Out/Both, required, array), indents nested rows, and removes structure rows via surgical lexDefinition patches without exposing maxStructId or id', () => {
    const emitted: WirePatch[][] = []
    let latest = makeSample23Wire({
      structure: [
        {
          id: 1,
          name: 'Field_1',
          dataType: 'CustomType',
          ioType: 'IN',
          dict: 'AEXP',
          required: true,
        },
        {
          id: 2,
          name: 'OrderLines',
          dataType: 'Object',
          ioType: 'OUT',
          isArray: true,
          structure: [{ id: 3, name: 'LineNumber', dataType: 'Numeric', ioType: 'OUT' }],
        },
      ],
    })

    const { container, flush } = mount(
      <StructureHarness
        initial={latest}
        onPatches={(patches, next) => {
          emitted.push([...patches])
          latest = next
        }}
      />,
    )

    // Initial rows render with plain direction labels and nested 16px indentation, never maxStructId or id
    expect(container.textContent).toContain('Field_1')
    expect(container.textContent).toContain('OrderLines')
    expect(container.textContent).toContain('Array · 1 field')
    expect(container.textContent).toContain('LineNumber')
    expect(container.textContent).toContain('Required')
    const nestedRow = container.querySelector<HTMLElement>('[data-lex-depth="1"]')
    expect(nestedRow).not.toBeNull()
    expect(nestedRow!.style.paddingInlineStart).toBe('16px')
    assertNoCodecCountersVisible(container)
    expect(findControlByLabel(container, 'ID')).toBeUndefined()
    expect(findControlByLabel(container, 'id')).toBeUndefined()

    // Add a new structure row (skips existing Field_1 -> allocates Field_2)
    const addBtn = findButton(container, 'Add input or output')
    expect(addBtn).toBeDefined()
    addBtn!.click()
    flush()

    assertAllLexJsonKeyPatches(emitted.at(-1)!)
    expect(decodeLex(latest)['maxStructId']).toBe(4)
    expect((decodeLex(latest)['structure'] as Record<string, unknown>[])[2]?.['name']).toBe(
      'Field_2',
    )

    // Edit newly opened row: name, data dictionary lookup, dataType, ioType (Both), required, array
    const nameInput = findControlByLabel<HTMLInputElement>(container, 'Name')
    expect(nameInput).toBeDefined()
    setInputValue(nameInput!, 'CurrencyCode')
    flush()
    assertAllLexJsonKeyPatches(emitted.at(-1)!)

    pickLookupOption(container, 'Data dictionary', 'CRCD', flush)
    assertAllLexJsonKeyPatches(emitted.at(-1)!)

    const typeSelect = findControlByLabel<HTMLSelectElement>(container, 'Data type')
    expect(typeSelect).toBeDefined()
    setSelectValue(typeSelect!, 'Date')
    flush()
    assertAllLexJsonKeyPatches(emitted.at(-1)!)

    const bothBtn = findButton(container, 'Both')
    expect(bothBtn).toBeDefined()
    bothBtn!.click()
    flush()
    assertAllLexJsonKeyPatches(emitted.at(-1)!)

    const reqSwitch = findControlByLabel<HTMLButtonElement>(container, 'Required')
    expect(reqSwitch).toBeDefined()
    reqSwitch!.click()
    flush()
    assertAllLexJsonKeyPatches(emitted.at(-1)!)

    const arrSwitch = findControlByLabel<HTMLButtonElement>(container, 'Array')
    expect(arrSwitch).toBeDefined()
    arrSwitch!.click()
    flush()
    assertAllLexJsonKeyPatches(emitted.at(-1)!)

    // Add a nested child under the newly marked Array row
    const addNestedBtn = findButton(container, 'Add field to CurrencyCode')
    expect(addNestedBtn).toBeDefined()
    addNestedBtn!.click()
    flush()
    assertAllLexJsonKeyPatches(emitted.at(-1)!)

    const updatedStruct = decodeLex(latest)['structure'] as Record<string, unknown>[]
    expect(updatedStruct[2]).toMatchObject({
      id: 4,
      name: 'CurrencyCode',
      dict: 'CRCD',
      dataType: 'Date',
      ioType: 'BOTH',
      required: true,
      isArray: true,
    })
    expect((updatedStruct[2]?.['structure'] as Record<string, unknown>[])?.[0]?.['id']).toBe(5)
    expect(decodeLex(latest)['maxStructId']).toBe(5)

    // Removing an earlier row shifts the expanded row index without losing the open editor
    const removeButtons = Array.from(
      container.querySelectorAll<HTMLButtonElement>('button[aria-label="Remove input or output"]'),
    )
    expect(removeButtons.length).toBe(5)
    removeButtons[0]!.click()
    flush()
    assertAllLexJsonKeyPatches(emitted.at(-1)!)
    expect((decodeLex(latest)['structure'] as unknown[]).length).toBe(2)

    // Remove the nested child row cleanly
    const removeAfter = Array.from(
      container.querySelectorAll<HTMLButtonElement>('button[aria-label="Remove input or output"]'),
    )
    removeAfter.at(-1)!.click()
    flush()
    assertAllLexJsonKeyPatches(emitted.at(-1)!)
    const structAfterChildRemove = decodeLex(latest)['structure'] as Record<string, unknown>[]
    expect(structAfterChildRemove[1]?.['structure']).toEqual([])
    expect(decodeLex(latest)['maxStructId']).toBe(5)
    assertNoCodecCountersVisible(container)
  })

  it('AT3: adds, edits, and removes variables via surgical lexDefinition patches without exposing maxVarId', () => {
    const emitted: WirePatch[][] = []
    let latest = makeSample23Wire({
      variables: [{ id: 1, name: 'Var_1', dataType: 'Numeric', dict: 'MATH01', defaultValue: '0' }],
    })

    const { container, flush } = mount(
      <VariablesHarness
        initial={latest}
        onPatches={(patches, next) => {
          emitted.push([...patches])
          latest = next
        }}
      />,
    )

    expect(container.textContent).toContain('Var_1')
    expect(container.textContent).toContain('MATH01')
    expect(container.textContent).toContain('Default 0')
    assertNoCodecCountersVisible(container)

    // Add a variable (skips Var_1 -> allocates Var_2)
    const addBtn = findButton(container, 'Add variable')
    expect(addBtn).toBeDefined()
    addBtn!.click()
    flush()

    assertAllLexJsonKeyPatches(emitted.at(-1)!)
    expect(decodeLex(latest)['maxVarId']).toBe(2)
    expect((decodeLex(latest)['variables'] as Record<string, unknown>[])[1]?.['name']).toBe('Var_2')

    // Edit newly opened variable: name, data dictionary, dataType, defaultValue, array
    const nameInput = findControlByLabel<HTMLInputElement>(container, 'Name')
    expect(nameInput).toBeDefined()
    setInputValue(nameInput!, 'TotalAmount')
    flush()
    assertAllLexJsonKeyPatches(emitted.at(-1)!)

    pickLookupOption(container, 'Data dictionary', 'AEXP', flush)
    assertAllLexJsonKeyPatches(emitted.at(-1)!)

    const typeSelect = findControlByLabel<HTMLSelectElement>(container, 'Data type')
    expect(typeSelect).toBeDefined()
    setSelectValue(typeSelect!, 'Numeric')
    flush()
    assertAllLexJsonKeyPatches(emitted.at(-1)!)

    const defaultInput = findControlByLabel<HTMLInputElement>(container, 'Default value')
    expect(defaultInput).toBeDefined()
    setInputValue(defaultInput!, '100')
    flush()
    assertAllLexJsonKeyPatches(emitted.at(-1)!)

    const arrSwitch = findControlByLabel<HTMLButtonElement>(container, 'Array')
    expect(arrSwitch).toBeDefined()
    arrSwitch!.click()
    flush()
    assertAllLexJsonKeyPatches(emitted.at(-1)!)

    const varsAfterEdit = decodeLex(latest)['variables'] as Record<string, unknown>[]
    expect(varsAfterEdit[1]).toMatchObject({
      id: 2,
      name: 'TotalAmount',
      dict: 'AEXP',
      dataType: 'Numeric',
      defaultValue: '100',
      isArray: true,
    })

    // Remove the added variable
    const removeButtons = Array.from(
      container.querySelectorAll<HTMLButtonElement>('button[aria-label="Remove variable"]'),
    )
    expect(removeButtons).toHaveLength(2)
    removeButtons[1]!.click()
    flush()

    assertAllLexJsonKeyPatches(emitted.at(-1)!)
    expect((decodeLex(latest)['variables'] as unknown[]).length).toBe(1)
    expect(decodeLex(latest)['maxVarId']).toBe(2)
    assertNoCodecCountersVisible(container)
  })

  it('AT4: renders saved testSuite[] cases with inputs and expected values strictly read-only with no edit or delete buttons', () => {
    const view = readLexDefinitionModel(
      makeSample23Wire({
        testSuite: [
          {
            name: 'Valid Credit Limit',
            description: 'Checks standard customer approval',
            inputs: { InputAmt: 250, CurrencyCode: 'USD', Meta: { region: 'NA' }, Empty: null },
            expected: { OutStatus: '0', Approved: true },
          },
          {
            name: 'Zero Amount',
            inputs: { InputAmt: 0 },
            expected: {},
          },
        ],
      }),
    )

    const { container } = mount(renderLexTestsTab({ view, idPrefix: 'sample23' }))

    expect(container.querySelector('#sample23-panel-tests')).not.toBeNull()
    expect(container.textContent).toContain(
      "Edit this in Oracle's Orchestrator Studio. Rondo saves it back unchanged.",
    )
    expect(container.textContent).not.toMatch(/arrives in a later release/i)
    expect(container.textContent).toContain('Valid Credit Limit')
    expect(container.textContent).toContain('Checks standard customer approval')
    expect(container.textContent).toContain('InputAmt')
    expect(container.textContent).toContain('250')
    expect(container.textContent).toContain('CurrencyCode')
    expect(container.textContent).toContain('USD')
    expect(container.textContent).toContain('{"region":"NA"}')
    expect(container.textContent).toContain('OutStatus')
    expect(container.textContent).toContain('Approved')
    expect(container.textContent).toContain('Zero Amount')
    expect(container.textContent).toContain('None')

    // Strictly read-only: zero buttons, inputs, selects, or textareas
    expect(container.querySelectorAll('button, input, select, textarea')).toHaveLength(0)
    assertNoCodecCountersVisible(container)

    // Empty testSuite shows plain empty state with zero buttons
    const emptyView = readLexDefinitionModel(makeSample23Wire({ testSuite: [] }))
    const emptyMount = mount(renderLexTestsTab({ view: emptyView }))
    expect(emptyMount.container.textContent).toContain('No saved tests yet')
    expect(emptyMount.container.querySelectorAll('button, input, select, textarea')).toHaveLength(0)
  })

  it('enforces readOnly mode, empty states, and honest parse-error banners across tabs', () => {
    const emptyWire = makeSample23Wire({ structure: [], variables: [] })
    const emptyStruct = mount(<StructureHarness initial={emptyWire} />)
    expect(emptyStruct.container.textContent).toContain('No inputs or outputs yet')
    const emptyVars = mount(<VariablesHarness initial={emptyWire} />)
    expect(emptyVars.container.textContent).toContain('No variables yet')

    const wire = makeSample23Wire({
      variables: [{ id: 1, name: 'Counter', dataType: 'Numeric', defaultValue: '0' }],
    })
    const structMount = mount(<StructureHarness initial={wire} readOnly />)
    expect(findButton(structMount.container, 'Add input or output')).toBeUndefined()
    expect(
      structMount.container.querySelectorAll('button[aria-label="Remove input or output"]'),
    ).toHaveLength(0)
    findButtonContaining(structMount.container, 'InputAmt')!.click()
    structMount.flush()
    expect(findControlByLabel<HTMLInputElement>(structMount.container, 'Name')?.disabled).toBe(true)

    const varMount = mount(<VariablesHarness initial={wire} readOnly />)
    expect(findButton(varMount.container, 'Add variable')).toBeUndefined()
    expect(
      varMount.container.querySelectorAll('button[aria-label="Remove variable"]'),
    ).toHaveLength(0)
    findButtonContaining(varMount.container, 'Counter')!.click()
    varMount.flush()
    expect(findControlByLabel<HTMLInputElement>(varMount.container, 'Name')?.disabled).toBe(true)

    const brokenWire = { name: 'LEX_Broken', lexDefinition: '{broken' }
    const brokenMount = mount(<StructureHarness initial={brokenWire} />)
    expect(brokenMount.container.textContent).toContain("Couldn't read this logic extension")
    expect(findButton(brokenMount.container, 'Add input or output')).toBeUndefined()
  })
})
