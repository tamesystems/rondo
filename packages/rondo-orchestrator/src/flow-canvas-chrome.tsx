import { on, ref, type RemixNode } from 'remix/component'
import {
  color,
  Icon,
  plural,
  SegmentedControl,
  StatusBadge,
  TextInput,
  ToggleButton,
  Tooltip,
  tone as tones,
} from '@tamesystems/rondo-ui'

import {
  CANVAS_SELECTION_END,
  CANVAS_SELECTION_START,
  type CanvasSelection,
} from './canvas-command.ts'
import { buildEndOutputsTree } from './end-inspector-model.ts'
import { traceVariableLineage } from './explorer.ts'
import {
  analysisRow,
  analysisStrip,
  canvasHeaderBox,
  cardMiniBtn,
  lineageLabel,
  lineageRibbon,
  metaMuted,
  noShrink,
  pillHideNarrow,
  pillHideTight,
  pillKeep,
  pillMoreNarrow,
  pillMoreTight,
  searchField,
  searchGroup,
  shrinkBadge,
  statChip,
  summaryPill,
  terminalBody,
  terminalGlyph,
  terminalNode,
  terminalNodeSelected,
  terminalTitle,
  traceInputsBtn,
  varChipActive,
  varChipClear,
  varChipCount,
  zoomTargets,
} from './flow-canvas-styles.ts'
import {
  missingOutputsLabel,
  nodeElement,
  type CanvasInteractionState,
  type CardPill,
  type FlowCanvasProps,
  type StepRenderContext,
} from './flow-canvas-types.ts'
import { stepZoom, zoomTo, zoomToFit, zoomToSelection } from './flow-canvas-zoom.ts'
import type { LayoutResult } from './flow-layout.ts'
import { nodeRefEquals, type NodeRef } from './flow-tree.ts'
import {
  extractEffectiveOrchestrationOutputs,
  type OrchestrationDocument,
  type OrchestrationStepNode,
} from './graph-ir.ts'
import { formatScenarioTotal, type OrchestrationGraphAnalysis } from './stately-graph.ts'
import type { StepKey } from './step-index.ts'

export function renderCanvasHeader(options: {
  readonly props: FlowCanvasProps
  readonly ui: CanvasInteractionState
  readonly searchMatches: readonly StepKey[]
  readonly layout: LayoutResult
  readonly selection: CanvasSelection
  readonly keyOf: (step: OrchestrationStepNode) => StepKey | undefined
  readonly onRender: () => void
}): RemixNode {
  const { props, ui, searchMatches, layout, selection, keyOf, onRender } = options
  const {
    doc,
    analysis,
    activeTraceStepKeys,
    highlightedVariable,
    onSelectVariable,
    onClearDryRunTrace,
  } = props
  return (
    <div mix={canvasHeaderBox}>
      {renderAnalysisStrip({
        inputCount: doc.inputs.length,
        traceRibbonOpen: ui.traceRibbonOpen,
        onToggleTraceRibbon: () => {
          ui.traceRibbonOpen = !ui.traceRibbonOpen
          onRender()
        },
        analysis,
        highlightedVariable,
        hasDryRunTrace: (activeTraceStepKeys?.size ?? 0) > 0,
        zoom: ui.zoom,
        search: renderStepSearch(ui, searchMatches, onRender),
        notice: props.toolbarNotice,
        onChangeZoom: (next) => {
          zoomTo(ui, next)
          onRender()
        },
        onFitZoom: () => {
          zoomToFit(ui, layout)
          onRender()
        },
        onFitSelection:
          selection.kind === 'none'
            ? undefined
            : () => {
                zoomToSelection(ui, layout, selection)
                onRender()
              },
        onSelectVariable,
        onClearDryRunTrace,
      })}
      {renderVariableLineageRibbon(
        doc,
        highlightedVariable,
        ui.traceRibbonOpen,
        keyOf,
        onSelectVariable,
      )}
    </div>
  )
}

export function renderVariableLineageRibbon(
  doc: OrchestrationDocument,
  highlightedVariable: string | undefined,
  expanded: boolean,
  stepKeyOf: (step: OrchestrationStepNode) => StepKey | undefined,
  onSelectVariable?: (variableName: string | undefined) => void,
): RemixNode {
  if (doc.inputs.length === 0 || (!expanded && highlightedVariable === undefined)) {
    return null
  }
  const lineage = traceVariableLineage(doc, stepKeyOf)
  const countByVar = new Map(lineage.map((l) => [l.variableName, l.consumers.length]))
  return (
    <div mix={lineageRibbon} aria-label="Trace orchestration inputs across steps">
      <span mix={lineageLabel}>Trace input:</span>
      {doc.inputs.map((inp) => {
        const active = highlightedVariable === inp.name
        const count = countByVar.get(inp.name) ?? 0
        return (
          <ToggleButton
            key={inp.name}
            variant="chip"
            size="xs"
            pressed={active}
            onToggle={() => onSelectVariable?.(active ? undefined : inp.name)}
          >
            <span>
              {inp.name}
              {inp.required ? '*' : ''}
            </span>
            <span mix={varChipCount}>{count}</span>
          </ToggleButton>
        )
      })}
    </div>
  )
}

const exactPaths = (total: bigint) =>
  `${formatScenarioTotal(total)} ${total === 1n ? 'path' : 'paths'}`

export function renderAnalysisStrip(options: {
  readonly inputCount: number
  readonly traceRibbonOpen: boolean
  readonly onToggleTraceRibbon: () => void
  readonly analysis: OrchestrationGraphAnalysis
  readonly highlightedVariable: string | undefined
  readonly hasDryRunTrace: boolean
  readonly zoom: number
  readonly search: RemixNode
  readonly notice: RemixNode
  readonly onChangeZoom: (next: number) => void
  readonly onFitZoom: () => void
  readonly onFitSelection: (() => void) | undefined
  readonly onSelectVariable?: ((variableName: string | undefined) => void) | undefined
  readonly onClearDryRunTrace?: (() => void) | undefined
}): RemixNode {
  const {
    inputCount,
    traceRibbonOpen,
    onToggleTraceRibbon,
    analysis,
    highlightedVariable,
    hasDryRunTrace,
    zoom,
    onChangeZoom,
    onSelectVariable,
    onClearDryRunTrace,
  } = options
  const [zoomOut, zoomIn] = [stepZoom(zoom, -1), stepZoom(zoom, 1)]
  const traceExpanded = traceRibbonOpen || highlightedVariable !== undefined
  return (
    <div mix={analysisStrip}>
      <div mix={analysisRow}>
        {!analysis.isAcyclic ? (
          <StatusBadge tone="danger" icon="xCircle" label={plural(analysis.cycleCount, 'cycle')} />
        ) : null}
        <span
          mix={statChip}
          title={
            analysis.executionScenarioCount.kind === 'exact'
              ? `Steps: ${Math.max(0, analysis.graph.nodes.length - 2)} · Edges: ${analysis.graph.edges.length} · Possible paths: ${formatScenarioTotal(analysis.executionScenarioCount.total)}`
              : `Steps: ${Math.max(0, analysis.graph.nodes.length - 2)} · Edges: ${analysis.graph.edges.length} · Loops not counted`
          }
        >
          <strong>{plural(Math.max(0, analysis.graph.nodes.length - 2), 'step')}</strong> ·{' '}
          {analysis.executionScenarioCount.kind === 'exact' ? (
            <strong>{exactPaths(analysis.executionScenarioCount.total)}</strong>
          ) : (
            <>loops not counted</>
          )}
        </span>
        {analysis.unreachableStepIds.length > 0 ? (
          <StatusBadge
            tone="warning"
            icon="alert"
            label={plural(analysis.unreachableStepIds.length, 'unreachable step')}
          />
        ) : null}
        {inputCount > 0 ? (
          <button
            type="button"
            aria-expanded={traceExpanded}
            mix={[
              traceInputsBtn,
              ...(traceExpanded ? [varChipActive] : []),
              on('click', onToggleTraceRibbon),
            ]}
          >
            <span>{`Inputs (${inputCount})`}</span>
            <Icon name={traceExpanded ? 'chevronDown' : 'chevronRight'} size={12} />
          </button>
        ) : null}
        {options.search}
      </div>
      {options.notice}
      <div mix={[analysisRow, noShrink, zoomTargets]}>
        {hasDryRunTrace && onClearDryRunTrace ? (
          <button type="button" mix={[varChipClear, on('click', onClearDryRunTrace)]}>
            Dry-Run Traced · Clear ×
          </button>
        ) : null}
        {highlightedVariable ? (
          <button
            type="button"
            mix={[varChipClear, on('click', () => onSelectVariable?.(undefined))]}
          >
            Tracing {highlightedVariable} · Clear ×
          </button>
        ) : null}
        <SegmentedControl<'out' | 'now' | 'in'>
          ariaLabel="Flow canvas zoom"
          size="xs"
          value="now"
          options={[
            { value: 'out', label: `${zoomOut}%`, title: 'Zoom out', disabled: zoomOut === zoom },
            { value: 'now', label: `${zoom}%`, title: 'Current zoom' },
            { value: 'in', label: `${zoomIn}%`, title: 'Zoom in', disabled: zoomIn === zoom },
          ]}
          onChange={(next) => onChangeZoom(next === 'out' ? zoomOut : zoomIn)}
        />
        <Tooltip label="Fit the flow to the canvas width" align="end">
          <button type="button" mix={[cardMiniBtn, on('click', options.onFitZoom)]}>
            Fit
          </button>
        </Tooltip>
        <Tooltip label="Fit selection" align="end">
          <button
            type="button"
            aria-label="Fit selection"
            disabled={options.onFitSelection === undefined}
            mix={[cardMiniBtn, on('click', () => options.onFitSelection?.())]}
          >
            <Icon name="maximize" size={12} />
          </button>
        </Tooltip>
      </div>
    </div>
  )
}

export function renderStepSearch(
  ui: CanvasInteractionState,
  matches: readonly StepKey[],
  onRender: () => void,
): RemixNode {
  const position = ui.searchCurrent === undefined ? -1 : matches.indexOf(ui.searchCurrent)
  const jump = (delta: 1 | -1): void => {
    const from = position === -1 && delta === -1 ? 0 : position
    const key = matches[(from + delta + matches.length) % matches.length]
    if (key === undefined) {
      return
    }
    const node: NodeRef = { kind: 'step', key }
    ui.searchCurrent = key
    ui.focusedNode = node
    onRender()
    const card = nodeElement(ui.canvasEl, node)
    card?.focus({ preventScroll: true })
    card?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }
  const nav = ui.searchQuery.trim() === '' ? [] : (['Previous match', 'Next match'] as const)
  return (
    <span mix={searchGroup}>
      <span mix={searchField}>
        <TextInput
          type="search"
          size="xs"
          ariaLabel="Find a step"
          placeholder="Find a step"
          value={ui.searchQuery}
          onChange={(next) => {
            ui.searchQuery = next
            ui.searchCurrent = undefined
            onRender()
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault()
              event.stopPropagation()
              jump(event.shiftKey ? -1 : 1)
            }
          }}
        />
      </span>
      {ui.searchQuery.trim() === '' ? null : (
        <span mix={statChip} data-step-search-count="true" aria-live="polite">
          {`${position + 1}/${matches.length}`}
        </span>
      )}
      {nav.map((label) => (
        <button
          key={label}
          type="button"
          aria-label={label}
          title={label}
          disabled={matches.length === 0}
          mix={[cardMiniBtn, on('click', () => jump(label === 'Next match' ? 1 : -1))]}
        >
          {label === 'Next match' ? '↓' : '↑'}
        </button>
      ))}
    </span>
  )
}

function startPills(doc: OrchestrationDocument): readonly string[] {
  const r = doc.rawSnapshot
  const required = doc.inputs.filter((input) => input.required === true).length
  const arrays = doc.inputs.filter(
    (i) => Array.isArray(i.extra['array']) && i.extra['array'].length,
  ).length
  const schedule = r['scheduleUDOName']
  return [
    ...(doc.inputs.length > 0 ? [plural(doc.inputs.length, 'input')] : []),
    ...(required > 0 ? [plural(required, { one: 'required', other: 'required' })] : []),
    ...(arrays > 0 ? [plural(arrays, 'array')] : []),
    ...(doc.stateful === true ? ['Stateful'] : []),
    ...(typeof schedule === 'string' && schedule !== '' ? ['Scheduled'] : []),
    ...(r['monitorOnStart'] === true ? ['Monitored'] : []),
  ]
}

function endPills(doc: OrchestrationDocument): readonly string[] {
  const outputs = extractEffectiveOrchestrationOutputs(doc).length
  const hasScr =
    typeof doc.rawSnapshot['groovyOutputScript'] === 'string' &&
    doc.rawSnapshot['groovyOutputScript'].trim() !== ''
  return [...(outputs > 0 ? [plural(outputs, 'output')] : []), ...(hasScr ? ['Output script'] : [])]
}

/** A fold pill counts what it hides, so it stays short enough to never clip. */
const foldLabel = (hidden: readonly unknown[]): string => `+${hidden.length} more`

/** A toned pill is tinted and carries an icon, so its status never rests on colour alone. */
function renderPill(pill: CardPill, fold: boolean): RemixNode {
  const tint = pill.tone && { background: tones[pill.tone].bg, color: tones[pill.tone].fg }
  return (
    <span
      key={pill.label}
      {...(fold ? { 'data-pill-more': 'true' } : { 'data-pill-no-clip': 'true' })}
      title={pill.title ?? pill.label}
      aria-label={fold ? pill.title : undefined}
      style={tint}
      mix={[summaryPill, pillKeep]}
    >
      {pill.tone ? (
        <Icon
          name={pill.tone === 'info' ? 'info' : 'alert'}
          size={12}
          color={tones[pill.tone].icon}
        />
      ) : null}
      {pill.label}
    </span>
  )
}

/** Shown pills never truncate: those past the estimated line fold into one pill that counts them. */
export function renderFoldedPills(pills: readonly CardPill[], width: number, lead = 0): RemixNode {
  let used = lead
  let shown = 0
  for (const [index, pill] of pills.entries()) {
    const size = pill.label.length * 6.5 + (pill.tone ? 44 : 24)
    const reserve = index + 1 < pills.length ? 80 : 0
    if (shown > 0 && used + size + reserve > width) {
      break
    }
    // Pills that do not fit beside the component name wrap onto their own line.
    used = shown === 0 && used + size + reserve > width ? size : used + size
    shown += 1
  }
  const folded = pills.slice(shown)
  // The fold pill takes the strongest tone it hides.
  const tone = (['danger', 'warning'] as const).find((t) => folded.some((p) => p.tone === t))
  const title = folded.map((pill) => pill.label).join(', ')
  return (
    <>
      {pills.slice(0, shown).map((pill) => renderPill(pill, false))}
      {folded.length > 0 ? renderPill({ label: foldLabel(folded), tone, title }, true) : null}
    </>
  )
}

function renderTerminalPills(pills: readonly string[], missing: number, emptyLine: string) {
  // A 220px stadium holds one pill beside the title, and the missing badge takes that whole place.
  const tight = missing > 0 ? 0 : 1
  return (
    <>
      {missing > 0 ? (
        <span mix={shrinkBadge}>
          <StatusBadge tone="danger" icon="alert" label={missingOutputsLabel(missing)} />
        </span>
      ) : null}
      {pills.map((pill, idx) => (
        <span
          key={pill}
          data-pill-no-clip="true"
          mix={[
            summaryPill,
            noShrink,
            ...(idx >= 2 ? [pillHideNarrow] : []),
            ...(idx >= tight ? [pillHideTight] : []),
          ]}
        >
          {pill}
        </span>
      ))}
      {pills.length > 2 ? (
        <span mix={[summaryPill, noShrink, pillMoreNarrow]} aria-hidden="true">
          {foldLabel(pills.slice(2))}
        </span>
      ) : null}
      {pills.length > tight && missing === 0 ? (
        <span mix={[summaryPill, noShrink, pillMoreTight]} aria-hidden="true">
          {foldLabel(pills.slice(tight))}
        </span>
      ) : null}
      {pills.length === 0 && missing === 0 ? <span mix={metaMuted}>{emptyLine}</span> : null}
    </>
  )
}

export function renderTerminalNode(
  kind: 'start' | 'end',
  doc: OrchestrationDocument,
  ctx: StepRenderContext,
): RemixNode {
  const isStart = kind === 'start'
  const title = isStart ? 'Start' : 'End'
  const pills = isStart ? startPills(doc) : endPills(doc)
  const missing = isStart ? 0 : buildEndOutputsTree(doc).missingCount
  const emptyLine = isStart ? 'Takes no inputs' : 'No outputs selected'
  const all = [...(missing > 0 ? [missingOutputsLabel(missing)] : []), ...pills]
  const label = [title, ...(all.length > 0 ? all : [emptyLine])].join(', ')
  const selected = ctx.selection.kind === kind
  const nodeRef: NodeRef = { kind }
  return (
    <article
      data-flow-node={kind}
      aria-label={label}
      tabIndex={nodeRefEquals(ctx.focusedNode, nodeRef) ? 0 : -1}
      mix={[
        terminalNode,
        ...(selected ? [terminalNodeSelected] : []),
        ref((node: HTMLElement) => {
          if (isStart && ctx.ui.autoFocusStart) {
            ctx.ui.autoFocusStart = false
            node.focus()
          }
        }),
        on('focus', () => {
          if (!nodeRefEquals(ctx.ui.focusedNode, nodeRef)) {
            ctx.ui.focusedNode = nodeRef
            if (ctx.ui.dragSession === undefined) {
              ctx.onRender()
            } else {
              ctx.ui.focusDirtyDuringDrag = true
            }
          }
        }),
        // A click lands on the toggle; keep keyboard focus on the node so arrows keep working.
        on('click', (ev) => ev.currentTarget.focus()),
      ]}
    >
      <ToggleButton
        variant="bare"
        tabIndex={-1}
        pressed={selected}
        ariaLabel={label}
        onToggle={() => ctx.select(isStart ? CANVAS_SELECTION_START : CANVAS_SELECTION_END)}
      >
        <span mix={terminalBody}>
          <span mix={terminalGlyph}>
            <Icon name={isStart ? 'play' : 'checkCircle'} size={13} color={color.brand} />
          </span>
          <span mix={terminalTitle}>{title}</span>
          {renderTerminalPills(pills, missing, emptyLine)}
        </span>
      </ToggleButton>
    </article>
  )
}
