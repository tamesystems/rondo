# Rondo (`e1-pages`) Architecture

The map: what the standalone JD Edwards App Builder & Orchestrator Workbench owns, where each package lives, and how Rondo Studio, Mode A Players, multi-target builds (`e1`, `android`/`ios`, `ignition`), and Phase 20 primitives work. See [`docs/ROADMAP.md`](./ROADMAP.md) for upcoming work and open product decisions.

## Purpose and boundary

Rondo (`e1-pages`) is a declarative app builder and Orchestrator workbench for JD Edwards EnterpriseOne Orchestrations and AIS v2/v3 services. Business Analysts and engineers author schema-validated `StackSpec` (v1.2) definitions in Studio (`apps/studio`) and deploy them across **EnterpriseOne Classic Pages (`e1`)**, **Zebra/Honeywell & iOS rugged handhelds (`android` / `ios`)**, and **Ignition 8.3 Perspective HMIs (`ignition`)** — with zero mandatory middleware servers.

The platform owns: `StackSpec` validation and preflight linting, strict-CSP expression evaluation, JDE outcome classification (`classifyJdeOutcome`), reactive `resources` and live `signals` (CafeOne, OPC-UA, continuous `gatewayStream` SPC), durable multi-step `MutationJournal` + `StackBlobStore` client Sagas (`transactions`), role/amount-tiered `ApprovalPolicy` + `DecisionBar` + JDE Workflow blueprint export, single-mutation checkpoints and bulk Web Lock + durable recovery ledgers, optional mountable `Rondo Portal Gateway` handlers (`portal-gateway.ts`), Studio visual authoring, Orchestrator Studio graph IR/analysis/debugging, Mode A JDE catalog loading/publishing, and multi-target zip/project baking.

It doesn't own:
- **Identity and authorization.** Inside EnterpriseOne, JAS supplies the signed-in user and PS Token via `top.AISProxy`; on Android/iOS, AIS enforces OAuth2/OIDC or `/tokenrequest` identity; on Ignition, Gateway `SecretProvider` / OIDC passthrough / RAM-only `AisSessionVault` mediate AIS calls; EnterpriseOne enforces UDO security on every request.
- **Business rules.** Each JDE Orchestration defines what a request changes in EnterpriseOne.
- **Unverified retries.** Any timeout, unreadable reply, `WARNING`, HTTP 5xx, or lost frame settles to `unknown` (`Unconfirmed`) and stops execution behind `GuardedReconcileNotice` — never silently retried.

## Code map

```text
packages/
  rondo-host/            @tamesystems/rondo-host (+ ./testing): top.AISProxy, top.getUserInfo, live CafeOne interconnect listener (`subscribeCafeOneInterconnect`), direct AIS REST transport (`ais-rest-client.ts`, `ais-auth.ts`, `ais-wire.ts`), AIS v2/v3 servlets (`/discover`, `/dataservice`, `/jargon`, `/watchlist`, `/widget`, Media Objects with MIME inference), Git PR provider (`git-provider.ts`), AI Copilot presets (`ai-copilot.ts`), dev HTTP transport, assert, errors
  rondo-packager/        @tamesystems/rondo-packager (+ ./browser, ./vite): Oracle Classic Page zip validation & writer, git SemVer, Vite plugins, E1 Shell harness, Ignition project zip/REST pusher (`ignition-project.ts`), same-origin Studio Gateway (`studio-gateway.ts`), and optional mountable Rondo Portal Gateway (`portal-gateway.ts` — Scoped Kiosk, External Invite, Teams Adaptive Card callbacks)
  rondo-ui/              @tamesystems/rondo-ui (+ ./format, ./links): Kento-compiled Oracle JET Redwood DTCG 2025.10 tokens/styles (`redwood-tokens.css` + `src/kento-tokens.ts`, theme × density axes), D2 Declarative Dragging engine, Remix 3 primitives (`PageShell`, `LookupField`, `DetailDrawer`, `ModalDialog`, `FilterBar`, `ScrollingTable`, etc.)
  rondo-ui-native/       @tamesystems/rondo-ui-native (+ ./renderer): React Native 0.88 rugged handheld UI primitives on Kento's native RN target (`src/kento-tokens.ts`) (`ScanField`, `QuantityField`, `ConfirmPanel`, `GuardedReconcileNotice`, `RecordRow`, `WorkflowFrame`, `TaskSheet`, `decisionBar`, etc.) + `<NativeStackRenderer>`
  rondo-ignition-web/    @tamesystems/rondo-ignition-web (+ ./runtime): Thin React Perspective mount bridge hosting Remix 3 `<IgnitionStackHost>` / `<StackRenderer viewport="hmi">`, OPC-UA tag bridge, Gateway SQLite checkpoint & mutex client, inline `444` re-auth
  rondo-ignition-module/ Java 17 / Gradle Ignition 8.3 (and 8.1 LTS) SDK `.modl`: `e1.stacks.player` Perspective component, `TagAllowlistPolicy`, `/data/e1-stacks/*` authenticated `RouteGroup` AIS proxy, RAM-only `AisSessionVault`, SQLite `WAL`+`FULL` `CheckpointStore`, JUnit 5 safety tests
  rondo-orchestrator/    @tamesystems/rondo-orchestrator (+ ./core): Independent JD Edwards Orchestrator Studio Workbench across all 19 UDO component families, lossless Graph IR, `@statelyai/graph` + XState v6 analyzer, live AIS Form Recorder, Multi-Env Compare, Golden Trace debugger, cross-`StackSpec` impact tracer, Remix 3 `<OrchestratorStudio>`
  rondo-stacks/          @tamesystems/rondo-stacks (+ ./core, ./scripts): framework-free target-aware `StackSpec` v1.2 schema (`e1` | `android` | `ios` | `ignition`), strict-CSP `eval.ts`, reactive `resources.ts`, live `signal-stream.ts` (SPC rolling window), durable `mutation-journal.ts` + `blob-store.ts` + `transaction-runner.ts` (`$step.*` Sagas), `approvals.ts` (tier/SLA engine + JDE Workflow blueprint export), `peripherals.ts` (UHF RFID & weigh scales), `scan.ts`, `StackSession`, `lint.ts`, `stack-patch.ts`, `catalog-prompt.ts`, Mode A JDE catalog/publish, lazy Psychoscript runner, `<StackRenderer>` (including inline split PDF/image `DocumentViewer` & `decisionBar`)
apps/
  studio/                Rondo Studio Workbench (Visual Studio + Drag & Drop, Desktop / Android 360×640 / Ignition 1280×800 Previews, Phase 20 Visual Editors, 8 Real-World BA Lighthouse Templates, AI Co-Pilot, Promotion Wizard, Orchestrations Mode `?mode=orchestrator`, 1-click Baked `.zip` export, and standalone Baked Mode via `./stack.js`)
  player/                Rondo Stack Player (Mode A single-deploy Classic Page launcher with role-scoped catalog, pins/recents, refresh, and `?stack=<id>` deep-linking)
  player-android/        Rondo Player for Android/iOS (Expo SDK 58 / RN 0.88 Mode A rugged handheld launcher for Zebra & Honeywell with `expo-sqlite` WAL+FULL durability, `expo-secure-store`, AIS token + OIDC PKCE sign-in, native Kotlin/Swift hardware modules, and ZPL printing)
scripts/                 Workspace verification, release, and tooling: architecture boundaries, Chrome smokes (stacks/player/ignition), LTL browser fuzzers, mutation check, statechart verification, OMW setup-kit builder (`jde:setup-kit`), bake/eject CLI, local MCP servers (`stacks-mcp.ts`, `mcp-orchestrator.ts`)
```

## Package boundaries

Enforced automatically by `scripts/architecture.test.ts` during `pnpm run verify`:

- `packages/rondo-host` and `packages/rondo-packager` never import `remix/component`, `@tamesystems/rondo-ui`, or `@tamesystems/rondo-stacks`.
- `@tamesystems/rondo-ui/format` and `@tamesystems/rondo-ui/links` stay free of `remix/component`.
- `@tamesystems/rondo-stacks/core` and `@tamesystems/rondo-orchestrator/core` stay completely free of `remix/component` and `@tamesystems/rondo-ui`, enabling Node CLI tools, MCP servers, deterministic simulation, and React Native handheld renderers to consume the exact same runtime.
- App code routes all EnterpriseOne transport through `@tamesystems/rondo-host` (never direct `fetch`, `XMLHttpRequest`, `WebSocket`, or raw `AISProxy`).

## Runtime flows

- **Closed catalog & strict CSP:** `<StackRenderer>` renders only vetted `@tamesystems/rondo-ui` primitives and evaluates bindings/predicates in `eval.ts` with zero `eval`/`new Function` and prototype-chain guards. Optional Level 4 custom scripts run inside a lazy-loaded, capability-confined Psychoscript bytecode VM (`script-runner.ts`).
- **Reactive data & live signals (Phase 20 Wave 1):** `spec.resources` (`resources.ts`) auto-loads read-only queries with signature deduplication, monotonic stale-reply rejection, and automatic mutation invalidation. `spec.signals` subscribes to live CafeOne parent-row changes (`subscribeCafeOneInterconnect`), Ignition OPC-UA tags, or continuous `gatewayStream` feeds (`signal-stream.ts` SPC rolling window with strict non-`good` exclusion). Desktop `attachments` supports strict-CSP inline/split PDF & image viewing (`DocumentViewer`).
- **Inherited write safety & durable client Sagas (Phase 20 Wave 2):** `StackSession` (`stack-session.ts`) routes every JDE reply through `classifyJdeOutcome`, enforces Web Lock / async mutex mutual exclusion and a durable recovery ledger, and executes multi-step `spec.transactions` through `MutationJournal` + XState v6 `transactionJournalFSM` + content-addressed `StackBlobStore` (`transaction-runner.ts`). Every step commits a durable `dispatched` checkpoint before calling AIS, chains outputs via `$step.<id>.*`, resolves deferred offline binary Media Object keys, and surfaces explicit **Resume from Step N** / **Confirmed in JDE — Continue** recovery on failure or `unknown` outcomes.
- **Enterprise approvals & optional portal gateway (Phase 20 Wave 3):** `spec.approvals` (`approvals.ts`) evaluates amount/role escalation tiers and SLA timers client-side for `<DecisionBar>` and compiles native JD Edwards Workflow blueprints (`exportJdeApprovalWorkflowBlueprint`). Organizations needing non-JDE kiosk access, expiring external vendor invites, or Microsoft Teams Adaptive Card callbacks can mount the zero-dependency `createPortalGatewayHandler` (`portal-gateway.ts`) on any existing Node proxy or serverless function, with a pluggable `GatewayWorkflowAdapter` hook for multi-day durable server timers (e.g., Rivet Workflows / DBOS).
- **Zero-server E1 deployment modes & AI/MCP bridge:** **Mode B** bakes a `StackSpec` into an Oracle Classic Page `.zip`, Android/iOS Expo project, or Ignition Perspective `.zip` (`pnpm stack:bake`); **Mode A** publishes versioned specs to `F55STACKS`; **Level 5** ejects standalone Git projects (`pnpm stack:eject`). `buildStackCatalogPrompt`, `applyStackPatch`, and `scripts/stacks-mcp.ts` (`pnpm run mcp:stacks`, 7 tools including `stacks_export_approval_workflow`) keep Studio's AI Co-Pilot and external coding agents strictly schema-validated.

## Non-negotiable safety invariants

- **Shared JDE domain (all targets):** Uncertain writes never auto-replay (settle to `unknown` behind `GuardedReconcileNotice`); pending mutation checkpoints commit durably *before* AIS dispatch; leading-zero identifiers (`AN8`, `MCU`, `DOCO`, `KCOO`, `LITM`, `LOTN`) remain strings; quantity `0` is never treated as blank; UI role checks are ergonomics only while EnterpriseOne enforces UDO authority server-side.
- **Ignition HMI (`ignition`):** Never coerce `Bad`/`Uncertain` OPC-UA tags to `0` or `""` (block mutations unless `Good`); block `writeTag` in `onEnter`/`onChange` (chain inside mutation `onSuccess`); disable mutations explicitly on Gateway disconnect unless `offlineQueueable: true`.
- **Orchestrator Studio:** Allowlisted `/jderest/studio/*` routes only; writes (`reserve`, `save`, `requestpublish`) blocked on `PY`/`PD` by default with `sourceFingerprint` concurrency checks; lossless `rawSnapshot` round-trip and secret redaction on exports.

## Durable execution boundary (Zone 1 vs. Zone 2)

- **Zone 1 (Client core — Classic Pages, RN Hermes, Ignition browser):** Zero-dependency `MutationJournal` verified by XState v6 MBT & DST. No server workflow engine dependency; static zero-backend zips enforce checkpoint-before-dispatch and halt on `unknown`.
- **Zone 2 (Optional server-side `Rondo Portal Gateway`):** Mountable zero-dependency Node handler (`portal-gateway.ts`) with a `GatewayWorkflowAdapter` hook for multi-day SLA timers, Teams/Slack callbacks, or continuous hardware streams (recommended adapter: self-hosted Rivet Workflows with embedded SQLite and `maxRetries: 0`; runner-up: DBOS Transact for PostgreSQL shops).
