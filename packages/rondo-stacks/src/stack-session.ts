import {
  addMediaObjectText,
  assertNever,
  callAisFormService,
  createResourceCache,
  downloadMediaObjectFile,
  downloadUbeReportPdf,
  executeWidget,
  extractNextPageHref,
  fetchDataServiceNextPage,
  fetchUdcOptions,
  fetchWatchlistCount,
  getMediaObjectText,
  listMediaObjects,
  OutcomeUnknownError,
  pollUbeJobStatus,
  SERVICE_VERSION_2,
  submitUbeReport,
  uploadMediaObjectFile,
  validateE1AppLaunch,
  validateE1UbeLaunch,
  validateFastPathCommand,
  type E1AppLaunchRequest,
  type EnterpriseOne,
  type FormServiceCommand,
  type MediaObjectDownloadResult,
  type ResourceCache,
  type UbeJobStatusResult,
  type UbePdfDownloadResult,
  type UbeSubmitRequest,
  type UbeSubmitResult,
} from '@tamesystems/rondo-host'

import {
  clearBulkLedger,
  clearBulkLedgerAsync,
  clearMutationCheckpointAsync,
  defaultStackRuntimeEnv,
  holdStackBulkLock,
  readBulkLedger,
  readBulkLedgerAsync,
  readMutationCheckpoint,
  readMutationCheckpointAsync,
  readWhileBulkIdle,
  writeBulkLedgerAsync,
  writeMutationCheckpointAsync,
  type BulkLedgerRecord,
  type BulkRowOutcome,
  type MutationCheckpoint,
  type StackRuntimeEnv,
} from './bulk-recovery.ts'
import { classifyJdeOutcome, type JdeOutcomeStatus } from './classify.ts'
import {
  evaluateExpr,
  evaluatePredicate,
  evaluateText,
  formatDisplayValue,
  readPath,
  type EvalContext,
} from './eval.ts'
import {
  findBadQualityDeclaredTags,
  findBadQualityTagsForCall,
  type StackTagBridge,
  type TagQualityFault,
  type TagSnapshot,
} from './ignition-tags.ts'
import { clampLabelCopies, renderZplLabel } from './label-print.ts'
import {
  recoverInterruptedRunsAsync,
  updateJournalStep,
  upsertJournalRunAsync,
  type JournalRunRecord,
} from './mutation-journal.ts'
import {
  collectAutoLoadAttachments,
  computeCafeOneSignalPatch,
  evaluateReactiveResources,
  type AutoLoadAttachmentPlan,
  type ReactiveResourcePlan,
} from './resources.ts'
import {
  buildNewJournalRun,
  executeJournalRun,
  resolveBlobStore,
  stageTransactionBlobs,
} from './transaction-runner.ts'
import {
  sessionPhaseOf,
  stackSessionFSM,
  transitionSessionFsm,
  type SessionControlEvent,
  type SessionControlPhase,
  type SessionFsmSnapshot,
} from './session-fsm.ts'
import {
  discardOfflineEntryAsync,
  enqueueOfflineMutationAsync,
  flushOfflineQueueAsync,
  readOfflineQueueAsync,
  requeueOfflineEntryAsync,
  type OfflineQueueEntry,
  type OfflineSyncResult,
} from './offline-queue.ts'
import { AIS_DATA_SERVICE, buildDataServicePayload, buildOrchestrationPayload } from './payload.ts'
import {
  classifyScannedBarcode,
  evaluateScanSubmission,
  parseGs1Barcode,
  type ClassifiedScan,
} from './scan.ts'
import { checkScriptRuntimeSupport } from './script-capabilities.ts'
import type {
  BindingExpr,
  FormFieldSpec,
  FormValidationRule,
  LiteralValue,
  OrchestrationBinding,
  PredicateExpr,
  StackAction,
  StackBlock,
  StackCard,
  StackScript,
  StackSpec,
  TableBulkActionSpec,
} from './spec.ts'
import {
  collectTableValidationErrors,
  computeMetricValue,
  formatCellValue,
  readAllowedUrlParams,
} from './table-utils.ts'

// Pure session controller for executing a StackSpec (zero UI runtime dependency).

export interface PendingConfirmation {
  readonly title: string
  readonly message: string
  readonly actionLabel: string
  readonly onConfirm: () => void
}

export interface ExecutionNotice {
  readonly status: JdeOutcomeStatus
  readonly headline: string
  readonly guidance: string
}

export interface BulkRunProgress {
  readonly label: string
  readonly completed: number
  readonly total: number
  readonly succeeded: number
  readonly failed: number
}

export interface BulkRunSummary {
  readonly bulk: TableBulkActionSpec
  readonly label: string
  readonly total: number
  readonly succeeded: number
  readonly failed: number
  readonly unconfirmed: number
  readonly outcomes: readonly BulkRowOutcome[]
}

export interface ActivityLogEntry {
  readonly id: number
  readonly timestamp: string
  readonly orchestration: string
  readonly label: string
  readonly mode: 'query' | 'mutation' | 'script' | 'app'
  readonly status: JdeOutcomeStatus
  readonly durationMs: number
  readonly message: string
  readonly inputsSummary: string
}

export interface ReconcileCheckState {
  readonly phase: 'unchecked' | 'checking' | 'checked'
  readonly summary?: string | undefined
  readonly error?: string | undefined
  readonly checkedAt?: number | undefined
}

export interface ActivePdfPreview {
  readonly fileName: string
  readonly dataUri: string
  readonly jobNumber: string
  readonly reportName: string
}

export interface StackSessionSnapshot {
  readonly activeSpecId: string
  readonly currentCardId: string
  readonly drawerCardId: string | undefined
  readonly state: Readonly<Record<string, unknown>>
  readonly fieldErrors: Readonly<Record<string, string>>
  readonly formErrors: readonly string[]
  readonly lastResponse: unknown
  readonly busy: boolean
  readonly dirty: boolean
  readonly activity: readonly ActivityLogEntry[]
  readonly bulkProgress: BulkRunProgress | undefined
  readonly bulkSummary: BulkRunSummary | undefined
  readonly recoveredBulk: BulkLedgerRecord | undefined
  readonly pendingReconcile: MutationCheckpoint | undefined
  readonly reconcileCheck: ReconcileCheckState
  readonly offlineQueue: readonly OfflineQueueEntry[]
  /** Active or queued durable multi-step transactions (Sagas) from `MutationJournal`. */
  readonly journalRuns: readonly JournalRunRecord[]
  readonly activePdfPreview: ActivePdfPreview | undefined
  readonly notice: ExecutionNotice | undefined
  readonly pendingConfirm: PendingConfirmation | undefined
  readonly lastRefreshedAt: number | undefined
  readonly editedTableRows: Readonly<Record<string, readonly number[]>>
  readonly dirtyTablePaths: readonly string[]
  /** Live OPC-UA / PLC tag values & quality codes (empty when no `tagBridge` is attached). */
  readonly tags: TagSnapshot
  /** Declared `read` tags with `requireGoodQuality !== false` whose live quality is not `good`. */
  readonly badQualityTags: readonly TagQualityFault[]
  /** False when Ignition Gateway connection is lost (mutations disabled). */
  readonly gatewayConnected: boolean
  /** Explicit XState v6 FSM phase for the session lifecycle. */
  readonly sessionPhase: SessionControlPhase
}

const INITIAL_RECONCILE_CHECK: ReconcileCheckState = { phase: 'unchecked' }

function summarizeReconcilePayload(
  extracted: unknown,
  summaryTemplate: string | undefined,
  ctxFor: (item?: Record<string, unknown>) => EvalContext,
): string {
  const firstRow =
    Array.isArray(extracted) && extracted.length > 0 && isPlainRecord(extracted[0])
      ? extracted[0]
      : undefined
  const evidenceItem = isPlainRecord(extracted) ? extracted : firstRow
  if (summaryTemplate !== undefined && summaryTemplate.trim() !== '') {
    const rendered = evaluateText({ $template: summaryTemplate }, ctxFor(evidenceItem)).trim()
    if (rendered !== '') {
      return rendered
    }
  }
  if (Array.isArray(extracted)) {
    const noun = extracted.length === 1 ? 'record' : 'records'
    return firstRow
      ? `JD Edwards returned ${extracted.length} ${noun} (${summarizeInputs(firstRow)}).`
      : `JD Edwards returned ${extracted.length} ${noun}.`
  }
  if (isPlainRecord(extracted)) {
    return `JD Edwards replied: ${summarizeInputs(extracted)}.`
  }
  return `JD Edwards replied: ${formatDisplayValue(extracted)}.`
}

const MAX_ACTIVITY_ENTRIES = 100

function summarizeInputs(inputs: Readonly<Record<string, unknown>>): string {
  const pairs = Object.entries(inputs).slice(0, 6)
  if (pairs.length === 0) {
    return '(no inputs)'
  }
  return pairs
    .map(([key, value]) => {
      const text = formatDisplayValue(value)
      return `${key}=${text.length > 40 ? `${text.slice(0, 40)}…` : text}`
    })
    .join(', ')
}

type CallAction = Extract<StackAction, { type: 'callOrchestration' }>
type OpenAppAction = Extract<StackAction, { type: 'openE1App' }>

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function findTableBlocksInList(
  blocks: readonly StackBlock[],
  out: Extract<StackBlock, { kind: 'table' }>[],
): void {
  for (const block of blocks) {
    if (block.kind === 'table') {
      out.push(block)
    } else if (block.kind === 'section') {
      findTableBlocksInList(block.blocks, out)
    } else if (block.kind === 'split') {
      findTableBlocksInList(block.left, out)
      findTableBlocksInList(block.right, out)
    }
  }
}

function findMatchingEditableTable(
  spec: StackSpec,
  predicate: (table: Extract<StackBlock, { kind: 'table' }>) => boolean,
): Extract<StackBlock, { kind: 'table' }> | undefined {
  const tables: Extract<StackBlock, { kind: 'table' }>[] = []
  for (const card of spec.cards) {
    findTableBlocksInList(card.blocks, tables)
  }
  return tables.find(predicate)
}

function summarizeBulkRowIds(
  table: Extract<StackBlock, { kind: 'table' }> | undefined,
  rows: readonly Readonly<Record<string, unknown>>[],
): string | undefined {
  const firstCol = table?.columns[0]
  if (firstCol === undefined) {
    return undefined
  }
  const ids = rows
    .map((row) => formatDisplayValue(readPath(row, firstCol.key)).trim())
    .filter((val) => val !== '')
  if (ids.length === 0) {
    return undefined
  }
  const shown = ids.slice(0, 3).join(', ')
  const suffix = ids.length > 3 ? ` (+${ids.length - 3} more)` : ''
  return `${firstCol.label}: ${shown}${suffix}`
}

function summarizeBulkSubtotal(
  table: Extract<StackBlock, { kind: 'table' }> | undefined,
  rows: readonly Readonly<Record<string, unknown>>[],
): string | undefined {
  const sumCol = table?.columns.find((col) => col.summary === 'sum')
  if (sumCol === undefined) {
    return undefined
  }
  const total = computeMetricValue(rows, 'sum', sumCol.key, sumCol.formula)
  const formatted = formatCellValue(total, sumCol.format ?? 'number', {
    decimalShift: sumCol.decimalShift,
    currencyCode: sumCol.currencyCode,
  })
  return `${sumCol.label}: ${formatted}`
}

function summarizeBulkFixedInputs(bulk: TableBulkActionSpec): string | undefined {
  const parts: string[] = []
  for (const [key, expr] of Object.entries(bulk.inputs)) {
    if (typeof expr === 'string' || typeof expr === 'number' || typeof expr === 'boolean') {
      const cleanKey = key.replaceAll('_', ' ')
      parts.push(`${cleanKey}: ${String(expr)}`)
    }
  }
  return parts.length > 0 ? parts.slice(0, 2).join(' · ') : undefined
}

function isSandboxUser(user: EnterpriseOne['user'] | undefined, env: string): boolean {
  return /(offline|sandbox|mock)/i.test(user?.userName ?? '') || /(offline|sandbox|mock)/i.test(env)
}

function formatBulkSuccessGuidance(
  succeeded: number,
  user: EnterpriseOne['user'] | undefined,
): string {
  const rowWord = succeeded === 1 ? 'row' : 'rows'
  const env = user?.environment?.trim() || 'EnterpriseOne'
  if (isSandboxUser(user, env)) {
    return `All ${succeeded} selected ${rowWord} succeeded in Offline Sandbox (${env}) — no live JD Edwards records were modified.`
  }
  return `All ${succeeded} selected ${rowWord} succeeded in JD Edwards.`
}

function buildBulkConfirmPrompt(options: {
  readonly spec: StackSpec
  readonly bulk: TableBulkActionSpec
  readonly binding: OrchestrationBinding
  readonly rows: readonly Readonly<Record<string, unknown>>[]
  readonly user: EnterpriseOne['user'] | undefined
}): { readonly title: string; readonly message: string; readonly actionLabel: string } {
  const { spec, bulk, binding, rows, user } = options
  const rowNoun = rows.length === 1 ? 'row' : 'rows'
  const table = findMatchingEditableTable(
    spec,
    (t) => t.bulkAction?.binding === bulk.binding && t.bulkAction?.label === bulk.label,
  )
  const summaryParts = [
    summarizeBulkRowIds(table, rows),
    summarizeBulkSubtotal(table, rows),
    summarizeBulkFixedInputs(bulk),
  ].filter((part): part is string => part !== undefined)
  const env = user?.environment?.trim() || 'EnterpriseOne'
  const envSentence = isSandboxUser(user, env)
    ? `Offline Sandbox (${env}) simulation — no live JD Edwards records will be modified.`
    : (binding.confirmMessage ??
      `Run ${binding.label} for ${rows.length} selected ${rowNoun} in JD Edwards (${env})?`)
  const message =
    summaryParts.length > 0 ? `${summaryParts.join(' · ')}. ${envSentence}` : envSentence
  return {
    title: binding.confirmTitle
      ? `${binding.confirmTitle} (${rows.length} ${rowNoun})`
      : `${bulk.label} — ${rows.length} ${rowNoun}`,
    message,
    actionLabel: binding.confirmActionLabel ?? `${bulk.label} (${rows.length})`,
  }
}

function summarizeGridErrors(
  errors: readonly { readonly rowIndex: number; readonly message: string }[],
): { readonly headline: string; readonly guidance: string } {
  const count = errors.length
  const first = errors[0]
  return {
    headline: `Fix ${count} invalid grid ${count === 1 ? 'cell' : 'cells'} before submitting`,
    guidance: first
      ? `Row ${first.rowIndex + 1}: ${first.message}`
      : 'Review highlighted grid cells.',
  }
}

function resolveRepeatingRows(
  action: CallAction,
  state: Readonly<Record<string, unknown>>,
  buildCtx: (row: Record<string, unknown>) => EvalContext,
): Record<string, unknown>[] {
  if (!action.repeatingRowsPath?.trim()) {
    return []
  }
  const rawRows = readPath(state, action.repeatingRowsPath)
  if (!Array.isArray(rawRows)) {
    return []
  }
  const records = rawRows.filter(isPlainRecord)
  const mappings = action.repeatingInputs
  if (mappings === undefined || Object.keys(mappings).length === 0) {
    return records
  }
  return records.map((row) => resolveInputs(mappings, buildCtx(row)))
}

function resolveInputs(
  inputs: Readonly<Record<string, BindingExpr>>,
  ctx: EvalContext,
): Record<string, unknown> {
  const resolved: Record<string, unknown> = {}
  for (const [name, expr] of Object.entries(inputs)) {
    resolved[name] = evaluateExpr(expr, ctx)
  }
  return resolved
}

function extractResult(binding: OrchestrationBinding, response: unknown): unknown {
  if (binding.resultPath === undefined || binding.resultPath.trim() === '') {
    return response
  }
  const extracted = readPath(response, binding.resultPath)
  return extracted === undefined ? response : extracted
}

function outcomeHeadline(binding: OrchestrationBinding, status: JdeOutcomeStatus): string {
  if (status === 'success') {
    return `${binding.label} succeeded`
  }
  if (status === 'failure') {
    return `${binding.label} failed`
  }
  return `${binding.label} unconfirmed`
}

function needsConfirmation(action: CallAction, binding: OrchestrationBinding): boolean {
  return (
    binding.mode === 'mutation' && (action.confirm === true || binding.confirmMessage !== undefined)
  )
}

function missingFieldMessage(field: FormFieldSpec): string {
  if (field.kind === 'select' || field.kind === 'lookup') {
    return `Choose ${field.label}.`
  }
  if (field.kind === 'switch') {
    return `Turn on ${field.label} to continue.`
  }
  return `Enter ${field.label}.`
}

function validateNumberValue(field: FormFieldSpec, text: string): string | undefined {
  const parsed = Number(text)
  if (!Number.isFinite(parsed)) {
    return 'Enter a valid number.'
  }
  if (field.min !== undefined && parsed < field.min) {
    return `Must be at least ${field.min}.`
  }
  if (field.max !== undefined && parsed > field.max) {
    return `Must be at most ${field.max}.`
  }
  return undefined
}

function validateMaxLength(field: FormFieldSpec, raw: unknown): string | undefined {
  const isTextLike = field.kind === 'text' || field.kind === 'textarea' || field.kind === 'scan'
  if (!isTextLike || field.maxLength === undefined || field.maxLength <= 0) {
    return undefined
  }
  return formatDisplayValue(raw).length > field.maxLength
    ? `Must be at most ${field.maxLength} characters.`
    : undefined
}

function isExplicitBlankSelectOption(field: FormFieldSpec, raw: unknown): boolean {
  return (
    field.kind === 'select' &&
    typeof raw === 'string' &&
    raw.length > 0 &&
    raw.trim() === '' &&
    (field.options?.some((opt) => opt.value === raw || opt.value === ' ') ?? false)
  )
}

function validateSingleField(field: FormFieldSpec, ctx: EvalContext): string | undefined {
  const raw = readPath(ctx.state, field.stateKey)
  const text = formatDisplayValue(raw).trim()
  const isEmpty =
    field.kind === 'switch' ? !raw : text === '' && !isExplicitBlankSelectOption(field, raw)
  if (field.required === true && isEmpty) {
    return missingFieldMessage(field)
  }
  if (isEmpty) {
    return undefined
  }
  if (field.kind === 'number' || field.kind === 'quantity') {
    return validateNumberValue(field, text)
  }
  return validateMaxLength(field, raw)
}

function validateFormFields(
  fields: readonly FormFieldSpec[],
  ctx: EvalContext,
): Record<string, string> {
  const errors: Record<string, string> = {}
  for (const field of fields) {
    if (field.visible !== undefined && !evaluatePredicate(field.visible, ctx)) {
      continue
    }
    if (field.disabled !== undefined && evaluatePredicate(field.disabled, ctx)) {
      continue
    }
    const problem = validateSingleField(field, ctx)
    if (problem !== undefined) {
      errors[field.stateKey] = problem
    }
  }
  return errors
}

function validateFormRules(
  validations: readonly FormValidationRule[] | undefined,
  ctx: EvalContext,
  fieldErrors: Record<string, string>,
): string[] {
  const formErrors: string[] = []
  if (validations === undefined) {
    return formErrors
  }
  for (const rule of validations) {
    if (!evaluatePredicate(rule.when, ctx)) {
      continue
    }
    const text =
      evaluateText(rule.message, ctx).trim() || 'Check the form values before continuing.'
    if (rule.fieldKey !== undefined && rule.fieldKey.trim() !== '') {
      if (!(rule.fieldKey in fieldErrors)) {
        fieldErrors[rule.fieldKey] = text
      }
    } else {
      formErrors.push(text)
    }
  }
  return formErrors
}

function collectVisibleCardForms(
  blocks: readonly StackBlock[],
  ctx: EvalContext,
  out: Extract<StackBlock, { kind: 'form' }>[],
): void {
  for (const block of blocks) {
    if (
      'visible' in block &&
      block.visible !== undefined &&
      !evaluatePredicate(block.visible, ctx)
    ) {
      continue
    }
    if (block.kind === 'form') {
      out.push(block)
    } else if (block.kind === 'section') {
      collectVisibleCardForms(block.blocks, ctx, out)
    } else if (block.kind === 'split') {
      collectVisibleCardForms(block.left, ctx, out)
      collectVisibleCardForms(block.right, ctx, out)
    }
  }
}

function collectGuardMissingStateKeys(
  expr: PredicateExpr | undefined,
  ctx: EvalContext,
  out: Set<string>,
): void {
  if (expr === undefined || evaluatePredicate(expr, ctx)) {
    return
  }
  if (expr.op === 'and') {
    for (const clause of expr.clauses) {
      collectGuardMissingStateKeys(clause, ctx, out)
    }
    return
  }
  if (
    expr.op === 'nonEmpty' &&
    typeof expr.value === 'object' &&
    expr.value !== null &&
    '$state' in expr.value
  ) {
    out.add(expr.value.$state)
  }
}

function validateCardFormsForGuard(
  card: StackCard | undefined,
  guardExpr: PredicateExpr | undefined,
  ctx: EvalContext,
): {
  readonly fieldErrors: Record<string, string>
  readonly formErrors: string[]
} {
  const fieldErrors: Record<string, string> = {}
  const formErrors: string[] = []
  if (card === undefined) {
    return { fieldErrors, formErrors }
  }
  const forms: Extract<StackBlock, { kind: 'form' }>[] = []
  collectVisibleCardForms(card.blocks, ctx, forms)
  const missingGuardKeys = new Set<string>()
  collectGuardMissingStateKeys(guardExpr, ctx, missingGuardKeys)
  for (const form of forms) {
    Object.assign(fieldErrors, validateFormFields(form.fields, ctx))
    formErrors.push(...validateFormRules(form.validations, ctx, fieldErrors))
    for (const field of form.fields) {
      if (field.stateKey in fieldErrors || !missingGuardKeys.has(field.stateKey)) {
        continue
      }
      if (field.visible !== undefined && !evaluatePredicate(field.visible, ctx)) {
        continue
      }
      if (field.disabled !== undefined && evaluatePredicate(field.disabled, ctx)) {
        continue
      }
      fieldErrors[field.stateKey] = missingFieldMessage(field)
    }
  }
  return { fieldErrors, formErrors }
}

function actionsRequireFormValidation(actions: readonly StackAction[]): boolean {
  return actions.some(
    (step) =>
      step.type === 'callOrchestration' || step.type === 'runScript' || step.type === 'openE1App',
  )
}

function filterReadOnlyActions(spec: StackSpec, actions: readonly StackAction[]): StackAction[] {
  return actions.filter((action) => {
    if (action.type === 'callOrchestration') {
      return spec.orchestrations[action.binding]?.mode === 'query'
    }
    if (action.type === 'runScript') {
      return spec.scripts?.[action.scriptId]?.mutates !== true
    }
    if (action.type === 'writeTag' || action.type === 'runTransaction') {
      return false
    }
    return true
  })
}

function readCafeOneOverrides(
  e1: EnterpriseOne,
  cafeOneParams: Readonly<Record<string, string>> | undefined,
): Record<string, string> {
  if (cafeOneParams === undefined || e1.readCafeOneInterconnect === undefined) {
    return {}
  }
  const out: Record<string, string> = {}
  for (const [stateKey, interconnectKey] of Object.entries(cafeOneParams)) {
    const val =
      e1.readCafeOneInterconnect(interconnectKey, false) ??
      e1.readCafeOneInterconnect(interconnectKey, true)
    if (val !== undefined && val !== '') {
      out[stateKey] = val
    }
  }
  return out
}

function collectCardUdcs(
  blocks: readonly StackBlock[],
): readonly { readonly sy: string; readonly rt: string }[] {
  const out: { readonly sy: string; readonly rt: string }[] = []
  const seen = new Set<string>()
  const walk = (list: readonly StackBlock[]) => {
    for (const block of list) {
      if (block.kind === 'form') {
        for (const field of block.fields) {
          if (field.udc && field.udc.sy.trim() !== '' && field.udc.rt.trim() !== '') {
            const key = `${field.udc.sy.trim().toUpperCase()}_${field.udc.rt.trim().toUpperCase()}`
            if (!seen.has(key)) {
              seen.add(key)
              out.push({
                sy: field.udc.sy.trim().toUpperCase(),
                rt: field.udc.rt.trim().toUpperCase(),
              })
            }
          }
        }
      } else if (block.kind === 'section') {
        walk(block.blocks)
      } else if (block.kind === 'split') {
        walk(block.left)
        walk(block.right)
      }
    }
  }
  walk(blocks)
  return out
}

function collectCardLiveMetrics(
  blocks: readonly StackBlock[],
): readonly { readonly id: string; readonly watchlistId?: string; readonly widgetId?: string }[] {
  const out: { readonly id: string; readonly watchlistId?: string; readonly widgetId?: string }[] =
    []
  const walk = (list: readonly StackBlock[]) => {
    for (const block of list) {
      if (block.kind === 'metrics') {
        for (const item of block.items) {
          if (item.watchlistId || item.widgetId) {
            out.push({
              id: item.id,
              ...(item.watchlistId ? { watchlistId: item.watchlistId } : {}),
              ...(item.widgetId ? { widgetId: item.widgetId } : {}),
            })
          }
        }
      } else if (block.kind === 'section') {
        walk(block.blocks)
      } else if (block.kind === 'split') {
        walk(block.left)
        walk(block.right)
      }
    }
  }
  walk(blocks)
  return out
}

function extractNumericWidgetValue(reply: unknown): number {
  if (typeof reply === 'number' && Number.isFinite(reply)) {
    return reply
  }
  if (typeof reply !== 'object' || reply === null) {
    return 0
  }
  const record = reply as Record<string, unknown>
  for (const key of ['value', 'count', 'total', 'records']) {
    const raw = record[key]
    if (typeof raw === 'number' && Number.isFinite(raw)) {
      return raw
    }
    if (typeof raw === 'string' && raw.trim() !== '' && Number.isFinite(Number(raw))) {
      return Number(raw)
    }
  }
  return 0
}

async function invokeFormServiceBinding(
  e1: EnterpriseOne,
  binding: OrchestrationBinding,
  resolvedInputs: Readonly<Record<string, unknown>>,
): Promise<unknown> {
  const fs = binding.formService
  if (fs === undefined) {
    return {}
  }
  const formActions: FormServiceCommand[] = []
  for (const [inputKey, controlId] of Object.entries(fs.controlMap ?? {})) {
    const val = resolvedInputs[inputKey]
    if (val !== undefined && val !== null) {
      formActions.push({
        command: 'SetControlValue',
        controlID: controlId,
        value: formatDisplayValue(val),
      })
    }
  }
  if (fs.submitControlId?.trim()) {
    formActions.push({ command: 'DoAction', controlID: fs.submitControlId.trim() })
  }
  const result = await callAisFormService(e1.client, {
    formName: fs.formName,
    version: fs.version,
    formServiceAction: fs.formServiceAction,
    formActions: formActions.length > 0 ? formActions : undefined,
    returnControlIDs: fs.returnControlIDs,
    maxPageSize: fs.maxPageSize !== undefined ? String(fs.maxPageSize) : undefined,
  })
  const allErrors = [...result.errors, ...result.sysErrors]
  if (allErrors.length > 0) {
    return {
      jde__status: 'ERROR',
      message: allErrors.map((e) => e.description || e.title).join('; '),
      formErrors: allErrors,
      fields: result.fields,
      rows: result.rows,
    }
  }
  return {
    jde__status: 'SUCCESS',
    title: result.title,
    fields: result.fields,
    rows: result.rows,
    warnings: result.warnings,
  }
}

function invokeBindingPayload(
  e1: EnterpriseOne,
  binding: OrchestrationBinding,
  resolvedInputs: Readonly<Record<string, unknown>>,
  payload: ReturnType<typeof buildOrchestrationPayload>,
): Promise<unknown> {
  if (binding.formService !== undefined) {
    return invokeFormServiceBinding(e1, binding, resolvedInputs)
  }
  if (binding.dataService !== undefined && binding.mode === 'query') {
    if (e1.client.callAISService === undefined) {
      return Promise.reject(
        new Error('AIS Data Service (/dataservice.ais) is not exposed in this environment.'),
      )
    }
    return e1.client.callAISService(
      AIS_DATA_SERVICE,
      buildDataServicePayload(binding.dataService, resolvedInputs),
      { version: SERVICE_VERSION_2 },
    )
  }
  return e1.client.invoke(binding.name, payload)
}

function validatePdfBytes(bytes: Uint8Array): string | undefined {
  if (bytes.byteLength < 64) {
    return 'This PDF file is empty or incomplete and cannot be previewed inline.'
  }
  const head = new TextDecoder('latin1').decode(bytes.subarray(0, 16))
  if (!head.startsWith('%PDF-')) {
    return 'This attachment is not a valid PDF document.'
  }
  const body = new TextDecoder('latin1').decode(bytes)
  if (!body.includes('%%EOF') || (!body.includes('/Root') && !body.includes('/Catalog'))) {
    return 'This PDF file is missing required document structure and cannot be previewed inline.'
  }
  return undefined
}

function isNotFoundAttachmentError(caught: unknown): boolean {
  const msg = caught instanceof Error ? caught.message : String(caught)
  return /404|not found|no media object|does not exist/i.test(msg)
}

function withClearedAttachmentPreview(
  state: Readonly<Record<string, unknown>>,
  stateKey: string,
  value: unknown,
): Record<string, unknown> {
  const next: Record<string, unknown> = { ...state, [stateKey]: value }
  delete next[`__mo_preview_${stateKey}`]
  delete next[`__mo_modal_${stateKey}`]
  return next
}

function clearStaleSelectionsForStateKey(
  state: Readonly<Record<string, unknown>>,
  targetStateKey: string,
  spec: StackSpec | undefined,
): Record<string, unknown> {
  if (spec === undefined) {
    return { ...state }
  }
  const next: Record<string, unknown> = { ...state }
  for (const card of spec.cards) {
    for (const block of card.blocks) {
      if (block.kind === 'table' && block.rowsPath === targetStateKey) {
        delete next[`__selected_${block.id}`]
      }
    }
  }
  return next
}

function readFileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      const raw = typeof reader.result === 'string' ? reader.result : ''
      const comma = raw.indexOf(',')
      resolve(comma >= 0 ? raw.slice(comma + 1) : raw)
    }
    reader.onerror = () => reject(new Error(`Could not read file "${file.name}".`))
    reader.readAsDataURL(file)
  })
}

const DEFAULT_ATTACHMENT_EXTENSIONS: readonly string[] = [
  '.pdf',
  '.png',
  '.jpg',
  '.jpeg',
  '.xlsx',
  '.csv',
  '.txt',
]

function validateBinaryAttachment(
  file: File,
  acceptedFileTypes?: readonly string[],
  maxFileSizeMb = 5,
): string | undefined {
  const maxBytes = Math.max(1, maxFileSizeMb) * 1024 * 1024
  if (file.size > maxBytes) {
    return `"${file.name}" is larger than the ${maxFileSizeMb} MB attachment limit.`
  }
  const allowed =
    acceptedFileTypes && acceptedFileTypes.length > 0
      ? acceptedFileTypes
      : DEFAULT_ATTACHMENT_EXTENSIONS
  const lower = file.name.toLowerCase()
  if (!allowed.some((ext) => lower.endsWith(ext.trim().toLowerCase()))) {
    return `"${file.name}" is not an allowed file type (${allowed.join(', ')}).`
  }
  return undefined
}

export class StackSession {
  #spec: StackSpec | undefined
  #e1: EnterpriseOne | undefined
  #onChange: () => void
  #env: StackRuntimeEnv
  #activeSpecId = ''
  #activeUrlSearch: string | undefined
  #activeRoles: readonly string[] | undefined
  #currentCardId = ''
  #drawerCardId: string | undefined
  #state: Record<string, unknown> = {}
  #fieldErrors: Record<string, string> = {}
  #formErrors: string[] = []
  #lastResponse: unknown
  #busy = false
  #dirty = false
  #activity: ActivityLogEntry[] = []
  #activitySeq = 0
  #bulkProgress: BulkRunProgress | undefined
  #bulkSummary: BulkRunSummary | undefined
  #recoveredBulk: BulkLedgerRecord | undefined
  #pendingReconcile: MutationCheckpoint | undefined
  #reconcileCheck: ReconcileCheckState = INITIAL_RECONCILE_CHECK
  #offlineQueue: readonly OfflineQueueEntry[] = []
  #journalRuns: readonly JournalRunRecord[] = []
  #txSeq = 0
  #activePdfPreview: ActivePdfPreview | undefined
  #notice: ExecutionNotice | undefined
  #pendingConfirm: PendingConfirmation | undefined
  #lastRefreshedAt: number | undefined
  #tableBaselines = new Map<string, readonly unknown[]>()
  #editedTableRows = new Map<string, Set<number>>()
  #nextPageLinks = new Map<string, { readonly bindingKey: string; readonly href: string }>()
  #resourceCache: ResourceCache = createResourceCache({ maxEntries: 120 })
  #tagBridge: StackTagBridge | undefined
  #tagUnsub: (() => void) | undefined
  #signalUnsub: (() => void) | undefined
  #cafeOneUnsub: (() => void) | undefined
  readonly #previewBlobUrls = new Map<string, string>()

  #revokePreviewBlobUrl(stateKey: string): void {
    const prev = this.#previewBlobUrls.get(stateKey)
    if (prev !== undefined) {
      this.#previewBlobUrls.delete(stateKey)
      if (typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
        URL.revokeObjectURL(prev)
      }
    }
  }
  #resourceSignatures = new Map<string, string>()
  #resourceGen = new Map<string, number>()
  #gatewayConnectedOverride: boolean | undefined
  #fsm: SessionFsmSnapshot = stackSessionFSM.getInitialSnapshot()
  #runSeq = 0
  #disposed = false

  constructor(onChange: () => void, runtimeEnv?: StackRuntimeEnv) {
    this.#onChange = () => {
      if (!this.#disposed) {
        onChange()
      }
    }
    this.#env = runtimeEnv ?? defaultStackRuntimeEnv()
    this.setTagBridge(this.#env.tagBridge)
    this.#bindSignalBridge()
  }

  /** Returns the declared `spec.approvals` policies for the active StackSpec. */
  get activeApprovals(): StackSpec['approvals'] {
    return this.#spec?.approvals
  }

  #bindSignalBridge(): void {
    this.#signalUnsub?.()
    this.#signalUnsub = undefined
    const bridge = this.#env.signalBridge
    if (bridge === undefined) {
      return
    }
    this.#signalUnsub = bridge.subscribe((signalKey, sample) => {
      if (this.#disposed || this.#spec === undefined) {
        return
      }
      const sig = this.#spec.signals?.[signalKey]
      if (sig === undefined || sig.source !== 'gatewayStream') {
        return
      }
      if (sig.requireGoodQuality !== false && sample.quality !== 'good') {
        return
      }
      const targetKey = sig.targetStateKey?.trim() || signalKey
      this.#state = { ...this.#state, [targetKey]: sample.value }
      this.#onChange()
      this.#evaluateReactiveResources()
    })
  }

  #transitionPhase(event: SessionControlEvent): void {
    this.#fsm = transitionSessionFsm(this.#fsm, event)
  }

  #promptConfirm(options: {
    readonly title: string
    readonly message: string
    readonly actionLabel: string
    readonly run: () => Promise<boolean | void>
    readonly remaining?: readonly StackAction[] | undefined
    readonly item?: Record<string, unknown> | undefined
  }): void {
    this.#transitionPhase({ type: 'PROMPT_CONFIRM' })
    this.#pendingConfirm = {
      title: options.title,
      message: options.message,
      actionLabel: options.actionLabel,
      onConfirm: () => {
        this.#pendingConfirm = undefined
        this.#transitionPhase({ type: 'CANCEL_CONFIRM' })
        this.#onChange()
        void (async () => {
          const ok = await options.run()
          if (ok === true && options.remaining !== undefined && options.remaining.length > 0) {
            await this.runActions(options.remaining, options.item)
          }
        })()
      },
    }
    this.#onChange()
  }

  async #withCloseGuard<T>(mutates: boolean, fn: () => Promise<T>): Promise<T> {
    if (!mutates) {
      return fn()
    }
    this.#e1?.setCloseGuard?.(false)
    try {
      return await fn()
    } finally {
      this.#e1?.setCloseGuard?.(true)
    }
  }

  #preflightMutationGate(options: {
    readonly label: string
    readonly orchestration: string
    readonly mode: ActivityLogEntry['mode']
    readonly tagFaults?: readonly TagQualityFault[] | undefined
  }): boolean {
    if (this.#blockIfReconcilePending(options.label)) {
      this.#transitionPhase({ type: 'REQUIRE_RECONCILE' })
      return false
    }
    if (!this.#isGatewayConnected()) {
      const guidance =
        'Gateway connection lost — mutations are disabled until the Ignition Gateway reconnects.'
      this.#recordActivity({
        orchestration: options.orchestration,
        label: options.label,
        mode: options.mode,
        status: 'failure',
        durationMs: 0,
        message: guidance,
        inputsSummary: '(blocked: gateway disconnected)',
      })
      this.#notice = {
        status: 'failure',
        headline: 'Gateway connection lost — mutations disabled',
        guidance,
      }
      this.#onChange()
      return false
    }
    const faults = options.tagFaults ?? []
    if (faults.length > 0) {
      const summary = faults.map((f) => `${f.label} (${f.quality.toUpperCase()})`).join(', ')
      const guidance = `Blocked "${options.label}" because required PLC tags are not Good quality: ${summary}. Wait for OPC-UA quality to return to Good before retrying.`
      this.#recordActivity({
        orchestration: options.orchestration,
        label: options.label,
        mode: options.mode,
        status: 'failure',
        durationMs: 0,
        message: guidance,
        inputsSummary: `(blocked: bad tag quality — ${summary})`,
      })
      this.#notice = {
        status: 'failure',
        headline: 'PLC tag quality fault — write blocked',
        guidance,
      }
      this.#onChange()
      return false
    }
    return true
  }

  /** Attaches or swaps an OPC-UA / PLC tag bridge without losing unsaved session state. */
  setTagBridge(bridge: StackTagBridge | undefined): void {
    if (this.#tagBridge === bridge) {
      return
    }
    this.#tagUnsub?.()
    this.#tagUnsub = undefined
    this.#tagBridge = bridge
    if (bridge !== undefined) {
      this.#tagUnsub = bridge.subscribe(() => {
        this.#onChange()
      })
    }
  }

  /** Synchronizes Gateway connectivity during render without triggering a nested re-render. */
  syncGatewayConnected(connected: boolean | undefined): void {
    this.#gatewayConnectedOverride = connected
  }

  /** Overrides Ignition Gateway connection state (used by Studio HMI simulator & Perspective bridge). */
  setGatewayConnected(connected: boolean | undefined): void {
    if (this.#gatewayConnectedOverride === connected) {
      return
    }
    this.#gatewayConnectedOverride = connected
    this.#onChange()
  }

  #isGatewayConnected(): boolean {
    if (this.#gatewayConnectedOverride !== undefined) {
      return this.#gatewayConnectedOverride
    }
    return this.#env.isGatewayConnected ? this.#env.isGatewayConnected() : true
  }

  #tagSnapshot(): TagSnapshot {
    return this.#tagBridge ? this.#tagBridge.getSnapshot() : {}
  }

  /** Invalidates all in-flight calls and stops further state updates when the frame unmounts. */
  dispose(): void {
    this.#disposed = true
    this.#runSeq += 1
    this.#tagUnsub?.()
    this.#tagUnsub = undefined
    this.#signalUnsub?.()
    this.#signalUnsub = undefined
    this.#cafeOneUnsub?.()
    this.#cafeOneUnsub = undefined
    for (const key of this.#previewBlobUrls.keys()) {
      this.#revokePreviewBlobUrl(key)
    }
  }

  get snapshot(): StackSessionSnapshot {
    const tags = this.#tagSnapshot()
    return {
      activeSpecId: this.#activeSpecId,
      currentCardId: this.#currentCardId,
      drawerCardId: this.#drawerCardId,
      state: this.#state,
      fieldErrors: this.#fieldErrors,
      formErrors: this.#formErrors,
      lastResponse: this.#lastResponse,
      busy: this.#busy,
      dirty: this.#dirty,
      activity: this.#activity,
      bulkProgress: this.#bulkProgress,
      bulkSummary: this.#bulkSummary,
      recoveredBulk: this.#recoveredBulk,
      pendingReconcile: this.#pendingReconcile,
      reconcileCheck: this.#reconcileCheck,
      offlineQueue: this.#offlineQueue,
      journalRuns: this.#journalRuns,
      activePdfPreview: this.#activePdfPreview,
      notice: this.#notice,
      pendingConfirm: this.#pendingConfirm,
      lastRefreshedAt: this.#lastRefreshedAt,
      editedTableRows: Object.fromEntries(
        [...this.#editedTableRows.entries()].map(([path, indices]) => [
          path,
          [...indices].sort((a, b) => a - b),
        ]),
      ),
      dirtyTablePaths: [...this.#tableBaselines.keys()],
      tags,
      badQualityTags: this.#spec !== undefined ? findBadQualityDeclaredTags(this.#spec, tags) : [],
      gatewayConnected: this.#isGatewayConnected(),
      sessionPhase:
        this.#pendingReconcile !== undefined ? 'reconciling' : sessionPhaseOf(this.#fsm),
    }
  }

  /** Synchronizes spec/host without firing side effects during render; returns true when spec reset. */
  sync(
    spec: StackSpec,
    enterpriseOne: EnterpriseOne,
    urlSearch?: string,
    roles?: readonly string[],
  ): boolean {
    this.#e1 = enterpriseOne
    this.#spec = spec
    this.#activeRoles = roles
    if (this.#activeSpecId === spec.meta.id && this.#activeUrlSearch === urlSearch) {
      if (!spec.cards.some((card) => card.id === this.#currentCardId)) {
        this.#currentCardId = spec.initialCard
      }
      if (
        this.#drawerCardId !== undefined &&
        !spec.cards.some((card) => card.id === this.#drawerCardId)
      ) {
        this.#drawerCardId = undefined
      }
      for (const [key, val] of Object.entries(spec.initialState)) {
        if (!(key in this.#state)) {
          this.#state = { ...this.#state, [key]: val }
        }
      }
      return false
    }
    this.#activeSpecId = spec.meta.id
    this.#activeUrlSearch = urlSearch
    this.#currentCardId = spec.initialCard
    this.#drawerCardId = undefined
    const cafeOneOverrides = this.#readInitialCafeOneOverrides(enterpriseOne, spec)
    const urlOverrides = readAllowedUrlParams(urlSearch, spec.urlParams)
    this.#state = { ...spec.initialState, ...cafeOneOverrides, ...urlOverrides }
    this.#bindCafeOneSubscription(spec, enterpriseOne)
    this.#resourceSignatures.clear()
    this.#resourceGen.clear()
    this.#resourceCache.clear()
    this.#fieldErrors = {}
    this.#formErrors = []
    this.#lastResponse = undefined
    this.#busy = false
    this.#dirty = false
    this.#activity = []
    this.#bulkProgress = undefined
    this.#bulkSummary = undefined
    this.#recoveredBulk = undefined
    this.#pendingReconcile = undefined
    this.#reconcileCheck = INITIAL_RECONCILE_CHECK
    this.#offlineQueue = []
    this.#journalRuns = []
    this.#activePdfPreview = undefined
    this.#notice = undefined
    this.#pendingConfirm = undefined
    this.#lastRefreshedAt = undefined
    this.#tableBaselines.clear()
    this.#editedTableRows.clear()
    this.#nextPageLinks.clear()
    this.#fsm = stackSessionFSM.getInitialSnapshot()
    this.#runSeq += 1
    return true
  }

  startCurrentCard(): void {
    if (this.#spec !== undefined) {
      const specId = this.#spec.meta.id
      const expectedSeq = this.#runSeq
      const syncCheckpoint = readMutationCheckpoint(specId, this.#env)
      if (syncCheckpoint !== undefined) {
        this.#pendingReconcile = syncCheckpoint
        this.#reconcileCheck = INITIAL_RECONCILE_CHECK
        this.#onChange()
      } else {
        void this.#checkAsyncMutationCheckpoint(specId, expectedSeq)
      }
      void this.#checkBulkRecovery(specId, expectedSeq)
      void this.#hydrateOfflineQueue(specId, expectedSeq)
      void this.#hydrateJournalRuns(specId, expectedSeq)
      this.#triggerOnEnter(this.#spec, this.#currentCardId)
      this.#hydrateCardServices(this.#spec, this.#currentCardId)
      this.#evaluateReactiveResources()
    }
  }

  #readInitialCafeOneOverrides(
    enterpriseOne: EnterpriseOne,
    spec: StackSpec,
  ): Record<string, string> {
    const overrides: Record<string, string> = {
      ...readCafeOneOverrides(enterpriseOne, spec.cafeOneParams),
    }
    const reader = enterpriseOne.readCafeOneInterconnect
    if (reader === undefined) {
      return overrides
    }
    for (const [sigId, sig] of Object.entries(spec.signals ?? {})) {
      if (sig.source !== 'cafeone') {
        continue
      }
      const lookupKey = sig.key?.trim() || sigId
      const targetKey = sig.targetStateKey?.trim() || sigId
      const val = reader(lookupKey)
      if (val !== undefined && val !== '') {
        overrides[targetKey] = val
      }
    }
    return overrides
  }

  #bindCafeOneSubscription(spec: StackSpec, enterpriseOne: EnterpriseOne): void {
    this.#cafeOneUnsub?.()
    this.#cafeOneUnsub = undefined
    const hasCafeOneBindings =
      Object.keys(spec.cafeOneParams ?? {}).length > 0 ||
      Object.values(spec.signals ?? {}).some((sig) => sig.source === 'cafeone')
    if (!hasCafeOneBindings || enterpriseOne.subscribeCafeOneInterconnect === undefined) {
      return
    }
    this.#cafeOneUnsub = enterpriseOne.subscribeCafeOneInterconnect((params) => {
      if (this.#disposed || this.#spec === undefined) {
        return
      }
      const patch = computeCafeOneSignalPatch(this.#spec, params, this.#state)
      if (patch === undefined) {
        return
      }
      this.#state = patch.nextState
      this.#onChange()
      this.#evaluateReactiveResources()
    })
  }

  #activeCardIds(): Set<string> {
    const ids = new Set<string>()
    if (this.#currentCardId !== '') {
      ids.add(this.#currentCardId)
    }
    if (this.#drawerCardId !== undefined) {
      ids.add(this.#drawerCardId)
    }
    return ids
  }

  /** Forces declared reactive resources to re-fetch immediately. */
  invalidateResources(resourceIds?: readonly string[]): void {
    if (resourceIds === undefined) {
      this.#resourceSignatures.clear()
      this.#resourceCache.invalidate('res:')
      this.#resourceCache.invalidate('mo:')
    } else {
      for (const id of resourceIds) {
        this.#resourceSignatures.delete(id)
        this.#resourceCache.invalidate(`res:${id}:`)
      }
    }
    this.#evaluateReactiveResources()
  }

  #evaluateReactiveResources(): void {
    const spec = this.#spec
    const e1 = this.#e1
    if (this.#disposed || spec === undefined || e1 === undefined) {
      return
    }
    const activeCards = this.#activeCardIds()
    const ctx = this.context()
    for (const plan of evaluateReactiveResources(spec, ctx, activeCards)) {
      if (this.#resourceSignatures.get(plan.id) === plan.signature) {
        continue
      }
      this.#resourceSignatures.set(plan.id, plan.signature)
      const gen = (this.#resourceGen.get(plan.id) ?? 0) + 1
      this.#resourceGen.set(plan.id, gen)
      if (plan.enabled) {
        void this.#runReactiveResource(spec, e1, plan, gen, this.#runSeq)
      }
    }
    for (const plan of collectAutoLoadAttachments(spec, ctx, activeCards)) {
      const sigKey = `auto:${plan.blockId}`
      if (this.#resourceSignatures.get(sigKey) === plan.signature) {
        continue
      }
      this.#resourceSignatures.set(sigKey, plan.signature)
      const gen = (this.#resourceGen.get(sigKey) ?? 0) + 1
      this.#resourceGen.set(sigKey, gen)
      void this.#runAutoLoadAttachment(spec, e1, plan, sigKey, gen, this.#runSeq)
    }
  }

  async #loadCachedMediaObjectBundle(
    e1: EnterpriseOne,
    structure: string,
    keyValues: readonly string[],
  ): Promise<{
    readonly text: string
    readonly attachments: readonly {
      readonly sequence: number
      readonly name: string
      readonly type: string
      readonly url?: string | undefined
    }[]
  }> {
    const moCacheKey = `mo:${structure}:${keyValues.join('|')}`
    return this.#resourceCache.load(moCacheKey, async () => {
      const [text, items] = await Promise.all([
        getMediaObjectText(e1.client, structure, keyValues).catch(() => ''),
        listMediaObjects(e1.client, structure, keyValues).catch(() => []),
      ])
      return {
        text,
        attachments: items.map((item) => ({
          sequence: item.sequence,
          name: item.name,
          type: item.type,
          url: item.link,
        })),
      }
    })
  }

  #applyReactiveResourceFailure(
    binding: OrchestrationBinding,
    caught: unknown,
    startedAt: number,
    inputs: Readonly<Record<string, unknown>>,
  ): void {
    const isUnknown = caught instanceof OutcomeUnknownError
    const status = isUnknown ? 'unknown' : 'failure'
    const message = caught instanceof Error ? caught.message : String(caught)
    this.#notice = {
      status,
      headline: isUnknown ? `${binding.label} unconfirmed` : `${binding.label} failed`,
      guidance: message,
    }
    this.#recordActivity({
      orchestration: binding.name,
      label: binding.label,
      mode: binding.mode,
      status,
      durationMs: Math.max(0, this.#env.now() - startedAt),
      message,
      inputsSummary: summarizeInputs(inputs),
    })
    this.#onChange()
  }

  async #runReactiveMediaObject(
    e1: EnterpriseOne,
    plan: Extract<ReactiveResourcePlan, { kind: 'mediaObject' }>,
    gen: number,
    myRun: number,
  ): Promise<void> {
    try {
      const moValue = await this.#loadCachedMediaObjectBundle(e1, plan.structure, plan.keyValues)
      if (this.#disposed || myRun !== this.#runSeq || this.#resourceGen.get(plan.id) !== gen) {
        return
      }
      this.#state = withClearedAttachmentPreview(this.#state, plan.targetStateKey, moValue)
      this.#onChange()
    } catch {
      // Background media-object auto-loads never corrupt operator state.
    }
  }

  async #fetchClassifiedReactiveQuery(
    e1: EnterpriseOne,
    binding: OrchestrationBinding,
    inputs: Readonly<Record<string, unknown>>,
    resCacheKey: string,
  ): Promise<unknown> {
    const payload = buildOrchestrationPayload(binding, inputs)
    return this.#resourceCache.load(resCacheKey, async () => {
      const reply = await invokeBindingPayload(e1, binding, inputs, payload)
      const outcome = classifyJdeOutcome(reply)
      if (outcome.status === 'failure') {
        throw new Error(outcome.message ?? `${binding.label} returned an error from JD Edwards.`)
      }
      if (outcome.status === 'unknown') {
        throw new OutcomeUnknownError(
          outcome.message ?? `${binding.label} returned an unconfirmed response from JD Edwards.`,
        )
      }
      return extractResult(binding, reply)
    })
  }

  async #runReactiveResource(
    spec: StackSpec,
    e1: EnterpriseOne,
    plan: ReactiveResourcePlan,
    gen: number,
    myRun: number,
  ): Promise<void> {
    if (plan.kind === 'mediaObject') {
      await this.#runReactiveMediaObject(e1, plan, gen, myRun)
      return
    }
    const binding = spec.orchestrations[plan.binding]
    if (binding === undefined || binding.mode !== 'query') {
      return
    }
    const resCacheKey = `res:${plan.id}:${plan.signature}`
    const cachedExtracted = this.#resourceCache.get<unknown>(resCacheKey)
    if (cachedExtracted !== undefined) {
      const baseState = clearStaleSelectionsForStateKey(this.#state, plan.targetStateKey, spec)
      this.#state = { ...baseState, [plan.targetStateKey]: cachedExtracted }
      this.#onChange()
      return
    }
    const startedAt = this.#env.now()
    try {
      const extracted = await this.#fetchClassifiedReactiveQuery(
        e1,
        binding,
        plan.resolvedInputs,
        resCacheKey,
      )
      if (this.#disposed || myRun !== this.#runSeq || this.#resourceGen.get(plan.id) !== gen) {
        return
      }
      const baseState = clearStaleSelectionsForStateKey(this.#state, plan.targetStateKey, spec)
      this.#state = { ...baseState, [plan.targetStateKey]: extracted }
      this.#recordActivity({
        orchestration: binding.name,
        label: binding.label,
        mode: binding.mode,
        status: 'success',
        durationMs: Math.max(0, this.#env.now() - startedAt),
        message: 'Loaded reactive resource.',
        inputsSummary: summarizeInputs(plan.resolvedInputs),
      })
      this.#onChange()
    } catch (caught: unknown) {
      if (this.#disposed || myRun !== this.#runSeq || this.#resourceGen.get(plan.id) !== gen) {
        return
      }
      this.#applyReactiveResourceFailure(binding, caught, startedAt, plan.resolvedInputs)
    }
  }

  async #runAutoLoadAttachment(
    spec: StackSpec,
    e1: EnterpriseOne,
    plan: AutoLoadAttachmentPlan,
    sigKey: string,
    gen: number,
    myRun: number,
  ): Promise<void> {
    try {
      if (plan.kind === 'native') {
        const moValue = await this.#loadCachedMediaObjectBundle(e1, plan.structure, plan.keyValues)
        if (this.#disposed || myRun !== this.#runSeq || this.#resourceGen.get(sigKey) !== gen) {
          return
        }
        this.#state = withClearedAttachmentPreview(this.#state, plan.stateKey, moValue)
        this.#onChange()
        return
      }
      const binding = spec.orchestrations[plan.binding]
      if (binding === undefined || binding.mode !== 'query') {
        return
      }
      const payload = buildOrchestrationPayload(binding, plan.resolvedInputs)
      const reply = await invokeBindingPayload(e1, binding, plan.resolvedInputs, payload)
      if (this.#disposed || myRun !== this.#runSeq || this.#resourceGen.get(sigKey) !== gen) {
        return
      }
      this.#state = withClearedAttachmentPreview(
        this.#state,
        plan.stateKey,
        extractResult(binding, reply),
      )
      this.#onChange()
    } catch {
      // Auto-loaded attachment panels stay interactive for manual Refresh on transient failure.
    }
  }

  async #hydrateJournalRuns(specId: string, expectedSeq: number): Promise<void> {
    const recovered = await recoverInterruptedRunsAsync(specId, this.#env)
    if (this.#disposed || this.#activeSpecId !== specId || this.#runSeq !== expectedSeq) {
      return
    }
    this.#journalRuns = recovered
    if (recovered.some((run) => run.status === 'paused_unconfirmed')) {
      this.#notice = {
        status: 'unknown',
        headline: 'Unconfirmed transaction step requires review',
        guidance:
          'A multi-step transaction was interrupted while a step was in flight. Verify in JD Edwards before continuing or retrying.',
      }
    }
    this.#onChange()
  }

  #buildTransactionHooks(
    spec: StackSpec,
    transaction: NonNullable<StackSpec['transactions']>[string],
    e1: EnterpriseOne,
  ) {
    const blobStore = resolveBlobStore(this.#env)
    return {
      spec,
      transaction,
      e1,
      env: this.#env,
      blobStore,
      getEvalContext: (stepOutputs: Readonly<Record<string, unknown>>) => ({
        ...this.context(),
        steps: stepOutputs,
      }),
      invokeStepBinding: async (
        binding: OrchestrationBinding,
        resolvedInputs: Readonly<Record<string, unknown>>,
      ) => {
        const payload = buildOrchestrationPayload(binding, resolvedInputs)
        const reply = await this.#withCloseGuard(binding.mode === 'mutation', () =>
          invokeBindingPayload(e1, binding, resolvedInputs, payload),
        )
        return { reply, extracted: extractResult(binding, reply) }
      },
      onApplyTargetState: (stateKey: string, value: unknown) => {
        this.#state = { ...this.#state, [stateKey]: value }
      },
      onRunUpdated: (_run: JournalRunRecord, activeRuns: readonly JournalRunRecord[]) => {
        this.#journalRuns = activeRuns
        this.#onChange()
      },
    }
  }

  #reportJournalRunResult(run: JournalRunRecord): void {
    if (run.status === 'completed') {
      this.#notice = {
        status: 'success',
        headline: `Completed ${run.label}`,
        guidance: `All ${run.steps.length} transaction steps succeeded in EnterpriseOne.`,
      }
      this.invalidateResources()
    } else if (run.status === 'paused_failed') {
      const step = run.steps[run.currentStepIndex]
      this.#notice = {
        status: 'failure',
        headline: `${run.label} paused at step ${run.currentStepIndex + 1}`,
        guidance:
          step?.message ??
          'Correct inputs and click Resume to continue without re-running earlier steps.',
      }
    } else if (run.status === 'paused_unconfirmed') {
      const step = run.steps[run.currentStepIndex]
      this.#notice = {
        status: 'unknown',
        headline: `${run.label} has an unconfirmed step`,
        guidance: step?.message ?? 'Verify in JD Edwards before confirming or retrying this step.',
      }
    }
  }

  #isOfflineForTransaction(forceOfflineQueue: boolean | undefined): boolean {
    if (forceOfflineQueue === true) {
      return true
    }
    return typeof navigator !== 'undefined' && navigator.onLine === false
  }

  /** Runs (or queues offline) a declared durable multi-step `StackSpec.transactions` Saga. */
  async runTransaction(
    transactionId: string,
    options?: { readonly forceOfflineQueue?: boolean | undefined },
  ): Promise<JournalRunRecord | undefined> {
    const spec = this.#spec
    const e1 = this.#e1
    const tx = spec?.transactions?.[transactionId]
    if (this.#disposed || spec === undefined || e1 === undefined || tx === undefined) {
      return undefined
    }
    const blobRefs = await stageTransactionBlobs(tx, this.#state, resolveBlobStore(this.#env))
    const runId = `tx_${this.#env.now()}_${++this.#txSeq}`
    if (this.#isOfflineForTransaction(options?.forceOfflineQueue) && tx.offlineQueueable === true) {
      return this.#queueTransactionOffline(spec, transactionId, tx, runId, blobRefs)
    }
    if (
      !this.#preflightMutationGate({
        label: tx.label,
        orchestration: transactionId,
        mode: 'mutation',
      })
    ) {
      return undefined
    }
    return this.#executeTransactionNow(spec, transactionId, tx, e1, runId, blobRefs)
  }

  async #queueTransactionOffline(
    spec: StackSpec,
    transactionId: string,
    tx: NonNullable<StackSpec['transactions']>[string],
    runId: string,
    blobRefs: readonly import('./mutation-journal.ts').JournalBlobRef[],
  ): Promise<JournalRunRecord> {
    const queued = buildNewJournalRun({
      runId,
      specId: spec.meta.id,
      transactionId,
      transaction: tx,
      blobRefs,
      initialStatus: 'queued',
      now: this.#env.now(),
    })
    this.#journalRuns = await upsertJournalRunAsync(queued, this.#env)
    this.#notice = {
      status: 'success',
      headline: `Queued ${tx.label} offline`,
      guidance: `Saved ${tx.steps.length} step(s) and ${blobRefs.length} attachment(s) locally for sync when back online.`,
    }
    this.#onChange()
    return queued
  }

  async #executeTransactionNow(
    spec: StackSpec,
    transactionId: string,
    tx: NonNullable<StackSpec['transactions']>[string],
    e1: EnterpriseOne,
    runId: string,
    blobRefs: readonly import('./mutation-journal.ts').JournalBlobRef[],
  ): Promise<JournalRunRecord> {
    this.#busy = true
    this.#onChange()
    try {
      const initial = buildNewJournalRun({
        runId,
        specId: spec.meta.id,
        transactionId,
        transaction: tx,
        blobRefs,
        initialStatus: 'running',
        now: this.#env.now(),
      })
      const finalRun = await executeJournalRun(initial, this.#buildTransactionHooks(spec, tx, e1))
      this.#reportJournalRunResult(finalRun)
      return finalRun
    } finally {
      this.#busy = false
      this.#onChange()
    }
  }

  /** Resumes a paused failed transaction strictly from its failed step without re-running prior steps. */
  async resumeJournalRun(runId: string): Promise<JournalRunRecord | undefined> {
    const spec = this.#spec
    const e1 = this.#e1
    const run = this.#journalRuns.find((entry) => entry.runId === runId)
    const tx = run !== undefined ? spec?.transactions?.[run.transactionId] : undefined
    if (
      this.#disposed ||
      spec === undefined ||
      e1 === undefined ||
      run === undefined ||
      tx === undefined ||
      run.status !== 'paused_failed'
    ) {
      return undefined
    }
    this.#busy = true
    this.#onChange()
    try {
      const finalRun = await executeJournalRun(
        { ...run, status: 'running', updatedAt: this.#env.now() },
        this.#buildTransactionHooks(spec, tx, e1),
      )
      this.#reportJournalRunResult(finalRun)
      return finalRun
    } finally {
      this.#busy = false
      this.#onChange()
    }
  }

  #buildResolvedUnconfirmedRun(
    run: JournalRunRecord,
    resolution: 'confirmed-succeeded' | 'explicit-retry',
    confirmedOutput?: unknown,
  ): JournalRunRecord {
    const step = run.steps[run.currentStepIndex]
    if (resolution === 'confirmed-succeeded' && step !== undefined) {
      const stepOutputs =
        confirmedOutput !== undefined
          ? { ...run.stepOutputs, [step.stepId]: confirmedOutput }
          : run.stepOutputs
      return updateJournalStep(
        run,
        run.currentStepIndex,
        { status: 'succeeded', message: 'Confirmed in JD Edwards by operator.' },
        { status: 'running', currentStepIndex: run.currentStepIndex + 1, stepOutputs },
        this.#env.now(),
      )
    }
    return updateJournalStep(
      run,
      run.currentStepIndex,
      { status: 'pending', message: 'Operator confirmed absent in JDE; retrying step.' },
      { status: 'running' },
      this.#env.now(),
    )
  }

  /** Resolves an unconfirmed step after the operator checks JD Edwards (`confirmed-succeeded` or `explicit-retry`). */
  async resolveUnconfirmedJournalStep(
    runId: string,
    resolution: 'confirmed-succeeded' | 'explicit-retry',
    confirmedOutput?: unknown,
  ): Promise<JournalRunRecord | undefined> {
    const spec = this.#spec
    const e1 = this.#e1
    const run = this.#journalRuns.find((entry) => entry.runId === runId)
    const tx = run !== undefined ? spec?.transactions?.[run.transactionId] : undefined
    if (
      this.#disposed ||
      spec === undefined ||
      e1 === undefined ||
      run === undefined ||
      tx === undefined ||
      run.status !== 'paused_unconfirmed'
    ) {
      return undefined
    }
    const nextRun = this.#buildResolvedUnconfirmedRun(run, resolution, confirmedOutput)
    this.#busy = true
    this.#onChange()
    try {
      const finalRun = await executeJournalRun(nextRun, this.#buildTransactionHooks(spec, tx, e1))
      this.#reportJournalRunResult(finalRun)
      return finalRun
    } finally {
      this.#busy = false
      this.#onChange()
    }
  }

  /** Discards a paused or queued transaction and deletes any un-uploaded staged blobs. */
  async discardJournalRun(runId: string): Promise<void> {
    const run = this.#journalRuns.find((entry) => entry.runId === runId)
    if (run === undefined) {
      return
    }
    const blobStore = resolveBlobStore(this.#env)
    for (const ref of run.blobRefs) {
      if (!ref.uploaded) {
        await blobStore.remove(ref.blobId)
      }
    }
    this.#journalRuns = await upsertJournalRunAsync(
      { ...run, status: 'discarded', updatedAt: this.#env.now() },
      this.#env,
    )
    this.#onChange()
  }

  /** Synchronizes all offline-queued multi-step transactions in strict FIFO order. */
  async syncQueuedTransactions(): Promise<readonly JournalRunRecord[]> {
    const spec = this.#spec
    const e1 = this.#e1
    if (this.#disposed || spec === undefined || e1 === undefined) {
      return []
    }
    const queued = this.#journalRuns.filter((entry) => entry.status === 'queued')
    const results: JournalRunRecord[] = []
    this.#busy = true
    this.#onChange()
    try {
      for (const run of queued) {
        const tx = spec.transactions?.[run.transactionId]
        if (tx === undefined) {
          continue
        }
        const finalRun = await executeJournalRun(
          { ...run, status: 'running', updatedAt: this.#env.now() },
          this.#buildTransactionHooks(spec, tx, e1),
        )
        results.push(finalRun)
        this.#reportJournalRunResult(finalRun)
      }
      return results
    } finally {
      this.#busy = false
      this.#onChange()
    }
  }

  async #runTransactionAction(
    spec: StackSpec,
    action: Extract<StackAction, { type: 'runTransaction' }>,
    remaining: readonly StackAction[],
    item?: Record<string, unknown>,
  ): Promise<boolean> {
    const tx = spec.transactions?.[action.transactionId]
    if (tx === undefined) {
      return false
    }
    const needsConfirm = Boolean(action.confirm || tx.confirmMessage?.trim())
    const executeNow = async (): Promise<boolean> => {
      const result = await this.runTransaction(action.transactionId)
      const ok = result?.status === 'completed' || result?.status === 'queued'
      if (ok && action.onSuccess) {
        await this.runActions(action.onSuccess, item)
      }
      return ok
    }
    if (needsConfirm) {
      this.#promptConfirm({
        title: tx.confirmTitle?.trim() || `Run ${tx.label}?`,
        message: tx.confirmMessage?.trim() || `Execute all ${tx.steps.length} steps in JD Edwards?`,
        actionLabel: tx.confirmActionLabel?.trim() || tx.label,
        run: executeNow,
        remaining,
        item,
      })
      return false
    }
    return executeNow()
  }

  /** Clears any active inline Media Object document preview for `stateKey`. */
  clearAttachmentPreview(stateKey: string): void {
    this.#revokePreviewBlobUrl(stateKey)
    const previewKey = `__mo_preview_${stateKey}`
    if (!(previewKey in this.#state)) {
      return
    }
    const next = { ...this.#state }
    delete next[previewKey]
    this.#state = next
    this.#onChange()
  }

  async #checkAsyncMutationCheckpoint(specId: string, expectedSeq: number): Promise<void> {
    const checkpoint = await readMutationCheckpointAsync(specId, this.#env)
    if (
      checkpoint !== undefined &&
      !this.#disposed &&
      this.#activeSpecId === specId &&
      this.#runSeq === expectedSeq &&
      this.#pendingReconcile === undefined
    ) {
      this.#pendingReconcile = checkpoint
      this.#reconcileCheck = INITIAL_RECONCILE_CHECK
      this.#onChange()
    }
  }

  /** Returns true when a server-side AIS Data Service cursor has more rows for `rowsPath`. */
  hasMoreRows(rowsPath: string): boolean {
    return this.#nextPageLinks.has(rowsPath)
  }

  /** Appends the next AIS Data Service page (`/dataservice/next.ais`) for `rowsPath`. */
  async loadMoreRows(rowsPath: string): Promise<boolean> {
    const e1 = this.#e1
    const spec = this.#spec
    const cursor = this.#nextPageLinks.get(rowsPath)
    if (this.#disposed || e1 === undefined || spec === undefined || cursor === undefined) {
      return false
    }
    const binding = spec.orchestrations[cursor.bindingKey]
    if (binding === undefined) {
      return false
    }
    const myRun = this.#runSeq
    this.#busy = true
    this.#onChange()
    try {
      const reply = await fetchDataServiceNextPage(e1.client, cursor.href)
      if (myRun !== this.#runSeq) {
        return false
      }
      const nextRows: unknown = extractResult(binding, reply)
      const existing = Array.isArray(this.#state[rowsPath])
        ? (this.#state[rowsPath] as unknown[])
        : []
      const appended = Array.isArray(nextRows)
        ? [...existing, ...(nextRows as unknown[])]
        : existing
      this.#state = { ...this.#state, [rowsPath]: appended }
      const nextHref = extractNextPageHref(reply)
      if (nextHref !== undefined) {
        this.#nextPageLinks.set(rowsPath, { bindingKey: cursor.bindingKey, href: nextHref })
      } else {
        this.#nextPageLinks.delete(rowsPath)
      }
      this.#busy = false
      this.#onChange()
      return true
    } catch (caught: unknown) {
      this.#busy = false
      this.#notice = {
        status: 'failure',
        headline: 'Could not load next page',
        guidance: caught instanceof Error ? caught.message : String(caught),
      }
      this.#onChange()
      return false
    }
  }

  /** Reads native JD Edwards Media Object (`F00165`) notes and attachments directly via AIS. */
  async loadNativeAttachments(
    stateKey: string,
    structure: string,
    keyValues: readonly string[],
    preservePreview = false,
  ): Promise<boolean> {
    const e1 = this.#e1
    if (this.#disposed || e1 === undefined) {
      return false
    }
    const myRun = this.#runSeq
    this.#busy = true
    this.#onChange()
    try {
      const [text, items] = await Promise.all([
        getMediaObjectText(e1.client, structure, keyValues).catch((caught: unknown) => {
          if (isNotFoundAttachmentError(caught)) {
            return ''
          }
          throw caught
        }),
        listMediaObjects(e1.client, structure, keyValues).catch((caught: unknown) => {
          if (isNotFoundAttachmentError(caught)) {
            return []
          }
          throw caught
        }),
      ])
      if (myRun !== this.#runSeq) {
        return false
      }
      const payload = {
        text,
        attachments: items.map((item) => ({
          sequence: item.sequence,
          name: item.name,
          type: item.type,
          url: item.link,
        })),
      }
      this.#state = preservePreview
        ? { ...this.#state, [stateKey]: payload }
        : withClearedAttachmentPreview(this.#state, stateKey, payload)
      this.#busy = false
      this.#onChange()
      return true
    } catch (caught: unknown) {
      this.#busy = false
      this.#notice = {
        status: 'failure',
        headline: 'Could not load attachments',
        guidance: caught instanceof Error ? caught.message : String(caught),
      }
      this.#onChange()
      return false
    }
  }

  /** Appends a plain-text Media Object note (`F00165`) directly via AIS and refreshes the list. */
  async addNativeAttachmentNote(
    stateKey: string,
    structure: string,
    keyValues: readonly string[],
    text: string,
    draftKey?: string,
  ): Promise<boolean> {
    const e1 = this.#e1
    if (this.#disposed || e1 === undefined || text.trim() === '') {
      return false
    }
    this.#busy = true
    this.#onChange()
    try {
      await addMediaObjectText(e1.client, structure, keyValues, text.trim())
      this.#resourceCache.invalidate(`mo:${structure}:${keyValues.join('|')}`)
      if (draftKey !== undefined && draftKey !== '') {
        this.#state = {
          ...this.#state,
          [draftKey]: '',
          [`__mo_composer_${stateKey}`]: false,
          [`__mo_note_added_${stateKey}`]: Date.now(),
        }
      }
      return await this.loadNativeAttachments(stateKey, structure, keyValues, true)
    } catch (caught: unknown) {
      this.#busy = false
      this.#notice = {
        status: 'failure',
        headline: 'Could not save attachment note',
        guidance: caught instanceof Error ? caught.message : String(caught),
      }
      this.#onChange()
      return false
    }
  }

  /** Uploads a binary photo/file directly to JD Edwards Media Objects (`F00165`) and refreshes the list. */
  async uploadNativeAttachmentFile(
    stateKey: string,
    structure: string,
    keyValues: readonly string[],
    file: { readonly fileName: string; readonly mimeType: string; readonly bytes: Uint8Array },
  ): Promise<boolean> {
    const e1 = this.#e1
    if (this.#disposed || e1 === undefined) {
      return false
    }
    this.#busy = true
    this.#onChange()
    try {
      await uploadMediaObjectFile(e1.client, {
        moStructure: structure,
        moKey: keyValues,
        fileName: file.fileName,
        mimeType: file.mimeType,
        bytes: file.bytes,
      })
      this.#resourceCache.invalidate(`mo:${structure}:${keyValues.join('|')}`)
      const refreshed = await this.loadNativeAttachments(stateKey, structure, keyValues)
      this.#notice = {
        status: 'success',
        headline: 'Attachment uploaded',
        guidance: `Uploaded "${file.fileName}" directly to JD Edwards Media Objects.`,
      }
      this.#onChange()
      return refreshed
    } catch (caught: unknown) {
      this.#busy = false
      this.#notice = {
        status: 'failure',
        headline: 'Could not upload attachment',
        guidance: caught instanceof Error ? caught.message : String(caught),
      }
      this.#onChange()
      return false
    }
  }

  /** Downloads a binary Media Object (`F00165`) file and caches its preview data URI in session state. */
  async downloadNativeAttachmentFile(
    stateKey: string,
    structure: string,
    keyValues: readonly string[],
    sequence: number,
    fileName?: string,
  ): Promise<MediaObjectDownloadResult | undefined> {
    const e1 = this.#e1
    if (this.#disposed || e1 === undefined) {
      return undefined
    }
    this.#busy = true
    this.#onChange()
    try {
      const downloaded = await downloadMediaObjectFile(e1.client, {
        moStructure: structure,
        moKey: keyValues,
        sequence,
        fileName,
      })
      this.#revokePreviewBlobUrl(stateKey)
      const isPdf =
        downloaded.mimeType.toLowerCase().includes('pdf') ||
        downloaded.fileName.toLowerCase().endsWith('.pdf')
      const previewError = isPdf ? validatePdfBytes(downloaded.bytes) : undefined
      let previewUrl: string | undefined
      if (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
        previewUrl = URL.createObjectURL(
          new Blob([Uint8Array.from(downloaded.bytes)], { type: downloaded.mimeType }),
        )
        this.#previewBlobUrls.set(stateKey, previewUrl)
      }
      this.#state = {
        ...this.#state,
        [`__mo_preview_${stateKey}`]: {
          sequence: downloaded.sequence,
          fileName: downloaded.fileName,
          mimeType: downloaded.mimeType,
          dataUri: downloaded.dataUri,
          previewUrl,
          previewError,
          byteLength: downloaded.bytes.byteLength,
        },
      }
      this.#busy = false
      this.#onChange()
      return downloaded
    } catch (caught: unknown) {
      const errMsg = caught instanceof Error ? caught.message : String(caught)
      this.#state = {
        ...this.#state,
        [`__mo_preview_${stateKey}`]: {
          sequence,
          fileName: fileName ?? `Attachment #${sequence}`,
          mimeType: 'application/pdf',
          dataUri: '',
          previewError: errMsg,
        },
      }
      this.#busy = false
      this.#onChange()
      return undefined
    }
  }

  /** Submits a JD Edwards Batch Application (UBE) via AIS `/report/execute.ais`. */
  async runUbeReport(request: UbeSubmitRequest): Promise<UbeSubmitResult | undefined> {
    const e1 = this.#e1
    if (this.#disposed || e1 === undefined) {
      return undefined
    }
    this.#busy = true
    this.#onChange()
    try {
      const submitted = await submitUbeReport(e1.client, request)
      this.#busy = false
      this.#notice = {
        status: 'success',
        headline: `Submitted ${submitted.reportName}`,
        guidance: submitted.jobNumber
          ? `Job ${submitted.jobNumber} queued on ${submitted.executionServer || 'EnterpriseOne'}.`
          : 'Report submitted to JD Edwards.',
      }
      this.#onChange()
      return submitted
    } catch (caught: unknown) {
      this.#busy = false
      this.#notice = {
        status: 'failure',
        headline: `Could not submit ${request.reportName}`,
        guidance: caught instanceof Error ? caught.message : String(caught),
      }
      this.#onChange()
      return undefined
    }
  }

  /** Polls `F986110` for the latest status of a submitted UBE job. */
  async checkUbeJobStatus(jobNumber: string): Promise<UbeJobStatusResult | undefined> {
    const e1 = this.#e1
    if (this.#disposed || e1 === undefined) {
      return undefined
    }
    return pollUbeJobStatus(e1.client, jobNumber)
  }

  /** Downloads a completed UBE PDF output with a previewable data URI. */
  async fetchUbePdf(request: {
    readonly jobNumber: string
    readonly executionServer: string
    readonly reportName?: string | undefined
    readonly reportVersion?: string | undefined
  }): Promise<UbePdfDownloadResult | undefined> {
    const e1 = this.#e1
    if (this.#disposed || e1 === undefined) {
      return undefined
    }
    return downloadUbeReportPdf(e1.client, request)
  }

  #hydrateCardServices(spec: StackSpec, cardId: string): void {
    const e1 = this.#e1
    if (e1 === undefined || e1.client.callAISService === undefined) {
      return
    }
    const card = spec.cards.find((candidate) => candidate.id === cardId)
    if (card === undefined) {
      return
    }
    const myRun = this.#runSeq
    for (const udc of collectCardUdcs(card.blocks)) {
      const stateKey = `__udc_${udc.sy}_${udc.rt}`
      const udcCacheKey = `udc:${udc.sy}:${udc.rt}`
      const cached =
        this.#resourceCache.get<readonly { readonly value: string; readonly label: string }[]>(
          udcCacheKey,
        )
      if (cached !== undefined) {
        this.#state = { ...this.#state, [stateKey]: cached }
        continue
      }
      void this.#resourceCache
        .load(udcCacheKey, async () => {
          const opts = await fetchUdcOptions(e1.client, udc.sy, udc.rt)
          return opts.map((opt) => ({
            value: opt.code,
            label: opt.description === opt.code ? opt.code : `${opt.code} — ${opt.description}`,
          }))
        })
        .then((mapped) => {
          if (this.#disposed || myRun !== this.#runSeq) {
            return
          }
          this.#state = { ...this.#state, [stateKey]: mapped }
          this.#onChange()
        })
        .catch(() => {})
    }
    for (const metric of collectCardLiveMetrics(card.blocks)) {
      if (metric.watchlistId) {
        void fetchWatchlistCount(e1.client, metric.watchlistId)
          .then((res) => {
            if (this.#disposed || myRun !== this.#runSeq) {
              return
            }
            this.#state = { ...this.#state, [`__wl_${metric.id}`]: res }
            this.#onChange()
          })
          .catch(() => {})
      } else if (metric.widgetId) {
        void executeWidget(e1.client, metric.widgetId)
          .then((reply) => {
            if (this.#disposed || myRun !== this.#runSeq) {
              return
            }
            this.#state = {
              ...this.#state,
              [`__wgt_${metric.id}`]: extractNumericWidgetValue(reply),
            }
            this.#onChange()
          })
          .catch(() => {})
      }
    }
  }

  /** Dismisses the active runtime notice banner. */
  dismissNotice(): void {
    if (this.#notice !== undefined) {
      this.#notice = undefined
      this.#onChange()
    }
  }

  /** Re-runs strictly read-only `onEnter` lookups and reactive resources for the active card. */
  refreshCurrentCard(): void {
    const spec = this.#spec
    if (this.#disposed || spec === undefined || this.#busy || this.#pendingConfirm !== undefined) {
      return
    }
    this.invalidateResources()
    const card = spec.cards.find((candidate) => candidate.id === this.#currentCardId)
    if (!card?.onEnter || card.onEnter.length === 0) {
      this.#lastRefreshedAt = this.#env.now()
      this.#onChange()
      return
    }
    const safeActions = filterReadOnlyActions(spec, card.onEnter)
    if (safeActions.length > 0) {
      this.#lastRefreshedAt = this.#env.now()
      void this.runActions(safeActions)
    }
  }

  async #executeReconcileQuery(
    e1: EnterpriseOne,
    recSpec: NonNullable<OrchestrationBinding['reconcileBinding']>,
    queryBinding: OrchestrationBinding,
  ): Promise<boolean> {
    const myRun = this.#runSeq
    const startedAt = this.#env.now()
    this.#reconcileCheck = { phase: 'checking' }
    this.#onChange()
    try {
      const resolvedInputs = resolveInputs(recSpec.inputs ?? {}, this.context())
      const payload = buildOrchestrationPayload(queryBinding, resolvedInputs)
      const reply = await invokeBindingPayload(e1, queryBinding, resolvedInputs, payload)
      if (this.#disposed || myRun !== this.#runSeq) {
        return false
      }
      const outcome = classifyJdeOutcome(reply)
      const extracted = queryBinding.resultPath ? readPath(reply, queryBinding.resultPath) : reply
      if (recSpec.targetStateKey) {
        this.#state = { ...this.#state, [recSpec.targetStateKey]: extracted }
      }
      this.#recordActivity({
        orchestration: queryBinding.name,
        label: `Check JDE (${queryBinding.label})`,
        mode: 'query',
        status: outcome.status,
        durationMs: Math.max(0, this.#env.now() - startedAt),
        message: outcome.message,
        inputsSummary: summarizeInputs(resolvedInputs),
      })
      if (outcome.status !== 'success') {
        this.#reconcileCheck = { phase: 'unchecked', error: outcome.message }
        this.#onChange()
        return false
      }
      const summary = summarizeReconcilePayload(extracted, recSpec.summaryTemplate, (item) =>
        this.context(item),
      )
      this.#reconcileCheck = { phase: 'checked', summary, checkedAt: this.#env.now() }
      this.#onChange()
      return true
    } catch (caught: unknown) {
      if (this.#disposed || myRun !== this.#runSeq) {
        return false
      }
      const message = caught instanceof Error ? caught.message : String(caught)
      this.#reconcileCheck = { phase: 'unchecked', error: message }
      this.#onChange()
      return false
    }
  }

  /**
   * Runs the mutation's read-only `reconcileBinding` query against live JD Edwards so the
   * operator can inspect evidence before attesting and unlocking. Never auto-replays the write.
   */
  async checkPendingReconcile(): Promise<boolean> {
    const checkpoint = this.#pendingReconcile
    const spec = this.#spec
    const e1 = this.#e1
    if (this.#disposed || checkpoint === undefined || spec === undefined || e1 === undefined) {
      return false
    }
    const recSpec = spec.orchestrations[checkpoint.bindingKey]?.reconcileBinding
    const queryBinding = recSpec ? spec.orchestrations[recSpec.bindingKey] : undefined
    if (recSpec === undefined || queryBinding?.mode !== 'query') {
      this.#reconcileCheck = {
        phase: 'checked',
        summary:
          'No automatic JDE check is configured for this service. Verify in JD Edwards before unlocking.',
        checkedAt: this.#env.now(),
      }
      this.#onChange()
      return true
    }
    return await this.#executeReconcileQuery(e1, recSpec, queryBinding)
  }

  async #hydrateOfflineQueue(specId: string, expectedSeq: number): Promise<void> {
    const entries = await readOfflineQueueAsync(specId, this.#env)
    if (!this.#disposed && this.#activeSpecId === specId && this.#runSeq === expectedSeq) {
      this.#offlineQueue = entries
      this.#onChange()
    }
  }

  /**
   * Queues an explicitly opt-in (`offlineQueueable: true`) mutation into the durable FIFO outbox.
   * Refuses non-opt-in mutations so non-idempotent JDE writes are never silently deferred.
   */
  async enqueueOfflineMutation(
    bindingKey: string,
    inputs: Readonly<Record<string, BindingExpr>>,
    item?: Record<string, unknown>,
  ): Promise<boolean> {
    const spec = this.#spec
    if (this.#disposed || spec === undefined || this.#activeSpecId === '') {
      return false
    }
    const binding = spec.orchestrations[bindingKey]
    if (binding === undefined || binding.offlineQueueable !== true) {
      this.#notice = {
        status: 'failure',
        headline: 'Offline queuing is not enabled for this action',
        guidance: 'Only orchestrations marked offlineQueueable: true can be queued while offline.',
      }
      this.#onChange()
      return false
    }
    const resolvedInputs = resolveInputs(inputs, this.context(item))
    const payload = buildOrchestrationPayload(binding, resolvedInputs)
    const entryId = `oq-${this.#env.now()}-${this.#activitySeq + 1}`
    this.#offlineQueue = await enqueueOfflineMutationAsync(
      {
        id: entryId,
        specId: this.#activeSpecId,
        bindingKey,
        orchestration: binding.name,
        label: binding.label,
        resolvedInputs,
        payload,
        inputsSummary: summarizeInputs(resolvedInputs),
        createdAt: this.#env.now(),
      },
      this.#env,
    )
    this.#notice = {
      status: 'success',
      headline: `Queued "${binding.label}" offline`,
      guidance: `${this.#offlineQueue.length} transaction${this.#offlineQueue.length === 1 ? '' : 's'} waiting to sync with JD Edwards.`,
    }
    this.#onChange()
    return true
  }

  /** Drains queued offline mutations in FIFO order under the unified safety gate & station lock. */
  async syncOfflineQueue(): Promise<OfflineSyncResult> {
    const spec = this.#spec
    const e1 = this.#e1
    if (this.#disposed || spec === undefined || e1 === undefined || this.#activeSpecId === '') {
      return { synced: 0, conflicts: 0, remaining: this.#offlineQueue }
    }
    if (
      !this.#preflightMutationGate({
        label: 'Offline queue sync',
        orchestration: 'offline:sync',
        mode: 'mutation',
      })
    ) {
      return { synced: 0, conflicts: 0, remaining: this.#offlineQueue }
    }
    let syncResult: OfflineSyncResult = { synced: 0, conflicts: 0, remaining: this.#offlineQueue }
    const lockResult = await holdStackBulkLock(
      this.#activeSpecId,
      async () => {
        this.#busy = true
        this.#transitionPhase({ type: 'START_WORK' })
        this.#onChange()
        try {
          syncResult = await this.#withCloseGuard(true, () =>
            flushOfflineQueueAsync(this.#activeSpecId, this.#env, async (entry) => {
              const binding = spec.orchestrations[entry.bindingKey]
              if (binding === undefined) {
                return {
                  status: 'failure',
                  message: `Orchestration "${entry.bindingKey}" no longer exists.`,
                }
              }
              const startedAt = this.#env.now()
              try {
                const reply = await invokeBindingPayload(
                  e1,
                  binding,
                  entry.resolvedInputs,
                  entry.payload,
                )
                const outcome = classifyJdeOutcome(reply)
                this.#recordActivity({
                  orchestration: binding.name,
                  label: `Offline sync: ${binding.label}`,
                  mode: binding.mode,
                  status: outcome.status,
                  durationMs: Math.max(0, this.#env.now() - startedAt),
                  message: outcome.message,
                  inputsSummary: entry.inputsSummary,
                })
                return { status: outcome.status, message: outcome.message }
              } catch (caught: unknown) {
                const status: JdeOutcomeStatus =
                  caught instanceof OutcomeUnknownError ? 'unknown' : 'failure'
                const message = caught instanceof Error ? caught.message : String(caught)
                this.#recordActivity({
                  orchestration: binding.name,
                  label: `Offline sync: ${binding.label}`,
                  mode: binding.mode,
                  status,
                  durationMs: Math.max(0, this.#env.now() - startedAt),
                  message,
                  inputsSummary: entry.inputsSummary,
                })
                return { status, message }
              }
            }),
          )
          this.#offlineQueue = syncResult.remaining
          this.#notice =
            syncResult.conflicts > 0
              ? {
                  status: 'failure',
                  headline: `Offline sync paused (${syncResult.conflicts} conflict)`,
                  guidance:
                    'JD Edwards rejected or could not confirm a queued transaction. Review the conflict before retrying or discarding.',
                }
              : {
                  status: 'success',
                  headline: `Synced ${syncResult.synced} queued transaction${syncResult.synced === 1 ? '' : 's'}`,
                  guidance: 'All offline transactions were confirmed by JD Edwards.',
                }
        } finally {
          this.#busy = false
          this.#transitionPhase({ type: 'FINISH_WORK' })
          this.#onChange()
        }
      },
      this.#env,
    )
    if (lockResult.kind === 'busy') {
      this.#notice = {
        status: 'unknown',
        headline: 'Offline sync is already running',
        guidance: 'Another tab is currently syncing or running a batch for this Stack.',
      }
      this.#onChange()
    }
    return syncResult
  }

  /** Re-queues a conflicted offline entry for an explicit retry on the next sync. */
  async retryOfflineEntry(entryId: string): Promise<void> {
    if (this.#activeSpecId === '') {
      return
    }
    this.#offlineQueue = await requeueOfflineEntryAsync(this.#activeSpecId, entryId, this.#env)
    this.#onChange()
  }

  /** Permanently discards a conflicted or unneeded offline outbox entry. */
  async discardOfflineEntry(entryId: string): Promise<void> {
    if (this.#activeSpecId === '') {
      return
    }
    this.#offlineQueue = await discardOfflineEntryAsync(this.#activeSpecId, entryId, this.#env)
    this.#onChange()
  }

  /** Confirms that the operator checked JD Edwards after an unconfirmed write so work can resume. */
  acknowledgeReconcile(): void {
    if (this.#activeSpecId !== '') {
      void clearMutationCheckpointAsync(this.#activeSpecId, this.#env)
    }
    this.#pendingReconcile = undefined
    this.#reconcileCheck = INITIAL_RECONCILE_CHECK
    this.#transitionPhase({ type: 'ACK_RECONCILE' })
    if (this.#notice?.status === 'unknown') {
      this.#notice = undefined
    }
    this.#onChange()
  }

  /** Checks whether navigation to `cardId` is allowed by the card's declarative `guard`. */
  canNavigateTo(cardId: string): {
    readonly allowed: boolean
    readonly reason?: string | undefined
  } {
    const card = this.#spec?.cards.find((candidate) => candidate.id === cardId)
    if (card?.guard === undefined) {
      return { allowed: true }
    }
    const ctx = this.context()
    if (evaluatePredicate(card.guard.allow, ctx)) {
      return { allowed: true }
    }
    const reason =
      evaluateText(card.guard.message, ctx).trim() ||
      `Complete the required step before opening ${card.title}.`
    return { allowed: false, reason }
  }

  async #checkBulkRecovery(specId: string, expectedSeq: number): Promise<void> {
    const recovered = await readWhileBulkIdle(
      specId,
      () => readBulkLedgerAsync(specId, this.#env),
      this.#env,
    )
    if (recovered !== undefined && this.#activeSpecId === specId && this.#runSeq === expectedSeq) {
      this.#recoveredBulk = recovered
      this.#onChange()
    }
  }

  dismissRecoveredBulk(): void {
    const recovered = this.#recoveredBulk
    const specId = this.#activeSpecId
    if (specId !== '' && recovered !== undefined) {
      const current = readBulkLedger(specId, this.#env)
      if (current !== undefined) {
        if (current.ownerId === recovered.ownerId && current.updatedAt === recovered.updatedAt) {
          clearBulkLedger(specId, this.#env)
        }
      } else {
        void this.#clearMatchingBulkLedgerAsync(specId, recovered)
      }
    }
    this.#recoveredBulk = undefined
    this.#onChange()
  }

  async #clearMatchingBulkLedgerAsync(specId: string, recovered: BulkLedgerRecord): Promise<void> {
    const current = await readBulkLedgerAsync(specId, this.#env)
    if (
      current !== undefined &&
      current.ownerId === recovered.ownerId &&
      current.updatedAt === recovered.updatedAt
    ) {
      await clearBulkLedgerAsync(specId, this.#env)
    }
  }

  dismissBulkSummary(): void {
    this.#bulkSummary = undefined
    this.#onChange()
  }

  #clearFieldError(key: string): void {
    if (key in this.#fieldErrors) {
      const nextErrors = { ...this.#fieldErrors }
      delete nextErrors[key]
      this.#fieldErrors = nextErrors
    }
  }

  #applyGs1ScanMapping(
    field: FormFieldSpec,
    rawScan: string,
    classified: ClassifiedScan,
    nextState: Record<string, unknown>,
    clearedKeys: string[],
  ): void {
    if (field.gs1Map === undefined) {
      return
    }
    const parsedGs1 = parseGs1Barcode(rawScan)
    if (parsedGs1 === undefined) {
      return
    }
    for (const [aiCode, destKey] of Object.entries(field.gs1Map)) {
      const aiValue = parsedGs1.ais[aiCode]
      const cleanKey = destKey.trim()
      if (aiValue !== undefined && cleanKey !== '') {
        nextState[cleanKey] = aiValue
        clearedKeys.push(cleanKey)
      }
    }
    if (classified.label === undefined) {
      nextState[`__scan_class_${field.id}`] = { label: 'GS1-128', tone: 'success' }
    }
  }

  /**
   * Handles a hardware keyboard-wedge or simulated barcode scan on a `scan` field.
   * Evaluates `accumulateSuffix`, applies Tier-1 `scanRules` classification/routing, GS1-128 AI extraction,
   * and executes matched + field `onScan` actions.
   */
  async submitScan(field: FormFieldSpec, rawText: string): Promise<ClassifiedScan | undefined> {
    const submission = evaluateScanSubmission(rawText, field.accumulateSuffix)
    if (submission.kind === 'ignore') {
      return undefined
    }
    if (submission.kind === 'accumulate') {
      this.setState(field.stateKey, rawText)
      return undefined
    }
    const classified = classifyScannedBarcode(submission.value, field.scanRules)
    const targetKey = classified.targetStateKey ?? field.stateKey
    const nextState: Record<string, unknown> = {
      ...this.#state,
      [targetKey]: classified.value,
      [`__scan_class_${field.id}`]: classified.label
        ? { label: classified.label, tone: classified.tone ?? 'info' }
        : undefined,
    }
    const clearedKeys = [targetKey]
    this.#applyGs1ScanMapping(field, submission.value, classified, nextState, clearedKeys)
    if (field.clearOnScan === true) {
      nextState[field.stateKey] = ''
    } else if (targetKey !== field.stateKey) {
      nextState[field.stateKey] = classified.value
    }
    this.#state = nextState
    this.#dirty = true
    clearedKeys.forEach((key) => this.#clearFieldError(key))
    this.#clearFieldError(field.stateKey)
    this.#onChange()
    await this.#runPostScanActions(classified, field)
    return classified
  }

  async #runPostScanActions(classified: ClassifiedScan, field: FormFieldSpec): Promise<void> {
    if (classified.onMatch && classified.onMatch.length > 0) {
      await this.runActions(classified.onMatch)
    }
    if (field.onScan && field.onScan.length > 0) {
      await this.runActions(field.onScan)
    }
  }

  /** Retries only rows that returned a definitive failure; never auto-retries unconfirmed rows. */
  retryFailedBulkRows(): void {
    const summary = this.#bulkSummary
    if (summary === undefined) {
      return
    }
    const failedRows = summary.outcomes
      .filter((item) => item.status === 'failure')
      .map((item) => item.row)
    if (failedRows.length === 0) {
      return
    }
    this.runBulkAction(summary.bulk, failedRows)
  }

  context(item?: Record<string, unknown>): EvalContext {
    return {
      state: this.#state,
      user: this.#e1?.user ?? { userId: '' },
      roles: this.#activeRoles,
      item,
      lastResponse: this.#lastResponse,
      tags: this.#tagSnapshot(),
      tagSpecs: this.#spec?.tags,
    }
  }

  setState(key: string, value: unknown): void {
    this.#state = { ...this.#state, [key]: value }
    this.#tableBaselines.delete(key)
    this.#editedTableRows.delete(key)
    if (!key.startsWith('__')) {
      this.#dirty = true
    }
    if (key in this.#fieldErrors) {
      const nextErrors = { ...this.#fieldErrors }
      delete nextErrors[key]
      this.#fieldErrors = nextErrors
    }
    if (this.#formErrors.length > 0) {
      this.#formErrors = []
    }
    this.#onChange()
    if (!key.startsWith('__')) {
      this.#evaluateReactiveResources()
    }
  }

  /** Updates a form field and runs any read-only cascading `onChange` actions. */
  setFieldValue(field: FormFieldSpec, value: unknown): void {
    this.setState(field.stateKey, value)
    if (this.#spec === undefined || field.onChange === undefined || field.onChange.length === 0) {
      return
    }
    const safeActions = filterReadOnlyActions(this.#spec, field.onChange)
    if (safeActions.length > 0) {
      void this.runActions(safeActions)
    }
  }

  #ensureTableBaseline(rowsPath: string, existing: readonly unknown[]): void {
    if (!this.#tableBaselines.has(rowsPath)) {
      this.#tableBaselines.set(rowsPath, [...existing])
    }
  }

  #markEditedRows(rowsPath: string, indices: readonly number[]): void {
    let set = this.#editedTableRows.get(rowsPath)
    if (set === undefined) {
      set = new Set<number>()
      this.#editedTableRows.set(rowsPath, set)
    }
    for (const idx of indices) {
      set.add(idx)
    }
  }

  /** Restores an editable grid to its pre-edit snapshot and clears modified-row highlights. */
  revertTableEdits(rowsPath: string): void {
    const baseline = this.#tableBaselines.get(rowsPath)
    if (baseline === undefined) {
      return
    }
    this.#state = { ...this.#state, [rowsPath]: [...baseline] }
    this.#tableBaselines.delete(rowsPath)
    this.#editedTableRows.delete(rowsPath)
    this.#onChange()
  }

  /** Appends a new editable row to a state array for multi-line repeating grid entry. */
  addTableRow(rowsPath: string, template?: Readonly<Record<string, LiteralValue>>): void {
    if (rowsPath === '__proto__' || rowsPath === 'constructor' || rowsPath === 'prototype') {
      return
    }
    const existing: unknown = this.#state[rowsPath]
    const rows: readonly unknown[] = Array.isArray(existing) ? (existing as readonly unknown[]) : []
    this.#ensureTableBaseline(rowsPath, rows)
    const newRow: Record<string, unknown> = template ? { ...template } : {}
    this.#state = { ...this.#state, [rowsPath]: [...rows, newRow] }
    this.#markEditedRows(rowsPath, [rows.length])
    this.#dirty = true
    this.#onChange()
  }

  /** Removes a row at `rowIndex` from a state array for multi-line repeating grid entry. */
  deleteTableRow(rowsPath: string, rowIndex: number): void {
    if (
      rowsPath === '__proto__' ||
      rowsPath === 'constructor' ||
      rowsPath === 'prototype' ||
      rowIndex < 0
    ) {
      return
    }
    const existing: unknown = this.#state[rowsPath]
    if (!Array.isArray(existing) || rowIndex >= existing.length) {
      return
    }
    this.#ensureTableBaseline(rowsPath, existing as readonly unknown[])
    const nextRows = existing.filter((_: unknown, idx: number) => idx !== rowIndex)
    const prevEdited = this.#editedTableRows.get(rowsPath)
    if (prevEdited !== undefined) {
      const shifted = new Set<number>()
      for (const idx of prevEdited) {
        if (idx < rowIndex) {
          shifted.add(idx)
        } else if (idx > rowIndex) {
          shifted.add(idx - 1)
        }
      }
      this.#editedTableRows.set(rowsPath, shifted)
    }
    this.#state = { ...this.#state, [rowsPath]: nextRows }
    this.#dirty = true
    this.#onChange()
  }

  clearActivity(): void {
    if (this.#activity.length === 0) {
      return
    }
    this.#activity = []
    this.#onChange()
  }

  #recordActivity(entry: Omit<ActivityLogEntry, 'id' | 'timestamp'>): void {
    const next: ActivityLogEntry = {
      ...entry,
      id: ++this.#activitySeq,
      timestamp: new Date(this.#env.now()).toISOString(),
    }
    this.#activity = [next, ...this.#activity].slice(0, MAX_ACTIVITY_ENTRIES)
  }

  /** Closes the slide-over detail drawer while preserving the underlying card and scroll position. */
  closeDrawer(): void {
    if (this.#drawerCardId === undefined) {
      return
    }
    this.#drawerCardId = undefined
    this.#onChange()
    this.#evaluateReactiveResources()
  }

  /** Edits a single cell in a state row array so operators can fix values before bulk submission. */
  updateTableCell(rowsPath: string, rowIndex: number, columnKey: string, value: unknown): void {
    if (
      columnKey === '__proto__' ||
      columnKey === 'constructor' ||
      columnKey === 'prototype' ||
      rowIndex < 0
    ) {
      return
    }
    const existing: unknown = this.#state[rowsPath]
    if (!Array.isArray(existing) || rowIndex >= existing.length) {
      return
    }
    const rows = existing as readonly unknown[]
    const currentRow: unknown = rows[rowIndex]
    if (typeof currentRow !== 'object' || currentRow === null || Array.isArray(currentRow)) {
      return
    }
    this.#ensureTableBaseline(rowsPath, rows)
    const nextRows = rows.map((row, idx): unknown =>
      idx === rowIndex ? { ...(row as Record<string, unknown>), [columnKey]: value } : row,
    )
    this.#state = { ...this.#state, [rowsPath]: nextRows }
    this.#markEditedRows(rowsPath, [rowIndex])
    this.#dirty = true
    this.#onChange()
  }

  /** Updates one editable column across multiple selected row indices in a single pass. */
  bulkUpdateTableCells(
    rowsPath: string,
    rowIndices: readonly number[],
    columnKey: string,
    value: unknown,
  ): void {
    if (
      columnKey === '__proto__' ||
      columnKey === 'constructor' ||
      columnKey === 'prototype' ||
      rowIndices.length === 0
    ) {
      return
    }
    const existing: unknown = this.#state[rowsPath]
    if (!Array.isArray(existing)) {
      return
    }
    const targets = new Set(rowIndices)
    const rows = existing as readonly unknown[]
    this.#ensureTableBaseline(rowsPath, rows)
    const nextRows = rows.map((row, idx): unknown => {
      if (!targets.has(idx) || typeof row !== 'object' || row === null || Array.isArray(row)) {
        return row
      }
      return { ...(row as Record<string, unknown>), [columnKey]: value }
    })
    this.#state = { ...this.#state, [rowsPath]: nextRows }
    this.#markEditedRows(rowsPath, rowIndices)
    this.#dirty = true
    this.#onChange()
  }

  #mergePastedRow(
    prev: unknown,
    safeKeys: readonly string[],
    values: readonly string[],
  ): Record<string, unknown> {
    const nextRow: Record<string, unknown> = isPlainRecord(prev) ? { ...prev } : {}
    for (let cOffset = 0; cOffset < values.length && cOffset < safeKeys.length; cOffset += 1) {
      const key = safeKeys[cOffset]
      if (key !== undefined) {
        nextRow[key] = values[cOffset] ?? ''
      }
    }
    return nextRow
  }

  /** Pastes a multi-row TSV/Excel matrix into an editable grid, auto-appending rows when permitted. */
  pasteTableCells(options: {
    readonly rowsPath: string
    readonly startRow: number
    readonly columnKeys: readonly string[]
    readonly matrix: readonly (readonly string[])[]
    readonly allowAddRow: boolean
    readonly newRowTemplate?: Readonly<Record<string, LiteralValue>> | undefined
  }): number {
    const { rowsPath, startRow, columnKeys, matrix, allowAddRow, newRowTemplate } = options
    const safeKeys = columnKeys.filter(
      (k) => k !== '__proto__' && k !== 'constructor' && k !== 'prototype',
    )
    if (startRow < 0 || safeKeys.length === 0 || matrix.length === 0) {
      return 0
    }
    const existing: unknown = this.#state[rowsPath]
    const baseRows: unknown[] = Array.isArray(existing) ? [...(existing as readonly unknown[])] : []
    this.#ensureTableBaseline(rowsPath, baseRows)
    const touched: number[] = []
    for (let rOffset = 0; rOffset < matrix.length; rOffset += 1) {
      const targetIdx = startRow + rOffset
      if (targetIdx >= baseRows.length) {
        if (!allowAddRow) {
          break
        }
        baseRows.push(newRowTemplate ? { ...newRowTemplate } : {})
      }
      baseRows[targetIdx] = this.#mergePastedRow(
        baseRows[targetIdx],
        safeKeys,
        matrix[rOffset] ?? [],
      )
      touched.push(targetIdx)
    }
    if (touched.length === 0) {
      return 0
    }
    this.#state = { ...this.#state, [rowsPath]: baseRows }
    this.#markEditedRows(rowsPath, touched)
    this.#dirty = true
    this.#onChange()
    return touched.length
  }

  /** Queries a read-only (`mode: 'query'`) orchestration for searchable type-ahead lookup fields. */
  async runLookupQuery(
    bindingKey: string,
    queryInput: string,
    query: string,
  ): Promise<readonly Readonly<Record<string, unknown>>[]> {
    const spec = this.#spec
    if (this.#disposed || spec === undefined || this.#e1 === undefined) {
      return []
    }
    const binding = spec.orchestrations[bindingKey]
    if (binding === undefined || binding.mode !== 'query') {
      return []
    }
    const inputName = queryInput.trim() || 'Query'
    const resolved = { [inputName]: query }
    const payload = buildOrchestrationPayload(binding, resolved)
    const reply = await invokeBindingPayload(this.#e1, binding, resolved, payload)
    const extracted = extractResult(binding, reply)
    if (!Array.isArray(extracted)) {
      return []
    }
    return extracted.filter(
      (entry): entry is Readonly<Record<string, unknown>> =>
        typeof entry === 'object' && entry !== null && !Array.isArray(entry),
    )
  }

  /** Uploads a binary Media Object file (`F00165`) via a declared upload orchestration with size/type guardrails. */
  async uploadBinaryAttachment(options: {
    readonly uploadBinding: string
    readonly refreshBinding: string
    readonly inputs: Readonly<Record<string, BindingExpr>>
    readonly targetStateKey: string
    readonly file: File
    readonly acceptedFileTypes?: readonly string[] | undefined
    readonly maxFileSizeMb?: number | undefined
  }): Promise<void> {
    const spec = this.#spec
    if (this.#disposed || spec === undefined || this.#e1 === undefined) {
      return
    }
    const validationErr = validateBinaryAttachment(
      options.file,
      options.acceptedFileTypes,
      options.maxFileSizeMb,
    )
    if (validationErr !== undefined) {
      this.#notice = {
        status: 'failure',
        headline: 'Attachment rejected',
        guidance: validationErr,
      }
      this.#onChange()
      return
    }
    const binding = spec.orchestrations[options.uploadBinding]
    if (binding === undefined) {
      return
    }
    const contentBase64 = await readFileAsBase64(options.file)
    const resolvedBase = resolveInputs(options.inputs, this.context())
    const uploadAction: CallAction = {
      type: 'callOrchestration',
      binding: options.uploadBinding,
      inputs: {
        ...Object.fromEntries(
          Object.entries(resolvedBase).map(([k, v]) => [k, formatDisplayValue(v)]),
        ),
        File_Name: options.file.name,
        Mime_Type: options.file.type || 'application/octet-stream',
        Size_Bytes: options.file.size,
        Content_Base64: contentBase64,
      },
      confirm: binding.mode === 'mutation',
      onSuccess: [
        {
          type: 'callOrchestration',
          binding: options.refreshBinding,
          inputs: options.inputs,
          targetStateKey: options.targetStateKey,
        },
      ],
    }
    await this.runActions([uploadAction])
  }

  /** Sends an operator email summary through a declared EnterpriseOne email orchestration. */
  async sendEmailSummary(
    bindingKey: string,
    inputs: Readonly<Record<string, string>>,
  ): Promise<boolean> {
    const spec = this.#spec
    if (this.#disposed || spec === undefined || this.#e1 === undefined) {
      return false
    }
    const binding = spec.orchestrations[bindingKey]
    if (binding === undefined) {
      return false
    }
    const myRun = ++this.#runSeq
    const startedAt = this.#env.now()
    this.#busy = true
    this.#notice = undefined
    this.#onChange()
    try {
      const reply = await this.#e1.client.invoke(
        binding.name,
        buildOrchestrationPayload(binding, inputs),
      )
      if (this.#disposed || myRun !== this.#runSeq) {
        return false
      }
      this.#lastResponse = reply
      const outcome = classifyJdeOutcome(reply)
      this.#recordActivity({
        orchestration: binding.name,
        label: binding.label,
        mode: binding.mode,
        status: outcome.status,
        durationMs: Math.max(0, this.#env.now() - startedAt),
        message: outcome.message,
        inputsSummary: summarizeInputs(inputs),
      })
      this.#notice = {
        status: outcome.status,
        headline:
          outcome.status === 'success' ? 'Summary email sent' : 'Could not send summary email',
        guidance: outcome.message,
      }
      this.#busy = false
      this.#onChange()
      return outcome.status === 'success'
    } catch (caught: unknown) {
      if (myRun !== this.#runSeq) {
        return false
      }
      const status: JdeOutcomeStatus = caught instanceof OutcomeUnknownError ? 'unknown' : 'failure'
      const guidance = caught instanceof Error ? caught.message : String(caught)
      this.#recordActivity({
        orchestration: binding.name,
        label: binding.label,
        mode: binding.mode,
        status,
        durationMs: Math.max(0, this.#env.now() - startedAt),
        message: guidance,
        inputsSummary: summarizeInputs(inputs),
      })
      this.#notice = { status, headline: 'Could not send summary email', guidance }
      this.#busy = false
      this.#onChange()
      return false
    }
  }

  /** Validates visible form fields and declarative cross-field rules before running actions. */
  runFormActions(
    fields: readonly FormFieldSpec[],
    actions: readonly StackAction[],
    validations?: readonly FormValidationRule[],
  ): void {
    if (actionsRequireFormValidation(actions)) {
      const ctx = this.context()
      const errors = validateFormFields(fields, ctx)
      const formErrors = validateFormRules(validations, ctx, errors)
      if (Object.keys(errors).length > 0 || formErrors.length > 0) {
        this.#fieldErrors = errors
        this.#formErrors = formErrors
        this.#notice = undefined
        this.#onChange()
        return
      }
    }
    if (Object.keys(this.#fieldErrors).length > 0 || this.#formErrors.length > 0) {
      this.#fieldErrors = {}
      this.#formErrors = []
      this.#onChange()
    }
    void this.runActions(actions)
  }

  dismissConfirm(): void {
    this.#pendingConfirm = undefined
    this.#onChange()
  }

  #blockIfBulkGridInvalid(
    spec: StackSpec,
    bulk: TableBulkActionSpec,
    rows: readonly Readonly<Record<string, unknown>>[],
  ): boolean {
    const matchingTable = findMatchingEditableTable(
      spec,
      (table) =>
        table.bulkAction?.binding === bulk.binding && table.bulkAction?.label === bulk.label,
    )
    if (matchingTable === undefined) {
      return false
    }
    const gridErrors = collectTableValidationErrors(matchingTable.columns, rows)
    if (gridErrors.length === 0) {
      return false
    }
    this.#notice = { status: 'failure', ...summarizeGridErrors(gridErrors) }
    this.#onChange()
    return true
  }

  /** Runs a table bulk action across all checked rows sequentially with single confirmation and live progress. */
  runBulkAction(
    bulk: TableBulkActionSpec,
    rows: readonly Readonly<Record<string, unknown>>[],
    onSuccessClear?: () => void,
  ): void {
    const spec = this.#spec
    if (spec === undefined || rows.length === 0) {
      return
    }
    const binding = spec.orchestrations[bulk.binding]
    if (binding === undefined || this.#blockIfBulkGridInvalid(spec, bulk, rows)) {
      return
    }
    const confirms =
      binding.mode === 'mutation' && (bulk.confirm === true || binding.confirmMessage !== undefined)
    if (confirms) {
      const prompt = buildBulkConfirmPrompt({
        spec,
        bulk,
        binding,
        rows,
        user: this.#e1?.user,
      })
      this.#promptConfirm({
        title: prompt.title,
        message: prompt.message,
        actionLabel: prompt.actionLabel,
        run: () => this.#executeBulk(bulk, binding, rows, onSuccessClear),
      })
      return
    }
    void this.#executeBulk(bulk, binding, rows, onSuccessClear)
  }

  async #invokeBulkRow(
    bulk: TableBulkActionSpec,
    binding: OrchestrationBinding,
    row: Readonly<Record<string, unknown>>,
    myRun: number,
  ): Promise<{ readonly status: JdeOutcomeStatus | 'stale'; readonly message: string }> {
    if (this.#disposed || this.#e1 === undefined) {
      return { status: 'stale', message: '' }
    }
    const resolvedInputs = resolveInputs(bulk.inputs, this.context(row))
    const payload = buildOrchestrationPayload(binding, resolvedInputs)
    const startedAt = this.#env.now()
    try {
      const reply = await invokeBindingPayload(this.#e1, binding, resolvedInputs, payload)
      if (this.#disposed || myRun !== this.#runSeq) {
        return { status: 'stale', message: '' }
      }
      this.#lastResponse = reply
      const outcome = classifyJdeOutcome(reply)
      this.#recordActivity({
        orchestration: binding.name,
        label: bulk.label,
        mode: binding.mode,
        status: outcome.status,
        durationMs: Math.max(0, this.#env.now() - startedAt),
        message: outcome.message,
        inputsSummary: summarizeInputs(resolvedInputs),
      })
      return { status: outcome.status, message: outcome.message }
    } catch (caught: unknown) {
      if (this.#disposed || myRun !== this.#runSeq) {
        return { status: 'stale', message: '' }
      }
      const message = caught instanceof Error ? caught.message : String(caught)
      const status: JdeOutcomeStatus = caught instanceof OutcomeUnknownError ? 'unknown' : 'failure'
      this.#recordActivity({
        orchestration: binding.name,
        label: bulk.label,
        mode: binding.mode,
        status,
        durationMs: Math.max(0, this.#env.now() - startedAt),
        message,
        inputsSummary: summarizeInputs(resolvedInputs),
      })
      return { status, message }
    }
  }

  async #executeBulk(
    bulk: TableBulkActionSpec,
    binding: OrchestrationBinding,
    rows: readonly Readonly<Record<string, unknown>>[],
    onSuccessClear?: () => void,
  ): Promise<void> {
    const spec = this.#spec
    const specId = spec?.meta.id
    if (this.#disposed || this.#e1 === undefined || spec === undefined || specId === undefined) {
      return
    }
    if (binding.mode === 'mutation') {
      const syntheticCall: CallAction = {
        type: 'callOrchestration',
        binding: bulk.binding,
        inputs: bulk.inputs,
      }
      const tagFaults = findBadQualityTagsForCall(spec, syntheticCall, this.#tagSnapshot())
      if (
        !this.#preflightMutationGate({
          label: bulk.label,
          orchestration: binding.name,
          mode: binding.mode,
          tagFaults,
        })
      ) {
        return
      }
    }
    const lockResult = await holdStackBulkLock(
      specId,
      async () => {
        const unacknowledged = await readBulkLedgerAsync(specId, this.#env)
        if (unacknowledged !== undefined) {
          this.#recoveredBulk = unacknowledged
          this.#notice = {
            status: 'unknown',
            headline: 'Review previous batch before starting a new one',
            guidance:
              'An earlier batch stopped or was interrupted. Dismiss the recovery notice once you have checked JD Edwards.',
          }
          this.#onChange()
          return
        }
        this.#transitionPhase({ type: 'START_BULK' })
        try {
          await this.#withCloseGuard(true, () =>
            this.#runLockedBulk(specId, bulk, binding, rows, onSuccessClear),
          )
        } finally {
          this.#transitionPhase({ type: 'FINISH_BULK' })
        }
      },
      this.#env,
    )
    if (lockResult.kind === 'busy') {
      this.#notice = {
        status: 'unknown',
        headline: `${bulk.label} is already running`,
        guidance:
          'Another tab is currently running a batch for this Stack. Wait for it to finish before starting another.',
      }
      this.#onChange()
    }
  }

  async #runLockedBulk(
    specId: string,
    bulk: TableBulkActionSpec,
    binding: OrchestrationBinding,
    rows: readonly Readonly<Record<string, unknown>>[],
    onSuccessClear?: () => void,
  ): Promise<void> {
    const myRun = ++this.#runSeq
    let succeeded = 0
    let failed = 0
    const outcomes: BulkRowOutcome[] = []
    this.#busy = true
    this.#notice = undefined
    this.#bulkSummary = undefined
    this.#recoveredBulk = undefined
    this.#bulkProgress = {
      label: bulk.label,
      completed: 0,
      total: rows.length,
      succeeded: 0,
      failed: 0,
    }
    await writeBulkLedgerAsync(
      {
        ownerId: this.#env.ownerId,
        specId,
        label: bulk.label,
        total: rows.length,
        completed: 0,
        succeeded: 0,
        failed: 0,
        status: 'running',
        message: 'Batch started.',
        updatedAt: this.#env.now(),
      },
      this.#env,
    )
    this.#onChange()

    for (let i = 0; i < rows.length; i += 1) {
      const row = rows[i]
      if (row === undefined) {
        continue
      }
      if (this.#disposed) {
        return
      }
      const res = await this.#invokeBulkRow(bulk, binding, row, myRun)
      if (this.#disposed || res.status === 'stale') {
        return
      }
      outcomes.push({ rowIndex: i, row, status: res.status, message: res.message })
      if (res.status === 'unknown') {
        const stoppedLedger: BulkLedgerRecord = {
          ownerId: this.#env.ownerId,
          specId,
          label: bulk.label,
          total: rows.length,
          completed: i + 1,
          succeeded,
          failed,
          status: 'stopped',
          message: res.message,
          updatedAt: this.#env.now(),
        }
        await writeBulkLedgerAsync(stoppedLedger, this.#env)
        this.#finishBulkStopped(
          bulk,
          i + 1,
          rows.length,
          succeeded,
          failed,
          res.message,
          outcomes,
          stoppedLedger,
        )
        return
      }
      if (res.status === 'success') {
        succeeded += 1
      } else {
        failed += 1
      }
      this.#bulkProgress = {
        label: bulk.label,
        completed: i + 1,
        total: rows.length,
        succeeded,
        failed,
      }
      await writeBulkLedgerAsync(
        {
          ownerId: this.#env.ownerId,
          specId,
          label: bulk.label,
          total: rows.length,
          completed: i + 1,
          succeeded,
          failed,
          status: 'running',
          message: `${i + 1} of ${rows.length} rows processed.`,
          updatedAt: this.#env.now(),
        },
        this.#env,
      )
      this.#onChange()
    }

    await clearBulkLedgerAsync(specId, this.#env)
    await this.#finishBulkDone(bulk, rows.length, succeeded, failed, outcomes, onSuccessClear)
  }

  async #finishBulkDone(
    bulk: TableBulkActionSpec,
    total: number,
    succeeded: number,
    failed: number,
    outcomes: readonly BulkRowOutcome[],
    onSuccessClear?: () => void,
  ): Promise<void> {
    this.#busy = false
    this.#bulkProgress = undefined
    const notice: ExecutionNotice = {
      status: failed === 0 ? 'success' : 'failure',
      headline: failed === 0 ? `${bulk.label} completed` : `${bulk.label} finished with issues`,
      guidance:
        failed === 0
          ? formatBulkSuccessGuidance(succeeded, this.#e1?.user)
          : `${succeeded} succeeded, ${failed} failed out of ${total} selected rows.`,
    }
    this.#notice = notice
    this.#bulkSummary =
      failed > 0
        ? {
            bulk,
            label: bulk.label,
            total,
            succeeded,
            failed,
            unconfirmed: 0,
            outcomes,
          }
        : undefined
    if (failed === 0) {
      onSuccessClear?.()
    }
    this.#onChange()
    if (failed === 0 && bulk.onSuccess && bulk.onSuccess.length > 0) {
      await this.runActions(bulk.onSuccess)
      if (this.#notice === undefined) {
        this.#notice = notice
        this.#onChange()
      }
    }
  }

  #finishBulkStopped(
    bulk: TableBulkActionSpec,
    atRow: number,
    total: number,
    succeeded: number,
    failed: number,
    message: string,
    outcomes: readonly BulkRowOutcome[],
    stoppedLedger: BulkLedgerRecord,
  ): void {
    this.#busy = false
    this.#bulkProgress = undefined
    this.#recoveredBulk = stoppedLedger
    this.#bulkSummary = {
      bulk,
      label: bulk.label,
      total,
      succeeded,
      failed,
      unconfirmed: 1,
      outcomes,
    }
    this.#notice = {
      status: 'unknown',
      headline: `${bulk.label} stopped at row ${atRow} of ${total}`,
      guidance: `${succeeded} completed before an unconfirmed response: ${message}`,
    }
    this.#onChange()
  }

  async runActions(actions: readonly StackAction[], item?: Record<string, unknown>): Promise<void> {
    for (let index = 0; index < actions.length; index += 1) {
      const action = actions[index]
      if (action === undefined) {
        continue
      }
      const keepGoing = await this.#runSingle(action, actions.slice(index + 1), item)
      if (!keepGoing) {
        return
      }
    }
  }

  #triggerOnEnter(spec: StackSpec, cardId: string): void {
    const card = spec.cards.find((candidate) => candidate.id === cardId)
    if (card?.onEnter && card.onEnter.length > 0) {
      this.#lastRefreshedAt = this.#env.now()
      void this.runActions(card.onEnter)
    }
  }

  #applyReply(action: CallAction, binding: OrchestrationBinding, reply: unknown): boolean {
    this.#lastResponse = reply
    const outcome = classifyJdeOutcome(reply)
    if (action.targetStateKey !== undefined) {
      this.#state = { ...this.#state, [action.targetStateKey]: extractResult(binding, reply) }
      this.#tableBaselines.delete(action.targetStateKey)
      this.#editedTableRows.delete(action.targetStateKey)
      const nextHref = extractNextPageHref(reply)
      if (nextHref !== undefined) {
        this.#nextPageLinks.set(action.targetStateKey, {
          bindingKey: action.binding,
          href: nextHref,
        })
      } else {
        this.#nextPageLinks.delete(action.targetStateKey)
      }
    }
    if (binding.mode === 'mutation' || outcome.status !== 'success') {
      this.#notice = {
        status: outcome.status,
        headline: outcomeHeadline(binding, outcome.status),
        guidance: outcome.message,
      }
    }
    return outcome.status === 'success'
  }

  #blockIfReconcilePending(label: string): boolean {
    if (this.#pendingReconcile === undefined) {
      return false
    }
    this.#notice = {
      status: 'unknown',
      headline: `Review unconfirmed ${this.#pendingReconcile.label} before running ${label}`,
      guidance:
        'An earlier update was not confirmed by JD Edwards. Check EnterpriseOne and acknowledge the reconciliation notice before sending another write.',
    }
    this.#onChange()
    return true
  }

  async #recordMutationCheckpoint(
    bindingKey: string,
    orchestration: string,
    label: string,
    inputsSummary: string,
    status: 'in-flight' | 'unknown',
    message: string,
  ): Promise<MutationCheckpoint> {
    const checkpoint: MutationCheckpoint = {
      specId: this.#activeSpecId,
      bindingKey,
      orchestration,
      label,
      inputsSummary,
      status,
      message,
      updatedAt: this.#env.now(),
    }
    await writeMutationCheckpointAsync(checkpoint, this.#env)
    return checkpoint
  }

  #prepareCallInput(
    action: CallAction,
    binding: OrchestrationBinding,
    item?: Record<string, unknown>,
  ) {
    const resolvedInputs = resolveInputs(action.inputs, this.context(item))
    const repeatingRows =
      binding.inputFormat === 'repeating'
        ? resolveRepeatingRows(action, this.#state, (row) => this.context(row))
        : undefined
    const payload = buildOrchestrationPayload(binding, resolvedInputs, repeatingRows)
    const inputsSummary =
      repeatingRows !== undefined
        ? `${summarizeInputs(resolvedInputs)} (${repeatingRows.length} detail ${repeatingRows.length === 1 ? 'row' : 'rows'})`
        : summarizeInputs(resolvedInputs)
    return { resolvedInputs, payload, inputsSummary }
  }

  async #settleMutationCheckpoint(
    bindingKey: string,
    binding: OrchestrationBinding,
    inputsSummary: string,
    status: JdeOutcomeStatus,
    message: string,
  ): Promise<void> {
    if (binding.mode !== 'mutation' || this.#activeSpecId === '') {
      return
    }
    if (status === 'unknown') {
      this.#pendingReconcile = await this.#recordMutationCheckpoint(
        bindingKey,
        binding.name,
        binding.label,
        inputsSummary,
        'unknown',
        message,
      )
      this.#reconcileCheck = INITIAL_RECONCILE_CHECK
    } else {
      await clearMutationCheckpointAsync(this.#activeSpecId, this.#env)
    }
  }

  async #startMutationCheckpoint(
    bindingKey: string,
    binding: OrchestrationBinding,
    inputsSummary: string,
  ): Promise<void> {
    if (binding.mode === 'mutation' && this.#activeSpecId !== '') {
      await this.#recordMutationCheckpoint(
        bindingKey,
        binding.name,
        binding.label,
        inputsSummary,
        'in-flight',
        'Waiting for EnterpriseOne to confirm this update.',
      )
    }
  }

  async #handleCallFailure(
    bindingKey: string,
    binding: OrchestrationBinding,
    inputsSummary: string,
    startedAt: number,
    caught: unknown,
  ): Promise<false> {
    const status: JdeOutcomeStatus = caught instanceof OutcomeUnknownError ? 'unknown' : 'failure'
    const guidance = caught instanceof Error ? caught.message : String(caught)
    await this.#settleMutationCheckpoint(bindingKey, binding, inputsSummary, status, guidance)
    this.#recordActivity({
      orchestration: binding.name,
      label: binding.label,
      mode: binding.mode,
      status,
      durationMs: Math.max(0, this.#env.now() - startedAt),
      message: guidance,
      inputsSummary,
    })
    this.#notice = { status, headline: outcomeHeadline(binding, status), guidance }
    this.#busy = false
    this.#onChange()
    return false
  }

  #canExecuteCall(action: CallAction, binding: OrchestrationBinding): boolean {
    if (this.#e1 === undefined) {
      return false
    }
    if (binding.mode !== 'mutation') {
      return true
    }
    const tagFaults =
      this.#spec !== undefined
        ? findBadQualityTagsForCall(this.#spec, action, this.#tagSnapshot())
        : []
    return this.#preflightMutationGate({
      label: binding.label,
      orchestration: binding.name,
      mode: binding.mode,
      tagFaults,
    })
  }

  #finishWorkPhase(requiresReconcile: boolean): void {
    this.#busy = false
    this.#transitionPhase(
      requiresReconcile ? { type: 'REQUIRE_RECONCILE' } : { type: 'FINISH_WORK' },
    )
  }

  async #afterCallCompleted(
    ok: boolean,
    binding: OrchestrationBinding,
    action: CallAction,
    item?: Record<string, unknown>,
  ): Promise<void> {
    if (!ok) {
      return
    }
    if (binding.mode === 'mutation') {
      this.invalidateResources()
    }
    if (action.onSuccess) {
      await this.runActions(action.onSuccess, item)
    }
  }

  async #executeCall(
    action: CallAction,
    binding: OrchestrationBinding,
    item?: Record<string, unknown>,
  ): Promise<boolean> {
    const e1 = this.#e1
    if (!this.#canExecuteCall(action, binding) || e1 === undefined) {
      return false
    }
    const myRun = ++this.#runSeq
    const startedAt = this.#env.now()
    this.#busy = true
    this.#transitionPhase({ type: 'START_WORK' })
    this.#notice = undefined
    this.#onChange()
    const { resolvedInputs, payload, inputsSummary } = this.#prepareCallInput(action, binding, item)
    await this.#startMutationCheckpoint(action.binding, binding, inputsSummary)
    if (this.#disposed || myRun !== this.#runSeq) {
      return false
    }
    try {
      const reply = await this.#withCloseGuard(binding.mode === 'mutation', () =>
        invokeBindingPayload(e1, binding, resolvedInputs, payload),
      )
      if (this.#disposed || myRun !== this.#runSeq) {
        return false
      }
      const outcome = classifyJdeOutcome(reply)
      await this.#settleMutationCheckpoint(
        action.binding,
        binding,
        inputsSummary,
        outcome.status,
        outcome.message,
      )
      this.#recordActivity({
        orchestration: binding.name,
        label: binding.label,
        mode: binding.mode,
        status: outcome.status,
        durationMs: Math.max(0, this.#env.now() - startedAt),
        message: outcome.message,
        inputsSummary,
      })
      const ok = this.#applyReply(action, binding, reply)
      this.#finishWorkPhase(outcome.status === 'unknown')
      this.#onChange()
      await this.#afterCallCompleted(ok, binding, action, item)
      return ok
    } catch (caught: unknown) {
      if (myRun !== this.#runSeq) {
        return false
      }
      const res = await this.#handleCallFailure(
        action.binding,
        binding,
        inputsSummary,
        startedAt,
        caught,
      )
      this.#finishWorkPhase(this.#pendingReconcile !== undefined)
      return res
    }
  }

  #requestConfirmation(
    action: CallAction,
    binding: OrchestrationBinding,
    remaining: readonly StackAction[],
    item?: Record<string, unknown>,
  ): void {
    this.#promptConfirm({
      title: binding.confirmTitle ?? `Confirm ${binding.label}?`,
      message:
        binding.confirmMessage ??
        `Run ${binding.name} in JD Edwards EnterpriseOne as ${this.#e1?.user.userId ?? ''}?`,
      actionLabel: binding.confirmActionLabel ?? binding.label,
      run: () => this.#executeCall(action, binding, item),
      remaining,
      item,
    })
  }

  #ensureScriptSupported(script: StackScript, inputsSummary: string): boolean {
    const support = this.#env.checkScriptSupport
      ? this.#env.checkScriptSupport()
      : checkScriptRuntimeSupport()
    if (support.supported) {
      return true
    }
    const guidance =
      support.reason ?? 'This browser does not meet the requirements to run confined Stack scripts.'
    this.#recordActivity({
      orchestration: `script:${script.label}`,
      label: script.label,
      mode: 'script',
      status: 'failure',
      durationMs: 0,
      message: guidance,
      inputsSummary,
    })
    this.#notice = {
      status: 'failure',
      headline: `${script.label} unavailable in this browser`,
      guidance,
    }
    this.#onChange()
    return false
  }

  async #settleScriptCheckpoint(
    script: StackScript,
    inputsSummary: string,
    status: JdeOutcomeStatus,
    message: string,
  ): Promise<void> {
    if (script.mutates !== true || this.#activeSpecId === '') {
      return
    }
    if (status === 'unknown') {
      this.#pendingReconcile = await this.#recordMutationCheckpoint(
        script.label,
        `script:${script.label}`,
        script.label,
        inputsSummary,
        'unknown',
        message,
      )
    } else {
      await clearMutationCheckpointAsync(this.#activeSpecId, this.#env)
    }
  }

  #canExecuteScript(script: StackScript, inputsSummary: string): boolean {
    if (this.#spec === undefined || this.#e1 === undefined) {
      return false
    }
    if (!this.#ensureScriptSupported(script, inputsSummary)) {
      return false
    }
    if (script.mutates !== true) {
      return true
    }
    return this.#preflightMutationGate({
      label: script.label,
      orchestration: `script:${script.label}`,
      mode: 'script',
    })
  }

  async #executeScript(script: StackScript, item?: Record<string, unknown>): Promise<boolean> {
    const inputsSummary = item ? '(selected row)' : '(card state)'
    if (!this.#canExecuteScript(script, inputsSummary) || !this.#spec || !this.#e1) {
      return false
    }
    const myRun = ++this.#runSeq
    const startedAt = this.#env.now()
    this.#busy = true
    this.#transitionPhase({ type: 'START_WORK' })
    this.#notice = undefined
    this.#onChange()
    if (script.mutates === true && this.#activeSpecId !== '') {
      await this.#recordMutationCheckpoint(
        script.label,
        `script:${script.label}`,
        script.label,
        inputsSummary,
        'in-flight',
        'Waiting for EnterpriseOne script to finish.',
      )
      if (this.#disposed || myRun !== this.#runSeq) {
        return false
      }
    }
    const { runStackScript } = await import('./script-runner.ts')
    const specRef = this.#spec
    const e1Ref = this.#e1
    const result = await this.#withCloseGuard(script.mutates === true, () =>
      runStackScript({
        spec: specRef,
        script,
        enterpriseOne: e1Ref,
        item,
        getState: (path) => (path === undefined ? this.#state : readPath(this.#state, path)),
        setState: (key, value) => {
          if (myRun === this.#runSeq) {
            this.#state = { ...this.#state, [key]: value }
          }
        },
        navigate: (cardId) => {
          if (myRun === this.#runSeq && this.#spec !== undefined) {
            this.#currentCardId = cardId
            this.#triggerOnEnter(this.#spec, cardId)
          }
        },
        openE1App: e1Ref.openApp,
      }),
    )
    if (myRun !== this.#runSeq) {
      return false
    }
    await this.#settleScriptCheckpoint(script, inputsSummary, result.status, result.message)
    this.#recordActivity({
      orchestration: `script:${script.label}`,
      label: script.label,
      mode: 'script',
      status: result.status,
      durationMs: Math.max(0, this.#env.now() - startedAt),
      message: result.message,
      inputsSummary,
    })
    this.#notice = {
      status: result.status,
      headline: outcomeHeadline({ label: script.label } as OrchestrationBinding, result.status),
      guidance: result.message,
    }
    this.#finishWorkPhase(result.status === 'unknown')
    this.#onChange()
    return result.status === 'success'
  }

  #requestScriptConfirmation(
    script: StackScript,
    remaining: readonly StackAction[],
    item?: Record<string, unknown>,
  ): void {
    this.#promptConfirm({
      title: script.confirmTitle ?? `Run ${script.label}?`,
      message:
        script.confirmMessage ??
        `Run script "${script.label}" in EnterpriseOne as ${this.#e1?.user.userId ?? ''}?`,
      actionLabel: script.confirmActionLabel ?? script.label,
      run: () => this.#executeScript(script, item),
      remaining,
      item,
    })
  }

  async #runCallAction(
    spec: StackSpec,
    action: CallAction,
    remaining: readonly StackAction[],
    item?: Record<string, unknown>,
  ): Promise<boolean> {
    const binding = spec.orchestrations[action.binding]
    if (binding === undefined) {
      return false
    }
    if (binding.inputFormat === 'repeating' && action.repeatingRowsPath?.trim()) {
      const rowsPath = action.repeatingRowsPath.trim()
      const matchingTable = findMatchingEditableTable(spec, (table) => table.rowsPath === rowsPath)
      const rawRows = readPath(this.#state, rowsPath)
      if (matchingTable !== undefined && Array.isArray(rawRows)) {
        const records = rawRows.filter(isPlainRecord)
        const gridErrors = collectTableValidationErrors(matchingTable.columns, records)
        if (gridErrors.length > 0) {
          this.#notice = { status: 'failure', ...summarizeGridErrors(gridErrors) }
          this.#onChange()
          return false
        }
      }
    }
    if (needsConfirmation(action, binding)) {
      this.#requestConfirmation(action, binding, remaining, item)
      return false
    }
    return this.#executeCall(action, binding, item)
  }

  async #runScriptAction(
    spec: StackSpec,
    action: Extract<StackAction, { type: 'runScript' }>,
    remaining: readonly StackAction[],
    item?: Record<string, unknown>,
  ): Promise<boolean> {
    const script = spec.scripts?.[action.scriptId]
    if (script === undefined) {
      return false
    }
    const confirms =
      script.mutates === true && (action.confirm === true || script.confirmMessage !== undefined)
    if (confirms) {
      this.#requestScriptConfirmation(script, remaining, item)
      return false
    }
    return this.#executeScript(script, item)
  }

  #buildAppLaunchRequest(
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

  #runOpenE1Ube(action: Extract<StackAction, { type: 'openE1Ube' }>): boolean {
    const problem = validateE1UbeLaunch({ ubeId: action.ubeId, version: action.version })
    if (problem !== undefined) {
      this.#notice = {
        status: 'failure',
        headline: `Cannot run ${action.ubeId}`,
        guidance: problem,
      }
      this.#onChange()
      return false
    }
    const launched = this.#e1?.runUbe
      ? this.#e1.runUbe({
          ubeId: action.ubeId,
          version: action.version,
          launchAction: action.launchAction,
          promptPO: action.promptPO,
        })
      : false
    if (launched && action.syncRecent === true) {
      this.#e1?.syncRecentReports?.(true)
    }
    const target = [action.ubeId, action.version].filter(Boolean).join(' / ')
    this.#notice = launched
      ? {
          status: 'success',
          headline: `Submitted ${action.ubeId}`,
          guidance: `Launched ${target} in EnterpriseOne.`,
        }
      : {
          status: 'unknown',
          headline: `EnterpriseOne UBE preview (${action.ubeId})`,
          guidance: `${target} requires the EnterpriseOne JAS host (runE1UBE) to launch.`,
        }
    this.#onChange()
    return launched
  }

  #runOpenFastPath(action: Extract<StackAction, { type: 'openFastPath' }>): boolean {
    const problem = validateFastPathCommand(action.command)
    if (problem !== undefined) {
      this.#notice = { status: 'failure', headline: 'Invalid Fast Path', guidance: problem }
      this.#onChange()
      return false
    }
    const launched = this.#e1?.openFastPath ? this.#e1.openFastPath(action.command) : false
    this.#notice = launched
      ? {
          status: 'success',
          headline: `Opened ${action.command}`,
          guidance: `Sent Fast Path ${action.command} to EnterpriseOne.`,
        }
      : {
          status: 'unknown',
          headline: `Fast Path preview (${action.command})`,
          guidance: 'Fast Path navigation requires the EnterpriseOne JAS host (doFastPath).',
        }
    this.#onChange()
    return launched
  }

  async #runPrintZpl(
    action: Extract<StackAction, { type: 'printLabel' }>,
    item?: Record<string, unknown>,
  ): Promise<boolean> {
    const ctx = this.context(item)
    const copies =
      action.copies !== undefined ? clampLabelCopies(evaluateExpr(action.copies, ctx)) : 1
    const endpoint = action.printerEndpoint
      ? evaluateText(action.printerEndpoint, ctx).trim()
      : undefined
    const zpl = renderZplLabel(action.zplTemplate ?? '', ctx, copies)
    const printer = this.#env.labelPrinter
    const copyWord = copies === 1 ? 'copy' : 'copies'
    if (printer === undefined) {
      this.#state = { ...this.#state, __lastRenderedZpl: zpl }
      this.#notice = {
        status: 'success',
        headline: `Previewed ZPL label "${action.label}"`,
        guidance: `Prepared ${copies} ${copyWord}. Connect a Bluetooth or TCP 9100 Zebra printer to print directly.`,
      }
      this.#onChange()
      return true
    }
    try {
      await printer.printZpl({ label: action.label, zpl, copies, endpoint })
      this.#state = { ...this.#state, __lastRenderedZpl: zpl }
      this.#notice = {
        status: 'success',
        headline: `Printed "${action.label}"`,
        guidance: `Sent ${copies} ${copyWord} to Zebra printer${endpoint ? ` (${endpoint})` : ''}.`,
      }
      this.#onChange()
      return true
    } catch (caught: unknown) {
      this.#notice = {
        status: 'failure',
        headline: `Could not print "${action.label}"`,
        guidance: caught instanceof Error ? caught.message : String(caught),
      }
      this.#onChange()
      return false
    }
  }

  /** Closes the active UBE PDF preview modal/sheet. */
  dismissPdfPreview(): void {
    if (this.#activePdfPreview === undefined) {
      return
    }
    this.#activePdfPreview = undefined
    this.#onChange()
  }

  async #maybeFetchUbePdf(
    action: Extract<StackAction, { type: 'runUbe' }>,
    jobNumber: string,
    executionServer: string,
  ): Promise<{ readonly fileName: string; readonly dataUri: string } | undefined> {
    if (action.downloadPdf !== true || jobNumber === '' || executionServer === '') {
      return undefined
    }
    const fetched = await this.fetchUbePdf({
      jobNumber,
      executionServer,
      reportName: action.reportName,
      reportVersion: action.reportVersion,
    })
    if (fetched === undefined) {
      return undefined
    }
    this.#activePdfPreview = {
      fileName: fetched.fileName,
      dataUri: fetched.dataUri,
      jobNumber,
      reportName: action.reportName,
    }
    return { fileName: fetched.fileName, dataUri: fetched.dataUri }
  }

  #recordUbeOutcome(
    action: Extract<StackAction, { type: 'runUbe' }>,
    label: string,
    submitted: UbeSubmitResult,
    polled: UbeJobStatusResult | undefined,
    pdf: { readonly fileName: string; readonly dataUri: string } | undefined,
  ): void {
    const executionServer = polled?.executionServer || submitted.executionServer
    const targetKey = action.targetStateKey?.trim() || '__lastUbeReport'
    this.#state = {
      ...this.#state,
      [targetKey]: {
        jobNumber: submitted.jobNumber,
        executionServer,
        reportName: submitted.reportName,
        reportVersion: submitted.reportVersion,
        status: polled?.status ?? 'waiting',
        ...(pdf ? { pdfFileName: pdf.fileName, pdfDataUri: pdf.dataUri } : {}),
      },
    }
    this.#notice = {
      status: 'success',
      headline: pdf ? `PDF ready: ${pdf.fileName}` : `Submitted ${label}`,
      guidance: submitted.jobNumber
        ? `Job ${submitted.jobNumber} (${polled?.status ?? 'submitted'}).`
        : `Report ${action.reportName} submitted to JD Edwards.`,
    }
    this.#onChange()
  }

  async #runUbeAction(action: Extract<StackAction, { type: 'runUbe' }>): Promise<boolean> {
    const label = action.label?.trim() || `${action.reportName} (${action.reportVersion})`
    try {
      const submitted = await this.runUbeReport({
        reportName: action.reportName,
        reportVersion: action.reportVersion,
      })
      if (submitted === undefined) {
        return false
      }
      const polled = submitted.jobNumber
        ? await this.checkUbeJobStatus(submitted.jobNumber).catch(() => undefined)
        : undefined
      const executionServer = polled?.executionServer || submitted.executionServer
      const pdf = await this.#maybeFetchUbePdf(action, submitted.jobNumber, executionServer)
      this.#recordUbeOutcome(action, label, submitted, polled, pdf)
      return true
    } catch (caught: unknown) {
      this.#notice = {
        status: 'failure',
        headline: `Could not run ${label}`,
        guidance: caught instanceof Error ? caught.message : String(caught),
      }
      this.#onChange()
      return false
    }
  }

  async #runPrintLabel(
    spec: StackSpec,
    action: Extract<StackAction, { type: 'printLabel' }>,
    item?: Record<string, unknown>,
  ): Promise<boolean> {
    if (action.format === 'zpl') {
      return await this.#runPrintZpl(action, item)
    }
    const bindingKey = action.binding?.trim() ?? ''
    const binding = spec.orchestrations[bindingKey]
    if (binding === undefined) {
      this.#notice = {
        status: 'failure',
        headline: `Cannot print "${action.label}"`,
        guidance: `Report orchestration "${bindingKey}" is not declared.`,
      }
      this.#onChange()
      return false
    }
    return await this.#executeCall(
      { type: 'callOrchestration', binding: bindingKey, inputs: action.inputs ?? {} },
      binding,
      item,
    )
  }

  #runOpenMessageCenter(): boolean {
    const launched = this.#e1?.openMessageCenter ? this.#e1.openMessageCenter() : false
    this.#notice = launched
      ? {
          status: 'success',
          headline: 'Opened Work Center',
          guidance: 'Opened the EnterpriseOne Work Center.',
        }
      : {
          status: 'unknown',
          headline: 'Work Center preview',
          guidance: 'Opening Work Center requires the EnterpriseOne JAS host (openMessageCenter).',
        }
    this.#onChange()
    return launched
  }

  #runSendE1Email(
    action: Extract<StackAction, { type: 'sendE1Email' }>,
    item?: Record<string, unknown>,
  ): boolean {
    const ctx = this.context(item)
    const formTitle = evaluateText(action.formTitle, ctx)
    const parameterizedURL = evaluateText(action.parameterizedURL, ctx)
    const recipients = action.recipients !== undefined ? evaluateText(action.recipients, ctx) : ''
    const launched = this.#e1?.sendE1Email
      ? this.#e1.sendE1Email({
          formTitle,
          parameterizedURL,
          ...(recipients !== '' ? { recipients } : {}),
          showParameterizedURL: action.showParameterizedURL,
          mailtoInNewWindow: action.mailtoInNewWindow,
        })
      : false
    this.#notice = launched
      ? {
          status: 'success',
          headline: 'Opened EnterpriseOne email',
          guidance: `Prepared Collaborate email "${formTitle || parameterizedURL}".`,
        }
      : {
          status: 'unknown',
          headline: 'Email action preview',
          guidance:
            'Sending shell-native emails requires the EnterpriseOne JAS host (sendEmailRequest).',
        }
    this.#onChange()
    return launched
  }

  #runSendE1MeetingInvite(
    action: Extract<StackAction, { type: 'sendE1MeetingInvite' }>,
    item?: Record<string, unknown>,
  ): boolean {
    const ctx = this.context(item)
    const formTitle = evaluateText(action.formTitle, ctx)
    const parameterizedURL = evaluateText(action.parameterizedURL, ctx)
    const recipients = action.recipients !== undefined ? evaluateText(action.recipients, ctx) : ''
    const launched = this.#e1?.sendE1MeetingInvite
      ? this.#e1.sendE1MeetingInvite({
          formTitle,
          parameterizedURL,
          ...(recipients !== '' ? { recipients } : {}),
          showParameterizedURL: action.showParameterizedURL,
          useThunderbird: action.useThunderbird,
        })
      : false
    this.#notice = launched
      ? {
          status: 'success',
          headline: 'Requested meeting invite (.ics)',
          guidance: `Requested EnterpriseOne iCalendar invite for "${formTitle || parameterizedURL}".`,
        }
      : {
          status: 'unknown',
          headline: 'Meeting invite preview',
          guidance:
            'Requesting shell-native meeting invites requires the EnterpriseOne JAS host (sendMeetingInviteRequest).',
        }
    this.#onChange()
    return launched
  }

  #runOpenE1App(action: OpenAppAction, item?: Record<string, unknown>): boolean {
    const ctx = this.context(item)
    const params: Record<string, string> = {}
    for (const [key, expr] of Object.entries(action.params ?? {})) {
      params[key] = evaluateText(expr, ctx)
    }
    const request = this.#buildAppLaunchRequest(action, params)
    const problem = validateE1AppLaunch(request)
    if (problem !== undefined) {
      this.#notice = {
        status: 'failure',
        headline: `Cannot open ${action.appId}`,
        guidance: problem,
      }
      this.#onChange()
      return false
    }
    const target = [request.appId, request.formId, request.version].filter(Boolean).join(' / ')
    const launched = this.#e1?.openApp ? this.#e1.openApp(request) : false
    this.#recordActivity({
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
    this.#notice = launched
      ? {
          status: 'success',
          headline: `Opened ${request.appId}`,
          guidance: `Launched ${target} in EnterpriseOne.`,
        }
      : {
          status: 'unknown',
          headline: `EnterpriseOne app preview (${request.appId})`,
          guidance: `${target} requires the EnterpriseOne JAS host (runE1App) to open.`,
        }
    this.#onChange()
    return launched
  }

  #runNavigate(spec: StackSpec, action: Extract<StackAction, { type: 'navigate' }>): boolean {
    const guardCheck = this.canNavigateTo(action.cardId)
    if (!guardCheck.allowed) {
      const currentCard = spec.cards.find((candidate) => candidate.id === this.#currentCardId)
      const targetCard = spec.cards.find((candidate) => candidate.id === action.cardId)
      const validated = validateCardFormsForGuard(
        currentCard,
        targetCard?.guard?.allow,
        this.context(),
      )
      this.#fieldErrors = validated.fieldErrors
      this.#formErrors = validated.formErrors
      this.#notice = {
        status: 'unknown',
        headline: 'Complete required step first',
        guidance: guardCheck.reason ?? 'Required step is not complete.',
      }
      this.#onChange()
      return false
    }
    if (action.presentation === 'drawer') {
      this.#drawerCardId = action.cardId
      this.#fieldErrors = {}
      this.#formErrors = []
      this.#onChange()
      this.#triggerOnEnter(spec, action.cardId)
      this.#evaluateReactiveResources()
      return true
    }
    this.#currentCardId = action.cardId
    this.#drawerCardId = undefined
    this.#fieldErrors = {}
    this.#formErrors = []
    this.#notice = undefined
    this.#onChange()
    this.#triggerOnEnter(spec, action.cardId)
    this.#hydrateCardServices(spec, action.cardId)
    this.#evaluateReactiveResources()
    return true
  }

  #isShellHostAction(action: StackAction): action is Extract<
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
  > {
    return (
      action.type === 'openE1App' ||
      action.type === 'openE1Ube' ||
      action.type === 'openFastPath' ||
      action.type === 'openMessageCenter' ||
      action.type === 'sendE1Email' ||
      action.type === 'sendE1MeetingInvite'
    )
  }

  #runShellHostAction(
    action: Extract<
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
    >,
    item?: Record<string, unknown>,
  ): boolean {
    switch (action.type) {
      case 'openE1App':
        return this.#runOpenE1App(action, item)
      case 'openE1Ube':
        return this.#runOpenE1Ube(action)
      case 'openFastPath':
        return this.#runOpenFastPath(action)
      case 'openMessageCenter':
        return this.#runOpenMessageCenter()
      case 'sendE1Email':
        return this.#runSendE1Email(action, item)
      case 'sendE1MeetingInvite':
        return this.#runSendE1MeetingInvite(action, item)
      default:
        return assertNever(action)
    }
  }

  async #executeWriteTag(
    spec: StackSpec,
    action: Extract<StackAction, { type: 'writeTag' }>,
    item?: Record<string, unknown>,
  ): Promise<boolean> {
    const tagSpec = spec.tags?.[action.tag]
    const label = tagSpec?.label ?? action.tag
    if (
      !this.#preflightMutationGate({
        label: `Write PLC Tag (${label})`,
        orchestration: `tag:${action.tag}`,
        mode: 'app',
      })
    ) {
      return false
    }
    if (tagSpec === undefined || tagSpec.mode !== 'write') {
      const guidance =
        tagSpec === undefined
          ? `PLC tag "${action.tag}" is not declared in spec.tags.`
          : `PLC tag "${label}" is read-only and cannot be written by writeTag.`
      this.#notice = { status: 'failure', headline: 'Tag write blocked', guidance }
      this.#onChange()
      return false
    }
    if (this.#tagBridge === undefined) {
      this.#notice = {
        status: 'failure',
        headline: 'PLC tag bridge unavailable',
        guidance: `Tag "${label}" can only be written inside Ignition Perspective or Studio HMI Preview.`,
      }
      this.#onChange()
      return false
    }
    const value = evaluateExpr(action.value, this.context(item))
    const startedAt = this.#env.now()
    try {
      await this.#tagBridge.writeTag(action.tag, value)
      this.#recordActivity({
        orchestration: `tag:${action.tag}`,
        label: `Write PLC Tag (${label})`,
        mode: 'app',
        status: 'success',
        durationMs: Math.max(0, this.#env.now() - startedAt),
        message: `Wrote ${formatDisplayValue(value)} to ${tagSpec.defaultPath ?? action.tag}.`,
        inputsSummary: `${action.tag}=${formatDisplayValue(value)}`,
      })
      this.#onChange()
      return true
    } catch (caught: unknown) {
      const guidance = caught instanceof Error ? caught.message : String(caught)
      this.#recordActivity({
        orchestration: `tag:${action.tag}`,
        label: `Write PLC Tag (${label})`,
        mode: 'app',
        status: 'failure',
        durationMs: Math.max(0, this.#env.now() - startedAt),
        message: guidance,
        inputsSummary: `${action.tag}=${formatDisplayValue(value)}`,
      })
      this.#notice = { status: 'failure', headline: `Could not write tag "${label}"`, guidance }
      this.#onChange()
      return false
    }
  }

  #runWriteTagAction(
    spec: StackSpec,
    action: Extract<StackAction, { type: 'writeTag' }>,
    remaining: readonly StackAction[],
    item?: Record<string, unknown>,
  ): Promise<boolean> {
    if (action.confirm !== true) {
      return this.#executeWriteTag(spec, action, item)
    }
    const tagSpec = spec.tags?.[action.tag]
    const label = tagSpec?.label ?? action.tag
    const valueText = evaluateText(action.value, this.context(item))
    this.#promptConfirm({
      title: `Write PLC tag "${label}"?`,
      message: `Set ${tagSpec?.defaultPath ?? action.tag} to "${valueText}"?`,
      actionLabel: 'Write Tag',
      run: () => this.#executeWriteTag(spec, action, item),
      remaining,
      item,
    })
    return Promise.resolve(false)
  }

  #resetSessionState(spec: StackSpec): void {
    this.#state = { ...spec.initialState }
    this.#tableBaselines.clear()
    this.#editedTableRows.clear()
    this.#fieldErrors = {}
    this.#formErrors = []
    this.#notice = undefined
    this.#dirty = false
    this.#onChange()
  }

  #isUiStateAction(
    action: StackAction,
  ): action is Extract<
    StackAction,
    { type: 'setState' | 'resetState' | 'navigate' | 'closeDrawer' }
  > {
    return (
      action.type === 'setState' ||
      action.type === 'resetState' ||
      action.type === 'navigate' ||
      action.type === 'closeDrawer'
    )
  }

  #runUiStateAction(
    spec: StackSpec,
    action: Extract<StackAction, { type: 'setState' | 'resetState' | 'navigate' | 'closeDrawer' }>,
    item?: Record<string, unknown>,
  ): boolean {
    if (action.type === 'setState') {
      this.setState(action.key, evaluateExpr(action.value, this.context(item)))
      return true
    }
    if (action.type === 'resetState') {
      this.#resetSessionState(spec)
      return true
    }
    if (action.type === 'navigate') {
      return this.#runNavigate(spec, action)
    }
    this.closeDrawer()
    return true
  }

  async #runSingle(
    action: StackAction,
    remaining: readonly StackAction[],
    item?: Record<string, unknown>,
  ): Promise<boolean> {
    const spec = this.#spec
    if (spec === undefined) {
      return false
    }
    if (this.#isShellHostAction(action)) {
      return this.#runShellHostAction(action, item)
    }
    if (this.#isUiStateAction(action)) {
      return this.#runUiStateAction(spec, action, item)
    }
    switch (action.type) {
      case 'callOrchestration':
        return this.#runCallAction(spec, action, remaining, item)
      case 'runScript':
        return this.#runScriptAction(spec, action, remaining, item)
      case 'printLabel':
        return this.#runPrintLabel(spec, action, item)
      case 'runUbe':
        return this.#runUbeAction(action)
      case 'writeTag':
        return this.#runWriteTagAction(spec, action, remaining, item)
      case 'runTransaction':
        return this.#runTransactionAction(spec, action, remaining, item)
      default:
        return assertNever(action)
    }
  }
}
