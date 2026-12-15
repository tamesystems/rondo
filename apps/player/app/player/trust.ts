import { readStackTrustManifestGlobal, trustManifestToVerifyOptions } from '@tamesystems/rondo-host'
import type { VerifyStackEnvelopeOptions } from '@tamesystems/rondo-stacks'

export interface PlayerTrustConfiguration {
  readonly verifyOptions?: VerifyStackEnvelopeOptions | undefined
  readonly error?: string | undefined
}

/**
 * Reads the trust manifest embedded by Classic Page packaging before the Player boots.
 * Absent pins stay absent (production fails closed); malformed pins return an operator error.
 */
export function readPlayerTrustConfiguration(
  scope: Readonly<Record<string, unknown>> = globalThis as unknown as Readonly<
    Record<string, unknown>
  >,
): PlayerTrustConfiguration {
  const result = readStackTrustManifestGlobal(scope)
  if (result.status === 'absent') {
    return {}
  }
  if (result.status === 'invalid') {
    return {
      error: `The Rondo Player trust manifest in this Classic Page package is invalid: ${result.error}`,
    }
  }
  return { verifyOptions: trustManifestToVerifyOptions(result.manifest) }
}
