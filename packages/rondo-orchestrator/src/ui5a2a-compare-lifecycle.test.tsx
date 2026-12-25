// @vitest-environment happy-dom
import { createRoot } from 'remix/component'
import { afterEach, beforeEach, expect, it, vi } from 'vite-plus/test'

import { tone } from '@tamesystems/rondo-ui'

import {
  createOfflineStudioClient,
  createOfflineStudioWriteClient,
  LifecycleModal,
  openWorkbenchDoc,
  type LifecycleModalProps,
  type StudioReadClient,
} from './index.ts'

const ROOT_ID = 'ORCH_260101001'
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
  vi.restoreAllMocks()
})

async function settle() {
  await new Promise((resolve) => setTimeout(resolve, 35))
  root.flush()
}

function button(label: string) {
  const match = [...container.querySelectorAll('button')].find(
    (candidate) => candidate.textContent.trim() === label,
  )
  expect(match, label).toBeDefined()
  return match!
}

async function press(label: string) {
  button(label).click()
  await settle()
}

async function open(overrides: Partial<LifecycleModalProps> = {}) {
  const readClient = overrides.readClient ?? createOfflineStudioClient()
  const single = await readClient.getSingleUdo('ORCH', ROOT_ID)
  const doc = openWorkbenchDoc({ family: 'orchestration', single })
  const ticket = {
    sessionId: 1,
    docLoadId: 1,
    revision: 0,
    family: doc.family,
    omwObjectName: ROOT_ID,
    baseFingerprint: doc.baseFingerprint,
  }
  root.render(
    <LifecycleModal
      canvasAttention={[]}
      doc={doc}
      dependencies={await readClient.getDependencies('ORCH', ROOT_ID)}
      usages={[]}
      readClient={readClient}
      writeClient={createOfflineStudioWriteClient('SANDBOX')}
      captureTicket={() => ticket}
      isDocumentTicketCurrent={() => true}
      onAppliedWrite={vi.fn()}
      onClose={vi.fn()}
      {...overrides}
    />,
  )
  await settle()
  return { doc, readClient, single }
}

const report = () =>
  container.querySelector('header[aria-label="Comparison report"]')!.parentElement!
const entries = () => [...report().querySelectorAll('ul[aria-label="Compared objects"] > li')]
const entryRow = (omwObjectName: string) =>
  entries().find((row) => row.textContent.includes(omwObjectName))!
const statusOf = (row: Element) => row.querySelector('span[title]')!.getAttribute('title')
const iconOf = (row: Element) => row.querySelector('span[title] svg')!.innerHTML
const withStatus = (status: string) => entries().filter((row) => statusOf(row) === status)

it('AT1: shows source and target values in environment-headed columns with counts, a changed-only toggle and per-status icons', async () => {
  const { single, readClient } = await open()
  await press('Compare environments')
  await press('JPD920')
  await press('Compare with JPD920')
  const source = readClient.environment
  expect(report().textContent).toContain(`${source} → JPD920 · `)

  const changed = entryRow(ROOT_ID)
  expect(statusOf(changed)).toBe('Modified')
  expect([...changed.querySelectorAll('th')].map((th) => th.textContent)).toEqual([
    'Change',
    source,
    'JPD920',
  ])
  const cells = [...changed.querySelectorAll('tbody tr')].map((tr) =>
    [...tr.querySelectorAll('td')].map((td) => td.textContent),
  )
  expect(cells).toContainEqual([
    'UDO description changed',
    single.description,
    `${single.description} (JPD920 prior release baseline)`,
  ])
  const summaryCell = [...changed.querySelectorAll('td')].find(
    (td) => td.textContent === 'UDO description changed',
  )!
  expect(summaryCell.getAttribute('title')).toBe('envelope.description')

  const total = entries().length
  const identical = withStatus('Identical').length
  expect(identical).toBeGreaterThan(0)
  expect(report().textContent).toContain(
    `${source} → JPD920 · ${total - identical} changed · ${identical} identical · 0 only in JPD920`,
  )

  const missing = entryRow('NTF_260101013')
  expect(statusOf(missing)).toBe('Not in JPD920 yet')
  const identicalRow = withStatus('Identical')[0]!
  expect(new Set([iconOf(changed), iconOf(missing), iconOf(identicalRow)]).size).toBe(3)

  const toggle = report().querySelector<HTMLElement>('[role="switch"]')!
  expect(report().querySelector(`label[for="${toggle.id}"]`)?.textContent).toBe('Show changed only')
  toggle.click()
  await settle()
  expect(withStatus('Identical')).toEqual([])
  expect(entries().length).toBe(total - identical)
  expect(entryRow(ROOT_ID)).toBeDefined()
})

it('AT1: labels objects that exist only in the target', async () => {
  const base = createOfflineStudioClient()
  const extra = { udoType: 'NTF', omwObjectName: 'NTF_TARGET_ONLY' } as const
  const live: StudioReadClient = {
    ...base,
    mode: 'live',
    endpoint: 'https://dv.example.com',
    async getSingleUdo(udoType, omwObjectName) {
      if (omwObjectName === extra.omwObjectName) {
        throw Object.assign(new Error('not found'), { code: 'UDO_NOT_FOUND', ...extra })
      }
      return base.getSingleUdo(udoType, omwObjectName)
    },
  }
  const target: StudioReadClient = {
    ...base,
    mode: 'live',
    environment: 'JPY920',
    endpoint: 'https://py.example.com',
    async getDependencies(udoType, omwObjectName) {
      const deps = await base.getDependencies(udoType, omwObjectName)
      const uses = deps.find((dep) => dep.direction === 'uses')
      return omwObjectName === ROOT_ID && uses ? [...deps, { ...uses, ...extra }] : deps
    },
    async getSingleUdo(udoType, omwObjectName) {
      return omwObjectName === extra.omwObjectName
        ? { ...(await base.getSingleUdo('NTF', 'NTF_260101013')), omwObjectName, name: 'Extra' }
        : base.getSingleUdo(udoType, omwObjectName)
    },
  }
  await open({ readClient: live, targetEnvClients: { JPY920: target } })
  await press('Compare environments')
  await press('Compare with JPY920')
  expect(report().textContent).toContain('Only in JPY920')
  const only = entryRow(extra.omwObjectName)
  expect(statusOf(only)).toBe('Only in JPY920')
  expect(report().textContent).toContain('1 only in JPY920')
  expect(iconOf(only)).not.toBe(iconOf(withStatus('Identical')[0]!))
})

it('AT1: never prints offline addresses for a sample source or a connected sample target', async () => {
  const sample = { ...createOfflineStudioClient(), environment: 'JPD920' }
  await open({ targetEnvClients: { JPD920: sample } })
  await press('Compare environments')
  expect(container.innerHTML).not.toContain('offline://')
  await press('Live AIS')
  expect(container.textContent).toContain('Offline sample: JPD920')
  expect(container.innerHTML).not.toContain('offline://')
  await press('Compare with JPD920')
  expect(report().textContent).toContain('Sample comparison — not promotion evidence')
  expect(container.innerHTML).not.toContain('offline://')
})

it('AT2: marks an offline sample comparison as neutral sample evidence instead of promotion readiness', async () => {
  await open()
  await press('Compare environments')
  await press('Compare with JPY920')
  const badge = report().querySelector<HTMLElement>(
    'span[title="Sample comparison — not promotion evidence"]',
  )
  expect(badge).not.toBeNull()
  expect(badge!.getAttribute('style')).toContain(tone.neutral.bg)
  expect(report().textContent).not.toMatch(/Ready to promote|Promotion blocked/)
  expect(container.innerHTML).not.toContain('offline://')
})

it('AT3: tells the approver what to write', async () => {
  await open()
  expect(container.querySelector('#lc-approver-note-hint')?.textContent).toBe(
    'Tell the approver what changed and what you tested',
  )
})

it('AT3: says when notes are not loaded and when the object has none', async () => {
  const writeClient = createOfflineStudioWriteClient('SANDBOX')
  vi.spyOn(writeClient, 'getNotes').mockResolvedValue([])
  const security = await createOfflineStudioClient().getActionSecurity('ORCH')
  await open({ writeClient, securityState: 'ready', security })
  await press('Notes')
  const card = button('Load notes').parentElement!.parentElement!
  expect(card.textContent).toContain('Notes are not loaded yet')
  await press('Load notes')
  expect(card.textContent).not.toContain('Notes are not loaded yet')
  expect(card.textContent).toContain('No notes on this object')
})

it('AT3: opens on the compare view when asked', async () => {
  await open({ initialTab: 'compare' })
  expect(button('Compare environments').getAttribute('aria-pressed')).toBe('true')
  expect(container.textContent).toContain('Source connection')
})
