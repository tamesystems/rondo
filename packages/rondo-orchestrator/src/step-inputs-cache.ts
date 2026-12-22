import type { OrchestrationDocument, OrchestrationStepNode } from './graph-ir.ts'
import type { StepIndex, StepKey } from './step-index.ts'
import type { StudioReadClient, StudioStepInputInfo } from './studio-client.ts'
import { executionOrigin } from './test-suites.ts'
import { stepNodeKeyMap } from './workbench-doc.ts'

type Inputs = readonly StudioStepInputInfo[]

interface CacheEntry {
  readonly request: Promise<Inputs>
  inputs?: Inputs
  /** Kept until invalidated, so a failing component is reported instead of refetched in a loop. */
  error?: string
}

/** Step inputs per `(connection origin, environment, omwObjectName)`, one request each. */
export class StepInputsCache {
  readonly #entries = new Map<string, CacheEntry>()

  inputsFor(client: StudioReadClient, omwObjectName: string): Inputs | undefined {
    return this.#entries.get(cacheKey(client, omwObjectName))?.inputs
  }

  errorFor(client: StudioReadClient, omwObjectName: string): string | undefined {
    return this.#entries.get(cacheKey(client, omwObjectName))?.error
  }

  invalidate(client: StudioReadClient, omwObjectName: string): void {
    this.#entries.delete(cacheKey(client, omwObjectName))
  }

  clear(): void {
    this.#entries.clear()
  }

  /** Joins or starts the request. A stale or invalidated reply is not recorded or announced. */
  load(
    client: StudioReadClient,
    omwObjectName: string,
    isCurrent: () => boolean,
    onUpdate: () => void,
  ): void {
    const key = cacheKey(client, omwObjectName)
    let entry = this.#entries.get(key)
    if (entry?.inputs !== undefined || entry?.error !== undefined) {
      return
    }
    if (entry === undefined) {
      entry = { request: client.getStepInputs({ omwObjectName }) }
      this.#entries.set(key, entry)
    }
    const joined = entry
    const settle = (record: () => void): void => {
      if (isCurrent() && this.#entries.get(key) === joined) {
        record()
        onUpdate()
      }
    }
    void joined.request.then(
      (inputs) => settle(() => (joined.inputs = inputs)),
      (error: unknown) =>
        settle(() => (joined.error = error instanceof Error ? error.message : String(error))),
    )
  }
}

function cacheKey(client: StudioReadClient, omwObjectName: string): string {
  const origin = executionOrigin(client.endpoint, globalThis.location?.origin)
  return JSON.stringify([origin || client.endpoint, client.environment, omwObjectName])
}

/** Counts required inputs that have neither a mapped source nor a mapping default. */
export function countUnmappedRequiredStepInputs(
  step: OrchestrationStepNode,
  stepInputs: Inputs,
): number {
  return stepInputs.filter(
    (input) =>
      input.required === true &&
      !step.transformations.some(
        (row) =>
          row.target === input.name && (row.source.trim() !== '' || row.defaultValue !== undefined),
      ),
  ).length
}

/** Unmapped counts for root and branch steps whose inputs are known; zero counts are omitted. */
export function computeStepUnmappedCounts(
  doc: OrchestrationDocument,
  stepIndex: StepIndex,
  lookupInputs: (udoName: string) => Inputs | undefined,
): ReadonlyMap<StepKey, number> {
  const counts = new Map<StepKey, number>()
  for (const [step, key] of stepNodeKeyMap(doc, stepIndex)) {
    const inputs = step.udoName ? lookupInputs(step.udoName) : undefined
    const count = inputs === undefined ? 0 : countUnmappedRequiredStepInputs(step, inputs)
    if (count > 0) {
      counts.set(key, count)
    }
  }
  return counts
}

function boundNames(steps: readonly OrchestrationStepNode[]): readonly string[] {
  return steps.flatMap((step) => [
    ...(step.udoName ? [step.udoName] : []),
    ...boundNames(step.trueActions),
    ...boundNames(step.falseActions),
  ])
}

export function prefetchOrchestrationStepInputs(
  client: StudioReadClient,
  doc: OrchestrationDocument,
  cache: StepInputsCache,
  isCurrent: () => boolean,
  onUpdate: () => void,
): void {
  for (const omwObjectName of new Set(boundNames(doc.steps))) {
    cache.load(client, omwObjectName, isCurrent, onUpdate)
  }
}
