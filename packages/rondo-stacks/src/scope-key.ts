import type { EnterpriseOne } from '@tamesystems/rondo-host'

import { canonicalKeyScalar } from './identity-key.ts'

// Canonical scope identity for durable Rondo drafts, checkpoints, transaction journals, and
// offline read snapshots. Preserves leading zeros on JDE Employee IDs and Branch/Plant codes.

export const UNSPECIFIED_BRANCH_PLANT = '*NONE'

export interface StackScopeDescriptor {
  readonly environment: string
  readonly userId: string
  readonly branchPlant: string
  readonly stackId: string
  readonly docScope?: string | undefined
}

export interface ResolveStackScopeOptions {
  readonly enterpriseOne?: EnterpriseOne | undefined
  readonly environment?: string | undefined
  readonly userId?: string | undefined
  readonly branchPlant?: string | undefined
  readonly stackId: string
  readonly docScope?: string | undefined
}

function normalizeIdentitySegment(raw: string | undefined, fallback: string): string {
  const trimmed = (raw ?? '').trim()
  return trimmed !== '' ? trimmed : fallback
}

function normalizeUpperSegment(raw: string | undefined, fallback: string): string {
  const trimmed = (raw ?? '').trim()
  return trimmed !== '' ? trimmed.toUpperCase() : fallback
}

/**
 * Resolves a canonical scope descriptor from host identity, branch/plant, stack ID, and optional
 * work-document scope. Leading zeros in `userId` and `branchPlant` are always preserved.
 */
export function resolveStackScope(options: ResolveStackScopeOptions): StackScopeDescriptor {
  const user = options.enterpriseOne?.user
  const environment = normalizeUpperSegment(options.environment ?? user?.environment, 'UNKNOWN')
  const userId = normalizeIdentitySegment(options.userId ?? user?.userId, 'ANONYMOUS')
  const branchPlant = normalizeIdentitySegment(options.branchPlant, UNSPECIFIED_BRANCH_PLANT)
  const stackId = normalizeIdentitySegment(options.stackId, 'UNKNOWN_STACK')
  const cleanDoc = (options.docScope ?? '').trim()
  return cleanDoc !== ''
    ? { environment, userId, branchPlant, stackId, docScope: cleanDoc }
    : { environment, userId, branchPlant, stackId }
}

/** Returns true when the scope carries an explicit, non-placeholder well-formed branch/plant. */
export function hasVerifiedBranchPlant(scope: StackScopeDescriptor): boolean {
  const branch = canonicalKeyScalar(scope.branchPlant)
  return branch !== undefined && branch !== UNSPECIFIED_BRANCH_PLANT
}

function encodeScopeSegment(segment: unknown): string {
  const scalar = canonicalKeyScalar(segment)
  if (scalar === undefined) {
    throw new Error('Scope key segment must be a non-empty well-formed scalar.')
  }
  return encodeURIComponent(scalar)
}

/** Encodes a `StackScopeDescriptor` into an unambiguous delimiter-safe storage scope key. */
export function buildStackScopeKey(scope: StackScopeDescriptor): string {
  const parts = [
    encodeScopeSegment(scope.environment),
    encodeScopeSegment(scope.userId),
    encodeScopeSegment(scope.branchPlant),
    encodeScopeSegment(scope.stackId),
  ]
  const docScope = canonicalKeyScalar(scope.docScope, { allowBlank: true })
  if (docScope === undefined) {
    throw new Error('Scope key docScope must be a well-formed scalar.')
  }
  if (docScope !== '') {
    parts.push(encodeURIComponent(docScope))
  }
  return parts.join('|')
}

/** Returns true when a stored scope key matches the active scope key. */
export function matchesStackScope(
  storedScopeKey: string | undefined,
  expectedScopeKey: string,
): boolean {
  const stored = canonicalKeyScalar(storedScopeKey)
  const expected = canonicalKeyScalar(expectedScopeKey)
  return stored !== undefined && stored === expected
}

export const EFFECT_SCOPE_KEY_VERSION = 'v2'
export const EFFECT_SCOPE_KEY_PREFIX = `${EFFECT_SCOPE_KEY_VERSION}|`

export type EffectScopeKind =
  | 'mutation-checkpoint'
  | 'bulk-ledger'
  | 'offline-item'
  | 'offline-entry'
  | 'tx-run'
  | 'tx-step'
  | 'tx-unit'
  | 'tx-blob'
  | 'tx-print'
  | 'script-call'

const EFFECT_SCOPE_KIND_SET: ReadonlySet<string> = new Set<EffectScopeKind>([
  'mutation-checkpoint',
  'bulk-ledger',
  'offline-item',
  'offline-entry',
  'tx-run',
  'tx-step',
  'tx-unit',
  'tx-blob',
  'tx-print',
  'script-call',
])

export interface EffectScope {
  readonly stackId: string
  readonly branchPlant?: string | undefined
}

export type EffectScopeInput = string | EffectScope

export interface CanonicalEffectScope {
  readonly stackId: string
  readonly branchPlant: string
}

export interface ParsedEffectScopeKey {
  readonly version: typeof EFFECT_SCOPE_KEY_VERSION
  readonly kind: EffectScopeKind
  readonly stackId: string
  readonly branchPlant: string
  readonly segments: readonly string[]
}

/** Normalizes a string stack ID or structured `{ stackId, branchPlant }` into a canonical effect scope. */
export function resolveEffectScope(scope: EffectScopeInput): CanonicalEffectScope {
  if (typeof scope === 'string') {
    return {
      stackId: scope.trim(),
      branchPlant: UNSPECIFIED_BRANCH_PLANT,
    }
  }
  return {
    stackId: scope.stackId.trim(),
    branchPlant: normalizeIdentitySegment(scope.branchPlant, UNSPECIFIED_BRANCH_PLANT),
  }
}

/** Returns true when two effect scope inputs denote the exact same `(stackId, branchPlant)` scope. */
export function sameEffectScope(
  a: EffectScopeInput | undefined,
  b: EffectScopeInput | undefined,
): boolean {
  if (a === undefined || b === undefined) {
    return a === b
  }
  const left = resolveEffectScope(a)
  const right = resolveEffectScope(b)
  return left.stackId === right.stackId && left.branchPlant === right.branchPlant
}

/**
 * Single Tier-0 authority for versioned `v2|...` durable effect scope keys.
 * Every segment is UTF-16 well-formed and URI-encoded so `|` boundaries are exact and
 * cross-spec prefix collisions (e.g. `recv` vs `recv.v2`) are structurally impossible.
 */
export function effectScopeKey(
  kind: EffectScopeKind,
  scope: EffectScopeInput,
  ...segments: readonly string[]
): string {
  const resolved = resolveEffectScope(scope)
  const stackId = canonicalKeyScalar(resolved.stackId)
  if (stackId === undefined) {
    throw new Error(`Effect scope key (${kind}) requires a non-empty well-formed stackId.`)
  }
  const branchPlant = canonicalKeyScalar(resolved.branchPlant)
  if (branchPlant === undefined) {
    throw new Error(`Effect scope key (${kind}) requires a well-formed branchPlant.`)
  }
  const parts = [
    EFFECT_SCOPE_KEY_VERSION,
    kind,
    encodeURIComponent(stackId),
    encodeURIComponent(branchPlant),
  ]
  for (const segment of segments) {
    const scalar = canonicalKeyScalar(segment)
    if (scalar === undefined) {
      throw new Error(`Effect scope key (${kind}) segments must be non-empty well-formed scalars.`)
    }
    parts.push(encodeURIComponent(scalar))
  }
  return parts.join('|')
}

/** Returns the exact `v2|<kind>|<stackId>|<branchPlant>|` listing prefix for child segments. */
export function effectScopePrefix(kind: EffectScopeKind, scope: EffectScopeInput): string {
  return `${effectScopeKey(kind, scope)}|`
}

function decodeScopeSegment(encoded: string | undefined): string | undefined {
  if (encoded === undefined || encoded === '') {
    return undefined
  }
  try {
    return decodeURIComponent(encoded)
  } catch {
    return undefined
  }
}

/** Parses a `v2|...` effect scope key into its exact decoded components, or `undefined` if invalid. */
export function parseEffectScopeKey(key: string): ParsedEffectScopeKey | undefined {
  const [version, rawKind, rawStackId, rawBranchPlant, ...rawSegments] = key.split('|')
  if (
    version !== EFFECT_SCOPE_KEY_VERSION ||
    rawKind === undefined ||
    !EFFECT_SCOPE_KIND_SET.has(rawKind)
  ) {
    return undefined
  }
  const stackId = decodeScopeSegment(rawStackId)
  const branchPlant = decodeScopeSegment(rawBranchPlant)
  if (stackId === undefined || branchPlant === undefined) {
    return undefined
  }
  const segments: string[] = []
  for (const rawSegment of rawSegments) {
    const decoded = decodeScopeSegment(rawSegment)
    if (decoded === undefined) {
      return undefined
    }
    segments.push(decoded)
  }
  return {
    version: EFFECT_SCOPE_KEY_VERSION,
    kind: rawKind as EffectScopeKind,
    stackId,
    branchPlant,
    segments,
  }
}

/**
 * Matches a `v2|...` key against exact `kind`, `(stackId, branchPlant)`, and optional segment arity,
 * returning the decoded trailing segments or `undefined` on any mismatch.
 */
export function matchEffectScopeKey(
  key: string,
  kind: EffectScopeKind,
  scope: EffectScopeInput,
  expectedSegmentCount?: number,
): readonly string[] | undefined {
  const parsed = parseEffectScopeKey(key)
  if (parsed === undefined || parsed.kind !== kind) {
    return undefined
  }
  const resolved = resolveEffectScope(scope)
  if (parsed.stackId !== resolved.stackId || parsed.branchPlant !== resolved.branchPlant) {
    return undefined
  }
  if (expectedSegmentCount !== undefined && parsed.segments.length !== expectedSegmentCount) {
    return undefined
  }
  return parsed.segments
}

/**
 * Formats the read-only pre-v2 legacy scope segment (`<stackId>` or `<stackId>::mcu:<branch>`)
 * used exclusively for locating unresolved legacy records during admission and recovery.
 */
export function legacyEffectScopeSegment(scope: EffectScopeInput): string {
  const resolved = resolveEffectScope(scope)
  const stackId = canonicalKeyScalar(resolved.stackId)
  if (stackId === undefined) {
    return ''
  }
  if (resolved.branchPlant === UNSPECIFIED_BRANCH_PLANT) {
    return stackId
  }
  const branchPlant = canonicalKeyScalar(resolved.branchPlant)
  if (branchPlant === undefined) {
    return ''
  }
  return `${stackId}::mcu:${encodeURIComponent(branchPlant)}`
}
