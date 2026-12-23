import { readdirSync, readFileSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'

import { CheckpointWriteError } from '@tamesystems/durable-effects'
import type { EnterpriseOne } from '@tamesystems/rondo-host'
import { createFakeOrchestrationClient } from '@tamesystems/rondo-host/testing'
import { describe, expect, it } from 'vite-plus/test'

import { resolveBlobStore, type StackBlobStore } from './blob-store.ts'
import * as bulkRecoveryModule from './bulk-recovery.ts'
import {
  holdStackBulkLock,
  inspectMutationCheckpointSync,
  readBulkLedger,
  readBulkLedgerAsync,
  readMutationCheckpoint,
  readMutationCheckpointAsync,
  readWhileBulkIdle,
  resolveBulkLedgerAsync,
  resolveMutationCheckpointAsync,
  type BulkLedgerRecord,
  type MutationCheckpoint,
  type ResolveBulkLedgerOptions,
  type ResolveMutationCheckpointOptions,
  type StackRuntimeEnv,
} from './bulk-recovery.ts'
import * as coreBarrel from './core.ts'
import { clearStackDraftAsync, readStackDraftAsync, writeStackDraftAsync } from './draft-store.ts'
import * as indexBarrel from './index.ts'
import { finalizeCompletedRunAsync, recoverProjectedRunsAsync } from './run-store.ts'
import { runStackSmokeChecklist } from './smoke-checklist.ts'
import type { StackSpec } from './spec.ts'
import * as testingBarrel from './testing.ts'

const REPO_ROOT = resolve(import.meta.dirname, '../../..')

function collectSourceFiles(dir: string): string[] {
  const entries = readdirSync(dir, { withFileTypes: true })
  const out: string[] = []
  for (const entry of entries) {
    if (entry.name === 'node_modules' || entry.name === 'dist') {
      continue
    }
    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      out.push(...collectSourceFiles(full))
    } else if (/\.(?:ts|tsx|mts|cts)$/.test(entry.name)) {
      out.push(full)
    }
  }
  return out
}

function isTestOrHarnessFile(relPath: string): boolean {
  return (
    /(?:\.(?:test|spec|test-support)|\/testing)\.[cm]?tsx?$/.test(relPath) ||
    relPath.includes('/__tests__/') ||
    relPath.startsWith('packages/e2e-world/') ||
    relPath.startsWith('packages/rondo-contracts/')
  )
}

function createNoStorageEnv(): StackRuntimeEnv {
  return {
    ownerId: 'r8-p1-no-storage',
    now: () => 1_700_000_000_000,
    locks: () => undefined,
    storage: () => undefined,
    journalStore: testingBarrel.createMemoryJournalStore(),
    mutationDurability: 'strict',
    effectMode: 'live',
    setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
    clearTimeout: (handle) => globalThis.clearTimeout(handle),
  }
}

describe('R8 P1 / R10.3: rondo-stacks testing barrel and fail-closed ports', () => {
  it('AT1: excludes createMemoryBlobStore and createMemoryCasKv from production barrels and exports memory helpers from /testing', async () => {
    expect(Reflect.get(coreBarrel, 'createMemoryBlobStore')).toBeUndefined()
    expect(Reflect.get(indexBarrel, 'createMemoryBlobStore')).toBeUndefined()
    expect(Reflect.get(coreBarrel, 'createMemoryCasKv')).toBeUndefined()
    expect(Reflect.get(indexBarrel, 'createMemoryCasKv')).toBeUndefined()
    expect(Reflect.get(coreBarrel, 'createMemoryStackRuntimeEnv')).toBeUndefined()
    expect(Reflect.get(indexBarrel, 'createMemoryStackRuntimeEnv')).toBeUndefined()
    expect(Reflect.get(bulkRecoveryModule, 'createMemoryStackRuntimeEnv')).toBeUndefined()

    const createMemoryBlobStoreFn = Reflect.get(testingBarrel, 'createMemoryBlobStore') as
      | (() => StackBlobStore)
      | undefined
    const createMemoryStackRuntimeEnvFn = Reflect.get(
      testingBarrel,
      'createMemoryStackRuntimeEnv',
    ) as
      | ((
          ownerId: string | undefined,
          options: { readonly effectMode: StackRuntimeEnv['effectMode'] },
        ) => StackRuntimeEnv)
      | undefined

    expect(typeof createMemoryBlobStoreFn).toBe('function')
    expect(typeof createMemoryStackRuntimeEnvFn).toBe('function')

    const blobStore = createMemoryBlobStoreFn!()
    const owner = { runId: 'run-1', stepId: 'step-1', attachmentIndex: 0 }
    const blobId = await blobStore.put(
      { fileName: 'proof.jpg', mimeType: 'image/jpeg', bytes: new Uint8Array([9, 8, 7]) },
      owner,
    )
    const loaded = await blobStore.get(blobId)
    expect(loaded?.fileName).toBe('proof.jpg')
    expect(loaded?.bytes).toEqual(new Uint8Array([9, 8, 7]))
    await blobStore.release(blobId, owner)
    expect(await blobStore.get(blobId)).toBeUndefined()

    const env = createMemoryStackRuntimeEnvFn!('at1-owner', { effectMode: 'live' })
    expect(env.ownerId).toBe('at1-owner')
    expect(env.effectMode).toBe('live')
    expect(env.mutationDurability).toBe('accept-best-effort')
    const storage = env.storage()
    expect(storage).toBeDefined()
    await storage!.setItem('k1', 'v1')
    expect(await storage!.getItem('k1')).toBe('v1')
    await storage!.removeItem('k1')
    expect(await storage!.getItem('k1')).toBeNull()
  })

  it('AT2: resolveBlobStore fails closed with CheckpointWriteError when neither blobStore nor storage exists, while zero-blob recovery/finalization succeeds', async () => {
    const env = createNoStorageEnv()
    const blobStore = resolveBlobStore(env)

    await expect(
      blobStore.put({
        fileName: 'photo.jpg',
        mimeType: 'image/jpeg',
        bytes: new Uint8Array([1, 2, 3]),
      }),
    ).rejects.toBeInstanceOf(CheckpointWriteError)
    await expect(blobStore.get('blob_missing')).rejects.toBeInstanceOf(CheckpointWriteError)
    await expect(
      blobStore.release('blob_missing', { runId: 'run-1', stepId: 'step-1', attachmentIndex: 0 }),
    ).rejects.toBeInstanceOf(CheckpointWriteError)
    await expect(blobStore.remove('blob_missing')).rejects.toBeInstanceOf(CheckpointWriteError)

    await expect(recoverProjectedRunsAsync('no-blob-stack', env)).resolves.toEqual([])
    const finalized = await finalizeCompletedRunAsync('no-blob-stack', 'missing-run', env)
    expect('alreadyFinalized' in finalized && finalized.alreadyFinalized).toBe(true)
  })

  it('AT3: bulk-recovery and draft-store functions require explicit StackRuntimeEnv with no DEFAULT_ENV or defaultStackRuntimeEnv fallback', async () => {
    const missingEnv = undefined as unknown as StackRuntimeEnv

    await expect(holdStackBulkLock('at3-stack', async () => 'ok', missingEnv)).rejects.toThrow(
      TypeError,
    )
    await expect(readWhileBulkIdle('at3-stack', () => 'ok', missingEnv)).rejects.toThrow(TypeError)
    expect(() => readBulkLedger('at3-stack', missingEnv)).toThrow(TypeError)
    await expect(readBulkLedgerAsync('at3-stack', missingEnv)).rejects.toThrow(TypeError)
    expect(() => inspectMutationCheckpointSync('at3-stack', missingEnv)).toThrow(TypeError)
    expect(() => readMutationCheckpoint('at3-stack', missingEnv)).toThrow(TypeError)
    await expect(readMutationCheckpointAsync('at3-stack', missingEnv)).rejects.toThrow(TypeError)

    const ledger: BulkLedgerRecord = {
      ownerId: 'tab-1',
      scopeKey: 'e1-stacks:v1:bulk-ledger:at3-stack',
      attemptId: 'att-1',
      revision: 'rev-1',
      specId: 'at3-stack',
      label: 'Release',
      total: 1,
      completed: 0,
      succeeded: 0,
      failed: 0,
      status: 'uncertain',
      message: 'Unconfirmed',
      updatedAt: 1_700_000_000_000,
    }
    await expect(
      resolveBulkLedgerAsync({
        ledger,
        verdict: 'absent',
      } as unknown as ResolveBulkLedgerOptions),
    ).rejects.toThrow(TypeError)

    const checkpoint: MutationCheckpoint = {
      specId: 'at3-stack',
      scopeKey: 'e1-stacks:v1:mutation-checkpoint:at3-stack',
      attemptId: 'att-1',
      revision: 'rev-1',
      bindingKey: 'save',
      orchestration: 'ORCH_SAVE',
      label: 'Save',
      inputsSummary: 'id=1',
      status: 'uncertain',
      message: 'Unconfirmed',
      updatedAt: 1_700_000_000_000,
    }
    await expect(
      resolveMutationCheckpointAsync({
        checkpoint,
        verdict: 'absent',
      } as unknown as ResolveMutationCheckpointOptions),
    ).rejects.toThrow(TypeError)

    await expect(readStackDraftAsync('scope:at3', missingEnv)).rejects.toThrow(TypeError)
    await expect(
      writeStackDraftAsync({
        scopeKey: 'scope:at3',
        stackId: 'at3-stack',
        values: { a: 1 },
        expectedRevision: 0,
      } as unknown as Parameters<typeof writeStackDraftAsync>[0]),
    ).rejects.toThrow(TypeError)
    await expect(clearStackDraftAsync('scope:at3', missingEnv)).rejects.toThrow(TypeError)

    const explicitEnv = createNoStorageEnv()
    await expect(readStackDraftAsync('scope:at3', explicitEnv)).resolves.toEqual({ status: 'none' })
    await expect(holdStackBulkLock('at3-stack', async () => 'done', explicitEnv)).resolves.toEqual({
      kind: 'finished',
      value: 'done',
    })
  })

  it('AT4: runStackSmokeChecklist runs cleanly with a strict read-only env and zero production runtime files import or call createMemoryStackRuntimeEnv', async () => {
    const smokeSpec: StackSpec = {
      version: 1,
      meta: { id: 'r8-smoke-check', title: 'Smoke Check' },
      orchestrations: {
        listOrders: {
          name: 'ORCH_LIST_ORDERS',
          label: 'List Orders',
          mode: 'query',
          inputFormat: 'inputs',
        },
        releaseOrder: {
          name: 'ORCH_RELEASE_ORDER',
          label: 'Release Order',
          mode: 'mutation',
          inputFormat: 'inputs',
          confirmMessage: 'Release selected order?',
        },
      },
      initialState: { orders: [] },
      initialCard: 'main',
      cards: [
        {
          id: 'main',
          title: 'Orders',
          onEnter: [
            {
              type: 'callOrchestration',
              binding: 'listOrders',
              inputs: {},
              targetStateKey: 'orders',
            },
          ],
          blocks: [],
        },
      ],
    }
    const { client } = createFakeOrchestrationClient(() => ({ rows: [] }))
    const base: EnterpriseOne = {
      user: { userId: 'SMOKE_USER', environment: 'JDV920', role: '*ALL' },
      client,
    }

    const report = await runStackSmokeChecklist(smokeSpec, base)
    expect(report.failed).toBe(0)
    expect(report.checks.map((c) => c.id)).toEqual([
      'preflight',
      'mutations',
      'empty',
      'error',
      'timeout',
    ])
    expect(report.checks.every((c) => c.status === 'pass')).toBe(true)

    const offenders: string[] = []
    for (const root of ['apps', 'packages']) {
      for (const file of collectSourceFiles(join(REPO_ROOT, root))) {
        const rel = relative(REPO_ROOT, file).replaceAll('\\', '/')
        if (isTestOrHarnessFile(rel)) {
          continue
        }
        const source = readFileSync(file, 'utf8')
        const importsMemoryEnv =
          /\bimport\s+\{[^}]*\bcreateMemoryStackRuntimeEnv\b[^}]*\}\s+from\b/.test(source)
        const callsMemoryEnv = /(?<!\bfunction\s)\bcreateMemoryStackRuntimeEnv\s*\(/.test(source)
        if (importsMemoryEnv || callsMemoryEnv) {
          offenders.push(rel)
        }
      }
    }
    expect(offenders).toEqual([])

    const contractsLiveSource = readFileSync(
      join(REPO_ROOT, 'packages/rondo-contracts/src/live.ts'),
      'utf8',
    )
    expect(contractsLiveSource).toContain("from '@tamesystems/rondo-stacks/testing'")
    expect(contractsLiveSource).not.toMatch(
      /import\s*\{[^}]*\bcreateMemoryStackRuntimeEnv\b[^}]*\}\s*from\s*'@tamesystems\/rondo-stacks\/core'/,
    )
  })
})
