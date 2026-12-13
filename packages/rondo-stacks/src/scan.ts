import {
  classifyScannedBarcode as classifyFloorBarcode,
  evaluateScanSubmission,
  parseGs1Barcode,
  validateScanRulePattern,
  type Gs1ParsedBarcode,
  type ScanSubmission,
} from '@tamesystems/floor-io'

import type { BadgeTone, ScanClassificationRule, StackAction } from './spec.ts'

// Pure, zero-DOM hardware barcode scan submission & Tier-1 declarative classification.
// Delegates pure barcode parsing, submission evaluation, and rule matching to `@tamesystems/floor-io`.

export {
  evaluateScanSubmission,
  parseGs1Barcode,
  validateScanRulePattern,
  type Gs1ParsedBarcode,
  type ScanSubmission,
}

export interface ClassifiedScan {
  readonly rawValue: string
  readonly value: string
  readonly ruleId?: string | undefined
  readonly label?: string | undefined
  readonly tone?: BadgeTone | undefined
  readonly targetStateKey?: string | undefined
  readonly onMatch?: readonly StackAction[] | undefined
}

/** Classifies a scanned barcode against Tier-1 declarative rules (first match wins). */
export function classifyScannedBarcode(
  rawValue: string,
  rules: readonly ScanClassificationRule[] | undefined,
): ClassifiedScan {
  const matched = classifyFloorBarcode(rawValue, rules)
  const rule = matched.rule
  if (rule === undefined) {
    return { rawValue: matched.rawValue, value: matched.value }
  }
  const target = rule.targetStateKey?.trim() ?? ''
  const hasActions = rule.onMatch !== undefined && rule.onMatch.length > 0
  return {
    rawValue: matched.rawValue,
    value: matched.value,
    ruleId: rule.id,
    label: rule.label,
    ...(rule.tone !== undefined ? { tone: rule.tone } : {}),
    ...(target !== '' ? { targetStateKey: target } : {}),
    ...(hasActions ? { onMatch: rule.onMatch } : {}),
  }
}
