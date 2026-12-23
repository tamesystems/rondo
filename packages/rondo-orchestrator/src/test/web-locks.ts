/** Minimal serialized Web Locks implementation for happy-dom tests (matches browser `navigator.locks`). */
export function createTestWebLocks() {
  const active = new Set<string>()
  const chains = new Map<string, Promise<void>>()
  return {
    async request<T>(
      name: string,
      options: { readonly ifAvailable?: boolean | undefined },
      callback: (lock: { readonly name: string } | null) => T | Promise<T>,
    ): Promise<T> {
      if (options.ifAvailable === true && active.has(name)) {
        return await callback(null)
      }
      const prev = chains.get(name) ?? Promise.resolve()
      const next = prev.then(async () => {
        active.add(name)
        try {
          return await callback({ name })
        } finally {
          active.delete(name)
        }
      })
      const settled = next.then(
        () => undefined,
        () => undefined,
      )
      chains.set(name, settled)
      try {
        return await next
      } finally {
        if (chains.get(name) === settled) {
          chains.delete(name)
        }
      }
    },
  }
}

/** Installs a serialized `navigator.locks` stub for happy-dom tests and returns a restore callback. */
export function installTestWebLocks(): () => void {
  const nav = globalThis.navigator as unknown as Record<string, unknown>
  const prevDesc = Object.getOwnPropertyDescriptor(nav, 'locks')
  Object.defineProperty(nav, 'locks', {
    value: createTestWebLocks(),
    configurable: true,
    writable: true,
  })
  return () => {
    if (prevDesc) {
      Object.defineProperty(nav, 'locks', prevDesc)
    } else {
      delete nav['locks']
    }
  }
}
