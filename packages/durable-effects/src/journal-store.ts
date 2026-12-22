import type { CasKv, CasKvMutationOptions, CasKvValue } from './cas-kv.ts'
import {
  AttemptConflictError,
  CheckpointWriteError,
  isAttemptConflictError,
  isCheckpointWriteError,
} from './errors.ts'
import {
  assertCanClearRecord,
  assertValidScopeKey,
  computeClaimRecord,
  computeSettledRecord,
  serializeCheckedRecord,
  utf8ByteLength,
} from './internal-utils.ts'
import {
  buildQuarantinedRecord,
  decodeJournalRecord,
  type ClaimRequest,
  type DispatchLockFence,
  type DurabilityTier,
  type JournalDataEntry,
  type JournalDataStore,
  type JournalDispatchOwnership,
  type JournalRecord,
  type JournalStore,
  type SettleRequest,
} from './types.ts'

const DATA_ROW_BYTES_MAX = 33_554_432

/** `JournalStore` backed by `CasKv` with required ordinary typed-data operations. @public */
export interface CasJournalStore extends JournalStore {
  readonly data: JournalDataStore
}

/** Optional adapter hooks for scoped write locking and scope-key validation. @public */
export interface CreateJournalStoreHooks {
  readonly withWriteLock?:
    | (<T>(scopeKey: string, work: (fence?: DispatchLockFence) => Promise<T>) => Promise<T>)
    | undefined
  readonly validateScopeKey?: ((scopeKey: string) => void) | undefined
}

function wrapError(caught: unknown, message: string, scopeKey: string): never {
  throw isAttemptConflictError(caught) || isCheckpointWriteError(caught)
    ? caught
    : new CheckpointWriteError(message, { scopeKey, cause: caught })
}

function createCasOps(casKv: CasKv, hooks?: CreateJournalStoreHooks) {
  const check = (key: string) => {
    assertValidScopeKey(key)
    hooks?.validateScopeKey?.(key)
  }
  const readRaw = async (key: string): Promise<CasKvValue | null> => {
    try {
      return await casKv.get(key)
    } catch (caught: unknown) {
      wrapError(caught, `Failed to read entry "${key}".`, key)
    }
  }
  return {
    readRaw,
    withWrite<T>(key: string, work: (fence?: DispatchLockFence) => Promise<T>): Promise<T> {
      check(key)
      return hooks?.withWriteLock ? hooks.withWriteLock(key, work) : work(undefined)
    },
    async read<T>(key: string, decode: (k: string, entry: CasKvValue) => T): Promise<T | null> {
      check(key)
      const entry = await readRaw(key)
      return entry ? decode(key, entry) : null
    },
    async list<T>(
      prefix: string,
      decode: (k: string, entry: CasKvValue) => T,
    ): Promise<readonly T[]> {
      try {
        return (await casKv.list(prefix))
          .filter((e) => e.key.startsWith(prefix))
          .sort((a, b) => Number(a.key > b.key) - Number(a.key < b.key))
          .map((e) => decode(e.key, e))
      } catch (caught: unknown) {
        wrapError(caught, `Failed to list prefix "${prefix}".`, prefix || '*')
      }
    },
    async commit(
      key: string,
      expected: string | null,
      value: string | null,
      options?: CasKvMutationOptions,
      existing?: JournalRecord<unknown, unknown> | null,
    ): Promise<string | null> {
      try {
        const result = await casKv.cas(key, expected, value, options)
        if (result.status === 'committed') {
          if (value === null || result.revision !== null) {
            return result.revision
          }
          throw new CheckpointWriteError(`CAS write "${key}" returned no rev.`, { scopeKey: key })
        }
        if (result.status === 'conflict') {
          throw new AttemptConflictError(`CAS revision conflict on "${key}".`, {
            scopeKey: key,
            existingAttemptId: existing?.attemptId,
            existingStatus: existing?.status,
            expectedRevision: expected ?? undefined,
            actualRevision: existing?.revision,
          })
        }
        throw new CheckpointWriteError(result.message, { scopeKey: key, cause: result.cause })
      } catch (caught: unknown) {
        wrapError(caught, `Failed to commit CAS mutation for "${key}".`, key)
      }
    },
  }
}

function decodeJournal<Payload, Output>(
  scopeKey: string,
  entry: CasKvValue,
): JournalRecord<Payload, Output> {
  return entry.corruptReason === undefined
    ? decodeJournalRecord<Payload, Output>(scopeKey, entry.value)
    : ({
        ...buildQuarantinedRecord(scopeKey, entry.corruptReason, entry.value),
        revision: entry.revision,
      } as JournalRecord<Payload, Output>)
}

function decodeData<T>(key: string, entry: CasKvValue): JournalDataEntry<T> {
  let reason = entry.corruptReason
  if (reason === undefined) {
    try {
      return { status: 'ok', key, value: JSON.parse(entry.value) as T, revision: entry.revision }
    } catch {
      reason = 'Persisted data record is not valid JSON.'
    }
  }
  return { status: 'corrupt', key, revision: entry.revision, reason, raw: entry.value }
}

function encodeData(key: string, value: unknown): string {
  try {
    const encoded = JSON.stringify(value)
    if (typeof encoded === 'string' && utf8ByteLength(key + encoded) <= DATA_ROW_BYTES_MAX) {
      return encoded
    }
  } catch (cause: unknown) {
    throw new CheckpointWriteError(`Cannot serialize data for "${key}".`, { scopeKey: key, cause })
  }
  throw new CheckpointWriteError(`Cannot serialize data for "${key}".`, { scopeKey: key })
}

/** Creates an ordinary typed JSON `JournalDataStore` over `casKv`. @public */
export function createJournalDataStore(
  casKv: CasKv,
  hooks?: CreateJournalStoreHooks,
): JournalDataStore {
  const ops = createCasOps(casKv, hooks)
  const casData = (key: string, encode: (() => string) | null, ifMatch?: string | null) =>
    ops.withWrite(key, async (fence) => {
      const value = encode ? encode() : null
      const expected =
        ifMatch !== undefined ? ifMatch : ((await ops.readRaw(key))?.revision ?? null)
      if (value === null && ifMatch === undefined && expected === null) {
        return null
      }
      return ops.commit(key, expected, value, fence ? { fence } : undefined)
    })

  return {
    getData: <T = unknown>(key: string) => ops.read(key, decodeData<T>),
    listData: <T = unknown>(prefix = '') => ops.list(prefix, decodeData<T>),
    putData: async (key, value, options) => ({
      key,
      revision: (await casData(key, () => encodeData(key, value), options?.ifMatch)) ?? '',
    }),
    deleteData: async (key, options) => {
      await casData(key, null, options?.ifMatch)
    },
  }
}

/** Generic `JournalStore` over `CasKv` with durability bound once and `store.data` ops. @public */
export function createJournalStore(
  casKv: CasKv,
  ownership: JournalDispatchOwnership,
  durability: DurabilityTier,
  hooks?: CreateJournalStoreHooks,
): CasJournalStore {
  const ops = createCasOps(casKv, hooks)
  const writeRecord = <Payload, Output>(
    scopeKey: string,
    compute: (existing: JournalRecord<unknown, unknown> | null) => JournalRecord<Payload, Output>,
  ) =>
    ops.withWrite(scopeKey, async (fence) => {
      const entry = await ops.readRaw(scopeKey)
      const existing = entry ? decodeJournal(scopeKey, entry) : null
      const next = compute(existing)
      const raw = serializeCheckedRecord(scopeKey, next)
      const { attemptId, revision, updatedAtMs: nowMs } = next
      const meta = fence ? { fence, attemptId, revision, nowMs } : { attemptId, revision, nowMs }
      await ops.commit(scopeKey, entry?.revision ?? null, raw, meta, existing)
      return next
    })

  return {
    durability,
    ownership,
    data: createJournalDataStore(casKv, hooks),
    read: <Payload = unknown, Output = unknown>(scopeKey: string) =>
      ops.read(scopeKey, decodeJournal<Payload, Output>),
    list: <Payload = unknown, Output = unknown>(prefix = '') =>
      ops.list(prefix, decodeJournal<Payload, Output>),
    claim: <Payload = unknown, Output = unknown>(req: ClaimRequest<Payload>) => {
      const request = { ...req }
      return writeRecord(request.scopeKey, (ex) => computeClaimRecord<Payload, Output>(ex, request))
    },
    settle: <Payload = unknown, Output = unknown>(req: SettleRequest<Output>) => {
      const request = { ...req }
      return writeRecord(request.scopeKey, (ex) =>
        computeSettledRecord<Payload, Output>(ex, request),
      )
    },
    clear: (scopeKey, expectedRevision, clearOptions) =>
      ops.withWrite(scopeKey, async (fence) => {
        const entry = await ops.readRaw(scopeKey)
        const existing = entry ? decodeJournal(scopeKey, entry) : null
        assertCanClearRecord(scopeKey, existing, expectedRevision, clearOptions?.allowQuarantined)
        await ops.commit(scopeKey, entry?.revision ?? null, null, fence && { fence }, existing)
      }),
  }
}
