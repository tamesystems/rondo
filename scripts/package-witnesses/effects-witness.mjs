// Packed-tarball consumer witness suite for @tamesystems/durable-effects and subpaths
// (/testing, /node-sqlite, /indexeddb, /expo-sqlite). Covers all 58 runtime exports.

import { join } from 'node:path'

/**
 * @typedef {{
 *   readonly ok: (value: unknown, message?: string) => void
 *   readonly equal: (actual: unknown, expected: unknown, message?: string) => void
 *   readonly notEqual: (actual: unknown, expected: unknown, message?: string) => void
 *   readonly deepEqual: (actual: unknown, expected: unknown, message?: string) => void
 *   readonly match: (value: string, regExp: RegExp, message?: string) => void
 *   readonly throws: (fn: () => unknown, error?: unknown) => void
 *   readonly rejects: (fn: () => Promise<unknown>, error?: unknown) => Promise<void>
 * }} AssertLike
 *
 * @typedef {{
 *   readonly consumerDir: string
 *   readonly importPackage: (specifier: string) => Promise<Record<string, unknown>>
 *   readonly createTempDir: (prefix?: string) => string
 *   readonly assert: AssertLike
 * }} WitnessCtx
 *
 * @typedef {{
 *   readonly id: string
 *   readonly symbols: readonly string[]
 *   readonly positive: (ctx: WitnessCtx) => void | Promise<void>
 *   readonly negativeControl: (ctx: WitnessCtx) => void | Promise<void>
 * }} WitnessDef
 *
 * @typedef {(def: WitnessDef) => WitnessDef} DefineWitness
 *
 * @typedef {{
 *   readonly lockName: string
 *   readonly ownerId: string
 *   readonly fenceToken: string
 * }} FenceLike
 *
 * @typedef {{
 *   request: <T>(
 *     name: string,
 *     opts: { readonly mode?: 'exclusive' | 'shared'; readonly ifAvailable?: boolean },
 *     callback: (lock: unknown) => T | Promise<T>,
 *   ) => Promise<T>
 * }} LockManagerLike
 *
 * @typedef {{
 *   readonly hold: <T>(key: string, work: (signal?: unknown, fence?: FenceLike) => Promise<T>) => Promise<T>
 *   readonly isHeld: (key: string) => boolean | Promise<boolean>
 * }} OwnershipLike
 *
 * @typedef {{
 *   readonly status: string
 *   readonly revision?: string | null
 * }} CasResultLike
 *
 * @typedef {{
 *   readonly value: string
 *   readonly revision: string
 * }} CasValueLike
 *
 * @typedef {{
 *   readonly key: string
 *   readonly value: string
 *   readonly revision: string
 * }} CasEntryLike
 *
 * @typedef {{
 *   readonly get: (key: string) => Promise<CasValueLike | null>
 *   readonly list: (prefix: string) => Promise<readonly CasEntryLike[]>
 *   readonly cas: (key: string, expected: string | null, value: string | null, opts?: Record<string, unknown>) => Promise<CasResultLike>
 * }} CasKvLike
 *
 * @typedef {CasKvLike & { readonly close: () => Promise<void> }} ClosableCasKvLike
 * @typedef {CasKvLike & { readonly tableName: string }} ExpoCasKvLike
 * @typedef {CasKvLike & {
 *   readonly seedRaw: (key: string, value: string) => CasValueLike
 *   readonly snapshotRaw: (key: string) => CasValueLike | null
 * }} MemoryCasKvLike
 *
 * @typedef {{
 *   readonly get: (key: string) => Promise<CasEntryLike | null>
 *   readonly list: (prefix: string) => Promise<readonly CasEntryLike[]>
 *   readonly cas: (key: string, expected: string | null, value: string | null, opts?: { readonly nextRevision?: string }) => Promise<boolean>
 * }} CasKeyValueStorageLike
 *
 * @typedef {{
 *   readonly getItem: (key: string) => string | null
 *   readonly setItem: (key: string, value: string) => void
 *   readonly removeItem: (key: string) => void
 *   readonly keys: () => readonly string[]
 * }} KvStorageLike
 *
 * @typedef {{
 *   readonly schemaVersion: number
 *   readonly scopeKey: string
 *   readonly attemptId: string
 *   readonly revision: string
 *   readonly status: string
 *   readonly stepIndex: number
 *   readonly steps: readonly unknown[]
 *   readonly payload: unknown
 *   readonly output?: unknown
 *   readonly quarantineReason?: string
 *   readonly createdAtMs: number
 *   readonly updatedAtMs: number
 * }} RecordLike
 *
 * @typedef {{
 *   readonly durability: string
 *   readonly ownership: OwnershipLike
 *   readonly read: (scopeKey: string) => Promise<RecordLike | null>
 *   readonly list: (prefix?: string) => Promise<readonly RecordLike[]>
 * }} JournalStoreLike
 *
 * @typedef {JournalStoreLike & { readonly close: () => Promise<void> }} ClosableStoreLike
 * @typedef {JournalStoreLike & {
 *   readonly seedRawRecord: (scopeKey: string, rawJson: string) => void
 *   readonly snapshotRaw: (scopeKey: string) => string | undefined
 *   readonly seedRawData: (key: string, rawJson: string) => void
 *   readonly snapshotRawData: (key: string) => string | undefined
 * }} MemoryStoreLike
 * @typedef {JournalStoreLike & {
 *   readonly events: readonly unknown[]
 *   readonly clearEvents: () => void
 * }} TracingStoreLike
 *
 * @typedef {{
 *   readonly putData: (key: string, value: unknown, opts?: { readonly ifMatch?: string | null }) => Promise<{ readonly key: string; readonly revision: string }>
 *   readonly getData: (key: string) => Promise<{ readonly status: string; readonly value?: unknown } | null>
 *   readonly deleteData: (key: string, opts?: { readonly ifMatch?: string | null }) => Promise<void>
 * }} DataStoreLike
 *
 * @typedef {{ readonly code: string; readonly message: string }} CodedErrorLike
 * @typedef {{ readonly outcome: string; readonly record: RecordLike }} EffectResultLike
 * @typedef {{ readonly verdict: string; readonly released: boolean }} VerdictResultLike
 * @typedef {{ readonly outcome: string }} DraftResultLike
 * @typedef {{ readonly ok: boolean }} AuthCheckLike
 *
 * @typedef {{
 *   readonly AttemptConflictError: new (msg: string, opts?: Record<string, unknown>) => CodedErrorLike
 *   readonly isAttemptConflictError: (v: unknown) => boolean
 *   readonly CheckpointWriteError: new (msg: string, opts?: Record<string, unknown>) => CodedErrorLike
 *   readonly isCheckpointWriteError: (v: unknown) => boolean
 *   readonly DurabilityPolicyError: new (msg: string, opts?: Record<string, unknown>) => CodedErrorLike
 *   readonly isDurabilityPolicyError: (v: unknown) => boolean
 *   readonly QuarantinedRecordError: new (scope: string, reason: string, opts?: Record<string, unknown>) => CodedErrorLike
 *   readonly isQuarantinedRecordError: (v: unknown) => boolean
 *   readonly canonicalJson: (v: unknown) => string
 *   readonly canonicalizeJsonValue: (v: unknown) => unknown
 *   readonly parseWireJsonValue: (v: unknown, opts?: Record<string, unknown>) => unknown
 *   readonly freezeCanonicalJson: <T>(v: T) => T
 *   readonly deepFreezeValue: <T>(v: T) => T
 *   readonly fnv1aHex: (s: string) => string
 *   readonly stableHash64: (s: string, domain?: string) => string
 *   readonly stableBytesDigest: (bytes: Uint8Array) => string
 *   readonly computeOpaqueCasRevision: (val: string, nonce?: number | string) => string
 *   readonly JOURNAL_RECORD_VERSION: number
 *   readonly encodeJournalRecord: (rec: unknown) => string
 *   readonly decodeJournalRecord: (scope: string, raw: string) => RecordLike
 *   readonly buildQuarantinedRecord: (scope: string, reason: string, raw: string) => RecordLike
 *   readonly isBlockingStatus: (status: string) => boolean
 *   readonly canSettleTransition: (from: string, to: string) => boolean
 *   readonly dispatchOwnershipKey: (scope: string, attemptId: string) => string
 *   readonly createInProcessDispatchOwnership: () => OwnershipLike
 *   readonly createLockManagerDispatchOwnership: (opts: { readonly locks: () => LockManagerLike | undefined; readonly lockPrefix: string }) => OwnershipLike
 *   readonly extractDispatchLockFence: (lock: unknown, fallback: string) => FenceLike | undefined
 *   readonly checkClaimedAttemptAuthority: (v: unknown) => AuthCheckLike
 *   readonly isClaimedAttempt: (v: unknown) => boolean
 *   readonly consumeClaimedAttempt: (v: unknown) => boolean
 *   readonly adaptCasKeyValueStorageToCasKv: (storage: CasKeyValueStorageLike) => CasKvLike
 *   readonly createJournalDataStore: (kv: CasKvLike) => DataStoreLike
 *   readonly createJournalStore: (kv: CasKvLike, own: OwnershipLike, durability: string) => JournalStoreLike
 *   readonly createKeyValueCasKv: (opts: { readonly storage: KvStorageLike | (() => KvStorageLike | undefined) }) => CasKvLike
 *   readonly createKeyValueJournalStore: (opts: { readonly storage: KvStorageLike | (() => KvStorageLike | undefined) }) => JournalStoreLike
 *   readonly createCasKeyValueJournalStore: (opts: { readonly storage: CasKeyValueStorageLike; readonly locks?: LockManagerLike }) => JournalStoreLike
 *   readonly runDurableEffect: (opts: Record<string, unknown>) => Promise<EffectResultLike>
 *   readonly reconcileAttempt: (opts: Record<string, unknown>) => Promise<VerdictResultLike>
 *   readonly attestAttempt: (opts: Record<string, unknown>) => Promise<VerdictResultLike>
 *   readonly releaseTerminalRecord: (opts: Record<string, unknown>) => Promise<boolean>
 *   readonly isNotSentError: (v: unknown) => boolean
 *   readonly submitDurably: (opts: Record<string, unknown>) => Promise<DraftResultLike>
 *   readonly runDurableDraftEffect: (opts: Record<string, unknown>) => Promise<DraftResultLike>
 * }} EffectsMod
 *
 * @typedef {{
 *   readonly createMemoryCasKv: () => MemoryCasKvLike
 *   readonly createMemoryJournalStore: () => MemoryStoreLike
 *   readonly createFaultyJournalStore: (inner: JournalStoreLike, faults: Record<string, unknown>) => JournalStoreLike
 *   readonly createTracingJournalStore: (inner: JournalStoreLike, opts?: Record<string, unknown>) => TracingStoreLike
 *   readonly getCasKvConformanceCases: (factory: () => CasKvLike) => readonly unknown[]
 *   readonly getJournalStoreConformanceCases: (factory: () => JournalStoreLike) => readonly unknown[]
 *   readonly runCasKvConformance: (name: string, factory: () => CasKvLike) => Promise<{ readonly passed: number }>
 *   readonly runJournalStoreConformance: (name: string, factory: () => JournalStoreLike) => Promise<{ readonly passed: number }>
 * }} TestingMod
 *
 * @typedef {{
 *   readonly createNodeSqliteCasKv: (opts: Record<string, unknown>) => ClosableCasKvLike
 *   readonly createNodeSqliteJournalStore: (opts: Record<string, unknown>) => ClosableStoreLike
 * }} NodeSqliteMod
 *
 * @typedef {{
 *   readonly createIndexedDbCasKv: (opts: Record<string, unknown>) => ClosableCasKvLike
 *   readonly createIndexedDbJournalStore: (opts: Record<string, unknown>) => ClosableStoreLike
 * }} IndexedDbMod
 *
 * @typedef {{
 *   readonly createExpoSqliteCasKv: (db: ExpoDbLike, opts?: Record<string, unknown>) => ExpoCasKvLike
 *   readonly createExpoSqliteJournalStore: (db: ExpoDbLike, opts?: Record<string, unknown>) => JournalStoreLike
 *   readonly openExpoSqliteJournalStore: (name: string) => Promise<JournalStoreLike>
 * }} ExpoSqliteMod
 *
 * @typedef {{
 *   readonly result: unknown
 *   onsuccess: ((event: unknown) => void) | null
 *   onerror: ((event: unknown) => void) | null
 * }} FakeIdbReq
 *
 * @typedef {{
 *   readonly execAsync: (sql: string) => Promise<void>
 *   readonly getAllAsync: (sql: string, ...params: readonly (string | number)[]) => Promise<readonly unknown[]>
 *   readonly runAsync: (sql: string, ...params: readonly (string | number)[]) => Promise<unknown>
 * }} ExpoTxnLike
 *
 * @typedef {ExpoTxnLike & {
 *   readonly withTransactionAsync: (run: () => Promise<void>) => Promise<void>
 *   readonly withExclusiveTransactionAsync: (run: (txn: ExpoTxnLike) => Promise<void>) => Promise<void>
 * }} ExpoDbLike
 */

const EFFECTS_SPEC = '@tamesystems/durable-effects'
const TESTING_SPEC = '@tamesystems/durable-effects/testing'
const NODE_SQLITE_SPEC = '@tamesystems/durable-effects/node-sqlite'
const INDEXEDDB_SPEC = '@tamesystems/durable-effects/indexeddb'
const EXPO_SQLITE_SPEC = '@tamesystems/durable-effects/expo-sqlite'

/**
 * @param {WitnessCtx} ctx
 * @returns {Promise<EffectsMod>}
 */
async function loadEffects(ctx) {
  return /** @type {EffectsMod} */ (/** @type {unknown} */ (await ctx.importPackage(EFFECTS_SPEC)))
}

/**
 * @param {WitnessCtx} ctx
 * @returns {Promise<TestingMod>}
 */
async function loadTesting(ctx) {
  return /** @type {TestingMod} */ (/** @type {unknown} */ (await ctx.importPackage(TESTING_SPEC)))
}

/**
 * @param {WitnessCtx} ctx
 * @returns {Promise<NodeSqliteMod>}
 */
async function loadNodeSqlite(ctx) {
  return /** @type {NodeSqliteMod} */ (
    /** @type {unknown} */ (await ctx.importPackage(NODE_SQLITE_SPEC))
  )
}

/**
 * @param {WitnessCtx} ctx
 * @returns {Promise<IndexedDbMod>}
 */
async function loadIndexedDb(ctx) {
  return /** @type {IndexedDbMod} */ (
    /** @type {unknown} */ (await ctx.importPackage(INDEXEDDB_SPEC))
  )
}

/**
 * @param {WitnessCtx} ctx
 * @returns {Promise<ExpoSqliteMod>}
 */
async function loadExpoSqlite(ctx) {
  return /** @type {ExpoSqliteMod} */ (
    /** @type {unknown} */ (await ctx.importPackage(EXPO_SQLITE_SPEC))
  )
}

/**
 * @param {{ readonly ownerId?: string; readonly fenceToken?: string }} [options]
 * @returns {LockManagerLike}
 */
function createStrictFakeLocks(options = {}) {
  /** @type {Set<string>} */
  const held = new Set()
  return {
    async request(name, opts, callback) {
      if ((opts?.ifAvailable === true && held.has(name)) || held.has(name)) {
        return await callback(null)
      }
      held.add(name)
      try {
        const lock =
          options.ownerId !== undefined
            ? { name, ownerId: options.ownerId, fenceToken: options.fenceToken ?? 'fence-1' }
            : { name }
        return await callback(lock)
      } finally {
        held.delete(name)
      }
    },
  }
}

/**
 * @param {{ readonly throwOnCas?: Error }} [options]
 * @returns {CasKeyValueStorageLike}
 */
function createFakeCasStorage(options = {}) {
  /** @type {Map<string, { readonly value: string; readonly revision: string }>} */
  const map = new Map()
  return {
    async get(key) {
      const entry = map.get(key)
      return entry === undefined ? null : { key, ...entry }
    },
    async list(prefix) {
      /** @type {CasEntryLike[]} */
      const out = []
      for (const [key, entry] of map.entries()) {
        if (key.startsWith(prefix)) {
          out.push({ key, ...entry })
        }
      }
      return out
    },
    async cas(key, expectedRevision, value, mutOpts) {
      if (options.throwOnCas !== undefined) {
        throw options.throwOnCas
      }
      const cur = map.get(key)
      const curRev = cur === undefined ? null : cur.revision
      if (expectedRevision !== curRev) {
        return false
      }
      if (value === null) {
        map.delete(key)
      } else {
        map.set(key, { value, revision: mutOpts?.nextRevision ?? `rev-${map.size + 1}` })
      }
      return true
    },
  }
}

/**
 * @returns {KvStorageLike}
 */
function createFakeKvStorage() {
  /** @type {Map<string, string>} */
  const map = new Map()
  return {
    getItem(key) {
      const value = map.get(key)
      return value === undefined ? null : value
    },
    setItem(key, value) {
      map.set(key, value)
    },
    removeItem(key) {
      map.delete(key)
    },
    keys() {
      return Array.from(map.keys())
    },
  }
}

/**
 * @param {Map<string, unknown>} backing
 * @param {'readonly' | 'readwrite'} mode
 * @param {'strict' | 'relaxed' | 'default' | null} durability
 * @param {{ failNext: boolean }} failWriteRef
 * @returns {Record<string, unknown>}
 */
function makeFakeIdbTx(backing, mode, durability, failWriteRef) {
  let aborted = false
  const staged = new Map(backing)
  let pendingReads = 0
  /** @type {{ durability?: string; error?: unknown; oncomplete: ((e: unknown) => void) | null; onerror: ((e: unknown) => void) | null; onabort: ((e: unknown) => void) | null; abort: () => void; objectStore: () => Record<string, unknown> }} */
  const tx = {
    ...(durability !== null ? { durability } : {}),
    oncomplete: null,
    onerror: null,
    onabort: null,
    abort() {
      aborted = true
      queueMicrotask(() => tx.onabort?.({}))
    },
    objectStore() {
      const finishRead = () => {
        pendingReads -= 1
        if (mode === 'readonly' && !aborted && pendingReads === 0) {
          queueMicrotask(() => {
            if (!aborted && pendingReads === 0) {
              tx.oncomplete?.({})
            }
          })
        }
      }
      /** @param {FakeIdbReq} req */
      const commit = (req) => {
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
      }
      return {
        /** @param {string} key */
        get(key) {
          pendingReads += 1
          /** @type {FakeIdbReq} */
          const req = { result: staged.get(key), onsuccess: null, onerror: null }
          queueMicrotask(() => {
            req.onsuccess?.({})
            finishRead()
          })
          return req
        },
        getAllKeys() {
          pendingReads += 1
          /** @type {FakeIdbReq} */
          const req = { result: Array.from(staged.keys()), onsuccess: null, onerror: null }
          queueMicrotask(() => {
            req.onsuccess?.({})
            finishRead()
          })
          return req
        },
        /**
         * @param {unknown} value
         * @param {string | undefined} key
         */
        put(value, key) {
          /** @type {FakeIdbReq} */
          const req = { result: key, onsuccess: null, onerror: null }
          if (failWriteRef.failNext) {
            failWriteRef.failNext = false
            aborted = true
            queueMicrotask(() => {
              tx.error = Object.assign(new Error('QuotaExceededError'), {
                name: 'QuotaExceededError',
              })
              tx.onabort?.({})
            })
            return req
          }
          if (key !== undefined) {
            staged.set(key, value)
          }
          commit(req)
          return req
        },
        /** @param {string} key */
        delete(key) {
          /** @type {FakeIdbReq} */
          const req = { result: undefined, onsuccess: null, onerror: null }
          staged.delete(key)
          commit(req)
          return req
        },
      }
    },
  }
  return tx
}

/**
 * @param {'strict' | 'relaxed' | 'default' | null} [durability]
 * @returns {{ readonly factory: Record<string, unknown>; readonly locks: LockManagerLike; readonly failWriteRef: { failNext: boolean } }}
 */
function createStrictFakeIdb(durability = 'strict') {
  /** @type {Map<string, Map<string, unknown>>} */
  const stores = new Map()
  /** @type {Map<string, unknown>} */
  const records = new Map()
  const failWriteRef = { failNext: false }
  const factory = {
    open() {
      const db = {
        objectStoreNames: {
          /** @param {string} name */
          contains: (name) => stores.has(name),
        },
        /** @param {string} name */
        createObjectStore(name) {
          if (!stores.has(name)) {
            stores.set(name, records)
          }
          return {
            get: () => ({ result: undefined, onsuccess: null, onerror: null }),
            put: () => ({ result: undefined, onsuccess: null, onerror: null }),
            delete: () => ({ result: undefined, onsuccess: null, onerror: null }),
          }
        },
        /**
         * @param {string | readonly string[]} storeNames
         * @param {'readonly' | 'readwrite'} [mode]
         */
        transaction(storeNames, mode = 'readonly') {
          const name = Array.isArray(storeNames) ? String(storeNames[0] ?? '') : String(storeNames)
          const backing = stores.get(name) ?? records
          return makeFakeIdbTx(backing, mode, durability, failWriteRef)
        },
        close() {},
      }
      /** @type {{ result: unknown; onsuccess: ((e: unknown) => void) | null; onerror: ((e: unknown) => void) | null; onupgradeneeded: ((e: unknown) => void) | null; onblocked: ((e: unknown) => void) | null }} */
      const openReq = {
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
  return { factory, locks: createStrictFakeLocks(), failWriteRef }
}

/**
 * @param {Map<string, { readonly record_json: string; readonly updated_at_ms: number; readonly write_seq: number }>} map
 * @param {string} sql
 * @param {readonly (string | number)[]} params
 * @returns {readonly unknown[]}
 */
function queryFakeExpoRows(map, sql, params) {
  if (sql.includes('pragma_table_info')) {
    return [{ n: 1 }]
  }
  if (sql.includes('SELECT scope_key, record_json')) {
    const prefix = params.length > 0 ? String(params[0] ?? '') : ''
    return Array.from(map.entries())
      .filter(([k]) => k.startsWith(prefix))
      .sort(([a], [b]) => (a < b ? -1 : Number(a > b)))
      .map(([scope_key, row]) => ({
        scope_key,
        record_json: row.record_json,
        updated_at_ms: row.updated_at_ms,
        write_seq: row.write_seq,
      }))
  }
  if (sql.includes('SELECT record_json')) {
    const row = map.get(String(params[0] ?? ''))
    return row === undefined
      ? []
      : [
          {
            record_json: row.record_json,
            updated_at_ms: row.updated_at_ms,
            write_seq: row.write_seq,
          },
        ]
  }
  return []
}

/**
 * @param {string | number | undefined} json
 * @param {string | number | undefined} updatedAtMs
 * @param {string | number | undefined} writeSeq
 */
function fakeExpoRow(json, updatedAtMs, writeSeq) {
  return {
    record_json: String(json ?? ''),
    updated_at_ms: Number(updatedAtMs ?? 0),
    write_seq: Number(writeSeq ?? 0),
  }
}

/**
 * @param {{ readonly journalMode?: string; readonly synchronous?: number }} [options]
 * @returns {ExpoDbLike}
 */
function createStrictFakeExpoDb(options = {}) {
  /** @type {Map<string, { readonly record_json: string; readonly updated_at_ms: number; readonly write_seq: number }>} */
  const rows = new Map()
  /** @type {Map<string, { readonly record_json: string; readonly updated_at_ms: number; readonly write_seq: number }> | undefined} */
  let activeSnapshot
  let lastWriteSeq = 0
  const currentMap = () => activeSnapshot ?? rows
  /** @type {ExpoTxnLike} */
  const exec = {
    async execAsync() {},
    async getAllAsync(sql, ...params) {
      if (sql === 'PRAGMA journal_mode') {
        return [{ journal_mode: options.journalMode ?? 'wal' }]
      }
      if (sql === 'PRAGMA synchronous') {
        return [{ synchronous: options.synchronous ?? 2 }]
      }
      if (sql.includes('RETURNING last_seq')) {
        lastWriteSeq += 1
        return [{ last_seq: lastWriteSeq }]
      }
      return queryFakeExpoRows(currentMap(), sql, params)
    },
    async runAsync(sql, ...params) {
      const target = currentMap()
      if (sql.startsWith('INSERT INTO')) {
        target.set(String(params[0] ?? ''), fakeExpoRow(params[1], params[2], params[3]))
      } else if (sql.startsWith('UPDATE')) {
        target.set(String(params[3] ?? ''), fakeExpoRow(params[0], params[1], params[2]))
      } else if (sql.startsWith('DELETE FROM')) {
        target.delete(String(params[0] ?? ''))
      }
      return {}
    },
  }
  /**
   * @param {(txn: ExpoTxnLike) => Promise<void>} run
   * @returns {Promise<void>}
   */
  const runTxn = async (run) => {
    activeSnapshot = new Map(rows)
    try {
      await run(exec)
      rows.clear()
      for (const [k, v] of activeSnapshot.entries()) {
        rows.set(k, v)
      }
    } finally {
      activeSnapshot = undefined
    }
  }
  return {
    ...exec,
    withTransactionAsync: (run) => runTxn(() => run()),
    withExclusiveTransactionAsync: (run) => runTxn(run),
  }
}

/**
 * @param {DefineWitness} definePackageWitness
 * @returns {WitnessDef}
 */
function makeErrorsWitness(definePackageWitness) {
  return definePackageWitness({
    id: 'durable-effects-errors-and-guards',
    symbols: [
      '@tamesystems/durable-effects#AttemptConflictError',
      '@tamesystems/durable-effects#isAttemptConflictError',
      '@tamesystems/durable-effects#CheckpointWriteError',
      '@tamesystems/durable-effects#isCheckpointWriteError',
      '@tamesystems/durable-effects#DurabilityPolicyError',
      '@tamesystems/durable-effects#isDurabilityPolicyError',
      '@tamesystems/durable-effects#QuarantinedRecordError',
      '@tamesystems/durable-effects#isQuarantinedRecordError',
    ],
    async positive(ctx) {
      const fx = await loadEffects(ctx)
      const conflict = new fx.AttemptConflictError('busy', {
        scopeKey: 's1',
        existingAttemptId: 'a1',
        existingStatus: 'pending',
        expectedRevision: 'r1',
        actualRevision: 'r2',
      })
      const writeErr = new fx.CheckpointWriteError('io failed', { scopeKey: 's1' })
      const policyErr = new fx.DurabilityPolicyError('best-effort refused', {
        durability: 'best-effort',
        scopeKey: 's1',
      })
      const quarantineErr = new fx.QuarantinedRecordError('s1', 'corrupt json', {
        rawSnapshot: '{bad',
      })

      ctx.assert.equal(fx.isAttemptConflictError(conflict), true)
      ctx.assert.equal(conflict.code, 'ATTEMPT_CONFLICT')
      ctx.assert.equal(fx.isCheckpointWriteError(writeErr), true)
      ctx.assert.equal(writeErr.code, 'CHECKPOINT_WRITE_FAILED')
      ctx.assert.equal(fx.isDurabilityPolicyError(policyErr), true)
      ctx.assert.equal(policyErr.code, 'DURABILITY_POLICY_VIOLATION')
      ctx.assert.equal(fx.isQuarantinedRecordError(quarantineErr), true)
      ctx.assert.equal(quarantineErr.code, 'QUARANTINED_RECORD')
    },
    async negativeControl(ctx) {
      const fx = await loadEffects(ctx)
      const plain = new Error('plain')
      ctx.assert.equal(fx.isAttemptConflictError(plain), false)
      ctx.assert.equal(fx.isCheckpointWriteError(plain), false)
      ctx.assert.equal(fx.isDurabilityPolicyError(plain), false)
      ctx.assert.equal(fx.isQuarantinedRecordError(plain), false)
      ctx.assert.equal(fx.isAttemptConflictError(new fx.CheckpointWriteError('x')), false)
    },
  })
}

/**
 * @param {DefineWitness} definePackageWitness
 * @returns {WitnessDef}
 */
function makeCanonicalAndHashWitness(definePackageWitness) {
  return definePackageWitness({
    id: 'durable-effects-canonical-json-and-hashing',
    symbols: [
      '@tamesystems/durable-effects#canonicalJson',
      '@tamesystems/durable-effects#canonicalizeJsonValue',
      '@tamesystems/durable-effects#parseWireJsonValue',
      '@tamesystems/durable-effects#freezeCanonicalJson',
      '@tamesystems/durable-effects#deepFreezeValue',
      '@tamesystems/durable-effects#fnv1aHex',
      '@tamesystems/durable-effects#stableHash64',
      '@tamesystems/durable-effects#stableBytesDigest',
      '@tamesystems/durable-effects#computeOpaqueCasRevision',
    ],
    async positive(ctx) {
      const fx = await loadEffects(ctx)
      ctx.assert.equal(fx.canonicalJson({ b: 2, a: 1, skip: undefined }), '{"a":1,"b":2}')
      const canonical = /** @type {Record<string, unknown>} */ (
        fx.canonicalizeJsonValue({ b: 2, a: 1 })
      )
      ctx.assert.deepEqual(Object.keys(canonical), ['a', 'b'])

      const wire = /** @type {{ readonly z: readonly unknown[] }} */ (
        fx.parseWireJsonValue({ z: [1, true, null], a: 'ok' })
      )
      ctx.assert.equal(Object.isFrozen(wire), true)
      ctx.assert.equal(Object.isFrozen(wire.z), true)

      const frozen = fx.freezeCanonicalJson({ x: { y: 3 } })
      ctx.assert.equal(Object.isFrozen(frozen.x), true)

      const mutable = { nested: [1, 2] }
      fx.deepFreezeValue(mutable)
      ctx.assert.equal(Object.isFrozen(mutable.nested), true)

      ctx.assert.match(fx.fnv1aHex('hello'), /^[0-9a-f]{8}$/)
      ctx.assert.match(fx.stableHash64('hello', 'dom'), /^[0-9a-f]{16}$/)
      const bytesDigest = fx.stableBytesDigest(new Uint8Array([1, 2, 3]))
      ctx.assert.match(bytesDigest, /^fnv1a64:3:[0-9a-f]{16}$/)
      const rev1 = fx.computeOpaqueCasRevision('payload', 1)
      const rev2 = fx.computeOpaqueCasRevision('payload', 2)
      ctx.assert.match(rev1, /^cas:v1:[0-9a-f]{16}$/)
      ctx.assert.notEqual(rev1, rev2)
    },
    async negativeControl(ctx) {
      const fx = await loadEffects(ctx)
      ctx.assert.throws(() => fx.parseWireJsonValue(Number.NaN), TypeError)
      ctx.assert.throws(() => fx.parseWireJsonValue(new Date()), TypeError)
      ctx.assert.throws(() => fx.parseWireJsonValue({}, { maxDepth: 0 }), RangeError)
      ctx.assert.throws(() => fx.freezeCanonicalJson([undefined]), TypeError)

      /** @type {Record<string, unknown>} */
      const cycle = {}
      cycle['self'] = cycle
      ctx.assert.throws(() => fx.parseWireJsonValue(cycle), TypeError)
      ctx.assert.notEqual(
        fx.stableBytesDigest(new Uint8Array([1, 2, 3])),
        fx.stableBytesDigest(new Uint8Array([1, 2, 4])),
      )
    },
  })
}

/**
 * @param {DefineWitness} definePackageWitness
 * @returns {WitnessDef}
 */
function makeRecordsAndTransitionsWitness(definePackageWitness) {
  return definePackageWitness({
    id: 'durable-effects-records-and-transitions',
    symbols: [
      '@tamesystems/durable-effects#JOURNAL_RECORD_VERSION',
      '@tamesystems/durable-effects#encodeJournalRecord',
      '@tamesystems/durable-effects#decodeJournalRecord',
      '@tamesystems/durable-effects#buildQuarantinedRecord',
      '@tamesystems/durable-effects#isBlockingStatus',
      '@tamesystems/durable-effects#canSettleTransition',
    ],
    async positive(ctx) {
      const fx = await loadEffects(ctx)
      ctx.assert.equal(fx.JOURNAL_RECORD_VERSION, 1)

      const record = {
        schemaVersion: fx.JOURNAL_RECORD_VERSION,
        scopeKey: 'order:1',
        attemptId: 'att-1',
        revision: 'rev-1',
        status: 'confirmed',
        stepIndex: 0,
        steps: [],
        payload: { qty: 5 },
        output: { ok: true },
        createdAtMs: 1000,
        updatedAtMs: 1005,
      }
      const raw = fx.encodeJournalRecord(record)
      const decoded = fx.decodeJournalRecord('order:1', raw)
      ctx.assert.equal(decoded.status, 'confirmed')
      ctx.assert.equal(decoded.attemptId, 'att-1')

      const q = fx.buildQuarantinedRecord('order:2', 'corrupt payload', '{broken')
      ctx.assert.equal(q.status, 'quarantined')
      ctx.assert.equal(q.quarantineReason, 'corrupt payload')

      ctx.assert.equal(fx.isBlockingStatus('pending'), true)
      ctx.assert.equal(fx.isBlockingStatus('uncertain'), true)
      ctx.assert.equal(fx.isBlockingStatus('quarantined'), true)
      ctx.assert.equal(fx.isBlockingStatus('confirmed'), false)
      ctx.assert.equal(fx.canSettleTransition('pending', 'confirmed'), true)
      ctx.assert.equal(fx.canSettleTransition('uncertain', 'rejected'), true)
    },
    async negativeControl(ctx) {
      const fx = await loadEffects(ctx)
      const quarantined = fx.decodeJournalRecord('order:1', '{not-json')
      ctx.assert.equal(quarantined.status, 'quarantined')
      const wrongScope = fx.decodeJournalRecord(
        'order:other',
        JSON.stringify({
          schemaVersion: 1,
          scopeKey: 'order:1',
          attemptId: 'a1',
          revision: 'r1',
          status: 'confirmed',
          stepIndex: 0,
          steps: [],
          payload: {},
          createdAtMs: 1,
          updatedAtMs: 1,
        }),
      )
      ctx.assert.equal(wrongScope.status, 'quarantined')
      ctx.assert.throws(() => fx.encodeJournalRecord({ scopeKey: 'x', status: 'bogus' }), TypeError)
      ctx.assert.equal(fx.canSettleTransition('confirmed', 'rejected'), false)
      ctx.assert.equal(fx.canSettleTransition('quarantined', 'confirmed'), false)
    },
  })
}

/**
 * @param {DefineWitness} definePackageWitness
 * @returns {WitnessDef}
 */
function makeOwnershipAndClaimsWitness(definePackageWitness) {
  return definePackageWitness({
    id: 'durable-effects-ownership-and-claimed-attempts',
    symbols: [
      '@tamesystems/durable-effects#dispatchOwnershipKey',
      '@tamesystems/durable-effects#createInProcessDispatchOwnership',
      '@tamesystems/durable-effects#createLockManagerDispatchOwnership',
      '@tamesystems/durable-effects#extractDispatchLockFence',
      '@tamesystems/durable-effects#checkClaimedAttemptAuthority',
      '@tamesystems/durable-effects#isClaimedAttempt',
      '@tamesystems/durable-effects#consumeClaimedAttempt',
    ],
    async positive(ctx) {
      const [fx, testing] = await Promise.all([loadEffects(ctx), loadTesting(ctx)])
      const key = fx.dispatchOwnershipKey('order:1', 'att-1')
      ctx.assert.equal(key, 'order%3A1:att-1')

      const inProc = fx.createInProcessDispatchOwnership()
      ctx.assert.equal(inProc.isHeld(key), false)
      await inProc.hold(key, async () => {
        ctx.assert.equal(inProc.isHeld(key), true)
      })
      ctx.assert.equal(inProc.isHeld(key), false)

      const locks = createStrictFakeLocks({ ownerId: 'worker-1', fenceToken: 'tok-9' })
      const lockOwn = fx.createLockManagerDispatchOwnership({
        locks: () => locks,
        lockPrefix: 'test.',
      })
      /** @type {FenceLike | undefined} */
      let seenFence
      await lockOwn.hold(key, async (_sig, fence) => {
        seenFence = fence
        ctx.assert.equal(await lockOwn.isHeld(key), true)
      })
      ctx.assert.equal(seenFence?.ownerId, 'worker-1')
      ctx.assert.equal(seenFence?.fenceToken, 'tok-9')
      ctx.assert.equal(
        fx.extractDispatchLockFence({ ownerId: 'o1', fenceToken: 'f1' }, 'fb')?.lockName,
        'fb',
      )

      const store = testing.createMemoryJournalStore()
      /** @type {unknown} */
      let observedPermit
      await fx.runDurableEffect({
        store,
        scopeKey: 'permit:1',
        payload: { x: 1 },
        /** @param {unknown} attempt */
        dispatch: async (attempt) => {
          observedPermit = attempt
          ctx.assert.equal(fx.checkClaimedAttemptAuthority(attempt).ok, true)
          ctx.assert.equal(fx.isClaimedAttempt(attempt), true)
          ctx.assert.equal(fx.consumeClaimedAttempt(attempt), true)
          ctx.assert.equal(fx.consumeClaimedAttempt(attempt), false)
          return { outcome: 'confirmed', output: true }
        },
      })
      ctx.assert.equal(fx.isClaimedAttempt(observedPermit), false)
    },
    async negativeControl(ctx) {
      const fx = await loadEffects(ctx)
      ctx.assert.throws(() => fx.dispatchOwnershipKey('   ', 'a1'), fx.isCheckpointWriteError)

      const inProc = fx.createInProcessDispatchOwnership()
      await inProc.hold('k:1', async () => {
        await ctx.assert.rejects(
          () => inProc.hold('k:1', async () => undefined),
          fx.isCheckpointWriteError,
        )
      })

      ctx.assert.equal(fx.extractDispatchLockFence({ name: 'only-name' }, 'fb'), undefined)
      const forged = { status: 'pending', scopeKey: 's', attemptId: 'a', revision: 'r' }
      ctx.assert.equal(fx.checkClaimedAttemptAuthority(forged).ok, false)
      ctx.assert.equal(fx.isClaimedAttempt(forged), false)
      ctx.assert.equal(fx.consumeClaimedAttempt(forged), false)
    },
  })
}

/**
 * @param {DefineWitness} definePackageWitness
 * @returns {WitnessDef}
 */
function makeStoresAndAdaptersWitness(definePackageWitness) {
  return definePackageWitness({
    id: 'durable-effects-stores-and-adapters',
    symbols: [
      '@tamesystems/durable-effects#adaptCasKeyValueStorageToCasKv',
      '@tamesystems/durable-effects#createJournalDataStore',
      '@tamesystems/durable-effects#createJournalStore',
      '@tamesystems/durable-effects#createKeyValueCasKv',
      '@tamesystems/durable-effects#createKeyValueJournalStore',
      '@tamesystems/durable-effects#createCasKeyValueJournalStore',
    ],
    async positive(ctx) {
      const fx = await loadEffects(ctx)
      const casStorage = createFakeCasStorage()
      const adaptedKv = fx.adaptCasKeyValueStorageToCasKv(casStorage)
      const putRes = await adaptedKv.cas('item:1', null, 'v1')
      ctx.assert.equal(putRes.status, 'committed')

      const dataStore = fx.createJournalDataStore(adaptedKv)
      const saved = await dataStore.putData('draft:1', { qty: 3 }, { ifMatch: null })
      const loaded = await dataStore.getData('draft:1')
      ctx.assert.equal(loaded?.status, 'ok')
      if (loaded?.status === 'ok') {
        const val = /** @type {{ readonly qty: number }} */ (loaded.value)
        ctx.assert.equal(val.qty, 3)
      }
      await dataStore.deleteData('draft:1', { ifMatch: saved.revision })

      const baseStore = fx.createJournalStore(
        adaptedKv,
        fx.createInProcessDispatchOwnership(),
        'strict',
      )
      const casStore = fx.createCasKeyValueJournalStore({
        storage: createFakeCasStorage(),
        locks: createStrictFakeLocks({ ownerId: 'w1', fenceToken: 't1' }),
      })
      const kvCas = fx.createKeyValueCasKv({ storage: createFakeKvStorage() })
      ctx.assert.equal((await kvCas.cas('kv:1', null, 'hello')).status, 'committed')
      const kvStore = fx.createKeyValueJournalStore({ storage: createFakeKvStorage() })

      const resBase = await fx.runDurableEffect({
        store: baseStore,
        scopeKey: 's:base',
        payload: { n: 1 },
        dispatch: async () => ({ outcome: 'confirmed', output: 'ok' }),
      })
      const resCas = await fx.runDurableEffect({
        store: casStore,
        scopeKey: 's:cas',
        payload: { n: 2 },
        dispatch: async () => ({ outcome: 'confirmed', output: 'ok' }),
      })
      const resKv = await fx.runDurableEffect({
        store: kvStore,
        scopeKey: 's:kv',
        payload: { n: 3 },
        allowBestEffortMutations: true,
        dispatch: async () => ({ outcome: 'confirmed', output: 'ok' }),
      })
      ctx.assert.equal(resBase.outcome, 'confirmed')
      ctx.assert.equal(resCas.outcome, 'confirmed')
      ctx.assert.equal(resKv.outcome, 'confirmed')
    },
    async negativeControl(ctx) {
      const fx = await loadEffects(ctx)
      const throwingKv = fx.adaptCasKeyValueStorageToCasKv(
        createFakeCasStorage({ throwOnCas: new Error('network timeout') }),
      )
      const amb = await throwingKv.cas('k:1', null, 'v')
      ctx.assert.equal(amb.status, 'ambiguous')

      const kvStore = fx.createKeyValueJournalStore({ storage: createFakeKvStorage() })
      await ctx.assert.rejects(
        () =>
          fx.runDurableEffect({
            store: kvStore,
            scopeKey: 's:no-opt-in',
            payload: {},
            dispatch: async () => ({ outcome: 'confirmed', output: true }),
          }),
        fx.isDurabilityPolicyError,
      )

      const unavail = fx.createKeyValueJournalStore({ storage: () => undefined })
      await ctx.assert.rejects(() => unavail.read('any'), fx.isCheckpointWriteError)
    },
  })
}

/**
 * @param {DefineWitness} definePackageWitness
 * @returns {WitnessDef}
 */
function makeKernelLifecycleWitness(definePackageWitness) {
  return definePackageWitness({
    id: 'durable-effects-kernel-lifecycle',
    symbols: [
      '@tamesystems/durable-effects#runDurableEffect',
      '@tamesystems/durable-effects#reconcileAttempt',
      '@tamesystems/durable-effects#attestAttempt',
      '@tamesystems/durable-effects#releaseTerminalRecord',
    ],
    async positive(ctx) {
      const [fx, testing] = await Promise.all([loadEffects(ctx), loadTesting(ctx)])
      const store = testing.createMemoryJournalStore()

      const done = await fx.runDurableEffect({
        store,
        scopeKey: 'life:1',
        payload: { order: 1 },
        dispatch: async () => ({ outcome: 'confirmed', output: { id: 'DOC-1' } }),
      })
      ctx.assert.equal(done.outcome, 'confirmed')
      const released = await fx.releaseTerminalRecord({
        store,
        token: {
          scopeKey: 'life:1',
          attemptId: done.record.attemptId,
          revision: done.record.revision,
        },
      })
      ctx.assert.equal(released, true)
      ctx.assert.equal(await store.read('life:1'), null)

      const uncertain = await fx.runDurableEffect({
        store,
        scopeKey: 'life:2',
        payload: { order: 2 },
        dispatch: async () => ({ outcome: 'uncertain', message: 'timeout' }),
      })
      ctx.assert.equal(uncertain.outcome, 'uncertain')
      const rec = await fx.reconcileAttempt({
        store,
        scopeKey: 'life:2',
        attemptId: uncertain.record.attemptId,
        expectedRevision: uncertain.record.revision,
        reconciler: async () => ({ verdict: 'confirmed', evidence: { id: 'DOC-2' } }),
      })
      ctx.assert.equal(rec.verdict, 'confirmed')
      ctx.assert.equal(rec.released, true)

      const uncertain2 = await fx.runDurableEffect({
        store,
        scopeKey: 'life:3',
        payload: { order: 3 },
        dispatch: async () => ({ outcome: 'uncertain' }),
      })
      const attested = await fx.attestAttempt({
        store,
        token: {
          scopeKey: 'life:3',
          attemptId: uncertain2.record.attemptId,
          revision: uncertain2.record.revision,
        },
        verdict: 'absent',
      })
      ctx.assert.equal(attested.verdict, 'absent')
      ctx.assert.equal(attested.released, true)
    },
    async negativeControl(ctx) {
      const [fx, testing] = await Promise.all([loadEffects(ctx), loadTesting(ctx)])
      const store = testing.createMemoryJournalStore()
      const uncertain = await fx.runDurableEffect({
        store,
        scopeKey: 'neg:1',
        payload: { order: 9 },
        dispatch: async () => ({ outcome: 'uncertain' }),
      })
      await ctx.assert.rejects(
        () =>
          fx.runDurableEffect({
            store,
            scopeKey: 'neg:1',
            payload: { order: 9 },
            dispatch: async () => ({ outcome: 'confirmed', output: true }),
          }),
        fx.isAttemptConflictError,
      )
      await ctx.assert.rejects(
        () =>
          fx.reconcileAttempt({
            store,
            scopeKey: 'neg:1',
            attemptId: uncertain.record.attemptId,
            expectedRevision: 'wrong-revision',
            reconciler: async () => ({ verdict: 'absent' }),
          }),
        fx.isAttemptConflictError,
      )
      await ctx.assert.rejects(
        () =>
          fx.attestAttempt({
            store,
            token: {
              scopeKey: 'neg:1',
              attemptId: uncertain.record.attemptId,
              revision: 'wrong-revision',
            },
            verdict: 'confirmed',
          }),
        fx.isAttemptConflictError,
      )
      await ctx.assert.rejects(
        () =>
          fx.releaseTerminalRecord({
            store,
            token: {
              scopeKey: 'neg:1',
              attemptId: uncertain.record.attemptId,
              revision: uncertain.record.revision,
            },
          }),
        fx.isAttemptConflictError,
      )
    },
  })
}

/**
 * @param {DefineWitness} definePackageWitness
 * @returns {WitnessDef}
 */
function makeDraftEffectsWitness(definePackageWitness) {
  return definePackageWitness({
    id: 'durable-effects-draft-effects',
    symbols: [
      '@tamesystems/durable-effects#isNotSentError',
      '@tamesystems/durable-effects#submitDurably',
      '@tamesystems/durable-effects#runDurableDraftEffect',
    ],
    async positive(ctx) {
      const fx = await loadEffects(ctx)
      ctx.assert.equal(fx.isNotSentError({ dispatch: 'not-sent' }), true)
      ctx.assert.equal(fx.isNotSentError({ details: { dispatch: 'not-sent' } }), true)

      /** @type {{ readonly status: string; readonly ok?: boolean }[]} */
      const writes = []
      const store = {
        /** @param {{ readonly status: string; readonly ok?: boolean }} draft */
        async write(draft) {
          writes.push(draft)
        },
      }
      const controller = new AbortController()
      const subRes = await fx.submitDurably({
        store,
        pending: { status: 'pending' },
        signal: controller.signal,
        submit: async () => ({ outcome: 'confirmed' }),
        /**
         * @param {unknown} _pending
         * @param {{ readonly outcome: string }} result
         */
        settle: (_pending, result) => ({ status: result.outcome }),
      })
      ctx.assert.equal(subRes.outcome, 'confirmed')
      ctx.assert.equal(writes.length, 2)

      const draftRes = await fx.runDurableDraftEffect({
        store,
        pending: { status: 'pending' },
        signal: controller.signal,
        dispatch: async () => ({ ok: true }),
        /** @param {{ readonly ok: boolean }} res */
        validate: (res) => res.ok === true,
        /**
         * @param {unknown} _pending
         * @param {{ readonly ok: boolean }} res
         */
        settle: (_pending, res) => ({ status: 'confirmed', ok: res.ok }),
        rollback: () => ({ status: 'idle' }),
      })
      ctx.assert.equal(draftRes.outcome, 'confirmed')
    },
    async negativeControl(ctx) {
      const fx = await loadEffects(ctx)
      ctx.assert.equal(fx.isNotSentError({ dispatch: 'sent' }), false)
      ctx.assert.equal(fx.isNotSentError(new Error('network error')), false)

      const failingStore = {
        async write() {
          throw new Error('disk full')
        },
      }
      let submitRan = false
      await ctx.assert.rejects(
        () =>
          fx.submitDurably({
            store: failingStore,
            pending: { status: 'pending' },
            signal: new AbortController().signal,
            submit: async () => {
              submitRan = true
              return { outcome: 'confirmed' }
            },
            /** @param {unknown} p */
            settle: (p) => p,
          }),
        fx.isCheckpointWriteError,
      )
      ctx.assert.equal(submitRan, false)

      const okStore = { async write() {} }
      const invalidRes = await fx.runDurableDraftEffect({
        store: okStore,
        pending: { status: 'pending' },
        signal: new AbortController().signal,
        dispatch: async () => ({ ok: false }),
        /** @param {{ readonly ok: boolean }} res */
        validate: (res) => res.ok === true,
        settle: () => ({ status: 'confirmed' }),
        rollback: () => ({ status: 'rolled-back' }),
      })
      ctx.assert.equal(invalidRes.outcome, 'uncertain')
    },
  })
}

/**
 * @param {DefineWitness} definePackageWitness
 * @returns {WitnessDef}
 */
function makeTestingHarnessWitness(definePackageWitness) {
  return definePackageWitness({
    id: 'durable-effects-testing-harness',
    symbols: [
      '@tamesystems/durable-effects/testing#createMemoryCasKv',
      '@tamesystems/durable-effects/testing#createMemoryJournalStore',
      '@tamesystems/durable-effects/testing#createFaultyJournalStore',
      '@tamesystems/durable-effects/testing#createTracingJournalStore',
      '@tamesystems/durable-effects/testing#getCasKvConformanceCases',
      '@tamesystems/durable-effects/testing#getJournalStoreConformanceCases',
      '@tamesystems/durable-effects/testing#runCasKvConformance',
      '@tamesystems/durable-effects/testing#runJournalStoreConformance',
    ],
    async positive(ctx) {
      const [fx, testing] = await Promise.all([loadEffects(ctx), loadTesting(ctx)])
      const kv = testing.createMemoryCasKv()
      kv.seedRaw('raw:1', 'abc')
      ctx.assert.equal(kv.snapshotRaw('raw:1')?.value, 'abc')

      const base = testing.createMemoryJournalStore()
      base.seedRawData('d1', JSON.stringify({ ok: true }))
      ctx.assert.ok(base.snapshotRawData('d1'))

      const traced = testing.createTracingJournalStore(base, { actor: 'witness' })
      const passthrough = testing.createFaultyJournalStore(traced, {})
      await fx.runDurableEffect({
        store: passthrough,
        scopeKey: 'trace:1',
        payload: { v: 1 },
        dispatch: async () => ({ outcome: 'confirmed', output: true }),
      })
      ctx.assert.ok(traced.events.length >= 2)
      traced.clearEvents()
      ctx.assert.equal(traced.events.length, 0)

      const casCases = testing.getCasKvConformanceCases(() => testing.createMemoryCasKv())
      const storeCases = testing.getJournalStoreConformanceCases(() =>
        testing.createMemoryJournalStore(),
      )
      ctx.assert.ok(casCases.length > 0)
      ctx.assert.ok(storeCases.length > 0)

      const casSummary = await testing.runCasKvConformance('memory-cas', () =>
        testing.createMemoryCasKv(),
      )
      const storeSummary = await testing.runJournalStoreConformance('memory-store', () =>
        testing.createMemoryJournalStore(),
      )
      ctx.assert.equal(casSummary.passed, casCases.length)
      ctx.assert.equal(storeSummary.passed, storeCases.length)
    },
    async negativeControl(ctx) {
      const [fx, testing] = await Promise.all([loadEffects(ctx), loadTesting(ctx)])
      const faulty = testing.createFaultyJournalStore(testing.createMemoryJournalStore(), {
        failClaim: true,
      })
      await ctx.assert.rejects(
        () =>
          fx.runDurableEffect({
            store: faulty,
            scopeKey: 'fault:1',
            payload: {},
            dispatch: async () => ({ outcome: 'confirmed', output: true }),
          }),
        fx.isCheckpointWriteError,
      )

      /** @returns {CasKvLike} */
      const brokenKvFactory = () => ({
        async get() {
          return null
        },
        async list() {
          return []
        },
        async cas() {
          return { status: 'committed', revision: 'always-same' }
        },
      })
      await ctx.assert.rejects(() => testing.runCasKvConformance('broken-cas', brokenKvFactory))
    },
  })
}

/**
 * @param {DefineWitness} definePackageWitness
 * @returns {WitnessDef}
 */
function makeNodeSqliteWitness(definePackageWitness) {
  return definePackageWitness({
    id: 'durable-effects-node-sqlite',
    symbols: [
      '@tamesystems/durable-effects/node-sqlite#createNodeSqliteCasKv',
      '@tamesystems/durable-effects/node-sqlite#createNodeSqliteJournalStore',
    ],
    async positive(ctx) {
      const [fx, nodeSqlite] = await Promise.all([loadEffects(ctx), loadNodeSqlite(ctx)])
      const dir = ctx.createTempDir('node-sqlite-')
      const kvPath = join(dir, 'cas.db')
      const kv = nodeSqlite.createNodeSqliteCasKv({ path: kvPath })
      try {
        const res = await kv.cas('k:1', null, 'val-1')
        ctx.assert.equal(res.status, 'committed')
        ctx.assert.equal((await kv.get('k:1'))?.value, 'val-1')
        ctx.assert.equal((await kv.list('k:')).length, 1)
      } finally {
        await kv.close()
      }

      const dbPath = join(dir, 'journal.db')
      const storeA = nodeSqlite.createNodeSqliteJournalStore({ path: dbPath })
      try {
        const out = await fx.runDurableEffect({
          store: storeA,
          scopeKey: 'sqlite:1',
          payload: { po: '45001' },
          dispatch: async () => ({ outcome: 'confirmed', output: { receipt: 'RC-1' } }),
        })
        ctx.assert.equal(out.outcome, 'confirmed')
      } finally {
        await storeA.close()
      }

      const storeB = nodeSqlite.createNodeSqliteJournalStore({ path: dbPath })
      try {
        const loaded = await storeB.read('sqlite:1')
        ctx.assert.equal(loaded?.status, 'confirmed')
        const out = /** @type {{ readonly receipt?: string } | undefined} */ (loaded?.output)
        ctx.assert.equal(out?.receipt, 'RC-1')
      } finally {
        await storeB.close()
      }
    },
    async negativeControl(ctx) {
      const [fx, nodeSqlite] = await Promise.all([loadEffects(ctx), loadNodeSqlite(ctx)])
      ctx.assert.throws(() => nodeSqlite.createNodeSqliteJournalStore({}))
      ctx.assert.throws(() =>
        nodeSqlite.createNodeSqliteCasKv({ path: ':memory:', tableName: 'bad; DROP TABLE x' }),
      )
      ctx.assert.throws(() =>
        nodeSqlite.createNodeSqliteJournalStore({ path: ':memory:', durability: 'strict' }),
      )
      const closed = nodeSqlite.createNodeSqliteJournalStore({ path: ':memory:' })
      await closed.close()
      await ctx.assert.rejects(() => closed.read('after-close'), fx.isCheckpointWriteError)
    },
  })
}

/**
 * @param {DefineWitness} definePackageWitness
 * @returns {WitnessDef}
 */
function makeIndexedDbWitness(definePackageWitness) {
  return definePackageWitness({
    id: 'durable-effects-indexeddb',
    symbols: [
      '@tamesystems/durable-effects/indexeddb#createIndexedDbCasKv',
      '@tamesystems/durable-effects/indexeddb#createIndexedDbJournalStore',
    ],
    async positive(ctx) {
      const [fx, idbMod] = await Promise.all([loadEffects(ctx), loadIndexedDb(ctx)])
      const fakeKv = createStrictFakeIdb('strict')
      const kv = idbMod.createIndexedDbCasKv({
        namespace: 'witness-kv',
        indexedDB: fakeKv.factory,
        locks: fakeKv.locks,
      })
      try {
        const created = await kv.cas('row:1', null, 'v1')
        ctx.assert.equal(created.status, 'committed')
        ctx.assert.equal((await kv.get('row:1'))?.value, 'v1')
        ctx.assert.equal((await kv.list('row:')).length, 1)
      } finally {
        await kv.close()
      }

      const fakeStore = createStrictFakeIdb('strict')
      const store = idbMod.createIndexedDbJournalStore({
        namespace: 'witness-store',
        indexedDB: fakeStore.factory,
        locks: fakeStore.locks,
      })
      try {
        const res = await fx.runDurableEffect({
          store,
          scopeKey: 'idb:1',
          payload: { batch: 'B1' },
          dispatch: async () => ({ outcome: 'confirmed', output: { ok: true } }),
        })
        ctx.assert.equal(res.outcome, 'confirmed')
        ctx.assert.equal((await store.read('idb:1'))?.status, 'confirmed')
      } finally {
        await store.close()
      }
    },
    async negativeControl(ctx) {
      const [fx, idbMod] = await Promise.all([loadEffects(ctx), loadIndexedDb(ctx)])
      const missingIdb = idbMod.createIndexedDbJournalStore({
        namespace: 'no-idb',
        indexedDB: null,
        locks: createStrictFakeLocks(),
      })
      await ctx.assert.rejects(() => missingIdb.read('k1'), fx.isCheckpointWriteError)

      const fakeQuota = createStrictFakeIdb('strict')
      const kv = idbMod.createIndexedDbCasKv({
        namespace: 'quota-kv',
        indexedDB: fakeQuota.factory,
        locks: fakeQuota.locks,
      })
      try {
        fakeQuota.failWriteRef.failNext = true
        const res = await kv.cas('q:1', null, 'big-value')
        ctx.assert.equal(res.status, 'ambiguous')
      } finally {
        await kv.close()
      }
    },
  })
}

/**
 * @param {DefineWitness} definePackageWitness
 * @returns {WitnessDef}
 */
function makeExpoSqliteWitness(definePackageWitness) {
  return definePackageWitness({
    id: 'durable-effects-expo-sqlite',
    symbols: [
      '@tamesystems/durable-effects/expo-sqlite#createExpoSqliteCasKv',
      '@tamesystems/durable-effects/expo-sqlite#createExpoSqliteJournalStore',
      '@tamesystems/durable-effects/expo-sqlite#openExpoSqliteJournalStore',
    ],
    async positive(ctx) {
      const [fx, expoMod] = await Promise.all([loadEffects(ctx), loadExpoSqlite(ctx)])
      const kvDb = createStrictFakeExpoDb()
      const kv = expoMod.createExpoSqliteCasKv(kvDb)
      ctx.assert.equal(kv.tableName, 'durable_effects_journal')
      const created = await kv.cas('e:1', null, 'v1')
      ctx.assert.equal(created.status, 'committed')
      ctx.assert.equal((await kv.get('e:1'))?.value, 'v1')
      ctx.assert.equal((await kv.list('e:')).length, 1)

      const storeDb = createStrictFakeExpoDb()
      const store = expoMod.createExpoSqliteJournalStore(storeDb)
      ctx.assert.equal(store.durability, 'best-effort')
      const done = await fx.runDurableEffect({
        store,
        scopeKey: 'expo:1',
        payload: { scan: '001' },
        allowBestEffortMutations: true,
        dispatch: async () => ({ outcome: 'confirmed', output: { ok: true } }),
      })
      ctx.assert.equal(done.outcome, 'confirmed')
      ctx.assert.equal((await store.read('expo:1'))?.status, 'confirmed')

      // Without the optional expo-sqlite native peer installed, openExpoSqliteJournalStore fails closed.
      await ctx.assert.rejects(
        () => expoMod.openExpoSqliteJournalStore('handheld.db'),
        /** @param {unknown} err */
        (err) =>
          fx.isCheckpointWriteError(err) &&
          err instanceof Error &&
          /expo-sqlite/i.test(err.message),
      )
    },
    async negativeControl(ctx) {
      const [fx, expoMod] = await Promise.all([loadEffects(ctx), loadExpoSqlite(ctx)])
      ctx.assert.throws(
        () =>
          expoMod.createExpoSqliteCasKv(createStrictFakeExpoDb(), {
            tableName: 'bad; DROP TABLE x',
          }),
        fx.isCheckpointWriteError,
      )
      const nonWalStore = expoMod.createExpoSqliteJournalStore(
        createStrictFakeExpoDb({ journalMode: 'delete', synchronous: 2 }),
      )
      await ctx.assert.rejects(() => nonWalStore.read('k1'), fx.isCheckpointWriteError)

      const bestEffortStore = expoMod.createExpoSqliteJournalStore(createStrictFakeExpoDb())
      await ctx.assert.rejects(
        () =>
          fx.runDurableEffect({
            store: bestEffortStore,
            scopeKey: 'expo:refused',
            payload: {},
            dispatch: async () => ({ outcome: 'confirmed', output: true }),
          }),
        fx.isDurabilityPolicyError,
      )
      await ctx.assert.rejects(
        () => expoMod.openExpoSqliteJournalStore('   '),
        /** @param {unknown} err */
        (err) =>
          fx.isCheckpointWriteError(err) &&
          err instanceof Error &&
          /databaseName/i.test(err.message),
      )
    },
  })
}

/**
 * @param {{ readonly definePackageWitness: DefineWitness }} helpers
 * @returns {readonly WitnessDef[]}
 */
export default ({ definePackageWitness }) => [
  makeErrorsWitness(definePackageWitness),
  makeCanonicalAndHashWitness(definePackageWitness),
  makeRecordsAndTransitionsWitness(definePackageWitness),
  makeOwnershipAndClaimsWitness(definePackageWitness),
  makeStoresAndAdaptersWitness(definePackageWitness),
  makeKernelLifecycleWitness(definePackageWitness),
  makeDraftEffectsWitness(definePackageWitness),
  makeTestingHarnessWitness(definePackageWitness),
  makeNodeSqliteWitness(definePackageWitness),
  makeIndexedDbWitness(definePackageWitness),
  makeExpoSqliteWitness(definePackageWitness),
]
