import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

import { describe, expect, it } from 'vite-plus/test'

import {
  ALL_REQUIRED_FAULT_PATHS,
  DurableProtocolTraceRecorder,
  verifyProtocolFacts,
  verifyProtocolTraces,
  type ProtocolBoundaryFact,
  type RecordedProtocolTrace,
} from '../../../scripts/protocol-conform.ts'
import {
  createExpoSqliteJournalStore,
  type ExpoSqlParam,
  type ExpoSqliteDatabaseLike,
  type ExpoSqliteTransactionLike,
} from './expo-sqlite.ts'
import {
  AttemptConflictError,
  CheckpointWriteError,
  attestAttempt,
  createKeyValueJournalStore,
  decodeJournalRecord,
  reconcileAttempt,
  runDurableEffect,
  type JournalDataStore,
  type JournalRecord,
  type JournalStore,
  type SettleRequest,
  type KeyValueLockManagerLike,
  type KeyValueStorageLike,
} from './index.ts'
import {
  createIndexedDbJournalStore,
  type IndexedDbDatabaseLike,
  type IndexedDbFactoryLike,
  type IndexedDbJournalStore,
  type IndexedDbObjectStoreLike,
  type IndexedDbOpenRequestLike,
  type IndexedDbRequestLike,
  type IndexedDbTransactionLike,
  type IndexedDbTransactionOptionsLike,
  type WebLockManagerLike,
} from './indexeddb.ts'
import { createNodeSqliteJournalStore } from './node-sqlite.ts'
import { createInProcessDispatchOwnership, dispatchOwnershipKey } from './ownership.ts'
import { createFaultyJournalStore, createMemoryJournalStore } from './testing.ts'
import { survivesEncoding } from './types.ts'

// Model-driven protocol trace-replay conformance tests for `@tamesystems/durable-effects`.
// Every scenario runs real `runDurableEffect` / `reconcileAttempt` / `attestAttempt` calls over
// `createTracingJournalStore` with an independent fake-remote commit ledger and backend-scoped
// ownership observations, replaying every recorded `stately.trace.v1` JSONL trace directly
// through `.agents/skills/stately/scripts/native-conform.mjs` against
// `docs/models/durable-effects-protocol.json` + `.rules.json`.

const SOURCE = 'packages/durable-effects/src/protocol-conformance.test.ts'

interface BackendFixture {
  readonly name: string
  readonly allowBestEffort?: boolean | undefined
  readonly createHandleA: () => JournalStore
  readonly createHandleB: () => JournalStore
  readonly observePersistedRecord: (
    scopeKey: string,
  ) => Promise<JournalRecord<unknown, unknown> | null>
  readonly simulateCrashA: () => void
  readonly reopenHandleB: () => JournalStore
  readonly seedCorrupt: (scopeKey: string, rawJson: string) => Promise<void> | void
  readonly cleanup: () => Promise<void> | void
}

function createFakeRemote(): {
  readonly markCommitted: (attemptId: string) => void
  readonly isCommitted: (attemptId: string) => boolean
} {
  const committed = new Set<string>()
  return {
    markCommitted: (attemptId) => {
      committed.add(attemptId)
    },
    isCommitted: (attemptId) => committed.has(attemptId),
  }
}

function createMemoryBackend(): BackendFixture {
  const mem = createMemoryJournalStore()
  const createReopened = (): JournalStore => {
    // Separate restarted worker realm sharing raw persisted bytes without the crashed process's in-memory ownership.
    const restarted = createMemoryJournalStore()
    return {
      durability: mem.durability,
      ownership: restarted.ownership,
      read<Payload = unknown, Output = unknown>(scopeKey: string) {
        const raw = mem.snapshotRaw(scopeKey)
        if (raw !== undefined) {
          restarted.seedRawRecord(scopeKey, raw)
        }
        return restarted.read<Payload, Output>(scopeKey)
      },
      list<Payload = unknown, Output = unknown>(prefix = '') {
        return mem.list<Payload, Output>(prefix)
      },
      async claim<Payload = unknown, Output = unknown>(req: Parameters<JournalStore['claim']>[0]) {
        const raw = mem.snapshotRaw(req.scopeKey)
        if (raw !== undefined) {
          restarted.seedRawRecord(req.scopeKey, raw)
        }
        const res = await restarted.claim<Payload, Output>(req as never)
        const nextRaw = restarted.snapshotRaw(req.scopeKey)
        if (nextRaw !== undefined) {
          mem.seedRawRecord(req.scopeKey, nextRaw)
        }
        return res
      },
      async settle<Payload = unknown, Output = unknown>(
        req: Parameters<JournalStore['settle']>[0],
      ) {
        const raw = mem.snapshotRaw(req.scopeKey)
        if (raw !== undefined) {
          restarted.seedRawRecord(req.scopeKey, raw)
        }
        const res = await restarted.settle<Payload, Output>(req as never)
        const nextRaw = restarted.snapshotRaw(req.scopeKey)
        if (nextRaw !== undefined) {
          mem.seedRawRecord(req.scopeKey, nextRaw)
        }
        return res
      },
      clear: async (scopeKey, expectedRevision, clearOptions) => {
        const raw = mem.snapshotRaw(scopeKey)
        if (raw !== undefined) {
          restarted.seedRawRecord(scopeKey, raw)
        }
        await restarted.clear(scopeKey, expectedRevision, clearOptions)
        await mem.clear(scopeKey, expectedRevision, clearOptions)
      },
    }
  }
  return {
    name: 'memory',
    createHandleA: () => mem,
    createHandleB: () => mem,
    observePersistedRecord: (scopeKey) => mem.read(scopeKey),
    simulateCrashA: () => undefined,
    reopenHandleB: createReopened,
    seedCorrupt: (scopeKey, rawJson) => {
      mem.seedRawRecord(scopeKey, rawJson)
    },
    cleanup: () => undefined,
  }
}

function createSqliteBackend(): BackendFixture {
  const dir = mkdtempSync(join(tmpdir(), 'durable-effects-conform-'))
  const dbPath = join(dir, 'journal.sqlite')
  const stores: ReturnType<typeof createNodeSqliteJournalStore>[] = []
  const open = () => {
    const s = createNodeSqliteJournalStore({ path: dbPath })
    stores.push(s)
    return s
  }
  const observer = open()
  return {
    name: 'node-sqlite',
    createHandleA: open,
    createHandleB: open,
    observePersistedRecord: (scopeKey) => observer.read(scopeKey),
    simulateCrashA: () => undefined,
    reopenHandleB: () => {
      // Simulate a restarted OS process opening the same SQLite DB file with fresh process ownership.
      const reopened = open()
      const restartedOwnership = createInProcessDispatchOwnership()
      return {
        durability: reopened.durability,
        ownership: restartedOwnership,
        read: (k) => reopened.read(k),
        list: (p) => reopened.list(p),
        claim: (r) => reopened.claim(r),
        settle: (r) => reopened.settle(r),
        clear: (k, rev, o) => reopened.clear(k, rev, o),
      }
    },
    seedCorrupt: async (scopeKey, rawJson) => {
      const s = open()
      await s.read(scopeKey)
      const rawDb = new DatabaseSync(dbPath)
      try {
        rawDb
          .prepare(
            'INSERT INTO "durable_effects_journal" (scope_key, record_json, updated_at_ms) VALUES (?, ?, ?) ON CONFLICT(scope_key) DO UPDATE SET record_json = excluded.record_json',
          )
          .run(scopeKey, rawJson, 1)
      } finally {
        rawDb.close()
      }
    },
    cleanup: async () => {
      await Promise.all(stores.map((s) => s.close()))
      rmSync(dir, { recursive: true, force: true })
    },
  }
}

function createCrossHandleKvLocksBackend(): BackendFixture {
  // Two completely separate KV store handles + separate storage wrappers sharing ONLY the
  // backing data Map and a shared fake LockManager (simulating two browser tabs / iframes).
  const backing = new Map<string, string>()
  const makeStorageView = (): KeyValueStorageLike => ({
    getItem: (key) => backing.get(key) ?? null,
    setItem: (key, value) => {
      backing.set(key, value)
    },
    removeItem: (key) => {
      backing.delete(key)
    },
  })

  const activeByName = new Map<string, string>()
  const chains = new Map<string, Promise<unknown>>()
  const makeOwnerLocks = (owner: string): KeyValueLockManagerLike => ({
    async request(name, options, callback) {
      if (options.ifAvailable === true && activeByName.has(name)) {
        return await callback(null)
      }
      const prev = chains.get(name) ?? Promise.resolve()
      const next = prev.then(async () => {
        activeByName.set(name, owner)
        try {
          return await callback({ name, owner })
        } finally {
          if (activeByName.get(name) === owner) {
            activeByName.delete(name)
          }
        }
      })
      const settled = next.then(
        () => undefined,
        () => undefined,
      )
      chains.set(name, settled)
      try {
        return await next
      } finally {
        if (chains.get(name) === settled) {
          chains.delete(name)
        }
      }
    },
  })

  const makeHandle = (owner: string): JournalStore =>
    createKeyValueJournalStore({
      storage: makeStorageView(),
      locks: makeOwnerLocks(owner),
      lockPrefix: 'proto.shared-kv.',
    })

  return {
    name: 'cross-handle-kv-locks',
    allowBestEffort: true,
    createHandleA: () => makeHandle('tab-A'),
    createHandleB: () => makeHandle('tab-B'),
    observePersistedRecord: async (scopeKey) => {
      const raw = backing.get(scopeKey) ?? null
      return raw === null ? null : decodeJournalRecord(scopeKey, raw)
    },
    simulateCrashA: () => {
      // Simulate browser releasing all Web Locks held by crashed tab A.
      for (const [name, holder] of activeByName.entries()) {
        if (holder === 'tab-A') {
          activeByName.delete(name)
          chains.delete(name)
        }
      }
    },
    reopenHandleB: () => makeHandle('tab-B-reopened'),
    seedCorrupt: (scopeKey, rawJson) => {
      backing.set(scopeKey, rawJson)
    },
    cleanup: () => undefined,
  }
}

function createIndexedDbBackend(): BackendFixture {
  const namespace = 'proto-conformance-idb'
  const scopedKey = (scopeKey: string): string =>
    `${namespace}/${scopeKey.replaceAll('%', '%25').replaceAll(':', '%3A')}`
  const records = new Map<string, unknown>()
  const stores = new Map<string, Map<string, unknown>>()
  const activeByName = new Map<string, string>()
  const chains = new Map<string, Promise<unknown>>()
  const opened: IndexedDbJournalStore[] = []

  const makeOwnerLocks = (owner: string): WebLockManagerLike => ({
    async request(name, options, callback) {
      if (options.ifAvailable === true && activeByName.has(name)) {
        return await callback(null)
      }
      const prev = chains.get(name) ?? Promise.resolve()
      const next = prev.then(async () => {
        activeByName.set(name, owner)
        try {
          return await callback({ name, owner })
        } finally {
          if (activeByName.get(name) === owner) {
            activeByName.delete(name)
          }
        }
      })
      const settled = next.then(
        () => undefined,
        () => undefined,
      )
      chains.set(name, settled)
      try {
        return await next
      } finally {
        if (chains.get(name) === settled) {
          chains.delete(name)
        }
      }
    },
  })

  const createObjectStoreView = (map: Map<string, unknown>): IndexedDbObjectStoreLike => ({
    get: (key) => ({ result: map.get(key), onsuccess: null, onerror: null }),
    put: (val, key) => {
      if (key !== undefined) {
        map.set(key, val)
      }
      return { result: key, onsuccess: null, onerror: null }
    },
    delete: (key) => {
      map.delete(key)
      return { result: undefined, onsuccess: null, onerror: null }
    },
  })

  const factory: IndexedDbFactoryLike = {
    open(_name: string, _version?: number): IndexedDbOpenRequestLike {
      const db: IndexedDbDatabaseLike = {
        objectStoreNames: {
          contains: (storeName) => stores.has(storeName),
        },
        createObjectStore(storeName: string): IndexedDbObjectStoreLike {
          if (!stores.has(storeName)) {
            stores.set(storeName, records)
          }
          return createObjectStoreView(stores.get(storeName)!)
        },
        transaction(
          storeNames: string | readonly string[],
          mode: 'readonly' | 'readwrite' = 'readonly',
          _options?: IndexedDbTransactionOptionsLike,
        ): IndexedDbTransactionLike {
          const targetName = Array.isArray(storeNames) ? storeNames[0] : storeNames
          const backing = stores.get(targetName) ?? records
          let aborted = false
          const staged = new Map(backing)
          let pendingReadOps = 0
          const finishReadOp = () => {
            pendingReadOps -= 1
            if (mode === 'readonly' && !aborted && pendingReadOps === 0) {
              queueMicrotask(() => {
                if (!aborted && pendingReadOps === 0) {
                  tx.oncomplete?.({})
                }
              })
            }
          }
          const tx: IndexedDbTransactionLike & { readonly durability: 'strict' } = {
            durability: 'strict',
            oncomplete: null,
            onerror: null,
            onabort: null,
            abort() {
              aborted = true
              queueMicrotask(() => {
                tx.onabort?.({})
              })
            },
            objectStore(): IndexedDbObjectStoreLike {
              return {
                get(key: string): IndexedDbRequestLike<unknown> {
                  pendingReadOps += 1
                  const req: IndexedDbRequestLike<unknown> = {
                    result: staged.get(key),
                    onsuccess: null,
                    onerror: null,
                  }
                  queueMicrotask(() => {
                    req.onsuccess?.({})
                    finishReadOp()
                  })
                  return req
                },
                getAllKeys(): IndexedDbRequestLike<readonly unknown[]> {
                  pendingReadOps += 1
                  const req: IndexedDbRequestLike<readonly unknown[]> = {
                    result: Array.from(staged.keys()),
                    onsuccess: null,
                    onerror: null,
                  }
                  queueMicrotask(() => {
                    req.onsuccess?.({})
                    finishReadOp()
                  })
                  return req
                },
                put(value: unknown, key?: string): IndexedDbRequestLike<unknown> {
                  const req: IndexedDbRequestLike<unknown> = {
                    result: key,
                    onsuccess: null,
                    onerror: null,
                  }
                  if (key !== undefined) {
                    staged.set(key, value)
                  }
                  queueMicrotask(() => {
                    req.onsuccess?.({})
                    if (!aborted) {
                      backing.clear()
                      for (const [k, v] of staged.entries()) {
                        backing.set(k, v)
                      }
                      tx.oncomplete?.({})
                    }
                  })
                  return req
                },
                delete(key: string): IndexedDbRequestLike<unknown> {
                  const req: IndexedDbRequestLike<unknown> = {
                    result: undefined,
                    onsuccess: null,
                    onerror: null,
                  }
                  staged.delete(key)
                  queueMicrotask(() => {
                    req.onsuccess?.({})
                    if (!aborted) {
                      backing.clear()
                      for (const [k, v] of staged.entries()) {
                        backing.set(k, v)
                      }
                      tx.oncomplete?.({})
                    }
                  })
                  return req
                },
              }
            },
          }
          return tx
        },
        close() {
          // No-op for in-memory fake IDB handle.
        },
      }
      const openReq: IndexedDbOpenRequestLike = {
        result: db,
        onsuccess: null,
        onerror: null,
        onupgradeneeded: null,
        onblocked: null,
      }
      queueMicrotask(() => {
        if (stores.size === 0) {
          openReq.onupgradeneeded?.({})
        }
        openReq.onsuccess?.({})
      })
      return openReq
    },
  }

  const makeHandle = (owner: string): IndexedDbJournalStore => {
    const store = createIndexedDbJournalStore({
      namespace,
      indexedDB: factory,
      locks: makeOwnerLocks(owner),
    })
    opened.push(store)
    return store
  }

  return {
    name: 'indexeddb',
    createHandleA: () => makeHandle('idb-tab-A'),
    createHandleB: () => makeHandle('idb-tab-B'),
    observePersistedRecord: async (scopeKey) => {
      const raw = records.get(scopedKey(scopeKey))
      if (typeof raw === 'string') {
        return decodeJournalRecord(scopeKey, raw)
      }
      if (
        typeof raw === 'object' &&
        raw !== null &&
        typeof (raw as { readonly value?: unknown }).value === 'string'
      ) {
        return decodeJournalRecord(scopeKey, (raw as { readonly value: string }).value)
      }
      return null
    },
    simulateCrashA: () => {
      for (const [name, holder] of activeByName.entries()) {
        if (holder === 'idb-tab-A') {
          activeByName.delete(name)
          chains.delete(name)
        }
      }
    },
    reopenHandleB: () => makeHandle('idb-tab-B-reopened'),
    seedCorrupt: (scopeKey, rawJson) => {
      records.set(scopedKey(scopeKey), rawJson)
    },
    cleanup: async () => {
      await Promise.all(opened.map((s) => s.close()))
    },
  }
}

function createExpoSqliteBackend(): BackendFixture {
  interface FakeRow {
    readonly record_json: string
    readonly updated_at_ms: number
    readonly write_seq?: number
  }
  const rows = new Map<string, FakeRow>()
  let lastWriteSeq = 0
  let txnChain: Promise<unknown> = Promise.resolve()

  const queryRows = (
    target: Map<string, FakeRow>,
    sql: string,
    params: readonly ExpoSqlParam[],
  ): readonly unknown[] => {
    if (sql === 'PRAGMA journal_mode') {
      return [{ journal_mode: 'wal' }]
    }
    if (sql === 'PRAGMA synchronous') {
      return [{ synchronous: 2 }]
    }
    if (sql.includes('pragma_table_info')) {
      return [{ n: 1 }]
    }
    if (sql.includes('RETURNING last_seq')) {
      lastWriteSeq += 1
      return [{ last_seq: lastWriteSeq }]
    }
    if (sql.includes('SELECT scope_key, record_json')) {
      const prefix = params.length > 0 ? String(params[0] ?? '') : ''
      return Array.from(target.entries())
        .filter(([k]) => k.startsWith(prefix))
        .sort(([a], [b]) => {
          if (a < b) {
            return -1
          }
          return a > b ? 1 : 0
        })
        .map(([scope_key, row]) => ({
          scope_key,
          record_json: row.record_json,
          updated_at_ms: row.updated_at_ms,
          write_seq: row.write_seq ?? 0,
        }))
    }
    if (sql.includes('SELECT record_json')) {
      const key = String(params[0] ?? '')
      const row = target.get(key)
      return row === undefined
        ? []
        : [
            {
              record_json: row.record_json,
              updated_at_ms: row.updated_at_ms,
              write_seq: row.write_seq ?? 0,
            },
          ]
    }
    return []
  }

  const toRow = (
    json: ExpoSqlParam | undefined,
    updatedAtMs: ExpoSqlParam | undefined,
    writeSeq: ExpoSqlParam | undefined,
  ): FakeRow => ({
    record_json: String(json ?? ''),
    updated_at_ms: Number(updatedAtMs ?? 0),
    write_seq: Number(writeSeq ?? 0),
  })

  const applySql = (
    target: Map<string, FakeRow>,
    sql: string,
    params: readonly ExpoSqlParam[],
  ): void => {
    if (sql.startsWith('INSERT INTO')) {
      target.set(String(params[0] ?? ''), toRow(params[1], params[2], params[3]))
    } else if (sql.startsWith('UPDATE')) {
      target.set(String(params[3] ?? ''), toRow(params[0], params[1], params[2]))
    } else if (sql.startsWith('DELETE FROM')) {
      target.delete(String(params[0] ?? ''))
    }
  }

  const createDbHandle = (): ExpoSqliteDatabaseLike => {
    let activeSnapshot: Map<string, FakeRow> | undefined
    const makeExecutor = (target: () => Map<string, FakeRow>): ExpoSqliteTransactionLike => ({
      async execAsync(): Promise<void> {
        // PRAGMA and DDL handled against the in-memory table backing.
      },
      async getAllAsync(
        sql: string,
        ...params: readonly ExpoSqlParam[]
      ): Promise<readonly unknown[]> {
        return queryRows(target(), sql, params)
      },
      async runAsync(sql: string, ...params: readonly ExpoSqlParam[]): Promise<unknown> {
        applySql(target(), sql, params)
        return {}
      },
    })

    const outer = makeExecutor(() => activeSnapshot ?? rows)
    const runSerializedTxn = async (
      work: (txn: ExpoSqliteTransactionLike) => Promise<void>,
    ): Promise<void> => {
      const prev = txnChain
      const next = prev.then(async () => {
        const snapshot = new Map(rows)
        activeSnapshot = snapshot
        const txnExec = makeExecutor(() => snapshot)
        try {
          await work(txnExec)
          rows.clear()
          for (const [k, v] of snapshot.entries()) {
            rows.set(k, v)
          }
        } finally {
          activeSnapshot = undefined
        }
      })
      txnChain = next.then(
        () => undefined,
        () => undefined,
      )
      await next
    }

    return {
      execAsync: (sql) => outer.execAsync(sql),
      getAllAsync: (sql, ...params) => outer.getAllAsync(sql, ...params),
      runAsync: (sql, ...params) => outer.runAsync(sql, ...params),
      withTransactionAsync: (run) => runSerializedTxn(() => run()),
      withExclusiveTransactionAsync: (run) => runSerializedTxn(run),
    }
  }

  const sharedDb = createDbHandle()

  return {
    name: 'expo-sqlite',
    allowBestEffort: true,
    createHandleA: () => createExpoSqliteJournalStore(sharedDb),
    createHandleB: () => createExpoSqliteJournalStore(sharedDb),
    observePersistedRecord: async (scopeKey) => {
      const row = rows.get(scopeKey)
      return row === undefined ? null : decodeJournalRecord(scopeKey, row.record_json)
    },
    simulateCrashA: () => undefined,
    reopenHandleB: () => createExpoSqliteJournalStore(createDbHandle()),
    seedCorrupt: (scopeKey, rawJson) => {
      rows.set(scopeKey, { record_json: rawJson, updated_at_ms: 1 })
    },
    cleanup: () => undefined,
  }
}

async function runFailedClaimScenario(backend: BackendFixture): Promise<RecordedProtocolTrace> {
  const scopeKey = `proto:${backend.name}:claim-fail`
  const fakeRemote = createFakeRemote()
  const recorder = new DurableProtocolTraceRecorder({
    name: `${backend.name}-failed-claim`,
    source: SOURCE,
    scopeKey,
    observePersistedRecord: () => backend.observePersistedRecord(scopeKey),
    isRemoteCommitted: fakeRemote.isCommitted,
  })
  const baseA = backend.createHandleA()
  const failing = createFaultyJournalStore(baseA, { failClaim: true })
  const storeA = recorder.wrapStore('A', failing)

  let dispatched = 0
  await expect(
    runDurableEffect({
      store: storeA,
      scopeKey,
      payload: { qty: 1 },
      allowBestEffortMutations: backend.allowBestEffort,
      dispatch: async (attempt) => {
        dispatched += 1
        await recorder.recordDispatch('A')
        fakeRemote.markCommitted(attempt.attemptId)
        return { outcome: 'confirmed', output: undefined }
      },
    }),
  ).rejects.toThrow(CheckpointWriteError)

  expect(dispatched).toBe(0)
  expect(await baseA.read(scopeKey)).toBeNull()
  return recorder.finalize()
}

async function runLiveReconcileAndStaleAckScenario(
  backend: BackendFixture,
): Promise<RecordedProtocolTrace> {
  const scopeKey = `proto:${backend.name}:live-reconcile-stale-ack`
  const fakeRemote = createFakeRemote()
  const recorder = new DurableProtocolTraceRecorder({
    name: `${backend.name}-live-reconcile-and-stale-ack`,
    source: SOURCE,
    scopeKey,
    observePersistedRecord: () => backend.observePersistedRecord(scopeKey),
    isRemoteCommitted: fakeRemote.isCommitted,
  })
  const handleA = backend.createHandleA()
  const handleB = backend.createHandleB()
  const storeA = recorder.wrapStore('A', handleA)
  const storeB = recorder.wrapStore('B', handleB)

  let releaseDispatch!: () => void
  const dispatchGate = new Promise<void>((resolve) => {
    releaseDispatch = resolve
  })
  let inFlight!: { readonly attemptId: string; readonly revision: string }

  const pendingRun = runDurableEffect({
    store: storeA,
    scopeKey,
    payload: { order: 'SO-100' },
    allowBestEffortMutations: backend.allowBestEffort,
    dispatch: async (attempt) => {
      await recorder.recordDispatch('A')
      inFlight = { attemptId: attempt.attemptId, revision: attempt.revision }
      await dispatchGate
      fakeRemote.markCommitted(attempt.attemptId)
      return { outcome: 'confirmed', output: { receipt: 'R-100' } }
    },
  })

  await viWaitUntil(() => inFlight !== undefined)

  // Worker B (separate handle / wrapper) attempts competing claim while A is live -> must fail.
  await expect(
    runDurableEffect({
      store: storeB,
      scopeKey,
      payload: { order: 'SO-100' },
      allowBestEffortMutations: backend.allowBestEffort,
      dispatch: async () => ({ outcome: 'confirmed', output: undefined }),
    }),
  ).rejects.toThrow(AttemptConflictError)

  // Worker B attempts live reconcile while A is actively dispatching -> must fail closed via ownership port!
  await expect(
    reconcileAttempt({
      store: storeB,
      scopeKey,
      attemptId: inFlight.attemptId,
      expectedRevision: inFlight.revision,
      allowBestEffortMutations: backend.allowBestEffort,
      reconciler: async () => ({ verdict: 'confirmed', message: 'should never run' }),
    }),
  ).rejects.toThrow(AttemptConflictError)
  await recorder.recordReconcileRejected('B', {
    verdict: 'confirmed',
    attemptId: inFlight.attemptId,
    expectedRevision: inFlight.revision,
    store: storeB,
  })

  // Stale settlement attempt with wrong revision while A is live -> must fail closed!
  await expect(
    storeA.settle({
      scopeKey,
      attemptId: inFlight.attemptId,
      expectedRevision: 'rev-stale',
      nextRevision: 'rev-next',
      status: 'confirmed',
      nowMs: 2000,
    }),
  ).rejects.toThrow(AttemptConflictError)

  releaseDispatch()
  const confirmed = await pendingRun
  expect(confirmed.outcome).toBe('confirmed')

  // Stale clear with old revision rejected, matching clear succeeds.
  await expect(storeA.clear(scopeKey, 'rev-stale')).rejects.toThrow(AttemptConflictError)
  await storeA.clear(scopeKey, confirmed.record.revision)
  expect(await handleB.read(scopeKey)).toBeNull()
  return recorder.finalize()
}

async function runSettleWriteFailAndLostReplyScenario(
  backend: BackendFixture,
): Promise<RecordedProtocolTrace> {
  const scopeKey = `proto:${backend.name}:settle-fail-and-lost-reply`
  const fakeRemote = createFakeRemote()
  const recorder = new DurableProtocolTraceRecorder({
    name: `${backend.name}-settle-write-fail-and-lost-reply`,
    source: SOURCE,
    scopeKey,
    observePersistedRecord: () => backend.observePersistedRecord(scopeKey),
    isRemoteCommitted: fakeRemote.isCommitted,
  })
  const handleA = backend.createHandleA()
  const handleB = backend.createHandleB()
  let failSettle = true
  const flakyA = createFaultyJournalStore(handleA, {
    killBeforeSettle: () => failSettle,
  })
  const storeA = recorder.wrapStore('A', flakyA)
  const storeB = recorder.wrapStore('B', handleB)

  // 1. Settle write fails after remote commit -> stays pending, blocks Worker B, then reconciles confirmed.
  const writeFailRes = await runDurableEffect({
    store: storeA,
    scopeKey,
    payload: { doc: '100' },
    allowBestEffortMutations: backend.allowBestEffort,
    dispatch: async (attempt) => {
      await recorder.recordDispatch('A')
      fakeRemote.markCommitted(attempt.attemptId)
      return { outcome: 'confirmed', output: { doc: '100' } }
    },
  })
  expect(writeFailRes.outcome).toBe('uncertain')
  const stuck = await handleB.read(scopeKey)
  expect(stuck?.status).toBe('pending')

  await expect(
    runDurableEffect({
      store: storeB,
      scopeKey,
      payload: { doc: '100' },
      allowBestEffortMutations: backend.allowBestEffort,
      dispatch: async () => ({ outcome: 'confirmed', output: undefined }),
    }),
  ).rejects.toThrow(AttemptConflictError)

  failSettle = false
  const reconciled1 = await reconcileAttempt({
    store: storeB,
    scopeKey,
    attemptId: stuck!.attemptId,
    expectedRevision: stuck!.revision,
    allowBestEffortMutations: backend.allowBestEffort,
    reconciler: async () => ({ verdict: 'confirmed', message: 'Observed committed' }),
  })
  expect(reconciled1.record?.status).toBe('confirmed')

  // 2. Next attempt: remote commits, reply is lost (thrown ECONNRESET) -> settles uncertain,
  //    blocks competing claim, stale reconcile rejected, unknown reconcile stays locked,
  //    then confirmed reconcile settles cleanly.
  const lostReplyRes = await runDurableEffect({
    store: storeA,
    scopeKey,
    expectedRevision: reconciled1.record!.revision,
    payload: { doc: '101' },
    allowBestEffortMutations: backend.allowBestEffort,
    dispatch: async (attempt) => {
      await recorder.recordDispatch('A')
      fakeRemote.markCommitted(attempt.attemptId)
      throw new Error('ECONNRESET after remote commit')
    },
  })
  expect(lostReplyRes.outcome).toBe('uncertain')

  await expect(
    runDurableEffect({
      store: storeB,
      scopeKey,
      payload: { doc: '101' },
      allowBestEffortMutations: backend.allowBestEffort,
      dispatch: async () => ({ outcome: 'confirmed', output: undefined }),
    }),
  ).rejects.toThrow(AttemptConflictError)

  await expect(
    reconcileAttempt({
      store: storeB,
      scopeKey,
      attemptId: lostReplyRes.record.attemptId,
      expectedRevision: 'rev-stale-token',
      allowBestEffortMutations: backend.allowBestEffort,
      reconciler: async () => ({ verdict: 'confirmed', message: 'stale' }),
    }),
  ).rejects.toThrow(AttemptConflictError)
  await recorder.recordReconcileRejected('B', {
    verdict: 'confirmed',
    attemptId: lostReplyRes.record.attemptId,
    expectedRevision: 'rev-stale-token',
    store: storeB,
  })

  const unknownCheck = await reconcileAttempt({
    store: storeB,
    scopeKey,
    attemptId: lostReplyRes.record.attemptId,
    expectedRevision: lostReplyRes.record.revision,
    allowBestEffortMutations: backend.allowBestEffort,
    reconciler: async () => ({ verdict: 'unknown', message: 'JDE read-back unavailable' }),
  })
  expect(unknownCheck.record?.status).toBe('uncertain')

  const confirmedCheck = await reconcileAttempt({
    store: storeB,
    scopeKey,
    attemptId: unknownCheck.record!.attemptId,
    expectedRevision: unknownCheck.record!.revision,
    allowBestEffortMutations: backend.allowBestEffort,
    reconciler: async () => ({ verdict: 'confirmed', message: 'Verified in JDE' }),
  })
  expect(confirmedCheck.record?.status).toBe('confirmed')
  return recorder.finalize()
}

async function runFrameCrashWithRemoteCommitScenario(
  backend: BackendFixture,
): Promise<RecordedProtocolTrace> {
  const scopeKey = `proto:${backend.name}:crash-remote-commit`
  const fakeRemote = createFakeRemote()
  const recorder = new DurableProtocolTraceRecorder({
    name: `${backend.name}-frame-crash-remote-commit`,
    source: SOURCE,
    scopeKey,
    observePersistedRecord: () => backend.observePersistedRecord(scopeKey),
    isRemoteCommitted: fakeRemote.isCommitted,
  })
  const storeARaw = backend.createHandleA()
  const storeA = recorder.wrapStore('A', storeARaw)

  let crashedAttemptId: string | undefined
  const abandonedPromise = runDurableEffect({
    store: storeA,
    scopeKey,
    payload: { order: 'SO-CRASH' },
    allowBestEffortMutations: backend.allowBestEffort,
    dispatch: async (attempt) => {
      await recorder.recordDispatch('A')
      crashedAttemptId = attempt.attemptId
      return new Promise(() => {
        // Crashed frame never resolves its continuation.
      })
    },
  })
  void abandonedPromise

  await viWaitUntil(() => crashedAttemptId !== undefined)
  fakeRemote.markCommitted(crashedAttemptId!)
  backend.simulateCrashA()

  // Worker B opens the same durable store in a separate process/frame realm.
  const storeBRaw = backend.reopenHandleB()
  await recorder.recordCrash('A', { observeOwnershipStore: storeBRaw })
  const storeB = recorder.wrapStore('B', storeBRaw)

  // Competing claim is blocked by the orphaned pending checkpoint.
  await expect(
    runDurableEffect({
      store: storeB,
      scopeKey,
      payload: { order: 'SO-CRASH' },
      allowBestEffortMutations: backend.allowBestEffort,
      dispatch: async () => ({ outcome: 'confirmed', output: undefined }),
    }),
  ).rejects.toThrow(AttemptConflictError)

  const orphaned = await storeBRaw.read(scopeKey)
  expect(orphaned?.status).toBe('pending')

  // Worker B reconciles against JDE and confirms the remote commit.
  const reconciled = await reconcileAttempt({
    store: storeB,
    scopeKey,
    attemptId: orphaned!.attemptId,
    expectedRevision: orphaned!.revision,
    allowBestEffortMutations: backend.allowBestEffort,
    reconciler: async () => ({
      verdict: 'confirmed',
      message: 'Remote commit verified after crash',
    }),
  })
  expect(reconciled.record?.status).toBe('confirmed')

  // Crashed frame A can later reopen cleanly.
  await recorder.recordRestart('A')
  return recorder.finalize()
}

async function runQuarantinedRecordScenario(
  backend: BackendFixture,
): Promise<RecordedProtocolTrace> {
  const scopeKey = `proto:${backend.name}:quarantined`
  const fakeRemote = createFakeRemote()
  const recorder = new DurableProtocolTraceRecorder({
    name: `${backend.name}-quarantined-blocked-and-cleared`,
    source: SOURCE,
    scopeKey,
    observePersistedRecord: () => backend.observePersistedRecord(scopeKey),
    isRemoteCommitted: fakeRemote.isCommitted,
  })
  await backend.seedCorrupt(scopeKey, '{corrupt json record')
  const handleA = backend.createHandleA()
  const handleB = backend.createHandleB()
  const storeA = recorder.wrapStore('A', handleA)
  const storeB = recorder.wrapStore('B', handleB)

  const quarantined = await storeA.read(scopeKey)
  expect(quarantined?.status).toBe('quarantined')

  // New claim over quarantined record is blocked.
  await expect(
    runDurableEffect({
      store: storeB,
      scopeKey,
      payload: { retry: true },
      allowBestEffortMutations: backend.allowBestEffort,
      dispatch: async () => ({ outcome: 'confirmed', output: undefined }),
    }),
  ).rejects.toThrow(AttemptConflictError)

  // Stale clear fails closed; attestAttempt discard-quarantined clears quarantine cleanly.
  await expect(storeB.clear(scopeKey, 'wrong-quarantine-rev')).rejects.toThrow(AttemptConflictError)
  await attestAttempt({
    store: storeB,
    token: {
      scopeKey,
      attemptId: quarantined!.attemptId,
      revision: quarantined!.revision,
    },
    verdict: 'discard-quarantined',
    allowBestEffortMutations: backend.allowBestEffort,
  })

  // After explicit quarantine discard, Worker B can claim, dispatch, and settle normally.
  const afterClear = await runDurableEffect({
    store: storeB,
    scopeKey,
    payload: { retry: true },
    allowBestEffortMutations: backend.allowBestEffort,
    dispatch: async (attempt) => {
      await recorder.recordDispatch('B')
      fakeRemote.markCommitted(attempt.attemptId)
      return { outcome: 'confirmed', output: 'ok' }
    },
  })
  expect(afterClear.outcome).toBe('confirmed')
  return recorder.finalize()
}

async function viWaitUntil(predicate: () => boolean): Promise<void> {
  for (let i = 0; i < 200; i += 1) {
    if (predicate()) {
      return
    }
    await Promise.resolve()
  }
  throw new Error('Timed out waiting for async dispatch state')
}

describe('durable-effects model-driven protocol trace conformance (native-conform.mjs)', () => {
  const backends: readonly { readonly label: string; readonly make: () => BackendFixture }[] = [
    { label: 'memory', make: createMemoryBackend },
    { label: 'node-sqlite', make: createSqliteBackend },
    { label: 'indexeddb', make: createIndexedDbBackend },
    { label: 'expo-sqlite', make: createExpoSqliteBackend },
    { label: 'cross-handle-kv-locks', make: createCrossHandleKvLocksBackend },
  ]

  for (const { label, make } of backends) {
    it(`conforms to docs/models/durable-effects-protocol.json across all required fault paths (${label})`, async () => {
      const backend = make()
      try {
        const traces = [
          await runFailedClaimScenario(backend),
          await runLiveReconcileAndStaleAckScenario(backend),
          await runSettleWriteFailAndLostReplyScenario(backend),
          await runFrameCrashWithRemoteCommitScenario(backend),
          await runQuarantinedRecordScenario(backend),
        ]
        const verification = await verifyProtocolTraces({
          traces,
          requiredFaultPaths: ALL_REQUIRED_FAULT_PATHS,
        })
        expect(verification.failures, verification.report).toEqual([])
        expect(verification.ok).toBe(true)
        expect(verification.missingFaultPaths).toEqual([])
      } finally {
        await backend.cleanup()
      }
    })
  }

  describe('discriminating negative controls (honest trace projection)', () => {
    it('detects wrong persisted status when a buggy store persists rejected on a confirmed settle', async () => {
      const scopeKey = 'neg:wrong-persisted-status'
      const fakeRemote = createFakeRemote()
      const base = createMemoryJournalStore()
      const recorder = new DurableProtocolTraceRecorder({
        name: 'neg-wrong-persisted-status',
        source: SOURCE,
        scopeKey,
        observePersistedRecord: () => base.read(scopeKey),
        isRemoteCommitted: fakeRemote.isCommitted,
      })
      const buggyStore: JournalStore = {
        durability: base.durability,
        ownership: base.ownership,
        read: (k) => base.read(k),
        list: (p) => base.list(p),
        claim: (req) => base.claim(req),
        settle: (req) => base.settle({ ...req, status: 'rejected' }),
        clear: (k, r, o) => base.clear(k, r, o),
      }
      const storeA = recorder.wrapStore('A', buggyStore)

      await runDurableEffect({
        store: storeA,
        scopeKey,
        payload: { id: 1 },
        dispatch: async (attempt) => {
          await recorder.recordDispatch('A')
          fakeRemote.markCommitted(attempt.attemptId)
          return { outcome: 'confirmed', output: 'ok' }
        },
      })

      const res = await verifyProtocolTraces({ traces: [recorder.finalize()] })
      expect(res.ok).toBe(false)
      expect(res.failures.some((msg) => msg.includes('diverges'))).toBe(true)
    })

    it('detects unpersisted settle when a buggy store returns confirmed without persisting it', async () => {
      const scopeKey = 'neg:unpersisted-settle'
      const fakeRemote = createFakeRemote()
      const base = createMemoryJournalStore()
      const recorder = new DurableProtocolTraceRecorder({
        name: 'neg-unpersisted-settle',
        source: SOURCE,
        scopeKey,
        observePersistedRecord: () => base.read(scopeKey),
        isRemoteCommitted: fakeRemote.isCommitted,
      })
      const unpersistedStore: JournalStore = {
        durability: base.durability,
        ownership: base.ownership,
        read: (k) => base.read(k),
        list: (p) => base.list(p),
        claim: (req) => base.claim(req),
        settle: async (req) => {
          const existing = await base.read(req.scopeKey)
          // Buggy store returns a fabricated settled record WITHOUT writing to backing storage!
          return {
            ...(existing as JournalRecord<never, never>),
            status: req.status,
            revision: req.nextRevision,
            updatedAtMs: req.nowMs,
          }
        },
        clear: (k, r, o) => base.clear(k, r, o),
      }
      const storeA = recorder.wrapStore('A', unpersistedStore)

      await runDurableEffect({
        store: storeA,
        scopeKey,
        payload: { id: 11 },
        dispatch: async (attempt) => {
          await recorder.recordDispatch('A')
          fakeRemote.markCommitted(attempt.attemptId)
          return { outcome: 'confirmed', output: 'ok' }
        },
      })

      const res = await verifyProtocolTraces({ traces: [recorder.finalize()] })
      expect(res.ok).toBe(false)
      expect(res.failures.some((msg) => msg.includes('diverges'))).toBe(true)
    })

    it('detects unreleased ownership when a buggy ownership port leaks its lock after hold returns', async () => {
      const scopeKey = 'neg:unreleased-ownership'
      const fakeRemote = createFakeRemote()
      const base = createMemoryJournalStore()
      const leakedKeys = new Set<string>()
      const leakyStore: JournalStore = {
        durability: base.durability,
        ownership: {
          async hold(key, work) {
            leakedKeys.add(key)
            // Buggy ownership port forgets to release `key` in `finally`!
            return await work()
          },
          isHeld(key) {
            return leakedKeys.has(key)
          },
        },
        read: (k) => base.read(k),
        list: (p) => base.list(p),
        claim: (req) => base.claim(req),
        settle: (req) => base.settle(req),
        clear: (k, r, o) => base.clear(k, r, o),
      }
      const recorder = new DurableProtocolTraceRecorder({
        name: 'neg-unreleased-ownership',
        source: SOURCE,
        scopeKey,
        observePersistedRecord: () => base.read(scopeKey),
        isRemoteCommitted: fakeRemote.isCommitted,
      })
      const storeA = recorder.wrapStore('A', leakyStore)

      await runDurableEffect({
        store: storeA,
        scopeKey,
        payload: { id: 12 },
        dispatch: async (attempt) => {
          await recorder.recordDispatch('A')
          fakeRemote.markCommitted(attempt.attemptId)
          return { outcome: 'confirmed', output: 'ok' }
        },
      })

      const res = await verifyProtocolTraces({ traces: [recorder.finalize()] })
      expect(res.ok).toBe(false)
      expect(res.failures.some((msg) => msg.includes('diverges'))).toBe(true)
      expect(res.failures.some((msg) => msg.includes('open activeHolder="A"'))).toBe(true)
    })

    it('detects unchanged revision when a buggy store fails to advance revision on settle', async () => {
      const scopeKey = 'neg:unchanged-revision'
      const fakeRemote = createFakeRemote()
      const base = createMemoryJournalStore()
      const recorder = new DurableProtocolTraceRecorder({
        name: 'neg-unchanged-revision',
        source: SOURCE,
        scopeKey,
        observePersistedRecord: () => base.read(scopeKey),
        isRemoteCommitted: fakeRemote.isCommitted,
      })
      const buggyStore: JournalStore = {
        durability: base.durability,
        ownership: base.ownership,
        read: (k) => base.read(k),
        list: (p) => base.list(p),
        claim: (req) => base.claim(req),
        async settle<Payload, Output>(request: SettleRequest<Output>) {
          const settled = await base.settle<Payload, Output>(request)
          const stale = { ...settled, revision: request.expectedRevision }
          base.seedRawRecord(request.scopeKey, JSON.stringify(stale))
          return stale
        },
        clear: (k, r, o) => base.clear(k, r, o),
      }
      const storeA = recorder.wrapStore('A', buggyStore)

      await runDurableEffect({
        store: storeA,
        scopeKey,
        payload: { id: 2 },
        dispatch: async (attempt) => {
          await recorder.recordDispatch('A')
          fakeRemote.markCommitted(attempt.attemptId)
          return { outcome: 'confirmed', output: 'ok' }
        },
      })

      const res = await verifyProtocolTraces({ traces: [recorder.finalize()] })
      expect(res.ok).toBe(false)
      expect(res.failures.some((msg) => msg.includes('diverges'))).toBe(true)
    })

    it('detects cross-handle live reconciliation when a broken store handle drops shared ownership', async () => {
      const scopeKey = 'neg:cross-handle-live-reconcile'
      const fakeRemote = createFakeRemote()
      const base = createMemoryJournalStore()
      const recorder = new DurableProtocolTraceRecorder({
        name: 'neg-cross-handle-live-reconcile',
        source: SOURCE,
        scopeKey,
        observePersistedRecord: () => base.read(scopeKey),
        isRemoteCommitted: fakeRemote.isCommitted,
      })
      // Broken handle B uses an isolated ownership map instead of sharing backend ownership.
      const brokenHandleB: JournalStore = {
        durability: base.durability,
        ownership: createInProcessDispatchOwnership(),
        read: (k) => base.read(k),
        list: (p) => base.list(p),
        claim: (req) => base.claim(req),
        settle: (req) => base.settle(req),
        clear: (k, r, o) => base.clear(k, r, o),
      }
      const storeA = recorder.wrapStore('A', base)
      const storeB = recorder.wrapStore('B', brokenHandleB)

      let releaseDispatch!: () => void
      const gate = new Promise<void>((resolve) => {
        releaseDispatch = resolve
      })
      let inFlight!: { readonly attemptId: string; readonly revision: string }
      const liveRun = runDurableEffect({
        store: storeA,
        scopeKey,
        payload: { id: 3 },
        dispatch: async (attempt) => {
          await recorder.recordDispatch('A')
          inFlight = { attemptId: attempt.attemptId, revision: attempt.revision }
          await gate
          fakeRemote.markCommitted(attempt.attemptId)
          return { outcome: 'confirmed', output: 'ok' }
        },
      })

      await viWaitUntil(() => inFlight !== undefined)

      // Because brokenHandleB lacks shared ownership, reconcileAttempt illegally succeeds while A is live!
      const illegal = await reconcileAttempt({
        store: storeB,
        scopeKey,
        attemptId: inFlight.attemptId,
        expectedRevision: inFlight.revision,
        reconciler: async () => ({ verdict: 'confirmed', message: 'illegal live reconcile' }),
      })
      expect(illegal.record?.status).toBe('confirmed')

      releaseDispatch()
      await liveRun

      const res = await verifyProtocolTraces({ traces: [recorder.finalize()] })
      expect(res.ok).toBe(false)
      expect(res.failures.some((msg) => msg.includes('diverges'))).toBe(true)
    })

    it('detects claim-vs-hold race when a buggy worker claims pending BEFORE acquiring ownership', async () => {
      const scopeKey = 'neg:claim-before-ownership'
      const fakeRemote = createFakeRemote()
      const base = createMemoryJournalStore()
      const recorder = new DurableProtocolTraceRecorder({
        name: 'neg-claim-before-ownership',
        source: SOURCE,
        scopeKey,
        observePersistedRecord: () => base.read(scopeKey),
        isRemoteCommitted: fakeRemote.isCommitted,
      })
      const storeA = recorder.wrapStore('A', base)

      // Buggy worker commits `claim` BEFORE calling `ownership.hold(...)`!
      const claimed = await storeA.claim({
        scopeKey,
        attemptId: 'att-race',
        nextRevision: 'rev-1',
        payload: { id: 9 },
        stepIndex: 0,
        steps: [],
        nowMs: 1000,
      })
      await storeA.ownership.hold(dispatchOwnershipKey(scopeKey, claimed.attemptId), async () => {
        await recorder.recordDispatch('A')
        fakeRemote.markCommitted(claimed.attemptId)
        await storeA.settle({
          scopeKey,
          attemptId: claimed.attemptId,
          expectedRevision: claimed.revision,
          nextRevision: 'rev-2',
          status: 'confirmed',
          nowMs: 1001,
        })
      })

      const res = await verifyProtocolTraces({ traces: [recorder.finalize()] })
      expect(res.ok).toBe(false)
      expect(res.failures.some((msg) => msg.includes('diverges'))).toBe(true)
    })

    it('distinguishes remote-commit-after-crash from pre-crash commit and captures ordered boundary facts', async () => {
      const scopeKey = 'pos:remote-commit-after-crash'
      const fakeRemote = createFakeRemote()
      const backend = createMemoryBackend()
      const recorder = new DurableProtocolTraceRecorder({
        name: 'remote-commit-after-crash',
        source: SOURCE,
        scopeKey,
        observePersistedRecord: () => backend.observePersistedRecord(scopeKey),
        isRemoteCommitted: fakeRemote.isCommitted,
      })
      const storeA = recorder.wrapStore('A', backend.createHandleA())

      let crashedAttemptId = ''
      let crashedReqId = ''
      let enteredDispatch = false
      void runDurableEffect({
        store: storeA,
        scopeKey,
        payload: { order: 'POST-CRASH-1' },
        dispatch: async (attempt) => {
          crashedAttemptId = attempt.attemptId
          crashedReqId = await recorder.recordDispatch('A', {
            attemptId: attempt.attemptId,
            requestId: 'req-post-crash-1',
          })
          enteredDispatch = true
          // Frame crashes BEFORE remote commits!
          return new Promise(() => undefined)
        },
      })

      await viWaitUntil(() => enteredDispatch)
      backend.simulateCrashA()
      const reopenedB = backend.reopenHandleB()
      const storeB = recorder.wrapStore('B', reopenedB)
      await recorder.recordCrash('A', { observeOwnershipStore: reopenedB })

      // Remote commits AFTER crash!
      fakeRemote.markCommitted(crashedAttemptId)
      await recorder.recordRemoteCommit('A', {
        attemptId: crashedAttemptId,
        requestId: crashedReqId,
      })

      // Reconciler confirms the post-crash commit and clears cleanly.
      const pending = await storeB.read(scopeKey)
      expect(pending?.status).toBe('pending')
      const settled = await reconcileAttempt({
        store: storeB,
        scopeKey,
        attemptId: pending!.attemptId,
        expectedRevision: pending!.revision,
        reconciler: async () => ({ verdict: 'confirmed', message: 'Found after crash' }),
      })
      expect(settled.record?.status).toBe('confirmed')
      await storeB.clear(scopeKey, settled.record!.revision)
      await recorder.recordRestart('A')

      const trace = recorder.finalize()
      const res = await verifyProtocolTraces({ traces: [trace] })
      expect(res.ok, res.failures.join('\n')).toBe(true)
      const crashFact = trace.facts?.find((f) => f.kind === 'crash')
      const commitFact = trace.facts?.find((f) => f.kind === 'remote-commit')
      expect(crashFact?.kind === 'crash' && crashFact.remoteCommittedBeforeCrash).toBe(false)
      expect(
        commitFact?.kind === 'remote-commit' &&
          commitFact.phase === 'after-crash' &&
          commitFact.attemptId === crashedAttemptId &&
          commitFact.requestId === 'req-post-crash-1',
      ).toBe(true)
    })

    it('duplicate-send negative control: rejects a buggy worker sending two remote requests for the same attempt', async () => {
      const scopeKey = 'neg:duplicate-send'
      const fakeRemote = createFakeRemote()
      const base = createMemoryJournalStore()
      const recorder = new DurableProtocolTraceRecorder({
        name: 'neg-duplicate-send',
        source: SOURCE,
        scopeKey,
        observePersistedRecord: () => base.read(scopeKey),
        isRemoteCommitted: fakeRemote.isCommitted,
      })
      const storeA = recorder.wrapStore('A', base)

      await runDurableEffect({
        store: storeA,
        scopeKey,
        payload: { id: 77 },
        dispatch: async (attempt) => {
          await recorder.recordDispatch('A', { attemptId: attempt.attemptId, requestId: 'req-1' })
          // Buggy transport/wrapper sends a SECOND remote request for the same attempt!
          await recorder.recordDispatch('A', { attemptId: attempt.attemptId, requestId: 'req-2' })
          fakeRemote.markCommitted(attempt.attemptId)
          await recorder.recordRemoteCommit('A', {
            attemptId: attempt.attemptId,
            requestId: 'req-2',
          })
          return { outcome: 'confirmed', output: 'ok' }
        },
      })

      const res = await verifyProtocolTraces({ traces: [recorder.finalize()] })
      expect(res.ok).toBe(false)
      expect(res.failures.some((msg) => msg.includes('duplicate remote send'))).toBe(true)
    })
  })

  describe('boundary fact 5-tuple key validation', () => {
    it('rejects a remote send with no prior matching claim', async () => {
      const scopeKey = 'neg:fact-no-prior-claim'
      const recorder = new DurableProtocolTraceRecorder({
        name: 'neg-fact-no-prior-claim',
        source: SOURCE,
        scopeKey,
        observePersistedRecord: () => null,
        isRemoteCommitted: () => false,
      })
      await recorder.recordDispatch('A', { attemptId: 'att-unclaimed', requestId: 'req-1' })

      const failures = verifyProtocolFacts('no-prior-claim', recorder.finalize().facts ?? [])
      expect(failures.some((msg) => msg.includes('had no matching prior claim'))).toBe(true)
    })

    it('rejects a second remote send after a terminal settle for a different key', () => {
      const scopeKey = 'neg:fact-second-send-after-unrelated-settle'
      const ownershipKey = dispatchOwnershipKey(scopeKey, 'att-1')
      const otherOwnershipKey = dispatchOwnershipKey(scopeKey, 'att-2')
      const facts: readonly ProtocolBoundaryFact[] = [
        {
          seq: 1,
          kind: 'ownership',
          scopeKey,
          actor: 'A',
          action: 'acquire',
          attemptId: 'att-1',
          ownershipKey,
          held: true,
        },
        {
          seq: 2,
          kind: 'store-op',
          scopeKey,
          actor: 'A',
          op: 'claim',
          outcome: 'ok',
          attemptId: 'att-1',
          persistedRevision: 'rev-1',
          persistedStatus: 'pending',
          ownershipKey,
        },
        {
          seq: 3,
          kind: 'remote-accept',
          scopeKey,
          actor: 'A',
          attemptId: 'att-1',
          revision: 'rev-1',
          ownershipKey,
          requestId: 'req-1',
        },
        {
          seq: 4,
          kind: 'store-op',
          scopeKey,
          actor: 'A',
          op: 'settle',
          outcome: 'ok',
          attemptId: 'att-2',
          expectedRevision: 'rev-other-1',
          persistedRevision: 'rev-other-2',
          persistedStatus: 'confirmed',
          ownershipKey: otherOwnershipKey,
        },
        {
          seq: 5,
          kind: 'remote-accept',
          scopeKey,
          actor: 'A',
          attemptId: 'att-2',
          revision: 'rev-other-2',
          ownershipKey: otherOwnershipKey,
          requestId: 'req-2',
        },
        {
          seq: 6,
          kind: 'ownership',
          scopeKey,
          actor: 'A',
          action: 'release',
          attemptId: 'att-1',
          ownershipKey,
          held: false,
        },
      ]

      const failures = verifyProtocolFacts('second-send-after-unrelated-settle', facts)
      expect(failures).toEqual([
        `trace "second-send-after-unrelated-settle" fact #4: successful terminal settle (attempt "att-2", expectedRevision "rev-other-1", ownershipKey "${otherOwnershipKey}", requestId "<omitted>") did not match active claim (attempt "att-1", revision "rev-1", ownershipKey "${ownershipKey}", requestId "req-1")`,
        `trace "second-send-after-unrelated-settle" fact #5: remote-accept for attempt "att-2" (revision "rev-other-2", ownershipKey "${otherOwnershipKey}", requestId "req-2") had no matching prior claim`,
      ])
    })

    it('rejects a remote send while ownership is not live', async () => {
      const scopeKey = 'neg:fact-dead-ownership'
      const base = createMemoryJournalStore()
      const recorder = new DurableProtocolTraceRecorder({
        name: 'neg-fact-dead-ownership',
        source: SOURCE,
        scopeKey,
        observePersistedRecord: () => base.read(scopeKey),
        isRemoteCommitted: () => false,
      })
      const storeA = recorder.wrapStore('A', base)
      const attemptId = 'att-1'
      await storeA.ownership.hold(dispatchOwnershipKey(scopeKey, attemptId), async () => {
        await storeA.claim({
          scopeKey,
          attemptId,
          nextRevision: 'rev-1',
          payload: { id: 1 },
          stepIndex: 0,
          steps: [],
          nowMs: 1000,
        })
      })
      await recorder.recordDispatch('A', { attemptId, requestId: 'req-1' })

      const failures = verifyProtocolFacts('dead-ownership', recorder.finalize().facts ?? [])
      expect(failures.some((msg) => msg.includes('requires live ownership'))).toBe(true)
    })

    it('does not release an active claim for a terminal op with a non-matching key', () => {
      const scopeKey = 'neg:fact-unrelated-release'
      const ownershipKey = dispatchOwnershipKey(scopeKey, 'att-1')
      const facts: readonly ProtocolBoundaryFact[] = [
        {
          seq: 1,
          kind: 'ownership',
          scopeKey,
          actor: 'A',
          action: 'acquire',
          attemptId: 'att-1',
          ownershipKey,
          held: true,
        },
        {
          seq: 2,
          kind: 'store-op',
          scopeKey,
          actor: 'A',
          op: 'claim',
          outcome: 'ok',
          attemptId: 'att-1',
          persistedRevision: 'rev-1',
          persistedStatus: 'pending',
          ownershipKey,
        },
        {
          seq: 3,
          kind: 'remote-accept',
          scopeKey,
          actor: 'A',
          attemptId: 'att-1',
          revision: 'rev-1',
          ownershipKey,
          requestId: 'req-1',
        },
        {
          seq: 4,
          kind: 'store-op',
          scopeKey,
          actor: 'A',
          op: 'settle',
          outcome: 'ok',
          attemptId: 'att-2',
          expectedRevision: 'rev-other-1',
          persistedRevision: 'rev-other-2',
          persistedStatus: 'confirmed',
          ownershipKey: dispatchOwnershipKey(scopeKey, 'att-2'),
        },
        {
          seq: 5,
          kind: 'store-op',
          scopeKey,
          actor: 'A',
          op: 'claim',
          outcome: 'ok',
          attemptId: 'att-3',
          persistedRevision: 'rev-3',
          persistedStatus: 'pending',
          ownershipKey,
        },
        {
          seq: 6,
          kind: 'ownership',
          scopeKey,
          actor: 'A',
          action: 'release',
          attemptId: 'att-1',
          ownershipKey,
          held: false,
        },
      ]

      const failures = verifyProtocolFacts('unrelated-release', facts)
      expect(failures).toEqual([
        `trace "unrelated-release" fact #4: successful terminal settle (attempt "att-2", expectedRevision "rev-other-1", ownershipKey "${dispatchOwnershipKey(scopeKey, 'att-2')}", requestId "<omitted>") did not match active claim (attempt "att-1", revision "rev-1", ownershipKey "${ownershipKey}", requestId "req-1")`,
        'trace "unrelated-release" fact #5: successful claim for attempt "att-3" while prior claim for attempt "att-1" is still unresolved',
      ])
    })

    it('rejects a stale terminal settle after an uncertain settle advanced the revision', () => {
      const scopeKey = 'proto:control-stale-terminal-release'
      const ownershipKey = dispatchOwnershipKey(scopeKey, 'att-1')
      const facts: readonly ProtocolBoundaryFact[] = [
        {
          seq: 1,
          kind: 'ownership',
          scopeKey,
          actor: 'A',
          action: 'acquire',
          attemptId: 'att-1',
          ownershipKey,
          held: true,
        },
        {
          seq: 2,
          kind: 'store-op',
          scopeKey,
          actor: 'A',
          op: 'claim',
          outcome: 'ok',
          attemptId: 'att-1',
          persistedRevision: 'rev-1',
          persistedStatus: 'pending',
          ownershipKey,
        },
        {
          seq: 3,
          kind: 'remote-accept',
          scopeKey,
          actor: 'A',
          attemptId: 'att-1',
          revision: 'rev-1',
          ownershipKey,
          requestId: 'req-1',
        },
        {
          seq: 4,
          kind: 'store-op',
          scopeKey,
          actor: 'A',
          op: 'settle',
          outcome: 'ok',
          attemptId: 'att-1',
          expectedRevision: 'rev-1',
          persistedRevision: 'rev-2',
          persistedStatus: 'uncertain',
          ownershipKey,
          requestId: 'req-1',
        },
        {
          seq: 5,
          kind: 'store-op',
          scopeKey,
          actor: 'A',
          op: 'settle',
          outcome: 'ok',
          attemptId: 'att-1',
          expectedRevision: 'rev-1',
          persistedRevision: 'rev-3',
          persistedStatus: 'confirmed',
          ownershipKey,
          requestId: 'req-1',
        },
        {
          seq: 6,
          kind: 'ownership',
          scopeKey,
          actor: 'A',
          action: 'release',
          attemptId: 'att-1',
          ownershipKey,
          held: false,
        },
      ]

      const failures = verifyProtocolFacts('control-stale-terminal-release', facts)
      expect(failures).toEqual([
        `trace "control-stale-terminal-release" fact #5: successful terminal settle (attempt "att-1", expectedRevision "rev-1", ownershipKey "${ownershipKey}", requestId "req-1") did not match active claim (attempt "att-1", revision "rev-2", ownershipKey "${ownershipKey}", requestId "req-1")`,
      ])
    })

    it('rejects a remote send after crash by clearing ownership liveness', () => {
      const scopeKey = 'proto:control-post-crash-send'
      const ownershipKey = dispatchOwnershipKey(scopeKey, 'att-1')
      const facts: readonly ProtocolBoundaryFact[] = [
        {
          seq: 1,
          kind: 'ownership',
          scopeKey,
          actor: 'A',
          action: 'acquire',
          attemptId: 'att-1',
          ownershipKey,
          held: true,
        },
        {
          seq: 2,
          kind: 'store-op',
          scopeKey,
          actor: 'A',
          op: 'claim',
          outcome: 'ok',
          attemptId: 'att-1',
          persistedRevision: 'rev-1',
          persistedStatus: 'pending',
          ownershipKey,
        },
        {
          seq: 3,
          kind: 'crash',
          scopeKey,
          actor: 'A',
          attemptId: 'att-1',
          ownershipStillHeld: true,
          remoteCommittedBeforeCrash: false,
        },
        {
          seq: 4,
          kind: 'remote-accept',
          scopeKey,
          actor: 'A',
          attemptId: 'att-1',
          revision: 'rev-1',
          ownershipKey,
          requestId: 'req-1',
        },
        {
          seq: 5,
          kind: 'ownership',
          scopeKey,
          actor: 'A',
          action: 'release',
          attemptId: 'att-1',
          ownershipKey,
          held: false,
        },
      ]

      const failures = verifyProtocolFacts('control-post-crash-send', facts)
      expect(failures).toEqual([
        `trace "control-post-crash-send" fact #4: remote-accept for attempt "att-1" requires live ownership "${ownershipKey}"`,
      ])
    })

    it('accepts a legitimate two-scope interleaving with no failures', () => {
      const scopeOne = 'proto:control-two-scope-1'
      const scopeTwo = 'proto:control-two-scope-2'
      const ownershipOne = dispatchOwnershipKey(scopeOne, 'att-1')
      const ownershipTwo = dispatchOwnershipKey(scopeTwo, 'att-2')
      const facts: readonly ProtocolBoundaryFact[] = [
        {
          seq: 1,
          kind: 'ownership',
          scopeKey: scopeOne,
          actor: 'A',
          action: 'acquire',
          attemptId: 'att-1',
          ownershipKey: ownershipOne,
          held: true,
        },
        {
          seq: 2,
          kind: 'ownership',
          scopeKey: scopeTwo,
          actor: 'B',
          action: 'acquire',
          attemptId: 'att-2',
          ownershipKey: ownershipTwo,
          held: true,
        },
        {
          seq: 3,
          kind: 'store-op',
          scopeKey: scopeOne,
          actor: 'A',
          op: 'claim',
          outcome: 'ok',
          attemptId: 'att-1',
          persistedRevision: 'rev-1',
          persistedStatus: 'pending',
          ownershipKey: ownershipOne,
        },
        {
          seq: 4,
          kind: 'store-op',
          scopeKey: scopeTwo,
          actor: 'B',
          op: 'claim',
          outcome: 'ok',
          attemptId: 'att-2',
          persistedRevision: 'rev-2',
          persistedStatus: 'pending',
          ownershipKey: ownershipTwo,
        },
        {
          seq: 5,
          kind: 'remote-accept',
          scopeKey: scopeOne,
          actor: 'A',
          attemptId: 'att-1',
          revision: 'rev-1',
          ownershipKey: ownershipOne,
          requestId: 'req-1',
        },
        {
          seq: 6,
          kind: 'remote-accept',
          scopeKey: scopeTwo,
          actor: 'B',
          attemptId: 'att-2',
          revision: 'rev-2',
          ownershipKey: ownershipTwo,
          requestId: 'req-2',
        },
        {
          seq: 7,
          kind: 'store-op',
          scopeKey: scopeOne,
          actor: 'A',
          op: 'settle',
          outcome: 'ok',
          attemptId: 'att-1',
          expectedRevision: 'rev-1',
          persistedRevision: 'rev-3',
          persistedStatus: 'confirmed',
          ownershipKey: ownershipOne,
          requestId: 'req-1',
        },
        {
          seq: 8,
          kind: 'store-op',
          scopeKey: scopeTwo,
          actor: 'B',
          op: 'settle',
          outcome: 'ok',
          attemptId: 'att-2',
          expectedRevision: 'rev-2',
          persistedRevision: 'rev-4',
          persistedStatus: 'rejected',
          ownershipKey: ownershipTwo,
          requestId: 'req-2',
        },
        {
          seq: 9,
          kind: 'ownership',
          scopeKey: scopeOne,
          actor: 'A',
          action: 'release',
          attemptId: 'att-1',
          ownershipKey: ownershipOne,
          held: false,
        },
        {
          seq: 10,
          kind: 'ownership',
          scopeKey: scopeTwo,
          actor: 'B',
          action: 'release',
          attemptId: 'att-2',
          ownershipKey: ownershipTwo,
          held: false,
        },
      ]

      expect(verifyProtocolFacts('control-two-scope-interleaving', facts)).toEqual([])
    })

    it('does not treat cross-scope ownership as live ownership for a remote send', () => {
      const scopeOne = 'proto:control-cross-scope-1'
      const scopeTwo = 'proto:control-cross-scope-2'
      const ownershipKey = 'shared-ownership-key'
      const facts: readonly ProtocolBoundaryFact[] = [
        {
          seq: 1,
          kind: 'ownership',
          scopeKey: scopeOne,
          actor: 'A',
          action: 'acquire',
          attemptId: 'att-1',
          ownershipKey,
          held: true,
        },
        {
          seq: 2,
          kind: 'store-op',
          scopeKey: scopeOne,
          actor: 'A',
          op: 'claim',
          outcome: 'ok',
          attemptId: 'att-1',
          persistedRevision: 'rev-1',
          persistedStatus: 'pending',
          ownershipKey,
        },
        {
          seq: 3,
          kind: 'ownership',
          scopeKey: scopeOne,
          actor: 'A',
          action: 'release',
          attemptId: 'att-1',
          ownershipKey,
          held: false,
        },
        {
          seq: 4,
          kind: 'ownership',
          scopeKey: scopeTwo,
          actor: 'A',
          action: 'acquire',
          attemptId: 'att-2',
          ownershipKey,
          held: true,
        },
        {
          seq: 5,
          kind: 'remote-accept',
          scopeKey: scopeOne,
          actor: 'A',
          attemptId: 'att-1',
          revision: 'rev-1',
          ownershipKey,
          requestId: 'req-1',
        },
        {
          seq: 6,
          kind: 'ownership',
          scopeKey: scopeTwo,
          actor: 'A',
          action: 'release',
          attemptId: 'att-2',
          ownershipKey,
          held: false,
        },
      ]

      const failures = verifyProtocolFacts('control-cross-scope-ownership', facts)
      expect(failures).toEqual([
        'trace "control-cross-scope-ownership" fact #5: remote-accept for attempt "att-1" requires live ownership "shared-ownership-key"',
      ])
    })

    it('rejects a terminal settle with omitted requestId instead of treating it as a wildcard', () => {
      const scopeKey = 'proto:control-omitted-request-id'
      const ownershipKey = dispatchOwnershipKey(scopeKey, 'att-1')
      const facts: readonly ProtocolBoundaryFact[] = [
        {
          seq: 1,
          kind: 'ownership',
          scopeKey,
          actor: 'A',
          action: 'acquire',
          attemptId: 'att-1',
          ownershipKey,
          held: true,
        },
        {
          seq: 2,
          kind: 'store-op',
          scopeKey,
          actor: 'A',
          op: 'claim',
          outcome: 'ok',
          attemptId: 'att-1',
          persistedRevision: 'rev-1',
          persistedStatus: 'pending',
          ownershipKey,
        },
        {
          seq: 3,
          kind: 'remote-accept',
          scopeKey,
          actor: 'A',
          attemptId: 'att-1',
          revision: 'rev-1',
          ownershipKey,
          requestId: 'req-1',
        },
        {
          seq: 4,
          kind: 'store-op',
          scopeKey,
          actor: 'A',
          op: 'settle',
          outcome: 'ok',
          attemptId: 'att-1',
          expectedRevision: 'rev-1',
          persistedRevision: 'rev-2',
          persistedStatus: 'confirmed',
          ownershipKey,
        },
        {
          seq: 5,
          kind: 'ownership',
          scopeKey,
          actor: 'A',
          action: 'release',
          attemptId: 'att-1',
          ownershipKey,
          held: false,
        },
      ]

      const failures = verifyProtocolFacts('control-omitted-request-id', facts)
      expect(failures).toEqual([
        `trace "control-omitted-request-id" fact #4: successful terminal settle (attempt "att-1", expectedRevision "rev-1", ownershipKey "${ownershipKey}", requestId "<omitted>") did not match active claim (attempt "att-1", revision "rev-1", ownershipKey "${ownershipKey}", requestId "req-1")`,
      ])
    })

    it('rejects an unmatched terminal settle for a different attemptId', () => {
      const scopeKey = 'proto:control-unmatched-terminal-attempt'
      const ownershipKey = dispatchOwnershipKey(scopeKey, 'att-1')
      const facts: readonly ProtocolBoundaryFact[] = [
        {
          seq: 1,
          kind: 'ownership',
          scopeKey,
          actor: 'A',
          action: 'acquire',
          attemptId: 'att-1',
          ownershipKey,
          held: true,
        },
        {
          seq: 2,
          kind: 'store-op',
          scopeKey,
          actor: 'A',
          op: 'claim',
          outcome: 'ok',
          attemptId: 'att-1',
          persistedRevision: 'rev-1',
          persistedStatus: 'pending',
          ownershipKey,
        },
        {
          seq: 3,
          kind: 'store-op',
          scopeKey,
          actor: 'A',
          op: 'settle',
          outcome: 'ok',
          attemptId: 'att-2',
          expectedRevision: 'rev-1',
          persistedRevision: 'rev-2',
          persistedStatus: 'confirmed',
          ownershipKey,
        },
        {
          seq: 4,
          kind: 'ownership',
          scopeKey,
          actor: 'A',
          action: 'release',
          attemptId: 'att-1',
          ownershipKey,
          held: false,
        },
      ]

      const failures = verifyProtocolFacts('control-unmatched-terminal-attempt', facts)
      expect(failures).toEqual([
        `trace "control-unmatched-terminal-attempt" fact #3: successful terminal settle (attempt "att-2", expectedRevision "rev-1", ownershipKey "${ownershipKey}", requestId "<omitted>") did not match active claim (attempt "att-1", revision "rev-1", ownershipKey "${ownershipKey}", requestId "<omitted>")`,
      ])
    })

    it('rejects an unmatched terminal settle with stale expectedRevision', () => {
      const scopeKey = 'proto:control-stale-terminal-revision'
      const ownershipKey = dispatchOwnershipKey(scopeKey, 'att-1')
      const facts: readonly ProtocolBoundaryFact[] = [
        {
          seq: 1,
          kind: 'ownership',
          scopeKey,
          actor: 'A',
          action: 'acquire',
          attemptId: 'att-1',
          ownershipKey,
          held: true,
        },
        {
          seq: 2,
          kind: 'store-op',
          scopeKey,
          actor: 'A',
          op: 'claim',
          outcome: 'ok',
          attemptId: 'att-1',
          persistedRevision: 'rev-1',
          persistedStatus: 'pending',
          ownershipKey,
        },
        {
          seq: 3,
          kind: 'store-op',
          scopeKey,
          actor: 'A',
          op: 'settle',
          outcome: 'ok',
          attemptId: 'att-1',
          expectedRevision: 'rev-stale',
          persistedRevision: 'rev-2',
          persistedStatus: 'confirmed',
          ownershipKey,
        },
        {
          seq: 4,
          kind: 'ownership',
          scopeKey,
          actor: 'A',
          action: 'release',
          attemptId: 'att-1',
          ownershipKey,
          held: false,
        },
      ]

      const failures = verifyProtocolFacts('control-stale-terminal-revision', facts)
      expect(failures).toEqual([
        `trace "control-stale-terminal-revision" fact #3: successful terminal settle (attempt "att-1", expectedRevision "rev-stale", ownershipKey "${ownershipKey}", requestId "<omitted>") did not match active claim (attempt "att-1", revision "rev-1", ownershipKey "${ownershipKey}", requestId "<omitted>")`,
      ])
    })

    it('rejects an unmatched terminal clear while a claim is active', () => {
      const scopeKey = 'proto:control-unmatched-terminal-clear'
      const ownershipKey = dispatchOwnershipKey(scopeKey, 'att-1')
      const facts: readonly ProtocolBoundaryFact[] = [
        {
          seq: 1,
          kind: 'ownership',
          scopeKey,
          actor: 'A',
          action: 'acquire',
          attemptId: 'att-1',
          ownershipKey,
          held: true,
        },
        {
          seq: 2,
          kind: 'store-op',
          scopeKey,
          actor: 'A',
          op: 'claim',
          outcome: 'ok',
          attemptId: 'att-1',
          persistedRevision: 'rev-1',
          persistedStatus: 'pending',
          ownershipKey,
        },
        {
          seq: 3,
          kind: 'store-op',
          scopeKey,
          actor: 'A',
          op: 'clear',
          outcome: 'ok',
          attemptId: 'att-1',
          expectedRevision: 'rev-stale',
          persistedStatus: 'none',
          ownershipKey,
        },
        {
          seq: 4,
          kind: 'ownership',
          scopeKey,
          actor: 'A',
          action: 'release',
          attemptId: 'att-1',
          ownershipKey,
          held: false,
        },
      ]

      const failures = verifyProtocolFacts('control-unmatched-terminal-clear', facts)
      expect(failures).toEqual([
        `trace "control-unmatched-terminal-clear" fact #3: successful terminal clear (attempt "att-1", expectedRevision "rev-stale", ownershipKey "${ownershipKey}", requestId "<omitted>") did not match active claim (attempt "att-1", revision "rev-1", ownershipKey "${ownershipKey}", requestId "<omitted>")`,
      ])
    })

    it('rejects nonterminal settle persisting pending and keeps the claim revision unchanged', () => {
      const scopeKey = 'proto:control-nonterminal-invalid-status'
      const ownershipKey = dispatchOwnershipKey(scopeKey, 'att-1')
      const facts: readonly ProtocolBoundaryFact[] = [
        {
          seq: 1,
          kind: 'ownership',
          scopeKey,
          actor: 'A',
          action: 'acquire',
          attemptId: 'att-1',
          ownershipKey,
          held: true,
        },
        {
          seq: 2,
          kind: 'store-op',
          scopeKey,
          actor: 'A',
          op: 'claim',
          outcome: 'ok',
          attemptId: 'att-1',
          persistedRevision: 'rev-1',
          persistedStatus: 'pending',
          ownershipKey,
        },
        {
          seq: 3,
          kind: 'store-op',
          scopeKey,
          actor: 'A',
          op: 'settle',
          outcome: 'ok',
          attemptId: 'att-1',
          expectedRevision: 'rev-1',
          persistedRevision: 'rev-2',
          persistedStatus: 'pending',
          ownershipKey,
        },
        {
          seq: 4,
          kind: 'remote-accept',
          scopeKey,
          actor: 'A',
          attemptId: 'att-1',
          revision: 'rev-2',
          ownershipKey,
          requestId: 'req-1',
        },
        {
          seq: 5,
          kind: 'ownership',
          scopeKey,
          actor: 'A',
          action: 'release',
          attemptId: 'att-1',
          ownershipKey,
          held: false,
        },
      ]

      const failures = verifyProtocolFacts('control-nonterminal-invalid-status', facts)
      expect(failures).toEqual([
        'trace "control-nonterminal-invalid-status" fact #3: successful settle persisted invalid status "pending" (expected confirmed, rejected, or uncertain)',
        `trace "control-nonterminal-invalid-status" fact #4: remote-accept for attempt "att-1" (revision "rev-2", ownershipKey "${ownershipKey}", requestId "req-1") had no matching prior claim`,
      ])
    })
  })

  describe('strict conformance harness negative self-tests', () => {
    it('enforces final non-held ownership even when expect.context is empty', async () => {
      const emptyCtxTrace: RecordedProtocolTrace = {
        name: 'empty-final-context',
        source: SOURCE,
        jsonl: [
          JSON.stringify({
            format: 'stately.trace.v1',
            name: 'empty-final-context',
            source: SOURCE,
          }),
          JSON.stringify({
            seq: 1,
            event: { type: 'OWNERSHIP_ACQUIRED_A' },
            expect: { ignored: false, context: {} },
          }),
        ].join('\n'),
      }
      const res = await verifyProtocolTraces({ traces: [emptyCtxTrace] })
      expect(res.ok).toBe(false)
      expect(res.failures.some((msg) => msg.includes('omitted holdsA="no"'))).toBe(true)
      expect(res.failures.some((msg) => msg.includes('omitted holdsB="no"'))).toBe(true)
    })
    it('rejects unknown events and unexplored payloads', async () => {
      const unknownEventTrace: RecordedProtocolTrace = {
        name: 'unknown-event',
        source: SOURCE,
        jsonl: [
          JSON.stringify({ format: 'stately.trace.v1', name: 'unknown-event', source: SOURCE }),
          JSON.stringify({
            seq: 1,
            event: { type: 'BOGUS_UNMODELED_EVENT' },
            expect: {
              ignored: true,
              context: { recordStatus: 'none', holdsA: 'no', holdsB: 'no' },
            },
          }),
        ].join('\n'),
      }
      const res = await verifyProtocolTraces({ traces: [unknownEventTrace] })
      expect(res.ok).toBe(false)
      expect(res.failures.some((msg) => msg.includes('unknown-event'))).toBe(true)
    })

    it('rejects incomplete traces (empty steps or unclosed active dispatch in JSONL)', async () => {
      const emptyTrace: RecordedProtocolTrace = {
        name: 'empty-trace',
        source: SOURCE,
        jsonl: JSON.stringify({ format: 'stately.trace.v1', name: 'empty-trace', source: SOURCE }),
      }
      const emptyRes = await verifyProtocolTraces({ traces: [emptyTrace] })
      expect(emptyRes.ok).toBe(false)
      expect(emptyRes.failures.some((msg) => msg.includes('contains 0 steps'))).toBe(true)

      const unclosedTrace: RecordedProtocolTrace = {
        name: 'unclosed-active-dispatch',
        source: SOURCE,
        jsonl: [
          JSON.stringify({
            format: 'stately.trace.v1',
            name: 'unclosed-active-dispatch',
            source: SOURCE,
          }),
          JSON.stringify({
            seq: 1,
            event: { type: 'OWNERSHIP_ACQUIRED_A' },
            expect: {
              in: ['workerA.holding'],
              context: { recordStatus: 'none', holdsA: 'yes', holdsB: 'no' },
              ignored: false,
            },
          }),
        ].join('\n'),
      }
      const unclosedRes = await verifyProtocolTraces({ traces: [unclosedTrace] })
      expect(unclosedRes.ok).toBe(false)
      expect(unclosedRes.failures.some((msg) => msg.includes('open activeHolder="A"'))).toBe(true)
    })

    it('rejects a trace suite missing required fault paths', async () => {
      const backend = createMemoryBackend()
      const partial = await runFailedClaimScenario(backend)
      const res = await verifyProtocolTraces({
        traces: [partial],
        requiredFaultPaths: ALL_REQUIRED_FAULT_PATHS,
      })
      expect(res.ok).toBe(false)
      expect(res.missingFaultPaths).toContain('live-reconcile-rejected')
      expect(res.missingFaultPaths).toContain('remote-commit-after-frame-loss')
      expect(res.missingFaultPaths).toContain('stale-ack-rejected')
    })

    it('rejects a divergent trace that accepts live reconcile during active dispatch', async () => {
      const steps = [
        {
          seq: 1,
          event: { type: 'OWNERSHIP_ACQUIRED_A' },
          expect: {
            in: ['workerA.holding'],
            context: {
              recordStatus: 'none' as const,
              holdsA: 'yes' as const,
              holdsB: 'no' as const,
            },
            ignored: false,
          },
        },
        {
          seq: 2,
          event: { type: 'CLAIM_A' },
          expect: {
            in: ['workerA.claimed'],
            context: {
              recordStatus: 'pending' as const,
              holdsA: 'yes' as const,
              holdsB: 'no' as const,
            },
            ignored: false,
          },
        },
        {
          seq: 3,
          event: { type: 'RECONCILE_CONFIRM_B', token: 'match' as const },
          expect: {
            context: {
              recordStatus: 'confirmed' as const,
              holdsA: 'yes' as const,
              holdsB: 'no' as const,
            },
            ignored: false,
          },
        },
      ]
      const badTrace: RecordedProtocolTrace = {
        name: 'divergent-live-reconcile',
        source: SOURCE,
        jsonl: [
          JSON.stringify({
            format: 'stately.trace.v1',
            name: 'divergent-live-reconcile',
            source: SOURCE,
          }),
          ...steps.map((s) => JSON.stringify(s)),
        ].join('\n'),
      }
      const res = await verifyProtocolTraces({ traces: [badTrace] })
      expect(res.ok).toBe(false)
      expect(res.failures.some((msg) => msg.includes('diverges'))).toBe(true)
    })
  })
})

// `store.data` shares each backend's CasKv with journal claims under the reserved `d/` prefix.
describe('JournalDataStore conformance across journal backends (M2)', () => {
  const dataBackends: readonly { readonly label: string; readonly make: () => BackendFixture }[] = [
    { label: 'memory', make: createMemoryBackend },
    { label: 'node-sqlite', make: createSqliteBackend },
    { label: 'indexeddb', make: createIndexedDbBackend },
    { label: 'expo-sqlite', make: createExpoSqliteBackend },
    { label: 'cross-handle-kv-locks', make: createCrossHandleKvLocksBackend },
  ]

  function requireData(store: JournalStore): JournalDataStore {
    if (store.data === undefined) {
      throw new Error('Journal backend does not expose store.data')
    }
    return store.data
  }

  const claimAt = (store: JournalStore, scopeKey: string) =>
    store.claim({
      scopeKey,
      attemptId: `att:${scopeKey}`,
      nextRevision: `rev:${scopeKey}`,
      payload: { scopeKey },
      stepIndex: 0,
      steps: [],
      nowMs: 1700000000000,
    })

  for (const { label, make } of dataBackends) {
    it(`isolates d/ data keys from claim keys (${label})`, async () => {
      const backend = make()
      try {
        const storeA = backend.createHandleA()
        const data = requireData(storeA)
        const put = await data.putData('order:1', { kind: 'data' }, { ifMatch: null })
        expect(await storeA.read('order:1')).toBeNull()
        expect(await storeA.list('')).toEqual([])

        const claimed = await claimAt(storeA, 'order:1')
        await expect(claimAt(storeA, 'd/order:1')).rejects.toBeInstanceOf(CheckpointWriteError)
        await expect(storeA.read('d/order:1')).rejects.toBeInstanceOf(CheckpointWriteError)

        const storeB = backend.createHandleB()
        expect((await storeB.list('')).map((record) => record.scopeKey)).toEqual(['order:1'])
        expect(await storeB.read('order:1')).toEqual(claimed)
        expect(await requireData(storeB).listData('')).toEqual([
          { status: 'ok', key: 'order:1', value: { kind: 'data' }, revision: put.revision },
        ])

        await requireData(storeB).deleteData('order:1', { ifMatch: put.revision })
        expect(await data.getData('order:1')).toBeNull()
        expect(await storeA.read('order:1')).toEqual(claimed)
      } finally {
        await backend.cleanup()
      }
    })

    it(`round-trips values exactly when survivesEncoding holds and rejects lossy values (${label})`, async () => {
      const backend = make()
      try {
        const data = requireData(backend.createHandleA())
        const exact = {
          text: 'line\nbreak "quoted" \u00e9\u{1F600}',
          empty: '',
          numbers: [0, -1, 1.5, Number.MAX_SAFE_INTEGER],
          nested: { flag: false, none: null, list: [[], {}] },
        }
        const withOmittedUndefined = { kept: 1, dropped: undefined }
        expect(survivesEncoding(exact, JSON.parse(JSON.stringify(exact)))).toBe(true)
        const exactPut = await data.putData('exact', exact)
        const omittedPut = await data.putData('omitted', withOmittedUndefined)

        const reader = requireData(backend.createHandleB())
        const loaded = await reader.getData<typeof exact>('exact')
        expect(loaded).toEqual({
          status: 'ok',
          key: 'exact',
          value: exact,
          revision: exactPut.revision,
        })
        expect(loaded?.status === 'ok' && survivesEncoding(exact, loaded.value)).toBe(true)
        expect(await reader.getData('omitted')).toEqual({
          status: 'ok',
          key: 'omitted',
          value: { kept: 1 },
          revision: omittedPut.revision,
        })

        const lossy: readonly unknown[] = [
          Number.NaN,
          -0,
          { at: new Date(0) },
          [1, undefined],
          new Map([['a', 1]]),
        ]
        for (const value of lossy) {
          expect(survivesEncoding(value, JSON.parse(JSON.stringify(value) ?? 'null'))).toBe(false)
          await expect(data.putData('lossy', value)).rejects.toBeInstanceOf(CheckpointWriteError)
        }
        expect(await reader.getData('lossy')).toBeNull()
      } finally {
        await backend.cleanup()
      }
    })
  }
})
