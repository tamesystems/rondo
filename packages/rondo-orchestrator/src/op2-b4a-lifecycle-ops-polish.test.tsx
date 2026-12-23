// @vitest-environment happy-dom
import { createRoot } from 'remix/component'
import { afterEach, beforeEach, expect, it, vi } from 'vite-plus/test'
import { renderOperationsTab, renderTestSuitesCard } from './OperationsAndDebugPanels.tsx'
import { buildSchedulerViewState } from './scheduler-view-model.ts'

CSSStyleSheet.prototype.insertRule = () => 0
let root: ReturnType<typeof createRoot>
let container: HTMLElement
beforeEach(() => {
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})
afterEach(() => {
  root.dispose()
  container.remove()
})
const raw =
  'HTTP 500 Internal Server Error: java.lang.RuntimeException: Connection refused\n at example.run()'
function ops(source: 'job' | 'run' = 'job') {
  const job = {
    jobName: 'Sync',
    serviceName: 'Sync',
    status: 'error' as const,
    autoStart: true,
    canPause: true,
    p95Ms: 150,
    slaTargetMs: 100,
    lastException: source === 'job' ? raw : undefined,
  }
  const scheduler = buildSchedulerViewState({
    clientMode: 'offline',
    samplePreview: true,
    capabilityAvailable: true,
    readOnlyEnv: undefined,
    loadState: 'loaded',
  })
  root.render(
    renderOperationsTab({
      scheduler: { ...scheduler, errorBanner: undefined, jobs: [job] },
      checking: false,
      detail: undefined,
      failedRuns:
        source === 'run'
          ? [
              {
                runId: '123',
                orchestrationName: 'Sync',
                failedAt: '12:00',
                failedStepName: 'Read',
                durationMs: 150,
                payload: {},
                errorMessage: raw,
              },
            ]
          : [],
      isLiveMode: false,
      tools: [],
      onLaunch: vi.fn(),
      onRefresh: vi.fn(),
      onTogglePreview: vi.fn(),
      onToggleJobPause: vi.fn(),
    }),
  )
  root.flush()
}
function button(label: string) {
  return Array.from(container.querySelectorAll('button')).find(
    (b) => b.textContent?.trim() === label,
  )!
}
it('disables Pause for an errored sample job', () => {
  ops()
  expect(button('Pause').disabled).toBe(true)
})
it('shows P95 with an icon and label for an SLA breach', () => {
  ops()
  const metric = container.querySelector('[data-metric="p95"]')
  expect(metric?.textContent).toContain('P95 150 ms')
  expect(metric?.textContent).toContain('SLA exceeded')
  expect(metric?.querySelector('svg')).toBeTruthy()
})
it.each(['job', 'run'] as const)('summarizes the %s error until disclosed', async (source) => {
  ops(source)
  const headline = Array.from(container.querySelectorAll('div')).find(
    (el) => el.children.length === 0 && el.textContent.startsWith('The connection was refused.'),
  )
  expect(headline?.textContent).not.toMatch(/HTTP 500|java\.lang/)
  expect(container.textContent).toContain(raw.split('\n')[0])
  expect(container.textContent).not.toContain('at example.run()')
  button('Show raw error').click()
  await Promise.resolve()
  root.flush()
  expect(container.textContent).toContain(raw)
  button('Hide raw error').click()
  await Promise.resolve()
  root.flush()
  expect(container.textContent).not.toContain(raw)
})
it('reserves confirmation guidance for live suites without repeating the risk badge', () => {
  for (const canRunLive of [false, true]) {
    root.render(
      renderTestSuitesCard({
        cases: [],
        results: [],
        canRunLive,
        liveBusy: false,
        onRunDrySuite: vi.fn(),
        onRunLiveSuite: vi.fn(),
        onCaptureGolden: vi.fn(),
        riskAssessment: {
          riskLevel: 'mutates-jde',
          riskProfile: 'mutates-jde',
          riskReason: 'Writes records',
          requiresConfirmation: true,
          findings: [],
          hasCycle: false,
          unresolvedRefs: [],
          hasUnresolvedDependencies: false,
        },
      }),
    )
    root.flush()
    expect(container.textContent).not.toContain('Mutates JDE')
    expect(container.textContent).not.toContain('Changes JD Edwards data')
    expect(container.textContent).not.toContain('Confirm Live')
    expect(container.textContent?.includes('Live suite runs prompt for confirmation')).toBe(
      canRunLive,
    )
  }
})
