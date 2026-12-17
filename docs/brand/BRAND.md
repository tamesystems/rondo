# Rondo Brand Identity

**Rondo** — the open app and Orchestrator studio for JD Edwards.

## The Mark (The Quadrant Shift)

A 270° circular anchor ring (`center (45, 45)`, `R = 35`, `r = 16`, stroke `19`) paired with its bottom-right 90° quadrant shifted `+10, +10` along the 45° diagonal (`center (55, 55)`), fitting optically centered in `10..90` on a `100×100` viewBox.

* **Core idea:** A durable circular core extending a modular capability cleanly outward and returning home — subtly echoing both a musical *rondo* and the kicking leg of **R**.
* **Clear space:** Maintain at least `0.25×` the mark width around all sides.
* **Minimum size:** `16px` digital (favicon), `10mm` print / embroidery.
* **Monochrome rule:** The mark must always work in single-color black (`#161513`) or white (`#FFFFFF`). Never add gradients, drop shadows, outlines, or rotation.

## Approved Colors

Aligned with the Kento-compiled Oracle JET Redwood palette (`packages/rondo-ui/src/tokens.ts`):

| Role | Light Surface (`#FBF9F8` / `#FFFFFF`) | Dark Surface (`#0F1114` / `#121315`) |
|---|---|---|
| **270° Anchor Ring & Wordmark** | Redwood Ink `#161513` | Pure White `#FFFFFF` |
| **90° Shifted Quadrant** | Redwood Teal `#00688C` | Bright Teal `#38A3C7` |

## Typography & Sub-Brands

* **Primary lockup:** Title Case **`Rondo`** in bold geometric sans (`700`, tight `-0.03em` tracking).
* **Sub-brands:** **`Rondo`** (bold) + surface name (regular, muted ink):
  * **Rondo** Studio
  * **Rondo** Player
  * **Rondo** Ignition
  * `rondo` CLI (monospace lowercase in terminal contexts)

## Files

* `rondo-mark.svg` — Primary 2-color mark for light surfaces
* `rondo-mark-dark.svg` — 2-color mark for dark surfaces (Ignition HMI, dark mode)
* `rondo-mark-mono.svg` — Single-color `currentColor` mark for CSS tinting, print, and embroidery
* `rondo-favicon.svg` — Adaptive light/dark browser favicon (`prefers-color-scheme`)
* `rondo-lockup.svg` — Primary horizontal lockup (light)
* `rondo-lockup-dark.svg` — Horizontal lockup (dark)
