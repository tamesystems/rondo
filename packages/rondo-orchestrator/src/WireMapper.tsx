import { css, on, ref, type Handle, type RemixNode } from 'remix/component'

import {
  Banner,
  Button,
  color,
  requestRender,
  StatusBadge,
  ToggleButton,
  typeScale,
  zIndex,
} from '@tamesystems/rondo-ui'

import type {
  OrchestrationDocument,
  OrchestrationStepNode,
  StepTransformation,
} from './graph-ir.ts'
import * as SM from './step-mappings-model.ts'
import {
  renderAvailableValuesTable,
  renderStepInputsTable,
  type AvailableValueGroup,
} from './wire-mapper-tables.tsx'
import { collectIterableDataSets, type UpstreamVariableItem } from './wire-mapper.ts'

export interface WireMapperProps {
  readonly doc: OrchestrationDocument
  readonly step: OrchestrationStepNode
  readonly samplePayload?: Readonly<Record<string, unknown>> | undefined
  readonly stepLiveSync?: SM.StepLiveSyncState | undefined
  readonly readOnly?: boolean | undefined
  readonly onUpsertTransformation: (index: number | undefined, tr: StepTransformation) => void
  readonly onRemoveTransformation: (index: number) => void
  readonly onUpdateIterateOver: (iterateOver: string | undefined) => void
}

function renderLoopStrip(
  step: OrchestrationStepNode,
  iterables: readonly UpstreamVariableItem[],
  onUpdateIterateOver: (iterateOver: string | undefined) => void,
): RemixNode {
  if (iterables.length === 0 && !step.iterateOver) {
    return null
  }
  return (
    <div mix={loopBox}>
      <div mix={loopHeader}>
        <span mix={sectionLabel}>Repeat for each row</span>
        {step.iterateOver ? (
          <StatusBadge tone="info" icon="rotate" label={`Loop: ${step.iterateOver}`} />
        ) : (
          <span mix={mutedTiny}>Runs once</span>
        )}
      </div>
      <div mix={chipRow}>
        {iterables.map((item) => {
          const active = step.iterateOver === item.path
          return (
            <ToggleButton
              key={item.path}
              variant="chip"
              size="xs"
              pressed={active}
              onToggle={() => onUpdateIterateOver(active ? undefined : item.path)}
            >
              {item.label}
            </ToggleButton>
          )
        })}
        {step.iterateOver ? (
          <Button variant="ghost" size="sm" onPress={() => onUpdateIterateOver(undefined)}>
            Clear repeat
          </Button>
        ) : null}
      </div>
    </div>
  )
}

interface MeasuredWire {
  readonly key: string
  readonly srcPath: string
  readonly dstIdx: number
  readonly dstTarget: string
  readonly isMissing: boolean
  readonly x1: number
  readonly y1: number
  readonly x2: number
  readonly y2: number
  readonly label: string
}

interface MeasuredWireOverlay {
  readonly width: number
  readonly height: number
  readonly wires: readonly MeasuredWire[]
}

type Row = SM.StepMappingRow
/** Below this mapper width, each step input offers its own source picker. */
const PICKER_BELOW_PX = 680
type WireSources = readonly [readonly SM.AvailableValueItem[], readonly string[], readonly Row[]]
const srcKey = (key: string, miss: boolean) => (miss ? `\0${key}` : key)
const getT = (m: Map<string, HTMLElement>, k: string, i: number) => m.get(k) ?? m.get(String(i))
const MISS_P = { stroke: color.danger, 'stroke-dasharray': '4 4', 'data-missing-wire': 'true' }

function wireSources({ doc, step, stepLiveSync: s, samplePayload }: WireMapperProps): WireSources {
  const items = SM.collectStepAvailableValues(doc, step, s?.availableOutputs ?? [], samplePayload)
  const lIn = s?.status === 'current' || s?.status === 'sample' ? s.stepInputs : undefined
  const m = (r: SM.StepMappingRow) => (r.status === 'missing-source' ? r.source.trim() : '')
  const rows = SM.mergeStepMappingRows(step.transformations, lIn, items)
  return [items, [...new Set(rows.map(m).filter(Boolean))], rows]
}

function collectConnectedWires(
  [items, missing]: WireSources,
  transformations: readonly StepTransformation[],
): readonly {
  readonly srcIdx: number
  readonly srcPath: string
  readonly dstIdx: number
  readonly dstTarget: string
  readonly isMissing: boolean
  readonly label: string
}[] {
  const byKey = new Map<string, readonly [number, string, boolean]>()
  missing.forEach((s, i) => byKey.set(s, [i, s, true]))
  items.forEach((v, i) => {
    if (!v.whereUsable) {
      const e = [missing.length + i, v.path, false] as const
      byKey.set(v.name, byKey.get(v.name) ?? e).set(v.path, e)
    }
  })
  const wires: {
    readonly srcIdx: number
    readonly srcPath: string
    readonly dstIdx: number
    readonly dstTarget: string
    readonly isMissing: boolean
    readonly label: string
  }[] = []
  transformations.forEach((tr, dstIdx) => {
    const hit = byKey.get(tr.source.trim())
    if (hit) {
      const [srcIdx, srcPath, isMissing] = hit
      wires.push({
        srcIdx,
        srcPath,
        dstIdx,
        dstTarget: tr.target,
        isMissing,
        label: `${srcPath} → ${tr.target}`,
      })
    }
  })
  return wires
}

const rowInClip = (el: HTMLElement, y: number) => {
  const c = el.closest('[role="region"]')?.getBoundingClientRect()
  return !c || c.height <= 0 || (y >= c.top && y <= c.bottom)
}

function clampWireSpan(
  panes: readonly [DOMRect, DOMRect] | undefined,
  srcEl: HTMLElement | undefined,
  dstEl: HTMLElement | undefined,
) {
  if (!srcEl || !dstEl) {
    return undefined
  }
  const [srcR, dstR] = [srcEl.getBoundingClientRect(), dstEl.getBoundingClientRect()]
  if (panes ? panes[0].right >= panes[1].left : srcR.right >= dstR.left) {
    return 'stacked' as const
  }
  const [y1, y2] = [srcR.top + srcR.height / 2, dstR.top + dstR.height / 2]
  if (!rowInClip(srcEl, y1) || !rowInClip(dstEl, y2)) {
    return undefined
  }
  const [x1, x2] = [
    panes ? Math.min(srcR.right, panes[0].right) : srcR.right,
    panes ? Math.max(dstR.left, panes[1].left) : dstR.left,
  ]
  return x1 < x2 ? { x1, y1, x2, y2 } : undefined
}

function paneRects(gridEl: HTMLDivElement): readonly [DOMRect, DOMRect] | undefined {
  const [l, r] = [
    gridEl.firstElementChild?.getBoundingClientRect(),
    gridEl.children[2]?.getBoundingClientRect(),
  ]
  return l && r && Math.min(l.width, r.width) > 0 ? [l, r] : undefined
}

function measureDomWires(
  gridEl: HTMLDivElement | undefined,
  sources: WireSources,
  transformations: readonly StepTransformation[],
): MeasuredWireOverlay | undefined {
  if (!gridEl) {
    return undefined
  }
  const gridRect = gridEl.getBoundingClientRect()
  if (gridRect.width <= 0 || gridRect.height <= 0) {
    return undefined
  }
  const panes = paneRects(gridEl)
  const connected = collectConnectedWires(sources, transformations)
  const sourceEls = new Map<string, HTMLElement>()
  for (const el of gridEl.querySelectorAll<HTMLElement>('[data-wire-source]')) {
    const key = el.dataset.wireSource
    if (key) {
      sourceEls.set(srcKey(key, el.hasAttribute('data-missing-source')), el)
    }
  }
  const targetEls = new Map<string, HTMLElement>()
  for (const el of gridEl.querySelectorAll<HTMLElement>('[data-wire-target]')) {
    if (el.dataset.wireTarget) {
      targetEls.set(el.dataset.wireTarget, el)
    }
  }
  const measured: MeasuredWire[] = []
  for (const wire of connected) {
    const span = clampWireSpan(
      panes,
      sourceEls.get(srcKey(wire.srcPath, wire.isMissing)),
      getT(targetEls, wire.dstTarget, wire.dstIdx),
    )
    if (span === 'stacked') {
      return { width: gridRect.width, height: gridRect.height, wires: [] }
    }
    if (!span) {
      continue
    }
    measured.push({
      key: `${wire.srcIdx}-${wire.dstIdx}`,
      srcPath: wire.srcPath,
      dstIdx: wire.dstIdx,
      dstTarget: wire.dstTarget,
      isMissing: wire.isMissing,
      x1: Math.round(span.x1 - gridRect.left),
      y1: Math.round(span.y1 - gridRect.top),
      x2: Math.round(span.x2 - gridRect.left),
      y2: Math.round(span.y2 - gridRect.top),
      label: wire.label,
    })
  }
  return {
    width: Math.round(gridRect.width),
    height: Math.round(gridRect.height),
    wires: measured,
  }
}

function wireOverlaySignature(overlay: MeasuredWireOverlay | undefined): string {
  if (!overlay) {
    return 'none'
  }
  return `${overlay.width}x${overlay.height}:${overlay.wires.map((w) => `${w.key}@${w.x1},${w.y1}-${w.x2},${w.y2}`).join('|')}`
}

function renderBezierWireOverlay(
  sources: WireSources,
  transformations: readonly StepTransformation[],
  measured: MeasuredWireOverlay | undefined,
  activeSource: string | undefined,
  activeTarget: string | undefined,
): RemixNode {
  const hasFocus = activeSource !== undefined || activeTarget !== undefined
  if (measured !== undefined) {
    return (
      <svg
        role="img"
        aria-label={`Visual variable mapping wires (${measured.wires.length} connected)`}
        viewBox={`0 0 ${measured.width} ${measured.height}`}
        mix={wireOverlaySvg}
      >
        {measured.wires.map((w) => {
          const span = Math.max(24, (w.x2 - w.x1) * 0.48)
          const d = `M ${w.x1} ${w.y1} C ${w.x1 + span} ${w.y1}, ${w.x2 - span} ${w.y2}, ${w.x2} ${w.y2}`
          const isHighlighted =
            !hasFocus || w.srcPath === activeSource || w.dstTarget === activeTarget
          const [clr, miss] = w.isMissing ? [color.danger, 'true'] : [color.brand, undefined]
          return (
            <g key={w.key} data-missing-wire={miss} style={{ opacity: isHighlighted ? 1 : 0.22 }}>
              <path
                d={d}
                fill="none"
                {...(w.isMissing ? MISS_P : { stroke: color.brand })}
                stroke-width={hasFocus && isHighlighted ? '2.75' : '1.75'}
                stroke-linecap="round"
              />
              <circle
                cx={w.x1}
                cy={w.y1}
                r={hasFocus && isHighlighted ? '4.5' : '3.5'}
                fill={clr}
                stroke={color.surface}
                stroke-width="1.5"
              />
              <circle
                cx={w.x2}
                cy={w.y2}
                r={hasFocus && isHighlighted ? '4.5' : '3.5'}
                fill={clr}
                stroke={color.surface}
                stroke-width="1.5"
              />
            </g>
          )
        })}
      </svg>
    )
  }
  const connected = collectConnectedWires(sources, transformations)
  const srcCount = sources[1].length + sources[0].length
  const height = Math.max(96, Math.max(srcCount * 36, transformations.length * 98))
  return (
    <div mix={wireSvgCol} aria-hidden={connected.length === 0 ? 'true' : undefined}>
      <svg
        role="img"
        aria-label={`Visual variable mapping wires (${connected.length} connected)`}
        viewBox={`0 0 84 ${height}`}
        mix={wireSvgEl}
        style={{ height: `${height}px` }}
      >
        {connected.map((w, idx) => {
          const y1 = 44 + w.srcIdx * 34
          const y2 = 74 + w.dstIdx * 98
          const d = `M 4 ${y1} C 42 ${y1}, 42 ${y2}, 80 ${y2}`
          const [clr, miss] = w.isMissing ? [color.danger, 'true'] : [color.brand, undefined]
          return (
            <g key={`${w.srcIdx}-${w.dstIdx}-${idx}`} data-missing-wire={miss}>
              <circle cx="4" cy={y1} r="3.5" fill={clr} />
              <path
                d={d}
                fill="none"
                {...(w.isMissing ? MISS_P : { stroke: color.brand })}
                stroke-width="2"
                stroke-linecap="round"
              />
              <circle cx="80" cy={y2} r="3.5" fill={clr} />
            </g>
          )
        })}
      </svg>
    </div>
  )
}

const SRC_Q = 'tr[data-wire-source]:not([data-disabled]):not([data-missing-source])'
const hitEl = (e: Event, q: string) =>
  e.target instanceof Element ? e.target.closest<HTMLElement>(q) : null
const applyRow = (src: string, r: Row, trs: readonly StepTransformation[]) => {
  const tr = r.transformationIndex !== undefined ? trs[r.transformationIndex] : undefined
  const d = r.defaultValue !== undefined ? { defaultValue: r.defaultValue } : {}
  return tr ? { ...tr, source: src } : { source: src, target: r.target, ...d, extra: {} }
}
const mapBtn = (n: number, ro: boolean | undefined, onPress: () => void) => {
  const l = `Map ${n} matching ${n === 1 ? 'name' : 'names'}`
  return !ro && n ? <Button size="sm" variant="secondary" onPress={onPress} children={l} /> : null
}

function isNarrow(grid: HTMLDivElement | undefined): boolean {
  const width = grid?.getBoundingClientRect().width ?? 0
  return width > 0 && width < PICKER_BELOW_PX
}

function pickSource(props: WireMapperProps, r: Row, src: string): void {
  const { step, onUpsertTransformation: up, onRemoveTransformation: rm } = props
  const ti = r.transformationIndex
  if (src !== '' || r.defaultValue !== undefined) {
    up(ti, applyRow(src, r, step.transformations))
  } else if (ti !== undefined) {
    rm(ti)
  }
}

const renderArmedBanner = (source: string, onCancel: () => void) => (
  <div mix={armedBanner}>
    <Banner
      tone="info"
      headline={`Choose a step input for ${source}`}
      action={<Button size="sm" variant="ghost" onPress={onCancel} children="Cancel" />}
    />
  </div>
)

const renderLaneHeader = (title: string, action?: RemixNode) => (
  <div mix={laneHeader}>
    <span mix={sectionLabel}>{title}</span>
    {action}
  </div>
)

/** Interactive split-pane Visual Wire Mapper & DataSet Loop editor for orchestration step inputs. */
export function WireMapper(handle: Handle<WireMapperProps>) {
  let armedSource: string | undefined
  let hoveredSource: string | undefined
  let hoveredTarget: string | undefined
  let dragSource: string | undefined
  let gridEl: HTMLDivElement | undefined
  let measuredOverlay: MeasuredWireOverlay | undefined
  let lastLayoutKey = ''
  let narrow = false
  let latestSources: WireSources = [[], [], []]
  let latestTransformations: readonly StepTransformation[] = []
  const collapsedGroups = new Set<AvailableValueGroup>()
  const onRender = () => requestRender(handle)
  const setArmed = (v?: string) => ((armedSource = v), onRender())
  const onPickSource = (r: Row, src: string) => (pickSource(handle.props, r, src), setArmed())
  const onEsc = on<HTMLDivElement, 'keydown'>('keydown', (e) =>
    e.key === 'Escape' && armedSource
      ? (e.preventDefault(), e.stopPropagation(), setArmed())
      : undefined,
  )
  const onToggleGroup = (g: AvailableValueGroup) => (
    collapsedGroups[collapsedGroups.has(g) ? 'delete' : 'add'](g),
    onRender(),
    handle.queueTask(syncWireGeometry)
  )
  const hl = (s?: string) => ((hoveredSource = s), (hoveredTarget = undefined), onRender())
  const hlT = (r?: Row) => (
    (hoveredTarget = r?.target),
    (hoveredSource = r?.matchedValue?.path ?? (r?.source.trim() || undefined)),
    onRender()
  )
  const connect = (src: string | undefined, r?: Row) => {
    const { readOnly: ro, step: st, onUpsertTransformation: up } = handle.props
    if (!ro && src && r) {
      up(r.transformationIndex, applyRow(src, r, st.transformations))
      setArmed()
    }
  }
  const onDown = on<HTMLDivElement, 'pointerdown'>('pointerdown', (e) => {
    dragSource = handle.props.readOnly ? undefined : hitEl(e, SRC_Q)?.dataset.wireSource
  })
  const onUp = on<HTMLDivElement, 'pointerup'>('pointerup', (e) => {
    const [s, d] = [dragSource, hitEl(e, 'tr[data-wire-target]')?.dataset.wireTarget]
    dragSource = undefined
    connect(s, d ? latestSources[2].find((r) => r.target === d) : undefined)
  })

  const syncWireGeometry = () => {
    const next = measureDomWires(gridEl, latestSources, latestTransformations)
    const nextNarrow = isNarrow(gridEl)
    if (
      nextNarrow !== narrow ||
      wireOverlaySignature(next) !== wireOverlaySignature(measuredOverlay)
    ) {
      narrow = nextNarrow
      measuredOverlay = next
      onRender()
    }
  }

  return () => {
    const {
      doc,
      step,
      samplePayload = {},
      readOnly,
      onUpsertTransformation,
      onRemoveTransformation,
      onUpdateIterateOver,
    } = handle.props
    armedSource = readOnly ? undefined : armedSource
    const sources = wireSources(handle.props)
    const [items, missingSources, rows] = sources
    const iterables = collectIterableDataSets(doc, step.id, samplePayload)
    const matchable = SM.computeMatchingNameMappings(rows, items)
    latestSources = sources
    latestTransformations = step.transformations
    const layoutKey = `${step.id}:${missingSources.join(',')}:${items.map((v) => v.path).join(',')}:${rows.map((r) => `${r.target}=${r.source}`).join(',')}`
    if (layoutKey !== lastLayoutKey) {
      lastLayoutKey = layoutKey
      handle.queueTask(() => syncWireGeometry())
    }
    const onArmSource = (p: string) => setArmed(readOnly || armedSource === p ? undefined : p)
    const av1 = { items, missingSources, collapsedGroups, armedSource, readOnly, onArmSource }
    const av2 = { highlightedSource: hoveredSource, onToggleGroup, onHighlightSource: hl }
    const rm = ({ transformationIndex: i }: Row) =>
      !readOnly && i !== undefined ? onRemoveTransformation(i) : undefined
    const picker = narrow ? { items, onPick: onPickSource } : undefined
    const in1 = { rows, armedSource, highlightedTarget: hoveredTarget, readOnly, picker }
    const in2 = { highlightedSource: hoveredSource ?? armedSource, onRemoveMapping: rm }
    const in3 = { onConnectArmed: (r: Row) => connect(armedSource, r), onHighlightTarget: hlT }
    const map = () => {
      matchable.forEach((m) => onUpsertTransformation(m.transformationIndex, m.transformation))
      setArmed()
    }

    return (
      <div mix={[mapperRoot, onEsc]} aria-label="Visual Wire Mapper">
        {renderLoopStrip(step, iterables, onUpdateIterateOver)}

        {armedSource ? renderArmedBanner(armedSource, () => setArmed()) : null}

        <div
          mix={[
            splitGrid,
            onDown,
            onUp,
            ref((node: HTMLDivElement, signal) => {
              gridEl = node
              const observer = new ResizeObserver(syncWireGeometry)
              observer.observe(node)
              window.addEventListener('resize', syncWireGeometry, { signal })
              handle.queueTask(() => syncWireGeometry())
              signal.addEventListener('abort', () => {
                observer.disconnect()
                if (gridEl === node) {
                  gridEl = undefined
                }
              })
            }),
          ]}
        >
          <div mix={laneList}>
            {renderLaneHeader('Available values')}
            {renderAvailableValuesTable({ ...av1, ...av2 })}
          </div>

          {measuredOverlay !== undefined ? (
            <div aria-hidden="true" mix={wireSpacerCol} />
          ) : (
            renderBezierWireOverlay(
              sources,
              step.transformations,
              undefined,
              hoveredSource ?? armedSource,
              hoveredTarget,
            )
          )}

          <div mix={laneList}>
            {renderLaneHeader('Step inputs', mapBtn(matchable.length, readOnly, map))}
            {renderStepInputsTable({ ...in1, ...in2, ...in3 })}
          </div>

          {measuredOverlay !== undefined
            ? renderBezierWireOverlay(
                sources,
                step.transformations,
                measuredOverlay,
                hoveredSource ?? armedSource,
                hoveredTarget,
              )
            : null}
        </div>
      </div>
    )
  }
}

// Flex, not grid: a sticky grid item cannot leave its own row, so the armed banner would not stick.
const mapperRoot = css({
  display: 'flex',
  flexDirection: 'column',
  gap: '8px',
  minWidth: 0,
  containerType: 'inline-size',
})
const armedBanner = css({
  position: 'sticky',
  top: 0,
  zIndex: zIndex.sticky,
  background: color.surface,
})
const loopBox = css({
  display: 'grid',
  gap: '4px',
  minWidth: 0,
  padding: '8px 12px',
  background: color.surfaceSubtle,
})
const loopHeader = css({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '6px',
  minWidth: 0,
})
const sectionLabel = css({ fontSize: typeScale.xxs, fontWeight: 700, color: color.text })
const mutedTiny = css({
  fontSize: typeScale.xxs,
  color: color.textSecondary,
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
})
const chipRow = css({ display: 'flex', flexWrap: 'wrap', gap: '4px', minWidth: 0 })
const splitGrid = css({
  position: 'relative',
  isolation: 'isolate',
  display: 'grid',
  gap: '8px',
  minWidth: 0,
  '@container (min-width: 720px)': {
    gridTemplateColumns: 'minmax(0, 1fr) 48px minmax(0, 1.55fr)',
    alignItems: 'start',
  },
})
const wireSpacerCol = css({
  display: 'none',
  '@container (min-width: 720px)': {
    display: 'block',
    width: '48px',
  },
})
const wireOverlaySvg = css({
  display: 'none',
  '@container (min-width: 720px)': {
    display: 'block',
    position: 'absolute',
    inset: 0,
    width: '100%',
    height: '100%',
    pointerEvents: 'none',
    overflow: 'visible',
  },
})
const wireSvgCol = css({
  display: 'none',
  '@container (min-width: 720px)': {
    display: 'flex',
    alignItems: 'flex-start',
    justifyContent: 'center',
    paddingTop: '28px',
  },
})
const wireSvgEl = css({
  display: 'block',
  width: '84px',
  overflow: 'visible',
})
const laneHeader = css({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '6px',
  minWidth: 0,
  minHeight: '32px',
})
const laneList = css({ display: 'grid', gap: '4px', minWidth: 0 })
