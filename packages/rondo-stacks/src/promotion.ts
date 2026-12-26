import { parseAisEndpoint } from '@tamesystems/rondo-host'

import { diffStackSpecs, type StackDiffSummary } from './diff.ts'
import type { CanaryRolloutPolicy } from './fleet-telemetry.ts'
import { hasLintErrors, lintStackSpecForPublishAsync, type LintFinding } from './lint.ts'
import {
  buildCncRunbookMarkdown,
  buildOmwTransferManifest,
  type OmwTransferManifest,
} from './omw-manifest.ts'
import type { StackSpec } from './spec.ts'
import {
  signStackSpecEd25519,
  type SignedStackEnvelopeV2,
  type StackSigningConfig,
} from './spec-signing.ts'

// Multi-environment JD Edwards promotion lifecycle (DV -> PY -> PD) combining
// preflight linting, semantic diffs, OMW CNC runbooks, Ed25519 spec signing, and canary rings.

export type EnvironmentStage = 'DV' | 'PY' | 'PD'

export interface EnvironmentProfile {
  readonly id: EnvironmentStage
  readonly label: string
  readonly jdeEnvironment: string
  readonly aisBaseUrl: string
  readonly requireSignature: boolean
}

export const DEFAULT_ENVIRONMENT_PROFILES: readonly EnvironmentProfile[] = [
  {
    id: 'DV',
    label: 'Development',
    jdeEnvironment: 'JDV920',
    aisBaseUrl: '',
    requireSignature: false,
  },
  {
    id: 'PY',
    label: 'Prototype / UAT',
    jdeEnvironment: 'JPY920',
    aisBaseUrl: '',
    requireSignature: false,
  },
  {
    id: 'PD',
    label: 'Production',
    jdeEnvironment: 'JPD920',
    aisBaseUrl: '',
    requireSignature: true,
  },
]

const PROFILES_STORAGE_KEY = 'e1-stacks.env-profiles.v1'

export interface KeyValueSyncStorage {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
}

function normalizeProfileUrl(raw: string): string {
  const trimmed = raw.trim()
  if (trimmed === '') {
    return ''
  }
  try {
    return parseAisEndpoint(trimmed)
  } catch {
    return ''
  }
}

function mergeProfileRecord(
  base: EnvironmentProfile,
  rec: Partial<EnvironmentProfile>,
): EnvironmentProfile {
  const label = typeof rec.label === 'string' && rec.label.trim() ? rec.label.trim() : base.label
  const jdeEnvironment =
    typeof rec.jdeEnvironment === 'string' && rec.jdeEnvironment.trim()
      ? rec.jdeEnvironment.trim().toUpperCase()
      : base.jdeEnvironment
  const aisBaseUrl = typeof rec.aisBaseUrl === 'string' ? normalizeProfileUrl(rec.aisBaseUrl) : ''
  const requireSignature =
    typeof rec.requireSignature === 'boolean' ? rec.requireSignature : base.requireSignature
  return { id: base.id, label, jdeEnvironment, aisBaseUrl, requireSignature }
}

function resolveProfileStore(storage?: KeyValueSyncStorage): KeyValueSyncStorage | undefined {
  if (storage !== undefined) {
    return storage
  }
  return typeof globalThis.localStorage !== 'undefined' ? globalThis.localStorage : undefined
}

/** Loads saved DV/PY/PD AIS environment profiles (falling back to clean defaults). */
export function loadEnvironmentProfiles(
  storage?: KeyValueSyncStorage,
): readonly EnvironmentProfile[] {
  const store = resolveProfileStore(storage)
  if (store === undefined) {
    return DEFAULT_ENVIRONMENT_PROFILES
  }
  try {
    const raw = store.getItem(PROFILES_STORAGE_KEY)
    const parsed: unknown = raw ? JSON.parse(raw) : undefined
    if (!Array.isArray(parsed)) {
      return DEFAULT_ENVIRONMENT_PROFILES
    }
    const overrides = new Map<EnvironmentStage, Partial<EnvironmentProfile>>()
    for (const item of parsed) {
      if (item !== null && typeof item === 'object') {
        const rec = item as Partial<EnvironmentProfile>
        if (rec.id === 'DV' || rec.id === 'PY' || rec.id === 'PD') {
          overrides.set(rec.id, rec)
        }
      }
    }
    return DEFAULT_ENVIRONMENT_PROFILES.map((base) => {
      const hit = overrides.get(base.id)
      return hit !== undefined ? mergeProfileRecord(base, hit) : base
    })
  } catch {
    return DEFAULT_ENVIRONMENT_PROFILES
  }
}

/** Saves DV/PY/PD environment profiles after enforcing HTTPS on any non-empty AIS URL. */
export function saveEnvironmentProfiles(
  profiles: readonly EnvironmentProfile[],
  storage?: KeyValueSyncStorage,
): void {
  const store = resolveProfileStore(storage)
  if (store === undefined) {
    return
  }
  const sanitized = profiles.map((p) => ({
    ...p,
    aisBaseUrl: p.aisBaseUrl.trim() === '' ? '' : parseAisEndpoint(p.aisBaseUrl),
  }))
  store.setItem(PROFILES_STORAGE_KEY, JSON.stringify(sanitized))
}

export interface BuildPromotionPlanOptions {
  readonly spec: StackSpec
  readonly previousSpec?: StackSpec | undefined
  readonly targetProfile: EnvironmentProfile
  readonly version: string
  readonly releaseNotes: string
  /** Operator confirmations: peer / CNC review (PY, PD), and replacing a differently named live app. */
  readonly cncReviewed: boolean
  readonly replaceLiveAcknowledged: boolean
  readonly signedBy?: string | undefined
  readonly signing?: StackSigningConfig | undefined
  readonly rolloutPolicy?: CanaryRolloutPolicy | undefined
  readonly now?: Date | undefined
}

export interface PromotionPlan {
  readonly ready: boolean
  readonly blockers: readonly string[]
  readonly targetProfile: EnvironmentProfile
  readonly version: string
  readonly releaseNotes: string
  readonly findings: readonly LintFinding[]
  readonly diff: StackDiffSummary
  /** The live app this promotion would replace, when its title or ID differs from this Stack. */
  readonly replacesLiveApp: string | undefined
  readonly manifest: OmwTransferManifest
  readonly runbookMarkdown: string
  readonly signedEnvelope?: SignedStackEnvelopeV2 | undefined
  readonly rolloutPolicy: CanaryRolloutPolicy
}

function resolvePromotionSignature(
  options: BuildPromotionPlanOptions,
  now: Date,
  blockers: string[],
): SignedStackEnvelopeV2 | undefined {
  const privateKeyHex = options.signing?.privateKeyHex.trim() ?? ''
  const keyId = options.signing?.keyId.trim() ?? ''
  if (privateKeyHex === '' && keyId === '') {
    if (options.targetProfile.requireSignature) {
      blockers.push(
        `${options.targetProfile.label} (${options.targetProfile.jdeEnvironment}) requires an Ed25519 signing private key and key ID before publishing.`,
      )
    }
    return undefined
  }
  if (privateKeyHex === '' || keyId === '') {
    blockers.push('Ed25519 signing requires both a private key (64-character hex) and a key ID.')
    return undefined
  }
  return signStackSpecEd25519(options.spec, {
    privateKeyHex,
    keyId,
    version: options.version.trim() || '1.0.0',
    releaseNotes: options.releaseNotes.trim() || undefined,
    environment: options.targetProfile.jdeEnvironment,
    signedAt: now.toISOString(),
  })
}

function defaultRolloutPolicy(profile: EnvironmentProfile): CanaryRolloutPolicy {
  return {
    ring: profile.id === 'PD' ? 'canary' : 'all',
    percentage: profile.id === 'PD' ? 10 : 100,
    allowedEnvironments: [profile.jdeEnvironment],
  }
}

function replacedLiveApp({ previousSpec, spec }: BuildPromotionPlanOptions): string | undefined {
  const live = previousSpec?.meta
  return live !== undefined && (live.id !== spec.meta.id || live.title !== spec.meta.title)
    ? `"${live.title}" (${live.id})`
    : undefined
}

/**
 * Builds a complete, auditable promotion plan for advancing a Stack to DV, PY, or PD.
 * Enforces zero preflight lint errors and requires Ed25519 signing when
 * `targetProfile.requireSignature` is true (default for Production `PD`).
 */
export async function buildPromotionPlan(
  options: BuildPromotionPlanOptions,
): Promise<PromotionPlan> {
  const now = options.now ?? new Date()
  const findings = await lintStackSpecForPublishAsync(options.spec)
  const diff = diffStackSpecs(options.previousSpec, options.spec)
  const manifest = buildOmwTransferManifest(options.spec, options.version, now)
  const runbookMarkdown = buildCncRunbookMarkdown(options.spec, options.version, now)
  const blockers: string[] = []

  if (hasLintErrors(findings)) {
    blockers.push('Resolve all preflight safety errors before promoting this Stack.')
  }
  if (options.version.trim() === '') {
    blockers.push('Enter a release version (for example 1.2.0) before promoting.')
  }
  const env = options.targetProfile.jdeEnvironment
  if (options.targetProfile.id !== 'DV' && options.releaseNotes.trim() === '') {
    blockers.push(`Enter change notes before promoting to ${env}.`)
  }
  if (options.targetProfile.id !== 'DV' && !options.cncReviewed) {
    blockers.push(`Confirm peer / CNC review for ${env} before promoting.`)
  }
  const replacesLiveApp = replacedLiveApp(options)
  if (replacesLiveApp !== undefined && !options.replaceLiveAcknowledged) {
    blockers.push(`Acknowledge replacing live app ${replacesLiveApp} before promoting.`)
  }
  const signedEnvelope = resolvePromotionSignature(options, now, blockers)
  const rolloutPolicy = options.rolloutPolicy ?? defaultRolloutPolicy(options.targetProfile)

  return {
    ready: blockers.length === 0,
    blockers,
    targetProfile: options.targetProfile,
    version: options.version.trim(),
    releaseNotes: options.releaseNotes.trim(),
    findings,
    diff,
    replacesLiveApp,
    manifest,
    runbookMarkdown,
    ...(signedEnvelope !== undefined ? { signedEnvelope } : {}),
    rolloutPolicy,
  }
}
