// @vitest-environment happy-dom
import { createRoot, type Handle, type RemixNode } from 'remix/component'
import { afterEach, describe, expect, it, vi } from 'vite-plus/test'

import { requestRender, type SelectOptionGroup } from '@tamesystems/rondo-ui'

import type { ScriptRuntimeAvailability } from './component-editor-primitives.tsx'
import {
  CustomRequestEditor,
  type CustomBsfnLookupState,
  type CustomBsfnOption,
  type CustomRequestEditorProps,
} from './custom-request-editor.tsx'
import { planCustomModeSwitch, readCustomRequestModel } from './custom-request-model.ts'
import { applyWirePatches, diffWireTrees, readWirePath, type WirePatch } from './graph-ir.ts'

// happy-dom cannot parse `@layer` rules inserted by Remix `css()`.
CSSStyleSheet.prototype.insertRule = () => 0

function nativeGroovyFixture(): Record<string, unknown> {
  return {
    name: 'SREQ_Groovy',
    omwObjectName: 'SREQ_40JDE',
    shortDesc: 'Normalize barcode in Groovy',
    vendorUnknownFlag: 'keep-me',
    serviceRequestSteps: [
      {
        type: 'customServiceRequest',
        scriptLanguage: 'groovy',
        groovyMethod: 'return [ok: true]',
        csvHasHeaders: true,
        attributesToSet: [
          { name: 'in1', input: 'Var1', defaultValue: { value: '0' } },
          { name: 'in2', input: 'Var2', defaultValue: 'plain-default' },
        ],
        outputs: [{ headerColumn: 'OK_COL', output: 'ok', variableName: 'OkFlag' }],
        isAsynch: false,
      },
    ],
  }
}

function nativeBsfnFixture(): Record<string, unknown> {
  return {
    name: 'SREQ_Bsfn',
    omwObjectName: 'SREQ_42JDE',
    shortDesc: 'Call Sales Order Begin Doc',
    serviceRequestSteps: [
      {
        type: 'customServiceRequest',
        objectName: 'B4200310',
        functionName: 'F4211FSBeginDoc',
        dataStructureName: 'D4200310A',
        bsfnInputs: [
          { controlID: '1', defaultValue: '', input: 'Co', name: 'szCo', type: 'S' },
          {
            controlID: '2',
            defaultValue: { value: '100' },
            input: 'Amt',
            name: 'mnAmt',
            type: 'N',
          },
        ],
        bsfnReturnControls: [{ controlID: '3', title: 'Job', type: 'N', variable: 'JobNo' }],
        isAsynch: false,
      },
    ],
  }
}

function assertNoRootScriptShadowKeys(doc: Readonly<Record<string, unknown>>): void {
  expect(Object.hasOwn(doc, 'scriptBody'), 'unexpected root scriptBody').toBe(false)
  expect(Object.hasOwn(doc, 'scriptType'), 'unexpected root scriptType').toBe(false)
  expect(Object.hasOwn(doc, 'groovyMethod'), 'unexpected root groovyMethod').toBe(false)
  expect(Object.hasOwn(doc, 'groovy'), 'unexpected root groovy').toBe(false)
  expect(Object.hasOwn(doc, 'objectName'), 'unexpected root objectName').toBe(false)
  expect(Object.hasOwn(doc, 'className'), 'unexpected root className').toBe(false)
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

interface HarnessProps {
  readonly initial: Record<string, unknown>
  readonly readOnly?: boolean | undefined
  readonly canReserve?: boolean | undefined
  readonly onReserve?: (() => void) | undefined
  readonly environment?: string | undefined
  readonly offline?: boolean | undefined
  readonly scriptRuntimeAvailability?: ScriptRuntimeAvailability | undefined
  readonly valueOptions?: readonly SelectOptionGroup[] | undefined
  readonly bsfnOptions?: readonly CustomBsfnOption[] | undefined
  readonly onSearchBusinessFunctions?:
    | ((query: string) => Promise<readonly CustomBsfnOption[]>)
    | undefined
  readonly onLoadBsfnParameters?:
    | ((objectName: string, functionName: string) => Promise<void>)
    | undefined
  readonly bsfnLookupState?: CustomBsfnLookupState | undefined
  readonly onPatches?:
    | ((patches: readonly WirePatch[], nextSnapshot: Record<string, unknown>) => void)
    | undefined
}

function CustomHarness(handle: Handle<HarnessProps>) {
  let snapshot = handle.props.initial
  return () => {
    const p = handle.props
    const props: CustomRequestEditorProps = {
      rawSnapshot: snapshot,
      readOnly: p.readOnly,
      canReserve: p.canReserve,
      onReserve: p.onReserve,
      environment: p.environment,
      offline: p.offline,
      scriptRuntimeAvailability: p.scriptRuntimeAvailability,
      valueOptions: p.valueOptions,
      bsfnOptions: p.bsfnOptions,
      onSearchBusinessFunctions: p.onSearchBusinessFunctions,
      onLoadBsfnParameters: p.onLoadBsfnParameters,
      bsfnLookupState: p.bsfnLookupState,
      onPatchWire: (patches) => {
        snapshot = applyWirePatches(snapshot, patches)
        p.onPatches?.(patches, snapshot)
        requestRender(handle)
      },
    }
    return <CustomRequestEditor {...props} />
  }
}

describe('op1-b5b-custom-editor', () => {
  it('AT1: renders Groovy runtime warning in Band 1, Language availability labels, GroovyCodeEditor patching serviceRequestSteps[0].groovyMethod, Inputs/Outputs row lists, and More options csvHasHeaders', async () => {
    const emitted: Array<{ patches: readonly WirePatch[]; next: Record<string, unknown> }> = []
    const { container, settle } = mount(
      <CustomHarness
        initial={nativeGroovyFixture()}
        scriptRuntimeAvailability={{ status: 'known', installed: ['jython'] }}
        onPatches={(patches, next) => emitted.push({ patches, next })}
      />,
    )

    // Band 1 shows Groovy runtime warning banner
    const noticesBand = container.querySelector<HTMLElement>('[data-editor-band="notices"]')
    expect(noticesBand).not.toBeNull()
    expect(noticesBand!.textContent).toContain('Groovy is not installed on this server')
    expect(noticesBand!.textContent).toContain('Jython')

    // Band 2 Language SelectField labels Groovy as not installed and patches scriptLanguage
    const langSelect = findControlByLabel<HTMLSelectElement>(container, 'Language')
    expect(langSelect).toBeDefined()
    expect(langSelect!.value).toBe('groovy')
    const optionTexts = Array.from(langSelect!.options).map((o) => o.textContent ?? '')
    expect(optionTexts).toContain('Groovy (not installed on this server)')
    expect(optionTexts).toContain('JRuby (not installed on this server)')
    expect(optionTexts).toContain('Jython')

    setSelectValue(langSelect!, 'jython')
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      { op: 'set', path: ['serviceRequestSteps', 0, 'scriptLanguage'], value: 'jython' },
    ])
    expect(container.textContent).not.toContain('Groovy is not installed on this server')
    assertNoRootScriptShadowKeys(emitted.at(-1)!.next)

    // Band 3 Mode bar shows Script pressed
    const modeBand = container.querySelector<HTMLElement>('[data-editor-band="mode"]')
    expect(modeBand).not.toBeNull()
    expect(findButton(modeBand!, 'Script')?.getAttribute('aria-pressed')).toBe('true')
    expect(findButton(modeBand!, 'Business function')?.getAttribute('aria-pressed')).toBe('false')

    // GroovyCodeEditor edits emit serviceRequestSteps[0].groovyMethod (never root scriptBody)
    findButton(container, 'Edit')!.click()
    await settle()
    const codeArea = container.querySelector<HTMLTextAreaElement>('textarea')
    expect(codeArea).not.toBeNull()
    expect(codeArea!.value).toBe('return [ok: true]')
    setInputValue(codeArea!, 'return [ok: in1]')
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      { op: 'set', path: ['serviceRequestSteps', 0, 'groovyMethod'], value: 'return [ok: in1]' },
    ])
    assertNoRootScriptShadowKeys(emitted.at(-1)!.next)

    // Inputs row list (attributesToSet[]) edits, adds, and removes rows cleanly
    const in1Row = findButtonContaining(container, 'in1')
    expect(in1Row).toBeDefined()
    in1Row!.click()
    await settle()

    const nameField = findControlByLabel<HTMLInputElement>(container, 'Name')!
    const fromField = findControlByLabel<HTMLInputElement>(container, 'From')!
    const defField = findControlByLabel<HTMLInputElement>(container, 'Default value')!
    expect(nameField.value).toBe('in1')
    expect(fromField.value).toBe('Var1')
    expect(defField.value).toBe('0')

    setInputValue(nameField, 'barcode')
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      {
        op: 'set',
        path: ['serviceRequestSteps', 0, 'attributesToSet', 0, 'name'],
        value: 'barcode',
      },
    ])

    setInputValue(fromField, 'RawBarcode')
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      {
        op: 'set',
        path: ['serviceRequestSteps', 0, 'attributesToSet', 0, 'input'],
        value: 'RawBarcode',
      },
    ])

    setInputValue(defField, 'NONE')
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      {
        op: 'set',
        path: ['serviceRequestSteps', 0, 'attributesToSet', 0, 'defaultValue', 'value'],
        value: 'NONE',
      },
    ])

    findButton(container, 'Add input')!.click()
    await settle()
    expect(readCustomRequestModel(emitted.at(-1)!.next).attributesToSet).toHaveLength(3)

    const removeInBtns = Array.from(
      container.querySelectorAll<HTMLButtonElement>('button[aria-label="Remove input"]'),
    )
    expect(removeInBtns).toHaveLength(3)
    removeInBtns[1]!.click()
    await settle()
    expect(readCustomRequestModel(emitted.at(-1)!.next).attributesToSet).toHaveLength(2)

    // Outputs row list (outputs[]) edits, adds, and removes rows cleanly
    const outRow = findButtonContaining(container, 'ok')
    expect(outRow).toBeDefined()
    outRow!.click()
    await settle()

    const outField = findControlByLabel<HTMLInputElement>(container, 'Output')!
    const saveAsField = findControlByLabel<HTMLInputElement>(container, 'Save as')!
    const hdrField = findControlByLabel<HTMLInputElement>(container, 'Header column')!
    expect(outField.value).toBe('ok')
    expect(saveAsField.value).toBe('OkFlag')
    expect(hdrField.value).toBe('OK_COL')

    setInputValue(saveAsField, 'IsValid')
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      {
        op: 'set',
        path: ['serviceRequestSteps', 0, 'outputs', 0, 'variableName'],
        value: 'IsValid',
      },
    ])

    findButton(container, 'Add output')!.click()
    await settle()
    expect(readCustomRequestModel(emitted.at(-1)!.next).outputs).toHaveLength(2)

    const removeOutBtns = Array.from(
      container.querySelectorAll<HTMLButtonElement>('button[aria-label="Remove output"]'),
    )
    expect(removeOutBtns).toHaveLength(2)
    removeOutBtns[0]!.click()
    await settle()
    expect(readCustomRequestModel(emitted.at(-1)!.next).outputs).toHaveLength(1)

    // Band 5 More options starts collapsed with non-zero summary and toggles csvHasHeaders
    const moreBtn = findButtonContaining(container, 'More options')
    expect(moreBtn).toBeDefined()
    expect(moreBtn!.getAttribute('aria-expanded')).toBe('false')
    expect(moreBtn!.textContent).toContain('CSV has headers')
    moreBtn!.click()
    await settle()

    const csvSwitch = findControlByLabel<HTMLButtonElement>(
      container,
      'The input is a CSV with a header row',
    )
    expect(csvSwitch).toBeDefined()
    expect(csvSwitch!.getAttribute('aria-checked')).toBe('true')
    csvSwitch!.click()
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      { op: 'set', path: ['serviceRequestSteps', 0, 'csvHasHeaders'], value: false },
    ])
    assertNoRootScriptShadowKeys(emitted.at(-1)!.next)

    // Kept as saved surfaces unmodeled vendor key
    expect(
      container.querySelector(
        '[aria-label="Can\'t be changed in Rondo. Saved to JD Edwards as it is."]',
      ),
    ).not.toBeNull()
  })

  it('AT2: renders Business Function mode with read-only Data structure (D4200310A), Parameters, and Values to keep emitting surgical bsfnInputs[] and bsfnReturnControls[] patches', async () => {
    const emitted: Array<{ patches: readonly WirePatch[]; next: Record<string, unknown> }> = []
    const bsfnOptions: readonly CustomBsfnOption[] = [
      {
        objectName: 'B4200310',
        functionName: 'F4211FSBeginDoc',
        description: 'Sales Order Begin Doc',
        dataStructureName: 'D4200310A',
      },
      {
        objectName: 'B4200320',
        functionName: 'F4211FSEditLine',
        description: 'Sales Order Edit Line',
        dataStructureName: 'D4200320A',
      },
    ]
    const { container, settle } = mount(
      <CustomHarness
        initial={nativeBsfnFixture()}
        bsfnOptions={bsfnOptions}
        onPatches={(patches, next) => emitted.push({ patches, next })}
      />,
    )

    // Mode bar shows Business function active
    const modeBand = container.querySelector<HTMLElement>('[data-editor-band="mode"]')
    expect(modeBand).not.toBeNull()
    expect(findButton(modeBand!, 'Business function')?.getAttribute('aria-pressed')).toBe('true')
    expect(findButton(modeBand!, 'Script')?.getAttribute('aria-pressed')).toBe('false')

    // Target band shows Business function, Function, and read-only Data structure text (not an input)
    const targetBand = container.querySelector<HTMLElement>('[data-editor-band="target"]')
    expect(targetBand).not.toBeNull()
    const fnInput = findControlByLabel<HTMLInputElement>(targetBand!, 'Function')
    expect(fnInput?.value).toBe('F4211FSBeginDoc')

    const dsBlock = targetBand!.querySelector<HTMLElement>('[data-bsfn-data-structure]')
    expect(dsBlock).not.toBeNull()
    expect(dsBlock!.textContent).toContain('Data structure')
    expect(dsBlock!.textContent).toContain('D4200310A')
    expect(dsBlock!.querySelector('input, select, textarea')).toBeNull()

    // Parameters row list renders saved bsfnInputs[] and emits serviceRequestSteps[0].bsfnInputs[] patches
    const paramRow = findButtonContaining(container, 'szCo')
    expect(paramRow).toBeDefined()
    expect(paramRow!.textContent).toContain('Co')
    paramRow!.click()
    await settle()

    const fromField = findControlByLabel<HTMLInputElement>(container, 'From')!
    const defField = findControlByLabel<HTMLInputElement>(container, 'Default value')!
    expect(fromField.value).toBe('Co')
    expect(defField.value).toBe('')

    setInputValue(fromField, 'CompanyCode')
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      {
        op: 'set',
        path: ['serviceRequestSteps', 0, 'bsfnInputs', 0, 'input'],
        value: 'CompanyCode',
      },
    ])

    setInputValue(defField, '00001')
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      {
        op: 'set',
        path: ['serviceRequestSteps', 0, 'bsfnInputs', 0, 'defaultValue'],
        value: '00001',
      },
    ])

    // Add and remove parameter
    findButton(container, 'Add parameter')!.click()
    await settle()
    expect(readCustomRequestModel(emitted.at(-1)!.next).bsfnInputs).toHaveLength(3)

    const rmParamBtns = Array.from(
      container.querySelectorAll<HTMLButtonElement>('button[aria-label="Remove parameter"]'),
    )
    expect(rmParamBtns).toHaveLength(3)
    rmParamBtns[2]!.click()
    await settle()
    expect(readCustomRequestModel(emitted.at(-1)!.next).bsfnInputs).toHaveLength(2)

    // Values to keep row list renders saved bsfnReturnControls[] and emits serviceRequestSteps[0].bsfnReturnControls[] patches
    const retRow = findButtonContaining(container, 'Job')
    expect(retRow).toBeDefined()
    expect(retRow!.textContent).toContain('JobNo')
    retRow!.click()
    await settle()

    const varField = findControlByLabel<HTMLInputElement>(container, 'Variable name')!
    expect(varField.value).toBe('JobNo')
    setInputValue(varField, 'OrderJobNumber')
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      {
        op: 'set',
        path: ['serviceRequestSteps', 0, 'bsfnReturnControls', 0, 'variable'],
        value: 'OrderJobNumber',
      },
    ])

    findButton(container, 'Add value')!.click()
    await settle()
    expect(readCustomRequestModel(emitted.at(-1)!.next).bsfnReturnControls).toHaveLength(2)

    const rmValBtns = Array.from(
      container.querySelectorAll<HTMLButtonElement>('button[aria-label="Remove value"]'),
    )
    expect(rmValBtns).toHaveLength(2)
    rmValBtns[1]!.click()
    await settle()
    expect(readCustomRequestModel(emitted.at(-1)!.next).bsfnReturnControls).toHaveLength(1)

    // No raw BSFN jargon in visible copy
    expect(container.textContent).not.toMatch(/\bBSFN\b/i)
    assertNoRootScriptShadowKeys(emitted.at(-1)!.next)
  })

  it('AT3: switching a populated Groovy Custom Request to Business function opens confirmation ModalDialog; Keep Script emits 0 patches and Switch to Business function emits planned WirePatch[]', async () => {
    const initial = nativeGroovyFixture()
    const expectedPlan = planCustomModeSwitch(initial, 'business_function')
    const onPatches = vi.fn()
    const { container, settle } = mount(<CustomHarness initial={initial} onPatches={onPatches} />)

    const modeBand = container.querySelector<HTMLElement>('[data-editor-band="mode"]')!
    findButton(modeBand, 'Business function')!.click()
    await settle()

    const dialog = container.querySelector<HTMLDialogElement>('dialog')
    expect(dialog).not.toBeNull()
    expect(dialog!.textContent).toContain('Switch to Business function?')
    expect(dialog!.textContent).toContain(expectedPlan.discardSummary)
    const keepBtn = findButton(dialog!, 'Keep Script')
    const switchBtn = findButton(dialog!, 'Switch to Business function')
    expect(keepBtn).toBeDefined()
    expect(switchBtn).toBeDefined()

    // Clicking Keep Script closes modal and emits zero patches
    keepBtn!.click()
    await settle()
    expect(container.querySelector('dialog')).toBeNull()
    expect(onPatches).not.toHaveBeenCalled()
    expect(findButton(modeBand, 'Script')?.getAttribute('aria-pressed')).toBe('true')

    // Reopen and confirm Switch to Business function
    findButton(modeBand, 'Business function')!.click()
    await settle()
    const dialog2 = container.querySelector<HTMLDialogElement>('dialog')!
    findButton(dialog2, 'Switch to Business function')!.click()
    await settle()

    expect(container.querySelector('dialog')).toBeNull()
    expect(onPatches).toHaveBeenCalledTimes(1)
    const [patches, nextSnapshot] = onPatches.mock.calls[0] as [
      readonly WirePatch[],
      Record<string, unknown>,
    ]
    expect(patches).toEqual(expectedPlan.patches)
    expect(readWirePath(nextSnapshot, ['serviceRequestSteps', 0, 'groovyMethod']).present).toBe(
      false,
    )
    expect(readWirePath(nextSnapshot, ['serviceRequestSteps', 0, 'attributesToSet']).present).toBe(
      false,
    )
    expect(readWirePath(nextSnapshot, ['serviceRequestSteps', 0, 'outputs']).present).toBe(false)
    // Editor stays in Business function mode even before a new target is chosen
    expect(findButton(modeBand, 'Business function')?.getAttribute('aria-pressed')).toBe('true')
    expect(container.querySelector('[data-bsfn-data-structure]')).not.toBeNull()
  })

  it('AT4: shows failed-lookup warning Banner with retry while keeping saved bsfnInputs[] and bsfnReturnControls[] rows intact', async () => {
    let attempts = 0
    const onLoadBsfnParameters = vi.fn(async () => {
      attempts += 1
      if (attempts === 1) {
        throw new Error('AIS HTTP 503: Metadata service unavailable')
      }
    })
    const { container, settle } = mount(
      <CustomHarness
        initial={nativeBsfnFixture()}
        environment="JDV920"
        onLoadBsfnParameters={onLoadBsfnParameters}
      />,
    )

    await settle(40)
    expect(onLoadBsfnParameters).toHaveBeenCalledTimes(1)
    expect(onLoadBsfnParameters).toHaveBeenCalledWith('B4200310', 'F4211FSBeginDoc')

    // Band 1 displays warning Banner with Try again action
    const noticesBand = container.querySelector<HTMLElement>('[data-editor-band="notices"]')
    expect(noticesBand).not.toBeNull()
    expect(noticesBand!.textContent).toContain("Couldn't load parameters")
    expect(noticesBand!.textContent).toContain('Showing the parameters saved in this request')
    const retryBtn = findButton(noticesBand!, 'Try again')
    expect(retryBtn).toBeDefined()

    // Error details toggle reveals raw error message
    const detailsBtn = findButton(container, 'Show error details')
    expect(detailsBtn).toBeDefined()
    detailsBtn!.click()
    await settle()
    expect(container.textContent).toContain('AIS HTTP 503: Metadata service unavailable')

    // Saved bsfnInputs[] and bsfnReturnControls[] rows remain rendered intact beneath the banner
    expect(findButtonContaining(container, 'szCo')).toBeDefined()
    expect(findButtonContaining(container, 'mnAmt')).toBeDefined()
    expect(findButtonContaining(container, 'Job')).toBeDefined()

    // Retry succeeds and clears the warning banner
    retryBtn!.click()
    await settle(40)
    expect(onLoadBsfnParameters).toHaveBeenCalledTimes(2)
    expect(container.textContent).not.toContain("Couldn't load parameters")
    expect(container.textContent).toContain('Loaded from JDV920')
  })

  it('AT5: supports BSFN->Script confirmation, empty mode switches without modal, grouped value picker with missing source, Business function lookup selection, and read-only enforcement', async () => {
    const emitted: Array<{ patches: readonly WirePatch[]; next: Record<string, unknown> }> = []
    const valueOptions: readonly SelectOptionGroup[] = [
      {
        label: 'Inputs',
        options: [{ value: 'Var1', label: 'Var1 (String)' }],
      },
    ]

    // Grouped value picker shows missing source badge for unresolved input reference
    const { container: cVal, settle: sVal } = mount(
      <CustomHarness
        initial={nativeGroovyFixture()}
        valueOptions={valueOptions}
        onPatches={(patches, next) => emitted.push({ patches, next })}
      />,
    )
    findButtonContaining(cVal, 'in2')!.click()
    await sVal()
    expect(cVal.textContent).toContain('Missing source')
    const fromSelect = findControlByLabel<HTMLSelectElement>(cVal, 'From')!
    expect(fromSelect.tagName).toBe('SELECT')
    setSelectValue(fromSelect, 'Var1')
    await sVal()
    expect(diffWireTrees(nativeGroovyFixture(), emitted.at(-1)!.next).map((d) => d.path)).toEqual([
      'serviceRequestSteps[0].attributesToSet[1].input',
    ])

    // Populated Business function -> Script opens confirmation dialog
    const onSwitchToScript = vi.fn()
    const { container: cSw, settle: sSw } = mount(
      <CustomHarness initial={nativeBsfnFixture()} onPatches={onSwitchToScript} />,
    )
    findButton(cSw.querySelector('[data-editor-band="mode"]')!, 'Script')!.click()
    await sSw()
    const dlg = cSw.querySelector<HTMLDialogElement>('dialog')!
    expect(dlg.textContent).toContain('Switch to Script?')
    expect(findButton(dlg, 'Keep Business function')).toBeDefined()
    findButton(dlg, 'Switch to Script')!.click()
    await sSw()
    expect(onSwitchToScript).toHaveBeenCalledTimes(1)
    expect(readCustomRequestModel(onSwitchToScript.mock.calls[0]![1]).mode).toBe('script')

    // Empty Custom Request switches to Business function without modal
    const { container: cEmp, settle: sEmp } = mount(<CustomHarness initial={{}} />)
    const empMode = cEmp.querySelector<HTMLElement>('[data-editor-band="mode"]')!
    findButton(empMode, 'Business function')!.click()
    await sEmp()
    expect(cEmp.querySelector('dialog')).toBeNull()
    expect(findButton(empMode, 'Business function')?.getAttribute('aria-pressed')).toBe('true')
    expect(cEmp.textContent).toContain('No parameters yet')
    expect(cEmp.textContent).toContain('No values kept yet')

    // Read-only mode shows Reserve banner and hides Add/Remove buttons
    const onReserve = vi.fn()
    const { container: cRo } = mount(
      <CustomHarness initial={nativeGroovyFixture()} readOnly canReserve onReserve={onReserve} />,
    )
    expect(cRo.textContent).toContain('Reserve this component to make changes')
    findButton(cRo, 'Reserve')!.click()
    expect(onReserve).toHaveBeenCalledTimes(1)
    expect(findButton(cRo, 'Add input')).toBeUndefined()
    expect(findButton(cRo, 'Add output')).toBeUndefined()
    expect(cRo.querySelector('button[aria-label="Remove input"]')).toBeNull()

    // Declarative bsfnLookupState error + offline Sample data + Business function LookupField pick
    const onRetry = vi.fn()
    const bsfnChoices: readonly CustomBsfnOption[] = [
      {
        objectName: 'B4200310',
        functionName: 'F4211FSBeginDoc',
        description: 'Sales Order Begin Doc',
        dataStructureName: 'D4200310A',
      },
      {
        objectName: 'B4200320',
        functionName: 'F4211FSEditLine',
        description: 'Sales Order Edit Line',
        dataStructureName: 'D4200320A',
      },
    ]
    const bsfnPicked: WirePatch[][] = []
    const { container: cLk, settle: sLk } = mount(
      <CustomHarness
        initial={nativeBsfnFixture()}
        offline
        bsfnOptions={bsfnChoices}
        bsfnLookupState={{ status: 'error', error: 'Role denied', onRetry }}
        onPatches={(patches) => bsfnPicked.push([...patches])}
      />,
    )
    expect(cLk.textContent).toContain(
      "Couldn't load parameters for F4211FSBeginDoc from JD Edwards",
    )
    expect(cLk.textContent).toContain('Sample data')
    findButton(cLk, 'Try again')!.click()
    expect(onRetry).toHaveBeenCalledTimes(1)
    // Pick B4200320 from Business function LookupField
    const bsfnInput = findControlByLabel<HTMLInputElement>(cLk, 'Business function')!
    bsfnInput.focus()
    setInputValue(bsfnInput, 'Edit Line')
    await sLk()
    const editOpt = Array.from(cLk.querySelectorAll<HTMLElement>('[role="option"]')).find((el) =>
      (el.textContent ?? '').includes('B4200320'),
    )
    expect(editOpt).toBeDefined()
    editOpt!.click()
    await sLk()
    expect(bsfnPicked.at(-1)).toEqual([
      { op: 'set', path: ['serviceRequestSteps', 0, 'objectName'], value: 'B4200320' },
      { op: 'set', path: ['serviceRequestSteps', 0, 'functionName'], value: 'F4211FSEditLine' },
      { op: 'set', path: ['serviceRequestSteps', 0, 'dataStructureName'], value: 'D4200320A' },
    ])
  })
})
