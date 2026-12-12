// Shared D2 Declarative Dragging engine promoted to `@tamesystems/rondo-ui` so both Stacks VisualStudio
// and Orchestrator Studio FlowCanvas share one single-source-of-truth implementation.
export {
  d,
  pickClosestTarget,
  sampleSpeculativeTargets,
  startDeclarativeDrag,
  type DragCandidate,
  type DragSpec,
  type SampledTarget,
  type StartDragOptions,
} from '@tamesystems/rondo-ui'
