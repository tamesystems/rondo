import { JdeConfigurationError } from '@tamesystems/jde-wire'
import type { EnterpriseOne, EnterpriseUser } from '@tamesystems/rondo-host'

import { isNonProductionJdeEnvironment } from './spec-signing.ts'

// GC-10.2 / SOL-05 Provenance-Typed Identity & Fail-Closed PY/PD Write Destination Gate.
//
// Separates untrusted display/simulator identity (`DisplayIdentity`) from server-attested
// runtime identity (`ServerAttestedIdentity`) so simulator overrides or raw Ignition Perspective
// `props.user`/`props.roles` can never impersonate an attested user at a live write sink.

declare const DISPLAY_IDENTITY_BRAND: unique symbol
declare const SERVER_ATTESTED_IDENTITY_BRAND: unique symbol

const ATTESTED_IDENTITY_REGISTRY = new WeakSet<object>()

export type IdentityAttestationSource = 'ais-auth' | 'jas-session' | 'ignition-gateway'

export interface DisplayIdentity {
  readonly [DISPLAY_IDENTITY_BRAND]: true
  readonly provenance: 'display'
  readonly userId: string
  readonly environment: string
  readonly roles: readonly string[]
  readonly origin?: string | undefined
}

export interface ServerAttestedIdentity {
  readonly [SERVER_ATTESTED_IDENTITY_BRAND]: true
  readonly provenance: 'server-attested'
  readonly source: IdentityAttestationSource
  readonly userId: string
  readonly environment: string
  readonly roles: readonly string[]
  readonly origin: string
  readonly attestedAt: number
}

export type JdeEnvironmentTier = 'dv' | 'py' | 'pd' | 'unknown'

export interface WriteDestinationPolicy {
  /** Explicitly allow writes targeting Prototype / UAT (`JPY*`, `PY*`). Defaults to `false`. */
  readonly allowPrototype?: boolean | undefined
  /** Explicitly allow writes targeting Production (`JPD*`, `PD*`). Defaults to `false`. */
  readonly allowProduction?: boolean | undefined
  /** Explicitly allow writes when environment is unrecognized. Defaults to `false`. */
  readonly allowUnknown?: boolean | undefined
}

const DV_ENV_RE = /^(?:J?DV|DEV)/i
const PY_ENV_RE = /^(?:J?PY|UAT|CRP)/i
const PD_ENV_RE = /^(?:J?PD|PROD)/i

function normalizeRoles(
  roles: readonly string[] | undefined,
  primaryRole?: string,
): readonly string[] {
  const seen = new Set<string>()
  const add = (value: string | undefined) => {
    const clean = value?.trim().toUpperCase() ?? ''
    if (clean !== '' && clean !== '*ALL') {
      seen.add(clean)
    }
  }
  add(primaryRole)
  for (const role of roles ?? []) {
    add(role)
  }
  return Object.freeze([...seen].sort())
}

/** Creates an untrusted `DisplayIdentity` (for UI chrome, `RunSimulatorBar`, or unverified props). */
export function createDisplayIdentity(
  user: Pick<EnterpriseUser, 'userId' | 'environment' | 'role' | 'roles'>,
  origin?: string,
): DisplayIdentity {
  return Object.freeze({
    provenance: 'display' as const,
    userId: user.userId.trim(),
    environment: (user.environment ?? '').trim(),
    roles: normalizeRoles(user.roles, user.role),
    ...(origin !== undefined ? { origin: origin.trim() } : {}),
  }) as unknown as DisplayIdentity
}

/**
 * Mints an unforgeable `ServerAttestedIdentity` strictly from a server-attested session source.
 * Strips `*ALL` from normalized authorization roles so wildcard display roles never grant authority.
 */
export function attestServerIdentity(
  enterpriseOne: EnterpriseOne,
  options: {
    readonly source: IdentityAttestationSource
    readonly origin?: string | undefined
    readonly now?: number | undefined
  },
): ServerAttestedIdentity {
  const userId = enterpriseOne.user.userId.trim()
  const environment = (enterpriseOne.user.environment ?? '').trim()
  if (userId === '') {
    throw new JdeConfigurationError(
      'Cannot attest live EnterpriseOne identity with a blank userId.',
      { domainCode: 'UNATTESTED_IDENTITY' },
    )
  }
  const attested = Object.freeze({
    provenance: 'server-attested' as const,
    source: options.source,
    userId,
    environment,
    roles: normalizeRoles(enterpriseOne.user.roles, enterpriseOne.user.role),
    origin: (options.origin ?? 'same-origin').trim() || 'same-origin',
    attestedAt: options.now ?? Date.now(),
  }) as unknown as ServerAttestedIdentity
  ATTESTED_IDENTITY_REGISTRY.add(attested)
  return attested
}

/** Runtime anti-forgery check proving `value` was minted by `attestServerIdentity`. */
export function isServerAttestedIdentity(value: unknown): value is ServerAttestedIdentity {
  return typeof value === 'object' && value !== null && ATTESTED_IDENTITY_REGISTRY.has(value)
}

/** Refuses any non-attested or display-only identity at a live write sink (`dispatch: 'not-sent'`). */
export function assertLiveAttestedIdentity(
  identity: unknown,
  label = 'live write',
): ServerAttestedIdentity {
  if (!isServerAttestedIdentity(identity)) {
    throw new JdeConfigurationError(
      `Refusing ${label}: operator identity is display-only or unattested; authenticate against EnterpriseOne before writing.`,
      { domainCode: 'UNATTESTED_IDENTITY' },
    )
  }
  return identity
}

/** Classifies a JD Edwards environment string into `'dv'`, `'py'`, `'pd'`, or `'unknown'`. */
export function classifyJdeEnvironment(environment: string | undefined): JdeEnvironmentTier {
  const clean = (environment ?? '').trim()
  if (clean === '') {
    return 'unknown'
  }
  if (DV_ENV_RE.test(clean)) {
    return 'dv'
  }
  if (PY_ENV_RE.test(clean)) {
    return 'py'
  }
  if (PD_ENV_RE.test(clean)) {
    return 'pd'
  }
  return isNonProductionJdeEnvironment(clean) ? 'py' : 'unknown'
}

/**
 * Unified fail-closed write destination gate across all Stack hosts and Portal Gateway (M3 / SOL-05).
 * Blocks `PY`, `PD`, blank, and unknown environments by default unless an explicit non-default
 * `WriteDestinationPolicy` permits that tier.
 */
export function assertDestinationAllowsWrite(
  environment: string | undefined,
  policy: WriteDestinationPolicy = {},
  label = 'write',
): JdeEnvironmentTier {
  const clean = (environment ?? '').trim()
  const tier = classifyJdeEnvironment(clean)
  if (tier === 'dv') {
    return tier
  }
  if (tier === 'py' && policy.allowPrototype === true) {
    return tier
  }
  if (tier === 'pd' && policy.allowProduction === true) {
    return tier
  }
  if (tier === 'unknown' && policy.allowUnknown === true) {
    return tier
  }
  const envLabel = clean === '' ? '(blank environment)' : clean
  throw new JdeConfigurationError(
    `Refusing ${label}: writes to ${envLabel} (${tier.toUpperCase()}) are blocked by destination write policy; nothing was sent.`,
    { domainCode: 'DESTINATION_WRITE_BLOCKED' },
  )
}
