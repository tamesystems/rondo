# Standalone World-Class JD Edwards App Builder — V2 Roadmap & Implementation Tracker

Continuation of [`docs/ANDROID_APP_BUILDER_PLAN.md`](./ANDROID_APP_BUILDER_PLAN.md) (Phases 1–5 complete).
Tracks everything required to take `e1-pages` from a verified multi-target architecture (E1 Classic Pages + Android Expo SDK 58 / RN 0.88) to a **production-ready, standalone JD Edwards App Builder** adoptable out-of-the-box by any EnterpriseOne shop.

---

## Completed Foundation (Phases 1–5)

- [x] **Phase 1:** Vendor-neutral standalone architecture, platform-neutral core (`http-client`, `saved-queries`, `table-utils`, async `StackStorage`), Kento Oracle JET Redwood web + React Native tokens (`@tamesystems/rondo-ui/native-tokens`).
- [x] **Phase 2:** Direct AIS REST transport (`@tamesystems/rondo-host`: `ais-wire.ts`, `ais-auth.ts`, `ais-rest-client.ts`) supporting `/jderest/v2/*`, `/jderest/v3/orchestrator/*`, token auth, and OAuth2/OIDC Bearer JWT.
- [x] **Phase 3:** Target-aware `StackSpec` v1.1 (`e1 | android`, `scan`, `quantity`, `mobileCardTemplate`, Tier-1 `scanRules`), target-aware preflight linter, and Studio 360×640 Android Handheld Preview Simulator.
- [x] **Phase 4:** `@tamesystems/rondo-ui-native` rugged handheld UI + `<NativeStackRenderer>`, `apps/player-android` Mode A Expo SDK 58 Player (`expo-sqlite` WAL+FULL durability, `expo-secure-store`, `operator-feedback`, pluggable `ScannerDriver`), and 4 generic warehouse starter templates (**Inventory Transfer**, **PO Receiving**, **Cycle Count**, **Item/Location Inquiry**).
- [x] **Phase 5:** Mode B standalone Android bake (`pnpm stack:bake --target=android`) and Level 5 Expo eject (`pnpm stack:eject --target=android <stack> <slug>`).

---

## Phased Implementation Checklist (Phases 6–15)

### Phase 6 — Studio Handheld Visual Authoring & In-Studio Android Export ✅
Close the authoring loop so Business Analysts never have to hand-edit JSON or drop to the CLI for Android features.

- [x] **Visual `scanRules` editor** in `apps/studio/app/stacks/studio/HandheldInspectors.tsx` & `InspectorParts.tsx`:
  - Add/reorder/delete declarative barcode classification rules (`label`, `tone`, `prefix`, `stripPrefix`, `pattern`, `targetStateKey`) with live test-barcode preview.
  - Visual controls for `accumulateSuffix`, `clearOnScan`, and `onScan` actions on `scan` fields.
- [x] **Visual `quantity` field inspector** in `apps/studio/app/stacks/studio/HandheldInspectors.tsx` & `InspectorParts.tsx`:
  - Controls for static `unit`, dynamic `unitKey`, `step`, `min`, and `max`.
- [x] **Visual `mobileCardTemplate` editor** on Table blocks:
  - Dropdown column pickers for `titleKey`, `subtitleKey`, `metricKey`, `badgeKey`, and multi-select `detailKeys` chips with instant update in the 360×640 Handheld Preview.
- [x] **In-Studio Android Export & Eject tab** inside `apps/studio/app/stacks/ExportHandoffModal.tsx` & `android-export.ts`:
  - Configure Android reverse-DNS package ID, default HTTPS AIS URL, and scanner preset (`keyboard-wedge`, `zebra-datawedge`, `honeywell-intent`, `camera`).
  - Download a ready-to-build Mode B Android project `.zip` directly from the browser (via `@tamesystems/rondo-packager/browser`) and display copyable CLI bake/eject commands.
- [x] Unit & happy-dom Studio tests (`apps/studio/app/stacks/handheld-studio.test.tsx`) covering visual edits to `scanRules`, `mobileCardTemplate`, `quantity` options, and Android handoff validation.

---

### Phase 7 — Production Android Auth, `444` Re-Auth, Reconciliation & MDM AppConfig ✅
Harden `apps/player-android` for continuous 8–12 hour warehouse shifts without ever dropping operator work or replaying uncertain JDE writes.

- [x] **Complete OAuth 2.0 / OIDC PKCE flow** (`packages/rondo-host/src/oidc.ts`, `apps/player-android/src/auth/secure-session.ts` & `App.tsx`):
  - HTTPS discovery (`/.well-known/openid-configuration`), PKCE authorization-code → token endpoint exchange (`code_verifier`), pure base64url JWT claims parsing, and single-flight `refresh_token` rotation before expiry persisted back to `expo-secure-store`.
  - One-tap **"Sign In with SSO (OIDC)"** button in `SignInScreen` alongside standard JDE AIS login.
- [x] **Non-destructive inline `444` / `401` re-authentication modal** (`packages/rondo-host/src/ais-rest-client.ts`, `apps/player-android/src/auth/InlineReauthSheet.tsx` & `App.tsx`):
  - Intercepts `AisSessionExpiredError` via `observeEnterpriseOneExpiry` during an active Stack session.
  - Opens `InlineReauthSheet` over the active screen and swaps in the refreshed `EnterpriseOne` client **without unmounting `StackSession` or losing unsaved form/count state**.
- [x] **End-to-end `GuardedReconcileNotice` reconciliation** (`packages/rondo-stacks/src/spec.ts`, `lint.ts`, `stack-session.ts`, `StackRenderer.tsx`, `packages/rondo-ui-native/src/NativeStackRenderer.tsx`):
  - Added optional `reconcileBinding` (read-only query binding, inputs, `summaryTemplate`, `targetStateKey`) to `OrchestrationBinding` with `INVALID_RECONCILE_BINDING` preflight validation.
  - Wired `StackSession.checkPendingReconcile()` to `GuardedReconcileNotice` in `<NativeStackRenderer>` (and desktop `<StackRenderer>`) so operators tap **"Check JDE"** to inspect live evidence and explicitly attest before unlocking.
- [x] **Android MDM `AppConfig` (`ManagedConfigurations`) bootstrap** (`apps/player-android/src/config/mdm-config.ts`):
  - Parses managed device configuration (`aisBaseUrl`, `oidcIssuer`, `oidcClientId`, `scannerPreset`, `catalogConfig`, `lockServerUrl`, `defaultEnvironment`, `defaultRole`) pushed by Intune / SOTI MobiControl / Workspace ONE, enforcing HTTPS and locking the server URL when managed.
- [x] Unit + fault-injection tests (`packages/rondo-host/src/oidc.test.ts` & `apps/player-android/src/phase7-hardening.test.tsx`) for OIDC discovery/PKCE/refresh rotation, mid-shift `444` recovery preserving state, `reconcileBinding` live evidence + attestation, and MDM `AppConfig` parsing.

---

### Phase 8 — Real Android Hardware Modules, Camera Compression & Device Build ✅
Bridge the clean TypeScript interfaces to real Android/Zebra/Honeywell hardware and verify an actual Android prebuild & Gradle project.

- [x] **Native Expo Android scanner & MDM config plugin** (`apps/player-android/plugins/withE1HardwareAndMdm.ts` wired into `app.config.ts`):
  - Generates `E1HardwareScannerModule.kt` registering an Android 13+ `BroadcastReceiver` for **Zebra DataWedge** (`com.symbol.datawedge.api.RESULT_ACTION`) and **Honeywell Scan-to-Intent** (`com.honeywell.decode.intent.action.SCAN`), forwarding barcode + symbology over `DeviceEventEmitter` even when no `TextInput` has focus.
  - Exposes `provisionDataWedgeProfile(...)` (`CREATE_PROFILE` + `SET_CONFIG` enabling Intent output and disabling keystroke wedge) called on startup when `scannerPreset === 'zebra-datawedge'`.
  - Generates `E1ManagedConfigModule.kt` (`RestrictionsManager`) and `res/xml/e1_app_restrictions.xml` (`android.content.APP_RESTRICTIONS`) for Intune / SOTI / Workspace ONE.
- [x] **Real camera capture & barcode fallback** (`apps/player-android/src/hardware/camera-driver.ts` & `CameraScanModal.tsx`):
  - Implemented `createExpoPhotoCaptureDriver()` using `expo-image-picker` + `expo-image-manipulator` with aspect-ratio-preserving resize (`<= 1600px`) and adaptive JPEG compression (`0.78 → 0.58 → 0.42`) staying safely under JDE `F00165` Media Object size limits.
  - Implemented `<CameraScanModal />` (`expo-camera` `CameraView` industrial symbologies + single-shot debounce) for non-rugged Android tablets/phones.
- [x] **Verified `expo prebuild --platform android` & Device Build Guide** (`docs/ANDROID_BUILD_AND_DEVICE_GUIDE.md`, `apps/player-android/.maestro/smoke-transfer.yaml`, `phase8-hardware.test.tsx`):
  - Executed `expo prebuild --platform android --clean` and verified generated `AndroidManifest.xml` (`usesCleartextTraffic="false"`, `RECORD_AUDIO` removed, `APP_RESTRICTIONS`, backup exclusions), `E1Hardware*.kt` modules registered in `MainApplication.kt`, and `app/build.gradle` monorepo bundle inputs.
  - Documented local Gradle `assembleDebug` (requires `ANDROID_HOME` / Android SDK) + EAS Build + Zebra/Honeywell smoke checklist and added Maestro E2E smoke flow.

---

### Phase 9 — Zero-Orchestration JDE DataBrowse, Standalone Studio & AI Co-Pilot ✅
Make Business Analysts 5× faster and remove the requirement to deploy Studio inside JAS just to start building.

- [x] **Zero-orchestration JDE DataBrowse, UDC & Media Object parity across Web & Android** (`packages/rondo-ui-native/src/NativeStackBlocks.tsx` & `phase9-native-services.test.tsx`):
  - Completed native Android parity with desktop `<StackRenderer>` for `F0005` UDC dropdown hydration (`field.udc`), `/dataservice/next.ais` server-side table pagination (**Load More Records**), and zero-orchestration `F00165` Media Objects (**Refresh JDE Attachments**, plain-text note display, inline **Add JD Edwards Note**, and compressed photo capture).
- [x] **Standalone Studio Direct AIS Mode** (`apps/studio/app/stacks/DirectAisConnectModal.tsx`, `App.tsx`, `packages/rondo-ui/src/Field.tsx`):
  - Added `DirectAisConnectModal` allowing `apps/studio` to sign in directly to any JD Edwards AIS server using `@tamesystems/rondo-host`'s `createAisTokenAuthClient` + `connectAisRest` (token or OIDC Bearer JWT, HTTPS enforced) or launch the Offline Sandbox when running outside JAS, plus a **Connect AIS** toolbar control inside Studio.
- [x] **Integrated In-Studio AI Co-Pilot Sidebar** (`packages/rondo-host/src/ai-copilot.ts`, `apps/studio/app/stacks/studio/AiCopilotDrawer.tsx`, `PatchPreviewModal.tsx`, `StudioOutlineRail.tsx`, `VisualStudio.tsx`):
  - Added vendor-neutral BYO-LLM transport in `@tamesystems/rondo-host` supporting OpenAI-compatible gateways (OpenAI, OCI GenAI, Azure, vLLM), Anthropic Claude, and local Ollama.
  - Added `<AiCopilotDrawer />` grounded in `buildStackCatalogPrompt`, validating every returned JSON patch with live preflight lint verification, **1-click Apply** (Undo-integrated), and **Inspect diff** handoff into `PatchPreviewModal`.
  - Covered by unit & happy-dom tests (`packages/rondo-host/src/ai-copilot.test.ts`, `packages/rondo-ui-native/src/phase9-native-services.test.tsx`, `apps/studio/app/stacks/phase9-studio.test.tsx`).

---

### Phase 10 — Turnkey JDE Customer Setup Kit, Promotion Governance & Live Drift Fixtures ✅
Give CNC admins and IT teams enterprise-grade installation, governance, and confidence across Tools upgrades.

- [x] **Turnkey JDE Customer Setup Kit (`docs/jde-setup-kit/`) & In-Studio Health Check**:
  - Documented CNC installation, `F55STACKS`/`V55STACKS`/`GT55STACKS` specs, the 4 Mode A catalog orchestrations + rollback (`E1STACKS_ORCH_*`), and the 4 starter warehouse orchestrations in `docs/jde-setup-kit/{README,F55STACKS_TABLE_SPEC,CATALOG_ORCHESTRATIONS,WAREHOUSE_ORCHESTRATIONS}.md`.
  - Added read-only `runJdeSetupHealthCheck` (`packages/rondo-stacks/src/jde-health.ts`) + `<JdeSetupHealthModal />` (`apps/studio/app/stacks/JdeSetupHealthModal.tsx`) wired into the Studio toolbar (**Health**) verifying `/capabilities.ais`, `/discover.ais`, Mode A catalog UDO presence, `F0005` DataBrowse, and `F00165` Media Objects.
- [x] **DV → PY → PD Lifecycle, Rollback & Cryptographic Spec Signing**:
  - Added versioned Mode A publishing (`VERSION` + `releaseNotes`) and `rollbackJdeStackVersion` (`E1STACKS_ORCH_ROLLBACK`) in `packages/rondo-stacks/src/jde-catalog.ts` alongside existing `diff.ts` and `omw-manifest.ts`.
  - Added WebCrypto HMAC-SHA256 `e1-signed-stack-v1` canonical spec signing & verification (`packages/rondo-stacks/src/spec-signing.ts`) wired into `publishJdeStackSpec` and `loadJdeStackSpec` (with optional strict `requireSignature` PD policy).
- [x] **Sanitized JDE Contract Fixtures (`fixtures/jde/`)**:
  - Added 6 vendor-neutral EnterpriseOne Tools 9.2.26+ AIS contract fixtures covering `F41021` DataBrowse + pagination, `P4113` transfer success, `ERROR` validation failure, `WARNING` Continue-on-Error (`unknown`), HTTP `444` expired session, and HTTP `504` gateway timeout (`unknown`), verified continuously by `pnpm run check:jde-drift`.
  - Added tests in `packages/rondo-stacks/src/phase10-governance.test.ts` and `apps/studio/app/stacks/phase10-health-modal.test.tsx`.

---

### Phase 11 — Global Localization, Label Printing, Opt-In Offline Queue & iOS ✅
Complete global enterprise and plant-floor coverage.

- [x] **JDE User Preferences & Localization (`i18n`)**:
  - Added `packages/rondo-stacks/src/i18n.ts` (`resolveJdeLocalePreferences`, `formatLocalizedJdeNumber`, `formatLocalizedJdeDate`, `resolveStackTranslation`) mapping JDE `LNGP` / BCP-47 locales, `MDY`/`DMY`/`YMD` date formats, and decimal/thousands separators, plus optional `meta.translations` on `StackMeta`.
- [x] **Label Printing (`printLabel` action)**:
  - Added declarative `printLabel` action on `StackAction`, preflight linter validation (`lintPrintLabelAction`), Studio `ActionStepEditor` support, `StackSession` runtime dispatch (`zpl` via `LabelPrinterDriver` or `jde-report` via AIS orchestration), and injection-safe ZPL rendering (`packages/rondo-stacks/src/label-print.ts`).
- [x] **Opt-In Offline Store-and-Forward Queue**:
  - Added explicit per-orchestration `offlineQueueable: true` flag and FIFO durable outbox (`packages/rondo-stacks/src/offline-queue.ts`) wired into `StackSession` (`offlineQueue` snapshot, `enqueueOfflineMutation`, `syncOfflineQueue`, `retryOfflineEntry`, `discardOfflineEntry`) that halts and flags `conflict` on any JDE error/unknown outcome without silently swallowing rejections.
- [x] **iOS Target Support**:
  - Expanded `StackTarget` and CLI `BuildTarget` to `'e1' | 'android' | 'ios'`, added iOS bundle identifier, tablet support, ATS HTTPS enforcement (`NSAllowsArbitraryLoads: false`), camera permission, and EAS IPA profiles (`apps/player-android/{app.json,app.config.ts,eas.json}` and `scripts/{android-generators,bake-stack,eject-stack}.ts`) verified by `packages/rondo-stacks/src/phase11-global.test.ts` and `scripts/eject-stack.test.ts`.

---

### Phase 12 — Last-Mile Mobile & Web Runtime Wiring ✅
Connect the Phase 7–11 engines end-to-end into the mobile player and web renderer shells so every operator and admin feature works out of the box.

- [x] **Offline Outbox Banner, Auto-Reconnect & Conflict Resolution UI**:
  - Added `<OfflineOutboxPanel />` (`packages/rondo-ui-native/src/workflow.tsx`) showing online/offline status, queued/conflict counts, **Sync Now**, and a **Review Queue** `TaskSheet` with per-entry **Retry** / **Discard** actions wired into `<NativeStackRenderer>` (`isOnline` auto-reconnect sync) and `apps/player-android/src/App.tsx`.
- [x] **Native ZPL Printer Driver (TCP `:9100` & Bluetooth) + Settings UI**:
  - Added `E1LabelPrinterModule.kt` (`sendZplTcp`, `sendZplBluetooth` SPP `00001101-...`, `listPairedBluetoothPrinters`) in `apps/player-android/plugins/withE1HardwareAndMdm.ts` registered in `E1HardwarePackage.kt`.
  - Added `apps/player-android/src/hardware/printer-driver.ts` (`createAndroidLabelPrinterDriver`, settings validation & persistence) and `<PrinterSetupModal />` (`PrinterSetupModal.tsx`) wired into the Player launcher and `StackRuntimeEnv.labelPrinter`.
- [x] **Camera Barcode Trigger on `ScanField`**:
  - Added `onCameraScan` (`Cam` button) on `ScanField` (`packages/rondo-ui-native/src/inputs.tsx` & `NativeStackBlocks.tsx`), connected through `NativeStackRenderer.onRequestCameraScan` to lazy-loaded `<CameraScanModal />` (`apps/player-android/src/hardware/CameraScanModal.tsx` & `App.tsx`).
- [x] **Zero-Touch MDM Startup & Interactive OIDC Sign-In**:
  - Wired managed device policy banner (`signin-mdm-managed`), injectable OIDC PKCE browser launcher (`onOidcLaunchAuth`), and automatic `openDefaultAndroidStackRuntimeEnv()` + `labelPrinter` composition in `apps/player-android/src/App.tsx`.
- [x] **Automatic Runtime `i18n` & JDE `userInfo` Formatting**:
  - Extended `formatCellValue` / `formatJdeJulianDate` (`packages/rondo-stacks/src/table-utils.ts`) with `localePrefs` and added `createStackTranslator` (`packages/rondo-stacks/src/i18n.ts`), wired into both `<StackRenderer>` / `StackBlocks.tsx` (Run mode only, preserving raw labels in Design mode) and `<NativeStackRenderer>` / `NativeStackBlocks.tsx`.
  - Covered by `packages/rondo-stacks/src/phase12-i18n-web.test.tsx` and `apps/player-android/src/phase12-wiring.test.tsx`.

---

### Phase 13 — Deep EnterpriseOne Services (Binary Media Objects, Form Service, UBE PDF & Alerts) ✅
Remove remaining Orchestrator-only bottlenecks and unlock full binary attachment, standard-form, and reporting workflows.

- [x] **Binary Media Object Upload & Download (`/file/upload`, `/file/download`)**:
  - Extended `AISServiceOptions` & `createAisRestClient` (`packages/rondo-host/src/{orchestration,ais-rest-client}.ts`) with multipart binary uploads and 25 MB-bounded binary downloads, and added `uploadMediaObjectFile`, `downloadMediaObjectFile`, `bytesToBase64`, and `buildBinaryDataUri` in `packages/rondo-host/src/ais-enterprise.ts`.
  - Wired `uploadNativeAttachmentFile` & `downloadNativeAttachmentFile` into `StackSession` (`packages/rondo-stacks/src/stack-session.ts`) and zero-orchestration JPEG photo upload + inline attachment **Preview** into `packages/rondo-ui-native/src/NativeStackBlocks.tsx`.
- [x] **AIS Form Service (`/jderest/v2/formservice`) & Application Stack (`/jderest/v2/appstack`)**:
  - Added `callAisFormService`, `executeAisAppStack`, and `parseAisFormServiceResponse` (`packages/rondo-host/src/ais-enterprise.ts`), plus declarative `FormServiceBindingSpec` on `OrchestrationBinding` (`packages/rondo-stacks/src/spec.ts`), preflight lint rules (`INVALID_FORM_SERVICE`, `FORM_SERVICE_MISSING_SUBMIT` in `lint.ts`), and `StackSession` execution surfacing JDE form edit-rule errors cleanly.
- [x] **UBE Job Status Polling (`F986110`) & Mobile/Standalone PDF Viewer**:
  - Added `submitUbeReport` (`/report/execute.ais`), `pollUbeJobStatus` (`F986110` via `/dataservice.ais`), and `downloadUbeReportPdf` (`/report/download.ais` returning PDF bytes + data URI) in `packages/rondo-host/src/ais-enterprise.ts`, exposed via `StackSession` (`runUbeReport`, `checkUbeJobStatus`, `fetchUbePdf`).
- [x] **Watchlist & JDE Notification Alerts**:
  - Added `listJdeNotifications` (`/notifications.ais`) and `pollWatchlistAlerts` in `packages/rondo-host/src/ais-enterprise.ts` plus deduplicating `createWatchlistAlertMonitor` in `packages/rondo-stacks/src/alerts.ts`.
  - Verified by `packages/rondo-host/src/ais-enterprise.test.ts`, `packages/rondo-stacks/src/phase13-enterprise.test.ts`, and `packages/rondo-ui-native/src/phase13-native-attachments.test.tsx`.

---

### Phase 14 — Plant-Floor, Field-Service & Tablet Native Primitives ✅
Deliver high-throughput warehouse ergonomics and rich iPad/tablet supervisor dashboards.

- [x] **GS1-128 / Composite Barcode Smart Parser**:
  - Added `parseGs1Barcode` (`packages/rondo-stacks/src/scan.ts`) supporting parenthesized and raw FNC1 (`\x1d` / `]C1`) GS1-128 barcodes (`(01)` GTIN, `(10)` Lot, `(17)` Expiry ISO date, `(37)` Quantity, `(21)` Serial, `(00)` SSCC), plus declarative `gs1Map` on `FormFieldSpec` (`spec.ts`) wired into `StackSession.submitScan` to populate multiple JDE fields from a single scan.
- [x] **Signature Capture (`kind: 'signature'`) & GPS/Geofence (`kind: 'location'`) Fields**:
  - Added `packages/rondo-stacks/src/geo.ts` (`haversineDistanceMeters`, `evaluateGeofence`, `parseLocationValue`, `formatLocationSummary`), `signature` & `location` field kinds + `GeofenceFieldSpec` (`spec.ts`), and interactive web & native renderers (`StackBlocks.tsx`, `<SignatureField />` & `<LocationField />` in `packages/rondo-ui-native/src/inputs.tsx` & `NativeStackBlocks.tsx`).
- [x] **Shared-Device Shift Handoff (Badge Scan, Idle Lock & Fast Switch)**:
  - Added `parseOperatorBadge` and `<ShiftHandoffSheet />` (`apps/player-android/src/auth/ShiftHandoffSheet.tsx`) with configurable `idleLockMs` auto-lock and **Shift** quick switch in `apps/player-android/src/App.tsx` preserving MDM, AIS endpoint, and thermal printer settings across shifts.
- [x] **Rugged Physical Keypad Bindings & Audio/TTS Picking Mode**:
  - Added `hotkey` (`F1`–`F10`, `Enter`, `Escape`) on `ActionButtonSpec`, `speakOnEnter` template prompts on `StackCard`, optional `speak` on `OperatorFeedback` (`theme.tsx`), and `onHardwareKey` + TTS prompt execution in `packages/rondo-ui-native/src/NativeStackRenderer.tsx`.
- [x] **Tablet / iPad Native Block Parity**:
  - Replaced desktop-only fallbacks in `packages/rondo-ui-native/src/NativeStackBlocks.tsx` with native horizontal bar charts (`NativeBarChartSurface` with tap-to-filter), interactive `fileUpload` CSV/spreadsheet import cards, and responsive 2-column side-by-side `split` layouts on tablets (`width >= 768dp`).
  - Covered by `packages/rondo-stacks/src/phase14-primitives.test.ts` and `apps/player-android/src/phase14-plant-tablet.test.tsx`.

---

### Phase 15 — Enterprise Studio Governance, Multi-Environment Promotion, Fleet Telemetry & Native CI ✅
Complete the team authoring, lifecycle governance, and production fleet operations loop.

- [x] **1-Click Schema-Driven Card Generator (Deterministic, No LLM Required)**:
  - Added `generateCardFromOrchestration` & `applyGeneratedCardToSpec` (`packages/rondo-stacks/src/schema-card-generator.ts`) inspecting `/discover.ais`, `/jargonservice.ais`, and `F0005` UDC bindings to scaffold lint-clean forms (`scan`, `quantity`, `date`, `select` with `udc`) and handheld-ready result tables (`mobileCardTemplate`).
- [x] **Multi-Environment Profiles & Visual `DV → PY → PD` Promotion Wizard**:
  - Added `loadEnvironmentProfiles`, `saveEnvironmentProfiles`, and `buildPromotionPlan` (`packages/rondo-stacks/src/promotion.ts`) enforcing HTTPS URLs, preflight safety checks, semantic diffs, OMW CNC runbooks, and required HMAC-SHA256 signing for Production (`PD`).
  - Wired `<PromotionWizardModal />` (`apps/studio/app/stacks/PromotionWizardModal.tsx`) to the Studio **Promote** toolbar button (`apps/studio/app/stacks/App.tsx`) supporting Plan Evaluation, Mode A publish, rollback, and canonical Git export.
- [x] **Git-Backed Team Persistence for Studio**:
  - Added `serializeCanonicalStackJson`, `buildGitStackBundle`, and `importCanonicalStackJson` (`packages/rondo-stacks/src/git-sync.ts`) generating key-sorted canonical `stack.json`, OMW manifest, CNC runbook, `CHANGELOG.md`, and PR validation workflow files.
- [x] **Fleet Telemetry, Canary Rollout Rings & Signed Native CI**:
  - Added deterministic FNV-1a canary rollout rings (`computeRolloutBucket`, `isDeviceEligibleForRollout`) and anonymized PII-free latency/timeout diagnostics (`createFleetTelemetryCollector`) in `packages/rondo-stacks/src/fleet-telemetry.ts`.
  - Added `android-prebuild` native module verification job to `.github/workflows/ci.yml` and signed Android AAB/APK + iOS IPA EAS & Android emulator Maestro E2E release pipeline in `.github/workflows/native-release.yml`.
  - Verified by `packages/rondo-stacks/src/phase15-governance.test.ts` and `apps/studio/app/stacks/phase15-promotion-modal.test.tsx`.

---

## Next Horizon Checklist (Phases 16–19)

### Phase 16 — Studio Visual Authoring Parity (Phases 13–15 Engines → No-Code UI) ✅
Eliminate remaining JSON-only workflows in `apps/studio` so Business Analysts can author every Phase 13–15 capability visually.

- [x] **1-Click "Generate Card" from `/discover.ais`**:
  - Wired `generateCardFromOrchestration` + `applyGeneratedCardToSpec` (`packages/rondo-stacks/src/schema-card-generator.ts`) with live `fetchJargonLabels` enrichment into `apps/studio/app/stacks/DiscoverPanel.tsx` (**Generate Card** button) and `apps/studio/app/stacks/studio/AddOrchestrationModal.tsx` + `VisualStudio.tsx` (1-click Undo-safe card generation).
- [x] **Visual Inspectors for Form Service, GS1-128, Signature, Location/Geofence, Hotkeys & TTS**:
  - Added Direct AIS Form Service (`sourceKind: 'formService'`) with quick E1 presets in `apps/studio/app/stacks/studio/AddOrchestrationModal.tsx` and visual `formService` binding editor (`formName`, `version`, `formServiceAction`, `submitControlId`, `returnControlIDs`, `maxPageSize`, `controlMap`) in `apps/studio/app/stacks/studio/EnterpriseInspectors.tsx` wired into `InspectorParts.tsx`.
  - Added `'signature'` and `'location'` (+ `geofence` target lat/lng, radius meters, site label) field kinds and visual editors in `InspectorParts.tsx` & `EnterpriseInspectors.tsx`, plus `'ios'` runtime target switch on Stack Meta.
  - Added visual GS1-128 `gs1Map` editor (`Gs1MapConfigPanel`) on `scan` fields with live `parseGs1Barcode` tester preview.
  - Added rugged keypad `hotkey` (`F1`–`F10`, `Enter`, `Escape`) picker on action buttons (`InspectorParts.tsx`) and `speakOnEnter` TTS prompt input on cards (`packages/rondo-stacks/src/stack-patch.ts` + `InspectorParts.tsx`).
- [x] **True Cross-Environment Promotion Diff & Publish**:
  - Upgraded `apps/studio/app/stacks/PromotionWizardModal.tsx` to connect directly to the target environment's AIS server (`PY` / `PD`) via `@tamesystems/rondo-host` (`createAisTokenAuthClient` + `connectAisRest`), fetch the live deployed `previousSpec` via `loadJdeStackSpec` for real before/after semantic diff entries (`plan.diff.entries`), and publish/rollback directly against the target AIS server.
- [x] Happy-dom Studio tests (`apps/studio/app/stacks/phase16-studio-parity.test.tsx`) covering 1-click card generation, all new visual inspectors, and multi-endpoint promotion diff & publish.

---

### Phase 17 — Native Device Bridges, Canvas Signature, UBE/Alert UI & Fleet Rollout ✅
Connect every Phase 13–15 runtime hook in `apps/player-android`, `packages/rondo-ui-native`, and `packages/rondo-stacks` to real Expo/OS hardware and operator-facing UI shells.

- [x] **Native Expo & Hardware Bridges in `apps/player-android`**:
  - Added `apps/player-android/src/hardware/device-bridges.ts` wiring lazy-loaded `expo-location` (`captureExpoLocation`), `expo-speech` (`speakExpoText` wired into `operator-feedback.ts`), `expo-document-picker` (`pickExpoSpreadsheet`), `expo-local-authentication` (`authenticateExpoBiometric` wired into `ShiftHandoffSheet.tsx`), `expo-sharing` (`shareExpoPdfDataUri`), and Android hardware keypad listener (`subscribeHardwareKeys` → `scanner.onHardwareKey`).
  - Added Android physical keypad `dispatchKeyEvent` (`KEYCODE_F1`–`KEYCODE_F10`, `Escape` → `E1HardwareKey`) injection in `apps/player-android/plugins/withE1HardwareAndMdm.ts`.
- [x] **iOS Native Plugin Parity**:
  - Added `apps/player-android/plugins/withE1IosEnterprise.ts` wired into `app.config.ts`, generating `E1IosEnterpriseModule.swift` & `E1IosEnterpriseModule.m` exporting `E1ManagedConfig` (`com.apple.configuration.managed` for Intune/Jamf/Workspace ONE) and `E1LabelPrinter` (`Network.framework` TCP `:9100` & `ExternalAccessory` Bluetooth ZPL printing).
- [x] **Freehand Canvas Signature Pad → `F00165` PNG**:
  - Added pure TypeScript PNG rasterizer (`packages/rondo-stacks/src/signature.ts`: `encodeSignatureRasterPng`) and upgraded `<SignatureField />` in `packages/rondo-ui-native/src/inputs.tsx` (touchstroke responder pad + **Save PNG**) and `packages/rondo-stacks/src/StackBlocks.tsx` (HTML5 `<canvas>` pointer inkstrokes + **Save PNG**).
- [x] **Declarative `runUbe` Action, PDF Preview & Live Watchlist/Notification Alert UI**:
  - Added declarative `runUbe` step to `StackAction` (`packages/rondo-stacks/src/spec.ts`, `lint.ts`, `stack-session.ts`, `apps/studio/app/stacks/studio/ActionStepEditor.tsx`) with `F986110` status polling, PDF retrieval, and inline PDF preview/share modals in both `packages/rondo-ui-native/src/NativeStackRenderer.tsx` and `packages/rondo-stacks/src/StackRenderer.tsx`.
  - Added `<AlertsDrawerSheet />` (`apps/player-android/src/AlertsDrawerSheet.tsx`) powered by `createWatchlistAlertMonitor` + `listJdeNotifications`, wired to the **Alerts** button in `apps/player-android/src/App.tsx`.
- [x] **Player Canary Rollout Filtering & On-Device Fleet Diagnostics**:
  - Wired `isDeviceEligibleForRollout` into `apps/player-android/src/catalog.ts` (`filterAndroidCatalogStacks` honoring `meta.rollout`).
  - Added `instrumentEnterpriseOneTelemetry` and `<FleetDiagnosticsModal />` (`apps/player-android/src/FleetDiagnosticsModal.tsx`) wired into `apps/player-android/src/App.tsx` with PII-redacted latency `p50`/`p95`, timeout counts, MDM state, and Support Bundle export.
- [x] Unit, native renderer, and Player wiring tests (`apps/player-android/src/phase17-bridges-fleet.test.tsx`) covering every bridge, iOS/Android native plugins, freehand PNG signature pad, `runUbe` + PDF preview, Watchlist/Notification bell drawer, canary filtering, and fleet diagnostics.

---

### Phase 18 — Live JDE AIS Validation & Sanitized Drift Captures ✅
Verify the entire direct AIS transport, discovery, UDC/DataBrowse, Media Objects, Form Service, UBE, and Watchlist contracts against a live JD Edwards EnterpriseOne 9.2.26.2 AIS server (credentials loaded strictly via local 1Password CLI in memory; **never** committed or exposed).

- [x] **Live AIS Server Smoke & Capability Audit**:
  - Verified live EnterpriseOne 9.2.26.2 AIS endpoints end-to-end: `/jderest/v2/tokenrequest` + `/validate` + `/logout`, `/jderest/v2/defaultconfig` (capabilities), `POST /jderest/discover` (167 orchestrations), `/jderest/v2/jargonservice`, `/jderest/v2/dataservice` (`F0005`, `F41021`, `F986110`, `F01131M`), `/jderest/v2/dataservice/next` pagination, `/jderest/v2/file/list` + `/upload` + `/download` + `/addtext` + `/gettext`, `/jderest/v2/formservice`, `/jderest/v2/appstack`, `/jderest/v2/report/execute` + `/report/status`, `/jderest/v2/watchlist`, `/jderest/v2/widget/discover`, `/jderest/v2/notification/discover`, and `runJdeSetupHealthCheck`.
  - Fixed 4 real-world EnterpriseOne AIS REST discrepancies uncovered by live probing:
    1. Mapped `/capabilities.ais` → `/jderest/v2/defaultconfig` and `/discover.ais` → `/jderest/discover` in `packages/rondo-host/src/ais-wire.ts` (avoiding 404s on `/jderest/v2/capabilities` and `/jderest/v2/discover`).
    2. Defaulted `buildAisOrchestrationUrl` / `createAisRestClient` to `'auto'` (`/jderest/orchestrator/<name>`) so both v2 and v3 orchestrations succeed (avoiding HTTP 500 `"Only Version 3 orchestrations can be called using the Version 3 URL."`).
    3. Normalized stacked `\n` newlines in live JDE Data Dictionary titles inside `fetchJargonLabels` (`packages/rondo-host/src/ais-services.ts`).
    4. Updated `NOTIFICATIONS_SERVICE` in `packages/rondo-host/src/ais-enterprise.ts` to `/notification/discover.ais` (`/jderest/v2/notification/discover`) and exported `REPORT_STATUS_SERVICE` (`/report/status.ais`).
- [x] **Live Sanitized Drift Fixtures (`pnpm capture:jde`)**:
  - Hardened `sanitizeJdePayload` (`scripts/capture-jde-fixture.ts`) to redact URL origins, `token=` / `deviceName=` query parameters in `links[].href`, and server host keys (`jasHost`, `defaultJasServer`, `hostname`).
  - Captured and audited 7 sanitized live EnterpriseOne 9.2.26.2 fixtures in `fixtures/jde/` (v3 orchestration, v2 orchestration, `F0005` UDC DataBrowse, `F41021` DataBrowse + pagination link, `P01012_W01012B` Form Service, live HTTP 444 invalid token, and live HTTP 500 unknown orchestration), verified by `pnpm run check:jde-drift` (13 total captures).
- [x] **Live Studio Direct AIS & Schema Card Generator Dry Run**:
  - Verified `runJdeSetupHealthCheck` (passing `capabilities`, `discover`, `databrowse`, `mediaObjects`) and deterministic `generateCardFromOrchestration` + `applyGeneratedCardToSpec` + `lintStackSpec` (0 errors) against live discovered orchestrations and live Jargon labels.

---

### Phase 19 — Enterprise Ecosystem (OMW Installer, Direct Git PR Sync & Shop-Floor Peripherals)
Turn the standalone platform into a turnkey commercial EnterpriseOne product.

- [ ] **Importable JDE OMW `.par` / `.udo` Customer Installer Kit**:
  - Add a generator script (`scripts/build-jde-setup-kit.ts`) producing versioned OMW manifest packages, CNC import scripts, and JSON UDO definitions from `docs/jde-setup-kit/` ready for one-step JDE CNC import.
- [ ] **Direct Git Provider Sync (GitHub / GitLab / Azure DevOps PR Creation)**:
  - Add optional Git provider adapter (`packages/rondo-host/src/git-provider.ts`) and Studio "Open Pull Request" flow inside `PromotionWizardModal.tsx` pushing `buildGitStackBundle()` straight to a branch + PR using operator PAT/OAuth token (never stored in `StackSpec`).
- [ ] **Specialty Shop-Floor Peripherals (UHF RFID & Weigh Scales)**:
  - Extend `ScannerDriver` / `packages/rondo-stacks/src/spec.ts` with declarative `rfidBatch` (multi-EPC bulk read adapter for Zebra RFD40/8500) and `scaleWeight` (Bluetooth/serial weigh scale capture with tare/unit validation) field kinds and simulator controls in Studio Handheld Preview.
- [ ] **Physical Device Smoke Verification Checklist**:
  - Run `expo prebuild` + release APK/IPA smoke suite on physical Zebra TC52/Honeywell CT45 and iPad hardware and archive verified results.
