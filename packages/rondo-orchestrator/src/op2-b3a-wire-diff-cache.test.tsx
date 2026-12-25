// @vitest-environment happy-dom
import { createRoot, type RemixNode } from 'remix/component'
import { afterEach, describe, expect, it, vi } from 'vite-plus/test'

import { OutgoingWireDiffDrawer } from './OutgoingWireDiffDrawer.tsx'
import {
  computeStepUnmappedCounts,
  prefetchOrchestrationStepInputs,
  StepInputsCache,
} from './step-inputs-cache.ts'
import type { StudioReadClient, StudioStepInputInfo } from './studio-client.ts'
import {
  openWorkbenchDoc,
  pushWorkbenchPatches,
  viewOrchestrationDraft,
  type OrchestrationWorkbenchDoc,
} from './workbench-doc.ts'

// happy-dom cannot parse `@layer` rules inserted by Remix `css()`; swallow them cleanly for tests.
CSSStyleSheet.prototype.insertRule = () => 0

function open(metaData: Record<string, unknown>): OrchestrationWorkbenchDoc {
  const doc = openWorkbenchDoc({
    family: 'orchestration',
    single: {
      omwObjectName: 'ORC_ID',
      name: 'Order intake',
      description: 'Fixture',
      udoType: 'ORCH',
      productCode: '41',
      lifecycle: 'personal',
      metaData,
      rawEnvelope: {},
    },
  })
  if (doc.family !== 'orchestration') {
    throw new Error('Expected orchestration workbench doc')
  }
  return doc
}

const step = (id: string, udoName: string, transformations: unknown[] = []) => ({
  id,
  name: id,
  type: 'DataRequest',
  udoName,
  transformations,
})

const required = (name: string): StudioStepInputInfo => ({ name, type: 'String', required: true })

const mounted: Array<{ root: ReturnType<typeof createRoot>; container: HTMLElement }> = []

function mount(node: RemixNode): HTMLElement {
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  root.render(node)
  root.flush()
  mounted.push({ root, container })
  return container
}

afterEach(() => {
  for (const { root, container } of mounted.splice(0)) {
    root.dispose()
    container.remove()
  }
})

function click(container: ParentNode, label: string): void {
  const button = Array.from(container.querySelectorAll('button')).find(
    (node) => node.textContent?.trim() === label,
  )
  if (button === undefined) {
    throw new Error(`No button "${label}"`)
  }
  button.click()
}

describe('OutgoingWireDiffDrawer', () => {
  it('lists exact wire paths, previews, kept-as-saved count and both actions', () => {
    const doc = pushWorkbenchPatches(
      open({ shortDesc: 'Old text', vendorBlob: { a: 1 }, steps: [] }),
      [{ op: 'set', path: ['shortDesc'], value: 'New text' }],
    )
    const onProceedToSave = vi.fn()
    const onOpenDiffAndSource = vi.fn()
    const view = mount(
      <OutgoingWireDiffDrawer
        doc={doc}
        open
        onClose={() => {}}
        onProceedToSave={onProceedToSave}
        onOpenDiffAndSource={onOpenDiffAndSource}
      />,
    )
    const dialog = view.querySelector('[role="dialog"]')
    const text = dialog?.textContent ?? ''
    expect(text).toContain('Order intake')
    expect(text).toContain('ORC_ID')
    expect(text).toContain(doc.baseFingerprint)
    expect(text).toContain('1 unsaved change')
    expect(view.querySelector('[data-wire-path="shortDesc"]')?.textContent).toMatch(
      /Short description.*Changed.*Old text.*New text/,
    )
    expect(dialog?.querySelector('details')?.textContent).toMatch(/Changed.*shortDesc/)
    expect(text).toContain('1 other setting unchanged')
    click(view, 'Inspect in Diff & Source')
    expect(onOpenDiffAndSource).toHaveBeenCalledTimes(1)
    click(view, 'Continue to lifecycle and save')
    expect(onProceedToSave).toHaveBeenCalledTimes(1)
  })

  it('never prints plaintext or masked secret values', () => {
    const doc = pushWorkbenchPatches(open({ password: 'hunter2', steps: [] }), [
      { op: 'set', path: ['password'], value: 'swordfish' },
      {
        op: 'set',
        path: ['headers'],
        value: [
          { key: 'apiKey', value: 'abc123' },
          { key: 'x', value: '********' },
          { key: 'body', value: '{"clientSecret":"zzz999"}' },
        ],
      },
      { op: 'set', path: ['defaults'], value: [{ output: 'szPassword', defaultValue: 'qwe789' }] },
    ])
    const text = mount(<OutgoingWireDiffDrawer doc={doc} open onClose={() => {}} />).textContent
    expect(text).toContain('password')
    expect(text).toContain('Hidden')
    for (const secret of ['hunter2', 'swordfish', 'abc123', '********', 'zzz999', 'qwe789']) {
      expect(text).not.toContain(secret)
    }
  })

  it('shows the zero-drift state, and renders nothing when closed', () => {
    const doc = open({ shortDesc: 'Same', steps: [] })
    const view = mount(<OutgoingWireDiffDrawer doc={doc} open onClose={() => {}} />)
    expect(view.textContent).toContain('No unsaved changes')
    const closed = mount(<OutgoingWireDiffDrawer doc={doc} open={false} onClose={() => {}} />)
    expect(closed.childElementCount).toBe(0)
  })
})

describe('computeStepUnmappedCounts', () => {
  const inputs = [required('a'), required('b'), { name: 'c', type: 'String' }]
  const countsFor = (transformations: unknown[]) => {
    const doc = open({ steps: [step('s1', 'DR_1', transformations)] })
    const view = viewOrchestrationDraft(doc)
    return {
      key: doc.stepIndex.entries[0]?.key,
      counts: computeStepUnmappedCounts(view, doc.stepIndex, () => inputs),
    }
  }

  it('counts required inputs with no source and no default', () => {
    const { key, counts } = countsFor([{ input: 'x', output: 'a' }])
    expect([...counts]).toEqual([[key, 1]])
    expect([...countsFor([{ input: '  ', output: 'a' }]).counts.values()]).toEqual([2])
  })

  it('omits a step once a source or defaultValue covers every required input', () => {
    const { counts } = countsFor([
      { input: 'x', output: 'a' },
      { input: '', output: 'b', defaultValue: '1' },
    ])
    expect(counts.size).toBe(0)
  })

  it('walks nested rule branches', () => {
    const doc = open({
      steps: [
        { id: 'r', name: 'r', type: 'Rule', trueActions: [step('t', 'DR_1')], falseActions: [] },
      ],
    })
    const counts = computeStepUnmappedCounts(
      viewOrchestrationDraft(doc),
      doc.stepIndex,
      () => inputs,
    )
    expect([...counts.values()]).toEqual([2])
  })
})

describe('prefetchOrchestrationStepInputs', () => {
  const doc = () =>
    viewOrchestrationDraft(
      open({ steps: [step('s1', 'DR_1'), step('s2', 'DR_1'), step('s3', 'DR_2')] }),
    )
  const settle = () => new Promise((resolve) => setTimeout(resolve, 10))
  const clientWith = (getStepInputs: StudioReadClient['getStepInputs']) =>
    ({
      mode: 'live',
      environment: 'DV920',
      endpoint: 'https://ais.example.test/jderest',
      getStepInputs,
    }) as unknown as StudioReadClient

  it('requests each distinct component once across repeated calls', async () => {
    const get = vi.fn(async () => [required('a')])
    const cache = new StepInputsCache()
    const onUpdate = vi.fn()
    const client = clientWith(get)
    const run = () => prefetchOrchestrationStepInputs(client, doc(), cache, () => true, onUpdate)
    run()
    run()
    await settle()
    run()
    await settle()
    expect(get.mock.calls).toEqual([
      [{ omwObjectName: 'DR_1', udoType: 'SREQ' }],
      [{ omwObjectName: 'DR_2', udoType: 'SREQ' }],
    ])
    expect(onUpdate).toHaveBeenCalled()
    expect(cache.inputsFor(client, 'DR_1')).toEqual([required('a')])
  })

  it('drops results for a stale caller without calling onUpdate', async () => {
    let current = true
    const cache = new StepInputsCache()
    const onUpdate = vi.fn()
    const client = clientWith(async () => [required('a')])
    prefetchOrchestrationStepInputs(client, doc(), cache, () => current, onUpdate)
    current = false
    await settle()
    expect(onUpdate).not.toHaveBeenCalled()
    expect(cache.inputsFor(client, 'DR_1')).toBeUndefined()
  })

  it('keeps a failure visible and does not retry until invalidated', async () => {
    const get = vi.fn(async (): Promise<StudioStepInputInfo[]> => {
      throw new Error('HTTP 500')
    })
    const cache = new StepInputsCache()
    const onUpdate = vi.fn()
    const client = clientWith(get)
    const run = () => prefetchOrchestrationStepInputs(client, doc(), cache, () => true, onUpdate)
    run()
    await settle()
    run()
    await settle()
    expect(get).toHaveBeenCalledTimes(2)
    expect(cache.errorFor(client, 'DR_1')).toBe('HTTP 500')
    expect(onUpdate).toHaveBeenCalled()
    cache.invalidate(client, 'DR_1')
    run()
    await settle()
    expect(get).toHaveBeenCalledTimes(3)
    cache.clear()
    expect(cache.errorFor(client, 'DR_2')).toBeUndefined()
  })

  it('ignores a reply that lands after the cache was cleared', async () => {
    const cache = new StepInputsCache()
    const onUpdate = vi.fn()
    const client = clientWith(async () => [required('a')])
    prefetchOrchestrationStepInputs(client, doc(), cache, () => true, onUpdate)
    cache.clear()
    await settle()
    expect(onUpdate).not.toHaveBeenCalled()
    expect(cache.inputsFor(client, 'DR_1')).toBeUndefined()
  })
})
