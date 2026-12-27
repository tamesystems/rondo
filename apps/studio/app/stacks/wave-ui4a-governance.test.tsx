// @vitest-environment happy-dom
import { createRoot } from 'remix/component'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test'

import type { EnterpriseOne } from '@tamesystems/rondo-host'
import { createFakeOrchestrationClient } from '@tamesystems/rondo-host/testing'
import {
  DEFAULT_STACK_CATALOG_CONFIG,
  generateEd25519SigningKeyPair,
  signStackSpecEd25519,
  type StackSpec,
} from '@tamesystems/rondo-stacks'
import { Icon, tone, type IconName } from '@tamesystems/rondo-ui'

import { ExportHandoffModal, type ExportHandoffResult } from './ExportHandoffModal.tsx'
import { PromotionWizardModal } from './PromotionWizardModal.tsx'
import { PublishPlayerModal } from './PublishPlayerModal.tsx'
import { saveSigningPublicKey } from './signing-pins.ts'
import { saveSnapshot } from './studio/snapshots.ts'
import { installFakeIndexedDb } from './__tests__/testing.ts'

// happy-dom can't parse `@layer` rules Remix inserts for `css()`, so keep each rule by class name.
const rules = new Map<string, string>()
function stylesFor(element: Element | null | undefined): string {
  return [...(element?.classList ?? [])].map((name) => rules.get(name)).join('\n')
}
const insertRuleDescriptor = Object.getOwnPropertyDescriptor(CSSStyleSheet.prototype, 'insertRule')
const originalInsertRule =
  typeof insertRuleDescriptor?.value === 'function'
    ? (insertRuleDescriptor.value as (this: CSSStyleSheet, rule: string, index?: number) => number)
    : undefined
CSSStyleSheet.prototype.insertRule = function (this: CSSStyleSheet, rule: string, index?: number) {
  const name = rule.match(/\{\s*\.([\w-]+)\s*\{/)?.[1]
  if (name) {
    rules.set(name, rule)
  }
  try {
    return originalInsertRule ? originalInsertRule.call(this, rule, index) : 0
  } catch {
    return 0
  }
}

const SPEC: StackSpec = {
  version: 1,
  meta: { id: 'gov-stack', title: 'Governed Stack' },
  initialCard: 'main',
  initialState: {},
  orchestrations: {},
  cards: [{ id: 'main', title: 'Main', blocks: [] }],
}

const WRITE_SPEC: StackSpec = {
  ...SPEC,
  orchestrations: {
    release: {
      name: 'ORCH_RELEASE_HOLD',
      label: 'Release hold',
      mode: 'mutation',
      inputFormat: 'inputs',
      confirmMessage: 'Release this hold?',
      confirmationEvidence: { requiredKeys: ['holdReleased'] },
    },
  },
}

function readInputs(call: { readonly payload?: unknown }): Record<string, string> {
  const payload = call.payload as
    | { readonly inputs?: readonly { readonly name: string; readonly value: string }[] }
    | undefined
  return Object.fromEntries((payload?.inputs ?? []).map((entry) => [entry.name, entry.value]))
}

function createBackend() {
  const media = new Map<string, string>()
  const rows = new Map<string, string>()
  const { client, calls } = createFakeOrchestrationClient((call) => {
    const inputs = readInputs(call)
    const input = (name: string): string => inputs[name] ?? ''
    const stackId = input('STACK_ID')
    if (call.orchestration === DEFAULT_STACK_CATALOG_CONFIG.publishOrchestration) {
      media.set(`${stackId}_v${input('VERSION')}`, input('SPEC_JSON'))
      media.set(stackId, input('SPEC_JSON'))
      rows.set(stackId, input('VERSION'))
      return { jde__status: 'SUCCESS' }
    }
    if (call.orchestration === DEFAULT_STACK_CATALOG_CONFIG.stackSpecOrchestration) {
      return { text: media.get(input('NAME')) ?? '' }
    }
    if (call.orchestration === DEFAULT_STACK_CATALOG_CONFIG.rollbackOrchestration) {
      const target = media.get(`${stackId}_v${input('TARGET_VERSION')}`)
      if (target !== undefined) {
        media.set(stackId, target)
        rows.set(stackId, input('TARGET_VERSION'))
      }
      return { jde__status: 'SUCCESS' }
    }
    if (call.orchestration !== DEFAULT_STACK_CATALOG_CONFIG.stackListOrchestration) {
      return {}
    }
    return {
      ServiceRequest1: {
        [DEFAULT_STACK_CATALOG_CONFIG.stackListForm]: {
          data: {
            gridData: {
              rowset: [...rows.entries()].map(([id, version]) => ({
                F55STACKS_KY: id,
                F55STACKS_OBNM: `${id}_v${version}`,
                F55STACKS_VER: version,
                F55STACKS_STAT: 'PUBLISHED',
              })),
            },
          },
        },
      },
    }
  })
  return { media, rows, client, calls }
}

function findButton(container: ParentNode, text: string): HTMLButtonElement {
  const button = [...container.querySelectorAll('button')].find((el) =>
    el.textContent?.includes(text),
  )
  if (!button) {
    throw new Error(`Button containing "${text}" not found`)
  }
  return button
}

function setInput(container: ParentNode, selector: string, value: string): void {
  const el = container.querySelector(selector) as HTMLInputElement | null
  if (!el) {
    throw new Error(`Input ${selector} not found`)
  }
  el.value = value
  el.dispatchEvent(new Event('input', { bubbles: true }))
}

function input(container: ParentNode, selector: string): HTMLInputElement {
  const el = container.querySelector(selector)
  if (!(el instanceof HTMLInputElement)) {
    throw new Error(`Input ${selector} not found`)
  }
  return el
}

function badge(container: ParentNode, label: string): HTMLElement | null {
  return container.querySelector<HTMLElement>(`span[title="${label}"]`)
}

function must<T>(value: T | null | undefined, what: string): T {
  if (value === null || value === undefined) {
    throw new Error(`${what} not found`)
  }
  return value
}

function follows(earlier: Element | null, later: Element | null): boolean {
  if (earlier === null || later === null) {
    throw new Error('Both elements must be rendered to compare their order')
  }
  return (
    (earlier.compareDocumentPosition(later) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0 &&
    !earlier.contains(later)
  )
}

function impactBanner(container: ParentNode): HTMLElement | undefined {
  return [...container.querySelectorAll<HTMLElement>('[role="status"]')].find((el) =>
    el.textContent?.startsWith('What this changes in JDE'),
  )
}

function liveLine(container: ParentNode): string | null | undefined {
  return [...container.querySelectorAll('span')].find((el) =>
    el.textContent?.startsWith('Currently live:'),
  )?.textContent
}

function suggestions(container: ParentNode, selector: string): string[] {
  const listId = input(container, selector).getAttribute('list')
  const list = listId ? container.querySelector(`datalist[id="${listId}"]`) : null
  return [...(list?.querySelectorAll('option') ?? [])].map((option) => option.value)
}

function needsFor(container: ParentNode, buttonText: string): string | undefined {
  const describedBy = findButton(container, buttonText).getAttribute('aria-describedby')
  return container.querySelector(`[id="${describedBy}"]`)?.textContent
}

async function settle(): Promise<void> {
  await Promise.resolve()
  await Promise.resolve()
  await new Promise((resolve) => setTimeout(resolve, 10))
}

let restoreIndexedDb: (() => void) | undefined
const roots: ReturnType<typeof createRoot>[] = []

function mount(node: Parameters<ReturnType<typeof createRoot>['render']>[0]) {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  roots.push(root)
  root.render(node)
  root.flush()
  return { container, root }
}

function mountWizard(spec: StackSpec, environment: string, client: EnterpriseOne['client']) {
  const e1: EnterpriseOne = { user: { userId: 'CNC_ADMIN', environment }, client }
  return mount(<PromotionWizardModal enterpriseOne={e1} spec={spec} onClose={() => undefined} />)
}

beforeEach(() => {
  restoreIndexedDb = installFakeIndexedDb()
  localStorage.clear()
})
afterEach(() => {
  for (const root of roots.splice(0)) {
    root.dispose()
  }
  restoreIndexedDb?.()
  restoreIndexedDb = undefined
  vi.restoreAllMocks()
  localStorage.clear()
  document.body.innerHTML = ''
})

describe('Wave UI-4a acceptance 1: Production gets a first-class rollback section', () => {
  it('shows Roll back PD outside the signing fields with its own version, live summary and required reason', async () => {
    const backend = createBackend()
    // The archived version exists in the Production catalog as a signed revision.
    const pdKeys = generateEd25519SigningKeyPair()
    saveSigningPublicKey('pd-key', pdKeys.publicKeyHex)
    ;(globalThis as Record<string, unknown>).__RONDO_TRUST_MANIFEST_JSON__ = JSON.stringify({
      version: 1,
      publicKeys: { 'pd-key': pdKeys.publicKeyHex },
      allowedEnvironments: ['JPD920'],
    })
    try {
      const archived = signStackSpecEd25519(SPEC, {
        privateKeyHex: pdKeys.privateKeyHex,
        keyId: 'pd-key',
        version: '1.0.0',
        environment: 'JPD920',
        signedAt: '2026-12-01T00:00:00.000Z',
      })
      backend.media.set(`${SPEC.meta.id}_v1.0.0`, JSON.stringify(archived))
      const { container, root } = mountWizard(SPEC, 'JPD920', backend.client)
      findButton(container, 'PD (JPD920)').click()
      root.flush()

      // Signing is required for PD and rendered inline, so rollback must not hide behind a disclosure.
      expect(container.textContent).toContain('Signing key (required for production)')
      expect(container.textContent).not.toContain('rollback options')
      expect(container.querySelector('label[for="promo-rollback-version"]')?.textContent).toContain(
        'Version to restore',
      )
      expect(input(container, '#promo-rollback-version').value).toBe('')
      setInput(container, '#promo-version', '9.9.9')
      root.flush()
      expect(input(container, '#promo-rollback-version').value).toBe('')
      expect(liveLine(container)).toBe('Currently live: not read yet')
      expect(findButton(container, 'Roll back PD').disabled).toBe(true)

      findButton(container, 'Evaluate plan').click()
      await vi.waitFor(() => {
        root.flush()
        expect(liveLine(container)).toBe('Currently live: no published version')
      })
      setInput(container, '#promo-rollback-version', '1.0.0')
      root.flush()
      expect(container.textContent).toContain('restores v1.0.0')
      expect(findButton(container, 'Roll back PD').disabled).toBe(true)
      setInput(container, '#promo-rollback-reason', 'Pick quantity regression')
      root.flush()
      expect(findButton(container, 'Roll back PD').disabled).toBe(false)

      findButton(container, 'Roll back PD').click()
      root.flush()
      expect(container.textContent).toContain('to version 1.0.0')
      // Clearing the reason while the confirmation is open must not let the rollback through.
      setInput(container, '#promo-rollback-reason', ' ')
      root.flush()
      expect(findButton(container, 'Confirm rollback').disabled).toBe(true)
      setInput(container, '#promo-rollback-reason', 'Pick quantity regression')
      root.flush()
      findButton(container, 'Confirm rollback').click()
      await vi.waitFor(() => {
        const rollbackCall = backend.calls.find(
          (call) => call.orchestration === DEFAULT_STACK_CATALOG_CONFIG.rollbackOrchestration,
        )
        expect(readInputs(rollbackCall ?? {})).toMatchObject({
          TARGET_VERSION: '1.0.0',
          REASON: 'Pick quantity regression',
        })
      })
    } finally {
      delete (globalThis as Record<string, unknown>).__RONDO_TRUST_MANIFEST_JSON__
    }
  })

  it('reads the live catalog version, restores the chosen one, and then reports it as live', async () => {
    const backend = createBackend()
    backend.media.set(SPEC.meta.id, JSON.stringify(SPEC))
    backend.media.set(`${SPEC.meta.id}_v1.0.0`, JSON.stringify(SPEC))
    backend.rows.set(SPEC.meta.id, '2.0.0')
    const { container, root } = mountWizard(SPEC, 'JPY920', backend.client)
    findButton(container, 'Evaluate plan').click()
    await vi.waitFor(() => {
      root.flush()
      expect(liveLine(container)).toBe('Currently live: v2.0.0')
    })
    expect(suggestions(container, '#promo-rollback-version')).toEqual(['2.0.0'])
    setInput(container, '#promo-rollback-version', '1.0.0')
    setInput(container, '#promo-rollback-reason', 'Pick quantity regression')
    root.flush()
    expect(container.textContent).toContain('Currently live: v2.0.0 → restores v1.0.0')
    findButton(container, 'Roll back PY').click()
    root.flush()
    findButton(container, 'Confirm rollback').click()
    await vi.waitFor(() => {
      root.flush()
      expect(container.textContent).toContain('Restored version 1.0.0')
    })
    expect(container.textContent).toContain('Currently live: v1.0.0')
    // The version that was live before stays on offer next to the one that is live now.
    expect(suggestions(container, '#promo-rollback-version')).toEqual(['2.0.0', '1.0.0'])
  })

  it('puts the rollback card after the plan and says to evaluate first while nothing is reviewed', async () => {
    const backend = createBackend()
    backend.rows.set(SPEC.meta.id, '2.0.0')
    const { container, root } = mountWizard(SPEC, 'JPY920', backend.client)
    const hint = 'Evaluate plan first to verify what is live'
    expect(container.textContent).toContain(hint)
    expect(suggestions(container, '#promo-rollback-version')).toEqual([])
    // The button waits for a review, and the hint beside it says what to do first.
    setInput(container, '#promo-rollback-version', '1.0.0')
    setInput(container, '#promo-rollback-reason', 'Pick quantity regression')
    root.flush()
    expect(findButton(container, 'Roll back PY').disabled).toBe(true)
    expect(findButton(container, 'Roll back PY').parentElement?.textContent).toContain(hint)

    findButton(container, 'Evaluate plan').click()
    await vi.waitFor(() => {
      root.flush()
      expect(container.textContent).toContain('Promotion plan for')
    })
    expect(container.textContent).not.toContain(hint)
    expect(findButton(container, 'Roll back PY').disabled).toBe(false)
    const planTitle = [...container.querySelectorAll('strong')].find((el) =>
      el.textContent?.startsWith('Promotion plan for'),
    )
    expect(follows(planTitle ?? null, container.querySelector('#promo-rollback-version'))).toBe(
      true,
    )
    expect(follows(planTitle ?? null, findButton(container, 'Roll back PY'))).toBe(true)
  })

  it('switching the target drops version suggestions read from the previous environment', async () => {
    const backend = createBackend()
    backend.rows.set(SPEC.meta.id, '2.0.0')
    const { container, root } = mountWizard(SPEC, 'JPY920', backend.client)
    findButton(container, 'Evaluate plan').click()
    await vi.waitFor(() => {
      root.flush()
      expect(suggestions(container, '#promo-rollback-version')).toEqual(['2.0.0'])
    })
    findButton(container, 'PD (JPD920)').click()
    root.flush()
    expect(suggestions(container, '#promo-rollback-version')).toEqual([])
  })

  it('reports a promoted version as the live one', async () => {
    const backend = createBackend()
    const { container, root } = mountWizard(SPEC, 'JDV920', backend.client)
    findButton(container, 'DV (JDV920)').click()
    root.flush()
    setInput(container, '#promo-version', '3.1.0')
    root.flush()
    findButton(container, 'Evaluate plan').click()
    await vi.waitFor(() => {
      root.flush()
      expect(container.textContent).toContain('Currently live: no published version')
    })
    findButton(container, 'Promote to DV').click()
    await vi.waitFor(() => {
      root.flush()
      expect(container.textContent).toContain('Promoted Governed Stack v3.1.0')
    })
    expect(container.textContent).toContain('Currently live: v3.1.0')
    expect(container.textContent).not.toContain('Rollout')
  })
})

describe('Wave UI-4a acceptance 2: PY and PD need change notes and CNC review', () => {
  it('disables Promote with an inline "Needs" reason until notes are entered and review is confirmed', async () => {
    const backend = createBackend()
    const { container, root } = mountWizard(SPEC, 'JPY920', backend.client)
    findButton(container, 'Evaluate plan').click()
    await vi.waitFor(() => {
      root.flush()
      expect(container.textContent).toContain('Enter change notes before promoting to JPY920.')
    })
    expect(container.textContent).toContain(
      'Confirm peer / CNC review for JPY920 before promoting.',
    )
    expect(badge(container, 'Blocked')).not.toBeNull()

    const promote = findButton(container, 'Promote to PY')
    expect(promote.disabled).toBe(true)
    const needs = container.querySelector(`#${promote.getAttribute('aria-describedby')}`)
    expect(needs?.textContent).toBe('Needs: change notes, CNC review')
    expect(promote.parentElement?.contains(needs ?? null)).toBe(true)

    setInput(container, '#promo-notes', 'Verified SO 1042 in JPY920')
    root.flush()
    expect(container.textContent).toContain('Needs: CNC review')
    expect(findButton(container, 'Promote to PY').disabled).toBe(true)

    const review = input(container, '#promo-cnc-review')
    expect(review.closest('label')?.textContent).toContain('Peer / CNC review completed for JPY920')
    review.click()
    root.flush()
    expect(container.textContent).not.toContain('Needs:')
    expect(findButton(container, 'Promote to PY').disabled).toBe(false)

    findButton(container, 'Promote to PY').click()
    await vi.waitFor(() => {
      root.flush()
      expect(container.textContent).toContain('Promoted Governed Stack v1.0.0')
    })
  })

  it('does not ask Development for review, and drops a review confirmation when the target changes', () => {
    const { container, root } = mountWizard(SPEC, 'JPY920', createBackend().client)
    input(container, '#promo-cnc-review').click()
    root.flush()
    expect(input(container, '#promo-cnc-review').checked).toBe(true)

    findButton(container, 'PD (JPD920)').click()
    root.flush()
    expect(input(container, '#promo-cnc-review').checked).toBe(false)
    expect(container.textContent).toContain('Peer / CNC review completed for JPD920')

    findButton(container, 'DV (JDV920)').click()
    root.flush()
    expect(container.querySelector('#promo-cnc-review')).toBeNull()
    // Development asks for no notes or review; only the plan evaluation is still owed.
    expect(needsFor(container, 'Promote to DV')).toBe('Needs: plan evaluation')
  })

  it('lists the signing key ID, signing key and plan evaluation Production still needs', async () => {
    const backend = createBackend()
    const { container, root } = mountWizard(SPEC, 'JPD920', backend.client)
    findButton(container, 'PD (JPD920)').click()
    root.flush()
    expect(needsFor(container, 'Promote to PD')).toBe(
      'Needs: change notes, CNC review, signing key ID, signing key, plan evaluation',
    )
    setInput(container, '#promo-notes', 'Verified SO 1042 in JPD920')
    input(container, '#promo-cnc-review').click()
    setInput(container, '#promo-signing-key-id', 'pd-key')
    root.flush()
    expect(needsFor(container, 'Promote to PD')).toBe('Needs: signing key, plan evaluation')
    findButton(container, 'Generate signing key pair').click()
    root.flush()
    expect(needsFor(container, 'Promote to PD')).toBe('Needs: plan evaluation')
    expect(findButton(container, 'Promote to PD').disabled).toBe(true)
    findButton(container, 'Evaluate plan').click()
    await vi.waitFor(() => {
      root.flush()
      expect(needsFor(container, 'Promote to PD')).toBe('')
    })
    expect(findButton(container, 'Promote to PD').disabled).toBe(false)
    // PY does not require a signature, so it never asks for the key.
    findButton(container, 'PY (JPY920)').click()
    root.flush()
    expect(needsFor(container, 'Promote to PY')).toBe('Needs: CNC review, plan evaluation')
  })
})

describe('Wave UI-4a acceptance 3: the plan summary is honest about risk', () => {
  async function evaluate(spec: StackSpec, live: StackSpec | undefined) {
    const backend = createBackend()
    if (live !== undefined) {
      backend.media.set(spec.meta.id, JSON.stringify(live))
    }
    const mounted = mountWizard(spec, 'JPY920', backend.client)
    setInput(mounted.container, '#promo-notes', 'Verified SO 1042 in JPY920')
    input(mounted.container, '#promo-cnc-review').click()
    mounted.root.flush()
    findButton(mounted.container, 'Evaluate plan').click()
    await vi.waitFor(() => {
      mounted.root.flush()
      expect(mounted.container.textContent).toContain('Promotion plan for')
    })
    return mounted
  }

  it('uses a warning pill, not green "Ready to promote", for a high-risk unsigned write app', async () => {
    const { container } = await evaluate(WRITE_SPEC, undefined)
    // Each fact is its own pill beside the readiness badge, not one long joined label.
    expect(badge(container, 'No blockers · High risk · Writes JDE · Unsigned')).toBeNull()
    const labels = ['No blockers', 'High risk', 'Writes JDE · 1', 'Unsigned']
    for (const label of labels) {
      expect(badge(container, label)?.getAttribute('style')).toContain(tone.warning.bg)
    }
    const pills = badge(container, 'No blockers')?.parentElement
    const titles = [...(pills?.querySelectorAll<HTMLElement>('span[title]') ?? [])]
    expect(titles.map((el) => el.title)).toEqual(labels)
    expect(pills?.textContent).toBe(labels.join(''))
    expect(pills?.parentElement?.textContent).toContain('Promotion plan for')
    expect(container.textContent).not.toContain('Ready to promote')
    // No handheld target on this Stack, so there is no rollout to report.
    expect(container.textContent).not.toContain('Rollout')
  })

  it('uses a warning pill for an unsigned low-risk plan and reports rollout only for handheld Stacks', async () => {
    const handheld: StackSpec = { ...SPEC, meta: { ...SPEC.meta, targets: ['e1', 'android'] } }
    const { container } = await evaluate(handheld, undefined)
    expect(badge(container, 'No blockers')?.getAttribute('style')).toContain(tone.warning.bg)
    expect(badge(container, 'Unsigned')?.getAttribute('style')).toContain(tone.warning.bg)
    expect(badge(container, 'No blockers')?.parentElement?.textContent).toBe(
      ['No blockers', 'Unsigned'].join(''),
    )
    expect(badge(container, 'High risk')).toBeNull()
    expect(container.querySelector('span[title^="Writes JDE"]')).toBeNull()
    expect(container.textContent).toContain('Rollout: 25%')
  })

  it('colors diff badges by kind, flags writes with a separate chip, and counts hidden changes', async () => {
    const card = (id: string) => ({ id, title: `Card ${id}`, blocks: [] })
    const live: StackSpec = { ...SPEC, cards: [...SPEC.cards, card('gone')] }
    const next: StackSpec = {
      ...WRITE_SPEC,
      cards: [
        {
          id: 'main',
          title: 'Main',
          blocks: [{ kind: 'section', id: 's', title: 'S', blocks: [] }],
        },
        ...['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'].map(card),
      ],
    }
    const { container } = await evaluate(next, live)
    // 1 write orchestration + 1 changed card + 8 added cards + 1 removed card = 11 entries.
    const added = [...container.querySelectorAll<HTMLElement>('span[title="Added"]')]
    expect(added.length).toBe(7)
    expect(added[0]?.getAttribute('style')).toContain(tone.success.bg)
    expect(badge(container, 'Changed')?.getAttribute('style')).toContain(tone.info.bg)
    const writes = [...container.querySelectorAll<HTMLElement>('span[title="Writes JDE"]')]
    expect(writes.length).toBe(1)
    expect(writes[0]?.getAttribute('style')).toContain(tone.warning.bg)
    expect(writes[0]?.parentElement?.textContent).toContain('Release hold')
    expect(container.textContent).toContain('+3 more changes')
  })

  it('shows "+1 more change" in the singular and red badges for removed items', async () => {
    const card = (id: string) => ({ id, title: `Card ${id}`, blocks: [] })
    const live: StackSpec = {
      ...SPEC,
      cards: [...SPEC.cards, ...['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i'].map(card)],
    }
    const { container } = await evaluate(SPEC, live)
    const removed = [...container.querySelectorAll<HTMLElement>('span[title="Removed"]')]
    expect(removed.length).toBe(8)
    expect(removed[0]?.getAttribute('style')).toContain(tone.danger.bg)
    expect(container.textContent).toContain('+1 more change')
    expect(container.textContent).not.toContain('more changes')
    expect(container.querySelector('span[title="Writes JDE"]')).toBeNull()
  })

  it('requires a danger acknowledgement before replacing a live app with a different title', async () => {
    const live: StackSpec = { ...SPEC, meta: { ...SPEC.meta, title: 'Credit Holds' } }
    const { container, root } = await evaluate(SPEC, live)
    expect(container.textContent).toContain('This replaces live app "Credit Holds" (gov-stack)')
    expect(badge(container, 'Blocked')).not.toBeNull()
    expect(badge(container, 'Blocked')?.getAttribute('style')).toContain(tone.danger.bg)
    expect(badge(container, 'Blocked')?.parentElement?.textContent).toBe(
      ['Blocked', 'Unsigned'].join(''),
    )
    expect(container.textContent).toContain('Needs: live app acknowledgement')
    expect(findButton(container, 'Promote to PY').disabled).toBe(true)

    const acknowledge = input(container, '#promo-replace-live')
    expect(acknowledge.closest('[role="alert"]')).not.toBeNull()
    acknowledge.click()
    root.flush()
    expect(container.textContent).not.toContain('Needs:')
    findButton(container, 'Promote to PY').click()
    await vi.waitFor(() => {
      root.flush()
      expect(container.textContent).toContain('Promoted Governed Stack v1.0.0')
    })
  })
})

describe('Wave UI-4a acceptance 4: the wizard speaks JDE and tucks Git and keys away', () => {
  it('names the orchestration, tables and Mode B route that a promotion touches', () => {
    const { container } = mountWizard(SPEC, 'JPY920', createBackend().client)
    const banner = impactBanner(container)
    expect(banner?.getAttribute('style')).toContain(tone.info.bg)
    const text = banner?.textContent ?? ''
    expect(text).toContain('What this changes in JDE')
    for (const name of ['E1STACKS_ORCH_PUBLISH in JPY920', 'F55STACKS', 'F00950 / F00950W']) {
      expect(text).toContain(name)
    }
    expect(text).toContain(
      'Classic Page .zip files are not sent from this dialog: build one in Export / Deploy, then upload it in OMW Web (P98220W / P98220U).',
    )
    expect(text).not.toContain('Mode B')
  })

  it('says "live app", not "live Stack", and uses no native disclosure triangle on open', () => {
    const { container } = mountWizard(SPEC, 'JPY920', createBackend().client)
    expect(container.textContent).toContain('Review the live app before promoting')
    expect(container.textContent).toContain('Evaluate the plan to review the live app first.')
    expect(container.textContent).not.toMatch(/(?:live|this) Stack/)
    expect(container.querySelector('details, summary')).toBeNull()
  })

  it('reports an unreadable live app in app wording', async () => {
    const { client } = createFakeOrchestrationClient(() => {
      throw new Error('AIS is down')
    })
    const { container, root } = mountWizard(SPEC, 'JPY920', client)
    findButton(container, 'Evaluate plan').click()
    await vi.waitFor(() => {
      root.flush()
      expect(container.textContent).toContain('Could not read the live app')
    })
    expect(container.textContent).not.toContain('Could not read live Stack')
  })

  it('keeps failure details behind a chevron summary instead of a bare native triangle', async () => {
    const e1: EnterpriseOne = {
      user: { userId: 'CNC_ADMIN', environment: 'JPY920' },
      client: createBackend().client,
    }
    const { container, root } = mount(
      <PromotionWizardModal
        enterpriseOne={e1}
        spec={SPEC}
        targetClientFactory={() => Promise.reject(new Error('AIS refused the session'))}
        onClose={() => undefined}
      />,
    )
    setInput(container, '#promo-ais-url', 'https://ais.example.com')
    root.flush()
    setInput(container, '#promo-target-user', 'CNC_ADMIN')
    setInput(container, '#promo-target-pass', 'not-a-real-password')
    root.flush()
    findButton(container, 'Connect and compare versions').click()
    await vi.waitFor(() => {
      root.flush()
      expect(container.textContent).toContain('Could not connect to the target environment')
    })
    const details = must(container.querySelector('details'), 'failure details')
    const summary = must(details.querySelector('summary'), 'details summary')
    expect(summary.textContent).toBe('View details')
    expect(summary.querySelector('svg')).not.toBeNull()
    expect(details.textContent).toContain('AIS refused the session')
    expect(stylesFor(details)).toContain('rotate(90deg)')
  })

  it('top-aligns paired fields and suggests a JDE apps repository name', () => {
    const { container, root } = mountWizard(SPEC, 'JPY920', createBackend().client)
    const grid = container.querySelector('label[for="promo-version"]')?.parentElement?.parentElement
    expect(stylesFor(grid)).toContain('align-items: start')
    findButton(container, 'Advanced: Git handoff').click()
    root.flush()
    findButton(container, 'Open pull request').click()
    root.flush()
    expect(container.textContent).toContain('Example: org/jde-apps')
    expect(container.textContent).not.toContain('e1-stacks')
  })

  it('keeps Git JSON and pull request actions in a collapsed section below the plan', async () => {
    const { container, root } = mountWizard(SPEC, 'JDV920', createBackend().client)
    findButton(container, 'DV (JDV920)').click()
    root.flush()
    findButton(container, 'Evaluate plan').click()
    await vi.waitFor(() => {
      root.flush()
      expect(container.textContent).toContain('Promotion plan for')
    })
    // A ghost button with a chevron opens the section; there is no native disclosure triangle.
    expect(container.querySelector('summary')).toBeNull()
    const toggle = findButton(container, 'Advanced: Git handoff')
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(toggle.querySelector('svg')).not.toBeNull()
    expect(container.textContent).not.toContain('Copy Git JSON')
    expect(container.textContent).not.toContain('Open pull request')
    toggle.click()
    root.flush()
    expect(findButton(container, 'Advanced: Git handoff').getAttribute('aria-expanded')).toBe(
      'true',
    )
    const git = toggle.parentElement as HTMLElement
    expect(git.contains(findButton(container, 'Copy Git JSON'))).toBe(true)
    expect(git.contains(findButton(container, 'Open pull request'))).toBe(true)
    const footer = findButton(container, 'Evaluate plan').parentElement?.parentElement
    expect(footer?.textContent).not.toContain('Git')
    expect(footer?.textContent).not.toContain('pull request')
    const planTitle = [...container.querySelectorAll('strong')].find((el) =>
      el.textContent?.startsWith('Promotion plan for'),
    )
    expect(follows(planTitle ?? null, git)).toBe(true)

    findButton(git, 'Open pull request').click()
    root.flush()
    expect(git.querySelector('#promo-git-token')).not.toBeNull()

    findButton(container, 'Advanced: Git handoff').click()
    root.flush()
    expect(container.textContent).not.toContain('Copy Git JSON')
    expect(container.querySelector('#promo-git-token')).toBeNull()
  })

  it('masks a generated private key behind the key custodian disclosure until revealed', () => {
    const { container, root } = mountWizard(SPEC, 'JPD920', createBackend().client)
    findButton(container, 'PD (JPD920)').click()
    root.flush()
    findButton(container, 'Generate signing key pair').click()
    root.flush()

    expect(container.querySelector('#promo-generated-private-key')).toBeNull()
    expect(container.textContent).toContain('Public key (configure on players)')
    const custodian = findButton(container, 'I am the key custodian')
    expect(custodian.getAttribute('aria-expanded')).toBe('false')
    custodian.click()
    root.flush()
    expect(findButton(container, 'I am the key custodian').getAttribute('aria-expanded')).toBe(
      'true',
    )
    const key = input(container, '#promo-generated-private-key')
    expect(key.type).toBe('password')
    expect(key.value).toMatch(/^[0-9a-f]{64}$/)

    findButton(container, 'Reveal private key').click()
    root.flush()
    expect(input(container, '#promo-generated-private-key').type).toBe('text')
    findButton(container, 'Hide private key').click()
    root.flush()
    expect(input(container, '#promo-generated-private-key').type).toBe('password')

    // A new key pair starts closed and masked again.
    findButton(container, 'Generate signing key pair').click()
    root.flush()
    expect(container.querySelector('#promo-generated-private-key')).toBeNull()
  })
})

describe('Wave UI-4a acceptance 5: Quick Publish compares against JDE in plain words', () => {
  function mountPublish(
    spec: StackSpec,
    client: EnterpriseOne['client'],
    environment = 'JDV920',
    roles?: readonly string[],
  ) {
    const e1: EnterpriseOne = { user: { userId: 'DEV_BA', environment, roles }, client }
    return mount(<PublishPlayerModal spec={spec} enterpriseOne={e1} onClose={() => undefined} />)
  }
  const diffCard = (container: HTMLElement) =>
    container.querySelector('[aria-label="Changes in this release"]')

  it('diffs the draft against the live JDE revision, ignoring an older local snapshot', async () => {
    const backend = createBackend()
    backend.media.set(SPEC.meta.id, JSON.stringify(SPEC))
    const draft: StackSpec = {
      ...SPEC,
      cards: [...SPEC.cards, { id: 'extra', title: 'Extra', blocks: [] }],
    }
    saveSnapshot(draft, 'Yesterday')
    const { container, root } = mountPublish(draft, backend.client)
    await settle()
    root.flush()
    expect(diffCard(container)?.textContent).toContain('Compared with the live JDV920 revision')
    expect(diffCard(container)?.textContent).toContain('Extra')
    expect(diffCard(container)?.textContent).toContain('New card with 0 blocks')
    expect(diffCard(container)?.textContent).not.toContain('local snapshot')
  })

  it('calls a Stack that is not in JDE yet a first release', async () => {
    const { container, root } = mountPublish(SPEC, createBackend().client)
    await settle()
    root.flush()
    expect(diffCard(container)?.textContent).toContain(
      'Compared with nothing published to JDV920 (first release)',
    )
    expect(diffCard(container)?.textContent).toContain('Initial release (1 card, 0 orchestrations)')
  })

  it('labels the local fallback as not JDE while the live revision is unavailable', async () => {
    const client = createFakeOrchestrationClient(() => new Promise(() => undefined)).client
    saveSnapshot(SPEC, 'Baseline A')
    const { container, root } = mountPublish(SPEC, client)
    await settle()
    root.flush()
    expect(diffCard(container)?.textContent).toContain(
      'Compared with local snapshot "Baseline A" (not JDE)',
    )
    expect(diffCard(container)?.textContent).toContain('No differences.')
  })

  it('says when there is no local snapshot to fall back to', async () => {
    const client = createFakeOrchestrationClient(() => new Promise(() => undefined)).client
    const { container, root } = mountPublish(SPEC, client)
    await settle()
    root.flush()
    expect(diffCard(container)?.textContent).toContain(
      'Compared with local snapshot (none saved) (not JDE)',
    )
  })

  it('leaves Role empty for a write app and blocks publishing until a role is entered', async () => {
    const backend = createBackend()
    const { container, root } = mountPublish(WRITE_SPEC, backend.client)
    await settle()
    root.flush()
    expect(input(container, '#publish-role').value).toBe('')
    expect(container.textContent).toContain('Apps that write to JDE do not default to *ALL.')
    setInput(container, '#publish-version', '1.0.0')
    setInput(container, '#publish-notes', 'Verified SO 1042')
    root.flush()
    expect(findButton(container, 'Publish to JDV920').disabled).toBe(true)
    setInput(container, '#publish-role', 'CREDIT_MGR')
    root.flush()
    expect(findButton(container, 'Publish to JDV920').disabled).toBe(false)

    findButton(container, 'Publish to JDV920').click()
    await vi.waitFor(() => {
      root.flush()
      expect(container.textContent).toContain('Promoted "Governed Stack" to JDV920')
    })
    const publishCall = backend.calls.find(
      (call) => call.orchestration === DEFAULT_STACK_CATALOG_CONFIG.publishOrchestration,
    )
    expect(readInputs(publishCall ?? {})['ROLE']).toBe('CREDIT_MGR')
  })

  it('titles the dialog "Publish to Rondo Player" and shows the shared JDE impact banner', async () => {
    const { container, root } = mountPublish(SPEC, createBackend().client)
    await settle()
    root.flush()
    expect(container.querySelector('dialog h2')?.textContent).toBe('Publish to Rondo Player')
    const banner = impactBanner(container)
    expect(banner?.getAttribute('style')).toContain(tone.info.bg)
    const wizard = mountWizard(SPEC, 'JDV920', createBackend().client)
    findButton(wizard.container, 'DV (JDV920)').click()
    wizard.root.flush()
    expect(banner?.textContent).toBe(impactBanner(wizard.container)?.textContent)
    for (const name of ['E1STACKS_ORCH_PUBLISH in JDV920', 'F55STACKS', 'F00950W', 'P98220W']) {
      expect(banner?.textContent).toContain(name)
    }
    expect(banner?.textContent).toContain('P98220U')
    expect(banner?.textContent).toContain('Export / Deploy')
  })

  it('opens the orchestration settings from a chevron button instead of a native disclosure', async () => {
    const { container, root } = mountPublish(SPEC, createBackend().client)
    await settle()
    root.flush()
    expect(container.querySelector('details, summary')).toBeNull()
    const toggle = findButton(container, 'Advanced: orchestration settings')
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(toggle.querySelector('svg')).not.toBeNull()
    expect(container.querySelector('#publish-orch')).toBeNull()
    toggle.click()
    root.flush()
    expect(
      findButton(container, 'Advanced: orchestration settings').getAttribute('aria-expanded'),
    ).toBe('true')
    expect(input(container, '#publish-orch').value).toBe('E1STACKS_ORCH_PUBLISH')
    // The banner names whichever orchestration the publish will call.
    setInput(container, '#publish-orch', 'ORCH_CUSTOM_PUBLISH')
    root.flush()
    expect(impactBanner(container)?.textContent).toContain('ORCH_CUSTOM_PUBLISH in JDV920')
  })

  it('says "live app" while the live review is pending and when it cannot be read', async () => {
    const pending = createFakeOrchestrationClient(() => new Promise(() => undefined)).client
    const first = mountPublish(SPEC, pending)
    await settle()
    first.root.flush()
    expect(first.container.textContent).toContain(
      'Quick Publish waits for the live app review to finish',
    )
    expect(needsFor(first.container, 'Publish to JDV920')).toBe('Needs: live app review')

    const failing = createFakeOrchestrationClient(() => {
      throw new Error('AIS is down')
    }).client
    const second = mountPublish(SPEC, failing)
    await vi.waitFor(() => {
      second.root.flush()
      expect(second.container.textContent).toContain(
        'Could not read the live app before publishing: ',
      )
    })
    expect(second.container.textContent).not.toContain('Could not read the live Stack')
  })

  it('defaults the release version and explains a disabled Promote with "Needs:"', async () => {
    const backend = createBackend()
    const { container, root } = mountPublish(WRITE_SPEC, backend.client)
    await settle()
    root.flush()
    expect(input(container, '#publish-version').value).toBe('1.0.0')
    expect(container.textContent).not.toContain('Release version required')
    expect(findButton(container, 'Publish to JDV920').disabled).toBe(true)
    expect(needsFor(container, 'Publish to JDV920')).toBe('Needs: change notes, target role')
    const needs = container.querySelector('#publish-needs')
    expect(findButton(container, 'Publish to JDV920').parentElement?.contains(needs)).toBe(true)

    setInput(container, '#publish-version', ' ')
    setInput(container, '#publish-notes', 'Verified SO 1042')
    root.flush()
    expect(needsFor(container, 'Publish to JDV920')).toBe('Needs: release version, target role')
    setInput(container, '#publish-version', '1.2.0')
    setInput(container, '#publish-role', 'CREDIT_MGR')
    root.flush()
    expect(needsFor(container, 'Publish to JDV920')).toBe('')
    expect(findButton(container, 'Publish to JDV920').disabled).toBe(false)
  })

  it('lists the notes, CNC review and signing key Production still needs', async () => {
    const { container, root } = mountPublish(SPEC, createBackend().client, 'JPD920')
    await settle()
    root.flush()
    const needs = () => needsFor(container, 'Publish to JPD920')
    expect(needs()).toBe('Needs: change notes, CNC review, signing key')
    // A key ID alone is not a signing key: the private key is still owed.
    setInput(container, '#publish-signing-key-id', 'pd-key')
    setInput(container, '#publish-notes', 'Verified SO 1042 in JPD920')
    root.flush()
    expect(needs()).toBe('Needs: CNC review, signing key')
    findButton(container, 'Generate signing key pair').click()
    ;(container.querySelector('#publish-cnc-signoff') as HTMLElement).click()
    root.flush()
    expect(needs()).toBe('')
    expect(findButton(container, 'Publish to JPD920').disabled).toBe(false)
  })

  it('names preflight errors as a need when the Stack does not pass preflight', async () => {
    const broken: StackSpec = { ...SPEC, initialCard: 'missing-card' }
    const { container, root } = mountPublish(broken, createBackend().client)
    await settle()
    root.flush()
    expect(container.textContent).toMatch(/Fix \d+ preflight errors? before promoting/)
    expect(needsFor(container, 'Publish to JDV920')).toBe('Needs: preflight fixes')
  })

  it("suggests the signed-in user's loaded JDE roles for the target role and still takes another", async () => {
    const backend = createBackend()
    const roles = ['CREDIT_MGR', 'AR_CLERK']
    const { container, root } = mountPublish(WRITE_SPEC, backend.client, 'JDV920', roles)
    await settle()
    root.flush()
    expect(container.querySelector('label[for="publish-role"]')?.textContent).toBe(
      'Target EnterpriseOne role',
    )
    expect(suggestions(container, '#publish-role')).toEqual(roles)
    expect(input(container, '#publish-role').getAttribute('aria-describedby')).toBe(
      'publish-role-hint',
    )
    setInput(container, '#publish-notes', 'Verified SO 1042')
    setInput(container, '#publish-role', 'AP_SUPER')
    root.flush()
    findButton(container, 'Publish to JDV920').click()
    await vi.waitFor(() => {
      root.flush()
      expect(container.textContent).toContain('Promoted "Governed Stack" to JDV920')
    })
    const publishCall = backend.calls.find(
      (call) => call.orchestration === DEFAULT_STACK_CATALOG_CONFIG.publishOrchestration,
    )
    expect(readInputs(publishCall ?? {})['ROLE']).toBe('AP_SUPER')
    expect(readInputs(publishCall ?? {})['VERSION']).toBe('1.0.0')
  })

  it('offers no role suggestions when the session has loaded no roles', async () => {
    const { container, root } = mountPublish(SPEC, createBackend().client)
    await settle()
    root.flush()
    expect(suggestions(container, '#publish-role')).toEqual([])
  })

  it('colors live diff rows by kind with fixed-width badges and flags writes separately', async () => {
    const backend = createBackend()
    const live: StackSpec = {
      ...SPEC,
      cards: [...SPEC.cards, { id: 'gone', title: 'Gone', blocks: [] }],
    }
    backend.media.set(SPEC.meta.id, JSON.stringify(live))
    const draft: StackSpec = {
      ...WRITE_SPEC,
      cards: [
        {
          id: 'main',
          title: 'Main',
          blocks: [{ kind: 'section', id: 's', title: 'S', blocks: [] }],
        },
        { id: 'extra', title: 'Extra', blocks: [] },
      ],
    }
    const { container, root } = mountPublish(draft, backend.client)
    await settle()
    root.flush()
    const card = must(diffCard(container), 'diff card')
    const kind = (label: string) =>
      must(card.querySelector<HTMLElement>(`span[title="${label}"]`), `${label} badge`)
    expect(kind('Added').getAttribute('style')).toContain(tone.success.bg)
    expect(kind('Removed').getAttribute('style')).toContain(tone.danger.bg)
    expect(kind('Changed').getAttribute('style')).toContain(tone.info.bg)
    expect(stylesFor(kind('Added').parentElement)).toContain('min-width: 76px')
    expect(stylesFor(card.querySelector('ul'))).toContain('max-height: 240px')
    const writes = [...card.querySelectorAll<HTMLElement>('span[title="Writes JDE"]')]
    expect(writes.length).toBe(1)
    expect(must(writes[0], 'write flag').getAttribute('style')).toContain(tone.warning.bg)
    expect(must(writes[0], 'write flag').parentElement?.textContent).toContain('Release hold')
    // The raw lower-case kind is no longer shown as its own uniform pill.
    const spanTexts = [...card.querySelectorAll('span')].map((el) => el.textContent)
    expect(spanTexts.filter((text) => /^(?:added|removed|changed)$/.test(text))).toEqual([])
  })

  it('keeps *ALL as the default role for a read-only app', async () => {
    const { container, root } = mountPublish(SPEC, createBackend().client)
    await settle()
    root.flush()
    expect(input(container, '#publish-role').value).toBe('*ALL')
  })

  it('puts change notes and CNC review above signing and drops jargon and the CaféOne link', async () => {
    const { container, root } = mountPublish(SPEC, createBackend().client, 'JPY920')
    await settle()
    root.flush()
    const signing = container.querySelector('#publish-signing-key-id')
    expect(follows(container.querySelector('#publish-notes'), signing)).toBe(true)
    expect(follows(container.querySelector('#publish-cnc-signoff'), signing)).toBe(true)

    setInput(container, '#publish-version', '')
    root.flush()
    expect(container.textContent).toContain('Release version required')
    expect(container.textContent).not.toMatch(/archive key|semantic (?:changes|diff)/i)
    expect(container.querySelector('[aria-label*="semantic"]')).toBeNull()
    expect(container.textContent).toContain('each release is stored in JDE under its own version')
    expect(container.textContent).toContain('Review what this release changes in JD Edwards')
    expect(container.textContent).not.toContain('CaféOne')
    expect(findButton(container, 'Copy CNC review sheet')).not.toBeNull()
  })
})

describe('Wave UI-4a acceptance 6: Export is honest about what has been verified', () => {
  const ZIP: ExportHandoffResult = {
    kind: 'zip',
    filename: 'gov-stack.zip',
    byteLength: 2048,
    files: ['home.html'],
    warnings: [],
  }
  function mountExport(result?: ExportHandoffResult, warnings?: ExportHandoffResult['warnings']) {
    return mount(
      <ExportHandoffModal
        spec={SPEC}
        result={result}
        warnings={warnings}
        onRedownloadZip={() => undefined}
        onDownloadJson={() => undefined}
        onClose={() => undefined}
      />,
    )
  }

  it('reports checks and release progress instead of green "All safety checks passed"', () => {
    const { container } = mountExport()
    const status = badge(container, 'Checks passed')
    expect(status?.getAttribute('style')).toContain(tone.success.bg)
    expect(badge(container, '0/4 steps verified')?.getAttribute('style')).toContain(tone.neutral.bg)
    expect(container.textContent?.split('0/4')).toHaveLength(2)
    expect(container.textContent).not.toContain('Preflight passed')
    expect(container.textContent).not.toContain('All safety checks passed')
  })

  it('keeps the warning count and warning tone when preflight has warnings', () => {
    const warning = {
      code: 'UNKNOWN_SCRIPT',
      severity: 'warning',
      message: 'Check this',
      location: 'x',
    } as const
    const { container } = mountExport(undefined, [warning])
    expect(badge(container, '1 warning')?.getAttribute('style')).toContain(tone.warning.bg)
    expect(container.textContent).not.toContain('Checks passed')
    expect(container.textContent).not.toContain('Preflight passed')
  })

  it('turns the status green only after all four release steps are verified', () => {
    const { container, root } = mountExport()
    for (const id of ['rel-p982400', 'rel-p98220u', 'rel-security']) {
      input(container, `#${id}`).click()
      root.flush()
    }
    const partial = badge(container, '3/4 steps verified')
    expect(partial?.getAttribute('style')).toContain(tone.info.bg)
    input(container, '#rel-smoke').click()
    root.flush()
    const done = badge(container, '4/4 steps verified')
    expect(done?.getAttribute('style')).toContain(tone.success.bg)
    expect(container.textContent?.split('4/4')).toHaveLength(2)
    expect(badge(container, 'Checks passed')?.getAttribute('style')).toContain(tone.success.bg)
  })

  it('calls the pinned key a trusted signing key and writes headings and labels in sentence case', () => {
    const { container } = mountExport()
    expect(container.textContent).toContain('Classic Page trusted signing key (Ed25519)')
    expect(container.textContent).not.toMatch(/trust pins?/i)
    const labels = [...container.querySelectorAll('label')].map((el) => el.textContent)
    expect(labels).toEqual(
      expect.arrayContaining([
        'Trusted signing key ID',
        'Trusted Ed25519 public key',
        'Allowed JDE environments',
        'Classic Page UDO name',
        'Target E1 environment',
      ]),
    )
    expect(container.textContent).toContain('Classic Page release and UDO verification record')
    expect(container.textContent).toContain('CNC / UDO security review sheet')
  })

  it('names the trusted signing key when the key fields are incomplete', () => {
    const { container, root } = mountExport()
    setInput(container, '#export-trust-key-id', 'pd-key-2026')
    root.flush()
    findButton(container, 'Download Classic Page').click()
    root.flush()
    expect(container.textContent).toContain('Trusted signing key needs attention')
    expect(container.textContent).not.toMatch(/trust pins?/i)
  })

  it('seeds Allowed JDE environments from the release record target environment', () => {
    const first = mountExport()
    expect(input(first.container, '#export-trust-environments').value).toBe('JDV920')
    localStorage.setItem(
      `rondo.modeBRelease.${SPEC.meta.id}`,
      JSON.stringify({ udoName: 'E1P_GOV', targetEnv: 'JPY920' }),
    )
    const second = mountExport()
    expect(input(second.container, '#export-trust-environments').value).toBe('JPY920')
  })

  it('labels the download by what the last export really produced', () => {
    const zip = mountExport(ZIP)
    expect(findButton(zip.container, 'Download Classic Page').textContent).toBe(
      'Download Classic Page (.zip) again',
    )
    const json = mountExport({ ...ZIP, kind: 'json', filename: 'gov-stack.stack.json', files: [] })
    const labels = [...json.container.querySelectorAll('button')].map((el) => el.textContent)
    expect(labels).toContain('Download app JSON again (bake with CLI)')
    expect(labels.join('|')).not.toMatch(/\.zip|Stack package/)
  })

  it('names OMW Web and View Security consistently and makes OMW Manifest a secondary button', () => {
    const { container } = mountExport(ZIP)
    const omw = findButton(container, 'OMW Manifest')
    const close = [...container.querySelectorAll('button')].find(
      (el) => el.textContent?.trim() === 'Close',
    )
    expect(omw.className).toBe(close?.className)
    expect(omw.className).not.toBe(findButton(container, 'Source JSON').className)

    const text = container.textContent ?? ''
    expect(text).toContain('Open OMW Web (P98220W)')
    expect(text).toContain('Uploaded .zip in OMW Web (P98220W)')
    expect(text).toContain('UDO administration (P98220U)')
    expect(text).toContain('View Security (F00950W)')
    expect(text).not.toContain('P982400')
    expect(text).not.toContain('Manage Content')
  })
})

describe('Wave R3-4: Promote, Quick Publish and Export certify', () => {
  function iconPaths(scope: ParentNode | null | undefined): (string | null)[] {
    return [...(scope?.querySelectorAll('svg path') ?? [])].map((el) => el.getAttribute('d'))
  }
  function iconOf(name: IconName): (string | null)[] {
    const paths = iconPaths(mount(<Icon name={name} />).container)
    expect(paths.length).toBeGreaterThan(0)
    return paths
  }
  function mountPublish(spec: StackSpec, client: EnterpriseOne['client'], roles?: string[]) {
    const e1: EnterpriseOne = { user: { userId: 'DEV_BA', environment: 'JDV920', roles }, client }
    return mount(<PublishPlayerModal spec={spec} enterpriseOne={e1} onClose={() => undefined} />)
  }
  async function evaluated(spec: StackSpec, backend: ReturnType<typeof createBackend>) {
    const mounted = mountWizard(spec, 'JPY920', backend.client)
    setInput(mounted.container, '#promo-notes', 'Verified SO 1042 in JPY920')
    input(mounted.container, '#promo-cnc-review').click()
    mounted.root.flush()
    findButton(mounted.container, 'Evaluate plan').click()
    await vi.waitFor(() => {
      mounted.root.flush()
      expect(mounted.container.textContent).toContain('Promotion plan for')
    })
    return mounted
  }
  const card = (id: string) => ({ id, title: `Card ${id}`, blocks: [] })
  const LIVE: StackSpec = { ...SPEC, cards: [...SPEC.cards, card('gone')] }
  const DRAFT: StackSpec = {
    ...SPEC,
    cards: [
      {
        id: 'main',
        title: 'Main',
        blocks: [
          {
            kind: 'section',
            id: 's',
            title: 'S',
            blocks: [
              {
                kind: 'actions',
                id: 'go-new',
                buttons: [
                  { id: 'b-new', label: 'New', actions: [{ type: 'navigate', cardId: 'new' }] },
                ],
              },
            ],
          },
        ],
      },
      card('new'),
    ],
  }

  it('keeps both rollback buttons disabled and hides the restore target until the live app is reviewed', async () => {
    const backend = createBackend()
    backend.media.set(SPEC.meta.id, JSON.stringify(SPEC))
    backend.rows.set(SPEC.meta.id, '2.0.0')
    const { container, root } = mountWizard(SPEC, 'JPY920', backend.client)
    expect(liveLine(container)).toBe('Currently live: not read yet')
    setInput(container, '#promo-rollback-version', '1.0.0')
    setInput(container, '#promo-rollback-reason', 'Pick quantity regression')
    root.flush()
    expect(liveLine(container)).toBe('Currently live: not read yet → restores v1.0.0')
    const trigger = findButton(container, 'Roll back PY')
    expect(trigger.disabled).toBe(true)
    // Even with the confirmation forced open, the red button cannot be armed before a review.
    trigger.disabled = false
    trigger.click()
    root.flush()
    expect(findButton(container, 'Confirm rollback').disabled).toBe(true)

    findButton(container, 'Evaluate plan').click()
    await vi.waitFor(() => {
      root.flush()
      expect(liveLine(container)).toBe('Currently live: v2.0.0 → restores v1.0.0')
    })
    expect(findButton(container, 'Roll back PY').disabled).toBe(false)
    expect(findButton(container, 'Confirm rollback').disabled).toBe(false)
    setInput(container, '#promo-rollback-version', ' ')
    root.flush()
    expect(liveLine(container)).toBe('Currently live: v2.0.0')
  })

  it('says "Classic Page .zip files", not "Mode B", in the JDE impact banner of both dialogs', async () => {
    const wizard = mountWizard(SPEC, 'JPY920', createBackend().client)
    const publish = mountPublish(SPEC, createBackend().client)
    await settle()
    publish.root.flush()
    for (const { container } of [wizard, publish]) {
      const text = impactBanner(container)?.textContent ?? ''
      expect(text).toContain(
        'access to each service the app calls. Classic Page .zip files are not sent from this dialog: build one in Export / Deploy',
      )
      expect(text).not.toContain('Mode B')
    }
  })

  it('spaces the plan pills with a gap, keeps only new facts under them and gives each change kind its own icon', async () => {
    const backend = createBackend()
    backend.media.set(SPEC.meta.id, JSON.stringify(LIVE))
    const { container } = await evaluated(
      { ...DRAFT, orchestrations: WRITE_SPEC.orchestrations },
      backend,
    )
    const pills = must(badge(container, 'No blockers')?.parentElement, 'plan pills')
    // Only badges sit in the row, so a wrapped row never starts or ends on a stray separator.
    expect([...pills.childNodes].map((node) => (node as HTMLElement).title)).toEqual([
      'No blockers',
      'High risk',
      'Writes JDE · 1',
      'Unsigned',
    ])
    expect(stylesFor(pills)).toContain('gap: 6px')
    expect(stylesFor(pills)).toContain('flex-wrap: wrap')
    const text = container.textContent ?? ''
    expect(text).toContain('Changes: 4')
    expect(text).not.toMatch(/Risk: |Services that write data|Changes: 4 · /)

    const icons = {
      Added: iconOf('plus'),
      Removed: iconOf('minusCircle'),
      Changed: iconOf('pencil'),
    }
    for (const [label, paths] of Object.entries(icons)) {
      expect(iconPaths(badge(container, label))).toEqual(paths)
    }
    expect(new Set(Object.values(icons).map((paths) => paths.join())).size).toBe(3)
  })

  it('still reports rollout and the signing key under the plan pills', async () => {
    const handheld: StackSpec = { ...SPEC, meta: { ...SPEC.meta, targets: ['e1', 'android'] } }
    const { container, root } = mountWizard(handheld, 'JPY920', createBackend().client)
    findButton(container, 'Signing key options').click()
    root.flush()
    findButton(container, 'Generate signing key pair').click()
    setInput(container, '#promo-signing-key-id', 'py-key')
    root.flush()
    findButton(container, 'Evaluate plan').click()
    await vi.waitFor(() => {
      root.flush()
      expect(container.textContent).toContain('Changes: 1 · Rollout: 25% · Signed with key py-key')
    })
    expect(badge(container, 'Unsigned')).toBeNull()
  })

  it('opens the key custodian section with a chevron and states the memory-only rule once', () => {
    const { container, root } = mountWizard(SPEC, 'JPD920', createBackend().client)
    findButton(container, 'PD (JPD920)').click()
    root.flush()
    findButton(container, 'Generate signing key pair').click()
    root.flush()
    expect(container.textContent).toContain(
      'New signing key pair generated. Copy or download the private key now.',
    )
    expect(container.textContent).not.toMatch(/memory only|never stored|never saves/)
    const closed = findButton(container, 'I am the key custodian')
    expect(iconPaths(closed)).toEqual(iconOf('chevronRight'))
    closed.click()
    root.flush()
    const open = findButton(container, 'I am the key custodian')
    expect(iconPaths(open)).toEqual(iconOf('chevronDown'))
    // The key sits in the disclosure's own box, directly under the toggle that opened it.
    const box = must(open.nextElementSibling, 'custodian box')
    expect(box.contains(input(container, '#promo-generated-private-key'))).toBe(true)
    expect(box.contains(findButton(container, 'Reveal private key'))).toBe(true)
    const text = container.textContent ?? ''
    expect(text).toContain(
      'Studio keeps this private key in memory only, never saves it, and clears it after publishing.',
    )
    expect(text.match(/memory only|never stored|never saves/g)).toEqual([
      'memory only',
      'never saves',
    ])
    expect(container.querySelector('[id="promo-generated-private-key-hint"]')).toBeNull()
  })

  it('marks the pull request toggle as an in-place chevron disclosure, not an external link', () => {
    const { container, root } = mountWizard(SPEC, 'JPY920', createBackend().client)
    findButton(container, 'Advanced: Git handoff').click()
    root.flush()
    const closed = findButton(container, 'Open pull request')
    expect(iconPaths(closed)).toEqual(iconOf('chevronRight'))
    expect(closed.getAttribute('aria-expanded')).toBe('false')
    closed.click()
    root.flush()
    const open = findButton(container, 'Hide pull request options')
    expect(iconPaths(open)).toEqual(iconOf('chevronDown'))
    expect(open.getAttribute('aria-expanded')).toBe('true')
    expect(iconPaths(open)).not.toEqual(iconOf('external'))
  })

  it('Quick Publish says "Publish to JDV920", keeps F95921 in the role hint and cues role suggestions with a chevron', async () => {
    const backend = createBackend()
    backend.media.set(SPEC.meta.id, JSON.stringify(LIVE))
    const { container, root } = mountPublish(DRAFT, backend.client, ['CREDIT_MGR'])
    await settle()
    root.flush()
    const buttons = [...container.querySelectorAll('button')].map((el) => el.textContent)
    expect(buttons).toContain('Publish to JDV920')
    expect(buttons.join('|')).not.toContain('Promote to')
    const label = must(container.querySelector('label[for="publish-role"]'), 'role label')
    expect(label.textContent).toBe('Target EnterpriseOne role')
    expect(container.querySelector('[id="publish-role-hint"]')?.textContent).toBe(
      'Name the EnterpriseOne role (F95921) that may run this app, such as CREDIT_MGR. Apps that write to JDE do not default to *ALL.',
    )
    // The chevron sits over the field's right edge and lets clicks through to the input.
    const cue = must(label.parentElement?.querySelector('svg')?.parentElement, 'suggestion chevron')
    expect(iconPaths(cue)).toEqual(iconOf('chevronDown'))
    expect(cue.getAttribute('aria-hidden')).toBe('true')
    expect(stylesFor(cue)).toContain('pointer-events: none')
    expect(stylesFor(cue)).toContain('position: absolute')
    expect(cue.parentElement?.contains(input(container, '#publish-role'))).toBe(true)
    expect(stylesFor(cue.parentElement)).toContain('position: relative')

    const changes = container.querySelector('[aria-label="Changes in this release"]')
    expect(iconPaths(badge(must(changes, 'changes'), 'Added'))).toEqual(iconOf('plus'))
    expect(iconPaths(badge(must(changes, 'changes'), 'Removed'))).toEqual(iconOf('minusCircle'))
    expect(iconPaths(badge(must(changes, 'changes'), 'Changed'))).toEqual(iconOf('pencil'))
  })

  it('shows no suggestion chevron on a field that has nothing to suggest', async () => {
    const { container, root } = mountPublish(SPEC, createBackend().client)
    await settle()
    root.flush()
    const label = must(container.querySelector('label[for="publish-role"]'), 'role label')
    expect(suggestions(container, '#publish-role')).toEqual([])
    expect(label.parentElement?.querySelector('svg')).toBeNull()
  })

  it('Export says "signed apps" and shows "Checks passed" as a green check', () => {
    const { container } = mount(
      <ExportHandoffModal
        spec={SPEC}
        onRedownloadZip={() => undefined}
        onDownloadJson={() => undefined}
        onClose={() => undefined}
      />,
    )
    expect(container.textContent).toContain('Player verifies signed apps. Private keys are never')
    expect(container.textContent).not.toContain('signed JDE Stacks')
    const checks = badge(container, 'Checks passed')
    expect(checks?.getAttribute('style')).toContain(tone.success.bg)
    expect(iconPaths(checks)).toEqual(iconOf('check'))
  })
})
