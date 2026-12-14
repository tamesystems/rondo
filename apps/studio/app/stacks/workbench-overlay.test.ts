import { describe, expect, it } from 'vite-plus/test'

import {
  advanceDocumentRevision,
  captureDocumentRevision,
  isSameDocumentRevision,
} from './studio/document-revision.ts'
import {
  isWorkbenchOverlay,
  openWorkbenchOverlay,
  toggleWorkbenchOverlay,
  WORKBENCH_OVERLAY_NONE,
} from './workbench-overlay.ts'

describe('Wave C.2 & C.3: document revision tokens and mutually-exclusive Workbench overlay union', () => {
  it('invalidates captured document revision tokens on edit or document switch', () => {
    const rev1 = captureDocumentRevision('held-orders', 1)
    expect(isSameDocumentRevision(rev1, 'held-orders', 1)).toBe(true)
    expect(isSameDocumentRevision(rev1, 'held-orders', advanceDocumentRevision(1))).toBe(false)
    expect(isSameDocumentRevision(rev1, 'address-book', 1)).toBe(false)
    expect(isSameDocumentRevision(undefined, 'held-orders', 1)).toBe(false)
  })

  it('enforces mutually-exclusive top-level Workbench overlays', () => {
    let overlay = WORKBENCH_OVERLAY_NONE
    expect(isWorkbenchOverlay(overlay, 'export')).toBe(false)

    overlay = openWorkbenchOverlay('export')
    expect(isWorkbenchOverlay(overlay, 'export')).toBe(true)
    expect(isWorkbenchOverlay(overlay, 'import')).toBe(false)

    // Opening another modal automatically closes the previous one
    overlay = openWorkbenchOverlay('directAis')
    expect(isWorkbenchOverlay(overlay, 'directAis')).toBe(true)
    expect(isWorkbenchOverlay(overlay, 'export')).toBe(false)

    // Toggling the active overlay closes it; toggling another switches exclusively
    overlay = toggleWorkbenchOverlay(overlay, 'ignitionReauth')
    expect(isWorkbenchOverlay(overlay, 'ignitionReauth')).toBe(true)
    expect(isWorkbenchOverlay(overlay, 'directAis')).toBe(false)

    overlay = toggleWorkbenchOverlay(overlay, 'ignitionReauth')
    expect(overlay).toEqual(WORKBENCH_OVERLAY_NONE)
  })
})
