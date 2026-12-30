# `@tamesystems/jde-wire`

Zero-dependency JD Edwards EnterpriseOne wire codecs, bounded reply and servlet classification, own-property grid extraction, diagnostic secret redaction, and synchronous Standard Schema v1 operation contracts.

Runs in browsers, Node.js, and React Native / Hermes (`ES2022` only — zero DOM or Node globals).

## Entry points

- `@tamesystems/jde-wire` — zero runtime dependencies. Exports text/date/Julian codecs, `Symbol.for`-branded `JdeError` / `JdeConfigurationError`, bounded `classifyReply` and positive-evidence outcome classifiers (`classifyMutationOutcome`, `classifyReadOutcome`, and AIS servlet classifiers for Form Service, Media Objects, and UBE submit), `extractJdeGridRows`, `defineOperation`, `encodeOperationInputs`, `decodeOperationResponse`, diagnostic secret redaction (`createSecretString`, `redactInlineSecrets`, `redactDiagnosticValue`), and pure-ES2022 AIS URL builders.
- `@tamesystems/jde-wire/zod` — optional peer dependency (`zod ^4.0.0`). Exports Zod 4 helpers for JDE cells, identifiers, dates, inputs, browse grids, envelopes, and mutation acknowledgements (`jdeCell`, `jdeInputSchema`, `jdeGridSchema`, `jdeGridResponse`, `jdeMutationAckSchema`, `jdeNamedFormAck`, `jdeRequiredRowAck`).

## Safety invariants

1. **Positive evidence for mutations.** `classifyMutationOutcome` and `isMutationAck` require explicit confirmation (`SUCCESS` on a formless complete envelope, `ServiceRequest1.forms` with `errors: []`, or root `forms` paired with `SUCCESS`). `{}` and ambiguous replies always settle to `uncertain`.
2. **Input vs. output failure asymmetry.** Request-side validation failures and async Standard Schema v1 validators fail synchronously before dispatch (`JdeConfigurationError`, `dispatch: 'not-sent'`). On a dispatched `mutation`, response validation failures, incomplete envelopes, warnings, session expiry, partial-commit or ambiguous errors, and contradictory servlet signals settle as `outcome: 'uncertain'` — never `'rejected'`.
3. **Bounded own-property inspection & redaction.** Reply inspection enforces `REPLY_DEPTH_MAX = 12` and `REPLY_NODES_MAX = 2048`, reads own properties only, ignores `rowset`/`gridData` business text, refuses silent grid truncation (`moreRecords` / `summary.records` mismatches), and scrubs sensitive fields and inline secrets from diagnostic summaries and extracted error messages.
4. **Cross-copy safe error branding.** `JdeError` and `JdeConfigurationError` carry `Symbol.for` brands so `isJdeError` and `isJdeConfigurationError` work across realms and duplicate copies.

By default, `decodeOperationResponse` uses the same acknowledgement rule as `classifyMutationOutcome` for a mutation. Supply `confirmationEvidence` to require raw reply fields, affected-row counts, or a separate readback (`requireReadback: true`), or supply `confirmsMutation` (for example, `confirmsMutation: (value) => value.documentNumber > 0`) to check the validated output of a complete, nonempty envelope. A failed check or thrown error settles the write as `uncertain`.

REST enforces the operation’s response byte limit before decoding, with a default of 2 MiB. Parsed-only hosts such as JAS accept operations that omit the limit and refuse explicitly limited operations before dispatch.

## Quick example

Define the operation contract with `@tamesystems/jde-wire` and dispatch it through `@tamesystems/jde-ais` (direct REST) or `@tamesystems/jde-jas` (EnterpriseOne Classic Pages). Transport authors building a custom client can call `encodeOperationInputs` and `decodeOperationResponse` directly.

```ts
import { connectAisRest, createTypedSender } from '@tamesystems/jde-ais'
import { createAisTokenAuthClient } from '@tamesystems/jde-ais/auth'
import { defineOperation, isJdeError } from '@tamesystems/jde-wire'
import { jdeInputSchema, jdeMutationAckSchema } from '@tamesystems/jde-wire/zod'

const transfer = defineOperation({
  path: 'orchestrator/ORCH_INVENTORY_TRANSFER',
  inputs: jdeInputSchema('Branch', 'Item', 'Quantity'),
  response: jdeMutationAckSchema,
  effect: 'mutation',
})

const auth = createAisTokenAuthClient({
  baseUrl: 'https://ais.example.com',
  deviceName: 'inventory-app',
})
const session = await auth.login({ username: 'JDE', password: 'secret' })
const e1 = connectAisRest({ auth: { mode: 'token', session } })
const send = createTypedSender(e1.client)

try {
  await send(transfer, { Branch: '  30 ', Item: 'ITEM-1001', Quantity: 5 })
  // Positive confirmation evidence verified
} catch (error) {
  if (isJdeError(error) && (error.dispatch === 'not-sent' || error.code === 'rejected')) {
    // Not sent or explicitly rejected by JD Edwards — safe to fix and retry
  } else {
    // Uncertain outcome — check EnterpriseOne before retrying
  }
}
```

## License & Trademarks

MIT © Tame Systems. Oracle, JD Edwards, and EnterpriseOne are registered trademarks of Oracle and/or its affiliates; this project is independent and not affiliated with or endorsed by Oracle.
