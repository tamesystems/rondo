# `@tamesystems/jde-ais`

Platform-neutral JD Edwards EnterpriseOne AIS REST transport, token and OIDC PKCE authentication, tree-shakeable AIS v2/v3 servlets, recovery-grid reconciliation, and a framework-agnostic transport conformance suite.

- **Single runtime dependency:** `@tamesystems/jde-wire` (zero UI, Node built-in, or DOM dependencies).
- **100% DOM-free `.d.mts`:** compiles cleanly with `lib: ["ES2022"]` and `types: []` across browsers, Node 24, and React Native / Hermes.
- **Safety-first transport semantics:**
  - Dropped connections, timeouts, HTTP 5xx, and unreadable bodies throw `OutcomeUnknownError`.
  - HTTP 444 / expired token envelopes throw `AisSessionExpiredError` (never `OutcomeUnknownError`).
  - Missing capabilities and invalid/oversized inputs fail before dispatch (`dispatch: 'not-sent'`).
  - `withIdentity` requires a typed sender with `supportsDispatchBarrier` and rechecks identity and roles immediately before handoff.
  - `./reconcile` enforces `moreRecords` and `summary.records` completeness so truncated grids never prove absence.

## Entry Points

| Subpath                              | Purpose                                                                                                                                                                                                                                                 |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@tamesystems/jde-ais`               | Core transport ports (`OrchestrationClient`, `EnterpriseOne`, `JdeSend`, `JdeRequest`), `createTypedSender`, `withIdentity`, `createAisRestClient`, `connectAisRest`, `sendAisJsonRequest`, middleware, resource cache, timeouts, and launch validators |
| `@tamesystems/jde-ais/auth`          | Direct AIS v2 token auth (`/jderest/v2/tokenrequest`, `/validate`, `/logout`) and OAuth 2.0 / OIDC PKCE discovery, code exchange, JWT decoding, and single-flight refresh rotation                                                                      |
| `@tamesystems/jde-ais/form-service`  | Zero-orchestration AIS v2 Form Service (`/formservice.ais`) and `fs_*` envelope parsing                                                                                                                                                                 |
| `@tamesystems/jde-ais/app-stack`     | Stateful multi-screen AIS v2 Application Stack (`/appstack.ais`)                                                                                                                                                                                        |
| `@tamesystems/jde-ais/ube`           | UBE submission (`/report/execute.ais`), `F986110` status polling, and PDF download (`/report/download.ais`)                                                                                                                                             |
| `@tamesystems/jde-ais/media-objects` | Media Object (`F00165`) list, text read/add, binary upload/download, and pure-JS base64 / data URI helpers                                                                                                                                              |
| `@tamesystems/jde-ais/data-service`  | AIS v2 Data Service constants and `next` cursor pagination (`extractNextPageHref`, `fetchDataServiceNextPage`)                                                                                                                                          |
| `@tamesystems/jde-ais/discover`      | `/discover.ais` orchestration catalog and `/capabilities.ais` normalization                                                                                                                                                                             |
| `@tamesystems/jde-ais/watchlist`     | Watchlist counts, alert delta polling, JDE Notifications, and Widget discovery/execution                                                                                                                                                                |
| `@tamesystems/jde-ais/udc`           | Live `F0005` User Defined Code lookup via AIS Data Service                                                                                                                                                                                              |
| `@tamesystems/jde-ais/jargon`        | Data Dictionary label resolution via `/jargonservice.ais`                                                                                                                                                                                               |
| `@tamesystems/jde-ais/dev-proxy`     | Development HTTP proxy `OrchestrationClient` and proxy env parsers                                                                                                                                                                                      |
| `@tamesystems/jde-ais/reconcile`     | `createRecoveryGridReconciler` (structurally compatible with `@tamesystems/durable-effects`'s `Reconciler`)                                                                                                                                             |
| `@tamesystems/jde-ais/testing`       | Framework-agnostic transport conformance suite (`getTransportConformanceCases`, `runTransportConformance`)                                                                                                                                              |

## Quick Example

```ts
import { connectAisRest, createTypedSender, withIdentity } from '@tamesystems/jde-ais'
import { createAisTokenAuthClient } from '@tamesystems/jde-ais/auth'
import { defineOperation } from '@tamesystems/jde-wire'

const authClient = createAisTokenAuthClient({
  baseUrl: 'https://ais.example.com',
  deviceName: 'handheld-01',
})

const session = await authClient.login({ username: 'JDE', password: 'secret' })
const e1 = connectAisRest({ auth: { mode: 'token', session } })

// Replace this value on every login and clear it immediately on sign-out.
let activeSession: typeof session | undefined = session
const send = withIdentity(createTypedSender(e1.client), {
  getCurrentIdentity: () => activeSession?.user,
  expected: session.user,
})

async function signOut() {
  activeSession = undefined
  await authClient.logout(session)
}
```

## License & Trademarks

MIT © Tame Systems. Oracle, JD Edwards, and EnterpriseOne are registered trademarks of Oracle and/or its affiliates; this project is independent and not affiliated with or endorsed by Oracle.
