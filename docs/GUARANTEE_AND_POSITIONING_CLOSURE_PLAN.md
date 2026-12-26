# Rondo Guarantee, Workflow & Positioning Closure Plan

Wave-ordered engineering plan closing the real code, guarantee (M1–M11, E1–E9, packages), Sales Safari positioning, surface (Classic Page, Zebra/Honeywell handheld, Ignition 8.3 HMI), Reference BA Workflow (1–8), and 5-Level Gentle Slope gaps uncovered by the 20-agent DeepSeek V4.1 Flash read-only audit on 2026-12-26 (`main` at `acd0027d`).

> **Priority:** Execute **GC-1 → GC-2 → GC-3** (P0 security, execution safety, durability, trust, and static publish gates) before **GC-4 → GC-5 → GC-6** (P1 Sales Safari beachhead & target-surface pilot readiness), followed by **GC-7 → GC-8** (P2 BA workflows, gentle slope, M10 edge polish, M9 release matrix, and evidence/positioning reconciliation). Every fix lands test-first with a failing regression test and passes `pnpm run verify`.

## Status Legend

- `[ ]` Pending
- `[~]` In Progress
- `[x]` Done (annotated with commit SHA)

---

## Wave GC-1 (P0) — Secrets, Auth & Capability-Layer Execution Safety (M8, M5)

Goal: Eliminate active secret leakage, unverified OIDC token trust, and capability-layer `effectMode` bypasses.

- [x] **GC-1.1 — Shared Secret Redaction Boundary & Local Persistence Minimization (M8)** (`d7055ebd`)
  - **Target:** `packages/rondo-stacks/src/support-bundle.ts`, `packages/rondo-stacks/src/session-helpers.ts`, `packages/rondo-stacks/src/stack-session.ts`, `packages/jde-ais/src/ais-rest-client.ts`, `packages/jde-ais/src/ais-json-transport.ts`, `packages/jde-wire/src/reply-scan.ts`, `packages/rondo-orchestrator/src/workbench-doc.ts`, `packages/rondo-orchestrator/src/LifecycleModal.tsx`, `scripts/capture-jde-fixture.ts`, `apps/player-android/src/FleetDiagnosticsModal.tsx`.
  - **Problem:** `support-bundle.ts` claims "sanitized, credential-free" output yet runs zero redaction, leaking raw JDE error bodies (up to 2,000 chars), `inputsSummary`, `activeFilters`, and `userId` to the clipboard (M8's exact counter-example). Durable write-intent payloads and drafts persist unredacted inputs; `connector` secrets bypass the connection export guard in Git bundle / Save As; `capture-jde-fixture.ts` misses `APIKEY`/`PRIVATEKEY`/`CREDENTIAL`/`PSTOKEN`; Android Fleet Diagnostics labels raw `deviceId` as PII-redacted.
  - **Architecture (`SOL-08`):** 3-layer defense-in-depth — (1) allowlist-structured support bundle + opaque secret wrappers (`toString`/`toJSON`/`Symbol.toPrimitive` → `"[REDACTED]"`), (2) one shared redactor at acquisition/export covering key names + inline JWT/Bearer/`PS_TOKEN`/PEM/Basic patterns + exact sweep of active session secrets, (3) keyed pseudonyms (not raw hashes) for `deviceId`.
  - **Acceptance:** Route support bundles, activity summaries, error notices, and raw AIS/wire error excerpts through one shared redactor tested with adversarial planted secrets and a `fast-check` value-independence canary oracle (`SECRET_A` vs `SECRET_B` produce byte-identical support bundle output); extend secret-export guards to `connector` and all secret-bearing families; minimize/redact durable write-intent payloads and stack drafts; pseudonymize `deviceId` in Fleet Diagnostics.

- [x] **GC-1.2 — Cryptographic OIDC ID Token Validation (M8, M3)** (`d7055ebd`)
  - **Target:** `packages/jde-ais/src/oidc.ts`, `apps/player-android/src/auth/secure-session.ts`.
  - **Problem:** `decodeJwtClaims` decodes OIDC ID tokens without cryptographic signature, issuer, audience, or expiry verification, and Android stores unverified claims as `EnterpriseUser`.
  - **Architecture (`SOL-09`):** RFC 9700 / OIDC Core §3.1.3.7 WebCrypto JWKS verification (`RS256`/`ES256`, reject `alg:none` & embedded `jwk`/`jku`, cooldown-guarded unknown-`kid` refresh, verify `iss`/`aud`/`azp`/`exp`/`nonce`, RFC 9207 `iss` callback binding) + 3-tier identity provenance (`DisplayOnlyIdentity` ≠ `VerifiedOidcIdentity` ≠ AIS-server-confirmed `EnterpriseUser { source: 'ais-server' }`).
  - **Acceptance:** Verify OIDC ID tokens cryptographically via JWKS / discovery metadata, enforce pending-PKCE expiry/binding and callback `iss` check, refuse unverified tokens before creating a session, and add tampered/expired/alg-confusion/wrong-audience/wrong-issuer/nonce-mismatch negative tests.

- [x] **GC-1.3 — Enforce `effectMode === 'live'` at the Session/Capability Layer & Close R10.2 (M5)** (`d7055ebd`)
  - **Target:** `packages/rondo-stacks/src/stack-session.ts`, `packages/rondo-stacks/src/durable-write-capability.ts`, `packages/rondo-stacks/src/bulk-recovery.ts`, `packages/rondo-stacks/src/guarded-write.ts`.
  - **Problem:** `StackSession.#preflightMutationGate` calls `requireStackEffectMode(this.#env)` and discards the returned mode; `executeIntent` takes no mode parameter at all. Only `printLabel` checks `effectMode`; Design/Preview/Simulation safety currently depends on UI wrappers.
  - **Architecture (`SOL-05`):** OCap + Parse-Don't-Validate — parse runtime once into `LiveRuntime | RestrictedRuntime` with `LiveWriteCapability` held in a module-private `WeakMap` (unforgeable at runtime); restricted modes receive only `ReadPort` + `SimulatedEffectPort` (zero live write client in closure), enforced by AST boundaries.
  - **Acceptance:** Enforce a hard fail-closed check (`effectMode === 'live'`) inside `StackSession`, `dispatchGuardedJdeWrite`, and `executeIntent` before claims or transport for every effect kind (mutation orchestration, Form Service write, Media Object upload/text, UBE, tag write, print, script write, email/shell). Land the R10.2 exhaustive `mode × effect-kind` test matrix across `design | preview | simulation | read-only | demo`.

- [x] **GC-1.4 — Close Preview `/widget.ais` Auto-Exec & Fix Live-vs-Simulated Labelling (M5)** (`d7055ebd`)
  - **Target:** `apps/studio/app/stacks/studio/VisualStudio.tsx`, `packages/rondo-stacks/src/transport-ports.ts`, `packages/rondo-stacks/src/stack-session.ts`, `apps/studio/app/stacks/App.tsx`, `apps/studio/app/stacks/RunSimulatorBar.tsx`, `apps/player/app/player/App.tsx`, `packages/rondo-orchestrator/src/OperationsAndDebugPanels.tsx`, `packages/rondo-orchestrator/src/OrchestratorPanels.tsx`.
  - **Problem:** `WIDGET_EXECUTE_SERVICE` (`/widget.ais`) is allowlisted as a read and auto-executes on card open in Docked Preview; embedded E1-hosted Studio Run writes live (`effectMode="live"`) while labelled `"E1 session · sample data"`; Player offline demo passes `effectMode="live"` with unlabelled mock replies; `RunSimulatorBar` uses a heuristic denylist instead of the read allowlist; Orchestrator dry-run badges do not distinguish dry-run from live.
  - **Acceptance:** Remove `/widget.ais` from read allowlists or gate widget execution on `effectMode === 'live'`; label E1-hosted Studio Run honestly as live (or block writes until live mode is chosen); pass restricted `effectMode` + simulated badges in Player offline demo; switch `RunSimulatorBar` to the read allowlist; add explicit simulated/dry-run badges and regression tests.

---

## Wave GC-2 (P0) — Truthful Outcomes, Durability Wedges & Destination Fidelity (M1, M2, M3)

Goal: Make M1, M2, and M3 airtight across bare-`SUCCESS` replies, crash/clear windows, bulk/cross-tab races, confirmations, and printer/PLC destinations.

- [x] **GC-2.1 — Require Endpoint Business Evidence for Media Objects, UBEs & Mutating Form Services (M1)** (`4cecbcc7`)
  - **Target:** `packages/jde-wire/src/servlet-evidence.ts`, `packages/jde-wire/src/grid.ts`, `packages/jde-ais/src/ube.ts`, `packages/jde-ais/src/media-objects.ts`, `packages/rondo-stacks/src/session-ube.ts`, `packages/rondo-stacks/src/spec.ts`, `packages/rondo-stacks/src/lint.ts`, `packages/rondo-stacks/src/invoke-binding.ts`.
  - **Problem:** `classifyMediaObjectUploadReply`, `classifyMediaObjectTextReply`, and `classifyUbeSubmitReply` confirm bare `{ jde__status: 'SUCCESS' }` without `sequence`/`fileUploaded`/`addTextStatus`/`jobNumber`. Form Service mutations confirm silently with `rowsUpdated: 0` when `confirmationEvidence` is omitted, and missing `submitControlId` is only a lint warning. UBE `F986110` HTTP-200 error envelopes report "No F986110 row found" instead of polling error.
  - **Acceptance:** Set `requireEndpointPositive` on Media Object and UBE submit classifiers (requiring valid `sequence`/upload/text ack or `jobNumber`, settling jobless/ackless replies to `uncertain`); make missing `submitControlId` on mutating Form Service bindings a hard parse/lint/dispatch error and require affected-row or readback evidence by default; classify `F986110` error/expired envelopes as polling failures.

- [x] **GC-2.2 — Fix Studio Debugger Ack, Scheduler Bypass & Effect-Gateway AST Guard (M1, M3)** (`4cecbcc7`)
  - **Target:** `packages/rondo-orchestrator/src/debugger-scheduler.ts`, `packages/rondo-orchestrator/src/core.ts`, `packages/rondo-packager/src/ignition-project.ts`, `packages/jde-jas/src/shell-capabilities.ts`, `packages/rondo-stacks/src/stack-session.ts`, `packages/rondo-stacks/src/session-attachments.ts`, `scripts/effect-gateway.ts`.
  - **Problem:** Live Studio debugger `parseDebugReply` accepts `{ jde__status: 'ERROR' }` or arbitrary non-empty strings on stop; `postSchedulerJobAction` exposes a public unclaimed write path; `pushIgnitionProjectToGateway` accepts any HTTP 2xx without readback; JAS shell email/invite/UBE actions report success on no-throw boolean without distinguishing handoff from confirmation; `scripts/effect-gateway.ts` misses `dispatchWorkflowAction`, raw scheduler fetches, function-name wrapper skips, and destructured aliases.
  - **Acceptance:** Reject error/warning/failure statuses in `parseDebugReply` and require action-specific debug ack keys; route `postSchedulerJobAction` through the durable gateway with confirmation (or remove its direct export); verify Gateway readback in `pushIgnitionProjectToGateway`; label JAS shell handoffs honestly; close all AST guard blind spots in `scripts/effect-gateway.ts`.

- [x] **GC-2.3 — Eliminate Settle→Clear Retained-Terminal Wedge & Corrupt `tx-run` Deadlock (M2)** (`4cecbcc7`)
  - **Target:** `packages/durable-effects/src/kernel.ts`, `packages/durable-effects/src/internal-utils.ts`, `packages/rondo-stacks/src/prepared-dispatch.ts`, `packages/rondo-stacks/src/session-bulk.ts`, `packages/rondo-stacks/src/jde-catalog.ts`, `packages/rondo-stacks/src/run-plan.ts`, `packages/rondo-stacks/src/run-store.ts`, `packages/rondo-stacks/src/StackRenderer.tsx`.
  - **Problem:** A crash or storage failure between terminal `settle` and best-effort `clear` leaves an invisible retained terminal receipt on fixed-scope writes (`prepared-dispatch`, `session-bulk`, `jde-catalog`), permanently blocking all future writes with no recovery UI. Corrupt `tx-run` records likewise deadlock all writes with no operator action.
  - **Architecture (`SOL-02`):** Single-record atomic `terminal → pending` supersede CAS guarded by `(monotonic generation, logical operationId)`: same `operationId` returns the terminal receipt; a distinct `operationId` atomically replaces terminal receipts in one CAS (never superseding `pending`/`uncertain`/`quarantined`). Per-record quarantine isolates corrupt `tx-run` entries.
  - **Acceptance:** Implement atomic terminal supersede on fixed scopes and surface retained terminal receipts + corrupt `tx-run` records in operator recovery UI with token-bound inspect/discard/repair actions; add crash/quota-window regression tests between settle and clear.

- [x] **GC-2.4 — Durable Bulk Batch Manifest, Live Cross-Tab Gate & Blob GC (M2)** (`4cecbcc7`)
  - **Target:** `packages/rondo-stacks/src/session-bulk.ts`, `packages/rondo-stacks/src/bulk-recovery.ts`, `packages/rondo-stacks/src/stack-session.ts`, `packages/rondo-stacks/src/offline-queue.ts`, `packages/rondo-stacks/src/blob-store.ts`, `packages/rondo-stacks/src/transaction-runner.ts`, `packages/durable-effects/src/types.ts`.
  - **Problem:** Bulk row progress and J8's paused known-unsent rows live only in memory, so killing/reloading between confirmed row N and row N+1 allows blind re-dispatch of row N. `#blockIfReconcilePending` checks only startup-hydrated local state instead of live durable claims across tabs/categories. Offline queue records known-unsent aborts as `rejected` conflicts; orphaned staged blobs have no GC and non-IDB blob owner updates are last-writer-wins; wall-clock rollbacks are unguarded.
  - **Architecture (`SOL-03`):** One durable authority claim per `(environment, userId, targetIdentity)` as the global cross-tab/cross-category write gate (Web Locks serialize admission only; BroadcastChannel advisory only); append-only per-row bulk manifest; per-owner blob keys (`blob.<id>.owner.<hash>`) + mark-then-sweep-next-generation GC scanning durable roots; persisted HLC high-water mark (`effectiveNow = max(clock(), highWater)`).
  - **Acceptance:** Persist a durable per-row bulk manifest separating completed vs known-unsent rows across reload/444; query durable blocking claims across all stack scopes before every effect (verified by two-tab tests where Tab B opens before Tab A claims); keep known-unsent offline aborts resumable (`queued`), add atomic/CAS blob owner updates + orphan GC, and guard durable deadlines against backward clock skew.

- [x] **GC-2.5 — Complete M3 Confirmation Surfaces, Server-Confirmed Identity & Bound Printer/PLC Destinations (M3)** (`4cecbcc7`)
  - **Target:** `packages/rondo-stacks/src/StackRenderer.tsx`, `packages/rondo-ui-native/src/NativeStackRenderer.tsx`, `packages/rondo-stacks/src/execution-envelope.ts`, `packages/rondo-stacks/src/session-print.ts`, `packages/rondo-stacks/src/mutation-checkpoint-journal.ts`, `packages/rondo-stacks/src/spec-signing.ts`, `apps/studio/app/stacks/DirectAisConnectModal.tsx`, `apps/player-android/src/auth/secure-session.ts`, `packages/rondo-ignition-web/src/IgnitionStackHost.tsx`, `packages/rondo-ignition-module/gateway/src/main/java/com/e1pages/ignition/stacks/gateway/E1StackPlayerModelDelegate.java`.
  - **Problem:** Web confirm omits server/target identity, branch/plant, and stack revision; Android `ConfirmPanel` shows only title/message; `runUbe` and `printLabel` have no confirmation. Studio OIDC, Android OIDC, and Ignition trust user/config-typed environment/user/role instead of server-confirmed identity. `printLabel` and bulk claim keys omit environment/user/target/printer; `execution-envelope.ts` hashes plans/bindings with non-cryptographic 64-bit FNV-1a (`stableHash64`); Ignition `tagOutputs` can rewrite the write path away from the claimed `tagPath`; production regex misses `PRODJDE`/`JPD920B` in Studio selectors/warnings.
  - **Architecture (`SOL-06`):** Clear-Confirm Envelope — prepare canonical destination tuple → display exact tuple → hash with SHA-256 over RFC 8785 JCS canonical bytes (replacing `stableHash64`) → re-verify at dispatch & destination (printer/Gateway).
  - **Acceptance:** Display server, environment, user, role, branch/plant, stack revision, and printer/tag destination in Web, Android, and Orchestrator confirmations (including `runUbe`/`printLabel`); replace `stableHash64` with SHA-256 JCS digest; bind server-confirmed identity on OIDC and Ignition paths; include env/user/target/printer in claim keys and `specId`/`specVersion` in freshness keys; reject `tagOutputs` path mismatches in `E1StackPlayerModelDelegate`; broaden PD detection/labels cleanly while remaining fail-closed.

---

## Wave GC-3 (P0) — Production Trust, Publish Immutability & Static Publish Gates (M6, M7, M11)

Goal: Make production publishing, rollback, entitlement gating, and pre-publish static stack verification genuinely trustworthy end-to-end.

- [x] **GC-3.1 — Fix PD Second-Publish/Rollback Review, Version Immutability & Server-Side CAS (M7)** (`a518a762`)
  - **Target:** `apps/studio/app/stacks/PublishPlayerModal.tsx`, `apps/studio/app/stacks/PromotionWizardModal.tsx`, `packages/rondo-stacks/src/jde-catalog.ts`, `packages/e2e-world/src/state.ts`, `docs/jde-setup-kit/CATALOG_ORCHESTRATIONS.md`, `e2e/journeys/j3-publish-rollback.spec.ts`.
  - **Problem:** Studio reads live PD revisions without pinned public keys, causing PD second-publish and rollback review to fail; `publish` overwrites `${id}_v${version}` unconditionally instead of enforcing version immutability; `verifyReviewedLiveOrFail` is client-side TOCTOU with no server-side conditional update/CAS in `F55STACKS` contracts; rollback checks existence only without verifying target signature/eligibility; blank `VER` skips version binding.
  - **Acceptance:** Supply/verify configured trust pins during PD live-revision review; refuse overwriting an existing version archive; specify and enforce server-side conditional update (`expectedRevision` / CAS) in `F55STACKS` publish/rollback contracts + `e2e-world`; verify target archive signature/integrity before rollback and require non-empty `VER`; extend J3 to cover PD republish, duplicate-version refusal, and concurrent-publish conflict.

- [x] **GC-3.2 — Wire JDE Entitlements (`F00950`) Before Stack Calls & Add Key Lifecycle Tooling (M6)** (`a518a762`)
  - **Target:** `packages/rondo-host/src/trust-manifest.ts`, `packages/rondo-stacks/src/spec-signing.ts`, `packages/rondo-stacks/src/host-controller.ts`, `packages/rondo-stacks/src/stack-session.ts`, `apps/player/app/main.tsx`, `apps/player-android/src/catalog.ts`, `packages/rondo-ignition-web/src/IgnitionStackHost.tsx`, `scripts/` (CLI keygen/pin helper).
  - **Problem:** `requiredEntitlements` has no JDE `F00950` / role sourcing in Classic/Android/Ignition boot and is not enforced before query calls; trust manifest v1 has no key expiry or revocation mechanism; no CLI keygen or multi-key rotation tooling exists; Mode A Classic Player pin packaging is absent from Studio export.
  - **Acceptance:** Source and enforce `requiredEntitlements` before both query and mutation dispatch across Classic, Android, and Ignition (with M6 evidence tests); extend trust manifest with key `notAfter`/revocation list support + multi-key rotation docs and a `pnpm run trust:keygen` CLI helper.

- [x] **GC-3.3 — Unify M11 Async Deep Publish Gate Across All Publish & Bake Paths (M11)** (`a518a762`)
  - **Target:** `packages/rondo-stacks/src/jde-catalog.ts`, `apps/studio/app/stacks/PublishPlayerModal.tsx`, `apps/studio/app/stacks/PromotionWizardModal.tsx`, `scripts/bake-stack.ts`, `scripts/eject-stack.ts`, `scripts/stacks-mcp.ts`.
  - **Problem:** Quick Publish, Promotion Wizard, `publishJdeStackSpec`, `eject-stack`, and MCP run sync lint only, whereas `stack:bake` and Studio export run `lintStackSpecDeep` — allowing broken Psychoscript syntax through Publish. `publishJdeStackSpec` also skips `parseStackSpec`.
  - **Acceptance:** Route every publish, promote, bake, eject, and catalog-load path through one shared async preflight (`parseStackSpec` + `lintStackSpecDeep`), with regression tests proving script syntax errors block Quick Publish, Promotion Wizard, and `publishJdeStackSpec`.

- [x] **GC-3.4 — Enforce R13.B3 Mutation Safety, Unreachable Cards & Full Approval Gating (M11)** (`a518a762`)
  - **Target:** `packages/rondo-stacks/src/lint.ts`, `packages/rondo-stacks/src/stack-ir.ts`, `packages/rondo-stacks/src/approvals.ts`, `packages/rondo-stacks/src/spec.ts`.
  - **Problem:** Mutations can publish without `onFailure` or `reconcileBinding`; `unreachableCardIds` is computed in IR but not a lint error; `MISSING_REQUIRED_INPUT` and `MUTATION_WITHOUT_CONFIRM` are warnings; `APPROVAL_MUTATION_NOT_GATED` misses `attachments.uploadBinding`, `writeTag`, `printLabel`, and `runUbe`; script `call()` targets and approval SLA/escalation fields are not statically checked.
  - **Acceptance:** Emit publish-blocking errors for mutations missing `onFailure`/`reconcileBinding` (with explicit schema opt-out), `UNREACHABLE_CARD`, `MISSING_REQUIRED_INPUT`, `MUTATION_WITHOUT_CONFIRM`, invalid approval SLA/bindings, invalid script `call()` targets, and all ungated effect actions reachable from approval cards.

- [x] **GC-3.5 — Implement R13.B4 Static Field-Path & Expression Type Checking (M11)** (`a518a762`)
  - **Target:** `packages/rondo-stacks/src/lint.ts`, `packages/rondo-stacks/src/eval.ts`, `packages/rondo-stacks/src/spec.ts`, `packages/rondo-stacks/src/jde-metadata-facade.ts`.
  - **Problem:** Nothing statically checks field paths, step outputs, or expression operand types before publish (`UNKNOWN_FIELD_PATH`, `UNKNOWN_STEP_OUTPUT`, `TYPE_MISMATCH` are completely missing).
  - **Acceptance:** Add a static type environment to `walkBindingExpr` / `walkPredicateExpr` fed by state declarations, binding outputs, transaction steps, and JDE metadata, refusing unknown paths, unknown step outputs, and type mismatches before publish with plain-English diagnostics and comprehensive unit/property tests.

---

## Wave GC-4 (P1) — Sales Safari L1 ("Understand") & L1.5 ("Compare") Beachhead Closure

Goal: Make the #1 and #2 Sales Safari hooks — read-only estate understanding and pre-promotion DV→PY→PD comparison — genuinely unmistakable on real 200+ orchestration JDE estates.

- [x] **GC-4.1 — Wire Estate-Wide Reverse Dependency Index & Fix `componentView` Root-Object Loss (L1)** (`2d687632`)
  - **Target:** `packages/rondo-orchestrator/src/explorer.ts`, `packages/rondo-orchestrator/src/effects.ts`, `packages/rondo-orchestrator/src/OrchestratorStudio.tsx`, `packages/jde-orchestrator/src/studio.ts`.
  - **Problem:** `buildCatalogReverseDependencyIndex` is implemented and tested but never called in production; `componentView` strips empty `orchestrationSteps`/`steps` arrays only during snapshot creation and not in `dependencyEffects`/resolved step effects, causing standalone Data/Form Requests to lose observed root objects; global search drops `incompleteFamilies`; live tree parsing only recurses 1 `children` level.
  - **Acceptance:** Wire `buildCatalogReverseDependencyIndex` into Studio (estate inventory + "Who calls this?" view), CLI, and MCP; apply `componentView` uniformly before `effectsOf`; recurse nested folder trees cleanly; surface `incompleteFamilies` coverage banner in global search and estate views.

- [x] **GC-4.2 — Complete Multi-Family Impact Map, Lineage Edges & Evidence-Backed Trail Stops (L1)** (`2d687632`)
  - **Target:** `packages/rondo-orchestrator/src/impact-map.ts`, `packages/rondo-orchestrator/src/ImpactMapView.tsx`, `packages/rondo-orchestrator/src/explorer.ts`, `packages/rondo-orchestrator/src/OrchestratorStudio.tsx`, `scripts/orch-cli.ts`, `scripts/mcp-orchestrator.ts`.
  - **Problem:** Visual Impact Map returns `undefined` for non-orchestration families; Workflow tasks, Notification→Watchlist/Schedule, and Connector→Connection edges are missing; `TRAIL_STOPS` is a static per-step-type dictionary rather than reflecting real read denials/truncations/depth caps; MCP and CLI lack `inventory`, `callers`, `impact`, and `footprint` commands/tools.
  - **Acceptance:** Render visual Impact Maps for all component families; traverse Workflow, Notification, and Connector edges; generate trail-stop items dynamically from real coverage/denial/depth outcomes with an exportable manual-check checklist; add CLI + MCP parity commands (`inventory`, `callers`, `impact`, `footprint`, `catalog --all`).

- [x] **GC-4.3 — Fail-Closed Compare Readiness, 3-Way DV→PY→PD Chain & CNC Diff Report (L1.5)** (`2d687632`)
  - **Target:** `packages/jde-orchestrator/src/env-compare.ts`, `packages/rondo-orchestrator/src/env-compare.ts`, `packages/rondo-orchestrator/src/LifecycleModal.tsx`, `packages/rondo-orchestrator/src/omw-handoff.ts`, `scripts/orch-cli.ts`, `scripts/mcp-orchestrator.ts`.
  - **Problem:** Compare is strictly pairwise (no 3-way DV→PY→PD matrix despite README/homepage graphics); missing-in-target components are only `warning` so readiness reports green; target lifecycle mismatches (Personal/Reserved/Pending/inactive schedules) are ignored; Studio Compare skips server-confirmed env validation on token sessions and hardcodes depth cap 4; CLI has no compare command; MCP compare is locked to `ORCH` + `JPY920/JPD920` + same host; no exportable change-control diff report exists; OMW handoff checklist filters raw reverse-only `uses` edges.
  - **Acceptance:** Fail closed on missing-in-target components, unshared/personal/inactive target UDOs, and disabled schedules; enforce server-confirmed environment checks in Studio Compare; expose configurable depth cap; add 3-way DV→PY→PD chain report and exportable Markdown/JSON CNC change-control diff report; add CLI `orch compare` and unlock multi-host/multi-family MCP compare; align OMW checklist with live dependency direction.

---

## Wave GC-5 (P1) — Honest JDE Data & L3 EnterpriseOne Classic Pages Closure (M4, L3)

Goal: Close the JDE data-quirk bugs and unblock Inline UBE PDFs, binary Media Objects, and Mode B operating context inside EnterpriseOne Classic Pages.

- [x] **GC-5.1 — Close All 5 JDE Data Quirk Defects (M4)** (`dd8c9213`)
  - **Target:** `packages/rondo-stacks/src/table-utils.ts`, `packages/jde-wire/src/codecs.ts`, `packages/rondo-stacks/src/blocks/FormBlock.tsx`, `packages/rondo-stacks/src/blocks/TableBlock.tsx`, `packages/rondo-stacks/src/jde-metadata-facade.ts`, `packages/rondo-stacks/src/jde-metadata.ts`, `packages/rondo-stacks/src/session-helpers.ts`, `apps/studio/app/stacks/handheld-templates.ts`, `packages/floor-io/src/scale.ts`.
  - **Problem:** Blank quantity steppers coerce blank to `0` and cycle-count seeds `countedQty: '0'`; live DD `CDEC=0` is dropped by `<= 0` check; built-in DD metadata contradicts `TAO_OF_JDE.md` (`DOCO`/`AN8`, `UORG` 2 vs 4 decimals); DD decimals aren't applied to forms/inline edits/writeback; `formatDateCell` ignores `localePrefs.dateFormat`, 5-digit `YYDDD` resolves to 1900s, `MM/DD/YY` emits but won't parse, date inputs aren't validated; table sort numerically coerces leading-zero string keys; missing currency silently renders `USD`; Data Service filters silently drop blank conditions; scale parser invents `stable: true` / `tareWeight: 0`.
  - **Acceptance:** Eliminate blank→0 coercion and seed blank cycle counts; fix `CDEC=0` parsing and reconcile built-in DD metadata with Tao/Studio; apply/guard decimal scaling in inline edits and writeback; fix `formatDateCell` locale handling, `YYDDD`/`MM/DD/YY` symmetry, and date validation; keep leading-zero text columns sorted lexically; remove silent `USD`/scale/blank-filter defaults with regression tests.

- [x] **GC-5.2 — Surface Reactive Truncation/Errors & Achieve Web/Native Block Parity (M4)** (`dd8c9213`)
  - **Target:** `packages/rondo-stacks/src/stack-session.ts`, `packages/rondo-stacks/src/compare.ts`, `packages/jde-ais/src/udc.ts`, `packages/rondo-stacks/src/invoke-binding.ts`, `packages/rondo-stacks/src/StackRenderer.tsx`, `packages/rondo-stacks/src/blocks/DataBlocks.tsx`, `packages/rondo-ui-native/src/NativeStackBlocks.tsx`.
  - **Problem:** Reactive `resources` queries never surface truncation/next-page links; `isTruncatedJdeReply` ignores `summary.records` mismatch; `loadMoreRows` ignores HTTP-200 JDE errors; `fetchUdcOptions` silently truncates at 200; reactive media-object auto-load has an empty `catch`; failed queries overwrite state before checking outcome; drawer-card navigation skips `#hydrateCardServices`; metadata hydration checks `#runSeq` without epoch/card; `NativeStackBlocks` ignores UDC errors, Watchlist/Widget overrides, error badges, `currencyKey`, and chart load errors.
  - **Acceptance:** Surface truncation and error states across reactive resources, `loadMoreRows`, UDC fetches, lookups, and reactive media objects; stop overwriting state on failed queries; hydrate drawer cards and guard metadata by `(epoch, cardId)`; bring `NativeStackBlocks` (metrics, facts, chart, form) to full honesty parity with web.

- [x] **GC-5.3 — Enable Binary AIS Transfers in Classic Pages & Mode B Operating Context (L3)** (`dd8c9213`)
  - **Target:** `packages/jde-jas/src/host-client.ts`, `packages/jde-jas/src/window.ts`, `apps/studio/app/stacks/App.tsx`, `packages/rondo-stacks/src/session-ube.ts`, `packages/rondo-stacks/src/session-attachments.ts`.
  - **Problem:** `jde-jas` explicitly refuses binary AIS service requests, breaking the homepage promise of Inline UBE PDFs and Media Object binary upload/download inside EnterpriseOne Classic Pages. Mode B baked Classic Pages omit `operatingContext` / `entitlements` (`$user.branchPlant`, `hasEntitlement`). Live CaféOne subscriptions use unverified `postMessage` payload names; Embed preview width disagrees (560px vs 640px).
  - **Acceptance:** Implement binary/base64 transfer support (via JAS proxy or documented orchestration file bridge) so UBE PDFs and Media Object binaries work inside Classic Pages (or fail cleanly with an actionable fallback if host lacks binary support); wire `operatingContext` and entitlements into Mode B baked shells; unify CaféOne 640px preview width and verify live CaféOne interconnect payloads against JAS.

---

## Wave GC-6 (P1) — L4 Handheld (Zebra/Honeywell) & Ignition 8.3 HMI Pilot Readiness

Goal: Close the code and qualification blockers preventing warehouse Zebra TC52 / Honeywell CT45 and plant-floor Ignition 8.3 Perspective pilots.

- [x] **GC-6.1 — Android Native Connectivity, Zebra/Honeywell Scan Intents, Bluetooth ZPL Permissions, Printer Ack & Offline Photos (L4-Handheld)** (`0744e0c6`)
  - **Target:** `apps/player-android/src/App.tsx`, `apps/player-android/android/app/src/main/AndroidManifest.xml`, `apps/player-android/plugins/withE1HardwareAndMdm.ts`, `apps/player-android/src/hardware/device-bridges.ts`, `packages/floor-native/src/printer.ts`, `packages/rondo-stacks/src/session-print.ts`, `packages/rondo-ui-native/src/NativeStackBlocks.tsx`.
  - **Problem:** Android relies on browser `navigator.onLine` instead of native connectivity + same-origin AIS health probe (default NetInfo `generate_204` fails on air-gapped warehouse LANs); DataWedge subscribes to `com.symbol.datawedge.api.RESULT_ACTION` (config receipts, not scan data) and Honeywell uses plug-in discovery action `EDIT_DATA` instead of claim/release + profile data extras (`SOL-17`); Bluetooth ZPL lacks `BLUETOOTH_CONNECT`/`BLUETOOTH_SCAN` permissions (`SecurityException`); Zebra "Printed" ack requires Link-OS `:9200` / BT status channel (`~HS`/`~HQES`/`^HV`, keeping timeouts `uncertain`) and unconfigured live printers fall back to "Previewed"; F00165 photos have no filesystem content-addressed offline outbox on Android; `expo-speech` is missing from deps; RFID has no native Android module.
  - **Acceptance:** Wire native `ConnectivityManager`/NetInfo callbacks + same-origin AIS health probe (401/403 = online); fix Zebra DataWedge dedicated `intent_action` and Honeywell claim/release scan intents; add Android 12+ `BLUETOOTH_CONNECT` runtime permissions (legacy `maxSdkVersion="30"`); implement Zebra Link-OS status-channel print acknowledgement (refusing unconfigured live prints); wire filesystem content-addressed offline photo outbox (`expo-file-system` + SQLite metadata); add `expo-speech` or remove voice readback claim; implement or explicitly de-scope native UHF RFID.

- [x] **GC-6.2 — Android SQLite Single-Writer Fix & Qualification, Mode B Android Gate, iOS Xcode Linking & Physical Hardware Sign-Off (L4-Handheld, M2)** (`0744e0c6`)
  - **Target:** `packages/durable-effects/src/expo-sqlite.ts`, `apps/player-android/src/storage/sqlite-runtime-env.ts`, `packages/rondo-packager/src/android-project.ts`, `apps/player-android/plugins/withE1IosEnterprise.ts`, `apps/player-android/.maestro/smoke-transfer.yaml`, `packages/floor-native/DEVICE_MATRIX.md`.
  - **Problem:** `expo-sqlite` `withExclusiveTransactionAsync()` opens a separate unverified SQLite connection without `synchronous=FULL`, `fullfsync`, or `busy_timeout` (`SOL-04`); `expo-sqlite` is hardcoded `best-effort` and Android defaults to read-only unless MDM sets `allowUnqualifiedWrites: true` (conflicting with the homepage's offline scanner promise); Mode B standalone Android export sets `effectMode: 'live'` without a journal/durability gate; `withE1IosEnterprise.ts` writes Swift/Obj-C files without linking them into `project.pbxproj`; Maestro smoke selectors are stale; physical TC52/CT45 sign-off is pending.
  - **Acceptance:** Unify onto a single serialized writer connection using explicit `BEGIN IMMEDIATE`, verify PRAGMAs (`journal_mode=WAL`, `synchronous=2`, `fullfsync=1` on Apple) on the committing connection, and poison/reopen + run `PRAGMA quick_check` on ambiguous SQLite I/O errors; execute 4-stage qualification (CI config → emulator kill regression → `dm-log-writes` replay → 200–500 physical TC52/CT45 battery-pull trials) before promoting `expo-sqlite` to `strict` (or align homepage copy per `DECIDE-1`); add journal/durability gate to Mode B Android export; link iOS enterprise sources via `withXcodeProject` (or local Expo module); update Maestro smoke selectors and complete `DEVICE_MATRIX.md` sign-off.

- [x] **GC-6.3 — Ignition 8.3 Fail-Closed Exact-192 Tag Policy, Stale-Timestamp/Heartbeat Gate, Perspective Identity & Fresh Signed `.modl` (L4-HMI)** (`0744e0c6`)
  - **Target:** `packages/rondo-ignition-module/gateway/src/main/java/com/e1pages/ignition/stacks/gateway/E1StacksGatewayHook.java`, `E1StacksRouteCore.java`, `E1StackPlayerModelDelegate.java`, `TagAllowlistPolicy.java`, `CheckpointStore.java`, `packages/rondo-ignition-web/src/IgnitionStackHost.tsx`, `ignition-gateway-client.ts`, `runtime-env.ts`, `packages/rondo-ignition-module/build.gradle.kts`, `docs/IGNITION_SETUP.md`.
  - **Problem:** Gateway `TagAllowlistPolicy` defaults to empty when `"tags"` is absent from `profiles.json`; Ignition "Good" quality range (`0–225`) accepts unsafe subcodes (`Good_WritePending=2`, `Good_Provisional=200`, `Good_Initial=201`, `Good_Overload=202`, `Good_LocalOverride`) and stale `SourceTimestamp`s (`SOL-18`); Mode A catalog tag writes are always rejected (`bakedSpec`-only allowlist); Perspective never supplies `user`/`environment`/`role` (breaking signed catalog mode); `/ais/invoke-files` route is missing on Gateway; station locks are not station-global and don't cover tag writes; Ignition 8.1 target is a non-functional placeholder (8.3 requires Java 17 + `jakarta.*`); built `.modl` on disk is stale (Dec 12 vs Dec 25 web dist); `IGNITION_SETUP.md` Gradle signing syntax is invalid.
  - **Acceptance:** Fail closed on missing Gateway tag policy, non-`192` quality subcodes, stale `SourceTimestamp`, and stalled PLC heartbeat in both web and Java Gateway; enforce station-global locks + durable `PENDING_PLC_ACK` outbox for idempotent `Ack_SeqId` recovery after JDE commit; supply confirmed Perspective user/env/role and support catalog tag allowlists + `/ais/invoke-files`; fix `createGatewayCheckpointStorage` fencing/revision contract; rebuild and CI-gate a fresh signed 8.3 `.modl` asserting embedded web bundle hash == dist hash, fix `IGNITION_SETUP.md`, and resolve Ignition 8.1 per `DECIDE-2`.

---

## Wave GC-7 (P2) — Reference BA Workflows 1–8, L2 Authoring & 5-Level Gentle Slope

Goal: Make all 8 lighthouse BA workflows genuinely runnable end-to-end (with matching JDE setup-kit contracts) and remove the cliffs across Levels 2–5.

- [x] **GC-7.1 — Fix Broken Lighthouse Templates (WF 1–8) & Add Interactive E2E Workflow Tests** (`0ef12ba9`)
  - **Target:** `apps/studio/app/stacks/lighthouse-templates.ts`, `apps/studio/app/stacks/lighthouse-wave3-templates.ts`, `apps/studio/app/stacks/templates.ts`, `apps/studio/app/stacks/handheld-templates.ts`, `packages/rondo-stacks/src/session-helpers.ts`, `packages/rondo-stacks/src/blocks/WorkflowBlocks.tsx`, `e2e/breadth/templates.spec.ts`.
  - **Problem:** Every lighthouse workflow has functional defects masked by boot-only template tests and `dev-mock.ts`'s catch-all `SUCCESS`:
    - **WF 1:** No multi-tier approval/SLA in `ba-cycle-count-approval`; no offline floor queue in `handheld-cycle-count`.
    - **WF 2:** Transaction runner ignores `reconcileBinding` duplicate check; no W-9 upload/guest portal wiring.
    - **WF 3:** No UI field can stage photos into `defectPhotos`.
    - **WF 4:** Bulk Approve bypasses approval policy/tier/role checks; missing Hold action & `submittedAtExpr` (SLA never renders); "Variance" KPI sums gross `F0411_AG`; `preview: 'split'` renders inline.
    - **WF 5:** `rfidBatch` required validation treats arrays as empty text, blocking Confirm Shipment & Print Label; GS1-128 not wired into template.
    - **WF 6:** No rolling SPC/auto-exception; `F3711` filters wrong column (`MCU` vs `WorkCenter`); no handheld/DSI production-completion template.
    - **WF 7:** CafeOne joins `F4211.DOCO = WorkOrder` (wrong key); missing hold release, CSR email, `F03B11`/`GT4201`, live Watchlist KPIs; `triage-dashboard` doesn't refresh after release.
    - **WF 8:** QA approval decision bar permanently blocked (`F4108_VAL` never fetched); drawer lacks audit-note input; missing 14-day filter, bulk release, `tabs`/`countExpr`/`groupHeader`.
  - **Acceptance:** Fix `validateSingleField` for `rfidBatch`, enforce approval tiers on bulk approve, fix all template bindings/joins/fields across WF 1–8, tighten `dev-mock.ts` so unknown orchestrations fail clearly in tests, and upgrade `e2e/breadth/templates.spec.ts` to execute interactive click/submit/approval/reconcile journeys per workflow.

- [x] **GC-7.2 — Complete & Align JDE Setup Kit Orchestration Contracts** (`0ef12ba9`)
  - **Target:** `docs/jde-setup-kit/WAREHOUSE_ORCHESTRATIONS.md`, `docs/jde-setup-kit/CATALOG_ORCHESTRATIONS.md`, `docs/jde-setup-kit/README.md`, `docs/IGNITION_SETUP.md`, `scripts/build-jde-setup-kit.ts`.
  - **Problem:** Zero JDE setup-kit contracts exist for the ~18 `ORCH_*` lighthouse orchestrations; warehouse starter names (`ORCH_CYCLE_COUNT_LINES`/`POST`) disagree with shipped handheld templates (`ORCH_GET_CYCLE_COUNT_LINES`/`SUBMIT`); Ignition setup allowlist prefix (`ORCH_MES_`) mismatches templates; kit outputs prose rather than validated Orchestrator Studio import payloads.
  - **Acceptance:** Align every template orchestration name with the setup kit, publish complete input/output/form/table/security specs for WF 1–8 and Ignition templates, and generate validated Orchestrator Studio importable UDO payloads tested against `@tamesystems/jde-orchestrator`.

- [x] **GC-7.3 — L2 Orchestrator Authoring Parity: Form Recorder Wire Leak, Lifecycle, Git Sync & CI Contract Suites** (`0ef12ba9`)
  - **Target:** `packages/rondo-orchestrator/src/form-recorder.ts`, `packages/jde-orchestrator/src/component-codecs.ts`, `packages/rondo-orchestrator/src/OrchestratorStudio.tsx`, `packages/rondo-orchestrator/src/test-suites.ts`, `packages/jde-orchestrator/src/studio-routes.ts`, `scripts/orch-cli.ts`.
  - **Problem:** Form Recorder leaks `recordedLabel` onto native Form Request wire JSON (violating Commandment #15); `+ New` works only for `orchestration` and there is no UDO delete workflow; ZIP export is classified as a write route so read-only export is blocked outside DV; Git review bundle is a one-way JSON download with no Git PR/import sync and fingerprint-only CLI diff; contract test suites cannot be authored, persisted, pin outputs, or run headlessly in CI.
  - **Acceptance:** Strip `recordedLabel` off the native Form Request wire payload with a lossless regression test; reclassify ZIP export as read-only where safe; add multi-family `+ New` / delete (gated to DV); build authorable/exportable JSON contract test suites with output pinning + headless CLI/CI runner (`orch test`), and implement end-to-end Git sync/diff (or align `HomePage.tsx` per `DECIDE-5`).

- [x] **GC-7.4 — Close 5-Level Gentle Slope Cliffs (Levels 2–5)** (`0ef12ba9`)
  - **Target:** `apps/player/app/player/App.tsx`, `apps/studio/app/stacks/App.tsx`, `apps/studio/app/stacks/ai-copilot.ts`, `apps/studio/app/stacks/studio/VisualStudio.tsx`, `apps/studio/app/stacks/AddOrchestrationModal.tsx`, `scripts/eject-stack.ts`, `scripts/bake-stack.ts`, `packages/rondo-packager/src/android-project.ts`.
  - **Problem:** Level 2 Player "Remix in Studio" cannot load a published stack from `F55STACKS`; Level 3 AI Co-Pilot omits discovered JDE orchestrations and lacks a corporate provider policy, while DataBrowse/Form Service starter generators only cover 6 tables / 3 forms; Level 4 lacks visual authoring for `spec.derived` / table validation and has no user-authored `xstate/fsm` workflow schema; Level 5 `stack:eject` and Android exports emit `workspace:*`/`catalog:` deps that fail to build outside this monorepo, and CLI `stack:bake` lacks trust-manifest flags.
  - **Acceptance:** Wire `?stack=` Remix to `loadJdeStackSpecForCatalogEntry` with signature verification + diff preview; pass discovered orchestrations and auto-generated schema into AI Co-Pilot; generalize DataBrowse/Form Service starter generation; add visual editors for `derived` + table validation (and resolve `xstate/fsm` per `DECIDE-3`); make `stack:eject` and Android bake produce self-contained, out-of-repo buildable projects (tested in a clean temp dir) and add `--trust-manifest`/`--trust-key` to `stack:bake`.

---

## Wave GC-8 (P2) — M10 Edge Polish, M9 Release Matrix, Supply-Chain Security & Doc/Evidence Reconciliation

Goal: Close remaining editing edge defects, ship M9 artifact-to-evidence traceability + real-storage/browser conformance, add CI supply-chain gates, and eliminate all stale documentation/positioning claims.

- [x] **GC-8.1 — Close Remaining M10 / E1–E9 Edge Defects Across All 4 Editors (M10)**
  - **Target:** `packages/rondo-ui/src/declarative-drag.ts`, `packages/rondo-orchestrator/src/FlowCanvas.tsx`, `packages/rondo-orchestrator/src/OrchestratorStudio.tsx`, `packages/rondo-orchestrator/src/FormRecorderPanel.tsx`, `packages/rondo-orchestrator/src/LifecycleModal.tsx`, `apps/studio/app/stacks/studio/VisualStudio.tsx`, `scripts/architecture.test.ts`.
  - **Problem:** Flow Canvas drag origin drifts when a candidate changes world width (F1); scroll-during-drag is unobserved outside Flow Canvas inner stage (F10); root steps can drop into read-only non-Rule nested lanes (F5); cancel paths don't suppress source click (F2); VisualStudio sampling failure and Form Recorder Stop leave stale drag state (F3/F4); closing `LifecycleModal` mid-save drops Save reply and Save As skips reply reconciliation (F6); Move-to keyboard UX gaps in FormRecorder/LogicExtension (F9); missing E8 local-draft zero-effect gates (F12); architecture geometry gate omits Stacks candidate builders (F16).
  - **Acceptance:** Fix F1–F6, F9, F10, F12, and F16 with real-browser (`*.browser.test.tsx`) width-change/scroll/off-center E9 oracles and per-editor local-draft E8 zero-effect gates.

- [x] **GC-8.2 — M9 Artifact-to-Evidence Matrix (R13.C1), Real-Storage Conformance (R13.A3) & Package Hardening (M9)**
  - **Target:** `scripts/release.ts`, `scripts/check-registry.ts`, `packages/durable-effects/src/indexeddb.test.ts`, `packages/durable-effects/src/expo-sqlite.test.ts`, `packages/floor-io/src/`, `packages/jde-testing/src/`, `packages/jde/src/`.
  - **Problem:** No release emits a verifiable artifact-SHA256 → M1–M11 evidence matrix (`release-checks` omits `ecosystem-verify-tarballs`); IndexedDB and `expo-sqlite` conformance suites run only against hand-written fakes; `floor-io` lacks ReDoS/catastrophic-backtracking/fuzz hardening; `jde-testing` sanitizer lacks `fast-check` properties; `@tamesystems/jde` lacks mechanical export-by-export parity tests; 43 `happy-dom` tests still mock layout/drag/focus/CSS; monoliths (`stack-session.ts` 6,259 LOC, `OrchestratorStudio.tsx`, `VisualStudio.tsx`, `FlowCanvas.tsx` 3,564 LOC) continue growing.
  - **Acceptance:** Emit a signed/hashed `release-evidence-manifest.json` linking every release artifact SHA-256 (Classic Page zip, Player zip, Android APK/AAB, Ignition `.modl`, npm tarballs) to passing M1–M11 evidence and include `ecosystem-verify-tarballs` in `release-checks`; run real Chromium IndexedDB (including tab-kill mid-write) and Android emulator `expo-sqlite` conformance; add `floor-io` fuzz/ReDoS tests, `jde-testing` sanitizer properties, and mechanical `@tamesystems/jde` export parity; migrate highest-risk layout/drag/focus/a11y tests to `*.browser.test.tsx` + axe a11y gate.

- [x] **GC-8.3 — R13.A1 CI Supply-Chain Security Lanes & Live Tools `9.2.7.2` + Least-Privilege BA Fixtures (M8, M9)**
  - **Target:** `.github/workflows/ci.yml`, `.github/workflows/web-deploy.yml`, `.github/workflows/native-release.yml`, `fixtures/jde/`.
  - **Problem:** Zero OSV, SBOM, CodeQL, secret scanning/gitleaks, or Dependabot workflows; `web-deploy.yml` uses unpinned `wrangler-action` without minimal `permissions`; `native-release.yml` downloads `bundletool` without SHA-256 verification; live JDE fixtures cover only `SYSADMIN` on Tools `9.2.26.2` Pristine (`JPS920`), with zero `9.2.7.2` (R9 item 27) or least-privilege BA role captures.
  - **Acceptance:** Add OSV/dependency review, CycloneDX/SPDX SBOM generation tied to release manifest, CodeQL, secret scanning, pinned action SHAs, minimal workflow permissions, and `bundletool` SHA-256 verification; capture and gate live Tools `9.2.7.2` and least-privilege BA role fixtures under `fixtures/jde/`.

- [x] **GC-8.4 — Reconcile Stale Guarantee Docs, Evidence Map & Public Positioning Copy (M1–M11, Web)**
  - **Target:** `docs/verifiability/guarantee-evidence.json`, `docs/verifiability/guarantee-evidence-ratchet.json`, `docs/GUARANTEES.md`, `docs/BA_WORKFLOWS.md`, `docs/VERIFIABILITY_PLAN.md`, `docs/ROADMAP.md`, `apps/web/app/HomePage.tsx`, `README.md`.
  - **Problem:** `guarantee-evidence.json` lists fixed items (J2–J9, R8 P1–P3, R12 slices 15–16, `package-api-gate`, Android PKCE, 19 allowlist entries) as open while omitting newly discovered code gaps; `GUARANTEES.md` "Today" blocks cite broken line numbers; `BA_WORKFLOWS.md` claims 100% readiness alongside open `@gap:` tags; `HomePage.tsx` and `README.md` omit Mode A vs Mode B distinctions, Chrome/Edge 140 floor, Tools `9.2.26.2` evidence scope, and Android read-only default.
  - **Acceptance:** Regenerate and tighten `guarantee-evidence.json` + `guarantee-evidence-ratchet.json` to match verified code reality; refresh `GUARANTEES.md` and `BA_WORKFLOWS.md` accurately; align `HomePage.tsx` and `README.md` with every actually shipped guarantee and surface caveat.

---

## Open Product & Owner Decisions (`DECIDE`)

1. **`DECIDE-1` — Android Offline Writes Default vs. Homepage Claim:** Qualify `expo-sqlite` to `strict` (physical crash matrix in GC-6.2) so offline handheld writes work out of the box, OR keep M2 Owner Decision #2 (read-only default until MDM `allowUnqualifiedWrites`) and qualify the homepage `"4-inch scanners, offline SQLite"` copy accordingly?
2. **`DECIDE-2` — Ignition 8.1 LTS Support:** Implement a real Java 11 / Ignition 8.1 LTS build & smoke lane, OR remove the non-functional `-ign81.modl` placeholder and declare **Ignition 8.3+ only**?
3. **`DECIDE-3` — Level 4 Declarative `xstate/fsm` Workflows in `StackSpec`:** Build a first-class user-authored `StackSpec` workflow/statechart schema + visual editor, OR remove `"declarative xstate/fsm workflows"` from Level 4 in `docs/ROADMAP.md` (keeping `xstate/fsm` internal to Rondo's runtime)?
4. **`DECIDE-4` — Enterprise Browser Floor (Chrome/Edge 140+ vs. ~119):** Per `SOL-12`, Psychoscript's only hard dependency is `Promise.withResolvers` (Chrome/Edge 119, Firefox 121, Safari 17.4) — shim the 3 optional intrinsics to lower the floor to ~119 and enforce a boot/publish compatibility guard, OR keep Chrome/Edge 140+ fail-closed and state it on `HomePage.tsx`?
5. **`DECIDE-5` — L2 Git Sync & Contract Test Suites Scope:** Build full end-to-end Orchestrator Git PR/import sync and authorable CI contract test suites (GC-7.3), OR narrow the `HomePage.tsx` `AUTHOR` claims to the currently shipped review-bundle export and interactive test runner?
6. **`DECIDE-6` — Mode B Classic Page Trust & Write Guard:** Keep Mode B baked `.zip` relying solely on CNC OMW promotion (`P98220W`/`P98220U`) with `effectMode="live"` in PD (and clarify the homepage `"immutable"` + `"PY and PD start blocked"` wording), OR add Ed25519 trust-pin verification and runtime write-guard opt-in to Mode B zips?

---

## Audit Provenance (2026-12-26)

Generated from 20 non-overlapping read-only `opencode-go/deepseek-v4.1-flash` audits covering:
- **Guarantees:** M1 (`DS-01`), M2 (`DS-02`), M3 (`DS-03`), M4 (`DS-04`), M5 (`DS-05`), M6–M7 (`DS-06`), M8 (`DS-07`), M9 & Packages (`DS-08`), M10 & E1–E9 (`DS-09`), M11 (`DS-10`).
- **Positioning, Surfaces & Workflows:** L1 Understand (`DS-11`), L1.5 Compare (`DS-12`), L2 Author/Test (`DS-13`), L3 Classic Pages (`DS-14`), L4 Handheld (`DS-15`), L4 Ignition HMI (`DS-16`), BA Workflows 1–4 (`DS-17`), BA Workflows 5–8 (`DS-18`), 5-Level Gentle Slope & SDK (`DS-19`), Public Positioning & Structural Debt (`DS-20`).
