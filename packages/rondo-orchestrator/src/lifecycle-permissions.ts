import {
  isWriteAllowedEnvironment,
  type StudioNoteContext,
  type StudioUdoNote,
  type StudioWriteClient,
  type StudioWritePolicy,
} from './studio-write-client.ts'
import type {
  StudioUdoType,
  UdoActionSecurity,
  UdoCatalogItem,
  UdoLifecycleState,
} from './udo-catalog.ts'

export interface StudioWriteAuthorityInput {
  readonly environment?: string | undefined
  readonly readEnvironment?: string | undefined
  readonly writeClient?:
    | Pick<StudioWriteClient, 'environment' | 'canWriteInEnvironment'>
    | undefined
  readonly canWriteInEnvironment?: boolean | undefined
  readonly targetEnvironment?: string | undefined
  readonly policy?: StudioWritePolicy | undefined
}

export interface StudioWriteAuthorityResult {
  readonly allowed: boolean
  readonly environment: string
  readonly reason?: string | undefined
}

function isWriteClientBlocked(input: StudioWriteAuthorityInput, env: string): boolean {
  if (input.writeClient === undefined) {
    return input.canWriteInEnvironment === false
  }
  const clientEnv = input.writeClient.environment.trim()
  return (
    input.writeClient.canWriteInEnvironment !== true ||
    !isWriteAllowedEnvironment(clientEnv, input.policy) ||
    clientEnv.toUpperCase() !== env.toUpperCase()
  )
}

function secondaryWriteBlockReason(
  input: StudioWriteAuthorityInput,
  env: string,
): string | undefined {
  const readEnv = input.readEnvironment?.trim()
  if (readEnv && readEnv.toUpperCase() !== env.toUpperCase()) {
    return `Connected read environment (${readEnv}) does not match write environment (${env}).`
  }
  if (isWriteClientBlocked(input, env)) {
    return `This session cannot save changes in ${env}.`
  }
  const targetEnv = input.targetEnvironment?.trim()
  if (targetEnv && !isWriteAllowedEnvironment(targetEnv, input.policy)) {
    return `Saving a target for ${targetEnv} is blocked. Switch to a development or sandbox target.`
  }
  return undefined
}

/** Single canonical environment write-authority check shared across Studio panels and editors. */
export function resolveStudioWriteAuthority(
  input: StudioWriteAuthorityInput,
): StudioWriteAuthorityResult {
  const env = (input.environment ?? input.writeClient?.environment ?? '').trim()
  if (!env) {
    return {
      allowed: false,
      environment: '',
      reason: 'Confirm the JD Edwards environment before making changes.',
    }
  }
  if (!isWriteAllowedEnvironment(env, input.policy)) {
    return {
      allowed: false,
      environment: env,
      reason: `Changes are blocked in ${env}. Switch to a development or sandbox environment.`,
    }
  }
  const reason = secondaryWriteBlockReason(input, env)
  return reason ? { allowed: false, environment: env, reason } : { allowed: true, environment: env }
}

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

export function readOnly(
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
    return readOnly(
      'denied',
      'UDO security has turned off this object type for your role. Ask a security administrator to turn it on.',
    )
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
  const createReason =
    'Your role lacks UDO create authority for this object type. Ask a security administrator to grant it.'
  const reserveReason =
    'Your role lacks UDO reserve authority for this object type. Ask a security administrator to grant it.'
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
            'Your role lacks UDO publish authority for this object type. Ask a security administrator to grant it.',
          ),
      editNotes: shared
        ? reserveFirst
        : permission(
            security.createAuthority,
            'Changing notes needs UDO create authority for this object type. Ask a security administrator to grant it.',
          ),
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
