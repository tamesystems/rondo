import { runDurableEffect } from '@tamesystems/durable-effects'
import { createMemoryJournalStore } from '@tamesystems/durable-effects/testing'
import { JdeConfigurationError } from '@tamesystems/jde-wire'
import type { EnterpriseOne } from '@tamesystems/rondo-host'
import { describe, expect, it, vi } from 'vite-plus/test'
import {
  bindingResultToDispatchResult,
  compileBindingWriteIntent,
  invokeMutation,
  parseStackSpec,
  readMutationCheckpointAsync,
  StackSession,
  validateBindingIntent,
  type MutationBinding,
  type StackSpec,
} from './core.ts'
import { createMemoryStackRuntimeEnv } from './testing.ts'

const write = { mode: 'mutation', name: 'POST', label: 'Post', inputFormat: 'inputs' } as const
const read = {
  mode: 'query',
  name: 'CHECK',
  label: 'Check',
  inputFormat: 'inputs',
  resultPath: 'rows',
} as const
const reconcileBinding = {
  bindingKey: 'check',
  inputs: { doc: '001' },
  match: { keys: ['doc'], expect: [{ field: 'qty' }] },
}
const mandatory = { requireReadback: true } as const
const ok = { jde__status: 'SUCCESS' }
const evidence = {
  requiredKeys: ['doc'],
  minAffectedRows: 1,
  affectedRowsPath: 'rowsUpdated',
  expectFields: { posted: true },
}
function spec(post: MutationBinding): StackSpec {
  return {
    version: 1,
    meta: { id: 'confirm', title: 'Confirm' },
    orchestrations: { post, check: read },
    initialState: {},
    initialCard: 'main',
    cards: [{ id: 'main', title: 'Main', blocks: [] }],
  }
}

describe('Stack mutation evidence', () => {
  it('requires a reconciliation query for mandatory readback at both ingress points', () => {
    const post = { ...write, confirmationEvidence: mandatory }
    expect(validateBindingIntent(post)).toContain('reconcileBinding')
    expect(parseStackSpec(spec(post)).ok).toBe(false)
    expect(parseStackSpec(spec({ ...post, reconcileBinding: { bindingKey: 'post' } })).ok).toBe(
      false,
    )
  })
  it('preserves all criteria and rejects ineffective criteria', () => {
    const valid = spec({
      ...write,
      confirmationEvidence: { ...mandatory, ...evidence },
      reconcileBinding,
    })
    expect(parseStackSpec(valid)).toEqual({ ok: true, spec: valid })
    for (const invalid of [
      {},
      { minAffectedRows: 0 },
      { minAffectedRows: 1.5 },
      { affectedRowsPath: 'rowsUpdated' },
      { requiredKeys: [' '] },
      { expectFields: {} },
      { misspelled: true },
    ]) {
      expect(parseStackSpec(spec({ ...write, confirmationEvidence: invalid })).ok).toBe(false)
    }
  })

  const formService = { formName: 'P4113_W4113A', formServiceAction: 'U' } as const
  const form = (rowsUpdated: number) => ({
    fs_P4113_W4113A: { errors: [], data: { gridData: { rowset: [] }, rowsUpdated } },
  })
  const formEvidence = { minAffectedRows: 1, affectedRowsPath: 'fs_P4113_W4113A.data.rowsUpdated' }
  it.each([
    [{ confirmationEvidence: evidence }, ok, 'unknown'],
    [{ confirmationEvidence: evidence }, { ...ok, message: 'Completed.' }, 'unknown'],
    [
      { confirmationEvidence: evidence },
      { ...ok, doc: '001', rowsUpdated: 1, posted: false },
      'unknown',
    ],
    [
      { confirmationEvidence: evidence },
      { ...ok, doc: '001', rowsUpdated: 1, posted: true },
      'success',
    ],
    [{ formService, confirmationEvidence: formEvidence }, form(0), 'unknown'],
    [{ formService, confirmationEvidence: formEvidence }, form(1), 'success'],
    [{ confirmationEvidence: mandatory, reconcileBinding }, ok, 'unknown'],
  ] as const)('settles %j with %j to %s', async (extra, reply, status) => {
    const binding = { ...write, ...extra }
    const e1: EnterpriseOne = {
      user: { userId: 'OP1' },
      client: { invoke: async () => reply, callAISService: async () => reply },
    }
    let result: Awaited<ReturnType<typeof invokeMutation>> | undefined
    await runDurableEffect({
      store: createMemoryJournalStore({ durability: 'strict' }),
      scopeKey: 'post',
      payload: { intent: compileBindingWriteIntent(binding, {}) },
      dispatch: async (attempt) => {
        result = await invokeMutation(e1, binding, attempt)
        return bindingResultToDispatchResult(result)
      },
    })
    expect(result).toMatchObject({
      kind: 'replied',
      outcome: {
        status,
        ...(status === 'unknown' ? { message: expect.stringMatching(/confirm|readback/i) } : {}),
      },
    })
  })

  const row = { doc: '001', qty: 3 }
  it.each([
    [{ rows: [row] }, 'success'],
    [{ rows: [] }, 'unknown'],
    [{ rows: [{ ...row, qty: 4 }] }, 'unknown'],
    [{ rows: [row, row] }, 'unknown'],
    [{ rows: [row], moreRecords: true }, 'unknown'],
    [{ jde__status: 'ERROR', rows: [row] }, 'unknown'],
    [new JdeConfigurationError('Read was not sent'), 'unknown'],
  ] as const)(
    'checks the posted record before releasing the checkpoint for %j',
    async (reply, status) => {
      const stack = spec({ ...write, confirmationEvidence: mandatory, reconcileBinding })
      const env = createMemoryStackRuntimeEnv('confirm', { effectMode: 'live' })
      const invoke = vi.fn(async (name: string) => {
        if (name === 'POST') {
          return ok
        }
        if (reply instanceof Error) {
          throw reply
        }
        return reply
      })
      const session = new StackSession(() => {}, env)
      session.sync(stack, { user: { userId: 'OP1', environment: 'JDV920' }, client: { invoke } })
      session.startCurrentCard()
      await session.runActions([{ type: 'callOrchestration', binding: 'post', inputs: row }])
      expect(invoke.mock.calls.map(([name]) => name)).toEqual(['POST', 'CHECK'])
      expect(session.snapshot.activity.find((a) => a.mode === 'mutation')?.status).toBe(status)
      const checkpoint = await readMutationCheckpointAsync(stack.meta.id, env)
      if (status === 'unknown') {
        expect(session.snapshot.pendingReconcile?.status).toBe('uncertain')
        expect(checkpoint).toMatchObject({ status: 'uncertain', reconcileInputs: { doc: '001' } })
      } else {
        expect(checkpoint).toBeUndefined()
        expect(session.snapshot.pendingReconcile).toBeUndefined()
      }
    },
  )
  it('never uses readback to override missing reply evidence', async () => {
    const stack = spec({
      ...write,
      confirmationEvidence: { ...mandatory, ...evidence },
      reconcileBinding,
    })
    const env = createMemoryStackRuntimeEnv('both', { effectMode: 'live' })
    const invoke = vi.fn(async () => ok)
    const session = new StackSession(() => {}, env)
    session.sync(stack, { user: { userId: 'OP1' }, client: { invoke } })
    session.startCurrentCard()
    await session.runActions([{ type: 'callOrchestration', binding: 'post', inputs: row }])
    expect(invoke).toHaveBeenCalledTimes(1)
    expect(session.snapshot.pendingReconcile?.status).toBe('uncertain')
  })

  it.each([
    [{ rows: [row] }, 'success'],
    [ok, 'unknown'],
    [{ rows: [] }, 'unknown'],
    [{ rows: [{}] }, 'unknown'],
    [{ rows: [row, row] }, 'unknown'],
  ] as const)(
    'requires a single record from a scoped query without match rules for %j',
    async (reply, status) => {
      const stack = spec({
        ...write,
        confirmationEvidence: { ...mandatory, ...evidence },
        reconcileBinding: { bindingKey: 'check', inputs: { doc: '001' } },
      })
      const env = createMemoryStackRuntimeEnv('scoped', { effectMode: 'live' })
      let pending: string | undefined
      const invoke = vi.fn(async (name: string) => {
        if (name === 'POST') {
          return { ...ok, doc: '001', posted: true, rowsUpdated: 1 }
        }
        pending = (await readMutationCheckpointAsync(stack.meta.id, env))?.status
        return reply
      })
      const session = new StackSession(() => {}, env)
      session.sync(stack, { user: { userId: 'OP1' }, client: { invoke } })
      session.startCurrentCard()
      await session.runActions([{ type: 'callOrchestration', binding: 'post', inputs: row }])
      expect(pending).toBe('pending')
      expect(invoke.mock.calls.map(([name]) => name)).toEqual(['POST', 'CHECK'])
      expect(session.snapshot.activity.find((a) => a.mode === 'mutation')?.status).toBe(status)
    },
  )
})
