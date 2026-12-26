import { assertTestCoverage, createSut, propertyTest, testPaths } from '@xstate/test'
import * as fc from 'fast-check'
import * as fc4 from 'fast-check-v4'
import { describe, expect, it } from 'vite-plus/test'
import { createMachine, types } from 'xstate'

import type { EnterpriseOne } from '@tamesystems/rondo-host'
import { createFakeOrchestrationClient } from '@tamesystems/rondo-host/testing'

import {
  createMemoryTagBridge,
  findBadQualityTagsForCall,
  normalizeTagQuality,
  StackSession,
  type StackSpec,
  type TagQuality,
} from './core.ts'
import { createMemoryStackRuntimeEnv } from './testing.ts'

// Model-Based Testing (@xstate/test v2 + XState v6) for Ignition Perspective SCADA Safety:
// Proves OPC-UA tag quality (`bad`, `uncertain`) and Gateway disconnect ALWAYS block JDE
// plant-floor mutations (zero AIS calls fired), while `good` + online dispatches cleanly.

interface ScadaSafetyCtx {
  readonly tagQuality: TagQuality
  readonly gatewayOnline: boolean
  readonly dispatchedCount: number
  readonly blockedCount: number
}

const ignitionScadaSafetyModel = createMachine({
  id: 'ignitionScadaSafety',
  schemas: {
    context: types<ScadaSafetyCtx>(),
    events: {
      SET_TAG_BAD: types<Record<string, never>>(),
      SET_TAG_UNCERTAIN: types<Record<string, never>>(),
      SET_TAG_GOOD: types<Record<string, never>>(),
      DROP_GATEWAY: types<Record<string, never>>(),
      RECONNECT_GATEWAY: types<Record<string, never>>(),
      DISPATCH_MUTATION: types<Record<string, never>>(),
    },
  },
  context: {
    tagQuality: 'good',
    gatewayOnline: true,
    dispatchedCount: 0,
    blockedCount: 0,
  },
  initial: 'ready',
  states: {
    ready: {
      on: {
        SET_TAG_BAD: ({ context }) => ({
          target: 'degradedTag' as const,
          context: { ...context, tagQuality: 'bad' as TagQuality },
        }),
        SET_TAG_UNCERTAIN: ({ context }) => ({
          target: 'degradedTag' as const,
          context: { ...context, tagQuality: 'uncertain' as TagQuality },
        }),
        DROP_GATEWAY: ({ context }) => ({
          target: 'gatewayOffline' as const,
          context: { ...context, gatewayOnline: false },
        }),
        DISPATCH_MUTATION: ({ context }) => {
          if (context.dispatchedCount >= 2) {
            return undefined
          }
          return {
            context: { ...context, dispatchedCount: context.dispatchedCount + 1 },
          }
        },
      },
    },
    degradedTag: {
      on: {
        SET_TAG_GOOD: ({ context }) => ({
          target: 'ready' as const,
          context: { ...context, tagQuality: 'good' as TagQuality },
        }),
        DROP_GATEWAY: ({ context }) => ({
          target: 'gatewayOffline' as const,
          context: { ...context, gatewayOnline: false },
        }),
        DISPATCH_MUTATION: ({ context }) => {
          if (context.blockedCount >= 2) {
            return undefined
          }
          return {
            context: { ...context, blockedCount: context.blockedCount + 1 },
          }
        },
      },
    },
    gatewayOffline: {
      on: {
        RECONNECT_GATEWAY: ({ context }) =>
          context.tagQuality === 'good'
            ? {
                target: 'ready' as const,
                context: { ...context, gatewayOnline: true },
              }
            : {
                target: 'degradedTag' as const,
                context: { ...context, gatewayOnline: true },
              },
        SET_TAG_GOOD: ({ context }) => ({
          context: { ...context, tagQuality: 'good' as TagQuality },
        }),
        SET_TAG_BAD: ({ context }) => ({
          context: { ...context, tagQuality: 'bad' as TagQuality },
        }),
        DISPATCH_MUTATION: ({ context }) => {
          if (context.blockedCount >= 2) {
            return undefined
          }
          return {
            context: { ...context, blockedCount: context.blockedCount + 1 },
          }
        },
      },
    },
  },
})

const SCADA_SPEC: StackSpec = {
  version: 1,
  meta: {
    id: 'scada-scale-completion',
    title: 'Line 1 Scale Completion',
    targets: ['ignition'],
  },
  initialCard: 'station',
  initialState: {},
  tags: {
    scaleWeight: {
      label: 'Line 1 Scale Weight',
      defaultPath: '[default]Line1/ScaleWeight',
      mode: 'read',
      dataType: 'number',
      requireGoodQuality: true,
    },
  },
  orchestrations: {
    completeWo: {
      name: 'ORCH_WorkOrderCompletion',
      label: 'Complete Work Order',
      mode: 'mutation',
      inputFormat: 'inputs',
    },
  },
  cards: [
    {
      id: 'station',
      title: 'Station 1',
      blocks: [],
    },
  ],
}

const MUTATION_ACTION = {
  type: 'callOrchestration' as const,
  binding: 'completeWo',
  inputs: {
    QuantityCompleted: { $tag: 'scaleWeight' as const },
  },
}

interface ScadaSutView {
  readonly phase: 'ready' | 'degradedTag' | 'gatewayOffline'
  readonly dispatchedCount: number
  readonly blockedCount: number
}

function phaseForScada(gatewayOnline: boolean, quality: TagQuality): ScadaSutView['phase'] {
  if (!gatewayOnline) {
    return 'gatewayOffline'
  }
  return quality === 'good' ? 'ready' : 'degradedTag'
}

describe('Ignition SCADA OPC-UA Tag Quality & Gateway Disconnect — XState v6 MBT & PBT', () => {
  it('covers 100% of SCADA safety states and guarantees zero JDE mutations when degraded or offline', async () => {
    const sut = createSut(ignitionScadaSafetyModel, {
      create: () => {
        const tagBridge = createMemoryTagBridge({
          scaleWeight: { value: 1245.5, quality: 'good', sourcePath: '[default]Line1/ScaleWeight' },
        })
        let gatewayOnline = true
        let dispatchedCount = 0
        let blockedCount = 0

        let calls = 0
        const { client } = createFakeOrchestrationClient(() => {
          calls += 1
          return { jde__status: 'SUCCESS' }
        })
        const e1: EnterpriseOne = {
          client,
          user: { userId: 'OP01', environment: 'JDV920', role: '*ALL' },
        }
        const session = new StackSession(() => undefined, {
          ...createMemoryStackRuntimeEnv(undefined, { effectMode: 'live' }),
          tagBridge,
          isGatewayConnected: () => gatewayOnline,
        })
        session.sync(SCADA_SPEC, e1)

        return {
          events: {
            SET_TAG_BAD: () => {
              tagBridge.setTag('scaleWeight', {
                value: 1245.5,
                quality: normalizeTagQuality('Bad_Stale'),
              })
            },
            SET_TAG_UNCERTAIN: () => {
              tagBridge.setTag('scaleWeight', {
                value: 1245.5,
                quality: normalizeTagQuality('Uncertain_LastUsable'),
              })
            },
            SET_TAG_GOOD: () => {
              tagBridge.setTag('scaleWeight', {
                value: 1245.5,
                quality: normalizeTagQuality('Good'),
              })
            },
            DROP_GATEWAY: () => {
              gatewayOnline = false
              session.setGatewayConnected(false)
            },
            RECONNECT_GATEWAY: () => {
              gatewayOnline = true
              session.setGatewayConnected(true)
            },
            DISPATCH_MUTATION: async () => {
              const beforeCalls = calls
              const faults = findBadQualityTagsForCall(
                SCADA_SPEC,
                MUTATION_ACTION,
                tagBridge.getSnapshot(),
              )
              await session.runActions([MUTATION_ACTION])
              const fired = calls - beforeCalls
              if (gatewayOnline && faults.length === 0) {
                expect(fired).toBe(1)
                dispatchedCount += 1
              } else {
                expect(fired).toBe(0)
                blockedCount += 1
              }
            },
          },
          read: (): ScadaSutView => ({
            phase: phaseForScada(
              gatewayOnline,
              tagBridge.getSnapshot()['scaleWeight']?.quality ?? 'unknown',
            ),
            dispatchedCount,
            blockedCount,
          }),
        }
      },
      equivalent: (model, observed) => {
        expect(observed).toEqual(model)
        return true
      },
      projectModel: (snapshot): ScadaSutView => ({
        phase: snapshot.value as ScadaSutView['phase'],
        dispatchedCount: snapshot.context.dispatchedCount,
        blockedCount: snapshot.context.blockedCount,
      }),
    })

    const { coverage, results } = await testPaths(ignitionScadaSafetyModel, {
      pathGenerator: 'edges',
      serializeState: (snapshot) =>
        `${String(snapshot.value)}:${snapshot.context.tagQuality}:${snapshot.context.dispatchedCount}:${snapshot.context.blockedCount}`,
      events: {
        SET_TAG_BAD: fc4.constant({}),
        SET_TAG_UNCERTAIN: fc4.constant({}),
        SET_TAG_GOOD: fc4.constant({}),
        DROP_GATEWAY: fc4.constant({}),
        RECONNECT_GATEWAY: fc4.constant({}),
        DISPATCH_MUTATION: fc4.constant({}),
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

    const prop = await propertyTest(ignitionScadaSafetyModel, {
      numRuns: 40,
      maxCommands: 14,
      seed: 830101,
      events: {
        SET_TAG_BAD: evCfg,
        SET_TAG_UNCERTAIN: evCfg,
        SET_TAG_GOOD: evCfg,
        DROP_GATEWAY: evCfg,
        RECONNECT_GATEWAY: evCfg,
        DISPATCH_MUTATION: evCfg,
      },
      invariant: ({ snapshot }) => {
        if (snapshot.value === 'ready') {
          expect(snapshot.context.gatewayOnline).toBe(true)
          expect(snapshot.context.tagQuality).toBe('good')
        }
      },
      sut,
      failures: true,
    })

    assertTestCoverage(prop.coverage, {
      stateNodes: 1,
      sutComparisons: 1,
    })
  })

  it('fast-check PBT classifies non-good OPC-UA quality codes as non-good', async () => {
    const nonGoodArb = fc.constantFrom(
      'Bad',
      'Bad_Stale',
      'Bad_NotConnected',
      'Uncertain',
      'Uncertain_LastUsable',
      'Error',
      'Stale',
      'GARBAGE_CODE',
      '',
    )
    await fc.assert(
      fc.property(nonGoodArb, (raw) => {
        expect(normalizeTagQuality(raw)).not.toBe('good')
      }),
      { numRuns: 20, seed: 8302 },
    )
  })
})
