# Rondo 3-Wave Primitives Plan (Grounded in `../wex`)

Living execution plan for adding the Tier-1 declarative primitives required so real JD Edwards shop-floor workflows (validated against all 9 production workflows in `wex@14e8073:workflows/*` and 8 legacy RN apps) are **extremely easy** to build across EnterpriseOne Classic Pages (`e1`), Rugged Android/iOS Handhelds (`android`/`ios`), and Ignition HMIs (`ignition`) — without Psychoscript escape hatches on Mode A handhelds.

> **Status:** Full 3-way consensus signed off (Antigravity, Claude Opus 5.5, Codex Sol 6.2) on 2026-12-13 — covering both the 3-wave primitives roadmap and the staged structural rewrites (Wave 0, Wave 2-Pre, Wave 3-Pre).

---

## Ground Truth: Why These Primitives Matter

- **Mode A handhelds target Tier-1 declarative specs** ([`packages/rondo-stacks/src/lint.ts`](../packages/rondo-stacks/src/lint.ts) warns on scripts for Mode A Managed Player). Any capability missing from declarative `StackSpec` forces custom code or ejecting.
- **In-card `tabs` IS a real need (6 of 9 Wex workflows):** `digital-traveler`, `fulfill-iq`, `inventory-transfer`, `physical-inventory`, `pick-pack`, and `purchase-order-receipts` switch peer panes (`Open Lines | Staged (N)`, `Tickets | Staged | Variance`, `Tests | Parts | Documents`) inside one active document without clearing validation/notices, re-firing `onEnter`/resources, or re-scoping hardware scan/hotkey routing.
- **Custom split ratios are NOT needed (0 of 9 Wex workflows):** Rondo already ships `equal | wideLeft | wideRight`.

---

## Wave 0 — Pre-Wave-1 Structural Rewrites & Live Safety Fixes *(3-Way Consensus Signed Off)*

Land these four targeted rewrites **in order** before Wave 1. Together they erase 7 live bugs currently on `main`, retire ~600–850 lines of duplicated glue (plus another ~1,200–1,600 lines in Wave 2-Pre), and give Waves 1–3 clean, single-authority seams.

- [x] **S0.1 — Immediate Safety Hotfixes & `StackScopeKey` (Land First, Own Commit)**
  - **Fail-closed `mutation-journal.ts` (`:146-271`):** Treat malformed/non-array JSON or invalid run entries as a blocking `corrupt` state, copy the raw text to a quarantine key, refuse to overwrite an unreadable blob, serialize writers, never evict unsettled (`unknown` / `paused_unconfirmed`) runs past `MAX_JOURNAL_RUNS`, and gate writes in `StackSession` (`stack-session.ts:1053`) while async journal hydration is pending or failed.
  - **Canonical `StackScopeKey`:** Define `(env, userId, branchPlant, stackId[, docScope])` once in Wave 0 so Wave 1 drafts (`meta.draft`) and Wave 2 snapshots never need a key migration (hosts enabling scoped drafts must supply verified `branchPlant` context in Wave 1).
  - **Player stale-open hotfix (`apps/player/app/player/App.tsx:792-835`):** Add an `openEpoch` guard on `openEntry` and `loadCatalog` so rapid clicks or deep-link loads cannot overwrite a newer selection.
  - **Native hotkey parity (`NativeStackRenderer.tsx:487`):** Route hardware hotkeys through the same form-validation-aware command as touch taps (`runFormActions`), re-checking `visible`, `disabled`, and active pane at fire time.

- [x] **S0.2 — Canonical Traversal (`stack-ir.ts` + `binding-refs.ts`), Action Descriptors (`action-descriptors.ts`) & Keyed Child Slots (`block-descriptors.ts` + `stack-patch.ts`)**
  - **Unified `action-descriptors.ts` + `walkActionTree`:** Single exhaustive table `{ childSlots, effect: 'pure' | 'ui' | 'read' | 'mutation' | 'host', validatesForm }` sharing one visitor contract with `walkStackSpec`. Fixes `filterReadOnlyActions` letting nested `onSuccess` mutations run on `onEnter`/`onChange`, `printLabel` being treated as read-only, `actionsRequireFormValidation` skipping `runTransaction`/`writeTag`/`printLabel`, `studio-helpers.ts:1110` missing `runTransaction.onSuccess` for binding/script usages, and adds `assertNever` to `ActionStepEditor.tsx`. Enforced by `scripts/architecture.test.ts`.
  - **Structured Action Interpreter & Scoped Edit Commit Path:** Move action execution out of `StackSession` into a structured handler map returning `continue | halt | suspend(frozen{epoch, stateRevision, continuationStack})`. `confirm` suspends cleanly (explicitly non-durable / fail-closed on revision mismatch or restart), stopped `onMatch` never leaks into `onScan`, read-only projection can keep a query while pruning unsafe descendants, and once a mutation is dispatched its durable record always settles even if the originating UI epoch becomes stale.
  - **Single Expression/Lineage Traversal (`stack-ir.ts` + `binding-refs.ts`):** Project `data-flow.ts` from `walkStackSpec` (fixing skipped `$cond` predicates and `repeatingInputs`), extend `binding-refs.ts` to cover `$cond` predicates and `PredicateExpr`, and repair the 3 unresolved `$ref` targets (`StackMeta`, `OrchestrationBinding`, `StackCard`) in `spec-schema.ts` with a regression test.
  - **Keyed Child-Slot Descriptors (`block-descriptors.ts` + `stack-patch.ts`):** Upgrade `block-descriptors.ts` from flat array properties to keyed slot `get`/`map`/`insert`/`remove` accessors supporting nested `tabs[].blocks`, normalize `stack-patch.ts` append/move to `{ parentBlockId, slotKey, index }`, and ban `kind === 'section' | 'split'` checks outside `block-descriptors.ts` in `scripts/architecture.test.ts`.

- [x] **S0.3 — Canonical Value Parsing (`values.ts`), Aggregation (`aggregate`) & Validation (`field-rules.ts`)**
  - **`values.ts`:** `parseDecimal -> blank | number | invalid` (erases `eval.ts:143` blank-as-zero bug where `Number('') === 0`, preserves leading zeros on IDs, unifies 7+ number coercions with explicit boundary syntax rules). Add preflight lint warning for numeric predicates on blankable fields and document behavior change in migration notes.
  - **`aggregate(rows, op, selector)`:** Single aggregation engine shared by metrics, charts, table summaries, Wave 1 expressions, and Wave 3 group headers (preserving existing count, average denominator, and empty-group semantics).
  - **`field-rules.ts`:** Single `validateValue(rule, value, ctx)` with `severity: 'block' | 'warn'` shared by forms, editable grid cells (making grid's hidden `min 0` explicit), and the Wave 1 native row editor — keeping contextual visibility/disabled skipping above the value validator.

- [x] **S0.4 — Session-Owned Active Interaction Scope (`activeScope` + FIFO Scan Queue) & Shared Table ViewModel (`resolveTableView`)**
  - **Active Interaction Scope (`block-viewmodels.ts` + `StackSession`):** Pure active-target projection respecting `visible` predicates and active tab pane (fixes `findFirstScanFieldInCard` targeting hidden fields), plus epoch-tied FIFO `session.routeScan(barcode)` queue with explicit drop/cancel policy when the active card or tab changes mid-queue.
  - **Shared `resolveTableView(block, state, prefs)`:** Unifies web (`TableBlock.tsx`) and native (`NativeStackBlocks.tsx`) filtering, search defaults, `(Blank)` handling, sorting, and grouping using a tagged filter selection (no filter vs. blank row vs. literal value, retiring native's colliding `'all'` sentinel with safe migration).

---

## Wave 2-Pre — Prepared Immutable Dispatch Unit on `@tamesystems/durable-effects` *(Before Wave 2)*

- [ ] **S2.1 — Unified Prepared Dispatch & Durable Kernel Adapter**
  - Introduce a Prepared Immutable Dispatch Unit (`scopeKey`, `unitId`, `resolvedInputs`, `mappedPayload`, `optionalBaseline`) as the payload of `@tamesystems/durable-effects` claims (`runDurableEffect`, `runDurableSteps`, `reconcileAttempt`, `DraftStore`) — retiring ~1,200–1,600 lines of hand-rolled durability glue across 7 files while preserving distinct bulk (row identity, stop/continue) and offline queue (ordering, attachments, retry/reconcile) semantics.
  - Prove on single writes first, then extend to `forEach` / transactions / bulk. Guard `runDurableSteps` resume against caller `options.payload` mismatch by binding resume to persisted unit identity and preparing/checkpointing dependent mapped payloads only after prerequisites confirm. Retain backward-compatible `v0.1.0` legacy upgrade readers and fail-closed `best-effort` handling; retire legacy glue only after restart-with-uncertain-write, resumed-batch, and queued-offline-run migration tests pass.

---

## Wave 3-Pre — Host Controller Wiring *(Before Wave 3)*

- [ ] **S3.1 — Fix & Connect `createStackHostController` Across All 3 Hosts**
  - Keep `host-controller.ts` trust policy intact; fix its two lifecycle gaps first (preserve `catalogWarnings`, invalidate request epoch on `reauthRequired`, and define behavior for ignored events during open/load).
  - Connect `createStackHostController` to `apps/player`, `apps/player-android`, and `IgnitionStackHost`, surfacing `operatingContext` (`user`, `branchPlant`, employee workflow assignments) into `StackSession` and `StackScopeKey` — preserving mounted sessions on same-scope reauth and fencing pending work on identity/scope change.

---

## Wave 1 — Staged Work, Expressions, Scan Loops & In-Card Tabs

Unlocks staged multi-line workflows (`pick-pack`, `purchase-order-receipts`, `inventory-transfer`, `physical-inventory`, `fulfill-iq`, `work-order-completions`, `digital-traveler`).

- [x] **1.1 Keyed Collection Actions & Revisioned Durable Drafts (`meta.draft`)**
  - Add declarative `collection` actions (`append`, `upsert`, `patch`, `remove`, `clear`) keyed by composite `identity` fields (e.g., `['item', 'location', 'lot']`), supporting `onDuplicate: 'reject' | 'merge'`, `max` row cap, and `where` predicates.
  - Add opt-in revisioned draft persistence (`meta.draft: { keys, scopeKey, revisioned: true, resume: 'prompt' | 'auto', maxBytes }`) stored via `StackRuntimeEnv.storage` and scoped by `(env, user, branchPlant, stackId, scopeKey)` — reserving `branchPlant` upfront to prevent later draft-key migrations.
  - Add native form-sheet row editor (`NativeStackBlocks.tsx` / `TaskSheet`) reusing form field specs and validations so handheld operators edit staged rows without losing scroll/tab context.
- [x] **1.2 Typed Collection Expressions, Pure `derived` Values & Dynamic Row Bounds**
  - Extend `BindingExpr` and `PredicateExpr` (`eval.ts` / `spec.ts`) with `$sum`, `$find`, `$count`, decimal-safe `$math` (preserving leading zeros on IDs and distinguishing `0` from blank), and `some`/`every` predicates evaluated with `$item`.
  - Add named pure `derived` definitions on `StackSpec` (reusable in facts, validations, counts, and `disabled`/`visible` predicates).
  - Support `$item`-bound dynamic `min`/`max`/`required` on editable rows/forms and distinguish `severity: 'block' | 'warn'` (`warn-and-confirm`) validation rules shared by row editor and commit path.
- [x] **1.3 Context-Aware Scan-to-Line Matching & Conditional Action Flow**
  - Add declarative `scanMatch` matching scanned barcodes against loaded rows and optional pack-conversion tables (`rowsPath`, `keys`, `where`, `pick: 'first' | 'unique'`, `quantityFrom`, `onNoMatch`, `then`), with serialized scan execution while async lookups run.
  - Add conditional & flow actions to `StackAction`: `if` (`when` / `then` / `else`), blocking `assert`, cancellable revision-bound `confirm`, `onFailure` on calls (for known failures only — uncertain writes always enter reconciliation), `feedback` (`success` | `error` | `warning` audio/haptic cue), and `focusField`.
  - Route native hardware scanner input to the predicate-selected active scan target (respecting active tab/pane) rather than unconditionally targeting the first scan field on the card.
- [ ] **1.4 In-Card `tabs` Container Block with `countExpr`**
  - Add `{ kind: 'tabs', id, stateKey?, tabs: [{ key, label, countExpr?, blocks }] }` registered in `BLOCK_CHILD_SLOTS` (`block-descriptors.ts`) so traversal, lint, patches, IR, and Studio inherit recursion automatically.
  - Implement accessible W3C Tabs web renderer (`StackRenderer`) and native segmented/scrollable tabs renderer (`NativeStackRenderer`) with live `countExpr` badges, zero `onEnter`/validation reset on tab switch, and active-pane scan/hotkey routing.

---

## Wave 2 — Safe Batch Dispatch, Unified Compare & Offline Continuity

Unlocks crash-safe multi-step posting, freshness guards, read-back verification, and offline active-document continuity.

- [ ] **2.1 Frozen Attempted Inputs & Pre-Write Baseline in `MutationCheckpoint`**
  - Extend `MutationCheckpoint` / `MutationCheckpointPayload` to persist frozen `resolvedInputs` (and optional pre-write baseline rows) instead of only an `inputsSummary` string, preserving backward compatibility with existing checkpoints.
- [ ] **2.2 Unified `compare` Primitive (Pre-Submit Freshness + Bounded Read-Back Evidence)**
  - Build one pure `compare(stagedOrAttempted, freshRows, keys, expect?)` engine with complete-result checks (rejecting truncated `moreRecords` reads as inconclusive).
  - **Pre-dispatch (`freshness` / `assert` step):** re-reads fresh JDE rows and compares against the frozen staged revision; any drift or unavailable live read aborts cleanly as `not-sent` before the first write.
  - **Post-unknown (`reconcileBinding.match`):** compares frozen attempted inputs (+ optional baseline delta) against complete fresh JDE rows to produce `confirmed | absent | ambiguous` evidence. Verdict is **evidence only** — the operator still attests/unlocks, and `absent` never triggers automatic replay.
- [ ] **2.3 Mapped Repeating Caps (`maxBytes`), Parent Container Keys & Bounded `forEach` Dispatch**
  - Extend `repeatingRowsPath` / `repeatingInputs` with `maxRows` and a final serialized UTF-8 `maxBytes` guard (e.g., 16,384-byte Pick Pack limit) checked before dispatch.
  - Support keyed parent container references (`palletId` / `boxId`) and bounded `forEach` transaction steps that freeze a dynamic dispatch plan with stable per-unit journal keys and optional temporary-to-server ID mapping.
  - Keep post-confirm label printing (`printLabel`) as a separately recoverable unit so a printer failure leaves the confirmed JDE receipt reprintable without re-posting.
- [ ] **2.4 Scoped Offline Read Snapshot (`cacheOffline`)**
  - Add opt-in `cacheOffline: { ttlSeconds }` on read-only query resources/bindings, keyed by `(env, user, branchPlant, stackId, docScope, binding, resolvedInputs)` via `StackRuntimeEnv.storage`.
  - Render mandatory "as of" stale age & refresh status; enforce a hard guardrail that snapshot-staged mutations **must** pass a live freshness check before posting.

---

## Wave 3 — Multi-Mode Search, Grouped Actions & Host Operating Context

Unlocks multi-key lookup UX, interactive pallet/container management, and employee-derived branch/assignment gating across all 9 workflows.

- [ ] **3.1 Multi-Mode Lookup Search (`searchModes`)**
  - Add declarative `searchModes: [{ id, label, kind: 'scan' | 'text' | 'date', binding, queryInput, keyboard? }]` wired to the existing `LookupSearch` primitive in `rondo-ui-native` and a matching Redwood search bar on web.
- [ ] **3.2 Interactive Grouped List Headers (`groupBy` Totals & Actions)**
  - Upgrade display-only `groupBy` on tables/lists so group headers render bound aggregates (`$count`, `$sum`) and group-scoped actions (e.g., "Move pallet", "Print pallet label", "Close box").
- [ ] **3.3 Host Operating Context & Employee Workflow Entitlements**
  - Add `$user.branchPlant` (preserving leading zeros as strings) and host-owned `sessionContext` (employee-derived workflow assignments distinct from AIS connection role).
  - Enforce entitlements at launcher entry and dispatch, display active operator/branch/work context bar, and support switching among host-authorized branches while keeping drafts and pending effects strictly scoped to their originating branch.

---

## Deliberately Out of Scope (Host Adapters / Custom Apps)

- **Non-AIS external protocols:** OnBase DMS token/query/download/release chain and Oracle Integration Cloud (`OIC`) commit pipelines belong in host adapters or server-side orchestrations, not generic `StackSpec` schemas.
- **Bespoke domain reconciliation heuristics:** Sibling-pallet item-ledger correlation (`work-order-completions/src/matching.ts`) and weld-sequence test copying belong in custom apps or server-owned verification orchestrations.
- **Full Cycle Count bulk offline download manager & bidirectional conflict-resolution sync:** Active-document read snapshots (`Wave 2.4`) cover Wi-Fi continuity; multi-cycle download queues and merge engines stay app-specific.
