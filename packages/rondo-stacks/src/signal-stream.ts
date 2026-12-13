import type { TagQuality } from './ignition-tags.ts'

// Rolling-window Signal Stream & Statistical Process Control (SPC) engine (Phase 20 — Wave 3).
// Pure TypeScript with zero middleware dependencies: works directly with Ignition Perspective
// tags, Studio hardware simulators, or optional Gateway SSE streams (`source: 'gatewayStream'`).
// Non-`good` quality samples are NEVER coerced into 0 or folded into SPC averages/control limits.

export interface SignalSample {
  readonly value: number | string | boolean
  readonly quality: TagQuality
  readonly timestamp: number
  readonly unit?: string | undefined
}

export interface SpcLimitOptions {
  /** Optional explicit engineering Upper Control Limit (defaults to mean + 3*stdDev). */
  readonly upperLimit?: number | undefined
  /** Optional explicit engineering Lower Control Limit (defaults to mean - 3*stdDev). */
  readonly lowerLimit?: number | undefined
  /** Consecutive out-of-control samples that escalate status to `'out-of-control'` (defaults to 1). */
  readonly alarmConsecutive?: number | undefined
}

export interface SpcWindowStats {
  readonly totalSamples: number
  readonly goodSamples: number
  readonly badSamples: number
  readonly mean: number
  readonly stdDev: number
  readonly ucl: number
  readonly lcl: number
  readonly min: number
  readonly max: number
  readonly outOfControlCount: number
  readonly status: 'no-data' | 'in-control' | 'warning' | 'out-of-control'
}

export interface StackSignalBridge {
  getLatest(signalKey: string): SignalSample | undefined
  getHistory(signalKey: string): readonly SignalSample[]
  subscribe(listener: (signalKey: string, sample: SignalSample) => void): () => void
  dispose?(): void
}

const DEFAULT_WINDOW_LIMIT = 120

/** Appends a sample to a bounded rolling window without mutating the previous array. */
export function appendSignalSample(
  existing: readonly SignalSample[],
  sample: SignalSample,
  maxSamples = DEFAULT_WINDOW_LIMIT,
): readonly SignalSample[] {
  const cap = Math.max(1, Math.min(2_000, Math.floor(maxSamples)))
  const next = [...existing, sample]
  return next.length > cap ? next.slice(next.length - cap) : next
}

function extractGoodNumbers(samples: readonly SignalSample[]): number[] {
  const out: number[] = []
  for (const sample of samples) {
    if (sample.quality !== 'good') {
      continue
    }
    if (typeof sample.value === 'number' && Number.isFinite(sample.value)) {
      out.push(sample.value)
    }
  }
  return out
}

function computeMeanAndStdDev(values: readonly number[]): {
  readonly mean: number
  readonly stdDev: number
  readonly min: number
  readonly max: number
} {
  let sum = 0
  let min = values[0] ?? 0
  let max = values[0] ?? 0
  for (const v of values) {
    sum += v
    if (v < min) {
      min = v
    }
    if (v > max) {
      max = v
    }
  }
  const mean = sum / values.length
  let sqDiffSum = 0
  for (const v of values) {
    const diff = v - mean
    sqDiffSum += diff * diff
  }
  const stdDev = Math.sqrt(sqDiffSum / values.length)
  return { mean, stdDev, min, max }
}

function countOutOfControl(
  values: readonly number[],
  lcl: number,
  ucl: number,
): { readonly totalOut: number; readonly maxRun: number } {
  let totalOut = 0
  let currentRun = 0
  let maxRun = 0
  for (const v of values) {
    if (v > ucl || v < lcl) {
      totalOut += 1
      currentRun += 1
      if (currentRun > maxRun) {
        maxRun = currentRun
      }
    } else {
      currentRun = 0
    }
  }
  return { totalOut, maxRun }
}

function emptySpcWindowStats(
  totalSamples: number,
  badSamples: number,
  options?: SpcLimitOptions,
): SpcWindowStats {
  return {
    totalSamples,
    goodSamples: 0,
    badSamples,
    mean: 0,
    stdDev: 0,
    ucl: options?.upperLimit ?? 0,
    lcl: options?.lowerLimit ?? 0,
    min: 0,
    max: 0,
    outOfControlCount: 0,
    status: 'no-data',
  }
}

function classifySpcStatus(
  maxRun: number,
  alarmThreshold: number,
  totalOut: number,
  badSamples: number,
): SpcWindowStats['status'] {
  if (maxRun >= alarmThreshold) {
    return 'out-of-control'
  }
  if (totalOut > 0 || badSamples > 0) {
    return 'warning'
  }
  return 'in-control'
}

/**
 * Computes rolling-window SPC statistics over numeric `good`-quality samples.
 * Never coerces `bad` or `uncertain` PLC/scale readings into `0`.
 */
export function computeSpcWindowStats(
  samples: readonly SignalSample[],
  options?: SpcLimitOptions,
): SpcWindowStats {
  const good = extractGoodNumbers(samples)
  const badSamples = samples.length - good.length
  if (good.length === 0) {
    return emptySpcWindowStats(samples.length, badSamples, options)
  }
  const { mean, stdDev, min, max } = computeMeanAndStdDev(good)
  const ucl = options?.upperLimit ?? mean + 3 * stdDev
  const lcl = options?.lowerLimit ?? mean - 3 * stdDev
  const { totalOut, maxRun } = countOutOfControl(good, lcl, ucl)
  const alarmThreshold = Math.max(1, options?.alarmConsecutive ?? 1)
  return {
    totalSamples: samples.length,
    goodSamples: good.length,
    badSamples,
    mean,
    stdDev,
    ucl,
    lcl,
    min,
    max,
    outOfControlCount: totalOut,
    status: classifySpcStatus(maxRun, alarmThreshold, totalOut, badSamples),
  }
}

export interface MemorySignalBridge extends StackSignalBridge {
  push(signalKey: string, sample: SignalSample): void
}

/** Deterministic in-memory signal bridge for Studio simulation, Ignition adapters, and tests. */
export function createMemorySignalBridge(maxSamples = DEFAULT_WINDOW_LIMIT): MemorySignalBridge {
  const histories = new Map<string, readonly SignalSample[]>()
  const listeners = new Set<(signalKey: string, sample: SignalSample) => void>()
  return {
    getLatest(signalKey) {
      const list = histories.get(signalKey)
      return list !== undefined && list.length > 0 ? list[list.length - 1] : undefined
    },
    getHistory(signalKey) {
      return histories.get(signalKey) ?? []
    },
    subscribe(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    push(signalKey, sample) {
      const prev = histories.get(signalKey) ?? []
      histories.set(signalKey, appendSignalSample(prev, sample, maxSamples))
      for (const listener of listeners) {
        listener(signalKey, sample)
      }
    },
    dispose() {
      listeners.clear()
      histories.clear()
    },
  }
}
