import rules16Fixture from '../../../fixtures/orchestrator/canvas/rules-16.json' with { type: 'json' }
import steps15Fixture from '../../../fixtures/orchestrator/canvas/steps-15.json' with { type: 'json' }
import steps50Fixture from '../../../fixtures/orchestrator/canvas/steps-50.json' with { type: 'json' }
import steps200Fixture from '../../../fixtures/orchestrator/canvas/steps-200.json' with { type: 'json' }

import type { CanvasWorkObserver, CanvasStageRenderPhase } from './canvas-work.ts'
import { parseOrchestrationMetadata, type OrchestrationDocument } from './graph-ir.ts'
import { createOfflineStudioClient } from './sample-studio.ts'
import type { StudioReadClient } from './studio-client.ts'

// Test-only canvas work counters, fixture loading and Studio client helpers.
// Production code never imports this module; counts come from the minimal CanvasWorkObserver port.

export interface CanvasFixtureStep {
  readonly id: string
  readonly name: string
  readonly type: string
  readonly omwObjectName?: string
  readonly description?: string
  readonly transformations?: readonly { readonly input: string; readonly output: string }[]
  readonly trueActions?: readonly CanvasFixtureStep[]
  readonly falseActions?: readonly CanvasFixtureStep[]
}

export interface CanvasFixtureData {
  readonly schemaVersion: 1
  readonly fixture: string
  readonly synthetic: true
  readonly provenance: 'synthetic'
  readonly label: string
  readonly expectedSteps: number
  readonly dragStepId: string
  readonly counts: {
    readonly steps: number
    readonly rules: number
    readonly nestedRules: number
    readonly emptyArms: number
    readonly sideBySideLanes: number
    readonly branchDepth: number
    readonly lanes: number
  }
  readonly metaData: {
    readonly name: string
    readonly shortDesc: string
    readonly description: string
    readonly productCode: string
    readonly orchestrationSteps: readonly CanvasFixtureStep[]
  }
}

export interface CanvasWorkCounts {
  readonly landingPreparations: number
  readonly speculativeCandidateRenders: number
  readonly speculativeCandidateCardRenders: number
  readonly measurementRenders: number
  readonly layoutVisits: number
  readonly dragFrameCardRendersTotal: number
  readonly cardRendersPerDragFrame: number
  readonly analysisRequests: number
}

export interface CanvasWorkCounterHandle {
  readonly observer: CanvasWorkObserver
  snapshot(): CanvasWorkCounts
  reset(): void
}

/** Collects canvas work counts from the optional observer port without production globals. */
export function createCanvasWorkCounters(): CanvasWorkCounterHandle {
  let landingPreparations = 0
  let speculativeCandidateRenders = 0
  let speculativeCandidateCardRenders = 0
  let measurementRenders = 0
  let layoutVisits = 0
  let dragFrameCardRendersTotal = 0
  let cardRendersPerDragFrame = 0
  let analysisRequests = 0

  const observer: CanvasWorkObserver = {
    landingPrepared() {
      landingPreparations += 1
    },
    stageRendered(phase: CanvasStageRenderPhase, cardCount: number) {
      layoutVisits += 1
      if (phase === 'speculative') {
        speculativeCandidateRenders += 1
        speculativeCandidateCardRenders += cardCount
      } else if (phase === 'drag-preview') {
        dragFrameCardRendersTotal += cardCount
        cardRendersPerDragFrame = Math.max(cardRendersPerDragFrame, cardCount)
      }
    },
    measurementRender() {
      measurementRenders += 1
    },
    analysisRequested() {
      analysisRequests += 1
    },
  }

  return {
    observer,
    snapshot() {
      return {
        landingPreparations,
        speculativeCandidateRenders,
        speculativeCandidateCardRenders,
        measurementRenders,
        layoutVisits,
        dragFrameCardRendersTotal,
        cardRendersPerDragFrame,
        analysisRequests,
      }
    },
    reset() {
      landingPreparations = 0
      speculativeCandidateRenders = 0
      speculativeCandidateCardRenders = 0
      measurementRenders = 0
      layoutVisits = 0
      dragFrameCardRendersTotal = 0
      cardRendersPerDragFrame = 0
      analysisRequests = 0
    },
  }
}

export const CANVAS_FIXTURE_NAMES = ['steps-15', 'steps-50', 'steps-200', 'rules-16'] as const

export type CanvasFixtureName = (typeof CANVAS_FIXTURE_NAMES)[number]

const CANVAS_FIXTURES: Readonly<Record<CanvasFixtureName, CanvasFixtureData>> = {
  'steps-15': steps15Fixture as unknown as CanvasFixtureData,
  'steps-50': steps50Fixture as unknown as CanvasFixtureData,
  'steps-200': steps200Fixture as unknown as CanvasFixtureData,
  'rules-16': rules16Fixture as unknown as CanvasFixtureData,
}

export function loadCanvasFixture(name: CanvasFixtureName): CanvasFixtureData {
  return structuredClone(CANVAS_FIXTURES[name])
}

export function canvasFixtureDocument(fixture: CanvasFixtureData): OrchestrationDocument {
  return parseOrchestrationMetadata(fixture.metaData as unknown as Record<string, unknown>, {
    omwObjectName: fixture.metaData.name,
    name: fixture.metaData.name,
    description: fixture.metaData.description,
    productCode: fixture.metaData.productCode,
    lifecycle: 'personal',
  })
}

export function createCanvasFixtureStudioClient(fixture: CanvasFixtureData): StudioReadClient {
  const base = createOfflineStudioClient()
  const item = {
    componentId: 'orchestration' as const,
    udoType: 'ORCH' as const,
    omwObjectName: fixture.metaData.name,
    name: fixture.metaData.name,
    description: fixture.metaData.description,
    productCode: fixture.metaData.productCode,
    category: 'Synthetic',
    group: 'Shared',
    lifecycle: 'personal' as const,
  }
  const never = <T>(): Promise<T> => new Promise<T>(() => undefined)
  return {
    ...base,
    async listComponentTree(componentId) {
      if (componentId === 'orchestration') {
        return [item]
      }
      return []
    },
    async getSingleUdo(udoType, omwObjectName) {
      if (omwObjectName === fixture.metaData.name) {
        return {
          omwObjectName: fixture.metaData.name,
          name: fixture.metaData.name,
          udoType,
          description: fixture.metaData.description,
          productCode: fixture.metaData.productCode,
          category: 'Synthetic',
          lifecycle: 'personal',
          metaData: structuredClone(fixture.metaData) as unknown as Record<string, unknown>,
          rawEnvelope: {},
        }
      }
      return never()
    },
    getDependencies() {
      return never()
    },
    getStudioVersion() {
      return never()
    },
    getActionSecurity() {
      return never()
    },
    getJasMonitorUrl() {
      return never()
    },
  }
}
