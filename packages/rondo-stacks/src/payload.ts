import { DATA_SERVICE, toInputs, type OrchestrationPayload } from '@tamesystems/rondo-host'

import { formatDisplayValue } from './eval.ts'
import { measureUtf8Bytes } from './prepared-dispatch.ts'
import type { DataServiceQuerySpec, OrchestrationBinding } from './spec.ts'

// Shared JD Edwards AIS orchestration payload builder supporting:
// - `inputs`: Oracle's standard `{ inputs: [{ name, value }] }` string tuples
// - `generic`: raw JSON object body
// - `repeating`: header `inputs` + `detailInputs: [{ name, repeatingInputs: [{ inputs }] }]`
// - Direct AIS v2 Data Service (`/dataservice.ais` + `version: 'v2'`) read-only table/view queries

export const AIS_DATA_SERVICE = DATA_SERVICE

const DEFAULT_DETAIL_NAME = 'GridData'
const DEFAULT_DATASERVICE_MAX_ROWS = 100

function encodeTypedTuple(name: string, value: unknown): { name: string; value: unknown } {
  if (typeof value === 'number' || typeof value === 'boolean') {
    return { name, value }
  }
  return { name, value: formatDisplayValue(value) }
}

function encodeTypedTuples(
  record: Readonly<Record<string, unknown>>,
): { name: string; value: unknown }[] {
  return Object.entries(record).map(([name, value]) => encodeTypedTuple(name, value))
}

function asPlainRecord(value: unknown): Record<string, unknown> {
  if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
    return value as Record<string, unknown>
  }
  return {}
}

/** Formats resolved header inputs and optional detail rows into an AIS orchestration payload. */
export function buildOrchestrationPayload(
  binding: OrchestrationBinding,
  headerInputs: Readonly<Record<string, unknown>>,
  repeatingRows?: readonly Readonly<Record<string, unknown>>[],
): OrchestrationPayload {
  if (binding.inputFormat === 'generic') {
    return { ...headerInputs }
  }
  if (binding.inputFormat === 'repeating') {
    const detailName =
      binding.detailName !== undefined && binding.detailName.trim() !== ''
        ? binding.detailName.trim()
        : DEFAULT_DETAIL_NAME
    const rows = (repeatingRows ?? []).map((row) => ({
      inputs: encodeTypedTuples(asPlainRecord(row)),
    }))
    return {
      inputs: encodeTypedTuples(headerInputs),
      detailInputs: [{ name: detailName, repeatingInputs: rows }],
    }
  }
  const stringInputs: Record<string, string> = {}
  for (const [key, value] of Object.entries(headerInputs)) {
    stringInputs[key] = formatDisplayValue(value)
  }
  return toInputs(stringInputs)
}

function qualifyDataServiceColumn(targetName: string, field: string): string {
  const cleanField = field.trim().toUpperCase()
  return cleanField.includes('.') ? cleanField : `${targetName}.${cleanField}`
}

function buildDataServiceConditions(
  targetName: string,
  spec: DataServiceQuerySpec,
  resolvedInputs: Readonly<Record<string, unknown>>,
): Record<string, unknown>[] {
  const conditions: Record<string, unknown>[] = []
  for (const cond of spec.queryConditions ?? []) {
    if (cond.field.trim() === '') {
      continue
    }
    const raw = resolvedInputs[cond.valueInput] ?? cond.defaultValue
    // Preserve explicit single-space JDE UDC codes (for example 41/L ' ' = Released).
    const isExplicitSpace = typeof raw === 'string' && raw.length > 0 && raw.trim() === ''
    const text = isExplicitSpace ? ' ' : formatDisplayValue(raw).trim()
    if (text === '') {
      continue
    }
    conditions.push({
      controlId: qualifyDataServiceColumn(targetName, cond.field),
      operator: cond.operator,
      value: [{ content: text, specialValueId: 'LITERAL' }],
    })
  }
  return conditions
}

export interface RepeatingPayloadLimitCheck {
  readonly ok: boolean
  readonly payloadBytes: number
  readonly reason?: string | undefined
}

/**
 * Validates optional row-count (`maxRows` / `binding.maxRepeatingRows`) and final serialized
 * UTF-8 payload byte limits (`maxBytes` / `binding.maxPayloadBytes`) BEFORE checkpointing or sending.
 */
export function validateRepeatingPayloadLimits(options: {
  readonly binding: OrchestrationBinding
  readonly payload: unknown
  readonly rowCount?: number | undefined
  readonly maxRows?: number | undefined
  readonly maxBytes?: number | undefined
}): RepeatingPayloadLimitCheck {
  const payloadBytes = measureUtf8Bytes(options.payload)
  const effectiveMaxRows = options.maxRows ?? options.binding.maxRepeatingRows
  if (
    effectiveMaxRows !== undefined &&
    effectiveMaxRows > 0 &&
    options.rowCount !== undefined &&
    options.rowCount > effectiveMaxRows
  ) {
    return {
      ok: false,
      payloadBytes,
      reason: `Request contains ${options.rowCount} detail rows, exceeding the ${effectiveMaxRows}-row limit for "${options.binding.label}". Split the batch before posting.`,
    }
  }
  const effectiveMaxBytes = options.maxBytes ?? options.binding.maxPayloadBytes
  if (
    effectiveMaxBytes !== undefined &&
    effectiveMaxBytes > 0 &&
    payloadBytes > effectiveMaxBytes
  ) {
    return {
      ok: false,
      payloadBytes,
      reason: `Serialized request payload is ${payloadBytes.toLocaleString('en-US')} bytes, exceeding the ${effectiveMaxBytes.toLocaleString('en-US')}-byte limit for "${options.binding.label}". Split the batch before posting.`,
    }
  }
  return { ok: true, payloadBytes }
}

/** Builds an official Oracle AIS v2 `/dataservice.ais` read-only BROWSE request for a JDE table or view. */
export function buildDataServicePayload(
  spec: DataServiceQuerySpec,
  resolvedInputs: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  const targetName = spec.targetName.trim().toUpperCase()
  const conditions = buildDataServiceConditions(targetName, spec, resolvedInputs)
  const orderBy = (spec.orderBy ?? [])
    .filter((entry) => entry.field.trim() !== '')
    .map((entry) => ({
      column: qualifyDataServiceColumn(targetName, entry.field),
      direction: entry.direction,
    }))
  const query: Record<string, unknown> = {}
  if (conditions.length > 0) {
    query.matchType = spec.matchType ?? 'MATCH_ALL'
    query.condition = conditions
  }
  if (orderBy.length > 0) {
    query.orderBy = orderBy
  }
  return {
    targetName,
    targetType: spec.targetType,
    dataServiceType: 'BROWSE',
    outputType: 'GRID_DATA',
    enableNextPageProcessing: true,
    findOnEntry: 'TRUE',
    maxPageSize: String(spec.maxPageSize ?? DEFAULT_DATASERVICE_MAX_ROWS),
    ...(spec.returnControlIDs?.trim() ? { returnControlIDs: spec.returnControlIDs.trim() } : {}),
    ...(Object.keys(query).length > 0 ? { query } : {}),
  }
}
