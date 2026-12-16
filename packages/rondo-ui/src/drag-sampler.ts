import { createRoot, type RemixNode } from 'remix/component'

import type { Candidate, Grab, Point, Sampler } from './drag-choice.ts'
import { color, density, font } from './styles.ts'

function escapeAttrValue(value: string): string {
  return value.replaceAll('\\', '\\\\').replaceAll('"', '\\"')
}

export function findDragElement(root: ParentNode, dragKey: string): HTMLElement | null {
  return root.querySelector<HTMLElement>(`[data-drag-id="${escapeAttrValue(dragKey)}"]`)
}

function readZoom(zoom: number | (() => number) | undefined): number {
  if (typeof zoom === 'function') {
    return zoom()
  }
  return zoom ?? 1
}

export interface DragWorkObserver {
  /** One off-screen candidate probe render. */
  measurementRender?(): void
}

export interface DomSamplerOptions<S> {
  readonly hostEl: HTMLElement
  readonly dragKey: string
  readonly renderCandidate: (state: S) => RemixNode
  readonly zoom?: number | (() => number) | undefined
  readonly observer?: DragWorkObserver | undefined
}

const synchronousResults = new WeakMap<object, ReadonlyMap<string, Point>>()

/**
 * Browser DOM measurement is synchronous, so its resolved Promise also carries the immediate
 * result for the shell to apply in the same frame. Async samplers resolve only through `then`.
 */
export function readSynchronousSamplerResult(
  value: unknown,
): ReadonlyMap<string, Point> | undefined {
  return typeof value === 'object' && value !== null ? synchronousResults.get(value) : undefined
}

function synchronousResult(map: ReadonlyMap<string, Point>): Promise<ReadonlyMap<string, Point>> {
  const result = Promise.resolve(map)
  synchronousResults.set(result, map)
  return result
}

export interface StackingSamplerOptions<M, S> {
  readonly hostEl: HTMLElement
  readonly dragKey: string
  readonly zoom?: number | (() => number) | undefined
  readonly prepare: (options: {
    readonly candidates: readonly Candidate<M, S>[]
    readonly grab: Grab
    readonly zoom: number
    readonly signal: AbortSignal
  }) => ReadonlyMap<string, Point> | undefined
  readonly fallback?: Sampler<M, S> | undefined
}

/**
 * Stacked-list arithmetic sampler: reads one batch of current DOM sizes and computes every
 * candidate landing without rendering candidate DOM. Falls back to DOM sampling only when the
 * measured geometry is unavailable or inconsistent.
 */
export function createStackingSampler<M, S>(options: StackingSamplerOptions<M, S>): Sampler<M, S> {
  return {
    prepare(
      candidates: readonly Candidate<M, S>[],
      grab: Grab,
      signal: AbortSignal,
    ): Promise<ReadonlyMap<string, Point>> {
      const empty = new Map<string, Point>()
      if (signal.aborted) {
        return synchronousResult(empty)
      }
      const landings = options.prepare({
        candidates,
        grab,
        zoom: readZoom(options.zoom),
        signal,
      })
      if (landings === undefined) {
        if (options.fallback !== undefined) {
          return options.fallback.prepare(candidates, grab, signal)
        }
        return synchronousResult(empty)
      }
      return synchronousResult(landings)
    },
  }
}

/**
 * Browser-layout sampler: speculatively renders each declared candidate off-screen once, reads
 * the dragged grip point in unscaled layout coordinates, and releases every probe DOM node.
 */
export function createDomSampler<M, S>(options: DomSamplerOptions<S>): Sampler<M, S> {
  return {
    prepare(
      candidates: readonly Candidate<M, S>[],
      grab: Grab,
      signal: AbortSignal,
    ): Promise<ReadonlyMap<string, Point>> {
      const landings = new Map<string, Point>()
      if (signal.aborted) {
        const aborted = Promise.resolve(landings)
        synchronousResults.set(aborted, landings)
        return aborted
      }
      const hostRect = options.hostEl.getBoundingClientRect()
      const zoom = readZoom(options.zoom)
      const unscaledHostWidth = hostRect.width / zoom
      const probeWidth = unscaledHostWidth > 320 ? unscaledHostWidth : 320
      const probe = document.createElement('div')
      probe.setAttribute('aria-hidden', 'true')
      probe.setAttribute('data-drag-probe', 'true')
      Object.assign(probe.style, {
        position: 'fixed',
        top: '0px',
        left: '-10000px',
        width: `${probeWidth}px`,
        visibility: 'hidden',
        pointerEvents: 'none',
        boxSizing: 'border-box',
        fontFamily: font.family,
        fontSize: density.bodyFontSize,
        lineHeight: '1.45',
        color: color.text,
      })
      document.body.append(probe)
      const probeRoot = createRoot(probe)
      try {
        for (const candidate of candidates) {
          if (signal.aborted) {
            landings.clear()
            break
          }
          options.observer?.measurementRender?.()
          probeRoot.render(options.renderCandidate(candidate.state()))
          probeRoot.flush()
          const el = findDragElement(probe, options.dragKey)
          if (el === null) {
            continue
          }
          const probeRect = probe.getBoundingClientRect()
          const rect = el.getBoundingClientRect()
          landings.set(candidate.id, {
            x: rect.left - probeRect.left + grab.x,
            y: rect.top - probeRect.top + grab.y,
          })
        }
      } finally {
        probeRoot.dispose()
        probe.remove()
      }
      return synchronousResult(landings)
    },
  }
}
