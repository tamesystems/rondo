import { assertTestCoverage, createSut, propertyTest, testPaths } from '@xstate/test'
import * as fc from 'fast-check'
import * as fc4 from 'fast-check-v4'
import { describe, expect, it } from 'vite-plus/test'
import { createMachine, types } from 'xstate'

import {
  compareEnvironmentClosure,
  computeAutoWireMatches,
  computeSourceFingerprint,
  createDraftHistory,
  createOfflineStudioClient,
  pushDraftRevision,
  redoDraft,
  undoDraft,
  verifyOrchestratorWorkspace,
  type DraftHistory,
  type OrchestrationDocument,
  type StudioReadClient,
  type StudioSingleUdoResponse,
} from './core.ts'

// Model-Based Testing (@xstate/test v2 + XState v6) for bounded Undo/Redo `DraftHistory`
// + Property-Based Testing (fast-check) for Env-Compare hazard gating, PR Quality Gate,
// and Wire Mapper Auto-Wire matching.

const MAX_MODEL_REVS = 3

interface DraftHistoryModelCtx {
  readonly pastCount: number
  readonly futureCount: number
  readonly currentRev: number
  readonly nextRev: number
}

const draftHistoryModel = createMachine({
  id: 'draftHistoryLifecycle',
  schemas: {
    context: types<DraftHistoryModelCtx>(),
    events: {
      PUSH: types<Record<string, never>>(),
      UNDO: types<Record<string, never>>(),
      REDO: types<Record<string, never>>(),
    },
  },
  context: {
    pastCount: 0,
    futureCount: 0,
    currentRev: 0,
    nextRev: 1,
  },
  initial: 'clean',
  states: {
    clean: {
      on: {
        PUSH: ({ context }) => ({
          target: 'dirty' as const,
          context: {
            pastCount: 1,
            futureCount: 0,
            currentRev: context.nextRev,
            nextRev: context.nextRev + 1,
          },
        }),
        REDO: ({ context }) => {
          if (context.futureCount === 0) {
            return undefined
          }
          return {
            target: 'dirty' as const,
            context: {
              ...context,
              pastCount: 1,
              futureCount: context.futureCount - 1,
              currentRev: context.currentRev + 1,
            },
          }
        },
      },
    },
    dirty: {
      on: {
        PUSH: ({ context }) => {
          if (context.pastCount >= MAX_MODEL_REVS) {
            return undefined
          }
          return {
            context: {
              pastCount: context.pastCount + 1,
              futureCount: 0,
              currentRev: context.nextRev,
              nextRev: context.nextRev + 1,
            },
          }
        },
        UNDO: ({ context }) => {
          const nextPast = context.pastCount - 1
          const nextFuture = context.futureCount + 1
          if (nextPast === 0) {
            return {
              target: 'clean' as const,
              context: {
                ...context,
                pastCount: 0,
                futureCount: nextFuture,
                currentRev: 0,
              },
            }
          }
          return {
            context: {
              ...context,
              pastCount: nextPast,
              futureCount: nextFuture,
              currentRev: context.currentRev - 1,
            },
          }
        },
        REDO: ({ context }) => {
          if (context.futureCount === 0) {
            return undefined
          }
          return {
            context: {
              ...context,
              pastCount: context.pastCount + 1,
              futureCount: context.futureCount - 1,
              currentRev: context.currentRev + 1,
            },
          }
        },
      },
    },
  },
})

describe('MBT (@xstate/test): DraftHistory Undo/Redo & Branch Truncation', () => {
  it('covers 100% of clean/dirty/push/undo/redo states and verifies future truncation on push after undo', async () => {
    const sut = createSut(draftHistoryModel, {
      create: () => {
        let history: DraftHistory<number> = createDraftHistory(0)
        let seq = 1
        return {
          events: {
            PUSH: () => {
              history = pushDraftRevision(history, seq)
              seq += 1
            },
            UNDO: () => {
              history = undoDraft(history)
            },
            REDO: () => {
              history = redoDraft(history)
            },
          },
          read: () => ({
            state: history.past.length === 0 ? 'clean' : 'dirty',
            pastCount: history.past.length,
            futureCount: history.future.length,
          }),
        }
      },
      equivalent: (model, observed) => {
        expect(observed).toEqual(model)
        return true
      },
      projectModel: (snapshot) => ({
        state: snapshot.value,
        pastCount: snapshot.context.pastCount,
        futureCount: snapshot.context.futureCount,
      }),
    })

    const { coverage, results } = await testPaths(draftHistoryModel, {
      pathGenerator: 'edges',
      serializeState: (snapshot) =>
        JSON.stringify({
          value: snapshot.value,
          pastCount: snapshot.context.pastCount,
          futureCount: snapshot.context.futureCount,
        }),
      events: {
        PUSH: fc4.constant({}),
        UNDO: fc4.constant({}),
        REDO: fc4.constant({}),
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

    const evCfg = {
      generate: fc4.constant({}),
      when: ({
        snapshot,
        event,
      }: {
        readonly snapshot: { can(ev: unknown): boolean }
        readonly event: unknown
      }) => snapshot.can(event),
    }

    const prop = await propertyTest(draftHistoryModel, {
      numRuns: 30,
      maxCommands: 14,
      seed: 2026121201,
      events: {
        PUSH: evCfg,
        UNDO: evCfg,
        REDO: evCfg,
      },
      invariant: ({ snapshot }) => {
        expect(snapshot.context.pastCount).toBeGreaterThanOrEqual(0)
        expect(snapshot.context.futureCount).toBeGreaterThanOrEqual(0)
      },
      sut,
      failures: true,
    })
    assertTestCoverage(prop.coverage, {
      stateNodes: 1,
      sutComparisons: 1,
    })
  })
})

function makeStubClient(
  environment: string,
  udoById: Readonly<Record<string, StudioSingleUdoResponse>>,
): StudioReadClient {
  const base = createOfflineStudioClient()
  return {
    ...base,
    environment,
    async getDependencies() {
      return []
    },
    async getSingleUdo(_udoType, omwId) {
      const found = udoById[omwId]
      if (!found) {
        throw new Error(`Not found: ${omwId}`)
      }
      return found
    },
  }
}

describe('PBT (fast-check): Env-Compare Hazards, PR Gate Safety & Wire Auto-Match', () => {
  it('always flags hardcoded DV hosts when promoting to PY920 or PD920 and blocks promotion', async () => {
    const dvHostArb = fc.constantFrom(
      'http://localhost:9080/jderest',
      'https://dev-ais.corp',
      'JDV920',
    )
    const targetEnvArb = fc.constantFrom('JPY920', 'JPD920')

    await fc.assert(
      fc.property(dvHostArb, targetEnvArb, async (dvHost, targetEnv) => {
        const udo: StudioSingleUdoResponse = {
          omwObjectName: 'CONN_PBT_01',
          name: 'CONN_External',
          description: 'Connector UDO',
          udoType: 'CONNECTIONS',
          productCode: '55',
          lifecycle: 'shared',
          metaData: { name: 'CONN_External', endpointUrl: dvHost },
          rawEnvelope: {},
        }
        const src = makeStubClient('JDV920', { CONN_PBT_01: udo })
        const tgt = makeStubClient(targetEnv, { CONN_PBT_01: udo })
        const report = await compareEnvironmentClosure({
          sourceClient: src,
          targetClient: tgt,
          rootUdoType: 'CONNECTIONS',
          rootOmwObjectName: 'CONN_PBT_01',
        })
        expect(report.readyToPromote).toBe(false)
        expect(report.hazards.some((h) => h.code === 'ENV_HARDCODED_DV_REF')).toBe(true)
        expect(report.entries[0]?.status).toBe('identical')
      }),
      { numRuns: 12, seed: 888 },
    )
  })

  it('PR Quality Gate always rejects Groovy scripts containing JVM exit or shell execution hazards', async () => {
    const hazardArb = fc.constantFrom(
      'System.exit(1)',
      'Runtime.getRuntime().exec("rm -rf /")',
      'new ProcessBuilder("sh").start()',
    )

    await fc.assert(
      fc.property(hazardArb, fc.stringMatching(/^[A-Za-z0-9_]{3,10}$/), (hazard, suffix) => {
        const report = verifyOrchestratorWorkspace({
          records: [
            {
              componentId: 'custom_request',
              udo: {
                omwObjectName: `SREQ_${suffix}`,
                name: `SREQ_${suffix}`,
                description: 'Unsafe Groovy',
                udoType: 'SREQ',
                udoSubtype: 'CUSTOM',
                productCode: '55',
                lifecycle: 'personal',
                metaData: {
                  name: `SREQ_${suffix}`,
                  scriptType: 'groovy',
                  scriptBody: `HashMap main(orchAttr, inputMap) {\n  ${hazard}\n  return [:]\n}`,
                },
                rawEnvelope: {},
              },
            },
          ],
        })
        expect(report.ok).toBe(false)
        expect(report.errorCount).toBeGreaterThanOrEqual(1)
      }),
      { numRuns: 15, seed: 555 },
    )
  })

  it('auto-wires unmapped step inputs whose normalized names match orchestration inputs', () => {
    const rawMeta = { name: 'ORCH_AutoWire' }
    const doc: OrchestrationDocument = {
      omwObjectName: 'ORCH_AW_1',
      name: 'ORCH_AutoWire',
      description: 'Auto-wire test',
      productCode: '55',
      lifecycle: 'personal',
      inputs: [
        { name: 'BranchPlant', type: 'String', extra: {} },
        { name: 'ItemNumber', type: 'String', extra: {} },
      ],
      outputs: [],
      steps: [
        {
          id: 'step_1',
          name: 'Transfer Step',
          type: 'FormRequest',
          transformations: [
            { target: 'branch_plant', source: '', extra: {} },
            { target: 'F41021.ItemNumber', source: 'MissingVar', extra: {} },
            { target: 'AlreadyMapped', source: 'BranchPlant', extra: {} },
          ],
          trueActions: [],
          falseActions: [],
          extra: {},
        },
      ],
      sourceFingerprint: computeSourceFingerprint(rawMeta),
      rawSnapshot: rawMeta,
    }
    const matches = computeAutoWireMatches(doc, doc.steps[0]!)
    expect(matches).toHaveLength(2)
    expect(matches[0]?.next.source).toBe('BranchPlant')
    expect(matches[1]?.next.source).toBe('ItemNumber')
  })
})
