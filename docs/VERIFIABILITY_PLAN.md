# Rondo Verifiability Ratchet Plan (Three Guarantees)

Living engineering plan for raising Rondo (`e1-pages`) beyond conventional test coverage into an engineering system that **continuously makes software easier to verify while mechanically enforcing increasingly strong guarantees** — inspired by SQLite's TH3 qualification split, `mizchi/mutator`'s diff-driven AST mutation, `ExpoSE`'s witness synthesis, and direct `Z3` SMT proofs.

> **Plain-text git ledger vs. local cache:** All committed ratchet manifests, mutation baselines, and Z3 proof records live as **deterministic, sorted plain-text JSON** under `docs/verifiability/` so every PR shows exact human-readable diffs with zero binary blobs in git. A gitignored local cache (`.verifiability-cache/`) accelerates incremental local reruns by content hash.

---

## The Three Guarantees

1. **Guarantee 1 — Truthful Outcomes:** Every safety decision (`confirmed`, `absent`, `ambiguous`, `uncertain`, `rejected`) requires positive evidence; incomplete, conflicting, or truncated data settles to a documented conservative state.
   - *Gate:* **Tier-0 AST mutation ratchet** (`docs/verifiability/ratchet-baseline.json`, publishing raw counts for `killed`, `survived`, `equivalentWithProof`, `compileError`, `timeout`, `inconclusive`) plus **Z3 SMT proofs with live TS witness replay** (`docs/verifiability/z3-proofs.json`).
2. **Guarantee 2 — Safe Effects Under Declared Host Assumptions:** An in-scope write requires a committed atomic claim; stale attempts or revisions cannot settle it; uncertainty halts automatic replay until authorized operator reconciliation.
   - *Gate:* Formal protocol models (`docs/models/*.json`) with attempt/revision identity, claim/settlement failures, and remote commit-after-lost-reply, plus production trace-replay conformance tests and multi-frame DST fault injection.
3. **Guarantee 3 — Every Change Preserves or Improves Verifiability:** A surviving mutant or hard-to-test branch is a **structural design signal** first:
   - Undefined policy → encode in a small, total, typed decision table.
   - Impossible/redundant branch → delete dead code (e.g., redundant `null/undefined` check removed from `field-rules.ts`, `Math.min`/`Math.max` in `values.ts`) or tighten types.
   - Impure helper mixed into a pure kernel → extract ambient side effects (e.g., `createDefaultId` extracted from `durable-effects/src/internal-utils.ts` into `default-id.ts`) behind AST purity gates enforced in `scripts/architecture.test.ts`.

---

## Phase 1 — Close Live Boundary Gaps + Tier-0 Purity Gate + AST Mutation Ratchet

- [x] **1.1 Fix 3 Live Safety Boundary Bugs Reproduced at `v0.4.0`**
  - [x] `packages/rondo-stacks/src/compare.ts`: Added `buildStrictRowIdentityKey` rejecting incomplete/empty identity tuples (`undefined`, `null`, blank string) before indexing or matching so `{}` vs `{}` never confirms; treated as `invalid-key` / `ambiguous`.
  - [x] `packages/rondo-stacks/src/classify.ts` & `stack-session.ts`: Added `classifyJdeMutationOutcome` aligned with `@tamesystems/jde-wire` `classifyMutationOutcome` so arbitrary unrecognized replies (e.g., `{ foo: 1 }`) settle to `unknown`, never `confirmed`.
  - [x] `packages/rondo-stacks/src/mutation-checkpoint-journal.ts`: Added `withFallbackScopeMutex` serializing `claim`/`settle`/`clear` per `scopeKey` with Web Lock coordination so concurrent same-scope fallback `dispatchPreparedMutation` calls cannot both reach `send`.
  - [x] `packages/rondo-stacks/src/scope-key.ts`: Normalized unpaired UTF-16 surrogates via `toWellFormed()` before `encodeURIComponent` so scope key encoding never throws `URIError`.
- [x] **1.2 Tier-0 Verifiability Manifest & AST Purity Gate**
  - [x] Created `docs/verifiability/tier0-manifest.json` pinning 8 Tier-0 decision kernels (`jde-wire/src/{reply,reply-scan,grid}.ts`, `durable-effects/src/internal-utils.ts`, `rondo-stacks/src/{values,field-rules,scope-key,compare}.ts`), pinned Oxc AST operator set (`oxc-ast-v1`), and forbidden effect primitives.
  - [x] Implemented native Rust `oxc-parser` AST purity gate (`scripts/tier0-purity.ts`) wired into `scripts/architecture.test.ts` (0 violations across all 8 kernels; extracted `createDefaultId` to `packages/durable-effects/src/default-id.ts` with 0 public API diff).
- [x] **1.3 AST Mutation Engine + Plain-Text Ratchet Baseline (`scripts/ast-mutate.ts`)**
  - [x] Implemented deterministic parallel Oxc AST mutation engine (`BooleanLiteral`, `ConditionalBoundary`, `EqualityOperator`, `LogicalOperator`, `UnaryNegation`) with Oxc syntax pre-check, isolated `stdout`/`stderr` capture + `--maxWorkers=1` per worker (eliminating Vitest `--bail 1` multi-worker drop races so `inconclusive === 0` is enforced as a ratchet gate), content-hashed local verdict cache in `.verifiability-cache/ast-mutants-v1.json`, Z3 equivalence proof lookup, and `--list` / `--file=...` / `--changed` / `--jobs=N` / `--update-baseline` modes.
  - [x] Committed deterministic sorted plain-text baseline `docs/verifiability/ratchet-baseline.json` enforcing monotonic non-regression (`maxSurvivedCeiling`, plus `0` timeout/inconclusive) across all 8 Tier-0 kernels (455 total AST mutant sites after Guarantee 3 simplifications).

---

## Phase 2 — Direct Z3 SMT Witness Synthesis, Equivalence Proofs & Protocol Conformance

- [x] **2.1 Direct Z3 SMT Verification & Witness Synthesis (`scripts/z3-verify.ts`)**
  - [x] Implemented `scripts/z3-verify.ts` (`pnpm run verify:z3`, wired into `pnpm run verify`) proving 11 core safety theorems `UNSAT` via `z3-solver` with direct live TypeScript witness replay across `durable-effects`, `compare.ts`, `field-rules.ts`, `grid.ts` (`THM-GRID-01`), `reply-scan.ts` (`THM-SCAN-01`), `values.ts`, `jde-wire`, and `classify.ts`.
  - [x] Committed sorted plain-text proof ledger `docs/verifiability/z3-proofs.json` (checked by both `pnpm run verify:z3` and `scripts/architecture.test.ts`).
- [x] **2.2 Ratchet Tier-0 Kernels Toward 100% Resolved AST Mutation Obligations**
  - [x] Driven **all 8 of 8 pinned Tier-0 kernels to 100.00% resolved (`maxSurvivedCeiling: 0`, `inconclusive: 0`, `455/455` killed)**: `durable-effects/src/internal-utils.ts` (29/29), `jde-wire/src/grid.ts` (115/115; eliminated 22 redundant AST branches + fixed `ast-mutate.ts` worker determinism), `jde-wire/src/reply.ts` (2/2), `jde-wire/src/reply-scan.ts` (122/122; eliminated 28 redundant AST branches via `ReadonlySet` policy tables, `Math.min`, and unified `for (let node = ...)` worklist loops + exact depth/budget/summary/isolation tests + Z3 `THM-SCAN-01`), `rondo-stacks/src/compare.ts` (123/123; eliminated 11 redundant AST branches + tightened leading-zero code matching so `'0.5'` vs `'0.50'` compares numerically), `rondo-stacks/src/field-rules.ts` (31/31), `rondo-stacks/src/scope-key.ts` (14/14), `rondo-stacks/src/values.ts` (19/19).
- [x] **2.3 Upgrade Formal Protocol Models, Production Trace Replay & Browser-LTL Triggers**
  - [x] Upgraded `docs/models/durable-effects-protocol.json` + `.rules.json` with `recordAttempt`, `recordRevision`, `CLAIM_FAIL`, `SETTLE_WRITE_FAIL`, and `SETTLE_UNCERTAIN_REMOTE_COMMIT` + `RemoteCommitNeverSilentlyRejected` invariant (0 broken via `pnpm run check:statecharts`).
  - [x] Fixed stale `packages/e1-stacks` citations in `docs/models/stacks-bulk-protocol.rules.json` → `packages/rondo-stacks`.
  - [x] Added direct production trace-replay conformance test (`packages/durable-effects/src/protocol-conformance.test.ts`).
  - [x] Upgraded `scripts/browser-ltl.ts` with non-vacuous trigger counters (`designSteps`, `modalOpens`, `modalDismiss`, `preflightErrors`, `callingBanner`) and vacuous-run guard.

---

## Phase 3 — SQLite TH3-Style Qualification Harness & Public/Private Boundary

- [x] **3.1 Unified Release Qualification Driver (`pnpm run qualify` / `scripts/th3-qualify.ts`)**
  - [x] Created `scripts/th3-qualify.ts` (`pnpm run qualify` for Public PR Ratchet; `pnpm run qualify --full` for TH3 Release Qualification) orchestrating Tier-0 purity, Z3 SMT proofs, formal statecharts, Tier-0 AST mutation ratchet, multi-frame DST, and non-vacuous real-Chrome LTL fuzzing.
  - [x] Updated `docs/TESTING.md` with the 104 handcrafted mutant count, Z3 SMT proofs, Tier-0 AST mutation ratchet, and the Public PR Ratchet vs. Private TH3 Release Qualification contract.

---

## Phase 3.5 — Architectural Step-Back Rewrites (Opus 5.5 + Codex GPT-6.2 Sol Audit at `4b9a373`)

Consensus structural rewrites prioritized ahead of Phase 4 expansion after completing Phases 1–3, eliminating duplicated safety policies, live write-path / reconciliation bugs, and false-confidence checks:

- [x] **R1 (P0) — Give `@tamesystems/jde-wire` Sole Authority Over Reply & Mutation Classification**
  - [x] Consolidated envelope evidence and explicit `'read' | 'mutation'` settlement (`classifyOutcome`, `classifyReadOutcome`, `classifyMutationOutcome`) in `packages/jde-wire/src/{reply,reply-scan,grid,operation,index}.ts` (with API report updated in `packages/jde-wire/etc/jde-wire.api.md` and `9/9` Tier-0 kernels at `100%` AST mutation resolution = `484/484` killed, fixing live `rondo-stacks` false-success drift on `{ errorCode: "500", ok: true }`, `{ moreRecords: true, jde__status: "SUCCESS" }`, `{ status: 200 }`, `{ ok: true }`, and `{ jde__simpleMessage: "..." }`).
  - [x] Shrunk `packages/rondo-stacks/src/classify.ts` to a thin total mapping + operator copy + bounded raw-body diagnostics adapter; deleted duplicated `scopes()`, `hasFailureSignal`, `hasWarningOrErrors`, and `hasScopeMutationAck` tables.
  - [x] Routed all mutation dispatch paths (`session-bulk.ts`, `transaction-runner.ts`, `transaction-foreach.ts`, `session-attachments.ts`, `session-transactions.ts`, plus `stack-session.ts` `#applyReply`, `jde-catalog.ts` publish/rollback, and `script-runner.ts` mutation mode) through `classifyJdeMutationOutcome` (extracting read-only `executeFreshnessStep` to `transaction-freshness.ts`) and added an `architecture.test.ts` guard forbidding read-classifier imports in mutation dispatchers and duplicate envelope helpers in `classify.ts`.
  - [x] Verified all 21 captured AIS fixtures (`fixtures/jde/`, `pnpm run check:jde-drift`), updated handcrafted classification mutants in `scripts/mutants.ts`, and added fast-check differential parity tests in `packages/rondo-stacks/src/classify.property.test.ts` (replacing the Phase 4.2 `classify.ts` Z3 parity theorem by construction).
- [x] **R2 (P0) — Replace Tautological Z3 Formulas With Implementation-Bound Decision Verification**
  - [x] Replaced all hand-written `P ∧ ¬P` Z3 formulas and discarded `expectSat` models in `scripts/z3-verify.ts` with a shared implementation-bound verification engine (`scripts/z3-engine.ts`) that executes all 9/9 Tier-0 production kernels across 1,630 concrete decision-table rows, encodes the observed `(input, actualOutput)` relations directly into Z3, proves independent safety violations `UNSAT` and reachability checks `SAT` with explicit `model.eval(...)` extraction, and replays 58 Z3 All-SAT synthesized boundary witnesses live (catching and fixing a real live bug in `packages/rondo-stacks/src/values.ts` where `parseDecimal('.25', { allowCurrencyAndCommas: true })` returned `invalid` instead of being a superset of strict decimals).
  - [x] Upgraded `docs/verifiability/z3-proofs.json` to v2 with live solver verdicts, `observedRows`, and `synthesizedWitnesses` across all 13 theorems (adding `THM-ID-01` and `THM-SCOPE-01` for 9/9 Tier-0 coverage), enforced full canonical manifest deep-equality validation in `scripts/z3-verify.ts` + schema/coverage checks in `scripts/architecture.test.ts`, and added `scripts/z3-verify.test.ts` proving broken production observers yield concrete Z3 SAT counterexamples and any single-field ledger tampering fails validation.
- [x] **R3 (P0) — Single Strict Identity-Key Authority, Live `compare`/`scanMatch`/`forEach` Bug Fixes & Pure `decide*` Split**
  - [x] **R3.1 Live Safety Fixes + Single Strict `identity-key.ts` Authority:**
    - [x] Extract strict `buildRowIdentityKey` (`string | undefined`, `toWellFormed()` + `encodeURIComponent`) into pure Tier-0 `packages/rondo-stacks/src/identity-key.ts` and move `formatDisplayValue` into `packages/rondo-stacks/src/values.ts` (breaking `compare.ts -> collections.ts -> eval.ts -> rondo-host`).
    - [x] Enforce single identity-key authority in `scripts/architecture.test.ts` and pin `identity-key.ts` in `tier0-manifest.json` + `ratchet-baseline.json` at 100% AST mutation kill rate.
    - [x] Activate the previously dead blank-key guard in `packages/rondo-stacks/src/transaction-foreach.ts` so blank-key items fail before journaling/dispatch.
    - [x] Reject missing identity fields in keyed `collections.ts` `append`/`upsert` and prevent blank-key collisions in `patch`/`remove`.
    - [x] Fix `packages/rondo-stacks/src/compare.ts`: traverse arrays in `scanTruncatedFlag` (`{ results: [{ moreRecords: true }] }`) and fail closed (`inconclusive` / `ambiguous`) when fresh rows contain invalid-key rows (e.g., `[{}]`).
    - [x] Fix `packages/rondo-stacks/src/scan-match.ts`: respect `pick: 'unique'` on ambiguous pack-table barcode conversions instead of silently picking the first pack entry.
  - [x] **R3.2 Pure `resolve*` / `decide*` Split (Pre-4.1):**
    - [x] Split `packages/rondo-stacks/src/scan-match.ts` into pure Tier-0 decision kernel `packages/rondo-stacks/src/scan-match-decision.ts` (`decideScanMatch`, importing only `./values.ts`, zero `eval.ts` / wall-clock / host imports) and thin `resolveScanMatchInput` / `evaluateScanMatch` adapter.
    - [x] Split `packages/rondo-stacks/src/collections.ts` into pure Tier-0 decision kernel `packages/rondo-stacks/src/collections-decision.ts` (`decideCollectionAction`, importing only `./identity-key.ts` and `./values.ts`, zero `eval.ts` / wall-clock / host imports, eliminating unreachable identity/fallback branches) and thin `resolveCollectionInput` / `applyCollectionAction` adapter.
    - [x] Re-exported `decideScanMatch`, `resolveScanMatchInput`, `decideCollectionAction`, and `resolveCollectionInput` from `packages/rondo-stacks/src/core.ts`, enforced AST purity and zero-duplication split boundaries in `scripts/architecture.test.ts`, and added direct unit + `fast-check` property suites (`scan-match-decision.test.ts`, `collections-decision.test.ts`).
- [x] **R4 (P0/P1) — Honest Mutation Ratchet, Transitive Purity Gate & CI Enforcement**
  - [x] Enforced clean-suite preflight (`verifyCleanBaselineAsync`) in `scripts/ast-mutate.ts`, separated `killed` vs. `crashed` vs. `compileError` vs. `timeout` vs. `inconclusive` vs. `survived` verdicts (`ratchet-baseline.json` v2), and computed transitive value-import closures (`computeTransitiveValueClosure`) in `scripts/tier0-purity.ts` (also forbidding `globalThis`, `self`, `top`, and dynamic `import()`) across purity checks, `--changed`, and `.verifiability-cache/ast-mutants-v2.json` cache invalidation.
  - [x] Enforced strict per-package Tier-0 test sets (`resolveKernelTestFiles`, zero cross-package kill credit — removed `rondo-stacks` test from `jde-wire/src/reply-scan.ts`), asserted live `enumerateAstMutants().length === baseline.total` + count conservation in `scripts/architecture.test.ts`, wired cold sweeps (`--no-cache`) into `pnpm run qualify --full`, and wired `pnpm run mutate:tier0 -- --changed` into `.github/workflows/ci.yml`.
  - [x] Upgraded operators to `oxc-ast-v2` (adding `SetEntryDeletion`, `PolicyTableEntryDeletion`, and `ReturnValueMutation` -> 9/9 Tier-0 kernels at 100.00% resolved: `575/575`, `521` killed + `54` crashed, `0` survived, `0` timeout, `0` inconclusive; eliminated redundant `'drifted'` internal sentinel in `compare.ts` and closed 24 policy-table/isolation/return gaps in `jde-wire` & `values.ts`), unified `scripts/mutation-check.ts` and `scripts/ast-mutate.ts` onto shared `scripts/mutation-runner.ts`, and added unit tests in `scripts/verifiability-r4.test.ts`.
- [ ] **R5 (P0 — Reshaped by Audit #2 at `55b3a0b`: Opus 5.5 + Codex GPT-6.2 Sol) — Durable Write Convergence, Attempt-Bound Reconciliation & Single Protocol Harness**
  - [x] **R5.1 (P0) — Single KV `JournalStore` Authority, Legacy Admission Gate & Live `best-effort` Policy Guard:**
    - [x] Add `createKeyValueJournalStore` in `@tamesystems/durable-effects` built on Tier-0 `internal-utils.ts` (`computeClaimRecord`, `computeSettledRecord`, `assertCanClearRecord`, `assertValidScopeKey`, `serializeCheckedRecord`, `KeyedMutex`, optional cross-tab `locks`, optional `legacyDecode`), passing `runJournalStoreConformance`.
    - [x] Replace the drifted fallback `JournalStore` and `withFallbackScopeMutex` in `packages/rondo-stacks/src/mutation-checkpoint-journal.ts` with `createKeyValueJournalStore`; keep unresolved/corrupt legacy `v0.1.0` checkpoints blocking even when `env.journalStore` is strict.
    - [x] Add explicit `StackRuntimeEnv.mutationDurability?: 'strict' | 'accept-best-effort'` so `prepared-dispatch.ts` never computes `allowBestEffortMutations` from `store.durability`; opt in explicitly by name in Android (`sqlite-runtime-env.ts`), Ignition (`rondo-ignition-web/src/runtime-env.ts`), and `createMemoryStackRuntimeEnv`, while failing closed (`DurabilityPolicyError` → `blocked`) on unconfigured best-effort hosts.
    - [x] Enforce via `scripts/architecture.test.ts` that no ad-hoc `JOURNAL_RECORD_VERSION` / `JournalRecord` store construction exists outside `packages/durable-effects` and `prepared-dispatch.ts` never derives `allowBestEffortMutations` from `store.durability`.
  - [x] **R5.2 (P0) — Immutable `(scope, attempt, revision)` Claim Tokens, Active-Ownership Reconcile Guard & Live Bug Fixes:**
    - [x] Preserved active dispatch ownership in `@tamesystems/durable-effects` `reconcileAttempt` (`packages/durable-effects/src/kernel.ts`) via per-`JournalStore` active-dispatch tracking across `runDurableEffect` and `runDurableSteps`, rejecting concurrent reconciliation of live in-flight `pending` attempts with `AttemptConflictError` while still allowing crash recovery of orphaned `pending` records.
    - [x] Carried immutable `{ scopeKey, attemptId, revision }` claim tokens (`MutationCheckpointToken`, `mutationCheckpointTokenOf`, `mutationCheckpointTokenKey`) on `MutationCheckpoint` from claim through `settle`, `resolveMutationCheckpointAsync` (`reconcileAttempt`), UI attestation (`StackRenderer.tsx`, `NativeStackRenderer.tsx`), and revision-checked `clearMutationCheckpointByTokenAsync`; captured frozen attempt `reconcileInputs` + `baselineRows` before dispatch; kept UI locked until async revision-checked `acknowledgeReconcile` succeeds; deleted blind scope-only `clearMutationCheckpoint` / `clearMutationCheckpointAsync` / `writeMutationCheckpoint`, `updatedAt` timestamp attestation/bulk dismissals, and non-unique `mc-<ms>-<seq>` attempt IDs (replaced by `createUniqueToken()` and FNV-1a legacy content revisions).
    - [x] Fixed all 4 reproduced live defects (covered by `packages/rondo-stacks/src/r5-2-claim-tokens-reconcile.test.ts` + `scripts/architecture.test.ts`): routed mutating Psychoscript execution through branch-scoped `dispatchPreparedMutation` (deleting `#recordMutationCheckpoint` / `#settleScriptCheckpoint`), moved `outcome.status !== 'success'` check before writing `targetStateKey` in `#applyReconcileQueryReply`, stopped `readMutationCheckpointAsync` / `readMutationCheckpoint` from swallowing storage read errors (failing closed in `StackSession` `#checkpointHydration = 'error'`), and removed `matchesOwnerIdentity` filtering on blocking checkpoints so active durable locks are never silently hidden.
  - [ ] **R5.3 (P0) — Converge Bulk, Transactions/`forEach`, Offline Sync & Scripts Onto `@tamesystems/durable-effects`:**
    - [ ] Route bulk rows (requiring durable claim before dispatch — never sending after ledger quota failure), transaction steps & `forEach` units (eliminating last-writer-wins `upsertJournalRunAsync` double-dispatch), offline sync, and scripts through `durable-effects` with read-legacy migration for existing persisted runs/checkpoints.
    - [ ] Collapse redundant status vocabularies (`in-flight|unknown`, `running|stopped`, `dispatched|unconfirmed|succeeded|failed`, `queued|dispatching|conflict`) onto `JournalRecordStatus` + wire outcome, and fix stale bulk rows dropping confirmed outcomes.
  - [ ] **R5.4 (P1) — Intent-Typed Invocation Boundary & Fail-Closed Thrown-Error Classification:**
    - [ ] Replace per-caller classifier selection and `MUTATION_DISPATCHER_FILES` with a single `invokeBinding(binding)` switching exhaustively on `binding.mode` (fixing bulk query bindings routed through mutation classification and removing the `dispatchedSpecId === ''` fail-open).
    - [ ] Centralize fail-closed `classifyThrown(error)` (returning `rejected` only on positive `not-sent` evidence and `uncertain` otherwise) and move diagnostics serialization after wire policy.
  - [ ] **R5.5 (P1) — Single Model-Driven Protocol Trace Harness & DST Unification (absorbs Phase 4.2 stacks replay & Phase 4.3 DST):**
    - [ ] Update `docs/models/durable-effects-protocol.json` + `.rules.json` to cover `quarantined`, live-reconcile/ownership, and failed claim/settle transitions; verify `file#exportName` citations in `scripts/architecture.test.ts`.
    - [ ] Build `createTracingJournalStore` + dispatch trace recorder replayed through `.agents/skills/stately/scripts/native-conform.mjs` with strict rejection of unknown events, incomplete traces, and missing required fault paths (failed claim, live reconcile, stale ack, remote commit after frame loss).
    - [ ] Retire the parallel `stacks-bulk-protocol.*` model once bulk converges onto `durable-effects`, and unify multi-frame DST (`simulation.test.ts`) on `createFaultyJournalStore` with independent remote-commit lifetime and freshness-drift / post-unknown reconcile races.
- [ ] **R6 (P1 — Added by Audit #2 at `55b3a0b`) — Replace Finite-Table Z3 Wrapper, Tighten Scalar Identity/Scan/Collection Contracts & Close Mutation/Purity/Release Loopholes**
  - [ ] **R6.1 (P1) — Retire Finite-Table Z3 Wrapper & Metadata Equivalence Bypass:**
    - [ ] Replace the ~2,500-line finite-row Z3 encoding layer (`scripts/z3-verify.ts`, `scripts/z3-engine.ts`, `docs/verifiability/z3-proofs.json` row-count ledger) with direct per-package `*.decision-table.test.ts` + `fast-check` property suites (retaining `z3-solver` only if a genuinely symbolic unbounded proof exists; otherwise drop the unused dependency and update Guarantee 1 wording honestly).
    - [ ] Delete the string-only `equivalentWithProof` mutant bypass in `scripts/ast-mutate.ts` until a checkable equivalence artifact exists.
  - [ ] **R6.2 (P1) — Normalize Identity Once & Fix Live `identity-key`/`scan-match`/`collections` Domain Holes (Pre-4.1):**
    - [ ] Replace display formatting + `toWellFormed()` in `identity-key.ts` with lossless/strict scalar key encoding so unpaired surrogates never collide with `\uFFFD` during reconciliation; reject object/non-scalar barcodes in `scan-match-decision.ts`; enforce post-patch key uniqueness in `collections-decision.ts`.
  - [ ] **R6.3 (P1) — Honest Mutation Credit, Closed Purity Graph & Unified Qualification/Release Entry Point (Pre-4.1):**
    - [ ] Fail the AST mutation ratchet on any `compileError` (operator defect), enforce a separate ratchet ceiling / reclassify the 54 `crashed` sites toward named behavioral assertions, and report structured runner verdicts directly in `th3-qualify.ts`.
    - [ ] Close Tier-0 purity gaps in `scripts/tier0-purity.ts` (forbid re-exports from forbidden modules, bare Node built-ins like `'fs'`, computed `Math['random']()`, and fail closed on unresolved import edges); include `vite.config.ts`, lockfile, `package.json`, and test setup in cache/`--changed` selection (cold sweep on unknown graph + actual pushed CI range); unify `scripts/release.ts` and `scripts/th3-qualify.ts` check registries.
- [ ] **R7 (P2 — Reshaped R6 + Phase 4.3 Browser LTL) — Deterministic Per-Obligation Browser Scenarios & Non-Vacuous LTL Antecedents**
  - [ ] Move antecedent trigger counting into `scripts/ltl.ts` (failing any applicable property with 0 triggers unless `vacuousOk`), eliminating ad-hoc counters in `scripts/browser-ltl.ts` and fixing the post-dismissal modal trigger bug and 10ms-vs-60ms calling-banner race.
  - [ ] Run deterministic per-mode scenarios (`studio`, `preview`, `orchestrator`) against one build in `pnpm run qualify --full` with held AIS replies, explicit positive controls (e.g., mutation succeeding in Run and blocked in Design), and supplemental seeded exploration recording full replay inputs/fixtures.

---

## Phase 4 — Expand Tier-0 Kernel Coverage (After R5–R7)

- [ ] **4.1 Promote Pure `decide*` Safety Kernels to Tier-0 (after R5.4, R6.2, R6.3)**
  - [ ] Pin pure `packages/rondo-stacks/src/scan-match-decision.ts` and `packages/rondo-stacks/src/collections-decision.ts` in `docs/verifiability/tier0-manifest.json` under the closed transitive Oxc AST purity gate and drive each to 100% behavioral AST mutation kill rate (do NOT promote `classify.ts`, which shrinks to thin operator copy over `@tamesystems/jde-wire` after R5.4).
- [x] **4.2 Legacy Phase 4.2/4.3 Items Consolidated Into R5.5 & R7**
  - [x] `THM-SCAN-01` grid isolation & fail-closed bounds verified (carried forward into `jde-wire` decision-table tests in R6.1).
  - [x] Stacks protocol trace-replay conformance and multi-frame DST freshness/reconcile races absorbed into **R5.5**; `--mode=orchestrator` and Studio preview qualification absorbed into **R7**.
