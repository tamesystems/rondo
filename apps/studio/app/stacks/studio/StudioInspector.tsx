import { css, on, type Handle, type RemixNode } from 'remix/component'

import type { EnterpriseOne } from '@tamesystems/rondo-host'
import {
  applyLosslessSetPath,
  BEHAVIORAL_INSPECTOR_DESCRIPTORS,
  findBlockInTree,
  type ActionButtonSpec,
  type FormFieldSpec,
  type OrchestrationBinding,
  type StackBlock,
  type StackCard,
  type StackPatch,
  type StackSelection,
  type StackSpec,
  type StudioJdeMetadataFacade,
  type TableColumnSpec,
} from '@tamesystems/rondo-stacks'
import {
  Checkbox,
  color,
  Icon,
  muted,
  requestRender,
  SegmentedControl,
  SelectField,
  TextField,
  Tooltip,
  type IconName,
  typeScale,
  density,
} from '@tamesystems/rondo-ui'

import {
  renderActionInspector,
  renderBlockInspector,
  renderCardInspector,
  renderColumnInspector,
  renderFieldInspector,
  renderOrchestrationInspector,
  renderStackMetaInspector,
  ScriptInspectorPanel,
  type AddBlockTarget,
  type InspectorEnv,
  type InspectorTab,
  type StackLifecycleActions,
} from './InspectorParts.tsx'

import { blockCatalogLabel, blockLabel } from './block-catalog.ts'

export interface StudioInspectorProps {
  readonly spec: StackSpec
  readonly activeCardId: string
  readonly selection: StackSelection
  readonly enterpriseOne?: EnterpriseOne | undefined
  readonly metadataFacade?: StudioJdeMetadataFacade | undefined
  readonly previewState?: Readonly<Record<string, unknown>> | undefined
  readonly onPatch: (patch: StackPatch) => void
  readonly onSelect: (next: StackSelection) => void
  readonly onOpenAddBlock?: ((target: AddBlockTarget) => void) | undefined
  readonly onDuplicateSelection?: ((selection: StackSelection) => void) | undefined
  readonly onPreviewData?: ((entries: Readonly<Record<string, unknown>>) => void) | undefined
  readonly onOpenInOrchestrator?: ((orchName: string) => void) | undefined
  readonly stackActions?: StackLifecycleActions | undefined
}

interface HeaderAction {
  readonly key: string
  readonly icon: IconName
  readonly tooltip: string
  readonly ariaLabel: string
  readonly danger?: boolean | undefined
  readonly onPress: () => void
}

interface ResolvedHeader {
  readonly title: string
  readonly badge: string
  readonly hasAdvanced: boolean
  readonly ruleCount?: number | undefined
  readonly parent?: { readonly label: string; readonly selection: StackSelection } | undefined
  readonly actions?: readonly HeaderAction[] | undefined
  readonly body: RemixNode
}

function findBlockRecursive(
  blocks: readonly StackBlock[],
  blockId: string,
): StackBlock | undefined {
  return findBlockInTree(blocks, blockId)
}

function findCard(spec: StackSpec, cardId: string): StackCard | undefined {
  return spec.cards.find((card) => card.id === cardId)
}

function resolveField(
  card: StackCard,
  formId: string,
  fieldId: string,
): { readonly field: FormFieldSpec } | undefined {
  const block = findBlockRecursive(card.blocks, formId)
  if (block?.kind !== 'form') {
    return undefined
  }
  const field = block.fields.find((item) => item.id === fieldId)
  return field ? { field } : undefined
}

function resolveColumn(
  card: StackCard,
  tableId: string,
  columnKey: string,
): { readonly tableTitle: string; readonly column: TableColumnSpec } | undefined {
  const block = findBlockRecursive(card.blocks, tableId)
  if (block?.kind !== 'table') {
    return undefined
  }
  const column = block.columns.find((item) => item.key === columnKey)
  return column ? { tableTitle: block.title, column } : undefined
}

function resolveAction(
  card: StackCard,
  blockId: string,
  buttonId: string,
): { readonly parentLabel: string; readonly button: ActionButtonSpec } | undefined {
  const block = findBlockRecursive(card.blocks, blockId)
  if (block?.kind === 'form') {
    const button = block.actions.find((item) => item.id === buttonId)
    return button ? { parentLabel: blockCatalogLabel('form'), button } : undefined
  }
  if (block?.kind === 'actions') {
    const button = block.buttons.find((item) => item.id === buttonId)
    return button ? { parentLabel: blockCatalogLabel('actions'), button } : undefined
  }
  return undefined
}

function buildDuplicateAction(
  selection: StackSelection,
  noun: string,
  env: InspectorEnv,
): HeaderAction[] {
  if (!env.onDuplicateSelection) {
    return []
  }
  return [
    {
      key: 'duplicate',
      icon: 'copy',
      tooltip: `Duplicate ${noun}`,
      ariaLabel: `Duplicate ${noun}`,
      onPress: () => env.onDuplicateSelection?.(selection),
    },
  ]
}

function buildBlockActions(cardId: string, block: StackBlock, env: InspectorEnv): HeaderAction[] {
  return [
    {
      key: 'move-up',
      icon: 'arrowUp',
      tooltip: 'Move up',
      ariaLabel: `Move block ${block.id} up`,
      onPress: () => env.onPatch({ op: 'moveBlock', cardId, blockId: block.id, direction: -1 }),
    },
    {
      key: 'move-down',
      icon: 'arrowDown',
      tooltip: 'Move down',
      ariaLabel: `Move block ${block.id} down`,
      onPress: () => env.onPatch({ op: 'moveBlock', cardId, blockId: block.id, direction: 1 }),
    },
    ...buildDuplicateAction({ kind: 'block', cardId, blockId: block.id }, 'block', env),
    {
      key: 'delete',
      icon: 'trash',
      tooltip: 'Delete block',
      ariaLabel: `Delete block ${block.id}`,
      danger: true,
      onPress: () => {
        env.onPatch({ op: 'removeBlock', cardId, blockId: block.id })
        env.onSelect({ kind: 'card', cardId })
      },
    },
  ]
}

function buildFieldActions(
  cardId: string,
  formId: string,
  field: FormFieldSpec,
  env: InspectorEnv,
): HeaderAction[] {
  return [
    {
      key: 'move-up',
      icon: 'arrowUp',
      tooltip: 'Move up',
      ariaLabel: `Move field ${field.label} up`,
      onPress: () =>
        env.onPatch({ op: 'moveFormField', cardId, formId, fieldId: field.id, direction: -1 }),
    },
    {
      key: 'move-down',
      icon: 'arrowDown',
      tooltip: 'Move down',
      ariaLabel: `Move field ${field.label} down`,
      onPress: () =>
        env.onPatch({ op: 'moveFormField', cardId, formId, fieldId: field.id, direction: 1 }),
    },
    ...buildDuplicateAction({ kind: 'field', cardId, formId, fieldId: field.id }, 'field', env),
    {
      key: 'delete',
      icon: 'trash',
      tooltip: 'Delete field',
      ariaLabel: `Delete field ${field.label}`,
      danger: true,
      onPress: () => {
        env.onPatch({ op: 'removeFormField', cardId, formId, fieldId: field.id })
        env.onSelect({ kind: 'block', cardId, blockId: formId })
      },
    },
  ]
}

function buildColumnActions(
  cardId: string,
  tableId: string,
  column: TableColumnSpec,
  env: InspectorEnv,
): HeaderAction[] {
  return [
    {
      key: 'move-left',
      icon: 'arrowLeft',
      tooltip: 'Move left',
      ariaLabel: `Move column ${column.label} left`,
      onPress: () =>
        env.onPatch({
          op: 'moveTableColumn',
          cardId,
          tableId,
          columnKey: column.key,
          direction: -1,
        }),
    },
    {
      key: 'move-right',
      icon: 'arrowRight',
      tooltip: 'Move right',
      ariaLabel: `Move column ${column.label} right`,
      onPress: () =>
        env.onPatch({
          op: 'moveTableColumn',
          cardId,
          tableId,
          columnKey: column.key,
          direction: 1,
        }),
    },
    {
      key: 'delete',
      icon: 'trash',
      tooltip: 'Delete column',
      ariaLabel: `Delete column ${column.label}`,
      danger: true,
      onPress: () => {
        env.onPatch({ op: 'removeTableColumn', cardId, tableId, columnKey: column.key })
        env.onSelect({ kind: 'block', cardId, blockId: tableId })
      },
    },
  ]
}

function buildActionButtonActions(
  cardId: string,
  blockId: string,
  button: ActionButtonSpec,
  env: InspectorEnv,
): HeaderAction[] {
  return [
    ...buildDuplicateAction(
      { kind: 'action', cardId, blockId, buttonId: button.id },
      'button',
      env,
    ),
    {
      key: 'delete',
      icon: 'trash',
      tooltip: 'Delete button',
      ariaLabel: `Delete button ${button.label}`,
      danger: true,
      onPress: () => {
        env.onPatch({ op: 'removeActionButton', cardId, blockId, buttonId: button.id })
        env.onSelect({ kind: 'block', cardId, blockId })
      },
    },
  ]
}

function countRules(entry: { readonly visible?: unknown; readonly disabled?: unknown }): number {
  return (entry.visible !== undefined ? 1 : 0) + (entry.disabled !== undefined ? 1 : 0)
}

function resolveActionSelection(
  card: StackCard,
  blockId: string,
  buttonId: string,
  env: InspectorEnv,
): ResolvedHeader | undefined {
  const found = resolveAction(card, blockId, buttonId)
  if (!found) {
    return undefined
  }
  return {
    title: found.button.label || 'Action button',
    badge: 'Button',
    hasAdvanced: true,
    ruleCount: countRules(found.button),
    parent: {
      label: found.parentLabel,
      selection: { kind: 'block', cardId: card.id, blockId },
    },
    actions: buildActionButtonActions(card.id, blockId, found.button, env),
    body: renderActionInspector(card.id, blockId, found.button, env),
  }
}

function resolveNestedSelection(
  spec: StackSpec,
  selection: Extract<StackSelection, { kind: 'block' | 'field' | 'column' | 'action' }>,
  env: InspectorEnv,
): ResolvedHeader | undefined {
  const card = findCard(spec, selection.cardId)
  if (card === undefined) {
    return undefined
  }
  if (selection.kind === 'block') {
    const block = findBlockRecursive(card.blocks, selection.blockId)
    if (!block) {
      return undefined
    }
    return {
      title: blockLabel(block),
      badge: blockCatalogLabel(block.kind),
      hasAdvanced: true,
      ruleCount: countRules(block),
      parent: { label: card.title, selection: { kind: 'card', cardId: card.id } },
      actions: buildBlockActions(card.id, block, env),
      body: renderBlockInspector(card.id, block, env),
    }
  }
  if (selection.kind === 'field') {
    const found = resolveField(card, selection.formId, selection.fieldId)
    if (!found) {
      return undefined
    }
    return {
      title: found.field.label || 'Untitled field',
      badge: found.field.kind,
      hasAdvanced: true,
      ruleCount: countRules(found.field),
      parent: {
        label: blockCatalogLabel('form'),
        selection: { kind: 'block', cardId: card.id, blockId: selection.formId },
      },
      actions: buildFieldActions(card.id, selection.formId, found.field, env),
      body: renderFieldInspector(card.id, selection.formId, found.field, env),
    }
  }
  if (selection.kind === 'column') {
    const found = resolveColumn(card, selection.tableId, selection.columnKey)
    if (!found) {
      return undefined
    }
    return {
      title: found.column.label || found.column.key,
      badge: 'Column',
      hasAdvanced: false,
      parent: {
        label: found.tableTitle,
        selection: { kind: 'block', cardId: card.id, blockId: selection.tableId },
      },
      actions: buildColumnActions(card.id, selection.tableId, found.column, env),
      body: renderColumnInspector(card.id, selection.tableId, found.column, env),
    }
  }
  return resolveActionSelection(card, selection.blockId, selection.buttonId, env)
}

function resolveResourceSelection(
  spec: StackSpec,
  activeCardId: string,
  selection: Extract<StackSelection, { kind: 'orchestration' | 'script' }>,
  env: InspectorEnv,
): ResolvedHeader | undefined {
  if (selection.kind === 'orchestration') {
    const binding = spec.orchestrations[selection.key]
    if (!binding) {
      return undefined
    }
    return {
      title: binding.label,
      badge: binding.mode === 'mutation' ? 'Write JDE' : 'Read JDE',
      hasAdvanced: true,
      parent: { label: 'App', selection: { kind: 'stack' } },
      actions: [
        {
          key: 'delete',
          icon: 'trash',
          tooltip: 'Remove orchestration',
          ariaLabel: `Remove orchestration ${binding.label}`,
          danger: true,
          onPress: () => {
            env.onPatch({ op: 'removeOrchestration', key: selection.key })
            env.onSelect({ kind: 'stack' })
          },
        },
      ],
      body: renderOrchestrationInspector(selection.key, binding, activeCardId, env),
    }
  }
  const script = spec.scripts?.[selection.scriptId]
  if (!script) {
    return undefined
  }
  return {
    title: script.label,
    badge: 'Script',
    hasAdvanced: false,
    parent: { label: 'App', selection: { kind: 'stack' } },
    actions: [
      {
        key: 'delete',
        icon: 'trash',
        tooltip: 'Delete script',
        ariaLabel: `Delete script ${script.label}`,
        danger: true,
        onPress: () => {
          env.onPatch({ op: 'removeScript', scriptId: selection.scriptId })
          env.onSelect({ kind: 'stack' })
        },
      },
    ],
    body: (
      <ScriptInspectorPanel
        scriptId={selection.scriptId}
        script={script}
        activeCardId={activeCardId}
        env={env}
      />
    ),
  }
}

function buildCardHeaderActions(
  spec: StackSpec,
  card: StackCard,
  env: InspectorEnv,
): HeaderAction[] | undefined {
  const actions: HeaderAction[] = [
    ...buildDuplicateAction({ kind: 'card', cardId: card.id }, 'card', env),
  ]
  if (spec.cards.length > 1) {
    actions.push({
      key: 'delete-card',
      icon: 'trash',
      tooltip: 'Remove card',
      ariaLabel: `Delete card ${card.title}`,
      danger: true,
      onPress: () => {
        const fallback = spec.cards.find((c) => c.id !== card.id)
        env.onPatch({ op: 'removeCard', cardId: card.id })
        env.onSelect(fallback ? { kind: 'card', cardId: fallback.id } : { kind: 'stack' })
      },
    })
  }
  return actions.length > 0 ? actions : undefined
}

function buildStackDeleteActions(spec: StackSpec, env: InspectorEnv): HeaderAction[] | undefined {
  if (!env.stackActions?.canDelete) {
    return undefined
  }
  return [
    {
      key: 'delete-stack',
      icon: 'trash',
      tooltip: 'Delete app',
      ariaLabel: `Delete app ${spec.meta.title}`,
      danger: true,
      onPress: () => env.stackActions?.onDelete(),
    },
  ]
}

function resolveInspector(
  spec: StackSpec,
  activeCardId: string,
  selection: StackSelection,
  env: InspectorEnv,
): ResolvedHeader | undefined {
  switch (selection.kind) {
    case 'stack':
      return {
        title: spec.meta.title,
        badge: 'App',
        hasAdvanced: true,
        actions: buildStackDeleteActions(spec, env),
        body: renderStackMetaInspector(env),
      }
    case 'card': {
      const card = findCard(spec, selection.cardId)
      if (!card) {
        return undefined
      }
      return {
        title: card.title,
        badge: 'Card',
        hasAdvanced: true,
        parent: { label: 'App', selection: { kind: 'stack' } },
        actions: buildCardHeaderActions(spec, card, env),
        body: renderCardInspector(card, env),
      }
    }
    case 'orchestration':
    case 'script':
      return resolveResourceSelection(spec, activeCardId, selection, env)
    case 'block':
    case 'field':
    case 'column':
    case 'action':
      return resolveNestedSelection(spec, selection, env)
  }
}

function renderHeaderActions(actions: readonly HeaderAction[]): RemixNode {
  const regular = actions.filter((action) => !action.danger)
  const dangerous = actions.filter((action) => action.danger)
  const renderBtn = (action: HeaderAction) => (
    <Tooltip key={action.key} label={action.tooltip} align="end">
      <button
        type="button"
        aria-label={action.ariaLabel}
        mix={[
          action.danger ? iconActionDanger : iconActionBtn,
          on('click', () => action.onPress()),
        ]}
      >
        <Icon name={action.icon} size={15} />
      </button>
    </Tooltip>
  )
  return (
    <div mix={headerActionGroup}>
      {regular.map(renderBtn)}
      {regular.length > 0 && dangerous.length > 0 ? (
        <span aria-hidden="true" mix={actionDivider} />
      ) : null}
      {dangerous.map(renderBtn)}
    </div>
  )
}

function selectionKey(selection: StackSelection): string {
  return JSON.stringify(selection)
}

function renderBehavioralDescriptorsSection(
  spec: StackSpec,
  onPatch: (patch: StackPatch) => void,
): RemixNode {
  const queryKeys = Object.entries(spec.orchestrations)
    .filter(([, b]) => b.mode === 'query')
    .map(([k]) => k)
  return (
    <section
      aria-label="Behavioral schema descriptors"
      data-inspector-descriptors="true"
      data-descriptor-count={String(BEHAVIORAL_INSPECTOR_DESCRIPTORS.length)}
      mix={descriptorSummaryBox}
    >
      <span mix={descriptorSummaryTitle}>
        Schema-driven behavioral fields ({BEHAVIORAL_INSPECTOR_DESCRIPTORS.length})
      </span>
      {Object.entries(spec.orchestrations).map(([bindingKey, binding]) => {
        if (binding.mode !== 'mutation') {
          return null
        }
        const patchBindingPath = (subPath: readonly (string | number)[], value: unknown) => {
          const updated = applyLosslessSetPath(
            binding as unknown as Record<string, unknown>,
            subPath,
            value,
          )
          onPatch({
            op: 'setOrchestration',
            key: bindingKey,
            binding: updated as unknown as OrchestrationBinding,
          })
        }
        return (
          <div key={bindingKey} data-behavioral-binding={bindingKey} mix={descriptorBindingRow}>
            <span mix={descriptorBindingLabel}>
              Mutation: <code>{bindingKey}</code>
            </span>
            <Checkbox
              checked={binding.offlineQueueable === true}
              label="offlineQueueable"
              onChange={(checked) => patchBindingPath(['offlineQueueable'], checked)}
            />
            <TextField
              label="minAffectedRows"
              value={String(binding.confirmationEvidence?.minAffectedRows ?? '')}
              onChange={(raw) => {
                const parsed = Number(raw)
                if (Number.isSafeInteger(parsed) && parsed >= 1) {
                  patchBindingPath(['confirmationEvidence', 'minAffectedRows'], parsed)
                }
              }}
            />
            {queryKeys.length > 0 ? (
              <SelectField
                label="reconcileBinding"
                value={binding.reconcileBinding?.bindingKey ?? ''}
                options={[
                  { value: '', label: 'None' },
                  ...queryKeys.map((qk) => ({ value: qk, label: qk })),
                ]}
                onChange={(nextKey) => {
                  if (nextKey === '') {
                    const { reconcileBinding: _cleared, ...withoutReconcile } = binding
                    onPatch({
                      op: 'setOrchestration',
                      key: bindingKey,
                      binding: withoutReconcile as OrchestrationBinding,
                    })
                  } else {
                    patchBindingPath(['reconcileBinding', 'bindingKey'], nextKey)
                  }
                }}
              />
            ) : null}
          </div>
        )
      })}
      <ul mix={descriptorSummaryList}>
        {BEHAVIORAL_INSPECTOR_DESCRIPTORS.map((desc) => (
          <li key={desc.path} mix={descriptorSummaryItem}>
            <strong>{desc.label}</strong> ({desc.tier}) — <code>{desc.path}</code>
          </li>
        ))}
      </ul>
    </section>
  )
}

/** Contextual right-hand Inspector showing Setup & Advanced controls for the selected object. */
export function StudioInspector(handle: Handle<StudioInspectorProps>) {
  let tab: InspectorTab = 'setup'
  let lastSelKey = ''

  return () => {
    const {
      spec,
      activeCardId,
      selection,
      enterpriseOne,
      metadataFacade,
      previewState,
      onPatch,
      onSelect,
      onOpenAddBlock,
      onDuplicateSelection,
      onPreviewData,
      onOpenInOrchestrator,
      stackActions,
    } = handle.props
    const nextKey = selectionKey(selection)
    if (nextKey !== lastSelKey) {
      lastSelKey = nextKey
      tab = 'setup'
    }
    const env: InspectorEnv = {
      spec,
      tab,
      enterpriseOne,
      metadataFacade,
      previewState,
      onPatch,
      onSelect,
      onOpenAddBlock,
      onDuplicateSelection,
      onPreviewData,
      onOpenInOrchestrator,
      stackActions,
    }
    const resolved = resolveInspector(spec, activeCardId, selection, env)

    if (resolved === undefined) {
      return (
        <aside aria-label="Inspector" mix={panel}>
          <div mix={header}>
            <div mix={titleRow}>
              <h3 mix={titleText}>Inspector</h3>
            </div>
          </div>
          <div mix={body}>
            <p mix={[muted, emptyNote]}>
              Click any field, table column, button, or card title on the canvas to edit it here.
            </p>
          </div>
        </aside>
      )
    }

    const parent = resolved.parent
    const actions = resolved.actions ?? []

    return (
      <aside aria-label="Inspector" mix={panel}>
        <div mix={header}>
          {parent || actions.length > 0 ? (
            <div mix={headerMetaRow}>
              {parent ? (
                <button
                  type="button"
                  mix={[crumbBtn, on('click', () => onSelect(parent.selection))]}
                >
                  <Icon name="chevronLeft" size={13} />
                  <span mix={crumbLabel}>{parent.label}</span>
                </button>
              ) : (
                <span />
              )}
              {actions.length > 0 ? renderHeaderActions(actions) : null}
            </div>
          ) : null}
          <div mix={titleRow}>
            <h3 mix={titleText}>{resolved.title}</h3>
            <span mix={typeBadge}>{resolved.badge}</span>
          </div>
          {resolved.hasAdvanced ? (
            <SegmentedControl<InspectorTab>
              ariaLabel="Inspector mode"
              role="tablist"
              fullWidth
              value={tab}
              options={[
                { value: 'setup', label: 'Setup' },
                {
                  value: 'advanced',
                  label: resolved.ruleCount ? `Advanced (${resolved.ruleCount})` : 'Advanced',
                },
              ]}
              onChange={(next) => {
                tab = next
                requestRender(handle)
              }}
            />
          ) : null}
        </div>
        <div mix={body}>
          {resolved.body}
          {tab === 'advanced' ? renderBehavioralDescriptorsSection(spec, onPatch) : null}
        </div>
      </aside>
    )
  }
}

const panel = css({
  display: 'grid',
  gridTemplateRows: 'auto minmax(0, 1fr)',
  background: color.surface,
  borderLeft: `1px solid ${color.border}`,
  minWidth: 0,
  minHeight: 0,
  overflow: 'visible',
})

const header = css({
  display: 'grid',
  gap: '10px',
  padding: '12px 16px 14px',
  borderBottom: `1px solid ${color.border}`,
  background: color.surface,
})

const headerMetaRow = css({
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '8px',
  minHeight: '28px',
})

const crumbBtn = css({
  appearance: 'none',
  margin: '0 0 0 -6px',
  border: 'none',
  background: 'transparent',
  fontFamily: 'inherit',
  display: 'inline-flex',
  alignItems: 'center',
  gap: '3px',
  minWidth: 0,
  maxWidth: '100%',
  fontSize: typeScale.xs,
  fontWeight: 500,
  color: color.textSecondary,
  cursor: 'pointer',
  borderRadius: '5px',
  padding: '4px 6px',
  transition: 'background-color 120ms ease, color 120ms ease',
  '& svg': { flexShrink: 0 },
  '&:hover': { background: color.surfaceSubtle, color: color.text },
  '&:focus-visible': { outline: `2px solid ${color.focus}`, outlineOffset: '1px' },
})

const crumbLabel = css({
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
  minWidth: 0,
})

const headerActionGroup = css({
  display: 'inline-flex',
  alignItems: 'center',
  gap: '2px',
  flexShrink: 0,
})

const actionDivider = css({
  width: '1px',
  height: '14px',
  margin: '0 3px',
  background: color.border,
})

const descriptorSummaryBox = css({
  marginTop: '14px',
  padding: '10px 12px',
  borderRadius: '6px',
  border: `1px solid ${color.border}`,
  background: color.surfaceSubtle,
  display: 'grid',
  gap: '6px',
})

const descriptorSummaryTitle = css({
  fontSize: typeScale.xs,
  fontWeight: 600,
  color: color.textSecondary,
})

const descriptorSummaryList = css({
  margin: 0,
  paddingLeft: '16px',
  display: 'grid',
  gap: '4px',
  fontSize: typeScale.xs,
  color: color.textSecondary,
})

const descriptorSummaryItem = css({
  lineHeight: 1.35,
})

const iconActionBtn = css({
  appearance: 'none',
  margin: 0,
  padding: 0,
  width: '28px',
  height: '28px',
  borderRadius: '6px',
  border: 'none',
  background: 'transparent',
  color: color.textSecondary,
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  cursor: 'pointer',
  transition: 'background-color 120ms ease, color 120ms ease',
  '&:hover': { background: color.surfaceSubtle, color: color.text },
  '&:focus-visible': { outline: `2px solid ${color.focus}`, outlineOffset: '1px' },
})

const iconActionDanger = css({
  appearance: 'none',
  margin: 0,
  padding: 0,
  width: '28px',
  height: '28px',
  borderRadius: '6px',
  border: 'none',
  background: 'transparent',
  color: color.textSecondary,
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  cursor: 'pointer',
  transition: 'background-color 120ms ease, color 120ms ease',
  '&:hover': { background: color.dangerTint, color: color.dangerText },
  '&:focus-visible': { outline: `2px solid ${color.focus}`, outlineOffset: '1px' },
})

const titleRow = css({
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '8px',
  minWidth: 0,
})

const titleText = css({
  margin: 0,
  fontSize: density.bodyFontSize,
  fontWeight: 600,
  lineHeight: 1.25,
  color: color.text,
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
  minWidth: 0,
})

const typeBadge = css({
  flexShrink: 0,
  padding: '2px 7px',
  borderRadius: '5px',
  background: color.surfaceSubtle,
  border: `1px solid ${color.border}`,
  color: color.textSecondary,
  fontSize: typeScale.xxs,
  fontWeight: 600,
  letterSpacing: '0.02em',
})

const body = css({
  // Group boxes in the inspector grid start with a heading or a nested field.
  '& > div > div:has(> :is(span, div):first-child)': {
    border: '1px solid transparent',
    '@media (forced-colors: active)': { borderColor: 'CanvasText' },
  },
  padding: '16px',
  overflowY: 'auto',
  minWidth: 0,
})

const emptyNote = css({
  margin: 0,
  fontSize: typeScale.sm,
  lineHeight: 1.5,
})

const descriptorBindingRow = css({
  display: 'grid',
  gap: '6px',
  padding: '8px',
  borderRadius: '6px',
  border: `1px solid ${color.border}`,
  background: color.surface,
})

const descriptorBindingLabel = css({
  fontSize: typeScale.xs,
  fontWeight: 600,
  color: color.text,
})
