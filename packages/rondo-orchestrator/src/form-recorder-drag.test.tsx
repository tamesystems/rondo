// @vitest-environment happy-dom
import { createRoot } from 'remix/component'
import { afterEach, describe, expect, it, vi } from 'vite-plus/test'

import { FormRecorderPanel } from './FormRecorderPanel.tsx'
import type { FormRequestDoc } from './component-codecs.ts'
import { createOfflineStudioClient } from './sample-studio.ts'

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

function pointerEvent(type: string, clientX: number, clientY: number, button = 0): PointerEvent {
  return new PointerEvent(type, { clientX, clientY, button, bubbles: true, cancelable: true })
}

function flushMicrotasks(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 25))
}

function waitPastClickSuppression(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 100))
}

function formRequestDoc(): FormRequestDoc {
  return {
    kind: 'form_request',
    name: 'Form Recorder Drag',
    description: 'Recorder drag test',
    application: 'P4113',
    formName: 'P4113_W4113A',
    version: 'ZJDE0001',
    actions: [],
    sourceFingerprint: 'fp',
    rawSnapshot: {},
  }
}

describe('M10 E4 Form Recorder stale drag drop', () => {
  const roots: { dispose(): void }[] = []

  afterEach(() => {
    for (const root of roots.splice(0)) {
      root.dispose()
    }
    document.body.innerHTML = ''
  })

  async function mountWithTwoActions(): Promise<{
    readonly container: HTMLElement
    readonly root: ReturnType<typeof createRoot>
  }> {
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    roots.push(root)
    root.render(
      <FormRecorderPanel
        doc={formRequestDoc()}
        studioClient={createOfflineStudioClient()}
        onApplyCompiled={vi.fn()}
      />,
    )
    root.flush()
    const preset = [...container.querySelectorAll('button')].find((button) =>
      button.textContent?.includes('P4113_W4113A'),
    )
    expect(preset).toBeDefined()
    preset?.click()
    await flushMicrotasks()
    root.flush()
    const okButton = [...container.querySelectorAll('button')].find((button) =>
      button.textContent?.includes('OK (Post Transfer)'),
    )
    expect(okButton).toBeDefined()
    okButton?.click()
    await flushMicrotasks()
    root.flush()
    okButton?.click()
    await flushMicrotasks()
    root.flush()
    return { container, root }
  }

  it('refuses a drop after an action was removed mid-drag', async () => {
    const { container, root } = await mountWithTwoActions()
    const grip = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Drag to reorder recorded action 1"]',
    )
    expect(grip).not.toBeNull()
    grip?.dispatchEvent(pointerEvent('pointerdown', 50, 30))
    window.dispatchEvent(pointerEvent('pointermove', 90, 30))
    expect(document.querySelector('[data-drag-floating="true"]')).not.toBeNull()

    const removeSecond = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Remove recorded action 2"]',
    )
    expect(removeSecond).not.toBeNull()
    removeSecond?.click()
    await flushMicrotasks()
    root.flush()

    window.dispatchEvent(pointerEvent('pointerup', 90, 30))
    await flushMicrotasks()
    root.flush()

    expect(container.textContent).toContain('Recorded Action Tape (1)')
    expect(container.querySelector('button[aria-label="Remove recorded action 2"]')).toBeNull()
    const notice = container.querySelector('[role="status"]')
    expect(notice?.textContent).toContain('Move cancelled')
    expect(notice?.textContent).toContain(
      'The recording changed while you were dragging. The action stayed where it was.',
    )
    expect(container.querySelector('dialog')).toBeNull()
    await waitPastClickSuppression()
  })

  it('refuses a drop from a previous recording session after Stop and restart', async () => {
    const { container, root } = await mountWithTwoActions()
    const grip = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Drag to reorder recorded action 1"]',
    )
    expect(grip).not.toBeNull()
    grip?.dispatchEvent(pointerEvent('pointerdown', 50, 30))
    window.dispatchEvent(pointerEvent('pointermove', 90, 30))

    const stop = [...container.querySelectorAll('button')].find(
      (button) => button.textContent?.trim() === 'Stop',
    )
    expect(stop).toBeDefined()
    stop?.click()
    await flushMicrotasks()
    root.flush()

    const preset = [...container.querySelectorAll('button')].find((button) =>
      button.textContent?.includes('P4113_W4113A'),
    )
    expect(preset).toBeDefined()
    preset?.click()
    await flushMicrotasks()
    root.flush()

    const okButton = [...container.querySelectorAll('button')].find((button) =>
      button.textContent?.includes('OK (Post Transfer)'),
    )
    okButton?.click()
    await flushMicrotasks()
    root.flush()

    window.dispatchEvent(pointerEvent('pointerup', 90, 30))
    await flushMicrotasks()
    root.flush()

    expect(container.textContent).toContain('Recording · 1 step(s)')
    expect(container.textContent).toContain('Recorded Action Tape (1)')
    await waitPastClickSuppression()
  })
})
