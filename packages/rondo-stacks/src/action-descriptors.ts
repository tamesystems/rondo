import type { StackAction, StackSpec } from './spec.ts'

// Single canonical source of truth for `StackAction` child slots, effect classification,
// form-validation requirements, and recursive tree traversal/mapping.
// Adding a new `StackAction['type']` in `spec.ts` becomes a compile-time error here until its
// child slots, effect level, and validation behavior are declared.

export type ActionEffectKind = 'pure' | 'ui' | 'read' | 'mutation' | 'host'

export interface ActionChildSlot {
  readonly slot: string
  readonly actions: readonly StackAction[]
}

export interface StackActionDescriptor {
  readonly type: StackAction['type']
  readonly childSlots: readonly string[]
  readonly baseEffect: ActionEffectKind
  readonly validatesForm: boolean
}

export const STACK_ACTION_DESCRIPTORS: Readonly<
  Record<StackAction['type'], StackActionDescriptor>
> = {
  setState: { type: 'setState', childSlots: [], baseEffect: 'pure', validatesForm: false },
  collection: { type: 'collection', childSlots: [], baseEffect: 'pure', validatesForm: false },
  scanMatch: {
    type: 'scanMatch',
    childSlots: ['onMatch', 'onNoMatch'],
    baseEffect: 'pure',
    validatesForm: false,
  },
  if: { type: 'if', childSlots: ['onTrue', 'onFalse'], baseEffect: 'pure', validatesForm: false },
  assert: { type: 'assert', childSlots: [], baseEffect: 'pure', validatesForm: false },
  confirm: { type: 'confirm', childSlots: ['onConfirm'], baseEffect: 'ui', validatesForm: false },
  feedback: { type: 'feedback', childSlots: [], baseEffect: 'ui', validatesForm: false },
  focusField: { type: 'focusField', childSlots: [], baseEffect: 'ui', validatesForm: false },
  freshnessCheck: {
    type: 'freshnessCheck',
    childSlots: [],
    baseEffect: 'read',
    validatesForm: false,
  },
  resetState: { type: 'resetState', childSlots: [], baseEffect: 'pure', validatesForm: false },
  navigate: { type: 'navigate', childSlots: [], baseEffect: 'ui', validatesForm: false },
  closeDrawer: { type: 'closeDrawer', childSlots: [], baseEffect: 'ui', validatesForm: false },
  callOrchestration: {
    type: 'callOrchestration',
    childSlots: ['onSuccess', 'onFailure'],
    baseEffect: 'read',
    validatesForm: true,
  },
  runScript: { type: 'runScript', childSlots: [], baseEffect: 'read', validatesForm: true },
  runTransaction: {
    type: 'runTransaction',
    childSlots: ['onSuccess'],
    baseEffect: 'mutation',
    validatesForm: true,
  },
  writeTag: { type: 'writeTag', childSlots: [], baseEffect: 'mutation', validatesForm: true },
  printLabel: { type: 'printLabel', childSlots: [], baseEffect: 'host', validatesForm: true },
  runUbe: { type: 'runUbe', childSlots: [], baseEffect: 'mutation', validatesForm: true },
  openE1App: { type: 'openE1App', childSlots: [], baseEffect: 'host', validatesForm: true },
  openE1Ube: { type: 'openE1Ube', childSlots: [], baseEffect: 'host', validatesForm: false },
  openFastPath: { type: 'openFastPath', childSlots: [], baseEffect: 'host', validatesForm: false },
  openMessageCenter: {
    type: 'openMessageCenter',
    childSlots: [],
    baseEffect: 'host',
    validatesForm: false,
  },
  sendE1Email: { type: 'sendE1Email', childSlots: [], baseEffect: 'host', validatesForm: false },
  sendE1MeetingInvite: {
    type: 'sendE1MeetingInvite',
    childSlots: [],
    baseEffect: 'host',
    validatesForm: false,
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
  mutation: 4,
}

function resolveOwnActionEffect(spec: StackSpec, action: StackAction): ActionEffectKind {
  if (action.type === 'callOrchestration') {
    const mode = spec.orchestrations[action.binding]?.mode
    return mode === 'query' ? 'read' : 'mutation'
  }
  if (action.type === 'runScript') {
    return spec.scripts?.[action.scriptId]?.mutates === true ? 'mutation' : 'read'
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
