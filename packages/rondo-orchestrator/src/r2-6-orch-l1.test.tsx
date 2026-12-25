// @vitest-environment happy-dom
import { createRoot, type RemixNode } from 'remix/component'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test'

import { createOfflineFailedRuns } from './debugger-scheduler.ts'
import { parseOrchestrationMetadata } from './graph-ir.ts'
import { buildImpactMap, type ImpactMap } from './impact-map.ts'
import { renderImpactMap } from './ImpactMapView.tsx'
import {
  createOfflineStudioClient,
  createOfflineStudioWriteClient,
  LifecycleModal,
  openWorkbenchDoc,
  type LifecycleModalProps,
} from './index.ts'
import { renderOperationsTab } from './OperationsAndDebugPanels.tsx'
import { OutgoingWireDiffDrawer } from './OutgoingWireDiffDrawer.tsx'
import { buildSchedulerViewState } from './scheduler-view-model.ts'
import type { StepKey } from './step-index.ts'
import { pushWorkbenchPatches } from './workbench-doc.ts'

const ROOT_ID = 'ORCH_260101001'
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
})

function mount(node: RemixNode) {
  root.render(node)
  root.flush()
}

async function settle() {
  await new Promise((resolve) => setTimeout(resolve, 35))
  root.flush()
}

const buttons = () => [...container.querySelectorAll('button')]
const findButton = (label: string) => buttons().find((b) => b.textContent.trim() === label)

async function press(label: string) {
  expect(findButton(label), label).toBeDefined()
  findButton(label)!.click()
  await settle()
}

describe('AT1 unsaved changes drawer', () => {
  function openDrawer() {
    const opened = openWorkbenchDoc({
      family: 'orchestration',
      single: {
        omwObjectName: 'ORC_ID',
        name: 'Order intake',
        description: 'Fixture',
        udoType: 'ORCH',
        productCode: '41',
        lifecycle: 'personal',
        metaData: { shortDesc: 'Old text', steps: [] },
        rawEnvelope: {},
      },
    })
    const doc = pushWorkbenchPatches(opened, [
      { op: 'set', path: ['shortDesc'], value: 'New text' },
    ])
    mount(<OutgoingWireDiffDrawer doc={doc} open onClose={() => {}} />)
    return container.querySelector('[role="dialog"]')!
  }

  it('is titled Unsaved changes with no internal noun', () => {
    const heading = openDrawer().querySelector('h1, h2, h3')
    expect(heading?.textContent).toBe('Unsaved changes')
  })

  it('names the change in plain words and keeps the raw path under Technical details', () => {
    const dialog = openDrawer()
    const row = dialog.querySelector('[data-wire-path="shortDesc"]')!
    expect(row.querySelector('strong')?.textContent).toBe('Short description')
    expect(row.querySelector('code')).toBeNull()
    expect(row.textContent).not.toContain('shortDesc')
    const details = dialog.querySelector('details')!
    expect(details.querySelector('summary')?.textContent).toBe('Technical details')
    expect([...details.querySelectorAll('code')].map((code) => code.textContent)).toContain(
      'shortDesc',
    )
  })
})

describe('AT2 lifecycle and environment compare', () => {
  async function open(overrides: Partial<LifecycleModalProps> = {}, lifecycle?: 'reserved') {
    const readClient = overrides.readClient ?? createOfflineStudioClient()
    const shared = await readClient.getSingleUdo('ORCH', ROOT_ID)
    const single = { ...shared, lifecycle: lifecycle ?? shared.lifecycle }
    const doc = openWorkbenchDoc({ family: 'orchestration', single })
    const ticket = {
      sessionId: 1,
      docLoadId: 1,
      revision: 0,
      family: doc.family,
      omwObjectName: ROOT_ID,
      baseFingerprint: doc.baseFingerprint,
    }
    mount(
      <LifecycleModal
        canvasAttention={[]}
        doc={doc}
        dependencies={await readClient.getDependencies('ORCH', ROOT_ID)}
        usages={[]}
        readClient={readClient}
        writeClient={createOfflineStudioWriteClient('SANDBOX')}
        captureTicket={() => ticket}
        isDocumentTicketCurrent={() => true}
        onAppliedWrite={vi.fn()}
        onClose={vi.fn()}
        {...overrides}
      />,
    )
    await settle()
  }
  const report = () =>
    container.querySelector('header[aria-label="Comparison report"]')!.parentElement!
  const entryRow = (omwObjectName: string) =>
    [...report().querySelectorAll('ul[aria-label="Compared objects"] > li')].find((row) =>
      row.textContent.includes(omwObjectName),
    )!

  it('names the target environment on the compare button', async () => {
    await open()
    await press('Compare environments')
    expect(container.textContent).not.toContain('Compare Closure')
    expect(findButton('Compare with JPY920')).toBeDefined()
    await press('JPD920')
    expect(findButton('Compare with JPD920')).toBeDefined()
  })

  it('lists each change once, in plain words, with no raw paths as labels', async () => {
    await open()
    await press('Compare environments')
    await press('JPD920')
    await press('Compare with JPD920')
    const labelsOf = (row: Element) =>
      [...row.querySelectorAll('tbody tr')].map((tr) => tr.querySelector('td')!.textContent)
    for (const id of [ROOT_ID, 'SREQ_260101012']) {
      expect(labelsOf(entryRow(id)), id).toEqual(['UDO description changed'])
    }
    for (const label of labelsOf(report())) {
      expect.soft(label).not.toMatch(/\w\.\w|\[\d+\]|^(?:Changed|Added|Removed|Reordered) /)
    }
  })

  it('does not offer a promotion manifest for an offline sample comparison', async () => {
    await open()
    await press('Compare environments')
    await press('Compare with JPY920')
    expect(findButton('Download promotion manifest + rollback')?.disabled).toBe(true)
  })

  it('says Offline sample once above the diff rows and keeps the status beside the object name', async () => {
    await open()
    await press('Compare environments')
    expect(container.querySelector('[title="Offline sample"]')?.closest('div')?.textContent).toBe(
      'Source connectionOffline sampleSANDBOXUse another source',
    )
    expect(container.querySelectorAll('[title="Offline sample"]')).toHaveLength(1)
    await press('JPD920')
    await press('Compare with JPD920')
    const header = report().querySelector('header')!
    expect(header.textContent).toBe(
      'Sample comparison — not promotion evidenceDownload promotion manifest + rollback',
    )
    expect(report().textContent).toContain('SANDBOX → JPD920 · 3 changed')
    expect(report().textContent).not.toContain('Offline sample')
    const row = entryRow(ROOT_ID)
    const badge = row.querySelector('span[title="Modified"]')!
    const nameRow = row.querySelector('strong')!.parentElement!.parentElement!
    expect(nameRow.contains(badge)).toBe(true)
    expect(nameRow.querySelector('table')).toBeNull()
  })

  it('names the write environment and uses sentence-case actions', async () => {
    const security = await createOfflineStudioClient().getActionSecurity('ORCH')
    await open({ securityState: 'ready', security })
    expect(findButton('Save to SANDBOX')).toBeDefined()
    expect(findButton('Save to Studio')).toBeUndefined()
    expect(findButton('Request publication')).toBeDefined()
    expect(findButton('Request Publication')).toBeUndefined()
    await press('Notes')
    expect(findButton('Load notes')).toBeDefined()
    await press('Load notes')
    expect(findButton('Refresh notes')).toBeDefined()
  })

  it('names F00950W UDO security when the role cannot publish', async () => {
    const security = await createOfflineStudioClient().getActionSecurity('ORCH')
    const denied = { ...security, publishAuthority: false }
    await open({ securityState: 'ready', security: denied }, 'reserved')
    expect(container.textContent).toContain(
      'Your role lacks UDO publish authority for this object type. Ask a security administrator to grant it. The grant is a UDO security record in F00950W.',
    )
  })

  it.each([
    ['the role can publish', true, 'reserved'],
    ['another reason blocks publishing', false, undefined],
  ] as const)('leaves F00950W out when %s', async (_case, publishAuthority, lifecycle) => {
    const security = await createOfflineStudioClient().getActionSecurity('ORCH')
    await open({ securityState: 'ready', security: { ...security, publishAuthority } }, lifecycle)
    expect(findButton('Request publication')).toBeDefined()
    expect(container.textContent).not.toContain('F00950W')
  })
})

describe('AT3 impact map', () => {
  function receiptMap(focusKey?: string): ImpactMap {
    const doc = parseOrchestrationMetadata(
      {
        name: 'ORCH_Receipt',
        orchestrationSteps: [
          {
            id: 'form',
            name: 'Post receipt',
            type: 'ServiceRequest',
            subType: 'FORM_REQUEST',
            description: 'Submits P4312, which writes F43121.',
          },
          {
            id: 'view',
            name: 'Read item',
            type: 'ServiceRequest',
            subType: 'DATA_REQUEST',
            description: 'Reads V4101A.',
          },
        ],
      },
      { omwObjectName: 'ORCH_1' },
    )
    return buildImpactMap({
      doc,
      dependencies: [],
      usages: [],
      stepKeyOf: (step) => step.id as StepKey,
      focusKey: focusKey as StepKey | undefined,
    })!
  }
  const objects = (list: string) =>
    [...container.querySelectorAll(`ul[aria-label="${list}"] > li`)].filter((item) =>
      /F43121|V4101A/.test(item.textContent),
    )

  it('marks objects the orchestration writes with a warning icon and leaves reads plain', () => {
    mount(renderImpactMap({ map: receiptMap(), onSelectStep: () => {} }))
    for (const list of ['JD Edwards objects', 'Touched objects and callers']) {
      const [write, read] = objects(list)
      expect(write?.textContent, list).toContain('F43121')
      expect(write?.getAttribute('data-access'), list).toBe('write')
      const icon = write?.querySelector('svg')
      expect(icon?.getAttribute('width'), list).toBe('12')
      expect(read?.textContent, list).toContain('V4101A')
      expect(read?.getAttribute('data-access'), list).toBe('read')
      expect(read?.querySelector('svg'), list).toBeNull()
    }
  })

  it('explains the write marking in the legend', () => {
    mount(renderImpactMap({ map: receiptMap(), onSelectStep: () => {} }))
    const legend = () =>
      [...container.querySelectorAll('ul[aria-label="Legend"] > li')].map((li) => li.textContent)
    expect(legend()).toEqual(['Can’t trace', 'Writes', 'Reads'])
    mount(renderImpactMap({ map: receiptMap('form'), onSelectStep: () => {} }))
    expect(legend()).toEqual(['Changed', 'Affected', 'Can’t trace', 'Writes', 'Reads'])
  })

  it('names the untraceable callers Outside callers on the map and in the audit CSV', () => {
    mount(renderImpactMap({ map: receiptMap(), onSelectStep: () => {} }))
    expect(container.textContent).not.toContain('Callers outside Rondo')
    for (const list of ['Used by', 'Touched objects and callers']) {
      const last = [...container.querySelectorAll(`ul[aria-label="${list}"] > li`)].at(-1)
      expect(last?.querySelector('strong')?.textContent, list).toBe('Outside callers')
    }
    const csv = decodeURIComponent(
      container.querySelector('a[download]')!.getAttribute('href')!.split(',')[1]!,
    )
    expect(csv).toContain('"Used by","Trail stops here","Outside callers","Can’t trace",""')
  })
})

describe('AT5 operations', () => {
  function ops() {
    const scheduler = buildSchedulerViewState({
      clientMode: 'offline',
      samplePreview: true,
      capabilityAvailable: true,
      readOnlyEnv: undefined,
      loadState: 'loaded',
    })
    const job = {
      jobName: 'Sync',
      serviceName: 'Sync',
      status: 'scheduled',
      autoStart: true,
    } as const
    mount(
      renderOperationsTab({
        scheduler: { ...scheduler, errorBanner: undefined, jobs: [{ ...job, canPause: true }] },
        checking: false,
        detail: undefined,
        failedRuns: createOfflineFailedRuns(),
        isLiveMode: false,
        tools: [],
        onLaunch: vi.fn(),
        onRefresh: vi.fn(),
        onTogglePreview: vi.fn(),
        onToggleJobPause: vi.fn(),
      }),
    )
  }

  it('lists runs with an unconfirmed outcome before the other failed runs', () => {
    ops()
    const ids = createOfflineFailedRuns().map((run) => run.runId)
    const shown = [...container.querySelectorAll('code')]
      .map((code) => code.textContent)
      .filter((text) => ids.includes(text))
    expect(shown).toEqual(['RUN-20261211-0342', 'RUN-20261211-0419', 'RUN-20261211-0388'])
  })

  it('heads the first scheduler column Orchestration', () => {
    ops()
    const headings = [...container.querySelectorAll('th')].map((th) => th.textContent)
    expect(headings[0]).toBe('Orchestration')
    expect(headings).not.toContain('Service')
  })

  it('puts Copy error and Show raw error in one row of actions', () => {
    ops()
    const copy = findButton('Copy error')!
    const show = findButton('Show raw error')!
    expect(copy.parentElement).toBe(show.parentElement)
    expect([...copy.parentElement!.children]).toEqual([copy, show])
  })
})
