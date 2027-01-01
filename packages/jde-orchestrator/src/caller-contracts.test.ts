import { describe, expect, it } from 'vite-plus/test'

import {
  evaluateCallerImpact,
  parseCallerRegistry,
  parseOrchestrationMetadata,
  serializeOrchestrationMetadata,
  validateCallerContracts,
  type CallerAliasEntry,
  type CallerContractSet,
  type CallerFixture,
  type CallerInventoryEntry,
  type CallerRegistryV1,
  type CallerResponseContractV1,
  type CallerResponseFieldV1,
  type CallerResponseValidator,
} from './index.ts'

const job = { omwObjectName: 'ORCH_260101001', name: 'DEMO_ORCH_CREATE_JOB' }
const other = { omwObjectName: 'ORCH_260101002', name: 'OTHER_ORCH' }
const catalog = [job, other]
const route = '/jderest/v3/orchestrator/'
const provenance = {
  repo: 'apps',
  file: 'jobs/create.ts',
  line: 42,
  commit: 'abcdef0',
  capturedAt: '2026-01-01T00:00:00Z',
  extractor: 'ais-sdk',
}

const statusOk: CallerResponseFieldV1 = {
  path: 'status',
  required: true,
  type: 'string',
  const: 'OK',
}
const jobId: CallerResponseFieldV1 = { path: 'job.id', required: true, type: 'string' }

function contract(id: string, ...fields: CallerResponseFieldV1[]): CallerResponseContractV1 {
  return { id, fields }
}

function fixture(contractId: string, payload: unknown, id = 'sample'): CallerFixture {
  return { id, contractId, payload }
}

function set(
  callerId: string,
  contracts: readonly CallerResponseContractV1[],
  ...fixtures: CallerFixture[]
): CallerContractSet {
  return {
    callerId,
    contracts,
    fixtureSets: fixtures.length ? [{ id: 'candidate', fixtures }] : [],
  }
}

/** Checks one field against one payload and returns `[code, path]` pairs. */
function outcome(field: Partial<CallerResponseFieldV1> & { path: string }, payload: unknown) {
  const [report] = validateCallerContracts([
    set('app-a', [contract('shape', { required: true, ...field })], fixture('shape', payload)),
  ])
  return report?.failures.map(({ code, path }) => [code, path])
}

function hooked(validate: CallerResponseValidator['validate']) {
  const hook = { version: 1 as const, vendor: 'test', validate }
  return validateCallerContracts([
    set(
      'app-a',
      [{ id: 'hook', fields: [], '~standard': hook }],
      fixture('hook', { status: 'OK' }),
    ),
  ])[0]
}

function expectFrozen(value: unknown): void {
  if (value && typeof value === 'object') {
    expect(Object.isFrozen(value)).toBe(true)
    Object.values(value).forEach(expectFrozen)
  }
}

/** Returns every defect the single thrown error lists. */
function issues(raw: unknown): string[] {
  try {
    validateCallerContracts(raw as CallerContractSet[])
  } catch (error) {
    expect(error).toBeInstanceOf(TypeError)
    const [, list = ''] = /^Invalid caller contracts: (.*)$/.exec((error as Error).message) ?? []
    return list.split('; ')
  }
  throw new Error('Accepted invalid contracts')
}

describe('validateCallerContracts', () => {
  it('AT1 reports each caller of one response independently, naming the exact failure', () => {
    const appA = contract('a-success', statusOk)
    const appB = contract('b-success', jobId)
    const check = (payload: unknown) =>
      validateCallerContracts([
        set('app-a', [appA], fixture('a-success', payload)),
        set('app-b', [appB], fixture('b-success', payload)),
      ])
    const missing = check({ status: 'OK', job: {} })
    expect(missing).toMatchObject([
      { callerId: 'app-a', status: 'pass', failures: [] },
      { callerId: 'app-b', status: 'fail' },
    ])
    expect(missing[1]?.failures).toStrictEqual([
      {
        callerId: 'app-b',
        contractId: 'b-success',
        fixtureSetId: 'candidate',
        fixtureId: 'sample',
        code: 'missing',
        path: 'job.id',
        reason: 'The required value is missing.',
      },
    ])
    expect(check({ status: 'OK', job: { id: 7 } })[1]?.failures).toMatchObject([
      { code: 'type', path: 'job.id', reason: 'Expected string, received number.' },
    ])
    expect(check({ status: 'FAILED', job: { id: '7' } }).map((r) => r.status)).toEqual([
      'fail',
      'pass',
    ])
    expectFrozen(missing)
  })

  it.each([
    ['string', 'x'],
    ['number', 1],
    ['boolean', false],
    ['object', {}],
    ['array', []],
    ['null', null],
  ] as const)('AT1 accepts only %s for that type', (type, good) => {
    for (const value of ['x', 1, false, {}, [], null]) {
      const expected = JSON.stringify(value) === JSON.stringify(good) ? [] : [['type', 'v']]
      expect(outcome({ path: 'v', type }, { v: value })).toEqual(expected)
    }
  })

  it('AT1 checks const and enum by value, including falsy constants', () => {
    expect(outcome({ path: 'v', const: 0 }, { v: 0 })).toEqual([])
    expect(outcome({ path: 'v', const: 0 }, { v: '0' })).toEqual([['const', 'v']])
    expect(outcome({ path: 'v', const: null }, { v: false })).toEqual([['const', 'v']])
    expect(outcome({ path: 'v', enum: ['A', 2] }, { v: 2 })).toEqual([])
    expect(outcome({ path: 'v', enum: ['A', 2] }, { v: '2' })).toEqual([['enum', 'v']])
  })

  it('AT2 checks every array element, and rejects a non-array or a required empty array', () => {
    const field = { path: 'jobs.*.id', type: 'string' } as const
    expect(outcome(field, { jobs: [{ id: '1' }, { id: '2' }] })).toEqual([])
    expect(outcome(field, { jobs: [{ id: '1' }, {}, { id: 3 }, null] })).toEqual([
      ['missing', 'jobs.1.id'],
      ['type', 'jobs.2.id'],
      ['type', 'jobs.3'],
    ])
    expect(outcome(field, { jobs: [] })).toEqual([['empty', 'jobs']])
    expect(outcome(field, {})).toEqual([['missing', 'jobs.*.id']])
    expect(outcome({ ...field, required: false }, { jobs: [] })).toEqual([])
    for (const jobs of [{ 0: { id: '1' } }, 'ab', null]) {
      expect(outcome({ ...field, required: false }, { jobs })).toEqual([['type', 'jobs']])
    }
    expect(outcome({ path: '*.*', type: 'number' }, [[1], ['2']])).toEqual([['type', '1.0']])
  })

  it('AT2 lets optional values be absent but still checks them when present', () => {
    const field = { ...jobId, required: false }
    expect(outcome(field, { extra: 1 })).toEqual([])
    expect(outcome(field, { job: { name: 'n', more: [] }, extra: 1 })).toEqual([])
    expect(outcome(field, { job: { id: null } })).toEqual([['type', 'job.id']])
    expect(outcome(field, { job: [{ id: 'x' }] })).toEqual([['type', 'job']])
    expect(outcome({ path: 'jobs.1' }, { jobs: ['a', 'b'] })).toEqual([])
    expect(outcome({ path: 'jobs.length', required: false }, { jobs: [] })).toEqual([
      ['type', 'jobs'],
    ])
  })

  it('AT2 runs every fixture of every set against its own contract', () => {
    const [report] = validateCallerContracts([
      {
        callerId: 'app-a',
        contracts: [
          contract('success', statusOk),
          contract('error', { path: 'message', required: true, type: 'string' }),
          contract('partial', jobId),
        ],
        fixtureSets: [
          { id: 'recorded', fixtures: [fixture('success', { status: 'OK', extra: {} }, 'one')] },
          {
            id: 'candidate',
            fixtures: [
              fixture('success', { status: 'NO' }, 'one'),
              fixture('error', { message: 'Bad' }, 'two'),
              fixture('typo', { message: 'Bad' }, 'three'),
            ],
          },
        ],
      },
    ])
    expect(report).toMatchObject({
      status: 'fail',
      contracts: [
        {
          contractId: 'success',
          status: 'fail',
          fixtures: [
            { fixtureSetId: 'recorded', fixtureId: 'one', status: 'pass' },
            { fixtureSetId: 'candidate', fixtureId: 'one', status: 'fail' },
          ],
        },
        { contractId: 'error', status: 'pass' },
        { contractId: 'partial', status: 'not-run', notRunReason: 'no-fixtures', fixtures: [] },
        { contractId: 'typo', status: 'fail' },
      ],
    })
    expect(report?.failures.map((f) => [f.fixtureSetId, f.fixtureId, f.code])).toEqual([
      ['candidate', 'one', 'const'],
      ['candidate', 'three', 'unknown-contract'],
    ])
  })

  it('AT2 never reports a pass when a contract did not run', () => {
    const good = fixture('success', { status: 'OK' })
    const contracts = [contract('success', statusOk), contract('error', jobId)]
    expect(validateCallerContracts([set('a', contracts, good), set('b', [])])).toMatchObject([
      { status: 'not-run', failures: [] },
      { status: 'not-run', contracts: [], failures: [] },
    ])
  })

  it('AT1 runs the Standard Schema hook and fails closed on every unusable result', () => {
    expect(hooked((value) => ({ value }))).toMatchObject({ status: 'pass' })
    expect(
      hooked(() => ({
        issues: [{ message: 'Bad ID', path: ['jobs', { key: 0 }, 'id'] }, { message: 'Bad' }],
      }))?.failures,
    ).toMatchObject([
      { code: 'validator', path: 'jobs.0.id', reason: 'Bad ID' },
      { code: 'validator', path: '', reason: 'Bad' },
    ])
    const unusable: CallerResponseValidator['validate'][] = [
      () => Promise.resolve({ value: 1 }),
      () => Promise.reject(new Error('late')),
      () => undefined,
      () => ({}),
      () => ({ issues: [] }),
      () => ({ issues: 'bad' }),
      () => ({ value: 1, issues: [] }),
      () => ({ issues: [null] }),
      () => {
        throw new Error('boom')
      },
    ]
    for (const validate of unusable) {
      expect(hooked(validate)).toMatchObject({ status: 'fail', failures: [{ code: 'validator' }] })
    }
    expect(hooked(unusable.at(-1)!)?.failures[0]?.reason).toContain('boom')
  })

  it('AT1 keeps the hook receiver and stops a hook from changing the shared payload', () => {
    const payload = { status: 'OK' }
    const hook = {
      version: 1 as const,
      vendor: 'test',
      calls: 0,
      validate(value: unknown) {
        this.calls++
        ;(value as { status: string }).status = 'CHANGED'
        return { value }
      },
    }
    const result = validateCallerContracts([
      set('a', [{ id: 'x', fields: [], '~standard': hook }], fixture('x', payload)),
      set('b', [contract('x', statusOk)], fixture('x', payload)),
    ])
    expect(result.map((r) => r.status)).toEqual(['fail', 'pass'])
    expect(hook.calls).toBe(1)
    expect(payload).toEqual({ status: 'OK' })
  })

  it('AT4 never reads inherited payload properties', () => {
    for (const path of ['toString', 'job.hasOwnProperty', 'job.valueOf']) {
      expect(outcome({ path }, { job: {} })).toEqual([['missing', path]])
    }
    expect(outcome({ path: 'id' }, Object.create({ id: 'inherited' }))).toEqual([['missing', 'id']])
    expect(outcome({ path: 'id' }, JSON.parse('{"__proto__":{"id":"x"}}'))).toEqual([
      ['missing', 'id'],
    ])
  })
})

describe('contract definitions', () => {
  const field = (value: unknown) => [
    { callerId: 'a', contracts: [{ id: 'c', fields: [value] }], fixtureSets: [] },
  ]

  it.each([
    '',
    ' ',
    '.a',
    'a.',
    'a..b',
    'a. b',
    'a.__proto__.b',
    'constructor',
    'a.prototype',
    'jobs*.id',
    'jobs.**',
    'jobs[0].id',
    7,
  ])('AT4 rejects the malformed or unsafe path %j', (path) => {
    expect(issues(field({ path, required: true }))).toEqual([
      '$[0].contracts[0].fields[0].path is not valid',
    ])
  })

  it.each([
    [{ type: 'integer' }, 'type'],
    [{ type: null }, 'type'],
    [{ enum: [] }, 'enum'],
    [{ enum: 'AB' }, 'enum'],
    [{ enum: ['A', {}] }, 'enum'],
    [{ enum: ['A', undefined] }, 'enum'],
    [{ const: {} }, 'const'],
    [{ const: Number.NaN }, 'const'],
    [{ required: 'yes' }, 'required'],
    [{ required: undefined }, 'required'],
    [{ tpye: 'string' }, 'tpye'],
  ])('AT4 rejects the field definition %j', (extra, key) => {
    expect(issues(field({ path: 'a', required: true, ...extra }))).toEqual([
      `$[0].contracts[0].fields[0].${key} is not valid`,
    ])
  })

  it('AT4 reports blank, duplicate and empty definitions together', () => {
    const hook = { version: 1, vendor: 'test', validate: () => ({ value: 1 }) }
    const raw = [
      {
        callerId: 'a',
        contracts: [
          { id: ' ', fields: [statusOk] },
          { id: 'c', fields: [statusOk] },
          { id: 'c', fields: [statusOk] },
          { id: 'none', fields: [] },
          { id: 'f', fields: [], '~standard': { ...hook, validate: 'x' } },
          { id: 'g', fields: [], '~standard': { ...hook, version: 2 } },
          { id: 'h', fields: [], '~standard': null },
          null,
        ],
        fixtureSets: [
          {
            id: 's',
            fixtures: [fixture('c', 1, 'x'), fixture('', 1, 'x'), { id: 'y', contractId: 'c' }],
          },
          { id: 's', fixtures: [] },
        ],
      },
      { callerId: 'a', contracts: {}, fixtureSets: undefined, extra: 1 },
    ]
    const contracts = '$[0].contracts'
    const expected = [
      `${contracts}[0].id is not valid`,
      `${contracts}[2] repeats the ID "c"`,
      `${contracts}[3] needs a field or a validator`,
      `${contracts}[4].~standard is not valid`,
      `${contracts}[5].~standard is not valid`,
      `${contracts}[6].~standard is not valid`,
      `${contracts}[7].id is not valid`,
      `${contracts}[7].fields is not valid`,
      `${contracts}[7] needs a field or a validator`,
      '$[0].fixtureSets[0].fixtures[1] repeats the ID "x"',
      '$[0].fixtureSets[0].fixtures[1].contractId is not valid',
      '$[0].fixtureSets[0].fixtures[2].payload is not valid',
      '$[0].fixtureSets[1] repeats the ID "s"',
      '$[0].fixtureSets[1].fixtures is not valid',
      '$[1] repeats the ID "a"',
      '$[1].extra is not valid',
      '$[1].contracts is not valid',
      '$[1].fixtureSets is not valid',
    ]
    const found = issues(raw)
    expect(found).toEqual(expect.arrayContaining(expected))
    expect(found).toHaveLength(expected.length)
  })

  it('AT4 rejects entries and roots that are not objects or arrays', () => {
    for (const raw of [undefined, null, {}, 'x']) {
      expect(issues(raw)).toEqual(['expected an array'])
    }
    for (const raw of [Array(1), [null], [[]], ['ab']]) {
      expect(issues(raw)).toContain('$[0].callerId is not valid')
    }
    const inherited = Object.create({ id: 'c', fields: [statusOk] }) as CallerResponseContractV1
    expect(issues([set('a', [inherited])])).toContain('$[0].contracts[0].id is not valid')
  })

  it('lets callers reuse a contract ID without sharing its definition', () => {
    const check = (...fields: CallerResponseFieldV1[]) =>
      set(fields[0]!.path, [contract('c', ...fields)], fixture('c', { status: 'OK' }))
    expect(validateCallerContracts([check(statusOk), check(jobId)])).toMatchObject([
      { status: 'pass' },
      { status: 'fail' },
    ])
  })
})

function caller(id: string, path = route + job.name, contractIds?: string[]): CallerInventoryEntry {
  return {
    id,
    app: id,
    action: 'createJob',
    endpoint: { path, serviceVersion: 'v3' },
    effect: 'mutation',
    provenance,
    contractIds,
  }
}

function registry(
  callers: CallerInventoryEntry[],
  aliases: CallerAliasEntry[] = [],
): CallerRegistryV1 {
  const parsed = parseCallerRegistry({
    schemaVersion: 1,
    registryId: 'jobs',
    generatedAt: '2026-01-01T00:00:00Z',
    callers,
    aliases,
  })
  if (!parsed.ok) {
    throw new Error(JSON.stringify(parsed.errors))
  }
  return parsed.registry
}

const base = {
  name: job.name,
  description: 'Create a job',
  inputs: [{ name: 'site', type: 'String' }],
  outputs: [
    { name: 'status', type: 'String' },
    { name: 'job', type: 'Object' },
    { name: 'weird.name', alias: 'memo', type: 'String' },
  ],
  steps: [{ stepId: 1, name: 'Create', type: 'Rule', udoName: 'RULE_A' }],
}
const doc = (raw: object, target = job) => parseOrchestrationMetadata({ ...raw }, target)

const passA = set('app-a', [contract('c', statusOk)], fixture('c', { status: 'OK' }))
const passB = set('app-b', [contract('c', jobId)], fixture('c', { job: { id: '1' } }))

/** Evaluates app-a (status), app-b (job.id) and app-c (no contracts) against one change. */
function impact(after: object, before: object = base) {
  const report = evaluateCallerImpact({
    before: doc(before),
    after: doc(after),
    registry: registry([caller('app-a'), caller('app-b'), caller('app-c')]),
    catalog,
    contractSets: [passA, passB],
  })
  return report.callers.map((c) => [c.status, ...c.diffs.map((d) => d.path)])
}

describe('evaluateCallerImpact', () => {
  it('AT3 attributes one breaking change to each caller separately', () => {
    const alias: CallerAliasEntry = {
      alias: '/api/jobs/create',
      target: job.name,
      aliasKind: 'reverse-proxy',
      provenance: { ...provenance, file: 'routes.ts' },
    }
    const twin = { omwObjectName: 'ORCH_260101003', name: 'TWIN' }
    const payload = { status: 'OK', job: {} }
    const report = evaluateCallerImpact({
      before: doc(base),
      after: doc({ ...base, outputs: [base.outputs[0], base.outputs[2]] }),
      registry: registry(
        [
          caller('app-a'),
          caller('app-b', alias.alias),
          caller('app-gone', route + 'GONE'),
          caller('app-twin', route + 'TWIN'),
        ],
        [alias],
      ),
      catalog: [...catalog, twin, { ...twin, omwObjectName: 'ORCH_260101004' }],
      contractSets: [
        set('app-a', [contract('c', statusOk)], fixture('c', payload)),
        set('app-b', [contract('c', jobId)], fixture('c', payload)),
        set('app-gone', [contract('c', jobId)], fixture('c', payload)),
      ],
    })
    const removed = { kind: 'removed', path: 'outputs.job' }
    expect(report).toMatchObject({
      registryId: 'jobs',
      omwObjectName: job.omwObjectName,
      changes: expect.arrayContaining([expect.objectContaining(removed)]),
    })
    const [a, b, gone, ambiguous] = report.callers
    expect(a).toMatchObject({
      callerId: 'app-a',
      status: 'unaffected',
      mapping: { kind: 'exact', target: job, caller: { provenance } },
      contracts: [{ contractId: 'c', status: 'pass', fixtures: [{ status: 'pass' }] }],
      failures: [],
      diffs: [],
    })
    expect(b).toMatchObject({
      callerId: 'app-b',
      status: 'breaking',
      mapping: { kind: 'alias', alias: { provenance: { file: 'routes.ts' } } },
      failures: [{ callerId: 'app-b', contractId: 'c', fixtureId: 'sample', path: 'job.id' }],
      diffs: [removed],
    })
    expect(gone).toMatchObject({
      status: 'unknown',
      unknownReason: 'not-in-catalog',
      mapping: { kind: 'unresolved', reason: 'not-in-catalog' },
      failures: [{ path: 'job.id' }],
    })
    expect(ambiguous).toMatchObject({
      status: 'unknown',
      unknownReason: 'ambiguous',
      mapping: { candidates: [twin, { omwObjectName: 'ORCH_260101004' }] },
    })
    expectFrozen(report)
  })

  it('AT3 correlates a changed output only with callers that read it', () => {
    const outputs = [{ name: 'status', type: 'Numeric' }, ...base.outputs.slice(1)]
    const path = 'outputs.status.type'
    expect(impact({ ...base, outputs })).toEqual([
      ['affected', path],
      ['unaffected'],
      ['affected', path],
    ])
  })

  it('AT3 matches a quoted output name through its alias', () => {
    const memo = contract('c', { path: 'memo', required: true })
    const name = contract('c', { path: 'weird.name', required: false })
    const outputs = [base.outputs[0], base.outputs[1], { ...base.outputs[2], type: 'Date' }]
    const report = evaluateCallerImpact({
      before: doc(base),
      after: doc({ ...base, outputs }),
      registry: registry([caller('memo'), caller('name'), caller('app-a')]),
      catalog,
      contractSets: [
        set('memo', [memo], fixture('c', { memo: 'x' })),
        set('name', [name], fixture('c', {})),
        passA,
      ],
    })
    expect(report.callers.map((c) => c.status)).toEqual(['affected', 'affected', 'unaffected'])
  })

  it('AT3 correlates removed, changed and newly required inputs with every caller', () => {
    const every = (path: string) => [
      ['affected', path],
      ['affected', path],
      ['affected', path],
    ]
    const added = (required: boolean) => ({
      ...base,
      inputs: [...base.inputs, { name: 'branch', type: 'String', required }],
    })
    expect(impact({ ...base, inputs: [] })).toEqual(every('inputs.site'))
    expect(impact({ ...base, inputs: [{ name: 'site', type: 'Numeric' }] })).toEqual(
      every('inputs.site.type'),
    )
    expect(impact(added(true))).toEqual(every('inputs.branch'))
    expect(impact(added(false))).toEqual([['unaffected'], ['unaffected'], ['unknown']])
  })

  it('AT3 correlates outputs mapped by steps, and every caller when a step is removed', () => {
    const mapped = (name: string, type = 'String') => ({
      stepId: 2,
      name: 'Read',
      type: 'ServiceRequest',
      subType: 'DATA_REQUEST',
      outputMappings: { outputMappings: [{ name, type }] },
    })
    const before = { ...base, outputs: [], steps: [...base.steps, mapped('status')] }
    const changed = { ...before, steps: [...base.steps, mapped('status', 'Numeric')] }
    const rows = impact(changed, before)
    expect(rows.map((r) => r[0])).toEqual(['affected', 'unaffected', 'affected'])
    expect(rows[0]?.[1]).toContain('outputMappings.status')
    expect(impact({ ...before, steps: base.steps }, before)).toEqual([
      ['affected', 'steps.2'],
      ['affected', 'steps.2'],
      ['affected', 'steps.2'],
    ])
  })

  it('AT3 reads the row name inside nested form and grid mappings', () => {
    const nested = (rows: object[], formId = 'W1') => ({
      ...base,
      steps: [
        {
          stepId: 2,
          name: 'Read',
          type: 'ServiceRequest',
          subType: 'FORM_REQUEST',
          outputMappings: {
            formOutputMappings: [{ formId, gridOutputMappings: [{ outputMappings: rows }] }],
          },
        },
      ],
    })
    const row = { name: 'status', id: '1' }
    const before = nested([row])
    const renamed = impact(nested([{ ...row, id: '2' }]), before)
    expect(renamed.map((r) => r[0])).toEqual(['affected', 'unaffected', 'affected'])
    expect(renamed[0]?.[1]).toMatch(/gridOutputMappings\[0\]\.outputMappings\.status\.id$/)
    const moved = impact(nested([row], 'W2'), before)
    expect(moved.map((r) => r[0])).toEqual(['affected', 'affected', 'affected'])
  })

  it('AT3 gives a caller with a validator hook every output change', () => {
    const hook = { version: 1 as const, vendor: 'test', validate: (value: unknown) => ({ value }) }
    const report = evaluateCallerImpact({
      before: doc(base),
      after: doc({ ...base, outputs: base.outputs.slice(1) }),
      registry: registry([caller('app-a')]),
      catalog,
      contractSets: [
        set(
          'app-a',
          [{ id: 'c', fields: [jobId], '~standard': hook }],
          fixture('c', { job: { id: '1' } }),
        ),
      ],
    })
    expect(report.callers).toMatchObject([
      { status: 'affected', diffs: [{ path: 'outputs.status' }] },
    ])
  })

  it('AT3 recognizes native input and output rows that only have wire paths', () => {
    const native = (type: string) => ({
      ...base,
      inputs: undefined,
      inputTypes: [1, 2].map(() => ({ name: 'site', type })),
    })
    expect(impact(native('Numeric'), native('String')).map((r) => r[0])).toEqual([
      'affected',
      'affected',
      'affected',
    ])
  })

  it.each(['inputsToOutputMappings', 'variablesToOutputMappings', 'systemValuesToOutputMappings'])(
    'AT3 matches %s rows by name and by a changed alias',
    (group) => {
      const mapped = (name: string, alias: string) => ({
        ...base,
        outputs: [],
        [group]: [{ name, alias }],
      })
      const statuses = (name: string, from: string, to: string) =>
        impact(mapped(name, to), mapped(name, from)).map((r) => r[0])
      expect(statuses('status', 'x', 'y')).toEqual(['affected', 'unaffected', 'affected'])
      expect(statuses('other', 'job', 'y')).toEqual(['unaffected', 'affected', 'affected'])
      expect(statuses('other', 'x', 'job')).toEqual(['unaffected', 'affected', 'affected'])
    },
  )

  it('AT3 matches a rule output by name', () => {
    const rule = (type: string) => ({
      ...base,
      steps: [{ ...base.steps[0], outputMappings: { ruleOutputMapping: { name: 'job', type } } }],
    })
    const rows = impact(rule('Object'), rule('String'))
    expect(rows[1]?.[1]).toBe('steps.1.outputMappings.ruleOutputMapping.job.type')
    expect(rows.map((r) => r[0])).toEqual(['unaffected', 'affected', 'affected'])
  })

  it('AT3 treats native rows that only have wire paths as relevant to everyone', () => {
    const everyone = ['affected', 'affected', 'affected']
    const outputs = (type: string) => ({
      ...base,
      outputs: undefined,
      outputMappings: [1, 2].map(() => ({ name: 'site', type })),
    })
    const changed = impact(outputs('Numeric'), outputs('String'))
    expect(changed[0]?.[1]).toMatch(/^wire\.outputMappings/)
    expect(changed.map((r) => r[0])).toEqual(everyone)
    const step = { stepId: 7, name: 'Same', type: 'Rule' }
    const steps = (count: number) => ({
      ...base,
      steps: undefined,
      orchestrationSteps: Array.from({ length: count }, () => step),
    })
    const removed = impact(steps(2), steps(3))
    expect(removed[0]?.[1]).toMatch(/^wire\.orchestrationSteps/)
    expect(removed.map((r) => r[0])).toEqual(everyone)
  })

  it('AT3 reports a member added to an existing input', () => {
    const inputs = (...names: string[]) => ({
      ...base,
      inputs: [{ name: 'rows', type: 'Array', array: names.map((name) => ({ name })) }],
    })
    expect(impact(inputs('a', 'b'), inputs('a'))).toEqual([
      ['affected', 'inputs.rows.array[1]'],
      ['affected', 'inputs.rows.array[1]'],
      ['affected', 'inputs.rows.array[1]'],
    ])
  })

  it('AT3 matches an output nested below the value a contract reads', () => {
    const output = (type: string) => ({ ...base, outputs: [{ name: 'job.total', type }] })
    const field: CallerResponseFieldV1 = { path: 'job', required: true, type: 'object' }
    const report = evaluateCallerImpact({
      before: doc(output('String')),
      after: doc(output('Numeric')),
      registry: registry([caller('app-a'), caller('app-job')]),
      catalog,
      contractSets: [passA, set('app-job', [contract('c', field)], fixture('c', { job: {} }))],
    })
    expect(report.callers.map((c) => c.status)).toEqual(['unaffected', 'affected'])
  })

  it('AT3 treats duplicate output rows, which have no stable name, as relevant to everyone', () => {
    const outputs = [base.outputs[0], base.outputs[0]]
    const rows = impact(
      { ...base, outputs: [outputs[0], { name: 'status', type: 'Date' }] },
      {
        ...base,
        outputs,
      },
    )
    expect(rows.map((r) => r[0])).toEqual(['affected', 'affected', 'affected'])
  })

  it('AT3 keeps a caller without evidence unknown when behavior changes', () => {
    const steps = [{ ...base.steps[0], udoName: 'RULE_B' }]
    expect(impact({ ...base, steps })).toEqual([['unaffected'], ['unaffected'], ['unknown']])
    expect(impact({ ...base, description: 'New text' })).toEqual([
      ['unaffected'],
      ['unaffected'],
      ['unaffected'],
    ])
    const reversed = [...base.outputs].reverse()
    expect(impact({ ...base, outputs: reversed })).toEqual([
      ['unaffected'],
      ['unaffected'],
      ['unknown'],
    ])
    expect(impact(base)).toEqual([['unaffected'], ['unaffected'], ['unaffected']])
    expect(impact({ ...base, name: 'RENAMED' }).map((r) => r[0])).toEqual([
      'affected',
      'affected',
      'affected',
    ])
  })

  it('AT3 reports declared contracts that were not supplied', () => {
    const rule = { ...base, steps: [{ ...base.steps[0], udoName: 'RULE_B' }] }
    const evaluate = (contractIds: string[], after: object = rule) =>
      evaluateCallerImpact({
        before: doc(base),
        after: doc(after),
        registry: registry([caller('app-a', undefined, contractIds)]),
        catalog,
        contractSets: [passA],
      }).callers[0]
    expect(evaluate(['c'])).toMatchObject({ status: 'unaffected' })
    // The missing contract may read the removed output.
    const removed = { ...base, outputs: base.outputs.slice(0, 1) }
    expect(evaluate(['c'], removed)).toMatchObject({ status: 'unaffected' })
    expect(evaluate(['c', 'error'], removed)).toMatchObject({ status: 'affected' })
    expect(evaluate(['c', 'error'])).toMatchObject({
      status: 'unknown',
      unknownReason: 'contracts-not-run',
      contracts: [
        { contractId: 'c', status: 'pass' },
        { contractId: 'error', status: 'not-run', notRunReason: 'no-contract' },
      ],
    })
  })

  it('AT3 separates callers of another orchestration, and distrusts a catalog without this one', () => {
    const evaluate = (targets: (typeof job)[]) =>
      evaluateCallerImpact({
        before: doc(base),
        after: doc({ ...base, inputs: [] }),
        registry: registry([caller('app-o', route + other.name)]),
        catalog: targets,
        contractSets: [],
      }).callers[0]
    expect(evaluate(catalog)).toMatchObject({ status: 'unaffected', diffs: [] })
    expect(evaluate([other])).toMatchObject({
      status: 'unknown',
      unknownReason: 'orchestration-not-in-catalog',
    })
  })

  it('AT4 refuses mismatched documents, unregistered contract sets and invalid contracts', () => {
    const input = {
      before: doc(base),
      after: doc(base),
      registry: registry([caller('app-a')]),
      catalog,
      contractSets: [passA],
    }
    expect(() => evaluateCallerImpact({ ...input, after: doc(base, other) })).toThrow(TypeError)
    expect(() => evaluateCallerImpact({ ...input, contractSets: [passA, passB] })).toThrow(/app-b/)
    const bad = set('app-a', [contract('c', { ...statusOk, path: '__proto__' })])
    expect(() => evaluateCallerImpact({ ...input, contractSets: [bad] })).toThrow(
      /fields\[0\]\.path/,
    )
  })

  it('R10.6 attributes type changes, removals, and alias additions on native and nested rule mappings', () => {
    const varMap = (mappings: object[]) => ({
      ...base,
      outputs: [],
      variablesToOutputMappings: mappings,
    })
    const before = varMap([{ name: 'internal', alias: 'status', type: 'String' }])
    expect(
      impact(varMap([{ name: 'internal', alias: 'status', type: 'Numeric' }]), before),
    ).toEqual([
      ['affected', 'variablesToOutputMappings.internal.type'],
      ['unaffected'],
      ['affected', 'variablesToOutputMappings.internal.type'],
    ])
    expect(impact(varMap([]), before)).toEqual([
      ['affected', 'variablesToOutputMappings.internal'],
      ['unaffected'],
      ['affected', 'variablesToOutputMappings.internal'],
    ])
    expect(
      impact(
        varMap([{ name: 'internal', alias: 'status', type: 'String' }]),
        varMap([{ name: 'internal', type: 'String' }]),
      ),
    ).toEqual([
      ['affected', 'variablesToOutputMappings.internal.alias'],
      ['unaffected'],
      ['affected', 'variablesToOutputMappings.internal.alias'],
    ])

    const ruleDoc = (mapping: object | undefined) => ({
      ...base,
      outputs: [],
      steps: [
        {
          ...base.steps[0],
          trueActions: [
            {
              stepId: 2,
              name: 'Nested',
              type: 'Rule',
              udoName: 'RULE_B',
              ...(mapping ? { outputMappings: { ruleOutputMapping: mapping } } : {}),
            },
          ],
        },
      ],
    })
    const ruleBefore = ruleDoc({ name: 'internal', alias: 'status', type: 'String' })
    const ruleChanged = impact(
      ruleDoc({ name: 'internal', alias: 'status', type: 'Numeric' }),
      ruleBefore,
    )
    expect(ruleChanged.map((r) => r[0])).toEqual(['affected', 'unaffected', 'affected'])
    expect(ruleChanged[0]?.[1]).toContain('ruleOutputMapping.internal.type')
    const ruleRemoved = impact(ruleDoc(undefined), ruleBefore)
    expect(ruleRemoved.map((r) => r[0])).toEqual(['affected', 'unaffected', 'affected'])
  })

  it('R10.6 matches wildcard contract paths segment-by-segment without substring false positives', () => {
    const jobsContract = contract('c', { path: 'jobs.*.id', required: true, type: 'string' })
    const jobsCaller = set('app-jobs', [jobsContract], fixture('c', { jobs: [{ id: '1' }] }))
    const report = evaluateCallerImpact({
      before: doc({ ...base, outputs: [{ name: 'jobs.0.id', type: 'String' }] }),
      after: doc({ ...base, outputs: [{ name: 'jobs.0.id', type: 'Numeric' }] }),
      registry: registry([caller('app-jobs'), caller('app-b')]),
      catalog,
      contractSets: [jobsCaller, passB],
    })
    expect(report.callers.map((c) => [c.status, c.diffs.map((d) => d.path)])).toEqual([
      ['affected', ['outputs["jobs.0.id"].type']],
      ['unaffected', []],
    ])

    // Removing root output `id` must NOT affect a caller reading only `job.id`.
    const rootId = evaluateCallerImpact({
      before: doc({
        ...base,
        outputs: [
          { name: 'id', type: 'String' },
          { name: 'job', type: 'Object' },
        ],
      }),
      after: doc({ ...base, outputs: [{ name: 'job', type: 'Object' }] }),
      registry: registry([caller('app-b')]),
      catalog,
      contractSets: [passB],
    })
    expect(rootId.callers[0]).toMatchObject({ status: 'unaffected', diffs: [] })
  })

  it('R10.6 preserves failing fixtures on unrelated callers without marking impact breaking', () => {
    const failingOther = set('app-o', [contract('c', statusOk)], fixture('c', { status: 'ERR' }))
    const evalOther = (targets: (typeof job)[]) =>
      evaluateCallerImpact({
        before: doc(base),
        after: doc({ ...base, inputs: [] }),
        registry: registry([caller('app-o', route + other.name)]),
        catalog: targets,
        contractSets: [failingOther],
      }).callers[0]
    expect(evalOther(catalog)).toMatchObject({
      status: 'unaffected',
      diffs: [],
      contracts: [{ contractId: 'c', status: 'fail' }],
      failures: [{ callerId: 'app-o', path: 'status', code: 'const' }],
    })
    expect(evalOther([other])).toMatchObject({
      status: 'unknown',
      unknownReason: 'orchestration-not-in-catalog',
      contracts: [{ contractId: 'c', status: 'fail' }],
      failures: [{ callerId: 'app-o', path: 'status', code: 'const' }],
    })
  })

  it('R10.6 rejects inherited array indices and thenable or prototype-inherited validator results', () => {
    const jobs: unknown[] = []
    jobs.length = 1
    Object.setPrototypeOf(
      jobs,
      Object.assign(Object.create(Array.prototype), { 0: { id: 'inherited' } }),
    )
    const sparseReport = validateCallerContracts([
      set(
        'app-sparse',
        [contract('c', { path: 'jobs.*.id', required: true, type: 'string' })],
        fixture('c', { jobs }),
      ),
    ])[0]
    expect(sparseReport).toMatchObject({
      status: 'fail',
      failures: [{ code: 'missing', path: 'jobs.0.id' }],
    })

    const badEnum: unknown[] = []
    badEnum.length = 1
    Object.setPrototypeOf(badEnum, Object.assign(Object.create(Array.prototype), { 0: 'OK' }))
    expect(() =>
      validateCallerContracts([
        set(
          'app-enum',
          [contract('c', { path: 'status', required: true, enum: badEnum as string[] })],
          fixture('c', { status: 'OK' }),
        ),
      ]),
    ).toThrow(TypeError)

    const validatorResults: unknown[] = [
      Object.assign(Promise.resolve({ issues: [{ message: 'bad' }] }), { value: 1 }),
      Object.assign(Promise.reject(new Error('late')), { value: 1 }),
      Object.create({ value: 1 }),
    ]
    for (const returned of validatorResults) {
      const hook = { version: 1 as const, vendor: 'test', validate: () => returned }
      const report = validateCallerContracts([
        set('app-v', [{ id: 'c', fields: [], '~standard': hook }], fixture('c', {})),
      ])[0]
      expect(report).toMatchObject({
        status: 'fail',
        failures: [{ code: 'validator' }],
      })
    }
    const ownUndefined = {
      version: 1 as const,
      vendor: 'test',
      validate: () => ({ value: undefined }),
    }
    expect(
      validateCallerContracts([
        set('app-ok', [{ id: 'c', fields: [], '~standard': ownUndefined }], fixture('c', {})),
      ])[0]?.status,
    ).toBe('pass')

    // Prototype-inherited issues MUST still report failure even when own `value` is present.
    const inheritedIssues = {
      version: 1 as const,
      vendor: 'test',
      validate: () => Object.assign(Object.create({ issues: [{ message: 'bad' }] }), { value: 1 }),
    }
    expect(
      validateCallerContracts([
        set('app-inh', [{ id: 'c', fields: [], '~standard': inheritedIssues }], fixture('c', {})),
      ])[0],
    ).toMatchObject({
      status: 'fail',
      failures: [{ code: 'validator', reason: 'bad' }],
    })
  })

  it('R10.6 normalizes whitespace in aliases, isolates aliases by mapping scope, handles quoted mapping names, and restricts * to array indices', () => {
    // 1. Whitespace-padded names in root outputs and native mapping groups
    for (const group of [
      'outputs',
      'inputsToOutputMappings',
      'variablesToOutputMappings',
      'systemValuesToOutputMappings',
    ] as const) {
      const make = (type: string) => ({
        ...base,
        outputs: [],
        [group]: [{ name: ' internal ', alias: ' status ', type }],
      })
      const rows = impact(make('Numeric'), make('String'))
      expect(
        rows.map((r) => r[0]),
        group,
      ).toEqual(['affected', 'unaffected', 'affected'])
      expect(rows[0]?.[1], group).toBe(`${group}.internal.type`)
    }

    // 2. Quoted mapping name containing `.outputMappings.` must not confuse path parsing
    const quotedRule = (type: string) => ({
      ...base,
      outputs: [],
      steps: [
        {
          ...base.steps[0],
          outputMappings: {
            ruleOutputMapping: {
              name: 'other.outputMappings.job.id',
              alias: 'status',
              type,
            },
          },
        },
      ],
    })
    const quotedRows = impact(quotedRule('Numeric'), quotedRule('String'))
    expect(quotedRows.map((r) => r[0])).toEqual(['affected', 'unaffected', 'affected'])
    expect(quotedRows[0]?.[1]).toBe(
      'steps.1.outputMappings.ruleOutputMapping["other.outputMappings.job.id"].type',
    )

    // 3. Same internal row name in two independent steps must not leak aliases across steps
    const twoSteps = (firstType: string) => ({
      ...base,
      outputs: [],
      steps: [
        {
          stepId: 1,
          name: 'First',
          type: 'Rule',
          udoName: 'RULE_A',
          outputMappings: {
            ruleOutputMapping: { name: 'internal', alias: 'status', type: firstType },
          },
        },
        {
          stepId: 2,
          name: 'Second',
          type: 'Rule',
          udoName: 'RULE_B',
          outputMappings: {
            ruleOutputMapping: { name: 'internal', alias: 'job', type: 'String' },
          },
        },
      ],
    })
    const scopedRows = impact(twoSteps('Numeric'), twoSteps('String'))
    expect(scopedRows.map((r) => r[0])).toEqual(['affected', 'unaffected', 'affected'])

    // 4. Wildcard `*` matches array indices only, NOT arbitrary property names like `entry` or `length`
    const jobsContract = contract('c', { path: 'jobs.*.id', required: true, type: 'string' })
    const jobsCaller = set('app-jobs', [jobsContract], fixture('c', { jobs: [{ id: '1' }] }))
    for (const nonIndex of ['jobs.entry.id', 'jobs.length.id']) {
      const report = evaluateCallerImpact({
        before: doc({ ...base, outputs: [{ name: nonIndex, type: 'String' }] }),
        after: doc({ ...base, outputs: [{ name: nonIndex, type: 'Numeric' }] }),
        registry: registry([caller('app-jobs')]),
        catalog,
        contractSets: [jobsCaller],
      })
      expect(report.callers[0], nonIndex).toMatchObject({ status: 'unaffected', diffs: [] })
    }
  })

  it('R10.6 handles root outputMappings aliases, quoted reserved names, descendant-reserved step IDs, opaque step wire fallbacks, and spaced wire field names', () => {
    // 1. Root outputMappings (when outputs is absent) emits outputs.<name>
    const rootOutMap = (rows: object[]) => ({
      ...base,
      outputs: undefined,
      outputMappings: rows,
    })
    const rootBefore = rootOutMap([{ name: 'internal', alias: 'status', type: 'String' }])
    expect(
      impact(rootOutMap([{ name: 'internal', alias: 'status', type: 'Numeric' }]), rootBefore),
    ).toEqual([
      ['affected', 'outputs.internal.type'],
      ['unaffected'],
      ['affected', 'outputs.internal.type'],
    ])
    expect(impact(rootOutMap([]), rootBefore)).toEqual([
      ['affected', 'outputs.internal'],
      ['unaffected'],
      ['affected', 'outputs.internal'],
    ])

    // 2. Quoted reserved row names (`outputMappings`, `formOutputMappings`) preserve row identity
    const reservedDirect = (name: string, alias: string, type: string) => ({
      ...base,
      outputs: [],
      steps: [
        {
          ...base.steps[0],
          outputMappings: [{ name, alias, type }],
        },
      ],
    })
    expect(
      impact(
        reservedDirect('outputMappings', 'status', 'Numeric'),
        reservedDirect('outputMappings', 'status', 'String'),
      ),
    ).toEqual([
      ['affected', 'steps.1.outputMappings["outputMappings"].type'],
      ['unaffected'],
      ['affected', 'steps.1.outputMappings["outputMappings"].type'],
    ])
    expect(
      impact(
        reservedDirect('formOutputMappings', 'otherAlias', 'Numeric'),
        reservedDirect('formOutputMappings', 'otherAlias', 'String'),
      ),
    ).toEqual([
      ['unaffected'],
      ['unaffected'],
      ['affected', 'steps.1.outputMappings["formOutputMappings"].type'],
    ])

    // 3. Anonymous first step with descendant stepId `step_1` receives `step_1_` in both diff and aliases
    const nestedReserved = (type: string) => ({
      ...base,
      outputs: [],
      steps: [
        {
          name: 'Outer',
          type: 'Rule',
          udoName: 'RULE_A',
          outputMappings: {
            ruleOutputMapping: { name: 'internal', alias: 'status', type },
          },
          trueActions: [{ stepId: 'step_1', name: 'Child', type: 'Rule', udoName: 'RULE_B' }],
        },
      ],
    })
    expect(impact(nestedReserved('Numeric'), nestedReserved('String'))).toEqual([
      ['affected', 'steps.step_1_.outputMappings.ruleOutputMapping.internal.type'],
      ['unaffected'],
      ['affected', 'steps.step_1_.outputMappings.ruleOutputMapping.internal.type'],
    ])

    // 4. Opaque duplicate step mapping rows (`steps.1.outputMappings.wire...`) conservatively affect everyone
    const dupStepMap = (type: string) => ({
      ...base,
      outputs: [],
      steps: [
        {
          ...base.steps[0],
          outputMappings: {
            outputMappings: [
              { name: 'dup', type },
              { name: 'dup', type: 'String' },
            ],
          },
        },
      ],
    })
    const dupRows = impact(dupStepMap('Numeric'), dupStepMap('String'))
    expect(dupRows[0]?.[1]).toContain('.wire.')
    expect(dupRows.map((r) => r[0])).toEqual(['affected', 'affected', 'affected'])

    // 5. Wire field names containing spaces (`vendor key`) keep input/output correlation intact
    const spacedIn = (val: string) => ({
      ...base,
      inputs: [{ name: 'site', type: 'String', 'vendor key': val }],
    })
    expect(impact(spacedIn('b'), spacedIn('a'))).toEqual([
      ['affected', 'inputs.site.vendor key'],
      ['affected', 'inputs.site.vendor key'],
      ['affected', 'inputs.site.vendor key'],
    ])
    const spacedOut = (val: string) => ({
      ...base,
      outputs: [{ name: 'status', type: 'String', 'vendor key': val }, ...base.outputs.slice(1)],
    })
    expect(impact(spacedOut('b'), spacedOut('a'))).toEqual([
      ['affected', 'outputs.status.vendor key'],
      ['unaffected'],
      ['affected', 'outputs.status.vendor key'],
    ])
  })

  it('R10.6 handles duplicate step IDs, newly required wire-fallback inputs, non-array orchestrationSteps, and isolated outputList scopes', () => {
    // 1. Duplicate step IDs (root and nested trueActions/falseActions) conservatively affect all mapped callers
    const dupSteps = (type: string) => ({
      ...base,
      outputs: [],
      steps: [
        {
          stepId: 1,
          name: 'First',
          type: 'Rule',
          udoName: 'RULE_A',
          outputMappings: { outputMappings: [{ name: 'status', type }] },
        },
        { stepId: 1, name: 'Second', type: 'Rule', udoName: 'RULE_B' },
      ],
    })
    expect(impact(dupSteps('Numeric'), dupSteps('String')).map((r) => r[0])).toEqual([
      'affected',
      'affected',
      'affected',
    ])
    const dupBranchSteps = (branch: 'trueActions' | 'falseActions', type: string) => ({
      ...base,
      outputs: [],
      steps: [
        {
          ...base.steps[0],
          [branch]: [
            {
              stepId: 9,
              name: 'A',
              type: 'Rule',
              udoName: 'RULE_A',
              outputMappings: { outputMappings: [{ name: 'status', type }] },
            },
            { stepId: 9, name: 'B', type: 'Rule', udoName: 'RULE_B' },
          ],
        },
      ],
    })
    for (const branch of ['trueActions', 'falseActions'] as const) {
      expect(
        impact(dupBranchSteps(branch, 'Numeric'), dupBranchSteps(branch, 'String')).map(
          (r) => r[0],
        ),
        branch,
      ).toEqual(['affected', 'affected', 'affected'])
    }

    // 2. Newly required input appended behind duplicate input names (`wire.inputs[2]` and `wire.inputTypes[2]`)
    for (const key of ['inputs', 'inputTypes'] as const) {
      const make = (extra: object[]) => ({
        ...base,
        inputs: undefined,
        [key]: [{ name: 'site', type: 'String' }, { name: 'site', type: 'String' }, ...extra],
      })
      const reqRows = impact(make([{ name: 'branch', type: 'String', required: true }]), make([]))
      expect(
        reqRows.map((r) => r[0]),
        `${key} required`,
      ).toEqual(['affected', 'affected', 'affected'])
      const optRows = impact(make([{ name: 'branch', type: 'String', required: false }]), make([]))
      expect(
        optRows.map((r) => r[0]),
        `${key} optional`,
      ).toEqual(['unaffected', 'unaffected', 'unknown'])
    }

    // 3. Non-array orchestrationSteps alongside valid steps array selects steps for aliases
    const badOrchSteps = (type: string) => ({
      ...base,
      outputs: [],
      orchestrationSteps: {},
      steps: [
        {
          stepId: 1,
          name: 'Valid',
          type: 'Rule',
          udoName: 'RULE_A',
          outputMappings: { ruleOutputMapping: { name: 'internal', alias: 'status', type } },
        },
      ],
    })
    expect(impact(badOrchSteps('Numeric'), badOrchSteps('String'))).toEqual([
      ['affected', 'steps.1.outputMappings.ruleOutputMapping.internal.type'],
      ['unaffected'],
      ['affected', 'steps.1.outputMappings.ruleOutputMapping.internal.type'],
    ])

    // 4. outputList aliases never leak into root outputs or root outputMappings
    const withOutputList = (rootKey: 'outputs' | 'outputMappings', type: string) => ({
      ...base,
      outputs: undefined,
      [rootKey]: [{ name: 'internal', alias: 'status', type }],
      outputList: [{ name: 'internal', alias: 'job', type: 'String' }],
    })
    for (const rootKey of ['outputs', 'outputMappings'] as const) {
      expect(
        impact(withOutputList(rootKey, 'Numeric'), withOutputList(rootKey, 'String')),
        rootKey,
      ).toEqual([
        ['affected', 'outputs.internal.type'],
        ['unaffected'],
        ['affected', 'outputs.internal.type'],
      ])
    }
  })

  it('R10.6 normalizes whitespace on edited required inputs and matches graph-ir requiredness across named and indexed paths', () => {
    // 1. Edited document with untrimmed added required input matches round-tripped metadata
    const beforeDoc = doc(base)
    const editedAfter = {
      ...beforeDoc,
      inputs: [...beforeDoc.inputs, { ...beforeDoc.inputs[0]!, name: ' branch ', required: true }],
    }
    const roundTrippedAfter = doc(serializeOrchestrationMetadata(editedAfter))
    const run = (afterDoc: typeof beforeDoc) =>
      evaluateCallerImpact({
        before: beforeDoc,
        after: afterDoc,
        registry: registry([caller('app-a'), caller('app-b'), caller('app-c')]),
        catalog,
        contractSets: [passA, passB],
      }).callers.map((c) => [c.status, ...c.diffs.map((d) => d.path)])
    expect(run(editedAfter)).toEqual([
      ['affected', 'inputs.branch'],
      ['affected', 'inputs.branch'],
      ['affected', 'inputs.branch'],
    ])
    expect(run(editedAfter)).toEqual(run(roundTrippedAfter))

    // 2. Canonical requiredness parity (`true` / `"true"` only; `"yes"`, `"Y"`, `"1"`, `"TRUE"` are not required)
    for (const rawReq of ['yes', 'Y', '1', 'TRUE'] as const) {
      const named = impact({
        ...base,
        inputs: [...base.inputs, { name: 'branch', type: 'String', required: rawReq }],
      })
      const indexed = impact(
        {
          ...base,
          inputs: [
            { name: 'site', type: 'String' },
            { name: 'site', type: 'String' },
            { name: 'branch', type: 'String', required: rawReq },
          ],
        },
        {
          ...base,
          inputs: [
            { name: 'site', type: 'String' },
            { name: 'site', type: 'String' },
          ],
        },
      )
      expect(
        named.map((r) => r[0]),
        `named ${rawReq}`,
      ).toEqual(['unaffected', 'unaffected', 'unknown'])
      expect(
        indexed.map((r) => r[0]),
        `indexed ${rawReq}`,
      ).toEqual(['unaffected', 'unaffected', 'unknown'])
    }
    const strTrueIndexed = impact(
      {
        ...base,
        inputs: [
          { name: 'site', type: 'String' },
          { name: 'site', type: 'String' },
          { name: 'branch', type: 'String', required: 'true' },
        ],
      },
      {
        ...base,
        inputs: [
          { name: 'site', type: 'String' },
          { name: 'site', type: 'String' },
        ],
      },
    )
    expect(strTrueIndexed.map((r) => r[0])).toEqual(['affected', 'affected', 'affected'])

    // 3. Root output identity follows outputName (name || alias), never row `id`
    for (const rootKey of ['outputs', 'outputMappings'] as const) {
      const make = (type: string) => ({
        ...base,
        outputs: undefined,
        [rootKey]: [
          { id: 'job', alias: 'status', type: 'String' },
          { alias: 'job', type },
        ],
      })
      expect(impact(make('Numeric'), make('String')), rootKey).toEqual([
        ['unaffected'],
        ['affected', 'outputs.job.type'],
        ['affected', 'outputs.job.type'],
      ])
    }
  })
})
