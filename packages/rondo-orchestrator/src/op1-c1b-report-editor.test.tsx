// @vitest-environment happy-dom
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

import { createRoot, type Handle, type RemixNode } from 'remix/component'
import { afterEach, describe, expect, it, vi } from 'vite-plus/test'

import { requestRender, type SelectOption, type SelectOptionGroup } from '@tamesystems/rondo-ui'

import { applyWirePatches, diffWireTrees, readWirePath, type WirePatch } from './graph-ir.ts'
import {
  ReportEditor,
  type ReportEditorProps,
  type ReportLookupState,
  type ReportOption,
} from './report-editor.tsx'
import { readReportEditorModel } from './report-editor-model.ts'

// happy-dom cannot parse `@layer` rules inserted by Remix `css()`; record them for assertions.
const insertedRules: string[] = []
CSSStyleSheet.prototype.insertRule = (rule: string) => {
  insertedRules.push(rule)
  return 0
}

function rulesFor(el: Element | null | undefined): string {
  if (!el) {
    return ''
  }
  const classes = Array.from(el.classList)
  return insertedRules
    .filter((rule) => classes.some((name) => rule.includes(`.${name}`)))
    .join('\n')
}

function nativeReportSnapshot(): Record<string, unknown> {
  return {
    name: 'SREQ_RunR42565',
    omwObjectName: 'SREQ_27JDE',
    shortDesc: 'Print invoice report',
    vendorRootTag: 'keep-root',
    serviceRequestSteps: [
      {
        type: 'launchUBERequest',
        downloadImmediately: false,
        vendorStepTag: 'keep-step',
        launchUBERequest: {
          reportName: 'R42565',
          reportVersion: 'XJDE0001',
          fireAndForget: true,
          jdeLog: false,
          riValues: [{ id: '1', value: '1001', vendorRi: 'keep-ri' }],
          printOptions: {
            numberCopies: 1,
            printImmediate: false,
            vendorPrint: 'keep-print',
          },
          biReportLanguages: ['E'],
          vendorUbeTag: 'keep-ube',
        },
      },
    ],
  }
}

function assertNoRootShadowKeys(doc: Readonly<Record<string, unknown>>): void {
  for (const key of [
    'reportName',
    'ubeName',
    'reportVersion',
    'version',
    'allowVars',
    'fireAndForget',
    'overrideJobQueue',
    'jobQueue',
    'downloadImmediately',
    'keepTempFiles',
    'overwriteFile',
    'riValues',
    'printOptions',
    'jdeLog',
    'jdeDebugLog',
    'reportLoggingLevel',
    'biReportLanguages',
  ]) {
    expect(Object.hasOwn(doc, key), `unexpected root shadow key ${key}`).toBe(false)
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

function setInputValue(input: HTMLInputElement, value: string): void {
  input.value = value
  input.dispatchEvent(new Event('input', { bubbles: true }))
}

function setSelectValue(select: HTMLSelectElement, value: string): void {
  select.value = value
  select.dispatchEvent(new Event('change', { bubbles: true }))
}

interface ReportHarnessProps {
  readonly initial: Record<string, unknown>
  readonly readOnly?: boolean | undefined
  readonly canReserve?: boolean | undefined
  readonly onReserve?: (() => void) | undefined
  readonly environment?: string | undefined
  readonly offline?: boolean | undefined
  readonly valueOptions?: readonly SelectOptionGroup[] | undefined
  readonly reportOptions?: readonly (ReportOption | SelectOption)[] | undefined
  readonly versionOptions?: readonly SelectOption[] | undefined
  readonly onSearchReports?:
    | ((query: string) => Promise<readonly (ReportOption | SelectOption)[]>)
    | undefined
  readonly onSearchVersions?:
    | ((reportName: string, query: string) => Promise<readonly SelectOption[]>)
    | undefined
  readonly reportLookupState?: ReportLookupState | undefined
  readonly onPatches?:
    | ((patches: readonly WirePatch[], nextSnapshot: Record<string, unknown>) => void)
    | undefined
}

function ReportHarness(handle: Handle<ReportHarnessProps>) {
  let snapshot = handle.props.initial
  return () => {
    const p = handle.props
    const props: ReportEditorProps = {
      rawSnapshot: snapshot,
      readOnly: p.readOnly,
      canReserve: p.canReserve,
      onReserve: p.onReserve,
      environment: p.environment,
      offline: p.offline,
      valueOptions: p.valueOptions,
      reportOptions: p.reportOptions,
      versionOptions: p.versionOptions,
      onSearchReports: p.onSearchReports,
      onSearchVersions: p.onSearchVersions,
      reportLookupState: p.reportLookupState,
      onPatchWire: (patches) => {
        snapshot = applyWirePatches(snapshot, patches)
        p.onPatches?.(patches, snapshot)
        requestRender(handle)
      },
    }
    return <ReportEditor {...props} />
  }
}

const REPORT_CATALOG: readonly ReportOption[] = [
  { reportName: 'R42565', description: 'Print Invoices' },
  { reportName: 'R43500', description: 'Print Purchase Orders' },
]

const VERSION_CATALOG: readonly SelectOption[] = [
  { value: 'XJDE0001', label: 'Standard Invoice Print' },
  { value: 'ZJDE0002', label: 'Custom Invoice Print' },
]

const VALUE_GROUPS: readonly SelectOptionGroup[] = [
  {
    label: 'Inputs',
    options: [
      { value: 'VersionInput', label: 'VersionInput (String)' },
      { value: 'BranchPlant', label: 'BranchPlant (String)' },
    ],
  },
]

describe('op1-c1b-report-editor', () => {
  it('AT1: renders native Report inside 5-band surface with mode control + confirmation modal, target controls, all collapsible sections, More options, KeptAsSavedSection, and surgical WirePatches with zero shadow writes', async () => {
    const emitted: Array<{ patches: readonly WirePatch[]; next: Record<string, unknown> }> = []
    const { container, settle } = mount(
      <ReportHarness
        initial={nativeReportSnapshot()}
        reportOptions={REPORT_CATALOG}
        versionOptions={VERSION_CATALOG}
        valueOptions={VALUE_GROUPS}
        onPatches={(patches, next) => emitted.push({ patches, next })}
      />,
    )

    // Shared 5-band surface
    expect(container.querySelector('[data-component-editor-surface]')).not.toBeNull()
    const targetBand = container.querySelector<HTMLElement>('[data-editor-band="target"]')!
    const modeBand = container.querySelector<HTMLElement>('[data-editor-band="mode"]')!
    expect(targetBand).not.toBeNull()
    expect(modeBand).not.toBeNull()

    // Mode control (SegmentedControl role="group"): Run a report / Download an existing report
    const modeGroup = modeBand.querySelector<HTMLElement>('[role="group"]')
    expect(modeGroup).not.toBeNull()
    expect(findButton(modeBand, 'Run a report')?.getAttribute('aria-pressed')).toBe('true')
    expect(findButton(modeBand, 'Download an existing report')?.getAttribute('aria-pressed')).toBe(
      'false',
    )

    // Target: Report LookupField shows description + report name in font.mono and accepts typed names
    const reportInput = findControlByLabel<HTMLInputElement>(targetBand, 'Report')!
    expect(reportInput.getAttribute('role')).toBe('combobox')
    expect(reportInput.value).toBe('Print Invoices')
    reportInput.focus()
    await settle(200)
    const reportOpts = Array.from(targetBand.querySelectorAll<HTMLElement>('[role="option"]'))
    const r43500Opt = reportOpts.find((el) => (el.textContent ?? '').includes('R43500'))
    expect(r43500Opt).toBeDefined()
    expect(r43500Opt!.textContent).toContain('Print Purchase Orders')
    expect(rulesFor(reportInput.closest('[data-report-lookup]'))).toMatch(
      /monospace|--font-mono|mono/,
    )
    r43500Opt!.click()
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      {
        op: 'set',
        path: ['serviceRequestSteps', 0, 'launchUBERequest', 'reportName'],
        value: 'R43500',
      },
    ])

    // Report LookupField accepts typed names not in catalog
    reportInput.focus()
    setInputValue(reportInput, 'R55001')
    await settle(200)
    const typedReportOpt = Array.from(
      targetBand.querySelectorAll<HTMLElement>('[role="option"]'),
    ).find((el) => el.textContent?.trim() === 'R55001')
    expect(typedReportOpt).toBeDefined()
    typedReportOpt!.click()
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      {
        op: 'set',
        path: ['serviceRequestSteps', 0, 'launchUBERequest', 'reportName'],
        value: 'R55001',
      },
    ])

    // Target: Version LookupField switches to value picker when "Take the version from a value" is toggled on
    const versionCombo = findControlByLabel<HTMLInputElement>(targetBand, 'Version')!
    expect(versionCombo.getAttribute('role')).toBe('combobox')
    versionCombo.focus()
    await settle(200)
    const zjdeOpt = Array.from(targetBand.querySelectorAll<HTMLElement>('[role="option"]')).find(
      (el) => (el.textContent ?? '').includes('ZJDE0002'),
    )
    expect(zjdeOpt).toBeDefined()
    zjdeOpt!.click()
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      {
        op: 'set',
        path: ['serviceRequestSteps', 0, 'launchUBERequest', 'reportVersion'],
        value: 'ZJDE0002',
      },
    ])

    const allowVarsSwitch = findControlByLabel<HTMLButtonElement>(
      targetBand,
      'Take the version from a value',
    )!
    expect(allowVarsSwitch.getAttribute('role')).toBe('switch')
    expect(allowVarsSwitch.getAttribute('aria-checked')).toBe('false')
    allowVarsSwitch.click()
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      { op: 'set', path: ['serviceRequestSteps', 0, 'launchUBERequest', 'allowVars'], value: true },
    ])

    // Value picker shows Missing source for unresolved ZJDE0002 and lets user pick VersionInput
    expect(targetBand.textContent).toContain('Missing source')
    const versionSelect = findControlByLabel<HTMLSelectElement>(targetBand, 'Version')!
    expect(versionSelect.tagName).toBe('SELECT')
    setSelectValue(versionSelect, 'VersionInput')
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      {
        op: 'set',
        path: ['serviceRequestSteps', 0, 'launchUBERequest', 'reportVersion'],
        value: 'VersionInput',
      },
    ])
    expect(targetBand.textContent).not.toContain('Missing source')

    // Target: Don't wait for it to finish (.fireAndForget) & Download the output when it finishes (step-level downloadImmediately)
    const fafSwitch = findControlByLabel<HTMLButtonElement>(
      targetBand,
      "Don't wait for it to finish",
    )!
    expect(fafSwitch.getAttribute('aria-checked')).toBe('true')
    const dlSwitch = findControlByLabel<HTMLButtonElement>(
      targetBand,
      'Download the output when it finishes',
    )!
    expect(dlSwitch.getAttribute('aria-checked')).toBe('false')
    dlSwitch.click()
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      { op: 'set', path: ['serviceRequestSteps', 0, 'downloadImmediately'], value: true },
    ])
    dlSwitch.click()
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      { op: 'set', path: ['serviceRequestSteps', 0, 'downloadImmediately'], value: false },
    ])

    // Collapsible section 1: Values passed to the report (.riValues[])
    const riHeader = findButtonContaining(container, 'Values passed to the report')!
    expect(riHeader).toBeDefined()
    expect(riHeader.textContent).toContain('1 value')
    // Edit existing row, add a row, reorder, remove
    findButtonContaining(container, '1001')!.click()
    await settle()
    setInputValue(findControlByLabel<HTMLInputElement>(container, 'ID')!, '10')
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      {
        op: 'set',
        path: ['serviceRequestSteps', 0, 'launchUBERequest', 'riValues', 0, 'id'],
        value: '10',
      },
    ])
    setInputValue(findControlByLabel<HTMLInputElement>(container, 'Value')!, '2002')
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      {
        op: 'set',
        path: ['serviceRequestSteps', 0, 'launchUBERequest', 'riValues', 0, 'value'],
        value: '2002',
      },
    ])
    findButton(container, 'Add value')!.click()
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      {
        op: 'insert',
        path: ['serviceRequestSteps', 0, 'launchUBERequest', 'riValues'],
        index: 1,
        value: { id: '', value: '' },
      },
    ])

    // Collapsible section 2: Printing (.printOptions)
    const printHeader = findButtonContaining(container, 'Printing')!
    expect(printHeader.textContent).toContain('1 copy')
    printHeader.click()
    await settle()
    setInputValue(findControlByLabel<HTMLInputElement>(container, 'Printer')!, 'PRT02')
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      {
        op: 'set',
        path: ['serviceRequestSteps', 0, 'launchUBERequest', 'printOptions', 'printer'],
        value: 'PRT02',
      },
    ])
    setInputValue(findControlByLabel<HTMLInputElement>(container, 'Copies')!, '3')
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      {
        op: 'set',
        path: ['serviceRequestSteps', 0, 'launchUBERequest', 'printOptions', 'numberCopies'],
        value: 3,
      },
    ])
    setInputValue(findControlByLabel<HTMLInputElement>(container, 'Orientation')!, 'Landscape')
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      {
        op: 'set',
        path: ['serviceRequestSteps', 0, 'launchUBERequest', 'printOptions', 'orientation'],
        value: 'Landscape',
      },
    ])
    setInputValue(findControlByLabel<HTMLInputElement>(container, 'Paper')!, 'A4')
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      {
        op: 'set',
        path: ['serviceRequestSteps', 0, 'launchUBERequest', 'printOptions', 'paperType'],
        value: 'A4',
      },
    ])
    findControlByLabel<HTMLButtonElement>(container, 'Print immediately')!.click()
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      {
        op: 'set',
        path: ['serviceRequestSteps', 0, 'launchUBERequest', 'printOptions', 'printImmediate'],
        value: true,
      },
    ])
    findControlByLabel<HTMLButtonElement>(container, 'Save CSV')!.click()
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      {
        op: 'set',
        path: ['serviceRequestSteps', 0, 'launchUBERequest', 'printOptions', 'saveCSV'],
        value: true,
      },
    ])
    findControlByLabel<HTMLButtonElement>(container, 'Save PDL')!.click()
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      {
        op: 'set',
        path: ['serviceRequestSteps', 0, 'launchUBERequest', 'printOptions', 'savePDL'],
        value: true,
      },
    ])

    // Collapsible section 3: Logging (.jdeLog, .jdeDebugLog, .reportLoggingLevel)
    const logHeader = findButtonContaining(container, 'Logging')!
    logHeader.click()
    await settle()
    findControlByLabel<HTMLButtonElement>(container, 'Write the report log')!.click()
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      { op: 'set', path: ['serviceRequestSteps', 0, 'launchUBERequest', 'jdeLog'], value: true },
    ])
    findControlByLabel<HTMLButtonElement>(container, 'Write the debug log')!.click()
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      {
        op: 'set',
        path: ['serviceRequestSteps', 0, 'launchUBERequest', 'jdeDebugLog'],
        value: true,
      },
    ])
    setInputValue(findControlByLabel<HTMLInputElement>(container, 'Level')!, '2')
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      {
        op: 'set',
        path: ['serviceRequestSteps', 0, 'launchUBERequest', 'reportLoggingLevel'],
        value: '2',
      },
    ])

    // Collapsible section 4: Languages (ordered row list -> .biReportLanguages[])
    const langHeader = findButtonContaining(container, 'Languages')!
    expect(langHeader.textContent).toContain('1 language')
    langHeader.click()
    await settle()
    findButton(container, 'Add language')!.click()
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      {
        op: 'insert',
        path: ['serviceRequestSteps', 0, 'launchUBERequest', 'biReportLanguages'],
        index: 1,
        value: '',
      },
    ])
    setInputValue(findControlByLabel<HTMLInputElement>(container, 'Language')!, 'F')
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      {
        op: 'set',
        path: ['serviceRequestSteps', 0, 'launchUBERequest', 'biReportLanguages', 1],
        value: 'F',
      },
    ])
    const langSection = langHeader.parentElement!
    const moveUpBtns = Array.from(
      langSection.querySelectorAll<HTMLButtonElement>('button[aria-label="Move up"]'),
    )
    moveUpBtns[1]!.click()
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      {
        op: 'move',
        path: ['serviceRequestSteps', 0, 'launchUBERequest', 'biReportLanguages'],
        fromIndex: 1,
        toIndex: 0,
      },
    ])
    const removeLangBtns = Array.from(
      langSection.querySelectorAll<HTMLButtonElement>('button[aria-label="Remove language"]'),
    )
    removeLangBtns[1]!.click()
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      {
        op: 'delete',
        path: ['serviceRequestSteps', 0, 'launchUBERequest', 'biReportLanguages'],
        index: 1,
      },
    ])

    // Band 5: More options + KeptAsSavedSection
    const moreHeader = findButtonContaining(container, 'More options')!
    moreHeader.click()
    await settle()
    findControlByLabel<HTMLButtonElement>(container, 'Override job queue')!.click()
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      {
        op: 'set',
        path: ['serviceRequestSteps', 0, 'launchUBERequest', 'overrideJobQueue'],
        value: true,
      },
    ])
    setInputValue(findControlByLabel<HTMLInputElement>(container, 'Job queue')!, 'QBATCH')
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      {
        op: 'set',
        path: ['serviceRequestSteps', 0, 'launchUBERequest', 'jobQueue'],
        value: 'QBATCH',
      },
    ])
    findControlByLabel<HTMLButtonElement>(container, 'Keep temporary files')!.click()
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      { op: 'set', path: ['serviceRequestSteps', 0, 'keepTempFiles'], value: true },
    ])
    findControlByLabel<HTMLButtonElement>(container, 'Overwrite existing files')!.click()
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      { op: 'set', path: ['serviceRequestSteps', 0, 'overwriteFile'], value: true },
    ])
    expect(
      container.querySelector(
        '[aria-label="Can\'t be changed in Rondo. Saved to JD Edwards as it is."]',
      ),
    ).not.toBeNull()

    // Mode switch from Run (fireAndForget: true) -> Download opens confirmation ModalDialog
    const patchCountBeforeSwitch = emitted.length
    findButton(modeBand, 'Download an existing report')!.click()
    await settle()
    const dlg = container.querySelector<HTMLDialogElement>('dialog')!
    expect(dlg).not.toBeNull()
    expect(dlg.textContent).toContain('Switch to Download an existing report?')
    expect(dlg.textContent).toContain("Don't wait for it to finish")
    // Cancel leaves mode unchanged with zero patches
    findButton(dlg, 'Keep Run a report')!.click()
    await settle()
    expect(container.querySelector('dialog')).toBeNull()
    expect(emitted.length).toBe(patchCountBeforeSwitch)

    // Re-open and confirm -> sets downloadImmediately: true, clears fireAndForget, hides Don't wait switch
    findButton(modeBand, 'Download an existing report')!.click()
    await settle()
    const dlg2 = container.querySelector<HTMLDialogElement>('dialog')!
    findButton(dlg2, 'Switch to Download an existing report')!.click()
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      { op: 'set', path: ['serviceRequestSteps', 0, 'downloadImmediately'], value: true },
      { op: 'clear', path: ['serviceRequestSteps', 0, 'launchUBERequest', 'fireAndForget'] },
    ])
    expect(findButton(modeBand, 'Download an existing report')?.getAttribute('aria-pressed')).toBe(
      'true',
    )
    expect(findControlByLabel(targetBand, "Don't wait for it to finish")).toBeUndefined()
    expect(
      findControlByLabel<HTMLButtonElement>(targetBand, 'Download the output when it finishes')!
        .disabled,
    ).toBe(true)

    // Zero shadow writes and vendor keys preserved
    const finalDoc = emitted.at(-1)!.next
    assertNoRootShadowKeys(finalDoc)
    expect(finalDoc['vendorRootTag']).toBe('keep-root')
    expect(readWirePath(finalDoc, ['serviceRequestSteps', 0, 'vendorStepTag']).value).toBe(
      'keep-step',
    )
    expect(
      readWirePath(finalDoc, ['serviceRequestSteps', 0, 'launchUBERequest', 'vendorUbeTag']).value,
    ).toBe('keep-ube')
    expect(readReportEditorModel(finalDoc).mode).toBe('download')
  })

  it('AT2: shows Band 1 failed-lookup warning Banner with retry on reportLookupState error OR rejecting onSearchReports, preserving saved report/version and allowing typed names', async () => {
    // 1. Declarative reportLookupState error
    const onRetry = vi.fn()
    const emitted1: Array<{ patches: readonly WirePatch[]; next: Record<string, unknown> }> = []
    const { container: c1, settle: s1 } = mount(
      <ReportHarness
        initial={nativeReportSnapshot()}
        reportLookupState={{ status: 'error', error: 'Not permitted for role', onRetry }}
        onPatches={(patches, next) => emitted1.push({ patches, next })}
      />,
    )

    const notices1 = c1.querySelector<HTMLElement>('[data-editor-band="notices"]')!
    expect(notices1).not.toBeNull()
    expect(notices1.textContent).toContain("Couldn't load reports from JD Edwards")
    findButton(notices1, 'Try again')!.click()
    expect(onRetry).toHaveBeenCalledTimes(1)

    // Error details expand on demand
    findButton(notices1, 'Show error details')!.click()
    await s1()
    expect(notices1.textContent).toContain('Not permitted for role')

    // Saved reportName and reportVersion are preserved and accept typed names directly
    const repInput1 = findControlByLabel<HTMLInputElement>(c1, 'Report')!
    const verInput1 = findControlByLabel<HTMLInputElement>(c1, 'Version')!
    expect(repInput1.value).toBe('R42565')
    expect(verInput1.value).toBe('XJDE0001')
    setInputValue(repInput1, 'R55999')
    await s1()
    expect(emitted1.at(-1)!.patches).toEqual([
      {
        op: 'set',
        path: ['serviceRequestSteps', 0, 'launchUBERequest', 'reportName'],
        value: 'R55999',
      },
    ])
    setInputValue(verInput1, 'ZJDE0099')
    await s1()
    expect(emitted1.at(-1)!.patches).toEqual([
      {
        op: 'set',
        path: ['serviceRequestSteps', 0, 'launchUBERequest', 'reportVersion'],
        value: 'ZJDE0099',
      },
    ])
    assertNoRootShadowKeys(emitted1.at(-1)!.next)

    // 2. Async onSearchReports rejecting triggers Band 1 warning banner + typed fallback + working retry
    let shouldFail = true
    const onSearchReports = vi.fn(async (_q: string) => {
      if (shouldFail) {
        throw new Error('Not permitted for role')
      }
      return REPORT_CATALOG
    })
    const emitted2: Array<{ patches: readonly WirePatch[]; next: Record<string, unknown> }> = []
    const { container: c2, settle: s2 } = mount(
      <ReportHarness
        initial={nativeReportSnapshot()}
        onSearchReports={onSearchReports}
        onPatches={(patches, next) => emitted2.push({ patches, next })}
      />,
    )

    const repCombo = findControlByLabel<HTMLInputElement>(c2, 'Report')!
    expect(repCombo.getAttribute('role')).toBe('combobox')
    repCombo.focus()
    setInputValue(repCombo, 'R42')
    await s2(220)
    expect(onSearchReports).toHaveBeenCalledTimes(1)

    const notices2 = c2.querySelector<HTMLElement>('[data-editor-band="notices"]')!
    expect(notices2).not.toBeNull()
    expect(notices2.textContent).toContain("Couldn't load reports from JD Edwards")
    findButton(notices2, 'Show error details')!.click()
    await s2()
    expect(notices2.textContent).toContain('Not permitted for role')

    // Saved values preserved and typed name edits work while lookup is failed
    const repFallback = findControlByLabel<HTMLInputElement>(c2, 'Report')!
    expect(repFallback.value).toBe('R42565')
    setInputValue(repFallback, 'R42900')
    await s2()
    expect(diffWireTrees(nativeReportSnapshot(), emitted2.at(-1)!.next).map((d) => d.path)).toEqual(
      ['serviceRequestSteps[0].launchUBERequest.reportName'],
    )

    // Clicking Try again retries onSearchReports and clears the warning banner when it succeeds
    shouldFail = false
    findButton(notices2, 'Try again')!.click()
    await s2(40)
    expect(onSearchReports).toHaveBeenCalledTimes(2)
    expect(c2.textContent).not.toContain("Couldn't load reports from JD Edwards")
    expect(findControlByLabel<HTMLInputElement>(c2, 'Report')!.getAttribute('role')).toBe(
      'combobox',
    )
  })

  it('AT3: renders empty {} snapshot with readOnly: true showing read-only banner, hiding zero-count noise, and disabling all editing controls', async () => {
    const onReserve = vi.fn()
    const onPatchWire = vi.fn()
    const { container, settle } = mount(
      <ReportHarness
        initial={{}}
        readOnly
        canReserve
        onReserve={onReserve}
        onPatches={onPatchWire}
      />,
    )

    // Band 1 shows renderEditorReadOnlyBanner with working Reserve action
    const notices = container.querySelector<HTMLElement>('[data-editor-band="notices"]')!
    expect(notices).not.toBeNull()
    expect(notices.textContent).toContain('Reserve this component to make changes')
    findButton(notices, 'Reserve')!.click()
    expect(onReserve).toHaveBeenCalledTimes(1)

    // Zero-count noise is hidden on collapsed sections and empty snapshot
    const visibleBefore = container.textContent ?? ''
    expect(visibleBefore).not.toMatch(/\b0 (?:values?|copies|copy|languages?)\b|\(0\)/i)
    expect(
      container.querySelector(
        '[aria-label="Can\'t be changed in Rondo. Saved to JD Edwards as it is."]',
      ),
    ).toBeNull()

    // Mode buttons disabled
    const modeBand = container.querySelector<HTMLElement>('[data-editor-band="mode"]')!
    expect(findButton(modeBand, 'Run a report')!.disabled).toBe(true)
    expect(findButton(modeBand, 'Download an existing report')!.disabled).toBe(true)

    // Target controls disabled
    expect(findControlByLabel<HTMLInputElement>(container, 'Report')!.disabled).toBe(true)
    expect(findControlByLabel<HTMLInputElement>(container, 'Version')!.disabled).toBe(true)
    expect(
      findControlByLabel<HTMLButtonElement>(container, 'Take the version from a value')!.disabled,
    ).toBe(true)
    expect(
      findControlByLabel<HTMLButtonElement>(container, "Don't wait for it to finish")!.disabled,
    ).toBe(true)
    expect(
      findControlByLabel<HTMLButtonElement>(container, 'Download the output when it finishes')!
        .disabled,
    ).toBe(true)

    // Row lists hide Add buttons when read-only
    expect(findButton(container, 'Add value')).toBeUndefined()

    // Expand Printing, Logging, Languages, and More options -> all editing controls are disabled
    for (const sectionName of ['Printing', 'Logging', 'Languages', 'More options']) {
      findButtonContaining(container, sectionName)!.click()
    }
    await settle()

    expect(findButton(container, 'Add language')).toBeUndefined()
    for (const label of [
      'Printer',
      'Copies',
      'Orientation',
      'Paper',
      'Print immediately',
      'Save CSV',
      'Save PDL',
      'Write the report log',
      'Write the debug log',
      'Level',
      'Override job queue',
      'Job queue',
      'Keep temporary files',
      'Overwrite existing files',
    ]) {
      const ctrl = findControlByLabel<HTMLInputElement | HTMLButtonElement>(container, label)!
      expect(ctrl, `missing control ${label}`).toBeDefined()
      expect(ctrl.disabled, `expected ${label} to be disabled`).toBe(true)
    }

    // View-only banner variant when canReserve === false
    const { container: cNoRes } = mount(<ReportHarness initial={{}} readOnly canReserve={false} />)
    expect(cNoRes.textContent).toContain('You can view this component but not change it')
    expect(findButton(cNoRes, 'Reserve')).toBeUndefined()
    expect(onPatchWire).not.toHaveBeenCalled()
  })

  it('AT4: enforces §7 guardrails and WRITING_STYLE.md across source and rendered ReportEditor', () => {
    const srcPath = resolve(import.meta.dirname, 'report-editor.tsx')
    const source = readFileSync(srcPath, 'utf8')
    const lines = source.split('\n')

    // Production file stays strictly <= 350 lines
    expect(lines.length).toBeLessThanOrEqual(350)

    // No hardcoded colors, px/rem font sizes, or uppercase transforms
    expect(source).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
    expect(source).not.toMatch(/\b(?:rgb|rgba|hsl|hsla)\s*\(/)
    expect(source).not.toMatch(/fontSize\s*:\s*['"][\d.]+(?:px|rem)['"]/)
    expect(source).not.toMatch(/text-transform|textTransform/)

    // No card / Section nested boxes from rondo-ui
    expect(source).not.toMatch(/\b(?:Section|card)\b/)

    // No raw native form/dialog controls
    expect(source).not.toMatch(/<(?:select|input|button|dialog)\b/)

    // No ASCII ellipsis in user-facing string literals
    expect(source).not.toMatch(/(['"`])(?:(?!\1)[^\\\n])*\.\.\.(?:(?!\1)[^\\\n])*\1/)

    // All user-facing string literals stay on a single line (no multi-line template literals)
    expect(lines.every((line) => (line.match(/`/g)?.length ?? 0) % 2 === 0)).toBe(true)

    // Rendered surface has zero raw jargon (UBE, SREQ, UDO, OMW) in primary text and no ASCII ellipsis
    const { container } = mount(
      <ReportHarness
        initial={nativeReportSnapshot()}
        reportOptions={REPORT_CATALOG}
        versionOptions={VERSION_CATALOG}
        offline
      />,
    )
    expect(container.querySelector('[data-component-editor-surface]')).not.toBeNull()
    expect(container.textContent).toContain('Sample data')
    const visibleText = container.textContent ?? ''
    expect(visibleText).not.toMatch(/\b(?:UBE|SREQ|UDO|OMW)\b/)
    expect(visibleText).not.toContain('...')
  })

  it('AT5: supports flat/aliased snapshots without shadow containers, async onSearchVersions, download-to-run switch without modal, Copies clear, and riValues reorder/remove', async () => {
    // 1. Flat aliased snapshot edits in place with zero shadow serviceRequestSteps container
    const flatEmitted: Array<{ patches: readonly WirePatch[]; next: Record<string, unknown> }> = []
    const onSearchVersions = vi.fn(async (_rep: string, _q: string) => VERSION_CATALOG)
    const { container: fC, settle: fS } = mount(
      <ReportHarness
        initial={{ name: 'R1', ubeName: 'R42565', version: 'XJDE0001', vendorFlat: 'keep-flat' }}
        onSearchVersions={onSearchVersions}
        onPatches={(patches, next) => flatEmitted.push({ patches, next })}
      />,
    )
    const verCombo = findControlByLabel<HTMLInputElement>(fC, 'Version')!
    verCombo.focus()
    setInputValue(verCombo, 'ZJDE0009')
    await fS(220)
    expect(onSearchVersions).toHaveBeenCalledWith('R42565', 'ZJDE0009')
    const typedVer = Array.from(fC.querySelectorAll<HTMLElement>('[role="option"]')).find(
      (el) => el.textContent?.trim() === 'ZJDE0009',
    )
    expect(typedVer).toBeDefined()
    typedVer!.click()
    await fS()
    expect(flatEmitted.at(-1)!.patches).toEqual([
      { op: 'set', path: ['version'], value: 'ZJDE0009' },
    ])
    expect(Object.hasOwn(flatEmitted.at(-1)!.next, 'serviceRequestSteps')).toBe(false)
    expect(flatEmitted.at(-1)!.next['vendorFlat']).toBe('keep-flat')

    // 2. Switching download -> run needs no confirmation modal, and clearing Copies clears numberCopies
    const dlEmitted: Array<{ patches: readonly WirePatch[]; next: Record<string, unknown> }> = []
    const { container: dC, settle: dS } = mount(
      <ReportHarness
        initial={{
          serviceRequestSteps: [
            {
              type: 'launchUBERequest',
              downloadImmediately: true,
              launchUBERequest: {
                reportName: 'R42565',
                allowVars: true,
                reportVersion: 'VerVar',
                riValues: [
                  { id: '1', value: 'A' },
                  { id: '2', value: 'B' },
                ],
                printOptions: { numberCopies: 2 },
              },
            },
          ],
        }}
        onPatches={(patches, next) => dlEmitted.push({ patches, next })}
      />,
    )
    // allowVars without valueOptions falls back to TextField
    const verTf = findControlByLabel<HTMLInputElement>(dC, 'Version')!
    expect(verTf.tagName).toBe('INPUT')
    expect(verTf.value).toBe('VerVar')

    // Download -> Run switches immediately without opening confirmation modal
    findButton(dC.querySelector('[data-editor-band="mode"]')!, 'Run a report')!.click()
    await dS()
    expect(dC.querySelector('dialog')).toBeNull()
    expect(dlEmitted.at(-1)!.patches).toEqual([
      { op: 'set', path: ['serviceRequestSteps', 0, 'downloadImmediately'], value: false },
    ])

    // Reorder and remove riValues rows
    const riSection = findButtonContaining(dC, 'Values passed to the report')!.parentElement!
    const moveUp = Array.from(
      riSection.querySelectorAll<HTMLButtonElement>('button[aria-label="Move up"]'),
    )
    moveUp[1]!.click()
    await dS()
    expect(dlEmitted.at(-1)!.patches).toEqual([
      {
        op: 'move',
        path: ['serviceRequestSteps', 0, 'launchUBERequest', 'riValues'],
        fromIndex: 1,
        toIndex: 0,
      },
    ])
    const removeRi = Array.from(
      riSection.querySelectorAll<HTMLButtonElement>('button[aria-label="Remove value"]'),
    )
    removeRi[0]!.click()
    await dS()
    expect(dlEmitted.at(-1)!.patches).toEqual([
      { op: 'delete', path: ['serviceRequestSteps', 0, 'launchUBERequest', 'riValues'], index: 0 },
    ])

    // Clearing Copies clears numberCopies
    findButtonContaining(dC, 'Printing')!.click()
    await dS()
    setInputValue(findControlByLabel<HTMLInputElement>(dC, 'Copies')!, '')
    await dS()
    expect(dlEmitted.at(-1)!.patches).toEqual([
      {
        op: 'clear',
        path: ['serviceRequestSteps', 0, 'launchUBERequest', 'printOptions', 'numberCopies'],
      },
    ])
  })
})
