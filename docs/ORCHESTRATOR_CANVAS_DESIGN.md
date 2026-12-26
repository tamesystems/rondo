# Orchestration Canvas Design (Declarative Dragging)
**Accepted by the owner on 2026-12-15.** Drafted, cross-reviewed and signed by Claude Fable 5.2 and Codex Astra 6.3; implements M10 E1–E9 in [`GUARANTEES.md`](GUARANTEES.md). Tracked as R12 in [`VERIFIABILITY_PLAN.md`](VERIFIABILITY_PLAN.md). Line numbers are at `22ef913`.
**Why D2.** Declarative Dragging (D2) is the owner's model for every editor. A target is where the item lands in each future state, so it stays fixed for the whole drag. D2's cost here comes from our engine rendering every candidate to the DOM, not from the model.
Paths: `RO/` = `packages/rondo-orchestrator/src/`, `JO/` = `packages/jde-orchestrator/src/`, `UI/` = `packages/rondo-ui/src/`. "Measured" means a scratch script ran the repo's real modules. Budgets are targets, not results.

## 1. Decision
Keep the tree editor and keep D2. An editor **declares the future states a drag may reach**. The engine shows the closest one, floats the dragged card, and slides its siblings into place. Release commits the state shown. Pointer, keyboard and menu choose from one candidate set, and each candidate carries the one structural command that produces it. Only `WorkbenchDoc` turns that command into patches. No new dependency: [Dragology](https://declarative-dragging.github.io) (MIT, v0.2.0) is the model, but it needs React and SVG. Problems this removes:

| Problem | Evidence |
|---|---|
| Positional IDs: reordering A and B swaps their IDs, so selection and breakpoints follow the position | `JO/graph-ir.ts:646`; measured |
| Native IDs are not safe identities: duplicates delete together, and a deleted highest `stepId` is reissued | `RO/draft-workspace.ts:256`, `JO/graph-ir.ts:848`; measured |
| Path analysis doubles with every sequential rule, inside render: 16 rules (48 steps) took 3.9–4.3 s | `JO/analyze.ts:342,391`; `RO/OrchestratorStudio.tsx:1898,2147,2249`; measured independently by both |
| Drag start renders every candidate to the DOM and forces a layout for each: 45 ms at 15 steps, 253 ms at 50, 5,944 ms at 200 | `UI/declarative-drag.ts:85`, `RO/FlowCanvas.tsx:909`; measured, real component, headless Chromium, no throttle |
| Drop targets are offset at 85% and 115% zoom, because the probe is unscaled | `RO/FlowCanvas.tsx:920,1413`; `UI/declarative-drag.ts:279` |
| Selecting writes back the document captured at render, so it can revert an edit | `RO/OrchestratorStudio.tsx:1921` |

## 2. Prerequisites (separate tasks, not slices)
**P1: save and transfer corruption (done, backlog items 30 and 32).** This design assumes:
- **`transfer` patch:** `{op:'transfer', fromPath, fromIndex, path, index}`. The source resolves before removal, the destination after it. The raw row is never re-encoded. An absent destination list may be created at index 0; a malformed one is refused.
- **Cross-branch moves use it.** Today such a move writes a synthetic `id`, invents a missing `name`, respells `mapFrom` mappings and turns unknown types into `Unknown` (measured).
- **Late save never applies edits twice.** Today `B, A, C, NEW` becomes `A, B, C, NEW, NEW` (measured; `RO/OrchestratorStudio.tsx:2973`).

**P2: three canvas bugs and guards (queued).**
- Drag Escape listener leak: added with capture at `UI/declarative-drag.ts:367`, removed without it at `:314`.
- Revision ticket on drop (`RO/OrchestratorStudio.tsx:1966`); one selection callback (`RO/FlowCanvas.tsx:972`). A listener-ledger test helper, and an architecture ban that leaves one checked commit API.

**P3: Logic Extension branch moves change the statement (backlog item 37, E3).** Moving a statement from the root into Then or Else loses `lineNumber` and `parameters.vendorOption` and changes `source.value` to `source.dict` (`RO/groovy-lex.ts:869–904`, `JO/component-codecs.ts:1181–1186,1356–1358`). Reproduced by Codex with the real modules, and again by Fable for v3. Moves out of a branch and between branches were not run.

Backlog items: P1 is 30 and 32, P2 is 31, 34 and 35, P3 is 37. Item 33 (zoom offset) is fixed by slices 7 and 8.

## 3. Differences settled
| Topic | Decision | Why |
|---|---|---|
| Identity storage | Derived in memory from baseline + patch log. Nothing stored | No stored feature refers to a step by key (`RO/draft-workspace.ts:463`) |
| Public `step.id` | Unchanged; a `StepIndex` sits beside the IR | Avoids a breaking SDK change for an editor concern |
| Server baseline changed | New keys; links cleared. No matching by name, type or native ID | None of them proves it is the same step |
| Stale commands | Rejected; never rebased or retried | The user aimed at a picture that no longer exists |
| Late save | On confirmed Save for the same open object and unchanged replay base, require the submitted entries to remain an identical prefix of the active history through the cursor. Promote the submitted snapshot and its keys. Strip that prefix once, shift the cursor and retained undo stops, preserve suffix allocation stamps and redo, and advance the revision. Otherwise freeze the original replay base and history for conflict review. Ignore replies for a different open document | In the first case the result is exact, so a review would add nothing |
| Draft on a changed baseline | On baseline mismatch, offer 'Keep edits' only after review and successful replay when structureDigest matches. Hash the complete canonical baseline contents and paths of every array addressed by positional edits, including ancestor arrays and both transfer endpoints. If coverage is uncertain or the digest is absent or different, preserve the draft for export or reset without applying it | Positional patches are safe only when rows have not moved |
| Zoom | **40–150%**, opens at 100% | Below 40% cards are unreadable; a wider range adds no use |
| Fit | Fit width and Fit selection; no whole-flow fit | 50 steps would need about 12% in a 640 px stage (prototype arithmetic) |
| Choosing a drop | D2 `closest` over declared states, 6 px stickiness, measured at the **grab point** | Replaces midpoint bands and the 48 px rule, so Codex withdrew its earlier amendment 2. An illegal move is never declared, and the result is visible before release, so a forbidden drop cannot silently become another move |
| Cost of D2 | Compute each landing position; do not render it | Dragology does the same: it walks the rendered description once per drag, without touching the DOM |
| Drag start | Dedicated grip, stage captures at `pointerdown`, 4 px threshold | Card clicks stay separate, and an early release outside the stage is not lost |
| Gesture state | `xstate/fsm` | `AGENTS.md` requires it for flat lifecycles |
| Analysis count | Codex's pair rule (§7) | Plain multiplication, which Fable proposed, is wrong when a step can exit with an error |
| Stress size | 15/50/200, plus `rules-16` | 200 is already far beyond known samples; `rules-16` covers the separate analysis risk |
| Flow drag before renderer | Commands and lifecycle first, on the current stage with DOM sampling. Computed landings arrive with the new layout | Each change stays reviewable, and D2 behaviour never disappears between slices |

## 4. Modules and contracts
```
WorkbenchDoc ─► draft view + StepIndex ─► FlowTree ─► layoutFlow ─► DOM cards + SVG ◄─ shown candidate
     ▲                                        └─► declareMoves ─► Candidate[] ─► pointer (D2 engine) · keyboard · menu
     └── applyCanvasCommand ◄── CanvasCommand {ticket, action} ◄── candidate.move ◄──────────┘
```

| Module | Entry | Owns |
|---|---|---|
| `step-index.ts` | `RO/` `/core` | Keys, identity fold, key → row, parent and raw index |
| `flow-tree.ts` | `RO/` `/core` | Lanes, node order, `declareMoves`, keyboard navigation |
| `flow-layout.ts` | `RO/` `/core` | Boxes, edges, landing positions, zoom and fit maths |
| `canvas-command.ts` | `RO/` `/core` | Command → patches, after ticket and legality checks |
| `declarative-drag.ts` | `UI/` | **Refactored, not deleted**: D2 spec, `xstate/fsm` adapter, capture, float, tween, edge scroll |
| `drag-choice.ts` | `UI/` | Nearest-state scoring and pure gesture transitions, without the DOM |
| `drag-sampler.ts` | `UI/` | Landing positions for editors laid out by the browser |
| `FlowCanvas.tsx` | `RO/` root | Rendering, and turning events into commands |

Pin the four RO kernels and a separate DOM-free UI/drag-choice.ts containing nearest-state scoring and pure gesture transitions. Keep the xstate/fsm adapter, pointer capture, tween and sampler in the UI shell. Declare the workspace xstate dependency in UI. Keep RO kernels in PURE_ORCHESTRATOR_FILES and /core independent of UI.

```ts
type StepKey = string & { readonly __brand: 'StepKey' }
type Lane = { kind: 'root' } | { kind: 'branch'; parent: StepKey; arm: 'true' | 'false' }
type Slot = { lane: Lane; before: StepKey | null }          // null = end of lane
type NodeRef = { kind: 'start' } | { kind: 'end' } | { kind: 'step'; key: StepKey }

type LayoutInput = { tree: FlowTree; metrics: CardMetrics; width: number; arrangement: 'lanes' | 'stacked' }
type LayoutResult = { size: Size; boxes: NodeBox[]; lanes: LaneBox[]; edges: Polyline[]; order: NodeRef[] }
type Candidate<M, S> = { id: string; label: string; move: M | null; state: () => S }   // null = origin; state is lazy
type Sampler<M,S> = { prepare(candidates: readonly Candidate<M,S>[], grab: Grab, signal: AbortSignal): Promise<ReadonlyMap<string, Point>> }   // Grab: the grip-local offset in §6 step 3
declareMoves(tree: FlowTree, key: StepKey): readonly Candidate<Slot, FlowTree>[]       // plain data, no geometry
d.closest(candidates, { stickiness: 6 }).withFloating().whenOutside('origin')          // authoring stays D2; whenOutside is our form of Dragology's whenFar

type CanvasCommand = { ticket: WorkbenchAsyncTicket; action:
    | { kind: 'select'; to: CanvasSelection } | { kind: 'move'; key: StepKey; to: Slot }
    | { kind: 'insert'; at: Slot; stepKind: OrchestrationStepType } | { kind: 'delete'; key: StepKey } }
type CommandResult = { kind: 'applied'; doc: OrchestrationWorkbenchDoc } | { kind: 'unchanged' } | { kind: 'rejected'; reason: 'stale' | 'conflict' | 'missing' | 'illegal' }
```
- The ticket is the existing session, load, family, object and revision ticket (`RO/OrchestratorStudio.tsx:329`), taken at `pointerdown` or menu open and checked again at commit. The revision alone is not enough: every opened document starts at 0 (`RO/workbench-doc.ts:337`).
- `select` checks the document and that the key exists, but not the revision. The check and the commit are synchronous, against current state. A rejected command returns the same document reference. `FlowCanvas` gets one `dispatch` and never receives a document setter or updater.
- **Candidates.** Declare once per item and ticket. Origin occurs once with null move and no command. Use one pure move plan for preview and checked commit. Flow’s fast sampler computes all landings together without state(). Stacked fallback and DOM sampling may materialize each state once for measurement, releasing it immediately. Only the shown preview is retained.

## 5. Identity
1. **Opening** gives every raw row a key, including rows the parser skips (`JO/graph-ir.ts:712`). Keys carry a per-open namespace, so a late callback cannot match a step in another document.
2. **Folding.** The active patches replay over the keys in step with the wire. `move`, `transfer` and field edits keep keys. `insert` mints. `delete` drops. Replacing a row, list or root mints for that subtree.
3. **Undo.** Each history entry holds an in-memory allocation stamp. The counter never rewinds, so undo followed by a different insert cannot reuse a key, and undoing a delete restores the original key.
4. **Save** at the same revision keeps the current keys as the new baseline. **Reopen** starts fresh.
5. **Native IDs** stay exactly as read. Only when requireStepId is true do new steps receive numeric stepId values from a session high-water mark that undo never rewinds. Refuse unsafe overflow. Keep duplicate-ID lint at error severity.

A prototype fold on simplified trees was checked over 50,000 random states, including undo and divergent edits, with no duplicate or misdirected key.

**Who uses keys.** Selection and focus clear when the step disappears. Breakpoints and rule overrides lie dormant while the step is deleted but can be restored by undo. Traces, timings and test assertions also record the revision that ran, and show as out of date after a structural edit. The live debugger links only with a proven server-path mapping; otherwise it shows unlinked text and refuses nested breakpoints with a reason.

Inspector edits address one row by key and cannot change structure. This replaces the ID updater that can touch several rows and the name-based selection repair (`RO/workbench-doc.ts:633`).

## 6. Layout and interaction
**Layout**
- Card rows are single lines with ellipsis, so one hidden sample card supplies all heights. Full text is in the accessible name and the inspector. Cards are 220–580 px wide. Deep branches scroll sideways rather than shrink, as they do today (`RO/FlowCanvas.tsx:1370`).
- Below 480 px, True stacks above False with labels and bypass connectors. Edits never change the arrangement.
- Cards are flat, keyed and in document order over one `aria-hidden` SVG. A cross-branch move therefore keeps the element and its focus.
- Child steps of a non-Rule are drawn read-only. Today they are selectable by keyboard but never drawn (`RO/FlowCanvas.tsx:425`).

**Drag**
1. Pressing the grip captures the pointer on the stage and takes the ticket. Below 4 px, nothing happens.
2. At the threshold, `declareMoves` runs once and each candidate's landing position is computed once. They stay fixed until the drag ends. The root axis is pinned and space for the largest candidate is reserved, so all of them share one coordinate frame.
3. Record the grip-local grab offset in unscaled units at pointerdown. For each future layout project that same point on its grip, including size changes. Compare the pointer with each landing transformed to client CSS pixels using current scroll, pinned origin and zoom exactly once. Keep the shown candidate within 6 CSS px of the minimum, then break ties by declaration order. Recompute scores on autoscroll even with a stationary pointer.
4. **Live reflow.** When the choice changes, the shown state is laid out once. Siblings and connectors move there in one interruptible 180 ms tween. The connectors are drawn from the tweened boxes, so they never detach. Reduced motion jumps. Card contents do not re-render.
5. The card floats at the pointer at stage scale. A Rule floats as one card with "+N steps". Near an edge the stage scrolls.
6. While preparing, show a pending affordance and float only. No candidate preview is active until all landings are ready. A missing sample or early release cancels. Publish shownId only when its preview is installed, never on scheduling. Release inside commits only that shown move after ticket validation. No preview or origin sends no command. Outside the visible stage, stop autoscroll and restore origin. Outside release cancels even before the next frame. Re-entry resumes nearest choice. Invalidate all pending work on termination.
7. Escape, lost capture, `pointercancel`, blur, hidden page, unmount, or a document change cancels. A resize or zoom change also cancels. Escape goes no further. When a document change cancels a drag, the live region says "The flow changed. Move the step again."

**Landing positions for Flow.** A landing depends only on what sits above it and on how far the moved step widens its ancestor lanes. One pass over the tree without the step therefore gives every landing. On this fast path, no candidate is laid out until it is shown. In a prototype the resulting set of positions matched full layouts of every candidate on 12,609 random drags, with no mismatch. Codex's separate model agreed on 274,700 landings. The prototype uses fixed-height cards side by side, so the stacked arrangement uses the full-layout version until it passes the same test.

**Keyboard** follows UX spec §2.5 exactly. Details it leaves open:
- Focus is separate from selection. The window-level arrow handler goes (`RO/OrchestratorStudio.tsx:3208`). The second `→` on a rule is remembered for one keystroke, so a nested rule cannot capture it.
- `Alt+↑`/`Alt+↓` pick the neighbouring candidate in the same lane and announce the edge.
- **Move to…**, in each card's visible Actions menu and on `Shift+F10`, lists exactly the declared candidates, except the origin, by label. It is the keyboard and non-drag route across branches. Opening an orchestration selects Start (UX spec line 103).

**Zoom.** A native scroll container holds a scaled spacer and one transformed world. Controls are toolbar `−`/`+`, Fit width, Fit selection, and `Alt`+wheel anchored at the pointer. Browser zoom keys and `Ctrl`/`Cmd`+wheel are untouched.

**Other editors.** All keep D2, reflow and floating, and gain the shared lifecycle, zoom correction and ticketed commit.

| Editor | Landing positions | Own check at commit |
|---|---|---|
| Recorder tape, logic extension, card pills, columns | One batched read of current sizes, then stacking arithmetic. Used only for lists where browser tests agree with DOM sampling within 1 px; the rest, such as wrapping pills, keep DOM sampling | Recorder: session generation **and** revision. Logic extension: workbench ticket. Pills and columns: spec ID and revision |
| `VisualStudio` fields and blocks | DOM sampling, because the browser lays them out: one reused probe, the affected card only, each candidate at most once per drag | Spec ID and revision |

- The `VisualStudio` probe must receive the canvas's `previewState`, `previewScenario` and `viewport`. Today it omits them (`VisualStudio.tsx:1774` against `:1112`), so it can measure a different picture.
- Today's cost there is modest: 4–6 candidates took 7–16 ms without throttle on the held-orders stack. Above 64 candidates, sampling is spread over frames.
- Measuring all candidates side by side in one probe was **not** faster on a small stack (6.8 ms against 5.0) and shifted positions by 6–8 px. We do not adopt it. Reusing one probe is unproven and must beat the baseline in slice 16.

**D2 features not ported**, because no editor needs them: `between`, `vary`, chaining, snap radius and nested specs.

## 7. Analysis
**Counting rule.** Each sequence yields a pair (successful, failed). An empty sequence or ordinary step is (1, 0). A step that can exit with an error is (1, 1). A Rule sums both branches per component. (s, f) followed by (t, g) is **(s×t, f + s×g)**. This matched the SDK's exhaustive counts on 250 random trees in Codex's test and 400 in mine. Plain multiplication was wrong on 18 of my 400.
- Counts saturate, and the strip shows "1,000+" above 1,000. Loops show no exact count until their meaning is confirmed. The Test tab lists at most 50 examples, capped before they are built, with "Showing 50 of …".
- Diff and Git export use diagrams and counts only. The public exhaustive API stays for explicit callers. Results are cached per document and revision. Selection, focus, zoom and drag never trigger analysis.

## 8. Performance and verification
Targets at p95. One recorded reference machine, production build in Chromium, 4× CPU throttle, 1000×760 iframe, stages of 600 and 360 px. The projection column is a prototype result in Node without throttle. It covers side-by-side lanes only. The rest are targets.

| Steps | Candidates | One-pass projection (full layout of each) | Layout | Drag start JS | Frame JS / total, with reflow | Edit → paint | DOM elements | Retained heap over empty |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| 15 | 21 | 0.002 ms (0.05) | 1 ms | 8 ms | 2 / 4 ms | 32 ms | 600 | 3 MiB |
| 50 | 70 | 0.007 ms (0.40) | 3 ms | 8 ms | 3 / 10 ms | 50 ms | 2,000 | 8 MiB |
| 200 | 280 | 0.07 ms (4.3) | 10 ms | 16 ms | 6 / 16 ms | 150 ms | 8,000 | 32 MiB |
| `rules-16` (48) | 76 | 0.01 ms (0.57) | 3 ms | 8 ms | 3 / 10 ms | 50 ms, including analysis | 2,000 | 8 MiB |

- **Method:** 5 warm-up runs, then 30 scripted traces per size. Report p50, p95, unthrottled figures, machine, build and seed. Heap is compared with the empty editor after forced GC; 100 cancelled drags may add less than 1 MiB.
- **CI gates counts, not time.** Gate one landing preparation per drag. Fast Flow uses linear visits and zero speculative DOM renders. Count stacked fallback full layouts separately, at most one per candidate during preparation. Each change of shown candidate costs at most one additional layout. DOM samplers take at most one sample per candidate. Flow does no per-frame card-content renders. Require zero leaked resources and zero analyses on selection or drag. Qualify both widths separately. Fast Flow also keeps zero speculative candidate renders and zero measurement renders during drag.
- No virtualization unless measurements require it. **Fixtures** are seeded and labelled synthetic. `50-complex` is a sample name, not a step count (referring to the 17-step `ORCH_50_ComplexFulfillment` sample `ORCH_260101050`).

**Pure kernels** need a 100% mutation kill rate and these properties:

| Kernel | Property |
|---|---|
| Identity | Hidden row tags always match keys through edits, undo, divergence, 51+ edits, duplicates and identical siblings |
| Candidates and commands | The set equals an independent remove-and-insert model: origin once, nothing illegal, no duplicates. Committing `move` yields exactly `state()`. One command → one patch batch → one undo stop |
| Landing positions | Equal the position in a full layout of that state, candidate by candidate, at every zoom |
| Layout | No overlaps; children inside lanes; every candidate has a landing position; coordinate transforms invert |
| Gesture | Any event order gives at most one commit, always of the candidate last shown, and exactly one cleanup |

**Browser witnesses**, in the built Studio:

| | Witness |
|---|---|
| W1 | Cross-branch move and save: valid types keep every field in the recorded request. An unknown type stays intact in the draft and the save is refused |
| W2 | A breakpoint follows its step through reorder, undo and save |
| W3 | Undo during a drag survives the release |
| W4 | W1's valid case by keyboard only |
| W5 | For every editor compare the shown candidate with an independent full-layout or DOM oracle at the last presented sample, allowing 6 CSS px stickiness. Test off-center grips, different widths, both arrangements, supported scales, scrolling, outside/re-entry, partial sampling, and release before the next frame or during a tween. Separately assert commit equals the last shown content, even if the release coordinate favors another state. |

## 9. Slices
Start after P1, P2 and P3 merge. Each slice merges alone with `pnpm run verify` green, starts from a failing test, and deletes what it replaces. **E** = the M10 rules it gives evidence for.

| # | Size | Slice | Done when | E |
|---|---|---|---|---|
| 1 | M | Pair counts, bounded examples, projection cache | `rules-16` does linear work; counts match the SDK on small trees | – |
| 2 | S | Fixtures, work counters, `bench:canvas` | Baseline recorded for today's canvas and drags | – |
| 3 | S | Draft safety: `structureDigest`; honest storage failure | "Keep edits" refused when structure changed; a failed write never says "Saved" | E4, E7 |
| 4 | M | `step-index` kernel, allocation stamps, Save promotion | Identity properties pass | E3, E7 |
| 5 | M | Commands, `declareMoves`, keys in `WorkbenchDoc`, one `dispatch` | Candidate properties pass; opens on Start; name repair deleted | E1–E4, E6 |
| 6 | M | Inspector, mappings, breakpoints, overrides, traces and diff jumps use keys | W2 | E4, E6 |
| 7 | M | D2 engine refactor: gesture machine, sampler port, grab point, zoom, commit of the shown `move`. All four callers stay on DOM sampling | Gesture properties pass; every existing drag case still passes | E1, E5, E6, E9 |
| 8 | M | Flow commits through candidates and `dispatch`, on the current stage | W1, W3; correct at 85% and 115%; old Flow candidate builder deleted | E1, E3, E4, E9 |
| 9 | M | Layout kernel and landing positions | Layout and landing properties pass on all fixtures | E1, E9 |
| 10 | M | Projected cards and SVG replace the recursive stage | UX spec §2 captures at 1000 and 640 px, light, dark and forced colors | – |
| 11 | M | Flow uses computed landings, with live reflow in the new stage | Zero speculative renders; reflow and reduced-motion recordings; `previewDoc` deleted | E1, E5, E9 |
| 12 | M | Roving focus, full key table, Move to… | W4; every §2.5 row tested | E2, E6 |
| 13 | S | Continuous zoom, Fit width, Fit selection | W5; preset zoom classes deleted | E1, E9 |
| 14 | M | Dock, drawer, single scrollport; qualify budgets | Results recorded; any miss filed | – |
| 15 | M | Recorder and logic extension: stacking arithmetic, tickets, keyboard and Move to… | Arithmetic within 1 px of DOM where used; an action recorded during a drag survives; nested and empty lanes work. Use raw move/transfer inside decoded lexDefinition, resolving the destination after removal. Test root→Then, root→Else, nested moves and undo where offered. Compare every stored field, value and spelling of the moved subtree and untouched siblings. Apply equivalent content checks to recorder actions and all four VisualStudio item kinds. | E1–E6, E9 |
| 16 | M | `VisualStudio`: canvas-identical probe, tickets, keyboard and Move to… | Field, column, block and card cases pass; probe sends zero requests; measured no slower than slice 2 | E1–E6, E8, E9 |

**Order.** 1–4 and 7 can run in parallel. 5 needs 4. 6 needs 5. 8 needs 5 and 7. 9 needs 5. 10 and 11 need 8 and 9, in that order. 12 and 13 need 11. 14 needs 12 and 13. 15 and 16 need 7.
**Docs to update:** `docs/ARCHITECTURE.md` in slices 5, 7 and 10. `docs/ORCHESTRATOR_UX_SPEC.md:133` keeps `startDeclarativeDrag`.

**Gates by M10 rule.** P1 supplies the first evidence for E3 and E7, P2 for E4–E6, and P3 for E3. The E4–E6 rows also say why the P2 bugs cannot return.

| Rule | Evidence |
|---|---|
| E1 | Commit equals `state()`; landing property; gesture property; W5 |
| E2 | Pointer, keyboard and menu sets compared by command; ban on geometry in candidate builders; W4 |
| E3 | W1 compares every stored field; `transfer` tests. Use raw move/transfer inside decoded lexDefinition, resolving the destination after removal. Test root→Then, root→Else, nested moves and undo where offered. Compare every stored field, value and spelling of the moved subtree and untouched siblings. Apply equivalent content checks to recorder actions and all four VisualStudio item kinds. |
| E4 | No API accepts a whole document, and the one commit path checks the ticket. W3; stale command injected directly, per editor |
| E5 | All gesture listeners share one `AbortController`; manual removal is banned. Listener, timer and probe ledger reads zero after **every** ending |
| E6 | One native button, one `dispatch`. Click, Enter, Space, drop and menu each record at most one command |
| E7 | P1 save-in-flight cases; Save promotion property |
| E8 | Design, drag and local draft save dispatch no external effects. Verify zero writes and live executions in the request ledger. Authorized metadata reads remain available. |
| E9 | Landing property; correct drops at 85% and 115% (slice 8); W5 |

Run applicable gates per editor. E1 compares full committed content with an independent expected document. E2 compares pointer and Move to… commands on the same basis, excluding origin, and checks shortcut membership. E4 rejects stale pointer, menu and key edits, including VisualStudio pills and columns. E5 checks frames, tweens, capture, ghost, queued callbacks and state as well as the ledger. E6 requires exactly one command for a successful changed gesture and zero for no-op, origin or cancel. E8 checks effects throughout preview and sampling. Require a failing control for each gate.

## 10. M10
M10 E1–E9 are accepted in docs/GUARANTEES.md:93–113. The gates above implement those rules.

## 11. Amendments
**Applied:** Codex's nine amendments in Codex's second sign-off, plus 1, 3, 4, 5 and 6 from Codex's first sign-off. Amendment 9 replaced the line that held earlier amendment 5, so §8 restates it for fast Flow. Codex withdrew earlier amendment 2.

**Amendments disputed:** none.

**Edits that follow from them**, for Codex to check:
- §4 lists `drag-choice.ts` and explains `Grab` (amendments 2 and 3).
- §6 limits "not laid out until shown" to the fast path (3 and 9), leaves the origin out of Move to… and gives pills and columns a commit check (8).
- §8 says the projection figures cover side-by-side lanes only (9).
- §9 applies amendment 6's E9 tags to the slice table instead of printing that instruction inside W5.
- Amendment 7 puts checks for all four `VisualStudio` item kinds in slice 15. Repeat them in slice 16, which changes that editor.

## 12. Owner decisions (accepted 2026-12-15)
1. **Sequencing with OP1-A.** This plan takes the canvas, selection and dock; OP1-A keeps the inspector contents.
2. **JDE captures.** Still needed: a saved While loop, a live debugger reply with nested steps, and the redacted `50-complex` sample. Until then, loops are read-only, live breakpoints stay on root steps, and benchmarks are synthetic.
3. **Dragging away cancels.** Outside the visible drag stage the item returns to its origin, releasing there makes no edit, and re-entry resumes the drag. There is no distance cutoff inside the stage.
