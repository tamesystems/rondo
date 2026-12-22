// @vitest-environment happy-dom
import { createRoot } from 'remix/component'
import { afterEach, describe, expect, it } from 'vite-plus/test'

import { createOfflineStudioClient, type StudioReadClient } from './index.ts'
import { OrchestratorStudio } from './OrchestratorStudio.tsx'
import type { StudioStepInputInfo } from './studio-client.ts'

// happy-dom cannot parse `@layer` rules Remix inserts for `css()`, so record them to verify layout rules.
const insertedRules: string[] = []
CSSStyleSheet.prototype.insertRule = (rule: string) => {
  insertedRules.push(rule)
  return 0
}

function rulesFor(el: Element | null): string {
  if (el === null) {
    return ''
  }
  const classes = Array.from(el.classList)
  return insertedRules
    .filter((rule) => classes.some((name) => rule.includes(`.${name}`)))
    .join('\n')
}

interface Deferred<T> {
  readonly promise: Promise<T>
  readonly resolve: (value: T) => void
  readonly reject: (reason: unknown) => void
}

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const originalInnerWidth = window.innerWidth
let root: ReturnType<typeof createRoot> | undefined

function setViewportWidth(width: number): void {
  Object.defineProperty(window, 'innerWidth', {
    value: width,
    configurable: true,
    writable: true,
  })
}

afterEach(() => {
  root?.dispose()
  root = undefined
  document.body.replaceChildren()
  localStorage.clear()
  setViewportWidth(originalInnerWidth)
})

function buildEditableClient(
  overrides: Partial<StudioReadClient> = {},
  stepInputs: readonly StudioStepInputInfo[] = [
    { name: 'BranchPlant', type: 'String', required: true },
    { name: 'ItemNumber', type: 'String', required: true },
    { name: 'WarehouseZone', type: 'String', required: true },
  ],
): StudioReadClient {
  const base = createOfflineStudioClient()
  return {
    ...base,
    async getSingleUdo(udoType, id) {
      const single = await base.getSingleUdo(udoType, id)
      if (id !== 'ORCH_260101001') {
        return { ...single, lifecycle: 'reserved' as const }
      }
      const steps = (single.metaData['orchestrationSteps'] as Record<string, unknown>[]).map(
        (step) =>
          step['id'] === 'step_lookup_lot'
            ? {
                ...step,
                transformations: [{ input: 'BranchPlant', output: 'BranchPlant' }],
              }
            : step,
      )
      return {
        ...single,
        lifecycle: 'reserved' as const,
        metaData: { ...single.metaData, orchestrationSteps: steps },
      }
    },
    async getStepInputs() {
      return stepInputs
    },
    ...overrides,
  }
}

async function mountAt(width: number, studioClient: StudioReadClient) {
  setViewportWidth(width)
  const container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  root.render(<OrchestratorStudio studioClient={studioClient} />)
  root.flush()
  async function settle() {
    await new Promise((resolve) => setTimeout(resolve, 25))
    root?.flush()
  }
  await settle()

  const aside = () =>
    container.querySelector<HTMLElement>('aside[aria-label="Step and Orchestration Inspector"]')
  const main = () => container.querySelector<HTMLElement>('main')
  const grid = () => main()?.parentElement ?? null
  const buttonIn = (scope: ParentNode | null, text: string) =>
    Array.from(scope?.querySelectorAll<HTMLButtonElement>('button') ?? []).find(
      (b) => b.textContent?.trim() === text,
    )

  const syncEl = () => aside()?.querySelector('[data-live-sync-status]')
  const mappingRowText = (target: string) =>
    aside()?.querySelector(`[data-mapping-target="${target}"]`)?.textContent ?? ''

  return {
    container,
    aside,
    main,
    grid,
    settle,
    syncStatus: () => syncEl()?.getAttribute('data-live-sync-status'),
    syncText: () => syncEl()?.textContent ?? '',
    mappingRowText,
    asideText: () => aside()?.textContent ?? '',
    button: (text: string) => buttonIn(container, text),
    asideButton: (text: string) => buttonIn(aside(), text),
    dialog: () => container.querySelector<HTMLDialogElement>('dialog'),
    widenBtn: () => aside()?.querySelector<HTMLButtonElement>('[aria-label="Widen inspector"]'),
    async press(el: HTMLElement | null | undefined, label?: string) {
      expect(el, label).toBeTruthy()
      el!.click()
      await settle()
    },
    async select(kind: 'start' | 'end' | 'step', stepId = 'step_lookup_lot') {
      const el =
        kind === 'step'
          ? container.querySelector<HTMLElement>(`[data-step-id="${stepId}"]`)
          : container.querySelector<HTMLElement>(`[data-flow-node="${kind}"] button`)
      expect(el, kind).not.toBeNull()
      el!.click()
      await settle()
    },
  }
}

async function verifyLiveSyncStates(): Promise<void> {
  root?.dispose()
  root = undefined
  document.body.replaceChildren()

  const firstCall = createDeferred<readonly StudioStepInputInfo[]>()
  const secondCall = createDeferred<readonly StudioStepInputInfo[]>()
  let stepInputsCalls = 0
  const liveClient = buildEditableClient({
    mode: 'live',
    endpoint: 'https://jde.example.test/jderest',
    getStepInputs: (req) => {
      // The canvas badge prefetch asks by name only; these calls count the inspector's sync.
      if (req.stepType === undefined) {
        return Promise.resolve([])
      }
      stepInputsCalls += 1
      return stepInputsCalls === 1 ? firstCall.promise : secondCall.promise
    },
  })
  const liveUi = await mountAt(1440, liveClient)
  await liveUi.select('step')

  expect(liveUi.syncStatus()).toBe('checking')
  expect(liveUi.asideText()).toContain('Checking against JD Edwards…')

  firstCall.reject(new Error('AIS 503 unavailable'))
  await liveUi.settle()
  expect(liveUi.asideText()).toContain("Couldn't load this step's inputs from JD Edwards")
  const tryAgain = liveUi.asideButton('Try again')
  expect(tryAgain).toBeDefined()

  await liveUi.press(tryAgain, 'Try again')
  expect(liveUi.syncStatus()).toBe('checking')

  secondCall.resolve([{ name: 'BranchPlant', type: 'String', required: true }])
  await liveUi.settle()
  expect(liveUi.syncStatus()).toBe('current')
  expect(liveUi.asideText()).toContain('Matches JD Edwards as of')
}

describe('OP1-A3d-2b: Wire Step Mappings UI into Inspector & docked/XL-modal Wire view', () => {
  it('AT1: renders §5.3 Mappings section without Table/Visual Wire SegmentedControl, shows §1.7 offline Sample data and live checking/failed/current states, and mutates draft cleanly with undo/redo', async () => {
    const ui = await mountAt(1440, buildEditableClient())
    await ui.select('step')

    const aside = ui.aside()
    expect(aside).not.toBeNull()
    expect(aside!.querySelector('[aria-label="Mapping editor view"]')).toBeNull()
    expect(ui.asideButton('Visual Wire')).toBeUndefined()
    expect(ui.asideButton('+ Add mapping')).toBeUndefined()
    expect(ui.asideButton('Open wire view')).toBeDefined()
    expect(ui.syncStatus()).toBe('sample')
    expect(ui.syncText()).toContain('Sample data')

    await ui.press(ui.asideButton('Map 1 matching names'), 'Map 1 matching names')
    expect(ui.asideButton('Map 1 matching names')).toBeUndefined()
    expect(ui.mappingRowText('ItemNumber')).toContain('Mapped')

    await ui.press(ui.button('Undo'), 'Undo matching names')
    expect(ui.mappingRowText('ItemNumber')).toContain('Required')
    await ui.press(ui.button('Redo'), 'Redo matching names')
    expect(ui.mappingRowText('ItemNumber')).toContain('Mapped')

    await ui.press(
      ui.asideButton('Add 1 unmapped as orchestration inputs'),
      'Add 1 unmapped as orchestration inputs',
    )
    expect(ui.mappingRowText('WarehouseZone')).toContain('Mapped')
    expect(ui.asideButton('Add 1 unmapped as orchestration inputs')).toBeUndefined()

    await ui.select('start')
    expect(ui.asideText()).toContain('WarehouseZone')

    await ui.press(ui.button('Undo'), 'Undo add unmapped')
    expect(ui.asideText()).not.toContain('WarehouseZone')
    await ui.select('step')
    expect(ui.mappingRowText('WarehouseZone')).toContain('Required')

    await ui.press(ui.button('Redo'), 'Redo add unmapped')
    expect(ui.mappingRowText('WarehouseZone')).toContain('Mapped')

    await verifyLiveSyncStates()
  })

  it('AT2: docks WireMapper inside inspector at >= 1360px, widens dock while keeping canvas visible, and restores standard or wide width on Close wire view', async () => {
    const ui = await mountAt(1440, buildEditableClient())
    await ui.select('step')

    // Starts in standard 400px dock with canvas visible
    expect(rulesFor(ui.grid())).toContain('248px minmax(0, 1fr) 400px')
    expect(ui.main()).not.toBeNull()

    // Open wire view docks WireMapper inside inspector with widened grid and NO ModalDialog
    await ui.press(ui.asideButton('Open wire view'), 'Open wire view')
    expect(ui.dialog()).toBeNull()
    expect(ui.aside()?.querySelector('[aria-label="Visual Wire Mapper"]')).not.toBeNull()
    expect(ui.main()).not.toBeNull()
    expect(rulesFor(ui.grid())).toContain('min(820px,')
    expect(ui.asideButton('Close wire view')).toBeDefined()

    // Close wire view restores standard 400px dock
    await ui.press(ui.asideButton('Close wire view'), 'Close wire view (from standard)')
    expect(ui.aside()?.querySelector('[aria-label="Visual Wire Mapper"]')).toBeNull()
    expect(rulesFor(ui.grid())).toContain('248px minmax(0, 1fr) 400px')

    // Widen dock to 640px, open wire view, then close -> restores 640px wide dock
    await ui.press(ui.widenBtn(), 'Widen inspector')
    expect(rulesFor(ui.grid())).toContain('248px minmax(0, 1fr) 640px')
    await ui.press(ui.asideButton('Open wire view'), 'Open wire view (from wide)')
    expect(ui.dialog()).toBeNull()
    expect(rulesFor(ui.grid())).toContain('min(820px,')
    await ui.press(ui.asideButton('Close wire view'), 'Close wire view (restore wide)')
    expect(rulesFor(ui.grid())).toContain('248px minmax(0, 1fr) 640px')

    // Collapse catalog at 1440px, open wire view -> uses min(820px, calc(100% - 320px))
    await ui.press(ui.button('Hide Catalog'), 'Collapse catalog')
    expect(rulesFor(ui.grid())).toContain('minmax(0, 1fr) 640px')
    await ui.press(ui.asideButton('Open wire view'), 'Open wire view (no catalog)')
    expect(ui.dialog()).toBeNull()
    expect(rulesFor(ui.grid())).toContain('minmax(0, 1fr) min(820px, calc(100% - 320px))')
    await ui.press(ui.asideButton('Close wire view'), 'Close wire view (no catalog)')
    expect(rulesFor(ui.grid())).toContain('minmax(0, 1fr) 640px')
  })

  it('AT3: opens ModalDialog size="xl" titled "Map inputs for <step name>" with Close wire view footer at < 1360px and closes via button or Escape', async () => {
    const ui = await mountAt(1000, buildEditableClient())
    await ui.select('step')

    expect(rulesFor(ui.grid())).toContain('minmax(0, 1fr) 400px')
    await ui.press(ui.asideButton('Open wire view'), 'Open wire view at 1000px')

    const dialog = ui.dialog()
    expect(dialog).not.toBeNull()
    expect(rulesFor(dialog)).toContain('920px')
    expect(dialog?.querySelector('h2')?.textContent).toBe('Map inputs')
    expect(dialog?.querySelector('h2 + p')?.textContent).toBe('Check the lot')
    expect(dialog?.querySelector('[aria-label="Visual Wire Mapper"]')).not.toBeNull()
    // Grid stays 400px (does not switch to docked 820px)
    expect(rulesFor(ui.grid())).toContain('minmax(0, 1fr) 400px')
    expect(rulesFor(ui.grid())).not.toContain('820px')

    const footerClose = Array.from(
      dialog?.querySelectorAll<HTMLButtonElement>('button') ?? [],
    ).find((b) => b.textContent?.trim() === 'Close wire view')
    expect(footerClose).toBeDefined()
    await ui.press(footerClose, 'Close wire view footer button')
    expect(ui.dialog()).toBeNull()

    // Re-open and close via Escape (dialog cancel event)
    await ui.press(ui.asideButton('Open wire view'), 'Re-open wire view at 1000px')
    const reopened = ui.dialog()
    expect(reopened).not.toBeNull()
    reopened!.dispatchEvent(new Event('cancel', { cancelable: true }))
    await ui.settle()
    expect(ui.dialog()).toBeNull()
  })
})
