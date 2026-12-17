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

describe('RondoWebApp', () => {
  afterEach(() => {
    document.body.innerHTML = ''
  })

  it('renders the marketing homepage and navigates into docs', async () => {
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    root.render(<RondoWebApp initialHref="/" />)
    root.flush()

    expect(host.textContent).toContain('Understand every JD Edwards Orchestration you own.')
    expect(host.textContent).toContain('Open the sample Orchestration')
    expect(host.textContent).not.toContain('XState')

    const docsLink = [...host.querySelectorAll('a')].find(
      (el) => el.getAttribute('href') === '/docs',
    )
    expect(docsLink).toBeDefined()
    docsLink!.click()
    await flushUi()

    expect(host.textContent).toContain('Start here')
    expect(host.textContent).toContain('README.md')
    root.dispose()
  })

  it('gives every homepage product picture a text alternative and keeps the prose short', () => {
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    root.render(<RondoWebApp initialHref="/" />)
    root.flush()

    const pictures = [...host.querySelectorAll('[role="img"][aria-label]')].filter(
      (el) => el.tagName !== 'svg',
    )
    expect(pictures).toHaveLength(6)
    for (const picture of pictures) {
      expect(picture.getAttribute('aria-label')).not.toBe('')
      expect(picture.querySelector('a, button, input')).toBeNull()
    }

    const prose = [...host.querySelectorAll('section')].map((section) => {
      const copy = section.cloneNode(true) as HTMLElement
      for (const picture of copy.querySelectorAll('[role="img"]')) {
        picture.remove()
      }
      return [...copy.querySelectorAll('h1, h2, h3, li, figcaption, button')]
        .map((el) => el.textContent)
        .join(' ')
    })
    expect(prose.join(' ').trim().split(/\s+/).length).toBeLessThanOrEqual(150)
    root.dispose()
  })

  it('renders Mermaid code blocks as Pele SVGs in documentation pages', async () => {
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    root.render(<RondoWebApp initialHref="/docs/tao-of-jde" />)
    root.flush()

    await vi.waitFor(
      () => {
        const svgs = host.querySelectorAll('[data-mermaid-diagram="true"] svg')
        expect(svgs.length).toBeGreaterThan(0)
      },
      { timeout: 5_000 },
    )
    root.dispose()
  })

  it('boots /studio directly into the offline EnterpriseOne sandbox', async () => {
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    root.render(<RondoWebApp initialHref="/studio" />)
    root.flush()
    await flushUi()

    // Studio loads lazily and boots directly into the offline sandbox without the standalone gate.
    await vi.waitFor(
      () => {
        expect(host.textContent).toContain('Sales Order Hold Release')
      },
      { timeout: 15_000 },
    )
    expect(host.textContent).not.toContain('Rondo Studio (Standalone)')

    // Switching to Orchestrations in the workbench tab bar works cleanly, and clicking Studio in
    // the top header returns to Run mode.
    const orchTab = [...host.querySelectorAll<HTMLButtonElement>('button[role="tab"]')].find((el) =>
      el.textContent?.includes('Orchestrations'),
    )
    expect(orchTab).toBeDefined()
    orchTab!.click()
    await flushUi()

    await vi.waitFor(
      () => {
        const selected = [...host.querySelectorAll('button[role="tab"]')].find(
          (el) =>
            el.textContent?.includes('Orchestrations') &&
            el.getAttribute('aria-selected') === 'true',
        )
        expect(selected).toBeDefined()
      },
      { timeout: 5_000 },
    )

    const studioLink = [...host.querySelectorAll('a')].find(
      (el) => el.getAttribute('href') === '/studio',
    )
    expect(studioLink).toBeDefined()
    studioLink!.click()
    await flushUi()

    await vi.waitFor(
      () => {
        const runTab = [...host.querySelectorAll('button[role="tab"]')].find(
          (el) => el.textContent?.trim() === 'Run' && el.getAttribute('aria-selected') === 'true',
        )
        expect(runTab).toBeDefined()
      },
      { timeout: 5_000 },
    )
    root.dispose()
  }, 25_000)
})
