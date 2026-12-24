// @vitest-environment happy-dom
import { createRoot, type Handle, type RemixNode } from 'remix/component'
import { afterEach, describe, expect, it, vi } from 'vite-plus/test'

import { requestRender, type SelectOptionGroup } from '@tamesystems/rondo-ui'

import type { ScriptRuntimeAvailability } from './component-editor-primitives.tsx'
import { applyWirePatches, diffWireTrees, readWirePath, type WirePatch } from './graph-ir.ts'
import { RuleEditor, type RuleEditorProps } from './rule-editor.tsx'
import { planRuleModeSwitch, readRuleEditorModel } from './rule-editor-model.ts'

// happy-dom cannot parse `@layer` rules inserted by Remix `css()`.
CSSStyleSheet.prototype.insertRule = () => 0

function sample15Snapshot(): Record<string, unknown> {
  return {
    name: 'RULE_CreditCheck',
    omwObjectName: 'RULE_15JDE',
    shortDesc: 'Check credit limit',
    productCode: '42',
    matchType: 'MATCH_ALL',
    scriptLanguage: 'groovy',
    studioVersion: '9.2.26.2',
    vendorCustomTag: 'keep-me',
    conditions: [
      {
        operator: '>',
        type: 'Numeric',
        value1: { value: 'OrderAmount' },
        value2: { literalValue: true, type: 'Numeric', value: '10000' },
      },
    ],
  }
}

function scriptRuleSnapshot(): Record<string, unknown> {
  return {
    name: 'RULE_ScriptCheck',
    omwObjectName: 'RULE_SCRIPT1',
    customGroovy: true,
    scriptLanguage: 'groovy',
    groovyMethod: 'return true',
    attributesToSet: [{ name: 'in1', input: 'Var1', defaultValue: { value: '0' } }],
  }
}

function assertNoShadowKeys(doc: Readonly<Record<string, unknown>>): void {
  expect(Object.hasOwn(doc, 'scriptBody'), 'unexpected shadow scriptBody key').toBe(false)
  expect(Object.hasOwn(doc, 'groovy'), 'unexpected shadow groovy key').toBe(false)
  const conditions = doc['conditions']
  if (Array.isArray(conditions)) {
    for (const [idx, item] of conditions.entries()) {
      if (item !== null && typeof item === 'object' && !Array.isArray(item)) {
        const rec = item as Record<string, unknown>
        expect(Object.hasOwn(rec, 'left'), `unexpected flat left on conditions[${idx}]`).toBe(false)
        expect(Object.hasOwn(rec, 'right'), `unexpected flat right on conditions[${idx}]`).toBe(
          false,
        )
        expect(Object.hasOwn(rec, 'literal'), `unexpected flat literal on conditions[${idx}]`).toBe(
          false,
        )
      }
    }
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

function fieldHintFor(container: ParentNode, control: HTMLElement): string {
  const described = control.getAttribute('aria-describedby') ?? ''
  return described
    .split(/\s+/)
    .filter(Boolean)
    .map((id) => container.querySelector(`#${CSS.escape(id)}`)?.textContent?.trim() ?? '')
    .join(' ')
}

function setInputValue(input: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  input.value = value
  input.dispatchEvent(new Event('input', { bubbles: true }))
}

function setDateValue(input: HTMLInputElement, value: string): void {
  input.value = value
  input.dispatchEvent(new Event('change', { bubbles: true }))
}

function setSelectValue(select: HTMLSelectElement, value: string): void {
  select.value = value
  select.dispatchEvent(new Event('change', { bubbles: true }))
}

interface HarnessProps {
  readonly initial: Record<string, unknown>
  readonly readOnly?: boolean | undefined
  readonly canReserve?: boolean | undefined
  readonly onReserve?: (() => void) | undefined
  readonly scriptRuntimeAvailability?: ScriptRuntimeAvailability | undefined
  readonly valueOptions?: readonly SelectOptionGroup[] | undefined
  readonly onPatches?:
    | ((patches: readonly WirePatch[], nextSnapshot: Record<string, unknown>) => void)
    | undefined
}

function RuleHarness(handle: Handle<HarnessProps>) {
  let snapshot = handle.props.initial
  return () => {
    const p = handle.props
    const props: RuleEditorProps = {
      rawSnapshot: snapshot,
      readOnly: p.readOnly,
      canReserve: p.canReserve,
      onReserve: p.onReserve,
      scriptRuntimeAvailability: p.scriptRuntimeAvailability,
      valueOptions: p.valueOptions,
      onPatchWire: (patches) => {
        snapshot = applyWirePatches(snapshot, patches)
        p.onPatches?.(patches, snapshot)
        requestRender(handle)
      },
    }
    return <RuleEditor {...props} />
  }
}

describe('op1-b3b-rule-editor', () => {
  it('AT1: renders Sample 15 Conditions mode, Match all, sentence + Numeric summary, disabled Compare as/Operator with Kept as saved hint, and surgical value1/value2 WirePatches with zero flat left/right writes', async () => {
    const emitted: Array<{ patches: readonly WirePatch[]; next: Record<string, unknown> }> = []
    const { container, settle } = mount(
      <RuleHarness
        initial={sample15Snapshot()}
        onPatches={(patches, next) => emitted.push({ patches, next })}
      />,
    )

    // Band 3 Mode SegmentedControl shows Conditions selected
    const modeBand = container.querySelector<HTMLElement>('[data-editor-band="mode"]')
    expect(modeBand).not.toBeNull()
    const conditionsBtn = findButton(modeBand!, 'Conditions')
    const scriptBtn = findButton(modeBand!, 'Script')
    expect(conditionsBtn?.getAttribute('aria-pressed')).toBe('true')
    expect(scriptBtn?.getAttribute('aria-pressed')).toBe('false')

    // Match all is selected
    const matchAllBtn = findButton(container, 'Match all')
    const matchAnyBtn = findButton(container, 'Match any')
    expect(matchAllBtn?.getAttribute('aria-pressed')).toBe('true')
    expect(matchAnyBtn?.getAttribute('aria-pressed')).toBe('false')

    // Row 1 summary reads "OrderAmount > 10000" with compare type Numeric
    const row1Btn = findButtonContaining(container, 'OrderAmount > 10000')
    expect(row1Btn).toBeDefined()
    expect(row1Btn!.textContent).toContain('Numeric')

    // Expand row 1
    row1Btn!.click()
    await settle()

    // Compare as and Operator are disabled with Kept as saved hint
    const compareAs = findControlByLabel<HTMLSelectElement>(container, 'Compare as')
    const operator = findControlByLabel<HTMLSelectElement>(container, 'Operator')
    expect(compareAs).toBeDefined()
    expect(operator).toBeDefined()
    expect(compareAs!.disabled).toBe(true)
    expect(operator!.disabled).toBe(true)
    expect(compareAs!.value).toBe('Numeric')
    expect(operator!.value).toBe('>')
    expect(fieldHintFor(container, compareAs!)).toContain(
      "Can't be changed in Rondo. Saved to JD Edwards as it is.",
    )
    expect(fieldHintFor(container, operator!)).toContain(
      "Can't be changed in Rondo. Saved to JD Edwards as it is.",
    )

    // Edit First value -> surgical conditions[0].value1.value patch
    const firstValue = findControlByLabel<HTMLInputElement>(container, 'First value')
    expect(firstValue?.value).toBe('OrderAmount')
    setInputValue(firstValue!, 'CreditTotal')
    await settle()

    const afterV1 = emitted.at(-1)!
    expect(afterV1.patches).toEqual([
      { op: 'set', path: ['conditions', 0, 'value1', 'value'], value: 'CreditTotal' },
    ])
    assertNoShadowKeys(afterV1.next)

    // Edit Second value (Numeric -> number input) -> surgical conditions[0].value2.value patch
    const secondValueNum = findControlByLabel<HTMLInputElement>(container, 'Second value')
    expect(secondValueNum?.type).toBe('number')
    expect(secondValueNum?.value).toBe('10000')
    setInputValue(secondValueNum!, '25000')
    await settle()

    const afterV2 = emitted.at(-1)!
    expect(afterV2.patches).toEqual([
      { op: 'set', path: ['conditions', 0, 'value2', 'value'], value: '25000' },
    ])
    assertNoShadowKeys(afterV2.next)

    // Toggle Second value is -> Another value -> surgical conditions[0].value2.literalValue patch
    const secondValueGroup = container.querySelector<HTMLElement>('[aria-label="Second value is"]')
    expect(secondValueGroup).not.toBeNull()
    expect(findButton(secondValueGroup!, 'A fixed value')?.getAttribute('aria-pressed')).toBe(
      'true',
    )
    const anotherBtn = findButton(secondValueGroup!, 'Another value')!
    anotherBtn.click()
    await settle()

    const afterLit = emitted.at(-1)!
    expect(afterLit.patches).toEqual([
      { op: 'set', path: ['conditions', 0, 'value2', 'literalValue'], value: false },
    ])
    expect(findButton(secondValueGroup!, 'Another value')?.getAttribute('aria-pressed')).toBe(
      'true',
    )
    assertNoShadowKeys(afterLit.next)

    // Unverified operator and type remained untouched
    expect(readWirePath(afterLit.next, ['conditions', 0, 'operator']).value).toBe('>')
    expect(readWirePath(afterLit.next, ['conditions', 0, 'type']).value).toBe('Numeric')

    // Switch Match all -> Match any
    findButton(container, 'Match any')!.click()
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      { op: 'set', path: ['matchType'], value: 'MATCH_ANY' },
    ])
  })

  it('AT2: switching Sample 15 from Conditions to Script opens Switch to Script? ModalDialog; Keep Conditions emits 0 patches and Switch to Script emits the mode-switch WirePatch[]', async () => {
    const initial = sample15Snapshot()
    const expectedPlan = planRuleModeSwitch(initial, 'script')
    const onPatches = vi.fn()
    const { container, settle } = mount(<RuleHarness initial={initial} onPatches={onPatches} />)

    // Click Script in Mode SegmentedControl
    const modeBand = container.querySelector<HTMLElement>('[data-editor-band="mode"]')!
    findButton(modeBand, 'Script')!.click()
    await settle()

    // Confirmation ModalDialog opens with exact title, summary, and buttons
    const dialog = container.querySelector<HTMLDialogElement>('dialog')
    expect(dialog).not.toBeNull()
    expect(dialog!.textContent).toContain('Switch to Script?')
    expect(dialog!.textContent).toContain('The 1 saved condition will be removed')
    const keepBtn = findButton(dialog!, 'Keep Conditions')
    const confirmBtn = findButton(dialog!, 'Switch to Script')
    expect(keepBtn).toBeDefined()
    expect(confirmBtn).toBeDefined()

    // Clicking Keep Conditions closes modal and emits zero patches
    keepBtn!.click()
    await settle()
    expect(container.querySelector('dialog')).toBeNull()
    expect(onPatches).not.toHaveBeenCalled()
    expect(findButton(modeBand, 'Conditions')?.getAttribute('aria-pressed')).toBe('true')

    // Click Script again and confirm Switch to Script
    findButton(modeBand, 'Script')!.click()
    await settle()
    const dialog2 = container.querySelector<HTMLDialogElement>('dialog')!
    findButton(dialog2, 'Switch to Script')!.click()
    await settle()

    expect(container.querySelector('dialog')).toBeNull()
    expect(onPatches).toHaveBeenCalledTimes(1)
    const [patches, nextSnapshot] = onPatches.mock.calls[0] as [
      readonly WirePatch[],
      Record<string, unknown>,
    ]
    expect(patches).toEqual(expectedPlan.patches)
    expect(readRuleEditorModel(nextSnapshot).mode).toBe('script')
    expect(readRuleEditorModel(nextSnapshot).conditions).toEqual([])
    assertNoShadowKeys(nextSnapshot)
  })

  it('AT3: renders Script mode runtime warning banner in Band 1, Language SelectField patching scriptLanguage, GroovyCodeEditor patching groovyMethod (never scriptBody), and Inputs row list on attributesToSet[]', async () => {
    const emitted: Array<{ patches: readonly WirePatch[]; next: Record<string, unknown> }> = []
    const { container, settle } = mount(
      <RuleHarness
        initial={scriptRuleSnapshot()}
        scriptRuntimeAvailability={{ status: 'known', installed: ['jython'] }}
        onPatches={(patches, next) => emitted.push({ patches, next })}
      />,
    )

    // Band 1 shows shared runtime warning banner
    const noticesBand = container.querySelector<HTMLElement>('[data-editor-band="notices"]')
    expect(noticesBand).not.toBeNull()
    expect(noticesBand!.textContent).toContain('Groovy is not installed on this server')
    expect(noticesBand!.textContent).toContain('Jython')

    // Language SelectField shows availability and patches scriptLanguage
    const langSelect = findControlByLabel<HTMLSelectElement>(container, 'Language')
    expect(langSelect).toBeDefined()
    expect(langSelect!.value).toBe('groovy')
    const optionTexts = Array.from(langSelect!.options).map((o) => o.textContent ?? '')
    expect(optionTexts.some((t) => t.includes('Groovy (not installed on this server)'))).toBe(true)
    expect(optionTexts.some((t) => t.trim() === 'Jython')).toBe(true)

    setSelectValue(langSelect!, 'jython')
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      { op: 'set', path: ['scriptLanguage'], value: 'jython' },
    ])
    // Once switched to installed Jython, warning banner disappears
    expect(container.textContent).not.toContain('Groovy is not installed on this server')
    assertNoShadowKeys(emitted.at(-1)!.next)

    // GroovyCodeEditor switches to Edit and patches groovyMethod (never scriptBody)
    findButton(container, 'Edit')!.click()
    await settle()
    const codeArea = container.querySelector<HTMLTextAreaElement>('textarea')
    expect(codeArea).not.toBeNull()
    expect(codeArea!.value).toBe('return true')
    setInputValue(codeArea!, 'return in1 > 0')
    await settle()

    const afterCode = emitted.at(-1)!
    expect(afterCode.patches).toEqual([
      { op: 'set', path: ['groovyMethod'], value: 'return in1 > 0' },
    ])
    assertNoShadowKeys(afterCode.next)

    // Inputs row list adds, edits, and removes attributesToSet[]
    const existingInputRow = findButtonContaining(container, 'in1')
    expect(existingInputRow).toBeDefined()
    existingInputRow!.click()
    await settle()

    const nameField = findControlByLabel<HTMLInputElement>(container, 'Name')!
    const inputField = findControlByLabel<HTMLInputElement>(container, 'Input')!
    const defaultField = findControlByLabel<HTMLInputElement>(container, 'Default value')!
    expect(nameField.value).toBe('in1')
    expect(inputField.value).toBe('Var1')
    expect(defaultField.value).toBe('0')

    setInputValue(nameField, 'amount')
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      { op: 'set', path: ['attributesToSet', 0, 'name'], value: 'amount' },
    ])

    setInputValue(inputField, 'OrderAmount')
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      { op: 'set', path: ['attributesToSet', 0, 'input'], value: 'OrderAmount' },
    ])

    setInputValue(defaultField, '100')
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      { op: 'set', path: ['attributesToSet', 0, 'defaultValue', 'value'], value: '100' },
    ])

    // Add a second script input
    findButton(container, 'Add input')!.click()
    await settle()
    expect(readRuleEditorModel(emitted.at(-1)!.next).scriptInputs).toHaveLength(2)

    // Remove the first script input
    const removeButtons = Array.from(
      container.querySelectorAll<HTMLButtonElement>('button[aria-label="Remove input"]'),
    )
    expect(removeButtons).toHaveLength(2)
    removeButtons[0]!.click()
    await settle()
    expect(readRuleEditorModel(emitted.at(-1)!.next).scriptInputs).toHaveLength(1)
    assertNoShadowKeys(emitted.at(-1)!.next)
  })

  it('AT4: renders empty Rule in Conditions mode with exact empty guidance and working Add condition button', async () => {
    const emitted: Array<{ patches: readonly WirePatch[]; next: Record<string, unknown> }> = []
    const { container, settle } = mount(
      <RuleHarness
        initial={{ name: 'RULE_Empty', matchType: 'MATCH_ALL', conditions: [] }}
        onPatches={(patches, next) => emitted.push({ patches, next })}
      />,
    )

    expect(container.textContent).toContain(
      'No conditions yet. A rule with no conditions is always true',
    )
    const addBtn = findButton(container, 'Add condition')
    expect(addBtn).toBeDefined()

    // Clicking Add condition inserts a native condition row and opens it
    addBtn!.click()
    await settle()

    expect(emitted).toHaveLength(1)
    const inserted = emitted[0]!.next
    expect(readRuleEditorModel(inserted).conditions).toHaveLength(1)
    assertNoShadowKeys(inserted)
    expect(container.textContent).not.toContain(
      'No conditions yet. A rule with no conditions is always true',
    )

    // Empty mode switch without conditions does NOT require confirmation
    const { container: c2, settle: s2 } = mount(
      <RuleHarness
        initial={{ name: 'RULE_Empty2', matchType: 'MATCH_ALL', conditions: [] }}
        onPatches={(patches, next) => emitted.push({ patches, next })}
      />,
    )
    findButton(c2.querySelector('[data-editor-band="mode"]')!, 'Script')!.click()
    await s2()
    expect(c2.querySelector('dialog')).toBeNull()
    expect(readRuleEditorModel(emitted.at(-1)!.next).mode).toBe('script')
  })

  it('AT5: covers typed Second value controls (Text, Date, Boolean, Value picker with missing source), condition reorder/remove, Script->Conditions confirmation, readOnly reserve banner, and Kept as saved', async () => {
    const emitted: Array<{ patches: readonly WirePatch[]; next: Record<string, unknown> }> = []
    const typedRule: Record<string, unknown> = {
      name: 'RULE_Typed',
      matchType: 'MATCH_ALL',
      vendorExtraFlag: true,
      conditions: [
        {
          operator: '==',
          type: 'String',
          value1: { value: 'Status' },
          value2: { literalValue: true, type: 'String', value: 'OPEN' },
        },
        {
          operator: '>=',
          type: 'Date',
          value1: { value: 'OrderDate' },
          value2: { literalValue: true, type: 'Date', value: '04/15/2026' },
        },
        {
          operator: '==',
          type: 'Boolean',
          value1: { value: 'IsApproved' },
          value2: { literalValue: true, type: 'Boolean', value: 'True' },
        },
        {
          operator: '==',
          type: 'String',
          value1: { value: 'DeletedVar' },
          value2: { literalValue: false, value: 'LimitAmount' },
        },
      ],
    }
    const valueOptions: readonly SelectOptionGroup[] = [
      {
        label: 'Inputs',
        options: [
          { value: 'Status', label: 'Status (String)' },
          { value: 'OrderDate', label: 'OrderDate (Date)' },
          { value: 'IsApproved', label: 'IsApproved (Boolean)' },
        ],
      },
      {
        label: 'Variables',
        options: [{ value: 'LimitAmount', label: 'LimitAmount (Numeric)' }],
      },
    ]

    const { container, settle } = mount(
      <RuleHarness
        initial={typedRule}
        valueOptions={valueOptions}
        onPatches={(patches, next) => emitted.push({ patches, next })}
      />,
    )

    // Band 5 Kept as saved surfaces unmodeled vendor key
    expect(
      container.querySelector(
        '[aria-label="Can\'t be changed in Rondo. Saved to JD Edwards as it is."]',
      ),
    ).not.toBeNull()

    // Row 1 (String): TextField
    findButtonContaining(container, 'Status == OPEN')!.click()
    await settle()
    const strInput = findControlByLabel<HTMLInputElement>(container, 'Second value')!
    expect(strInput.type).toBe('text')
    setInputValue(strInput, 'CLOSED')
    await settle()
    expect(diffWireTrees(typedRule, emitted.at(-1)!.next).map((d) => d.path)).toEqual([
      'conditions[0].value2.value',
    ])

    // Row 2 (Date): DateField
    findButtonContaining(container, 'OrderDate >= 04/15/2026')!.click()
    await settle()
    const dateInput = findControlByLabel<HTMLInputElement>(container, 'Second value')!
    expect(dateInput.type).toBe('date')
    expect(dateInput.value).toBe('2026-04-15')
    setDateValue(dateInput, '2026-05-20')
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      { op: 'set', path: ['conditions', 1, 'value2', 'value'], value: '05/20/2026' },
    ])

    // Row 3 (Boolean): SegmentedControl True / False
    findButtonContaining(container, 'IsApproved == True')!.click()
    await settle()
    const boolGroup = container.querySelector<HTMLElement>('[aria-label="Second value"]')!
    expect(findButton(boolGroup, 'True')?.getAttribute('aria-pressed')).toBe('true')
    findButton(boolGroup, 'False')!.click()
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      { op: 'set', path: ['conditions', 2, 'value2', 'value'], value: 'False' },
    ])

    // Row 4 (Missing source in First value + Another value grouped value picker)
    findButtonContaining(container, 'DeletedVar == LimitAmount')!.click()
    await settle()
    expect(container.textContent).toContain('Missing source')
    const v1Select = findControlByLabel<HTMLSelectElement>(container, 'First value')!
    expect(v1Select.tagName).toBe('SELECT')
    expect(v1Select.options[0]?.textContent).toContain('DeletedVar (missing)')
    setSelectValue(v1Select, 'Status')
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      { op: 'set', path: ['conditions', 3, 'value1', 'value'], value: 'Status' },
    ])

    const v2Select = findControlByLabel<HTMLSelectElement>(container, 'Second value')!
    expect(v2Select.tagName).toBe('SELECT')
    expect(v2Select.value).toBe('LimitAmount')

    // Move condition up and remove condition
    const moveUpBtns = Array.from(
      container.querySelectorAll<HTMLButtonElement>('button[aria-label="Move up"]'),
    )
    moveUpBtns[1]!.click()
    await settle()
    expect(readRuleEditorModel(emitted.at(-1)!.next).conditions[0]?.value1).toBe('OrderDate')

    const removeCondBtns = Array.from(
      container.querySelectorAll<HTMLButtonElement>('button[aria-label="Remove condition"]'),
    )
    removeCondBtns[0]!.click()
    await settle()
    expect(readRuleEditorModel(emitted.at(-1)!.next).conditions).toHaveLength(3)

    // Script -> Conditions confirmation dialog
    const onScriptSwitch = vi.fn()
    const { container: sc, settle: ss } = mount(
      <RuleHarness initial={scriptRuleSnapshot()} onPatches={onScriptSwitch} />,
    )
    findButton(sc.querySelector('[data-editor-band="mode"]')!, 'Conditions')!.click()
    await ss()
    const sDialog = sc.querySelector<HTMLDialogElement>('dialog')!
    expect(sDialog.textContent).toContain('Switch to Conditions?')
    expect(sDialog.textContent).toContain('The saved script and 1 script input will be removed')
    findButton(sDialog, 'Switch to Conditions')!.click()
    await ss()
    expect(onScriptSwitch).toHaveBeenCalledTimes(1)
    expect(readRuleEditorModel(onScriptSwitch.mock.calls[0]![1]).mode).toBe('conditions')

    // Read-only mode: Reserve banner in Band 1, no Add/Remove buttons
    const onReserve = vi.fn()
    const { container: rc } = mount(
      <RuleHarness initial={sample15Snapshot()} readOnly canReserve onReserve={onReserve} />,
    )
    expect(rc.textContent).toContain('Reserve this component to make changes')
    findButton(rc, 'Reserve')!.click()
    expect(onReserve).toHaveBeenCalledTimes(1)
    expect(findButton(rc, 'Add condition')).toBeUndefined()
    expect(rc.querySelector('button[aria-label="Remove condition"]')).toBeNull()
  })
})
