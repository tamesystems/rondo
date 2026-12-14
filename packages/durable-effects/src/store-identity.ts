import type { JournalStore } from './types.ts'

// Maps wrapper stores (`createFaultyJournalStore`, `createTracingJournalStore`) back to their
// underlying root `JournalStore` so active-dispatch ownership in `runDurableEffect`,
// `runDurableSteps`, and `reconcileAttempt` stays consistent across per-actor wrappers.
const wrappedStoreRoots = new WeakMap<JournalStore, JournalStore>()

export function registerWrappedJournalStore(wrapper: JournalStore, inner: JournalStore): void {
  wrappedStoreRoots.set(wrapper, resolveRootJournalStore(inner))
}

export function resolveRootJournalStore(store: JournalStore): JournalStore {
  let current = store
  const seen = new Set<JournalStore>()
  while (wrappedStoreRoots.has(current) && !seen.has(current)) {
    seen.add(current)
    const next = wrappedStoreRoots.get(current)
    if (next === undefined) {
      break
    }
    current = next
  }
  return current
}
