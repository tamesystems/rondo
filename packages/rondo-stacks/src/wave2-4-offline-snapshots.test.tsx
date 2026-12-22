// @vitest-environment happy-dom
import { createRoot } from 'remix/component'
import type { EnterpriseOne } from '@tamesystems/rondo-host'
import { describe, expect, it } from 'vite-plus/test'

import { type StackRuntimeEnv } from './bulk-recovery.ts'
import { lintStackSpec } from './lint.ts'
import { buildReadSnapshotStorageKey, readOfflineSnapshotAsync } from './read-snapshot-store.ts'
import { resolveStackScope } from './scope-key.ts'
import type { StackSpec } from './spec.ts'
import { StackSession } from './stack-session.ts'
import { StackRenderer } from './StackRenderer.tsx'
import { createMemoryStackRuntimeEnv } from './testing.ts'

// Happy-DOM's CSS parser rejects CSS `@layer` rules emitted by Remix 3 style mixins.
const originalInsertRule = Reflect.get(CSSStyleSheet.prototype, 'insertRule') as (
  rule: string,
  index?: number,
) => number
CSSStyleSheet.prototype.insertRule = function safeInsertRule(rule: string, index?: number) {
  try {
    return originalInsertRule.call(this, rule, index)
  } catch {
    return 0
  }
}

function makeSnapshotSpec(): StackSpec {
  return {
    version: 1,
    meta: {
      id: 'wave2-4-cycle-count',
      title: 'Cycle Count Snapshot',
      draft: { keys: ['staged'], scopeKey: { $state: 'cycleId' } },
    },
    orchestrations: {
      loadItems: {
        name: 'ORCH_LOAD_CYCLE',
        label: 'Load Cycle Items',
        mode: 'query',
        inputFormat: 'inputs',
        resultPath: 'rows',
        cacheOffline: { ttlSeconds: 60 },
      },
      postCount: {
        name: 'ORCH_POST_COUNT',
        label: 'Post Cycle Count',
        mode: 'mutation',
        inputFormat: 'inputs',
      },
    },
    resources: {
      cycleItems: {
        binding: 'loadItems',
        params: { cycleId: { $state: 'cycleId' } },
        targetStateKey: 'openLines',
        cacheOffline: { ttlSeconds: 60 },
      },
    },
    transactions: {
      safeCommit: {
        label: 'Safe Cycle Commit',
        steps: [
          {
            id: 'verifyFresh',
            label: 'Check Live Cycle',
            kind: 'freshness',
            binding: 'loadItems',
            inputs: { cycleId: { $state: 'cycleId' } },
            stagedRowsPath: 'openLines',
            keys: ['item'],
            expect: [{ field: 'onHand', mode: 'eq' }],
          },
          {
            id: 'commit',
            label: 'Post Count',
            kind: 'orchestration',
            binding: 'postCount',
            inputs: { cycleId: { $state: 'cycleId' } },
          },
        ],
      },
    },
    initialState: {
      cycleId: 'CYC-01',
      openLines: [],
      staged: [],
    },
    initialCard: 'main',
    cards: [{ id: 'main', title: 'Main', blocks: [] }],
  }
}

describe('Wave 2.4: Scoped offline read snapshots (cacheOffline) & live freshness guardrail', () => {
  it('isolates snapshots by (env, user, branchPlant, stackId, docScope, binding, resolvedInputs) and skips truncated replies', async () => {
    const scopeA = resolveStackScope({
      environment: 'JDV920',
      userId: 'OP1',
      branchPlant: '00030',
      stackId: 'wave2-4-cycle-count',
      docScope: 'CYC-01',
    })
    const scopeB = resolveStackScope({
      environment: 'JDV920',
      userId: 'OP1',
      branchPlant: '00040',
      stackId: 'wave2-4-cycle-count',
      docScope: 'CYC-01',
    })
    const keyA1 = buildReadSnapshotStorageKey(scopeA, 'loadItems', { b: '2', a: '1' })
    const keyA2 = buildReadSnapshotStorageKey(scopeA, 'loadItems', { a: '1', b: '2' })
    const keyB = buildReadSnapshotStorageKey(scopeB, 'loadItems', { a: '1', b: '2' })
    expect(keyA1).toBe(keyA2)
    expect(keyA1).not.toBe(keyB)

    // Truncated replies (`moreRecords: true`) must never be written to the offline snapshot cache.
    const env = createMemoryStackRuntimeEnv('trunc-test', { effectMode: 'live' })
    const spec = makeSnapshotSpec()
    const e1: EnterpriseOne = {
      user: { userId: 'OP1', environment: 'JDV920' },
      client: {
        async invoke() {
          return { moreRecords: true, rows: [{ item: '00240118', onHand: 10 }] }
        },
      },
    }
    const session = new StackSession(() => {}, env)
    session.setBranchPlant('00030')
    session.sync(spec, e1)
    session.startCurrentCard()
    await new Promise((r) => setTimeout(r, 20))

    const expectedKey = buildReadSnapshotStorageKey(scopeA, 'loadItems', { cycleId: 'CYC-01' })
    expect(await readOfflineSnapshotAsync(expectedKey, env)).toBeUndefined()
  })

  it('falls back to cached snapshot offline, blocks unguarded mutations, and allows posting after live freshness check', async () => {
    let nowMs = 1_700_000_000_000
    let online = true
    let postCalls = 0

    const baseEnv = createMemoryStackRuntimeEnv('offline-snap', { effectMode: 'live' })
    const env: StackRuntimeEnv = { ...baseEnv, now: () => nowMs }
    const spec = makeSnapshotSpec()

    const e1: EnterpriseOne = {
      user: { userId: 'OP1', environment: 'JDV920' },
      client: {
        async invoke(name) {
          if (!online) {
            throw new Error('Network unreachable')
          }
          if (name === 'ORCH_LOAD_CYCLE') {
            return { rows: [{ item: '00240118', onHand: 12 }] }
          }
          postCalls += 1
          return { jde__status: 'SUCCESS' }
        },
      },
    }

    // 1. Online session loads live rows and caches them under branchPlant '00030'.
    const onlineSession = new StackSession(() => {}, env)
    onlineSession.setBranchPlant('00030')
    onlineSession.sync(spec, e1)
    onlineSession.startCurrentCard()
    await new Promise((r) => setTimeout(r, 20))
    expect(onlineSession.snapshot.state['openLines']).toEqual([{ item: '00240118', onHand: 12 }])
    expect(onlineSession.snapshot.offlineSnapshotNeedsFreshness).toBe(false)

    // 2. Network drops; clock advances past ttlSeconds (60s -> stale) and a fresh session opens.
    online = false
    nowMs += 120_000
    const offlineSession = new StackSession(() => {}, env)
    offlineSession.setBranchPlant('00030')
    offlineSession.sync(spec, e1)
    offlineSession.startCurrentCard()
    await new Promise((r) => setTimeout(r, 20))

    expect(offlineSession.snapshot.state['openLines']).toEqual([{ item: '00240118', onHand: 12 }])
    expect(offlineSession.snapshot.offlineSnapshotNeedsFreshness).toBe(true)
    expect(offlineSession.snapshot.activeSnapshots[0]?.fromOfflineCache).toBe(true)
    expect(offlineSession.snapshot.activeSnapshots[0]?.stale).toBe(true)

    // 3. Hard guardrail: direct mutation is blocked BEFORE sending while offline snapshot is active!
    const blockedOutcome = await offlineSession.runActions([
      { type: 'callOrchestration', binding: 'postCount', inputs: { cycleId: 'CYC-01' } },
    ])
    expect(blockedOutcome).toBe('halted')
    expect(postCalls).toBe(0)
    expect(offlineSession.snapshot.notice?.headline).toContain('offline snapshot')

    // 4. Network returns; transaction starting with live `freshness` step verifies data and posts!
    online = true
    const txRun = await offlineSession.runTransaction('safeCommit')
    expect(txRun?.status).toBe('completed')
    expect(postCalls).toBe(1)
    expect(offlineSession.snapshot.offlineSnapshotNeedsFreshness).toBe(false)

    // 5. Seed default branch scope online, then mount web StackRenderer offline to verify the mandatory "as of" banner.
    online = true
    const seedDefault = new StackSession(() => {}, env)
    seedDefault.sync(spec, e1)
    seedDefault.startCurrentCard()
    await new Promise((r) => setTimeout(r, 20))

    online = false
    const container = document.createElement('div')
    document.body.appendChild(container)
    const root = createRoot(container)
    root.render(<StackRenderer effectMode="live" spec={spec} enterpriseOne={e1} runtimeEnv={env} />)
    await new Promise((r) => setTimeout(r, 30))
    expect(container.textContent).toContain('as of ')
    expect(container.textContent).toContain('Refresh live data')
    root.dispose()
    container.remove()
  })

  it('lints cacheOffline on mutation bindings as an error', () => {
    const badSpec: StackSpec = {
      version: 1,
      meta: { id: 'bad-cache', title: 'Bad Cache' },
      orchestrations: {
        writeOp: {
          name: 'ORCH_WRITE',
          label: 'Write',
          mode: 'mutation',
          inputFormat: 'inputs',
          cacheOffline: { ttlSeconds: 60 },
        } as unknown as StackSpec['orchestrations'][string],
      },
      initialState: {},
      initialCard: 'main',
      cards: [{ id: 'main', title: 'Main', blocks: [] }],
    }
    const findings = lintStackSpec(badSpec)
    expect(findings.some((f) => f.code === 'CACHE_OFFLINE_ON_MUTATION')).toBe(true)
  })
})
