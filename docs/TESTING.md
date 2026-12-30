# Testing Rondo

The tests exist to give trustworthy evidence that Rondo reports true outcomes and never causes a
double entry. Count and coverage aren't goals. A test earns its place by failing when a behavior that
matters breaks, so a test that can't fail that way should be deleted, not kept.

## What each level establishes

| Level | Run with | Establishes | Doesn't establish |
| --- | --- | --- | --- |
| Pure modules (`*.test.ts`) | `pnpm test` | Classification, planning, parsing, limits, summaries, the ledger format. | Anything about a real host. |
| Whole app (`apps/*/app/**/*.test.tsx`) | `pnpm test` | The workflow as a user meets it, in happy-dom against a controllable EnterpriseOne double: what's sent, in what order, what's shown, what's downloaded, what survives a lost page. | Real browser behavior: module loading, real locks, real compression streams. |
| Browser component & storage (`*.browser.test.ts`, `*.browser.test.tsx`) | `pnpm run test:browser` | Real Chromium CSS layout, `@layer`/`@container`, `getBoundingClientRect`, continuous 40–150% drag/zoom/pointer geometry, focus order, `ResizeObserver`, and real Chromium IndexedDB journal & blob-store conformance (`indexeddb-conformance.browser.test.ts`, `blob-store-indexeddb.browser.test.ts`). | EnterpriseOne itself or non-Chromium engines. |
| Package (`scripts/*.test.ts`) | `pnpm test` | The zip meets Oracle's documented upload rules. | That a real server accepts it. |
| Versions and releases (`packages/jde-classic-page/src/build-version.test.ts`, `scripts/release.test.ts`) | `pnpm test` | The version git gives a build, and that a release package is never replaced. Against real temporary git repositories, with only the checks, build, and package faked: what a release refuses, which commit it tags, that a failure before the zip is saved takes the tag back, and that `finish` recovers and copies without ever replacing a file. | Windows, a real network share, or OneDrive: no release has run on them. |
| Real Chrome (`scripts/smoke-stacks.ts`, `scripts/smoke-player.ts`, `scripts/smoke-ignition.ts`) | `pnpm run smoke` / `smoke:stacks` / `smoke:player` / `smoke:all` | Built pages load from deep paths behind stand-in E1 shells, deflated `.xlsx` workbooks import (including lazy SheetJS), Web Locks hold across frames, run records survive iframe removal, exports and browser-baked Classic Page `.zip` archives reach disk and pass Oracle's rules, `?stack=` deep-links work, and with no host nothing can run. | EnterpriseOne itself: the shell is a stand-in. |
| Deterministic browser qualification (`scripts/browser-ltl.ts`, `scripts/browser-qualify-client.ts`) | `pnpm run qualify --full`, `node scripts/browser-ltl.ts --verify-digest` | Fixed named scenarios (`studio-run`, `studio-design` clicking the docked live preview write with explicit `docked preview blocked live call to DEMO_ORCH_ADDRESSBOOKUPDATE` postcondition, `preview`, `orchestrator`, plus `held-preparation` and `post-accept-mid-write-branch-change` against the built Classic Player) over one invocation-scoped Studio receipt with pre-mount error listeners, exact-match read allowlists over transport-observed outbound intents (fake JAS `AISProxy.callOrchestration`/`callService` and `fetch` channels; no production hooks), explicit request/reply/preparation barriers, and pre/post-action state checks: the built Classic Player serves a branch-lock fixture stack through the fake JAS catalog, and real UI selection asserts the on-screen branch selector is disabled and refuses a change while a preparation read is held or a write is in flight, the wire log carries zero writes to any other branch, and after settlement the selector allows a branch change whose subsequent write carries the new branch; the built Studio dist is scanned for qualification test sentinels (`e1:operating-context`, `__RONDO_QUALIFY`, `__RONDO_INTENT_PROBE`); seeded random-seed exploration runs non-blockingly (`.github/workflows/browser-fuzz.yml`, `pnpm run fuzz:browser` / `fuzz:orchestrator` with `--explore`, positive `--seed`/`--steps`, non-vacuous `scripts/ltl.ts`). | Live AIS replies or non-Chrome engines. |
| Model-based & formal protocols (`*.model.test.ts`, `docs/models/durable-effects-protocol.json`) | `pnpm run check:statecharts` & `pnpm test` | Exhaustive edge & randomized `@xstate/test` verification of `StackSession` and `@tamesystems/durable-effects` lifecycles, formal durable claim/settle/reconcile/quarantine/post-crash-commit protocol invariants (`durable-effects-protocol.json` with AST-verified `file#exportName` citations), plus strict `native-conform.mjs` production trace-replay conformance (`packages/durable-effects/src/protocol-conformance.test.ts` [memory, `node:sqlite`, and cross-handle KV + shared `LockManager`] & `packages/rondo-stacks/src/protocol-conformance.test.ts` over `createTracingJournalStore` with honest persisted-record projection, ordered low-level `ProtocolBoundaryFact` capture with attempt & request IDs, independent `isRemoteCommitted(attemptId)` distinguishing pre-crash vs. post-crash remote commits, store-port ownership observation enforcing final release even on empty `expect.context`, and discriminating negative controls including duplicate-send rejection). | Host behavior outside the modeled assumptions. |
| Deterministic simulation (`packages/rondo-stacks/src/simulation.test.ts`) | `pnpm run sim` (or `SEED=<n> RUNS=<k> pnpm run sim`) | Unified multi-frame seeded DST with virtual clock, shared Web Locks, `createFaultyJournalStore` claim/settle fault injection, independent remote JDE commit lifetime (mutations committing after iframe unmount or lost reply), freshness-drift & post-unknown reconcile races, and quiescence invariants. | Real browser rendering or live JDE AIS replies. |
| Exhaustive Tier-0 decision tables & `fast-check` properties (`packages/durable-effects/src/{internal-utils,canonical-json}.test.ts`, `packages/jde-wire/src/{reply,grid,servlet-evidence,redact}.test.ts`, `packages/rondo-stacks/src/{wave0-s03-values,wave2-2-compare-freshness,verifiability-phase1-safety,classify.property,r13-a6-file-import.property}.test.ts`, `packages/jde-ais/src/r13-a6-parsers.property.test.ts`, `packages/jde-testing/src/sanitize.property.test.ts`, `r13-a7-*.model.test.ts`) | `pnpm test` (part of `verify`) | Exhaustive finite decision-table enumeration with non-vacuity reachability counters and `fast-check` boundary/injectivity/parity/commands properties across all 24/24 Tier-0 kernels (`jde-wire`: `reply`, `reply-scan`, `grid`, `servlet-evidence`; `durable-effects`: `canonical-json`, `internal-utils`; `rondo-stacks`: `values`, `field-rules`, `identity-key`, `scope-key`, `scan-match-decision`, `approval-decision`, `collections-decision`, `compare`, `project-run`, `execution-envelope-verify`; `jde-orchestrator`: `scenario-count`, `step-kinds`; `rondo-orchestrator`: `step-index`, `flow-tree`, `flow-layout`, `canvas-command`, `effects`; `rondo-ui`: `drag-choice`), plus R13.A6 parser/CSV/trust-manifest/sanitizer PBTs and R13.A7 `fc.commands` editor models. | Code paths outside the tested Tier-0 kernels and modeled properties. |
| Tier-0 AST purity & mutation ratchet (`scripts/oxc-ast.ts`, `scripts/tier0-purity.ts`, `scripts/tier0-purity.test.ts`, `scripts/tier0-executable-purity.test.ts`, `scripts/ast-mutate.ts`, `scripts/mutation-runner.ts`) | `pnpm run mutate:tier0` (`--changed`, `--no-cache`, `--file=...`, `--update-baseline`) | Closed transitive scope-aware allowlist Oxc AST purity gate (with escape-hatch guards in `scripts/tier0-purity.test.ts`) over one shared `ValueDependencyGraph` with `docs/verifiability/tier0-manifest.json` as the SOLE Tier-0 authority (zero shadow purity checks; `WeakSet` excluded; immutable `const` module bindings, no `this` outside `Error` subclass constructors, no locale/constructor property access, unwrapping TS assertions/non-null wrappers, forbidding bare/`node:` built-ins, re-exports, computed/destructured/aliased `Math.random`, dynamic `import()`, and unresolved import edges), frozen-input & repeated/interleaved executable purity tests for every exported function across all Tier-0 kernels, strict per-package test ownership (zero cross-package or `--fallback-dir` kill credit), deepest structured root-cause `Caused by:` classification rejecting `AssertionError`/`fast-check`/`ModelTestFailureError`-wrapped crashes, causeless wrappers, and unhandled errors, fail-closed zero-mutant guard, clean-suite preflight, and exhaustive `oxc-ast-v3` AST mutation over all 23 Tier-0 kernels pinned in `docs/verifiability/tier0-manifest.json` (v2) against the sorted plain-text v4 ledger `docs/verifiability/ratchet-baseline.json` (2,819 total AST mutants: 2,738 killed, 81 crashed, 0 survived; strictly ID-keyed merge-base monotonicity with no file-path fallback, code-point sorting without `localeCompare`, separating behavioral `killedPct` from runtime `caughtPct` and `crashed`, reporting executed vs. cached counts separately, failing on any `compileError`, excluding `ratchet-baseline.json` from cache salt, and caching in `.verifiability-cache/ast-mutants-v5.json`). | Non-Tier-0 UI/adapter code not listed in `tier0-manifest.json`. |
| Handcrafted risk mutation (`scripts/mutation-check.ts`) | `pnpm run mutation` | The suite catches 110 listed plausible breaks across Rondo Stacks, durable checkpoints, offline queue, Ignition locks, Orchestrator Studio guards, host/packager, and releases (classifying kills by deepest root error cause across Vitest, `@xstate/test`, and `fast-check`, rejecting unhandled errors). | Breaks nobody listed. |
| Unified Check Registry & TH3 Qualification (`scripts/check-registry.ts`, `scripts/th3-qualify.ts`, `scripts/check-timings.ts`, `scripts/file-size-ratchet.ts`) | `pnpm run verify`, `pnpm run package`, `pnpm run qualify` (`--full` for release) | Single imported executable check registry unifying `verify`, `package`, `scripts/release.ts`, `scripts/th3-qualify.ts`, and `.github/workflows/ci.yml` (including `mutation --changed`, `mutate:tier0 --changed`, `docs/verifiability/gate-budgets.json` timing alerts, and `docs/verifiability/file-size-ratchet.json` file-size ratchet), building `apps/studio/dist/` once and passing one invocation-scoped v2 build receipt (`--receipt=` / `RONDO_BUILD_RECEIPT`) with unambiguous framed `(path, bytes, sha256)` digests, `gitHead`, and working-tree `sourceFingerprint` freshness verification across isolated sentinel-config checks, Chrome smoke, browser LTL, and Classic Page packaging, plus live structured Tier-0 AST mutation verdicts from `runAstMutation` (never re-reading static baseline JSON) and DST simulation. | Live EnterpriseOne JAS/AIS host verification. |

`scripts/architecture.test.ts` checks the documented module boundaries during `verify`. Browser-entry
tests cover successful mounting, render/task failures, and a missing container. The real-Chrome smoke
check also builds with sentinel dev settings and rejects production assets containing those values.
Both `pnpm run package` and `pnpm release` run the smoke check before saving a zip.

## One effect gateway (R10.1)

Every effect outside Rondo — JDE writes (orchestration, Form Service, Media Object, UBE), catalog publish and rollback, PLC tag writes, label prints, JAS host effects, Orchestrator Studio UDO writes, and Git provider PR writes — must be dispatched only through a gateway module that claims, dispatches, awaits acknowledgement and settles. Today the JDE and label-print gateway is `packages/rondo-stacks/src/durable-write-capability.ts` (`executeIntent`, reached only through a claimed `runDurableEffect` attempt).

`scripts/effect-gateway.ts` AST-scans production source (`apps/**`, `packages/*/src/**`, excluding tests, `/testing` entry points and fixtures) for calls or references to effect transports and compares them with `docs/verifiability/effect-gateway-allowlist.json` (currently ratcheted down to 2 lower-layer `@tamesystems/jde-ais` SDK entries: `reconcile.ts` and `typed-sender.ts`); `scripts/effect-gateway.test.ts` runs this check in `pnpm test` and `verify`. Each allowlist entry names the file, transport symbol, enclosing-function locator, R9 backlog item (or `new`), and a one-line reason. Any unallowlisted call or reference fails, and any stale entry fails, so the allowlist can only shrink. To remove an entry, route that effect through a claiming/settling gateway, run `pnpm exec vp test run scripts/effect-gateway.test.ts`, and delete the now-stale entry from the JSON; never add a new bypass to the allowlist.

Test at the lowest level that represents the risk. The classifier's rules live in `@tamesystems/jde-wire`
and `packages/rondo-stacks/src/classify.property.test.ts`; app tests prove a verdict reaches the user, not each verdict again.

## Rules for a test

- Assert what a user or EnterpriseOne would observe: requests sent, rows shown, files downloaded,
  the stored record. Don't assert private state or how a thing is built.
- Write expected values out. An orchestration name or payload that's imported from the code under
  test can't catch that code being wrong, so contracts with EnterpriseOne are literals in tests.
- A negative check needs a positive control, or it passes on a page that never rendered.
- Wait on what changes (`settle`, `ready`, `vi.waitFor`), never a delay. `settle` sees the page and
  the requests, not other work: to prove something didn't happen after hidden async work, wait for that
  work to finish first.
- Time limits catch hangs and nothing else. No test asserts on elapsed time.
- A double behaves like the thing it stands for. Replies arrive in a later task, as real ones do,
  and `createLockManager` refuses the calls Rondo must not make.

`remix doctor` assumes a router-based project and warns about the intentionally absent `app/routes.ts`.
Rondo uses the documented standalone component root; do not recreate a router to silence that warning.

## Flaky tests and quarantine

Flakes are defects. A test that passes or fails depending on file order, timing, or another test is
broken evidence, so fix the cause: consume a leftover event or listener, dispose component roots,
restore patched globals, or isolate the state that leaked. Never hide a flake with sleeps, automatic
retries, or a weaker assertion.

Every test file runs in its own isolated environment (`isolate: true` in `vite.config.ts`). Locally,
`pnpm test` keeps deterministic file order. In CI, the `unit-tests` step shuffles test-file order and
prints the seed plus an exact reproduction command before running. Re-run a failure with the same
seed and one worker; add `--no-isolate` to check whether a shared-state leak caused it:

```sh
pnpm exec vp test run --sequence.shuffle.files --sequence.seed=<seed> --maxWorkers=1
pnpm exec vp test run --sequence.shuffle.files --sequence.seed=<seed> --maxWorkers=1 --no-isolate
```

`RONDO_TEST_SEED=<seed>` runs the registry's unit-test step locally with that seed; setting `CI`
enables a fresh random seed. The seed is printed before the step and by the test runner.

A flake may be quarantined only with a named owner, a tracked issue, and an expiry within 7 days. A
quarantined test is reported as **not proven**, never as passed, and blocks release until the defect
is fixed or the test is removed. M1–M11 evidence can never be quarantined.

## Mutation check

`scripts/mutants.ts` lists deliberate one-line breaks to the code where being wrong is expensive:
classification, stopping a run, the ledger, session gating, import refusals, limits, transport, build
versions, and releases.
`pnpm run mutation` starts with a passing whole-suite baseline, then applies each break in a
throwaway copy. It first runs tests in the source file's directory. A named local assertion failure
is sufficient evidence; a survivor, crash, or inconclusive local run falls back to the whole suite.
The full sweep takes minutes, so it isn't part of `verify`. `.github/workflows/mutation.yml` configures
a weekly and manual sweep when this repository is hosted on GitHub with Actions enabled; a local clone alone
does not run scheduled jobs.

`pnpm run mutation --changed [ref]` selects mutants in changed source files since the given commit,
or the nearest reachable release tag by default. It includes uncommitted and untracked files. Test,
test-helper, tooling, dependency, or Vite configuration changes select the full list, because they can
weaken assertions across the app. Before the first tag it also runs the full list. Documentation-only
changes select none. This is a delivery gate in `pnpm release`, before tagging; it supplements the full
sweep rather than proving unchanged code or dependencies are safe. A name filter still works, for
example `pnpm run mutation 'plan:'`.

A kill needs a named test that failed on an assertion, and the run prints which one. A timeout, a crash,
or a file that wouldn't load is inconclusive, because a non-zero exit alone proves nothing. It has happened:
`mutants.test.ts` once failed on every applied mutant and reported a false clean sweep, which is why
it's left out of the copy, and why a surprisingly perfect result deserves suspicion.

It exits non-zero on a mutant that survives, is inconclusive, or no longer applies. A survivor is a
missing test unless the change has no observable effect, and then it gets an `equivalent` field
saying why. A break that only a production `assert` stops gets a `crashes` field naming that assert's message, and
any other crash still needs attention.
A refactor that moves mutated code fails `scripts/mutants.test.ts`, so the list can't go
stale unnoticed. The list is written by whoever writes the tests, so it measures listed risks, and
it stops at the first failure, so a named kill may not be the test that targets that risk.

Add a mutant when a bug gets past the tests, or when adding a rule whose failure would be costly.

## Continuous Verifiability Ratchet & TH3 Qualification

Inspired by SQLite's TH3 split between fast public core checks and exhaustive release qualification:

- **Public PR Ratchet (`pnpm run verify` + `pnpm run qualify`):** driven by the unified check registry (`scripts/check-registry.ts`), running formatting, linting, types, Kento design-token checks, scope-aware allowlist Tier-0 AST purity (`scripts/tier0-purity.ts`), formal statecharts (`pnpm run check:statecharts`), all Vitest/decision-table/model/property suites, and diff-scoped `oxc-ast-v3` Tier-0 AST mutation (`pnpm run mutate:tier0 -- --changed`, using the pushed commit range `GITHUB_EVENT_BEFORE` in CI, enforcing merge-base ceiling monotonicity and kernel-removal checks keyed by stable kernel `id`, and cold sweeping on unknown ranges or toolchain/`ratchet-baseline.json` edits) against the plain-text sorted JSON v4 ledger in `docs/verifiability/ratchet-baseline.json`, reporting live runner verdicts (executed vs. cached) directly.
- **Exhaustive Release Qualification (`pnpm run qualify --full`):** runs a cold (`--no-cache`) Tier-0 AST mutation sweep across every pinned kernel, multi-seed DST (`pnpm run sim`), a single Studio build recording its immutable `dist/` SHA-256 digest, Chrome smoke + isolated sentinel-config check (`--verify-digest`), the built Classic Player, and the fixed non-vacuous real-Chrome deterministic browser scenarios against that same invocation-scoped receipt (`--verify-digest`).
- **Scheduled random-seed browser fuzzing (`scripts/browser-explore.ts`):** deterministic scenarios remain the release gate; seeded exploration runs automatically with a fresh random seed via `.github/workflows/browser-fuzz.yml` (daily cron plus `workflow_dispatch`) and non-blockingly per PR in `.github/workflows/ci.yml` (`continue-on-error: true`). Each run prints the seed prominently and writes it to the job summary with an exact reproduce command, and uploads `browser-fuzz-trace.json` as an artifact when it fails. Reproduce a logged seed locally with `SEED=<seed> STEPS=60 pnpm run fuzz:browser` (or `SEED=<seed> STEPS=60 pnpm run fuzz:orchestrator`), or `node scripts/browser-ltl.ts --explore --verify-digest --seed=<seed> --steps=60 --trace=browser-fuzz-trace.json`. **Every fuzz-found failure must be promoted into a new named deterministic scenario** in `scripts/browser-qualify-client.ts` with a fake-page test in `scripts/browser-ltl.test.ts`; never just pin the failing seed.
- **Plain-text git ledgers:** all committed manifests (`docs/verifiability/tier0-manifest.json`, `docs/verifiability/ratchet-baseline.json`) are deterministic sorted JSON for clean PR diffs; fast incremental verdict caches stay local in gitignored `.verifiability-cache/`.

## What's still unproven

Passing tests say nothing about these. Each needs the real system or an owner's decision.

- **Real AIS responses on Tools 9.2.7.2.** `fixtures/jde/` now holds 41 sanitized live Tools `9.2.26.2` captures (including non-SYSADMIN least-privilege reads, `F00950W` HTTP 403 denials, ORCH UDO View Security denials, and Orchestrator Studio endpoints verified by `pnpm run check:jde-drift`), while live captures from the target **Tools 9.2.7.2** environment and real customer orchestration failure, warning, and session-expiry replies remain unproven.
- **`AISProxy` failure behavior.** What the real proxy does on an expired session or server error is
  unknown. Oracle doesn't publish its source. See `JDE_CLASSIC_PAGES.md`.
- **The deployed page.** Served URL, MIME types, CSP, frame depth, and whether EnterpriseOne's frame
  allows downloads come from documentation. The smoke test's shell imitates them; only a run in
  EnterpriseOne settles them.
- **Excel files from real users.** Workbooks in tests come from SheetJS, patched where a case needs
  it. Real Excel exports may differ in ways nobody listed.
- **False failures.** `failure` can be re-uploaded, so calling a success failed could double-enter
  it. Grouped text matching (`FAILED:` at any depth) and `status >= 400` could misread a reply that
  mentions them in passing. Real replies would show whether they do.
- **Whether an empty reply means success.** It's a policy with a test, not a verified fact; capture real AIS replies for each orchestration to confirm.
- **Browsers other than Chrome.** The smoke test runs in Chrome, or in Edge on a Windows machine without Chrome, never in both.
- **Windows.** CI runs the checks, smoke, and mutation jobs on Windows, but no Windows run has happened yet. Whether every Chrome helper process ends with the browser, and whether a timed-out mutation run leaves test workers behind there, are unproven.
- **The release's backup copy.** Copies are tested to a local folder. Whether a real network share honors the no-replace copy, and when OneDrive has really uploaded a copy, are unproven; the command only says a copy is backed up once it shows as synced.
- **Real storage quota.** Quota failures are stubbed, and how many rows fit is an estimate.
