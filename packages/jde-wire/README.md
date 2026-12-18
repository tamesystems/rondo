# `@tamesystems/jde-wire`

Zero-dependency JD Edwards EnterpriseOne wire codecs, bounded reply classification, own-property grid extraction, and synchronous Standard Schema v1 operation contracts.

Runs in browsers, Node.js, and React Native / Hermes (`ES2022` only — zero DOM or Node globals).

## Entry points

- `@tamesystems/jde-wire` — zero runtime dependencies. Exports text/date/Julian codecs, `Symbol.for`-branded `JdeError` / `JdeConfigurationError`, bounded `classifyReply` and positive-evidence `classifyMutationOutcome`, `extractJdeGridRows`, `defineOperation`, `encodeOperationInputs`, `decodeOperationResponse`, and pure-ES2022 AIS URL builders.
- `@tamesystems/jde-wire/zod` — optional peer dependency (`zod ^4.0.0`). Exports Zod 4 helpers (`jdeCell`, `jdeIdentifierSchema`, `calendarDateSchema`, `jdeInputSchema`, `jdeGridSchema`, `jdeGridResponse`, `jdeMutationAckSchema`, `jdeNamedFormAck`, `jdeRequiredRowAck`).

## Safety invariants

1. **Positive evidence for mutations.** `classifyMutationOutcome` and `isMutationAck` require explicit confirmation (`SUCCESS` on a formless complete envelope, or acknowledged `forms` with `errors: []`). `{}` and ambiguous replies always settle to `uncertain`.
2. **Input vs. output failure asymmetry.** Request-side validation failures and async Standard Schema v1 validators fail synchronously before dispatch (`JdeConfigurationError`, `dispatch: 'not-sent'`). Any response-side validation failure, incomplete envelope, warning, or async decode error on a dispatched `mutation` settles as `outcome: 'uncertain'` — never `'rejected'`.
3. **Bounded own-property envelope scanning.** Reply inspection enforces `REPLY_DEPTH_MAX = 12` and `REPLY_NODES_MAX = 2048`, reads own properties only, ignores `rowset`/`gridData` business text, and refuses silent grid truncation (`moreRecords` / `summary.records` mismatches).
4. **Cross-copy safe error branding.** `JdeError` and `JdeConfigurationError` are branded via `Symbol.for('@tamesystems/jde-wire/JdeError')` so `isJdeError` and `isJdeConfigurationError` work across realms and duplicate copies.

By default, `decodeOperationResponse` uses the same acknowledgement rule as `classifyMutationOutcome` for a mutation. If the operation has its own proof of completion, supply `confirmsMutation` to `defineOperation`. For example, `confirmsMutation: (value) => value.documentNumber > 0` suits a response schema that validates a numeric document number assigned on commit. The decoder checks that the raw envelope is complete and nonempty, validates the response, then requires the predicate to return `true`. A false result or a thrown error settles the write as `uncertain`.

REST enforces the operation’s response byte limit before decoding, with a default of 2 MiB. Parsed-only hosts such as JAS accept operations that omit the limit and refuse explicitly limited operations before dispatch.

## Quick example

```ts
import {
  decodeOperationResponse,
  defineOperation,
  encodeOperationInputs,
} from '@tamesystems/jde-wire'
import { jdeInputSchema, jdeMutationAckSchema } from '@tamesystems/jde-wire/zod'

const transfer = defineOperation({
  path: 'orchestrator/ORCH_INVENTORY_TRANSFER',
  inputs: jdeInputSchema('Branch', 'Item', 'Quantity'),
  response: jdeMutationAckSchema,
  effect: 'mutation',
})

const wireBody = encodeOperationInputs(transfer, {
  Branch: '  30 ',
  Item: 'ITEM-1001',
  Quantity: 5,
})

const settled = decodeOperationResponse(transfer, rawJdeReply)
if (settled.outcome === 'confirmed') {
  // Positive confirmation evidence verified
} else if (settled.outcome === 'rejected') {
  // Explicit JDE rejection
} else {
  // Uncertain outcome — reconcile before retrying
}
```

## License & Trademarks

MIT © Tame Systems. Oracle, JD Edwards, and EnterpriseOne are registered trademarks of Oracle and/or its affiliates; this project is independent and not affiliated with or endorsed by Oracle.
