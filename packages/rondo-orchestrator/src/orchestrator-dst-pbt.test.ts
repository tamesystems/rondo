import * as fc from 'fast-check'
import { describe, expect, it } from 'vite-plus/test'

import {
  adjacentFlowTreeKey,
  analyzeOrchestrationGraph,
  applyCanvasCommand,
  buildRecorderActionDragCandidates,
  buildFlowTree,
  computeAutoWireMatches,
  currentWireSnapshot,
  commitTicketedStepInspectorEdit,
  createDraftHistory,
  createOfflineStudioClient,
  createStepBaseline,
  createStudioChromeState,
  flowTreeStepKeys,
  foldStepIdentity,
  isWorkbenchEditTicketCurrent,
  openWorkbenchDoc,
  parseOrchestrationMetadata,
  pushDraftRevision,
  recordFormInteraction,
  redoDraft,
  redoWorkbenchDoc,
  reorderRecordedAction,
  serializeOrchestrationMetadata,
  simulateLogicExtension,
  startFormRecorderSession,
  studioModalOf,
  transitionStudioChrome,
  undoDraft,
  undoWorkbenchDoc,
  viewOrchestrationDraft,
  walkOrchestrationSteps,
  type LogicExtensionDoc,
  type OrchestrationDocument,
  type OrchestrationWorkbenchDoc,
  type StudioChromeEvent,
  type StudioSingleUdoResponse,
  type WorkbenchAsyncTicket,
} from './core.ts'
import {
  declaredDocumentCandidates,
  declaredMovesForId,
  snapshotOfDocument,
  stepKeyForStepId,
} from './testing.ts'

// Deterministic Simulation Testing (DST) + Property-Based Testing (fast-check PBT)
// for JDE Orchestrator Studio's combined runtime invariants:
// 1. Adversarial Logic Extension simulator termination & safety (bounded while loops, div-by-zero)
// 2. Form Recorder D2 Declarative Dragging conservation & reversibility
// 3. 30-seed × 35-op (1,050 ops) combined Studio DST across Chrome FSM, DraftHistory,
//    FlowCanvas D2 step drags, WireMapper Auto-Wire, and FormRecorder D2 action drags.

function mulberry32(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function collectStepIds(doc: OrchestrationDocument): string[] {
  const ids: string[] = []
  walkOrchestrationSteps(doc.steps, (s) => ids.push(s.id))
  return ids.sort()
}

describe('Adversarial Logic Extension Simulator — fast-check PBT', () => {
  it('always terminates safely within bounded steps even on adversarial while loops and arithmetic', () => {
    const numArb = fc.integer({ min: -500, max: 500 })
    const exprArb = fc.constantFrom(
      'A + B',
      'A - B',
      'A * B',
      'A / 0',
      'A / B',
      'MissingVar + 1',
      '(A + B) * 2',
    )
    const loopCondArb = fc.constantFrom('Counter < 1000', '1 == 1', 'A == A', 'Counter < 2')

    fc.assert(
      fc.property(numArb, numArb, exprArb, loopCondArb, (a, b, expr, loopCond) => {
        const doc: LogicExtensionDoc = {
          kind: 'logic_extension',
          name: 'LEX_Adversarial',
          description: 'PBT generated logic extension',
          parameters: [
            { name: 'A', dataType: 'Numeric', ioType: 'in', extra: {} },
            { name: 'B', dataType: 'Numeric', ioType: 'in', extra: {} },
            { name: 'Counter', dataType: 'Numeric', ioType: 'both', extra: {} },
            { name: 'Result', dataType: 'Numeric', ioType: 'out', extra: {} },
          ],
          statements: [
            { id: 's1', kind: 'assignment', target: 'Result', expression: expr, extra: {} },
            {
              id: 's2',
              kind: 'while_loop',
              condition: loopCond,
              bodyStatements: [
                {
                  id: 's2_inc',
                  kind: 'assignment',
                  target: 'Counter',
                  expression: 'Counter + 1',
                  extra: {},
                },
              ],
              extra: {},
            },
          ],
          statementCount: 3,
          sourceFingerprint: 'pbt_lex',
          rawSnapshot: {},
        }

        const sim = simulateLogicExtension(doc, { A: a, B: b, Counter: 0 })
        expect(sim.trace.length).toBeGreaterThan(0)
        expect(sim.trace.length).toBeLessThanOrEqual(500)
        expect(typeof sim.ok).toBe('boolean')
        expect(sim.variables).toHaveProperty('Result')
      }),
      { numRuns: 50, seed: 20261212 },
    )
  })
})

describe('Form Recorder D2 Declarative Drag — fast-check PBT', () => {
  it('conserves exact action multiset and supports reversible reordering across all drag candidates', () => {
    const actionCountArb = fc.integer({ min: 2, max: 8 })
    const seedArb = fc.integer({ min: 1, max: 100_000 })

    fc.assert(
      fc.property(actionCountArb, seedArb, (count, seed) => {
        let session = startFormRecorderSession({
          application: 'P4113',
          formName: 'P4113_W4113A',
          version: 'ZJDE0001',
        })
        for (let i = 0; i < count; i += 1) {
          session = recordFormInteraction(session, {
            command: i === count - 1 ? 'DoAction' : 'SetControlValue',
            controlId: String(10 + i),
            label: `Field ${i + 1}`,
            rawValue: i === count - 1 ? undefined : `VAL_${i}`,
          })
        }

        const initialIds = session.actions.map((a) => a.id)
        const initialSorted = [...initialIds].sort()
        const rng = mulberry32(seed)
        const fromIdx = Math.floor(rng() * initialIds.length)
        const draggedId = initialIds[fromIdx]!

        const candidates = buildRecorderActionDragCandidates(session, draggedId)
        expect(candidates).toHaveLength(initialIds.length)

        for (const cand of candidates) {
          const nextIds = cand.state.actions.map((a) => a.id)
          expect([...nextIds].sort()).toEqual(initialSorted)
          expect(nextIds[cand.index]).toBe(draggedId)

          // Reversing the drag back to fromIdx restores the exact original action sequence
          const restored = reorderRecordedAction(cand.state, draggedId, fromIdx)
          expect(restored.actions.map((a) => a.id)).toEqual(initialIds)
        }
      }),
      { numRuns: 40, seed: 4113 },
    )
  })
})

function makeTicketSingle(
  omwObjectName: string,
  steps: readonly Record<string, unknown>[],
): StudioSingleUdoResponse {
  return {
    omwObjectName,
    name: omwObjectName,
    description: 'Ticketed drag fixture',
    udoType: 'ORCH',
    productCode: '41',
    lifecycle: 'personal',
    metaData: {
      name: omwObjectName,
      description: 'Ticketed drag fixture',
      productCode: '41',
      orchestrationSteps: steps,
    },
    rawEnvelope: {},
  }
}

function openTicketedOrchestration(
  omwObjectName: string,
  steps: readonly Record<string, unknown>[],
): OrchestrationWorkbenchDoc {
  const opened = openWorkbenchDoc({
    family: 'orchestration',
    single: makeTicketSingle(omwObjectName, steps),
  })
  if (opened.family !== 'orchestration') {
    throw new Error('Expected orchestration doc')
  }
  return opened
}

type DragDropOp = 'edit' | 'undo' | 'redo' | 'switch-same' | 'switch-other'

function assertTicketedMoveResult(options: {
  readonly result: ReturnType<typeof applyCanvasCommand>
  readonly stale: boolean
  readonly beforeDoc: OrchestrationWorkbenchDoc
  readonly beforeDraft: OrchestrationDocument
  readonly candidate: { readonly state: () => ReturnType<typeof buildFlowTree> }
}): void {
  const { result, stale, beforeDoc, beforeDraft, candidate } = options
  if (stale) {
    expect(result.kind).toBe('rejected')
    if (result.kind === 'rejected') {
      expect(result.reason).toBe('stale')
    }
    expect(result.doc).toBe(beforeDoc)
    expect(result.doc.revision).toBe(beforeDoc.revision)
    expect(viewOrchestrationDraft(result.doc)).toEqual(beforeDraft)
    return
  }
  expect(result.kind).toBe('applied')
  const committed = viewOrchestrationDraft(result.doc)
  expect(buildFlowTree(currentWireSnapshot(result.doc), result.doc.stepIndex)).toEqual(
    candidate.state(),
  )
  expect(committed.inputs).toEqual(beforeDraft.inputs)
  expect(committed.outputs).toEqual(beforeDraft.outputs)
  expect(result.doc.revision).toBe(beforeDoc.revision + 1)
  expect(result.doc.undoStops.length).toBeGreaterThan(1)
}

describe('M10 E4 ticketed drag drop — fast-check PBT', () => {
  it('refuses stale drops and commits current-ticket moves across edits, undo/redo and document switches', () => {
    const fixtureSteps = [
      { id: 'step_a', name: 'A', type: 'Notification' },
      { id: 'step_b', name: 'B', type: 'Notification' },
    ]
    const opsArb = fc.array(
      fc.constantFrom<DragDropOp>('edit', 'undo', 'redo', 'switch-same', 'switch-other'),
      { maxLength: 10 },
    )

    fc.assert(
      fc.property(opsArb, (ops) => {
        let doc = openTicketedOrchestration('ORCH_Drag', fixtureSteps)
        let context = { sessionId: 1, docLoadId: 1 }
        const draft = viewOrchestrationDraft(doc)
        const draggedId = draft.steps[0]?.id ?? ''
        const draggedKey = stepKeyForStepId(doc, draggedId)
        expect(draggedKey).toBeDefined()
        if (draggedKey === undefined) {
          throw new Error('Expected dragged step key')
        }
        const candidates = declaredMovesForId(doc, draggedId)
        expect(candidates.length).toBeGreaterThan(1)
        const candidate = candidates[1]
        if (candidate === undefined || candidate.move === null) {
          throw new Error('Expected non-origin candidate')
        }
        const ticket: WorkbenchAsyncTicket = {
          sessionId: context.sessionId,
          docLoadId: context.docLoadId,
          family: doc.family,
          omwObjectName: doc.server.omwObjectName,
          revision: doc.revision,
          baseFingerprint: doc.baseFingerprint,
        }

        ops.forEach((op, index) => {
          if (op === 'edit') {
            const keyA = doc.stepIndex.keys[0] as never
            const editTicket: WorkbenchAsyncTicket = {
              sessionId: context.sessionId,
              docLoadId: context.docLoadId,
              family: doc.family,
              omwObjectName: doc.server.omwObjectName,
              revision: doc.revision,
              baseFingerprint: doc.baseFingerprint,
            }
            doc = commitTicketedStepInspectorEdit(doc, editTicket, context, keyA, (step) => ({
              ...step,
              description: `edit ${index}`,
            })).doc
          } else if (op === 'undo') {
            doc = undoWorkbenchDoc(doc)
          } else if (op === 'redo') {
            doc = redoWorkbenchDoc(doc)
          } else if (op === 'switch-same') {
            context = { ...context, docLoadId: context.docLoadId + 1 }
            doc = openTicketedOrchestration('ORCH_Drag', fixtureSteps)
          } else {
            context = { ...context, docLoadId: context.docLoadId + 1 }
            doc = openTicketedOrchestration('ORCH_Other', fixtureSteps)
          }
        })

        const stale = !isWorkbenchEditTicketCurrent(doc, ticket, context)
        const expectedStale =
          doc.revision !== ticket.revision ||
          doc.baseFingerprint !== ticket.baseFingerprint ||
          doc.family !== ticket.family ||
          doc.server.omwObjectName !== ticket.omwObjectName ||
          context.sessionId !== ticket.sessionId ||
          context.docLoadId !== ticket.docLoadId
        expect(stale).toBe(expectedStale)
        const beforeDoc = doc
        const beforeDraft = viewOrchestrationDraft(doc)
        const result = applyCanvasCommand(
          doc,
          {
            ticket,
            action: { kind: 'move', key: draggedKey, to: candidate.move },
          },
          context,
        )
        assertTicketedMoveResult({ result, stale, beforeDoc, beforeDraft, candidate })
      }),
      { numRuns: 120, seed: 20261215 },
    )
  })
})

const CHROME_EVENTS: readonly StudioChromeEvent[] = [
  { type: 'SELECT_TAB', tab: 'flow' },
  { type: 'SELECT_TAB', tab: 'ops' },
  { type: 'SELECT_TAB', tab: 'test' },
  { type: 'SELECT_TAB', tab: 'impact' },
  { type: 'SELECT_TAB', tab: 'diff' },
  { type: 'TOGGLE_DEBUGGER' },
  { type: 'TOGGLE_EDIT_STEPS' },
  { type: 'TOGGLE_ADD_STEP' },
  { type: 'OPEN_LIFECYCLE_MODAL' },
  { type: 'OPEN_AI_ARCHITECT' },
  { type: 'APPLY_AI_BLUEPRINT' },
  { type: 'DEBUG_FAILED_RUN' },
  { type: 'ESCAPE' },
  { type: 'CLOSE_MODAL' },
]

interface StudioDstState {
  history: ReturnType<typeof createDraftHistory<OrchestrationDocument>>
  chrome: ReturnType<typeof createStudioChromeState>
  recorder: ReturnType<typeof startFormRecorderSession>
}

function upsertTransformationForTest(
  doc: OrchestrationDocument,
  stepId: string,
  index: number | undefined,
  transformation: OrchestrationDocument['steps'][number]['transformations'][number],
): OrchestrationDocument {
  const visit = (
    steps: readonly OrchestrationDocument['steps'][number][],
  ): readonly OrchestrationDocument['steps'][number][] =>
    steps.map((step) => {
      const next =
        step.id === stepId
          ? {
              ...step,
              transformations:
                index === undefined || index < 0 || index >= step.transformations.length
                  ? [...step.transformations, transformation]
                  : step.transformations.map((t, i) => (i === index ? transformation : t)),
            }
          : step
      if (next.trueActions.length === 0 && next.falseActions.length === 0) {
        return next
      }
      return {
        ...next,
        trueActions: visit(next.trueActions),
        falseActions: visit(next.falseActions),
      }
    })
  return { ...doc, steps: visit(doc.steps) }
}

function applyFlowOrWireOp(state: StudioDstState, rng: () => number, roll: number): void {
  if (roll < 0.5) {
    const stepIds = collectStepIds(state.history.present)
    const pickId = stepIds[Math.floor(rng() * stepIds.length)]
    const cands = pickId
      ? declaredDocumentCandidates(snapshotOfDocument(state.history.present), pickId)
      : []
    const chosen = cands[Math.floor(rng() * cands.length)]
    if (chosen && chosen.move !== null) {
      state.history = pushDraftRevision(state.history, chosen.state())
    }
    return
  }
  const step = state.history.present.steps[0]
  if (!step) {
    return
  }
  let nextDoc = state.history.present
  for (const m of computeAutoWireMatches(state.history.present, step)) {
    nextDoc = upsertTransformationForTest(nextDoc, step.id, m.index, m.next)
  }
  if (nextDoc !== state.history.present) {
    state.history = pushDraftRevision(state.history, nextDoc)
  }
}

function applyRecorderOp(state: StudioDstState, rng: () => number, op: number): void {
  if (state.recorder.actions.length >= 2 && rng() < 0.6) {
    const picked = state.recorder.actions[Math.floor(rng() * state.recorder.actions.length)]!
    const cands = buildRecorderActionDragCandidates(state.recorder, picked.id)
    const chosen = cands[Math.floor(rng() * cands.length)]!
    state.recorder = chosen.state
  } else if (state.recorder.actions.length < 6) {
    state.recorder = recordFormInteraction(state.recorder, {
      command: 'SetControlValue',
      controlId: String(20 + op),
      label: `Control ${op}`,
      rawValue: `V${op}`,
    })
  }
}

function stepStudioDst(state: StudioDstState, rng: () => number, op: number): void {
  const roll = rng()
  if (roll < 0.3) {
    const ev = CHROME_EVENTS[Math.floor(rng() * CHROME_EVENTS.length)]!
    state.chrome = transitionStudioChrome(state.chrome, ev)
  } else if (roll < 0.65) {
    applyFlowOrWireOp(state, rng, roll)
  } else if (roll < 0.8) {
    state.history = rng() < 0.6 ? undoDraft(state.history) : redoDraft(state.history)
  } else {
    applyRecorderOp(state, rng, op)
  }
}

describe('Combined Orchestrator Studio — 30-Seed Deterministic Simulation Testing (DST)', () => {
  it('preserves acyclicity, lossless wire round-trip, modal exclusivity, and drag conservation across 1,050 ops', async () => {
    const client = createOfflineStudioClient()
    const baseUdo = await client.getSingleUdo('ORCH', 'ORCH_260101001')
    const metaOpts = {
      omwObjectName: baseUdo.omwObjectName,
      name: baseUdo.name,
      description: baseUdo.description,
      productCode: baseUdo.productCode,
      lifecycle: baseUdo.lifecycle,
    }
    const baseDoc = parseOrchestrationMetadata(baseUdo.metaData, metaOpts)
    const baseIds = collectStepIds(baseDoc)

    for (let seed = 1; seed <= 30; seed += 1) {
      const rng = mulberry32(seed * 7919)
      let recorder = startFormRecorderSession({
        application: 'P4113',
        formName: 'P4113_W4113A',
        version: 'ZJDE0001',
      })
      recorder = recordFormInteraction(recorder, {
        command: 'SetControlValue',
        controlId: '18',
        label: 'Item Number',
        rawValue: '210',
      })
      recorder = recordFormInteraction(recorder, {
        command: 'DoAction',
        controlId: '12',
        label: 'OK',
      })
      const state: StudioDstState = {
        history: createDraftHistory(baseDoc),
        chrome: createStudioChromeState(),
        recorder,
      }

      for (let op = 0; op < 35; op += 1) {
        stepStudioDst(state, rng, op)

        // Invariant A: Chrome modal exclusivity & non-flow Add Step invariant
        const modal = studioModalOf(state.chrome)
        expect(['idle', 'lifecycleModal', 'aiArchitectModal']).toContain(modal)
        if (state.chrome.context.activeTab !== 'flow') {
          expect(state.chrome.context.addStepOpen).toBe(false)
        }

        // Invariant B: Orchestration graph stays acyclic & step IDs conserved
        const doc = state.history.present
        const analysis = analyzeOrchestrationGraph(doc)
        expect(analysis.isAcyclic).toBe(true)
        expect(analysis.cycleCount).toBe(0)
        expect(collectStepIds(doc)).toEqual(baseIds)

        // Invariant C: Lossless wire serialization round-trip preserves exact step IDs
        const wire = serializeOrchestrationMetadata(doc)
        const reparsed = parseOrchestrationMetadata(wire, metaOpts)
        expect(collectStepIds(reparsed)).toEqual(baseIds)
      }
    }

    // Verify ArrowUp / ArrowDown step traversal order through the keyed flow tree
    const flowSnapshot = serializeOrchestrationMetadata(baseDoc)
    const flowIndex = foldStepIdentity(
      createStepBaseline({ namespace: 'dst-flow', snapshot: flowSnapshot }),
      [],
    ).index
    const flowTree = buildFlowTree(flowSnapshot, flowIndex)
    const orderedKeys = flowTreeStepKeys(flowTree)
    const first = adjacentFlowTreeKey(flowTree, undefined, 1)
    expect(first).toBe(orderedKeys[0])
    const second = adjacentFlowTreeKey(flowTree, first, 1)
    expect(second).toBeDefined()
    expect(second).not.toBe(first)
    expect(adjacentFlowTreeKey(flowTree, second, -1)).toBe(first)
  })
})
