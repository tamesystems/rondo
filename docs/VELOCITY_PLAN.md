# Faster Stacks primitives (R11)

Accepted by the owner on 2026-12-15. Agreed by Claude Fable 5.2 and Codex GPT-6.3 Astra (signed with amendments, applied). The `jde-wire` size limit of 20,480 bytes in R11.1 is owner-approved.


Checked at `16914a0`. "Measured" means run in a scratch copy this round.

## Decision summary

1. Repair the gates first: Linux CI stops at a package size check, and three tests fail depending on file order.
2. Give every block kind a Studio catalog entry, a shared reference walker and a conformance case.
3. Move only simple display blocks ("leaves") to one definition. Pilot with `banner`; prove it by adding `progress`.
4. Shrink `stack-session.ts` one effect family at a time, through the R10.1 gateway.
5. R9 goes first in shared files. Expand the leaf path only if the experiment passes.

## Resolved differences

| Topic | Fable R2 | Astra R2 | Final | Why |
|---|---|---|---|---|
| File size | Files over 1,500 lines may only shrink | No line caps | A named list: a file joins, at its current size, when its first extraction lands, then may only shrink | 27 files exceed 1,500 lines, and open R9 branches grow `stack-session.ts`. A blanket cap would block them |
| Pilot | `rawResponse` | `banner` | `banner`. Fix `rawResponse` first, separately, as R9 #29 (M4) | A pilot should change no behaviour; `progress` tests "unavailable" |
| References | One `blockRefs` source | Definitions list inputs; `walkStackBlocks` recurses | Astra's. `data-flow.ts` becomes a visitor of the walker | `BLOCK_CHILD_WALKERS` is already exhaustive over kinds |
| Slow gates | Two windows over p95 | Rolling 30-run p95; investigate | Two consecutive 30-run windows over p95 open an issue. Never fails a PR | Wall time is noisy; an issue has an owner |
| Flakes | Cancel the click in cleanup; isolate DOM tests | Consume it in the test; isolate; no production change | Astra's test fix, plus `isolate: true` for all tests | See below |
| Experiment | Two runs per arm; sabotage | One pair; payback | Two runs per arm, payback reported | Two runs can expose a fluke |
| `jde-wire` size | Not raised | Resolve separately | R11.1, first | It hides later safety checks |

**Flakes, measured.** Both reproduce at seed 3 with one worker and no isolation: `TemplateField.test.tsx:159` and `phase9-studio.test.tsx:100`. Consuming the click fixes both. A **third** then appeared: `ed25519-signing-key.test.tsx:105` failed on 3 of 10 shuffled seeds without isolation and 0 of 10 with it. I didn't trace its cause. Full isolation took 18.7 s against 16.3 s (one run each), so separate test projects aren't worth it.

**`jde-wire`, measured.** The root file is about 10.5 KB gzipped against a 6,144-byte limit. It also imports a chunk of about 8 KB that the check ignores, so consumers load about 18.6 KB. `ci-linux` stops at the first failure, so both mutation gates, the simulator, the Player smoke test and the browser fuzzer behind this check don't run on Linux. This comes from the script; I couldn't read CI history.

## Contract

This passed the repo's type-aware lint with two entries, and a misspelled key failed it. Only `fields` is untested.

```ts
// packages/rondo-stacks/src/leaves/: pure; no JSX, clients, actions or children
type BlockInput =
  | { readonly via: 'expr'; readonly expr: BindingExpr; readonly at: string }
  | { readonly via: 'state'; readonly path: string; readonly at: string }

type Projected<V> =
  | { readonly status: 'ready'; readonly view: V }
  | { readonly status: 'unavailable'; readonly reason: string }

interface LeafViews {
  readonly banner: { readonly title: string | undefined; readonly message: string }
}
type LeafKind = keyof LeafViews & BlockKind
type BespokeKind = Exclude<BlockKind, LeafKind>

interface LeafDef<K extends LeafKind> {
  readonly kind: K
  readonly promptSpec: string
  readonly starter: (id: string) => BlockOf<K>
  readonly validate: (raw: Readonly<Record<string, unknown>>, path: string, errors: string[]) => void
  readonly inputs: (block: BlockOf<K>) => readonly BlockInput[]
  readonly project: (block: BlockOf<K>, ctx: EvalContext) => Projected<LeafViews[K]>
  readonly fields: readonly LeafField<K>[] // plain data; Studio maps it to controls
}
type LeafDefs = { readonly [K in LeafKind]: LeafDef<K> }
```

- The `StackBlock` union stays handwritten. Existing descriptor, validator, lint and walker maps narrow to `BespokeKind`, so each kind lives in one place.
- The walker emits `visible` itself; definitions never list it.
- Web and native keep separate, exhaustive renderers sharing `project`.
- Blocks with actions, children or state writes stay bespoke, so a leaf cannot express an effect.

**Actions.** `action-descriptors.ts` stays the authority. Each action lists the `DurableWriteIntent` kinds it may produce, which never authorizes a send. Handlers return a prepared intent and receive no transport. `printLabel` leaves the `host` class. No action kit.

## Ordered work

S is under 150 changed lines, M is 150–500. Lanes: **G** gates, **B** blocks, **S** Studio, **W** writes. One agent owns a lane's shared files at a time. Commit moves separately from behaviour changes. Every item also passes `pnpm run verify`. R9 always has priority. Assign each lettered step separately, preserving dependencies and verify. One owner per shared file across lanes.

| ID | Scope | Files | Gate that proves it | Size | Lane, after |
|---|---|---|---|---|---|
| R11.1 | Count the root file plus its static chunks. Set the `jde-wire` limit to 20,480 bytes, with lead approval. Don't cut reply classification to fit | `scripts/verify-tarballs.ts` and a new test, `docs/ECOSYSTEM_PACKAGES.md`, `docs/ARCHITECTURE.md` | Clean packed smoke passes, shared chunks count once, missing/oversized chunks fail, Linux reaches mutation | S | G, now |
| R11.2 | Consume the post-drop click and assert the next passes; isolate tests; shuffle files and print the seed; document quarantine | `studio/declarative-drag.test.tsx`, `vite.config.ts`, `docs/TESTING.md` | Both drag pairs pass unisolated and phase15→ed25519 passes isolated at seed 3, one worker. Run 20 distinct isolated seeds once during rollout. | S | G, now |
| R11.3 | **R9 #29:** a missing `rawResponse` value says it is unavailable on web and native; a real `{}` still shows | `DataBlocks.tsx`, `NativeStackBlocks.tsx`, `GUARANTEES.md`, new test | Test fails before the fix on both runtimes | S | B, after `r9-d` |
| R11.4 | Record step duration, runner, workers and cache state; upload from CI | `scripts/check-registry.ts`, its test, `ci.yml` | Test covers the record, including a failed step | S | G, after 1 |
| R11.5 | Slow-gate alert (rule below) | New `scripts/check-timings.ts` and test, `docs/verifiability/gate-budgets.json`, scheduled workflow | Synthetic data: one slow window is silent; two open one issue | S | G, after 4 |
| R11.6 | a. Emit reads/writes with locations in IR. b. Consume via walkStackBlocks in lineage, deleting duplicate traversal. | `stack-ir.ts`, `data-flow.ts`, new test | For each changed consumer check exact nested paths including tabs count/selection, submittedAtExpr, visible, chart.rowsPath and rawResponse.valuePath. Preserve selections, row warnings and nested action/orchestration uses. | M | B, after 3 |
| R11.7 | One exhaustive catalog: label, optional short label, icon, category, description, preview, picker entry or hidden reason. Adds Tabs to the picker. a. Catalog and actual Tabs insertion test. b. Replace labels, summaries and preview maps with parity tests. Share plain labels through rondo-stacks/core. Never import Studio from stacks. | New `studio/block-catalog.ts`; `studio-helpers.ts`, `StudioInspector.tsx`, `StudioOutlineRail.tsx`, `CommandPaletteModal.tsx`, `FlowMapView.tsx`, `AdvancedRulesEditors.tsx`, `block-types.ts`, `InspectorParts.tsx`, `BlockMiniPreview.tsx`, `core.ts` | Every kind is offered or explains why not; old maps deleted | M | S, now |
| R11.8 | a. Match handwritten cases exactly to union IDs and reject malformed input. b. Check both runtimes. c. After 6/7 verify actual picker insertion, inspector round-trip and exact lineage. | New `block-cases/*.json`; tests in `rondo-stacks` and `rondo-ui-native`; `wave1-authority.test.ts` | Missing, duplicate or orphan case fails; a blank renderer fails on each runtime | M | B, after 3 |
| R11.9 | Move validator helpers only when shared. Banner uses VALID_BANNER_TONES directly. | New `spec-checks.ts`, `spec.ts` | Existing tests unchanged | S | B, after 6 |
| R11.10 | a. Generate inline schema enum with drift test. b. Register pure banner definition with explicit lint decision and missing-entry probe. c. Share projection across renderers. d. Drive starter and inspector from definition. Run unchanged banner case after each. | New `leaves/`; `spec.ts`, `block-descriptors.ts`, `lint.ts`, `stack-ir.ts`, `StackBlocks.tsx`, `NativeStackBlocks.tsx`, `InspectorParts.tsx`, schema, purity check, `DataBlocks.tsx`, `studio-helpers.ts` | `banner` case passes unedited; removing its entry fails types; an impure leaf fails | M | B, after 7, 8, 9 |
| R11.11 | `pnpm block <kind>`: types plus that kind's cases | `package.json`, new script and test | Unknown kind or zero matches fails | S | G, after 8 |
| R11.12 | Experiment below | Throwaway branches | Result recorded | M | B, after 10, 11 |
| R11.13 | Preflight. Add and test exhaustive action intent metadata and separate print in action-descriptors.ts. Preserve nested and binding-dependent classification. Gate transaction steps separately on exhaustive validation, handling, editing and references. Then migrate individually through dispatchPreparedMutation/executeIntent before extracting handlers. a. Print. b. openE1Ube. c. Email. d. Invite. | New `session-<family>.ts`; `stack-session.ts`, `durable-write-capability.ts`, allowlist | Per intent reject bypasses, restricted modes and destination/identity/revision mismatches. Claim once. JAS booleans and printer handoff cannot confirm success. Settle despite stale UI. Lost acknowledgement blocks conflicts across reload until authorized reconciliation. Delete migrated exceptions. Keep every remaining bypass tied to a numbered R9 item. Test each extraction separately against unchanged traces. | M each | W, after `r9-c`, `r10-1`, `r9-e` |
| R11.14 | Named-file ratchet, starting with `stack-session.ts` | `architecture.test.ts`, small JSON list | Growing a listed file fails | S | W, after 13a and all R9 edits to listed files |
| R11.15 | Overlap independent steps, only if R11.4 data supports it | `check-registry.ts` | Lower median, same step set, no new failures | S | G, after 30 runs |

Catalog publishing stays with its R9 items; `App.tsx` extraction follows, unscheduled. R8 P2 reuses R11.8's case IDs, but its browser witnesses stay independent.

**Quarantine.** Needs an owner, an issue and a 7-day expiry; reports "not proven" and blocks release. M1–M9 evidence can't be quarantined.

**Slow gates.** Initial p95 limits, per runner type with a warm cache: 10 s for `pnpm block`, 60 s for R8 excluding builds, 120 s added wall time, 180 s for the PR gate. When two consecutive, separate 30-run windows exceed a limit, a scheduled job opens one issue for the lead, naming the step and both windows. It closes only with a linked speedup or a lead-approved limit change. Dropping evidence isn't a speedup. R11.11 records focused timings. R11.5a tests window evaluation. R11.5b adds scheduled reporting with a deduplication test after samples exist. R11.15 must preserve receipt checks, failure propagation and single builds.

## Experiment

**Task:** add `progress` ("12 of 40 lines picked"). A missing or unreadable value, or a maximum of zero or less, shows as unavailable, never as 0 or the previous value.

**Setup:** two fresh agents per arm, same model, brief, runner and hidden acceptance tests, at most one day per arm. Baseline is the commit before either R11.6 or R11.7, with R11.1–R11.3 merged into both arms. Treatment is after R11.11. Hidden tests cover nesting in tabs, malformed input, Studio round trip, both renderers, Perspective refusal and zero effects. Pin identical dependency layout. Test label/value/maximum edits, 12 of 40, updates and unavailable transitions.

| Measure | Pass |
|---|---|
| Production files touched including generated schema | At most 8 in total, at most 5 existing handwritten |
| Hidden acceptance failures when the agent says "done" | 0 |
| Sabotages caught by name: blank native renderer, dropped reference, missing catalog entry | 3 of 3 |
| `pnpm block progress`, 30 warm runs | p95 under 10 s |
| Median active time through review | At least 30% lower |

Also report test and tooling edits, and payback (setup minutes ÷ minutes saved per block).

**Stop rule**

- **Sabotage missed:** fix that gate and rerun first.
- **Files or acceptance missed:** stop, and revert R11.10. Everything else stands alone.
- **If either time target fails, pause expansion.** Repeat the comparison on one requested leaf. Stop if either time target still misses.
- **All pass:** confirm on the next requested leaf. Migrate existing leaves only when they need a change.

## Anti-goals

- No bulk migration, plugins, universal UI language, generated rich editors, compatibility paths, retries or sleeps.
- No second effect journal, effects from a leaf, or standalone "split the files" project.
- Nothing that delays an R9 fix or weakens an M1–M9 check.
