# `@tamesystems/jde-jas`

Embedded browser adapter for JD Edwards EnterpriseOne JAS Classic Pages. Connects standalone pages to `top.AISProxy`, user profile getters, EnterpriseOne interactive app / UBE / page launchers, and CafeOne Form Interconnect messaging while implementing `@tamesystems/jde-ais` transport ports.

- **Minimal runtime dependencies:** `@tamesystems/jde-ais` and `@tamesystems/jde-wire` only (zero UI framework or Node built-in dependencies).
- **Zero global patching in tests:** `findHost(hostWindow?)`, `connectHost(options?)`, and `subscribeCafeOneInterconnect(listener, pageWindow?)` accept injected window handles, defaulting to `window` inside a single auditable helper only when omitted.
- **Verbatim JAS callback evidence:**
  - Raw JSON replies from `top.AISProxy` are returned verbatim without manufacturing HTTP 200 status codes or synthetic business acknowledgements.
  - Silent / dropped proxy callbacks settle to `OrchestrationTimeoutError` (extending `OutcomeUnknownError`).
  - Malformed JSON, oversized strings, synchronous proxy throws, and Oracle SSO login HTML redirects settle to `OutcomeUnknownError`.
  - Callback expiry evidence, including `SESSION_EXPIRED` and `INVALID_TOKEN`, raises `AisSessionExpiredError` with `dispatch: 'sent'` and `status: undefined`. A write may have run. Check EnterpriseOne before retrying.

## Connection and dispatch

`connectHost()` uses the browser page and its top host. `connectHost(host)` uses only that host. To include page helpers, supply a matching `hostWindow` or `pageWindow`. A detached helper can be injected for tests. Reconnect if the host replaces its proxy.

Service helpers must match the requested version. Explicit methods and paths require native `AISProxy.callService`. Multipart services, binary service replies, versioned orchestration calls and custom response byte limits are refused before `beforeSend`. The typed sender's default 2 MiB value is accepted as a default, without a byte-limit guarantee. JAS bounds JSON text at 10 million characters.

## Quick Example

The connected user is a snapshot. Read the current identity again before each typed dispatch, including when the host keeps the same proxy. This example reconnects to read the profile. A deployment with a live session store can use its current identity instead.

```ts
import { createTypedSender, withIdentity } from '@tamesystems/jde-ais'
import { connectHost } from '@tamesystems/jde-jas'

export function startPage(onRow: (params: Readonly<Record<string, string>>) => void) {
  const e1 = connectHost()
  const send = withIdentity(createTypedSender(e1.client), {
    expected: e1.user,
    getCurrentIdentity: () => connectHost().user,
  })
  const unsubscribe = e1.subscribeCafeOneInterconnect?.(onRow)
  return { send, dispose: () => unsubscribe?.() }
}
```

Use the returned `send` for typed operations. Call `dispose()` when the page unmounts.

## Testing Without Global Mutation

Pass an injected `hostWindow` (for example `{ top: fakeHost }` or a direct `EnterpriseOneHost`) to `findHost` and `connectHost` — no `window` stubbing required:

```ts
import { connectHost, findHost } from '@tamesystems/jde-jas'

const host = findHost({ top: fakeHost })
const e1 = connectHost({ hostWindow: { top: fakeHost }, timeoutMs: 5_000 })
```

## License & Trademarks

MIT © Tame Systems. Oracle, JD Edwards, and EnterpriseOne are registered trademarks of Oracle and/or its affiliates; this project is independent and not affiliated with or endorsed by Oracle.
