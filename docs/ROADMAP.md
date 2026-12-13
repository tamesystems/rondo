# Rondo Roadmap

Forward-looking plan for **Rondo (`e1-pages`)** — the standalone, HyperCard-style **JD Edwards EnterpriseOne App Builder & Orchestrator Workbench** targeting Classic Pages (`e1`), Rugged Handhelds (`android` / `ios`), and Ignition 8.3 Perspective HMIs (`ignition`).

> Completed work lives in git history. For current architecture, invariants, design rubric, and workflows, see:
> [`ARCHITECTURE.md`](./ARCHITECTURE.md) · [`ECOSYSTEM_PACKAGES.md`](./ECOSYSTEM_PACKAGES.md) · [`DESIGN.md`](./DESIGN.md) · [`TESTING.md`](./TESTING.md) · [`BA_WORKFLOWS.md`](./BA_WORKFLOWS.md) · [`IGNITION_SETUP.md`](./IGNITION_SETUP.md)

## North Star: The 5-Level Gentle Slope

| Level | Persona | Goal |
|---|---|---|
| **1. Browse / Run** | Operations / Floor User | Run published Stacks across Classic Pages, Zebra/Honeywell handhelds, and Ignition HMIs with Oracle JET Redwood UX and WCAG 2.2 AA/AAA contrast. |
| **2. Remix** | Power User / BA | Adjust labels, columns, default filters, and instructions safely against fixtures or `JDV920`. |
| **3. Compose** | Business Analyst | Pick JDE Orchestrations / DataBrowse / Form Services, generate starter cards, and refine visually with multi-target previews and schema-grounded AI patches. |
| **4. Script & Flow** | Technical BA / Citizen Dev | Add computed fields, validation, confined Psychoscript handlers, and declarative `xstate/fsm` workflows. |
| **5. Graduate / Freeze** | Engineering / CNC | One-click Mode B bake (immutable `.zip` / Expo / Ignition project) or Level 5 eject into a Git-owned repo. |

## Up Next

- [ ] **Lighthouse BA Field Validation:** Run the 8 Gherkin workflows in [`docs/BA_WORKFLOWS.md`](./BA_WORKFLOWS.md) (`apps/studio/app/stacks/lighthouse-templates.ts`) with customer BAs against their target orchestrations and capture real-world ergonomics/usability feedback (informs Tier-2 layout containers such as in-card Tabs and adjustable split ratios).
- [ ] **Least-Privilege BA Fixtures & Studio Live JDE Metadata Façade:** Capture non-`SYSADMIN` BA role fixtures under `check:jde-drift` (`F0005` UDC, DD alias, and UDO View Security behavior), then build an on-demand Studio metadata façade (cached by tenant/env/user/role/locale, distinguishing denied/empty/offline) while keeping `@tamesystems/jde-ais` and `@tamesystems/jde-orchestrator` pure.
- [ ] **Physical Handheld Hardware Sign-Off:** Run `expo prebuild` and release APK/IPA smoke checks on physical Zebra TC52 / Honeywell CT45 scanners and iPad hardware (DataWedge/Honeywell intent wedge, camera reticle + torch, ZPL TCP/BT printing, audio chimes, and high-contrast sunlight legibility).
- [ ] **Next Tagged Release (`v0.2.0`):** `v0.1.0` is tagged on `main` (`7b5a773`); finalize rollout target defaults below, set `E1_PAGES_RELEASE_COPY_DIR` (or pass `--no-copy`), and cut the next release via `pnpm release minor`.

## Open Product & Rollout Decisions

1. **Mode B first vs. Mode A first?** Recommended: ship **Mode B (1-click Baked `.zip`)** first (zero new JDE tables/orchestrations, fits existing CNC UDO promotion); roll out **Mode A (Single Player + `F55STACKS`)** once adoption justifies the catalog table.
2. **Corporate AI boundary:** Confirm which LLM endpoint BAs may send JDE orchestration schemas (metadata, not production business data) to — Azure OpenAI, OCI GenAI, or local MCP-only first.
3. **Browser version floor:** Confirm managed Edge/Chrome fleets are ≥ 140 for `psychoscript` in Classic Page frames; keep Tier-1 declarative bindings/actions as the universal baseline where older LTSB browsers exist.
4. **Ignition version floor & build opt-in:** Confirm **Ignition 8.3+ only** vs. **8.1 LTS** demand, and keep `packages/rondo-ignition-module` (JDK 17 / Gradle) opt-in during local `pnpm run verify` while enforced in `.github/workflows/ignition-module.yml`.
