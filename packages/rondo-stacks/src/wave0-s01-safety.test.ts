import { describe, expect, it } from 'vite-plus/test'

import type { EnterpriseOne } from '@tamesystems/rondo-host'
import { createFakeOrchestrationClient } from '@tamesystems/rondo-host/testing'

import {
  buildStackScopeKey,
  createMemoryStackRuntimeEnv,
  hasVerifiedBranchPlant,
  inspectJournalRunsAsync,
  JournalCorruptionError,
  matchesStackScope,
  readJournalRunsAsync,
  resolveStackScope,
  StackSession,
  UNSPECIFIED_BRANCH_PLANT,
  upsertJournalRunAsync,
  writeJournalRunsAsync,
  type JournalRunRecord,
  type StackSpec,
} from './core.ts'

function makeRun(
  runId: string,
  status: JournalRunRecord['status'],
  specId = 'stack-s01',
): JournalRunRecord {
  return {
    runId,
    specId,
    transactionId: 'tx1',
    label: `Run ${runId}`,
    status,
    currentStepIndex: 0,
    steps: [
      {
        stepId: 'step1',
        label: 'Step 1',
        kind: 'orchestration',
        status: status === 'paused_unconfirmed' ? 'unconfirmed' : 'pending',
        attempts: 1,
        updatedAt: 1000,
      },
    ],
    stepOutputs: {},
    blobRefs: [],
    createdAt: 1000,
    updatedAt: 1000,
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
  })

  it('quarantines corrupt journal JSON, refuses to overwrite it, and blocks StackSession writes', async () => {
    const env = createMemoryStackRuntimeEnv('owner-1')
    const storage = env.storage()!
    const rawCorrupt = '{broken-json'
    await storage.setItem('e1-stacks.mutation-journal.stack-s01', rawCorrupt)

    const inspected = await inspectJournalRunsAsync('stack-s01', env)
    expect(inspected.status).toBe('corrupt')
    if (inspected.status === 'corrupt') {
      expect(await storage.getItem(inspected.quarantineKey)).toBe(rawCorrupt)
    }

    await expect(readJournalRunsAsync('stack-s01', env)).rejects.toThrow(JournalCorruptionError)
    await expect(writeJournalRunsAsync('stack-s01', [], env)).rejects.toThrow(
      JournalCorruptionError,
    )
    // Original corrupt key must remain intact (never silently overwritten).
    expect(await storage.getItem('e1-stacks.mutation-journal.stack-s01')).toBe(rawCorrupt)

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
    expect(session.snapshot.notice?.headline).toContain('corrupt')
  })

  it('treats arrays with malformed entries as corrupt rather than silently dropping them', async () => {
    const env = createMemoryStackRuntimeEnv('owner-2')
    const storage = env.storage()!
    await storage.setItem(
      'e1-stacks.mutation-journal.stack-s01',
      JSON.stringify([makeRun('r1', 'paused_unconfirmed'), { bad: true }]),
    )
    const inspected = await inspectJournalRunsAsync('stack-s01', env)
    expect(inspected.status).toBe('corrupt')
  })

  it('never evicts unsettled runs when journal exceeds MAX_JOURNAL_RUNS and serializes concurrent upserts', async () => {
    const env = createMemoryStackRuntimeEnv('owner-3')
    const runs: JournalRunRecord[] = [makeRun('unconfirmed-first', 'paused_unconfirmed')]
    for (let i = 0; i < 60; i += 1) {
      runs.push(makeRun(`queued-${i}`, 'queued'))
    }
    await writeJournalRunsAsync('stack-s01', runs, env)
    const stored = await readJournalRunsAsync('stack-s01', env)
    expect(stored.some((r) => r.runId === 'unconfirmed-first')).toBe(true)
    expect(stored.length).toBeLessThanOrEqual(50)

    const env2 = createMemoryStackRuntimeEnv('owner-4')
    await Promise.all([
      upsertJournalRunAsync(makeRun('c1', 'queued', 'stack-c'), env2),
      upsertJournalRunAsync(makeRun('c2', 'queued', 'stack-c'), env2),
      upsertJournalRunAsync(makeRun('c3', 'queued', 'stack-c'), env2),
    ])
    const concurrentStored = await readJournalRunsAsync('stack-c', env2)
    expect(concurrentStored.map((r) => r.runId).sort()).toEqual(['c1', 'c2', 'c3'])
  })
})
