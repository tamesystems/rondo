import { createRoot } from 'remix/component'
import { afterEach, describe, expect, it, vi } from 'vite-plus/test'
import { page } from 'vite-plus/test/browser'

import { createFakeOrchestrationClient } from '@tamesystems/rondo-host/testing'
import type { EnterpriseOne } from '@tamesystems/rondo-host'
import { parseStackSpec, type StackSpec } from '@tamesystems/rondo-stacks'

import baseline from '../../../../../docs/verifiability/visual-studio-counters-baseline.json' with { type: 'json' }
import { VisualStudio } from './VisualStudio.tsx'

interface DragSpyState {
  probeRenders: number
  samplerOpens: number
  firstCandidateHtml: string
  captureFirstHtml: boolean
}

const dragSpy = vi.hoisted<DragSpyState>(() => ({
  probeRenders: 0,
  samplerOpens: 0,
  firstCandidateHtml: '',
  captureFirstHtml: false,
}))

vi.mock('./declarative-drag.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./declarative-drag.ts')>()
  return {
    ...actual,
    createDomSampler: (options: Record<string, unknown>) => {
      dragSpy.samplerOpens += 1
      const renderCandidate = options['renderCandidate'] as (state: unknown) => unknown
      let callIndex = 0
      return actual.createDomSampler({
        hostEl: options['hostEl'] as HTMLElement,
        dragKey: options['dragKey'] as string,
        zoom: options['zoom'] as never,
        renderCandidate: (state: unknown) => {
          if (dragSpy.captureFirstHtml && callIndex === 1 && dragSpy.firstCandidateHtml === '') {
            const probe = document.querySelector<HTMLElement>('[data-drag-probe="true"]')
            if (probe !== null) {
              dragSpy.firstCandidateHtml = probe.innerHTML
            }
          }
          callIndex += 1
          dragSpy.probeRenders += 1
          return renderCandidate(state) as never
        },
      })
    },
  }
})

function pointerEvent(type: string, clientX: number, clientY: number, button = 0): PointerEvent {
  return new PointerEvent(type, {
    clientX,
    clientY,
    button,
    buttons: type === 'pointerup' ? 0 : 1,
    pointerId: 1,
    pointerType: 'mouse',
    isPrimary: true,
    bubbles: true,
    cancelable: true,
  })
}

function centerOf(el: HTMLElement): { x: number; y: number } {
  const rect = el.getBoundingClientRect()
  return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }
}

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

function mountStudio(
  spec: StackSpec,
  enterpriseOneOverride?: EnterpriseOne,
): {
  readonly container: HTMLElement
  readonly root: ReturnType<typeof createRoot>
} {
  document.body.style.margin = '0'
  const { client } = createFakeOrchestrationClient(() => ({}))
  const enterpriseOne: EnterpriseOne = enterpriseOneOverride ?? {
    client,
    user: { userId: 'PROBE_TEST', environment: 'JDV920' },
  }
  const container = document.createElement('div')
  Object.assign(container.style, {
    width: '100vw',
    height: '100vh',
    display: 'flex',
    flexDirection: 'column',
    boxSizing: 'border-box',
  })
  document.body.append(container)
  const root = createRoot(container)
  root.render(
    <VisualStudio
      spec={spec}
      enterpriseOne={enterpriseOne}
      initialFocusMode={true}
      onChange={vi.fn()}
    />,
  )
  root.flush()
  return { container, root }
}

describe('M10 VisualStudio canvas-identical probe in real Chromium', () => {
  const disposals: (() => void)[] = []

  afterEach(async () => {
    for (const dispose of disposals.splice(0)) {
      dispose()
    }
    vi.restoreAllMocks()
    dragSpy.probeRenders = 0
    dragSpy.samplerOpens = 0
    dragSpy.firstCandidateHtml = ''
    dragSpy.captureFirstHtml = false
    document.body.innerHTML = ''
    document.body.style.margin = ''
    await page.viewport(1280, 800)
  })

  it('renders the probe exactly like the canvas for scenario, viewport and preview data', async () => {
    await page.viewport(1360, 860)
    const spec = probeFixture()
    const { container, root } = mountStudio(spec)
    disposals.push(() => root.dispose())
    await nextFrames(4)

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
    await nextFrames(2)

    const dragKey = 'field:card-a:field-a'
    const source = container.querySelector<HTMLElement>(`[data-drag-id="${dragKey}"]`)!
    const target = container.querySelector<HTMLElement>('[data-drag-id="field:card-a:field-b"]')!
    const canvasRoot = source.closest<HTMLElement>('[data-e1-viewport]')
    if (!canvasRoot) {
      throw new Error('Missing canvas root')
    }

    const start = centerOf(source)
    const dest = centerOf(target)
    dragSpy.captureFirstHtml = true
    const canvasHtmlBefore = canvasRoot.outerHTML

    source.dispatchEvent(pointerEvent('pointerdown', start.x, start.y))
    window.dispatchEvent(pointerEvent('pointermove', dest.x, dest.y))
    root.flush()

    expect(dragSpy.firstCandidateHtml).not.toBe('')
    expect(dragSpy.firstCandidateHtml).toBe(canvasHtmlBefore)
    // The probe carries the canvas viewport and scenario, not the default desktop/sample view.
    expect(dragSpy.firstCandidateHtml).toContain('data-e1-viewport="handheld"')
    expect(dragSpy.firstCandidateHtml).toContain('Previewing JDE error reply scenario')

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    root.flush()
  })

  it('sends zero requests during probe sampling and preview', async () => {
    await page.viewport(1360, 860)
    const { client, calls, serviceCalls } = createFakeOrchestrationClient(() => ({}))
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(() => {
      throw new Error('fetch is forbidden')
    })
    const enterpriseOne: EnterpriseOne = {
      client,
      user: { userId: 'PROBE_LEDGER', environment: 'JDV920' },
    }
    const spec = probeFixture()
    const { container, root } = mountStudio(spec, enterpriseOne)
    disposals.push(() => root.dispose())
    await nextFrames(4)

    const source = container.querySelector<HTMLElement>('[data-drag-id="field:card-a:field-a"]')!
    const target = container.querySelector<HTMLElement>('[data-drag-id="field:card-a:field-b"]')!
    const start = centerOf(source)
    const dest = centerOf(target)

    source.dispatchEvent(pointerEvent('pointerdown', start.x, start.y))
    window.dispatchEvent(pointerEvent('pointermove', dest.x, dest.y))
    root.flush()
    expect(fetchSpy).not.toHaveBeenCalled()
    expect(calls).toEqual([])
    expect(serviceCalls).toEqual([])
    window.dispatchEvent(pointerEvent('pointerup', dest.x, dest.y))
    root.flush()
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it('stays within the committed probe-render ceiling for every item kind', async () => {
    await page.viewport(1360, 860)
    const ceilings = baseline.probeRendersPerDragStart as Readonly<Record<string, number>>
    const entries = [
      { kind: 'card', dragKey: 'card:card-a', targetKey: 'card:card-b' },
      { kind: 'block', dragKey: 'block:card-a:form-a', targetKey: 'block:card-a:table-a' },
      { kind: 'field', dragKey: 'field:card-a:field-a', targetKey: 'field:card-a:field-b' },
      {
        kind: 'column',
        dragKey: 'column:card-a:table-a:col-a',
        targetKey: 'column:card-a:table-a:col-b',
      },
    ] as const
    for (const entry of entries) {
      const spec = probeFixture()
      const { container, root } = mountStudio(spec)
      disposals.push(() => root.dispose())
      await nextFrames(4)

      dragSpy.probeRenders = 0
      dragSpy.samplerOpens = 0
      const source = container.querySelector<HTMLElement>(`[data-drag-id="${entry.dragKey}"]`)
      const target = container.querySelector<HTMLElement>(`[data-drag-id="${entry.targetKey}"]`)
      if (!source || !target) {
        throw new Error(`Missing source or target for ${entry.kind}`)
      }
      const start = centerOf(source)
      const dest = centerOf(target)
      source.dispatchEvent(pointerEvent('pointerdown', start.x, start.y))
      window.dispatchEvent(pointerEvent('pointermove', dest.x, dest.y))
      root.flush()
      window.dispatchEvent(pointerEvent('pointerup', dest.x, dest.y))
      root.flush()

      expect(dragSpy.samplerOpens, `${entry.kind} sampler opens`).toBe(
        baseline.probeOpensPerDragStart,
      )
      expect(
        dragSpy.probeRenders,
        `${entry.kind} probe renders must stay within committed ceiling`,
      ).toBeLessThanOrEqual(ceilings[entry.kind] ?? 0)

      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
      root.dispose()
      document.body.innerHTML = ''
    }
  })
})
