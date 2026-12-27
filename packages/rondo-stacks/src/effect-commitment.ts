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

/** Runtime anti-forgery check proving `value` was constructed by `buildEffectCommitment`. */
export function isEffectCommitment(value: unknown): value is EffectCommitment {
  return typeof value === 'object' && value !== null && COMMITMENT_REGISTRY.has(value)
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
