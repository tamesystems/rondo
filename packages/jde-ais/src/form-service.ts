import { SERVICE_VERSION_2 } from './discover.ts'
import {
  requireAisService,
  type AISBinaryUploadPart,
  type AISServiceOptions,
  type OrchestrationClient,
  type OrchestrationDispatchOptions,
  type OrchestrationFileOptions,
  type OrchestrationPayload,
  type TransportLockFence,
} from './orchestration.ts'
import { firstDisplayString, isPlainRecord, readDisplayString } from './runtime.ts'
import type {
  AisCapabilities,
  DiscoveredInput,
  DiscoveredInputFormat,
  DiscoveredOrchestration,
  DiscoveredOutput,
} from './discover.ts'
import type { BinaryFileLike } from './transport-types.ts'
import type { InputsPayload, NameValue } from '@tamesystems/jde-wire'

/**
 * AIS v2 Form Service servlet path (`/formservice.ais`).
 *
 * @public
 */
export const FORM_SERVICE: string = '/formservice.ais'

/**
 * Form Service CRUD action code: Read (`'R'`), Create (`'C'`), Update (`'U'`), or Delete (`'D'`).
 *
 * @public
 */
export type FormServiceActionCode = 'R' | 'C' | 'U' | 'D'

/**
 * Supported AIS Form Service action command names.
 *
 * @public
 */
export type FormServiceCommandType =
  | 'SetControlValue'
  | 'DoAction'
  | 'SetQBEValue'
  | 'SelectRow'
  | 'SelectAllRows'
  | 'UnSelectRow'
  | 'SetCheckboxValue'
  | 'SetRadioButton'
  | 'SetComboValue'

/**
 * Single action step inside an AIS Form Service `formActions` array.
 *
 * @public
 */
export interface FormServiceCommand {
  readonly command: FormServiceCommandType
  readonly controlID: string
  readonly value?: string | undefined
}

/**
 * Request payload for `callAisFormService`.
 *
 * @public
 */
export interface AisFormServiceRequest {
  readonly formName: string
  readonly version?: string | undefined
  readonly formServiceAction: FormServiceActionCode
  readonly formActions?: readonly FormServiceCommand[] | undefined
  readonly formInputs?: readonly { readonly id: string; readonly value: string }[] | undefined
  readonly returnControlIDs?: string | undefined
  readonly maxPageSize?: string | undefined
  readonly findOnEntry?: string | undefined
}

/**
 * Normalized JD Edwards form error, warning, or system error entry.
 *
 * @public
 */
export interface FormServiceMessage {
  readonly code: string
  readonly title: string
  readonly description: string
  readonly controlId?: string | undefined
}

/**
 * Normalized result returned by `callAisFormService` and `parseAisFormServiceResponse`.
 *
 * @public
 */
export interface AisFormServiceResult {
  readonly formName: string
  readonly title: string
  readonly fields: Readonly<Record<string, unknown>>
  readonly rows: readonly Readonly<Record<string, unknown>>[]
  readonly errors: readonly FormServiceMessage[]
  readonly warnings: readonly FormServiceMessage[]
  readonly sysErrors: readonly FormServiceMessage[]
  readonly raw: unknown
}

function parseSingleFormMessage(item: unknown): FormServiceMessage | undefined {
  if (!isPlainRecord(item)) {
    return undefined
  }
  const desc = firstDisplayString(item, ['DESC', 'desc', 'MESSAGE', 'message', 'TITLE'])
  const title = firstDisplayString(item, ['TITLE', 'title', 'SHORTDESC']) || desc
  if (title === '' && desc === '') {
    return undefined
  }
  const code = firstDisplayString(item, ['CODE', 'code', 'ERRORCONTROL']) || 'E1'
  const controlId = firstDisplayString(item, ['ERRORCONTROL', 'controlId'])
  return {
    code,
    title,
    description: desc || title,
    ...(controlId !== '' ? { controlId } : {}),
  }
}

function parseFormMessages(...sources: unknown[]): FormServiceMessage[] {
  const out: FormServiceMessage[] = []
  for (const raw of sources) {
    if (!Array.isArray(raw)) {
      continue
    }
    for (const item of raw) {
      const parsed = parseSingleFormMessage(item)
      if (parsed !== undefined) {
        out.push(parsed)
      }
    }
  }
  return out
}

function unwrapFormDataNode(
  reply: unknown,
  formName: string,
): { name: string; node: Record<string, unknown> } | undefined {
  if (!isPlainRecord(reply)) {
    return undefined
  }
  const directKey = `fs_${formName}`
  if (isPlainRecord(reply[directKey])) {
    return { name: formName, node: reply[directKey] }
  }
  for (const [key, val] of Object.entries(reply)) {
    if (key.startsWith('fs_') && isPlainRecord(val)) {
      return { name: key.slice(3), node: val }
    }
  }
  return undefined
}

function flattenFormRow(row: Record<string, unknown>): Record<string, unknown> {
  const flat: Record<string, unknown> = {}
  for (const [key, val] of Object.entries(row)) {
    flat[key] = isPlainRecord(val) && 'value' in val ? val['value'] : val
  }
  return flat
}

function appendGridRows(grid: unknown, rows: Record<string, unknown>[]): void {
  if (!isPlainRecord(grid) || !Array.isArray(grid['rowset'])) {
    return
  }
  for (const row of grid['rowset']) {
    if (isPlainRecord(row)) {
      rows.push(flattenFormRow(row))
    }
  }
}

function extractFormFieldsAndRows(formNode: Record<string, unknown> | undefined): {
  readonly title: string
  readonly fields: Record<string, unknown>
  readonly rows: Record<string, unknown>[]
} {
  const fields: Record<string, unknown> = {}
  const rows: Record<string, unknown>[] = []
  if (formNode === undefined) {
    return { title: '', fields, rows }
  }
  const title = readDisplayString(formNode['title'])
  const data = isPlainRecord(formNode['data']) ? formNode['data'] : undefined
  if (data === undefined) {
    return { title, fields, rows }
  }
  for (const [key, val] of Object.entries(data)) {
    if (key === 'gridData') {
      appendGridRows(val, rows)
    } else {
      fields[key] = isPlainRecord(val) && 'value' in val ? val['value'] : val
    }
  }
  return { title, fields, rows }
}

/**
 * Parses a standard AIS `fs_<formName>` Form Service or App Stack response envelope.
 *
 * @public
 */
export function parseAisFormServiceResponse(
  reply: unknown,
  requestedFormName: string,
): AisFormServiceResult {
  const form = unwrapFormDataNode(reply, requestedFormName)
  const formNode = form?.node
  const { title, fields, rows } = extractFormFieldsAndRows(formNode)
  const top = isPlainRecord(reply) ? reply : undefined
  const errors = parseFormMessages(formNode?.['errors'], top?.['errors'])
  const warnings = parseFormMessages(formNode?.['warnings'], top?.['warnings'])
  const sysErrors = parseFormMessages(formNode?.['sysErrors'], top?.['sysErrors'])
  return {
    formName: form?.name ?? requestedFormName,
    title,
    fields,
    rows,
    errors,
    warnings,
    sysErrors,
    raw: reply,
  }
}

/**
 * Executes a zero-orchestration JD Edwards AIS Form Service request (`/jderest/v2/formservice`).
 *
 * @public
 */
export async function callAisFormService(
  client: OrchestrationClient,
  request: AisFormServiceRequest,
  dispatchOptions?: OrchestrationDispatchOptions,
): Promise<AisFormServiceResult> {
  const callService = requireAisService(client, 'Form Service (/formservice.ais)')
  const formName = request.formName.trim().toUpperCase()
  const payload = {
    formName,
    formServiceAction: request.formServiceAction,
    ...(request.version ? { version: request.version.trim() } : {}),
    ...(request.formActions ? { formActions: request.formActions } : {}),
    ...(request.formInputs ? { formInputs: request.formInputs } : {}),
    ...(request.returnControlIDs ? { returnControlIDs: request.returnControlIDs } : {}),
    ...(request.maxPageSize ? { maxPageSize: request.maxPageSize } : {}),
    ...(request.findOnEntry ? { findOnEntry: request.findOnEntry } : {}),
  }
  const reply = await callService(FORM_SERVICE, payload, {
    version: SERVICE_VERSION_2,
    ...(dispatchOptions !== undefined ? dispatchOptions : {}),
  })
  return parseAisFormServiceResponse(reply, formName)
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
  OrchestrationDispatchOptions,
  OrchestrationFileOptions,
  OrchestrationPayload,
  TransportLockFence,
}
