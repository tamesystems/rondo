// @vitest-environment happy-dom
import { createRoot } from 'remix/component'
import { afterEach, describe, expect, it, vi } from 'vite-plus/test'

import { tone } from '@tamesystems/rondo-ui'

import { parseOrchestrationMetadata } from './graph-ir.ts'
import type { StackOrchestrationUsage } from './impact.ts'
import {
  createOfflineStudioClient,
  createOfflineStudioWriteClient,
  LifecycleModal,
  type StudioReadClient,
} from './index.ts'
import { buildOmwPromotionChecklist } from './omw-handoff.ts'
import {
  openWorkbenchDoc,
  toBaselineLifecycleEnvelope,
  toLifecycleEnvelope,
} from './workbench-doc.ts'

CSSStyleSheet.prototype.insertRule = () => 0

let root: ReturnType<typeof createRoot> | undefined
afterEach(() => {
  root?.dispose()
  root = undefined
  document.body.replaceChildren()
})

const CLEAN_ID = 'ORCH_260101001'
const WARNING_ID = 'ORCH_260101002'

const usage = (drift: readonly string[] = []): StackOrchestrationUsage => ({
  stackId: 'dock-transfer',
  stackTitle: 'Dock transfer',
  targets: ['android', 'ignition'],
  bindingKey: 'transfer',
  orchestrationName: 'ORCH_InventoryTransfer',
  mode: 'mutation',
  driftWarnings: drift,
})

const liveClient = (): StudioReadClient => ({
  ...createOfflineStudioClient(),
  mode: 'live',
  environment: 'JDV920',
  endpoint: 'https://ais.example.test',
})

async function openChecklist(options: {
  readonly id: string
  readonly readClient: StudioReadClient
  readonly usages?: readonly StackOrchestrationUsage[]
}) {
  const { readClient, usages = [usage()] } = options
  const single = await readClient.getSingleUdo('ORCH', options.id)
  const dependencies = await readClient.getDependencies('ORCH', options.id)
  const doc = openWorkbenchDoc({ family: 'orchestration', single })
  const container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  root.render(
    <LifecycleModal
      canvasAttention={[]}
      doc={doc}
      readClient={readClient}
      writeClient={createOfflineStudioWriteClient(readClient.environment)}
      dependencies={dependencies}
      usages={usages}
      captureTicket={() => ({
        sessionId: 1,
        docLoadId: 1,
        revision: 0,
        family: doc.family,
        omwObjectName: options.id,
        baseFingerprint: doc.baseFingerprint,
      })}
      isDocumentTicketCurrent={() => true}
      onAppliedWrite={vi.fn()}
      onClose={vi.fn()}
    />,
  )
  root.flush()
  const settle = async () => {
    await new Promise((resolve) => setTimeout(resolve, 10))
    root!.flush()
  }
  const press = async (label: string) => {
    const button = [...container.querySelectorAll('button')].find(
      (b) => b.textContent?.trim() === label,
    )
    expect(button, label).toBeDefined()
    button!.click()
    await settle()
  }
  await press('Promotion checklist')
  const checklist = buildOmwPromotionChecklist({
    draft: toLifecycleEnvelope(doc),
    original: toBaselineLifecycleEnvelope(doc),
    dependencies,
    usages,
    canvasAttention: [],
    sourceEnvironment: readClient.environment,
    sourceMode: readClient.mode,
    targetEnvironment: 'JPY920',
    omwProject: '',
  })
  const section = (name: string) => {
    const found = container.querySelector(`section[aria-label="${name}"]`)
    expect(found, name).not.toBeNull()
    return found!
  }
  const badges = (scope: Element | null) =>
    [...(scope?.querySelectorAll('span[title]') ?? [])].map((b) => b.getAttribute('title'))
  const readiness = () =>
    badges(
      [...container.querySelectorAll('strong')].find((s) => s.textContent === 'Approval readiness')
        ?.parentElement ?? null,
    )
  const buttons = () => [...container.querySelectorAll('button')].map((b) => b.textContent?.trim())
  const type = async (selector: string, value: string) => {
    const field = container.querySelector<HTMLInputElement>(selector)!
    field.value = value
    field.dispatchEvent(new Event('input', { bubbles: true }))
    await settle()
  }
  return { container, checklist, press, section, badges, readiness, buttons, type }
}

function stubClipboard(clipboard: { writeText: (text: string) => Promise<void> } | undefined) {
  Object.defineProperty(navigator, 'clipboard', { value: clipboard, configurable: true })
}

const badgeTone = (scope: Element | null, title: string) =>
  scope?.querySelector<HTMLElement>(`span[title="${title}"]`)?.style.background

const STALE_WORDS = ['Impacted E1 Stacks', 'contract aligned', 'Source Fingerprint'] as const
const PLAIN_WORDS = [
  'Impacted Rondo apps',
  'Contract matches',
  'Scanner app',
  'Ignition HMI',
  'Snapshot',
  'UDO View Security (F00950W)',
] as const

describe('r4-4 promotion checklist', () => {
  it('AT1: shows structured sections with status badges and no raw markdown block', async () => {
    const ui = await openChecklist({ id: WARNING_ID, readClient: liveClient() })
    expect(ui.container.querySelector('pre')).toBeNull()
    expect(ui.container.textContent).not.toContain('# OMW Promotion Checklist')
    expect(ui.section('Route and project').textContent).toBe(
      `Route and projectJDV920 → JPY920Project PRJ_31_ORCHSnapshot ${ui.checklist.sourceFingerprint}`,
    )
    const checks = ui.section('Approval checks')
    expect(checks.firstElementChild?.textContent).toBe('Approval checks')
    expect([...checks.querySelectorAll(':scope > ul > li')].at(-1)?.textContent).toBe(
      'UDO View Security (F00950W)Confirm users and roles can view this UDO and its dependent UDOs in JPY920Confirm in EnterpriseOne',
    )
    expect(ui.section('Changes').textContent).toBe('ChangesNo local metadata changes vs snapshot.')

    const dependents = ui.section('Dependent UDOs')
    const rows = [...dependents.querySelectorAll('li')]
    expect(dependents.firstElementChild?.textContent).toBe('Dependent UDOs (3)')
    expect(rows.map((row) => row.textContent)).toEqual([
      'SREQ_F4801_HeaderSREQ_260101020 · SREQ/DATA_REQUESTShared',
      'SREQ_P31114_CompletionSREQ_260101021 · SREQ/FORM_REQUESTShared',
      'SREQ_PlantLabelConnectorSREQ_260101022 · SREQ/CONNECTOR · Approve in the same projectLocal Draft',
    ])
    expect(ui.badges(dependents)).toEqual(['Shared', 'Shared', 'Local Draft'])
    expect(badgeTone(dependents, 'Shared')).toBe(tone.success.bg)
    expect(badgeTone(dependents, 'Local Draft')).toBe(tone.warning.bg)

    const apps = ui.section('Impacted Rondo apps')
    expect(apps.textContent).toBe(
      'Impacted Rondo apps (1)Dock transferScanner app · Ignition HMIContract matches',
    )
    expect(badgeTone(apps, 'Contract matches')).toBe(tone.success.bg)
    expect(apps.querySelector('li ul')).toBeNull()
  })

  it('AT1: says None when no dependent UDOs or Rondo apps are involved', async () => {
    const ui = await openChecklist({ id: CLEAN_ID, readClient: liveClient(), usages: [] })
    expect(ui.section('Impacted Rondo apps').textContent).toBe('Impacted Rondo apps (0)None')
    expect(ui.section('Impacted Rondo apps').querySelector('ul')).toBeNull()
    expect(ui.section('Approval checks').textContent).toContain('No Rondo apps use this UDO')
    expect(ui.checklist.markdownSummary).toContain('## Impacted Rondo apps (0)\n- None')
    expect(ui.readiness()).toEqual(['Ready for approval'])
  })

  it('AT1: names contract drift on the impacted app instead of calling it matched', async () => {
    const ui = await openChecklist({
      id: CLEAN_ID,
      readClient: liveClient(),
      usages: [usage(['Input "Qty" is not sent'])],
    })
    const apps = ui.section('Impacted Rondo apps')
    expect(ui.badges(apps)).toEqual(['Contract drift'])
    expect(badgeTone(apps, 'Contract drift')).toBe(tone.warning.bg)
    expect([...apps.querySelectorAll('li ul > li')].map((li) => li.textContent)).toEqual([
      'Input "Qty" is not sent',
    ])
    expect(ui.readiness()).toEqual(['Action needed'])
    const contracts = ui.checklist.approvalChecks.find((c) => c.label === 'Rondo app contracts')
    expect(contracts).toEqual({
      label: 'Rondo app contracts',
      status: 'action',
      detail: '1 app with contract drift',
      items: ['Dock transfer: Input "Qty" is not sent'],
    })
    expect(ui.checklist.markdownSummary).toContain(
      '- [ ] **Rondo app contracts** — 1 app with contract drift\n  - Dock transfer: Input "Qty" is not sent',
    )
    expect(ui.checklist.markdownSummary).toContain(
      '- **Dock transfer** (`dock-transfer`, Scanner app · Ignition HMI) — Contract drift: Input "Qty" is not sent',
    )
  })

  it('AT1: copies the checklist markdown and confirms with Copied', async () => {
    const writeText = vi.fn(async (_text: string) => undefined)
    stubClipboard({ writeText })
    const ui = await openChecklist({ id: CLEAN_ID, readClient: liveClient() })
    await ui.press('Copy checklist')
    expect(writeText).toHaveBeenCalledExactlyOnceWith(ui.checklist.markdownSummary)
    expect(ui.buttons()).toContain('Copied')
    expect(ui.buttons()).not.toContain('Copy checklist')
    expect(ui.container.querySelector('pre')).toBeNull()

    // The confirmation belongs to the text that was copied, so an edit offers the copy again.
    await ui.type('#omw-project', 'PRJ_NEXT')
    expect(ui.buttons()).toContain('Copy checklist')
    expect(ui.buttons()).not.toContain('Copied')
    await ui.press('Copy checklist')
    expect(writeText).toHaveBeenLastCalledWith(
      ui.checklist.markdownSummary.replace('PRJ_41_ORCH', 'PRJ_NEXT'),
    )
    expect(ui.buttons()).toContain('Copied')
  })

  it('AT1: says the copy failed and shows the checklist text to copy by hand', async () => {
    stubClipboard({ writeText: () => Promise.reject(new Error('denied')) })
    const ui = await openChecklist({ id: CLEAN_ID, readClient: liveClient() })
    await ui.press('Copy checklist')
    expect(ui.buttons()).toContain('Copy failed')
    expect(ui.buttons()).not.toContain('Copied')
    expect(ui.container.querySelector('pre')?.textContent).toBe(ui.checklist.markdownSummary)
  })

  it('AT1: says the copy failed on a page that has no clipboard', async () => {
    stubClipboard(undefined)
    const ui = await openChecklist({ id: CLEAN_ID, readClient: liveClient() })
    await ui.press('Copy checklist')
    expect(ui.buttons()).toContain('Copy failed')
    expect(ui.container.querySelector('pre')?.textContent).toBe(ui.checklist.markdownSummary)
  })

  it('AT2: a live source with no open issues is ready for approval', async () => {
    const ui = await openChecklist({ id: CLEAN_ID, readClient: liveClient() })
    expect(ui.checklist.readyForOmwSubmission).toBe(true)
    expect(ui.checklist.lintWarnings).toEqual([])
    expect(ui.readiness()).toEqual(['Ready for approval'])
    const readiness = ui.container.querySelector('span[title="Ready for approval"]')!.parentElement
    expect(badgeTone(readiness, 'Ready for approval')).toBe(tone.success.bg)
    expect(ui.container.textContent).not.toContain('not promotion evidence')
    expect(ui.checklist.markdownSummary).toContain('**Ready for approval:** YES')
    const checks = ui.section('Approval checks')
    expect(ui.badges(checks)).toEqual([
      'Ready',
      'Ready',
      'Ready',
      'Ready',
      'Confirm in EnterpriseOne',
    ])
    expect(badgeTone(checks, 'Ready')).toBe(tone.success.bg)
    expect(badgeTone(checks, 'Confirm in EnterpriseOne')).toBe(tone.info.bg)
    expect(checks.querySelector('li ul')).toBeNull()
    expect(ui.checklist.approvalChecks.map((c) => [c.label, c.status, c.detail, c.items])).toEqual([
      ['Source data', 'pass', 'Read from JDV920', []],
      ['Validation', 'pass', 'No open errors or warnings', []],
      ['Rondo app contracts', 'pass', 'Contract matches in every app', []],
      ['Dependent UDOs', 'pass', 'All shared', []],
      [
        'UDO View Security (F00950W)',
        'confirm',
        'Confirm users and roles can view this UDO and its dependent UDOs in JPY920',
        [],
      ],
    ])
    expect(ui.checklist.markdownSummary).toContain(
      [
        '## Approval checks',
        '- [x] **Source data** — Read from JDV920',
        '- [x] **Validation** — No open errors or warnings',
        '- [x] **Rondo app contracts** — Contract matches in every app',
        '- [x] **Dependent UDOs** — All shared',
        '- [ ] **UDO View Security (F00950W)** — Confirm users and roles can view this UDO and its dependent UDOs in JPY920',
        '',
        '## Changes',
      ].join('\n'),
    )
    expect(ui.checklist.markdownSummary).toContain(
      '- [x] `SREQ_260101010` (SREQ_F41021_Availability · SREQ/DATA_REQUEST) — Shared\n',
    )
  })

  it('AT2: the offline sample is never ready for approval', async () => {
    const readClient = createOfflineStudioClient()
    expect(readClient.environment).toBe('SANDBOX')
    const ui = await openChecklist({ id: CLEAN_ID, readClient })
    expect(ui.checklist.readyForOmwSubmission).toBe(false)
    expect(ui.readiness()).toEqual(['Action needed'])
    expect(ui.container.textContent).not.toContain('Ready for approval')
    const checks = ui.section('Approval checks')
    expect(checks.textContent).toContain('Sample data is not promotion evidence')
    expect(ui.badges(checks)).toEqual([
      'Action needed',
      'Ready',
      'Ready',
      'Ready',
      'Confirm in EnterpriseOne',
    ])
    expect(badgeTone(checks, 'Action needed')).toBe(tone.warning.bg)
    const readiness = ui.container.querySelector('span[title="Action needed"]')!.parentElement
    expect(readiness?.textContent).toBe('Action neededCopy checklist')
    expect(badgeTone(readiness, 'Action needed')).toBe(tone.warning.bg)
    expect(ui.checklist.markdownSummary).toContain('**Ready for approval:** ACTION NEEDED')
    expect(ui.checklist.markdownSummary).toContain(
      '- [ ] **Source data** — Sample data is not promotion evidence. Connect to EnterpriseOne and open this checklist again\n',
    )
  })

  it('AT2: open lint warnings block the ready badge and are listed', async () => {
    const ui = await openChecklist({ id: WARNING_ID, readClient: liveClient() })
    const warnings = ui.checklist.lintWarnings
    expect(warnings.map((w) => w.code)).toEqual(['CONTINUE_ON_ERROR_STEP', 'UNSHARED_DEPENDENCY'])
    expect(ui.checklist.lintErrors).toEqual([])
    expect(ui.checklist.readyForOmwSubmission).toBe(false)
    expect(ui.readiness()).toEqual(['Action needed'])
    expect(ui.container.textContent).not.toContain('Ready for approval')
    const checks = ui.section('Approval checks')
    expect(checks.textContent).toContain('2 open warnings')
    expect([...checks.querySelectorAll('li ul > li')].map((li) => li.textContent)).toEqual(
      warnings.map((w) => w.message),
    )
    expect(ui.checklist.markdownSummary).toContain(
      `- [ ] **Validation** — 2 open warnings\n  - ${warnings[0]!.message}\n  - ${warnings[1]!.message}\n`,
    )
    expect(checks.textContent).not.toContain('not promotion evidence')
    expect(ui.badges(checks)).toEqual([
      'Ready',
      'Action needed',
      'Ready',
      'Confirm in EnterpriseOne',
      'Confirm in EnterpriseOne',
    ])
    expect(ui.checklist.approvalChecks[3]).toEqual({
      label: 'Dependent UDOs',
      status: 'confirm',
      detail: '1 not shared. Approve in the same project',
      items: [],
    })
    expect(ui.checklist.markdownSummary).toContain(
      '- [ ] `SREQ_260101022` (SREQ_PlantLabelConnector · SREQ/CONNECTOR) — Local Draft **(must approve in same OMW project)**',
    )
  })

  it('AT2: counts open errors and warnings apart and blocks on either', () => {
    const draft = parseOrchestrationMetadata(
      {
        name: 'ORCH_Unbound',
        productCode: '41',
        orchestrationSteps: [
          { id: 's1', name: 'Unbound', type: 'ServiceRequest', subType: 'DATA_REQUEST' },
          {
            id: 's2',
            name: 'Carry on',
            type: 'ServiceRequest',
            subType: 'FORM_REQUEST',
            omwObjectName: 'SREQ_P4113',
            continueOnError: true,
          },
        ],
      },
      { omwObjectName: 'ORCH_UNBOUND', name: 'ORCH_Unbound', productCode: '41' },
    )
    const checklist = buildOmwPromotionChecklist({
      draft,
      original: draft,
      dependencies: [],
      usages: [],
      canvasAttention: [],
      sourceEnvironment: 'JDV920',
      sourceMode: 'live',
      targetEnvironment: 'JPY920',
    })
    expect(checklist.lintErrors.map((i) => i.code)).toEqual(['UNBOUND_STEP'])
    expect(checklist.lintWarnings.map((i) => i.code)).toEqual(['CONTINUE_ON_ERROR_STEP'])
    expect(checklist.approvalChecks[1]).toEqual({
      label: 'Validation',
      status: 'action',
      detail: '1 open error, 1 open warning',
      items: [checklist.lintErrors[0]!.message, checklist.lintWarnings[0]!.message],
    })
    expect(checklist.readyForOmwSubmission).toBe(false)
    expect(checklist.omwProject).toBe('PRJ_41_ORCH')
    expect(checklist.markdownSummary).toContain('## Dependent UDOs (0)\n- None')
  })

  it('AT3: uses practitioner wording in the markdown and on screen', async () => {
    const ui = await openChecklist({ id: CLEAN_ID, readClient: liveClient() })
    for (const [name, text] of [
      ['markdown', ui.checklist.markdownSummary],
      ['screen', ui.container.textContent],
    ] as const) {
      for (const stale of STALE_WORDS) {
        expect(text, `${name}: ${stale}`).not.toContain(stale)
      }
      for (const plain of PLAIN_WORDS) {
        expect(text, `${name}: ${plain}`).toContain(plain)
      }
    }
    expect(ui.checklist.markdownSummary).toContain(
      '- **Dock transfer** (`dock-transfer`, Scanner app · Ignition HMI) — Contract matches',
    )
    expect(ui.checklist.markdownSummary).toContain(
      `- **Snapshot:** \`${ui.checklist.sourceFingerprint}\``,
    )
  })
})
