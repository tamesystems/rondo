// @vitest-environment happy-dom
import { createRoot } from 'remix/component'
import { afterEach, beforeEach, expect, it, vi } from 'vite-plus/test'
import { OrchestratorStudio, createOfflineStudioClient } from './index.ts'
import type { StudioReadClient, StudioSchedulerData } from './studio-client.ts'

const snapshot: StudioSchedulerData = {
  provenance: 'live',
  engineStatus: 'running',
  autoStartScheduler: false,
  services: [
    {
      serviceName: 'Reconcile invoices',
      jobName: 'Invoice check',
      scheduleName: 'Weekdays',
      status: 'scheduled',
      lastRun: 'Monday 10:00',
      nextRun: 'Tuesday 10:00',
      autoStart: true,
    },
    {
      serviceName: 'Close orders',
      jobName: 'Order close',
      scheduleName: 'Month end',
      status: 'error',
      autoStart: false,
    },
  ],
}

function live(getSchedulerData: StudioReadClient['getSchedulerData']): StudioReadClient {
  return { ...createOfflineStudioClient(), mode: 'live', environment: 'JDV920', getSchedulerData }
}

let root: ReturnType<typeof createRoot>
let container: HTMLElement
beforeEach(() => {
  vi.spyOn(CSSStyleSheet.prototype, 'insertRule').mockReturnValue(0)
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})
afterEach(() => {
  root.dispose()
  container.remove()
  vi.restoreAllMocks()
  localStorage.clear()
})
async function settle() {
  await new Promise((resolve) => setTimeout(resolve, 25))
  root.flush()
}
function panel() {
  return container.querySelector<HTMLElement>('main [role="tabpanel"]')!
}
function button(label: string, parent: Element = container) {
  const match = Array.from(parent.querySelectorAll('button')).find(
    (btn) => btn.textContent.trim() === label,
  )
  expect(match, label).toBeDefined()
  return match!
}
async function press(label: string) {
  button(label).click()
  await settle()
}
async function mount(client: StudioReadClient) {
  root.render(<OrchestratorStudio studioClient={client} />)
  root.flush()
  await settle()
}
function rows() {
  return Array.from(panel().querySelectorAll<HTMLTableRowElement>('tbody tr'))
}
function expectNoSnapshot() {
  expect(panel().textContent).not.toMatch(/Matches JD Edwards|Nightly restock|Reconcile invoices/)
  expect(panel().querySelector('[title="Sample data"]')).toBeNull()
  expect(rows()).toHaveLength(0)
}

it('checks live scheduler rows on opening Ops and replaces the snapshot on refresh', async () => {
  const pending = Promise.withResolvers<StudioSchedulerData>()
  const read = vi
    .fn<StudioReadClient['getSchedulerData']>()
    .mockReturnValueOnce(pending.promise)
    .mockResolvedValueOnce({ ...snapshot, engineStatus: 'stopped', services: [] })
    .mockResolvedValueOnce({ ...snapshot, engineStatus: 'unknown' })
  await mount(live(read))
  expect(read).not.toHaveBeenCalled()
  await press('Ops')
  expect(read).toHaveBeenCalledTimes(1)
  const line = panel().querySelector('[role="status"]')
  expect(line?.textContent).toContain('Checking against JD Edwards…')
  expectNoSnapshot()
  pending.resolve(snapshot)
  await settle()
  expect(panel().querySelector('[role="status"]')).toBe(line)
  expect(line?.textContent).toMatch(/Matches JD Edwards as of .+/)
  expect(panel().querySelector('[title="Scheduler running"]')).not.toBeNull()
  expect(panel().textContent).not.toContain('Sample data')
  expect(Array.from(panel().querySelectorAll('th'), (th) => th.textContent)).toEqual([
    'Orchestration',
    'Schedule',
    'Status',
    'Last run',
    'Next run',
    'Auto-start',
    'Action',
  ])
  expect(rows().map((row) => Array.from(row.cells, (cell) => cell.textContent))).toEqual([
    [
      expect.stringContaining('Reconcile invoices'),
      expect.stringContaining('Weekdays'),
      'Scheduled',
      'Monday 10:00',
      'Tuesday 10:00',
      'Yes',
      'Pause',
    ],
    [
      expect.stringContaining('Close orders'),
      expect.stringContaining('Month end'),
      'Error',
      '—',
      '—',
      'No',
      'Pause',
    ],
  ])
  expect(panel().textContent).toContain('Invoice check')
  expect(panel().textContent).toContain('Scheduler auto-start: No')
  expect(panel().textContent).toContain('JDV920 is read-only')
  expect(button('Pause', rows()[0]).disabled).toBe(true)
  await press('Refresh')
  expect(read).toHaveBeenCalledTimes(2)
  expect(panel().textContent).toContain('Scheduler stopped')
  expect(panel().textContent).toContain('No scheduled jobs')
  expect(rows()).toHaveLength(0)
  await press('Refresh')
  expect(panel().textContent).toContain('Scheduler status unknown')
})

it('discards a late scheduler response after switching Studio connections', async () => {
  const prior = Promise.withResolvers<StudioSchedulerData>()
  const read = vi.fn(() => prior.promise)
  await mount(live(read))
  await press('Ops')
  expect(read).toHaveBeenCalledTimes(1)
  await mount(live(async () => ({ ...snapshot, engineStatus: 'stopped', services: [] })))
  if (button('Ops').getAttribute('aria-selected') !== 'true') {
    await press('Ops')
  }
  prior.resolve(snapshot)
  await settle()
  expect(panel().textContent).toContain('Scheduler stopped')
  expect(panel().textContent).not.toContain('Reconcile invoices')
})

it('clears live jobs on failure and exposes scheduler details and retry without samples', async () => {
  const read = vi
    .fn<StudioReadClient['getSchedulerData']>()
    .mockRejectedValueOnce(new Error('Scheduler access denied'))
    .mockResolvedValueOnce(snapshot)
    .mockResolvedValueOnce(await createOfflineStudioClient().getSchedulerData())
  await mount(live(read))
  await press('Ops')
  expect(panel().textContent).toContain('Could not check the scheduler in JD Edwards')
  expectNoSnapshot()
  expect(panel().textContent).not.toContain('Scheduler access denied')
  await press('Show error details')
  expect(panel().textContent).toContain('Scheduler access denied')
  await press('Try again')
  expect(panel().textContent).toContain('Reconcile invoices')
  expect(panel().textContent).not.toContain('Scheduler access denied')
  await press('Refresh')
  expectNoSnapshot()
  expect(panel().textContent).toContain('Try again')
})

it('reports an unavailable scheduler capability without claiming a live match', async () => {
  const client = live(async () => snapshot)
  Reflect.deleteProperty(client, 'getSchedulerData')
  await mount(client)
  await press('Ops')
  expect(panel().textContent).toContain(
    'Scheduler data is unavailable in this JD Edwards environment.',
  )
  expectNoSnapshot()
  expect(panel().textContent).toContain('Try again')
  await press('Show error details')
  expect(panel().textContent).toContain('This connection does not provide scheduler data.')
})

it('labels both offline and explicit preview jobs as sample data and rechecks on exit', async () => {
  await mount(createOfflineStudioClient())
  await press('Ops')
  expect(panel().querySelector('[title="Sample data"]')).not.toBeNull()
  expect(panel().textContent).not.toContain('Matches JD Edwards')
  const read = vi.fn(async () => snapshot)
  await mount(live(read))
  if (button('Ops').getAttribute('aria-selected') !== 'true') {
    await press('Ops')
  }
  await press('Preview sample data')
  expect(panel().querySelector('[title="Sample data"]')).not.toBeNull()
  expect(panel().textContent).toContain('Nightly restock')
  expect(panel().textContent).not.toMatch(/Matches JD Edwards|Reconcile invoices/)
  expect(button('Pause', rows()[0]).disabled).toBe(true)
  await press('Exit sample preview')
  expect(read).toHaveBeenCalledTimes(2)
  expect(panel().textContent).toContain('Matches JD Edwards')
  expect(panel().textContent).not.toMatch(/Sample data|Nightly restock/)
})

it('disables Pause on error jobs and keeps sample auto-start values beside each job', async () => {
  await mount(createOfflineStudioClient())
  await press('Ops')
  expect(
    Array.from(panel().querySelectorAll('button'))
      .filter((b) => b.textContent === 'Pause')
      .map((b) => b.disabled),
  ).toEqual([false, false, true])
  expect(rows().map((row) => row.cells[5]?.textContent)).toEqual(['Yes', 'Yes', 'No'])
  expect(button('Pause', rows()[2]).disabled).toBe(true)
  button('Pause', rows()[0]).click()
  await settle()
  expect(button('Resume', rows()[0]).disabled).toBe(false)
})

it('ignores older scheduler reads after preview and preserves unknown job flags', async () => {
  const prior = Promise.withResolvers<StudioSchedulerData>()
  const read = vi
    .fn<StudioReadClient['getSchedulerData']>()
    .mockReturnValueOnce(prior.promise)
    .mockResolvedValueOnce({
      ...snapshot,
      services: [{ ...snapshot.services[0]!, status: 'unknown', autoStart: undefined }],
    })
  await mount(live(read))
  await press('Ops')
  await press('Preview sample data')
  expect(panel().textContent).toContain('Nightly restock')
  await press('Exit sample preview')
  expect(read).toHaveBeenCalledTimes(2)
  prior.reject(new Error('Late failure'))
  await settle()
  expect(panel().textContent).toContain('Matches JD Edwards')
  expect(rows()).toHaveLength(1)
  expect(rows()[0]!.cells[2]?.textContent).toBe('Unknown')
  expect(rows()[0]!.cells[5]?.textContent).toBe('Unknown')
})
