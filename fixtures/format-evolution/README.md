# Frozen Release-Format Fixtures (`fixtures/format-evolution/`)

This directory freezes canonical records for every persisted format released by Rondo. They are
the upgrade gate for R13.A5: a format change is only safe if every record from the previous
released format still deserializes and operates with in-flight durable work, and unknown future
versions fail closed.

## Frozen records

| File                                     | Format                         | Released version   | Produced by                         |
| ---------------------------------------- | ------------------------------ | ------------------ | ----------------------------------- |
| `stack-spec.v1.json`                     | `StackSpec`                    | `version: 1`       | `parseStackSpec` / Stack Studio     |
| `execution-envelope.session.v2.json`     | `SessionExecutionEnvelope`     | `schemaVersion: 2` | `buildSessionExecutionEnvelope`     |
| `execution-envelope.offline.v2.json`     | `OfflineExecutionEnvelope`     | `schemaVersion: 2` | `buildOfflineExecutionEnvelope`     |
| `execution-envelope.transaction.v2.json` | `TransactionExecutionEnvelope` | `schemaVersion: 2` | `buildTransactionExecutionEnvelope` |
| `journal-record.v1.json`                 | durable `JournalRecord`        | `schemaVersion: 1` | `JournalStore.claim` raw record     |
| `persisted-run-plan.v2.json`             | `PersistedRunPlan`             | `schemaVersion: 2` | `buildPersistedRunPlan`             |
| `offline-queue-entry.v2.json`            | `OfflineQueueEntry`            | `schemaVersion: 2` | `enqueueOfflineMutationAsync`       |

The journal record is seeded in-flight (`status: "pending"`) for the `postOrder` step of
`run-format-evolution`, so replay also proves unresolved work is preserved and can be reconciled
before the queued offline entry drains.

## Rules for the next format bump

1. **Add the fixture first.** Commit a frozen record of the currently released format before
   changing the parser or writer.
2. **Register a forward migration.** Add one `fromVersion -> fromVersion + 1` step per affected
   family to `FORMAT_MIGRATIONS` in
   `packages/rondo-stacks/src/format-evolution.ts` and update
   `FORMAT_EVOLUTION_VERSIONS` only when the migration ships.
3. **Keep older fixtures.** Frozen files are never edited or replaced; a bump adds new files
   beside the old ones.
4. **Test against an in-flight journal.** `packages/rondo-stacks/src/r13-a5-format-evolution.test.ts`
   must upgrade every frozen record, keep unresolved work visible, and prove an unknown future
   version is `corrupt` / `quarantined` / rejected with zero remote dispatch.
5. **Never edit a frozen fixture to make a test pass.** If a parser change rejects a frozen
   record, add the migration step; if the runtime does not understand a future version, fail
   closed.

## Generation

Fixtures were written with the production builders at a fixed clock (`1780000000000`). The
frozen JSON is pretty-printed for review; tests parse it directly through the public parsers and
`JournalStore` raw-record seed helpers, never through fixture-specific shortcuts.
