# Ignition Perspective Target Plan (Option B: Ignition 8.3 SDK Module)

Living design and engineering plan for adding **Inductive Automation Ignition Perspective** as the third first-class runtime target in `e1-pages`, alongside **JD Edwards EnterpriseOne Classic Pages (`e1`)** and **Android Rugged Handhelds (`android`)**.

- **Target platform:** Ignition **8.3+** (Java 17, Perspective module, file-based JSON config, OpenAPI REST API, Secrets Management).
- **Primary architecture:** **Option B — Ignition Gateway SDK Module (`.modl`)** registering a native Designer palette component (`e1.stacks.player`) and Gateway `RouteGroup` proxy endpoints—reusing **100% of `@tamesystems/rondo-stacks/core` and the existing Remix 3 `<StackRenderer>` / `@tamesystems/rondo-ui`** with zero UI rewrite and zero WebDev module license required.
- **Prerequisites / Sibling docs:** [`docs/ARCHITECTURE.md`](./ARCHITECTURE.md), [`docs/ANDROID_APP_BUILDER_PLAN.md`](./ANDROID_APP_BUILDER_PLAN.md), [`docs/WORLD_CLASS_BUILDER_PLAN.md`](./WORLD_CLASS_BUILDER_PLAN.md).

---

## 1. Strategic Positioning: Completing the Three JDE Surfaces

Manufacturing and distribution enterprises running JD Edwards EnterpriseOne operate across three distinct surfaces:

| Surface | Target ID | Primary Users & Hardware | Transport & Host |
|---|---|---|---|
| **Back-Office ERP** | `e1` | Planners, buyers, CSRs, finance inside E1 JAS browser | `top.AISProxy` (JAS iframe) |
| **Warehouse Mobile** | `android` | Receivers, pickers, cycle counters on Zebra/Honeywell handhelds | Direct AIS REST (`/jderest/*`, Expo / React Native) |
| **Plant-Floor HMI / MES** | `ignition` | Line operators, quality techs, supervisors on 10–24" touch panels, SCADA stations, & Perspective tablets | **Ignition Gateway `RouteGroup` → JDE AIS REST** + live **OPC-UA / PLC Tag Bridge** |

Today, JDE shops running Ignition bridge the shop floor to JDE by hand-coding fragile Jython `system.net.httpClient` scripts per screen—usually lacking JDE outcome classification (`WARNING` / Continue-on-Error / HTTP 5xx), durable pre-dispatch checkpoints, `Unconfirmed` reconciliation guards, leading-zero string discipline, and JDE Data Dictionary/UDC awareness.

Adding an `ignition` target lets Business Analysts and engineers author a single validated `StackSpec` in Studio (`apps/studio`) and deploy it directly onto Ignition Perspective screens with **first-class PLC/OPC-UA tag bindings** and **Gateway-grade JDE write safety**.

---

## 2. Answering the Core Technical Question: Remix 3 vs. React in Ignition

### Current Monorepo Reality
Every web target in this repository (`packages/rondo-ui`, `packages/rondo-stacks/<StackRenderer>`, `apps/studio`, `apps/player`) is built with **Remix 3 (`remix/component`)**, **not** React. `scripts/architecture.test.ts` explicitly forbids importing `react` inside `e1-host`, `e1-packager`, `e1-stacks`, and `e1-ui`. Today, `react` is only used by the native Android packages (`packages/rondo-ui-native`, `apps/player-android`) because React Native requires it.

### Why React Appears in the Ignition SDK
Ignition Perspective's browser runtime (`@inductiveautomation/perspective-client`) is built on React. To appear as a native, drag-and-drop component in the Ignition Designer Component Palette—complete with Designer property bindings, tag bindings, and Perspective layout participation—a custom component module must register a React component with Perspective's client registry and render a root element carrying `{...this.props.emit()}`.

### The Solution: A ~60-Line React Mount Shell Hosting Remix 3 Unchanged
We do **not** rewrite `<StackRenderer>` or `@tamesystems/rondo-ui` in React, and we do **not** bundle a second UI library. Instead, we quarantine React to a tiny Perspective SDK adapter package (`packages/rondo-ignition-web`) that mounts our existing Remix 3 runtime directly into Perspective's host `<div>`—the exact same `createRoot(container).render(...)` pattern already used in `apps/player/app/main.tsx`:

```tsx
// Conceptual bridge inside packages/rondo-ignition-web (uses Perspective's external window.React)
import * as React from 'react'
import { Component, type ComponentProps } from '@inductiveautomation/perspective-client'
import { createRoot, type Root } from 'remix/component'
import { IgnitionStackHost } from './IgnitionStackHost.tsx' // pure Remix 3

export class E1StackPlayerBridge extends Component<ComponentProps<E1StackPlayerProps>> {
  private hostRef = React.createRef<HTMLDivElement>()
  private remixRoot: Root | null = null

  componentDidMount(): void {
    const el = this.hostRef.current
    if (!el) return
    this.remixRoot = createRoot(el)
    this.syncRemix()
  }

  componentDidUpdate(): void {
    this.syncRemix()
  }

  componentWillUnmount(): void {
    this.remixRoot?.dispose()
    this.remixRoot = null
  }

  private syncRemix(): void {
    this.remixRoot?.render(
      <IgnitionStackHost
        props={this.props.props}
        store={this.props.store}
        emitEvent={this.props.componentEvents}
      />,
    )
  }

  render(): React.ReactNode {
    return <div {...this.props.emit()} data-e1-ignition-host="true" ref={this.hostRef} />
  }
}
```

### Why This Bridge Is Ideal
1. **Zero UI duplication:** Every block in `StackRenderer` (`form`, `table` with QBE/editable cells/formulas/grouping/bulk recovery, `chart`, `metrics`, `facts`, `split`, `attachments`, `fileUpload`, `DetailDrawer`, `ModalDialog`, `GuardedReconcileNotice`, Level 4 `Psychoscript`) works identically in Ignition on day one.
2. **Zero React bloat:** `react`, `react-dom`, and `@inductiveautomation/perspective-client` are marked `external` in Vite/Rollup so the bundle consumes Perspective's own `window.React` and `window.PerspectiveClient` globals.
3. **Clean CSS & Theme Isolation (Light DOM, No Shadow DOM Friction):** Because `@tamesystems/rondo-ui` uses Remix 3's `css` prop (scoped hashed classes injected into the document stylesheet) alongside `darkThemeScope` (`packages/rondo-ui/src/styles.ts`), mounting in Light DOM with a scoped container reset (`[data-e1-ignition-host]`) keeps Remix 3 styles working natively, automatically syncs Redwood light/dark mode to Perspective's active `session.props.theme`, and supports a new **`density: 'hmi'`** mode (48–56px touch targets for gloved-hand factory panels).
4. **Package Boundaries Stay Intact:** `scripts/architecture.test.ts` continues to forbid `react` in `e1-host`, `e1-packager`, `e1-stacks`, and `e1-ui`. Only `packages/rondo-ignition-web` (the 60-line Perspective mount bridge) is permitted to reference the external `react` peer alongside `remix/component`.

---

## 3. System Architecture (Gateway ↔ Perspective Client ↔ JDE AIS ↔ PLCs)

```text
┌────────────────────────────────────────────────────────────────────────────┐
│                   JDE App Builder Studio (`apps/studio`)                   │
│  • Preview: [E1 Desktop 1000px] | [Android 360×640] | [Ignition 1280×800] │
│  • Live Mock PLC Tag Drawer (values + Good/Bad/Uncertain quality toggles)  │
│  • Preflight Lint + Mode A Publish + `pnpm stack:bake/eject --target=ignition`
└──────────────────────────────────────┬─────────────────────────────────────┘
                                       │ Validated StackSpec v1.2 (JSON)
                                       ▼
┌────────────────────────────────────────────────────────────────────────────┐
│            Ignition 8.3 Gateway (`E1Stacks.modl` — Java 17 SDK)            │
│                                                                            │
│  1. ComponentDescriptor (`e1.stacks.player`)                               │
│     • Registers Designer palette component ("JD Edwards → E1 Stack Player")│
│     • Exposes Designer props: `mode`, `stackId`, `bakedSpec`, `viewport`,  │
│       `theme`, `connectionProfile`, `tagInputs`, `tagOutputs`              │
│                                                                            │
│  2. ComponentModelDelegate (per Perspective component instance)            │
│     • Bridges Perspective Tag Bindings + GatewayTagManager (read/write +   │
│       OPC-UA quality codes) without browser polling                        │
│     • Reads `session.props.auth` (OIDC user, roles, bearer token) on server│
│     • Fires native Perspective Component Events (`onMutationSuccess`,      │
│       `onMutationUnconfirmed`, `onMutationFailure`, `onCardChanged`)       │
│                                                                            │
│  3. RouteGroup REST Proxy (`/data/e1-stacks/*` — NO WebDev license needed) │
│     • POST `/ais/invoke`        → Gateway-to-AIS HTTPS proxy (TLS, byte    │
│                                   bounds, full I/O deadline, CSRF-checked) │
│     • GET/PUT/DEL `/checkpoints`→ Gateway SQLite (WAL + FULL) durable      │
│                                   checkpoint & bulk recovery ledger + lock │
│     • GET `/catalog`            → Role-scoped Mode A JDE catalog           │
│     • GET `/health`             → AIS + Secrets + SQLite diagnostics       │
└───────────────────────────────┬─────────────────────────────┬──────────────┘
                                │ HTTPS (OIDC Bearer /        │ OPC-UA / PLC
                                │ AIS Token / 8.3 Secrets)    │ Tag Provider
                                ▼                             ▼
                  ┌──────────────────────────┐  ┌───────────────────────────┐
                  │ JDE EnterpriseOne AIS    │  │ Plant PLCs / Scales /     │
                  │ `/jderest/v3/orchestrator│  │ Barcode Readers / MES     │
                  │ `/jderest/v2/*`          │  │ (`[default]Line1/...`)    │
                  └──────────────────────────┘  └───────────────────────────┘
```

### Why Gateway-Side Execution Is a Major Safety Upgrade
In `e1` and `android`, the browser tab or handheld sends HTTP requests directly to AIS, so a client crash or Wi-Fi drop mid-flight leaves the client blind to whether JDE committed the write.

In Ignition, the browser submits a mutation intent to the **Ignition Gateway** (`/data/e1-stacks/ais/invoke`), which:
1. Acquires a Gateway-level per-`(stationKey, specId)` mutex and writes the `in-flight` checkpoint into the Gateway's durable SQLite (`WAL` + `synchronous = FULL`) store **before** calling JDE AIS.
2. Dispatches the HTTP request from the Ignition Gateway server (typically on reliable plant/server Ethernet) to JDE AIS.
3. Updates the checkpoint row to `settled` (or `unknown` if the Gateway↔AIS hop timed out, dropped, returned HTTP 5xx, or returned a JDE `WARNING`).

If a line-side touchscreen browser freezes or a forklift tablet roams across Wi-Fi APs mid-submit, the Gateway **still receives JDE's reply and commits the settled outcome**. When the operator reconnects, they immediately see the true result instead of a false `Unconfirmed` block.

---

## 4. Capability Parity Matrix (`e1` vs. `android` vs. `ignition`)

| Capability | `e1` Classic Page | `android` Handheld | `ignition` Perspective (`.modl`) |
|---|---|---|---|
| Orchestrations (`invoke`, `invokeWithFiles`) | `top.AISProxy` | Direct AIS REST | Gateway `RouteGroup` → AIS REST (no browser CORS) |
| Discovery, DataBrowse, UDCs (`F0005`), Jargon, Watchlists, Widgets | `/jde/*.ais` | `/jderest/v2/*` | Gateway `RouteGroup` → `/jderest/v2/*` |
| Native Media Objects (`F00165`) | `/jde/file/*` | `/jderest/v2/file/*` + camera | Gateway proxy → `/jderest/v2/file/*` (file upload + camera on Perspective Mobile) |
| User Profile (`$user.*`) & Roles (`F95921`) | `top.getUserInfo()` | AIS `tokenrequest` / OIDC | Perspective `session.props.auth` + AIS `userInfo` + `F95921` |
| Mode A Stack Catalog & Publish | `apps/player` | `apps/player-android` | `e1.stacks.player` (`mode: "catalog"`) + starter Launcher view |
| Durable Checkpoints & Bulk Lock | Web Locks + `sessionStorage` | In-process mutex + `expo-sqlite` | **Gateway mutex + Gateway SQLite (WAL+FULL)** |
| Level 4 `Psychoscript` | Full (WebCrypto VM) | Mode B / MDM only | **Full** (runs inside Perspective browser via `@tamesystems/rondo-stacks/core`) |
| Barcode Scanning | Manual / USB wedge | Hardware wedge + Zebra/Honeywell Android Intents | USB/Bluetooth keyboard-wedge (`ScanField`) + Perspective Mobile camera + **PLC-connected fixed scanner tags** |
| **Live PLC / OPC-UA Tags (`$tag`, `writeTag`)** | Not applicable | Not applicable | **Native** (via Designer tag bindings + `ComponentModelDelegate`) |
| JAS Shell Launchers (`openE1App`, `openE1Ube`, `openFastPath`, `cafeOneParams`) | Native `window.top` | Blocked/warned by lint | **Blocked/warned by lint** (`IGNITION_UNSUPPORTED_E1_ACTION`) |
| Operator Feedback | Visual banners | Audio tones + haptics | Visual banners + high-contrast HMI alerts + Perspective `onMutation*` events (can drive horn/stack-light tags!) |

---

## 5. Non-Negotiable JDE Domain Invariants on Ignition

All five platform invariants from [`docs/ANDROID_APP_BUILDER_PLAN.md`](./ANDROID_APP_BUILDER_PLAN.md) hold, plus **three Ignition-specific safety rules**:

1. **Uncertain writes never auto-replay:** Timeouts, dropped Gateway↔AIS sockets, truncated bodies, HTTP 5xx, JDE `WARNING` / Continue-on-Error replies, or Gateway restarts mid-flight settle to `unknown` (`Unconfirmed`) and lock further writes behind `GuardedReconcileNotice`.
2. **Checkpoint before dispatch:** The Gateway SQLite checkpoint row is fsynced (`WAL` + `synchronous = FULL`) *before* the Gateway dispatches the HTTP request to JDE AIS.
3. **Leading-zero strings stay strings:** JDE identifiers (`AN8`, `MCU`, `DOCO`, `KCOO`, `LITM`, `LOTN`) remain strings across Perspective props, tag bindings, and AIS payloads (even when an Ignition PLC tag is numeric, string conversion preserves formatting when mapped through a formatted string tag or expression).
4. **Zero is not blank:** Quantity `0` (e.g., zero scrap reported, zero count) is distinct from empty/unentered.
5. **Server-side authority:** JDE AIS enforces UDO/application security on every call.
6. **(Ignition-Specific) OPC-UA Tag Quality Gate:** Ignition tags carry explicit quality codes (`Good`, `Uncertain`, `Bad_Stale`, `Bad_NotConnected`, etc.). The runtime **never** silently coerces a `Bad` or `Uncertain` PLC tag into `0` or `""`. If a form field or mutation input depends on a non-`Good` tag, the UI displays an inline tag-quality fault banner and blocks mutation submission until the tag returns `Good` (or an operator explicitly switches to manual entry when allowed).
7. **(Ignition-Specific) PLC Handshake Ordering:** A `writeTag` action (e.g., setting `[default]Line1/MES/CompleteAck = true`) **must not** run before JDE confirms a mutation. Preflight lint blocks `writeTag` in `onEnter`/`onChange` and warns whenever `writeTag` is placed as a sibling of a mutation instead of inside its `onSuccess` chain.
8. **(Ignition-Specific) Perspective 8.3 Offline Mode Guard:** Ignition 8.3's Perspective Offline Mode automatically queues and replays local inputs on reconnect. Because `e1.stacks.player` routes mutations through the Gateway `RouteGroup` proxy, disconnected HMI panels display a clear **"Gateway Connection Lost — Mutations Disabled"** banner rather than silently queuing non-idempotent JDE writes. (Opt-in idempotent offline queueing remains gated behind Phase 11's explicit `offlineQueueable: true` contract.)

---

## 6. Authentication & Security Model (Ignition Gateway ↔ JDE AIS)

Each Gateway connection profile (configured in Ignition 8.3's file-based Gateway config / REST API) supports three authentication modes:

1. **Shared OIDC SSO Passthrough (Recommended — Default for Enterprise):**
   - Both Ignition's IdP and JDE AIS (Tools 9.2.26+) trust the same OIDC provider (Entra ID, Okta, Keycloak).
   - `ComponentModelDelegate` reads the Perspective session's OIDC access token & claims from `session.props.auth` server-side on the Gateway and attaches `Authorization: Bearer <token>` on outgoing AIS requests.
   - **Result:** True per-operator JDE UDO security and audit trails with single sign-on; zero credentials ever enter browser storage.
2. **Per-Session JDE AIS `/tokenrequest` (Shared Kiosk / Badge-Tap HMI):**
   - For shared floor terminals where operators do not have individual OIDC logins, the component prompts for JDE credentials (or badge-mapped login) and exchanges them on the Gateway via `/jderest/v2/tokenrequest`.
   - The AIS token is stored **only in Gateway session memory** (never sent to the browser or persisted to disk). On HTTP `444` expiry, the Gateway returns a structured `SESSION_EXPIRED` response and `IgnitionStackHost` shows an inline re-auth modal **without unmounting `StackSession` or losing unsaved form/scrap state**.
3. **Gateway Service Account via Ignition 8.3 Secrets Management (Controlled Fallback):**
   - Uses `system.secrets` / Gateway `SecretProvider` (HashiCorp Vault, Azure Key Vault, AWS Secrets Manager, or Ignition Embedded Secrets) so zero plaintext passwords exist in project JSON or scripts.
   - Automatically injects `session.props.auth.userName` (or badge ID) as an audit metadata input. Marked with a clear admin/lint warning because JDE UDO authorization executes under the service account rather than the individual operator.

**Browser-to-Gateway Hardening:**
- All `/data/e1-stacks/*` mutating routes enforce Ignition 8.3's **`X-CSRF-Token`** header and Perspective session authentication (`AccessControlStrategy` bound to authenticated Perspective sessions—never `OPEN_ROUTE`).
- Gateway-to-AIS HTTP client enforces HTTPS-only endpoints (unless an explicit dev flag is set on non-prod Gateways), configurable CA truststore, strict request/response byte limits (matching `packages/rondo-host/src/ais-auth.ts`), and full end-to-end I/O deadlines.

---

## 7. `StackSpec` v1.2 Extensions & Target-Aware Linting

### Schema Additions (`packages/rondo-stacks/src/spec.ts`)
Keep all additions backwards-compatible with `version: 1` (or bump to optional v1.2 fields with full v1 compatibility):

```ts
export type StackTarget = 'e1' | 'android' | 'ignition'

export interface TagBindingSpec {
  /** Logical key referenced via `{ $tag: '<key>' }` or `writeTag`. */
  readonly label: string
  /** Default Ignition tag path (overridable in Designer via `props.tagInputs`/`tagOutputs`). */
  readonly defaultPath?: string | undefined
  readonly mode: 'read' | 'write'
  readonly dataType?: 'string' | 'number' | 'boolean' | undefined
  /** Require `Good` OPC-UA quality before allowing mutations that read this tag (default: true). */
  readonly requireGoodQuality?: boolean | undefined
}
```

- **`StackSpec.tags?: Readonly<Record<string, TagBindingSpec>>`** — Declares expected PLC/OPC-UA signals alongside `orchestrations`.
- **`BindingExpr` additions:**
  - `{ readonly $tag: string }` — Reads the live value of a declared tag (or Designer-bound `tagInputs[key]`).
  - `{ readonly $tagQuality: string }` — Reads the normalized quality (`'good' | 'uncertain' | 'bad' | 'unknown'`).
- **`PredicateExpr` addition:**
  - `{ readonly op: 'tagGood'; readonly tag: string }` — True only when the declared tag is connected with `Good` quality.
- **`StackAction` addition:**
  - `{ readonly type: 'writeTag'; readonly tag: string; readonly value: BindingExpr; readonly confirm?: boolean }` — Writes a declared `mode: 'write'` tag via `ComponentModelDelegate` / `GatewayTagManager`.

### Preflight Lint Rules (`packages/rondo-stacks/src/lint.ts`)
- `IGNITION_UNSUPPORTED_E1_ACTION` — Error if `ignition`-only (warning if multi-target with `e1`) when using `openE1App`, `openE1Ube`, `openFastPath`, `openMessageCenter`, or `cafeOneParams`.
- `IGNITION_UNKNOWN_TAG` — Error if `{ $tag }`, `{ $tagQuality }`, `tagGood`, or `writeTag` references a key missing from `spec.tags`.
- `IGNITION_READONLY_TAG_WRITE` — Error if `writeTag` targets a `mode: 'read'` tag.
- `IGNITION_TAG_WRITE_AUTO_TRIGGER` — Error if `writeTag` is placed in `onEnter` or `onChange` (matching `MUTATION_ON_ENTER` / `MUTATION_ON_CHANGE`).
- `IGNITION_TAG_WRITE_BEFORE_CONFIRM` — Warning if `writeTag` appears in the same action list as a `mode: 'mutation'` `callOrchestration` rather than inside its `onSuccess` chain.
- `IGNITION_NON_IGNITION_TAG_USAGE` — Warning if `spec.tags` is used on an `e1`-only or `android`-only Stack (reminding authors that `$tag` evaluates to `null` outside Ignition).

---

## 8. Deployment Modes (Mode A, Mode B, Level 5)

| Mode | Command / Workflow | Output Artifact | When to Use |
|---|---|---|---|
| **Mode A (Single Player)** | Install signed `E1Stacks-<ver>.modl` once on the Gateway + publish Stacks in Studio | Reusable `E1StackPlayer` Designer component (`mode: "catalog"` or `"pinned"`) + optional Launcher Perspective project `.zip` | Rapid multi-app rollout across plants; central JDE role-scoped catalog updates without touching Ignition projects |
| **Mode B (Baked Perspective Project)** | `pnpm stack:bake <stack> --target=ignition [--project=<name>] [--profile=<name>] [--out=<file.zip>]` | Importable Ignition Project `.zip` (`project.json`, `views/E1Stacks/<id>/view.json` embedding `e1.stacks.player` with `bakedSpec` JSON pinned + `page-config/data.json` + pre-wired Designer tag bindings) | Strict plant-floor change control where a validated `StackSpec` version must be frozen inside an Ignition project export |
| **Level 5 (Eject to Ignition 8.3 Git Project)** | `pnpm stack:eject <stack> <slug> --target=ignition [--gateway-url=https://...]` | Clean Ignition 8.3 Git-ready project directory (`projects/<slug>/`) with `e1.stacks.player` view, header/dock navigation shell, Jython event hooks (`onMutationSuccess` / `onMutationUnconfirmed`), and optional 8.3 REST API push script | Controls engineers customizing surrounding SCADA/MES docks, alarm journals, or PLC interlocks in Designer |

---

## 9. Phased Implementation Plan

### Phase I-1 — Platform-Neutral Tag Contract, `StackSpec` v1.2, HMI Density & Studio Simulator ✅
Extend core specs, runtime, linter, and Studio **without requiring a live Ignition Gateway or Java toolchain yet**.

- [x] Extend `packages/rondo-stacks/src/spec.ts`: add `'ignition'` to `StackTarget`, add `tags?: Record<string, TagBindingSpec>`, `{ $tag }`, `{ $tagQuality }`, `op: 'tagGood'`, and `writeTag` action.
- [x] Extend `packages/rondo-stacks/src/eval.ts` & `stack-session.ts`:
  - Add injectable `StackTagBridge` interface (`getSnapshot()`, `subscribe()`, `writeTag(key, value)`) to `StackSession` (`packages/rondo-stacks/src/ignition-tags.ts`).
  - Enforce the **OPC-UA Tag Quality Gate** and **Gateway Connection Lost** guard before dispatching any mutation whose evaluated inputs read a tag with `requireGoodQuality !== false`.
- [x] Extend `packages/rondo-stacks/src/lint.ts` with all Ignition preflight rules (`IGNITION_*`).
- [x] Add `hmiDensityScope` (52px/44px touch targets & larger body copy for gloved hands) to `packages/rondo-ui/src/styles.ts` and wire `viewport?: 'desktop' | 'handheld' | 'hmi'` in `packages/rondo-stacks/src/StackRenderer.tsx`.
- [x] Add **Ignition HMI Preview Mode (`1280×800` industrial bezel + Mock PLC Tag & Quality Drawer + Gateway Disconnect Toggle)** in `apps/studio` Studio (`IgnitionSimBar.tsx` + `App.tsx`) alongside Desktop and Android previews.
- [x] Unit and happy-dom tests (`packages/rondo-stacks/src/ignition-phase1.test.tsx`) covering `$tag` evaluation, `Bad` tag quality mutation blocking, `writeTag` ordering lint, and HMI viewport rendering.

**Exit criteria:** `pnpm run verify` passes; BAs can author, lint, and interactively test tag-driven JDE manufacturing Stacks entirely inside Studio.

---

### Phase I-2 — Ignition Host Transport (`@tamesystems/rondo-host`) & Remix-in-React Perspective Bridge (`packages/rondo-ignition-web`) ✅
Build the browser-side Ignition transport and the thin React→Remix 3 mount shell, fully testable in happy-dom / Chrome before touching Java.

- [x] Add `packages/rondo-host/src/ignition-gateway-client.ts` (exported via `@tamesystems/rondo-host`):
  - Implements `EnterpriseOne` / `OrchestrationClient` by posting to `/data/e1-stacks/ais/invoke` with `X-CSRF-Token`, bounded response parsing, `AisSessionExpiredError` (`444`), and `OutcomeUnknownError` on HTTP 5xx/timeouts.
  - Preserves all `@tamesystems/rondo-host` zero-UI-dependency rules (`scripts/architecture.test.ts`).
- [x] Add `createIgnitionRuntimeEnv()` and `createPerspectiveTagBridge()` in `packages/rondo-ignition-web/src/runtime-env.ts`:
  - Implements async `StackStorage` backed by `/data/e1-stacks/checkpoints/{stationKey}/{specId}` + `StackLockManager` delegating lock acquisition to the Gateway.
- [x] Create `packages/rondo-ignition-web` (`@tamesystems/rondo-ignition-web`):
  - Thin React `E1StackPlayerBridge` class conforming to `@inductiveautomation/perspective-client` (`emit()`, `props`, `componentEvents`).
  - Mounts `IgnitionStackHost` via `remix/component`'s `createRoot()` inside `<div data-e1-ignition-host="true">`.
  - Syncs Perspective `session.props.theme` → `darkThemeScope`, Perspective `props.tagInputs` → `StackTagBridge`, and `StackSession` events → Perspective `componentEvents.fireEvent(...)`.
  - Handles inline `444` re-authentication modal cleanly without unmounting `StackSession`.
  - Vite library build (`packages/rondo-ignition-web/vite.config.ts`) emitting a self-contained JS bundle with `react`, `react-dom`, and `@inductiveautomation/perspective-client` externalized.
- [x] Update `scripts/architecture.test.ts` to allow `react` strictly inside `packages/rondo-ignition-web` while keeping `e1-host`, `e1-ui`, `e1-stacks`, `e1-orchestrator`, and `e1-packager` 100% React-free.
- [x] Add happy-dom lifecycle & mock Gateway tests (`packages/rondo-host/src/ignition-gateway-client.test.ts`, `packages/rondo-ignition-web/src/ignition-bridge.test.tsx`).

**Exit criteria:** Mounting `E1StackPlayerBridge` / `IgnitionStackHost` against a mock Ignition Gateway renders `<StackRenderer viewport="hmi">`, streams tag updates, blocks writes on `Bad` tag quality, recovers cleanly from simulated `444` expiry without losing form state, and disposes cleanly with zero listener leaks.

---

### Phase I-3 — Ignition 8.3 SDK Module (`packages/rondo-ignition-module` — Java 17 / Gradle) ✅
Implement the Gateway/Designer `.modl` wrapping `packages/rondo-ignition-web`.

- [x] Scaffold Gradle Kotlin DSL multi-project build (`common`, `gateway`, `designer`) using Java 17 bytecode (`--release 17`), Ignition 8.3.11 SDK, Jakarta EE (`jakarta.servlet.*`), and `io.ia.sdk.modl:0.5.0`:
  - `common`: `E1StackPlayerDescriptor` (`id = "e1.stacks.player"`, Designer palette under `JD Edwards`, `/props.schema.json`, 4 component events, mounted `/res/e1-stacks/e1-stacks-perspective.umd.js`), `ConnectionProfileConfig`, and `TagAllowlistPolicy`.
  - `designer`: `E1StacksDesignerHook` registering `E1StackPlayerDescriptor` in Perspective Designer's `DesignerComponentRegistry` with clean shutdown unregistration and zero live JDE calls in Designer.
  - `gateway`:
    - `E1StacksGatewayHook` extending `AbstractGatewayModuleHook` with `getMountPathAlias() = "e1-stacks"` and `getMountedResourceFolder() = "mounted"`.
    - `E1StackPlayerModelDelegate` (`ComponentModelDelegate`): enforces `TagAllowlistPolicy` before writing via `GatewayTagManager.writeAsync`, rejecting undeclared/read-only tags and emitting `onTagWriteResult` / `onTagWriteRejected`.
    - `E1StacksRouteCore` + `RouteGroup` REST handlers (`mountRouteHandlers` at `/data/e1-stacks/*`, authenticated session `AccessControlStrategy` + `X-CSRF-Token` guard):
      - `POST /ais/invoke` — Java 17 `HttpClient` AIS v2/v3 proxy (`AisProxyClient` with HTTPS enforcement, orchestration prefix allowlist, byte bounds, I/O timeouts, OIDC Bearer / RAM `AisSessionVault` / `SecretResolver` auth, and checkpoint-before-dispatch).
      - `POST /ais/reauth` — Kiosk per-session `/jderest/v2/tokenrequest` exchange keeping tokens strictly in Gateway RAM (`AisSessionVault`).
      - `GET/PUT/DELETE /checkpoints/:station/:key` & `POST/DELETE /locks/:station/:name` — Gateway SQLite (`WAL` + `synchronous = FULL`) durable `CheckpointStore` + atomic per-`(station, lockName)` mutex leases (`409 Conflict` on contention).
      - `GET /health` — Connection profile, AIS `/jderest/v2/capabilities` reachability, authMode, and SQLite WAL diagnostics.
- [x] Add Ignition 8.3 file-based JSON connection profile config (`ProfileRegistry` reading `{moduleConfigDir}/profiles.json`) and `docs/IGNITION_SETUP.md`.
- [x] JUnit 5 tests (`CommonPolicyAndDescriptorTest`, `GatewaySafetyIntegrationTest`) covering checkpoint-before-dispatch durability across SQLite reopen, HTTP `5xx` & oversized reply `OutcomeUnknown` without retry, JDE `WARNING` passthrough, HTTP `444` token invalidation & RAM-only re-auth, CSRF/session rejection, per-station lock contention, and tag allowlist + `Bad`/`Uncertain` quality gating.
- [x] Verified end-to-end with `pnpm run ignition:build` producing `packages/rondo-ignition-module/build/E1Stacks-0.1.0.unsigned.modl` containing `mounted/e1-stacks-perspective.umd.js`, `module.xml`, all 3 scope JARs, and `sqlite-jdbc`.

**Exit criteria:** `./gradlew build` compiles and packages an installable `E1Stacks-<version>.modl` that loads cleanly into an Ignition 8.3 Gateway and renders live JDE Stacks inside Perspective Designer & Perspective Session.

---

### Phase I-4 — Manufacturing Templates, Mode B Bake, Level 5 Eject & Studio Handoff ✅
Close the authoring-to-plant-floor loop for Business Analysts and controls engineers.

- [x] Ship 3 generic, orchestration-parameterized **Manufacturing / MES Stack Templates** in Studio (`apps/studio/app/stacks/ignition-templates.ts`, wired into `templates.ts`):
  1. **Work Order Completion + Scale Weight** (`P31114` orchestration + read-only scale net-weight `$tag` + `onSuccess` PLC completion handshake `writeTag`)
  2. **Production Scrap & Reason Reporting** (`F0005` UDC reason codes + quantity field where `0` is valid + shift/line context)
  3. **Line Material Issue & Lot Consumption** (`P31113` orchestration + barcode scan + lot availability table + `F00165` photo/note attachment)
- [x] Build `packages/rondo-packager/src/ignition-project.ts` + `scripts/ignition-generators.ts` (mirroring `scripts/android-generators.ts`) and wire `--target=ignition` into:
  - `scripts/bake-stack.ts` (`pnpm stack:bake <stack> --target=ignition`) → generates a validated Ignition 8.3 Perspective Project `.zip` (`project.json`, `com.inductiveautomation.perspective/views/E1Stacks/<id>/view.json` + `resource.json`, `page-config/config.json`, Jython event hooks) with `e1.stacks.player` configured in `baked` mode and default tag bindings wired.
  - `scripts/eject-stack.ts` (`pnpm stack:eject <stack> <slug> --target=ignition`) → ejects a Git-ready Ignition 8.3 project directory under `projects/<slug>/` with companion Jython event hooks and `push-to-gateway.mjs`.
- [x] Add an **Ignition Perspective (.zip)** tab inside `apps/studio/app/stacks/ExportHandoffModal.tsx` (configure project name, Gateway connection profile, page route, and download the Mode B `.zip` or turnkey Mode A Launcher `.zip` directly from the browser using `@tamesystems/rondo-packager/ignition`).
- [x] Ship turnkey **Mode A Ignition Launcher Project `.zip`** generation (`mode: 'catalog'`) in both Studio Export and CLI (`--mode=catalog`).

**Exit criteria:** `pnpm stack:bake handheld-transfer --target=ignition` and `pnpm stack:eject` produce valid Ignition 8.3 archives tested against schema & resource manifest assertions (`scripts/ignition-generators.test.ts`).

---

### Phase I-5 — Production Hardening, Module Signing & Real Ignition 8.3 Docker Smoke Test ✅
Prove the full stack end-to-end against a real Ignition 8.3 Gateway in CI.

- [x] Configured `.modl` signing via `io.ia.sdk.modl` (`SignModule` wired to `IGNITION_SIGNING_*` env vars / Gradle PKCS#12 properties in `packages/rondo-ignition-module/build.gradle.kts`) and documented air-gapped Gateway installation, `profiles.json`, and signing in `docs/IGNITION_SETUP.md`.
- [x] Added `scripts/smoke-ignition.ts` (`pnpm run smoke:ignition` + `--docker`):
  - Fast Chrome mode verifies the real compiled `e1-stacks-perspective.umd.js` bundle in real headless Chrome (`ComponentRegistry` auto-registration, `StackRenderer viewport="hmi"`, `Bad_Stale` OPC-UA mutation blocking with 0 AIS calls, HTTP 500 → `GuardedReconcileNotice`, browser unmount/remount durable checkpoint recovery, and post-ack `onMutationSuccess` + `writeTag` dispatch).
  - `--docker` mode boots `inductiveautomation/ignition:8.3` with the built `E1Stacks-*.modl`, a mock JDE AIS HTTP server, `profiles.json`, and a baked Mode B Perspective project, verifies `/res/e1-stacks/e1-stacks-perspective.umd.js` served live by the Ignition Gateway, and executes the headless Chrome smoke suite.
- [x] Added GitHub Actions workflow `.github/workflows/ignition-module.yml` (triggered on changes to `packages/e1-ignition-*`, `packages/rondo-host/src/ignition-*`, `packages/rondo-packager/src/ignition-*`, and `scripts/ignition-*` / `smoke-ignition.ts`) and integrated `.modl` version stamping (`ignitionModlVersion`, `ignitionModlFilename`, `stampIgnitionModl`, `E1_RELEASE_WITH_IGNITION=1`) into `scripts/release.ts` + `scripts/release.test.ts`.

---

### Phase I-6 — Post-V1 Enhancements (Optional / Customer-Driven)
- [ ] **Direct Ignition 8.3 REST API Push:** `pnpm stack:bake --target=ignition --gateway-url=https://...` pushing project resources directly via Ignition 8.3's OpenAPI REST API using RBAC API keys.
- [ ] **Ignition 8.1 LTS Compatibility Build (if demanded by legacy plants):** Secondary Gradle build matrix targeting Java 11 / `javax.servlet` + legacy `mountServlet` if customers have not yet upgraded from 8.1 to 8.3.
- [ ] **Zero-`.modl` Native `view.json` Exporter (Fallback):** Optional compiler flag (`--native-perspective-only`) for locked-down Gateways that strictly prohibit third-party `.modl` installs—scoped to Tier-1 declarative `StackSpec` + a generated Jython 2.7.4 `e1_stacks` safety library.

---

## 10. Open Decisions to Confirm Before Starting Phase I-1

1. **Ignition version floor:** Target **Ignition 8.3+ only** (clean Java 17, Jakarta EE, `RouteGroup`, Secrets Management, OpenAPI REST), or do we have immediate customers pinned on **Ignition 8.1 LTS**?
2. **Primary plant-floor auth mode:** Which auth flow should we prioritize first in Phase I-3—**Shared OIDC SSO** (`session.props.auth` Bearer passthrough) or **Shared Kiosk + per-session JDE AIS `/tokenrequest`**?
3. **Monorepo build integration:** Should `packages/rondo-ignition-module` (Java 17 / Gradle) stay opt-in for `pnpm run verify` (skipped gracefully when `java` is not on `PATH`, run explicitly via `pnpm run ignition:build` and CI) so frontend-only contributors don't need JDK 17 installed locally?
