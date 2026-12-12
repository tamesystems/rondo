import {
  walkOrchestrationSteps,
  type OrchestrationDataType,
  type OrchestrationDocument,
  type OrchestrationStepNode,
  type StepTransformation,
} from './graph-ir.ts'

// Pure Visual Wire Mapper catalog, transform helper, and strict-CSP live preview engine (Phase W2).

export type WireTransformKind = 'raw' | 'trim' | 'upper' | 'lower' | 'date_jde'

export interface UpstreamVariableItem {
  readonly path: string
  readonly label: string
  readonly group: 'input' | 'step'
  readonly dataType: OrchestrationDataType
  readonly isArray: boolean
  readonly sourceStepName?: string | undefined
  readonly samplePreview?: string | undefined
}

export interface ParsedWireExpression {
  readonly transform: WireTransformKind
  readonly sourcePath: string
}

const TRANSFORM_RE = /^(trim|upper|lower|date_jde)\((.+)\)$/

export function parseWireExpression(expr: string): ParsedWireExpression {
  const trimmed = expr.trim()
  const match = TRANSFORM_RE.exec(trimmed)
  if (!match) {
    return { transform: 'raw', sourcePath: trimmed }
  }
  const kind = match[1] as WireTransformKind
  const inner = (match[2] ?? '').trim()
  return { transform: kind, sourcePath: inner }
}

export function formatWireExpression(sourcePath: string, transform: WireTransformKind): string {
  const clean = sourcePath.trim()
  if (transform === 'raw' || clean === '') {
    return clean
  }
  return `${transform}(${clean})`
}

function formatPreviewScalar(val: unknown): string {
  if (val === undefined || val === null) {
    return ''
  }
  if (typeof val === 'string' || typeof val === 'number' || typeof val === 'boolean') {
    return String(val)
  }
  if (Array.isArray(val)) {
    return `[${val.length} item${val.length === 1 ? '' : 's'}]`
  }
  return JSON.stringify(val).slice(0, 48)
}

function resolvePayloadPath(payload: Readonly<Record<string, unknown>>, path: string): unknown {
  if (Object.hasOwn(payload, path)) {
    return payload[path]
  }
  const parts = path.split('.')
  let cur: unknown = payload
  for (const part of parts) {
    if (cur !== null && typeof cur === 'object' && Object.hasOwn(cur, part)) {
      cur = (cur as Record<string, unknown>)[part]
    } else {
      return undefined
    }
  }
  return cur
}

function applyTransformPreview(raw: string, transform: WireTransformKind): string {
  switch (transform) {
    case 'raw':
      return raw
    case 'trim':
      return raw.trim()
    case 'upper':
      return raw.trim().toUpperCase()
    case 'lower':
      return raw.trim().toLowerCase()
    case 'date_jde':
      return raw.replaceAll('-', '').slice(0, 8)
  }
}

/** Evaluates a step transformation against a sample payload without eval/Function. */
export function previewWireMapping(
  tr: StepTransformation,
  samplePayload: Readonly<Record<string, unknown>> = {},
): string {
  const parsed = parseWireExpression(tr.mapFrom)
  const resolved = resolvePayloadPath(samplePayload, parsed.sourcePath)
  const base =
    resolved !== undefined && resolved !== ''
      ? formatPreviewScalar(resolved)
      : (tr.defaultValue ?? '')
  if (base === '') {
    return '(runtime value)'
  }
  return applyTransformPreview(base, parsed.transform)
}

/** Collects all upstream inputs and prior step outputs available to wire into `targetStepId`. */
export function collectUpstreamCatalog(
  doc: OrchestrationDocument,
  targetStepId: string,
  samplePayload: Readonly<Record<string, unknown>> = {},
): readonly UpstreamVariableItem[] {
  const items: UpstreamVariableItem[] = []
  const seen = new Set<string>()

  for (const inp of doc.inputs) {
    if (seen.has(inp.name)) {
      continue
    }
    seen.add(inp.name)
    const val = resolvePayloadPath(samplePayload, inp.name)
    items.push({
      path: inp.name,
      label: inp.name,
      group: 'input',
      dataType: inp.type,
      isArray: inp.type === 'Array' || Array.isArray(val),
      samplePreview: val !== undefined ? formatPreviewScalar(val) : (inp.defaultValue ?? undefined),
    })
  }

  let reachedTarget = false
  walkOrchestrationSteps(doc.steps, (step: OrchestrationStepNode) => {
    if (step.id === targetStepId) {
      reachedTarget = true
      return
    }
    if (reachedTarget) {
      return
    }
    const baseName = step.udoName ?? step.name
    const key = `${baseName}.output`
    if (!seen.has(key)) {
      seen.add(key)
      const isDataSet = step.type === 'DataRequest'
      items.push({
        path: key,
        label: isDataSet ? `${baseName}.rowset[]` : `${baseName}.output`,
        group: 'step',
        dataType: isDataSet ? 'Array' : 'Object',
        isArray: isDataSet,
        sourceStepName: step.name,
        samplePreview: isDataSet ? '[DataSet rows]' : undefined,
      })
    }
  })

  return items
}

/** Returns upstream array / DataSet paths eligible for step `iterateOver` looping. */
export function collectIterableDataSets(
  doc: OrchestrationDocument,
  targetStepId: string,
  samplePayload: Readonly<Record<string, unknown>> = {},
): readonly UpstreamVariableItem[] {
  return collectUpstreamCatalog(doc, targetStepId, samplePayload).filter((item) => item.isArray)
}

function normalizeWireName(raw: string): string {
  const leaf = raw.includes('.') ? (raw.split('.').pop() ?? raw) : raw
  return leaf.toLowerCase().replaceAll(/[^a-z0-9]/g, '')
}

/**
 * Computes auto-wire suggestions matching unmapped or mismatched step inputs to upstream sources
 * by normalized leaf name (e.g., `ItemNumber` → `ItemNumber` or `BranchPlant` → `branch_plant`).
 */
export function computeAutoWireMatches(
  doc: OrchestrationDocument,
  step: OrchestrationStepNode,
): readonly { readonly index: number; readonly next: StepTransformation }[] {
  const sources = collectUpstreamCatalog(doc, step.id)
  const byNorm = new Map<string, string>()
  for (const src of sources) {
    const key = normalizeWireName(src.path)
    if (key && !byNorm.has(key)) {
      byNorm.set(key, src.path)
    }
  }
  const updates: { index: number; next: StepTransformation }[] = []
  for (let i = 0; i < step.transformations.length; i += 1) {
    const tr = step.transformations[i]
    if (!tr) {
      continue
    }
    const parsed = parseWireExpression(tr.mapFrom)
    if (parsed.sourcePath !== '' && sources.some((s) => s.path === parsed.sourcePath)) {
      continue
    }
    const matched = byNorm.get(normalizeWireName(tr.input))
    if (matched) {
      updates.push({
        index: i,
        next: { ...tr, mapFrom: formatWireExpression(matched, parsed.transform) },
      })
    }
  }
  return updates
}
