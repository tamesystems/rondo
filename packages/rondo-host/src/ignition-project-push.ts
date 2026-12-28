import { OutcomeUnknownError } from '@tamesystems/jde-ais'
import { JdeConfigurationError } from '@tamesystems/jde-wire'

// Direct Ignition 8.3 OpenAPI REST project import transport.
// Dispatched through `@tamesystems/rondo-stacks`'s durable claiming gateway (`durable-write-capability.ts`).

export interface IgnitionGatewayPushOptions {
  readonly gatewayUrl: string
  readonly apiToken: string
  readonly projectName: string
  readonly zipBytes: Uint8Array
  readonly allowInsecureHttp?: boolean | undefined
  /** Verifies the imported project is present via Gateway readback (defaults to `true`). */
  readonly verifyReadback?: boolean | undefined
  readonly fetch?: typeof globalThis.fetch | undefined
}

export interface IgnitionGatewayPushResult {
  readonly gatewayUrl: string
  readonly projectName: string
  readonly statusCode: number
  readonly byteLength: number
  readonly verifiedReadback: boolean
}

function tryParseJsonObject(rawText: string): Record<string, unknown> | undefined {
  const trimmed = rawText.trim()
  if (!trimmed.startsWith('{')) {
    return undefined
  }
  try {
    const parsed: unknown = JSON.parse(trimmed)
    return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : undefined
  } catch {
    return undefined
  }
}

function assertIgnitionPushBodyClean(rawText: string, projectName: string): void {
  const rec = tryParseJsonObject(rawText)
  if (rec === undefined) {
    return
  }
  const status = typeof rec['status'] === 'string' ? rec['status'].trim().toUpperCase() : ''
  const errorText = typeof rec['error'] === 'string' ? rec['error'].trim() : ''
  const hasErrors =
    rec['success'] === false ||
    status === 'ERROR' ||
    status === 'FAILED' ||
    errorText !== '' ||
    (Array.isArray(rec['errors']) && rec['errors'].length > 0)
  if (hasErrors) {
    throw new Error(
      errorText || `Ignition Gateway reported an import failure for "${projectName}".`,
    )
  }
}

async function verifyIgnitionProjectReadback(options: {
  readonly fetcher: typeof globalThis.fetch
  readonly cleanUrl: string
  readonly token: string
  readonly projectName: string
}): Promise<void> {
  const findEndpoint = `${options.cleanUrl}/data/api/v1/projects/find/${encodeURIComponent(options.projectName)}`
  const readback = await options.fetcher(findEndpoint, {
    method: 'GET',
    headers: {
      Accept: 'application/json',
      'X-Ignition-API-Token': options.token,
    },
  })
  if (!readback.ok) {
    throw new OutcomeUnknownError(
      `Ignition Gateway accepted the upload, but readback verification for "${options.projectName}" failed (HTTP ${readback.status}). Check the Gateway before retrying.`,
    )
  }
  const text = (await readback.text().catch(() => '')).trim()
  assertIgnitionPushBodyClean(text, options.projectName)
  if (text.startsWith('{')) {
    try {
      const rec = JSON.parse(text) as Record<string, unknown>
      if (typeof rec['name'] === 'string' && rec['name'].trim() !== options.projectName) {
        throw new OutcomeUnknownError(
          `Ignition Gateway readback returned project "${rec['name'].trim()}" instead of "${options.projectName}".`,
        )
      }
    } catch (caught: unknown) {
      if (caught instanceof Error && caught.message.includes('readback returned project')) {
        throw caught
      }
    }
  }
}

/**
 * Pushes a baked Ignition 8.3 Perspective Project `.zip` directly to an Ignition 8.3 Gateway
 * via its OpenAPI REST API using an RBAC API token (`X-Ignition-API-Token`), validating the
 * reply payload and confirming presence via Gateway readback.
 */
export async function pushIgnitionProjectToGateway(
  options: IgnitionGatewayPushOptions,
): Promise<IgnitionGatewayPushResult> {
  const cleanUrl = options.gatewayUrl.trim().replace(/\/+$/, '')
  if (
    !cleanUrl.startsWith('https://') &&
    !(options.allowInsecureHttp && cleanUrl.startsWith('http://'))
  ) {
    throw new JdeConfigurationError(
      'Ignition Gateway URL must use https:// (set allowInsecureHttp only on non-prod dev Gateways).',
    )
  }
  const token = options.apiToken.trim()
  if (token === '') {
    throw new JdeConfigurationError(
      'An Ignition 8.3 RBAC API token (IGNITION_API_TOKEN) is required to push projects.',
    )
  }
  const cleanProjectName = options.projectName.trim()
  if (cleanProjectName === '') {
    throw new JdeConfigurationError('Ignition project name is required to push projects.')
  }
  const fetcher = options.fetch ?? globalThis.fetch
  const endpoint = `${cleanUrl}/data/api/v1/projects/import/${encodeURIComponent(cleanProjectName)}`
  const bodyBytes = new Uint8Array(options.zipBytes)
  const response = await fetcher(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/zip',
      'X-Ignition-API-Token': token,
    },
    body: bodyBytes,
  })
  const rawBody = await response.text().catch(() => '')
  if (!response.ok) {
    const snippet = rawBody.trim().slice(0, 200)
    throw new Error(
      `Ignition 8.3 REST push failed (HTTP ${response.status}): ${snippet || response.statusText}`,
    )
  }
  assertIgnitionPushBodyClean(rawBody, cleanProjectName)
  const verifyReadback = options.verifyReadback !== false
  if (verifyReadback) {
    await verifyIgnitionProjectReadback({
      fetcher,
      cleanUrl,
      token,
      projectName: cleanProjectName,
    })
  }
  return {
    gatewayUrl: cleanUrl,
    projectName: cleanProjectName,
    statusCode: response.status,
    byteLength: options.zipBytes.byteLength,
    verifiedReadback: verifyReadback,
  }
}
