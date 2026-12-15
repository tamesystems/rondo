import type { StackBlock } from './spec.ts'
import { LEAF_DEFS, LEAF_KINDS, isLeafKind, type BespokeKind } from './leaves/index.ts'

// Single canonical source of truth for StackBlock container child slots, structural tree
// traversal/mapping primitives, and schema/prompt metadata. Any new StackBlock kind added to
// `spec.ts` becomes an immediate TypeScript compile error here until its child slots and
// descriptor metadata are declared.

export interface BlockChildSlot {
  readonly slot: string
  readonly blocks: readonly StackBlock[]
}

export interface StackBlockDescriptor {
  readonly kind: StackBlock['kind']
  readonly childSlots: readonly string[]
  readonly promptSpec: string
  /**
   * Optional custom child-slot accessor for containers whose child arrays are not direct
   * top-level array properties (for example nested `tabs[].blocks` panes).
   */
  readonly getChildLists?: (block: StackBlock) => readonly BlockChildSlot[]
  readonly mapChildLists?: (
    block: StackBlock,
    mapper: (blocks: readonly StackBlock[], slot: string) => readonly StackBlock[],
  ) => StackBlock
}

export const STACK_BLOCK_DESCRIPTORS: Readonly<Record<BespokeKind, StackBlockDescriptor>> = {
  section: {
    kind: 'section',
    childSlots: ['blocks'],
    promptSpec: 'section: { kind, id, title, description?, step?, blocks, visible? }',
  },
  split: {
    kind: 'split',
    childSlots: ['left', 'right'],
    promptSpec:
      'split: { kind, id, ratio?: "equal"|"wideLeft"|"wideRight", left: StackBlock[], right: StackBlock[], visible? }',
  },
  tabs: {
    kind: 'tabs',
    childSlots: [],
    promptSpec:
      'tabs: { kind, id, stateKey?, tabs: [{ key, label, countExpr?, blocks: StackBlock[] }], visible? }',
    getChildLists: (block) =>
      block.kind === 'tabs'
        ? block.tabs.map((pane) => ({ slot: pane.key, blocks: pane.blocks }))
        : [],
    mapChildLists: (block, mapper) => {
      if (block.kind !== 'tabs') {
        return block
      }
      let changed = false
      const nextTabs = block.tabs.map((pane) => {
        const nextBlocks = mapper(pane.blocks, pane.key)
        if (nextBlocks !== pane.blocks) {
          changed = true
          return { ...pane, blocks: nextBlocks }
        }
        return pane
      })
      return changed ? { ...block, tabs: nextTabs } : block
    },
  },
  form: {
    kind: 'form',
    childSlots: [],
    promptSpec:
      'form: { kind, id, columns?: 1|2, fields: [{ id, kind: text|textarea|number|quantity|scan|select|lookup|date|switch|signature|location|rfidBatch|scaleWeight, label, stateKey, placeholder?, hint?, unit?, unitKey?, udc?: { sy, rt }, accumulateSuffix?, clearOnScan?, scanRules?: [{ id, label, tone?, prefix?, stripPrefix?, pattern?, targetStateKey?, onMatch? }], onScan?: StackAction[], options?, optionsSource?: { rowsPath, valueKey, labelKey? }, lookupBinding?, lookupQueryInput?, lookupValueKey?, lookupLabelKey?, required?, maxLength?, min?, max?, step?, rows?, visible?, disabled?, onChange?: StackAction[] }], validations?: [{ id, fieldKey?, when: PredicateExpr, message: BindingExpr }], actions }',
  },
  facts: {
    kind: 'facts',
    childSlots: [],
    promptSpec:
      'facts: { kind, id, title?, items: [{ label, value, format?: text|currency|number|percent|date }] }',
  },
  metrics: {
    kind: 'metrics',
    childSlots: [],
    promptSpec:
      'metrics: { kind, id, title?, items: [{ id, label, rowsPath, aggregate: count|sum|avg|min|max, fieldKey?, format?, where?, onClick?, watchlistId?, widgetId? }] }',
  },
  chart: {
    kind: 'chart',
    childSlots: [],
    promptSpec:
      'chart: { kind, id, title, chartType?: "horizontalBar"|"bar"|"donut", rowsPath, labelKey, valueKey?, aggregate?: "sum"|"count"|"avg", format?, maxBars?, filterStateKey?, emptyMessage?, visible? }',
  },
  attachments: {
    kind: 'attachments',
    childSlots: [],
    promptSpec:
      'attachments: { kind, id, title, binding, inputs, mediaObject?: { structure, keyInputs }, preview?: "none"|"inline"|"split", autoLoad?: boolean, textKey?, itemsPath?, nameKey?, urlKey?, addBinding?, addNoteInput?, uploadBinding?, emptyMessage?, visible? }',
  },
  decisionBar: {
    kind: 'decisionBar',
    childSlots: [],
    promptSpec:
      'decisionBar: { kind, id, policyId, title?, submittedAtExpr?, showSla?: boolean, visible? }',
  },
  table: {
    kind: 'table',
    childSlots: [],
    promptSpec:
      'table: { kind, id, title, rowsPath, columns: [{ key, label, format?, toneMap?, template?, formula?: { op: add|sub|mul|div, leftKey, rightKey }, editable?, editType?: text|number|select, editOptions? }], mobileCardTemplate?: { titleKey, subtitleKey?, badgeKey?, metricKey?, detailKeys? }, rowRules?: [{ id, when, tone, badgeLabel? }], filterField?, searchable?, sortable?, exportable?, pageSize?, selectStateKey?, rowActionLabel?, rowActionDisabled?, rowActions?, rowButtons?: ActionButtonSpec[], bulkAction?: { label, binding, inputs, confirm?, onSuccess? }, allowAddRow?, allowDeleteRow?, newRowTemplate? }',
  },
  fileUpload: {
    kind: 'fileUpload',
    childSlots: [],
    promptSpec:
      'fileUpload: { kind, id, title, description?, targetStateKey, requiredColumns?, maxRows?, visible? }',
  },
  actions: {
    kind: 'actions',
    childSlots: [],
    promptSpec:
      'actions: { kind, id, layout?: "buttons"|"tiles", buttons: [{ id, label, description?, badge?, hotkey?, variant?: primary|secondary|ghost|danger, visible?, disabled?, actions }] }',
  },
  rawResponse: {
    kind: 'rawResponse',
    childSlots: [],
    promptSpec: 'rawResponse: { kind, id, label, valuePath, visible? }',
  },
}

/** Exhaustive list of every supported `StackBlock['kind']` derived from leaf and bespoke registries. */
export const STACK_BLOCK_KINDS: readonly StackBlock['kind'][] = [
  ...LEAF_KINDS,
  ...(Object.keys(STACK_BLOCK_DESCRIPTORS) as BespokeKind[]),
]

function blockChildSlots(kind: StackBlock['kind']): readonly string[] {
  return isLeafKind(kind) ? [] : STACK_BLOCK_DESCRIPTORS[kind].childSlots
}

/** Prompt metadata for any block kind, from its single leaf or bespoke definition. */
export function getBlockPromptSpec(kind: StackBlock['kind']): string {
  return isLeafKind(kind) ? LEAF_DEFS[kind].promptSpec : STACK_BLOCK_DESCRIPTORS[kind].promptSpec
}

/** Exhaustive map from each `StackBlock['kind']` to its nested child block slot property names. */
export const BLOCK_CHILD_SLOTS: Readonly<Record<StackBlock['kind'], readonly string[]>> =
  Object.fromEntries(STACK_BLOCK_KINDS.map((kind) => [kind, blockChildSlots(kind)])) as Readonly<
    Record<StackBlock['kind'], readonly string[]>
  >

/** Returns all nested child block lists owned by a container block, preserving deterministic slot order. */
export function getBlockChildLists(block: StackBlock): readonly BlockChildSlot[] {
  if (isLeafKind(block.kind)) {
    return []
  }
  const desc = STACK_BLOCK_DESCRIPTORS[block.kind]
  if (desc.getChildLists !== undefined) {
    return desc.getChildLists(block)
  }
  const slots = desc.childSlots
  if (slots.length === 0) {
    return []
  }
  const record = block as unknown as Record<string, unknown>
  const out: BlockChildSlot[] = []
  for (const slot of slots) {
    const raw = record[slot]
    if (Array.isArray(raw)) {
      out.push({ slot, blocks: raw as readonly StackBlock[] })
    }
  }
  return out
}

/** Returns a shallow clone of `block` with each declared child block slot transformed by `mapper`. */
export function mapBlockChildLists(
  block: StackBlock,
  mapper: (blocks: readonly StackBlock[], slot: string) => readonly StackBlock[],
): StackBlock {
  if (isLeafKind(block.kind)) {
    return block
  }
  const desc = STACK_BLOCK_DESCRIPTORS[block.kind]
  if (desc.mapChildLists !== undefined) {
    return desc.mapChildLists(block, mapper)
  }
  const slots = desc.childSlots
  if (slots.length === 0) {
    return block
  }
  const record = block as unknown as Record<string, unknown>
  let changed = false
  const updates: Record<string, readonly StackBlock[]> = {}
  for (const slot of slots) {
    const raw = record[slot]
    if (Array.isArray(raw)) {
      const prev = raw as readonly StackBlock[]
      const next = mapper(prev, slot)
      updates[slot] = next
      if (next !== prev) {
        changed = true
      }
    }
  }
  return changed ? ({ ...block, ...updates } as StackBlock) : block
}

/** Returns true if `block` owns at least one child block slot, or specifically owns `slotKey`. */
export function hasBlockChildSlot(block: StackBlock, slotKey?: string): boolean {
  const lists = getBlockChildLists(block)
  if (slotKey === undefined) {
    return lists.length > 0
  }
  return lists.some((entry) => entry.slot === slotKey)
}

function insertAtSlotIndex(
  items: readonly StackBlock[],
  inserted: StackBlock,
  toIndex?: number,
): StackBlock[] {
  if (toIndex === undefined) {
    return [...items, inserted]
  }
  const clamped = Math.max(0, Math.min(items.length, toIndex))
  const copy = [...items]
  copy.splice(clamped, 0, inserted)
  return copy
}

/** Inserts `inserted` into a specific child slot of `block` (defaulting to the first slot when omitted). */
export function insertBlockIntoSlot(
  block: StackBlock,
  inserted: StackBlock,
  slotKey?: string,
  toIndex?: number,
): StackBlock {
  const lists = getBlockChildLists(block)
  if (lists.length === 0) {
    return block
  }
  const resolvedSlot =
    slotKey !== undefined && lists.some((entry) => entry.slot === slotKey)
      ? slotKey
      : lists[0]?.slot
  if (resolvedSlot === undefined) {
    return block
  }
  return mapBlockChildLists(block, (list, slot) =>
    slot === resolvedSlot ? insertAtSlotIndex(list, inserted, toIndex) : list,
  )
}

/** Removes any direct child block with `blockId` from a specific slot (or all slots when omitted). */
export function removeBlockFromSlot(
  block: StackBlock,
  blockId: string,
  slotKey?: string,
): StackBlock {
  return mapBlockChildLists(block, (list, slot) => {
    if (slotKey !== undefined && slot !== slotKey) {
      return list
    }
    const filtered = list.filter((child) => child.id !== blockId)
    return filtered.length === list.length ? list : filtered
  })
}

/** Recursively finds container `parentBlockId` in `blocks` and inserts `inserted` into `slotKey`. */
export function insertBlockIntoContainerSlot(
  blocks: readonly StackBlock[],
  parentBlockId: string,
  inserted: StackBlock,
  slotKey?: string,
  toIndex?: number,
): StackBlock[] {
  return blocks.map((block) => {
    if (block.id === parentBlockId && hasBlockChildSlot(block)) {
      return insertBlockIntoSlot(block, inserted, slotKey, toIndex)
    }
    return mapBlockChildLists(block, (list) =>
      insertBlockIntoContainerSlot(list, parentBlockId, inserted, slotKey, toIndex),
    )
  })
}

/**
 * Walks a `StackBlock` tree in deterministic pre-order.
 * Return `false` from `visitor` to prune descending into a container block's children
 * (for example when a container's `visible` predicate evaluates to false).
 */
export function walkBlockTree(
  blocks: readonly StackBlock[],
  visitor: (block: StackBlock) => boolean | void,
): void {
  for (const block of blocks) {
    if (visitor(block) === false) {
      continue
    }
    for (const child of getBlockChildLists(block)) {
      walkBlockTree(child.blocks, visitor)
    }
  }
}

/** Transforms every block in a tree (children mapped recursively via `BLOCK_CHILD_SLOTS`). */
export function mapBlockTree(
  blocks: readonly StackBlock[],
  transform: (block: StackBlock) => StackBlock,
): StackBlock[] {
  return blocks.map((block) =>
    transform(mapBlockChildLists(block, (list) => mapBlockTree(list, transform))),
  )
}

/** Filters a block tree recursively, keeping blocks matching `predicate` and preserving container structure. */
export function filterBlockTree(
  blocks: readonly StackBlock[],
  predicate: (block: StackBlock) => boolean,
): StackBlock[] {
  const out: StackBlock[] = []
  for (const block of blocks) {
    if (!predicate(block)) {
      continue
    }
    out.push(mapBlockChildLists(block, (list) => filterBlockTree(list, predicate)))
  }
  return out
}

/** Finds a block by ID anywhere in a `StackBlock` tree. */
export function findBlockInTree(
  blocks: readonly StackBlock[],
  blockId: string,
): StackBlock | undefined {
  for (const block of blocks) {
    if (block.id === blockId) {
      return block
    }
    for (const child of getBlockChildLists(block)) {
      const nested = findBlockInTree(child.blocks, blockId)
      if (nested !== undefined) {
        return nested
      }
    }
  }
  return undefined
}

/** Returns the ancestor chain `[ancestor..., target]` for `blockId`, or `undefined` if absent. */
export function findBlockPathInTree(
  blocks: readonly StackBlock[],
  blockId: string,
): readonly StackBlock[] | undefined {
  for (const block of blocks) {
    if (block.id === blockId) {
      return [block]
    }
    for (const child of getBlockChildLists(block)) {
      const nested = findBlockPathInTree(child.blocks, blockId)
      if (nested !== undefined) {
        return [block, ...nested]
      }
    }
  }
  return undefined
}

/** Returns `true` if `descendantId` appears anywhere inside `block`'s declared child slots. */
export function blockContainsDescendantId(block: StackBlock, descendantId: string): boolean {
  for (const child of getBlockChildLists(block)) {
    if (findBlockInTree(child.blocks, descendantId) !== undefined) {
      return true
    }
  }
  return false
}

/** Collects every block in a tree matching an optional type-guard or predicate. */
export function collectBlocksInTree<T extends StackBlock = StackBlock>(
  blocks: readonly StackBlock[],
  guard?: ((block: StackBlock) => block is T) | ((block: StackBlock) => boolean),
): T[] {
  const out: T[] = []
  walkBlockTree(blocks, (block) => {
    if (guard === undefined || guard(block)) {
      out.push(block as T)
    }
  })
  return out
}
