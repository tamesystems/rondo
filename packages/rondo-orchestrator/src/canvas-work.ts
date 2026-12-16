// Minimal observer port for canvas work counters (no globals, timers or test-only branches).
// Tests and benchmarks inject an implementation; production passes none and pays no cost.

export type CanvasStageRenderPhase = 'stage' | 'speculative' | 'drag-preview'

export interface CanvasWorkObserver {
  /** One declarative drag landing preparation computed by a canvas editor. */
  landingPrepared?(): void
  /** One full Flow layout pass computed for a rendered stage or shown drag candidate. */
  layoutComputed?(): void
  /** One rendered stage tree with the number of step cards rendered in it. */
  stageRendered?(phase: CanvasStageRenderPhase, cardCount: number): void
  /** One off-screen candidate measurement render performed by the drag engine. */
  measurementRender?(): void
  /** One orchestration graph analysis requested by Studio. */
  analysisRequested?(): void
}
