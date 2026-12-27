import type { OrchestrationDocument, OrchestrationStepNode } from '@tamesystems/jde-orchestrator'
import type { Tone } from '@tamesystems/rondo-ui'

import type { StepKey } from './step-index.ts'
import { stepNodeKeyMap, type OrchestrationWorkbenchDoc } from './workbench-doc.ts'

export type LintIssueJumpResult =
  | { readonly kind: 'step'; readonly key: StepKey }
  | {
      readonly kind: 'missing'
      readonly notice: { readonly tone: Tone; readonly headline: string; readonly detail: string }
    }

/** Resolves a lint issue path through parsed step rows to the StepKey at any Rule branch depth. */
export function resolveLintIssueJump(
  doc: OrchestrationWorkbenchDoc,
  draft: OrchestrationDocument,
  path: string,
): LintIssueJumpResult {
  const segments = path.split('.')
  const root = /^steps\[(\d+)\]$/.exec(segments[0] ?? '')
  let step: OrchestrationStepNode | undefined =
    root === null ? undefined : draft.steps[Number(root[1])]
  for (const segment of segments.slice(1)) {
    if (step === undefined) {
      return {
        kind: 'missing',
        notice: {
          tone: 'warning',
          headline: 'Step no longer exists',
          detail:
            'The lint issue points to a step that is no longer in this document, so no step was selected.',
        },
      }
    }
    const branch = /^(trueActions|falseActions)\[(\d+)\]$/.exec(segment)
    if (branch === null) {
      step = undefined
      continue
    }
    const children = branch[1] === 'trueActions' ? step.trueActions : step.falseActions
    step = children[Number(branch[2])]
  }
  const key = step === undefined ? undefined : stepNodeKeyMap(draft, doc.stepIndex).get(step)
  if (key === undefined) {
    return {
      kind: 'missing',
      notice: {
        tone: 'warning',
        headline: 'Step no longer exists',
        detail:
          'The lint issue points to a step that is no longer in this document, so no step was selected.',
      },
    }
  }
  return { kind: 'step', key }
}
