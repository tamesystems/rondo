import { existsSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  AttemptConflictError,
  JOURNAL_RECORD_VERSION,
  runDurableEffect,
} from '@tamesystems/durable-effects'
import { createMemoryJournalStore } from '@tamesystems/durable-effects/testing'
import { OutcomeUnknownError, type EnterpriseOne } from '@tamesystems/rondo-host'
import { afterEach, describe, expect, it, vi } from 'vite-plus/test'

import {
  createStackMutationJournalStore,
  mutationCheckpointScopeKey,
  mutationCheckpointTokenOf,
  readMutationCheckpointAsync,
  StackSession,
  type StackRuntimeEnv,
  type StackSpec,
  type StackStorage,
} from './core.ts'

const tempDirs: string[] = []

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    rmSync(dir, { recursive: true, force: true })
  }
})

/** Disk-backed `StackStorage` proving real persisted v0.1.0 checkpoint files upgrade cleanly. */
function createDiskStorage(): { readonly dir: string; readonly storage: StackStorage } {
  const dir = mkdtempSync(join(tmpdir(), 'rondo-wave3-checkpoint-'))
  tempDirs.push(dir)
  const fileFor = (key: string) => join(dir, `${encodeURIComponent(key)}.json`)
  const storage: StackStorage = {
    getItem(key) {
      const target = fileFor(key)
      return existsSync(target) ? readFileSync(target, 'utf8') : null
    },
    setItem(key, value) {
      writeFileSync(fileFor(key), value, 'utf8')
    },
    removeItem(key) {
      const target = fileFor(key)
      if (existsSync(target)) {
        unlinkSync(target)
      }
    },
  }
  return { dir, storage }
}

function makeEnv(
  storage: StackStorage,
  journalStore?: StackRuntimeEnv['journalStore'],
): StackRuntimeEnv {
  return {
    ownerId: 'wave3-frame',
    now: () => 1_750_000_000_000,
    locks: () => undefined,
    storage: () => storage,
    setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
    clearTimeout: (handle) => globalThis.clearTimeout(handle),
    ...(journalStore !== undefined
      ? { journalStore }
      : { mutationDurability: 'accept-best-effort' as const }),
  }
}

const MUTATION_SPEC: StackSpec = {
  version: 1,
  meta: { id: 'wave3-po-release', title: 'PO Release' },
  orchestrations: {
    releaseOrder: {
      name: 'ORCH_RELEASE_PO',
      label: 'Release Order',
      mode: 'mutation',
      inputFormat: 'inputs',
    },
  },
  initialState: { orderNo: '2041' },
  initialCard: 'main',
  cards: [
    {
      id: 'main',
      title: 'Release Order',
      blocks: [
        {
          kind: 'actions',
          id: 'acts',
          buttons: [
            {
              id: 'btn_release',
              label: 'Release Order',
              actions: [
                {
                  type: 'callOrchestration',
                  binding: 'releaseOrder',
                  inputs: { OrderNumber: { $state: 'orderNo' } },
                },
              ],
            },
          ],
        },
      ],
    },
  ],
}

describe('Wave 3 single-mutation JournalStore durability & v0.1.0 disk upgrade', () => {
  it('loads a persisted v0.1.0 checkpoint from disk, blocks duplicate mutations without auto-replay, and unlocks after reconcile', async () => {
    const { storage } = createDiskStorage()
    const key = mutationCheckpointScopeKey('wave3-po-release')

    // Exact v0.1.0 flat JSON payload written to disk before Wave 3.
    const v010Payload = JSON.stringify({
      specId: 'wave3-po-release',
      bindingKey: 'releaseOrder',
      orchestration: 'ORCH_RELEASE_PO',
      label: 'Release Order',
      inputsSummary: 'OrderNumber=2041',
      status: 'in-flight',
      message: 'Waiting for EnterpriseOne to confirm this update.',
      updatedAt: 1_749_999_000_000,
    })
    await storage.setItem(key, v010Payload)

    const invoke = vi.fn(async () => ({ jde__status: 'SUCCESS' }))
    const e1: EnterpriseOne = {
      user: { userId: 'JDE', environment: 'JDV920', userName: 'JDE' },
      client: { invoke },
    }
    const env = makeEnv(storage)
    const session = new StackSession(() => {}, env)
    session.sync(MUTATION_SPEC, e1)
    session.startCurrentCard()

    // Hydrates immediately as a blocking pending-reconcile checkpoint carrying its immutable claim token without auto-replaying.
    expect(session.snapshot.pendingReconcile).toMatchObject({
      specId: 'wave3-po-release',
      scopeKey: key,
      bindingKey: 'releaseOrder',
      orchestration: 'ORCH_RELEASE_PO',
      label: 'Release Order',
      inputsSummary: 'OrderNumber=2041',
      status: 'pending',
      message: 'Waiting for EnterpriseOne to confirm this update.',
      updatedAt: 1_749_999_000_000,
    })
    expect(session.snapshot.pendingReconcile?.attemptId).toMatch(/^legacy-v010-[0-9a-f]{8}$/)
    expect(session.snapshot.pendingReconcile?.revision).toBe(
      session.snapshot.pendingReconcile?.attemptId,
    )
    expect(session.snapshot.sessionPhase).toBe('reconciling')
    expect(invoke).not.toHaveBeenCalled()

    // Attempting a second mutation while the v0.1.0 checkpoint is pending MUST be blocked.
    await session.runActions([
      {
        type: 'callOrchestration',
        binding: 'releaseOrder',
        inputs: { OrderNumber: { $state: 'orderNo' } },
      },
    ])
    expect(invoke).not.toHaveBeenCalled()

    // Explicit operator acknowledgement clears disk storage via revision-checked resolution and unlocks mutations.
    const token = mutationCheckpointTokenOf(session.snapshot.pendingReconcile!)!
    expect(
      await session.acknowledgeReconcile({ verdict: 'manual-legacy-ack', expectedToken: token }),
    ).toBe(true)
    expect(session.snapshot.pendingReconcile).toBeUndefined()
    expect(storage.getItem(key)).toBeNull()

    await session.runActions([
      {
        type: 'callOrchestration',
        binding: 'releaseOrder',
        inputs: { OrderNumber: { $state: 'orderNo' } },
      },
    ])
    expect(invoke).toHaveBeenCalledTimes(1)
  })

  it('persists new uncertain single-mutation checkpoints as v1 JournalRecord envelopes and quarantines corrupt records fail-closed', async () => {
    const { storage } = createDiskStorage()
    const key = mutationCheckpointScopeKey('wave3-po-release')
    const env = makeEnv(storage)

    const invoke = vi.fn(async () => {
      throw new OutcomeUnknownError('AIS proxy timed out after sending request')
    })
    const e1: EnterpriseOne = {
      user: { userId: 'JDE', environment: 'JDV920', userName: 'JDE' },
      client: { invoke },
    }
    const session = new StackSession(() => {}, env)
    session.sync(MUTATION_SPEC, e1)
    session.startCurrentCard()

    await session.runActions([
      {
        type: 'callOrchestration',
        binding: 'releaseOrder',
        inputs: { OrderNumber: { $state: 'orderNo' } },
      },
    ])

    const persistedRaw = await storage.getItem(key)
    expect(typeof persistedRaw).toBe('string')
    const persisted = JSON.parse(persistedRaw as string) as {
      schemaVersion: number
      status: string
      payload: { orchestration: string; bindingKey: string }
    }
    expect(persisted.schemaVersion).toBe(JOURNAL_RECORD_VERSION)
    expect(persisted.status).toBe('uncertain')
    expect(persisted.payload.orchestration).toBe('ORCH_RELEASE_PO')
    expect(persisted.payload.bindingKey).toBe('releaseOrder')

    // Corrupt JSON on disk must fail closed (quarantined -> blocking unknown checkpoint), never silently dropped.
    await storage.setItem(key, '{corrupt-json')
    const quarantined = await readMutationCheckpointAsync('wave3-po-release', env)
    expect(quarantined).toBeDefined()
    expect(quarantined?.status).toBe('quarantined')

    const store = createStackMutationJournalStore(env)
    const rawJournal = await store.read(key)
    expect(rawJournal?.status).toBe('quarantined')
    await expect(
      runDurableEffect({
        store,
        scopeKey: key,
        payload: { test: true },
        allowBestEffortMutations: true,
        dispatch: async () => ({ outcome: 'confirmed', output: 'ok' }),
      }),
    ).rejects.toBeInstanceOf(AttemptConflictError)
  })

  it('supports plugging a strict @tamesystems/durable-effects JournalStore directly on StackRuntimeEnv', async () => {
    const { storage } = createDiskStorage()
    const strictStore = createMemoryJournalStore({ durability: 'strict' })
    const env = makeEnv(storage, strictStore)

    const invoke = vi.fn(async () => {
      throw new OutcomeUnknownError('Connection dropped mid-post')
    })
    const e1: EnterpriseOne = {
      user: { userId: 'JDE', environment: 'JDV920', userName: 'JDE' },
      client: { invoke },
    }
    const session = new StackSession(() => {}, env)
    session.sync(MUTATION_SPEC, e1)
    session.startCurrentCard()

    await session.runActions([
      {
        type: 'callOrchestration',
        binding: 'releaseOrder',
        inputs: { OrderNumber: { $state: 'orderNo' } },
      },
    ])

    const strictRec = await strictStore.read(mutationCheckpointScopeKey('wave3-po-release'))
    expect(strictRec?.status).toBe('uncertain')
    expect(strictRec?.schemaVersion).toBe(JOURNAL_RECORD_VERSION)

    const recovered = await readMutationCheckpointAsync('wave3-po-release', env)
    expect(recovered?.status).toBe('uncertain')
    expect(recovered?.orchestration).toBe('ORCH_RELEASE_PO')
  })
})
