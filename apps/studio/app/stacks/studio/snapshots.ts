import { parseStackSpec, type StackSpec } from '@tamesystems/rondo-stacks'

// Named version snapshots persisted per Stack in browser localStorage.

const SNAPSHOT_KEY_PREFIX = 'e1-stacks.snapshots.v1.'
const MAX_SNAPSHOTS_PER_STACK = 25

export interface StackSnapshot {
  readonly id: string
  readonly stackId: string
  readonly name: string
  readonly createdAt: string
  readonly cardCount: number
  readonly orchestrationCount: number
  readonly spec: StackSpec
}

function storageKey(stackId: string): string {
  return `${SNAPSHOT_KEY_PREFIX}${stackId}`
}

function readStorage(): Storage | undefined {
  try {
    return typeof localStorage === 'undefined' ? undefined : localStorage
  } catch {
    return undefined
  }
}

function parseSnapshotItem(item: unknown, stackId: string): StackSnapshot | undefined {
  if (typeof item !== 'object' || item === null) {
    return undefined
  }
  const rec = item as Record<string, unknown>
  if (
    typeof rec.id !== 'string' ||
    typeof rec.name !== 'string' ||
    typeof rec.createdAt !== 'string'
  ) {
    return undefined
  }
  const specResult = parseStackSpec(rec.spec)
  if (!specResult.ok) {
    return undefined
  }
  return {
    id: rec.id,
    stackId,
    name: rec.name,
    createdAt: rec.createdAt,
    cardCount: specResult.spec.cards.length,
    orchestrationCount: Object.keys(specResult.spec.orchestrations).length,
    spec: specResult.spec,
  }
}

/** Lists saved snapshots for `stackId`, newest first, ignoring any corrupt entries. */
export function listSnapshots(
  stackId: string,
  storage: Storage | undefined = readStorage(),
): StackSnapshot[] {
  if (!storage || stackId.trim() === '') {
    return []
  }
  try {
    const raw = storage.getItem(storageKey(stackId))
    if (!raw) {
      return []
    }
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) {
      return []
    }
    return parsed
      .map((item) => parseSnapshotItem(item, stackId))
      .filter((entry): entry is StackSnapshot => entry !== undefined)
  } catch {
    return []
  }
}

function writeSnapshots(
  stackId: string,
  snapshots: readonly StackSnapshot[],
  storage: Storage | undefined = readStorage(),
): void {
  if (!storage) {
    return
  }
  try {
    storage.setItem(
      storageKey(stackId),
      JSON.stringify(snapshots.slice(0, MAX_SNAPSHOTS_PER_STACK)),
    )
  } catch {
    // Ignore quota errors gracefully.
  }
}

/** Saves a named restore point for `spec` and returns the updated snapshot list. */
export function saveSnapshot(
  spec: StackSpec,
  name: string,
  now = new Date(),
  storage: Storage | undefined = readStorage(),
): StackSnapshot[] {
  const existing = listSnapshots(spec.meta.id, storage)
  const cleanName =
    name.trim() ||
    `Snapshot ${now.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' })}`
  const entry: StackSnapshot = {
    id: `snap-${now.getTime()}-${Math.random().toString(36).slice(2, 6)}`,
    stackId: spec.meta.id,
    name: cleanName,
    createdAt: now.toISOString(),
    cardCount: spec.cards.length,
    orchestrationCount: Object.keys(spec.orchestrations).length,
    spec: structuredClone(spec),
  }
  const next = [entry, ...existing].slice(0, MAX_SNAPSHOTS_PER_STACK)
  writeSnapshots(spec.meta.id, next, storage)
  return next
}

/** Removes a saved snapshot by ID and returns the remaining list. */
export function deleteSnapshot(
  stackId: string,
  snapshotId: string,
  storage: Storage | undefined = readStorage(),
): StackSnapshot[] {
  const next = listSnapshots(stackId, storage).filter((snap) => snap.id !== snapshotId)
  writeSnapshots(stackId, next, storage)
  return next
}
