// @vitest-environment happy-dom
import { createRoot, type RemixNode } from 'remix/component'
import { afterEach, describe, expect, it, vi } from 'vite-plus/test'

import { parseOrchestrationMetadata, type KeptAsSavedEntry } from './graph-ir.ts'
import { KeptAsSavedSection } from './KeptAsSavedSection.tsx'
import type { StepLiveSyncState } from './step-mappings-model.ts'
import { renderAvailableValuesTable } from './wire-mapper-tables.tsx'
import { WireMapper } from './WireMapper.tsx'

const insertedRules: string[] = []
CSSStyleSheet.prototype.insertRule = (rule: string) => {
  insertedRules.push(rule)
  return 0
}

function rulesFor(el: Element): string {
  const classes = Array.from(el.classList)
  return insertedRules
    .filter((rule) => classes.some((name) => rule.includes(`.${name}`)))
    .join('\n')
}

let root: ReturnType<typeof createRoot> | undefined

afterEach(() => {
  root?.dispose()
  root = undefined
  document.body.replaceChildren()
  vi.restoreAllMocks()
})

function mount(node: RemixNode): HTMLElement {
  const container = document.createElement('div')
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

function mountMapper(readOnly = false, width = 360) {
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(
    () => new DOMRect(0, 0, width, 300),
  )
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
  )
  root!.flush()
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
  it('AT2: focusing a source row highlights it, its target row and the connected wire', () => {
    const rect = (x: number, y: number, width: number, height: number) =>
      new DOMRect(x, y, width, height)
    const layout = function (this: Element) {
      if (this instanceof HTMLTableRowElement) {
        return this.dataset['wireSource'] ? rect(0, 40, 200, 30) : rect(400, 40, 300, 30)
      }
      if (this.querySelector('table') && !this.querySelector('[aria-label="Visual Wire Mapper"]')) {
        const paired = this.querySelectorAll('table').length === 2
        if (paired) {
          return rect(0, 0, 700, 300)
        }
        return this.querySelector('[data-wire-source]')
          ? rect(0, 0, 200, 300)
          : rect(400, 0, 300, 300)
      }
      return rect(0, 0, 0, 0)
    }
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(layout)
    vi.stubGlobal(
      'ResizeObserver',
      class {
        readonly run: () => void
        constructor(run: () => void) {
          this.run = run
        }
        observe() {
          queueMicrotask(this.run)
        }
        disconnect() {}
      },
    )
    const container = mount(
      <WireMapper
        doc={doc}
        step={step}
        stepLiveSync={stepLiveSync}
        onUpsertTransformation={vi.fn()}
        onRemoveTransformation={vi.fn()}
        onUpdateIterateOver={vi.fn()}
      />,
    )
    root!.flush()
    sourceRow(container, 'OrderNumber').dispatchEvent(new FocusEvent('focusin', { bubbles: true }))
    root!.flush()
    expect(sourceRow(container, 'OrderNumber').hasAttribute('data-highlighted')).toBe(true)
    expect(
      container.querySelector('tr[data-wire-target="OrderNo"]')!.hasAttribute('data-highlighted'),
    ).toBe(true)
    const wires = Array.from(container.querySelectorAll<SVGGElement>('svg g'))
    expect(wires.map((g) => g.style.opacity)).toEqual(['1', '0.22'])
    vi.unstubAllGlobals()
  })

  it('AT3: keeps the armed banner sticky and lane headers level', () => {
    const { container } = mountMapper()
    arm(container, 'OrderNumber')
    const banner = container.querySelector('[role="status"]')!.parentElement!
    expect(rulesFor(banner)).toMatch(/position:\s*sticky/)
    expect(rulesFor(banner.parentElement!)).toMatch(/flex-direction:\s*column/)
    const spans = Array.from(container.querySelectorAll('span'))
    const headers = ['Available values', 'Step inputs'].map(
      (title) => spans.find((s) => s.textContent === title)!.parentElement!,
    )
    expect(headers[0]!.className).toBe(headers[1]!.className)
    expect(rulesFor(headers[0]!)).toMatch(/min-height:\s*32px/)
  })

  it('AT3: assigns and clears a source from the per-row picker without arming', () => {
    const { container, onUpsert, onRemove } = mountMapper()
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

  it('AT3: using the picker while armed does not connect the armed source', () => {
    const { container, onUpsert } = mountMapper()
    arm(container, 'OrderNumber')
    picker(container, 'Spare')!.click()
    root!.flush()
    expect(onUpsert).not.toHaveBeenCalled()
  })

  it('AT3: offers no picker when read-only or wide', () => {
    expect(mountMapper(true).container.querySelectorAll('select')).toHaveLength(0)
    root!.dispose()
    document.body.replaceChildren()
    expect(mountMapper(false, 900).container.querySelectorAll('select')).toHaveLength(0)
  })

  it('AT4: marks Type, Sample and Where usable as secondary columns that hide when narrow', () => {
    const container = mount(
      renderAvailableValuesTable({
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
      }),
    )
    const secondary = (sel: string) =>
      Array.from(container.querySelectorAll(sel), (c) => c.hasAttribute('data-col-priority'))
    expect(secondary('thead th')).toEqual([false, false, true, true, true])
    expect(secondary('tr[data-row] td')).toEqual([false, false, true, true, true])
    expect(
      container
        .querySelector('tr[data-row] td[data-col-priority]')!
        .getAttribute('data-col-priority'),
    ).toBe('secondary')
    const css = rulesFor(container.querySelector('table')!)
    expect(css).toMatch(/max-width:\s*1099px/)
    expect(css).toMatch(/max-width:\s*560px/)
  })
})
