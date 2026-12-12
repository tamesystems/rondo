import {
  diffOrchestrationDocuments,
  lintOrchestrationDocument,
  parseOrchestrationMetadata,
  serializeOrchestrationMetadata,
  walkOrchestrationSteps,
  type OrchestrationDocument,
  type OrchestrationInputSpec,
  type OrchestrationOutputSpec,
  type OrchestrationStepNode,
  type StepTransformation,
} from './graph-ir.ts'
import { analyzeOrchestrationGraph } from './stately-graph.ts'
import type { UdoDependencyRef } from './udo-catalog.ts'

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

export interface StepDragCandidate {
  readonly id: string
  readonly index: number
  readonly state: OrchestrationDocument
}

function collectRuleBranchesRecursive(
  steps: readonly OrchestrationStepNode[],
  out: { readonly ruleStepId: string; readonly branch: 'true' | 'false'; readonly count: number }[],
): void {
  for (const step of steps) {
    if (step.type === 'Rule') {
      out.push({ ruleStepId: step.id, branch: 'true', count: step.trueActions.length })
      out.push({ ruleStepId: step.id, branch: 'false', count: step.falseActions.length })
    }
    collectRuleBranchesRecursive(step.trueActions, out)
    collectRuleBranchesRecursive(step.falseActions, out)
  }
}

function stepOrderSignature(steps: readonly OrchestrationStepNode[]): string {
  return steps
    .map(
      (s) => `${s.id}[${stepOrderSignature(s.trueActions)}|${stepOrderSignature(s.falseActions)}]`,
    )
    .join(',')
}

/**
 * Generates every valid candidate future `OrchestrationDocument` for D2 Declarative Dragging of
 * `draggedStepId` across root and all non-descendant Rule TRUE/FALSE branches.
 */
export function buildStepDragCandidates(
  doc: OrchestrationDocument,
  draggedStepId: string,
): readonly StepDragCandidate[] {
  const dragged = findStepNodeRecursive(doc.steps, draggedStepId)
  if (!dragged) {
    return []
  }
  const originSig = stepOrderSignature(doc.steps)
  const stripped = removeStepFromDoc(doc, draggedStepId)
  const candidates: StepDragCandidate[] = []
  const seenSigs = new Set<string>()
  let seq = 0

  const addCandidate = (id: string, target: StepBranchTarget, idx: number) => {
    const nextDoc = insertStepAtIndex(stripped, dragged, target, idx)
    const sig = stepOrderSignature(nextDoc.steps)
    if (seenSigs.has(sig)) {
      return
    }
    seenSigs.add(sig)
    candidates.push({ id, index: seq, state: sig === originSig ? doc : nextDoc })
    seq += 1
  }

  for (let i = 0; i <= stripped.steps.length; i += 1) {
    addCandidate(`root:${i}`, { kind: 'root' }, i)
  }

  const branches: { ruleStepId: string; branch: 'true' | 'false'; count: number }[] = []
  collectRuleBranchesRecursive(stripped.steps, branches)
  for (const b of branches) {
    for (let i = 0; i <= b.count; i += 1) {
      addCandidate(
        `${b.ruleStepId}:${b.branch}:${i}`,
        { kind: 'ruleBranch', ruleStepId: b.ruleStepId, branch: b.branch },
        i,
      )
    }
  }

  return candidates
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

function updateStepRecursive(
  steps: readonly OrchestrationStepNode[],
  stepId: string,
  updater: (step: OrchestrationStepNode) => OrchestrationStepNode,
): readonly OrchestrationStepNode[] {
  return steps.map((step) => {
    const next = step.id === stepId ? updater(step) : step
    if (next.trueActions.length === 0 && next.falseActions.length === 0) {
      return next
    }
    return {
      ...next,
      trueActions: updateStepRecursive(next.trueActions, stepId, updater),
      falseActions: updateStepRecursive(next.falseActions, stepId, updater),
    }
  })
}

export function updateStepInDoc(
  doc: OrchestrationDocument,
  stepId: string,
  updater: (step: OrchestrationStepNode) => OrchestrationStepNode,
): OrchestrationDocument {
  return { ...doc, steps: updateStepRecursive(doc.steps, stepId, updater) }
}

export function upsertStepTransformation(
  doc: OrchestrationDocument,
  stepId: string,
  index: number | undefined,
  transformation: StepTransformation,
): OrchestrationDocument {
  return updateStepInDoc(doc, stepId, (step) => {
    if (index === undefined || index < 0 || index >= step.transformations.length) {
      return { ...step, transformations: [...step.transformations, transformation] }
    }
    return {
      ...step,
      transformations: step.transformations.map((t, i) => (i === index ? transformation : t)),
    }
  })
}

export function removeStepTransformation(
  doc: OrchestrationDocument,
  stepId: string,
  index: number,
): OrchestrationDocument {
  return updateStepInDoc(doc, stepId, (step) => ({
    ...step,
    transformations: step.transformations.filter((_, i) => i !== index),
  }))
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

export interface StoredLocalDraft {
  readonly omwObjectName: string
  readonly name: string
  readonly sourceFingerprint: string
  readonly savedAt: string
  readonly serializedMetaData: Record<string, unknown>
}

export interface KeyValueStore {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem(key: string): void
}

const LOCAL_DRAFTS_STORAGE_KEY = 'e1.orchestrator.localDrafts.v1'

function defaultStore(): KeyValueStore | undefined {
  try {
    return typeof globalThis.localStorage !== 'undefined' ? globalThis.localStorage : undefined
  } catch {
    return undefined
  }
}

export function loadLocalOrchestrationDrafts(
  store: KeyValueStore | undefined = defaultStore(),
): Readonly<Record<string, StoredLocalDraft>> {
  if (!store) {
    return {}
  }
  try {
    const raw = store.getItem(LOCAL_DRAFTS_STORAGE_KEY)
    if (!raw) {
      return {}
    }
    const parsed: unknown = JSON.parse(raw)
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return {}
    }
    return parsed as Record<string, StoredLocalDraft>
  } catch {
    return {}
  }
}

export function saveLocalOrchestrationDraft(
  doc: OrchestrationDocument,
  store: KeyValueStore | undefined = defaultStore(),
): StoredLocalDraft {
  const record: StoredLocalDraft = {
    omwObjectName: doc.omwObjectName,
    name: doc.name,
    sourceFingerprint: doc.sourceFingerprint,
    savedAt: new Date().toISOString(),
    serializedMetaData: serializeOrchestrationMetadata(doc),
  }
  if (store) {
    const current = { ...loadLocalOrchestrationDrafts(store), [doc.omwObjectName]: record }
    store.setItem(LOCAL_DRAFTS_STORAGE_KEY, JSON.stringify(current))
  }
  return record
}

export function deleteLocalOrchestrationDraft(
  omwObjectName: string,
  store: KeyValueStore | undefined = defaultStore(),
): void {
  if (!store) {
    return
  }
  const current = { ...loadLocalOrchestrationDrafts(store) }
  delete current[omwObjectName]
  store.setItem(LOCAL_DRAFTS_STORAGE_KEY, JSON.stringify(current))
}

export function hydrateStoredDraft(
  stored: StoredLocalDraft,
  baseline: OrchestrationDocument,
): OrchestrationDocument {
  const parsed = parseOrchestrationMetadata(stored.serializedMetaData, {
    omwObjectName: baseline.omwObjectName,
    name: stored.name,
    productCode: baseline.productCode,
    category: baseline.category,
    lifecycle: baseline.lifecycle,
  })
  return {
    ...parsed,
    sourceFingerprint: baseline.sourceFingerprint,
    rawSnapshot: baseline.rawSnapshot,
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
  const analysis = analyzeOrchestrationGraph(draft)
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
    executionPathCount: analysis.executionScenarios.length,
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

/** Returns the previous (`delta = -1`) or next (`delta = 1`) step ID in visual traversal order. */
export function selectAdjacentStepId(
  doc: OrchestrationDocument,
  currentStepId: string | undefined,
  delta: -1 | 1,
): string | undefined {
  const ordered: string[] = []
  walkOrchestrationSteps(doc.steps, (s) => ordered.push(s.id))
  if (ordered.length === 0) {
    return undefined
  }
  const idx = currentStepId ? ordered.indexOf(currentStepId) : -1
  if (idx < 0) {
    return delta > 0 ? ordered[0] : ordered[ordered.length - 1]
  }
  const nextIdx = Math.max(0, Math.min(ordered.length - 1, idx + delta))
  return ordered[nextIdx]
}
