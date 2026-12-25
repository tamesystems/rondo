// @vitest-environment happy-dom
import { OutcomeUnknownError } from '@tamesystems/rondo-host'
import {
  listUnresolvedStudioClaims,
  resolveStudioDurableJournalStore,
} from '@tamesystems/rondo-stacks/core'
import { createRoot } from 'remix/component'
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vite-plus/test'

import {
  createOfflineStudioClient,
  createOfflineStudioWriteClient,
  LifecycleModal,
  StudioConflictError,
  type LifecycleModalProps,
} from './index.ts'
import { parseOrchestrationMetadata } from './graph-ir.ts'
import type { UdoLifecycleState } from './udo-catalog.ts'
import {
  currentWireSnapshot,
  openWorkbenchDoc,
  pushWorkbenchPatches,
  toLifecycleEnvelope,
} from './workbench-doc.ts'
import { installTestWebLocks } from './test/web-locks.ts'

CSSStyleSheet.prototype.insertRule = () => 0

const id = 'ORCH_260101001'
const APPLIED = 'I checked JD Edwards: change applied'
const NOT_APPLIED = 'I checked JD Edwards: change not applied'
const RECONCILE = 'Reconcile with Server'
const UNCONFIRMED = 'Ambiguous write outcome'
const security = {
  udoType: 'ORCH',
  objectTypeEnabled: true,
  createAuthority: true,
  reserveAuthority: true,
  publishAuthority: true,
} as const

const cases = [
  { action: 'reserve', method: 'reserveUdo', button: 'Reserve', lifecycle: 'shared' },
  { action: 'unreserve', method: 'unreserveUdo', button: 'Unreserve', lifecycle: 'reserved' },
  { action: 'save', method: 'saveUdo', button: 'Save to SANDBOX', lifecycle: 'reserved' },
  { action: 'saveAs', method: 'saveAsUdo', button: 'Save as a copy', lifecycle: 'reserved' },
  {
    action: 'publish',
    method: 'requestPublish',
    button: 'Request publication',
    lifecycle: 'reserved',
  },
  { action: 'updateNote', method: 'updateNote', button: 'Save Note', lifecycle: 'reserved' },
  { action: 'deleteNote', method: 'deleteNote', button: 'Delete', lifecycle: 'reserved' },
] as const
type Case = (typeof cases)[number]
const save = cases[2]

let root: ReturnType<typeof createRoot>
let container: HTMLElement
let restoreLocks: (() => void) | undefined
beforeEach(() => {
  restoreLocks = installTestWebLocks()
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

async function settle() {
  await new Promise((resolve) => setTimeout(resolve, 15))
  root.flush()
}
function button(label: string) {
  const found = [...container.querySelectorAll('button')].find(
    (b) => b.textContent?.trim() === label,
  )
  expect(found, label).toBeDefined()
  return found!
}
async function press(label: string) {
  button(label).click()
  await settle()
}
async function type(selector: string, value: string) {
  const el = container.querySelector<HTMLInputElement>(selector)!
  el.value = value
  el.dispatchEvent(new Event('input', { bubbles: true }))
  await settle()
}

async function workspace() {
  const base = createOfflineStudioClient()
  const single = await base.getSingleUdo('ORCH', id)
  const writer = createOfflineStudioWriteClient()
  await writer.updateNote('ORCH', id, 'First note')
  const spies = Object.fromEntries(
    cases.map(({ method }) => [method, vi.spyOn(writer, method)]),
  ) as unknown as Record<Case['method'], Mock<(...args: unknown[]) => Promise<unknown>>>
  const journalStore = resolveStudioDurableJournalStore()!
  const server = { current: { ...single } as typeof single, offline: false }
  const readClient = {
    ...base,
    getSingleUdo: vi.fn(async () => {
      if (server.offline) {
        throw new Error('Connection refused')
      }
      return server.current
    }),
  }
  function draft(lifecycle: UdoLifecycleState, description?: string) {
    server.current = { ...single, lifecycle }
    const doc = openWorkbenchDoc({ family: 'orchestration', single: server.current })
    return description === undefined
      ? doc
      : pushWorkbenchPatches(doc, [{ op: 'set', path: ['description'], value: description }])
  }
  let doc = draft('reserved', 'Edited locally')
  async function open(overrides: Partial<LifecycleModalProps> = {}) {
    root.dispose()
    root = createRoot(container)
    root.render(
      <LifecycleModal
        canvasAttention={[]}
        doc={doc}
        readClient={readClient}
        writeClient={writer}
        journalStore={journalStore}
        dependencies={[]}
        usages={[]}
        securityState="ready"
        security={security}
        captureTicket={() => ({
          sessionId: 1,
          docLoadId: 1,
          revision: 0,
          family: doc.family,
          omwObjectName: id,
          baseFingerprint: doc.baseFingerprint,
        })}
        isDocumentTicketCurrent={() => true}
        onAppliedWrite={vi.fn()}
        onClose={vi.fn()}
        {...overrides}
      />,
    )
    root.flush()
    await settle()
  }
  async function openNotes() {
    await press('Notes')
    await press('Load notes')
    await type('#lc-udo-note', 'Second note')
  }
  async function run(testCase: Case) {
    if (testCase.action === 'publish') {
      await type('#lc-approver-note', 'Ready for review')
    }
    if (testCase.action === 'updateNote' || testCase.action === 'deleteNote') {
      await openNotes()
    }
    await press(testCase.button)
  }
  return {
    writer,
    spies,
    server,
    single,
    journalStore,
    draft,
    open,
    openNotes,
    run,
    use: (next: typeof doc) => (doc = next),
    current: () => doc,
    unresolved: () => listUnresolvedStudioClaims(journalStore),
  }
}
type Workspace = Awaited<ReturnType<typeof workspace>>

/** Leaves an unconfirmed claim behind and forgets the call that made it. */
async function leaveUnconfirmed(w: Workspace, testCase: Case, error: Error) {
  w.spies[testCase.method].mockRejectedValue(error)
  await w.open()
  await w.run(testCase)
  expect(w.spies[testCase.method]).toHaveBeenCalledOnce()
  for (const spy of Object.values(w.spies)) {
    spy.mockClear()
  }
}

async function expectEveryWriteRefused(w: Workspace) {
  expect(container.textContent).toContain(UNCONFIRMED)
  await w.openNotes()
  await type('#lc-approver-note', 'Ready for review')
  for (const { button: label } of cases) {
    expect(button(label).disabled, label).toBe(true)
    button(label).disabled = false
    await press(label)
  }
  for (const spy of Object.values(w.spies)) {
    expect(spy).not.toHaveBeenCalled()
  }
}

describe('pr-3-2 durable lifecycle claims', () => {
  it.each(cases)(
    'AT1: $action holds a durable claim while it is sent and releases it once confirmed',
    async (testCase) => {
      const w = await workspace()
      w.use(w.draft(testCase.lifecycle))
      const during: unknown[] = []
      const send = createOfflineStudioWriteClient()
      w.spies[testCase.method].mockImplementation(async (...args: unknown[]) => {
        during.push(...(await w.unresolved()))
        return Reflect.apply(send[testCase.method] as (...a: unknown[]) => unknown, send, args)
      })
      await w.open()
      await w.run(testCase)
      expect(w.spies[testCase.method]).toHaveBeenCalledOnce()
      expect(during).toEqual([
        expect.objectContaining({
          status: 'pending',
          payload: {
            intent: expect.objectContaining({
              kind: 'studioLifecycleWrite',
              action: testCase.action,
              omwObjectName: id,
              udoType: 'ORCH',
            }),
          },
        }),
      ])
      expect(await w.unresolved()).toEqual([])
      expect(container.textContent).not.toContain(UNCONFIRMED)
    },
  )

  it.each(cases)(
    'AT2: an unconfirmed $action blocks every lifecycle write after the modal is reopened',
    async (testCase) => {
      const w = await workspace()
      w.use(w.draft(testCase.lifecycle))
      await leaveUnconfirmed(w, testCase, new OutcomeUnknownError('Lost the Studio reply.'))
      expect(container.textContent).toContain('Lost the Studio reply.')
      w.use(w.draft('reserved'))
      await w.open()
      await expectEveryWriteRefused(w)
      expect(await w.unresolved()).toHaveLength(1)
    },
  )

  it('AT2: an untyped HTTP 503 failure stays unconfirmed and shows its reason', async () => {
    const w = await workspace()
    await leaveUnconfirmed(w, save, new Error('Server returned HTTP 503'))
    expect(container.textContent).toContain('Studio write outcome is unconfirmed')
    expect(container.textContent).toContain('Server returned HTTP 503')
    await w.open()
    await expectEveryWriteRefused(w)
  })

  it.each(['diverged', 'unreachable'] as const)(
    'AT3: keeps the claim when reconciliation is %s',
    async (status) => {
      const w = await workspace()
      await leaveUnconfirmed(w, save, new OutcomeUnknownError('Timed out.'))
      if (status === 'unreachable') {
        w.server.offline = true
      } else {
        w.server.current = {
          ...w.server.current,
          metaData: { ...w.single.metaData, description: 'Changed by someone else' },
        }
      }
      await press(RECONCILE)
      expect(container.textContent).toContain(`Reconciliation: ${status.toUpperCase()}`)
      expect(await w.unresolved()).toHaveLength(1)
      await expectEveryWriteRefused(w)
      await w.open()
      await expectEveryWriteRefused(w)
    },
  )

  it.each(['committed', 'not_committed'] as const)(
    'AT4: clears the claim when reconciliation is %s and accepts the next save',
    async (status) => {
      const w = await workspace()
      await leaveUnconfirmed(w, save, new OutcomeUnknownError('Timed out.'))
      if (status === 'committed') {
        const metaData = currentWireSnapshot(w.current())
        const { description } = toLifecycleEnvelope(w.current())
        w.server.current = { ...w.server.current, metaData, description }
      }
      await w.open()
      await press(RECONCILE)
      expect(container.textContent).toContain(`Reconciliation: ${status.toUpperCase()}`)
      expect(await w.unresolved()).toEqual([])
      expect(container.textContent).not.toContain(UNCONFIRMED)
      w.spies.saveUdo.mockResolvedValue({
        omwObjectName: id,
        lifecycle: 'reserved',
        newFingerprint: 'next',
        message: 'Saved again.',
      })
      await press('Save to SANDBOX')
      expect(w.spies.saveUdo).toHaveBeenCalledOnce()
      expect(container.textContent).toContain('Saved again.')
    },
  )

  it('AT4: does not trust a snapshot match after the draft changed since the unconfirmed save', async () => {
    const w = await workspace()
    await leaveUnconfirmed(w, save, new OutcomeUnknownError('Timed out.'))
    w.use(w.draft('reserved', 'A different edit'))
    await w.open()
    await press(RECONCILE)
    expect(container.textContent).toContain('Reconciliation: DIVERGED')
    expect(await w.unresolved()).toHaveLength(1)
  })

  it.each([
    ['pendingApproval', 'COMMITTED', 0],
    ['reserved', 'NOT_COMMITTED', 0],
    ['rework', 'DIVERGED', 1],
  ] as const)(
    'AT4: judges an unconfirmed publication by the server status %s, not by unchanged content',
    async (lifecycle, shown, left) => {
      const w = await workspace()
      await leaveUnconfirmed(w, cases[4], new OutcomeUnknownError('Timed out.'))
      w.server.current = { ...w.server.current, lifecycle }
      await press(RECONCILE)
      expect(container.textContent).toContain(`Reconciliation: ${shown}`)
      expect(await w.unresolved()).toHaveLength(left)
    },
  )

  it.each([cases[3], cases[5], cases[6]])(
    'AT5: never clears an unconfirmed $action from the snapshot, only when the operator attests',
    async (testCase) => {
      const w = await workspace()
      await leaveUnconfirmed(w, testCase, new OutcomeUnknownError('Timed out.'))
      await w.open()
      await press(RECONCILE)
      expect(container.textContent).toContain('Reconciliation: DIVERGED')
      expect(await w.unresolved()).toHaveLength(1)
      await w.open()
      await press(NOT_APPLIED)
      expect(await w.unresolved()).toEqual([])
      expect(button('Save to SANDBOX').disabled).toBe(false)
    },
  )

  it.each([APPLIED, NOT_APPLIED])(
    'AT5: "%s" clears a diverged save claim and unlocks lifecycle actions',
    async (label) => {
      const w = await workspace()
      await leaveUnconfirmed(w, save, new OutcomeUnknownError('Timed out.'))
      w.server.offline = true
      await press(RECONCILE)
      await press(label)
      expect(await w.unresolved()).toEqual([])
      expect(container.textContent).not.toContain(UNCONFIRMED)
      await w.open()
      w.spies.saveUdo.mockReset()
      await press('Save to SANDBOX')
      expect(w.spies.saveUdo).toHaveBeenCalledOnce()
    },
  )

  it('releases the claim when Studio reports a conflict before anything is sent', async () => {
    const w = await workspace()
    w.spies.saveUdo.mockRejectedValue(
      new StudioConflictError({
        omwObjectName: id,
        expectedFingerprint: 'old',
        actualFingerprint: 'new',
        serverDoc: parseOrchestrationMetadata(w.single.metaData, { omwObjectName: id }),
      }),
    )
    await w.open()
    await press('Save to SANDBOX')
    expect(container.textContent).toContain('Optimistic concurrency conflict')
    expect(await w.unresolved()).toEqual([])
    expect(button('Save to SANDBOX').disabled).toBe(false)
  })

  it('refuses to clear a claim while its request is still being sent in another window', async () => {
    const w = await workspace()
    const reply = Promise.withResolvers<unknown>()
    w.spies.saveUdo.mockReturnValue(reply.promise)
    await w.open()
    await press('Save to SANDBOX')
    await w.open()
    await press(NOT_APPLIED)
    expect(container.textContent).toContain('Could not resolve the unconfirmed change')
    expect(await w.unresolved()).toHaveLength(1)
    expect(button('Save to SANDBOX').disabled).toBe(true)
    reply.resolve({
      omwObjectName: id,
      lifecycle: 'reserved',
      newFingerprint: 'next',
      message: 'Saved.',
    })
    await settle()
    expect(await w.unresolved()).toEqual([])
    await press(RECONCILE)
    expect(container.textContent).not.toContain(UNCONFIRMED)
  })

  it('keeps blocking when the journal cannot be read', async () => {
    const w = await workspace()
    const journalStore = Object.create(w.journalStore) as typeof w.journalStore
    vi.spyOn(journalStore, 'read').mockRejectedValue(new Error('Storage is corrupted'))
    await w.open({ journalStore })
    expect(container.textContent).toContain('Storage is corrupted')
    await expectEveryWriteRefused(w)
  })

  it('never writes a replacement connection secret to the journal', async () => {
    const w = await workspace()
    const single = await createOfflineStudioClient().getSingleUdo('CONNECTIONS', 'CONN_260101060')
    const doc = openWorkbenchDoc({
      family: 'connection',
      single: { ...single, lifecycle: 'personal' },
    })
    w.spies.saveUdo.mockRejectedValue(new OutcomeUnknownError('Timed out.'))
    await w.open({
      doc,
      security: { ...security, udoType: doc.server.udoType },
      pendingConnectionSecrets: [
        { target: { kind: 'field', field: 'password' }, nextValue: 'hunter2-plaintext' },
      ],
    })
    await press('Save to SANDBOX')
    expect(await w.unresolved()).toHaveLength(1)
    expect(JSON.stringify(w.spies.saveUdo.mock.calls)).toContain('hunter2-plaintext')
    expect(JSON.stringify(await w.journalStore.list(''))).not.toContain('hunter2-plaintext')
  })

  it('A14-7: redacts echoed staged connection secrets and auth tokens from journal records and statusBanner', async () => {
    const w = await workspace()
    const single = await createOfflineStudioClient().getSingleUdo('CONNECTIONS', 'CONN_260101060')
    const doc = openWorkbenchDoc({
      family: 'connection',
      single: { ...single, lifecycle: 'personal' },
    })
    w.spies.saveUdo.mockRejectedValue(
      new OutcomeUnknownError(
        'HTTP 500 timeout echoing hunter2-plaintext and Authorization: Bearer secret-jwt-token',
      ),
    )
    await w.open({
      doc,
      security: { ...security, udoType: doc.server.udoType },
      pendingConnectionSecrets: [
        { target: { kind: 'field', field: 'password' }, nextValue: 'hunter2-plaintext' },
      ],
    })
    await press('Save to SANDBOX')
    expect(await w.unresolved()).toHaveLength(1)
    const journalDump = JSON.stringify(await w.journalStore.list(''))
    expect(journalDump).not.toContain('hunter2-plaintext')
    expect(journalDump).not.toContain('secret-jwt-token')
    expect(container.textContent).not.toContain('hunter2-plaintext')
    expect(container.textContent).not.toContain('secret-jwt-token')
    expect(container.textContent).toContain('[REDACTED]')
  })
})
