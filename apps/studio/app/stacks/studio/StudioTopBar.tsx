import { css, on, ref, type Handle, type RemixNode } from 'remix/component'

import type { EnterpriseUser } from '@tamesystems/rondo-host'
import {
  dragTargetKey,
  type LintFinding,
  type StackCard,
  type StackSpec,
} from '@tamesystems/rondo-stacks'
import {
  Button,
  color,
  elevation,
  Icon,
  muted,
  StatusBadge,
  tokens,
  Tooltip,
  zIndex,
  typeScale,
} from '@tamesystems/rondo-ui'

import { writeObjects } from './FlowMapView.tsx'
import { buildQuickFixForFinding, humanizeFindingLocation } from './studio-helpers.ts'

export function isApplePlatform(): boolean {
  if (typeof navigator === 'undefined') {
    return false
  }
  return /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent)
}

export interface StudioTopBarProps {
  readonly spec?: StackSpec | undefined
  readonly cards: readonly StackCard[]
  readonly activeCardId: string
  readonly activeDragId?: string | undefined
  readonly outlineOpen: boolean
  readonly inspectorOpen?: boolean | undefined
  readonly flowMapOpen?: boolean | undefined
  readonly draftStatusLabel?: string | undefined
  readonly draftStatusTooltip?: string | undefined
  readonly connection?: EnterpriseUser | undefined
  readonly aisConnected?: boolean | undefined
  readonly focusMode?: boolean | undefined
  readonly canUndo: boolean
  readonly canRedo: boolean
  readonly historyPastLabels?: readonly string[] | undefined
  readonly historyPastTimestamps?: readonly number[] | undefined
  readonly historyPresentLabel?: string | undefined
  readonly historyPresentTimestamp?: number | undefined
  readonly historyFutureLabels?: readonly string[] | undefined
  readonly historyOpen?: boolean | undefined
  readonly findings: readonly LintFinding[]
  readonly preflightOpen: boolean
  readonly onToggleOutline: () => void
  readonly onToggleInspector?: (() => void) | undefined
  readonly onToggleFlowMap?: (() => void) | undefined
  readonly onOpenCommandPalette?: (() => void) | undefined
  readonly onSelectCard: (cardId: string) => void
  readonly onAddCard: () => void
  readonly onAddJdeData?: (() => void) | undefined
  readonly onDragCardPointerDown?:
    | ((cardId: string, event: PointerEvent, sourceEl: HTMLElement, hostEl: HTMLElement) => void)
    | undefined
  readonly onUndo: () => void
  readonly onRedo: () => void
  readonly onToggleHistory?: (() => void) | undefined
  readonly onCloseHistory?: (() => void) | undefined
  readonly onJumpHistory?:
    | ((target: { readonly kind: 'past' | 'future'; readonly index: number }) => void)
    | undefined
  readonly onOpenSnapshots?: (() => void) | undefined
  readonly onTogglePreflight: () => void
  readonly onJumpFinding: (finding: LintFinding) => void
  readonly onQuickFixFinding?: ((finding: LintFinding) => void) | undefined
  readonly onAutoFixAll?: (() => void) | undefined
  readonly onClosePreflight: () => void
}

const PASSING_CHECKS: readonly string[] = [
  'All JD Edwards orchestrations are wired cleanly',
  'All JD Edwards updates include an operator confirmation',
  'Card navigation and links point to valid cards',
  'Safe to export as an EnterpriseOne Classic Page',
]

function renderPreflightPopover(
  spec: StackSpec | undefined,
  findings: readonly LintFinding[],
  onJumpFinding: (finding: LintFinding) => void,
  onQuickFixFinding: ((finding: LintFinding) => void) | undefined,
  onAutoFixAll: (() => void) | undefined,
  onClose: () => void,
): RemixNode {
  const errorCount = findings.filter((f) => f.severity === 'error').length
  const fixableCount =
    spec && onAutoFixAll
      ? findings.filter((f) => buildQuickFixForFinding(spec, f) !== undefined).length
      : 0
  const heading =
    findings.length === 0
      ? 'Preflight: 0 issues'
      : `${findings.length} ${findings.length === 1 ? 'check' : 'checks'} to review`

  return (
    <div
      role="dialog"
      aria-label="Safety preflight checklist"
      mix={[popoverCard, on('click', (event) => event.stopPropagation())]}
    >
      <div mix={popoverHeader}>
        <div mix={popoverTitleGroup}>
          <strong mix={popoverTitle}>{heading}</strong>
          {errorCount > 0 ? (
            <span mix={popoverSub}>Fix errors before exporting to EnterpriseOne.</span>
          ) : null}
        </div>
        <div mix={popoverHeaderRight}>
          {fixableCount >= 2 && onAutoFixAll ? (
            <Button size="sm" variant="primary" onPress={onAutoFixAll}>
              <Icon name="sparkles" size={12} />
              {`Auto-fix all (${fixableCount})`}
            </Button>
          ) : null}
          <button
            type="button"
            aria-label="Close preflight checklist"
            mix={[popoverCloseBtn, on('click', onClose)]}
          >
            <Icon name="x" size={14} />
          </button>
        </div>
      </div>
      {findings.length === 0 ? (
        <ul mix={checkList}>
          {PASSING_CHECKS.map((item) => (
            <li key={item} mix={passItem}>
              <Icon name="checkCircle" size={14} color={color.successText} />
              <span>{item}</span>
            </li>
          ))}
        </ul>
      ) : (
        <ul mix={findingList}>
          {findings.map((finding, idx) => {
            const quickFix =
              spec && onQuickFixFinding ? buildQuickFixForFinding(spec, finding) : undefined
            return (
              <li key={`${finding.code}-${idx}`} mix={findingRow}>
                <button
                  type="button"
                  mix={[findingJumpBtn, on('click', () => onJumpFinding(finding))]}
                >
                  <div mix={findingTop}>
                    <StatusBadge
                      tone={finding.severity === 'error' ? 'danger' : 'warning'}
                      icon={finding.severity === 'error' ? 'x' : 'alert'}
                      label={finding.severity === 'error' ? 'Error' : 'Warning'}
                    />
                    <span mix={findingGo}>
                      Inspect
                      <Icon name="chevronRight" size={13} />
                    </span>
                  </div>
                  <span mix={findingMsg}>{finding.message}</span>
                  <span mix={[muted, findingLoc]}>
                    {spec ? humanizeFindingLocation(spec, finding.location) : finding.location}
                  </span>
                </button>
                {quickFix ? (
                  <div mix={quickFixRow}>
                    <button
                      type="button"
                      mix={[quickFixBtn, on('click', () => onQuickFixFinding?.(finding))]}
                    >
                      <Icon name="sparkles" size={12} />
                      <span>{`Quick fix: ${quickFix.label}`}</span>
                    </button>
                  </div>
                ) : null}
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}

function formatRelativeHistoryTime(ts: number | undefined): string {
  if (ts === undefined) {
    return 'Just now'
  }
  const secs = Math.max(0, Math.floor((Date.now() - ts) / 1000))
  if (secs < 45) {
    return 'Just now'
  }
  const mins = Math.floor(secs / 60)
  return mins < 60 ? `${mins}m ago` : `${Math.floor(mins / 60)}h ago`
}

function splitHistoryLabel(raw: string): { readonly heading: string; readonly detail?: string } {
  const sep = raw.indexOf(' · ')
  if (sep > 0) {
    return { heading: raw.slice(0, sep), detail: raw.slice(sep + 3) }
  }
  return { heading: raw }
}

function renderHistoryEntryBody(raw: string, tag: string, isCurrent: boolean): RemixNode {
  const { heading, detail } = splitHistoryLabel(raw)
  return (
    <span mix={historyEntryContent}>
      <span mix={historyEntryTop}>
        <span mix={historyEntryTitle}>{heading}</span>
        <span mix={historyMetaRight}>
          {isCurrent ? <span mix={historyCurrentPill}>Current</span> : null}
          <span mix={isCurrent ? historyCurrentTag : historyStepTag}>{tag}</span>
        </span>
      </span>
      {detail ? <span mix={historyEntryDetail}>{detail}</span> : null}
    </span>
  )
}

function renderHistoryPopover(options: {
  readonly pastLabels: readonly string[]
  readonly pastTimestamps: readonly number[]
  readonly presentLabel: string
  readonly presentTimestamp: number | undefined
  readonly futureLabels: readonly string[]
  readonly onJump: (target: { readonly kind: 'past' | 'future'; readonly index: number }) => void
  readonly onOpenSnapshots?: (() => void) | undefined
  readonly onClose: () => void
}): RemixNode {
  const {
    pastLabels,
    pastTimestamps,
    presentLabel,
    presentTimestamp,
    futureLabels,
    onJump,
    onOpenSnapshots,
    onClose,
  } = options
  const totalEdits = pastLabels.length + futureLabels.length
  return (
    <div
      role="dialog"
      aria-label="Edit history timeline"
      mix={[historyPopoverCard, on('click', (event) => event.stopPropagation())]}
    >
      <div mix={popoverHeader}>
        <div mix={popoverTitleGroup}>
          <strong mix={popoverTitle}>Edit history</strong>
          <span mix={historySub}>
            {totalEdits === 0
              ? 'No edits recorded yet in this session.'
              : 'Select any earlier step to restore it.'}
          </span>
        </div>
        <button
          type="button"
          aria-label="Close edit history"
          mix={[popoverCloseBtn, on('click', onClose)]}
        >
          <Icon name="x" size={14} />
        </button>
      </div>
      <ul mix={historyList}>
        {[...futureLabels].reverse().map((label, revIdx) => {
          const idx = futureLabels.length - 1 - revIdx
          return (
            <li key={`future-${idx}`} mix={historyListItem}>
              <button
                type="button"
                mix={[
                  historyStepBtn,
                  historyFutureBtn,
                  on('click', () => onJump({ kind: 'future', index: idx })),
                ]}
              >
                <span mix={historyDotFuture} />
                {renderHistoryEntryBody(label, 'Redo', false)}
              </button>
            </li>
          )
        })}
        <li mix={historyListItem}>
          <div mix={historyCurrentRow} aria-current="step">
            <span mix={historyDotCurrent} />
            {renderHistoryEntryBody(
              presentLabel,
              formatRelativeHistoryTime(presentTimestamp),
              true,
            )}
          </div>
        </li>
        {[...pastLabels].reverse().map((label, revIdx) => {
          const idx = pastLabels.length - 1 - revIdx
          const ts = pastTimestamps[idx]
          const stepCaption =
            idx === 0 && label === 'Opened stack' ? 'Initial' : formatRelativeHistoryTime(ts)
          return (
            <li key={`past-${idx}`} mix={historyListItem}>
              <button
                type="button"
                mix={[historyStepBtn, on('click', () => onJump({ kind: 'past', index: idx }))]}
              >
                <span mix={historyDotPast} />
                {renderHistoryEntryBody(label, stepCaption, false)}
              </button>
            </li>
          )
        })}
      </ul>
      {onOpenSnapshots ? (
        <div mix={historyFooter}>
          <Button
            size="sm"
            variant="ghost"
            onPress={() => {
              onClose()
              onOpenSnapshots()
            }}
          >
            <Icon name="history" size={13} />
            View saved snapshots →
          </Button>
        </div>
      ) : null}
    </div>
  )
}

function preflightSummary(props: StudioTopBarProps): {
  readonly tone: 'neutral' | 'warning' | 'danger'
  readonly icon: 'info' | 'alert' | 'x'
  readonly label: string
  readonly writes?: string | undefined
} {
  const { findings, spec } = props
  const errors = findings.filter((f) => f.severity === 'error').length
  if (errors > 0) {
    return {
      tone: 'danger',
      icon: 'x',
      label: `${errors} ${errors === 1 ? 'error' : 'errors'}`,
    }
  }
  if (findings.length > 0) {
    return {
      tone: 'warning',
      icon: 'alert',
      label: `${findings.length} ${findings.length === 1 ? 'warning' : 'warnings'}`,
    }
  }
  const writes = Object.entries(spec?.orchestrations ?? {}).filter(([, b]) => b.mode === 'mutation')
  const objects = writes.flatMap(([key]) => (spec ? writeObjects(spec, key).split(' · ') : []))
  const touched = [...new Set(objects)].filter((name) => name !== '').join(', ') || 'JDE'
  return {
    tone: 'neutral',
    icon: 'info',
    label: 'Preflight: 0 issues',
    writes: writes.length > 0 ? `Draft · writes ${touched}` : undefined,
  }
}

export function renderCardPills(
  cards: readonly StackCard[],
  activeCardId: string,
  onSelectCard: (id: string) => void,
  options?: {
    readonly activeDragId?: string | undefined
    readonly onHostRef?: ((el: HTMLElement) => void) | undefined
    readonly onDragCardPointerDown?:
      | ((cardId: string, event: PointerEvent, sourceEl: HTMLElement) => void)
      | undefined
  },
): RemixNode {
  return (
    <div
      role="group"
      aria-label="Cards in this app"
      mix={[
        cardGroup,
        options?.onHostRef ? ref((node: HTMLDivElement) => options.onHostRef?.(node)) : undefined,
      ]}
    >
      {cards.map((card, index) => {
        const active = card.id === activeCardId
        const dragId = dragTargetKey({ kind: 'card', cardId: card.id })
        const dragging = options?.activeDragId === dragId
        return (
          <button
            key={card.id}
            type="button"
            aria-pressed={active}
            data-drag-id={dragId}
            data-dragging={dragging ? 'true' : undefined}
            mix={[
              active ? cardPillActive : cardPillInactive,
              dragging ? cardPillDragging : undefined,
              on('pointerdown', (event) =>
                options?.onDragCardPointerDown?.(card.id, event, event.currentTarget),
              ),
              on('click', () => onSelectCard(card.id)),
            ]}
          >
            <span mix={active ? cardNumActive : cardNumInactive}>{index + 1}</span>
            <span title={card.title} mix={cardLabel}>
              {card.title}
            </span>
          </button>
        )
      })}
    </div>
  )
}

function renderHistoryControl(props: StudioTopBarProps): RemixNode {
  if (!props.onToggleHistory || !props.onJumpHistory) {
    return null
  }
  const pastCount = props.historyPastLabels?.length ?? 0
  return (
    <div mix={[preflightAnchor, on('click', (event) => event.stopPropagation())]}>
      <Tooltip label="Edit history timeline">
        <Button
          size="sm"
          variant={props.historyOpen ? 'secondary' : 'ghost'}
          ariaLabel="Open edit history timeline"
          onPress={props.onToggleHistory}
        >
          <Icon name="history" size={14} />
          <span mix={utilityLabel}>{pastCount > 0 ? `History (${pastCount})` : 'History'}</span>
        </Button>
      </Tooltip>
      {props.historyOpen
        ? renderHistoryPopover({
            pastLabels: props.historyPastLabels ?? [],
            pastTimestamps: props.historyPastTimestamps ?? [],
            presentLabel: props.historyPresentLabel ?? 'Current state',
            presentTimestamp: props.historyPresentTimestamp,
            futureLabels: props.historyFutureLabels ?? [],
            onJump: props.onJumpHistory,
            onOpenSnapshots: props.onOpenSnapshots,
            onClose: () => props.onCloseHistory?.(),
          })
        : null}
    </div>
  )
}

/** Names the E1 session, and says "Live" only while AIS is connected. Hidden in Focus mode. */
function renderConnectionChip(props: StudioTopBarProps): RemixNode {
  const user = props.connection
  const live = props.aisConnected === true
  const session = [live ? 'Live' : 'E1 session', user?.environment, user?.userId, user?.role]
  const label = [...session, live ? undefined : 'sample data'].filter(Boolean).join(' · ')
  return props.focusMode ? null : (
    <span data-studio-session="true" mix={sessionChip}>
      <StatusBadge tone={live ? 'info' : 'neutral'} icon="database" label={label} />
    </span>
  )
}

function renderDraftStatusPill(props: StudioTopBarProps): RemixNode {
  if (!props.draftStatusLabel || props.focusMode) {
    return null
  }
  // `Draft · saved in this browser` keeps `Draft` at every width; the rest hides on a narrow bar.
  const cut = props.draftStatusLabel.indexOf(' · ')
  const head = cut < 0 ? props.draftStatusLabel : props.draftStatusLabel.slice(0, cut)
  const detail = props.draftStatusLabel.slice(head.length)
  return (
    <Tooltip
      label={
        props.draftStatusTooltip ??
        'Saved locally in this browser only. Export a Classic Page ZIP or publish to share in EnterpriseOne.'
      }
    >
      <span mix={draftStatusPill} data-studio-draft-status="true">
        <span aria-hidden="true" mix={draftStatusDot} />
        {head}
        {detail === '' ? null : <span mix={draftStatusDetail}>{detail}</span>}
      </span>
    </Tooltip>
  )
}

function renderInspectorToggle(props: StudioTopBarProps, apple: boolean): RemixNode {
  if (!props.onToggleInspector) {
    return null
  }
  const open = props.inspectorOpen !== false
  return (
    <Tooltip
      label={open ? 'Collapse inspector panel' : 'Show inspector panel'}
      shortcut={apple ? '⌘\\' : 'Ctrl+\\'}
      align="end"
    >
      <button
        type="button"
        aria-label={open ? 'Hide inspector' : 'Show inspector'}
        aria-pressed={open}
        data-studio-inspector-toggle="true"
        mix={[
          open ? outlineToggleActive : outlineToggle,
          on('click', () => props.onToggleInspector?.()),
        ]}
      >
        <Icon name="panelRight" size={14} />
        <span data-toggle-caption="true">Inspector</span>
      </button>
    </Tooltip>
  )
}

function renderTopBarRightGroup(props: StudioTopBarProps): RemixNode {
  const summary = preflightSummary(props)
  const apple = isApplePlatform()
  return (
    <div mix={rightGroup}>
      {renderConnectionChip(props)}
      {renderDraftStatusPill(props)}
      {props.onOpenCommandPalette ? (
        <Tooltip
          label="Quick jump across cards, blocks, & orchestrations"
          shortcut={apple ? '⌘K' : 'Ctrl+K'}
        >
          <Button
            size="sm"
            variant="ghost"
            ariaLabel="Search this app"
            onPress={props.onOpenCommandPalette}
          >
            <Icon name="search" size={14} />
            <span mix={utilityLabel}>Search</span>
          </Button>
        </Tooltip>
      ) : null}
      <Tooltip label="Undo" shortcut={apple ? '⌘Z' : 'Ctrl+Z'}>
        <Button
          size="sm"
          variant="ghost"
          disabled={!props.canUndo}
          ariaLabel="Undo last change"
          onPress={props.onUndo}
        >
          <Icon name="undo" size={14} />
          <span mix={utilityLabel}>Undo</span>
        </Button>
      </Tooltip>
      <Tooltip label="Redo" shortcut={apple ? '⇧⌘Z' : 'Ctrl+Y'}>
        <Button
          size="sm"
          variant="ghost"
          disabled={!props.canRedo}
          ariaLabel="Redo change"
          onPress={props.onRedo}
        >
          <Icon name="redo" size={14} />
          <span mix={utilityLabel}>Redo</span>
        </Button>
      </Tooltip>
      {renderHistoryControl(props)}
      <div mix={[preflightAnchor, on('click', (event) => event.stopPropagation())]}>
        <button
          type="button"
          aria-expanded={props.preflightOpen}
          aria-haspopup="dialog"
          aria-label={`Safety preflight: ${[summary.label, summary.writes].filter(Boolean).join(' · ')}`}
          mix={[pillTrigger, on('click', () => props.onTogglePreflight())]}
        >
          <StatusBadge tone={summary.tone} icon={summary.icon} label={summary.label} />
          {summary.writes ? (
            <StatusBadge tone="warning" icon="alert" label={summary.writes} />
          ) : null}
        </button>
        {props.preflightOpen
          ? renderPreflightPopover(
              props.spec,
              props.findings,
              props.onJumpFinding,
              props.onQuickFixFinding,
              props.onAutoFixAll,
              props.onClosePreflight,
            )
          : null}
      </div>
      {renderInspectorToggle(props, apple)}
    </div>
  )
}

/** Compact studio utility bar: outline toggle, segmented card pills, undo/redo, and preflight. */
export function StudioTopBar(handle: Handle<StudioTopBarProps>) {
  let cardHostEl: HTMLElement | undefined

  return () => {
    const props = handle.props
    return (
      <div mix={[bar, props.focusMode ? barFocus : undefined]}>
        <div mix={leftGroup}>
          <Tooltip
            label={props.outlineOpen ? 'Hide structure outline' : 'Show structure outline'}
            align="start"
          >
            <button
              type="button"
              aria-label="Toggle structure outline"
              aria-pressed={props.outlineOpen}
              mix={[
                props.outlineOpen ? outlineToggleActive : outlineToggle,
                on('click', () => props.onToggleOutline()),
              ]}
            >
              <Icon name="panelLeft" size={14} />
              <span data-toggle-caption="true">Outline</span>
            </button>
          </Tooltip>
          {props.onToggleFlowMap ? (
            <Tooltip
              label={props.flowMapOpen ? 'Hide workflow flow map' : 'Show workflow flow map'}
              align="start"
            >
              <button
                type="button"
                aria-label="Toggle workflow flow map"
                aria-pressed={props.flowMapOpen === true}
                mix={[
                  props.flowMapOpen === true ? outlineToggleActive : outlineToggle,
                  on('click', () => props.onToggleFlowMap?.()),
                ]}
              >
                <Icon name="flow" size={14} />
                <span data-toggle-caption="true">Flow</span>
              </button>
            </Tooltip>
          ) : null}
          <span aria-hidden="true" mix={barDivider} />
          {renderCardPills(props.cards, props.activeCardId, props.onSelectCard, {
            activeDragId: props.activeDragId,
            onHostRef: (el) => {
              cardHostEl = el
            },
            onDragCardPointerDown:
              props.onDragCardPointerDown && props.cards.length > 1
                ? (cardId, event, sourceEl) => {
                    if (cardHostEl) {
                      props.onDragCardPointerDown?.(cardId, event, sourceEl, cardHostEl)
                    }
                  }
                : undefined,
          })}
          <Button size="sm" variant="ghost" onPress={props.onAddCard}>
            + Card
          </Button>
          {props.onAddJdeData ? (
            <Button size="sm" variant="ghost" onPress={props.onAddJdeData}>
              <Icon name="database" size={13} />+ JDE data
            </Button>
          ) : null}
          <details
            mix={[
              addMenu,
              on('click', (event) => {
                event.currentTarget.open &&= !(event.target instanceof HTMLButtonElement)
              }),
            ]}
          >
            <summary>+ Add</summary>
            <div role="group" aria-label="Add to this app" mix={addMenuList}>
              <Button size="sm" variant="ghost" onPress={props.onAddCard}>
                Card
              </Button>
              {props.onAddJdeData ? (
                <Button size="sm" variant="ghost" onPress={props.onAddJdeData}>
                  JDE data
                </Button>
              ) : null}
            </div>
          </details>
        </div>
        {renderTopBarRightGroup(props)}
      </div>
    )
  }
}

const utilityLabel = css({
  '@media (max-width: 1200px)': { display: 'none' },
})

const bar = css({
  // Shared small buttons set their own type size in a separate Remix cascade layer.
  '& button:not([role="dialog"] *)': { fontSize: `${typeScale.xs} !important` },
  '@media (forced-colors: active)': {
    '& button:disabled:not([role="dialog"] *)': {
      color: 'GrayText',
      borderColor: 'GrayText',
      opacity: 1,
    },
  },
  position: 'relative',
  zIndex: zIndex.floating,
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '4px 8px',
  padding: '4px 8px',
  background: color.surface,
  borderBottom: `1px solid ${color.border}`,
})

const barFocus = css({
  flexWrap: 'nowrap',
  // The card tabs give way first, so every control on the right stays whole on the strip.
  '& > div': { flexWrap: 'nowrap !important' },
  '& > div:last-child': { flexShrink: 0 },
  // On a narrow strip the panel toggles keep their icons, so the card tabs keep their whole names.
  '@media (max-width: 1180px)': { '& [data-toggle-caption]': { display: 'none' } },
})

const leftGroup = css({
  flex: '1 1 auto',
  '& > button, & > span': { flexShrink: 0 },
  display: 'flex',
  '@media (max-width: 480px)': { flexWrap: 'wrap' },
  '@media (max-width: 1180px)': { '& > div ~ button': { display: 'none !important' } },
  alignItems: 'center',
  gap: '4px',
  minWidth: 0,
})

const addMenu = css({
  position: 'relative',
  fontSize: typeScale.xs,
  color: color.brand,
  cursor: 'pointer',
  '@media (min-width: 1181px)': { display: 'none' },
  '& > summary': {
    listStyle: 'none',
    padding: '4px 8px',
    borderRadius: '999px',
    fontWeight: 600,
    whiteSpace: 'nowrap',
    '&::-webkit-details-marker': { display: 'none' },
    '&:hover': { background: color.brandTint },
  },
})
const addMenuList = css({
  position: 'absolute',
  zIndex: zIndex.dropdown,
  display: 'grid',
  background: color.surface,
  border: `1px solid ${color.border}`,
  boxShadow: elevation.lg,
})

const barDivider = css({
  width: '1px',
  height: '18px',
  background: color.border,
})

const draftStatusPill = css({
  display: 'inline-flex',
  alignItems: 'center',
  gap: '5px',
  height: '24px',
  padding: '0 8px',
  borderRadius: '999px',
  border: `1px solid ${color.border}`,
  background: color.surfaceSubtle,
  color: color.textSecondary,
  fontSize: typeScale.xs,
  fontWeight: 600,
  whiteSpace: 'nowrap',
})

const draftStatusDetail = css({
  '@media (max-width: 1100px)': { display: 'none' },
})

const draftStatusDot = css({
  width: '6px',
  height: '6px',
  borderRadius: '999px',
  background: color.brand,
  flexShrink: 0,
  '@media (forced-colors: active)': {
    background: 'Highlight',
    border: '1px solid Highlight',
  },
})

const outlineToggle = css({
  appearance: 'none',
  margin: 0,
  display: 'inline-flex',
  alignItems: 'center',
  gap: '4px',
  height: '28px',
  padding: '0 6px',
  borderRadius: '6px',
  border: 'none',
  background: 'transparent',
  color: color.textSecondary,
  fontFamily: 'inherit',
  fontSize: typeScale.xs,
  fontWeight: 600,
  cursor: 'pointer',
  transition: 'background-color 120ms ease, color 120ms ease',
  '&:hover': { background: tokens['core.disabled.1'], color: color.text },
  '&:focus-visible': { outline: `2px solid ${color.focus}`, outlineOffset: '1px' },
})

const outlineToggleActive = css({
  appearance: 'none',
  margin: 0,
  display: 'inline-flex',
  alignItems: 'center',
  gap: '4px',
  height: '28px',
  padding: '0 6px',
  borderRadius: '6px',
  border: 'none',
  background: color.brandTint,
  color: color.brandHover,
  fontFamily: 'inherit',
  fontSize: typeScale.xs,
  fontWeight: 600,
  cursor: 'pointer',
  transition: 'background-color 120ms ease',
  '&:hover': { background: color.brandTintStrong },
  '&:focus-visible': { outline: `2px solid ${color.focus}`, outlineOffset: '1px' },
  '@media (forced-colors: active)': {
    outline: '2px solid Highlight',
    outlineOffset: '-1px',
    color: 'Highlight',
  },
})

const cardGroup = css({
  display: 'inline-flex',
  flex: '0 1 auto',
  minWidth: 0,
  overflowX: 'auto',
  scrollbarWidth: 'thin',
  '& > button': { minWidth: '120px', flex: '1 1 auto' },
  '& > button > span:first-child': { flexShrink: 0 },
  alignItems: 'center',
  gap: '2px',
  padding: '3px',
  borderRadius: '7px',
  background: tokens['core.disabled.1'],
})

const cardLabel = css({
  overflow: 'hidden',
  textOverflow: 'ellipsis',
})

const cardPillInactive = css({
  appearance: 'none',
  margin: 0,
  display: 'inline-flex',
  alignItems: 'center',
  gap: '4px',
  padding: '4px 6px',
  borderRadius: '5px',
  border: 'none',
  background: 'transparent',
  fontFamily: 'inherit',
  fontSize: typeScale.xs,
  fontWeight: 500,
  color: color.textSecondary,
  cursor: 'pointer',
  whiteSpace: 'nowrap',
  transition: 'background-color 120ms ease, color 120ms ease',
  '&:hover': {
    background: color.surfaceSubtle,
    color: color.text,
  },
  '&:focus-visible': { outline: `2px solid ${color.focus}`, outlineOffset: '1px' },
})

const cardPillActive = css({
  appearance: 'none',
  margin: 0,
  display: 'inline-flex',
  alignItems: 'center',
  gap: '4px',
  padding: '4px 6px',
  borderRadius: '5px',
  border: 'none',
  background: color.surface,
  fontFamily: 'inherit',
  fontSize: typeScale.xs,
  fontWeight: 600,
  color: color.text,
  cursor: 'grab',
  whiteSpace: 'nowrap',
  boxShadow: elevation.xs,
  transition: 'box-shadow 120ms ease',
  '&:hover': {
    boxShadow: elevation.sm,
  },
  '&:active': { cursor: 'grabbing' },
  '&:focus-visible': { outline: `2px solid ${color.focus}`, outlineOffset: '1px' },
  '@media (forced-colors: active)': {
    outline: '2px solid Highlight',
    outlineOffset: '-1px',
    color: 'Highlight',
  },
})

const cardNumInactive = css({
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  width: '16px',
  height: '16px',
  borderRadius: '999px',
  outline: `1px solid ${color.borderStrong}`,
  outlineOffset: '-1px',
  background: color.surfaceSubtle,
  color: color.text,
  fontSize: typeScale.xs,
  fontWeight: 700,
})

const cardNumActive = css({
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  width: '16px',
  height: '16px',
  borderRadius: '999px',
  background: color.brandHover,
  color: color.actionText,
  fontSize: typeScale.xs,
  fontWeight: 700,
  '@media (forced-colors: active)': {
    border: '1px solid Highlight',
    color: 'Highlight',
  },
})

const cardPillDragging = css({
  opacity: 0.3,
  outline: `1px dashed ${color.brand}`,
})

const rightGroup = css({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  gap: '4px',
  // From 960px the controls share one row: only the session chip gives way, and its title keeps the whole text.
  '@media (min-width: 960px)': {
    flexWrap: 'nowrap',
    minWidth: 0,
    '& > *': { flexShrink: 0 },
    '& > [data-studio-session]': { flexShrink: 1 },
  },
})

const sessionChip = css({ display: 'inline-flex', minWidth: 0 })

const pillTrigger = css({
  appearance: 'none',
  margin: 0,
  padding: 0,
  border: 'none',
  background: 'transparent',
  display: 'inline-flex',
  alignItems: 'center',
  gap: '4px',
  borderRadius: '999px',
  cursor: 'pointer',
  '&:focus-visible': { outline: `2px solid ${color.focus}`, outlineOffset: '2px' },
})

const preflightAnchor = css({
  position: 'relative',
  display: 'inline-flex',
  alignItems: 'center',
})

const popoverCard = css({
  position: 'absolute',
  top: 'calc(100% + 8px)',
  right: 0,
  zIndex: zIndex.dropdown,
  width: '340px',
  maxWidth: 'calc(100vw - 32px)',
  display: 'grid',
  gap: '10px',
  padding: '12px 14px',
  borderRadius: '8px',
  background: color.surface,
  border: `1px solid ${color.border}`,
  boxShadow: elevation.lg,
})

const popoverHeader = css({
  display: 'flex',
  alignItems: 'flex-start',
  justifyContent: 'space-between',
  gap: '8px',
  paddingBottom: '8px',
  borderBottom: `1px solid ${color.border}`,
})

const popoverTitleGroup = css({ display: 'grid', gap: '2px' })
const popoverHeaderRight = css({ display: 'inline-flex', alignItems: 'center', gap: '6px' })
const popoverTitle = css({ fontSize: typeScale.sm, fontWeight: 600, color: color.text })
const popoverSub = css({ fontSize: typeScale.xs, color: color.dangerText })

const popoverCloseBtn = css({
  appearance: 'none',
  margin: '-2px -4px 0 0',
  padding: 0,
  width: '24px',
  height: '24px',
  borderRadius: '5px',
  border: 'none',
  background: 'transparent',
  color: color.textSecondary,
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  cursor: 'pointer',
  '&:hover': { background: color.surfaceSubtle, color: color.text },
  '&:focus-visible': { outline: `2px solid ${color.focus}`, outlineOffset: '1px' },
})

const checkList = css({
  listStyle: 'none',
  margin: 0,
  padding: 0,
  display: 'grid',
  gap: '8px',
})

const passItem = css({
  display: 'flex',
  alignItems: 'flex-start',
  gap: '8px',
  fontSize: typeScale.xs,
  lineHeight: 1.4,
  color: color.text,
  '& svg': { flexShrink: 0, marginTop: '1px' },
})

const findingList = css({
  listStyle: 'none',
  margin: 0,
  padding: 0,
  display: 'flex',
  flexDirection: 'column',
  gap: '6px',
  maxHeight: '300px',
  overflowY: 'auto',
})

const findingRow = css({ display: 'grid', flexShrink: 0 })

const findingJumpBtn = css({
  appearance: 'none',
  margin: 0,
  padding: '8px 10px',
  borderRadius: '6px',
  border: `1px solid ${color.border}`,
  background: color.surfaceSubtle,
  fontFamily: 'inherit',
  textAlign: 'left',
  display: 'grid',
  gap: '4px',
  cursor: 'pointer',
  transition: 'border-color 120ms ease, background-color 120ms ease',
  '&:hover': { borderColor: color.brand, background: color.surface },
  '&:focus-visible': { outline: `2px solid ${color.focus}`, outlineOffset: '1px' },
})

const findingTop = css({
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '8px',
})

const findingGo = css({
  display: 'inline-flex',
  alignItems: 'center',
  gap: '2px',
  fontSize: typeScale.xxs,
  fontWeight: 600,
  color: color.brand,
})

const findingMsg = css({ fontSize: typeScale.xs, lineHeight: 1.4, color: color.text })
const findingLoc = css({ fontSize: typeScale.xxs })

const quickFixRow = css({
  display: 'flex',
  justifyContent: 'flex-end',
  marginTop: '4px',
})

const quickFixBtn = css({
  appearance: 'none',
  margin: 0,
  display: 'inline-flex',
  alignItems: 'center',
  gap: '5px',
  padding: '4px 9px',
  borderRadius: '6px',
  border: `1px solid ${color.brand}`,
  background: color.brandTint,
  color: color.brand,
  fontFamily: 'inherit',
  fontSize: typeScale.xs,
  fontWeight: 600,
  cursor: 'pointer',
  transition: 'background-color 120ms ease',
  '&:hover': { background: color.surface },
  '&:focus-visible': { outline: `2px solid ${color.focus}`, outlineOffset: '1px' },
})

const historySub = css({
  fontSize: typeScale.xs,
  color: color.textSecondary,
})

const historyPopoverCard = css({
  position: 'absolute',
  top: 'calc(100% + 8px)',
  right: 0,
  zIndex: zIndex.dropdown,
  width: '360px',
  maxWidth: 'calc(100vw - 32px)',
  display: 'grid',
  gap: '10px',
  padding: '12px 14px',
  borderRadius: '8px',
  background: color.surface,
  border: `1px solid ${color.border}`,
  boxShadow: elevation.lg,
})

const historyList = css({
  listStyle: 'none',
  margin: 0,
  padding: 0,
  display: 'flex',
  flexDirection: 'column',
  gap: '4px',
  maxHeight: '280px',
  overflowY: 'auto',
  overflowX: 'hidden',
})

const historyListItem = css({
  flexShrink: 0,
  minWidth: 0,
})

const historyStepBtn = css({
  appearance: 'none',
  boxSizing: 'border-box',
  margin: 0,
  width: '100%',
  minWidth: 0,
  display: 'flex',
  alignItems: 'flex-start',
  gap: '8px',
  padding: '7px 9px',
  borderRadius: '6px',
  border: `1px solid transparent`,
  background: 'transparent',
  color: color.text,
  font: 'inherit',
  fontSize: typeScale.xs,
  textAlign: 'left',
  cursor: 'pointer',
  '&:hover': { background: color.surfaceSubtle, borderColor: color.border },
  '&:focus-visible': { outline: `2px solid ${color.focus}`, outlineOffset: '1px' },
})

const historyFutureBtn = css({ opacity: 0.72 })

const historyCurrentRow = css({
  boxSizing: 'border-box',
  width: '100%',
  minWidth: 0,
  display: 'flex',
  alignItems: 'flex-start',
  gap: '8px',
  padding: '7px 9px',
  borderRadius: '6px',
  background: color.brandTint,
  color: color.brandHover,
  fontSize: typeScale.xs,
})

const historyEntryContent = css({
  flex: '1 1 0%',
  minWidth: 0,
  display: 'grid',
  gap: '2px',
})

const historyEntryTop = css({
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '8px',
  minWidth: 0,
})

const historyEntryTitle = css({
  fontWeight: 600,
  minWidth: 0,
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
})

const historyMetaRight = css({
  display: 'inline-flex',
  alignItems: 'center',
  gap: '6px',
  flexShrink: 0,
})

const historyCurrentPill = css({
  fontSize: typeScale.xxs,
  fontWeight: 700,
  padding: '1px 6px',
  borderRadius: '999px',
  background: color.surface,
  color: color.brandHover,
  border: `1px solid color-mix(in srgb, ${color.brand} 30%, transparent)`,
})

const historyEntryDetail = css({
  fontSize: typeScale.xxs,
  color: color.textSecondary,
  lineHeight: 1.35,
  wordBreak: 'break-word',
})

const historyStepTag = css({
  flexShrink: 0,
  whiteSpace: 'nowrap',
  fontSize: typeScale.xxs,
  fontWeight: 500,
  color: color.textSecondary,
  fontVariantNumeric: 'tabular-nums',
})

const historyCurrentTag = css({
  flexShrink: 0,
  whiteSpace: 'nowrap',
  fontSize: typeScale.xxs,
  fontWeight: 600,
  color: color.brandHover,
  fontVariantNumeric: 'tabular-nums',
})

const historyDotCurrent = css({
  width: '7px',
  height: '7px',
  marginTop: '5px',
  borderRadius: '999px',
  background: color.brand,
  flexShrink: 0,
})

const historyDotPast = css({
  width: '7px',
  height: '7px',
  marginTop: '5px',
  borderRadius: '999px',
  background: color.borderStrong,
  flexShrink: 0,
})

const historyDotFuture = css({
  width: '7px',
  height: '7px',
  marginTop: '5px',
  borderRadius: '999px',
  border: `1.5px dashed ${color.borderStrong}`,
  flexShrink: 0,
})

const historyFooter = css({
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'flex-end',
  paddingTop: '8px',
  borderTop: `1px solid ${color.border}`,
})
