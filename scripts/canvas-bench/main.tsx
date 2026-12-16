import { createRoot, type Handle } from 'remix/component'

import {
  analyzeOrchestrationGraph,
  applyCanvasCommand,
  openWorkbenchDoc,
  parseOrchestrationMetadata,
  viewOrchestrationDraft,
  type CanvasSelection,
  type OrchestrationDocument,
  type OrchestrationGraphAnalysis,
  type OrchestrationWorkbenchDoc,
} from '../../packages/rondo-orchestrator/src/core.ts'
import { FlowCanvas } from '../../packages/rondo-orchestrator/src/FlowCanvas.tsx'
import { DIAGRAM_ONLY_ANALYSIS_OPTIONS } from '../../packages/rondo-orchestrator/src/orchestration-analysis.ts'
import { requestRender } from '../../packages/rondo-ui/src/index.ts'

interface FixtureFile {
  readonly fixture: string
  readonly metaData: Record<string, unknown>
}

interface BenchAppProps {
  readonly initialDoc: OrchestrationDocument
  readonly analysis: OrchestrationGraphAnalysis
  readonly stageWidth: number
}

interface BenchApi {
  readonly ready: true
  readonly fixture: string
  readonly steps: number
  reset(): Promise<void>
}

declare global {
  interface Window {
    __canvasBench?: BenchApi
    __canvasBenchCommitCount?: number
    __canvasBenchLastCommitAt?: number
  }
}

function openBenchDoc(doc: OrchestrationDocument): OrchestrationWorkbenchDoc {
  const opened = openWorkbenchDoc({
    family: 'orchestration',
    single: {
      omwObjectName: doc.omwObjectName,
      name: doc.name,
      description: doc.description,
      udoType: 'ORCH',
      productCode: doc.productCode,
      lifecycle: doc.lifecycle,
      metaData: doc.rawSnapshot,
      rawEnvelope: {},
    },
  })
  if (opened.family !== 'orchestration') {
    throw new Error('Expected orchestration workbench doc')
  }
  return opened
}

function BenchApp(handle: Handle<BenchAppProps>) {
  let workbench = openBenchDoc(handle.props.initialDoc)
  let doc = viewOrchestrationDraft(workbench)
  let selection: CanvasSelection = { kind: 'none' }
  const onRender = () => requestRender(handle)
  const reset = (): Promise<void> => {
    workbench = openBenchDoc(handle.props.initialDoc)
    doc = viewOrchestrationDraft(workbench)
    selection = { kind: 'none' }
    onRender()
    return new Promise((resolve) => {
      requestAnimationFrame(() => {
        requestAnimationFrame(() => resolve())
      })
    })
  }
  window.__canvasBench = {
    ready: true,
    fixture: '',
    steps: 0,
    reset,
  }
  return () => (
    <div id="bench-stage" style={{ width: `${handle.props.stageWidth}px`, margin: '0 auto' }}>
      <FlowCanvas
        doc={doc}
        analysis={handle.props.analysis}
        selection={selection}
        stepIndex={workbench.stepIndex}
        showEditControls={false}
        captureDocumentTicket={() => ({
          sessionId: 1,
          docLoadId: 1,
          family: 'orchestration',
          omwObjectName: workbench.server.omwObjectName,
          revision: workbench.revision,
          baseFingerprint: workbench.baseFingerprint,
        })}
        dispatch={(command) => {
          if (command.action.kind === 'select') {
            selection = command.action.to
            onRender()
            return
          }
          const result = applyCanvasCommand(workbench, command, { sessionId: 1, docLoadId: 1 })
          if (result.kind !== 'applied') {
            return
          }
          workbench = result.doc
          doc = viewOrchestrationDraft(workbench)
          window.__canvasBenchLastCommitAt = performance.now()
          window.__canvasBenchCommitCount = (window.__canvasBenchCommitCount ?? 0) + 1
          onRender()
        }}
      />
    </div>
  )
}

async function main(): Promise<void> {
  const params = new URLSearchParams(window.location.search)
  const fixtureName = params.get('fixture') ?? 'empty'
  const stageWidth = Number(params.get('stage') ?? '600') === 360 ? 360 : 600
  let metaData: Record<string, unknown>
  let name: string
  if (fixtureName === 'empty') {
    name = 'ORCH_CANVAS_SYNTHETIC_EMPTY'
    metaData = {
      name,
      shortDesc: 'Empty canvas baseline',
      description: 'Empty canvas baseline for retained heap comparison.',
      productCode: '55',
      orchestrationSteps: [],
    }
  } else {
    const response = await fetch(`/fixtures/orchestrator/canvas/${fixtureName}.json`)
    if (!response.ok) {
      throw new Error(`Missing fixture ${fixtureName}: HTTP ${response.status}`)
    }
    const fixture = (await response.json()) as FixtureFile
    metaData = fixture.metaData
    name = typeof metaData['name'] === 'string' ? metaData['name'] : fixture.fixture
  }
  const initialDoc = parseOrchestrationMetadata(metaData, {
    omwObjectName: name,
    name,
    description: typeof metaData['description'] === 'string' ? metaData['description'] : '',
    productCode: '55',
    lifecycle: 'personal',
  })
  const analysis = analyzeOrchestrationGraph(initialDoc, DIAGRAM_ONLY_ANALYSIS_OPTIONS)
  const container = document.getElementById('bench-root')
  if (container === null) {
    throw new Error('Missing #bench-root')
  }
  const root = createRoot(container)
  root.render(<BenchApp initialDoc={initialDoc} analysis={analysis} stageWidth={stageWidth} />)
  root.flush()
  await new Promise<void>((resolve) => {
    requestAnimationFrame(() => {
      requestAnimationFrame(() => resolve())
    })
  })
  const api = window.__canvasBench
  if (api !== undefined) {
    window.__canvasBench = { ...api, fixture: fixtureName, steps: initialDoc.steps.length }
  }
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? (error.stack ?? error.message) : String(error)
  const pre = document.createElement('pre')
  pre.id = 'bench-error'
  pre.textContent = message
  document.body.append(pre)
  console.error(message)
})
