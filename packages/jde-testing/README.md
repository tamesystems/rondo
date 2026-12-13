# `@tamesystems/jde-testing`

Universal JD Edwards EnterpriseOne test doubles, synthetic JDE reply fixtures, payload secret sanitizer, optional MSW v2 AIS handler factory, and Node fixture drift CLI.

## Entry points

- `@tamesystems/jde-testing` — 100% universal (`ES2022`, zero Node built-ins, zero DOM globals, zero `msw`):
  - Test doubles: `createFakeOrchestrationClient`, `createFakeHost` (produces both a `jde-jas`-compatible `hostWindow` and an `OrchestrationClient`), `embeddedHostWindow`, `browseResponse`, and DOM-free `createMockFetch`.
  - Synthetic-only JDE corpus (`SYNTHETIC_JDE_FIXTURES`) and builders covering clean `SUCCESS`, named form acknowledgements, Continue-on-Error warnings, business errors, HTTP 444 expired tokens, truncated `moreRecords: true` grids, `summary.records` mismatches, empty `{}` ambiguous replies, and malformed sibling forms.
  - Pure `sanitizeCapturedPayload`, `validateFixtureEnvelope`, `classifyFixtureReply`, `buildCapturedFixture`, and `fixtureFilename` backed by `@tamesystems/jde-wire`.
- `@tamesystems/jde-testing/msw` — optional peer (`msw >=2.0.0`) structural handler factory `createAisMswHandlers(http, HttpResponse, options)` mocking `/jderest/v2/tokenrequest`, `/validate`, `/logout`, `/jderest/orchestrator/:name`, `/jderest/v3/orchestrator/:name`, and `/jderest/v2/dataservice`.
- `@tamesystems/jde-testing/node` — Node.js filesystem helpers `captureJdeFixtureFile` and `auditFixtureDirectory`.
- `jde-fixtures` CLI (`bin`):
  - `jde-fixtures capture --page=<slug> --orchestration=<name> --env=STAGING --input=<reply.json> [--out=fixtures/jde] [--kind=ordinary|grouped|read|mutation] [--status=200]`
  - `jde-fixtures check-drift [dir] [--min-captures=0]`

## Quick example

```ts
import {
  browseResponse,
  createFakeOrchestrationClient,
  SYNTHETIC_JDE_FIXTURES,
} from '@tamesystems/jde-testing'

const { client, calls } = createFakeOrchestrationClient((call) => {
  if (call.orchestration === 'DEMO_LIST_STOCK') {
    return browseResponse('fs_DATABROWSE_F41021', [{ F41021_ITM: '1001', F41021_PQOH: 12 }])
  }
  return SYNTHETIC_JDE_FIXTURES.formAck.response
})

await client.invoke('DEMO_ADJUST_STOCK', { inputs: [{ name: 'Item', value: '1001' }] })
// calls.length === 1
```

## Optional MSW v2 usage

```ts
import { http, HttpResponse } from 'msw'
import { createAisMswHandlers } from '@tamesystems/jde-testing/msw'

const handlers = createAisMswHandlers(http, HttpResponse, {
  baseUrl: 'https://ais.example.com',
})
```

## License & Trademarks

MIT © Tame Systems. Oracle, JD Edwards, and EnterpriseOne are registered trademarks of Oracle and/or its affiliates; this project is independent and not affiliated with or endorsed by Oracle.
