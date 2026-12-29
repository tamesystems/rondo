# Orchestrator Canvas Baseline (R12 Slice 2)

Baseline for today's Orchestrator Flow canvas and D2 Declarative Dragging engine. Fixtures are
synthetic and committed under `fixtures/orchestrator/canvas/` (`steps-15`, `steps-50`, `steps-200`,
`rules-16`); every file is labelled `synthetic: true` and `provenance: "synthetic"`.

## Method

- Harness: `scripts/canvas-bench.ts` builds `scripts/canvas-bench/main.tsx` in production mode and
  mounts the real `FlowCanvas` with Studio-equivalent props (`showEditControls: false`, cached
  diagram-only analysis options) inside a `1000×760` iframe at stage widths `600` and `360` px.
- Browser: bundled Chromium from `CHROME_PATH`, headless, `4×` CPU throttling for the recorded
  traces. `5` warmup traces + `3` scripted drag traces per fixture and stage were recorded for this
  baseline (`pnpm bench:canvas` defaults to `5 + 30` and also supports `--no-unthrottled`; the
  200-step fixture takes about 24 s per throttled drag today, so a full 30-trace run takes over
  20 minutes per stage). Each trace drags the fixture's `dragStepId` to two other visible targets,
  releases to commit, then resets the document.
- Timing: capture-phase event timing plus wrapped `requestAnimationFrame` measures JS and total
  frame time. `dragStartJs` is the pointermove event task that activates the drag (including
  speculative candidate rendering). `frameJs` / `frameTotal` are for the reflow move after a shown
  candidate change. `editToPaint` runs from the pointerup drop to the next painted frame after the
  commit render.
- DOM/heap: `domElements` counts all elements in the iframe document after initial render.
  `heap.retainedBytes` is used JS heap after forced GC minus the empty canvas editor heap at the same
  stage width (`HeapProfiler.collectGarbage` then `Runtime.getHeapUsage`), after `100` cancelled
  pointer gestures (`pointerdown` then `pointercancel`; listener cleanup is exercised; active
  Escape/drop cancellation is covered by the scripted traces and the unit tests).
- Raw result JSON is written under `.verifiability-cache/bench/` by `pnpm bench:canvas` (off-CI).
  This file is the committed short baseline; CI gates work counts, not timings, through
  `docs/verifiability/canvas-counters-baseline.json`.

## Environment

- Machine: Linux x64, 12 logical CPUs, Node v24.22.1, Chromium 159.0.8154.6
- Build: `e1d6cdf` on `6472a09` (main + Slice 4 + R13 B2 + Slice 7; fixture seed `20261215`)

## Results (p95, 4× CPU throttle unless noted)

All timings are milliseconds; heap is used heap over the empty canvas editor after forced GC.

| Fixture | Stage | p50 drag start JS | p95 drag start JS | p95 frame JS | p95 frame total | p95 edit → paint | DOM elements | Retained heap |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| `steps-15` | 600 px | 241.9 | 243.3 | 89 | 99.7 | 73.6 | 389 | 3.8 MiB |
| `steps-50` | 600 px | 1,962.7 | 2,036.9 | 238.3 | 238.3 | 170 | 1,208 | 8.9 MiB |
| `steps-200` | 600 px | 20,849.6 | 21,446.4 | 2,335.4 | 2,335.4 | 561.1 | 4,123 | 27.4 MiB |
| `rules-16` (48) | 600 px | 2,588.3 | 2,758.8 | 364.7 | 364.7 | 122.3 | 1,200 | 9.0 MiB |
| `steps-15` | 360 px | 314.4 | 337.2 | 99 | 99.9 | 71 | 389 | 3.8 MiB |
| `steps-50` | 360 px | 1,892.6 | 2,421.1 | 312.9 | 312.9 | 171.6 | 1,208 | 9.0 MiB |
| `steps-200` | 360 px | 22,143 | 22,187.3 | 2,333.1 | 2,333.1 | 568.9 | 4,123 | 27.4 MiB |
| `rules-16` (48) | 360 px | 2,795.4 | 2,799.9 | 427.1 | 427.1 | 153.4 | 1,200 | 9.0 MiB |

The 200-step drag start is dominated by 210 speculative candidate renders (42,000 step-card
renders) per drag; the new sampler-based Slice 7 engine still renders every declared candidate
off-screen once per drag. Selection analyses are 0 under Slice 1's revision cache, and the
diagram-only analysis options keep `rules-16` retained heap near the 9 MiB raw fixture size.

## Work counters (CI ratchet)

`packages/rondo-orchestrator/src/canvas-work.browser.test.tsx` records today's counts per fixture in
`docs/verifiability/canvas-counters-baseline.json` and fails if any counter exceeds its baseline.

| Fixture | Steps | Drag candidates | Speculative candidate renders | Speculative candidate cards | Measurement renders | Layout visits | Card renders per drag frame | Analyses per selection | Surviving listeners after 10 cancelled drags |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `steps-15` | 15 | 21 | 21 | 315 | 21 | 25 | 15 | 0 | 0 |
| `steps-50` | 50 | 70 | 70 | 3,500 | 70 | 74 | 50 | 0 | 0 |
| `steps-200` | 200 | 210 | 210 | 42,000 | 210 | 214 | 200 | 0 | 0 |
| `rules-16` | 48 | 80 | 80 | 3,840 | 80 | 84 | 48 | 0 | 0 |
