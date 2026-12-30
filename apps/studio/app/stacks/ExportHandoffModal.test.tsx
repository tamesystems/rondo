// @vitest-environment happy-dom
import { createRoot } from 'remix/component'
import { expect, it, vi } from 'vite-plus/test'

import { HELD_ORDERS_STACK } from '@tamesystems/rondo-stacks'

import { ExportHandoffModal } from './ExportHandoffModal.tsx'

it('keeps the ejection guarantee notice visible on every export target and in its CLI handoff', () => {
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  try {
    root.render(
      <ExportHandoffModal
        spec={{
          ...HELD_ORDERS_STACK,
          meta: { ...HELD_ORDERS_STACK.meta, targets: ['e1', 'android', 'ignition'] },
        }}
        onRedownloadZip={vi.fn()}
        onDownloadJson={vi.fn()}
        onClose={vi.fn()}
      />,
    )
    root.flush()
    for (const tab of container.querySelectorAll<HTMLButtonElement>('button[role="tab"]')) {
      tab.click()
      root.flush()
      expect(tab.getAttribute('aria-selected')).toBe('true')
      expect(container.textContent).toContain('Ejecting a stack leaves Rondo’s guarantee boundary')
      const handoff = [...container.querySelectorAll('button')].find((button) =>
        button.textContent?.includes('Developer handoff (CLI)'),
      )
      expect(handoff).toBeDefined()
      handoff?.click()
      root.flush()
      expect(container.textContent).toContain(
        tab.textContent === 'Classic Page' ? 'stack:bake' : 'stack:eject',
      )
      expect(container.textContent).toContain('Ejecting a stack leaves Rondo’s guarantee boundary')
      const closeHandoff = [...container.querySelectorAll('button')].find((button) =>
        /Hide (developer handoff|CLI commands)/.test(button.textContent ?? ''),
      )
      closeHandoff?.click()
      root.flush()
    }
    expect(container.querySelectorAll('button[role="tab"]')).toHaveLength(3)
  } finally {
    root.dispose()
    container.remove()
  }
})
