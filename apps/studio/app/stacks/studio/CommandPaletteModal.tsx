import { css, on, type Handle } from 'remix/component'

import type { StackBlock, StackSelection, StackSpec } from '@tamesystems/rondo-stacks'
import {
  color,
  Icon,
  type IconName,
  ModalDialog,
  muted,
  requestRender,
  TextInput,
  typeScale,
} from '@tamesystems/rondo-ui'
import { plural } from '@tamesystems/rondo-ui/format'

// Fuzzy quick-jump command palette (`⌘K` / `Ctrl+K`) across cards, blocks, fields,
// orchestrations, scripts, and Studio tools.

export interface PaletteCommand {
  readonly id: string
  readonly category: 'Card' | 'Block' | 'Field' | 'Orchestration' | 'Script' | 'Action'
  readonly label: string
  readonly detail: string
  readonly icon: IconName
  readonly selection?: StackSelection | undefined
  readonly actionId?:
    | 'addBlock'
    | 'flowMap'
    | 'outline'
    | 'addCard'
    | 'addOrchestration'
    | 'addDataService'
    | 'preflight'
    | 'snapshots'
    | 'publish'
    | 'driftCheck'
    | 'viewportCafeOne'
    | 'viewportPrint'
    | undefined
}

export interface CommandPaletteModalProps {
  readonly spec: StackSpec
  readonly onSelectTarget: (selection: StackSelection) => void
  readonly onRunAction: (actionId: NonNullable<PaletteCommand['actionId']>) => void
  readonly onClose: () => void
}

function fallbackBlockLabel(block: StackBlock): string {
  if (block.kind === 'form') {
    return `Form (${block.fields.length})`
  }
  if (block.kind === 'actions') {
    return `Buttons (${block.buttons.length})`
  }
  if (block.kind === 'rawResponse') {
    return block.label || 'Reply Details'
  }
  if (block.kind === 'metrics') {
    return `Summary Metrics (${block.items.length})`
  }
  if (block.kind === 'facts') {
    return `Facts (${block.items.length})`
  }
  if (block.kind === 'split') {
    return `Two Columns (${block.left.length}:${block.right.length})`
  }
  return block.kind === 'banner' ? 'Notice Banner' : block.id
}

function blockLabel(block: StackBlock): string {
  if ('title' in block && typeof block.title === 'string' && block.title.trim() !== '') {
    return block.title
  }
  return fallbackBlockLabel(block)
}

const BLOCK_KIND_FRIENDLY: Record<StackBlock['kind'], string> = {
  section: 'Section',
  split: 'Two Columns',
  form: 'Form',
  table: 'Data Table',
  facts: 'Facts',
  metrics: 'Summary Metrics',
  banner: 'Notice Banner',
  actions: 'Action Bar',
  rawResponse: 'Reply Details',
  fileUpload: 'Spreadsheet Upload',
  chart: 'Summary Chart',
  attachments: 'Notes & Attachments',
  decisionBar: 'Approval Bar',
}

function collectBlocksForPalette(
  cardId: string,
  cardTitle: string,
  blocks: readonly StackBlock[],
  out: PaletteCommand[],
): void {
  for (const block of blocks) {
    out.push({
      id: `block:${cardId}:${block.id}`,
      category: 'Block',
      label: blockLabel(block),
      detail: `${cardTitle} · ${BLOCK_KIND_FRIENDLY[block.kind]}`,
      icon: block.kind === 'table' ? 'rows' : 'layout',
      selection: { kind: 'block', cardId, blockId: block.id },
    })
    if (block.kind === 'form') {
      for (const field of block.fields) {
        out.push({
          id: `field:${cardId}:${block.id}:${field.id}`,
          category: 'Field',
          label: field.label || field.stateKey,
          detail: `${cardTitle} · ${field.stateKey} (${field.kind})`,
          icon: 'sliders',
          selection: { kind: 'field', cardId, formId: block.id, fieldId: field.id },
        })
      }
    } else if (block.kind === 'section') {
      collectBlocksForPalette(cardId, cardTitle, block.blocks, out)
    } else if (block.kind === 'split') {
      collectBlocksForPalette(cardId, cardTitle, block.left, out)
      collectBlocksForPalette(cardId, cardTitle, block.right, out)
    }
  }
}

const STUDIO_QUICK_ACTIONS: readonly PaletteCommand[] = [
  {
    id: 'act:add-block',
    category: 'Action',
    label: 'Add a block to this card',
    detail: 'Insert a table, form, metrics, chart, or layout block',
    icon: 'plus',
    actionId: 'addBlock',
  },
  {
    id: 'act:add-card',
    category: 'Action',
    label: 'Add a new card',
    detail: 'Append another screen or detail drawer',
    icon: 'plus',
    actionId: 'addCard',
  },
  {
    id: 'act:flow',
    category: 'Action',
    label: 'Toggle workflow Flow Map',
    detail: 'Visual card & drawer transitions',
    icon: 'flow',
    actionId: 'flowMap',
  },
  {
    id: 'act:addDataService',
    category: 'Action',
    label: 'Add live JD Edwards table / view',
    detail: 'Query F4201, F41021, F03B11, or any view read-only',
    icon: 'database',
    actionId: 'addDataService',
  },
  {
    id: 'act:publish',
    category: 'Action',
    label: 'Promote & publish to Rondo Player',
    detail: 'Diff changes, save shared draft, or promote to E1',
    icon: 'cloudUpload',
    actionId: 'publish',
  },
  {
    id: 'act:addOrchestration',
    category: 'Action',
    label: 'Add JD Edwards orchestration',
    detail: 'Bind a read or write AIS orchestration',
    icon: 'link',
    actionId: 'addOrchestration',
  },
  {
    id: 'act:drift',
    category: 'Action',
    label: 'Verify all JDE bindings live',
    detail: 'Test read-only orchestrations & table queries',
    icon: 'activity',
    actionId: 'driftCheck',
  },
  {
    id: 'act:preflight',
    category: 'Action',
    label: 'Open safety preflight checklist',
    detail: 'Inspect warnings and 1-click quick fixes',
    icon: 'checkCircle',
    actionId: 'preflight',
  },
  {
    id: 'act:snapshots',
    category: 'Action',
    label: 'Open version snapshots',
    detail: 'Save or restore named checkpoints',
    icon: 'history',
    actionId: 'snapshots',
  },
  {
    id: 'act:cafeone',
    category: 'Action',
    label: 'Preview CaféOne 640px frame width',
    detail: 'Check narrow EnterpriseOne side pane layout',
    icon: 'layout',
    actionId: 'viewportCafeOne',
  },
  {
    id: 'act:print',
    category: 'Action',
    label: 'Preview Print / PDF A4 layout',
    detail: 'Check clean executive print styling',
    icon: 'file',
    actionId: 'viewportPrint',
  },
]

/** Indexes all cards, blocks, fields, orchestrations, scripts, and Studio commands for `⌘K`. */
export function collectCommandPaletteItems(spec: StackSpec): PaletteCommand[] {
  const out: PaletteCommand[] = []
  for (const card of spec.cards) {
    out.push({
      id: `card:${card.id}`,
      category: 'Card',
      label: card.title,
      detail: plural(card.blocks.length, 'top-level block'),
      icon: 'file',
      selection: { kind: 'card', cardId: card.id },
    })
    collectBlocksForPalette(card.id, card.title, card.blocks, out)
  }
  for (const [key, binding] of Object.entries(spec.orchestrations)) {
    out.push({
      id: `orch:${key}`,
      category: 'Orchestration',
      label: binding.label || binding.name,
      detail: `${binding.name} · ${binding.mode === 'mutation' ? 'Write JDE' : 'Read JDE'}`,
      icon: 'database',
      selection: { kind: 'orchestration', key },
    })
  }
  for (const [scriptId, script] of Object.entries(spec.scripts ?? {})) {
    out.push({
      id: `script:${scriptId}`,
      category: 'Script',
      label: script.label,
      detail: script.mutates ? 'Write-enabled script' : 'Read-only script',
      icon: 'code',
      selection: { kind: 'script', scriptId },
    })
  }
  out.push(...STUDIO_QUICK_ACTIONS)
  return out
}

/** Filters palette items by space-separated case-insensitive tokens across label, detail, and category. */
export function filterPaletteItems(
  items: readonly PaletteCommand[],
  query: string,
): PaletteCommand[] {
  const tokens = query
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter((t) => t !== '')
  if (tokens.length === 0) {
    const actions = items.filter((it) => it.category === 'Action').slice(0, 4)
    const nav = items.filter((it) => it.category !== 'Action').slice(0, 4)
    return [...actions, ...nav]
  }
  return items
    .filter((item) => {
      const hay = `${item.category} ${item.label} ${item.detail}`.toLowerCase()
      return tokens.every((tok) => hay.includes(tok))
    })
    .slice(0, 24)
}

function paletteGroupHeading(matches: readonly PaletteCommand[], idx: number): string | undefined {
  const item = matches[idx]
  if (!item) {
    return undefined
  }
  const isAction = item.category === 'Action'
  const prevIsAction = idx > 0 ? matches[idx - 1]?.category === 'Action' : undefined
  if (idx !== 0 && isAction === prevIsAction) {
    return undefined
  }
  return isAction ? 'Quick actions' : 'Jump to'
}

/** Keyboard-navigable `⌘K` quick-jump palette for large multi-card EnterpriseOne Stacks. */
export function CommandPaletteModal(handle: Handle<CommandPaletteModalProps>) {
  let query = ''
  let activeIndex = 0

  return () => {
    const { spec, onSelectTarget, onRunAction, onClose } = handle.props
    const allItems = collectCommandPaletteItems(spec)
    const matches = filterPaletteItems(allItems, query)
    const clampedIndex = matches.length === 0 ? 0 : Math.min(activeIndex, matches.length - 1)

    const activate = (item: PaletteCommand | undefined) => {
      if (!item) {
        return
      }
      if (item.selection) {
        onSelectTarget(item.selection)
      } else if (item.actionId) {
        onRunAction(item.actionId)
      }
      onClose()
    }

    const listId = `${handle.id}-listbox`
    const activeOptionId = matches.length > 0 ? `${listId}-opt-${clampedIndex}` : undefined

    const scrollActiveIntoView = () => {
      queueMicrotask(() => {
        const el = document.getElementById(`${listId}-opt-${activeIndex}`)
        el?.scrollIntoView?.({ block: 'nearest' })
      })
    }

    return (
      <ModalDialog title="Command palette (⌘K)" onCancel={onClose}>
        <div mix={wrap}>
          <div mix={searchRow}>
            <TextInput
              type="search"
              size="sm"
              leadingIcon="search"
              role="combobox"
              ariaAutocomplete="list"
              ariaExpanded={matches.length > 0}
              ariaControls={matches.length > 0 ? listId : undefined}
              ariaActiveDescendant={activeOptionId}
              ariaLabel="Search actions, cards, blocks, fields, and orchestrations"
              placeholder="Run an action or jump to a card, block, field, or orchestration…"
              value={query}
              onInputRef={(el) => {
                queueMicrotask(() => el.focus())
              }}
              onChange={(nextVal) => {
                query = nextVal
                activeIndex = 0
                requestRender(handle)
              }}
              onKeyDown={(event) => {
                if (event.key === 'ArrowDown') {
                  event.preventDefault()
                  activeIndex = matches.length === 0 ? 0 : (clampedIndex + 1) % matches.length
                  requestRender(handle)
                  scrollActiveIntoView()
                } else if (event.key === 'ArrowUp') {
                  event.preventDefault()
                  activeIndex =
                    matches.length === 0 ? 0 : (clampedIndex - 1 + matches.length) % matches.length
                  requestRender(handle)
                  scrollActiveIntoView()
                } else if (event.key === 'Enter') {
                  event.preventDefault()
                  activate(matches[clampedIndex])
                }
              }}
            />
          </div>
          {matches.length === 0 ? (
            <p mix={[muted, emptyMsg]}>No matching actions, cards, blocks, or orchestrations.</p>
          ) : (
            <ul id={listId} role="listbox" aria-label="Matching items" mix={list}>
              {matches.map((item, idx) => {
                const selected = idx === clampedIndex
                const groupHeading = paletteGroupHeading(matches, idx)
                return (
                  <li
                    key={item.id}
                    id={`${listId}-opt-${idx}`}
                    role="option"
                    aria-selected={selected}
                    mix={listEntry}
                  >
                    {groupHeading ? <div mix={groupHeader}>{groupHeading}</div> : null}
                    <button
                      type="button"
                      tabIndex={-1}
                      mix={[
                        rowBtn,
                        selected ? rowBtnActive : undefined,
                        on('pointermove', () => {
                          if (activeIndex !== idx) {
                            activeIndex = idx
                            requestRender(handle)
                          }
                        }),
                        on('click', () => activate(item)),
                      ]}
                    >
                      <span mix={rowLeft}>
                        <Icon
                          name={item.icon}
                          size={14}
                          color={selected ? color.brand : color.textSecondary}
                        />
                        <span mix={rowText}>
                          <span mix={rowLabel}>{item.label}</span>
                          <span mix={rowDetail}>{item.detail}</span>
                        </span>
                      </span>
                      <span mix={catPill}>{item.category}</span>
                    </button>
                  </li>
                )
              })}
            </ul>
          )}
          <div mix={hintBar}>
            <span>↑↓ Navigate</span>
            <span>↵ Select</span>
            <span>Esc Close</span>
            {query.trim() === '' && allItems.length > matches.length ? (
              <span mix={hintCount}>{`Type to search all ${allItems.length} items`}</span>
            ) : null}
          </div>
        </div>
      </ModalDialog>
    )
  }
}

const wrap = css({ display: 'grid', gap: '10px', minWidth: 0 })
const searchRow = css({
  display: 'flex',
  alignItems: 'center',
  minWidth: 0,
})
const list = css({
  listStyle: 'none',
  margin: 0,
  padding: '2px 2px 2px 0',
  display: 'flex',
  flexDirection: 'column',
  gap: '3px',
  maxHeight: '460px',
  overflowY: 'auto',
})
const listEntry = css({ display: 'grid', gap: '3px', flexShrink: 0 })
const groupHeader = css({
  fontSize: typeScale.xxs,
  fontWeight: 700,
  letterSpacing: '0.05em',
  textTransform: 'uppercase',
  color: color.textSecondary,
  padding: '6px 10px 2px',
})
const rowBtn = css({
  appearance: 'none',
  width: '100%',
  margin: 0,
  padding: '7px 10px',
  borderRadius: '6px',
  border: '1px solid transparent',
  background: 'transparent',
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '10px',
  textAlign: 'left',
  fontFamily: 'inherit',
  cursor: 'pointer',
  '&:hover': { background: color.surfaceSubtle },
})
const rowBtnActive = css({
  background: color.brandTint,
  borderColor: color.brand,
})
const rowLeft = css({
  display: 'flex',
  alignItems: 'center',
  gap: '9px',
  minWidth: 0,
})
const rowText = css({ display: 'grid', gap: '1px', minWidth: 0 })
const rowLabel = css({
  fontSize: typeScale.sm,
  fontWeight: 600,
  color: color.text,
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
})
const rowDetail = css({
  fontSize: typeScale.xs,
  color: color.textSecondary,
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
})
const catPill = css({
  flexShrink: 0,
  fontSize: typeScale.xxs,
  fontWeight: 600,
  padding: '1px 7px',
  borderRadius: '999px',
  border: `1px solid ${color.border}`,
  background: color.surfaceSubtle,
  color: color.textSecondary,
})
const emptyMsg = css({ margin: '12px 0', textAlign: 'center', fontSize: typeScale.sm })
const hintBar = css({
  display: 'flex',
  alignItems: 'center',
  gap: '14px',
  fontSize: typeScale.xxs,
  color: color.textSecondary,
  paddingTop: '4px',
  borderTop: `1px solid ${color.border}`,
})
const hintCount = css({ marginLeft: 'auto' })
