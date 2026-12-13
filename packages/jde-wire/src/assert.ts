/**
 * Asserts a programmer invariant at runtime.
 *
 * @public
 */
export function assert(condition: unknown, message: string): asserts condition {
  if (!condition) {
    throw new Error(`Invariant violated: ${message}`)
  }
}

/**
 * Exhaustiveness guard for discriminated union switches.
 *
 * @public
 */
export function assertNever(value: never): never {
  throw new Error(`Unexpected value: ${String(value)}`)
}
