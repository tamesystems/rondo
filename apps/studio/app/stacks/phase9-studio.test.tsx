// @vitest-environment happy-dom
import { createRoot } from 'remix/component'
import { afterEach, describe, expect, it, vi } from 'vite-plus/test'

import type { AiCopilotMessage } from '@tamesystems/rondo-host'
import type { StackSpec } from '@tamesystems/rondo-stacks'

import { connectStandaloneAis, DirectAisConnectModal } from './DirectAisConnectModal.tsx'
import { AiCopilotDrawer } from './studio/AiCopilotDrawer.tsx'
import { STACK_TEMPLATES } from './templates.ts'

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

describe('Phase 9 Standalone Studio direct AIS connect & In-Studio AI Co-Pilot', () => {
  let host: HTMLDivElement | undefined
  let root: ReturnType<typeof createRoot> | undefined

  afterEach(() => {
    root?.dispose()
    host?.remove()
    root = undefined
    host = undefined
  })

  it('connects standalone Studio via AIS token auth or OIDC Bearer and enforces HTTPS', async () => {
    const fetcher = vi.fn(async () => {
      return new Response(
        JSON.stringify({
          username: 'STUDIO_BA',
          userInfo: {
            token: 'ais-token-99',
            alphaName: 'Business Analyst',
          },
          environment: 'JDV920',
          role: '*ALL',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )
    })

    const tokenConn = await connectStandaloneAis({
      mode: 'token',
      baseUrl: 'https://ais.enterprise.example',
      username: 'STUDIO_BA',
      password: 'secret',
      environment: 'JDV920',
      fetch: fetcher,
    })
    expect(tokenConn.mode).toBe('token')
    expect(tokenConn.endpoint).toBe('https://ais.enterprise.example/jderest')
    expect(tokenConn.enterpriseOne.user.userId).toBe('STUDIO_BA')

    const oidcConn = await connectStandaloneAis({
      mode: 'oidc',
      baseUrl: 'https://ais.enterprise.example',
      username: 'SSO_BA',
      bearerToken: 'jwt-abc',
      environment: 'JPD920',
    })
    expect(oidcConn.mode).toBe('oidc')
    expect(oidcConn.enterpriseOne.user.userId).toBe('SSO_BA')

    await expect(
      connectStandaloneAis({
        mode: 'oidc',
        baseUrl: 'http://ais.remote.example',
        username: 'BA',
        bearerToken: 'jwt-abc',
      }),
    ).rejects.toThrow(/HTTPS/i)
  })

  it('switches DirectAisConnectModal between JDE AIS Login and OIDC Bearer tabs', () => {
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
    root.render(<DirectAisConnectModal onConnected={() => {}} onClose={() => {}} />)
    root.flush()

    expect(host.querySelector('#direct-ais-password')).not.toBeNull()
    const oidcTab = [...host.querySelectorAll<HTMLButtonElement>('button[role="tab"]')].find((b) =>
      b.textContent?.includes('OIDC'),
    )!
    oidcTab.click()
    root.flush()
    expect(host.querySelector('#direct-ais-bearer')).not.toBeNull()
  })

  it('grounds AiCopilotDrawer in StackCatalogPrompt, validates returned patches, and applies on click', async () => {
    const spec = STACK_TEMPLATES[0]!.build(new Set())
    let appliedSpec: StackSpec | undefined
    let inspectedJson: string | undefined
    let sentMessages: readonly AiCopilotMessage[] = []

    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
    root.render(
      <AiCopilotDrawer
        spec={spec}
        onApplySpec={(next) => {
          appliedSpec = next
        }}
        onInspectInPatchModal={(raw) => {
          inspectedJson = raw
        }}
        onClose={() => {}}
        requestReply={async (_cfg, messages) => {
          sentMessages = messages
          return {
            text: 'Updated the Stack title as requested.',
            jsonProposal: JSON.stringify([{ op: 'setMeta', title: 'Co-Pilot Renamed App' }]),
          }
        }}
      />,
    )
    root.flush()

    const promptInput = host.querySelector<HTMLTextAreaElement>('#copilot-prompt-input')!
    promptInput.value = 'Rename this app to Co-Pilot Renamed App'
    promptInput.dispatchEvent(new Event('input', { bubbles: true }))
    root.flush()

    const sendBtn = [...host.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
      b.textContent?.includes('Send prompt'),
    )!
    sendBtn.click()
    await Promise.resolve()
    await Promise.resolve()
    root.flush()

    expect(sentMessages[0]?.role).toBe('system')
    expect(sentMessages[0]?.content).toContain(spec.meta.id)
    expect(host.textContent).toContain('Proposed Stack Patch')
    expect(host.textContent).toContain('0 lint errors')

    const inspectBtn = [...host.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
      b.textContent?.includes('Inspect diff'),
    )!
    inspectBtn.click()
    expect(inspectedJson).toContain('Co-Pilot Renamed App')

    const applyBtn = [...host.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
      b.textContent?.includes('Apply to Stack'),
    )!
    applyBtn.click()
    root.flush()
    expect(appliedSpec?.meta.title).toBe('Co-Pilot Renamed App')
  })
})
