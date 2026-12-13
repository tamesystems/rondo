// Coordinates nested Escape-key dismissal across ModalDialog, DetailDrawer, and LookupField
// so pressing Escape only ever closes the top-most open overlay layer.

const activeLayers: string[] = []

/** Pushes an overlay layer onto the top of the stack and returns a cleanup callback. */
export function registerOverlayLayer(id: string): () => void {
  const existing = activeLayers.indexOf(id)
  if (existing >= 0) {
    activeLayers.splice(existing, 1)
  }
  activeLayers.push(id)
  return () => {
    const idx = activeLayers.indexOf(id)
    if (idx >= 0) {
      activeLayers.splice(idx, 1)
    }
  }
}

/** Returns true when `id` is currently the top-most registered overlay layer. */
export function isTopOverlayLayer(id: string): boolean {
  return activeLayers.length > 0 && activeLayers[activeLayers.length - 1] === id
}

/** Returns true when any modal/drawer overlay is currently registered. */
export function hasActiveOverlayLayer(): boolean {
  return activeLayers.length > 0
}
