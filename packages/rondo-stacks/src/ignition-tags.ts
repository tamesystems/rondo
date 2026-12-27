import { extractBindingExprRefs, extractPredicateExprRefs } from './binding-refs.ts'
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

/**
 * Result reported by a tag bridge's write channel.
 * - `confirmed`: the Gateway positively acknowledged that the tag write landed.
 * - `rejected`: the Gateway refused the write (certainly not applied).
 * - `uncertain`: no positive or negative answer arrived (timeout, lost reply, dropped transport).
 */
export type TagWriteStatus = 'confirmed' | 'rejected' | 'uncertain'

export interface TagWriteResult {
  readonly status: TagWriteStatus
  readonly message?: string | undefined
}

export function isTagWriteResult(value: unknown): value is TagWriteResult {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false
  }
  const status = (value as { readonly status?: unknown }).status
  const message = (value as { readonly message?: unknown }).message
  return (
    (status === 'confirmed' || status === 'rejected' || status === 'uncertain') &&
    (message === undefined || typeof message === 'string')
  )
}

export interface StackTagBridge {
  getSnapshot(): TagSnapshot
  subscribe(listener: () => void): () => void
  /**
   * Requests a PLC tag write and resolves with the transport result.
   * Resolve `confirmed` ONLY after the Gateway positively acknowledges the write,
   * `rejected` when it positively refuses it, and `uncertain` when no answer arrives.
   * Returning nothing (legacy void bridges) is treated as `uncertain`, never `confirmed`.
   */
  writeTag(
    tagKey: string,
    value: unknown,
    context?: { readonly scopeKey: string; readonly attemptId: string },
  ): Promise<TagWriteResult> | TagWriteResult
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

const BAD_QUALITY_PATTERN = /^(?:bad(?:[_ ]|$)|error$|stale$)/
const EXACT_GOOD_LABELS: ReadonlySet<string> = new Set(['good', 'good_unspecified', 'good_data'])
const UNSAFE_GOOD_NUMERIC_CODES: ReadonlySet<number> = new Set([2, 200, 201, 202, 216])
const GOOD_PREFIX_PATTERN = /^good(?:[_ ]|$)/
const UNCERTAIN_QUALITY_PATTERN = /^uncertain(?:[_ ]|$)/

/**
 * Normalizes Ignition / OPC-UA quality codes (e.g. `192`, `Good`, `Bad_Stale`, `Uncertain_LastUsable`).
 * Only exact OPC-UA Good (`192` or canonical `Good` / `Good_Unspecified` / `Good_Data`) maps to
 * `'good'`. Unsafe Ignition "Good" subcodes (`Good_WritePending=2`, `Good_Provisional=200`,
 * `Good_Initial=201`, `Good_Overload=202`, `Good_LocalOverride`, `Good_Clamped`) fail closed as
 * `'uncertain'`.
 */
export function normalizeTagQuality(raw: unknown): TagQuality {
  if (typeof raw === 'number') {
    if (raw === 192) {
      return 'good'
    }
    return UNSAFE_GOOD_NUMERIC_CODES.has(raw) ? 'uncertain' : 'unknown'
  }
  if (typeof raw !== 'string') {
    return 'unknown'
  }
  const clean = raw.trim().toLowerCase()
  if (EXACT_GOOD_LABELS.has(clean)) {
    return 'good'
  }
  if (GOOD_PREFIX_PATTERN.test(clean) || UNCERTAIN_QUALITY_PATTERN.test(clean)) {
    return 'uncertain'
  }
  return BAD_QUALITY_PATTERN.test(clean) ? 'bad' : 'unknown'
}

/**
 * Returns `true` when a tag reading has a `maxAgeMs` staleness bound and its `timestamp` is
 * missing or older than `nowMs - maxAgeMs`.
 */
export function isTagReadingStale(
  entry: TagValueEntry | undefined,
  maxAgeMs: number | undefined,
  nowMs: number = Date.now(),
): boolean {
  if (maxAgeMs === undefined || !Number.isFinite(maxAgeMs) || maxAgeMs <= 0) {
    return false
  }
  if (entry?.timestamp === undefined || !Number.isFinite(entry.timestamp) || entry.timestamp <= 0) {
    return true
  }
  return nowMs - entry.timestamp > maxAgeMs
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
    writeTag(tagKey: string, value: unknown): TagWriteResult {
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
      return { status: 'confirmed' }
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

/** Collects every declared tag key referenced by a `BindingExpr`. */
export function collectReferencedTagsInExpr(
  expr: BindingExpr | undefined,
  out: Set<string> = new Set<string>(),
): Set<string> {
  for (const ref of extractBindingExprRefs(expr)) {
    if ((ref.kind === 'tag' || ref.kind === 'tagQuality') && ref.key !== '') {
      out.add(ref.key)
    }
  }
  return out
}

/** Collects every declared tag key referenced by a `PredicateExpr`. */
export function collectReferencedTagsInPredicate(
  predicate: PredicateExpr | undefined,
  out: Set<string> = new Set<string>(),
): Set<string> {
  for (const ref of extractPredicateExprRefs(predicate)) {
    if ((ref.kind === 'tag' || ref.kind === 'tagQuality') && ref.key !== '') {
      out.add(ref.key)
    }
  }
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

/** Projects a Gateway `TagWriteResult` into truthful operator outcome status and guidance. */
export function classifyTagWriteResult(
  result: TagWriteResult,
  formattedValue: string,
  tagPath: string,
): { readonly status: 'success' | 'failure' | 'unknown'; readonly message: string } {
  const detail = result.message?.trim()
  if (result.status === 'confirmed') {
    return { status: 'success', message: `Wrote ${formattedValue} to ${tagPath}.` }
  }
  if (result.status === 'rejected') {
    return { status: 'failure', message: detail || `Ignition Gateway refused writing ${tagPath}.` }
  }
  return {
    status: 'unknown',
    message:
      detail ||
      `Ignition Gateway did not confirm writing ${formattedValue} to ${tagPath}. Verify the tag value before retrying.`,
  }
}
