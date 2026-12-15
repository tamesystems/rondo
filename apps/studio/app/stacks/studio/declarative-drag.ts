// Shared D2 Declarative Dragging engine promoted to `@tamesystems/rondo-ui` so both Stacks VisualStudio
// and Orchestrator Studio FlowCanvas share one single-source-of-truth implementation.
export {
  createDomSampler,
  d,
  pickClosestTarget,
  sampleSpeculativeTargets,
  startDeclarativeDrag,
  type Candidate,
  type DragCandidate,
  type DragChoiceOptions,
  type DragSpec,
  type Grab,
  type Point,
  type SampledTarget,
  type Sampler,
  type StartDragOptions,
} from '@tamesystems/rondo-ui'
