// @vitest-environment happy-dom
import { createRoot } from 'remix/component'
import { afterEach, beforeEach, describe, expect, it } from 'vite-plus/test'

import { ADDRESS_BOOK_STACK } from '@tamesystems/rondo-stacks'

import { installFakeIndexedDb } from './__tests__/testing.ts'
import { StacksWorkbenchApp } from './App.tsx'
import { createOfflineEnterpriseOne } from './dev-mock.ts'

const insertRuleDesc = Object.getOwnPropertyDescriptor(CSSStyleSheet.prototype, 'insertRule')
const originalInsertRule = insertRuleDesc?.value as
  | ((this: CSSStyleSheet, rule: string, index?: number) => number)
  | undefined
Object.defineProperty(CSSStyleSheet.prototype, 'insertRule', {
  configurable: true,
  writable: true,
  value(this: CSSStyleSheet, rule: string, index?: number) {
    try {
      return originalInsertRule ? originalInsertRule.call(this, rule, index) : 0
    } catch {
      return 0
    }
  },
})

let restoreIndexedDb: (() => void) | undefined

function setBakedGlobal(value: unknown): void {
  if (value === undefined) {
    delete (globalThis as Record<string, unknown>)['__E1_BAKED_STACK__']
  } else {
    ;(globalThis as Record<string, unknown>)['__E1_BAKED_STACK__'] = value
  }
}

function appendBakedMeta(content = '1'): HTMLMetaElement {
  const meta = document.createElement('meta')
  meta.setAttribute('name', 'rondo-baked')
  meta.setAttribute('content', content)
  document.head.append(meta)
  return meta
}

function appendBakedStackScript(src = './stack.js'): void {
  const tpl = document.createElement('template')
  tpl.innerHTML = `<script src="${src}"></script>`
  const script = tpl.content.firstElementChild!
  document.head.append(script)
}

function expectNoStudioSurfaces(container: HTMLElement): void {
  expect(container.textContent).not.toContain('Rondo Studio')
  expect(container.textContent).not.toContain('Connect to JD Edwards AIS')
  expect(container.textContent).not.toContain('Open Offline Sandbox')
  expect(container.textContent).not.toContain('Export / Deploy')
  const tabLabels = [...container.querySelectorAll('[role="tab"]')].map((el) =>
    el.textContent?.trim(),
  )
  expect(tabLabels).not.toContain('Design')
  expect(tabLabels).not.toContain('JSON')
  expect(tabLabels).not.toContain('Orchestrations')
}

beforeEach(() => {
  restoreIndexedDb = installFakeIndexedDb()
  setBakedGlobal(undefined)
  document.head.innerHTML = ''
  document.body.innerHTML = ''
  localStorage.clear()
})

afterEach(() => {
  restoreIndexedDb?.()
  restoreIndexedDb = undefined
  setBakedGlobal(undefined)
  document.head.innerHTML = ''
  document.body.innerHTML = ''
  localStorage.clear()
})

describe('Baked Classic Page boot fail-closed behavior', () => {
  it('renders the baked Stack page when baked meta intent and a valid global spec are present', () => {
    appendBakedMeta('1')
    setBakedGlobal(ADDRESS_BOOK_STACK)
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    root.render(<StacksWorkbenchApp enterpriseOne={createOfflineEnterpriseOne('BAUSER')} />)
    root.flush()

    expect(container.textContent).toContain('Address Book Name Update')
    expectNoStudioSurfaces(container)
    root.dispose()
  })

  it('renders the baked Stack page when ./stack.js script intent and a valid global spec are present', () => {
    appendBakedStackScript('./stack.js')
    setBakedGlobal(ADDRESS_BOOK_STACK)
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    root.render(<StacksWorkbenchApp enterpriseOne={createOfflineEnterpriseOne('BAUSER')} />)
    root.flush()

    expect(container.textContent).toContain('Address Book Name Update')
    expectNoStudioSurfaces(container)
    root.dispose()
  })

  it('fails closed with a dedicated StateScreen when baked meta intent is present and global spec is missing', () => {
    appendBakedMeta('1')
    setBakedGlobal(undefined)
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    root.render(<StacksWorkbenchApp enterpriseOne={createOfflineEnterpriseOne('BAUSER')} />)
    root.flush()

    const alert = container.querySelector('[role="alert"]')
    expect(alert).not.toBeNull()
    expect(alert?.textContent).toContain('Classic Page stack package is missing')
    expect(alert?.textContent).toContain('./stack.js')
    expect(alert?.textContent).toContain('Reload')
    expectNoStudioSurfaces(container)
    root.dispose()
  })

  it('fails closed with zero fallback to standalone Connect to AIS or Offline Sandbox when disconnected', () => {
    appendBakedMeta('1')
    setBakedGlobal(undefined)
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    root.render(<StacksWorkbenchApp />)
    root.flush()

    const alert = container.querySelector('[role="alert"]')
    expect(alert).not.toBeNull()
    expect(alert?.textContent).toContain('Classic Page stack package is missing')
    expectNoStudioSurfaces(container)
    root.dispose()
  })

  it('fails closed with zero fallback to Studio or offline sandbox when ./stack.js is present and global spec is missing', () => {
    appendBakedStackScript('./stack.js')
    setBakedGlobal(undefined)
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    root.render(<StacksWorkbenchApp defaultOfflineSandbox />)
    root.flush()

    const alert = container.querySelector('[role="alert"]')
    expect(alert).not.toBeNull()
    expect(alert?.textContent).toContain('Classic Page stack package is missing')
    expectNoStudioSurfaces(container)
    root.dispose()
  })

  it('fails closed with single-line validation details when baked global spec fails parseStackSpec with baked meta tag', () => {
    appendBakedMeta('1')
    setBakedGlobal({ version: 2, cards: [] })
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    root.render(<StacksWorkbenchApp enterpriseOne={createOfflineEnterpriseOne('BAUSER')} />)
    root.flush()

    const alert = container.querySelector('[role="alert"]')
    expect(alert).not.toBeNull()
    expect(alert?.textContent).toContain('Classic Page stack configuration is invalid')
    const detailsText = alert?.querySelector('details p')?.textContent ?? ''
    expect(detailsText).toContain('Stack specification version must be 1.')
    expect(detailsText).toContain('cards must be a non-empty array.')
    expect(detailsText).not.toContain('\n')
    expectNoStudioSurfaces(container)
    root.dispose()
  })

  it('fails closed with single-line validation details when baked global spec fails parseStackSpec without baked meta tag', () => {
    setBakedGlobal({ version: 2, cards: [] })
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    root.render(<StacksWorkbenchApp defaultOfflineSandbox />)
    root.flush()

    const alert = container.querySelector('[role="alert"]')
    expect(alert).not.toBeNull()
    expect(alert?.textContent).toContain('Classic Page stack configuration is invalid')
    const detailsText = alert?.querySelector('details p')?.textContent ?? ''
    expect(detailsText).toContain('Stack specification version must be 1.')
    expect(detailsText).not.toContain('\n')
    expectNoStudioSurfaces(container)
    root.dispose()
  })

  it('fails closed when baked global spec is a non-object value like null', () => {
    setBakedGlobal(null)
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    root.render(<StacksWorkbenchApp enterpriseOne={createOfflineEnterpriseOne('BAUSER')} />)
    root.flush()

    const alert = container.querySelector('[role="alert"]')
    expect(alert).not.toBeNull()
    expect(alert?.textContent).toContain('Classic Page stack configuration is invalid')
    const detailsText = alert?.querySelector('details p')?.textContent ?? ''
    expect(detailsText).toContain('Stack specification must be a JSON object.')
    expect(detailsText).not.toContain('\n')
    expectNoStudioSurfaces(container)
    root.dispose()
  })

  it('boots into Rondo Studio normally on an unbaked page even with inert or disabled markup', () => {
    appendBakedMeta('0')
    const inertScript = document.createElement('script')
    inertScript.setAttribute('type', 'application/json')
    inertScript.setAttribute('src', './stack.js')
    document.head.append(inertScript)
    setBakedGlobal(undefined)
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    root.render(<StacksWorkbenchApp enterpriseOne={createOfflineEnterpriseOne('BAUSER')} />)
    root.flush()

    expect(container.textContent).toContain('Rondo Studio')
    const tabLabels = [...container.querySelectorAll('[role="tab"]')].map((el) =>
      el.textContent?.trim(),
    )
    expect(tabLabels).toContain('Design')
    expect(tabLabels).toContain('JSON')
    expect(tabLabels).toContain('Orchestrations')
    root.dispose()
  })

  it('boots into Rondo Studio normally on an unbaked page with no meta tag, no stack.js script, and no global spec', () => {
    setBakedGlobal(undefined)
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    root.render(<StacksWorkbenchApp enterpriseOne={createOfflineEnterpriseOne('BAUSER')} />)
    root.flush()

    expect(container.textContent).toContain('Rondo Studio')
    const tabLabels = [...container.querySelectorAll('[role="tab"]')].map((el) =>
      el.textContent?.trim(),
    )
    expect(tabLabels).toContain('Design')
    expect(tabLabels).toContain('JSON')
    expect(tabLabels).toContain('Orchestrations')
    root.dispose()
  })
})
