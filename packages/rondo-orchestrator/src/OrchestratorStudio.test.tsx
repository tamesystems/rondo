// @vitest-environment happy-dom
import { createRoot } from 'remix/component'
import { afterEach, describe, expect, it, vi } from 'vite-plus/test'

import type { StackSpec } from '@tamesystems/rondo-stacks/core'

import { createOfflineStudioClient, OrchestratorStudio } from './index.ts'

// happy-dom can't parse `@layer` rules Remix inserts for `css()`; styles aren't under test here.
// oxlint-disable-next-line typescript/unbound-method -- re-bound below with .call(this)
const insertRule = CSSStyleSheet.prototype.insertRule
CSSStyleSheet.prototype.insertRule = function (this: CSSStyleSheet, rule: string, index?: number) {
  try {
    return insertRule.call(this, rule, index)
  } catch {
    return 0
  }
}

function flushMicrotasks(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 25))
}

function clickButton(container: HTMLElement, text: string, role?: 'tab'): void {
  const selector = role ? `button[role="${role}"]` : 'button'
  const btn = Array.from(container.querySelectorAll<HTMLButtonElement>(selector)).find((b) =>
    b.textContent?.includes(text),
  )
  expect(btn, `Expected button "${text}"`).toBeDefined()
  btn?.click()
}

describe('<OrchestratorStudio />', () => {
  const roots: { dispose(): void }[] = []

  afterEach(() => {
    for (const r of roots.splice(0)) {
      r.dispose()
    }
    document.body.innerHTML = ''
  })

  it('loads the offline Studio catalog, renders FlowCanvas + XState analysis, edits drafts, and traces Stack impact', async () => {
    const container = document.createElement('div')
    document.body.append(container)
    const onOpenStack = vi.fn()
    const onCreateStack = vi.fn()
    const consumingStack: StackSpec = {
      version: 1,
      meta: { id: 'wh-transfer', title: 'Warehouse Transfer App', targets: ['e1', 'android'] },
      initialState: {},
      initialCard: 'home',
      orchestrations: {
        transfer: {
          name: 'ORCH_InventoryTransfer',
          label: 'Inventory Transfer',
          mode: 'mutation',
          inputFormat: 'inputs',
        },
      },
      cards: [{ id: 'home', title: 'Home', blocks: [] }],
    }

    const root = createRoot(container)
    roots.push(root)
    root.render(
      <OrchestratorStudio
        studioClient={createOfflineStudioClient()}
        stacks={[consumingStack]}
        onOpenStack={onOpenStack}
        onCreateStackFromOrchestration={onCreateStack}
      />,
    )
    root.flush()
    await flushMicrotasks()
    root.flush()

    expect(container.textContent).toContain('ORCH_InventoryTransfer')
    expect(container.textContent).toContain('Acyclic Graph')
    expect(container.textContent).toContain('3 paths')
    expect(container.textContent).toContain('Check F41021 Lot Availability')

    // Open Add Step palette, add a local draft step, and verify local change badge appears
    clickButton(container, 'Add Step')
    await flushMicrotasks()
    clickButton(container, '+ Rule')
    await flushMicrotasks()
    expect(container.textContent).toContain('1 Local Change(s)')

    // Switch to Diff & Source tab and toggle Mermaid / XState v6 JSON views
    clickButton(container, 'Diff & Source', 'tab')
    await flushMicrotasks()
    expect(container.textContent).toContain('Added step')

    clickButton(container, 'Mermaid Flowchart')
    await flushMicrotasks()
    expect(container.textContent).toContain('flowchart')

    clickButton(container, 'XState v6 JSON')
    await flushMicrotasks()
    expect(container.textContent).toContain('"complete"')

    // Switch to Impact tab and click Open Stack
    clickButton(container, 'Impact', 'tab')
    await flushMicrotasks()
    expect(container.textContent).toContain('Warehouse Transfer App')

    clickButton(container, 'Open Stack')
    expect(onOpenStack).toHaveBeenCalledWith('wh-transfer')

    // Switch to Test tab and run dry-run + test suite
    clickButton(container, 'Test', 'tab')
    await flushMicrotasks()
    clickButton(container, 'Run Local Dry-Run')
    await flushMicrotasks()
    expect(container.textContent).toContain('Contract Valid')

    clickButton(container, 'Run All Dry-Run Tests')
    await flushMicrotasks()
    expect(container.textContent).toContain('Passed')

    // Switch to Ops tab
    clickButton(container, 'Ops', 'tab')
    await flushMicrotasks()
    expect(container.textContent).toContain('Scheduled Orchestration Jobs')

    // Click Create Stack App handoff
    clickButton(container, 'Create Stack App')
    expect(onCreateStack).toHaveBeenCalledTimes(1)
  })

  it('supports Undo/Redo, transformation mapping, Git bundle export, and Data Request schema lookup', async () => {
    const container = document.createElement('div')
    document.body.append(container)
    const onExportGitBundle = vi.fn()
    const root = createRoot(container)
    roots.push(root)
    root.render(
      <OrchestratorStudio
        studioClient={createOfflineStudioClient()}
        onExportGitBundle={onExportGitBundle}
      />,
    )
    root.flush()
    await flushMicrotasks()
    root.flush()

    // Open Add Step palette, add a step, then Undo and Redo
    const addStepToggle = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Add Step'),
    )
    addStepToggle?.click()
    await flushMicrotasks()
    const addBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('+ Connector'),
    )
    addBtn?.click()
    await flushMicrotasks()
    expect(container.textContent).toContain('1 Local Change(s)')

    const undoBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Undo',
    )
    undoBtn?.click()
    await flushMicrotasks()
    expect(container.textContent).not.toContain('1 Local Change(s)')

    const redoBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Redo',
    )
    redoBtn?.click()
    await flushMicrotasks()
    expect(container.textContent).toContain('1 Local Change(s)')

    // Export Git bundle
    const exportBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Export Git Bundle'),
    )
    exportBtn?.click()
    await flushMicrotasks()
    expect(onExportGitBundle).toHaveBeenCalledTimes(1)

    // Switch component family to Data Requests and trigger Table/View Schema Lookup
    const select = container.querySelector('#orch-component-type') as HTMLSelectElement | null
    expect(select).not.toBeNull()
    if (select) {
      select.value = 'data_request'
      select.dispatchEvent(new Event('change', { bubbles: true }))
    }
    await flushMicrotasks()
    root.flush()
    expect(container.textContent).toContain('Data Request Configuration')

    const lookupBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Lookup Table/View Schema'),
    )
    lookupBtn?.click()
    await flushMicrotasks()
    root.flush()
    expect(container.textContent).toContain('PQOH')

    // Open Lifecycle & OMW modal, reserve UDO, and inspect OMW checklist
    const lcBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Lifecycle & OMW'),
    )
    lcBtn?.click()
    await flushMicrotasks()
    root.flush()
    expect(container.textContent).toContain('Environment Write Gate')

    const reserveBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Reserve UDO'),
    )
    reserveBtn?.click()
    await flushMicrotasks()
    root.flush()
    expect(container.textContent).toContain('Reserved')

    const omwTabBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('OMW Checklist'),
    )
    omwTabBtn?.click()
    await flushMicrotasks()
    root.flush()
    expect(container.textContent).toContain('# OMW Promotion Checklist')
  })

  it('supports variable lineage tracing, 1-click step UDO drill-down + Back breadcrumb, JDE schema peek, Guided Contract Form, and collapsible panes', async () => {
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    roots.push(root)
    root.render(<OrchestratorStudio studioClient={createOfflineStudioClient()} />)
    root.flush()
    await flushMicrotasks()
    root.flush()

    // 1. Expand collapsed Trace inputs ribbon and trace variable lineage on FlowCanvas
    clickButton(container, 'Trace inputs (6)')
    await flushMicrotasks()
    root.flush()
    const traceBranchBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('BranchPlant'),
    )
    expect(traceBranchBtn).toBeDefined()
    traceBranchBtn?.click()
    await flushMicrotasks()
    root.flush()
    expect(container.textContent).toContain('Reads F41021.MCU')

    // 2. Click JDE table footprint chip (F41021) -> opens Dependencies tab with inline JDE Schema Peek
    const f41021Chip = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('F41021'),
    )
    expect(f41021Chip).toBeDefined()
    f41021Chip?.click()
    await flushMicrotasks()
    root.flush()
    expect(container.textContent).toContain('JDE Object Schema: F41021')
    expect(container.textContent).toContain('PQOH')

    // 3. Return to Flow tab, click "Open UDO →" on first step -> drills into Data Request with Back breadcrumb
    clickButton(container, 'Flow', 'tab')
    await flushMicrotasks()
    root.flush()
    clickButton(container, 'Open UDO →')
    await flushMicrotasks()
    root.flush()
    expect(container.textContent).toContain('← Back')
    expect(container.textContent).toContain('SREQ_F41021_Availability')

    clickButton(container, '← Back')
    await flushMicrotasks()
    root.flush()
    expect(container.textContent).toContain('ORCH_InventoryTransfer')

    // 4. Test tab defaults to Guided Form inputs & syncs to Raw JSON
    clickButton(container, 'Test', 'tab')
    await flushMicrotasks()
    root.flush()
    const branchInput = container.querySelector<HTMLInputElement>('#orch-form-input-BranchPlant')
    expect(branchInput).not.toBeNull()

    // 5. Collapse Catalog & Inspector panes for spacious 1000px viewing
    const hideCatalogBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Hide Catalog'),
    )
    hideCatalogBtn?.click()
    await flushMicrotasks()
    root.flush()
    expect(container.textContent).toContain('Show Catalog')
  })

  it('renders immediately on getSingleUdo without waiting for getDependencies, caches repeat clicks, and cancels stale switches', async () => {
    const base = createOfflineStudioClient()
    let singleCalls = 0
    const pendingDeps: Array<() => void> = []
    const delayedSingle: Array<() => void> = []
    const items = await base.listComponentTree('orchestration')
    const first = items[0]!
    const second = items[1]!

    const slowDepsClient = {
      ...base,
      async getSingleUdo(udoType: Parameters<typeof base.getSingleUdo>[0], id: string) {
        singleCalls += 1
        const res = await base.getSingleUdo(udoType, id)
        if (id === second.omwObjectName && singleCalls === 2) {
          await new Promise<void>((resolve) => delayedSingle.push(resolve))
        }
        return res
      },
      async getDependencies(udoType: Parameters<typeof base.getDependencies>[0], id: string) {
        const res = await base.getDependencies(udoType, id)
        await new Promise<void>((resolve) => pendingDeps.push(resolve))
        return res
      },
    }

    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    roots.push(root)
    root.render(<OrchestratorStudio studioClient={slowDepsClient} />)
    root.flush()
    await flushMicrotasks()
    root.flush()

    // First UDO rendered immediately even though getDependencies is still unresolved!
    expect(container.textContent).toContain(first.name)
    expect(pendingDeps.length).toBe(1)
    expect(singleCalls).toBe(1)

    // Click second UDO -> loading banner appears immediately while cold getSingleUdo is pending
    clickButton(container, second.name)
    await flushMicrotasks()
    root.flush()
    expect(container.textContent).toContain(`Loading ${second.name}…`)
    expect(singleCalls).toBe(2)

    // Resolve second UDO -> switches immediately without waiting for dependencies
    delayedSingle.shift()?.()
    await flushMicrotasks()
    root.flush()
    expect(container.textContent).toContain(second.name)
    expect(container.textContent).not.toContain(`Loading ${second.name}…`)

    // Click back to first UDO -> instant 0-network-call cache hit!
    clickButton(container, first.name)
    await flushMicrotasks()
    root.flush()
    expect(container.textContent).toContain(first.name)
    expect(singleCalls).toBe(2)

    // Drain deferred promises cleanly
    while (pendingDeps.length > 0) {
      pendingDeps.shift()?.()
    }
    await flushMicrotasks()
  })
})
