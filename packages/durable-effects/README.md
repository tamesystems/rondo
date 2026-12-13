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
5. **No `localStorage` adapter.** Generic key-value storage cannot provide atomic claim or revision-checked settlement.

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
