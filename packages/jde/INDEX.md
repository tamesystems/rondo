# `@tamesystems/jde` Index

Cohesive, subpath-oriented JD Edwards EnterpriseOne SDK. Install `@tamesystems/jde` once and import only the subpaths your runtime needs — zero framework lock-in, zero DOM leaks on portable subpaths, and guaranteed compatible versions across all underlying `@tamesystems/*` packages.

## Subpaths

### Wire Semantics (`@tamesystems/jde-wire`)

- `@tamesystems/jde/wire` — Pure ES2022 JDE codecs (`parseJdeDateParts`, `formatJdeDate`, `jdeEquals`), bounded own-property grid extraction (`extractJdeGridRows`, `isCompleteEnvelope`, `isMutationAck`, `isNamedFormAck`), positive-evidence reply classification (`classifyReply`, `classifyMutationOutcome`), synchronous Standard Schema v1 operations (`defineOperation`, `encodeOperationInputs`, `decodeOperationResponse`), and `Symbol.for`-branded `JdeError` / `JdeConfigurationError`.
- `@tamesystems/jde/wire/zod` _(optional peer `zod ^4.0.0`)_ — Zod 4 schemas (`jdeCell`, `jdeInputSchema`, `jdeGridSchema`, `jdeGridResponse`, `jdeMutationAckSchema`, `jdeNamedFormAck`, `jdeRequiredRowAck`).

### AIS Transport & Services (`@tamesystems/jde-ais`)

- `@tamesystems/jde/ais` — DOM-free `OrchestrationClient`, typed `createTypedSender` (`JdeSend` + synchronous `fits()`), `createAisRestClient`, `connectAisRest`, middleware interceptors, `withIdentity` cross-`await` guard, caching, and launch validators.
- `@tamesystems/jde/ais/auth` — AIS v2 `/tokenrequest` + `444` detection + OAuth 2.0 / OIDC PKCE token manager.
- `@tamesystems/jde/ais/form-service` — AIS Form Service (`/v2/formservice`).
- `@tamesystems/jde/ais/app-stack` — AIS Application Stack (`/v2/appstack`).
- `@tamesystems/jde/ais/ube` — UBE report submission, polling, and PDF download.
- `@tamesystems/jde/ais/media-objects` — F00165 Media Object list, text, binary upload/download.
- `@tamesystems/jde/ais/data-service` — Data Service pagination helpers.
- `@tamesystems/jde/ais/discover` — `/discover` and `/capabilities` parsers.
- `@tamesystems/jde/ais/watchlist` — Watchlist counts, alerts, notifications, and widgets.
- `@tamesystems/jde/ais/udc` — UDC option lookups.
- `@tamesystems/jde/ais/jargon` — EnterpriseOne data-dictionary jargon labels.
- `@tamesystems/jde/ais/dev-proxy` — Local dev HTTP proxy transport and env parsing.
- `@tamesystems/jde/ais/reconcile` — `createRecoveryGridReconciler` bridging JDE `recoveryGrids` read-backs to `@tamesystems/jde/durable`'s `Reconciler` port.
- `@tamesystems/jde/ais/testing` — Reusable transport conformance test suite.

### EnterpriseOne Classic Page Host (`@tamesystems/jde-jas`, Browser Only)

- `@tamesystems/jde/jas` — `connectHost`, `findHost` (accepting an injected `hostWindow` defaulting to `window.top`), `top.AISProxy`, app/UBE/page launchers, and CafeOne interconnect listener. Isolated to this subpath so DOM types never leak into Node or Hermes consumers.

### Durable Mutation Safety (`@tamesystems/durable-effects`, JDE-Agnostic)

- `@tamesystems/jde/durable` — Zero-dep atomic claim + revision-checked settlement journal kernel (`runDurableEffect`, `reconcileAttempt`, `attestAttempt`, `releaseTerminalRecord`, `JournalStore.list(prefix)`) and single-record draft durability (`DraftStore`, `submitDurably`, `runDurableDraftEffect`, `isNotSentError`), with fail-closed `best-effort` mutation guard and corrupt-record quarantine.
- `@tamesystems/jde/durable/node-sqlite` — Built-in `node:sqlite` (`WAL` + `FULL`, `durability: 'strict'`).
- `@tamesystems/jde/durable/indexeddb` — Origin-scoped `namespace` + `durability: 'strict'` IndexedDB + Web Lock.
- `@tamesystems/jde/durable/expo-sqlite` _(optional peer `expo-sqlite >=54.0.0`)_ — SQLite `WAL` + `FULL` (labeled `best-effort` until device matrix sign-off).
- `@tamesystems/jde/durable/testing` — `createMemoryJournalStore`, fault injection, and `runJournalStoreConformance`.

### Shop-Floor Hardware Ports & Codecs (`@tamesystems/floor-io`, JDE-Agnostic)

- `@tamesystems/jde/floor` — Zero-dep `ScannerDriver`, `OperatorFeedback` / `DisposableOperatorFeedback` (`createOperatorFeedback`, `createAudioHapticFeedback`, `SILENT_OPERATOR_FEEDBACK`), GS1/AI barcode parsing & scan classification, and quantity/UoM parsing & formatting.
- `@tamesystems/jde/floor/zpl` — ZPL template escaping & rendering (`renderZplLabel`, `LabelPrinterDriver`).
- `@tamesystems/jde/floor/rfid` — UHF RFID EPC normalization, burst parsing, and batch merging (`RfidReaderDriver`).
- `@tamesystems/jde/floor/scale` — Weigh-scale reading parsing, stability/bounds validation, and `ScaleDriver`.
- `@tamesystems/jde/floor/signature` — Pure ES2022 signature stroke rasterization to PNG + data URI.
- `@tamesystems/jde/floor/geo` — Haversine geofence evaluation & coordinate summary helpers.

### Orchestrator Studio Graph IR & Diff (`@tamesystems/jde-orchestrator`)

- `@tamesystems/jde/orchestrator` — 100% offline lossless Orchestration Graph IR, all 19 JDE component family codecs (`parseComponentDocument` / `serializeComponentDocument`), environment closure diffing, OMW promotion manifest, and secret-redacted golden traces.
- `@tamesystems/jde/orchestrator/studio/read` — Read-only `/jderest/studio` + `/jderest/discover` client (Gate 2) with zero write or execute exports and an optional `strictIdentity` check of the environment and role before each request.
- `@tamesystems/jde/orchestrator/studio` — Combined Gate 2 + Gate 3 entrypoint: allowlisted `/jderest/studio` + `/jderest/discover` read client and guarded DV/Sandbox write client (`createStudioWriteClient`, `StudioConflictError`, `reconcileAmbiguousStudioWrite`, PY/PD pre-dispatch block — Gate 3 verified live on Tools 9.2.26.2).
- `@tamesystems/jde/orchestrator/analyze` _(optional peers `@statelyai/graph`, `xstate`)_ — Cycle detection, simple path enumeration, Mermaid flowchart/state export, and XState machine compilation.

### Testing & Fixtures (`@tamesystems/jde-testing`)

- `@tamesystems/jde/testing` — Universal fakes (`createFakeHost`, `createFakeOrchestrationClient`, `browseResponse`, `createMockFetch`), synthetic-only JDE fixture corpus, and payload sanitizer.
- `@tamesystems/jde/testing/msw` _(optional peer `msw >=2.0.0`)_ — MSW handler factory for AIS endpoints.
- `@tamesystems/jde/testing/node` — Node filesystem fixture capture & drift auditing.

### Classic Page Packaging & Shell Tooling (`@tamesystems/jde-classic-page`, Node Only)

- `@tamesystems/jde/classic-page` — Oracle Classic Page upload validation, deterministic zip writer/reader, `packageClassicPage`, `checkProductionConfig`, and git build versioning.
- `@tamesystems/jde/classic-page/vite` _(optional peer `vite >=6.0.0`)_ — Vite plugins for Classic Page entry & AIS dev proxy.
- `@tamesystems/jde/classic-page/testing` — Interactive & headless Chrome EnterpriseOne Shell iframe harness.

## Non-Negotiable Safety Rules

1. **Positive evidence required:** Empty `{}` or malformed post-dispatch replies settle to `uncertain`, never `confirmed` or `rejected`.
2. **Checkpoint before dispatch:** Mutations persist a `pending` checkpoint under atomic revision control before calling AIS; storage failures block dispatch cleanly.
3. **Never auto-replay uncertain writes:** Recovery runs through `reconcileAttempt` + `createRecoveryGridReconciler`; verified `absent` releases only for a new explicit operator attempt.
4. **Synchronous wire schemas:** Async Standard Schema validators throw `JdeConfigurationError` synchronously.
