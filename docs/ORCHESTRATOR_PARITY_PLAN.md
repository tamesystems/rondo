# JDE Orchestrator Studio 9.2.26.2 Parity Plan

Wave-ordered execution plan to close every parity, wire-fidelity, execution-safety, and authoring gap uncovered by the read-only live audit against **EnterpriseOne Tools & Orchestrator Studio 9.2.26.2 (`JPS920`)**.

> **North Star:** Achieve **100% JDE Orchestrator Studio 9.2.26.2 capability & option parity** with **zero silent wire drift** and **fail-closed execution safety**, while **outperforming native Studio's UX** (first-class selectable Start/End nodes, persistent searchable inspectors, WireMapper paired with typed scope tables, unmistakable risk & outgoing wire-diff panels, cross-Stack impact).

## Status Legend

- `[ ]` Pending
- `[~]` In Progress
- `[x]` Done (annotated with commit SHA)

---

## Audit #7 — Consensus Architectural Rewrites (Opus 5.5 + Codex GPT-6.2 Sol)

Prioritized structural rewrites uncovered by the parallel multi-model step-back audit (after Wave OP0-A + initial OP0-B foundation) ahead of closing `OP0-B` and scaling into 14+ component editors in `OP1-A..OP2-B`. All UI/control designs follow Claude Fable 5.2's [Orchestrator Studio UX Spec](ORCHESTRATOR_UX_SPEC.md).

- [x] **Wave A7-1 (P0 — Blocks Closing OP0-B) — Ticket-Bound Live Execution Controller, Honest Save/Reconcile Evidence & Single Step-Kind Table**
  - [x] **Single Step-Kind Row Table (`packages/jde-orchestrator/src/graph-ir.ts`, `packages/rondo-orchestrator/src/{explorer,OrchestratorStudio}.*`):** Replace the 7 parallel step-type tables with one canonical row table `{ irType, wireType, subType?, aliases, componentId, insertable, requiresResolution }` — fixing the reproduced `Rule` / `Pause` + stray `FORM_REQUEST` `subType` parser/validator mismatch (`graph-ir.ts:292-319`). (`7dc9493`)
  - [x] **Ticket-Bound Live Execution Controller (`packages/rondo-orchestrator/src/{test-suites,OrchestratorStudio}.*`, `packages/jde-ais/src/discover.ts`, `apps/studio/app/stacks/App.tsx`):**
    - Replace optional permissive booleans in `ExecutionTargetBinding` (`test-suites.ts:52-233`), unused `hostOrigin`/`catalogHostOrigin`/`metadataStale`, and disconnected `resolveDiscoveredOrchestration` with one `admitLiveExecution(ports, request) → Blocked | LiveTicket` controller bound to `{ omwObjectName, invokeName, environment, hostOrigin, catalogOrigin, definitionFingerprint, riskHash, payloadHash, nonce }`.
    - Close the TOCTOU bypass in `executeConfirmedLiveAction` (`OrchestratorStudio.tsx:3180-3215`, which currently discards `decision` and invokes unconditionally) and re-check ticket authority at `beforeSend` handoff and between suite cases.
    - For name-only transports (`client.invoke(doc.name, ...)`), require positive evidence from the executing connection that `invokeName` uniquely routes to the reviewed `omwObjectName` (block live dispatch on duplicate-name ambiguity; preserve local simulation). Enforce exactly one `client.invoke` call site in `rondo-orchestrator` via `scripts/architecture.test.ts`.
    - Deduplicate golden-fixture export (`OrchestratorStudio.tsx:1038`, `App.tsx:2155`) and return an explicit export result instead of claiming success after a `void` callback.
  - [x] **Honest Studio Save & Ambiguous-Write Reconciliation (`packages/jde-orchestrator/src/studio-write.ts:297, 913`):** Reject empty HTTP 200 save replies without positive server acknowledgement and verify actual target mutation/payload match during ambiguous-write reconciliation (fixing reproduced false `"Saved … cleanly"` and unchanged-Schedule `committed` verdicts). (`7dc9493`)

- [x] **Wave A7-2 (P0/P1 — Before OP1-A WireMapper & Before Any OP1-B Editor) — Native-Tree Patch-Stack Wire Edit Model & Declarative `FamilySchema`**
  - [x] **Declarative `FamilySchema` + Dirty-Leaf Patch Serialization (`packages/jde-orchestrator/src/{wire-patch,family-schema,component-codecs,graph-ir}.ts`):**
    - Replaced the 4×-duplicated parse/baseline-reparse/ifChanged/shadow-flag pattern (18 `baseline = parse…` sites, 119 `*IfChanged` guards, `*_KEYS` sets, 15 `_jde*` flags — mechanically locked out in `scripts/architecture.test.ts`) with a single declarative `FamilySchema` across all 19 families (native JSON paths, value codecs incl. `{ jsonKey: 'lexDefinition' }` json-string container descent, aliases, open-domain enums `OpenDomainValue<K>` that never fabricate defaults, editor hints, and effect annotations).
    - Made `viewComponentDocument` / `parseComponentDocument` / `parseOrchestrationMetadata` pure read-only views and represented edits as explicit typed path patches (`WirePatch`: `set | clear | insert | move | delete`) applied directly to the immutable native snapshot (`applyWirePatches`, `patchWireRows`) — eliminating reproduced OP0 edit-drift bugs by construction: `LogicExtension` `normalizeLexTableOp('Insert')` case-insensitive + open-domain preservation, surgical native `lexDefinition.statements` delete/move/edit preserving native `type: 'tableIO'` with zero shadow keys, zero fabricated `'F0101'`/`'ZJDE0001'`/`'XJDE0001'` defaults, `FormRequest` alias preservation (`controlId`/`command`) & flat-vs-`forms[0]` merge, `Schedule` `cron`/`cronString` conflict resolution & clean clear, and `ORCH` `required: null`/`continueOnError: null`/absent `outputs`/synthetic `draft_step_*` wire leak elimination.
    - Renamed IR transformation fields to `{ source, target }` consistently across `graph-ir.ts`, `contract-sim.ts`, `OrchestratorPanels.tsx`, `WireMapper.tsx`, `wire-mapper.ts`, `ai-architect.ts`, `explorer.ts`, and `impact.ts`; computed outgoing diffs (`diffOrchestrationDocuments`, `diffComponentDocuments`) from `diffWireTrees` over exact serialized JSON trees (including arrays) and derived semantic summaries directly from them.
    - Gated unmodeled wire keys and all 26 unverified wire spellings from [ORCHESTRATOR_UX_SPEC.md §8](ORCHESTRATOR_UX_SPEC.md#L1202-L1234) (`UNVERIFIED_WIRE_SPELLINGS`, `isWirePathVerified`, `extractKeptAsSavedEntries`) and rendered read-only **Kept as saved** sections in `OrchestratorPanels.tsx` and `ComponentEditorPanel.tsx`.
    - Added fast-check single-leaf edit & zero-delta round-trip property tests across a 68-sample synthetic corpus covering all 19 families (`packages/jde-orchestrator/src/family-schema-patch.test.ts`) plus refreshed `@tamesystems/jde-orchestrator` API Extractor snapshots.

- [x] **Wave A7-3 (P1 — With/Right After A7-2, Before OP1-A Inspectors) — Family-Discriminated `WorkbenchDoc<F>` Session & Per-Scope Conflict-Aware Drafts**
  - [x] **Single Discriminated Open-Document Session (`packages/rondo-orchestrator/src/{workbench-doc,OrchestratorStudio,LifecycleModal,FlowCanvas,OrchestratorPanels,orch-git-sync}.*`):** Replaced the 4 synchronized copies of truth (`originalDoc`, `draftHistory.present.rawSnapshot`, `componentMetaData`, `componentDoc`) and non-ORCH `parseOrchestrationMetadata` load path (mechanically locked out in `scripts/architecture.test.ts`) with `WorkbenchDoc<F> = { family, server: { snapshot, fingerprint, lifecycle }, patches, cursor, undoStops, selection: CanvasSelection, conflict, baseFingerprint, revision }` (read-only families hold `readonly patches: readonly []`, `cursor: 0`; server identity & lifecycle stay strictly outside undo history; undo/redo, outgoing wire diffs, and family-aware Git bundles work uniformly across all 19 families; adopted Fable's `CanvasSelection` union `none | start | end | step` with selectable Start/Complete canvas nodes and wire-stable step selection reconciliation).
  - [x] **Per-Scope Patch Drafts & Ticket-Gated Async Replies (`packages/rondo-orchestrator/src/{draft-workspace,workbench-doc,core}.ts`):** Persisted `{ schemaVersion: 3, scope, baseFingerprint, patches, savedAt }` one key per scope (`e1.orchestrator.draft.v3::<scopeKey>`, ready for `CasKv`) with strict boundary validation (`parseStoredPatchDraft`, prototype-pollution rejection, scope-key binding), surfaced `hasBaselineConflict` explicitly in the Studio UI banner + Lifecycle modal with explicit `Keep edits on latest baseline` and `Reset draft to server` actions (never silently advancing `baseFingerprint` across Reserve/Unreserve/Publish), retired legacy unscoped `e1.orchestrator.localDrafts.v1` and monolithic `scopedDrafts.v2` from `draft-workspace.ts` / `core.ts`, and gated all async load/save/lifecycle/reconcile/notes/schema-peek/navigation/debugger replies with session+document+revision tickets.

- [x] **Wave A7-4 (P1 — After A7-2 Schema, Before OP1-D Live Debugger/Connector & Phase 4.1 Batch 1) — Single Typed Deployment Graph & Schema-Derived `effectsOf` (Tier-0 Pinned)** (`36cb7b2..cd32a3a`)
  - [x] **Single Schema-Derived Effect & Dependency Graph (`packages/rondo-orchestrator/src/{effects,explorer,OrchestratorStudio}.*`, `packages/jde-orchestrator/src/step-kinds.ts`):** Replaced the 3 disagreeing classifiers in `explorer.ts` (`LEX_WRITE_OPS_UPPER`, `LEX_WRITE_OPS`, `accessForStep`) and bare-OMW-ID shared cache mutations (`resolvedDependencyMeta`) with pure `effectsOf(family, view) → Effect[]` + `extractEffectTouchpoints` + `deploymentScopeKey` and schema-emitted typed edges (`step`, `rule-true`, `rule-false`, `while-loop`, `nested-orchestration`, `exception-process`, `lex-call`) resolved into one immutable generation-checked `DeploymentGraphSnapshot` keyed by `(connectionOrigin, environment, udoType, omwObjectName)`. (`36cb7b2`, `d489013`, `0f955b0`, `f982f79`, `d177fef`, `b6c61d7`)
  - [x] **Fail-Closed Fold & Tier-0 Promotion:** Enforced fail-closed `foldEffects` returning `read-only` ONLY when every reachable execution path has recognized read-only evidence (fixing malformed LEX `statements: {}`, Data Request `serviceRequestSteps: [null]`, and uninspected `exceptionProcess`/`errorHandler`); derived risk, footprint, touchpoints, dependency rail, and editor badges from the single graph; extracted pure `packages/jde-orchestrator/src/step-kinds.ts` and pinned both `jde-orchestrator:step-kinds` (34/34 killed) and `rondo-orchestrator:effects` (175/175 killed) in `docs/verifiability/tier0-manifest.json` + `ratchet-baseline.json` + `scripts/tier0-executable-purity.test.ts` with 0 survived / 0 crashed AST mutants. (`e16d9fe`, `cd32a3a`)

---

## Wave OP0-A — Discovery Identity, Lossless Wire Codecs, Step Discriminator & Safety Core (P0)

Goal: Stop unsafe live execution and silent authoring drift at the SDK and core domain layer (`@tamesystems/jde-ais`, `@tamesystems/jde-orchestrator`, `@tamesystems/rondo-orchestrator/core`).

- [x] **AIS Discovery Identity Preservation** (`packages/jde-ais/src/discover.ts`)
  - Preserve all 175 distinct `omwObjectName` identities instead of deduplicating/collapsing 8 colliding names into 167 entries.
  - Export `resolveDiscoveredOrchestration` returning explicit `found | not_found | ambiguous` when resolving by OMW ID or name (never silently choosing a target on duplicate name).
- [x] **Single Bidirectional Native Step Discriminator Table** (`packages/jde-orchestrator/src/graph-ir.ts`)
  - Map all 8 native 9.2.26.2 step `type` values (`ServiceRequest` + 8 `subType`s: `FORM_REQUEST`, `DATA_REQUEST`, `CONNECTOR`, `CUSTOM`, `REPORT`, `MESSAGE`, `WATCHLISTS`, `ATTACHMENTS`; `Rule` incl. `whileLoop`; `CrossReference`; `WhiteList`; `Orchestration`; `Notification`; `LogicExtension`; `Pause`).
  - Export `toNativeStepDiscriminator`, `fromNativeStepDiscriminator`, `isValidNativeWireStepType`; enforce in `serializeStep` and `lintOrchestrationDocument` so UI-only step kinds never leak onto wire.
- [x] **100% Lossless No-Op Round-Trip for ORCH** (`packages/jde-orchestrator/src/graph-ir.ts`)
  - Eliminate all 23 ORCH sample drift classes: preserve `omwObjectName` (no rewrite to `udoName`), numeric `stepId` (keep UI `id` off wire), explicit `false`/`0`/`""`, raw date type strings (`Date - MM/dd/yyyy`), separate `shortDesc` vs `description`, absent `outputs[]`, and absent Rule `trueActions`/`falseActions`.
  - Fix `serializeTransformation` to emit native `{ input: source, output: target, defaultValue? }` for both imported and newly added rows, preserving empty-string vs absent defaults and default-only rows without injecting `+input`.
  - Add `extractEffectiveOrchestrationOutputs` recovering native step `outputMappings.formOutputMappings[]`, `gridOutputMappings[]`, `ruleOutputMapping`, and root `inputsToOutputMappings`/`variablesToOutputMappings`/`systemValuesToOutputMappings`.
  - Upgrade `diffOrchestrationDocuments` to include canonical serialized JSON tree diffs.
- [x] **100% Lossless Native Family Component Codecs** (`packages/jde-orchestrator/src/component-codecs.ts`)
  - Eliminate all `codecDelta` and `emptyModelFields` across all 14 non-ORCH families (Form, Data, Rule, Connector, Custom, Message vs Notification, LogicExtension `lexDefinition`, Report, Attachment MO + BLOB CRUD, Watchlist, Schedule, CrossReference, WhiteList, Workflow/Widget/Connection).
  - Never splatter flat shadow keys onto native `rawSnapshot` on no-op; patch only real native nested paths on edit.
  - Export family-aware `parseStudioComponentMetadata` / `serializeStudioComponentMetadata` dispatcher.
- [x] **Write Client & Golden Trace Honesty** (`packages/jde-orchestrator/src/studio-write.ts`, `golden-trace.ts`)
  - Preserve `tokenProjectName` (OMW project) and selected `noteSequence` instead of hardcoding `0`/`55`/`''`.
  - Reject missing server copy/save IDs instead of fabricating phantom IDs.
  - Reject non-ORCH payloads contaminated with ORCH wrapper keys and ORCH payloads containing UI-only step kinds before POST.
  - Add explicit `provenance: 'recorded' | 'synthetic'` validation in `golden-trace.ts`.
- [x] **Fail-Closed Recursive Dependency-Graph Risk Classifier** (`packages/rondo-orchestrator/src/explorer.ts`)
  - Resolve full dependency graph (nested SREQs, Rule `trueActions`/`falseActions`, `While`, nested `ORCH`, `LEX` `lexDefinition` statements, BLOB `crudOp` INSERT/UPDATE/DELETE, MO write actions, Form, Report, Connector, Custom/BSFN, Message/Notification).
  - Fail closed (`requiresConfirmation: true`) on unknown, missing, stale, or cyclic references.
  - Acceptance proofs: synthetic sample 50 -> 51 (BLOB `INSERT`) classifies `mutates-jde` + confirmation required; synthetic sample 38 -> 8 (Connector in Rule `trueActions[]`) classifies `external-io` + confirmation required.
- [x] **Unified Live Execution Policy & Scoped Multi-Family Drafts** (`packages/rondo-orchestrator/src/test-suites.ts`, `draft-workspace.ts`)
  - Unify single-run & `Run Live Suite` guard: require verified deployed `omwObjectName` + environment + matching host/catalog identity + operator confirmation when `requiresConfirmation: true`.
  - Reject local-only `ruleOverrides` cases in live suite mode (never send duplicate live calls); halt immediately on uncertain/network-error outcome.
  - Scope drafts by `(serverOrigin, environment, user, componentId, omwObjectName)`; persist/restore non-ORCH component snapshots intact; preserve unsaved drafts across `Reserve`/`Unreserve`/`Publish`.

---

## Wave OP0-B — Wire P0 Studio UI, Family Document Union, Honest Capture & API Reports (P0)

Goal: Wire every OP0-A fix through the Studio workbench UI, host bindings, Git sync, and API Extractor contracts, and prove all P0 acceptance tests green. *(Closed across Waves A7-1, A7-2, and A7-3.)*

- [x] **Split Workbench Document Union by Family** (`packages/rondo-orchestrator/src/workbench-doc.ts`, `OrchestratorStudio.tsx`, `LifecycleModal.tsx`, `orch-git-sync.ts`)
  - Replaced 4-copy workbench state & non-ORCH `parseOrchestrationMetadata` load path with family-discriminated `WorkbenchDoc<F>` and native component Git/save/diff routing (**Wave A7-3**).
- [x] **Wire Native Step Creation, Branch Insertion, AI Blueprints & Transformation Editing** (`packages/rondo-orchestrator/src/OrchestratorStudio.tsx`, `FlowCanvas.tsx`, `WireMapper.tsx`, `OrchestratorPanels.tsx`, `ai-architect.ts`)
  - Canonical `STEP_KIND_TABLE` & `toNativeStepDiscriminator` wired across step creation, branch insertion, and AI blueprints (**Wave A7-1**), and IR `{ source, target }` unification completed (**Wave A7-2**).
- [x] **Unify Live Execution Guard & Deployed Target Binding in UI** (`packages/rondo-orchestrator/src/OrchestratorStudio.tsx`, `OperationsAndDebugPanels.tsx`, `apps/studio/app/stacks/App.tsx`)
  - Single ticket-bound `admitLiveExecution` / `executeLiveOrchestration` controller, closed TOCTOU bypass, and `resolveDiscoveredOrchestration` ambiguity guard (**Wave A7-1**).
- [x] **Fix False-Success Golden Fixture Capture & Lifecycle Draft Safety** (`packages/rondo-orchestrator/src/OrchestratorStudio.tsx`, `apps/studio/app/stacks/App.tsx`)
  - Explicit non-`void` golden export result (**Wave A7-1**), per-scope patch drafts, explicit UI baseline conflict surfacing, and retired unscoped legacy drafts (**Wave A7-3**).
- [x] **API Extractor & Full Verification Gate (OP0-A/OP0-B Baseline)**
  - Refreshed `pnpm run ecosystem:api:update` for `@tamesystems/jde-ais` and `@tamesystems/jde-orchestrator`, passing `pnpm run verify && pnpm run qualify`.

---

## Wave OP1-A — Complete Start, Step & End Inspectors + Native WireMapper (P1)

Goal: Full 9.2.26.2 orchestration contract parity with superior UX (first-class selectable Start/End nodes, persistent searchable inspectors, WireMapper paired with typed scope tables).

- [x] **Start Node Inspector (100% Native Options)** (`packages/rondo-orchestrator/src/start-inspector*.{ts,tsx}`, `start-files-vars.tsx`, `start-run-schedule.tsx`, `OrchestratorPanels.tsx`, `FlowCanvas.tsx`, `OrchestratorStudio.tsx` — per [ORCHESTRATOR_UX_SPEC.md](ORCHESTRATOR_UX_SPEC.md); landed in `989a0f7`, `258cc02`, `900ddbe`, `ee2c8df`, `b913dc4`, `6772b18`)
  - Adopt 400px/640px collapsible-section inspector dock, `CanvasSelection` union (`none | start | end | step`), `/` and layered `Escape` shortcuts, and **Kept as saved** read-only section (gating all 26 unverified wire spellings in §8 until fixture-confirmed).
  - Typed inputs with inline rename, `displayName`, `required`, `useBlankDefault`, `defaultValue`, key/order, nested `array[]` + default arrays, raw date format selector (`Date - MM/dd/yyyy`, etc.), and `View example request` / `Copy example`. *(Note: `nullDateAsString` belongs in End → Outputs per native Studio and UX spec.)*
  - Input Format mode toggle (`Generic` vs `JDE Standard`).
  - File Inputs (`fileInput`: `acceptingFiles`, `fileProcessing`, `arrayProcessing`, `arrayName`, `arrayContentType`, `fileInputsRequired`, `keepTempFiles`, `overwriteFile`, `fileList[]` with `fileNamePattern`, `contentType`, `variableName`, `required`).
  - Variables (read-only behind `Kept as saved` per `UNVERIFIED_WIRE_SPELLINGS['variables']`), System Values 11-row reference table, Step Values clickable output variable list.
  - Run Options (`stateful`, `statefulVersion`, `publicStatefulVersion`, `requireStepId`, monitoring switches `monitorOnStart`, `monitorAllEnvironments`, `monitorAllUsers`, `monitorEnvironments[]`, `monitorUsers[]`, with unverified `jobQueue`/`monitoringLevel` gated under `Kept as saved`).
  - Schedule link (`scheduleUDOName`, `scheduleName`, `Open schedule`, `Remove schedule`).
- [x] **End Node Inspector (100% Native Options)** (`packages/rondo-orchestrator/src/end-inspector*.{ts,tsx}`, `end-messages-section.tsx`, `end-extra-sections.tsx`, `OrchestratorPanels.tsx`; landed in `d3c488c`, `36119a2`, `18252a0`, `2f3a57b`)
  - Full End Outputs tree (`outputMappings.formOutputMappings[]`, `gridOutputMappings[]`, `ruleOutputMapping`, `inputsToOutputMappings`, `variablesToOutputMappings`, `systemValuesToOutputMappings`, `nullDateAsString`, confirmed grid options, `View`/`Copy example response`, `Missing source` + `Remove from outputs`, `fireAndForget` note) — recovering all 37 discovery outputs across the 13 nonempty sampled ORCHs without inventing mappings on the other 4.
  - Assertions section (read-only behind `Kept as saved` per `UNVERIFIED_WIRE_SPELLINGS['assertions']`).
  - Manipulate Outputs / Output script section (server runtime availability notice via `/jderest/v2/defaultconfig`, read-only per `UNVERIFIED_WIRE_SPELLINGS['outputScript']`).
  - Response Messages & telemetry switches (`includeStatus`, `includeTimestamp`, `includeExecutionTime`, `includeMessage`, `includeWarningMessage`, `includeErrorMessage`, `message`, `warningMessage`, `errorMessage`, grouped `Insert a value` picker).
  - File Outputs section (read-only behind `Kept as saved` per `UNVERIFIED_WIRE_SPELLINGS['fileOutput']`).
- [x] **Step Inspector, Full Insert Palette & Native WireMapper** (`packages/rondo-orchestrator/src/insert-palette.tsx`, `step-inspector.tsx`, `step-error-section.tsx`, `step-mappings-model.ts`, `step-mappings-section.tsx`, `wire-mapper-tables.tsx`, `WireMapper.tsx`, `OrchestratorPanels.tsx`, `packages/jde-orchestrator/src/{studio,graph-ir}.ts`; landed in `b085686`, `2c158d1`, `b6294e3`, `40f0f4b`, `81f8eed`, `39fbb49`, `8980854`, `96b378a`, `a723515`, `e33d1d7`)
  - Full 16-entry grouped searchable insert palette covering all 8 native types + 8 ServiceRequest subtypes + `While` loop (`whileLoop` + `whileLoopMaxIter` awareness) + `Pause` step (stateful warning + `Turn on Stateful`) + `UNBOUND_STEP` lint error + role-filtered OMW ID picker preserving all 175 IDs.
  - Native 9.2.26.2 Error Handling (`continueOnError`, `additionalErrorText`, `errorResponseVariable`, `exceptionProcess`, `exceptionProcessName`, `exceptionProcessType`, `exProcFireAndForget`, `excInputs[]`, step-scoped `Kept as saved`) — removed unverified `retryCount` and free-text fallback UDO controls from native ORCH step UI.
  - Step execution options (`iterateOver`, `fireAndForget`, `includeRawOutput`, `whileLoopMaxIter`, plus unverified keys preserved under `Kept as saved`).
  - Wired native `orchestrator/getInputs`, `orchestrator/getStepInputs`, and `orchestrator/getAvailableOutputs` into `OrchestratorStudio.tsx`, `step-mappings-section.tsx`, and native paired-table `WireMapper.tsx` (stale-reply guards, docked `>= 1360px` vs XL `ModalDialog` `< 1360px`, `@container (min-width: 720px)`, dashed `color.danger` missing-source wires, keyboard `Enter`/`Delete`/`Escape` + pointer drag wiring, synchronized highlights, `Map N matching names`, deleted `TRANSFORM_OPTIONS`).

---

## Wave OP1-B — Core Component Editors Parity (P1, Dependency Order Part 1)

Goal: Full native schema editing for the 8 core authoring families in `ComponentEditorPanel.tsx`, `LogicExtensionEditor.tsx`, and `GroovyCodeEditor.tsx`. Shared §6.1 5-band editor grammar and ticket-checked `onPatchWire` plumbing landed in `packages/rondo-orchestrator/src/component-editor-primitives.tsx`, `ComponentEditorPanel.tsx`, and `OrchestratorStudio.tsx` (`d4ed88e`).

- [x] **Form Request Editor** (`packages/rondo-orchestrator/src/form-request-model.ts`, `form-request-detail.tsx`, `form-request-editor.tsx`, `ComponentEditorPanel.tsx`; landed in `a31703d`, `560149c`, `9b87156`, `196e4d7`) — Multi-form `serviceRequestSteps[]` sequence (recovering 10 actions across 3 forms in sample 12), `FamilySchema`-resolved flat/nested paths, `appOID`/`version`/`formTitle`, `formActions[]` (`action` read-only per `UNVERIFIED_WIRE_SPELLINGS`, `controlID`, `defaultValue` string & `{literalValue, value}`, `input`, `mappedTo`, `title`, `type`, `value`), `formInterconnects[]`, 3rd-pane Form controls lookup, `FormRecorderPanel` support, and execution flags (`appStack`, `bypassER`, `returnFromAllForms`, `allowCache`, `cacheTime`, `bypassFormServiceEREvent`, `enableAsyncEvents`, `excludeSummaryRow`, `forceUpdate`, `maxPageSize`, `pageSize`, `outputType`, `queryObjectName`, `repeatingForm`, `stopOnWarning`, `turboMode`).
- [x] **Data Request Editor** (`packages/rondo-orchestrator/src/data-request-model.ts`, `data-request-detail.tsx`, `data-request-editor.tsx`, `ComponentEditorPanel.tsx`, `packages/jde-orchestrator/src/index.ts`; landed in `346ef8a`, `d9e80f2`, `f2132a5`, `decadaa`, `80c3b88`) — `FamilySchema`-resolved `serviceRequestSteps[].dataRequest` & flat/aliased (`tableName`) paths (`targetName`, `targetType`, `dataServiceType`, `returnControlIDs`, `query.complexQuery[].query.{condition[], matchType}`, `aggregation.aggregations[]`, `dataSetVariableName`, `countVariableName`, `findOnEntry`, `maxPageSize`), searchable column master list, guarded 10-row preview, and read-only gating on unverified spellings.
- [x] **Rule Editor** (`packages/rondo-orchestrator/src/rule-editor-model.ts`, `rule-editor.tsx`, `ComponentEditorPanel.tsx`; landed in `1d6666a`, `c0dfe10`, `6148cc8`) — Native `conditions[].{operator, type, value1: {value}, value2: {literalValue, type, value}}` (`operator`/`type` read-only per `UNVERIFIED_WIRE_SPELLINGS`), `matchType`, custom script mode (`groovyMethod`, `scriptLanguage`, `attributesToSet[]`, shared runtime warning banner), destructive mode-switch confirmation, and zero flat `left`/`right` or `scriptBody` shadow writes.
- [x] **Connector Editor** (`packages/rondo-orchestrator/src/connector-editor-model.ts`, `connector-rest-sections.tsx`, `connector-editor.tsx`, `ComponentEditorPanel.tsx`; landed in `ca444c7`, `09b4c06`, `c33c56d`, `3997b23`) — Multi-mode `FamilySchema`-resolved `connectorRequest`: Local/Remote ORCH & NTFN (OMW ID, soft-coding, env/connection policy, input/output mapping, fire-and-forget, threads), REST / OpenAPI / Local AIS (definition, operation, path/params/headers with `Hidden by the server` masked secret protection, typed/file/multipart body, output extraction, status/headers, scripting), FTP/SFTP transfer, and Database (fail-closed read preview vs mutating warning separation).
- [x] **Custom Request Editor** (`packages/rondo-orchestrator/src/custom-request-model.ts`, `custom-request-editor.tsx`, `ComponentEditorPanel.tsx`; landed in `f545362`, `9906518`, `3997b23`) — Groovy/JRuby/Jython script (`groovyMethod`, `scriptLanguage`, `attributesToSet[]`, `outputs[]`, `csvHasHeaders`) AND Business Function (`objectName`, `functionName`, `dataStructureName`, `bsfnInputs[]`, `bsfnReturnControls[]`, failed-lookup warning preserving saved rows), with `/jderest/v2/defaultconfig` server scripting-runtime availability banner and destructive mode-switch confirmation.
- [x] **Message vs Notification Editors (Separated)** (`packages/rondo-orchestrator/src/message-notification-model.ts`, `message-editor.tsx`, `notification-editor.tsx`, `ComponentEditorPanel.tsx`; landed in `99ffdaf`, `35ec068`, `386b041`, `3997b23`) — Dedicated `Message` (`messageRequest.messageDetails.send_message_ext`: read-only recipients `to`/`cc`/`bcc`, content modes, links, attachments) and dedicated `Notification` (root `messageSubject`, `messageBody`, `oncePerSubscriber`, `allowSubscriberOverrides`, `watchlistUDOName`, `scheduleUDOName` with info banner, `shortcut`, `ddTemplate`, `attachments`, verified monitoring flags while keeping `monitoringLevel` read-only); retired shared `renderNotificationEditor`.
- [x] **Logic Extension Editor** (`packages/rondo-orchestrator/src/lex-editor-model.ts`, `lex-tabs-views.tsx`, `lex-outline-detail.tsx`, `LogicExtensionEditor.tsx`, `ComponentEditorPanel.tsx`; landed in `1328e48`, `fc27c76`, `8971dd6`, `a53af5d`) — Full decode/re-encode of `lexDefinition` JSON (`structure[]`, `variables[]`, `statements[]` recovering all 6 top-level statements in sample 23 + unsupported-statement read-only preservation, `testSuite[]`, `isValid`, `specVersion`, hidden codec-owned ID counters), 4-tab bar, 14-type searchable statement palette, Master/Detail outline, and preserved E1/E2/E4/E5/E6/E9 declarative drag, move-refusal notice, and `Simulate Locally`.

---

## Wave OP1-C — Remaining Component Editors (P1, Dependency Order Part 2)

Goal: Dedicated editors for the remaining 6 P1 families. Promoted all 6 families to `EditableComponentFamily` / `EditableComponentCodecDocument` in `packages/rondo-orchestrator/src/workbench-doc.ts` and wired into `packages/rondo-orchestrator/src/ComponentEditorPanel.tsx` (`cd4660c`).

- [x] **Report (UBE) Editor** (`packages/rondo-orchestrator/src/report-editor-model.ts`, `report-editor.tsx`, `ComponentEditorPanel.tsx`; landed in `095f555`, `93d3106`, `cd4660c`) — `FamilySchema`-resolved `launchUBERequest` & flat/aliased paths, `Run a report` / `Download an existing report` modes with confirmation modal, `Report`/`Version` `LookupField` with `getApplicationVersions` + failed-lookup graceful fallback, `allowVars` value picker, `fireAndForget`, step-level `downloadImmediately`, `riValues[]`, `printOptions`, `jdeLog`/`jdeDebugLog`/`reportLoggingLevel`, `biReportLanguages[]`, and `More options` (`overrideJobQueue`, `jobQueue`, `keepTempFiles`, `overwriteFile`).
- [x] **Attachments Editor** (`packages/rondo-orchestrator/src/attachment-editor-model.ts`, `attachment-editor.tsx`, `ComponentEditorPanel.tsx`; landed in `6dcc37b`, `b084838`, `cd4660c`) — Both Media Object (`Attachments on a record`, §8 `gtStructureName`/`moKeys`/`action` gated read-only under `Kept as saved`, verified `appendOnNewLine`/`htmlText`/`richText`/`keepTempFiles`/`overwriteFile` switches) and BLOB Table CRUD (`File stored in a table`, `blobTable`, `blobTableDetails.{tableName, targetType, blobColumnAlias, crudOp, fileName, removeFile, statusVariable, numRowsChangedVariable, blobTableFields[]}`, faithfully recovering `crudOp: 'INSERT'` in sample 51 with `StatusBadge tone="warning" icon="alert" label="Changes JD Edwards data"` in 1:1 agreement with `effects.ts`).
- [x] **Watchlist Request Editor** (`packages/rondo-orchestrator/src/watchlist-schedule-model.ts`, `watchlist-schedule-editors.tsx`, `ComponentEditorPanel.tsx`; landed in `c09faba`, `2885868`, `cd4660c`) — `FamilySchema`-resolved `watchlistRequest` UDO picker with exact empty-state environment copy, `forceUpdate`, and `Values to keep` checkbox + variable name row list.
- [x] **Schedule Editor** (`packages/rondo-orchestrator/src/watchlist-schedule-model.ts`, `watchlist-schedule-editors.tsx`, `ComponentEditorPanel.tsx`; landed in `c09faba`, `2885868`, `cd4660c`) — `Every…` (`interval`, §8 read-only `intervalType` under `Kept as saved`, codec-computed read-only `intervalMinutes`) and `Cron expression` (`cronString`/`cron` with `clearAliasesOnWrite`, `font.mono`, 5/6-field hint, plain-English readback or parse error) modes with always-visible §3.7 info `Banner`.
- [x] **Cross Reference Editor** (`packages/rondo-orchestrator/src/xref-whitelist-model.ts`, `xref-whitelist-editors.tsx`, `ComponentEditorPanel.tsx`; landed in `6291793`, `77f21bc`, `cd4660c`) — `objectType`, `outbound` (`Into JD Edwards` / `Out of JD Edwards`), `thirdPartyAppId` (`Fixed` / `From a value`), side-by-side ordered `Keys to look up` (`inputKeys[]`) and `Keys returned` (`outputKeys[]`) preserving opaque non-string slots, and external EnterpriseOne `ActionLink`.
- [x] **White List Editor** (`packages/rondo-orchestrator/src/xref-whitelist-model.ts`, `xref-whitelist-editors.tsx`, `ComponentEditorPanel.tsx`; landed in `6291793`, `77f21bc`, `cd4660c`) — `objectType`, ordered `Keys to check` (`inputKeys[]` / aliased `entries[]` via `FamilySchema` preserving opaque non-string slots), section hint, and external EnterpriseOne `ActionLink`.

---

## Wave OP1-D — Lifecycle, Permissions, ZIP Import/Export, Live Scheduler & Debugger (P1)

Goal: Operational parity with native Studio Tools menu and safe lifecycle management.

- [x] **Lifecycle & Permissions Matrix** (`144ecbc`, `75e879c`, `ef6e8bc`) — Handle empty, denied, inactive, shared, personal, reserved, pending, and conflict states; preserve all 175 IDs in authoring pickers; support OMW project (`tokenProjectName`) & full notes list/sequence; verify per-user action security (`udo/getActionSecurity`) and confirmed Studio environments.
- [x] **Native ZIP Import / Export** (`9a7bdca`, `ce63759`, `aa3bfdf`) — Distinguish native Studio ZIP import/export (`import.js` protocol, Export by Category + Include Dependencies) from Git review bundles and route guarded two-phase imports through the durable Studio write gateway.
- [x] **Live Scheduler & Service/Job Views** (`05ea4d6`, `cbef78b`) — Wire `scheduler/getSchedulerData` showing live status, service list, and autostart columns; distinguish live server state from offline sample state.
- [x] **Live Environment Compare & Capability-Aware Tools Launcher** (`bdad566`, `50b5f4d`) — Two explicit connection endpoints for Environment Compare; native Tools menu launcher destinations with SSO-safe origin/OID handling.
- [x] **Debugger Protocol Alignment** (`9a7bdca`, `4bbdd21`, `6869399`) — Align interactive debugger stepping, breakpoints, and variable inspection with native Studio endpoints, single-use reviewed execution tickets, and durable gateway dispatch.

---

## Wave OP2-A — Remaining Families: Workflow, Widget & Connections (P2)

- [x] **Workflow Editor** (`cbd3311`, `5d4ec40`, `80a09b9`, `726e028`) — Active/inactive workflow tree, dedicated `/workflow/create` / `/workflow/activate` / `/workflow/deactivate` routes through the durable Studio write gateway & confirmed-environment policy, task property variants, graph alignment, and `Kept as saved` preservation.
- [x] **Widget Editor** (`5545d76`, `0eda0fc`, `726e028`) — `FamilySchema`-resolved widget definition, data source binding, honest read-only preview (`Sample data` badge offline/unconfirmed), and fail-closed JET capability check before advertising JET support.
- [x] **Connections Manager** (`9aba788`, `da95886`, `726e028`) — Role, environment, endpoint (`endpoint`/`uri`), ownership, and Policy/OAuth/Proxy/Provider tabs while strictly preserving masked server secrets as opaque references (`Hidden by the server`) and failing closed on PY/PD or unconfirmed environments.

---

## Wave A9 — Audit #9 P0 Safety, Gateway, Secret & Schema Hardening (Blocks OP2-B / Release)

Consensus P0 findings from dual-model Architectural Rewrite Audit #9 (Codex GPT-6.2 Sol + Claude Opus 5.5) covering `0c24927..15e164f`:

- [x] **A9-1: Studio Gateway Route Parity, Debugger Execute Class & Binary ZIP Preservation** (`08bd670`, `f17139a`) — Drive `packages/rondo-packager/src/studio-gateway.ts` from canonical route lists exported by `@tamesystems/jde-orchestrator` (pinned by `scripts/architecture.test.ts`); move `/jderest/studio/client/orchestrator/` out of `READ` into write/execute requiring `writesAllowed` + confirmed environment + zero `444` auto-replay; allowlist `/workflow/create`, `/activate`, `/deactivate`; forward binary ZIP export bytes without `.text()` UTF-8 corruption; wire confirmed `studioDebugSession` in `App.tsx` and fix no-op `assertStudioSession` in `debugger-scheduler.ts`.
- [x] **A9-2: Persistent CAS Journal & Per-Object-Type ZIP Import Authority** (`e68ca92`, `f99d3cb`, `1c62569`) — Require persistent CAS `journalStore` (never ephemeral in-memory `Map`) for live ZIP, workflow, and debugger intents with reconciliation and one canonical `studioScopeKey()` helper; enforce `assertActionAuthority` inside `studio-write.ts` (`stageImportFile`/`commitStagedImport`) per object type in the archive.
- [x] **A9-3: Workflow Saved-Identity Binding, TOCTOU Guard & Honest Receipts** (`f14221c`) — Make workflow `status` read-only in `family-schema.ts`, bind activate/deactivate to `doc.server` + `sourceFingerprint`, refuse actions on dirty drafts, re-verify admission at `beforeSend`, and require target/state confirmation or verified readback instead of accepting bare `{ success: true }`.
- [x] **A9-4: Connection Secret Isolation, `FamilySchema` Authority & Attachment/Risk Integrity** (`e7cfae5`, `909f299`) — Keep connection secret replacements out of `WirePatch`, `localStorage` drafts, and Git bundles; move `isMaskedServerSecret` to `@tamesystems/jde-orchestrator` and block Save As/export of objects with unreplaced masked or pending plaintext secrets; declare all ~20 edited connection fields in `family-schema.ts` with `effect: 'external'` and enforce `isWirePathEditable` on patch commits; add `schedule`/`widget` dependency edges and flat `blobCrudOp` handling in `effects.ts`; block Attachment mode switches that would discard opaque/gated fields.
- [x] **A9-5: Unified Studio Write Authority, Env-Compare Honesty & Regression Mutants** (`4403c2e`) — Unify the 4 disagreeing environment write-authority checks into one `resolveStudioWriteAuthority()` helper; preserve requested vs. server-confirmed environment in `env-compare.ts`; add regression mutants in `scripts/mutants.ts` and M3/M8 evidence entries in `docs/verifiability/guarantee-evidence.json`.

---

## Wave OP2-B — Large-Graph UX, Keyboard Access & Visual Hill-Climb (P2)

- [x] **Large-Graph Performance & Navigation** (`c849724`, `75c3c1d`, `773626b`, `0a3f6d5`, `a0f294e`) — Smooth rendering & `"Find a step"` search/jump on 15+ step branched graphs (including 17-step `ORCH_50_ComplexFulfillment` sample `ORCH_260101050`), per-step `StepInputsCache` populating `{n} unmapped` badges on unselected canvas cards (§2.3), simplified single-border node cards with non-clipping pills & `+N` folding, hover/selection-reveal `"Open component"`, keyboard-only navigation & zoom (`-`/`=`/`0`), and `<900px` scrimmed `DetailDrawer` catalog/inspector overlays with focus restoration.
- [x] **Outgoing Wire-Diff, Audit #9 P1 Cleanup & Fable 5.2 Visual Hill-Climb** (`22e7278`, `7aa1853`, `89fa3f6`, `4631f45`, `282e380`, `ed7fb67`, `cc8a5f7`, `ac2b962`, `c442c75`, `7bbd015`, `2d5f242`, `964995b`, `3eed19f`, `ee5857d`) — Audit #9 P1 monolith cleanup (explicit typed editor tables, `editor-wire-kit.ts`, exhaustive 17-kind `EDITOR_REGISTRY` with zero `switch` statements, invented `'55'`/`'shared'` defaults removed, `live-dispatch.ts` + `xstate/fsm` debug lifecycle extracted from `OrchestratorStudio.tsx`); persistent `OutgoingWireDiffDrawer` with secret redaction and plain human path labels; single-scroller layout clearing the 1000px `>= 320px` wide-dock canvas floor; WireMapper/Inspector/LifecycleModal/Ops/Copy polish; 48-scene screenshot expansion (`scripts/shots.ts`); and Claude Fable 5.2 visual hill-climb (Pass 1: `4 P0, 9 P1` → Pass 2: `0 P0, 3 P1` → `op2-b5e` `ee5857d` resolved all 3 remaining P1s across 48 recaptured scenes, 0 waivers).
  - *Resolved Wave OP2-B / Fable 5.2 checklist (all completed above):*
    - Reduced Flow chrome depth, removed outer/canvas/inspector/wire-modal/outputs nested vertical scrollbars, and reclaimed the 1000px ~4px gutter deficit (~342px wide-dock canvas >= 320px floor).
    - Migrated `<900px` (640px) catalog and inspector overlays to scrimmed `DetailDrawer` with tap-outside/Escape dismissal and focus trap.
    - Simplified `FlowCanvas` node cards (single selection border, compact branch chips, hover/selection `"Open component"`, non-clipping badges with `+N` folding, plain `"Runs <handler> on failure"` copy).
    - `LifecycleModal`: lifecycle-state-aware buttons, default-collapsed Notes disclosure, and plain primary labels (`Lifecycle and publishing`, `Project`, `Request publication`, `Note to approver`, `Promotion checklist`, `Approval readiness`, `Ready for approval`, `Reserve`, `Save as a copy`).
    - Ops tab: disabled `Pause` on errored jobs with visible `"Fix the error before pausing"` reason, distinct P95 latency metric styling, and unified plain HTTP error summaries with expandable raw text.
    - Studio & WireMapper polish: plain `"Open wire view"` button, `"Map inputs"` + step-name subtitle XL modal, matched 32px lane headers, responsive `<560px`/`<1100px` column priority with sticky-right `Status` column, `<680px` per-row source picker & sticky armed banner, `Kept as saved` standard disclosure (§1.8) + full preserved wire details in Diff & Source, `"Identity"` + `"Your permissions"` caption, non-Text contract input hints, system-code tooltips on `Sys` facets, plain `"Reads data"` chip, `"1 local change"` / plain Impact counts, and bound-form offline empty state.
    - *(Design notes preserved: §8 unverified wire spellings stay parked in `UNVERIFIED_WIRE_SPELLINGS` until fixture-confirmed; canvas `+` insert buttons stay active on `shared` orchestrations per `late-save.test.tsx`.)*
  - *Remaining non-blocking Fable 5.2 Pass 2 `forLater` (P2 polish backlog):*
    - Measure `FlowCanvas` card height per layout width (or top-align card content) to trim empty vertical bands on full-width cards; align Start/End terminal pill folding with §2.3 5-pill cap and surface `Files required` / `{n} variables` pills.
    - Tighten docked 1440px `Available values` left lane width by ~4px so `Missing source` never touches the wire dot; update `OutgoingWireDiffDrawer` `"Continue to Lifecycle & Save"` button to `"Continue to Lifecycle and publishing"` and swap native `<details>` triangle for standard chevron disclosure.
    - Polish remaining sentence-case badges (`Read-Only`, `Unverified Risk`, `Writes Permitted (JDV920)`, `Request Publication`, `Scheduled Orchestration Jobs`, `Offline Sandbox`), lifecycle helper prompt copy, Ops `642ms` vs `520 ms` spacing & single-line timestamps, live-mode Pause hint, mobile Catalog drawer duplicate heading, LEX 35px chevron-to-line-number gap, and unselected step-input failure screenshot scene.

---

## Audit Reference Artifacts

- UX & Control Specification (OP1-A..OP1-C): [`docs/ORCHESTRATOR_UX_SPEC.md`](ORCHESTRATOR_UX_SPEC.md)
- Engineering & Agent Craft Guardrails: [`docs/COMMANDMENTS.md`](COMMANDMENTS.md)
- Full Audit Report & Acceptance Tests: `REPORT.md` (in audit scratch bundle)
- Live Wire-Schema Inventory (15 families, 68 samples): `SHAPES.md`
- Native Studio Client & Endpoint Index: `CLIENT-INDEX.md`
- 54-Object No-Op Round-Trip Diffs: `roundtrip.json`
- Live Replay Observations & Linkages: `observations.json`
- 53 Masked Comparison Screenshots (`01-home.png` – `53-nested.png`)
