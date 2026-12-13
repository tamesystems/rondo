import {
  SERVICE_VERSION_2,
  type AisCapabilities,
  type DiscoveredInput,
  type DiscoveredInputFormat,
  type DiscoveredOrchestration,
  type DiscoveredOutput,
} from './discover.ts'
import {
  requireAisService,
  type AISBinaryUploadPart,
  type AISServiceOptions,
  type OrchestrationClient,
  type OrchestrationFileOptions,
  type OrchestrationPayload,
} from './orchestration.ts'
import { isPlainRecord, readDisplayString } from './runtime.ts'
import type { BinaryFileLike } from './transport-types.ts'
import type { InputsPayload, NameValue } from '@tamesystems/jde-wire'

/**
 * AIS v2 Data Dictionary Jargon servlet path (`/jargonservice.ais`).
 *
 * @public
 */
export const JARGON_SERVICE: string = '/jargonservice.ais'

function readJargonLabel(item: Record<string, unknown>): string {
  const raw = readDisplayString(
    item['colTitle'] ??
      item['rowDescription'] ??
      item['description'] ??
      item['title'] ??
      item['label'],
  )
  return raw.replaceAll(/\s+/g, ' ').trim()
}

function readJargonValue(val: unknown): string {
  if (typeof val === 'string') {
    return val.trim()
  }
  return isPlainRecord(val) ? readJargonLabel(val) : ''
}

function collectJargonArray(items: readonly unknown[], labels: Record<string, string>): void {
  for (const item of items) {
    if (!isPlainRecord(item)) {
      continue
    }
    const key = readDisplayString(
      item['szDict'] ?? item['alias'] ?? item['dataItem'] ?? item['name'],
    )
    const label = readJargonLabel(item)
    if (key !== '' && label !== '') {
      labels[key.toUpperCase()] = label
    }
  }
}

function collectJargonEntries(source: unknown, labels: Record<string, string>): void {
  if (Array.isArray(source)) {
    collectJargonArray(source, labels)
    return
  }
  if (!isPlainRecord(source)) {
    return
  }
  for (const [key, val] of Object.entries(source)) {
    const label = readJargonValue(val)
    if (label !== '') {
      labels[key.toUpperCase()] = label
    }
  }
}

/**
 * Resolves human-readable JD Edwards Data Dictionary labels via `/jargonservice.ais`.
 *
 * @public
 */
export async function fetchJargonLabels(
  client: OrchestrationClient,
  aliases: readonly string[],
  systemCode = '',
): Promise<Record<string, string>> {
  const cleanAliases = [
    ...new Set(
      aliases
        .map((raw) => {
          const upper = raw.trim().toUpperCase()
          const dot = upper.lastIndexOf('.')
          const under = upper.lastIndexOf('_')
          const cut = Math.max(dot, under)
          return cut >= 0 ? upper.slice(cut + 1) : upper
        })
        .filter((alias) => /^[A-Z0-9]{2,12}$/.test(alias)),
    ),
  ]
  if (cleanAliases.length === 0) {
    return {}
  }
  const callService = requireAisService(client, 'Jargon Service (/jargonservice.ais)')
  const trimmedCode = systemCode.trim().toUpperCase()
  const payload = {
    requestedDataItems: cleanAliases.map((szDict) => ({
      szDict,
      ...(trimmedCode === '' ? {} : { systemCode: trimmedCode }),
    })),
  }
  const reply = await callService(JARGON_SERVICE, payload, { version: SERVICE_VERSION_2 })
  const labels: Record<string, string> = {}
  if (isPlainRecord(reply)) {
    collectJargonEntries(
      reply['requestedItems'] ?? reply['items'] ?? reply['labels'] ?? reply,
      labels,
    )
  }
  return labels
}

export type {
  AISBinaryUploadPart,
  AisCapabilities,
  AISServiceOptions,
  BinaryFileLike,
  DiscoveredInput,
  DiscoveredInputFormat,
  DiscoveredOrchestration,
  DiscoveredOutput,
  InputsPayload,
  NameValue,
  OrchestrationClient,
  OrchestrationFileOptions,
  OrchestrationPayload,
}
