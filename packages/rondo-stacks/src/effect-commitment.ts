import { sha256 } from '@noble/hashes/sha2.js'
import { canonicalJson } from '@tamesystems/durable-effects'
import { JdeConfigurationError } from '@tamesystems/jde-wire'

import type { StackSpec } from './spec.ts'

// GC-10.2 / SOL-05 WYSIWYS Cryptographic Effect Commitment.
//
// Binds what the operator confirms in the modal to the exact authority tuple and canonical
// payload verified synchronously inside the lowest transport sink (`executeIntent`) immediately
// before sending. Any drift in origin, environment, user, roleSetHash, branchPlant, specDigest,
// destination, or canonicalPayload rejects with `dispatch: 'not-sent'` and zero transport calls.

declare const EFFECT_COMMITMENT_BRAND: unique symbol

const COMMITMENT_REGISTRY = new WeakSet<object>()

export interface TrustedRunReviewRecord {
  readonly frozenInputsDigest: string
  readonly reviewedAuthority?: unknown
  readonly reviewedAuthorityDigest?: string | undefined
  readonly stepCommitments: Readonly<Record<string, EffectCommitment>>
  readonly stepCommitmentDigests: Readonly<Record<string, string>>
  readonly isReconfirmation?: boolean | undefined
}

const TRUSTED_RUN_REVIEWS = new Map<string, TrustedRunReviewRecord>()
const MAX_TRUSTED_RUN_REVIEWS = 2048

function setBoundedMap<K, V>(map: Map<K, V>, key: K, value: V, maxSize: number): void {
  if (!map.has(key) && map.size >= maxSize) {
    const oldest = map.keys().next()
    if (!oldest.done) {
      map.delete(oldest.value)
    }
  }
  map.set(key, value)
}

function trustedRunReviewKey(specId: string, runId: string): string {
  return `${specId.trim()}\0${runId.trim()}`
}

export interface EffectCommitmentAuthority {
  readonly origin: string
  readonly environment: string
  readonly targetIdentity?: string | undefined
  readonly userId: string
  readonly roleSetHash: string
  readonly branchPlant: string
  readonly specDigest: string
  readonly destination: string
  readonly canonicalPayload: unknown
}

export interface EffectCommitmentDisplay {
  readonly title: string
  readonly destination: string
  readonly environment: string
  readonly userId: string
  readonly branchPlant: string
  readonly facts: readonly { readonly key: string; readonly value: string }[]
}

export interface EffectCommitment {
  readonly [EFFECT_COMMITMENT_BRAND]: true
  readonly digest: string
  readonly authority: EffectCommitmentAuthority
  readonly display: EffectCommitmentDisplay
  readonly createdAt: number
}

function sha256Jcs(value: unknown): string {
  const bytes = new TextEncoder().encode(canonicalJson(value))
  const hash = sha256(bytes)
  let hex = ''
  for (const byte of hash) {
    hex += byte.toString(16).padStart(2, '0')
  }
  return `sha256:${hex}`
}

/** Computes a deterministic JCS+SHA-256 digest of a sorted, deduplicated operator role set. */
export function computeRoleSetHash(roles: readonly string[] | undefined): string {
  const normalized = [
    ...new Set(
      (roles ?? [])
        .map((role) => role.trim().toUpperCase())
        .filter((role) => role !== '' && role !== '*ALL'),
    ),
  ].sort()
  return sha256Jcs(normalized)
}

/** Computes a deterministic JCS+SHA-256 digest of any canonical JSON value. */
export function computeCanonicalDigest(value: unknown): string {
  return sha256Jcs(value)
}

/** Computes a deterministic JCS+SHA-256 digest of a `StackSpec` definition. */
export function computeSpecDigest(spec: StackSpec | Readonly<Record<string, unknown>>): string {
  return sha256Jcs(spec)
}

/** Computes the canonical JCS+SHA-256 commitment digest over the full WYSIWYS authority tuple. */
export function computeEffectCommitmentDigest(authority: EffectCommitmentAuthority): string {
  const cleanTarget = authority.targetIdentity?.trim() ?? ''
  return sha256Jcs({
    origin: authority.origin.trim(),
    environment: authority.environment.trim(),
    ...(cleanTarget !== '' ? { targetIdentity: cleanTarget } : {}),
    userId: authority.userId.trim(),
    roleSetHash: authority.roleSetHash,
    branchPlant: authority.branchPlant.trim(),
    specDigest: authority.specDigest,
    destination: authority.destination.trim(),
    canonicalPayload: authority.canonicalPayload,
  })
}

/** Builds a frozen, unforgeable WYSIWYS `EffectCommitment` for confirmation UI and transport handoff. */
export function buildEffectCommitment(options: {
  readonly origin: string
  readonly environment: string
  readonly targetIdentity?: string | undefined
  readonly userId: string
  readonly roles?: readonly string[] | undefined
  readonly roleSetHash?: string | undefined
  readonly branchPlant: string
  readonly specDigest: string
  readonly destination: string
  readonly canonicalPayload: unknown
  readonly title: string
  readonly facts?: readonly { readonly key: string; readonly value: string }[] | undefined
  readonly now?: number | undefined
}): EffectCommitment {
  const cleanTarget = options.targetIdentity?.trim() ?? ''
  const authority: EffectCommitmentAuthority = Object.freeze({
    origin: options.origin.trim() || 'same-origin',
    environment: options.environment.trim(),
    ...(cleanTarget !== '' ? { targetIdentity: cleanTarget } : {}),
    userId: options.userId.trim(),
    roleSetHash: options.roleSetHash ?? computeRoleSetHash(options.roles),
    branchPlant: options.branchPlant.trim(),
    specDigest: options.specDigest,
    destination: options.destination.trim(),
    canonicalPayload: options.canonicalPayload,
  })
  const digest = computeEffectCommitmentDigest(authority)
  const display: EffectCommitmentDisplay = Object.freeze({
    title: options.title,
    destination: authority.destination,
    environment: authority.environment,
    userId: authority.userId,
    branchPlant: authority.branchPlant,
    facts: Object.freeze(
      (options.facts ?? []).map((fact) => Object.freeze({ key: fact.key, value: fact.value })),
    ),
  })
  const commitment = Object.freeze({
    digest,
    authority,
    display,
    createdAt: options.now ?? Date.now(),
  }) as unknown as EffectCommitment
  COMMITMENT_REGISTRY.add(commitment)
  return commitment
}

function mergeGenuineStepCommitments(
  existing: TrustedRunReviewRecord | undefined,
  incoming: Readonly<Record<string, EffectCommitment>> | undefined,
): {
  readonly stepCommitments: Readonly<Record<string, EffectCommitment>>
  readonly stepCommitmentDigests: Readonly<Record<string, string>>
} {
  const stepCommitments: Record<string, EffectCommitment> = {
    ...(existing !== undefined ? existing.stepCommitments : {}),
  }
  const stepCommitmentDigests: Record<string, string> = {
    ...(existing !== undefined ? existing.stepCommitmentDigests : {}),
  }
  if (incoming !== undefined) {
    for (const [stepId, commitment] of Object.entries(incoming)) {
      if (isEffectCommitment(commitment)) {
        stepCommitments[stepId] = commitment
        stepCommitmentDigests[stepId] = commitment.digest
      }
    }
  }
  return {
    stepCommitments: Object.freeze(stepCommitments),
    stepCommitmentDigests: Object.freeze(stepCommitmentDigests),
  }
}

/**
 * Binds an accepted operator-reviewed transaction run's frozen inputs, authority, and genuine
 * `EffectCommitment` objects into a single unified trusted in-memory registry (write-once per
 * `specId` + `runId`). Opening a preview dialog never calls this; only accepted confirmations do.
 */
export function recordTrustedRunReview(options: {
  readonly specId: string
  readonly runId: string
  readonly frozenInputs: unknown
  readonly reviewedAuthority?: unknown
  readonly reviewedStepCommitments?: Readonly<Record<string, EffectCommitment>> | undefined
  readonly isReconfirmation?: boolean | undefined
}): void {
  const key = trustedRunReviewKey(options.specId, options.runId)
  const existing = TRUSTED_RUN_REVIEWS.get(key)
  if (existing !== undefined && options.isReconfirmation !== true) {
    return
  }
  const { stepCommitments, stepCommitmentDigests } = mergeGenuineStepCommitments(
    existing,
    options.reviewedStepCommitments,
  )
  const effectiveAuthority = options.reviewedAuthority ?? existing?.reviewedAuthority
  const isReconfirmation = options.isReconfirmation === true || existing?.isReconfirmation === true
  const record: TrustedRunReviewRecord = Object.freeze({
    frozenInputsDigest: existing?.frozenInputsDigest ?? sha256Jcs(options.frozenInputs),
    ...(effectiveAuthority !== undefined
      ? {
          reviewedAuthority: effectiveAuthority,
          reviewedAuthorityDigest: sha256Jcs(effectiveAuthority),
        }
      : {}),
    stepCommitments,
    stepCommitmentDigests,
    ...(isReconfirmation ? { isReconfirmation: true } : {}),
  })
  setBoundedMap(TRUSTED_RUN_REVIEWS, key, record, MAX_TRUSTED_RUN_REVIEWS)
}

/** Returns the trusted in-memory review record for a transaction run, if accepted in this runtime. */
export function getTrustedRunReview(
  specId: string,
  runId: string,
): TrustedRunReviewRecord | undefined {
  return TRUSTED_RUN_REVIEWS.get(trustedRunReviewKey(specId, runId))
}

/**
 * Rehydrates a persisted step commitment strictly from the accepted in-memory review record for
 * `(specId, runId)`. Never trusts unaccepted preview commitments or unissued persisted JSON.
 */
export function rehydrateAcceptedStepCommitment(
  specId: string,
  runId: string,
  stepId: string,
  rawPersisted?: unknown,
): EffectCommitment | undefined {
  const accepted = getTrustedRunReview(specId, runId)
  const commitment = accepted?.stepCommitments[stepId]
  if (commitment === undefined || !isEffectCommitment(commitment)) {
    return undefined
  }
  if (rawPersisted !== undefined) {
    if (
      !isValidPersistedEffectCommitmentShape(rawPersisted) ||
      !isPlainCommitmentRecord(rawPersisted)
    ) {
      return undefined
    }
    if (rawPersisted['digest'] !== commitment.digest) {
      return undefined
    }
  }
  return commitment
}

/** Runtime anti-forgery check proving `value` was constructed by `buildEffectCommitment`. */
export function isEffectCommitment(value: unknown): value is EffectCommitment {
  return typeof value === 'object' && value !== null && COMMITMENT_REGISTRY.has(value)
}

function isPlainCommitmentRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function readPersistedFacts(
  raw: unknown,
): readonly { readonly key: string; readonly value: string }[] | undefined {
  if (!Array.isArray(raw)) {
    return undefined
  }
  const out: { readonly key: string; readonly value: string }[] = []
  for (const item of raw) {
    if (!isPlainCommitmentRecord(item)) {
      return undefined
    }
    if (typeof item['key'] !== 'string' || typeof item['value'] !== 'string') {
      return undefined
    }
    out.push({ key: item['key'], value: item['value'] })
  }
  return out
}

const REQUIRED_AUTHORITY_STRINGS = [
  'origin',
  'environment',
  'userId',
  'roleSetHash',
  'branchPlant',
  'specDigest',
  'destination',
] as const

function parsePersistedAuthority(raw: unknown): EffectCommitmentAuthority | undefined {
  if (!isPlainCommitmentRecord(raw)) {
    return undefined
  }
  for (const key of REQUIRED_AUTHORITY_STRINGS) {
    if (typeof raw[key] !== 'string') {
      return undefined
    }
  }
  if (raw['targetIdentity'] !== undefined && typeof raw['targetIdentity'] !== 'string') {
    return undefined
  }
  return {
    origin: raw['origin'] as string,
    environment: raw['environment'] as string,
    targetIdentity: raw['targetIdentity'] as string | undefined,
    userId: raw['userId'] as string,
    roleSetHash: raw['roleSetHash'] as string,
    branchPlant: raw['branchPlant'] as string,
    specDigest: raw['specDigest'] as string,
    destination: raw['destination'] as string,
    canonicalPayload: raw['canonicalPayload'],
  }
}

function hasValidPersistedDisplay(raw: unknown): boolean {
  return (
    isPlainCommitmentRecord(raw) &&
    typeof raw['title'] === 'string' &&
    readPersistedFacts(raw['facts']) !== undefined
  )
}

/**
 * Pure structural and self-digest validation for a serialized `EffectCommitment` loaded from
 * storage. Does not require membership in the volatile in-memory issuance map so genuine plans
 * persisted before a browser reload still project cleanly without corrupting the journal scope.
 */
export function isValidPersistedEffectCommitmentShape(raw: unknown): boolean {
  if (isEffectCommitment(raw)) {
    return true
  }
  if (!isPlainCommitmentRecord(raw)) {
    return false
  }
  const { digest, createdAt, display } = raw
  const authority = parsePersistedAuthority(raw['authority'])
  if (
    typeof digest !== 'string' ||
    typeof createdAt !== 'number' ||
    !Number.isFinite(createdAt) ||
    authority === undefined ||
    !hasValidPersistedDisplay(display)
  ) {
    return false
  }
  return computeEffectCommitmentDigest(authority) === digest
}

/**
 * Validates and rehydrates a persisted `EffectCommitment` only when it is already branded in
 * `COMMITMENT_REGISTRY` or matches an accepted run review in `TRUSTED_RUN_REVIEWS`.
 */
export function rehydratePersistedEffectCommitment(raw: unknown): EffectCommitment | undefined {
  if (isEffectCommitment(raw)) {
    return raw
  }
  if (!isValidPersistedEffectCommitmentShape(raw) || !isPlainCommitmentRecord(raw)) {
    return undefined
  }
  const digest = raw['digest'] as string
  for (const record of TRUSTED_RUN_REVIEWS.values()) {
    for (const commitment of Object.values(record.stepCommitments)) {
      if (
        commitment.digest === digest &&
        computeEffectCommitmentDigest(commitment.authority) === digest
      ) {
        return commitment
      }
    }
  }
  return undefined
}

/**
 * Re-verifies an `EffectCommitment` against live transport-handoff authority and payload.
 * Throws `JdeConfigurationError` (`dispatch: 'not-sent'`, `domainCode: 'COMMITMENT_MISMATCH'`)
 * if the commitment was forged or ANY authority/payload field drifted since confirmation.
 */
export function verifyEffectCommitment(
  commitment: EffectCommitment,
  current: EffectCommitmentAuthority,
): void {
  if (!isEffectCommitment(commitment)) {
    throw new JdeConfigurationError(
      'Refusing write dispatch: effect commitment is forged or unverified; nothing was sent.',
      { domainCode: 'COMMITMENT_MISMATCH' },
    )
  }
  const expectedDigest = computeEffectCommitmentDigest(commitment.authority)
  const actualDigest = computeEffectCommitmentDigest(current)
  if (commitment.digest !== expectedDigest || commitment.digest !== actualDigest) {
    throw new JdeConfigurationError(
      'Refusing write dispatch: execution authority or payload changed after confirmation; review and confirm again.',
      { domainCode: 'COMMITMENT_MISMATCH' },
    )
  }
}
