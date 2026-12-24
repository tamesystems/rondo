import { Button, color } from '@tamesystems/rondo-ui'
import { createRoot, type RemixNode } from 'remix/component'
import { afterEach, describe, expect, it, vi } from 'vite-plus/test'
import { page } from 'vite-plus/test/browser'

import { ConnectorEditor } from './connector-editor.tsx'
import { parseOrchestrationMetadata } from './graph-ir.ts'
import { createOfflineStudioClient } from './index.ts'
import { OrchestratorStudio } from './OrchestratorStudio.tsx'
import type { StepLiveSyncState } from './step-mappings-model.ts'
import { createOfflineStudioWriteClient } from './studio-write-client.ts'
import { WireMapper } from './WireMapper.tsx'
import { WorkflowEditor } from './workflow-editor.tsx'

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

const longSource = 'DefaultWarehouseBranchPlantIdentifier'
const inputNames = ['BranchPlant', 'Qty', 'TransactionQuantity']

function wireFixture(width: number) {
  const doc = parseOrchestrationMetadata(
    {
      inputTypes: [{ name: longSource, type: 'String' }],
      orchestrationSteps: [
        {
          id: 'target',
          name: 'Post order',
          type: 'ServiceRequest',
          subType: 'FORM_REQUEST',
          omwObjectName: 'SREQ_Post',
          transformations: inputNames.map((output) => ({ input: longSource, output })),
        },
      ],
    },
    { omwObjectName: 'ORCH_WireLayout' },
  )
  const step = doc.steps[0]!
  const stepLiveSync: StepLiveSyncState = {
    key: { objectId: 'SREQ_Post', stepId: step.id, documentRevision: 1 },
    status: 'current',
    stepInputs: inputNames.map((name) => ({ name, type: 'String', required: true })),
    availableOutputs: [],
  }
  return mount(
    <WireMapper
      doc={doc}
      step={step}
      stepLiveSync={stepLiveSync}
      readOnly
      onUpsertTransformation={vi.fn()}
      onRemoveTransformation={vi.fn()}
      onUpdateIterateOver={vi.fn()}
    />,
    `${width}px`,
  )
}

const px = (value: string) => Number.parseFloat(value)
/** How many lines the element's own text is laid out on. */
function lineCount(el: Element): number {
  const range = document.createRange()
  range.selectNodeContents(el)
  return new Set([...range.getClientRects()].map((rect) => Math.round(rect.top))).size
}
const inputRows = (host: Element) => [...host.querySelectorAll<HTMLElement>('tr[data-wire-target]')]
const nameOf = (row: HTMLElement) =>
  row.querySelector<HTMLElement>(`td:first-child [title="${row.dataset['wireTarget']}"]`)!
const mapperGrid = (host: Element) =>
  host.querySelector('[aria-label="Visual Wire Mapper"]')!.lastElementChild!

describe('WireMapper layout in Chromium', () => {
  it.each([740, 960])('keeps a 280px+ values lane and a 56px gutter at %ipx', (width) => {
    const host = wireFixture(width)
    const cols = getComputedStyle(mapperGrid(host)).gridTemplateColumns.split(' ').map(px)
    expect(cols).toHaveLength(3)
    expect(cols[1]).toBe(56)
    expect(cols[0]).toBeGreaterThanOrEqual(280)
    const inputsLane = width - 56 - 16 - cols[0]!
    expect(cols[2]).toBeCloseTo(inputsLane, 0)
    expect(cols[2]! / cols[0]!).toBeCloseTo(width === 960 ? 1.4 : inputsLane / 280, 1)
  })

  it.each([740, 960])('never breaks a step input name mid-word at %ipx', (width) => {
    const rows = inputRows(wireFixture(width))
    expect(rows.map((row) => row.dataset['wireTarget'])).toEqual(inputNames)
    for (const row of rows) {
      const name = nameOf(row)
      expect(lineCount(name), name.textContent).toBe(1)
      expect(getComputedStyle(name).whiteSpace).toBe('nowrap')
      expect(name.scrollWidth, name.textContent).toBeLessThanOrEqual(name.clientWidth)
      // 15ch of the name's own font, so a short name still gets a readable column.
      expect(name.getBoundingClientRect().width + 0.5).toBeGreaterThanOrEqual(
        px(getComputedStyle(name).minWidth),
      )
      expect(px(getComputedStyle(name).minWidth)).toBeGreaterThan(90)
    }
  })

  it('puts Required on its own smallest-type line under the input name', () => {
    for (const row of inputRows(wireFixture(960))) {
      const name = nameOf(row)
      const required = [...row.querySelectorAll('span')].find(
        (el) => el.childElementCount === 0 && el.textContent === 'Required',
      )!
      // The brief asked for 11px. The type scale has no 11px step, so this is its 10px one.
      expect(getComputedStyle(required).fontSize).toBe('10px')
      expect(px(getComputedStyle(name).fontSize)).toBeGreaterThan(10)
      expect(required.getBoundingClientRect().top).toBeGreaterThanOrEqual(
        name.getBoundingClientRect().bottom - 1,
      )
    }
  })

  it.each([740, 960])('clips a long From value with an ellipsis at %ipx', (width) => {
    const host = wireFixture(width)
    const from = host.querySelectorAll<HTMLElement>(
      `tr[data-wire-target] td:nth-child(3) span[title="${longSource}"]`,
    )
    expect(from).toHaveLength(inputNames.length)
    for (const el of from) {
      const style = getComputedStyle(el)
      expect(el.textContent).toBe(longSource)
      expect([style.whiteSpace, style.textOverflow, style.overflowX]).toEqual([
        'nowrap',
        'ellipsis',
        'hidden',
      ])
      expect(el.clientWidth).toBeLessThanOrEqual(150)
      expect(el.scrollWidth).toBeGreaterThan(el.clientWidth)
      expect(lineCount(el)).toBe(1)
    }
  })

  it('explains how to repeat a step that currently runs once', () => {
    const doc = parseOrchestrationMetadata(
      {
        inputTypes: [{ name: 'Lines', type: 'Array', array: [{ name: 'Item', type: 'String' }] }],
        orchestrationSteps: [{ id: 'target', name: 'Post order', type: 'FormRequest' }],
      },
      { omwObjectName: 'ORCH_WireLoop' },
    )
    const host = mount(
      <WireMapper
        doc={doc}
        step={doc.steps[0]!}
        onUpsertTransformation={vi.fn()}
        onRemoveTransformation={vi.fn()}
        onUpdateIterateOver={vi.fn()}
      />,
    )
    expect(host.textContent).toContain('Runs once. To repeat per row, pick a list:')
  })

  it.each([
    ['docked', 1440, 900],
    ['modal', 1000, 760],
  ] as const)(
    'keeps every sample input name whole when %s at %ipx',
    async (mode, width, height) => {
      await page.viewport(width, height)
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
      await page.getByRole('button', { name: 'Map visually', exact: true }).click()
      const dialog = page.getByRole('dialog', { name: 'Map inputs' })
      if (mode === 'modal') {
        await expect.element(dialog).toBeVisible()
      } else {
        expect(dialog.query()).toBeNull()
      }
      await expect
        .element(page.getByRole('button', { name: 'Close visual map', exact: true }))
        .toBeVisible()
      await expect.poll(() => inputRows(document.body).length).toBeGreaterThan(0)
      for (const row of inputRows(document.body)) {
        const name = nameOf(row)
        expect(lineCount(name), name.textContent).toBe(1)
        expect(name.scrollWidth, name.textContent).toBeLessThanOrEqual(name.clientWidth)
        for (const badge of row.querySelectorAll<HTMLElement>('td:last-child [title]')) {
          expect(badge.scrollWidth, badge.title).toBeLessThanOrEqual(badge.clientWidth)
        }
      }
    },
  )
})

describe('Editor rows in Chromium', () => {
  it('bottom-aligns the sign-in switch and Test connection with the Connection field', async () => {
    await page.viewport(1440, 900)
    mount(
      <ConnectorEditor
        rawSnapshot={{ connectorType: 'rest', connectionName: 'CONN_Plant', httpMethod: 'POST' }}
        onPatchWire={vi.fn()}
        onTestConnection={vi.fn()}
      />,
      '640px',
    )
    const bottom = (el: Element) => Math.round(el.getBoundingClientRect().bottom)
    const test = page.getByRole('button', { name: 'Test connection', exact: true }).element()
    const signIn = page.getByRole('switch', { name: 'Use connection sign-in' }).element()
    const field = page.getByRole('combobox', { name: 'Connection', exact: true }).element()
    expect(getComputedStyle(test.parentElement!).alignItems).toBe('end')
    expect(test.parentElement!.contains(signIn)).toBe(true)
    expect(Math.abs(bottom(test) - bottom(field))).toBeLessThanOrEqual(1)
    expect(bottom(signIn)).toBeLessThanOrEqual(bottom(test))
  })

  it('shows Deactivate workflow as a right-aligned secondary button with danger text', () => {
    const host = mount(
      <>
        <WorkflowEditor
          rawSnapshot={{ processName: 'K0801', version: '1', status: 'Active', tasks: [] }}
          environment="JDV920"
          omwObjectName="WF_K0801"
          writeClient={createOfflineStudioWriteClient('JDV920')}
          onPatchWire={vi.fn()}
        />
        <Button variant="secondary" size="sm">
          <span style={{ color: color.dangerText }}>Reference</span>
        </Button>
      </>,
      '900px',
    )
    const deactivate = page.getByRole('button', { name: 'Deactivate workflow' }).element()
    const reference = page.getByRole('button', { name: 'Reference' }).element()
    const [style, ref] = [getComputedStyle(deactivate), getComputedStyle(reference)]
    expect(style.backgroundColor).toBe(ref.backgroundColor)
    expect(style.borderColor).toBe(ref.borderColor)
    const labelColor = getComputedStyle(deactivate.firstElementChild!).color
    expect(labelColor).toBe(getComputedStyle(reference.firstElementChild!).color)
    expect(labelColor).not.toBe(ref.color)
    const bar = host.querySelector('[data-editor-mode-bar]')!
    expect(Math.round(deactivate.getBoundingClientRect().right)).toBe(
      Math.round(bar.getBoundingClientRect().right),
    )
  })
  it('drops the danger colour while Deactivate workflow is unavailable', () => {
    mount(
      <>
        <WorkflowEditor
          rawSnapshot={{ processName: 'K0801', version: '1', status: 'Active', tasks: [] }}
          lifecycle="shared"
          onPatchWire={vi.fn()}
        />
        <Button variant="secondary" size="sm" disabled>
          Reference
        </Button>
      </>,
      '900px',
    )
    const deactivate = page.getByRole('button', { name: 'Deactivate workflow' }).element()
    const reference = page.getByRole('button', { name: 'Reference' }).element()
    expect(deactivate).toBeDisabled()
    expect(getComputedStyle(deactivate.firstElementChild!).color).toBe(
      getComputedStyle(reference).color,
    )
  })
})
