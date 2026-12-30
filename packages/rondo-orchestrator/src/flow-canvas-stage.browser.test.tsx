import { createRoot, type Handle } from 'remix/component'
import { afterEach, describe, expect, it, vi } from 'vite-plus/test'

import { FlowCanvas } from './FlowCanvas.tsx'
import {
  analyzeOrchestrationGraph,
  applyCanvasCommand,
  arrangementForWidth,
  buildFlowTree,
  declareMoves,
  flowCardWidth,
  flowTreeStepKeys,
  layoutFlow,
  openWorkbenchDoc,
  viewOrchestrationDraft,
  type CanvasCommand,
  type FlowTree,
  type OrchestrationWorkbenchDoc,
  type StudioSingleUdoResponse,
} from './core.ts'
import { CANVAS_FIXTURE_NAMES, loadCanvasFixture } from './canvas-work.test-support.ts'
import {
  TEST_EDIT_CONTEXT,
  openTestOrchestration,
  stepKeyForStepId,
  testTicket,
} from './testing.ts'

const STAGE_METRICS = {
  rowGap: 10,
  laneGap: 16,
  branchGap: 8,
  horizontalPadding: 10,
  laneLabelHeight: 16,
} as const

function flushMicrotasks(): Promise<void> {
  return new Promise((done) => setTimeout(done, 25))
}

function nextFrames(count = 4): Promise<void> {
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

function snapshotOf(opened: OrchestrationWorkbenchDoc): Record<string, unknown> {
  return viewOrchestrationDraft(opened).rawSnapshot
}

function openDoc(
  rows: readonly Record<string, unknown>[],
  name: string,
): OrchestrationWorkbenchDoc {
  const single: StudioSingleUdoResponse = {
    omwObjectName: name,
    name,
    description: `${name} description`,
    udoType: 'ORCH',
    productCode: '41',
    lifecycle: 'personal',
    metaData: {
      name,
      shortDesc: `${name} description`,
      description: `${name} description`,
      productCode: '41',
      orchestrationSteps: rows,
    },
    rawEnvelope: {},
  }
  const opened = openWorkbenchDoc({ family: 'orchestration', single })
  if (opened.family !== 'orchestration') {
    throw new Error('Expected orchestration workbench doc')
  }
  return opened
}

function parsePx(value: string): number {
  const parsed = Number.parseFloat(value)
  if (!Number.isFinite(parsed)) {
    throw new Error(`Expected a pixel value, got "${value}"`)
  }
  return parsed
}

interface BoxStyle {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

function renderedBox(element: HTMLElement): BoxStyle {
  return {
    x: parsePx(element.style.left),
    y: parsePx(element.style.top),
    width: parsePx(element.style.width),
    height: parsePx(element.style.height),
  }
}

function overlaps(left: BoxStyle, right: BoxStyle): boolean {
  return (
    left.x < right.x + right.width &&
    right.x < left.x + left.width &&
    left.y < right.y + right.height &&
    right.y < left.y + left.height
  )
}

function treeFromDocument(
  doc: ReturnType<typeof viewOrchestrationDraft>,
  stepIndex: OrchestrationWorkbenchDoc['stepIndex'],
): FlowTree {
  return buildFlowTree(doc.rawSnapshot, stepIndex)
}

function trueBranchMoveTarget(
  opened: OrchestrationWorkbenchDoc,
  container: HTMLElement,
  grabX: number,
  grabY: number,
): { readonly x: number; readonly y: number } {
  const keyMove = stepKeyForStepId(opened, 'step-move')
  const tree = buildFlowTree(snapshotOf(opened), opened.stepIndex)
  const keyChild = tree.rows[0]?.trueBranch.rows[0]?.key
  if (keyMove === undefined || keyChild === undefined) {
    throw new Error('Expected keys for step-move and dup-step')
  }
  const branchMove = declareMoves(tree, keyMove).find(
    (candidate) =>
      candidate.move !== null &&
      candidate.move.lane.kind === 'branch' &&
      candidate.move.lane.arm === 'true' &&
      candidate.move.before === keyChild,
  )
  expect(branchMove).toBeDefined()
  if (branchMove === undefined) {
    throw new Error('Expected a true-branch move candidate')
  }
  const scrollEl = container.querySelector<HTMLElement>('[data-flow-stage-scroll="true"]')!
  const worldEl = container.querySelector<HTMLElement>('[data-flow-stage-world="true"]')!
  const sampleCard = container.querySelector<HTMLElement>('[data-step-key]')!
  const stageWidth = scrollEl.getBoundingClientRect().width
  const cardHeight =
    Number.parseFloat(sampleCard.style.height) || sampleCard.getBoundingClientRect().height
  const arrangement = arrangementForWidth(stageWidth)
  const branchMetrics = {
    ...STAGE_METRICS,
    cardHeight,
  }
  const branchTree = branchMove.state()
  const branchLayout = layoutFlow({
    tree: branchTree,
    metrics: branchMetrics,
    cardWidth: flowCardWidth({
      tree: branchTree,
      metrics: branchMetrics,
      width: stageWidth,
      arrangement,
    }),
    arrangement,
  })
  const movedBox = branchLayout.boxes.find(
    (box) => box.ref.kind === 'step' && box.ref.key === keyMove,
  )
  expect(movedBox).toBeDefined()
  if (movedBox === undefined) {
    throw new Error('Expected a moved step box')
  }
  const worldRect = worldEl.getBoundingClientRect()
  return { x: worldRect.left + movedBox.x + grabX, y: worldRect.top + movedBox.y + grabY }
}

describe('R12 slice 10 projected Flow stage', () => {
  const roots: { dispose(): void }[] = []

  afterEach(() => {
    for (const root of roots.splice(0)) {
      root.dispose()
    }
    vi.restoreAllMocks()
    document.body.innerHTML = ''
    document.body.style.margin = ''
  })

  it('renders one flat list of cards keyed by StepKey in document order with no card nested in another', () => {
    const opened = openDoc(
      [
        { id: 'step-a', name: 'Step A', type: 'Notification' },
        {
          id: 'rule-1',
          name: 'Rule One',
          type: 'Rule',
          trueActions: [{ id: 'step-t', name: 'Step T', type: 'Notification' }],
          falseActions: [{ id: 'step-f', name: 'Step F', type: 'Notification' }],
        },
        { id: 'step-b', name: 'Step B', type: 'Notification' },
      ],
      'ORCH_FlatStage',
    )
    const doc = viewOrchestrationDraft(opened)
    const container = document.createElement('div')
    Object.assign(container.style, { width: '800px', height: '600px' })
    document.body.append(container)
    const root = createRoot(container)
    roots.push(root)
    root.render(
      <FlowCanvas
        doc={doc}
        analysis={analyzeOrchestrationGraph(doc)}
        selection={{ kind: 'none' }}
        stepIndex={opened.stepIndex}
      />,
    )
    root.flush()

    const cards = [...container.querySelectorAll<HTMLElement>('[data-step-id]')]
    expect(cards.map((card) => card.getAttribute('data-step-id'))).toEqual([
      'step-a',
      'rule-1',
      'step-t',
      'step-f',
      'step-b',
    ])
    const parent = cards[0]?.parentElement
    expect(parent).not.toBeNull()
    for (const card of cards) {
      expect(card.parentElement).toBe(parent)
    }
    for (const card of cards) {
      for (const other of cards) {
        if (card !== other) {
          expect(card.contains(other)).toBe(false)
        }
      }
    }
    const expectedKeys = flowTreeStepKeys(buildFlowTree(snapshotOf(opened), opened.stepIndex))
    expect(cards.map((card) => card.getAttribute('data-step-key'))).toEqual(expectedKeys)
  })

  it('keeps the same card element and focus through a dispatched cross-branch move', async () => {
    const opened = openDoc(
      [
        {
          id: 'rule-1',
          name: 'Rule One',
          type: 'Rule',
          trueActions: [{ id: 'step-t', name: 'Step T', type: 'Notification' }],
          falseActions: [{ id: 'step-f', name: 'Step F', type: 'Notification' }],
        },
        { id: 'step-b', name: 'Step B', type: 'Notification' },
      ],
      'ORCH_CrossBranchFocus',
    )
    const keyRule = stepKeyForStepId(opened, 'rule-1')
    const keyF = stepKeyForStepId(opened, 'step-f')
    if (keyRule === undefined || keyF === undefined) {
      throw new Error('Expected keys for rule-1 and step-f')
    }
    interface Harness {
      dispatch?: (command: CanvasCommand) => void
    }
    let current = opened
    const harness: Harness = {}
    function ControlledFlow(handle: Handle<Record<string, never>>) {
      return () => {
        const draft = viewOrchestrationDraft(current)
        const dispatch = (command: CanvasCommand): void => {
          const result = applyCanvasCommand(current, command, TEST_EDIT_CONTEXT)
          if (result.kind !== 'applied') {
            throw new Error(`Expected applied command, got ${result.kind}`)
          }
          current = result.doc
          void handle.update()
        }
        harness.dispatch = dispatch
        return (
          <FlowCanvas
            doc={draft}
            analysis={analyzeOrchestrationGraph(draft)}
            selection={{ kind: 'none' }}
            stepIndex={current.stepIndex}
            captureDocumentTicket={() => testTicket(current)}
            dispatch={dispatch}
          />
        )
      }
    }
    const container = document.createElement('div')
    Object.assign(container.style, { width: '800px', height: '600px' })
    document.body.append(container)
    const root = createRoot(container)
    roots.push(root)
    root.render(<ControlledFlow />)
    root.flush()

    const cardBefore = container.querySelector<HTMLElement>('[data-step-id="step-f"]')
    expect(cardBefore).not.toBeNull()
    const focusTarget = cardBefore?.querySelector<HTMLElement>('button')
    expect(focusTarget).not.toBeNull()
    focusTarget?.focus()
    expect(document.activeElement).toBe(focusTarget)

    const ticket = testTicket(current)
    harness.dispatch?.({
      ticket,
      action: {
        kind: 'move',
        key: keyF,
        to: { lane: { kind: 'branch', parent: keyRule, arm: 'true' }, before: null },
      },
    })
    await flushMicrotasks()
    root.flush()

    const cardAfter = container.querySelector<HTMLElement>('[data-step-id="step-f"]')
    expect(cardAfter).toBe(cardBefore)
    expect(cardAfter?.isConnected).toBe(true)
    expect(document.activeElement).toBe(focusTarget)
    const expectedKeys = flowTreeStepKeys(
      treeFromDocument(viewOrchestrationDraft(current), current.stepIndex),
    )
    expect(
      [...container.querySelectorAll<HTMLElement>('[data-step-id]')].map((card) =>
        card.getAttribute('data-step-key'),
      ),
    ).toEqual(expectedKeys)
  })

  it('positions every layout box from layoutFlow at 600 px lanes and 360 px stacked for every canvas fixture', async () => {
    document.body.style.margin = '0'
    for (const name of CANVAS_FIXTURE_NAMES) {
      const fixture = loadCanvasFixture(name)
      const rows = fixture.metaData.orchestrationSteps as unknown as readonly Record<
        string,
        unknown
      >[]
      const opened = openTestOrchestration(
        { ...fixture.metaData, orchestrationSteps: rows },
        fixture.metaData.name,
      )
      const doc = viewOrchestrationDraft(opened)
      const tree = treeFromDocument(doc, opened.stepIndex)
      for (const width of [600, 360] as const) {
        const container = document.createElement('div')
        Object.assign(container.style, {
          width: `${width}px`,
          height: '400px',
          display: 'flex',
          flexDirection: 'column',
          boxSizing: 'border-box',
        })
        document.body.append(container)
        const root = createRoot(container)
        roots.push(root)
        root.render(
          <FlowCanvas
            doc={doc}
            analysis={analyzeOrchestrationGraph(doc)}
            selection={{ kind: 'none' }}
            stepIndex={opened.stepIndex}
          />,
        )
        root.flush()
        await nextFrames(4)
        root.flush()
        await nextFrames(2)
        root.flush()

        const scrollEl = container.querySelector<HTMLElement>('[data-flow-stage-scroll="true"]')!
        const sampleEl = container.querySelector<HTMLElement>('[data-flow-card-sample="true"]')!
        const measuredStageWidth = scrollEl.getBoundingClientRect().width
        const measuredCardHeight = sampleEl.getBoundingClientRect().height
        expect(measuredStageWidth).toBeGreaterThan(0)
        expect(measuredCardHeight).toBeGreaterThan(20)
        // Confirm lanes mode at 600px and stacked mode at 360px.
        const arrangement = arrangementForWidth(measuredStageWidth)
        expect(arrangement).toBe(width < 480 ? 'stacked' : 'lanes')
        const metrics = { ...STAGE_METRICS, cardHeight: measuredCardHeight }
        const expected = layoutFlow({
          tree,
          metrics,
          cardWidth: flowCardWidth({ tree, metrics, width: measuredStageWidth, arrangement }),
          arrangement,
        })
        expect(container.querySelectorAll('[data-flow-card-sample]')).toHaveLength(1)
        const cards = [...container.querySelectorAll<HTMLElement>('[data-step-key]')]
        const rendered: BoxStyle[] = []
        for (const box of expected.boxes) {
          const selector =
            box.ref.kind === 'step'
              ? `[data-step-key="${box.ref.key}"]`
              : `[data-node="${box.ref.kind}"]`
          const element = container.querySelector<HTMLElement>(selector)
          expect(element, `${name} ${width} ${selector}`).not.toBeNull()
          if (element === null) {
            continue
          }
          const actual = renderedBox(element)
          expect(actual.x, `${name} ${width} ${selector} x`).toBeCloseTo(box.x, 1)
          expect(actual.y, `${name} ${width} ${selector} y`).toBeCloseTo(box.y, 1)
          expect(actual.width, `${name} ${width} ${selector} width`).toBeCloseTo(box.width, 1)
          expect(actual.height, `${name} ${width} ${selector} height`).toBeCloseTo(box.height, 1)
          if (box.ref.kind === 'step') {
            rendered.push(actual)
          }
        }
        expect(rendered).toHaveLength(fixture.expectedSteps)
        expect(cards.map((card) => card.getAttribute('data-step-key'))).toEqual(
          expected.order.flatMap((ref) => (ref.kind === 'step' ? [ref.key] : [])),
        )
        for (const [leftIndex, left] of rendered.entries()) {
          for (const [rightIndex, right] of rendered.entries()) {
            if (leftIndex < rightIndex) {
              expect(
                overlaps(left, right),
                `${name} ${width} cards ${leftIndex} and ${rightIndex} overlap`,
              ).toBe(false)
            }
          }
        }
        root.dispose()
        roots.pop()
        container.remove()
      }
    }
  }, 60_000)

  it('fits both Rule branches and their visible lane labels inside 968 px and 560 px stages', async () => {
    document.body.style.margin = '0'
    const opened = openDoc(
      [
        {
          id: 'rule-1',
          name: 'Rule One',
          type: 'Rule',
          trueActions: [{ id: 'step-t', name: 'Step T', type: 'Notification' }],
          falseActions: [{ id: 'step-f', name: 'Step F', type: 'Notification' }],
        },
      ],
      'ORCH_RuleBranches',
    )
    const doc = viewOrchestrationDraft(opened)
    for (const width of [968, 560] as const) {
      const container = document.createElement('div')
      Object.assign(container.style, {
        width: `${width}px`,
        height: '440px',
        display: 'flex',
        flexDirection: 'column',
        boxSizing: 'border-box',
      })
      document.body.append(container)
      const root = createRoot(container)
      roots.push(root)
      root.render(
        <FlowCanvas
          doc={doc}
          analysis={analyzeOrchestrationGraph(doc)}
          selection={{ kind: 'none' }}
          stepIndex={opened.stepIndex}
        />,
      )
      root.flush()
      await nextFrames(4)
      root.flush()
      await nextFrames(2)
      root.flush()
      const branchCards = [
        container.querySelector<HTMLElement>('[data-step-id="step-t"]'),
        container.querySelector<HTMLElement>('[data-step-id="step-f"]'),
      ]
      const labels = [...container.querySelectorAll<HTMLElement>('[data-lane-label]')]
      expect(labels, `${width} labels`).toHaveLength(2)
      const labelBoxes = labels.map(renderedBox)
      for (const labelBox of labelBoxes) {
        expect(labelBox.width, `${width} label width`).toBeGreaterThan(0)
        expect(labelBox.height, `${width} label height`).toBeGreaterThan(0)
        expect(labelBox.x, `${width} label inside left`).toBeGreaterThanOrEqual(0)
        expect(labelBox.x + labelBox.width, `${width} label inside right`).toBeLessThanOrEqual(
          width,
        )
      }
      for (const card of container.querySelectorAll<HTMLElement>('[data-step-key], [data-node]')) {
        const box = renderedBox(card)
        for (const labelBox of labelBoxes) {
          expect(overlaps(labelBox, box), `${width} label overlaps card`).toBe(false)
        }
      }
      for (const card of branchCards) {
        expect(card, `${width} branch card`).not.toBeNull()
        if (card === null) {
          continue
        }
        const box = renderedBox(card)
        expect(box.x, `${width} card inside left`).toBeGreaterThanOrEqual(0)
        expect(box.x + box.width, `${width} card inside right`).toBeLessThanOrEqual(width)
      }
      root.dispose()
      roots.pop()
      container.remove()
    }
  })

  it.each([40, 150] as const)(
    'keeps the stage a single scrollport with nothing scrolling inside it at %i percent zoom',
    async (percent) => {
      document.body.style.margin = '0'
      for (const name of CANVAS_FIXTURE_NAMES) {
        const fixture = loadCanvasFixture(name)
        const opened = openDoc(
          fixture.metaData.orchestrationSteps as unknown as readonly Record<string, unknown>[],
          fixture.metaData.name,
        )
        const doc = viewOrchestrationDraft(opened)
        const pane = document.createElement('div')
        Object.assign(pane.style, {
          width: '600px',
          height: '440px',
          overflowY: 'auto',
          scrollbarGutter: 'stable',
        })
        document.body.append(pane)
        const root = createRoot(pane)
        roots.push(root)
        root.render(
          <FlowCanvas
            doc={doc}
            analysis={analyzeOrchestrationGraph(doc)}
            selection={{ kind: 'none' }}
            stepIndex={opened.stepIndex}
          />,
        )
        root.flush()
        await nextFrames(4)
        const zoomButtons = () =>
          pane.querySelectorAll<HTMLButtonElement>('[aria-label="Flow canvas zoom"] button')
        for (let step = 0; step < 5; step += 1) {
          zoomButtons()[percent < 100 ? 0 : 2]?.click()
          root.flush()
        }
        await nextFrames(4)
        root.flush()
        expect(zoomButtons()[1]?.textContent, name).toBe(`${percent}%`)

        const stage = pane.querySelector<HTMLElement>('[data-flow-stage-scroll="true"]')!
        const world = stage.querySelector<HTMLElement>('[data-flow-stage-world="true"]')!
        const scrollers = [...stage.querySelectorAll<HTMLElement>('*')].filter((el) => {
          const style = getComputedStyle(el)
          return [style.overflowX, style.overflowY].some((flow) => /auto|scroll/.test(flow))
        })
        expect(scrollers, `${name} scrollers inside the stage`).toEqual([])
        // The stage is as tall as the zoomed flow, so only the pane around it scrolls up and down.
        expect(stage.scrollHeight, `${name} stage height`).toBe(stage.clientHeight)
        const zoomed = world.getBoundingClientRect()
        expect(zoomed.height).toBeCloseTo((parsePx(world.style.height) * percent) / 100, 0)
        const slack = stage.getBoundingClientRect().bottom - zoomed.bottom
        expect(slack, `${name} space under End`).toBeGreaterThanOrEqual(0)
        expect(slack, `${name} space under End`).toBeLessThanOrEqual(40)
        // Sideways the stage scrolls exactly when the zoomed flow is wider than it.
        const room = stage.clientWidth - 20
        expect(stage.scrollWidth > stage.clientWidth, `${name} scrolls sideways`).toBe(
          zoomed.width > room + 1,
        )
        stage.scrollLeft = 0
        expect(world.getBoundingClientRect().left, `${name} left edge`).toBeGreaterThanOrEqual(
          stage.getBoundingClientRect().left,
        )
        root.dispose()
        roots.pop()
        pane.remove()
      }
    },
  )

  it('keeps distinct keys and each step content in a cross-branch preview with duplicate native step IDs', async () => {
    document.body.style.margin = '0'
    const opened = openDoc(
      [
        {
          id: 'dup-step',
          name: 'Rule Card',
          type: 'Rule',
          trueActions: [{ id: 'dup-step', name: 'Branch Child', type: 'Notification' }],
          falseActions: [],
        },
        { id: 'step-move', name: 'Moving Step', type: 'Notification' },
      ],
      'ORCH_DuplicateNativeIds',
    )
    const doc = viewOrchestrationDraft(opened)
    const container = document.createElement('div')
    Object.assign(container.style, { width: '800px', height: '600px' })
    document.body.append(container)
    const root = createRoot(container)
    roots.push(root)
    root.render(
      <FlowCanvas
        doc={doc}
        analysis={analyzeOrchestrationGraph(doc)}
        selection={{ kind: 'none' }}
        stepIndex={opened.stepIndex}
        captureDocumentTicket={() => testTicket(opened)}
        dispatch={vi.fn()}
      />,
    )
    root.flush()
    await nextFrames(4)
    root.flush()

    const moving = container.querySelector<HTMLElement>('[data-step-id="step-move"]')!
    expect(moving).not.toBeNull()
    const movingRect = moving.getBoundingClientRect()
    const grabX = 50
    const grabY = 24
    const target = trueBranchMoveTarget(opened, container, grabX, grabY)
    moving.dispatchEvent(
      pointerEvent('pointerdown', movingRect.left + grabX, movingRect.top + grabY),
    )
    window.dispatchEvent(pointerEvent('pointermove', target.x, target.y))
    root.flush()

    const cards = [...container.querySelectorAll<HTMLElement>('[data-step-id]')]
    const keys = cards.map((card) => card.getAttribute('data-step-key'))
    expect(cards).toHaveLength(3)
    expect(keys.every((key) => key !== null && key !== '')).toBe(true)
    expect(new Set(keys).size).toBe(3)
    expect(cards.map((card) => card.getAttribute('aria-label'))).toEqual([
      'Rule Card',
      'Moving Step',
      'Branch Child',
    ])
    for (const card of cards) {
      const name = card.getAttribute('aria-label') ?? ''
      expect(card.textContent).toContain(name)
      for (const other of cards) {
        const otherName = other.getAttribute('aria-label') ?? ''
        if (other !== card) {
          expect(card.textContent).not.toContain(otherName)
        }
      }
    }
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    root.flush()
  })
})
