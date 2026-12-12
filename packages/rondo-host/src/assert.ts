// Programmer errors fail loudly here. Expected conditions, such as a bad file or a failed request,
// are handled where they happen and never reach these.

export function assert(condition: unknown, message: string): asserts condition {
  if (!condition) {
    throw new Error(`Invariant violated: ${message}`)
  }
}

/** Adding a variant makes the `switch` that calls this a compile error. */
export function assertNever(value: never): never {
  throw new Error(`Unexpected value: ${String(value)}`)
}
