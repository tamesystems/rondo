import { css, on, type Handle, type RemixNode } from 'remix/component'

import {
  getBlockChildLists,
  type StackBlock,
  type StackCard,
  type StackSelection,
  type StackSpec,
} from '@tamesystems/rondo-stacks'
import {
  Button,
  color,
  Icon,
  muted,
  StatusBadge,
  Tooltip,
  type IconName,
  type TooltipAlign,
  typeScale,
} from '@tamesystems/rondo-ui'

import { BLOCK_CATALOG, blockLabel } from './block-catalog.ts'

export interface StudioOutlineRailProps {
  readonly spec: StackSpec
  readonly activeCard: StackCard
  readonly selection: StackSelection
  readonly onSelect: (selection: StackSelection) => void
  readonly onSelectCard: (cardId: string) => void
  readonly onAddOrchestration: () => void
  readonly onAddDataService?: (() => void) | undefined
  readonly onAddScript: () => void
  readonly onOpenAiPrompt: () => void
  readonly onOpenPatchPreview: () => void
  readonly onOpenCopilot?: (() => void) | undefined
  readonly onOpenSnapshots: () => void
  readonly onOpenPublish: () => void
  readonly onOpenDriftCheck?: (() => void) | undefined
}

function isSameSelection(a: StackSelection, b: StackSelection): boolean {
  return JSON.stringify(a) === JSON.stringify(b)
}

function renderRailLabel(label: string): RemixNode {
  return (
    <span title={label} mix={railLabel}>
      {label}
    </span>
  )
}

function OutlineItem(options: {
  readonly key: string
  readonly label: string
  readonly icon?: IconName | undefined
  readonly meta?: string | undefined
  readonly indent?: number | undefined
  readonly selected: boolean
  readonly onPress: () => void
}): RemixNode {
  return (
    <button
      key={options.key}
      type="button"
      title={options.label}
      aria-current={options.selected ? 'true' : undefined}
      style={{ paddingLeft: `${8 + (options.indent ?? 0) * 9}px` }}
      mix={[
        railItem,
        options.selected ? railItemSelected : undefined,
        on('click', () => options.onPress()),
      ]}
    >
      <span mix={railLabelWrap}>
        {options.icon ? (
          <Icon
            name={options.icon}
            size={13}
            color={options.selected ? color.brand : color.textSecondary}
          />
        ) : null}
        {renderRailLabel(options.label)}
      </span>
      {options.meta ? <span mix={railMeta}>{options.meta}</span> : null}
    </button>
  )
}

function renderBlockTree(
  cardId: string,
  blocks: readonly StackBlock[],
  depth: number,
  selection: StackSelection,
  onSelect: (next: StackSelection) => void,
): RemixNode[] {
  const nodes: RemixNode[] = []
  for (const block of blocks) {
    const blockSel: StackSelection = { kind: 'block', cardId, blockId: block.id }
    nodes.push(
      OutlineItem({
        key: `b-${block.id}`,
        label: blockLabel(block, { counts: true }),
        icon: BLOCK_CATALOG[block.kind].icon,
        indent: depth,
        selected: isSameSelection(selection, blockSel),
        onPress: () => onSelect(blockSel),
      }),
    )
    const childSlots = getBlockChildLists(block)
    if (childSlots.length > 0) {
      for (const child of childSlots) {
        nodes.push(...renderBlockTree(cardId, child.blocks, depth + 1, selection, onSelect))
      }
    } else if (block.kind === 'form') {
      for (const field of block.fields) {
        const fieldSel: StackSelection = {
          kind: 'field',
          cardId,
          formId: block.id,
          fieldId: field.id,
        }
        nodes.push(
          OutlineItem({
            key: `f-${field.id}`,
            label: field.label,
            meta: field.kind,
            indent: depth + 1,
            selected: isSameSelection(selection, fieldSel),
            onPress: () => onSelect(fieldSel),
          }),
        )
      }
      for (const btn of block.actions) {
        const btnSel: StackSelection = {
          kind: 'action',
          cardId,
          blockId: block.id,
          buttonId: btn.id,
        }
        nodes.push(
          OutlineItem({
            key: `a-${btn.id}`,
            label: btn.label,
            icon: 'play',
            indent: depth + 1,
            selected: isSameSelection(selection, btnSel),
            onPress: () => onSelect(btnSel),
          }),
        )
      }
    } else if (block.kind === 'table') {
      for (const col of block.columns) {
        const colSel: StackSelection = {
          kind: 'column',
          cardId,
          tableId: block.id,
          columnKey: col.key,
        }
        nodes.push(
          OutlineItem({
            key: `c-${block.id}-${col.key}`,
            label: col.label,
            indent: depth + 1,
            selected: isSameSelection(selection, colSel),
            onPress: () => onSelect(colSel),
          }),
        )
      }
    }
  }
  return nodes
}

function renderPhase20OutlineSection(
  spec: StackSpec,
  onSelect: (selection: StackSelection) => void,
): RemixNode {
  const jumpToPhase20 = (section: string) => {
    onSelect({ kind: 'stack' })
    queueMicrotask(() => {
      document
        .querySelector<HTMLElement>(`[data-phase20-editor="${section}"]`)
        ?.scrollIntoView?.({ block: 'nearest' })
    })
  }
  const items: readonly (readonly [string, string, number])[] = [
    ['resources', 'Reactive Resources', Object.keys(spec.resources ?? {}).length],
    ['signals', 'Live Signals', Object.keys(spec.signals ?? {}).length],
    ['transactions', 'Multi-Step Flows', Object.keys(spec.transactions ?? {}).length],
    ['approvals', 'Approval Rules', Object.keys(spec.approvals ?? {}).length],
  ]
  return (
    <div mix={railSection}>
      <div mix={railHeading}>Workflow &amp; Live Rules</div>
      {items.map(([section, label, count]) =>
        OutlineItem({
          key: `p20-${section}`,
          label,
          meta: String(count),
          selected: false,
          onPress: () => jumpToPhase20(section),
        }),
      )}
    </div>
  )
}

function renderRailToolButton(options: {
  readonly label: string
  readonly icon: IconName
  readonly iconColor: string
  readonly align: TooltipAlign
  readonly selected?: boolean | undefined
  readonly wideOnly?: boolean | undefined
  readonly onPress: () => void
}): RemixNode {
  const { label, icon, iconColor, align, selected, wideOnly, onPress } = options
  const content = (
    <Tooltip label={label} placement="top" align={align}>
      <button
        type="button"
        aria-current={selected ? 'true' : undefined}
        mix={[railToolBtn, selected ? railItemSelected : undefined, on('click', onPress)]}
      >
        <Icon name={icon} size={14} color={iconColor} />
        <span mix={railLabel}>{label}</span>
      </button>
    </Tooltip>
  )
  return wideOnly ? <span mix={railToolWide}>{content}</span> : content
}

function renderRailToolsFooter(props: StudioOutlineRailProps): RemixNode {
  const {
    selection,
    onSelect,
    onOpenPublish,
    onAddDataService,
    onOpenDriftCheck,
    onOpenSnapshots,
    onOpenCopilot,
    onOpenAiPrompt,
    onOpenPatchPreview,
  } = props
  return (
    <div mix={railFooter}>
      <div mix={railHeading}>App tools</div>
      {renderRailToolButton({
        label: 'App settings & targets',
        icon: 'sliders',
        iconColor: color.textSecondary,
        align: 'start',
        selected: selection.kind === 'stack',
        onPress: () => onSelect({ kind: 'stack' }),
      })}
      {renderRailToolButton({
        label: 'Publish to Rondo Player',
        icon: 'cloudUpload',
        iconColor: color.brand,
        align: 'start',
        onPress: onOpenPublish,
      })}
      {onAddDataService
        ? renderRailToolButton({
            label: 'Add JDE table / view',
            icon: 'database',
            iconColor: color.textSecondary,
            align: 'center',
            wideOnly: true,
            onPress: onAddDataService,
          })
        : null}
      {onOpenDriftCheck
        ? renderRailToolButton({
            label: 'Check read-only calls',
            icon: 'activity',
            iconColor: color.textSecondary,
            align: 'center',
            onPress: onOpenDriftCheck,
          })
        : null}
      {renderRailToolButton({
        label: 'Saved snapshots',
        icon: 'history',
        iconColor: color.textSecondary,
        align: 'center',
        onPress: onOpenSnapshots,
      })}
      {onOpenCopilot
        ? renderRailToolButton({
            label: 'AI Co-Pilot',
            icon: 'sparkles',
            iconColor: color.brand,
            align: 'center',
            onPress: onOpenCopilot,
          })
        : null}
      <div mix={aiToolRow}>
        <Tooltip label="Copy AI catalog prompt" placement="top" align="start">
          <button type="button" mix={[railChipBtn, on('click', onOpenAiPrompt)]}>
            <Icon name="copy" size={12} />
            <span>Copy prompt</span>
          </button>
        </Tooltip>
        <Tooltip label="Paste & preview AI changes" placement="top" align="end">
          <button type="button" mix={[railChipBtn, on('click', onOpenPatchPreview)]}>
            <Icon name="code" size={12} />
            <span>Paste AI changes</span>
          </button>
        </Tooltip>
      </div>
    </div>
  )
}

/** Left Studio outline and app resources rail (Cards, Block Tree, Orchestrations, Scripts). */
export function StudioOutlineRail(handle: Handle<StudioOutlineRailProps>) {
  return () => {
    const props = handle.props
    const { spec, activeCard, selection, onSelect, onSelectCard, onAddOrchestration, onAddScript } =
      props
    const orchEntries = Object.entries(spec.orchestrations)
    const scriptEntries = Object.entries(spec.scripts ?? {})

    return (
      <aside aria-label="App outline and resources" mix={rail}>
        <div mix={railScrollArea}>
          <div mix={railSection}>
            <div mix={railHeading}>Card outline</div>
            {OutlineItem({
              key: `card-${activeCard.id}`,
              label: activeCard.title,
              meta: 'card',
              selected: isSameSelection(selection, { kind: 'card', cardId: activeCard.id }),
              onPress: () => onSelectCard(activeCard.id),
            })}
            {renderBlockTree(activeCard.id, activeCard.blocks, 1, selection, onSelect)}
          </div>

          <div mix={railSection}>
            <div mix={railHeadingRow}>
              <span mix={railHeading}>Data ({orchEntries.length})</span>
              <Button size="sm" variant="ghost" onPress={onAddOrchestration}>
                + Add
              </Button>
            </div>
            {orchEntries.length === 0 ? (
              <p mix={[muted, emptyCopy]}>No orchestrations declared.</p>
            ) : (
              orchEntries.map(([key, binding]) => {
                const sel: StackSelection = { kind: 'orchestration', key }
                return (
                  <button
                    key={key}
                    type="button"
                    mix={[
                      railItem,
                      isSameSelection(selection, sel) ? railItemSelected : undefined,
                      on('click', () => onSelect(sel)),
                    ]}
                  >
                    {renderRailLabel(binding.label)}
                    <StatusBadge
                      tone={binding.mode === 'mutation' ? 'warning' : 'info'}
                      icon={binding.mode === 'mutation' ? 'alert' : 'info'}
                      label={binding.mode === 'mutation' ? 'Write' : 'Read'}
                    />
                  </button>
                )
              })
            )}
          </div>

          {renderPhase20OutlineSection(spec, onSelect)}

          <div mix={railSection}>
            <div mix={railHeadingRow}>
              <span mix={railHeading}>Scripts ({scriptEntries.length})</span>
              <Button size="sm" variant="ghost" onPress={onAddScript}>
                + Script
              </Button>
            </div>
            {scriptEntries.length === 0 ? (
              <p mix={[muted, emptyCopy]}>No custom scripts yet.</p>
            ) : (
              scriptEntries.map(([scriptId, script]) => {
                const sel: StackSelection = { kind: 'script', scriptId }
                return OutlineItem({
                  key: `s-${scriptId}`,
                  label: script.label,
                  meta: script.mutates ? 'write' : 'read',
                  selected: isSameSelection(selection, sel),
                  onPress: () => onSelect(sel),
                })
              })
            )}
          </div>
        </div>

        {renderRailToolsFooter(props)}
      </aside>
    )
  }
}

const SHORT_WINDOW = '@media (max-height: 820px)'

const rail = css({
  display: 'grid',
  gridTemplateRows: 'minmax(0, 1fr) auto',
  background: color.surface,
  borderRight: `1px solid ${color.border}`,
  minWidth: 0,
  minHeight: 0,
  overflow: 'visible',
})

const railScrollArea = css({
  display: 'grid',
  gridTemplateColumns: 'minmax(0, 1fr)',
  alignContent: 'start',
  gap: '14px',
  padding: '12px',
  overflowY: 'auto',
  overflowX: 'hidden',
  minWidth: 0,
  minHeight: 0,
})

const railFooter = css({
  position: 'relative',
  display: 'grid',
  gap: '2px',
  padding: '8px 10px 10px',
  borderTop: `1px solid ${color.border}`,
  background: color.surfaceSubtle,
  minWidth: 0,
  flexShrink: 0,
  [SHORT_WINDOW]: { display: 'flex', '& > div': { display: 'none !important' } },
})

const railToolWide = css({ display: 'grid', [SHORT_WINDOW]: { display: 'none' } })

const railToolBtn = css({
  appearance: 'none',
  margin: 0,
  border: 'none',
  background: 'transparent',
  textAlign: 'left',
  fontFamily: 'inherit',
  boxSizing: 'border-box',
  width: '100%',
  display: 'flex',
  alignItems: 'center',
  gap: '7px',
  padding: '4px 8px',
  borderRadius: '5px',
  fontSize: typeScale.xs,
  fontWeight: 500,
  color: color.text,
  cursor: 'pointer',
  transition: 'background-color 100ms ease',
  '&:hover': { background: color.surface },
  '&:focus-visible': { outline: `2px solid ${color.focus}` },
  [SHORT_WINDOW]: {
    width: 'auto',
    padding: '7px',
    // Only the icon shows; the label stays readable to assistive technology.
    '& > span': { position: 'absolute', width: '1px', height: '1px', clipPath: 'inset(50%)' },
  },
})

const aiToolRow = css({
  display: 'grid',
  gridTemplateColumns: '1fr 1fr',
  gap: '6px',
  paddingTop: '4px',
  '& > span': { display: 'grid', width: '100%' },
})

const railChipBtn = css({
  appearance: 'none',
  margin: 0,
  width: '100%',
  border: `1px solid ${color.border}`,
  background: color.surface,
  fontFamily: 'inherit',
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  gap: '5px',
  padding: '4px 6px',
  borderRadius: '5px',
  fontSize: typeScale.xxs,
  fontWeight: 600,
  color: color.textSecondary,
  cursor: 'pointer',
  whiteSpace: 'nowrap',
  transition: 'border-color 120ms ease, color 120ms ease',
  '&:hover': { borderColor: color.brand, color: color.text },
  '&:focus-visible': { outline: `2px solid ${color.focus}` },
})

const railSection = css({
  display: 'grid',
  gridTemplateColumns: 'minmax(0, 1fr)',
  gap: '4px',
  minWidth: 0,
})

const railHeadingRow = css({
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '8px',
  minWidth: 0,
})

const railHeading = css({
  fontSize: typeScale.xxs,
  fontWeight: 600,
  letterSpacing: '0.04em',
  textTransform: 'uppercase',
  color: color.textSecondary,
  padding: '0 4px',
})

const railItem = css({
  appearance: 'none',
  margin: 0,
  border: 'none',
  background: 'transparent',
  textAlign: 'left',
  fontFamily: 'inherit',
  boxSizing: 'border-box',
  width: '100%',
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '6px',
  minWidth: 0,
  padding: '6px 8px',
  borderRadius: '4px',
  fontSize: typeScale.sm,
  color: color.text,
  cursor: 'pointer',
  transition: 'background-color 100ms ease',
  '&:hover': { background: color.surfaceSubtle },
  '&:focus-visible': { outline: `2px solid ${color.focus}` },
})

const railItemSelected = css({
  background: color.brandTint,
  color: color.brandHover,
  fontWeight: 600,
  '&:hover': { background: color.brandTint },
  '@media (forced-colors: active)': {
    outline: '2px solid Highlight',
    outlineOffset: '-1px',
    color: 'Highlight',
  },
})

const railLabelWrap = css({
  display: 'inline-flex',
  alignItems: 'center',
  gap: '6px',
  minWidth: 0,
  overflow: 'hidden',
})

const railLabel = css({
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
  minWidth: 0,
})

const railMeta = css({
  fontSize: typeScale.xxs,
  color: color.textSecondary,
  flexShrink: 0,
})

const emptyCopy = css({
  margin: '2px 4px',
  fontSize: typeScale.xs,
})
