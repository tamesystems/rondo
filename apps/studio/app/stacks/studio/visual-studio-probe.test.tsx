// @vitest-environment happy-dom
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

import { createRoot } from 'remix/component'
import { afterEach, describe, expect, it, vi } from 'vite-plus/test'

import { createFakeOrchestrationClient } from '@tamesystems/rondo-host/testing'
import type { EnterpriseOne } from '@tamesystems/rondo-host'
import { parseStackSpec, type StackSpec } from '@tamesystems/rondo-stacks'

import { VisualStudio } from './VisualStudio.tsx'

// oxlint-disable-next-line typescript/unbound-method -- re-bound below with .call(this)
const insertRule = CSSStyleSheet.prototype.insertRule
CSSStyleSheet.prototype.insertRule = function (this: CSSStyleSheet, rule: string, index?: number) {
  try {
    return insertRule.call(this, rule, index)
  } catch {
    return 0
  }
}

interface DragSpyState {
  probeRenders: number
  samplerOpens: number
}

const dragSpy = vi.hoisted<DragSpyState>(() => ({
  probeRenders: 0,
  samplerOpens: 0,
}))

vi.mock('./declarative-drag.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./declarative-drag.ts')>()
  return {
    ...actual,
    createDomSampler: (options: Record<string, unknown>) => {
      dragSpy.samplerOpens += 1
      const renderCandidate = options['renderCandidate'] as (state: unknown) => unknown
      return actual.createDomSampler({
        hostEl: options['hostEl'] as HTMLElement,
        dragKey: options['dragKey'] as string,
        zoom: options['zoom'] as never,
        renderCandidate: (state: unknown) => {
          dragSpy.probeRenders += 1
          return renderCandidate(state) as never
        },
      })
    },
  }
})

function makeRect(left: number, top: number, width: number, height: number): DOMRect {
  return {
    left,
    top,
    width,
    height,
    right: left + width,
    bottom: top + height,
    x: left,
    y: top,
    toJSON: () => ({}),
  } as DOMRect
}

function pointerEvent(type: string, clientX: number, clientY: number, button = 0): PointerEvent {
  return new PointerEvent(type, { clientX, clientY, button, bubbles: true, cancelable: true })
}

function probeHostOf(element: HTMLElement): HTMLElement | undefined {
  let current: HTMLElement | null = element
  while (current !== null) {
    if (current.style.position === 'fixed' && current.style.left === '-10000px') {
      return current
    }
    current = current.parentElement
  }
  return undefined
}

function probeFixture(): StackSpec {
  const raw = {
    version: 1,
    meta: { id: 'visual-studio-probe', title: 'Probe' },
    orchestrations: {},
    initialState: {},
    initialCard: 'card-a',
    cards: [
      {
        id: 'card-a',
        title: 'Card A',
        blocks: [
          {
            kind: 'form',
            id: 'form-a',
            fields: [
              {
                id: 'field-a',
                kind: 'text',
                label: 'Field A',
                stateKey: 'fieldA',
              },
              {
                id: 'field-b',
                kind: 'text',
                label: 'Field B',
                stateKey: 'fieldB',
              },
            ],
            columns: 2,
            actions: [],
          },
          {
            kind: 'table',
            id: 'table-a',
            title: 'Table A',
            rowsPath: 'rows',
            columns: [
              { key: 'col-a', label: 'Column A' },
              { key: 'col-b', label: 'Column B' },
            ],
          },
        ],
      },
      { id: 'card-b', title: 'Card B', blocks: [] },
    ],
  }
  const parsed = parseStackSpec(raw)
  if (!parsed.ok) {
    throw new Error(`Expected valid fixture: ${parsed.errors.join(', ')}`)
  }
  return parsed.spec
}

function stubDragRects(dragKey: string, onProbe?: (probe: HTMLElement) => void): void {
  const prefix = `${dragKey.split(':')[0]}:`
  let captured = false
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: HTMLElement,
  ) {
    const probe = probeHostOf(this)
    const dragId = this.getAttribute('data-drag-id')
    if (probe !== undefined) {
      if (this === probe) {
        if (!captured && onProbe) {
          captured = true
          onProbe(probe)
        }
        return makeRect(-10000, 0, 800, 800)
      }
      if (dragId === dragKey) {
        const siblings = Array.from(
          probe.querySelectorAll<HTMLElement>(`[data-drag-id^="${prefix}"]`),
        )
        const index = siblings.indexOf(this)
        return makeRect(-10000 + (index + 1) * 100, 100, 80, 40)
      }
      return makeRect(-10000, 100, 0, 0)
    }
    if (dragId === dragKey) {
      return makeRect(100, 100, 80, 40)
    }
    if (this.querySelector(`[data-drag-id="${dragKey}"]`) !== null) {
      return makeRect(0, 0, 800, 600)
    }
    return makeRect(0, 0, 0, 0)
  })
}

function mountStudio(spec: StackSpec): {
  readonly container: HTMLElement
  readonly root: ReturnType<typeof createRoot>
} {
  const { client } = createFakeOrchestrationClient(() => ({}))
  const enterpriseOne: EnterpriseOne = {
    client,
    user: { userId: 'PROBE_TEST', environment: 'JDV920' },
  }
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  root.render(<VisualStudio spec={spec} enterpriseOne={enterpriseOne} onChange={vi.fn()} />)
  root.flush()
  return { container, root }
}

describe('M10 VisualStudio canvas-identical probe', () => {
  const disposals: (() => void)[] = []

  afterEach(() => {
    for (const dispose of disposals.splice(0)) {
      dispose()
    }
    vi.restoreAllMocks()
    dragSpy.probeRenders = 0
    dragSpy.samplerOpens = 0
    document.body.innerHTML = ''
  })

  it('renders the probe exactly like the canvas for scenario, viewport and preview data', () => {
    const spec = probeFixture()
    const { container, root } = mountStudio(spec)
    disposals.push(() => root.dispose())
    const scenarioButton = Array.from(container.querySelectorAll('button')).find(
      (button) => (button.textContent ?? '').trim() === 'Error',
    )
    const viewportButton = Array.from(container.querySelectorAll('button')).find(
      (button) => (button.textContent ?? '').trim() === 'Handheld',
    )
    expect(scenarioButton).toBeDefined()
    expect(viewportButton).toBeDefined()
    scenarioButton?.click()
    viewportButton?.click()
    root.flush()

    const dragKey = 'field:card-a:field-a'
    const source = container.querySelector<HTMLElement>(`[data-drag-id="${dragKey}"]`)
    const canvasRoot = source?.closest<HTMLElement>('[data-e1-viewport]')
    if (!canvasRoot) {
      throw new Error('Missing canvas root')
    }
    let probeHtml = ''
    stubDragRects(dragKey, (probe) => {
      probeHtml = probe.innerHTML
    })
    const canvasHtmlBefore = canvasRoot.outerHTML
    source?.dispatchEvent(pointerEvent('pointerdown', 120, 120))
    window.dispatchEvent(pointerEvent('pointermove', 220, 120))
    root.flush()
    expect(probeHtml).not.toBe('')
    expect(probeHtml).toBe(canvasHtmlBefore)
    // The probe carries the canvas viewport and scenario, not the default desktop/sample view.
    expect(probeHtml).toContain('data-e1-viewport="handheld"')
    expect(probeHtml).toContain('Previewing JDE error reply scenario')
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    root.flush()
  })

  it('sends zero requests during probe sampling and preview', async () => {
    const { client, calls, serviceCalls } = createFakeOrchestrationClient(() => ({}))
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(() => {
      throw new Error('fetch is forbidden')
    })
    const enterpriseOne: EnterpriseOne = {
      client,
      user: { userId: 'PROBE_LEDGER', environment: 'JDV920' },
    }
    const spec = probeFixture()
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    disposals.push(() => root.dispose())
    root.render(<VisualStudio spec={spec} enterpriseOne={enterpriseOne} onChange={vi.fn()} />)
    root.flush()
    const dragKey = 'field:card-a:field-a'
    stubDragRects(dragKey)
    const source = container.querySelector<HTMLElement>(`[data-drag-id="${dragKey}"]`)
    source?.dispatchEvent(pointerEvent('pointerdown', 120, 120))
    window.dispatchEvent(pointerEvent('pointermove', 220, 120))
    root.flush()
    expect(fetchSpy).not.toHaveBeenCalled()
    expect(calls).toEqual([])
    expect(serviceCalls).toEqual([])
    window.dispatchEvent(pointerEvent('pointerup', 220, 120))
    root.flush()
    expect(fetchSpy).not.toHaveBeenCalled()
    await new Promise((resolve) => setTimeout(resolve, 100))
  })

  it('stays within the committed probe-render ceiling for every item kind', () => {
    const baselinePath = resolve(
      import.meta.dirname,
      '../../../../../docs/verifiability/visual-studio-counters-baseline.json',
    )
    const baseline = JSON.parse(readFileSync(baselinePath, 'utf8')) as {
      readonly probeOpensPerDragStart: number
      readonly probeRendersPerDragStart: Readonly<Record<string, number>>
    }
    const entries = [
      { kind: 'card', dragKey: 'card:card-a', targetIndex: 1 },
      { kind: 'block', dragKey: 'block:card-a:form-a', targetIndex: 1 },
      { kind: 'field', dragKey: 'field:card-a:field-a', targetIndex: 1 },
      { kind: 'column', dragKey: 'column:card-a:table-a:col-a', targetIndex: 1 },
    ] as const
    for (const entry of entries) {
      const spec = probeFixture()
      const { container, root } = mountStudio(spec)
      disposals.push(() => root.dispose())
      dragSpy.probeRenders = 0
      dragSpy.samplerOpens = 0
      stubDragRects(entry.dragKey)
      const source = container.querySelector<HTMLElement>(`[data-drag-id="${entry.dragKey}"]`)
      if (!source) {
        throw new Error(`Missing source ${entry.dragKey}`)
      }
      source.dispatchEvent(pointerEvent('pointerdown', 120, 120))
      window.dispatchEvent(pointerEvent('pointermove', (entry.targetIndex + 1) * 100 + 20, 120))
      root.flush()
      window.dispatchEvent(
        new PointerEvent('pointerup', {
          clientX: (entry.targetIndex + 1) * 100 + 20,
          clientY: 120,
          button: 0,
          bubbles: true,
          cancelable: true,
        }),
      )
      root.flush()
      expect(dragSpy.samplerOpens, `${entry.kind} sampler opens`).toBe(
        baseline.probeOpensPerDragStart,
      )
      expect(
        dragSpy.probeRenders,
        `${entry.kind} probe renders must stay within committed ceiling`,
      ).toBeLessThanOrEqual(baseline.probeRendersPerDragStart[entry.kind] ?? 0)
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
      root.dispose()
      document.body.innerHTML = ''
      vi.restoreAllMocks()
    }
  })
})
