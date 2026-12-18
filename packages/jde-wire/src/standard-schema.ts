import { JdeConfigurationError } from './errors.ts'

/**
 * Path segment inside a Standard Schema v1 validation issue.
 *
 * @public
 */
export interface StandardSchemaV1PathSegment {
  readonly key: PropertyKey
}

/**
 * Single validation issue reported by a Standard Schema v1 validator.
 *
 * @public
 */
export interface StandardSchemaV1Issue {
  readonly message: string
  readonly path?: readonly (PropertyKey | StandardSchemaV1PathSegment)[] | undefined
}

/**
 * Successful validation result from a Standard Schema v1 validator.
 *
 * @public
 */
export interface StandardSchemaV1SuccessResult<Output> {
  readonly value: Output
  readonly issues?: undefined
}

/**
 * Failed validation result from a Standard Schema v1 validator.
 *
 * @public
 */
export interface StandardSchemaV1FailureResult {
  readonly issues: readonly StandardSchemaV1Issue[]
}

/**
 * Validation result union from a Standard Schema v1 validator.
 *
 * @public
 */
export type StandardSchemaV1Result<Output> =
  | StandardSchemaV1SuccessResult<Output>
  | StandardSchemaV1FailureResult

/**
 * Inferred input and output types declared by a Standard Schema v1 validator.
 *
 * @public
 */
export interface StandardSchemaV1Types<Input = unknown, Output = Input> {
  readonly input: Input
  readonly output: Output
}

/**
 * Vendor metadata and `validate` function for a Standard Schema v1 validator.
 *
 * @public
 */
export interface StandardSchemaV1Props<Input = unknown, Output = Input> {
  readonly version: 1
  readonly vendor: string
  readonly validate: (
    value: unknown,
  ) => StandardSchemaV1Result<Output> | Promise<StandardSchemaV1Result<Output>>
  readonly types?: StandardSchemaV1Types<Input, Output> | undefined
}

/**
 * Minimal vendored Standard Schema v1 interface (compatible with Zod 4, Remix Data Schema, Valibot, ArkType).
 *
 * @public
 */
export interface StandardSchemaV1<Input = unknown, Output = Input> {
  readonly '~standard': StandardSchemaV1Props<Input, Output>
}

function isThenable(value: unknown): value is PromiseLike<unknown> {
  if (value === null || (typeof value !== 'object' && typeof value !== 'function')) {
    return false
  }
  return typeof (value as { readonly then?: unknown }).then === 'function'
}

/**
 * Runtime guard checking whether a value implements Standard Schema v1.
 * Reads `'~standard'` via property lookup so class-based validators (such as Zod 4 prototype getters) match.
 *
 * @public
 */
export function isStandardSchema(value: unknown): value is StandardSchemaV1 {
  if ((typeof value !== 'object' && typeof value !== 'function') || value === null) {
    return false
  }
  const standard: unknown = (value as { readonly '~standard'?: unknown })['~standard']
  if (typeof standard !== 'object' || standard === null) {
    return false
  }
  const version: unknown = (standard as { readonly version?: unknown }).version
  const validate: unknown = (standard as { readonly validate?: unknown }).validate
  const vendor: unknown = (standard as { readonly vendor?: unknown }).vendor
  return version === 1 && typeof vendor === 'string' && typeof validate === 'function'
}

function hasValidIssues(issues: unknown): boolean {
  if (!Array.isArray(issues)) {
    return false
  }
  for (const issue of issues as readonly unknown[]) {
    if (
      typeof issue !== 'object' ||
      issue === null ||
      !('message' in issue) ||
      typeof issue.message !== 'string'
    ) {
      return false
    }
  }
  return true
}

/**
 * Runs a Standard Schema v1 validator synchronously, throwing {@link JdeConfigurationError}
 * if the schema is malformed or returns a Promise / thenable.
 *
 * @public
 */
export function validateSync<Input, Output>(
  schema: StandardSchemaV1<Input, Output>,
  value: unknown,
  context = 'JDE wire schema',
): StandardSchemaV1Result<Output> {
  if (!isStandardSchema(schema)) {
    throw new JdeConfigurationError(`Expected a Standard Schema v1 validator for ${context}.`)
  }
  const result = schema['~standard'].validate(value)
  if (isThenable(result)) {
    // Prevent unhandled rejection noise when rejecting async schemas synchronously.
    result.then(
      () => undefined,
      () => undefined,
    )
    throw new JdeConfigurationError(
      `Asynchronous Standard Schema validation is not supported for ${context}.`,
    )
  }
  if (
    result === null ||
    typeof result !== 'object' ||
    (result.issues === undefined ? !Object.hasOwn(result, 'value') : !hasValidIssues(result.issues))
  ) {
    throw new JdeConfigurationError(`Invalid Standard Schema validation result for ${context}.`)
  }
  return result
}
