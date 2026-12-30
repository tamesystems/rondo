import * as fc from 'fast-check'
import { globalNames } from 'psychoscript'
import { afterEach, describe, expect, it, vi } from 'vite-plus/test'

import { createFakeOrchestrationClient } from '@tamesystems/rondo-host/testing'

import { runStackScript, type ScriptExecutionResult } from './script-runner.ts'
import type { StackSpec } from './spec.ts'
import { StackSession } from './stack-session.ts'
import { createMemoryStackRuntimeEnv } from './testing.ts'

const OUTPUT_LIMIT_BYTES = 256_000
const STATE_LIMIT_CHARS = 32_000_000
const TIMEOUT_MS = 10_000

const SPEC: StackSpec = {
  version: 1,
  meta: { id: 'script-hardening', title: 'Script hardening' },
  orchestrations: {},
  initialState: {},
  initialCard: 'main',
  cards: [{ id: 'main', title: 'Main', blocks: [] }],
}

function run(code: string, state: Record<string, unknown> = {}): Promise<ScriptExecutionResult> {
  const { client } = createFakeOrchestrationClient(() => ({ jde__status: 'SUCCESS' }))
  return runStackScript({
    spec: SPEC,
    script: { label: 'Hardening probe', code },
    enterpriseOne: { client, user: { userId: 'BAUSER', environment: 'JDV920' } },
    getState: (path) => (path === undefined ? state : state[path]),
    setState: (key, value) => {
      state[key] = value
    },
    navigate: () => {},
  })
}

function utf8Bytes(text: string): number {
  return new TextEncoder().encode(text).byteLength
}

const JWT = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJjYW5hcnkifQ.c2lnbmF0dXJlLWNhbmFyeQ'

const SECRET_LINES: readonly (readonly [name: string, line: string, secret: string])[] = [
  ['Bearer token', 'Calling with Bearer canary-bearer-90210 now', 'canary-bearer-90210'],
  ['JWT', `Session ${JWT} opened`, JWT],
  ['Basic auth header', 'Authorization: Basic Y2FuYXJ5OnBhc3M=', 'Y2FuYXJ5OnBhc3M='],
  ['password pair', 'Signed in with password=canary-hunter2 today', 'canary-hunter2'],
]

describe('R13.A1 script log and message redaction', () => {
  it.each(SECRET_LINES)(
    'removes a %s from returned logs and messages',
    async (_name, line, secret) => {
      const literal = JSON.stringify(line)
      const returned = await run(
        `console.log(${literal}); console.error(${literal}); return ${literal}`,
      )
      expect(returned.status).toBe('success')
      expect(returned.logs).toHaveLength(2)
      expect(returned.message).toContain('[REDACTED]')
      expect(JSON.stringify([returned.logs, returned.message])).not.toContain(secret)

      const thrown = await run(`console.log(${literal}); throw new Error(${literal})`)
      expect(thrown.status).toBe('failure')
      expect(thrown.message).toContain('[REDACTED]')
      expect(JSON.stringify([thrown.logs, thrown.message])).not.toContain(secret)
    },
  )

  it.each(
    SECRET_LINES.flatMap(([name, line, secret]) =>
      [false, true].flatMap((mutates) =>
        (['return', 'throw'] as const).map((exit) => ({ name, line, secret, mutates, exit })),
      ),
    ),
  )(
    'keeps a $name out of the session notice and activity (mutates: $mutates, $exit)',
    async ({ line, secret, mutates, exit }) => {
      const literal = JSON.stringify(line)
      const code = `console.log(${literal}); ${exit === 'throw' ? `throw new Error(${literal})` : `return ${literal}`}`
      const { client } = createFakeOrchestrationClient(() => ({ jde__status: 'SUCCESS' }))
      const session = new StackSession(
        () => {},
        createMemoryStackRuntimeEnv(undefined, { effectMode: 'live' }),
      )
      session.sync(
        { ...SPEC, scripts: { leak: { label: 'Leak', code, mutates } } },
        { client, user: { userId: 'BAUSER', environment: 'JDV920' } },
      )
      await session.runActions([{ type: 'runScript', scriptId: 'leak' }])

      const { notice, activity } = session.snapshot
      const status = exit === 'throw' ? 'failure' : 'success'
      expect(notice?.status).toBe(status)
      expect(notice?.guidance).toContain('[REDACTED]')
      expect(activity[0]).toMatchObject({ mode: 'script', status })
      expect(activity[0]?.message).toContain('[REDACTED]')
      expect(JSON.stringify([notice, activity])).not.toContain(secret)
    },
  )

  // Each generator covers the characters its credential format allows; free text has no marked end,
  // and a raw `#` ends a URL's query.
  const chars = (alphabet: string, minLength: number) =>
    fc.string({ unit: fc.constantFrom(...alphabet.split('')), minLength, maxLength: 48 })
  const ALNUM = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'
  const jwtPart = chars(`${ALNUM}_`, 4)
  const jwt = fc.tuple(jwtPart, jwtPart, jwtPart).map((parts) => `eyJ${parts.join('.')}`)
  const token = chars(`${ALNUM}._~+/-`, 6)
  const password = chars(`${ALNUM}._~+/-!@#$%^*()?<>|:=`, 1)
  const urlPassword = password.map((text) => text.replaceAll('#', '%23'))
  const credential = fc.oneof(
    fc.record({ prefix: fc.constant('Bearer '), a: token, b: token }),
    fc.record({ prefix: fc.constant('Authorization: Basic '), a: token, b: token }),
    fc.record({ prefix: fc.constantFrom('', 'jwt '), a: jwt, b: jwt }),
    fc.record({
      prefix: fc.constantFrom('password=', 'client_secret: '),
      a: password,
      b: password,
    }),
    fc.record({
      prefix: fc.constant('https://e1.example/x?password='),
      a: urlPassword,
      b: urlPassword,
    }),
  )

  it('gives identical logs and messages for any two secrets in the same script text', async () => {
    const code = `
      const line = getState('before') + ' ' + getState('credential') + ' ' + getState('after')
      console.log(line)
      console.warn({ line })
      if (getState('fail')) throw new Error(line)
      return line
    `
    await fc.assert(
      fc.asyncProperty(
        fc.string({ maxLength: 40 }),
        credential,
        fc.string({ maxLength: 40 }),
        fc.boolean(),
        async (before, { prefix, a, b }, after, fail) => {
          const outputs = await Promise.all(
            [a, b].map(async (secret) => {
              const result = await run(code, { before, credential: prefix + secret, after, fail })
              expect(result.logs).toHaveLength(2)
              return { status: result.status, message: result.message, logs: result.logs }
            }),
          )
          expect(outputs[0]).toEqual(outputs[1])
          expect(outputs[0]?.message).toContain('[REDACTED]')
        },
      ),
      { numRuns: 200 },
    )
  })
})

describe('R13.A1 script execution limits', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it.each([
    ['a busy loop', 'while (true) {}'],
    ['an endless promise chain', 'while (true) await Promise.resolve()'],
    ['steadily growing memory', 'const rows = []; while (true) rows.push({ row: rows.length })'],
  ])('stops %s at the default time limit', async (_name, code) => {
    // Only the time limit's timer is faked: the VM still runs and yields for real.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    let settled: ScriptExecutionResult | undefined
    const pending = run(code).then((result) => {
      settled = result
    })
    const yieldToVm = () => new Promise((resolve) => setImmediate(resolve))
    while (vi.getTimerCount() === 0) {
      await yieldToVm()
    }
    vi.advanceTimersByTime(TIMEOUT_MS - 1)
    for (let turn = 0; turn < 20; turn += 1) {
      await yieldToVm()
    }
    expect(settled).toBeUndefined()
    vi.advanceTimersByTime(1)
    await pending
    expect(settled).toMatchObject({
      status: 'failure',
      message: expect.stringContaining('timed out'),
    })
  })

  it.each([
    ['unbounded recursion', 'const dive = (n) => dive(n + 1) + 1; return dive(0)'],
    ['a doubling string', `let text = 'x'; while (true) text += text`],
    ['a doubling array', 'let rows = [1]; while (true) rows = rows.concat(rows)'],
    ['one oversized array', 'return new Array(4e9).fill(0).length'],
    ['one oversized buffer', 'return new Uint8Array(4e9).length'],
  ])('refuses %s with a typed failure', async (_name, code) => {
    const result = await run(code)
    expect(result.status).toBe('failure')
    expect(result.message).toContain('RangeError')
  })

  it.each([
    [
      'console output',
      `for (let i = 0; i < 400; i += 1) console.log('x'.repeat(1000)); return 'done'`,
    ],
    ['a returned message', `return 'x'.repeat(${OUTPUT_LIMIT_BYTES + 1})`],
    ['a returned value', `return { rows: Array.from({ length: 400 }, () => 'x'.repeat(1000)) }`],
  ])('fails a script whose output limit is passed by %s', async (_name, code) => {
    const result = await run(code)
    expect(result.status).toBe('failure')
    expect(result.message).toContain('more output than a script is allowed')
    expect(utf8Bytes(result.message)).toBeLessThan(1000)
    expect(utf8Bytes(result.logs.join('\n'))).toBeLessThan(OUTPUT_LIMIT_BYTES + 1000)
    expect(utf8Bytes(JSON.stringify(result.value) ?? '')).toBeLessThan(1000)
  })

  it.each([true, false])(
    'asks for a JD Edwards check only when a script over the output limit can write (%s)',
    async (mutates) => {
      const { client } = createFakeOrchestrationClient(() => ({ jde__status: 'SUCCESS' }))
      const result = await runStackScript({
        spec: SPEC,
        script: { label: 'Export', mutates, code: `return 'x'.repeat(${OUTPUT_LIMIT_BYTES + 1})` },
        enterpriseOne: { client, user: { userId: 'BAUSER', environment: 'JDV920' } },
        getState: () => ({}),
        setState: () => {},
        navigate: () => {},
      })
      const advice = mutates ? ' Check JD Edwards before running it again.' : ''
      expect(result.message).toBe(
        `Export produced more output than a script is allowed, so its result was left out.${advice}`,
      )
    },
  )

  it('replaces over-long lines whole, so no part of a secret survives and redaction stays fast', async () => {
    const keyStart = '-----BEGIN PRIVATE KEY-----'
    const leftOut = '[Text left out: longer than 16000 characters]'
    const code = (exit: string) =>
      `const text = '${keyStart}'.repeat(9000) + 'password=canary-hunter2'; console.log(text); ${exit}`
    const startedAt = performance.now()
    const thrown = await run(code('throw new Error(text)'))
    expect(thrown).toMatchObject({ status: 'failure', message: leftOut, logs: [leftOut] })
    const returned = await run(`return '${keyStart}'.repeat(600)`)
    expect(returned.message).toBe(leftOut)
    expect(performance.now() - startedAt).toBeLessThan(3000)

    const longest = await run(`return 'x'.repeat(16_000)`)
    expect(longest.message).toBe('x'.repeat(16_000))
  })

  it('stops a script that keeps adding Stack state, and still allows replacing one value', async () => {
    const state: Record<string, unknown> = {}
    const grown = await run(
      `for (let i = 0; i < 100; i += 1) setState('key' + i, 'x'.repeat(1_000_000)); return 'done'`,
      state,
    )
    expect(grown.status).toBe('failure')
    expect(grown.message).toContain('more Stack state than a script is allowed')
    expect(JSON.stringify(state).length).toBeLessThanOrEqual(STATE_LIMIT_CHARS)

    const replaced = await run(
      `for (let i = 0; i < 100; i += 1) setState('key', 'x'.repeat(1_000_000)); return 'done'`,
    )
    expect(replaced).toMatchObject({ status: 'success', message: 'done' })
  })
})

describe('R13.A1 script sandbox confinement', () => {
  it.each([
    ['Function constructor', `return Function('return process')()`],
    ['arrow constructor', `return (() => {}).constructor('return globalThis')()`],
    ['async constructor', `return (async () => {}).constructor('return globalThis')()`],
    ['native method constructor', `return [].map.constructor('return process')()`],
    ['host function constructor', `return getState.constructor('return process')()`],
    ['process', 'return process.env'],
    ['fetch', `return await fetch('https://example.com')`],
    ['globalThis', 'return globalThis.process'],
    ['require', `return require('node:fs')`],
    ['dynamic import', `return await import('node:fs')`],
  ])('refuses the %s escape with a typed failure', async (_name, code) => {
    const result = await run(code)
    expect(result.status).toBe('failure')
    expect(result.value).toBeUndefined()
  })

  it('keeps prototype pollution inside the script that caused it', async () => {
    const polluted = await run(`
      Object.prototype.polluted = 'yes'
      Array.prototype.map = () => 'patched'
      setState.constructor.prototype.polluted = 'yes'
      return ({}).polluted
    `)
    expect(polluted.message).toBe('yes')
    expect(Reflect.get({}, 'polluted')).toBeUndefined()
    expect([1].map((n) => n)).toEqual([1])

    const next = await run(`return [typeof ({}).polluted, [1].map((n) => n + 1)]`)
    expect(next.value).toEqual(['undefined', [2]])
  })

  it('sees no host global beyond the language built-ins and injected capabilities', async () => {
    const provided = new Set<string>(globalNames)
    const ambient = Object.getOwnPropertyNames(globalThis).filter(
      (name) => /^[A-Za-z_$][\w$]*$/.test(name) && !provided.has(name),
    )
    expect(ambient).toContain('process')
    expect(ambient).toContain('fetch')
    const result = await run(
      `return [${ambient.map((name) => `['${name}', typeof ${name}]`).join(',')}].filter((e) => e[1] !== 'undefined')`,
    )
    expect(result.value).toEqual([])
  })

  it('never reaches a host canary from generated escape expressions', async () => {
    const canary = `HOSTCANARY${crypto.randomUUID().replaceAll('-', '')}`
    vi.stubGlobal('hostCanary', canary)
    vi.stubEnv('HOST_CANARY', canary)
    const reached = vi.fn(() => canary)
    vi.stubGlobal('hostCanaryCall', reached)
    const root = fc.constantFrom(
      'getState',
      'setState',
      'navigate',
      'openE1App',
      'call',
      'user',
      'item',
      'console.log',
      '({})',
      '[]',
      `''`,
      '(() => {})',
      '(async () => {})',
      '(function* () {})',
      'Object',
      'Function',
      'Reflect',
      'Promise',
      'Symbol',
      'JSON',
      'this',
      'globalThis',
      'process',
    )
    const step = fc.oneof(
      fc
        .constantFrom(
          'constructor',
          '__proto__',
          'prototype',
          'caller',
          'arguments',
          'call',
          'bind',
        )
        .chain((name) => fc.constantFrom(`.${name}`, `['${name}']`, `?.${name}`)),
      fc.constantFrom('()', '({})', `('return hostCanary')`, `('return hostCanaryCall()')()`),
      fc.constantFrom('.hostCanary', '.process?.env', '.env', '.hostCanaryCall()', '.mainModule'),
    )
    const input = fc.oneof(fc.string({ maxLength: 20 }), fc.constant('__proto__'), fc.jsonValue())
    const hostKeys = Object.getOwnPropertyNames(globalThis)
    const prototypeKeys = Object.getOwnPropertyNames(Object.prototype)
    try {
      await fc.assert(
        fc.asyncProperty(
          root,
          fc.array(step, { maxLength: 6 }),
          input,
          async (from, steps, value) => {
            const expression = from + steps.join('')
            const result = await run(
              `const input = getState('input'); const found = ${expression}; console.log(found, input); return found`,
              { input: value },
            )
            expect(['success', 'failure']).toContain(result.status)
            expect(JSON.stringify([result.message, result.logs, result.value])).not.toContain(
              canary,
            )
            expect(typeof result.value).not.toBe('function')
          },
        ),
        { numRuns: 400 },
      )
      expect(reached).not.toHaveBeenCalled()
      expect(Object.getOwnPropertyNames(globalThis)).toEqual(hostKeys)
      expect(Object.getOwnPropertyNames(Object.prototype)).toEqual(prototypeKeys)
    } finally {
      vi.unstubAllGlobals()
      vi.unstubAllEnvs()
    }
  })
})
