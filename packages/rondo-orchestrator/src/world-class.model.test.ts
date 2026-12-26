import { assertTestCoverage, createSut, propertyTest, testPaths } from '@xstate/test'
import * as fc from 'fast-check'
import * as fc4 from 'fast-check-v4'
import { describe, expect, it } from 'vite-plus/test'
import { createMachine, types } from 'xstate'

import {
  analyzeOrchestrationGraph,
  buildFlowStepTimingsMap,
  captureGoldenTrace,
  compileRecordedSessionToFormRequest,
  computeSourceFingerprint,
  createDraftHistory,
  createIdleRecorderSession,
  createOfflineSchedulerJobs,
  createOfflineStudioClient,
  formatWireExpression,
  insertStepAtIndex,
  parseGoldenTraceJson,
  parseOrchestrationMetadata,
  parseWireExpression,
  previewWireMapping,
  pushDraftRevision,
  recordFormInteraction,
  redoDraft,
  rehydrateUdoFromGitFiles,
  removeRecordedAction,
  sanitizeTracePayload,
  serializeGoldenTraceJson,
  serializeOrchestrationMetadata,
  serializeUdoToGitFiles,
  startFormRecorderSession,
  toggleRecordedActionParameterized,
  toggleRecorderReturnControl,
  toggleSchedulerJobStatus,
  undoDraft,
  walkOrchestrationSteps,
  type FormRecorderSession,
  type FormRequestDoc,
  type OrchestrationDocument,
  type OrchestrationStepNode,
  type OrchestrationStepType,
  type WireTransformKind,
} from './core.ts'
import { declaredDocumentCandidates, snapshotOfDocument } from './testing.ts'

// Comprehensive MBT (@xstate/test) + PBT (fast-check) + DST (seeded deterministic simulation)
// verification suite for World-Class Orchestrator Studio Phases W1–W8.

// ---------------------------------------------------------------------------
// 1. Model-Based Testing (@xstate/test v2 + XState v6): Form Recorder Lifecycle
// ---------------------------------------------------------------------------

interface RecorderModelCtx {
  readonly status: 'idle' | 'recording' | 'compiled'
  readonly actionCount: number
  readonly lastControlId: string | undefined
  readonly returnCount: number
}

const recorderModel = createMachine({
  id: 'formRecorderLifecycle',
  schemas: {
    context: types<RecorderModelCtx>(),
    events: {
      START: types<Record<string, never>>(),
      EDIT_ITEM: types<Record<string, never>>(),
      EDIT_QTY: types<Record<string, never>>(),
      CLICK_OK: types<Record<string, never>>(),
      TOGGLE_RETURN_ITEM: types<Record<string, never>>(),
      TOGGLE_FIRST_PARAM: types<Record<string, never>>(),
      REMOVE_LAST: types<Record<string, never>>(),
      COMPILE: types<Record<string, never>>(),
      STOP: types<Record<string, never>>(),
    },
  },
  context: {
    status: 'idle',
    actionCount: 0,
    lastControlId: undefined,
    returnCount: 0,
  },
  initial: 'idle',
  states: {
    idle: {
      on: {
        START: () => ({
          target: 'recording' as const,
          context: {
            status: 'recording' as const,
            actionCount: 0,
            lastControlId: undefined,
            returnCount: 0,
          },
        }),
      },
    },
    recording: {
      on: {
        EDIT_ITEM: ({ context }) => {
          const coalesced = context.lastControlId === '1[20]'
          if (!coalesced && context.actionCount >= 3) {
            return undefined
          }
          return {
            context: {
              ...context,
              actionCount: coalesced ? context.actionCount : context.actionCount + 1,
              lastControlId: '1[20]',
            },
          }
        },
        EDIT_QTY: ({ context }) => {
          const coalesced = context.lastControlId === '1[30]'
          if (!coalesced && context.actionCount >= 3) {
            return undefined
          }
          return {
            context: {
              ...context,
              actionCount: coalesced ? context.actionCount : context.actionCount + 1,
              lastControlId: '1[30]',
            },
          }
        },
        CLICK_OK: ({ context }) => {
          if (context.actionCount >= 3) {
            return undefined
          }
          return {
            context: {
              ...context,
              actionCount: context.actionCount + 1,
              lastControlId: undefined,
            },
          }
        },
        TOGGLE_RETURN_ITEM: ({ context }) => ({
          context: {
            ...context,
            returnCount: context.returnCount === 0 ? 1 : 0,
          },
        }),
        TOGGLE_FIRST_PARAM: ({ context }) => {
          if (context.actionCount === 0) {
            return undefined
          }
          return { context }
        },
        REMOVE_LAST: ({ context }) => {
          if (context.actionCount === 0) {
            return undefined
          }
          return {
            context: {
              ...context,
              actionCount: context.actionCount - 1,
              lastControlId: undefined,
            },
          }
        },
        COMPILE: ({ context }) => {
          if (context.actionCount === 0) {
            return undefined
          }
          return {
            target: 'compiled' as const,
            context: { ...context, status: 'compiled' as const },
          }
        },
        STOP: () => ({
          target: 'idle' as const,
          context: {
            status: 'idle' as const,
            actionCount: 0,
            lastControlId: undefined,
            returnCount: 0,
          },
        }),
      },
    },
    compiled: {
      on: {
        START: () => ({
          target: 'recording' as const,
          context: {
            status: 'recording' as const,
            actionCount: 0,
            lastControlId: undefined,
            returnCount: 0,
          },
        }),
      },
    },
  },
})

function makeBaseFormDoc(): FormRequestDoc {
  return {
    kind: 'form_request',
    name: 'SREQ_P4113_Test',
    description: 'MBT Form Request',
    application: 'P4113',
    formName: 'P4113_W4113A',
    version: 'ZJDE0001',
    actions: [],
    sourceFingerprint: '00000000',
    rawSnapshot: { name: 'SREQ_P4113_Test', customKeep: true },
  }
}

describe('MBT (@xstate/test): Form Recorder & Parameterized Compiler', () => {
  it('verifies every reachable state, edit coalescing, return controls, and compilation via shortest paths + fast-check', async () => {
    const baseDoc = makeBaseFormDoc()

    const sut = createSut(recorderModel, {
      create: () => {
        let session: FormRecorderSession = createIdleRecorderSession()
        let compiledDoc: FormRequestDoc | undefined
        let editCounter = 0

        return {
          events: {
            START: () => {
              session = startFormRecorderSession({
                application: 'P4113',
                formName: 'P4113_W4113A',
                version: 'ZJDE0001',
              })
              compiledDoc = undefined
            },
            EDIT_ITEM: () => {
              editCounter += 1
              session = recordFormInteraction(session, {
                command: 'SetControlValue',
                controlId: '1[20]',
                label: 'Item Number',
                rawValue: `22${editCounter}`,
              })
            },
            EDIT_QTY: () => {
              editCounter += 1
              session = recordFormInteraction(session, {
                command: 'SetControlValue',
                controlId: '1[30]',
                label: 'Quantity',
                rawValue: String(editCounter * 5),
              })
            },
            CLICK_OK: () => {
              session = recordFormInteraction(session, {
                command: 'DoAction',
                controlId: '12',
                label: 'OK',
              })
            },
            TOGGLE_RETURN_ITEM: () => {
              session = toggleRecorderReturnControl(session, '1[20]')
            },
            TOGGLE_FIRST_PARAM: () => {
              const first = session.actions[0]
              if (first) {
                session = toggleRecordedActionParameterized(session, first.id)
              }
            },
            REMOVE_LAST: () => {
              const last = session.actions[session.actions.length - 1]
              if (last) {
                session = removeRecordedAction(session, last.id)
              }
            },
            COMPILE: () => {
              compiledDoc = compileRecordedSessionToFormRequest(baseDoc, session)
              session = { ...session, status: 'compiled' }
            },
            STOP: () => {
              session = createIdleRecorderSession()
              compiledDoc = undefined
            },
          },
          read: () => ({
            status: session.status,
            actionCount: session.actions.length,
            returnCount: session.returnControlIds.length,
            compiledActionCount: compiledDoc?.actions.length ?? 0,
            keptVendorExtra: compiledDoc ? compiledDoc.rawSnapshot['customKeep'] === true : true,
          }),
        }
      },
      equivalent: (model, observed) => {
        expect(observed).toEqual(model)
        return true
      },
      projectModel: (snapshot) => ({
        status: snapshot.context.status,
        actionCount: snapshot.context.actionCount,
        returnCount: snapshot.context.returnCount,
        compiledActionCount:
          snapshot.context.status === 'compiled' ? snapshot.context.actionCount : 0,
        keptVendorExtra: true,
      }),
    })

    const { coverage, results } = await testPaths(recorderModel, {
      pathGenerator: 'edges',
      serializeState: (snapshot) =>
        JSON.stringify({
          value: snapshot.value,
          actionCount: snapshot.context.actionCount,
          lastControlId: snapshot.context.lastControlId ?? null,
          returnCount: snapshot.context.returnCount,
        }),
      events: {
        START: fc4.constant({}),
        EDIT_ITEM: fc4.constant({}),
        EDIT_QTY: fc4.constant({}),
        CLICK_OK: fc4.constant({}),
        TOGGLE_RETURN_ITEM: fc4.constant({}),
        TOGGLE_FIRST_PARAM: fc4.constant({}),
        REMOVE_LAST: fc4.constant({}),
        COMPILE: fc4.constant({}),
        STOP: fc4.constant({}),
      },
      sut,
      failures: true,
    })

    expect(results.length).toBeGreaterThan(0)
    assertTestCoverage(coverage, {
      stateNodes: 1,
      transitions: 1,
      unknown: 'fail',
      sutComparisons: 1,
    })

    const eventConfig = {
      generate: fc4.constant({}),
      when: ({
        snapshot,
        event,
      }: {
        readonly snapshot: { can(ev: unknown): boolean }
        readonly event: unknown
      }) => snapshot.can(event),
    }

    const propResult = await propertyTest(recorderModel, {
      numRuns: 30,
      maxCommands: 12,
      seed: 20261211,
      events: {
        START: eventConfig,
        EDIT_ITEM: eventConfig,
        EDIT_QTY: eventConfig,
        CLICK_OK: eventConfig,
        TOGGLE_RETURN_ITEM: eventConfig,
        TOGGLE_FIRST_PARAM: eventConfig,
        REMOVE_LAST: eventConfig,
        COMPILE: eventConfig,
        STOP: eventConfig,
      },
      invariant: ({ snapshot }) => {
        expect(snapshot.context.actionCount).toBeGreaterThanOrEqual(0)
        expect(snapshot.context.actionCount).toBeLessThanOrEqual(3)
      },
      sut,
      failures: true,
    })
    assertTestCoverage(propResult.coverage, {
      stateNodes: 1,
      sutComparisons: 1,
    })
  })
})

// ---------------------------------------------------------------------------
// 2. Property-Based Testing (fast-check): Dragging, Wire Mapper, Golden Trace, Git Sync
// ---------------------------------------------------------------------------

function countAllSteps(steps: readonly OrchestrationStepNode[]): number {
  let total = 0
  walkOrchestrationSteps(steps, () => {
    total += 1
  })
  return total
}

function collectAllStepIds(steps: readonly OrchestrationStepNode[]): string[] {
  const ids: string[] = []
  walkOrchestrationSteps(steps, (s) => {
    ids.push(s.id)
  })
  return ids
}

function makeDocFromSteps(steps: readonly OrchestrationStepNode[]): OrchestrationDocument {
  const rawMeta: Record<string, unknown> = { name: 'ORCH_PBT', description: 'PBT Graph' }
  return {
    omwObjectName: 'ORCH_PBT_01',
    name: 'ORCH_PBT',
    description: 'PBT Graph',
    productCode: '55',
    lifecycle: 'personal',
    inputs: [{ name: 'ItemNumber', type: 'String', required: true, extra: {} }],
    outputs: [{ name: 'Status', type: 'String', extra: {} }],
    steps,
    sourceFingerprint: computeSourceFingerprint(rawMeta),
    rawSnapshot: rawMeta,
  }
}

describe('PBT (fast-check): World-Class Orchestrator Core Invariants', () => {
  it('D2 Declarative Dragging candidates never lose, duplicate, or cycle steps across root & Rule branches', async () => {
    const stepArb = fc.record({
      kind: fc.constantFrom<OrchestrationStepType>(
        'DataRequest',
        'FormRequest',
        'Rule',
        'LogicExtension',
        'Custom',
        'Notification',
      ),
      trueCount: fc.integer({ min: 0, max: 2 }),
      falseCount: fc.integer({ min: 0, max: 2 }),
    })

    await fc.assert(
      fc.property(fc.array(stepArb, { minLength: 2, maxLength: 5 }), (specs) => {
        let seq = 0
        const mkLeaf = (t: OrchestrationStepType): OrchestrationStepNode => {
          seq += 1
          return {
            id: `s_${seq}`,
            name: `Step ${seq}`,
            type: t,
            transformations: [],
            trueActions: [],
            falseActions: [],
            extra: {},
          }
        }
        const rootSteps = specs.map((sp) => {
          const base = mkLeaf(sp.kind)
          if (sp.kind !== 'Rule') {
            return base
          }
          return {
            ...base,
            trueActions: Array.from({ length: sp.trueCount }, () => mkLeaf('FormRequest')),
            falseActions: Array.from({ length: sp.falseCount }, () => mkLeaf('Notification')),
          }
        })
        const doc = makeDocFromSteps(rootSteps)
        const snapshot = snapshotOfDocument(doc)
        const originalIds = collectAllStepIds(doc.steps).sort()

        for (const draggedId of originalIds) {
          const candidates = declaredDocumentCandidates(snapshot, draggedId)
          expect(candidates.length).toBeGreaterThanOrEqual(1)
          for (const cand of candidates) {
            const candDoc = cand.state()
            const candIds = collectAllStepIds(candDoc.steps).sort()
            expect(candIds).toEqual(originalIds)
            const analysis = analyzeOrchestrationGraph(candDoc)
            expect(analysis.isAcyclic).toBe(true)
          }
        }
      }),
      { numRuns: 35, seed: 4242 },
    )
  })

  it('Wire Mapper expressions round-trip across all transform presets and never throw on preview', async () => {
    const pathArb = fc.stringMatching(/^[A-Za-z][A-Za-z0-9_.]{0,18}$/)
    const kindArb = fc.constantFrom<WireTransformKind>('raw', 'trim', 'upper', 'lower', 'date_jde')

    await fc.assert(
      fc.property(pathArb, kindArb, fc.string({ maxLength: 24 }), (path, kind, sampleVal) => {
        const formatted = formatWireExpression(path, kind)
        const parsed = parseWireExpression(formatted)
        expect(parsed.transform).toBe(kind)
        expect(parsed.sourcePath).toBe(path)
        const preview = previewWireMapping(
          { target: 'Target', source: formatted, extra: {} },
          { [path]: sampleVal },
        )
        expect(typeof preview).toBe('string')
      }),
      { numRuns: 60, seed: 1337 },
    )
  })

  it('Golden Trace redacts all sensitive credentials and preserves exact totalDurationMs + JSON round-trip', async () => {
    const client = createOfflineStudioClient()
    const single = await client.getSingleUdo('ORCH', 'ORCH_260101001')
    const doc = parseOrchestrationMetadata(single.metaData, {
      omwObjectName: single.omwObjectName,
      name: single.name,
    })

    const secretArb = fc.stringMatching(/^SECRET_[A-Za-z0-9]{6,14}$/)
    await fc.assert(
      fc.property(
        secretArb,
        fc.integer({ min: 1, max: 1500 }),
        fc.integer({ min: 1, max: 1500 }),
        (secretVal, ms1, ms2) => {
          const payload = {
            BranchPlant: 'M30',
            ItemNumber: '220',
            Quantity: 10,
            apiToken: secretVal,
            nested: { password: secretVal, safe: 'visible' },
          }
          const sanitized = sanitizeTracePayload(payload)
          expect(JSON.stringify(sanitized)).not.toContain(secretVal)

          const trace = captureGoldenTrace(doc, payload, {
            measuredStepMs: {
              [doc.steps[0]?.id ?? 's1']: ms1,
              [doc.steps[1]?.id ?? 's2']: ms2,
            },
          })
          const sum = trace.spans.reduce((acc, s) => acc + s.durationMs, 0)
          expect(trace.totalDurationMs).toBe(sum)

          const json = serializeGoldenTraceJson(trace)
          expect(json).not.toContain(secretVal)
          const reparsed = parseGoldenTraceJson(json)
          expect(reparsed.ok).toBe(true)
          if (reparsed.ok) {
            expect(reparsed.trace.spans.length).toBe(trace.spans.length)
            const stepKeys = trace.spans.map((_, index) => `key-${index}`)
            expect(buildFlowStepTimingsMap(reparsed.trace, stepKeys).size).toBe(trace.spans.length)
          }
        },
      ),
      { numRuns: 40, seed: 9001 },
    )
  })

  it('Git-Native serialization + companion .groovy rehydration preserves edits deterministically', async () => {
    const groovyArb = fc
      .array(fc.stringMatching(/^[A-Za-z0-9_ ()=".:;+-]{1,40}$/), { minLength: 1, maxLength: 6 })
      .map((lines) => lines.join('\n'))

    await fc.assert(
      fc.property(groovyArb, (scriptBody) => {
        const files = serializeUdoToGitFiles('custom_request', {
          omwObjectName: 'SREQ_PBT_GRV',
          name: 'SREQ_PBT_Groovy',
          description: 'PBT Groovy UDO',
          udoType: 'SREQ',
          udoSubtype: 'CUSTOM',
          productCode: '55',
          lifecycle: 'personal',
          metaData: {
            name: 'SREQ_PBT_Groovy',
            scriptType: 'groovy',
            scriptBody,
          },
          rawEnvelope: {},
        })
        const jsonFile = files.find((f) => f.path.endsWith('.udo.json'))
        const groovyFile = files.find((f) => f.path.endsWith('.groovy'))
        expect(jsonFile).toBeDefined()
        expect(groovyFile).toBeDefined()

        const editedGroovy = `${scriptBody}\n// edited in Git PR`
        const rehydrated = rehydrateUdoFromGitFiles(jsonFile?.content ?? '{}', editedGroovy)
        expect(rehydrated.udo.metaData['scriptBody']).toBe(editedGroovy.trimEnd())
      }),
      { numRuns: 30, seed: 777 },
    )
  })
})

// ---------------------------------------------------------------------------
// 3. Deterministic Simulation Testing (DST): Multi-Seed Chaotic Studio Sessions
// ---------------------------------------------------------------------------

function mulberry32(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

interface DstSimState {
  history: ReturnType<typeof createDraftHistory<OrchestrationDocument>>
  jobs: ReturnType<typeof createOfflineSchedulerJobs>
  stepSeq: number
}

const DST_STEP_TYPES: readonly OrchestrationStepType[] = [
  'DataRequest',
  'FormRequest',
  'LogicExtension',
  'Custom',
  'Notification',
]

function dstInsertStep(state: DstSimState, seed: number, rand: () => number): void {
  const doc = state.history.present
  state.stepSeq += 1
  const chosenType = DST_STEP_TYPES[Math.floor(rand() * DST_STEP_TYPES.length)] ?? 'DataRequest'
  const idx = Math.floor(rand() * (doc.steps.length + 1))
  const next = insertStepAtIndex(
    doc,
    {
      id: `dst_${seed}_${state.stepSeq}`,
      name: `DST Step ${state.stepSeq}`,
      type: chosenType,
      retryCount: state.stepSeq % 3,
      transformations: [],
      trueActions: [],
      falseActions: [],
      extra: {},
    },
    { kind: 'root' },
    idx,
  )
  state.history = pushDraftRevision(state.history, next)
}

function dstDragStep(state: DstSimState, allIds: readonly string[], rand: () => number): void {
  const doc = state.history.present
  const draggedId = allIds[Math.floor(rand() * allIds.length)]
  if (!draggedId) {
    return
  }
  const candidates = declaredDocumentCandidates(snapshotOfDocument(doc), draggedId)
  const picked = candidates[Math.floor(rand() * candidates.length)]
  if (picked && picked.move !== null) {
    state.history = pushDraftRevision(state.history, picked.state())
  }
}

function dstMutateStepPolicy(
  state: DstSimState,
  allIds: readonly string[],
  rand: () => number,
): void {
  const targetId = allIds[Math.floor(rand() * allIds.length)]
  if (!targetId) {
    return
  }
  const retries = Math.floor(rand() * 4)
  const update = (steps: readonly OrchestrationStepNode[]): readonly OrchestrationStepNode[] =>
    steps.map((step) => {
      const next =
        step.id === targetId
          ? {
              ...step,
              retryCount: retries > 0 ? retries : undefined,
              errorHandler: retries === 2 ? 'ORCH_ErrorFallback' : undefined,
            }
          : step
      if (next.trueActions.length === 0 && next.falseActions.length === 0) {
        return next
      }
      return {
        ...next,
        trueActions: update(next.trueActions),
        falseActions: update(next.falseActions),
      }
    })
  const next = { ...state.history.present, steps: update(state.history.present.steps) }
  state.history = pushDraftRevision(state.history, next)
}

function runSingleDstTick(state: DstSimState, seed: number, rand: () => number): void {
  const allIds = collectAllStepIds(state.history.present.steps)
  const roll = rand()
  if (roll < 0.25) {
    dstInsertStep(state, seed, rand)
  } else if (roll < 0.55) {
    dstDragStep(state, allIds, rand)
  } else if (roll < 0.7) {
    dstMutateStepPolicy(state, allIds, rand)
  } else if (roll < 0.85) {
    state.history = undoDraft(state.history)
  } else if (roll < 0.93) {
    state.history = redoDraft(state.history)
  } else {
    const targetJob = state.jobs[Math.floor(rand() * state.jobs.length)]
    if (targetJob) {
      state.jobs = toggleSchedulerJobStatus(state.jobs, targetJob.jobName)
    }
  }
}

describe('DST (Deterministic Simulation Testing): Chaotic Multi-Action Orchestrator Sessions', () => {
  it('maintains graph acyclicity, step-count conservation, lossless round-trip, and exact undo/redo across 20 seeds × 40 ops', async () => {
    const client = createOfflineStudioClient()
    const single = await client.getSingleUdo('ORCH', 'ORCH_260101001')
    const baseline = parseOrchestrationMetadata(single.metaData, {
      omwObjectName: single.omwObjectName,
      name: single.name,
    })
    const baselineStepCount = countAllSteps(baseline.steps)

    for (let seed = 1; seed <= 20; seed += 1) {
      const rand = mulberry32(seed * 9973)
      const sim: DstSimState = {
        history: createDraftHistory(baseline),
        jobs: createOfflineSchedulerJobs(),
        stepSeq: 0,
      }

      for (let tick = 0; tick < 40; tick += 1) {
        runSingleDstTick(sim, seed, rand)
        const current = sim.history.present
        expect(analyzeOrchestrationGraph(current).isAcyclic).toBe(true)
        const serialized = serializeOrchestrationMetadata(current)
        const reparsed = parseOrchestrationMetadata(serialized, {
          omwObjectName: current.omwObjectName,
        })
        expect(countAllSteps(reparsed.steps)).toBe(countAllSteps(current.steps))
      }

      while (sim.history.past.length > 0) {
        sim.history = undoDraft(sim.history)
      }
      expect(countAllSteps(sim.history.present.steps)).toBe(baselineStepCount)
    }
  })
})
