import { css, on, ref, type Handle, type RemixNode } from 'remix/component'

import {
  Button,
  color,
  font,
  requestRender,
  Select,
  StatusBadge,
  TextInput,
  typeScale,
} from '@tamesystems/rondo-ui'

import type {
  OrchestrationDocument,
  OrchestrationStepNode,
  StepTransformation,
} from './graph-ir.ts'
import {
  collectIterableDataSets,
  collectUpstreamCatalog,
  computeAutoWireMatches,
  formatWireExpression,
  parseWireExpression,
  previewWireMapping,
  type UpstreamVariableItem,
  type WireTransformKind,
} from './wire-mapper.ts'

export interface WireMapperProps {
  readonly doc: OrchestrationDocument
  readonly step: OrchestrationStepNode
  readonly samplePayload?: Readonly<Record<string, unknown>> | undefined
  readonly onUpsertTransformation: (
    stepId: string,
    index: number | undefined,
    tr: StepTransformation,
  ) => void
  readonly onRemoveTransformation: (stepId: string, index: number) => void
  readonly onUpdateIterateOver: (stepId: string, iterateOver: string | undefined) => void
}

const TRANSFORM_OPTIONS: readonly { readonly value: WireTransformKind; readonly label: string }[] =
  [
    { value: 'raw', label: 'Direct' },
    { value: 'trim', label: 'trim()' },
    { value: 'upper', label: 'UPPER' },
    { value: 'lower', label: 'lower' },
    { value: 'date_jde', label: 'yyyyMMdd' },
  ]

function renderLoopStrip(
  step: OrchestrationStepNode,
  iterables: readonly UpstreamVariableItem[],
  onUpdateIterateOver: (stepId: string, iterateOver: string | undefined) => void,
): RemixNode {
  return (
    <div mix={loopBox}>
      <div mix={loopHeader}>
        <span mix={sectionLabel}>DataSet / Array Loop</span>
        {step.iterateOver ? (
          <StatusBadge tone="info" icon="rotate" label={`Loop: ${step.iterateOver}`} />
        ) : (
          <span mix={mutedTiny}>Single run</span>
        )}
      </div>
      <div mix={chipRow}>
        {iterables.map((item) => {
          const active = step.iterateOver === item.path
          return (
            <button
              key={item.path}
              type="button"
              aria-pressed={active}
              mix={[
                active ? pillActive : pillBtn,
                on('click', () => onUpdateIterateOver(step.id, active ? undefined : item.path)),
              ]}
            >
              {item.label}
            </button>
          )
        })}
        {step.iterateOver ? (
          <button
            type="button"
            mix={[pillBtn, on('click', () => onUpdateIterateOver(step.id, undefined))]}
          >
            Clear Loop
          </button>
        ) : null}
      </div>
    </div>
  )
}

function renderSourceColumn(
  sources: readonly UpstreamVariableItem[],
  armedSource: string | undefined,
  hoveredSource: string | undefined,
  onSelectSource: (path: string | undefined) => void,
  onHoverSource: (path: string | undefined) => void,
): RemixNode {
  return (
    <div mix={laneBox}>
      <div mix={laneHeader}>
        <span mix={sectionLabel}>Upstream Outputs ({sources.length})</span>
        <span mix={mutedTiny}>
          {armedSource ? 'Click target input →' : 'Click an output to wire'}
        </span>
      </div>
      <div mix={laneList}>
        {sources.map((src) => {
          const isArmed = armedSource === src.path
          const isHovered = hoveredSource === src.path
          return (
            <button
              key={src.path}
              type="button"
              data-wire-source={src.path}
              aria-pressed={isArmed}
              mix={[
                isArmed || isHovered ? sourcePillActive : sourcePill,
                on('mouseenter', () => onHoverSource(src.path)),
                on('mouseleave', () => onHoverSource(undefined)),
                on('focus', () => onHoverSource(src.path)),
                on('blur', () => onHoverSource(undefined)),
                on('click', () => onSelectSource(isArmed ? undefined : src.path)),
              ]}
            >
              <span mix={monoLabel}>{src.label}</span>
              <span mix={mutedTiny}>{src.samplePreview ?? src.dataType}</span>
            </button>
          )
        })}
      </div>
    </div>
  )
}

function formatSourceCaption(
  sourcePath: string,
  targetInput: string,
  transform: WireTransformKind,
): string {
  if (!sourcePath) {
    return '(unmapped)'
  }
  return sourcePath === targetInput && transform === 'raw' ? '← same name' : `← ${sourcePath}`
}

function renderTargetRow(options: {
  readonly step: OrchestrationStepNode
  readonly tr: StepTransformation
  readonly idx: number
  readonly armedSource: string | undefined
  readonly activeWire: boolean
  readonly samplePayload: Readonly<Record<string, unknown>>
  readonly onHoverTarget: (sourcePath: string | undefined, idx: number | undefined) => void
  readonly onWireArmed: (idx: number) => void
  readonly onUpsert: WireMapperProps['onUpsertTransformation']
  readonly onRemove: WireMapperProps['onRemoveTransformation']
}): RemixNode {
  const {
    step,
    tr,
    idx,
    armedSource,
    activeWire,
    samplePayload,
    onHoverTarget,
    onWireArmed,
    onUpsert,
    onRemove,
  } = options
  const parsed = parseWireExpression(tr.mapFrom)
  const preview = previewWireMapping(tr, samplePayload)
  const hasConcretePreview = preview !== '' && preview !== '(runtime value)'
  const sourceCaption = formatSourceCaption(parsed.sourcePath, tr.input, parsed.transform)
  return (
    <div
      key={`${tr.input}-${idx}`}
      data-wire-target={String(idx)}
      mix={[
        targetCard,
        ...(armedSource || activeWire ? [targetCardReady] : []),
        on('mouseenter', () => onHoverTarget(parsed.sourcePath || undefined, idx)),
        on('mouseleave', () => onHoverTarget(undefined, undefined)),
      ]}
    >
      <div mix={targetTop}>
        <TextInput
          ariaLabel={`Target input name ${idx + 1}`}
          size="xs"
          monospace
          value={tr.input}
          onChange={(nextVal) => onUpsert(step.id, idx, { ...tr, input: nextVal })}
        />
        {armedSource ? (
          <button
            type="button"
            title={`Wire ${armedSource} into ${tr.input}`}
            mix={[wireConnectBtn, on('click', () => onWireArmed(idx))]}
          >
            ← Wire {armedSource}
          </button>
        ) : (
          <button
            type="button"
            aria-label={`Remove mapping ${tr.input}`}
            title={`Remove ${tr.input}`}
            mix={[miniRemoveBtn, on('click', () => onRemove(step.id, idx))]}
          >
            ×
          </button>
        )}
      </div>
      <div mix={wireRow}>
        <code mix={[sourceTag, !parsed.sourcePath ? sourceTagUnmapped : undefined]}>
          {sourceCaption}
        </code>
        {hasConcretePreview ? (
          <code mix={previewCode} title={`Sample preview: ${preview}`}>
            {preview}
          </code>
        ) : null}
        <Select
          ariaLabel={`Transform for ${tr.input}`}
          size="xs"
          width="auto"
          value={parsed.transform}
          options={TRANSFORM_OPTIONS}
          onChange={(nextVal) => {
            const nextKind = nextVal as WireTransformKind
            onUpsert(step.id, idx, {
              ...tr,
              mapFrom: formatWireExpression(parsed.sourcePath, nextKind),
            })
          }}
        />
      </div>
    </div>
  )
}

interface MeasuredWire {
  readonly key: string
  readonly srcPath: string
  readonly dstIdx: number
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

function collectConnectedWires(
  sources: readonly UpstreamVariableItem[],
  transformations: readonly StepTransformation[],
): readonly {
  readonly srcIdx: number
  readonly srcPath: string
  readonly dstIdx: number
  readonly label: string
}[] {
  const sourceIndexByPath = new Map(sources.map((s, idx) => [s.path, idx]))
  const wires: {
    readonly srcIdx: number
    readonly srcPath: string
    readonly dstIdx: number
    readonly label: string
  }[] = []
  transformations.forEach((tr, dstIdx) => {
    const parsed = parseWireExpression(tr.mapFrom)
    const srcIdx = sourceIndexByPath.get(parsed.sourcePath)
    if (srcIdx !== undefined) {
      wires.push({
        srcIdx,
        srcPath: parsed.sourcePath,
        dstIdx,
        label: `${parsed.sourcePath} → ${tr.input}`,
      })
    }
  })
  return wires
}

function measureDomWires(
  gridEl: HTMLDivElement | undefined,
  sources: readonly UpstreamVariableItem[],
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
      sourceEls.set(key, el)
    }
  }
  const targetEls = new Map<number, HTMLElement>()
  for (const el of gridEl.querySelectorAll<HTMLElement>('[data-wire-target]')) {
    const idx = Number(el.dataset.wireTarget)
    if (Number.isInteger(idx)) {
      targetEls.set(idx, el)
    }
  }
  const measured: MeasuredWire[] = []
  for (const wire of connected) {
    const srcEl = sourceEls.get(wire.srcPath)
    const dstEl = targetEls.get(wire.dstIdx)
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
  sources: readonly UpstreamVariableItem[],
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
          return (
            <g key={w.key} style={{ opacity: isHighlighted ? 1 : 0.22 }}>
              <path
                d={d}
                fill="none"
                stroke={color.brand}
                stroke-width={hasFocus && isHighlighted ? '2.75' : '1.75'}
                stroke-linecap="round"
              />
              <circle
                cx={w.x1}
                cy={w.y1}
                r={hasFocus && isHighlighted ? '4.5' : '3.5'}
                fill={color.brand}
                stroke={color.surface}
                stroke-width="1.5"
              />
              <circle
                cx={w.x2}
                cy={w.y2}
                r={hasFocus && isHighlighted ? '4.5' : '3.5'}
                fill={color.brand}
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
  const height = Math.max(96, Math.max(sources.length * 36, transformations.length * 98))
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
          return (
            <g key={`${w.srcIdx}-${w.dstIdx}-${idx}`}>
              <circle cx="4" cy={y1} r="3.5" fill={color.brand} />
              <path
                d={d}
                fill="none"
                stroke={color.brand}
                stroke-width="2"
                stroke-linecap="round"
              />
              <circle cx="80" cy={y2} r="3.5" fill={color.brand} />
            </g>
          )
        })}
      </svg>
    </div>
  )
}

function renderTargetColumn(options: {
  readonly step: OrchestrationStepNode
  readonly sources: readonly UpstreamVariableItem[]
  readonly autoMatches: ReturnType<typeof computeAutoWireMatches>
  readonly armedSource: string | undefined
  readonly activeSource: string | undefined
  readonly activeTargetIdx: number | undefined
  readonly samplePayload: Readonly<Record<string, unknown>>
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
    samplePayload,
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
                  onUpsertTransformation(step.id, m.index, m.next)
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
              const source = armedSource ?? sources[0]?.path ?? ''
              onUpsertTransformation(step.id, undefined, {
                input: `Input_${step.transformations.length + 1}`,
                mapFrom: source,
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
            const sourceOrder = new Map(sources.map((s, order) => [s.path, order]))
            const ordered = step.transformations
              .map((tr, idx) => ({
                tr,
                idx,
                srcOrder:
                  sourceOrder.get(parseWireExpression(tr.mapFrom).sourcePath) ??
                  Number.MAX_SAFE_INTEGER,
              }))
              .sort((a, b) => a.srcOrder - b.srcOrder || a.idx - b.idx)
            return ordered.map(({ tr, idx }) => {
              const parsedSrc = parseWireExpression(tr.mapFrom).sourcePath
              const activeWire =
                activeTargetIdx === idx ||
                (activeSource !== undefined && parsedSrc === activeSource)
              return renderTargetRow({
                step,
                tr,
                idx,
                armedSource,
                activeWire,
                samplePayload,
                onHoverTarget,
                onWireArmed: (targetIdx) => {
                  if (!armedSource) {
                    return
                  }
                  const current = step.transformations[targetIdx]
                  if (!current) {
                    return
                  }
                  const parsed = parseWireExpression(current.mapFrom)
                  onUpsertTransformation(step.id, targetIdx, {
                    ...current,
                    mapFrom: formatWireExpression(armedSource, parsed.transform),
                  })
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
  let latestSources: readonly UpstreamVariableItem[] = []
  let latestTransformations: readonly StepTransformation[] = []
  const onRender = () => requestRender(handle)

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
      onUpsertTransformation,
      onRemoveTransformation,
      onUpdateIterateOver,
    } = handle.props
    const sources = collectUpstreamCatalog(doc, step.id, samplePayload)
    const iterables = collectIterableDataSets(doc, step.id, samplePayload)
    const autoMatches = computeAutoWireMatches(doc, step)
    latestSources = sources
    latestTransformations = step.transformations
    const layoutKey = `${step.id}:${sources.map((s) => s.path).join(',')}:${step.transformations.map((t) => `${t.input}=${t.mapFrom}`).join(',')}`
    if (layoutKey !== lastLayoutKey) {
      lastLayoutKey = layoutKey
      handle.queueTask(() => syncWireGeometry())
    }

    return (
      <div mix={mapperRoot} aria-label="Visual Wire Mapper">
        {renderLoopStrip(step, iterables, onUpdateIterateOver)}

        {armedSource ? (
          <div mix={armedBanner}>
            <span>
              Armed <code mix={monoLabel}>{armedSource}</code> — click a target input to wire
            </span>
            <button
              type="button"
              mix={[
                pillBtn,
                on('click', () => {
                  armedSource = undefined
                  onRender()
                }),
              ]}
            >
              Cancel
            </button>
          </div>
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
          {renderSourceColumn(
            sources,
            armedSource,
            hoveredSource,
            (next) => {
              armedSource = next
              onRender()
            },
            (src) => {
              hoveredSource = src
              hoveredTargetIdx = undefined
              onRender()
            },
          )}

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
            samplePayload,
            onHoverTarget: (src, idx) => {
              hoveredSource = src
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

const mapperRoot = css({ display: 'grid', gap: '8px', minWidth: 0, width: '100%' })
const armedBanner = css({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '6px',
  minWidth: 0,
  padding: '5px 8px',
  borderRadius: '6px',
  border: `1px solid ${color.brand}`,
  background: color.brandTint,
  color: color.brand,
  fontSize: typeScale.xxs,
  fontWeight: 600,
  overflowWrap: 'anywhere',
})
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
})
const pillActive = css({
  appearance: 'none',
  padding: '2px 7px',
  borderRadius: '999px',
  border: `1px solid ${color.brand}`,
  background: color.brandTint,
  color: color.brand,
  fontSize: typeScale.xxs,
  fontWeight: 700,
  fontFamily: font.mono,
  cursor: 'pointer',
})
const splitGrid = css({
  position: 'relative',
  display: 'grid',
  gap: '8px',
  minWidth: 0,
  '@media (min-width: 680px)': {
    gridTemplateColumns: 'minmax(0, 1fr) 84px minmax(0, 1.25fr)',
    alignItems: 'start',
  },
})
const wireSpacerCol = css({
  display: 'none',
  '@media (min-width: 680px)': {
    display: 'block',
    width: '84px',
  },
})
const wireOverlaySvg = css({
  display: 'none',
  '@media (min-width: 680px)': {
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
  '@media (min-width: 680px)': {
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
})
const laneList = css({ display: 'grid', gap: '4px', minWidth: 0 })
const sourcePill = css({
  appearance: 'none',
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '6px',
  width: '100%',
  minWidth: 0,
  boxSizing: 'border-box',
  padding: '4px 7px',
  borderRadius: '5px',
  border: `1px solid ${color.border}`,
  background: color.surfaceSubtle,
  color: color.text,
  textAlign: 'left',
  cursor: 'pointer',
  fontFamily: 'inherit',
  '&:hover': { borderColor: color.brand },
})
const sourcePillActive = css({
  appearance: 'none',
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '6px',
  width: '100%',
  minWidth: 0,
  boxSizing: 'border-box',
  padding: '4px 7px',
  borderRadius: '5px',
  border: `1px solid ${color.brand}`,
  background: color.brandTint,
  color: color.brand,
  textAlign: 'left',
  cursor: 'pointer',
  fontFamily: 'inherit',
})
const monoLabel = css({
  fontFamily: font.mono,
  fontSize: typeScale.xxs,
  fontWeight: 600,
  minWidth: 0,
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
})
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
  color: color.danger,
  fontSize: typeScale.sm,
  fontWeight: 700,
  cursor: 'pointer',
  '&:hover': { background: color.dangerTint, borderColor: color.danger },
  '&:focus-visible': { outline: `2px solid ${color.focus}`, outlineOffset: '1px' },
})
const wireRow = css({
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '4px',
  minWidth: 0,
})
const sourceTag = css({
  fontFamily: font.mono,
  fontSize: typeScale.xxs,
  minWidth: 0,
  flex: '1 1 0',
  padding: '1px 5px',
  borderRadius: '4px',
  background: color.surface,
  border: `1px solid ${color.border}`,
  color: color.text,
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
})
const sourceTagUnmapped = css({
  color: color.textSecondary,
  borderStyle: 'dashed',
})
const previewCode = css({
  fontFamily: font.mono,
  fontSize: typeScale.xxs,
  color: color.success,
  width: '124px',
  flexShrink: 0,
  textAlign: 'right',
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
})
