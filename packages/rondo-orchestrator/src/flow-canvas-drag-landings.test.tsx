// @vitest-environment happy-dom
import { createRoot } from 'remix/component'
import { afterEach, describe, expect, it, vi } from 'vite-plus/test'

import { FlowCanvas } from './FlowCanvas.tsx'
import {
  analyzeOrchestrationGraph,
  applyCanvasCommand,
  arrangementForWidth,
  buildFlowTree,
  declareMoves,
  flowDragCardWidth,
  flowLandings,
  viewOrchestrationDraft,
  type CanvasCommand,
  type CardMetrics,
  type OrchestrationWorkbenchDoc,
  type Point,
} from './core.ts'
import {
  openTestOrchestration,
  stepKeyForStepId,
  testTicket,
  TEST_EDIT_CONTEXT,
} from './testing.ts'

// happy-dom can't parse `@layer` rules Remix inserts for `css()`; styles aren't under test here.
CSSStyleSheet.prototype.insertRule = () => 0

const STAGE_WIDTH = 1000
const STAGE_HEIGHT = 20_000
const GRAB: Point = { x: 100, y: 100 }
const FLOW_METRICS: CardMetrics = {
  cardHeight: 56,
  rowGap: 10,
  laneGap: 16,
  branchGap: 8,
  horizontalPadding: 10,
  laneLabelHeight: 16,
}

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

function stubStageGeometry(dragStepId: string, stageWidth: number): void {
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: HTMLElement,
  ) {
    if (this.getAttribute('data-flow-stage-scroll') === 'true') {
      return makeRect(0, 0, stageWidth, STAGE_HEIGHT)
    }
    if (this.getAttribute('data-flow-stage-host') === 'true') {
      return makeRect(0, 0, stageWidth, STAGE_HEIGHT)
    }
    if (this.getAttribute('data-drag-id') === dragStepId) {
      return makeRect(0, 0, 20, 20)
    }
    return makeRect(0, 0, 0, 0)
  })
}

const roots: ReturnType<typeof createRoot>[] = []

afterEach(() => {
  for (const root of roots.splice(0)) {
    root.dispose()
  }
  vi.restoreAllMocks()
  document.body.innerHTML = ''
})

function mountFlow(
  opened: OrchestrationWorkbenchDoc,
  dragStepId: string,
  stageWidth: number,
): { readonly container: HTMLElement; readonly commands: readonly CanvasCommand[]; flush(): void } {
  stubStageGeometry(dragStepId, stageWidth)
  const commands: CanvasCommand[] = []
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  roots.push(root)
  const draft = viewOrchestrationDraft(opened)
  root.render(
    <FlowCanvas
      doc={draft}
      analysis={analyzeOrchestrationGraph(draft)}
      selection={{ kind: 'none' }}
      stepIndex={opened.stepIndex}
      captureDocumentTicket={() => testTicket(opened)}
      dispatch={(command) => commands.push(command)}
    />,
  )
  root.flush()
  return { container, commands, flush: () => root.flush() }
}

function slice12Opened(): OrchestrationWorkbenchDoc {
  return openTestOrchestration(
    {
      name: 'ORCH_LandingSeparation',
      shortName: 'ORCH_LandingSeparation',
      description: 'Slice 12 landing separation case',
      productCode: '41',
      orchestrationSteps: [
        { id: 'step-move', name: 'Move Me', type: 'Notification' },
        {
          id: 'rule-1',
          name: 'Rule One',
          type: 'Rule',
          trueActions: [
            { id: 'step-t1', name: 'True One', type: 'Notification' },
            { id: 'step-t2', name: 'True Two', type: 'Notification' },
          ],
          falseActions: [{ id: 'step-f1', name: 'False One', type: 'Notification' }],
        },
        { id: 'step-after', name: 'After', type: 'Notification' },
      ],
    },
    'ORCH_LandingSeparation',
  )
}

describe('R12 slice 9b Flow drag landing separation', () => {
  it('reaches end of True lane and before the next root sibling as separate pointer moves', async () => {
    const opened = slice12Opened()
    const draft = viewOrchestrationDraft(opened)
    const tree = buildFlowTree(draft.rawSnapshot, opened.stepIndex)
    const dragKey = stepKeyForStepId(opened, 'step-move')
    const ruleKey = stepKeyForStepId(opened, 'rule-1')
    const afterKey = stepKeyForStepId(opened, 'step-after')
    expect(dragKey).toBeDefined()
    expect(ruleKey).toBeDefined()
    expect(afterKey).toBeDefined()
    if (dragKey === undefined || ruleKey === undefined || afterKey === undefined) {
      return
    }
    const candidates = declareMoves(tree, dragKey)
    const trueEnd = candidates.find(
      (candidate) =>
        candidate.move !== null &&
        candidate.move.lane.kind === 'branch' &&
        candidate.move.lane.parent === ruleKey &&
        candidate.move.lane.arm === 'true' &&
        candidate.move.before === null,
    )
    const beforeAfter = candidates.find(
      (candidate) =>
        candidate.move !== null &&
        candidate.move.lane.kind === 'root' &&
        candidate.move.before === afterKey,
    )
    expect(trueEnd).toBeDefined()
    expect(beforeAfter).toBeDefined()
    if (trueEnd === undefined || beforeAfter === undefined) {
      return
    }
    expect(trueEnd.label).toBe('Move to end of True branch')
    expect(beforeAfter.label).toBe('Move before After')
    const arrangement = arrangementForWidth(STAGE_WIDTH)
    expect(arrangement).toBe('lanes')
    const cardWidth = flowDragCardWidth({
      tree,
      candidates,
      metrics: FLOW_METRICS,
      width: STAGE_WIDTH,
      arrangement,
    })
    const landings = flowLandings({
      tree,
      key: dragKey,
      candidates,
      metrics: FLOW_METRICS,
      cardWidth,
      arrangement,
    })
    const cases: readonly (readonly [string, typeof trueEnd])[] = [
      ['end of True lane', trueEnd],
      ['before next root sibling', beforeAfter],
    ]
    for (const [name, candidate] of cases) {
      const landing = landings.positions.get(candidate.id)
      expect(landing, `${name} landing`).toBeDefined()
      if (landing === undefined) {
        continue
      }
      const target = { x: landing.x + GRAB.x, y: landing.y + GRAB.y }
      const flow = mountFlow(opened, 'step-move', STAGE_WIDTH)
      const card = flow.container.querySelector<HTMLElement>('[data-step-id="step-move"]')
      expect(card, `${name} card`).not.toBeNull()
      card?.dispatchEvent(pointerEvent('pointerdown', GRAB.x, GRAB.y))
      window.dispatchEvent(pointerEvent('pointermove', target.x, target.y))
      flow.flush()
      window.dispatchEvent(pointerEvent('pointerup', target.x, target.y))
      flow.flush()
      await Promise.resolve()
      expect(flow.commands, `${name} command count`).toHaveLength(1)
      const command = flow.commands[0]
      expect(command?.action, `${name} action`).toEqual({
        kind: 'move',
        key: dragKey,
        to: candidate.move,
      })
      if (command !== undefined) {
        const applied = applyCanvasCommand(opened, command, TEST_EDIT_CONTEXT)
        expect(applied.kind, `${name} applied`).toBe('applied')
        if (applied.kind === 'applied') {
          const committedDraft = viewOrchestrationDraft(applied.doc)
          const committedTree = buildFlowTree(committedDraft.rawSnapshot, applied.doc.stepIndex)
          expect(committedTree, `${name} committed tree`).toEqual(candidate.state())
        }
      }
    }
  })
})
