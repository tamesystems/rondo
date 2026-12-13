# Rondo Page Builder Usability & Design Hill-Climb Tracker

> **3-Way Consensus (Antigravity + Claude Opus 5.5 + Codex `gpt-6.2-sol`)** · Locked 2026-12-13  
> **Related docs:** [`DESIGN.md`](./DESIGN.md) · [`ROADMAP.md`](./ROADMAP.md) · [`BA_WORKFLOWS.md`](./BA_WORKFLOWS.md) · [`JDE_CLASSIC_PAGES.md`](./JDE_CLASSIC_PAGES.md)

## Executive Strategy

1. **Stop aesthetic wide-desktop light-mode taste rounds.** Prior rounds (`f4646bf`–`eebc60a`) already pushed light desktop chrome to diminishing returns.
2. **Focus on structural BA time-to-value:** Compress the loop from **JDE object → live-bound page → diagnosed failure → verified EnterpriseOne release** without leaving context or hand-editing JSON.
3. **Shift screenshots to a reproducible regression & blind-spot harness:** Wire `pnpm run shots` on top of [`packages/rondo-packager/src/e1-capture.ts`](../packages/rondo-packager/src/e1-capture.ts), score against the Page Builder rubric in [`docs/DESIGN.md`](./DESIGN.md), run **one** blind-spot defect sweep, and gate each structural wave with before/after task sequences + BA timing.

---

## Core Architectural Invariants (Agreed Safety Rules)

- **Kept-Alive Run↔Design Session Safety:** Design edits **replace/fork** `StackSession` rather than mutating live state under an active Web Lock or durable recovery ledger; pending async work checks session ownership.
- **Read-Only Design Data Scenarios:** Canvas live-data scenarios reuse the simulated client by default; live AIS calls from Design are strictly **opt-in and read-only** (never fire mutations). Real empty query replies render the true empty state—never fake preview rows.
- **Default Redaction for Copilot & Replay Fixtures:** Failing traces and state snapshots passed to Copilot or exported as replay fixtures are **redacted by default** (reusing the `capture:jde` sanitizer), enforced by unit tests asserting zero row values leak into LLM prompts.
- **Honest Provenance & Unverified JDE Metadata Tracking:** Bind pickers distinguish *from JDE* vs *inferred* metadata; unverified live Tools 9.2.26 host dependencies (`F0005` direct DataService, DD alias reads, UDO View Security) are tracked explicitly in [`docs/JDE_CLASSIC_PAGES.md`](./JDE_CLASSIC_PAGES.md).

---

## Agreed Top 8 Step-Change Gaps

| # | Gap | Target Wave | Status |
|---|---|---|---|
| **G1** | Live-Data Design Canvas (incl. genuine empty-state rendering) + Kept-Alive Run↔Design / Docked Preview | Wave 1 | ✅ Shipped |
| **G2** | Causal Debugger (event timeline, trace→control link, state diff, "Why is this disabled?", inline state override, redacted replay fixtures) | Wave 1 | ✅ Shipped |
| **G3** | Unified JDE Metadata-Driven Create & Bind (DD alias on `FormFieldSpec`, searchable JDE object picker, direct `F0005` UDC browser, Bind Data picker with provenance) | Wave 1 (F4108 slice) + Wave 2 (full) | ✅ Shipped |
| **G4** | Phase 20 Inspector Completeness (`ResourceSpec` `params`/`enabled`/`targetStateKey`/`cardIds`/`mediaObject` + `TransactionSpec` `$step.*`) & Host-Aware CaféOne Authoring | Wave 2 | ✅ Shipped |
| **G5** | In-Context Drawer Authoring (overlay on parent card with row context) & Interactive Flow Map (visual edge creation/wiring) | Wave 2 | ✅ Shipped |
| **G6** | 1000px E1 Iframe Ergonomics (collapsible Inspector, Focus / True-Size mode, trimmed chrome, remaining `@media` audit) | Wave 0 | ✅ Shipped |
| **G7** | JDE Lifecycle Transparency (save-state pill, UDO Personal/Shared & View Security chips, Mode B release verification record), Two-Way Stack↔Orchestrator, Player→Remix exact handoff & safe Player Personalize | Wave 0 (pill + Remix fix) + Wave 2 (2-way Orch) + Wave 3 (lifecycle + Personalize) | ✅ Shipped |
| **G8** | Selection- & Contract-Aware Inline Copilot (`⌘I`, inline canvas ghost-diff, per-change accept/reject, trace fix w/ default redaction) + Desktop High-Contrast / `forced-colors` & Canvas Keyboard Shortcuts (`⌘C`/`⌘V`, `Alt+↑/↓`) | Wave 3 | ✅ Shipped |

### Explicitly Deferred to Tier 2 (Pending Lighthouse BA Field Validation)
- New `StackBlock` layout containers (in-card Tabs, adjustable split ratios)
- Heavy syntax-highlighted JSON/Script code editor (Tier-1 improvement: inline schema/lint errors beside `SpecEditorPanel`)

---

## Wave 0 — Harness, Rubric, Defect Sweep & Quick Wins

- [x] Create canonical progress tracker (`docs/PAGE_BUILDER_HILL_CLIMB.md`) and link from `docs/ROADMAP.md`
- [x] Add **Page Builder Usability Rubric** to `docs/DESIGN.md`
- [x] Add deep-link URL params (`?theme`, `?card`, `?sim`, `?panel`, `?viewport`, `?focus`) for deterministic scene capture
- [x] Build reproducible `pnpm run shots` CDP scene-matrix harness + gallery on `packages/rondo-packager/src/e1-capture.ts` (including CDP `dark` & `forced-colors` emulation via `/emulate`)
- [x] Fix **Player → Remix silent fallback bug** (`apps/studio/app/stacks/App.tsx`: show explicit "Stack not found" `StateScreen` with recovery actions instead of silently opening default stack)
- [x] Add persistent **Save / Draft Lifecycle Status Pill** in `StudioTopBar.tsx` (browser-only draft indicator, edit count / save state)
- [x] Add **Collapsible Inspector** (`⌘\`) + **Focus / True-Size Mode** + **1000px chrome trim** in `VisualStudio.tsx` & `StudioTopBar.tsx`
- [x] Audit remaining viewport `@media` rules in `rondo-ui` / `rondo-stacks` (`splitRightPane` & `twoColumns` migrated/tightened with `@container` queries)
- [x] Run **Wave 0 Blind-Spot Defect Sweep** via `pnpm run shots` (1000px E1, Focus mode, 640px CaféOne, Missing Remix, Run Error, Dark Design, Dark Orchestrator, `forced-colors`, Player Light/Dark), visually inspect captures, and fix blocking defects (1000px focus-mode right-edge clipping, `forced-colors` chart bars & active `SegmentedControl` pills, error `Banner` action placement)

**Wave 0 Exit Gate:** ✅ All blind-spot captures visually verified with zero clipping, contrast, or keyboard blockers; `pnpm run verify` green.

---

## Wave 1 — Live-Data Design Loop, Causal Debugger & First `F4108` Slice

- [x] Fix `TableBlock`, `Metrics` (`KPI`), and `Chart` empty-result override (`packages/rondo-stacks/src/blocks/TableBlock.tsx`, `DataBlocks.tsx`): render true empty state (`0`, empty chart message, empty table message) when `previewScenario === 'empty'` or when a query explicitly defines `rowsPath` as `[]`
- [x] Add **Canvas Data-Scenario Switcher** in `VisualStudio.tsx` (*Sample · Sandbox live · Empty · 25 rows · Error · Unconfirmed*) driven through read-only simulated client (opt-in read-only sandbox runner blocks mutations)
- [x] Add **Kept-Alive Run↔Design & Docked Live Preview Pane** in `App.tsx` / `VisualStudio.tsx` obeying the session-replace safety invariant (`data-run-keepalive="true"`, read-only docked preview host, `StackSession.sync()` preserves active live state safely across edits)
- [x] Upgrade **Causal Debugger** in `RunSimulatorBar.tsx` + `apps/studio/app/stacks/causal-debug.ts`:
  - [x] Join live state with `analyzeStackDataFlow` (readers/writers + click-to-jump/highlight)
  - [x] Link every call trace to its triggering control/action step + per-event state diff (`computeStateDiff`)
  - [x] Add **"Why controls are shown, hidden, or disabled"** predicate trace inspector (`collectCardPredicateTraces`)
  - [x] Support inline scalar state value overrides (`session.setState`) & redacted replayable fixture export (`buildRedactedReplayFixture`)
- [x] Ship first end-to-end **`F4108` Lot Expiration Create-and-Bind slice** in `DiscoverPanel.tsx` / `AddOrchestrationModal.tsx` (featured top-of-list starter/preset)
- [x] Document **JDE Metadata Endpoint Spike** checklist (`F0005` DataService, DD alias, UDO View Security) under `[Unverified]` in `docs/JDE_CLASSIC_PAGES.md`

**Wave 1 Exit Gate:** ✅ `F4108` starter, live-data canvas scenarios (verified honest empty state across KPI/Chart/Table), kept-alive Run↔Design, and Causal Debugger verified in unit tests (`causal-debug.test.ts`) and CDP screenshots (`10-design-1440-empty-scenario.png`, `11-run-1440-causal-debugger.png`).

---

## Wave 2 — JDE-Native Metadata Authoring, Phase 20, CaféOne, Drawers & Two-Way Orchestrator

- [x] Add optional `ddAlias` / `decimals` / `metadataSource` fields to `FormFieldSpec` (`packages/rondo-stacks/src/spec.ts`) + built-in JDE Data Dictionary (24 aliases), common JDE object catalog (14 tables/forms), and CaféOne presets in `packages/rondo-stacks/src/jde-metadata.ts` (`jde-metadata.test.ts`)
- [x] Add direct **`F0005` UDC DataService** helper (`buildDirectF0005UdcBinding`) + 1-click Data Dictionary & UDC binding controls with provenance indicator in `InspectorParts.tsx`
- [x] Build unified **Bind Data** picker (`apps/studio/app/stacks/studio/BindDataPicker.tsx` + `InspectorControls.tsx` + `TemplateField.tsx`, tested in `BindDataPicker.test.ts`) surfacing DD aliases (`DD:MCU`), UDC codes (`UDC 41/L`), CaféOne parent interconnects, live sample values, and provenance badges (`From JDE` vs `Inferred` vs `CaféOne`) across both template and bare-path Inspector controls
- [x] Complete **Phase 20 Inspectors** (`Phase20Inspectors.tsx` + `ActionStepEditor.tsx`): full visual editing for `ResourceSpec` (query vs F00165 Media Object, `targetStateKey`, `params` with `TemplateField`, `cardIds` scope chips, `enabled` predicate editor) and `TransactionSpec` (step `targetStateKey`, `inputs` with `TemplateField`, quick `+ Wire $step.<prevId>.*` chips)
- [x] Upgrade **Host-Aware CaféOne Authoring** in `InspectorParts.tsx`: Parent Form Presets (`P4210`, `P48013`, `P4108`) + Parent Row 1/2 interactive testers
- [x] Add **In-Context Drawer Editing** in `VisualStudio.tsx` (`drawerContextOpen` renders the active drawer card overlaid on its parent card at real width)
- [x] Upgrade **Interactive Flow Map** (`FlowMapView.tsx`): interactive `+ Drawer → <Card>` connection chips on card nodes wired to `onConnectCards`
- [x] Wire **Two-Way Stack ↔ Orchestrator Hops** with breadcrumbs (`App.tsx`, `InspectorParts.tsx`, `OrchestratorStudio.tsx`: "Open in Orchestrations", auto-focus/select matching UDO via `focusOrchestrationName`, and "Back to `<Stack>`" return button)

**Wave 2 Exit Gate:** ✅ Metadata catalog/DD/F0005 helpers tested (`jde-metadata.test.ts`), Phase 20/CaféOne/In-Context Drawer/Flow Map/Two-Way Orchestrator compiled and verified with zero lint/type errors.

---

## Wave 3 — E1 Lifecycle, Selection-Aware Inline Copilot, Player Personalize & A11y Polish

- [x] Add **Mode B Classic Page Release & UDO Verification Record** in `ExportHandoffModal.tsx` (persisted UDO name, target E1 env `JDV920`/`JPY920`/`JPD920`, 4-step CNC/P982400/P98220U/View Security/role-smoke verification checklist, tracked archive filename & timestamp)
- [x] Upgrade **Selection- & Contract-Aware Copilot** (`AiCopilotDrawer.tsx` + `copilot-diff.ts` + `⌘I` shortcut in `VisualStudio.tsx`):
  - [x] Inject active selection, binding contract metadata, and **redacted** last failing trace (`"Explain & fix last error"` quick action)
  - [x] Add inline canvas ghost-diff preview (`+ Added` / `~ Changed` / `- Removed` block outlines & badges via `canvas-decorator.tsx`) + per-change `Checkbox` accept/reject controls
  - [x] Enforce default redaction and selective patch diffing with automated unit tests (`AiCopilotDrawer.test.ts`) asserting zero business/row values reach prompts
- [x] Verify inline schema/lint error findings alongside `SpecEditorPanel.tsx`
- [x] Add **Safe Player Personalize** overlay in `apps/player/app/player/player-prefs.ts` & `App.tsx` (Level-2 Remix: personal title & table column visibility persisted per user/stack without mutating shared spec, keeping at least 1 visible column, tested in `player-prefs.test.ts`)
- [x] Wire **Desktop High-Contrast Theme** (`ThemeMode = 'light' | 'dark' | 'high-contrast'`, `highContrastThemeScope`, `nextThemeMode`, `?theme=high-contrast`) + `@media (forced-colors: active)` discipline across `packages/rondo-ui`, Studio, and Player
- [x] Add **Canvas Keyboard Shortcuts** in `VisualStudio.tsx`: `⌘I` (Copilot), `⌘\` (Inspector), `⌘C`/`⌘V` copy/paste selected block with unique ID, `Alt+↑`/`Alt+↓` block reorder

**Wave 3 Exit Gate:** ✅ Full `pnpm run verify` green (674 formatted, 0 lint/type errors in 581 files, 45/45 Kento contrast/parity tests + zero-baseline audit, 155/155 test files, 1,020/1,020 tests) + 13-scene `pnpm run shots` CDP sweep visually verified.

---

## Progress & Verification Log

- **2026-12-13 (Consensus):** Locked 3-way consensus (Antigravity + Claude Opus 5.5 + Codex `gpt-6.2-sol`) and initialized tracker.
- **2026-12-13 (Wave 0):** Built `pnpm run shots` CDP harness + `/emulate` (`dark`/`forced-colors`), added Page Builder rubric to `docs/DESIGN.md`, shipped Player→Remix missing-stack `StateScreen`, Save/Draft pill, Collapsible Inspector, Focus mode, and `@container` audit. Wave 0 visual sweep caught and fixed Focus 1000px right-edge clipping, `forced-colors` chart bars & active `SegmentedControl` pills, and error `Banner` action placement.
- **2026-12-13 (Wave 1):** Shipped Canvas Data-Scenario Switcher, honest empty-state rendering across Table/KPI/Chart blocks, Kept-Alive Run↔Design + Read-Only Docked Live Preview, Causal Debugger (`causal-debug.ts`, lineage chips, inline overrides, predicate traces, redacted replay fixtures), `F4108` featured starter/preset, and `[Unverified]` Tools 9.2.26 metadata spike checklist in `docs/JDE_CLASSIC_PAGES.md`.
- **2026-12-13 (Wave 2):** Shipped JDE Data Dictionary / Object / CaféOne metadata catalog (`jde-metadata.ts`), direct `F0005` UDC DataService helper, full Phase 20 Resource & Transaction (`$step.*`) visual inspectors, Host-Aware CaféOne presets/testers, In-Context Drawer editing, interactive Flow Map edge wiring, and Two-Way Stack↔Orchestrator navigation with auto-selection.
- **2026-12-13 (Wave 3 & Final Verification):** Shipped Mode B Classic Page Release & UDO Verification Record (`ExportHandoffModal.tsx`), Selection/Contract/Redacted-Trace Copilot (`AiCopilotDrawer.tsx` + `AiCopilotDrawer.test.ts`), Safe Player Personalize overlay (`player-prefs.ts` + `player-prefs.test.ts`), Desktop High-Contrast theme (`high-contrast` + `forced-colors`), and Canvas Keyboard Shortcuts (`⌘I`, `⌘C`/`⌘V`, `Alt+↑/↓`).
- **2026-12-13 (BindDataPicker, Inline Canvas Ghost-Diff & Full Runtime/Release Gates):** Shipped unified searchable `BindDataPicker` + DD/UDC/CaféOne provenance badges across `TemplateField`, `Phase20Inspectors`, and `InspectorParts` (`BindDataPicker.test.ts`), and inline canvas ghost-diff (`+ Added`/`~ Changed`/`- Removed`) + per-change accept/reject checkboxes in `AiCopilotDrawer` (`copilot-diff.ts`). Full verification passed: `pnpm run verify` (**156/156 test files, 1,024/1,024 tests**, 45/45 Kento contrast/parity tests, 0 audit findings), `pnpm run smoke:all` (12 Studio + 5 Player headless Chrome E1 shell checks), `pnpm run fuzz:browser` (60 steps / 62 states, 6/6 LTL invariants), `pnpm run smoke:ignition` (Perspective Fast Harness + Chrome), `pnpm run sim` (multi-frame DST), `pnpm run package` (validated Classic Page `.zip`), `apps/web` production build, and 13-scene `pnpm run shots`.
