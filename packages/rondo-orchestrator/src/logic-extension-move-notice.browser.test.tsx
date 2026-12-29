import { createRoot } from 'remix/component'
import { afterEach, describe, expect, it, vi } from 'vite-plus/test'

import {
  createOfflineStudioClient,
  parseComponentDocument,
  type LogicExtensionDoc,
} from './core.ts'
import { LogicExtensionEditor } from './LogicExtensionEditor.tsx'

const roots: ReturnType<typeof createRoot>[] = []

afterEach(() => {
  for (const root of roots.splice(0)) {
    root.dispose()
  }
  document.body.innerHTML = ''
  document.body.style.margin = ''
  vi.restoreAllMocks()
})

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

function flushMicrotasks(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 100))
}

function nextFrames(count = 3): Promise<void> {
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

function centerOf(el: HTMLElement): { x: number; y: number } {
  const rect = el.getBoundingClientRect()
  return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }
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
    document.body.style.margin = '0'
    const container = document.createElement('div')
    Object.assign(container.style, { width: '760px', height: '640px' })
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
    await nextFrames(3)

    const card = container.querySelector<HTMLElement>('[data-drag-id="line_1"]')
    expect(card).not.toBeNull()
    const grip = card?.querySelector<HTMLElement>('span[title^="Drag to reorder"]')
    expect(grip).not.toBeNull()
    const thenLane = container.querySelector<HTMLElement>('[data-lex-lane^="then:"]')
    expect(thenLane).not.toBeNull()

    const start = centerOf(grip!)
    const dest = centerOf(thenLane!)
    grip!.dispatchEvent(pointerEvent('pointerdown', start.x, start.y))
    window.dispatchEvent(pointerEvent('pointermove', dest.x, dest.y))
    window.dispatchEvent(pointerEvent('pointerup', dest.x, dest.y))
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
