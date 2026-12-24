import { createRoot, type RemixNode } from 'remix/component'
import { afterEach, expect, it, vi } from 'vite-plus/test'
import { page } from 'vite-plus/test/browser'

import { parseOrchestrationMetadata } from './graph-ir.ts'
import { createOfflineStudioClient } from './index.ts'
import { InsertPalette } from './insert-palette.tsx'
import { OrchestratorStudio } from './OrchestratorStudio.tsx'
import { WireMapper } from './WireMapper.tsx'

const roots: ReturnType<typeof createRoot>[] = []
afterEach(async () => {
  for (const root of roots.splice(0)) {
    root.dispose()
  }
  document.body.replaceChildren()
  localStorage.clear()
  await page.viewport(1280, 800)
})

function mount(node: RemixNode, width = '100%') {
  const host = document.createElement('div')
  host.style.width = width
  document.body.append(host)
  const root = createRoot(host)
  roots.push(root)
  root.render(node)
  root.flush()
  return host
}

const longName = 'DefaultWarehouseBranchPlantIdentifier'

function wireFixture() {
  const doc = parseOrchestrationMetadata(
    {
      inputTypes: [
        { name: longName, type: 'String' },
        { name: 'OrderLines', type: 'Array', array: [{ name: 'Item', type: 'String' }] },
      ],
      orchestrationSteps: [
        {
          id: 'target',
          name: 'Post order',
          type: 'FormRequest',
          transformations: [{ input: longName, output: 'Branch' }],
        },
      ],
    },
    { omwObjectName: 'ORCH_WireLayout' },
  )
  return mount(
    <WireMapper
      doc={doc}
      step={doc.steps[0]!}
      onUpsertTransformation={vi.fn()}
      onRemoveTransformation={vi.fn()}
      onUpdateIterateOver={vi.fn()}
    />,
    '960px',
  )
}

it('allocates at least 52px between the WireMapper tables', () => {
  const host = wireFixture()
  const [available, inputs] = [...host.querySelectorAll('table')].map((table) =>
    table.closest('[role="region"]')!.getBoundingClientRect(),
  )
  // Measure the gutter itself, excluding both grid gaps.
  const grid = host.querySelector('[aria-label="Visual Wire Mapper"]')!.lastElementChild!
  const gap = Number.parseFloat(getComputedStyle(grid).columnGap)
  expect(inputs!.left - available!.right - 2 * gap).toBeGreaterThanOrEqual(52)
})

it('shows the entire long upstream source in the From cell', async () => {
  const host = wireFixture()
  await expect.poll(() => host.querySelector('select')).toBeNull()
  const from = host.querySelector<HTMLElement>(`tr[data-wire-target] span[title="${longName}"]`)!
  expect(from.textContent).toBe(longName)
  expect(from.scrollWidth).toBeGreaterThan(from.clientWidth)
  expect(from.clientWidth).toBeGreaterThan(108)
  expect(getComputedStyle(from).textOverflow).toBe('ellipsis')
})

it('explains how to repeat a step that currently runs once', () => {
  expect(wireFixture().textContent).toContain('Runs once. To repeat per row, pick a list:')
})

it('closes the WireMapper modal with its Done action', async () => {
  await page.viewport(1000, 760)
  const client = createOfflineStudioClient()
  const host = mount(
    <OrchestratorStudio
      studioClient={{
        ...client,
        async getSingleUdo(udoType, id) {
          return { ...(await client.getSingleUdo(udoType, id)), lifecycle: 'reserved' }
        },
      }}
    />,
  )
  const step = () => host.querySelector<HTMLElement>('[data-step-id="step_lookup_lot"]')
  await expect.poll(step).not.toBeNull()
  step()!.click()
  const mapper = page.getByRole('button', { name: 'Map visually', exact: true })
  await expect.element(mapper).toBeVisible()
  await mapper.click()
  const dialog = page.getByRole('dialog', { name: 'Map inputs' })
  await expect.element(dialog).toBeVisible()
  await expect.element(dialog.getByRole('button', { name: 'Done', exact: true })).toBeVisible()
  await dialog.getByRole('button', { name: 'Done', exact: true }).click()
  await expect.element(dialog).not.toBeInTheDocument()
})

function paletteFixture() {
  return mount(
    <div style={{ height: '340px', overflow: 'hidden', position: 'relative', marginTop: '80px' }}>
      <div style={{ height: '24px', position: 'absolute', bottom: '0', width: '100%' }}>
        <InsertPalette id="near-bottom" onClose={vi.fn()} onSelect={vi.fn()} />
      </div>
    </div>,
    '380px',
  )
}

it('keeps the palette and its scrollable options inside the constrained canvas', async () => {
  const host = paletteFixture()
  const canvas = host.firstElementChild!
  const palette = host.querySelector('[data-insert-palette]')!
  const list = palette.querySelector('[role="listbox"]')!
  const last = list.querySelector('[role="group"]:last-child [role="option"]:last-child')!
  await expect
    .poll(() => palette.getBoundingClientRect().bottom)
    .toBeLessThanOrEqual(canvas.getBoundingClientRect().bottom)
  expect(palette.getBoundingClientRect().top).toBeGreaterThanOrEqual(
    canvas.getBoundingClientRect().top,
  )
  expect(list.getBoundingClientRect().bottom).toBeLessThanOrEqual(
    palette.getBoundingClientRect().bottom,
  )
  last.scrollIntoView({ block: 'nearest' })
  const lastBox = last.getBoundingClientRect()
  expect(lastBox.top).toBeGreaterThanOrEqual(list.getBoundingClientRect().top)
  expect(lastBox.bottom).toBeLessThanOrEqual(list.getBoundingClientRect().bottom)
  expect(lastBox.bottom).toBeLessThanOrEqual(canvas.getBoundingClientRect().bottom)
})

it('marks Form requests as Writes and Data requests as Reads', () => {
  paletteFixture()
  const list = page.getByRole('listbox', { name: 'Step types' })
  expect(list.getByRole('option', { name: /Form request/ }).element().textContent).toContain(
    'Writes',
  )
  expect(list.getByRole('option', { name: /Data request/ }).element().textContent).toContain(
    'Reads',
  )
})

it('wraps a long palette description to two lines', () => {
  paletteFixture()
  const option = page.getByRole('option', { name: /Connector/ }).element()
  const description = [...option.querySelectorAll('span')].find((el) =>
    el.textContent?.startsWith('Call another orchestration'),
  )!
  const contents = document.createRange()
  contents.selectNodeContents(description.firstChild!)
  const lines = new Set([...contents.getClientRects()].map((rect) => rect.top))
  expect(lines.size).toBe(2)
  expect(description.scrollHeight).toBeLessThanOrEqual(description.clientHeight + 1)
})
