import type { DurableWriteIntent } from './durable-write-capability.ts'
import type { StackAction, StackSpec, TransactionStepSpec } from './spec.ts'

// Single canonical source of truth for `StackAction` child slots, effect classification,
// intent metadata, form-validation requirements, and recursive tree traversal.
// Adding a new `StackAction['type']` in `spec.ts` becomes a compile-time error here until its
// child slots, effect level, intent metadata, and validation behavior are declared.

export type ActionEffectKind = 'pure' | 'ui' | 'read' | 'host' | 'print' | 'mutation'
export type ActionIntentKind = DurableWriteIntent['kind']
export type TransactionStepKind = TransactionStepSpec['kind']

export interface ActionChildSlot {
  readonly slot: string
  readonly actions: readonly StackAction[]
}

export interface StackActionDescriptor {
  readonly type: StackAction['type']
  readonly childSlots: readonly string[]
  readonly baseEffect: ActionEffectKind
  readonly validatesForm: boolean
  /**
   * Durable write intent kinds this action may compile. Metadata only: it never authorizes a
   * send, bypasses the durable gateway, or replaces runtime validation.
   */
  readonly intentKinds: readonly ActionIntentKind[]
}

const INTENT_ORDER: readonly ActionIntentKind[] = [
  'orchestration',
  'formService',
  'moText',
  'moUpload',
  'ube',
  'print',
  'tag',
]

export const STACK_ACTION_DESCRIPTORS: Readonly<
  Record<StackAction['type'], StackActionDescriptor>
> = {
  setState: {
    type: 'setState',
    childSlots: [],
    baseEffect: 'pure',
    validatesForm: false,
    intentKinds: [],
  },
  collection: {
    type: 'collection',
    childSlots: [],
    baseEffect: 'pure',
    validatesForm: false,
    intentKinds: [],
  },
  scanMatch: {
    type: 'scanMatch',
    childSlots: ['onMatch', 'onNoMatch'],
    baseEffect: 'pure',
    validatesForm: false,
    intentKinds: [],
  },
  if: {
    type: 'if',
    childSlots: ['onTrue', 'onFalse'],
    baseEffect: 'pure',
    validatesForm: false,
    intentKinds: [],
  },
  assert: {
    type: 'assert',
    childSlots: [],
    baseEffect: 'pure',
    validatesForm: false,
    intentKinds: [],
  },
  confirm: {
    type: 'confirm',
    childSlots: ['onConfirm'],
    baseEffect: 'ui',
    validatesForm: false,
    intentKinds: [],
  },
  feedback: {
    type: 'feedback',
    childSlots: [],
    baseEffect: 'ui',
    validatesForm: false,
    intentKinds: [],
  },
  focusField: {
    type: 'focusField',
    childSlots: [],
    baseEffect: 'ui',
    validatesForm: false,
    intentKinds: [],
  },
  freshnessCheck: {
    type: 'freshnessCheck',
    childSlots: [],
    baseEffect: 'read',
    validatesForm: false,
    intentKinds: [],
  },
  resetState: {
    type: 'resetState',
    childSlots: [],
    baseEffect: 'pure',
    validatesForm: false,
    intentKinds: [],
  },
  navigate: {
    type: 'navigate',
    childSlots: [],
    baseEffect: 'ui',
    validatesForm: false,
    intentKinds: [],
  },
  closeDrawer: {
    type: 'closeDrawer',
    childSlots: [],
    baseEffect: 'ui',
    validatesForm: false,
    intentKinds: [],
  },
  callOrchestration: {
    type: 'callOrchestration',
    childSlots: ['onSuccess', 'onFailure'],
    baseEffect: 'read',
    validatesForm: true,
    intentKinds: ['orchestration', 'formService'],
  },
  runScript: {
    type: 'runScript',
    childSlots: [],
    baseEffect: 'read',
    validatesForm: true,
    intentKinds: ['orchestration', 'formService'],
  },
  runTransaction: {
    type: 'runTransaction',
    childSlots: ['onSuccess', 'onFailure'],
    baseEffect: 'mutation',
    validatesForm: true,
    intentKinds: ['orchestration', 'formService', 'moUpload', 'print'],
  },
  writeTag: {
    type: 'writeTag',
    childSlots: [],
    baseEffect: 'mutation',
    validatesForm: true,
    intentKinds: ['tag'],
  },
  printLabel: {
    type: 'printLabel',
    childSlots: [],
    baseEffect: 'print',
    validatesForm: true,
    intentKinds: ['print', 'orchestration', 'formService'],
  },
  runUbe: {
    type: 'runUbe',
    childSlots: [],
    baseEffect: 'mutation',
    validatesForm: true,
    intentKinds: ['ube'],
  },
  openE1App: {
    type: 'openE1App',
    childSlots: [],
    baseEffect: 'host',
    validatesForm: true,
    intentKinds: [],
  },
  openE1Ube: {
    type: 'openE1Ube',
    childSlots: [],
    baseEffect: 'host',
    validatesForm: false,
    intentKinds: [],
  },
  openFastPath: {
    type: 'openFastPath',
    childSlots: [],
    baseEffect: 'host',
    validatesForm: false,
    intentKinds: [],
  },
  openMessageCenter: {
    type: 'openMessageCenter',
    childSlots: [],
    baseEffect: 'host',
    validatesForm: false,
    intentKinds: [],
  },
  sendE1Email: {
    type: 'sendE1Email',
    childSlots: [],
    baseEffect: 'host',
    validatesForm: false,
    intentKinds: [],
  },
  sendE1MeetingInvite: {
    type: 'sendE1MeetingInvite',
    childSlots: [],
    baseEffect: 'host',
    validatesForm: false,
    intentKinds: [],
  },
}

interface TransactionStepReferenceMetadata {
  readonly binding: 'none' | 'orchestration' | 'read-only'
  readonly inputMaps: readonly string[]
  readonly stateReadPaths: readonly string[]
  readonly stateWritePaths: readonly string[]
}

export interface TransactionStepDescriptor {
  readonly kind: TransactionStepKind
  readonly intentKinds: readonly ActionIntentKind[]
  readonly validation: string
  readonly handling: string
  readonly editing: 'orchestration' | 'read-only' | 'forEach' | 'printLabel' | 'freshness'
  readonly references: TransactionStepReferenceMetadata
}

// Separate exhaustive metadata for transaction steps so a new `TransactionStepSpec['kind']`
// fails compilation until validation, runtime handling, Studio editing, and references agree.
export const STACK_TRANSACTION_STEP_DESCRIPTORS: Readonly<
  Record<TransactionStepKind, TransactionStepDescriptor>
> = {
  orchestration: {
    kind: 'orchestration',
    intentKinds: ['orchestration', 'formService'],
    validation: 'orchestration-step',
    handling: 'executeOrchestrationStep',
    editing: 'orchestration',
    references: {
      binding: 'orchestration',
      inputMaps: ['inputs', 'repeatingInputs'],
      stateReadPaths: ['repeatingRowsPath'],
      stateWritePaths: ['targetStateKey'],
    },
  },
  mediaUpload: {
    kind: 'mediaUpload',
    intentKinds: ['moUpload'],
    validation: 'media-upload-step',
    handling: 'executeMediaUploadStep',
    editing: 'read-only',
    references: {
      binding: 'none',
      inputMaps: [],
      stateReadPaths: ['filesStateKey'],
      stateWritePaths: [],
    },
  },
  forEach: {
    kind: 'forEach',
    intentKinds: ['orchestration', 'formService'],
    validation: 'forEach-step',
    handling: 'executeForEachStep',
    editing: 'forEach',
    references: {
      binding: 'orchestration',
      inputMaps: ['inputs', 'repeatingInputs'],
      stateReadPaths: ['rowsPath', 'childRowsPath'],
      stateWritePaths: [],
    },
  },
  printLabel: {
    kind: 'printLabel',
    intentKinds: ['print'],
    validation: 'print-label-step',
    handling: 'executePrintLabelStep',
    editing: 'printLabel',
    references: {
      binding: 'none',
      inputMaps: [],
      stateReadPaths: [],
      stateWritePaths: [],
    },
  },
  freshness: {
    kind: 'freshness',
    intentKinds: [],
    validation: 'freshness-step',
    handling: 'executeFreshnessStep',
    editing: 'freshness',
    references: {
      binding: 'read-only',
      inputMaps: ['inputs'],
      stateReadPaths: ['stagedRowsPath'],
      stateWritePaths: [],
    },
  },
}

/** Returns all nested child action lists owned by `action` in deterministic slot order. */
export function getActionChildLists(action: StackAction): readonly ActionChildSlot[] {
  const slots = STACK_ACTION_DESCRIPTORS[action.type].childSlots
  if (slots.length === 0) {
    return []
  }
  const record = action as unknown as Record<string, unknown>
  const out: ActionChildSlot[] = []
  for (const slot of slots) {
    const raw = record[slot]
    if (Array.isArray(raw) && raw.length > 0) {
      out.push({ slot, actions: raw as readonly StackAction[] })
    }
  }
  return out
}

/** Returns a shallow clone of `action` with each declared child action slot mapped by `mapper`. */
export function mapActionChildLists(
  action: StackAction,
  mapper: (actions: readonly StackAction[], slot: string) => readonly StackAction[],
): StackAction {
  const slots = STACK_ACTION_DESCRIPTORS[action.type].childSlots
  if (slots.length === 0) {
    return action
  }
  const record = action as unknown as Record<string, unknown>
  let changed = false
  const updates: Record<string, readonly StackAction[] | undefined> = {}
  for (const slot of slots) {
    const raw = record[slot]
    if (Array.isArray(raw)) {
      const prev = raw as readonly StackAction[]
      const next = mapper(prev, slot)
      if (next !== prev) {
        changed = true
        updates[slot] = next.length > 0 ? next : undefined
      }
    }
  }
  return changed ? ({ ...action, ...updates } as StackAction) : action
}

/**
 * Walks an action list and all nested child action slots in deterministic pre-order.
 * Return `false` from `visitor` to skip descending into that action's child slots.
 */
export function walkActionTree(
  actions: readonly StackAction[] | undefined,
  visitor: (action: StackAction) => boolean | void,
): void {
  if (actions === undefined) {
    return
  }
  for (const action of actions) {
    if (visitor(action) === false) {
      continue
    }
    for (const child of getActionChildLists(action)) {
      walkActionTree(child.actions, visitor)
    }
  }
}

const EFFECT_SEVERITY: Readonly<Record<ActionEffectKind, number>> = {
  pure: 0,
  ui: 1,
  read: 2,
  host: 3,
  print: 4,
  mutation: 5,
}

function orderedIntentKinds(kinds: Iterable<ActionIntentKind>): ActionIntentKind[] {
  const present = new Set(kinds)
  return INTENT_ORDER.filter((kind) => present.has(kind))
}

function resolveBindingIntentKinds(
  spec: StackSpec,
  bindingKey: string | undefined,
): ActionIntentKind[] {
  const key = bindingKey?.trim() ?? ''
  const binding = spec.orchestrations[key]
  if (binding === undefined || binding.mode === 'query') {
    return []
  }
  return binding.formService !== undefined ? ['formService'] : ['orchestration']
}

/** Resolves the intent kinds a single transaction step may compile from the declared spec. */
export function resolveTransactionStepIntentKinds(
  spec: StackSpec,
  step: TransactionStepSpec,
): readonly ActionIntentKind[] {
  switch (step.kind) {
    case 'orchestration':
    case 'forEach':
      return resolveBindingIntentKinds(spec, step.binding)
    case 'mediaUpload':
      return ['moUpload']
    case 'printLabel':
      return ['print']
    case 'freshness':
      return []
  }
}

/** Returns the orchestration binding key a transaction step references, if any. */
export function transactionStepBindingKey(step: TransactionStepSpec): string | undefined {
  switch (step.kind) {
    case 'orchestration':
    case 'forEach':
    case 'freshness':
      return step.binding
    case 'mediaUpload':
    case 'printLabel':
      return undefined
  }
}

function resolveTransactionActionIntentKinds(
  spec: StackSpec,
  action: Extract<StackAction, { type: 'runTransaction' }>,
): ActionIntentKind[] {
  const tx = spec.transactions?.[action.transactionId]
  if (tx === undefined) {
    return []
  }
  const out = new Set<ActionIntentKind>()
  for (const step of tx.steps) {
    for (const kind of resolveTransactionStepIntentKinds(spec, step)) {
      out.add(kind)
    }
  }
  return orderedIntentKinds(out)
}

function resolveScriptIntentKinds(
  spec: StackSpec,
  action: Extract<StackAction, { type: 'runScript' }>,
): ActionIntentKind[] {
  return spec.scripts?.[action.scriptId]?.mutates === true ? ['orchestration', 'formService'] : []
}

function resolveWriteTagIntentKinds(
  spec: StackSpec,
  action: Extract<StackAction, { type: 'writeTag' }>,
): ActionIntentKind[] {
  return spec.tags?.[action.tag]?.mode === 'write' ? ['tag'] : []
}

function resolvePrintLabelIntentKinds(
  spec: StackSpec,
  action: Extract<StackAction, { type: 'printLabel' }>,
): ActionIntentKind[] {
  return action.format === 'jdeReport' ? resolveBindingIntentKinds(spec, action.binding) : ['print']
}

function resolveOwnActionIntentKinds(spec: StackSpec, action: StackAction): ActionIntentKind[] {
  if (action.type === 'callOrchestration') {
    return resolveBindingIntentKinds(spec, action.binding)
  }
  if (action.type === 'runScript') {
    return resolveScriptIntentKinds(spec, action)
  }
  if (action.type === 'runTransaction') {
    return resolveTransactionActionIntentKinds(spec, action)
  }
  if (action.type === 'writeTag') {
    return resolveWriteTagIntentKinds(spec, action)
  }
  if (action.type === 'printLabel') {
    return resolvePrintLabelIntentKinds(spec, action)
  }
  return [...STACK_ACTION_DESCRIPTORS[action.type].intentKinds]
}

/** Resolves all durable write intent kinds an action tree may compile, including nested children. */
export function resolveActionIntentKinds(
  spec: StackSpec,
  action: StackAction,
): readonly ActionIntentKind[] {
  const out = new Set<ActionIntentKind>(resolveOwnActionIntentKinds(spec, action))
  for (const child of getActionChildLists(action)) {
    for (const nested of child.actions) {
      for (const kind of resolveActionIntentKinds(spec, nested)) {
        out.add(kind)
      }
    }
  }
  return orderedIntentKinds(out)
}

function resolveBindingEffect(spec: StackSpec, bindingKey: string | undefined): ActionEffectKind {
  return spec.orchestrations[bindingKey?.trim() ?? '']?.mode === 'query' ? 'read' : 'mutation'
}

function resolveOwnActionEffect(spec: StackSpec, action: StackAction): ActionEffectKind {
  if (action.type === 'callOrchestration') {
    return resolveBindingEffect(spec, action.binding)
  }
  if (action.type === 'runScript') {
    return spec.scripts?.[action.scriptId]?.mutates === true ? 'mutation' : 'read'
  }
  if (action.type === 'printLabel') {
    return action.format === 'zpl' ? 'print' : resolveBindingEffect(spec, action.binding)
  }
  return STACK_ACTION_DESCRIPTORS[action.type].baseEffect
}

/** Classifies an action's worst effect across itself and all nested child action lists. */
export function classifyActionEffect(spec: StackSpec, action: StackAction): ActionEffectKind {
  let worst = resolveOwnActionEffect(spec, action)
  for (const child of getActionChildLists(action)) {
    for (const nested of child.actions) {
      const nestedEffect = classifyActionEffect(spec, nested)
      if (EFFECT_SEVERITY[nestedEffect] > EFFECT_SEVERITY[worst]) {
        worst = nestedEffect
      }
    }
  }
  return worst
}

function isReadOnlyOwnEffect(effect: ActionEffectKind): boolean {
  return effect === 'pure' || effect === 'ui' || effect === 'read'
}

/**
 * Projects `actions` to a safe read-only subset for `onEnter` auto-refresh and `onChange` cascades.
 * Keeps read-only parent queries while recursively pruning unsafe mutating or host descendants.
 */
export function projectReadOnlyActions(
  spec: StackSpec,
  actions: readonly StackAction[],
): StackAction[] {
  const out: StackAction[] = []
  for (const action of actions) {
    const own = resolveOwnActionEffect(spec, action)
    if (!isReadOnlyOwnEffect(own)) {
      continue
    }
    out.push(mapActionChildLists(action, (nested) => projectReadOnlyActions(spec, nested)))
  }
  return out
}

/** Returns true if any action in `actions` (including nested child actions) requires form validation. */
export function actionTreeRequiresFormValidation(actions: readonly StackAction[]): boolean {
  let required = false
  walkActionTree(actions, (action) => {
    if (STACK_ACTION_DESCRIPTORS[action.type].validatesForm) {
      required = true
      return false
    }
    return undefined
  })
  return required
}
