/**
 * Configuration options for `createResourceCache`.
 *
 * @public
 */
export interface ResourceCacheOptions {
  /** Maximum cached entries before oldest entries are evicted (default: 120). */
  readonly maxEntries?: number | undefined
  /** Maximum concurrent background prefetches allowed at once (default: 2). */
  readonly maxPrefetchInFlight?: number | undefined
}

/**
 * Bounded LRU in-memory resource cache with in-flight deduplication and epoch-safe invalidation.
 *
 * @public
 */
export interface ResourceCache {
  /** Synchronous cache read; promotes the entry as most-recently-used. */
  get<T>(key: string): T | undefined
  has(key: string): boolean
  /** Writes a value directly into the bounded LRU cache. */
  set<T>(key: string, value: T): void
  /**
   * Returns a cached entry immediately, deduplicates concurrent calls for the same key,
   * and ignores stale resolutions if `clear()` was called while the request was in flight.
   */
  load<T>(key: string, fetcher: () => Promise<T>): Promise<T>
  /**
   * Warms the cache in the background without duplicating in-flight calls or exceeding
   * `maxPrefetchInFlight`.
   */
  prefetch<T>(key: string, fetcher: () => Promise<T>): void
  /** Invalidates an exact key, or all keys matching a prefix ending with `:` or `/`. */
  invalidate(keyOrPrefix: string): void
  /** Clears all cached entries and invalidates any currently in-flight writes. */
  clear(): void
  readonly size: () => number
}

/**
 * Monotonic generation tracker for discarding stale async completions on rapid transitions.
 *
 * @public
 */
export interface LatestTracker {
  /** Starts a new operation generation and returns its token. */
  begin(): number
  /** Returns true if and only if `token` is still the active generation. */
  isCurrent(token: number): boolean
  /** Cancels any currently running generation so late replies are ignored. */
  cancel(): void
}

/**
 * Creates a monotonic sequence guard for cancelling stale async transitions.
 *
 * @public
 */
export function createLatestTracker(): LatestTracker {
  let seq = 0
  return {
    begin(): number {
      seq += 1
      return seq
    },
    isCurrent(token: number): boolean {
      return token === seq
    },
    cancel(): void {
      seq += 1
    },
  }
}

function writeLru(
  cache: Map<string, unknown>,
  key: string,
  value: unknown,
  maxEntries: number,
): void {
  if (cache.has(key)) {
    cache.delete(key)
  } else if (cache.size >= maxEntries) {
    const oldest = cache.keys().next().value
    if (oldest !== undefined) {
      cache.delete(oldest)
    }
  }
  cache.set(key, value)
}

function positiveCacheBound(name: string, value: number): number {
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new RangeError(`${name} must be a positive safe integer.`)
  }
  return value
}

/**
 * Creates a bounded, epoch-safe in-memory resource cache with in-flight deduplication.
 *
 * @public
 */
export function createResourceCache(options: ResourceCacheOptions = {}): ResourceCache {
  const maxEntries = positiveCacheBound('maxEntries', options.maxEntries ?? 120)
  const maxPrefetchInFlight = positiveCacheBound(
    'maxPrefetchInFlight',
    options.maxPrefetchInFlight ?? 2,
  )
  const entries = new Map<string, unknown>()
  const inFlight = new Map<string, Promise<unknown>>()
  let prefetchActive = 0

  function load<T>(key: string, fetcher: () => Promise<T>): Promise<T> {
    if (entries.has(key)) {
      const value = entries.get(key) as T
      entries.delete(key)
      entries.set(key, value)
      return Promise.resolve(value)
    }
    const existing = inFlight.get(key)
    if (existing !== undefined) {
      return existing as Promise<T>
    }
    // Register the request before invoking the fetcher, which can synchronously invalidate the key.
    let start: (() => void) | undefined
    const pending: Promise<T> = new Promise<T>((resolve) => {
      start = () => resolve(fetchAndCache())
    }).finally(() => {
      if (inFlight.get(key) === pending) {
        inFlight.delete(key)
      }
    })
    async function fetchAndCache(): Promise<T> {
      const value = await fetcher()
      if (inFlight.get(key) === pending) {
        writeLru(entries, key, value, maxEntries)
      }
      return value
    }
    inFlight.set(key, pending)
    start?.()
    return pending
  }

  return {
    get<T>(key: string): T | undefined {
      if (!entries.has(key)) {
        return undefined
      }
      const value = entries.get(key) as T
      entries.delete(key)
      entries.set(key, value)
      return value
    },

    has(key: string): boolean {
      return entries.has(key)
    },

    set<T>(key: string, value: T): void {
      inFlight.delete(key)
      writeLru(entries, key, value, maxEntries)
    },

    load,

    prefetch<T>(key: string, fetcher: () => Promise<T>): void {
      if (entries.has(key) || inFlight.has(key) || prefetchActive >= maxPrefetchInFlight) {
        return
      }
      prefetchActive += 1
      void load(key, fetcher)
        .catch(() => undefined)
        .finally(() => {
          prefetchActive = Math.max(0, prefetchActive - 1)
        })
    },

    invalidate(keyOrPrefix: string): void {
      if (keyOrPrefix.endsWith(':') || keyOrPrefix.endsWith('/')) {
        for (const map of [entries, inFlight]) {
          for (const key of map.keys()) {
            if (key.startsWith(keyOrPrefix)) {
              map.delete(key)
            }
          }
        }
        return
      }
      inFlight.delete(keyOrPrefix)
      entries.delete(keyOrPrefix)
    },

    clear(): void {
      entries.clear()
      inFlight.clear()
    },

    size: () => entries.size,
  }
}
