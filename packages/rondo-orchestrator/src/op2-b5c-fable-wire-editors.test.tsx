// @vitest-environment happy-dom
import { ScrollingTable } from '@tamesystems/rondo-ui'
import { createRoot, type RemixNode } from 'remix/component'
import { afterEach, describe, expect, it, vi } from 'vite-plus/test'

import { renderFormRequestDetail } from './form-request-detail.tsx'
import type { FormRequestView } from './form-request-model.ts'
import { renderOperationsTab } from './OperationsAndDebugPanels.tsx'
import { buildSchedulerViewState } from './scheduler-view-model.ts'
import { renderStepCoreSection, type StepInspectorContext } from './step-inspector.tsx'
import { createOfflineStudioClient } from './index.ts'
import { renderAvailableValuesTable, renderStepInputsTable } from './wire-mapper-tables.tsx'

const rules: string[] = []
CSSStyleSheet.prototype.insertRule = (rule: string) => (rules.push(rule), 0)

let root: ReturnType<typeof createRoot> | undefined
afterEach(() => {
  root?.dispose()
  root = undefined
  document.body.replaceChildren()
})

function mount(node: RemixNode) {
  const container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  root.render(node)
  root.flush()
  return container
}

const rulesFor = (el: Element) => {
  const names = [...el.classList]
  return rules.filter((r) => names.some((n) => r.includes(n))).join('\n')
}

const region = (c: Element) => c.querySelector<HTMLElement>('[role="region"]')!

describe('op2-b5c-fable-wire-editors', () => {
  it('AT1: ScrollingTable with disableVerticalScroll neither caps nor clips its height', () => {
    const c = mount(
      <ScrollingTable label="t" summary="s" rowCount={1} disableVerticalScroll={true}>
        <table />
      </ScrollingTable>,
    )
    expect(region(c).style.maxHeight).toBe('')
    expect(region(c).style.overflowY).toBe('visible')
  })

  it('AT1: both wire tables drop the inner vertical scrollbar', () => {
    const values = renderAvailableValuesTable({
      items: [],
      onArmSource: vi.fn(),
      onToggleGroup: vi.fn(),
    })
    expect(region(mount(values)).style.maxHeight).toBe('')
    root!.dispose()
    document.body.replaceChildren()
    const inputs = renderStepInputsTable({
      rows: [],
      onConnectArmed: vi.fn(),
      onRemoveMapping: vi.fn(),
    })
    expect(region(mount(inputs)).style.maxHeight).toBe('')
  })

  it('AT1: keeps Status badges whole and names truncated cells in a title', () => {
    const c = mount(
      renderStepInputsTable({
        rows: [
          {
            target: 'AddressNumberOfTheShipToCustomer',
            source: 'PreviousStep.VeryLongOutputName',
            type: 'String',
            required: false,
            status: 'missing-source',
            matchedValue: undefined,
            defaultValue: undefined,
            componentDefaultValue: undefined,
            description: undefined,
            inComponent: true,
            transformationIndex: 0,
          },
        ],
        onConnectArmed: vi.fn(),
        onRemoveMapping: vi.fn(),
      }),
    )
    const status = c.querySelector('tr[data-row] td:last-child > span')!
    expect(status.textContent).toContain('Missing source')
    expect(rulesFor(status)).toMatch(/white-space:\s*nowrap/)
    expect(rulesFor(status)).toMatch(/width:\s*max-content/)
    for (const text of ['AddressNumberOfTheShipToCustomer', 'PreviousStep.VeryLongOutputName']) {
      expect(c.querySelector(`[title="${text}"]`)?.textContent).toBe(text)
    }
  })

  it('AT2: gives the Component picker the full width and a title with the ID', () => {
    const id = 'SREQ_F41021_Availability'
    const ctx = {
      doc: { steps: [], stateful: false },
      step: { id: 's1', name: 'Lookup', type: 'DataRequest', udoName: id, extra: {} },
      readOnly: false,
      environment: 'JDV920',
      onSearchComponents: async () => [],
      onOpenStepUdo: vi.fn(),
      onUpdateStep: vi.fn(),
      onPatchWire: vi.fn(),
    } as unknown as StepInspectorContext
    const c = mount(<div>{renderStepCoreSection(ctx).body}</div>)
    const field = c.querySelector(`[title="${id}"]`)!
    expect(field.querySelector('input')).not.toBeNull()
    const open = [...c.querySelectorAll('button')].find((b) => b.textContent === 'Open component')!
    expect(field.contains(open)).toBe(false)
    expect(rulesFor(field.parentElement!)).not.toMatch(/minmax\(0(px)?, 1fr\) auto/)
  })

  it('AT3: states why Pause is disabled on an errored job and words errors consistently', () => {
    const job = {
      jobName: 'Sync',
      serviceName: 'Sync',
      status: 'error' as const,
      autoStart: true,
      lastException: 'ORA-00001',
    }
    const scheduler = buildSchedulerViewState({
      clientMode: 'offline',
      samplePreview: true,
      capabilityAvailable: true,
      readOnlyEnv: undefined,
      loadState: 'loaded',
      data: {
        provenance: 'sample',
        engineStatus: 'running',
        autoStartScheduler: true,
        services: [job],
      },
    })
    const c = mount(
      renderOperationsTab({
        scheduler,
        checking: false,
        detail: undefined,
        failedRuns: [],
        isLiveMode: false,
        tools: [],
        onLaunch: vi.fn(),
        onRefresh: vi.fn(),
        onTogglePreview: vi.fn(),
        onToggleJobPause: vi.fn(),
      }),
    )
    const pause = [...c.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Pause')!
    expect(pause.closest('td')!.textContent).toContain('Fix the error before pausing')
    expect(c.textContent).toContain('The server reported an error.')
    expect(c.textContent).not.toContain('The service reported')
  })

  it.each([
    ['offline', "This form's controls aren't available in sample data"],
    ['live', 'No form controls loaded for this form yet'],
  ] as const)('AT4: explains an empty Returned values for a bound form (%s)', (mode, text) => {
    const view = {
      forms: [
        {
          application: 'P4113',
          formName: 'W4113A',
          version: '',
          formTitle: '',
          actions: [],
          returnControlIds: [],
          interconnects: [],
          flags: {},
        },
      ],
      rootFlags: {},
      editableFlags: {},
      isFlat: false,
    } as unknown as FormRequestView
    const c = mount(
      renderFormRequestDetail({
        rawSnapshot: {},
        view,
        studioClient: { ...createOfflineStudioClient(), mode },
        formControls: [],
        readOnly: false,
        onPatchWire: vi.fn(),
      }),
    )
    expect(c.textContent).toContain(text)
    expect(c.textContent).not.toContain('Choose a form to select values to return')
  })
})
