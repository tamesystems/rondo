import type {
  EnvClosureDiffEntry,
  EnvComparisonReport,
  OrchestrationDiffEntry,
} from '@tamesystems/jde-orchestrator'

// GC-12.3 (SOL-11): Versioned `OverlayPolicy` classifying expected environment differences
// (e.g., DV -> PY -> PD host URLs, distribution lists, printer paths) separately from unexpected drift.

export interface OverlayPolicyRule {
  readonly id: string
  readonly reason: string
  readonly udoType?: string | undefined
  readonly omwObjectNamePattern?: string | undefined
  readonly pathPattern?: string | undefined
  readonly sourceValuePattern?: string | undefined
  readonly targetValuePattern?: string | undefined
}

export interface OverlayPolicy {
  readonly version: 1
  readonly name: string
  readonly rules: readonly OverlayPolicyRule[]
}

export type FieldDriftClassification = 'expected_env_difference' | 'unexpected'

export interface ClassifiedFieldDiff {
  readonly diff: OrchestrationDiffEntry
  readonly classification: FieldDriftClassification
  readonly matchedRuleId?: string | undefined
  readonly reason?: string | undefined
}

export interface ClassifiedEnvClosureEntry {
  readonly entry: EnvClosureDiffEntry
  readonly classification: 'identical' | 'expected_env_difference' | 'unexpected'
  readonly fieldClassifications: readonly ClassifiedFieldDiff[]
}

export interface OverlayComparisonEvaluation {
  readonly policyName: string
  readonly entries: readonly ClassifiedEnvClosureEntry[]
  readonly unexpectedDriftCount: number
  readonly expectedDifferenceCount: number
  readonly hasUnexpectedDrift: boolean
}

function optionalNonEmptyString(
  rec: Readonly<Record<string, unknown>>,
  key: string,
  index: number,
): string | undefined {
  const val = rec[key]
  if (val === undefined) {
    return undefined
  }
  if (typeof val !== 'string' || val.trim() === '') {
    throw new Error(`Invalid OverlayPolicy rule[${index}].${key}: must be a non-empty string.`)
  }
  return val
}

const BLANKET_SELECTOR_PROBES: readonly string[] = [
  '',
  '___UNRELATED_PROBE_ALPHA___',
  'metadata.completelyUnrelatedFieldXYZ',
  'connection.host.9999',
  'orchestrationSteps[0].id',
]

function isBlanketWildcardPattern(pattern: string | undefined): boolean {
  if (pattern === undefined) {
    return true
  }
  const trimmed = pattern.trim()
  if (trimmed === '') {
    return true
  }
  if (/^(?:\*+|\*\*\/\*)$/.test(trimmed)) {
    return true
  }
  let re: RegExp
  try {
    re = new RegExp(trimmed, 'i')
  } catch {
    throw new Error(`Invalid OverlayPolicy regex selector "${trimmed}".`)
  }
  // Reject any regex matching the empty string or matching every unrelated probe (e.g. .*, .+, .?, ^, $, [\s\S]*, [^0]*).
  if (re.test('')) {
    return true
  }
  return BLANKET_SELECTOR_PROBES.slice(1).every((probe) => re.test(probe))
}

function parseOverlayRule(item: unknown, index: number): OverlayPolicyRule {
  if (typeof item !== 'object' || item === null || Array.isArray(item)) {
    throw new Error(`Invalid OverlayPolicy rule[${index}]: expected an object.`)
  }
  const r = item as Record<string, unknown>
  const id = optionalNonEmptyString(r, 'id', index)
  const reason = optionalNonEmptyString(r, 'reason', index)
  if (id === undefined || reason === undefined) {
    throw new Error(`Invalid OverlayPolicy rule[${index}]: "id" and "reason" are required.`)
  }
  const selectors = {
    udoType: optionalNonEmptyString(r, 'udoType', index),
    omwObjectNamePattern: optionalNonEmptyString(r, 'omwObjectNamePattern', index),
    pathPattern: optionalNonEmptyString(r, 'pathPattern', index),
    sourceValuePattern: optionalNonEmptyString(r, 'sourceValuePattern', index),
    targetValuePattern: optionalNonEmptyString(r, 'targetValuePattern', index),
  }
  const hasConcreteSelector = Object.values(selectors).some((v) => !isBlanketWildcardPattern(v))
  if (!hasConcreteSelector) {
    throw new Error(
      `Invalid OverlayPolicy rule[${index}] ("${id}"): must specify at least one concrete non-wildcard selector pattern.`,
    )
  }
  return { id, reason, ...selectors }
}

/**
 * Fail-closed parser for `OverlayPolicy` JSON payloads (CLI `--overlay-policy` & MCP `overlayPolicy`).
 * Rejects invalid versions, non-array rules, or wildcard/empty rules that would suppress all drift.
 */
export function parseOverlayPolicy(raw: unknown): OverlayPolicy {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new Error('Invalid OverlayPolicy: expected a JSON object.')
  }
  const rec = raw as Record<string, unknown>
  if (rec['version'] !== 1) {
    throw new Error('Invalid OverlayPolicy: "version" must be 1.')
  }
  if (typeof rec['name'] !== 'string' || rec['name'].trim() === '') {
    throw new Error('Invalid OverlayPolicy: "name" must be a non-empty string.')
  }
  if (!Array.isArray(rec['rules'])) {
    throw new Error('Invalid OverlayPolicy: "rules" must be an array.')
  }
  const rules: OverlayPolicyRule[] = rec['rules'].map((item: unknown, index: number) =>
    parseOverlayRule(item, index),
  )
  return { version: 1, name: rec['name'].trim(), rules }
}

function matchesPattern(value: unknown, pattern: string | undefined): boolean {
  if (pattern === undefined || pattern.trim() === '') {
    return true
  }
  const text = typeof value === 'string' ? value : JSON.stringify(value ?? '')
  try {
    return new RegExp(pattern, 'i').test(text)
  } catch {
    return text.toLowerCase().includes(pattern.toLowerCase())
  }
}

function findMatchingOverlayRule(
  entry: EnvClosureDiffEntry,
  diff: OrchestrationDiffEntry,
  rules: readonly OverlayPolicyRule[],
): OverlayPolicyRule | undefined {
  for (const rule of rules) {
    if (
      rule.udoType !== undefined &&
      rule.udoType.trim() !== '' &&
      rule.udoType.trim().toUpperCase() !== entry.udoType.trim().toUpperCase()
    ) {
      continue
    }
    if (!matchesPattern(entry.omwObjectName, rule.omwObjectNamePattern)) {
      continue
    }
    if (!matchesPattern(diff.path, rule.pathPattern)) {
      continue
    }
    if (!matchesPattern(diff.before, rule.sourceValuePattern)) {
      continue
    }
    if (!matchesPattern(diff.after, rule.targetValuePattern)) {
      continue
    }
    return rule
  }
  return undefined
}

/**
 * Classifies every field diff in an `EnvComparisonReport` against a versioned `OverlayPolicy`,
 * separating intentional environment overlays from unexpected promotion drift (`--fail-on-drift`).
 */
export function applyOverlayPolicyToComparison(
  report: EnvComparisonReport,
  policy?: OverlayPolicy,
): OverlayComparisonEvaluation {
  const rules = policy?.rules ?? []
  let unexpectedDriftCount = 0
  let expectedDifferenceCount = 0
  const entries: ClassifiedEnvClosureEntry[] = []

  for (const entry of report.entries) {
    if (entry.status === 'identical') {
      entries.push({ entry, classification: 'identical', fieldClassifications: [] })
      continue
    }
    if (entry.status === 'missing_in_target' || entry.status === 'missing_in_source') {
      unexpectedDriftCount += 1
      entries.push({ entry, classification: 'unexpected', fieldClassifications: [] })
      continue
    }
    const fieldClassifications: ClassifiedFieldDiff[] = entry.fieldDiffs.map((diff) => {
      const matched = findMatchingOverlayRule(entry, diff, rules)
      if (matched !== undefined) {
        return {
          diff,
          classification: 'expected_env_difference',
          matchedRuleId: matched.id,
          reason: matched.reason,
        }
      }
      return { diff, classification: 'unexpected' }
    })
    const allExpected =
      fieldClassifications.length > 0 &&
      fieldClassifications.every((f) => f.classification === 'expected_env_difference')
    if (allExpected) {
      expectedDifferenceCount += 1
      entries.push({ entry, classification: 'expected_env_difference', fieldClassifications })
    } else {
      unexpectedDriftCount += 1
      entries.push({ entry, classification: 'unexpected', fieldClassifications })
    }
  }

  return {
    policyName: policy?.name ?? 'default-strict',
    entries,
    unexpectedDriftCount,
    expectedDifferenceCount,
    hasUnexpectedDrift: unexpectedDriftCount > 0,
  }
}
