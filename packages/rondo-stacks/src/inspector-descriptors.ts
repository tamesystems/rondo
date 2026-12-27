// GC-15.2 (SOL-17): Schema-driven Studio Inspector Field Descriptor Registry, lossless `setPath`
// patch application, and hermetic Level 5 eject dependency validator.

export type InspectorTier = 'basic' | 'advanced' | 'expert'

export type InspectorEditorWidget =
  | 'text'
  | 'toggle'
  | 'select'
  | 'json-structured'
  | 'binding-picker'
  | 'approval-policy'
  | 'transaction-steps'
  | 'key-inputs'

export interface InspectorFieldDescriptor {
  readonly path: string
  readonly label: string
  readonly tier: InspectorTier
  readonly widget: InspectorEditorWidget
  readonly description: string
}

/**
 * Single-source behavioral field descriptor registry ensuring zero behavioral StackSpec fields
 * lack visual Inspector editing controls (`reconcileBinding`, `confirmationEvidence`,
 * `offlineQueueable`, `approvals`, `transactions`, `if`, `collection.values`/`where`, `setMeta`,
 * Media Object `keyInputs`).
 */
export const BEHAVIORAL_INSPECTOR_DESCRIPTORS: readonly InspectorFieldDescriptor[] = [
  {
    path: 'orchestrations.*.confirmationEvidence',
    label: 'Confirmation Evidence',
    tier: 'basic',
    widget: 'json-structured',
    description:
      'Mandatory business confirmation witness (minAffectedRows, requiredKeys, or readback).',
  },
  {
    path: 'orchestrations.*.reconcileBinding',
    label: 'Reconcile Readback Binding',
    tier: 'advanced',
    widget: 'binding-picker',
    description: 'Scoped readback query used to verify uncertain mutations.',
  },
  {
    path: 'orchestrations.*.offlineQueueable',
    label: 'Offline Queueable',
    tier: 'basic',
    widget: 'toggle',
    description: 'Allow queuing this mutation while offline on handheld or web.',
  },
  {
    path: 'approvals',
    label: 'Approval Policies & Tiers',
    tier: 'advanced',
    widget: 'approval-policy',
    description: 'Multi-tier amount thresholds, required JDE roles, SOX SoD, and advisory SLA.',
  },
  {
    path: 'transactions',
    label: 'Multi-Step Transactions (Sagas)',
    tier: 'advanced',
    widget: 'transaction-steps',
    description: 'Durable multi-step client sagas with checkpoint-before-dispatch and onFailure.',
  },
  {
    path: 'actions.*.if',
    label: 'Conditional Action Branch',
    tier: 'advanced',
    widget: 'json-structured',
    description: 'Predicate-guarded then/else action branch.',
  },
  {
    path: 'actions.*.collection.values',
    label: 'Collection Values Projection',
    tier: 'expert',
    widget: 'json-structured',
    description: 'Declarative collection append/update values mapping.',
  },
  {
    path: 'actions.*.collection.where',
    label: 'Collection Filter Predicate',
    tier: 'expert',
    widget: 'json-structured',
    description: 'Row match predicate for collection update/remove.',
  },
  {
    path: 'actions.*.setMeta',
    label: 'State Metadata Mutation',
    tier: 'expert',
    widget: 'json-structured',
    description: 'Declarative metadata update on session state.',
  },
  {
    path: 'attachments.*.keyInputs',
    label: 'Media Object Key Inputs',
    tier: 'advanced',
    widget: 'key-inputs',
    description: 'Ordered F00165 Media Object composite key mappings.',
  },
]

const REQUIRED_BEHAVIORAL_PATHS: readonly string[] = [
  'orchestrations.*.confirmationEvidence',
  'orchestrations.*.reconcileBinding',
  'orchestrations.*.offlineQueueable',
  'approvals',
  'transactions',
  'actions.*.if',
  'actions.*.collection.values',
  'actions.*.collection.where',
  'actions.*.setMeta',
  'attachments.*.keyInputs',
]

/** CI audit ensuring every required behavioral schema path has a visual Inspector descriptor. */
export function auditInspectorDescriptorCoverage(
  descriptors: readonly InspectorFieldDescriptor[] = BEHAVIORAL_INSPECTOR_DESCRIPTORS,
): readonly string[] {
  const present = new Set(descriptors.map((d) => d.path))
  const missing: string[] = []
  for (const required of REQUIRED_BEHAVIORAL_PATHS) {
    if (!present.has(required)) {
      missing.push(`Missing visual Inspector descriptor for behavioral field "${required}".`)
    }
  }
  return missing
}

const FORBIDDEN_PATH_SEGMENTS: ReadonlySet<string> = new Set([
  '__proto__',
  'prototype',
  'constructor',
])

/**
 * Generic lossless immutable `setPath` editor patch preserving every untouched sibling key
 * across arbitrarily nested StackSpec records and arrays.
 */
export function applyLosslessSetPath<T extends Readonly<Record<string, unknown>>>(
  root: T,
  segments: readonly (string | number)[],
  value: unknown,
): T {
  if (segments.length === 0) {
    return root
  }
  for (const seg of segments) {
    if (typeof seg === 'string' && FORBIDDEN_PATH_SEGMENTS.has(seg)) {
      throw new Error(`Refusing unsafe path segment "${seg}".`)
    }
  }
  const update = (node: unknown, idx: number): unknown => {
    const seg = segments[idx]
    const isLast = idx === segments.length - 1
    if (typeof seg === 'number') {
      const arr: unknown[] = Array.isArray(node) ? [...(node as readonly unknown[])] : []
      arr[seg] = isLast ? value : update(arr[seg], idx + 1)
      return arr
    }
    const rec =
      typeof node === 'object' && node !== null && !Array.isArray(node)
        ? { ...(node as Record<string, unknown>) }
        : {}
    if (seg !== undefined) {
      if (isLast && value === undefined) {
        delete rec[seg]
      } else {
        rec[seg] = isLast ? value : update(rec[seg], idx + 1)
      }
    }
    return rec
  }
  return update(root, 0) as T
}

export interface HermeticEjectAuditResult {
  readonly ok: boolean
  readonly leakedSpecifiers: readonly string[]
}

/**
 * Validates that a standalone ejected `package.json` is completely hermetic outside the monorepo
 * (zero `workspace:*`, `workspace:`, `catalog:`, or `link:` dependency specifiers).
 */
export function validateHermeticEjectPackageJson(
  pkg: Readonly<Record<string, unknown>>,
): HermeticEjectAuditResult {
  const leaked: string[] = []
  for (const section of [
    'dependencies',
    'devDependencies',
    'peerDependencies',
    'optionalDependencies',
  ] as const) {
    const table = pkg[section]
    if (typeof table !== 'object' || table === null || Array.isArray(table)) {
      continue
    }
    for (const [name, rawRange] of Object.entries(table as Record<string, unknown>)) {
      const range = typeof rawRange === 'string' ? rawRange.trim() : ''
      if (
        range.startsWith('workspace:') ||
        range.startsWith('catalog:') ||
        range.startsWith('link:')
      ) {
        leaked.push(`${section}.${name}=${range}`)
      }
    }
  }
  return { ok: leaked.length === 0, leakedSpecifiers: leaked }
}
