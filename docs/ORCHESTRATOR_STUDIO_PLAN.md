# JD Edwards Orchestrator Studio Workbench Plan

Living architecture and phased implementation plan for building an independent, world-class **JD Edwards EnterpriseOne Orchestrator Studio Workbench** (`@tamesystems/rondo-orchestrator`) to **explore, design, diff, validate, and test** EnterpriseOne orchestrations and UDO components alongside our App Builder (`apps/studio`).

- **Evidence baseline:** [`docs/JDE_ORCHESTRATOR_STUDIO_SURFACE.md`](./JDE_ORCHESTRATOR_STUDIO_SURFACE.md) and [`docs/orchestrator-studio-index.json`](./orchestrator-studio-index.json) (captured against EnterpriseOne Tools / AIS / Studio `9.2.26.2`, covering 19 component mappings and 199 route patterns).
- **Sibling roadmaps:** [`docs/WORLD_CLASS_BUILDER_PLAN.md`](./WORLD_CLASS_BUILDER_PLAN.md), [`docs/IGNITION_TARGET_PLAN.md`](./IGNITION_TARGET_PLAN.md), [`docs/ARCHITECTURE.md`](./ARCHITECTURE.md).

---

## 1. Product Vision & Strategic Positioning

Oracle's built-in Orchestrator Studio (Oracle JET 18 + Knockout 3.5 + RequireJS + iframe shell) works for basic editing, but leaves major gaps for modern EnterpriseOne engineering teams:

1. **No reverse impact analysis:** Changing an orchestration input or output gives zero visibility into which Classic Pages, Android handheld apps, or Ignition HMI screens (`StackSpec`s) will break.
2. **Opaque diffs & no local contract testing:** Reviewing a change between versions or validating input contracts before touching a live JDE environment is painful.
3. **No unified workspace between backend Orchestrations and frontend Apps:** Business Analysts and developers constantly bounce between Orchestrator Studio, JAS, Postman, and their app builder.

Our independent **Orchestrator Studio Workbench** solves this in a clean, fast **Remix 3 + Oracle JET Redwood** interface:
- **Explore:** Unified searchable catalog joining public AIS `/jderest/discover`, `/jderest/v3/open-api-catalog3`, and read-only `/jderest/studio/udo/*` trees, definitions, and dependencies across all 19 Studio UDO component families.
- **Trace:** Instant upstream/downstream UDO dependency graphs **plus** live reverse impact & contract drift tracing into every `StackSpec` in the workspace (`e1`, `android`, `ios`, and future `ignition` targets).
- **Design:** Visual interactive flow canvas (ordered `orchestrationSteps` + recursive Rule `trueActions`/`falseActions` + transformations + iterative/error indicators) backed by a **lossless Graph IR** that retains an immutable wire snapshot and every undocumented Oracle field through round trips.
- **Validate & Test:** Static preflight linter, schema-aware structural diffing, local JSON/form contract validation, and step-by-step dry-run branch simulation before any live AIS invocation.
- **Safe Governance:** Strict read-first server/client adapter; live `/udo/save`, `/udo/reserve`, and `/udo/requestpublish` writes remain gated behind explicit capability checks, source-fingerprint conflict detection, and disposable DV validation; approvals and promotion stay anchored in EnterpriseOne OMW.

---

## 2. Package Architecture & Boundaries

Follows the monorepo's TigerStyle architecture rules (`scripts/architecture.test.ts`):

- **`packages/rondo-orchestrator` (`@tamesystems/rondo-orchestrator` + `./core`):**
  - `./core` (`src/core.ts`): **Pure TypeScript** domain and wire layer (zero `remix/component`, zero `@tamesystems/rondo-ui`, zero `react`):
    - `udo-catalog.ts` — All 19 EnterpriseOne Studio component types/subtypes, UDO lifecycle states, security descriptors, and dependency graph models.
    - `studio-client.ts` — Versioned, allowlisted **read-first** `/jderest/studio` + public AIS (`/jderest/discover`, `/jderest/v3/open-api-catalog3`) adapter, `jde-AIS-Auth` / `jde-AIS-Auth-Device: JDE__Studio` header handling, HTTP `444` expiry detection, and native JAS Monitor URL builders (`P980060X_W980060XB`, `P980080_W980080A`, `P98860X_W98860XA`).
    - `graph-ir.ts` — Lossless `OrchestrationDocument` IR, `parseOrchestrationMetadata`, `serializeOrchestrationMetadata` (preserving immutable `rawSnapshot` and unknown fields), `diffOrchestrationDocuments` (schema-aware structural diff), and `lintOrchestrationDocument` (preflight static analysis).
    - `stately-graph.ts` — `@statelyai/graph` + **XState v6** (`createMachine`, `xstate/graph`) compiler & analyzer: projects orchestrations and UDO dependencies into plain-JSON directed graphs, runs cycle detection (`isAcyclic`/`getCycles`), topological ordering, graph diffs (`toDiff`), Mermaid flowchart/state exports (`@statelyai/graph/mermaid`), XState v6 statechart JSON generation, shortest-path branch enumeration, and unreachable-step detection.
    - `impact.ts` — Reverse `StackSpec` impact analyzer (`traceOrchestrationImpact`), input/output contract drift detector, and local contract validator + dry-run branch simulator (`validateAndSimulateContract`).
    - `sample-studio.ts` — Vendor-neutral Offline Studio Sandbox (`createOfflineStudioClient`) containing realistic JDE orchestrations, Form Requests, Data Requests, Rules, Connectors, Notifications, and Schedules for zero-setup exploration and testing.
  - `.` (`src/index.ts`): Remix 3 UI workbench built exclusively on `@tamesystems/rondo-ui` primitives:
    - `FlowCanvas.tsx` — Interactive visual DAG/flow canvas rendering inputs, ordered steps, recursive Rule true/false branches, transformations, and outputs.
    - `OrchestratorStudio.tsx` — Three-pane Workbench (Catalog & Component Filter | Flow / Dependencies & Stack Impact / Contract Tester / Diff & Source | Step Inspector & UDO Security).
- **Integration in `apps/studio`:**
  - Exposed as the **Orchestrations** top-level mode alongside `Run`, `Design`, and `JSON`, and directly launchable via `?mode=orchestrator`.
  - Automatically shares the active Direct AIS connection (or Offline Sandbox) and passes the full `StackSpec` catalog for live reverse impact tracing and 1-click **"Open in App Designer"** / **"Create Stack"** handoffs.

---

## 3. Non-Negotiable Safety Invariants

1. **Allowlisted, versioned Studio routes:** Never construct arbitrary `/jderest/studio/*` URLs from user strings. Every route belongs to an explicit allowlist checked against the adapter's supported mode (`read-only` in Phase O-1).
2. **Lossless round-trip discipline:** Every parsed `OrchestrationDocument` retains its immutable `rawSnapshot` and FNV-1a `sourceFingerprint`. Serialization overlays only known modified fields onto the original snapshot so undocumented Oracle Tools metadata (`statefulVersion`, monitoring flags, internal IDs, UI hints) is never silently stripped.
3. **Never leak secrets or credentials:** Studio sessions live strictly in memory (or server-side adapter session). Exported JSON, diffs, and fixtures never contain `token`, `password`, `aisSessionCookie`, or connector soft-coding credentials.
4. **No unintended JDE mutations during exploration or testing:** Clicking an orchestration or running the local contract/dry-run tester never sends a write request to JDE. Live execution (when explicitly triggered) requires clear environment/user intent and classifies replies through `@tamesystems/rondo-stacks/core`'s `classifyJdeOutcome`.
5. **Distinct UDO lifecycle states & conflict guards:** `draft`, `personal`, `reserved`, `pendingApproval`, `rework`, and `shared` are modeled explicitly. Future online writes must re-read and verify `sourceFingerprint` before saving and reconcile ambiguous write outcomes by OMW identity + metadata before retrying.

---

## 4. Phased Implementation Plan

### Phase O-1 — Read-First Studio Adapter, Lossless Graph IR, `@statelyai/graph` + XState v6 Analysis, Visual Explorer & Stack Impact Tracing ✅
Build the complete read-first Workbench end-to-end with offline sandbox + live AIS/Studio read support.

- [x] Scaffold `packages/rondo-orchestrator` (`@tamesystems/rondo-orchestrator` + `./core`) and wire workspace aliases, dependencies (`@statelyai/graph`, `xstate`), and `scripts/architecture.test.ts` purity boundaries.
- [x] Implement `udo-catalog.ts`: all 19 JDE Studio component mappings, lifecycle enums, security models, and normalized tree/list structures.
- [x] Implement `studio-client.ts`: allowlisted read-only `/jderest/studio` + `/jderest/discover` + `/jderest/v3/open-api-catalog3` adapter (`getStudioVersion`, `getAllSecurity`, `getActionSecurity`, `getCategories`, `getTreeList`, `getTreeListForSubType`, `getList`, `getSingle`, `readSingle`, `getDependencies`, `getE1LaunchUrl`) + native JAS Monitor URL builders.
- [x] Implement `graph-ir.ts`: lossless `OrchestrationDocument` parser & serializer (recursive Rule `trueActions`/`falseActions`, transformations, unknown-field preservation, `sourceFingerprint`), `diffOrchestrationDocuments`, and `lintOrchestrationDocument`.
- [x] Implement `stately-graph.ts`: `@statelyai/graph` + XState v6 (`createMachine`, `xstate/graph`) compiler & analyzer (cycle checks, topological sort, graph diffs, Mermaid flowchart/state exports, XState v6 JSON export, exhaustive path enumeration, unreachable-step detection).
- [x] Implement `impact.ts`: cross-`StackSpec` reverse impact & contract drift analyzer + local contract validator and step-by-step dry-run branch simulator.
- [x] Implement `sample-studio.ts`: rich vendor-neutral offline sandbox covering orchestrations, form/data requests, rules, connectors, notifications, and schedules.
- [x] Build Remix 3 `<FlowCanvas />` and `<OrchestratorStudio />` (`Catalog` | `Flow` | `Dependencies & Stack Impact` | `Contract & Dry-Run Tester` | `Diff, Lint & Source` | `Step Inspector`).
- [x] Integrate **Orchestrations** mode into `apps/studio` (with `?mode=orchestrator`, shared Direct AIS / Offline connection, live `StackSpec` catalog impact tracing, and 1-click **"Open Stack"** / **"Create Stack App"** handoffs).
- [x] Add comprehensive unit, lossless round-trip, `@statelyai/graph`/XState v6, and happy-dom UI tests + update `AGENTS.md`.

**Exit criteria:** `pnpm run verify`, `pnpm run stacks:build`, and `pnpm run player:build` pass with zero errors; users can explore all 19 UDO component families, inspect and locally edit orchestration graphs with lossless diffs, trace impact into `StackSpec`s, and run local contract dry-runs.

---

### Phase O-2 — Rich Local Authoring & Per-Component Codecs ✅
Expand local visual authoring across the core JDE Service Request component families without touching live JDE until validated.

- [x] Visual step palette & editors for **Form Requests** (`SREQ/FORM_REQUEST`), **Data Requests** (`SREQ/DATA_REQUEST`), **Rules** (`RULE`), **Custom Groovy Requests** (`SREQ/CUSTOM`), **Connectors** (`SREQ/CONNECTOR`), **Messages/Notifications** (`NTF`), and **Logic Extensions** (`LEX`) (`packages/rondo-orchestrator/src/component-codecs.ts` + `ComponentEditorPanel.tsx`).
- [x] Interactive input/output transformation mapper (step-to-step variable wiring, literal defaults, array iteration mappings, error handler targets, Rule branch step insertion, step move/delete, and orchestration input editing in `FlowCanvas.tsx`, `OrchestratorPanels.tsx`, and `draft-workspace.ts`).
- [x] Local draft workspace storage (`localStorage` persistence with bounded 50-step Undo/Redo history, snapshot comparison, and Git-friendly JSON review bundle export via `buildOrchestratorGitBundle`).
- [x] Live read-only schema assistants using `/datarequest/getTableOrView/{tableOrView}` and `/formrequest/getFormList|getVersionList|getFormSpecs` when connected to a JDE Studio server (with full offline sandbox schemas for `F41021`, `F4801`, `F0101`, `P4113`, `P31114`, `P01012`).
- [x] Automated round-trip corpus test suite (`packages/rondo-orchestrator/src/phase-o2-authoring.test.ts` + `OrchestratorStudio.test.tsx`) verifying zero dropped undocumented Oracle fields across all component families.

---

### Phase O-3 — Safe Online Studio Authoring, UDO Lifecycle & Same-Origin Gateway ✅
Enable guarded online authoring against a disposable JDE Development (`DV`) environment.

- [x] Same-origin application gateway middleware (`packages/rondo-packager/src/studio-gateway.ts` + `studioGatewayPlugin` in `@tamesystems/rondo-packager/vite`) keeping Studio cookies (`JSESSIONID`/`aisSessionCookie`), credentials, and connector secrets strictly server-side with body-free request-ID audit logging.
- [x] Guarded Studio UDO write operations (`reserve`, `unreserve`, `save`, `saveas`, `requestpublish`, `getnotes`/`updatenote`/`deletenote` in `packages/rondo-orchestrator/src/studio-write-client.ts`) gated behind:
  - Explicit DV/Sandbox environment allowlist (`isWriteAllowedEnvironment`, blocking `PY`/`PD` by default),
  - Live `getActionSecurity/{type}` verification,
  - Pre-save re-read & `sourceFingerprint` optimistic concurrency check (`StudioConflictError`),
  - Ambiguous-write reconciliation (`reconcileAmbiguousStudioWrite`) by OMW identity + fingerprint + lifecycle state before retrying.
- [x] UDO ZIP Import/Export bridge (`/importexport/export/{primaryOnly}`, `/importexport/uploadFile`, `/importexport/saveUploadedFile`) with dry-run overwrite preview (`previewUdoImportDiff` in `omw-handoff.ts`, blocking overwrites on `reserved`/`pendingApproval` UDOs).
- [x] Explicit OMW promotion handoff (`buildOmwPromotionChecklist` + `LifecycleModal.tsx` generating Markdown CNC/OMW approval checklists with dependency & Stack drift flags).
- [x] Unit, gateway, and happy-dom UI tests (`packages/rondo-orchestrator/src/phase-o3-lifecycle.test.ts`, `packages/rondo-packager/src/studio-gateway.test.ts`, `OrchestratorStudio.test.tsx`).

---

### Phase O-4 — Interactive Run Harness, Step Debugger, Narrative Explorer & Operational Monitoring ✅
Complete end-to-end exploration, testing, debugging, and operational observability.

- [x] Plain-English **Narrative Explorer** (`summarizeOrchestrationNarrative` + `searchAcrossStudioCatalog` in `packages/rondo-orchestrator/src/explorer.ts`) explaining any orchestration's risk profile, plain-language steps, and Stack blast radius, plus cross-19-family global UDO search and click-to-jump dependency exploration.
- [x] Explicit environment-scoped **Contract Test Suites & Golden Fixture Capture** (`generateDefaultTestSuite`, `runTestSuiteDryRun`, `runTestSuiteLive`, `buildSanitizedGoldenFixture` in `packages/rondo-orchestrator/src/test-suites.ts`) with JDE outcome classification (`classifyJdeOutcome`) and automated secret/host redaction.
- [x] Visual **Step-Through Debugger** (`createLocalDebugController` + DV-gated Oracle 9.2.26.2 `/jderest/studio/client/orchestrator/{nameOrOmwId}` `createLiveStudioDebugController` in `debugger-scheduler.ts`) with breakpoint toggles (`● BP`) and active-step highlighting (`Paused Here`) directly on `<FlowCanvas />` plus watch-variable inspection.
- [x] Operational **Scheduler & Job Health** dashboard (`fetchSchedulerJobHealth` + `createOfflineSchedulerJobs` + `OperationsAndDebugPanels.tsx`) powered by public `/jderest/v2/scheduler/*` alongside native JAS deep links to Orchestrator Monitor (`P980060X_W980060XB`), Stateful Orchestrations (`P980080_W980080A`), and Workflow Monitor (`P98860X_W98860XA`).
- [x] Verified by `packages/rondo-orchestrator/src/phase-o4-debug-ops.test.ts` and `OrchestratorStudio.test.tsx`.
