// @vitest-environment happy-dom
import { createRoot } from 'remix/component'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test'

import type { EnterpriseOne } from '@tamesystems/rondo-host'
import type { StackSpec } from '@tamesystems/rondo-stacks'

import { PromotionWizardModal } from './PromotionWizardModal.tsx'
import { installFakeIndexedDb } from './__tests__/testing.ts'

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
  const roots: ReturnType<typeof createRoot>[] = []
  let restoreIndexedDb: (() => void) | undefined
  beforeEach(() => {
    restoreIndexedDb = installFakeIndexedDb()
  })

  afterEach(() => {
    for (const root of roots.splice(0)) {
      root.dispose()
    }
    restoreIndexedDb?.()
    restoreIndexedDb = undefined
    document.body.innerHTML = ''
    for (const el of containers.splice(0)) {
      el.remove()
    }
  })

  it('blocks unsigned Production promotions, signs with Ed25519, publishes to Mode A, and exports Git JSON', async () => {
    const container = document.createElement('div')
    document.body.appendChild(container)
    containers.push(container)

    let storedSpecJson = ''
    let publishedRow: { id: string; version: string } | undefined
    const stackListReply = () => ({
      ServiceRequest1: {
        fs_DATABROWSE_F55STACKS: {
          data: {
            gridData: {
              rowset: publishedRow
                ? [
                    {
                      F55STACKS_KY: publishedRow.id,
                      F55STACKS_OBNM: `${publishedRow.id}_v${publishedRow.version}`,
                      F55STACKS_VER: publishedRow.version,
                      F55STACKS_STAT: 'PUBLISHED',
                    },
                  ]
                : [],
            },
          },
        },
      },
    })
    const invoke = vi.fn(async (orchestration: string, payload: unknown) => {
      const inputs = (payload as { inputs?: { name: string; value: string }[] }).inputs ?? []
      const byName = Object.fromEntries(inputs.map((entry) => [entry.name, entry.value]))
      if (orchestration === 'E1STACKS_ORCH_GETSPEC') {
        return { text: storedSpecJson }
      }
      if (orchestration === 'E1STACKS_ORCH_STACKLIST') {
        return stackListReply()
      }
      if (orchestration === 'E1STACKS_ORCH_PUBLISH') {
        storedSpecJson = byName.SPEC_JSON ?? ''
        publishedRow = { id: byName.STACK_ID ?? '', version: byName.VERSION ?? '' }
      }
      return { jde__status: 'SUCCESS' }
    })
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
    roots.push(root)
    root.render(<PromotionWizardModal enterpriseOne={e1} onClose={() => undefined} spec={spec} />)
    root.flush()

    // Switch target to Production (PD)
    clickButton(container, 'PD (JPD920)')
    root.flush()

    expect(container.textContent).toContain('Signing key (required for production)')
    // Evaluate without signing key -> blocked
    clickButton(container, 'Evaluate plan')
    await vi.waitFor(() => {
      root.flush()
      expect(container.textContent).toContain('Blocked')
      expect(container.textContent).toContain('requires a private signing key and key ID')
    })

    // Generate a signing key pair, set its key ID, and Promote to PD
    const keyIdInput = container.querySelector('#promo-signing-key-id') as HTMLInputElement
    keyIdInput.value = 'pd-key-2026'
    keyIdInput.dispatchEvent(new Event('input', { bubbles: true }))
    root.flush()
    clickButton(container, 'Generate signing key pair')
    root.flush()
    // The private key stays behind the key custodian disclosure, masked until revealed.
    expect(container.querySelector('#promo-generated-private-key')).toBeNull()
    clickButton(container, 'I am the key custodian')
    root.flush()
    const generatedPrivateKey = (
      container.querySelector('#promo-generated-private-key') as HTMLInputElement
    ).value
    expect(generatedPrivateKey).toMatch(/^[0-9a-f]{64}$/)
    expect(container.textContent).toContain('Save this private key now')
    expect(container.textContent).toContain('Key ID: pd-key-2026')
    const publicKeyText = container.querySelector('#promo-signing-public-key')?.textContent ?? ''
    const generatedPublicKey = publicKeyText.slice(publicKeyText.lastIndexOf(':') + 1).trim()
    expect(generatedPublicKey).toMatch(/^[0-9a-f]{64}$/)
    ;(globalThis as Record<string, unknown>).__RONDO_TRUST_MANIFEST_JSON__ = JSON.stringify({
      version: 1,
      publicKeys: { 'pd-key-2026': generatedPublicKey },
      allowedEnvironments: ['JPD920'],
    })
    try {
      // Production also needs change notes and a confirmed peer / CNC review.
      const notesInput = container.querySelector('#promo-notes') as HTMLInputElement
      notesInput.value = 'Initial PD release, verified transfer 1042'
      notesInput.dispatchEvent(new Event('input', { bubbles: true }))
      ;(container.querySelector('#promo-cnc-review') as HTMLInputElement).click()
      root.flush()
      clickButton(container, 'Promote to PD')
      await vi.waitFor(() => {
        root.flush()
        expect(container.textContent).toContain('Ready to promote')
        expect(container.textContent).toContain('Promoted Warehouse Transfer v1.0.0')
        expect(container.textContent).toContain('Published to the EnterpriseOne Player catalog')
        expect(container.textContent).not.toMatch(/Ed25519|Mode A/)
      })
    } finally {
      delete (globalThis as Record<string, unknown>).__RONDO_TRUST_MANIFEST_JSON__
    }
    expect(invoke).toHaveBeenCalled()
    const publishCall = invoke.mock.calls.find(([name]) => name === 'E1STACKS_ORCH_PUBLISH')
    const publishedPayload = JSON.stringify(publishCall?.[1] ?? {})
    expect(publishedPayload).toContain('e1-signed-stack-v2')
    expect(publishedPayload).not.toContain(generatedPrivateKey)
    expect(container.querySelector('#promo-generated-private-key')).toBeNull()
    expect((container.querySelector('#promo-signing-private-key') as HTMLInputElement).value).toBe(
      '',
    )

    // Copy canonical Git JSON bundle from the collapsed Git handoff section
    clickButton(container, 'Advanced: Git handoff')
    root.flush()
    clickButton(container, 'Copy Git JSON')
    root.flush()
    expect(container.textContent).toContain('Canonical Git stack.json copied')
  })

  it('opens a direct Git Pull Request from PromotionWizardModal without persisting the PAT', async () => {
    const container = document.createElement('div')
    document.body.appendChild(container)
    containers.push(container)

    const e1: EnterpriseOne = {
      user: { userId: 'CNC_ADMIN', environment: 'JPY920' },
      client: { invoke: vi.fn(async () => ({ jde__status: 'SUCCESS' })) },
    }
    const spec: StackSpec = {
      version: 1,
      meta: { id: 'wh-promo', title: 'Warehouse Transfer' },
      initialCard: 'main',
      initialState: {},
      orchestrations: {},
      cards: [{ id: 'main', title: 'Main', blocks: [] }],
    }
    const openPr = vi.fn(async () => ({
      provider: 'github' as const,
      url: 'https://github.com/acme/e1-stacks/pull/99',
      number: 99,
      branch: 'rondo/wh-promo-v1.0.0-py',
      filesCommitted: 5,
    }))

    const root = createRoot(container)
    roots.push(root)
    root.render(
      <PromotionWizardModal
        enterpriseOne={e1}
        onClose={() => undefined}
        openPullRequest={openPr}
        spec={spec}
      />,
    )
    root.flush()

    clickButton(container, 'Advanced: Git handoff')
    root.flush()
    clickButton(container, 'Open pull request')
    root.flush()

    expect(container.textContent).toContain('Token stays in memory only')
    expect(container.textContent).toContain('Personal access token')
    const repoInput = container.querySelector('#promo-git-repo') as HTMLInputElement
    repoInput.value = 'acme/e1-stacks'
    repoInput.dispatchEvent(new Event('input', { bubbles: true }))

    const tokenInput = container.querySelector('#promo-git-token') as HTMLInputElement
    tokenInput.value = 'ghp_ephemeral_token'
    tokenInput.dispatchEvent(new Event('input', { bubbles: true }))
    root.flush()

    clickButton(container, 'Push and open pull request')
    await vi.waitFor(() => {
      root.flush()
      expect(container.textContent).toContain('Opened pull request #99')
    })
    expect(openPr).toHaveBeenCalledTimes(1)
    openPr.mockRejectedValueOnce(new Error('HTTP 403: private details'))
    clickButton(container, 'Push and open pull request')
    await vi.waitFor(() => {
      root.flush()
      expect(container.textContent).toContain('Check the repository, branch and token permissions')
      expect(container.textContent).not.toContain('HTTP 403')
    })
    expect((container.querySelector('#promo-git-token') as HTMLInputElement).value).toBe('')
    expect(openPr).toHaveBeenCalledTimes(2)

    // Reopening the modal after an unconfirmed PR attempt must block blind retry with 0 duplicate calls.
    const secondContainer = document.createElement('div')
    document.body.appendChild(secondContainer)
    containers.push(secondContainer)
    const secondRoot = createRoot(secondContainer)
    roots.push(secondRoot)
    secondRoot.render(
      <PromotionWizardModal
        enterpriseOne={e1}
        onClose={() => undefined}
        openPullRequest={openPr}
        spec={spec}
      />,
    )
    secondRoot.flush()
    clickButton(secondContainer, 'Advanced: Git handoff')
    secondRoot.flush()
    clickButton(secondContainer, 'Open pull request')
    secondRoot.flush()
    const repoInput2 = secondContainer.querySelector('#promo-git-repo') as HTMLInputElement
    repoInput2.value = 'acme/e1-stacks'
    repoInput2.dispatchEvent(new Event('input', { bubbles: true }))
    const tokenInput2 = secondContainer.querySelector('#promo-git-token') as HTMLInputElement
    tokenInput2.value = 'ghp_ephemeral_token_retry'
    tokenInput2.dispatchEvent(new Event('input', { bubbles: true }))
    secondRoot.flush()
    clickButton(secondContainer, 'Push and open pull request')
    await vi.waitFor(() => {
      secondRoot.flush()
      expect(secondContainer.textContent).toContain('Unconfirmed pull request blocks retry')
    })
    expect(openPr).toHaveBeenCalledTimes(2)
  })

  it('refuses to open a Git Pull Request with zero dispatch when durable browser storage is unavailable', async () => {
    restoreIndexedDb?.()
    restoreIndexedDb = undefined
    const container = document.createElement('div')
    document.body.appendChild(container)
    containers.push(container)

    const e1: EnterpriseOne = {
      user: { userId: 'CNC_ADMIN', environment: 'JPY920' },
      client: { invoke: vi.fn(async () => ({ jde__status: 'SUCCESS' })) },
    }
    const spec: StackSpec = {
      version: 1,
      meta: { id: 'wh-promo', title: 'Warehouse Transfer' },
      initialCard: 'main',
      initialState: {},
      orchestrations: {},
      cards: [{ id: 'main', title: 'Main', blocks: [] }],
    }
    const openPr = vi.fn(async () => ({
      provider: 'github' as const,
      url: 'https://github.com/acme/e1-stacks/pull/100',
      number: 100,
      branch: 'rondo/wh-promo-v1.0.0-py',
      filesCommitted: 5,
    }))

    const root = createRoot(container)
    roots.push(root)
    root.render(
      <PromotionWizardModal
        enterpriseOne={e1}
        onClose={() => undefined}
        openPullRequest={openPr}
        spec={spec}
      />,
    )
    root.flush()
    clickButton(container, 'Advanced: Git handoff')
    root.flush()
    clickButton(container, 'Open pull request')
    root.flush()
    const repoInput = container.querySelector('#promo-git-repo') as HTMLInputElement
    repoInput.value = 'acme/e1-stacks'
    repoInput.dispatchEvent(new Event('input', { bubbles: true }))
    const tokenInput = container.querySelector('#promo-git-token') as HTMLInputElement
    tokenInput.value = 'ghp_no_storage_token'
    tokenInput.dispatchEvent(new Event('input', { bubbles: true }))
    root.flush()
    clickButton(container, 'Push and open pull request')
    await vi.waitFor(() => {
      root.flush()
      expect(container.textContent).toContain('Durable storage unavailable')
    })
    expect(openPr).not.toHaveBeenCalled()
  })
})
