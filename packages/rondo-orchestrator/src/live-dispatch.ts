import { createFSM } from 'xstate/fsm'
import { errorMessage } from '@tamesystems/rondo-host'
import { createDurableLiveDebugController } from './debugger-scheduler.ts'
import type { OrchestrationDocument } from './graph-ir.ts'
import type {
  GoldenFixtureFile,
  GoldenFixtureResult,
  OrchestratorStudioProps,
  StudioDispatch,
} from './OrchestratorStudio.tsx'
import { foldStepIdentity } from './step-index.ts'
import { createLiveDebugTicketGuard, type SanitizedGoldenFixture } from './test-suites.ts'

export interface LiveDispatchPort extends Pick<
  StudioDispatch,
  'doc' | 'enterpriseOne' | 'ticket' | 'isTicketStillValid'
> {
  readonly st: Pick<
    StudioDispatch['st'],
    | 'doc'
    | 'notice'
    | 'lastLiveRun'
    | 'debugSession'
    | 'debugCurrent'
    | 'debugController'
    | 'debugSnapshot'
  >
}

export function hasNonEmptyRawResponse(raw: unknown): boolean {
  if (typeof raw === 'string') {
    return raw.trim() !== ''
  }
  if (Array.isArray(raw)) {
    return raw.length > 0
  }
  if (typeof raw === 'object') {
    return raw !== null && Object.keys(raw).length > 0
  }
  return raw !== undefined
}

export function downloadGoldenFixtureJson(
  fixture: SanitizedGoldenFixture,
  file: GoldenFixtureFile,
): GoldenFixtureResult {
  downloadJson(file)
  return {
    ok: true,
    detail: `Started the download of ${file.filename} from the recorded ${fixture.environment} response.`,
  }
}

export function downloadJson(file: GoldenFixtureFile): void {
  const url = URL.createObjectURL(
    new Blob([new Uint8Array(file.bytes)], { type: 'application/json' }),
  )
  const link = document.createElement('a')
  try {
    link.href = url
    link.download = file.filename
    document.body.append(link)
    link.click()
  } finally {
    link.remove()
    setTimeout(() => URL.revokeObjectURL(url), 1_000)
  }
}

export function exportGoldenFixture(
  fixture: SanitizedGoldenFixture,
  props: Pick<OrchestratorStudioProps, 'onCaptureGoldenFixture'>,
): GoldenFixtureResult {
  const save = props.onCaptureGoldenFixture ?? downloadGoldenFixtureJson
  try {
    const result = save(fixture, {
      filename: `${fixture.omwObjectName.toLowerCase()}.golden-fixture.json`,
      bytes: new TextEncoder().encode(`${JSON.stringify(fixture, null, 2)}\n`),
    })
    return typeof result === 'boolean' ? { ok: result } : result
  } catch {
    return { ok: false }
  }
}

export function blockLiveRun(
  st: LiveDispatchPort['st'],
  detail = 'The reviewed run changed. Review the deployed orchestration, connection and inputs again.',
): void {
  st.notice = { tone: 'danger', headline: 'Live execution blocked by safety preflight', detail }
}

export async function startLiveDebug(
  dispatch: LiveDispatchPort,
  payload: Readonly<Record<string, unknown>>,
) {
  const { st, doc, enterpriseOne, ticket, isTicketStillValid } = dispatch
  const session = st.debugSession()
  if (!session || st.doc?.family !== 'orchestration' || !isTicketStillValid()) {
    blockLiveRun(st)
    return
  }
  const ticketGuard = createLiveDebugTicketGuard(enterpriseOne, ticket, { isTicketStillValid })
  // A reviewed draft can differ from the deployed definition, including its step order.
  const stepIndex = foldStepIdentity(st.doc.stepIdentity, []).index
  const controller = createDurableLiveDebugController(
    { doc, stepIndex },
    { session, readLiveSession: () => st.debugSession(), ticketGuard },
  )
  for (const key of st.debugController?.getSnapshot().breakpoints ?? []) {
    const next = controller.toggleBreakpoint(key)
    if (next.errorMessage) {
      blockLiveRun(st, next.errorMessage)
      return
    }
  }
  st.debugController = controller
  st.debugCurrent = isTicketStillValid
  st.debugSnapshot = controller.getSnapshot()
  const next = await controller.start(payload).catch((error: unknown) => ({
    ...controller.getSnapshot(),
    status: 'error' as const,
    errorMessage: errorMessage(error),
  }))
  if (st.debugController === controller && isTicketStillValid()) {
    st.debugSnapshot = next
  }
}

export function handleExportGoldenFixture(
  st: LiveDispatchPort['st'],
  original: OrchestrationDocument,
  props: Pick<OrchestratorStudioProps, 'onCaptureGoldenFixture'>,
  onRender: () => void,
): void {
  const liveRun = st.lastLiveRun
  if (
    liveRun === undefined ||
    liveRun.omwObjectName !== original.omwObjectName ||
    liveRun.orchestration !== original.name
  ) {
    st.notice = {
      tone: 'warning',
      headline: 'No recorded live response to export',
      detail:
        'Run a live test first to record real response evidence before exporting a golden fixture.',
    }
    onRender()
    return
  }
  const result = exportGoldenFixture(liveRun, props)
  if (result?.ok === true) {
    st.notice = {
      tone: 'success',
      headline: `Exported sanitized golden fixture for ${original.name}`,
      detail:
        result.detail ??
        `Recorded from the live ${liveRun.environment} response at ${liveRun.capturedAt}.`,
    }
  } else {
    st.notice = {
      tone: 'warning',
      headline: `Could not export golden fixture for ${original.name}`,
      detail: result?.detail ?? 'Check that your browser allows downloads and try exporting again.',
    }
  }
  onRender()
}

export function createDebugLifecycle() {
  const reset = { STOP: { target: 'idle' }, INVALIDATE: { target: 'idle' } } as const
  const active = { ...reset, FAIL: { target: 'error' } } as const
  const progress = {
    ...active,
    PAUSED: { target: 'paused' },
    COMPLETE: { target: 'completed' },
  } as const
  const restart = { ...reset, START: { target: 'starting' } } as const
  return createFSM({
    initial: 'idle',
    states: {
      idle: { on: { START: { target: 'starting' } } },
      starting: { on: progress },
      paused: { on: { ...active, STEP: { target: 'running' }, CONTINUE: { target: 'running' } } },
      running: { on: progress },
      completed: { on: restart },
      error: { on: restart },
    },
  })
}
