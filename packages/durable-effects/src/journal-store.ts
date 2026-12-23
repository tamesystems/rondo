import {
  nextCasWriteRevision,
  type CasKv,
  type CasKvMutationOptions,
  type CasKvValue,
} from './cas-kv.ts'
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
  survivesEncoding,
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
export const JOURNAL_DATA_PREFIX = 'd/'

/** `JournalStore` backed by `CasKv` with required ordinary typed-data operations. @public */
export interface CasJournalStore extends JournalStore {
  readonly data: JournalDataStore
}

/** Optional adapter hooks for scoped write locking and scope-key validation. @public */
export interface CreateJournalStoreHooks {
  readonly withWriteLock?:
    | (<T>(
        scopeKey: string,
        work: (fence?: DispatchLockFence, lockedKv?: CasKv) => Promise<T>,
      ) => Promise<T>)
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
  const readRaw = async (key: string, kv: CasKv = casKv): Promise<CasKvValue | null> => {
    try {
      return await kv.get(key)
    } catch (caught: unknown) {
      wrapError(caught, `Failed to read entry "${key}".`, key)
    }
  }
  return {
    readRaw,
    async withWrite<T>(
      key: string,
      work: (fence: DispatchLockFence | undefined, kv: CasKv) => Promise<T>,
    ): Promise<T> {
      check(key)
      return hooks?.withWriteLock
        ? await hooks.withWriteLock(key, (fence, lockedKv) => work(fence, lockedKv ?? casKv))
        : await work(undefined, casKv)
    },
    async read<T>(key: string, decode: (k: string, entry: CasKvValue) => T): Promise<T | null> {
      check(key)
      const entry = await readRaw(key)
      return entry ? decode(key, entry) : null
    },
    async list<T>(
      prefix: string,
      decode: (k: string, entry: CasKvValue) => T,
      filter?: (key: string) => boolean,
    ): Promise<readonly T[]> {
      try {
        return (await casKv.list(prefix))
          .filter((e) => e.key.startsWith(prefix) && (filter === undefined || filter(e.key)))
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
      kv: CasKv = casKv,
    ): Promise<string | null> {
      try {
        const result = await kv.cas(key, expected, value, options)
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

function prefixCasKv(kv: CasKv, prefix: string): CasKv {
  return {
    get: (key) => kv.get(`${prefix}${key}`),
    cas: (key, expected, value, options) => kv.cas(`${prefix}${key}`, expected, value, options),
    list: async (keyPrefix) => {
      const fullPrefix = `${prefix}${keyPrefix}`
      return (await kv.list(fullPrefix))
        .filter((entry) => entry.key.startsWith(fullPrefix))
        .map((entry) => ({ ...entry, key: entry.key.slice(prefix.length) }))
    },
  }
}

function prefixHooks(
  hooks: CreateJournalStoreHooks | undefined,
  prefix: string,
): CreateJournalStoreHooks | undefined {
  if (hooks === undefined) {
    return undefined
  }
  const { validateScopeKey, withWriteLock } = hooks
  return {
    ...(validateScopeKey !== undefined
      ? { validateScopeKey: (key) => validateScopeKey(`${prefix}${key}`) }
      : {}),
    ...(withWriteLock !== undefined
      ? {
          withWriteLock: (key, work) =>
            withWriteLock(`${prefix}${key}`, (fence, lockedKv) =>
              work(fence, lockedKv ? prefixCasKv(lockedKv, prefix) : undefined),
            ),
        }
      : {}),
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
    if (
      typeof encoded === 'string' &&
      utf8ByteLength(key + encoded) <= DATA_ROW_BYTES_MAX &&
      survivesEncoding(value, JSON.parse(encoded))
    ) {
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
    ops.withWrite(key, async (fence, kv) => {
      const value = encode ? encode() : null
      const expected =
        ifMatch !== undefined ? ifMatch : ((await ops.readRaw(key, kv))?.revision ?? null)
      if (value === null && ifMatch === undefined && expected === null) {
        return null
      }
      let options: CasKvMutationOptions | undefined = fence ? { fence } : undefined
      if (value !== null) {
        try {
          options = { ...options, revision: nextCasWriteRevision(value) }
        } catch (cause: unknown) {
          throw new CheckpointWriteError(`Cannot generate a CAS revision for "${key}".`, {
            scopeKey: key,
            cause,
          })
        }
      }
      return ops.commit(key, expected, value, options, undefined, kv)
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
  const journalHooks: CreateJournalStoreHooks = {
    ...hooks,
    validateScopeKey: (scopeKey) => {
      if (scopeKey.startsWith(JOURNAL_DATA_PREFIX)) {
        throw new CheckpointWriteError(
          `Journal scopeKey "${scopeKey}" cannot start with reserved prefix "${JOURNAL_DATA_PREFIX}".`,
          { scopeKey },
        )
      }
      hooks?.validateScopeKey?.(scopeKey)
    },
  }
  const ops = createCasOps(casKv, journalHooks)
  const writeRecord = <Payload, Output>(
    scopeKey: string,
    compute: (existing: JournalRecord<unknown, unknown> | null) => JournalRecord<Payload, Output>,
  ) =>
    ops.withWrite(scopeKey, async (fence, kv) => {
      const entry = await ops.readRaw(scopeKey, kv)
      const existing = entry ? decodeJournal(scopeKey, entry) : null
      const next = compute(existing)
      const raw = serializeCheckedRecord(scopeKey, next)
      const { attemptId, revision, updatedAtMs: nowMs } = next
      const meta = fence ? { fence, attemptId, revision, nowMs } : { attemptId, revision, nowMs }
      await ops.commit(scopeKey, entry?.revision ?? null, raw, meta, existing, kv)
      return next
    })

  return {
    durability,
    ownership,
    data: createJournalDataStore(
      prefixCasKv(casKv, JOURNAL_DATA_PREFIX),
      prefixHooks(hooks, JOURNAL_DATA_PREFIX),
    ),
    read: <Payload = unknown, Output = unknown>(scopeKey: string) =>
      ops.read(scopeKey, decodeJournal<Payload, Output>),
    list: <Payload = unknown, Output = unknown>(prefix = '') =>
      ops.list(prefix, decodeJournal<Payload, Output>, (k) => !k.startsWith(JOURNAL_DATA_PREFIX)),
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
      ops.withWrite(scopeKey, async (fence, kv) => {
        const entry = await ops.readRaw(scopeKey, kv)
        const existing = entry ? decodeJournal(scopeKey, entry) : null
        assertCanClearRecord(scopeKey, existing, expectedRevision, clearOptions?.allowQuarantined)
        await ops.commit(scopeKey, entry?.revision ?? null, null, fence && { fence }, existing, kv)
      }),
  }
}
