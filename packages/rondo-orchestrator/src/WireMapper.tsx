import { css, on, ref, type Handle, type RemixNode } from 'remix/component'

import {
  Banner,
  Button,
  color,
  font,
  requestRender,
  StatusBadge,
  TextInput,
  ToggleButton,
  typeScale,
} from '@tamesystems/rondo-ui'

import type {
  OrchestrationDocument,
  OrchestrationStepNode,
  StepTransformation,
} from './graph-ir.ts'
import * as SM from './step-mappings-model.ts'
import { renderAvailableValuesTable, type AvailableValueGroup } from './wire-mapper-tables.tsx'
import {
  collectIterableDataSets,
  computeAutoWireMatches,
  type UpstreamVariableItem,
} from './wire-mapper.ts'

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
          <button type="button" mix={[pillBtn, on('click', () => onUpdateIterateOver(undefined))]}>
            Clear Loop
          </button>
        ) : null}
      </div>
    </div>
  )
}

function formatSourceCaption(sourcePath: string, targetInput: string): string {
  if (!sourcePath) {
    return '(unmapped)'
  }
  return sourcePath === targetInput ? '← same name' : `← ${sourcePath}`
}

function renderTargetRow(options: {
  readonly tr: StepTransformation
  readonly idx: number
  readonly armedSource: string | undefined
  readonly activeWire: boolean
  readonly onHoverTarget: (sourcePath: string | undefined, idx: number | undefined) => void
  readonly onWireArmed: (idx: number) => void
  readonly onUpsert: WireMapperProps['onUpsertTransformation']
  readonly onRemove: WireMapperProps['onRemoveTransformation']
}): RemixNode {
  const { tr, idx, armedSource, activeWire, onHoverTarget, onWireArmed, onUpsert, onRemove } =
    options
  const srcPath = tr.source.trim()
  const sourceCaption = formatSourceCaption(srcPath, tr.target)
  return (
    <div
      key={`${tr.target}-${idx}`}
      data-wire-target={String(idx)}
      mix={[
        targetCard,
        ...(armedSource || activeWire ? [targetCardReady] : []),
        on('mouseenter', () => onHoverTarget(srcPath || undefined, idx)),
        on('mouseleave', () => onHoverTarget(undefined, undefined)),
      ]}
    >
      <div mix={targetTop}>
        <TextInput
          ariaLabel={`Target input name ${idx + 1}`}
          size="xs"
          monospace
          value={tr.target}
          onChange={(nextVal) => onUpsert(idx, { ...tr, target: nextVal })}
        />
        {armedSource ? (
          <button
            type="button"
            title={`Wire ${armedSource} into ${tr.target}`}
            mix={[wireConnectBtn, on('click', () => onWireArmed(idx))]}
          >
            ← Wire {armedSource}
          </button>
        ) : (
          <button
            type="button"
            aria-label={`Remove mapping ${tr.target}`}
            title={`Remove ${tr.target}`}
            mix={[miniRemoveBtn, on('click', () => onRemove(idx))]}
          >
            ×
          </button>
        )}
      </div>
      <div mix={wireRow}>
        <code mix={[sourceTag, !srcPath ? sourceTagUnmapped : undefined]}>{sourceCaption}</code>
      </div>
    </div>
  )
}

interface MeasuredWire {
  readonly key: string
  readonly srcPath: string
  readonly dstIdx: number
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

type WireSources = readonly [readonly SM.AvailableValueItem[], readonly string[]]
const srcKey = (key: string, miss: boolean) => (miss ? `\0${key}` : key)
const getT = (m: Map<string, HTMLElement>, k: string, i: number) => m.get(k) ?? m.get(String(i))
const MISS_P = { stroke: color.danger, 'stroke-dasharray': '4 4', 'data-missing-wire': 'true' }

function wireSources({ doc, step, stepLiveSync: s, samplePayload }: WireMapperProps): WireSources {
  const items = SM.collectStepAvailableValues(doc, step, s?.availableOutputs ?? [], samplePayload)
  const lIn = s?.status === 'current' || s?.status === 'sample' ? s.stepInputs : undefined
  const m = (r: SM.StepMappingRow) => (r.status === 'missing-source' ? r.source.trim() : '')
  const rows = SM.mergeStepMappingRows(step.transformations, lIn, items)
  return [items, [...new Set(rows.map(m).filter(Boolean))]]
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
    const srcEl = sourceEls.get(srcKey(wire.srcPath, wire.isMissing))
    const dstEl = getT(targetEls, wire.dstTarget, wire.dstIdx)
    if (!srcEl || !dstEl) {
      continue
    }
    const srcRect = srcEl.getBoundingClientRect()
    const dstRect = dstEl.getBoundingClientRect()
    // Only draw horizontal wires when the two columns are side by side.
    if (srcRect.right >= dstRect.left) {
      return { width: gridRect.width, height: gridRect.height, wires: [] }
    }
    measured.push({
      key: `${wire.srcIdx}-${wire.dstIdx}`,
      srcPath: wire.srcPath,
      dstIdx: wire.dstIdx,
      isMissing: wire.isMissing,
      x1: Math.round(srcRect.right - gridRect.left),
      y1: Math.round(srcRect.top + srcRect.height / 2 - gridRect.top),
      x2: Math.round(dstRect.left - gridRect.left),
      y2: Math.round(dstRect.top + dstRect.height / 2 - gridRect.top),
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
  activeTargetIdx: number | undefined,
): RemixNode {
  const hasFocus = activeSource !== undefined || activeTargetIdx !== undefined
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
            !hasFocus || w.srcPath === activeSource || w.dstIdx === activeTargetIdx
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

function renderTargetColumn(options: {
  readonly step: OrchestrationStepNode
  readonly sources: WireSources
  readonly autoMatches: ReturnType<typeof computeAutoWireMatches>
  readonly armedSource: string | undefined
  readonly activeSource: string | undefined
  readonly activeTargetIdx: number | undefined
  readonly onHoverTarget: (sourcePath: string | undefined, idx: number | undefined) => void
  readonly onUpsertTransformation: WireMapperProps['onUpsertTransformation']
  readonly onRemoveTransformation: WireMapperProps['onRemoveTransformation']
  readonly onClearArmed: () => void
}): RemixNode {
  const {
    step,
    sources,
    autoMatches,
    armedSource,
    activeSource,
    activeTargetIdx,
    onHoverTarget,
    onUpsertTransformation,
    onRemoveTransformation,
    onClearArmed,
  } = options
  return (
    <div mix={laneBox}>
      <div mix={laneHeader}>
        <span mix={sectionLabel}>Step Inputs ({step.transformations.length})</span>
        <div mix={chipRow}>
          {autoMatches.length > 0 ? (
            <Button
              size="sm"
              variant="secondary"
              onPress={() => {
                for (const m of autoMatches) {
                  onUpsertTransformation(m.index, m.next)
                }
                onClearArmed()
              }}
            >
              Auto-Wire ({autoMatches.length})
            </Button>
          ) : null}
          <Button
            size="sm"
            variant="ghost"
            onPress={() => {
              const source = armedSource ?? sources[0].find((v) => !v.whereUsable)?.path ?? ''
              onUpsertTransformation(undefined, {
                target: `Input_${step.transformations.length + 1}`,
                source,
                extra: {},
              })
              onClearArmed()
            }}
          >
            + Wire Input
          </Button>
        </div>
      </div>
      {step.transformations.length === 0 ? (
        <div mix={mutedTiny}>Click an upstream output and press + Wire Input.</div>
      ) : (
        <div mix={laneList}>
          {(() => {
            const sourceOrder = new Map(sources[0].map((s, order) => [s.path, order]))
            const ordered = step.transformations
              .map((tr, idx) => ({
                tr,
                idx,
                srcOrder: sourceOrder.get(tr.source.trim()) ?? Number.MAX_SAFE_INTEGER,
              }))
              .sort((a, b) => a.srcOrder - b.srcOrder || a.idx - b.idx)
            return ordered.map(({ tr, idx }) => {
              const parsedSrc = tr.source.trim()
              const activeWire =
                activeTargetIdx === idx ||
                (activeSource !== undefined && parsedSrc === activeSource)
              return renderTargetRow({
                tr,
                idx,
                armedSource,
                activeWire,
                onHoverTarget,
                onWireArmed: (targetIdx) => {
                  if (!armedSource) {
                    return
                  }
                  const current = step.transformations[targetIdx]
                  if (!current) {
                    return
                  }
                  onUpsertTransformation(targetIdx, { ...current, source: armedSource })
                  onClearArmed()
                },
                onUpsert: onUpsertTransformation,
                onRemove: onRemoveTransformation,
              })
            })
          })()}
        </div>
      )}
    </div>
  )
}

/** Interactive split-pane Visual Wire Mapper & DataSet Loop editor for orchestration step inputs. */
export function WireMapper(handle: Handle<WireMapperProps>) {
  let armedSource: string | undefined
  let hoveredSource: string | undefined
  let hoveredTargetIdx: number | undefined
  let gridEl: HTMLDivElement | undefined
  let measuredOverlay: MeasuredWireOverlay | undefined
  let lastLayoutKey = ''
  let latestSources: WireSources = [[], []]
  let latestTransformations: readonly StepTransformation[] = []
  const collapsedGroups = new Set<AvailableValueGroup>()
  const onRender = () => requestRender(handle)
  const setArmed = (v?: string) => ((armedSource = v), onRender())
  const onEsc = on<HTMLDivElement, 'keydown'>('keydown', (e) =>
    e.key === 'Escape' && armedSource
      ? (e.preventDefault(), e.stopPropagation(), setArmed())
      : undefined,
  )
  const cancel = <Button size="sm" variant="ghost" onPress={() => setArmed()} children="Cancel" />
  const onToggleGroup = (g: AvailableValueGroup) => (
    collapsedGroups[collapsedGroups.has(g) ? 'delete' : 'add'](g),
    onRender(),
    handle.queueTask(syncWireGeometry)
  )
  const hl = (s?: string) => ((hoveredSource = s), (hoveredTargetIdx = undefined), onRender())

  const syncWireGeometry = () => {
    const next = measureDomWires(gridEl, latestSources, latestTransformations)
    if (wireOverlaySignature(next) !== wireOverlaySignature(measuredOverlay)) {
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
    const [items, missingSources] = sources
    const iterables = collectIterableDataSets(doc, step.id, samplePayload)
    const autoMatches = computeAutoWireMatches(doc, step)
    latestSources = sources
    latestTransformations = step.transformations
    const layoutKey = `${step.id}:${missingSources.join(',')}:${items.map((v) => v.path).join(',')}:${step.transformations.map((t) => `${t.target}=${t.source}`).join(',')}`
    if (layoutKey !== lastLayoutKey) {
      lastLayoutKey = layoutKey
      handle.queueTask(() => syncWireGeometry())
    }
    const onArmSource = (p: string) => setArmed(readOnly || armedSource === p ? undefined : p)
    const av1 = { items, missingSources, collapsedGroups, armedSource, readOnly, onArmSource }
    const av2 = { highlightedSource: hoveredSource, onToggleGroup, onHighlightSource: hl }

    return (
      <div mix={[mapperRoot, onEsc]} aria-label="Visual Wire Mapper">
        {renderLoopStrip(step, iterables, onUpdateIterateOver)}

        {armedSource ? (
          <Banner tone="info" headline={`Choose a step input for ${armedSource}`} action={cancel} />
        ) : null}

        <div
          mix={[
            splitGrid,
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
            <span mix={sectionLabel}>Available values</span>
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
              hoveredTargetIdx,
            )
          )}

          {renderTargetColumn({
            step,
            sources,
            autoMatches,
            armedSource,
            activeSource: hoveredSource ?? armedSource,
            activeTargetIdx: hoveredTargetIdx,
            onHoverTarget: (src, idx) => {
              const hit = items.find((v) => !v.whereUsable && (v.path === src || v.name === src))
              hoveredSource = hit?.path ?? src
              hoveredTargetIdx = idx
              onRender()
            },
            onUpsertTransformation,
            onRemoveTransformation,
            onClearArmed: () => {
              armedSource = undefined
              onRender()
            },
          })}

          {measuredOverlay !== undefined
            ? renderBezierWireOverlay(
                sources,
                step.transformations,
                measuredOverlay,
                hoveredSource ?? armedSource,
                hoveredTargetIdx,
              )
            : null}
        </div>
      </div>
    )
  }
}

const mapperRoot = css({ display: 'grid', gap: '8px', minWidth: 0, containerType: 'inline-size' })
const loopBox = css({
  display: 'grid',
  gap: '5px',
  minWidth: 0,
  padding: '7px 8px',
  borderRadius: '6px',
  border: `1px solid ${color.border}`,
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
const pillBtn = css({
  appearance: 'none',
  padding: '2px 7px',
  borderRadius: '999px',
  border: `1px solid ${color.border}`,
  background: color.surface,
  color: color.textSecondary,
  fontSize: typeScale.xxs,
  fontFamily: font.mono,
  cursor: 'pointer',
  '&:hover': { borderColor: color.brand, color: color.brand },
  '&:focus-visible': { outline: `2px solid ${color.focus}`, outlineOffset: '1px' },
})
const splitGrid = css({
  position: 'relative',
  display: 'grid',
  gap: '8px',
  minWidth: 0,
  '@container (min-width: 720px)': {
    gridTemplateColumns: 'minmax(0, 1fr) 84px minmax(0, 1.25fr)',
    alignItems: 'start',
  },
})
const wireSpacerCol = css({
  display: 'none',
  '@container (min-width: 720px)': {
    display: 'block',
    width: '84px',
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
const laneBox = css({
  display: 'grid',
  gap: '5px',
  minWidth: 0,
  padding: '7px 8px',
  borderRadius: '6px',
  border: `1px solid ${color.border}`,
  background: color.surface,
  overflow: 'hidden',
})
const laneHeader = css({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '6px',
  minWidth: 0,
  minHeight: '28px',
})
const laneList = css({ display: 'grid', gap: '4px', minWidth: 0 })
const targetCard = css({
  display: 'grid',
  gap: '4px',
  minWidth: 0,
  padding: '6px 7px',
  borderRadius: '6px',
  border: `1px solid ${color.border}`,
  background: color.surfaceSubtle,
  overflow: 'hidden',
})
const targetCardReady = css({
  borderColor: color.brand,
  background: color.brandTint,
})
const targetTop = css({
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '4px',
  minWidth: 0,
})
const wireConnectBtn = css({
  appearance: 'none',
  flexShrink: 0,
  maxWidth: '116px',
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  padding: '2px 6px',
  borderRadius: '4px',
  border: `1px solid ${color.brand}`,
  background: color.brand,
  color: color.surface,
  fontSize: typeScale.xxs,
  fontWeight: 700,
  cursor: 'pointer',
  whiteSpace: 'nowrap',
  fontFamily: 'inherit',
  '&:focus-visible': { outline: `2px solid ${color.focus}`, outlineOffset: '1px' },
})
const miniRemoveBtn = css({
  appearance: 'none',
  flexShrink: 0,
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  width: '26px',
  height: '26px',
  padding: 0,
  borderRadius: '4px',
  border: `1px solid ${color.border}`,
  background: color.surface,
  color: color.textSecondary,
  fontSize: typeScale.sm,
  fontWeight: 700,
  cursor: 'pointer',
  '&:hover': { background: color.dangerTint, borderColor: color.danger, color: color.danger },
  '&:focus-visible': {
    outline: `2px solid ${color.focus}`,
    outlineOffset: '1px',
    color: color.danger,
  },
  '@media (max-width: 679px)': {
    width: '36px',
    height: '36px',
  },
})
const wireRow = css({
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '6px',
  minWidth: 0,
  '@media (max-width: 679px)': {
    flexWrap: 'wrap',
  },
})
const sourceTag = css({
  fontFamily: font.mono,
  fontSize: typeScale.xxs,
  minWidth: 0,
  flex: '1 1 0',
  padding: '1px 0',
  color: color.textSecondary,
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
  '@media (max-width: 679px)': {
    flex: '1 1 100%',
  },
})
const sourceTagUnmapped = css({
  color: color.textSecondary,
  fontStyle: 'italic',
})
