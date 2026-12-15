// @vitest-environment happy-dom
import { createRoot } from 'remix/component'
import { afterEach, describe, expect, it, vi } from 'vite-plus/test'

import {
  createOfflineStudioClient,
  parseComponentDocument,
  type LogicExtensionDoc,
} from './core.ts'
import { LogicExtensionEditor } from './LogicExtensionEditor.tsx'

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

const roots: ReturnType<typeof createRoot>[] = []

afterEach(() => {
  for (const root of roots.splice(0)) {
    root.dispose()
  }
  document.body.innerHTML = ''
  vi.restoreAllMocks()
})

function makeRect(left: number, top: number, width: number, height: number): DOMRect {
  return {
    left,
    top,
    width,
    height,
    right: left + width,
    bottom: top + height,
    x: left,
    y: top,
    toJSON: () => ({}),
  } as DOMRect
}

function pointerEvent(type: string, clientX: number, clientY: number, button = 0): PointerEvent {
  return new PointerEvent(type, { clientX, clientY, button, bubbles: true, cancelable: true })
}

function flushMicrotasks(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 100))
}

function malformedLogicExtensionDoc(): LogicExtensionDoc {
  const metaData = {
    name: 'LEX_MalformedMove',
    shortDesc: 'Malformed destination fixture',
    lexDefinition: JSON.stringify({
      statements: [
        {
          type: 'assign',
          lineNumber: 1,
          title: 'Assign 1',
          parameters: { target: { dict: 'ID' }, source: { value: '0' } },
        },
        {
          type: 'if',
          lineNumber: 3,
          title: 'Broken If',
          parameters: {
            condition: { operation: '>' },
            if: { statements: null },
            else: { statements: [] },
          },
        },
      ],
    }),
  }
  const parsed = parseComponentDocument('logic_extension', metaData, 'LEX_MalformedMove')
  if (parsed.kind !== 'logic_extension') {
    throw new Error('Expected a logic extension document')
  }
  return parsed
}

describe('M10 E3 Logic Extension refused move notice', () => {
  it('shows the reason for a refused move and publishes nothing', async () => {
    const doc = malformedLogicExtensionDoc()
    const onChange = vi.fn<(next: LogicExtensionDoc) => void>()
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    roots.push(root)
    root.render(
      <LogicExtensionEditor
        doc={doc}
        studioClient={createOfflineStudioClient()}
        onChange={onChange}
      />,
    )
    root.flush()

    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: HTMLElement,
    ) {
      if (this.getAttribute('aria-hidden') === 'true') {
        return makeRect(-10000, 0, 600, 400)
      }
      if (this.closest('[aria-hidden="true"]') !== null) {
        const nested = this.closest('[data-drag-id="line_3"]') !== null
        return makeRect(-10000, nested ? 300 : 10, 200, 60)
      }
      if (this.getAttribute('data-drag-id') === 'line_1') {
        return makeRect(0, 0, 200, 60)
      }
      if (this.querySelector('[data-drag-id="line_1"]') !== null) {
        return makeRect(0, 0, 600, 400)
      }
      return makeRect(0, 0, 200, 60)
    })

    const card = container.querySelector<HTMLElement>('[data-drag-id="line_1"]')
    expect(card).not.toBeNull()
    const grip = card?.querySelector<HTMLElement>('span[title^="Drag to reorder"]')
    expect(grip).not.toBeNull()
    grip?.dispatchEvent(pointerEvent('pointerdown', 50, 30))
    window.dispatchEvent(pointerEvent('pointermove', 50, 330))
    window.dispatchEvent(pointerEvent('pointerup', 50, 330))
    await flushMicrotasks()
    root.flush()

    expect(onChange).not.toHaveBeenCalled()
    const notice = container.querySelector('[role="status"]')
    expect(notice?.textContent).toContain('Move not applied')
    expect(notice?.textContent).toContain(
      'The destination branch is malformed, so the statement was not moved.',
    )
    expect(container.querySelector('dialog')).toBeNull()

    const dismiss = Array.from(notice?.querySelectorAll('button') ?? []).find((button) =>
      button.textContent?.includes('Dismiss'),
    )
    dismiss?.click()
    root.flush()
    expect(container.querySelector('[role="status"]')).toBeNull()
  })
})
