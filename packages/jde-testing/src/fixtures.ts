import type { JdeMutationOutcomeStatus, JdeReplyStatus } from '@tamesystems/jde-wire'

/**
 * Metadata and payload for a synthetic JD Edwards AIS reply fixture.
 *
 * @public
 */
export interface SyntheticJdeFixture {
  readonly id: SyntheticJdeFixtureId
  readonly description: string
  readonly status: number
  readonly expectedOutcome: JdeMutationOutcomeStatus
  readonly expectedReplyStatus: JdeReplyStatus
  readonly response: unknown
}

/**
 * Stable identifiers for every built-in synthetic JD Edwards reply fixture.
 *
 * @public
 */
export type SyntheticJdeFixtureId =
  | 'cleanSuccess'
  | 'formAck'
  | 'warningContinueOnError'
  | 'errorException'
  | 'expiredToken444'
  | 'truncatedMoreRecords'
  | 'summaryRecordsMismatch'
  | 'emptyAmbiguous'
  | 'malformedSiblingForm'

/**
 * Map of all built-in synthetic JD Edwards reply fixtures keyed by `SyntheticJdeFixtureId`.
 *
 * @public
 */
export type SyntheticJdeFixtureMap = Readonly<Record<SyntheticJdeFixtureId, SyntheticJdeFixture>>

/**
 * Builds a synthetic formless AIS success reply carrying explicit `jde__status: 'SUCCESS'`.
 *
 * @public
 */
export function buildSyntheticSuccessReply(
  fields: Readonly<Record<string, unknown>> = {},
): Readonly<Record<string, unknown>> {
  return {
    jde__status: 'SUCCESS',
    jde__simpleMessage: 'Completed',
    ...fields,
  }
}

/**
 * Builds a synthetic named EnterpriseOne form acknowledgement envelope with empty `errors: []`.
 *
 * @public
 */
export function buildSyntheticFormAck(
  formKey: `fs_${string}` = 'fs_P4114_W4114A',
  data: Readonly<Record<string, unknown>> = { z_DOC_1: { value: '100042' } },
): Readonly<Record<string, unknown>> {
  return {
    ServiceRequest1: {
      forms: [
        {
          [formKey]: {
            title: 'Synthetic Form Acknowledgement',
            errors: [],
            warnings: [],
            data,
          },
        },
      ],
    },
  }
}

/**
 * Builds a synthetic AIS Continue-on-Error / warning reply envelope.
 *
 * @public
 */
export function buildSyntheticWarningReply(
  warningMessage = 'Step 2 continued on error',
): Readonly<Record<string, unknown>> {
  return {
    jde__status: 'WARN',
    CONTINUED_ON_ERROR: true,
    jde__warnings: [warningMessage],
    message: warningMessage,
  }
}

/**
 * Builds a synthetic AIS business error / exception reply envelope.
 *
 * @public
 */
export function buildSyntheticErrorReply(
  message = 'Item number is invalid',
  errorCode = '0002',
): Readonly<Record<string, unknown>> {
  return {
    jde__status: 'ERROR',
    errorCode,
    message,
    errors: [{ CODE: errorCode, DESC: message }],
  }
}

/**
 * Builds a synthetic expired AIS/JAS session token reply envelope (typically paired with HTTP 444).
 *
 * @public
 */
export function buildSyntheticExpiredReply(
  message = 'JAS session is invalid or token has expired',
): Readonly<Record<string, unknown>> {
  return {
    message,
    exception: 'Invalid token',
  }
}

/**
 * Builds a synthetic `fs_DATABROWSE_*` grid reply reporting `moreRecords: true` truncation.
 *
 * @public
 */
export function buildSyntheticTruncatedGridReply(
  form: `fs_DATABROWSE_${string}` = 'fs_DATABROWSE_F41021',
  rows: readonly Record<string, unknown>[] = [
    { F41021_ITM: '1001', F41021_MCU: '30', F41021_PQOH: 12 },
  ],
): Readonly<Record<string, unknown>> {
  return {
    ServiceRequest1: {
      [form]: {
        data: {
          gridData: {
            rowset: [...rows],
            summary: {
              records: rows.length,
              moreRecords: true,
            },
          },
        },
      },
    },
  }
}

/**
 * Builds a synthetic `fs_DATABROWSE_*` grid reply whose `summary.records` disagrees with `rowset.length`.
 *
 * @public
 */
export function buildSyntheticRecordCountMismatchReply(
  form: `fs_DATABROWSE_${string}` = 'fs_DATABROWSE_F41021',
  rows: readonly Record<string, unknown>[] = [
    { F41021_ITM: '1001', F41021_MCU: '30', F41021_PQOH: 12 },
  ],
  reportedRecords: number = rows.length + 4,
): Readonly<Record<string, unknown>> {
  return {
    ServiceRequest1: {
      [form]: {
        data: {
          gridData: {
            rowset: [...rows],
            summary: {
              records: reportedRecords,
              moreRecords: false,
            },
          },
        },
      },
    },
  }
}

/**
 * Builds a synthetic empty `{}` ambiguous reply that must never settle as a confirmed mutation.
 *
 * @public
 */
export function buildSyntheticEmptyReply(): Readonly<Record<string, unknown>> {
  return {}
}

/**
 * Builds a synthetic form envelope containing a valid primary form alongside a malformed sibling
 * form that omits `errors: []`.
 *
 * @public
 */
export function buildSyntheticMalformedSiblingReply(
  primaryForm: `fs_${string}` = 'fs_P4114_W4114A',
  siblingForm: `fs_${string}` = 'fs_P4114_W4114B',
): Readonly<Record<string, unknown>> {
  return {
    ServiceRequest1: {
      forms: [
        {
          [primaryForm]: {
            title: 'Primary Form',
            errors: [],
            warnings: [],
          },
          [siblingForm]: {
            title: 'Malformed Sibling Missing Errors Array',
          },
        },
      ],
    },
  }
}

/**
 * Canonical synthetic-only corpus of JD Edwards AIS wire replies covering confirmed acknowledgements,
 * rejections, session expiry, Continue-on-Error warnings, truncated grids, empty replies, and
 * malformed sibling forms. Contains zero customer or production payloads.
 *
 * @public
 */
export const SYNTHETIC_JDE_FIXTURES: SyntheticJdeFixtureMap = Object.freeze({
  cleanSuccess: Object.freeze({
    id: 'cleanSuccess',
    description: 'Clean formless orchestration reply with explicit jde__status SUCCESS',
    status: 200,
    expectedOutcome: 'confirmed',
    expectedReplyStatus: 'ok',
    response: buildSyntheticSuccessReply({ documentNumber: '100042' }),
  }),
  formAck: Object.freeze({
    id: 'formAck',
    description: 'Named EnterpriseOne form acknowledgement with empty errors array',
    status: 200,
    expectedOutcome: 'confirmed',
    expectedReplyStatus: 'ok',
    response: buildSyntheticFormAck(),
  }),
  warningContinueOnError: Object.freeze({
    id: 'warningContinueOnError',
    description: 'Orchestration reply carrying a Continue-on-Error warning marker',
    status: 200,
    expectedOutcome: 'uncertain',
    expectedReplyStatus: 'warning',
    response: buildSyntheticWarningReply(),
  }),
  errorException: Object.freeze({
    id: 'errorException',
    description: 'Explicit JD Edwards business validation error envelope',
    status: 200,
    expectedOutcome: 'rejected',
    expectedReplyStatus: 'error',
    response: buildSyntheticErrorReply(),
  }),
  expiredToken444: Object.freeze({
    id: 'expiredToken444',
    description: 'HTTP 444 expired AIS/JAS session token reply',
    status: 444,
    expectedOutcome: 'uncertain',
    expectedReplyStatus: 'expired',
    response: buildSyntheticExpiredReply(),
  }),
  truncatedMoreRecords: Object.freeze({
    id: 'truncatedMoreRecords',
    description: 'Data browse grid truncated with summary.moreRecords set to true',
    status: 200,
    expectedOutcome: 'uncertain',
    expectedReplyStatus: 'ok',
    response: buildSyntheticTruncatedGridReply(),
  }),
  summaryRecordsMismatch: Object.freeze({
    id: 'summaryRecordsMismatch',
    description: 'Data browse grid whose summary.records disagrees with rowset length',
    status: 200,
    expectedOutcome: 'uncertain',
    expectedReplyStatus: 'ok',
    response: buildSyntheticRecordCountMismatchReply(),
  }),
  emptyAmbiguous: Object.freeze({
    id: 'emptyAmbiguous',
    description: 'Empty {} ambiguous reply lacking positive confirmation evidence',
    status: 200,
    expectedOutcome: 'uncertain',
    expectedReplyStatus: 'ok',
    response: buildSyntheticEmptyReply(),
  }),
  malformedSiblingForm: Object.freeze({
    id: 'malformedSiblingForm',
    description: 'Form acknowledgement with a malformed sibling form missing errors array',
    status: 200,
    expectedOutcome: 'uncertain',
    expectedReplyStatus: 'ok',
    response: buildSyntheticMalformedSiblingReply(),
  }),
})
