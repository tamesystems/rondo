// In-process async FIFO concurrency primitives separated from Tier-0 pure `internal-utils.ts`.

/** Keyed in-process async mutex preserving strict FIFO serialization per key. */
export class KeyedMutex {
  private readonly chains: Map<string, Promise<unknown>> = new Map()

  run<T>(key: string, work: () => Promise<T>): Promise<T> {
    const prev = this.chains.get(key) ?? Promise.resolve()
    const next = prev.then(work)
    const settled = next.then(
      () => undefined,
      () => undefined,
    )
    this.chains.set(key, settled)
    return next.finally(() => {
      if (this.chains.get(key) === settled) {
        this.chains.delete(key)
      }
    })
  }
}

/** Serializes all operations on a single resource in strict FIFO order. */
export class SerialQueue {
  private tail: Promise<unknown> = Promise.resolve()

  run<T>(work: () => Promise<T>): Promise<T> {
    const next = this.tail.then(work)
    this.tail = next.then(
      () => undefined,
      () => undefined,
    )
    return next
  }
}
