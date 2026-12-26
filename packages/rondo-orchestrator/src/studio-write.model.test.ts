import { assertTestCoverage, createSut, propertyTest, testPaths } from '@xstate/test'
import * as fc from 'fast-check'
import * as fc4 from 'fast-check-v4'
import { describe, expect, it } from 'vite-plus/test'
import { createMachine, types } from 'xstate'

import {
  createOfflineStudioClient,
  createOfflineStudioWriteClient,
  isAllowedStudioWritePath,
  isWriteAllowedEnvironment,
  parseOrchestrationMetadata,
  StudioConflictError,
  type OrchestrationDocument,
  type UdoLifecycleState,
} from './core.ts'

// Model-Based Testing (@xstate/test v2 + XState v6) for Guarded Studio UDO Write Lifecycle:
// Verifies reserve -> save (with optimistic concurrency fingerprint check) -> unreserve ->
// requestPublish transitions, plus stale-fingerprint conflict protection and DV-only safety gates.

interface WriteLifecycleCtx {
  readonly savedCount: number
  readonly conflictCount: number
}

const studioWriteLifecycleModel = createMachine({
  id: 'studioWriteLifecycle',
  schemas: {
    context: types<WriteLifecycleCtx>(),
    events: {
      RESERVE: types<Record<string, never>>(),
      SAVE_OK: types<Record<string, never>>(),
      SAVE_STALE: types<Record<string, never>>(),
      UNRESERVE: types<Record<string, never>>(),
      REQUEST_PUBLISH: types<Record<string, never>>(),
    },
  },
  context: {
    savedCount: 0,
    conflictCount: 0,
  },
  initial: 'shared',
  states: {
    shared: {
      on: {
        RESERVE: { target: 'reserved' },
      },
    },
    reserved: {
      on: {
        SAVE_OK: ({ context }) => {
          if (context.savedCount >= 2) {
            return undefined
          }
          return {
            target: 'personal' as const,
            context: { ...context, savedCount: context.savedCount + 1 },
          }
        },
        UNRESERVE: { target: 'personal' },
      },
    },
    personal: {
      on: {
        SAVE_OK: ({ context }) => {
          if (context.savedCount >= 2) {
            return undefined
          }
          return {
            context: { ...context, savedCount: context.savedCount + 1 },
          }
        },
        SAVE_STALE: ({ context }) => {
          if (context.savedCount === 0 || context.conflictCount >= 1) {
            return undefined
          }
          return {
            context: { ...context, conflictCount: context.conflictCount + 1 },
          }
        },
        REQUEST_PUBLISH: { target: 'pendingApproval' },
        RESERVE: { target: 'reserved' },
      },
    },
    pendingApproval: {
      on: {
        RESERVE: { target: 'reserved' },
      },
    },
  },
})

interface WriteSutView {
  readonly lifecycle: UdoLifecycleState
  readonly savedCount: number
  readonly conflictCount: number
}

describe('StudioWriteClient — XState v6 Lifecycle MBT & Environment/Path Safety PBT', () => {
  it('covers 100% of UDO write lifecycle states, transitions, and stale-fingerprint conflict rejection', async () => {
    const readClient = createOfflineStudioClient()
    const udo = await readClient.getSingleUdo('ORCH', 'ORCH_260101001')
    const baseDoc = parseOrchestrationMetadata(udo.metaData, {
      omwObjectName: udo.omwObjectName,
      name: udo.name,
      description: udo.description,
      productCode: udo.productCode,
      lifecycle: 'shared',
    })

    const sut = createSut(studioWriteLifecycleModel, {
      create: () => {
        const writeClient = createOfflineStudioWriteClient('JDV920')
        let currentDoc: OrchestrationDocument = baseDoc
        let lifecycle: UdoLifecycleState = 'shared'
        let savedCount = 0
        let conflictCount = 0

        return {
          events: {
            RESERVE: async () => {
              const res = await writeClient.reserveUdo('ORCH', currentDoc)
              lifecycle = res.lifecycle
              currentDoc = { ...currentDoc, lifecycle: res.lifecycle }
            },
            SAVE_OK: async () => {
              const edited: OrchestrationDocument = {
                ...currentDoc,
                description: `${baseDoc.description} [rev ${savedCount + 1}]`,
              }
              const res = await writeClient.saveUdo('ORCH', edited)
              lifecycle = res.lifecycle
              savedCount += 1
              currentDoc = {
                ...edited,
                lifecycle: res.lifecycle,
                sourceFingerprint: res.newFingerprint,
              }
            },
            SAVE_STALE: async () => {
              const staleDoc: OrchestrationDocument = {
                ...currentDoc,
                sourceFingerprint: 'stale_fp_000000',
              }
              let caughtConflict = false
              try {
                await writeClient.saveUdo('ORCH', staleDoc)
              } catch (err: unknown) {
                caughtConflict = err instanceof StudioConflictError
              }
              expect(caughtConflict).toBe(true)
              conflictCount += 1
            },
            UNRESERVE: async () => {
              const res = await writeClient.unreserveUdo('ORCH', currentDoc)
              lifecycle = res.lifecycle
              currentDoc = { ...currentDoc, lifecycle: res.lifecycle }
            },
            REQUEST_PUBLISH: async () => {
              const res = await writeClient.requestPublish('ORCH', currentDoc, 'Ready for PY920')
              lifecycle = res.lifecycle
              currentDoc = { ...currentDoc, lifecycle: res.lifecycle }
            },
          },
          read: (): WriteSutView => ({ lifecycle, savedCount, conflictCount }),
        }
      },
      equivalent: (model, observed) => {
        expect(observed).toEqual(model)
        return true
      },
      projectModel: (snapshot): WriteSutView => ({
        lifecycle: snapshot.value as UdoLifecycleState,
        savedCount: snapshot.context.savedCount,
        conflictCount: snapshot.context.conflictCount,
      }),
    })

    const { coverage, results } = await testPaths(studioWriteLifecycleModel, {
      pathGenerator: 'edges',
      serializeState: (snapshot) =>
        `${String(snapshot.value)}:${snapshot.context.savedCount}:${snapshot.context.conflictCount}`,
      events: {
        RESERVE: fc4.constant({}),
        SAVE_OK: fc4.constant({}),
        SAVE_STALE: fc4.constant({}),
        UNRESERVE: fc4.constant({}),
        REQUEST_PUBLISH: fc4.constant({}),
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

    const prop = await propertyTest(studioWriteLifecycleModel, {
      numRuns: 30,
      maxCommands: 12,
      seed: 92262,
      events: {
        RESERVE: evCfg,
        SAVE_OK: evCfg,
        SAVE_STALE: evCfg,
        UNRESERVE: evCfg,
        REQUEST_PUBLISH: evCfg,
      },
      invariant: ({ snapshot }) => {
        expect(['shared', 'reserved', 'personal', 'pendingApproval']).toContain(snapshot.value)
        expect(snapshot.context.savedCount).toBeLessThanOrEqual(2)
      },
      sut,
      failures: true,
    })

    assertTestCoverage(prop.coverage, {
      stateNodes: 1,
      sutComparisons: 1,
    })
  })

  it('fast-check PBT blocks non-DV environments and rejects path-traversal write routes', async () => {
    const prodEnvArb = fc.constantFrom('JPY920', 'JPD920', 'PY920', 'PD920', 'PROD', 'CRP920')
    await fc.assert(
      fc.property(prodEnvArb, (env) => {
        expect(isWriteAllowedEnvironment(env)).toBe(false)
        const client = createOfflineStudioWriteClient(env)
        expect(client.canWriteInEnvironment).toBe(false)
      }),
      { numRuns: 20, seed: 4113 },
    )

    const badPathArb = fc.constantFrom(
      '/jderest/studio/udo/save/../../admin',
      '/jderest/studio/udo/save/ORCH\\..\\evil',
      '/jderest/studio/udo/save/ORCH\r\nX-Inject: 1',
      '/jderest/v2/dataservice',
    )
    await fc.assert(
      fc.property(badPathArb, (path) => {
        expect(isAllowedStudioWritePath(path)).toBe(false)
      }),
      { numRuns: 20, seed: 4114 },
    )
  })
})
