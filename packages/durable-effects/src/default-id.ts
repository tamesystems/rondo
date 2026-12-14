let fallbackCounter = 0

/** Generates a collision-resistant identifier without depending on DOM or Node type libs. */
export function createDefaultId(): string {
  const maybeCrypto = (globalThis as { readonly crypto?: { readonly randomUUID?: () => string } })
    .crypto
  if (typeof maybeCrypto?.randomUUID === 'function') {
    return maybeCrypto.randomUUID()
  }
  fallbackCounter += 1
  const rand = Math.random().toString(36).slice(2, 10)
  return `de-${Date.now().toString(36)}-${fallbackCounter.toString(36)}-${rand}`
}
