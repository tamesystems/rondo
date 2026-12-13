# Rondo Roadmap

Single source of truth for **Rondo (`e1-pages`)** — the standalone, vendor-neutral, HyperCard-style **JD Edwards EnterpriseOne App Builder & Orchestrator Workbench**.

Rondo lets Business Analysts and engineers author a single schema-validated `StackSpec` (v1.2) on top of JD Edwards Orchestrations and AIS v2/v3 services, then ship it to three first-class operational surfaces — **EnterpriseOne Classic Pages (`e1`)**, **Rugged Warehouse Handhelds (`android` / `ios`)**, and **Plant-Floor HMIs (`ignition`)** — alongside an integrated **Orchestrator Studio Workbench**.

> **Companion docs:** [`ARCHITECTURE.md`](./ARCHITECTURE.md) · [`DESIGN.md`](./DESIGN.md) · [`TESTING.md`](./TESTING.md) · [`BA_WORKFLOWS.md`](./BA_WORKFLOWS.md) · [`JDE_CLASSIC_PAGES.md`](./JDE_CLASSIC_PAGES.md) · [`JDE_HOST_SURFACE.md`](./JDE_HOST_SURFACE.md) · [`JDE_ORCHESTRATOR_STUDIO_SURFACE.md`](./JDE_ORCHESTRATOR_STUDIO_SURFACE.md) · [`ANDROID_BUILD_AND_DEVICE_GUIDE.md`](./ANDROID_BUILD_AND_DEVICE_GUIDE.md) · [`IGNITION_SETUP.md`](./IGNITION_SETUP.md)

---

## 1. Vision & The 5-Level Gentle Slope

Even through JD Edwards EnterpriseOne **Release 25 / 26** (Tools 9.2.9 / 9.2.26, Premier Support through at least 2037), Oracle's customization surface leaves a wide gap between simple native Widgets/Form Extensions and multi-quarter custom frontend or bolt-on vendor projects. Three technical foundations close that gap cleanly:

1. **Catalog-constrained Declarative UI (`StackSpec`):** Authors and AI co-pilots emit schema-validated JSON specs (`remix/data-schema`) over a closed catalog of Kento-compiled Oracle JET Redwood primitives (`@tamesystems/rondo-ui` and `@tamesystems/rondo-ui-native`) — never arbitrary HTML/JS.
2. **Two-Tier Strict-CSP Logic:**
   - **Tier 1 (Universal across Web, Android/iOS Mode A, & Ignition):** Zero-dependency structured JSON bindings (`$state`, `$item`, `$user`, `$tag`, `$tagQuality`), predicates (`eq`, `ne`, `in`, `gt`, `lt`, `empty`, `and`, `or`, `not`, `tagGood`), declarative barcode/GS1-128 rules, and `xstate/fsm` lifecycles. 100% Google Play DCE compliant and strict-CSP safe.
   - **Tier 2 ("Modern HyperTalk", Level 4):** Confined, resumable pure-JS bytecode VM (`anomalyco/psychoscript`) with zero ambient I/O, zero `.wasm` / `eval`, and `toBytes()`/`fromBytes()` suspend/resume across iframe unmounts. Supported on E1 Classic Pages (Chrome/Edge ≥ 140), Ignition Perspective, and Mode B/MDM mobile builds (disallowed OTA in Play-distributed Mode A APKs).
3. **Discovery-optional JDE Integration:** Works with explicit bindings, sanitized fixtures, or live `/discover.ais` (`/jderest/discover`) + `/jderest/v2/*` servlets without requiring external middleware servers.

### The 5-Level Gentle Slope

| Level | Persona | Capability |
|---|---|---|
| **1. Browse / Run** | Operations / Floor User | Runs published Stacks in EnterpriseOne Classic Pages, Zebra/Honeywell handhelds, or Ignition Perspective HMIs with Oracle JET Redwood UX and WCAG 2.2 AA contrast. |
| **2. Remix** | Power User / BA | Adjusts labels, columns, default filters, and instructions live against fixtures or JDV920. |
| **3. Compose** | Business Analyst | Picks JDE Orchestrations / DataBrowse / Form Services, generates starter cards, and refines visually with live desktop/handheld/HMI preview and grounded AI Co-Pilot patches. |
| **4. Script & Flow** | Technical BA / Citizen Dev | Adds computed fields, validation, confined Psychoscript handlers, and declarative `xstate/fsm` workflows. |
| **5. Graduate / Freeze** | Engineering / CNC | One-click **Mode B Bake** (immutable Classic Page `.zip`, Android/iOS Expo project, or Ignition Perspective `.zip`) or **Level 5 Eject** into a standalone Git-owned Remix 3, Expo, or Ignition 8.3 project. |

---

## 2. Multi-Target Architecture & Capability Parity

### Runtime Surfaces

| Surface | Target ID | Host & Transport | UI & Durability Runtime |
|---|---|---|---|
| **Back-Office ERP** | `e1` | JAS iframe (`top.AISProxy` / `top.getUserInfo`) | Remix 3 (`@tamesystems/rondo-ui`) · Web Locks + `sessionStorage` recovery ledger |
| **Warehouse Mobile** | `android`, `ios` | Direct AIS REST (`/jderest/*`, `/tokenrequest` & OIDC PKCE) | Expo SDK 58 / RN 0.88 (`@tamesystems/rondo-ui-native`) · `expo-sqlite` (`WAL`+`FULL`) + `expo-secure-store` |
| **Plant-Floor HMI / MES** | `ignition` | Ignition 8.3 Gateway SDK `.modl` (`RouteGroup` `/data/e1-stacks/*` → AIS REST) + OPC-UA Tag Bridge | Thin ~60-line React mount shell (`@tamesystems/rondo-ignition-web`) hosting Remix 3 `<StackRenderer viewport="hmi">` unchanged · Gateway SQLite (`WAL`+`FULL`) + station mutex leases |
| **Orchestrator Workbench** | Studio (`?mode=orchestrator`) | Read-first `/jderest/studio` + `/jderest/discover` + guarded DV write gateway | Remix 3 `<OrchestratorStudio>` + `<FlowCanvas>` (D2 Declarative Dragging, `@statelyai/graph` + XState v6 analysis, cross-`StackSpec` impact tracing) |

### Capability Parity Matrix

| Capability | `e1` Classic Page | `android` / `ios` Handheld | `ignition` Perspective (`.modl`) |
|---|---|---|---|
| Orchestrations (`invoke`, files) | `top.AISProxy.callOrchestration` | `/jderest/orchestrator/<name>` + multipart | Gateway `RouteGroup` → AIS REST (no browser CORS) |
| DataBrowse, `F0005` UDCs, Jargon, Watchlists, Widgets, Form Service | `/jde/*.ais` | `/jderest/v2/*` | Gateway `RouteGroup` → `/jderest/v2/*` |
| Binary Media Objects (`F00165`) | `/jde/file/*` | `/jderest/v2/file/*` + compressed camera | Gateway proxy → `/jderest/v2/file/*` |
| Durable Checkpoints & Locks | Web Locks + `sessionStorage` | In-process mutex + `expo-sqlite` | Gateway mutex + Gateway SQLite (`WAL`+`FULL`) |
| Barcode / Hardware I/O | Manual / USB wedge | Keyboard-wedge, Zebra DataWedge, Honeywell Intent, camera, ZPL TCP/BT | USB/BT wedge + **PLC / OPC-UA tags (`$tag`, `writeTag`)** |
| JAS Shell Launchers (`openE1App`, `openE1Ube`, `openFastPath`, `cafeOneParams`) | Native `window.top` | Blocked/warned by lint | Blocked/warned by lint (`IGNITION_UNSUPPORTED_E1_ACTION`) |
| Level 4 `Psychoscript` | Full (Chrome/Edge ≥ 140) | Mode B / MDM only | Full (runs inside Perspective browser) |

### Deployment Modes

| Mode | Classic Page (`e1`) | Handheld (`android` / `ios`) | Ignition (`ignition`) |
|---|---|---|---|
| **Mode A (Single Player)** | `apps/player` deployed once; loads role-scoped `F55STACKS` + MO catalog | `apps/player-android` MDM/Managed Play APK filtered by target & rollout ring | `E1Stacks-<ver>.modl` (`e1.stacks.player` in `catalog` mode + Launcher `.zip`) |
| **Mode B (Baked Artifact)** | `pnpm stack:bake <stack>` → Oracle upload-ready `.zip` (embeds `stack.js` to satisfy `E1PageContentExtensionList`) | `pnpm stack:bake <stack> --target=android\|ios` → standalone Expo/Gradle/EAS project | `pnpm stack:bake <stack> --target=ignition` → importable Ignition 8.3 Project `.zip` |
| **Level 5 (Eject to Code)** | `pnpm stack:eject <stack> <slug>` → standalone Remix 3 app | `pnpm stack:eject <stack> <slug> --target=android\|ios` → standalone Expo app | `pnpm stack:eject <stack> <slug> --target=ignition` → Git-ready `projects/<slug>/` |

### Ignition 8.3 Gateway Auth Model
1. **Shared OIDC SSO Passthrough (Recommended):** Perspective session OIDC access token passed to AIS as `Authorization: Bearer` — per-operator JDE UDO security, zero credentials in browser storage.
2. **Per-Session Kiosk `/tokenrequest`:** Operator signs in (or taps badge); AIS token lives strictly in Gateway RAM (`AisSessionVault`). HTTP `444` triggers inline re-auth without unmounting `StackSession`.
3. **Gateway Service Account (Controlled Fallback):** Resolves credentials via Ignition 8.3 Secrets Management (`SecretProvider`); injects operator identity as audit metadata and warns that UDO authority runs under the service account.

---

## 3. Non-Negotiable Safety Invariants

### Shared JDE Domain Invariants (All Targets)
1. **Uncertain writes never auto-replay:** Timeouts, dropped sockets, unreadable/oversized bodies, HTTP 5xx, JDE `WARNING` / Continue-on-Error replies, or mid-flight crash/frame-loss settle to `unknown` (`Unconfirmed`) and lock behind `GuardedReconcileNotice`.
2. **Checkpoint before dispatch:** Pending mutation checkpoints commit durably *before* the AIS request leaves the client/Gateway.
3. **Leading-zero strings stay strings:** JDE identifiers (`AN8`, `MCU`, `DOCO`, `KCOO`, `LITM`, `LOTN`) are never coerced to numbers.
4. **Zero is not blank:** Quantity `0` is a valid entered value, distinct from unentered/blank.
5. **Server-side authority:** UI role filters and disabled states are ergonomics only; EnterpriseOne AIS enforces UDO/application security on every call.

### Ignition-Specific Safety Rules
6. **OPC-UA Tag Quality Gate:** Never coerce `Bad` or `Uncertain` PLC tags to `0` or `""`; block mutations depending on non-`Good` tags (`requireGoodQuality !== false`).
7. **PLC Handshake Ordering:** `writeTag` is blocked in `onEnter`/`onChange` and warned unless chained inside a mutation's `onSuccess`.
8. **Gateway Connection Lost Guard:** Disconnected HMI panels disable mutations explicitly rather than silently queueing non-idempotent writes (opt-in offline queueing requires explicit `offlineQueueable: true`).

### Orchestrator Studio Safety Rules
9. **Allowlisted routes & DV-only writes:** `/jderest/studio/*` routes are strictly allowlisted; writes (`reserve`, `save`, `requestpublish`) are blocked on `PY`/`PD` by default and require `sourceFingerprint` optimistic concurrency checks plus ambiguous-write reconciliation.
10. **Lossless round-trip & zero secret leaks:** Every `OrchestrationDocument` preserves its `rawSnapshot` and unknown Oracle vendor keys; exported fixtures, diffs, and Golden Traces redact tokens, passwords, cookies, and internal hosts.

---

## 4. Active Backlog (Status)

### 4.1 Core, Classic Pages & Live JDE Validation
- [ ] **Lighthouse BA use cases (Org / Field Validation):** 8 real-world customer BA workflows from BLUEPRINT 4D / INFOCUS talks are documented in Gherkin with explicit product growth gaps in [`docs/BA_WORKFLOWS.md`](./BA_WORKFLOWS.md) and shipped as ready-to-run Studio templates in `apps/studio/app/stacks/lighthouse-templates.ts` (Customer Onboarding, CAM Equipment Inspection, AP 3-Way Match Exceptions, Cycle Count Launch & Approval, RFID Ship Confirm); remaining step is live customer BA sign-off.
- [x] **Corporate LLM gateway configuration:** Added first-class `azure-openai` and `oci-genai` presets + build-time non-secret policy resolution (`VITE_AI_COPILOT_PROVIDER`, `VITE_AI_COPILOT_BASE_URL`, `VITE_AI_COPILOT_MODEL`, `VITE_AI_COPILOT_LOCK_ENDPOINT` in `packages/rondo-host/src/ai-copilot.ts` & `.env.example`) wired into `<AiCopilotDrawer />`.
- [x] **Live email/calendar shell schemas:** Verified exact live Tools 9.2.26.2 `/jde/js/Form.js` signatures for `sendEmailRequest({ formTitle, parameterizedURL, emailReceipients?, showParameterizedURL?, mailtoInNewWindow? })` and `sendMeetingInviteRequest({ formTitle, parameterizedURL, meetingInviteReceipients?, showParameterizedURL?, useThunderbird? })` (recorded in `docs/JDE_HOST_SURFACE.md`), and wired `sendE1Email` / `sendE1MeetingInvite` end-to-end across `@tamesystems/rondo-host`, `@tamesystems/rondo-stacks`, Studio `ActionStepEditor`, and `e1-shell`.

### 4.2 Enterprise Ecosystem (Phase 19)
- [x] **Importable JDE OMW `.par` / `.udo` Customer Installer Kit:** Built `scripts/build-jde-setup-kit.ts` (`pnpm run jde:setup-kit`) generating deterministic OMW manifests (`omw-project.manifest.json` with SHA-256 hashes), `F55STACKS`/`V55STACKS`/`GT55STACKS` schema specs, JSON UDO definitions, a DV-guarded `scripts/import-udos.mjs`, `CNC_IMPORT_RUNBOOK.md`, and a deterministic `.zip` archive (`scripts/build-jde-setup-kit.test.ts`).
- [x] **Direct Git Provider Sync (GitHub / GitLab / Azure DevOps PR Creation):** Added `packages/rondo-host/src/git-provider.ts` (`openGitPullRequest`) and an **"Open Pull Request"** panel in `apps/studio/app/stacks/PromotionWizardModal.tsx` pushing `buildGitStackBundle()` straight to a branch + PR using a memory-only PAT (verified by `git-provider.test.ts` & `phase15-promotion-modal.test.tsx`).
- [x] **Specialty Shop-Floor Peripherals (UHF RFID & Weigh Scales):** Added `packages/rondo-stacks/src/peripherals.ts`, declarative `rfidBatch` (multi-EPC Zebra RFD40/8500) and `scaleWeight` (Bluetooth/serial weigh scale with tare/unit/stability validation) field kinds in `spec.ts`, web/native renderers (`FormBlock.tsx`, `NativeStackBlocks.tsx`), hardware drivers (`createRfidReaderDriver` & `createWeighScaleDriver` in `apps/player-android/src/hardware/scanner-driver.ts`), Studio visual inspectors (`EnterpriseInspectors.tsx`, `InspectorParts.tsx`), and Handheld Preview simulator presets (`peripherals.test.ts`).
- [ ] **Physical Device Smoke Verification (Hardware Sign-Off):** Run `expo prebuild` + release APK/IPA smoke suite on physical Zebra TC52 / Honeywell CT45 and iPad hardware and archive verified results.

### 4.3 Ignition 8.3 Production Wiring & Post-V1 (Phase I-6)

#### Production Wiring Gaps ✅
- [x] **Wire Ignition 8.3 `SecretProvider` in live Gateway hook:** Connected `GatewayContext.getSecretProviderManager()` (`Plaintext` auto-closed) into `AisProxyClient.SecretResolver` in `E1StacksGatewayHook.java`.
- [x] **Server-side OIDC token passthrough:** `E1StackPlayerModelDelegate` binds Perspective `session.getWebAuthStatus()` / `session.props.auth` OIDC bearer tokens into RAM-only `AisSessionVault`, with `E1StacksGatewayHook.toCoreRequest` falling back cleanly to the vault when no HTTP `Authorization` header is present.
- [x] **Live Mode A catalog fetch on Ignition:** Mounted `GET /data/e1-stacks/catalog` (`E1StacksRouteCore.handleCatalog`) and wired dynamic `loadJdeStackCatalog` + `loadJdeStackSpec` loading with **Refresh Catalog** inside `packages/rondo-ignition-web/src/IgnitionStackHost.tsx`.
- [x] **Phase 18 live-JDE URL parity in Java `AisProxyClient`:** Updated `AisProxyClient.java` to dispatch `/jderest/orchestrator/<name>` (auto v2+v3), map `/discover.ais`, `/capabilities.ais`, `/notifications.ais`, and `/report/status.ais` via `resolveServiceUrl`, and probe `/jderest/v2/defaultconfig` (verified by `GatewaySafetyIntegrationTest`).
- [x] **Visual Studio editor for `spec.tags` & `tagGood`:** Added `setTag`/`removeTag` patches (`stack-patch.ts`), visual PLC Tag Declarations editor (`renderIgnitionTagsEditor` in `EnterpriseInspectors.tsx` / `InspectorParts.tsx`), and `tagGood` predicate support in `InspectorControls.tsx`.

#### Post-V1 Enhancements (Phase I-6) ✅
- [x] **Direct Ignition 8.3 REST API Push:** Added `pushIgnitionProjectToGateway` (`packages/rondo-packager/src/ignition-project.ts`), wired `--gateway-url=https://...` into `pnpm stack:bake --target=ignition` (`scripts/bake-stack.ts`, `scripts/ignition-generators.ts`), and upgraded ejected `push-to-gateway.mjs` to upload via `X-Ignition-API-Token`.
- [x] **Ignition 8.1 LTS Compatibility Build:** Added `-PignitionTarget=8.1` Gradle matrix support (Java 11 target, `E1Stacks-<ver>-ign81.modl`) in `packages/rondo-ignition-module/build.gradle.kts` alongside the `compat-8.1/E1StacksLegacyServletAdapter.java` `javax.servlet` reference shim.
- [x] **Zero-`.modl` Native `view.json` Exporter (`--native-perspective-only`):** Compiles Tier-1 declarative `StackSpec` cards into pure native `ia.*` Perspective views plus a generated Jython 2.7.4 safety library (`ignition/script-python/e1_stacks/safety/code.py`), verified in `scripts/ignition-generators.test.ts`.

### 4.4 Orchestrator Studio Wiring ✅
- [x] **Mount same-origin Studio Gateway plugin in dev/preview:** Added `parseStudioGatewayEnv` & `studioGatewayFromEnv` (supporting both `configureServer` and `configurePreviewServer`) in `packages/rondo-packager/src/vite.ts` and registered it in `apps/studio/vite.config.ts`.

### 4.5 Phase 20 — World-Class BA Primitives & Rondo v2.0 (Closing `BA_WORKFLOWS.md` Gaps)

Structured around **2 core rewrites + 5 composable primitives** so all 8 real-world customer workflows in [`docs/BA_WORKFLOWS.md`](./BA_WORKFLOWS.md) can be authored cleanly without `setState` boilerplate or ad-hoc session bloat.

#### Wave 1 — Reactive Data, Inline Media Viewer & Live CafeOne Sync (Fastest ROI, Zero Breaking Changes) ✅
- [x] **Rewrite B — Declarative `resources` + Table `selectStateKey`:** Added reactive read-only `spec.resources` (`packages/rondo-stacks/src/resources.ts` + `StackSession`, with `params`, `enabled`, `mediaObject`, signature dedupe, monotonic stale-reply guard, mutation auto-invalidation, and `RESOURCE_MUTATION_FORBIDDEN` lint) and refactored `ba-ap-voucher-exceptions` & `ba-cycle-count-approval` onto `resources` + `selectStateKey` (removing manual `setState` & `onEnter` boilerplate).
- [x] **Primitive 3 — Inline `DocumentViewer` (`@gap:inline-pdf-viewer`):** Upgraded `attachments` (`preview: 'inline' | 'split'`, `autoLoad: true`) in `WorkflowBlocks.tsx` + `StackRenderer.tsx` + `ais-enterprise.ts` MIME inference so desktop Classic Pages auto-load `F00165` Media Objects and render strict-CSP-safe side-by-side PDF/image previews with Zoom, Rotate, and Close controls.
- [x] **Primitive 2a — Live CafeOne Parent-Row `Signal` (`@gap:cafeone-live-sync`):** Added cross-target read-only `spec.signals` (`source: 'cafeone' | 'opcua' | 'gatewayStream'`) and same-origin verified `subscribeCafeOneInterconnect` in `@tamesystems/rondo-host`, wired into `StackSession` so embedded Stacks refresh reactive `resources` live on parent JDE grid row selection without reloading the iframe.

#### Wave 2 — `StackSession` Kernel Rewrite, Unified `MutationJournal` & Durable Client Sagas ✅
- [x] **Rewrite A — Pure `MutationJournal` + `BlobStore` + `transaction-runner.ts` + XState v6 Transaction FSM:** Extracted durable multi-step checkpointing (`packages/rondo-stacks/src/mutation-journal.ts`), content-addressed binary blob storage (`packages/rondo-stacks/src/blob-store.ts`), and decoupled Saga execution (`packages/rondo-stacks/src/transaction-runner.ts`) verified by XState v6 `@xstate/test` MBT + 30-seed DST (`packages/rondo-stacks/src/mutation-journal.model.test.ts`, checked by `pnpm run check:statecharts`).
- [x] **Primitive 1 — `Transaction` / `Saga` with `$step.<id>.*` & Blob Outbox (`@gap:multi-entity-saga`, `@gap:offline-media-queue`):** Added declarative `spec.transactions`, `runTransaction` action, `{ $step: 'stepId.field' }` / `{{step.*}}` output chaining, offline binary photo staging with deferred `$step.<id>.*` Media Object keys, and client-visible **Resume from Step N** / **Confirmed in JDE — Continue** / **Sync Queued** recovery banners in `StackRenderer.tsx`; upgraded `ba-customer-onboarding` & `ba-cam-equipment-inspection` in `lighthouse-templates.ts`.

#### Wave 3 — Enterprise Approvals, Portal Gateway & Continuous Hardware Streams ✅
- [x] **Primitive 4 — `ApprovalPolicy` + `DecisionBar` + JDE Workflow Export (`@gap:workflow-routing`, `@gap:external-actionable-push`):** Added declarative `spec.approvals` tiers/roles/SLA (`packages/rondo-stacks/src/approvals.ts`, `spec.ts`, `lint.ts`, `data-flow.ts`), role-gated `decisionBar` web + native renderers (`WorkflowBlocks.tsx`, `NativeStackBlocks.tsx`, Studio inspectors & starter factory), native JDE Workflow / Notification blueprint export (`exportJdeApprovalWorkflowBlueprint`), Microsoft Teams Adaptive Card v1.5 builder + signed callback handler (`portal-gateway.ts`), and upgraded `ba-ap-voucher-exceptions` in `lighthouse-templates.ts`.
- [x] **Primitive 5 — Optional `Rondo Portal Gateway` (`@gap:guest-portal`):** Added zero-mandatory-middleware mountable Node handler `createPortalGatewayHandler` in `packages/rondo-packager/src/portal-gateway.ts` (zero new npm dependencies; mounts on any existing Node proxy/cloud function) supporting **Scoped Kiosk** mode (station key + badge audit header + strict Stack orchestration allowlist), **External Invite** mode (HMAC-SHA256 expiring single-use invite tokens), signed Teams/Slack approval callbacks with optional `GatewayWorkflowAdapter` hook (ready for Rivet Workflows / DBOS), and body-free audit logging (`portal-gateway.test.ts`).
- [x] **Primitive 2b — Continuous `Signal` SPC Rolling-Window Stream (`@gap:continuous-peripheral-stream`):** Added `packages/rondo-stacks/src/signal-stream.ts` (`appendSignalSample`, `computeSpcWindowStats` with 3-sigma/custom UCL/LCL strictly excluding non-`good` PLC/scale readings, `StackSignalBridge`, `createMemorySignalBridge`) and wired `env.signalBridge` into `StackSession` for `source: 'gatewayStream'` signals with reactive resource invalidation (`wave3-approvals-signals.test.tsx`).

#### Durable Execution Engine Decision Record (Zone 1 vs. Zone 2)
- **Zone 1 — Client Core (`@tamesystems/rondo-stacks/core` on Classic Page browsers, RN Hermes, Ignition browser):** **Keep zero-dependency custom `MutationJournal` (~400 LOC) verified by XState v6 MBT & DST.** Do *not* pull in DBOS (Node + Postgres only), Rivet Workflows (server Actor runtime), Effect v4 Workflow, or Alchemy Sagas (heavy Effect runtime + duplicate `Schema` + server-oriented replay defaults). JDE requires strict **checkpoint-before-dispatch → halt on `unknown` (never auto-replay)** inside static zero-backend Classic Page zips. Borrow Alchemy/Effect API ergonomics (`steps`, `$step.*`, `given/when/then` story tests).
- **Zone 2 — Optional Server-Side `Rondo Portal Gateway` (Wave 3 multi-day SLA timers, Teams/Slack webhook wakeups, & fixed RFID/scale streams):** **Recommend Rivet Workflows (`@rivet-dev/workflows` / RivetKit)** first — self-hosted Node.js with embedded SQLite per Actor (zero mandatory Postgres/Temporal cluster for on-prem JDE CNC shops), cost-free indefinite waits (`race(approval, sleep('24h'))`), `maxRetries: 0` + `CriticalError` (enforcing our `dispatched`-before-AIS non-replay guard in actor SQLite state), and native WebSocket/Actor state for continuous hardware streams. **Runner-up:** DBOS Transact (`@dbos-inc/dbos-sdk`) for customers already standardized on PostgreSQL. Avoid Effect v4 Workflow / Alchemy Sagas unless migrating the entire backend off plain async/await + `remix/data-schema`.

### 4.6 Phase 21 — Design & Usability Overhaul (Swarm Critique: 5.7 → 9.0 / 10)

A 5-surface design & usability critique against [`docs/DESIGN.md`](./DESIGN.md) (target **9.0/10**), [`WRITING_STYLE.md`](../WRITING_STYLE.md), live Chrome captures (`1000×760` & `1440×900`), and live Tools 9.2.26.2 JAS screenshots established the baseline scorecard:

| Surface | Baseline | Post-Phase 21 | Key Outcomes & Verified Evidence |
|---|---:|---:|---|
| **Rondo Studio (App Builder)** | 6.1 / 10 | **9.0 / 10** | `100dvh` 2-tier workbench, 3-tab Create launcher w/ 23 thumbnails, Phase 20 Outline editors, canvas micro-toolbars + Undo toast, SVG Flow Map (`1440×900` & `1000×760` Chrome verified) |
| **Classic Page Runtime & Player** | 5.9 / 10 | **9.1 / 10** | Live JAS Tools `9.2.26.2` (`JPS920`) verified w/ 25 `F4108` rows: 45px compact header clearing `^` chevron & left sidebar seam, zero redundant `Action` col, trimmed `—` blanks, guarded reconcile & `$0` fix |
| **Orchestrator Studio Workbench** | 5.7 / 10 | **8.9 / 10** | Single-row `1440px` action header, unobstructed docked Catalog + Canvas at `1000×760`, Environment Mode pill, fixed risk badge, inline codecs, `900px` SVG Bezier Wire Mapper |
| **Rugged Handheld (`android`/`ios`)** | 5.4 / 10 | **8.8 / 10** | `>=48dp`/`52dp` pressable targets, `16dp` safe/destructive gaps + 2-step Discard, 2-row `ScanField`, native `decisionBar`+`journalRuns`, WAV chimes, ink strokes, torch+reticle, Kento AAA High-Contrast *(awaiting physical Zebra/Honeywell sign-off for 9.5+)* |
| **Ignition Perspective HMI** | 5.8 / 10 | **9.1 / 10** | Hoisted `hmiDensityScope` (`52px` rows/controls, `16px` body, `26px` checkboxes), **HMI Live Tag Strip**, Perspective Dark & `444` Re-Auth simulators (`1440×900` Light/Dark Chrome verified) |
| **Design System & Accessibility** | 6.1 / 10 | **9.3 / 10** | Password masking, focus traps/restore, hoverable tooltips, sr-only file inputs (`e1-rules/no-hidden-file-input`), `@tamesystems/kento@0.4.0` native multi-axis (`theme × density`) CSS/TS/RN targets (`45/45` WCAG AA/AAA & parity checks, `kento build --check`, zero-baseline `kento audit` across 208 files, all 4 `@tamesystems/kento/lint` Oxlint rules at `error` monorepo-wide), uniform `Banner` borders, non-distorted CSS bar charts, and `@container` narrow-frame stacking |
| **Overall Composite** | **5.7 / 10** | **9.1 / 10** | **Target met (+3.4)** — verified by `pnpm run verify`, `smoke:all`, `sim`, `fuzz:browser`, `fuzz:orchestrator`, `mutation` (76/76 killed), live Ignition 8.3 Docker Perspective smoke, and live JAS Tools `9.2.26.2` (`JPS920`) Mode A Player, Studio, & `F4108` Personal Page Save captures |

#### Sprint 1 — P0 Security, Accessibility, Safety & Live-JAS Polish ✅
- [x] **Fix `rondo-ui` P0 security, accessibility & dark-mode contract:** Render `type="password"` in `Field.tsx` (stopping plaintext password exposure), wire shared `describedBy` across `DateField`/`SwitchField`/`LookupField`, raise `SwitchField` to `24px` target, add `aria-activedescendant` + keyboard Clear to `LookupField`, add focus-trap/Escape/restore to `DetailDrawer` & `ModalDialog`, add tone `<Icon>` + `role="alert"` on danger `Banner`, make `Tooltip` hoverable (`WCAG 1.4.13`), fix dark-mode select chevron + hardcoded light literals, and make file upload in `WorkflowBlocks.tsx` keyboard reachable (replace `display: none`).
- [x] **Web Reconcile safety parity & `DecisionBar` / `DataBlocks` live-JAS fixes:** Require `Check JDE` or explicit attestation checkbox before enabling `I checked JD Edwards — continue` in `StackRenderer.tsx`, confirm before discarding `journalRuns`, humanize `JournalRunRecord.status` & binding labels, fix `approvals.ts` `hasAmount` so missing amounts never show `approve $0`, disable justification textarea when unauthorized, parse compact `YYYYMMDD` dates in `evaluateSla`, trim blank JDE `' '` values in `DataBlocks.tsx` (`—`), and separate empty-selection vs empty-attachments copy in `WorkflowBlocks.tsx`.
- [x] **Compact JAS Classic Page header, single-row Table toolbar & narrow-pane ergonomics:** Add JAS-aware compact single-row `PageHeader` with `48px` top-right safe-zone for JAS's `^` chevron (moving version/duplicate user chip out of operator header), tighten `TableBlock` toolbar and frame empty tables inside titled cards, omit the redundant `Action` column when `selectStateKey` is set without `rowActionLabel`/`rowButtons`, eliminate the `320px` scroll-within-scroll trap, and add responsive narrow-pane stacking + `ModalDialog` Expand for `DocumentViewer` PDFs.
- [x] **Fix Orchestrator Studio false `Read-Only` badge:** Update `classifyDocumentRisk` in `packages/rondo-orchestrator/src/explorer.ts` to inspect standalone `componentDoc` metadata (`form_request`, `report`, `connector`, `custom_request`, mutating `logic_extension`) so `Writes P4113` never displays a green `Read-Only` pill.

#### Sprint 2 — Studio & Orchestrator Chrome Reduction + BA-First Authoring Overhaul ✅
- [x] **Unified 88px two-tier `100dvh` workbench & slide-over drawers:** Collapsed Studio's chrome into a zero-outer-scroll `100dvh` shell (`PageShell fullHeight` + `compact`) keeping `<OrchestratorStudio>` mounted across workspace switches, added the calm persistent Environment Mode pill (`Inspecting JPD920 · Read-Only` vs `Authoring JDV920`), and converted Orchestrator Catalog/Inspector rails to slide-over overlay drawers below `1200px`.
- [x] **Task-first 3-tab Create launcher & full template thumbnails:** Replaced the Create wall with a searchable 3-tab launcher (`Templates` w/ Target & Domain pills | `From JDE Data / Orchestration` | `From Excel / CSV File`), added dedicated Handheld & Ignition HMI mini-previews for all 23 templates, and stripped customer/conference jargon from template copy.
- [x] **First-class Phase 20 Outline editors, floating canvas micro-toolbars & SVG Flow Map:** Promoted `Reactive Resources`, `Live Signals`, `Multi-Step Flows`, and `Approval Rules` into `StudioOutlineRail` with inline step/tier editors in `Phase20Inspectors`, added hover/selected block micro-toolbars (`↑/↓/Duplicate/Delete`) + Undo toast, unified Handheld & Ignition HMI previews in Design mode, collapsed `AiCopilotDrawer` settings behind an `AI Settings` toggle, and added curved SVG Bezier transition edges to `FlowMapView`.
- [x] **Inline-editable Orchestrator codecs & wide Visual Wire Mapper:** Made Form Actions, Data Filters/Return Fields, and Rule Conditions inline-editable in `ComponentEditorPanel`; promoted Visual Wire Mapper into a wide `ModalDialog size="xl"` with an SVG cubic Bezier wire column; fixed `FlowCanvas` WCAG nested buttons & exact zoom scaling (`0.85`/`1.0`/`1.15`); and widened `LifecycleModal` (`size="xl"`).

#### Sprint 3 — Shop-Floor Rugged Handheld & Ignition HMI Ergonomics + Systemic Token Enforcement ✅
- [x] **Handheld 48dp ergonomics, audio/idle/signature fixes & full Phase 20 parity:** Enforced `>=48dp` targets (`52dp` primary) with tactile press states, `16dp` safe/destructive spacing + 2-step confirmed Outbox `Discard`, 2-row `ScanField`, compact `LauncherScreen` header, full native `decisionBar` (Reject/Reason/SLA) & `journalRuns` recovery, inline `<Image>`/`onSharePdf` attachments, synthesized PCM WAV audio chimes (`DEFAULT_OPERATOR_SOUNDS`), activity-reset `idleLockMs`, live drawn ink dots in `SignatureField`, camera torch + reticle, and Light/Dark/High-Contrast theme toggle.
- [x] **Full Ignition HMI 3-foot legibility & Simulator parity:** Hoisted `hmiDensityScope` onto `IgnitionStackHost`, wired `--e1-row-height: 52px`, `--e1-font-body: 16px`, and `26px` touch checkboxes across tables/forms/controls, added an HMI Live Tag Strip (`[data-hmi-tag-strip="true"]`), and added Perspective Dark Theme + `444` Re-Auth + Offline Queue toggles to Studio's device simulators.
- [x] **Systemic Redwood token & copy guardrails + real Chrome visual verification:** Adopted `@tamesystems/kento@0.4.0` natively via root `kento.toml` (multi-axis `theme × density` CSS/TS/RN targets, retiring `scripts/generate-theme.ts` and `packages/rondo-ui/src/native-tokens.ts`), burned `kento audit` down to **0 findings / zero baseline across all 208 UI files**, promoted all four `@tamesystems/kento/lint` rules (`no-raw-color`, `no-raw-font-size`, `no-raw-z-index`, `no-invalid-css-var`) to `error` monorepo-wide, fixed `Banner` uniform borders + non-distorted CSS bar charts + `@container` handheld form stacking, added `pnpm run check:live-jde` (non-interactive local `.env.local` AIS/JAS verifier + `vp dev` root `.env.local` live proxy), and visually verified Studio, Orchestrator Studio, Handheld Preview, Ignition 8.3 Docker HMI, Mode A Player (`RONDO_PLAYER_SMOKE`), and baked live `F4108` (`RONDO_LOT_QA_LIVE`, 25 rows, `E1Page saved successfully`) in real Chrome and live JAS `9.2.26.2`.

---

## 5. Open Product & Rollout Decisions

1. **Mode B first vs. Mode A first?** Recommended: ship **Mode B (1-click Baked `.zip`)** first (zero new JDE tables/orchestrations, fits existing CNC UDO promotion); roll out **Mode A (Single Player + `F55STACKS`)** once adoption justifies the catalog table.
2. **Corporate AI boundary:** Confirm which LLM endpoint BAs may send JDE orchestration schemas (metadata, not production business data) to — Azure OpenAI, OCI GenAI, or local MCP-only first.
3. **Browser version floor:** Confirm managed Edge/Chrome fleets are ≥ 140 for `psychoscript` in Classic Page frames; keep Tier-1 declarative bindings/actions as the universal baseline where older LTSB browsers exist.
4. **Ignition version floor & build opt-in:** Confirm **Ignition 8.3+ only** vs. **8.1 LTS** demand, and keep `packages/rondo-ignition-module` (JDK 17 / Gradle) opt-in during local `pnpm run verify` while enforced in `.github/workflows/ignition-module.yml`.

---

## 6. Completed Milestones

### Core Platform & Classic Pages (Phases 0–5) ✅

| Phase | Delivered |
|---|---|
| **Phase 0** | Live Tools 9.2.26.2 CDP host surface audit (`docs/JDE_HOST_SURFACE.md`); `psychoscript@0.16.0` strict-CSP, zero-WASM, suspend/resume browser spike. |
| **Phase 1** | `/discover.ais` + `callAISService` in `@tamesystems/rondo-host` & `pnpm e1:shell`; desktop ERP primitives in `@tamesystems/rondo-ui` (`DateField`, `SwitchField`, `FilterBar`, `LookupField`, `DetailDrawer`, `Tooltip`); Web Lock + `sessionStorage` bulk recovery ledger verified via formal statechart, XState v6 MBT, and DST. |
| **Phase 2** | `StackSpec` v1 schema (`spec.ts`), strict-CSP `eval.ts`, `classifyJdeOutcome`, preflight `lint.ts`, `<StackRenderer>`, lazy `psychoscript` runner, `applyStackPatch`, and `buildStackCatalogPrompt`. |
| **Phase 3** | 1-click Starter Stack generator (`createStarterStack`), isomorphic browser/Node ZIP baker (`@tamesystems/rondo-packager/browser`, `pnpm stack:bake`), and Level 5 Remix 3 Eject (`pnpm stack:eject`). |
| **Phase 4** | `apps/studio` HyperCard Workbench (Visual Studio, Drag & Drop, Snapshots, AI Patch Preview, Mode A Publish, 1-click `.zip`), `apps/player` Mode A Classic Page launcher, and stdio MCP server (`pnpm run mcp:stacks`). |
| **Phase 5** | Full Tools 9.2.26.2 shell fidelity: `top.AISProxy.callService`, single-call `getUserInfo()` `$user.*` hydration, live `F0005` UDC dropdowns, `/jargon.ais` Data Dictionary labels, `/dataservice/next.ais` cursor pagination, native `openE1Ube`/`openFastPath`/`openMessageCenter`, Media Objects, Watchlists/Widgets, CafeOne hydration, SSO expiry detection, and outer-shell close guard. |

### Multi-Target Handheld & Enterprise Builder (Phases 1–18) ✅

| Phase | Delivered |
|---|---|
| **Phases 1–2** | Vendor-neutral platform core (removed browser-global assumptions, async `StackStorage`), Kento React Native tokens (`@tamesystems/rondo-ui/native-tokens`), and direct AIS REST client (`ais-wire.ts`, `ais-auth.ts`, `ais-rest-client.ts` with token + OIDC Bearer JWT & `444` handling). |
| **Phases 3–5** | Target-aware `StackSpec` v1.1 (`scan`/`quantity` fields, `mobileCardTemplate`, Tier-1 `scanRules`), target-aware lint, Studio `360×640` Android Handheld Preview, `@tamesystems/rondo-ui-native` + `<NativeStackRenderer>`, `apps/player-android` (Expo SDK 58 / RN 0.88, `expo-sqlite` `WAL`+`FULL`, `expo-secure-store`, `operator-feedback`, `ScannerDriver`), 4 warehouse starter templates, and Mode B Android bake + Level 5 Expo eject. |
| **Phases 6–8** | Studio visual editors (`scanRules`, `quantity`, `mobileCardTemplate`) + in-browser Android `.zip` export; full OIDC PKCE + inline non-destructive `444` re-auth + end-to-end `GuardedReconcileNotice` (`reconcileBinding`) + MDM `AppConfig`; native Expo Kotlin plugins (`E1HardwareScannerModule.kt` for Zebra DataWedge & Honeywell Intent, `E1ManagedConfigModule.kt`), adaptive camera compression, `<CameraScanModal />`, verified `expo prebuild`, and Maestro smoke flow. |
| **Phases 9–11** | Zero-orchestration DataBrowse / UDC / Media Object parity on Android; Standalone Studio Direct AIS mode; BYO-LLM `<AiCopilotDrawer />`; turnkey CNC setup kit docs (`docs/jde-setup-kit/`) + `<JdeSetupHealthModal />`; versioned Mode A publish/rollback + WebCrypto HMAC-SHA256 spec signing; JDE `i18n` localization; injection-safe ZPL/JDE `printLabel`; opt-in FIFO offline store-and-forward queue; and `ios` target support. |
| **Phases 12–15** | `<OfflineOutboxPanel />`, native TCP `:9100`/Bluetooth ZPL (`E1LabelPrinterModule.kt`) + `<PrinterSetupModal />`, camera scan button, runtime `i18n` formatting; binary Media Object upload/download, AIS Form Service & AppStack (`formService`), UBE submission/polling/PDF viewer, Watchlist/Notification alert monitor; GS1-128 composite parser (`gs1Map`), signature & GPS/geofence fields, shared-device shift handoff, keypad hotkeys + TTS, tablet split/chart/upload parity; deterministic schema card generator, `DV → PY → PD` `<PromotionWizardModal />`, canonical Git sync bundles, canary rollout rings + fleet telemetry, and native CI workflows. |
| **Phases 16–18** | Studio no-code parity for Form Service, GS1-128, signature, location/geofence, hotkeys, TTS, 1-click Discover card generation, and live cross-environment promotion diff/publish; native Expo bridges (`expo-location`, `expo-speech`, `expo-document-picker`, `expo-local-authentication`, `expo-sharing`, Android keycodes), iOS native Swift plugin (`E1IosEnterpriseModule.swift`), freehand canvas PNG signature pad, declarative `runUbe` + PDF preview, `<AlertsDrawerSheet />`, canary filtering + `<FleetDiagnosticsModal />`; and live EnterpriseOne 9.2.26.2 AIS validation uncovering/fixing 4 real REST discrepancies + 13 sanitized drift fixtures verified by `pnpm run check:jde-drift`. |

### Ignition 8.3 Perspective Target (Phases I-1–I-5) ✅

| Phase | Delivered |
|---|---|
| **Phase I-1** | `StackSpec` v1.2 (`'ignition'` target, `tags`, `$tag`, `$tagQuality`, `tagGood`, `writeTag`), `StackTagBridge` + OPC-UA quality & Gateway disconnect guards, `IGNITION_*` lint rules, `hmiDensityScope` (`viewport="hmi"`), and Studio `1280×800` Ignition HMI Preview with mock PLC tag/quality drawer. |
| **Phase I-2** | `createIgnitionGatewayClient` in `@tamesystems/rondo-host`; `@tamesystems/rondo-ignition-web` (`E1StackPlayerBridge` React-to-Remix mount shell, `IgnitionStackHost`, `createIgnitionRuntimeEnv`, `createPerspectiveTagBridge`, dark-theme sync, inline `444` re-auth, externalized UMD library build). |
| **Phase I-3** | Java 17 / Gradle Ignition 8.3 SDK multi-project module (`packages/rondo-ignition-module`: `common`, `gateway`, `designer`) packaging `E1Stacks-*.modl` with `e1.stacks.player` Designer descriptor, `E1StackPlayerModelDelegate` (`TagAllowlistPolicy`), `/data/e1-stacks/*` authenticated CSRF-checked `RouteGroup` proxy, SQLite `WAL`+`FULL` `CheckpointStore` + station mutex leases, `ProfileRegistry`, `docs/IGNITION_SETUP.md`, and JUnit 5 safety tests. |
| **Phase I-4** | 3 manufacturing/MES starter templates (Work Order Completion + Scale Weight, Production Scrap Reporting, Line Material Issue & Lot Consumption); `--target=ignition` Mode B `.zip` bake, Mode A Launcher `.zip`, Level 5 Git-ready project eject, and Studio Ignition Export tab. |
| **Phase I-5** | `.modl` PKCS#12 signing hook, `pnpm run smoke:ignition` (real headless Chrome + `--docker` Ignition 8.3 container smoke), `.github/workflows/ignition-module.yml`, and release version stamping (`E1_RELEASE_WITH_IGNITION=1`). |

### Orchestrator Studio Workbench (Phases O-1–O-4 & W1–W8) ✅

| Phase | Delivered |
|---|---|
| **Phase O-1** | `@tamesystems/rondo-orchestrator` (`./core` pure domain + Remix 3 UI): all 19 Studio UDO component mappings, allowlisted read-first `/jderest/studio` + `/jderest/discover` client, lossless `OrchestrationDocument` Graph IR & diff/lint, `@statelyai/graph` + XState v6 compiler/analyzer (cycles, simple paths, Mermaid/XState exports), cross-`StackSpec` reverse impact & drift tracer, offline sandbox, and Studio **Orchestrations** mode (`?mode=orchestrator`). |
| **Phase O-2** | Visual codecs & editors for Form Requests, Data Requests, Rules, Groovy Custom Requests, Connectors, Notifications, and Logic Extensions; interactive input/output mapper; local draft workspace with 50-step Undo/Redo + Git review bundle; live table/form schema assistants; lossless round-trip corpus tests. |
| **Phase O-3** | Same-origin application gateway middleware (`studioGatewayPlugin`), DV-only guarded UDO writes (`reserve`, `unreserve`, `save`, `saveas`, `requestpublish`, notes) with `sourceFingerprint` concurrency & ambiguous-write reconciliation, UDO ZIP import/export overwrite preview, and OMW promotion checklists. |
| **Phase O-4** | Plain-English Narrative Explorer + cross-19-family search, environment-scoped Contract Test Suites & Golden Fixture capture, visual Step-Through Debugger (local + live DV `/jderest/studio/client/orchestrator/*`), and Scheduler & Job Health ops dashboard with JAS monitor deep links. |
| **Phases W1–W8** | Shared D2 Declarative Dragging engine (`@tamesystems/rondo-ui`) across FlowCanvas, LogicExtensionEditor, FormRecorderPanel, and VisualStudio; Visual Wire Mapper + Auto-Wire + DataSet loop pills; Live AIS Form Recorder (`P4113`/`P4210`/`P4312` → parameterized `FormRequestDoc`); Multi-Environment Compare (`DV` ↔ `PY` ↔ `PD`) + DV-host hazard detector; Golden Trace latency waterfalls; 1-click **"Debug Failed Payload"** closed loop; Git-native `orch:pull`/`diff`/`verify`/`push` CLI; Schema-grounded AI Orchestration Architect + `pnpm run mcp:orchestrator` (7 tools); plus 8 XState v6 `@xstate/test` MBT suites, 11 targeted safety mutants (11/11 killed), DST/PBT suites, and LTL browser fuzzing (`fuzz:browser`, `fuzz:orchestrator`). |
