<p align="left">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./docs/brand/rondo-lockup-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="./docs/brand/rondo-lockup.svg" />
    <img alt="Rondo" src="./docs/brand/rondo-lockup.svg" width="220" />
  </picture>
</p>

# The open app and Orchestrator studio for JD Edwards.

**Turn your JD Edwards Orchestrations into real apps for the office, the warehouse, and the plant floor — with no extra middleware servers, no vendor lock-in, and zero risk of double-posting.**

---

## Turn the JD Edwards you already own into the apps your business actually needs

JD Edwards EnterpriseOne already powers your warehouses, plants, and finance teams — with Premier Support committed through at least 2037 — and you’ve already paid for **Orchestrator, AIS, Classic Pages, and EnterpriseOne security.**

**Rondo turns that foundation into purpose-built operational apps in days instead of quarters** — giving business analysts the speed of a visual studio, operators clean, task-focused desktop and handheld workflows, and IT zero-server deployment with full code ownership.

| Approach                                | Time to ship | Where it runs                                                                                    | Long-term ownership                                                                         |
| --------------------------------------- | ------------ | ------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------- |
| **Native E1 Widgets & Form Extensions** | Days         | Desktop KPIs and light form tweaks                                                               | Native UDOs, but hits a ceiling on multi-step workflows, scanning, and batch writes.        |
| **Proprietary Bolt-On Vendors**         | Months       | Separate vendor per desktop, scanner, or plant tool                                              | Six-figure annual licenses, extra middleware servers, and permanent vendor lock-in.         |
| **One-Off Custom Development**          | Quarters     | Wherever engineering builds and maintains it                                                     | Full control, but every new workflow starts a long IT queue and bespoke upgrade upkeep.     |
| **Rondo**                               | **Days**     | **EnterpriseOne desktop, Zebra & Honeywell handhelds, and Ignition plant HMIs — from one build** | **Open, zero extra server for Classic Pages, and clean export to standalone code anytime.** |

---

## Build once. Run everywhere JD Edwards work happens.

Design a workflow once in **Rondo Studio** on top of your existing JD Edwards Orchestrations, then publish it wherever your teams actually work — without rebuilding it for each device.

### EnterpriseOne Desktop (Classic Pages)

- Runs directly inside EnterpriseOne using the user’s existing sign-in, roles, and security — with **no separate web server** to host or maintain.
- Turns multi-screen EnterpriseOne processes into a single, task-focused workspace — clear status, fast keyboard navigation, and zero UI design work required.
- Publish updates instantly through **Rondo Player**, or export a single upload-ready Classic Page package for standard UDO promotion across environments.

### Rugged Warehouse Handhelds (Android & iOS)

- Purpose-built for **Zebra and Honeywell** scanners, bright warehouse lighting, and gloved hands — not a shrunken desktop webpage.
- Supports hardware barcode scanning, camera capture, attachment photos, and thermal label printing out of the box.
- **Survives dead zones and dropped sessions.** Work stays saved locally on the device through battery swaps or Wi-Fi drops, and operators can re-authenticate inline without losing their place.

### Plant-Floor HMIs (Ignition 8.3)

- Runs the exact same workflows inside **Ignition Perspective** on high-contrast plant-floor terminals.
- Connects directly to plant equipment over **OPC-UA**, checking live machine and PLC status before writing back to JD Edwards.
- Keeps ERP credentials off the plant floor while coordinating shared stations safely through the Ignition Gateway.

### Orchestrator Workbench

- Visualize, inspect, and dry-run your JD Edwards Orchestrations alongside the workflows that depend on them.
- See which desktop, handheld, and plant-floor apps will be affected **before** you change an orchestration or promote a package.

---

## Start in minutes. Never hit a ceiling.

Most tools force a trade-off: easy for business analysts at the start, or flexible for engineers at the end. Rondo gives your team a smooth path from day one to mission-critical scale:

1. **Run** — Operators use published workflows right inside EnterpriseOne, on warehouse scanners, or at plant-floor terminals.
2. **Adjust** — Power users and business analysts tweak labels, columns, default filters, and instructions without waiting on a sprint cycle.
3. **Compose** — Business analysts wire existing Orchestrations into multi-step apps using a visual drag-and-drop studio and live device preview.
4. **Automate** — Technical analysts add validation rules, conditional steps, and custom workflow logic inside a safe, sandboxed runtime.
5. **Freeze or Eject** — Package an immutable release for formal change control, or export the workflow into a standalone, Git-owned codebase with zero vendor lock-in.

---

## Built for real ERP transactions, not demos

In JD Edwards, an unhandled timeout isn’t a harmless UI glitch — it’s a duplicate shipment, a wrong inventory balance, or a broken journal batch. Rondo bakes ERP safety into every workflow automatically:

- **No silent double-posting.** If a connection drops, a session expires, or JD Edwards returns a warning, Rondo never blindly retries a write. It flags the item clearly so the operator can verify in EnterpriseOne before acting again.
- **No collisions across tabs or stations.** Shared locks prevent the same batch or plant station from running twice at the same time, and interrupted runs recover cleanly instead of vanishing.
- **True JD Edwards data integrity.** Leading zeros on item numbers, branch/plants, and order numbers are never mangled, and an entered quantity of zero is never mistaken for blank.
- **Enterprise-ready governance.** Every workflow passes automated pre-flight safety checks before publish, supports promotion across development, test, and production, and complies with EnterpriseOne’s strict upload and browser security rules.
- **Continuously stress-tested.** Backed by over 1,000 automated tests, multi-frame failure simulations, formal workflow verification, real browser tests, and live EnterpriseOne response drift checks.

---

## Try Rondo in 60 seconds

Requires **Node 24+**, **pnpm 12+**, and **git**.

```sh
# Install and launch Rondo Studio with the built-in offline EnterpriseOne simulator
pnpm install
pnpm dev
```

No live JD Edwards server is required to explore Rondo Studio, the Orchestrator Workbench, and the handheld preview. To connect to a live EnterpriseOne AIS server, copy [`.env.example`](./.env.example) to `.env.local` and enter your dev environment URL — credentials stay local on the dev proxy and are never bundled.

### Common commands

```sh
pnpm player:dev                    # Launch Rondo Player (single-deploy Classic Page launcher)
pnpm run verify                    # Format, lint, type-check, WCAG contrast, drift, statecharts, and tests
pnpm stack:bake held-orders        # Bake a workflow into an EnterpriseOne Classic Page .zip
pnpm stack:bake held-orders --target=android
pnpm stack:bake held-orders --target=ignition
pnpm stack:eject held-orders my-held-orders
```

---

## Reusable JD Edwards SDK (`@tamesystems/jde`)

Building your own EnterpriseOne Classic Page, React Native handheld app, Ignition integration, or Node CLI/MCP without adopting Rondo Studio? Install the standalone, framework-free SDK packages directly:

```sh
pnpm add @tamesystems/jde
```

Import only what you need from cohesive subpaths (`@tamesystems/jde/wire`, `/ais`, `/jas`, `/durable`, `/floor`, `/testing`, `/classic-page`, `/orchestrator`) — or install individual packages (`@tamesystems/jde-wire`, `@tamesystems/jde-ais`, `@tamesystems/jde-jas`, `@tamesystems/durable-effects`, `@tamesystems/floor-io`, `@tamesystems/jde-classic-page`, `@tamesystems/jde-testing`, `@tamesystems/jde-orchestrator`). See [`packages/jde/README.md`](./packages/jde/README.md) and [`docs/ECOSYSTEM_PACKAGES.md`](./docs/ECOSYSTEM_PACKAGES.md).

---

## For engineers

<details>
<summary><strong>Monorepo packages &amp; apps</strong></summary>

| Package / App                                                                                                                         | Role                                                                                                                                                                                            |
| ------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [`packages/jde`](./packages/jde) (`@tamesystems/jde`)                                                                                 | **Cohesive JDE SDK Umbrella** — single-install subpath façade re-exporting all public ecosystem packages (`wire`, `ais`, `jas`, `durable`, `floor`, `testing`, `classic-page`, `orchestrator`). |
| [`packages/jde-wire`](./packages/jde-wire) (`@tamesystems/jde-wire`)                                                                  | Zero-dep JD Edwards wire codecs, bounded envelope/grid parsing, positive-evidence outcome classification, and sync Standard Schema v1 operations.                                               |
| [`packages/jde-ais`](./packages/jde-ais) (`@tamesystems/jde-ais`)                                                                     | DOM-free AIS REST transport, token & OIDC PKCE auth, v2/v3 servlet subpaths, discovery, recovery-grid reconciliation, and transport conformance tests.                                          |
| [`packages/jde-jas`](./packages/jde-jas) (`@tamesystems/jde-jas`)                                                                     | Embedded EnterpriseOne Classic Page `top.AISProxy` / `getUserInfo` / CafeOne / launcher adapter with injectable `hostWindow`.                                                                   |
| [`packages/durable-effects`](./packages/durable-effects) (`@tamesystems/durable-effects`)                                             | Zero-dep JDE-agnostic durable mutation kernel (atomic claim, revision-checked settlement, fail-closed `best-effort` guard) + `node:sqlite`, `indexeddb`, and `expo-sqlite`.                     |
| [`packages/floor-io`](./packages/floor-io) (`@tamesystems/floor-io`)                                                                  | Zero-dep shop-floor ports & codecs: scanner/audio-haptic feedback, GS1 barcodes, quantity/UoM, ZPL labels, RFID, scale, signature, and geo.                                                     |
| [`packages/jde-classic-page`](./packages/jde-classic-page) (`@tamesystems/jde-classic-page`)                                          | Node tooling for Oracle Classic Page zip validation/packaging, Vite plugin, and local/headless E1 Shell harness.                                                                                |
| [`packages/jde-testing`](./packages/jde-testing) (`@tamesystems/jde-testing`)                                                         | Universal AIS/JAS fakes, synthetic-only reply fixtures, optional `./msw` handlers, and `jde-fixtures` capture/drift CLI.                                                                        |
| [`packages/jde-orchestrator`](./packages/jde-orchestrator) (`@tamesystems/jde-orchestrator`)                                          | Lossless 19-family Orchestrator Graph IR & codecs, allowlisted `/jderest/studio` read/write client, and optional XState v6 graph analyzer.                                                      |
| [`apps/studio`](./apps/studio) (`@tamesystems/rondo-studio`)                                                                          | **Rondo Studio** — visual builder, live simulator, Android handheld preview, Orchestrator workbench, patch preview, drift check, Mode A publish, and 1-click bake.                              |
| [`apps/player`](./apps/player) (`@tamesystems/rondo-player`)                                                                          | **Rondo Player** — single-deploy EnterpriseOne Classic Page launcher loading role-scoped workflows from JDE Media Objects / `F55`.                                                              |
| [`apps/player-android`](./apps/player-android) (`@tamesystems/rondo-player-android`)                                                  | **Rondo Player (Handheld)** — Expo SDK 58 / React Native 0.88 rugged scanner app (Zebra/Honeywell, SQLite `WAL+FULL`, OIDC PKCE, ZPL).                                                          |
| [`packages/rondo-host`](./packages/rondo-host) (`@tamesystems/rondo-host`)                                                            | Rondo host façade delegating JDE transport to `@tamesystems/jde-*` plus Rondo-specific Git, AI Co-Pilot, and Ignition Gateway clients.                                                          |
| [`packages/rondo-stacks`](./packages/rondo-stacks) (`@tamesystems/rondo-stacks`)                                                      | Declarative `StackSpec` v1.2 schema, strict-CSP evaluator, preflight linter, Web Lock + durable ledger, Psychoscript runner, and `<StackRenderer>`.                                             |
| [`packages/rondo-orchestrator`](./packages/rondo-orchestrator) (`@tamesystems/rondo-orchestrator`)                                    | Rondo Orchestrator Studio UI workbench (`<OrchestratorStudio />`, `<FlowCanvas />`) built on `@tamesystems/jde-orchestrator`.                                                                   |
| [`packages/rondo-ui`](./packages/rondo-ui) (`@tamesystems/rondo-ui`)                                                                  | Kento-compiled Oracle JET Redwood DTCG 2025.10 design tokens (web CSS + RN tokens) and Remix 3 desktop ERP primitives.                                                                          |
| [`packages/rondo-ui-native`](./packages/rondo-ui-native) (`@tamesystems/rondo-ui-native`)                                             | Rugged handheld React Native UI primitives (`ScanField`, `QuantityField`, `ConfirmPanel`, `GuardedReconcileNotice`) and `<NativeStackRenderer>`.                                                |
| [`packages/rondo-packager`](./packages/rondo-packager) (`@tamesystems/rondo-packager`)                                                | Rondo Classic Page, Android/iOS Expo, Ignition Perspective, and Portal Gateway packagers built on `@tamesystems/jde-classic-page`.                                                              |
| [`packages/rondo-ignition-web`](./packages/rondo-ignition-web) & [`packages/rondo-ignition-module`](./packages/rondo-ignition-module) | Ignition 8.3 Perspective runtime bridge + Java 17 / Gradle SDK `.modl` module with OPC-UA tag allowlist, authenticated AIS proxy, and SQLite checkpoint store.                                  |

</details>

### Documentation

- **Architecture & SDK:** [Architecture Map](./docs/ARCHITECTURE.md) · [Ecosystem Packages & SDK Spec](./docs/ECOSYSTEM_PACKAGES.md) · [Interface Design Brief](./docs/DESIGN.md) · [Brand & Logo Spec](./docs/brand/BRAND.md) · [Operator Writing Style](./WRITING_STYLE.md)
- **EnterpriseOne & target deep dives:** [JDE Classic Pages Rules](./docs/JDE_CLASSIC_PAGES.md) · [Reference BA Workflows](./docs/BA_WORKFLOWS.md) · [Ignition 8.3 Setup](./docs/IGNITION_SETUP.md) · [Android Build & Device Guide](./docs/ANDROID_BUILD_AND_DEVICE_GUIDE.md)
- **Verification & release:** [Testing Strategy](./docs/TESTING.md) · [Releasing Guide](./docs/RELEASING.md) · [Security Policy](./SECURITY.md) · [Agent & Contributor Guide](./AGENTS.md)
- **Roadmap:** [Rondo Roadmap (North Star, Up Next & Open Decisions)](./docs/ROADMAP.md)

---

## License & Trademarks

Rondo and the `@tamesystems/*` packages are licensed under the **MIT License** — see [LICENSE](./LICENSE) and [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md) (including Oracle JET 21.1.0 UPL-1.0 notices for derived Redwood design tokens).

Oracle, JD Edwards, EnterpriseOne, Oracle JET, and Redwood are registered trademarks of Oracle and/or its affiliates. Ignition and Perspective are trademarks of Inductive Automation. Rondo is an independent open-source project by Tame Systems and is not affiliated with, endorsed by, or sponsored by Oracle or Inductive Automation.
