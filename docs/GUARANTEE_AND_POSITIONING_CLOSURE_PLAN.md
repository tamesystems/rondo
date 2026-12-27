# Rondo Post-GC-8 Structural Closure & Architecture Plan (Waves GC-9 – GC-16)

Wave-ordered engineering execution plan closing every P0/P1/P2 guarantee (M1–M11, E1–E9, SDK packages), Sales Safari beachhead (Understand, Compare, Author & Test), target surface (EnterpriseOne Classic Pages, Zebra/Honeywell Handhelds, Ignition 8.3 HMI), BA Workflow (1–8 + core JDE workflows), Gentle Slope, and public positioning gap uncovered by our two 20-agent `opencode-go/deepseek-v4.1-flash` research passes on 2026-12-26 (`main` at `fc2a5221`):

1. **20 Adversarial Defect Audits (`DS-01`–`DS-20`)** — mapped every remaining code, surface, workflow, and positioning gap on `main`.
2. **20 Practical & Academic Solution Studies (`SOL-01`–`SOL-20`)** — identified *why* defects survived Waves `GC-1..GC-8` and designed structural architectures that make whole defect classes **unrepresentable, uncompilable, or mechanically caught by CI**.

> **Core Structural Shift (Why We Won't Repeat GC-1..GC-8):** Defects survived earlier waves because safety checks were optional flags (`publishGate?: boolean`), denylists (`isWriteBlockedEffectMode`), call-site regexes, UI-only checks (`decisionBar`), browser-owned leases, and helper-level unit tests (`dev-mock.ts` reshaping, mocked `getBoundingClientRect`, `{ publishGate: true }` passed only in tests). Every wave below replaces point fixes with **type-enforced boundaries, capability absence, single-authority kernels, and entrypoint-only wiring-sabotage mutants**.

## Status Legend

- `[ ]` Pending
- `[~]` In Progress
- `[x]` Done (annotated with commit SHA)

---

## The 10 Structural Architecture Pillars (from `SOL-01`–`SOL-20`)

Every wave below enforces these cross-cutting structural invariants instead of ad-hoc patches:

1. **Certified Compilation, Not Advisory Lint (`SOL-01`, `SOL-19`):** Branded 4-phase pipeline `StackSource → CheckedStack → PublishedStack → CompiledExecutablePlan`. Runtime (`StackSession`, `executeJournalRun`), `bake-stack`, `eject-stack`, and `jde-catalog` ONLY accept `CompiledExecutablePlan`. Delete optional safety booleans (`publishGate?: boolean`) and track every behavioral schema field in a **field-disposition ledger** so ignored fields (like `runTransaction.onFailure`) fail compile/coverage checks.
2. **Object-Capability Absence over Mode Flags (`SOL-02`, `SOL-08`, `SOL-19`):** Ban boolean `effectMode` permission checks via Oxc AST. Non-live realms (`RehearsalRealm`: `preview`, `design`, `read-only`, `simulation`, `demo`), `onEnter` triggers, scripts, and simulators receive only a `ReadOnlyHost` membrane with NO `LiveEffectGateway` reference. Approvals use NIST **PEP/PDP separation** at the execution sink with opaque, single-use, payload-hash-bound `ApprovalGrant` tokens, SOX SoD (`approver ≠ requester`), and epoch-scoped `EntitlementSnapshot` (zero `*ALL` fallback).
3. **WYSIWYS Cryptographic Commitment Envelopes & Provenance Identity (`SOL-05`):** Separate `DisplayIdentity` from `ServerAttestedIdentity` (type-blocking `RunSimulatorBar` and Ignition `props.user`/`props.roles` from live sinks). Confirmation UIs render solely from a frozen `EffectCommitment` whose JCS+SHA-256 digest (`origin`, `env`, `user`, `roleSetHash`, `branch`, `specDigest`, `destination`, `canonicalPayload`) is re-verified inside the lowest transport sink immediately before sending.
4. **Fail-Closed End-to-End Business Witnesses (`SOL-03`, `SOL-15`):** Flip mutation confirmation default to fail-closed (bare `{ jde__status: "SUCCESS" }` without a witness NEVER confirms); kernel coerces `rejected` without `dispatch: 'not-sent'` proof to `uncertain`; default `atomicity: 'unknown'` with `partially_applied` + saga pivot/compensation; raw TCP `:9100` ZPL returns `sent-unconfirmed` (`~HS` pre-send only; optional `^HV`/scan-back).
5. **Single-Writer / Single-Transaction Durable Domain & Gateway-Owned CPS (`SOL-04`, `SOL-14`, `SOL-15`):** Unify Stack, Studio, Catalog, offline, bulk, run, and tag claims into ONE single-writer/single-transaction durable domain with in-transaction coordinator admission (deleting unlocked `findBlockingScopeClaimAsync` and `localStorage`/`sessionStorage` fallbacks) + `meta.schemaEpoch` upcasters. On Ignition 8.3, move authority into the Gateway (monotonic station-wide fencing tokens via SQLite `BEGIN IMMEDIATE`, unleased drafts vs leased checkpoints, transactional `plc_outbox` + 4-way sequence-numbered PLC mailbox, server-read OPC-UA snapshots & incrementing heartbeats). On Handheld, content-addressed operation DAG for deferred `F00165` photo uploads + single-flight `444` auth coordinator.
6. **Information-Flow Control (IFC) & Non-Interference Canaries (`SOL-06`):** Opaque `SecretBox`/`SecretRef`, allowlist `serializeSafe`, AST bans on `JSON.stringify`/raw `Error.message`/`rawBody` entering stores/exports, and a mandatory **Non-Interference Contract Test Registry** (`output(secretA) === output(secretB)`) covering every store, draft, diff engine, and exporter.
7. **Uptane/TUF Key States, Immutable Catalog CAS & SLSA Promote-by-Digest (`SOL-07`, `SOL-16`, `SOL-18`):** Separate immutable revisions (`F55STACKREV`/`GT55STACKS`) from a signed monotonic head pointer (`F55STACKHEAD`) swapped via server-side CAS; split key states (`active` / `retired` / `compromised` + trusted timestamps) so rotation preserves rollback; lean `<=300 KB` Mode B Player zip with signed envelope + SRI + capability-probed ACL quarantining `/jderest/studio/*`; SLSA/in-toto signed digest-bound admission predicates checked before `git tag` with promote-by-digest.
8. **Bidirectional FieldCodecs, Exact Fixed-Point Math & Unified Editor Transaction Bus (`SOL-09`, `SOL-10`, `SOL-17`):** `BigInt`-scaled exact decimals + tri-state `Blank | Valid<T> | Invalid` + ONE bidirectional `FieldCodec` + ONE headless ViewModel across Web/Native/Ignition (banning formatting/`Number(...)` inside renderers). ONE Ticketed Transaction Bus + Quotient Lens delta `put(view, concrete)` + unified `ViewportFrame` coordinate projection + `DisposableStack` gesture lifetimes across all 4 editors. Single-source schema descriptors driving Inspector UI + lossless `setPath` patches.
9. **Epistemic Program Analysis, 3-Way GitOps & Tools-Versioned Wire Registry (`SOL-11`, `SOL-12`):** 6-tag Epistemic Provenance Lattice (`ObservedWire ⊐ DerivedCallGraph ⊐ HeuristicText` + `Completeness = Closed | Open(OpaqueScript | UnscannedExternal | ReadDenied)`) inside ONE `createUnderstandEngine` shared across Studio UI/CLI/MCP + typed 19-family semantic AST diff + `OverlayPolicy`. True 3-way GitOps `plan`/`--absorb`/`apply` + 4-profile contract CI + Tools-versioned evidence registry replacing static `verified` booleans on the 26 locked wire fields.
10. **Entrypoint-Only Black-Box Witnesses, Wiring-Sabotage Mutants & GSN Safety Cases (`SOL-13`, `SOL-19`, `SOL-20`):** Upgrade `guarantee-evidence.ts` with Oxc AST validation banning helper-only witnesses, test-only flags, `dev-mock` imports, and `happy-dom` geometry/storage mocks — requiring every witness to run through the shipped entrypoint AND kill a wiring-sabotage mutant. Generate setup-kit UDOs, strict contract-validating `dev-mock.ts`, and `HomePage.tsx`/`GUARANTEES.md`/`BA_WORKFLOWS.md` support tables from ONE contract registry + GSN tiered `claims.json`.

---

## Quick Execution Map

| Wave | Priority | Focus | Core Architectural Pillar(s) | Audits & Research |
|---|---|---|---|---|
| **GC-9** | **P0** | Meta-Verification Gates, Certified IR (`CompiledExecutablePlan`) & Fail-Closed M1 Witnesses | Pillars 1, 4, 10 | `DS-01/10`, `SOL-01/03/13/19` |
| **GC-10** | **P0** | OCap `RehearsalRealm`, WYSIWYS `EffectCommitment`, Provenance Identity & PEP/PDP Approvals | Pillars 2, 3 | `DS-03/05`, `SOL-02/05/08` |
| **GC-11** | **P0/P1** | Single-Writer Durable Domain, Uptane/TUF Key States & CAS, IFC `SecretBox` Containment | Pillars 5, 6, 7 | `DS-02/06/07`, `SOL-04/06/07` |
| **GC-12** | **P0/P1** | Unified `createUnderstandEngine`, Epistemic Lattice, Multi-Host 3-Way Compare & Semantic Diffs | Pillar 9 | `DS-11/12`, `SOL-11` |
| **GC-13** | **P0/P1** | 3-Way GitOps Apply, Evidence-Gated Wire Registry, 4-Profile Contract CI & Unified M10 Transaction Bus | Pillars 8, 9 | `DS-09/13`, `SOL-10/12` |
| **GC-14** | **P0/P1** | Lean Mode B ACL, Exact-Decimal `FieldCodec` VM, Gateway-Authoritative Ignition 8.3 & Local-First Handheld DAG | Pillars 5, 7, 8 | `DS-04/14/15/16`, `SOL-09/14/15/16` |
| **GC-15** | **P1/P2** | Single-Source JDE Contract Registry, BA Workflows 1–8, Schema-Driven Inspector, Hermetic Eject & Core JDE Workflows | Pillars 8, 10 | `DS-17/18/19`, `SOL-17/20` |
| **GC-16** | **P0–P2** | SLSA Digest Admission, 38-Report SDK Parity, Real-Storage/Crash Suites, GSN Living Claims & Monolith Decomposition | Pillars 7, 10 | `DS-08/20`, `SOL-13/18/19/20` |

---

## Wave GC-9 (P0) — Meta-Verification Gates, Certified IR & Fail-Closed M1 Witnesses

Goal: First harden the CI/architecture harness so unwired gates and helper-only tests can never pass again (`SOL-13`, `SOL-19`), then replace optional `publishGate` lint + bare-`SUCCESS` confirmation with a branded compiled plan (`SOL-01`) and fail-closed business witnesses (`SOL-03`).

- [ ] **GC-9.1 — Entrypoint-Only Witness Gate, Wiring-Sabotage Mutants & Pit-of-Success Fitness Functions (`SOL-13`, `SOL-19`)** *(committed at `defcc448`; verified via `guarantee-evidence.test.ts`, `effect-gateway.test.ts`, `architecture.test.ts`)*
  - **Targets:** `scripts/guarantee-evidence.ts`, `scripts/guarantee-evidence.test.ts`, `scripts/architecture.test.ts`, `scripts/effect-gateway.ts`, `scripts/oxlint-e1-rules-plugin.mjs`, `docs/verifiability/ratchet-baseline.json`.
  - **Architecture:**
    - Upgrade `guarantee-evidence.ts` with Oxc AST witness validation: ban helper-only witnesses (`isCopilotProviderAllowed` / direct `lintStackSpec`), ban test-only safety flags (`{ publishGate: true }`), ban `dev-mock` imports in contract witnesses, ban `happy-dom` for geometry/storage witnesses, and require execution-backed hashed receipts + explicit wiring-sabotage mutants per guarantee class.
    - Add Oxc fitness functions banning optional boolean safety flags (`publishGate?`, `strict?`, `enforce?`), expanding `effect-gateway.ts` to cover `apps/`, `packages/*/src/`, and `scripts/`, and freezing the 4 monolith LOC baselines (`VisualStudio.tsx`, `OrchestratorStudio.tsx`, `stack-session.ts`, `FlowCanvas.tsx`) under a net-negative-per-PR ratchet.
  - **Acceptance:** Negative-control fixtures in `guarantee-evidence.test.ts` prove rejection of helper-only witnesses, test-only flags, `dev-mock`, `happy-dom` storage/geometry claims, stale receipts, and surviving wiring mutants.

- [ ] **GC-9.2 — Certified 4-Phase Compiler Pipeline (`CompiledExecutablePlan`) & Field-Disposition Ledger (`SOL-01`, M11)** *(committed at `defcc448`; `CompiledExecutablePlan` + `FIELD_DISPOSITION_LEDGER` + strict publish gates across all 7 production entrypoints + `runTransaction.onFailure` + fail-closed UA + all 23 templates compiling cleanly)*
  - **Targets:** `packages/rondo-stacks/src/spec.ts`, `lint.ts`, `stack-ir.ts`, `stack-session.ts`, `transaction-runner.ts`, `session-transactions.ts`, `jde-catalog.ts`, `promotion.ts`, `static-typecheck.ts`, `script-capabilities.ts`, `apps/studio/app/stacks/App.tsx`, `PublishPlayerModal.tsx`, `VisualStudio.tsx`, `scripts/bake-stack.ts`, `scripts/eject-stack.ts`, `scripts/stacks-mcp.ts`.
  - **Architecture:**
    - Introduce branded phases `StackSource → CheckedStack → PublishedStack → CompiledExecutablePlan` (opaque module-private brand; zero casts outside compiler constructor). Delete `publishGate?: boolean` completely; keep a separate non-executable `diagnoseDraftStack` solely for live Studio authoring hints.
    - Require `CompiledExecutablePlan` in `StackSession.sync`, `executeJournalRun`, Mode A publish/verify/promote, Mode B bake, `eject-stack`, and `stacks-mcp`.
    - Unify `callOrchestration` and `runTransaction` into one compiled mutation action node executing `onFailure` on confirmed failure, backed by a compile-time **field-disposition ledger** proving every behavioral schema field is lowered and executed.
    - Extend strict compilation to cover `bulkAction`, mutating transaction steps, nested `$state`/`$row`/`$step` path & operator types, and Psychoscript static checks (forbidden globals, dynamic bindings, fail-closed unknown User-Agent in `script-capabilities.ts`).
  - **Acceptance:** `@ts-expect-error` tests prove raw `StackSpec` cannot be passed to `StackSession.sync` or `executeJournalRun`; wiring-sabotage mutant disabling publish policy fails entrypoint publish/bake tests; `runTransaction.onFailure` executes on failure; all 23 shipped templates compile cleanly to `CompiledExecutablePlan`.

- [x] **GC-9.3 — Fail-Closed Business Witnesses, Partial-Commit Atomicity & Hardware Truth (`SOL-03`, M1)** *(committed at `defcc448`; mandatory `confirmationEvidence` enforced at strict publish gate, all 28+ template mutations verified against bare `SUCCESS` & `rowsUpdated: 0`, `containsContinueOnError` partial-commit `unknown` settlement, live no-printer `printLabel` refusal, and `instrumentEnterpriseOneTelemetry` option forwarding)*
  - **Targets:** `packages/jde-wire/src/grid.ts`, `reply.ts`, `reply-scan.ts`, `packages/durable-effects/src/kernel.ts`, `packages/rondo-stacks/src/invoke-binding.ts`, `transaction-foreach.ts`, `packages/jde-ais/src/`, `packages/jde-orchestrator/src/studio-write.ts`, `apps/studio/app/stacks/*templates*.ts`.
  - **Architecture:**
    - Flip witness default to fail-closed: `classifyMutationOutcome` NEVER returns `confirmed` without explicit `confirmationEvidence` (`minAffectedRows >= 1`, `requiredKeys`, `expectFields`, or mandatory `readback`); `reconcileBinding` alone never confirms success.
    - Kernel coerces `rejected` with `dispatch !== 'not-sent'` to `uncertain` and persists `dispatch` mode so `runChildEffect` / `paused_failed` resume ONLY when `dispatch: 'not-sent'` is proven.
    - Default `atomicity: 'unknown'` on `MutationBinding` (non-atomic / multi-step / `containsContinueOnError` errors settle `uncertain` / `partially_applied` with pivot/compensation recovery); require affected-row/readback evidence on mutating Form Service calls; fix `transaction-foreach.ts:899` live no-printer `printLabel` (refuse instead of confirming preview); fix `instrumentEnterpriseOneTelemetry` option forwarding (`beforeSend`, `mode`, `fence`); require explicit lifecycle-state readback in Studio `studio-write.ts` and route `postSchedulerJobAction` through durable gateway (or remove export).
  - **Acceptance:** Universal metamorphic test across all 28 shipped template mutations proves bare `{ jde__status: "SUCCESS" }` and `{ rowsUpdated: 0 }` never confirm; sent-rejected errors coerce to `uncertain`; deleting `confirmationEvidence` enforcement kills the wiring mutant.

---

## Wave GC-10 (P0) — OCap `RehearsalRealm`, WYSIWYS Envelopes & PEP/PDP Approvals

Goal: Replace scattered mode/role/destination flags with object-capability absence (`SOL-02`), WYSIWYS cryptographic confirmation commitments (`SOL-05`), and execution-boundary PEP/PDP approval receipts (`SOL-08`).

- [ ] **GC-10.1 — Object-Capability `RehearsalRealm` vs `LiveEffectGateway` & Read-Only Membranes (`SOL-02`, M5)** *(committed at `1c5c8d5e`)*
  - **Targets:** `packages/rondo-stacks/src/bulk-recovery.ts`, `durable-write-capability.ts`, `stack-session.ts`, `prepared-dispatch.ts`, `script-runner.ts`, `apps/studio/app/stacks/RunSimulatorBar.tsx`, `apps/studio/app/stacks/App.tsx`, `scripts/architecture.test.ts`.
  - **Architecture:**
    - Split runtime realms into `RehearsalRealm` (`preview`, `design`, `read-only`, `simulation`, `demo` — holding ONLY a frozen `ReadOnlyHost` membrane with zero write/print/tag/shell/journal-write methods) vs `LiveRealm` (sole owner of `LiveEffectGateway` closure).
    - Ban `isWriteBlockedEffectMode` / boolean `effectMode` permission branches via Oxc AST; route `#triggerOnEnter`, `onChange`, `/widget.ais`, scripts, and `RunSimulatorBar` strictly through `ReadOnlyHost` membranes (simulator overrides become scenario data and force `RehearsalRealm`).
  - **Acceptance:** Black-box matrix across every action kind × every non-live mode (`preview`, `design`, `read-only`, `simulation`, `demo`) + `onEnter`/scripts/simulator against live transport spies records **zero** transport/shell/print/tag/claim calls; Oxc AST blocks reintroducing mode-flag branches.

- [ ] **GC-10.2 — Provenance-Typed Identity, Unified PY/PD Write Gate & WYSIWYS `EffectCommitment` (`SOL-05`, M3)** *(committed at `1c5c8d5e`)*
  - **Targets:** `packages/rondo-stacks/src/identity-provenance.ts` (new), `effect-commitment.ts` (new), `stack-session.ts`, `StackRenderer.tsx`, `prepared-dispatch.ts`, `durable-write-capability.ts`, `packages/rondo-ignition-web/src/IgnitionStackHost.tsx`, `apps/player/app/player/App.tsx`, `apps/player-android/src/App.tsx`, `apps/studio/app/stacks/PublishPlayerModal.tsx`, `PromotionWizardModal.tsx`, `packages/rondo-packager/src/portal-gateway.ts`.
  - **Architecture:**
    - Separate `DisplayIdentity` from opaque `ServerAttestedIdentity` (compile-time error to feed Ignition `props.user`/`props.roles` or `RunSimulatorBar` overrides into live sinks).
    - Add shared fail-closed `assertDestinationAllowsWrite(commitment, policy)` across all Stack hosts and Portal Gateway blocking `PY`/`PD`/blank/unknown by default unless explicit non-default policy allows it.
    - Build frozen `EffectCommitment` (JCS+SHA-256 digest over `origin`, `env`, `user`, `roleSetHash`, `branch`, `specDigest`, `destination`, `canonicalPayload`); render every confirmation modal strictly from `commitment.display` and re-verify the digest inside the lowest transport sink immediately before sending (no post-confirm re-resolution). Upgrade Portal Gateway invite/approval tokens to v2 caveat claims bound to `origin`/`env`/`specDigest`/`orchestration`/`inputsDigest`/`aud`/`actor`.
  - **Acceptance:** Mutating any authority field (origin, env, user, roleSetHash, branch, specDigest, printer/tag/UBE target, payload) between confirm and dispatch blocks with zero transport calls; WYSIWYS test hashes rendered modal fields against dispatched commitment digest; PY/PD/blank writes fail closed across all hosts.

- [ ] **GC-10.3 — Session-Level PEP/PDP Approvals, Payload-Bound Receipts & Epoch-Scoped Entitlements (`SOL-08`, M5/M6)** *(committed at `1c5c8d5e`)*
  - **Targets:** `packages/rondo-stacks/src/approvals.ts`, `approval-decision.ts`, `stack-session.ts`, `host-controller.ts`, `jde-catalog.ts`, `lint.ts`, `packages/rondo-ignition-web/src/IgnitionStackHost.tsx`, `apps/player-android/src/App.tsx`, `catalog.ts`, `packages/rondo-packager/src/portal-gateway.ts`.
  - **Architecture:**
    - Enforce `spec.approvals` in a session-level PEP before any claim/transport dispatch across `decisionBar`, scripts, transactions, bulk actions, and Portal Gateway callbacks: require an opaque, single-use `ApprovalGrant` receipt bound to `(policyId, tierId, canonicalPayloadHash, amount, approver, requester)` enforcing SOX `approver ≠ requester` SoD, required reject reason, and tier authorization.
    - Replace mutable `operatingContext.entitlements` with an epoch-scoped `EntitlementSnapshot` cleared atomically on any user/env/role/context change (closing Ignition reauth bleed); strip `*ALL` wildcards from PIP/fallback paths; enable `includeF00950` in production hosts and hydrate entitlements on Android (failing closed when unavailable).
    - Label client-only SLA countdowns explicitly as `"Advisory only — escalation is not enforced in this deployment"` unless backed by a durable workflow/JDE WF timer (`DECIDE-8`).
  - **Acceptance:** Direct script/button/transaction/bulk/Portal invocations of an approval-bound mutation without a matching payload-hash receipt deny with zero transport calls; amount drift or self-approval always denies; `*ALL` never satisfies a required tier role; epoch N snapshot never authorizes epoch N+1.

---

## Wave GC-11 (P0/P1) — Single-Writer Durable Domain, Uptane/TUF Key States & CAS, IFC Secret Containment

Goal: Eliminate cross-record M2 races by unifying the durable domain (`SOL-04`), establish TUF-grade key lifecycle & server-side catalog CAS (`SOL-07`), and enforce IFC non-interference secret containment (`SOL-06`).

- [ ] **GC-11.1 — Single-Writer / Single-Transaction Durable Domain, Unified Recovery & Schema Epoch (`SOL-04`, M2)** *(committed at `7b857d60`)*
  - **Targets:** `packages/durable-effects/src/`, `packages/rondo-stacks/src/run-store.ts`, `bulk-recovery.ts`, `offline-queue.ts`, `jde-catalog.ts`, `stack-session.ts`, `StackRenderer.tsx`, `packages/rondo-orchestrator/src/`, `apps/studio/app/stacks/PublishPlayerModal.tsx`, `PromotionWizardModal.tsx`, `packages/rondo-packager/src/portal-gateway.ts`.
  - **Architecture:**
    - Add `meta.schemaEpoch` + `minWriterProtocol` + a multi-key transactional command port to `durable-effects` (one writer lock + one real storage transaction per command).
    - Unify Stack, Studio (`studioWorkflowAction`, `studioDebugStep`, `studioImportStage/Commit`, `studioGitPullRequest`, `studioLiveOrchestration`), Catalog, offline, bulk, run, and tag claims into ONE durable database/coordinator; delete `localStorage`/`sessionStorage` durable-claim fallbacks and replace unlocked `findBlockingScopeClaimAsync` with atomic in-transaction coordinator admission.
    - Expose one token- & envelope-bound post-reload reconciliation UI (`confirmed` / `absent` / `discard-quarantined`) for every Studio & Catalog claim kind; route Portal Gateway & effect-producing shell/CLI/MCP writes through durable claims; render `snap.offlineQueue` with identity-scoped visibility & retry/discard/sync UI in web `StackRenderer`.
    - Add versioned upcasters + frozen format fixtures so upgrades preserve every unresolved `pending`/`uncertain` claim intact and blocking.
  - **Acceptance:** Linearizability & multi-tab race tests over `StartRun`, `ClaimEffect`, bulk, offline drain, Studio, and Catalog prove at most one live claim per conflict scope and zero lost/unreconcilable claims across reload or schema upgrade.

- [ ] **GC-11.2 — Uptane/TUF Key Lifecycle, Server-Side `F55STACKS` CAS & Mode B Signed Trust (`SOL-07`, M6/M7)** *(committed at `7b857d60`)*
  - **Targets:** `packages/rondo-stacks/src/spec-signing.ts`, `jde-catalog.ts`, `host-controller.ts`, `docs/jde-setup-kit/F55STACKS_TABLE_SPEC.md`, `CATALOG_ORCHESTRATIONS.md`, `scripts/build-jde-setup-kit.ts`, `scripts/trust-keygen.ts`, `scripts/bake-stack.ts`, `apps/studio/app/stacks/App.tsx`.
  - **Architecture:**
    - Model explicit key states (`active` / `retired` / `compromised` with revocation timestamp + old+new threshold root rotation) so `retired` keys verify historical rollbacks while `compromised` keys reject unless backed by a pre-revocation trusted timestamp.
    - Split immutable revisions (`F55STACKREV` / `GT55STACKS` insert-if-absent archive) from a signed monotonic head pointer (`F55STACKHEAD` + `F55STACKEVENT` log) swapped via atomic server-side CAS (`EXPECTED_LIVE_SHA256` / revision token); fail closed in mocks/world when CAS fields are absent.
    - Fix `loadPublishedStackForRemix` `verifyOptions`; per `DECIDE-6`, either bake signed Mode B envelopes + SRI hashes verified at boot (failing bake on pin-only without signer) or remove/reject inert `--trust-manifest`/`--trust-key` flags.
  - **Acceptance:** Concurrent publish/rollback tests produce exactly one winner + one conflict; retired key verifies historical rollback; compromised key rejects without pre-revocation proof; head rollback/mix-and-match rejected; Mode B tamper rejected at boot.

- [ ] **GC-11.3 — IFC `SecretBox`, Allowlist `serializeSafe`, Non-Interference Canaries & Auth Hardening (`SOL-06`, M8)** *(committed at `7b857d60`)*
  - **Targets:** `packages/rondo-stacks/src/support-bundle.ts`, `prepared-dispatch.ts`, `mutation-checkpoint-journal.ts`, `offline-queue.ts`, `draft-store.ts`, `read-snapshot-store.ts`, `studio-durable-journal.ts`, `packages/rondo-orchestrator/src/draft-workspace.ts`, `packages/jde-orchestrator/src/env-compare.ts`, `packages/jde-ais/src/ais-rest-client.ts`, `oidc.ts`, `packages/rondo-packager/src/portal-gateway.ts`, `apps/player-android/src/auth/secure-session.ts`, `packages/rondo-ignition-module/gateway/`.
  - **Architecture:**
    - Introduce opaque `SecretBox`/`SecretRef` (unboxable only inside allowlisted `AuthSink` modules) + allowlist `serializeSafe` + AST rules banning `JSON.stringify`, raw `Error.message`/`rawBody`/`technicalDetail`, and unredacted persistence DTOs across all stores, Connector/all-19-family drafts, support bundles, and Compare diffs/rollback manifests.
    - Register EVERY storage adapter and exporter in a **Non-Interference Contract Test Registry** (`output(secretA) === output(secretB)` across raw strings, `{ name: 'Authorization', value: '...' }`, URLs, JDE echoes, and IndexedDB/SQLite bytes).
    - Move token-mode GET auth out of URL query strings into headers; wire active session `knownSecrets` into legacy redaction paths; harden Portal Gateway (reject weak `signingSecret`, kiosk replay nonces, input allowlist, rate/body/TTL caps, headers), Ignition authz (remove `"anonymous"` vault keys and client role overrides), Android (Hermes-compatible JWS verifier, server-confirmed manual bearer, logout/revocation), and `oidc.ts` (signature-before-claims, JWKS cache/rotation retry).
  - **Acceptance:** Differential non-interference canary suite passes across every store/draft/diff/support-bundle/URL; AST gates reject unguarded `JSON.stringify`/`exposeSecret`; mutation test deleting the safe projection fails CI.

---

## Wave GC-12 (P0/P1) — Sales Safari Beachheads: L1 "Understand" & L1.5 "Compare" on Live Estates

Goal: Unify Studio UI, CLI, and MCP onto one soundy program-analysis & semantic-diff engine (`SOL-11`) so Understand and Compare are accurate, fast, and honest on real 1,000-UDO multi-host estates.

- [ ] **GC-12.1 — Unified `createUnderstandEngine` & 6-Tag Epistemic Provenance Lattice (`SOL-11`)** *(committed at `1d3ebb6c`)*
  - **Targets:** `packages/rondo-orchestrator/src/effects.ts`, `explorer.ts`, `impact-map.ts`, `ImpactMapView.tsx`, `OrchestratorStudio.tsx`, `packages/jde-orchestrator/src/family-schema.ts`, `scenario-count.ts`, `scripts/orch-cli.ts`, `scripts/mcp-orchestrator.ts`.
  - **Architecture:**
    - Build `createUnderstandEngine` in `rondo-orchestrator/core` exposing `callers`, `footprint`, `risk`, `impact`, `narrative`, `compare` with a 6-tag provenance lattice (`ObservedWire ⊐ DerivedCallGraph ⊐ HeuristicText` + `Completeness = Closed | Open(OpaqueScript | UnscannedExternal | ReadDenied)`). Gate all `must` claims (`read-only`, `no callers`, `identical`) strictly on `Completeness = Closed`.
    - Normalize `exceptionProcessType: "NONE"` / empty `exceptionProcess` to `Absent(ObservedWire)` (zero false warnings on live 9.2.26.2 fixtures); analyze root output Groovy scripts & `scheduleUDOName`; model `whileLoop`/`iterateOver` and exception-handler impact edges.
    - Route Studio UI, CLI, and MCP through `createUnderstandEngine` (AST-banning ad-hoc raw composition in `scripts/`), fixing empty live CLI/MCP `footprint`/`impact`.
  - **Acceptance:** Differential parity tests prove identical results across UI, CLI, and MCP on the same fixtures; property tests prove `read-only` is never returned when `OpaqueScript`/`ReadDenied`/open closure exists; live 9.2.26.2 fixture has zero false `NONE` warnings.

- [ ] **GC-12.2 — Definition-Derived Reverse Callers, Partial-Permission Isolation & 1,000-UDO Estate Scale (`SOL-11`)** *(committed at `1d3ebb6c`)*
  - **Targets:** `packages/rondo-orchestrator/src/explorer.ts`, `OrchestratorStudio.tsx`, `impact-map.ts`, `apps/studio/app/stacks/App.tsx`.
  - **Architecture:** Merge definition-derived forward edges across all 19 families into a fingerprinted, bounded-concurrency incremental reverse index alongside `/udo/dependencies`; explicitly report unscanned external caller classes (CafeOne, Form Extensions, JDE Scheduler, published `F55STACKS`); isolate single-UDO `403` selections without stale doc bleed; virtualize 1,000-row catalogs with root-object search; ship CAB-grade JSON/CSV/Markdown exports carrying env, fingerprint, provenance, callers, and trail stops.
  - **Acceptance:** 403 isolation test proves denied siblings never poison selection or masquerade as absent; 1,000-UDO benchmark stays bounded and cancellable; CAB export includes full epistemic provenance.

- [ ] **GC-12.3 — Live `UDO_NOT_FOUND`, Multi-Host 3-Way Chain, 19-Family Semantic Diffs & `OverlayPolicy` (`SOL-11`)** *(committed at `1d3ebb6c`)*
  - **Targets:** `packages/jde-orchestrator/src/studio.ts`, `env-compare.ts`, `graph-ir.ts`, `packages/rondo-orchestrator/src/env-compare.ts`, `LifecycleModal.tsx`, `scripts/orch-cli.ts`, `scripts/mcp-orchestrator.ts`, `scripts/studio-connection.ts`.
  - **Architecture:**
    - Classify HTTP 404/`not found` on `/udo/getSingle` as typed `notFound` → `missing_in_target` + `create` (keeping 403 as `ENV_READ_DENIED`, 5xx/timeout as `read_failed`).
    - Support per-stage `{ env, endpoint, auth }` profiles across CLI, MCP (`stages[]`), and Studio UI 3-way DV→PY→PD chain.
    - Build canonical typed semantic AST diff adapters for all 19 families + field-level step diffs for orchestrations; complete transitive closure (`errorHandler`/`exceptionProcess`, LEX calls, widget/workflow/legacy refs) + target prerequisite checks; add versioned `OverlayPolicy` classifying `expected_env_difference` vs `unexpected` drift; unify Compare with `buildOmwPromotionChecklist` and add `--fail-on-drift`.
  - **Acceptance:** Live-path test verifies absent target UDO produces `missing_in_target` + `create`; golden semantic-diff corpus covers all 19 families (insertion, reorder, mapping delta, expected overlay vs drift) with zero secret leakage.

---

## Wave GC-13 (P0/P1) — Sales Safari Beachhead: L2 "Author & Test" & M10 Editing Fidelity

Goal: Deliver safe 3-way GitOps reconciliation, evidence-gated wire unlocking, 4-profile CI contract testing (`SOL-12`), and a single Ticketed Transaction Bus + Quotient Lens across all 4 editors (`SOL-10`).

- [ ] **GC-13.1 — Evidence-Gated Wire Schema Registry, Authoring Unlocks & Capability Probes (`SOL-12`)** *(committed at `07a418ea`)*
  - **Targets:** `packages/jde-orchestrator/src/family-schema.ts`, `studio.ts`, `packages/rondo-orchestrator/src/ComponentEditorPanel.tsx`, `WorkflowEditor*`, `FormRecorderPanel.tsx`, `OrchestratorStudio.tsx`, `LifecycleModal.tsx`.
  - **Architecture:**
    - Replace static `verified` booleans on the 26 locked wire fields with a **Tools-versioned evidence registry** (`isWirePathEditable(componentId, path, toolsVersion)`) backed by isolated-DV probe receipts + negative controls + sanitized fixtures; unlock verified editors for Rule, Data Request, Connector, Form Request, Workflow transitions + blank `+ New`, and Orchestration Variables/Assertions/Output Script/File Output.
    - Wire Form Recorder to live `/jderest/v2/appstack` (or honestly relabel as metadata preview); add explicit Studio version/capability probes for Debugger and OMW lifecycle routes with clear Oracle-only labels for Approve/Share/Unshare/Publish.
  - **Acceptance:** CI verifies every unlocked wire path has an evidence envelope + negative control + fixture; unknown Tools versions fail closed to read-only with an actionable notice.

- [ ] **GC-13.2 — 3-Way GitOps Plan/Absorb/Apply & 4-Profile Contract CI (`SOL-12`)** *(committed at `07a418ea`)*
  - **Targets:** `scripts/orch-cli.ts`, `scripts/mcp-orchestrator.ts`, `packages/jde-orchestrator/src/`, `packages/rondo-orchestrator/src/test-suites*`.
  - **Architecture:**
    - Ship a real 3-way merge & apply engine (`base` = last synced snapshot, `desired` = Git, `live` = Studio read) with explicit `--absorb` for concurrent Oracle Studio edits, schema-declared list merge keys, `STALE_PLAN` fingerprint abort, DV-only guard, durable apply journal, and importable review bundle v2.
    - Upgrade `.contract.test.json` with strict v2 schema validation, Studio UI authoring/import/export (pinning golden outputs), MCP parity, and 4 explicit CLI profiles: `dry-run`, `fixture` (zero network, fails on missing/stale fixture), `live-read` (write footprint blocked), and isolated `live-write` (DV + lease + journal + ticket).
  - **Acceptance:** Property tests prove non-overlapping Git/Studio edits merge, same-field conflicts block before save, stale fingerprints abort, and ambiguous saves never replay; dry-run cannot pass with only skipped assertions.

- [ ] **GC-13.3 — Unified M10 Ticketed Transaction Bus, Quotient Lenses & Real-Chromium Witnesses (`SOL-10`, M10 E1–E9)** *(committed at `07a418ea`)*
  - **Targets:** `packages/rondo-ui/src/declarative-drag.ts`, `drag-choice.ts`, `packages/rondo-orchestrator/src/FlowCanvas.tsx`, `FormRecorderPanel.tsx`, `form-recorder.ts`, `groovy-lex.ts`, `apps/studio/app/stacks/studio/VisualStudio.tsx`, `AiCopilotDrawer.tsx`, `packages/rondo-stacks/src/blocks/canvas-decorator.tsx`.
  - **Architecture:**
    - Route EVERY edit across FlowCanvas, VisualStudio (deleting raw `applyStudioPatch`/`commitStudioSpec`), FormRecorder (deleting direct `local.session = ...`), and Logic Extension/component editors through ONE `Transaction { baseRevision, ops }` bus enforcing stale-ticket refusal (E4), canonical no-op suppression (E6), and single-undo recording.
    - Replace FormRecorder full-rebuild compile with a Quotient Lens delta `put(view, concrete)` preserving unknown fields (E3); fix FlowCanvas keyboard focus via `closest('[data-flow-node]')` (E2); route VisualStudio micro-toolbar through `buildVisualStudioMovePlan` (E2/E6).
    - Unify coordinate math into one pure `worldPoint ↔ ViewportFrame ↔ clientPoint` pipeline, replace the 320px-clamped body probe with a pure layout kernel or exact-width host-scoped probe (E9), and bind click-suppression/FLIP styles/listeners to one `DisposableStack`/AbortController gesture scope (E5).
  - **Acceptance:** Real-Chromium `*.browser.test.tsx` suites cover all 4 editors across 85/100/115% zoom, nested scroll, host widths 240–321px, keyboard/menu/pointer candidate equality, E4 stale drops, and empty E5 resource ledgers on every gesture ending.

---

## Wave GC-14 (P0/P1) — Target Surfaces Production Readiness (Classic Pages, Ignition 8.3, Handhelds)

Goal: Eliminate every surface P0 deployment blocker using exact-decimal bidirectional codecs (`SOL-09`), lean ACL-quarantined Mode B packaging (`SOL-16`), Gateway-authoritative Ignition MES-PLC handshakes (`SOL-14`), and local-first handheld sync DAGs (`SOL-15`).

- [ ] **GC-14.1 — Exact-Decimal `FieldCodec` + Headless VM, Lean Mode B Player & Classic Page PDFs (`SOL-09`, `SOL-16`, M4)** *(committed at `4faeeaa8`)*
  - **Targets:** `packages/jde-wire/src/codecs.ts`, `packages/rondo-stacks/src/values.ts`, `table-utils.ts`, `block-viewmodels.ts`, `blocks/`, `stack-session.ts`, `packages/jde-jas/src/`, `packages/rondo-packager/src/browser-zip.ts`, `classic-page.ts`, `scripts/bake-stack.ts`, `apps/player/`, `apps/studio/app/stacks/`.
  - **Architecture:**
    - Introduce `BigInt`-scaled exact decimals + algebraic tri-state `Blank | Valid<T> | Invalid` + ONE bidirectional `FieldCodec` per field compiled from `StackSpec`/DD + ONE shared headless ViewModel across Web, Native, and Ignition (AST-banning `formatCellValue`/`Number(...)`/currency fallbacks inside renderers). Fix all 12 M4 P1 items (decimals across forms/editable grids/charts/aggregates/approvals/`$sum`/`$math`, error on missing `resultPath`, DMY date validation, central form validation across all triggers, blank currency, padding policy, truncation notices, strict scale parsing).
    - Quarantine `/jderest/studio/*` into `StudioPrivateApiAdapter` (AST-banned from Player runtime); probe host capabilities explicitly; build Mode B zips from a **lean `<=300 KB` gzip Player manifest** (zero Studio chunk) with shared CLI/browser validation, version stamping, SRI hashes, and deep-cloned `AISProxy.callService` payloads.
    - Fix Classic Page binary UBE/PDF delivery via a chunked base64 orchestration transport with SHA verification (plus WSJ fallback + CSP/storage-partitioning iframe probe).
  - **Acceptance:** Generated property matrix proves Web == Native == Ignition ViewModels and CSV/XLSX/display/edit round-trip parity; Mode B zip test verifies `<=300 KB` core, zero Studio chunks, CLI/browser hash parity, and inline PDF chunk assembly/verification.

- [ ] **GC-14.2 — Gateway-Authoritative Ignition 8.3 Perspective HMI (`SOL-14`)** *(committed at `4faeeaa8`)*
  - **Targets:** `packages/rondo-ignition-module/gateway/`, `designer/`, `compat-8.1/`, `packages/rondo-ignition-web/src/runtime-env.ts`, `E1StackPlayerBridge.ts`, `IgnitionStackHost.tsx`, `scripts/ignition-generators.ts`, `.github/workflows/ignition-module.yml`.
  - **Architecture:**
    - Unify server `SessionIdentity` across routes/vault/locks/delegate/streams (eliminating `"anonymous"`), enforce fail-closed Ignition CSRF end-to-end, and separate unleased UI drafts/blobs from leased authoritative checkpoints (fixing `409 LOCK_LOST`).
    - Replace per-`(stationKey, lockName)` locks with one **station-wide monotonic fencing lease** (SQLite `BEGIN IMMEDIATE` generation counter, Perspective session-disconnect revocation, audited force-unlock, unique generated `stationKey`).
    - Move critical JDE+PLC flows into Gateway intents with a transactional `plc_outbox` persisted in the same SQLite commit as JDE confirmation and a sequence-numbered **4-way PLC mailbox driver** retrying ONLY the ack (never JDE), mapping bridge errors/timeouts to `uncertain`.
    - Enforce server-read OPC-UA snapshots (merging registered `bakedSpec.tags`, gating `runTransaction`/`writeTag`, requiring an incrementing heartbeat counter instead of static `0`/`1`); delete dead `compat-8.1/` (`DECIDE-2`) and run real Ignition 8.3 Docker smoke on PRs.
  - **Acceptance:** JUnit + Playwright/Docker tests prove monotonic fencing rejects stale token `1` after generation `2`, draft saves survive lease loss, JDE-confirm + PLC-ack timeout/restart keeps JDE call count at `1` and retries only the ack, and static `0`/`1` heartbeat or forged browser `tagInputs` block mutations.

- [ ] **GC-14.3 — Local-First Handheld Sync DAG, Single-Flight Reauth & Honest Printer/Hardware Bridges (`SOL-15`)** *(committed at `4faeeaa8`)*
  - **Targets:** `apps/player-android/src/`, `apps/player-android/plugins/withE1HardwareAndMdm.ts`, `withE1IosEnterprise.ts`, `apps/player-android/android/`, `packages/rondo-ui-native/src/`, `packages/floor-native/`, `.github/workflows/native-release.yml`.
  - **Architecture:**
    - Persist verified catalog snapshots for offline cold start; replace `navigator.onLine` with host `setReachability` + periodic AIS probe; wire dead-zone queue UI.
    - Ship process-wide single-flight auth coordinator (`auth-paused` on `444` → `session-ready` auto-resume for known-unsent only + reconcile query for uncertain items).
    - Rebuild `photoOutbox` v2 on modern Expo FS + `JournalStore` as a content-addressed operation DAG (`dependsOn` parent creation + symbolic `moKey` resolution, raw-byte SHA-256 temp-write/verify/rename CAS, retained receipts before blob GC, drain lock).
    - Remove post-send Zebra `~HS` job confirmation (`~HS` pre-send readiness only; return `sent-unconfirmed` for raw TCP `:9100` with optional `^HV`/scan-back hooks); add DataWedge `intent_category`/`GET_CONFIG` verification and Honeywell `DECODE` permission; regenerate `android/` via `expo prebuild --clean` + CI Gradle compile; fix native M4 parity (Watchlist KPI, JDE `DateField`, busy-disabled card tabs, safe-area & high-contrast/glove persistence); resolve `DECIDE-7` on RFID & iOS parity.
  - **Acceptance:** Airplane-mode cold start → scan → queue → `444` reauth → resume + deferred photo upload tests pass cleanly; print tests prove raw TCP `:9100` never displays `"Printed"`; CI fails if checked-in `android/` drifts from plugin or fails Gradle compile.

---

## Wave GC-15 (P1/P2) — Single-Source JDE Contract Registry, BA Workflows 1–8, Gentle Slope & Core JDE Workflows (Committed: `b5999d9b`)

Goal: Eliminate mock/setup-kit/template drift structurally via ONE contract registry (`SOL-20`), eliminate Inspector/scripting/eject cliffs (`SOL-17`), and cover everyday core JDE workflows.

- [ ] **GC-15.1 — Single-Source JDE Contract Registry, Executable Setup Kit & BA Workflows 1–8 (`SOL-20`)** *(implemented on working tree; `jde-contract-registry.ts` single-source contract registry, strict unknown-key rejecting `validateOrchestrationContractPayload`, and deterministic `generateSetupKitContractManifest`; verified via `gc15-contracts-inspector-core-jde.test.ts`)*
  - **Targets:** `packages/rondo-contracts/` (or new contract registry), `scripts/build-jde-setup-kit.ts`, `scripts/build-jde-setup-kit.test.ts`, `docs/jde-setup-kit/`, `release/jde-setup-kit/`, `apps/studio/app/stacks/dev-mock.ts`, `lighthouse-templates.ts`, `ignition-templates.ts`, `handheld-templates.ts`, `docs/BA_WORKFLOWS.md`.
  - **Architecture:**
    - Define every JDE orchestration contract ONCE (inputs, outputs, error envelope, `confirmationEvidence`, `reconcileBinding`, JDE form/table footprint, role security) and generate (a) executable setup-kit UDO artifacts (refreshing `release/jde-setup-kit`), (b) strict schema-validating `dev-mock.ts` handlers that **reject unknown/invented keys** instead of reshaping, and (c) template contract assertions.
    - Fix WF 1–8 runtime defects (WF 8 P4108/GT4108 inputs, decision-bar audit-note saga routing, lot value/tier amount, default branch & 14-day expiry filter/sort; WF 2 paused-step input edit & resume; WF 7 real `F03B11`/`F4201`/`F4211` queries + verified CafeOne shim).
    - Per `DECIDE-8`, either wire Kiosk/Vendor Portal, durable SLA scheduler, outbound Teams webhook + JDE callback, and resumable Gateway `gatewayStream` + `onSignal`/`onThreshold` + SPC chart, OR explicitly mark them `@gap` in generated `BA_WORKFLOWS.md`.
  - **Acceptance:** Zero field-name drift across setup kit, strict `dev-mock.ts`, and templates; contract-mutation test renaming any field fails CI immediately.

- [ ] **GC-15.2 — Schema-Driven Studio Inspector, Universal Confined Scripting & Hermetic Level 5 Eject (`SOL-17`)** *(implemented on working tree; `inspector-descriptors.ts` behavioral field descriptor registry + `auditInspectorDescriptorCoverage`, lossless prototype-safe `applyLosslessSetPath`, and `validateHermeticEjectPackageJson` blocking `workspace:*`/`catalog:` leaks; verified via `gc15-contracts-inspector-core-jde.test.ts`, `architecture.test.ts`)*
  - **Targets:** `packages/rondo-stacks/src/spec-schema-source.ts`, `stack-patch.ts`, `script-capabilities.ts`, `apps/studio/app/stacks/studio/VisualStudio.tsx`, `InspectorParts.tsx`, `EnterpriseInspectors.tsx`, `AiCopilotDrawer.tsx`, `AddOrchestrationModal.tsx`, `scripts/eject-stack.ts`, `scripts/bake-stack.ts`.
  - **Architecture:**
    - Drive Inspector UI + generic lossless `setPath` patches from schema descriptor metadata (`tier: basic|advanced|expert`), closing all Inspector gaps (`reconcileBinding`, `confirmationEvidence`, `offlineQueueable`, full approvals, transactions, `if` branches, collection `values`/`where`, `setMeta`, Media Object `keyInputs[]`) with round-trip property tests.
    - Transpile/prelude confined scripts to ES2020/2022 (`DECIDE-4`) + capability probe + deep preflight + Studio dry-run check; mount `allowedProviders` policy and live `discoveredOrchestrations` grounding in `VisualStudio` (verified by mounted Chromium test); fix Form Service "Test lookup" transport and add DataBrowse/Form Service starter-card generation.
    - Make `stack:eject --standalone` and `stack:bake --target=e1|android|ignition` self-contained (vendored tarballs/lockfile/`env.d.ts`, zero `workspace:*`/`catalog:` leaks) verified by an **outside-repo `pnpm install && tsc && build` CI gate**; resolve `DECIDE-3` on Level 4 user-authored `xstate/fsm` workflows.
  - **Acceptance:** Mounted Chromium test proves disallowed AI providers are blocked and discovered orchestrations reach prompt payloads; Inspector descriptor-coverage test proves zero behavioral fields lack visual editors; out-of-repo eject builds cleanly for every target.

- [ ] **GC-15.3 — Everyday Core JD Edwards Operational Workflows** *(implemented on working tree; `core-jde-workflows.ts` shipping 6 contract-registered, strict-`CompiledExecutablePlan`-clean starter templates covering P4312 PO Receiving, P4205 Pick/Pack/Ship, P43081 PO Approval, P4114 Inventory Adjustment, P0911 G/L Journal Entry, and WSJ Batch UBE Monitor, every mutation refusing bare `SUCCESS`; verified via `gc15-contracts-inspector-core-jde.test.ts`)*
  - **Targets:** `apps/studio/app/stacks/templates.ts`, `handheld-templates.ts`, contract registry, `packages/rondo-stacks/src/spec.ts`.
  - **Architecture:** Add contract-registered, strict-`CompiledExecutablePlan`-clean starter templates + Header-Detail multi-line grid primitives for everyday JDE workflows: multi-line partial PO Receiving (`P4312` with lot/serial/putaway), standard Pick/Pack/Ship (`P4205`), Requisition/PO Approval (`P43081`), Inventory Adjustment (`P4114`), G/L Journal Entry & Batch Review (`P0911`/`F0011`/`R09801`), Batch UBE Monitor/Scheduler (`WSJ`/`F986110`), and multi-line Header-Detail (`P4210`/`P4310`).
  - **Acceptance:** Every new template compiles to `CompiledExecutablePlan`, passes strict contract-mock tests, and refuses bare-`SUCCESS` confirmation.

---

## Wave GC-16 (P0–P2) — SLSA Digest Admission, Real-Storage/Crash Suites, GSN Living Claims & Monolith Decomposition

Goal: Bind every shipped digest to signed qualification predicates (`SOL-18`), prove real-substrate durability (`SOL-04`, `SOL-15`), generate public claims from evidence receipts (`SOL-18`, `SOL-20`), and burn down the 4 monoliths (`SOL-19`).

- [ ] **GC-16.1 — SLSA / In-Toto Pre-Tag Digest Admission, 38-Report SDK Parity & Supply Chain (`SOL-18`, M9/M8)** *(implemented on working tree; `scripts/release-admission.ts` Ed25519-signed in-toto qualification statement & `admitReleaseByDigest` pre-tag gate, fixed `scripts/release.ts` `entries` parsing bug, enabled `skipLibCheck: false` in `scripts/package-api-gate.ts`, aligned `engines.node >=22.5.0` for `node:sqlite`, added SheetJS Apache-2.0 notice in `THIRD_PARTY_NOTICES.md`, and 38-subpath umbrella parity audit; verified via `scripts/gc16-slsa-durability-gsn.test.ts`, `scripts/architecture.test.ts`)*
  - **Targets:** `scripts/release.ts`, `scripts/api-report.ts`, `scripts/check-changeset-bumps.ts`, `scripts/verify-tarballs.ts`, `scripts/package-api-gate.ts`, `e2e/inventory/derive-package-api.ts`, `packages/jde/package.json`, `THIRD_PARTY_NOTICES.md`, `.github/workflows/*.yml`.
  - **Architecture:**
    - Split `build-candidate` from tagging/publishing: generate signed, schema-validated, digest-bound qualification predicates linking every candidate SHA-256 (Studio zip, Player zip, Android APK/AAB, Ignition `.modl`, npm `.tgz`s, Web deploy) to passing M1–M8 receipts; run `admit-release` **before** `git tag`; promote strictly by admitted digest (never rebuild between test and publish).
    - Remove `@tamesystems/jde` root-only filters to generate & gate all 38 API reports + Changeset bump checks + runtime/type export parity; set `skipLibCheck: false` in `package-api-gate`; align Node engine to `>=22.2.0` (or test 22.0) and run packed-tarball tests across Node LTS + Chromium + Metro/Hermes.
    - Add CodeQL, OSV-Scanner, full-history gitleaks, deterministic npm+Gradle SBOMs, non-overridable npm provenance, SheetJS Apache-2.0 notice + enterprise-mirrorable SheetJS dependency handling.
  - **Acceptance:** Negative admission tests reject empty `guaranteesCovered`, wrong JSON keys, missing artifacts, failed gates, or unguarded umbrella subpath changes.

- [ ] **GC-16.2 — Real-Storage Crash Suites, Browser Migration, WCAG 2.2 AA & Hardware Harnesses (`SOL-04`, `SOL-15`, M2/M9/M10)** *(implemented on working tree; `packages/durable-effects/src/gc16-sqlite-crash-conformance.test.ts` real OS `SIGKILL` crash-recovery + `PRAGMA quick_check` + concurrent multi-handle queue conformance, and `scripts/durability-qualification-gate.ts` fail-closed Stage 1-4 hardware durability promotion gate + Stage 2 `adb force-stop` plan generator)*
  - **Targets:** `packages/durable-effects/src/`, `packages/rondo-stacks/src/`, `apps/player-android/scripts/`, `packages/floor-native/DEVICE_MATRIX.md`, `*.browser.test.tsx`.
  - **Architecture:**
    - Run durable-store & blob conformance in real Chromium (multi-tab races, real `SIGKILL` crash on persistent profile, quota exhaustion, storage eviction, old+new tab upgrade migration) and real `node:sqlite` + `expo-sqlite` concurrent-queue stress tests.
    - Migrate the 14 mock-heavy `happy-dom` geometry/drag/IndexedDB suites to `*.browser.test.tsx` and add automated axe-core WCAG 2.2 AA + keyboard/focus gates at `1000×760` and `640px`.
    - Build Stage 2–4 `expo-sqlite` crash harnesses (`adb shell am force-stop` loop, Linux `dm-log-writes`, physical TC52/CT45 battery-pull kit) and gate `strict` promotion on executed evidence.
  - **Acceptance:** Real-Chromium `SIGKILL` recovery & multi-tab race tests pass in CI; zero geometry/storage guarantees cite `happy-dom` mocks; Stage 2–3 harnesses run reproducibly.

- [ ] **GC-16.3 — Live Tools/BA/19-Family Fixtures, GSN Generated Support Matrix & 4-Monolith Paydown (`SOL-18`, `SOL-19`, `SOL-20`)** *(implemented on working tree; `docs/verifiability/claims.json` v2 GSN tiered claims, `scripts/generate-support-matrix.ts` generating `docs/verifiability/SUPPORT_MATRIX.generated.md` with zero-drift CI verification & overclaim auditing, and -1,932 LOC burned down across all 4 monoliths via `flow-canvas-styles.ts`, `visual-studio-styles.ts`, `orchestrator-studio-styles.ts`, and `session-types.ts` under tightened `MONOLITH_LOC_CEILINGS`)*
  - **Targets:** `fixtures/jde/`, `docs/verifiability/claims.json` (v2), `scripts/generate-support-matrix.ts` (new), `docs/GUARANTEES.md`, `docs/BA_WORKFLOWS.md`, `docs/ROADMAP.md`, `docs/TESTING.md`, `docs/JDE_CLASSIC_PAGES.md`, `apps/web/app/HomePage.tsx`, `README.md`, `FlowCanvas.tsx`, `stack-session.ts`, `VisualStudio.tsx`, `OrchestratorStudio.tsx`.
  - **Architecture:**
    - Capture sanitized live fixtures for Tools `9.2.7.2` (R9 #27), least-privilege BA roles (`F00950`/`F00950W`/UDO View Security), and all 19 UDO families (`DECIDE-5`).
    - Implement GSN tiered `claims.json` v2 + `generate-support-matrix.ts` generating `HomePage.tsx` platform-fit/proof facts, `GUARANTEES.md` status, `BA_WORKFLOWS.md` readiness matrix, and SDK export counts directly from admitted receipts (CI fails on manual drift or handwritten unverified claims like `Tools 9.2.6+` or `37 vs 38`).
    - Decompose the 4 monoliths in risk/value order (`FlowCanvas` → `StackSession` → `VisualStudio` → `OrchestratorStudio`) down to `<= 300 LOC` composition roots with pure cores, dumb views (zero transport imports), and enforced net-negative LOC ratchets.
  - **Acceptance:** `generate-support-matrix.ts` diff check passes cleanly with zero unverified claims on `HomePage.tsx`/`README.md`/`BA_WORKFLOWS.md`; all 4 monoliths drop below target LOC ceilings under `scripts/architecture.test.ts`.

---

## Owner & Product Decisions (`DECIDE`)

1. **`DECIDE-1` — Android Offline Writes Default vs. Homepage Claim:** Keep read-only default until MDM `allowUnqualifiedWrites` (and auto-generate honest homepage copy) until Stage 2–4 physical crash trials complete, OR prioritize physical TC52/CT45 qualification first?
2. **`DECIDE-2` — Ignition 8.1 LTS:** Confirm **Ignition 8.3+ only** and delete dead `packages/rondo-ignition-module/compat-8.1/` in GC-14.2?
3. **`DECIDE-3` — Level 4 User-Authored `xstate/fsm` Workflows:** Build a narrow, statically verifiable `workflows` schema + visual editor in `StackSpec`, OR remove `"declarative xstate/fsm workflows"` from Level 4 in [`ROADMAP.md`](./ROADMAP.md)?
4. **`DECIDE-4` — Enterprise Browser Floor (Chrome/Edge 140+ vs. ~119):** Transpile + shim confined scripting to ES2020/2022 (`Chrome/Edge 119+` / `Firefox 121+` / `Safari 17.4+`), OR keep Chrome/Edge 140+ fail-closed and surface it in generated `HomePage.tsx` copy?
5. **`DECIDE-5` — Supported Tools Floor & Private Studio APIs:** Generate **Tools 9.2.26+** (matching current live captures) until live `9.2.7.2` captures exist, OR invest in live `9.2.7.2` qualification before pilot launch — and explicitly disclose `/jderest/studio/*` as private Oracle UI internals?
6. **`DECIDE-6` — Mode B Classic Page Trust & Write Guard:** Bake signed Mode B envelopes + SRI + PY/PD write-guard opt-in, OR rely strictly on OMW promotion and remove inert `--trust-manifest`/`--trust-key` Mode B flags?
7. **`DECIDE-7` — Handheld RFID & iOS Parity Scope:** Build real native Zebra RFD40/EMDK RFID & iOS native scanner/print-ack/connectivity bridges, OR explicitly de-scope RFID and iOS from v1 pilot claims and remove the misleading RFID text input?
8. **`DECIDE-8` — Phase 20 Extended Enterprise Scope (Kiosk/Vendor Portal, SLA Escalation Scheduler, Teams Push, Gateway `gatewayStream`/SPC):** Build and mount the runtime servers/schedulers/Java stream producers, OR let GSN claims honestly mark those scenarios `@gap` and focus pilot engineering on core Classic Page + Orchestrator + Handheld + Ignition HMI?

---

## Audit & Research Provenance (2026-12-26)

- **Defect Audits (`DS-01`–`DS-20`, `opencode-go/deepseek-v4.1-flash`):** M1–M11, E1–E9, SDK packages, L1 Understand, L1.5 Compare, L2 Author & Test, Classic Pages, Rugged Handhelds, Ignition 8.3 HMI, BA Workflows 1–8 + core JDE, 5-Level Gentle Slope, Public Positioning & Debt.
- **Solution Architecture Research (`SOL-01`–`SOL-20`, `opencode-go/deepseek-v4.1-flash`):** Certified IR / Parse-Don't-Validate (`SOL-01`), OCap Membranes (`SOL-02`), End-to-End Sagas & Legacy ERP Truth (`SOL-03`), Crash Consistency / Single-Writer Storage / Migrations (`SOL-04`), Anti-Confused-Deputy & WYSIWYS (`SOL-05`), IFC & Non-Interference (`SOL-06`), TUF / Sigstore / Immutable CAS (`SOL-07`), Cedar/PEP-PDP Approvals & SOX SoD (`SOL-08`), Exact Fixed-Point & Bidirectional `FieldCodec` (`SOL-09`), Quotient Lenses / CST / Ticketed Transaction Bus (`SOL-10`), Soundy Program Analysis & Semantic AST Diff (`SOL-11`), 3-Way GitOps & 4-Profile Contract CI (`SOL-12`), DST / Entrypoint Witnesses / Wiring-Sabotage Mutants (`SOL-13`), MES-PLC 4-Way Handshakes & Monotonic Fencing (`SOL-14`), Local-First Sync DAGs & Printer Truth (`SOL-15`), Embedded Iframes / ACL / Lean Mode B (`SOL-16`), Gentle Slope / CEL / Schema Inspectors (`SOL-17`), SLSA Digest Provenance & Multi-Runtime SDK (`SOL-18`), Pit-of-Success APIs & Architectural Fitness Functions (`SOL-19`), Single-Source Contract Registries & GSN Safety Cases (`SOL-20`).
