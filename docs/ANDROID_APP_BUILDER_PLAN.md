# Standalone JD Edwards App Builder & Android Rugged Handheld Plan

Living engineering plan for evolving `e1-pages` into a **standalone, vendor-neutral JD Edwards App Builder** supporting two first-class runtime targets from a single validated `StackSpec`:

1. **JD Edwards EnterpriseOne Classic Pages (Desktop Web)** — zero-server static builds running inside the JAS iframe shell (`top.AISProxy`), shipped as Mode A (Single Player UDO), Mode B (Baked `.zip`), or Level 5 (Eject to Remix 3).
2. **Android Rugged Handhelds (Zebra & Honeywell)** — native **Expo SDK 58 / React Native 0.88** runtime built for warehouse and plant-floor operators, shipped as Mode A (Single MDM/Managed Play Player APK), Mode B (Baked standalone APK), or Level 5 (Eject to Expo app).

---

## 1. Strategic Architecture & Dec 2026 Positioning

Oracle sunset MAF and moved to *"Orchestrator REST APIs + Bring Your Own UI"* (Visual Builder / PWA or external low-code). Native E1 Widgets cannot build multi-step transactional apps or batch-safe writes, while Visual Builder requires OCI hosting/licensing and lacks rugged handheld ergonomics.

This platform unifies both worlds around one schema-validated, safety-checked **`StackSpec`**:

```text
                   JDE App Builder Studio (`apps/studio`)
  • Visual Canvas + Live Preview: [E1 Desktop 1000px] | [Android Handheld 360×640 + Scan Sim]
  • Live /discover + Drift Check + Data Flow + OMW Manifest + AI Co-Pilot + MCP Server
                                     │
                        Validated `StackSpec` v1.1
               (adds `meta.targets`, `scan` / `quantity` fields,
                `mobileCardTemplate`, target-aware preflight lint)
                                     │
          ┌──────────────────────────┴──────────────────────────┐
          ▼                                                     ▼
   TARGET 1: E1 Classic Page (Web)               TARGET 2: Android Rugged Handheld
   • `@tamesystems/rondo-host` (JAS `top.AISProxy`)       • `@tamesystems/rondo-host/ais-rest` (direct AIS REST:
   • `@tamesystems/rondo-ui` (Remix 3 + Redwood CSS)        OAuth2/OIDC Bearer JWT + `/jderest/v2/tokenrequest`,
   • `<StackRenderer>` (web)                       `/jderest/v3/orchestrator/*`, `/jderest/v2/*`)
   • `StackRuntimeEnv` (Web Locks +              • `@tamesystems/rondo-ui-native` (generic RN primitives
     `sessionStorage`)                             re-tokenized to Kento Redwood DTCG)
   • Mode A: `apps/player` (single UDO)          • `<NativeStackRenderer>` (React Native)
   • Mode B: `pnpm stack:bake` (`.zip`)          • `StackRuntimeEnv` (`expo-sqlite` + in-process mutex)
   • Level 5: `pnpm stack:eject` (Remix 3)       • `operator-feedback` (audio tones + haptics)
                                                 • Hardware scan: Keyboard-wedge `ScanField` +
                                                   optional Zebra DataWedge / Honeywell Intent
                                                 • Mode A: `apps/player-android` (single MDM APK)
                                                 • Mode B: Baked APK (CI Gradle/EAS)
                                                 • Level 5: Eject to standalone Expo app
```

### Non-Negotiable JDE Domain Invariants (Shared Across Both Targets)
1. **Uncertain writes never auto-replay:** Any timeout, dropped TCP socket, unreadable body, HTTP 5xx, `WARNING`, or mid-flight crash/tab-loss settles to `Unconfirmed` / `Reconcile` and requires explicit operator review.
2. **Checkpoint before dispatch:** Durable persistence must commit the pending mutation checkpoint *before* the HTTP/AIS call leaves the device.
3. **Leading-zero strings stay strings:** JDE identifiers (`AN8`, `MCU`, `DOCO`, `KCOO`, `LITM`, `LOTN`) are never coerced to numbers.
4. **Zero is not blank:** Quantity `0` is a valid entered value, distinct from empty/uncounted.
5. **Server-side authority:** Role filters and UI guards are ergonomics; EnterpriseOne AIS enforces UDO/application security on every call.

---

## 2. Live JDE 9.2.26 Capability Parity Matrix

| Capability | E1 Classic Page (`top.AISProxy`) | Android Direct AIS REST (`/jderest/...`) |
|---|---|---|
| Orchestrations (`invoke`, `invokeWithFiles`) | `top.AISProxy.callOrchestration` / `callOrchestrationHandleFiles` | `/jderest/v3/orchestrator/<name>` + multipart file upload (pairs with Android camera photo capture) |
| Discovery & Capabilities | `/jde/discover.ais`, `/jde/capabilities.ais` | `/jderest/v2/discover`, `/jderest/v2/capabilities` |
| Direct Data Service + Cursor Pagination | `/jde/dataservice.ais` (`v2`), `/jde/dataservice/next.ais` | `/jderest/v2/dataservice`, `/jderest/v2/dataservice/next` |
| Live `F0005` UDC Dropdowns | `DATA_SERVICE` (`F0005`) | `/jderest/v2/dataservice` (`F0005`) |
| Data Dictionary Auto-Labels (`/jargon`) | `/jde/jargon.ais` | `/jderest/v2/jargon` |
| Watchlists & Widgets | `/jde/watchlist.ais`, `/jde/widget*.ais` | `/jderest/v2/watchlist`, `/jderest/v2/widget*` |
| Native Media Objects (`F00165`) | `/jde/file/*` | `/jderest/v2/file/*` (warehouse damage photos + inspection notes) |
| User Profile (`$user.*`) & Roles (`F95921`) | `top.getUserInfo()` + `F95921` | `/jderest/v2/tokenrequest` `userInfo` + `F95921` |
| Mode A Stack Catalog & Publish | `E1STACKS_ORCH_*` (`F55` + MO) | Identical — single JDE catalog filtered by `meta.targets` + role |
| JAS Shell Launchers (`openE1App`, `openE1Ube`, `openFastPath`, `openMessageCenter`, `cafeOneParams`, `CHP_SP`) | Native `window.top` JAS hooks | **E1-shell-only.** Enforced by target-aware preflight lint; hidden/disabled on Android (optional future Custom Tab JWT deep-link fallback). |

---

## 3. Architecture Boundary: Shared Platform Primitives & Vendor Neutrality

### Shared Platform Capabilities
- **Direct AIS REST Transport (`packages/rondo-host/src/{ais-wire,ais-auth,ais-rest-client}.ts`):**
  - HTTPS-only canonical endpoint validation, request/response byte bounds, full I/O deadline aborts, `dispatch: 'not-sent' | 'sent'` error semantics.
  - `/jderest/v2/tokenrequest`, `/jderest/v2/tokenrequest/validate`, `/jderest/v2/tokenrequest/logout`, password-expiry notices.
  - `extractJdeGridRows` with `moreRecords` and `summary.records` integrity checks, JDE date/time/Julian formatters.
- **Crash-Proof Durability (`packages/rondo-stacks/src/bulk-recovery.ts`, `apps/player-android/src/storage/sqlite-runtime-env.ts`):**
  - Serialized, byte-bounded `expo-sqlite` key-value store surviving Android process kills and reboots.
  - `expo-secure-store` session token storage.
- **Rugged Operator Feedback (`apps/player-android/src/feedback/operator-feedback.ts`):**
  - Best-effort `expo-audio` success/error tones + `expo-haptics` / `Vibration` fallback.
- **Rugged Handheld UI Primitives (`packages/rondo-ui-native`):**
  - `ScanField` (`scannerMode` suppressing soft keyboard, `accumulateSuffix`, `focusTrigger`, `blurOnSubmit: false`, scan `classification` badge).
  - `QuantityField`, `QuantityHero`, `ConfirmPanel`, `ReconcileNotice`, `DocumentCard`, `InspectionRow`, `RecordRow`, `BatchOutcome`, `DraftStatusScreen`, `WorkflowFrame`, `TaskSheet.android`, `SelectControl.android`, `WorkContextBar`, `LookupSearch`, `FilterBar`, `StatusPanel`.

### Zero Company-Specific Coupling
- **Authentication & Workflows:**
  - Rely solely on standard AIS `tokenrequest` / `validate` + optional OAuth 2.0 / OIDC PKCE Bearer JWT.
  - Express all warehouse flows (`physical-inventory`, `pick-pack`, `inventory-transfer`, `purchase-order-receipts`) as generic, orchestration-parameterized **Stack Templates** with zero hardcoded custom `F55*` table contracts.
  - Use **Kento-compiled Oracle JET Redwood DTCG** web & React Native tokens (`packages/rondo-ui/tokens/kento.toml`).
- **Repository Hygiene:**
  - Keep Rondo 100% standalone, vendor-neutral, and free of any company-specific tokens, custom orchestrations, or sample placeholders.

---

## 4. Critical Technical Decisions (Android & Play Policy)

1. **`psychoscript` vs. Hermes & Google Play DCE Policy:**
   - **Mode A Android Player (Managed Google Play / MDM):** Runs **Tier-1 declarative `StackSpec`** (bindings, predicates, structured actions, `xstate/fsm`, declarative barcode classification rules) OTA. Pure data-driven SDUI over a closed compiled component catalog is 100% Google Play compliant and runs natively on Hermes without WebCrypto polyfills.
   - **Level 4 `psychoscript`:** Supported on E1 Classic Page desktop (Chrome/Edge ≥ 140) and optional for Mode B baked/MDM APKs after a Hermes verification spike; disallowed OTA in Play-distributed Mode A APKs.
2. **Async `StackRuntimeEnv` Storage:**
   - Upgrade `StackStorage` in `packages/rondo-stacks/src/bulk-recovery.ts` to accept sync or async (`Promise<string | null> | string | null`) so `sessionStorage` (web) and `expo-sqlite` (Android) share the exact same `StackSession` checkpoint protocol.
3. **Hardware Scanner Abstraction (`ScannerDriver`):**
   - Baseline: hardware keyboard-wedge via `ScanField` (works on Zebra and Honeywell out of the box).
   - Enhancement: optional Expo config plugins for **Zebra DataWedge Intent** and **Honeywell Scan-to-Intent** (eliminating focus-loss issues on multi-field screens) + camera barcode fallback for non-rugged devices.

---

## 5. Phased Implementation Checklist

### Phase 1 — Brand Neutralization & Platform-Neutral Core
- [x] Ensure Rondo is 100% vendor-neutral with zero company-specific strings, comments, or sample placeholders.
- [x] Remove the 4 minor browser-global assumptions from core:
  - `packages/rondo-host/src/http-client.ts`: support absolute `baseUrl` without `window.location.href`.
  - `packages/rondo-stacks/src/saved-queries.ts`: accept injectable `KeyValueStorage` instead of `window.localStorage`.
  - `packages/rondo-stacks/src/table-utils.ts`: separate pure CSV/XLSX byte generation and route delivery via injectable `FileExportHandler` (`deliverExportFile`).
  - `packages/rondo-stacks/src/bulk-recovery.ts` & `stack-session.ts`: support async `StackStorage` and await checkpoint writes before mutation dispatch.
- [x] Add a React Native TypeScript token target to Kento (`scripts/generate-theme.ts` → `packages/rondo-ui/src/native-tokens.ts`, exported via `@tamesystems/rondo-ui/native-tokens`) so web CSS and Android RN tokens compile from one Oracle JET Redwood DTCG source.

### Phase 2 — Direct AIS REST Transport (`@tamesystems/rondo-host`)
- [x] Implement generic `ais-wire.ts` and `ais-auth.ts` in `packages/rondo-host` with zero runtime dependencies.
- [x] Implement `createAisRestClient()` & `connectAisRest()` (`ais-rest-client.ts`) conforming to `OrchestrationClient` and mapping all `e1-host` service constants (`/discover.ais`, `/capabilities.ais`, `/dataservice.ais`, `/dataservice/next.ais`, `/jargon.ais`, `/watchlist.ais`, `/widget*.ais`, `/file/*`) to `/jderest/v2/*` and `/jderest/v3/orchestrator/*`.
- [x] Add **OAuth 2.0 / OIDC PKCE Bearer JWT** authentication mode alongside `/jderest/v2/tokenrequest`, handling HTTP `444` expiry (`AisSessionExpiredError`) without ever auto-replaying an in-flight mutation.
- [x] Add unit, contract, and fault-injection tests (`packages/rondo-host/src/ais-rest.test.ts`: timeouts, truncated bodies, 444 mid-mutation, 5xx uncertain outcomes, `moreRecords` integrity).

### Phase 3 — Target-Aware `StackSpec` v1.1 & Studio Handheld Simulator
- [x] Extend `StackSpec` (`packages/rondo-stacks/src/spec.ts`, `scan.ts`, `stack-session.ts`, `data-flow.ts`):
  - `meta.targets?: readonly ('e1' | 'android')[]` (`resolveStackTargets`, default `['e1']`).
  - `FormFieldSpec.kind`: added `'scan'` (keyboard-wedge `accumulateSuffix`, `clearOnScan`, `scanRules`, `onScan`) and `'quantity'` (stepper + `unit`/`unitKey`, zero-is-not-blank).
  - `TableBlock`: added `mobileCardTemplate` for thumb-friendly handheld record lists (`StackRenderer viewport="handheld"`).
  - Declarative Tier-1 barcode scan classification & routing (`classifyScannedBarcode`, `evaluateScanSubmission`, zero remote JS).
- [x] Extend `lintStackSpec` (`packages/rondo-stacks/src/lint.ts`) with target-aware preflight checks (`ANDROID_UNSUPPORTED_E1_ACTION`, `ANDROID_DESKTOP_FILE_UPLOAD`, `ANDROID_OTA_SCRIPT_POLICY`, `INVALID_SCAN_RULE`, `INCOMPLETE_MOBILE_CARD`).
- [x] Add **Android Handheld Preview Mode** (`360×640` Zebra/Honeywell bezel + simulated barcode scan bar + Wi-Fi drop toggle + Runtime Targets toggles + Warehouse Inventory Transfer starter template) inside `apps/studio` Studio.

### Phase 4 — Native Handheld UI (`@tamesystems/rondo-ui-native`) & Mode A Android Player (`apps/player-android`)
- [x] Create `packages/rondo-ui-native` handheld primitives on Kento Redwood RN tokens (`ScanField`, `QuantityField`, `QuantityHero`, `ConfirmPanel`, `ReconcileNotice`, `GuardedReconcileNotice`, `DocumentCard`, `RecordRow`, `InspectionRow`, `WorkflowFrame`, `TaskSheet`, `SelectControl`, `WorkContextBar`, `LookupSearch`, `FilterBar`, `BatchOutcome`, `DraftStatusScreen`).
- [x] Build `<NativeStackRenderer>` (`packages/rondo-ui-native/src/NativeStackRenderer.tsx`) consuming `@tamesystems/rondo-stacks/core` + `StackSession` with hardware scan routing and operator feedback.
- [x] Scaffold `apps/player-android` (Expo SDK 58 / React Native 0.88):
  - `expo-sqlite` durable `StackRuntimeEnv` (`src/storage/sqlite-runtime-env.ts` with WAL + `synchronous = FULL` + serialized queue + share export).
  - `expo-secure-store` token persistence + JDE AIS `/jderest/v2/tokenrequest` & OAuth2/OIDC PKCE Bearer JWT login screen (`src/auth/secure-session.ts`).
  - `operator-feedback` (`src/feedback/operator-feedback.ts`: `expo-audio` + `expo-haptics` + `Vibration` fallback).
  - Pluggable `ScannerDriver` (`src/hardware/scanner-driver.ts`: keyboard-wedge default + Zebra DataWedge Intent + Honeywell Scan-to-Intent + camera fallback) & `PhotoCaptureDriver` wired to `F00165` Media Object attachment upload.
  - Role-scoped Mode A JDE catalog loader filtered to `android`-compatible Stacks (`src/catalog.ts`, `src/App.tsx`).
- [x] Ship 4 generic, orchestration-parameterized warehouse starter templates in Studio (`apps/studio/app/stacks/templates.ts` & `handheld-templates.ts`): **PO Receiving**, **Inventory Transfer**, **Cycle Count**, and **Item/Location Inquiry**.

### Phase 5 — Mode B Standalone Android Bake & Level 5 Expo Eject
- [x] Add `pnpm stack:bake <stack> --target=android [--out=<dir>] [--package=<org.example.app>] [--ais-url=<https://...>] [--scanner=keyboard-wedge|zebra-datawedge|honeywell-intent|camera]` (`scripts/bake-stack.ts`, `scripts/android-generators.ts`) generating a standalone baked Expo/Gradle APK/AAB project stamped with `stack.json`, HTTPS-only manifest guard, SQLite/SecureStore backup exclusions, and `eas.json`.
- [x] Add `pnpm stack:eject <stack> <slug> --target=android [--package=<org.example.app>] [--ais-url=<https://...>] [--scanner=...]` (`scripts/eject-stack.ts`, `scripts/android-generators.ts`) ejecting a validated Stack into an idiomatic standalone Expo/RN TypeScript app under `apps/<slug>` with tests (`scripts/eject-stack.test.ts`).

---

## Next Roadmap (Phases 6–11)

See [`docs/WORLD_CLASS_BUILDER_PLAN.md`](./WORLD_CLASS_BUILDER_PLAN.md) for the ongoing V2 tracker covering Studio handheld visual editors, full OIDC PKCE + inline `444` re-auth + `GuardedReconcileNotice`, native Zebra/Honeywell Expo modules & camera compression, zero-orchestration DataBrowse, standalone Studio, AI Co-Pilot, turnkey JDE setup kit, DV→PY→PD governance, localization, ZPL label printing, opt-in offline queue, and iOS.
