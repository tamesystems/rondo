# Orchestrator Canvas Budget Qualification (R12 Slice 14)

What the Flow canvas and the other declarative-drag editors are held to in CI, on which fixtures,
and what is not qualified yet. CI gates work counts and geometry, never timings.

## Fixtures

All four are seeded, synthetic and labelled `synthetic: true`; none is a captured JD Edwards
orchestration. They live in `fixtures/orchestrator/canvas/`.

| Fixture | Steps | Shape | Dragged step | Drag candidates |
|---|---:|---|---|---:|
| `steps-15` | 15 | Mixed sequences and nested rules | `s15-lead` | 21 |
| `steps-50` | 50 | Mixed sequences and ten rules | `s50-lead` | 70 |
| `steps-200` | 200 | Mixed sequences and five rules | `s200-lead` | 210 |
| `rules-16` | 48 | 16 rules in a row, one Pause per arm | `rules16-r01-true-pause` | 80 |

## Counter ceilings

`canvas-counters-baseline.json` holds the Flow canvas ceilings and
`packages/rondo-orchestrator/src/canvas-work.browser.test.tsx` fails when a counter exceeds them.
They are the same for every fixture:

| Counter | Ceiling |
|---|---:|
| Speculative candidate renders, and cards in them | 0 |
| Measurement renders | 0 |
| Stage renders during a drag (`layoutVisits`) | 0 |
| Card renders per drag frame, and in the whole drag | 0 |
| Path analyses per selection change | 0 |
| Window listeners left after 10 cancelled drags | 0 |

The same test requires exactly one landing preparation per drag, and
`flow-canvas-reflow.browser.test.tsx` allows one layout per change of shown candidate.

`visual-studio-counters-baseline.json` holds the Stacks VisualStudio ceilings, enforced by
`apps/studio/app/stacks/studio/visual-studio-probe.browser.test.tsx`: one probe opened per drag
start, and two probe renders per drag start for each of card, block, field and column.

A ceiling may go down. Raising one needs the owner.

## Zoom invariants

- Zoom is a whole percent from 40 to 150 and opens at 100. `clampZoom` in
  `packages/rondo-orchestrator/src/flow-canvas-zoom.ts` is the only place that sets the limits.
- The toolbar and the `-`, `=` and `+` keys step on the 15% grid around 100. `0` returns to 100. On a
  focused step or terminal, `+` adds a step instead (`docs/ORCHESTRATOR_UX_SPEC.md` section 2.5).
- `Alt` and the wheel zoom by whole percents and keep the point under the pointer in place. `Ctrl` or
  `Cmd` with a key or the wheel stays the browser's zoom.
- Fit never enlarges the flow past 100%. Fit selection may, up to 150%.
- The layout is in unscaled pixels at every zoom, so cards measured at one zoom keep their size at
  another.
- A drop commits the candidate nearest the grabbed point at 40%, 85%, 115% and 150%, with an
  off-center grip and with the stage scrolled sideways. A zoom change during a drag cancels it.

## Single scrollport invariants

- The stage holds a spacer sized to the zoomed flow and one transformed world. Nothing inside the
  stage scrolls. An open Actions menu is the one exception, and only while it is open.
- The stage is as tall as the zoomed flow, so it never scrolls up and down inside the pane that
  already does. It scrolls sideways exactly when the zoomed flow is wider than the stage.
- Every part of the flow can be scrolled to: nothing hangs off the left edge.

`flow-canvas-stage.browser.test.tsx` checks these at 40% and 150% on all four fixtures in a 600px
stage.

## Not qualified

- **Timings and heap.** The targets in section 8 of `docs/ORCHESTRATOR_CANVAS_DESIGN.md` were not
  measured for this record. The only recorded run is `canvas-baseline.md`, from before computed
  landings and live reflow (slices 9 to 11), so its drag figures do not describe today's canvas.
  `pnpm bench:canvas` records a new run.
- **Zoomed counters.** The counter ceilings are checked at 100% zoom only.
