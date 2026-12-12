# E1 Pages Architecture

The map: what the standalone JD Edwards App Builder owns, where each package lives, and how E1 Stacks Studio, Mode A Player, and multi-target builds work. See `docs/ANDROID_APP_BUILDER_PLAN.md` for the Android rugged handheld target roadmap.

## Purpose and boundary

`e1-pages` is a declarative app builder for JD Edwards EnterpriseOne Orchestrations and AIS v2/v3 services. Business Analysts and engineers author schema-validated `StackSpec` definitions in Studio (`apps/studio`) and deploy them either as zero-server **EnterpriseOne Classic Pages** (Mode A Player or Mode B Baked `.zip`) or, via the planned Android target, onto **Zebra/Honeywell rugged handhelds**.

The platform owns: `StackSpec` validation and preflight linting, strict-CSP expression evaluation, JDE outcome classification (`classifyJdeOutcome`), single-mutation checkpoints and bulk Web Lock + durable recovery ledgers, Studio visual authoring, Mode A JDE catalog loading/publishing, and Oracle Classic Page zip validation/baking.

It doesn't own:
- **Identity and authorization.** Inside EnterpriseOne, JAS supplies the signed-in user and PS Token via `top.AISProxy`; on Android, AIS enforces OAuth2/OIDC or `/tokenrequest` identity and UDO security on every request.
- **Business rules.** Each JDE Orchestration defines what a request changes in EnterpriseOne.
- **Unverified retries.** Any timeout, unreadable reply, `WARNING`, HTTP 5xx, or lost frame settles to `unknown` (`Unconfirmed`) and stops batch execution — never silently retried.

## Code map

```text
packages/
  e1-host/               @tamesystems/rondo-host: top.AISProxy, top.getUserInfo, direct AIS REST transport (`ais-rest-client.ts`, `ais-auth.ts`, `ais-wire.ts` for token + OAuth2/OIDC Bearer), AIS v2/v3 servlets (/discover, /dataservice, /jargon, /watchlist, /widget, Media Objects), dev HTTP transport, proxy config, assert, errors
  e1-packager/           @tamesystems/rondo-packager (+ ./browser, ./vite): Oracle Classic Page zip validation, browser/Node zip writer, git SemVer, Vite plugins, E1 Shell harness
  e1-ui/                 @tamesystems/rondo-ui (+ ./format, ./links, ./native-tokens): Kento-compiled Oracle JET Redwood DTCG 2025.10 tokens/styles (web CSS + RN native tokens), Remix 3 primitives (LookupField, DetailDrawer, ModalDialog, FilterBar, etc.)
  e1-ui-native/          @tamesystems/rondo-ui-native (+ ./renderer): React Native 0.88 rugged handheld UI primitives on Kento Redwood RN tokens (`ScanField`, `QuantityField`, `ConfirmPanel`, `GuardedReconcileNotice`, `RecordRow`, `WorkflowFrame`, `TaskSheet`, etc.) + `<NativeStackRenderer>`
  e1-stacks/             @tamesystems/rondo-stacks (+ ./core, ./scripts): framework-free target-aware StackSpec v1.1 schema (`e1` + `android`), strict-CSP eval, declarative barcode scan classifier (`scan.ts`), StackSession (Web Lock / async durable checkpoint + recovery ledger + activity log), lint, stack-patch, catalog-prompt, Mode A JDE catalog/publish, data-flow/drift/diff, OMW manifest, lazy Psychoscript runner, StackRenderer
apps/
  stacks/                E1 Stacks Studio Workbench (Run + Simulator + Android Handheld 360×640 Preview, Visual Studio + Drag & Drop, Snapshots, AI Patch Preview, Drift Check, Mode A Publish, 1-click Baked `.zip` export, 4 handheld warehouse templates, and standalone Baked Mode via `./stack.js`)
  player/                E1 Stack Player (Mode A single-deploy Classic Page launcher with role-scoped catalog, pins/recents, refresh, and `?stack=<id>` deep-linking)
  player-android/        E1 Player for Android (Expo SDK 58 / React Native 0.88 Mode A rugged handheld launcher for Zebra & Honeywell with `expo-sqlite` WAL+FULL durability, `expo-secure-store`, AIS token + OIDC PKCE sign-in, `operator-feedback`, and pluggable `ScannerDriver`)
scripts/                 Workspace verification, release, and tooling: architecture boundaries, Chrome smokes (stacks/player), LTL browser fuzzer, mutation check, bake/eject CLI, local Stacks MCP server (`stacks-mcp.ts`)
```

## Package boundaries

Enforced automatically by `scripts/architecture.test.ts` during `pnpm run verify`:

- `packages/rondo-host` and `packages/rondo-packager` never import `remix/component`, `@tamesystems/rondo-ui`, or `@tamesystems/rondo-stacks`.
- `@tamesystems/rondo-ui/format` and `@tamesystems/rondo-ui/links` stay free of `remix/component`.
- `@tamesystems/rondo-stacks/core` (`spec.ts`, `eval.ts`, `classify.ts`, `lint.ts`, `stack-session.ts`, `bulk-recovery.ts`, `jde-catalog.ts`, `starter.ts`, `script-runner.ts`, `table-utils.ts`, `file-import.ts`, etc.) stays completely free of `remix/component` and `@tamesystems/rondo-ui`, enabling Node CLI tools, MCP servers, deterministic simulation, and future React Native / Android renderers to consume the exact same runtime.
- App code routes all EnterpriseOne transport through `@tamesystems/rondo-host` (never direct `fetch`, `XMLHttpRequest`, `WebSocket`, or raw `AISProxy`).

## Runtime flows

- **Closed catalog & strict CSP:** `<StackRenderer>` renders only vetted `@tamesystems/rondo-ui` primitives and evaluates bindings/predicates in `eval.ts` with zero `eval`/`new Function` and prototype-chain guards. Optional Level 4 custom scripts run inside a lazy-loaded, capability-confined Psychoscript bytecode VM (`script-runner.ts`).
- **Inherited write safety:** `StackSession` (`stack-session.ts`) routes every JDE reply through `classifyJdeOutcome`, enforces Web Lock mutual exclusion (`e1-stacks.bulk.<specId>`) and a recovery ledger with `ownerId` + foreign-ledger overwrite guard, stops on `OutcomeUnknownError`, disposes in-flight callbacks on unmount, tracks a chronological session `activity` log, and warns via `beforeunload` when dirty or busy.
- **Two zero-server E1 deployment modes:** **Mode B** bakes a `StackSpec` into a self-contained Oracle Classic Page `.zip` right in the browser (`bakeCurrentPageStackZip`) or CLI (`pnpm stack:bake`); **Mode A** publishes validated specs via `E1STACKS_ORCH_PUBLISH` and launches them through `apps/player` (`loadJdeStackCatalog` / `loadJdeStackSpec`).
- **AI & MCP bridge:** `buildStackCatalogPrompt`, `applyStackPatch`, and `scripts/stacks-mcp.ts` (`pnpm run mcp:stacks`) let coding agents and Studio's Paste & Preview modal apply schema-validated edits with preflight checks (`lintStackSpec` / `lintStackSpecDeep`).
