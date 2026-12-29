import { createRoot, type RemixNode } from 'remix/component'
import { afterEach, describe, expect, it, vi } from 'vite-plus/test'

import { parseOrchestrationMetadata, type KeptAsSavedEntry } from './graph-ir.ts'
import { KeptAsSavedSection } from './KeptAsSavedSection.tsx'
import type { StepLiveSyncState } from './step-mappings-model.ts'
import { renderAvailableValuesTable } from './wire-mapper-tables.tsx'
import { WireMapper } from './WireMapper.tsx'

function nextFrames(count = 3): Promise<void> {
  return new Promise((resolve) => {
    let remaining = count
    const tick = () => {
      remaining -= 1
      if (remaining <= 0) {
        resolve()
      } else {
        requestAnimationFrame(tick)
      }
    }
    requestAnimationFrame(tick)
  })
}

async function waitUntil(predicate: () => boolean, maxAttempts = 30): Promise<void> {
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    if (predicate()) {
      return
    }
    await nextFrames(2)
  }
}

let root: ReturnType<typeof createRoot> | undefined

afterEach(() => {
  root?.dispose()
  root = undefined
  document.body.replaceChildren()
  vi.restoreAllMocks()
})

function mount(node: RemixNode, widthPx = 900): HTMLElement {
  const container = document.createElement('div')
  Object.assign(container.style, {
    width: `${widthPx}px`,
    boxSizing: 'border-box',
  })
  document.body.append(container)
  root = createRoot(container)
  root.render(node)
  root.flush()
  return container
}

const doc = parseOrchestrationMetadata(
  {
    name: 'ORCH_Polish',
    inputTypes: [
      { name: 'OrderNumber', type: 'Numeric' },
      { name: 'Branch', type: 'String' },
    ],
    orchestrationSteps: [
      {
        id: 'step_target',
        name: 'Post',
        type: 'ServiceRequest',
        subType: 'FORM_REQUEST',
        omwObjectName: 'SREQ_Post',
        transformations: [
          { input: 'OrderNumber', output: 'OrderNo' },
          { input: 'Branch', output: 'Plant', defaultValue: 'M30' },
        ],
      },
    ],
  },
  { omwObjectName: 'ORCH_Polish' },
)
const step = doc.steps[0]!
const stepLiveSync: StepLiveSyncState = {
  key: { objectId: 'SREQ_Post', stepId: step.id, documentRevision: 1 },
  status: 'current',
  stepInputs: [
    { name: 'OrderNo', type: 'Numeric', required: true },
    { name: 'Plant', type: 'String', required: false },
    { name: 'Spare', type: 'String', required: false },
  ],
  availableOutputs: [],
}

async function mountMapper(readOnly = false, width = 360) {
  const onUpsert = vi.fn()
  const onRemove = vi.fn()
  const container = mount(
    <WireMapper
      doc={doc}
      step={step}
      stepLiveSync={stepLiveSync}
      readOnly={readOnly}
      onUpsertTransformation={onUpsert}
      onRemoveTransformation={onRemove}
      onUpdateIterateOver={vi.fn()}
    />,
    width,
  )
  await waitUntil(() => {
    if (readOnly || width >= 680) {
      return container.querySelectorAll('select').length === 0
    }
    return container.querySelectorAll('select').length >= 3
  })
  return { container, onUpsert, onRemove }
}

const picker = (c: Element, target: string) =>
  c.querySelector<HTMLSelectElement>(`select[aria-label="Source for ${target}"]`)

function pick(select: HTMLSelectElement, value: string) {
  select.value = value
  select.dispatchEvent(new Event('change', { bubbles: true }))
  root!.flush()
}

const sourceRow = (c: Element, path: string) =>
  c.querySelector<HTMLTableRowElement>(`tr[data-wire-source="${path}"]`)!

function arm(c: Element, path: string) {
  sourceRow(c, path).click()
  root!.flush()
}

const entry = (key: string, note: string): KeptAsSavedEntry => ({
  path: key,
  key,
  value: 'QBATCH',
  reason: 'unverified-wire-spelling',
  note,
})

describe('OP2-B4b KeptAsSavedSection disclosure', () => {
  it('AT1: is a standard collapsed disclosure with a count, the hint and friendly names', () => {
    const container = mount(
      <KeptAsSavedSection
        variant="inspector"
        entries={[
          entry('jobQueue', 'Job queue values and scope'),
          entry('monitoringLevel', 'Monitoring switches'),
        ]}
      />,
    )
    const buttons = container.querySelectorAll('button')
    expect(buttons).toHaveLength(1)
    const toggle = buttons[0]!
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(toggle.textContent).toBe(
      "Can't be changed in Rondo. Saved to JD Edwards as it is.2 settings",
    )
    toggle.click()
    root!.flush()
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    const body = document.getElementById(toggle.getAttribute('aria-controls')!)!
    expect(body.textContent).toContain(
      "These settings were made in Oracle's Studio. Rondo keeps them exactly as they are when you save",
    )
    expect(body.textContent).toContain('Job queue')
    expect(body.textContent).not.toContain('Job queue values and scope')
    expect(body.textContent).toContain('Monitoring levels')
    expect(body.textContent).toContain('Diff & Source')
  })
})

describe('OP2-B4b WireMapper', () => {
  it('AT2: focusing a source row highlights it, its target row and the connected wire', async () => {
    const container = mount(
      <WireMapper
        doc={doc}
        step={step}
        stepLiveSync={stepLiveSync}
        onUpsertTransformation={vi.fn()}
        onRemoveTransformation={vi.fn()}
        onUpdateIterateOver={vi.fn()}
      />,
      900,
    )
    await waitUntil(() => container.querySelectorAll<SVGGElement>('svg g').length === 2)
    sourceRow(container, 'OrderNumber').dispatchEvent(new FocusEvent('focusin', { bubbles: true }))
    root!.flush()
    expect(sourceRow(container, 'OrderNumber').hasAttribute('data-highlighted')).toBe(true)
    expect(
      container.querySelector('tr[data-wire-target="OrderNo"]')!.hasAttribute('data-highlighted'),
    ).toBe(true)
    const wires = Array.from(container.querySelectorAll<SVGGElement>('svg g'))
    expect(wires.map((g) => g.style.opacity)).toEqual(['1', '0.22'])
  })

  it('AT3: keeps the armed banner sticky and lane headers level', async () => {
    const { container } = await mountMapper(false, 900)
    arm(container, 'OrderNumber')
    await nextFrames(2)
    const banner = container.querySelector('[role="status"]')!.parentElement!
    expect(getComputedStyle(banner).position).toBe('sticky')
    expect(getComputedStyle(banner.parentElement!).flexDirection).toBe('column')
    const spans = Array.from(container.querySelectorAll('span'))
    const headers = ['Available values', 'Step inputs'].map(
      (title) => spans.find((s) => s.textContent === title)!.parentElement!,
    )
    expect(headers[0]!.className).toBe(headers[1]!.className)
    expect(headers[0]!.getBoundingClientRect().height).toBeGreaterThanOrEqual(32)
    expect(
      Math.abs(headers[0]!.getBoundingClientRect().top - headers[1]!.getBoundingClientRect().top),
    ).toBeLessThanOrEqual(1)
  })

  it('AT3: assigns and clears a source from the per-row picker without arming', async () => {
    const { container, onUpsert, onRemove } = await mountMapper(false, 360)
    pick(picker(container, 'Spare')!, 'Branch')
    expect(onUpsert).toHaveBeenLastCalledWith(undefined, {
      source: 'Branch',
      target: 'Spare',
      extra: {},
    })
    expect(picker(container, 'OrderNo')!.value).toBe('OrderNumber')
    pick(picker(container, 'OrderNo')!, '')
    expect(onRemove).toHaveBeenCalledWith(0)
    pick(picker(container, 'Plant')!, '')
    expect(onUpsert).toHaveBeenLastCalledWith(1, {
      source: '',
      target: 'Plant',
      defaultValue: 'M30',
      extra: {},
    })
  })

  it('AT3: using the picker while armed does not connect the armed source', async () => {
    const { container, onUpsert } = await mountMapper(false, 360)
    arm(container, 'OrderNumber')
    picker(container, 'Spare')!.click()
    root!.flush()
    expect(onUpsert).not.toHaveBeenCalled()
  })

  it('AT3: offers no picker when read-only or wide', async () => {
    const ro = await mountMapper(true, 360)
    expect(ro.container.querySelectorAll('select')).toHaveLength(0)
    root!.dispose()
    document.body.replaceChildren()
    const wide = await mountMapper(false, 900)
    expect(wide.container.querySelectorAll('select')).toHaveLength(0)
  })

  it('AT4: marks Type, Sample and Where usable as secondary columns that hide when narrow', async () => {
    const container = mount(
      <div style={{ containerType: 'inline-size', width: '100%' }}>
        {renderAvailableValuesTable({
          items: [
            {
              group: 'Inputs',
              name: 'Branch',
              path: 'Branch',
              scopeLabel: 'Input',
              type: 'String',
              isArray: false,
              sample: 'M30',
              stepId: undefined,
              whereUsable: undefined,
            },
          ],
          onArmSource: vi.fn(),
          onToggleGroup: vi.fn(),
        })}
      </div>,
      1200,
    )
    await nextFrames(2)
    const secondary = (sel: string) =>
      Array.from(container.querySelectorAll(sel), (c) => c.hasAttribute('data-col-priority'))
    expect(secondary('thead th')).toEqual([false, false, true, true, true])
    expect(secondary('tr[data-row] td')).toEqual([false, false, true, true, true])
    const secondaryCell = container.querySelector<HTMLElement>(
      'tr[data-row] td[data-col-priority]',
    )!
    expect(secondaryCell.getAttribute('data-col-priority')).toBe('secondary')
    expect(getComputedStyle(secondaryCell).display).not.toBe('none')

    // Real Chromium @container (max-width: 560px) hides secondary columns when narrow
    container.style.width = '500px'
    await waitUntil(() => getComputedStyle(secondaryCell).display === 'none')
    expect(getComputedStyle(secondaryCell).display).toBe('none')
  })
})
