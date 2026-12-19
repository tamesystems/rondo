// @vitest-environment happy-dom
import { createRoot, type Handle, type RemixNode } from 'remix/component'
import { afterEach, describe, expect, it, vi } from 'vite-plus/test'

import { requestRender } from '@tamesystems/rondo-ui'

import {
  factTexts,
  highlightMatch,
  matchesQuery,
  optionMatches,
  renderFilterStatus,
  renderInspectorFilter,
  renderInspectorSection,
  renderReserveBanner,
  renderRowList,
  summaryText,
  type InspectorOption,
} from './inspector-primitives.tsx'

// happy-dom can't parse `@layer` rules Remix inserts for `css()`, so keep their text to check the styles.
const insertedRules: string[] = []
CSSStyleSheet.prototype.insertRule = (rule: string) => {
  insertedRules.push(rule)
  return 0
}

function rulesFor(el: Element): string {
  const classes = Array.from(el.classList)
  return insertedRules
    .filter((rule) => classes.some((name) => rule.includes(`.${name}`)))
    .join('\n')
}

const mounted: Array<{ root: ReturnType<typeof createRoot>; container: HTMLElement }> = []

function mount(node: RemixNode): { container: HTMLElement; settle: () => Promise<void> } {
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  root.render(node)
  root.flush()
  mounted.push({ root, container })
  return {
    container,
    settle: async () => {
      await new Promise((resolve) => setTimeout(resolve, 0))
      root.flush()
    },
  }
}

afterEach(() => {
  for (const { root, container } of mounted.splice(0)) {
    root.render(null)
    container.remove()
  }
})

function button(container: HTMLElement, name: string): HTMLButtonElement {
  const found = Array.from(container.querySelectorAll('button')).find(
    (el) => el.getAttribute('aria-label') === name || el.textContent?.trim() === name,
  )
  expect(found, `Expected button "${name}"`).toBeDefined()
  return found as HTMLButtonElement
}

function buttonNames(container: HTMLElement): string[] {
  return Array.from(container.querySelectorAll('button')).map(
    (el) => el.getAttribute('aria-label') ?? el.textContent?.trim() ?? '',
  )
}

describe('factTexts and summaryText', () => {
  it('omits zero counts and empty strings and joins the rest with a middle dot', () => {
    const facts = [
      { count: 0, noun: 'input' },
      { count: 6, noun: 'input' },
      '',
      '   ',
      { count: 0, noun: 'mapping' },
      { count: 1, noun: { one: 'file', other: 'files' } },
      'Stateful',
    ]
    expect(factTexts(facts)).toEqual(['6 inputs', '1 file', 'Stateful'])
    expect(summaryText(facts)).toBe('6 inputs · 1 file · Stateful')
    expect(summaryText([{ count: 0, noun: 'input' }, '', { count: 0, noun: 'mapping' }])).toBe('')
    expect(summaryText([{ count: 1200, noun: 'row' }])).toBe('1,200 rows')
  })
})

function SectionHarness(
  handle: Handle<{ summary: readonly (string | { count: number; noun: string })[] }>,
) {
  let expanded = false
  return () =>
    renderInspectorSection({
      id: 'start-inputs',
      title: 'Inputs',
      summary: handle.props.summary,
      expanded,
      onToggle: () => {
        expanded = !expanded
        requestRender(handle)
      },
      body: <p>Inputs body</p>,
    })
}

describe('renderInspectorSection', () => {
  it('is a full-width disclosure with a 1px top divider that hides its body until expanded', async () => {
    const { container, settle } = mount(
      <SectionHarness
        summary={[{ count: 6, noun: 'input' }, { count: 0, noun: 'file' }, 'Stateful']}
      />,
    )
    const toggle = button(container, 'Inputs6 inputs · Stateful')
    const bodyId = toggle.getAttribute('aria-controls') ?? ''
    expect(bodyId).not.toBe('')
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(container.textContent).not.toContain('Inputs body')
    expect(container.querySelector(`#${bodyId}`)?.hasAttribute('hidden')).toBe(true)
    expect(rulesFor(toggle)).toContain('width: 100%')
    const wrapper = toggle.parentElement as HTMLElement
    const wrapperRules = rulesFor(wrapper)
    expect(wrapperRules).toMatch(/border-top: 1px solid/)
    expect(wrapperRules).not.toMatch(/border(-radius)?:|box-shadow|background/)

    toggle.click()
    await settle()
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    const body = container.querySelector(`#${bodyId}`)
    expect(body?.textContent).toBe('Inputs body')
    expect(body?.hasAttribute('hidden')).toBe(false)
  })

  it('leaves the right side empty when every fact is zero or blank', () => {
    const { container } = mount(<SectionHarness summary={[{ count: 0, noun: 'input' }, '']} />)
    const toggle = button(container, 'Inputs')
    expect(toggle.textContent).toBe('Inputs')
    expect(container.textContent).not.toMatch(/\b0\b/)
  })
})

function RowListHarness(
  handle: Handle<{
    readOnly: boolean
    rows: readonly string[]
    onAdd: () => void
    onRemove: (index: number) => void
    onMove?: ((index: number, offset: -1 | 1) => void) | undefined
  }>,
) {
  let expandedIndex: number | undefined
  return () =>
    renderRowList({
      id: 'start-inputs-list',
      rows: handle.props.rows,
      renderSummary: (row) => <span>{row}</span>,
      renderEditor: (row) => <p>{`Editing ${row}`}</p>,
      expandedIndex,
      onExpandedChange: (index) => {
        expandedIndex = index
        requestRender(handle)
      },
      emptyText: 'No inputs yet',
      addLabel: 'Add input',
      onAdd: handle.props.onAdd,
      removeLabel: 'Remove input',
      onRemove: handle.props.onRemove,
      onMove: handle.props.onMove,
      readOnly: handle.props.readOnly,
    })
}

function editorTexts(container: HTMLElement): string[] {
  return Array.from(container.querySelectorAll('p')).map((el) => el.textContent ?? '')
}

describe('renderRowList', () => {
  it('opens one editor at a time directly beneath its row and adds below the list', async () => {
    const onAdd = vi.fn()
    const onRemove = vi.fn()
    const { container, settle } = mount(
      <RowListHarness
        readOnly={false}
        rows={['orderNumber', 'branchPlant']}
        onAdd={onAdd}
        onRemove={onRemove}
      />,
    )
    expect(editorTexts(container)).toEqual([])
    const first = button(container, 'orderNumber')
    const closedEditor = `#${first.getAttribute('aria-controls') ?? 'missing'}`
    expect(container.querySelector(closedEditor)?.hasAttribute('hidden')).toBe(true)
    const second = button(container, 'branchPlant')
    first.click()
    await settle()
    expect(first.getAttribute('aria-expanded')).toBe('true')
    const firstEditor = container.querySelector(
      `#${first.getAttribute('aria-controls') ?? 'missing'}`,
    )
    expect(firstEditor?.textContent).toBe('Editing orderNumber')
    const order = first.compareDocumentPosition(firstEditor as Node)
    expect(order & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(
      second.compareDocumentPosition(firstEditor as Node) & Node.DOCUMENT_POSITION_PRECEDING,
    ).toBeTruthy()

    second.click()
    await settle()
    expect(editorTexts(container)).toEqual(['Editing branchPlant'])
    expect(first.getAttribute('aria-expanded')).toBe('false')
    second.click()
    await settle()
    expect(editorTexts(container)).toEqual([])

    const names = buttonNames(container)
    expect(names.at(-1)).toBe('Add input')
    expect(names.filter((name) => name === 'Remove input')).toHaveLength(2)
    button(container, 'Add input').click()
    expect(onAdd).toHaveBeenCalledOnce()
    container.querySelectorAll<HTMLButtonElement>('button[aria-label="Remove input"]')[1]?.click()
    expect(onRemove).toHaveBeenCalledWith(1)
  })

  it('moves rows up and down, with no move past either end, and omits arrows when order does not matter', () => {
    const onMove = vi.fn()
    const moving = mount(
      <RowListHarness
        readOnly={false}
        rows={['orderNumber', 'branchPlant']}
        onAdd={vi.fn()}
        onRemove={vi.fn()}
        onMove={onMove}
      />,
    ).container
    const ups = moving.querySelectorAll<HTMLButtonElement>('button[aria-label="Move up"]')
    const downs = moving.querySelectorAll<HTMLButtonElement>('button[aria-label="Move down"]')
    expect([ups[0]?.disabled, ups[1]?.disabled]).toEqual([true, false])
    expect([downs[0]?.disabled, downs[1]?.disabled]).toEqual([false, true])
    downs[0]?.click()
    ups[1]?.click()
    expect(onMove.mock.calls).toEqual([
      [0, 1],
      [1, -1],
    ])
    const unordered = mount(
      <RowListHarness readOnly={false} rows={['a', 'b']} onAdd={vi.fn()} onRemove={vi.fn()} />,
    ).container
    expect(buttonNames(unordered)).toEqual(['a', 'Remove input', 'b', 'Remove input', 'Add input'])
  })

  it('keeps rows readable but renders no Add or row actions when read-only', async () => {
    const { container, settle } = mount(
      <RowListHarness readOnly rows={['orderNumber']} onAdd={vi.fn()} onRemove={vi.fn()} />,
    )
    expect(buttonNames(container)).toEqual(['orderNumber'])
    button(container, 'orderNumber').click()
    await settle()
    expect(editorTexts(container)).toEqual(['Editing orderNumber'])
  })

  it('shows the empty text above the Add button', () => {
    const { container } = mount(
      <RowListHarness readOnly={false} rows={[]} onAdd={vi.fn()} onRemove={vi.fn()} />,
    )
    expect(container.textContent).toBe('No inputs yetAdd input')
    expect(buttonNames(container)).toEqual(['Add input'])
  })
})

const fireAndForget: InspectorOption = {
  id: 'step-fire-and-forget',
  section: 'Run behavior',
  label: "Don't wait for it to finish",
  hint: 'The next step starts right away',
  keywords: ['fire and forget'],
  wirePath: 'fireAndForget',
}

describe('inspector filter', () => {
  it('matches label, hint, section, wire key and keywords without regard to case', () => {
    expect(matchesQuery('Branch Plant', 'branch p')).toBe(true)
    expect(matchesQuery('Branch Plant', 'order')).toBe(false)
    expect(matchesQuery('Branch Plant', '  ')).toBe(true)
    for (const query of [
      "DON'T WAIT",
      'right away',
      'run BEHAVIOR',
      'fireandforget',
      'Fire And Forget',
    ]) {
      expect(optionMatches(fireAndForget, query), query).toBe(true)
    }
    expect(optionMatches(fireAndForget, 'schedule')).toBe(false)
  })

  it('wraps every match in a styled mark', () => {
    const plain = mount(<span>{highlightMatch('Order number', '  ')}</span>).container
    expect(plain.innerHTML).toBe('<span>Order number</span>')
    const { container } = mount(
      <span>{highlightMatch('Order number and order type', ' ORDER ')}</span>,
    )
    const marks = Array.from(container.querySelectorAll('mark'))
    expect(marks.map((el) => el.textContent)).toEqual(['Order', 'order'])
    expect(container.textContent).toBe('Order number and order type')
    expect(rulesFor(marks[0] as Element)).toMatch(/background: var\(--e1-brandTintStrong/)
  })

  it('renders a labelled search field that Escape clears', () => {
    const idle = vi.fn()
    const empty = mount(renderInspectorFilter({ query: '', onQueryChange: idle })).container
    empty.querySelector('input')?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    expect(idle).not.toHaveBeenCalled()
    const onQueryChange = vi.fn()
    const { container } = mount(renderInspectorFilter({ query: 'order', onQueryChange }))
    const input = container.querySelector('input') as HTMLInputElement
    expect(input.type).toBe('search')
    expect(input.getAttribute('aria-label')).toBe('Find an option')
    expect(input.placeholder).toBe('Find an option')
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    expect(onQueryChange).not.toHaveBeenCalled()
    const escape = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
    input.dispatchEvent(escape)
    expect(onQueryChange).toHaveBeenCalledWith('')
    expect(escape.defaultPrevented).toBe(true)
    input.value = 'order type'
    input.dispatchEvent(new Event('input', { bubbles: true }))
    expect(onQueryChange).toHaveBeenLastCalledWith('order type')
  })

  it('announces the match count, or no matches with a Clear filter button', () => {
    const onClear = vi.fn()
    const some = mount(renderFilterStatus({ query: 'order', matchCount: 4, onClear }))
    const region = some.container.querySelector('[aria-live="polite"]')
    expect(region?.textContent).toBe('4 matches')
    expect(
      mount(renderFilterStatus({ query: 'o', matchCount: 1, onClear })).container.textContent,
    ).toBe('1 match')
    const blank = mount(renderFilterStatus({ query: '  ', matchCount: 3, onClear }))
    expect(blank.container.querySelector('[aria-live="polite"]')?.textContent).toBe('')

    const none = mount(renderFilterStatus({ query: ' zzz ', matchCount: 0, onClear }))
    expect(none.container.querySelector('[aria-live="polite"]')?.textContent).toBe(
      'No options match “zzz”Clear filter',
    )
    button(none.container, 'Clear filter').click()
    expect(onClear).toHaveBeenCalledOnce()
  })
})

describe('renderReserveBanner', () => {
  it('shows one info banner whose headline and Reserve action follow reserve permission', () => {
    const onReserve = vi.fn()
    const allowed = mount(
      renderReserveBanner({ editable: false, canReserve: true, onReserve }),
    ).container
    expect(allowed.querySelectorAll('[role="status"]')).toHaveLength(1)
    expect(allowed.textContent).toBe('Reserve this orchestration to make changesReserve')
    button(allowed, 'Reserve').click()
    expect(onReserve).toHaveBeenCalledOnce()

    const unknown = mount(
      renderReserveBanner({ editable: false, canReserve: undefined, onReserve }),
    ).container
    expect(unknown.textContent).toBe('Reserve this orchestration to make changes')
    expect(buttonNames(unknown)).toEqual([])

    const denied = mount(
      renderReserveBanner({ editable: false, canReserve: false, onReserve }),
    ).container
    expect(denied.textContent).toBe('You can view this orchestration but not change it')
    expect(buttonNames(denied)).toEqual([])

    expect(
      mount(renderReserveBanner({ editable: true, canReserve: true, onReserve })).container
        .innerHTML,
    ).toBe('')
  })
})
