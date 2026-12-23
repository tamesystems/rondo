// @vitest-environment happy-dom
import { createRoot } from 'remix/component'
import { afterEach, describe, expect, it, vi } from 'vite-plus/test'

import { createOfflineStudioClient, OrchestratorStudio } from './index.ts'

// happy-dom can't parse `@layer` rules Remix inserts for `css()`; styles aren't under test here.
CSSStyleSheet.prototype.insertRule = () => 0

function flushMicrotasks(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 25))
}

function clickButton(container: HTMLElement, text: string, role?: 'tab'): void {
  const selector = role ? `button[role="${role}"]` : 'button'
  const btn = Array.from(container.querySelectorAll<HTMLButtonElement>(selector)).find((b) =>
    b.textContent?.includes(text),
  )
  expect(btn, `Expected button "${text}"`).toBeDefined()
  btn?.click()
}

function timingOn(container: HTMLElement, stepId: string): boolean {
  const card = container.querySelector<HTMLElement>(`[data-step-id="${stepId}"]`)
  const text = card?.textContent
  return text !== null && text !== undefined && /\d+ms/.test(text)
}

async function mountStudio(rows: readonly Record<string, unknown>[]): Promise<{
  readonly container: HTMLElement
  readonly root: ReturnType<typeof createRoot>
}> {
  const name = 'ORCH_RunIdentity'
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
    async getSingleUdo(udoType: Parameters<typeof base.getSingleUdo>[0], omwObjectName: string) {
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
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  root.render(<OrchestratorStudio studioClient={readClient} />)
  root.flush()
  await flushMicrotasks()
  root.flush()
  return { container, root }
}

async function runDryRun(
  container: HTMLElement,
  root: ReturnType<typeof createRoot>,
): Promise<void> {
  clickButton(container, 'Test', 'tab')
  await flushMicrotasks()
  root.flush()
  clickButton(container, 'Start dry run')
  await flushMicrotasks()
  root.flush()
  clickButton(container, 'Flow', 'tab')
  await flushMicrotasks()
  root.flush()
}

async function moveSecondStepBeforeFirst(
  container: HTMLElement,
  root: ReturnType<typeof createRoot>,
): Promise<void> {
  // happy-dom's 1024px window is dense chrome, where Reorder lives under More.
  clickButton(container, 'More')
  await flushMicrotasks()
  root.flush()
  clickButton(container, 'Reorder')
  await flushMicrotasks()
  root.flush()
  const move = container.querySelector<HTMLButtonElement>('button[aria-label="Move Beta up"]')
  expect(move).not.toBeNull()
  expect(move?.disabled).toBe(false)
  move?.click()
  await flushMicrotasks()
  root.flush()
}

describe('R12 slice 6b: run results bind to the document revision and StepKeys', () => {
  const roots: { dispose(): void }[] = []

  afterEach(() => {
    for (const root of roots.splice(0)) {
      root.dispose()
    }
    vi.restoreAllMocks()
    document.body.innerHTML = ''
    globalThis.localStorage?.clear()
  })

  it('duplicate native IDs: only the traced card is highlighted and shows timing', async () => {
    const mounted = await mountStudio([
      {
        id: 'rule_dup',
        name: 'Choose Branch',
        type: 'Rule',
        trueActions: [{ id: 'dup', name: 'Traced Duplicate', type: 'Notification' }],
        falseActions: [{ id: 'dup', name: 'Untraced Duplicate', type: 'Notification' }],
      },
    ])
    roots.push(mounted.root)
    await runDryRun(mounted.container, mounted.root)

    const duplicates = Array.from(
      mounted.container.querySelectorAll<HTMLElement>('[data-step-id="dup"]'),
    )
    expect(duplicates).toHaveLength(2)
    const traced = duplicates.find((card) => card.getAttribute('aria-label') === 'Traced Duplicate')
    const untraced = duplicates.find(
      (card) => card.getAttribute('aria-label') === 'Untraced Duplicate',
    )
    expect(traced).toBeDefined()
    expect(untraced).toBeDefined()
    if (traced === undefined || untraced === undefined) {
      return
    }
    expect(traced.textContent).toMatch(/\d+ms/)
    expect(untraced.textContent).not.toMatch(/\d+ms/)
    expect(untraced.textContent).not.toContain('Traced')
    expect(traced.className).not.toBe(untraced.className)
  })

  it('a structural move detaches trace and timings, shows out of date, and undo reattaches them', async () => {
    const mounted = await mountStudio([
      { id: 'step_a', name: 'Alpha', type: 'Notification' },
      { id: 'step_b', name: 'Beta', type: 'Notification' },
    ])
    roots.push(mounted.root)
    await runDryRun(mounted.container, mounted.root)
    expect(timingOn(mounted.container, 'step_a')).toBe(true)
    expect(timingOn(mounted.container, 'step_b')).toBe(true)
    expect(mounted.container.textContent).not.toContain('out of date')

    await moveSecondStepBeforeFirst(mounted.container, mounted.root)
    expect(mounted.container.textContent).toContain('out of date')
    for (const card of Array.from(
      mounted.container.querySelectorAll<HTMLElement>('[data-step-id]'),
    )) {
      expect(card.textContent).not.toMatch(/\d+ms/)
      expect(card.textContent).not.toContain('Traced')
    }

    clickButton(mounted.container, 'Undo')
    await flushMicrotasks()
    mounted.root.flush()
    expect(mounted.container.textContent).not.toContain('out of date')
    expect(timingOn(mounted.container, 'step_a')).toBe(true)
    expect(timingOn(mounted.container, 'step_b')).toBe(true)
    await new Promise((resolve) => setTimeout(resolve, 100))
  })

  it('a test-suite result becomes out of date after a structural edit and never attaches to cards', async () => {
    const mounted = await mountStudio([
      { id: 'step_a', name: 'Alpha', type: 'Notification' },
      { id: 'step_b', name: 'Beta', type: 'Notification' },
    ])
    roots.push(mounted.root)
    clickButton(mounted.container, 'Test', 'tab')
    await flushMicrotasks()
    mounted.root.flush()
    clickButton(mounted.container, 'Run all tests locally')
    await flushMicrotasks()
    mounted.root.flush()
    expect(mounted.container.textContent).toMatch(/\d+\/\d+ passed/)
    expect(mounted.container.textContent).not.toContain('out of date')

    clickButton(mounted.container, 'Flow', 'tab')
    await flushMicrotasks()
    mounted.root.flush()
    await moveSecondStepBeforeFirst(mounted.container, mounted.root)
    for (const card of Array.from(
      mounted.container.querySelectorAll<HTMLElement>('[data-step-id]'),
    )) {
      expect(card.textContent).not.toMatch(/\d+ms/)
      expect(card.textContent).not.toContain('Traced')
    }

    clickButton(mounted.container, 'Test', 'tab')
    await flushMicrotasks()
    mounted.root.flush()
    expect(mounted.container.textContent).toContain('out of date')
    await new Promise((resolve) => setTimeout(resolve, 100))
  })

  it('a field-only inspector edit keeps trace and timings attached', async () => {
    const mounted = await mountStudio([
      { id: 'step_a', name: 'Alpha', type: 'Notification' },
      { id: 'step_b', name: 'Beta', type: 'Notification' },
    ])
    roots.push(mounted.root)
    await runDryRun(mounted.container, mounted.root)
    expect(timingOn(mounted.container, 'step_a')).toBe(true)
    if (mounted.container.textContent?.includes('Show Inspector')) {
      clickButton(mounted.container, 'Show Inspector')
      await flushMicrotasks()
      mounted.root.flush()
    }

    const card = mounted.container.querySelector<HTMLElement>('[data-step-id="step_a"]')
    expect(card).not.toBeNull()
    card?.click()
    await flushMicrotasks()
    mounted.root.flush()

    clickButton(mounted.container, 'Run behavior')
    await flushMicrotasks()
    mounted.root.flush()

    const rawOutput = mounted.container.querySelector<HTMLButtonElement>('#insp-step-raw-step_a')
    expect(rawOutput).not.toBeNull()
    rawOutput?.click()
    await flushMicrotasks()
    mounted.root.flush()
    expect(mounted.container.textContent).toContain('Raw response')
    expect(mounted.container.textContent).not.toContain('out of date')
    expect(timingOn(mounted.container, 'step_a')).toBe(true)
    expect(timingOn(mounted.container, 'step_b')).toBe(true)
  })
})
