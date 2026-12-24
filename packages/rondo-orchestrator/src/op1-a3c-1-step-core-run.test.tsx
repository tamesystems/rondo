// @vitest-environment happy-dom
import { createRoot } from 'remix/component'
import { afterEach, beforeEach, describe, expect, it } from 'vite-plus/test'
import { installTestWebLocks } from './test/web-locks.ts'

import {
  createOfflineStudioClient,
  createOfflineStudioWriteClient,
  serializeOrchestrationMetadata,
  type StudioComponentId,
  type StudioReadClient,
  type StudioWriteClient,
  type UdoCatalogItem,
} from './index.ts'
import { optionMatches } from './inspector-primitives.tsx'
import { OrchestratorStudio } from './OrchestratorStudio.tsx'
import { STEP_OPTIONS } from './step-inspector.tsx'

// happy-dom cannot parse `@layer` rules inserted by Remix `css()`.
CSSStyleSheet.prototype.insertRule = () => 0

let root: ReturnType<typeof createRoot> | undefined
let restoreLocks: (() => void) | undefined
beforeEach(() => {
  restoreLocks = installTestWebLocks()
})
afterEach(() => {
  restoreLocks?.()
  restoreLocks = undefined
  root?.dispose()
  root = undefined
  document.body.replaceChildren()
  localStorage.clear()
})

const DUP_DATA_REQUESTS: readonly UdoCatalogItem[] = [
  {
    componentId: 'data_request',
    udoType: 'SREQ',
    udoSubtype: 'DATA_REQUEST',
    omwObjectName: 'SREQ_260101010',
    name: 'F41021 Availability',
    description: 'Primary warehouse lot availability query.',
    productCode: '41',
    group: 'Shared',
    lifecycle: 'shared',
  },
  {
    componentId: 'data_request',
    udoType: 'SREQ',
    udoSubtype: 'DATA_REQUEST',
    omwObjectName: 'SREQ_260101019',
    name: 'F41021 Availability',
    description: 'Secondary overflow warehouse availability query.',
    productCode: '41',
    group: 'Shared',
    lifecycle: 'shared',
  },
]

const SAMPLE_RULES: readonly UdoCatalogItem[] = [
  {
    componentId: 'rule',
    udoType: 'RULE',
    udoSubtype: 'RULE',
    omwObjectName: 'RULE_260101011',
    name: 'Lot Active Check',
    description: 'Continues while remaining quantity is positive.',
    productCode: '41',
    group: 'Shared',
    lifecycle: 'shared',
  },
]

interface MountOptions {
  readonly lifecycle?: 'reserved' | 'shared'
  readonly stateful?: boolean
  readonly inputs?: readonly Record<string, unknown>[]
  readonly steps?: readonly Record<string, unknown>[]
  readonly trees?: Readonly<Partial<Record<StudioComponentId, readonly UdoCatalogItem[]>>>
}

async function mountStudio(opts: MountOptions = {}) {
  Object.defineProperty(window, 'innerWidth', { value: 1440, configurable: true })
  const base = createOfflineStudioClient()
  const queriedFamilies: StudioComponentId[] = []
  const savedSnapshots: Readonly<Record<string, unknown>>[] = []

  const readClient: StudioReadClient = {
    ...base,
    async listComponentTree(family) {
      queriedFamilies.push(family)
      if (opts.trees && family in opts.trees) {
        return opts.trees[family] ?? []
      }
      return base.listComponentTree(family)
    },
    async getSingleUdo(udoType, id) {
      const single = await base.getSingleUdo(udoType, id)
      if (id !== 'ORCH_260101001') {
        return single
      }
      return {
        ...single,
        lifecycle: opts.lifecycle ?? 'reserved',
        metaData: {
          ...single.metaData,
          stateful: opts.stateful ?? false,
          ...(opts.inputs ? { inputTypes: opts.inputs } : {}),
          ...(opts.steps ? { orchestrationSteps: opts.steps } : {}),
        },
      }
    },
  }

  const baseWrite = createOfflineStudioWriteClient()
  const writeClient: StudioWriteClient = {
    ...baseWrite,
    async saveUdo(udoType, doc, subType, saveOpts) {
      savedSnapshots.push(saveOpts?.metaData ?? serializeOrchestrationMetadata(doc))
      return baseWrite.saveUdo(udoType, doc, subType, saveOpts)
    },
  }

  const container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  root.render(<OrchestratorStudio studioClient={readClient} studioWriteClient={writeClient} />)
  root.flush()
  async function settle(ms = 25) {
    await new Promise((resolve) => setTimeout(resolve, ms))
    root?.flush()
  }
  await settle()

  const aside = () =>
    container.querySelector<HTMLElement>('aside[aria-label="Step and Orchestration Inspector"]')!
  const allButtons = (scope: ParentNode = container) =>
    Array.from(scope.querySelectorAll<HTMLButtonElement>('button'))
  const button = (label: string, scope: ParentNode = aside()) =>
    allButtons(scope).find(
      (b) => b.getAttribute('aria-label') === label || b.textContent?.trim() === label,
    )
  const sectionHeaders = () =>
    allButtons(aside()).filter((b) => b.getAttribute('aria-controls')?.endsWith('-body'))
  const section = (title: string) =>
    sectionHeaders().find((b) =>
      Array.from(b.querySelectorAll('span')).some((span) => span.textContent === title),
    )
  const sectionBody = (title: string) => {
    const id = section(title)?.getAttribute('aria-controls')
    return id ? aside().querySelector<HTMLElement>(`#${CSS.escape(id)}`) : null
  }
  const controlForLabel = <T extends HTMLElement>(label: string, scope: ParentNode = aside()) => {
    const lbl = Array.from(scope.querySelectorAll<HTMLLabelElement>('label')).find(
      (l) => l.textContent?.trim() === label,
    )
    const id = lbl?.getAttribute('for')
    return id ? scope.querySelector<T>(`#${CSS.escape(id)}`) : null
  }

  return {
    container,
    aside,
    queriedFamilies,
    settle,
    button,
    section,
    sectionBody,
    controlForLabel,
    liveStatus: () => aside().querySelector<HTMLElement>('[aria-live="polite"]'),
    async selectStep(stepId: string) {
      const card = container.querySelector<HTMLElement>(`[data-step-id="${stepId}"]`)
      expect(card, `step card ${stepId}`).not.toBeNull()
      card!.click()
      await settle()
    },
    async press(el: HTMLElement | null | undefined, ms = 25) {
      expect(el).toBeTruthy()
      el!.click()
      await settle(ms)
    },
    async typeValue(input: HTMLInputElement | null, value: string) {
      expect(input).not.toBeNull()
      input!.value = value
      input!.dispatchEvent(new Event('input', { bubbles: true }))
      await settle()
    },
    async selectValue(select: HTMLSelectElement | null, value: string) {
      expect(select).not.toBeNull()
      select!.value = value
      select!.dispatchEvent(new Event('change', { bubbles: true }))
      await settle()
    },
    async filter(query: string) {
      const input = container.querySelector<HTMLInputElement>('#orch-inspector-filter')!
      input.value = query
      input.dispatchEvent(new Event('input', { bubbles: true }))
      await settle()
    },
    async saveToStudio() {
      await this.press(button('Lifecycle and publishing', container))
      await this.press(button('Save to SANDBOX', container))
      await this.press(button('Close', container))
      return savedSnapshots.at(-1)!
    },
  }
}

describe('OP1-A3c-1: Step inspector core & Run behavior (§5.2 & §5.5)', () => {
  it('AT1: renders Step name, role-filtered Component LookupField preserving duplicate names, Open component only when bound, read-only About this component, and empty-family hint', async () => {
    const ui = await mountStudio({
      steps: [
        {
          id: 'step_bound',
          name: 'Check lot',
          type: 'ServiceRequest',
          subType: 'DATA_REQUEST',
          omwObjectName: 'SREQ_260101010',
          description: 'Legacy fake step description',
        },
        {
          id: 'step_empty_watch',
          name: 'Watch stock',
          type: 'ServiceRequest',
          subType: 'WATCHLISTS',
        },
      ],
      trees: {
        data_request: DUP_DATA_REQUESTS,
        watchlist_request: [],
      },
    })

    await ui.selectStep('step_bound')
    const stepBody = () => ui.sectionBody('Step')!

    // Retires Target UDO Name, Open UDO →, and fake editable step Description.
    expect(stepBody().textContent).not.toContain('Target UDO Name')
    expect(stepBody().textContent).not.toContain('Open UDO')
    expect(ui.controlForLabel('Description', stepBody())).toBeNull()
    expect(stepBody().querySelector('#insp-step-desc-step_bound')).toBeNull()

    // Shows Step name, Component LookupField, Open component beside it, and read-only About this component.
    const nameInput = ui.controlForLabel<HTMLInputElement>('Step name', stepBody())
    expect(nameInput?.value).toBe('Check lot')
    expect(ui.button('Open component', stepBody())).toBeDefined()
    expect(stepBody().textContent).toContain('About this component')
    expect(stepBody().textContent).toContain('F41021 Item Location availability query')

    // Editing Step name updates .name.
    await ui.typeValue(nameInput, 'Verify lot stock')

    // Focusing Component LookupField queries data_request and preserves duplicate names as distinct IDs.
    const picker = ui.controlForLabel<HTMLInputElement>('Component', stepBody())!
    expect(picker).not.toBeNull()
    expect(picker.getAttribute('role')).toBe('combobox')
    picker.dispatchEvent(new FocusEvent('focus', { bubbles: true }))
    await ui.settle(220)
    expect(ui.queriedFamilies).toContain('data_request')

    const options = Array.from(stepBody().querySelectorAll<HTMLElement>('[role="option"]'))
    expect(options).toHaveLength(2)
    expect(options.map((o) => o.textContent)).toEqual([
      'F41021 AvailabilitySREQ_260101010',
      'F41021 AvailabilitySREQ_260101019',
    ])

    // Selecting the second duplicate-name ID stores its distinct omwObjectName and updates About this component.
    await ui.press(options[1])
    expect(stepBody().textContent).toContain('Secondary overflow warehouse availability query.')

    const saved = await ui.saveToStudio()
    const savedSteps = saved['orchestrationSteps'] as Record<string, unknown>[]
    expect(savedSteps[0]).toMatchObject({
      name: 'Verify lot stock',
      omwObjectName: 'SREQ_260101019',
    })

    // Unbound Watchlist step hides Open component and shows empty-family hint.
    await ui.selectStep('step_empty_watch')
    expect(ui.button('Open component', stepBody())).toBeUndefined()
    const watchPicker = ui.controlForLabel<HTMLInputElement>('Component', stepBody())!
    expect(watchPicker).not.toBeNull()
    watchPicker.dispatchEvent(new FocusEvent('focus', { bubbles: true }))
    await ui.settle(220)
    expect(stepBody().textContent).toContain('No watchlists found for your role in SANDBOX')

    // Read-only (shared) orchestration disables Step and Run behavior inputs while keeping Open component clickable.
    root?.dispose()
    const ro = await mountStudio({
      lifecycle: 'shared',
      steps: [
        {
          id: 'step_ro',
          name: 'Check lot',
          type: 'ServiceRequest',
          subType: 'DATA_REQUEST',
          omwObjectName: 'SREQ_260101010',
          fireAndForget: true,
        },
      ],
    })
    await ro.selectStep('step_ro')
    const roStepBody = ro.sectionBody('Step')!
    expect(ro.controlForLabel<HTMLInputElement>('Step name', roStepBody)?.disabled).toBe(true)
    expect(ro.controlForLabel<HTMLInputElement>('Component', roStepBody)?.disabled).toBe(true)
    const openBtn = ro.button('Open component', roStepBody)
    expect(openBtn?.disabled).toBe(false)
    await ro.press(openBtn, 50)
    expect(
      ro.container.querySelector('[role="group"][aria-label="Identity"]')?.textContent,
    ).toContain('SREQ_260101010')
  })

  it('AT2: omits component picker for Pause with working Turn on Stateful banner, and labels While loop picker Repeat while this rule is true', async () => {
    const ui = await mountStudio({
      stateful: false,
      steps: [
        { id: 'step_pause', name: 'Wait for approval', type: 'Pause' },
        { id: 'step_while', name: 'Retry loop', type: 'Rule', whileLoop: true },
      ],
      trees: { rule: SAMPLE_RULES },
    })

    // Pause step: no component picker, stateful warning banner with Turn on Stateful.
    await ui.selectStep('step_pause')
    const stepBody = () => ui.sectionBody('Step')!
    expect(stepBody().querySelector('[role="combobox"]')).toBeNull()
    expect(ui.controlForLabel('Component', stepBody())).toBeNull()
    expect(ui.button('Open component', stepBody())).toBeUndefined()
    expect(stepBody().textContent).toContain('Pause needs a stateful orchestration')

    await ui.press(ui.button('Turn on Stateful', stepBody()))
    expect(stepBody().textContent).not.toContain('Pause needs a stateful orchestration')

    // While loop step: picker labelled "Repeat while this rule is true" filtered to rule family.
    await ui.selectStep('step_while')
    expect(ui.controlForLabel('Component', stepBody())).toBeNull()
    const rulePicker = ui.controlForLabel<HTMLInputElement>(
      'Repeat while this rule is true',
      stepBody(),
    )!
    expect(rulePicker).not.toBeNull()
    rulePicker.dispatchEvent(new FocusEvent('focus', { bubbles: true }))
    await ui.settle(220)
    expect(ui.queriedFamilies).toContain('rule')
    const ruleOpt = stepBody().querySelector<HTMLElement>('[role="option"]')
    expect(ruleOpt?.textContent).toBe('Lot Active CheckRULE_260101011')
    await ui.press(ruleOpt)

    const saved = await ui.saveToStudio()
    expect(saved['stateful']).toBe(true)
    const savedSteps = saved['orchestrationSteps'] as Record<string, unknown>[]
    expect(savedSteps[1]).toMatchObject({
      type: 'Rule',
      whileLoop: true,
      omwObjectName: 'RULE_260101011',
    })
  })

  it('AT3: updates iterateOver, fireAndForget, includeRawOutput, and whileLoopMaxIter in Run behavior with non-zero summary and never writes unverified keys', async () => {
    const ui = await mountStudio({
      inputs: [
        { name: 'BranchPlant', type: 'String', required: true },
        { name: 'OrderLines', type: 'Array', required: false },
      ],
      steps: [
        {
          id: 'step_fetch',
          name: 'Fetch lines',
          type: 'ServiceRequest',
          subType: 'DATA_REQUEST',
          omwObjectName: 'SREQ_FetchLines',
        },
        {
          id: 'step_post',
          name: 'Post order',
          type: 'ServiceRequest',
          subType: 'FORM_REQUEST',
          omwObjectName: 'SREQ_P4113_Transfer',
        },
        {
          id: 'step_while',
          name: 'Retry loop',
          type: 'Rule',
          whileLoop: true,
          omwObjectName: 'RULE_260101011',
        },
      ],
    })

    await ui.selectStep('step_post')
    const runHeader = () => ui.section('Run behavior')
    expect(runHeader()).toBeDefined()
    expect(runHeader()?.textContent?.trim()).toBe('Run behavior')

    await ui.press(runHeader())
    const runBody = () => ui.sectionBody('Run behavior')!

    // Repeat for each row in: Don't repeat first, lists Array input and prior DataRequest dataset, omits scalar String.
    const iterSelect = ui.controlForLabel<HTMLSelectElement>('Repeat for each row in', runBody())!
    expect(iterSelect).not.toBeNull()
    const optValues = Array.from(iterSelect.options).map((o) => o.value)
    expect(iterSelect.options[0]?.textContent).toBe("Don't repeat")
    expect(optValues).toContain('OrderLines')
    expect(optValues).toContain('SREQ_FetchLines.output')
    expect(optValues).not.toContain('BranchPlant')
    expect(ui.controlForLabel('Stop after', runBody())).toBeNull()

    await ui.selectValue(iterSelect, 'OrderLines')
    expect(runHeader()?.textContent).toContain('Repeats per row')

    await ui.press(
      ui.controlForLabel<HTMLButtonElement>("Don't wait for this step to finish", runBody()),
    )
    expect(runHeader()?.textContent).toContain("Repeats per row · Doesn't wait")

    await ui.press(ui.controlForLabel<HTMLButtonElement>('Return the raw response', runBody()))
    expect(runHeader()?.textContent).toContain("Repeats per row · Doesn't wait · Raw response")

    // Verify iterateOver is not duplicated in the remaining error section.
    await ui.press(ui.section('If this step fails'))
    expect(ui.sectionBody('If this step fails')?.textContent).not.toContain(
      'Iterate Over Input Array',
    )

    // While loop shows Stop after (whileLoopMaxIter) number field.
    await ui.selectStep('step_while')
    const maxIterInput = ui.controlForLabel<HTMLInputElement>('Stop after', runBody())!
    expect(maxIterInput).not.toBeNull()
    expect(maxIterInput.type).toBe('number')
    expect(runBody().textContent).toContain('repeats')
    await ui.typeValue(maxIterInput, '12')

    const saved = await ui.saveToStudio()
    const savedSteps = saved['orchestrationSteps'] as Record<string, unknown>[]
    expect(savedSteps[1]).toMatchObject({
      iterateOver: 'OrderLines',
      fireAndForget: true,
      includeRawOutput: true,
    })
    expect(savedSteps[2]).toMatchObject({ whileLoop: true, whileLoopMaxIter: 12 })
    for (const s of savedSteps) {
      for (const forbidden of [
        'whileLoopWait',
        'allowInputObject',
        'numberThreads',
        'resumingOrch',
      ]) {
        expect(Object.hasOwn(s, forbidden), forbidden).toBe(false)
      }
    }
  })

  it("AT4: filters step options via #orch-inspector-filter for fireAndForget, Don't wait, iterateOver, includeRawOutput, omwObjectName, and whileLoopMaxIter with mark highlights and live match counts", async () => {
    expect(new Set(STEP_OPTIONS.map((o) => o.section))).toEqual(
      new Set(['Step', 'Mappings', 'Run behavior', 'If this step fails']),
    )
    for (const term of [
      'fireAndForget',
      "Don't wait",
      'iterateOver',
      'includeRawOutput',
      'omwObjectName',
      'whileLoopMaxIter',
    ]) {
      expect(
        STEP_OPTIONS.some((o) => optionMatches(o, term)),
        term,
      ).toBe(true)
    }

    const ui = await mountStudio({
      steps: [
        {
          id: 'step_while',
          name: 'Retry loop',
          type: 'Rule',
          whileLoop: true,
          omwObjectName: 'RULE_260101011',
        },
      ],
    })

    await ui.selectStep('step_while')
    for (const [query, expectedSection] of [
      ['fireAndForget', 'Run behavior'],
      ["Don't wait", 'Run behavior'],
      ['iterateOver', 'Run behavior'],
      ['includeRawOutput', 'Run behavior'],
      ['omwObjectName', 'Step'],
      ['whileLoopMaxIter', 'Run behavior'],
    ] as const) {
      await ui.filter(query)
      expect(ui.section(expectedSection)?.getAttribute('aria-expanded'), query).toBe('true')
      expect(ui.liveStatus()?.textContent, query).toMatch(/^\d+ match(?:es)?$/)
      const marks = Array.from(ui.aside().querySelectorAll('mark')).map((m) =>
        m.textContent?.toLowerCase(),
      )
      expect(marks, query).toContain(query.toLowerCase())
    }
  })
})
