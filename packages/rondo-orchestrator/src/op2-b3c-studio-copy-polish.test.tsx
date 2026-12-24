// @vitest-environment happy-dom
import { createRoot } from 'remix/component'
import { afterEach, describe, expect, it } from 'vite-plus/test'

import { buildFlowTree, type FlowTreeRow } from './flow-tree.ts'
import { createOfflineStudioClient } from './index.ts'
import { OrchestratorStudio, type OrchestratorStudioProps } from './OrchestratorStudio.tsx'
import { createStepBaseline, foldStepIdentity } from './step-index.ts'

// happy-dom cannot parse `@layer` rules Remix inserts for `css()`; styles are not under test.
CSSStyleSheet.prototype.insertRule = () => 0

const roots: ReturnType<typeof createRoot>[] = []

afterEach(() => {
  for (const root of roots.splice(0)) {
    root.dispose()
  }
  document.body.replaceChildren()
  localStorage.clear()
})

async function mount(props: OrchestratorStudioProps) {
  Object.defineProperty(window, 'innerWidth', { value: 1440, configurable: true })
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  roots.push(root)
  root.render(<OrchestratorStudio {...props} />)
  root.flush()
  const settle = async () => {
    await new Promise((resolve) => setTimeout(resolve, 30))
    root.flush()
  }
  await settle()
  const press = async (selector: string, text = '') => {
    const el = Array.from(container.querySelectorAll<HTMLElement>(selector)).find((node) =>
      node.textContent?.includes(text),
    )
    expect(el, `${selector} "${text}"`).toBeTruthy()
    el!.click()
    await settle()
  }
  const family = async (id: string) => {
    const select = container.querySelector<HTMLSelectElement>('#orch-component-type')!
    select.value = id
    select.dispatchEvent(new Event('change', { bubbles: true }))
    await settle()
  }
  return { container, settle, press, family }
}

describe('operator copy', () => {
  it('labels an editable read-only-effect Data Request "Reads data"', async () => {
    const ui = await mount({ studioClient: createOfflineStudioClient() })
    await ui.family('data_request')
    await ui.press('#orch-catalog-sidebar button', 'SREQ_F41021_Availability')
    const header = ui.container.querySelector('h2')!.parentElement!
    expect(header.textContent).toContain('Reads data')
    expect(header.textContent).not.toContain('Read-only')
  })
})

describe('system code tooltips', () => {
  it('names the JD Edwards system behind each catalog facet', async () => {
    const ui = await mount({ studioClient: createOfflineStudioClient() })
    const facets = Array.from(
      ui.container.querySelectorAll('[aria-label="Filter by JDE product code"] button'),
    )
    const titleOf = (label: string) =>
      facets.find((node) => node.textContent?.trim() === label)?.getAttribute('title')
    expect(titleOf('01 Address Book')).toBe('System 01 — Address Book')
    expect(titleOf('31 Shop Floor')).toBe('System 31 — Shop Floor Management')
    expect(titleOf('41 Inventory')).toBe('System 41 — Inventory Management')
  })
})

describe('large branched sample', () => {
  it('lists and draws the 15+ step fulfillment orchestration', async () => {
    const client = createOfflineStudioClient()
    const listed = await client.listComponentTree('orchestration')
    expect(listed[0]?.name).toBe('ORCH_InventoryTransfer')
    expect(listed.map((item) => item.omwObjectName)).toContain('ORCH_260101050')

    const single = await client.getSingleUdo('ORCH', 'ORCH_260101050')
    expect(single.name).toBe('ORCH_50_ComplexFulfillment')
    const baseline = createStepBaseline({ namespace: 'sample', snapshot: single.metaData })
    const { index } = foldStepIdentity(baseline, [])
    const tree = buildFlowTree(single.metaData, index)
    const flat = (rows: readonly FlowTreeRow[], depth: number): [FlowTreeRow, number][] =>
      rows.flatMap((row) => [
        [row, depth],
        ...flat(row.trueBranch.rows, depth + 1),
        ...flat(row.falseBranch.rows, depth + 1),
      ])
    const all = flat(tree.rows, 0)
    expect(all.length).toBeGreaterThanOrEqual(15)
    expect(all.some(([row, depth]) => row.isRule && depth > 0)).toBe(true)
    expect(all.some(([row]) => row.trueBranch.state === 'malformed')).toBe(false)

    const ui = await mount({ studioClient: client })
    await ui.press('#orch-catalog-sidebar button', 'ORCH_260101050')
    await ui.settle()
    const cards = ui.container.querySelectorAll('[data-flow-node="step"]')
    expect(cards.length).toBe(all.length)
    // Each card counts its required unmapped inputs and its mappings whose source is missing.
    const attention = ui.container.textContent?.match(/\d+ need attention/g) ?? []
    expect(attention.map((label) => Number.parseInt(label, 10))).toEqual([
      2, 2, 2, 2, 3, 2, 2, 2, 3, 2, 3, 2,
    ])
  })
})
