import {
  extractJdeGridRows,
  GRID_ROWS_MAX,
  type InputsPayload,
  type JdeBrowseGrid,
  type JdeOperation,
  type JdeOperationEffect,
  type JdeWireEncoding,
  type NameValue,
  type StandardSchemaV1,
  type StandardSchemaV1FailureResult,
  type StandardSchemaV1Issue,
  type StandardSchemaV1PathSegment,
  type StandardSchemaV1Props,
  type StandardSchemaV1Result,
  type StandardSchemaV1SuccessResult,
  type StandardSchemaV1Types,
} from '@tamesystems/jde-wire'

import type {
  AisCapabilities,
  DiscoveredInput,
  DiscoveredInputFormat,
  DiscoveredOrchestration,
  DiscoveredOutput,
} from './discover.ts'
import { errorMessage } from './errors.ts'
import type {
  AISBinaryUploadPart,
  AISServiceOptions,
  OrchestrationClient,
  OrchestrationFileOptions,
  OrchestrationPayload,
} from './orchestration.ts'
import { isPlainRecord } from './runtime.ts'
import type { AbortSignalLike, BinaryFileLike } from './transport-types.ts'
import type { JdeSend } from './typed-sender.ts'

/**
 * Verdict returned by `createRecoveryGridReconciler` (structurally compatible with
 * `@tamesystems/durable-effects`'s `ReconcileVerdict` without depending on it).
 *
 * @public
 */
export type ReconcileVerdict = 'confirmed' | 'absent' | 'unknown'

/**
 * Structured outcome returned by a recovery-grid reconciler (structurally compatible with
 * `@tamesystems/durable-effects`'s `ReconcileResult`).
 *
 * @public
 */
export interface ReconcileResult<Evidence = unknown> {
  readonly verdict: ReconcileVerdict
  readonly evidence?: Evidence | undefined
  readonly message?: string | undefined
}

/**
 * Minimal journal record shape required by `RecoveryGridReconciler` (structurally compatible
 * with `@tamesystems/durable-effects`'s `JournalRecord`).
 *
 * @public
 */
export interface ReconcileRecordLike<Payload = unknown> {
  readonly payload: Payload
}

/**
 * Reconciler callback produced by `createRecoveryGridReconciler` (structurally assignable to
 * `@tamesystems/durable-effects`'s `Reconciler`).
 *
 * @public
 */
export type RecoveryGridReconciler<Payload = unknown, Evidence = unknown> = (
  record: ReconcileRecordLike<Payload>,
  signal?: AbortSignalLike,
) => Promise<ReconcileResult<Evidence>>

/**
 * Structured match decision returned by the caller's `match(rows, payload)` predicate.
 *
 * @public
 */
export interface RecoveryGridMatchResult<Evidence = unknown> {
  readonly matched: boolean
  readonly evidence?: Evidence | undefined
  readonly message?: string | undefined
}

/**
 * Read-back query source accepted by `createRecoveryGridReconciler`: either a custom query
 * callback, an `OrchestrationClient` + orchestration name, or a typed `JdeSend` + read operation.
 *
 * @public
 */
export type RecoveryGridQuerySource<Payload> =
  | {
      readonly query: (payload: Payload, signal?: AbortSignalLike) => Promise<unknown>
    }
  | {
      readonly client: OrchestrationClient
      readonly orchestration: string
      readonly buildPayload: (payload: Payload) => OrchestrationPayload
    }
  | {
      readonly send: JdeSend
      readonly readOperation: JdeOperation<unknown, unknown>
      readonly buildInput: (payload: Payload) => unknown
    }

/**
 * Configuration options for `createRecoveryGridReconciler`.
 *
 * @public
 */
export type RecoveryGridReconcilerOptions<
  Payload = unknown,
  Evidence = unknown,
> = RecoveryGridQuerySource<Payload> & {
  /** Operation declaring `recoveryGrids` (or supply `recoveryGrids` directly). */
  readonly operation?: Pick<JdeOperation<unknown, unknown>, 'recoveryGrids'> | undefined
  /** Explicit list of `JdeBrowseGrid` descriptors whose completeness gates absence proofs. */
  readonly recoveryGrids?: readonly JdeBrowseGrid[] | undefined
  /** Maximum rows permitted per recovery grid before failing closed to `'unknown'`. */
  readonly maxRows?: number | undefined
  /**
   * Inspects extracted rows across all verified recovery grids and returns whether the
   * mutation positively committed (`true` / `{ matched: true }`) or is absent (`false` / `{ matched: false }`).
   */
  readonly match: (
    rows: readonly unknown[],
    payload: Payload,
  ) => boolean | RecoveryGridMatchResult<Evidence>
}

async function runQuerySource<Payload>(
  options: RecoveryGridQuerySource<Payload>,
  payload: Payload,
  signal?: AbortSignalLike,
): Promise<unknown> {
  if ('query' in options) {
    return options.query(payload, signal)
  }
  if ('client' in options) {
    return options.client.invoke(options.orchestration, options.buildPayload(payload))
  }
  const input = options.buildInput(payload)
  return options.send(options.readOperation, input as never, signal)
}

function resolveGridPath(
  reply: unknown,
  grid: JdeBrowseGrid,
  serviceIndex: number,
): readonly string[] {
  const serviceKey = `ServiceRequest${serviceIndex}`
  if (isPlainRecord(reply) && Object.hasOwn(reply, serviceKey)) {
    return [serviceKey, grid.form]
  }
  if (serviceIndex === 1 && isPlainRecord(reply) && Object.hasOwn(reply, grid.form)) {
    return [grid.form]
  }
  return [serviceKey, grid.form]
}

function extractVerifiedRecoveryRows(
  reply: unknown,
  grids: readonly JdeBrowseGrid[],
  maxRows: number,
): readonly unknown[] {
  const rows: unknown[] = []
  for (const grid of grids) {
    for (const serviceIndex of grid.services) {
      const path = resolveGridPath(reply, grid, serviceIndex)
      const extracted = extractJdeGridRows(reply, path, {
        allowMoreRecords: false,
        matchRecords: true,
        maxRows,
      })
      for (const row of extracted) {
        rows.push(row)
      }
    }
  }
  return rows
}

function normalizeMatchOutcome<Evidence>(
  decision: boolean | RecoveryGridMatchResult<Evidence>,
): ReconcileResult<Evidence> {
  if (typeof decision === 'boolean') {
    return { verdict: decision ? 'confirmed' : 'absent' }
  }
  return {
    verdict: decision.matched ? 'confirmed' : 'absent',
    ...(decision.evidence !== undefined ? { evidence: decision.evidence } : {}),
    ...(decision.message !== undefined ? { message: decision.message } : {}),
  }
}

/**
 * Builds a JD Edwards recovery-grid reconciler structurally compatible with
 * `@tamesystems/durable-effects`'s `Reconciler`.
 *
 * Enforces `moreRecords` and `summary.records` completeness on every configured `recoveryGrids`
 * entry via `extractJdeGridRows` so a truncated or errored read-back NEVER proves absence —
 * it always fails closed to `{ verdict: 'unknown' }`.
 *
 * @public
 */
export function createRecoveryGridReconciler<Payload = unknown, Evidence = unknown>(
  options: RecoveryGridReconcilerOptions<Payload, Evidence>,
): RecoveryGridReconciler<Payload, Evidence> {
  const maxRows = options.maxRows ?? GRID_ROWS_MAX

  return async (
    record: ReconcileRecordLike<Payload>,
    signal?: AbortSignalLike,
  ): Promise<ReconcileResult<Evidence>> => {
    const grids = options.recoveryGrids ?? options.operation?.recoveryGrids ?? []
    if (grids.length === 0) {
      return {
        verdict: 'unknown',
        message: 'No recovery grids are configured to verify this operation.',
      }
    }
    if (signal?.aborted) {
      return { verdict: 'unknown', message: 'Reconciliation was cancelled.' }
    }
    let reply: unknown
    try {
      reply = await runQuerySource(options, record.payload, signal)
    } catch (caught: unknown) {
      return { verdict: 'unknown', message: errorMessage(caught) }
    }
    if (signal?.aborted) {
      return { verdict: 'unknown', message: 'Reconciliation was cancelled.' }
    }
    let rows: readonly unknown[]
    try {
      rows = extractVerifiedRecoveryRows(reply, grids, maxRows)
    } catch (caught: unknown) {
      return { verdict: 'unknown', message: errorMessage(caught) }
    }
    try {
      return normalizeMatchOutcome(options.match(rows, record.payload))
    } catch (caught: unknown) {
      return { verdict: 'unknown', message: errorMessage(caught) }
    }
  }
}

export type {
  AbortSignalLike,
  AISBinaryUploadPart,
  AisCapabilities,
  AISServiceOptions,
  BinaryFileLike,
  DiscoveredInput,
  DiscoveredInputFormat,
  DiscoveredOrchestration,
  DiscoveredOutput,
  InputsPayload,
  JdeBrowseGrid,
  JdeOperation,
  JdeOperationEffect,
  JdeSend,
  JdeWireEncoding,
  NameValue,
  OrchestrationClient,
  OrchestrationFileOptions,
  OrchestrationPayload,
  StandardSchemaV1,
  StandardSchemaV1FailureResult,
  StandardSchemaV1Issue,
  StandardSchemaV1PathSegment,
  StandardSchemaV1Props,
  StandardSchemaV1Result,
  StandardSchemaV1SuccessResult,
  StandardSchemaV1Types,
}
