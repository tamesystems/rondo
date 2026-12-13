import {
  applyStackPatch,
  lintStackSpec,
  type CanvasGhostDiffStatus,
  type StackBlock,
  type StackPatch,
  type StackSpec,
} from '@tamesystems/rondo-stacks'

import { extractPatchArray, previewAiJsonInput, summarizePatchOp } from './PatchPreviewModal.tsx'

export interface SelectiveProposalItem {
  readonly index: number
  readonly label: string
  readonly accepted: boolean
}

export interface SelectiveProposalResult {
  readonly ok: boolean
  readonly error?: string | undefined
  readonly selectiveSupported: boolean
  readonly items: readonly SelectiveProposalItem[]
  readonly nextSpec?: StackSpec | undefined
  readonly afterErrors: number
  readonly ghostDiff: Readonly<Record<string, CanvasGhostDiffStatus>>
}

function indexCardBlocks(
  blocks: readonly StackBlock[],
  cardId: string,
  out: Map<string, string>,
): void {
  for (const block of blocks) {
    out.set(`${cardId}:${block.id}`, JSON.stringify(block))
    if (block.kind === 'section') {
      indexCardBlocks(block.blocks, cardId, out)
    } else if (block.kind === 'split') {
      indexCardBlocks(block.left, cardId, out)
      indexCardBlocks(block.right, cardId, out)
    }
  }
}

function indexSpecBlocks(spec: StackSpec): Map<string, string> {
  const out = new Map<string, string>()
  for (const card of spec.cards) {
    indexCardBlocks(card.blocks, card.id, out)
  }
  return out
}

/** Computes per-block ghost-diff status (`added`, `modified`, `removed`) keyed by `cardId:blockId`. */
export function computeCanvasGhostDiff(
  currentSpec: StackSpec,
  proposedSpec: StackSpec,
): Readonly<Record<string, CanvasGhostDiffStatus>> {
  const before = indexSpecBlocks(currentSpec)
  const after = indexSpecBlocks(proposedSpec)
  const diff: Record<string, CanvasGhostDiffStatus> = {}

  for (const [key, afterJson] of after.entries()) {
    const beforeJson = before.get(key)
    if (beforeJson === undefined) {
      diff[key] = 'added'
    } else if (beforeJson !== afterJson) {
      diff[key] = 'modified'
    }
  }
  for (const key of before.keys()) {
    if (!after.has(key)) {
      diff[key] = 'removed'
    }
  }
  return diff
}

function parseRawPatchOps(rawJson: string): readonly StackPatch[] | undefined {
  try {
    const parsed: unknown = JSON.parse(rawJson)
    return extractPatchArray(parsed)
  } catch {
    return undefined
  }
}

/** Builds a validated proposal preview supporting per-operation accept/reject for `StackPatch[]` proposals. */
export function buildSelectiveProposalSpec(
  currentSpec: StackSpec,
  rawJson: string,
  rejectedIndices: ReadonlySet<number>,
): SelectiveProposalResult {
  const patches = parseRawPatchOps(rawJson)
  if (!patches || patches.length === 0) {
    const fallback = previewAiJsonInput(currentSpec, rawJson)
    return {
      ok: fallback.ok,
      error: fallback.error,
      selectiveSupported: false,
      items: fallback.changeLines.map((label, index) => ({ index, label, accepted: true })),
      nextSpec: fallback.nextSpec,
      afterErrors: fallback.afterErrors,
      ghostDiff: fallback.nextSpec ? computeCanvasGhostDiff(currentSpec, fallback.nextSpec) : {},
    }
  }

  const items: SelectiveProposalItem[] = patches.map((patch, index) => ({
    index,
    label: summarizePatchOp(patch, currentSpec),
    accepted: !rejectedIndices.has(index),
  }))

  const acceptedOps = patches.filter((_, index) => !rejectedIndices.has(index))
  if (acceptedOps.length === 0) {
    return {
      ok: true,
      selectiveSupported: true,
      items,
      nextSpec: undefined,
      afterErrors: 0,
      ghostDiff: {},
    }
  }

  let working: StackSpec = currentSpec
  for (const op of acceptedOps) {
    const applied = applyStackPatch(working, op)
    if (!applied.ok) {
      return {
        ok: false,
        error: applied.errors.join('; ') || 'Selected patch subset could not be applied.',
        selectiveSupported: true,
        items,
        nextSpec: undefined,
        afterErrors: 1,
        ghostDiff: {},
      }
    }
    working = applied.spec
  }

  const findings = lintStackSpec(working)
  const afterErrors = findings.filter((f) => f.severity === 'error').length
  return {
    ok: true,
    selectiveSupported: true,
    items,
    nextSpec: working,
    afterErrors,
    ghostDiff: computeCanvasGhostDiff(currentSpec, working),
  }
}
