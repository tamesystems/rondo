# World-Class JD Edwards Orchestrator Studio Plan (Phases W1–W8)

Completed implementation tracker for elevating `@tamesystems/rondo-orchestrator` and `apps/studio` into a
complete, Git-native, schema-grounded JD Edwards EnterpriseOne Orchestrator engineering platform.

## Architecture Highlights & Simplification Rewrites

- **Shared D2 Declarative Dragging Engine (`@tamesystems/rondo-ui/declarative-drag.ts`)**: Promoted the
  pointer-driven D2 Declarative Dragging engine (`https://declarative-dragging.github.io`) out of
  `apps/studio` into `@tamesystems/rondo-ui` so both Stacks `<VisualStudio>` and Orchestrator `<FlowCanvas>`
  share a single speculative-rendering + FLIP-animation engine with zero HTML5 DnD duplication.
- **Pure domain first (`@tamesystems/rondo-orchestrator/core`)**: All 8 capability engines (`graph-ir`,
  `wire-mapper`, `form-recorder`, `env-compare`, `golden-trace`, `debugger-scheduler`,
  `orch-git-sync`, `ai-architect`) stay 100% free of `remix/component` and DOM imports so they run
  identically in browser UI, Node CLIs, CI PR gates, and the MCP server.
- **Lossless JDE metadata & strict-CSP safe**: Zero `eval` / `new Function`; every unknown vendor
  key (`extra`, `rawSnapshot`) round-trips intact.

---

## Phase Tracker (All Complete ✅)

### Phase W1 — Direct-Manipulation Flow Canvas & Step Error Paths
- [x] Lossless `retryCount` + `errorHandler` + `continueOnError` metadata in `graph-ir.ts` & Inspector.
- [x] Inline `+` insertion dots directly on connector edges (root, `TRUE`, `FALSE` branches) with quick step-type picker.
- [x] D2 Declarative Dragging (`d.closest(buildStepDragCandidates(doc, stepId)).withFloating()`) across root & Rule branches with live FLIP transitions & Escape cancel.
- [x] Visual **Error Handling** badges (`Retry ×N`, `On Error → UDO`) + canvas zoom (`85% / 100% / 115%`).

### Phase W2 — Visual Wire Mapper & DataSet Loop Editor
- [x] Pure `wire-mapper.ts` upstream catalog, transform presets (`raw`, `trim`, `upper`, `lower`, `date_jde`), DataSet array detection, and strict-CSP live preview resolver.
- [x] Interactive `WireMapper.tsx` click-to-wire split editor + DataSet `iterateOver` pills integrated into Step Inspector (`Table | Visual Wire` segmented switcher).

### Phase W3 — Live AIS Form Recorder (E1 Screen → Parameterized Form Request)
- [x] Pure `form-recorder.ts` session driver, edit coalescing, `${Param}` parameterization, Return Control ID capture, and lossless `FormRequestDoc` compiler.
- [x] Interactive `FormRecorderPanel.tsx` embedded inside `ComponentEditorPanel` for `form_request` UDOs with E1 screen presets (`P4113_W4113A`, `P4210_W4210A`, `P4312_W4312A`) and live `getFormSpecs` loading.

### Phase W4 — Multi-Environment Compare & Dependency-Closure Promotion (`DV920` ↔ `PY920` ↔ `PD920`)
- [x] Pure `env-compare.ts` recursive UDO closure comparator, hardcoded DV-host hazard detector, and rollback-ready **OMW Promotion Manifest** builder.
- [x] Offline target environment simulator (`createOfflineTargetEnvClient('JPY920' | 'JPD920')`) + **Compare Envs** tab inside `LifecycleModal.tsx`.

### Phase W5 — Capture & Replay "Golden Traces" + Step Latency Waterfall
- [x] Pure `golden-trace.ts` credential/token redactor, per-step latency waterfall + bottleneck flagging, and JSON fixture serializer/parser.
- [x] Live step latency badges (`24ms`, `480ms · Slow`) directly on `<FlowCanvas />` nodes.

### Phase W6 — Live Ops & "Debug Failed Run" Closed Loop
- [x] Extended `debugger-scheduler.ts` with `FailedRunRecord`, P95 SLA tracking, `toggleSchedulerJobStatus`, and AIS `/jderest/v2/scheduler/stopJob|startJob` action client.
- [x] Upgraded `OperationsAndDebugPanels.tsx` & `OrchestratorStudio.tsx` with Pause/Resume controls, P95 SLA badges, and 1-click **"Debug Failed Payload"** that jumps to `Flow`, opens the Debugger with the exact failing payload, sets a breakpoint on the failing step, and highlights the latency trace.

### Phase W7 — Git-Native CLI & PR Quality Gate (`orch:pull` / `orch:diff` / `orch:verify` / `orch:push`)
- [x] Pure `orch-git-sync.ts`: deterministic sorted `.udo.json` + companion `.groovy` + Mermaid `.mmd` files + 4-stage CI PR Quality Gate (`verifyOrchestratorWorkspace`).
- [x] Node CLI `scripts/orch-cli.ts` + root `package.json` scripts (`orch:pull`, `orch:diff`, `orch:verify`, `orch:push`).

### Phase W8 — Schema-Grounded AI Orchestration Architect + `mcp:orchestrator` Server
- [x] Pure `ai-architect.ts`: resolves real JDE Table/Form schemas via `StudioReadClient`, synthesizes complete Orchestration + Logic Extension + Groovy blueprints, and auto-verifies via XState v6 + Groovy linter + LEX simulator.
- [x] Interactive `AiArchitectModal.tsx` accessible from the Studio `Flow` bar.
- [x] Zero-dependency stdio JSON-RPC 2.0 MCP server `scripts/mcp-orchestrator.ts` (`pnpm run mcp:orchestrator`) exposing 7 tools.

---

## Verification & Quality Gates

- **MBT (`@xstate/test` 2.0 beta + XState v6)**: `world-class.model.test.ts` covers 100% of Form Recorder states, transitions, and SUT state comparisons via shortest-edge paths + 30 `fast-check` randomized property runs.
- **PBT (`fast-check`)**: Proves D2 Declarative Dragging step-conservation & acyclicity invariants, Wire Mapper transform round-trips, Golden Trace secret redaction & latency sums, and Git `.udo.json` + `.groovy` companion rehydration.
- **DST (Deterministic Simulation Testing)**: 20 deterministic seeds × 40 chaotic studio actions (800 operations) verifying acyclicity, lossless wire round-trip, and exact undo/redo restoration.
- **Visual Hill-Climb**: Headless Chrome light & dark captures verified for FlowCanvas, Visual Wire Mapper, Live Form Recorder, Compare Envs, Failed Runs Ops, and AI Architect (zero competing primary CTAs, zero thick left-border accents).

---

## Overnight Hill-Climb Log

- **2026-12-12 00:15 EST (Round 1 — Simplicity Rewrite + D2 LEX Drag + Debugger MBT + 1000×800 Polish):**
  - Created shared `<SegmentedControl>` primitive in `packages/rondo-ui/src/SegmentedControl.tsx` and refactored `FlowCanvas`, `GroovyCodeEditor`, `LifecycleModal`, and `OrchestratorPanels` onto it (~170 lines of duplicated CSS/JSX removed).
  - Added pure `buildLexStatementDragCandidates` (`groovy-lex.ts`) and D2 Declarative Dragging (`startDeclarativeDrag` + `⋮⋮` drag grips) to `LogicExtensionEditor.tsx` across root, `THEN`/`ELSE`, and `While` swimlanes.
  - Added `packages/rondo-orchestrator/src/debugger.model.test.ts` with an XState v6 `@xstate/test` MBT suite (`orchestrationDebugger`, 100% state/transition/SUT coverage + 30 `fast-check` runs, verified clean by `check:statecharts`) and a `fast-check` PBT proving Logic Extension D2 drag candidates never lose, duplicate, or self-nest statements.
  - Visually verified `1440×900` Dark Mode (`FormRecorder`, `Compare Envs`, `LogicExtensionEditor`) and `1000×800` E1 Classic viewport; tightened `<= 1220px` header density in `OrchestratorStudio.tsx` so the tab + context bar stays single-row on 1000×800 iframes and surfaces `TRUE`/`FALSE` branches above the fold.
- **2026-12-12 01:22 EST (Round 2 — LTL Fuzzer Fixes + XState `getSimplePaths` + WireMapper Auto-Wire & Grid Fix + Draft History MBT):**
  - Ran the Bombadil-style browser LTL fuzzer (`pnpm run fuzz:browser -- --steps=60 --seed=20261212`), uncovered and fixed 2 real runtime defects: (1) `ignitionDeviceBezel` in `apps/studio/app/stacks/App.tsx` caused `1304px > 1000px` horizontal overflow in Ignition HMI Preview (fixed to `width: 'min(100%, 1280px)'`), and (2) 5 unguarded `navigator.clipboard?.writeText(...)` calls across `apps/studio` threw unhandled rejections in restricted iframe contexts (all guarded with `.catch(() => undefined)`). Fuzzer now passes all 6 LTL invariants across 62 states.
  - Fixed `collectReachableStepAnalysis` in `packages/rondo-orchestrator/src/stately-graph.ts` (`getShortestPaths` → `getSimplePaths`) so branching `Rule` orchestrations enumerate every distinct terminal path (`ORCH_InventoryTransfer`: `3` paths; `AI Architect` blueprint: `2` paths).
  - Upgraded `WireMapper` (`wire-mapper.ts` + `WireMapper.tsx`) with pure `computeAutoWireMatches`, 1-click **Auto-Wire (N)**, an armed-source banner, and fixed CSS Grid `minWidth: 0` right-edge clipping inside the 280px Inspector panel (verified via headless Chrome pixel inspection).
  - Extended `@tamesystems/rondo-ui` `<SegmentedControl>` with `disabled` options and migrated the remaining `Step | UDO & Inputs` toggle in `OrchestratorPanels.tsx` (-38 lines duplicated CSS).
  - Added `packages/rondo-orchestrator/src/draft-lifecycle.model.test.ts` (`draftHistoryLifecycle` XState v6 `@xstate/test` MBT with 100% state/transition/SUT coverage + 30 `fast-check` runs + Env Compare DV-host & Groovy PR Quality Gate PBTs). Verified green: `vp check` (0 warnings across 346 files), `check:statecharts` (4 model suites + 1 formal protocol), `82/82` test files (`551/551` tests), and `pnpm run smoke:all`.
- **2026-12-12 02:25 EST (Round 3 — Orchestrator LTL Fuzzer + `studioChromeFSM` + Keyboard Shortcuts + 5th XState MBT + Ops/Test/Diff Polish):**
  - Extended `scripts/browser-ltl.ts` with `--mode=orchestrator` (plus `pnpm run fuzz:orchestrator` in root `package.json`) and `<select>` UDO-family switching; verified **246 consecutive chaotic states across 3 seeds** (`101`, `202`, `303`) inside Orchestrator Studio at 1000×800 with 0 console/page errors, 0 horizontal overflow, and 100% modal Escape dismissal.
  - Replaced 6 overlapping modal/panel flags in `OrchestratorStudio.tsx` with a pure XState v6 `xstate/fsm` state machine (`packages/rondo-orchestrator/src/studio-chrome-fsm.ts`, exported from `@tamesystems/rondo-orchestrator/core`) guaranteeing mutual exclusion between Lifecycle & AI Architect modals, atomic `DEBUG_FAILED_RUN` / `APPLY_AI_BLUEPRINT` jumps, and layered `Escape` dismissal, plus global `⌘Z` / `⌘⇧Z` (`Ctrl+Z` / `Ctrl+Y`) Undo/Redo keyboard shortcuts.
  - Added the 5th XState v6 `@xstate/test` 2.0 MBT suite (`packages/rondo-orchestrator/src/studio-chrome.model.test.ts`: 100% stateNode/transition/SUT coverage + 40 `fast-check` property runs; `check:statecharts` passes all 5 model suites + 1 formal protocol model).
  - Visually audited Ops, Test, Impact, and Diff & Source tabs across Light/Dark and 1440×900 / 1000×800 Chrome screenshots; fixed `createOfflineFailedRuns` step ID mismatch (`step_transfer` → `step_p4113_transfer`) so 1-click **Debug Failed Payload** genuinely pauses on step #3 (`Post Inventory Transfer (P4113)`), migrated `Guided Form | Raw JSON` and `Studio JSON | Mermaid Flowchart | XState v6 JSON` onto shared `<SegmentedControl>` (eliminating competing primary buttons), switched Ops replay buttons to `secondary`, and added a `Dismiss` action on Studio notice banners.
- **2026-12-12 03:22 EST (Round 4 — FormRecorder D2 Drag + `apps/studio` `<SegmentedControl>` Consolidation + Combined Studio DST & Adversarial LEX/Recorder PBTs):**
  - Added pure `reorderRecordedAction` and `buildRecorderActionDragCandidates` in `packages/rondo-orchestrator/src/form-recorder.ts` (exported from `core.ts`) and wired D2 Declarative Dragging (`d.closest(...).withFloating()` + `startDeclarativeDrag` + `⋮⋮` drag grips) into `FormRecorderPanel.tsx`, unifying drag-reordering across `FlowCanvas`, `LogicExtensionEditor`, `FormRecorderPanel`, and `VisualStudio`.
  - Migrated custom tab strips in `apps/studio/app/stacks/studio/StudioInspector.tsx` (`Setup | Advanced`) and `apps/studio/app/stacks/DirectAisConnectModal.tsx` (`JDE AIS Login | OAuth 2.0 / OIDC Bearer`) onto `@tamesystems/rondo-ui`'s `<SegmentedControl>` (-94 net lines deleted).
  - Added `packages/rondo-orchestrator/src/orchestrator-dst-pbt.test.ts`: 50-run `fast-check` adversarial Logic Extension simulator PBT (bounded termination on infinite `while` loops & div-by-zero), 40-run `fast-check` Form Recorder D2 drag conservation & reversibility PBT, and a 30-seed × 35-op (**1,050 simulated operations**) combined Studio DST across `studioChromeFSM`, `DraftHistory`, `FlowCanvas` D2 step drags, `WireMapper` Auto-Wire, and `FormRecorder` D2 action drags.
  - Visually verified Groovy Code Editor (1440×900 Dark), Form Recorder D2 drag tape (1440×960 Light), Direct AIS Connect modal (1440×900 Light), and Run Mode (1000×800 Dark) — all 0px overflow; verified `pnpm run sim`, `vp check`, `pnpm run verify`, and `pnpm run smoke:all` green.
- **2026-12-12 04:22 EST (Round 5 — 6th XState v6 Studio Write Safety MBT + 6 Orchestrator Safety Mutants + `ExportHandoffModal` `<SegmentedControl>` + Data Request Polish):**
  - Migrated `apps/studio/app/stacks/ExportHandoffModal.tsx` (`EnterpriseOne Classic Page | Android Handheld | Ignition Perspective (.zip)`) onto `@tamesystems/rondo-ui`'s `<SegmentedControl>` (-32 net lines deleted), finishing custom modal tab-strip consolidation across `apps/studio`.
  - Added the 6th XState v6 `@xstate/test` 2.0 MBT suite (`packages/rondo-orchestrator/src/studio-write.model.test.ts`): covers 100% of UDO guarded write lifecycle states (`shared` → `reserved` → `personal` → `pendingApproval`), transitions, SUT comparisons, stale-fingerprint `StudioConflictError` rejection + 30 `fast-check` runs + DV-only environment & path-traversal PBTs (`check:statecharts` now validates **6 model suites + 1 formal protocol model** with 0 problems).
  - Added 6 critical Orchestrator safety mutants to `scripts/mutants.ts` (PY/PD write guard, Studio write path traversal, stale-fingerprint conflict check, DV hardcoded host promotion hazard, Golden Trace secret redaction, and Groovy PR gate diagnostics) and ran `pnpm run mutation orch:` — **6/6 KILLED, 0 needing attention**.
  - Visually inspected Data Request editor (Light), Rule editor (Dark), Export & Handoff modal (Dark), and Android Handheld Preview (1000×800 Light); enriched `SREQ_F41021_Availability` in `sample-studio.ts` with authentic F41021 `filters` (4) and `returnFields` (2) and verified all 4 views render at 0px overflow.
- **2026-12-12 05:22 EST (Round 6 — Offline Queue Head-of-Line FIFO Bug Fix + 7th XState v6 MBT + 3 Offline Safety Mutants + Promotion Wizard Polish):**
  - Found and fixed a real head-of-line FIFO ordering bug in `packages/rondo-stacks/src/offline-queue.ts` (`flushOfflineQueueAsync`): calling flush again while the head entry was already in `conflict` previously skipped it and executed later queued mutations out of FIFO order; added an explicit `entry.status === 'conflict'` barrier before advancing.
  - Added the 7th XState v6 `@xstate/test` 2.0 MBT suite (`packages/rondo-stacks/src/offline-queue.model.test.ts`): covers 100% of offline queue states (`empty` → `queued` → `conflicted`), transitions, SUT comparisons, strict FIFO conflict barrier, zero silent drops on `failure`/`unknown` JDE replies + 40 `fast-check` runs (`check:statecharts` now validates **7 model suites + 1 formal protocol model** with 0 problems).
  - Added 3 Offline Queue safety mutants to `scripts/mutants.ts` (conflict head-of-line barrier bypass, unknown-as-success silent drop, continue past new conflict) and ran `pnpm run mutation offline:` — **3/3 KILLED, 0 needing attention**.
  - Visually audited Notification Editor (Light), JDE Setup Health Modal (Light), Promotion Wizard Modal (Dark), and Ignition HMI Preview (1000×800 Dark); fixed `PromotionWizardModal.tsx` (added visible `Close` button, balanced footer layout, migrated `DV | PY | PD` onto `<SegmentedControl>`) and enriched `NTF_InventoryShortage` in `sample-studio.ts` with authentic `body`, `shortcutApp`, and `shortcutForm` (0px overflow across all views).
- **2026-12-12 06:21 EST (Round 7 — 8th XState v6 Ignition SCADA MBT + 2 SCADA Mutants + ArrowUp/ArrowDown Step Navigation + All-19 Catalog Scroll Fix):**
  - Added the 8th XState v6 `@xstate/test` 2.0 MBT suite (`packages/rondo-stacks/src/ignition-tags.model.test.ts`): covers 100% of Ignition SCADA safety states (`ready`, `degradedTag`, `gatewayOffline`), transitions, and SUT comparisons + 40 `fast-check` runs proving zero JDE mutations dispatch when OPC-UA tag quality is `bad`/`uncertain` or the Gateway is offline (`check:statecharts` now validates **8 model suites + 1 formal protocol model** across all 4 targets with 0 problems).
  - Added 2 Ignition SCADA OPC-UA safety mutants to `scripts/mutants.ts` (bad tag quality gate bypass, unknown quality string treated as good) and verified `pnpm run mutation ignition:` — **2/2 KILLED, 0 needing attention** (11 new safety mutants added overnight across Orchestrator, Offline Handheld Queue, and Ignition SCADA — **11/11 KILLED**).
  - Added pure `selectAdjacentStepId` in `packages/rondo-orchestrator/src/draft-workspace.ts` (exported from `core.ts`) and bound `ArrowUp` / `ArrowDown` keyboard step selection navigation in `OrchestratorStudio.tsx`.
  - Visually audited Connector Editor (Dark), All-19 UDO Search (Light), JSON Mode (1000×800 Light), and Orchestrator FlowCanvas (1000×800 Dark); caught and fixed a critical CSS Grid row-squashing bug in `OrchestratorStudio.tsx` (`catalogList` `display: 'flex', flexDirection: 'column'` + `flexShrink: 0`) that clipped UDO titles when 11+ UDOs were listed in `All 19` or live JDE catalogs.


