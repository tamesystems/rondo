// @vitest-environment happy-dom
import { createRoot, type Handle, type RemixNode } from 'remix/component'
import { afterEach, describe, expect, it, vi } from 'vite-plus/test'

import { requestRender } from '@tamesystems/rondo-ui'

import { parseComponentDocument, type FormRequestDoc } from './component-codecs.ts'
import { FormRequestEditor, type FormRequestEditorProps } from './form-request-editor.tsx'
import {
  patchDeleteFormStep,
  patchInsertFormAction,
  patchInsertFormStep,
  patchMoveFormStep,
  patchToggleReturnControl,
  readFormRequestModel,
} from './form-request-model.ts'
import { applyWirePatches, type WirePatch } from './graph-ir.ts'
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
    vendorUnknownKey: 'keep-me',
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

function emptyFormRequestFixture(): Record<string, unknown> {
  return {
    name: 'SREQ_EmptyForm',
    omwObjectName: 'SREQ_EMPTY',
    serviceRequestSteps: [],
  }
}

function flatFormRequestFixture(): Record<string, unknown> {
  return {
    name: 'FR_Flat',
    application: 'P4113',
    formName: 'W4113A',
    version: 'ZJDE0001',
    actions: [{ controlId: '1[20]', command: 'SetControlValue', value: 'M30' }],
  }
}

const FORM1_CONTROLS: readonly StudioFormControlInfo[] = [
  { controlId: '54', label: 'Package Name', dataType: 'String', editable: true },
  { controlId: '15', label: 'Find Button', dataType: 'Action', editable: false },
]

const FORM2_CONTROLS: readonly StudioFormControlInfo[] = [
  { controlId: '28', label: 'Alpha Name', dataType: 'String', editable: true },
  { controlId: '34', label: 'Tax ID', dataType: 'String', editable: true },
  { controlId: '40', label: 'Address Line 1', dataType: 'String', editable: true },
  { controlId: '12', label: 'OK Button', dataType: 'Action', editable: false },
]

function makeClient(overrides: Partial<StudioReadClient> = {}): StudioReadClient {
  const base = createOfflineStudioClient()
  return {
    ...base,
    mode: 'live',
    environment: 'JDV920',
    ...overrides,
  }
}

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
    settle: async (ms = 30) => {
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

function findButtonContaining(
  container: ParentNode,
  snippet: string,
): HTMLButtonElement | undefined {
  return Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find((b) =>
    (b.textContent ?? '').includes(snippet),
  )
}

function setInputValue(input: HTMLInputElement, value: string): void {
  input.value = value
  input.dispatchEvent(new Event('input', { bubbles: true }))
}

interface HarnessProps {
  readonly initial: Record<string, unknown>
  readonly studioClient: StudioReadClient
  readonly environment?: string | undefined
  readonly readOnly?: boolean | undefined
  readonly canReserve?: boolean | undefined
  readonly onReserve?: (() => void) | undefined
  readonly recorderDoc?: FormRequestDoc | undefined
  readonly onApplyRecorded?: ((nextDoc: FormRequestDoc) => void) | undefined
  readonly onSnapshotChange?:
    | ((next: Record<string, unknown>, patches: readonly WirePatch[]) => void)
    | undefined
}

function EditorHarness(handle: Handle<HarnessProps>) {
  let snapshot = handle.props.initial
  return () => {
    const p = handle.props
    const props: FormRequestEditorProps = {
      rawSnapshot: snapshot,
      studioClient: p.studioClient,
      environment: p.environment ?? 'JDV920',
      readOnly: p.readOnly ?? false,
      canReserve: p.canReserve,
      onReserve: p.onReserve,
      recorderDoc: p.recorderDoc,
      onApplyRecorded: p.onApplyRecorded,
      onPatchWire: (patches) => {
        snapshot = applyWirePatches(snapshot, patches)
        p.onSnapshotChange?.(snapshot, patches)
        requestRender(handle)
      },
    }
    return <FormRequestEditor {...props} />
  }
}

describe('op1-b1b-2-form-editor-shell', () => {
  it.each([
    ['P4113_W4113A', 'P4113_W4113A'],
    ['p4113_W4113A', 'p4113_W4113A'],
    ['W4113A', 'P4113_W4113A'],
  ])(
    'uses one application prefix for %s in the row, detail and control lookup',
    async (formName, id) => {
      const getFormSpecs = vi.fn(async () => FORM1_CONTROLS)
      const { container, settle } = mount(
        <EditorHarness
          initial={{ ...flatFormRequestFixture(), formName }}
          studioClient={makeClient({ getFormSpecs })}
        />,
      )
      await settle()
      const row = container.querySelector('[data-form-step-index] code')
      const header = container.querySelector(
        '[data-form-request-detail] button[aria-controls$="form-sec-body"]',
      )
      expect([row?.textContent, header?.textContent, getFormSpecs.mock.calls]).toEqual([
        id,
        `Form${id}_ZJDE0001`,
        [[id, 'ZJDE0001']],
      ])
    },
  )

  it('shows the application and form when the form title is missing', () => {
    const { container } = mount(
      <EditorHarness initial={flatFormRequestFixture()} studioClient={makeClient()} />,
    )
    const row = container.querySelector('[data-form-step-index]')
    expect(row?.textContent).toContain('P4113 · W4113A')
  })

  it('hides the selected form title row before a title is available', () => {
    const { container } = mount(
      <EditorHarness initial={flatFormRequestFixture()} studioClient={makeClient()} />,
    )
    const target = container.querySelector('[aria-label="Selected form target"]')
    expect(target?.textContent).toContain('Application')
    expect(target?.textContent).not.toContain('Form title')
  })

  it('AT1: renders Sample 12 ordered Forms master list with non-zero action counts, selects Form 2 showing its 6 actions, plus readOnly banner, More options, and Kept as saved', async () => {
    const getFormSpecs = vi.fn(async (formName: string) =>
      formName === 'P01012_W01012A' ? FORM2_CONTROLS : FORM1_CONTROLS,
    )
    const client = makeClient({ getFormSpecs })
    const onReserve = vi.fn()
    const { container, settle } = mount(
      <EditorHarness
        initial={sample12Fixture()}
        studioClient={client}
        readOnly
        canReserve
        onReserve={onReserve}
      />,
    )
    await settle()

    // 5-band surface with read-only notice and Reserve action
    expect(container.querySelector('[data-component-editor-surface]')).not.toBeNull()
    expect(container.textContent).toContain('Reserve this component to make changes')
    findButton(container, 'Reserve')!.click()
    expect(onReserve).toHaveBeenCalledTimes(1)

    // Master pane shows 3 ordered form rows with 1/2/3, titles, font.mono IDs, and non-zero action counts
    const master = container.querySelector<HTMLElement>('[aria-label="Forms"]')!
    expect(master).not.toBeNull()
    const rows = Array.from(master.querySelectorAll<HTMLElement>('[data-form-step-index]'))
    expect(rows).toHaveLength(3)

    expect(rows[0]!.textContent).toContain('1')
    expect(rows[0]!.textContent).toContain('Work With Addresses')
    expect(rows[0]!.querySelector('code')?.textContent).toContain('P01012_W01012B')
    expect(rows[0]!.textContent).toContain('4 actions')

    expect(rows[1]!.textContent).toContain('2')
    expect(rows[1]!.textContent).toContain('Address Book Revision')
    expect(rows[1]!.querySelector('code')?.textContent).toContain('P01012_W01012A')
    expect(rows[1]!.textContent).toContain('6 actions')

    expect(rows[2]!.textContent).toContain('3')
    expect(rows[2]!.textContent).toContain('Confirmation')
    expect(rows[2]!.querySelector('code')?.textContent).toContain('P01012_W01012C')
    expect(rows[2]!.textContent).not.toContain('0 action')

    // Form 1 is selected initially; clicking Form 2 selects Form 2 in the Detail pane showing its 6 actions
    expect(rows[0]!.querySelector('button[aria-pressed="true"]')).not.toBeNull()
    rows[1]!.querySelector<HTMLButtonElement>('button[aria-pressed]')!.click()
    await settle()

    expect(rows[1]!.querySelector('button[aria-pressed="true"]')).not.toBeNull()
    const detail = container.querySelector<HTMLElement>('[data-form-request-detail]')!
    expect(detail).not.toBeNull()
    expect(detail.textContent).toContain('Address Book Revision')
    for (const sentence of [
      'Set 28 from AlphaName',
      'Set 34 from TaxId',
      'Set 40 from Address1',
      'Set 42 from City',
      'Set 44 from Postal',
      'Press OK',
    ]) {
      expect(findButtonContaining(detail, sentence)).toBeDefined()
    }

    // Collapsed More options and Kept as saved section render in Band 5
    expect(container.querySelector('[data-form-request-more]')).not.toBeNull()
    expect(
      container.querySelector(
        '[aria-label="Can\'t be changed in Rondo. Saved to JD Edwards as it is."]',
      ),
    ).not.toBeNull()
  })

  it('AT2: renders searchable 3rd pane Form controls emitting patchInsertFormAction/patchToggleReturnControl, discards stale replies, shows warning Banner with Try again on failure, and displays Sample data when offline', async () => {
    // 1. Searchable Form controls + Add an action for this control + Return this control
    let snap = sample12Fixture()
    const patchesLog: Array<readonly WirePatch[]> = []
    const getFormSpecs = vi.fn(async (formName: string) =>
      formName === 'P01012_W01012A' ? FORM2_CONTROLS : FORM1_CONTROLS,
    )
    const client = makeClient({ getFormSpecs })
    const m = mount(
      <EditorHarness
        initial={snap}
        studioClient={client}
        onSnapshotChange={(next, patches) => {
          snap = next
          patchesLog.push(patches)
        }}
      />,
    )
    await m.settle()

    // Select Form 2 to load FORM2_CONTROLS
    const master = m.container.querySelector<HTMLElement>('[aria-label="Forms"]')!
    master
      .querySelectorAll<HTMLButtonElement>('[data-form-step-index] button[aria-pressed]')[1]!
      .click()
    await m.settle()
    expect(getFormSpecs).toHaveBeenCalledWith('P01012_W01012A', 'ZJDE0001')

    const aside = m.container.querySelector<HTMLElement>('[aria-label="Form controls"]')!
    expect(aside).not.toBeNull()
    expect(aside.textContent).toContain('Form controls')
    expect(aside.querySelector('[data-control-id="28"]')).not.toBeNull()
    expect(aside.querySelector('[data-control-id="34"]')).not.toBeNull()

    // Search narrows the controls list and Clear filter restores it
    const search = aside.querySelector<HTMLInputElement>('input[type="search"]')!
    expect(search).not.toBeNull()
    setInputValue(search, 'Tax')
    await m.settle()
    expect(aside.querySelector('[data-control-id="34"]')).not.toBeNull()
    expect(aside.querySelector('[data-control-id="28"]')).toBeNull()

    setInputValue(search, 'ZZZZ')
    await m.settle()
    expect(aside.textContent).toContain('No controls match')
    findButton(aside, 'Clear filter')!.click()
    await m.settle()
    expect(aside.querySelector('[data-control-id="34"]')).not.toBeNull()

    // Click Add an action for this control on control 34 -> emits patchInsertFormAction
    const row34 = aside.querySelector<HTMLElement>('[data-control-id="34"]')!
    const expectedAddAction = patchInsertFormAction(snap, 1, { controlId: '34', title: 'Tax ID' })
    findButton(row34, 'Add an action for this control')!.click()
    await m.settle()
    expect(patchesLog.at(-1)).toEqual(expectedAddAction)
    expect(readFormRequestModel(snap).forms[1]!.actions).toHaveLength(7)
    assertNoFlatRootShadows(snap)

    // Click Return this control on control 34 -> emits patchToggleReturnControl(true), then (false)
    const expectedReturnOn = patchToggleReturnControl(snap, 1, '34', true)
    findButton(row34, 'Return this control')!.click()
    await m.settle()
    expect(patchesLog.at(-1)).toEqual(expectedReturnOn)
    expect(readFormRequestModel(snap).forms[1]!.returnControlIds).toEqual(['34'])

    const expectedReturnOff = patchToggleReturnControl(snap, 1, '34', false)
    findButton(
      aside.querySelector<HTMLElement>('[data-control-id="34"]')!,
      'Return this control',
    )!.click()
    await m.settle()
    expect(patchesLog.at(-1)).toEqual(expectedReturnOff)
    expect(readFormRequestModel(snap).forms[1]!.returnControlIds).toEqual([])
    assertNoFlatRootShadows(snap)

    // 2. Stale reply guard: Form 1 resolves AFTER Form 2 has already taken over
    let resolveForm1: ((c: readonly StudioFormControlInfo[]) => void) | undefined
    let resolveForm2: ((c: readonly StudioFormControlInfo[]) => void) | undefined
    const racingClient = makeClient({
      getFormSpecs: vi.fn((formName: string) => {
        if (formName === 'P01012_W01012B') {
          return new Promise<readonly StudioFormControlInfo[]>((res) => {
            resolveForm1 = res
          })
        }
        return new Promise<readonly StudioFormControlInfo[]>((res) => {
          resolveForm2 = res
        })
      }),
    })
    const stale = mount(<EditorHarness initial={sample12Fixture()} studioClient={racingClient} />)
    await stale.settle()

    // Switch to Form 2 while Form 1 is in flight
    stale.container
      .querySelectorAll<HTMLButtonElement>('[data-form-step-index] button[aria-pressed]')[1]!
      .click()
    await stale.settle()

    // Resolve Form 2 first, then resolve stale Form 1 -> Form 1 controls must NOT overwrite Form 2
    resolveForm2!(FORM2_CONTROLS)
    await stale.settle()
    const staleAside = stale.container.querySelector<HTMLElement>('[aria-label="Form controls"]')!
    expect(staleAside.querySelector('[data-control-id="28"]')).not.toBeNull()

    resolveForm1!(FORM1_CONTROLS)
    await stale.settle()
    expect(staleAside.querySelector('[data-control-id="28"]')).not.toBeNull()
    expect(staleAside.querySelector('[data-control-id="54"]')).toBeNull()

    // 3. Failure shows Banner tone="warning" with Try again and expandable raw error; Try again recovers
    let shouldFail = true
    const flakySpecs = vi.fn(async () => {
      if (shouldFail) {
        throw new Error('AIS form metadata unavailable')
      }
      return FORM1_CONTROLS
    })
    const failClient = makeClient({ getFormSpecs: flakySpecs })
    const failed = mount(<EditorHarness initial={sample12Fixture()} studioClient={failClient} />)
    await failed.settle()

    expect(failed.container.querySelector('[role="status"]')).not.toBeNull()
    expect(failed.container.textContent).toContain("Couldn't load controls for P01012_W01012B")
    const retryBtn = findButton(failed.container, 'Try again')!
    expect(retryBtn).toBeDefined()

    // Error details toggle
    findButton(failed.container, 'Show error details')!.click()
    await failed.settle()
    expect(failed.container.textContent).toContain('AIS form metadata unavailable')

    // Saved form actions remain intact while failed
    expect(
      findButtonContaining(failed.container, 'Set Package Name from Package_Name'),
    ).toBeDefined()

    // Clicking Try again recovers
    shouldFail = false
    retryBtn.click()
    await failed.settle()
    expect(flakySpecs).toHaveBeenCalledTimes(2)
    expect(
      failed.container.querySelector('[aria-label="Form controls"] [data-control-id="54"]'),
    ).not.toBeNull()
    expect(findButton(failed.container, 'Try again')).toBeUndefined()

    // 4. Offline studioClient shows Sample data badge
    const off = mount(
      <EditorHarness initial={sample12Fixture()} studioClient={createOfflineStudioClient()} />,
    )
    await off.settle()
    expect(off.container.textContent).toContain('Sample data')
  })

  it('AT3: Master list Add form, Move up/Move down buttons, Alt+ArrowUp/Alt+ArrowDown keys, and Remove form emit patchInsertFormStep, patchMoveFormStep, and patchDeleteFormStep cleanly', async () => {
    let snap = sample12Fixture()
    const patchesLog: Array<readonly WirePatch[]> = []
    const client = makeClient({ getFormSpecs: vi.fn(async () => FORM1_CONTROLS) })
    const m = mount(
      <EditorHarness
        initial={snap}
        studioClient={client}
        onSnapshotChange={(next, patches) => {
          snap = next
          patchesLog.push(patches)
        }}
      />,
    )
    await m.settle()

    const master = () => m.container.querySelector<HTMLElement>('[aria-label="Forms"]')!
    const stepRow = (i: number) =>
      master().querySelector<HTMLElement>(`[data-form-step-index="${i}"]`)!

    // 1. Add form inserts right after the selected form (Form 1 -> index 1)
    const expectedAdd = patchInsertFormStep(snap, undefined, 1)
    findButton(master(), 'Add form')!.click()
    await m.settle()
    expect(patchesLog.at(-1)).toEqual(expectedAdd)
    expect(readFormRequestModel(snap).forms).toHaveLength(4)
    expect(stepRow(1).querySelector('button[aria-pressed="true"]')).not.toBeNull()
    assertNoFlatRootShadows(snap)

    // 2. Move down button on row 1 -> moves index 1 to index 2
    const expectedDown = patchMoveFormStep(snap, 1, 2)
    findButton(stepRow(1), 'Move down')!.click()
    await m.settle()
    expect(patchesLog.at(-1)).toEqual(expectedDown)
    expect(stepRow(2).querySelector('button[aria-pressed="true"]')).not.toBeNull()
    assertNoFlatRootShadows(snap)

    // 3. Move up button on row 2 -> moves index 2 back to index 1
    const expectedUp = patchMoveFormStep(snap, 2, 1)
    findButton(stepRow(2), 'Move up')!.click()
    await m.settle()
    expect(patchesLog.at(-1)).toEqual(expectedUp)
    expect(stepRow(1).querySelector('button[aria-pressed="true"]')).not.toBeNull()
    assertNoFlatRootShadows(snap)

    // 4. Alt+ArrowDown and Alt+ArrowUp keyboard reorder on row 1
    const expectedKeyDown = patchMoveFormStep(snap, 1, 2)
    stepRow(1)
      .querySelector<HTMLButtonElement>('button[aria-pressed]')!
      .dispatchEvent(
        new KeyboardEvent('keydown', { key: 'ArrowDown', altKey: true, bubbles: true }),
      )
    await m.settle()
    expect(patchesLog.at(-1)).toEqual(expectedKeyDown)
    expect(stepRow(2).querySelector('button[aria-pressed="true"]')).not.toBeNull()

    const expectedKeyUp = patchMoveFormStep(snap, 2, 1)
    stepRow(2)
      .querySelector<HTMLButtonElement>('button[aria-pressed]')!
      .dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', altKey: true, bubbles: true }))
    await m.settle()
    expect(patchesLog.at(-1)).toEqual(expectedKeyUp)
    expect(stepRow(1).querySelector('button[aria-pressed="true"]')).not.toBeNull()

    // 5. Remove form button on row 1 -> emits patchDeleteFormStep(snap, 1)
    const expectedDel = patchDeleteFormStep(snap, 1)
    findButton(stepRow(1), 'Remove form')!.click()
    await m.settle()
    expect(patchesLog.at(-1)).toEqual(expectedDel)
    expect(readFormRequestModel(snap).forms).toHaveLength(3)
    assertNoFlatRootShadows(snap)
  })

  it('AT4: renders empty Form Request guidance with Add form and zero zero-count noise, supports FormRecorderPanel, and hides step reorder/add buttons on flat Form Request', async () => {
    // 1. Empty Form Request (serviceRequestSteps: [])
    let emptySnap = emptyFormRequestFixture()
    const emptyPatches: Array<readonly WirePatch[]> = []
    const getFormSpecs = vi.fn(async () => FORM1_CONTROLS)
    const client = makeClient({ getFormSpecs })

    const parsed = parseComponentDocument('form_request', flatFormRequestFixture(), 'FR_Flat')
    const recorderDoc = parsed.kind === 'form_request' ? parsed : undefined
    const onApplyRecorded = vi.fn()

    const m = mount(
      <EditorHarness
        initial={emptySnap}
        studioClient={client}
        recorderDoc={recorderDoc}
        onApplyRecorded={onApplyRecorded}
        onSnapshotChange={(next, patches) => {
          emptySnap = next
          emptyPatches.push(patches)
        }}
      />,
    )
    await m.settle()

    const master = m.container.querySelector<HTMLElement>('[aria-label="Forms"]')!
    expect(master).not.toBeNull()
    expect(master.textContent).toContain('No forms yet. Add the first form this request opens')
    expect(master.textContent).not.toContain('0 form')
    expect(master.textContent).not.toContain('0 action')
    expect(getFormSpecs).not.toHaveBeenCalled()

    // FormRecorderPanel is available when recorderDoc + onApplyRecorded are provided
    expect(m.container.querySelector('[aria-label="Interactive E1 Form Recorder"]')).not.toBeNull()
    expect(findButton(m.container, 'Record Live Form')).toBeDefined()

    // Clicking Add form emits patchInsertFormStep and adds the first form
    const expectedFirst = patchInsertFormStep(emptySnap, undefined, 0)
    findButton(master, 'Add form')!.click()
    await m.settle()
    expect(emptyPatches.at(-1)).toEqual(expectedFirst)
    expect(readFormRequestModel(emptySnap).forms).toHaveLength(1)

    // 2. Flat Form Request renders its single form without step Add/Move/Remove buttons
    const flat = mount(<EditorHarness initial={flatFormRequestFixture()} studioClient={client} />)
    await flat.settle()
    const flatMaster = flat.container.querySelector<HTMLElement>('[aria-label="Forms"]')!
    expect(flatMaster.querySelectorAll('[data-form-step-index]')).toHaveLength(1)
    expect(flatMaster.querySelector('code')?.textContent).toBe('P4113_W4113A')
    expect(flatMaster.textContent).toContain('1 action')
    expect(findButton(flatMaster, 'Add form')).toBeUndefined()
    expect(findButton(flatMaster, 'Move up')).toBeUndefined()
    expect(findButton(flatMaster, 'Remove form')).toBeUndefined()
  })

  it('AT5: covers loading/loaded status lines, empty controls returned, error details hide, boundary keydown/move/delete selection tracking, and readOnly hiding', async () => {
    // 1. Loading status line -> Loaded from JDV920 + empty controls message + Hide error details
    let resolveSpecs: ((c: readonly StudioFormControlInfo[]) => void) | undefined
    const pendingClient = makeClient({
      getFormSpecs: vi.fn(
        () =>
          new Promise<readonly StudioFormControlInfo[]>((res) => {
            resolveSpecs = res
          }),
      ),
    })
    const loadingMount = mount(
      <EditorHarness initial={sample12Fixture()} studioClient={pendingClient} />,
    )
    expect(loadingMount.container.textContent).toContain('Checking against JD Edwards…')
    resolveSpecs!([])
    await loadingMount.settle()
    expect(loadingMount.container.textContent).toContain('Loaded from JDV920')
    expect(loadingMount.container.textContent).toContain('No controls returned for P01012_W01012B')

    // 2. readOnly hides step actions, Add form, controls actions, and FormRecorderPanel
    const parsed = parseComponentDocument('form_request', flatFormRequestFixture(), 'FR_Flat')
    const recorderDoc = parsed.kind === 'form_request' ? parsed : undefined
    const roClient = makeClient({ getFormSpecs: vi.fn(async () => FORM1_CONTROLS) })
    const roMount = mount(
      <EditorHarness
        initial={sample12Fixture()}
        studioClient={roClient}
        readOnly
        recorderDoc={recorderDoc}
        onApplyRecorded={vi.fn()}
      />,
    )
    await roMount.settle()
    expect(findButton(roMount.container, 'Add form')).toBeUndefined()
    expect(findButton(roMount.container, 'Move up')).toBeUndefined()
    expect(findButton(roMount.container, 'Move down')).toBeUndefined()
    expect(findButton(roMount.container, 'Remove form')).toBeUndefined()
    expect(findButton(roMount.container, 'Add an action for this control')).toBeUndefined()
    expect(findButton(roMount.container, 'Return this control')).toBeUndefined()
    expect(
      roMount.container.querySelector('[aria-label="Interactive E1 Form Recorder"]'),
    ).toBeNull()

    // 3. Selection tracking when moving/deleting another row, Choose a form fallback, and boundary no-ops
    let snap = sample12Fixture()
    const patchesLog: Array<readonly WirePatch[]> = []
    const client = makeClient({ getFormSpecs: vi.fn(async () => FORM1_CONTROLS) })
    const m = mount(
      <EditorHarness
        initial={snap}
        studioClient={client}
        onSnapshotChange={(next, patches) => {
          snap = next
          patchesLog.push(patches)
        }}
      />,
    )
    await m.settle()
    const master = () => m.container.querySelector<HTMLElement>('[aria-label="Forms"]')!
    const stepRow = (i: number) =>
      master().querySelector<HTMLElement>(`[data-form-step-index="${i}"]`)!

    // Non-Alt ArrowDown and out-of-bounds Alt+ArrowUp on row 0 emit nothing
    const beforeCount = patchesLog.length
    stepRow(0)
      .querySelector<HTMLButtonElement>('button[aria-pressed]')!
      .dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))
    stepRow(0)
      .querySelector<HTMLButtonElement>('button[aria-pressed]')!
      .dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', altKey: true, bubbles: true }))
    await m.settle()
    expect(patchesLog).toHaveLength(beforeCount)

    // Row 0 is selected; moving row 1 up shifts selection from 0 to 1
    findButton(stepRow(1), 'Move up')!.click()
    await m.settle()
    expect(stepRow(1).querySelector('button[aria-pressed="true"]')).not.toBeNull()

    // Row 1 is selected; deleting row 0 decrements selection to 0
    findButton(stepRow(0), 'Remove form')!.click()
    await m.settle()
    expect(stepRow(0).querySelector('button[aria-pressed="true"]')).not.toBeNull()

    // Adding a blank form displays Choose a form and switches controls pane to Choose a form guidance
    findButton(master(), 'Add form')!.click()
    await m.settle()
    expect(stepRow(1).textContent).toContain('Choose a form')
    expect(m.container.textContent).toContain('Choose a form to see its controls')

    // 4. Error details Show / Hide toggle
    const errClient = makeClient({
      getFormSpecs: vi.fn(async () => {
        throw new Error('HTTP 503 metadata down')
      }),
    })
    const errMount = mount(<EditorHarness initial={sample12Fixture()} studioClient={errClient} />)
    await errMount.settle()
    findButton(errMount.container, 'Show error details')!.click()
    await errMount.settle()
    expect(errMount.container.textContent).toContain('HTTP 503 metadata down')
    findButton(errMount.container, 'Hide error details')!.click()
    await errMount.settle()
    expect(errMount.container.textContent).not.toContain('HTTP 503 metadata down')
  })
})
