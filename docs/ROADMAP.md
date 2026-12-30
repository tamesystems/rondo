# Rondo Roadmap

Forward-looking plan for **Rondo (`e1-pages`)** — the standalone, HyperCard-style **JD Edwards EnterpriseOne App Builder & Orchestrator Workbench** targeting Classic Pages (`e1`), Rugged Handhelds (`android` / `ios`), and Ignition 8.3 Perspective HMIs (`ignition`).

> Completed work lives in git history. For current architecture, guarantees, design rubric, and workflows, see:
> [`ARCHITECTURE.md`](./ARCHITECTURE.md) · [`GUARANTEES.md`](./GUARANTEES.md) · [`ECOSYSTEM_PACKAGES.md`](./ECOSYSTEM_PACKAGES.md) · [`DESIGN.md`](./DESIGN.md) · [`TESTING.md`](./TESTING.md) · [`BA_WORKFLOWS.md`](./BA_WORKFLOWS.md) · [`IGNITION_SETUP.md`](./IGNITION_SETUP.md)

## North Star: The 5-Level Gentle Slope

| Level | Persona | Goal |
|---|---|---|
| **1. Browse / Run** | Operations / Floor User | Run published Stacks across Classic Pages, Zebra/Honeywell handhelds, and Ignition HMIs with Oracle JET Redwood UX and WCAG 2.2 AA/AAA contrast. |
| **2. Remix** | Power User / BA | Adjust labels, columns, default filters, and instructions safely against fixtures or `JDV920`. |
| **3. Compose** | Business Analyst | Pick JDE Orchestrations / DataBrowse / Form Services, generate starter cards, and refine visually with multi-target previews and schema-grounded AI patches. |
| **4. Script & Flow** | Technical BA / Citizen Dev | Add computed fields, validation, confined Psychoscript handlers, and declarative `xstate/fsm` workflows. |
| **5. Graduate / Freeze** | Engineering / CNC | One-click Mode B bake (immutable `.zip` / Expo / Ignition project) or Level 5 eject into a Git-owned repo. |

## Up Next

- [x] **Post-Pilot Focus — Real-Browser Component Testing & Net-Negative Monolith Simplification:**
  - **Track 1 (Core UX & Vitest Browser Mode):** Completed full `happy-dom` → real headless Chromium migration for all layout/drag/SVG-geometry/`ResizeObserver` suites (`23 → 0` layout/drag mocks left; **60** `*.browser.test.tsx` suites running in Chromium, leaving only deterministic `rAF`-coalescing unit test `resize-frame.test.tsx` alongside `resize-frame.browser.test.tsx`; caught and fixed a real `VisualStudio.tsx` toolbar **"Move to…"** anchor-ref wipe after `ResizeObserver` re-renders).
  - **Track 2 (Net-Negative LOC Architectural Simplification):** Burned `docs/verifiability/effect-gateway-allowlist.json` from `11 → 2` (only the 2 lower-layer `@tamesystems/jde-ais` SDK primitives remain), and decomposed all 4 monoliths (`19,746 → 4,797 LOC`, `-75.7%`): `FlowCanvas.tsx` (`476` LOC), `OrchestratorStudio.tsx` (`201` LOC), `VisualStudio.tsx` (`394` LOC), and `stack-session.ts` (`3,726` LOC), locked by LOC ratchets in `scripts/architecture.test.ts`.
- [x] **Live Ignition 8.3 Docker Gateway Smoke:** Verified `inductiveautomation/ignition:8.3` container commissioning, `E1Stacks.modl` mounting, `/res/e1-stacks/e1-stacks-perspective.umd.js` serving (`2.34 MB`), station-fence admission, tag-quality fail-closed blocking, reload checkpoint recovery, and `writeTag` dispatch in real headless Chrome (`.github/workflows/ignition-module.yml` `run_docker_smoke=true`).
- [ ] **Lighthouse BA Field Validation:** Internal live `JPS920` (Tools `9.2.26.2`) read-only pilot walkthrough verified 8/10 core tables, live UDC hydration (`01/ST`, `00/CM`, `00/PR`, `12/ES`, `42/RC`), and an end-to-end baked Mode B `.zip` (`F4311` + `F0101` + `01/ST` + Ed25519 trust manifest) executing 6 live `dataservice.ais` calls inside JAS Preview with 0 errors. Remaining: run the 8 Gherkin workflows in [`docs/BA_WORKFLOWS.md`](./BA_WORKFLOWS.md) with customer BAs against customer-specific orchestrations and live saved CaféOne composite pages.
- [x] **Least-Privilege BA Fixtures (`check:jde-drift`):** Captured live non-`SYSADMIN` BA role fixtures on `JPS920` (Tools `9.2.26.2`) for `F0005` UDC, `F9210`/`F9200` DD aliases, `F9860` allowed + `F00950W` table-level HTTP `403` denial, and `F00950W` `ORCH` UDO View Security denial (`[]` tree / `{}` discover) under `fixtures/jde/` (41 captures verified, replayed against `createStudioJdeMetadataFacade` and `parseDiscoverResponse`).
- [ ] **Physical Handheld Hardware Sign-Off:** Run `expo prebuild` and release APK/IPA smoke checks on physical Zebra TC52 / Honeywell CT45 scanners and iPad hardware (DataWedge/Honeywell intent wedge, camera reticle + torch, ZPL TCP/BT printing, audio chimes, and high-contrast sunlight legibility).
- [x] **Live EnterpriseOne JAS Smoke (`9.2.26.2`):** Verified both Mode B baked `held-orders` (with embedded Ed25519 `trust-manifest.js`) and `Rondo Studio` Classic Page ZIPs in live EnterpriseOne Tools `9.2.26.2` (`JPS920`) JAS Preview via `pnpm run check:live-jde -- --jas-upload=<zip>`: `isSecureContext=true`, origin-scoped IndexedDB checkpoint round-trip `true`, embedded `trustManifest` loaded (`version: 1`, pinned key + `JPS920`), WebCrypto Ed25519 sign/verify/tamper-reject `true`, live `AISProxy`/`callService`/`getUserId`, `hasOfflineMock=false`, and `0` console errors. *(CaféOne live parent-row `FISTRUCT` interconnect events only attach inside a saved Composite Page with a parent E1 form and remain to be exercised in customer CaféOne layouts.)*

## Open Product & Rollout Decisions

1. **Mode B first vs. Mode A first?** Recommended: ship **Mode B (1-click Baked `.zip`)** first (zero new JDE tables/orchestrations, fits existing CNC UDO promotion); roll out **Mode A (Single Player + `F55STACKS`)** once adoption justifies the catalog table.
2. **Corporate AI boundary:** Confirm which LLM endpoint BAs may send JDE orchestration schemas (metadata, not production business data) to — Azure OpenAI, OCI GenAI, or local MCP-only first.
3. **Browser version floor:** Confirm managed Edge/Chrome fleets are ≥ 140 for `psychoscript` in Classic Page frames; keep Tier-1 declarative bindings/actions as the universal baseline where older LTSB browsers exist.
4. **Ignition version floor & build opt-in:** Confirm **Ignition 8.3+ only** vs. **8.1 LTS** demand, and keep `packages/rondo-ignition-module` (JDK 17 / Gradle) opt-in during local `pnpm run verify` while enforced in `.github/workflows/ignition-module.yml`.
