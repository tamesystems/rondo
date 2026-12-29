import type { EnterpriseOne } from '@tamesystems/rondo-host'
import { describe, expect, it, vi } from 'vite-plus/test'

import { parseStackSpec, StackSession, type StackSpec } from './core.ts'
import { createMemoryStackRuntimeEnv } from './testing.ts'

function mustParseSpec(raw: unknown): StackSpec {
  const parsed = parseStackSpec(raw)
  if (!parsed.ok) {
    throw new Error(parsed.errors.join('; '))
  }
  return parsed.spec
}

function baseE1(overrides?: Partial<EnterpriseOne>): EnterpriseOne {
  return {
    user: { userId: 'OP01', environment: 'JPD920', role: '*ALL' },
    client: { invoke: vi.fn(async () => ({})) },
    ...overrides,
  }
}

describe('StackSession extracted controller edge paths', () => {
  it('discardPendingDraft clears pending recovered draft from state and storage', async () => {
    const env = createMemoryStackRuntimeEnv('edge-draft', { effectMode: 'live' })
    const spec = mustParseSpec({
      version: 1,
      initialCard: 'main',
      meta: {
        id: 'draft-discard-test',
        title: 'Draft Discard',
        draft: { keys: ['note'], resume: 'prompt' },
      },
      initialState: { note: '' },
      orchestrations: {},
      cards: [{ id: 'main', title: 'Main', blocks: [] }],
    })
    const e1 = baseE1()

    const writer = new StackSession(() => undefined, env)
    writer.sync(spec, e1)
    writer.startCurrentCard()
    await new Promise((r) => setTimeout(r, 0))
    writer.setState('note', 'Saved draft text')
    await writer.flushDraftWrites()
    writer.dispose()

    const reader = new StackSession(() => undefined, env)
    reader.sync(spec, e1)
    reader.startCurrentCard()
    await new Promise((r) => setTimeout(r, 10))
    expect(reader.snapshot.pendingDraft?.values['note']).toBe('Saved draft text')

    await reader.discardPendingDraft()
    expect(reader.snapshot.pendingDraft).toBeUndefined()
    reader.dispose()

    // Re-mounting after discard finds no pending draft in storage
    const reader2 = new StackSession(() => undefined, env)
    reader2.sync(spec, e1)
    reader2.startCurrentCard()
    await new Promise((r) => setTimeout(r, 10))
    expect(reader2.snapshot.pendingDraft).toBeUndefined()
    reader2.dispose()
  })

  it('mutating script with confirmMessage prompts for confirmation before running', async () => {
    const env = {
      ...createMemoryStackRuntimeEnv('edge-script', { effectMode: 'live' }),
      checkScriptSupport: () => ({ supported: true }),
    }
    const spec = mustParseSpec({
      version: 1,
      initialCard: 'main',
      meta: { id: 'script-confirm-test', title: 'Script Confirm' },
      initialState: { ran: false },
      orchestrations: {},
      scripts: {
        postAdjust: {
          label: 'Post Adjustment',
          mutates: true,
          confirmTitle: 'Confirm Script Post?',
          confirmMessage: 'Post inventory adjustment via script?',
          confirmActionLabel: 'Post Now',
          code: 'return { status: "success", message: "Posted" }',
        },
      },
      cards: [{ id: 'main', title: 'Main', blocks: [] }],
    })

    const session = new StackSession(() => undefined, env)
    session.sync(spec, baseE1())
    const outcome = await session.runActions([{ type: 'runScript', scriptId: 'postAdjust' }])
    expect(outcome).toBe('suspended')
    expect(session.snapshot.pendingConfirm?.title).toBe('Confirm Script Post?')
    expect(session.snapshot.pendingConfirm?.message).toBe('Post inventory adjustment via script?')
    expect(session.snapshot.pendingConfirm?.actionLabel).toBe('Post Now')
    session.dismissConfirm()
    expect(session.snapshot.pendingConfirm).toBeUndefined()
    session.dispose()
  })

  it('hydrateCurrentBranchScope re-hydrates branch-scoped draft cleanly and refreshOfflineSnapshots re-fetches resources', async () => {
    const env = createMemoryStackRuntimeEnv('edge-branch', { effectMode: 'live' })
    const invoke = vi.fn(async () => ({ rows: [{ id: 1 }] }))
    const e1: EnterpriseOne = {
      user: { userId: 'OP01', environment: 'JPD920', role: '*ALL' },
      client: { invoke },
    }
    const spec = mustParseSpec({
      version: 1,
      initialCard: 'main',
      meta: {
        id: 'branch-refresh-test',
        title: 'Branch Refresh',
        draft: { keys: ['val'], resume: 'prompt' },
      },
      initialState: { val: '', items: [] },
      orchestrations: {
        loadItems: {
          name: 'ORCH_LOAD',
          label: 'Load Items',
          mode: 'query',
          inputFormat: 'inputs',
          resultPath: 'rows',
        },
      },
      resources: {
        itemsRes: {
          binding: 'loadItems',
          targetStateKey: 'items',
          params: {},
        },
      },
      cards: [{ id: 'main', title: 'Main', blocks: [] }],
    })

    const session = new StackSession(() => undefined, env)
    session.sync(spec, e1)
    session.startCurrentCard()
    await new Promise((r) => setTimeout(r, 10))
    expect(invoke).toHaveBeenCalledTimes(1)

    session.refreshOfflineSnapshots()
    await new Promise((r) => setTimeout(r, 10))
    expect(invoke).toHaveBeenCalledTimes(2)

    session.hydrateCurrentBranchScope()
    await new Promise((r) => setTimeout(r, 10))
    expect(session.snapshot.notice).toBeUndefined()
    session.dispose()
  })

  it('reactive mediaObject resource loads native attachments and surfaces failure notice on error', async () => {
    const env = createMemoryStackRuntimeEnv('edge-mo', { effectMode: 'live' })
    let failMo = false
    const callAISService = vi.fn(async (endpoint: string) => {
      if (failMo) {
        throw new Error('Media Object server unreachable')
      }
      if (endpoint.includes('gettext')) {
        return { text: 'Inspect pallet before shipping' }
      }
      return { mediaObjects: [{ sequence: 1, itemName: 'Photo.jpg', moType: 2, link: '' }] }
    })
    const e1: EnterpriseOne = {
      user: { userId: 'OP01', environment: 'JPD920', role: '*ALL' },
      client: { invoke: vi.fn(async () => ({})), callAISService },
    }
    const spec = mustParseSpec({
      version: 1,
      initialCard: 'main',
      meta: { id: 'reactive-mo-test', title: 'Reactive MO' },
      initialState: { orderKey: '1001', orderNotes: undefined },
      orchestrations: {},
      resources: {
        notesRes: {
          mediaObject: {
            structure: 'ABGT',
            keyInputs: [{ $state: 'orderKey' }],
          },
          targetStateKey: 'orderNotes',
        },
      },
      cards: [{ id: 'main', title: 'Main', blocks: [] }],
    })

    const session = new StackSession(() => undefined, env)
    session.sync(spec, e1)
    session.startCurrentCard()
    await new Promise((r) => setTimeout(r, 15))
    expect(session.snapshot.state['orderNotes']).toMatchObject({
      text: 'Inspect pallet before shipping',
    })

    failMo = true
    session.setState('orderKey', '1002')
    await new Promise((r) => setTimeout(r, 15))
    expect(session.snapshot.notice?.status).toBe('failure')
    expect(session.snapshot.notice?.guidance).toContain('Media Object server unreachable')

    // dismissPdfPreview is a safe no-op when no preview is active
    session.dismissPdfPreview()
    expect(session.snapshot.activePdfPreview).toBeUndefined()
    session.dispose()
  })
})
