# Black-Box E2E Architecture (R8)

Agreed 2026-12-15 by Claude Opus 5.5 and Codex GPT-6.2 Sol after two independent proposal/critique rounds. Tracked as **R8** in [`VERIFIABILITY_PLAN.md`](VERIFIABILITY_PLAN.md).

## Goal: one trustworthy answer

The system exists to answer a single question with confidence: **does everything work, and if not, what exactly is broken?**

- **One command per lane.**
  - `pnpm run verify` on PRs.
  - A nightly full run.
  - A scheduled live-drift run in `rondo-qa`.

  Each produces **one confidence report**: either "all N features and M package APIs green", or a list of what is broken, named in product terms (for example, "Publish to PD → Player load: refused, unknown key"). The report also lists every result that rests on an assumed (not recorded or live-verified) fake behaviour.
- **Confidence comes from exactly four properties. Anything that serves none of them is deferred.**
  1. **Completeness.** Every app feature and every exported package API is listed from code and has a passing black-box witness. An item with no witness fails.
  2. **Tests that can fail.** Every journey and package witness has a paired negative control that proves it can go red. A skip counts as a failure. There are no retries. Tier-0 kernels keep their 100% mutation kill.
  3. **Fakes that match reality.** The contract suites that the fakes pass also run on a schedule against live JDE in `rondo-qa`.
  4. **One answer.** The confidence report above.

## Principle

Make failure, variation, assumptions and implementation choices **declared, enumerable and executable**:

- **Failures** are fault windows that the test world can open: lost reply, crash after accept, 444, quota, clock skew, branch switch.
- **Variations** are declared axes: environment, host, JDE profile, role, trust configuration, locale.
- **Assumptions** are fake behaviours that each carry a provenance ID, marked as documented, recorded or assumed.
- **Implementation choices** are cross-component contracts. Every producer emission must be accepted by its routed consumer.

We do not aim for lots of tests.

## Where each part lives

- **`tamesystems/rondo` holds everything hermetic, in the same commit as the code it gates:**
  - the World;
  - the journeys;
  - the contract matrix;
  - the port and lint rules;
  - the dist scan;
  - the PR gate.
- **`tamesystems/rondo-qa` (private) holds everything that touches real systems or private data:**
  - the fake contract suites run against live JDV920/JPS and the real Ignition `.modl`, on a schedule;
  - private and customer-shaped captures;
  - Android device and Zebra/Honeywell hardware lanes.
- **The two are linked by a contract suite that `rondo` publishes.** It runs against any endpoint. When the fake and the real system disagree, the result is a reviewed contract failure that names the behaviour.

## Boundary

- The system under test is the **byte-verified build-receipt artifacts**: Studio, Player, the Ignition UMD, and Studio's downloaded Mode B ZIP, served unchanged.
- Tests drive Playwright on system Chrome.
- Tests observe:
  - accessibility roles;
  - downloaded files;
  - the World's public wire log and state;
  - behaviour after reload or crash.
- **Forbidden:**
  - importing app internals (enforced by an `e2e/**` import allowlist);
  - `page.evaluate`, except for geometry checks;
  - fault flags or globals inside the app.

## World: `packages/e2e-world`

- An in-process HTTP fake for:
  - AIS;
  - the JAS host / `AISProxy`;
  - the catalog plus F00165 Media Objects;
  - the Ignition Gateway.
- It is **stateful** and **strict**: any unexpected request fails the test.
- It never signs or parses envelopes itself; signing test vectors come from an independent oracle.
- It records accept, commit and reply as separate events.
- Each behaviour carries a provenance ID, and the reports say which journeys depend on assumed behaviour. This replaces the hand-written "still unproven" list in `docs/TESTING.md`.

## Storage

The rule is to use the cheapest storage that can still produce the failure being tested.

- **Browser, default:** a fresh `newContext()` per case, using production IndexedDB and Web Locks. A renderer crash reopens in the same context.
- **Browser, whole-process death:** a persistent profile on tmpfs (`/dev/shm`), used only for those journeys.
- **Node fast-sim:** a shared, strict in-memory `CasKv` with an explicit strict journal, ownership, locks and clock. It is **not** `createMemoryStackRuntimeEnv`, which is best-effort, has no locks and uses the wall clock.
  - Until `CasKv` lands (R6.4d-3 Step 2), use the strict `durable-effects/testing` journal.
- **Every backend** passes one `CasKv` conformance suite.

## Keeping test code out of production

- **Explicit ports.** Safety-critical write ports are required arguments, enforced by a `no-defaulted-port` lint rule. They are composed at host roots.
- **Separate test exports.** Memory factories move out of the production barrel into `/testing` exports.
- **Reachability gate.** A check proves that shipped entry points cannot reach test exports.
- **Dist scan.** The built output is scanned for known sentinels, such as hook names and memory factory names.
- **Proof the gate works.** Re-adding the current `jde-catalog.ts:408-435` memory-journal fallback must fail `verify`.

## Contracts: `rondo-contracts`

- **Declared axes:** environment, host, JDE profile, role, trust configuration and locale.
- **Static check.** For each discriminated wire format, every permitted emission must be accepted by its routed consumer under the declared trust configuration. A non-empty intersection is not enough on its own. This check runs before any browser launches.
- **Witnesses.** Compatibility is claimed only after independent oracle vectors pass and real-byte witnesses pass. Real-byte witnesses check the stored bytes, not the plan.
  - Each supported edge needs one real-byte witness.
  - Each security-critical exclusion needs a refusal witness.

## Tiers

| Tier | What | When |
|---|---|---|
| B | Breadth: one generated witness per app feature and per exported package API (tarball), each with a negative control. | PR gate |
| 0 | Deterministic, barrier-driven journeys. Critical cells are pinned; secondary axes are sampled pairwise. | PR gate |
| 1 | Node fast-sim: the shipped runtime factory plus strict memory CAS, with claim, settle and CAS-ack fault decorators. Seeded. | Deferred (was: PR) |
| 2 | Model-based fast-check `commands` over Playwright and World faults. Invariants: NoDoubleEntry, TruthfulUI, DesignNeverWrites, PDLoadsOnlyTrusted, 1000px, NoConsoleErrors. Minimised seeds are promoted to Tier 0 regressions. | Deferred (was: Nightly) |
| 3 | Temporal checks: `ltl.ts` with bounded `.within(n)`, required antecedent counts and terminal observations, on the same traces. Uses Bombadil's ideas, not the Bombadil binary. | Deferred (was: Nightly) |

## Journeys

| ID | Journey | Bug class caught |
|---|---|---|
| J1 | Empty JPD920 catalog. Studio promotes the stack, the exact Media Object is read back, and a fresh Classic Player with pinned keys runs a distinctive action. The same is repeated on the Ignition host once it exposes deployment trust. The HMAC build is kept as a permanent negative control. | Producer and consumer disagree (today's bug) |
| J2 | PD refuses tampered, unknown-key, unsigned and HMAC payloads, and refuses when pins are missing. Each refusal is paired with a valid pinned v2 run, and refusal must cause zero dispatch. | Fail-open trust |
| J3 | Two revisions, then rollback, then reopen. The catalog pointer and the Media Object must agree. | Split-brain publish |
| J4 | Commit, then the reply is dropped: unknown → reload → reconcile. Exactly one F4211 row results. | Duplicate or lost writes |
| J5 | Design sends 0 writes and Run sends at least 1. The downloaded ZIP then runs unchanged in a clean iframe. | Design leaks writes; export drift |
| J6 | Bulk import with a renderer crash after accept: recovery with no resend. A process-death variant runs on a persistent profile. | Crash recovery |
| J7 | Branch switch before send and after accept, across two tabs. No stale or cross-scope completion. | Stale context |
| J8 | 444 mid-bulk. Dispatch pauses, the user re-authenticates, only known-unsent work resumes, and ambiguous rows are reconciled. | Auth expiry mid-write |
| J9 | Quota exhaustion around a write: no claim means no send, and a restart recovers. Clock skew yields stale, never confirmed. | Storage and time assumptions |
| J10 | Orchestrator export/test with the reply held while the document switches. No stale result is attached to the wrong draft. | Async reply races |

## Feature coverage: every screen and feature has a black-box witness

The ten journeys are the deep failure scenarios. Breadth is a separate, enforced guarantee:

- **The inventory is derived from code, not maintained by hand.** It lists:
  - every Studio screen, modal and panel (`apps/studio/app/stacks/*`), and every Orchestrator Studio feature;
  - every stack block type and action kind (`packages/rondo-stacks/src/spec.ts`);
  - every shipped template;
  - every operator command (`StackSession.executeOperatorCommand`);
  - the Player screens for each host target (Classic Page, Ignition, Android);
  - every `apps/web` page.

  Each item gets a stable ID. When a new screen, block, template or command lands, it appears in the inventory automatically.
- **Breadth tier (PR gate).** Each inventory item gets a generated black-box witness:
  - it renders in the shipped build against the World;
  - it is accessible by role;
  - it produces no console errors and fits the viewport at 1000px;
  - its primary action either works, or is correctly blocked (for example, writes from Design mode).

  Every template is run in Run mode against the World. Witnesses are parameterised, so adding a feature usually means adding fixture data, not a new hand-written test.
- **Coverage gate.** An inventory item with no passing witness fails `verify`, and the failure names the item. A witness whose item no longer exists also fails. This is feature coverage, not line coverage: the anti-goal below forbids line-coverage quotas, not this.
- **Combinations.** The model-based tier (Tier 2) draws its commands from the same inventory, so every feature also takes part in randomised multi-step runs.

## Core packages: confidence at the public API

The published `@tamesystems/*` packages get the same guarantee as the apps, through the boundary their consumers actually use:

- **The inventory is the API Extractor reports** (`packages/*/etc/*.api.md`). Every exported symbol of every entry point is an inventory item, so new exports appear in it automatically.
- **Witnesses are consumer tests.**
  - They install the **packed tarballs** (`ecosystem:pack` / `ecosystem:verify-tarballs`), not workspace source.
  - They import only public entry points.
  - They exercise each export against the World (AIS, JAS, Media Objects), or as pure functions where that applies.
  - Each witness asserts documented behaviour, and has a negative control: invalid input is rejected, and a failure is surfaced rather than swallowed.
- **Gate.** An exported symbol with no witness fails `verify`. A witness for a removed export also fails. This also catches packaging bugs (missing files, wrong `exports` map, ESM/CJS issues), because the tests run against the tarball.
- **Kernels.** Tier-0 kernels keep mutation testing and Z3 as they are today. The confidence report includes their status.
- **Live check.** `rondo-qa`'s live suites, which already consume the published `@tamesystems/jde`, become the live lane of these same witnesses.

## Lanes and budgets

- **PR gate:** p95 ≤ 60 s warm (excluding build), ≤ 120 s added wall time, zero retries. Start with 2 workers and tune from measurements.
- **Nightly shards:** ≤ 15 min each.
- **Target lanes in `rondo-qa`, nightly or at release, with status per target:**
  - the Android APK on an emulator;
  - the real `.modl` two-station lease race;
  - live drift checks.

## Phases (R8 in `VERIFIABILITY_PLAN.md`), ordered for confidence soonest

- **P0:** a minimal World, a contract check for the formats that cross a producer/consumer boundary (signed stack envelope, catalog/Media Object, Classic Page package), and a shipped **red J1**. J1 goes green through Ed25519 plus deployable public-key trust pins.
- **P1:** production-hygiene gates: required safety-critical ports, `/testing` exports, a reachability check, and a dist scan. These fix Studio Publish/Promote/Rollback, which currently fall back to the best-effort memory journal.
- **P2:** completeness.
  - Code-derived **feature inventory** with one generated witness per app item.
  - **Package API inventory** from the API Extractor reports, with tarball consumer witnesses.
  - Both gated in `verify`, with a negative control per witness.
- **P3:** J2–J10 (failure journeys), with the World contract suites and the provenance registry.
- **P4:** reality.
  - The published contract suite runs against live JDE.
  - The real Ignition `.modl` and Android target lanes run in `rondo-qa`.
- **P5:** the **confidence report**: one artifact per lane that rolls up feature, package API, journey, Tier-0 and live-drift status in product terms.
- **Deferred until a concrete gap justifies them:**
  - strict `CasKv` Node fast-sim with storage-level fault decorators (revisit after R6.4d-3 Step 2);
  - nightly model-based and temporal tiers;
  - the full environment × host × profile × locale axis matrix (P0 covers only the boundary-crossing formats).

## Anti-goals

- Line-coverage percentage quotas (feature coverage via the inventory gate is required).
- Sleeps or retries.
- Reading app internals.
- Fault flags in the app.
- Fakes that claim more than their evidence supports.
- Bombadil or Docker in the PR gate.
- Re-testing Tier-0 decision tables at the E2E level.
- Building tiers that do not serve completeness, failability, reality or the single answer.

## Live defects found during the design

These are confirmed against the code.

1. **Promotion signs with HMAC v1 only, but PD players require Ed25519.** The fix is in flight on `t3/ed25519-signing`.
2. **The Classic Player boots with no trust configuration** (`apps/player/app/main.tsx:24`). With pins absent, PD can accept **unsigned specs, and structurally valid v2 specs as unverified** (`spec-signing.ts:306`, `host-controller.ts:149`). That is fail-open. PD must fail closed when pins are missing.
3. **Studio Publish, Promote and Rollback omit the journal and env ports** (`PublishPlayerModal.tsx:237`, `PromotionWizardModal.tsx:330`). The catalog then silently uses a cached best-effort memory journal (`jde-catalog.ts:408-435`). Production publishing writes to JDE with no durable journal.
