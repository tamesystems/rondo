import { describe, expect, it } from 'vite-plus/test'

import { createResourceCache } from './resource-cache.ts'

describe('resource cache ownership', () => {
  it.each([
    ['stock', 'stock'],
    ['stock:A', 'stock:'],
    ['stock/A', 'stock/'],
  ])('invalidating %s with %s detaches its in-flight load', async (key, scope) => {
    const cache = createResourceCache()
    const old = Promise.withResolvers<string>()
    const pending = cache.load(key, () => old.promise)
    cache.invalidate(scope)
    const fresh = cache.load(key, async () => 'fresh')
    old.resolve('stale')
    expect(await pending).toBe('stale')
    expect(await fresh).toBe('fresh')
    expect(cache.get(key)).toBe('fresh')
  })

  it('keeps an explicit set when an older load settles', async () => {
    const cache = createResourceCache()
    const old = Promise.withResolvers<string>()
    const pending = cache.load('stock', () => old.promise)
    cache.set('stock', 'updated')
    old.resolve('stale')
    expect(await pending).toBe('stale')
    expect(cache.get('stock')).toBe('updated')
  })

  it('keeps a set performed by a synchronously starting fetcher', async () => {
    const cache = createResourceCache()
    const pending = cache.load('stock', async () => {
      cache.set('stock', 'updated')
      return 'stale'
    })
    expect(await pending).toBe('stale')
    expect(cache.get('stock')).toBe('updated')
  })

  it('releases a prefetch slot after a synchronous fetcher failure', async () => {
    const cache = createResourceCache({ maxPrefetchInFlight: 1 })
    cache.prefetch('stock', () => {
      throw new Error('offline')
    })
    await expect(cache.load('stock', async () => 'unexpected')).rejects.toThrow('offline')
    await new Promise<void>((resolve) => setImmediate(resolve))
    cache.prefetch('stock', async () => 'restored')
    expect(await cache.load('stock', async () => 'missed')).toBe('restored')
  })

  it.each([NaN, Infinity, 0, -1, 1.5])(
    'rejects invalid cache bounds (%s) at construction',
    (bound) => {
      expect(() => createResourceCache({ maxEntries: bound })).toThrow(
        'maxEntries must be a positive safe integer.',
      )
      expect(() => createResourceCache({ maxPrefetchInFlight: bound })).toThrow(
        'maxPrefetchInFlight must be a positive safe integer.',
      )
    },
  )
})
