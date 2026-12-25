// @vitest-environment happy-dom
import { createRoot, type RemixNode } from 'remix/component'
import { afterEach, describe, expect, it, vi } from 'vite-plus/test'

import {
  createOfflineStudioClient,
  createOfflineStudioWriteClient,
  LifecycleModal,
} from './index.ts'
import { renderOperationsTab } from './OperationsAndDebugPanels.tsx'
import { buildSchedulerViewState } from './scheduler-view-model.ts'
import type { StepMappingRow } from './step-mappings-model.ts'
import { renderAvailableValuesTable, renderStepInputsTable } from './wire-mapper-tables.tsx'
import { openWorkbenchDoc } from './workbench-doc.ts'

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

const row = (
  target: string,
  status: StepMappingRow['status'],
  source = '',
  defaultValue?: string,
): StepMappingRow => ({
  target,
  source,
  status,
  defaultValue,
  type: 'String',
  required: status === 'required',
  matchedValue: undefined,
  componentDefaultValue: undefined,
  description: undefined,
  inComponent: true,
  transformationIndex: undefined,
})

describe('op2-b5e-fable-pass2-p1', () => {
  it('AT1: keeps Step inputs badges on screen and shows hidden defaults under From', () => {
    const c = mount(
      renderStepInputsTable({
        rows: [
          row('A', 'mapped', 'Branch'),
          row('B', 'uses-default', '', 'M30'),
          row('C', 'required'),
          row('D', 'missing-source', 'Gone'),
        ],
        onConnectArmed: vi.fn(),
        onRemoveMapping: vi.fn(),
      }),
    )
    const secondary = (sel: string) =>
      [...c.querySelector(sel)!.children].map((e) => e.hasAttribute('data-col-priority'))
    expect(secondary('thead tr')).toEqual([false, true, false, true, false])
    expect(secondary('tr[data-row]')).toEqual([false, true, false, true, false])
    const css = rulesFor(c.querySelector('table')!)
    expect(css).toMatch(/@container[^{]*max-width:\s*560px/)
    expect(css).toMatch(/position:\s*sticky/)
    expect(css).toMatch(/data-missing-source[^{]*td:last-child/)
    const wrap = c.querySelector('[role="region"]')!.closest('[data-wire-table]')!
    expect(rulesFor(wrap)).toMatch(/container-type:\s*inline-size/)
    const fallback = c.querySelector('[data-wire-target="B"] td:nth-child(3) [data-narrow-only]')!
    expect(fallback.textContent).toBe('M30')
    expect(fallback.getAttribute('title')).toBe('M30')
    expect(c.querySelectorAll('[data-narrow-only]')).toHaveLength(1)
  })

  it('AT1: truncates long available values and never shrinks Missing source', () => {
    const path = 'PreviousStep.VeryLongOutputName'
    const c = mount(
      renderAvailableValuesTable({
        items: [
          {
            group: 'Inputs',
            name: 'Output',
            path,
            scopeLabel: 'Input',
            type: 'String',
            isArray: false,
            sample: undefined,
            stepId: undefined,
            whereUsable: undefined,
          },
        ],
        missingSources: ['Gone.LongSourceName'],
        onArmSource: vi.fn(),
        onToggleGroup: vi.fn(),
      }),
    )
    for (const text of [path, 'Gone.LongSourceName']) {
      const el = c.querySelector(`td [title="${text}"]`)!
      expect(el.textContent).toBe(text)
      expect(rulesFor(el)).toMatch(/text-overflow:\s*ellipsis/)
      expect(rulesFor(el)).toMatch(/max-width:\s*150px/)
    }
    const badge = c.querySelector('tr[data-missing-source] td:nth-child(2) > span')!
    expect(badge.textContent).toBe('Missing source')
    expect(rulesFor(badge)).toMatch(/flex-shrink:\s*0/)
  })

  it('AT2: explains the disabled Pause on an errored job from the real view model', () => {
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
        services: [{ jobName: 'Sync', serviceName: 'Sync', status: 'error', autoStart: true }],
      },
    })
    expect(scheduler.jobs[0]!.canPause).toBe(false)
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
    expect(pause.disabled).toBe(true)
    expect(pause.closest('td')!.textContent).toContain('Fix the error before pausing')
  })

  it.each(['personal', 'shared'] as const)(
    'AT3: uses plain labels in the lifecycle modal (%s)',
    async (lifecycle) => {
      const readClient = createOfflineStudioClient()
      const single = await readClient.getSingleUdo('ORCH', 'ORCH_260101001')
      const doc = openWorkbenchDoc({ family: 'orchestration', single: { ...single, lifecycle } })
      const c = mount(
        <LifecycleModal
          canvasAttention={[]}
          doc={doc}
          readClient={readClient}
          writeClient={createOfflineStudioWriteClient()}
          dependencies={[]}
          usages={[]}
          captureTicket={() => ({
            sessionId: 1,
            docLoadId: 1,
            revision: 0,
            family: doc.family,
            omwObjectName: 'ORCH_260101001',
            baseFingerprint: doc.baseFingerprint,
          })}
          isDocumentTicketCurrent={() => true}
          onAppliedWrite={vi.fn()}
          onClose={vi.fn()}
        />,
      )
      const labels = () =>
        [...c.querySelectorAll('button, label, strong, h1, h2, h3, div')]
          .filter((e) => e.children.length === 0)
          .map((e) => e.textContent ?? '')
      const seen = labels()
      const tab = async (name: string) => {
        const button = [...c.querySelectorAll('button')].find((b) => b.textContent === name)
        expect(button, name).toBeDefined()
        button!.click()
        await new Promise((resolve) => setTimeout(resolve, 10))
        root!.flush()
        seen.push(...labels())
      }
      await tab('Promotion checklist')
      expect(c.textContent).toContain('Approval readiness')
      expect(c.textContent).toMatch(/Ready for approval|Action needed/)
      for (const name of ['Compare environments', 'Import diff', 'Studio ZIP']) {
        await tab(name)
      }
      for (const text of ['Project', 'Request publication', 'Note to approver']) {
        expect(seen).toContain(text)
      }
      expect(seen.filter((text) => /\bOMW\b/.test(text))).toEqual([])
    },
  )
})
