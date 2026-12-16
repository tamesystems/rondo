// @vitest-environment happy-dom
import { createRoot, type Handle } from 'remix/component'
import { afterEach, describe, expect, it, vi } from 'vite-plus/test'

import { FlowCanvas } from './FlowCanvas.tsx'
import {
  analyzeOrchestrationGraph,
  applyCanvasCommand,
  buildFlowTree,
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

// happy-dom can't parse `@layer` rules Remix inserts for `css()`; styles aren't under test here.
CSSStyleSheet.prototype.insertRule = () => 0

const STAGE_METRICS = {
  rowGap: 10,
  laneGap: 16,
  branchGap: 8,
  horizontalPadding: 10,
} as const
const SAMPLE_CARD_HEIGHT = 60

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

function flushMicrotasks(): Promise<void> {
  return new Promise((done) => setTimeout(done, 25))
}

function pointerEvent(type: string, clientX: number, clientY: number): PointerEvent {
  return new PointerEvent(type, { clientX, clientY, button: 0, bubbles: true, cancelable: true })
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

function probeBranchOf(element: HTMLElement, probe: HTMLElement): 'true' | 'false' | undefined {
  let current: HTMLElement | null = element.parentElement?.parentElement?.parentElement ?? null
  while (current !== null && current !== probe) {
    for (const child of Array.from(current.children)) {
      const text = child.textContent?.trim() ?? ''
      if (/^TRUE \(\d+\)/.test(text)) {
        return 'true'
      }
      if (/^FALSE \(\d+\)/.test(text)) {
        return 'false'
      }
    }
    current = current.parentElement
  }
  return undefined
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

describe('R12 slice 10 projected Flow stage', () => {
  const roots: { dispose(): void }[] = []

  afterEach(() => {
    for (const root of roots.splice(0)) {
      root.dispose()
    }
    vi.restoreAllMocks()
    document.body.innerHTML = ''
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
        vi.restoreAllMocks()
        vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
          this: HTMLElement,
        ) {
          if (this.getAttribute('data-flow-stage-scroll') === 'true') {
            return makeRect(0, 0, width, 400)
          }
          if (this.getAttribute('data-flow-card-sample') === 'true') {
            return makeRect(0, 0, 220, SAMPLE_CARD_HEIGHT)
          }
          return makeRect(0, 0, 0, 0)
        })
        const container = document.createElement('div')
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
        await flushMicrotasks()
        root.flush()
        await flushMicrotasks()
        root.flush()

        const expected = layoutFlow({
          tree,
          metrics: { ...STAGE_METRICS, cardHeight: SAMPLE_CARD_HEIGHT },
          width,
          arrangement: width < 480 ? 'stacked' : 'lanes',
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
          expect(actual.x, `${name} ${width} ${selector} x`).toBeCloseTo(box.x, 5)
          expect(actual.y, `${name} ${width} ${selector} y`).toBeCloseTo(box.y, 5)
          expect(actual.width, `${name} ${width} ${selector} width`).toBeCloseTo(box.width, 5)
          expect(actual.height, `${name} ${width} ${selector} height`).toBeCloseTo(box.height, 5)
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
        container.remove()
      }
    }
  }, 60_000)

  it('keeps distinct keys and each step content in a cross-branch preview with duplicate native step IDs', () => {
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
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: HTMLElement,
    ) {
      const probe = probeHostOf(this)
      if (probe === undefined) {
        return makeRect(0, 0, 0, 0)
      }
      if (this === probe) {
        return makeRect(0, 0, 600, 200)
      }
      if (this.getAttribute('data-drag-id') === 'step-move') {
        if (probeBranchOf(this, probe) === 'true') {
          return makeRect(5000, 0, 20, 20)
        }
        const cards = Array.from(probe.querySelectorAll('[data-drag-id]'))
        return makeRect(cards.indexOf(this) * 100, 0, 20, 20)
      }
      return makeRect(0, 0, 0, 0)
    })
    const moving = container.querySelector<HTMLElement>('[data-step-id="step-move"]')
    expect(moving).not.toBeNull()
    moving?.dispatchEvent(pointerEvent('pointerdown', 50, 30))
    window.dispatchEvent(pointerEvent('pointermove', 5050, 30))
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
  })
})
