import { assert } from '@tamesystems/rondo-host'

import {
  getStepKindSpec,
  parseOrchestrationMetadata,
  walkOrchestrationSteps,
  type OrchestrationDocument,
  type OrchestrationStepNode,
} from './graph-ir.ts'
import type { StackOrchestrationUsage } from './impact.ts'
import type { StepKey } from './step-index.ts'
import type { StudioReadClient } from './studio-client.ts'
import {
  findComponentDescriptor,
  type StudioComponentId,
  type StudioUdoType,
  type UdoCatalogItem,
  type UdoDependencyRef,
  type UdoLifecycleState,
} from './udo-catalog.ts'

// Plain-English Narrative Explorer, JDE Object Footprint Extractor, Variable Data-Lineage Tracer,
// & Faceted Cross-UDO Catalog Search (`@tamesystems/rondo-orchestrator/core`).

export type OrchestrationRiskProfile = 'read-only' | 'mutates-jde' | 'external-io'

/**
 * Full execution risk level including fail-closed `'unknown-unverified'` for unresolved, missing,
 * malformed, or cyclic dependency graphs. Legacy `OrchestrationRiskProfile` consumers map
 * `'unknown-unverified'` conservatively to `'mutates-jde'` so confirmation is never bypassed.
 */
export type ExecutionRiskLevel = OrchestrationRiskProfile | 'unknown-unverified'

export interface ExecutionRiskAssessment {
  readonly riskProfile: OrchestrationRiskProfile
  readonly riskLevel: ExecutionRiskLevel
  readonly requiresConfirmation: boolean
  readonly hasUnresolvedDependencies: boolean
  readonly riskReason: string
  readonly findings: readonly string[]
  readonly unresolvedRefs: readonly string[]
  readonly hasCycle: boolean
}

export type ResolvedComponentLookup = ReadonlyMap<string, Readonly<Record<string, unknown>>>

export interface ClassifyExecutionRiskOptions {
  readonly resolvedComponents?: ResolvedComponentLookup | undefined
  readonly componentId?: StudioComponentId | undefined
}

export interface ResolveExecutionRiskAsyncOptions {
  readonly client: StudioReadClient
  readonly componentId?: StudioComponentId | undefined
  readonly initialResolved?: ResolvedComponentLookup | undefined
  readonly maxDepth?: number | undefined
}

export interface OrchestrationNarrativeSummary {
  readonly headline: string
  readonly riskProfile: OrchestrationRiskProfile
  readonly riskLevel: ExecutionRiskLevel
  readonly requiresConfirmation: boolean
  readonly riskReason: string
  readonly unresolvedRefs: readonly string[]
  readonly hasCycle: boolean
  readonly plainSteps: readonly string[]
  readonly blastRadius: string
}

export type JdeTouchpointKind = 'table' | 'application' | 'view' | 'report' | 'connector'
export type JdeTouchpointAccess = 'read' | 'write' | 'external'

export interface JdeObjectTouchpoint {
  readonly objectId: string
  readonly kind: JdeTouchpointKind
  readonly access: JdeTouchpointAccess
  readonly sources: readonly string[]
}

export interface VariableConsumerRef {
  readonly stepKey: StepKey
  readonly stepName: string
  readonly targetInput: string
  readonly sourceExpr: string
}

export interface VariableLineageEntry {
  readonly variableName: string
  readonly origin: 'input' | 'step'
  readonly consumers: readonly VariableConsumerRef[]
}

export type CatalogLifecycleFilter = 'all' | 'shared' | 'reserved' | 'draft'

export interface CatalogFilterCriteria {
  readonly search: string
  readonly lifecycle: CatalogLifecycleFilter
  readonly productCode: string
}

export interface FacetedCatalogResult {
  readonly items: readonly UdoCatalogItem[]
  readonly totalCount: number
  readonly productCodes: readonly string[]
  readonly lifecycleCounts: Readonly<Record<CatalogLifecycleFilter, number>>
}

const EXTERNAL_RAW_KEYS = [
  'connection',
  'endpoint',
  'script',
  'groovy',
  'groovyScript',
  'scriptBody',
  'groovyMethod',
  'connectionName',
  'endpointPath',
] as const
const MUTATION_STRING_KEYS = ['formName', 'reportName', 'appOID'] as const
const MUTATION_ARRAY_KEYS = ['formActions', 'formRequests', 'applicationStack'] as const

const READ_ONLY_BLOB_OPS = new Set(['SELECT', 'READ', 'GET', 'LIST', 'FETCH', 'DOWNLOAD'])
const READ_ONLY_ATTACHMENT_ACTIONS = new Set([
  'LIST',
  'GET',
  'DOWNLOAD',
  'TEXT_GET',
  'GET_TEXT',
  'LIST_ATTACHMENTS',
  'GET_ATTACHMENT',
  'VIEW',
])
const READ_ONLY_DATA_SERVICE_TYPES = new Set([
  'BROWSE',
  'AGGREGATION',
  'COUNT',
  'SELECT',
  'QUERY',
  'DATABROWSE',
])
const LEX_WRITE_OPS_UPPER = new Set([
  'INSERT',
  'UPDATE',
  'DELETE',
  'UPSERT',
  'UPDATEALL',
  'DELETEALL',
])
const LEX_MUTATION_STMT_TYPES = new Set([
  'bsfn',
  'businessfunction',
  'business_function',
  'formrequest',
  'form_request',
  'report',
  'ube',
  'workflow',
])
const LEX_EXTERNAL_STMT_TYPES = new Set(['connector', 'custom', 'rest'])
const LEX_NOTIFICATION_STMT_TYPES = new Set(['notification', 'message'])
const LEX_UNVERIFIED_CALL_TYPES = new Set(['orchestration', 'logicextension', 'lex'])

interface MutableRiskAccumulator {
  external: boolean
  mutation: boolean
  notification: boolean
  unverified: boolean
  hasCycle: boolean
  readonly findings: Set<string>
  readonly unresolvedRefs: Set<string>
}

function createRiskAccumulator(): MutableRiskAccumulator {
  return {
    external: false,
    mutation: false,
    notification: false,
    unverified: false,
    hasCycle: false,
    findings: new Set(),
    unresolvedRefs: new Set(),
  }
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function readNonEmptyString(
  rec: Readonly<Record<string, unknown>>,
  key: string,
): string | undefined {
  const val = rec[key]
  if (typeof val !== 'string') {
    return undefined
  }
  const trimmed = val.trim()
  return trimmed.length > 0 ? trimmed : undefined
}

function normalizeToken(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replaceAll(/[\s/-]+/g, '')
}

function classifyBlobTableDetails(
  details: Readonly<Record<string, unknown>>,
  label: string,
  acc: MutableRiskAccumulator,
): void {
  const rawOp = readNonEmptyString(details, 'crudOp')
  if (rawOp === undefined) {
    acc.mutation = true
    acc.unverified = true
    acc.findings.add(`BLOB table step in ${label} omits crudOp and cannot be verified read-only.`)
    return
  }
  const normalized = rawOp.toUpperCase()
  if (!READ_ONLY_BLOB_OPS.has(normalized)) {
    acc.mutation = true
    acc.findings.add(`BLOB table CRUD operation "${normalized}" in ${label} mutates JDE data.`)
  }
}

function classifyAttachmentAction(
  rec: Readonly<Record<string, unknown>>,
  label: string,
  acc: MutableRiskAccumulator,
): void {
  const rawAction =
    readNonEmptyString(rec, 'action') ??
    readNonEmptyString(rec, 'attachmentAction') ??
    readNonEmptyString(rec, 'mediaObjectAction') ??
    readNonEmptyString(rec, 'moAction')
  if (rawAction === undefined) {
    acc.unverified = true
    acc.findings.add(`Attachment step in ${label} has no explicit read-only action.`)
    return
  }
  const normalized = rawAction.toUpperCase()
  if (!READ_ONLY_ATTACHMENT_ACTIONS.has(normalized)) {
    acc.mutation = true
    acc.findings.add(`Attachment action "${normalized}" in ${label} modifies JDE media objects.`)
  }
}

function classifyDataRequestStep(
  dataReq: Readonly<Record<string, unknown>>,
  label: string,
  acc: MutableRiskAccumulator,
): void {
  const svcType = readNonEmptyString(dataReq, 'dataServiceType')
  if (svcType !== undefined && !READ_ONLY_DATA_SERVICE_TYPES.has(svcType.toUpperCase())) {
    acc.mutation = true
    acc.findings.add(`Data Request in ${label} uses non-query dataServiceType "${svcType}".`)
  }
  if (Array.isArray(dataReq['formActions']) && dataReq['formActions'].length > 0) {
    acc.mutation = true
    acc.findings.add(`Data Request in ${label} contains formActions that can mutate JDE state.`)
  }
}

function isAttachmentServiceStep(
  step: Readonly<Record<string, unknown>>,
  normalizedType: string,
): boolean {
  return (
    normalizedType === 'attachments' ||
    normalizedType === 'attachment' ||
    normalizedType === 'mediaobject' ||
    readNonEmptyString(step, 'moStructure') !== undefined ||
    readNonEmptyString(step, 'attachmentAction') !== undefined ||
    readNonEmptyString(step, 'mediaObjectAction') !== undefined
  )
}

function isExternalServiceStep(
  step: Readonly<Record<string, unknown>>,
  normalizedType: string,
): string | undefined {
  if (isPlainRecord(step['connectorRequest']) || normalizedType === 'connector') {
    return 'Connector service step invokes an external system.'
  }
  if (isPlainRecord(step['messageRequest']) || normalizedType === 'message') {
    return 'Message service step sends external email or Work Center messages.'
  }
  if (
    readNonEmptyString(step, 'groovyMethod') !== undefined ||
    isPlainRecord(step['customServiceRequest']) ||
    normalizedType === 'custom'
  ) {
    return 'Custom service step executes Groovy/Java code.'
  }
  return undefined
}

function isReportServiceStep(
  step: Readonly<Record<string, unknown>>,
  normalizedType: string,
): boolean {
  const batch = isPlainRecord(step['batch']) ? step['batch'] : undefined
  return (
    isPlainRecord(step['launchUBERequest']) ||
    (batch !== undefined && isPlainRecord(batch['launchUBERequest'])) ||
    normalizedType === 'report'
  )
}

function isFormServiceStep(
  step: Readonly<Record<string, unknown>>,
  normalizedType: string,
): boolean {
  return (
    Array.isArray(step['formActions']) ||
    readNonEmptyString(step, 'appOID') !== undefined ||
    normalizedType === 'formrequest' ||
    normalizedType === 'form_request'
  )
}

function isBsfnServiceStep(step: Readonly<Record<string, unknown>>): boolean {
  return (
    (readNonEmptyString(step, 'objectName') !== undefined &&
      readNonEmptyString(step, 'functionName') !== undefined) ||
    Array.isArray(step['bsfnInputs'])
  )
}

function isMutatingServiceStep(
  step: Readonly<Record<string, unknown>>,
  normalizedType: string,
): string | undefined {
  if (isReportServiceStep(step, normalizedType)) {
    return 'Report service step submits an EnterpriseOne UBE batch job.'
  }
  if (isFormServiceStep(step, normalizedType)) {
    return 'Form Request service step can execute EnterpriseOne form actions and mutations.'
  }
  if (isBsfnServiceStep(step)) {
    return 'Business Function (BSFN) service step can mutate EnterpriseOne records.'
  }
  return undefined
}

function classifyServiceRequestStep(
  step: Readonly<Record<string, unknown>>,
  label: string,
  acc: MutableRiskAccumulator,
): void {
  const normalizedType = normalizeToken(readNonEmptyString(step, 'type') ?? '')
  if (isPlainRecord(step['blobTableDetails'])) {
    classifyBlobTableDetails(step['blobTableDetails'], label, acc)
    return
  }
  if (step['blobTable'] === true) {
    acc.unverified = true
    acc.findings.add(`BLOB table step in ${label} is missing blobTableDetails.`)
    return
  }
  const externalFinding = isExternalServiceStep(step, normalizedType)
  if (externalFinding !== undefined) {
    acc.external = true
    acc.findings.add(`${label}: ${externalFinding}`)
    return
  }
  const mutationFinding = isMutatingServiceStep(step, normalizedType)
  if (mutationFinding !== undefined) {
    acc.mutation = true
    acc.findings.add(`${label}: ${mutationFinding}`)
    return
  }
  if (isAttachmentServiceStep(step, normalizedType)) {
    classifyAttachmentAction(step, label, acc)
    return
  }
  if (isPlainRecord(step['dataRequest'])) {
    classifyDataRequestStep(step['dataRequest'], label, acc)
    return
  }
  if (
    isPlainRecord(step['watchlistRequest']) ||
    normalizedType === 'watchlist' ||
    normalizedType === 'watchlists'
  ) {
    return
  }
  acc.unverified = true
  acc.findings.add(`Unrecognized serviceRequestStep in ${label} cannot be verified read-only.`)
}

function collectNestedLexBranches(rec: Readonly<Record<string, unknown>>): readonly unknown[] {
  const out: unknown[] = [
    rec['thenStatements'],
    rec['elseStatements'],
    rec['bodyStatements'],
    rec['body'],
    rec['statements'],
  ]
  const params = isPlainRecord(rec['parameters']) ? rec['parameters'] : undefined
  if (params === undefined) {
    return out
  }
  out.push(params['statements'])
  if (isPlainRecord(params['if'])) {
    out.push(params['if']['statements'])
  }
  if (isPlainRecord(params['else'])) {
    out.push(params['else']['statements'])
  }
  for (const key of ['elseif', 'cases'] as const) {
    const list = params[key]
    if (!Array.isArray(list)) {
      continue
    }
    for (const entry of list) {
      if (!isPlainRecord(entry)) {
        continue
      }
      out.push(entry['statements'])
      if (isPlainRecord(entry['parameters'])) {
        out.push(entry['parameters']['statements'])
      }
    }
  }
  return out
}

function classifyLexTableIo(
  rec: Readonly<Record<string, unknown>>,
  label: string,
  acc: MutableRiskAccumulator,
): void {
  const params = isPlainRecord(rec['parameters']) ? rec['parameters'] : undefined
  const rawOp =
    readNonEmptyString(rec, 'operation') ??
    (params !== undefined ? readNonEmptyString(params, 'operation') : undefined)
  if (rawOp === undefined) {
    acc.unverified = true
    acc.findings.add(`Logic Extension ${label} has Table I/O statement with missing operation.`)
  } else if (LEX_WRITE_OPS_UPPER.has(rawOp.toUpperCase())) {
    acc.mutation = true
    acc.findings.add(`Logic Extension ${label} performs Table I/O "${rawOp}".`)
  }
}

function classifyLexStatementKind(
  rec: Readonly<Record<string, unknown>>,
  label: string,
  acc: MutableRiskAccumulator,
): void {
  const rawKind = readNonEmptyString(rec, 'kind') ?? readNonEmptyString(rec, 'type') ?? ''
  const kind = normalizeToken(rawKind)
  if (LEX_EXTERNAL_STMT_TYPES.has(kind)) {
    acc.external = true
    acc.findings.add(`Logic Extension ${label} invokes "${rawKind}" external operation.`)
  } else if (LEX_NOTIFICATION_STMT_TYPES.has(kind)) {
    acc.notification = true
    acc.findings.add(`Logic Extension ${label} sends a "${rawKind}" notification/message.`)
  } else if (LEX_MUTATION_STMT_TYPES.has(kind)) {
    acc.mutation = true
    acc.findings.add(`Logic Extension ${label} invokes mutating statement "${rawKind}".`)
  } else if (LEX_UNVERIFIED_CALL_TYPES.has(kind)) {
    acc.unverified = true
    acc.findings.add(`Logic Extension ${label} calls nested "${rawKind}" with unverified effects.`)
  } else if (kind === 'tableio' || kind === 'table_io') {
    classifyLexTableIo(rec, label, acc)
  }
}

function classifyLexStatements(
  rawStatements: unknown,
  label: string,
  acc: MutableRiskAccumulator,
): void {
  if (!Array.isArray(rawStatements)) {
    return
  }
  for (const raw of rawStatements) {
    if (!isPlainRecord(raw)) {
      continue
    }
    classifyLexStatementKind(raw, label, acc)
    for (const branch of collectNestedLexBranches(raw)) {
      classifyLexStatements(branch, label, acc)
    }
  }
}

function classifyLexDefinition(
  raw: Readonly<Record<string, unknown>>,
  componentId: StudioComponentId | undefined,
  label: string,
  acc: MutableRiskAccumulator,
): void {
  const lexDefRaw = raw['lexDefinition']
  let inspected = false
  if (typeof lexDefRaw === 'string') {
    inspected = true
    try {
      const parsed: unknown = JSON.parse(lexDefRaw)
      if (!isPlainRecord(parsed)) {
        acc.unverified = true
        acc.findings.add(`Logic Extension ${label} lexDefinition is not a JSON object.`)
      } else {
        classifyLexStatements(parsed['statements'], label, acc)
      }
    } catch {
      acc.unverified = true
      acc.findings.add(`Logic Extension ${label} has malformed lexDefinition JSON.`)
    }
  } else if (isPlainRecord(lexDefRaw)) {
    inspected = true
    classifyLexStatements(lexDefRaw['statements'], label, acc)
  }
  if (Array.isArray(raw['statements'])) {
    inspected = true
    classifyLexStatements(raw['statements'], label, acc)
  }
  if (componentId === 'logic_extension' && !inspected) {
    acc.unverified = true
    acc.findings.add(`Logic Extension ${label} contains neither lexDefinition nor statements.`)
  }
}

function isNotificationPayload(
  raw: Readonly<Record<string, unknown>>,
  componentId: StudioComponentId | undefined,
): boolean {
  return (
    componentId === 'notification' ||
    readNonEmptyString(raw, 'messageSubject') !== undefined ||
    readNonEmptyString(raw, 'messageBody') !== undefined ||
    (readNonEmptyString(raw, 'subject') !== undefined &&
      readNonEmptyString(raw, 'body') !== undefined)
  )
}

function classifyComponentByIdAndFlatKeys(
  raw: Readonly<Record<string, unknown>>,
  componentId: StudioComponentId | undefined,
  label: string,
  acc: MutableRiskAccumulator,
): void {
  if (
    componentId === 'connector' ||
    componentId === 'custom_request' ||
    componentId === 'message'
  ) {
    acc.external = true
    acc.findings.add(`${label} (${componentId}) performs external I/O or custom script execution.`)
  }
  if (componentId === 'form_request' || componentId === 'report' || componentId === 'workflow') {
    acc.mutation = true
    acc.findings.add(`${label} (${componentId}) can mutate EnterpriseOne state.`)
  }
  if (isNotificationPayload(raw, componentId)) {
    acc.notification = true
    acc.findings.add(`${label} dispatches EnterpriseOne notifications.`)
  }
  if (EXTERNAL_RAW_KEYS.some((key) => readNonEmptyString(raw, key) !== undefined)) {
    acc.external = true
    acc.findings.add(`${label} declares external connection or script metadata.`)
  }
  const hasMutationFlatKey =
    MUTATION_STRING_KEYS.some((key) => readNonEmptyString(raw, key) !== undefined) ||
    MUTATION_ARRAY_KEYS.some((key) => Array.isArray(raw[key]) && raw[key].length > 0)
  if (hasMutationFlatKey) {
    acc.mutation = true
    acc.findings.add(`${label} declares EnterpriseOne form or report execution metadata.`)
  }
}

function classifyComponentRisk(
  raw: Readonly<Record<string, unknown>>,
  componentId: StudioComponentId | undefined,
  label: string,
  acc: MutableRiskAccumulator,
): void {
  classifyComponentByIdAndFlatKeys(raw, componentId, label, acc)
  if (Array.isArray(raw['serviceRequestSteps'])) {
    const steps = raw['serviceRequestSteps']
    if (steps.length === 0 && componentId === 'attachment_request') {
      acc.unverified = true
      acc.findings.add(`Attachment component ${label} has no serviceRequestSteps to verify.`)
    }
    for (const rawStep of steps) {
      if (isPlainRecord(rawStep)) {
        classifyServiceRequestStep(rawStep, label, acc)
      }
    }
  } else if (componentId === 'attachment_request') {
    if (isPlainRecord(raw['blobTableDetails'])) {
      classifyBlobTableDetails(raw['blobTableDetails'], label, acc)
    } else {
      classifyAttachmentAction(raw, label, acc)
    }
  }
  if (
    componentId === 'logic_extension' ||
    raw['lexDefinition'] !== undefined ||
    Array.isArray(raw['statements'])
  ) {
    classifyLexDefinition(raw, componentId, label, acc)
  }
}

function resolveStepRefId(step: OrchestrationStepNode): string | undefined {
  const fromUdo = step.udoName?.trim()
  if (fromUdo) {
    return fromUdo
  }
  return readNonEmptyString(step.extra, 'omwObjectName')
}

interface RiskWalkContext {
  readonly resolvedComponents?: ResolvedComponentLookup | undefined
  readonly activeStack: Set<string>
  readonly acc: MutableRiskAccumulator
}

function applyDirectStepRisk(step: OrchestrationStepNode, acc: MutableRiskAccumulator): void {
  if (step.type === 'Connector' || step.type === 'Custom' || step.type === 'Message') {
    acc.external = true
    acc.findings.add(`Step "${step.name}" (${step.type}) performs external I/O or custom code.`)
  } else if (step.type === 'FormRequest' || step.type === 'Report') {
    acc.mutation = true
    acc.findings.add(`Step "${step.name}" (${step.type}) mutates EnterpriseOne records.`)
  } else if (step.type === 'Notification') {
    acc.notification = true
    acc.findings.add(`Step "${step.name}" sends an EnterpriseOne Notification.`)
  }
}

function inspectReferencedComponent(
  step: OrchestrationStepNode,
  refId: string,
  ctx: RiskWalkContext,
): void {
  if (ctx.activeStack.has(refId)) {
    ctx.acc.hasCycle = true
    ctx.acc.unverified = true
    ctx.acc.findings.add(`Cyclic orchestration dependency detected at "${refId}".`)
    return
  }
  const childMeta = ctx.resolvedComponents?.get(refId)
  if (childMeta === undefined) {
    if (getStepKindSpec(step.type)?.requiresResolution ?? true) {
      ctx.acc.unresolvedRefs.add(refId)
      ctx.acc.unverified = true
      ctx.acc.findings.add(
        `Unresolved ${step.type} dependency "${refId}" in step "${step.name}" requires confirmation.`,
      )
    }
    return
  }
  ctx.activeStack.add(refId)
  classifyComponentRisk(childMeta, getStepKindSpec(step.type)?.componentId, refId, ctx.acc)
  if (Array.isArray(childMeta['orchestrationSteps'])) {
    const childDoc = parseOrchestrationMetadata(childMeta, {
      omwObjectName: refId,
      name: readNonEmptyString(childMeta, 'name') ?? step.name,
    })
    walkRiskSteps(childDoc.steps, ctx)
  }
  ctx.activeStack.delete(refId)
}

function walkRiskSteps(steps: readonly OrchestrationStepNode[], ctx: RiskWalkContext): void {
  for (const step of steps) {
    applyDirectStepRisk(step, ctx.acc)
    const refId = resolveStepRefId(step)
    if (refId !== undefined) {
      inspectReferencedComponent(step, refId, ctx)
    } else if (getStepKindSpec(step.type)?.requiresResolution ?? true) {
      const missingLabel = step.name || step.id
      ctx.acc.unresolvedRefs.add(missingLabel)
      ctx.acc.unverified = true
      ctx.acc.findings.add(
        `Step "${missingLabel}" (${step.type}) has no resolvable UDO reference and requires confirmation.`,
      )
    }
    if (step.trueActions.length > 0) {
      walkRiskSteps(step.trueActions, ctx)
    }
    if (step.falseActions.length > 0) {
      walkRiskSteps(step.falseActions, ctx)
    }
  }
}

function buildRiskAssessment(acc: MutableRiskAccumulator): ExecutionRiskAssessment {
  const unresolvedRefs = Array.from(acc.unresolvedRefs).sort()
  const findings = Array.from(acc.findings)
  const hasUnresolvedDependencies = unresolvedRefs.length > 0 || acc.unverified || acc.hasCycle

  if (acc.external) {
    return {
      riskProfile: 'external-io',
      riskLevel: 'external-io',
      requiresConfirmation: true,
      hasUnresolvedDependencies,
      riskReason:
        'Invokes external Connector, Message, or Groovy/Java custom code with side effects outside read-only queries.',
      findings,
      unresolvedRefs,
      hasCycle: acc.hasCycle,
    }
  }
  if (acc.mutation) {
    return {
      riskProfile: 'mutates-jde',
      riskLevel: 'mutates-jde',
      requiresConfirmation: true,
      hasUnresolvedDependencies,
      riskReason:
        'Submits EnterpriseOne Form Requests, UBE reports, mutating attachments/BLOB writes, BSFNs, or mutating Logic Extensions.',
      findings,
      unresolvedRefs,
      hasCycle: acc.hasCycle,
    }
  }
  if (acc.notification) {
    return {
      riskProfile: 'external-io',
      riskLevel: 'external-io',
      requiresConfirmation: true,
      hasUnresolvedDependencies,
      riskReason: 'Dispatches EnterpriseOne notifications or alerts to subscribers.',
      findings,
      unresolvedRefs,
      hasCycle: acc.hasCycle,
    }
  }
  if (hasUnresolvedDependencies) {
    const detail = acc.hasCycle
      ? 'Cyclic orchestration dependency prevented full safety verification.'
      : `Unresolved or unverified dependencies (${unresolvedRefs.join(', ') || 'unknown'}) require explicit confirmation before live execution.`
    return {
      riskProfile: 'mutates-jde',
      riskLevel: 'unknown-unverified',
      requiresConfirmation: true,
      hasUnresolvedDependencies: true,
      riskReason: detail,
      findings,
      unresolvedRefs,
      hasCycle: acc.hasCycle,
    }
  }
  return {
    riskProfile: 'read-only',
    riskLevel: 'read-only',
    requiresConfirmation: false,
    hasUnresolvedDependencies: false,
    riskReason:
      'Verified read-only: contains only read-only queries, rules, or read-only logic extensions.',
    findings,
    unresolvedRefs: [],
    hasCycle: false,
  }
}

function isOrchestrationDoc(
  value: OrchestrationDocument | Readonly<Record<string, unknown>>,
): value is OrchestrationDocument {
  return (
    Array.isArray((value as OrchestrationDocument).steps) &&
    isPlainRecord((value as OrchestrationDocument).rawSnapshot) &&
    typeof (value as OrchestrationDocument).omwObjectName === 'string'
  )
}

/**
 * Fail-closed recursive dependency-graph risk classifier for orchestrations and Studio components.
 * Unresolved, missing, malformed, or cyclic references ALWAYS require confirmation.
 */
export function classifyExecutionRisk(
  target: OrchestrationDocument | Readonly<Record<string, unknown>>,
  options: ClassifyExecutionRiskOptions = {},
): ExecutionRiskAssessment {
  const acc = createRiskAccumulator()
  const doc = isOrchestrationDoc(target)
    ? target
    : parseOrchestrationMetadata(target, {
        omwObjectName: readNonEmptyString(target, 'omwObjectName') ?? 'UNKNOWN_UDO',
        name: readNonEmptyString(target, 'name') ?? 'Unknown',
      })
  const activeStack = new Set<string>()
  if (doc.omwObjectName.trim() !== '') {
    activeStack.add(doc.omwObjectName.trim())
  }
  classifyComponentRisk(doc.rawSnapshot, options.componentId, doc.name || doc.omwObjectName, acc)
  walkRiskSteps(doc.steps, {
    resolvedComponents: options.resolvedComponents,
    activeStack,
    acc,
  })
  return buildRiskAssessment(acc)
}

function collectPendingStepRefs(
  steps: readonly OrchestrationStepNode[],
  out: { readonly udoType: StudioUdoType; readonly omwObjectName: string }[],
): void {
  for (const step of steps) {
    const refId = resolveStepRefId(step)
    const kind = getStepKindSpec(step.type)
    if (refId !== undefined && kind?.componentId) {
      out.push({ udoType: findComponentDescriptor(kind.componentId).udoType, omwObjectName: refId })
    } else if (refId !== undefined && kind?.wireType === 'ServiceRequest') {
      out.push({ udoType: 'SREQ', omwObjectName: refId })
    }
    if (step.trueActions.length > 0) {
      collectPendingStepRefs(step.trueActions, out)
    }
    if (step.falseActions.length > 0) {
      collectPendingStepRefs(step.falseActions, out)
    }
  }
}

interface RiskFetchQueueEntry {
  readonly udoType: StudioUdoType
  readonly omwObjectName: string
  readonly depth: number
}

function enqueueNestedOrchestrationRefs(
  childMeta: Readonly<Record<string, unknown>>,
  omwObjectName: string,
  nextDepth: number,
  queue: RiskFetchQueueEntry[],
): void {
  if (!Array.isArray(childMeta['orchestrationSteps'])) {
    return
  }
  const childDoc = parseOrchestrationMetadata(childMeta, {
    omwObjectName,
    name: readNonEmptyString(childMeta, 'name') ?? omwObjectName,
  })
  const nestedRefs: { readonly udoType: StudioUdoType; readonly omwObjectName: string }[] = []
  collectPendingStepRefs(childDoc.steps, nestedRefs)
  for (const nested of nestedRefs) {
    queue.push({ ...nested, depth: nextDepth })
  }
}

async function fetchOrReuseComponentMeta(
  client: StudioReadClient,
  entry: RiskFetchQueueEntry,
  resolved: Map<string, Readonly<Record<string, unknown>>>,
): Promise<Readonly<Record<string, unknown>> | undefined> {
  const existing = resolved.get(entry.omwObjectName)
  if (existing !== undefined) {
    return existing
  }
  try {
    const single = await client.getSingleUdo(entry.udoType, entry.omwObjectName)
    resolved.set(entry.omwObjectName, single.metaData)
    return single.metaData
  } catch {
    return undefined
  }
}

/**
 * Resolves linked UDOs recursively via `StudioReadClient` and runs fail-closed risk classification.
 * Any failed fetch, missing UDO, depth limit overflow, or cycle fails closed with `requiresConfirmation: true`.
 */
export async function resolveExecutionRiskAsync(
  doc: OrchestrationDocument,
  options: ResolveExecutionRiskAsyncOptions,
): Promise<ExecutionRiskAssessment> {
  const maxDepth = Math.max(1, options.maxDepth ?? 10)
  const resolved = new Map<string, Readonly<Record<string, unknown>>>(options.initialResolved ?? [])
  const attempted = new Set<string>()
  if (doc.omwObjectName.trim() !== '') {
    attempted.add(doc.omwObjectName.trim())
  }
  const initialRefs: { readonly udoType: StudioUdoType; readonly omwObjectName: string }[] = []
  collectPendingStepRefs(doc.steps, initialRefs)
  const queue: RiskFetchQueueEntry[] = initialRefs.map((ref) => ({ ...ref, depth: 1 }))

  while (queue.length > 0) {
    const next = queue.shift()
    if (next === undefined || attempted.has(next.omwObjectName)) {
      continue
    }
    attempted.add(next.omwObjectName)
    const childMeta = await fetchOrReuseComponentMeta(options.client, next, resolved)
    if (childMeta !== undefined && next.depth < maxDepth) {
      enqueueNestedOrchestrationRefs(childMeta, next.omwObjectName, next.depth + 1, queue)
    }
  }

  return classifyExecutionRisk(doc, {
    resolvedComponents: resolved,
    componentId: options.componentId,
  })
}

const STEP_PLAIN_LABELS: Readonly<Partial<Record<OrchestrationStepNode['type'], string>>> = {
  DataRequest: 'Query JDE data',
  FormRequest: 'Update JDE form',
  Rule: 'Evaluate business rule',
  Notification: 'Send alert/message',
  Message: 'Send alert/message',
  Connector: 'Call external system',
  Custom: 'Run custom script',
  LogicExtension: 'Run Logic Extension',
  Report: 'Submit UBE report',
  Orchestration: 'Call sub-orchestration',
}

function describeStepPlainly(step: OrchestrationStepNode): string {
  const ref = step.udoName ? ` (${step.udoName})` : ''
  const prefix = STEP_PLAIN_LABELS[step.type] ?? step.type
  return `${prefix}: ${step.name}${ref}`
}

function appendNarrativeSteps(
  steps: readonly OrchestrationStepNode[],
  indent: string,
  out: string[],
): void {
  for (const step of steps) {
    const iterNote = step.iterateOver ? ` (for each item in ${step.iterateOver})` : ''
    out.push(`${indent}${describeStepPlainly(step)}${iterNote}`)
    if (step.type === 'Rule') {
      if (step.trueActions.length > 0) {
        out.push(`${indent}  If TRUE:`)
        appendNarrativeSteps(step.trueActions, `${indent}    `, out)
      }
      if (step.falseActions.length > 0) {
        out.push(`${indent}  If FALSE:`)
        appendNarrativeSteps(step.falseActions, `${indent}    `, out)
      }
    }
  }
}

function pluralCount(count: number, singular: string, pluralForm = `${singular}s`): string {
  return `${count} ${count === 1 ? singular : pluralForm}`
}

/** Produces an executive plain-English explanation of an orchestration for BAs and developers. */
export function summarizeOrchestrationNarrative(
  doc: OrchestrationDocument,
  dependencies: readonly UdoDependencyRef[] = [],
  usages: readonly StackOrchestrationUsage[] = [],
  componentId?: StudioComponentId,
  resolvedComponents?: ResolvedComponentLookup,
): OrchestrationNarrativeSummary {
  const assessment = classifyExecutionRisk(doc, { componentId, resolvedComponents })
  const plainSteps: string[] = []
  appendNarrativeSteps(doc.steps, '', plainSteps)
  let totalStepCount = 0
  let ruleCount = 0
  walkOrchestrationSteps(doc.steps, (s) => {
    totalStepCount += 1
    if (s.type === 'Rule') {
      ruleCount += 1
    }
  })

  const rulePhrase =
    ruleCount > 0 ? ` with ${pluralCount(ruleCount, 'decision branch', 'decision branches')}` : ''
  const headline =
    totalStepCount === 0
      ? `Component definition "${doc.name}" (${pluralCount(doc.inputs.length, 'input')}, ${pluralCount(doc.outputs.length, 'output')}).`
      : `Accepts ${pluralCount(doc.inputs.length, 'input')}, runs ${pluralCount(totalStepCount, 'step')}${rulePhrase}, and returns ${pluralCount(doc.outputs.length, 'output')}.`

  const depUsesCount = dependencies.filter((d) => d.direction === 'uses').length
  const blastRadius =
    usages.length === 0
      ? `Depends on ${pluralCount(depUsesCount, 'UDO')}. No workspace E1 Stacks currently bind to this orchestration.`
      : `Depends on ${pluralCount(depUsesCount, 'UDO')} and powers ${pluralCount(usages.length, 'workspace Stack app')}: ${usages.map((u) => u.stackTitle).join(', ')}.`

  return {
    headline,
    riskProfile: assessment.riskProfile,
    riskLevel: assessment.riskLevel,
    requiresConfirmation: assessment.requiresConfirmation,
    riskReason: assessment.riskReason,
    unresolvedRefs: assessment.unresolvedRefs,
    hasCycle: assessment.hasCycle,
    plainSteps,
    blastRadius,
  }
}

const JDE_TABLE_RE = /\b(F\d{4,6}[A-Z0-9]{0,2})\b/g
const JDE_APP_RE = /\b(P\d{4,6})(?:_W\d{4,6}[A-Z]?)?\b/g
const JDE_VIEW_RE = /\b(V\d{4,6}[A-Z]{0,2})\b/g
const JDE_REPORT_RE = /\b(R\d{4,6}[A-Z0-9]{0,2})\b/g

interface MutableTouchpoint {
  readonly objectId: string
  readonly kind: JdeTouchpointKind
  access: JdeTouchpointAccess
  readonly sources: Set<string>
}

function recordTouchpoint(
  map: Map<string, MutableTouchpoint>,
  objectId: string,
  kind: JdeTouchpointKind,
  access: JdeTouchpointAccess,
  sourceLabel: string,
): void {
  const key = `${kind}:${objectId}`
  const existing = map.get(key)
  if (existing !== undefined) {
    existing.sources.add(sourceLabel)
    if (access === 'write' || (access === 'external' && existing.access === 'read')) {
      existing.access = access
    }
    return
  }
  map.set(key, {
    objectId,
    kind,
    access,
    sources: new Set([sourceLabel]),
  })
}

function scanTextForJdeObjects(
  text: string,
  defaultAccess: JdeTouchpointAccess,
  sourceLabel: string,
  map: Map<string, MutableTouchpoint>,
): void {
  for (const match of text.matchAll(JDE_TABLE_RE)) {
    const id = match[1]
    if (id) {
      recordTouchpoint(map, id, 'table', defaultAccess, sourceLabel)
    }
  }
  for (const match of text.matchAll(JDE_APP_RE)) {
    const id = match[1]
    if (id) {
      recordTouchpoint(map, id, 'application', 'write', sourceLabel)
    }
  }
  for (const match of text.matchAll(JDE_VIEW_RE)) {
    const id = match[1]
    if (id) {
      recordTouchpoint(map, id, 'view', 'read', sourceLabel)
    }
  }
  for (const match of text.matchAll(JDE_REPORT_RE)) {
    const id = match[1]
    if (id) {
      recordTouchpoint(map, id, 'report', 'write', sourceLabel)
    }
  }
}

function accessForStep(step: OrchestrationStepNode): JdeTouchpointAccess {
  if (step.type === 'FormRequest' || step.type === 'Report') {
    return 'write'
  }
  if (step.type === 'Connector' || step.type === 'Custom') {
    return 'external'
  }
  return 'read'
}

const LEX_WRITE_OPS = new Set(['insert', 'update', 'delete'])

function recordLexTableIoTouchpoint(
  rec: Record<string, unknown>,
  docName: string,
  map: Map<string, MutableTouchpoint>,
): void {
  const stmtKind = rec['kind'] ?? rec['type']
  if (stmtKind !== 'table_io' || typeof rec['table'] !== 'string') {
    return
  }
  const table = rec['table'].trim()
  if (!table) {
    return
  }
  const op = typeof rec['operation'] === 'string' ? rec['operation'] : 'fetchSingle'
  const access: JdeTouchpointAccess = LEX_WRITE_OPS.has(op) ? 'write' : 'read'
  recordTouchpoint(map, table, 'table', access, `${docName} (${op})`)
}

function scanLexStatementsForTouchpoints(
  rawStatements: unknown,
  docName: string,
  map: Map<string, MutableTouchpoint>,
): void {
  if (!Array.isArray(rawStatements)) {
    return
  }
  for (const raw of rawStatements) {
    if (typeof raw !== 'object' || raw === null) {
      continue
    }
    const rec = raw as Record<string, unknown>
    recordLexTableIoTouchpoint(rec, docName, map)
    scanLexStatementsForTouchpoints(rec['thenStatements'], docName, map)
    scanLexStatementsForTouchpoints(rec['elseStatements'], docName, map)
    scanLexStatementsForTouchpoints(rec['bodyStatements'] ?? rec['body'], docName, map)
  }
}

function recordStepTouchpoints(
  step: OrchestrationStepNode,
  map: Map<string, MutableTouchpoint>,
): void {
  const access = accessForStep(step)
  const stepText = [
    step.name,
    step.udoName ?? '',
    step.description ?? '',
    ...step.transformations.map((t) => `${t.target} ${t.source}`),
  ].join(' ')
  scanTextForJdeObjects(stepText, access, step.name, map)
  if (step.type === 'Connector') {
    recordTouchpoint(map, step.udoName ?? step.name, 'connector', 'external', step.name)
  }
}

function recordDependencyTouchpoints(
  dep: UdoDependencyRef,
  map: Map<string, MutableTouchpoint>,
): void {
  let depAccess: JdeTouchpointAccess = 'read'
  if (dep.udoSubtype === 'FORM_REQUEST') {
    depAccess = 'write'
  } else if (dep.udoSubtype === 'CONNECTOR') {
    depAccess = 'external'
  }
  scanTextForJdeObjects(`${dep.name} ${dep.description ?? ''}`, depAccess, dep.name, map)
}

function sortedTouchpoints(
  map: ReadonlyMap<string, MutableTouchpoint>,
): readonly JdeObjectTouchpoint[] {
  return Array.from(map.values())
    .map((entry) => ({
      objectId: entry.objectId,
      kind: entry.kind,
      access: entry.access,
      sources: Array.from(entry.sources),
    }))
    .sort((a, b) => a.kind.localeCompare(b.kind) || a.objectId.localeCompare(b.objectId))
}

/**
 * Extracts every JD Edwards Table (`F*`), Interactive Application (`P*`), Business View (`V*`),
 * Batch Report (`R*`), and external Connector touched by an orchestration or UDO component.
 */
export function extractJdeFootprint(
  doc: OrchestrationDocument,
  dependencies: readonly UdoDependencyRef[] = [],
): readonly JdeObjectTouchpoint[] {
  const map = new Map<string, MutableTouchpoint>()
  const docText = `${doc.name} ${doc.description} ${JSON.stringify(doc.rawSnapshot)}`
  scanTextForJdeObjects(docText, 'read', doc.name, map)
  scanLexStatementsForTouchpoints(doc.rawSnapshot['statements'], doc.name, map)

  walkOrchestrationSteps(doc.steps, (step) => recordStepTouchpoints(step, map))

  for (const dep of dependencies) {
    recordDependencyTouchpoints(dep, map)
  }

  return sortedTouchpoints(map)
}

/** The JD Edwards objects one step names, in its own text or in the component it calls. */
export function extractStepFootprint(
  step: OrchestrationStepNode,
  dependencies: readonly UdoDependencyRef[],
): readonly JdeObjectTouchpoint[] {
  const map = new Map<string, MutableTouchpoint>()
  recordStepTouchpoints(step, map)
  for (const dep of dependencies) {
    const isCalled = dep.name === step.udoName || dep.omwObjectName === step.udoName
    if (dep.direction === 'uses' && isCalled) {
      recordDependencyTouchpoints(dep, map)
    }
  }
  return sortedTouchpoints(map)
}

/**
 * Traces data-flow lineage for every orchestration input and step output across transformations,
 * enabling interactive variable highlighting inside `<FlowCanvas />`.
 */
export function traceVariableLineage(
  doc: OrchestrationDocument,
  stepKeyOf: (step: OrchestrationStepNode) => StepKey | undefined,
): readonly VariableLineageEntry[] {
  const inputNames = new Set(doc.inputs.map((i) => i.name))
  const byVar = new Map<string, { origin: 'input' | 'step'; consumers: VariableConsumerRef[] }>()
  for (const input of doc.inputs) {
    byVar.set(input.name, { origin: 'input', consumers: [] })
  }

  walkOrchestrationSteps(doc.steps, (step) => {
    for (const tr of step.transformations) {
      const rootVar = tr.source.split('.')[0]?.trim() ?? ''
      if (rootVar === '') {
        continue
      }
      const stepKey = stepKeyOf(step)
      assert(stepKey !== undefined, `Step ${step.id} has no StepKey`)
      const existing = byVar.get(rootVar)
      const ref: VariableConsumerRef = {
        stepKey,
        stepName: step.name,
        targetInput: tr.target,
        sourceExpr: tr.source,
      }
      if (existing !== undefined) {
        existing.consumers.push(ref)
      } else {
        byVar.set(rootVar, {
          origin: inputNames.has(rootVar) ? 'input' : 'step',
          consumers: [ref],
        })
      }
    }
  })

  return Array.from(byVar.entries()).map(([variableName, entry]) => ({
    variableName,
    origin: entry.origin,
    consumers: entry.consumers,
  }))
}

function lifecycleBucket(lifecycle: UdoLifecycleState): CatalogLifecycleFilter {
  if (lifecycle === 'shared') {
    return 'shared'
  }
  if (lifecycle === 'reserved' || lifecycle === 'pendingApproval') {
    return 'reserved'
  }
  return 'draft'
}

/** Faceted filtering over Studio UDO catalog items (search, lifecycle pill, and JDE product code). */
export function filterCatalogFaceted(
  items: readonly UdoCatalogItem[],
  criteria: CatalogFilterCriteria,
): FacetedCatalogResult {
  const query = criteria.search.trim().toLowerCase()
  const productSet = new Set<string>()
  const lifecycleCounts: Record<CatalogLifecycleFilter, number> = {
    all: 0,
    shared: 0,
    reserved: 0,
    draft: 0,
  }

  const textMatched = items.filter((item) => {
    if (item.productCode.trim() !== '') {
      productSet.add(item.productCode.trim())
    }
    if (query === '') {
      return true
    }
    return `${item.name} ${item.omwObjectName} ${item.description} ${item.category ?? ''} ${item.productCode} ${item.udoType} ${item.udoSubtype ?? ''}`
      .toLowerCase()
      .includes(query)
  })

  for (const item of textMatched) {
    lifecycleCounts.all += 1
    lifecycleCounts[lifecycleBucket(item.lifecycle)] += 1
  }

  const filtered = textMatched.filter((item) => {
    if (criteria.lifecycle !== 'all' && lifecycleBucket(item.lifecycle) !== criteria.lifecycle) {
      return false
    }
    if (criteria.productCode !== 'all' && item.productCode.trim() !== criteria.productCode.trim()) {
      return false
    }
    return true
  })

  return {
    items: filtered,
    totalCount: items.length,
    productCodes: Array.from(productSet).sort(),
    lifecycleCounts,
  }
}

const GLOBAL_SEARCH_FAMILIES: readonly StudioComponentId[] = [
  'orchestration',
  'form_request',
  'data_request',
  'rule',
  'logic_extension',
  'connector',
  'custom_request',
  'notification',
  'schedule',
]

/** Searches across all primary JDE Studio component families in parallel. */
export async function searchAcrossStudioCatalog(
  client: StudioReadClient,
  rawQuery: string,
): Promise<readonly UdoCatalogItem[]> {
  const query = rawQuery.trim().toLowerCase()
  const lists = await Promise.all(
    GLOBAL_SEARCH_FAMILIES.map((family) => client.listComponentTree(family).catch(() => [])),
  )
  const seen = new Set<string>()
  const allItems = lists.flat().filter((item) => {
    if (seen.has(item.omwObjectName)) {
      return false
    }
    seen.add(item.omwObjectName)
    return true
  })
  if (query === '') {
    return allItems
  }
  return allItems.filter((item) =>
    `${item.name} ${item.omwObjectName} ${item.description} ${item.category ?? ''} ${item.productCode} ${item.udoType} ${item.udoSubtype ?? ''}`
      .toLowerCase()
      .includes(query),
  )
}
