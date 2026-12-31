# `@tamesystems/jde-ais`

Platform-neutral JD Edwards EnterpriseOne AIS REST transport, token and OIDC PKCE authentication, tree-shakeable AIS v2/v3 servlets, recovery-grid reconciliation, and a framework-agnostic transport conformance suite.

- **Single runtime dependency:** `@tamesystems/jde-wire` (zero UI, Node built-in, or DOM dependencies).
- **100% DOM-free `.d.mts`:** compiles cleanly with `lib: ["ES2022"]` and `types: []` across browsers, Node 24, and React Native / Hermes.
- **Safety-first transport semantics:**
  - Dropped connections, timeouts, HTTP 5xx, and unreadable bodies throw `OutcomeUnknownError`.
  - HTTP 444 / expired token envelopes throw `AisSessionExpiredError` (never `OutcomeUnknownError`).
  - Missing capabilities and invalid/oversized inputs fail before dispatch (`dispatch: 'not-sent'`).
  - `withIdentity` requires a typed sender with `supportsDispatchBarrier` and rechecks identity and roles immediately before handoff.
  - `./reconcile` refuses grids that report `moreRecords` or a different `summary.records`. `createStrictRecoveryGridReconciler` also refuses grids that carry a pagination cursor or no completeness metadata, so only a grid that states it is complete can prove absence.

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
| `@tamesystems/jde-ais/reconcile`     | `createRecoveryGridReconciler`, `createStrictRecoveryGridReconciler` and `createCorrelationRowMatcher` (structurally compatible with `@tamesystems/durable-effects`'s `Reconciler`)                                                                     |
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

## Write Reconciliation: Correlation Keys & Retry Authorization

After a timeout or a dropped connection, a write may have committed. A reconciler reads JD Edwards again and returns a verdict:

| Verdict     | Meaning                                               | Retry                                     |
| ----------- | ----------------------------------------------------- | ----------------------------------------- |
| `confirmed` | One row proves the write committed.                   | No. The write is done.                    |
| `absent`    | A complete read holds no row that could be the write. | Allowed. This verdict authorizes a retry. |
| `unknown`   | The read is incomplete, ambiguous or unreadable.      | No. An operator must check JD Edwards.    |

A wrong `absent` duplicates the write. Use the strict reconciler with a correlation key:

```ts
import {
  createCorrelationRowMatcher,
  createStrictRecoveryGridReconciler,
} from '@tamesystems/jde-ais/reconcile'
import { jdeBrowseGrid } from '@tamesystems/jde-wire'

interface Adjustment {
  readonly item: string
  readonly quantity: number
  readonly reference: string
}

const reconciler = createStrictRecoveryGridReconciler<Adjustment>({
  recoveryGrids: [jdeBrowseGrid('F4111')],
  client: e1.client,
  orchestration: 'READ_CARDEX_BY_REFERENCE',
  // Query by the correlation key alone. See "Query by the key alone" below.
  buildPayload: ({ reference }) => ({ reference }),
  match: createCorrelationRowMatcher<Adjustment>({
    correlationPolicy: 'strict',
    correlationField: 'F4111_TREX',
    correlationKey: ({ reference }) => reference,
    matchesTuple: (row, { item, quantity }) => {
      const { F4111_LITM, F4111_TRQT } = row as Record<string, unknown>
      if (typeof F4111_LITM !== 'string' || typeof F4111_TRQT !== 'number') {
        return 'unknown'
      }
      return F4111_LITM.trim() === item && F4111_TRQT === quantity
    },
  }),
})
```

### Query by the key alone

The read-back query must return every row that carries the correlation key, including rows whose business values conflict with the write. Do not add `item`, `quantity` or any other business field to the filter, in `buildPayload` or in the orchestration.

Suppose JD Edwards holds `{ ref: 'R1', item: 'B' }` and the write sent `{ ref: 'R1', item: 'A' }`:

| Query filter           | Rows returned       | Verdict                                        |
| ---------------------- | ------------------- | ---------------------------------------------- |
| `reference`            | The conflicting row | `unknown`. An operator sees the conflict.      |
| `reference` and `item` | None                | A false `absent`, which authorizes a duplicate |

If another row holds `{ ref: 'R1', item: 'A' }`, the narrow filter hides the duplicate key and returns a false `confirmed`. The reconciler cannot detect either case, because the filtered grid is complete.

If JD Edwards can truncate, pad or change the case of the key, a query for the exact key can miss the write. Widen the read so rows with matching business values also stay visible: return the rows that match the key **or** the business values, or read a date range that covers the write. The matcher then reports a business match with a different or blank key as `unknown`.

### Completeness

Both reconcilers return `unknown` when a grid reports more records or a different record count. They differ when the grid says nothing, or when it carries a cursor:

| Read-back grid                                            | `createRecoveryGridReconciler` | `createStrictRecoveryGridReconciler` |
| --------------------------------------------------------- | ------------------------------ | ------------------------------------ |
| `rowset: []` with no metadata                             | Rows reach the matcher         | `unknown`                            |
| A `next`, `nextPageLink` or next-page `links` cursor      | Rows reach the matcher         | `unknown`                            |
| `moreRecords: false` and a matching count, with no cursor | Rows reach the matcher         | Rows reach the matcher               |

A strict read applies these rules:

- **Evidence:** `moreRecords: false` and `summary.records` must come from the form or the `data.gridData` that holds the rows. The flag must be the boolean `false`, not text. The count must equal the number of rows.
- **Contradictions:** the read refuses a flag, cursor or count that disagrees anywhere on the form, `data`, `data.gridData`, each envelope on the path to them, or the `summary` of any of these.
- **Cursors:** pagination cursor fields (`next`, `nextPageLink`, `nextPage`, `nextLink`, `nextCursor`, `nextToken`, `cursor`, `continuationToken`, `prev`, `prevPageLink`, `previousPageLink`) count as pagination metadata even when `null`. Every entry in `links` must have a plain text `rel` that does not name `next`, `prev`, `previous`, `first`, or `last`.
- **Verbatim rows (typed reads):** when using `send` and `readOperation`, the read response schema must preserve every recovery grid row's own fields and values. Use a pass-through schema or `structuredClone` for strict recovery reads and perform normalization inside `match`; schemas that strip, add, or rewrite row fields settle to `unknown`.
- **Trust boundary:** strict reconciliation validates the JD Edwards reply envelope and typed response schemas, and assumes caller-supplied `query` callbacks and `OrchestrationClient` implementations are trusted application code that pass JD Edwards replies faithfully without altering rowsets or row fields in-process.

Pass `completenessPolicy: 'strict'` to `createRecoveryGridReconciler` for the same behavior. An unrecognized policy returns `unknown` before the query runs.

Completeness covers only the rows that the query asked for, at the time it ran. Before you accept `absent`, wait until the original request can no longer commit.

### Choose a correlation key

Generate a unique key for each logical write, save it before dispatch, and reuse it when you retry that write. Send it in a text column that JD Edwards copies unchanged to the table you read back, and check the column's length.

Read the **posted table**, such as `F4111` or `F0911`. A row in a `Z1` staging table, such as `F0911Z1`, proves only that JD Edwards received the input. The batch job may not have processed it, may have rejected it, or may have purged it after processing. A staging row does not confirm the write, and a missing staging row does not prove absence. If the key exists only in the staging table, return `unknown` until the posted table settles the write.

### Precedence

`createCorrelationRowMatcher` applies the first rule that fits:

1. An unrecognized policy, or a write without a usable key, is `unknown`.
2. More than one row with the key is `unknown` (`duplicate-correlation-key`), even when their business values differ.
3. Any row whose `value` and `internalValue` disagree, or whose key is not text or a safe integer, makes the result `unknown`.
4. One row with the key is `confirmed` when its business values match. It is `unknown` when they differ or are missing (`missing-fields`).
5. Without a keyed row, more than one business match is `unknown` (`multiple-matches`), and so are missing business values (`missing-fields`).
6. One business match with a different key is `unknown`. The key may have been truncated or changed.
7. One business match with a blank or missing key is `unknown` (`missing-correlation-key`) under `'strict'`. It is `confirmed` under `'disambiguate'`.
8. No match on the key or the business values is `absent`.

Use `'disambiguate'` only when no other user or process can enter the same values. Otherwise their row confirms your write.

### Why boolean matchers are unsafe

`rows.some(...)` can answer only yes or no. It confirms a write when two rows match, or when another user entered the same values. It reports `absent` when the compared column is missing from the reply, and that authorizes a duplicate write.

Return `'unknown'` or `{ matched: 'unknown', ambiguity }` from a custom matcher whenever the rows do not settle the question. The result keeps your `evidence`, `message` and `ambiguity`. A decision that contradicts itself, such as `matched: true` with an `ambiguity`, settles to `unknown`.

## AIS Token Identity Policy (`'standard'` vs `'strict'`)

`createAisTokenAuthClient` and `parseAisTokenSession` accept `identityPolicy?: 'standard' | 'strict'` (default `'standard'`):

- **`'standard'` (default):** Verifies the returned username and any requested environment with Unicode case-insensitive matching, does not require AIS to return an environment when none was requested, and does not enforce role matching on `/v2/tokenrequest` replies.
- **`'strict'`:** Uses trim + ASCII case-folding (without collapsing internal whitespace) for username, environment, and role comparisons; requires AIS to return a non-blank signed-in `environment` even when none was requested; requires AIS to confirm any configured or requested `role` (for example, `*ALL` does not satisfy a requested `READ_ONLY` role); and rejects blank configured or expected `environment`/`role` values as configuration errors (`dispatch: 'not-sent'`). Blank per-login `credentials.environment` or `credentials.role` values still fall back to client defaults.
- **Restored sessions (`parseAisTokenSession`):** Trims restored `user.environment` and `user.role`, enforces `expectedEnvironment` and `expectedRole` in both policies, and under `identityPolicy: 'strict'` requires a non-blank `user.environment` even when `expectedEnvironment` is omitted.
- **Rejected strict login:** If AIS issues a token whose returned identity fails strict verification, `login()` throws `AisAuthError('protocol', ..., { dispatch: 'sent', status })` and does not automatically call `/v2/tokenrequest/logout` for the server-side token.

## License & Trademarks

MIT © Tame Systems. Oracle, JD Edwards, and EnterpriseOne are registered trademarks of Oracle and/or its affiliates; this project is independent and not affiliated with or endorsed by Oracle.
