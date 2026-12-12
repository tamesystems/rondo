# E1 Pages Roadmap: HyperCard for JD Edwards Orchestrations

Long-term vision and phased engineering plan for `e1-pages` as a **standalone, HyperCard-style JD Edwards App Builder** where Business Analysts and engineers build, remix, and publish interactive EnterpriseOne apps on top of JD Edwards Orchestrations—targeting both EnterpriseOne Classic Pages and Android rugged handhelds (see `docs/ANDROID_APP_BUILDER_PLAN.md`).

---

## 1. Why This, and Why Now (December 2026)

### The JD Edwards UX gap
Even through JD Edwards EnterpriseOne **Release 25 / 26** (Tools 9.2.9 / 9.2.26, with Premier Support committed through at least 2037), Oracle’s native customization surface has a wide gap in the middle:

| Approach | Strength | Ceiling |
|---|---|---|
| **Native E1 Widgets & Form Extensions** | Fast BA configuration; UDO-governed; supports user inputs and OCI GenAI insight tiles | Boxed into KPI badges, gauges, and simple charts. Cannot express multi-step workflows, master-detail workbenches, conditional forms, or batch-safe writes. |
| **Custom Oracle JET / Classic Pages** | Full layout and workflow freedom inside the E1 session | Requires dedicated frontend engineers, weeks per app, and bespoke maintenance across Tools upgrades. |
| **E1 HyperCard (`e1-pages` Stacks)** | **BA speed + engineer-grade safety + Oracle JET Redwood UX + zero external hosting** | Constrained intentionally to vetted UI primitives and declared JDE orchestrations; complex bespoke apps can still eject to TypeScript. |

### The December 2026 technical convergence
Three shifts make this practical inside EnterpriseOne’s strict constraints today:

1. **Catalog-constrained Generative UI (`A2UI`, `json-render`, `MCP Apps`).**
   Instead of letting an LLM or visual builder emit arbitrary HTML/JS (which breaks CSP, design tokens, and security), tools emit **schema-validated JSON specs** against a closed catalog of host-owned components and actions.
2. **Confined, resumable JS VMs without `eval` or WASM (`anomalyco/psychoscript`).**
   EnterpriseOne Tools 9.2.8.3+ introduces Content Security Policy (CSP), and Oracle’s default `E1PageContentExtensionList` rejects `.wasm` and `.json` files (`docs/JDE_CLASSIC_PAGES.md`). A pure-JS confined bytecode VM gives BAs and AI agents real JavaScript with **zero ambient I/O**, **no `eval`/`new Function`**, and **serializable suspend/resume state**.
3. **Discovery-optional JDE integration (with `/discover.ais` when available).**
   Stacks never rely on `/jderest/v3/open-api-catalog3` or `/jderest/v2/discover`: every Stack works cleanly with explicit or fixture-derived orchestration bindings. When running inside EnterpriseOne, `@tamesystems/rondo-host` can also query `callAISService({}, DISCOVER_SERVICE)` (`DISCOVER_SERVICE = '/discover.ais'`, hitting `/jde/discover.ais`) to list available orchestrations, input formats, and inputs automatically.

---

## 2. Existing Foundations

We are not starting from zero. Between this repo (`e1-pages`) and proven warehouse handheld patterns (`docs/ANDROID_APP_BUILDER_PLAN.md`), most of the hard JDE engineering is already proven:

- **Host transport & packaging (`e1-pages`):**
  - `packages/rondo-host` — same-origin `top.AISProxy.callOrchestration` / `callService` / `top.getUserInfo` bridge, AIS v2/v3 servlets, timeouts, dev HTTP proxy.
  - `packages/rondo-packager` — Oracle Classic Page zip validation (`home.html` + `E1PageContentExtensionList`), deterministic zip writer, git SemVer, and local/headless Chrome E1 Shell (`pnpm e1:shell`).
  - `packages/rondo-stacks` — hardened JDE response classification (`classifyJdeOutcome`), Web Lock mutual exclusion, durable recovery ledger, `xstate/fsm` + formal protocol verification, Media Object + `dataBrowse` lookups, and `pnpm capture:jde` / `pnpm run check:jde-drift`.
- **Oracle JET Redwood DTCG design system & multi-target ERP workflow vocabulary:**
  - `@tamesystems/rondo-ui` compiles Oracle JET Redwood DTCG 2025.10 tokens via Kento (`packages/rondo-ui/tokens/kento.toml`), ready to target both desktop Remix 3 CSS and native Android React Native tokens.
  - Proven warehouse handheld primitives (`ScanField`, `QuantityField`, `ConfirmPanel`, `ReconcileNotice`, durable SQLite checkpointing) inform both desktop cards and the upcoming Android rugged handheld target.

---

## 3. The 5-Level Gentle Slope

Modeled directly on Bill Atkinson’s HyperCard user levels—where viewing an app and modifying it live in the same medium—adapted for JD Edwards Business Analysts and CNC/IT governance:

| Level | Persona | Capability |
|---|---|---|
| **1. Browse** | Operations / End User | Runs a published Stack inside EnterpriseOne (or Android handheld Player). Oracle JET Redwood tokens, 1000px desktop density (or rugged handheld layout), WCAG 2.2 AA, clear status badges. |
| **2. Remix** | Power User / BA | Tweaks copy, column order, labels, default filters, visible fields, or instructions live against captured fixtures or JDV920. |
| **3. Compose** | Business Analyst | Picks 1–5 JDE Orchestrations (via `/discover.ais`, captured fixtures, or manual input), gets an auto-generated starter Card (inputs → table/detail → action), and refines via **visual inspector + AI co-pilot** side by side. |
| **4. Script & Flow** | Technical BA / Citizen Dev | Adds computed fields, validation, and multi-step orchestration logic using confined **Psychoscript** ("Modern HyperTalk") and declarative `xstate/fsm` workflows. |
| **5. Graduate / Freeze** | Engineering / CNC | One-click **Bake to Classic Page `.zip`** (immutable UDO) or **Eject to `apps/<slug>`** as idiomatic Remix 3 TypeScript for git-versioned, mission-critical promotion. |

---

## 4. Target Architecture

```text
  `callAISService({}, '/discover.ais')` (optional) / `capture:jde` fixtures / Manual bindings
                                       │
                                       ▼
        ┌─────────────────────────────────────────────────────────────┐
        │             E1 HyperCard Studio (`apps/studio`)             │
        │  • Orchestration Introspector (inputs, outputs, rowsets)    │
        │  • Visual Canvas + Property Inspector                       │
        │  • AI Co-Pilot (emits schema-validated StackSpec patches)   │
        │  • Live Preview in `e1:shell` + Safety Preflight Linter     │
        └──────────────────────────────┬──────────────────────────────┘
                                       │ validated `StackSpec`
                 ┌─────────────────────┴─────────────────────┐
                 ▼                                           ▼
  Mode A: HyperCard Player                     Mode B: Baked Classic Page (.zip)
  (`apps/player` deployed ONCE)                (Browser/CLI zips `home.html` +
  • Loads `StackSpec` JSON from JDE             `player.js` + embedded `stack.js`*)
    Media Object / F55 table via 2             • Standard UDO upload & promotion
    small catalog orchestrations               • Zero new JDE tables or services
  • Instant BA iteration & role access         • Immutable, version-stamped zip
                 │                                           │
                 └─────────────────────┬─────────────────────┘
                                       ▼
          EnterpriseOne Classic Page Frame (`top.AISProxy`)
          • `@tamesystems/rondo-stacks` Renderer (strictly vetted `@tamesystems/rondo-ui` catalog)
          • Confined scripting (`psychoscript`) + zero-dep structured bindings/predicates
          • Inherited safety (`classifyOutcome`, timeouts, Web Locks, ledger)
```

*\*Oracle’s default `E1PageContentExtensionList` rejects `.json` and `.wasm` (`packages/rondo-packager/src/classic-page.ts`). Baked zips embed the Stack Spec inside a `.js` module so uploads work out of the box without CNC allowlist edits.*

### Anatomy of a `StackSpec` (Data, Not Arbitrary Code)

Validated at load time with `remix/data-schema`:

1. **`meta` & `policy`** — Title, version, owner, capability declaration (`read-only` vs. `mutating`), row/timeout bounds.
2. **`orchestrations`** — Typed bindings declared manually, inferred from captured fixtures, or populated via `/discover.ais`:
   - `name`, `inputFormat` (`inputs` vs. `generic`), `mode` (`query` vs. `mutation`).
   - `resultPath` (e.g., `ServiceRequest1.fs_DATABROWSE_F4201.data.gridData.rowset`), always passing through `classifyOutcome` first.
   - `mutation` orchestrations can never auto-fire on mount; they require explicit user action and opt-in confirmation / reconciliation UX.
3. **`state`** — Typed initial state + derived values.
4. **`cards`** — Named screens composed strictly from the registered `@tamesystems/rondo-ui` catalog (zero raw HTML, zero inline styles, zero unvetted links).
5. **`scripts` & `flow`** — Optional confined Psychoscript handlers and declarative `xstate/fsm` state graph for multi-step workflows.

---

## 5. Component Catalog: Desktop Classic Pages & Handheld ERP Primitives

`@tamesystems/rondo-ui` targets Remix 3 (`remix/component`) for desktop EnterpriseOne frames (1000–1920px), while the planned `@tamesystems/rondo-ui-native` package targets React Native / Expo for Android Zebra/Honeywell rugged handhelds. Both share one **Kento-compiled Oracle JET Redwood DTCG token system** and a unified ERP workflow vocabulary across handheld and desktop.

| Category | Desktop Core (`@tamesystems/rondo-ui`) | Handheld ERP Primitives (`@tamesystems/rondo-ui-native`) | Desktop-Only HyperCard Additions |
|---|---|---|---|
| **Layout & Chrome** | `PageShell`, `PageHeader`, `Section`, `ModalDialog`, `StateScreen` | `WorkContextBar`, `SectionHeader`, `Surface`, `Divider`, `Tabs`, `Stepper`, `WorkflowFrame` | `CardNav`, `DetailDrawer` / split master-detail pane |
| **Data Display** | `ScrollingTable`, `StatusBadge`, `Banner`, `Icon` | `DocumentCard`, `Fact` / `FactList` / `Summary`, `QuantityHero`, `InspectionRow`, `RecordRow` / `ListRow`, `OutcomeNotice`, `BatchOutcome` | `MetricStrip`, `RawJsonDisclosure` (expandable raw AIS reply) |
| **Inputs & Filtering** | `Field`, `TextField`, `SelectField`, `Button`, `ActionLink` | `ChoiceField`, `SwitchField`, `DateField` (`parseCalendarDateInput`), `QuantityField`, `LookupSearch`, `FilterBar` | `FileDropzone` (safe CSV/XLSX parser) |
| **Write Safety & Recovery** | Bulk progress dialog + recovered run banner | `ConfirmPanel`, `ReviewStep`, `StagedSection`, `OutcomeStep`, `ReconcileStep` / `GuardedReconcileNotice`, `DraftStatusScreen`, `FeedbackStack` | Unified `MutationGuard` + batch recovery ledger UI |

### Shared JDE Domain Invariants
Every Stack inherits these non-negotiable rules automatically:
- **Uncertain writes never auto-replay:** Any timeout, unreadable reply, `WARNING`, or mid-flight frame loss settles to `Unconfirmed` / `ReconcileStep`—never silently retried.
- **Leading-zero strings stay strings:** IDs (`Employee ID`, `BranchPlant`, `MCU`, `DOCO`, `KCOO`) are never coerced to numbers.
- **Zero is not blank:** Quantity `0` is a valid entered value, distinct from empty/uncounted.
- **Server-side authority:** Filtering or hiding buttons in a Stack is UX convenience; EnterpriseOne AIS enforces UDO authorization on every call.

---

## 6. Safe Scripting & Expressions: `anomalyco/psychoscript` + Lightweight Predicates

`@hypatiatech/jexl` and `ChromeGG/cel-js` (archived June 2026) are unmaintained, and `filtrex` / `expr-eval` rely on dynamic code generation (`new Function`) that breaks strict CSP. We split Stack logic cleanly into two tiers:

### Tier 1 — Zero-Dependency Declarative Bindings & Predicates (Levels 2–3)
For visibility toggles, disabled guards, column paths, and display formatting where a script VM is overkill:
- **In-house structured JSON bindings & predicates** (modeled on `json-render`’s `$state` / `$item` / `$cond` and small operator nodes: `eq`, `ne`, `in`, `gt`, `lt`, `empty`, `and`, `or`, `not`, plus safe dot-path lookup).
- ~150 lines of pure, zero-dependency TypeScript with exhaustive `switch` + `assertNever`: zero abandonment risk, zero parser attack surface, strict-CSP safe, directly editable via visual property dropdowns, and trivial for an AI co-pilot to emit.
- *(If a human-typed text-formula tier is ever needed without `psychoscript`, active 2026 CEL alternatives are `@marcbachmann/cel-js` and `@bufbuild/cel`.)*

### Tier 2 — Confined Scripting ("Modern HyperTalk", Level 4): `anomalyco/psychoscript`
[`anomalyco/psychoscript`](https://github.com/anomalyco/psychoscript) is a confined, resumable JavaScript bytecode VM designed specifically for untrusted / AI-generated scripts calling schema-described host tools. It is an unusually strong fit for EnterpriseOne:

- **Zero ambient access:** No DOM, `fetch`, `window.top`, timers, `eval`, `Function`, `Proxy`, or `Reflect`. Scripts can *only* call explicitly injected host capabilities (`Host.fn`, `Host.durableFn`)—i.e., the Stack’s declared JDE orchestrations and safe UI actions (`confirm`, `setState`, `navigate`, `exportCsv`).
- **No WASM or native addons:** Runs as a pure JS/TS bytecode VM, avoiding Oracle’s `.wasm` upload restriction and `wasm-unsafe-eval` CSP issues.
- **First-class Suspend & Resume (`toBytes()` / `fromBytes()`):** A multi-step BA script can pause at a `ConfirmPanel` or between orchestration calls, serialize its VM state to `sessionStorage`, and resume cleanly if EnterpriseOne unmounts the iframe when a user switches tabs.
- **Real JavaScript subset:** Supports `async/await`, `for..of`, classes, and generators—far easier for both technical BAs and LLMs than a bespoke DSL.

### Required Verification Spikes for `psychoscript` (Before Locking In)
1. **Browser floor & HTTPS:** `psychoscript` requires Chrome/Edge ≥ 140 (or Firefox ≥ 134 / Safari ≥ 18.2) and a secure context (`HTTPS` / `localhost` for `crypto.randomUUID()`). Verify managed Edge/Chrome fleets meet ≥ 140 and E1 is served over HTTPS.
2. **Bundle footprint:** Measure the minified/gzipped browser bundle impact inside a Classic Page `.zip`.
3. **Non-idempotent write semantics:** Verify how `Host.durableFn` / `Host.fn` behaves across suspend/resume when a JDE mutation was dispatched before frame loss—our wrapper must map an interrupted in-flight mutation to `Unconfirmed` / `ReconcileStep` and **never** auto-replay it.

---

## 7. AI-Assisted Authoring & Safety Guardrails

Because a `StackSpec` is strictly typed over `@tamesystems/rondo-ui` + declared/discovered JDE orchestration contracts:

- **Grounded generation:** The AI prompt is compiled directly from the `@tamesystems/rondo-ui` catalog schema + the orchestration input/output contracts (from `/discover.ais`, captured fixtures, or explicit bindings). It cannot invent JDE field aliases or unstyled HTML.
- **Dual editing:** BAs can prompt (*"Build a Sales Order Hold Release card using `ORCH_GET_HELD_ORDERS` and `ORCH_RELEASE_HOLD`, filter by branch plant, require a reason code before release"*) and immediately click the canvas/property inspector to adjust labels, columns, or defaults.
- **Automated Preflight Linter (gate before Share/Export):**
  1. Every `mutation` orchestration requires an explicit trigger and wires `classifyOutcome` + error/reconciliation UI.
  2. All Psychoscript / predicate expressions parse cleanly, reference only declared capabilities/state, and stay within timeout/output bounds.
  3. No secrets, raw URLs outside allowlists, or unsafe links.
  4. Classic Page zip rules (`classic-page.ts`) pass, plus optional headless Chrome verification (`runInHeadlessE1Shell` in `packages/rondo-packager/src/e1-shell.ts`) confirming zero console errors and clean 1000px layout against fixtures.
- **MCP Server (Power BA & Engineer bridge):** Expose `e1-introspect` + `@tamesystems/rondo-ui` catalog + `StackSpec` validator as an MCP server so users can also build and test Stacks from Claude, Copilot, or T3 Code against captured JDE fixtures.

---

## 8. Phased Implementation Roadmap

### Phase 0 — Environment & Technical Spikes
- [x] **`/discover.ais`, `/capabilities.ais` & `AISProxy` live CDP inspection (Tools 9.2.26.2):** Verified `top.AISProxy.callService` (not `callAISService`), payload mutation behavior, 7- vs 8-arg `runE1App`, single-call `getUserInfo()` profile (`role`, `addressNumber`, `locale`, `dateFormat`, `decimalFormat`, `userTimeZone`, `servicePack`), 15-field `/discover.ais` (175 orchestrations), 40-capability `/capabilities.ais`, and `E1AJAX` silent-drop error paths. Full inventory recorded in `docs/JDE_HOST_SURFACE.md`. *(Still re-verify on 9.2.7.2 if deploying to an older Tools release.)*
- [x] **`psychoscript` browser spike:** Verified `psychoscript@0.16.0` bundles via Vite+ as a lazy-loaded pure-JS chunk (`script-runner-*.js`, zero `.wasm`), passes Oracle’s `E1PageContentExtensionList`, runs in headless Chrome under strict `script-src 'self'` CSP, enforces capability confinement, and round-trips `toBytes()`/`fromBytes()` suspend/resume.
- [ ] **Lighthouse use cases:** Pick 2–3 real BA workflows that are *not* bulk CSV upload (e.g., Lookup + Approve/Release workbench, Guided Entry form, Exception Inquiry + Action) to drive the v1 catalog.

### Phase 1 — Shared Runtime & ERP UI Primitives (`packages/rondo-ui`, `packages/rondo-host`)
- [x] Add optional `/discover.ais` (`DISCOVER_SERVICE`) discovery and `callAISService` support to `@tamesystems/rondo-host` and `pnpm e1:shell`.
- [x] Expand `@tamesystems/rondo-ui` with desktop ERP primitives (`DateField`, `SwitchField`, `FilterBar`, `LookupField`, `DetailDrawer`, `Tooltip`) alongside existing `Section`, `ScrollingTable`, `StatusBadge`, `Banner`, `ModalDialog`, `TextField`, `TextAreaField`, `SelectField`.
- [x] Build Web Lock (`e1-stacks.bulk.<specId>`) and `sessionStorage` recovery ledger for batch multi-row Stack actions (verified via formal statechart model, XState v6 MBT, seeded multi-frame DST, and headless Chrome smoke).

### Phase 2 — Declarative Stack Engine (`packages/rondo-stacks`)
- [x] Define `StackSpec` v1 (`spec.ts`), zero-dependency strict-CSP bindings & predicates (`eval.ts`), shared JDE outcome classification (`classify.ts`), and automated preflight linter (`lint.ts`).
- [x] Build closed `@tamesystems/rondo-ui` `<StackRenderer>` + lazy-loaded confined `psychoscript` runner (`script-runner.ts`) + structured `applyStackPatch` & AI `buildStackCatalogPrompt` (`catalog-prompt.ts`).
- [x] Validate with built-in sample Stacks (`HELD_ORDERS_STACK`, `ADDRESS_BOOK_STACK`) in unit, happy-dom, and headless Chrome strict-CSP checks.

### Phase 3 — Starter Generator, Browser/CLI Zip Baker & Level 5 Eject
- [x] Build 1-click **Starter Stack generator** (`createStarterStack`) from `/discover.ais` or manual orchestration inputs.
- [x] Build isomorphic browser/Node ZIP writer (`@tamesystems/rondo-packager/browser`, `CompressionStream('deflate-raw')`) + CLI **`pnpm run stack:bake`** (auto-omitting the `psychoscript` chunk for script-free Stacks).
- [x] Build **Level 5 Eject** (`pnpm run stack:eject <stack> <slug>`) generating a standalone Remix 3 Classic Page app under `apps/<slug>/`.

### Phase 4 — HyperCard Workbench (`apps/studio`), Mode A Player (`apps/player`) & AI Co-Pilot
- [x] Build `apps/studio` (`pnpm run stacks:dev` / `pnpm e1:shell stacks`): Run Stack + Simulator Bar, New from Orchestration (manual + optional `/discover.ais` + 5 starter templates), Visual Card/Field/Column/Action/Rule/Script Studio with Drag & Drop, Named Snapshots, Paste & Preview AI Patch modal, Deep Preflight Linter, Mode A Publish to Player, and 1-click Classic Page `.zip` export (plus standalone Baked Mode via `./stack.js`).
- [x] Build `apps/player` (`pnpm run player:dev` / `pnpm run player:build`): Mode A single-deploy Classic Page loading role-scoped Stacks from JDE Media Objects / `F55` catalog (`loadJdeStackCatalog`, `loadJdeStackSpec`) with Pins/Recents, Catalog Refresh, and `?stack=<id>` deep-linking.
- [x] Expose `@tamesystems/rondo-stacks/core` catalog, starter, lint, explain, and patch tools via a local stdio MCP server (`pnpm run mcp:stacks`, `scripts/stacks-mcp.ts`).
- [ ] Wire live corporate LLM gateway into an in-app Workbench AI chat drawer once an approved endpoint (Azure OpenAI / OCI GenAI) is chosen.

### Phase 5 — Live JDE 9.2.26 Shell Superpowers (from CDP Window Audit)
- [x] **Host bridge accuracy (`@tamesystems/rondo-host`, `e1-shell`):** Route `callAISService` through real `top.AISProxy.callService` (cloning payloads & normalizing `/dataservice.ais` + `v2`), split 7-arg page-helper vs. 8-arg `top.runE1App` (plus optional UDO/query/UBE/page launchers & `callOrchestrationHandleFiles`), hydrate user profile in one `getUserInfo()` call (`role`, `addressNumber`, `locale`, `dateFormat`, `decimalFormat`, `timeZone`, `servicePack`), and parse `/capabilities.ais` + full 15-field `/discover.ais`.
- [x] **Richer Stacks Studio & Player integration:** Expose extended `$user` profile fields (`role`, `addressNumber`, `locale`, `dateFormat`, `decimalFormat`, `timeZone`, `servicePack`) in Stack expressions, honor `inputs[].required` / `outputs` / `containsContinueOnError` / file transfer metadata in discovery & starter generation, enforce required discovered inputs in preflight lint, and use `getUserInfo().role` + `F95921` roles for Player presentation.
- [x] **Next native shell blocks (Pass 2):** Live `F0005` UDC dropdown fields (`udc: { sy, rt }`), automatic Data Dictionary column labeling via `/jargon.ais`, server-side cursor pagination via `/dataservice/next.ais`, `adhocQueryJSON` & `watchlistId` deep-linking, native `openE1Ube` / `openFastPath` / `openMessageCenter` actions + `syncRecentReports`, native Media Object attachments, live Watchlist & Widget KPI metrics, CafeOne `cafeOneParams` auto-hydration, SSO expired-session detection (`CheckForOracleSSOLoginPage`), outer-shell close guard (`setCloseMainWin`), and `CHP_SP` UDO authority / RTL / accessibility sync.
- [ ] **Follow-up live-schema checks:** Verify exact `sendEmailRequest(emailJSON)` and `sendMeetingInviteRequest(meetingInviteJSON)` payload schemas on a live JDE instance before exposing shell-native email/calendar actions.

---

## 9. Open Decisions

1. **Mode B first vs. Mode A first?** Recommendation: ship **Mode B (1-click Baked `.zip`)** first because it needs zero new JDE tables/orchestrations and fits existing CNC UDO promotion; add **Mode A (Single Player + JDE-stored stacks)** once adoption justifies a small JDE catalog table.
2. **Corporate AI boundary:** Which LLM endpoint can BAs legally send JDE orchestration schemas (metadata, not production business data) to—Azure OpenAI, OCI GenAI (via JDE 9.2.9+), or desktop-only MCP tools first?
3. **Browser version floor:** Confirm managed Edge/Chrome fleets are ≥ 140 for `psychoscript` in Classic Page frames; if older Enterprise LTSB browsers exist in plants, keep zero-dependency structured bindings + declarative actions as the universal baseline (with `@marcbachmann/cel-js` or `@bufbuild/cel` only if typed formulas are needed there) and gate `psychoscript` behind browser capability checks.
4. **First 2–3 lighthouse BA apps:** Identify the highest-pain JDE workflows today so `StackSpec` v1 is shaped by real operator needs rather than speculative abstractions.
5. **Android rugged handheld rollout:** See `docs/ANDROID_APP_BUILDER_PLAN.md` for the phased implementation plan covering direct AIS REST auth (`@tamesystems/rondo-host`), target-aware `StackSpec` v1.1, `@tamesystems/rondo-ui-native`, and `apps/player-android`.
