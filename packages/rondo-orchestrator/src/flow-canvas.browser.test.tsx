import { createRoot, type Handle } from 'remix/component'
import { afterEach, describe, expect, it } from 'vite-plus/test'
import { userEvent } from 'vite-plus/test/browser'

import { color, tone } from '@tamesystems/rondo-ui'

import { FlowCanvas } from './FlowCanvas.tsx'
import {
  analyzeOrchestrationGraph,
  applyCanvasCommand,
  createOfflineStudioClient,
  viewOrchestrationDraft,
  type CanvasCommand,
  type CanvasSelection,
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
  options?: {
    readonly applyCommands?: boolean
    readonly width?: number
    readonly openable?: boolean
    readonly attention?: Readonly<Record<string, number>>
  },
): Promise<MountedFlow> {
  let current = initialDoc
  let selection: CanvasSelection = { kind: 'none' }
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
          selection={selection}
          stepIndex={current.stepIndex}
          stepUnmappedCounts={
            new Map(
              Object.entries(options?.attention ?? {}).map(([id, count]) => [
                stepKeyForStepId(current, id)!,
                count,
              ]),
            )
          }
          captureDocumentTicket={() => testTicket(current)}
          onOpenStepUdo={options?.openable === true ? () => undefined : undefined}
          dispatch={(command) => {
            commands.push(command)
            if (command.action.kind === 'select') {
              selection = command.action.to
              refresh?.()
            }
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

async function inventoryTransferDoc(
  overrides: Readonly<Record<string, unknown>> = {},
): Promise<OrchestrationWorkbenchDoc> {
  const single = await createOfflineStudioClient().getSingleUdo('ORCH', 'ORCH_InventoryTransfer')
  return openTestOrchestration({ ...single.metaData, ...overrides }, 'ORCH_InventoryTransfer')
}

/** Resolves a design token to the computed color the browser paints. */
function paintedColor(token: string): string {
  const probe = document.createElement('span')
  probe.style.color = token
  document.body.append(probe)
  const painted = getComputedStyle(probe).color
  probe.remove()
  return painted
}

function cardOf(flow: MountedFlow, stepId: string): HTMLElement {
  const card = flow.container.querySelector<HTMLElement>(`[data-step-id="${stepId}"]`)
  expect(card, stepId).not.toBeNull()
  return card!
}

function buttonNamed(root: ParentNode, text: string): HTMLButtonElement {
  const found = [...root.querySelectorAll<HTMLButtonElement>('button')].find(
    (button) => button.textContent?.trim() === text,
  )
  expect(found, `button ${text}`).toBeDefined()
  return found!
}

/** The pills a terminal paints after its title; folded and hidden ones have no box. */
function shownTerminalPills(flow: MountedFlow, kind: 'start' | 'end'): readonly string[] {
  const body = flow.container.querySelector<HTMLElement>(`[data-flow-node="${kind}"] button > span`)
  expect(body, kind).not.toBeNull()
  return [...body!.children]
    .slice(2)
    .filter((pill) => pill.getBoundingClientRect().width > 0)
    .map((pill) => pill.textContent ?? '')
}

function branchDoc(name: string): OrchestrationWorkbenchDoc {
  return openDoc(name, [
    {
      id: 'rule-1',
      name: 'Route Order',
      type: 'Rule',
      trueActions: [{ id: 'step-t', name: 'Approve', type: 'Notification' }],
      falseActions: [{ id: 'step-f', name: 'Reject', type: 'Notification' }],
    },
  ])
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

  it('tightens InventoryTransfer cards at 1000x760: no empty handler band, whole component names, crisp actions and a compact strip with Fit', async () => {
    const flow = await mountRealFlow(await inventoryTransferDoc(), { width: 1000, openable: true })

    // Cards without a failure handler stop at the meta line instead of a 40px empty band.
    for (const stepId of ['step_lookup_lot', 'step_rule_lot_ok', 'step_notify_hold']) {
      const height = cardOf(flow, stepId).getBoundingClientRect().height
      expect(height, `${stepId} height`).toBeGreaterThan(80)
      expect(height, `${stepId} height`).toBeLessThanOrEqual(118)
    }
    // The handler step still names its failure handler inside the same card.
    const transfer = cardOf(flow, 'step_p4113_transfer')
    const handler = transfer.querySelector<HTMLElement>(
      '[title="Runs NTF_TransferFailureAlert on failure"]',
    )
    expect(handler).not.toBeNull()
    expect(handler!.getBoundingClientRect().width).toBeGreaterThan(60)
    expect(handler!.getBoundingClientRect().bottom).toBeLessThanOrEqual(
      transfer.getBoundingClientRect().bottom,
    )

    // Component names use the free width instead of clipping at 120px.
    for (const chip of flow.container.querySelectorAll<HTMLElement>('[data-step-key] code')) {
      expect(chip.scrollWidth, chip.textContent ?? '').toBeLessThanOrEqual(chip.clientWidth)
    }
    expect(
      cardOf(flow, 'step_lookup_lot').querySelector('code')!.getBoundingClientRect().width,
    ).toBeGreaterThan(132)
    expect(transfer.textContent).toContain('which writes F4111.')

    // Actions is a 24px ghost icon button, and Open component reads as a link.
    const lookup = cardOf(flow, 'step_lookup_lot')
    const actions = lookup.querySelector<HTMLElement>('[aria-label="Actions for Check the lot"]')!
    expect(actions.textContent?.trim()).toBe('⋯')
    expect(actions.getBoundingClientRect().width).toBe(24)
    expect(actions.getBoundingClientRect().height).toBe(24)
    expect(getComputedStyle(actions).backgroundColor).toBe('rgba(0, 0, 0, 0)')
    expect(getComputedStyle(actions).borderTopWidth).toBe('0px')
    const open = buttonNamed(lookup, 'Open component')
    expect(getComputedStyle(open).color).toBe(paintedColor(color.brand))
    expect(getComputedStyle(open).backgroundColor).toBe('rgba(0, 0, 0, 0)')
    expect(getComputedStyle(open).borderTopWidth).toBe('0px')

    // Fit sits with the zoom levels on one 28px strip, and returns to a zoom that fits the stage.
    const stage = flow.container.querySelector<HTMLElement>('[data-flow-stage-scroll="true"]')!
    const strip = stage.previousElementSibling as HTMLElement
    const fit = buttonNamed(strip, 'Fit')
    expect(strip.getBoundingClientRect().height).toBeLessThanOrEqual(28)
    expect(Math.abs(centerOf(fit).y - centerOf(buttonNamed(strip, '100%')).y)).toBeLessThan(2)
    expect(Math.abs(centerOf(fit).y - centerOf(strip.querySelector('input')!).y)).toBeLessThan(2)
    const widthAt100 = lookup.getBoundingClientRect().width
    buttonNamed(strip, '115%').click()
    flow.flush()
    await nextFrames(3)
    expect(lookup.getBoundingClientRect().width).toBeGreaterThan(widthAt100 + 10)
    fit.click()
    flow.flush()
    await nextFrames(3)
    expect(lookup.getBoundingClientRect().width).toBeCloseTo(widthAt100, 0)
    expect(buttonNamed(strip, '100%').getAttribute('aria-pressed')).toBe('true')
    expect(fit.title).toBe('')
    fit.dispatchEvent(new Event('focusin', { bubbles: true }))
    flow.flush()
    await nextFrames()
    const fitTip = strip.querySelector<HTMLElement>('[role="tooltip"]')
    expect(fitTip?.textContent).toBe('Fit the flow to the canvas width')
    expect(fitTip!.getBoundingClientRect().height).toBeGreaterThan(16)
    fit.dispatchEvent(new Event('focusout', { bubbles: true }))
    flow.flush()
    await nextFrames()
  })

  it('clamps step descriptions to two whole lines so "writes F4111" stays readable on narrow lanes', async () => {
    const flow = await mountRealFlow(await inventoryTransferDoc(), { width: 560, openable: true })
    const transfer = cardOf(flow, 'step_p4113_transfer')
    const text = 'Submits the P4113_W4113A transfer, which writes F4111.'
    const description = transfer.querySelector<HTMLElement>(`[title="${text}"]`)!
    expect(description.textContent).toBe(text)
    expect(transfer.getBoundingClientRect().width).toBeLessThan(300)

    const lineHeight = Number.parseFloat(getComputedStyle(description).lineHeight)
    const box = description.getBoundingClientRect()
    // Two lines, nothing cut off sideways or below, and the card grew to hold them.
    expect(getComputedStyle(description).webkitLineClamp).toBe('2')
    expect(box.height).toBeGreaterThan(lineHeight * 1.5)
    expect(box.height).toBeLessThan(lineHeight * 2.5)
    expect(description.scrollWidth).toBeLessThanOrEqual(description.clientWidth)
    expect(description.scrollHeight).toBeLessThanOrEqual(description.clientHeight)
    const meta = transfer.lastElementChild as HTMLElement
    expect(box.bottom).toBeLessThanOrEqual(meta.getBoundingClientRect().top)
    expect(meta.getBoundingClientRect().bottom).toBeLessThanOrEqual(
      transfer.getBoundingClientRect().bottom,
    )
    expectRealSvgConnectorsTouchCardCenters(flow.container, 6)
  })

  it('selects a step on a real pointer click on the card and on its title', async () => {
    const doc = openDoc('ORCH_RealClick', [
      { id: 'step-a', name: 'Step Alpha', type: 'Notification' },
      { id: 'step-b', name: 'Step Beta', type: 'Notification', description: 'Tells the lead.' },
    ])
    const flow = await mountRealFlow(doc, { applyCommands: true })
    const keyA = stepKeyForStepId(flow.currentDoc(), 'step-a')!
    const keyB = stepKeyForStepId(flow.currentDoc(), 'step-b')!

    // Pointer capture moves to the stage on pointerdown; the click must still select the card.
    await userEvent.click(cardOf(flow, 'step-a'))
    await nextFrames(2)
    expect(flow.commands.map((command) => command.action)).toEqual([
      { kind: 'select', to: { kind: 'step', key: keyA } },
    ])
    expect(cardOf(flow, 'step-a').getAttribute('data-selected')).toBe('true')
    expect(cardOf(flow, 'step-b').getAttribute('data-selected')).toBeNull()

    await userEvent.click(cardOf(flow, 'step-b').querySelector('[title="Step Beta"]')!)
    await nextFrames(2)
    expect(flow.commands.at(-1)?.action).toEqual({
      kind: 'select',
      to: { kind: 'step', key: keyB },
    })
    expect(cardOf(flow, 'step-b').getAttribute('data-selected')).toBe('true')
    expect(cardOf(flow, 'step-a').getAttribute('data-selected')).toBeNull()

    // A click on the empty stage selects nothing.
    const stage = flow.container.querySelector<HTMLElement>('[data-flow-stage-scroll="true"]')!
    await userEvent.click(stage, { position: { x: 6, y: 6 } })
    await nextFrames(2)
    expect(flow.commands).toHaveLength(2)
  })

  it('rings search matches with a solid 2px brand border and tint', async () => {
    const flow = await mountRealFlow(branchDoc('ORCH_RealSearch'))
    const input = flow.container.querySelector<HTMLInputElement>('input[aria-label="Find a step"]')!
    await userEvent.fill(input, 'Approve')
    flow.flush()
    // The border colour eases in over 120ms.
    await nextFrames(16)

    const match = cardOf(flow, 'step-t')
    expect(match.getAttribute('data-search-match')).toBe('true')
    const painted = getComputedStyle(match)
    expect(painted.borderTopStyle).toBe('solid')
    expect(painted.borderTopWidth).toBe('2px')
    expect(painted.borderTopColor).toBe(paintedColor(color.brand))
    expect(painted.backgroundColor).toBe(paintedColor(color.brandTint))

    const other = getComputedStyle(cardOf(flow, 'step-f'))
    expect(other.borderTopWidth).toBe('1px')
    expect(other.backgroundColor).toBe(paintedColor(color.surface))
    // The thicker ring must not move the card or its connectors.
    expectRealSvgConnectorsTouchCardCenters(flow.container, 5)
  })

  it('keeps lane pills above the floating drag card and marks an emptied lane as a drop target', async () => {
    const flow = await mountRealFlow(branchDoc('ORCH_RealLaneHint'), { applyCommands: true })
    const lane = (arm: 'true' | 'false'): HTMLElement =>
      flow.container.querySelector<HTMLElement>(`[data-lane-label="${arm}"]`)!
    const dropHint = (arm: 'true' | 'false'): readonly string[] =>
      [...lane(arm).querySelectorAll<HTMLElement>('span')]
        .filter((span) => span.textContent?.startsWith('Drop here') === true)
        .filter((span) => span.getBoundingClientRect().width > 0)
        .map((span) => span.textContent ?? '')
    expect(dropHint('true')).toEqual([])
    expect(dropHint('false')).toEqual([])

    const cardT = cardOf(flow, 'step-t')
    const restF = cardOf(flow, 'step-f').getBoundingClientRect()
    const startCenter = centerOf(cardT)
    const targetPoint = { x: restF.left + restF.width / 2, y: restF.top + 12 }
    cardT.dispatchEvent(pointerEvent('pointerdown', startCenter.x, startCenter.y))
    window.dispatchEvent(pointerEvent('pointermove', targetPoint.x, targetPoint.y))
    await nextFrames(8)

    const floating = document.querySelector<HTMLElement>('[data-drag-floating="true"]')
    expect(floating).not.toBeNull()
    const floatingLayer = Number(getComputedStyle(floating!).zIndex)
    for (const arm of ['true', 'false'] as const) {
      expect(getComputedStyle(lane(arm)).position).toBe('absolute')
      expect(Number(getComputedStyle(lane(arm)).zIndex), arm).toBeGreaterThan(floatingLayer)
    }
    expect(dropHint('true')).toEqual(['Drop here · True branch is empty'])
    expect(dropHint('false')).toEqual([])
    const hint = [...lane('true').querySelectorAll<HTMLElement>('span')].find(
      (span) => span.textContent === 'Drop here · True branch is empty',
    )!
    expect(hint.getBoundingClientRect().right).toBeLessThanOrEqual(
      lane('true').getBoundingClientRect().right,
    )

    window.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
    )
    await nextFrames(14)
    expect(flow.commands).toEqual([])
    expect(dropHint('true')).toEqual([])
    expect(getComputedStyle(lane('true')).zIndex).toBe('auto')
  })

  it('names what Start and End fold, and words missing outputs in full', async () => {
    const full = await mountRealFlow(await inventoryTransferDoc({ stateful: true }), { width: 560 })
    expect(cardOf(full, 'step_lookup_lot').getBoundingClientRect().width).toBeLessThan(300)
    expect(shownTerminalPills(full, 'start')).toEqual(['6 inputs', '+2 more'])
    expect(shownTerminalPills(full, 'end')).toEqual(['2 outputs missing'])
    const end = full.container.querySelector<HTMLElement>('[data-flow-node="end"]')!
    expect(end.getAttribute('aria-label')).toBe('End, 2 outputs missing, 2 outputs')
    const badge = end.querySelector<HTMLElement>('[title="2 outputs missing"]')!
    expect(badge.getBoundingClientRect().right).toBeLessThanOrEqual(
      end.getBoundingClientRect().right,
    )
    full.dispose()

    const one = await mountRealFlow(
      await inventoryTransferDoc({
        inputTypes: [
          { name: 'BranchPlant', type: 'String', required: true },
          { name: 'LotNumber', type: 'String' },
        ],
        outputs: [{ name: 'Status', source: 'RuleResult', type: 'String' }],
      }),
      { width: 560 },
    )
    // A fold pill always counts what it hides, even one pill, so it never clips.
    expect(shownTerminalPills(one, 'start')).toEqual(['2 inputs', '+1 more'])
    expect(shownTerminalPills(one, 'end')).toEqual(['1 output missing'])
    expect(one.container.querySelector('[data-flow-node="end"]')?.getAttribute('aria-label')).toBe(
      'End, 1 output missing, 1 output',
    )
  })

  const stripOf = (flow: MountedFlow): HTMLElement =>
    flow.container.querySelector<HTMLElement>('[data-flow-stage-scroll="true"]')!
      .previousElementSibling as HTMLElement

  /** A Rule whose two lanes hold a pill-heavy step and a one-pill step, so cards are narrow at 560px. */
  function pillDoc(extra: Readonly<Record<string, unknown>> = {}): OrchestrationWorkbenchDoc {
    return openDoc('ORCH_RealPills', [
      {
        id: 'rule',
        name: 'Route',
        type: 'Rule',
        trueActions: [
          {
            id: 'busy',
            name: 'Post the transfer',
            type: 'ServiceRequest',
            subType: 'FORM_REQUEST',
            omwObjectName: 'SREQ_P4113_InventoryTransfer',
            continueOnError: true,
            errorHandler: 'NTF_TransferFailureAlert',
            iterateOver: 'Lines',
            transformations: [
              { input: 'a', output: 'b' },
              { input: 'c', output: 'd' },
            ],
          },
        ],
        falseActions: [
          {
            id: 'one',
            name: 'Alert the lead',
            type: 'Notification',
            omwObjectName: 'NTF_Short',
            continueOnError: true,
            transformations: [{ input: 'a', output: 'b' }],
            ...extra,
          },
        ],
      },
    ])
  }

  it.each([1000, 1440])(
    'names the failure handler in a whole pill instead of a clipped top-bar badge at %ipx',
    async (width) => {
      const flow = await mountRealFlow(await inventoryTransferDoc(), { width, openable: true })
      const transfer = cardOf(flow, 'step_p4113_transfer')
      const topBar = transfer.firstElementChild as HTMLElement
      expect(topBar.textContent).not.toMatch(/failure|⚠/u)
      // The badge row keeps only whole badges.
      for (const badge of topBar.querySelectorAll<HTMLElement>('[title] > span')) {
        expect(badge.scrollWidth, badge.textContent ?? '').toBeLessThanOrEqual(badge.clientWidth)
      }

      const meta = transfer.lastElementChild as HTMLElement
      const pill = meta.querySelector<HTMLElement>(
        '[data-pill-no-clip][title="Runs NTF_TransferFailureAlert on failure"]',
      )!
      expect(pill).not.toBeNull()
      expect(pill.textContent).toBe('Has failure handler')
      expect(pill.querySelector('[title]')).toBeNull()
      expect(getComputedStyle(pill).backgroundColor).toBe(paintedColor(tone.info.bg))
      expect(pill.querySelector('svg')).not.toBeNull()
      expect(pill.scrollWidth).toBeLessThanOrEqual(pill.clientWidth)
      const box = pill.getBoundingClientRect()
      const card = transfer.getBoundingClientRect()
      expect(box.right).toBeLessThanOrEqual(card.right)
      expect(box.bottom).toBeLessThanOrEqual(card.bottom)
      expectRealSvgConnectorsTouchCardCenters(flow.container, 6)
    },
  )

  it('folds hidden pills into a whole "+N more" that takes their strongest tone', async () => {
    const flow = await mountRealFlow(pillDoc(), { width: 560, attention: { busy: 2 } })
    const busy = cardOf(flow, 'busy')
    expect(busy.getBoundingClientRect().width).toBeLessThan(300)
    const more = busy.querySelector<HTMLElement>('[data-pill-more]')!
    expect(more).not.toBeNull()
    const hidden = more.getAttribute('title')!.split(', ')
    expect(hidden.length).toBeGreaterThan(1)
    expect(more.textContent).toBe(`+${hidden.length} more`)
    expect(more.scrollWidth).toBeLessThanOrEqual(more.clientWidth)
    expect(more.getBoundingClientRect().right).toBeLessThanOrEqual(
      busy.getBoundingClientRect().right,
    )
    expect(hidden).toContain('Has failure handler')
    expect(getComputedStyle(more).backgroundColor).toBe(paintedColor(tone.warning.bg))
    expect(more.querySelector('svg')).not.toBeNull()

    // One hidden pill is still counted, never named, so the fold pill cannot outgrow the card.
    const single = await mountRealFlow(pillDoc(), { width: 560, attention: { one: 3 } })
    const one = cardOf(single, 'one')
    const fold = [...one.querySelectorAll<HTMLElement>('[data-pill-more]')].map(
      (pill) => pill.textContent,
    )
    expect(fold.every((label) => /^\+\d+ more$/u.test(label ?? ''))).toBe(true)
    expect(one.textContent).not.toMatch(/\+Contin|\+\d+ (?!more)/u)
    expect(one.textContent).toContain('3 need attention')
    // A folded danger pill outranks a folded warning.
    const danger = await mountRealFlow(pillDoc(), { width: 560, attention: { busy: 1 } })
    const firstShown = cardOf(danger, 'busy').querySelector<HTMLElement>('[data-pill-no-clip]')!
    expect(firstShown.textContent).toBe('1 needs attention')
    expect(getComputedStyle(firstShown).backgroundColor).toBe(paintedColor(tone.danger.bg))
  })

  it.each([1000, 1440, 600])(
    'keeps the canvas strip on one row with a flexing search and no match buttons until a query at %ipx',
    async (width) => {
      const flow = await mountRealFlow(await inventoryTransferDoc(), { width, openable: true })
      const strip = stripOf(flow)
      expect(getComputedStyle(strip).flexWrap).toBe('nowrap')
      expect(strip.getBoundingClientRect().height).toBeLessThanOrEqual(28)
      const input = strip.querySelector<HTMLInputElement>('input[aria-label="Find a step"]')!
      // The field is the search group's first child; the group sits directly in the strip's row.
      let field: HTMLElement = input
      while (field.parentElement!.parentElement!.tagName !== 'DIV') {
        field = field.parentElement!
      }
      const painted = getComputedStyle(field)
      expect([painted.flexGrow, painted.flexShrink, painted.flexBasis]).toEqual(['1', '1', '96px'])
      expect(painted.maxWidth).toBe('150px')
      expect(field.getBoundingClientRect().width).toBeLessThanOrEqual(150)
      expect(field.getBoundingClientRect().width).toBeGreaterThanOrEqual(width >= 1000 ? 150 : 80)
      const matchButtons = () =>
        [...strip.querySelectorAll<HTMLButtonElement>('button')].filter((button) =>
          (button.getAttribute('aria-label') ?? '').endsWith('match'),
        )
      expect(matchButtons()).toHaveLength(0)
      expect(strip.textContent).not.toMatch(/[↑↓]/u)
      const fit = buttonNamed(strip, 'Fit')
      expect(fit.getBoundingClientRect().right).toBeLessThanOrEqual(
        strip.getBoundingClientRect().right,
      )

      await userEvent.fill(input, 'lot')
      flow.flush()
      await nextFrames(3)
      expect(matchButtons().map((button) => button.getAttribute('aria-label'))).toEqual([
        'Previous match',
        'Next match',
      ])
      expect(strip.getBoundingClientRect().height).toBeLessThanOrEqual(28)
      expect(buttonNamed(strip, 'Fit').getBoundingClientRect().right).toBeLessThanOrEqual(
        strip.getBoundingClientRect().right,
      )
      for (const item of strip.querySelectorAll<HTMLElement>('button, [data-step-search-count]')) {
        expect(item.getBoundingClientRect().height, item.textContent ?? '').toBeLessThanOrEqual(26)
      }
    },
  )

  it('wraps pills under a long component name instead of truncating the name', async () => {
    const flow = await mountRealFlow(pillDoc(), { width: 560, attention: { busy: 2 } })
    const busy = cardOf(flow, 'busy')
    expect(busy.getBoundingClientRect().width).toBeLessThan(300)
    const meta = busy.lastElementChild!.firstElementChild as HTMLElement
    expect(getComputedStyle(meta).flexWrap).toBe('wrap')
    expect(getComputedStyle(meta).rowGap).toBe('4px')
    const chip = meta.querySelector<HTMLElement>('code')!
    expect(chip.textContent).toBe('SREQ_P4113_InventoryTransfer')
    expect(chip.scrollWidth).toBeLessThanOrEqual(chip.clientWidth)
    const pills = [...meta.querySelectorAll<HTMLElement>('[data-pill-no-clip], [data-pill-more]')]
    expect(pills.length).toBeGreaterThan(0)
    const card = busy.getBoundingClientRect()
    for (const pill of pills) {
      const box = pill.getBoundingClientRect()
      expect(box.top, pill.textContent ?? '').toBeGreaterThanOrEqual(
        chip.getBoundingClientRect().bottom,
      )
      expect(box.right, pill.textContent ?? '').toBeLessThanOrEqual(card.right)
      expect(box.bottom, pill.textContent ?? '').toBeLessThanOrEqual(card.bottom)
      expect(pill.scrollWidth, pill.textContent ?? '').toBeLessThanOrEqual(pill.clientWidth)
    }
    // Every card is still as tall as its layout box, so connectors meet card edges.
    expectRealSvgConnectorsTouchCardCenters(flow.container, 5)
  })
})
