import {
  parseStackTrustManifest,
  parseStackTrustManifestScript,
  TRUST_MANIFEST_GLOBAL,
  trustManifestToVerifyOptions,
  type StackTrustManifest,
} from '@tamesystems/rondo-host'
import {
  resolveHostTrustPolicy,
  type VerifyStackEnvelopeOptions,
} from '@tamesystems/rondo-stacks/core'

export type AndroidTrustManifestReadResult =
  | { readonly status: 'absent' }
  | { readonly status: 'ok'; readonly manifest: StackTrustManifest }
  | { readonly status: 'invalid'; readonly error: string }

export interface AndroidTrustConfiguration {
  readonly verifyOptions?: VerifyStackEnvelopeOptions | undefined
  readonly error?: string | undefined
}

export interface AndroidTrustConfigurationInput {
  readonly manifest?: StackTrustManifest | undefined
  readonly manifestError?: string | undefined
  readonly environment: string | undefined
}

/** Validates a manifest string, trust-manifest script, or parsed object using the shared format. */
export function readAndroidTrustManifest(raw: unknown): AndroidTrustManifestReadResult {
  if (raw === undefined || raw === null) {
    return { status: 'absent' }
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim()
    if (trimmed === '') {
      return { status: 'absent' }
    }
    const parsed = trimmed.includes(`globalThis.${TRUST_MANIFEST_GLOBAL}`)
      ? parseStackTrustManifestScript(trimmed)
      : parseStackTrustManifest(trimmed)
    return parsed.ok
      ? { status: 'ok', manifest: parsed.manifest }
      : { status: 'invalid', error: parsed.error }
  }
  const parsed = parseStackTrustManifest(raw)
  return parsed.ok
    ? { status: 'ok', manifest: parsed.manifest }
    : { status: 'invalid', error: parsed.error }
}

function environmentLabel(environment: string | undefined): string {
  const trimmed = environment?.trim() ?? ''
  return trimmed === '' ? 'unknown' : trimmed
}

/** Operator-facing refusal when production catalog verification has no pinned manifest. */
export function missingAndroidTrustManifestMessage(environment: string | undefined): string {
  return `The Rondo Player trust manifest is missing. A pinned Ed25519 signing key is required for environment "${environmentLabel(environment)}" before catalog stacks can open. Install a trust manifest through Android managed configuration.`
}

/**
 * Resolves the Android catalog verification policy from the embedded manifest.
 * Malformed manifests always fail closed; absent pins fail closed in production and unknown
 * environments, while explicitly non-production DV/PY environments keep their current policy.
 */
export function resolveAndroidTrustConfiguration(
  input: AndroidTrustConfigurationInput,
): AndroidTrustConfiguration {
  if (input.manifestError !== undefined) {
    return {
      error: `The Rondo Player trust manifest on this Android device is invalid: ${input.manifestError}`,
    }
  }
  if (input.manifest !== undefined) {
    return { verifyOptions: trustManifestToVerifyOptions(input.manifest) }
  }
  const policy = resolveHostTrustPolicy(input.environment)
  if (policy.requireSignature === true) {
    return { error: missingAndroidTrustManifestMessage(input.environment) }
  }
  return {}
}
