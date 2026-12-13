import type { AddBlockTarget } from './InspectorParts.tsx'

// Single mutually-exclusive discriminated union for all Studio modal/drawer/popover overlays.
// Makes overlapping overlays (e.g., commandPalette + addOrch, preflight + history) and stale
// payload leakage (addOrchSourceKind, patchPreviewInitialJson, copiedPrompt) unrepresentable.

export type StudioInitialPanel = 'outline' | 'copilot' | 'preflight' | 'history' | 'flowMap'

export type StudioSimpleOverlayKind =
  | 'commandPalette'
  | 'preflight'
  | 'history'
  | 'copilot'
  | 'snapshots'
  | 'publish'
  | 'drift'

export type StudioActiveOverlay =
  | { readonly kind: 'none' }
  | { readonly kind: StudioSimpleOverlayKind }
  | { readonly kind: 'addBlock'; readonly target: AddBlockTarget }
  | { readonly kind: 'addOrch'; readonly sourceKind: 'orchestration' | 'dataService' }
  | { readonly kind: 'aiPrompt'; readonly copied: boolean }
  | { readonly kind: 'patchPreview'; readonly initialJson?: string | undefined }

export const STUDIO_OVERLAY_NONE: StudioActiveOverlay = { kind: 'none' }

/** Maps an initial Studio URL/deep-link panel into its starting overlay variant (if modal/popover). */
export function initialStudioOverlay(panel: StudioInitialPanel | undefined): StudioActiveOverlay {
  if (panel === 'copilot' || panel === 'preflight' || panel === 'history') {
    return { kind: panel }
  }
  return STUDIO_OVERLAY_NONE
}

/** Returns `true` when any Studio overlay (modal, drawer, or popover) is open. */
export function hasStudioOverlay(overlay: StudioActiveOverlay): boolean {
  return overlay.kind !== 'none'
}

/** Toggles a simple overlay: opens it exclusively (closing any other), or closes if already active. */
export function toggleSimpleStudioOverlay(
  current: StudioActiveOverlay,
  kind: StudioSimpleOverlayKind,
): StudioActiveOverlay {
  return current.kind === kind ? STUDIO_OVERLAY_NONE : { kind }
}

/** Opens the Add Orchestration / JDE Data Service overlay with an explicit source kind. */
export function openAddOrchOverlay(
  sourceKind: 'orchestration' | 'dataService',
): StudioActiveOverlay {
  return { kind: 'addOrch', sourceKind }
}

/** Opens the AI catalog prompt modal with a fresh uncopied clipboard state. */
export function openAiPromptOverlay(): StudioActiveOverlay {
  return { kind: 'aiPrompt', copied: false }
}

/** Opens the JSON Patch Preview modal with optional pre-populated JSON payload. */
export function openPatchPreviewOverlay(initialJson?: string): StudioActiveOverlay {
  return { kind: 'patchPreview', ...(initialJson !== undefined ? { initialJson } : {}) }
}

/** Opens the Add Block picker modal for a specific card/container insertion target. */
export function openAddBlockOverlay(target: AddBlockTarget): StudioActiveOverlay {
  return { kind: 'addBlock', target }
}
