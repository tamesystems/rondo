import { z } from 'zod'

import { jdeTrim, parseJdeCalendarDate, parseJdeDateParts } from './codecs.ts'
import {
  extractJdeGridRows,
  hasExplicitSuccessStatus,
  isCompleteEnvelope,
  isFormlessEnvelope,
  isMutationAck,
  isNamedFormAck,
} from './grid.ts'
import type { ExtractJdeGridOptions, JdeBrowseGrid } from './grid.ts'

export type { ExtractJdeGridOptions, JdeBrowseGrid }

/**
 * Zod 4 schema for a trimmed, non-empty JD Edwards identifier bounded by `maxLength`.
 *
 * @public
 */
export function jdeIdentifierSchema(maxLength: number): z.ZodType<string, string> {
  if (!Number.isSafeInteger(maxLength) || maxLength < 1) {
    throw new RangeError('Invalid JDE identifier limit.')
  }
  return z.string().max(maxLength).transform(jdeTrim).pipe(z.string().min(1))
}

const jdeNumericFieldSchema: z.ZodType<number, string | number> = z.union([
  z.number(),
  z
    .string()
    .max(64)
    .trim()
    .regex(/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/)
    .transform(Number)
    .pipe(z.number()),
])

const cellText: z.ZodType<string, string> = z.string().max(256).transform(jdeTrim)
const cellValue: z.ZodType<string, string | number> = z
  .union([cellText, z.number()])
  .transform(String)

/**
 * Collection of reusable Zod 4 cell codecs for JD Edwards grid rows.
 *
 * @public
 */
export interface JdeCellSchemas {
  readonly text: z.ZodType<string, string>
  readonly value: z.ZodType<string, string | number>
  readonly blank: z.ZodType<string, string | number | null | undefined>
  readonly key: z.ZodType<string, string | number>
  readonly number: z.ZodType<number, string | number>
  readonly yyyymmdd: z.ZodType<string, string>
}

/**
 * Zod 4 cell codecs handling JDE fixed-width CHAR padding and string/number polymorphism.
 *
 * @public
 */
export const jdeCell: JdeCellSchemas = {
  text: cellText,
  value: cellValue,
  blank: cellValue.nullish().transform((value) => value ?? ''),
  key: z.union([jdeIdentifierSchema(128), z.number().transform(String)]),
  number: jdeNumericFieldSchema,
  yyyymmdd: z
    .string()
    .refine((value) => /^\d{8}$/.test(value) && parseJdeDateParts(value) !== undefined, {
      message: 'Invalid YYYYMMDD calendar date.',
    })
    .transform((value) => value.replace(/^(\d{4})(\d{2})(\d{2})$/, '$2/$3/$1')),
} as const

/**
 * Zod 4 schema validating strict `MM/DD/YYYY` calendar dates without rollover.
 *
 * @public
 */
export const calendarDateSchema: z.ZodType<string, string> = z
  .string()
  .refine((value) => parseJdeCalendarDate(value) !== null, {
    message: 'Invalid MM/DD/YYYY calendar date.',
  })

const inputValueSchema: z.ZodType<string | number, string | number> = z.union([
  z.string().max(256).transform(jdeTrim),
  z.number(),
])

/**
 * Builds a strict Zod 4 record schema for JD Edwards named orchestration inputs in wire order.
 *
 * @public
 */
export function jdeInputSchema<Key extends string>(
  ...names: Key[]
): z.ZodType<Record<Key, string | number>, Record<Key, string | number>> {
  return z.record(z.enum(names), inputValueSchema)
}

/**
 * Builds a Zod 4 schema that extracts and validates rows from one or more `ServiceRequest<n>` browse grids.
 *
 * @public
 */
export function jdeGridSchema<T>(
  grid: JdeBrowseGrid,
  row: z.ZodType<T>,
  options: ExtractJdeGridOptions = {},
): z.ZodType<T[], unknown> {
  const rowsSchema = z.array(row)
  return z.unknown().transform((raw, ctx) => {
    try {
      return grid.services.flatMap((service) =>
        rowsSchema.parse(extractJdeGridRows(raw, [`ServiceRequest${service}`, grid.form], options)),
      )
    } catch {
      ctx.addIssue({ code: 'custom', message: 'Invalid JDE grid.' })
      return z.NEVER
    }
  })
}

/**
 * Paired browse grid descriptor and response decoder returned by `jdeGridResponse`.
 *
 * @public
 */
export interface JdeGridResponse<Output> {
  readonly grid: JdeBrowseGrid
  readonly schema: z.ZodType<Output, unknown>
}

/**
 * Pairs a {@link JdeBrowseGrid} descriptor with a Zod 4 row schema or custom grid builder.
 *
 * @public
 */
export function jdeGridResponse<Output>(
  grid: JdeBrowseGrid,
  row: z.ZodType<Output>,
  options?: ExtractJdeGridOptions,
): JdeGridResponse<Output[]>
/**
 * Pairs a {@link JdeBrowseGrid} descriptor with a custom grid schema builder.
 *
 * @public
 */
export function jdeGridResponse<Output>(
  grid: JdeBrowseGrid,
  build: (grid: JdeBrowseGrid) => z.ZodType<Output, unknown>,
): JdeGridResponse<Output>
export function jdeGridResponse<Output>(
  grid: JdeBrowseGrid,
  rowOrBuild: z.ZodType<Output> | ((grid: JdeBrowseGrid) => z.ZodType<Output, unknown>),
  options?: ExtractJdeGridOptions,
): JdeGridResponse<Output> | JdeGridResponse<Output[]> {
  if (typeof rowOrBuild === 'function') {
    return { grid, schema: rowOrBuild(grid) }
  }
  return { grid, schema: jdeGridSchema(grid, rowOrBuild, options) }
}

/**
 * Zod 4 schema validating a complete, error-free JD Edwards reply envelope.
 *
 * @public
 */
export const jdeCompleteEnvelopeSchema: z.ZodType<unknown, unknown> = z
  .unknown()
  .refine(isCompleteEnvelope, { message: 'Incomplete or failed JDE envelope.' })

/**
 * Zod 4 schema validating a complete, error-free JD Edwards reply envelope without a `forms` list.
 *
 * @public
 */
export const jdeFormlessEnvelopeSchema: z.ZodType<unknown, unknown> = z
  .unknown()
  .refine(isFormlessEnvelope, { message: 'Invalid formless JDE envelope.' })

/**
 * Zod 4 schema requiring a complete formless envelope with an explicit `SUCCESS` status.
 *
 * @public
 */
export const jdeSuccessStatusSchema: z.ZodType<true, unknown> = jdeFormlessEnvelopeSchema
  .refine(hasExplicitSuccessStatus, { message: 'Missing explicit JDE SUCCESS status.' })
  .transform((): true => true)

/**
 * Zod 4 positive-evidence mutation acknowledgement schema.
 *
 * @public
 */
export const jdeMutationAckSchema: z.ZodType<true, unknown> = z
  .unknown()
  .refine(isMutationAck, { message: 'Missing positive JDE mutation acknowledgement.' })
  .transform((): true => true)

/**
 * Zod 4 positive-evidence schema requiring a named form entry with empty `errors: []` and
 * error-free sibling forms across all `forms` entries.
 *
 * @public
 */
export function jdeNamedFormAck(
  formKey: `fs_${string}`,
  predicate?: (body: unknown) => boolean,
): z.ZodType<true, unknown> {
  return z
    .unknown()
    .refine((value) => isNamedFormAck(value, formKey, predicate), {
      message: `Missing acknowledged JDE form "${formKey}".`,
    })
    .transform((): true => true)
}

/**
 * Zod 4 positive-evidence schema requiring a complete envelope whose extracted rows match `predicate`.
 *
 * @public
 */
export function jdeRequiredRowAck<T>(
  schema: z.ZodType<T[], unknown>,
  predicate: (row: T) => boolean,
): z.ZodType<true, unknown> {
  return jdeCompleteEnvelopeSchema
    .pipe(schema)
    .refine((rows) => rows.some(predicate), {
      message: 'Required JDE acknowledgement row missing.',
    })
    .transform((): true => true)
}
