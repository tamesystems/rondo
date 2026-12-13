import {
  walkOrchestrationSteps,
  type OrchestrationDocument,
  type OrchestrationStepNode,
} from './graph-ir.ts'
import type { StackOrchestrationUsage } from './impact.ts'
import type { StudioReadClient } from './studio-client.ts'
import type {
  StudioComponentId,
  UdoCatalogItem,
  UdoDependencyRef,
  UdoLifecycleState,
} from './udo-catalog.ts'

// Plain-English Narrative Explorer, JDE Object Footprint Extractor, Variable Data-Lineage Tracer,
// & Faceted Cross-UDO Catalog Search (`@tamesystems/rondo-orchestrator/core`).

export type OrchestrationRiskProfile = 'read-only' | 'mutates-jde' | 'external-io'

export interface OrchestrationNarrativeSummary {
  readonly headline: string
  readonly riskProfile: OrchestrationRiskProfile
  readonly riskReason: string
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
  readonly stepId: string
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

function lexNodeMutatesJde(rec: Record<string, unknown>): boolean {
  const stmtKind = rec['kind'] ?? rec['type']
  if (stmtKind === 'bsfn') {
    return true
  }
  const op = typeof rec['operation'] === 'string' ? rec['operation'] : ''
  if (stmtKind === 'table_io' && LEX_WRITE_OPS.has(op)) {
    return true
  }
  const branches = [
    rec['thenStatements'],
    rec['elseStatements'],
    rec['bodyStatements'],
    rec['body'],
  ]
  return branches.some((branch) => lexStatementsMutateJde(branch))
}

function lexStatementsMutateJde(rawStatements: unknown): boolean {
  if (!Array.isArray(rawStatements)) {
    return false
  }
  return rawStatements.some(
    (raw) =>
      typeof raw === 'object' && raw !== null && lexNodeMutatesJde(raw as Record<string, unknown>),
  )
}

const EXTERNAL_RAW_KEYS = ['connection', 'endpoint', 'script', 'groovy'] as const
const MUTATION_STRING_KEYS = ['formName', 'reportName'] as const
const MUTATION_ARRAY_KEYS = ['formActions', 'formRequests', 'applicationStack'] as const

function classifyComponentRisk(
  raw: Readonly<Record<string, unknown>>,
  componentId?: StudioComponentId,
): { readonly external: boolean; readonly mutation: boolean } {
  const external =
    componentId === 'connector' ||
    componentId === 'custom_request' ||
    EXTERNAL_RAW_KEYS.some((key) => typeof raw[key] === 'string')
  const mutation =
    componentId === 'form_request' ||
    componentId === 'report' ||
    MUTATION_STRING_KEYS.some((key) => typeof raw[key] === 'string') ||
    MUTATION_ARRAY_KEYS.some((key) => Array.isArray(raw[key])) ||
    lexStatementsMutateJde(raw['statements'])
  return { external, mutation }
}

function classifyDocumentRisk(
  doc: OrchestrationDocument,
  componentId?: StudioComponentId,
): {
  readonly riskProfile: OrchestrationRiskProfile
  readonly riskReason: string
} {
  let hasExternal = false
  let hasMutation = false
  walkOrchestrationSteps(doc.steps, (step) => {
    if (step.type === 'Connector' || step.type === 'Custom') {
      hasExternal = true
    } else if (step.type === 'FormRequest' || step.type === 'Report') {
      hasMutation = true
    }
  })
  const comp = classifyComponentRisk(doc.rawSnapshot, componentId)
  hasExternal = hasExternal || comp.external
  hasMutation = hasMutation || comp.mutation

  if (hasExternal) {
    return {
      riskProfile: 'external-io',
      riskReason: 'Invokes external Connector or Groovy/Java custom code.',
    }
  }
  if (hasMutation) {
    return {
      riskProfile: 'mutates-jde',
      riskReason:
        'Submits EnterpriseOne Form Requests, UBE reports, or mutating Logic Extensions that can change JDE records.',
    }
  }
  return {
    riskProfile: 'read-only',
    riskReason: 'Contains only queries, rules, read-only logic extensions, or notifications.',
  }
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
): OrchestrationNarrativeSummary {
  const { riskProfile, riskReason } = classifyDocumentRisk(doc, componentId)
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
    riskProfile,
    riskReason,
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

  walkOrchestrationSteps(doc.steps, (step) => {
    const access = accessForStep(step)
    const stepText = [
      step.name,
      step.udoName ?? '',
      step.description ?? '',
      ...step.transformations.map((t) => `${t.input} ${t.mapFrom}`),
    ].join(' ')
    scanTextForJdeObjects(stepText, access, step.name, map)
    if (step.type === 'Connector') {
      recordTouchpoint(map, step.udoName ?? step.name, 'connector', 'external', step.name)
    }
  })

  for (const dep of dependencies) {
    let depAccess: JdeTouchpointAccess = 'read'
    if (dep.udoSubtype === 'FORM_REQUEST') {
      depAccess = 'write'
    } else if (dep.udoSubtype === 'CONNECTOR') {
      depAccess = 'external'
    }
    scanTextForJdeObjects(`${dep.name} ${dep.description ?? ''}`, depAccess, dep.name, map)
  }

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
 * Traces data-flow lineage for every orchestration input and step output across transformations,
 * enabling interactive variable highlighting inside `<FlowCanvas />`.
 */
export function traceVariableLineage(doc: OrchestrationDocument): readonly VariableLineageEntry[] {
  const inputNames = new Set(doc.inputs.map((i) => i.name))
  const byVar = new Map<string, { origin: 'input' | 'step'; consumers: VariableConsumerRef[] }>()
  for (const input of doc.inputs) {
    byVar.set(input.name, { origin: 'input', consumers: [] })
  }

  walkOrchestrationSteps(doc.steps, (step) => {
    for (const tr of step.transformations) {
      const rootVar = tr.mapFrom.split('.')[0]?.trim() ?? ''
      if (rootVar === '') {
        continue
      }
      const existing = byVar.get(rootVar)
      const ref: VariableConsumerRef = {
        stepId: step.id,
        stepName: step.name,
        targetInput: tr.input,
        sourceExpr: tr.mapFrom,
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
