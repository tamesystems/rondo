import type { EnterpriseOne } from '@tamesystems/rondo-host'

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

/** Returns true when the scope carries an explicit, non-placeholder branch/plant. */
export function hasVerifiedBranchPlant(scope: StackScopeDescriptor): boolean {
  const trimmed = scope.branchPlant.trim()
  return trimmed !== '' && trimmed !== UNSPECIFIED_BRANCH_PLANT
}

function encodeScopeSegment(segment: string): string {
  // Replace unpaired UTF-16 surrogates with U+FFFD so encoding is total across all JS strings.
  return encodeURIComponent(segment.toWellFormed())
}

/** Encodes a `StackScopeDescriptor` into an unambiguous delimiter-safe storage scope key. */
export function buildStackScopeKey(scope: StackScopeDescriptor): string {
  const parts = [
    encodeScopeSegment(scope.environment),
    encodeScopeSegment(scope.userId),
    encodeScopeSegment(scope.branchPlant),
    encodeScopeSegment(scope.stackId),
  ]
  if (scope.docScope !== undefined && scope.docScope.trim() !== '') {
    parts.push(encodeScopeSegment(scope.docScope.trim()))
  }
  return parts.join('|')
}

/** Returns true when a stored scope key matches the active scope key. */
export function matchesStackScope(
  storedScopeKey: string | undefined,
  expectedScopeKey: string,
): boolean {
  if (storedScopeKey === undefined || storedScopeKey.trim() === '') {
    return false
  }
  return storedScopeKey === expectedScopeKey
}
