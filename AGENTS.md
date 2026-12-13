# E1 Pages Agent Guide

Monorepo of static single-page apps deployed inside JD Edwards EnterpriseOne as Classic Pages
(`Upload HTML Content`). Built with Remix 3 (`remix/component`, **not** React; mounted directly
without a router) and bundled by Vite+. Each app builds a static `dist/` that `pnpm run package`
zips for EnterpriseOne, which supplies identity and AIS orchestration calls. See
`docs/JDE_CLASSIC_PAGES.md`.

## Workspace packages

### Public Ecosystem SDK (`@tamesystems/*`)

- `packages/jde` (`@tamesystems/jde`): Remix 3-style cohesive umbrella re-exporting all public ecosystem subpaths (`./wire`, `./ais`, `./jas`, `./durable`, `./floor`, `./testing`, `./classic-page`, `./orchestrator`) with optional peer deps only.
- `packages/jde-wire` (`@tamesystems/jde-wire` + `./zod`): zero-dep JD Edwards wire codecs, bounded envelope/grid parsing, positive-evidence outcome classification, and synchronous Standard Schema v1 operations.
- `packages/jde-ais` (`@tamesystems/jde-ais` + 13 subpaths): DOM-free AIS REST transport, token & OIDC PKCE auth, v2/v3 servlets, discovery, recovery-grid reconciliation, and transport conformance tests.
- `packages/jde-jas` (`@tamesystems/jde-jas`): embedded EnterpriseOne Classic Page `top.AISProxy` / `getUserInfo` / CafeOne / launcher adapter with injectable `hostWindow`.
- `packages/durable-effects` (`@tamesystems/durable-effects` + `./node-sqlite`, `./indexeddb`, `./expo-sqlite`, `./testing`): zero-dep JDE-agnostic durable mutation kernel (atomic claim, revision-checked settlement, fail-closed `best-effort` guard).
- `packages/floor-io` (`@tamesystems/floor-io` + `./zpl`, `./rfid`, `./scale`, `./signature`, `./geo`): zero-dep shop-floor ports, audio/haptic feedback controllers, GS1 barcodes, quantity/UoM, and hardware codecs.
- `packages/jde-classic-page` (`@tamesystems/jde-classic-page` + `./vite`, `./testing`): Node-only Oracle Classic Page zip validation/writer, Vite plugin, and E1 Shell harness.
- `packages/jde-testing` (`@tamesystems/jde-testing` + `./msw`, `./node`, `bin: jde-fixtures`): universal AIS/JAS fakes, synthetic-only fixtures, optional MSW handlers, and capture/drift CLI.
- `packages/jde-orchestrator` (`@tamesystems/jde-orchestrator` + `./studio`, `./analyze`): lossless 19-family Orchestrator Graph IR & codecs, allowlisted `/jderest/studio` read/write client, and optional XState v6 graph analyzer.
- `packages/floor-native` (`@tamesystems/floor-native`, `"private": true` pre-release): React Native hardware bridges (Zebra/Honeywell/ZPL), gated on physical device matrix sign-off.

### Rondo Product Packages & Apps

- `packages/rondo-host` (`@tamesystems/rondo-host` + `./testing`): Rondo compatibility façade re-exporting `@tamesystems/jde-*` plus Rondo-owned `git-provider`, `ai-copilot`, and `ignition-gateway-client`. Never imports `remix/component` or `@tamesystems/rondo-ui`.
- `packages/rondo-packager` (`@tamesystems/rondo-packager` + `./vite`): Node-only Oracle Classic Page zip
  validation, zip writer, git build versioning, Vite plugins, and the reusable E1 Shell iframe
  harness (`startInteractiveE1Shell`, `runInHeadlessE1Shell`, `checkProductionConfig`). Never imports `remix/component`
  or `@tamesystems/rondo-ui`.
- `packages/rondo-ui` (`@tamesystems/rondo-ui`, `./format`, `./links`): Oracle JET Redwood DTCG 2025.10 design
  tokens compiled natively via Kento (`kento.toml` → `redwood-tokens.css` & `src/kento-tokens.ts`, checked
  with Kento WCAG AA/AAA contrast tests, `kento build --check`, and `kento audit` by `pnpm theme:check`), compact desktop ERP & HMI density styles, DVT chart
  palette, and reusable Remix 3 primitives (`PageShell`, `PageHeader`, `Button`, `ActionLink`,
  `Field`, `TextField`, `TextAreaField`, `SelectField`, `LookupField`, `DateField`, `SwitchField`,
  `FilterBar`, `ModalDialog`, `DetailDrawer`, `StateScreen`, `Banner`, `Section`,
  `ScrollingTable`, `StatusBadge`, `Tooltip`, `Icon`). `./format` and `./links` stay free of `remix/component`.
- `packages/rondo-ui-native` (`@tamesystems/rondo-ui-native`, `./renderer`): React Native 0.88 rugged handheld UI primitives
  (`ScanField`, `QuantityField`, `QuantityHero`, `ConfirmPanel`, `GuardedReconcileNotice`, `RecordRow`, `WorkflowFrame`, `TaskSheet`, `SelectControl`, `LookupSearch`, `BatchOutcome`, `DraftStatusScreen`)
  and `<NativeStackRenderer>` built on Kento's native React Native target (`src/kento-tokens.ts`) and `@tamesystems/rondo-stacks/core` (zero `remix/component`).
- `packages/rondo-ignition-web` (`@tamesystems/rondo-ignition-web` + `./runtime`): Ignition 8.3 Perspective browser runtime bridge — thin React `E1StackPlayerBridge` + `E1StackPlayerPerspectiveMeta` (`ComponentRegistry` auto-registration) hosting Remix 3 `<IgnitionStackHost>` / `<StackRenderer viewport="hmi">` unchanged, Perspective `tagInputs` / `writeTag` `StackTagBridge`, Gateway SQLite checkpoint & lock `createIgnitionRuntimeEnv`, dark-theme sync, and inline `444` re-auth modal without unmounting `StackSession`.
- `packages/rondo-ignition-module`: Ignition 8.3 Java 17 / Gradle multi-project SDK module (`common`, `gateway`, `designer`) packaging `E1Stacks-<version>.modl` via `io.ia.sdk.modl` — Perspective `e1.stacks.player` Designer component + `E1StackPlayerModelDelegate` (`TagAllowlistPolicy` + `GatewayTagManager`), `/data/e1-stacks/*` authenticated `RouteGroup` AIS proxy (`AisProxyClient`, RAM-only `AisSessionVault`), SQLite `WAL`+`FULL` durable `CheckpointStore` + station mutex leases, and JUnit 5 safety tests.
- `packages/rondo-orchestrator` (`@tamesystems/rondo-orchestrator`, `./core`): independent JD Edwards Orchestrator Studio Workbench — allowlisted read-first `/jderest/studio` + public AIS adapter across all 19 Studio component mappings, lossless Orchestration Graph IR & round-trip serializer, `@statelyai/graph` + XState v6 (`xstate/graph`) compiler/analyzer (cycle checks, path enumeration, Mermaid & XState exports), cross-`StackSpec` reverse impact & contract drift tracer, local dry-run simulator, and Remix 3 `<OrchestratorStudio />` / `<FlowCanvas />` UI (integrated into `apps/studio` as the **Orchestrations** mode / `?mode=orchestrator`). `./core` stays free of `remix/component` and `@tamesystems/rondo-ui`.
- `packages/rondo-stacks` (`@tamesystems/rondo-stacks`, `./core`, `./scripts`): declarative `StackSpec` v1.2
  schema (multi-target `'e1' | 'android' | 'ios' | 'ignition'`, OPC-UA `tags` / `$tag` / `$tagQuality` / `tagGood` / `writeTag`, `scan`/`quantity` fields, `mobileCardTemplate`), strict-CSP evaluator, `StackSession` (Web Lock / async durable checkpoint + OPC-UA tag quality gate + Gateway disconnect guard + bulk recovery + activity
  log), JDE outcome classifier, preflight linter (`IGNITION_*` rules), patch engine, AI catalog prompt, Mode A JDE
  catalog loader/publisher, CSV/XLSX parser, lazy Psychoscript runner, and `<StackRenderer>`.
- `apps/studio` (`@tamesystems/rondo-studio`): the E1 Stacks visual Studio Workbench (with Android Handheld Preview Simulator) & standalone baked runner.
- `apps/player` (`@tamesystems/rondo-player`): the Mode A single-deploy E1 Stack Player launcher for EnterpriseOne Classic Pages.
- `apps/player-android` (`@tamesystems/rondo-player-android`): the Expo SDK 58 / React Native 0.88 Mode A Android Handheld Player for Zebra & Honeywell scanners (`expo-sqlite` WAL+FULL durability, `expo-secure-store`, AIS token + OIDC PKCE auth, `operator-feedback`, pluggable `ScannerDriver`).
- `apps/web` (`@tamesystems/rondo-web`): the Cloudflare Workers Static Assets SPA hosting the Rondo marketing site (`/`), bundled Markdown docs (`/docs/*`), and live offline-sandbox Rondo Studio (`/studio`).

## Commands

```sh
pnpm install
pnpm dev        # vp dev (apps/studio — E1 Stacks Studio Workbench)
pnpm stacks:dev # vp dev (apps/studio — E1 Stacks Studio Workbench)
pnpm player:dev # vp dev (apps/player — Mode A E1 Stack Player)
pnpm web:dev    # vp dev (apps/web — Rondo marketing, docs & live Studio SPA)
pnpm web:deploy # build apps/web and deploy to Cloudflare Workers Static Assets
pnpm build      # vp build (apps/studio → apps/studio/dist/, entry is home.html)
pnpm run verify # format, lint, types, theme, drift, statecharts, tests across all apps and packages
pnpm run package # verify, build, Chrome smoke, check Oracle's upload rules, zip → release/stacks-classic-page-<version>.zip
pnpm release      # status; `pnpm release patch|minor|major [--rc] [--dry-run]` checks, tags, packages, copies; `finish` completes one
pnpm preview    # vp preview (open /home.html)
pnpm check      # vp check: format, lint, type check across the workspace
pnpm test       # vp test across all apps, packages, and scripts
pnpm run sim    # multi-frame Deterministic Simulation Testing for E1 Stacks bulk recovery
pnpm run smoke  # real Chrome E1 shell smoke test for apps/studio
pnpm run smoke:stacks # real Chrome E1 shell smoke test for apps/studio
pnpm run smoke:player # real Chrome E1 shell smoke test for apps/player
pnpm run smoke:all    # all real Chrome E1 shell smoke tests (Stacks & Player)
pnpm run fuzz:browser # Bombadil-style autonomous LTL browser fuzzer against apps/studio (supports --seed=<n> --steps=<k>)
pnpm run mcp:stacks   # local stdio MCP server exposing @tamesystems/rondo-stacks/core authoring/lint/patch tools
pnpm stack:bake <stack> [--target=e1|android|ios|ignition] # bake a StackSpec into an Oracle Classic Page .zip, standalone Expo/Gradle project, or Ignition 8.3 Perspective .zip
pnpm stack:eject <stack> <slug> [--target=e1|android|ios|ignition] # eject a StackSpec into a standalone Remix 3 app, Expo app, or Git-ready Ignition 8.3 project under projects/<slug>
pnpm run ignition:build # build @tamesystems/rondo-ignition-web + compile/test Java 17 SDK module → packages/rondo-ignition-module/build/E1Stacks-*.modl
pnpm run ignition:test  # run JUnit 5 safety & integration tests for packages/rondo-ignition-module
pnpm run smoke:ignition # real headless Chrome Perspective smoke test (add `-- --docker` to boot inductiveautomation/ignition:8.3)
pnpm e1:shell [page] [--port=4190] # interactive local EnterpriseOne JAS iframe shell (`top.AISProxy` + call log + scenarios)
pnpm run mutation # deliberate breaks; local assertions first, whole-suite fallback
pnpm page:new <slug> ["Title"] # scaffold a new EnterpriseOne Classic Page app under apps/<slug>
pnpm capture:jde --page=<slug> --orchestration=<name> --env=JDV920 --input=reply.json # sanitize & save a live AIS fixture
pnpm run check:jde-drift # verify captured AIS fixtures under fixtures/jde/ against production classification
pnpm run check:statecharts # verify XState v6 model sources and formal protocol invariants in docs/models/
pnpm run theme:generate    # compile root kento.toml with Kento → redwood-tokens.css, rondo-ui/src/kento-tokens.ts, & rondo-ui-native/src/kento-tokens.ts
pnpm run theme:check       # run kento check, lint, WCAG AA/AAA test, build --check, and zero-baseline kento audit
pnpm run theme:audit       # audit all UI source files against Kento tokens (zero findings allowed)
```

Every command is built to work on Windows and Linux as well as macOS, and CI runs both, but nothing
has run on Windows yet. On Windows, build from a local NTFS drive with git on the terminal's PATH. `.gitattributes` keeps LF line
endings, and tests format numbers in English whatever the machine's locale (`scripts/test-locale.ts`).

## Docs

- `docs/ROADMAP.md` is the forward-looking Rondo roadmap covering the 5-level gentle slope, unshipped backlog items, and open product/rollout decisions.
- `docs/ARCHITECTURE.md` is the map: the boundary, the code map and dependency order, the runtime
  flows, and where state lives. Update it when a flow or a dependency changes.
- `docs/DESIGN.md` is the interface brief: principles, tokens, and the review rubric.
- `docs/ECOSYSTEM_PACKAGES.md` is the architecture spec and progress tracker for the public `@tamesystems/*` SDK packages.
- `docs/JDE_CLASSIC_PAGES.md` is how the EnterpriseOne Classic Page host works, with sources and what is still unverified.
- `docs/TESTING.md` is what each test level establishes, the rules for a test, and what is unproven.
- `docs/RELEASING.md` is versions, `pnpm release`, and recovering a release.
- `WRITING_STYLE.md` is operator-facing copy rules (enforced alongside `e1-rules/operator-copy-hygiene`).

## Where things go

`docs/ARCHITECTURE.md` has the code map. When changing something:

- `packages/rondo-host` (`@tamesystems/rondo-host`) holds `assert`, `assertNever`, error helpers, the EnterpriseOne host/HTTP transports, AIS v2/v3 servlets (`ais-services.ts`), `/discover.ais` + `/capabilities.ais`, and dev proxy env parsing.
- `packages/rondo-stacks` (`@tamesystems/rondo-stacks`, `./core`, `./scripts`) owns `StackSpec`, strict-CSP `eval.ts`, `classifyJdeOutcome`, `StackSession` (Web Lock + durable recovery ledger), preflight linter (`lint.ts`), Mode A catalog (`jde-catalog.ts`), and `<StackRenderer>`.
- `packages/rondo-packager` (`@tamesystems/rondo-packager`) and `scripts/` hold build, zip validation, E1 Shell harness, and release tooling. `release.ts` takes a `Tools` object, so its tests run against real temporary git repositories with the slow steps faked.

## Environments

- Embedded in EnterpriseOne: calls `top.AISProxy.callOrchestration` (AIS v1) and `top.getUserId`.
- `vp dev` without config: offline mock (rows containing `FAIL` fail, `LONGFAIL` gives a long
  error). `?no-services` previews an empty catalog; `?slow` holds requests open for 3 seconds.
- `vp dev` with `.env.local` (see `.env.example`): AIS via a dev-server proxy that adds Basic auth
  server-side. Never put credentials in `VITE_*` variables; those are bundled.
- `VITE_LEARN_URL` / `VITE_PROCESS_DOCS_URL`: header documentation links, set at build time.

## Conventions that keep changes local

- All design tokens (colors, light/dark/high-contrast themes, desktop/HMI density axes, type sizes, spacing, radii, shadows, and z-index layers) originate in `packages/rondo-ui/tokens/*.tokens.json` and compile natively through Kento (`kento.toml` via `pnpm run theme:generate`, verified by `pnpm run theme:check` — `kento check && kento lint && kento test && kento build --check && kento audit` with zero baseline — `scripts/architecture.test.ts`, and `@tamesystems/kento/lint`). Never hardcode raw colors, font sizes, or z-index layers anywhere in UI packages, or hand-typed token scales in `styles.ts` or `theme.tsx`.
- Code follows the TigerStyle rubric, with these repository settings: 150 lines per
  function (JSX render bodies run long), and `any`/`!` allowed in tests only. Elsewhere an invariant
  goes through `assert` in `assert.ts`, and an exhaustive `switch` ends in `assertNever`.
- User-facing copy is kept on one line, even past 100 columns, so it stays searchable.
- `xlsx` comes from SheetJS's own CDN because its npm package stopped receiving releases at 0.18.5;
  the lockfile pins the tarball's integrity.
- Parse external data once, where it enters, then trust the type. `remix/data-schema` covers shapes
  Rondo knows (specs, catalog rows, the run record). Execution responses don't get a schema: each
  orchestration defines its own, so `classifyJdeOutcome` is their parse step and keeps the raw body.
- New states go in the owning union or table: `ROW_STATUSES`, `PHASES` (which `RunState` derives from),
  `EXPORTS`, `LOOKUPS`. The `SETTLED` status table and `LookupFixtures` make a missing entry
  a compile error, but not everything is forced: a new row
  status still needs a decision about what produces it, and `decideOutcome` treats anything short of
  every row succeeding as needing a look, never as success.
- `Operation` in code, "service" only in user-facing copy. The run record is the "ledger" in code,
  because "record" means an input row (`DataRecord`). Each vertical's `testing.ts` holds its doubles
  and fixtures, which production code doesn't import.
- Session state is replaced, not cleared. Async work checks it still belongs to the session.
- Test doubles and the offline mock answer lookups through `lookupResponse` in `fake-client.ts`, so the
  production `Lookup` contract holds only what the app reads. The mock's
  `LookupFixtures` must be complete, so a new lookup is a compile error there; tests supply only
  the lookups they use, and an unexpected call throws.
- Assert user-facing wording in the tests of the module that owns it, not in app-level tests.
- Lint enforces `complexity`, `max-lines-per-function`, `no-nested-ternary`, `no-console`
  (except `console.error`), and promise and switch checks. Fix the cause rather than disabling.

## State machines & model-based testing (XState v6)

- Flat submission and page lifecycles use `xstate/fsm` (`setup(...).createFSM(...)`, ~1 KB, pure
  `transition(state, event)` without the actor runtime) so state graphs stay declarative and
  visualizable (see `packages/rondo-stacks/src/session-fsm.ts`). Reach
  for full `xstate` v6 (`createMachine`, `createActor`) only when a workflow genuinely needs
  hierarchical/parallel states, timers, or invoked actors.
- Model-based and property-based tests use `@xstate/test` + `fast-check` (see
  `packages/rondo-stacks/src/stack-session.model.test.ts`). Formal multi-frame lock/ledger protocol
  rules live in `docs/models/stacks-bulk-protocol.json` + `stacks-bulk-protocol.rules.json` and run via
  `pnpm run check:statecharts` (part of `pnpm run verify`).
- Optional dev-only live visualization: set `MBT_VIEWER_URL=http://127.0.0.1:5173` while running
  `.agents/skills/model-based-testing/scripts/coverage-viewer.mjs`, or set `VITE_STATELY_INSPECT_URL`
  during `vp dev` (`stately-inspect.ts` is stripped from production builds via `import.meta.env.DEV`).
- `xstate` and `@xstate/test` are pinned to exact v6 beta versions in `pnpm-workspace.yaml`
  `catalog:`; read `./.agents/skills/xstate-v6/SKILL.md`, `./.agents/skills/model-based-testing/SKILL.md`,
  `./.agents/skills/stately/SKILL.md`, `./.agents/skills/state-management/SKILL.md`, and
  `./.agents/skills/inspect-app/SKILL.md` (along with `node_modules/xstate/docs/`) before authoring
  machines, state reviews, or model-based tests (use object/function transitions only, never bare
  string targets).

## Remix notes

Read `./.agents/skills/remix/SKILL.md` and `node_modules/remix/INDEX.md` before using unfamiliar
Remix APIs. Ignore server-only parts (asset server, `remix/node-*`, render middleware HTML). Component tests need a DOM, so they use
`// @vitest-environment happy-dom`. Tests import from `vite-plus/test`.
