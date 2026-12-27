// GC-13.3 (SOL-10 / M10 E1–E9): Unified ticketed Editor Transaction Bus & disposable gesture scope.
// Enforces stale-ticket refusal (E4), canonical no-op suppression (E6), single-undo recording,
// and leak-free gesture cleanup (E5) across FlowCanvas, VisualStudio, FormRecorder, and LEX editors.

export interface EditorTransactionTicket {
  readonly revision: number
}

export interface EditorTransactionInput<TDoc> {
  readonly baseRevision: number
  readonly label: string
  readonly apply: (doc: TDoc) => TDoc
}

export type EditorTransactionResult<TDoc> =
  | { readonly kind: 'applied'; readonly revision: number; readonly doc: TDoc }
  | { readonly kind: 'noop'; readonly revision: number; readonly doc: TDoc }
  | {
      readonly kind: 'rejected'
      readonly reason: 'stale-ticket'
      readonly revision: number
      readonly doc: TDoc
    }

export interface EditorTransactionBus<TDoc> {
  readonly currentDoc: () => TDoc
  readonly revision: () => number
  readonly captureTicket: () => EditorTransactionTicket
  readonly commit: (tx: EditorTransactionInput<TDoc>) => EditorTransactionResult<TDoc>
  readonly canUndo: () => boolean
  readonly canRedo: () => boolean
  readonly undo: () => EditorTransactionResult<TDoc>
  readonly redo: () => EditorTransactionResult<TDoc>
  readonly historyDepth: () => number
}

function defaultCanonicalEquals<TDoc>(a: TDoc, b: TDoc): boolean {
  if (Object.is(a, b)) {
    return true
  }
  try {
    return JSON.stringify(a) === JSON.stringify(b)
  } catch {
    return false
  }
}

/**
 * Creates a ticketed editor transaction bus enforcing E4 stale-ticket refusal, E6 canonical
 * no-op suppression, and single-step undo/redo recording.
 */
export function createEditorTransactionBus<TDoc>(options: {
  readonly initialDoc: TDoc
  readonly canonicalEquals?: ((a: TDoc, b: TDoc) => boolean) | undefined
  readonly maxHistory?: number | undefined
}): EditorTransactionBus<TDoc> {
  const equals = options.canonicalEquals ?? defaultCanonicalEquals
  const maxHistory = Math.max(1, options.maxHistory ?? 100)
  let doc = options.initialDoc
  let rev = 0
  const undoStack: TDoc[] = []
  const redoStack: TDoc[] = []

  return {
    currentDoc: () => doc,
    revision: () => rev,
    captureTicket: () => ({ revision: rev }),

    commit(tx) {
      if (tx.baseRevision !== rev) {
        return { kind: 'rejected', reason: 'stale-ticket', revision: rev, doc }
      }
      const next = tx.apply(doc)
      if (equals(doc, next)) {
        return { kind: 'noop', revision: rev, doc }
      }
      undoStack.push(doc)
      if (undoStack.length > maxHistory) {
        undoStack.shift()
      }
      redoStack.length = 0
      doc = next
      rev += 1
      return { kind: 'applied', revision: rev, doc }
    },

    canUndo: () => undoStack.length > 0,
    canRedo: () => redoStack.length > 0,
    historyDepth: () => undoStack.length,

    undo() {
      const prev = undoStack.pop()
      if (prev === undefined) {
        return { kind: 'noop', revision: rev, doc }
      }
      redoStack.push(doc)
      doc = prev
      rev += 1
      return { kind: 'applied', revision: rev, doc }
    },

    redo() {
      const next = redoStack.pop()
      if (next === undefined) {
        return { kind: 'noop', revision: rev, doc }
      }
      undoStack.push(doc)
      doc = next
      rev += 1
      return { kind: 'applied', revision: rev, doc }
    },
  }
}

export interface GestureDisposableScope {
  readonly signal: AbortSignal
  /** Registers any cleanup callback (FLIP style reset, click suppressor, timer clear) and tracks it. */
  readonly track: (cleanup: () => void) => void
  /** Number of currently active tracked resources (must be 0 after `dispose()`). */
  readonly activeResourceCount: () => number
  readonly disposed: () => boolean
  readonly dispose: () => void
}

/**
 * Single AbortController-backed disposable lifetime for pointer/drag gestures (M10 E5).
 * Calling `dispose()` (idempotently on drop, cancel, Escape, blur, or pointercancel) aborts
 * every listener and runs every tracked cleanup in LIFO order, leaving `activeResourceCount() === 0`.
 */
export function createGestureDisposableScope(): GestureDisposableScope {
  const controller = new AbortController()
  const cleanups: (() => void)[] = []
  let isDisposed = false

  return {
    signal: controller.signal,
    track(cleanup) {
      if (isDisposed) {
        cleanup()
        return
      }
      cleanups.push(cleanup)
    },
    activeResourceCount: () => cleanups.length,
    disposed: () => isDisposed,
    dispose() {
      if (isDisposed) {
        return
      }
      isDisposed = true
      controller.abort()
      while (cleanups.length > 0) {
        const fn = cleanups.pop()
        try {
          fn?.()
        } catch {
          // Always drain remaining gesture cleanups even if one throws.
        }
      }
    },
  }
}
