// @vitest-environment happy-dom
import { describe, expect, it } from 'vite-plus/test'

import { createFlowDragSampler } from './FlowCanvas.tsx'
import {
  arrangementForWidth,
  buildFlowTree,
  declareMoves,
  flowDragCardWidth,
  layoutFlow,
  viewOrchestrationDraft,
  worldToClient,
  type CardMetrics,
} from './core.ts'
import { CANVAS_FIXTURE_NAMES, loadCanvasFixture } from './canvas-work.test-support.ts'
import { openTestOrchestration, stepKeyForStepId } from './testing.ts'

// happy-dom can't parse `@layer` rules Remix inserts for `css()`; styles aren't under test here.
CSSStyleSheet.prototype.insertRule = () => 0

const FLOW_METRICS: CardMetrics = {
  cardHeight: 56,
  rowGap: 10,
  laneGap: 16,
  branchGap: 8,
  horizontalPadding: 10,
  laneLabelHeight: 16,
}

const ZOOMS = [0.85, 1, 1.15] as const

describe('R12 slice 11 Flow drag computed landings', () => {
  it('computes every candidate landing from its full layout at both widths and all zooms for every fixture', async () => {
    for (const name of CANVAS_FIXTURE_NAMES) {
      const fixture = loadCanvasFixture(name)
      const opened = openTestOrchestration(
        {
          ...fixture.metaData,
          orchestrationSteps: fixture.metaData.orchestrationSteps as unknown as readonly Record<
            string,
            unknown
          >[],
        },
        fixture.metaData.name,
      )
      const draft = viewOrchestrationDraft(opened)
      const tree = buildFlowTree(draft.rawSnapshot, opened.stepIndex)
      const dragKey = stepKeyForStepId(opened, fixture.dragStepId)
      expect(dragKey, `${name} drag key`).toBeDefined()
      if (dragKey === undefined) {
        continue
      }
      const candidates = declareMoves(tree, dragKey)
      expect(candidates.length, `${name} candidates`).toBeGreaterThan(1)
      const hostEl = document.createElement('div')
      for (const width of [600, 360] as const) {
        const arrangement = arrangementForWidth(width)
        expect(arrangement).toBe(width === 360 ? 'stacked' : 'lanes')
        const cardWidth = flowDragCardWidth({
          tree,
          candidates,
          metrics: FLOW_METRICS,
          width,
          arrangement,
        })
        for (const zoom of ZOOMS) {
          const grab = { x: 17, y: 11 }
          const frame = { origin: { x: 40, y: 20 }, scroll: { x: 13, y: 7 }, zoom }
          const sampler = createFlowDragSampler({
            hostEl,
            dragKey: fixture.dragStepId,
            zoom,
            tree,
            key: dragKey,
            metrics: FLOW_METRICS,
            cardWidth,
            arrangement,
          })
          const landings = await sampler.prepare(candidates, grab, new AbortController().signal)
          expect(landings.size, `${name} ${width} ${zoom} landing count`).toBe(candidates.length)
          for (const candidate of candidates) {
            const full = layoutFlow({
              tree: candidate.state(),
              metrics: FLOW_METRICS,
              cardWidth,
              arrangement,
            })
            const moved = full.boxes.find(
              (box) => box.ref.kind === 'step' && box.ref.key === dragKey,
            )
            const label = `${name} ${width} ${zoom} ${candidate.id}`
            expect(moved, label).toBeDefined()
            if (moved === undefined) {
              continue
            }
            const landing = landings.get(candidate.id)
            expect(landing, label).toBeDefined()
            if (landing === undefined) {
              continue
            }
            const expectedWorld = { x: moved.x + grab.x, y: moved.y + grab.y }
            expect(landing, label).toEqual(expectedWorld)
            expect(worldToClient(landing, frame), label).toEqual(
              worldToClient(expectedWorld, frame),
            )
          }
        }
      }
    }
  })

  it('prepares every candidate landing without calling candidate state()', async () => {
    const fixture = loadCanvasFixture('steps-15')
    const opened = openTestOrchestration(
      {
        ...fixture.metaData,
        orchestrationSteps: fixture.metaData.orchestrationSteps as unknown as readonly Record<
          string,
          unknown
        >[],
      },
      fixture.metaData.name,
    )
    const draft = viewOrchestrationDraft(opened)
    const tree = buildFlowTree(draft.rawSnapshot, opened.stepIndex)
    const dragKey = stepKeyForStepId(opened, fixture.dragStepId)
    expect(dragKey).toBeDefined()
    if (dragKey === undefined) {
      return
    }
    const declared = declareMoves(tree, dragKey)
    const stateCalls = declared.map(() => 0)
    const candidates = declared.map((candidate, index) => ({
      ...candidate,
      state: () => {
        stateCalls[index] = (stateCalls[index] ?? 0) + 1
        return candidate.state()
      },
    }))
    const sampler = createFlowDragSampler({
      hostEl: document.createElement('div'),
      dragKey: fixture.dragStepId,
      zoom: 1,
      tree,
      key: dragKey,
      metrics: FLOW_METRICS,
      cardWidth: flowDragCardWidth({
        tree,
        candidates: declared,
        metrics: FLOW_METRICS,
        width: 600,
        arrangement: 'lanes',
      }),
      arrangement: 'lanes',
    })
    const landings = await sampler.prepare(
      candidates,
      { x: 17, y: 11 },
      new AbortController().signal,
    )
    expect(landings.size).toBe(declared.length)
    expect(stateCalls).toEqual(declared.map(() => 0))
    expect(declared.length).toBeGreaterThan(1)
  })
})
