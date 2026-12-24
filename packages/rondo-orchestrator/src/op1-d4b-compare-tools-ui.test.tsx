// @vitest-environment happy-dom
import { createRoot } from 'remix/component'
import { afterEach, beforeEach, expect, it, vi } from 'vite-plus/test'
import type { EnterpriseOne } from '@tamesystems/rondo-host'
import { createOfflineStudioClient, OrchestratorStudio, type StudioReadClient } from './index.ts'

let root: ReturnType<typeof createRoot>
let container: HTMLElement
beforeEach(() => {
  vi.spyOn(CSSStyleSheet.prototype, 'insertRule').mockReturnValue(0)
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})
afterEach(() => {
  root.dispose()
  container.remove()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  localStorage.clear()
})

function live(endpoint = 'https://dv.example.com', environment = 'JDV920'): StudioReadClient {
  return { ...createOfflineStudioClient(), mode: 'live', environment, endpoint }
}

async function settle() {
  await new Promise((resolve) => setTimeout(resolve, 35))
  root.flush()
}

function button(label: string, parent: Element = container) {
  const match = Array.from(parent.querySelectorAll('button')).find(
    (btn) => btn.textContent.trim() === label,
  )
  expect(match, label).toBeDefined()
  return match!
}

async function press(label: string) {
  button(label).click()
  await settle()
}

async function compare(source: StudioReadClient, target?: StudioReadClient) {
  root.render(
    <OrchestratorStudio
      studioClient={source}
      targetEnvClients={target ? { [target.environment]: target } : undefined}
    />,
  )
  root.flush()
  await settle()
  await press('Lifecycle and publishing')
  await press('Compare environments')
}

it('identifies both live connections and reads the selected source for the report', async () => {
  const source = live()
  const target = live('https://py.example.com', 'JPY920')
  await compare(source, target)
  const sessionReads = vi.spyOn(source, 'getSingleUdo')
  const targetReads = vi.spyOn(target, 'getSingleUdo')
  expect(container.textContent?.includes('Source connection')).toBe(true)
  expect(container.textContent).toContain('Target connection')
  expect(container.textContent).toContain(source.endpoint)
  expect(container.textContent).toContain(target.endpoint)
  const requests: string[] = []
  vi.stubGlobal('fetch', async (input: string | URL | Request) => {
    const url = input instanceof Request ? input.url : String(input)
    requests.push(url)
    if (url.endsWith('/tokenrequest')) {
      return Response.json({
        username: 'reader',
        environment: 'JQA920',
        userInfo: { token: 'secret' },
      })
    }
    if (url.includes('/getSingle/')) {
      return Response.json({
        omwObjectName: 'ORCH_260101001',
        udoType: 'ORCH',
        group: 'Shared',
        name: 'Transfer',
        metaData: JSON.stringify({ name: 'Transfer', description: 'From QA' }),
      })
    }
    return Response.json([])
  })
  await press('Use another source')
  await press('Compare with JPY920')
  expect(container.querySelector('[role="alert"]')?.textContent).toContain(
    'Connect to a source server before comparing environments.',
  )
  for (const [field, value] of Object.entries({
    endpoint: 'https://qa.example.com',
    env: 'JQA920',
    user: 'reader',
    password: 'temporary',
  })) {
    const input = container.querySelector<HTMLInputElement>('#lc-source-' + field)!
    input.value = value
    input.dispatchEvent(new Event('input', { bubbles: true }))
  }
  await settle()
  await press('Connect source read-only')
  expect(container.querySelector('#lc-source-password')).toBeNull()
  await press('Compare with JPY920')
  expect(requests).toContain(
    'https://qa.example.com/jderest/studio/udo/getSingle/ORCH/ORCH_260101001',
  )
  expect(requests.some((url) => /\/(save|reserve|delete)\b/.test(url))).toBe(false)
  expect(sessionReads).not.toHaveBeenCalled()
  expect(targetReads).toHaveBeenCalled()
  const header = container.querySelector('header[aria-label="Comparison report"]')
  expect(header?.textContent).toContain('JQA920 · https://qa.example.com')
  expect(header?.textContent).toContain('JPY920 · https://py.example.com')
  await press('Disconnect source')
  expect(requests).toContain('https://qa.example.com/jderest/v2/tokenrequest/logout')
  expect(container.querySelector('header[aria-label="Comparison report"]')).toBeNull()
})

it('blocks missing endpoints, normalized self-comparisons and offline targets before reading', async () => {
  const source = live()
  const cases = [
    [undefined, 'Connect to a target server or load a snapshot for the target environment.'],
    [
      live('https://DV.example.com:443/jderest/', 'jdv920'),
      'Choose a different target server or environment.',
    ],
    [
      createOfflineStudioClient(),
      'Choose a live target or a snapshot to compare with a live source.',
    ],
  ] as const
  for (const [target, reason] of cases) {
    const session = { ...source }
    await compare(session, target)
    const read = vi.spyOn(session, 'getSingleUdo')
    await press(`Compare with ${target?.environment ?? 'target'}`)
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(reason)
    expect(read).not.toHaveBeenCalled()
    expect(container.textContent).not.toContain('Download promotion manifest + rollback')
    await press('Close')
    read.mockRestore()
  }
})

async function ops(client: StudioReadClient, capabilities: string[] | Promise<string[]>) {
  const e1: EnterpriseOne = {
    user: { userId: 'reader', environment: client.environment },
    targetIdentity: 'ais:' + client.endpoint,
    client: {
      invoke: async () => ({}),
      capabilities: async () => ({ capabilities: await capabilities }),
    },
  }
  root.render(<OrchestratorStudio studioClient={client} enterpriseOne={e1} />)
  root.flush()
  await settle()
  await press('Ops')
  const tools = container.querySelector<HTMLElement>('[aria-label="EnterpriseOne tools"]')
  expect(tools).not.toBeNull()
  return tools!
}

it('launches native tools at the safe home origin and opens Scheduler and both ZIP actions', async () => {
  const getJasMonitorUrl = vi.fn(async (id: string) =>
    id === 'e1Home' ? 'https://jas.example.com/start?token=secret#private' : undefined,
  )
  const tools = await ops({ ...live(), getJasMonitorUrl }, ['WORKFLOW', 'stateful', 'scheduler'])
  expect(getJasMonitorUrl).toHaveBeenCalledWith('e1Home')
  const links = Array.from(tools.querySelectorAll('a'))
  expect(links.map((link) => link.href)).toEqual([
    'https://jas.example.com/jde/E1Menu.maf',
    ...[
      'P980060X_W980060XB',
      'P980080_W980080A',
      'P98860X_W98860XA',
      'P98220U_W98220UA',
      'P952000_W952000A',
      'P952000_W952000A',
    ].map((oid) => 'https://jas.example.com/jde/ShortcutLauncher?OID=' + oid),
  ])
  expect(Array.from(tools.querySelectorAll('code'), (el) => el.textContent)).toEqual([
    'P980060X',
    'P980080',
    'P98860X',
    'P98220U',
    'P952000',
    'P952000',
  ])
  expect(links.every((link) => link.rel === 'noreferrer')).toBe(true)
  await press('Scheduler')
  expect(document.activeElement).toBe(button('Ops'))
  for (const label of ['Import Studio ZIP', 'Export Studio ZIP']) {
    await press(label)
    expect(button('Studio ZIP').getAttribute('aria-pressed')).toBe('true')
    expect(button('Upload Studio ZIP')).toBeDefined()
    await press('Close')
  }
  await press('Lifecycle and publishing')
  expect(button('Reserve and save').getAttribute('aria-pressed')).toBe('true')
})

it('uses the monitor origin when needed and disables unsupported and offline tools with reasons', async () => {
  const getJasMonitorUrl = async (id: string) =>
    id === 'monitor'
      ? 'https://fallback.example.com/jde/ShortcutLauncher?OID=old&token=secret'
      : undefined
  const tools = await ops({ ...live(), getJasMonitorUrl }, ['workflow'])
  expect(tools.querySelector('a')?.href).toBe('https://fallback.example.com/jde/E1Menu.maf')
  expect(tools.querySelectorAll('a')).toHaveLength(6)
  expect(tools.innerHTML).not.toContain('secret')
  for (const label of ['Stateful Orchestrations', 'Scheduler']) {
    const disabled = button(label, tools)
    expect(disabled.disabled).toBe(true)
    expect(disabled.parentElement?.textContent).toContain('This server does not support this tool.')
  }
  const pending = Promise.withResolvers<string[]>()
  const checking = await ops({ ...live(), getJasMonitorUrl }, pending.promise)
  expect(button('Workflow Monitor', checking).disabled).toBe(true)
  expect(checking.textContent?.includes('Checking server support…')).toBe(true)
  pending.reject(new Error('Server unavailable'))
  await settle()
  expect(checking.textContent).toContain('Studio could not check support for this tool.')
  expect(button('Scheduler', checking).disabled).toBe(true)
  const offline = await ops({ ...createOfflineStudioClient(), getJasMonitorUrl }, [])
  expect(offline.querySelector('a')).toBeNull()
  expect(button('EnterpriseOne home', offline).disabled).toBe(true)
  expect(offline.textContent).toContain('Connect to a live EnterpriseOne environment.')
})
