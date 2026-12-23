import { assertNever } from '@tamesystems/rondo-host'
import type { CasKv, CasKvValue, CasResult } from '@tamesystems/rondo-stacks/core'

import {
  applyWirePatch,
  applyWirePatches,
  computeSourceFingerprint,
  diffOrchestrationDocuments,
  formatWirePath,
  isWirePathEditable,
  lintOrchestrationDocument,
  readWirePath,
  serializeOrchestrationMetadata,
  type OrchestrationDocument,
  type OrchestrationInputSpec,
  type OrchestrationOutputSpec,
  type OrchestrationStepNode,
  type WirePatch,
  type WirePathSegment,
} from './graph-ir.ts'
import { isConnectionSecretWirePath } from './connection-editor-model.ts'
import { analyzeOrchestrationGraph } from './stately-graph.ts'
import {
  STUDIO_COMPONENTS,
  type StudioComponentId,
  type UdoDependencyRef,
  type UdoLifecycleState,
} from './udo-catalog.ts'

// Immutable graph authoring mutations, bounded Undo/Redo history, local draft persistence, and
// Git-friendly export bundle builder for Orchestrator Studio Phase O-2.

export interface DraftHistory<T> {
  readonly past: readonly T[]
  readonly present: T
  readonly future: readonly T[]
}

const HISTORY_MAX = 50

export function createDraftHistory<T>(initial: T): DraftHistory<T> {
  return { past: [], present: initial, future: [] }
}

export function pushDraftRevision<T>(history: DraftHistory<T>, next: T): DraftHistory<T> {
  const past = [...history.past, history.present].slice(-HISTORY_MAX)
  return { past, present: next, future: [] }
}

export function undoDraft<T>(history: DraftHistory<T>): DraftHistory<T> {
  const prev = history.past[history.past.length - 1]
  if (prev === undefined) {
    return history
  }
  return {
    past: history.past.slice(0, -1),
    present: prev,
    future: [history.present, ...history.future].slice(0, HISTORY_MAX),
  }
}

export function redoDraft<T>(history: DraftHistory<T>): DraftHistory<T> {
  const next = history.future[0]
  if (next === undefined) {
    return history
  }
  return {
    past: [...history.past, history.present].slice(-HISTORY_MAX),
    present: next,
    future: history.future.slice(1),
  }
}

export type StepBranchTarget =
  | { readonly kind: 'root' }
  | { readonly kind: 'ruleBranch'; readonly ruleStepId: string; readonly branch: 'true' | 'false' }

function spliceStep(
  list: readonly OrchestrationStepNode[],
  newStep: OrchestrationStepNode,
  index?: number,
): readonly OrchestrationStepNode[] {
  if (index === undefined || index < 0 || index >= list.length) {
    return [...list, newStep]
  }
  return [...list.slice(0, index), newStep, ...list.slice(index)]
}

function insertIntoRuleBranchAt(
  steps: readonly OrchestrationStepNode[],
  ruleStepId: string,
  branch: 'true' | 'false',
  newStep: OrchestrationStepNode,
  index?: number,
): readonly OrchestrationStepNode[] {
  return steps.map((step) => {
    if (step.id === ruleStepId) {
      return branch === 'true'
        ? { ...step, trueActions: spliceStep(step.trueActions, newStep, index) }
        : { ...step, falseActions: spliceStep(step.falseActions, newStep, index) }
    }
    if (step.trueActions.length === 0 && step.falseActions.length === 0) {
      return step
    }
    return {
      ...step,
      trueActions: insertIntoRuleBranchAt(step.trueActions, ruleStepId, branch, newStep, index),
      falseActions: insertIntoRuleBranchAt(step.falseActions, ruleStepId, branch, newStep, index),
    }
  })
}

/** Inserts a new step at a specific index either at root or inside a Rule's TRUE/FALSE branch. */
export function insertStepAtIndex(
  doc: OrchestrationDocument,
  step: OrchestrationStepNode,
  target: StepBranchTarget = { kind: 'root' },
  index?: number,
): OrchestrationDocument {
  if (target.kind === 'root') {
    return { ...doc, steps: spliceStep(doc.steps, step, index) }
  }
  return {
    ...doc,
    steps: insertIntoRuleBranchAt(doc.steps, target.ruleStepId, target.branch, step, index),
  }
}

/** Inserts a new step either at the root level or inside a specific Rule's TRUE/FALSE branch. */
export function insertStepInDoc(
  doc: OrchestrationDocument,
  step: OrchestrationStepNode,
  target: StepBranchTarget = { kind: 'root' },
): OrchestrationDocument {
  return insertStepAtIndex(doc, step, target)
}

function findStepNodeRecursive(
  steps: readonly OrchestrationStepNode[],
  stepId: string,
): OrchestrationStepNode | undefined {
  for (const step of steps) {
    if (step.id === stepId) {
      return step
    }
    const found =
      findStepNodeRecursive(step.trueActions, stepId) ??
      findStepNodeRecursive(step.falseActions, stepId)
    if (found) {
      return found
    }
  }
  return undefined
}

function subtreeContainsStep(node: OrchestrationStepNode, targetId: string): boolean {
  if (node.id === targetId) {
    return true
  }
  return (
    node.trueActions.some((c) => subtreeContainsStep(c, targetId)) ||
    node.falseActions.some((c) => subtreeContainsStep(c, targetId))
  )
}

/**
 * Drag-and-drop relocation of an existing step to any root or branch index.
 * Guards against dropping a Rule step inside its own subtree.
 */
export function relocateStepInDoc(
  doc: OrchestrationDocument,
  draggedStepId: string,
  target: StepBranchTarget,
  index: number,
): OrchestrationDocument {
  const dragged = findStepNodeRecursive(doc.steps, draggedStepId)
  if (!dragged) {
    return doc
  }
  if (target.kind === 'ruleBranch' && subtreeContainsStep(dragged, target.ruleStepId)) {
    return doc
  }
  const stripped = removeStepFromDoc(doc, draggedStepId)
  return insertStepAtIndex(stripped, dragged, target, index)
}

export interface StepLaneSegment {
  readonly index: number
  readonly branch: 'true' | 'false'
}

export interface StepDragSlot {
  readonly lane: readonly StepLaneSegment[]
  readonly index: number
}

export interface StepDragMove {
  readonly stepId: string
  readonly source: StepDragSlot
  readonly destination: StepDragSlot
}

function isSameStepLaneValue(
  left: readonly StepLaneSegment[],
  right: readonly StepLaneSegment[],
): boolean {
  if (left.length !== right.length) {
    return false
  }
  return left.every(
    (segment, index) =>
      segment.index === right[index]?.index && segment.branch === right[index]?.branch,
  )
}

export function isSameStepLane(move: StepDragMove): boolean {
  return isSameStepLaneValue(move.source.lane, move.destination.lane)
}

function isSafeSlotIndex(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 0
}

function isValidStepDragSlot(slot: StepDragSlot): boolean {
  if (!isSafeSlotIndex(slot.index) || !Array.isArray(slot.lane)) {
    return false
  }
  const lane = slot.lane as readonly StepLaneSegment[]
  return lane.every((segment: StepLaneSegment) => {
    return (
      isSafeSlotIndex(segment.index) && (segment.branch === 'true' || segment.branch === 'false')
    )
  })
}

function isPlainWireRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function plainRecordIndices(value: unknown): readonly number[] {
  if (!Array.isArray(value)) {
    return []
  }
  const indices: number[] = []
  for (let index = 0; index < value.length; index += 1) {
    if (isPlainWireRecord(value[index])) {
      indices.push(index)
    }
  }
  return indices
}

function rootStepsWirePath(
  snapshot: Readonly<Record<string, unknown>>,
): readonly WirePathSegment[] {
  if (Array.isArray(snapshot['orchestrationSteps'])) {
    return ['orchestrationSteps']
  }
  if (Array.isArray(snapshot['steps'])) {
    return ['steps']
  }
  return ['orchestrationSteps']
}

function resolveWireLane(
  snapshot: Readonly<Record<string, unknown>>,
  lane: readonly StepLaneSegment[],
): { readonly path: readonly WirePathSegment[]; readonly value: unknown } | undefined {
  let path: readonly WirePathSegment[] = rootStepsWirePath(snapshot)
  let value: unknown = readWirePath(snapshot, path).value
  for (const segment of lane) {
    const rawIndex = plainRecordIndices(value)[segment.index]
    if (rawIndex === undefined) {
      return undefined
    }
    const branchField = segment.branch === 'true' ? 'trueActions' : 'falseActions'
    path = [...path, rawIndex, branchField]
    value = readWirePath(snapshot, path).value
  }
  return { path, value }
}

function resolveDestinationWireIndex(value: unknown, index: number): number | undefined {
  if (!isSafeSlotIndex(index)) {
    return undefined
  }
  if (value === undefined) {
    return index === 0 ? 0 : undefined
  }
  if (!Array.isArray(value)) {
    return undefined
  }
  const indices = plainRecordIndices(value)
  if (index < indices.length) {
    return indices[index]
  }
  if (index === indices.length) {
    return value.length
  }
  return undefined
}

/**
 * Builds a checked cross-lane transfer patch from a candidate's structured source/destination
 * slots against the current wire snapshot. Returns undefined when validation cannot guarantee a
 * lossless move.
 */
export function buildStepTransferPatch(
  doc: OrchestrationDocument,
  move: StepDragMove,
): WirePatch | undefined {
  if (
    !isValidStepDragSlot(move.source) ||
    !isValidStepDragSlot(move.destination) ||
    isSameStepLane(move)
  ) {
    return undefined
  }
  const sourceLane = resolveWireLane(doc.rawSnapshot, move.source.lane)
  if (sourceLane === undefined || !Array.isArray(sourceLane.value)) {
    return undefined
  }
  const sourceRecords = plainRecordIndices(sourceLane.value)
  const sourceRawIndex = sourceRecords[move.source.index]
  if (sourceRawIndex === undefined) {
    return undefined
  }
  let stripped: Record<string, unknown>
  try {
    stripped = applyWirePatch(doc.rawSnapshot, {
      op: 'delete',
      path: sourceLane.path,
      index: sourceRawIndex,
    })
  } catch {
    return undefined
  }
  const destinationLane = resolveWireLane(stripped, move.destination.lane)
  if (destinationLane === undefined) {
    return undefined
  }
  const destinationIndex = resolveDestinationWireIndex(
    destinationLane.value,
    move.destination.index,
  )
  if (destinationIndex === undefined) {
    return undefined
  }
  const patch: WirePatch = {
    op: 'transfer',
    fromPath: sourceLane.path,
    fromIndex: sourceRawIndex,
    path: destinationLane.path,
    index: destinationIndex,
  }
  try {
    applyWirePatch(doc.rawSnapshot, patch)
  } catch {
    return undefined
  }
  return patch
}

function removeStepRecursive(
  steps: readonly OrchestrationStepNode[],
  stepId: string,
): readonly OrchestrationStepNode[] {
  const out: OrchestrationStepNode[] = []
  for (const step of steps) {
    if (step.id === stepId) {
      continue
    }
    if (step.trueActions.length === 0 && step.falseActions.length === 0) {
      out.push(step)
    } else {
      out.push({
        ...step,
        trueActions: removeStepRecursive(step.trueActions, stepId),
        falseActions: removeStepRecursive(step.falseActions, stepId),
      })
    }
  }
  return out
}

export function removeStepFromDoc(
  doc: OrchestrationDocument,
  stepId: string,
): OrchestrationDocument {
  return { ...doc, steps: removeStepRecursive(doc.steps, stepId) }
}

function moveStepRecursive(
  steps: readonly OrchestrationStepNode[],
  stepId: string,
  direction: 'up' | 'down',
): readonly OrchestrationStepNode[] {
  const idx = steps.findIndex((s) => s.id === stepId)
  if (idx >= 0) {
    const targetIdx = direction === 'up' ? idx - 1 : idx + 1
    if (targetIdx < 0 || targetIdx >= steps.length) {
      return steps
    }
    const copy = [...steps]
    const current = copy[idx]
    const swapped = copy[targetIdx]
    if (current !== undefined && swapped !== undefined) {
      copy[idx] = swapped
      copy[targetIdx] = current
    }
    return copy
  }
  return steps.map((step) => {
    if (step.trueActions.length === 0 && step.falseActions.length === 0) {
      return step
    }
    return {
      ...step,
      trueActions: moveStepRecursive(step.trueActions, stepId, direction),
      falseActions: moveStepRecursive(step.falseActions, stepId, direction),
    }
  })
}

export function moveStepInDoc(
  doc: OrchestrationDocument,
  stepId: string,
  direction: 'up' | 'down',
): OrchestrationDocument {
  return { ...doc, steps: moveStepRecursive(doc.steps, stepId, direction) }
}

export function upsertOrchestrationInput(
  doc: OrchestrationDocument,
  input: OrchestrationInputSpec,
  previousName?: string,
): OrchestrationDocument {
  const matchName = previousName ?? input.name
  const exists = doc.inputs.some((i) => i.name === matchName)
  return {
    ...doc,
    inputs: exists
      ? doc.inputs.map((i) => (i.name === matchName ? input : i))
      : [...doc.inputs, input],
  }
}

export function removeOrchestrationInput(
  doc: OrchestrationDocument,
  name: string,
): OrchestrationDocument {
  return { ...doc, inputs: doc.inputs.filter((i) => i.name !== name) }
}

export function upsertOrchestrationOutput(
  doc: OrchestrationDocument,
  output: OrchestrationOutputSpec,
  previousName?: string,
): OrchestrationDocument {
  const matchName = previousName ?? output.name
  const exists = doc.outputs.some((o) => o.name === matchName)
  return {
    ...doc,
    outputs: exists
      ? doc.outputs.map((o) => (o.name === matchName ? output : o))
      : [...doc.outputs, output],
  }
}

export function removeOrchestrationOutput(
  doc: OrchestrationDocument,
  name: string,
): OrchestrationDocument {
  return { ...doc, outputs: doc.outputs.filter((o) => o.name !== name) }
}

/** Collects candidate source variable names (orchestration inputs + step names) for transformation mapping. */
export function collectMappableSources(doc: OrchestrationDocument): readonly string[] {
  const sources: string[] = doc.inputs.map((i) => i.name)
  const visit = (steps: readonly OrchestrationStepNode[]) => {
    for (const s of steps) {
      sources.push(`${s.id}.output`)
      visit(s.trueActions)
      visit(s.falseActions)
    }
  }
  visit(doc.steps)
  return sources
}

export interface KeyValueStore {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem(key: string): void
}

function defaultStore(): KeyValueStore | undefined {
  try {
    return typeof globalThis.localStorage !== 'undefined' ? globalThis.localStorage : undefined
  } catch {
    return undefined
  }
}

export interface DraftScope {
  readonly serverOrigin: string
  readonly environment: string
  readonly user: string
  readonly componentId: StudioComponentId
  readonly omwObjectName: string
}

export type DraftStructureDigest =
  | { readonly kind: 'complete'; readonly digest: string }
  | { readonly kind: 'uncertain'; readonly reason: string }

type DigestPathResult =
  | { readonly status: 'present'; readonly value: unknown }
  | { readonly status: 'absent' }
  | { readonly status: 'invalid'; readonly reason: string }

interface AddressedBaselineArray {
  readonly path: readonly WirePathSegment[]
  readonly present: boolean
  readonly value: unknown
}

function wirePathForDigest(path: readonly WirePathSegment[]): string {
  return JSON.stringify(
    path.map((segment) => (typeof segment === 'object' ? { jsonKey: segment.jsonKey } : segment)),
  )
}

function compareDigestPathKeys(left: string, right: string): number {
  if (left < right) {
    return -1
  }
  return left > right ? 1 : 0
}

function formatDigestPath(path: readonly WirePathSegment[]): string {
  return path.map((segment) => (typeof segment === 'object' ? segment.jsonKey : segment)).join('.')
}

function decodeDigestSegment(
  segment: { readonly jsonKey: string },
  value: unknown,
): DigestPathResult {
  if (typeof value !== 'string') {
    return { status: 'invalid', reason: `Expected a JSON string for ${segment.jsonKey}` }
  }
  try {
    const decoded: unknown = JSON.parse(value)
    if (decoded === null || typeof decoded !== 'object') {
      return { status: 'invalid', reason: `Expected a JSON container at ${segment.jsonKey}` }
    }
    return { status: 'present', value: decoded }
  } catch {
    return { status: 'invalid', reason: `Malformed JSON at ${segment.jsonKey}` }
  }
}

function readDigestSegment(current: unknown, segment: WirePathSegment): DigestPathResult {
  if (current === null || typeof current !== 'object') {
    return { status: 'invalid', reason: 'Expected a container along the draft patch path' }
  }
  const key = typeof segment === 'object' ? segment.jsonKey : segment
  const isArray = Array.isArray(current)
  if (typeof key === 'number' ? !isArray : isArray) {
    return { status: 'invalid', reason: 'Wire path container and key kinds do not match' }
  }
  if (!Object.hasOwn(current, key)) {
    return { status: 'absent' }
  }
  const value = (current as Record<string | number, unknown>)[key]
  if (typeof segment === 'object') {
    return decodeDigestSegment(segment, value)
  }
  return { status: 'present', value }
}

function resolveDigestPath(
  snapshot: Readonly<Record<string, unknown>>,
  path: readonly WirePathSegment[],
): DigestPathResult {
  let current: unknown = snapshot
  for (const segment of path) {
    const step = readDigestSegment(current, segment)
    if (step.status !== 'present') {
      return step
    }
    current = step.value
  }
  return { status: 'present', value: current }
}

function recordAddressedArray(
  addressed: Map<string, AddressedBaselineArray>,
  path: readonly WirePathSegment[],
  present: boolean,
  value: unknown,
): void {
  const key = wirePathForDigest(path)
  const existing = addressed.get(key)
  if (existing?.present === true && !present) {
    return
  }
  addressed.set(key, { path, present, value })
}

function recordDigestPrefix(
  snapshot: Readonly<Record<string, unknown>>,
  path: readonly WirePathSegment[],
  depth: number,
  addressed: Map<string, AddressedBaselineArray>,
): string | undefined {
  const prefix = path.slice(0, depth)
  const next = path[depth]
  const positional = typeof next === 'number'
  const resolved = resolveDigestPath(snapshot, prefix)
  if (resolved.status === 'invalid') {
    return resolved.reason
  }
  if (resolved.status === 'absent') {
    if (positional) {
      recordAddressedArray(addressed, prefix, false, undefined)
    }
    return undefined
  }
  if (Array.isArray(resolved.value)) {
    recordAddressedArray(addressed, prefix, true, resolved.value)
    return undefined
  }
  return positional ? `Expected an array at ${formatDigestPath(prefix) || '(root)'}` : undefined
}

function recordDigestTarget(
  snapshot: Readonly<Record<string, unknown>>,
  path: readonly WirePathSegment[],
  requireArray: boolean,
  addressed: Map<string, AddressedBaselineArray>,
): string | undefined {
  const resolved = resolveDigestPath(snapshot, path)
  if (resolved.status === 'invalid') {
    return resolved.reason
  }
  if (resolved.status === 'absent') {
    if (requireArray) {
      recordAddressedArray(addressed, path, false, undefined)
    }
    return undefined
  }
  if (Array.isArray(resolved.value)) {
    recordAddressedArray(addressed, path, true, resolved.value)
    return undefined
  }
  return requireArray ? `Expected an array at ${formatDigestPath(path) || '(root)'}` : undefined
}

type DigestTarget = {
  readonly path: readonly WirePathSegment[]
  readonly requireArray: boolean
}

function digestTargetsForPatch(patch: WirePatch): readonly DigestTarget[] {
  if (patch.op === 'transfer') {
    return [
      { path: patch.fromPath, requireArray: true },
      { path: patch.path, requireArray: true },
    ]
  }
  if (patch.op === 'insert' || patch.op === 'move' || patch.op === 'delete') {
    return [{ path: patch.path, requireArray: true }]
  }
  return [{ path: patch.path, requireArray: false }]
}

function collectPatchStructurePaths(
  snapshot: Readonly<Record<string, unknown>>,
  patch: WirePatch,
  addressed: Map<string, AddressedBaselineArray>,
): string | undefined {
  for (const target of digestTargetsForPatch(patch)) {
    for (let depth = 1; depth < target.path.length; depth += 1) {
      const reason = recordDigestPrefix(snapshot, target.path, depth, addressed)
      if (reason !== undefined) {
        return reason
      }
    }
    const reason = recordDigestTarget(snapshot, target.path, target.requireArray, addressed)
    if (reason !== undefined) {
      return reason
    }
  }
  return undefined
}

/**
 * Hashes the complete canonical baseline contents and paths of every array addressed by
 * positional draft edits, including ancestor arrays and both transfer endpoints.
 */
export function computeDraftStructureDigest(
  baselineSnapshot: Readonly<Record<string, unknown>>,
  patches: readonly WirePatch[],
): DraftStructureDigest {
  if (baselineSnapshot === null || typeof baselineSnapshot !== 'object') {
    return { kind: 'uncertain', reason: 'Baseline snapshot is unavailable' }
  }
  const addressed = new Map<string, AddressedBaselineArray>()
  for (const patch of patches) {
    const reason = collectPatchStructurePaths(baselineSnapshot, patch, addressed)
    if (reason !== undefined) {
      return { kind: 'uncertain', reason }
    }
  }
  const entries = [...addressed.entries()]
    .sort(([left], [right]) => compareDigestPathKeys(left, right))
    .map(([, entry]) => ({
      path: entry.path.map((segment) =>
        typeof segment === 'object' ? { jsonKey: segment.jsonKey } : segment,
      ),
      present: entry.present,
      content: entry.present ? entry.value : null,
    }))
  return {
    kind: 'complete',
    digest: computeSourceFingerprint({ addressedArrays: entries }),
  }
}

/**
 * Per-scope patch draft persisted one key per scope (`e1.orchestrator.draft.v3::<scopeKey>`),
 * ready to target `CasKv` once R6.4d-3 lands.
 */
export interface StoredPatchDraft {
  readonly schemaVersion: 3
  readonly scope: DraftScope
  readonly baseFingerprint: string
  readonly structureDigest?: string | undefined
  readonly patches: readonly WirePatch[]
  readonly savedAt: string
  readonly lifecycle?: UdoLifecycleState | undefined
  readonly lastLifecycleSyncAt?: string | undefined
}

export interface SaveScopedPatchDraftOptions {
  readonly scope: DraftScope
  readonly baselineSnapshot: Readonly<Record<string, unknown>>
  readonly baseFingerprint: string
  readonly patches: readonly WirePatch[]
  readonly lifecycle?: UdoLifecycleState | undefined
  readonly savedAt?: string | undefined
}

export type ScopedDraftWriteResult =
  | (StoredPatchDraft & { readonly ok: true; readonly draft: StoredPatchDraft })
  | {
      readonly ok: false
      readonly reason: 'storage-unavailable' | 'storage-failed'
      readonly message: string
    }

export type ScopedDraftDeleteResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly message: string }

export type DraftStructureIssue = 'digest-missing' | 'digest-mismatch' | 'coverage-uncertain'

export interface HydratedPatchDraft {
  readonly scope: DraftScope
  readonly baseFingerprint: string
  readonly serverFingerprint: string
  readonly patches: readonly WirePatch[]
  readonly snapshot: Record<string, unknown>
  readonly lifecycle: UdoLifecycleState
  readonly hasBaselineConflict: boolean
  readonly replayError?: string | undefined
  readonly structureIssue?: DraftStructureIssue | undefined
  readonly preservedDraft?: StoredPatchDraft | undefined
  readonly savedAt: string
}

export interface LifecycleMetadataUpdate {
  readonly lifecycle?: UdoLifecycleState | undefined
  readonly serverSourceFingerprint?: string | undefined
  readonly syncedAt?: string | undefined
}

export interface PreservedLifecycleDraftResult {
  readonly draft: StoredPatchDraft
  readonly hasBaselineConflict: boolean
  readonly writeError?: string | undefined
}

export const SCOPED_DRAFT_KEY_PREFIX = 'e1.orchestrator.draft.v3::'

const VALID_COMPONENT_IDS: ReadonlySet<string> = new Set(STUDIO_COMPONENTS.map((c) => c.id))
const VALID_LIFECYCLES: ReadonlySet<string> = new Set<UdoLifecycleState>([
  'inactive',
  'shared',
  'personal',
  'reserved',
  'pendingApproval',
  'draft',
  'unknown',
])
const FORBIDDEN_PATH_KEYS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype'])

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function isNonNegativeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

function cloneJsonValue<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

function normalizeScopeOrigin(origin: string): string {
  return origin.trim().toLowerCase().replace(/\/+$/, '') || 'local'
}

/**
 * Builds a deterministic scope identifier across `(serverOrigin, environment, user, componentId, omwObjectName)`
 * so drafts never bleed across EnterpriseOne servers, environments, users, or UDO families.
 */
export function buildDraftScopeKey(scope: DraftScope): string {
  return draftScopeSegments(scope).map(encodeURIComponent).join('::')
}

function draftScopeSegments(scope: DraftScope): readonly string[] {
  const origin = normalizeScopeOrigin(scope.serverOrigin)
  const env = scope.environment.trim().toUpperCase() || 'UNKNOWN_ENV'
  const user = scope.user.trim().toUpperCase() || 'UNKNOWN_USER'
  const family = scope.componentId.trim().toLowerCase()
  const omw = scope.omwObjectName.trim()
  return [origin, env, user, family, omw]
}

/** Builds the dedicated per-scope KV storage key (`one key per scope`). */
export function buildScopedDraftStorageKey(scope: DraftScope): string {
  return `${SCOPED_DRAFT_KEY_PREFIX}${buildDraftScopeKey(scope)}`
}

/** The unencoded key form of a scope. Distinct scopes can share it, so reads must check the scope. */
function buildUnescapedDraftStorageKey(scope: DraftScope): string {
  return `${SCOPED_DRAFT_KEY_PREFIX}${draftScopeSegments(scope).join('::')}`
}

function parseWirePathSegment(raw: unknown): WirePathSegment | undefined {
  if (typeof raw === 'string') {
    return FORBIDDEN_PATH_KEYS.has(raw) ? undefined : raw
  }
  if (isNonNegativeInt(raw)) {
    return raw
  }
  if (!isPlainRecord(raw)) {
    return undefined
  }
  const keys = Object.keys(raw)
  if (keys.length !== 1 || keys[0] !== 'jsonKey') {
    return undefined
  }
  const jsonKey = raw['jsonKey']
  if (typeof jsonKey !== 'string' || jsonKey === '' || FORBIDDEN_PATH_KEYS.has(jsonKey)) {
    return undefined
  }
  return { jsonKey }
}

function parseWirePath(raw: unknown): readonly WirePathSegment[] | undefined {
  if (!Array.isArray(raw)) {
    return undefined
  }
  const out: WirePathSegment[] = []
  for (const item of raw) {
    const seg = parseWirePathSegment(item)
    if (seg === undefined) {
      return undefined
    }
    out.push(seg)
  }
  return out
}

function parseTransferPath(raw: unknown): readonly WirePathSegment[] | undefined {
  const path = parseWirePath(raw)
  if (path === undefined || path.length === 0) {
    return undefined
  }
  return path
}

function sameJsonTransferPrefix(
  fromPath: readonly WirePathSegment[],
  path: readonly WirePathSegment[],
): boolean {
  const fromObjects = fromPath.filter((segment) => typeof segment === 'object')
  const pathObjects = path.filter((segment) => typeof segment === 'object')
  if (fromObjects.length === 0 && pathObjects.length === 0) {
    return true
  }
  const fromFirst = fromPath[0]
  const pathFirst = path[0]
  if (
    fromObjects.length !== 1 ||
    pathObjects.length !== 1 ||
    typeof fromFirst !== 'object' ||
    typeof pathFirst !== 'object' ||
    fromFirst.jsonKey !== pathFirst.jsonKey ||
    fromPath.length < 2 ||
    path.length < 2
  ) {
    return false
  }
  return true
}

function parseTransferPatch(
  raw: Record<string, unknown>,
  path: readonly WirePathSegment[],
): WirePatch | undefined {
  const fromPath = parseTransferPath(raw['fromPath'])
  if (
    fromPath === undefined ||
    !sameJsonTransferPrefix(fromPath, path) ||
    !isNonNegativeInt(raw['fromIndex']) ||
    !isNonNegativeInt(raw['index'])
  ) {
    return undefined
  }
  return {
    op: 'transfer',
    fromPath,
    fromIndex: raw['fromIndex'],
    path,
    index: raw['index'],
  }
}

function parseSetPatch(
  raw: Record<string, unknown>,
  path: readonly WirePathSegment[],
): WirePatch | undefined {
  if (!Object.hasOwn(raw, 'value')) {
    return undefined
  }
  if (path.length === 0 && !isPlainRecord(raw['value'])) {
    return undefined
  }
  return { op: 'set', path, value: cloneJsonValue(raw['value']) }
}

function parseArrayOpPatch(
  op: unknown,
  raw: Record<string, unknown>,
  path: readonly WirePathSegment[],
): WirePatch | undefined {
  if (path.length === 0) {
    return undefined
  }
  if (op === 'insert' && isNonNegativeInt(raw['index']) && Object.hasOwn(raw, 'value')) {
    return { op: 'insert', path, index: raw['index'], value: cloneJsonValue(raw['value']) }
  }
  if (op === 'move' && isNonNegativeInt(raw['fromIndex']) && isNonNegativeInt(raw['toIndex'])) {
    return { op: 'move', path, fromIndex: raw['fromIndex'], toIndex: raw['toIndex'] }
  }
  if (op === 'delete' && isNonNegativeInt(raw['index'])) {
    return { op: 'delete', path, index: raw['index'] }
  }
  return undefined
}

function parseWirePatch(raw: unknown): WirePatch | undefined {
  if (!isPlainRecord(raw)) {
    return undefined
  }
  const path = parseWirePath(raw['path'])
  if (path === undefined) {
    return undefined
  }
  const op = raw['op']
  if (op === 'set') {
    return parseSetPatch(raw, path)
  }
  if (op === 'clear') {
    return path.length > 0 ? { op: 'clear', path } : undefined
  }
  if (op === 'transfer') {
    return parseTransferPatch(raw, path)
  }
  return parseArrayOpPatch(op, raw, path)
}

function parseDraftScope(raw: unknown): DraftScope | undefined {
  if (!isPlainRecord(raw)) {
    return undefined
  }
  const serverOrigin = raw['serverOrigin']
  const environment = raw['environment']
  const user = raw['user']
  const componentId = raw['componentId']
  const omwObjectName = raw['omwObjectName']
  if (
    typeof serverOrigin !== 'string' ||
    typeof environment !== 'string' ||
    typeof user !== 'string' ||
    typeof componentId !== 'string' ||
    !VALID_COMPONENT_IDS.has(componentId) ||
    typeof omwObjectName !== 'string' ||
    omwObjectName.trim() === ''
  ) {
    return undefined
  }
  return {
    serverOrigin,
    environment,
    user,
    componentId: componentId as StudioComponentId,
    omwObjectName,
  }
}

function parseOptionalLifecycle(raw: unknown): UdoLifecycleState | null | undefined {
  if (raw === undefined) {
    return undefined
  }
  return typeof raw === 'string' && VALID_LIFECYCLES.has(raw) ? (raw as UdoLifecycleState) : null
}

function parseOptionalNonEmptyString(raw: unknown): string | null | undefined {
  if (raw === undefined) {
    return undefined
  }
  return isNonEmptyString(raw) ? raw : null
}

function buildStoredPatchDraft(input: {
  readonly scope: DraftScope
  readonly baseFingerprint: string
  readonly structureDigest: string | null | undefined
  readonly patches: readonly WirePatch[]
  readonly savedAt: string
  readonly lifecycle: UdoLifecycleState | null | undefined
  readonly lastLifecycleSyncAt: string | null | undefined
}): StoredPatchDraft {
  return {
    schemaVersion: 3,
    scope: input.scope,
    baseFingerprint: input.baseFingerprint,
    ...(input.structureDigest != null ? { structureDigest: input.structureDigest } : {}),
    patches: input.patches,
    savedAt: input.savedAt,
    ...(input.lifecycle != null ? { lifecycle: input.lifecycle } : {}),
    ...(input.lastLifecycleSyncAt != null
      ? { lastLifecycleSyncAt: input.lastLifecycleSyncAt }
      : {}),
  }
}

function decodeJsonCandidate(raw: unknown): Record<string, unknown> | undefined {
  let decoded = raw
  if (typeof raw === 'string') {
    try {
      decoded = JSON.parse(raw)
    } catch {
      return undefined
    }
  }
  return isPlainRecord(decoded) ? decoded : undefined
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== ''
}

function parseWirePatchArray(raw: unknown): readonly WirePatch[] | undefined {
  if (!Array.isArray(raw)) {
    return undefined
  }
  const patches: WirePatch[] = []
  for (const entry of raw) {
    const parsedPatch = parseWirePatch(entry)
    if (!parsedPatch) {
      return undefined
    }
    patches.push(parsedPatch)
  }
  return patches
}

/**
 * Strict boundary parser for persisted per-scope patch drafts (`schemaVersion: 3`).
 * Rejects malformed JSON, invalid scopes, invalid lifecycles, and malformed or prototype-polluting patches.
 */
export function parseStoredPatchDraft(raw: unknown): StoredPatchDraft | undefined {
  const decoded = decodeJsonCandidate(raw)
  if (!decoded || decoded['schemaVersion'] !== 3) {
    return undefined
  }
  const scope = parseDraftScope(decoded['scope'])
  const baseFingerprint = decoded['baseFingerprint']
  const structureDigest = parseOptionalNonEmptyString(decoded['structureDigest'])
  const savedAt = decoded['savedAt']
  const lifecycle = parseOptionalLifecycle(decoded['lifecycle'])
  const lastLifecycleSyncAt = parseOptionalNonEmptyString(decoded['lastLifecycleSyncAt'])
  const patches = parseWirePatchArray(decoded['patches'])
  if (
    !scope ||
    !patches ||
    !isNonEmptyString(baseFingerprint) ||
    !isNonEmptyString(savedAt) ||
    structureDigest === null ||
    lifecycle === null ||
    lastLifecycleSyncAt === null
  ) {
    return undefined
  }
  return buildStoredPatchDraft({
    scope,
    baseFingerprint,
    structureDigest,
    patches,
    savedAt,
    lifecycle,
    lastLifecycleSyncAt,
  })
}

/** Loads and boundary-validates the persisted patch draft for one exact scope key. */
export function loadScopedDraft(
  scope: DraftScope,
  store: KeyValueStore | undefined = defaultStore(),
): StoredPatchDraft | undefined {
  if (!store) {
    return undefined
  }
  try {
    const raw = store.getItem(buildScopedDraftStorageKey(scope))
    if (!raw) {
      return undefined
    }
    const parsed = parseStoredPatchDraft(raw)
    if (!parsed || buildDraftScopeKey(parsed.scope) !== buildDraftScopeKey(scope)) {
      return undefined
    }
    return parsed
  } catch {
    return undefined
  }
}

const DRAFT_STORAGE_UNAVAILABLE_MESSAGE =
  'Local draft storage is unavailable in this browser. Your changes stay in memory.'
const DRAFT_STORAGE_WRITE_FAILED_MESSAGE =
  'Could not write the local draft to browser storage. Your changes stay in memory; free space or allow site storage and try again.'
const DRAFT_STORAGE_DELETE_FAILED_MESSAGE =
  'Could not remove the local draft from browser storage. Your changes stay in memory; try again or clear site storage.'

function buildValidatedScopedPatchDraft(options: SaveScopedPatchDraftOptions): StoredPatchDraft {
  const patches = options.patches.map((patch) => {
    const validated = parseWirePatch(patch)
    if (!validated) {
      throw new TypeError('Invalid WirePatch supplied to saveScopedDraft')
    }
    if (
      options.scope.componentId === 'connection' &&
      (!isWirePathEditable('connection', formatWirePath(validated.path)) ||
        isConnectionSecretWirePath(options.baselineSnapshot, validated.path))
    ) {
      throw new TypeError('Refused to persist connection secret patch to local draft storage.')
    }
    return validated
  })
  const structure = computeDraftStructureDigest(options.baselineSnapshot, patches)
  return {
    schemaVersion: 3,
    scope: { ...options.scope },
    baseFingerprint: options.baseFingerprint,
    ...(structure.kind === 'complete' ? { structureDigest: structure.digest } : {}),
    patches,
    savedAt: options.savedAt ?? new Date().toISOString(),
    ...(options.lifecycle !== undefined ? { lifecycle: options.lifecycle } : {}),
  }
}

/** Persists `{ scope, baseFingerprint, structureDigest, patches }` under its own per-scope key. */
export function saveScopedDraft(
  options: SaveScopedPatchDraftOptions,
  store: KeyValueStore | undefined = defaultStore(),
): ScopedDraftWriteResult {
  const record = buildValidatedScopedPatchDraft(options)
  if (!store) {
    return { ok: false, reason: 'storage-unavailable', message: DRAFT_STORAGE_UNAVAILABLE_MESSAGE }
  }
  try {
    store.setItem(buildScopedDraftStorageKey(options.scope), JSON.stringify(record))
  } catch {
    return { ok: false, reason: 'storage-failed', message: DRAFT_STORAGE_WRITE_FAILED_MESSAGE }
  }
  return { ...record, ok: true, draft: record }
}

/** Deletes the dedicated per-scope patch draft key without reading or rewriting any other scope. */
export function deleteScopedDraft(
  scope: DraftScope,
  store: KeyValueStore | undefined = defaultStore(),
): ScopedDraftDeleteResult {
  if (!store) {
    return { ok: true }
  }
  try {
    store.removeItem(buildScopedDraftStorageKey(scope))
    return { ok: true }
  } catch {
    return { ok: false, message: DRAFT_STORAGE_DELETE_FAILED_MESSAGE }
  }
}

function blockedStructureHydration(
  stored: StoredPatchDraft,
  serverBaseline: {
    readonly snapshot: Readonly<Record<string, unknown>>
    readonly fingerprint: string
    readonly lifecycle: UdoLifecycleState
  },
  structureIssue: DraftStructureIssue,
): HydratedPatchDraft {
  return {
    scope: stored.scope,
    baseFingerprint: stored.baseFingerprint,
    serverFingerprint: serverBaseline.fingerprint,
    patches: [],
    snapshot: cloneJsonValue(serverBaseline.snapshot) as Record<string, unknown>,
    lifecycle: serverBaseline.lifecycle,
    hasBaselineConflict: true,
    structureIssue,
    preservedDraft: stored,
    savedAt: stored.savedAt,
  }
}

function checkStoredStructureDigest(
  stored: StoredPatchDraft,
  snapshot: Readonly<Record<string, unknown>>,
): DraftStructureIssue | undefined {
  if (stored.structureDigest === undefined) {
    return 'digest-missing'
  }
  const structure = computeDraftStructureDigest(snapshot, stored.patches)
  if (structure.kind === 'uncertain') {
    return 'coverage-uncertain'
  }
  return structure.digest === stored.structureDigest ? undefined : 'digest-mismatch'
}

/**
 * Replays a persisted per-scope patch draft onto the latest server snapshot while preserving
 * `stored.baseFingerprint` and surfacing `hasBaselineConflict` explicitly when the server moved.
 * A missing, different, or unverifiable structure digest never applies the draft.
 */
export function hydrateScopedPatchDraft(
  stored: StoredPatchDraft,
  serverBaseline: {
    readonly snapshot: Readonly<Record<string, unknown>>
    readonly fingerprint: string
    readonly lifecycle: UdoLifecycleState
  },
): HydratedPatchDraft {
  const structureIssue = checkStoredStructureDigest(stored, serverBaseline.snapshot)
  if (structureIssue !== undefined) {
    return blockedStructureHydration(stored, serverBaseline, structureIssue)
  }
  const hasBaselineConflict = stored.baseFingerprint !== serverBaseline.fingerprint
  try {
    const snapshot = applyWirePatches(serverBaseline.snapshot, stored.patches)
    return {
      scope: stored.scope,
      baseFingerprint: stored.baseFingerprint,
      serverFingerprint: serverBaseline.fingerprint,
      patches: stored.patches,
      snapshot,
      lifecycle: serverBaseline.lifecycle,
      hasBaselineConflict,
      preservedDraft: stored,
      savedAt: stored.savedAt,
    }
  } catch (caught: unknown) {
    return {
      scope: stored.scope,
      baseFingerprint: stored.baseFingerprint,
      serverFingerprint: serverBaseline.fingerprint,
      patches: [],
      snapshot: cloneJsonValue(serverBaseline.snapshot) as Record<string, unknown>,
      lifecycle: serverBaseline.lifecycle,
      hasBaselineConflict: true,
      replayError: caught instanceof Error ? caught.message : String(caught),
      preservedDraft: stored,
      savedAt: stored.savedAt,
    }
  }
}

function buildPreservedLifecycleDraft(existing: StoredPatchDraft, update: LifecycleMetadataUpdate) {
  const hasBaselineConflict =
    update.serverSourceFingerprint !== undefined &&
    update.serverSourceFingerprint !== existing.baseFingerprint
  const draft: StoredPatchDraft = {
    ...existing,
    lifecycle: update.lifecycle ?? existing.lifecycle,
    lastLifecycleSyncAt: update.syncedAt ?? new Date().toISOString(),
  }
  return { draft, hasBaselineConflict }
}

/**
 * Updates lifecycle metadata (e.g. after Reserve, Unreserve, or Publish) on a scoped patch draft
 * WITHOUT erasing unsaved patches and WITHOUT silently advancing `baseFingerprint`.
 */
export function preserveDraftAcrossLifecycle(
  scope: DraftScope,
  update: LifecycleMetadataUpdate,
  store: KeyValueStore | undefined = defaultStore(),
): PreservedLifecycleDraftResult | undefined {
  const existing = loadScopedDraft(scope, store)
  if (!existing) {
    return undefined
  }
  const { draft: updated, hasBaselineConflict } = buildPreservedLifecycleDraft(existing, update)
  if (store) {
    try {
      store.setItem(buildScopedDraftStorageKey(scope), JSON.stringify(updated))
    } catch {
      return { draft: updated, hasBaselineConflict, writeError: DRAFT_STORAGE_WRITE_FAILED_MESSAGE }
    }
  }
  return { draft: updated, hasBaselineConflict }
}

export interface ScopedDraftCasEntry {
  readonly draft: StoredPatchDraft
  readonly revision: string
}

export type ScopedDraftCasInspectResult =
  | { readonly status: 'absent' }
  | { readonly status: 'ok'; readonly draft: StoredPatchDraft; readonly revision: string }
  | { readonly status: 'corrupt'; readonly revision: string; readonly reason: string }

export interface ScopedDraftCasCorruptEntry {
  readonly key: string
  readonly revision: string
  readonly reason: string
}

export interface ScopedDraftCasListing {
  readonly drafts: readonly ScopedDraftCasEntry[]
  readonly corrupt: readonly ScopedDraftCasCorruptEntry[]
}

type ScopedDraftCasFailure = {
  readonly ok: false
  readonly reason: 'conflict' | 'ambiguous'
  readonly message: string
}
type ScopedDraftCasMatch = { readonly ifMatch: string | null }
type CasMessages = { readonly conflict: string; readonly ambiguous: string }

export type ScopedDraftCasWriteResult =
  | { readonly ok: true; readonly draft: StoredPatchDraft; readonly revision: string }
  | ScopedDraftCasFailure

export type ScopedDraftCasDeleteResult = { readonly ok: true } | ScopedDraftCasFailure

export type ScopedDraftCasLifecycleResult = (
  | { readonly ok: true; readonly revision: string }
  | ScopedDraftCasFailure
) & { readonly draft: StoredPatchDraft; readonly hasBaselineConflict: boolean }

export interface ScopedDraftCasStore {
  inspect(scope: DraftScope): Promise<ScopedDraftCasInspectResult>
  load(scope: DraftScope): Promise<ScopedDraftCasEntry | undefined>
  save(
    options: SaveScopedPatchDraftOptions,
    casOptions: ScopedDraftCasMatch,
  ): Promise<ScopedDraftCasWriteResult>
  delete(scope: DraftScope, casOptions: ScopedDraftCasMatch): Promise<ScopedDraftCasDeleteResult>
  list(): Promise<ScopedDraftCasListing>
  preserveAcrossLifecycle(
    scope: DraftScope,
    update: LifecycleMetadataUpdate,
    casOptions?: { readonly ifMatch?: string | null | undefined },
  ): Promise<ScopedDraftCasLifecycleResult | undefined>
}

const DRAFT_CAS_WRITE_MESSAGES: CasMessages = {
  conflict:
    'A newer draft revision was saved for this scope. Reload the draft before saving again.',
  ambiguous:
    'Could not confirm whether the draft change was saved. Reload the draft to verify its current state.',
}
const DRAFT_CAS_DELETE_MESSAGES: CasMessages = {
  conflict: 'A newer draft revision was saved for this scope. Reload the draft before removing it.',
  ambiguous:
    'Could not confirm whether the draft was removed. Reload the draft to verify its current state.',
}
const DRAFT_CAS_CORRUPT_STORAGE_MESSAGE = 'The saved local draft failed storage integrity checks.'
const DRAFT_CAS_CORRUPT_JSON_MESSAGE =
  'The saved local draft could not be read because its JSON is malformed.'
const DRAFT_CAS_CORRUPT_SCHEMA_MESSAGE = 'The saved local draft is invalid and could not be loaded.'
const DRAFT_CAS_CORRUPT_SCOPE_MESSAGE =
  'The saved local draft belongs to a different scope and could not be loaded.'

function inspectCasDraftEntry(
  entry: CasKvValue | null,
  belongs: (scope: DraftScope) => boolean,
): ScopedDraftCasInspectResult {
  if (entry === null) {
    return { status: 'absent' }
  }
  if (entry.corruptReason !== undefined) {
    const reason = entry.corruptReason.replace(/\s+/g, ' ').trim()
    return {
      status: 'corrupt',
      revision: entry.revision,
      reason: reason || DRAFT_CAS_CORRUPT_STORAGE_MESSAGE,
    }
  }
  let decoded: unknown
  try {
    decoded = JSON.parse(entry.value)
  } catch {
    return {
      status: 'corrupt',
      revision: entry.revision,
      reason: DRAFT_CAS_CORRUPT_JSON_MESSAGE,
    }
  }
  const parsed = parseStoredPatchDraft(decoded)
  if (!parsed) {
    return {
      status: 'corrupt',
      revision: entry.revision,
      reason: DRAFT_CAS_CORRUPT_SCHEMA_MESSAGE,
    }
  }
  if (!belongs(parsed.scope)) {
    return {
      status: 'corrupt',
      revision: entry.revision,
      reason: DRAFT_CAS_CORRUPT_SCOPE_MESSAGE,
    }
  }
  return { status: 'ok', draft: parsed, revision: entry.revision }
}

async function runDraftCas(
  casKv: CasKv,
  key: string,
  ifMatch: string | null,
  value: string | null,
  messages: CasMessages,
): Promise<{ readonly ok: true; readonly revision: string | null } | ScopedDraftCasFailure> {
  let result: CasResult
  try {
    result = await casKv.cas(key, ifMatch, value)
  } catch (caught: unknown) {
    const msg =
      caught instanceof Error && caught.message.trim() ? caught.message : messages.ambiguous
    return { ok: false, reason: 'ambiguous', message: msg }
  }
  switch (result.status) {
    case 'committed':
      return value !== null && result.revision === null
        ? { ok: false, reason: 'ambiguous', message: messages.ambiguous }
        : { ok: true, revision: result.revision }
    case 'conflict':
      return { ok: false, reason: 'conflict', message: messages.conflict }
    case 'ambiguous':
      return {
        ok: false,
        reason: 'ambiguous',
        message: result.message.trim() || messages.ambiguous,
      }
    default:
      return assertNever(result)
  }
}

const DRAFT_MIGRATION_ATTEMPTS = 3

/** Writes `prior` to the canonical key when it is the newer draft. `'raced'` means read again. */
async function adoptNewerDraft(
  casKv: CasKv,
  key: string,
  current: Exclude<ScopedDraftCasInspectResult, { readonly status: 'corrupt' }>,
  prior: { readonly draft: StoredPatchDraft; readonly value: string },
): Promise<ScopedDraftCasInspectResult | 'raced'> {
  const stored = current.status === 'ok' ? current : undefined
  if (stored && !(Date.parse(prior.draft.savedAt) > Date.parse(stored.draft.savedAt))) {
    return stored
  }
  const expected = stored?.revision ?? null
  const write = await runDraftCas(casKv, key, expected, prior.value, DRAFT_CAS_WRITE_MESSAGES)
  if (write.ok && write.revision !== null) {
    return { status: 'ok', draft: prior.draft, revision: write.revision }
  }
  if (!write.ok && write.reason === 'conflict') {
    return 'raced'
  }
  throw new Error(write.ok ? DRAFT_CAS_WRITE_MESSAGES.ambiguous : write.message)
}

async function tryMigrateUnescapedDraft(
  casKv: CasKv,
  scope: DraftScope,
): Promise<ScopedDraftCasInspectResult | 'raced'> {
  const key = buildScopedDraftStorageKey(scope)
  const priorKey = buildUnescapedDraftStorageKey(scope)
  const belongs = (stored: DraftScope) => buildScopedDraftStorageKey(stored) === key
  // Read the unescaped key first: a tab that removes it in between has already written `key`.
  const priorEntry = priorKey === key ? null : await casKv.get(priorKey)
  const current = inspectCasDraftEntry(await casKv.get(key), belongs)
  const prior = inspectCasDraftEntry(priorEntry, belongs)
  if (priorEntry === null || prior.status !== 'ok' || current.status === 'corrupt') {
    return current
  }
  const source = { draft: prior.draft, value: priorEntry.value }
  const kept = await adoptNewerDraft(casKv, key, current, source)
  if (kept === 'raced') {
    return kept
  }
  const { revision } = priorEntry
  const removed = await runDraftCas(casKv, priorKey, revision, null, DRAFT_CAS_DELETE_MESSAGES)
  // An unconfirmed removal leaves a copy no newer than `kept`; the next read removes it.
  return !removed.ok && removed.reason === 'conflict' ? 'raced' : kept
}

/**
 * Moves this scope's draft from the unescaped key to the canonical key, keeping the newer `savedAt`,
 * and returns the canonical entry. A draft of another scope is never read as this one or removed.
 * Throws when the move does not commit, so a saved draft is never reported as absent.
 */
async function migrateUnescapedDraft(
  casKv: CasKv,
  scope: DraftScope,
): Promise<ScopedDraftCasInspectResult> {
  for (let attempt = 0; attempt < DRAFT_MIGRATION_ATTEMPTS; attempt += 1) {
    const result = await tryMigrateUnescapedDraft(casKv, scope)
    if (result !== 'raced') {
      return result
    }
  }
  throw new Error(DRAFT_CAS_WRITE_MESSAGES.conflict)
}

/** Removes this scope's unescaped entry, which survives a move while the canonical one is corrupt. */
async function deleteUnescapedDraft(
  casKv: CasKv,
  scope: DraftScope,
): Promise<ScopedDraftCasDeleteResult> {
  const key = buildScopedDraftStorageKey(scope)
  const priorKey = buildUnescapedDraftStorageKey(scope)
  const entry = priorKey === key ? null : await casKv.get(priorKey)
  const inspected = inspectCasDraftEntry(
    entry,
    (stored) => buildScopedDraftStorageKey(stored) === key,
  )
  if (entry === null || inspected.status !== 'ok') {
    return { ok: true }
  }
  const out = await runDraftCas(casKv, priorKey, entry.revision, null, DRAFT_CAS_DELETE_MESSAGES)
  return out.ok ? { ok: true } : out
}

/** Revision-checked per-scope patch draft store backed by `CasKv`. */
export function createScopedDraftCasStore(casKv: CasKv): ScopedDraftCasStore {
  const inspect = (scope: DraftScope) => migrateUnescapedDraft(casKv, scope)
  const load = async (scope: DraftScope): Promise<ScopedDraftCasEntry | undefined> => {
    const inspected = await inspect(scope)
    return inspected.status === 'ok'
      ? { draft: inspected.draft, revision: inspected.revision }
      : undefined
  }
  const writeDraft = async (
    scope: DraftScope,
    ifMatch: string | null,
    draft: StoredPatchDraft,
  ): Promise<ScopedDraftCasWriteResult> => {
    const key = buildScopedDraftStorageKey(scope)
    const out = await runDraftCas(
      casKv,
      key,
      ifMatch,
      JSON.stringify(draft),
      DRAFT_CAS_WRITE_MESSAGES,
    )
    if (!out.ok) {
      return out
    }
    return out.revision === null
      ? { ok: false, reason: 'ambiguous', message: DRAFT_CAS_WRITE_MESSAGES.ambiguous }
      : { ok: true, draft, revision: out.revision }
  }
  return {
    inspect,
    load,
    async save(options, casOptions) {
      return writeDraft(options.scope, casOptions.ifMatch, buildValidatedScopedPatchDraft(options))
    },
    async delete(scope, casOptions) {
      // Move first, so a newer draft the caller has not seen turns this delete into a conflict.
      await inspect(scope)
      const key = buildScopedDraftStorageKey(scope)
      const out = await runDraftCas(casKv, key, casOptions.ifMatch, null, DRAFT_CAS_DELETE_MESSAGES)
      return out.ok ? deleteUnescapedDraft(casKv, scope) : out
    },
    async list() {
      const drafts: ScopedDraftCasEntry[] = []
      const corrupt: ScopedDraftCasCorruptEntry[] = []
      for (const entry of await casKv.list(SCOPED_DRAFT_KEY_PREFIX)) {
        const { key } = entry
        if (!key.startsWith(SCOPED_DRAFT_KEY_PREFIX)) {
          continue
        }
        const inspected = inspectCasDraftEntry(
          entry,
          (scope) =>
            buildScopedDraftStorageKey(scope) === key ||
            buildUnescapedDraftStorageKey(scope) === key,
        )
        if (inspected.status === 'ok') {
          drafts.push({ draft: inspected.draft, revision: inspected.revision })
        } else if (inspected.status === 'corrupt') {
          corrupt.push({ key, revision: inspected.revision, reason: inspected.reason })
        }
      }
      return { drafts, corrupt }
    },
    async preserveAcrossLifecycle(scope, update, casOptions) {
      const existing = await load(scope)
      if (!existing) {
        return undefined
      }
      const { draft, hasBaselineConflict } = buildPreservedLifecycleDraft(existing.draft, update)
      const expected = casOptions?.ifMatch !== undefined ? casOptions.ifMatch : existing.revision
      const write = await writeDraft(scope, expected, draft)
      return write.ok
        ? { ok: true, draft: write.draft, revision: write.revision, hasBaselineConflict }
        : { ok: false, reason: write.reason, message: write.message, draft, hasBaselineConflict }
    },
  }
}

export interface OrchestratorGitBundle {
  readonly schemaVersion: 1
  readonly omwObjectName: string
  readonly name: string
  readonly sourceFingerprint: string
  readonly files: Readonly<Record<string, string>>
}

/**
 * Generates a deterministic, Git-friendly export bundle (zero tokens/credentials) containing
 * lossless Studio metadata, Mermaid flowchart, XState v6 statechart, diff summary, lint report,
 * and dependencies for code review / pull requests.
 */
export function buildOrchestratorGitBundle(
  draft: OrchestrationDocument,
  original: OrchestrationDocument,
  dependencies: readonly UdoDependencyRef[] = [],
): OrchestratorGitBundle {
  const analysis = analyzeOrchestrationGraph(draft, { maxExecutionScenarios: 0 })
  const diffs = diffOrchestrationDocuments(original, draft)
  const lintIssues = lintOrchestrationDocument(draft, dependencies)
  const slug =
    draft.omwObjectName
      .toLowerCase()
      .replaceAll(/[^a-z0-9_-]+/g, '-')
      .replaceAll(/^-+|-+$/g, '') || 'orchestration'
  const manifest = {
    schemaVersion: 1,
    omwObjectName: draft.omwObjectName,
    name: draft.name,
    productCode: draft.productCode,
    lifecycle: draft.lifecycle,
    sourceFingerprint: draft.sourceFingerprint,
    diffCount: diffs.length,
    lintIssueCount: lintIssues.length,
    isAcyclic: analysis.isAcyclic,
    executionPathCount:
      analysis.executionScenarioCount.kind === 'exact'
        ? Number(analysis.executionScenarioCount.total)
        : null,
  }
  return {
    schemaVersion: 1,
    omwObjectName: draft.omwObjectName,
    name: draft.name,
    sourceFingerprint: draft.sourceFingerprint,
    files: {
      [`orchestrations/${slug}/manifest.json`]: JSON.stringify(manifest, null, 2),
      [`orchestrations/${slug}/metadata.json`]: JSON.stringify(
        serializeOrchestrationMetadata(draft),
        null,
        2,
      ),
      [`orchestrations/${slug}/flow.mmd`]: analysis.mermaidFlowchart,
      [`orchestrations/${slug}/statechart.xstate.json`]: JSON.stringify(
        analysis.xstateConfig,
        null,
        2,
      ),
      [`orchestrations/${slug}/dependencies.json`]: JSON.stringify(dependencies, null, 2),
      [`orchestrations/${slug}/review.json`]: JSON.stringify({ diffs, lintIssues }, null, 2),
    },
  }
}
