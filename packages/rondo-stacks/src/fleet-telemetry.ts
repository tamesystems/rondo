// Fleet telemetry collector & deterministic Mode A canary rollout rings for EnterpriseOne handhelds.
// All metrics are strictly anonymized (zero operator PII, credentials, or JDE payload values).

export type RolloutRingName = 'canary' | 'pilot' | 'all'

export interface CanaryRolloutPolicy {
  readonly ring: RolloutRingName
  /** Rollout percentage (`0..100`); `100` targets the entire fleet. */
  readonly percentage: number
  /** Explicit device IDs always included in this ring (e.g. test scanners in Warehouse A). */
  readonly allowedDeviceIds?: readonly string[] | undefined
  /** Optional JDE environments eligible for this rollout (e.g. `['JDV920', 'JPY920']`). */
  readonly allowedEnvironments?: readonly string[] | undefined
}

/** Computes a deterministic FNV-1a bucket (`0..99`) so a handheld never flaps between rollout rings. */
export function computeRolloutBucket(deviceId: string, stackId: string): number {
  const key = `${stackId.trim().toLowerCase()}::${deviceId.trim().toLowerCase()}`
  let hash = 0x811c9dc5
  for (let i = 0; i < key.length; i += 1) {
    hash ^= key.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return (hash >>> 0) % 100
}

/** Evaluates whether a device is eligible to receive a Mode A Stack version under a canary policy. */
export function isDeviceEligibleForRollout(
  deviceId: string,
  stackId: string,
  policy: CanaryRolloutPolicy,
  environment?: string,
): boolean {
  if (policy.allowedEnvironments && policy.allowedEnvironments.length > 0) {
    const cleanEnv = environment?.trim().toUpperCase() ?? ''
    const allowed = policy.allowedEnvironments.some((e) => e.trim().toUpperCase() === cleanEnv)
    if (!allowed) {
      return false
    }
  }
  const cleanDevice = deviceId.trim()
  if (
    cleanDevice !== '' &&
    policy.allowedDeviceIds?.some((id) => id.trim().toLowerCase() === cleanDevice.toLowerCase())
  ) {
    return true
  }
  const pct = Math.max(0, Math.min(100, Math.round(policy.percentage)))
  if (pct >= 100) {
    return true
  }
  if (pct <= 0) {
    return false
  }
  return computeRolloutBucket(cleanDevice, stackId) < pct
}

export interface FleetTelemetrySample {
  readonly orchestration: string
  readonly durationMs: number
  readonly outcome: 'success' | 'failure' | 'unknown'
  readonly timedOut?: boolean | undefined
  readonly environment?: string | undefined
  readonly timestamp: number
}

export interface OrchestrationHealthMetric {
  readonly orchestration: string
  readonly calls: number
  readonly successCount: number
  readonly failureCount: number
  readonly unknownCount: number
  readonly timeoutCount: number
  readonly p50Ms: number
  readonly p95Ms: number
}

/** PII-free runtime invariant monitor counts (IDs and counts only; never reasons or state). */
export interface FleetInvariantSummary {
  readonly id: string
  readonly checks: number
  readonly violations: number
  readonly vacuous: number
  readonly lastViolationStep?: number | undefined
}

/** Verdict shape recorded from `createStackInvariantMonitor` (reason and state are dropped). */
export interface FleetInvariantVerdict {
  readonly name: string
  readonly ok: boolean
  readonly triggers?: number | undefined
  readonly atStep?: number | undefined
}

export interface FleetHealthSummary {
  readonly generatedAt: string
  readonly totalCalls: number
  readonly successRate: number
  readonly timeoutCount: number
  readonly overallP50Ms: number
  readonly overallP95Ms: number
  readonly byOrchestration: readonly OrchestrationHealthMetric[]
  readonly invariants: readonly FleetInvariantSummary[]
}

const DEFAULT_MAX_SAMPLES = 500

function percentile(sorted: readonly number[], pct: number): number {
  if (sorted.length === 0) {
    return 0
  }
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((pct / 100) * sorted.length) - 1))
  return Math.round(sorted[idx] ?? 0)
}

function summarizeGroup(
  orchestration: string,
  samples: readonly FleetTelemetrySample[],
): OrchestrationHealthMetric {
  const durations = samples.map((s) => Math.max(0, s.durationMs)).sort((a, b) => a - b)
  let successCount = 0
  let failureCount = 0
  let unknownCount = 0
  let timeoutCount = 0
  for (const sample of samples) {
    if (sample.outcome === 'success') {
      successCount += 1
    } else if (sample.outcome === 'failure') {
      failureCount += 1
    } else {
      unknownCount += 1
    }
    if (sample.timedOut === true) {
      timeoutCount += 1
    }
  }
  return {
    orchestration,
    calls: samples.length,
    successCount,
    failureCount,
    unknownCount,
    timeoutCount,
    p50Ms: percentile(durations, 50),
    p95Ms: percentile(durations, 95),
  }
}

const EMPTY_INVARIANT_COUNTS = { checks: 0, violations: 0, vacuous: 0 }

function foldInvariantVerdict(
  prev: FleetInvariantSummary | undefined,
  verdict: FleetInvariantVerdict,
): FleetInvariantSummary {
  const base = prev ?? { id: verdict.name, ...EMPTY_INVARIANT_COUNTS }
  const violated = !verdict.ok && (verdict.triggers ?? 0) > 0
  return {
    ...base,
    checks: base.checks + 1,
    violations: base.violations + Number(violated),
    vacuous: base.vacuous + Number(!verdict.ok && !violated),
    ...(violated ? { lastViolationStep: verdict.atStep } : {}),
  }
}

export interface FleetTelemetryCollector {
  readonly record: (
    sample: Omit<FleetTelemetrySample, 'timestamp'> & { readonly timestamp?: number },
  ) => void
  readonly recordInvariants: (verdicts: readonly FleetInvariantVerdict[]) => void
  readonly snapshot: () => readonly FleetTelemetrySample[]
  readonly summarize: () => FleetHealthSummary
  readonly clear: () => void
}

/** Creates an opt-in, PII-free ring-buffer telemetry collector for warehouse fleet diagnostics. */
export function createFleetTelemetryCollector(
  maxSamples = DEFAULT_MAX_SAMPLES,
): FleetTelemetryCollector {
  const limit = Math.max(10, Math.min(5_000, Math.round(maxSamples)))
  const buffer: FleetTelemetrySample[] = []
  const invariants = new Map<string, FleetInvariantSummary>()

  return {
    record(sample) {
      buffer.push({
        orchestration: sample.orchestration.trim(),
        durationMs: Math.max(0, Math.round(sample.durationMs)),
        outcome: sample.outcome,
        ...(sample.timedOut === true ? { timedOut: true } : {}),
        ...(sample.environment ? { environment: sample.environment.trim().toUpperCase() } : {}),
        timestamp: sample.timestamp ?? Date.now(),
      })
      if (buffer.length > limit) {
        buffer.splice(0, buffer.length - limit)
      }
    },
    recordInvariants(verdicts) {
      for (const verdict of verdicts) {
        invariants.set(verdict.name, foldInvariantVerdict(invariants.get(verdict.name), verdict))
      }
    },
    snapshot: () => [...buffer],
    summarize(): FleetHealthSummary {
      const allDurations = buffer.map((s) => s.durationMs).sort((a, b) => a - b)
      const groups = new Map<string, FleetTelemetrySample[]>()
      let successes = 0
      let timeouts = 0
      for (const sample of buffer) {
        if (sample.outcome === 'success') {
          successes += 1
        }
        if (sample.timedOut === true) {
          timeouts += 1
        }
        const bucket = groups.get(sample.orchestration) ?? []
        bucket.push(sample)
        groups.set(sample.orchestration, bucket)
      }
      const byOrchestration = [...groups.entries()]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([name, items]) => summarizeGroup(name, items))
      return {
        generatedAt: new Date().toISOString(),
        totalCalls: buffer.length,
        successRate: buffer.length > 0 ? Math.round((successes / buffer.length) * 1000) / 10 : 100,
        timeoutCount: timeouts,
        overallP50Ms: percentile(allDurations, 50),
        overallP95Ms: percentile(allDurations, 95),
        byOrchestration,
        invariants: [...invariants.values()].sort((a, b) => a.id.localeCompare(b.id)),
      }
    },
    clear() {
      buffer.length = 0
      invariants.clear()
    },
  }
}
