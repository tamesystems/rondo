// Explicit document identity + revision ownership for Studio visual editing async work.
// Prevents stale Copilot ghost previews, drag previews, or read-only sandbox sample queries
// from landing on top of newer user edits or a different Stack document.

export interface DocumentRevisionToken {
  readonly documentId: string
  readonly revision: number
}

/** Captures the current document identity and revision before launching async or preview work. */
export function captureDocumentRevision(
  documentId: string,
  revision: number,
): DocumentRevisionToken {
  return { documentId, revision }
}

/** Advances the monotonic revision counter after any local edit, undo/redo, or external sync. */
export function advanceDocumentRevision(current: number): number {
  return current + 1
}

/** Returns `true` iff `expected` still matches the active document ID and revision number. */
export function isSameDocumentRevision(
  expected: DocumentRevisionToken | undefined,
  documentId: string,
  revision: number,
): boolean {
  return (
    expected !== undefined && expected.documentId === documentId && expected.revision === revision
  )
}
