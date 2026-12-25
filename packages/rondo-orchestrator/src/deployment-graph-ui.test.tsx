// @vitest-environment happy-dom
import { createRoot } from 'remix/component'
import { afterEach, expect, it, vi } from 'vite-plus/test'
import type { EnterpriseOne } from '@tamesystems/rondo-host'
import { createOfflineStudioClient, OrchestratorStudio, type StudioReadClient } from './index.ts'

const parent = 'ORCH_Parent'
const lex = { type: 'LogicExtension', id: 'call', name: 'Update inventory', udoName: 'X' }
const read = { type: 'DataRequest', id: 'read', name: 'Check inventory' }
const write = { statements: [{ kind: 'TableIO', operation: 'Insert', table: 'F4108' }] }
type Metadata = Record<string, unknown>

function clientFor(
  orchestrationSteps: Metadata[],
  resolve: (type: string, name: string) => Metadata | Promise<Metadata>,
  environment = 'JDV920',
): StudioReadClient {
  return {
    ...createOfflineStudioClient(),
    mode: 'live',
    endpoint: 'https://' + environment.toLowerCase() + '.example.invalid',
    environment,
    async listComponentTree() {
      return [
        {
          componentId: 'orchestration',
          udoType: 'ORCH',
          omwObjectName: parent,
          name: parent,
          description: '',
          productCode: '41',
          group: 'Shared',
          lifecycle: 'shared',
        },
      ]
    },
    async getSingleUdo(udoType, omwObjectName) {
      const metaData =
        omwObjectName === parent
          ? { name: parent, orchestrationSteps }
          : await resolve(udoType, omwObjectName)
      return {
        udoType,
        omwObjectName,
        name: omwObjectName,
        description: '',
        productCode: '41',
        lifecycle: 'shared',
        metaData,
        rawEnvelope: {},
      }
    },
    async getDependencies() {
      return []
    },
  }
}

let root: ReturnType<typeof createRoot>
afterEach(() => {
  root.dispose()
  document.body.replaceChildren()
  vi.restoreAllMocks()
})

function studio() {
  // happy-dom cannot parse Remix's @layer rules.
  vi.spyOn(CSSStyleSheet.prototype, 'insertRule').mockReturnValue(0)
  const container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  const invoke = vi.fn<EnterpriseOne['client']['invoke']>()
  async function flush() {
    root.flush()
    await new Promise((resolve) => setTimeout(resolve, 30))
    root.flush()
  }
  async function show(client: StudioReadClient, allowNonDevEnvironments = false) {
    const enterpriseOne: EnterpriseOne = {
      user: { userId: 'DEV', environment: client.environment },
      targetIdentity: 'ais:' + client.endpoint + '/jderest',
      client: {
        invoke,
        supportsDispatchBarrier: true,
        discover: async () => [
          {
            name: parent,
            omwObjectName: parent,
            description: '',
            inputFormat: 'inputs',
            inputs: [],
          },
        ],
      },
    }
    root.render(
      <OrchestratorStudio
        studioClient={client}
        enterpriseOne={enterpriseOne}
        writePolicy={{
          allowNonDevEnvironments,
          ...(allowNonDevEnvironments
            ? { allowLiveExecutionEnvironments: [client.environment] }
            : {}),
        }}
      />,
    )
    await flush()
  }
  function button(text: string, selector = 'button') {
    return Array.from(container.querySelectorAll<HTMLButtonElement>(selector)).find((b) =>
      b.textContent?.includes(text),
    )
  }
  async function click(text: string, selector?: string) {
    const target = button(text, selector)
    expect(target, text).toBeDefined()
    target!.click()
    await flush()
  }
  const tab = (text: string) => click(text, 'button[role="tab"]')
  const badge = () => container.querySelector('h2')?.parentElement?.textContent
  return { show, flush, tab, button, click, invoke, badge, container }
}

it('isolates same-ID LEX and SREQ effects across a connection switch with a late LEX reply', async () => {
  const ui = studio()
  const old = Promise.withResolvers<Metadata>()
  const lookup = vi.fn(() => old.promise)
  await ui.show(clientFor([lex], lookup))
  expect(lookup).toHaveBeenCalledWith('LEX', 'X')
  expect(ui.badge()).toContain('Unverified risk')
  await ui.show(
    clientFor(
      [lex, { ...read, udoName: 'X' }],
      (type) => (type === 'LEX' ? write : { type: 'DataRequest' }),
      'JPS920',
    ),
    true,
  )
  old.resolve({ statements: [{ kind: 'assignment' }] })
  await ui.flush()
  expect(ui.badge()).toContain('Changes JD Edwards data')
  await ui.tab('Test')
  await ui.click('Run live on JPS920')
  expect(ui.container.querySelector('dialog')?.textContent).toContain(
    'Risk: Changes JD Edwards data',
  )
  expect(ui.invoke).not.toHaveBeenCalled()
})

it('lists an omitted exception orchestration and confirms its write before live execution', async () => {
  const ui = studio()
  const exceptionProcess = 'ORCH_MutatingFallback'
  const client = clientFor([{ ...read, exceptionProcess, udoName: 'SREQ_Read' }], (type) =>
    type === 'ORCH'
      ? { orchestrationSteps: [{ type: 'FormRequest', appOID: 'P4113' }] }
      : { type: 'DataRequest' },
  )
  await ui.show({
    ...client,
    async getDependencies() {
      return [
        { direction: 'uses', udoType: 'SREQ', omwObjectName: 'SREQ_Read', name: 'Reported read' },
      ]
    },
  })
  expect(ui.badge()).toContain('Changes JD Edwards data')
  await ui.tab('Impact')
  expect(ui.container.textContent).toContain('Reported read')
  expect.soft(ui.container.textContent?.includes(exceptionProcess)).toBe(true)
  expect.soft(ui.container.textContent?.includes('Uses (2)')).toBe(true)
  await ui.tab('Test')
  await ui.click('Run live on JDV920')
  expect(ui.container.querySelector('dialog')?.textContent).toContain(
    'Risk: Changes JD Edwards data',
  )
  expect(ui.invoke).not.toHaveBeenCalled()
})

it('shows the linked LEX table insert in both the Flow header and Impact footprint', async () => {
  const ui = studio()
  await ui.show(clientFor([lex], () => write))
  expect(ui.badge()).toContain('Changes JD Edwards data')
  expect.soft(ui.button('F4108')?.textContent).toMatch(/Writes\s*F4108/)
  // happy-dom's 1024px window is dense chrome, where Walkthrough lives under More.
  await ui.click('More')
  await ui.click('Walkthrough')
  expect(ui.button('F4108', '[aria-label="JDE objects touched"] button')?.textContent).toMatch(
    /Writes\s*F4108/,
  )
  await ui.tab('Impact')
  expect(ui.button('F4108', 'ul[aria-label="JD Edwards objects"] button')?.textContent).toMatch(
    /Table · writes\s*F4108/,
  )
  expect(ui.button('F4108', 'div > button')?.textContent).toMatch(/F4108\s*Writes/)
})

it('keeps a linked read unverified during hydration and at preflight after lookup failure', async () => {
  const ui = studio()
  const pending = Promise.withResolvers<Metadata>()
  const resolve = vi.fn(() => pending.promise)
  await ui.show(clientFor([{ ...read, udoName: 'SREQ_Unavailable' }], resolve))
  expect.soft(ui.badge()).toContain('Unverified risk')
  expect(resolve).toHaveBeenCalledWith('SREQ', 'SREQ_Unavailable')
  pending.reject(new Error('Studio unavailable'))
  await ui.flush()
  expect(ui.badge()).toContain('Unverified risk')
  await ui.tab('Test')
  await ui.click('Run live on JDV920')
  expect(ui.container.querySelector('dialog')?.textContent).toContain('Risk: Unverified risk')
  expect(ui.invoke).not.toHaveBeenCalled()
})
