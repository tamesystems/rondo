import { walkBlockTree } from './block-descriptors.ts'
import { lintStackSpec } from './lint.ts'
import type { OrchestrationBinding, StackBlock, StackCard, StackSpec } from './spec.ts'

// Semantic diff engine for JD Edwards environment promotion (JDV920 → JPY920 → JPD920)
// and snapshot comparison. Surfaces high-risk mutation changes separately from layout tweaks.

export type DiffRiskLevel = 'low' | 'medium' | 'high'
export type DiffChangeKind = 'added' | 'removed' | 'changed'

export interface StackDiffEntry {
  readonly category: 'meta' | 'orchestration' | 'card' | 'script' | 'urlParams'
  readonly kind: DiffChangeKind
  readonly label: string
  readonly detail: string
  readonly risk: DiffRiskLevel
}

export interface StackDiffSummary {
  readonly hasChanges: boolean
  readonly highestRisk: DiffRiskLevel
  readonly mutationChanges: number
  readonly cardChanges: number
  readonly scriptChanges: number
  readonly beforeErrors: number
  readonly afterErrors: number
  readonly entries: readonly StackDiffEntry[]
}

function countBlocks(blocks: readonly StackBlock[]): number {
  let total = 0
  walkBlockTree(blocks, () => {
    total += 1
  })
  return total
}

function count(total: number, noun: string): string {
  return `${total} ${noun}${total === 1 ? '' : 's'}`
}

function sameJson(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b)
}

function diffAddedOrRemovedOrchestration(
  prev: OrchestrationBinding | undefined,
  next: OrchestrationBinding | undefined,
  entries: StackDiffEntry[],
): number {
  if (next !== undefined) {
    const isMutation = next.mode === 'mutation'
    entries.push({
      category: 'orchestration',
      kind: 'added',
      label: next.label,
      detail: `${next.name} (${isMutation ? 'updates JDE' : 'read-only lookup'})`,
      risk: isMutation ? 'high' : 'low',
    })
    return isMutation ? 1 : 0
  }
  if (prev !== undefined) {
    const isMutation = prev.mode === 'mutation'
    entries.push({
      category: 'orchestration',
      kind: 'removed',
      label: prev.label,
      detail: `Removed ${prev.name}`,
      risk: isMutation ? 'medium' : 'low',
    })
    return isMutation ? 1 : 0
  }
  return 0
}

function diffOneOrchestration(
  prev: OrchestrationBinding | undefined,
  next: OrchestrationBinding | undefined,
  entries: StackDiffEntry[],
): number {
  if (prev === undefined || next === undefined) {
    return diffAddedOrRemovedOrchestration(prev, next, entries)
  }
  if (sameJson(prev, next)) {
    return 0
  }
  const isMutation = prev.mode === 'mutation' || next.mode === 'mutation'
  entries.push({
    category: 'orchestration',
    kind: 'changed',
    label: next.label,
    detail:
      prev.name !== next.name
        ? `Target changed: ${prev.name} → ${next.name}`
        : `Updated binding configuration for ${next.name}`,
    risk: isMutation ? 'high' : 'medium',
  })
  return isMutation ? 1 : 0
}

function diffOrchestrations(
  before: Readonly<Record<string, OrchestrationBinding>>,
  after: Readonly<Record<string, OrchestrationBinding>>,
  entries: StackDiffEntry[],
): number {
  let mutationChanges = 0
  const allKeys = new Set([...Object.keys(before), ...Object.keys(after)])
  for (const key of allKeys) {
    mutationChanges += diffOneOrchestration(before[key], after[key], entries)
  }
  return mutationChanges
}

function diffCards(
  beforeCards: readonly StackCard[],
  afterCards: readonly StackCard[],
  entries: StackDiffEntry[],
): number {
  let cardChanges = 0
  const prevById = new Map(beforeCards.map((c) => [c.id, c]))
  const nextById = new Map(afterCards.map((c) => [c.id, c]))
  for (const card of afterCards) {
    const prev = prevById.get(card.id)
    if (prev === undefined) {
      cardChanges += 1
      entries.push({
        category: 'card',
        kind: 'added',
        label: card.title,
        detail: `New card with ${count(countBlocks(card.blocks), 'block')}`,
        risk: 'low',
      })
    } else if (!sameJson(prev, card)) {
      cardChanges += 1
      const delta = countBlocks(card.blocks) - countBlocks(prev.blocks)
      const deltaText =
        delta === 0
          ? 'Updated layout or settings'
          : `${delta > 0 ? '+' : '-'}${count(Math.abs(delta), 'block')}`
      entries.push({
        category: 'card',
        kind: 'changed',
        label: card.title,
        detail: deltaText,
        risk: 'low',
      })
    }
  }
  for (const prev of beforeCards) {
    if (!nextById.has(prev.id)) {
      cardChanges += 1
      entries.push({
        category: 'card',
        kind: 'removed',
        label: prev.title,
        detail: `Removed card (${count(countBlocks(prev.blocks), 'block')})`,
        risk: 'medium',
      })
    }
  }
  return cardChanges
}

function diffOneScript(
  prev: NonNullable<StackSpec['scripts']>[string] | undefined,
  next: NonNullable<StackSpec['scripts']>[string] | undefined,
  entries: StackDiffEntry[],
): number {
  if (prev === undefined && next !== undefined) {
    entries.push({
      category: 'script',
      kind: 'added',
      label: next.label,
      detail: next.mutates ? 'New script with write permission' : 'New read-only script',
      risk: next.mutates ? 'high' : 'medium',
    })
    return 1
  }
  if (prev !== undefined && next === undefined) {
    entries.push({
      category: 'script',
      kind: 'removed',
      label: prev.label,
      detail: 'Removed custom script',
      risk: 'low',
    })
    return 1
  }
  if (prev !== undefined && next !== undefined && !sameJson(prev, next)) {
    entries.push({
      category: 'script',
      kind: 'changed',
      label: next.label,
      detail: 'Updated script logic or permissions',
      risk: next.mutates ? 'high' : 'medium',
    })
    return 1
  }
  return 0
}

function diffScripts(
  before: StackSpec['scripts'],
  after: StackSpec['scripts'],
  entries: StackDiffEntry[],
): number {
  let scriptChanges = 0
  const prevMap = before ?? {}
  const nextMap = after ?? {}
  const allKeys = new Set([...Object.keys(prevMap), ...Object.keys(nextMap)])
  for (const id of allKeys) {
    scriptChanges += diffOneScript(prevMap[id], nextMap[id], entries)
  }
  return scriptChanges
}

function computeHighestRisk(entries: readonly StackDiffEntry[]): DiffRiskLevel {
  if (entries.some((e) => e.risk === 'high')) {
    return 'high'
  }
  if (entries.some((e) => e.risk === 'medium')) {
    return 'medium'
  }
  return 'low'
}

/** Computes a semantic diff between a baseline StackSpec and the current candidate for promotion review. */
export function diffStackSpecs(before: StackSpec | undefined, after: StackSpec): StackDiffSummary {
  const afterErrors = lintStackSpec(after).filter((f) => f.severity === 'error').length
  if (before === undefined) {
    const mutationCount = Object.values(after.orchestrations).filter(
      (b) => b.mode === 'mutation',
    ).length
    const entries: StackDiffEntry[] = [
      {
        category: 'meta',
        kind: 'added',
        label: after.meta.title,
        detail: `Initial release (${count(after.cards.length, 'card')}, ${count(Object.keys(after.orchestrations).length, 'orchestration')})`,
        risk: mutationCount > 0 ? 'high' : 'low',
      },
    ]
    return {
      hasChanges: true,
      highestRisk: mutationCount > 0 ? 'high' : 'low',
      mutationChanges: mutationCount,
      cardChanges: after.cards.length,
      scriptChanges: Object.keys(after.scripts ?? {}).length,
      beforeErrors: 0,
      afterErrors,
      entries,
    }
  }

  const beforeErrors = lintStackSpec(before).filter((f) => f.severity === 'error').length
  const entries: StackDiffEntry[] = []
  if (!sameJson(before.meta, after.meta)) {
    entries.push({
      category: 'meta',
      kind: 'changed',
      label: 'App identity & links',
      detail:
        before.meta.title !== after.meta.title
          ? `Renamed "${before.meta.title}" → "${after.meta.title}"`
          : 'Updated title, navigation, or print settings',
      risk: 'low',
    })
  }
  const mutationChanges = diffOrchestrations(before.orchestrations, after.orchestrations, entries)
  const cardChanges = diffCards(before.cards, after.cards, entries)
  const scriptChanges = diffScripts(before.scripts, after.scripts, entries)
  if (!sameJson(before.urlParams ?? [], after.urlParams ?? [])) {
    entries.push({
      category: 'urlParams',
      kind: 'changed',
      label: 'CaféOne URL parameters',
      detail: `Allowed params: ${(after.urlParams ?? []).join(', ') || '(none)'}`,
      risk: 'low',
    })
  }

  return {
    hasChanges: entries.length > 0,
    highestRisk: computeHighestRisk(entries),
    mutationChanges,
    cardChanges,
    scriptChanges,
    beforeErrors,
    afterErrors,
    entries,
  }
}
