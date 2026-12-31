import { describe, expect, it } from 'vite-plus/test'

import {
  parseCallerRegistry,
  resolveCallerMappings,
  type CallerAliasEntry,
  type CallerInventoryEntry,
  type CallerRegistryV1,
  type OrchestrationCatalogTarget,
} from './caller-registry.ts'

const job = { omwObjectName: 'ORCH_260101001', name: 'DEMO_ORCH_CREATE_JOB' }
const other = { omwObjectName: 'ORCH_260101002', name: 'My Orch' }
const catalog = [job, other]
const route = '/jderest/v3/orchestrator/'
const proxy = '/api/jobs/create'
const provenance = {
  repo: 'apps',
  file: 'jobs/create.ts',
  line: 42,
  commit: 'abcDEF0',
  capturedAt: '2024-02-29T22:59:59.123-05:00',
  extractor: 'ais-sdk',
}

function caller(path = route + job.name, serviceVersion = 'v3', app = 'app-a') {
  return {
    id: app + '-create',
    app,
    action: 'createJob',
    endpoint: { path, serviceVersion },
    effect: 'mutation' as const,
    provenance: { ...provenance },
    contractIds: ['success', 'error'],
  }
}

function alias(from: string, target: string): CallerAliasEntry {
  return {
    alias: from,
    target,
    aliasKind: from.startsWith('/') ? 'reverse-proxy' : 'name',
    provenance: { ...provenance, file: 'routes.ts' },
  }
}

function registry(
  callers: readonly CallerInventoryEntry[] = [caller()],
  aliases: readonly CallerAliasEntry[] = [],
): CallerRegistryV1 {
  return {
    schemaVersion: 1,
    registryId: 'jobs',
    generatedAt: '2026-01-01T00:00:00Z',
    callers,
    aliases,
  }
}

function expectFrozen(value: unknown): void {
  if (value && typeof value === 'object') {
    expect(Object.isFrozen(value)).toBe(true)
    Object.values(value).forEach(expectFrozen)
  }
}

function issues(raw: unknown) {
  const parsed = parseCallerRegistry(raw)
  if (parsed.ok) {
    throw new Error('Accepted an invalid registry')
  }
  expectFrozen(parsed)
  return parsed.errors.map(({ path, code, message }) => {
    expect(message.trim()).not.toBe('')
    return [path, code]
  })
}

describe('parseCallerRegistry', () => {
  it('AT1 accepts distinct callers of one action and returns a detached, frozen registry', () => {
    const raw = registry([caller(), caller(undefined, 'v3', 'app-b')], [alias(proxy, job.name)])
    const input = JSON.parse(JSON.stringify(raw))
    const result = parseCallerRegistry(input)
    expect(result).toStrictEqual({ ok: true, registry: raw })
    expectFrozen(result)
    input.callers[0].endpoint.path = '/changed'
    input.callers[1].contractIds.pop()
    input.aliases[0].provenance.line++
    expect(result).toStrictEqual({ ok: true, registry: raw })
  })

  it('accepts explicit unknown and read effects, absent contracts, offsets, and versioned aliases', () => {
    const { contractIds: _, ...entry } = caller()
    const raw = registry(
      [
        { ...entry, effect: 'unknown' },
        { ...caller('/.well-known/%41', 'v2', 'b'), effect: 'read', contractIds: undefined },
      ],
      [
        {
          ...alias('/old/v1', job.name),
          aliasKind: 'versioned-route',
          provenance: { ...provenance, commit: 'f'.repeat(40), line: Number.MAX_SAFE_INTEGER },
        },
      ],
    )
    expect(parseCallerRegistry(raw)).toMatchObject({ ok: true })
  })

  it('AT1 reports all schema, identity, endpoint, effect and provenance defects together', () => {
    const { effect: _, ...entry } = caller()
    const errors = issues({
      ...registry(),
      schemaVersion: 2,
      generatedAt: '2025-02-29T10:00:00Z',
      registryId: '  ',
      extra: true,
      callers: [
        caller(),
        {
          ...entry,
          contractIds: ['a', 'a', 2],
          endpoint: { path: '/a//b', serviceVersion: '', extra: 1 },
          provenance: {
            ...provenance,
            line: 0,
            commit: 'ggggggg',
            capturedAt: 'yesterday',
            extra: 1,
          },
          extra: 1,
        },
      ],
      aliases: [{ alias: '/api/x?y', target: '', aliasKind: 'guess', provenance: null, extra: 1 }],
    })
    const expected = [
      ['schemaVersion', 'unsupported-schema-version'],
      ['generatedAt', 'invalid-field'],
      ['registryId', 'invalid-field'],
      ['extra', 'unknown-field'],
      ['callers[1].id', 'duplicate-id'],
      ['callers[1].action', 'duplicate-id'],
      ['callers[1].contractIds[1]', 'duplicate-id'],
      ['callers[1].contractIds[2]', 'invalid-field'],
      ['callers[1].effect', 'invalid-effect'],
      ['callers[1].endpoint.path', 'invalid-endpoint'],
      ['callers[1].endpoint.serviceVersion', 'invalid-endpoint'],
      ['callers[1].endpoint.extra', 'unknown-field'],
      ['callers[1].provenance.line', 'invalid-provenance'],
      ['callers[1].provenance.commit', 'invalid-provenance'],
      ['callers[1].provenance.capturedAt', 'invalid-provenance'],
      ['callers[1].provenance.extra', 'unknown-field'],
      ['callers[1].extra', 'unknown-field'],
      ['aliases[0].alias', 'invalid-endpoint'],
      ['aliases[0].target', 'invalid-field'],
      ['aliases[0].aliasKind', 'invalid-field'],
      ['aliases[0].provenance', 'invalid-provenance'],
      ['aliases[0].extra', 'unknown-field'],
    ]
    expect(errors).toHaveLength(expected.length)
    expect(errors).toEqual(expect.arrayContaining(expected))
  })

  it('distinguishes action pairs even if a separator occurs in either field', () => {
    const a = { ...caller(), app: 'a:b', action: 'c' }
    const b = { ...caller(), app: 'a', action: 'b:c', id: 'b' }
    expect(parseCallerRegistry(registry([a, b]))).toMatchObject({ ok: true })
    expect(issues(registry([a, { ...a, id: 'b' }]))).toEqual([
      ['callers[1].action', 'duplicate-id'],
    ])
    expect(issues(registry([a, { ...b, id: a.id }]))).toEqual([['callers[1].id', 'duplicate-id']])
  })

  it.each([
    '/a/%2e%2e/b',
    '/a%2Fb',
    '/a%5cb',
    '/a%00',
    '/a%1F',
    '/a%0a',
    '/a%7f',
    '/a//b',
    '/a/./b',
    '/.',
    '/a/.',
    '/..b',
    '/a\\b',
    '/api/x?y',
    '/a#b',
    '/a b',
    '/a\u0000',
    '/a\u0085',
    '/a\u202e',
    '/a%',
    '/a%1',
    '/a%x0',
  ])('AT1 rejects unsafe paths on callers and aliases %j', (path) => {
    expect(issues(registry([caller(path)], [alias(path, job.name)]))).toEqual(
      expect.arrayContaining([
        ['callers[0].endpoint.path', 'invalid-endpoint'],
        ['aliases[0].alias', 'invalid-endpoint'],
      ]),
    )
  })

  it.each(['', 'relative', 'https://ais/jderest/orchestrator/F'])(
    'requires an absolute path %j',
    (path) => {
      expect(issues(registry([caller(path)]))).toEqual([
        ['callers[0].endpoint.path', 'invalid-endpoint'],
      ])
    },
  )

  it.each([
    ['commit', '123456'],
    ['commit', 'a'.repeat(41)],
    ['commit', '123456z'],
    ['line', 1.5],
    ['line', Number.MAX_SAFE_INTEGER + 1],
    ['line', -1],
    ['line', '2'],
    ['repo', ''],
    ['file', null],
    ['extractor', ' '],
    ['capturedAt', '2026-01-01'],
    ['capturedAt', '2026-04-31T15:10:09+05:00'],
    ['capturedAt', '2026-04-25T12:10:09'],
    ['capturedAt', '2026-04-25T10:10:09+25:00'],
    ['capturedAt', '2026-04-25T12:60:00Z'],
    ['capturedAt', '2026-04-25T24:01:00Z'],
  ] as const)('validates provenance %s = %j on both record types', (field, value) => {
    const bad = { ...provenance, [field]: value }
    expect(
      issues(
        registry([{ ...caller(), provenance: bad }], [{ ...alias('x', 'y'), provenance: bad }]),
      ),
    ).toEqual([
      [`callers[0].provenance.${field}`, 'invalid-provenance'],
      [`aliases[0].provenance.${field}`, 'invalid-provenance'],
    ])
  })

  it('rejects non-JSON records, accessors, sparse arrays and non-exact field types without throwing', () => {
    const revocable = Proxy.revocable({}, {})
    revocable.revoke()
    for (const raw of [
      null,
      undefined,
      1,
      true,
      'x',
      [],
      new Date(),
      revocable.proxy,
      Object.create(registry()),
    ]) {
      expect(issues(raw)).toContainEqual(['$', 'invalid-field'])
    }
    const input = {
      ...registry(),
      schemaVersion: '1',
      callers: [
        null,
        {
          ...caller(),
          id: 3,
          app: '',
          action: ' ',
          endpoint: [],
          effect: 'write',
          contractIds: 'x',
        },
      ],
      aliases: {},
    }
    expect(issues(input)).toEqual(
      expect.arrayContaining([
        ['schemaVersion', 'unsupported-schema-version'],
        ['callers[0]', 'invalid-field'],
        ['callers[1].id', 'invalid-field'],
        ['callers[1].app', 'invalid-field'],
        ['callers[1].action', 'invalid-field'],
        ['callers[1].endpoint', 'invalid-endpoint'],
        ['callers[1].effect', 'invalid-effect'],
        ['callers[1].contractIds', 'invalid-field'],
        ['aliases', 'invalid-field'],
      ]),
    )
    expect(issues({ ...registry(), callers: Array(2) })).not.toHaveLength(0)
    let reads = 0
    const entry = Object.defineProperty(caller(), 'id', {
      get() {
        reads++
        return 'x'
      },
    })
    expect(issues(registry([entry]))).toContainEqual(['callers[0].id', 'invalid-field'])
    expect(reads).toBe(0)
  })

  it('keeps checking siblings when an entry cannot be inspected', () => {
    const revoked = Proxy.revocable(caller(), {})
    revoked.revoke()
    const raw = {
      ...registry(),
      callers: [revoked.proxy, { ...caller(), effect: null }],
      aliases: null,
    }
    expect(issues(raw)).toEqual([
      ['callers[0]', 'invalid-field'],
      ['callers[1].effect', 'invalid-effect'],
      ['aliases', 'invalid-field'],
    ])
  })

  it('requires all root fields and tells the caller how to correct an omitted effect', () => {
    expect(issues({})).toEqual([
      ['schemaVersion', 'unsupported-schema-version'],
      ['registryId', 'invalid-field'],
      ['generatedAt', 'invalid-field'],
      ['callers', 'invalid-field'],
      ['aliases', 'invalid-field'],
    ])
    const { effect: _, ...entry } = caller()
    expect(parseCallerRegistry({ ...registry(), callers: [entry] })).toStrictEqual({
      ok: false,
      errors: [
        {
          path: 'callers[0].effect',
          code: 'invalid-effect',
          message: 'Expected read, mutation or unknown.',
        },
      ],
    })
  })

  it('reports extra symbol and hidden keys even on nested records and arrays', () => {
    const row = Object.defineProperty(caller(), 'hidden', { value: true })
    const raw = Object.defineProperty(registry([row]), Symbol('extra'), { value: 0 })
    Object.defineProperty(raw.aliases, 'more', { value: 0 })
    Object.defineProperty(row.endpoint, Symbol('path'), { value: 'ignored' })
    expect(issues(raw)).toEqual(
      expect.arrayContaining([
        ['Symbol(extra)', 'unknown-field'],
        ['callers[0].hidden', 'unknown-field'],
        ['callers[0].endpoint.Symbol(path)', 'unknown-field'],
        ['aliases.more', 'unknown-field'],
      ]),
    )
  })

  it('detects back edges in disconnected, branching graphs without treating joins as cycles', () => {
    const dag = [alias('a', 'b'), alias('a', 'c'), alias('b', 'd'), alias('c', 'd')]
    expect(parseCallerRegistry(registry([], dag))).toMatchObject({ ok: true })
    const edges = [...dag, alias('x', 'x'), alias('y', 'z'), alias('z', 'y'), alias('d', 'a')]
    expect(issues(registry([], edges))).toEqual(
      expect.arrayContaining([
        ['aliases[4].target', 'invalid-field'],
        ['aliases[6].target', 'invalid-field'],
        ['aliases[7].target', 'invalid-field'],
      ]),
    )
  })

  it('handles a long chain and a cycle deeper than the call stack', () => {
    const chain = Array.from({ length: 12_000 }, (_, i) => alias(String(i), String(i + 1)))
    expect(parseCallerRegistry(registry([], chain)).ok).toBe(true)
    chain.push(alias(String(chain.length), '0'))
    expect(issues(registry([], chain))).toEqual([['aliases[12000].target', 'invalid-field']])
  })
})

function resolve(
  path: string,
  aliases: readonly CallerAliasEntry[] = [],
  targets: readonly OrchestrationCatalogTarget[] = catalog,
  serviceVersion = 'v3',
) {
  return resolveCallerMappings(registry([caller(path, serviceVersion)], aliases), targets)[0]
}

describe('resolveCallerMappings', () => {
  it('AT2 preserves order, original endpoints and alias provenance across each resolution', () => {
    const paths = [
      route + job.name,
      route + job.omwObjectName,
      route + 'My%20Orch',
      proxy,
      route + 'MISSING_ORCH',
    ]
    const callers = paths.map((path, i) => caller(path, 'v3', String(i)))
    const mapping = alias(proxy, job.name)
    const results = resolveCallerMappings(registry(callers, [mapping]), catalog)
    expect(results).toStrictEqual([
      {
        kind: 'exact',
        caller: callers[0],
        endpoint: paths[0],
        orchestrationToken: job.name,
        matchedOn: 'name',
        target: job,
      },
      {
        kind: 'exact',
        caller: callers[1],
        endpoint: paths[1],
        orchestrationToken: job.omwObjectName,
        matchedOn: 'omwObjectName',
        target: job,
      },
      {
        kind: 'exact',
        caller: callers[2],
        endpoint: paths[2],
        orchestrationToken: other.name,
        matchedOn: 'name',
        target: other,
      },
      { kind: 'alias', caller: callers[3], endpoint: proxy, alias: mapping, target: job },
      { kind: 'unresolved', caller: callers[4], endpoint: paths[4], reason: 'not-in-catalog' },
    ])
    expectFrozen(results)
  })

  it('detaches the caller, alias, target and candidate list without freezing the inputs', () => {
    const entry = caller(proxy)
    const first = { ...job, serviceVersions: ['v3'] }
    const mapping = { ...alias(proxy, job.name), provenance: { ...provenance } }
    const raw = registry([entry], [mapping])
    const [single] = resolveCallerMappings(raw, [first])
    const [ambiguous] = resolveCallerMappings(raw, [first, { ...other, name: job.name }])
    expectFrozen(single)
    expectFrozen(ambiguous)
    first.serviceVersions.pop()
    mapping.provenance.line++
    entry.contractIds.pop()
    expect(single).toMatchObject({
      kind: 'alias',
      target: { serviceVersions: ['v3'] },
      alias: { provenance },
      caller: caller(proxy),
    })
    expect(ambiguous).toMatchObject({
      candidates: [
        { ...job, serviceVersions: ['v3'] },
        { ...other, name: job.name },
      ],
    })
  })

  it('decodes once, respects case, and skips aliases when an exact match exists', () => {
    const path = '/jderest/orchestrator/My%2520Orch'
    const target = { ...job, name: 'My%20Orch' }
    expect(resolve(path, [alias(path, other.name)], [target, other])).toMatchObject({
      kind: 'exact',
      orchestrationToken: target.name,
      target,
    })
    expect(resolve(route + job.name.toLowerCase())).toMatchObject({
      kind: 'unresolved',
      reason: 'not-in-catalog',
    })
    expect(resolve(route + 'My+Orch')).toMatchObject({
      kind: 'unresolved',
      reason: 'not-in-catalog',
    })
  })

  it('AT3 keeps exact collisions ambiguous before checking aliases or versions', () => {
    const sameName = { ...other, name: job.name, serviceVersions: ['v2'] }
    const cross = { ...other, omwObjectName: job.name }
    expect(
      resolve(route + job.name, [alias(job.name, other.name)], [job, sameName, cross]),
    ).toMatchObject({
      kind: 'ambiguous',
      tier: 'exact',
      key: job.name,
      candidates: [job, sameName, cross],
    })
    const both = { ...job, name: job.omwObjectName }
    expect(resolve(route + both.name, [], [both])).toMatchObject({ kind: 'exact', target: both })
  })

  it('AT3 unions all path and token alias hits, including catalog collisions', () => {
    const path = route + 'Old%20Job'
    expect(
      resolve(proxy, [alias(proxy, job.name), alias(proxy, other.omwObjectName)]),
    ).toMatchObject({
      kind: 'ambiguous',
      tier: 'alias',
      key: proxy,
      candidates: catalog,
    })
    expect(
      resolve(path, [alias('Old Job', other.name), alias(path, job.name), alias(path, 'missing')]),
    ).toMatchObject({
      kind: 'ambiguous',
      tier: 'alias',
      candidates: catalog,
    })
    const sameName = { ...other, name: job.name }
    expect(resolve(path, [alias('Old Job', job.name)], [job, sameName])).toMatchObject({
      kind: 'ambiguous',
      tier: 'alias',
      key: 'Old Job',
      candidates: [job, sameName],
    })
  })

  it('AT3 refuses partial alias conflicts in either order or across keys', () => {
    const path = route + 'Old%20Job'
    for (const keys of [
      [proxy, proxy],
      [path, 'Old Job'],
      ['Old Job', path],
    ]) {
      const missing = alias(keys[0]!, 'missing')
      const present = alias(keys[1]!, job.name)
      for (const entries of [
        [present, missing],
        [missing, present],
      ]) {
        expect(resolve(keys[0] === proxy ? proxy : path, entries)).toMatchObject({
          kind: 'unresolved',
          reason: 'alias-conflict',
        })
      }
    }
  })

  it('accepts converging aliases, retains the path evidence and never chains to infer a target', () => {
    const path = route + 'Old%20Job'
    const direct = alias(path, job.omwObjectName)
    const token = alias('Old Job', job.name)
    expect(resolve(path, [token, direct])).toMatchObject({
      kind: 'alias',
      target: job,
      alias: direct,
    })
    expect(resolve(path, [token])).toMatchObject({ kind: 'alias', target: job, alias: token })
    expect(resolve(proxy, [alias(proxy, 'missing'), alias('missing', job.name)])).toMatchObject({
      kind: 'unresolved',
      reason: 'not-in-catalog',
    })
  })

  it('AT4 never infers an orchestration from another route or an unanchored suffix', () => {
    for (const path of [
      '/jderest/v2/dataservice/table/F4101',
      '/prefix' + route + job.name,
      '/jderest/v4/orchestrator/' + job.name,
      route + job.name + '/extra',
    ]) {
      expect(resolve(path, [alias('F4101', job.name)])).toMatchObject({
        kind: 'unresolved',
        reason: 'unsupported-route',
      })
      expect(resolve(path, [alias(path, job.name)])).toMatchObject({ kind: 'alias', target: job })
    }
  })

  it('AT4 rejects contradictory route or catalog versions at both tiers without falling through', () => {
    const v2 = '/jderest/v2/orchestrator/'
    const v3Only = [{ ...job, serviceVersions: ['v3'] }, other]
    const mismatch = { kind: 'unresolved', reason: 'service-version-mismatch' }
    for (const token of [job.name, 'Renamed']) {
      const aliases = [alias('Renamed', job.name), alias(job.name, other.name)]
      expect(resolve(v2 + token, aliases)).toMatchObject(mismatch)
      expect(resolve(route + token, aliases, catalog, 'v2')).toMatchObject(mismatch)
      expect(resolve(v2 + token, aliases, v3Only, 'v2')).toMatchObject(mismatch)
      expect(resolve(v2 + token, aliases, catalog, 'v2')).toMatchObject({ target: job })
    }
    expect(
      resolve(proxy, [alias(proxy, job.name)], [{ ...job, serviceVersions: [] }]),
    ).toMatchObject(mismatch)
  })

  it.each(['%FF', '%20%20', '%C0%AF', '%2f', 'a%zz', 'a\u202e', 'a?b', 'a/./b', '../b'])(
    'rejects malformed input before consulting aliases for %j',
    (token) => {
      const path = route + token
      expect(resolve(path, [alias(path, job.name)])).toMatchObject({
        kind: 'unresolved',
        reason: 'malformed-endpoint',
        endpoint: path,
      })
    },
  )
})
