// @vitest-environment happy-dom
import { createRoot, type Handle, type RemixNode } from 'remix/component'
import { afterEach, describe, expect, it, vi } from 'vite-plus/test'

import { requestRender } from '@tamesystems/rondo-ui'

import {
  renderFormRequestDetail,
  renderFormRequestMoreOptions,
  type FormRequestDetailProps,
} from './form-request-detail.tsx'
import { readFormRequestModel } from './form-request-model.ts'
import { applyWirePatches, diffWireTrees, readWirePath, type WirePatch } from './graph-ir.ts'
import { createOfflineStudioClient } from './sample-studio.ts'
import type { StudioFormControlInfo, StudioReadClient } from './studio-client.ts'

// happy-dom cannot parse `@layer` rules inserted by Remix `css()`.
CSSStyleSheet.prototype.insertRule = () => 0

function sample12Fixture(): Record<string, unknown> {
  return {
    name: 'SREQ_MultiForm',
    omwObjectName: 'SREQ_12JDE',
    shortDesc: 'Three-form address update',
    productCode: '01',
    appStack: true,
    bypassER: false,
    returnFromAllForms: false,
    studioVersion: '9.2.26.2',
    serviceRequestSteps: [
      {
        type: 'formRequest',
        appOID: 'P01012_W01012B_ZJDE0001',
        formTitle: 'Work With Addresses',
        bypassER: false,
        formActions: [
          {
            action: 'SetControlValue',
            controlID: '54',
            title: 'Package Name',
            input: 'Package_Name',
            defaultValue: 'PLAIN_DEFAULT',
          },
          { action: 'SetControlValue', controlID: '1[19]', input: 'AN8', value: '1001' },
          { action: 'DoAction', controlID: '15', title: 'Find' },
          { action: 'SelectRow', controlID: '1.0' },
        ],
      },
      {
        type: 'formRequest',
        appOID: 'P01012_W01012A',
        version: 'ZJDE0001',
        formTitle: 'Address Book Revision',
        bypassER: false,
        formActions: [
          {
            action: 'SetControlValue',
            controlID: '28',
            input: 'AlphaName',
            defaultValue: { literalValue: true, value: 'DEFAULT' },
          },
          { action: 'SetControlValue', controlID: '34', input: 'TaxId' },
          { action: 'SetControlValue', controlID: '40', input: 'Address1' },
          { action: 'SetControlValue', controlID: '42', input: 'City' },
          { action: 'SetControlValue', controlID: '44', input: 'Postal' },
          { action: 'DoAction', controlID: '12', title: 'OK' },
        ],
      },
      {
        type: 'formRequest',
        appOID: 'P01012_W01012C_ZJDE0001',
        formTitle: 'Confirmation',
        bypassER: false,
        formActions: [],
      },
    ],
  }
}

function flatFixture(): Record<string, unknown> {
  return {
    name: 'FR_Flat',
    application: 'P4113',
    formName: 'W4113A',
    version: 'ZJDE0001',
    actions: [{ controlId: '1[20]', command: 'SetControlValue', value: 'M30' }],
  }
}

const SAMPLE_CONTROLS: readonly StudioFormControlInfo[] = [
  { controlId: '28', label: 'Alpha Name', dataType: 'String', editable: true },
  { controlId: '34', label: 'Tax ID', dataType: 'String', editable: true },
  { controlId: '40', label: 'Address Line 1', dataType: 'String', editable: true },
  { controlId: '12', label: 'OK Button', dataType: 'Action', editable: false },
]

function assertNoFlatRootShadows(doc: Readonly<Record<string, unknown>>): void {
  for (const shadow of [
    'application',
    'formName',
    'version',
    'formTitle',
    'returnControlIDs',
    'formActions',
    'actions',
    'formInterconnects',
    'turboMode',
    'stopOnWarning',
    'forceUpdate',
    'allowCache',
    'cacheTime',
    'pageSize',
    'maxPageSize',
  ]) {
    expect(Object.hasOwn(doc, shadow), `unexpected flat shadow key ${shadow}`).toBe(false)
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
    settle: async (ms = 25) => {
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

function findButton(container: ParentNode, text: string): HTMLButtonElement | undefined {
  return Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find(
    (b) => b.getAttribute('aria-label') === text || b.textContent?.trim() === text,
  )
}

function findEnabledButton(container: ParentNode, text: string): HTMLButtonElement | undefined {
  return Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find(
    (b) => !b.disabled && (b.getAttribute('aria-label') === text || b.textContent?.trim() === text),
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

function findInputByLabel(container: ParentNode, labelText: string): HTMLInputElement | undefined {
  const label = Array.from(container.querySelectorAll<HTMLLabelElement>('label')).find(
    (el) => el.textContent?.trim() === labelText,
  )
  const id = label?.getAttribute('for')
  return id
    ? (container.querySelector<HTMLInputElement>(`#${CSS.escape(id)}`) ?? undefined)
    : undefined
}

function findSwitchByLabel(
  container: ParentNode,
  labelText: string,
): HTMLButtonElement | undefined {
  const label = Array.from(container.querySelectorAll<HTMLLabelElement>('label')).find(
    (el) => el.textContent?.trim() === labelText,
  )
  const id = label?.getAttribute('for')
  return id
    ? (container.querySelector<HTMLButtonElement>(`button[role="switch"]#${CSS.escape(id)}`) ??
        undefined)
    : undefined
}

function findCheckboxByLabel(container: ParentNode, snippet: string): HTMLInputElement | undefined {
  const label = Array.from(container.querySelectorAll<HTMLLabelElement>('label')).find((el) =>
    (el.textContent ?? '').includes(snippet),
  )
  return label?.querySelector<HTMLInputElement>('input[type="checkbox"]') ?? undefined
}

function sectionPanel(container: ParentNode, title: string): HTMLElement {
  const btn = findButtonContaining(container, title)
  const panelId = btn?.getAttribute('aria-controls')
  const panel = panelId ? container.querySelector<HTMLElement>(`#${CSS.escape(panelId)}`) : null
  if (!panel) {
    throw new Error(`Missing section panel for ${title}`)
  }
  return panel
}

function setInputValue(input: HTMLInputElement, value: string): void {
  input.value = value
  input.dispatchEvent(new Event('input', { bubbles: true }))
}

interface HarnessProps {
  readonly initial: Record<string, unknown>
  readonly stepIndex?: number | undefined
  readonly studioClient?: StudioReadClient | undefined
  readonly formControls?: readonly StudioFormControlInfo[] | undefined
  readonly readOnly?: boolean | undefined
  readonly onSnapshotChange?:
    | ((next: Record<string, unknown>, patches: readonly WirePatch[]) => void)
    | undefined
}

function DetailHarness(handle: Handle<HarnessProps>) {
  let snapshot = handle.props.initial
  return () => {
    const p = handle.props
    const props: FormRequestDetailProps = {
      rawSnapshot: snapshot,
      stepIndex: p.stepIndex,
      studioClient: p.studioClient,
      formControls: p.formControls,
      readOnly: p.readOnly ?? false,
      onPatchWire: (patches) => {
        snapshot = applyWirePatches(snapshot, patches)
        p.onSnapshotChange?.(snapshot, patches)
        requestRender(handle)
      },
    }
    return (
      <div>
        {renderFormRequestDetail(props)}
        {renderFormRequestMoreOptions(props)}
      </div>
    )
  }
}

describe('op1-b1b-1-form-editor-detail', () => {
  it('AT1: renders Sample 12 Form 2 read-only Form title, 6 action sentences, disabled Action with Kept as saved + native mono name, and surgical value/mappedTo patches preserving defaultValue shape', async () => {
    let latest = sample12Fixture()
    const patchesLog: Array<readonly WirePatch[]> = []
    const client = createOfflineStudioClient()
    const getFormSpecs = vi.fn(async () => SAMPLE_CONTROLS)
    const studioClient: StudioReadClient = { ...client, getFormSpecs }

    const { container, settle } = mount(
      <DetailHarness
        initial={latest}
        stepIndex={1}
        studioClient={studioClient}
        formControls={SAMPLE_CONTROLS}
        onSnapshotChange={(next, patches) => {
          latest = next
          patchesLog.push(patches)
        }}
      />,
    )

    // Form title renders read-only text (not an editable input)
    expect(container.textContent).toContain('Form title')
    expect(container.textContent).toContain('Address Book Revision')
    expect(findInputByLabel(container, 'Form title')).toBeUndefined()

    // All 6 actions render human-readable sentence summaries
    const expectedSentences = [
      'Set 28 from AlphaName',
      'Set 34 from TaxId',
      'Set 40 from Address1',
      'Set 42 from City',
      'Set 44 from Postal',
      'Press OK',
    ]
    for (const sentence of expectedSentences) {
      expect(findButtonContaining(container, sentence)).toBeDefined()
    }

    // Expanding action 1 shows Action disabled with Kept as saved hint, friendly label, and font.mono native name
    findButtonContaining(container, 'Set 28 from AlphaName')!.click()
    await settle()

    const actionInput = findInputByLabel(container, 'Action')!
    expect(actionInput).toBeDefined()
    expect(actionInput.disabled).toBe(true)
    expect(actionInput.value).toBe('Set value')
    const actionHintId = actionInput.getAttribute('aria-describedby')!
    expect(actionHintId).toBeTruthy()
    expect(container.querySelector(`#${CSS.escape(actionHintId)}`)!.textContent).toContain(
      "Can't be changed in Rondo. Saved to JD Edwards as it is.",
    )
    const actionsPanel = sectionPanel(container, 'Actions, in run order')
    const monoCodes = Array.from(actionsPanel.querySelectorAll('code')).map((c) => c.textContent)
    expect(monoCodes).toContain('SetControlValue')

    // Switching From an input -> Fixed value clears input and preserves { literalValue: true, value: 'DEFAULT' }
    const fromInputBtn = findButton(actionsPanel, 'From an input')!
    const fixedBtn = findButton(actionsPanel, 'Fixed value')!
    expect(fromInputBtn.getAttribute('aria-pressed')).toBe('true')
    expect(fixedBtn.getAttribute('aria-pressed')).toBe('false')

    fixedBtn.click()
    await settle()
    expect(
      readWirePath(latest, ['serviceRequestSteps', 1, 'formActions', 0, 'input']).present,
    ).toBe(false)
    expect(
      readWirePath(latest, ['serviceRequestSteps', 1, 'formActions', 0, 'defaultValue']).value,
    ).toEqual({ literalValue: true, value: 'DEFAULT' })

    // Editing Fixed value updates defaultValue.value while preserving object shape
    const fixedInput = findInputByLabel(actionsPanel, 'Fixed value')!
    expect(fixedInput.value).toBe('DEFAULT')
    setInputValue(fixedInput, 'CUSTOM_NAME')
    await settle()
    expect(
      readWirePath(latest, ['serviceRequestSteps', 1, 'formActions', 0, 'defaultValue']).value,
    ).toEqual({ literalValue: true, value: 'CUSTOM_NAME' })

    // Switching back to From an input and entering an input name patches input while keeping defaultValue object intact
    findButton(actionsPanel, 'From an input')!.click()
    await settle()
    setInputValue(findInputByLabel(actionsPanel, 'Input name')!, 'AlphaName2')
    await settle()
    expect(readWirePath(latest, ['serviceRequestSteps', 1, 'formActions', 0, 'input']).value).toBe(
      'AlphaName2',
    )
    expect(
      readWirePath(latest, ['serviceRequestSteps', 1, 'formActions', 0, 'defaultValue']).value,
    ).toEqual({ literalValue: true, value: 'CUSTOM_NAME' })

    // Editing Save the result to patches mappedTo surgically
    setInputValue(findInputByLabel(actionsPanel, 'Save the result to')!, 'OutAlpha')
    await settle()
    expect(
      readWirePath(latest, ['serviceRequestSteps', 1, 'formActions', 0, 'mappedTo']).value,
    ).toBe('OutAlpha')

    // Editing Control via LookupField backed by getFormSpecs patches controlID + title
    const ctrlInput = findInputByLabel(actionsPanel, 'Control')!
    ctrlInput.dispatchEvent(new FocusEvent('focus', { bubbles: true }))
    setInputValue(ctrlInput, 'Tax')
    await settle(220)
    expect(getFormSpecs).toHaveBeenCalled()
    findButtonContaining(actionsPanel, 'Tax ID')!.click()
    await settle()
    expect(
      readWirePath(latest, ['serviceRequestSteps', 1, 'formActions', 0, 'controlID']).value,
    ).toBe('34')
    expect(readWirePath(latest, ['serviceRequestSteps', 1, 'formActions', 0, 'title']).value).toBe(
      'Tax ID',
    )

    // Unverified action spelling stayed untouched and zero flat root shadow keys were written
    expect(readWirePath(latest, ['serviceRequestSteps', 1, 'formActions', 0, 'action']).value).toBe(
      'SetControlValue',
    )
    expect(patchesLog.length).toBeGreaterThanOrEqual(5)
    assertNoFlatRootShadows(latest)

    // String defaultValue shape on Form 1 (index 0) is also preserved on fixed-value edit
    let form1Snap = sample12Fixture()
    const m1 = mount(
      <DetailHarness
        initial={form1Snap}
        stepIndex={0}
        onSnapshotChange={(next) => {
          form1Snap = next
        }}
      />,
    )
    findButtonContaining(m1.container, 'Set Package Name from Package_Name')!.click()
    await m1.settle()
    const p1 = sectionPanel(m1.container, 'Actions, in run order')
    findButton(p1, 'Fixed value')!.click()
    await m1.settle()
    setInputValue(findInputByLabel(p1, 'Fixed value')!, 'NEW_STR_DEFAULT')
    await m1.settle()
    expect(
      readWirePath(form1Snap, ['serviceRequestSteps', 0, 'formActions', 0, 'defaultValue']).value,
    ).toBe('NEW_STR_DEFAULT')
    assertNoFlatRootShadows(form1Snap)
  })

  it('AT2: emits exact nested WirePatch[] for formInterconnects[], returnControlIDs checkboxes, and all 4 collapsed More options sections with active-only header summaries', async () => {
    let latest = sample12Fixture()
    const { container, settle } = mount(
      <DetailHarness
        initial={latest}
        stepIndex={1}
        formControls={SAMPLE_CONTROLS}
        onSnapshotChange={(next) => {
          latest = next
        }}
      />,
    )

    // 1. Returned values checkboxes -> serviceRequestSteps[1].returnControlIDs
    const retPanel = sectionPanel(container, 'Returned values')
    const alphaCb = findCheckboxByLabel(retPanel, 'Alpha Name')!
    const taxCb = findCheckboxByLabel(retPanel, 'Tax ID')!
    expect(alphaCb.checked).toBe(false)
    alphaCb.click()
    await settle()
    taxCb.click()
    await settle()
    expect(readWirePath(latest, ['serviceRequestSteps', 1, 'returnControlIDs']).value).toBe('28|34')
    alphaCb.click()
    await settle()
    expect(readWirePath(latest, ['serviceRequestSteps', 1, 'returnControlIDs']).value).toBe('34')

    // 2. Values passed to the next form -> formInterconnects[]
    const icPanel = sectionPanel(container, 'Values passed to the next form')
    findButton(icPanel, 'Add value')!.click()
    await settle()
    setInputValue(findInputByLabel(icPanel, 'ID')!, '1')
    await settle()
    setInputValue(findInputByLabel(icPanel, 'Name')!, 'AddressNumber')
    await settle()
    setInputValue(findInputByLabel(icPanel, 'Input')!, 'AN8_IN')
    await settle()
    setInputValue(findInputByLabel(icPanel, 'Value')!, '1001')
    await settle()
    setInputValue(findInputByLabel(icPanel, 'Default value')!, '0')
    await settle()
    expect(readWirePath(latest, ['serviceRequestSteps', 1, 'formInterconnects', 0]).value).toEqual({
      id: '1',
      name: 'AddressNumber',
      input: 'AN8_IN',
      value: '1001',
      defaultValue: '0',
    })
    findButton(icPanel, 'Remove value')!.click()
    await settle()
    expect(readFormRequestModel(latest).forms[1]!.interconnects).toEqual([])

    // 3. All 4 More options sections start collapsed
    const reqBtn = findButtonContaining(container, 'Request')!
    const formBtn = findButtonContaining(container, 'This form')!
    const pagingBtn = findButtonContaining(container, 'Rows and paging')!
    const cacheBtn = findButtonContaining(container, 'Caching')!
    for (const btn of [reqBtn, formBtn, pagingBtn, cacheBtn]) {
      expect(btn.getAttribute('aria-expanded')).toBe('false')
    }
    // Request initially summarizes only active appStack (Keep forms open)
    expect(reqBtn.textContent).toContain('Keep forms open')
    expect(reqBtn.textContent).not.toContain('Skip event rules')
    expect(formBtn.textContent?.trim()).toBe('This form')
    expect(pagingBtn.textContent?.trim()).toBe('Rows and paging')
    expect(cacheBtn.textContent?.trim()).toBe('Caching')

    // Request switches: appStack, bypassER, returnFromAllForms
    reqBtn.click()
    await settle()
    findSwitchByLabel(container, 'Keep forms open between steps')!.click()
    await settle()
    findSwitchByLabel(container, 'Skip event rules')!.click()
    await settle()
    findSwitchByLabel(container, 'Return values from every form')!.click()
    await settle()
    expect(readWirePath(latest, ['appStack']).value).toBe(false)
    expect(readWirePath(latest, ['bypassER']).value).toBe(true)
    expect(readWirePath(latest, ['returnFromAllForms']).value).toBe(true)
    expect(reqBtn.textContent).toContain('Skip event rules · Return values from every form')
    expect(reqBtn.textContent).not.toContain('Keep forms open')

    // This form switches: all 7 flags + header summary check
    formBtn.click()
    await settle()
    findSwitchByLabel(container, 'Turbo mode')!.click()
    await settle()
    findSwitchByLabel(container, 'Stop on warnings')!.click()
    await settle()
    expect(formBtn.textContent).toContain('Turbo mode · Stop on warnings')

    for (const lbl of [
      'Skip the form service event',
      'Run events asynchronously',
      'Force update',
      'Leave out the summary row',
      'Repeat this form for each row of an array',
    ]) {
      findSwitchByLabel(container, lbl)!.click()
      await settle()
    }
    const stepFlags = readFormRequestModel(latest).forms[1]!.flags
    expect(stepFlags.bypassFormServiceEREvent).toBe(true)
    expect(stepFlags.enableAsyncEvents).toBe(true)
    expect(stepFlags.turboMode).toBe(true)
    expect(stepFlags.stopOnWarning).toBe(true)
    expect(stepFlags.forceUpdate).toBe(true)
    expect(stepFlags.excludeSummaryRow).toBe(true)
    expect(stepFlags.repeatingForm).toBe(true)

    // Rows and paging: pageSize, maxPageSize, outputType, queryObjectName
    pagingBtn.click()
    await settle()
    setInputValue(findInputByLabel(container, 'Rows per page')!, '50')
    await settle()
    setInputValue(findInputByLabel(container, 'Most rows to return')!, '500')
    await settle()
    setInputValue(findInputByLabel(container, 'Output type')!, 'GRID_DATA')
    await settle()
    setInputValue(findInputByLabel(container, 'Saved query')!, 'QRY_OPEN')
    await settle()
    const pagingFlags = readFormRequestModel(latest).forms[1]!.flags
    expect(pagingFlags.pageSize).toBe(50)
    expect(pagingFlags.maxPageSize).toBe(500)
    expect(pagingFlags.outputType).toBe('GRID_DATA')
    expect(pagingFlags.queryObjectName).toBe('QRY_OPEN')
    expect(pagingBtn.textContent).toContain(
      'Page size 50 · Max 500 rows · GRID_DATA · Query QRY_OPEN',
    )

    // Caching: allowCache, cacheTime
    cacheBtn.click()
    await settle()
    findSwitchByLabel(container, 'Cache results')!.click()
    await settle()
    setInputValue(findInputByLabel(container, 'Cache for')!, '120')
    await settle()
    const cacheFlags = readFormRequestModel(latest).forms[1]!.flags
    expect(cacheFlags.allowCache).toBe(true)
    expect(cacheFlags.cacheTime).toBe(120)
    expect(cacheBtn.textContent).toContain('Cached (120s)')

    assertNoFlatRootShadows(latest)
  })

  it('AT3: renders 0-action Sample 12 Form 3 with This form runs no actions, Add action button, and zero-count noise omitted', async () => {
    let latest = sample12Fixture()
    const { container, settle } = mount(
      <DetailHarness
        initial={latest}
        stepIndex={2}
        onSnapshotChange={(next) => {
          latest = next
        }}
      />,
    )

    const actionsBtn = findButtonContaining(container, 'Actions, in run order')!
    const retBtn = findButtonContaining(container, 'Returned values')!
    const icBtn = findButtonContaining(container, 'Values passed to the next form')!

    // Zero-count noise is omitted on every empty section header
    expect(actionsBtn.textContent?.trim()).toBe('Actions, in run order')
    expect(retBtn.textContent?.trim()).toBe('Returned values')
    expect(icBtn.textContent?.trim()).toBe('Values passed to the next form')
    expect(container.textContent).not.toMatch(/\b0 (?:actions|values|controls)\b/)

    // Empty state copy + Add action button
    const actionsPanel = sectionPanel(container, 'Actions, in run order')
    expect(actionsPanel.textContent).toContain('This form runs no actions')
    const addBtn = findButton(actionsPanel, 'Add action')!
    expect(addBtn).toBeDefined()

    // Adding 2 actions, reordering, and removing works cleanly without writing unverified action key
    addBtn.click()
    await settle()
    expect(readFormRequestModel(latest).forms[2]!.actions).toHaveLength(1)
    expect(
      Object.hasOwn(
        readWirePath(latest, ['serviceRequestSteps', 2, 'formActions', 0]).value as Record<
          string,
          unknown
        >,
        'action',
      ),
    ).toBe(false)
    setInputValue(findInputByLabel(actionsPanel, 'Save the result to')!, 'FirstOut')
    await settle()

    findButton(actionsPanel, 'Add action')!.click()
    await settle()
    setInputValue(findInputByLabel(actionsPanel, 'Save the result to')!, 'SecondOut')
    await settle()
    expect(readFormRequestModel(latest).forms[2]!.actions.map((a) => a.mappedTo)).toEqual([
      'FirstOut',
      'SecondOut',
    ])

    findEnabledButton(actionsPanel, 'Move up')!.click()
    await settle()
    expect(readFormRequestModel(latest).forms[2]!.actions.map((a) => a.mappedTo)).toEqual([
      'SecondOut',
      'FirstOut',
    ])

    findButton(actionsPanel, 'Remove action')!.click()
    await settle()
    expect(readFormRequestModel(latest).forms[2]!.actions).toHaveLength(1)
    assertNoFlatRootShadows(latest)
  })

  it('AT4: edits flat Form Request via FamilySchema-resolved WirePatch[] without fabricating serviceRequestSteps', async () => {
    let latest = flatFixture()
    const baseClient = createOfflineStudioClient()
    const getApplicationForms = vi.fn((app: string) => baseClient.getApplicationForms(app))
    const getApplicationVersions = vi.fn((app: string) => baseClient.getApplicationVersions(app))
    const studioClient: StudioReadClient = {
      ...baseClient,
      getApplicationForms,
      getApplicationVersions,
    }

    const { container, settle } = mount(
      <DetailHarness
        initial={latest}
        studioClient={studioClient}
        onSnapshotChange={(next) => {
          latest = next
        }}
      />,
    )

    // LookupField for Form backed by getApplicationForms
    const formInput = findInputByLabel(container, 'Form')!
    formInput.dispatchEvent(new FocusEvent('focus', { bubbles: true }))
    await settle(220)
    expect(getApplicationForms).toHaveBeenCalledWith('P4113')
    findButtonContaining(container, 'Work With Inventory Transfers')!.click()
    await settle()
    expect(latest['formName']).toBe('W4113B')
    expect(latest['formTitle']).toBe('Work With Inventory Transfers')
    expect(Object.hasOwn(latest, 'serviceRequestSteps')).toBe(false)

    // LookupField for Version backed by getApplicationVersions
    const verInput = findInputByLabel(container, 'Version')!
    verInput.dispatchEvent(new FocusEvent('focus', { bubbles: true }))
    await settle(220)
    expect(getApplicationVersions).toHaveBeenCalledWith('P4113')
    findButtonContaining(container, 'ZJDE0002')!.click()
    await settle()
    expect(latest['version']).toBe('ZJDE0002')
    expect(Object.hasOwn(latest, 'serviceRequestSteps')).toBe(false)

    // Flat action edit updates actions[0].value and actions[0].mappedTo without fabricating serviceRequestSteps or formActions
    const before = structuredClone(latest)
    findButtonContaining(container, 'Set 1[20] to M30')!.click()
    await settle()
    const actionsPanel = sectionPanel(container, 'Actions, in run order')
    setInputValue(findInputByLabel(actionsPanel, 'Fixed value')!, 'M40')
    await settle()
    expect(diffWireTrees(before, latest).map((d) => d.path)).toEqual(['actions[0].value'])
    setInputValue(findInputByLabel(actionsPanel, 'Save the result to')!, 'BranchOut')
    await settle()
    expect(readWirePath(latest, ['actions', 0, 'mappedTo']).value).toBe('BranchOut')

    // Returned values toggle writes flat returnControlIDs
    const retPanel = sectionPanel(container, 'Returned values')
    findCheckboxByLabel(retPanel, '1[20]')!.click()
    await settle()
    expect(latest['returnControlIDs']).toBe('1[20]')
    expect(Object.hasOwn(latest, 'serviceRequestSteps')).toBe(false)
    expect(Object.hasOwn(latest, 'formActions')).toBe(false)
  })

  it('AT5: enforces readOnly mode, surfaces getFormSpecs load failures honestly, handles empty forms, and clears optional More options cleanly', async () => {
    // 1. readOnly hides add/remove/move controls and disables inputs/switches/checkboxes
    const roMount = mount(
      <DetailHarness
        initial={sample12Fixture()}
        stepIndex={1}
        formControls={SAMPLE_CONTROLS}
        readOnly
      />,
    )
    expect(findButton(roMount.container, 'Add action')).toBeUndefined()
    expect(findButton(roMount.container, 'Add value')).toBeUndefined()
    expect(findInputByLabel(roMount.container, 'Application')!.disabled).toBe(true)
    expect(findInputByLabel(roMount.container, 'Form')!.disabled).toBe(true)
    expect(findInputByLabel(roMount.container, 'Version')!.disabled).toBe(true)
    expect(findCheckboxByLabel(roMount.container, 'Alpha Name')!.disabled).toBe(true)
    findButtonContaining(roMount.container, 'Request')!.click()
    await roMount.settle()
    expect(findSwitchByLabel(roMount.container, 'Keep forms open between steps')!.disabled).toBe(
      true,
    )

    // 2. getFormSpecs rejection surfaces warning banner rather than silently swallowing error
    const baseClient = createOfflineStudioClient()
    const failingClient: StudioReadClient = {
      ...baseClient,
      getFormSpecs: vi.fn(async () => {
        throw new Error('Form specs endpoint unavailable')
      }),
    }
    const errMount = mount(
      <DetailHarness initial={sample12Fixture()} stepIndex={1} studioClient={failingClient} />,
    )
    await errMount.settle(50)
    expect(errMount.container.textContent).toContain("Couldn't load form controls from JD Edwards")
    expect(errMount.container.textContent).toContain('Form specs endpoint unavailable')

    // 3. Empty serviceRequestSteps renders safely without crashing
    const emptyMount = mount(
      <DetailHarness initial={{ name: 'FR_Empty', serviceRequestSteps: [] }} stepIndex={0} />,
    )
    expect(emptyMount.container.textContent).toContain('Select a form')
    expect(findButtonContaining(emptyMount.container, 'Request')).toBeDefined()
    expect(findButtonContaining(emptyMount.container, 'This form')).toBeUndefined()

    // 4. Clearing numeric & text More options clears wire keys cleanly
    let snap = sample12Fixture()
    const cl = mount(
      <DetailHarness
        initial={snap}
        stepIndex={1}
        onSnapshotChange={(next) => {
          snap = next
        }}
      />,
    )
    findButtonContaining(cl.container, 'Rows and paging')!.click()
    await cl.settle()
    setInputValue(findInputByLabel(cl.container, 'Rows per page')!, '25')
    await cl.settle()
    expect(readFormRequestModel(snap).forms[1]!.flags.pageSize).toBe(25)
    setInputValue(findInputByLabel(cl.container, 'Rows per page')!, '')
    await cl.settle()
    expect(readFormRequestModel(snap).forms[1]!.flags.pageSize).toBeUndefined()
    setInputValue(findInputByLabel(cl.container, 'Output type')!, 'GRID')
    await cl.settle()
    setInputValue(findInputByLabel(cl.container, 'Output type')!, '  ')
    await cl.settle()
    expect(readFormRequestModel(snap).forms[1]!.flags.outputType).toBeUndefined()
  })
})
