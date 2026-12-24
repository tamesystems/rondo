// @vitest-environment happy-dom
import { createRoot } from 'remix/component'
import { afterEach, describe, expect, it, vi } from 'vite-plus/test'

import { RondoWebApp } from './App.tsx'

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

async function flushUi(): Promise<void> {
  await Promise.resolve()
  await Promise.resolve()
  await new Promise((resolve) => setTimeout(resolve, 60))
}

function mountAt(href: string): {
  readonly host: HTMLDivElement
  readonly root: ReturnType<typeof createRoot>
} {
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  root.render(<RondoWebApp initialHref={href} />)
  root.flush()
  return { host, root }
}

describe('R8 web pages witness', () => {
  afterEach(() => {
    document.body.innerHTML = ''
  })

  it('renders the home, docs, studio and not-found pages', async () => {
    const home = mountAt('/')
    expect(home.host.textContent).toContain('Understand every JD Edwards Orchestration you own.')
    home.root.dispose()
    document.body.innerHTML = ''

    const docs = mountAt('/docs')
    await flushUi()
    expect(docs.host.textContent).toContain('Start by understanding')
    docs.root.dispose()
    document.body.innerHTML = ''

    const notFound = mountAt('/missing-page')
    expect(notFound.host.textContent).toContain('Page not found')
    expect(notFound.host.textContent).toContain('/missing-page')
    notFound.root.dispose()
    document.body.innerHTML = ''

    // A bare /studio URL opens Orchestrations; the Run sandbox and its sample Stack are one mode away.
    const studio = mountAt('/studio?mode=run')
    await vi.waitFor(
      () => {
        expect(studio.host.textContent).toContain('Sales Order Hold Release')
      },
      { timeout: 15_000 },
    )
    studio.root.dispose()
  }, 25_000)

  it('negative control: an unknown documentation slug shows the missing-page state instead of an article', async () => {
    const { host, root } = mountAt('/docs/definitely-missing')
    await flushUi()
    expect(host.textContent).toContain('Documentation page not found')
    expect(host.textContent).not.toContain('Start by understanding')
    root.dispose()
  })
})
