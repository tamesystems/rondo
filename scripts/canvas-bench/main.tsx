import { createRoot, type Handle } from 'remix/component'

import {
  analyzeOrchestrationGraph,
  createStepBaseline,
  foldStepIdentity,
  parseOrchestrationMetadata,
  type CanvasSelection,
  type OrchestrationDocument,
  type OrchestrationGraphAnalysis,
  type StepIndex,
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

function stepIndexFor(doc: OrchestrationDocument): StepIndex {
  return foldStepIdentity(
    createStepBaseline({ namespace: 'canvas-bench', snapshot: doc.rawSnapshot }),
    [],
  ).index
}

function BenchApp(handle: Handle<BenchAppProps>) {
  let doc = handle.props.initialDoc
  let stepIndex = stepIndexFor(doc)
  let selection: CanvasSelection = { kind: 'none' }
  const onRender = () => requestRender(handle)
  const reset = (): Promise<void> => {
    doc = handle.props.initialDoc
    stepIndex = stepIndexFor(doc)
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
        stepIndex={stepIndex}
        showEditControls={false}
        captureDocumentTicket={() => ({
          sessionId: 1,
          docLoadId: 1,
          family: 'orchestration',
          omwObjectName: doc.omwObjectName,
          revision: 0,
        })}
        dispatch={(command) => {
          if (command.action.kind === 'select') {
            selection = command.action.to
            onRender()
          }
        }}
        onCommitReorderedDoc={(nextDoc) => {
          doc = nextDoc
          stepIndex = stepIndexFor(doc)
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
