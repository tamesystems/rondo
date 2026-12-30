import { createFSM } from 'xstate/fsm'
import { errorMessage, type EnterpriseOne } from '@tamesystems/rondo-host'
import {
  listUnresolvedStudioClaims,
  reconcileStudioDurableClaim,
  resolveStudioDurableJournalStore,
  type JdeOutcomeStatus,
  type JournalStore,
} from '@tamesystems/rondo-stacks/core'
import type { Tone } from '@tamesystems/rondo-ui'
import { createDurableLiveDebugController } from './debugger-scheduler.ts'
import type { OrchestrationDocument } from './graph-ir.ts'
import type {
  GoldenFixtureFile,
  GoldenFixtureResult,
  LIVE_HOST,
  OrchestratorStudioProps,
  StudioDispatch,
} from './OrchestratorStudio.tsx'
import * as runs from './run-record.ts'
import { foldStepIdentity } from './step-index.ts'
import type { StudioReadClient } from './studio-client.ts'
import {
  admitLiveExecution,
  buildSanitizedGoldenFixture,
  createLiveDebugTicketGuard,
  executeLiveOrchestration,
  executionOrigin,
  runOrchestrationTestSuite,
  studioLiveOrchestrationScopeKey,
  studioLiveOrchestrationScopePrefix,
  type LiveExecutionAdmission,
  type LiveExecutionRequest,
  type OrchestrationTestCase,
  type SanitizedGoldenFixture,
} from './test-suites.ts'
import { isWorkbenchEditTicketCurrent, type WorkbenchAsyncTicket } from './workbench-doc.ts'

export interface UnconfirmedLiveOutcomeRecord {
  readonly scopeKey: string
  readonly headline: string
  readonly detail: string
}

export interface LiveDispatchPort extends Pick<
  StudioDispatch,
  'doc' | 'enterpriseOne' | 'ticket' | 'isTicketStillValid' | 'isDocumentCurrent' | 'run'
> {
  readonly journalStore?: JournalStore | undefined
  readonly st: Pick<
    StudioDispatch['st'],
    | 'doc'
    | 'notice'
    | 'lastLiveRun'
    | 'debugSession'
    | 'debugCurrent'
    | 'debugController'
    | 'debugSnapshot'
    | 'liveConnection'
    | 'liveResult'
    | 'testSuiteRun'
    | 'unconfirmedLiveOutcomes'
  >
}

type PendingLiveAction = NonNullable<StudioDispatch['st']['pendingLiveAction']>
export type LiveActionHost = typeof LIVE_HOST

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
  policy?: LiveExecutionRequest['policy'],
) {
  const { st, doc, enterpriseOne, ticket, isTicketStillValid } = dispatch
  const session = st.debugSession()
  if (!session || st.doc?.family !== 'orchestration' || !isTicketStillValid()) {
    blockLiveRun(st)
    return
  }
  const ticketGuard = createLiveDebugTicketGuard(enterpriseOne, ticket, {
    isTicketStillValid,
    policy,
  })
  // A reviewed draft can differ from the deployed definition, including its step order.
  const stepIndex = foldStepIdentity(st.doc.stepIdentity, []).index
  const controller = createDurableLiveDebugController(
    { doc, stepIndex },
    { session, readLiveSession: () => st.debugSession(), ticketGuard, policy },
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

function outcomeTone(status: JdeOutcomeStatus): Tone {
  switch (status) {
    case 'success':
      return 'success'
    case 'unknown':
      return 'warning'
    case 'failure':
      return 'danger'
  }
}

const UNCONFIRMED_DETAIL = 'Check the result in EnterpriseOne and reconcile before running again.'

type StudioClaimRecord = Awaited<ReturnType<typeof listUnresolvedStudioClaims>>[number]

function claimPayloadName(payload: unknown): string | undefined {
  if (payload === null || typeof payload !== 'object') {
    return undefined
  }
  const rec = payload as Readonly<Record<string, unknown>>
  for (const key of ['orchestration', 'label', 'bindingKey', 'specId'] as const) {
    const value = rec[key]
    if (typeof value === 'string' && value.trim() !== '') {
      return value.trim()
    }
  }
  return undefined
}

function claimOrchestrationName(record: StudioClaimRecord, scopePrefix: string): string {
  const fromPayload = claimPayloadName(record.payload)
  if (fromPayload !== undefined) {
    return fromPayload
  }
  if (record.scopeKey.startsWith(scopePrefix) && record.scopeKey.endsWith(']')) {
    const rawTarget = record.scopeKey.slice(scopePrefix.length, -1).trim()
    if (rawTarget.startsWith('"') && rawTarget.endsWith('"') && rawTarget.length > 2) {
      return rawTarget.slice(1, -1)
    }
  }
  return 'this orchestration'
}

function resolveHydrationOrigin(e1: EnterpriseOne | undefined, endpoint: string): string {
  const fromE1 = e1 === undefined ? '' : executionOrigin(e1.targetIdentity)
  return fromE1 || executionOrigin(endpoint, globalThis.location?.origin)
}

function resolveHydrationScopePrefix(
  e1: EnterpriseOne | undefined,
  client: Pick<StudioReadClient, 'mode' | 'endpoint' | 'environment' | 'username'>,
): string | undefined {
  if (e1 === undefined && client.mode !== 'live') {
    return undefined
  }
  const hostOrigin = resolveHydrationOrigin(e1, client.endpoint)
  const environment = (e1?.user.environment ?? client.environment).trim()
  const userId = (e1?.user.userId ?? client.username).trim()
  if ([hostOrigin, environment, userId].some((part) => part === '')) {
    return undefined
  }
  return studioLiveOrchestrationScopePrefix({ hostOrigin, environment, userId })
}

function applyHydratedClaims(
  ledger: Map<string, UnconfirmedLiveOutcomeRecord>,
  unresolved: readonly StudioClaimRecord[],
  scopePrefix: string,
): boolean {
  let changed = false
  for (const record of unresolved) {
    if (!ledger.has(record.scopeKey)) {
      const name = claimOrchestrationName(record, scopePrefix)
      ledger.set(record.scopeKey, {
        scopeKey: record.scopeKey,
        headline: `EnterpriseOne did not confirm the live run of ${name}`,
        detail: record.quarantineReason?.trim() || record.message?.trim() || UNCONFIRMED_DETAIL,
      })
      changed = true
    }
  }
  return changed
}

export async function hydrateUnconfirmedLiveOutcomes(
  st: Pick<
    StudioDispatch['st'],
    'unconfirmedLiveOutcomes' | 'notice' | 'isAlive' | 'sessionId' | 'liveConnection'
  >,
  client: Pick<StudioReadClient, 'mode' | 'endpoint' | 'environment' | 'username'>,
  sessionId: number,
  onRender: () => void,
  journalStore?: JournalStore,
): Promise<void> {
  const e1 = st.liveConnection()
  const scopePrefix = resolveHydrationScopePrefix(e1, client)
  const store = scopePrefix ? resolveStudioDurableJournalStore(journalStore) : undefined
  if (!scopePrefix || store === undefined) {
    return
  }
  const isCurrent = () => st.isAlive() && st.sessionId === sessionId && st.liveConnection() === e1
  try {
    const unresolved = await listUnresolvedStudioClaims(store, scopePrefix)
    if (isCurrent() && applyHydratedClaims(st.unconfirmedLiveOutcomes, unresolved, scopePrefix)) {
      onRender()
    }
  } catch (err: unknown) {
    if (isCurrent()) {
      st.notice ??= {
        tone: 'warning',
        headline: 'Could not check unconfirmed live runs',
        detail: errorMessage(err),
      }
      onRender()
    }
  }
}

function recordUnconfirmed(
  { st, ticket }: Pick<LiveDispatchPort, 'st' | 'ticket'>,
  scopeKey: string,
  detail = UNCONFIRMED_DETAIL,
): void {
  st.unconfirmedLiveOutcomes?.set(scopeKey, {
    scopeKey,
    headline: `EnterpriseOne did not confirm the live run of ${ticket.invokeName}`,
    detail: detail || UNCONFIRMED_DETAIL,
  })
}

function unconfirmedBlockReason(
  st: Pick<LiveDispatchPort['st'], 'unconfirmedLiveOutcomes'>,
  e1: EnterpriseOne,
  req: LiveExecutionRequest,
): string | undefined {
  const key = req.target && studioLiveOrchestrationScopeKey(e1, req.target, req.doc.omwObjectName)
  const entry = key ? st.unconfirmedLiveOutcomes?.get(key) : undefined
  return entry && `${entry.headline}. ${UNCONFIRMED_DETAIL}`
}

export async function reconcileUnconfirmedLiveOutcome(
  st: Pick<StudioDispatch['st'], 'unconfirmedLiveOutcomes' | 'notice' | 'isAlive'>,
  scopeKey: string,
  onRender: () => void,
): Promise<void> {
  const store = resolveStudioDurableJournalStore()
  if (store !== undefined) {
    await reconcileStudioDurableClaim({
      store,
      scopeKey,
      verdict: 'absent',
      message: 'Reconciled in Studio.',
    })
  }
  st.unconfirmedLiveOutcomes.delete(scopeKey)
  st.notice = undefined
  if (st.isAlive()) {
    onRender()
  }
}

export async function runLiveOrchestrationCall(
  dispatch: LiveDispatchPort,
  payload: Readonly<Record<string, unknown>>,
): Promise<void> {
  const { st, isDocumentCurrent, enterpriseOne, ticket, isTicketStillValid } = dispatch
  const scopeKey = studioLiveOrchestrationScopeKey(
    enterpriseOne,
    ticket,
    dispatch.doc.omwObjectName,
  )
  const result = await executeLiveOrchestration(enterpriseOne, ticket, payload, {
    isTicketStillValid,
    journalStore: dispatch.journalStore,
  }).catch((error: unknown) => {
    recordUnconfirmed(dispatch, scopeKey)
    throw error
  })
  if (result.status === 'blocked') {
    if (result.unconfirmedScopeKey !== undefined) {
      recordUnconfirmed(dispatch, result.unconfirmedScopeKey, result.reason)
    }
    if (isDocumentCurrent() && st.liveConnection() === enterpriseOne) {
      blockLiveRun(st, result.reason)
    }
    return
  }
  const { outcome } = result
  if (outcome.status === 'unknown') {
    recordUnconfirmed(dispatch, scopeKey, outcome.message)
  }
  if (!isDocumentCurrent() || st.liveConnection() !== enterpriseOne) {
    return
  }
  if (hasNonEmptyRawResponse(result.response)) {
    st.lastLiveRun = buildSanitizedGoldenFixture({
      doc: dispatch.doc,
      environment: ticket.environment,
      payload,
      rawResponse: result.response,
      riskAssessment: ticket.riskAssessment,
    })
  }
  st.liveResult = {
    tone: outcomeTone(outcome.status),
    summary: `AIS returned ${outcome.status.toUpperCase()} for ${ticket.invokeName}`,
    detail: outcome.message || outcome.rawBody.slice(0, 280),
  }
}

export async function runConfirmedLiveSuite(
  dispatch: LiveDispatchPort,
  cases: readonly OrchestrationTestCase[],
): Promise<void> {
  const { st, doc, isDocumentCurrent, enterpriseOne, ticket, isTicketStillValid } = dispatch
  const scopeKey = studioLiveOrchestrationScopeKey(enterpriseOne, ticket, doc.omwObjectName)
  const report = await runOrchestrationTestSuite({
    mode: 'live',
    doc,
    cases,
    enterpriseOne,
    ticket,
    isTicketStillValid,
    journalStore: dispatch.journalStore,
  })
  if (report.unconfirmedScopeKey !== undefined) {
    recordUnconfirmed(dispatch, report.unconfirmedScopeKey, report.blockReason)
  } else if (report.haltedOnUncertainOutcome) {
    recordUnconfirmed(dispatch, scopeKey)
  }
  if (!isDocumentCurrent() || st.liveConnection() !== enterpriseOne) {
    return
  }
  st.testSuiteRun = { results: report.results, run: dispatch.run }
  const recorded = report.results.findLast(
    (r) => !r.skipped && !r.blocked && hasNonEmptyRawResponse(r.rawResponse),
  )
  const matchedCase = cases.find((tc) => tc.id === recorded?.caseId)
  if (recorded && matchedCase) {
    st.lastLiveRun = buildSanitizedGoldenFixture({
      doc,
      environment: ticket.environment,
      payload: matchedCase.payload,
      rawResponse: recorded.rawResponse,
      riskAssessment: ticket.riskAssessment,
    })
  }
  if (report.blocked) {
    blockLiveRun(st, report.blockReason)
  } else if (report.haltedOnUncertainOutcome) {
    st.notice = {
      tone: 'warning',
      headline: `EnterpriseOne did not confirm the last run of ${ticket.invokeName}`,
      detail: 'Check the result in EnterpriseOne before running any remaining cases.',
    }
  }
}

export function buildLiveTicketValidator(options: {
  readonly st: Pick<StudioDispatch['st'], 'liveConnection'>
  readonly isDocumentCurrent: () => boolean
  readonly readCurrentRequest: () => LiveExecutionRequest | undefined
  readonly request: LiveExecutionRequest
  readonly enterpriseOne: EnterpriseOne
  readonly admission: Exclude<LiveExecutionAdmission, { status: 'blocked' }>
}): () => boolean {
  const { st, isDocumentCurrent, readCurrentRequest, request, enterpriseOne, admission } = options
  return () => {
    const current = readCurrentRequest()
    return (
      isDocumentCurrent() &&
      current !== undefined &&
      current.doc.omwObjectName === request.doc.omwObjectName &&
      current.doc.sourceFingerprint === request.doc.sourceFingerprint &&
      st.liveConnection() === enterpriseOne &&
      admission.matches(enterpriseOne, current)
    )
  }
}

export async function dispatchAdmittedLiveRequest(
  dispatch: LiveDispatchPort,
  request: LiveExecutionRequest,
  action: 'single' | 'suite' | 'debug',
): Promise<void> {
  dispatch.st.lastLiveRun = undefined
  if ('cases' in request) {
    await runConfirmedLiveSuite(dispatch, request.cases)
  } else if (action === 'debug') {
    await startLiveDebug(dispatch, request.payload, request.policy)
  } else {
    await runLiveOrchestrationCall(dispatch, request.payload)
  }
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

async function evaluateLiveAdmission(options: {
  readonly host: LiveActionHost
  readonly st: StudioDispatch['st']
  readonly action: PendingLiveAction['action']
  readonly docTicket: WorkbenchAsyncTicket
  readonly run: runs.RunRecordStamp
  readonly request: LiveExecutionRequest
  readonly enterpriseOne: EnterpriseOne
  readonly pending?: PendingLiveAction | undefined
}): Promise<void> {
  const { host, st, action, docTicket, run, request, enterpriseOne, pending } = options
  const confirmedByOperator = pending !== undefined
  const session = st.debugSession()
  const token = session?.token
  const admission = await admitLiveExecution({ enterpriseOne }, request)
  if (!host.isDocumentTicketCurrent(st, docTicket)) {
    return
  }
  if (admission.status === 'blocked') {
    blockLiveRun(st, admission.reasons.join(' '))
    return
  }
  const isDocumentCurrent = () => host.isDocumentTicketCurrent(st, docTicket)
  const reviewed = buildLiveTicketValidator({
    st,
    isDocumentCurrent,
    readCurrentRequest: () => host.currentLiveRequest(st, action, confirmedByOperator),
    request,
    enterpriseOne,
    admission,
  })
  let current = true
  const isTicketStillValid = () => {
    current =
      current &&
      reviewed() &&
      (action !== 'debug' ||
        (st.debugMode === 'live' &&
          session !== undefined &&
          session === st.debugSession() &&
          session.token === token &&
          Boolean(token?.trim()) &&
          isWorkbenchEditTicketCurrent(st.doc, docTicket, st)))
    return current
  }
  if (
    !isTicketStillValid() ||
    (pending && (!pending.isCurrent() || !pending.review.matches(enterpriseOne, request)))
  ) {
    blockLiveRun(st)
    return
  }
  if (admission.status !== 'admitted') {
    if (confirmedByOperator) {
      blockLiveRun(st)
      return
    }
    st.pendingLiveAction = { action, review: admission, isCurrent: isTicketStillValid }
    host.dispatchChrome(st, { type: 'OPEN_LIVE_RUN_CONFIRM' })
    return
  }
  await dispatchAdmittedLiveRequest(
    {
      st,
      doc: request.doc,
      isDocumentCurrent,
      run,
      enterpriseOne,
      ticket: admission.ticket,
      isTicketStillValid,
    },
    request,
    action,
  )
}

export async function executeConfirmedLiveAction(
  host: LiveActionHost,
  st: StudioDispatch['st'],
  action: PendingLiveAction['action'],
  onRender: () => void,
  pending?: PendingLiveAction,
): Promise<void> {
  if (st.liveBusy) {
    return
  }
  const enterpriseOne = st.liveConnection()
  const confirmedByOperator = pending !== undefined
  const docTicket = host.captureDocumentTicket(st)
  const doc = st.doc
  const request = host.currentLiveRequest(st, action, confirmedByOperator)
  if (!enterpriseOne || !request || doc?.family !== 'orchestration') {
    blockLiveRun(st)
    onRender()
    return
  }
  const blockedReason = unconfirmedBlockReason(st, enterpriseOne, request)
  if (blockedReason !== undefined) {
    blockLiveRun(st, blockedReason)
    onRender()
    return
  }
  const run = runs.stampRun(doc, docTicket, st.testCases)
  st.liveBusy = true
  st.liveResult = undefined
  st.notice = undefined
  onRender()
  try {
    await evaluateLiveAdmission({
      host,
      st,
      action,
      docTicket,
      run,
      request,
      enterpriseOne,
      pending,
    })
  } catch (error) {
    if (host.isDocumentTicketCurrent(st, docTicket)) {
      if (action === 'debug') {
        blockLiveRun(st, errorMessage(error))
        return
      }
      st.notice = {
        tone: 'danger',
        headline: 'Live run unconfirmed',
        detail: 'Check the result in EnterpriseOne before trying again.',
      }
    }
  } finally {
    if (host.isDocumentTicketCurrent(st, docTicket)) {
      st.liveBusy = false
    }
    if (st.isAlive()) {
      onRender()
    }
  }
}

export function requestLiveExecution(
  host: LiveActionHost,
  st: StudioDispatch['st'],
  action: PendingLiveAction['action'],
  onRender: () => void,
): void {
  if (st.pendingLiveAction) {
    return
  }
  if (action === 'single') {
    const parsed = host.parseJsonPayloadObject(st.payloadText)
    st.payloadParseError = parsed.ok ? undefined : parsed.error
    if (!parsed.ok) {
      onRender()
      return
    }
  }
  void executeConfirmedLiveAction(host, st, action, onRender)
}
