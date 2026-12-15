import type { StackSpec } from '@tamesystems/rondo-stacks/core'

export type EmittedEnvelopeFormat = 'unsigned' | 'hmac-v1' | 'ed25519-v2' | 'malformed'

export interface ClassifiedEmission {
  readonly format: EmittedEnvelopeFormat
  readonly algorithm?: string | undefined
  readonly keyId?: string | undefined
  readonly environment?: string | undefined
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function readString(record: Record<string, unknown>, key: string): string | undefined {
  const value = record[key]
  return typeof value === 'string' ? value : undefined
}

export function classifyStackEmission(serialized: string): ClassifiedEmission {
  let raw: unknown
  try {
    raw = JSON.parse(serialized) as unknown
  } catch {
    return { format: 'malformed' }
  }
  if (!isRecord(raw)) {
    return { format: 'malformed' }
  }
  const format = readString(raw, 'format')
  if (format === 'e1-signed-stack-v1') {
    return {
      format: 'hmac-v1',
      algorithm: readString(raw, 'algorithm'),
      keyId: readString(raw, 'keyId'),
      environment: readString(raw, 'environment'),
    }
  }
  if (format === 'e1-signed-stack-v2') {
    return {
      format: 'ed25519-v2',
      algorithm: readString(raw, 'algorithm'),
      keyId: readString(raw, 'keyId'),
      environment: readString(raw, 'environment'),
    }
  }
  if (isRecord(raw['meta']) && Array.isArray(raw['cards'])) {
    return { format: 'unsigned' }
  }
  return { format: 'malformed' }
}

export function describeEmissionFormat(emission: ClassifiedEmission): string {
  const algorithm = emission.algorithm === undefined ? '' : ` (${emission.algorithm})`
  const keyId = emission.keyId === undefined ? '' : ` keyId=${emission.keyId}`
  return `${emission.format}${algorithm}${keyId}`
}

/** Builds a structurally valid v2 envelope with an intentionally unverified dummy signature. */
export function makeUnverifiedV2Envelope(
  spec: StackSpec,
  options?: { readonly keyId?: string; readonly environment?: string },
): Record<string, unknown> {
  return {
    format: 'e1-signed-stack-v2',
    version: '1.0.0',
    ...(options?.environment === undefined ? {} : { environment: options.environment }),
    signedAt: '2026-12-15T00:00:00.000Z',
    algorithm: 'Ed25519',
    keyId: options?.keyId ?? 'unknown-key',
    signature: '00'.repeat(64),
    spec,
  }
}

/** Builds a structurally valid legacy v1 HMAC envelope with a deliberately dummy signature. */
export function makeLegacyHmacEnvelope(
  spec: StackSpec,
  environment: string,
  keyId = 'pd-key',
): Record<string, unknown> {
  return {
    format: 'e1-signed-stack-v1',
    version: '1.0.0',
    environment,
    signedAt: '2026-12-15T00:00:00.000Z',
    algorithm: 'HMAC-SHA256',
    keyId,
    signature: '00'.repeat(32),
    spec,
  }
}
