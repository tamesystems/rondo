import { assert } from '@tamesystems/rondo-host'

import {
  extractStepFootprint,
  type JdeObjectTouchpoint,
  type ResolvedComponentLookup,
} from './explorer.ts'
import type { OrchestrationDocument, OrchestrationStepNode } from './graph-ir.ts'
import type { StackOrchestrationUsage } from './impact.ts'
import type { StepKey } from './step-index.ts'
import type { UdoDependencyRef } from './udo-catalog.ts'

// Pure answer to "What breaks if I change this step?": the later steps, JD Edwards objects and
// callers that a change reaches, and every place where the trail cannot be followed.

/** `unsure` means the step reads a value whose source the document does not name. */
export type ImpactState = 'changed' | 'affected' | 'unsure' | 'calm'

export interface ImpactStepNode {
  readonly key: StepKey
  readonly step: OrchestrationStepNode
  readonly depth: number
  readonly arm: 'true' | 'false' | null
  readonly state: ImpactState
}

export interface ImpactObjectNode extends JdeObjectTouchpoint {
  readonly stepKeys: readonly StepKey[]
  readonly state: 'affected' | 'unsure' | 'calm'
}

export interface ImpactTrailStop {
  readonly stepKey: StepKey
  readonly label: string
}

export interface ImpactCaller {
  readonly id: string
  readonly kind: string
  readonly name: string
}

export interface ImpactMap {
  readonly name: string
  /** `null` maps everything the orchestration touches, with no change traced. */
  readonly focus: ImpactStepNode | null
  readonly steps: readonly ImpactStepNode[]
  readonly objects: readonly ImpactObjectNode[]
  readonly trailStops: readonly ImpactTrailStop[]
  readonly callers: readonly ImpactCaller[]
}

export interface ImpactMapOptions {
  readonly doc: OrchestrationDocument
  readonly dependencies: readonly UdoDependencyRef[]
  readonly usages: readonly StackOrchestrationUsage[]
  readonly stepKeyOf: (step: OrchestrationStepNode) => StepKey | undefined
  readonly focusKey?: StepKey | undefined
  /** Metadata of called components, keyed by object name or component name. */
  readonly resolvedComponents?: ResolvedComponentLookup | undefined
}

interface FlatStep {
  readonly key: StepKey
  readonly step: OrchestrationStepNode
  readonly parent: StepKey | null
  readonly depth: number
  readonly arm: 'true' | 'false' | null
  readonly footprint: readonly JdeObjectTouchpoint[]
}

function flattenSteps(options: ImpactMapOptions): readonly FlatStep[] {
  const out: FlatStep[] = []
  const visit = (
    steps: readonly OrchestrationStepNode[],
    parent: StepKey | null,
    arm: FlatStep['arm'],
    depth: number,
  ): void => {
    for (const step of steps) {
      const key = options.stepKeyOf(step)
      assert(key !== undefined, `Step ${step.id} has no StepKey`)
      const footprint = extractStepFootprint(step, options.dependencies, options.resolvedComponents)
      out.push({ key, step, parent, depth, arm, footprint })
      visit(step.trueActions, key, 'true', depth + 1)
      visit(step.falseActions, key, 'false', depth + 1)
    }
  }
  visit(options.doc.steps, null, null, 0)
  return out
}

function readRoots(step: OrchestrationStepNode): readonly string[] {
  const sources = step.transformations.map((t) => t.source)
  return [...sources, step.iterateOver ?? '']
    .map((source) => source.split('.')[0]?.trim() ?? '')
    .filter((root) => root !== '')
}

function isNamedBy(step: OrchestrationStepNode, root: string): boolean {
  return root === step.id || root === step.name || root === step.udoName
}

function writesTo(touchpoint: JdeObjectTouchpoint): boolean {
  return touchpoint.access !== 'read'
}

interface StepReach {
  readonly all: readonly FlatStep[]
  readonly inputNames: ReadonlySet<string>
  readonly states: ReadonlyMap<StepKey, ImpactState>
  readonly changedTables: ReadonlyMap<string, 'affected' | 'unsure'>
}

function strongest(states: readonly (ImpactState | undefined)[]): ImpactState {
  if (states.some((state) => state === 'changed' || state === 'affected')) {
    return 'affected'
  }
  return states.includes('unsure') ? 'unsure' : 'calm'
}

/** A later step is reached through its rule, a value it reads, or a table an earlier step wrote. */
function stateOfLaterStep(entry: FlatStep, reach: StepReach): ImpactState {
  const found: (ImpactState | undefined)[] = []
  if (entry.parent !== null) {
    found.push(reach.states.get(entry.parent))
  }
  for (const root of readRoots(entry.step)) {
    const sources = reach.all.filter((candidate) => isNamedBy(candidate.step, root))
    if (sources.length > 0) {
      found.push(...sources.map((source) => reach.states.get(source.key)))
    } else if (!reach.inputNames.has(root)) {
      found.push('unsure')
    }
  }
  for (const touchpoint of entry.footprint) {
    if (touchpoint.kind === 'table') {
      found.push(reach.changedTables.get(touchpoint.objectId))
    }
  }
  return strongest(found)
}

function resolveStepStates(
  all: readonly FlatStep[],
  focus: FlatStep | undefined,
  inputNames: ReadonlySet<string>,
): ReadonlyMap<StepKey, ImpactState> {
  const states = new Map<StepKey, ImpactState>()
  const changedTables = new Map<string, 'affected' | 'unsure'>()
  // With no step chosen nothing changes, so no step comes after the change.
  const focusIndex = focus === undefined ? all.length : all.indexOf(focus)
  for (const [index, entry] of all.entries()) {
    let state: ImpactState = 'calm'
    if (index === focusIndex) {
      state = 'changed'
    } else if (index > focusIndex) {
      state = stateOfLaterStep(entry, { all, inputNames, states, changedTables })
    }
    states.set(entry.key, state)
    if (state === 'calm') {
      continue
    }
    for (const touchpoint of entry.footprint) {
      if (touchpoint.kind !== 'table' || !writesTo(touchpoint)) {
        continue
      }
      if (state !== 'unsure') {
        changedTables.set(touchpoint.objectId, 'affected')
      } else if (!changedTables.has(touchpoint.objectId)) {
        changedTables.set(touchpoint.objectId, 'unsure')
      }
    }
  }
  return states
}

type Merged = Pick<JdeObjectTouchpoint, 'access' | 'evidence'>

/** The strongest claim any step makes: write over external over read, observed over inferred. */
function mergeClaims(before: Merged | undefined, next: Merged): Merged {
  const claims = before === undefined ? [next] : [before, next]
  const access = (['write', 'external'] as const).find((a) => claims.some((c) => c.access === a))
  const isObserved = claims.some((claim) => claim.evidence === 'observed')
  return { access: access ?? 'read', evidence: isObserved ? 'observed' : 'inferred' }
}

function collectObjects(
  all: readonly FlatStep[],
  states: ReadonlyMap<StepKey, ImpactState>,
): readonly ImpactObjectNode[] {
  const byId = new Map<string, ImpactObjectNode>()
  for (const entry of all) {
    const stepState = strongest([states.get(entry.key)])
    for (const touchpoint of entry.footprint) {
      const id = `${touchpoint.kind}:${touchpoint.objectId}`
      const before = byId.get(id)
      const ownState = writesTo(touchpoint) ? stepState : 'calm'
      const state = strongest([before?.state, ownState])
      assert(state !== 'changed', 'A JD Edwards object is never the changed step')
      byId.set(id, {
        ...touchpoint,
        ...mergeClaims(before, touchpoint),
        sources: [...new Set([...(before?.sources ?? []), ...touchpoint.sources])],
        stepKeys: [...(before?.stepKeys ?? []), entry.key],
        state,
      })
    }
  }
  return [...byId.values()]
}

type TrailStopNamer = (entry: FlatStep) => string | undefined

function objectName(entry: FlatStep, kind: JdeObjectTouchpoint['kind'], fallback: string): string {
  return entry.footprint.find((touchpoint) => touchpoint.kind === kind)?.objectId ?? fallback
}

/** Metadata that names a business function moves the unseen code from the step to that function. */
function observedFunctions({ footprint }: FlatStep): string {
  return footprint
    .filter((touchpoint) => touchpoint.kind === 'bsfn' && touchpoint.evidence === 'observed')
    .map((touchpoint) => touchpoint.objectId)
    .join(', ')
}

const codeInside: TrailStopNamer = (entry) =>
  `Code inside ${observedFunctions(entry) || (entry.step.udoName ?? entry.step.name)}`

const nothingNamed: TrailStopNamer = (entry) => {
  if (observedFunctions(entry) !== '') {
    return codeInside(entry)
  }
  return entry.footprint.every((touchpoint) => touchpoint.kind === 'bsfn')
    ? 'No table or form named'
    : undefined
}

/** What each step kind runs that its Orchestration document cannot show. */
const TRAIL_STOPS: Partial<Record<OrchestrationStepNode['type'], TrailStopNamer>> = {
  FormRequest: (entry) => `${objectName(entry, 'application', 'Form')} business functions`,
  Report: (entry) => `${objectName(entry, 'report', 'Report')} batch logic`,
  Connector: () => 'The system it calls',
  Orchestration: ({ step }) => `Steps inside ${step.udoName ?? step.name}`,
  Custom: codeInside,
  LogicExtension: codeInside,
  DataRequest: nothingNamed,
  ServiceRequest: nothingNamed,
  Unknown: () => 'Unrecognized step',
}

function collectTrailStops(all: readonly FlatStep[]): readonly ImpactTrailStop[] {
  const out: ImpactTrailStop[] = []
  for (const entry of all) {
    const label = TRAIL_STOPS[entry.step.type]?.(entry)
    if (label !== undefined) {
      out.push({ stepKey: entry.key, label })
    }
  }
  return out
}

export function stackKind(targets: StackOrchestrationUsage['targets']): string {
  const kinds = targets.map((target) => {
    if (target === 'ignition') {
      return 'Ignition HMI'
    }
    return target === 'e1' ? 'EnterpriseOne page' : 'Scanner app'
  })
  return [...new Set(kinds)].join(' · ')
}

function callerKind(udoType: UdoDependencyRef['udoType']): string {
  if (udoType === 'SCHEDULE') {
    return 'Schedule'
  }
  if (udoType === 'ORCH') {
    return 'Orchestration'
  }
  return udoType === 'NTF' ? 'Notification' : 'Component'
}

function collectCallers(options: ImpactMapOptions): readonly ImpactCaller[] {
  const callers = new Map<string, ImpactCaller>()
  for (const usage of options.usages) {
    const id = `stack:${usage.stackId}`
    callers.set(id, { id, kind: stackKind(usage.targets), name: usage.stackTitle })
  }
  for (const dep of options.dependencies) {
    if (dep.direction === 'usedBy') {
      const id = `udo:${dep.omwObjectName}`
      callers.set(id, { id, kind: callerKind(dep.udoType), name: dep.name })
    }
  }
  return [...callers.values()]
}

/** Maps what a change to the step at `focusKey` reaches. Returns `undefined` when there are no steps. */
export function buildImpactMap(options: ImpactMapOptions): ImpactMap | undefined {
  const all = flattenSteps(options)
  if (all.length === 0) {
    return undefined
  }
  const focus = all.find((entry) => entry.key === options.focusKey)
  const inputNames = new Set(options.doc.inputs.map((input) => input.name))
  const states = resolveStepStates(all, focus, inputNames)
  const steps = all.map(({ key, step, depth, arm }): ImpactStepNode => {
    const state = states.get(key)
    assert(state !== undefined, `Step ${step.id} has no impact state`)
    return { key, step, depth, arm, state }
  })
  return {
    name: options.doc.name,
    focus: steps.find((node) => node.key === focus?.key) ?? null,
    steps,
    objects: collectObjects(all, states),
    trailStops: collectTrailStops(all),
    callers: collectCallers(options),
  }
}
