import { runDurableEffect } from '@tamesystems/durable-effects'
import * as fc from 'fast-check'
import { describe, expect, it } from 'vite-plus/test'

import type { EnterpriseOne } from '@tamesystems/rondo-host'
import { createFakeOrchestrationClient } from '@tamesystems/rondo-host/testing'

import {
  buildStackScopeKey,
  createStackMutationJournalStore,
  EFFECT_SCOPE_KEY_PREFIX,
  EFFECT_SCOPE_KEY_VERSION,
  effectScopeKey,
  effectScopePrefix,
  EXECUTION_ENVELOPE_SCHEMA_VERSION,
  hasVerifiedBranchPlant,
  inspectJournalRunsAsync,
  JournalCorruptionError,
  matchEffectScopeKey,
  matchesStackScope,
  parseEffectScopeKey,
  readJournalRunsAsync,
  resolveEffectScope,
  resolveStackScope,
  sameEffectScope,
  StackSession,
  transactionStepScopeKey,
  UNSPECIFIED_BRANCH_PLANT,
  type EffectScopeKind,
  type StackSpec,
} from './core.ts'
import type { PersistedRunPlan } from './run-plan.ts'
import { createRunPlanAsync, projectScopeRunsAsync } from './run-store.ts'
import { createMemoryStackRuntimeEnv } from './testing.ts'

function makePlan(runId: string, specId: string): PersistedRunPlan {
  return {
    schemaVersion: EXECUTION_ENVELOPE_SCHEMA_VERSION,
    runId,
    specId,
    transactionId: 'tx1',
    label: `Run ${runId}`,
    initialStatus: 'queued',
    steps: [
      {
        stepId: 'step1',
        label: 'Step 1',
        kind: 'orchestration',
        requiresStepOutput: false,
        requiresServerId: false,
        dependsOnStepIds: [],
      },
    ],
    blobRefs: [],
    frozenInputs: { state: {}, user: { userId: 'OP1', environment: 'JDV920' } },
    createdAt: 1000,
  }
}

describe('Wave 0 S0.1 — fail-closed journal & canonical StackScopeKey', () => {
  it('preserves leading zeros and encodes delimiters in StackScopeKey', () => {
    const scope = resolveStackScope({
      enterpriseOne: {
        user: { userId: '004242', environment: 'jdv920', role: '*ALL' },
        client: createFakeOrchestrationClient(() => ({ jde__status: 'SUCCESS' })).client,
      },
      branchPlant: '00030',
      stackId: 'po-receipts',
      docScope: 'PO|240118',
    })
    expect(scope.userId).toBe('004242')
    expect(scope.branchPlant).toBe('00030')
    expect(scope.environment).toBe('JDV920')
    expect(hasVerifiedBranchPlant(scope)).toBe(true)

    const key = buildStackScopeKey(scope)
    expect(key).toBe('JDV920|004242|00030|po-receipts|PO%7C240118')
    expect(matchesStackScope(key, key)).toBe(true)
    expect(matchesStackScope(undefined, key)).toBe(false)

    const unverified = resolveStackScope({ stackId: 'po-receipts' })
    expect(unverified.branchPlant).toBe(UNSPECIFIED_BRANCH_PLANT)
    expect(hasVerifiedBranchPlant(unverified)).toBe(false)

    // Explicit environment/userId options take precedence over enterpriseOne.user
    const overridden = resolveStackScope({
      enterpriseOne: {
        client: createFakeOrchestrationClient(() => ({})).client,
        user: { userId: 'FALLBACK_USER', environment: 'FALLBACK_ENV', role: '*ALL' },
      },
      environment: 'JPD920',
      userId: 'EXPLICIT_USER',
      branchPlant: '00030',
      stackId: 'po-receipts',
    })
    expect(overridden.environment).toBe('JPD920')
    expect(overridden.userId).toBe('EXPLICIT_USER')
  })

  it('fails closed on corrupt journal JSON, refuses to overwrite it, and blocks StackSession writes', async () => {
    const env = createMemoryStackRuntimeEnv('owner-1', { effectMode: 'live' })
    const storage = env.storage()!
    const rawCorrupt = '{broken-json'
    const corruptKey = `d/${effectScopeKey('tx-run', 'stack-s01', 'r1')}`
    await storage.setItem(corruptKey, rawCorrupt)

    const inspected = await inspectJournalRunsAsync('stack-s01', env)
    expect(inspected.status).toBe('corrupt')
    await expect(readJournalRunsAsync('stack-s01', env)).rejects.toThrow(JournalCorruptionError)
    await expect(createRunPlanAsync(makePlan('r2', 'stack-s01'), env)).rejects.toThrow(
      JournalCorruptionError,
    )
    // Original corrupt key must remain intact (never silently overwritten or copied).
    expect(await storage.getItem(corruptKey)).toBe(rawCorrupt)

    let calls = 0
    const { client } = createFakeOrchestrationClient(() => {
      calls += 1
      return { jde__status: 'SUCCESS' }
    })
    const e1: EnterpriseOne = {
      client,
      user: { userId: 'OP01', environment: 'JDV920', role: '*ALL' },
    }
    const spec: StackSpec = {
      version: 1,
      meta: { id: 'stack-s01', title: 'S01 Test' },
      initialCard: 'main',
      initialState: {},
      orchestrations: {
        postWrite: {
          name: 'ORCH_POST',
          label: 'Post Write',
          mode: 'mutation',
          inputFormat: 'inputs',
        },
      },
      cards: [{ id: 'main', title: 'Main', blocks: [] }],
    }
    const session = new StackSession(() => undefined, env)
    session.sync(spec, e1)
    await session.runActions([{ type: 'callOrchestration', binding: 'postWrite', inputs: {} }])
    expect(calls).toBe(0)
    expect(session.snapshot.notice?.status).toBe('unknown')
    expect(session.snapshot.notice?.headline).toMatch(/corrupt/i)
  })

  it('treats malformed current journal run payloads as corrupt rather than silently dropping them', async () => {
    const env = createMemoryStackRuntimeEnv('owner-2', { effectMode: 'live' })
    const storage = env.storage()!
    const key = effectScopeKey('tx-run', 'stack-s01', 'r1')
    await storage.setItem(
      `d/${key}`,
      JSON.stringify({
        schemaVersion: 1,
        scopeKey: key,
        attemptId: 'att-1',
        revision: 'rev-1',
        status: 'pending',
        stepIndex: 0,
        steps: [],
        payload: { bad: true },
        createdAtMs: 1,
        updatedAtMs: 1,
      }),
    )
    const inspected = await inspectJournalRunsAsync('stack-s01', env)
    expect(inspected.status).toBe('corrupt')
  })

  it('never evicts unsettled runs when journal exceeds 50 plans and serializes concurrent plan creates', async () => {
    const env = createMemoryStackRuntimeEnv('owner-3', { effectMode: 'live' })
    const store = createStackMutationJournalStore(env)
    await createRunPlanAsync(makePlan('unconfirmed-first', 'stack-s01'), env)
    await runDurableEffect({
      store,
      scopeKey: transactionStepScopeKey('stack-s01', 'unconfirmed-first', 'step1'),
      payload: { stepId: 'step1' },
      terminal: 'retain',
      allowBestEffortMutations: true,
      dispatch: async () => ({ outcome: 'uncertain', message: 'Gateway timeout' }),
    })
    for (let i = 0; i < 60; i += 1) {
      await createRunPlanAsync(makePlan(`queued-${i}`, 'stack-s01'), env)
    }
    const stored = await readJournalRunsAsync('stack-s01', env)
    expect(
      stored.some((r) => r.runId === 'unconfirmed-first' && r.status === 'paused_unconfirmed'),
    ).toBe(true)
    expect(stored).toHaveLength(61)

    const env2 = createMemoryStackRuntimeEnv('owner-4', { effectMode: 'live' })
    await Promise.all([
      createRunPlanAsync(makePlan('c1', 'stack-c'), env2),
      createRunPlanAsync(makePlan('c2', 'stack-c'), env2),
      createRunPlanAsync(makePlan('c3', 'stack-c'), env2),
    ])
    const concurrentStored = await projectScopeRunsAsync('stack-c', env2, 'live')
    expect(concurrentStored.runs.map((r) => r.runId).sort()).toEqual(['c1', 'c2', 'c3'])
    const concurrentRead = await readJournalRunsAsync('stack-c', env2)
    expect(concurrentRead.map((r) => r.runId).sort()).toEqual(['c1', 'c2', 'c3'])
  })

  it('encodes, parses, and exact-matches versioned v2 effectScopeKey tuples across all kinds with zero prefix collisions', async () => {
    expect(EFFECT_SCOPE_KEY_VERSION).toBe('v2')
    expect(EFFECT_SCOPE_KEY_PREFIX).toBe('v2|')

    const allKinds: readonly EffectScopeKind[] = [
      'mutation-checkpoint',
      'bulk-ledger',
      'bulk-manifest',
      'offline-item',
      'offline-entry',
      'tx-run',
      'tx-step',
      'tx-unit',
      'tx-blob',
      'tx-print',
      'tag-write',
      'script-call',
    ]
    for (const kind of allKinds) {
      const k = effectScopeKey(kind, { stackId: 'recv', branchPlant: '00030' }, 'seg.1', 'seg|2')
      expect(k.startsWith(EFFECT_SCOPE_KEY_PREFIX)).toBe(true)
      const parsed = parseEffectScopeKey(k)
      expect(parsed).toEqual({
        version: 'v2',
        kind,
        stackId: 'recv',
        branchPlant: '00030',
        segments: ['seg.1', 'seg|2'],
      })
      expect(matchEffectScopeKey(k, kind, { stackId: 'recv', branchPlant: '00030' }, 2)).toEqual([
        'seg.1',
        'seg|2',
      ])
    }

    // Cross-spec prefix isolation: `recv` vs `recv.v2` vs `recv|v2` and `*NONE` vs `00030`.
    const recvPrefix = effectScopePrefix('tx-run', 'recv')
    expect(recvPrefix).toBe('v2|tx-run|recv|*NONE|')
    const recvV2Key = effectScopeKey('tx-run', 'recv.v2', 'run.1')
    const recvPipeKey = effectScopeKey('tx-run', 'recv|v2', 'run.1')
    const recvBranchKey = effectScopeKey('tx-run', { stackId: 'recv', branchPlant: '00030' }, 'r1')
    expect(recvV2Key.startsWith(recvPrefix)).toBe(false)
    expect(recvPipeKey.startsWith(recvPrefix)).toBe(false)
    expect(recvBranchKey.startsWith(recvPrefix)).toBe(false)
    expect(matchEffectScopeKey(recvV2Key, 'tx-run', 'recv')).toBeUndefined()
    expect(matchEffectScopeKey(recvV2Key, 'tx-step', 'recv.v2')).toBeUndefined()
    expect(matchEffectScopeKey(recvBranchKey, 'tx-run', 'recv')).toBeUndefined()
    expect(matchEffectScopeKey(recvV2Key, 'tx-run', 'recv.v2', 2)).toBeUndefined()
    expect(matchEffectScopeKey(recvV2Key, 'tx-run', 'recv.v2')).toEqual(['run.1'])
    expect(matchEffectScopeKey('not-a-v2-key', 'tx-run', 'recv')).toBeUndefined()

    // resolveEffectScope / sameEffectScope edge cases.
    expect(resolveEffectScope('  po-recv  ')).toEqual({
      stackId: 'po-recv',
      branchPlant: UNSPECIFIED_BRANCH_PLANT,
    })
    expect(resolveEffectScope({ stackId: ' po-recv ', branchPlant: '  ' })).toEqual({
      stackId: 'po-recv',
      branchPlant: UNSPECIFIED_BRANCH_PLANT,
    })
    expect(sameEffectScope(undefined, undefined)).toBe(true)
    expect(sameEffectScope(undefined, 'recv')).toBe(false)
    expect(sameEffectScope('recv', undefined)).toBe(false)
    expect(sameEffectScope('recv', { stackId: 'recv' })).toBe(true)
    expect(sameEffectScope('recv', { stackId: 'recv', branchPlant: '00030' })).toBe(false)
    expect(sameEffectScope('recv', 'recv.v2')).toBe(false)
    // Validation & malformed key rejection (including ill-formed UTF-16 surrogates).
    expect(() => effectScopeKey('tx-run', '')).toThrow(/stackId/)
    expect(() => effectScopeKey('tx-run', '   ')).toThrow(/stackId/)
    expect(() => effectScopeKey('tx-run', 'bad\uD800stack')).toThrow(/stackId/)
    expect(() => effectScopeKey('tx-run', { stackId: 'recv', branchPlant: '00\uD80030' })).toThrow(
      /branchPlant/,
    )
    expect(() => effectScopeKey('tx-run', 'recv', '   ')).toThrow(/segments/)
    expect(() => effectScopeKey('tx-run', 'recv', 'seg\uDFFF1')).toThrow(/segments/)
    expect(parseEffectScopeKey('v1|tx-run|recv|*NONE')).toBeUndefined()
    expect(parseEffectScopeKey('v2')).toBeUndefined()
    expect(parseEffectScopeKey('v2|unknown-kind|recv|*NONE')).toBeUndefined()
    expect(parseEffectScopeKey('v2|tx-run|recv')).toBeUndefined()
    expect(parseEffectScopeKey('v2|tx-run||*NONE')).toBeUndefined()
    expect(parseEffectScopeKey('v2|tx-run|recv|')).toBeUndefined()
    expect(parseEffectScopeKey('v2|tx-run|recv|*NONE|')).toBeUndefined()
    expect(parseEffectScopeKey('v2|tx-run|%E0%A4%A|*NONE')).toBeUndefined()
    expect(parseEffectScopeKey('v2|tx-run|recv|%E0%A4%A')).toBeUndefined()
    expect(parseEffectScopeKey('v2|tx-run|recv|*NONE|%E0%A4%A')).toBeUndefined()

    // Property-based injectivity & exact round-trip across arbitrary non-blank well-formed Unicode strings.
    const nonBlank = fc
      .string({ minLength: 1, maxLength: 20 })
      .filter((s) => s.trim() !== '' && s.isWellFormed())
    await fc.assert(
      fc.property(
        fc.constantFrom<EffectScopeKind>(...allKinds),
        nonBlank,
        fc.option(nonBlank, { nil: undefined }),
        fc.array(nonBlank, { minLength: 0, maxLength: 3 }),
        (kind, stackId, branchPlant, segments) => {
          const scope = branchPlant !== undefined ? { stackId, branchPlant } : { stackId }
          const encoded = effectScopeKey(kind, scope, ...segments)
          const parsed = parseEffectScopeKey(encoded)
          expect(parsed).toBeDefined()
          expect(parsed?.kind).toBe(kind)
          expect(parsed?.stackId).toBe(stackId.trim())
          expect(parsed?.branchPlant).toBe(branchPlant?.trim() || UNSPECIFIED_BRANCH_PLANT)
          expect(parsed?.segments).toEqual(segments.map((s) => s.trim()))
        },
      ),
      { numRuns: 100 },
    )
  })
})
