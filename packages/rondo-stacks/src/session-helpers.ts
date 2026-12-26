import {
  isSensitiveFieldKey,
  parseJdeDateIso,
  REDACTED_VALUE,
  redactInlineSecrets,
} from '@tamesystems/jde-wire'
import type { EnterpriseOne } from '@tamesystems/rondo-host'

import { actionTreeRequiresFormValidation, projectReadOnlyActions } from './action-descriptors.ts'
import { collectBlocksInTree, walkBlockTree } from './block-descriptors.ts'
import type { JdeOutcomeStatus } from './classify.ts'
import {
  evaluateExpr,
  evaluatePredicate,
  evaluateText,
  formatDisplayValue,
  readPath,
  type EvalContext,
} from './eval.ts'
import { validateValue } from './field-rules.ts'
import { extractBindingResult } from './invoke-binding.ts'
import { parseScaleWeightValue, validateScaleWeightReading } from './peripherals.ts'
import { parseDecimalNumber } from './values.ts'
import type {
  BindingExpr,
  FormFieldSpec,
  FormValidationRule,
  OrchestrationBinding,
  PredicateExpr,
  StackAction,
  StackBlock,
  StackCard,
  StackSpec,
  TableBulkActionSpec,
} from './spec.ts'
import { formatColumnSummaryValue } from './table-utils.ts'

// Pure validation, payload, prompt, and media-object helper functions shared across StackSession
// and its internal domain controllers (`session-bulk`, `session-attachments`, `session-transactions`).

export type CallAction = Extract<StackAction, { type: 'callOrchestration' }>
export type OpenAppAction = Extract<StackAction, { type: 'openE1App' }>

export const MAX_ACTIVITY_ENTRIES = 100

export function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function summarizeInputs(inputs: Readonly<Record<string, unknown>>): string {
  const pairs = Object.entries(inputs).slice(0, 6)
  if (pairs.length === 0) {
    return '(no inputs)'
  }
  return pairs
    .map(([key, value]) => {
      if (isSensitiveFieldKey(key)) {
        return `${key}=${REDACTED_VALUE}`
      }
      const text = redactInlineSecrets(formatDisplayValue(value))
      return `${key}=${text.length > 40 ? `${text.slice(0, 40)}…` : text}`
    })
    .join(', ')
}

export function summarizeReconcilePayload(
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

export function findTableBlocksInList(
  blocks: readonly StackBlock[],
  out: Extract<StackBlock, { kind: 'table' }>[],
): void {
  out.push(
    ...collectBlocksInTree(
      blocks,
      (block): block is Extract<StackBlock, { kind: 'table' }> => block.kind === 'table',
    ),
  )
}

export function findMatchingEditableTable(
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
  return `${sumCol.label}: ${formatColumnSummaryValue(sumCol, rows, undefined, 'sum')}`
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

export function formatBulkSuccessGuidance(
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

export function buildBulkConfirmPrompt(options: {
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

export function summarizeGridErrors(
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

export function resolveRepeatingRows(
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

export function resolveInputs(
  inputs: Readonly<Record<string, BindingExpr>>,
  ctx: EvalContext,
): Record<string, unknown> {
  const resolved: Record<string, unknown> = {}
  for (const [name, expr] of Object.entries(inputs)) {
    resolved[name] = evaluateExpr(expr, ctx)
  }
  return resolved
}

export function extractResult(binding: OrchestrationBinding, response: unknown): unknown {
  return extractBindingResult(binding, response)
}

export function outcomeHeadline(binding: OrchestrationBinding, status: JdeOutcomeStatus): string {
  if (status === 'success') {
    return `${binding.label} succeeded`
  }
  if (status === 'failure') {
    return `${binding.label} failed`
  }
  return `${binding.label} unconfirmed`
}

export function needsConfirmation(action: CallAction, binding: OrchestrationBinding): boolean {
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

function isExplicitBlankSelectOption(field: FormFieldSpec, raw: unknown): boolean {
  return (
    field.kind === 'select' &&
    typeof raw === 'string' &&
    raw.length > 0 &&
    raw.trim() === '' &&
    (field.options?.some((opt) => opt.value === raw || opt.value === ' ') ?? false)
  )
}

function resolveDynamicBound(
  staticBound: number | undefined,
  expr: BindingExpr | undefined,
  ctx: EvalContext,
): number | undefined {
  if (expr !== undefined) {
    const evaluated = parseDecimalNumber(evaluateExpr(expr, ctx), { allowCurrencyAndCommas: true })
    if (evaluated !== undefined) {
      return evaluated
    }
  }
  return staticBound
}

function validateRfidBatchField(
  field: FormFieldSpec,
  ctx: EvalContext,
  raw: unknown,
): string | undefined {
  const required =
    field.required === true ||
    (field.requiredWhen !== undefined && evaluatePredicate(field.requiredWhen, ctx))
  const epcs = Array.isArray(raw)
    ? raw.filter((entry): entry is string => typeof entry === 'string' && entry.trim() !== '')
    : []
  if (required && epcs.length === 0) {
    return `Sweep at least one ${field.label} tag.`
  }
  const maxTags = field.rfid?.maxTags
  if (typeof maxTags === 'number' && epcs.length > maxTags) {
    return `At most ${maxTags} RFID tags are allowed for ${field.label}.`
  }
  return undefined
}

export function validateSingleField(field: FormFieldSpec, ctx: EvalContext): string | undefined {
  const raw = readPath(ctx.state, field.stateKey)
  if (field.kind === 'rfidBatch') {
    return validateRfidBatchField(field, ctx, raw)
  }
  if (
    field.kind === 'scaleWeight' &&
    raw != null &&
    !(typeof raw === 'string' && raw.trim() === '')
  ) {
    return validateScaleWeightReading(parseScaleWeightValue(raw), field.scale).reason
  }
  return validateStandardField(field, ctx, raw)
}

function validateDateFieldValue(field: FormFieldSpec, raw: unknown): string | undefined {
  if (field.kind !== 'date' || raw === undefined || raw === null) {
    return undefined
  }
  const dateText = formatDisplayValue(raw).trim()
  return dateText !== '' && parseJdeDateIso(dateText) === undefined
    ? 'Enter a valid date.'
    : undefined
}

function resolveValidationRuleKind(field: FormFieldSpec): 'text' | 'number' | 'switch' {
  if (field.kind === 'switch') {
    return 'switch'
  }
  return field.kind === 'number' || field.kind === 'quantity' ? 'number' : 'text'
}

function validateStandardField(
  field: FormFieldSpec,
  ctx: EvalContext,
  raw: unknown,
): string | undefined {
  const isTextLike = field.kind === 'text' || field.kind === 'textarea' || field.kind === 'scan'
  const ruleKind = resolveValidationRuleKind(field)
  const isNumberLike = ruleKind === 'number'
  const required =
    field.required === true ||
    (field.requiredWhen !== undefined && evaluatePredicate(field.requiredWhen, ctx))
  const issue = validateValue(
    {
      label: field.label,
      kind: ruleKind,
      required,
      requiredMessage: missingFieldMessage(field),
      invalidNumberMessage: 'Enter a valid number.',
      minMessage: (min) => `Must be at least ${min}.`,
      maxMessage: (max) => `Must be at most ${max}.`,
      maxLengthMessage: (maxLength) => `Must be at most ${maxLength} characters.`,
      min: isNumberLike ? resolveDynamicBound(field.min, field.minExpr, ctx) : undefined,
      max: isNumberLike ? resolveDynamicBound(field.max, field.maxExpr, ctx) : undefined,
      maxLength: isTextLike ? field.maxLength : undefined,
      explicitBlankAllowed: isExplicitBlankSelectOption(field, raw),
      checkRawLength: true,
    },
    raw,
  )
  return issue?.message ?? validateDateFieldValue(field, raw)
}

export function validateFormFields(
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

export function validateFormRulesBySeverity(
  validations: readonly FormValidationRule[] | undefined,
  ctx: EvalContext,
  fieldErrors: Record<string, string>,
): { readonly blockErrors: string[]; readonly warnMessages: string[] } {
  const blockErrors: string[] = []
  const warnMessages: string[] = []
  if (validations === undefined) {
    return { blockErrors, warnMessages }
  }
  for (const rule of validations) {
    if (!evaluatePredicate(rule.when, ctx)) {
      continue
    }
    const text =
      evaluateText(rule.message, ctx).trim() || 'Check the form values before continuing.'
    if (rule.severity === 'warn') {
      warnMessages.push(text)
      continue
    }
    if (rule.fieldKey !== undefined && rule.fieldKey.trim() !== '') {
      if (!(rule.fieldKey in fieldErrors)) {
        fieldErrors[rule.fieldKey] = text
      }
    } else {
      blockErrors.push(text)
    }
  }
  return { blockErrors, warnMessages }
}

export function validateFormRules(
  validations: readonly FormValidationRule[] | undefined,
  ctx: EvalContext,
  fieldErrors: Record<string, string>,
): string[] {
  return validateFormRulesBySeverity(validations, ctx, fieldErrors).blockErrors
}

function collectVisibleCardForms(
  blocks: readonly StackBlock[],
  ctx: EvalContext,
  out: Extract<StackBlock, { kind: 'form' }>[],
): void {
  walkBlockTree(blocks, (block) => {
    if (
      'visible' in block &&
      block.visible !== undefined &&
      !evaluatePredicate(block.visible, ctx)
    ) {
      return false
    }
    if (block.kind === 'form') {
      out.push(block)
    }
    return undefined
  })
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

export function validateCardFormsForGuard(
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

export function actionsRequireFormValidation(actions: readonly StackAction[]): boolean {
  return actionTreeRequiresFormValidation(actions)
}

export function filterReadOnlyActions(
  spec: StackSpec,
  actions: readonly StackAction[],
): StackAction[] {
  return projectReadOnlyActions(spec, actions)
}

export function readCafeOneOverrides(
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

export function collectCardUdcs(
  blocks: readonly StackBlock[],
): readonly { readonly sy: string; readonly rt: string }[] {
  const out: { readonly sy: string; readonly rt: string }[] = []
  const seen = new Set<string>()
  walkBlockTree(blocks, (block) => {
    if (block.kind !== 'form') {
      return
    }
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
  })
  return out
}

export function collectCardLiveMetrics(
  blocks: readonly StackBlock[],
): readonly { readonly id: string; readonly watchlistId?: string; readonly widgetId?: string }[] {
  const out: { readonly id: string; readonly watchlistId?: string; readonly widgetId?: string }[] =
    []
  walkBlockTree(blocks, (block) => {
    if (block.kind !== 'metrics') {
      return
    }
    for (const item of block.items) {
      if (item.watchlistId || item.widgetId) {
        out.push({
          id: item.id,
          ...(item.watchlistId ? { watchlistId: item.watchlistId } : {}),
          ...(item.widgetId ? { widgetId: item.widgetId } : {}),
        })
      }
    }
  })
  return out
}

export function extractNumericWidgetValue(reply: unknown): number {
  if (typeof reply === 'number' && Number.isFinite(reply)) {
    return reply
  }
  if (isPlainRecord(reply)) {
    for (const key of ['value', 'count', 'total', 'records']) {
      const raw = reply[key]
      if (typeof raw === 'number' && Number.isFinite(raw)) {
        return raw
      }
      if (typeof raw === 'string' && raw.trim() !== '' && Number.isFinite(Number(raw))) {
        return Number(raw)
      }
    }
  }
  throw new Error('JD Edwards did not return a numeric widget value.')
}

export function validatePdfBytes(bytes: Uint8Array): string | undefined {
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

export function isNotFoundAttachmentError(caught: unknown): boolean {
  const msg = caught instanceof Error ? caught.message : String(caught)
  return /404|not found|no media object|does not exist/i.test(msg)
}

export function withClearedAttachmentPreview(
  state: Readonly<Record<string, unknown>>,
  stateKey: string,
  value: unknown,
): Record<string, unknown> {
  const next: Record<string, unknown> = { ...state, [stateKey]: value }
  delete next[`__mo_preview_${stateKey}`]
  delete next[`__mo_modal_${stateKey}`]
  return next
}

export function clearStaleSelectionsForStateKey(
  state: Readonly<Record<string, unknown>>,
  targetStateKey: string,
  spec: StackSpec | undefined,
): Record<string, unknown> {
  if (spec === undefined) {
    return { ...state }
  }
  const next: Record<string, unknown> = { ...state }
  for (const card of spec.cards) {
    walkBlockTree(card.blocks, (block) => {
      if (block.kind === 'table' && block.rowsPath === targetStateKey) {
        delete next[`__selected_${block.id}`]
        delete next[`__active_row_${block.id}`]
      }
    })
  }
  return next
}

export function readFileAsBase64(file: File): Promise<string> {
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

export function resolveAcceptedAttachmentExtensions(
  acceptedFileTypes?: readonly string[],
): readonly string[] {
  const normalized = (acceptedFileTypes ?? [])
    .map((ext) => ext.trim().toLowerCase())
    .filter((ext) => ext !== '')
    .map((ext) => (ext.startsWith('.') ? ext : `.${ext}`))
  return normalized.length > 0 ? normalized : DEFAULT_ATTACHMENT_EXTENSIONS
}

export function validateBinaryAttachment(
  file: File,
  acceptedFileTypes?: readonly string[],
  maxFileSizeMb = 5,
): string | undefined {
  const maxBytes = Math.max(1, maxFileSizeMb) * 1024 * 1024
  if (file.size > maxBytes) {
    return `"${file.name}" is larger than the ${maxFileSizeMb} MB attachment limit.`
  }
  const allowed = resolveAcceptedAttachmentExtensions(acceptedFileTypes)
  const lower = file.name.toLowerCase()
  if (!allowed.some((ext) => lower.endsWith(ext))) {
    return `"${file.name}" is not an allowed file type (${allowed.join(', ')}).`
  }
  return undefined
}
