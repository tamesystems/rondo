const LOG_MESSAGE_CHARS_MAX = 500

/** The legacy description is the rejection's `message`, whatever its type. */
export function errorMessage(error: unknown): string {
  if (typeof error !== 'object' || error === null || !('message' in error)) {
    return 'Unknown error'
  }
  const { message } = error
  return typeof message === 'string' && message !== '' ? message : 'Unknown error'
}

/** What gets logged about a failure: chosen fields, bounded, never the object itself. */
export function describeError(error: unknown): string {
  const name = error instanceof Error ? `${error.name}: ` : ''
  return `${name}${errorMessage(error)}`.slice(0, LOG_MESSAGE_CHARS_MAX)
}
