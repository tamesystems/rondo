// @vitest-environment happy-dom
import { createRoot, type RemixNode } from 'remix/component'
import { afterEach, describe, expect, it, vi } from 'vite-plus/test'

import { DirectAisConnectModal } from './DirectAisConnectModal.tsx'

// happy-dom can't parse the `@layer` rules Remix inserts for `css()`; styles aren't under test here.
const originalInsertRule = Reflect.get(CSSStyleSheet.prototype, 'insertRule') as (
  rule: string,
  index?: number,
) => number
CSSStyleSheet.prototype.insertRule = function safeInsertRule(rule: string, index?: number) {
  try {
    return originalInsertRule.call(this, rule, index)
  } catch {
    return 0
  }
}

const HTTPS_GUIDANCE =
  'Studio could not reach the AIS server. Ask your CNC or IT team to add this Studio origin to the AIS CORS allowlist and to confirm the AIS server presents a TLS certificate this browser trusts.'
const HTTP_GUIDANCE =
  'Studio could not reach the HTTP AIS endpoint. Check that the AIS server is running at this address and that its CORS allowlist includes this Studio origin.'

const roots: ReturnType<typeof createRoot>[] = []

afterEach(() => {
  for (const root of roots.splice(0)) {
    root.dispose()
  }
  vi.unstubAllGlobals()
  document.body.innerHTML = ''
})

function mount(node: RemixNode) {
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  roots.push(root)
  root.render(node)
  root.flush()
  return { host, root }
}

function type(input: HTMLInputElement | null, value: string): void {
  if (!input) {
    throw new Error('Input not found')
  }
  input.value = value
  input.dispatchEvent(new Event('input', { bubbles: true }))
}

/** Signs in to `url` against a network that refuses every request, and returns the alert. */
async function failToReach(url: string): Promise<HTMLElement> {
  const requested: string[] = []
  vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
    requested.push(String(input instanceof Request ? input.url : input))
    throw new TypeError('Failed to fetch')
  })
  const view = mount(
    <DirectAisConnectModal onConnected={() => undefined} onClose={() => undefined} />,
  )
  type(view.host.querySelector<HTMLInputElement>('#direct-ais-url'), url)
  type(view.host.querySelector<HTMLInputElement>('#direct-ais-user'), 'ATLAS_BA')
  type(view.host.querySelector<HTMLInputElement>('#direct-ais-password'), 'secret')
  view.root.flush()
  const connect = [...view.host.querySelectorAll('button')].find(
    (el) => el.textContent?.trim() === 'Connect to AIS',
  )
  connect?.click()
  await vi.waitFor(() => {
    view.root.flush()
    expect(view.host.querySelector('[role="alert"]')).not.toBeNull()
  })
  // The failure is the network's: the request left for the address that was typed.
  expect(requested).toHaveLength(1)
  expect(requested[0]).toContain(new URL(url).host)
  return view.host.querySelector<HTMLElement>('[role="alert"]')!
}

describe('R7-3 AT2: a failed AIS connection only blames what the address can have', () => {
  it.each(['http://127.0.0.1:1/jderest', 'http://localhost:1/jderest'])(
    'gives %s server and origin guidance with no TLS certificate',
    async (url) => {
      const alert = await failToReach(url)
      expect(alert.textContent).toContain('Connection failed')
      expect(alert.textContent).toContain(HTTP_GUIDANCE)
      expect(alert.textContent).not.toContain(HTTPS_GUIDANCE)
      expect(alert.textContent).not.toMatch(/TLS|certificate|HTTPS/i)
      // The raw error stays behind the closed disclosure.
      const details = alert.querySelector('details')
      expect(details?.open).toBe(false)
      expect(details?.querySelector('code')?.textContent).toBe(
        'Could not reach the EnterpriseOne AIS server. (TypeError: Failed to fetch)',
      )
    },
  )

  it('still names the CORS allowlist and the TLS certificate for an https:// address', async () => {
    const alert = await failToReach('https://ais.example.com')
    expect(alert.textContent).toContain(HTTPS_GUIDANCE)
    expect(alert.textContent).not.toContain(HTTP_GUIDANCE)
    expect(alert.textContent).toContain('AIS CORS allowlist')
    expect(alert.textContent).toContain('TLS certificate')
  })

  it('still refuses plain http:// to a server that is not this machine, before any request', async () => {
    const fetchSpy = vi.fn(async () => {
      throw new TypeError('Failed to fetch')
    })
    vi.stubGlobal('fetch', fetchSpy)
    const view = mount(
      <DirectAisConnectModal onConnected={() => undefined} onClose={() => undefined} />,
    )
    type(view.host.querySelector<HTMLInputElement>('#direct-ais-url'), 'http://ais.example.com')
    type(view.host.querySelector<HTMLInputElement>('#direct-ais-user'), 'ATLAS_BA')
    type(view.host.querySelector<HTMLInputElement>('#direct-ais-password'), 'secret')
    view.root.flush()
    const connect = [...view.host.querySelectorAll('button')].find(
      (el) => el.textContent?.trim() === 'Connect to AIS',
    )
    connect?.click()
    await vi.waitFor(() => {
      view.root.flush()
      expect(view.host.querySelector('[role="alert"]')).not.toBeNull()
    })
    const alert = view.host.querySelector<HTMLElement>('[role="alert"]')!
    expect(fetchSpy).not.toHaveBeenCalled()
    expect(alert.textContent).not.toContain(HTTP_GUIDANCE)
    expect(alert.textContent).not.toContain(HTTPS_GUIDANCE)
    expect(alert.querySelector('details')).toBeNull()
  })
})
