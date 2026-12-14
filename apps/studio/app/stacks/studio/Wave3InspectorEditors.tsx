import { css, type RemixNode } from 'remix/component'

import type {
  FormFieldSpec,
  OrchestrationBinding,
  SearchModeSpec,
  StackBlock,
  StackDraftSpec,
  StackPatch,
  StackSpec,
  TableGroupAggregateSpec,
  TableGroupHeaderSpec,
} from '@tamesystems/rondo-stacks/core'
import {
  Button,
  color,
  Icon,
  muted,
  SelectField,
  SwitchField,
  TextField,
  typeScale,
} from '@tamesystems/rondo-ui'

import { formatInputBinding, parseInputBinding } from './ActionStepEditor.tsx'
import type { InspectorEnv } from './InspectorParts.tsx'
import { TemplateField } from './TemplateField.tsx'

// Focused Studio Inspector editors for Waves 1-3 declarative primitives:
// - Stack metadata: employee workflow entitlements (`requiredEntitlements`) + revisioned drafts (`meta.draft`)
// - In-card `tabs` container block: per-tab key, label, live `countExpr`, add/remove/reorder
// - Multi-mode lookup search (`searchModes`): scan/text/date query modes per lookup field
// - Grouped table headers (`groupHeader`): bound aggregates ($count/$sum/$avg/$min/$max) & group actions
// - Query orchestration `cacheOffline`: scoped offline read snapshots (TTL & byte cap)

type TabsBlock = Extract<StackBlock, { kind: 'tabs' }>
type TableBlock = Extract<StackBlock, { kind: 'table' }>

function parseCsvList(raw: string): readonly string[] {
  return raw
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry !== '')
}

function parseOptionalPositiveInt(raw: string): number | undefined {
  const trimmed = raw.trim()
  if (trimmed === '') {
    return undefined
  }
  const parsed = Number(trimmed)
  return Number.isFinite(parsed) && parsed > 0 ? Math.round(parsed) : undefined
}

function renderDraftConfigFields(
  spec: StackSpec,
  draft: StackDraftSpec,
  onChange: (next: StackDraftSpec) => void,
): RemixNode {
  return (
    <div mix={nestedCard}>
      <TemplateField
        id="insp-meta-draft-scope"
        label="Draft document scope key (optional)"
        spec={spec}
        value={draft.scopeKey !== undefined ? formatInputBinding(draft.scopeKey) : ''}
        placeholder="{{state.orderNumber}}"
        hint="Isolates drafts per active work document (e.g. PO number, pick slip, or ticket)."
        onChange={(raw) =>
          onChange({
            ...draft,
            scopeKey: raw.trim() !== '' ? parseInputBinding(raw) : undefined,
          })
        }
      />
      <TextField
        id="insp-meta-draft-keys"
        label="Saved draft state keys"
        value={draft.keys.join(', ')}
        placeholder="stagedLines, notes"
        hint="Comma-separated state keys persisted as revisioned drafts per operator and branch."
        onChange={(raw) => onChange({ ...draft, keys: parseCsvList(raw) })}
      />
      <div mix={twoUp}>
        <SelectField
          id="insp-meta-draft-resume"
          label="Resume behavior"
          value={draft.resume ?? 'prompt'}
          options={[
            { value: 'prompt', label: 'Prompt operator to resume or discard' },
            { value: 'auto', label: 'Auto-restore matching draft' },
          ]}
          onChange={(value) => onChange({ ...draft, resume: value === 'auto' ? 'auto' : 'prompt' })}
        />
        <TextField
          id="insp-meta-draft-bytes"
          label="Max draft bytes (optional)"
          value={draft.maxBytes !== undefined ? String(draft.maxBytes) : ''}
          placeholder="65536"
          onChange={(raw) => onChange({ ...draft, maxBytes: parseOptionalPositiveInt(raw) })}
        />
      </div>
    </div>
  )
}

/** Stack-level employee workflow entitlements (`requiredEntitlements`) and revisioned drafts (`meta.draft`). */
export function renderMetaEntitlementsAndDraftEditor(
  spec: StackSpec,
  onPatch: (patch: StackPatch) => void,
): RemixNode {
  const { meta } = spec
  const draft = meta.draft
  const defaultKeys = Object.keys(spec.initialState).slice(0, 2)
  return (
    <div mix={sectionBox}>
      <span mix={sectionHeading}>Operating context &amp; durability</span>
      <TextField
        id="insp-meta-entitlements"
        label="Required workflow entitlements (optional)"
        value={(meta.requiredEntitlements ?? []).join(', ')}
        placeholder="RECEIVING, PICK_PACK"
        hint="Comma-separated employee entitlement codes enforced fail-closed at launcher entry and mutation dispatch."
        onChange={(raw) => onPatch({ op: 'setMeta', requiredEntitlements: parseCsvList(raw) })}
      />
      <SwitchField
        id="insp-meta-draft-enabled"
        label="Persist revisioned work drafts per branch/operator"
        hint="Automatically saves staged rows/fields scoped by (env, user, branchPlant, stackId, scopeKey)."
        checked={draft !== undefined}
        onChange={(enabled) =>
          onPatch({
            op: 'setMeta',
            draft: enabled
              ? {
                  keys: defaultKeys.length > 0 ? defaultKeys : ['stagedLines'],
                  revisioned: true,
                  resume: 'prompt',
                }
              : null,
          })
        }
      />
      {draft !== undefined
        ? renderDraftConfigFields(spec, draft, (next) => onPatch({ op: 'setMeta', draft: next }))
        : null}
    </div>
  )
}

function swapItems<T>(list: readonly T[], from: number, to: number): T[] {
  const copy = [...list]
  const a = copy[from]
  const b = copy[to]
  if (a !== undefined && b !== undefined) {
    copy[from] = b
    copy[to] = a
  }
  return copy
}

function renderTabPaneRow(options: {
  readonly tab: TabsBlock['tabs'][number]
  readonly index: number
  readonly total: number
  readonly env: InspectorEnv
  readonly onUpdate: (next: TabsBlock['tabs'][number]) => void
  readonly onMove: (toIndex: number) => void
  readonly onRemove: () => void
}): RemixNode {
  const { tab, index, total, env, onUpdate, onMove, onRemove } = options
  return (
    <div key={tab.key} mix={nestedCard}>
      <div mix={rowHeader}>
        <span mix={itemLabel}>{`Tab ${index + 1} · ${tab.blocks.length} block(s)`}</span>
        <div mix={iconActions}>
          {index > 0 ? (
            <Button
              size="sm"
              variant="ghost"
              ariaLabel={`Move tab ${tab.label} up`}
              onPress={() => onMove(index - 1)}
            >
              <Icon name="arrowUp" size={12} />
            </Button>
          ) : null}
          {index < total - 1 ? (
            <Button
              size="sm"
              variant="ghost"
              ariaLabel={`Move tab ${tab.label} down`}
              onPress={() => onMove(index + 1)}
            >
              <Icon name="arrowDown" size={12} />
            </Button>
          ) : null}
          {total > 1 ? (
            <Button
              size="sm"
              variant="ghost"
              ariaLabel={`Remove tab ${tab.label}`}
              onPress={onRemove}
            >
              <Icon name="trash" size={12} />
            </Button>
          ) : null}
        </div>
      </div>
      <div mix={twoUp}>
        <TextField
          id={`insp-tab-${index}-label`}
          label="Tab label"
          value={tab.label}
          onChange={(label) => onUpdate({ ...tab, label })}
        />
        <TextField
          id={`insp-tab-${index}-key`}
          label="Tab key"
          value={tab.key}
          onChange={(raw) => {
            const clean = raw.trim()
            if (clean !== '') {
              onUpdate({ ...tab, key: clean })
            }
          }}
        />
      </div>
      <TemplateField
        id={`insp-tab-${index}-count`}
        label="Live badge count expression (optional)"
        spec={env.spec}
        previewState={env.previewState}
        value={tab.countExpr !== undefined ? formatInputBinding(tab.countExpr) : ''}
        placeholder="{{derived.stagedCount}}"
        onChange={(raw) =>
          onUpdate({
            ...tab,
            countExpr: raw.trim() !== '' ? parseInputBinding(raw) : undefined,
          })
        }
      />
    </div>
  )
}

/** Visual inspector for in-card `tabs` container blocks (stateKey + per-tab label, key, and live `countExpr`). */
export function renderTabsBlockInspector(
  block: TabsBlock,
  env: InspectorEnv,
  update: (patch: Readonly<Record<string, unknown>>) => void,
): RemixNode {
  const addTab = () => {
    const nextIdx = block.tabs.length + 1
    const nextKey = `tab${nextIdx}`
    update({
      tabs: [...block.tabs, { key: nextKey, label: `Tab ${nextIdx}`, blocks: [] }],
    })
  }
  return (
    <div mix={sectionBox}>
      <TextField
        id="insp-tabs-state-key"
        label="Active tab state key (optional)"
        value={block.stateKey ?? ''}
        placeholder="activeTab"
        hint="Optional state key synced with the selected tab key."
        onChange={(v) => update({ stateKey: v.trim() || undefined })}
      />
      <span mix={sectionHeading}>{`Tab panes (${block.tabs.length})`}</span>
      {block.tabs.map((tab, index) =>
        renderTabPaneRow({
          tab,
          index,
          total: block.tabs.length,
          env,
          onUpdate: (next) =>
            update({ tabs: block.tabs.map((item, i) => (i === index ? next : item)) }),
          onMove: (toIndex) => update({ tabs: swapItems(block.tabs, index, toIndex) }),
          onRemove: () => update({ tabs: block.tabs.filter((_, i) => i !== index) }),
        }),
      )}
      <div>
        <Button size="sm" variant="secondary" onPress={addTab}>
          <Icon name="plus" size={12} />
          Add tab pane
        </Button>
      </div>
    </div>
  )
}

function renderSearchModeRow(options: {
  readonly mode: SearchModeSpec
  readonly index: number
  readonly queryOptions: readonly { readonly value: string; readonly label: string }[]
  readonly onUpdate: (next: SearchModeSpec) => void
  readonly onRemove: () => void
}): RemixNode {
  const { mode, index, queryOptions, onUpdate, onRemove } = options
  const bindingOpts = queryOptions.some((o) => o.value === mode.binding)
    ? queryOptions
    : [{ value: mode.binding, label: mode.binding }, ...queryOptions]
  return (
    <div key={`${mode.id}-${index}`} mix={nestedCard}>
      <div mix={rowHeader}>
        <span mix={itemLabel}>{`Mode ${index + 1} (${mode.kind})`}</span>
        <Button
          size="sm"
          variant="ghost"
          ariaLabel={`Remove search mode ${mode.label}`}
          onPress={onRemove}
        >
          <Icon name="trash" size={12} />
        </Button>
      </div>
      <div mix={twoUp}>
        <TextField
          id={`insp-sm-${index}-label`}
          label="Mode label"
          value={mode.label}
          placeholder="Part #"
          onChange={(label) => onUpdate({ ...mode, label })}
        />
        <SelectField
          id={`insp-sm-${index}-kind`}
          label="Input kind"
          value={mode.kind}
          options={[
            { value: 'text', label: 'Text search' },
            { value: 'scan', label: 'Barcode scan' },
            { value: 'date', label: 'Date lookup' },
          ]}
          onChange={(kind) =>
            onUpdate({ ...mode, kind: kind === 'scan' || kind === 'date' ? kind : 'text' })
          }
        />
      </div>
      <div mix={twoUp}>
        <SelectField
          id={`insp-sm-${index}-binding`}
          label="Query orchestration"
          value={mode.binding}
          options={bindingOpts}
          onChange={(binding) => onUpdate({ ...mode, binding })}
        />
        <TextField
          id={`insp-sm-${index}-input`}
          label="Query input name"
          value={mode.queryInput}
          placeholder="ITEMNUM"
          onChange={(queryInput) => onUpdate({ ...mode, queryInput: queryInput.trim() })}
        />
      </div>
    </div>
  )
}

/** Multi-mode lookup search editor (`field.searchModes`) for lookup fields. */
export function renderSearchModesEditor(
  field: FormFieldSpec,
  spec: StackSpec,
  update: (patch: Partial<FormFieldSpec>) => void,
): RemixNode {
  const queryOptions = Object.entries(spec.orchestrations)
    .filter(([, binding]) => binding.mode === 'query')
    .map(([key, binding]) => ({ value: key, label: `${binding.label} (${binding.name})` }))
  const modes = field.searchModes ?? []
  const addMode = () => {
    const defaultBinding = field.lookupBinding ?? queryOptions[0]?.value ?? ''
    if (defaultBinding === '') {
      return
    }
    const nextIdx = modes.length + 1
    const next: SearchModeSpec = {
      id: `mode${nextIdx}`,
      label: `Mode ${nextIdx}`,
      kind: nextIdx === 1 ? 'scan' : 'text',
      binding: defaultBinding,
      queryInput: field.lookupQueryInput ?? 'Search_Text',
    }
    update({ searchModes: [...modes, next] })
  }
  return (
    <div mix={sectionBox}>
      <span mix={sectionHeading}>{`Multi-mode search (${modes.length})`}</span>
      {modes.length === 0 ? (
        <p mix={[muted, hintCopy]}>
          Add search modes (e.g. Part #, Description, Supplier) to let operators switch lookup keys
          inline.
        </p>
      ) : (
        modes.map((mode, index) =>
          renderSearchModeRow({
            mode,
            index,
            queryOptions,
            onUpdate: (next) =>
              update({ searchModes: modes.map((entry, i) => (i === index ? next : entry)) }),
            onRemove: () => {
              const remaining = modes.filter((_, i) => i !== index)
              update({ searchModes: remaining.length > 0 ? remaining : undefined })
            },
          }),
        )
      )}
      <div>
        <Button
          size="sm"
          variant="secondary"
          disabled={queryOptions.length === 0}
          onPress={addMode}
        >
          <Icon name="plus" size={12} />
          Add search mode
        </Button>
      </div>
    </div>
  )
}

function renderGroupAggregateRow(options: {
  readonly agg: TableGroupAggregateSpec
  readonly index: number
  readonly columns: readonly { readonly value: string; readonly label: string }[]
  readonly onUpdate: (next: TableGroupAggregateSpec) => void
  readonly onRemove: () => void
}): RemixNode {
  const { agg, index, columns, onUpdate, onRemove } = options
  return (
    <div key={`agg-${index}`} mix={nestedCard}>
      <div mix={rowHeader}>
        <span mix={itemLabel}>{`Total ${index + 1}`}</span>
        <Button
          size="sm"
          variant="ghost"
          ariaLabel={`Remove group aggregate ${agg.label}`}
          onPress={onRemove}
        >
          <Icon name="trash" size={12} />
        </Button>
      </div>
      <div mix={twoUp}>
        <TextField
          id={`insp-grp-agg-${index}-label`}
          label="Label"
          value={agg.label}
          placeholder="Units"
          onChange={(label) => onUpdate({ ...agg, label })}
        />
        <SelectField
          id={`insp-grp-agg-${index}-op`}
          label="Operation"
          value={agg.op}
          options={[
            { value: 'count', label: 'Count rows' },
            { value: 'sum', label: 'Sum column' },
            { value: 'avg', label: 'Average column' },
            { value: 'min', label: 'Min column' },
            { value: 'max', label: 'Max column' },
          ]}
          onChange={(op) =>
            onUpdate({
              ...agg,
              op: op as TableGroupAggregateSpec['op'],
              field: op === 'count' ? undefined : (agg.field ?? columns[0]?.value),
            })
          }
        />
      </div>
      {agg.op !== 'count' ? (
        <SelectField
          id={`insp-grp-agg-${index}-field`}
          label="Column to aggregate"
          value={agg.field ?? ''}
          options={columns}
          onChange={(field) => onUpdate({ ...agg, field: field || undefined })}
        />
      ) : null}
    </div>
  )
}

function renderGroupActionsSubEditor(options: {
  readonly actions: NonNullable<TableGroupHeaderSpec['actions']>
  readonly spec: StackSpec
  readonly onChange: (next: NonNullable<TableGroupHeaderSpec['actions']>) => void
}): RemixNode {
  const { actions, spec, onChange } = options
  const orchOptions = Object.entries(spec.orchestrations).map(([key, b]) => ({
    value: key,
    label: `${b.label} (${b.name})`,
  }))
  const addAction = () => {
    const firstOrch = orchOptions[0]?.value
    const nextIdx = actions.length + 1
    onChange([
      ...actions,
      {
        id: `grp-act-${nextIdx}`,
        label: `Group action ${nextIdx}`,
        actions: firstOrch
          ? [
              {
                type: 'callOrchestration',
                binding: firstOrch,
                inputs: { groupKey: { $item: 'groupKey' }, count: { $item: 'count' } },
              },
            ]
          : [],
      },
    ])
  }
  return (
    <>
      <span mix={sectionHeading}>{`Group header actions (${actions.length})`}</span>
      {actions.map((act, index) => {
        const firstCall = act.actions[0]?.type === 'callOrchestration' ? act.actions[0] : undefined
        return (
          <div key={act.id} mix={nestedCard}>
            <div mix={rowHeader}>
              <span mix={itemLabel}>{act.label}</span>
              <Button
                size="sm"
                variant="ghost"
                ariaLabel={`Remove group action ${act.label}`}
                onPress={() => onChange(actions.filter((_, i) => i !== index))}
              >
                <Icon name="trash" size={12} />
              </Button>
            </div>
            <TextField
              id={`insp-grp-act-${index}-label`}
              label="Button label"
              value={act.label}
              onChange={(label) =>
                onChange(actions.map((entry, i) => (i === index ? { ...entry, label } : entry)))
              }
            />
            {orchOptions.length > 0 ? (
              <SelectField
                id={`insp-grp-act-${index}-binding`}
                label="Orchestration binding"
                value={firstCall?.binding ?? ''}
                options={[{ value: '', label: 'Custom actions (keep existing)' }, ...orchOptions]}
                onChange={(binding) => {
                  if (binding === '') {
                    return
                  }
                  const nextActions = [
                    {
                      type: 'callOrchestration' as const,
                      binding,
                      inputs: firstCall?.inputs ?? {
                        groupKey: { $item: 'groupKey' },
                        count: { $item: 'count' },
                      },
                    },
                  ]
                  onChange(
                    actions.map((entry, i) =>
                      i === index ? { ...entry, actions: nextActions } : entry,
                    ),
                  )
                }}
              />
            ) : null}
          </div>
        )
      })}
      <div>
        <Button size="sm" variant="secondary" onPress={addAction}>
          <Icon name="plus" size={12} />
          Add group action
        </Button>
      </div>
    </>
  )
}

/** Interactive group header aggregates & group-scoped actions editor shown when `block.groupBy` is active. */
export function renderTableGroupHeaderEditor(
  block: TableBlock,
  env: InspectorEnv,
  update: (patch: Readonly<Record<string, unknown>>) => void,
): RemixNode {
  if (!block.groupBy) {
    return null
  }
  const header: TableGroupHeaderSpec = block.groupHeader ?? {}
  const aggregates = header.aggregates ?? []
  const actions = header.actions ?? []
  const columnOpts = block.columns.map((col) => ({
    value: col.key,
    label: col.label === col.key ? col.key : `${col.label} (${col.key})`,
  }))
  const commitHeader = (next: TableGroupHeaderSpec) => {
    const hasAgg = (next.aggregates?.length ?? 0) > 0
    const hasAct = (next.actions?.length ?? 0) > 0
    update({ groupHeader: hasAgg || hasAct ? next : undefined })
  }
  return (
    <div mix={sectionBox}>
      <span mix={sectionHeading}>{`Group header totals (${aggregates.length})`}</span>
      {aggregates.map((agg, index) =>
        renderGroupAggregateRow({
          agg,
          index,
          columns: columnOpts,
          onUpdate: (next) =>
            commitHeader({
              ...header,
              aggregates: aggregates.map((entry, i) => (i === index ? next : entry)),
            }),
          onRemove: () =>
            commitHeader({ ...header, aggregates: aggregates.filter((_, i) => i !== index) }),
        }),
      )}
      <div>
        <Button
          size="sm"
          variant="secondary"
          onPress={() =>
            commitHeader({
              ...header,
              aggregates: [...aggregates, { label: 'Rows', op: 'count' }],
            })
          }
        >
          <Icon name="plus" size={12} />
          Add group total
        </Button>
      </div>
      {renderGroupActionsSubEditor({
        actions,
        spec: env.spec,
        onChange: (nextActions) => commitHeader({ ...header, actions: nextActions }),
      })}
    </div>
  )
}

/** Offline read snapshot editor (`binding.cacheOffline`) for read-only query orchestrations. */
export function renderOrchestrationCacheOfflineEditor(
  binding: OrchestrationBinding,
  update: (patch: Partial<OrchestrationBinding>) => void,
): RemixNode {
  if (binding.mode !== 'query') {
    return null
  }
  const cache = binding.cacheOffline
  return (
    <div mix={sectionBox}>
      <span mix={sectionHeading}>Offline continuity</span>
      <SwitchField
        id="insp-orch-cache-offline"
        label="Cache active-document read snapshot offline"
        hint="Saves bounded query results per (env, user, branchPlant, document) for Wi-Fi drops; mutations still require a live freshness check."
        checked={cache !== undefined}
        onChange={(enabled) => update({ cacheOffline: enabled ? { ttlSeconds: 300 } : undefined })}
      />
      {cache !== undefined ? (
        <div mix={twoUp}>
          <TextField
            id="insp-orch-cache-ttl"
            label="Freshness TTL (seconds)"
            value={String(cache.ttlSeconds)}
            placeholder="300"
            onChange={(raw) => {
              const parsed = parseOptionalPositiveInt(raw)
              if (parsed !== undefined) {
                update({ cacheOffline: { ...cache, ttlSeconds: parsed } })
              }
            }}
          />
          <TextField
            id="insp-orch-cache-bytes"
            label="Max snapshot bytes (optional)"
            value={cache.maxBytes !== undefined ? String(cache.maxBytes) : ''}
            placeholder="262144"
            onChange={(raw) =>
              update({ cacheOffline: { ...cache, maxBytes: parseOptionalPositiveInt(raw) } })
            }
          />
        </div>
      ) : null}
    </div>
  )
}

const sectionBox = css({
  display: 'grid',
  gap: '8px',
  padding: '10px',
  borderRadius: '6px',
  border: `1px solid ${color.border}`,
  background: color.surfaceSubtle,
})
const sectionHeading = css({
  fontSize: typeScale.xs,
  fontWeight: 600,
  color: color.text,
})
const nestedCard = css({
  display: 'grid',
  gap: '8px',
  padding: '8px 10px',
  borderRadius: '6px',
  border: `1px solid ${color.border}`,
  background: color.surface,
})
const rowHeader = css({
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '8px',
})
const itemLabel = css({
  fontSize: typeScale.xs,
  fontWeight: 600,
  color: color.text,
})
const iconActions = css({
  display: 'inline-flex',
  alignItems: 'center',
  gap: '2px',
})
const twoUp = css({
  display: 'grid',
  gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
  gap: '8px',
})
const hintCopy = css({
  margin: 0,
  fontSize: typeScale.xs,
  lineHeight: 1.4,
})
