import { validateAndSimulateContract } from './contract-sim.ts'
import type { OrchestrationDocument } from './graph-ir.ts'

// Capture & replay Golden Traces with per-step latency profiling and recursive secret redaction
// so captured execution fixtures can be committed safely to version control and CI.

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
  readonly orchestrationName: string
  readonly omwObjectName: string
  readonly capturedAt: string
  readonly environment: string
  readonly totalDurationMs: number
  readonly status: 'ok' | 'error'
  readonly payload: Readonly<Record<string, unknown>>
  readonly spans: readonly GoldenTraceStepSpan[]
}

/**
 * Options configuring `captureGoldenTrace`.
 *
 * @public
 */
export interface CaptureGoldenTraceOptions {
  readonly environment?: string | undefined
  readonly capturedAt?: string | undefined
  readonly ruleOverrides?: Readonly<Record<string, boolean>> | undefined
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
  Unknown: 30,
}

/**
 * Captures a sanitized `GoldenExecutionTrace` with step-level latency spans and bottleneck flags.
 *
 * @public
 */
export function captureGoldenTrace(
  doc: OrchestrationDocument,
  payload: Readonly<Record<string, unknown>>,
  options?: CaptureGoldenTraceOptions,
): GoldenExecutionTrace {
  const sim = validateAndSimulateContract(doc, payload, options?.ruleOverrides ?? {})
  const rawSpans = sim.trace.map((step) => {
    const measured = options?.measuredStepMs?.[step.stepId]
    const durationMs =
      measured !== undefined && Number.isFinite(measured)
        ? Math.max(1, Math.round(measured))
        : (DEFAULT_LATENCY_BY_TYPE[step.stepType] ?? 30)
    const isErr = options?.failedStepId === step.stepId
    return {
      stepId: step.stepId,
      stepName: step.stepName,
      stepType: step.stepType,
      durationMs,
      status: isErr ? ('error' as const) : ('ok' as const),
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

  return {
    schemaVersion: 1,
    orchestrationName: doc.name,
    omwObjectName: doc.omwObjectName,
    capturedAt: options?.capturedAt ?? new Date().toISOString(),
    environment: options?.environment ?? 'JDV920',
    totalDurationMs,
    status: spans.some((s) => s.status === 'error') || !sim.valid ? 'error' : 'ok',
    payload: sanitizeTracePayload(sim.normalizedPayload),
    spans,
  }
}

/**
 * Projects a `GoldenExecutionTrace` into a lookup map keyed by `stepId`.
 *
 * @public
 */
export function buildFlowStepTimingsMap(
  trace: GoldenExecutionTrace | undefined,
): ReadonlyMap<string, FlowStepTiming> {
  const map = new Map<string, FlowStepTiming>()
  if (!trace) {
    return map
  }
  for (const span of trace.spans) {
    map.set(span.stepId, {
      durationMs: span.durationMs,
      status: span.status,
      bottleneck: span.bottleneck,
    })
  }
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
 *
 * @public
 */
export function parseGoldenTraceJson(rawJson: string): ParseGoldenTraceResult {
  try {
    const parsed: unknown = JSON.parse(rawJson)
    if (
      parsed === null ||
      typeof parsed !== 'object' ||
      (parsed as Record<string, unknown>)['schemaVersion'] !== 1 ||
      !Array.isArray((parsed as Record<string, unknown>)['spans'])
    ) {
      return {
        ok: false,
        error: 'Invalid Golden Trace JSON (expected schemaVersion: 1 and spans[]).',
      }
    }
    return { ok: true, trace: parsed as GoldenExecutionTrace }
  } catch (caught: unknown) {
    return { ok: false, error: caught instanceof Error ? caught.message : String(caught) }
  }
}
