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

## Phase 4 — Expand Tier-0 Coverage, Z3 Proofs & Qualification Depth

- [ ] **4.1 Promote Additional Pure Safety Kernels to Tier-0**
  - [ ] Pin `packages/rondo-stacks/src/classify.ts`, `packages/rondo-stacks/src/scan-match.ts`, and `packages/rondo-stacks/src/collections.ts` in `docs/verifiability/tier0-manifest.json` under the Oxc AST purity gate and drive each to 100% resolved AST mutation obligations.
- [ ] **4.2 Expand Z3 SMT Theorems & Formal Protocol Conformance**
  - [x] Added Z3 SMT UNSAT theorem + live TS witness replay (`THM-SCAN-01`) for `jde-wire/src/reply-scan.ts` (grid rowset/gridData isolation & `REPLY_DEPTH_MAX`/`REPLY_NODES_MAX` fail-closed bounds).
  - [ ] Add Z3 SMT UNSAT theorem + live TS witness replay for `rondo-stacks/src/classify.ts` (positive-evidence parity with `jde-wire`).
  - [ ] Add production trace-replay conformance tests for `docs/models/stacks-bulk-protocol.json` against `StackSession` / `bulk-recovery.ts` (mirroring `durable-effects/src/protocol-conformance.test.ts`).
- [ ] **4.3 Expand Multi-Frame DST & Non-Vacuous Browser-LTL Coverage**
  - [ ] Add multi-frame DST fault scenarios covering `compare.ts` freshness-check drift + post-unknown reconcile-check races under virtual-clock latency and storage quota faults.
  - [ ] Expand `scripts/browser-ltl.ts` (`--mode=orchestrator` and Studio preview flows) with non-vacuous trigger assertions and wire `--mode=orchestrator` into `pnpm run qualify --full`.
