# `@tamesystems/jde-jas`

Embedded browser adapter for JD Edwards EnterpriseOne JAS Classic Pages. Connects standalone pages to `top.AISProxy`, user profile getters, EnterpriseOne interactive app / UBE / page launchers, and CafeOne Form Interconnect messaging while implementing `@tamesystems/jde-ais` transport ports.

- **Minimal runtime dependencies:** `@tamesystems/jde-ais` and `@tamesystems/jde-wire` only (zero UI framework or Node built-in dependencies).
- **Zero global patching in tests:** `findHost(hostWindow?)`, `connectHost(options?)`, and `subscribeCafeOneInterconnect(listener, pageWindow?)` accept injected window handles, defaulting to `window` inside a single auditable helper only when omitted.
- **Verbatim JAS callback evidence:**
  - Raw JSON replies from `top.AISProxy` are returned verbatim without manufacturing HTTP 200 status codes or synthetic business acknowledgements.
  - Silent / dropped proxy callbacks settle to `OrchestrationTimeoutError` (extending `OutcomeUnknownError`).
  - Malformed JSON, oversized strings, synchronous proxy throws, and Oracle SSO login HTML redirects settle to `OutcomeUnknownError`.
  - Explicit AIS invalid-token envelopes reject with `AisSessionExpiredError` (with `status: undefined`, preserving unavailable HTTP status).

## Quick Example

```ts
import { createTypedSender } from '@tamesystems/jde-ais'
import { connectHost, findHost, subscribeCafeOneInterconnect } from '@tamesystems/jde-jas'
import { defineOperation } from '@tamesystems/jde-wire'

const host = findHost()
if (host !== undefined) {
  const e1 = connectHost(host)
  const send = createTypedSender(e1.client)

  const unsubscribe = subscribeCafeOneInterconnect((params) => {
    // React to same-origin JAS CafeOne Form Interconnect updates.
  })

  // Launch an interactive EnterpriseOne application with validated IDs.
  e1.openApp?.({ appId: 'P4210', formId: 'W4210E', version: 'ZJDE0001' })
  unsubscribe()
}
```

## Testing Without Global Mutation

Pass an injected `hostWindow` (for example `{ top: fakeHost }` or a direct `EnterpriseOneHost`) to `findHost` and `connectHost` — no `window` stubbing required:

```ts
import { connectHost, findHost } from '@tamesystems/jde-jas'

const host = findHost({ top: fakeHost })
const e1 = connectHost({ hostWindow: { top: fakeHost }, timeoutMs: 5_000 })
```

## License & Trademarks

MIT © Tame Systems. Oracle, JD Edwards, and EnterpriseOne are registered trademarks of Oracle and/or its affiliates; this project is independent and not affiliated with or endorsed by Oracle.
