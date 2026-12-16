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

function noticeLaneRect(lane: string): DOMRect | undefined {
  if (lane.startsWith('then:')) {
    return makeRect(11, 116, 85, 60)
  }
  if (lane.startsWith('else:')) {
    return makeRect(104, 116, 85, 60)
  }
  return undefined
}

function noticeStructureRect(el: HTMLElement): DOMRect | undefined {
  const lane = noticeLaneRect(el.getAttribute('data-lex-lane') ?? '')
  if (lane !== undefined) {
    return lane
  }
  if (el.hasAttribute('data-lex-nested')) {
    return makeRect(11, 112, 178, 64)
  }
  if (el.hasAttribute('data-lex-empty')) {
    const parentLane =
      el.closest<HTMLElement>('[data-lex-lane]')?.getAttribute('data-lex-lane') ?? ''
    return makeRect(parentLane.startsWith('else:') ? 113 : 20, 151, 67, 16)
  }
  if (el.getAttribute('data-lex-list') === 'root') {
    return makeRect(0, 0, 600, 185)
  }
  if (el.matches('[data-lex-host]')) {
    return makeRect(0, 0, 600, 185)
  }
  return undefined
}

function noticeCardRect(el: HTMLElement): DOMRect | undefined {
  if (el.getAttribute('data-drag-id') === 'line_1') {
    return makeRect(0, 0, 200, 60)
  }
  if (el.getAttribute('data-drag-id') === 'line_3') {
    return makeRect(0, 65, 200, 120)
  }
  return undefined
}

function noticeRectFor(el: HTMLElement): DOMRect {
  return noticeCardRect(el) ?? noticeStructureRect(el) ?? makeRect(0, 0, 0, 0)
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
        captureEditTicket={() => ({
          sessionId: 1,
          docLoadId: 1,
          family: 'logic_extension',
          omwObjectName: 'LEX_MalformedMove',
          revision: 0,
          baseFingerprint: 'fp',
        })}
        isEditTicketCurrent={() => true}
        commitEdit={(next) => {
          onChange(next)
          return 'applied'
        }}
      />,
    )
    root.flush()

    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: HTMLElement,
    ) {
      return noticeRectFor(this)
    })

    const card = container.querySelector<HTMLElement>('[data-drag-id="line_1"]')
    expect(card).not.toBeNull()
    const grip = card?.querySelector<HTMLElement>('span[title^="Drag to reorder"]')
    expect(grip).not.toBeNull()
    grip?.dispatchEvent(pointerEvent('pointerdown', 50, 30))
    window.dispatchEvent(pointerEvent('pointermove', 70, 116))
    window.dispatchEvent(pointerEvent('pointerup', 70, 116))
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
