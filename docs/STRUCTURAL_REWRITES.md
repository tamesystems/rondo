# Rondo Structural Rewrites Tracker

> **3-Way Consensus (Antigravity + Claude Opus 5.5 + Codex `gpt-6.2-sol`)** · Locked 2026-12-13 at `v0.1.0` (`7b5a773`)  
> **Related docs:** [`ARCHITECTURE.md`](./ARCHITECTURE.md) · [`ROADMAP.md`](./ROADMAP.md) · [`TESTING.md`](./TESTING.md) · [`PAGE_BUILDER_HILL_CLIMB.md`](./PAGE_BUILDER_HILL_CLIMB.md)

## Goal

Erase entire categories of safety, security, and drift bugs while deleting thousands of lines of duplicated internal glue — **without breaking `StackSpec` v1.2 wire compatibility** or destabilizing the public `@tamesystems/*` SDK boundaries.

## Global Invariants (Required for Every Wave)

- **`StackSpec` v1.2 wire compatibility:** Every shipped template, catalog entry, and `version: 1` spec round-trips cleanly.
- **Public SDK API stability:** `@tamesystems/*` `api-report` stays unchanged unless explicitly scoped.
- **Safety mutation ratchet:** All 76 baseline safety mutants plus every new Wave 0 safety mutant apply cleanly and stay killed (`pnpm run mutation`).
- **Verification gates:** `pnpm run verify`, `pnpm run sim`, `pnpm run check:statecharts`, and real Chrome Classic Page smoke (`pnpm run smoke:all`, including browser-baked ZIPs) pass.
- **Bundle budget:** Classic Page release stays at or below the `v0.1.0` baseline (~841 KiB ZIP / 1.79 MiB raw entry JS).

---

## Wave 0 — P0 Safety, Security & Structural Integrity

### Wave 0A — Fast Safety, Validation & Data-Loss Fixes
- [x] **Offline queue replay gap (`packages/rondo-stacks/src/offline-queue.ts`):** Persist `status: 'dispatching'` + attempt ID **before** `execute(entry)`; treat leftover `dispatching` entries on reload or failed settlement writes as `conflict` requiring operator reconciliation (never auto-replay). Add crash/write-failure tests + safety mutant.
- [x] **Ignition Gateway fail-closed durability & locks (`packages/rondo-ignition-web/src/runtime-env.ts`, `CheckpointStore.java`):** Throw on non-OK Gateway `setItem`/`removeItem` HTTP responses; fail closed (`callback(null)`) on ALL non-`res.ok` or network lock errors (dev-only local fallback behind explicit opt-in flag); fix `localLocks` to guard `ifAvailable: false` and overlapping same-owner acquisitions. Add tests + safety mutant.
- [x] **Recursive `parseStackSpec` & schema parity (`packages/rondo-stacks/src/spec.ts`, `schema/stackspec.schema.json`):** Validate `cards[].blocks` recursively (reject `null`, unknown `kind`, missing container `blocks`/`left`/`right`, malformed table/form payloads) and fix `stackspec.schema.json` `type` → `kind` drift. Add property test (`parseStackSpec(x).ok` ⇒ lint/walk/patch/render never throw).
- [x] **Shared `parseStackPatch` across external entry points (`packages/rondo-stacks/src/stack-patch.ts`, `scripts/stacks-mcp.ts`, `PatchPreviewModal.tsx`, `copilot-diff.ts`):** Validate every patch operation's payload before preview or apply; return structured errors in MCP instead of throwing.
- [x] **Safe container move (`packages/rondo-stacks/src/stack-patch.ts`):** Reject moving any block (including `split`) into its own descendant or a missing destination **before** removing it from its old location. Add regression test + safety mutant.
- [x] **Template `step.` hotfix (`packages/rondo-stacks/src/data-flow.ts`):** Recognize `step.` builtin prefix so `{{step.post.result}}` does not record a false read of state key `step`.

### Wave 0B — Orchestrator SDK Security Cutover
- [x] **Eliminate stale SDK copies (`packages/rondo-orchestrator/src/studio-client.ts`, `env-compare.ts`):** Re-export / adapt directly from `@tamesystems/jde-orchestrator` so Studio inherits the hardened `isAllowedStudioReadPath` (`?`, `#`, `%2e`, `%5c` rejection), verify promotion manifest & dependency depth parity, and re-target the `env-compare` safety mutant onto the SDK.

---

## Wave 1 — Single Block-Tree Authority, Shared Binding Tokenizer & Unified Schema

- [x] **Typed `BLOCK_CHILD_SLOTS` & lens (`packages/rondo-stacks/src/block-descriptors.ts`):** Add `BLOCK_CHILD_SLOTS`, `walkBlockTree` (with visibility pruning), `mapBlockTree`, `filterBlockTree`, `findBlockInTree`, `findBlockPathInTree`, `blockContainsDescendantId`, and `collectBlocksInTree`; migrate all ~27 non-test callers across `packages/` and `apps/`; enforce with an architecture test in `scripts/architecture.test.ts` so container recursion lives only in `block-descriptors.ts`.
- [x] **Shared binding-reference tokenizer & classifier (`packages/rondo-stacks/src/binding-refs.ts`):** Unify `{{...}}` tokenization & builtin-prefix classification (`today`, `today.julian`, `state.`, `item.`, `user.`, `response.`, `step.`, `tag.`, `tagQuality.`) across `eval.ts`, `data-flow.ts`, `stack-ir.ts`, `ignition-tags.ts`, and `table-utils.ts` (enforced by architecture guard + parity test).
- [x] **Single block-descriptor source of truth (`packages/rondo-stacks/src/block-descriptors.ts`):** Derive `STACK_BLOCK_KINDS`, `BLOCK_CHILD_SLOTS`, and `catalog-prompt.ts` allowed block lines from `STACK_BLOCK_DESCRIPTORS`, verified by exact 13-kind agreement tests against `parseStackSpec` and `schema/stackspec.schema.json`.

---

## Wave 2 — UI Control Primitives Ratchet & Targeted Web↔Native Parity

- [x] **Interactive control primitives (`packages/rondo-ui`):** Extended `Button` (`ariaExpanded`/`ariaControls` disclosure semantics) and `SegmentedControl` (WAI-ARIA Tabs roving `tabIndex`, `ArrowLeft`/`ArrowRight`/`Home`/`End` keyboard navigation, `segmentedTabId`/`segmentedPanelId` tab-panel linkage, and tab badges), added `ToggleButton` (`aria-pressed` + `forced-colors: active` outlines baked in), migrated all controls in `packages/rondo-orchestrator` (~277 lines of bespoke button CSS deleted, pane toggles converted to `aria-expanded`), added `e1-rules/no-adhoc-toggle-or-tab` enforced on `rondo-orchestrator` & `rondo-ignition-web`, and froze the remaining legacy per-file baseline (29 raw controls across 15 files) in `scripts/architecture.test.ts`.
- [x] **Narrow Web↔Native parity (`packages/rondo-stacks/src/block-viewmodels.ts`, `TableBlock.tsx`, `WorkflowBlocks.tsx`, `packages/rondo-ui-native`):** Added shared `resolveTableStatusViewModel` and `resolveAttachmentsStatusViewModel` selectors so Web, Ignition HMI, and React Native all distinguish ready-while-refreshing, load error, initial loading, filtered-empty, unloaded, and true empty states identically (and strip unsafe attachment URLs).

---

## Wave 3 — `StackSession` Decomposition & Selective `@tamesystems/durable-effects` Migration

- [x] **Decompose `StackSession` (`packages/rondo-stacks/src/stack-session.ts`, 4,755 → 3,081 LOC):** Extracted 6 focused pure internal modules behind the unchanged public API (`session-controller-host.ts`, `session-helpers.ts`, `session-ube.ts`, `session-attachments.ts`, `session-transactions.ts`, `session-bulk.ts`) and added all of them to `PURE_STACK_FILES` in `scripts/architecture.test.ts`.
- [x] **Selective `JournalStore` migration (`packages/rondo-stacks/src/mutation-checkpoint-journal.ts`, `bulk-recovery.ts`):** Piloted single-mutation checkpointing onto `@tamesystems/durable-effects` `JournalStore` (v1 `JournalRecord` envelopes, fail-closed corruption quarantine, optional strict `StackRuntimeEnv.journalStore` injection) while keeping the Web Lock bulk ledger and FIFO offline queue distinct. Added a disk-persisted `v0.1.0` checkpoint upgrade test (`wave3-durability.test.ts`), re-targeted the 6 moved mutants, and added 2 new Wave 3 durability mutants (85/85 killed).

---

## Wave 4 — Narrow Studio Authoring Cleanup

- [x] **Studio overlay union & leaf descriptors (`apps/studio/app/stacks/studio/`):** Replaced 14 mutually-exclusive `*Open` overlay booleans & payload fields in `StudioState` (`VisualStudio.tsx`) with one discriminated `activeOverlay: StudioActiveOverlay` union (`studio-overlay.ts`), keeping orthogonal rail/drag/preview lifecycles local; preserved all 43–44 named `StackPatch` ops as the public AI Co-Pilot & MCP contract; introduced typed leaf scalar descriptors (`leaf-field-descriptors.tsx`) and migrated repeated scalar blocks (`table` row-edit/features, `section`, `fileUpload`, `rawResponse`) in `InspectorParts.tsx`.

---

## Explicitly Deferred

- **Studio Live JDE Metadata Façade:** Keep `@tamesystems/jde-ais` (`udc.ts`, `jargon.ts`) and `@tamesystems/jde-orchestrator` (`studio.ts`) pure; build an on-demand Studio metadata façade (cached by tenant/env/user/role/locale, distinguishing denied/empty/offline) only after least-privilege non-`SYSADMIN` BA role fixtures are captured under `check:jde-drift`.

---

## Progress Log

- **2026-12-13 (Consensus Locked):** Antigravity, Claude Opus 5.5, and Codex `gpt-6.2-sol` locked the 5-wave plan after independent read-only codebase probes.
- **2026-12-13 (Wave 0 Complete):** Shipped all Wave 0A safety/validation fixes (`offline-queue.ts` pre-dispatch persistence, `rondo-ignition-web/runtime-env.ts` fail-closed checkpoints/locks, recursive `parseStackSpec` + `stackspec.schema.json` `kind` alignment, `parseStackPatch` across MCP/PatchPreview/Co-Pilot, safe `moveBlockToContainer`, `step.` data-flow hotfix) and Wave 0B Orchestrator SDK cutover (deleted ~1,250 LOC of stale duplicated `studio-client.ts` & `env-compare.ts`). Verified: `pnpm run verify` (158/158 test files, 1,034/1,034 tests, 45/45 Kento contrast checks, 0 audit findings, `api-report` unchanged), `pnpm run mutation` (**83/83 mutants killed**, including 7 new Wave 0 safety mutants), `pnpm run sim`, and `pnpm run smoke:all` (12 Studio + 5 Player Chrome E1 shell checks).
- **2026-12-13 (Wave 1 Complete):** Shipped single block-tree & descriptor authority (`packages/rondo-stacks/src/block-descriptors.ts`) and shared `{{...}}` binding-reference tokenizer (`packages/rondo-stacks/src/binding-refs.ts`), migrated all 27 non-test container-traversal callers across `packages/` and `apps/`, unified `eval.ts`/`data-flow.ts`/`stack-ir.ts`/`ignition-tags.ts`/`table-utils.ts` token parsing, derived `catalog-prompt.ts` block specs from `STACK_BLOCK_DESCRIPTORS`, and locked both invariants with `scripts/architecture.test.ts` + `packages/rondo-stacks/src/wave1-authority.test.ts`. Verified: `pnpm run verify` (159/159 test files, 1,039/1,039 tests, 0 lint/type/Kento errors, `api-report` unchanged), `pnpm run mutation` (**83/83 mutants killed**), `pnpm run sim`, and `pnpm run smoke:all` (Studio bundle 1,882.27 kB — below `v0.1.0` baseline).
- **2026-12-13 (Wave 2 Complete):** Shipped `<ToggleButton>`, WAI-ARIA Tabs keyboard navigation + tab-panel linkage in `<SegmentedControl>`, and disclosure props on `<Button>` in `packages/rondo-ui`; migrated all `packages/rondo-orchestrator` toggles/tabs/disclosures (deleting ~277 lines of bespoke CSS), enabled `e1-rules/no-adhoc-toggle-or-tab` on `rondo-orchestrator` & `rondo-ignition-web` with a per-file legacy ratchet in `scripts/architecture.test.ts`; unified Web & Native table/attachment status selectors (`resolveTableStatusViewModel`, `resolveAttachmentsStatusViewModel`) in `packages/rondo-stacks/src/block-viewmodels.ts`. Verified: `pnpm run verify` (161/161 test files, 1,045/1,045 tests, 0 lint/type/Kento errors, `api-report` unchanged), `pnpm run sim`, `pnpm run smoke:all` (Studio bundle 1,885.96 kB), and `pnpm run mutation` (**83/83 mutants killed**).
- **2026-12-13 (Wave 3 Complete):** Piloted single-mutation checkpointing onto `@tamesystems/durable-effects` `JournalStore` (`mutation-checkpoint-journal.ts`) with v1 `JournalRecord` envelopes, fail-closed corruption quarantine, optional host-supplied strict `StackRuntimeEnv.journalStore`, and seamless upgrade of persisted `v0.1.0` flat checkpoints (`wave3-durability.test.ts`); decomposed `StackSession` (4,755 → 3,081 LOC, −1,674 LOC) into 6 pure internal domain controllers (`session-controller-host.ts`, `session-helpers.ts`, `session-ube.ts`, `session-attachments.ts`, `session-transactions.ts`, `session-bulk.ts`) behind the unchanged public API. Verified: `pnpm run verify` (162/162 test files, 1,048/1,048 tests, 0 lint/type/Kento errors, `api-report` unchanged), `pnpm run sim`, `pnpm run smoke:all` (12 Studio + 5 Player Chrome E1 shell checks), and `pnpm run mutation` (**85/85 mutants killed**, including 6 re-targeted and 2 new Wave 3 durability mutants).
- **2026-12-13 (Wave 4 Complete — All 5 Waves Done):** Replaced 14 mutually-exclusive overlay booleans/payload fields in `VisualStudio.tsx` with one discriminated `StudioActiveOverlay` union (`studio-overlay.ts`) so overlapping modals and stale payload leakage are unrepresentable; added typed leaf scalar property descriptors (`leaf-field-descriptors.tsx`) and migrated repeated scalar inspector blocks in `InspectorParts.tsx` while keeping bespoke editors and all 43–44 named `StackPatch` ops intact; added `wave4-studio-cleanup.test.ts`. Verified: `pnpm run verify` (163/163 test files, 1,054/1,054 tests, 0 lint/type/Kento errors, `api-report` unchanged), `pnpm run sim`, `pnpm run smoke:all` (12 Studio + 5 Player Chrome E1 shell checks), and full safety mutation suite (**85/85 mutants killed**).
