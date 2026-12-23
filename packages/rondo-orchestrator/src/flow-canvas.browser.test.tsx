import { createRoot, type Handle } from 'remix/component'
import { afterEach, describe, expect, it } from 'vite-plus/test'

import { FlowCanvas } from './FlowCanvas.tsx'
import {
  analyzeOrchestrationGraph,
  applyCanvasCommand,
  viewOrchestrationDraft,
  type CanvasCommand,
  type OrchestrationWorkbenchDoc,
  type Point,
} from './core.ts'
import {
  TEST_EDIT_CONTEXT,
  openTestOrchestration,
  stepKeyForStepId,
  testTicket,
} from './testing.ts'

function nextFrames(count = 2): Promise<void> {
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

async function waitForLayoutSettled(container: HTMLElement): Promise<void> {
  for (let attempt = 0; attempt < 15; attempt += 1) {
    await nextFrames(2)
    const world = container.querySelector<HTMLElement>('[data-flow-stage-world="true"]')
    const polylines = world?.querySelectorAll('svg polyline') ?? []
    if (world !== null && world.getBoundingClientRect().width > 200 && polylines.length > 0) {
      return
    }
  }
}

function pointerEvent(type: string, clientX: number, clientY: number): PointerEvent {
  return new PointerEvent(type, {
    clientX,
    clientY,
    button: 0,
    buttons: type === 'pointerup' ? 0 : 1,
    pointerId: 1,
    pointerType: 'mouse',
    isPrimary: true,
    bubbles: true,
    cancelable: true,
  })
}

function openDoc(
  name: string,
  steps: readonly Record<string, unknown>[],
): OrchestrationWorkbenchDoc {
  return openTestOrchestration(
    {
      name,
      shortName: name,
      description: `${name} description`,
      productCode: '41',
      orchestrationSteps: steps,
    },
    name,
  )
}

function polylinePoints(polyline: SVGPolylineElement): readonly Point[] {
  return (polyline.getAttribute('points') ?? '')
    .trim()
    .split(/\s+/)
    .filter((token) => token !== '')
    .map((token) => {
      const [xText, yText] = token.split(',')
      return { x: Number.parseFloat(xText ?? ''), y: Number.parseFloat(yText ?? '') }
    })
}

function expectRealSvgConnectorsTouchCardCenters(
  container: HTMLElement,
  expectedEdgeCount: number,
  zoom = 1,
): void {
  const world = container.querySelector<HTMLElement>('[data-flow-stage-world="true"]')
  expect(world).not.toBeNull()
  const worldRect = world!.getBoundingClientRect()
  const polylines = [...(world!.querySelectorAll<SVGPolylineElement>('svg polyline') ?? [])]
  expect(polylines).toHaveLength(expectedEdgeCount)

  // Convert real DOM rects into unscaled stageWorld coordinates.
  const boxes = [...world!.querySelectorAll<HTMLElement>('[data-step-key], [data-node]')].map(
    (el) => {
      const rect = el.getBoundingClientRect()
      return {
        id: el.getAttribute('data-step-id') ?? el.getAttribute('data-node') ?? '',
        left: (rect.left - worldRect.left) / zoom,
        top: (rect.top - worldRect.top) / zoom,
        width: rect.width / zoom,
        height: rect.height / zoom,
      }
    },
  )
  expect(boxes.length).toBeGreaterThanOrEqual(2)

  const touchesBottomCenter = (point: Point): boolean =>
    boxes.some(
      (box) =>
        Math.abs(point.x - (box.left + box.width / 2)) < 2.5 &&
        Math.abs(point.y - (box.top + box.height)) < 2.5,
    )
  const touchesTopCenter = (point: Point): boolean =>
    boxes.some(
      (box) =>
        Math.abs(point.x - (box.left + box.width / 2)) < 2.5 && Math.abs(point.y - box.top) < 2.5,
    )

  for (const polyline of polylines) {
    const pts = polylinePoints(polyline)
    expect(pts.length).toBeGreaterThanOrEqual(2)
    expect(touchesBottomCenter(pts[0]!)).toBe(true)
    expect(touchesTopCenter(pts[pts.length - 1]!)).toBe(true)
  }
}

interface MountedFlow {
  readonly container: HTMLElement
  readonly commands: CanvasCommand[]
  currentDoc(): OrchestrationWorkbenchDoc
  flush(): void
  dispose(): void
}

const cleanups: (() => void)[] = []

afterEach(() => {
  for (const fn of cleanups.splice(0)) {
    fn()
  }
  document.body.innerHTML = ''
})

async function mountRealFlow(
  initialDoc: OrchestrationWorkbenchDoc,
  options?: { readonly applyCommands?: boolean; readonly width?: number },
): Promise<MountedFlow> {
  let current = initialDoc
  const commands: CanvasCommand[] = []
  let refresh: (() => void) | undefined

  function Host(handle: Handle) {
    refresh = () => {
      void handle.update()
    }
    return () => {
      const draft = viewOrchestrationDraft(current)
      return (
        <FlowCanvas
          doc={draft}
          analysis={analyzeOrchestrationGraph(draft)}
          selection={{ kind: 'none' }}
          stepIndex={current.stepIndex}
          captureDocumentTicket={() => testTicket(current)}
          dispatch={(command) => {
            commands.push(command)
            if (options?.applyCommands === true) {
              const applied = applyCanvasCommand(current, command, TEST_EDIT_CONTEXT)
              if (applied.kind === 'applied') {
                current = applied.doc
                refresh?.()
              }
            }
          }}
        />
      )
    }
  }

  const container = document.createElement('div')
  Object.assign(container.style, {
    width: `${options?.width ?? 1040}px`,
    height: '760px',
    overflow: 'auto',
    boxSizing: 'border-box',
  })
  document.body.append(container)
  const root = createRoot(container)
  root.render(<Host />)
  root.flush()
  await waitForLayoutSettled(container)

  const dispose = () => {
    root.dispose()
    container.remove()
  }
  cleanups.push(dispose)

  return {
    container,
    commands,
    currentDoc: () => current,
    flush: () => root.flush(),
    dispose,
  }
}

function centerOf(el: HTMLElement): Point {
  const rect = el.getBoundingClientRect()
  return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }
}

describe('FlowCanvas in real Chromium', () => {
  it('lays out rest geometry, @container styles, and exact SVG polyline contact with card centers', async () => {
    const doc = openDoc('ORCH_RealRestGeometry', [
      { id: 'step-0', name: 'Fetch Order', type: 'FormRequest' },
      {
        id: 'rule-1',
        name: 'Check Credit Hold',
        type: 'Rule',
        trueActions: [{ id: 'step-t', name: 'Notify Approver', type: 'Notification' }],
        falseActions: [{ id: 'step-f', name: 'Release Order', type: 'FormRequest' }],
      },
    ])
    const flow = await mountRealFlow(doc)

    const world = flow.container.querySelector<HTMLElement>('[data-flow-stage-world="true"]')!
    expect(world).not.toBeNull()
    const step0 = flow.container.querySelector<HTMLElement>('[data-step-id="step-0"]')!
    const rule1 = flow.container.querySelector<HTMLElement>('[data-step-id="rule-1"]')!
    const stepT = flow.container.querySelector<HTMLElement>('[data-step-id="step-t"]')!
    const stepF = flow.container.querySelector<HTMLElement>('[data-step-id="step-f"]')!

    // Real Remix 3 @layer + @container styles apply without any CSSStyleSheet stub.
    expect(getComputedStyle(step0).containerType).toBe('inline-size')
    const r0 = step0.getBoundingClientRect()
    const rRule = rule1.getBoundingClientRect()
    const rT = stepT.getBoundingClientRect()
    const rF = stepF.getBoundingClientRect()

    expect(r0.height).toBeGreaterThan(40)
    expect(r0.bottom).toBeLessThan(rRule.top)
    expect(rRule.bottom).toBeLessThan(rT.top)
    expect(rRule.bottom).toBeLessThan(rF.top)
    // True and false branches sit side-by-side in separate horizontal columns without overlapping.
    expect(rT.right).toBeLessThan(rF.left)

    // 6 edges: start->step-0, step-0->rule-1, rule-1->step-t, rule-1->step-f, step-t->end, step-f->end
    expectRealSvgConnectorsTouchCardCenters(flow.container, 6)
  })

  it('keeps a small drag on origin (verifying stageWorld vs -termTrim) and reflows unfocused cards on drag', async () => {
    const doc = openDoc('ORCH_RealLinearDrag', [
      { id: 'step-a', name: 'Step Alpha', type: 'Notification' },
      { id: 'step-b', name: 'Step Beta', type: 'Notification' },
      { id: 'step-c', name: 'Step Gamma', type: 'Notification' },
    ])
    const flow = await mountRealFlow(doc, { applyCommands: true })

    const world = flow.container.querySelector<HTMLElement>('[data-flow-stage-world="true"]')!
    // termTrim trims excess height from the Start terminal; stageWorld carries negative marginTop.
    expect(Number.parseFloat(world.style.marginTop)).toBeLessThanOrEqual(0)

    const cardA = flow.container.querySelector<HTMLElement>('[data-step-id="step-a"]')!
    const cardB = flow.container.querySelector<HTMLElement>('[data-step-id="step-b"]')!
    expect(document.activeElement).toBe(document.body)

    const rectABefore = cardA.getBoundingClientRect()
    const rectBBefore = cardB.getBoundingClientRect()
    const startCenter = centerOf(cardA)

    // Small drag just past the 4px threshold must stay on origin and dispatch zero commands.
    cardA.dispatchEvent(pointerEvent('pointerdown', startCenter.x, startCenter.y))
    window.dispatchEvent(pointerEvent('pointermove', startCenter.x + 6, startCenter.y + 5))
    await nextFrames(2)
    expect(document.querySelector('[data-drag-floating="true"]')).not.toBeNull()
    window.dispatchEvent(pointerEvent('pointerup', startCenter.x + 6, startCenter.y + 5))
    await nextFrames(2)
    expect(flow.commands).toEqual([])
    expect(document.querySelector('[data-drag-floating="true"]')).toBeNull()

    // Unfocused card drag to Step Beta reflows Step Beta upward and commits on release.
    expect(document.activeElement).toBe(document.body)
    const targetCenter = centerOf(cardB)
    cardA.dispatchEvent(pointerEvent('pointerdown', startCenter.x, startCenter.y))
    window.dispatchEvent(pointerEvent('pointermove', targetCenter.x, targetCenter.y))
    await nextFrames(12)

    const floating = document.querySelector<HTMLElement>('[data-drag-floating="true"]')
    expect(floating).not.toBeNull()
    expect(floating!.getBoundingClientRect().height).toBeCloseTo(rectABefore.height * 1.015, 0)
    // Live reflow moved Step Beta above its resting position while Step Alpha is dragged over it.
    expect(cardB.getBoundingClientRect().top).toBeLessThan(rectBBefore.top - 10)

    window.dispatchEvent(pointerEvent('pointerup', targetCenter.x, targetCenter.y))
    await nextFrames(4)

    expect(flow.commands).toHaveLength(1)
    expect(flow.commands[0]?.action.kind).toBe('move')
    expect(viewOrchestrationDraft(flow.currentDoc()).steps.map((step) => step.id)).toEqual([
      'step-b',
      'step-a',
      'step-c',
    ])
    expect(document.querySelector('[data-drag-floating="true"]')).toBeNull()
    expectRealSvgConnectorsTouchCardCenters(flow.container, 4)
  })

  it('cancels cross-branch drag on Escape with full rest restore, then commits cross-branch drop', async () => {
    const doc = openDoc('ORCH_RealCrossBranch', [
      {
        id: 'rule-1',
        name: 'Route Order',
        type: 'Rule',
        trueActions: [{ id: 'step-t', name: 'Approve', type: 'Notification' }],
        falseActions: [{ id: 'step-f', name: 'Reject', type: 'Notification' }],
      },
    ])
    const flow = await mountRealFlow(doc, { applyCommands: true })
    const ruleKey = stepKeyForStepId(flow.currentDoc(), 'rule-1')!
    const stepTKey = stepKeyForStepId(flow.currentDoc(), 'step-t')!

    const cardT = flow.container.querySelector<HTMLElement>('[data-step-id="step-t"]')!
    const cardF = flow.container.querySelector<HTMLElement>('[data-step-id="step-f"]')!
    const restT = cardT.getBoundingClientRect()
    const restF = cardF.getBoundingClientRect()
    const startCenter = centerOf(cardT)
    const targetPoint = { x: restF.left + restF.width / 2, y: restF.top + 12 }

    // Rest state has 5 edges: start->rule-1, rule-1->step-t, rule-1->step-f, step-t->end, step-f->end.
    expectRealSvgConnectorsTouchCardCenters(flow.container, 5)

    // Drag across branches and press Escape -> zero commands, rest geometry restored.
    cardT.dispatchEvent(pointerEvent('pointerdown', startCenter.x, startCenter.y))
    window.dispatchEvent(pointerEvent('pointermove', targetPoint.x, targetPoint.y))
    await nextFrames(8)
    expect(document.querySelector('[data-drag-floating="true"]')).not.toBeNull()

    window.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
    )
    await nextFrames(14)

    expect(flow.commands).toEqual([])
    expect(document.querySelector('[data-drag-floating="true"]')).toBeNull()
    expect(Math.abs(cardT.getBoundingClientRect().left - restT.left)).toBeLessThan(2)
    expect(Math.abs(cardF.getBoundingClientRect().top - restF.top)).toBeLessThan(2)

    // Now drop across branches -> commits move into false branch and updates real layout + edges.
    cardT.dispatchEvent(pointerEvent('pointerdown', startCenter.x, startCenter.y))
    window.dispatchEvent(pointerEvent('pointermove', targetPoint.x, targetPoint.y))
    await nextFrames(4)
    window.dispatchEvent(pointerEvent('pointerup', targetPoint.x, targetPoint.y))
    await nextFrames(6)

    expect(flow.commands).toHaveLength(1)
    expect(flow.commands[0]?.action).toMatchObject({
      kind: 'move',
      key: stepTKey,
      to: { lane: { kind: 'branch', parent: ruleKey, arm: 'false' } },
    })
    const updatedRule = viewOrchestrationDraft(flow.currentDoc()).steps[0]!
    expect(updatedRule.trueActions.map((step) => step.id)).toEqual([])
    expect(updatedRule.falseActions.map((step) => step.id)).toContain('step-t')
    expect(updatedRule.falseActions.map((step) => step.id)).toContain('step-f')

    const movedT = flow.container.querySelector<HTMLElement>('[data-step-id="step-t"]')!
    const movedF = flow.container.querySelector<HTMLElement>('[data-step-id="step-f"]')!
    expect(
      Math.abs(movedT.getBoundingClientRect().left - movedF.getBoundingClientRect().left),
    ).toBeLessThan(2)
    // Edges: start->rule-1, rule-1->first, first->second, second->end (empty true arm emits no edge).
    expectRealSvgConnectorsTouchCardCenters(flow.container, 4)
  })

  it.each([85, 115] as const)(
    'scales real DOM geometry and commits drag accurately at %i%% zoom',
    async (percent) => {
      const doc = openDoc(`ORCH_RealZoom_${percent}`, [
        { id: 'step-a', name: 'Step Alpha', type: 'Notification' },
        { id: 'step-b', name: 'Step Beta', type: 'Notification' },
      ])
      const flow = await mountRealFlow(doc, { applyCommands: true })

      const cardA = flow.container.querySelector<HTMLElement>('[data-step-id="step-a"]')!
      const widthAt100 = cardA.getBoundingClientRect().width

      const zoomBtn = [...flow.container.querySelectorAll<HTMLButtonElement>('button')].find(
        (btn) => btn.textContent?.trim() === `${percent}%`,
      )
      expect(zoomBtn).toBeDefined()
      zoomBtn!.click()
      flow.flush()
      await nextFrames(3)

      const zoom = percent / 100
      const zoomedWidth = cardA.getBoundingClientRect().width
      expect(zoomedWidth).toBeCloseTo(widthAt100 * zoom, 0)

      const cardB = flow.container.querySelector<HTMLElement>('[data-step-id="step-b"]')!
      const startCenter = centerOf(cardA)
      const targetCenter = centerOf(cardB)

      cardA.dispatchEvent(pointerEvent('pointerdown', startCenter.x, startCenter.y))
      window.dispatchEvent(pointerEvent('pointermove', targetCenter.x, targetCenter.y))
      await nextFrames(4)
      window.dispatchEvent(pointerEvent('pointerup', targetCenter.x, targetCenter.y))
      await nextFrames(4)

      expect(flow.commands).toHaveLength(1)
      expect(viewOrchestrationDraft(flow.currentDoc()).steps.map((step) => step.id)).toEqual([
        'step-b',
        'step-a',
      ])
      expectRealSvgConnectorsTouchCardCenters(flow.container, 3, zoom)
    },
  )
})
