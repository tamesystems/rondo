import type { StudioNoteContext, StudioUdoNote } from './studio-write-client.ts'
import type {
  StudioUdoType,
  UdoActionSecurity,
  UdoCatalogItem,
  UdoLifecycleState,
} from './udo-catalog.ts'

export interface LifecyclePermissionInput {
  readonly lifecycle: UdoLifecycleState
  readonly udoType: StudioUdoType
  readonly isEmptyDocument: boolean
  readonly hasConflict: boolean
  readonly environmentAllowsWrite: boolean
  readonly editable: boolean
  readonly securityState: 'checking' | 'failed' | 'ready'
  readonly security: UdoActionSecurity | undefined
}

export type LifecycleAction = 'reserve' | 'save' | 'unreserve' | 'saveAs' | 'publish' | 'editNotes'

export interface LifecyclePermission {
  readonly allowed: boolean
  readonly primary: boolean
  readonly reason?: string
}

export interface LifecyclePermissionMatrix {
  readonly status: UdoLifecycleState | 'checking' | 'failed' | 'denied' | 'empty' | 'conflict'
  readonly canInspect: boolean
  readonly actions: Readonly<Record<LifecycleAction, LifecyclePermission>>
}

function blocked(reason: string, primary = false): LifecyclePermission {
  return { allowed: false, primary, reason }
}

function readOnly(
  status: LifecyclePermissionMatrix['status'],
  reason: string,
  copy?: LifecyclePermission,
): LifecyclePermissionMatrix {
  const denied = blocked(reason)
  return {
    status,
    canInspect: status !== 'empty',
    actions: {
      reserve: denied,
      save: denied,
      unreserve: denied,
      saveAs: copy ?? denied,
      publish: denied,
      editNotes: denied,
    },
  }
}

/** Only a completed security check for this type can grant a write. */
export function evaluateLifecyclePermissionMatrix(
  input: LifecyclePermissionInput,
): LifecyclePermissionMatrix {
  const { lifecycle, security, securityState } = input
  if (input.isEmptyDocument) {
    return readOnly('empty', 'Open an object to see the available actions.')
  }
  if (securityState === 'checking') {
    return readOnly('checking', 'Checking your permissions in JD Edwards.')
  }
  if (securityState !== 'ready' || !security || security.udoType !== input.udoType) {
    return readOnly(
      'failed',
      'Could not verify your permissions. Check your connection and try again.',
    )
  }
  if (!security.objectTypeEnabled) {
    return readOnly('denied', 'JD Edwards has disabled this object type for your role.')
  }
  if (input.hasConflict) {
    return readOnly('conflict', 'Resolve the conflict before making changes.')
  }
  if (lifecycle === 'unknown') {
    return readOnly(lifecycle, 'Check the object status in JD Edwards before making changes.')
  }
  if (lifecycle === 'pendingApproval') {
    return readOnly(lifecycle, 'Wait for approval before making changes.')
  }

  return evaluateActions(input, security, lifecycle)
}

function evaluateActions(
  input: LifecyclePermissionInput,
  security: UdoActionSecurity,
  lifecycle: 'shared' | 'inactive' | 'personal' | 'draft' | 'rework' | 'reserved',
): LifecyclePermissionMatrix {
  function permission(authority: boolean, reason: string, primary = false): LifecyclePermission {
    if (!input.environmentAllowsWrite) {
      return blocked('This environment is read-only.', primary)
    }
    if (!input.editable) {
      return blocked('This editor cannot change this object.', primary)
    }
    return authority ? { allowed: true, primary } : blocked(reason, primary)
  }
  const createReason = 'Your role does not allow you to save objects of this type.'
  const reserveReason = 'Your role does not allow you to reserve or release this object.'
  const saveAs = permission(security.createAuthority, createReason)
  if (lifecycle === 'inactive') {
    return readOnly(lifecycle, 'This object is inactive. You can inspect it.', saveAs)
  }

  const shared = lifecycle === 'shared'
  const reserveFirst = blocked('Reserve the shared object before making changes.')
  return {
    status: lifecycle,
    canInspect: true,
    actions: {
      reserve: shared
        ? permission(security.reserveAuthority, reserveReason, true)
        : blocked(
            lifecycle === 'reserved'
              ? 'This object is already reserved.'
              : 'Only shared objects can be reserved.',
          ),
      save: shared ? reserveFirst : permission(security.createAuthority, createReason, true),
      unreserve:
        lifecycle === 'reserved'
          ? permission(security.reserveAuthority, reserveReason)
          : blocked('This object is not reserved.'),
      saveAs,
      publish: shared
        ? reserveFirst
        : permission(
            security.publishAuthority,
            'Your role does not allow you to request publication.',
          ),
      editNotes: shared
        ? reserveFirst
        : permission(security.createAuthority, 'Your role does not allow you to change notes.'),
    },
  }
}

export function selectNoteForEdit(
  notes: readonly StudioUdoNote[],
  noteSequence: number,
): StudioUdoNote | undefined {
  if (!Number.isSafeInteger(noteSequence) || noteSequence < 1) {
    return undefined
  }
  const matches = notes.filter((note) => note.noteSequence === noteSequence)
  return matches.length === 1 ? matches[0] : undefined
}

export function nextNoteSequence(notes: readonly StudioUdoNote[]): number {
  let max = 0
  for (const { noteSequence } of notes) {
    if (
      noteSequence === undefined ||
      !Number.isSafeInteger(noteSequence) ||
      noteSequence < 1 ||
      noteSequence >= Number.MAX_SAFE_INTEGER
    ) {
      throw new Error('Could not determine the next note number. Reload the notes and try again.')
    }
    max = Math.max(max, noteSequence)
  }
  return max + 1
}

export type NoteMutation = Pick<StudioNoteContext, 'productCode' | 'name' | 'description'> & {
  readonly tokenProjectName: string
} & (
    | { readonly kind: 'create' }
    | { readonly kind: 'edit' | 'delete'; readonly noteSequence: number }
  )

export function buildNoteMutationContext(
  notes: readonly StudioUdoNote[],
  mutation: NoteMutation,
): StudioNoteContext {
  const { tokenProjectName, productCode, name, description } = mutation
  const noteSequence =
    mutation.kind === 'create'
      ? nextNoteSequence(notes)
      : selectNoteForEdit(notes, mutation.noteSequence)?.noteSequence
  if (noteSequence === undefined) {
    throw new Error('Reload the notes and select the note again.')
  }
  return { tokenProjectName: tokenProjectName.trim(), noteSequence, productCode, name, description }
}

type PickerItem = Pick<UdoCatalogItem, 'omwObjectName' | 'name'> & {
  readonly description?: string | undefined
}

export function buildAuthoringPickerOptions(items: readonly PickerItem[]) {
  return items.map(({ omwObjectName, name }) => ({
    value: omwObjectName,
    label: name,
    detail: omwObjectName,
  }))
}

export function filterAuthoringPickerItems<T extends PickerItem>(
  items: readonly T[],
  query: string,
): readonly T[] {
  const needle = query.trim().toLowerCase()
  return needle
    ? items.filter(
        (item) =>
          item.name.toLowerCase().includes(needle) ||
          item.omwObjectName.toLowerCase().includes(needle),
      )
    : items
}

export function buildComponentDescriptionIndex(
  items: readonly PickerItem[],
): Readonly<Record<string, string>> {
  const index = Object.create(null) as Record<string, string>
  for (const item of items) {
    const description = item.description?.trim()
    if (description) {
      index[item.omwObjectName] = description
    }
  }
  return index
}
