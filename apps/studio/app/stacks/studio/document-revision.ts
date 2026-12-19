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

export type ScopedAsyncScope = DocumentRevisionToken & { readonly ownerKey: string }
export type ScopedAsyncToken = ScopedAsyncScope & { readonly seq: number }
export interface ScopedAsyncGuard {
  begin(scope: ScopedAsyncScope): ScopedAsyncToken
  isCurrent(token: ScopedAsyncToken | undefined, scope?: ScopedAsyncScope): boolean
  isPending(scope: ScopedAsyncScope): boolean
  invalidate(): void
}
/** Tracks `{ documentId, revision, ownerKey, seq }` ownership across async completions and aborts. */
export function createScopedAsyncGuard(
  getScope?: () => ScopedAsyncScope,
  signal?: AbortSignal,
): ScopedAsyncGuard {
  let seq = 0
  let active: ScopedAsyncToken | undefined
  const same = (a: ScopedAsyncScope, b: ScopedAsyncScope) =>
    a.documentId === b.documentId && a.revision === b.revision && a.ownerKey === b.ownerKey
  return {
    begin: (scope) => {
      const token: ScopedAsyncToken = { ...scope, seq: ++seq }
      active = signal?.aborted ? undefined : token
      return token
    },
    isCurrent: (t, s) =>
      Boolean(
        !signal?.aborted && t && active?.seq === t.seq && same(t, s ?? getScope?.() ?? active),
      ),
    isPending: (s) => Boolean(!signal?.aborted && active && same(active, s)),
    invalidate: () => {
      seq += 1
      active = undefined
    },
  }
}
