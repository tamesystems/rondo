import { assertNever } from '@tamesystems/rondo-host'

import type { BindingExpr, PredicateExpr, StackAction, StackSpec, TagBindingSpec } from './spec.ts'

// Platform-neutral OPC-UA / PLC tag bridge contract & quality gate helpers.
// Keeps Ignition Perspective tag semantics pure, testable, and reusable across
// Studio's HMI simulator, unit/model tests, and the Ignition Perspective client bridge.

export type TagQuality = 'good' | 'uncertain' | 'bad' | 'unknown'

export interface TagValueEntry {
  readonly value: unknown
  readonly quality: TagQuality
  readonly timestamp?: number | undefined
  readonly sourcePath?: string | undefined
}

export type TagSnapshot = Readonly<Record<string, TagValueEntry>>

export interface StackTagBridge {
  getSnapshot(): TagSnapshot
  subscribe(listener: () => void): () => void
  writeTag(tagKey: string, value: unknown): Promise<void> | void
}

export interface TagWriteLogEntry {
  readonly tagKey: string
  readonly value: unknown
  readonly timestamp: number
}

export interface MemoryTagBridge extends StackTagBridge {
  setTag(tagKey: string, entry: TagValueEntry): void
  setSnapshot(snapshot: TagSnapshot): void
  getWriteLog(): readonly TagWriteLogEntry[]
}

export interface TagQualityFault {
  readonly key: string
  readonly label: string
  readonly quality: TagQuality
}

const TEMPLATE_TAG_TOKEN = /\{\{\s*(tag|tagQuality)\.([A-Za-z0-9_-]+)\s*\}\}/g
const BAD_QUALITY_PATTERN = /^(?:bad(?:[_ ]|$)|error$|stale$)/
const GOOD_QUALITY_PATTERN = /^good(?:[_ ]|$)/
const UNCERTAIN_QUALITY_PATTERN = /^uncertain(?:[_ ]|$)/

/** Normalizes Ignition / OPC-UA quality codes (e.g. `Good`, `Bad_Stale`, `Uncertain_LastUsable`). */
export function normalizeTagQuality(raw: unknown): TagQuality {
  if (typeof raw !== 'string') {
    return 'unknown'
  }
  const clean = raw.trim().toLowerCase()
  if (GOOD_QUALITY_PATTERN.test(clean)) {
    return 'good'
  }
  if (UNCERTAIN_QUALITY_PATTERN.test(clean)) {
    return 'uncertain'
  }
  return BAD_QUALITY_PATTERN.test(clean) ? 'bad' : 'unknown'
}

/** Creates an in-memory reactive `StackTagBridge` for Studio HMI simulation and tests. */
export function createMemoryTagBridge(initial: TagSnapshot = {}): MemoryTagBridge {
  let snapshot: Record<string, TagValueEntry> = { ...initial }
  const listeners = new Set<() => void>()
  const writeLog: TagWriteLogEntry[] = []

  const notify = (): void => {
    for (const listener of Array.from(listeners)) {
      listener()
    }
  }

  return {
    getSnapshot(): TagSnapshot {
      return snapshot
    },
    subscribe(listener: () => void): () => void {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    writeTag(tagKey: string, value: unknown): void {
      const prev = snapshot[tagKey]
      const now = Date.now()
      writeLog.push({ tagKey, value, timestamp: now })
      snapshot = {
        ...snapshot,
        [tagKey]: {
          value,
          quality: prev?.quality ?? 'good',
          timestamp: now,
          sourcePath: prev?.sourcePath,
        },
      }
      notify()
    },
    setTag(tagKey: string, entry: TagValueEntry): void {
      snapshot = { ...snapshot, [tagKey]: entry }
      notify()
    },
    setSnapshot(next: TagSnapshot): void {
      snapshot = { ...next }
      notify()
    },
    getWriteLog(): readonly TagWriteLogEntry[] {
      return writeLog
    },
  }
}

function collectTemplateTags(template: string, out: Set<string>): void {
  for (const match of template.matchAll(TEMPLATE_TAG_TOKEN)) {
    const key = match[2]
    if (key !== undefined && key !== '') {
      out.add(key)
    }
  }
}

function collectObjectExprTags(
  expr: Exclude<BindingExpr, string | number | boolean | null>,
  out: Set<string>,
): void {
  if ('$tag' in expr) {
    out.add(expr.$tag)
    return
  }
  if ('$tagQuality' in expr) {
    out.add(expr.$tagQuality)
    return
  }
  if ('$template' in expr) {
    collectTemplateTags(expr.$template, out)
    return
  }
  if ('$cond' in expr) {
    collectReferencedTagsInPredicate(expr.$cond, out)
    collectReferencedTagsInExpr(expr.whenTrue, out)
    collectReferencedTagsInExpr(expr.whenFalse, out)
    return
  }
  if (
    '$state' in expr ||
    '$user' in expr ||
    '$item' in expr ||
    '$count' in expr ||
    '$today' in expr ||
    '$step' in expr
  ) {
    return
  }
  assertNever(expr)
}

/** Collects every declared tag key referenced by a `BindingExpr`. */
export function collectReferencedTagsInExpr(
  expr: BindingExpr | undefined,
  out: Set<string> = new Set<string>(),
): Set<string> {
  if (expr !== undefined && expr !== null && typeof expr === 'object') {
    collectObjectExprTags(expr, out)
  }
  return out
}

function collectNonBinaryPredicateTags(
  predicate: Exclude<PredicateExpr, { readonly left: BindingExpr }>,
  out: Set<string>,
): void {
  switch (predicate.op) {
    case 'tagGood':
      out.add(predicate.tag)
      return
    case 'in':
    case 'empty':
    case 'nonEmpty':
      collectReferencedTagsInExpr(predicate.value, out)
      return
    case 'hasRole':
      return
    case 'and':
    case 'or':
      for (const clause of predicate.clauses) {
        collectReferencedTagsInPredicate(clause, out)
      }
      return
    case 'not':
      collectReferencedTagsInPredicate(predicate.clause, out)
      return
    default:
      assertNever(predicate)
  }
}

/** Collects every declared tag key referenced by a `PredicateExpr`. */
export function collectReferencedTagsInPredicate(
  predicate: PredicateExpr | undefined,
  out: Set<string> = new Set<string>(),
): Set<string> {
  if (predicate === undefined) {
    return out
  }
  if ('left' in predicate) {
    collectReferencedTagsInExpr(predicate.left, out)
    collectReferencedTagsInExpr(predicate.right, out)
    return out
  }
  collectNonBinaryPredicateTags(predicate, out)
  return out
}

function collectActionCallTagKeys(
  action: Extract<StackAction, { type: 'callOrchestration' }>,
): Set<string> {
  const referenced = new Set<string>()
  for (const expr of Object.values(action.inputs)) {
    collectReferencedTagsInExpr(expr, referenced)
  }
  for (const expr of Object.values(action.repeatingInputs ?? {})) {
    collectReferencedTagsInExpr(expr, referenced)
  }
  for (const expr of action.mediaObject?.keyInputs ?? []) {
    collectReferencedTagsInExpr(expr, referenced)
  }
  return referenced
}

/**
 * Checks whether a `callOrchestration` action reads any OPC-UA tag whose live quality is not `good`
 * when `requireGoodQuality !== false`. Enforces Ignition Domain Invariant #6 before dispatch.
 */
export function findBadQualityTagsForCall(
  spec: StackSpec,
  action: Extract<StackAction, { type: 'callOrchestration' }>,
  snapshot: TagSnapshot,
): readonly TagQualityFault[] {
  const faults: TagQualityFault[] = []
  for (const key of collectActionCallTagKeys(action)) {
    const tagSpec: TagBindingSpec | undefined = spec.tags?.[key]
    if (tagSpec?.requireGoodQuality === false) {
      continue
    }
    const quality = snapshot[key]?.quality ?? 'unknown'
    if (quality !== 'good') {
      faults.push({ key, label: tagSpec?.label ?? key, quality })
    }
  }
  return faults
}

/** Returns declared read tags that require `good` quality but are currently degraded or disconnected. */
export function findBadQualityDeclaredTags(
  spec: StackSpec,
  snapshot: TagSnapshot,
): readonly TagQualityFault[] {
  if (spec.tags === undefined) {
    return []
  }
  const faults: TagQualityFault[] = []
  for (const [key, tagSpec] of Object.entries(spec.tags)) {
    if (tagSpec.mode !== 'read' || tagSpec.requireGoodQuality === false) {
      continue
    }
    const quality = snapshot[key]?.quality ?? 'unknown'
    if (quality !== 'good') {
      faults.push({ key, label: tagSpec.label, quality })
    }
  }
  return faults
}

function defaultMockValueForTag(key: string, tagSpec: TagBindingSpec): unknown {
  if (tagSpec.dataType === 'boolean') {
    return false
  }
  if (tagSpec.dataType === 'number') {
    return /weight|mass|scale/i.test(key) ? 1245.5 : 10
  }
  if (/lot|batch/i.test(key)) {
    return 'LOT-2026-041'
  }
  if (/line|station|machine/i.test(key)) {
    return 'LINE-01'
  }
  if (/wo|order/i.test(key)) {
    return '400125'
  }
  return 'READY'
}

/** Generates a deterministic initial tag snapshot for Studio's Ignition HMI simulator. */
export function seedTagSnapshotFromSpec(spec: StackSpec): TagSnapshot {
  const entries: Record<string, TagValueEntry> = {}
  for (const [key, tagSpec] of Object.entries(spec.tags ?? {})) {
    entries[key] = {
      value: defaultMockValueForTag(key, tagSpec),
      quality: 'good',
      sourcePath: tagSpec.defaultPath,
    }
  }
  return entries
}
