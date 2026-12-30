import { JdeConfigurationError } from '@tamesystems/jde-wire'
import {
  assertNever,
  validateE1AppLaunch,
  validateE1UbeLaunch,
  validateFastPathCommand,
  type E1AppLaunchRequest,
  type EnterpriseOne,
  type UbeJobStatusResult,
  type UbeSubmitRequest,
  type UbeSubmitResult,
} from '@tamesystems/rondo-host'

import { getBlockChildLists } from './block-descriptors.ts'
import { toRowRecords } from './block-viewmodels.ts'
import {
  formatWriteBlockedMessage,
  isWriteBlockedEffectMode,
  requireStackEffectMode,
} from './bulk-recovery.ts'
import { applyCollectionAction } from './collections.ts'
import { compareRows, extractRowsForCompare, isTruncatedJdeReply } from './compare.ts'
import { compileTagWriteIntent, executeIntent } from './durable-write-capability.ts'
import { isShellActionBlockedByRealm } from './effect-realm.ts'
import {
  evaluateExpr,
  evaluatePredicate,
  evaluateText,
  formatDisplayValue,
  readPath,
  type EvalContext,
} from './eval.ts'
import type { SessionExecutionEnvelope } from './execution-envelope.ts'
import { dispatchGuardedJdeWrite } from './guarded-write.ts'
import {
  classifyTagWriteResult,
  type StackTagBridge,
  type TagWriteResult,
} from './ignition-tags.ts'
import { invokeQuery } from './invoke-binding.ts'
import { tagWriteScopeKey } from './mutation-checkpoint-journal.ts'
import { evaluateScanMatch } from './scan-match.ts'
import type { SessionControllerHost, SessionWorkTicket } from './session-controller-host.ts'
import * as gate from './session-dispatch-gate.ts'
import {
  clearStaleSelectionsForStateKey,
  resolveInputs,
  summarizeInputs,
  validateCardFormsForGuard,
  type OpenAppAction,
} from './session-helpers.ts'
import { runSessionPrintLabel } from './session-print.ts'
import {
  buildBlockedShellHostFeedback,
  buildJasCollaborateNotices,
  buildOpenE1UbeNotices,
  buildOpenFastPathNotices,
  type ActivePdfPreview,
  type ExecutionNotice,
  type SessionEpochTicket,
} from './session-types.ts'
import * as ube from './session-ube.ts'
import type {
  OrchestrationBinding,
  QueryBinding,
  StackAction,
  StackBlock,
  StackSpec,
} from './spec.ts'

export type ShellHostAction = Extract<
  StackAction,
  {
    type:
      | 'openE1App'
      | 'openE1Ube'
      | 'openFastPath'
      | 'openMessageCenter'
      | 'sendE1Email'
      | 'sendE1MeetingInvite'
  }
>

export type UiStateAction = Extract<
  StackAction,
  { type: 'setState' | 'collection' | 'resetState' | 'navigate' | 'closeDrawer' }
>

export type FlowControlAction = Extract<
  StackAction,
  { type: 'scanMatch' | 'assert' | 'confirm' | 'feedback' | 'focusField' | 'if' }
>

export interface SessionShellActionsPort {
  readonly host: SessionControllerHost
  readonly tableBaselines: Map<string, readonly unknown[]>
  readonly editedTableRows: Map<string, Set<number>>
  readonly scopedQueryStateKeys: Set<string>
  readonly unfinishedUbeJobs: Map<string, UbeSubmitResult>
  readonly captureEpochTicket: () => SessionEpochTicket
  readonly buildActiveEnvelope: () => SessionExecutionEnvelope | undefined
  readonly awaitRecoveryBarrier: () => Promise<void>
  readonly getTagBridge: () => StackTagBridge | undefined
  readonly capturePreparedEnvelope: <T>(
    bindingKey: string,
    payload: T,
    confirmToken?: string,
  ) => gate.PreparedActionEnvelope<T> | undefined
  readonly isPreparedFresh: (prepared: gate.PreparedActionEnvelope<unknown>) => boolean
  readonly runUbeReport: (request: UbeSubmitRequest) => Promise<UbeSubmitResult | undefined>
  readonly getActiveUbeRun: () => ube.ActiveUbeRun | undefined
  readonly setActiveUbeRun: (run: ube.ActiveUbeRun | undefined) => void
  readonly setActivePdfPreview: (preview: ActivePdfPreview | undefined) => void
  readonly getLastScannedValue: () => string | undefined
  readonly getCurrentCardId: () => string
  readonly getDrawerCardId: () => string | undefined
  readonly getActiveTabs: () => Record<string, string>
  readonly setActiveTabs: (tabs: Record<string, string>) => void
  readonly emitFeedback: (
    tone: 'success' | 'error' | 'warning',
    message?: string,
    speak?: string,
  ) => void
  readonly requestFocus: (fieldId?: string, stateKey?: string) => void
  readonly setState: (key: string, value: unknown) => void
  readonly bumpStateRevision: () => void
  readonly markDirty: () => void
  readonly scheduleDraftPersist: (changedKey?: string) => void
  readonly evaluateReactiveResources: () => void
  readonly canNavigateTo: (cardId: string) => {
    readonly allowed: boolean
    readonly reason?: string | undefined
  }
  readonly setValidationErrors: (fieldErrors: Record<string, string>, formErrors: string[]) => void
  readonly openDrawerCard: (spec: StackSpec, cardId: string) => void
  readonly navigateToMainCard: (spec: StackSpec, cardId: string) => void
  readonly resetSessionState: (spec: StackSpec) => void
  readonly closeDrawer: () => void
}

function failNotice(port: SessionShellActionsPort, headline: string, guidance: string): false {
  port.host.setNotice({ status: 'failure', headline, guidance })
  port.host.notify()
  return false
}

function buildAppLaunchRequest(
  action: OpenAppAction,
  params: Readonly<Record<string, string>>,
): E1AppLaunchRequest {
  return {
    appId: action.appId,
    formId: action.formId,
    ...(action.version ? { version: action.version } : {}),
    ...(Object.keys(params).length > 0 ? { params } : {}),
    ...(action.mode === undefined ? {} : { mode: action.mode }),
    ...(action.queryId ? { queryId: action.queryId } : {}),
    ...(action.personalFormId ? { personalFormId: action.personalFormId } : {}),
    ...(action.adhocQueryJSON === undefined ? {} : { adhocQueryJSON: action.adhocQueryJSON }),
    ...(action.watchlistId ? { watchlistId: action.watchlistId } : {}),
  }
}

function finishShellLaunch(
  port: SessionShellActionsPort,
  launched: boolean,
  ok: readonly [string, string],
  fallback: readonly [string, string],
): boolean {
  const [headline, guidance] = launched ? ok : fallback
  port.host.setNotice({ status: launched ? 'success' : 'unknown', headline, guidance })
  port.host.notify()
  return launched
}

function blockShellHostIfRestricted(
  port: SessionShellActionsPort,
  label: string,
  hasHost: boolean,
): boolean {
  const e1 = port.host.getEnterpriseOne()
  const effectMode = requireStackEffectMode(port.host.env)
  const restricted = isWriteBlockedEffectMode(effectMode, false)
  if (!isShellActionBlockedByRealm(restricted, hasHost, e1, label)) {
    return false
  }
  const guidance = formatWriteBlockedMessage(
    effectMode,
    label,
    port.host.env.durabilityPolicyMessage,
  )
  const feedback = buildBlockedShellHostFeedback(effectMode, label, guidance)
  port.host.recordActivity(feedback.activity)
  port.host.setNotice(feedback.notice)
  port.host.notify()
  return true
}

async function preflightOpenE1Ube(port: SessionShellActionsPort, ubeId: string): Promise<boolean> {
  const epochTicket = port.captureEpochTicket()
  await port.awaitRecoveryBarrier()
  if (port.host.isDisposed() || !epochTicket.isCurrent()) {
    return false
  }
  return port.host.preflightMutationGate({
    label: `openE1Ube (${ubeId})`,
    orchestration: `shell:openE1Ube (${ubeId})`,
    mode: 'app',
  })
}

async function runOpenE1Ube(
  port: SessionShellActionsPort,
  action: Extract<StackAction, { type: 'openE1Ube' }>,
): Promise<boolean> {
  const { ubeId, version, launchAction, promptPO, syncRecent } = action
  const problem = validateE1UbeLaunch({ ubeId, version })
  if (problem !== undefined) {
    return failNotice(port, `Cannot run ${ubeId}`, problem)
  }
  const target = [ubeId, version].filter(Boolean).join(' / ')
  const e1 = port.host.getEnterpriseOne()
  const runUbe = e1?.runUbe
  if (blockShellHostIfRestricted(port, `openE1Ube (${ubeId})`, runUbe !== undefined)) {
    return false
  }
  if (runUbe !== undefined && !(await preflightOpenE1Ube(port, ubeId))) {
    return false
  }
  const launched = runUbe?.({ ubeId, version, launchAction, promptPO }) === true
  if (launched && syncRecent === true) {
    e1?.syncRecentReports?.(true)
  }
  const notices = buildOpenE1UbeNotices(ubeId, target, runUbe !== undefined)
  return finishShellLaunch(port, launched, notices.ok, notices.fallback)
}

function runOpenFastPath(
  port: SessionShellActionsPort,
  action: Extract<StackAction, { type: 'openFastPath' }>,
): boolean {
  const problem = validateFastPathCommand(action.command)
  if (problem !== undefined) {
    return failNotice(port, 'Invalid Fast Path', problem)
  }
  const openFastPath = port.host.getEnterpriseOne()?.openFastPath
  if (blockShellHostIfRestricted(port, `openFastPath (${action.command})`, Boolean(openFastPath))) {
    return false
  }
  const n = buildOpenFastPathNotices(action.command)
  return finishShellLaunch(port, openFastPath?.(action.command) === true, n.ok, n.fallback)
}

function recordUbeOutcome(
  port: SessionShellActionsPort,
  key: string,
  jobState: ube.UbeTrackedJobState,
  notice?: ExecutionNotice,
): void {
  port.host.setStateRecord({ ...port.host.getState(), [key]: jobState })
  if (notice !== undefined) {
    port.host.setNotice(notice)
  }
  port.host.notify()
}

async function completeUbeJob(
  port: SessionShellActionsPort,
  action: Extract<StackAction, { type: 'runUbe' }>,
  label: string,
  targetKey: string,
  submitted: UbeSubmitResult,
  latest: UbeJobStatusResult | undefined,
  epochTicket: SessionEpochTicket,
): Promise<boolean> {
  const executionServer = latest?.executionServer || submitted.executionServer
  const server = executionServer || 'EnterpriseOne'
  const job = submitted.jobNumber
  const completed = ube.buildUbeTrackedJobState(submitted, 'completed', latest)
  const guidance = `Job ${job} completed on ${server}.`
  if (action.downloadPdf !== true) {
    recordUbeOutcome(port, targetKey, completed, {
      status: 'success',
      headline: `Completed ${label}`,
      guidance,
    })
    return true
  }
  recordUbeOutcome(port, targetKey, completed)
  const pdf = await ube.downloadSessionUbePdf(port.host, {
    jobNumber: job,
    executionServer,
    reportName: action.reportName,
    reportVersion: action.reportVersion,
    chunkedPdfOrchestration: action.chunkedPdfOrchestration,
  })
  if (!epochTicket.isCurrent()) {
    return false
  }
  if (pdf.ok) {
    port.setActivePdfPreview({
      fileName: pdf.fileName,
      dataUri: pdf.dataUri,
      jobNumber: job,
      reportName: action.reportName,
    })
    const next = { ...completed, pdfFileName: pdf.fileName }
    recordUbeOutcome(port, targetKey, next, {
      status: 'success',
      headline: `PDF ready: ${pdf.fileName}`,
      guidance,
    })
  } else {
    const next = { ...completed, status: 'pdf-unavailable' as const, pdfError: pdf.error }
    const unavailable = `Job ${job} completed on ${server}, but its PDF could not be downloaded. Check Submitted Jobs (WSJ) to retrieve the output.`
    const notice: ExecutionNotice = {
      status: 'unknown',
      headline: `Completed ${label} — PDF unavailable`,
      guidance: unavailable,
      technicalDetail: pdf.error,
    }
    recordUbeOutcome(port, targetKey, next, notice)
  }
  return true
}

/** Returns the job this action already has unfinished in JDE, or submits a new one. */
async function submitOrResumeUbeJob(
  port: SessionShellActionsPort,
  action: Extract<StackAction, { type: 'runUbe' }>,
  label: string,
  jobKey: string,
  epochTicket: SessionEpochTicket,
): Promise<UbeSubmitResult | undefined> {
  const unfinished = port.unfinishedUbeJobs.get(jobKey)
  if (unfinished !== undefined) {
    return unfinished
  }
  try {
    const submitted = await port.runUbeReport({
      reportName: action.reportName,
      reportVersion: action.reportVersion,
    })
    if (submitted !== undefined && submitted.jobNumber !== '') {
      port.unfinishedUbeJobs.set(jobKey, submitted)
    }
    return submitted
  } catch (caught: unknown) {
    if (epochTicket.isCurrent()) {
      port.host.setNotice({
        status: 'failure',
        headline: `Could not submit ${label}`,
        guidance: ube.formatUbeStageError(caught),
      })
      port.host.notify()
    }
    return undefined
  }
}

async function trackUbeJob(
  port: SessionShellActionsPort,
  action: Extract<StackAction, { type: 'runUbe' }>,
  label: string,
  targetKey: string,
  jobKey: string,
  epochTicket: SessionEpochTicket,
): Promise<boolean> {
  const submitted = await submitOrResumeUbeJob(port, action, label, jobKey, epochTicket)
  if (submitted === undefined || !epochTicket.isCurrent()) {
    return false
  }
  recordUbeOutcome(port, targetKey, ube.buildUbeTrackedJobState(submitted, 'submitted'))
  const poll = await ube.pollSessionUbeJob(port.host, submitted.jobNumber, {
    isCurrent: () => epochTicket.isCurrent(),
    onPoll: (polled) => {
      const active = polled.status === 'waiting' || polled.status === 'processing'
      if (epochTicket.isCurrent() && active) {
        recordUbeOutcome(port, targetKey, ube.buildUbeTrackedJobState(submitted, 'running', polled))
      }
    },
  })
  if (!epochTicket.isCurrent() || poll.kind === 'aborted') {
    return false
  }
  if (poll.kind === 'completed') {
    const settled = await completeUbeJob(
      port,
      action,
      label,
      targetKey,
      submitted,
      poll.latest,
      epochTicket,
    )
    if (settled) {
      port.unfinishedUbeJobs.delete(jobKey)
    }
    return settled
  }
  if (poll.kind === 'failed') {
    port.unfinishedUbeJobs.delete(jobKey)
  }
  const resolved = ube.resolveUbePollNotice(label, submitted, poll)
  recordUbeOutcome(port, targetKey, resolved.jobState, resolved.notice)
  return resolved.ok
}

async function executeUbeAction(
  port: SessionShellActionsPort,
  action: Extract<StackAction, { type: 'runUbe' }>,
): Promise<boolean> {
  const label = action.label?.trim() || `${action.reportName} (${action.reportVersion})`
  const targetKey = action.targetStateKey?.trim() || '__lastUbeReport'
  const active = port.getActiveUbeRun()
  if (active?.isCurrent() === true) {
    const jobNumber = port.unfinishedUbeJobs.get(active.jobKey)?.jobNumber
    port.host.setNotice(ube.ubeRunInProgressNotice(label, active, jobNumber))
    port.host.notify()
    return false
  }
  const epochTicket = port.captureEpochTicket()
  const run: ube.ActiveUbeRun = {
    jobKey: ube.ubeJobKey(port.buildActiveEnvelope(), action, targetKey),
    reportName: action.reportName,
    isCurrent: () => epochTicket.isCurrent(),
  }
  port.setActiveUbeRun(run)
  try {
    return await trackUbeJob(port, action, label, targetKey, run.jobKey, epochTicket)
  } finally {
    if (port.getActiveUbeRun() === run) {
      port.setActiveUbeRun(undefined)
      epochTicket.commit(() => port.host.notify())
    }
  }
}

export async function runSessionUbeAction(
  port: SessionShellActionsPort,
  action: Extract<StackAction, { type: 'runUbe' }>,
  remaining: readonly StackAction[],
  item?: Record<string, unknown>,
): Promise<boolean> {
  if (action.confirm === true) {
    const label = action.label?.trim() || `${action.reportName} (${action.reportVersion})`
    port.host.promptConfirm({
      title: `Submit ${label}?`,
      message: `Submit batch report ${action.reportName} (${action.reportVersion}) in JD Edwards EnterpriseOne?`,
      actionLabel: 'Submit report',
      destination: `UBE ${action.reportName} (${action.reportVersion})`,
      facts: [
        { key: 'Report', value: action.reportName },
        { key: 'Version', value: action.reportVersion },
      ],
      run: () => executeUbeAction(port, action),
      remaining,
      item,
    })
    return false
  }
  return executeUbeAction(port, action)
}

function runOpenMessageCenter(port: SessionShellActionsPort): boolean {
  const openMessageCenter = port.host.getEnterpriseOne()?.openMessageCenter
  if (blockShellHostIfRestricted(port, 'openMessageCenter', openMessageCenter !== undefined)) {
    return false
  }
  return finishShellLaunch(
    port,
    openMessageCenter?.() === true,
    ['Opened Work Center', 'Opened the EnterpriseOne Work Center.'],
    [
      'Work Center preview',
      'Opening Work Center requires the EnterpriseOne JAS host (openMessageCenter).',
    ],
  )
}

function dispatchJasCollaborate(
  e1: EnterpriseOne | undefined,
  action: Extract<StackAction, { type: 'sendE1Email' | 'sendE1MeetingInvite' }>,
  base: {
    readonly formTitle: string
    readonly parameterizedURL: string
    readonly recipients?: string
    readonly showParameterizedURL: boolean | undefined
  },
): { readonly hasHost: boolean; readonly launched: boolean } {
  if (action.type === 'sendE1Email') {
    const fn = e1?.sendE1Email
    return {
      hasHost: fn !== undefined,
      launched: fn?.({ ...base, mailtoInNewWindow: action.mailtoInNewWindow }) === true,
    }
  }
  const fn = e1?.sendE1MeetingInvite
  return {
    hasHost: fn !== undefined,
    launched: fn?.({ ...base, useThunderbird: action.useThunderbird }) === true,
  }
}

function runJasCollaborate(
  port: SessionShellActionsPort,
  action: Extract<StackAction, { type: 'sendE1Email' | 'sendE1MeetingInvite' }>,
  item?: Record<string, unknown>,
): boolean {
  const ctx = port.host.context(item)
  const formTitle = evaluateText(action.formTitle, ctx).trim()
  const parameterizedURL = evaluateText(action.parameterizedURL, ctx).trim()
  const copy = buildJasCollaborateNotices(
    action.type === 'sendE1Email',
    formTitle || parameterizedURL,
  )
  if (formTitle === '' && parameterizedURL === '') {
    return failNotice(port, copy.blank, 'Provide a form title or parameterized URL before sending.')
  }
  const recipients =
    action.recipients !== undefined ? evaluateText(action.recipients, ctx).trim() : ''
  const base = {
    formTitle,
    parameterizedURL,
    ...(recipients ? { recipients } : {}),
    showParameterizedURL: action.showParameterizedURL,
  }
  const e1 = port.host.getEnterpriseOne()
  const hostFn = action.type === 'sendE1Email' ? e1?.sendE1Email : e1?.sendE1MeetingInvite
  if (blockShellHostIfRestricted(port, action.type, hostFn !== undefined)) {
    return false
  }
  const { hasHost, launched } = dispatchJasCollaborate(e1, action, base)
  return finishShellLaunch(port, launched, copy.ok, hasHost ? copy.refused : copy.preview)
}

function runOpenE1App(
  port: SessionShellActionsPort,
  action: OpenAppAction,
  item?: Record<string, unknown>,
): boolean {
  const ctx = port.host.context(item)
  const params: Record<string, string> = {}
  for (const [key, expr] of Object.entries(action.params ?? {})) {
    params[key] = evaluateText(expr, ctx)
  }
  const request = buildAppLaunchRequest(action, params)
  const problem = validateE1AppLaunch(request)
  if (problem !== undefined) {
    return failNotice(port, `Cannot open ${action.appId}`, problem)
  }
  const target = [request.appId, request.formId, request.version].filter(Boolean).join(' / ')
  const openApp = port.host.getEnterpriseOne()?.openApp
  if (blockShellHostIfRestricted(port, `openE1App (${request.appId})`, openApp !== undefined)) {
    return false
  }
  const launched = openApp?.(request) === true
  port.host.recordActivity({
    orchestration: `e1app:${target}`,
    label: `Open ${request.appId}`,
    mode: 'app',
    status: launched ? 'success' : 'unknown',
    durationMs: 0,
    message: launched
      ? `Opened ${target} in EnterpriseOne.`
      : `Preview mode: ${target} opens automatically when embedded inside EnterpriseOne.`,
    inputsSummary: summarizeInputs(params),
  })
  return finishShellLaunch(
    port,
    launched,
    [`Opened ${request.appId}`, `Launched ${target} in EnterpriseOne.`],
    [
      `EnterpriseOne app preview (${request.appId})`,
      `${target} requires the EnterpriseOne JAS host (runE1App) to open.`,
    ],
  )
}

export function isShellHostAction(action: StackAction): action is ShellHostAction {
  return (
    action.type === 'openE1App' ||
    action.type === 'openE1Ube' ||
    action.type === 'openFastPath' ||
    action.type === 'openMessageCenter' ||
    action.type === 'sendE1Email' ||
    action.type === 'sendE1MeetingInvite'
  )
}

export async function runSessionShellHostAction(
  port: SessionShellActionsPort,
  action: ShellHostAction,
  item?: Record<string, unknown>,
): Promise<boolean> {
  switch (action.type) {
    case 'openE1App':
      return runOpenE1App(port, action, item)
    case 'openE1Ube':
      return await runOpenE1Ube(port, action)
    case 'openFastPath':
      return runOpenFastPath(port, action)
    case 'openMessageCenter':
      return runOpenMessageCenter(port)
    case 'sendE1Email':
    case 'sendE1MeetingInvite':
      return runJasCollaborate(port, action, item)
    default:
      return assertNever(action)
  }
}

function prepareWriteTag(
  port: SessionShellActionsPort,
  spec: StackSpec,
  action: Extract<StackAction, { type: 'writeTag' }>,
  item?: Record<string, unknown>,
  token?: string,
) {
  const k = action.tag
  const value = evaluateExpr(action.value, port.host.context(item))
  const tagPath = spec.tags?.[k]?.defaultPath?.trim() || k
  const data = { tagKey: k, tagPath, value, inputsSummary: `${k}=${formatDisplayValue(value)}` }
  return port.capturePreparedEnvelope(`tag:${k}`, data, token)
}

async function executeWriteTag(
  port: SessionShellActionsPort,
  spec: StackSpec,
  action: Extract<StackAction, { type: 'writeTag' }>,
  item?: Record<string, unknown>,
  preparedArg?: gate.PreparedActionEnvelope<
    Record<'tagKey' | 'tagPath' | 'inputsSummary', string> & { readonly value: unknown }
  >,
): Promise<boolean> {
  const tagSpec = spec.tags?.[action.tag]
  const label = tagSpec?.label ?? action.tag
  const prepared = preparedArg ?? prepareWriteTag(port, spec, action, item)
  if (prepared === undefined) {
    return false
  }
  if (tagSpec === undefined || tagSpec.mode !== 'write') {
    return failNotice(
      port,
      'Tag write blocked',
      tagSpec === undefined
        ? `PLC tag "${action.tag}" is not declared in spec.tags.`
        : `PLC tag "${label}" is read-only and cannot be written by writeTag.`,
    )
  }
  const bridge = port.getTagBridge()
  if (bridge === undefined) {
    return failNotice(
      port,
      'PLC tag bridge unavailable',
      `Tag "${label}" can only be written inside Ignition Perspective or Studio HMI Preview.`,
    )
  }
  const { tagPath, value, inputsSummary } = prepared.evaluatedPayload
  const res = await dispatchGuardedJdeWrite<TagWriteResult>(port.host, {
    bindingKey: `tag:${action.tag}`,
    orchestration: `tag:${action.tag}`,
    label: `Write PLC Tag (${label})`,
    mode: 'app',
    inputsSummary,
    failureHeadline: `Could not write tag "${label}"`,
    resolvedInputs: { tagKey: action.tag, tagPath, value },
    mappedPayload: { tagKey: action.tag, tagPath, value },
    intent: compileTagWriteIntent({ tagKey: action.tag, tagPath, value }),
    scopeKey: (ticket) =>
      tagWriteScopeKey(
        { stackId: ticket.scopeId, branchPlant: ticket.branchPlant },
        ticket.envelope.environment,
        ticket.envelope.targetIdentity,
        tagPath,
      ),
    isFresh: () => port.isPreparedFresh(prepared),
    invoke: async (attempt) => {
      const executed = await executeIntent(attempt, {
        tagBridge: bridge,
        expectedKind: 'tag',
        effectMode: port.host.env.effectMode,
      })
      if (executed.kind !== 'tag') {
        throw new JdeConfigurationError(
          'Durable tag write intent returned a non-tag execution result.',
        )
      }
      return executed.result
    },
    classifyResult: (result) => classifyTagWriteResult(result, formatDisplayValue(value), tagPath),
    formatUncertainNotice: (message) => ({
      headline: `Tag write unconfirmed for "${label}"`,
      guidance: `${message} Verify the PLC tag value in Ignition before acknowledging reconciliation; repeats and conflicting writes to this tag are blocked.`,
    }),
  })
  return res.ok
}

export function runSessionWriteTagAction(
  port: SessionShellActionsPort,
  spec: StackSpec,
  action: Extract<StackAction, { type: 'writeTag' }>,
  remaining: readonly StackAction[],
  item?: Record<string, unknown>,
): Promise<boolean> {
  if (action.confirm !== true) {
    return executeWriteTag(port, spec, action, item)
  }
  const tagSpec = spec.tags?.[action.tag]
  const label = tagSpec?.label ?? action.tag
  const valueText = evaluateText(action.value, port.host.context(item))
  const prepared = prepareWriteTag(port, spec, action, item, gate.createConfirmToken())
  if (prepared === undefined) {
    return Promise.resolve(false)
  }
  port.host.promptConfirm({
    title: `Write PLC tag "${label}"?`,
    message: `Set ${tagSpec?.defaultPath ?? action.tag} to "${valueText}"?`,
    actionLabel: 'Write Tag',
    destination: `PLC ${tagSpec?.defaultPath ?? action.tag}`,
    confirmToken: prepared.confirmToken,
    run: () => executeWriteTag(port, spec, action, item, prepared),
    remaining,
    item,
  })
  return Promise.resolve(false)
}

function runNavigate(
  port: SessionShellActionsPort,
  spec: StackSpec,
  action: Extract<StackAction, { type: 'navigate' }>,
): boolean {
  const guardCheck = port.canNavigateTo(action.cardId)
  if (!guardCheck.allowed) {
    const currentCard = spec.cards.find((candidate) => candidate.id === port.getCurrentCardId())
    const targetCard = spec.cards.find((candidate) => candidate.id === action.cardId)
    const validated = validateCardFormsForGuard(
      currentCard,
      targetCard?.guard?.allow,
      port.host.context(),
    )
    port.setValidationErrors(validated.fieldErrors, validated.formErrors)
    port.host.setNotice({
      status: 'unknown',
      headline: 'Complete required step first',
      guidance: guardCheck.reason ?? 'Required step is not complete.',
    })
    port.host.notify()
    return false
  }
  if (action.presentation === 'drawer') {
    port.openDrawerCard(spec, action.cardId)
    return true
  }
  port.navigateToMainCard(spec, action.cardId)
  return true
}

function runCollectionAction(
  port: SessionShellActionsPort,
  action: Extract<StackAction, { type: 'collection' }>,
  item?: Record<string, unknown>,
): boolean {
  const state = port.host.getState()
  const currentRows = toRowRecords(state[action.target])
  const result = applyCollectionAction(currentRows, action, port.host.context(item))
  if (!result.ok) {
    port.host.setNotice({
      status: 'failure',
      headline: 'Could not update list',
      guidance: result.error ?? 'Collection update was rejected.',
    })
    port.host.notify()
    return false
  }
  if (result.changed) {
    const baseState = clearStaleSelectionsForStateKey(state, action.target, port.host.getSpec())
    port.host.setStateRecord({ ...baseState, [action.target]: [...result.rows] })
    port.bumpStateRevision()
    port.tableBaselines.delete(action.target)
    port.editedTableRows.delete(action.target)
    port.markDirty()
    port.scheduleDraftPersist(action.target)
    port.host.notify()
    port.evaluateReactiveResources()
  }
  return true
}

export function runSessionUiStateAction(
  port: SessionShellActionsPort,
  spec: StackSpec,
  action: UiStateAction,
  item?: Record<string, unknown>,
): boolean {
  if (action.type === 'setState') {
    port.setState(action.key, evaluateExpr(action.value, port.host.context(item)))
    return true
  }
  if (action.type === 'collection') {
    return runCollectionAction(port, action, item)
  }
  if (action.type === 'resetState') {
    port.resetSessionState(spec)
    return true
  }
  if (action.type === 'navigate') {
    return runNavigate(port, spec, action)
  }
  port.closeDrawer()
  return true
}

function activateSlotContainingField(
  port: SessionShellActionsPort,
  blocks: readonly StackBlock[],
  fieldId: string | undefined,
  stateKey: string | undefined,
): boolean {
  for (const block of blocks) {
    if (block.kind === 'form') {
      const hit = block.fields.some(
        (f) =>
          (fieldId !== undefined && f.id === fieldId) ||
          (stateKey !== undefined && f.stateKey === stateKey),
      )
      if (hit) {
        return true
      }
      continue
    }
    for (const slot of getBlockChildLists(block)) {
      if (activateSlotContainingField(port, slot.blocks, fieldId, stateKey)) {
        port.setActiveTabs({ ...port.getActiveTabs(), [block.id]: slot.slot })
        return true
      }
    }
  }
  return false
}

function runFocusFieldAction(
  port: SessionShellActionsPort,
  action: Extract<StackAction, { type: 'focusField' }>,
): boolean {
  const activeCardId = port.getDrawerCardId() ?? port.getCurrentCardId()
  const activeCard = port.host.getSpec()?.cards.find((c) => c.id === activeCardId)
  if (activeCard !== undefined) {
    activateSlotContainingField(port, activeCard.blocks, action.fieldId, action.stateKey)
  }
  port.requestFocus(action.fieldId, action.stateKey)
  port.host.notify()
  return true
}

function runAssertAction(
  port: SessionShellActionsPort,
  action: Extract<StackAction, { type: 'assert' }>,
  remaining: readonly StackAction[],
  item?: Record<string, unknown>,
): boolean {
  const ctx = port.host.context(item)
  if (evaluatePredicate(action.when, ctx)) {
    return true
  }
  const message = evaluateText(action.message, ctx).trim() || 'Check the entered values.'
  const title = action.title !== undefined ? evaluateText(action.title, ctx).trim() : undefined
  if (action.severity === 'warn') {
    port.host.promptConfirm({
      title: title || 'Warning — review before continuing',
      message,
      actionLabel: 'Continue anyway',
      run: async () => true,
      remaining,
      item,
    })
    return false
  }
  port.host.setNotice({ status: 'failure', headline: title || 'Check failed', guidance: message })
  port.emitFeedback('error', message)
  port.host.notify()
  return false
}

function runConfirmAction(
  port: SessionShellActionsPort,
  action: Extract<StackAction, { type: 'confirm' }>,
  remaining: readonly StackAction[],
  item?: Record<string, unknown>,
): boolean {
  const ctx = port.host.context(item)
  const title = evaluateText(action.title, ctx).trim() || 'Confirm action?'
  const message = evaluateText(action.message, ctx).trim() || 'Continue with this action?'
  const nextSteps = [...(action.onConfirm ?? []), ...remaining]
  port.host.promptConfirm({
    title,
    message,
    actionLabel: action.actionLabel?.trim() || 'Confirm',
    run: async () => true,
    remaining: nextSteps,
    item,
  })
  return false
}

async function runScanMatchAction(
  port: SessionShellActionsPort,
  action: Extract<StackAction, { type: 'scanMatch' }>,
  item?: Record<string, unknown>,
): Promise<boolean> {
  const match = evaluateScanMatch(action, port.host.context(item), port.getLastScannedValue())
  if (match.status !== 'matched') {
    if (action.onNoMatch && action.onNoMatch.length > 0) {
      const res = await port.host.runActions(action.onNoMatch, item)
      return res === 'completed'
    }
    port.host.setNotice({
      status: 'failure',
      headline: match.status === 'ambiguous' ? 'Multiple matching lines' : 'No matching line',
      guidance: match.reason,
    })
    port.emitFeedback('error', match.reason)
    port.host.notify()
    return false
  }
  const resolvedQty = match.quantity ?? 1
  const matchedItem: Record<string, unknown> = {
    ...match.row,
    __matchedQty: resolvedQty,
  }
  if (action.targetStateKey) {
    port.setState(action.targetStateKey, matchedItem)
  }
  if (action.quantityStateKey) {
    port.setState(action.quantityStateKey, resolvedQty)
  }
  if (action.onMatch && action.onMatch.length > 0) {
    const outcome = await port.host.runActions(action.onMatch, matchedItem)
    return outcome === 'completed'
  }
  return true
}

function runFeedbackAction(
  port: SessionShellActionsPort,
  action: Extract<StackAction, { type: 'feedback' }>,
  item?: Record<string, unknown>,
): boolean {
  const ctx = port.host.context(item)
  const message =
    action.message !== undefined ? evaluateText(action.message, ctx).trim() : undefined
  const speak = action.speak !== undefined ? evaluateText(action.speak, ctx).trim() : undefined
  port.emitFeedback(action.tone, message, speak)
  port.host.notify()
  return true
}

export async function runSessionFlowControlAction(
  port: SessionShellActionsPort,
  action: FlowControlAction,
  remaining: readonly StackAction[],
  item?: Record<string, unknown>,
): Promise<boolean> {
  switch (action.type) {
    case 'scanMatch':
      return runScanMatchAction(port, action, item)
    case 'assert':
      return runAssertAction(port, action, remaining, item)
    case 'confirm':
      return runConfirmAction(port, action, remaining, item)
    case 'feedback':
      return runFeedbackAction(port, action, item)
    case 'focusField':
      return runFocusFieldAction(port, action)
    case 'if':
      return true
    default:
      return assertNever(action)
  }
}

async function fetchFreshnessReply(
  port: SessionShellActionsPort,
  e1: EnterpriseOne,
  binding: QueryBinding,
  resolvedInputs: Readonly<Record<string, unknown>>,
  inputsSummary: string,
  ticket: SessionWorkTicket,
): Promise<{ readonly ok: true; readonly reply: unknown } | { readonly ok: false }> {
  const startedAt = port.host.env.now()
  const invoked = await invokeQuery(e1, binding, resolvedInputs)
  if (!ticket.isCurrent()) {
    return { ok: false }
  }
  if (invoked.kind === 'thrown') {
    ticket.commit(() => {
      port.host.recordActivity({
        orchestration: binding.name,
        label: `Freshness check (${binding.label})`,
        mode: 'query',
        status: invoked.thrown.status,
        durationMs: Math.max(0, port.host.env.now() - startedAt),
        message: invoked.thrown.message,
        inputsSummary,
      })
      failNotice(
        port,
        'Live freshness check failed — update not sent',
        `${invoked.thrown.message} Refresh live JD Edwards data before retrying.`,
      )
    })
    return { ok: false }
  }
  ticket.commit(() => {
    port.host.recordActivity({
      orchestration: binding.name,
      label: `Freshness check (${binding.label})`,
      mode: 'query',
      status: invoked.outcome.status,
      durationMs: Math.max(0, port.host.env.now() - startedAt),
      message: invoked.outcome.message,
      inputsSummary,
    })
  })
  if (invoked.outcome.status !== 'success') {
    ticket.commit(() => {
      failNotice(
        port,
        'Live freshness check failed — update not sent',
        `${invoked.outcome.message} Nothing was posted to JD Edwards.`,
      )
    })
    return { ok: false }
  }
  return { ok: true, reply: invoked.reply }
}

function applyFreshnessResult(
  port: SessionShellActionsPort,
  action: Extract<StackAction, { type: 'freshnessCheck' }>,
  binding: OrchestrationBinding,
  ctx: EvalContext,
  stagedRows: readonly Readonly<Record<string, unknown>>[],
  reply: unknown,
): boolean {
  const extracted = binding.resultPath ? readPath(reply, binding.resultPath) : reply
  const compared = compareRows(stagedRows, extractRowsForCompare(extracted), {
    keys: action.keys,
    expect: action.expect,
    truncated: isTruncatedJdeReply(reply),
  })
  if (compared.status !== 'fresh') {
    const custom = action.message !== undefined ? evaluateText(action.message, ctx).trim() : ''
    return failNotice(
      port,
      compared.truncated
        ? 'Freshness check incomplete — update not sent'
        : 'Live data changed — update not sent',
      custom !== '' ? `${custom} (${compared.summary})` : compared.summary,
    )
  }
  if (action.targetStateKey?.trim()) {
    port.scopedQueryStateKeys.add(action.targetStateKey.trim())
    port.host.setStateRecord({ ...port.host.getState(), [action.targetStateKey.trim()]: extracted })
  }
  port.host.clearOfflineSnapshotGuard()
  port.host.notify()
  return true
}

export async function runSessionFreshnessCheck(
  port: SessionShellActionsPort,
  spec: StackSpec,
  action: Extract<StackAction, { type: 'freshnessCheck' }>,
  item?: Record<string, unknown>,
): Promise<boolean> {
  const binding = spec.orchestrations[action.binding]
  const e1 = port.host.getEnterpriseOne()
  if (
    port.host.isDisposed() ||
    binding === undefined ||
    binding.mode !== 'query' ||
    e1 === undefined
  ) {
    return failNotice(
      port,
      'Freshness check unavailable — update not sent',
      'Live JD Edwards verification query is unavailable. Nothing was posted.',
    )
  }
  const ctx = port.host.context(item)
  const resolvedInputs = resolveInputs(action.inputs, ctx)
  const stagedRows = extractRowsForCompare(readPath(port.host.getState(), action.stagedRowsPath))
  const ok = await port.host.runWork<boolean>(
    'work',
    async (ticket) => {
      const fetched = await fetchFreshnessReply(
        port,
        e1,
        binding,
        resolvedInputs,
        summarizeInputs(resolvedInputs),
        ticket,
      )
      if (!fetched.ok) {
        return false
      }
      return (
        ticket.commit(() =>
          applyFreshnessResult(port, action, binding, ctx, stagedRows, fetched.reply),
        ) === true
      )
    },
    { onRejected: () => false },
  )
  return ok === true
}

export function runSessionPrintLabelAction(
  port: SessionShellActionsPort,
  spec: StackSpec,
  action: Extract<StackAction, { type: 'printLabel' }>,
  remaining: readonly StackAction[],
  item?: Record<string, unknown>,
): Promise<boolean> {
  if (action.confirm !== true) {
    return runSessionPrintLabel(port.host, spec, action, item)
  }
  const ctx = port.host.context(item)
  const endpoint = action.printerEndpoint
    ? evaluateText(action.printerEndpoint, ctx).trim()
    : undefined
  const copiesRaw = action.copies !== undefined ? evaluateExpr(action.copies, ctx) : 1
  const copiesText =
    typeof copiesRaw === 'number' || typeof copiesRaw === 'string' ? String(copiesRaw) : '1'
  const destination =
    action.format === 'zpl'
      ? `Printer ${endpoint || 'default Zebra printer'}`
      : `Report ${action.binding ?? action.label}`
  port.host.promptConfirm({
    title: `Print "${action.label}"?`,
    message: `Send "${action.label}" to ${destination}?`,
    actionLabel: 'Print label',
    destination,
    facts: [
      { key: 'Label', value: action.label },
      ...(action.format === 'zpl' ? [{ key: 'Copies', value: copiesText }] : []),
      ...(endpoint ? [{ key: 'Printer', value: endpoint }] : []),
    ],
    run: () => runSessionPrintLabel(port.host, spec, action, item),
    remaining,
    item,
  })
  return Promise.resolve(false)
}
