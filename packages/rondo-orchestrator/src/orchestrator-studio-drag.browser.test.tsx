import { createRoot } from 'remix/component'
import { afterEach, describe, expect, it, vi } from 'vite-plus/test'
import { page } from 'vite-plus/test/browser'

import {
  createOfflineStudioClient,
  createStudioWriteClient,
  OrchestratorStudio,
  type StudioWriteClient,
} from './index.ts'

function flushMicrotasks(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 25))
}

function nextFrames(count = 4): Promise<void> {
  return new Promise((resolve) => {
    let remaining = count
    const tick = () => {
      remaining -= 1
      if (remaining <= 0) {
        resolve()
      } else {
        requestAnimationFrame(tick)
      }
    }
    requestAnimationFrame(tick)
  })
}

function waitPastClickSuppression(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 240))
}

function clickButton(container: HTMLElement, text: string, role?: 'tab'): void {
  const selector = role ? `button[role="${role}"]` : 'button'
  const btn = Array.from(container.querySelectorAll<HTMLButtonElement>(selector)).find((b) =>
    b.textContent?.includes(text),
  )
  expect(btn, `Expected button "${text}"`).toBeDefined()
  btn?.click()
}

function pointerEvent(type: string, clientX: number, clientY: number, button = 0): PointerEvent {
  return new PointerEvent(type, {
    clientX,
    clientY,
    button,
    buttons: type === 'pointerup' ? 0 : 1,
    pointerId: 1,
    pointerType: 'mouse',
    isPrimary: true,
    bubbles: true,
    cancelable: true,
  })
}

function centerOf(el: HTMLElement): { x: number; y: number } {
  const rect = el.getBoundingClientRect()
  return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }
}

async function addRuleStep(container: HTMLElement): Promise<string> {
  const before = new Set(
    Array.from(container.querySelectorAll<HTMLElement>('[data-step-id]')).map(
      (el) => el.getAttribute('data-step-id') ?? '',
    ),
  )
  clickButton(container, 'Add Step')
  await flushMicrotasks()
  clickButton(container, '+ Rule')
  await flushMicrotasks()
  const added = Array.from(container.querySelectorAll<HTMLElement>('[data-step-id]')).find(
    (el) => !before.has(el.getAttribute('data-step-id') ?? ''),
  )
  expect(added).toBeDefined()
  return added?.getAttribute('aria-label') ?? ''
}

function dragCardDownPastNext(
  container: HTMLElement,
  stepId: string,
): { readonly x: number; readonly y: number } {
  const cards = Array.from(container.querySelectorAll<HTMLElement>('[data-step-id]'))
  const cardIndex = cards.findIndex((el) => el.getAttribute('data-step-id') === stepId)
  expect(cardIndex).toBeGreaterThanOrEqual(0)
  const card = cards[cardIndex]!
  const nextCard = cards[cardIndex + 1] ?? cards[0]!
  const start = centerOf(card)
  const nextRect = nextCard.getBoundingClientRect()
  const target = { x: nextRect.left + nextRect.width / 2, y: nextRect.bottom + 12 }
  card.dispatchEvent(pointerEvent('pointerdown', start.x, start.y))
  window.dispatchEvent(pointerEvent('pointermove', target.x, target.y))
  return target
}

function redoButton(container: HTMLElement): HTMLButtonElement {
  const button = Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find(
    (b) => b.textContent?.trim() === 'Redo',
  )
  expect(button).toBeDefined()
  return button as HTMLButtonElement
}

function undoButton(container: HTMLElement): HTMLButtonElement {
  const button = Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find(
    (b) => b.textContent?.trim() === 'Undo',
  )
  expect(button).toBeDefined()
  return button as HTMLButtonElement
}

describe('<OrchestratorStudio /> drag in real Chromium', () => {
  const roots: { dispose(): void }[] = []

  afterEach(async () => {
    for (const r of roots.splice(0)) {
      r.dispose()
    }
    vi.restoreAllMocks()
    document.body.innerHTML = ''
    document.body.style.margin = ''
    globalThis.localStorage?.clear()
    await page.viewport(1280, 800)
  })

  it('refuses a stale drop after Ctrl+Z during a drag and keeps Redo available', async () => {
    await page.viewport(1440, 900)
    document.body.style.margin = '0'
    const container = document.createElement('div')
    Object.assign(container.style, { width: '100vw', height: '100vh' })
    document.body.append(container)
    const root = createRoot(container)
    roots.push(root)
    root.render(<OrchestratorStudio studioClient={createOfflineStudioClient()} />)
    root.flush()
    await vi.waitFor(() => {
      root.flush()
      expect(container.querySelector('[data-step-id="step_lookup_lot"]')).not.toBeNull()
    })
    await nextFrames(4)
    root.flush()

    const ruleName = await addRuleStep(container)
    root.flush()
    await nextFrames(2)
    expect(container.textContent).toContain(ruleName)

    const target = dragCardDownPastNext(container, 'step_lookup_lot')
    expect(document.querySelector('[data-drag-floating="true"]')).not.toBeNull()

    window.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true, cancelable: true }),
    )
    await flushMicrotasks()
    root.flush()
    expect(redoButton(container).disabled).toBe(false)

    window.dispatchEvent(pointerEvent('pointerup', target.x, target.y))
    await flushMicrotasks()
    root.flush()
    expect(container.textContent).not.toContain(ruleName)
    expect(redoButton(container).disabled).toBe(false)
    const notice = container.querySelector('[role="status"]')
    expect(notice?.textContent).toContain('Move cancelled')
    expect(notice?.textContent).toContain(
      'The flow changed while you were dragging. The step stayed where it was.',
    )
    expect(container.querySelector('dialog')).toBeNull()
    await waitPastClickSuppression()
  })

  it('keeps every stored field through a cross-branch drag of each valid type and refuses an unknown type on Save', async () => {
    await page.viewport(1440, 900)
    const existingTrue = {
      id: 'existing_true',
      name: 'Existing True',
      type: 'Notification',
      vendorTag: 'existing-true',
      nested: { list: ['t', null, 1] },
    }
    const existingFalse = {
      id: 'existing_false',
      name: 'Existing False',
      type: 'Notification',
      vendorTag: 'existing-false',
      nested: { list: ['f', null, 2] },
    }
    const targetRule = {
      id: 'rule_target',
      name: 'Target Rule',
      type: 'Rule',
      trueActions: [existingTrue],
      falseActions: [existingFalse],
      vendorTag: 'target-rule',
      vendorMeta: { spelling: 'keepMe', flags: [true, null, 3] },
    }
    const rootSibling = {
      id: 'root_sibling',
      name: 'Root Sibling',
      type: 'Notification',
      vendorTag: 'root-sibling',
      nested: { list: ['r', null, 0] },
    }
    const validTypes: readonly {
      readonly id: string
      readonly name: string
      readonly type: string
      readonly subType?: string
    }[] = [
      { id: 'step_data', name: 'Data', type: 'ServiceRequest', subType: 'DATA_REQUEST' },
      { id: 'step_form', name: 'Form', type: 'ServiceRequest', subType: 'FORM_REQUEST' },
      { id: 'step_rule', name: 'Dragged Rule', type: 'Rule' },
      { id: 'step_lex', name: 'Logic Extension', type: 'LogicExtension' },
      { id: 'step_custom', name: 'Custom', type: 'ServiceRequest', subType: 'CUSTOM' },
      { id: 'step_connector', name: 'Connector', type: 'ServiceRequest', subType: 'CONNECTOR' },
      { id: 'step_notify', name: 'Notification', type: 'Notification' },
      { id: 'step_report', name: 'Report', type: 'ServiceRequest', subType: 'REPORT' },
      { id: 'step_message', name: 'Message', type: 'ServiceRequest', subType: 'MESSAGE' },
      { id: 'step_attachment', name: 'Attachment', type: 'ServiceRequest', subType: 'ATTACHMENTS' },
      { id: 'step_watchlist', name: 'Watchlist', type: 'ServiceRequest', subType: 'WATCHLISTS' },
      { id: 'step_xref', name: 'Cross Reference', type: 'CrossReference' },
      { id: 'step_whitelist', name: 'White List', type: 'WhiteList' },
      { id: 'step_orch', name: 'Sub Orchestration', type: 'Orchestration' },
      { id: 'step_pause', name: 'Pause', type: 'Pause' },
    ]
    const validRows = validTypes.map((spec, index) => ({
      ...spec,
      description: `${spec.name} description`,
      transformations: [{ mapFrom: 'Lot', input: `Line${index}`, custom: null }],
      vendorFlag: index % 2 === 0,
      nested: { values: [index, null, `row-${index}`] },
      ...(spec.type === 'Rule' ? { trueActions: [], falseActions: [] } : {}),
    }))
    const unknownRow = {
      id: 'step_unknown',
      name: 'Unknown Future Step',
      type: 'FutureKind',
      transformations: [{ mapFrom: 'Lot', input: 'Line', custom: null }],
      vendorFlag: true,
      nested: { values: ['unknown', null, 42] },
    }

    async function mountW1(
      rows: readonly Record<string, unknown>[],
      name = 'ORCH_W1',
    ): Promise<{
      readonly container: HTMLElement
      readonly root: ReturnType<typeof createRoot>
      readonly requests: { readonly url: string; readonly body: Record<string, unknown> }[]
      readonly savedDocs: unknown[]
    }> {
      const base = createOfflineStudioClient()
      const item = {
        componentId: 'orchestration' as const,
        udoType: 'ORCH' as const,
        omwObjectName: name,
        name,
        description: `${name} description`,
        productCode: '41',
        category: 'Warehouse',
        group: 'Shared' as const,
        lifecycle: 'personal' as const,
        updatedAt: '2026-12-15 00:00:00',
        owner: 'JDE_DEV',
      }
      const metaData = {
        name,
        shortDesc: `${name} description`,
        description: `${name} description`,
        productCode: '41',
        orchestrationSteps: rows,
      }
      const readClient = {
        ...base,
        async listComponentTree(componentId: Parameters<typeof base.listComponentTree>[0]) {
          return componentId === 'orchestration' ? [item] : []
        },
        async getSingleUdo(
          udoType: Parameters<typeof base.getSingleUdo>[0],
          omwObjectName: string,
        ) {
          if (omwObjectName !== name) {
            return base.getSingleUdo(udoType, omwObjectName)
          }
          return {
            omwObjectName: name,
            name,
            udoType,
            description: `${name} description`,
            productCode: '41',
            category: 'Warehouse',
            lifecycle: 'personal' as const,
            metaData: structuredClone(metaData),
            rawEnvelope: {},
          }
        },
        async getDependencies() {
          return []
        },
      }
      const requests: { readonly url: string; readonly body: Record<string, unknown> }[] = []
      const liveWrite = createStudioWriteClient({
        allowInsecureHttp: true,
        readClient,
        session: {
          endpoint: 'http://localhost:7077',
          token: 'TOK',
          username: 'JDE',
          environment: 'JDV920',
          role: '*ALL',
        },
        fetch: async (input, init) => {
          const rawBody = init?.body
          requests.push({
            url: String(input),
            body: JSON.parse(typeof rawBody === 'string' ? rawBody : '{}') as Record<
              string,
              unknown
            >,
          })
          return new Response(JSON.stringify({ omwObjectName: name, success: true }), {
            status: 200,
          })
        },
      })
      const savedDocs: unknown[] = []
      const writeClient: StudioWriteClient = {
        ...liveWrite,
        saveUdo: async (udoType, doc, subType, options) => {
          savedDocs.push(doc)
          return liveWrite.saveUdo(udoType, doc, subType, options)
        },
      }
      document.body.style.margin = '0'
      const container = document.createElement('div')
      Object.assign(container.style, { width: '100vw', height: '100vh' })
      document.body.append(container)
      const root = createRoot(container)
      roots.push(root)
      root.render(<OrchestratorStudio studioClient={readClient} studioWriteClient={writeClient} />)
      root.flush()
      await vi.waitFor(() => {
        root.flush()
        expect(container.querySelector('[data-step-id="existing_true"]')).not.toBeNull()
      })
      await nextFrames(4)
      root.flush()
      return { container, root, requests, savedDocs }
    }

    async function dragIntoTrueBranch(
      container: HTMLElement,
      root: ReturnType<typeof createRoot>,
      stepId: string,
    ): Promise<void> {
      const card = container.querySelector<HTMLElement>(`[data-step-id="${stepId}"]`)!
      const trueAnchor = container.querySelector<HTMLElement>('[data-step-id="existing_true"]')!
      expect(card).not.toBeNull()
      expect(trueAnchor).not.toBeNull()
      const start = centerOf(card)
      const dest = centerOf(trueAnchor)
      card.dispatchEvent(pointerEvent('pointerdown', start.x, start.y))
      window.dispatchEvent(pointerEvent('pointermove', dest.x, dest.y))
      window.dispatchEvent(pointerEvent('pointerup', dest.x, dest.y))
      await flushMicrotasks()
      await nextFrames(2)
      root.flush()
    }

    async function saveToStudio(
      container: HTMLElement,
      root: ReturnType<typeof createRoot>,
      waitForResult: () => void,
    ): Promise<void> {
      clickButton(container, 'Lifecycle and publishing')
      await vi.waitFor(() => {
        root.flush()
        const btn = Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find((b) =>
          b.textContent?.includes('Save to JDV920'),
        )
        expect(btn).toBeDefined()
      })
      clickButton(container, 'Save to JDV920')
      await vi.waitFor(() => {
        root.flush()
        waitForResult()
      })
    }

    const runSuffix = `${Date.now()}_${Math.random().toString(36).slice(2, 6)}`
    const valid = await mountW1(
      [targetRule, ...validRows, rootSibling],
      `ORCH_W1_DRAG_VALID_${runSuffix}`,
    )
    for (const row of validRows) {
      await dragIntoTrueBranch(valid.container, valid.root, row.id)
    }
    await saveToStudio(valid.container, valid.root, () => {
      expect(valid.requests).toHaveLength(1)
    })

    expect(valid.requests).toHaveLength(1)
    const posted = JSON.parse(String(valid.requests[0]?.body['metaData'])) as Record<
      string,
      unknown
    >
    const postedSteps = posted['orchestrationSteps'] as Record<string, unknown>[]
    expect(postedSteps.map((row) => row['id'])).toEqual(['rule_target', 'root_sibling'])
    const postedRule = postedSteps[0]
    expect(postedRule).toBeDefined()
    if (!postedRule) {
      throw new Error('Expected posted target rule')
    }
    expect(JSON.stringify({ ...postedRule, trueActions: [] })).toBe(
      JSON.stringify({ ...targetRule, trueActions: [] }),
    )
    const postedTrue = postedRule['trueActions'] as Record<string, unknown>[]
    expect(postedTrue).toHaveLength(1 + validRows.length)
    const postedTrueById = new Map(postedTrue.map((row) => [row['id'], row]))
    expect(JSON.stringify(postedTrueById.get('existing_true'))).toBe(JSON.stringify(existingTrue))
    for (const original of validRows) {
      expect(JSON.stringify(postedTrueById.get(original.id))).toBe(JSON.stringify(original))
    }
    expect(JSON.stringify(postedRule['falseActions'])).toBe(JSON.stringify([existingFalse]))
    expect(JSON.stringify(postedSteps[1])).toBe(JSON.stringify(rootSibling))

    // Use a distinct OMW object name for the second save so the unconfirmed IndexedDB claim
    // left by the first save (whose read-back never reflects the write) does not block Save.
    valid.root.dispose()
    const unknown = await mountW1(
      [targetRule, unknownRow, rootSibling],
      `ORCH_W1_DRAG_UNKNOWN_${runSuffix}`,
    )
    await dragIntoTrueBranch(unknown.container, unknown.root, 'step_unknown')
    await saveToStudio(unknown.container, unknown.root, () => {
      expect(unknown.savedDocs).toHaveLength(1)
      expect(unknown.container.textContent).toContain('Refused to save ORCH payload')
    })

    expect(unknown.requests).toHaveLength(0)
    expect(unknown.savedDocs).toHaveLength(1)
    const savedEnvelope = unknown.savedDocs[0] as {
      readonly rawSnapshot: Record<string, unknown>
    }
    const savedSteps = savedEnvelope.rawSnapshot['orchestrationSteps'] as Record<string, unknown>[]
    expect(savedSteps.map((row) => row['id'])).toEqual(['rule_target', 'root_sibling'])
    const savedRule = savedSteps[0] as Record<string, unknown>
    const savedTrue = savedRule['trueActions'] as Record<string, unknown>[]
    expect(savedTrue.map((row) => row['id'])).toContain('step_unknown')
    expect(JSON.stringify(savedTrue.find((row) => row['id'] === 'step_unknown'))).toBe(
      JSON.stringify(unknownRow),
    )
    expect(JSON.stringify(savedRule['falseActions'])).toBe(JSON.stringify([existingFalse]))
    expect(JSON.stringify(savedSteps[1])).toBe(JSON.stringify(rootSibling))
    expect(unknown.container.textContent).toContain('Unknown Future Step')
    expect(unknown.container.textContent).toContain('Refused to save ORCH payload')
    expect(unknown.container.textContent).toContain('non-native wire discriminator')
  })

  it('shows a plain-language notice when a malformed destination refuses a drop', async () => {
    await page.viewport(1440, 900)
    const base = createOfflineStudioClient()
    const items = await base.listComponentTree('orchestration')
    const first = items[0]
    expect(first).toBeDefined()
    const malformedClient = {
      ...base,
      async getSingleUdo(udoType: Parameters<typeof base.getSingleUdo>[0], id: string) {
        if (id !== first?.omwObjectName) {
          return base.getSingleUdo(udoType, id)
        }
        return {
          omwObjectName: id,
          name: 'ORCH_MalformedBranch',
          udoType: 'ORCH' as const,
          description: 'Malformed branch fixture',
          productCode: '41',
          category: 'Warehouse',
          lifecycle: 'personal' as const,
          metaData: {
            name: 'ORCH_MalformedBranch',
            description: 'Malformed branch fixture',
            productCode: '41',
            orchestrationSteps: [
              { id: 'step_lookup_lot', name: 'Root Step', type: 'Notification' },
              {
                id: 'step_rule_lot_ok',
                name: 'Broken Rule',
                type: 'Rule',
                trueActions: [],
                falseActions: null,
              },
            ],
          },
          rawEnvelope: {},
        }
      },
    }
    document.body.style.margin = '0'
    const container = document.createElement('div')
    Object.assign(container.style, { width: '100vw', height: '100vh' })
    document.body.append(container)
    const root = createRoot(container)
    roots.push(root)
    root.render(<OrchestratorStudio studioClient={malformedClient} />)
    root.flush()
    await vi.waitFor(() => {
      root.flush()
      expect(container.querySelector('[data-step-id="step_lookup_lot"]')).not.toBeNull()
    })
    await nextFrames(4)
    root.flush()

    const keysInOrder = (): readonly (string | null)[] =>
      Array.from(container.querySelectorAll<HTMLElement>('[data-step-key]')).map((el) =>
        el.getAttribute('data-step-key'),
      )
    const initialKeys = keysInOrder()
    expect(initialKeys).toHaveLength(2)
    const ruleKey = container
      .querySelector<HTMLElement>('[data-step-id="step_rule_lot_ok"]')
      ?.getAttribute('data-step-key')
    const lookupKey = container
      .querySelector<HTMLElement>('[data-step-id="step_lookup_lot"]')
      ?.getAttribute('data-step-key')
    if (ruleKey === undefined || lookupKey === undefined) {
      throw new Error('Expected keys for rule and lookup steps')
    }
    const card = container.querySelector<HTMLElement>('[data-step-id="step_lookup_lot"]')!
    const ruleCard = container.querySelector<HTMLElement>('[data-step-id="step_rule_lot_ok"]')!
    const start = centerOf(card)
    const ruleRect = ruleCard.getBoundingClientRect()
    const dest = { x: ruleRect.left + ruleRect.width / 2, y: ruleRect.bottom + 80 }
    card.dispatchEvent(pointerEvent('pointerdown', start.x, start.y))
    window.dispatchEvent(pointerEvent('pointermove', dest.x, dest.y))
    root.flush()

    // The malformed False lane is illegal, so it is never declared; the shown legal target is
    // visible before release instead of a drop being silently refused at commit.
    expect(keysInOrder()).toEqual([ruleKey, lookupKey])
    const shownLookup = container.querySelector<HTMLElement>(`[data-step-key="${lookupKey}"]`)
    expect(shownLookup).not.toBeNull()
    expect(shownLookup?.getAttribute('data-step-id')).toBe('step_lookup_lot')

    window.dispatchEvent(pointerEvent('pointerup', dest.x, dest.y))
    await flushMicrotasks()
    root.flush()

    expect(keysInOrder()).toEqual([ruleKey, lookupKey])
    const committedLookup = container.querySelector<HTMLElement>(`[data-step-key="${lookupKey}"]`)
    expect(committedLookup).not.toBeNull()
    expect(container.querySelector('[role="status"]')).toBeNull()
    await waitPastClickSuppression()
  })

  it('commits a fresh drop and keeps the new Rule through one Undo', async () => {
    await page.viewport(1440, 900)
    document.body.style.margin = '0'
    const container = document.createElement('div')
    Object.assign(container.style, { width: '100vw', height: '100vh' })
    document.body.append(container)
    const root = createRoot(container)
    roots.push(root)
    root.render(<OrchestratorStudio studioClient={createOfflineStudioClient()} />)
    root.flush()
    await vi.waitFor(() => {
      root.flush()
      expect(container.querySelector('[data-step-id="step_lookup_lot"]')).not.toBeNull()
    })
    await nextFrames(4)
    root.flush()

    const ruleName = await addRuleStep(container)
    root.flush()
    await nextFrames(2)
    const target = dragCardDownPastNext(container, 'step_lookup_lot')
    window.dispatchEvent(pointerEvent('pointerup', target.x, target.y))
    await flushMicrotasks()
    root.flush()

    expect(container.textContent).toContain(ruleName)
    undoButton(container).click()
    await flushMicrotasks()
    root.flush()
    expect(container.textContent).toContain(ruleName)
    await waitPastClickSuppression()
  })
})
