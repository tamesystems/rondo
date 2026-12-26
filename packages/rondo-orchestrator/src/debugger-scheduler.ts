import {
  AisAuthError,
  assert,
  assertNever,
  errorMessage,
  OutcomeUnknownError,
  DEFAULT_TIMEOUT_MS,
  parseAisEndpoint,
  sendAisJsonRequest,
  type ParseAisEndpointOptions,
} from '@tamesystems/rondo-host'
import {
  compileStudioDebugStepIntent,
  listUnresolvedStudioClaims,
  resolveStudioDurableJournalStore,
  runStudioDurableIntent,
  studioScopeKey,
  type JournalStore,
  type StudioDebugAction,
} from '@tamesystems/rondo-stacks/core'

import type { OrchestrationDocument } from './graph-ir.ts'
import { validateAndSimulateContract, type DryRunTraceStep } from './impact.ts'
import type { StepIndex, StepKey } from './step-index.ts'
import { STUDIO_AUTH_DEVICE, type StudioReadSession } from './studio-client.ts'
import { isLiveExecutionAllowedEnvironment, type StudioWritePolicy } from './studio-write-client.ts'
import {
  assertDebugEnvironment,
  claimDebugSession,
  type LiveDebugTicketGuard,
} from './test-suites.ts'
import { stepNodeKeyMap } from './workbench-doc.ts'

// Interactive Step Debugger (local simulation + Oracle 9.2.26.2 `/jderest/studio/client/orchestrator`
// live step protocol) and Operational Scheduler Health monitor (`/jderest/v2/scheduler/*`).

export interface DebugDocumentView {
  readonly doc: OrchestrationDocument
  readonly stepIndex: StepIndex
}

export interface DebugVariableGroup {
  readonly label: string
  readonly entries: readonly { readonly name: string; readonly value: unknown }[]
}

export interface DebugSessionSnapshot {
  readonly mode: 'local' | 'live'
  readonly status: 'idle' | 'paused' | 'completed' | 'stopped' | 'error'
  readonly currentStepIndex: number
  readonly currentStepKey?: StepKey | undefined
  readonly currentStepId?: string | undefined
  readonly currentStepName?: string | undefined
  readonly breakpoints: readonly StepKey[]
  readonly variableGroups: readonly DebugVariableGroup[]
  readonly lastStepOutput?: unknown
  readonly watchVariables: Readonly<Record<string, unknown>>
  readonly executedSteps: readonly DryRunTraceStep[]
  readonly errorMessage?: string | undefined
}

export interface OrchestrationDebugController {
  getSnapshot(): DebugSessionSnapshot
  toggleBreakpoint(key: StepKey): DebugSessionSnapshot
  start(
    payload: Readonly<Record<string, unknown>>,
    ruleOverrides?: Readonly<Record<string, boolean>>,
    simulation?: ReturnType<typeof validateAndSimulateContract>,
  ): Promise<DebugSessionSnapshot>
  stepNext(): Promise<DebugSessionSnapshot>
  continueToBreakpoint(): Promise<DebugSessionSnapshot>
  stop(): Promise<DebugSessionSnapshot>
}

/** Deterministic local step-through debugger that never mutates JDE. */
export function createLocalDebugController(
  readView: () => DebugDocumentView,
): OrchestrationDebugController {
  const breakpoints = new Set<StepKey>()
  let plannedTrace: readonly DryRunTraceStep[] = []
  let snap: DebugSessionSnapshot = {
    mode: 'local',
    status: 'idle',
    currentStepIndex: -1,
    breakpoints: [],
    watchVariables: {},
    variableGroups: [],
    executedSteps: [],
  }

  function snapshot(): DebugSessionSnapshot {
    const active = readView().stepIndex.keys.filter((key) => breakpoints.has(key))
    return { ...snap, breakpoints: active }
  }

  function advanceTo(index: number): DebugSessionSnapshot {
    if (index >= plannedTrace.length) {
      snap = {
        ...snap,
        status: 'completed',
        currentStepIndex: plannedTrace.length,
        currentStepKey: undefined,
        currentStepName: undefined,
        executedSteps: plannedTrace,
      }
      return snapshot()
    }
    const step = plannedTrace[index]
    if (!step) {
      return snapshot()
    }
    snap = {
      ...snap,
      status: 'paused',
      currentStepIndex: index,
      currentStepKey: step.stepKey,
      currentStepName: step.stepName,
      watchVariables: { ...snap.watchVariables, ...step.resolvedInputs },
      executedSteps: plannedTrace.slice(0, index + 1),
    }
    return snapshot()
  }

  return {
    getSnapshot: snapshot,

    toggleBreakpoint(key) {
      if (breakpoints.has(key)) {
        breakpoints.delete(key)
      } else if (readView().stepIndex.byKey.has(key)) {
        breakpoints.add(key)
      }
      return snapshot()
    },

    async start(payload, overrides = {}, simulation) {
      const current = readView()
      const keys = stepNodeKeyMap(current.doc, current.stepIndex)
      const sim =
        simulation ??
        validateAndSimulateContract(current.doc, payload, overrides, (step) => keys.get(step))
      plannedTrace = sim.trace
      snap = {
        mode: 'local',
        status: 'idle',
        currentStepIndex: -1,
        breakpoints: [],
        watchVariables: { ...sim.normalizedPayload },
        variableGroups: [],
        executedSteps: [],
      }
      return advanceTo(0)
    },

    async stepNext() {
      return snap.status === 'paused' ? advanceTo(snap.currentStepIndex + 1) : snapshot()
    },

    async continueToBreakpoint() {
      if (snap.status !== 'paused') {
        return snapshot()
      }
      const active = new Set(snapshot().breakpoints)
      for (let i = snap.currentStepIndex + 1; i < plannedTrace.length; i += 1) {
        const candidate = plannedTrace[i]
        if (candidate?.stepKey !== undefined && active.has(candidate.stepKey)) {
          return advanceTo(i)
        }
      }
      return advanceTo(plannedTrace.length)
    },

    async stop() {
      snap = {
        ...snap,
        status: 'stopped',
        currentStepKey: undefined,
        currentStepName: undefined,
      }
      return snapshot()
    },
  }
}

export interface LiveDebugProtocolOptions extends ParseAisEndpointOptions {
  readonly session: StudioReadSession
  readonly readLiveSession?: (() => StudioReadSession | undefined) | undefined
  readonly policy?: StudioWritePolicy | undefined
  readonly timeoutMs?: number | undefined
  readonly fetch?: typeof globalThis.fetch | undefined
}

export interface LiveDebugControllerOptions extends LiveDebugProtocolOptions {
  readonly ticketGuard: LiveDebugTicketGuard
  readonly journalStore?: JournalStore | undefined
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function extractDebugDataVars(
  groups: unknown,
  vars: Record<string, unknown>,
): DebugVariableGroup[] {
  const result: DebugVariableGroup[] = []
  if (!Array.isArray(groups)) {
    return result
  }
  for (const group of groups) {
    if (!isPlainRecord(group)) {
      continue
    }
    for (const [label, items] of Object.entries(group)) {
      if (!Array.isArray(items)) {
        continue
      }
      const entries = []
      for (const item of items) {
        if (isPlainRecord(item) && typeof item['name'] === 'string' && item['name'] !== '') {
          vars[item['name']] = item['value']
          entries.push({ name: item['name'], value: item['value'] })
        }
      }
      if (label.trim() && entries.length > 0) {
        result.push({ label, entries })
      }
    }
  }
  return result
}

function liveRootServerPathKeyMap(
  doc: OrchestrationDocument,
  stepIndex: StepIndex,
): ReadonlyMap<string, StepKey> {
  const rootField = Array.isArray(doc.rawSnapshot['orchestrationSteps'])
    ? 'orchestrationSteps'
    : 'steps'
  const out = new Map<string, StepKey>()
  for (const entry of stepIndex.entries) {
    if (entry.parent !== null) {
      continue
    }
    if (entry.path.length !== 2 || entry.path[0] !== rootField) {
      continue
    }
    out.set(String(entry.rawIndex), entry.key)
  }
  return out
}

function parseLiveDebugTraceSteps(
  reply: Record<string, unknown>,
  fallback: DebugSessionSnapshot['executedSteps'],
  keyByServerPath: ReadonlyMap<string, StepKey>,
): DebugSessionSnapshot['executedSteps'] {
  const traceRaw = typeof reply['jde__debugTrace'] === 'string' ? reply['jde__debugTrace'] : ''
  if (traceRaw === '') {
    return fallback
  }
  const outputs = isPlainRecord(reply['jde__debugLastStepOutput'])
    ? reply['jde__debugLastStepOutput']
    : {}
  return traceRaw.split('|').map((stepPath) => ({
    stepId: stepPath,
    stepKey: keyByServerPath.get(stepPath),
    stepName: stepPath,
    stepType: 'ServiceRequest',
    resolvedInputs: {},
    outputs,
    note: 'Live Studio debugger trace step',
  }))
}

function mergeLiveDebugReply(
  prev: DebugSessionSnapshot,
  reply: Record<string, unknown>,
  nextIndex: number,
  isInitReply: boolean,
  keyByServerPath: ReadonlyMap<string, StepKey>,
): DebugSessionSnapshot {
  const rawNext = reply['jde__debugNextStep']
  const nextStep = typeof rawNext === 'string' && rawNext !== '' ? rawNext : undefined
  const vars: Record<string, unknown> = { ...prev.watchVariables }
  const variableGroups = extractDebugDataVars(reply['jde__debugData'], vars)
  const lastStepOutput = reply['jde__debugLastStepOutput']
  for (const [k, v] of Object.entries(reply)) {
    if (!k.startsWith('jde__debug') && k !== 'jde__stepMap') {
      vars[k] = v
    }
  }
  const executedSteps = parseLiveDebugTraceSteps(reply, prev.executedSteps, keyByServerPath)
  const pausedOnInit = isInitReply && Array.isArray(reply['jde__debugData'])
  const activeStep = nextStep ?? (pausedOnInit ? '0' : undefined)
  return {
    ...prev,
    status: activeStep === undefined ? 'completed' : 'paused',
    currentStepIndex: nextIndex,
    currentStepKey: activeStep === undefined ? undefined : keyByServerPath.get(activeStep),
    currentStepId: activeStep,
    currentStepName: activeStep,
    variableGroups,
    lastStepOutput,
    watchVariables: vars,
    executedSteps,
    errorMessage: undefined,
  }
}

const hasText = (v: unknown): boolean => typeof v === 'string' && v.trim() !== ''
const STEP_KEYS = ['jde__debugId', 'jde__debugNextStep', 'jde__debugTrace'] as const
const STOP_FLAGS = ['jde__debugStopped', 'jde__debugStop', 'stopped'] as const
const STOP_STATUS = ['jde__debugStatus', 'jde__status', 'status'] as const
const DEBUG_ERROR_STATUSES: ReadonlySet<string> = new Set([
  'ERROR',
  'FAIL',
  'FAILED',
  'FAILURE',
  'REJECTED',
])
const DEBUG_STOP_OK_STATUSES: ReadonlySet<string> = new Set([
  'SUCCESS',
  'OK',
  'STOPPED',
  'CANCELLED',
  'CANCELED',
  'TERMINATED',
  'COMPLETED',
  'TRUE',
])

const hasStepAck = (r: Record<string, unknown>): boolean =>
  STEP_KEYS.some((k) => hasText(r[k])) ||
  (typeof r['jde__debugId'] === 'number' && Number.isFinite(r['jde__debugId'])) ||
  Array.isArray(r['jde__debugData']) ||
  (r['jde__debugLastStepOutput'] ?? null) !== null

function hasPositiveStopStatus(reply: Record<string, unknown>): boolean {
  return STOP_STATUS.some((k) => {
    const raw = reply[k]
    return typeof raw === 'string' && DEBUG_STOP_OK_STATUSES.has(raw.trim().toUpperCase())
  })
}

function findDebugDirectError(parsed: Record<string, unknown>): string | undefined {
  for (const field of ['jde__debugError', 'error', 'errorMessage'] as const) {
    const raw = parsed[field]
    if (raw === undefined || raw === null || raw === false || raw === '') {
      continue
    }
    const msg = isPlainRecord(raw) ? raw['message'] : raw
    return typeof msg === 'string' && msg.trim()
      ? msg.trim()
      : 'Studio reported a debug error. Check JD Edwards before continuing.'
  }
  return parsed['success'] === false
    ? 'Studio reported that the live debug step did not succeed. Check JD Edwards before continuing.'
    : undefined
}

function findDebugReplyError(parsed: Record<string, unknown>): string | undefined {
  const direct = findDebugDirectError(parsed)
  if (direct !== undefined) {
    return direct
  }
  for (const key of STOP_STATUS) {
    const raw = parsed[key]
    if (typeof raw === 'string' && DEBUG_ERROR_STATUSES.has(raw.trim().toUpperCase())) {
      return `Studio reported debug status "${raw.trim()}". Check JD Edwards before continuing.`
    }
  }
  for (const listKey of ['errors', 'sysErrors', 'jde__errors', 'warnings', 'jde__warnings']) {
    const raw = parsed[listKey]
    if (Array.isArray(raw) && raw.length > 0) {
      return 'Studio returned debug errors or warnings. Check JD Edwards before continuing.'
    }
  }
  return undefined
}

function hasActionDebugAck(reply: Record<string, unknown>, action: StudioDebugAction): boolean {
  switch (action) {
    case 'start':
    case 'stepNext':
    case 'continueToBreakpoint':
      return hasStepAck(reply)
    case 'stop':
      return (
        hasStepAck(reply) ||
        STOP_FLAGS.some((k) => reply[k] === true) ||
        hasPositiveStopStatus(reply)
      )
    default:
      return assertNever(action)
  }
}

function parseDebugReply(parsed: unknown, action: StudioDebugAction): Record<string, unknown> {
  if (!isPlainRecord(parsed)) {
    throw new Error(
      'Studio returned an unreadable debug reply. Check JD Edwards before continuing.',
    )
  }
  const errorMsg = findDebugReplyError(parsed)
  if (errorMsg !== undefined) {
    throw new Error(errorMsg)
  }
  if (Object.keys(parsed).length === 0 || !hasActionDebugAck(parsed, action)) {
    throw new Error(
      'Studio did not acknowledge the live debug step. Check JD Edwards before continuing.',
    )
  }
  return parsed
}

function assertStudioSession(session: StudioReadSession, options: LiveDebugProtocolOptions): void {
  const current = options.readLiveSession ? options.readLiveSession() : options.session
  if (!current) {
    throw new Error('The Studio connection changed. Review the run again.')
  }
  assertDebugEnvironment(current.environment, options.policy)
  if (
    session.endpoint !== current.endpoint ||
    session.environment !== current.environment ||
    session.username !== current.username ||
    session.token !== current.token ||
    session.role !== current.role ||
    session.deviceName !== current.deviceName
  ) {
    throw new Error('The Studio connection changed. Review the run again.')
  }
}

function debugTransport(
  omwObjectName: string,
  session: StudioReadSession,
  options: LiveDebugProtocolOptions,
  mode: 'protocol' | 'durable',
) {
  const origin = parseAisEndpoint(session.endpoint, options).replace(/\/jderest$/i, '')
  const url = `${origin}/jderest/studio/client/orchestrator/${encodeURIComponent(omwObjectName)}`
  const fetch = options.fetch ?? globalThis.fetch
  return async (
    action: StudioDebugAction,
    body: Record<string, unknown>,
    beforeSend: () => void,
  ) => {
    const parsed = await sendAisJsonRequest({
      url,
      method: 'POST',
      headers: {
        'Accept-Encoding': 'identity',
        'jde-AIS-Auth': session.token,
        'jde-AIS-Auth-Device': session.deviceName?.trim() || STUDIO_AUTH_DEVICE,
        'jde-User-Name': session.username,
      },
      body,
      timeoutMs: options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
      fetch,
      label: `Studio debug (${omwObjectName})`,
      beforeSend,
    })
    try {
      return parseDebugReply(parsed, action)
    } catch (cause) {
      if (mode === 'protocol') {
        throw cause
      }
      throw new OutcomeUnknownError(`${errorMessage(cause)} Check JD Edwards before retrying.`, {
        cause,
      })
    }
  }
}

function snapshotDebugInputs(payload: unknown): Record<string, unknown> {
  const inputs: unknown = JSON.parse(JSON.stringify(payload))
  if (!isPlainRecord(inputs)) {
    throw new Error('Review the live debugging inputs again.')
  }
  return inputs
}

function debugBreakpointPaths(
  keys: readonly StepKey[],
  serverPathByKey: ReadonlyMap<StepKey, string>,
): string {
  return keys
    .map((key) => {
      const serverPath = serverPathByKey.get(key)
      if (serverPath === undefined) {
        throw new Error('Live debugger has no proven server path for this breakpoint.')
      }
      return serverPath
    })
    .join(',')
}

/**
 * Live Oracle 9.2.26.2 Studio debugger client (`/jderest/studio/client/orchestrator/{omwObjectName}`)
 * gated strictly behind DV/Sandbox environment policy because live debugging executes real JDE steps.
 */
export function createLiveStudioDebugController(
  view: DebugDocumentView,
  options: LiveDebugControllerOptions,
): OrchestrationDebugController {
  return liveDebugController(view, options, 'protocol')
}

export function createDurableLiveDebugController(
  view: DebugDocumentView,
  options: LiveDebugControllerOptions,
): OrchestrationDebugController {
  return liveDebugController(view, options, 'durable')
}

async function durableDebugStep(
  omwObjectName: string,
  session: StudioReadSession,
  action: StudioDebugAction,
  detail: string,
  journalStore: JournalStore | undefined,
  send: ReturnType<typeof debugTransport>,
  body: Record<string, unknown>,
  authorize: () => void,
): Promise<Record<string, unknown>> {
  const { endpoint, environment, username } = session
  const store = resolveStudioDurableJournalStore(journalStore)
  const basePrefix = studioScopeKey({
    kind: 'studioDebugStep',
    endpoint,
    environment,
    username,
    targetId: omwObjectName,
  }).slice(0, -1)
  if (store !== undefined && (await listUnresolvedStudioClaims(store, basePrefix)).length > 0) {
    throw new OutcomeUnknownError(
      'An earlier live debug step is still unconfirmed. Check JD Edwards and reconcile before continuing.',
    )
  }
  const intent = compileStudioDebugStepIntent({ omwObjectName, environment, action })
  const result = await runStudioDurableIntent({
    intent,
    scopeKey: studioScopeKey({
      kind: intent.kind,
      endpoint,
      environment,
      username,
      targetId: omwObjectName,
      detail,
    }),
    journalStore: store,
    releaseOnTerminal: true,
    transports: {
      studioDebug: {
        dispatchStep(control) {
          assert(control === action, 'Unexpected Studio debug action.')
          return send(action, body, () => {
            try {
              authorize()
            } catch (cause) {
              throw new AisAuthError('cancelled', errorMessage(cause), {
                dispatch: 'not-sent',
                cause,
              })
            }
          })
        },
      },
    },
  })
  assert(
    result.kind === 'studioDebugStep' && isPlainRecord(result.reply),
    'Expected a Studio debug reply.',
  )
  return result.reply
}

function initialLiveDebugSnapshot(): DebugSessionSnapshot {
  return {
    mode: 'live',
    status: 'idle',
    currentStepIndex: -1,
    breakpoints: [],
    watchVariables: {},
    variableGroups: [],
    executedSteps: [],
  }
}

function liveDebugController(
  view: DebugDocumentView,
  options: LiveDebugControllerOptions,
  mode: 'protocol' | 'durable',
): OrchestrationDebugController {
  const { doc, stepIndex } = view
  const keyByServerPath = liveRootServerPathKeyMap(doc, stepIndex)
  const serverPathByKey = new Map<StepKey, string>()
  for (const [serverPath, key] of keyByServerPath) {
    serverPathByKey.set(key, serverPath)
  }
  const { ticketGuard } = options
  const session = { ...options.session }
  const { omwObjectName, sourceFingerprint } = doc
  const send = debugTransport(omwObjectName, session, options, mode)
  const breakpoints = new Set<StepKey>()
  let debugId: string | number | undefined
  let stepSeq = 0
  let started = false
  let lastPayload: Readonly<Record<string, unknown>> = {}
  let snap: DebugSessionSnapshot = initialLiveDebugSnapshot()

  const activeBreakpoints = () => stepIndex.keys.filter((key) => breakpoints.has(key))

  async function callDebugEndpoint(
    action: StudioDebugAction,
    controls: Record<string, unknown>,
    payload?: Readonly<Record<string, unknown>>,
  ): Promise<Record<string, unknown>> {
    try {
      const init = action === 'start'
      const stop = action === 'stop'
      const inputs = init ? snapshotDebugInputs(payload) : lastPayload
      const authorize = () => {
        if (!stop || mode === 'durable') {
          ticketGuard.assertBeforeStep()
          if (doc.omwObjectName !== omwObjectName || doc.sourceFingerprint !== sourceFingerprint) {
            throw new Error('The deployed definition changed. Review the run again.')
          }
        }
        assertStudioSession(session, options)
        if (init) {
          claimDebugSession(ticketGuard, doc, session, inputs)
          lastPayload = inputs
          started = true
        } else if (!started || (!stop && snap.status !== 'paused')) {
          throw new Error('Start a new live debugging session before continuing.')
        }
      }
      const body = { ...inputs, ...controls, jde__debugId: debugId }
      const detail = `${debugId ?? 'init'}:${(stepSeq += 1)}:${action}`
      const reply =
        mode === 'durable'
          ? await durableDebugStep(
              omwObjectName,
              session,
              action,
              detail,
              options.journalStore,
              send,
              body,
              authorize,
            )
          : await send(action, body, authorize)
      if (mode === 'durable') {
        ticketGuard.assertBeforeStep()
        assertStudioSession(session, options)
      }
      const id = reply['jde__debugId']
      if (typeof id === 'string' || typeof id === 'number') {
        debugId = id
      }
      return reply
    } catch (error) {
      snap = { ...snap, status: 'error', errorMessage: errorMessage(error) }
      throw error
    }
  }

  return {
    getSnapshot: () => snap,

    toggleBreakpoint(key) {
      if (breakpoints.has(key)) {
        breakpoints.delete(key)
        snap = { ...snap, breakpoints: activeBreakpoints(), errorMessage: undefined }
        return snap
      }
      if (!stepIndex.byKey.has(key)) {
        snap = {
          ...snap,
          breakpoints: activeBreakpoints(),
          errorMessage: 'Breakpoint not set: that step is no longer in this document.',
        }
        return snap
      }
      if (!serverPathByKey.has(key)) {
        snap = {
          ...snap,
          breakpoints: activeBreakpoints(),
          errorMessage:
            'Breakpoint not set: live debugging can only stop on root steps; nested step breakpoints are not available yet.',
        }
        return snap
      }
      breakpoints.add(key)
      snap = { ...snap, breakpoints: activeBreakpoints(), errorMessage: undefined }
      return snap
    },

    async start(payload) {
      const reply = await callDebugEndpoint(
        'start',
        {
          jde__debugInit: true,
          jde__debugBreakpoints: debugBreakpointPaths(activeBreakpoints(), serverPathByKey),
          jde__debugInputsShown: true,
        },
        payload,
      )
      snap = mergeLiveDebugReply(snap, reply, 0, true, keyByServerPath)
      return snap
    },

    async stepNext() {
      const reply = await callDebugEndpoint('stepNext', {
        jde__debugStepInto: true,
        jde__debugBreakpoints: debugBreakpointPaths(activeBreakpoints(), serverPathByKey),
      })
      snap = mergeLiveDebugReply(snap, reply, snap.currentStepIndex + 1, false, keyByServerPath)
      return snap
    },

    async continueToBreakpoint() {
      const reply = await callDebugEndpoint('continueToBreakpoint', {
        jde__debugStepInto: false,
        jde__debugBreakpoints: debugBreakpointPaths(activeBreakpoints(), serverPathByKey),
      })
      snap = mergeLiveDebugReply(snap, reply, snap.currentStepIndex + 1, false, keyByServerPath)
      return snap
    },

    async stop() {
      await callDebugEndpoint('stop', { jde__debugStop: true })
      started = false
      snap = {
        ...snap,
        status: 'stopped',
        currentStepKey: undefined,
        currentStepId: undefined,
        currentStepName: undefined,
        errorMessage: undefined,
      }
      return snap
    },
  }
}

export type SchedulerJobStatus = 'running' | 'scheduled' | 'paused' | 'error'

export interface SchedulerJobHealth {
  readonly jobName: string
  readonly orchestrationName: string
  readonly status: SchedulerJobStatus
  readonly intervalLabel: string
  readonly lastRun?: string | undefined
  readonly nextRun?: string | undefined
  readonly lastException?: string | undefined
  readonly p95Ms?: number | undefined
  readonly slaTargetMs?: number | undefined
  readonly autoStart: boolean
}

export interface FailedRunRecord {
  readonly runId: string
  readonly orchestrationName: string
  readonly omwObjectName?: string | undefined
  readonly failedAt: string
  readonly failedStepId?: string | undefined
  readonly failedStepName: string
  readonly errorMessage: string
  readonly durationMs: number
  readonly payload: Readonly<Record<string, unknown>>
}

function normalizeJobStatus(raw: string, hasException: boolean): SchedulerJobStatus {
  const lower = raw.toLowerCase()
  if (lower.includes('run') || lower.includes('exec')) {
    return 'running'
  }
  if (lower.includes('err') || lower.includes('fail') || hasException) {
    return 'error'
  }
  if (lower.includes('pause') || lower.includes('stop')) {
    return 'paused'
  }
  return 'scheduled'
}

function firstStr(item: Record<string, unknown>, keys: readonly string[]): string {
  for (const key of keys) {
    const val = item[key]
    if (typeof val === 'string' && val.trim() !== '') {
      return val.trim()
    }
  }
  return ''
}

function parseSingleSchedulerJob(item: Record<string, unknown>): SchedulerJobHealth | undefined {
  const jobName = firstStr(item, [
    'jobName',
    'name',
    'omwScheduleLongName',
    'omwScheduleObjectName',
    'jobEndpointRequested',
  ])
  if (jobName === '') {
    return undefined
  }
  const excRaw = firstStr(item, ['lastException'])
  const lastException = excRaw === '' ? undefined : excRaw
  const statusRaw = firstStr(item, ['status']) || 'scheduled'
  const cron = firstStr(item, ['scheduleCronString'])
  const intervalMins =
    typeof item['scheduleIntervalMinutes'] === 'number' && item['scheduleIntervalMinutes'] > 0
      ? `Every ${item['scheduleIntervalMinutes']} min`
      : ''
  return {
    jobName,
    orchestrationName:
      firstStr(item, [
        'endpoint',
        'orchestrationName',
        'serviceLongEndpoint',
        'omwServiceObjectName',
      ]) || jobName,
    status: normalizeJobStatus(statusRaw, lastException !== undefined),
    intervalLabel: firstStr(item, ['interval']) || cron || intervalMins || 'Scheduled',
    lastRun: firstStr(item, ['lastRun']) || undefined,
    nextRun: firstStr(item, ['nextRun']) || undefined,
    lastException,
    autoStart: item['autoStart'] === true,
  }
}

export function parseSchedulerJobsResponse(payload: unknown): readonly SchedulerJobHealth[] {
  const rec = isPlainRecord(payload) ? payload : {}
  let rawList: readonly unknown[] = []
  if (Array.isArray(payload)) {
    rawList = payload
  } else if (Array.isArray(rec['scheduledJobs'])) {
    rawList = rec['scheduledJobs']
  } else if (Array.isArray(rec['jobs'])) {
    rawList = rec['jobs']
  } else if (Array.isArray(rec['scheduledServices'])) {
    rawList = rec['scheduledServices']
  }
  const out: SchedulerJobHealth[] = []
  for (const item of rawList) {
    if (!isPlainRecord(item)) {
      continue
    }
    const parsed = parseSingleSchedulerJob(item)
    if (parsed !== undefined) {
      out.push(parsed)
    }
  }
  return out
}

/** Realistic vendor-neutral offline scheduler health snapshot for the Operations tab. */
export function createOfflineSchedulerJobs(): readonly SchedulerJobHealth[] {
  return [
    {
      jobName: 'Nightly restock',
      orchestrationName: 'ORCH_InventoryTransfer',
      status: 'scheduled',
      intervalLabel: 'Nightly',
      lastRun: '2026-12-11 02:00:00',
      nextRun: '2026-12-12 02:00:00',
      p95Ms: 520,
      slaTargetMs: 1000,
      autoStart: true,
    },
    {
      jobName: 'SCH_WorkOrderBackflush',
      orchestrationName: 'ORCH_WorkOrderCompletion',
      status: 'running',
      intervalLabel: 'Every 5 min',
      lastRun: '2026-12-11 17:55:00',
      nextRun: '2026-12-11 18:00:00',
      p95Ms: 310,
      slaTargetMs: 800,
      autoStart: true,
    },
    {
      jobName: 'SCH_CreditExposureRefresh',
      orchestrationName: 'ORCH_CustomerLookup',
      status: 'error',
      intervalLabel: 'Hourly',
      lastRun: '2026-12-11 17:00:00',
      nextRun: '2026-12-11 18:00:00',
      lastException: 'AIS HTTP 500: Record locked in F03012 for AN8 4242',
      p95Ms: 1840,
      slaTargetMs: 1000,
      autoStart: false,
    },
  ]
}

/** A reply that neither confirmed nor rejected the write, such as an empty HTTP 200. */
export function isUnconfirmedOutcome(errorMessage: string): boolean {
  return /no confirmation|not confirm|unconfirmed/i.test(errorMessage)
}

/** Unconfirmed runs first: a write may have landed, so they need checking before any retry. */
export function failedRunsByUrgency(runs: readonly FailedRunRecord[]): readonly FailedRunRecord[] {
  const rank = (run: FailedRunRecord) => (isUnconfirmedOutcome(run.errorMessage) ? 0 : 1)
  return [...runs].sort((a, b) => rank(a) - rank(b))
}

/** Realistic offline failed orchestration runs ready for 1-click "Debug Failed Payload". */
export function createOfflineFailedRuns(): readonly FailedRunRecord[] {
  return [
    {
      runId: 'RUN-20261211-0419',
      orchestrationName: 'ORCH_InventoryTransfer',
      omwObjectName: 'ORCH_260101001',
      failedAt: '2026-12-11 17:42:18',
      failedStepId: 'step_p4113_transfer',
      failedStepName: 'Post the transfer',
      errorMessage: 'JDE Form Error 078F: Quantity exceeds lot availability in location A1-01.',
      durationMs: 642,
      payload: {
        BranchPlant: 'M30',
        ItemNumber: '220',
        FromLocation: 'A1-01',
        ToLocation: 'STAGE-01',
        Quantity: 9999,
        LotNumber: 'LOT-2026-04',
      },
    },
    {
      runId: 'RUN-20261211-0388',
      orchestrationName: 'ORCH_CustomerLookup',
      omwObjectName: 'ORCH_260101003',
      failedAt: '2026-12-11 17:00:04',
      failedStepId: 'step_ab_read',
      failedStepName: 'Query F0101 Address Book',
      errorMessage: 'AIS HTTP 500: Record locked in F03012 for AN8 4242.',
      durationMs: 1840,
      payload: {
        AddressNumber: '4242',
      },
    },
    {
      runId: 'RUN-20261211-0342',
      orchestrationName: 'ORCH_WorkOrderCompletion',
      omwObjectName: 'ORCH_260101002',
      failedAt: '2026-12-11 16:31:52',
      failedStepId: 'step_complete_wo',
      failedStepName: 'Complete the work order',
      errorMessage: 'AIS HTTP 200 with no confirmation: P31114 returned an empty form reply.',
      durationMs: 2310,
      payload: {
        WorkOrderNumber: '100452',
        BranchPlant: 'M30',
        QuantityCompleted: 24,
      },
    },
  ]
}

/** Pure immutable toggle between `paused` and `scheduled` states for a Scheduler job. */
export function toggleSchedulerJobStatus(
  jobs: readonly SchedulerJobHealth[],
  jobName: string,
): readonly SchedulerJobHealth[] {
  return jobs.map((job) => {
    if (job.jobName !== jobName) {
      return job
    }
    return {
      ...job,
      status: job.status === 'paused' ? 'scheduled' : 'paused',
    }
  })
}

const SCHEDULER_UNCONFIRMED =
  'JD Edwards did not confirm the schedule change. Check the job status before trying again.'

function assertNoSchedulerFailure(reply: Record<string, unknown>, statuses: readonly string[]) {
  const errors = reply.errors
  if (
    reply.error ||
    reply.errorMessage ||
    reply.jde__error ||
    (Array.isArray(errors) ? errors.length > 0 : errors) ||
    reply.success === false ||
    statuses.some((value) => ['ERROR', 'FAILURE', 'FAILED'].includes(value))
  ) {
    throw new Error('JD Edwards reported an error for the schedule change. Check the job status.')
  }
}

const schedulerAcks = {
  pause: { flag: 'stopped', opposite: 'started', states: ['STOPPED', 'PAUSED'] },
  resume: { flag: 'started', opposite: 'stopped', states: ['STARTED', 'SCHEDULED'] },
}

function checkSchedulerAck(
  reply: Record<string, unknown>,
  jobName: string,
  action: 'pause' | 'resume',
): boolean {
  const statuses = ['status', 'jde__status']
    .filter((key) => Object.hasOwn(reply, key))
    .map((key) => firstStr(reply, [key]).toUpperCase())
  assertNoSchedulerFailure(reply, statuses)
  const { flag, opposite, states } = schedulerAcks[action]
  if (
    (reply.jobName !== undefined && reply.jobName !== jobName) ||
    reply[flag] === false ||
    reply[opposite] === true ||
    statuses.some((value) => !['SUCCESS', 'OK', ...states].includes(value))
  ) {
    throw new OutcomeUnknownError(SCHEDULER_UNCONFIRMED)
  }
  return statuses.length > 0 || reply.success === true || reply[flag] === true
}

async function verifySchedulerReply(res: Response, jobName: string, action: 'pause' | 'resume') {
  let reply: unknown
  try {
    reply = await res.json()
  } catch (cause) {
    throw new OutcomeUnknownError(SCHEDULER_UNCONFIRMED, { cause })
  }
  if (!isPlainRecord(reply)) {
    throw new OutcomeUnknownError(SCHEDULER_UNCONFIRMED)
  }
  const acknowledged = checkSchedulerAck(reply, jobName, action)
  if (reply.job !== undefined) {
    if (
      isPlainRecord(reply.job) &&
      reply.job.jobName === jobName &&
      checkSchedulerAck(reply.job, jobName, action)
    ) {
      return
    }
  } else if (acknowledged) {
    return
  }
  throw new OutcomeUnknownError(SCHEDULER_UNCONFIRMED)
}

/** Sends a live pause (`stopJob`) or resume (`startJob`) command to AIS Scheduler v2. */
export async function postSchedulerJobAction(
  options: LiveDebugProtocolOptions,
  jobName: string,
  action: 'pause' | 'resume',
): Promise<void> {
  const { environment } = options.session
  if (!isLiveExecutionAllowedEnvironment(environment, options.policy)) {
    throw new Error(`Schedule changes are blocked in protected environment ${environment}.`)
  }
  const origin = parseAisEndpoint(options.session.endpoint, options).replace(/\/jderest$/i, '')
  const fetchFn = options.fetch ?? globalThis.fetch
  const endpoint = action === 'pause' ? 'stopJob' : 'startJob'
  const res = await fetchFn(`${origin}/jderest/v2/scheduler/${endpoint}`, {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify({
      token: options.session.token,
      deviceName: options.session.deviceName?.trim() || STUDIO_AUTH_DEVICE,
      jobName,
    }),
  })
  if (!res.ok) {
    throw new Error(`Scheduler ${endpoint} failed with HTTP ${res.status}.`)
  }
  await verifySchedulerReply(res, jobName, action)
}

/** Reads public AIS Scheduler job health (`/jderest/v2/scheduler/list`, verified on 9.2.26.2). */
export async function fetchSchedulerJobHealth(
  options: LiveDebugProtocolOptions,
): Promise<readonly SchedulerJobHealth[]> {
  const origin = parseAisEndpoint(options.session.endpoint, options).replace(/\/jderest$/i, '')
  const fetchFn = options.fetch ?? globalThis.fetch
  const res = await fetchFn(`${origin}/jderest/v2/scheduler/list`, {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Accept-Encoding': 'identity',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      token: options.session.token,
      deviceName: options.session.deviceName?.trim() || STUDIO_AUTH_DEVICE,
    }),
  })
  if (!res.ok) {
    throw new Error(`Scheduler list failed with HTTP ${res.status}.`)
  }
  return parseSchedulerJobsResponse(await res.json())
}
