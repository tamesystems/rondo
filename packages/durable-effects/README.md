# `@tamesystems/durable-effects`

Zero-dependency, ERP-agnostic durable side-effect kernel and storage adapters enforcing **checkpoint-before-dispatch**, **atomic compare-and-swap claim & revision-checked settlement**, **fail-closed durability policy**, and **explicit reconciliation without automatic replay**.

## Entry Points

| Subpath                                    | Runtime                        | Runtime Deps                | Durability Tier                                                                                                           |
| ------------------------------------------ | ------------------------------ | --------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `@tamesystems/durable-effects`             | Browser, Hermes, Node (ES2022) | `0`                         | —                                                                                                                         |
| `@tamesystems/durable-effects/node-sqlite` | Node (`node:sqlite`)           | `0`                         | `strict` (`WAL` + `synchronous=FULL` + `BEGIN IMMEDIATE`)                                                                 |
| `@tamesystems/durable-effects/indexeddb`   | Browser                        | `0`                         | `strict` only with `durability: 'strict'` + Web Locks + required origin-scoped `namespace`                                |
| `@tamesystems/durable-effects/expo-sqlite` | React Native / Expo            | optional peer `expo-sqlite` | `best-effort` (`WAL` + `synchronous=FULL`; requires `allowBestEffortMutations: true` until physical device matrix passes) |
| `@tamesystems/durable-effects/testing`     | Universal                      | `0`                         | Memory store, fault injector, and `runJournalStoreConformance` suite                                                      |

## Non-Negotiable Safety Invariants

1. **Checkpoint before dispatch, fail closed.** `runDurableEffect` atomically claims and persists a `'pending'` checkpoint before invoking `dispatch`. If storage is unavailable, full, corrupt, or contested, `CheckpointWriteError` or `AttemptConflictError` is thrown and `dispatch` never runs.
2. **Durability tiers are enforced by default.** Mutations against `'best-effort'` stores fail closed with `DurabilityPolicyError` unless the caller explicitly passes `allowBestEffortMutations: true`.
3. **Zero automatic replay on uncertainty.** Ambiguous errors, timeouts, or crash-after-ack-before-settlement leave the journal locked in `'pending'` / `'uncertain'`, blocking conflicting dispatches until `reconcileAttempt` runs a caller-supplied `Reconciler` returning `'confirmed' | 'absent' | 'unknown'`.
4. **Corruption quarantine.** Undecodable or unknown-version records are surfaced as `status: 'quarantined'` and block new claims instead of silently resetting to `null`.

## Storage primitives and journal interfaces

Every built-in adapter implements the minimal single-key compare-and-swap primitive `CasKv` (opaque revisions, atomic `cas(key, expectedRevision, value, options)`, and code-point sorted `list(prefix)`) and delegates journal state transitions to the single generic `createJournalStore(casKv, ownership, durability, hooks?)` factory:

- **`CasKv`** — single-key compare-and-swap storage primitive. The root exports `createKeyValueCasKv` (for `KeyValueStorageLike` backends); `@tamesystems/durable-effects/testing` exports `createMemoryCasKv` (in-memory strict CAS for tests and deterministic simulations); backend subpaths export `createNodeSqliteCasKv`, `createIndexedDbCasKv`, and `createExpoSqliteCasKv`.
- **`createJournalStore`** — single authority for `JournalStore` claim, settlement, clear, and quarantine logic over any `CasKv`, binding `durability` once and attaching `store.data` (`JournalDataStore`).
- **`JournalReader`** — narrow read-only view (`durability`, `read`, `list`) without claim, settle, clear, or dispatch-ownership authority, intended for read-only inspectors and Studio helpers.
- **`JournalDataStore`** — ordinary typed JSON record storage (`getData`, `listData`, `putData`, `deleteData`, also constructible via `createJournalDataStore`) backed by single atomic `CasKv.cas` writes with `ifMatch` preconditions and fail-closed corruption surfacing, without remote-effect `JournalRecord` wrappers.

## Storage and dispatch ownership

The root exports `createKeyValueJournalStore` for best-effort storage, including `localStorage` with Web Storage key enumeration. Mutations require `allowBestEffortMutations: true`. The root also exports `createCasKeyValueJournalStore` for backends with atomic compare-and-swap. It defaults to `strict` and requires a crash-durable backend for that tier. Both factories build on `CasKv` and `createJournalStore`.

Every writer and recovery handle for a scope must share both the journal and the dispatch ownership mechanism. A matching CAS revision protects the stored record. A writer can still be in flight on another handle.

| Adapter       | Identity required for recovery                                                                                                                                                                                                                                    |
| ------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Node SQLite   | Use one process and the same file path spelling, or share the same injected database object. Path aliases such as `journal.db` and `./journal.db`, separate injected handles, and separate processes can miss a live writer. In-memory databases are best-effort. |
| Expo SQLite   | Share the same database object in one runtime. Distinct handles for one file have independent ownership maps.                                                                                                                                                     |
| IndexedDB     | Across handles, use the same origin, database, object store, namespace and Web Locks domain. Without Web Locks, ownership is local to each journal handle.                                                                                                        |
| KV and CAS KV | Use the same backend, shared lock manager and lock prefix across clients. Without shared locks, reuse the same storage object in one runtime. Keep storage and lock resolvers stable during dispatch and recovery.                                                |

When handles cannot observe one another's ownership, keep the unresolved checkpoint until the prior writer has stopped or been fenced and the remote outcome can be reconciled.

## Quick Example

```ts
import { reconcileAttempt, runDurableEffect } from '@tamesystems/durable-effects'
import { createNodeSqliteJournalStore } from '@tamesystems/durable-effects/node-sqlite'

const store = createNodeSqliteJournalStore({ path: './journal.db' })

const result = await runDurableEffect({
  store,
  scopeKey: 'receipt:PO-45001:line-1',
  payload: { orderNumber: 'PO-45001', qty: 10 },
  dispatch: async (attempt) => {
    const receipt = await postToRemoteSystem(attempt.payload)
    return { outcome: 'confirmed', output: receipt }
  },
})

if (result.outcome === 'uncertain') {
  await reconcileAttempt({
    store,
    scopeKey: 'receipt:PO-45001:line-1',
    attemptId: result.record.attemptId,
    expectedRevision: result.record.revision,
    reconciler: async (record) => checkRemoteLedger(record.payload),
  })
}
```

Each claim persists a transport handoff deadline. A permit expires at that deadline.
Recovery can confirm an applied write immediately when the ownership probe permits it.
For a pending attempt, an absent read-back must start after the handoff and settlement
windows have elapsed. Earlier absence returns `verdict: 'retry-after'` with the exact
Unix epoch time in `retryAfterMs` and keeps the pending record. Repeat the read-back
at or after that time. The default wait is 60 seconds. Set `maxHandoffMs` (at least 1)
and `settleGraceMs` (at least 0) on the effect to override the two 30-second windows.
Both accept integer milliseconds up to 24 hours to bound operator recovery delays.
Allow for transport settlement and cross-machine clock skew when choosing the grace period.
