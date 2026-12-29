import { type RemixNode } from 'remix/component'
import {
  type StackDragTarget,
  type StackPatch,
  type StackSelection,
  type StackSpec,
} from '@tamesystems/rondo-stacks'
import { visuallyHidden } from '@tamesystems/rondo-ui'
import { createDomSampler, d, startDeclarativeDrag, type Candidate } from './declarative-drag.ts'
import {
  captureDocumentRevision,
  isSameDocumentRevision,
  type DocumentRevisionToken,
} from './document-revision.ts'
import { buildDeleteSelectionPatch, buildDuplicateSelectionPatch } from './studio-helpers.ts'
import { renderCardPills } from './StudioTopBar.tsx'
import {
  menuActionItemId,
  renderVisualStudioMoveMenu,
  type VisualStudioMenuAction,
  type VisualStudioMoveMenuAnchor,
} from './visual-studio-move-menu.tsx'
import {
  buildVisualStudioMovePlan,
  chooseNeighbourCandidate,
  commitVisualStudioMove,
  dragTargetFromKey,
  dragTargetFromSelection,
  selectionFromDragTarget,
  type VisualStudioMoveCandidate,
  type VisualStudioMoveCommand,
} from './visual-studio-moves.ts'
import {
  clearActiveDrag,
  commitStudioSpec,
  describePatchLabel,
  hasOpenStudioOverlay,
  studioScope,
  type StudioMoveMenuState,
  type StudioState,
} from './visual-studio-state.ts'

export function launchD2Drag(options: {
  readonly st: StudioState
  readonly spec: StackSpec
  readonly target: StackDragTarget
  readonly event: PointerEvent
  readonly sourceEl: HTMLElement
  readonly hostEl: HTMLElement
  readonly renderCandidate: (candidateSpec: StackSpec) => RemixNode
  readonly onCommit: (next: StackSpec) => void
  readonly onRender: () => void
}): void {
  const plan = buildVisualStudioMovePlan(options.spec, options.target)
  if (plan.candidates.length <= 1) {
    return
  }
  const candidates: readonly Candidate<VisualStudioMoveCommand, StackSpec>[] = plan.candidates.map(
    (candidate) => ({
      id: candidate.id,
      label: candidate.label,
      move: candidate.command,
      state: () => candidate.state,
    }),
  )
  clearActiveDrag(options.st)
  const dragToken = options.st.dragGuard.begin(studioScope(options.st, plan.dragKey))
  const isCurrent = () =>
    options.st.dragGuard.isCurrent(dragToken, studioScope(options.st, plan.dragKey))
  const dragSpec = d.closest(candidates, { stickiness: 6 }).withFloating().whenOutside('origin')
  options.st.disposeActiveDrag = startDeclarativeDrag({
    event: options.event,
    sourceEl: options.sourceEl,
    hostEl: options.hostEl,
    dragKey: plan.dragKey,
    signal: options.st.ownerSignal,
    sampler: createDomSampler({
      hostEl: options.hostEl,
      dragKey: plan.dragKey,
      renderCandidate: options.renderCandidate,
    }),
    dragSpec,
    validateCommit: isCurrent,
    onPreview: (nextSpec, activeKey) => {
      if (!isCurrent()) {
        return
      }
      options.st.dragPreviewSpec = nextSpec
      options.st.activeDragId = activeKey
      options.onRender()
    },
    onCommit: (finalSpec) => {
      if (!isCurrent()) {
        return
      }
      clearActiveDrag(options.st)
      if (finalSpec !== options.spec) {
        options.onCommit(finalSpec)
      } else {
        options.onRender()
      }
    },
    onCancel: () => {
      if (!isCurrent()) {
        return
      }
      clearActiveDrag(options.st)
      options.onRender()
    },
    onEnd: () => {
      if (!isCurrent()) {
        return
      }
      if (
        options.st.activeDragId !== undefined ||
        options.st.dragPreviewSpec !== undefined ||
        options.st.disposeActiveDrag !== undefined
      ) {
        clearActiveDrag(options.st)
        options.onRender()
      }
    },
  })
}

export function startCanvasDragSession(options: {
  readonly st: StudioState
  readonly baseSpec: StackSpec
  readonly target: StackDragTarget
  readonly event: PointerEvent
  readonly sourceEl: HTMLElement
  readonly onCommit: (next: StackSpec) => void
  readonly onRender: () => void
}): void {
  if (!options.st.canvasHostEl || !options.st.canvasProbeRender) {
    return
  }
  const renderCandidate = options.st.canvasProbeRender
  launchD2Drag({
    st: options.st,
    spec: options.baseSpec,
    target: options.target,
    event: options.event,
    sourceEl: options.sourceEl,
    hostEl: options.st.canvasHostEl,
    renderCandidate,
    onCommit: options.onCommit,
    onRender: options.onRender,
  })
}

export function startCardDragSession(options: {
  readonly st: StudioState
  readonly baseSpec: StackSpec
  readonly cardId: string
  readonly event: PointerEvent
  readonly sourceEl: HTMLElement
  readonly hostEl: HTMLElement
  readonly onCommit: (next: StackSpec) => void
  readonly onRender: () => void
}): void {
  launchD2Drag({
    st: options.st,
    spec: options.baseSpec,
    target: { kind: 'card', cardId: options.cardId },
    event: options.event,
    sourceEl: options.sourceEl,
    hostEl: options.hostEl,
    renderCandidate: (candidate) =>
      renderCardPills(candidate.cards, options.st.activeCardId || options.cardId, () => {}, {
        activeDragId: options.st.activeDragId,
        onDragCardPointerDown: candidate.cards.length > 1 ? () => undefined : undefined,
      }),
    onCommit: options.onCommit,
    onRender: options.onRender,
  })
}

function anchorRectOf(element: HTMLElement | undefined): VisualStudioMoveMenuAnchor {
  if (element === undefined) {
    return { left: 16, top: 56, width: 0, height: 0 }
  }
  const rect = element.getBoundingClientRect()
  return { left: rect.left, top: rect.top, width: rect.width, height: rect.height }
}

function moveMenuLabel(target: StackDragTarget): string {
  switch (target.kind) {
    case 'card':
      return 'Move card to…'
    case 'block':
      return 'Move block to…'
    case 'field':
      return 'Move field to…'
    case 'column':
      return 'Move column to…'
  }
}

function openStudioMoveMenu(options: {
  readonly st: StudioState
  readonly spec: StackSpec
  readonly target: StackDragTarget
  readonly anchor: VisualStudioMoveMenuAnchor
  readonly onRender: () => void
}): void {
  const plan = buildVisualStudioMovePlan(options.spec, options.target)
  if (plan.draggable.length === 0) {
    return
  }
  options.st.moveMenu = {
    ticket: captureDocumentRevision(options.st.trackedSpecId, options.st.documentRevision),
    dragKey: plan.dragKey,
    selection: selectionFromDragTarget(options.target),
    candidates: plan.draggable,
    actions: [],
    anchor: options.anchor,
    label: moveMenuLabel(options.target),
    focusedItemId: plan.draggable[0]?.id,
    focusPending: true,
  }
  options.onRender()
}

function contextMenuLabel(selection: StackSelection): string {
  switch (selection.kind) {
    case 'card':
      return 'Card actions'
    case 'block':
      return 'Block actions'
    case 'field':
      return 'Field actions'
    case 'column':
      return 'Column actions'
    case 'action':
      return 'Button actions'
    case 'orchestration':
    case 'script':
    case 'stack':
      return 'Item actions'
  }
}

function buildContextMenuActions(
  spec: StackSpec,
  selection: StackSelection,
): readonly VisualStudioMenuAction[] {
  const actions: VisualStudioMenuAction[] = []
  if (buildDuplicateSelectionPatch(spec, selection) !== undefined) {
    actions.push({ id: 'duplicate', label: 'Duplicate', shortcut: '⌘D' })
  }
  if (buildDeleteSelectionPatch(selection) !== undefined) {
    actions.push({ id: 'delete', label: 'Delete', shortcut: '⌫', destructive: true })
  }
  return actions
}

function deleteToastMessage(selection: StackSelection): string {
  switch (selection.kind) {
    case 'block':
      return 'Removed block'
    case 'field':
      return 'Removed field'
    case 'action':
      return 'Removed button'
    case 'column':
      return 'Removed column'
    case 'card':
    case 'orchestration':
    case 'script':
    case 'stack':
      return 'Removed item'
  }
}

function parseActionContextTarget(raw: string | undefined): StackSelection | undefined {
  if (raw === undefined) {
    return undefined
  }
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>
    if (
      parsed['kind'] === 'action' &&
      typeof parsed['cardId'] === 'string' &&
      typeof parsed['blockId'] === 'string' &&
      typeof parsed['buttonId'] === 'string'
    ) {
      return {
        kind: 'action',
        cardId: parsed['cardId'],
        blockId: parsed['blockId'],
        buttonId: parsed['buttonId'],
      }
    }
  } catch {
    return undefined
  }
  return undefined
}

function focusDragItem(dragKey: string): void {
  queueMicrotask(() => {
    const items = Array.from(document.querySelectorAll<HTMLElement>('[data-drag-id]'))
    items.find((el) => el.dataset['dragId'] === dragKey)?.focus()
  })
}

function closeStudioMoveMenu(st: StudioState, onRender: () => void): void {
  if (st.moveMenu === undefined) {
    return
  }
  const returnDragKey = st.moveMenu.dragKey
  st.moveMenu = undefined
  onRender()
  if (returnDragKey !== undefined) {
    focusDragItem(returnDragKey)
  }
}

function commitMoveMenuAction(options: {
  readonly st: StudioState
  readonly currentSpec: StackSpec
  readonly menu: StudioMoveMenuState
  readonly action: VisualStudioMenuAction
  readonly applyPatch: (patch: StackPatch, nextSelection?: StackSelection) => boolean
  readonly duplicateSelection: (target: StackSelection) => void
  readonly onRender: () => void
}): void {
  const { st, menu, action, applyPatch, duplicateSelection, onRender } = options
  if (!isSameDocumentRevision(menu.ticket, st.trackedSpecId, st.documentRevision)) {
    st.moveMenu = undefined
    st.moveAnnouncement = 'This stack changed before the action. Try again.'
    onRender()
    return
  }
  st.moveMenu = undefined
  if (action.id === 'duplicate') {
    duplicateSelection(menu.selection)
    st.moveAnnouncement = 'Duplicated item'
    onRender()
    return
  }
  const deletePlan = buildDeleteSelectionPatch(menu.selection)
  if (deletePlan && applyPatch(deletePlan.patch, deletePlan.nextSelection)) {
    const message = deleteToastMessage(menu.selection)
    st.undoToast = { kind: 'undo', message, revision: st.documentRevision }
    st.moveAnnouncement = message
    onRender()
  }
}

function commitMoveCandidate(options: {
  readonly st: StudioState
  readonly currentSpec: StackSpec
  readonly ticket: DocumentRevisionToken
  readonly dragKey: string
  readonly candidate: VisualStudioMoveCandidate
  readonly onChange: (next: StackSpec) => void
  readonly onRender: () => void
}): void {
  const hadMenu = options.st.moveMenu !== undefined
  const result = commitVisualStudioMove({
    ticket: options.ticket,
    currentDocumentId: options.st.trackedSpecId,
    currentRevision: options.st.documentRevision,
    currentSpec: options.currentSpec,
    candidate: options.candidate,
    commit: (next, command) => {
      options.st.moveMenu = undefined
      options.st.moveAnnouncement = `Moved to ${options.candidate.label}`
      commitStudioSpec(
        options.st,
        next,
        options.onChange,
        options.onRender,
        undefined,
        describePatchLabel(command, options.currentSpec),
      )
      focusDragItem(options.dragKey)
    },
  })
  if (result !== 'applied') {
    options.st.moveMenu = undefined
    options.st.moveAnnouncement =
      result === 'rejected'
        ? 'This stack changed before the move. Choose the move again.'
        : 'That move would not change the stack.'
    options.onRender()
    if (hadMenu) {
      focusDragItem(options.dragKey)
    }
  }
}

function resolveMoveTargetForEvent(options: {
  readonly event: KeyboardEvent
  readonly spec: StackSpec
  readonly st: StudioState
}): { readonly target: StackDragTarget; readonly element: HTMLElement | undefined } | undefined {
  const eventTarget =
    options.event.target instanceof HTMLElement
      ? options.event.target.closest<HTMLElement>('[data-drag-id]')
      : null
  const activeTarget =
    typeof document !== 'undefined' && document.activeElement instanceof HTMLElement
      ? document.activeElement.closest<HTMLElement>('[data-drag-id]')
      : null
  const itemElement = eventTarget ?? activeTarget
  if (itemElement !== null) {
    const dragKey = itemElement.dataset['dragId']
    if (dragKey !== undefined) {
      const target = dragTargetFromKey(options.spec, dragKey)
      if (target !== undefined) {
        return { target, element: itemElement }
      }
    }
  }
  const selectionTarget = dragTargetFromSelection(options.st.selection)
  if (selectionTarget === undefined) {
    return undefined
  }
  const dragKey = buildVisualStudioMovePlan(options.spec, selectionTarget).dragKey
  const element = document.querySelector<HTMLElement>(`[data-drag-id="${dragKey}"]`) ?? undefined
  return { target: selectionTarget, element }
}

interface MoveKeyOptions {
  readonly event: KeyboardEvent
  readonly st: StudioState
  readonly spec: StackSpec
  readonly onChange: (next: StackSpec) => void
  readonly applyPatch: (patch: StackPatch, nextSelection?: StackSelection) => boolean
  readonly duplicateSelection: (target: StackSelection) => void
  readonly onRender: () => void
}

function handleMoveMenuShortcut(options: MoveKeyOptions): boolean {
  const { event, st, spec, onRender } = options
  if (st.moveMenu !== undefined) {
    return false
  }
  const { target, element } = resolveMoveTargetForEvent(options) ?? {
    target: undefined,
    element: undefined,
  }
  if (target === undefined) {
    return false
  }
  event.preventDefault()
  openStudioMoveMenu({
    st,
    spec,
    target,
    anchor: anchorRectOf(element),
    onRender,
  })
  return true
}

function handleNeighbourMoveKey(options: MoveKeyOptions): boolean {
  const { event, st, spec, onChange, onRender } = options
  if (!event.altKey || (event.key !== 'ArrowUp' && event.key !== 'ArrowDown')) {
    return false
  }
  const resolved = resolveMoveTargetForEvent(options)
  if (resolved === undefined) {
    return false
  }
  event.preventDefault()
  const plan = buildVisualStudioMovePlan(spec, resolved.target)
  const direction = event.key === 'ArrowUp' ? -1 : 1
  const choice = chooseNeighbourCandidate(plan, plan.origin?.id, direction)
  if (choice.candidate === undefined) {
    st.moveAnnouncement =
      choice.edge === 'top'
        ? 'Already at the start (top edge) of this lane.'
        : 'Already at the end (bottom edge) of this lane.'
    onRender()
    return true
  }
  commitMoveCandidate({
    st,
    currentSpec: spec,
    ticket: captureDocumentRevision(st.trackedSpecId, st.documentRevision),
    dragKey: plan.dragKey,
    candidate: choice.candidate,
    onChange,
    onRender,
  })
  return true
}

function handleStudioMoveKeyDown(options: MoveKeyOptions): boolean {
  if (options.st.moveMenu !== undefined) {
    return handleOpenMoveMenuKeyDown(options)
  }
  const isMoveMenuKey =
    (options.event.key === 'F10' && options.event.shiftKey) || options.event.key === 'ContextMenu'
  return isMoveMenuKey ? handleMoveMenuShortcut(options) : handleNeighbourMoveKey(options)
}

function moveMenuNextIndex(key: string, currentIndex: number, length: number): number | undefined {
  if (length === 0) {
    return undefined
  }
  if (key === 'Home') {
    return 0
  }
  if (key === 'End') {
    return length - 1
  }
  const base = currentIndex < 0 ? 0 : currentIndex
  if (key === 'ArrowDown') {
    return (base + 1) % length
  }
  return (base - 1 + length) % length
}

function moveMenuItemIds(menu: StudioMoveMenuState): readonly string[] {
  return [
    ...menu.candidates.map((item) => item.id),
    ...menu.actions.map((action) => menuActionItemId(action.id)),
  ]
}

function focusMoveMenuItem(id: string): void {
  const items = Array.from(
    document.querySelectorAll<HTMLElement>(
      '[data-visual-studio-move-menu="true"] [role="menuitem"]',
    ),
  )
  items.find((item) => item.dataset['menuItemId'] === id)?.focus()
}

function chooseMoveMenuKeyItem(options: MoveKeyOptions, menu: StudioMoveMenuState): void {
  const targetItem =
    options.event.target instanceof HTMLElement
      ? options.event.target.closest<HTMLElement>('[role="menuitem"]')
      : null
  const targetItemId = targetItem?.dataset['menuItemId'] ?? menu.focusedItemId
  const action = menu.actions.find((item) => menuActionItemId(item.id) === targetItemId)
  if (action !== undefined) {
    commitMoveMenuAction({
      st: options.st,
      currentSpec: options.spec,
      menu,
      action,
      applyPatch: options.applyPatch,
      duplicateSelection: options.duplicateSelection,
      onRender: options.onRender,
    })
    return
  }
  const candidate = menu.candidates.find((item) => item.id === targetItemId) ?? menu.candidates[0]
  if (candidate === undefined || menu.dragKey === undefined) {
    return
  }
  commitMoveCandidate({
    st: options.st,
    currentSpec: options.spec,
    ticket: menu.ticket,
    dragKey: menu.dragKey,
    candidate,
    onChange: options.onChange,
    onRender: options.onRender,
  })
}

function handleOpenMoveMenuKeyDown(options: MoveKeyOptions): boolean {
  const { event, st, onRender } = options
  const menu = st.moveMenu
  if (menu === undefined) {
    return false
  }
  if (event.key === 'Escape') {
    event.preventDefault()
    closeStudioMoveMenu(st, onRender)
    return true
  }
  const navigationKeys = new Set(['ArrowDown', 'ArrowUp', 'Home', 'End'])
  if (navigationKeys.has(event.key)) {
    event.preventDefault()
    const itemIds = moveMenuItemIds(menu)
    const nextIndex = moveMenuNextIndex(
      event.key,
      itemIds.findIndex((id) => id === menu.focusedItemId),
      itemIds.length,
    )
    const nextId = nextIndex === undefined ? undefined : itemIds[nextIndex]
    if (nextId !== undefined) {
      menu.focusedItemId = nextId
      menu.focusPending = false
      focusMoveMenuItem(nextId)
    }
    return true
  }
  if (event.key === 'Enter' || event.key === ' ') {
    event.preventDefault()
    chooseMoveMenuKeyItem(options, menu)
    return true
  }
  return false
}

export function renderStudioMoveOverlay(options: {
  readonly st: StudioState
  readonly spec: StackSpec
  readonly onChange: (next: StackSpec) => void
  readonly applyPatch: (patch: StackPatch, nextSelection?: StackSelection) => boolean
  readonly duplicateSelection: (target: StackSelection) => void
  readonly onRender: () => void
}): RemixNode {
  const menu = options.st.moveMenu
  return (
    <>
      {menu !== undefined
        ? renderVisualStudioMoveMenu({
            label: menu.label,
            candidates: menu.candidates,
            actions: menu.actions,
            anchor: menu.anchor,
            focusedItemId: menu.focusedItemId,
            focusPending: menu.focusPending,
            onFocused: () => {
              if (options.st.moveMenu !== undefined) {
                options.st.moveMenu.focusPending = false
              }
            },
            onChoose: (candidate) => {
              if (menu.dragKey === undefined) {
                return
              }
              commitMoveCandidate({
                st: options.st,
                currentSpec: options.st.history.present ?? options.spec,
                ticket: menu.ticket,
                dragKey: menu.dragKey,
                candidate,
                onChange: options.onChange,
                onRender: options.onRender,
              })
            },
            onChooseAction: (action) =>
              commitMoveMenuAction({
                st: options.st,
                currentSpec: options.st.history.present ?? options.spec,
                menu,
                action,
                applyPatch: options.applyPatch,
                duplicateSelection: options.duplicateSelection,
                onRender: options.onRender,
              }),
          })
        : null}
      <div role="status" aria-live="polite" mix={visuallyHidden}>
        {options.st.moveAnnouncement ?? ''}
      </div>
    </>
  )
}

export function createStudioMoveKeyHandler(options: {
  readonly st: StudioState
  readonly getSpec: () => StackSpec
  readonly onChange: (next: StackSpec) => void
  readonly applyPatch: (patch: StackPatch, nextSelection?: StackSelection) => boolean
  readonly duplicateSelection: (target: StackSelection) => void
  readonly onRender: () => void
}): (event: KeyboardEvent) => boolean {
  return (event) => {
    if (hasOpenStudioOverlay(options.st) || options.st.flowMapOpen) {
      return false
    }
    return handleStudioMoveKeyDown({
      event,
      st: options.st,
      spec: options.getSpec(),
      onChange: options.onChange,
      applyPatch: options.applyPatch,
      duplicateSelection: options.duplicateSelection,
      onRender: options.onRender,
    })
  }
}

export function openStudioMoveMenuAtAnchor(
  st: StudioState,
  spec: StackSpec,
  target: StackDragTarget,
  anchor: HTMLElement,
  onRender: () => void,
): void {
  openStudioMoveMenu({ st, spec, target, anchor: anchorRectOf(anchor), onRender })
}

function resolveContextMenuTarget(
  eventTarget: EventTarget | null,
  currentSpec: StackSpec,
):
  | {
      readonly element: HTMLElement
      readonly selection: StackSelection
      readonly dragTarget: StackDragTarget | undefined
    }
  | undefined {
  const el =
    eventTarget instanceof HTMLElement
      ? eventTarget.closest<HTMLElement>('[data-drag-id], [data-studio-context]')
      : null
  if (el === null) {
    return undefined
  }
  const dragKey = el.dataset['dragId']
  const dragTarget = dragKey !== undefined ? dragTargetFromKey(currentSpec, dragKey) : undefined
  const selection =
    dragTarget !== undefined
      ? selectionFromDragTarget(dragTarget)
      : parseActionContextTarget(el.dataset['studioContext'])
  return selection === undefined ? undefined : { element: el, selection, dragTarget }
}

function contextMenuAnchorOf(event: MouseEvent, element: HTMLElement): VisualStudioMoveMenuAnchor {
  return event.clientX > 0 || event.clientY > 0
    ? { left: event.clientX, top: event.clientY, width: 0, height: 0 }
    : anchorRectOf(element)
}

function firstMenuItemId(
  candidates: readonly VisualStudioMoveCandidate[],
  actions: readonly VisualStudioMenuAction[],
): string | undefined {
  if (candidates[0] !== undefined) {
    return candidates[0].id
  }
  return actions[0] === undefined ? undefined : menuActionItemId(actions[0].id)
}

export function handleStudioContextMenu(options: {
  readonly event: MouseEvent
  readonly st: StudioState
  readonly spec: StackSpec
  readonly onRender: () => void
}): void {
  const { event, st, spec, onRender } = options
  if (hasOpenStudioOverlay(st) || st.flowMapOpen) {
    return
  }
  const currentSpec = st.history.present ?? spec
  const resolved = resolveContextMenuTarget(event.target, currentSpec)
  if (resolved === undefined) {
    return
  }
  const plan =
    resolved.dragTarget !== undefined
      ? buildVisualStudioMovePlan(currentSpec, resolved.dragTarget)
      : undefined
  const candidates = plan?.draggable ?? []
  const actions = buildContextMenuActions(currentSpec, resolved.selection)
  if (candidates.length === 0 && actions.length === 0) {
    return
  }
  event.preventDefault()
  st.moveMenu = {
    ticket: captureDocumentRevision(st.trackedSpecId, st.documentRevision),
    dragKey: plan?.dragKey,
    selection: resolved.selection,
    candidates,
    actions,
    anchor: contextMenuAnchorOf(event, resolved.element),
    label: contextMenuLabel(resolved.selection),
    focusedItemId: firstMenuItemId(candidates, actions),
    focusPending: true,
  }
  onRender()
}
