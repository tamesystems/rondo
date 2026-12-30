import { fromBytes, Host, Runtime, toBytes } from 'psychoscript'
import { describe, expect, it, vi } from 'vite-plus/test'

import { createFakeOrchestrationClient } from '@tamesystems/rondo-host/testing'

import { HELD_ORDERS_STACK, lintStackSpecDeep, type StackScript, type StackSpec } from './core.ts'
import { compileStackScript, runStackScript } from './script-runner.ts'
import { createMemoryJournalStore, createMemoryStackRuntimeEnv } from './testing.ts'

describe('confined Psychoscript Level 4 runner', () => {
  it('blocks ambient browser/network/eval access inside guest scripts', async () => {
    const { client } = createFakeOrchestrationClient(() => ({ jde__status: 'SUCCESS' }))
    const script: StackScript = {
      label: 'Probe confinement',
      code: `
        return {
          hasFetch: typeof fetch !== 'undefined',
          hasWindow: typeof window !== 'undefined',
          hasProcess: typeof process !== 'undefined',
        }
      `,
    }
    const result = await runStackScript({
      spec: HELD_ORDERS_STACK,
      script,
      enterpriseOne: { client, user: { userId: 'BAUSER', environment: 'JDV920' } },
      getState: () => ({}),
      setState: () => {},
      navigate: () => {},
    })
    expect(result.status).toBe('success')
    expect(result.value).toEqual({ hasFetch: false, hasWindow: false, hasProcess: false })

    const evalAttempt = await runStackScript({
      spec: HELD_ORDERS_STACK,
      script: { label: 'Try eval', code: 'return eval("1 + 1")' },
      enterpriseOne: { client, user: { userId: 'BAUSER', environment: 'JDV920' } },
      getState: () => ({}),
      setState: () => {},
      navigate: () => {},
    })
    expect(evalAttempt.status).toBe('failure')
  })

  it('refuses a mutation orchestration call from a read-only script', async () => {
    const { client, calls } = createFakeOrchestrationClient(() => ({ jde__status: 'SUCCESS' }))
    const result = await runStackScript({
      spec: HELD_ORDERS_STACK,
      script: {
        label: 'Read-only analyzer',
        mutates: false,
        code: `return await call('releaseHold', { Order_Number: '240118' })`,
      },
      enterpriseOne: { client, user: { userId: 'BAUSER', environment: 'JDV920' } },
      getState: () => ({}),
      setState: () => {},
      navigate: () => {},
    })
    expect(result.status).toBe('failure')
    expect(result.message).toContain('Read-only script')
    expect(calls).toEqual([])
  })

  it('leaves a timed-out in-flight JDE write pending and reports unknown', async () => {
    vi.useFakeTimers()
    try {
      const journalStore = createMemoryJournalStore()
      const { client, calls } = createFakeOrchestrationClient(() => new Promise<never>(() => {}))
      const running = runStackScript({
        spec: HELD_ORDERS_STACK,
        script: {
          label: 'Release hold',
          mutates: true,
          code: `return await call('releaseHold', { Order_Number: '240118' })`,
        },
        enterpriseOne: { client, user: { userId: 'BAUSER', environment: 'JDV920' } },
        env: { ...createMemoryStackRuntimeEnv(undefined, { effectMode: 'live' }), journalStore },
        getState: () => ({}),
        setState: () => {},
        navigate: () => {},
      })
      await vi.advanceTimersByTimeAsync(1)
      expect(calls).toHaveLength(1)
      const pending = await journalStore.list('v2|script-call|')
      expect(pending).toMatchObject([{ status: 'pending' }])
      await vi.advanceTimersByTimeAsync(10_000)
      const result = await running
      expect(result.message).toMatch(/timed out/i)
      expect(await journalStore.list('v2|script-call|')).toEqual(pending)
      expect(result.status).toBe('unknown')
    } finally {
      vi.useRealTimers()
    }
  })

  it('runs a multi-step mutating script and surfaces WARNING as unconfirmed', async () => {
    const { client, calls } = createFakeOrchestrationClient((call) => {
      if (call.orchestration === 'DEMO_ORCH_RELEASE_HOLD') {
        const order = JSON.stringify(call.payload)
        if (order.includes('240145')) {
          return { status: 'WARNING', message: 'Step 2 failed under Continue on Error.' }
        }
        return { jde__status: 'SUCCESS', jde__simpleMessage: 'Released.' }
      }
      return { jde__status: 'SUCCESS' }
    })
    const state: Record<string, unknown> = {
      orders: [
        { F4201_DOCO: '240118', F4201_DCTO: 'SO' },
        { F4201_DOCO: '240145', F4201_DCTO: 'SO' },
      ],
    }
    const result = await runStackScript({
      spec: HELD_ORDERS_STACK,
      script: {
        label: 'Release all listed holds',
        mutates: true,
        code: `
          const orders = getState('orders')
          let released = 0
          for (const order of orders) {
            const reply = await call('releaseHold', {
              Order_Number: order.F4201_DOCO,
              Order_Type: order.F4201_DCTO,
              Release_Reason: 'CREDIT_APPROVED',
            })
            if (reply.status === 'unknown') {
              setState('stoppedAt', order.F4201_DOCO)
              return 'Stopped at unconfirmed order ' + order.F4201_DOCO
            }
            if (reply.status === 'success') released += 1
          }
          return 'Released ' + released
        `,
      },
      enterpriseOne: { client, user: { userId: 'BAUSER', environment: 'JDV920' } },
      env: createMemoryStackRuntimeEnv(undefined, { effectMode: 'live' }),
      getState: (path) => (path === undefined ? state : state[path]),
      setState: (key, value) => {
        state[key] = value
      },
      navigate: () => {},
    })
    expect(calls).toHaveLength(2)
    expect(result.status).toBe('unknown')
    expect(result.message).toBe('Stopped at unconfirmed order 240145')
    expect(state.stoppedAt).toBe('240145')
  })

  it('catches script syntax errors and mutating onEnter scripts in lintStackSpecDeep', async () => {
    expect(compileStackScript('const x = ;').ok).toBe(false)
    const spec: StackSpec = {
      ...HELD_ORDERS_STACK,
      scripts: {
        broken: { label: 'Broken', code: 'function (' },
        writer: { label: 'Auto write', mutates: true, code: 'return 1' },
      },
      cards: [
        {
          ...HELD_ORDERS_STACK.cards[0]!,
          onEnter: [{ type: 'runScript', scriptId: 'writer' }],
        },
        HELD_ORDERS_STACK.cards[1]!,
      ],
    }
    const codes = (await lintStackSpecDeep(spec)).map((finding) => finding.code)
    expect(codes).toContain('SCRIPT_SYNTAX_ERROR')
    expect(codes).toContain('MUTATION_ON_ENTER')
  })

  it('suspends to bytes and resumes across a fresh runtime cleanly', async () => {
    let releaseWait!: (value: number) => void
    const makeRuntime = () =>
      Runtime.make({
        globals: () => ({
          step: Host.fn(
            async ([n]) =>
              new Promise<number>((resolve) => {
                releaseWait = () => resolve(Number(n) * 2)
              }),
            { type: 'async', idempotent: true },
          ),
        }),
      })

    const rt1 = makeRuntime()
    const program = rt1.program(`
      const first = await step(21)
      return first + 1
    `)
    const runPromise = program.run()
    await new Promise((resolve) => setTimeout(resolve, 10))
    const suspended = await program.suspend()
    expect(suspended.ok).toBe('suspended')
    const outcome1 = await runPromise
    expect(outcome1.ok).toBe('suspended')
    if (suspended.ok !== 'suspended') {
      throw new Error('Expected suspended outcome')
    }

    const bytes = toBytes(suspended.state)
    expect(fromBytes(bytes)).toBeDefined()
    const rt2 = makeRuntime()
    const resumed = rt2.resume(bytes)
    const resumedPromise = resumed.run()
    await new Promise((resolve) => setTimeout(resolve, 10))
    releaseWait(21)
    const finished = await resumedPromise
    expect(finished).toMatchObject({ ok: true, value: 43 })
  })
})
