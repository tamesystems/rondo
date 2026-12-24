// @vitest-environment happy-dom
import { createRoot } from 'remix/component'
import { afterEach, beforeEach, describe, expect, it } from 'vite-plus/test'
import { installTestWebLocks } from './test/web-locks.ts'

import {
  createOfflineStudioClient,
  createOfflineStudioWriteClient,
  OrchestratorStudio,
  type StudioReadClient,
  type StudioWriteClient,
  type StudioWriteResult,
} from './index.ts'

// happy-dom can't parse `@layer` rules Remix inserts for `css()`; styles aren't under test here.
// oxlint-disable-next-line typescript/unbound-method -- re-bound below with .call(this)
const insertRule = CSSStyleSheet.prototype.insertRule
CSSStyleSheet.prototype.insertRule = function (this: CSSStyleSheet, rule: string, index?: number) {
  try {
    return insertRule.call(this, rule, index)
  } catch {
    return 0
  }
}

function flushMicrotasks(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 25))
}

function clickButton(container: HTMLElement, text: string): void {
  const btn = Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find((b) =>
    b.textContent?.includes(text),
  )
  expect(btn, `Expected button "${text}"`).toBeDefined()
  btn?.click()
}

function clickButtonByLabel(container: HTMLElement, label: string): void {
  const btn = container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)
  expect(btn, `Expected button labelled "${label}"`).toBeDefined()
  btn?.click()
}

async function appendStepAtRoot(
  container: HTMLElement,
  root: ReturnType<typeof createRoot>,
  currentLength: number,
): Promise<void> {
  const trigger = container.querySelector<HTMLButtonElement>(
    `button[aria-label="Add a step here"][data-insert-slot="root:${currentLength}"]`,
  )
  expect(trigger, `Expected edge insert button at root:${currentLength}`).not.toBeNull()
  trigger?.click()
  await flushMicrotasks()
  root.flush()
  const option = Array.from(
    container.querySelectorAll<HTMLButtonElement>('[data-insert-palette="true"] [role="option"]'),
  ).find((b) => b.textContent?.includes('Data request'))
  expect(option, 'Expected Data request insert palette option').toBeDefined()
  option?.click()
  await flushMicrotasks()
  root.flush()
}

function stepNames(container: HTMLElement): readonly string[] {
  return [...container.querySelectorAll<HTMLElement>('[data-step-id]')].map(
    (el) => el.getAttribute('aria-label') ?? '',
  )
}

function makeReadClient(
  orchestrations: readonly { readonly name: string; readonly steps: readonly string[] }[],
): StudioReadClient {
  const base = createOfflineStudioClient()
  const records = new Map(
    orchestrations.map((orch) => [
      orch.name,
      {
        omwObjectName: orch.name,
        name: orch.name,
        description: `${orch.name} description`,
        productCode: '41',
        category: 'Warehouse',
        lifecycle: 'personal' as const,
        metaData: {
          name: orch.name,
          description: `${orch.name} description`,
          productCode: '41',
          orchestrationSteps: orch.steps.map((stepName, index) => ({
            id: `step_${index + 1}`,
            name: stepName,
            type: 'Notification',
          })),
        },
      },
    ]),
  )
  const items = [...records.values()].map((record) => ({
    componentId: 'orchestration' as const,
    udoType: 'ORCH' as const,
    omwObjectName: record.omwObjectName,
    name: record.name,
    description: record.description,
    productCode: record.productCode,
    category: record.category,
    group: 'Shared' as const,
    lifecycle: record.lifecycle,
    updatedAt: '2026-12-15 00:00:00',
    owner: 'JDE_DEV',
  }))
  return {
    ...base,
    async listComponentTree(componentId) {
      return componentId === 'orchestration' ? items : []
    },
    async getSingleUdo(udoType, omwObjectName) {
      const record = records.get(omwObjectName)
      if (!record) {
        return base.getSingleUdo(udoType, omwObjectName)
      }
      return {
        omwObjectName: record.omwObjectName,
        name: record.name,
        udoType: 'ORCH',
        description: record.description,
        productCode: record.productCode,
        category: record.category,
        lifecycle: record.lifecycle,
        metaData: structuredClone(record.metaData),
        rawEnvelope: {},
      }
    },
    async getDependencies() {
      return []
    },
    async getActionSecurity(udoType) {
      return {
        udoType,
        objectTypeEnabled: true,
        createAuthority: true,
        reserveAuthority: true,
        publishAuthority: false,
      }
    },
  }
}

function makeDeferredSaveClient(): {
  readonly client: StudioWriteClient
  readonly pendingSaves: readonly {
    submit(): void
    readonly docName: string
  }[]
} {
  const base = createOfflineStudioWriteClient()
  const pendingSaves: { submit(): void; readonly docName: string }[] = []
  const client: StudioWriteClient = {
    ...base,
    saveUdo(udoType, doc, subType, options) {
      return new Promise<StudioWriteResult>((resolve, reject) => {
        let result: StudioWriteResult | undefined
        let error: unknown
        let settled = false
        void base
          .saveUdo(udoType, doc, subType, options)
          .then((value) => {
            result = value
            settled = true
          })
          .catch((caught: unknown) => {
            error = caught
            settled = true
          })
        pendingSaves.push({
          docName: doc.omwObjectName,
          submit() {
            expect(settled).toBe(true)
            if (error !== undefined) {
              reject(error instanceof Error ? error : new Error('Deferred save failed'))
              return
            }
            resolve(result as StudioWriteResult)
          },
        })
      })
    },
  }
  return { client, pendingSaves }
}

describe('M10 E7 Orchestrator Studio late Save replies', () => {
  const roots: { dispose(): void }[] = []
  const originalInnerWidth = window.innerWidth

  let restoreLocks: (() => void) | undefined

  beforeEach(() => {
    restoreLocks = installTestWebLocks()
    Object.defineProperty(window, 'innerWidth', { value: 1440, configurable: true, writable: true })
  })

  afterEach(() => {
    restoreLocks?.()
    restoreLocks = undefined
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

  async function mountStudio(
    orchestrations: readonly { readonly name: string; readonly steps: readonly string[] }[],
  ): Promise<{
    readonly container: HTMLElement
    readonly root: ReturnType<typeof createRoot>
    readonly pendingSaves: readonly { submit(): void; readonly docName: string }[]
  }> {
    const deferred = makeDeferredSaveClient()
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    roots.push(root)
    root.render(
      <OrchestratorStudio
        studioClient={makeReadClient(orchestrations)}
        studioWriteClient={deferred.client}
      />,
    )
    root.flush()
    await flushMicrotasks()
    root.flush()
    return { container, root, pendingSaves: deferred.pendingSaves }
  }

  it('drops the submitted patch prefix once so edits made during Save are applied once', async () => {
    const { container, root, pendingSaves } = await mountStudio([
      { name: 'ORCH_LateSave', steps: ['A', 'B'] },
    ])

    clickButton(container, 'Reorder')
    await flushMicrotasks()
    clickButtonByLabel(container, 'Move A down')
    await flushMicrotasks()
    expect(stepNames(container)).toEqual(['B', 'A'])

    clickButton(container, 'Add Step')
    await flushMicrotasks()
    const addStepLabels = Array.from(
      container.querySelectorAll<HTMLButtonElement>('button'),
    ).filter((b) => /^\+ (?:Notification|DataRequest|Report)$/.test(b.textContent?.trim() ?? ''))
    expect(addStepLabels.length).toBeGreaterThan(0)
    addStepLabels[0]?.click()
    await flushMicrotasks()
    expect(stepNames(container)).toHaveLength(3)
    const submittedThird = stepNames(container)[2]

    clickButton(container, 'Lifecycle and publishing')
    await flushMicrotasks()
    clickButton(container, 'Save to SANDBOX')
    await flushMicrotasks()
    expect(pendingSaves).toHaveLength(1)

    // While Save is in flight, insert one more step. Screen is B, A, C, NEW.
    await appendStepAtRoot(container, root, 3)
    const beforeReply = stepNames(container)
    expect(beforeReply[0]).toBe('B')
    expect(beforeReply[1]).toBe('A')
    expect(beforeReply[2]).toBe(submittedThird)
    expect(beforeReply).toHaveLength(4)
    const newStepName = beforeReply[3]

    pendingSaves[0]?.submit()
    await flushMicrotasks()
    await flushMicrotasks()
    root.flush()

    const afterReply = stepNames(container)
    expect(afterReply).toEqual(['B', 'A', submittedThird, newStepName])
    expect(afterReply.filter((name) => name === newStepName)).toHaveLength(1)
    expect(container.textContent).not.toContain('Baseline conflict')
    expect(container.textContent).toContain('Review changes (1)')
  })

  it('keeps the newer insert on top of the saved snapshot instead of reverting the save', async () => {
    const { container, root, pendingSaves } = await mountStudio([
      { name: 'ORCH_LateSave', steps: ['A', 'B'] },
    ])

    clickButton(container, 'Reorder')
    await flushMicrotasks()
    clickButtonByLabel(container, 'Move A down')
    await flushMicrotasks()
    expect(stepNames(container)).toEqual(['B', 'A'])

    clickButton(container, 'Lifecycle and publishing')
    await flushMicrotasks()
    clickButton(container, 'Save to SANDBOX')
    await flushMicrotasks()
    expect(pendingSaves).toHaveLength(1)

    await appendStepAtRoot(container, root, 2)
    const insertedName = stepNames(container)[2]
    expect(stepNames(container)).toEqual(['B', 'A', insertedName])

    pendingSaves[0]?.submit()
    await flushMicrotasks()
    await flushMicrotasks()
    root.flush()

    expect(stepNames(container)).toEqual(['B', 'A', insertedName])
    expect(container.textContent).not.toContain('Baseline conflict')
  })

  it('freezes the replay base and shows a conflict when the user undid past the submitted prefix', async () => {
    const { container, root, pendingSaves } = await mountStudio([
      { name: 'ORCH_LateSave', steps: ['A', 'B'] },
    ])

    clickButton(container, 'Reorder')
    await flushMicrotasks()
    clickButtonByLabel(container, 'Move A down')
    await flushMicrotasks()
    expect(stepNames(container)).toEqual(['B', 'A'])

    clickButton(container, 'Lifecycle and publishing')
    await flushMicrotasks()
    clickButton(container, 'Save to SANDBOX')
    await flushMicrotasks()
    expect(pendingSaves).toHaveLength(1)

    clickButton(container, 'Undo')
    await flushMicrotasks()
    root.flush()
    expect(stepNames(container)).toEqual(['A', 'B'])

    pendingSaves[0]?.submit()
    await flushMicrotasks()
    await flushMicrotasks()
    root.flush()

    // Local history is preserved against the original replay base, and the conflict is explicit.
    expect(container.textContent).toContain('Baseline conflict')
    expect(stepNames(container)).toEqual(['A', 'B'])
    const saveButton = Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find(
      (b) => b.textContent?.includes('Save to SANDBOX'),
    )
    expect(saveButton?.disabled).toBe(true)

    // Nothing from the local history was lost: the undone edit is still redoable.
    clickButton(container, 'Redo')
    await flushMicrotasks()
    root.flush()
    expect(stepNames(container)).toEqual(['B', 'A'])
  })

  it('treats an equal-valued re-edit after undo as divergence, not an intact prefix', async () => {
    const { container, root, pendingSaves } = await mountStudio([
      { name: 'ORCH_LateSave', steps: ['A', 'B'] },
    ])

    clickButton(container, 'Reorder')
    await flushMicrotasks()
    clickButtonByLabel(container, 'Move A down')
    await flushMicrotasks()
    expect(stepNames(container)).toEqual(['B', 'A'])

    clickButton(container, 'Lifecycle and publishing')
    await flushMicrotasks()
    clickButton(container, 'Save to SANDBOX')
    await flushMicrotasks()
    expect(pendingSaves).toHaveLength(1)

    clickButton(container, 'Undo')
    await flushMicrotasks()
    expect(stepNames(container)).toEqual(['A', 'B'])

    // Recreate an identical move patch value as a new history entry (no redo).
    clickButtonByLabel(container, 'Move A down')
    await flushMicrotasks()
    root.flush()
    expect(stepNames(container)).toEqual(['B', 'A'])

    pendingSaves[0]?.submit()
    await flushMicrotasks()
    await flushMicrotasks()
    root.flush()

    expect(container.textContent).toContain('Baseline conflict')
    expect(stepNames(container)).toEqual(['B', 'A'])
  })

  it('ignores a save reply after the user switched to another document', async () => {
    const { container, root, pendingSaves } = await mountStudio([
      { name: 'ORCH_A', steps: ['A', 'B'] },
      { name: 'ORCH_B', steps: ['X', 'Y'] },
    ])

    clickButton(container, 'Reorder')
    await flushMicrotasks()
    clickButtonByLabel(container, 'Move A down')
    await flushMicrotasks()
    clickButton(container, 'Lifecycle and publishing')
    await flushMicrotasks()
    clickButton(container, 'Save to SANDBOX')
    await flushMicrotasks()
    expect(pendingSaves).toHaveLength(1)

    // Switch to the other catalog document while the saved reply is still in flight.
    const otherDoc = Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find((b) =>
      b.textContent?.includes('ORCH_B'),
    )
    expect(otherDoc, 'Expected catalog item ORCH_B').toBeDefined()
    otherDoc?.click()
    await flushMicrotasks()
    await flushMicrotasks()
    root.flush()
    expect(container.textContent).toContain('ORCH_B')
    expect(stepNames(container)).toEqual(['X', 'Y'])

    pendingSaves[0]?.submit()
    await flushMicrotasks()
    await flushMicrotasks()
    root.flush()

    expect(container.textContent).toContain('ORCH_B')
    expect(stepNames(container)).toEqual(['X', 'Y'])
    expect(container.textContent).not.toContain('Baseline conflict')
    expect(container.textContent).not.toContain(
      'Additional edits were made while Save to Studio was in flight',
    )
  })
})
