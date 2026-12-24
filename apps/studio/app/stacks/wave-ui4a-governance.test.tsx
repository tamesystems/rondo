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
import { tone } from '@tamesystems/rondo-ui'

import { ExportHandoffModal, type ExportHandoffResult } from './ExportHandoffModal.tsx'
import { PromotionWizardModal } from './PromotionWizardModal.tsx'
import { PublishPlayerModal } from './PublishPlayerModal.tsx'
import { saveSnapshot } from './studio/snapshots.ts'
import { installFakeIndexedDb } from './__tests__/testing.ts'

// happy-dom can't parse `@layer` rules Remix inserts for `css()`; styles aren't under test here.
const insertRuleDescriptor = Object.getOwnPropertyDescriptor(CSSStyleSheet.prototype, 'insertRule')
const originalInsertRule =
  typeof insertRuleDescriptor?.value === 'function'
    ? (insertRuleDescriptor.value as (this: CSSStyleSheet, rule: string, index?: number) => number)
    : undefined
CSSStyleSheet.prototype.insertRule = function (this: CSSStyleSheet, rule: string, index?: number) {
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

function follows(earlier: Element | null, later: Element | null): boolean {
  if (earlier === null || later === null) {
    throw new Error('Both elements must be rendered to compare their order')
  }
  return (
    (earlier.compareDocumentPosition(later) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0 &&
    !earlier.contains(later)
  )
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
    const archived = signStackSpecEd25519(SPEC, {
      privateKeyHex: generateEd25519SigningKeyPair().privateKeyHex,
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
    expect(container.textContent).toContain('Currently live: not read yet → restores no version')
    expect(findButton(container, 'Roll back PD').disabled).toBe(true)

    findButton(container, 'Evaluate plan').click()
    await vi.waitFor(() => {
      root.flush()
      expect(container.textContent).toContain(
        'Currently live: no published version → restores no version',
      )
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
      expect(container.textContent).toContain('Currently live: v2.0.0 → restores no version')
    })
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
    expect(container.textContent).not.toContain('Needs:')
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
    const pill = badge(container, 'No blockers · High risk · Writes JDE · Unsigned')
    expect(pill?.getAttribute('style')).toContain(tone.warning.bg)
    expect(container.textContent).not.toContain('Ready to promote')
    // No handheld target on this Stack, so there is no rollout to report.
    expect(container.textContent).not.toContain('Rollout')
  })

  it('uses a warning pill for an unsigned low-risk plan and reports rollout only for handheld Stacks', async () => {
    const handheld: StackSpec = { ...SPEC, meta: { ...SPEC.meta, targets: ['e1', 'android'] } }
    const { container } = await evaluate(handheld, undefined)
    const pill = badge(container, 'No blockers · Unsigned')
    expect(pill?.getAttribute('style')).toContain(tone.warning.bg)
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
    const text = container.textContent ?? ''
    expect(text).toContain('What this changes in JDE')
    for (const name of ['E1STACKS_ORCH_PUBLISH', 'F55STACKS', 'F00950 / F00950W']) {
      expect(text).toContain(name)
    }
    expect(text).toContain('Mode B: Classic Page .zip → OMW Web P98220W / P98220U')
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
    const summary = [...container.querySelectorAll('summary')].find(
      (el) => el.textContent === 'Advanced: Git handoff',
    )
    const git = summary?.parentElement as HTMLDetailsElement
    expect(git.open).toBe(false)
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
  function mountPublish(spec: StackSpec, client: EnterpriseOne['client'], environment = 'JDV920') {
    const e1: EnterpriseOne = { user: { userId: 'DEV_BA', environment }, client }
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
    expect(findButton(container, 'Promote to JDV920').disabled).toBe(true)
    setInput(container, '#publish-role', 'CREDIT_MGR')
    root.flush()
    expect(findButton(container, 'Promote to JDV920').disabled).toBe(false)

    findButton(container, 'Promote to JDV920').click()
    await vi.waitFor(() => {
      root.flush()
      expect(container.textContent).toContain('Promoted "Governed Stack" to JDV920')
    })
    const publishCall = backend.calls.find(
      (call) => call.orchestration === DEFAULT_STACK_CATALOG_CONFIG.publishOrchestration,
    )
    expect(readInputs(publishCall ?? {})['ROLE']).toBe('CREDIT_MGR')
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
    expect(status?.getAttribute('style')).toContain(tone.neutral.bg)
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
    expect(badge(container, 'Checks passed')?.getAttribute('style')).toContain(tone.neutral.bg)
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
