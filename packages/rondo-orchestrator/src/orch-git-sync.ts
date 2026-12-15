import type { StackSpec } from '@tamesystems/rondo-stacks/core'

import { parseComponentDocument, serializeComponentDocument } from './component-codecs.ts'
import {
  computeSourceFingerprint,
  lintOrchestrationDocument,
  parseOrchestrationMetadata,
} from './graph-ir.ts'
import { analyzeJdeGroovyScript, simulateLogicExtension } from './groovy-lex.ts'
import { traceOrchestrationImpact } from './impact.ts'
import { analyzeOrchestrationGraph } from './stately-graph.ts'
import type { StudioSingleUdoResponse } from './studio-client.ts'
import { STUDIO_COMPONENTS, type StudioComponentId } from './udo-catalog.ts'
import {
  currentWireSnapshot,
  workbenchDocumentIdentity,
  type WorkbenchDoc,
} from './workbench-doc.ts'

// Git-native deterministic UDO serialization (with companion `.groovy` & `.mmd` files for real
// GitHub PR diffs) and automated CI PR Quality Gate (Phase W7).

export interface GitUdoWorkspaceFile {
  readonly path: string
  readonly content: string
}

export interface GitUdoRecord {
  readonly componentId: StudioComponentId
  readonly udo: StudioSingleUdoResponse
}

export type WorkspaceGateSeverity = 'error' | 'warning'

export interface WorkspaceGateFinding {
  readonly severity: WorkspaceGateSeverity
  readonly gate: 'graph' | 'groovy' | 'logic_extension' | 'stack_contract'
  readonly omwObjectName: string
  readonly code: string
  readonly message: string
}

export interface WorkspaceVerificationReport {
  readonly ok: boolean
  readonly checkedUdos: number
  readonly checkedStacks: number
  readonly errorCount: number
  readonly warningCount: number
  readonly findings: readonly WorkspaceGateFinding[]
}

function sortKeysDeep(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(sortKeysDeep)
  }
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      out[key] = sortKeysDeep((value as Record<string, unknown>)[key])
    }
    return out
  }
  return value
}

function safeSlug(id: string): string {
  return id.replaceAll(/[^A-Za-z0-9._-]+/g, '_')
}

/**
 * Serializes a single JDE UDO into deterministic Git files:
 * - `<componentId>/<omwId>.udo.json` (sorted keys for clean diffs)
 * - `<componentId>/<omwId>.groovy` (when Groovy Custom Request or Groovy Rule)
 * - `<componentId>/<omwId>.mmd` (Mermaid flowchart for Orchestrations)
 */
export function serializeUdoToGitFiles(
  componentId: StudioComponentId,
  udo: StudioSingleUdoResponse,
): readonly GitUdoWorkspaceFile[] {
  const base = `${componentId}/${safeSlug(udo.omwObjectName)}`
  const envelope = sortKeysDeep({
    schemaVersion: 1,
    componentId,
    omwObjectName: udo.omwObjectName,
    name: udo.name,
    description: udo.description,
    udoType: udo.udoType,
    udoSubtype: udo.udoSubtype,
    productCode: udo.productCode,
    category: udo.category,
    lifecycle: udo.lifecycle,
    fingerprint: computeSourceFingerprint(udo.metaData),
    metaData: udo.metaData,
  })
  const files: GitUdoWorkspaceFile[] = [
    { path: `${base}.udo.json`, content: `${JSON.stringify(envelope, null, 2)}\n` },
  ]

  if (componentId === 'orchestration') {
    const doc = parseOrchestrationMetadata(udo.metaData, {
      omwObjectName: udo.omwObjectName,
      name: udo.name,
      description: udo.description,
      productCode: udo.productCode,
      lifecycle: udo.lifecycle,
    })
    const analysis = analyzeOrchestrationGraph(doc, { maxExecutionScenarios: 0 })
    files.push({ path: `${base}.mmd`, content: `${analysis.mermaidFlowchart}\n` })
  }

  const compDoc = parseComponentDocument(componentId, udo.metaData, udo.name)
  if (compDoc?.kind === 'custom_request' && compDoc.scriptType === 'groovy') {
    files.push({ path: `${base}.groovy`, content: `${compDoc.scriptBody.trimEnd()}\n` })
  } else if (compDoc?.kind === 'rule' && compDoc.customGroovy && compDoc.groovyScript) {
    files.push({ path: `${base}.groovy`, content: `${compDoc.groovyScript.trimEnd()}\n` })
  }

  return files
}

/** Serializes an open `WorkbenchDoc` directly to deterministic Git files using its active wire snapshot. */
export function serializeWorkbenchDocToGitFiles(doc: WorkbenchDoc): readonly GitUdoWorkspaceFile[] {
  const id = workbenchDocumentIdentity(doc)
  const wire = currentWireSnapshot(doc)
  return serializeUdoToGitFiles(doc.family, {
    omwObjectName: id.omwObjectName,
    name: id.name,
    description: id.description,
    udoType: id.udoType,
    udoSubtype: id.udoSubtype,
    productCode: id.productCode,
    category: id.category,
    lifecycle: id.lifecycle,
    metaData: wire,
    rawEnvelope: wire,
  })
}

const VALID_GIT_COMPONENT_IDS: ReadonlySet<string> = new Set(STUDIO_COMPONENTS.map((c) => c.id))

function parseGitComponentId(raw: string): StudioComponentId {
  return VALID_GIT_COMPONENT_IDS.has(raw) ? (raw as StudioComponentId) : 'orchestration'
}

function strField(rec: Record<string, unknown>, key: string, fallback = ''): string {
  const val = rec[key]
  return typeof val === 'string' ? val : fallback
}

function mergeGroovyCompanion(
  componentId: StudioComponentId,
  rawMeta: Record<string, unknown>,
  name: string,
  groovyCompanionContent: string,
): Record<string, unknown> {
  const normalized = groovyCompanionContent.replace(/\r\n/g, '\n').trimEnd()
  const compDoc = parseComponentDocument(componentId, rawMeta, name)
  if (compDoc?.kind === 'custom_request') {
    const serialized = serializeComponentDocument({ ...compDoc, scriptBody: normalized })
    return sortKeysDeep(serialized) as Record<string, unknown>
  }
  if (compDoc?.kind === 'rule') {
    const serialized = serializeComponentDocument({
      ...compDoc,
      customGroovy: true,
      groovyScript: normalized,
    })
    return sortKeysDeep(serialized) as Record<string, unknown>
  }
  return sortKeysDeep(rawMeta) as Record<string, unknown>
}

/** Rehydrates a `.udo.json` file (optionally merging edits from its companion `.groovy` file). */
export function rehydrateUdoFromGitFiles(
  udoJsonContent: string,
  groovyCompanionContent?: string,
): GitUdoRecord {
  const parsed = JSON.parse(udoJsonContent) as Record<string, unknown>
  const componentId = parseGitComponentId(strField(parsed, 'componentId', 'orchestration'))
  const name = strField(parsed, 'name')
  const baseMeta =
    parsed['metaData'] && typeof parsed['metaData'] === 'object'
      ? { ...(parsed['metaData'] as Record<string, unknown>) }
      : {}
  const rawMeta =
    groovyCompanionContent !== undefined
      ? mergeGroovyCompanion(componentId, baseMeta, name, groovyCompanionContent)
      : (sortKeysDeep(baseMeta) as Record<string, unknown>)
  const udo: StudioSingleUdoResponse = {
    omwObjectName: strField(parsed, 'omwObjectName'),
    name,
    description: strField(parsed, 'description'),
    udoType: strField(parsed, 'udoType', 'ORCH'),
    udoSubtype: typeof parsed['udoSubtype'] === 'string' ? parsed['udoSubtype'] : undefined,
    productCode: strField(parsed, 'productCode', '55'),
    category: typeof parsed['category'] === 'string' ? parsed['category'] : undefined,
    lifecycle: strField(parsed, 'lifecycle', 'personal') as StudioSingleUdoResponse['lifecycle'],
    metaData: rawMeta,
    rawEnvelope: parsed,
  }
  return { componentId, udo }
}

function verifyOrchestrationRecord(
  rec: GitUdoRecord,
  stacks: readonly StackSpec[],
  findings: WorkspaceGateFinding[],
): void {
  const doc = parseOrchestrationMetadata(rec.udo.metaData, {
    omwObjectName: rec.udo.omwObjectName,
    name: rec.udo.name,
    description: rec.udo.description,
    productCode: rec.udo.productCode,
    lifecycle: rec.udo.lifecycle,
  })
  const graph = analyzeOrchestrationGraph(doc, { maxExecutionScenarios: 0 })
  if (!graph.isAcyclic) {
    findings.push({
      severity: 'error',
      gate: 'graph',
      omwObjectName: doc.omwObjectName,
      code: 'GATE_GRAPH_CYCLE',
      message: `Orchestration "${doc.name}" contains ${graph.cycleCount} cycle(s).`,
    })
  }
  for (const id of graph.unreachableStepIds) {
    findings.push({
      severity: 'warning',
      gate: 'graph',
      omwObjectName: doc.omwObjectName,
      code: 'GATE_UNREACHABLE_STEP',
      message: `Step "${id}" in "${doc.name}" is unreachable.`,
    })
  }
  for (const issue of lintOrchestrationDocument(doc)) {
    if (issue.severity === 'error' || issue.severity === 'warning') {
      findings.push({
        severity: issue.severity,
        gate: 'graph',
        omwObjectName: doc.omwObjectName,
        code: issue.code,
        message: issue.message,
      })
    }
  }
  for (const usage of traceOrchestrationImpact(doc, stacks)) {
    for (const drift of usage.driftWarnings) {
      findings.push({
        severity: 'error',
        gate: 'stack_contract',
        omwObjectName: doc.omwObjectName,
        code: 'GATE_STACK_DRIFT',
        message: `Stack "${usage.stackTitle}" (${usage.bindingKey}): ${drift}`,
      })
    }
  }
}

function pushGroovyGateFindings(
  omwObjectName: string,
  script: string,
  mode: 'custom_request' | 'rule',
  findings: WorkspaceGateFinding[],
): void {
  const report = analyzeJdeGroovyScript(script, mode)
  for (const d of report.diagnostics) {
    if (d.severity === 'error' || d.severity === 'warning') {
      findings.push({
        severity: d.severity,
        gate: 'groovy',
        omwObjectName,
        code: d.code,
        message: d.message,
      })
    }
  }
}

function verifyComponentRecord(rec: GitUdoRecord, findings: WorkspaceGateFinding[]): void {
  const comp = parseComponentDocument(rec.componentId, rec.udo.metaData, rec.udo.name)
  if (!comp) {
    return
  }
  if (comp.kind === 'custom_request' && comp.scriptType === 'groovy') {
    pushGroovyGateFindings(rec.udo.omwObjectName, comp.scriptBody, 'custom_request', findings)
    return
  }
  if (comp.kind === 'rule' && comp.customGroovy) {
    pushGroovyGateFindings(rec.udo.omwObjectName, comp.groovyScript ?? '', 'rule', findings)
    return
  }
  if (comp.kind === 'logic_extension') {
    const sim = simulateLogicExtension(comp, {})
    for (const diag of sim.diagnostics) {
      if (diag.level === 'error') {
        findings.push({
          severity: 'error',
          gate: 'logic_extension',
          omwObjectName: rec.udo.omwObjectName,
          code: 'GATE_LEX_SIM_ERROR',
          message: diag.message,
        })
      }
    }
  }
}

/**
 * Runs the 4-stage CI PR Quality Gate over a Git workspace of JDE UDOs + consuming StackSpecs:
 * 1. XState v6 reachability & cycle checks + structural linter
 * 2. Groovy AIS JVM safety linter
 * 3. Logic Extension strict-CSP simulator regression check
 * 4. Cross-layer StackSpec contract-drift verification
 */
export function verifyOrchestratorWorkspace(options: {
  readonly records: readonly GitUdoRecord[]
  readonly stacks?: readonly StackSpec[] | undefined
}): WorkspaceVerificationReport {
  const stacks = options.stacks ?? []
  const findings: WorkspaceGateFinding[] = []

  for (const rec of options.records) {
    if (rec.componentId === 'orchestration') {
      verifyOrchestrationRecord(rec, stacks, findings)
    } else {
      verifyComponentRecord(rec, findings)
    }
  }

  const errorCount = findings.filter((f) => f.severity === 'error').length
  const warningCount = findings.filter((f) => f.severity === 'warning').length
  return {
    ok: errorCount === 0,
    checkedUdos: options.records.length,
    checkedStacks: stacks.length,
    errorCount,
    warningCount,
    findings,
  }
}
