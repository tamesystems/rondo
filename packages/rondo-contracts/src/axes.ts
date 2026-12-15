// Declared variation axes for the black-box contract matrix.
// Environments are derived from the production promotion profiles so the matrix cannot drift
// from DEFAULT_ENVIRONMENT_PROFILES, plus unknown/missing environments that must still use
// production policy.

import { DEFAULT_ENVIRONMENT_PROFILES } from '@tamesystems/rondo-stacks/core'

export type NamedEnvironmentStage = 'DV' | 'PY' | 'PD'
export type EnvironmentStage = NamedEnvironmentStage | 'UNKNOWN' | 'EMPTY'

export interface EnvironmentAxis {
  readonly stage: EnvironmentStage
  readonly jdeEnvironment: string
  readonly requireSignature: boolean
}

const NAMED_ENVIRONMENT_AXES: readonly EnvironmentAxis[] = DEFAULT_ENVIRONMENT_PROFILES.map(
  (profile) => ({
    stage: profile.id,
    jdeEnvironment: profile.jdeEnvironment,
    requireSignature: profile.requireSignature,
  }),
)

export const UNKNOWN_ENVIRONMENT_AXES: readonly EnvironmentAxis[] = [
  { stage: 'UNKNOWN', jdeEnvironment: 'PRODJDE', requireSignature: true },
  { stage: 'EMPTY', jdeEnvironment: '', requireSignature: true },
]

export const ENVIRONMENT_AXES: readonly EnvironmentAxis[] = [
  ...NAMED_ENVIRONMENT_AXES,
  ...UNKNOWN_ENVIRONMENT_AXES,
]

export function isNamedEnvironmentStage(stage: EnvironmentStage): stage is NamedEnvironmentStage {
  return stage === 'DV' || stage === 'PY' || stage === 'PD'
}

export const HOST_TARGETS = ['classic-page', 'ignition-web', 'android'] as const
export type HostTarget = (typeof HOST_TARGETS)[number]

// JDE profile axis: the default environment profile / JAS host connection vs an overridden
// environment profile that publishes through a direct HTTPS AIS target connection
// (loadEnvironmentProfiles + PromotionWizardModal direct target session).
export const JDE_PROFILES = ['default', 'direct-ais-target'] as const
export type JdeProfile = (typeof JDE_PROFILES)[number]

export const TRUST_CONFIGS = ['none', 'pinned-ed25519'] as const
export type TrustConfig = (typeof TRUST_CONFIGS)[number]

export const LOCALES = ['en-US', 'es-MX'] as const
export type Locale = (typeof LOCALES)[number]

export interface ContractCell {
  readonly environment: EnvironmentAxis
  readonly hostTarget: HostTarget
  readonly jdeProfile: JdeProfile
  readonly trustConfig: TrustConfig
  readonly locale: Locale
}

export function cellId(cell: ContractCell): string {
  return [
    cell.environment.stage,
    cell.environment.jdeEnvironment,
    cell.hostTarget,
    cell.jdeProfile,
    cell.trustConfig,
    cell.locale,
  ].join('/')
}

export function describeCell(cell: ContractCell): string {
  return `environment=${cell.environment.stage}/${cell.environment.jdeEnvironment} host=${cell.hostTarget} jdeProfile=${cell.jdeProfile} trust=${cell.trustConfig} locale=${cell.locale}`
}

export function enumerateContractCells(): readonly ContractCell[] {
  const cells: ContractCell[] = []
  for (const environment of ENVIRONMENT_AXES) {
    for (const hostTarget of HOST_TARGETS) {
      for (const jdeProfile of JDE_PROFILES) {
        for (const trustConfig of TRUST_CONFIGS) {
          for (const locale of LOCALES) {
            cells.push({ environment, hostTarget, jdeProfile, trustConfig, locale })
          }
        }
      }
    }
  }
  return cells
}
