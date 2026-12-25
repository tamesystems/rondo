// @vitest-environment happy-dom
import { Button } from '@tamesystems/rondo-ui'
import { createRoot } from 'remix/component'
import { afterEach, beforeEach, expect, it, vi } from 'vite-plus/test'
import {
  LifecycleModal,
  OrchestratorStudio,
  createOfflineStudioClient,
  createOfflineStudioWriteClient,
} from './index.ts'
import type { StudioReadClient } from './studio-client.ts'
import type { UdoActionSecurity, UdoLifecycleState } from './udo-catalog.ts'
import { openWorkbenchDoc } from './workbench-doc.ts'
import { installTestWebLocks } from './test/web-locks.ts'

CSSStyleSheet.prototype.insertRule = () => 0
const id = 'ORCH_260101001'
const security = {
  udoType: 'ORCH',
  objectTypeEnabled: true,
  createAuthority: true,
  reserveAuthority: true,
  publishAuthority: true,
}
const labels = ['Reserve', 'Save to SANDBOX', 'Unreserve', 'Save as a copy', 'Request publication']
let root: ReturnType<typeof createRoot>
let container: HTMLElement
let restoreLocks: (() => void) | undefined
beforeEach(() => {
  restoreLocks = installTestWebLocks()
  Object.defineProperty(window, 'innerWidth', { value: 1440, configurable: true })
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})
afterEach(() => {
  restoreLocks?.()
  restoreLocks = undefined
  root.dispose()
  container.remove()
  localStorage.clear()
})
async function settle(ms = 10) {
  await new Promise((resolve) => setTimeout(resolve, ms))
  root.flush()
}
function button(label: string, index = 0) {
  const el = Array.from(container.querySelectorAll('button')).filter(
    (b) => b.textContent?.trim() === label,
  )[index]
  expect(el, label).toBeDefined()
  return el!
}
async function press(label: string, index = 0) {
  button(label, index).click()
  await settle()
}
function field(selector: string) {
  const el = container.querySelector<HTMLInputElement>(selector)
  expect(el, selector).not.toBeNull()
  return el!
}
async function type(selector: string, value: string, ms = 10) {
  const el = field(selector)
  el.value = value
  el.dispatchEvent(new Event('input', { bubbles: true }))
  await settle(ms)
}
async function studio(client: StudioReadClient) {
  root.render(
    <OrchestratorStudio
      studioClient={client}
      studioWriteClient={createOfflineStudioWriteClient()}
    />,
  )
  root.flush()
  await settle(30)
}
async function modal(mode: StudioReadClient['mode'] = 'offline') {
  const readClient = { ...createOfflineStudioClient(), mode }
  const writer = createOfflineStudioWriteClient()
  const single = await readClient.getSingleUdo('ORCH', id)
  function show(
    lifecycle: UdoLifecycleState,
    auth: UdoActionSecurity | null = security,
    conflict = false,
    empty = false,
  ) {
    const doc = openWorkbenchDoc({
      family: 'orchestration',
      single: { ...single, lifecycle, omwObjectName: empty ? '' : id },
    })
    if (doc.family !== 'orchestration') {
      throw new Error('Expected orchestration')
    }
    const props = {
      doc: conflict
        ? {
            ...doc,
            conflict: {
              reason: 'draft-baseline-mismatch' as const,
              baseFingerprint: 'old',
              serverFingerprint: 'new',
            },
          }
        : doc,
      readClient,
      writeClient: writer,
      dependencies: [],
      usages: [],
      canvasAttention: [],
      captureTicket: () => ({
        sessionId: 1,
        docLoadId: 1,
        revision: 0,
        family: doc.family,
        omwObjectName: id,
        baseFingerprint: doc.baseFingerprint,
      }),
      isDocumentTicketCurrent: () => true,
      onAppliedWrite: vi.fn(),
      onClose: vi.fn(),
      ...(!auth ? {} : { securityState: 'ready' as const, security: auth }),
    }
    root.render(
      <>
        <Button size="sm" variant="primary">
          Reference
        </Button>
        <LifecycleModal {...props} />
      </>,
    )
    root.flush()
  }
  return { writer, show }
}
function enabled() {
  return labels.filter((label) => !button(label).disabled)
}
it('blocks Studio writes while checking permissions and after a rejected check', async () => {
  const pending = Promise.withResolvers<UdoActionSecurity>()
  await studio({ ...createOfflineStudioClient(), getActionSecurity: () => pending.promise })
  const inspector = () =>
    container.querySelector('aside[aria-label="Step and Orchestration Inspector"]')?.textContent
  expect(inspector()).toContain('Checking your permissions in JD Edwards.')
  await press('Lifecycle and publishing')
  expect(enabled()).toEqual([])
  pending.reject(new Error('unavailable'))
  await settle()
  const reason = 'Could not verify your permissions. Check your connection and try again.'
  expect(inspector()).toContain(reason)
  expect(container.querySelector('dialog')?.textContent).toContain(reason)
  expect(enabled()).toEqual([])
})
it('shows role denial in Studio and disables every write for a disabled object type', async () => {
  await studio({
    ...createOfflineStudioClient(),
    getActionSecurity: async () => ({ ...security, objectTypeEnabled: false }),
  })
  const reason =
    'UDO security has turned off this object type for your role. Ask a security administrator to turn it on.'
  expect(
    container.querySelector('aside[aria-label="Step and Orchestration Inspector"]')?.textContent,
  ).toContain(reason)
  await press('Lifecycle and publishing')
  expect(enabled()).toEqual([])
  expect(container.querySelector('dialog')?.textContent).toContain(reason)
})
it('changes the primary action and gates every write by lifecycle and authority', async () => {
  const { show } = await modal()
  show('shared')
  expect(enabled()).toEqual(['Reserve', 'Save as a copy'])
  expect(button('Reserve').className).toBe(button('Reference').className)
  expect(button('Save to SANDBOX').title).toContain('Reserve the shared object')
  show('shared', { ...security, reserveAuthority: false })
  expect(enabled()).toEqual(['Save as a copy'])
  show('reserved')
  await type('#lc-approver-note', 'Ready for review')
  show('shared')
  expect(button('Request publication').disabled).toBe(true)
  for (const state of ['personal', 'draft', 'rework', 'reserved'] as const) {
    show(state)
    expect(button('Save to SANDBOX').className).toBe(button('Reference').className)
    expect(enabled()).toEqual(
      state === 'reserved' ? labels.slice(1) : [labels[1], labels[3], labels[4]],
    )
  }
  show('reserved', { ...security, createAuthority: false })
  expect(enabled()).toEqual(['Unreserve', 'Request publication'])
  show('reserved', { ...security, reserveAuthority: false, publishAuthority: false })
  expect(enabled()).toEqual(['Save to SANDBOX', 'Save as a copy'])
  show('reserved', null)
  expect(enabled()).toEqual([])
  show('reserved', { ...security, udoType: 'SREQ' })
  expect(enabled()).toEqual([])
  show('pendingApproval')
  expect(enabled()).toEqual([])
  expect(container.textContent).toContain('Wait for approval before making changes.')
  show('inactive')
  expect(enabled()).toEqual(['Save as a copy'])
  expect(container.textContent).toContain('This object is inactive.')
  show('reserved', security, true)
  expect(enabled()).toEqual([])
  expect(container.textContent).toContain('Resolve the conflict before making changes.')
  show('draft', security, false, true)
  expect(enabled()).toEqual([])
  expect(container.textContent).toContain('Open an object to see the available actions.')
})
it('shares the project with the checklist and sends it with all five lifecycle actions', async () => {
  const { show, writer } = await modal()
  const reserve = vi.spyOn(writer, 'reserveUdo')
  const save = vi.spyOn(writer, 'saveUdo')
  const release = vi.spyOn(writer, 'unreserveUdo')
  const copy = vi.spyOn(writer, 'saveAsUdo')
  const publish = vi.spyOn(writer, 'requestPublish')
  show('shared')
  await type('#omw-project', 'PRJ_42')
  await press('Promotion checklist')
  expect(field('#omw-project').value).toBe('PRJ_42')
  await type('#omw-project', ' PRJ_99 ')
  await press('Reserve and save')
  await press('Reserve')
  show('reserved')
  await press('Save to SANDBOX')
  await press('Unreserve')
  await press('Save as a copy')
  await type('#lc-approver-note', 'Reviewed')
  await press('Request publication')
  expect(reserve.mock.calls[0]?.[2]).toBe('PRJ_99')
  expect(save.mock.calls[0]?.[3]?.tokenProjectName).toBe('PRJ_99')
  expect(release.mock.calls[0]?.[2]).toBe('PRJ_99')
  expect(copy.mock.calls[0]?.[0].tokenProjectName).toBe('PRJ_99')
  expect(publish.mock.calls[0]?.[3]).toBe('PRJ_99')
})
it('edits and deletes the selected note and allocates new sequences without replacing note one', async () => {
  const { show, writer } = await modal()
  await writer.updateNote('ORCH', id, 'One')
  await writer.updateNote('ORCH', id, 'Two')
  const update = vi.spyOn(writer, 'updateNote')
  const remove = vi.spyOn(writer, 'deleteNote')
  show('personal')
  await press('Notes')
  await press('Load notes')
  expect(button('Notes (2)').getAttribute('aria-expanded')).toBe('true')
  expect(container.textContent).toContain('#1')
  expect(container.textContent).toContain('#2')
  await press('Edit', 1)
  expect(field('#lc-udo-note').value).toBe('Two')
  await type('#omw-project', 'PRJ_55')
  await type('#lc-udo-note', 'Changed')
  await press('Save Note')
  expect(update.mock.calls[0]?.[3]).toMatchObject({ noteSequence: 2, tokenProjectName: 'PRJ_55' })
  await press('Edit', 0)
  await press('New note')
  expect(field('#lc-udo-note').value).toBe('')
  await type('#lc-udo-note', 'Three')
  await press('Save Note')
  expect(update.mock.calls[1]?.[3]).not.toHaveProperty('noteSequence')
  expect(update.mock.calls[1]?.[3]?.tokenProjectName).toBe('PRJ_55')
  expect(container.textContent).toContain('#3')
  await press('Refresh notes')
  await press('Delete', 1)
  expect(remove.mock.calls[0]?.[2]).toMatchObject({ noteSequence: 2, tokenProjectName: 'PRJ_55' })
  expect((await writer.getNotes('ORCH', id)).map((n) => n.text)).toEqual(['One', 'Three'])
  show('pendingApproval')
  expect(button('Delete').disabled).toBe(true)
  expect(button('Edit').disabled).toBe(true)
})
it('allocates the next live note after the highest sequence', async () => {
  const { show, writer } = await modal('live')
  const note = { noteId: 'a', noteSequence: 7, text: 'Review', author: 'JDE', updatedAt: '' }
  vi.spyOn(writer, 'getNotes').mockResolvedValue([note, { ...note, noteId: 'b', noteSequence: 2 }])
  const update = vi
    .spyOn(writer, 'updateNote')
    .mockResolvedValue({ ...note, noteId: 'c', noteSequence: 8, text: 'Done' })
  show('reserved')
  await press('Notes')
  await press('Load notes')
  await press('New note')
  await type('#lc-udo-note', 'Done')
  await press('Save Note')
  expect(update.mock.calls[0]?.[3]).toMatchObject({
    noteSequence: 8,
    tokenProjectName: 'PRJ_41_ORCH',
  })
})
it('keeps 175 picker IDs searchable and resolves descriptions by ID despite colliding names', async () => {
  const base = createOfflineStudioClient()
  const [sample] = await base.listComponentTree('data_request')
  const items = Array.from({ length: 175 }, (_, i) => ({
    ...sample!,
    omwObjectName: 'KEY_' + Math.floor(i / 45) + String(i % 45).padStart(2, '0'),
    name: i === 166 ? 'KEY_000' : 'Query ' + (i % 167),
    description: 'Object number ' + i + ' selected',
  }))
  await studio({
    ...base,
    listComponentTree: async (family) =>
      family === 'data_request' ? items : base.listComponentTree(family),
    async getSingleUdo(t, k) {
      const single = await base.getSingleUdo(t, k)
      return {
        ...single,
        lifecycle: 'reserved',
        metaData: {
          ...single.metaData,
          orchestrationSteps: [
            {
              id: 'lookup',
              type: 'ServiceRequest',
              subType: 'DATA_REQUEST',
              name: 'Lookup',
              omwObjectName: 'KEY_000',
            },
          ],
        },
      }
    },
  })
  container.querySelector<HTMLElement>('[data-step-id="lookup"]')!.click()
  await settle()
  const selector = '#insp-step-udo-lookup'
  field(selector).dispatchEvent(new FocusEvent('focus', { bubbles: true }))
  await settle(220)
  expect(container.textContent).toContain('+125 more matches')
  const options = () => Array.from(container.querySelectorAll<HTMLElement>('aside [role="option"]'))
  const all = new Set<string>()
  for (let i = 0; i < 4; i++) {
    await type(selector, 'key_' + i, 210)
    for (const option of options()) {
      all.add(option.textContent!.slice(-7))
    }
  }
  expect(all).toEqual(new Set(items.map((item) => item.omwObjectName)))
  await type(selector, 'Query 0', 210)
  expect(options().map((o) => o.textContent)).toEqual(['Query 0KEY_000', 'Query 0KEY_332'])
  options()[1]!.click()
  await settle()
  expect(container.textContent).toContain('Object number 167 selected')
  field(selector).dispatchEvent(new FocusEvent('focus', { bubbles: true }))
  await type(selector, 'Query 0', 210)
  options()[0]!.click()
  await settle()
  expect(
    container.querySelector('aside[aria-label="Step and Orchestration Inspector"]')?.textContent,
  ).toContain('Object number 0 selected')
})
it('opens with notes collapsed and gates lifecycle actions as ownership changes', async () => {
  const { show } = await modal()
  for (const state of ['shared', 'reserved', 'personal'] as const) {
    show(state)
    expect(button('Reserve').disabled).toBe(state !== 'shared')
    expect(button('Save to SANDBOX').disabled).toBe(state === 'shared')
    expect(button('Unreserve').disabled).toBe(state !== 'reserved')
    expect(button(state === 'shared' ? 'Reserve' : 'Save to SANDBOX').className).toBe(
      button('Reference').className,
    )
    expect(container.textContent).not.toContain('Load notes')
    expect(button('Notes').getAttribute('aria-expanded')).toBe('false')
    await press('Notes')
    expect(button('Notes').getAttribute('aria-expanded')).toBe('true')
    expect(button('Load notes').disabled).toBe(false)
    await press('Notes')
  }
})

it('keeps all lifecycle views outside the body that scrolls to Notes', async () => {
  Object.defineProperty(window, 'innerWidth', { value: 1000, configurable: true })
  Object.defineProperty(window, 'innerHeight', { value: 760, configurable: true })
  const { show } = await modal()
  show('shared')
  const regions = [...container.querySelectorAll<HTMLElement>('dialog > div > div')]
  const body = regions.find((region) => region.contains(button('Notes')))!
  const tabs = container.querySelector('[aria-label="Lifecycle and publishing views"]')!
  body.scrollTop = 400
  expect(body.contains(tabs)).toBe(false)
  expect(body.previousElementSibling?.contains(tabs)).toBe(true)
  expect([...tabs.querySelectorAll('button')].map((b) => b.textContent)).toEqual([
    'Reserve and save',
    'Promotion checklist',
    'Compare environments',
    'Import diff',
    'Studio ZIP',
  ])
})
