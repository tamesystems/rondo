import { formatDisplayValue, readPath } from './eval.ts'
import type { ChartAggregate, ColumnFormat } from './spec.ts'
import { formatCellValue } from './table-utils.ts'

// Pure aggregation helper for strict-CSP SVG chart blocks in `@tamesystems/rondo-stacks`.

export interface ChartBarDatum {
  readonly label: string
  readonly value: number
  readonly formattedValue: string
  readonly percent: number
  /** Share of the total positive series value (`0..100`) for donut/breakdown charts. */
  readonly sharePercent: number
}

export interface DonutArcSegment {
  readonly datum: ChartBarDatum
  readonly index: number
  readonly dashLength: number
  readonly dashOffset: number
}

export interface ChartSeriesOptions {
  readonly labelKey: string
  readonly valueKey?: string | undefined
  readonly aggregate?: ChartAggregate | undefined
  readonly format?: ColumnFormat | undefined
  readonly maxBars?: number | undefined
}

const DEFAULT_MAX_BARS = 10
const HARD_MAX_BARS = 24

function parseFiniteNumber(raw: unknown): number | undefined {
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return raw
  }
  if (typeof raw === 'string' && raw.trim() !== '') {
    const parsed = Number(raw.replaceAll(',', ''))
    return Number.isFinite(parsed) ? parsed : undefined
  }
  return undefined
}

/** Groups table rows by `labelKey` and aggregates counts, sums, or averages into chart bars. */
export function computeChartSeries(
  rows: readonly Readonly<Record<string, unknown>>[],
  options: ChartSeriesOptions,
): ChartBarDatum[] {
  const aggregate: ChartAggregate = options.aggregate ?? (options.valueKey ? 'sum' : 'count')
  const groups = new Map<string, { sum: number; count: number }>()

  for (const row of rows) {
    const rawLabel = formatDisplayValue(readPath(row, options.labelKey)).trim()
    const label = rawLabel === '' ? '(Blank)' : rawLabel
    const bucket = groups.get(label) ?? { sum: 0, count: 0 }
    if (aggregate === 'count') {
      bucket.count += 1
      bucket.sum += 1
    } else if (options.valueKey) {
      const numeric = parseFiniteNumber(readPath(row, options.valueKey))
      if (numeric !== undefined) {
        bucket.sum += numeric
        bucket.count += 1
      }
    }
    groups.set(label, bucket)
  }

  const maxBars = Math.min(
    HARD_MAX_BARS,
    Math.max(1, Math.trunc(options.maxBars ?? DEFAULT_MAX_BARS)),
  )
  const rawBars = [...groups.entries()]
    .map(([label, bucket]) => {
      let value = bucket.count
      if (aggregate === 'sum') {
        value = bucket.sum
      } else if (aggregate === 'avg') {
        value = bucket.count > 0 ? bucket.sum / bucket.count : 0
      }
      return { label, value }
    })
    .sort((a, b) => b.value - a.value || a.label.localeCompare(b.label, 'en'))
    .slice(0, maxBars)

  const maxAbs = rawBars.reduce((acc, bar) => Math.max(acc, Math.abs(bar.value)), 0)
  const totalAbs = rawBars.reduce((acc, bar) => acc + Math.abs(bar.value), 0)
  const format: ColumnFormat = options.format ?? (aggregate === 'count' ? 'number' : 'number')

  return rawBars.map((bar) => ({
    label: bar.label,
    value: bar.value,
    formattedValue: formatCellValue(bar.value, format),
    percent: maxAbs > 0 ? Math.max(2, Math.round((Math.abs(bar.value) / maxAbs) * 100)) : 0,
    sharePercent: totalAbs > 0 ? Math.round((Math.abs(bar.value) / totalAbs) * 1000) / 10 : 0,
  }))
}

/** Computes stroke-dasharray / stroke-dashoffset ring arcs for a pure-SVG Donut chart. */
export function computeDonutArcs(
  series: readonly ChartBarDatum[],
  circumference: number,
): DonutArcSegment[] {
  const total = series.reduce((acc, item) => acc + Math.abs(item.value), 0)
  if (total <= 0 || circumference <= 0) {
    return []
  }
  const gap = series.length > 1 ? Math.min(2, circumference * 0.008) : 0
  let cursor = 0
  return series.map((datum, index) => {
    const rawLen = (Math.abs(datum.value) / total) * circumference
    const dashLength = Math.max(0.5, rawLen - gap)
    const segment: DonutArcSegment = {
      datum,
      index,
      dashLength,
      dashOffset: -cursor,
    }
    cursor += rawLen
    return segment
  })
}
