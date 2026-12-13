import { getBlockChildLists } from './block-descriptors.ts'
import { uiStateKey } from './block-viewmodels.ts'
import { evaluateExpr, evaluatePredicate, evaluateText, type EvalContext } from './eval.ts'
import type { ResourceSpec, StackBlock, StackSpec } from './spec.ts'

// Pure reactive resource planner & live CafeOne signal patcher (Phase 20 — Wave 1).
// Runs identically in browser Classic Pages, React Native, and Ignition Perspective without DOM globals.

export type ReactiveResourcePlan =
  | {
      readonly id: string
      readonly kind: 'orchestration'
      readonly targetStateKey: string
      readonly enabled: boolean
      readonly signature: string
      readonly binding: string
      readonly resolvedInputs: Readonly<Record<string, unknown>>
    }
  | {
      readonly id: string
      readonly kind: 'mediaObject'
      readonly targetStateKey: string
      readonly enabled: boolean
      readonly signature: string
      readonly structure: string
      readonly keyValues: readonly string[]
    }

export type AutoLoadAttachmentPlan =
  | {
      readonly blockId: string
      readonly stateKey: string
      readonly kind: 'native'
      readonly signature: string
      readonly structure: string
      readonly keyValues: readonly string[]
    }
  | {
      readonly blockId: string
      readonly stateKey: string
      readonly kind: 'orchestration'
      readonly signature: string
      readonly binding: string
      readonly resolvedInputs: Readonly<Record<string, unknown>>
    }

function isResourceActiveOnCards(res: ResourceSpec, activeCardIds: ReadonlySet<string>): boolean {
  if (res.cardIds === undefined || res.cardIds.length === 0) {
    return true
  }
  return res.cardIds.some((cardId) => activeCardIds.has(cardId))
}

function resolveInputsMap(
  inputs: Readonly<Record<string, unknown>> | undefined,
  ctx: EvalContext,
): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  if (inputs === undefined) {
    return out
  }
  for (const [key, expr] of Object.entries(inputs)) {
    out[key] = evaluateExpr(expr as Parameters<typeof evaluateExpr>[0], ctx)
  }
  return out
}

/** Evaluates all declared reactive `spec.resources` and returns deterministic fetch plans. */
export function evaluateReactiveResources(
  spec: StackSpec,
  ctx: EvalContext,
  activeCardIds: ReadonlySet<string>,
): readonly ReactiveResourcePlan[] {
  const entries = Object.entries(spec.resources ?? {})
  const plans: ReactiveResourcePlan[] = []
  for (const [id, res] of entries) {
    if (!isResourceActiveOnCards(res, activeCardIds)) {
      continue
    }
    const targetStateKey = res.targetStateKey?.trim() || id
    const enabled = res.enabled === undefined ? true : evaluatePredicate(res.enabled, ctx)
    if (res.mediaObject !== undefined) {
      const keyValues = res.mediaObject.keyInputs.map((expr) => evaluateText(expr, ctx))
      const hasAnyKey = keyValues.some((val) => val.trim() !== '')
      const effectiveEnabled = enabled && hasAnyKey
      const signature = JSON.stringify({
        kind: 'mo',
        enabled: effectiveEnabled,
        structure: res.mediaObject.structure,
        keyValues,
      })
      plans.push({
        id,
        kind: 'mediaObject',
        targetStateKey,
        enabled: effectiveEnabled,
        signature,
        structure: res.mediaObject.structure,
        keyValues,
      })
      continue
    }
    const binding = res.binding?.trim() ?? ''
    if (binding === '') {
      continue
    }
    const resolvedInputs = resolveInputsMap(res.params, ctx)
    const signature = JSON.stringify({
      kind: 'orch',
      enabled,
      binding,
      resolvedInputs,
    })
    plans.push({
      id,
      kind: 'orchestration',
      targetStateKey,
      enabled,
      signature,
      binding,
      resolvedInputs,
    })
  }
  return plans
}

function visitAutoLoadBlocks(
  blocks: readonly StackBlock[],
  ctx: EvalContext,
  out: AutoLoadAttachmentPlan[],
): void {
  for (const block of blocks) {
    if (block.visible !== undefined && !evaluatePredicate(block.visible, ctx)) {
      continue
    }
    const childLists = getBlockChildLists(block)
    if (childLists.length > 0) {
      for (const child of childLists) {
        visitAutoLoadBlocks(child.blocks, ctx, out)
      }
      continue
    }
    if (block.kind !== 'attachments' || block.autoLoad !== true) {
      continue
    }
    const stateKey = uiStateKey.attachments(block.id)
    if (block.mediaObject !== undefined) {
      const keyValues = block.mediaObject.keyInputs.map((expr) => evaluateText(expr, ctx))
      if (!keyValues.some((val) => val.trim() !== '')) {
        continue
      }
      out.push({
        blockId: block.id,
        stateKey,
        kind: 'native',
        structure: block.mediaObject.structure,
        keyValues,
        signature: JSON.stringify({
          kind: 'auto-mo',
          structure: block.mediaObject.structure,
          keyValues,
        }),
      })
      continue
    }
    const resolvedInputs = resolveInputsMap(block.inputs, ctx)
    out.push({
      blockId: block.id,
      stateKey,
      kind: 'orchestration',
      binding: block.binding,
      resolvedInputs,
      signature: JSON.stringify({
        kind: 'auto-orch',
        binding: block.binding,
        resolvedInputs,
      }),
    })
  }
}

/** Collects all visible `attachments` blocks with `autoLoad: true` on active cards/drawers. */
export function collectAutoLoadAttachments(
  spec: StackSpec,
  ctx: EvalContext,
  activeCardIds: ReadonlySet<string>,
): readonly AutoLoadAttachmentPlan[] {
  const plans: AutoLoadAttachmentPlan[] = []
  for (const card of spec.cards) {
    if (!activeCardIds.has(card.id)) {
      continue
    }
    visitAutoLoadBlocks(card.blocks, ctx, plans)
  }
  return plans
}

export interface CafeOneSignalPatch {
  readonly nextState: Record<string, unknown>
  readonly changedKeys: readonly string[]
}

function applyParamMapping(
  mapping: readonly (readonly [string, string])[],
  incomingParams: Readonly<Record<string, string>>,
  nextState: Record<string, unknown>,
  changedKeys: string[],
): void {
  for (const [targetKey, sourceKey] of mapping) {
    const val = incomingParams[sourceKey]
    if (val !== undefined && nextState[targetKey] !== val) {
      nextState[targetKey] = val
      changedKeys.push(targetKey)
    }
  }
}

/** Applies live CafeOne parent-row interconnect params to `spec.cafeOneParams` & `cafeone` signals. */
export function computeCafeOneSignalPatch(
  spec: StackSpec,
  incomingParams: Readonly<Record<string, string>>,
  currentState: Readonly<Record<string, unknown>>,
): CafeOneSignalPatch | undefined {
  const changedKeys: string[] = []
  const nextState: Record<string, unknown> = { ...currentState }

  applyParamMapping(
    Object.entries(spec.cafeOneParams ?? {}),
    incomingParams,
    nextState,
    changedKeys,
  )

  const signalPairs: [string, string][] = []
  for (const [sigId, sig] of Object.entries(spec.signals ?? {})) {
    if (sig.source === 'cafeone') {
      signalPairs.push([sig.targetStateKey?.trim() || sigId, sig.key?.trim() || sigId])
    }
  }
  applyParamMapping(signalPairs, incomingParams, nextState, changedKeys)

  return changedKeys.length > 0 ? { nextState, changedKeys } : undefined
}
