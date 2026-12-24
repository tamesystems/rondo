// @vitest-environment happy-dom
import { createRoot, type Handle, type RemixNode } from 'remix/component'
import { afterEach, describe, expect, it, vi } from 'vite-plus/test'

import { requestRender, type SelectOptionGroup } from '@tamesystems/rondo-ui'

import { applyWirePatches, type WirePatch } from './graph-ir.ts'
import {
  LEX_STATEMENT_PALETTE,
  patchLexInsertStatement,
  readLexDefinitionModel,
  type LexNativeStatementType,
  type LexOutlineStatementView,
} from './lex-editor-model.ts'
import {
  lexStatementPathKey,
  renderLexOutlineMaster,
  renderLexStatementDetail,
  renderLexStatementPalette,
} from './lex-outline-detail.tsx'

// happy-dom cannot parse `@layer` rules inserted by Remix `css()`.
CSSStyleSheet.prototype.insertRule = () => 0

const UNSUPPORTED_WORKFLOW = {
  type: 'workflow',
  lineNumber: 7,
  title: 'Start WF',
  parameters: { processName: 'WF_APPROVAL', version: '1', opaque: { keep: [1, true, null] } },
}

function makeSample23Wire(
  extraStatements: readonly Record<string, unknown>[] = [],
): Record<string, unknown> {
  const lexDef = {
    isValid: true,
    specVersion: '2',
    maxControlId: 10,
    maxStructId: 2,
    maxVarId: 2,
    name: 'LEX_Sample23',
    structure: [
      { id: 1, name: 'InputAmt', dataType: 'Numeric', ioType: 'IN', dict: 'AEXP', required: true },
      { id: 2, name: 'OutStatus', dataType: 'String', ioType: 'OUT', dict: 'EV01' },
    ],
    variables: [
      { id: 1, name: 'WhileLoop1', dataType: 'Numeric', dict: 'MATH01', defaultValue: '0' },
      { id: 2, name: 'TempNote', dataType: 'String', dict: 'DL01' },
    ],
    statements: [
      {
        type: 'assign',
        lineNumber: 1,
        title: 'Init',
        description: 'Initialize status',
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
      ...extraStatements,
    ],
    testSuite: [],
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

function makeNestedIfWire(): Record<string, unknown> {
  const lexDef = {
    isValid: true,
    specVersion: '2',
    maxControlId: 6,
    maxStructId: 1,
    maxVarId: 1,
    name: 'LEX_NestedIf',
    structure: [{ id: 1, name: 'Status', dataType: 'String', ioType: 'IN', dict: 'EV01' }],
    variables: [{ id: 1, name: 'Result', dataType: 'String', dict: 'DL01' }],
    statements: [
      {
        type: 'if',
        lineNumber: 1,
        title: 'Route by status',
        parameters: {
          condition: { left: { dict: 'Status' }, operation: '=', right: { value: 'A' } },
          if: {
            statements: [
              {
                type: 'assign',
                lineNumber: 2,
                title: 'Approve',
                parameters: { target: { dict: 'Result' }, source: { value: 'Approved' } },
              },
            ],
          },
          elseif: [
            {
              condition: { left: { dict: 'Status' }, operation: '=', right: { value: 'H' } },
              statements: [
                {
                  type: 'assign',
                  lineNumber: 3,
                  title: 'Hold',
                  parameters: { target: { dict: 'Result' }, source: { value: 'On hold' } },
                },
              ],
            },
          ],
          else: {
            statements: [
              {
                type: 'error',
                lineNumber: 4,
                title: 'Reject',
                description: 'Unknown status',
                parameters: { level: 'warning' },
              },
            ],
          },
        },
      },
    ],
    testSuite: [],
  }
  return { name: 'LEX_NestedIf', lexDefinition: JSON.stringify(lexDef) }
}

function decodeLex(wire: Readonly<Record<string, unknown>>): Record<string, unknown> {
  return JSON.parse(String(wire['lexDefinition'])) as Record<string, unknown>
}

function flattenStatements(
  list: readonly LexOutlineStatementView[],
): readonly LexOutlineStatementView[] {
  return list.flatMap((s) => [s, ...s.branches.flatMap((b) => flattenStatements(b.statements))])
}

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

function assertAllLexJsonKeyPatches(patches: readonly WirePatch[]): void {
  expect(patches.length).toBeGreaterThan(0)
  for (const patch of patches) {
    expect('path' in patch).toBe(true)
    if ('path' in patch) {
      expect(patch.path[0]).toEqual({ jsonKey: 'lexDefinition' })
    }
  }
}

function assertNoCodecCountersVisible(container: HTMLElement): void {
  const text = container.textContent ?? ''
  expect(text).not.toContain('maxControlId')
  expect(text).not.toContain('maxStructId')
  expect(text).not.toContain('maxVarId')
  expect(text).not.toContain('specVersion')
}

interface MasterDetailHarnessProps {
  readonly initial: Record<string, unknown>
  readonly readOnly?: boolean | undefined
  readonly valueOptions?: readonly SelectOptionGroup[] | undefined
  readonly onPatches?:
    | ((patches: readonly WirePatch[], next: Record<string, unknown>) => void)
    | undefined
}

function MasterDetailHarness(handle: Handle<MasterDetailHarnessProps>) {
  let snapshot = handle.props.initial
  let selectedKey: string | undefined
  return () => {
    const p = handle.props
    const view = readLexDefinitionModel(snapshot)
    const flat = flattenStatements(view.statements)
    const selected = flat.find((s) => lexStatementPathKey(s) === selectedKey) ?? flat[0]
    const activeKey = selected ? lexStatementPathKey(selected) : undefined
    const onPatchWire = (patches: readonly WirePatch[]) => {
      snapshot = applyWirePatches(snapshot, patches)
      p.onPatches?.(patches, snapshot)
      requestRender(handle)
    }
    return (
      <div>
        <div data-test-master="">
          {renderLexOutlineMaster({
            rawSnapshot: snapshot,
            view,
            selectedPathKey: activeKey,
            onSelectStatement: (stmt) => {
              selectedKey = lexStatementPathKey(stmt)
              requestRender(handle)
            },
            readOnly: p.readOnly,
            onPatchWire,
          })}
        </div>
        <div data-test-detail="">
          {renderLexStatementDetail({
            rawSnapshot: snapshot,
            statement: selected,
            readOnly: p.readOnly,
            valueOptions: p.valueOptions,
            onPatchWire,
          })}
        </div>
      </div>
    )
  }
}

function sendRowKey(master: HTMLElement, snippet: string, init: KeyboardEventInit): void {
  const btn = findButtonContaining(master, snippet)!
  btn.focus()
  btn.dispatchEvent(new KeyboardEvent('keydown', { ...init, bubbles: true }))
}

describe('op1-b7b-2-lex-outline-detail: Logic Extension 14-type statement palette and Master/Detail views', () => {
  it('AT1: renders Sample 23 top-level outline rows with sequential line numbers, edits assign Label/Description/rows via lexDefinition patches, and shows workflow read-only with zero edit controls', () => {
    const emitted: WirePatch[][] = []
    let latest = makeSample23Wire([UNSUPPORTED_WORKFLOW])
    const origWorkflowJson = JSON.stringify(UNSUPPORTED_WORKFLOW)

    const { container, flush } = mount(
      <MasterDetailHarness
        initial={latest}
        onPatches={(patches, next) => {
          emitted.push([...patches])
          latest = next
        }}
      />,
    )

    const master = container.querySelector<HTMLElement>('[data-test-master]')!
    const detail = container.querySelector<HTMLElement>('[data-test-detail]')!

    const rows = Array.from(master.querySelectorAll<HTMLElement>('[data-lex-stmt-row]'))
    expect(rows).toHaveLength(7)
    expect(rows.map((r) => r.getAttribute('data-lex-stmt-line'))).toEqual([
      '1',
      '2',
      '3',
      '4',
      '5',
      '6',
      '7',
    ])
    expect(master.textContent).toContain('Set EV01 to "0"')
    expect(master.textContent).toContain('Read from F0101')
    expect(master.textContent).toContain('If InputAmt is greater than "0"')
    expect(master.textContent).toContain('Repeat while WhileLoop1 is less than "10"')
    expect(master.textContent).toContain('Call B4200310.BeginDoc')
    expect(master.textContent).toContain('Error: Invalid amount')
    expect(master.textContent).toContain('Workflow: Start WF')
    assertNoCodecCountersVisible(container)

    // Assign row is selected initially: Label, Description, and {target} ← {source} row list
    const labelInput = findControlByLabel<HTMLInputElement>(detail, 'Label')
    const descInput = findControlByLabel<HTMLInputElement>(detail, 'Description')
    expect(labelInput?.value).toBe('Init')
    expect(descInput?.value).toBe('Initialize status')
    expect(detail.textContent).toContain('EV01 ← "0"')

    setInputValue(labelInput!, 'Initialize EV01')
    flush()
    assertAllLexJsonKeyPatches(emitted.at(-1)!)
    setInputValue(descInput!, 'Sets initial status')
    flush()
    assertAllLexJsonKeyPatches(emitted.at(-1)!)

    // Expand the first assignment row and edit target & source, then add a second assignment
    findButtonContaining(detail, 'EV01 ← "0"')!.click()
    flush()
    const targetInput = findControlByLabel<HTMLInputElement>(detail, 'Target')
    const sourceInput = findControlByLabel<HTMLInputElement>(detail, 'Source')
    expect(targetInput?.value).toBe('EV01')
    expect(sourceInput?.value).toBe('"0"')
    setInputValue(sourceInput!, '"1"')
    flush()
    assertAllLexJsonKeyPatches(emitted.at(-1)!)

    const addAssignBtn = findButton(detail, 'Add assignment')
    expect(addAssignBtn).toBeDefined()
    addAssignBtn!.click()
    flush()
    assertAllLexJsonKeyPatches(emitted.at(-1)!)
    const targetInput2 = findControlByLabel<HTMLInputElement>(detail, 'Target')
    const sourceInput2 = findControlByLabel<HTMLInputElement>(detail, 'Source')
    setInputValue(targetInput2!, 'WhileLoop1')
    flush()
    setInputValue(sourceInput2!, 'InputAmt')
    flush()
    assertAllLexJsonKeyPatches(emitted.at(-1)!)

    const stmtsAfterEdit = decodeLex(latest)['statements'] as Record<string, unknown>[]
    expect(stmtsAfterEdit[0]?.['title']).toBe('Initialize EV01')
    expect(stmtsAfterEdit[0]?.['description']).toBe('Sets initial status')
    expect(detail.textContent).toContain('EV01 ← "1"')
    expect(detail.textContent).toContain('WhileLoop1 ← InputAmt')
    expect(JSON.stringify(stmtsAfterEdit[6])).toBe(origWorkflowJson)

    // Select unsupported workflow statement -> read-only notice with ZERO edit controls
    findButtonContaining(master, 'Workflow: Start WF')!.click()
    flush()
    expect(detail.textContent).toContain(
      "Edit this in Oracle's Orchestrator Studio. Rondo saves it back unchanged.",
    )
    expect(detail.textContent).not.toMatch(/arrives in a later release/i)
    expect(detail.querySelectorAll('button, input, select, textarea')).toHaveLength(0)
    assertNoCodecCountersVisible(container)
  })

  it('AT2: filters all 14 LEX_STATEMENT_PALETTE entries live by keyword (work, tab, bsfn) and activates onInsert emitting patchLexInsertStatement', () => {
    let wire = makeSample23Wire()
    const insertedTypes: LexNativeStatementType[] = []
    const emitted: WirePatch[][] = []
    const onClose = vi.fn()

    const { container, flush } = mount(
      renderLexStatementPalette({
        id: 'at2',
        onInsert: (nativeType) => {
          insertedTypes.push(nativeType)
          const patches = patchLexInsertStatement(wire, nativeType)
          emitted.push(patches)
          wire = applyWirePatches(wire, patches)
        },
        onClose,
      }),
    )

    // Initially renders all 14 palette entries
    const allOptions = container.querySelectorAll('[role="option"]')
    expect(allOptions).toHaveLength(LEX_STATEMENT_PALETTE.length)
    expect(allOptions).toHaveLength(14)

    const search = container.querySelector<HTMLInputElement>('input[type="search"]')
    expect(search).not.toBeNull()

    // Filter by "work" -> matches Workflow
    setInputValue(search!, 'work')
    flush()
    const workOptions = Array.from(container.querySelectorAll<HTMLElement>('[role="option"]'))
    expect(workOptions.length).toBeGreaterThanOrEqual(1)
    expect(workOptions.some((el) => (el.textContent ?? '').includes('Workflow'))).toBe(true)
    expect(workOptions.some((el) => (el.textContent ?? '').includes('Assignment'))).toBe(false)

    // Filter by "tab" -> matches Table I/O
    setInputValue(search!, 'tab')
    flush()
    const tabOptions = Array.from(container.querySelectorAll<HTMLElement>('[role="option"]'))
    expect(tabOptions.some((el) => (el.textContent ?? '').includes('Table I/O'))).toBe(true)
    expect(tabOptions.some((el) => (el.textContent ?? '').includes('Workflow'))).toBe(false)

    // Filter by "bsfn" -> matches Business function; activating invokes onInsert('bsfn')
    setInputValue(search!, 'bsfn')
    flush()
    const bsfnOptions = Array.from(container.querySelectorAll<HTMLButtonElement>('[role="option"]'))
    expect(bsfnOptions).toHaveLength(1)
    expect(bsfnOptions[0]!.textContent).toContain('Business function')

    bsfnOptions[0]!.click()
    flush()
    expect(insertedTypes).toEqual(['bsfn'])
    assertAllLexJsonKeyPatches(emitted.at(-1)!)
    const stmts = decodeLex(wire)['statements'] as Record<string, unknown>[]
    expect(stmts).toHaveLength(7)
    expect(stmts[6]?.['type']).toBe('bsfn')

    // Escape calls onClose
    search!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    expect(onClose).toHaveBeenCalledTimes(1)

    // Master "Add statement" opens palette and inserts after selected row via onPatchWire
    const masterPatches: WirePatch[][] = []
    let masterWire = makeSample23Wire()
    const masterMount = mount(
      <MasterDetailHarness
        initial={masterWire}
        onPatches={(patches, next) => {
          masterPatches.push([...patches])
          masterWire = next
        }}
      />,
    )
    const addBtn = findButton(masterMount.container, 'Add statement')
    expect(addBtn).toBeDefined()
    addBtn!.click()
    masterMount.flush()
    const palSearch = masterMount.container.querySelector<HTMLInputElement>('input[type="search"]')
    expect(palSearch).not.toBeNull()
    setInputValue(palSearch!, 'return')
    masterMount.flush()
    const retOpt = masterMount.container.querySelector<HTMLButtonElement>('[role="option"]')
    expect(retOpt?.textContent).toContain('Return')
    retOpt!.click()
    masterMount.flush()
    assertAllLexJsonKeyPatches(masterPatches.at(-1)!)
    const afterMasterIns = decodeLex(masterWire)['statements'] as Record<string, unknown>[]
    expect(afterMasterIns).toHaveLength(7)
    expect(afterMasterIns[1]?.['type']).toBe('return')
  })

  it('AT3: reorders focused statement rows with Alt+ArrowUp/Alt+ArrowDown and indents/outdents with Tab/Shift+Tab via onPatchWire', () => {
    const emitted: WirePatch[][] = []
    let latest = makeSample23Wire()

    const { container, flush } = mount(
      <MasterDetailHarness
        initial={latest}
        onPatches={(patches, next) => {
          emitted.push([...patches])
          latest = next
        }}
      />,
    )

    const master = container.querySelector<HTMLElement>('[data-test-master]')!

    // Alt+ArrowUp on row 2 (tableIO) moves it to index 0
    sendRowKey(master, 'Read from F0101', { key: 'ArrowUp', altKey: true })
    flush()
    expect(emitted.at(-1)![0]!.op).toBe('move')
    expect((decodeLex(latest)['statements'] as Record<string, unknown>[])[0]!['type']).toBe(
      'tableIO',
    )

    // Alt+ArrowDown on row 1 (now tableIO) moves it back to index 1
    sendRowKey(master, 'Read from F0101', { key: 'ArrowDown', altKey: true })
    flush()
    expect(emitted.at(-1)![0]!.op).toBe('move')
    expect((decodeLex(latest)['statements'] as Record<string, unknown>[])[1]!['type']).toBe(
      'tableIO',
    )

    // Tab on row 5 (bsfn, immediately after row 4 while) indents it into while's loop body
    sendRowKey(master, 'Call B4200310.BeginDoc', { key: 'Tab' })
    flush()
    expect(emitted.at(-1)!.some((p) => p.op === 'transfer')).toBe(true)
    const indentedView = readLexDefinitionModel(latest)
    expect(indentedView.statements).toHaveLength(5)
    expect(indentedView.statements[3]!.branches[0]!.statements[0]!.nativeType).toBe('bsfn')

    // Shift+Tab on the indented bsfn row outdents it back to top-level index 4
    sendRowKey(master, 'Call B4200310.BeginDoc', { key: 'Tab', shiftKey: true })
    flush()
    expect(emitted.at(-1)!.some((p) => p.op === 'transfer')).toBe(true)
    const outdentedView = readLexDefinitionModel(latest)
    expect(outdentedView.statements).toHaveLength(6)
    expect(outdentedView.statements[4]!.nativeType).toBe('bsfn')
  })

  it('AT4: renders nested If / Otherwise if / Otherwise branch groups with 16px child indentation and collapses to {n} statements', () => {
    const wire = makeNestedIfWire()
    const { container, flush } = mount(<MasterDetailHarness initial={wire} />)
    const master = container.querySelector<HTMLElement>('[data-test-master]')!

    // Labelled branch groups render under the parent If statement
    expect(master.textContent).toContain('If Status equals "A"')
    expect(master.textContent).toContain('Otherwise if')
    expect(master.textContent).toContain('Otherwise')
    expect(master.querySelector('[data-lex-branch="if"]')).not.toBeNull()
    expect(master.querySelector('[data-lex-branch="elseif-0"]')).not.toBeNull()
    expect(master.querySelector('[data-lex-branch="else"]')).not.toBeNull()

    // Child statements indent 16px under their parent
    const nestedRows = Array.from(master.querySelectorAll<HTMLElement>('[data-lex-depth="1"]'))
    expect(nestedRows).toHaveLength(3)
    for (const row of nestedRows) {
      expect(row.style.paddingInlineStart).toBe('16px')
    }
    expect(master.textContent).toContain('Set Result to "Approved"')
    expect(master.textContent).toContain('Set Result to "On hold"')
    expect(master.textContent).toContain('Warn Unknown status')

    // Collapsing parent hides child rows and shows "3 statements"
    const collapseBtn = findButton(master, 'Collapse block')
    expect(collapseBtn).toBeDefined()
    expect(collapseBtn!.getAttribute('aria-expanded')).toBe('true')
    collapseBtn!.click()
    flush()

    expect(master.querySelectorAll('[data-lex-depth="1"]')).toHaveLength(0)
    expect(master.textContent).toContain('3 statements')
    expect(master.textContent).not.toContain('Set Result to "Approved"')

    // Re-expanding restores the nested branch rows
    const expandBtn = findButton(master, 'Expand block')
    expect(expandBtn).toBeDefined()
    expect(expandBtn!.getAttribute('aria-expanded')).toBe('false')
    expandBtn!.click()
    flush()
    expect(master.querySelectorAll('[data-lex-depth="1"]')).toHaveLength(3)
  })

  it('supports statement-specific detail editors (tableIO, if, while, bsfn, arrayFunction, error) and readOnly enforcement', () => {
    let latest = makeSample23Wire([
      {
        type: 'arrayFunction',
        lineNumber: 7,
        title: 'Push item',
        parameters: { name: 'Items', action: 'append', value: 'InputAmt' },
      },
    ])
    const valueOptions: readonly SelectOptionGroup[] = [
      {
        label: 'Inputs',
        options: [{ value: 'InputAmt', label: 'InputAmt (Numeric)' }],
      },
      {
        label: 'Variables',
        options: [{ value: 'EV01', label: 'EV01 (String)' }],
      },
    ]

    const { container, flush } = mount(
      <MasterDetailHarness
        initial={latest}
        valueOptions={valueOptions}
        onPatches={(_patches, next) => {
          latest = next
        }}
      />,
    )
    const master = container.querySelector<HTMLElement>('[data-test-master]')!
    const detail = container.querySelector<HTMLElement>('[data-test-detail]')!

    // Edit Table I/O statement body
    findButtonContaining(master, 'Read from F0101')!.click()
    flush()
    const opSel = findControlByLabel<HTMLSelectElement>(detail, 'Operation')
    const tblInput = findControlByLabel<HTMLInputElement>(detail, 'Table')
    expect(opSel?.value).toBe('fetchSingle')
    expect(tblInput?.value).toBe('F0101')
    setSelectValue(opSel!, 'select')
    flush()
    setInputValue(tblInput!, 'F0116')
    flush()
    expect(readLexDefinitionModel(latest).statements[1]?.summary).toBe('Read from F0116')

    // Edit Business function statement body
    findButtonContaining(master, 'Call B4200310.BeginDoc')!.click()
    flush()
    const objInput = findControlByLabel<HTMLInputElement>(detail, 'Business function object')
    const fnInput = findControlByLabel<HTMLInputElement>(detail, 'Function name')
    setInputValue(objInput!, 'B4200311')
    flush()
    setInputValue(fnInput!, 'EndDoc')
    flush()
    expect(readLexDefinitionModel(latest).statements[4]?.summary).toBe('Call B4200311.EndDoc')

    // Edit Array function statement body
    findButtonContaining(master, 'Append to Items')!.click()
    flush()
    const actSel = findControlByLabel<HTMLSelectElement>(detail, 'Action')
    setSelectValue(actSel!, 'clear')
    flush()
    expect(readLexDefinitionModel(latest).statements[6]?.summary).toBe('Clear Items')

    // Edit Error statement body
    findButtonContaining(master, 'Error: Invalid amount')!.click()
    flush()
    const sevSel = findControlByLabel<HTMLSelectElement>(detail, 'Severity')!
    setSelectValue(sevSel, 'warning')
    flush()
    expect(readLexDefinitionModel(latest).statements[5]!.summary).toBe('Warn Invalid amount')

    // Edit If condition body
    findButtonContaining(master, 'If InputAmt is greater than "0"')!.click()
    flush()
    const condInput = findControlByLabel<HTMLInputElement>(detail, 'Condition')!
    setInputValue(condInput, 'InputAmt > 100')
    flush()
    expect(readLexDefinitionModel(latest).statements[2]!.summary).toBe('If InputAmt > 100')

    // Value picker Select renders on assign when valueOptions are provided
    findButtonContaining(master, 'Set EV01 to "0"')!.click()
    flush()
    findButtonContaining(detail, 'EV01 ← "0"')!.click()
    flush()
    const tgtSelect = findControlByLabel<HTMLSelectElement>(detail, 'Target')!
    expect(tgtSelect.tagName).toBe('SELECT')
    setSelectValue(tgtSelect, 'InputAmt')
    flush()
    expect(readLexDefinitionModel(latest).statements[0]!.assignmentRows[0]!.target).toBe('InputAmt')

    // Empty outline, parse-error banner, and empty detail prompt
    const emptyWire = { name: 'LEX_Empty', lexDefinition: JSON.stringify({ statements: [] }) }
    const emptyMount = mount(<MasterDetailHarness initial={emptyWire} />)
    expect(emptyMount.container.textContent).toContain('No statements yet')
    expect(emptyMount.container.textContent).toContain('Select a statement to view or edit')

    const brokenMount = mount(
      <MasterDetailHarness initial={{ name: 'LEX_Broken', lexDefinition: '{broken' }} />,
    )
    expect(brokenMount.container.textContent).toContain("Couldn't read this logic extension")
    expect(findButton(brokenMount.container, 'Add statement')).toBeUndefined()

    // Read-only disables inputs and omits Add statement / row actions
    const roMount = mount(<MasterDetailHarness initial={latest} readOnly />)
    expect(findButton(roMount.container, 'Add statement')).toBeUndefined()
    expect(
      roMount.container.querySelectorAll('button[aria-label="Remove statement"]'),
    ).toHaveLength(0)
    expect(findControlByLabel<HTMLInputElement>(roMount.container, 'Label')!.disabled).toBe(true)
  })
})
