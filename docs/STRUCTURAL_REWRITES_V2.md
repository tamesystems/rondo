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

- [ ] **B.1 — Single `dispatchJdeWrite` pipeline on `@tamesystems/durable-effects`:** Route single calls, bulk rows, saga steps, offline replay, F00165 attachments (`session-attachments.ts`), UBE submits (`session-ube.ts`), email summaries, and Psychoscript `invoke` (`script-runner.ts` halts further writes on `unknown`) through atomic claim + revision-checked settlement + one shared uncertain-write gate & reconciliation inbox.
- [ ] **B.2 — Wire real `JournalStore` adapters on every host:** Web Classic Pages → `@tamesystems/durable-effects/indexeddb` (origin-scoped + Web Locks); Android → `@tamesystems/durable-effects/expo-sqlite` (deleting bespoke `sqlite-runtime-env.ts`, keeping `best-effort` until device matrix passes); Ignition → Gateway Journal v1 adapter + lease renewal. Keep v0.1.0 checkpoint reader for one release.
- [ ] **B.3 — Versioned Ed25519 asymmetric spec signing:** Sign in trusted Node tooling (`node:crypto`), verify with WebCrypto where supported and `@noble/ed25519` + `@noble/hashes/sha512` on RN Hermes & older browsers with bake-time pinned `keyId` public keys; keep legacy v1 HMAC only in migration/DV-PY tooling (never accepted in PD).
- [ ] **Wave B-J (Parallel Ignition Java Gateway):** Lease renewal endpoint + Gateway-side lease check at dispatch + retire dead/unsafe `AisProxyClient.java` 2xx/4xx-as-settled proxy checkpoint writer (gated on JUnit 5 + Ignition smoke).

---

## Wave C — Authoritative `StackSession` FSM, Document Revision Ownership & Workbench Overlay Union

- [ ] **C.1 — Authoritative `session-fsm.ts`:** Derive `busy`, `confirm`, and `reconcile` from `xstate/fsm` state, reject disallowed transitions, give foreground/recovery/resource work independent lifetimes, and further slim `stack-session.ts`.
- [ ] **C.2 — Explicit document revision ownership:** Bind `VisualStudio` drag/Copilot/sandbox-preview async work and `OrchestratorStudio` drafts to explicit document identity + base revision (enabling 3-way conflict review).
- [ ] **C.3 — Workbench & Orchestrator discriminated overlay unions:** Replace the 6 modal booleans / 48 mutable fields in `apps/studio/app/stacks/App.tsx` and modal flags in `OrchestratorStudio.tsx` with `studio-overlay.ts`-style discriminated unions.

---

## Wave D — Single-Source CSP-Safe `StackSpec` Schema + Complete Semantic Index

- [ ] **D.1 — Zero-dep CSP-safe schema combinators:** One source generating the strict `StackSpec` parser, `parseStackPatch` sub-parsers, Standard Schema v1 `~standard` interface, and build-time `schema/stackspec.schema.json` (zero `new Function`, within ~841 KiB Classic Page zip budget).
- [ ] **D.2 — Complete source-located semantic index (`stack-ir.ts`):** Extend `walkStackSpec` beyond cards to top-level `resources`, `signals`, `transactions`, `approvals`, and `scripts` — driving `lint.ts` (catching `IGNITION_UNKNOWN_TAG` in `resources.*.params`), `data-flow.ts`, per-call-site `impact.ts`, and `OrchestrationTestPanel.tsx`.

---

## Wave E — Headless Block View Models Across Web, Handheld & Ignition

- [ ] **E.1 — Full 13-kind headless block view models (`block-viewmodels.ts`):** Unify per-row `currencyKey`/locale formatting, `filterStateKey` on Native, `decisionBar` SLA rounding/tone/locale currency & post-decision reject-reason reset, row identity, and action availability across `TableBlock.tsx`, `HandheldTableCards.tsx`, `WorkflowBlocks.tsx`, and `NativeStackBlocks.tsx`.

---

## Wave F — Isomorphic Target Compiler + Shared Mode A Host Kernel

- [ ] **F.1 — Pure `compileTarget(parsedSpec, target, opts)`:** Unify Studio export, `stack:bake`, and `stack:eject` across Classic Page, Android/iOS, and Ignition; move inlined string templates into real tested runtime modules; fix or fail-closed Ignition `--native-perspective-only`; split pure Classic Page zip rules out of `jde-classic-page`'s `node:fs` module.
- [ ] **F.2 — Framework-agnostic `createStackHostController` (`xstate/fsm`):** Unify the 6 duplicated Mode A/baked host shells (`player`, `player-android`, `IgnitionStackHost`, Studio baked page, ejected web/Android shells) with centralized environment trust policy & HTTP 444 re-auth.

---

## Progress Log

- **2026-12-13 (Consensus Locked):** Antigravity, Codex (`gpt-6.2-sol`), and Claude (`claude-opus-5-5`) completed two independent read-only audit rounds at `ecc713c` and locked Waves A–F (+ parallel B-J).
- **2026-12-13 (Wave A Complete):** Shipped all 10 P0 safety/integrity/broken-output fixes (`#sessionEpoch` vs `#runSeq` split, `(specId, userId, env)` reset & `ownerIdentity` persisted recovery scoping, transaction post-reply `paused_unconfirmed` + refuse `dispatched` on resume, serialized offline-queue RMW + settle-by-id, fail-closed single-mutation checkpoints + no `clear()`-before-`claim()`, preserved UDO draft `sourceFingerprint`, recursive `StackAction[]` validation in `parseStackSpec` & `parseStackPatch`, fail-closed `verifySignedStackEnvelope` + Mode A `verifyOptions` plumbing, complete Android ZIP with `src/App.tsx` + queued CLI SQLite locks, and owner-checked Ignition Java DELETE lock release). Verified: `pnpm run verify` (164/164 test files, 1,062/1,062 tests, 0 lint/type/Kento errors, `api-report` unchanged), `pnpm run sim`, `pnpm run smoke:all`, and 14/14 Wave A + offline-queue safety mutants killed (94 total mutants).
