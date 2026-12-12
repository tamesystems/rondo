// @vitest-environment happy-dom
import { createRoot } from 'remix/component'
import { afterEach, describe, expect, it, vi } from 'vite-plus/test'

import type { EnterpriseOne } from '@tamesystems/rondo-host'
import type { StackSpec } from '@tamesystems/rondo-stacks'

import { PromotionWizardModal } from './PromotionWizardModal.tsx'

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

function clickButton(container: HTMLElement, textIncludes: string): void {
  const btn = [...container.querySelectorAll('button')].find((el) =>
    el.textContent?.includes(textIncludes),
  )
  if (!btn) {
    throw new Error(`Button containing "${textIncludes}" not found`)
  }
  btn.click()
}

describe('Phase 15 — PromotionWizardModal (DV → PY → PD)', () => {
  const containers: HTMLElement[] = []

  afterEach(() => {
    for (const el of containers.splice(0)) {
      el.remove()
    }
  })

  it('blocks unsigned Production promotions, signs with HMAC-SHA256, publishes to Mode A, and exports Git JSON', async () => {
    const container = document.createElement('div')
    document.body.appendChild(container)
    containers.push(container)

    const invoke = vi.fn(async () => ({ jde__status: 'SUCCESS' }))
    const e1: EnterpriseOne = {
      user: { userId: 'CNC_ADMIN', environment: 'JPD920' },
      client: { invoke },
    }
    const spec: StackSpec = {
      version: 1,
      meta: { id: 'wh-promo', title: 'Warehouse Transfer' },
      initialCard: 'main',
      initialState: {},
      orchestrations: {},
      cards: [{ id: 'main', title: 'Main', blocks: [] }],
    }

    const root = createRoot(container)
    root.render(<PromotionWizardModal enterpriseOne={e1} onClose={() => undefined} spec={spec} />)
    root.flush()

    // Switch target to Production (PD)
    clickButton(container, 'PD (JPD920)')
    root.flush()

    // Evaluate without signing secret -> blocked
    clickButton(container, 'Evaluate Plan')
    await vi.waitFor(() => {
      root.flush()
      expect(container.textContent).toContain('Blocked')
      expect(container.textContent).toContain('cryptographic signing secret')
    })

    // Supply signing secret and Promote to PD
    const secretInput = container.querySelector('#promo-signing-secret') as HTMLInputElement
    secretInput.value = 'pd-team-secret'
    secretInput.dispatchEvent(new Event('input', { bubbles: true }))
    root.flush()

    clickButton(container, 'Promote to PD')
    await vi.waitFor(() => {
      root.flush()
      expect(container.textContent).toContain('Ready to promote')
      expect(container.textContent).toContain('Promoted Warehouse Transfer v1.0.0')
    })
    expect(invoke).toHaveBeenCalled()

    // Copy canonical Git JSON bundle
    clickButton(container, 'Copy Git JSON')
    root.flush()
    expect(container.textContent).toContain('Canonical Git stack.json copied')
  })
})
