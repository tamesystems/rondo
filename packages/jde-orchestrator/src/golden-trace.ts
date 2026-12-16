import { validateAndSimulateContract } from './contract-sim.ts'
import type { OrchestrationDocument, OrchestrationStepNode } from './graph-ir.ts'

// Capture & replay Golden Traces with per-step latency profiling, explicit provenance
// (`recorded` vs `synthetic`), and recursive secret redaction so captured execution fixtures
// can be committed safely to version control and CI.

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
 * Single step execution span recorded inside a `GoldenExecutionTrace`.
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
 * Options configuring `captureGoldenTrace`.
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
  /(password|passwd|secret|token|authorization|apikey|api_key|bearer|ssn|privatekey|private_key|credential)/i

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function hasNonEmptyRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return isPlainRecord(value) && Object.keys(value).length > 0
}

function redactValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(redactValue)
  }
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = SENSITIVE_KEY_RE.test(k) ? '[REDACTED]' : redactValue(v)
    }
    return out
  }
  return value
}

/**
 * Recursively redacts secret, token, credential, and PII keys before persisting a Golden Trace.
 *
 * @public
 */
export function sanitizeTracePayload(
  payload: Readonly<Record<string, unknown>>,
): Readonly<Record<string, unknown>> {
  return redactValue(payload) as Readonly<Record<string, unknown>>
}

/**
 * Returns `true` when `trace` is explicitly marked `'recorded'` and carries non-empty redacted
 * observed response evidence.
 *
 * @public
 */
export function isRecordedGoldenTrace(trace: GoldenExecutionTrace): boolean {
  return trace.provenance === 'recorded' && hasNonEmptyRecord(trace.observedResponse)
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

function buildGoldenTraceSpans(
  traceSteps: ReturnType<typeof validateAndSimulateContract>['trace'],
  options: CaptureGoldenTraceOptions | undefined,
): { readonly spans: readonly GoldenTraceStepSpan[]; readonly totalDurationMs: number } {
  const rawSpans = traceSteps.map((step) => {
    const measured = options?.measuredStepMs?.[step.stepId]
    const durationMs =
      measured !== undefined && Number.isFinite(measured)
        ? Math.max(1, Math.round(measured))
        : (DEFAULT_LATENCY_BY_TYPE[step.stepType] ?? 30)
    return {
      stepId: step.stepId,
      stepName: step.stepName,
      stepType: step.stepType,
      durationMs,
      status: options?.failedStepId === step.stepId ? ('error' as const) : ('ok' as const),
      resolvedInputs: sanitizeTracePayload(step.resolvedInputs),
    }
  })
  const totalDurationMs = rawSpans.reduce((sum, s) => sum + s.durationMs, 0)
  const spans: GoldenTraceStepSpan[] = rawSpans.map((s) => ({
    ...s,
    bottleneck:
      totalDurationMs > 0 &&
      (s.durationMs >= 400 || (rawSpans.length > 1 && s.durationMs / totalDurationMs >= 0.48)),
  }))
  return { spans, totalDurationMs }
}

function extractObservedEvidence(
  options: CaptureGoldenTraceOptions | undefined,
): Readonly<Record<string, unknown>> | undefined {
  return hasNonEmptyRecord(options?.observedResponse) ? options?.observedResponse : undefined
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
  const stepKeyOf = traceStepKeyOf(options)
  const sim = validateAndSimulateContract(doc, payload, options?.ruleOverrides ?? {}, stepKeyOf)
  const { spans, totalDurationMs } = buildGoldenTraceSpans(sim.trace, options)
  const hasError = !sim.valid || spans.some((s) => s.status === 'error')
  const base: GoldenExecutionTrace = {
    schemaVersion: 1,
    provenance,
    orchestrationName: doc.name,
    omwObjectName: doc.omwObjectName,
    capturedAt: options?.capturedAt ?? new Date().toISOString(),
    environment: options?.environment ?? 'JDV920',
    totalDurationMs,
    status: hasError ? 'error' : 'ok',
    payload: sanitizeTracePayload(sim.normalizedPayload),
    spans,
  }
  return observed !== undefined
    ? { ...base, observedResponse: sanitizeTracePayload(observed) }
    : base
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
  return `${JSON.stringify(trace, null, 2)}\n`
}

/**
 * Parses and validates a JSON-serialized `GoldenExecutionTrace` (`schemaVersion: 1`).
 * Rejects `'recorded'` fixtures that lack non-empty `observedResponse` evidence.
 *
 * @public
 */
export function parseGoldenTraceJson(rawJson: string): ParseGoldenTraceResult {
  try {
    const parsed: unknown = JSON.parse(rawJson)
    if (
      !isPlainRecord(parsed) ||
      parsed['schemaVersion'] !== 1 ||
      !Array.isArray(parsed['spans'])
    ) {
      return {
        ok: false,
        error: 'Invalid Golden Trace JSON (expected schemaVersion: 1 and spans[]).',
      }
    }
    const rawProv = parsed['provenance']
    if (rawProv !== undefined && rawProv !== 'recorded' && rawProv !== 'synthetic') {
      return {
        ok: false,
        error: 'Invalid Golden Trace provenance (expected "recorded" or "synthetic").',
      }
    }
    const provenance: GoldenTraceProvenance = rawProv ?? 'synthetic'
    if (provenance === 'recorded' && !hasNonEmptyRecord(parsed['observedResponse'])) {
      return {
        ok: false,
        error:
          'Invalid recorded Golden Trace: provenance "recorded" requires a non-empty observedResponse object.',
      }
    }
    const trace: GoldenExecutionTrace = {
      ...(parsed as unknown as GoldenExecutionTrace),
      provenance,
    }
    return { ok: true, trace }
  } catch (caught: unknown) {
    return { ok: false, error: caught instanceof Error ? caught.message : String(caught) }
  }
}
