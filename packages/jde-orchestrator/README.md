# `@tamesystems/jde-orchestrator`

Platform-neutral JD Edwards EnterpriseOne Orchestrator Studio IR, lossless 19-family component codecs, environment diffing, golden trace redaction, read-only Studio client, and optional Stately/XState graph analysis.

## Scope & Release Gates

| Gate                                                  | Entrypoint                              | Status       | Runtime Dependencies                                                                                                                    |
| ----------------------------------------------------- | --------------------------------------- | ------------ | --------------------------------------------------------------------------------------------------------------------------------------- |
| **Gate 1 — Offline IR, Codecs, Diff & Golden Traces** | `@tamesystems/jde-orchestrator`         | **Included** | `0` (ES2022 only, zero DOM/Node/AIS)                                                                                                    |
| **Gate 2 — Online Read-Only Studio Client**           | `@tamesystems/jde-orchestrator/studio`  | **Included** | `@tamesystems/jde-ais`, `@tamesystems/jde-wire` (DOM-free)                                                                              |
| **Gate 2 — Graph & Statechart Analysis**              | `@tamesystems/jde-orchestrator/analyze` | **Included** | Optional peers: `@statelyai/graph`, `xstate`                                                                                            |
| **Gate 3 — Studio Write Operations**                  | _(not exported)_                        | **Gated**    | `reserve`, `save`, `delete`, `requestpublish` remain intentionally excluded until release-specific round-trip & conflict gates graduate |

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

### Allowlisted Read-Only Studio Client (`./studio`)

```ts
import { createStudioReadClient } from '@tamesystems/jde-orchestrator/studio'

const studio = createStudioReadClient({
  session: {
    endpoint: 'https://ais.example.com/jderest',
    token: '<ais-token>',
    username: 'JDE_DEV',
    environment: 'JDV920',
    role: '*ALL',
  },
})

const version = await studio.getStudioVersion()
const udo = await studio.getSingleUdo('ORCH', 'ORCH_260101001')
```

All requests pass through `isAllowedStudioReadPath`. Any non-allowlisted route, path traversal attempt, or write endpoint (`save`, `reserve`, `delete`, `requestpublish`, `create`, etc.) is refused before network dispatch.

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
