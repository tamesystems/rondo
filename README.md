<p align="left">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./docs/brand/rondo-lockup-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="./docs/brand/rondo-lockup.svg" />
    <img alt="Rondo" src="./docs/brand/rondo-lockup.svg" width="220" />
  </picture>
</p>

# The open app and Orchestrator studio for JD Edwards.

**Understand every JD Edwards Orchestration you own. Build the apps your teams actually need.**

<p align="left">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./docs/images/impact-map-dark.png" />
    <source media="(prefers-color-scheme: light)" srcset="./docs/images/impact-map.png" />
    <img alt="Rondo’s map for the question “What breaks if I change this?”. The rule “Enough quantity?” is selected. The two later steps, the P4113 form, the F4111 table, and the scanner app, Ignition HMI and schedule that call the Orchestration are marked as affected. Two boxes mark where the trail stops." src="./docs/images/impact-map.png" width="820" />
  </picture>
</p>

Rondo is in alpha and MIT licensed.

---

## What breaks if I change this?

Pick a step in any Orchestration. Rondo shows you:

- the later steps that depend on it
- the forms and tables it reads and writes
- the apps and schedules that call it
- where the trail stops, so you know what to check by hand

## See what’s different in PD. Before you promote.

Compare the same Orchestration across DV, PY and PD, step by step.

## “Success” with nothing posted? Rondo catches it.

Rondo counts a write as done only when JD Edwards confirms it. Anything else is flagged for a person to check. It is never retried blindly.

## One build. Every screen.

Turn the same Orchestrations into the apps your teams work in, with no custom base code.

| Where                   | What you get                                                    |
| ----------------------- | --------------------------------------------------------------- |
| **EnterpriseOne**       | Classic Pages and exception queues. No more exporting to Excel. |
| **Zebra and Honeywell** | Scanner apps that keep working in dead zones.                   |
| **Ignition**            | Plant-floor HMIs where bad readings never post.                 |

## Nothing new for your CNC to run.

No extra server. No second sign-in.

- **Sign-in:** the users and roles you have
- **Security:** F00950 still decides
- **Promotion:** OMW, from DV to PY to PD
- **Hosting:** runs inside Classic Pages
- **Write guard:** PY and PD start blocked
- **Open source:** MIT, in your own Git

### Runtime scope, deployment modes & supported floors

- **Mode B vs. Mode A Classic Pages:** **Mode B** (`pnpm stack:bake`) stamps one self-contained Classic Page `.zip` with zero new JDE tables, promoted through CNC OMW (`P98220W`/`P98220U`) with optional Ed25519 trust pins (`--trust-manifest` / `--trust-key`). **Mode A** deploys one reusable Player backed by `F55STACKS`/`GT55STACKS` and refuses unsigned or unpinned Stacks in production (`JPD*` / `PD*`).
- **Tools & browser floors:** Live JDE captures are verified on **EnterpriseOne Tools 9.2.26.2** (`JPS920`); Tools `9.2.7.2` and least-privilege BA role captures remain open pending a live 9.2.7.2 environment. Declarative Tier-1 Stacks run on standard enterprise browsers; confined Psychoscript scripts require **Chrome/Edge 140+**.
- **Rugged Android offline default:** Android ships read-only by default until MDM sets `allowUnqualifiedWrites: true` or physical Zebra TC52 / Honeywell CT45 battery-pull trials promote `expo-sqlite` to `strict` ([DEVICE_MATRIX.md](./packages/floor-native/DEVICE_MATRIX.md)).
- **Ignition HMI floor:** Supported on **Ignition 8.3+ (Java 17 / `jakarta.*`)** only ([IGNITION_SETUP.md](./docs/IGNITION_SETUP.md)).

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
