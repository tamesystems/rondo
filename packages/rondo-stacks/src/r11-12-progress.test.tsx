// @vitest-environment happy-dom
import { createRoot } from 'remix/component'
import { describe, expect, it, vi } from 'vite-plus/test'

import { compileStackIR, LEAF_DEFS, parseStackSpec, validateStackBlock } from './core.ts'
import { renderStackBlock } from './StackBlocks.tsx'

const block = {
  kind: 'progress',
  id: 'pick',
  label: 'Picking',
  value: { $state: 'picked' },
  max: { $state: 'total' },
  unit: { $template: '{{unit}} picked' },
} as const

const tabs = {
  kind: 'tabs',
  id: 'tabs',
  tabs: [{ key: 'pick', label: 'Pick', blocks: [block] }],
} as const

function project(state: Record<string, unknown>) {
  return LEAF_DEFS.progress.project(block, { state, user: { userId: 'OP' } })
}

describe('R11.12 progress', () => {
  it('shows current counts and clamps only the percentage', () => {
    expect(project({ picked: '12', total: 40, unit: 'lines' })).toEqual({
      status: 'ready',
      view: { label: 'Picking', value: 12, max: 40, percent: 30, summary: '12 of 40 lines picked' },
    })
    for (const [value, percent] of [
      [-1, 0],
      [0, 0],
      [42, 100],
    ] as const) {
      expect(project({ picked: value, total: 40, unit: 'lines' })).toMatchObject({
        status: 'ready',
        view: { value, percent, summary: `${value} of 40 lines picked` },
      })
    }
  })

  it('never substitutes zero or a stale count for an unreadable value or invalid maximum', () => {
    expect(project({ picked: 12, total: 40 }).status).toBe('ready')
    for (const invalid of [undefined, null, ' ', false, '12abc', NaN, Infinity, -Infinity]) {
      expect(project({ picked: invalid, total: 40 }).status).toBe('unavailable')
      expect(project({ picked: 12, total: invalid }).status).toBe('unavailable')
    }
    for (const total of [0, -1, '0']) {
      expect(project({ picked: 12, total }).status).toBe('unavailable')
    }
  })

  it('accepts a unitless count and rejects malformed declarations', () => {
    const starter = LEAF_DEFS.progress.starter('p')
    expect(validateStackBlock(starter)).toEqual([])
    expect(
      LEAF_DEFS.progress.project(
        { ...block, unit: undefined },
        {
          state: { picked: 0, total: 1 },
          user: { userId: 'OP' },
        },
      ),
    ).toMatchObject({ status: 'ready', view: { summary: '0 of 1' } })
    for (const key of ['label', 'value', 'max']) {
      expect(validateStackBlock({ ...block, [key]: undefined }).join(' ')).toContain(key)
    }
    expect(validateStackBlock({ ...block, unit: 23 }).join(' ')).toContain('unit')
  })

  it('removes stale progress inside a tab and recovers without dispatching effects', () => {
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    const effect = vi.fn()
    const render = (picked: unknown) => {
      const node = renderStackBlock(
        tabs,
        { state: { picked, total: 40, unit: 'lines' }, user: { userId: 'OP' } },
        { cardId: 'main', busy: false, onSetState: effect, onRunActions: effect },
      )
      root.render(<div>{node}</div>)
      root.flush()
    }
    try {
      render(12)
      expect(container.querySelector('[role="tabpanel"]')?.textContent).toContain(
        '12 of 40 lines picked',
      )
      expect(container.querySelector('progress')?.getAttribute('aria-valuetext')).toBe(
        '12 of 40 lines picked',
      )
      render(undefined)
      expect(container.textContent).toContain('Progress unavailable')
      expect(container.textContent).not.toContain('12 of 40')
      expect(container.querySelector('progress')).toBeNull()
      render(21)
      expect(container.textContent).toContain('21 of 40 lines picked')
      expect(container.textContent).not.toContain('Progress unavailable')
      expect(effect).not.toHaveBeenCalled()
    } finally {
      root.dispose()
      container.remove()
    }
  })

  it('tracks expression reads inside tabs without writing state or calling services', () => {
    const result = parseStackSpec({
      version: 1,
      meta: { id: 'pick', title: 'Pick' },
      initialCard: 'main',
      initialState: {},
      orchestrations: {},
      cards: [{ id: 'main', title: 'Main', blocks: [tabs] }],
    })
    expect(result.ok).toBe(true)
    if (!result.ok) {
      throw new Error(result.errors.join(' '))
    }
    const ir = compileStackIR(result.spec)
    expect(
      ir.stateRefs
        .toSorted((a, b) => a.path.localeCompare(b.path))
        .map((ref) => [ref.kind, ref.path]),
    ).toEqual([
      ['read', 'picked'],
      ['read', 'total'],
      ['read', 'unit'],
    ])
    expect(ir.orchestrationCalls).toEqual([])
    expect(ir.tagRefs).toEqual([])
  })
})
