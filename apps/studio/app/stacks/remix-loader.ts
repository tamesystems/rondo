import {
  trustManifestToVerifyOptions,
  type EnterpriseOne,
  type StackTrustManifest,
} from '@tamesystems/rondo-host'
import {
  DEFAULT_STACK_CATALOG_CONFIG,
  diffStackSpecs,
  loadJdeStackCatalog,
  loadJdeStackSpecForCatalogEntry,
  resolveHostTrustPolicy,
  type CatalogStackEntry,
  type StackSpec,
} from '@tamesystems/rondo-stacks'

export interface RemixPublishedStackOptions {
  readonly enterpriseOne: EnterpriseOne
  readonly stackId: string
  readonly existingLocalSpec?: StackSpec | undefined
  readonly trustManifest?: StackTrustManifest | undefined
}

export type RemixPublishedStackResult =
  | {
      readonly ok: true
      readonly spec: StackSpec
      readonly entry: CatalogStackEntry
      readonly verifiedSignature: boolean
      readonly diffSummary: string | undefined
    }
  | {
      readonly ok: false
      readonly error: string
    }

/**
 * Loads a published Stack from EnterpriseOne (`F55STACKS` / `GT55STACKS`) for Level 2
 * "Remix in Studio" (`?stack=<id>`), verifying Ed25519 signatures when signed/pinned
 * and returning a semantic diff summary against any existing local draft.
 */
export async function loadPublishedStackForRemix(
  options: RemixPublishedStackOptions,
): Promise<RemixPublishedStackResult> {
  const targetId = options.stackId.trim()
  if (targetId === '') {
    return { ok: false, error: 'Missing Stack ID to remix from EnterpriseOne.' }
  }
  const env = options.enterpriseOne.user.environment ?? ''
  const catalog = await loadJdeStackCatalog(
    options.enterpriseOne.client,
    options.enterpriseOne.user.userId,
    DEFAULT_STACK_CATALOG_CONFIG,
    options.enterpriseOne.user.role,
  )
  const entry = catalog.stacks.find((candidate) => candidate.id === targetId)
  if (entry === undefined) {
    return {
      ok: false,
      error: `Published Stack "${targetId}" was not found in the EnterpriseOne catalog for your role.`,
    }
  }
  try {
    const verifyOptions = resolveHostTrustPolicy(
      env,
      options.trustManifest !== undefined
        ? { ...trustManifestToVerifyOptions(options.trustManifest), requireSignature: true }
        : undefined,
    )
    const spec = await loadJdeStackSpecForCatalogEntry(
      options.enterpriseOne.client,
      entry,
      DEFAULT_STACK_CATALOG_CONFIG,
      verifyOptions,
    )
    const diff =
      options.existingLocalSpec !== undefined
        ? diffStackSpecs(options.existingLocalSpec, spec)
        : undefined
    const diffSummary =
      diff !== undefined
        ? `${diff.entries.length} difference(s) vs local draft (risk: ${diff.highestRisk})`
        : undefined
    return {
      ok: true,
      spec,
      entry,
      verifiedSignature: options.trustManifest !== undefined,
      diffSummary,
    }
  } catch (caught: unknown) {
    return {
      ok: false,
      error:
        caught instanceof Error
          ? caught.message
          : `Could not load published Stack "${targetId}" from JD Edwards.`,
    }
  }
}
