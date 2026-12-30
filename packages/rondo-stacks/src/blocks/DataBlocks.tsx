import { on, type RemixNode } from 'remix/component'

import { Banner, card, color, dvt, Icon, muted, StatusBadge } from '@tamesystems/rondo-ui'

import {
  computeMetricDisplayValue,
  evaluateWatchlistStatus,
  readLiveMetricError,
  readLiveMetricOverride,
  resolveRawResponseViewModel,
  toRowRecords,
  type WatchlistStatus,
} from '../block-viewmodels.ts'
import { computeChartSeries, computeDonutArcs } from '../chart-utils.ts'
import { evaluateExpr, formatDisplayValue, readPath, type EvalContext } from '../eval.ts'
import { resolveJdeLocalePreferences } from '../i18n.ts'
import { LEAF_DEFS } from '../leaves/index.ts'
import type { ColumnFormat, MetricItemSpec, StackBlock, TableColumnSpec } from '../spec.ts'
import { formatCellValue } from '../table-utils.ts'
import {
  chartBarBtn,
  chartBarFill,
  chartBarLabel,
  chartBarLi,
  chartBarList,
  chartBarRow,
  chartBarTrack,
  chartBarVal,
  chartCard,
  chartClickable,
  chartColBtn,
  chartColFill,
  chartColItem,
  chartColLabel,
  chartColTrack,
  chartColVal,
  chartDimmedItem,
  chartFilterChip,
  chartHeaderRow,
  chartSelectedItem,
  chartVerticalGrid,
  donutCenter,
  donutLayout,
  donutLegend,
  donutLegendBtn,
  donutLegendName,
  donutLegendShare,
  donutRingWrap,
  donutSliceClickable,
  donutSvg,
  donutSwatch,
  donutTotalLabel,
  donutTotalVal,
  emptyState,
  factItem,
  factLabel,
  factPreviewValue,
  factValue,
  factsCard,
  factsGrid,
  factsTitle,
  metricCard,
  metricCardActive,
  metricCardBtn,
  metricCardCritical,
  metricCardWarning,
  metricErrorText,
  metricHeaderRow,
  metricLabel,
  metricValue,
  metricsGrid,
  metricsSection,
  rawCard,
  rawPre,
  rawSummary,
} from './block-styles.ts'
import { SAMPLE_COLUMN_MATCHERS, type BlockCallbacks } from './block-types.ts'

function renderWatchlistBadge(status: WatchlistStatus): RemixNode {
  if (status === 'critical') {
    return <StatusBadge tone="danger" icon="alert" label="Critical" />
  }
  if (status === 'warning') {
    return <StatusBadge tone="warning" icon="alert" label="Warning" />
  }
  return null
}

function watchlistCardMix(status: WatchlistStatus) {
  if (status === 'critical') {
    return metricCardCritical
  }
  if (status === 'warning') {
    return metricCardWarning
  }
  return undefined
}

function resolveMetricInteraction(item: MetricItemSpec, ctx: EvalContext, isEditor: boolean) {
  if (isEditor) {
    return { clickable: false, hasFilter: false, isFilterActive: false, targetVal: '' }
  }
  const hasFilter = Boolean(item.filterStateKey?.trim())
  const hasActions = (item.onClick?.length ?? 0) > 0
  const targetVal = item.filterValue ?? ''
  const activeFilter =
    hasFilter && item.filterStateKey
      ? formatDisplayValue(readPath(ctx.state, item.filterStateKey)).trim()
      : ''
  return {
    clickable: hasFilter || hasActions,
    hasFilter,
    isFilterActive: hasFilter && targetVal !== '' && activeFilter === targetVal,
    targetVal,
  }
}

function shouldUseEditorSampleFallback(editor: BlockCallbacks['editor']): boolean {
  if (editor === undefined) {
    return false
  }
  return editor.previewScenario !== 'empty' && editor.previewScenario !== 'error'
}

function resolveMetricCardPresentation(
  item: MetricItemSpec,
  ctx: EvalContext,
  callbacks: BlockCallbacks,
) {
  const isEditor = callbacks.editor !== undefined
  const liveOverride = readLiveMetricOverride(item, ctx)
  const liveError = isEditor ? undefined : readLiveMetricError(item, ctx)
  if (liveError !== undefined) {
    return {
      isEditor,
      display: '—',
      liveError,
      badge: <StatusBadge tone="danger" icon="alert" label="Unavailable" />,
      cardToneMix: metricCardCritical,
    }
  }
  const rawVal = liveOverride
    ? liveOverride.value
    : computeMetricDisplayValue(item, ctx, shouldUseEditorSampleFallback(callbacks.editor))
  const hideZeroOnError =
    callbacks.hasLoadError === true && liveOverride === undefined && rawVal === 0
  const display = hideZeroOnError
    ? '—'
    : formatCellValue(rawVal, item.format ?? 'number', {
        decimalShift: item.decimalShift,
        currencyCode: item.currencyCode,
        localePrefs: callbacks.localePrefs,
      })
  const status = liveOverride?.status ?? evaluateWatchlistStatus(item, rawVal)
  return {
    isEditor,
    display,
    liveError: undefined,
    badge: renderWatchlistBadge(status),
    cardToneMix: watchlistCardMix(status),
  }
}

function renderSingleMetricCard(
  item: MetricItemSpec,
  ctx: EvalContext,
  callbacks: BlockCallbacks,
): RemixNode {
  const view = resolveMetricCardPresentation(item, ctx, callbacks)
  const inter = resolveMetricInteraction(item, ctx, view.isEditor)
  const content = (
    <>
      <div mix={metricHeaderRow}>
        <span mix={metricLabel}>{item.label}</span>
        {view.badge}
      </div>
      <strong mix={metricValue}>{view.display}</strong>
      {view.liveError !== undefined ? (
        <span role="alert" mix={metricErrorText}>
          {view.liveError}
        </span>
      ) : null}
    </>
  )
  if (inter.clickable) {
    return (
      <button
        key={item.id}
        type="button"
        aria-pressed={inter.hasFilter ? inter.isFilterActive : undefined}
        mix={[
          card,
          metricCard,
          metricCardBtn,
          view.cardToneMix,
          inter.isFilterActive ? metricCardActive : undefined,
          on('click', () => {
            if (item.filterStateKey) {
              callbacks.onSetState(item.filterStateKey, inter.isFilterActive ? '' : inter.targetVal)
            }
            if (item.onClick && item.onClick.length > 0) {
              callbacks.onRunActions(item.onClick)
            }
          }),
        ]}
      >
        {content}
      </button>
    )
  }
  return (
    <div key={item.id} mix={[card, metricCard, view.cardToneMix]}>
      {content}
    </div>
  )
}

export function renderMetricsBlock(
  block: Extract<StackBlock, { kind: 'metrics' }>,
  ctx: EvalContext,
  callbacks: BlockCallbacks,
): RemixNode {
  return (
    <section key={block.id} mix={metricsSection}>
      {block.title ? <h3 mix={factsTitle}>{block.title}</h3> : null}
      <div mix={metricsGrid}>
        {block.items.map((item) => renderSingleMetricCard(item, ctx, callbacks))}
      </div>
    </section>
  )
}

function sampleFactPreview(label: string, format: TableColumnSpec['format']): string {
  const hint = label.toLowerCase()
  const matched = SAMPLE_COLUMN_MATCHERS.find(([pattern]) => pattern.test(hint))
  const raw = matched ? matched[1][0] : 'Sample value'
  return format ? formatCellValue(raw, format) : raw
}

export function renderFactsBlock(
  block: Extract<StackBlock, { kind: 'facts' }>,
  ctx: EvalContext,
  isEditor: boolean,
): RemixNode {
  return (
    <section key={block.id} mix={[card, factsCard]}>
      {block.title ? <h3 mix={factsTitle}>{block.title}</h3> : null}
      <dl mix={factsGrid}>
        {block.items.map((item) => {
          const raw = evaluateExpr(item.value, ctx)
          const dynamicCurrency = item.currencyKey
            ? formatDisplayValue(readPath(ctx.state, item.currencyKey))
            : undefined
          const text = item.format
            ? formatCellValue(raw, item.format, {
                decimalShift: item.decimalShift,
                currencyCode: dynamicCurrency || item.currencyCode,
                localePrefs: resolveJdeLocalePreferences(ctx.user),
              })
            : formatDisplayValue(raw)
          const cleanText = text.trim()
          const previewing = cleanText === '' && isEditor
          const display = previewing ? sampleFactPreview(item.label, item.format) : cleanText || '—'
          return (
            <div key={item.label} mix={factItem}>
              <dt mix={factLabel}>{item.label}</dt>
              <dd mix={[factValue, previewing ? factPreviewValue : undefined]}>{display}</dd>
            </div>
          )
        })}
      </dl>
    </section>
  )
}

export function renderProgressBlock(
  block: Extract<StackBlock, { kind: 'progress' }>,
  ctx: EvalContext,
): RemixNode {
  const projected = LEAF_DEFS.progress.project(block, ctx)
  if (projected.status === 'unavailable') {
    return <Banner key={block.id} tone="warning" headline={projected.reason} />
  }
  const { label, summary, percent } = projected.view
  return (
    <div key={block.id} mix={[card, metricCard]}>
      <span mix={metricLabel}>{label}</span>
      <strong>{summary}</strong>
      <progress
        aria-label={label}
        aria-valuetext={summary}
        max={100}
        value={percent}
        style={{ width: '100%' }}
      />
    </div>
  )
}

export function renderBannerBlock(
  block: Extract<StackBlock, { kind: 'banner' }>,
  ctx: EvalContext,
): RemixNode {
  const projected = LEAF_DEFS.banner.project(block, ctx)
  if (projected.status === 'unavailable') {
    return <Banner key={block.id} tone={block.tone} headline={projected.reason} />
  }
  const { title, message } = projected.view
  const headline = title === undefined ? message : title
  const guidance = title === undefined ? undefined : message
  return <Banner key={block.id} tone={block.tone} headline={headline} guidance={guidance} />
}

function renderChartBars(options: {
  readonly title: string
  readonly vertical: boolean
  readonly series: ReturnType<typeof computeChartSeries>
  readonly filterKey: string | undefined
  readonly activeFilter: string
  readonly onToggle: (label: string) => void
}): RemixNode {
  const { title, vertical, series, filterKey, activeFilter, onToggle } = options
  if (vertical) {
    return (
      <div role="img" aria-label={`${title} bar chart`} mix={chartVerticalGrid}>
        {series.map((datum) => {
          const selected = activeFilter !== '' && activeFilter === datum.label
          const dimmed = activeFilter !== '' && activeFilter !== datum.label
          return (
            <button
              key={datum.label}
              type="button"
              disabled={!filterKey}
              aria-pressed={filterKey ? selected : undefined}
              mix={[
                chartColItem,
                chartColBtn,
                filterKey ? chartClickable : undefined,
                selected ? chartSelectedItem : undefined,
                dimmed ? chartDimmedItem : undefined,
                filterKey ? on('click', () => onToggle(datum.label)) : undefined,
              ]}
            >
              <span mix={chartColVal}>{datum.formattedValue}</span>
              <div mix={chartColTrack}>
                <div
                  data-chart-bar="true"
                  mix={chartColFill}
                  style={{
                    height: `${datum.percent}%`,
                    backgroundColor: selected ? color.brandHover : color.brand,
                  }}
                />
              </div>
              <span mix={chartColLabel} title={datum.label}>
                {datum.label}
              </span>
            </button>
          )
        })}
      </div>
    )
  }
  return (
    <ul mix={chartBarList}>
      {series.map((datum) => {
        const selected = activeFilter !== '' && activeFilter === datum.label
        const dimmed = activeFilter !== '' && activeFilter !== datum.label
        return (
          <li key={datum.label} mix={chartBarLi}>
            <button
              type="button"
              disabled={!filterKey}
              aria-pressed={filterKey ? selected : undefined}
              mix={[
                chartBarRow,
                chartBarBtn,
                filterKey ? chartClickable : undefined,
                selected ? chartSelectedItem : undefined,
                dimmed ? chartDimmedItem : undefined,
                filterKey ? on('click', () => onToggle(datum.label)) : undefined,
              ]}
            >
              <span mix={chartBarLabel} title={datum.label}>
                {datum.label}
              </span>
              <div mix={chartBarTrack}>
                <div
                  data-chart-bar="true"
                  mix={chartBarFill}
                  style={{
                    width: `${datum.percent}%`,
                    backgroundColor: selected ? color.brandHover : color.brand,
                  }}
                />
              </div>
              <span mix={chartBarVal}>{datum.formattedValue}</span>
            </button>
          </li>
        )
      })}
    </ul>
  )
}

function chartPreviewRows(
  block: Extract<StackBlock, { kind: 'chart' }>,
  liveRows: readonly Readonly<Record<string, unknown>>[],
  isEditor: boolean,
): readonly Readonly<Record<string, unknown>>[] {
  if (liveRows.length > 0 || !isEditor) {
    return liveRows
  }
  return [
    { [block.labelKey]: 'Group A', ...(block.valueKey ? { [block.valueKey]: 14850 } : {}) },
    { [block.labelKey]: 'Group B', ...(block.valueKey ? { [block.valueKey]: 9240 } : {}) },
    { [block.labelKey]: 'Group C', ...(block.valueKey ? { [block.valueKey]: 5120 } : {}) },
  ]
}

const DONUT_RADIUS = 48
const DONUT_CIRCUMFERENCE = 2 * Math.PI * DONUT_RADIUS

function renderDonutChart(options: {
  readonly title: string
  readonly series: ReturnType<typeof computeChartSeries>
  readonly format: ColumnFormat | undefined
  readonly filterKey: string | undefined
  readonly activeFilter: string
  readonly onToggle: (label: string) => void
}): RemixNode {
  const { title, series, format, filterKey, activeFilter, onToggle } = options
  const arcs = computeDonutArcs(series, DONUT_CIRCUMFERENCE)
  const totalValue = series.reduce((acc, item) => acc + item.value, 0)
  const totalLabel = formatCellValue(totalValue, format ?? 'number')
  return (
    <div mix={donutLayout}>
      <div mix={donutRingWrap}>
        <svg viewBox="0 0 120 120" role="img" aria-label={`${title} donut chart`} mix={donutSvg}>
          <circle
            cx="60"
            cy="60"
            r={DONUT_RADIUS}
            fill="none"
            stroke={color.surfaceSubtle}
            stroke-width="12"
          />
          <g transform="rotate(-90 60 60)">
            {arcs.map((arc) => {
              const selected = activeFilter !== '' && activeFilter === arc.datum.label
              const dimmed = activeFilter !== '' && activeFilter !== arc.datum.label
              return (
                <circle
                  key={arc.datum.label}
                  cx="60"
                  cy="60"
                  r={DONUT_RADIUS}
                  fill="none"
                  stroke={dvt[arc.index % dvt.length]}
                  stroke-width={selected ? '15' : '12'}
                  stroke-dasharray={`${arc.dashLength} ${DONUT_CIRCUMFERENCE}`}
                  stroke-dashoffset={arc.dashOffset}
                  opacity={dimmed ? 0.35 : 1}
                  mix={[
                    filterKey ? donutSliceClickable : undefined,
                    filterKey ? on('click', () => onToggle(arc.datum.label)) : undefined,
                  ]}
                >
                  <title>{`${arc.datum.label}: ${arc.datum.formattedValue} (${arc.datum.sharePercent}%)`}</title>
                </circle>
              )
            })}
          </g>
        </svg>
        <div mix={donutCenter}>
          <span mix={donutTotalVal}>{totalLabel}</span>
          <span mix={donutTotalLabel}>Total</span>
        </div>
      </div>
      <ul mix={donutLegend}>
        {series.map((datum, idx) => {
          const selected = activeFilter !== '' && activeFilter === datum.label
          const dimmed = activeFilter !== '' && activeFilter !== datum.label
          return (
            <li key={datum.label} mix={chartBarLi}>
              <button
                type="button"
                disabled={!filterKey}
                aria-pressed={filterKey ? selected : undefined}
                mix={[
                  donutLegendBtn,
                  filterKey ? chartClickable : undefined,
                  selected ? chartSelectedItem : undefined,
                  dimmed ? chartDimmedItem : undefined,
                  filterKey ? on('click', () => onToggle(datum.label)) : undefined,
                ]}
              >
                <span
                  aria-hidden="true"
                  mix={donutSwatch}
                  style={{ backgroundColor: dvt[idx % dvt.length] }}
                />
                <span mix={donutLegendName} title={datum.label}>
                  {datum.label}
                </span>
                <span mix={donutLegendShare}>{`${datum.sharePercent}%`}</span>
                <span mix={chartBarVal}>{datum.formattedValue}</span>
              </button>
            </li>
          )
        })}
      </ul>
    </div>
  )
}

export function renderChartBlock(
  block: Extract<StackBlock, { kind: 'chart' }>,
  ctx: EvalContext,
  callbacks: BlockCallbacks,
): RemixNode {
  const isEditor = callbacks.editor !== undefined
  const previewRows = chartPreviewRows(
    block,
    toRowRecords(readPath(ctx.state, block.rowsPath)),
    shouldUseEditorSampleFallback(callbacks.editor),
  )
  const series = computeChartSeries(previewRows, {
    labelKey: block.labelKey,
    valueKey: block.valueKey,
    aggregate: block.aggregate,
    format: block.format,
    maxBars: block.maxBars,
  })
  if (series.length === 0) {
    const emptyText = callbacks.hasLoadError
      ? 'Not loaded'
      : (block.emptyMessage ?? 'No chart data to display.')
    return (
      <section key={block.id} mix={[card, chartCard]}>
        <h3 mix={factsTitle}>{block.title}</h3>
        <p mix={[muted, emptyState]}>{emptyText}</p>
      </section>
    )
  }
  const filterKey =
    !isEditor && block.filterStateKey?.trim() ? block.filterStateKey.trim() : undefined
  const activeFilter = filterKey ? formatDisplayValue(readPath(ctx.state, filterKey)).trim() : ''
  const handleToggle = (label: string) => {
    if (filterKey) {
      callbacks.onSetState(filterKey, activeFilter === label ? '' : label)
    }
  }
  return (
    <section key={block.id} aria-label={block.title} mix={[card, chartCard]}>
      <div mix={chartHeaderRow}>
        <h3 mix={factsTitle}>{block.title}</h3>
        {filterKey && activeFilter !== '' ? (
          <button
            type="button"
            mix={[chartFilterChip, on('click', () => callbacks.onSetState(filterKey, ''))]}
          >
            <span>{`Filtered: ${activeFilter}`}</span>
            <Icon name="x" size={12} />
          </button>
        ) : null}
      </div>
      {block.chartType === 'donut'
        ? renderDonutChart({
            title: block.title,
            series,
            format: block.format,
            filterKey,
            activeFilter,
            onToggle: handleToggle,
          })
        : renderChartBars({
            title: block.title,
            vertical: block.chartType === 'bar',
            series,
            filterKey,
            activeFilter,
            onToggle: handleToggle,
          })}
    </section>
  )
}

export function renderRawResponseBlock(
  block: Extract<StackBlock, { kind: 'rawResponse' }>,
  ctx: EvalContext,
): RemixNode {
  const viewModel = resolveRawResponseViewModel(block, ctx)
  return (
    <details key={block.id} mix={[card, rawCard]}>
      <summary mix={rawSummary}>{block.label}</summary>
      <pre mix={rawPre}>{viewModel.text}</pre>
    </details>
  )
}
