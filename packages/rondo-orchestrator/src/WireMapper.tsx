import { css, on, ref, type Handle, type RemixNode } from 'remix/component'

import {
  Button,
  color,
  font,
  requestRender,
  Select,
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
    { value: 'raw', label: 'As is' },
    { value: 'trim', label: 'Trim spaces' },
    { value: 'upper', label: 'Uppercase' },
    { value: 'lower', label: 'Lowercase' },
    { value: 'date_jde', label: 'JDE date' },
  ]

function renderLoopStrip(
  step: OrchestrationStepNode,
  iterables: readonly UpstreamVariableItem[],
  onUpdateIterateOver: (stepId: string, iterateOver: string | undefined) => void,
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
              onToggle={() => onUpdateIterateOver(step.id, active ? undefined : item.path)}
            >
              {item.label}
            </ToggleButton>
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
          return (
            <ToggleButton
              key={src.path}
              variant="card"
              dataWireSource={src.path}
              pressed={isArmed}
              onHoverChange={(hovered) => onHoverSource(hovered ? src.path : undefined)}
              onToggle={() => onSelectSource(isArmed ? undefined : src.path)}
            >
              <span mix={monoLabel}>{src.label}</span>
              <span mix={mutedTiny}>{src.samplePreview ?? src.dataType}</span>
            </ToggleButton>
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
  const parsed = parseWireExpression(tr.source)
  const preview = previewWireMapping(tr, samplePayload)
  const hasConcretePreview = preview !== '' && preview !== '(runtime value)'
  const sourceCaption = formatSourceCaption(parsed.sourcePath, tr.target, parsed.transform)
  return (
    <div
      key={`${tr.target}-${idx}`}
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
          value={tr.target}
          onChange={(nextVal) => onUpsert(step.id, idx, { ...tr, target: nextVal })}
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
          <span mix={previewWrap} title={`Sample preview: ${preview}`}>
            <span mix={mutedTiny}>Sample</span>
            <code mix={previewCode}>{preview}</code>
          </span>
        ) : null}
        <Select
          ariaLabel={`Transform for ${tr.target}`}
          size="xs"
          width="auto"
          value={parsed.transform}
          options={TRANSFORM_OPTIONS}
          onChange={(nextVal) => {
            const nextKind = nextVal as WireTransformKind
            onUpsert(step.id, idx, {
              ...tr,
              source: formatWireExpression(parsed.sourcePath, nextKind),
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
    const parsed = parseWireExpression(tr.source)
    const srcIdx = sourceIndexByPath.get(parsed.sourcePath)
    if (srcIdx !== undefined) {
      wires.push({
        srcIdx,
        srcPath: parsed.sourcePath,
        dstIdx,
        label: `${parsed.sourcePath} → ${tr.target}`,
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
            const sourceOrder = new Map(sources.map((s, order) => [s.path, order]))
            const ordered = step.transformations
              .map((tr, idx) => ({
                tr,
                idx,
                srcOrder:
                  sourceOrder.get(parseWireExpression(tr.source).sourcePath) ??
                  Number.MAX_SAFE_INTEGER,
              }))
              .sort((a, b) => a.srcOrder - b.srcOrder || a.idx - b.idx)
            return ordered.map(({ tr, idx }) => {
              const parsedSrc = parseWireExpression(tr.source).sourcePath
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
                  const parsed = parseWireExpression(current.source)
                  onUpsertTransformation(step.id, targetIdx, {
                    ...current,
                    source: formatWireExpression(armedSource, parsed.transform),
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
    const layoutKey = `${step.id}:${sources.map((s) => s.path).join(',')}:${step.transformations.map((t) => `${t.target}=${t.source}`).join(',')}`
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
  '&:focus-visible': { outline: `2px solid ${color.focus}`, outlineOffset: '1px' },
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
  minHeight: '28px',
})
const laneList = css({ display: 'grid', gap: '4px', minWidth: 0 })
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
const previewWrap = css({
  display: 'inline-flex',
  alignItems: 'center',
  gap: '4px',
  flexShrink: 0,
  maxWidth: '148px',
  minWidth: 0,
})
const previewCode = css({
  fontFamily: font.mono,
  fontSize: typeScale.xxs,
  color: color.text,
  width: 'auto',
  maxWidth: '104px',
  flexShrink: 1,
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
})
