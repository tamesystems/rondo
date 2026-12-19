// Immutable labeled Undo/Redo history stack (capped at 50 snapshots) for visual Stack editing.

const HISTORY_LIMIT = 50
const COALESCE_WINDOW_MS = 1200

export interface SpecHistory<T> {
  readonly past: readonly T[]
  readonly pastLabels: readonly string[]
  readonly pastTimestamps: readonly number[]
  readonly present: T
  readonly presentLabel: string
  readonly presentTimestamp: number
  readonly presentCoalesceKey?: string | undefined
  readonly future: readonly T[]
  readonly futureLabels: readonly string[]
  readonly futureTimestamps: readonly number[]
}

function mergeCoalescedLabel(prevLabel: string, nextLabel: string): string {
  const arrow = ' → '
  const prevArrow = prevLabel.indexOf(arrow)
  const nextArrow = nextLabel.indexOf(arrow)
  if (prevArrow > 0 && nextArrow > 0) {
    return `${prevLabel.slice(0, prevArrow)}${nextLabel.slice(nextArrow)}`
  }
  return nextLabel
}

export function createHistory<T>(initial: T, initialLabel = 'Opened stack'): SpecHistory<T> {
  return {
    past: [],
    pastLabels: [],
    pastTimestamps: [],
    present: initial,
    presentLabel: initialLabel,
    presentTimestamp: Date.now(),
    future: [],
    futureLabels: [],
    futureTimestamps: [],
  }
}

export function pushHistory<T>(
  history: SpecHistory<T>,
  next: T,
  label = 'Edited stack',
  coalesceKey?: string,
  now = Date.now(),
): SpecHistory<T> {
  if (next === history.present) {
    return history
  }
  if (
    coalesceKey !== undefined &&
    coalesceKey === history.presentCoalesceKey &&
    now - history.presentTimestamp <= COALESCE_WINDOW_MS
  ) {
    return {
      past: history.past,
      pastLabels: history.pastLabels,
      pastTimestamps: history.pastTimestamps,
      present: next,
      presentLabel: mergeCoalescedLabel(history.presentLabel, label),
      presentTimestamp: now,
      presentCoalesceKey: coalesceKey,
      future: [],
      futureLabels: [],
      futureTimestamps: [],
    }
  }
  const past = [...history.past, history.present].slice(-HISTORY_LIMIT)
  const pastLabels = [...history.pastLabels, history.presentLabel].slice(-HISTORY_LIMIT)
  const pastTimestamps = [...history.pastTimestamps, history.presentTimestamp].slice(-HISTORY_LIMIT)
  return {
    past,
    pastLabels,
    pastTimestamps,
    present: next,
    presentLabel: label,
    presentTimestamp: now,
    presentCoalesceKey: coalesceKey,
    future: [],
    futureLabels: [],
    futureTimestamps: [],
  }
}

export function canUndo<T>(history: SpecHistory<T>): boolean {
  return history.past.length > 0
}

export function canRedo<T>(history: SpecHistory<T>): boolean {
  return history.future.length > 0
}

/** Replaces `present` for an external same-document sync and drops any abandoned redo branch. */
export function replaceHistoryPresent<T>(h: SpecHistory<T>, next: T, label = h.presentLabel) {
  return {
    ...h,
    present: next,
    presentLabel: label,
    presentTimestamp: Date.now(),
    presentCoalesceKey: undefined,
    future: [],
    futureLabels: [],
    futureTimestamps: [],
  }
}

export function undoHistory<T>(history: SpecHistory<T>): SpecHistory<T> {
  const previous = history.past[history.past.length - 1]
  if (previous === undefined) {
    return history
  }
  const previousLabel = history.pastLabels[history.pastLabels.length - 1] ?? 'Previous state'
  const previousTs = history.pastTimestamps[history.pastTimestamps.length - 1] ?? Date.now()
  return {
    past: history.past.slice(0, -1),
    pastLabels: history.pastLabels.slice(0, -1),
    pastTimestamps: history.pastTimestamps.slice(0, -1),
    present: previous,
    presentLabel: previousLabel,
    presentTimestamp: previousTs,
    future: [history.present, ...history.future].slice(0, HISTORY_LIMIT),
    futureLabels: [history.presentLabel, ...history.futureLabels].slice(0, HISTORY_LIMIT),
    futureTimestamps: [history.presentTimestamp, ...history.futureTimestamps].slice(
      0,
      HISTORY_LIMIT,
    ),
  }
}

export function redoHistory<T>(history: SpecHistory<T>): SpecHistory<T> {
  const next = history.future[0]
  if (next === undefined) {
    return history
  }
  const nextLabel = history.futureLabels[0] ?? 'Edited stack'
  const nextTs = history.futureTimestamps[0] ?? Date.now()
  return {
    past: [...history.past, history.present].slice(-HISTORY_LIMIT),
    pastLabels: [...history.pastLabels, history.presentLabel].slice(-HISTORY_LIMIT),
    pastTimestamps: [...history.pastTimestamps, history.presentTimestamp].slice(-HISTORY_LIMIT),
    present: next,
    presentLabel: nextLabel,
    presentTimestamp: nextTs,
    future: history.future.slice(1),
    futureLabels: history.futureLabels.slice(1),
    futureTimestamps: history.futureTimestamps.slice(1),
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
  const targetTs = history.pastTimestamps[pastIndex] ?? Date.now()
  const movedFuture = [...history.past.slice(pastIndex + 1), history.present, ...history.future]
  const movedFutureLabels = [
    ...history.pastLabels.slice(pastIndex + 1),
    history.presentLabel,
    ...history.futureLabels,
  ]
  const movedFutureTs = [
    ...history.pastTimestamps.slice(pastIndex + 1),
    history.presentTimestamp,
    ...history.futureTimestamps,
  ]
  return {
    past: history.past.slice(0, pastIndex),
    pastLabels: history.pastLabels.slice(0, pastIndex),
    pastTimestamps: history.pastTimestamps.slice(0, pastIndex),
    present: target,
    presentLabel: targetLabel,
    presentTimestamp: targetTs,
    future: movedFuture.slice(0, HISTORY_LIMIT),
    futureLabels: movedFutureLabels.slice(0, HISTORY_LIMIT),
    futureTimestamps: movedFutureTs.slice(0, HISTORY_LIMIT),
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
  const targetTs = history.futureTimestamps[futureIndex] ?? Date.now()
  const movedPast = [...history.past, history.present, ...history.future.slice(0, futureIndex)]
  const movedPastLabels = [
    ...history.pastLabels,
    history.presentLabel,
    ...history.futureLabels.slice(0, futureIndex),
  ]
  const movedPastTs = [
    ...history.pastTimestamps,
    history.presentTimestamp,
    ...history.futureTimestamps.slice(0, futureIndex),
  ]
  return {
    past: movedPast.slice(-HISTORY_LIMIT),
    pastLabels: movedPastLabels.slice(-HISTORY_LIMIT),
    pastTimestamps: movedPastTs.slice(-HISTORY_LIMIT),
    present: target,
    presentLabel: targetLabel,
    presentTimestamp: targetTs,
    future: history.future.slice(futureIndex + 1),
    futureLabels: history.futureLabels.slice(futureIndex + 1),
    futureTimestamps: history.futureTimestamps.slice(futureIndex + 1),
  }
}
