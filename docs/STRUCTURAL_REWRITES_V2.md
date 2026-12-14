# Rondo Structural Rewrites v2 Tracker

> **3-Way Consensus (Antigravity + Codex `gpt-6.2-sol` + Claude `claude-opus-5-5`)** · Locked 2026-12-13 at `v0.2.0` (`ecc713c`)  
> **Working tracker:** delete once Waves A–F (+ B-J) are complete and committed on `main`.

## Global Invariants (Required for Every Wave)

- **`StackSpec` v1.2 wire compatibility:** Every shipped template, catalog entry, and `version: 1` spec round-trips cleanly.
- **Public SDK API stability:** `@tamesystems/*` `api-report` stays unchanged unless explicitly scoped.
- **Safety mutation ratchet:** All 85 baseline safety mutants plus every new Wave A–F safety mutant apply cleanly and stay killed (`pnpm run mutation`).
- **Verification gates:** `pnpm run verify`, `pnpm run sim`, `pnpm run check:statecharts`, and real Chrome Classic Page smoke (`pnpm run smoke:all`) pass.
- **Bundle budget:** Classic Page release stays at or below the ~841 KiB ZIP budget.

---

## Wave A — P0 Safety, Integrity & Broken-Output Hotfixes (+ Mutants)

- [x] **A.1 — Split `#sessionEpoch` from `#runSeq` (`packages/rondo-stacks/src/stack-session.ts`):** Stop `onEnter` queries from incrementing the guard shared by async recovery hydration (`#checkAsyncMutationCheckpoint`, `#checkBulkRecovery`, `#hydrateJournalRuns`, offline-queue hydration).
- [x] **A.2 — Scope `StackSession` reset & persisted recovery state by `(specId, userId, environment)` (`packages/rondo-stacks/src/stack-session.ts`, `bulk-recovery.ts`, `offline-queue.ts`, `mutation-journal.ts`):** Prevent cross-user resource replies and persisted recovery state from leaking across Perspective/Android user switches.
- [x] **A.3 — Eliminate transaction double-dispatch (`packages/rondo-stacks/src/transaction-runner.ts`, `session-transactions.ts`):** Classify only `invokeStepBinding` errors as `paused_failed`; post-reply state/settlement errors halt as `paused_unconfirmed`; resume must refuse any step whose status is still `dispatched`.
- [x] **A.4 — Fix single-tab & cross-tab offline enqueue race (`packages/rondo-stacks/src/offline-queue.ts`, `session-transactions.ts`):** Guard enqueue with serialized RMW lock (`withOfflineQueueRmwLock`) and settle by re-reading raw storage and updating strictly by entry `id` (never writing back a stale snapshot).
- [x] **A.5 — Fix single-mutation checkpoint fail-open & wipe (`packages/rondo-stacks/src/bulk-recovery.ts`):** Stop silently swallowing storage write failures on mutation checkpoints; never `clear()` an existing `pending`/`uncertain`/`quarantined` journal record before claiming a new attempt.
- [x] **A.6 — Preserve UDO draft `sourceFingerprint` (`packages/rondo-orchestrator/src/draft-workspace.ts`):** Keep `stored.sourceFingerprint` on `hydrateStoredDraft` so `@tamesystems/jde-orchestrator`'s optimistic concurrency guard catches stale local drafts instead of dropping new server inputs.
- [x] **A.7 — Recursive `StackAction[]` validation (`packages/rondo-stacks/src/spec.ts`, `stack-patch.ts`):** Validate every action-bearing field (including nested `onSuccess`) and button payload so untrusted Mode A / AI / MCP payloads never throw raw `TypeError` inside `lintStackSpec`.
- [x] **A.8 — Fail-closed spec signature policy (`packages/rondo-stacks/src/spec-signing.ts`, Mode A loaders):** Never report an unverified envelope as `signed: true`; wire `verifyOptions` into Player, Android Player, and Ignition Mode A loaders.
- [x] **A.9 — Fix Studio's broken Android ZIP export & CLI generated lock (`packages/rondo-packager/src/android-project.ts`, `scripts/android-generators.ts`):** Emit the missing `./src/App.tsx`, `src/storage.ts`, `tsconfig.json`, and `metro.config.cjs` in Studio's Android ZIP and fix the non-mutually-exclusive generated SQLite lock in CLI templates.
- [x] **A.10 — Owner-checked Ignition DELETE lock release (`packages/rondo-ignition-module/.../E1StacksRouteCore.java`, `E1StacksGatewayHook.java`):** Honor `ownerId` (query → body → caller session) on lock release so a stale/foreign release cannot delete another session's active station lease.
- [x] **A.11 — Reproduction/model tests & safety mutants (`wave-a-p0-safety.test.ts`, `scripts/mutants.ts`):** Added targeted reproduction tests and 9 new Wave A safety mutants (94 total).

---

## Wave B — Unified Fail-Closed Write Pipeline, Real Host `JournalStore` Wiring & Ed25519 Signing

- [x] **B.1 — Single `dispatchJdeWrite` pipeline on `@tamesystems/durable-effects`:** Route single calls, bulk rows, saga steps, offline replay, F00165 attachments (`session-attachments.ts`), UBE submits (`session-ube.ts`), email summaries, and Psychoscript `invoke` (`script-runner.ts` halts further writes on `unknown`) through atomic claim + revision-checked settlement + one shared uncertain-write gate & reconciliation inbox.
- [x] **B.2 — Wire real `JournalStore` adapters on every host:** Web Classic Pages → `@tamesystems/durable-effects/indexeddb` (origin-scoped + Web Locks); Android → `@tamesystems/durable-effects/expo-sqlite` (`best-effort` until device matrix passes); Ignition → Gateway Journal v1 adapter + periodic lease renewal. Keeps v0.1.0 checkpoint reader fallback for one release.
- [x] **B.3 — Versioned Ed25519 asymmetric spec signing:** Signs/verifies `e1-signed-stack-v2` via `@noble/ed25519` + `@noble/hashes/sha2` (strict RFC 8032 `zip215: false`) with bake-time pinned `keyId` public keys; rejects legacy v1 HMAC in Production (`PD*`/`JPD*` or when `publicKeys` pinned).
- [x] **Wave B-J (Parallel Ignition Java Gateway):** Added `renewLock` + `POST /locks/:station/:name/renew`, Gateway-side `isLockHeldBy` dispatch guard (`409 LOCK_LOST`), and retired the dead/unsafe `AisProxyClient.java` proxy checkpoint side-writer (verified via JUnit 5 `:gateway:test`).

---

## Wave C — Authoritative `StackSession` FSM, Document Revision Ownership & Workbench Overlay Union

- [x] **C.1 — Authoritative `session-fsm.ts`:** Derive `busy` directly from `xstate/fsm` phase (+ reconcile checking), reject disallowed transitions (`tryTransitionSessionFsm`/`canTransitionSessionFsm`), auto-clear `#pendingConfirm` when leaving `'confirming'`, and fix `#handleCallFailure` phase desync.
- [x] **C.2 — Explicit document revision ownership:** Created `document-revision.ts` (`DocumentRevisionToken`) binding `VisualStudio` Copilot ghost previews, drag previews, and async `runCardReadOnlySandboxPreview` replies to `(trackedSpecId, documentRevision)`.
- [x] **C.3 — Workbench & Orchestrator discriminated overlay unions:** Created `workbench-overlay.ts` replacing 6 independent modal booleans in `apps/studio/app/stacks/App.tsx`, and moved `liveRunConfirmModal` into `studio-chrome-fsm.ts` in `packages/rondo-orchestrator`.

---

## Wave D — Single-Source CSP-Safe `StackSpec` Schema + Complete Semantic Index

- [x] **D.1 — Zero-dep CSP-safe schema combinators:** Added `spec-schema.ts` exposing Standard Schema v1 (`~standard`) validators (`stackSpecSchema`, `stackPatchSchema`, `stackPatchesSchema`) and single-source `generateStackSpecJsonSchema()` parity-verified against `schema/stackspec.schema.json`.
- [x] **D.2 — Complete source-located semantic index (`stack-ir.ts`):** Extended `walkStackSpec` and `compileStackIR` beyond cards to top-level `resources`, `signals`, `transactions`, `approvals`, and `scripts` — driving `lint.ts` (`IGNITION_UNKNOWN_TAG` in `resources.*.params`/`enabled`, `signals.*.key`, `transactions.*.steps`, `approvals.*`) and per-call-site contract drift in `packages/rondo-orchestrator/src/impact.ts`.

---

## Wave E — Headless Block View Models Across Web, Handheld & Ignition

- [x] **E.1 — Full headless block view models (`block-viewmodels.ts`):** Unified per-row `currencyKey`/locale formatting (`formatTableColumnValue`), `filterStateKey` on Native (`resolveTableFilterStateKey`), `decisionBar` SLA rounding/tone/locale currency & post-decision reject-reason reset (`resolveDecisionBarViewModel`), row identity (`resolveTableRowIdentityKey`), and action availability (`resolveActionAvailability`) across `WorkflowBlocks.tsx`, `HandheldTableCards.tsx`, and `NativeStackBlocks.tsx`.

---

## Wave F — Isomorphic Target Compiler + Shared Mode A Host Kernel

- [ ] **F.1 — Pure `compileTarget(parsedSpec, target, opts)`:** Unify Studio export, `stack:bake`, and `stack:eject` across Classic Page, Android/iOS, and Ignition; move inlined string templates into real tested runtime modules; fix or fail-closed Ignition `--native-perspective-only`; split pure Classic Page zip rules out of `jde-classic-page`'s `node:fs` module.
- [ ] **F.2 — Framework-agnostic `createStackHostController` (`xstate/fsm`):** Unify the 6 duplicated Mode A/baked host shells (`player`, `player-android`, `IgnitionStackHost`, Studio baked page, ejected web/Android shells) with centralized environment trust policy & HTTP 444 re-auth.

---

## Progress Log

- **2026-12-13 (Consensus Locked):** Antigravity, Codex (`gpt-6.2-sol`), and Claude (`claude-opus-5-5`) completed two independent read-only audit rounds at `ecc713c` and locked Waves A–F (+ parallel B-J).
- **2026-12-13 (Wave A Complete):** Shipped all 10 P0 safety/integrity/broken-output fixes (`#sessionEpoch` vs `#runSeq` split, `(specId, userId, env)` reset & `ownerIdentity` persisted recovery scoping, transaction post-reply `paused_unconfirmed` + refuse `dispatched` on resume, serialized offline-queue RMW + settle-by-id, fail-closed single-mutation checkpoints + no `clear()`-before-`claim()`, preserved UDO draft `sourceFingerprint`, recursive `StackAction[]` validation in `parseStackSpec` & `parseStackPatch`, fail-closed `verifySignedStackEnvelope` + Mode A `verifyOptions` plumbing, complete Android ZIP with `src/App.tsx` + queued CLI SQLite locks, and owner-checked Ignition Java DELETE lock release). Verified: `pnpm run verify` (164/164 test files, 1,062/1,062 tests, 0 lint/type/Kento errors, `api-report` unchanged), `pnpm run sim`, `pnpm run smoke:all`, and 14/14 Wave A + offline-queue safety mutants killed (94 total mutants).
- **2026-12-13 (Wave B + B-J Complete):** Shipped unified `dispatchGuardedJdeWrite` across F00165 attachments, UBE submits, and email summaries + unified reconcile blocking across `pendingReconcile`/`paused_unconfirmed`/`stopped` bulk + Psychoscript post-unknown mutation halt; wired real `JournalStore` adapters on Web (origin-scoped IndexedDB + Web Locks), Android (`@tamesystems/durable-effects/expo-sqlite`), and Ignition (Gateway JournalStore + periodic lock lease renewal); shipped v2 Ed25519 asymmetric spec signing (`@noble/ed25519` + `@noble/hashes/sha2`, strict RFC 8032, pinned `keyId` rotation, PD rejects legacy HMAC); and shipped Ignition Java Gateway lease renewal (`POST /locks/:station/:name/renew`), Gateway-side dispatch lease guard (`409 LOCK_LOST`), and retirement of the unsafe proxy checkpoint side-writer. Verified: `pnpm run verify` (165/165 test files, 1,070/1,070 tests), `pnpm run sim`, `pnpm run smoke:all`, 5/5 Wave B mutants killed (99 total), and Java `:gateway:test` (`BUILD SUCCESSFUL`).
- **2026-12-13 (Wave C Complete):** Made `session-fsm.ts` authoritative (`busy` derived from FSM, disallowed transitions explicitly rejected, `#pendingConfirm` auto-cleared when leaving `'confirming'`, `#handleCallFailure` phase desync fixed), added explicit `DocumentRevisionToken` ownership for `VisualStudio` Copilot ghost previews / drags / async sandbox previews, and replaced the 6 Workbench modal booleans in `App.tsx` (`workbench-overlay.ts`) and `liveRunConfirmOpen` in `OrchestratorStudio.tsx` (`studio-chrome-fsm.ts`) with discriminated unions. Verified: `pnpm run verify` (167/167 test files, 1,074/1,074 tests), `pnpm run sim`, and Wave C mutant killed (100 total).
- **2026-12-13 (Wave D Complete):** Shipped CSP-safe Standard Schema v1 (`~standard`) wrappers + JSON Schema parity verification (`spec-schema.ts`), extended `walkStackSpec` / `compileStackIR` to top-level `resources`, `signals`, `transactions`, `approvals`, and `scripts` (automatically catching `IGNITION_UNKNOWN_TAG` across all 5), and upgraded `packages/rondo-orchestrator/src/impact.ts` to check orchestration contract drift per call site. Verified: `pnpm run verify` (169/169 test files, 1,078/1,078 tests), `pnpm run sim`, and Wave D mutant killed (101 total).
- **2026-12-13 (Wave E Complete):** Unified headless block view models (`formatTableColumnValue`, `resolveTableFilterStateKey`, `resolveTableRowIdentityKey`, `resolveActionAvailability`, `resolveDecisionBarViewModel`) across Web (`WorkflowBlocks.tsx`), Web Handheld (`HandheldTableCards.tsx`), and React Native (`NativeStackBlocks.tsx`), eliminating per-row `currencyKey`, Native `filterStateKey`, and `decisionBar` SLA/currency/reason-reset drift (net −160 LOC in renderers). Verified: `pnpm run verify` (170/170 test files, 1,081/1,081 tests), `pnpm run sim`, and Wave E mutant killed (102 total).
