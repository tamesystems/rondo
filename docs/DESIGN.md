# Rondo Interface Design Brief

Rondo apps (Rondo Studio, Rondo Player, baked Classic Pages) run inside JD Edwards EnterpriseOne (same-origin
iframe, often ~1000px wide, usually 1280–1920px). The UI uses the **Oracle JET Redwood** design
system (`@oracle/oraclejet 21.1.0`, DTCG 2025.10 corpus in `packages/rondo-ui/tokens/` compiled and
WCAG-tested via **Kento** `@tamesystems/kento` → `redwood-tokens.css` & `src/kento-tokens.ts`) paired with
compact desktop ERP density: warm stone surfaces, dark Redwood Bark global header with the signature
Redwood accent stripe, Redwood Bark primary actions, Redwood Teal links/selections/switches, Redwood
DVT chart colors, and status that never relies on color alone.

## Principles

1. **Task-focused workflows.** Keep each card focused on one operational task; avoid multi-level modal
   wizards when an inline flow or detail drawer keeps context visible.
2. **Expectations before action.** Limits, instructions, templates, and JDE links sit next to the
   controls that use them.
3. **Validate before submit.** Required fields, row limits, bad PLC tag quality, and upload problems
   are surfaced before any write reaches EnterpriseOne.
4. **Status is never color alone.** Icon + label + tint on every row, badge, and summary.
5. **Tint, don't flood.** Light row tint with dark text and a status badge; never white text on
   saturated green/red.
6. **Actionable results.** Summary counts, a failed-only filter, exports labeled with counts, and
   explicit recovery actions for unconfirmed outcomes.
7. **Determinate progress.** "N of M" with live failure count, a bar, and a Cancel that says what
   it does.
8. **Dense but legible.** 32–40px rows, 13–14px body text, tabular numbers.
9. **Translate errors, keep raw.** One-line readable summary; full raw JDE response on demand.
10. **Keyboard & forced-colors first.** Real buttons and WAI-ARIA controls, visible focus, modal
    focus management, and explicit `@media (forced-colors: active)` boundaries.
11. **Works at 1000px.** Only the table scrolls horizontally, never the page.

## Visual spec

| Token | Value | Notes |
|---|---|---|
| page (`palette.neutral.20`) | `#f5f4f2` | warm Redwood stone background |
| surface (`palette.neutral.0`) | `#ffffff` | elevated cards |
| surface-subtle (`palette.neutral.30`) | `#f1efed` | table header, inset panels |
| header (`palette.neutral.170`) | `#312d2a` | Redwood Bark `.oj-color-invert` global header + accent stripe |
| header-link (`dark:palette.brand.40`) | `#f7e0a1` | Redwood Warm Gold links on dark header (10.5:1) |
| text (`palette.neutral.190`) | `#161513` | warm obsidian ink (16.6:1 on page) |
| text-secondary (`palette.neutral.130`) | `#5c5651` | 6.3:1 on `#f1efed` |
| border (`palette.neutral.40`) | `#e4e1dd` | warm stone dividers |
| border-strong (`palette.neutral.100`) | `#7b7570` | inputs (≥4.0:1 non-text contrast) |
| action (`palette.neutral.170`) | `#312d2a` | Redwood Bark primary CTAs (hover `#201e1c`, 13.6:1) |
| brand (`palette.brand.120`) | `#00688c` | Redwood Teal links, switches & active states (hover `#04536f`, 5.4:1+) |
| brand-tint (`palette.brand.20`) | `#edf6f9` | selected/info wash |
| focus (`palette.brand.120`) | `#00688c` | Redwood Teal focus ring |
| success (`palette.success.120`) | `#436b1d` on `#ebf8de` | 5.66:1 (Redwood Pine) |
| danger (`palette.danger.120`) | `#b3311f` on `#fff1ef` | 5.65:1 (Redwood Terracotta) |
| warning (`palette.warning.120`) | `#8f520a` on `#fdf2e5` | 5.62:1 (Redwood Ochre) |
| neutral status (`palette.neutral.130`) | `#5c5651` on `#f1efed` | pending / not sent |
| dvt (`palette.dvt.1..12`) | `#245d63`, `#d7790f`, `#31a09c`… | Oracle JET Redwood 12-color categorical chart palette |

- **Type:** system-ui stack (Oracle Sans if licensed). 12 / 13 / 14 / 16 / 20 / 24px; weights
  400 / 600; line-height 1.3–1.5; `font-variant-numeric: tabular-nums` for counts.
- **Icons:** Oracle's Redwood icon library (CC BY 4.0), filled 24px paths drawn at 16px in
  `currentColor` by `Icon`. The library is vendored in `packages/rondo-ui/icons/redwood/`
  (`index.csv` lists every icon); to use one, map it in `scripts/redwood-icons.ts` and run
  `pnpm run icons:redwood`. Logos and flags are left out (`REDWOOD_EXCLUDED`) because they are
  trademarks CC BY 4.0 does not license; the full export is in `tamesystems/rondo-qa`.
- **Spacing:** 4px base — 4, 8, 12, 16, 24, 32, 48.
- **Controls:** 32–36px tall. **Table rows:** 36px.
- **Radius:** 4px controls, 8px cards and dialogs, pill for badges.
- **Elevation:** cards `0 1px 2px rgb(0 0 0 / 0.06)` + border; dialog `0 8px 24px rgb(0 0 0 / 0.2)`;
  scrim `rgb(22 21 19 / 0.4)`.

## Operator App Scoring Rubric (1–10; 9 = target)

| # | Factor | What a 9/10 looks like |
|---|---|---|
| 1 | Native fit | Follows Oracle JET Redwood tokens compiled by Kento (`kento.toml` + `packages/rondo-ui/tokens/`) at compact desktop ERP / HMI density. |
| 2 | Hierarchy | One obvious primary action per state; the eye lands on the next step first. |
| 3 | Expectations up front | Limits, instructions, templates, and JDE links visible before the operator acts. |
| 4 | Density & alignment | Compact 4px-grid rhythm, aligned columns, no waste or cramping at 1000px. |
| 5 | Status legibility | Icon + label + tint on every row, ≥4.5:1 text, scannable at a glance. |
| 6 | Error usability | Plain summary, expandable raw detail, failed-only filter, copy. |
| 7 | Progress clarity | Determinate N of M, live failure count, clear Cancel semantics. |
| 8 | Completion & recovery | Summary counts, exports labeled with counts, explicit reconciliation for unconfirmed writes. |
| 9 | State coverage | Empty, loading, ready-while-refreshing, invalid, canceled, error, and unavailable states all designed. |
| 10 | Accessibility evidence | Visible focus, labeled controls, real buttons, forced-colors support, no color-only meaning. |

## Page Builder Usability Rubric (Studio & Authoring; 1–10; 9 = target)

Use this rubric when scoring `pnpm run shots` captures and BA authoring task sequences across `apps/studio`, `apps/player`, and `packages/rondo-orchestrator`:

| # | Factor | What a 9/10 looks like |
|---|---|---|
| 1 | First-minute time-to-data | A BA reaches a real or sandboxed JDE rowset from a table, view, form, or orchestration in under 2 minutes with zero hand-typed control IDs or JSON. |
| 2 | Live-data fidelity | The Design canvas renders realistic scenario rows, true empty states (never masking empty replies with fake rows), and preserves active Run context across Design edits. |
| 3 | Binding provenance & clarity | Every bound field/column shows its JDE Data Dictionary alias/label, type/length, sample value, UDC meaning, and whether metadata came from JDE or was inferred. |
| 4 | Causal debuggability | Clicking a trace, disabled button, or state key immediately explains *why* (triggering control, evaluated predicate, state diff, reader/writer canvas links). |
| 5 | Narrow-iframe & host fitness | Works cleanly at 1000×760 E1 Classic Page width and 640px CaféOne panes with collapsible rails, true-size focus mode, zero horizontal page overflow, and unclipped popovers. |
| 6 | In-context composition | Drawers, flows, reactive resources, transactions, and CaféOne parent rows are authored visually in context without switching to raw JSON. |
| 7 | Lifecycle & safety transparency | Draft vs. published state, UDO/View Security readiness, write confirmations, and unconfirmed-write / saga recovery paths are explicit and never silent. |
| 8 | Contrast, themes & keyboard | Passes light, dark, high-contrast, and `forced-colors` via Kento tokens; full keyboard navigation (`⌘K`, `⌘C`/`⌘V`, `Alt+↑/↓`, visible focus) with zero blocking traps. |

Sources: Oracle Redwood (via Oracle JET tokens), Oracle Visual Builder & APEX Page Designer, Retool Debug Tools, Carbon status-indicator and data-table guidance, GOV.UK file upload, HubSpot/Dromo/OneSchema import patterns, WCAG 2.2 AA/AAA.
