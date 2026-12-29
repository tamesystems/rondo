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
} from './core.ts'
import {
  openTestOrchestration,
  stepKeyForStepId,
  testTicket,
  TEST_EDIT_CONTEXT,
} from './testing.ts'

const FLOW_METRICS: CardMetrics = {
  cardHeight: 56,
  rowGap: 10,
  laneGap: 16,
  branchGap: 8,
  horizontalPadding: 10,
  laneLabelHeight: 16,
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

function pointerEvent(type: string, clientX: number, clientY: number, button = 0): PointerEvent {
  return new PointerEvent(type, { clientX, clientY, button, bubbles: true, cancelable: true })
}

const roots: ReturnType<typeof createRoot>[] = []

afterEach(() => {
  for (const root of roots.splice(0)) {
    root.dispose()
  }
  vi.restoreAllMocks()
  document.body.innerHTML = ''
})

async function mountFlow(
  opened: OrchestrationWorkbenchDoc,
  stageWidth: number,
): Promise<{
  readonly container: HTMLElement
  readonly commands: readonly CanvasCommand[]
  flush(): void
}> {
  const commands: CanvasCommand[] = []
  const container = document.createElement('div')
  Object.assign(container.style, {
    width: `${stageWidth}px`,
    height: '900px',
    boxSizing: 'border-box',
  })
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
  await nextFrames(4)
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

    const cases: readonly (readonly [string, typeof trueEnd])[] = [
      ['end of True lane', trueEnd],
      ['before next root sibling', beforeAfter],
    ]
    for (const [name, candidate] of cases) {
      const flow = await mountFlow(opened, 1080)
      const scrollEl = flow.container.querySelector<HTMLElement>('[data-flow-stage-scroll="true"]')!
      const worldEl = flow.container.querySelector<HTMLElement>('[data-flow-stage-world="true"]')!
      const card = flow.container.querySelector<HTMLElement>('[data-step-id="step-move"]')!
      expect(scrollEl).not.toBeNull()
      expect(worldEl).not.toBeNull()
      expect(card).not.toBeNull()

      const stageWidth = scrollEl.getBoundingClientRect().width
      const arrangement = arrangementForWidth(stageWidth)
      expect(arrangement).toBe('lanes')

      const cardRect = card.getBoundingClientRect()
      const worldRect = worldEl.getBoundingClientRect()
      const metrics: CardMetrics = {
        ...FLOW_METRICS,
        cardHeight: Number.parseFloat(card.style.height) || cardRect.height,
      }
      const cardWidth = flowDragCardWidth({
        tree,
        candidates,
        metrics,
        width: stageWidth,
        arrangement,
      })
      const landings = flowLandings({
        tree,
        key: dragKey,
        candidates,
        metrics,
        cardWidth,
        arrangement,
      })
      const landing = landings.positions.get(candidate.id)
      expect(landing, `${name} landing`).toBeDefined()
      if (landing === undefined) {
        continue
      }

      const grabOffsetX = cardRect.width / 2
      const grabOffsetY = cardRect.height / 2
      const origin = { x: cardRect.left + grabOffsetX, y: cardRect.top + grabOffsetY }
      const target = {
        x: worldRect.left + landing.x + grabOffsetX,
        y: worldRect.top + landing.y + grabOffsetY,
      }
      card.dispatchEvent(pointerEvent('pointerdown', origin.x, origin.y))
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
