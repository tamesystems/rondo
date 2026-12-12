// Optional EnterpriseOne orchestration & capability discovery via `/discover.ais` and `/capabilities.ais`.
// Stacks never require discovery to run; when available, this normalizes what EnterpriseOne
// returns into typed descriptors for starter-card generation, preflight validation, and authoring.

/** Service constants matching live JAS `top.AISProxy` and Oracle's `e1pagehelper.js`. */
export const DISCOVER_SERVICE = '/discover.ais'
export const CAPABILITIES_SERVICE = '/capabilities.ais'
export const DATA_SERVICE = '/dataservice.ais'
export const DATA_SERVICE_NEXT = '/dataservice/next.ais'
export const JARGON_SERVICE = '/jargonservice.ais'
export const WATCHLIST_SERVICE = '/watchlist.ais'
export const WIDGET_DISCOVERY_SERVICE = '/widget/discover.ais'
export const WIDGET_EXECUTE_SERVICE = '/widget.ais'
export const SERVICE_VERSION_2 = 'v2'
export const SERVICE_VERSION_3 = 'v3'

/** Upper bound on discovered orchestrations so a malformed reply can't stall the page. */
const DISCOVERED_ORCHESTRATIONS_MAX = 2_000
const DISCOVERED_INPUTS_MAX = 200
const DISCOVERED_OUTPUTS_MAX = 200
const CAPABILITIES_MAX = 500

export type DiscoveredInputFormat = 'JDE Standard' | 'Generic' | 'Cloud IoT' | (string & {})

export interface DiscoveredInput {
  readonly name: string
  readonly type: string
  readonly required?: boolean | undefined
}

export interface DiscoveredOutput {
  readonly name: string
  readonly type?: string | undefined
}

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

export interface AISCapabilities {
  readonly aisVersion?: string | undefined
  readonly keepJasSessionOpen?: boolean | undefined
  readonly capabilities: readonly string[]
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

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
  if (!isRecord(entry)) {
    return undefined
  }
  const name = readText(entry.name)
  if (name === '') {
    return undefined
  }
  const type = readText(entry.type) || 'String'
  const required = readOptionalBool(entry.required)
  return required === undefined ? { name, type } : { name, type, required }
}

function parseOutput(entry: unknown): DiscoveredOutput | undefined {
  if (typeof entry === 'string') {
    const name = entry.trim()
    return name === '' ? undefined : { name }
  }
  if (!isRecord(entry)) {
    return undefined
  }
  const name = readText(entry.name)
  if (name === '') {
    return undefined
  }
  const type = readOptionalText(entry.type)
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
  const outputs = parseOutputs(entry.outputs)
  if (outputs !== undefined) {
    meta.outputs = outputs
  }
  return meta as Partial<DiscoveredOrchestration>
}

function parseOrchestration(entry: unknown): DiscoveredOrchestration | undefined {
  if (!isRecord(entry)) {
    return undefined
  }
  const name = readText(entry.name)
  if (name === '') {
    return undefined
  }
  const description = readText(entry.description)
  const rawFormat = readText(entry.inputFormat)
  return {
    name,
    description,
    inputFormat: rawFormat === '' ? undefined : rawFormat,
    inputs: parseInputs(entry.inputs),
    ...parseOrchestrationMetadata(entry),
  }
}

function extractOrchestrationList(response: unknown): readonly unknown[] {
  if (Array.isArray(response)) {
    return response
  }
  if (!isRecord(response)) {
    return []
  }
  if (Array.isArray(response.orchestrations)) {
    return response.orchestrations
  }
  if (Array.isArray(response.services)) {
    return response.services
  }
  return []
}

/** Normalizes a `/discover.ais` reply into sorted, deduplicated orchestration descriptors. */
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
  if (isRecord(entry)) {
    return readText(entry.name)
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

/** Normalizes an AIS `/capabilities.ais` reply into typed release and capability flags. */
export function parseCapabilitiesResponse(response: unknown): AISCapabilities {
  if (!isRecord(response)) {
    return { capabilities: [] }
  }
  const aisVersion = readOptionalText(response.aisVersion)
  const keepJasSessionOpen = readOptionalBool(response.keepJasSessionOpen)
  const rawList = Array.isArray(response.capabilityList)
    ? response.capabilityList
    : response.capabilities
  return {
    ...(aisVersion === undefined ? {} : { aisVersion }),
    ...(keepJasSessionOpen === undefined ? {} : { keepJasSessionOpen }),
    capabilities: extractCapabilityNames(rawList),
  }
}
