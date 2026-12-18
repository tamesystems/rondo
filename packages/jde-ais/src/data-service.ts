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
import { isPlainRecord, parseQueryString, readDisplayString } from './runtime.ts'
import type { BinaryFileLike } from './transport-types.ts'
import type { InputsPayload, NameValue } from '@tamesystems/jde-wire'

/**
 * AIS v2 Data Service browse/aggregation servlet path (`/dataservice.ais`).
 *
 * @public
 */
export const DATA_SERVICE: string = '/dataservice.ais'

/**
 * AIS v2 Data Service cursor pagination servlet path (`/dataservice/next.ais`).
 *
 * @public
 */
export const DATA_SERVICE_NEXT: string = '/dataservice/next.ais'

function findNextLinkInArray(links: unknown): string | undefined {
  if (!Array.isArray(links)) {
    return undefined
  }
  for (const item of links) {
    if (!isPlainRecord(item)) {
      continue
    }
    const rel = readDisplayString(item['rel']).toLowerCase()
    const href = readDisplayString(item['href'])
    if (href !== '' && (rel === 'next' || rel === '')) {
      return href
    }
  }
  return undefined
}

/**
 * Extracts an AIS Data Service or App Stack `next` pagination cursor link from a reply.
 *
 * @public
 */
export function extractNextPageHref(reply: unknown): string | undefined {
  if (!isPlainRecord(reply)) {
    return undefined
  }
  const topLink = findNextLinkInArray(reply['links'])
  if (topLink !== undefined) {
    return topLink
  }
  for (const val of Object.values(reply)) {
    if (!isPlainRecord(val)) {
      continue
    }
    const nested = findNextLinkInArray(val['links'])
    if (nested !== undefined) {
      return nested
    }
    if (isPlainRecord(val['data'])) {
      const dataLink = findNextLinkInArray(val['data']['links'])
      if (dataLink !== undefined) {
        return dataLink
      }
    }
  }
  return undefined
}

/**
 * Fetches the next page of an AIS v2 Data Service cursor via `/dataservice/next.ais`.
 *
 * @public
 */
export async function fetchDataServiceNextPage(
  client: OrchestrationClient,
  nextHref: string,
): Promise<unknown> {
  const callService = requireAisService(client, 'Data Service Next (/dataservice/next.ais)')
  const [href = ''] = nextHref.trim().split('#', 1)
  const queryStart = href.indexOf('?')
  const parameter = /^[^=/?&:\s]+=/
  const query = parameter.test(href) ? href : href.slice(queryStart + 1)
  if (!query.split('&').every((pair) => parameter.test(pair))) {
    throw new Error('The next-page link has no valid query.')
  }
  const inputs = parseQueryString(query)
  for (const key of ['token', 'deviceName', 'environment', 'role']) {
    delete inputs[key]
  }
  return callService(DATA_SERVICE_NEXT, inputs, {
    version: SERVICE_VERSION_2,
    method: 'GET',
  })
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
