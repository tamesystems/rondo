import {
  CANVAS_SELECTION_END,
  CANVAS_SELECTION_NONE,
  CANVAS_SELECTION_START,
  selectCanvasStep,
  type CanvasSelection,
} from './canvas-command.ts'
import {
  adjacentFlowTreeNode,
  flowTreeLaneMoveTarget,
  flowTreeLeftTarget,
  flowTreeRightTarget,
  flowTreeSlotAfter,
  nodeRefEquals,
  type NodeRef,
} from './flow-tree.ts'
import type { OrchestrationStepNode } from './graph-ir.ts'
import type { StepKey } from './step-index.ts'
import {
  focusFlowNode,
  menuItemElements,
  nodeRefFromElement,
  readOnlyStepKeys,
  type CanvasInteractionState,
  type FlowCanvasProps,
  type FlowTree,
  type StepRenderContext,
} from './flow-canvas-types.ts'
import { stepZoom, zoomTo } from './flow-canvas-zoom.ts'

export interface FlowKeyContext {
  readonly event: KeyboardEvent
  readonly target: Element | null
  readonly nodeTarget: HTMLElement | null
  readonly tree: FlowTree
  readonly ctx: StepRenderContext
  readonly props: FlowCanvasProps
  readonly nodesByKey: ReadonlyMap<StepKey, OrchestrationStepNode>
}

function closeFlowMenu(ctx: StepRenderContext): void {
  const { ui } = ctx
  ui.openMenu = undefined
  ui.focusMenuFirst = false
  ui.rememberedRule = undefined
  ctx.onRender()
  if (ui.focusedNode !== undefined) {
    focusFlowNode(ui, ui.focusedNode)
  }
}

function nextMenuItemIndex(key: string, currentIndex: number, count: number): number {
  if (key === 'Home') {
    return 0
  }
  if (key === 'End') {
    return count - 1
  }
  if (key === 'ArrowDown') {
    return (Math.max(-1, currentIndex) + 1) % count
  }
  return currentIndex <= 0 ? count - 1 : currentIndex - 1
}

function handleMenuItemNavigationKey(
  event: KeyboardEvent,
  items: readonly HTMLButtonElement[],
  activeItem: HTMLButtonElement | null,
): boolean {
  if (
    event.key !== 'ArrowDown' &&
    event.key !== 'ArrowUp' &&
    event.key !== 'Home' &&
    event.key !== 'End'
  ) {
    return false
  }
  event.preventDefault()
  event.stopPropagation()
  if (items.length === 0) {
    return true
  }
  const currentIndex = activeItem === null ? -1 : items.indexOf(activeItem)
  items[nextMenuItemIndex(event.key, currentIndex, items.length)]?.focus()
  return true
}

function handleMenuItemChoiceKey(
  event: KeyboardEvent,
  activeItem: HTMLButtonElement | null,
  ctx: StepRenderContext,
): boolean {
  if ((event.key !== 'Enter' && event.key !== ' ') || activeItem === null) {
    return false
  }
  event.preventDefault()
  event.stopPropagation()
  const id = activeItem.getAttribute('data-menu-candidate')
  const candidate = ctx.ui.openMenu?.candidates.find((item) => item.id === id)
  if (candidate !== undefined) {
    ctx.chooseActionMenu?.(candidate)
  }
  return true
}

function handleFlowMenuKey(context: FlowKeyContext): boolean {
  const { event, target, ctx } = context
  const menuEl = target?.closest<HTMLElement>('[role="menu"]') ?? null
  if (menuEl !== null) {
    const items = menuItemElements(menuEl)
    const activeItem = target?.closest<HTMLButtonElement>('[role="menuitem"]') ?? null
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      closeFlowMenu(ctx)
      return true
    }
    if (handleMenuItemNavigationKey(event, items, activeItem)) {
      return true
    }
    return handleMenuItemChoiceKey(event, activeItem, ctx)
  }
  if (ctx.ui.openMenu === undefined || event.key !== 'Escape') {
    return false
  }
  event.preventDefault()
  event.stopPropagation()
  closeFlowMenu(ctx)
  return true
}

function focusInspectorFilter(props: FlowCanvasProps): boolean {
  if (props.onFocusInspectorFilter !== undefined) {
    props.onFocusInspectorFilter()
    return true
  }
  const filter = document.querySelector<HTMLElement>('[data-inspector-filter="true"]')
  if (filter === null) {
    return false
  }
  filter.focus()
  return true
}

function moveFlowFocus(
  ui: CanvasInteractionState,
  ctx: StepRenderContext,
  current: NodeRef,
  next: NodeRef,
): void {
  if (nodeRefEquals(next, current)) {
    return
  }
  ui.focusedNode = next
  ctx.onRender()
  focusFlowNode(ui, next)
}

function handleFlowFocusKey(context: FlowKeyContext, currentRef: NodeRef): boolean {
  const { event, tree, ctx } = context
  const { ui } = ctx
  if (event.altKey || event.ctrlKey || event.metaKey) {
    return false
  }
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault()
    const next = adjacentFlowTreeNode(tree, currentRef, event.key === 'ArrowDown' ? 1 : -1)
    moveFlowFocus(ui, ctx, currentRef, next)
    return true
  }
  if (event.key === 'ArrowRight') {
    event.preventDefault()
    const result = flowTreeRightTarget(tree, currentRef, ui.rememberedRule)
    ui.rememberedRule = result.rememberedRule
    moveFlowFocus(ui, ctx, currentRef, result.target)
    return true
  }
  if (event.key === 'ArrowLeft') {
    event.preventDefault()
    moveFlowFocus(ui, ctx, currentRef, flowTreeLeftTarget(tree, currentRef))
    return true
  }
  if (event.key === 'Home' || event.key === 'End') {
    event.preventDefault()
    moveFlowFocus(ui, ctx, currentRef, { kind: event.key === 'Home' ? 'start' : 'end' })
    return true
  }
  return false
}

function handleFlowFilterKey(context: FlowKeyContext): boolean {
  const { event, props } = context
  if (event.altKey || event.ctrlKey || event.metaKey) {
    return false
  }
  if (event.key === 'Tab') {
    if (!focusInspectorFilter(props)) {
      return false
    }
    event.preventDefault()
    event.stopPropagation()
    return true
  }
  if (event.key === '/') {
    event.preventDefault()
    event.stopPropagation()
    focusInspectorFilter(props)
    return true
  }
  return false
}

function handleFlowInsertKey(context: FlowKeyContext, currentRef: NodeRef): boolean {
  const { event, props } = context
  if (event.key !== '+' && event.key !== 'Insert') {
    return false
  }
  // Ctrl and Cmd with + zoom the browser; that stays the browser's.
  if (event.altKey || event.ctrlKey || event.metaKey) {
    return false
  }
  if (currentRef.kind === 'step' && readOnlyStepKeys(context.tree).has(currentRef.key)) {
    return true
  }
  const at = flowTreeSlotAfter(context.tree, currentRef)
  if (at !== undefined) {
    event.preventDefault()
    event.stopPropagation()
    props.onOpenInsertPalette?.(at)
  }
  return true
}

function handleFlowModifierKey(context: FlowKeyContext, currentRef: NodeRef): boolean {
  const { event, ctx } = context
  if (event.shiftKey && event.key === 'F10') {
    event.preventDefault()
    event.stopPropagation()
    if (currentRef.kind === 'step') {
      ctx.beginActionMenu?.(currentRef.key)
    }
    return true
  }
  if (handleFlowFilterKey(context)) {
    return true
  }
  return handleFlowInsertKey(context, currentRef)
}

function handleFlowAltArrowKey(context: FlowKeyContext, currentRef: NodeRef): boolean {
  const { event, tree, ctx } = context
  if (!event.altKey || (event.key !== 'ArrowUp' && event.key !== 'ArrowDown')) {
    return false
  }
  if (currentRef.kind === 'step' && readOnlyStepKeys(tree).has(currentRef.key)) {
    return true
  }
  event.preventDefault()
  const { ui } = ctx
  if (currentRef.kind !== 'step' || ctx.dispatchAction === undefined) {
    return true
  }
  const delta = event.key === 'ArrowUp' ? -1 : 1
  const move = flowTreeLaneMoveTarget(tree, currentRef.key, delta)
  if (move === undefined) {
    ui.announcement =
      delta === -1 ? 'Already at the start of this lane.' : 'Already at the end of this lane.'
    ctx.onRender()
    return true
  }
  ui.announcement = undefined
  ui.focusedNode = currentRef
  ctx.dispatchAction({ kind: 'move', key: currentRef.key, to: move })
  ctx.onRender()
  return true
}

function handleFlowActivateKey(context: FlowKeyContext, currentRef: NodeRef): boolean {
  const { event, ctx } = context
  if (event.key !== 'Enter' && event.key !== ' ') {
    return false
  }
  event.preventDefault()
  event.stopPropagation()
  let nextSelection: CanvasSelection
  if (currentRef.kind === 'step') {
    nextSelection = selectCanvasStep(currentRef.key)
  } else if (currentRef.kind === 'start') {
    nextSelection = CANVAS_SELECTION_START
  } else {
    nextSelection = CANVAS_SELECTION_END
  }
  ctx.select(nextSelection)
  return true
}

function handleFlowDeleteKey(context: FlowKeyContext, currentRef: NodeRef): boolean {
  const { event, tree, ctx, nodesByKey } = context
  if (event.key !== 'Delete') {
    return false
  }
  if (currentRef.kind !== 'step' || ctx.dispatchAction === undefined) {
    return true
  }
  if (readOnlyStepKeys(tree).has(currentRef.key)) {
    return true
  }
  event.preventDefault()
  event.stopPropagation()
  const rowName = nodesByKey.get(currentRef.key)?.name ?? 'this step'
  if (!window.confirm(`Delete ${rowName}?`)) {
    return true
  }
  const previous = adjacentFlowTreeNode(tree, currentRef, -1)
  ctx.ui.focusedNode = previous
  ctx.dispatchAction({ kind: 'delete', key: currentRef.key })
  ctx.onRender()
  focusFlowNode(ctx.ui, previous)
  return true
}

function handleFlowEditKey(context: FlowKeyContext, currentRef: NodeRef): void {
  const { event, ctx } = context
  if (handleFlowAltArrowKey(context, currentRef)) {
    return
  }
  if (event.key === 'Escape') {
    if (ctx.ui.dragSession !== undefined) {
      return
    }
    if (ctx.selection.kind !== 'none') {
      // One Escape undoes one thing: keep it from also closing a tray or drawer in the host.
      event.preventDefault()
      event.stopPropagation()
      ctx.select(CANVAS_SELECTION_NONE)
    }
    return
  }
  if (event.altKey || event.ctrlKey || event.metaKey) {
    return
  }
  if (handleFlowActivateKey(context, currentRef)) {
    return
  }
  handleFlowDeleteKey(context, currentRef)
}

function isEditableFlowKeyTarget(target: Element | null): boolean {
  if (target === null) {
    return false
  }
  return (
    target.closest('input, textarea, select') !== null ||
    (target instanceof HTMLElement && target.isContentEditable)
  )
}

function handleFlowZoomKey(context: FlowKeyContext): boolean {
  const { event, ctx, nodeTarget } = context
  const { ui } = ctx
  // On a focused node + adds a step, so there only = zooms in.
  const keys = nodeTarget === null ? ['-', '=', '0', '+'] : ['-', '=', '0']
  // Ctrl and Cmd with these keys zoom the browser; that stays the browser's.
  if (event.altKey || event.ctrlKey || event.metaKey || !keys.includes(event.key)) {
    return false
  }
  event.preventDefault()
  event.stopPropagation()
  zoomTo(ui, event.key === '0' ? 100 : stepZoom(ui.zoom, event.key === '-' ? -1 : 1))
  ctx.onRender()
  return true
}

export function handleFlowCanvasKeyDown(context: FlowKeyContext): void {
  const { event, target, nodeTarget, ctx } = context
  if (isEditableFlowKeyTarget(target)) {
    return
  }
  if (event.key !== 'ArrowRight') {
    ctx.ui.rememberedRule = undefined
  }
  if (handleFlowMenuKey(context) || handleFlowZoomKey(context)) {
    return
  }
  if (nodeTarget === null) {
    return
  }
  const currentRef = nodeRefFromElement(nodeTarget)
  if (currentRef === undefined) {
    return
  }
  if (handleFlowFocusKey(context, currentRef) || handleFlowModifierKey(context, currentRef)) {
    return
  }
  handleFlowEditKey(context, currentRef)
}
