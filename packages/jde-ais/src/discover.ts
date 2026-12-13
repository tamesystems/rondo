import { isPlainRecord } from './runtime.ts'

/**
 * AIS discovery servlet path matching live JAS `top.AISProxy` and direct `/jderest/discover`.
 *
 * @public
 */
export const DISCOVER_SERVICE: string = '/discover.ais'

/**
 * AIS capabilities servlet path matching live JAS `top.AISProxy` and `/jderest/v2/defaultconfig`.
 *
 * @public
 */
export const CAPABILITIES_SERVICE: string = '/capabilities.ais'

/**
 * AIS REST API v2 service version identifier.
 *
 * @public
 */
export const SERVICE_VERSION_2: string = 'v2'

/**
 * AIS REST API v3 service version identifier.
 *
 * @public
 */
export const SERVICE_VERSION_3: string = 'v3'

const DISCOVERED_ORCHESTRATIONS_MAX = 2_000
const DISCOVERED_INPUTS_MAX = 200
const DISCOVERED_OUTPUTS_MAX = 200
const CAPABILITIES_MAX = 500

/**
 * Input format reported by EnterpriseOne `/discover.ais`.
 *
 * @public
 */
export type DiscoveredInputFormat = 'JDE Standard' | 'Generic' | 'Cloud IoT' | (string & {})

/**
 * Single orchestration input parameter reported by `/discover.ais`.
 *
 * @public
 */
export interface DiscoveredInput {
  readonly name: string
  readonly type: string
  readonly required?: boolean | undefined
}

/**
 * Single orchestration output field reported by `/discover.ais`.
 *
 * @public
 */
export interface DiscoveredOutput {
  readonly name: string
  readonly type?: string | undefined
}

/**
 * Normalized descriptor of a published JD Edwards orchestration returned by `/discover.ais`.
 *
 * @public
 */
export interface DiscoveredOrchestration {
  readonly name: string
  readonly description: string
  readonly inputFormat: DiscoveredInputFormat | undefined
  readonly inputs: readonly DiscoveredInput[]
  readonly omwObjectName?: string | undefined
  readonly udoGroup?: string | undefined
  readonly version?: string | undefined
  readonly scheduleUDOName?: string | undefined
  readonly containsContinueOnError?: boolean | undefined
  readonly outputs?: readonly DiscoveredOutput[] | undefined
  readonly fileInputs?: boolean | undefined
  readonly fileInputsRequired?: boolean | undefined
  readonly fileOutputs?: boolean | undefined
}

/**
 * Normalized AIS server release and capability flags returned by `/capabilities.ais`.
 *
 * @public
 */
export interface AisCapabilities {
  readonly aisVersion?: string | undefined
  readonly keepJasSessionOpen?: boolean | undefined
  readonly capabilities: readonly string[]
}

/**
 * Alias for `AisCapabilities` preserved for compatibility with existing callers.
 *
 * @public
 */
export type AISCapabilities = AisCapabilities

function readText(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function readOptionalText(value: unknown): string | undefined {
  const text = readText(value)
  return text === '' ? undefined : text
}

function readOptionalBool(value: unknown): boolean | undefined {
  return typeof value === 'boolean' ? value : undefined
}

function parseInput(entry: unknown): DiscoveredInput | undefined {
  if (typeof entry === 'string') {
    const name = entry.trim()
    return name === '' ? undefined : { name, type: 'String' }
  }
  if (!isPlainRecord(entry)) {
    return undefined
  }
  const name = readText(entry['name'])
  if (name === '') {
    return undefined
  }
  const type = readText(entry['type']) || 'String'
  const required = readOptionalBool(entry['required'])
  return required === undefined ? { name, type } : { name, type, required }
}

function parseOutput(entry: unknown): DiscoveredOutput | undefined {
  if (typeof entry === 'string') {
    const name = entry.trim()
    return name === '' ? undefined : { name }
  }
  if (!isPlainRecord(entry)) {
    return undefined
  }
  const name = readText(entry['name'])
  if (name === '') {
    return undefined
  }
  const type = readOptionalText(entry['type'])
  return type === undefined ? { name } : { name, type }
}

function parseOutputs(raw: unknown): readonly DiscoveredOutput[] | undefined {
  if (!Array.isArray(raw)) {
    return undefined
  }
  const outputs: DiscoveredOutput[] = []
  const seen = new Set<string>()
  for (const item of raw.slice(0, DISCOVERED_OUTPUTS_MAX)) {
    const parsed = parseOutput(item)
    if (parsed !== undefined && !seen.has(parsed.name)) {
      seen.add(parsed.name)
      outputs.push(parsed)
    }
  }
  return outputs.length > 0 ? outputs : undefined
}

function parseInputs(raw: unknown): DiscoveredInput[] {
  const rawInputs = Array.isArray(raw) ? raw.slice(0, DISCOVERED_INPUTS_MAX) : []
  const inputs: DiscoveredInput[] = []
  const seenInputs = new Set<string>()
  for (const item of rawInputs) {
    const parsed = parseInput(item)
    if (parsed !== undefined && !seenInputs.has(parsed.name)) {
      seenInputs.add(parsed.name)
      inputs.push(parsed)
    }
  }
  return inputs
}

function parseOrchestrationMetadata(
  entry: Record<string, unknown>,
): Partial<DiscoveredOrchestration> {
  const meta: Record<string, unknown> = {}
  for (const key of ['omwObjectName', 'udoGroup', 'version', 'scheduleUDOName'] as const) {
    const val = readOptionalText(entry[key])
    if (val !== undefined) {
      meta[key] = val
    }
  }
  for (const key of [
    'containsContinueOnError',
    'fileInputs',
    'fileInputsRequired',
    'fileOutputs',
  ] as const) {
    const val = readOptionalBool(entry[key])
    if (val !== undefined) {
      meta[key] = val
    }
  }
  const outputs = parseOutputs(entry['outputs'])
  if (outputs !== undefined) {
    meta['outputs'] = outputs
  }
  return meta as Partial<DiscoveredOrchestration>
}

function parseOrchestration(entry: unknown): DiscoveredOrchestration | undefined {
  if (!isPlainRecord(entry)) {
    return undefined
  }
  const name = readText(entry['name'])
  if (name === '') {
    return undefined
  }
  const description = readText(entry['description'])
  const rawFormat = readText(entry['inputFormat'])
  return {
    name,
    description,
    inputFormat: rawFormat === '' ? undefined : rawFormat,
    inputs: parseInputs(entry['inputs']),
    ...parseOrchestrationMetadata(entry),
  }
}

function extractOrchestrationList(response: unknown): readonly unknown[] {
  if (Array.isArray(response)) {
    return response
  }
  if (!isPlainRecord(response)) {
    return []
  }
  if (Array.isArray(response['orchestrations'])) {
    return response['orchestrations']
  }
  if (Array.isArray(response['services'])) {
    return response['services']
  }
  return []
}

/**
 * Normalizes a `/discover.ais` reply into sorted, deduplicated orchestration descriptors.
 *
 * @public
 */
export function parseDiscoverResponse(response: unknown): DiscoveredOrchestration[] {
  const entries = extractOrchestrationList(response).slice(0, DISCOVERED_ORCHESTRATIONS_MAX)
  const byName = new Map<string, DiscoveredOrchestration>()
  for (const entry of entries) {
    const parsed = parseOrchestration(entry)
    if (parsed !== undefined && !byName.has(parsed.name)) {
      byName.set(parsed.name, parsed)
    }
  }
  return [...byName.values()].sort((left, right) =>
    left.name.localeCompare(right.name, 'en', { numeric: true, sensitivity: 'base' }),
  )
}

function readCapabilityName(entry: unknown): string {
  if (typeof entry === 'string') {
    return entry.trim()
  }
  if (isPlainRecord(entry)) {
    return readText(entry['name'])
  }
  return ''
}

function extractCapabilityNames(raw: unknown): string[] {
  if (!Array.isArray(raw)) {
    return []
  }
  const names: string[] = []
  const seen = new Set<string>()
  for (const entry of raw.slice(0, CAPABILITIES_MAX)) {
    const name = readCapabilityName(entry)
    if (name !== '' && !seen.has(name)) {
      seen.add(name)
      names.push(name)
    }
  }
  return names
}

/**
 * Normalizes an AIS `/capabilities.ais` reply into typed release and capability flags.
 *
 * @public
 */
export function parseCapabilitiesResponse(response: unknown): AisCapabilities {
  if (!isPlainRecord(response)) {
    return { capabilities: [] }
  }
  const aisVersion = readOptionalText(response['aisVersion'])
  const keepJasSessionOpen = readOptionalBool(response['keepJasSessionOpen'])
  const rawList = Array.isArray(response['capabilityList'])
    ? response['capabilityList']
    : response['capabilities']
  return {
    ...(aisVersion === undefined ? {} : { aisVersion }),
    ...(keepJasSessionOpen === undefined ? {} : { keepJasSessionOpen }),
    capabilities: extractCapabilityNames(rawList),
  }
}
