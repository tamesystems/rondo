import type { OrchestrationClient, OrchestrationPayload } from '@tamesystems/rondo-host'

import { routeAis } from './ais.ts'
import { WorldState } from './state.ts'
import { WorldRequestError, type WorldCommitDetails } from './types.ts'

export interface WorldCatalogClientOptions {
  readonly state?: WorldState | undefined
  readonly onCommit?: ((details: WorldCommitDetails) => void) | undefined
}

export interface WorldCatalogClient extends OrchestrationClient {
  readonly state: WorldState
}

/**
 * In-process OrchestrationClient backed by the World's stateful catalog/F00165 routes.
 * Reads and writes go through the same `routeAis` handlers used by browser journeys so
 * pre-publish live reads, versioned archive writes and post-publish read-backs behave alike.
 */
export function createWorldCatalogClient(
  options: WorldCatalogClientOptions = {},
): WorldCatalogClient {
  const state = options.state ?? new WorldState()
  const invoke = async (orchestration: string, payload: OrchestrationPayload): Promise<unknown> => {
    const pathname = `/jderest/orchestrator/${encodeURIComponent(orchestration)}`
    const reply = routeAis({
      method: 'POST',
      pathname,
      parsedBody: payload,
      state,
      recordCommit: (details) => {
        options.onCommit?.(details)
      },
    })
    if (reply === undefined) {
      throw new WorldRequestError(
        `World catalog client has no route for orchestration "${orchestration}".`,
      )
    }
    if (reply.status !== 200) {
      throw new WorldRequestError(
        `World catalog orchestration "${orchestration}" returned HTTP ${reply.status}.`,
      )
    }
    const body = typeof reply.body === 'string' ? reply.body : new TextDecoder().decode(reply.body)
    return JSON.parse(body) as unknown
  }
  return {
    state,
    supportsDispatchBarrier: true,
    invoke,
  }
}
