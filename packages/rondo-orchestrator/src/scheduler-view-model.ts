import type {
  StudioReadClient,
  StudioSchedulerData,
  StudioSchedulerEngineStatus,
  StudioSchedulerServiceEntry,
} from './studio-client.ts'

const ENGINE_BADGES = {
  running: { label: 'Running', icon: 'play', tone: 'success' },
  stopped: { label: 'Stopped', icon: 'minusCircle', tone: 'warning' },
  unknown: { label: 'Unknown', icon: 'clock', tone: 'neutral' },
} as const

export interface SchedulerViewInput {
  readonly clientMode: StudioReadClient['mode']
  readonly samplePreview: boolean
  readonly capabilityAvailable: boolean
  readonly readOnlyEnv: string | undefined
  readonly loadState: 'checking' | 'loaded' | 'failed'
  readonly data?: StudioSchedulerData | undefined
  /** Display time captured when the live read completed. */
  readonly checkedAt?: string | undefined
}

export interface SchedulerServiceRow extends StudioSchedulerServiceEntry {
  readonly canPause: boolean
}

export interface SchedulerViewState {
  readonly provenance: StudioSchedulerData['provenance']
  readonly isSampleData: boolean
  readonly sampleBadgeLabel: 'Sample data' | undefined
  readonly statusLine: string
  readonly errorBanner: string | undefined
  readonly engineBadge: (typeof ENGINE_BADGES)[StudioSchedulerEngineStatus]
  readonly autoStartScheduler: boolean | undefined
  readonly jobs: readonly SchedulerServiceRow[]
}

function confirmedSnapshot(
  input: SchedulerViewInput,
  provenance: StudioSchedulerData['provenance'],
): StudioSchedulerData | undefined {
  if (input.loadState !== 'loaded' || input.data?.provenance !== provenance) {
    return undefined
  }
  if (provenance === 'live' && !input.checkedAt?.trim()) {
    return undefined
  }
  return input.data
}

export function buildSchedulerViewState(input: SchedulerViewInput): SchedulerViewState {
  const isSampleData = input.clientMode === 'offline' || input.samplePreview
  const provenance = isSampleData ? 'sample' : 'live'
  const empty: SchedulerViewState = {
    provenance,
    isSampleData,
    sampleBadgeLabel: isSampleData ? 'Sample data' : undefined,
    statusLine: '',
    errorBanner: undefined,
    engineBadge: ENGINE_BADGES.unknown,
    autoStartScheduler: undefined,
    jobs: [],
  }
  if (!isSampleData && !input.capabilityAvailable) {
    return {
      ...empty,
      errorBanner: 'Scheduler data is unavailable in this JD Edwards environment.',
    }
  }
  if (input.loadState === 'checking') {
    return {
      ...empty,
      statusLine: isSampleData ? 'Loading sample data…' : 'Checking against JD Edwards…',
    }
  }
  const data = confirmedSnapshot(input, provenance)
  if (!data) {
    return {
      ...empty,
      errorBanner: isSampleData
        ? 'Sample scheduler data is unavailable.'
        : 'Could not check the scheduler in JD Edwards. Refresh to try again.',
    }
  }
  return {
    ...empty,
    statusLine: isSampleData ? 'Sample data' : `Matches JD Edwards as of ${input.checkedAt}`,
    engineBadge: ENGINE_BADGES[data.engineStatus],
    autoStartScheduler: data.autoStartScheduler,
    jobs: data.services.map((service) => ({
      ...service,
      canPause:
        input.readOnlyEnv === undefined &&
        service.status !== 'error' &&
        service.status !== 'unknown',
    })),
  }
}
