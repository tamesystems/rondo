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

- [ ] **Lighthouse BA Field Validation:** Run the 8 Gherkin workflows in [`docs/BA_WORKFLOWS.md`](./BA_WORKFLOWS.md) (`apps/studio/app/stacks/lighthouse-templates.ts`) with customer BAs against their target orchestrations and capture real-world ergonomics/usability feedback (in-card `tabs` with `countExpr`, multi-mode `searchModes`, grouped `groupHeader` totals/actions, and host `operatingContext` / `$user.branchPlant` shipped in `v0.4.0`).
- [ ] **Least-Privilege BA Fixtures (`check:jde-drift`):** Capture live non-`SYSADMIN` BA role fixtures on `JDV920` (`F0005` UDC, `F9210`/`F9200` DD alias, and `F9860`/UDO View Security behavior) under `fixtures/jde/` to lock real restricted-role shapes against the shipped Studio live JDE metadata façade (`createStudioJdeMetadataFacade`).
- [ ] **Physical Handheld Hardware Sign-Off:** Run `expo prebuild` and release APK/IPA smoke checks on physical Zebra TC52 / Honeywell CT45 scanners and iPad hardware (DataWedge/Honeywell intent wedge, camera reticle + torch, ZPL TCP/BT printing, audio chimes, and high-contrast sunlight legibility).
- [ ] **Live EnterpriseOne `v0.4.0` JAS Smoke & Next Release:** `v0.4.0` delivers all Tier-1 shop-floor primitives (keyed collections, revisioned drafts, `$sum`/`$find`/`$count`/`$math`/`derived`, `scanMatch`, in-card `tabs`, unified `compare`/`freshness`, bounded `forEach` + `maxBytes` caps, scoped `cacheOffline` read snapshots, multi-mode `searchModes`, interactive `groupHeader` totals/actions, `$user.branchPlant` + `hasEntitlement` / `requiredEntitlements`, and Studio Inspector parity); upload `release/studio-classic-page-0_4_0.zip` to Tools `9.2.26.2` JAS to verify origin-scoped IndexedDB checkpoints, CaféOne live interconnects, and Ed25519 signing in-frame.
- [ ] **Design Polish Backlog (from Claude Fable 5.2 Hill-Climb):**
  - Sweep remaining `placeholder=` props across `InspectorParts.tsx`, `EnterpriseInspectors.tsx`, and `AddOrchestrationModal.tsx` to `hint` text (done for `PromotionWizardModal.tsx`, `PublishPlayerModal.tsx`, `OrchestratorStudio.tsx` catalog filter, and `StackRenderer.tsx` email draft), and add a placeholder ratchet in `scripts/architecture.test.ts`.
  - Unify Studio top toolbar type sizes (`StudioTopBar.tsx`), reduce stacked control rows above the 1000px canvas, right-align the Studio header theme toggle flush with Player, add transparent borders to forced-colors inspector group boxes, add tooltips on truncated Outline labels, warn when the CaféOne 640px preview falls short of target width, and collapse Design data-scenario chips into a compact select at narrow widths (`VisualStudio.tsx`).
  - Tighten Orchestrator Studio (`packages/rondo-orchestrator`): convert Title Case labels to sentence case, replace "Acyclic Graph" / "Mutates JDE" / "19 UDO Families" with plain copy, move secondary actions behind "More", prevent FormRequest node headers wrapping onto three lines, add tooltip on truncated On Error badges (`FlowCanvas.tsx`), and upgrade step Description to `TextAreaField`.
  - Tighten Promotion/Publish & runtime copy: replace internal "Mode A", "PAT memory-only", "HMAC-SHA256 Signing Secret", raw `spec.meta.id` rollback labels, raw exception guidance, and Title Case labels in `PromotionWizardModal.tsx`; translate raw step status enums in `StackRenderer.tsx` journal summaries; replace "edit scalar values" (`RunSimulatorBar.tsx`) and "Apply patch" (AI Co-Pilot); unify "Stack" vs. "apps" in Player and hide Player filter chips below a small count.
  - Improve Run-mode and Form Service ergonomics: tint only the scenario chip in `RunSimulatorBar`, balance dev-tools button hierarchy so Reset is not the most prominent, replace raw keys leading Causal Debugger rows with field labels first, remove internal table names (`F4108`) from demo Stack labels/fixtures, add a scroll divider and Advanced disclosure in `AddOrchestrationModal.tsx` (with clear disabled reason when required fields are off-screen), unify blank OK control ID rules between `AddOrchestrationModal.tsx` and `EnterpriseInspectors.tsx`, replace remaining `/jderest/v2/formservice` / `/dataservice.ais` strings in `OrchestrationTestPanel.tsx` / Form Service panels, and align `MissingStack` actions (`justifyContent: 'flex-start'`).
  - Expand `scripts/shots.ts` with a 390px mobile capture, Promotion/Publish modal captures, recovery banner captures, Form Service Read vs. Create modal shots, and Form Service Inspector capture.

## Open Product & Rollout Decisions

1. **Mode B first vs. Mode A first?** Recommended: ship **Mode B (1-click Baked `.zip`)** first (zero new JDE tables/orchestrations, fits existing CNC UDO promotion); roll out **Mode A (Single Player + `F55STACKS`)** once adoption justifies the catalog table.
2. **Corporate AI boundary:** Confirm which LLM endpoint BAs may send JDE orchestration schemas (metadata, not production business data) to — Azure OpenAI, OCI GenAI, or local MCP-only first.
3. **Browser version floor:** Confirm managed Edge/Chrome fleets are ≥ 140 for `psychoscript` in Classic Page frames; keep Tier-1 declarative bindings/actions as the universal baseline where older LTSB browsers exist.
4. **Ignition version floor & build opt-in:** Confirm **Ignition 8.3+ only** vs. **8.1 LTS** demand, and keep `packages/rondo-ignition-module` (JDK 17 / Gradle) opt-in during local `pnpm run verify` while enforced in `.github/workflows/ignition-module.yml`.
