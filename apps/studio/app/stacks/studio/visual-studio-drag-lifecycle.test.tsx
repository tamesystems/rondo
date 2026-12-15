// @vitest-environment happy-dom
import { createRoot } from 'remix/component'
import { afterEach, describe, expect, it, vi } from 'vite-plus/test'

import { createFakeOrchestrationClient } from '@tamesystems/rondo-host/testing'
import type { EnterpriseOne } from '@tamesystems/rondo-host'
import type { StackSpec } from '@tamesystems/rondo-stacks'
import { installDragResourceLedger, type DragResourceLedger } from '@tamesystems/rondo-ui/testing'

import { VisualStudio } from './VisualStudio.tsx'

// happy-dom can't parse `@layer` rules Remix inserts for `css()`; styles aren't under test here.
const insertRuleDesc = Object.getOwnPropertyDescriptor(CSSStyleSheet.prototype, 'insertRule')
const originalInsertRule = insertRuleDesc?.value as
  | ((this: CSSStyleSheet, rule: string, index?: number) => number)
  | undefined
CSSStyleSheet.prototype.insertRule = function (this: CSSStyleSheet, rule: string, index?: number) {
  try {
    return originalInsertRule ? originalInsertRule.call(this, rule, index) : 0
  } catch {
    return 0
  }
}

function testEnterpriseOne(): EnterpriseOne {
  const { client } = createFakeOrchestrationClient(() => ({}))
  return { client, user: { userId: 'DRAG_TEST', environment: 'JDV920' } }
}

function twoCardSpec(): StackSpec {
  return {
    version: 1,
    meta: { id: 'drag-lifecycle', title: 'Drag Lifecycle' },
    initialCard: 'main',
    initialState: {},
    orchestrations: {},
    cards: [
      { id: 'main', title: 'Main', blocks: [] },
      { id: 'other', title: 'Other', blocks: [] },
    ],
  }
}

function pointerEvent(type: string, clientX: number, clientY: number, button = 0): PointerEvent {
  return new PointerEvent(type, { clientX, clientY, button, bubbles: true, cancelable: true })
}

function waitPastClickSuppression(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 100))
}

function expectClean(ledger: DragResourceLedger): void {
  expect(ledger.listeners).toEqual([])
  expect(ledger.pendingTimeouts).toBe(0)
  expect(ledger.pendingFrames).toBe(0)
  expect(document.querySelector('[data-drag-floating="true"]')).toBeNull()
}

describe('M10 E5 Stacks VisualStudio drag lifecycle', () => {
  const roots: { dispose(): void }[] = []
  let ledger: DragResourceLedger | undefined

  afterEach(() => {
    ledger?.restore()
    ledger = undefined
    for (const root of roots.splice(0)) {
      root.dispose()
    }
    document.body.innerHTML = ''
  })

  function mountStudio(): {
    readonly container: HTMLElement
    readonly root: ReturnType<typeof createRoot>
  } {
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    roots.push(root)
    root.render(
      <VisualStudio
        spec={twoCardSpec()}
        enterpriseOne={testEnterpriseOne()}
        onChange={vi.fn()}
      />,
    )
    root.flush()
    return { container, root }
  }

  it('ends a card drag with zero window listeners, timers or frames', async () => {
    const { container, root } = mountStudio()
    const pill = container.querySelector<HTMLElement>('[data-drag-id="card:main"]')
    expect(pill).not.toBeNull()
    ledger = installDragResourceLedger()
    pill?.dispatchEvent(pointerEvent('pointerdown', 50, 30))
    expect(ledger.listenerCount('keydown')).toBe(1)
    window.dispatchEvent(pointerEvent('pointermove', 90, 30))
    window.dispatchEvent(pointerEvent('pointerup', 90, 30))
    await waitPastClickSuppression()
    root.flush()
    expectClean(ledger)
  })

  it('unmounts mid-drag without leaving listeners or committing', async () => {
    const { container, root } = mountStudio()
    const pill = container.querySelector<HTMLElement>('[data-drag-id="card:main"]')
    expect(pill).not.toBeNull()
    ledger = installDragResourceLedger()
    pill?.dispatchEvent(pointerEvent('pointerdown', 50, 30))
    expect(ledger.listenerCount('keydown')).toBe(1)
    window.dispatchEvent(pointerEvent('pointermove', 90, 30))
    root.dispose()
    root.flush()
    await waitPastClickSuppression()
    expectClean(ledger)
  })
})
