# Rondo Pilot Readiness & Core-Wedge Closure Plan

Wave-ordered engineering plan closing the concrete product, deployment, safety, and UI gaps uncovered by the Dec 2026 read-only code audit (Codex `gpt-6.3-astra`) and rendered UI audit against Rondo's core product wedges (L1 Understand → L2 Safe Orchestrator Authoring/Testing → L3 Operational Views & UBE Front-Ends → L4 Classic Pages, Handhelds & Ignition → L5 Graduate/SDK).

> **Priority:** Execute **PR-1 → PR-2 → PR-3 → PR-4** ahead of lower-leverage internal verifiability expansion (`R8 P3`, `R10`, `R11`, `R12` slices 12–14, `R13.B3–B8`, `Phase 4.1`). Every fix lands with regression tests and passes `pnpm run verify`.

## Status Legend

- `[ ]` Pending
- `[~]` In Progress
- `[x]` Done (annotated with commit SHA)

---

## Wave PR-1 (P0) — Mode B Classic Page, L3 Operational Views & L5 Eject Blockers

Goal: Make the first customer-facing Mode B Classic Page deployment (read-only operational views, Excel export, UBE launch, and Level 5 Git eject) genuinely work end-to-end with zero silent breakages.

- [x] **PR-1.1 — Bundle Dynamic Runtime Assets (`xlsx`) in Browser-Exported Mode B Classic Page ZIPs** (`dd2604d0`)
  - **Target:** `packages/rondo-packager/src/browser-zip.ts` (`bakeCurrentPageStackZip`), `apps/studio/app/stacks/App.tsx`.
  - **Problem:** Browser-baked Classic Page ZIPs currently collect only the entry bundle, optional script-runner chunk, and favicon—omitting the dynamically imported SheetJS (`xlsx-*.js`) chunk while still reporting the ZIP ready for EnterpriseOne.
  - **Acceptance:** Browser-exported ZIP collects every dynamically imported runtime chunk needed by the baked page (matching the CLI baker's asset graph) and fails closed if a referenced chunk cannot be fetched; add a regression test verifying the baked ZIP contains the Excel chunk and executes Excel export cleanly from the packaged output.

- [x] **PR-1.2 — Fail Closed on Missing or Invalid Baked Stack Specs** (`f79e82ba`)
  - **Target:** `apps/studio/app/stacks/App.tsx` (`readBakedStack` and baked-mode render branch).
  - **Problem:** When a Classic Page is deployed in baked mode and `./stack.js` is missing or fails validation, `readBakedStack` returns `undefined` and execution falls through into full Rondo Studio instead of a dedicated blocking error screen.
  - **Acceptance:** Detect baked deployment intent explicitly (e.g., baked page marker or failed `./stack.js` load/validation) and render a fail-closed `StateScreen` explaining the invalid package with zero fallback to Studio authoring surfaces; covered by unit/component tests.

- [x] **PR-1.3 — Fix UBE Job Tracking & Separate Submission from Polling/PDF Download** (`64bd26ec`)
  - **Target:** `packages/rondo-stacks/src/stack-session.ts` (`#runUbeAction`, `#runOpenE1Ube`), `packages/rondo-stacks/src/session-ube.ts`, `packages/jde-ais/src/ube.ts`.
  - **Problem:** `#runUbeAction` polls only once, suppresses polling errors, and catches PDF-download exceptions in the same catch block as submission failure—making a long-running or still-processing UBE look failed and inviting duplicate submission.
  - **Acceptance:** Record and surface the confirmed UBE `jobNumber` immediately after submission, distinguish `submitted / running`, `completed`, `failed`, and `pdf-unavailable` states cleanly, and never present a post-submission poll/download error as a failed submission. Covered by regression tests (including slow/timeout poll + PDF failure after confirmed submit).

- [x] **PR-1.4 — Unify CSV/XLSX Decimal & Identifier Semantics and Surface Metadata Failures** (`505c4306`)
  - **Target:** `packages/rondo-stacks/src/table-utils.ts` (CSV vs. XLSX cell export), `packages/rondo-stacks/src/stack-session.ts` (UDC & Watchlist hydration).
  - **Problem:** CSV exports raw unshifted values while XLSX applies decimal shifts (causing scaled JDE numbers to disagree between CSV and Excel), and UDC/Watchlist hydration swallows errors silently so denied/unavailable metadata looks empty.
  - **Acceptance:** Apply consistent display-decimal and leading-zero identifier formatting across display, CSV, and XLSX (with explicit raw/formatted contract tested), and surface UDC/Watchlist hydration errors as visible non-silent diagnostics instead of silent empty lists.

- [x] **PR-1.5 — Fix Broken Level 5 `stack:eject` Output & Add Compile Gate** (`1aaa6aa8`)
  - **Target:** `scripts/eject-stack.ts`, `scripts/eject-stack.test.ts`.
  - **Problem:** `eject-stack.ts` emits `<StackRenderer spec={STACK_SPEC} enterpriseOne={e1} />` without the required `effectMode` prop (does not typecheck), and `eject-stack.test.ts` never typechecks the generated project.
  - **Acceptance:** Emit valid `<StackRenderer>` props (including explicit `effectMode`), document/validate dependency resolution honestly, and add a real TypeScript compile check over the generated Classic Page entry in `scripts/eject-stack.test.ts`.

---

## Wave PR-2 (P0) — L1 Beachhead ("Understand") Whole-Catalog Honesty & Lineage

Goal: Make the #1 Sales Safari beachhead—read-only whole-catalog discovery, impact analysis, and DV-vs-PY diffing—genuinely trustworthy across real inherited JDE estates.

- [x] **PR-2.1 — Expand Whole-Catalog Read-Only Inventory & Reverse Dependency Index to All 19 Families** (`73d489c2`)
  - **Target:** `packages/rondo-orchestrator/src/explorer.ts` (`GLOBAL_SEARCH_FAMILIES`, `searchAcrossStudioCatalog`, `resolveDeploymentGraphAsync`), `packages/rondo-orchestrator/src/OrchestratorStudio.tsx`.
  - **Problem:** `GLOBAL_SEARCH_FAMILIES` covers only 9 of 19 UDO families, silently turns per-family errors into empty arrays, deduplicates by `omwObjectName` alone (risking cross-family/cross-env collisions), and only hydrates graphs around the currently selected document.
  - **Acceptance:** Enumerate all 19 registered UDO families keyed by canonical deployment scope (`(origin, env, udoType, omwObjectName)`), build a read-only reverse dependency index (who calls what across the accessible catalog), and surface per-family coverage metrics rather than swallowing failures.

- [x] **PR-2.2 — Replace Silent-Empty Studio List/Dependency Parsers with Explicit Coverage Outcomes** (`135967a4`)
  - **Target:** `packages/jde-orchestrator/src/studio.ts` (`parseStudioTreeList`, `parseStudioDependencies`), callers in `packages/rondo-orchestrator`.
  - **Problem:** Unrecognized response shapes or malformed entries return empty arrays silently, making a Tools `9.2.7.2` response difference or restricted-role error look like an empty catalog or zero dependencies.
  - **Acceptance:** Return structured coverage diagnostics (`ok | empty | denied | malformed | truncated` + skipped-row count) and render an explicit "incomplete coverage / trail stops here" indicator in the UI whenever any family or dependency call is denied, malformed, or truncated.

- [x] **PR-2.3 — Add First-Class `B*` Business Function (BSFN) Touchpoint Lineage** (`e9f578f2`)
  - **Target:** `packages/rondo-orchestrator/src/explorer.ts` (touchpoint types & extractors), `packages/rondo-orchestrator/src/effects.ts`, `packages/rondo-orchestrator/src/impact-map.ts`.
  - **Problem:** Touchpoint categories cover `F` (tables), `P` (apps), `V` (views), and `R` (UBEs), omitting `B*` Business Functions even when Custom Requests or Logic Extensions invoke named BSFNs.
  - **Acceptance:** Extract structured `B*` BSFN identities from Custom Requests, Logic Extensions, and Orchestration steps, surface them in the Impact Map alongside forms/tables/UBEs, and distinguish observed metadata references from inferred text matches.

- [x] **PR-2.4 — Bidirectional, Family-Aware Environment Comparison (`env-compare`)** (`f549d1a4`)
  - **Target:** `packages/jde-orchestrator/src/env-compare.ts`, `packages/rondo-orchestrator/src/env-compare.ts`.
  - **Problem:** `compareEnvironmentClosure` only traverses source-side `uses` edges (capped at 4 levels / 256 objects), missing target-only objects, and parses non-ORCH families through the orchestration parser with a checksum-only fallback.
  - **Acceptance:** Compare both source and target closures (reporting target-only additions and explicit truncation notices when bounds are hit) and route non-ORCH families through their native `FamilySchema` / component diff codecs instead of generic checksum fallbacks.

- [x] **PR-2.5 — Wire Real Read-Only Studio Connections & Honest Provenance into CLI and MCP** (`f2f0cb05`)
  - **Target:** `scripts/orch-cli.ts`, `scripts/mcp-orchestrator.ts`.
  - **Problem:** Both `orch-cli.ts` and `mcp-orchestrator.ts` currently instantiate offline sample clients, risking users mistaking sample output for live JDE analysis.
  - **Acceptance:** Support authenticated read-only live Studio connections (via env/config, never bundling credentials) alongside explicit `--sample` mode, and stamp every CLI/MCP response with explicit `provenance: 'live' | 'sample'` + connection/environment metadata.

---

## Wave PR-3 (P0) — L2/L4 Execution Safety & Positioning Alignment

Goal: Close the concrete code-vs-promise safety gaps across Orchestrator lifecycle/testing, mutation acknowledgement, browser blob durability, and Ignition OPC-UA quality enforcement.

- [x] **PR-3.1 — Unify Protected-Environment (`PY`/`PD`) Policy Across Authoring, Live Testing, Debugging & Scheduler** (`70210982`)
  - **Target:** `packages/rondo-orchestrator/src/test-suites.ts` (`evaluateExecutionPreflight`, `admitLiveExecution`), `packages/rondo-orchestrator/src/OrchestratorStudio.tsx` (Test tab), `packages/rondo-orchestrator/src/debugger-scheduler.ts`.
  - **Problem:** Protected environments (`PY`/`PD`) block authoring and live debugging by default, yet the Test tab can still admit live execution of a deployed mutating orchestration after confirmation; `debugger-scheduler.ts` live scheduler actions accept bare HTTP 200 without verifying application acknowledgement; skipped dry-run assertions return `passed: true` and default expectations infer from `"missing"` in the case ID.
  - **Acceptance:** Apply one canonical protected-environment guard across authoring, live test execution, debugging, and scheduler actions (requiring explicit policy opt-in for non-read-only live calls on `PY`/`PD`), require explicit application-level acknowledgement on scheduler mutations, and never mark skipped assertions as `passed: true` or infer pass/fail from case ID substrings.

- [x] **PR-3.2 — Durable Orchestrator Lifecycle Write Claims & Strict Reconciliation Gate** (`f9c9195a`)
  - **Target:** `packages/rondo-orchestrator/src/LifecycleModal.tsx` (`runAction`, reconciliation handler), `packages/jde-orchestrator/src/studio-write.ts`.
  - **Problem:** `LifecycleModal` tracks `ambiguousWritePending` only in transient modal state, does not block subsequent lifecycle actions while unresolved, and clears the flag even when reconciliation returns `diverged` or `unreachable`.
  - **Acceptance:** Persist lifecycle write claims (`save`, `saveAs`, `reserve`, `unreserve`, `requestPublish`, `updateNote`, `deleteNote`) via `@tamesystems/durable-effects` (burning down the 7 `LifecycleModal.tsx` entries in `docs/verifiability/effect-gateway-allowlist.json`), refuse new lifecycle actions while an ambiguous claim exists across modal close/reload, and clear only on verified confirmation or explicit operator attestation.

- [x] **PR-3.3 — Business-Evidence / Readback Mode for Critical Mutations (No Blind Bare-`SUCCESS` Confirmation)** (`539b946d`)
  - **Target:** `packages/jde-wire/src/grid.ts` (`hasMutationAckStructure`), `packages/jde-wire/src/reply.ts`, `packages/rondo-stacks/src/spec.ts`, `packages/rondo-stacks/src/invoke-binding.ts`.
  - **Problem:** Generic `{ jde__status: 'SUCCESS' }` currently settles as `confirmed`, which does not prove a business record changed when an orchestration has a misspelled error code or a Form Request silently updates zero rows.
  - **Acceptance:** Support declarative mutation confirmation evidence (e.g., required acknowledgement keys, minimum affected-row/output predicate, or mandatory post-write readback verification) on `MutationBinding` / `defineOperation`, settle missing business evidence to `unknown` (`Unconfirmed`) behind reconciliation, and cover with silent-success / zero-row regression tests.

- [x] **PR-3.4 — Move Browser `StackBlobStore` to Durable IndexedDB Storage** (`b7be0ba2`)
  - **Target:** `packages/rondo-stacks/src/blob-store.ts` (`resolveBlobStore`), `packages/rondo-stacks/src/bulk-recovery.ts` (default browser runtime env).
  - **Problem:** Browser journal claims live in IndexedDB, while `StackBlobStore` falls back to `sessionStorage`, causing staged attachment bytes to vanish on tab close while journal references remain.
  - **Acceptance:** Store browser-staged attachment blobs in IndexedDB (matching the journal's durability domain) with explicit persistence/recovery tests across simulated tab close and reopen.

- [x] **PR-3.5 — Fail-Closed Ignition OPC-UA Tag Quality in Both Web Runtime and Java Gateway** (`d5cdbace`)
  - **Target:** `packages/rondo-ignition-web/src/runtime-env.ts` (`toTagValueEntry`), `packages/rondo-ignition-module/gateway/src/main/java/com/e1pages/ignition/stacks/gateway/E1StacksRouteCore.java`, `TagAllowlistPolicy.java`.
  - **Problem:** `toTagValueEntry` defaults missing quality metadata to `'good'`, and `TagAllowlistPolicy.verifyMutationInputQualities` is currently called only in JUnit tests rather than in production `E1StacksRouteCore` mutation admission.
  - **Acceptance:** Treat missing/unknown OPC-UA tag quality as non-`good` (blocking mutations) in `rondo-ignition-web`, wire `TagAllowlistPolicy.verifyMutationInputQualities` into `E1StacksRouteCore` mutation admission, and add both TypeScript and JUnit 5 integration tests proving missing/stale/bad quality is rejected end-to-end.

---

## Wave PR-4 (P1) — Studio & Modal UI Polish (Claude Fable 5.2 Hill-Climb)

Goal: Bring Stacks Visual Studio and modal chrome up to the visual quality bar achieved in Orchestrator Studio (Wave OP2-B).

- [x] **PR-4.1 — Fix `LifecycleModal` Tab-Bar Clipping at `1000px` & `R12-UX` Canvas Polish** (`444c34cf`, `a65efb6d`, `cfd58e74`)
  - Fix the clipped top tab strip behind the sticky title bar in `packages/rondo-orchestrator/src/LifecycleModal.tsx` (observed in `.shots/latest/screenshots/42-op2b-06-lifecycle-collapsed-notes-1000.png`).
  - Complete the `R12-UX` follow-up items (`No steps yet` / `Add the first step` empty flow, elbow branch connectors, Start/End terminal pill parity, 640px toolbar action fix) and explicitly label `jet_development` as inspection-only.
  - *(Optional L2 completeness)* Wire a `+ New` blank-orchestration action in the Orchestrator catalog sidebar to the existing `saveUdo` blank-ID (`omwObjectName: ''`) path on write-permitted DV environments.

- [x] **PR-4.2 — Stacks Visual Studio Chrome Reduction & Jargon/Placeholder Sweep** (`acae4e94`, `2dfb7387`, `34d2555d`, `03ea52d9`, `16e6128d`, `57e41b94`; `user`-tier `PromotionWizardModal`/`PublishPlayerModal` polish isolated on gated branch `pr-4-user-tier-modals`)
  - Execute the Design Polish Backlog in [`docs/ROADMAP.md`](./ROADMAP.md):
    - Collapse the 4–5 stacked toolbar/control rows above the `1000px` Design canvas (`StudioTopBar.tsx`, `VisualStudio.tsx`).
    - Sweep remaining `placeholder=` props across `InspectorParts.tsx`, `EnterpriseInspectors.tsx`, and `AddOrchestrationModal.tsx` to `hint` text, and add an architecture placeholder ratchet.
    - Replace raw JDE table/internal terms (`F4108`, `edit scalar values`, raw Causal Debugger state keys, `Mode A`, `PAT memory-only`, raw journal status enums) with plain operator/BA copy across `RunSimulatorBar.tsx`, `PromotionWizardModal.tsx`, `StackRenderer.tsx`, and demo fixtures.
    - Expand `scripts/shots.ts` with 390px mobile, Promotion/Publish modal, recovery banner, and Form Service modal/inspector captures, then run a Claude Fable 5.2 verification hill-climb pass.
