// Single mutually-exclusive discriminated union for all top-level Rondo Studio Workbench modals.
// Replaces 6 independent boolean flags (`exportModalOpen`, `importModalOpen`, `directAisModalOpen`,
// `healthModalOpen`, `promotionModalOpen`, `ignitionReauthOpen`) so overlapping modals are
// unrepresentable at compile time.

export type WorkbenchModalKind =
  | 'export'
  | 'import'
  | 'directAis'
  | 'health'
  | 'promotion'
  | 'ignitionReauth'

export type WorkbenchActiveOverlay =
  | { readonly kind: 'none' }
  | { readonly kind: WorkbenchModalKind }

export const WORKBENCH_OVERLAY_NONE: WorkbenchActiveOverlay = { kind: 'none' }

/** Returns `true` iff the specified Workbench modal is currently active. */
export function isWorkbenchOverlay(
  overlay: WorkbenchActiveOverlay,
  kind: WorkbenchModalKind,
): boolean {
  return overlay.kind === kind
}

/** Opens a Workbench modal exclusively (automatically closing any other open modal). */
export function openWorkbenchOverlay(kind: WorkbenchModalKind): WorkbenchActiveOverlay {
  return { kind }
}

/** Toggles a Workbench modal: closes it if already active, otherwise opens it exclusively. */
export function toggleWorkbenchOverlay(
  current: WorkbenchActiveOverlay,
  kind: WorkbenchModalKind,
): WorkbenchActiveOverlay {
  return current.kind === kind ? WORKBENCH_OVERLAY_NONE : { kind }
}
