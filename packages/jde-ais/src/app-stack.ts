import {
  SERVICE_VERSION_2,
  type AisCapabilities,
  type DiscoveredInput,
  type DiscoveredInputFormat,
  type DiscoveredOrchestration,
  type DiscoveredOutput,
} from './discover.ts'
import {
  parseAisFormServiceResponse,
  type AisFormServiceRequest,
  type AisFormServiceResult,
  type FormServiceActionCode,
  type FormServiceCommand,
  type FormServiceCommandType,
  type FormServiceMessage,
} from './form-service.ts'
import {
  requireAisService,
  type AISBinaryUploadPart,
  type AISServiceOptions,
  type OrchestrationClient,
  type OrchestrationFileOptions,
  type OrchestrationPayload,
} from './orchestration.ts'
import { firstDisplayString, isPlainRecord, readFiniteNumber } from './runtime.ts'
import type { BinaryFileLike } from './transport-types.ts'
import type { InputsPayload, NameValue } from '@tamesystems/jde-wire'

/**
 * AIS v2 Application Stack servlet path (`/appstack.ais`).
 *
 * @public
 */
export const APP_STACK_SERVICE: string = '/appstack.ais'

/**
 * Request payload for `executeAisAppStack`.
 *
 * @public
 */
export interface AisAppStackRequest {
  readonly action: 'open' | 'execute' | 'close'
  readonly stackId?: number | undefined
  readonly stateId?: number | undefined
  readonly rid?: string | undefined
  readonly formRequest?: AisFormServiceRequest | undefined
  readonly actionRequest?:
    | {
        readonly formOID: string
        readonly returnControlIDs?: string | undefined
        readonly formActions?: readonly FormServiceCommand[] | undefined
      }
    | undefined
}

/**
 * Normalized response returned by `executeAisAppStack`.
 *
 * @public
 */
export interface AisAppStackResult {
  readonly stackId?: number | undefined
  readonly stateId?: number | undefined
  readonly rid?: string | undefined
  readonly currentApp: string
  readonly formResult: AisFormServiceResult
  readonly raw: unknown
}

function buildAppStackPayload(request: AisAppStackRequest): Record<string, unknown> {
  const payload: Record<string, unknown> = { action: request.action }
  if (request.stackId !== undefined) {
    payload['stackId'] = request.stackId
  }
  if (request.stateId !== undefined) {
    payload['stateId'] = request.stateId
  }
  if (request.rid !== undefined) {
    payload['rid'] = request.rid
  }
  if (request.formRequest !== undefined) {
    payload['formRequest'] = request.formRequest
  }
  if (request.actionRequest !== undefined) {
    payload['actionRequest'] = request.actionRequest
  }
  return payload
}

/**
 * Executes a stateful multi-screen JD Edwards AIS Application Stack step (`/jderest/v2/appstack`).
 *
 * @public
 */
export async function executeAisAppStack(
  client: OrchestrationClient,
  request: AisAppStackRequest,
): Promise<AisAppStackResult> {
  const callService = requireAisService(client, 'Application Stack (/appstack.ais)')
  const reply = await callService(APP_STACK_SERVICE, buildAppStackPayload(request), {
    version: SERVICE_VERSION_2,
  })
  const rec = isPlainRecord(reply) ? reply : undefined
  const currentApp =
    firstDisplayString(rec, ['currentApp']) || (request.formRequest?.formName ?? '')
  const stackId = readFiniteNumber(rec?.['stackId'])
  const stateId = readFiniteNumber(rec?.['stateId'])
  const rid = firstDisplayString(rec, ['rid'])
  return {
    ...(stackId !== undefined ? { stackId } : {}),
    ...(stateId !== undefined ? { stateId } : {}),
    ...(rid !== '' ? { rid } : {}),
    currentApp,
    formResult: parseAisFormServiceResponse(reply, currentApp),
    raw: reply,
  }
}

export type {
  AISBinaryUploadPart,
  AisCapabilities,
  AisFormServiceRequest,
  AisFormServiceResult,
  AISServiceOptions,
  BinaryFileLike,
  DiscoveredInput,
  DiscoveredInputFormat,
  DiscoveredOrchestration,
  DiscoveredOutput,
  FormServiceActionCode,
  FormServiceCommand,
  FormServiceCommandType,
  FormServiceMessage,
  InputsPayload,
  NameValue,
  OrchestrationClient,
  OrchestrationFileOptions,
  OrchestrationPayload,
}
