<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./docs/brand/rondo-lockup-dark.svg" />
  <source media="(prefers-color-scheme: light)" srcset="./docs/brand/rondo-lockup.svg" />
  <img alt="Rondo" src="./docs/brand/rondo-lockup.svg" width="220" />
</picture>

# Rondo — The Open Workflow Builder for JD Edwards

Open, vendor-neutral workflow and business-capability builder for JD Edwards EnterpriseOne Orchestrations and AIS v2/v3 services. Build declarative `StackSpec` apps once in **Rondo Studio** and deploy everywhere work happens: **JD Edwards Classic Pages** (zero-server static builds inside the JAS shell), **Android & iOS rugged handhelds** (Zebra & Honeywell), and **Ignition 8.3 plant-floor HMIs** (OPC-UA).

## Workspace layout

- `packages/rondo-host` (`@tamesystems/rondo-host`) — EnterpriseOne `top.AISProxy` / `top.getUserInfo` bridge,
  AIS v2/v3 servlets (`/discover.ais`, `/capabilities.ais`, `/dataservice.ais`, `/jargon.ais`,
  `/watchlist.ais`, `/widget*.ais`, Media Objects), dev HTTP proxy transport, and core error/invariant helpers.
- `packages/rondo-packager` (`@tamesystems/rondo-packager`) — Oracle Classic Page zip validation (`home.html` +
  default extension allowlist), isomorphic browser/Node zip writer (`@tamesystems/rondo-packager/browser`),
  git SemVer build versioning, Vite plugins (`@tamesystems/rondo-packager/vite`), and the local/headless E1
  Shell iframe harness (`pnpm e1:shell`).
- `packages/rondo-ui` (`@tamesystems/rondo-ui`) — Kento-compiled Oracle JET Redwood DTCG 2025.10 design tokens,
  compact desktop ERP styles, and Remix 3 primitives (`PageShell`, `PageHeader`, `Section`, `Button`,
  `Field`, `TextField`, `TextAreaField`, `SelectField`, `LookupField`, `DateField`, `SwitchField`,
  `FilterBar`, `ModalDialog`, `DetailDrawer`, `Banner`, `StatusBadge`, `ScrollingTable`, `Tooltip`,
  `Icon`, plus pure `@tamesystems/rondo-ui/format` and `@tamesystems/rondo-ui/links` subpaths).
- `packages/rondo-stacks` (`@tamesystems/rondo-stacks`, `./core`, `./scripts`) — framework-free `StackSpec` v1
  engine, strict-CSP evaluator, JDE outcome classifier, preflight linter, Web Lock + durable
  recovery ledger, CSV/XLSX import/export, confined Psychoscript VM, Mode A JDE catalog loader/publisher,
  data-flow/drift/diff analysis, OMW runbooks, and `<StackRenderer>`.
- `apps/studio` (`@tamesystems/rondo-studio`) — **Rondo Studio**, the visual Studio Workbench
  (Run + Simulator, Visual Design + Drag & Drop, Orchestrator Workbench, JSON, AI Patch Preview, Drift Check, Snapshots, Mode A
  Publish, and 1-click Baked Classic Page `.zip` export).
- `apps/player` (`@tamesystems/rondo-player`) — **Rondo Player**, the single-deploy Mode A Classic Page
  launcher loading role-scoped Stacks from JDE Media Objects / `F55` catalog.
- `apps/player-android` (`@tamesystems/rondo-player-android`) — **Rondo Player (Handheld)**, the Expo / React Native rugged scanner runtime for Zebra & Honeywell devices.

## Start here

- `docs/brand/BRAND.md`: Rondo brand identity, Quadrant Shift SVG marks, lockups, and Redwood Teal color tokens.
- `docs/ANDROID_APP_BUILDER_PLAN.md`: multi-target architecture & phased plan for standalone JDE App Builder + Android rugged handhelds (Zebra/Honeywell).
- `docs/ROADMAP.md`: HyperCard vision and phased implementation progress.
- `docs/ARCHITECTURE.md`: package boundaries, dependency order, and runtime flows.
- `docs/JDE_CLASSIC_PAGES.md`: EnterpriseOne Classic Page host rules and upload constraints.
- `docs/JDE_HOST_SURFACE.md`: verified Tools 9.2.26.2 `window.top` / `AISProxy` / AIS servlet surface.
- `docs/TESTING.md`: test levels, DST, LTL browser fuzzing, formal statecharts, and mutation checks.
- `docs/RELEASING.md`: git SemVer versions, `pnpm release`, and recovering a release.
- `docs/DESIGN.md`: Oracle JET Redwood token & interface brief.
- `WRITING_STYLE.md`: operator-facing copy rules.
- `AGENTS.md`: commands and engineering conventions.

## Quick start

Node 24 and pnpm (`package.json` names the versions), and git.

```sh
pnpm install
pnpm dev            # E1 Stacks visual Studio dev server
pnpm player:dev     # E1 Stack Player dev server
pnpm run verify     # format, lint, types, theme, drift, statecharts, unit/model tests
pnpm run smoke:all  # real headless Chrome E1 shell smokes (Stacks & Player)
pnpm run sim        # multi-frame deterministic simulation testing
pnpm run fuzz:browser # autonomous LTL browser fuzzer against apps/studio
pnpm run mcp:stacks # local stdio MCP server for AI-assisted Stack authoring
pnpm stack:bake held-orders # bake a StackSpec into a standalone Classic Page .zip
pnpm release
```

`pnpm dev` runs against an offline mock of EnterpriseOne. To hit a real AIS server instead, copy
`.env.example` to `.env.local` and fill in the dev proxy settings.
