# Ecosystem Packages Architecture & Progress Tracker

Living specification and execution tracker for extracting reusable, ecosystem-grade **`@tamesystems/*`** packages from **Rondo** so EnterpriseOne Classic Pages, rugged Android/iOS handhelds, Ignition HMIs, Node CLIs/MCPs, and external JD Edwards projects can share one battle-tested foundation.

> **Decision status:** Approved architectural specification (2026-12-13) with zero open blockers.

---

## Executive Summary & Progress Dashboard

| Wave | Package / Deliverable | Status | Target Runtimes | Runtime Deps | Exit Gate |
|---|---|---|---|---|---|
| **0** | Build, publish, & boundary infrastructure | `[x] Complete` | Repo / CI | — | `scripts/architecture.test.ts`, ESM + `.d.mts` build, Changesets, API Extractor runner, `publint` + `attw`, packed-tarball smokes |
| **1a** | `@tamesystems/jde-wire` | `[x] Built & Verified` | Browser, Hermes, Node | `0` (optional `./zod`) | Zero-DOM `.d.mts`, positive-evidence classifier, sync Standard Schema v1, root + transitive static chunks ≤ 20,480 B gz, 45 tests, 2 `.api.md` + tarball smoke green |
| **1a** | `@tamesystems/jde-ais` | `[x] Built & Verified` | Browser, Hermes, Node | `jde-wire` | Zero-DOM `.d.mts` compile check, REST + OIDC + 10 v2/v3 servlets + `./reconcile` + `./testing`, 38 tests, 14 `.api.md` + tarball smoke green |
| **1a** | `@tamesystems/jde-jas` | `[x] Built & Verified` | Embedded Browser | `jde-ais`, `jde-wire` | Injected `hostWindow` (default `window.top`), `top.AISProxy` + CafeOne + launchers, 31 tests, 1 `.api.md` + tarball smoke green |
| **1a** | `@tamesystems/durable-effects` | `[x] Built & Verified` | Browser, Hermes, Node | `0` (optional adapter peers) | Atomic claim + revision-checked settlement, fail-closed `best-effort` guard, 59 tests, 5 `.api.md` + tarball smoke green |
| **1a** | `@tamesystems/jde-classic-page` | `[x] Built & Verified` | Node | `0` (optional `./vite`) | Classic Page zip validation/writer, `./vite`, `./testing` E1 shell (zero Remix dep), 50 tests, 3 `.api.md` + tarball smoke green |
| **1a** | `@tamesystems/jde-testing` | `[x] Built & Verified` | Universal `.` + Node CLI | `jde-wire`, `jde-ais` | Fakes, optional `./msw`, synthetic-only fixtures, `jde-fixtures` CLI, 19 tests, 3 `.api.md` + tarball smoke green |
| **1a** | `@tamesystems/jde` *(cohesive umbrella)* | `[x] Built & Verified` | Universal subpaths | Wave 1a + 1b + 2 packages | Remix 3-style single-install umbrella (38 subpaths) + `INDEX.md`, zero DOM at `.`, optional peers only, tarball smoke green |
| **1a** | **First-Release Proof** | `[x] Verified (Cross-Repo)` | Classic Page + Handheld Android | — | `packages/jde/src/first-release-proof.test.ts` (6/6) + external React Native handheld repo consuming real `.tgz` tarballs (`jde-wire`, `durable-effects`, `floor-io` — static checks, typecheck, and full unit/UI test suites green) |
| **1b** | `@tamesystems/floor-io` | `[x] Built & Verified` | Browser, Hermes, Node | `0` | Zero-dep scanner/feedback ports & audio/haptic controllers, GS1, quantity, `/zpl`, `/rfid`, `/scale`, `/signature`, `/geo`, **4,064 B gz** (≤ 5,120 B), 107 tests, 6 `.api.md` + tarball smoke green |
| **2** | `@tamesystems/jde-orchestrator` | `[x] Gates 1–3 Verified` | Browser, Node | Offline `.` = `0` (`./studio` uses `jde-ais`; `./analyze` optional peers) | 380 randomized `fast-check` round-trip cases across all 19 JDE component families + `./studio` read/write (Gate 3 verified live on EnterpriseOne Tools `9.2.26.2`, zero residue) + `./analyze`, 56 tests, 3 `.api.md` + tarball smoke green |
| **2** | `@tamesystems/floor-native` | `[ ] Gated (Private Alpha)` | React Native (Android/iOS) | `@tamesystems/floor-io` + RN opt peer | Pre-release `0.1.0-alpha.0` (`"private": true`, `DEVICE_MATRIX.md`); Rondo `apps/player-android` wired; gated on 2nd RN scanner driver consumer + physical Zebra/Honeywell/ZPL device matrix acceptance |
| **2** | `stackspec.schema.json` *(asset)* | `[x] Exported & Verified` | JSON Schema Draft 2020-12 | — | Exported at `@tamesystems/rondo-stacks/schema/stackspec.schema.json` (`packages/rondo-stacks/schema/stackspec.schema.json`), validated against `SAMPLE_STACKS` and starter stacks |

---

## Dependency DAG & Hard Boundary Rules

```text
L3 Product   rondo-stacks · rondo-ui · rondo-ui-native · rondo-orchestrator(UI) · rondo-ignition-* · consumer apps
                │
L2 Optional  jde-jas ──► jde-ais(types)    jde-classic-page (node)    [W2: jde-orchestrator, floor-native]
                │
L1 I/O       jde-ais ──► jde-wire          durable-effects (0 deps)   jde-testing ──► jde-wire, jde-ais(types)
                │
L0 Pure      jde-wire (0 deps)             floor-io (0 deps, W1b)
```

### Non-Negotiable Boundary Rules (Enforced in `scripts/architecture.test.ts`)

1. **No product prefixes on ecosystem packages.** Ecosystem packages use `@tamesystems/jde-*` for JD Edwards contracts and ERP-agnostic names (`durable-effects`, `floor-io`, `floor-native`) for industrial/durability primitives. Product layers (`rondo-*` and external consumer apps) consume ecosystem packages; never the reverse.
2. **Layer 0 has zero runtime dependencies and ES2022-only globals.** No DOM, no Node built-ins, no React/RN/Remix/Zod/XState at `.`.
3. **Framework and library integrations live only behind named subpaths with optional peer dependencies.** Never require Zod, XState, React, React Native, Remix, MSW, or `expo-*` on a package's root `.` entry point.
4. **Zero DOM types in `jde-ais` and `jde-wire`.** Verified in CI by compiling a consumer against the packed `.d.ts` tarballs with `lib: ["ES2022"]` (no `"DOM"`).
5. **No customer or site specifics in shared packages.** Never embed site-specific orchestration names, customer error codes, custom `F55*` table/column constants, concrete `fs_DATABROWSE_*` forms, or captured customer payloads.
6. **Enforce boundaries on packed tarballs, not just workspace source imports.**

---

## Non-Negotiable Safety Invariants

### 1. Wire Semantics & Validation (`jde-wire`)
- **Positive evidence required for both confirmed success and rejection.** Fix Rondo's `classify.ts` treating `{}` as success. Any ambiguous reply, warning, partial failure, HTTP 5xx, timeout, or unreadable body settles to `uncertain` / `unconfirmed`.
- **Bounded, own-property envelope scanning.** Enforce strict limits (`REPLY_DEPTH_MAX = 12`, `REPLY_NODES_MAX = 2048`), `Object.getOwnPropertyDescriptor` property reads, and strict `moreRecords` + `summary.records` grid truncation enforcement.
- **Synchronous Standard Schema v1 at the wire boundary.** `defineOperation` accepts any Standard Schema v1 (`zod`, `remix/data-schema`, Valibot, ArkType, etc.).
  - If `~standard.validate` returns a thenable/promise, throw a branded `JdeConfigurationError` (keeps `fits()` synchronous and prevents hidden I/O inside codecs). Eagerly verify synchronous behavior in dev/test helpers (catching Zod 4 `.refine(async ...)` traps early).
  - **Input vs. output failure asymmetry:** request-side validation failures are clean pre-dispatch rejections (`dispatch: 'not-sent'`). **Any response-side validation failure (or async decode error) on a dispatched mutation MUST settle as `uncertain`, never `rejected`** — a malformed acknowledgement never proves JDE rolled back the write.
- **Cross-copy safe error branding.** Use `Symbol.for(...)` brands and `isJdeError()` type guards instead of relying on `instanceof`.

### 2. Durability & Mutation Safety (`durable-effects`)
- **Atomic claim + revision-checked settlement.** Storage ports must implement atomic claim and compare-and-swap / revision-checked settlement; generic `getItem`/`setItem` key-value pairs are insufficient.
- **Checkpoint-before-dispatch, fail closed.** Fix Rondo's `mutation-journal.ts` returning normally when storage is unavailable. If storage is unavailable, full, corrupt, or the claim/revision check fails, block dispatch and throw `CheckpointWriteError`.
- **Durability tiers are earned by tests, not self-declared.** Adapters advertise `strict` or `best-effort`, verified by `durable-effects/testing` (including kill-mid-commit and concurrent-claim races).
  - **Mutations fail closed on `best-effort` storage by default** unless the caller explicitly sets `allowBestEffortMutations: true`.
  - `./node-sqlite`: built-in `node:sqlite` (zero peer dep).
  - `./indexeddb`: `strict` only with `durability: 'strict'` transactions + Web Lock claim + **origin-scoped key namespacing** (required because all Classic Pages on a JAS server share one origin).
  - `./expo-sqlite`: SQLite `WAL` + `synchronous=FULL` behind an optional peer; remains labeled `best-effort` until the physical Android device matrix passes.
  - **No `localStorage` adapter.**
- **Explicit reconciliation, never automatic replay.** `durable-effects` exposes a callback `Reconciler` returning `confirmed | absent | unknown` (implemented for JDE over `recoveryGrids` in `jde-ais/reconcile`).
  - `confirmed` advances the journal atomically.
  - `unknown` keeps the attempt locked.
  - `absent` **never triggers automatic replay**; it only enables a *new* operator-approved attempt.

---

## Explicitly Excluded from Ecosystem Core

These remain product-owned in Rondo or external consumer applications and must not be extracted into shared ecosystem packages:

- **`e1-session` / universal session singleton:** Workforce identity enrichment, JAS ambient identity, direct AIS tokens, and Ignition Gateway sessions have distinct authorities and lifetimes. Share token/OIDC protocol mechanics in `jde-ais/auth`; keep session state machines deployment-owned.
- **`e1-tokens` (Redwood token package):** `@tamesystems/kento` is already the published build-time token compiler. Redwood (Rondo) and custom product/customer themes are separate brand theme packs, not an ecosystem prerequisite.
- **Cross-framework UI component kits:** Remix (`rondo-ui`), native/mobile component libraries, and React Native `StyleSheet` (`rondo-ui-native`) stay native to their products.
- **`StackSpec` / `StackSession` / `<StackRenderer>` runtime:** Stays Rondo product (`@tamesystems/rondo-stacks`). Only `stackspec.schema.json` ships as a versioned asset once v1.x freezes.
- **Product-specific host & gateway modules:** `git-provider.ts`, `ai-copilot.ts`, `StackRuntimeEnv`, and `/data/e1-stacks/*` Ignition Gateway routes stay in Rondo.

---

## Detailed Extraction Plan & Checklists

### Wave 0 — Packaging, Publishing & Guardrail Infrastructure

- [x] **Architecture boundary rules:** Update `scripts/architecture.test.ts` to enforce that `packages/jde-*`, `packages/durable-effects`, and `packages/floor-*` never import `rondo-*`, `remix`, `xstate`, or DOM globals (except `jde-jas`).
- [x] **Library build pipeline (`vp pack` + `isolatedDeclarations`):** Configure `isolatedDeclarations: true` + `declaration: true` in each ecosystem package's own `tsconfig` (so `vp check` catches TS9007/TS9008 immediately and `vp pack` uses Oxc natively via `dts: { oxc: {}, sourcemap: true }`). Emit compiled ESM-only output (`.mjs` + `.d.mts` + `.d.mts.map` + `.mjs.map`) with stable non-hashed `chunks/[name].mjs`, `sideEffects: false`, workspace `./src/*.ts` dev exports paired with `publishConfig.exports` pointing strictly to `dist/` (never shipping `.ts` source).
- [x] **API governance (`@microsoft/api-extractor@7.61.0`, report-only):**
  - [x] Write a tested `scripts/api-report.ts` (+ `scripts/api-report.test.ts`) runner that reads `package.json#exports` (skipping `bin` entries) and runs pinned `@microsoft/api-extractor@7.61.0` strictly against built `dist/*.d.mts` via `overrideTsconfig` (`skipLibCheck: true`, `lib: ["ES2022"]`, `types: []`).
  - [x] Configure `apiReport: true`, `dtsRollup: false`, `docModel: false`, `tsdocMetadata.enabled: false`; expose `pnpm run ecosystem:api` (CI fails on diff) and `pnpm run ecosystem:api:update` (`--local` updates `etc/<pkg>[.<subpath>].api.md`).
  - [x] Enforce `ae-missing-release-tag` and `ae-forgotten-export` with `logLevel: "error"` and `addToApiReportFile: false` on every package root `.`. On non-root subpaths, prefer zero-byte `export type { ... }` re-exports; if any cross-subpath root warning remains, allow `addToApiReportFile: true` only with a mechanical check in `scripts/api-report.ts` verifying every warned symbol exists in that package's root `.api.md`.
  - [x] Pilot on `@tamesystems/jde-wire` (`.` and `./zod`) and `@tamesystems/durable-effects` (5 entry points) — all 7 `.api.md` baselines generated and verified clean.
- [x] **Release & quality gates:** Add `.changeset/config.json` (independent `0.x` versions until wire contract freezes; any `.api.md` change requires a Changeset, and removing/changing an `@public` signature requires at least a minor bump in `0.x` / major in `1.0+`), `publint`, `attw --profile esm-only`, `expectTypeOf` / `@ts-expect-error` type tests, and bundle-size budgets (`jde-wire` ≤ 20,480 B gz; `floor-io` ≤ 5 KB gz) via `scripts/verify-tarballs.ts`. Each budget covers the published root entry plus every transitively static-imported chunk, summing each unique file's gzipped size once (shared chunks count once) and failing when a referenced chunk is missing. `scripts/check-changeset-bumps.ts` enforces the bump policy in `ecosystem-release.yml` with a conservative per-declaration API report diff (added exports require at least minor; changed/removed exports require minor below 1.0 and major at 1.0+).
- [x] **Packed-tarball consumer smoke harness:** Automate installing packed `.tgz` artifacts (never workspace links) into 3 minimal smoke targets compiled with **TS 7.0.2 + `skipLibCheck: false`** (authoritative type-correctness gate):
  - [x] Plain Node CLI (`NodeNext`, `lib: ["ES2022"]`, `types: []`, DOM disabled) — automated in `scripts/verify-tarballs.ts`
  - [x] Vanilla EnterpriseOne Classic Page (Vite + `@tamesystems/jde-classic-page/vite` + `@tamesystems/jde-jas` + `@tamesystems/jde-wire`, zero Remix/Rondo) — automated in `scripts/verify-tarballs.ts`
  - [x] Metro / Hermes mobile-safety reachability check (zero `node:*` imports across all 58 mobile subpaths) + external Expo/React Native consumer repo consuming packed `.tgz` tarballs — automated in `scripts/verify-tarballs.ts` and verified end-to-end
- [x] **CI & release workflow:** Synced `docs/ARCHITECTURE.md`, added `ecosystem:verify-tarballs` to `.github/workflows/ci.yml`, and added `.github/workflows/ecosystem-release.yml` (Changesets + API reports + statecharts + tarball smokes + artifact upload + opt-in npm publish with `--provenance` toggle).
- [x] **Repository & provenance check:** Verified public repo (`tamesystems/rondo`) + GitHub `npm` OIDC Trusted Publishing; all 9 public packages (`@tamesystems/jde` + 8 ecosystem packages) published at `0.1.0` with `https://slsa.dev/provenance/v1` attestations.

> **Rush Stack tooling policy (unanimously agreed 2026-12-13):** Adopt **TSDoc** comment/tag conventions (`@public`, `@beta`, `@alpha`, `@internal`, `@deprecated`) and **API Extractor report-only** (`.api.md`, pinned `7.61.0`, bundled TS `6.0.3` isolated from our TS `7.0.2` toolchain with an exit ramp to TS 7.1 native API / `tsrs` if TS 6.0.3 ever fails to parse emitted `.d.mts`). **Reject** Rush, Heft, API Extractor `.d.ts` rollups/trimming, API Documenter (for Waves 0–2; compare TypeDoc later), `eslint-plugin-tsdoc`, Rig packages, `@rushstack/*` utilities, and Lockfile Explorer in CI (ad-hoc local debugging only).

---

### Wave 1a — Core JDE & Durability Foundation

#### 1. `@tamesystems/jde-wire` (`packages/jde-wire`)
- [x] Unify date, time, Julian (`CYYDDD`), text normalization, and equality codecs from `packages/rondo-host/src/jde-codec.ts` and `packages/rondo-host/src/ais-wire.ts`.
- [x] Implement bounded own-property `extractJdeGridRows` (`moreRecords` + `summary.records` enforcement) and `completeEnvelope` / `isMutationAck` / `isNamedFormAck` positive-evidence predicates.
- [x] Implement exact-keys `defineOperation` (`tuples`/`fields`/`repeating`/`inputs`, `partialCommit`, `recoveryGrids`, `responseBytesMax`) with embedded sync-only Standard Schema v1 support.
- [x] Implement unified bounded `classifyReply(value, policy)` (`ok | warning | error | expired | invalid` + bounded redacted diagnostics) and `classifyMutationOutcome` replacing Rondo's permissive `classify.ts` default.
- [x] Ship `Symbol.for`-branded `JdeError` (`code`, `dispatch: 'sent' | 'not-sent'`, `status`, `businessMessage`) and `JdeConfigurationError`.
- [x] Ship optional-peer `./zod` subpath (`jdeCell`, `jdeGridSchema`, `jdeMutationAckSchema`, `jdeInputSchema`).
- [x] Verify 0 runtime deps, DOM-free `.d.mts`, property tests (`fast-check`), `expectTypeOf` type tests (45 tests passing), `.api.md` reports, and size budget (`root + static chunks = 18,676 B gz` ≤ 20,480 B, shared chunks counted once, missing referenced chunks fail; `scripts/verify-tarballs.test.ts`).

#### 2. `@tamesystems/jde-ais` (`packages/jde-ais`)
- [x] Define transport capability ports (`OrchestrationClient`, typed `JdeSend` + `fits()`, middleware interceptors, `withDeadline`, `withIdentity` cross-`await` guard). Missing transport capabilities fail *before* dispatch.
- [x] Port direct REST transport from `packages/rondo-host/src/ais-rest-client.ts` and `packages/rondo-host/src/ais-json-transport.ts`.
- [x] Extract `./auth` (`ais-auth.ts` token request/validate/logout + `444` detection + `oidc.ts` PKCE/refresh).
- [x] Split AIS v2/v3 servlets into tree-shakeable subpaths from `ais-enterprise.ts`, `ais-services.ts`, and `discover.ts`: `./form-service`, `./app-stack`, `./ube`, `./media-objects`, `./data-service`, `./discover`, `./watchlist`, `./udc`, `./jargon`, `./dev-proxy`.
- [x] Implement `./reconcile` adapter translating `recoveryGrids` read-backs into `confirmed | absent | unknown`.
- [x] Ship `./testing` transport conformance suite (dropped replies, 444 expiry, malformed siblings, truncated grids, missing capability pre-dispatch rejection).
- [x] Verify packed `.d.mts` compiles cleanly with `lib: ["ES2022"]` and no `"DOM"` (38 tests passing, 14 `.api.md` reports + tarball smoke green).

#### 3. `@tamesystems/jde-jas` (`packages/jde-jas`)
- [x] Extract `packages/rondo-host/src/host-client.ts` (`connectHost`, `findHost`, `top.AISProxy`, `getUserId`, app/UBE launchers, CafeOne interconnect) implementing `jde-ais` transport port types.
- [x] Refactor host discovery to accept an injected `hostWindow` parameter (defaulting to `window.top`) so tests run cleanly without patching globals.
- [x] Preserve JAS callback evidence verbatim without fabricating HTTP 200 or business acknowledgements (31 tests passing including full transport conformance suite, `.api.md` + tarball smoke green).

#### 4. `@tamesystems/durable-effects` (`packages/durable-effects`)
- [x] Design zero-dependency core journal & single-record draft durability kernels (`JournalStore` + `DraftStore` / `submitDurably` / `runDurableDraftEffect` / `isNotSentError`) unifying single-draft submission flows and Rondo's `transaction-runner.ts` + `mutation-journal.ts`.
- [x] Define atomic claim + revision-checked settlement storage port, durability tier declarations (`strict` | `best-effort`), and `allowBestEffortMutations` fail-closed guard.
- [x] Define `Reconciler` callback port (`confirmed | absent | unknown`) and versioned persistent record schema with upgrade/quarantine tests for undecodable legacy records.
- [x] Ship `./node-sqlite` (built-in `node:sqlite`), `./indexeddb` (`durability: 'strict'` + Web Lock + origin-scoped key prefixing), and `./expo-sqlite` (WAL+FULL optional peer, initially `best-effort`).
- [x] Ship `./testing` conformance suite covering kill-mid-commit, concurrent claim races, stale revision/lease holders, quota/storage failure, and crash-after-ack-before-settlement (59 tests passing across memory, real `node:sqlite`, IndexedDB, and Expo SQLite).
- [x] Port formal statechart protocol model (`docs/models/durable-effects-protocol.json` + `.rules.json`, 0 broken invariants under `pnpm run check:statecharts`) and XState v6 `@xstate/test` + `fast-check` MBT/DST simulations (`packages/durable-effects/src/durable-effects.model.test.ts` — 100% transition/state coverage on memory + real `node:sqlite` + 40 chaotic DST seeds).

#### 5. `@tamesystems/jde-classic-page` (`packages/jde-classic-page`)
- [x] Extract Node-only Classic Page upload validation (`classic-page.ts`), zip writer (`zip.ts`), `./vite` plugin, `checkProductionConfig`, and `./testing` E1 Shell harness (`e1-shell*.ts`) from `packages/rondo-packager`.
- [x] Verify a vanilla HTML/Vite page packages and passes E1 Shell smoke with zero Remix or Rondo dependencies (50 tests passing, 3 `.api.md` reports + tarball smoke green).

#### 6. `@tamesystems/jde-testing` (`packages/jde-testing`)
- [x] Extract universal fakes (`createFakeHost`, `createFakeOrchestrationClient`, `browseResponse`, `createMockFetch`) and synthetic-only JDE reply fixtures at `.`.
- [x] Put MSW handler factory behind optional-peer `./msw`.
- [x] Unify `capture-jde-fixture` sanitizer and `check-jde-drift` verification into `./node` + `bin: jde-fixtures` CLI (19 tests passing, 3 `.api.md` reports + tarball smoke green).

#### 7. Cohesive Umbrella `@tamesystems/jde` (`packages/jde`)
- [x] Build Remix 3-style cohesive umbrella re-exporting all Wave 1a subpaths (`@tamesystems/jde/wire`, `/wire/zod`, `/ais`, `/ais/*`, `/jas`, `/durable`, `/durable/*`, `/testing`, `/testing/*`, `/classic-page`, `/classic-page/*`) with optional peer deps only (`zod`, `msw`, `vite`, `expo-sqlite`), zero DOM types at `.`, and curated `INDEX.md`.
- [x] Pass Wave 1a in-repo first-release exit criterion proof (`packages/jde/src/first-release-proof.test.ts` — 6/6 tests green across `jde-jas` and `jde-ais` + real `node:sqlite`).

#### 8. Compatibility Façades, Rondo Deduplication & Cross-Repo Consumer Cutover
- [x] Deduplicate `packages/rondo-host` (deleted 17 pre-extraction duplicate source files; delegated `src/index.ts` and `src/testing.ts` to `jde-wire`, `jde-ais`, `jde-jas`, `jde-testing`; retained only Rondo-owned `git-provider.ts`, `ai-copilot.ts`, and `ignition-gateway-client.ts`).
- [x] Deduplicate `packages/rondo-packager` (`-847` net lines onto `@tamesystems/jde-classic-page`, retaining Rondo-specific `android-project.ts`, `ignition-project.ts`, `portal-gateway.ts`, `studio-gateway.ts`, `browser-zip.ts`, `e1-capture.ts`, and browser-safe `classic-page.ts`).
- [x] Deduplicate `packages/rondo-stacks` (`classify.ts` -> `jde-wire`, `mutation-journal.ts` -> `durable-effects`, and all 5 floor codecs `scan.ts`, `label-print.ts`, `peripherals.ts`, `signature.ts`, `geo.ts` `-774` net lines -> `@tamesystems/floor-io`).
- [x] Deduplicate `packages/rondo-orchestrator` (`udo-catalog.ts`, `golden-trace.ts`, `component-codecs.ts`, `graph-ir.ts`, `stately-graph.ts` -> `@tamesystems/jde-orchestrator` & `./analyze`).
- [x] Re-point all 18 moved mutation targets in `scripts/mutants.ts` to the new `@tamesystems/jde-*` implementations (`mutants.test.ts` green with zero retired checks).
- [x] Verify an external React Native handheld repository consuming **packed `.tgz` tarballs** (`tamesystems-jde-wire-0.1.0.tgz`, `tamesystems-durable-effects-0.1.0.tgz`, `tamesystems-floor-io-0.1.0.tgz` — never workspace links) passes all static checks, type checks, and full unit/UI test suites cleanly.

---

### Wave 1b — Platform-Neutral Shop-Floor Primitives

#### `@tamesystems/floor-io` (`packages/floor-io`)
- [x] Extract zero-dependency core ports, codecs, and best-effort feedback controllers (decoupled from `StackSpec`, `EvalContext`, and React Native/Expo):
  - [x] `ScannerDriver` / `ScannerEvent`, `OperatorFeedback` / `DisposableOperatorFeedback`, `createOperatorFeedback`, and `createAudioHapticFeedback` (shared by Rondo's `apps/player-android/src/feedback/operator-feedback.ts` and external handheld apps)
  - [x] GS1/AI barcode parsing, scan-suffix submission and per-rule scan normalization (`normalizeScannedBarcode`)
  - [x] Quantity / UoM input model (`parseQuantity`, `parseQuantityWithRule`, `formatQuantity`, `positiveQuantityMessage`)
- [x] Expose additional pure hardware codecs strictly as isolated zero-dep subpaths: `./zpl` (`label-print.ts`), `./rfid` & `./scale` (`peripherals.ts`), `./signature` (`signature.ts`), `./geo` (`geo.ts`), and re-export under `@tamesystems/jde/floor*`.
- [x] Verify ≤ 5,120 B gz budget (**4,064 B gz**) and zero JDE / React / Remix imports (6 `.api.md` baselines, packed tarball smoke green).

---

### Wave 2 — Gated Ecosystem Extensions

#### 1. `@tamesystems/jde-orchestrator` (`packages/jde-orchestrator`)
- [x] **Gate 1 (Offline IR & Diff):** Extract lossless Orchestration Graph IR, component codecs, serializer, env-compare diff, and golden-trace redaction from `packages/rondo-orchestrator/src/` with zero AIS/Remix/XState/StackSpec at `.`. Passed 380 randomized `fast-check` round-trip cases across all **19 JDE component families**.
- [x] **Gate 2 (Online Read):** Add `./studio` allowlisted read-only client built on `jde-ais` (refuses all write/traversal routes pre-dispatch) + optional `./analyze` subpath (`@statelyai/graph` + `xstate` optional peers), re-exported under `@tamesystems/jde/orchestrator*`.
- [x] **Gate 3 (Writes):** Verified live against EnterpriseOne Tools `9.2.26.2` (`JPS920`, zero-residue `175 -> 175` baseline count, `16/16` inputs & `8/8` multi-step `ServiceRequest` round-trip, live `StudioConflictError`, and `updateTime`-tolerant `reconcileAmbiguousStudioWrite` via `pnpm run ecosystem:gate3 -- --live`) and graduated into `@tamesystems/jde-orchestrator/studio` (re-exported under `@tamesystems/jde/orchestrator/studio`, `packages/rondo-orchestrator/src/studio-write-client.ts` deduplicated to a 1-line façade).

#### 2. `@tamesystems/floor-native` (`packages/floor-native`)
- [x] Scaffold pre-release/gated `@tamesystems/floor-native` (`0.1.0-alpha.0`, `"private": true`, `packages/floor-native/DEVICE_MATRIX.md`, `.api.md` + tarball/Metro smokes green) and re-wire `apps/player-android/src/hardware/*` (`scanner-driver.ts`, `printer-driver.ts`, `camera-driver.ts`) to delegate to it (removing the `@tamesystems/rondo-stacks/core` layering leak).
- [ ] **Release Gate:** Keep `@tamesystems/floor-native` `"private": true` until a second React Native app adopts the `ScannerDriver`/`LabelPrinterDriver` ports and the physical hardware compatibility matrix (`packages/floor-native/DEVICE_MATRIX.md`: Zebra DataWedge, Honeywell, ZPL TCP/BT) passes acceptance.

#### 3. `stackspec.schema.json` (Rondo Asset)
- [x] Export Draft 2020-12 JSON Schema at `packages/rondo-stacks/schema/stackspec.schema.json` (`@tamesystems/rondo-stacks/schema/stackspec.schema.json`) with schema verification tests (`schema-export.test.ts`).
- [ ] Freeze schema version tag when StackSpec v1.x ships publicly.

---

## Decision Log

| Date | Decision | Rationale |
|---|---|---|
| 2026-12-13 | Finalize 7-package Wave 1 (`1a` + `1b`) + 2 gated Wave 2 packages | Establishes clean zero-dep JDE wire & durability foundations usable by Rondo and external JD Edwards apps without leaking product opinions, UI frameworks, or customer contracts. |
| 2026-12-13 | Separate `@tamesystems/jde-jas` from `@tamesystems/jde-ais` | Keeps `jde-ais` `.d.ts` 100% DOM-free for Node/Hermes and isolates 1,181 lines of browser-only `top.AISProxy`/CafeOne code behind an injected `hostWindow`. |
| 2026-12-13 | Synchronous-only Standard Schema v1; response decode errors settle `uncertain` | Preserves synchronous `fits()` encoding and guarantees malformed post-dispatch replies never look like clean JDE rejections. |
| 2026-12-13 | Sequence `floor-io` to Wave 1b | Unblocks the Wave 1a Classic Page + Android handheld durability proof with the smallest possible package surface. |
| 2026-12-13 | Narrow-scope `@microsoft/api-extractor@7.61.0` (report-only) + `isolatedDeclarations: true`; reject rest of Rush Stack | Live test confirmed `tsdown` hashed chunks break naive `.d.mts` diffs while pinned Extractor produces clean `.api.md` reports via `overrideTsconfig`; `isolatedDeclarations: true` enables Oxc native emit; Rush/Heft/API Documenter/Rigs duplicate pnpm 12 + Vite+ or break on TS 7. |
| 2026-12-13 | Add Remix 3-style cohesive umbrella `@tamesystems/jde` on top of Wave 1a packages | Preserves strict per-package boundaries and standalone adoption of `durable-effects` / `floor-io`, while giving JDE apps one install (`@tamesystems/jde/wire`, `/ais`, `/jas`, `/durable`, `/testing`) + `INDEX.md`, zero DOM types at `.`, and keeping native Expo modules (`floor-native`) separate. |
