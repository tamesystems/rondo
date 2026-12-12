<p align="left">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./docs/brand/rondo-lockup-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="./docs/brand/rondo-lockup.svg" />
    <img alt="Rondo" src="./docs/brand/rondo-lockup.svg" width="220" />
  </picture>
</p>

# The open workflow builder for JD Edwards.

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
3. **Compose** — Business analysts wire existing Orchestrations into multi-step apps using a visual drag-and-drop studio, live device preview, and a guardrailed AI assistant.
4. **Automate** — Technical analysts add validation rules, conditional steps, and custom workflow logic inside a safe, sandboxed runtime.
5. **Freeze or Eject** — Package an immutable release for formal change control, or export the workflow into a standalone, Git-owned codebase with zero vendor lock-in.

---

## Built for real ERP transactions, not demos

In JD Edwards, an unhandled timeout isn’t a harmless UI glitch — it’s a duplicate shipment, a wrong inventory balance, or a broken journal batch. Rondo bakes ERP safety into every workflow automatically:

- **No silent double-posting.** If a connection drops, a session expires, or JD Edwards returns a warning, Rondo never blindly retries a write. It flags the item clearly so the operator can verify in EnterpriseOne before acting again.
- **No collisions across tabs or stations.** Shared locks prevent the same batch or plant station from running twice at the same time, and interrupted runs recover cleanly instead of vanishing.
- **True JD Edwards data integrity.** Leading zeros on item numbers, branch/plants, and order numbers are never mangled, and an entered quantity of zero is never mistaken for blank.
- **Enterprise-ready governance.** Every workflow passes automated pre-flight safety checks before publish, supports promotion across development, test, and production, and complies with EnterpriseOne’s strict upload and browser security rules.
- **Continuously stress-tested.** Backed by over 560 automated tests, multi-frame failure simulations, formal workflow verification, real browser tests, and live EnterpriseOne response drift checks.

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

## For engineers

<details>
<summary><strong>Monorepo packages &amp; apps</strong></summary>

| Package / App                                                                                                                         | Role                                                                                                                                                                        |
| ------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [`apps/studio`](./apps/studio) (`@tamesystems/rondo-studio`)                                                                          | **Rondo Studio** — visual builder, live simulator, Android handheld preview, Orchestrator workbench, AI patch preview, drift check, Mode A publish, and 1-click bake.       |
| [`apps/player`](./apps/player) (`@tamesystems/rondo-player`)                                                                          | **Rondo Player** — single-deploy EnterpriseOne Classic Page launcher loading role-scoped workflows from JDE Media Objects / `F55`.                                          |
| [`apps/player-android`](./apps/player-android) (`@tamesystems/rondo-player-android`)                                                  | **Rondo Player (Handheld)** — Expo SDK 58 / React Native 0.88 rugged scanner app (Zebra/Honeywell, SQLite `WAL+FULL`, OIDC PKCE, ZPL).                                      |
| [`packages/rondo-host`](./packages/rondo-host) (`@tamesystems/rondo-host`)                                                            | EnterpriseOne `top.AISProxy` / `top.getUserInfo` bridge, direct AIS v2/v3 REST client, `/discover.ais` + `/capabilities.ais`, and dev proxy helpers.                        |
| [`packages/rondo-stacks`](./packages/rondo-stacks) (`@tamesystems/rondo-stacks`)                                                      | Declarative `StackSpec` v1.2 schema, strict-CSP evaluator, JDE outcome classifier, preflight linter, Web Lock + durable ledger, Psychoscript runner, and `<StackRenderer>`. |
| [`packages/rondo-orchestrator`](./packages/rondo-orchestrator) (`@tamesystems/rondo-orchestrator`)                                    | Independent Orchestrator Studio workbench — 19 component codecs, graph IR, XState v6 analyzer, dry-run simulator, and cross-Stack drift tracer.                             |
| [`packages/rondo-ui`](./packages/rondo-ui) (`@tamesystems/rondo-ui`)                                                                  | Kento-compiled Oracle JET Redwood DTCG 2025.10 design tokens (web CSS + RN tokens) and Remix 3 desktop ERP primitives.                                                      |
| [`packages/rondo-ui-native`](./packages/rondo-ui-native) (`@tamesystems/rondo-ui-native`)                                             | Rugged handheld React Native UI primitives (`ScanField`, `QuantityField`, `ConfirmPanel`, `GuardedReconcileNotice`) and `<NativeStackRenderer>`.                            |
| [`packages/rondo-packager`](./packages/rondo-packager) (`@tamesystems/rondo-packager`)                                                | Oracle Classic Page `.zip` validator/writer, git SemVer versioning, Vite plugins, Android/Ignition generators, and the local/headless E1 Shell harness (`pnpm e1:shell`).   |
| [`packages/rondo-ignition-web`](./packages/rondo-ignition-web) & [`packages/rondo-ignition-module`](./packages/rondo-ignition-module) | Ignition 8.3 Perspective runtime bridge + Java 17 / Gradle SDK `.modl` module with OPC-UA tag allowlist, authenticated AIS proxy, and SQLite checkpoint store.              |

</details>

### Documentation

- **Architecture & design:** [Architecture Map](./docs/ARCHITECTURE.md) · [Interface Design Brief](./docs/DESIGN.md) · [Brand & Logo Spec](./docs/brand/BRAND.md) · [Operator Writing Style](./WRITING_STYLE.md)
- **EnterpriseOne & target deep dives:** [JDE Classic Pages Rules](./docs/JDE_CLASSIC_PAGES.md) · [Tools 9.2.26.2 Host Surface](./docs/JDE_HOST_SURFACE.md) · [Orchestrator Studio Surface](./docs/JDE_ORCHESTRATOR_STUDIO_SURFACE.md) · [Ignition 8.3 Setup](./docs/IGNITION_SETUP.md) · [Android Build & Device Guide](./docs/ANDROID_BUILD_AND_DEVICE_GUIDE.md)
- **Verification & release:** [Testing Strategy](./docs/TESTING.md) · [Releasing Guide](./docs/RELEASING.md) · [Agent & Contributor Guide](./AGENTS.md)
- **Roadmaps:** [HyperCard Vision & Roadmap](./docs/ROADMAP.md) · [Multi-Target Handheld Plan](./docs/ANDROID_APP_BUILDER_PLAN.md) · [World-Class Builder Tracker](./docs/WORLD_CLASS_BUILDER_PLAN.md) · [Ignition Target Plan](./docs/IGNITION_TARGET_PLAN.md) · [Orchestrator Studio Plan](./docs/ORCHESTRATOR_STUDIO_PLAN.md)
