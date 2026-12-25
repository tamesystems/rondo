// @vitest-environment happy-dom
import { createRoot } from 'remix/component'
import { afterEach, beforeEach, describe, expect, it } from 'vite-plus/test'

import {
  buildOmwPromotionChecklist,
  createOfflineStudioClient,
  lintOrchestrationDocument,
  parseOrchestrationMetadata,
  type StudioReadClient,
} from './core.ts'
import { OrchestratorStudio } from './index.ts'

// happy-dom can't parse `@layer` rules Remix inserts for `css()`; styles aren't under test here.
CSSStyleSheet.prototype.insertRule = () => 0

function flush(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 25))
}

function makeEditableClient(metaDataOverrides: Record<string, unknown> = {}): StudioReadClient {
  const base = createOfflineStudioClient()
  const omwObjectName = 'ORCH_OP1_A3B'
  const item = {
    componentId: 'orchestration' as const,
    udoType: 'ORCH' as const,
    omwObjectName,
    name: 'ORCH_Op1A3b',
    description: 'Editable test orchestration',
    productCode: '41',
    category: 'Warehouse',
    group: 'Personal' as const,
    lifecycle: 'personal' as const,
    updatedAt: '2026-12-20 00:00:00',
    owner: 'JDE_DEV',
  }
  const metaData: Record<string, unknown> = {
    name: item.name,
    shortDesc: item.description,
    description: item.description,
    productCode: '41',
    stateful: false,
    inputTypes: [],
    orchestrationSteps: [
      {
        id: 'step_1',
        name: 'Lookup Item',
        type: 'ServiceRequest',
        subType: 'DATA_REQUEST',
        omwObjectName: 'SREQ_F4101',
        transformations: [],
      },
    ],
    ...metaDataOverrides,
  }
  return {
    ...base,
    async listComponentTree(componentId) {
      return componentId === 'orchestration' ? [item] : []
    },
    async getSingleUdo(udoType, id) {
      if (id !== omwObjectName) {
        return base.getSingleUdo(udoType, id)
      }
      return {
        omwObjectName,
        name: item.name,
        udoType,
        description: item.description,
        productCode: item.productCode,
        category: item.category,
        lifecycle: 'personal' as const,
        metaData: structuredClone(metaData),
        rawEnvelope: {},
      }
    },
    async getDependencies() {
      return []
    },
  }
}

function typeInSearch(input: HTMLInputElement, value: string): void {
  input.value = value
  input.dispatchEvent(new Event('input', { bubbles: true }))
}

function pressKey(target: Element, key: string): void {
  target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
}

function clickButton(container: HTMLElement, text: string): void {
  const button = [...container.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
    b.textContent?.includes(text),
  )
  expect(button, `Expected button "${text}"`).toBeDefined()
  button?.click()
}

async function readWireJson(
  container: HTMLElement,
  root: ReturnType<typeof createRoot>,
): Promise<Record<string, unknown>> {
  clickButton(container, 'Diff & Source')
  await flush()
  root.flush()
  const pre = container.querySelector('pre')
  expect(pre?.textContent).toBeTruthy()
  return JSON.parse(pre?.textContent ?? '{}') as Record<string, unknown>
}

describe('OP1-A3b Insert Palette, While loop, Pause stateful banner, and UNBOUND_STEP lint', () => {
  const roots: { dispose(): void }[] = []
  const originalInnerWidth = window.innerWidth

  beforeEach(() => {
    Object.defineProperty(window, 'innerWidth', { value: 1440, configurable: true, writable: true })
  })

  afterEach(() => {
    for (const r of roots.splice(0)) {
      r.dispose()
    }
    Object.defineProperty(window, 'innerWidth', {
      value: originalInnerWidth,
      configurable: true,
      writable: true,
    })
    document.body.innerHTML = ''
    globalThis.localStorage?.clear()
  })

  async function mountStudio(metaDataOverrides: Record<string, unknown> = {}) {
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    roots.push(root)
    root.render(<OrchestratorStudio studioClient={makeEditableClient(metaDataOverrides)} />)
    root.flush()
    await flush()
    root.flush()
    return { container, root }
  }

  it('AT1: opens 16-entry grouped searchable Insert Palette, filters by label and Oracle keywords, inserts via ArrowDown+Enter, and restores focus on Escape', async () => {
    const { container, root } = await mountStudio()
    const trigger = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Add a step here"][data-insert-slot="root:1"]',
    )
    expect(trigger).not.toBeNull()
    trigger?.click()
    await flush()
    root.flush()

    expect(trigger?.getAttribute('aria-expanded')).toBe('true')
    const search = container.querySelector<HTMLInputElement>('input[aria-label="Find a step type"]')
    expect(search).not.toBeNull()
    expect(document.activeElement).toBe(search)

    const groups = [...container.querySelectorAll<HTMLElement>('[role="listbox"] [role="group"]')]
    const groupHeadings = groups.map((group) => {
      const labelledBy = group.getAttribute('aria-labelledby')
      return labelledBy ? document.getElementById(labelledBy)?.textContent?.trim() : ''
    })
    expect(groupHeadings).toEqual([
      'Work with JD Edwards',
      'Call something else',
      'Decide and repeat',
      'Check and translate values',
      'Tell people',
    ])

    const allOptions = [
      ...container.querySelectorAll<HTMLElement>('[role="listbox"] [role="option"]'),
    ]
    expect(allOptions).toHaveLength(16)

    // Filter by label substring "rep" -> includes Report (first match)
    typeInSearch(search!, 'rep')
    await flush()
    root.flush()
    const repOptions = [...container.querySelectorAll<HTMLElement>('[role="option"]')].map(
      (o) => o.textContent ?? '',
    )
    expect(repOptions[0]).toContain('Report')
    expect(repOptions.every((text) => !text.includes('Form request'))).toBe(true)

    // Keyword filtering: UBE, XREF, LEX, BSFN, NTF, SREQ
    for (const [keyword, expectedLabel] of [
      ['UBE', 'Report'],
      ['XREF', 'Cross reference'],
      ['LEX', 'Logic extension'],
      ['BSFN', 'Custom request'],
      ['NTF', 'Notification'],
      ['SREQ', 'Form request'],
    ] as const) {
      typeInSearch(search!, keyword)
      await flush()
      root.flush()
      const texts = [...container.querySelectorAll<HTMLElement>('[role="option"]')].map(
        (o) => o.textContent ?? '',
      )
      expect(
        texts.some((t) => t.includes(expectedLabel)),
        `keyword "${keyword}"`,
      ).toBe(true)
    }

    // Escape closes palette and returns focus to trigger button
    pressKey(search!, 'Escape')
    await flush()
    root.flush()
    expect(container.querySelector('input[aria-label="Find a step type"]')).toBeNull()
    expect(document.activeElement).toBe(trigger)

    // Reopen, press ArrowDown (moves from Form request -> Data request) + Enter -> inserts and selects
    trigger?.click()
    await flush()
    root.flush()
    const reopenedSearch = container.querySelector<HTMLInputElement>(
      'input[aria-label="Find a step type"]',
    )
    expect(reopenedSearch).not.toBeNull()
    pressKey(reopenedSearch!, 'ArrowDown')
    await flush()
    root.flush()
    pressKey(reopenedSearch!, 'Enter')
    await flush()
    root.flush()

    expect(container.querySelector('input[aria-label="Find a step type"]')).toBeNull()
    const cards = [...container.querySelectorAll<HTMLElement>('[data-flow-node="step"]')]
    expect(cards).toHaveLength(2)
    expect(cards[1]?.querySelector('[aria-pressed="true"]')).not.toBeNull()

    const wire = await readWireJson(container, root)
    const steps = wire['orchestrationSteps'] as Record<string, unknown>[]
    expect(steps[1]).toMatchObject({ type: 'ServiceRequest', subType: 'DATA_REQUEST' })
    expect(steps[1]?.['omwObjectName']).toBeUndefined()
  })

  it('AT2: inserts While loop as native Rule with whileLoop: true and renders a While badge on the canvas card', async () => {
    const { container, root } = await mountStudio()
    const trigger = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Add a step here"][data-insert-slot="root:1"]',
    )
    expect(trigger).not.toBeNull()
    trigger?.click()
    await flush()
    root.flush()

    const search = container.querySelector<HTMLInputElement>('input[aria-label="Find a step type"]')
    expect(search).not.toBeNull()
    typeInSearch(search!, 'While loop')
    await flush()
    root.flush()
    pressKey(search!, 'Enter')
    await flush()
    root.flush()

    const cards = [...container.querySelectorAll<HTMLElement>('[data-flow-node="step"]')]
    expect(cards).toHaveLength(2)
    expect(cards[1]?.textContent).toContain('While')

    const wire = await readWireJson(container, root)
    const steps = wire['orchestrationSteps'] as Record<string, unknown>[]
    expect(steps[1]).toMatchObject({ type: 'Rule', whileLoop: true })
    expect(steps[1]?.['subType']).toBeUndefined()
  })

  it('AT3: inserts Pause when stateful is off, shows warning banner with Turn on Stateful, and patches stateful: true on click', async () => {
    const { container, root } = await mountStudio({ stateful: false })
    const trigger = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Add a step here"][data-insert-slot="root:1"]',
    )
    expect(trigger).not.toBeNull()
    trigger?.click()
    await flush()
    root.flush()

    const search = container.querySelector<HTMLInputElement>('input[aria-label="Find a step type"]')
    expect(search).not.toBeNull()
    typeInSearch(search!, 'Pause')
    await flush()
    root.flush()

    const pauseOption = container.querySelector<HTMLButtonElement>('[role="option"]')
    expect(pauseOption).not.toBeNull()
    expect(pauseOption?.disabled).toBe(false)
    pauseOption?.click()
    await flush()
    root.flush()

    const inspector = container.querySelector<HTMLElement>(
      'aside[aria-label="Step and Orchestration Inspector"]',
    )
    expect(inspector).not.toBeNull()
    expect(inspector?.textContent).toContain('Pause needs a stateful orchestration')

    const turnOnBtn = [...(inspector?.querySelectorAll<HTMLButtonElement>('button') ?? [])].find(
      (b) => b.textContent?.trim() === 'Turn on Stateful',
    )
    expect(turnOnBtn).toBeDefined()
    turnOnBtn?.click()
    await flush()
    root.flush()

    expect(inspector?.textContent).not.toContain('Pause needs a stateful orchestration')
    const startNode = container.querySelector<HTMLElement>('[data-flow-node="start"]')
    expect(startNode?.textContent).toContain('Stateful')

    const wire = await readWireJson(container, root)
    expect(wire['stateful']).toBe(true)
    const steps = wire['orchestrationSteps'] as Record<string, unknown>[]
    expect(steps[1]).toMatchObject({ type: 'Pause' })
  })

  it('AT4: emits UNBOUND_STEP lint error for unbound component steps, skips Pause, and blocks OMW promotion until bound', () => {
    const unboundDoc = parseOrchestrationMetadata(
      {
        name: 'ORCH_UnboundCheck',
        productCode: '41',
        orchestrationSteps: [
          {
            id: 's1',
            name: 'New DataRequest Step 1',
            type: 'ServiceRequest',
            subType: 'DATA_REQUEST',
          },
          { id: 's2', name: 'Wait Approval', type: 'Pause' },
          {
            id: 's3',
            name: 'Bound Form',
            type: 'ServiceRequest',
            subType: 'FORM_REQUEST',
            omwObjectName: 'SREQ_P4113',
          },
        ],
      },
      { omwObjectName: 'ORCH_UNBOUND_CHECK', name: 'ORCH_UnboundCheck', productCode: '41' },
    )

    const issues = lintOrchestrationDocument(unboundDoc)
    const unboundIssues = issues.filter((issue) => issue.code === 'UNBOUND_STEP')
    expect(unboundIssues).toEqual([
      {
        code: 'UNBOUND_STEP',
        severity: 'error',
        path: 'steps[0]',
        message: 'Step 1 has no component. Choose one or remove the step',
      },
    ])

    const blockedChecklist = buildOmwPromotionChecklist({
      draft: unboundDoc,
      original: unboundDoc,
      dependencies: [],
      usages: [],
      canvasAttention: [],
      sourceEnvironment: 'JDV920',
      sourceMode: 'live',
      targetEnvironment: 'JPY920',
    })
    expect(blockedChecklist.readyForOmwSubmission).toBe(false)
    expect(blockedChecklist.lintErrors).toContainEqual(unboundIssues[0])

    const boundDoc = parseOrchestrationMetadata(
      {
        name: 'ORCH_UnboundCheck',
        productCode: '41',
        orchestrationSteps: [
          {
            id: 's1',
            name: 'Bound Data',
            type: 'ServiceRequest',
            subType: 'DATA_REQUEST',
            omwObjectName: 'SREQ_F4101',
          },
          { id: 's2', name: 'Wait Approval', type: 'Pause' },
          {
            id: 's3',
            name: 'Bound Form',
            type: 'ServiceRequest',
            subType: 'FORM_REQUEST',
            omwObjectName: 'SREQ_P4113',
          },
        ],
      },
      { omwObjectName: 'ORCH_UNBOUND_CHECK', name: 'ORCH_UnboundCheck', productCode: '41' },
    )
    expect(lintOrchestrationDocument(boundDoc).filter((i) => i.code === 'UNBOUND_STEP')).toEqual([])
    const readyChecklist = buildOmwPromotionChecklist({
      draft: boundDoc,
      original: boundDoc,
      dependencies: [],
      usages: [],
      canvasAttention: [],
      sourceEnvironment: 'JDV920',
      sourceMode: 'live',
      targetEnvironment: 'JPY920',
    })
    expect(readyChecklist.readyForOmwSubmission).toBe(true)
  })
})
