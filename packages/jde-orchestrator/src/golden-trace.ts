import { isPlainRecord, validateAndSimulateContract } from './contract-sim.ts'
import {
  walkOrchestrationSteps,
  type OrchestrationDocument,
  type OrchestrationStepNode,
} from './graph-ir.ts'

// Capture & replay Golden Traces with per-step latency profiling, explicit provenance
// (`recorded` vs `synthetic`), and recursive key-based redaction. Captured execution fixtures
// still require review for sensitive free text before sharing.

/**
 * Provenance classification distinguishing observed live recordings from local synthetic simulations.
 *
 * @public
 */
export type GoldenTraceProvenance = 'recorded' | 'synthetic'

/**
 * Compact per-step timing projection keyed by `stepId`.
 *
 * @public
 */
export interface FlowStepTiming {
  readonly durationMs: number
  readonly status: 'ok' | 'error' | 'skipped'
  readonly bottleneck?: boolean | undefined
}

/**
 * One simulated step. New fixtures label durationMs with timingSource (measured, estimated or
 * skipped). Only observedResponse represents a recorded reply.
 *
 * @public
 */
export interface GoldenTraceStepSpan {
  readonly stepId: string
  readonly stepName: string
  readonly stepType: string
  readonly durationMs: number
  readonly status: 'ok' | 'error' | 'skipped'
  readonly resolvedInputs: Readonly<Record<string, unknown>>
  readonly bottleneck: boolean
}

/**
 * Sanitized, versioned execution trace fixture produced by `captureGoldenTrace`.
 *
 * @public
 */
export interface GoldenExecutionTrace {
  readonly schemaVersion: 1
  readonly provenance: GoldenTraceProvenance
  readonly orchestrationName: string
  readonly omwObjectName: string
  readonly capturedAt: string
  readonly environment: string
  readonly totalDurationMs: number
  readonly status: 'ok' | 'error'
  readonly payload: Readonly<Record<string, unknown>>
  readonly observedResponse?: Readonly<Record<string, unknown>> | undefined
  readonly spans: readonly GoldenTraceStepSpan[]
}

/**
 * Options configuring `captureGoldenTrace`. Measurements and failures use stable step keys first,
 * then unique native IDs. An unresolved failure skips the whole simulated path.
 *
 * @public
 */
export interface CaptureGoldenTraceOptions {
  readonly provenance?: GoldenTraceProvenance | undefined
  readonly observedResponse?: Readonly<Record<string, unknown>> | undefined
  readonly environment?: string | undefined
  readonly capturedAt?: string | undefined
  readonly ruleOverrides?: Readonly<Record<string, boolean>> | undefined
  readonly stepKeyOf?: ((step: OrchestrationStepNode) => string | undefined) | undefined
  readonly measuredStepMs?: Readonly<Record<string, number>> | undefined
  readonly failedStepId?: string | undefined
}

/**
 * Discriminated result returned by `parseGoldenTraceJson`.
 *
 * @public
 */
export type ParseGoldenTraceResult =
  | { readonly ok: true; readonly trace: GoldenExecutionTrace }
  | { readonly ok: false; readonly error: string }

const SENSITIVE_KEY_RE =
  /pass[\W_]*(?:word|wd)|pwd|secret|token|authorization|(?:api|private|access)[\W_]*key|bearer|ssn|credential|cookie|e[\W_]*mail|session[\W_]*id/i

function hasNonEmptyRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return isPlainRecord(value) && Object.keys(value).length > 0
}

function sanitizeRecord(payload: unknown): Readonly<Record<string, unknown>> {
  if (!isPlainRecord(payload)) {
    throw new TypeError('Expected a Golden Trace JSON object.')
  }
  let remaining = 100_000
  function copyJson(value: unknown, depth: number): unknown {
    if (depth > 64 || --remaining < 0) {
      throw new TypeError('Golden Trace JSON exceeds the depth or size limit.')
    }
    if (Array.isArray(value)) {
      return Array.from(value, (item) => copyJson(item, depth + 1))
    }
    if (isPlainRecord(value)) {
      const out = Object.create(null) as Record<string, unknown>
      for (const [key, item] of Object.entries(value)) {
        out[key] = copyJson(item, depth + 1)
      }
      return out
    }
    if (
      value === null ||
      typeof value === 'string' ||
      typeof value === 'boolean' ||
      Number.isFinite(value)
    ) {
      return value
    }
    throw new TypeError('Golden Trace data must contain only JSON values.')
  }
  return redactValue(copyJson(payload, 0)) as Readonly<Record<string, unknown>>
}

// Redact the bounded private copy after validating even the fields that will be hidden.
function redactValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(redactValue)
  }
  if (isPlainRecord(value)) {
    const out = value
    for (const [k, v] of Object.entries(out)) {
      out[k] = SENSITIVE_KEY_RE.test(k) ? '[REDACTED]' : redactValue(v)
    }
  }
  return value
}

/**
 * Redacts known credential, cookie, email and SSN keys in JSON data up to depth 64 and 100,000 values.
 *
 * @public
 */
export function sanitizeTracePayload(
  payload: Readonly<Record<string, unknown>>,
): Readonly<Record<string, unknown>> {
  return sanitizeRecord(payload)
}

/**
 * Returns `true` when `trace` is explicitly marked `'recorded'` and carries non-empty redacted
 * observed response evidence.
 *
 * @public
 */
export function isRecordedGoldenTrace(trace: GoldenExecutionTrace): boolean {
  try {
    return (
      trace.provenance === 'recorded' && hasNonEmptyRecord(sanitizeRecord(trace.observedResponse))
    )
  } catch (error) {
    if (error instanceof TypeError) {
      return false
    }
    throw error
  }
}

const DEFAULT_LATENCY_BY_TYPE: Readonly<Record<string, number>> = {
  DataRequest: 24,
  Rule: 6,
  LogicExtension: 18,
  Custom: 42,
  FormRequest: 480,
  Connector: 620,
  Report: 910,
  Notification: 65,
  Message: 55,
  Orchestration: 210,
  ServiceRequest: 140,
  Watchlist: 35,
  Attachment: 110,
  CrossReference: 14,
  WhiteList: 9,
  Pause: 5,
  Unknown: 30,
}

function resolveGoldenTraceProvenance(
  options: CaptureGoldenTraceOptions | undefined,
  hasEvidence: boolean,
): GoldenTraceProvenance {
  if (options?.provenance === 'recorded' && !hasEvidence) {
    throw new Error(
      'Cannot capture a recorded Golden Trace without non-empty observedResponse evidence. Supply an observed run response or explicitly set provenance: "synthetic".',
    )
  }
  return options?.provenance ?? (hasEvidence ? 'recorded' : 'synthetic')
}

// Index the entire tree so even an ID on an unselected branch can make a reference ambiguous.
function indexSteps(doc: OrchestrationDocument, options: CaptureGoldenTraceOptions | undefined) {
  const keyOf = traceStepKeyOf(options)
  const keys = new Map<OrchestrationStepNode, string | undefined>()
  const byKey = new Map<string, OrchestrationStepNode | undefined>()
  const byId = new Map<string, OrchestrationStepNode | undefined>()
  walkOrchestrationSteps(doc.steps, (step) => {
    const key = keyOf(step)
    keys.set(step, key)
    if (key !== undefined) {
      byKey.set(key, byKey.has(key) ? undefined : step)
    }
    byId.set(step.id, byId.has(step.id) ? undefined : step)
  })
  const lookup = (key: string) => (byKey.has(key) ? byKey.get(key) : byId.get(key))
  const path: OrchestrationStepNode[] = []
  function visit(step: OrchestrationStepNode) {
    path.push(step)
    return keys.get(step)
  }
  return { path, visit, lookup, keys }
}

function stepTiming(measured: number | undefined, stepType: string, skipped: boolean) {
  if (skipped) {
    return { durationMs: 0, timingSource: 'skipped' }
  }
  if (measured !== undefined && Number.isFinite(measured) && measured >= 0) {
    return { durationMs: Math.max(1, Math.round(measured)), timingSource: 'measured' }
  }
  return { durationMs: DEFAULT_LATENCY_BY_TYPE[stepType] ?? 30, timingSource: 'estimated' }
}

function buildGoldenTraceSpans(
  traceSteps: ReturnType<typeof validateAndSimulateContract>['trace'],
  options: CaptureGoldenTraceOptions | undefined,
  index: ReturnType<typeof indexSteps>,
) {
  const failed = options?.failedStepId
  const stop =
    failed === undefined
      ? traceSteps.length
      : index.path.findIndex((node) => node === index.lookup(failed))
  const measurements = options?.measuredStepMs ?? {}
  const rawSpans = traceSteps.map((step, i) => {
    const node = index.path[i]
    if (!node) {
      throw new Error('Missing simulated trace step.')
    }
    const stable = index.keys.get(node)
    const key = stable !== undefined && Object.hasOwn(measurements, stable) ? stable : step.stepId
    const measured =
      index.lookup(key) === node && Object.hasOwn(measurements, key) ? measurements[key] : undefined
    const skipped = i > stop
    const resolved = { ...step.resolvedInputs }
    for (const { source, target } of node.transformations) {
      if (SENSITIVE_KEY_RE.test(source)) {
        resolved[target] = '[REDACTED]'
      }
    }
    const status = i === stop ? ('error' as const) : ('ok' as const)
    return {
      stepId: step.stepId,
      stepName: step.stepName,
      stepType: step.stepType,
      ...stepTiming(measured, step.stepType, skipped),
      status: skipped ? ('skipped' as const) : status,
      resolvedInputs: sanitizeTracePayload(resolved),
    }
  })
  const totalDurationMs = rawSpans.reduce((sum, s) => sum + s.durationMs, 0)
  const spans: GoldenTraceStepSpan[] = rawSpans.map((s) => ({
    ...s,
    bottleneck:
      totalDurationMs > 0 &&
      (s.durationMs >= 400 || (rawSpans.length > 1 && s.durationMs / totalDurationMs >= 0.48)),
  }))
  return { spans, totalDurationMs, pathSource: stop < 0 ? 'unresolved' : 'simulated' }
}

function extractObservedEvidence(
  options: CaptureGoldenTraceOptions | undefined,
): Readonly<Record<string, unknown>> | undefined {
  if (options?.observedResponse === undefined) {
    return undefined
  }
  const clean = sanitizeRecord(options.observedResponse)
  return hasNonEmptyRecord(clean) ? clean : undefined
}

function traceStepKeyOf(options: CaptureGoldenTraceOptions | undefined) {
  if (Object.keys(options?.ruleOverrides ?? {}).length > 0 && options?.stepKeyOf === undefined) {
    throw new Error('Golden trace rule overrides require stepKeyOf to resolve step keys.')
  }
  return options?.stepKeyOf ?? (() => undefined)
}

/**
 * Captures a sanitized `GoldenExecutionTrace` with explicit `provenance` (`recorded` vs `synthetic`),
 * step-level latency spans, and bottleneck flags. Rejects `'recorded'` captures that omit non-empty
 * `observedResponse` evidence.
 *
 * @public
 */
export function captureGoldenTrace(
  doc: OrchestrationDocument,
  payload: Readonly<Record<string, unknown>>,
  options?: CaptureGoldenTraceOptions,
): GoldenExecutionTrace {
  const observed = extractObservedEvidence(options)
  const provenance = resolveGoldenTraceProvenance(options, observed !== undefined)
  const index = indexSteps(doc, options)
  const sim = validateAndSimulateContract(doc, payload, options?.ruleOverrides ?? {}, index.visit)
  const path = buildGoldenTraceSpans(sim.trace, options, index)
  const hasError = !sim.valid || options?.failedStepId !== undefined || observedError(observed)
  const base: GoldenExecutionTrace = {
    schemaVersion: 1,
    provenance,
    orchestrationName: doc.name,
    omwObjectName: doc.omwObjectName,
    capturedAt: options?.capturedAt ?? new Date().toISOString(),
    environment: options?.environment ?? 'JDV920',
    ...path,
    status: hasError ? 'error' : 'ok',
    payload: sanitizeTracePayload(sim.normalizedPayload),
  }
  return observed !== undefined ? { ...base, observedResponse: observed } : base
}

/**
 * Projects a `GoldenExecutionTrace` into a lookup map keyed by the supplied per-span keys.
 *
 * @public
 */
export function buildFlowStepTimingsMap<K extends string>(
  trace: GoldenExecutionTrace | undefined,
  stepKeys: readonly K[],
): ReadonlyMap<K, FlowStepTiming> {
  const map = new Map<K, FlowStepTiming>()
  if (!trace) {
    return map
  }
  if (trace.spans.length !== stepKeys.length) {
    throw new Error(
      `Golden trace timing map requires one step key per span (${trace.spans.length} spans, ${stepKeys.length} keys).`,
    )
  }
  trace.spans.forEach((span, index) => {
    const key = stepKeys[index]
    if (key === undefined) {
      throw new Error(`Golden trace timing map is missing a step key for span ${index}.`)
    }
    if (map.has(key)) {
      throw new Error('Golden trace timing map received a duplicate step key.')
    }
    map.set(key, {
      durationMs: span.durationMs,
      status: span.status,
      bottleneck: span.bottleneck,
    })
  })
  return map
}

/**
 * Serializes a `GoldenExecutionTrace` into canonical pretty-printed JSON with a trailing newline.
 *
 * @public
 */
export function serializeGoldenTraceJson(trace: GoldenExecutionTrace): string {
  return `${JSON.stringify(readFixture(trace), null, 2)}\n`
}

/**
 * Parses and validates a JSON-serialized `GoldenExecutionTrace` (`schemaVersion: 1`).
 * Omitted provenance defaults to synthetic. Recorded fixtures require observedResponse evidence.
 *
 * @public
 */
export function parseGoldenTraceJson(rawJson: string): ParseGoldenTraceResult {
  try {
    return { ok: true, trace: readFixture(JSON.parse(rawJson)) }
  } catch (caught: unknown) {
    return { ok: false, error: caught instanceof Error ? caught.message : String(caught) }
  }
}

function observedError(observed: Readonly<Record<string, unknown>> | undefined): boolean {
  const status = observed?.['jde__status']
  return typeof status === 'string' && /^(error|failed|failure)$/i.test(status.trim())
}

function readDuration(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new TypeError('Invalid Golden Trace duration.')
  }
  return value
}

function readText(value: unknown): string {
  if (typeof value !== 'string') {
    throw new TypeError('Expected a Golden Trace string.')
  }
  return value
}

function validTiming(source: unknown, status: string, duration: number, bottleneck: boolean) {
  if (status === 'skipped') {
    return duration === 0 && !bottleneck && (source === undefined || source === 'skipped')
  }
  return source === undefined || source === 'measured' || source === 'estimated'
}

function readSpan(value: unknown): GoldenTraceStepSpan {
  if (!isPlainRecord(value)) {
    throw new TypeError('Expected a Golden Trace span.')
  }
  const { status, bottleneck, timingSource } = value
  const durationMs = readDuration(value['durationMs'])
  if (
    (status !== 'ok' && status !== 'error' && status !== 'skipped') ||
    typeof bottleneck !== 'boolean' ||
    !validTiming(timingSource, status, durationMs, bottleneck)
  ) {
    throw new TypeError('Invalid Golden Trace span.')
  }
  return {
    stepId: readText(value['stepId']),
    stepName: readText(value['stepName']),
    stepType: readText(value['stepType']),
    durationMs,
    status,
    bottleneck,
    resolvedInputs: sanitizeRecord(value['resolvedInputs']),
    ...(timingSource === undefined ? {} : { timingSource }),
  }
}

function pathSource(value: unknown, status: string, spans: readonly GoldenTraceStepSpan[]) {
  if (value === undefined) {
    return {}
  }
  if (value !== 'simulated' && value !== 'unresolved') {
    throw new TypeError('Invalid Golden Trace path source.')
  }
  if (value === 'unresolved' && (status !== 'error' || spans.some((s) => s.status !== 'skipped'))) {
    throw new TypeError('Inconsistent unresolved Golden Trace path.')
  }
  return { pathSource: value }
}

function readFixture(value: unknown): GoldenExecutionTrace {
  const trace = readFields(value)
  if (trace.provenance === 'recorded' && !hasNonEmptyRecord(trace.observedResponse)) {
    throw new TypeError('A recorded Golden Trace requires a non-empty observedResponse object.')
  }
  if (
    trace.spans.reduce((sum, step) => sum + step.durationMs, 0) !== trace.totalDurationMs ||
    (trace.status === 'ok' &&
      (observedError(trace.observedResponse) ||
        trace.spans.some((step) => step.status === 'error')))
  ) {
    throw new TypeError('Inconsistent Golden Trace duration or status.')
  }
  return trace
}

function readFields(value: unknown): GoldenExecutionTrace {
  if (!isPlainRecord(value)) {
    throw new TypeError('Expected a Golden Trace object.')
  }
  const { schemaVersion, provenance = 'synthetic', status, spans, observedResponse } = value
  if (
    schemaVersion !== 1 ||
    (provenance !== 'synthetic' && provenance !== 'recorded') ||
    (status !== 'ok' && status !== 'error') ||
    !Array.isArray(spans)
  ) {
    throw new TypeError('Invalid Golden Trace JSON.')
  }
  const steps = Array.from(spans, readSpan)
  const clean = observedResponse === undefined ? undefined : sanitizeRecord(observedResponse)
  return {
    schemaVersion,
    provenance,
    orchestrationName: readText(value['orchestrationName']),
    omwObjectName: readText(value['omwObjectName']),
    capturedAt: readText(value['capturedAt']),
    environment: readText(value['environment']),
    totalDurationMs: readDuration(value['totalDurationMs']),
    status,
    payload: sanitizeRecord(value['payload']),
    spans: steps,
    ...pathSource(value['pathSource'], status, steps),
    ...(clean === undefined ? {} : { observedResponse: clean }),
  }
}
