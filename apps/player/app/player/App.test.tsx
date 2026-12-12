// @vitest-environment happy-dom
import { createRoot } from 'remix/component'
import { afterEach, describe, expect, it } from 'vite-plus/test'

import { StackPlayerApp } from './App.tsx'
import { createOfflinePlayerHost } from './dev-mock.ts'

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

afterEach(() => {
  document.body.innerHTML = ''
})

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve()
  await Promise.resolve()
  await new Promise((resolve) => setTimeout(resolve, 0))
}

describe('StackPlayerApp (Mode A)', () => {
  it('loads authorized Stacks from JDE and opens a Stack live', async () => {
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    root.render(<StackPlayerApp enterpriseOne={createOfflinePlayerHost('JDOE')} />)
    root.flush()
    await flushMicrotasks()
    root.flush()

    expect(container.textContent).toContain('Sales Order Hold Release')
    expect(container.textContent).toContain('Address Book Name Update')

    const openButtons = [...container.querySelectorAll<HTMLButtonElement>('button')].filter(
      (b) => b.textContent?.trim() === 'Open Stack',
    )
    openButtons[1]!.click()
    await flushMicrotasks()
    root.flush()
    await flushMicrotasks()
    root.flush()

    expect(container.textContent).toContain('240118')
    expect(container.textContent).toContain('All Stacks')
    root.dispose()
  })

  it('deep-links straight into a specific Stack when initialStackId is given', async () => {
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    root.render(
      <StackPlayerApp
        enterpriseOne={createOfflinePlayerHost('JDOE')}
        initialStackId="address-book-quick-update"
      />,
    )
    root.flush()
    await flushMicrotasks()
    root.flush()
    await flushMicrotasks()
    root.flush()

    expect(container.textContent).toContain('Address Book details')
    expect(container.textContent).not.toContain('Remix in Studio')
    root.dispose()
  })

  it('shows Remix in Studio only for users with Classic Page UDO Create/Publish authority', async () => {
    const container = document.createElement('div')
    document.body.append(container)
    const base = createOfflinePlayerHost('AUTHOR1')
    const authorE1 = {
      ...base,
      user: {
        ...base.user,
        udoAuthority: { canCreate: true, canPublish: false, canReserve: true },
      },
    }
    const root = createRoot(container)
    root.render(
      <StackPlayerApp enterpriseOne={authorE1} initialStackId="address-book-quick-update" />,
    )
    root.flush()
    await flushMicrotasks()
    root.flush()
    await flushMicrotasks()
    root.flush()

    expect(container.textContent).toContain('Remix in Studio')
    root.dispose()
  })
})
