// Immutable labeled Undo/Redo history stack (capped at 50 snapshots) for visual Stack editing.

const HISTORY_LIMIT = 50

export interface SpecHistory<T> {
  readonly past: readonly T[]
  readonly pastLabels: readonly string[]
  readonly present: T
  readonly presentLabel: string
  readonly future: readonly T[]
  readonly futureLabels: readonly string[]
}

export function createHistory<T>(initial: T, initialLabel = 'Opened stack'): SpecHistory<T> {
  return {
    past: [],
    pastLabels: [],
    present: initial,
    presentLabel: initialLabel,
    future: [],
    futureLabels: [],
  }
}

export function pushHistory<T>(
  history: SpecHistory<T>,
  next: T,
  label = 'Edited stack',
): SpecHistory<T> {
  if (next === history.present) {
    return history
  }
  const past = [...history.past, history.present].slice(-HISTORY_LIMIT)
  const pastLabels = [...history.pastLabels, history.presentLabel].slice(-HISTORY_LIMIT)
  return {
    past,
    pastLabels,
    present: next,
    presentLabel: label,
    future: [],
    futureLabels: [],
  }
}

export function canUndo<T>(history: SpecHistory<T>): boolean {
  return history.past.length > 0
}

export function canRedo<T>(history: SpecHistory<T>): boolean {
  return history.future.length > 0
}

export function undoHistory<T>(history: SpecHistory<T>): SpecHistory<T> {
  const previous = history.past[history.past.length - 1]
  if (previous === undefined) {
    return history
  }
  const previousLabel = history.pastLabels[history.pastLabels.length - 1] ?? 'Previous state'
  return {
    past: history.past.slice(0, -1),
    pastLabels: history.pastLabels.slice(0, -1),
    present: previous,
    presentLabel: previousLabel,
    future: [history.present, ...history.future].slice(0, HISTORY_LIMIT),
    futureLabels: [history.presentLabel, ...history.futureLabels].slice(0, HISTORY_LIMIT),
  }
}

export function redoHistory<T>(history: SpecHistory<T>): SpecHistory<T> {
  const next = history.future[0]
  if (next === undefined) {
    return history
  }
  const nextLabel = history.futureLabels[0] ?? 'Edited stack'
  return {
    past: [...history.past, history.present].slice(-HISTORY_LIMIT),
    pastLabels: [...history.pastLabels, history.presentLabel].slice(-HISTORY_LIMIT),
    present: next,
    presentLabel: nextLabel,
    future: history.future.slice(1),
    futureLabels: history.futureLabels.slice(1),
  }
}

/** Jumps directly to any snapshot in `past` by index (`0` = oldest). */
export function jumpToPastHistory<T>(history: SpecHistory<T>, pastIndex: number): SpecHistory<T> {
  if (pastIndex < 0 || pastIndex >= history.past.length) {
    return history
  }
  const target = history.past[pastIndex]
  if (target === undefined) {
    return history
  }
  const targetLabel = history.pastLabels[pastIndex] ?? 'Previous state'
  const movedFuture = [...history.past.slice(pastIndex + 1), history.present, ...history.future]
  const movedFutureLabels = [
    ...history.pastLabels.slice(pastIndex + 1),
    history.presentLabel,
    ...history.futureLabels,
  ]
  return {
    past: history.past.slice(0, pastIndex),
    pastLabels: history.pastLabels.slice(0, pastIndex),
    present: target,
    presentLabel: targetLabel,
    future: movedFuture.slice(0, HISTORY_LIMIT),
    futureLabels: movedFutureLabels.slice(0, HISTORY_LIMIT),
  }
}

/** Jumps directly to any snapshot in `future` by index (`0` = next redo). */
export function jumpToFutureHistory<T>(
  history: SpecHistory<T>,
  futureIndex: number,
): SpecHistory<T> {
  if (futureIndex < 0 || futureIndex >= history.future.length) {
    return history
  }
  const target = history.future[futureIndex]
  if (target === undefined) {
    return history
  }
  const targetLabel = history.futureLabels[futureIndex] ?? 'Edited stack'
  const movedPast = [...history.past, history.present, ...history.future.slice(0, futureIndex)]
  const movedPastLabels = [
    ...history.pastLabels,
    history.presentLabel,
    ...history.futureLabels.slice(0, futureIndex),
  ]
  return {
    past: movedPast.slice(-HISTORY_LIMIT),
    pastLabels: movedPastLabels.slice(-HISTORY_LIMIT),
    present: target,
    presentLabel: targetLabel,
    future: history.future.slice(futureIndex + 1),
    futureLabels: history.futureLabels.slice(futureIndex + 1),
  }
}
