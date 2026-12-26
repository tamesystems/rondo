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
  it('requires a scoped reconciliation query with match keys and expect fields at both ingress points', () => {
    const post = { ...write, confirmationEvidence: mandatory }
    expect(validateBindingIntent(post)).toContain('reconcileBinding')
    expect(parseStackSpec(spec(post)).ok).toBe(false)
    expect(parseStackSpec(spec({ ...post, reconcileBinding: { bindingKey: 'post' } })).ok).toBe(
      false,
    )
    for (const badRec of [
      { bindingKey: 'check' },
      { bindingKey: 'check', inputs: { doc: '001' } },
      { bindingKey: 'check', inputs: { doc: '001' }, match: { keys: ['doc'] } },
      { bindingKey: 'check', inputs: { doc: '001' }, match: { keys: ['doc'], expect: [] } },
      { bindingKey: 'check', inputs: {}, match: { keys: ['doc'], expect: [{ field: 'qty' }] } },
      {
        bindingKey: 'check',
        inputs: { doc: ' ' },
        match: { keys: ['doc'], expect: [{ field: 'qty' }] },
      },
      {
        bindingKey: 'check',
        inputs: { doc: [] },
        match: { keys: ['doc'], expect: [{ field: 'qty' }] },
      },
      {
        bindingKey: 'check',
        inputs: { doc: {} },
        match: { keys: ['doc'], expect: [{ field: 'qty' }] },
      },
      {
        bindingKey: 'check',
        inputs: { doc: false },
        match: { keys: ['doc'], expect: [{ field: 'qty' }] },
      },
      {
        bindingKey: 'check',
        inputs: { doc: '001' },
        match: { keys: ['doc'], expect: [{ field: 'doc' }] },
      },
      {
        bindingKey: 'check',
        inputs: { doc: '001', line: '1' },
        match: { keys: ['doc', 'line'], expect: [{ field: 'doc' }, { field: 'line' }] },
      },
      { bindingKey: 'check', match: { keys: ['doc'], expect: [{ field: 'qty' }] } },
    ]) {
      const invalid = {
        ...post,
        reconcileBinding: badRec as unknown as MutationBinding['reconcileBinding'],
      }
      expect(validateBindingIntent(invalid)).toContain('reconcileBinding')
      expect(parseStackSpec(spec(invalid)).ok).toBe(false)
    }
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

  it('GC-2.1: rejects mutating Form Service bindings without submitControlId in parseStackSpec and lintStackSpec', () => {
    const withoutSubmit = {
      ...write,
      formService: { formName: 'P4113_W4113A', formServiceAction: 'U' as const },
    }
    const parsed = parseStackSpec(spec(withoutSubmit))
    expect(parsed.ok).toBe(false)
    if (!parsed.ok) {
      expect(parsed.errors.some((e) => e.includes('submitControlId'))).toBe(true)
    }
  })

  const formService = {
    formName: 'P4113_W4113A',
    formServiceAction: 'U',
    submitControlId: '12',
  } as const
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
    ['matchless reconcileBinding', { bindingKey: 'check', inputs: { doc: '001' } }],
    [
      'reconcileBinding.match without expect field',
      { bindingKey: 'check', inputs: { doc: '001' }, match: { keys: ['doc'] } },
    ],
    [
      'reconcileBinding.match whose expect fields are a subset of keys',
      {
        bindingKey: 'check',
        inputs: { doc: '001' },
        match: { keys: ['doc'], expect: [{ field: 'doc' }] },
      },
    ],
  ] as const)(
    'refuses to dispatch a mandatory-readback mutation with %s before calling AIS',
    async (_label, rec) => {
      const stack = spec({
        ...write,
        confirmationEvidence: { ...mandatory, ...evidence },
        reconcileBinding: rec,
      })
      const env = createMemoryStackRuntimeEnv('refuse-matchless', { effectMode: 'live' })
      const invoke = vi.fn(async () => ({ rows: [row] }))
      const session = new StackSession(() => {}, env)
      session.sync(stack, { user: { userId: 'OP1' }, client: { invoke } })
      session.startCurrentCard()
      await expect(
        session.runActions([{ type: 'callOrchestration', binding: 'post', inputs: row }]),
      ).rejects.toThrow(/reconcileBinding\.match/)
      expect(invoke).not.toHaveBeenCalled()
    },
  )

  it.each([
    [
      'reconcileBinding whose scoped input resolves empty at runtime',
      {
        bindingKey: 'check',
        inputs: { doc: { $state: 'doc' } },
        match: { keys: ['doc'], expect: [{ field: 'qty' }] },
      },
      { rows: [row] },
      { doc: '   ' },
      ['POST'],
    ],
    [
      'reconcileBinding whose scoped input resolves to empty array at runtime',
      {
        bindingKey: 'check',
        inputs: { doc: { $state: 'doc' } },
        match: { keys: ['doc'], expect: [{ field: 'qty' }] },
      },
      { rows: [row] },
      { doc: [] },
      ['POST'],
    ],
    [
      'reconcileBinding whose scoped input resolves to empty object at runtime',
      {
        bindingKey: 'check',
        inputs: { doc: { $state: 'doc' } },
        match: { keys: ['doc'], expect: [{ field: 'qty' }] },
      },
      { rows: [row] },
      { doc: {} },
      ['POST'],
    ],
    [
      'reconcileBinding whose scoped input resolves to boolean false at runtime',
      {
        bindingKey: 'check',
        inputs: { doc: { $state: 'doc' } },
        match: { keys: ['doc'], expect: [{ field: 'qty' }] },
      },
      { rows: [row] },
      { doc: false },
      ['POST'],
    ],
    [
      'unmatched single row returned from scoped query',
      reconcileBinding,
      { rows: [{ doc: '999', qty: 3 }] },
      {},
      ['POST', 'CHECK'],
    ],
  ] as const)(
    'keeps mandatory readback unknown on %s instead of confirming any 1-row reply',
    async (_label, rec, reply, initialState, expectedCalls) => {
      const stack: StackSpec = {
        ...spec({
          ...write,
          confirmationEvidence: { ...mandatory, ...evidence },
          reconcileBinding: rec,
        }),
        initialState,
      }
      const env = createMemoryStackRuntimeEnv('scoped-fail-closed', { effectMode: 'live' })
      const invoke = vi.fn(async (name: string) => {
        if (name === 'POST') {
          return { ...ok, doc: '001', posted: true, rowsUpdated: 1 }
        }
        return reply
      })
      const session = new StackSession(() => {}, env)
      session.sync(stack, { user: { userId: 'OP1' }, client: { invoke } })
      session.startCurrentCard()
      await session.runActions([{ type: 'callOrchestration', binding: 'post', inputs: row }])
      expect(invoke.mock.calls.map(([name]) => name)).toEqual(expectedCalls)
      expect(session.snapshot.activity.find((a) => a.mode === 'mutation')?.status).toBe('unknown')
      expect(session.snapshot.pendingReconcile?.status).toBe('uncertain')
      expect(await readMutationCheckpointAsync(stack.meta.id, env)).toMatchObject({
        status: 'uncertain',
      })
    },
  )
})
