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
const DISCOVERED_INPUT_DEPTH_MAX = 4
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
  readonly array?: readonly DiscoveredInput[] | undefined
}

/**
 * Single orchestration output field reported by `/discover.ais`.
 *
 * @public
 */
export interface DiscoveredOutput {
  readonly name: string
  readonly type?: string | undefined
  readonly title?: string | undefined
  readonly iterateOver?: string | undefined
  readonly stepName?: string | undefined
  readonly required?: boolean | undefined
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
  readonly exposeOrchInDiscovery?: boolean | undefined
  readonly exposeInputsInDiscovery?: boolean | undefined
  readonly outputs?: readonly DiscoveredOutput[] | undefined
  readonly fileInputs?: boolean | undefined
  readonly fileInputsRequired?: boolean | undefined
  readonly fileOutputs?: boolean | undefined
}

/**
 * Outcome of looking up a discovered orchestration by OMW object ID or display name.
 *
 * @public
 */
export type DiscoveredOrchestrationLookupResult =
  | { readonly status: 'found'; readonly orchestration: DiscoveredOrchestration }
  | { readonly status: 'not_found' }
  | { readonly status: 'ambiguous'; readonly matches: readonly DiscoveredOrchestration[] }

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

function parseInputArray(raw: unknown, depth: number): readonly DiscoveredInput[] | undefined {
  if (depth >= DISCOVERED_INPUT_DEPTH_MAX || !Array.isArray(raw)) {
    return undefined
  }
  const items = parseInputs(raw, depth + 1)
  return items.length > 0 ? items : undefined
}

function parseInput(entry: unknown, depth: number): DiscoveredInput | undefined {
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
  const array = parseInputArray(entry['array'], depth)
  return {
    name,
    type,
    ...(required === undefined ? {} : { required }),
    ...(array === undefined ? {} : { array }),
  }
}

function parseOutputMetadata(entry: Record<string, unknown>): Omit<DiscoveredOutput, 'name'> {
  const meta: Record<string, unknown> = {}
  for (const key of ['type', 'title', 'iterateOver', 'stepName'] as const) {
    const value = readOptionalText(entry[key])
    if (value !== undefined) {
      meta[key] = value
    }
  }
  const required = readOptionalBool(entry['required'])
  if (required !== undefined) {
    meta['required'] = required
  }
  return meta as Omit<DiscoveredOutput, 'name'>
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
  return { name, ...parseOutputMetadata(entry) }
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

function parseInputs(raw: unknown, depth = 0): DiscoveredInput[] {
  const rawInputs = Array.isArray(raw) ? raw.slice(0, DISCOVERED_INPUTS_MAX) : []
  const inputs: DiscoveredInput[] = []
  const seenInputs = new Set<string>()
  for (const item of rawInputs) {
    const parsed = parseInput(item, depth)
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
    'exposeOrchInDiscovery',
    'exposeInputsInDiscovery',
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

function discoveredDedupeKey(orchestration: DiscoveredOrchestration): string {
  return orchestration.omwObjectName !== undefined
    ? `omw:${orchestration.omwObjectName}`
    : `name:${orchestration.name}`
}

function compareCodePoint(left: string, right: string): number {
  if (left < right) {
    return -1
  }
  if (left > right) {
    return 1
  }
  return 0
}

function compareDiscoveredOrchestrations(
  left: DiscoveredOrchestration,
  right: DiscoveredOrchestration,
): number {
  const byName = left.name.localeCompare(right.name, 'en', {
    numeric: true,
    sensitivity: 'base',
  })
  if (byName !== 0) {
    return byName
  }
  const leftOmw = left.omwObjectName ?? ''
  const rightOmw = right.omwObjectName ?? ''
  const byOmw = leftOmw.localeCompare(rightOmw, 'en', {
    numeric: true,
    sensitivity: 'base',
  })
  if (byOmw !== 0) {
    return byOmw
  }
  const byOmwExact = compareCodePoint(leftOmw, rightOmw)
  if (byOmwExact !== 0) {
    return byOmwExact
  }
  return compareCodePoint(left.name, right.name)
}

/**
 * Normalizes a `/discover.ais` reply into sorted, deduplicated orchestration descriptors.
 *
 * Distinct `omwObjectName` entries are preserved even when multiple orchestrations share
 * the same display `name`; deduplication falls back to `name` only when `omwObjectName`
 * is absent.
 *
 * @public
 */
export function parseDiscoverResponse(response: unknown): DiscoveredOrchestration[] {
  const entries = extractOrchestrationList(response).slice(0, DISCOVERED_ORCHESTRATIONS_MAX)
  const byKey = new Map<string, DiscoveredOrchestration>()
  for (const entry of entries) {
    const parsed = parseOrchestration(entry)
    if (parsed !== undefined) {
      const key = discoveredDedupeKey(parsed)
      if (!byKey.has(key)) {
        byKey.set(key, parsed)
      }
    }
  }
  return [...byKey.values()].sort(compareDiscoveredOrchestrations)
}

function toLookupResult(
  matches: readonly DiscoveredOrchestration[],
): DiscoveredOrchestrationLookupResult {
  if (matches.length === 1) {
    const first = matches[0]
    if (first !== undefined) {
      return { status: 'found', orchestration: first }
    }
  }
  if (matches.length > 1) {
    return { status: 'ambiguous', matches }
  }
  return { status: 'not_found' }
}

/**
 * Resolves a single orchestration from a discovered list without silently picking an
 * arbitrary entry when multiple orchestrations share a display `name`.
 *
 * When `query.omwObjectName` is non-empty, lookup matches strictly by `omwObjectName` and
 * does not fall back to `query.name`.
 *
 * @public
 */
export function resolveDiscoveredOrchestration(
  orchestrations: readonly DiscoveredOrchestration[],
  query: { readonly omwObjectName?: string | undefined; readonly name?: string | undefined },
): DiscoveredOrchestrationLookupResult {
  const omwObjectName = readText(query.omwObjectName)
  if (omwObjectName !== '') {
    return toLookupResult(orchestrations.filter((item) => item.omwObjectName === omwObjectName))
  }
  const name = readText(query.name)
  if (name !== '') {
    return toLookupResult(orchestrations.filter((item) => item.name === name))
  }
  return { status: 'not_found' }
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
