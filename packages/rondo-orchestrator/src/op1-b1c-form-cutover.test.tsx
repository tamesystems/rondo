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
import {
  patchInsertFormAction,
  patchInsertFormStep,
  patchToggleReturnControl,
  readFormRequestModel,
} from './form-request-model.ts'
import { OrchestratorStudio } from './OrchestratorStudio.tsx'
import { createOfflineStudioClient } from './sample-studio.ts'
import type { StudioFormControlInfo, StudioReadClient } from './studio-client.ts'
import type { UdoCatalogItem } from './udo-catalog.ts'

// happy-dom cannot parse `@layer` rules inserted by Remix `css()`.
CSSStyleSheet.prototype.insertRule = () => 0

const P01012_CONTROLS: readonly StudioFormControlInfo[] = [
  { controlId: '54', label: 'Package Name', dataType: 'String', editable: true },
  { controlId: '28', label: 'Alpha Name', dataType: 'String', editable: true },
  { controlId: '15', label: 'Find', dataType: 'Button', editable: false },
]

const P4113_CONTROLS: readonly StudioFormControlInfo[] = [
  { controlId: '1[20]', label: 'Branch/Plant', dataType: 'String', editable: true },
  { controlId: '1[22]', label: 'Item Number', dataType: 'String', editable: true },
]

function sample12Snapshot(): Record<string, unknown> {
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

function flatFormRequestSnapshot(): Record<string, unknown> {
  return {
    name: 'SREQ_P4113_Flat',
    application: 'P4113',
    formName: 'W4113A',
    version: 'ZJDE0001',
    returnControlIDs: '1[20]',
    actions: [{ controlId: '1[20]', command: 'SetControlValue', value: 'M30' }],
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
    settle: async (ms = 35) => {
      await new Promise((r) => setTimeout(r, ms))
      root.flush()
    },
  }
}

function findButton(container: ParentNode, text: string): HTMLButtonElement | undefined {
  return Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find(
    (b) => b.getAttribute('aria-label') === text || b.textContent?.trim() === text,
  )
}

function parseFormDoc(snapshot: Readonly<Record<string, unknown>>, fallbackName: string) {
  const parsed = parseComponentDocument('form_request', snapshot, fallbackName)
  if (parsed.kind !== 'form_request') {
    throw new Error('Expected form_request document')
  }
  return parsed
}

interface PanelHarnessProps {
  readonly initial: Record<string, unknown>
  readonly studioClient: StudioReadClient
  readonly mode: 'patchWire' | 'fallbackOnChange'
  readonly readOnly?: boolean | undefined
  readonly onPatches?: ((patches: readonly WirePatch[]) => void) | undefined
  readonly onDocChange?: ((next: EditableComponentCodecDocument) => void) | undefined
}

function PanelHarness(handle: Handle<PanelHarnessProps>) {
  const initialName = handle.props.initial['name']
  let doc: EditableComponentCodecDocument = parseFormDoc(
    handle.props.initial,
    typeof initialName === 'string' ? initialName : 'SREQ_FORM_TEST',
  )
  return () => {
    const p = handle.props
    const props: ComponentEditorPanelProps = {
      doc,
      studioClient: p.studioClient,
      environment: 'JDV920',
      readOnly: p.readOnly,
      onChange: (next) => {
        doc = next
        p.onDocChange?.(next)
        requestRender(handle)
      },
      ...(p.mode === 'patchWire'
        ? {
            onPatchWire: (patches) => {
              p.onPatches?.(patches)
              doc = parseFormDoc(applyWirePatches(doc.rawSnapshot, patches), doc.name)
              requestRender(handle)
            },
          }
        : {}),
      captureEditTicket: () => ({
        sessionId: 1,
        docLoadId: 1,
        family: 'form_request',
        omwObjectName: doc.name,
        revision: 0,
      }),
      isEditTicketCurrent: () => true,
      commitComponentEditWithTicket: () => 'applied',
    }
    return <ComponentEditorPanel {...props} />
  }
}

describe('op1-b1c-form-cutover', () => {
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

  it('AT1: OrchestratorStudio renders FormRequestEditor directly for Sample 12 with 3 forms (4, 6, 0 actions), single surface, and live controls without legacy UI', async () => {
    const base = createOfflineStudioClient()
    const sample12Item: UdoCatalogItem = {
      componentId: 'form_request',
      udoType: 'SREQ',
      udoSubtype: 'FORM_REQUEST',
      omwObjectName: 'SREQ_12JDE',
      name: 'SREQ_MultiForm',
      description: 'Three-form address update',
      productCode: '01',
      group: 'Shared',
      lifecycle: 'shared',
    }
    const getFormSpecs = vi.fn(async () => P01012_CONTROLS)
    const studioClient: StudioReadClient = {
      ...base,
      listComponentTree: async (componentId) =>
        componentId === 'form_request' ? [sample12Item] : base.listComponentTree(componentId),
      getSingleUdo: async (udoType, omwObjectName) =>
        omwObjectName === 'SREQ_12JDE'
          ? {
              omwObjectName: 'SREQ_12JDE',
              name: 'SREQ_MultiForm',
              udoType,
              description: 'Three-form address update',
              productCode: '01',
              lifecycle: 'shared',
              metaData: sample12Snapshot(),
              rawEnvelope: {},
            }
          : base.getSingleUdo(udoType, omwObjectName),
      getFormSpecs,
    }

    const { container, settle } = mount(<OrchestratorStudio studioClient={studioClient} />)
    await settle()

    const select = container.querySelector<HTMLSelectElement>('#orch-component-type')
    expect(select).not.toBeNull()
    select!.value = 'form_request'
    select!.dispatchEvent(new Event('change', { bubbles: true }))
    await settle(60)

    // FormRequestEditor renders directly with exactly one 5-band surface and zero legacy text.
    expect(container.querySelectorAll('[data-component-editor-surface]')).toHaveLength(1)
    expect(container.textContent).not.toContain('Form Request Configuration')
    expect(container.textContent).not.toContain('Lookup Forms')
    expect(container.textContent).not.toContain('Lookup Controls')

    // Master list shows all 3 Sample 12 forms with 4, 6, and omitted 0 action counts.
    const master = container.querySelector<HTMLElement>('[data-form-request-master]')
    expect(master).not.toBeNull()
    const steps = Array.from(master!.querySelectorAll<HTMLElement>('[data-form-step-index]'))
    expect(steps).toHaveLength(3)
    expect(steps[0]!.textContent).toContain('Work With Addresses')
    expect(steps[0]!.textContent).toContain('4 actions')
    expect(steps[1]!.textContent).toContain('Address Book Revision')
    expect(steps[1]!.textContent).toContain('6 actions')
    expect(steps[2]!.textContent).toContain('Confirmation')
    expect(steps[2]!.textContent).not.toContain('0 actions')

    // Controls pane loads specs for Form 1 and Detail renders selected form actions.
    expect(container.querySelector('[data-form-request-detail]')).not.toBeNull()
    expect(container.querySelector('[data-form-request-controls]')).not.toBeNull()
    expect(getFormSpecs).toHaveBeenCalledWith('P01012_W01012B', 'ZJDE0001')
    expect(container.querySelector('[data-control-id="54"]')).not.toBeNull()

    // Selecting Form 3 shows empty action guidance cleanly.
    steps[2]!.querySelector<HTMLButtonElement>('button')!.click()
    await settle()
    expect(container.querySelector('[data-form-request-detail]')!.textContent).toContain(
      'This form runs no actions',
    )

    // Editing through OrchestratorStudio commits WirePatch[] into the active workbench draft.
    findButton(master!, 'Add form')!.click()
    await settle()
    expect(master!.querySelectorAll('[data-form-step-index]')).toHaveLength(4)
  })

  it('AT2: ComponentEditorPanel emits WirePatch[] via onPatchWire for Sample 12, falls back to applyWirePatches + parseComponentDocument + onChange when omitted, supports flat docs + FormRecorderPanel, and removes legacy code', async () => {
    const client: StudioReadClient = {
      ...createOfflineStudioClient(),
      mode: 'live',
      environment: 'FALLBACK_ENV',
      getFormSpecs: vi.fn(async (formName: string) =>
        formName.startsWith('P4113') ? P4113_CONTROLS : P01012_CONTROLS,
      ),
    }

    // 1. Sample 12 with onPatchWire supplied: emits WirePatch[] without calling onChange.
    const sample12Initial = sample12Snapshot()
    const emittedPatches: Array<readonly WirePatch[]> = []
    const onChangeSpy = vi.fn()
    const patched = mount(
      <PanelHarness
        initial={sample12Initial}
        studioClient={client}
        mode="patchWire"
        onPatches={(ps) => emittedPatches.push(ps)}
        onDocChange={onChangeSpy}
      />,
    )
    await patched.settle()
    expect(patched.container.querySelectorAll('[data-component-editor-surface]')).toHaveLength(1)
    expect(patched.container.querySelectorAll('[data-form-step-index]')).toHaveLength(3)
    expect(patched.container.textContent).toContain('Loaded from JDV920')

    const alphaRow = patched.container.querySelector<HTMLElement>('[data-control-id="28"]')!
    expect(alphaRow).not.toBeNull()
    findButton(alphaRow, 'Add an action for this control')!.click()
    await patched.settle()
    expect(emittedPatches.at(-1)).toEqual(
      patchInsertFormAction(sample12Initial, 0, { controlId: '28', title: 'Alpha Name' }),
    )
    expect(onChangeSpy).not.toHaveBeenCalled()

    const afterAddAct = applyWirePatches(sample12Initial, emittedPatches.at(-1)!)
    findButton(alphaRow, 'Return this control')!.click()
    await patched.settle()
    expect(emittedPatches.at(-1)).toEqual(patchToggleReturnControl(afterAddAct, 0, '28', true))
    expect(onChangeSpy).not.toHaveBeenCalled()

    const afterRet = applyWirePatches(afterAddAct, emittedPatches.at(-1)!)
    findButton(patched.container, 'Add form')!.click()
    await patched.settle()
    expect(emittedPatches.at(-1)).toEqual(patchInsertFormStep(afterRet, undefined, 1))
    expect(onChangeSpy).not.toHaveBeenCalled()

    // 2. Sample 12 with onPatchWire omitted: falls back to applyWirePatches + parseComponentDocument + onChange.
    const fallbackDocs: EditableComponentCodecDocument[] = []
    const fallback = mount(
      <PanelHarness
        initial={sample12Snapshot()}
        studioClient={client}
        mode="fallbackOnChange"
        onDocChange={(next) => fallbackDocs.push(next)}
      />,
    )
    await fallback.settle()
    expect(fallback.container.querySelectorAll('[data-component-editor-surface]')).toHaveLength(1)
    findButton(fallback.container, 'Add form')!.click()
    await fallback.settle()
    expect(fallbackDocs.length).toBeGreaterThanOrEqual(1)
    const fallbackNext = fallbackDocs.at(-1)!
    expect(fallbackNext.kind).toBe('form_request')
    expect(readFormRequestModel(fallbackNext.rawSnapshot).forms).toHaveLength(4)
    expect(fallbackNext.rawSnapshot['vendorUnknownKey']).toBe('keep-me')

    // 3. Flat form_request with onPatchWire omitted: preserves flat shape and wires FormRecorderPanel.
    const flatDocs: EditableComponentCodecDocument[] = []
    const flat = mount(
      <PanelHarness
        initial={flatFormRequestSnapshot()}
        studioClient={client}
        mode="fallbackOnChange"
        onDocChange={(next) => flatDocs.push(next)}
      />,
    )
    await flat.settle()
    expect(flat.container.querySelectorAll('[data-component-editor-surface]')).toHaveLength(1)
    expect(findButton(flat.container, 'Record Live Form')).toBeDefined()
    const itemCtrlRow = flat.container.querySelector<HTMLElement>('[data-control-id="1[22]"]')!
    expect(itemCtrlRow).not.toBeNull()
    findButton(itemCtrlRow, 'Return this control')!.click()
    await flat.settle()
    expect(flatDocs.length).toBeGreaterThanOrEqual(1)
    expect(readFormRequestModel(flatDocs.at(-1)!.rawSnapshot).forms[0]?.returnControlIds).toEqual([
      '1[20]',
      '1[22]',
    ])
    expect(Object.hasOwn(flatDocs.at(-1)!.rawSnapshot, 'serviceRequestSteps')).toBe(false)

    // 4. readOnly propagates cleanly and hides Add form + FormRecorderPanel.
    const readOnlyView = mount(
      <PanelHarness
        initial={sample12Snapshot()}
        studioClient={client}
        mode="patchWire"
        readOnly={true}
      />,
    )
    await readOnlyView.settle()
    expect(findButton(readOnlyView.container, 'Add form')).toBeUndefined()
    expect(findButton(readOnlyView.container, 'Record Live Form')).toBeUndefined()

    // 5. ComponentEditorPanel.tsx contains zero legacy inline form_request editor code.
    const source = readFileSync(resolve(import.meta.dirname, 'ComponentEditorPanel.tsx'), 'utf8')
    expect(source).not.toContain('renderFormRequestEditor')
    expect(source).not.toContain('renderFormActionsList')
    expect(source).not.toContain('renderFormSchemaPickers')
    expect(source).not.toContain('Form Request Configuration')
    expect(source).not.toContain('Lookup Forms')
    expect(source).not.toContain('Lookup Controls')
    expect(source).not.toContain('appForms')
    expect(source).not.toContain('formControls')
    expect(source).not.toContain('FormRecorderPanel')
  })
})
