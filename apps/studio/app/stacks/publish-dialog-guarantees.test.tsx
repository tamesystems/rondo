// @vitest-environment happy-dom
import { createRoot } from 'remix/component'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test'

import type { EnterpriseOne } from '@tamesystems/rondo-host'
import { createFakeOrchestrationClient } from '@tamesystems/rondo-host/testing'
import * as rondoStacks from '@tamesystems/rondo-stacks'
import {
  DEFAULT_STACK_CATALOG_CONFIG,
  generateEd25519SigningKeyPair,
  verifySignedStackEnvelope,
  type StackSpec,
} from '@tamesystems/rondo-stacks'
import { OutcomeUnknownError } from '@tamesystems/rondo-host'

import { PromotionWizardModal, type TargetAisConnection } from './PromotionWizardModal.tsx'
import { PublishPlayerModal } from './PublishPlayerModal.tsx'
import { installFakeIndexedDb } from './__tests__/testing.ts'

// Keep the rules applied to rendered elements since happy-dom can't parse Remix's @layer.
const rules = new Map<string, string>()
function stylesFor(element: Element): string {
  return [...element.classList].map((name) => rules.get(name)).join('\n')
}

// oxlint-disable-next-line typescript/unbound-method -- re-bound below with .call(this)
const insertRule = CSSStyleSheet.prototype.insertRule
CSSStyleSheet.prototype.insertRule = function (this: CSSStyleSheet, rule: string, index?: number) {
  const name = rule.match(/\{\s*\.([\w-]+)\s*\{/)?.[1]
  if (name) {
    rules.set(name, rule)
  }
  try {
    return insertRule.call(this, rule, index)
  } catch {
    return 0
  }
}

let restoreIndexedDb: (() => void) | undefined
beforeEach(() => {
  restoreIndexedDb = installFakeIndexedDb()
  localStorage.clear()
})
afterEach(() => {
  restoreIndexedDb?.()
  restoreIndexedDb = undefined
  vi.restoreAllMocks()
  localStorage.clear()
  document.body.innerHTML = ''
})

const SPEC: StackSpec = {
  version: 1,
  meta: { id: 'dialog-stack', title: 'Dialog Stack' },
  initialCard: 'main',
  initialState: {},
  orchestrations: {},
  cards: [{ id: 'main', title: 'Main', blocks: [] }],
}

function readInputs(call: { readonly payload?: unknown }): Record<string, string> {
  const payload = call.payload as
    | { readonly inputs?: readonly { readonly name: string; readonly value: string }[] }
    | undefined
  const inputs = payload?.inputs ?? []
  return Object.fromEntries(inputs.map((entry) => [entry.name, entry.value]))
}

function fakeStackListReply(
  rows: ReadonlyMap<string, { readonly version: string; readonly mediaObjectKey: string }>,
) {
  return {
    ServiceRequest1: {
      [DEFAULT_STACK_CATALOG_CONFIG.stackListForm]: {
        data: {
          gridData: {
            rowset: [...rows.entries()].map(([id, row]) => ({
              F55STACKS_KY: id,
              F55STACKS_OBNM: row.mediaObjectKey,
              F55STACKS_VER: row.version,
              F55STACKS_STAT: 'PUBLISHED',
            })),
          },
        },
      },
    },
  }
}

function createBackend() {
  const media = new Map<string, string>()
  const rows = new Map<string, { version: string; mediaObjectKey: string }>()
  const recordRow = (stackId: string, version: string) =>
    rows.set(stackId, { version, mediaObjectKey: `${stackId}_v${version}` })
  const applyPublish = (inputs: Record<string, string>) => {
    const stackId = inputs['STACK_ID'] ?? ''
    const version = inputs['VERSION'] ?? ''
    const json = inputs['SPEC_JSON'] ?? ''
    media.set(`${stackId}_v${version}`, json)
    media.set(stackId, json)
    recordRow(stackId, version)
    return { jde__status: 'SUCCESS' }
  }
  const { client, calls } = createFakeOrchestrationClient((call) => {
    const inputs = readInputs(call)
    if (call.orchestration === DEFAULT_STACK_CATALOG_CONFIG.publishOrchestration) {
      return applyPublish(inputs)
    }
    if (call.orchestration === DEFAULT_STACK_CATALOG_CONFIG.stackSpecOrchestration) {
      return { text: media.get(inputs['NAME'] ?? '') ?? '' }
    }
    if (call.orchestration === DEFAULT_STACK_CATALOG_CONFIG.rollbackOrchestration) {
      const stackId = inputs['STACK_ID'] ?? ''
      const targetVersion = inputs['TARGET_VERSION'] ?? ''
      const target = media.get(`${stackId}_v${targetVersion}`)
      if (target !== undefined) {
        media.set(stackId, target)
        recordRow(stackId, targetVersion)
      }
      return { jde__status: 'SUCCESS' }
    }
    return call.orchestration === DEFAULT_STACK_CATALOG_CONFIG.stackListOrchestration
      ? fakeStackListReply(rows)
      : {}
  })
  return { media, rows, client, calls }
}

function clickButton(container: HTMLElement, textIncludes: string): void {
  const button = [...container.querySelectorAll('button')].find((el) =>
    el.textContent?.includes(textIncludes),
  )
  if (!button) {
    throw new Error(`Button containing "${textIncludes}" not found`)
  }
  button.click()
}

/** Clicks past a disabled button, to prove the guard behind it refuses on its own. */
function forceClickDisabled(container: HTMLElement, textIncludes: string): void {
  const button = [...container.querySelectorAll('button')].find((el) =>
    el.textContent?.includes(textIncludes),
  )
  if (!button) {
    throw new Error(`Button containing "${textIncludes}" not found`)
  }
  expect(button.disabled).toBe(true)
  button.disabled = false
  button.click()
}

/** The plan badges in the wizard header, joined the way an operator reads them across the row. */
function planPills(container: HTMLElement): string {
  const first = container.querySelector('span[title="No blockers"], span[title="Blocked"]')
  const badges = first?.parentElement?.querySelectorAll<HTMLElement>(':scope > span[title]')
  return [...(badges ?? [])].map((el) => el.title).join(' · ')
}

function setInput(container: HTMLElement, selector: string, value: string): void {
  const el = container.querySelector(selector) as HTMLInputElement | HTMLSelectElement | null
  if (!el) {
    throw new Error(`Input ${selector} not found`)
  }
  el.value = value
  el.dispatchEvent(new Event(el.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }))
}

async function settle(): Promise<void> {
  await Promise.resolve()
  await Promise.resolve()
  await new Promise((resolve) => setTimeout(resolve, 10))
}

describe('Studio publish dialog guarantees (R9-B)', () => {
  it('Quick Publish aligns the fields in a wide dialog and separates Copy from Close and Promote', () => {
    const container = document.createElement('div')
    document.body.appendChild(container)
    const root = createRoot(container)
    const e1 = { user: { userId: 'DEV_BA', environment: 'JDV920' }, client: createBackend().client }
    root.render(<PublishPlayerModal spec={SPEC} enterpriseOne={e1} onClose={() => undefined} />)
    root.flush()
    const dialog = container.querySelector('dialog')!
    expect.soft(stylesFor(dialog)).toContain('width: min(760px,')
    for (const id of ['publish-env', 'publish-status', 'publish-signing-key-id']) {
      const grid = dialog.querySelector(`label[for="${id}"]`)!.parentElement!.parentElement!
      expect.soft(stylesFor(grid)).toContain('align-items: end')
      expect.soft(stylesFor(grid)).toContain('grid-template-rows: subgrid')
    }
    const buttons = [...dialog.querySelectorAll('button')].slice(-3)
    expect(buttons.map((button) => button.textContent.trim())).toEqual([
      'Copy CNC review sheet',
      'Close',
      'Publish to JDV920',
    ])
    const copies = buttons[0]!.parentElement!
    const actions = buttons[1]!.parentElement!
    expect(stylesFor(copies)).toContain('margin-right: auto')
    expect([...copies.querySelectorAll('button')]).toEqual(buttons.slice(0, 1))
    expect([...actions.querySelectorAll('button')]).toEqual(buttons.slice(1))
    expect(actions.parentElement).toBe(copies.parentElement)
    expect(stylesFor(actions.parentElement!)).toContain('display: flex')
    root.dispose()
  })

  it('Quick Publish refuses to name a selected environment that differs from the connected destination', async () => {
    const backend = createBackend()
    const e1: EnterpriseOne = {
      user: { userId: 'CNC_ADMIN', environment: 'JPY920' },
      client: backend.client,
    }
    const container = document.createElement('div')
    document.body.appendChild(container)
    const root = createRoot(container)
    root.render(<PublishPlayerModal spec={SPEC} enterpriseOne={e1} onClose={() => undefined} />)
    root.flush()
    await settle()
    root.flush()

    setInput(container, '#publish-env', 'JDV920')
    root.flush()
    clickButton(container, 'Publish to JDV920')
    await vi.waitFor(() => {
      root.flush()
      expect(container.textContent).toMatch(/does not match|connected.*JPY920|mismatch/i)
    })
    expect(
      backend.calls.some(
        (call) => call.orchestration === DEFAULT_STACK_CATALOG_CONFIG.publishOrchestration,
      ),
    ).toBe(false)
    root.dispose()
  })

  it('Quick Publish requires signing for production and sends the operator release version', async () => {
    const backend = createBackend()
    const keys = generateEd25519SigningKeyPair()
    const trustManifest = {
      version: 1 as const,
      publicKeys: { 'quick-key': keys.publicKeyHex },
      allowedEnvironments: ['JPD920'],
    }
    const e1: EnterpriseOne = {
      user: { userId: 'CNC_ADMIN', environment: 'JPD920' },
      client: backend.client,
    }
    const container = document.createElement('div')
    document.body.appendChild(container)
    const root = createRoot(container)
    root.render(
      <PublishPlayerModal
        spec={SPEC}
        enterpriseOne={e1}
        trustManifest={trustManifest}
        onClose={() => undefined}
      />,
    )
    root.flush()
    await settle()
    root.flush()

    setInput(container, '#publish-env', 'JPD920')
    root.flush()
    setInput(container, '#publish-notes', 'Verified in JD Edwards test orders')
    root.flush()
    ;(container.querySelector('#publish-cnc-signoff') as HTMLButtonElement).click()
    root.flush()

    // Without signing fields the publish is refused and nothing is sent.
    clickButton(container, 'Publish to JPD920')
    await settle()
    root.flush()
    expect(container.textContent).toMatch(/Ed25519|signing key/i)
    expect(
      backend.calls.some(
        (call) => call.orchestration === DEFAULT_STACK_CATALOG_CONFIG.publishOrchestration,
      ),
    ).toBe(false)

    setInput(container, '#publish-version', '2.3.0')
    setInput(container, '#publish-signing-key-id', 'quick-key')
    setInput(container, '#publish-signing-private-key', keys.privateKeyHex)
    root.flush()

    clickButton(container, 'Publish to JPD920')
    await vi.waitFor(() => {
      root.flush()
      expect(container.textContent).toContain('Promoted "Dialog Stack" to JPD920')
    })
    const publishCall = backend.calls.find(
      (call) => call.orchestration === DEFAULT_STACK_CATALOG_CONFIG.publishOrchestration,
    )
    const inputs = readInputs(publishCall ?? {})
    expect(inputs['VERSION']).toBe('2.3.0')
    const verified = await verifySignedStackEnvelope(JSON.parse(inputs['SPEC_JSON'] ?? ''), {
      publicKeys: { 'quick-key': keys.publicKeyHex },
      environment: 'JPD920',
      requireSignature: true,
    })
    expect(verified.ok).toBe(true)
    expect(backend.media.get(`${SPEC.meta.id}_v2.3.0`)).toBe(inputs['SPEC_JSON'])
    root.dispose()
  })

  it('Promotion Wizard refuses to publish or roll back through the current session when that session is not the target', async () => {
    const sourceBackend = createBackend()
    const sourceE1: EnterpriseOne = {
      user: { userId: 'DEV_BA', environment: 'JDV920' },
      client: sourceBackend.client,
    }
    const container = document.createElement('div')
    document.body.appendChild(container)
    const root = createRoot(container)
    root.render(
      <PromotionWizardModal enterpriseOne={sourceE1} spec={SPEC} onClose={() => undefined} />,
    )
    root.flush()

    clickButton(container, 'Evaluate plan')
    await settle()
    root.flush()
    expect(container.textContent).toMatch(
      /connect.*JPY920|target.*required|does not match|current session/i,
    )
    expect(
      sourceBackend.calls.some(
        (call) => call.orchestration === DEFAULT_STACK_CATALOG_CONFIG.publishOrchestration,
      ),
    ).toBe(false)

    // Rollback path refuses the same mismatched fallback session, behind buttons that wait for a review.
    setInput(container, '#promo-rollback-version', '1.0.0')
    setInput(container, '#promo-rollback-reason', 'Regression found in UAT')
    root.flush()
    forceClickDisabled(container, 'Roll back PY')
    root.flush()
    forceClickDisabled(container, 'Confirm rollback')
    await settle()
    root.flush()
    expect(
      sourceBackend.calls.some(
        (call) => call.orchestration === DEFAULT_STACK_CATALOG_CONFIG.rollbackOrchestration,
      ),
    ).toBe(false)
    expect(container.textContent).toMatch(
      /connect.*JPY920|target.*required|does not match|current session/i,
    )
    root.dispose()
  })

  it('Quick Publish refuses a publish when the live revision changed after review', async () => {
    const backend = createBackend()
    backend.media.set(SPEC.meta.id, JSON.stringify(SPEC))
    const e1: EnterpriseOne = {
      user: { userId: 'DEV_BA', environment: 'JDV920' },
      client: backend.client,
    }
    const container = document.createElement('div')
    document.body.appendChild(container)
    const root = createRoot(container)
    root.render(<PublishPlayerModal spec={SPEC} enterpriseOne={e1} onClose={() => undefined} />)
    root.flush()
    await settle()
    root.flush()
    setInput(container, '#publish-version', '1.1.0')
    root.flush()

    backend.media.set(
      SPEC.meta.id,
      JSON.stringify({ ...SPEC, meta: { ...SPEC.meta, title: 'Changed Externally' } }),
    )
    clickButton(container, 'Publish to JDV920')
    await vi.waitFor(() => {
      root.flush()
      expect(container.textContent).toMatch(/changed since review|live revision/i)
    })
    expect(
      backend.calls.some(
        (call) => call.orchestration === DEFAULT_STACK_CATALOG_CONFIG.publishOrchestration,
      ),
    ).toBe(false)
    root.dispose()
  })

  it('blocks uncertain publish work across a reopened dialog with a new client using durable storage', async () => {
    const reloadSpec: StackSpec = {
      ...SPEC,
      meta: { id: 'reload-stack', title: 'Reload Stack' },
    }
    const media = new Map<string, string>()
    const calls: Array<{ orchestration: string; payload: unknown }> = []
    let publishAttempts = 0
    const handler = (call: { orchestration: string; payload: unknown }) => {
      calls.push(call)
      const inputs = (call.payload as { inputs?: { name: string; value: string }[] }).inputs ?? []
      const byName = Object.fromEntries(inputs.map((entry) => [entry.name, entry.value]))
      if (call.orchestration === DEFAULT_STACK_CATALOG_CONFIG.publishOrchestration) {
        publishAttempts += 1
        if (publishAttempts === 1) {
          throw new Error('Connection lost while publishing.')
        }
        const json = byName.SPEC_JSON ?? ''
        media.set(`${byName.STACK_ID}_v${byName.VERSION}`, json)
        media.set(byName.STACK_ID ?? '', json)
        return { jde__status: 'SUCCESS' }
      }
      if (call.orchestration === DEFAULT_STACK_CATALOG_CONFIG.stackSpecOrchestration) {
        return { text: media.get(byName.NAME ?? '') ?? '' }
      }
      return { jde__status: 'SUCCESS' }
    }
    const client1 = createFakeOrchestrationClient(handler).client
    const client2 = createFakeOrchestrationClient(handler).client
    const container = document.createElement('div')
    document.body.appendChild(container)

    const root1 = createRoot(container)
    root1.render(
      <PublishPlayerModal
        spec={reloadSpec}
        enterpriseOne={{ user: { userId: 'DEV_BA', environment: 'JDV920' }, client: client1 }}
        onClose={() => undefined}
      />,
    )
    root1.flush()
    await settle()
    root1.flush()
    setInput(container, '#publish-version', '1.0.0')
    root1.flush()
    clickButton(container, 'Publish to JDV920')
    await vi.waitFor(() => {
      root1.flush()
      expect(container.textContent).toContain('EnterpriseOne publish needs attention')
    })
    root1.dispose()
    container.innerHTML = ''

    const root2 = createRoot(container)
    root2.render(
      <PublishPlayerModal
        spec={reloadSpec}
        enterpriseOne={{ user: { userId: 'DEV_BA', environment: 'JDV920' }, client: client2 }}
        onClose={() => undefined}
      />,
    )
    root2.flush()
    await settle()
    root2.flush()
    setInput(container, '#publish-version', '1.0.0')
    root2.flush()
    clickButton(container, 'Publish to JDV920')
    await vi.waitFor(() => {
      root2.flush()
      expect(container.textContent).toMatch(/unresolved or in progress|uncertain work/i)
    })
    expect(publishAttempts).toBe(1)
    expect(
      calls.filter(
        (call) => call.orchestration === DEFAULT_STACK_CATALOG_CONFIG.publishOrchestration,
      ),
    ).toHaveLength(1)
    root2.dispose()
  })

  it('Quick Publish refuses while the live Stack has not been reviewed and sends nothing', async () => {
    const calls: Array<{ orchestration: string; payload: unknown }> = []
    const client = createFakeOrchestrationClient((call) => {
      calls.push(call)
      if (call.orchestration === DEFAULT_STACK_CATALOG_CONFIG.stackSpecOrchestration) {
        return new Promise(() => undefined)
      }
      return {}
    }).client
    const e1: EnterpriseOne = {
      user: { userId: 'DEV_BA', environment: 'JDV920' },
      client,
    }
    const spec: StackSpec = {
      ...SPEC,
      meta: { id: 'unreviewed-stack', title: 'Unreviewed Stack' },
    }
    const container = document.createElement('div')
    document.body.appendChild(container)
    const root = createRoot(container)
    root.render(<PublishPlayerModal spec={spec} enterpriseOne={e1} onClose={() => undefined} />)
    root.flush()
    await settle()
    root.flush()

    clickButton(container, 'Publish to JDV920')
    await settle()
    root.flush()
    expect(container.textContent).toMatch(/review the live stack before publishing/i)
    expect(
      calls.some(
        (call) => call.orchestration === DEFAULT_STACK_CATALOG_CONFIG.publishOrchestration,
      ),
    ).toBe(false)
    root.dispose()
  })

  it('Quick Publish refuses a publish when the spec changed after the live Stack was reviewed', async () => {
    const backend = createBackend()
    const spec: StackSpec = {
      ...SPEC,
      meta: { id: 'spec-changed-stack', title: 'Spec Changed Stack' },
    }
    backend.media.set(spec.meta.id, JSON.stringify(spec))
    const e1: EnterpriseOne = {
      user: { userId: 'DEV_BA', environment: 'JDV920' },
      client: backend.client,
    }
    const container = document.createElement('div')
    document.body.appendChild(container)
    const root = createRoot(container)
    root.render(<PublishPlayerModal spec={spec} enterpriseOne={e1} onClose={() => undefined} />)
    root.flush()
    await settle()
    root.flush()

    const changedSpec: StackSpec = {
      ...spec,
      meta: { ...spec.meta, id: 'spec-changed-stack-2' },
    }
    root.render(
      <PublishPlayerModal spec={changedSpec} enterpriseOne={e1} onClose={() => undefined} />,
    )
    root.flush()
    setInput(container, '#publish-version', '2.0.0')
    root.flush()
    clickButton(container, 'Publish to JDV920')
    await vi.waitFor(() => {
      root.flush()
      expect(container.textContent).toMatch(/execution context mismatch/i)
    })
    expect(
      backend.calls.some(
        (call) => call.orchestration === DEFAULT_STACK_CATALOG_CONFIG.publishOrchestration,
      ),
    ).toBe(false)
    root.dispose()
  })

  it('Quick Publish publishes when the reviewed envelope matches the spec', async () => {
    const backend = createBackend()
    const spec: StackSpec = {
      ...SPEC,
      meta: { id: 'reviewed-match-stack', title: 'Reviewed Match Stack' },
    }
    backend.media.set(spec.meta.id, JSON.stringify(spec))
    const e1: EnterpriseOne = {
      user: { userId: 'DEV_BA', environment: 'JDV920' },
      client: backend.client,
    }
    const container = document.createElement('div')
    document.body.appendChild(container)
    const root = createRoot(container)
    root.render(<PublishPlayerModal spec={spec} enterpriseOne={e1} onClose={() => undefined} />)
    root.flush()
    await settle()
    root.flush()
    setInput(container, '#publish-version', '3.0.0')
    root.flush()

    clickButton(container, 'Publish to JDV920')
    await vi.waitFor(() => {
      root.flush()
      expect(container.textContent).toContain('Promoted "Reviewed Match Stack" to JDV920')
    })
    expect(
      backend.calls.some(
        (call) => call.orchestration === DEFAULT_STACK_CATALOG_CONFIG.publishOrchestration,
      ),
    ).toBe(true)
    root.dispose()
  })

  it('Promotion Wizard refuses a publish when the live revision changed after review', async () => {
    const backend = createBackend()
    backend.media.set(SPEC.meta.id, JSON.stringify(SPEC))
    const e1: EnterpriseOne = {
      user: { userId: 'PY_BA', environment: 'JPY920' },
      client: backend.client,
    }
    const container = document.createElement('div')
    document.body.appendChild(container)
    const root = createRoot(container)
    root.render(<PromotionWizardModal enterpriseOne={e1} spec={SPEC} onClose={() => undefined} />)
    root.flush()

    // PY and PD promotions need change notes and a confirmed peer / CNC review.
    setInput(container, '#promo-notes', 'Verified in JD Edwards test orders')
    ;(container.querySelector('#promo-cnc-review') as HTMLInputElement).click()
    root.flush()
    clickButton(container, 'Evaluate plan')
    await vi.waitFor(() => {
      root.flush()
      expect(planPills(container)).toBe('No blockers · Unsigned')
    })

    backend.media.set(
      SPEC.meta.id,
      JSON.stringify({ ...SPEC, meta: { ...SPEC.meta, title: 'Changed Externally' } }),
    )
    clickButton(container, 'Promote to PY')
    await vi.waitFor(() => {
      root.flush()
      expect(container.textContent).toMatch(/changed since review|live revision/i)
    })
    expect(
      backend.calls.some(
        (call) => call.orchestration === DEFAULT_STACK_CATALOG_CONFIG.publishOrchestration,
      ),
    ).toBe(false)
    expect(
      backend.calls.some(
        (call) => call.orchestration === DEFAULT_STACK_CATALOG_CONFIG.stackSpecOrchestration,
      ),
    ).toBe(true)
    root.dispose()
  })

  it('Promotion Wizard refuses to promote without a reviewed envelope and sends nothing', async () => {
    const backend = createBackend()
    const e1: EnterpriseOne = {
      user: { userId: 'PY_BA', environment: 'JPY920' },
      client: backend.client,
    }
    const container = document.createElement('div')
    document.body.appendChild(container)
    const root = createRoot(container)
    root.render(<PromotionWizardModal enterpriseOne={e1} spec={SPEC} onClose={() => undefined} />)
    root.flush()

    const promote = [...container.querySelectorAll('button')].find((el) =>
      el.textContent?.includes('Promote to PY'),
    )
    if (!promote) {
      throw new Error('Promote button not found')
    }
    promote.disabled = false
    promote.click()
    await vi.waitFor(() => {
      root.flush()
      expect(container.textContent).toMatch(/review the live stack first/i)
    })
    expect(
      backend.calls.some(
        (call) => call.orchestration === DEFAULT_STACK_CATALOG_CONFIG.publishOrchestration,
      ),
    ).toBe(false)
    root.dispose()
  })

  it('Promotion Wizard refuses to roll back without a reviewed envelope and sends nothing', async () => {
    const backend = createBackend()
    backend.media.set(`${SPEC.meta.id}_v1.0.0`, JSON.stringify(SPEC))
    const e1: EnterpriseOne = {
      user: { userId: 'PY_BA', environment: 'JPY920' },
      client: backend.client,
    }
    const container = document.createElement('div')
    document.body.appendChild(container)
    const root = createRoot(container)
    root.render(<PromotionWizardModal enterpriseOne={e1} spec={SPEC} onClose={() => undefined} />)
    root.flush()

    setInput(container, '#promo-rollback-version', '1.0.0')
    setInput(container, '#promo-rollback-reason', 'Regression found in UAT')
    root.flush()
    forceClickDisabled(container, 'Roll back PY')
    root.flush()
    forceClickDisabled(container, 'Confirm rollback')
    await settle()
    root.flush()
    await settle()
    root.flush()
    expect(
      backend.calls.some(
        (call) => call.orchestration === DEFAULT_STACK_CATALOG_CONFIG.rollbackOrchestration,
      ),
    ).toBe(false)
    expect(container.textContent).toMatch(/review the live stack first/i)
    root.dispose()
  })

  it('Promotion Wizard refuses a promote when the spec changed after the live Stack review', async () => {
    const backend = createBackend()
    backend.media.set(SPEC.meta.id, JSON.stringify(SPEC))
    const e1: EnterpriseOne = {
      user: { userId: 'PY_BA', environment: 'JPY920' },
      client: backend.client,
    }
    const container = document.createElement('div')
    document.body.appendChild(container)
    const root = createRoot(container)
    root.render(<PromotionWizardModal enterpriseOne={e1} spec={SPEC} onClose={() => undefined} />)
    root.flush()

    // PY and PD promotions need change notes and a confirmed peer / CNC review.
    setInput(container, '#promo-notes', 'Verified in JD Edwards test orders')
    ;(container.querySelector('#promo-cnc-review') as HTMLInputElement).click()
    root.flush()
    clickButton(container, 'Evaluate plan')
    await vi.waitFor(() => {
      root.flush()
      expect(planPills(container)).toBe('No blockers · Unsigned')
    })

    const changedSpec: StackSpec = {
      ...SPEC,
      meta: { ...SPEC.meta, id: 'spec-changed-stack-2', title: 'Changed After Review' },
    }
    root.render(
      <PromotionWizardModal enterpriseOne={e1} spec={changedSpec} onClose={() => undefined} />,
    )
    root.flush()
    // The changed Stack no longer matches the live app, so the wizard asks for an acknowledgement
    // first; once given, the reviewed execution context still refuses the publish.
    clickButton(container, 'Promote to PY')
    await vi.waitFor(() => {
      root.flush()
      expect(container.textContent).toContain('This replaces live app "Dialog Stack"')
    })
    ;(container.querySelector('#promo-replace-live') as HTMLInputElement).click()
    root.flush()
    clickButton(container, 'Promote to PY')
    await vi.waitFor(() => {
      root.flush()
      expect(container.textContent).toMatch(/execution context mismatch/i)
    })
    expect(
      backend.calls.some(
        (call) => call.orchestration === DEFAULT_STACK_CATALOG_CONFIG.publishOrchestration,
      ),
    ).toBe(false)
    root.dispose()
  })

  it('Promotion Wizard promotes when the reviewed envelope matches the spec', async () => {
    const backend = createBackend()
    backend.media.set(SPEC.meta.id, JSON.stringify(SPEC))
    const e1: EnterpriseOne = {
      user: { userId: 'PY_BA', environment: 'JPY920' },
      client: backend.client,
    }
    const container = document.createElement('div')
    document.body.appendChild(container)
    const root = createRoot(container)
    root.render(<PromotionWizardModal enterpriseOne={e1} spec={SPEC} onClose={() => undefined} />)
    root.flush()

    // PY and PD promotions need change notes and a confirmed peer / CNC review.
    setInput(container, '#promo-notes', 'Verified in JD Edwards test orders')
    ;(container.querySelector('#promo-cnc-review') as HTMLInputElement).click()
    root.flush()
    clickButton(container, 'Evaluate plan')
    await vi.waitFor(() => {
      root.flush()
      expect(planPills(container)).toBe('No blockers · Unsigned')
    })
    clickButton(container, 'Promote to PY')
    await vi.waitFor(() => {
      root.flush()
      expect(container.textContent).toContain('Promoted Dialog Stack v1.0.0')
    })
    expect(
      backend.calls.some(
        (call) => call.orchestration === DEFAULT_STACK_CATALOG_CONFIG.publishOrchestration,
      ),
    ).toBe(true)
    root.dispose()
  })

  it('Promotion Wizard rolls back when the reviewed envelope matches the spec', async () => {
    const backend = createBackend()
    backend.media.set(SPEC.meta.id, JSON.stringify(SPEC))
    backend.media.set(`${SPEC.meta.id}_v1.0.0`, JSON.stringify(SPEC))
    const e1: EnterpriseOne = {
      user: { userId: 'PY_BA', environment: 'JPY920' },
      client: backend.client,
    }
    const container = document.createElement('div')
    document.body.appendChild(container)
    const root = createRoot(container)
    root.render(<PromotionWizardModal enterpriseOne={e1} spec={SPEC} onClose={() => undefined} />)
    root.flush()

    // PY and PD promotions need change notes and a confirmed peer / CNC review.
    setInput(container, '#promo-notes', 'Verified in JD Edwards test orders')
    ;(container.querySelector('#promo-cnc-review') as HTMLInputElement).click()
    root.flush()
    clickButton(container, 'Evaluate plan')
    await vi.waitFor(() => {
      root.flush()
      expect(planPills(container)).toBe('No blockers · Unsigned')
    })
    setInput(container, '#promo-rollback-version', '1.0.0')
    setInput(container, '#promo-rollback-reason', 'Regression found in UAT')
    root.flush()
    clickButton(container, 'Roll back PY')
    root.flush()
    clickButton(container, 'Confirm rollback')
    await vi.waitFor(() => {
      root.flush()
      expect(container.textContent).toContain('Rolled back Dialog Stack')
    })
    expect(
      backend.calls.some(
        (call) => call.orchestration === DEFAULT_STACK_CATALOG_CONFIG.rollbackOrchestration,
      ),
    ).toBe(true)
    root.dispose()
  })

  it('Promotion Wizard passes active user role on role-scoped pointer-only rollback (A14-3)', async () => {
    const v1Json = JSON.stringify(SPEC)
    const v2Json = JSON.stringify({ ...SPEC, meta: { ...SPEC.meta, title: 'Dialog Stack v2' } })
    const media = new Map<string, string>([
      [`${SPEC.meta.id}_v1.0.0`, v1Json],
      [`${SPEC.meta.id}_v2.0.0`, v2Json],
      [SPEC.meta.id, v2Json],
    ])
    const rows = new Map<string, { version: string; mediaObjectKey: string }>([
      [SPEC.meta.id, { version: '2.0.0', mediaObjectKey: `${SPEC.meta.id}_v2.0.0` }],
    ])
    const { client, calls } = createFakeOrchestrationClient((call) => {
      const inputs = readInputs(call)
      if (call.orchestration === DEFAULT_STACK_CATALOG_CONFIG.stackSpecOrchestration) {
        return { text: media.get(inputs['NAME'] ?? '') ?? '' }
      }
      if (call.orchestration === DEFAULT_STACK_CATALOG_CONFIG.rollbackOrchestration) {
        const stackId = inputs['STACK_ID'] ?? ''
        const targetVersion = inputs['TARGET_VERSION'] ?? ''
        // Pointer-only rollback: updates F55STACKS.OBNM without touching unversioned media[stackId].
        rows.set(stackId, {
          version: targetVersion,
          mediaObjectKey: `${stackId}_v${targetVersion}`,
        })
        return { jde__status: 'SUCCESS' }
      }
      if (call.orchestration === DEFAULT_STACK_CATALOG_CONFIG.stackListOrchestration) {
        return inputs['ROLE'] === 'WH_OP' ? fakeStackListReply(rows) : fakeStackListReply(new Map())
      }
      return {}
    })
    const e1: EnterpriseOne = {
      user: { userId: 'PY_BA', environment: 'JPY920', role: 'WH_OP' },
      client,
    }
    const container = document.createElement('div')
    document.body.appendChild(container)
    const root = createRoot(container)
    root.render(<PromotionWizardModal enterpriseOne={e1} spec={SPEC} onClose={() => undefined} />)
    root.flush()

    // PY and PD promotions need change notes and a confirmed peer / CNC review.
    setInput(container, '#promo-notes', 'Verified in JD Edwards test orders')
    ;(container.querySelector('#promo-cnc-review') as HTMLInputElement).click()
    root.flush()
    // The live v2 revision carries a different title, so the plan asks for an acknowledgement.
    clickButton(container, 'Evaluate plan')
    await vi.waitFor(() => {
      root.flush()
      expect(container.textContent).toContain('This replaces live app "Dialog Stack v2"')
    })
    ;(container.querySelector('#promo-replace-live') as HTMLInputElement).click()
    root.flush()
    clickButton(container, 'Evaluate plan')
    await vi.waitFor(() => {
      root.flush()
      expect(planPills(container)).toBe('No blockers · Unsigned')
    })
    setInput(container, '#promo-rollback-version', '1.0.0')
    setInput(container, '#promo-rollback-reason', 'Regression found in UAT')
    root.flush()
    clickButton(container, 'Roll back PY')
    root.flush()
    clickButton(container, 'Confirm rollback')
    await vi.waitFor(() => {
      root.flush()
      expect(container.textContent).toContain('Rolled back Dialog Stack')
    })
    expect(
      calls.some(
        (call) =>
          call.orchestration === DEFAULT_STACK_CATALOG_CONFIG.stackListOrchestration &&
          readInputs(call)['ROLE'] === 'WH_OP',
      ),
    ).toBe(true)
    root.dispose()
  })

  it('Promotion Wizard preserves redacted failure details and distinguishes pre-send refusals from post-send unknown outcomes', async () => {
    const signingKey = generateEd25519SigningKeyPair().privateKeyHex
    const backend = createBackend()
    backend.media.set(SPEC.meta.id, JSON.stringify(SPEC))
    backend.media.set(`${SPEC.meta.id}_v1.0.0`, JSON.stringify(SPEC))
    const e1: EnterpriseOne = {
      user: { userId: 'PY_BA', environment: 'JPY920' },
      client: backend.client,
    }
    vi.spyOn(rondoStacks, 'publishJdeStackSpec').mockRejectedValueOnce(
      Object.assign(new Error(`Active durable claim blocked publish with ${signingKey}`), {
        name: 'AttemptConflictError',
        dispatch: 'not-sent',
      }),
    )
    vi.spyOn(rondoStacks, 'rollbackJdeStackVersion').mockRejectedValueOnce(
      new OutcomeUnknownError('Lost reply after Bearer secret-tok-999'),
    )
    const container = document.createElement('div')
    document.body.appendChild(container)
    const root = createRoot(container)
    root.render(<PromotionWizardModal enterpriseOne={e1} spec={SPEC} onClose={() => undefined} />)
    root.flush()

    // PY and PD promotions need change notes and a confirmed peer / CNC review.
    setInput(container, '#promo-notes', 'Verified in JD Edwards test orders')
    ;(container.querySelector('#promo-cnc-review') as HTMLInputElement).click()
    root.flush()
    clickButton(container, 'Evaluate plan')
    await vi.waitFor(() => {
      root.flush()
      expect(planPills(container)).toBe('No blockers · Unsigned')
    })

    // Enter a signing private key so we verify it is redacted from error details.
    clickButton(container, 'Signing key options')
    root.flush()
    setInput(container, '#promo-signing-key-id', 'py-key-1')
    setInput(container, '#promo-signing-private-key', signingKey)
    root.flush()

    // Pre-send refusal reports "Promotion failed" (not unconfirmed) with redacted details.
    clickButton(container, 'Promote to PY')
    await vi.waitFor(() => {
      root.flush()
      expect(container.textContent).toContain('Promotion failed')
      expect(container.textContent).toContain('View details')
    })
    const publishDetails = container.querySelector('details')?.textContent ?? ''
    expect(publishDetails).toContain('Active durable claim blocked publish')
    expect(publishDetails).toContain('[redacted]')
    expect(publishDetails).not.toContain(signingKey)
    expect(container.textContent).not.toContain('Promotion unconfirmed')

    // Post-send OutcomeUnknownError on rollback reports "Rollback unconfirmed" with redacted cause.
    setInput(container, '#promo-rollback-version', '1.0.0')
    setInput(container, '#promo-rollback-reason', 'Regression found in UAT')
    root.flush()
    clickButton(container, 'Roll back PY')
    root.flush()
    clickButton(container, 'Confirm rollback')
    await vi.waitFor(() => {
      root.flush()
      expect(container.textContent).toContain('Rollback unconfirmed')
      expect(container.textContent).toContain('View details')
    })
    const rollbackDetails = container.querySelector('details')?.textContent ?? ''
    expect(rollbackDetails).toContain('Lost reply after Bearer [redacted]')
    expect(rollbackDetails).not.toContain('secret-tok-999')
    root.dispose()
  })

  it('Promotion Wizard logs out a late target login that resolves after the wizard closes', async () => {
    const backend = createBackend()
    const sourceE1: EnterpriseOne = {
      user: { userId: 'DEV_BA', environment: 'JDV920' },
      client: backend.client,
    }
    const pendingLogin = Promise.withResolvers<TargetAisConnection>()
    const logout = vi.fn(async () => undefined)
    const onClose = vi.fn()
    const container = document.createElement('div')
    document.body.appendChild(container)
    const root = createRoot(container)
    const factory = vi.fn(() => pendingLogin.promise)
    root.render(
      <PromotionWizardModal
        enterpriseOne={sourceE1}
        spec={SPEC}
        targetClientFactory={factory}
        onClose={onClose}
      />,
    )
    root.flush()

    setInput(container, '#promo-ais-url', 'https://ais.py.example.com')
    root.flush()
    setInput(container, '#promo-target-user', 'PY_ADMIN')
    setInput(container, '#promo-target-pass', 'SuperSecretPw!')
    root.flush()

    clickButton(container, 'Connect')
    await Promise.resolve()
    root.flush()
    expect(factory).toHaveBeenCalledOnce()
    // Close via ModalDialog cancel (Escape / header close) while login is still in flight.
    container.querySelector('dialog')?.dispatchEvent(new Event('cancel'))
    expect(onClose).toHaveBeenCalledOnce()

    pendingLogin.resolve({
      stage: 'PY',
      aisBaseUrl: 'https://ais.py.example.com',
      enterpriseOne: {
        user: { userId: 'PY_ADMIN', environment: 'JPY920' },
        client: backend.client,
      },
      logout,
    })
    await settle()
    expect(logout).toHaveBeenCalledOnce()
    root.dispose()
  })

  it('Promotion Wizard locks stage switching while busy, defers logout of an active write session, and cleanly clears busy', async () => {
    const backend = createBackend()
    backend.media.set(SPEC.meta.id, JSON.stringify(SPEC))
    const sourceE1: EnterpriseOne = {
      user: { userId: 'DEV_BA', environment: 'JDV920' },
      client: backend.client,
    }
    const pendingPublish = Promise.withResolvers<rondoStacks.PublishStackResult>()
    const publishSpy = vi
      .spyOn(rondoStacks, 'publishJdeStackSpec')
      .mockImplementationOnce(() => pendingPublish.promise)
    const logout = vi.fn(async () => undefined)
    const container = document.createElement('div')
    document.body.appendChild(container)
    const root = createRoot(container)
    root.render(
      <PromotionWizardModal
        enterpriseOne={sourceE1}
        spec={SPEC}
        targetClientFactory={async () => ({
          stage: 'PY',
          aisBaseUrl: 'https://ais.py.example.com',
          enterpriseOne: {
            user: { userId: 'PY_ADMIN', environment: 'JPY920' },
            client: backend.client,
          },
          logout,
        })}
        onClose={() => undefined}
      />,
    )
    root.flush()

    setInput(container, '#promo-ais-url', 'https://ais.py.example.com')
    root.flush()
    setInput(container, '#promo-target-user', 'PY_ADMIN')
    setInput(container, '#promo-target-pass', 'SuperSecretPw!')
    root.flush()
    // PY and PD promotions need change notes and a confirmed peer / CNC review.
    setInput(container, '#promo-notes', 'Verified in JD Edwards test orders')
    ;(container.querySelector('#promo-cnc-review') as HTMLInputElement).click()
    root.flush()
    clickButton(container, 'Connect')
    await vi.waitFor(() => {
      root.flush()
      expect(planPills(container)).toBe('No blockers · Unsigned')
    })

    // Start publish and wait until publishJdeStackSpec is actively in flight.
    clickButton(container, 'Promote to PY')
    await vi.waitFor(() => {
      root.flush()
      expect(publishSpy).toHaveBeenCalledOnce()
    })

    // Stage buttons and Close must be disabled while busy; attempting stage click must not switch or logout.
    const stageButtons = [
      ...container.querySelectorAll<HTMLButtonElement>(
        '[aria-label="Target JD Edwards environment"] button',
      ),
    ]
    expect(stageButtons.length).toBeGreaterThanOrEqual(3)
    expect(stageButtons.every((b) => b.disabled)).toBe(true)
    const pdBtn = stageButtons.find((b) => b.textContent?.includes('PD'))!
    pdBtn.click()
    root.flush()
    expect(logout).not.toHaveBeenCalled()
    expect(container.textContent).toContain('Working…')

    // Settling the publish releases busy, re-enables stage buttons & Close, and displays the outcome.
    pendingPublish.resolve({ status: 'success', message: 'Published cleanly.' })
    await vi.waitFor(() => {
      root.flush()
      expect(container.textContent).toContain('Promoted Dialog Stack v1.0.0')
    })
    const stageButtonsAfter = [
      ...container.querySelectorAll<HTMLButtonElement>(
        '[aria-label="Target JD Edwards environment"] button',
      ),
    ]
    expect(stageButtonsAfter.every((b) => !b.disabled)).toBe(true)
    const closeBtn = [...container.querySelectorAll<HTMLButtonElement>('button')].find(
      (b) => b.textContent?.trim() === 'Close',
    )!
    expect(closeBtn.disabled).toBe(false)

    // Verify closing mid-write does NOT log out the active write session until the write finishes.
    const pendingSecondPublish = Promise.withResolvers<rondoStacks.PublishStackResult>()
    const secondPublishSpy = vi
      .spyOn(rondoStacks, 'publishJdeStackSpec')
      .mockImplementationOnce(() => pendingSecondPublish.promise)
    clickButton(container, 'Promote to PY')
    await vi.waitFor(() => {
      root.flush()
      expect(secondPublishSpy).toHaveBeenCalledTimes(2)
    })
    container.querySelector('dialog')?.dispatchEvent(new Event('cancel'))
    await settle()
    expect(logout).not.toHaveBeenCalled()
    pendingSecondPublish.resolve({ status: 'success', message: 'Finished after close.' })
    await settle()
    expect(logout).toHaveBeenCalledOnce()
    root.dispose()
  })
})
