// @vitest-environment happy-dom
import { StatusBadge } from '@tamesystems/rondo-ui'
import { createRoot } from 'remix/component'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test'

import { ARCHITECT_STARTER_PROMPTS } from './ai-architect.ts'
import { AiArchitectModal } from './AiArchitectModal.tsx'
import { createOfflineFailedRuns, type FailedRunRecord } from './debugger-scheduler.ts'
import {
  createOfflineStudioClient,
  createOfflineStudioWriteClient,
  createStudioWriteClient,
  LifecycleModal,
  type StudioWriteClient,
} from './index.ts'
import { renderOperationsTab } from './OperationsAndDebugPanels.tsx'
import { buildSchedulerViewState } from './scheduler-view-model.ts'
import { installTestWebLocks } from './test/web-locks.ts'
import { openWorkbenchDoc } from './workbench-doc.ts'

CSSStyleSheet.prototype.insertRule = () => 0
let root: ReturnType<typeof createRoot>
let container: HTMLElement
let restoreLocks: (() => void) | undefined
beforeEach(() => {
  restoreLocks = installTestWebLocks()
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})
afterEach(() => {
  restoreLocks?.()
  root.dispose()
  container.remove()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  localStorage.clear()
})
async function settle() {
  await new Promise((resolve) => setTimeout(resolve, 25))
  root.flush()
}
function findButton(label: string, within: Element = container) {
  return Array.from(within.querySelectorAll('button')).find((b) => b.textContent?.trim() === label)
}
function button(label: string, within: Element = container) {
  const found = findButton(label, within)
  expect(found, label).toBeDefined()
  return found!
}
async function press(label: string, within: Element = container) {
  button(label, within).click()
  await settle()
}

describe('AT1: Operations error classification', () => {
  const onDebugFailedRun = vi.fn()
  function ops(failedRuns: readonly FailedRunRecord[]) {
    const scheduler = buildSchedulerViewState({
      clientMode: 'offline',
      samplePreview: true,
      capabilityAvailable: true,
      readOnlyEnv: undefined,
      loadState: 'loaded',
    })
    root.render(
      renderOperationsTab({
        scheduler: { ...scheduler, errorBanner: undefined, jobs: [] },
        checking: false,
        detail: undefined,
        failedRuns,
        isLiveMode: false,
        tools: [],
        onLaunch: vi.fn(),
        onRefresh: vi.fn(),
        onTogglePreview: vi.fn(),
        onToggleJobPause: vi.fn(),
        onDebugFailedRun,
      }),
    )
    root.flush()
  }
  /** The run's row: the smallest element holding both its run ID and its replay button. */
  function row(runId: string) {
    const chip = Array.from(container.querySelectorAll('code')).find((c) => c.textContent === runId)
    let el = chip?.parentElement
    while (el && !el.querySelector('button')) {
      el = el.parentElement
    }
    while (el && !findButton('Replay recorded payload (no JDE call)', el)) {
      el = el.parentElement
    }
    expect(el, runId).toBeTruthy()
    return el!
  }
  /** The inline raw line and the headline rendered directly above it. */
  function inline(runRow: Element, rawLine: string) {
    const preview = Array.from(runRow.querySelectorAll('code')).find(
      (c) => c.textContent === rawLine,
    )
    expect(preview, rawLine).toBeDefined()
    const headline = preview!.parentElement!.previousElementSibling
    return { preview: preview!, headline: headline?.textContent ?? '' }
  }
  function run(errorMessage: string): FailedRunRecord {
    return {
      runId: 'RUN-1',
      orchestrationName: 'Sync',
      failedAt: '12:00',
      failedStepName: 'Read',
      durationMs: 150,
      payload: {},
      errorMessage,
    }
  }

  it('adds a third sample run whose silent success is unconfirmed', () => {
    const runs = createOfflineFailedRuns()
    expect(runs).toHaveLength(3)
    expect(runs.map((r) => r.orchestrationName).slice(0, 2)).toEqual([
      'ORCH_InventoryTransfer',
      'ORCH_CustomerLookup',
    ])
    expect(runs[2]!.errorMessage).toMatch(/HTTP 200/)
    expect(runs[2]!.omwObjectName).toBe('ORCH_260101002')
    expect(runs[2]!.failedStepId).toBe('step_complete_wo')
  })

  it('gives each sample run a distinct plain headline above its first raw line', () => {
    const runs = createOfflineFailedRuns()
    ops(runs)
    const expected = [
      'JD Edwards rejected the form (078F)',
      'Record locked in JD Edwards',
      'Outcome unconfirmed — check JD Edwards before retrying',
    ]
    runs.forEach((sample, index) => {
      const { headline } = inline(row(sample.runId), sample.errorMessage)
      expect(headline).toBe(expected[index])
      expect(headline).not.toMatch(/HTTP|\b\d{3}\b|\bF\d{4,}/)
    })
    expect(container.textContent).not.toContain('The server reported an error')
  })

  it('keeps the connection, timeout and unclassified headlines distinct', () => {
    const cases = [
      ['java.net.ConnectException: Connection refused', 'The connection was refused.'],
      ['Read timed out after 30000 ms', 'The request timed out. Check the outcome in JD Edwards.'],
      ['ORA-00001', 'The server reported an error. Check the run in Orchestrator Monitor.'],
      ['A form error occurred while saving', 'The server reported an error.'],
      ['JD Edwards did not confirm the update', 'Outcome unconfirmed — check JD Edwards'],
      ['Reply unconfirmed after a dropped frame', 'Outcome unconfirmed — check JD Edwards'],
    ] as const
    for (const [raw, headline] of cases) {
      ops([run(raw)])
      expect(inline(row('RUN-1'), raw).headline).toContain(headline)
    }
  })

  it('shows at most 120 characters of the first raw line and keeps the rest behind Show raw error', async () => {
    const first = `AIS HTTP 500: ${'x'.repeat(130)}`
    const raw = `${first}\n at example.run()`
    ops([run(raw)])
    const { preview } = inline(row('RUN-1'), `${first.slice(0, 120)}…`)
    expect(preview.textContent).toHaveLength(121)
    const exact = 'y'.repeat(120)
    ops([run(exact)])
    expect(inline(row('RUN-1'), exact).preview.textContent).toBe(exact)
    ops([run(raw)])
    expect(container.textContent).not.toContain('at example.run()')
    await press('Show raw error')
    expect(container.textContent).toContain(raw)
    await press('Hide raw error')
    expect(container.textContent).not.toContain('at example.run()')
  })

  it('copies the whole raw error and reports the result on the button', async () => {
    const raw = 'AIS HTTP 500: Record locked\n at example.run()'
    const writeText = vi.fn(async () => undefined)
    vi.stubGlobal('navigator', { clipboard: { writeText } })
    ops([run(raw)])
    await press('Copy error')
    expect(writeText).toHaveBeenCalledWith(raw)
    expect(findButton('Copied error')).toBeDefined()
  })

  it('says when the copy failed and shows the raw error to select by hand', async () => {
    const raw = 'AIS HTTP 500: Record locked\n at example.run()'
    const writeText = vi.fn(async () => Promise.reject(new Error('denied')))
    vi.stubGlobal('navigator', { clipboard: { writeText } })
    ops([run(raw)])
    await press('Copy error')
    expect(findButton('Copy failed')).toBeDefined()
    expect(container.textContent).toContain(raw)
  })

  it('shows run duration in a neutral badge', () => {
    ops([run('ORA-00001')])
    const duration = container.querySelector<HTMLElement>('[title="150ms"]')!
    const reference = document.createElement('div')
    const refRoot = createRoot(reference)
    refRoot.render(
      <>
        <StatusBadge tone="neutral" icon="clock" label="neutral" />
        <StatusBadge tone="danger" icon="clock" label="danger" />
      </>,
    )
    refRoot.flush()
    const neutral = reference.querySelector<HTMLElement>('[title="neutral"]')!
    const danger = reference.querySelector<HTMLElement>('[title="danger"]')!
    expect(neutral.style.background).not.toBe(danger.style.background)
    expect(duration.style.background).toBe(neutral.style.background)
    expect(duration.style.color).toBe(neutral.style.color)
    refRoot.dispose()
  })

  it('labels replay as a recorded payload with no JDE call', async () => {
    const sample = run('ORA-00001')
    ops([sample])
    expect(findButton('Replay in debugger')).toBeUndefined()
    await press('Replay recorded payload (no JDE call)')
    expect(onDebugFailedRun).toHaveBeenCalledWith(sample)
  })
})

describe('AT2: Studio ZIP transfer cards', () => {
  const zip = new Uint8Array([80, 75, 3, 4])
  const id = 'ORCH_260101001'
  async function modal(writer: StudioWriteClient) {
    const readClient = {
      ...createOfflineStudioClient(),
      environment: writer.environment,
      mode: 'live' as const,
    }
    const doc = openWorkbenchDoc({
      family: 'orchestration',
      single: await readClient.getSingleUdo('ORCH', id),
    })
    const dep = { omwObjectName: 'SREQ_1', name: 'SREQ_Lookup', udoType: 'SREQ' }
    const dependencies = [
      { ...dep, direction: 'uses' as const },
      { ...dep, direction: 'uses' as const, omwObjectName: 'SREQ_2' },
      { ...dep, direction: 'usedBy' as const, omwObjectName: 'ORCH_9', udoType: 'ORCH' },
    ]
    root.render(
      <LifecycleModal
        canvasAttention={[]}
        doc={doc}
        readClient={readClient}
        writeClient={writer}
        security={await readClient.getActionSecurity('ORCH')}
        securityState="ready"
        dependencies={dependencies}
        usages={[]}
        captureTicket={() => ({
          sessionId: 1,
          docLoadId: 1,
          revision: 0,
          family: doc.family,
          omwObjectName: id,
        })}
        isDocumentTicketCurrent={() => true}
        onAppliedWrite={vi.fn()}
        onClose={vi.fn()}
      />,
    )
    root.flush()
    await press('Studio ZIP')
  }
  function card(heading: string) {
    const found = Array.from(container.querySelectorAll('dialog section')).find(
      (s) => s.querySelector('h3')?.textContent === heading,
    )
    expect(found, heading).toBeDefined()
    return found!
  }

  it('separates a read-only Export card from an Import card that writes UDOs', async () => {
    await modal(createOfflineStudioWriteClient('JDV920'))
    const exportCard = card('Export from JDV920 (read-only)')
    const importCard = card('Import into JDV920 (writes UDOs)')
    expect(exportCard.contains(importCard) || importCard.contains(exportCard)).toBe(false)
    expect(exportCard.parentElement).toBe(importCard.parentElement)
    expect(findButton('Export Studio ZIP', exportCard)).toBeDefined()
    expect(findButton('Upload Studio ZIP', exportCard)).toBeUndefined()
    expect(findButton('Upload Studio ZIP', importCard)).toBeDefined()
    expect(findButton('Export Studio ZIP', importCard)).toBeUndefined()
  })

  // The default stays primary-only: e2e/journeys/j10 pins the untouched export to /export/true.
  it('shows how many dependencies the export can include and sends the choice', async () => {
    const exportUdoZip = vi.fn(async () => zip)
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined)
    await modal({ ...createOfflineStudioWriteClient('JDV920'), exportUdoZip })
    const exportCard = card('Export from JDV920 (read-only)')
    const toggle = exportCard.querySelector<HTMLButtonElement>('[role="switch"]')!
    expect(exportCard.textContent).toContain('Include dependencies (2)')
    await press('Export Studio ZIP')
    expect(exportUdoZip).toHaveBeenLastCalledWith([id], true, 'ORCH')
    expect(exportCard.textContent).toContain('Started the Studio ZIP download')
    toggle.click()
    await settle()
    expect(toggle.getAttribute('aria-checked')).toBe('true')
    await press('Export Studio ZIP')
    expect(exportUdoZip).toHaveBeenLastCalledWith([id], false, 'ORCH')
  })

  it('hides Import selected files until a ZIP is staged', async () => {
    const writer = createStudioWriteClient({
      session: {
        environment: 'JDV920',
        username: 'DEV',
        role: '*ALL',
        endpoint: 'https://studio.test',
        token: 'test',
      },
      readClient: createOfflineStudioClient(),
      fetch: async () => Response.json({ uploadComplete: true, fileList: ['A.xml'] }),
    })
    await modal(writer)
    const importCard = card('Import into JDV920 (writes UDOs)')
    expect(findButton('Import selected files')).toBeUndefined()
    expect(importCard.textContent).toContain('Upload a Studio ZIP archive first.')
    vi.spyOn(HTMLInputElement.prototype, 'click').mockImplementationOnce(function (
      this: HTMLInputElement,
    ) {
      Object.defineProperty(this, 'files', { value: [new File([zip], 'orders.zip')] })
      this.dispatchEvent(new Event('change'))
    })
    await press('Upload Studio ZIP')
    expect(importCard.textContent).toContain('Uploaded archive')
    expect(button('Import selected files', importCard).disabled).toBe(true)
  })
})

describe('AT3: draft builder honesty', () => {
  const onApplyBlueprint = vi.fn()
  function open() {
    root.render(
      <AiArchitectModal
        studioClient={createOfflineStudioClient()}
        onApplyBlueprint={onApplyBlueprint}
        onClose={vi.fn()}
      />,
    )
    root.flush()
  }
  const footer = () => button('Cancel').parentElement!
  const prompt = () => container.querySelector<HTMLTextAreaElement>('#ai-architect-prompt')!

  it('says orchestration, never workflow, and states what applying does', () => {
    open()
    expect(container.textContent).not.toMatch(/workflow/i)
    expect(container.querySelector('h2')?.textContent).toMatch(/orchestration/)
    expect(container.querySelector('label[for="ai-architect-prompt"]')?.textContent).toContain(
      'Orchestration description',
    )
    expect(container.textContent).toContain(
      'Replaces the steps in your local draft. Nothing is saved to JD Edwards until you save.',
    )
    expect(container.textContent).toContain(
      'The draft is built from templates in your browser. No AI service is called.',
    )
  })

  it('names each example by what it drafts', async () => {
    open()
    const labels = ['Transfer available stock', 'Check customer credit', 'Receive by barcode']
    expect(labels).toHaveLength(ARCHITECT_STARTER_PROMPTS.length)
    expect(container.textContent).not.toMatch(/Example \d/)
    for (const [index, label] of labels.entries()) {
      await press(label)
      expect(prompt().value).toBe(ARCHITECT_STARTER_PROMPTS[index])
    }
  })

  it('keeps the primary action in the footer before and after a draft exists', async () => {
    open()
    const create = button('Create and check orchestration')
    expect(footer().contains(create)).toBe(true)
    expect(prompt().closest('div')!.parentElement!.contains(create)).toBe(false)
    create.click()
    await settle()
    expect(container.textContent).toContain('All checks passed')
    expect(container.textContent).not.toMatch(/workflow/i)
    const apply = button('Apply to Studio draft')
    expect(footer().contains(apply)).toBe(true)
    expect(footer().contains(button('Create and check orchestration'))).toBe(true)
    apply.click()
    expect(onApplyBlueprint).toHaveBeenCalledTimes(1)
  })
})
