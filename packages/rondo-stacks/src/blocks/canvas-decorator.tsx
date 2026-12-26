import { on, type RemixNode } from 'remix/component'

import { Button, Icon, muted, TextInput } from '@tamesystems/rondo-ui'

import { dragTargetKey, type StackDragTarget } from '../drag-candidates.ts'
import { evaluatePredicate, type EvalContext } from '../eval.ts'
import type { ActionButtonSpec, FormFieldSpec, FormValidationRule, StackBlock } from '../spec.ts'
import type { StackSelection } from '../stack-patch.ts'
import {
  conditionalBox,
  dragGhostBox,
  draggableCursor,
  emptyContainerBox,
  emptyContainerText,
  fullSpanField,
  ghostDiffAddedBox,
  ghostDiffModifiedBox,
  ghostDiffPillAdded,
  ghostDiffPillBase,
  ghostDiffPillModified,
  ghostDiffPillRemoved,
  ghostDiffRemovedBox,
  inertInnerStyle,
  inlineRenameFloat,
  inspectInner,
  inspectSubBox,
  inspectSubTag,
  inspectTag,
  inspectWrapper,
  microToolbar,
  microToolBtn,
  microToolDanger,
  microToolMoveBtn,
  selectableBox,
  selectableSelected,
  selectionPill,
} from './block-styles.ts'
import {
  blockKindLabel,
  tr,
  type BlockCallbacks,
  type CanvasGhostDiffStatus,
  type StackCanvasEditor,
} from './block-types.ts'

export function isBlockSelected(
  selection: StackSelection | undefined,
  cardId: string,
  blockId: string,
): boolean {
  return selection?.kind === 'block' && selection.cardId === cardId && selection.blockId === blockId
}

export function isFieldSelected(
  selection: StackSelection | undefined,
  cardId: string,
  formId: string,
  fieldId: string,
): boolean {
  return (
    selection?.kind === 'field' &&
    selection.cardId === cardId &&
    selection.formId === formId &&
    selection.fieldId === fieldId
  )
}

export function isColumnSelected(
  selection: StackSelection | undefined,
  cardId: string,
  tableId: string,
  columnKey: string,
): boolean {
  return (
    selection?.kind === 'column' &&
    selection.cardId === cardId &&
    selection.tableId === tableId &&
    selection.columnKey === columnKey
  )
}

export function isActionSelected(
  selection: StackSelection | undefined,
  cardId: string,
  blockId: string,
  buttonId: string,
): boolean {
  return (
    selection?.kind === 'action' &&
    selection.cardId === cardId &&
    selection.blockId === blockId &&
    selection.buttonId === buttonId
  )
}

export interface InlineRenameConfig {
  readonly key: string
  readonly value: string
  readonly label: string
  readonly active: boolean
  readonly onStart: () => void
  readonly onCommit: (nextValue: string) => void
  readonly onCancel: () => void
}

export function renderInlineRenameBar(config: InlineRenameConfig): RemixNode {
  let committed = false
  const finish = (raw: string) => {
    if (committed) {
      return
    }
    committed = true
    config.onCommit(raw)
  }
  return (
    <div
      mix={[
        inlineRenameFloat,
        on('click', (event) => event.stopPropagation()),
        on('pointerdown', (event) => event.stopPropagation()),
      ]}
    >
      <TextInput
        type="text"
        size="xs"
        ariaLabel={`Rename ${config.label}`}
        value={config.value}
        onInputRef={(el) => {
          queueMicrotask(() => {
            el.focus()
            el.select()
          })
        }}
        onBlur={(event) => finish((event.currentTarget as HTMLInputElement).value)}
        onKeyDown={(event) => {
          event.stopPropagation()
          if (event.key === 'Enter') {
            event.preventDefault()
            finish((event.currentTarget as HTMLInputElement).value)
          } else if (event.key === 'Escape') {
            event.preventDefault()
            committed = true
            config.onCancel()
          }
        }}
      />
    </div>
  )
}

function renderSelectableBadge(
  kindLabel: string,
  selected: boolean,
  conditionalHidden: boolean | undefined,
  rename: InlineRenameConfig | undefined,
): RemixNode {
  if (rename?.active) {
    return renderInlineRenameBar(rename)
  }
  if (!selected && !conditionalHidden) {
    return null
  }
  return (
    <span mix={selectionPill}>
      {kindLabel}
      {conditionalHidden ? ' · Conditional' : ''}
    </span>
  )
}

export interface BlockMicroToolbarActions {
  readonly onMoveTo?: ((anchor: HTMLElement) => void) | undefined
  readonly onMoveUp?: (() => void) | undefined
  readonly onMoveDown?: (() => void) | undefined
  readonly onDuplicate?: (() => void) | undefined
  readonly onDelete?: (() => void) | undefined
}

function renderBlockMicroToolbar(
  kindLabel: string,
  actions: BlockMicroToolbarActions | undefined,
): RemixNode {
  if (
    actions === undefined ||
    (!actions.onMoveTo &&
      !actions.onMoveUp &&
      !actions.onMoveDown &&
      !actions.onDuplicate &&
      !actions.onDelete)
  ) {
    return null
  }
  return (
    <div
      mix={[
        microToolbar,
        on('pointerdown', (event) => {
          event.stopPropagation()
        }),
      ]}
      data-canvas-microbar="true"
    >
      {actions.onMoveTo ? (
        <button
          type="button"
          aria-label={`Move ${kindLabel} to…`}
          aria-haspopup="menu"
          title="Move to…"
          mix={[
            microToolMoveBtn,
            on('click', (event) => {
              event.stopPropagation()
              event.preventDefault()
              actions.onMoveTo?.(event.currentTarget)
            }),
          ]}
        >
          Move to…
        </button>
      ) : null}
      {actions.onMoveUp ? (
        <button
          type="button"
          aria-label={`Move ${kindLabel} up`}
          title="Move up"
          mix={[
            microToolBtn,
            on('click', (event) => {
              event.stopPropagation()
              event.preventDefault()
              actions.onMoveUp?.()
            }),
          ]}
        >
          <Icon name="arrowUp" size={12} />
        </button>
      ) : null}
      {actions.onMoveDown ? (
        <button
          type="button"
          aria-label={`Move ${kindLabel} down`}
          title="Move down"
          mix={[
            microToolBtn,
            on('click', (event) => {
              event.stopPropagation()
              event.preventDefault()
              actions.onMoveDown?.()
            }),
          ]}
        >
          <Icon name="arrowDown" size={12} />
        </button>
      ) : null}
      {actions.onDuplicate ? (
        <button
          type="button"
          aria-label={`Duplicate ${kindLabel}`}
          title="Duplicate"
          mix={[
            microToolBtn,
            on('click', (event) => {
              event.stopPropagation()
              event.preventDefault()
              actions.onDuplicate?.()
            }),
          ]}
        >
          <Icon name="copy" size={12} />
        </button>
      ) : null}
      {actions.onDelete ? (
        <button
          type="button"
          aria-label={`Delete ${kindLabel}`}
          title="Delete"
          mix={[
            microToolBtn,
            microToolDanger,
            on('click', (event) => {
              event.stopPropagation()
              event.preventDefault()
              actions.onDelete?.()
            }),
          ]}
        >
          <Icon name="trash" size={12} />
        </button>
      ) : null}
    </div>
  )
}

function ghostDiffBoxStyle(status: CanvasGhostDiffStatus | undefined) {
  if (status === 'added') {
    return ghostDiffAddedBox
  }
  if (status === 'modified') {
    return ghostDiffModifiedBox
  }
  if (status === 'removed') {
    return ghostDiffRemovedBox
  }
  return undefined
}

function resolveGhostDiffMeta(status: CanvasGhostDiffStatus): {
  readonly label: string
  readonly toneMix: typeof ghostDiffPillAdded
} {
  if (status === 'added') {
    return { label: '+ Added', toneMix: ghostDiffPillAdded }
  }
  if (status === 'modified') {
    return { label: '~ Changed', toneMix: ghostDiffPillModified }
  }
  return { label: '- Removed', toneMix: ghostDiffPillRemoved }
}

function renderGhostDiffBadge(status: CanvasGhostDiffStatus | undefined): RemixNode {
  if (status === undefined) {
    return null
  }
  const meta = resolveGhostDiffMeta(status)
  return <span mix={[ghostDiffPillBase, meta.toneMix]}>{meta.label}</span>
}

export function wrapSelectable(options: {
  readonly key: string
  readonly kindLabel: string
  readonly ariaLabel: string
  readonly selected: boolean
  readonly dragId?: string | undefined
  readonly contextTarget?: string | undefined
  readonly dragging?: boolean | undefined
  readonly conditionalHidden?: boolean | undefined
  readonly ghostDiffStatus?: CanvasGhostDiffStatus | undefined
  readonly inertInner?: boolean | undefined
  readonly inlineRename?: InlineRenameConfig | undefined
  readonly microActions?: BlockMicroToolbarActions | undefined
  readonly onSelect: () => void
  readonly onDragPointerDown?: ((event: PointerEvent, sourceEl: HTMLElement) => void) | undefined
  readonly children: RemixNode
}): RemixNode {
  const rename = options.inlineRename
  return (
    <div
      key={options.key}
      role="button"
      tabIndex={0}
      title={rename ? 'Double-click to rename inline' : undefined}
      aria-label={options.ariaLabel}
      aria-pressed={options.selected}
      data-edit-selected={options.selected ? 'true' : undefined}
      data-drag-id={options.dragId}
      data-studio-context={options.contextTarget}
      data-dragging={options.dragging ? 'true' : undefined}
      data-ghost-diff={options.ghostDiffStatus}
      mix={[
        selectableBox,
        options.dragId ? draggableCursor : undefined,
        options.selected ? selectableSelected : undefined,
        options.dragging ? dragGhostBox : undefined,
        options.conditionalHidden ? conditionalBox : undefined,
        ghostDiffBoxStyle(options.ghostDiffStatus),
        on('pointerdown', (event) => {
          if (options.onDragPointerDown && !rename?.active) {
            event.stopPropagation()
            options.onDragPointerDown(event, event.currentTarget)
          }
        }),
        on('click', (event) => {
          event.stopPropagation()
          event.preventDefault()
          options.onSelect()
        }),
        on('dblclick', (event) => {
          if (rename) {
            event.stopPropagation()
            event.preventDefault()
            options.onSelect()
            rename.onStart()
          }
        }),
        on('keydown', (event) => {
          if (!rename?.active && (event.key === 'Enter' || event.key === ' ')) {
            event.stopPropagation()
            event.preventDefault()
            options.onSelect()
          }
        }),
      ]}
    >
      {renderGhostDiffBadge(options.ghostDiffStatus)}
      {renderSelectableBadge(
        options.kindLabel,
        options.selected,
        options.conditionalHidden,
        rename,
      )}
      {renderBlockMicroToolbar(options.kindLabel, options.microActions)}
      <div mix={options.inertInner ? inertInnerStyle : undefined}>{options.children}</div>
    </div>
  )
}

export function wrapSubInspectTarget(options: {
  readonly key: string
  readonly tagLabel: string
  readonly ariaLabel: string
  readonly selection: StackSelection
  readonly onInspectTarget: (selection: StackSelection) => void
  readonly fullSpan?: boolean | undefined
  readonly children: RemixNode
}): RemixNode {
  const { key, tagLabel, ariaLabel, selection, onInspectTarget, fullSpan, children } = options
  return (
    <div
      key={key}
      role="button"
      tabIndex={0}
      aria-label={ariaLabel}
      mix={[
        inspectSubBox,
        fullSpan ? fullSpanField : undefined,
        on('click', (event) => {
          event.preventDefault()
          event.stopPropagation()
          onInspectTarget(selection)
        }),
        on('keydown', (event) => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault()
            event.stopPropagation()
            onInspectTarget(selection)
          }
        }),
      ]}
    >
      <span mix={inspectSubTag}>{tagLabel}</span>
      <div mix={inspectInner}>{children}</div>
    </div>
  )
}

export function buildActionInlineRename(
  editor: StackCanvasEditor,
  cardId: string,
  blockId: string,
  buttonSpec: ActionButtonSpec,
): InlineRenameConfig | undefined {
  if (!editor.onStartInlineRename || !editor.onCommitInlineRename || !editor.onCancelInlineRename) {
    return undefined
  }
  const renameKey = `action:${cardId}:${blockId}:${buttonSpec.id}`
  return {
    key: renameKey,
    value: buttonSpec.label,
    label: `button ${buttonSpec.label}`,
    active: editor.inlineRenameKey === renameKey,
    onStart: () => editor.onStartInlineRename?.(renameKey),
    onCommit: (nextValue) =>
      editor.onCommitInlineRename?.(
        { kind: 'action', cardId, blockId, buttonId: buttonSpec.id },
        nextValue,
      ),
    onCancel: () => editor.onCancelInlineRename?.(),
  }
}

/** A button that writes to JD Edwards or a PLC tag leads with a pencil, like its confirmation. */
function renderWriteIcon(buttonSpec: ActionButtonSpec, callbacks: BlockCallbacks): RemixNode {
  return callbacks.isWrite?.(buttonSpec.actions) === true ? <Icon name="pencil" size={14} /> : null
}

export function renderActionButton(
  blockId: string,
  buttonSpec: ActionButtonSpec,
  ctx: EvalContext,
  callbacks: BlockCallbacks,
  formFields?: readonly FormFieldSpec[],
  formValidations?: readonly FormValidationRule[],
): RemixNode {
  const visible = buttonSpec.visible === undefined || evaluatePredicate(buttonSpec.visible, ctx)
  const editor = callbacks.editor
  if (!visible && editor === undefined) {
    return null
  }
  const disabled =
    editor === undefined &&
    (callbacks.busy ||
      (buttonSpec.disabled !== undefined && evaluatePredicate(buttonSpec.disabled, ctx)))
  const node = (
    <Button
      key={buttonSpec.id}
      variant={buttonSpec.variant ?? 'secondary'}
      disabled={disabled}
      onPress={() => {
        if (editor !== undefined) {
          return
        }
        if (formFields !== undefined && callbacks.onRunFormActions !== undefined) {
          callbacks.onRunFormActions(formFields, buttonSpec.actions, formValidations)
          return
        }
        callbacks.onRunActions(buttonSpec.actions)
      }}
    >
      {renderWriteIcon(buttonSpec, callbacks)}
      {tr(callbacks, `button.${buttonSpec.id}.label`, buttonSpec.label)}
    </Button>
  )
  if (editor === undefined) {
    if (callbacks.inspectMode && callbacks.onInspectTarget) {
      return wrapSubInspectTarget({
        key: buttonSpec.id,
        tagLabel: 'Edit Button',
        ariaLabel: `Inspect button ${buttonSpec.label} in Design mode`,
        selection: { kind: 'action', cardId: callbacks.cardId, blockId, buttonId: buttonSpec.id },
        onInspectTarget: callbacks.onInspectTarget,
        children: node,
      })
    }
    return node
  }
  return wrapSelectable({
    key: buttonSpec.id,
    kindLabel: 'Button',
    ariaLabel: `Select button ${buttonSpec.label}`,
    selected: isActionSelected(editor.selection, callbacks.cardId, blockId, buttonSpec.id),
    contextTarget: JSON.stringify({
      kind: 'action',
      cardId: callbacks.cardId,
      blockId,
      buttonId: buttonSpec.id,
    }),
    conditionalHidden: !visible,
    inertInner: true,
    inlineRename: buildActionInlineRename(editor, callbacks.cardId, blockId, buttonSpec),
    onSelect: () => editor.onSelectAction?.(callbacks.cardId, blockId, buttonSpec.id),
    children: node,
  })
}

export function renderEmptyContainerPrompt(options: {
  readonly prompt: string
  readonly buttonLabel: string
  readonly onAdd: () => void
}): RemixNode {
  return (
    <div
      mix={[
        emptyContainerBox,
        on('click', (event) => event.stopPropagation()),
        on('pointerdown', (event) => event.stopPropagation()),
      ]}
    >
      <span mix={[muted, emptyContainerText]}>{options.prompt}</span>
      <Button size="sm" variant="secondary" onPress={options.onAdd}>
        {options.buttonLabel}
      </Button>
    </div>
  )
}

export function buildBlockInlineRename(
  block: StackBlock,
  cardId: string,
  editor: StackCanvasEditor,
): InlineRenameConfig | undefined {
  if (!editor.onStartInlineRename || !editor.onCommitInlineRename || !editor.onCancelInlineRename) {
    return undefined
  }
  const renameKey = `block:${cardId}:${block.id}`
  if (block.kind === 'rawResponse') {
    return {
      key: renameKey,
      value: block.label,
      label: block.label || 'Raw response',
      active: editor.inlineRenameKey === renameKey,
      onStart: () => editor.onStartInlineRename?.(renameKey),
      onCommit: (nextValue) =>
        editor.onCommitInlineRename?.(
          { kind: 'block', cardId, blockId: block.id, field: 'label' },
          nextValue,
        ),
      onCancel: () => editor.onCancelInlineRename?.(),
    }
  }
  if ('title' in block && (typeof block.title === 'string' || block.title === undefined)) {
    const currentTitle = block.title ?? ''
    return {
      key: renameKey,
      value: currentTitle,
      label: currentTitle || block.kind,
      active: editor.inlineRenameKey === renameKey,
      onStart: () => editor.onStartInlineRename?.(renameKey),
      onCommit: (nextValue) =>
        editor.onCommitInlineRename?.(
          { kind: 'block', cardId, blockId: block.id, field: 'title' },
          nextValue,
        ),
      onCancel: () => editor.onCancelInlineRename?.(),
    }
  }
  return undefined
}

function buildBlockMicroActions(
  editor: StackCanvasEditor,
  cardId: string,
  blockId: string,
): BlockMicroToolbarActions | undefined {
  if (
    !editor.onOpenMoveMenu &&
    !editor.onMoveBlock &&
    !editor.onDuplicateBlock &&
    !editor.onDeleteBlock
  ) {
    return undefined
  }
  return {
    onMoveTo: editor.onOpenMoveMenu
      ? (anchor) => editor.onOpenMoveMenu?.({ kind: 'block', cardId, blockId }, anchor)
      : undefined,
    onMoveUp: editor.onMoveBlock ? () => editor.onMoveBlock?.(cardId, blockId, -1) : undefined,
    onMoveDown: editor.onMoveBlock ? () => editor.onMoveBlock?.(cardId, blockId, 1) : undefined,
    onDuplicate: editor.onDuplicateBlock
      ? () => editor.onDuplicateBlock?.(cardId, blockId)
      : undefined,
    onDelete: editor.onDeleteBlock ? () => editor.onDeleteBlock?.(cardId, blockId) : undefined,
  }
}

export function decorateBlockForCanvas(options: {
  readonly block: StackBlock
  readonly visible: boolean
  readonly inner: RemixNode
  readonly callbacks: BlockCallbacks
}): RemixNode {
  const { block, visible, inner, callbacks } = options
  const editor = callbacks.editor
  if (editor === undefined) {
    if (callbacks.inspectMode === true && callbacks.onInspectTarget !== undefined) {
      const kindLabel = blockKindLabel(block.kind)
      return (
        <div
          key={block.id}
          data-inspect-block={block.id}
          role="button"
          tabIndex={0}
          aria-label={`Inspect ${kindLabel.toLowerCase()} in Design mode`}
          mix={[
            inspectWrapper,
            on('click', (event) => {
              event.preventDefault()
              event.stopPropagation()
              callbacks.onInspectTarget?.({
                kind: 'block',
                cardId: callbacks.cardId,
                blockId: block.id,
              })
            }),
            on('keydown', (event) => {
              if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault()
                event.stopPropagation()
                callbacks.onInspectTarget?.({
                  kind: 'block',
                  cardId: callbacks.cardId,
                  blockId: block.id,
                })
              }
            }),
          ]}
        >
          <span mix={inspectTag}>{`Edit ${kindLabel}`}</span>
          <div
            mix={
              block.kind === 'section' ||
              block.kind === 'split' ||
              block.kind === 'form' ||
              block.kind === 'table' ||
              block.kind === 'actions'
                ? undefined
                : inspectInner
            }
          >
            {inner}
          </div>
        </div>
      )
    }
    return inner
  }
  const kindLabel = blockKindLabel(block.kind)
  const blockTarget: StackDragTarget = {
    kind: 'block',
    cardId: callbacks.cardId,
    blockId: block.id,
  }
  const dragId = dragTargetKey(blockTarget)
  const microActions = buildBlockMicroActions(editor, callbacks.cardId, block.id)
  return wrapSelectable({
    key: block.id,
    kindLabel,
    ariaLabel: `Select ${kindLabel.toLowerCase()} block ${block.id}`,
    selected: isBlockSelected(editor.selection, callbacks.cardId, block.id),
    dragId,
    dragging: editor.activeDragId === dragId,
    conditionalHidden: !visible,
    ghostDiffStatus: editor.ghostDiff?.[`${callbacks.cardId}:${block.id}`],
    inlineRename: buildBlockInlineRename(block, callbacks.cardId, editor),
    microActions,
    onSelect: () => editor.onSelectBlock?.(callbacks.cardId, block.id),
    onDragPointerDown: editor.onDragPointerDown
      ? (event, el) => editor.onDragPointerDown?.(blockTarget, event, el)
      : undefined,
    children: inner,
  })
}
