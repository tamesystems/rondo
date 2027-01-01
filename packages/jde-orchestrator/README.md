# `@tamesystems/jde-orchestrator`

Platform-neutral JD Edwards EnterpriseOne Orchestrator Studio IR, lossless 19-family component codecs, environment diffing, golden trace redaction, separate Studio read and write clients, and optional Stately/XState graph analysis.

## Scope & Release Gates

| Gate                                                  | Entrypoint                                  | Status       | Runtime Dependencies                                       |
| ----------------------------------------------------- | ------------------------------------------- | ------------ | ---------------------------------------------------------- |
| **Gate 1 — Offline IR, Codecs, Diff & Golden Traces** | `@tamesystems/jde-orchestrator`             | **Included** | `0` (ES2022 only, zero DOM/Node/AIS)                       |
| **Gate 2 — Online Read-Only Studio Client**           | `@tamesystems/jde-orchestrator/studio/read` | **Included** | `@tamesystems/jde-ais`, `@tamesystems/jde-wire` (DOM-free) |
| **Gate 2 — Graph & Statechart Analysis**              | `@tamesystems/jde-orchestrator/analyze`     | **Included** | Optional peers: `@statelyai/graph`, `xstate`               |
| **Gate 2 + Gate 3 — Studio Reads & Guarded Writes**   | `@tamesystems/jde-orchestrator/studio`      | **Included** | `@tamesystems/jde-ais`, `@tamesystems/jde-wire` (DOM-free) |

`./studio/read` exports no write or execute symbol. `./studio` exports everything in `./studio/read` plus the guarded write client, so import it only where writes are intended.

## Quick Start

### Offline IR, 19-Family Codecs, Diff & Golden Traces (`.`)

```ts
import {
  captureGoldenTrace,
  diffOrchestrationDocuments,
  lintOrchestrationDocument,
  parseComponentDocument,
  parseOrchestrationMetadata,
  serializeComponentDocument,
  serializeOrchestrationMetadata,
} from '@tamesystems/jde-orchestrator'

const doc = parseOrchestrationMetadata(rawStudioMetaData, {
  omwObjectName: 'ORCH_260101001',
})
const issues = lintOrchestrationDocument(doc)
const roundTripped = serializeOrchestrationMetadata(doc)

// Works across all 19 JDE Orchestrator Studio component families without dropping unknown vendor fields:
const formDoc = parseComponentDocument('form_request', rawFormMetaData, 'SREQ_P4113')
const serializedForm = serializeComponentDocument(formDoc)

// Capture sanitized Golden Traces with automatic secret/token redaction:
const trace = captureGoldenTrace(doc, { BranchPlant: '   M30', apiToken: 'secret-value' })
```

`diffOrchestrationDocuments` names the field that changed, such as `inputs.LookupKey.required` or `steps.2.transformations[0].input`. See [Round-trip canonicalization and orchestration diffs](../../docs/ROUND_TRIP_CANONICALIZATION.md) for the paths, the differences it treats as equal and how overlay policy patterns match.

### Allowlisted Read-Only Studio Client (`./studio/read`)

```ts
import { createStudioReadClient } from '@tamesystems/jde-orchestrator/studio/read'

const session = {
  endpoint: 'https://ais.example.com/jderest',
  token: '<ais-token>',
  username: 'JDE_DEV',
  environment: 'JDV920',
  role: '*ALL',
}
const studio = createStudioReadClient({ session })

const version = await studio.getStudioVersion()
const udo = await studio.getSingleUdo('ORCH', 'ORCH_260101001')
```

All requests from `createStudioReadClient` pass through `isAllowedStudioReadPath`. Any non-allowlisted route, path traversal attempt, or write endpoint (`save`, `reserve`, `delete`, `requestpublish`, `create`, etc.) is refused before network dispatch.

#### Confirm the environment before each read

Set `strictIdentity` to check the signed-in environment, and optionally the role, before any Studio request is sent. `observe` must read the identity from an authoritative source, such as your sign-in service. `readSignedInIdentity` below is your own function.

```ts
const strictStudio = createStudioReadClient({
  session,
  strictIdentity: {
    environment: 'JDV920',
    role: '*ALL',
    observe: () => readSignedInIdentity(),
  },
})
```

Values are trimmed and compared without regard to ASCII case. If the identity does not match, is incomplete or cannot be read, the client rejects with an `AisAuthError` (`code: 'protocol'`, `dispatch: 'not-sent'`) and sends nothing. Invalid `strictIdentity` options throw an `AisAuthError` (`code: 'configuration'`) when the client is created.

Concurrent reads share one `observe` call, and later reads observe again. Set `maxAgeMs` to reuse a confirmed identity for that many milliseconds. Reads wait for `observe` to settle, so give it its own timeout, and do not call the guarded client from it.

### Guarded Studio writes (`./studio`)

Gate 3 exports a separate client from `./studio`, which also includes every `./studio/read` export. Reuse the session and read client above to check whether the environment permits authoring and retrieve notes without changing the UDO.

```ts
import { createStudioWriteClient } from '@tamesystems/jde-orchestrator/studio'

const writer = createStudioWriteClient({ session, readClient: studio })
const canAuthor = writer.canWriteInEnvironment
const notes = await writer.getNotes('ORCH', udo.omwObjectName)
```

`isAllowedStudioWritePath` checks JSON routes against `STUDIO_WRITE_ROUTE_PREFIXES`. `isWriteAllowedEnvironment` applies the configured `StudioWritePolicy`, which defaults to environments starting with DV, JDV, DEV or SANDBOX. The client checks action authority on enabled UDO types where listed.

| Operation                                                           | Client checks before dispatch                                                           |
| ------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| `reserveUdo`, `unreserveUdo`                                        | Environment and reserve authority                                                       |
| `saveUdo`                                                           | Environment and create authority, plus a metadata fingerprint check for an existing UDO |
| `saveAsUdo`                                                         | Environment and create authority                                                        |
| `requestPublish`                                                    | Environment, publish authority and metadata fingerprint                                 |
| `updateNote`, `deleteNote`, `stageImportFile`, `commitStagedImport` | Environment                                                                             |
| `getNotes`, `exportUdoZip`                                          | Read operations without an environment check. ZIP export uses a separate binary route.  |

`deleteNote` removes a note. The client has no operation to delete a UDO. A fingerprint mismatch throws `StudioConflictError` before dispatch. Reload and review the server version before editing again.

After an ambiguous save of an existing UDO, call `reconcileAmbiguousStudioWrite(studio, udoType, omwObjectName, expectedDoc, intendedMetaData)` separately. Preserve the pre-edit snapshot and supply the metadata submitted for a component. Check the server before retrying, especially if the result is `diverged` or `unreachable`. Verify other lifecycle operations against their own server state.

### Optional Graph & Statechart Analysis (`./analyze`)

Install optional peer dependencies `@statelyai/graph` (`>=2.0.0`) and `xstate` (`>=5.0.0`):

```ts
import {
  analyzeDependencyGraph,
  analyzeOrchestrationGraph,
  compileOrchestrationToXStateConfig,
  diffOrchestrationGraphs,
} from '@tamesystems/jde-orchestrator/analyze'

const analysis = analyzeOrchestrationGraph(doc)
console.log(analysis.isAcyclic, analysis.executionScenarios.length)
console.log(analysis.mermaidFlowchart)
```

## License & Trademarks

MIT © Tame Systems. Oracle, JD Edwards, and EnterpriseOne are registered trademarks of Oracle and/or its affiliates; this project is independent and not affiliated with or endorsed by Oracle.
