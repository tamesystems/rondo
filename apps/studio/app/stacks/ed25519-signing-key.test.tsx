// @vitest-environment happy-dom
import { createRoot } from 'remix/component'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test'

import type { EnterpriseOne } from '@tamesystems/rondo-host'
import { createFakeOrchestrationClient } from '@tamesystems/rondo-host/testing'
import { verifySignedStackEnvelope, type StackSpec } from '@tamesystems/rondo-stacks'

import { ExportHandoffModal } from './ExportHandoffModal.tsx'
import { PromotionWizardModal } from './PromotionWizardModal.tsx'
import { saveSigningPublicKey } from './signing-pins.ts'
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

function setInput(container: HTMLElement, selector: string, value: string): void {
  const input = container.querySelector(selector) as HTMLInputElement
  input.value = value
  input.dispatchEvent(new Event('input', { bubbles: true }))
}

function publishedSpecJson(calls: readonly { orchestration: string; payload: unknown }[]): string {
  const publishCall = calls.find((call) => call.orchestration === 'E1STACKS_ORCH_PUBLISH')
  const payload = publishCall?.payload as
    | { readonly inputs?: readonly { readonly name: string; readonly value: string }[] }
    | undefined
  return payload?.inputs?.find((input) => input.name === 'SPEC_JSON')?.value ?? ''
}

describe('PromotionWizardModal Ed25519 key handling', () => {
  const containers: HTMLElement[] = []
  const roots: ReturnType<typeof createRoot>[] = []
  let restoreIndexedDb: (() => void) | undefined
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
    for (const el of containers.splice(0)) {
      el.remove()
    }
  })

  it('never writes the generated private key to storage, logs, notices, or the published spec, and clears it after publish', async () => {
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
    const { client, calls } = createFakeOrchestrationClient((call) => {
      const inputs = (call.payload as { inputs?: { name: string; value: string }[] }).inputs ?? []
      const byName = Object.fromEntries(inputs.map((entry) => [entry.name, entry.value]))
      if (call.orchestration === 'E1STACKS_ORCH_GETSPEC') {
        return { text: storedSpecJson }
      }
      if (call.orchestration === 'E1STACKS_ORCH_STACKLIST') {
        return stackListReply()
      }
      if (call.orchestration === 'E1STACKS_ORCH_PUBLISH') {
        storedSpecJson = byName.SPEC_JSON ?? ''
        publishedRow = { id: byName.STACK_ID ?? '', version: byName.VERSION ?? '' }
      }
      return { jde__status: 'SUCCESS' }
    })
    const e1: EnterpriseOne = {
      user: { userId: 'CNC_ADMIN', environment: 'JPD920' },
      client,
    }
    const spec: StackSpec = {
      version: 1,
      meta: { id: 'wh-secure', title: 'Warehouse Secure Transfer' },
      initialCard: 'main',
      initialState: {},
      orchestrations: {},
      cards: [{ id: 'main', title: 'Main', blocks: [] }],
    }
    const setItemSpy = vi.spyOn(Storage.prototype, 'setItem')
    const consoleSpy = vi.spyOn(console, 'info')
    const consoleLogSpy = vi.spyOn(console, 'log')
    const consoleWarnSpy = vi.spyOn(console, 'warn')
    const consoleErrorSpy = vi.spyOn(console, 'error')

    const root = createRoot(container)
    roots.push(root)
    root.render(<PromotionWizardModal enterpriseOne={e1} onClose={() => undefined} spec={spec} />)
    root.flush()

    clickButton(container, 'PD (JPD920)')
    root.flush()
    setInput(container, '#promo-signing-key-id', 'pd-key-2026')
    root.flush()
    clickButton(container, 'Generate signing key pair')
    root.flush()
    clickButton(container, 'I am the key custodian')
    root.flush()

    const privateKey = (container.querySelector('#promo-generated-private-key') as HTMLInputElement)
      .value
    const publicKeyText = container.querySelector('#promo-signing-public-key')?.textContent ?? ''
    const publicKey = publicKeyText.slice(publicKeyText.lastIndexOf(':') + 1).trim()
    expect(privateKey).toMatch(/^[0-9a-f]{64}$/)
    expect(publicKey).toMatch(/^[0-9a-f]{64}$/)
    expect(container.textContent).toContain('Studio keeps this private key in memory only')
    ;(globalThis as Record<string, unknown>).__RONDO_TRUST_MANIFEST_JSON__ = JSON.stringify({
      version: 1,
      publicKeys: { 'pd-key-2026': publicKey },
      allowedEnvironments: ['JPD920'],
    })
    try {
      // Saving environment profiles while the private key is in component state must not leak it.
      setInput(container, '#promo-ais-url', 'https://ais-pd.example.com')
      root.flush()
      expect(setItemSpy).toHaveBeenCalled()
      // No direct target session is connected here, so clear the separate target URL before
      // publishing through the current JPD920 session.
      setInput(container, '#promo-ais-url', '')
      root.flush()
      // PY and PD promotions need change notes and a confirmed peer / CNC review.
      setInput(container, '#promo-notes', 'Verified in JD Edwards test orders')
      ;(container.querySelector('#promo-cnc-review') as HTMLInputElement).click()
      root.flush()

      clickButton(container, 'Evaluate plan')
      await vi.waitFor(() => {
        root.flush()
        expect(container.textContent).toContain('Ready to promote')
      })
      clickButton(container, 'Promote to PD')
      await vi.waitFor(() => {
        root.flush()
        expect(container.textContent).toContain('Promoted Warehouse Secure Transfer v1.0.0')
      })
    } finally {
      delete (globalThis as Record<string, unknown>).__RONDO_TRUST_MANIFEST_JSON__
    }

    const specJson = publishedSpecJson(calls)
    expect(specJson).toContain('e1-signed-stack-v2')
    expect(specJson).not.toContain(privateKey)
    const envelope: unknown = JSON.parse(specJson)
    const verified = await verifySignedStackEnvelope(envelope, {
      publicKeys: { 'pd-key-2026': publicKey },
      environment: 'JPD920',
    })
    expect(verified.ok).toBe(true)

    const storageWrites = setItemSpy.mock.calls
      .map(([key, value]) => `${String(key)}=${String(value)}`)
      .join('\n')
    expect(storageWrites).not.toContain(privateKey)
    expect(localStorage.getItem('e1-stacks.env-profiles.v1') ?? '').not.toContain(privateKey)
    expect(sessionStorage.length).toBe(0)
    expect(JSON.stringify(calls)).not.toContain(privateKey)
    expect(consoleSpy.mock.calls.flat().join(' ')).not.toContain(privateKey)
    expect(consoleLogSpy.mock.calls.flat().join(' ')).not.toContain(privateKey)
    expect(consoleWarnSpy.mock.calls.flat().join(' ')).not.toContain(privateKey)
    expect(consoleErrorSpy.mock.calls.flat().join(' ')).not.toContain(privateKey)
    expect(container.textContent).not.toContain(privateKey)
    expect(container.querySelector('#promo-generated-private-key')).toBeNull()
    expect((container.querySelector('#promo-signing-private-key') as HTMLInputElement).value).toBe(
      '',
    )
    expect(container.textContent).toContain('Public key (configure on players)')
    const storedPublic = localStorage.getItem('rondo.ed25519.publicKey.v1') ?? ''
    expect(storedPublic).toContain(publicKey)
    expect(storedPublic).not.toContain(privateKey)
  })

  it('prefills the Classic Page export trust pins from the generated public key and passes only the public manifest', () => {
    const publicKeyHex = 'd'.repeat(64)
    saveSigningPublicKey('pd-key-2026', publicKeyHex)
    const container = document.createElement('div')
    document.body.appendChild(container)
    containers.push(container)
    const onRedownloadZip = vi.fn()
    const spec: StackSpec = {
      version: 1,
      meta: { id: 'wh-export', title: 'Warehouse Export' },
      initialCard: 'main',
      initialState: {},
      orchestrations: {},
      cards: [{ id: 'main', title: 'Main', blocks: [] }],
    }
    const root = createRoot(container)
    roots.push(root)
    root.render(
      <ExportHandoffModal
        spec={spec}
        onRedownloadZip={onRedownloadZip}
        onDownloadJson={() => undefined}
        onClose={() => undefined}
      />,
    )
    root.flush()

    const keyId = container.querySelector('#export-trust-key-id') as HTMLInputElement
    const publicKey = container.querySelector('#export-trust-public-key') as HTMLInputElement
    const environments = container.querySelector('#export-trust-environments') as HTMLInputElement
    expect(keyId.value).toBe('pd-key-2026')
    expect(publicKey.value).toBe(publicKeyHex)
    expect(environments.value).toBe('JDV920')

    clickButton(container, 'Download Classic Page')
    expect(onRedownloadZip).toHaveBeenCalledTimes(1)
    const manifest = onRedownloadZip.mock.calls[0]?.[0] as
      | { readonly publicKeys?: Readonly<Record<string, string>> }
      | undefined
    expect(manifest?.publicKeys).toEqual({ 'pd-key-2026': publicKeyHex })
  })
})
