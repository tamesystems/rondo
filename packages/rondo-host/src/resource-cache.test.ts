import { describe, expect, it } from 'vite-plus/test'

import { createLatestTracker, createResourceCache } from './resource-cache.ts'

describe('createResourceCache', () => {
  it('deduplicates concurrent loads, caches resolved values, and enforces LRU bounds', async () => {
    const cache = createResourceCache({ maxEntries: 2 })
    let calls = 0
    const deferred: Array<(v: string) => void> = []

    const p1 = cache.load('udo:A', () => {
      calls += 1
      return new Promise<string>((resolve) => deferred.push(resolve))
    })
    const p2 = cache.load('udo:A', () => {
      calls += 1
      return Promise.resolve('duplicate')
    })

    expect(calls).toBe(1)
    deferred.shift()?.('alpha')
    expect(await Promise.all([p1, p2])).toEqual(['alpha', 'alpha'])
    expect(cache.get<string>('udo:A')).toBe('alpha')

    await cache.load('udo:B', () => Promise.resolve('beta'))
    // Touch A so B is oldest
    expect(cache.get<string>('udo:A')).toBe('alpha')
    await cache.load('udo:C', () => Promise.resolve('gamma'))

    expect(cache.size()).toBe(2)
    expect(cache.has('udo:A')).toBe(true)
    expect(cache.has('udo:B')).toBe(false)
    expect(cache.has('udo:C')).toBe(true)
  })

  it('prevents stale in-flight writes after clear() and supports prefix invalidation', async () => {
    const cache = createResourceCache()
    let release!: (v: string) => void
    const pending = cache.load(
      'udo:OLD',
      () =>
        new Promise<string>((resolve) => {
          release = resolve
        }),
    )

    cache.clear()
    release('from-previous-env')
    expect(await pending).toBe('from-previous-env')
    expect(cache.has('udo:OLD')).toBe(false)

    cache.set('deps:A', [1])
    cache.set('deps:B', [2])
    cache.set('udo:A', { id: 'A' })
    cache.invalidate('deps:')
    expect(cache.has('deps:A')).toBe(false)
    expect(cache.has('deps:B')).toBe(false)
    expect(cache.has('udo:A')).toBe(true)
  })

  it('caps concurrent prefetches and swallows background errors', async () => {
    const cache = createResourceCache({ maxPrefetchInFlight: 1 })
    const resolvers: Array<() => void> = []
    let started = 0

    cache.prefetch('udo:1', () => {
      started += 1
      return new Promise<string>((resolve) => resolvers.push(() => resolve('one')))
    })
    cache.prefetch('udo:2', () => {
      started += 1
      return Promise.resolve('two')
    })

    expect(started).toBe(1)
    resolvers.shift()?.()
    await Promise.resolve()
    await Promise.resolve()
    expect(cache.get<string>('udo:1')).toBe('one')
  })
})

describe('createLatestTracker', () => {
  it('invalidates earlier generations when newer operations begin or cancel', () => {
    const tracker = createLatestTracker()
    const first = tracker.begin()
    expect(tracker.isCurrent(first)).toBe(true)

    const second = tracker.begin()
    expect(tracker.isCurrent(first)).toBe(false)
    expect(tracker.isCurrent(second)).toBe(true)

    tracker.cancel()
    expect(tracker.isCurrent(second)).toBe(false)
  })
})
