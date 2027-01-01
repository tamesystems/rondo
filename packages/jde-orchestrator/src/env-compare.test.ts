import { describe, expect, it } from 'vite-plus/test'

import {
  compareEnvironmentClosure,
  compareUdoSnapshotPair,
  computeSourceFingerprint,
  type EnvCompareSource,
  type UdoDependencyRef,
  type UdoSnapshotRecord,
} from './index.ts'
import { createStudioReadClient } from './studio.ts'

function createMemoryEnvSource(
  environment: string,
  records: Readonly<Record<string, UdoSnapshotRecord>>,
  deps: Readonly<Record<string, readonly UdoDependencyRef[]>> = {},
): EnvCompareSource {
  return {
    environment,
    async getSingleUdo(udoType, omwObjectName) {
      const found = records[omwObjectName]
      if (!found) {
        throw Object.assign(new Error(`${omwObjectName} missing in ${environment}`), {
          code: 'UDO_NOT_FOUND',
          udoType,
          omwObjectName,
        })
      }
      return found
    },
    async getDependencies(_udoType, omwObjectName) {
      return deps[omwObjectName] ?? []
    },
    async getDependenciesWithCoverage(udoType, omwObjectName) {
      const items = await this.getDependencies(udoType, omwObjectName)
      const reverseOnly = items.length > 0 && items.every((item) => item.direction === 'usedBy')
      return {
        items,
        coverage: {
          scope: `${udoType}/${omwObjectName}`,
          status: items.length > 0 ? 'ok' : 'empty',
          provenance: 'live',
          skippedCount: 0,
          diagnostic: '',
          direction: reverseOnly ? 'reverse' : 'forward',
        },
      }
    },
  }
}

describe('env-compare multi-environment closure diff and OMW promotion manifest', () => {
  it('flags hardcoded DV host references and unshared prod UDOs as promotion hazards', () => {
    const src: UdoSnapshotRecord = {
      omwObjectName: 'CONN_100',
      name: 'CONN_External',
      udoType: 'CONNECTIONS',
      lifecycle: 'personal',
      metaData: { endpoint: 'https://dv920.example.internal/api' },
    }
    const { entry, hazards } = compareUdoSnapshotPair(src, undefined, 'JPD920')
    expect(entry.status).toBe('missing_in_target')
    expect(hazards.some((h) => h.code === 'ENV_HARDCODED_DV_REF' && h.severity === 'error')).toBe(
      true,
    )
    expect(
      hazards.some((h) => h.code === 'ENV_UNSHARED_FOR_PROD' && h.severity === 'warning'),
    ).toBe(true)
    expect(hazards.some((h) => h.code === 'ENV_MISSING_IN_TARGET')).toBe(true)
  })

  it('compares recursive dependency closures, builds OMW promotion manifest, and captures rollback snapshots', async () => {
    const sourceClient = createMemoryEnvSource(
      'JDV920',
      {
        ORCH_1: {
          omwObjectName: 'ORCH_1',
          name: 'ORCH_OrderRelease',
          udoType: 'ORCH',
          lifecycle: 'shared',
          metaData: {
            name: 'ORCH_OrderRelease',
            description: 'Release held order (v2)',
            orchestrationSteps: [{ id: 's1', name: 'Release', type: 'FormRequest' }],
          },
        },
        SREQ_1: {
          omwObjectName: 'SREQ_1',
          name: 'SREQ_ReleaseForm',
          udoType: 'SREQ',
          lifecycle: 'shared',
          metaData: { name: 'SREQ_ReleaseForm', application: 'P43070', formName: 'W43070A' },
        },
        LEX_1: {
          omwObjectName: 'LEX_1',
          name: 'LEX_ComputeLimit',
          udoType: 'LEX',
          lifecycle: 'shared',
          metaData: { name: 'LEX_ComputeLimit', statements: [] },
        },
      },
      {
        ORCH_1: [
          { direction: 'uses', omwObjectName: 'SREQ_1', name: 'SREQ_ReleaseForm', udoType: 'SREQ' },
          { direction: 'uses', omwObjectName: 'LEX_1', name: 'LEX_ComputeLimit', udoType: 'LEX' },
        ],
        SREQ_1: [
          // Cycle back to root must not loop infinitely
          {
            direction: 'uses',
            omwObjectName: 'ORCH_1',
            name: 'ORCH_OrderRelease',
            udoType: 'ORCH',
          },
        ],
      },
    )

    const targetClient = createMemoryEnvSource('JPY920', {
      ORCH_1: {
        omwObjectName: 'ORCH_1',
        name: 'ORCH_OrderRelease',
        udoType: 'ORCH',
        lifecycle: 'shared',
        metaData: {
          name: 'ORCH_OrderRelease',
          description: 'Release held order (v1)',
          orchestrationSteps: [{ id: 's1', name: 'Release', type: 'FormRequest' }],
        },
      },
      SREQ_1: {
        omwObjectName: 'SREQ_1',
        name: 'SREQ_ReleaseForm',
        udoType: 'SREQ',
        lifecycle: 'shared',
        metaData: { name: 'SREQ_ReleaseForm', application: 'P43070', formName: 'W43070A' },
      },
    })

    const report = await compareEnvironmentClosure({
      sourceClient,
      targetClient,
      rootUdoType: 'ORCH',
      rootOmwObjectName: 'ORCH_1',
      generatedAt: '2026-12-13T00:00:00.000Z',
    })

    expect(report.readyToPromote).toBe(true)
    expect(report.sourceEnv).toBe('JDV920')
    expect(report.targetEnv).toBe('JPY920')
    expect(report.entries.map((e) => [e.omwObjectName, e.status])).toEqual([
      ['ORCH_1', 'modified'],
      ['SREQ_1', 'identical'],
      ['LEX_1', 'missing_in_target'],
    ])
    expect(report.manifest.generatedAt).toBe('2026-12-13T00:00:00.000Z')
    expect(report.manifest.objectsToPromote.map((o) => [o.omwObjectName, o.action])).toEqual([
      ['ORCH_1', 'update'],
      ['SREQ_1', 'skip'],
      ['LEX_1', 'create'],
    ])
    expect(Object.keys(report.manifest.rollbackSnapshots).sort()).toEqual([
      'ORCH:ORCH_1',
      'SREQ:SREQ_1',
    ])
    expect(report.manifest.rollbackSnapshots['ORCH:ORCH_1']?.['description']).toBe(
      'Release held order (v1)',
    )
  })

  it('blocks readyToPromote when any closure node contains a hardcoded DV reference', async () => {
    const sourceClient = createMemoryEnvSource('JDV920', {
      ORCH_BAD: {
        omwObjectName: 'ORCH_BAD',
        name: 'ORCH_BadHost',
        udoType: 'ORCH',
        lifecycle: 'shared',
        metaData: { notes: 'Call http://localhost:9281/jderest' },
      },
    })
    const targetClient = createMemoryEnvSource('JPD920', {})

    const report = await compareEnvironmentClosure({
      sourceClient,
      targetClient,
      rootUdoType: 'ORCH',
      rootOmwObjectName: 'ORCH_BAD',
    })
    expect(report.readyToPromote).toBe(false)
    expect(report.hazards.some((h) => h.code === 'ENV_HARDCODED_DV_REF')).toBe(true)
  })
})

function snapshot(id: string, udoType = 'ORCH'): UdoSnapshotRecord {
  return { omwObjectName: id, name: `Object ${id}`, udoType, lifecycle: 'shared', metaData: {} }
}

function uses(id: string, udoType = 'ORCH'): UdoDependencyRef {
  return { direction: 'uses', omwObjectName: id, name: id, udoType }
}

const root = { rootUdoType: 'ORCH', rootOmwObjectName: 'A' } as const
const env = createMemoryEnvSource('JDV920', { A: snapshot('A') })
const targetClient = createMemoryEnvSource('JPY920', { A: snapshot('A') })

async function timeout(): Promise<never> {
  throw new Error('Request timed out')
}

describe('promotion evidence', () => {
  it('withholds actions and distinguishes denied target reads from timed out source dependencies', async () => {
    const report = await compareEnvironmentClosure({
      ...root,
      sourceClient: { ...env, getDependencies: timeout },
      targetClient: {
        ...targetClient,
        async getSingleUdo() {
          throw new Error('Private diagnostic', {
            cause: { response: { status: '403 Forbidden' } },
          })
        },
      },
    })
    expect(report.entries).toMatchObject([
      { status: 'unverified', fieldDiffs: [], name: 'Object A' },
    ])
    expect(report.readyToPromote).toBe(false)
    expect(report.manifest).toMatchObject({
      status: 'withheld',
      objectsToPromote: [],
      rollbackSnapshots: {},
    })
    expect(report.hazards.map((h) => h.code)).toEqual([
      'ENV_DEPENDENCIES_TIMEOUT',
      'ENV_READ_DENIED',
    ])
    expect(report.unresolved).toMatchObject([
      {
        environment: 'JDV920',
        omwObjectName: 'A',
        udoType: 'ORCH',
        cause: 'timeout',
        code: 'ENV_DEPENDENCIES_TIMEOUT',
      },
      {
        environment: 'JPY920',
        omwObjectName: 'A',
        udoType: 'ORCH',
        cause: 'denied',
        code: 'ENV_READ_DENIED',
      },
    ])
    expect(JSON.stringify(report)).not.toContain('Private diagnostic')
  })

  it('distinguishes coverage failures, dropped references and object identity mismatches', async () => {
    for (const [status, skippedCount, kind, cause] of [
      ['denied', 0, 'DENIED', 'denied'],
      ['timeout', 0, 'TIMEOUT', 'timeout'],
      ['unreachable', 0, 'FAILED', 'read_failed'],
      ['ok', 1, 'INCOMPLETE', 'incomplete_closure'],
      ['empty', 1, 'INCOMPLETE', 'incomplete_closure'],
    ] as const) {
      const report = await compareEnvironmentClosure({
        ...root,
        sourceClient: env,
        targetClient: {
          ...targetClient,
          async getDependenciesWithCoverage() {
            return {
              items: [],
              coverage: {
                scope: 'A',
                status,
                skippedCount,
                direction: 'forward',
                provenance: 'live',
                diagnostic: '',
              },
            }
          },
          async getSingleUdo() {
            return snapshot('B')
          },
        },
      })
      expect(report.truncated).toBe(true)
      expect(report.manifest.status).toBe('withheld')
      expect(report.unresolved).toMatchObject([
        { code: 'ENV_DEPENDENCIES_' + kind, cause },
        { code: 'ENV_IDENTITY_MISMATCH', cause: 'identity_mismatch', omwObjectName: 'A' },
      ])
    }
  })

  it('requires a plain uncontradicted absence error and never reads its stack', async () => {
    class AccessDeniedError extends Error {}
    class Forbidden extends Error {
      get status() {
        return 403
      }
    }
    const missing = { code: 'UDO_NOT_FOUND', udoType: 'ORCH', omwObjectName: 'A' }
    const compare = (error: Error) =>
      compareEnvironmentClosure({
        ...root,
        sourceClient: env,
        targetClient: {
          ...targetClient,
          async getSingleUdo() {
            throw Object.assign(error, missing)
          },
        },
      })
    for (const error of [
      new AccessDeniedError(),
      new Forbidden(),
      new Error('Access denied'),
      new Error('Gateway timeout'),
      ...[
        'cause',
        'response',
        'error',
        'errors',
        'originalError',
        'details',
        'statusCode',
        'status',
      ].map((key) =>
        Object.assign(new Error('Not found'), { [key]: key === 'details' ? new Map() : 500 }),
      ),
      Object.defineProperty(new Error(), 'response', { value: { status: 403 } }),
      Object.assign(new Error(), { [Symbol('extra')]: 'error' }),
    ]) {
      const report = await compare(error)
      expect(report.entries[0]?.status).toBe('unverified')
      expect(report.readyToPromote).toBe(false)
      expect(report.manifest.objectsToPromote).toEqual([])
    }
    for (const stack of ['fn@x.ts:403:11', '\n'.repeat(40000)]) {
      const report = await compare(
        Object.assign(new Error('Missing'), { stack, statusCode: '404' }),
      )
      expect(report.entries[0]?.status).toBe('missing_in_target')
      expect(report.manifest.status).toBe('ready')
    }
  })

  it('classifies nested, cyclic and accessor failures within depth and node bounds', async () => {
    class Denied extends Error {
      get statusCode() {
        return '401 Unauthorized'
      }
    }
    const cycle = new Error('Request timed out')
    cycle.cause = [cycle, { inner: new Denied() }]
    const compare = async (error: unknown) =>
      (
        await compareEnvironmentClosure({
          ...root,
          sourceClient: env,
          targetClient: {
            ...targetClient,
            async getSingleUdo() {
              throw error
            },
          },
        })
      ).hazards[0]?.code
    for (const error of [
      cycle,
      { errorCode: 'ACCESS_DENIED' },
      { accessDenied: true },
      'insufficient privileges',
      'not authorized',
      'EPERM',
      'EACCES',
      403,
    ]) {
      expect(await compare(error)).toBe('ENV_READ_DENIED')
    }
    for (const code of [
      'ETIMEDOUT',
      'ENV_READ_TIMEOUT',
      'UND_ERR_CONNECT_TIMEOUT',
      'UND_ERR_HEADERS_TIMEOUT',
      'ECONNABORTED',
      'ESOCKETTIMEDOUT',
      'ABORT_ERR',
      '408 Request',
      504,
    ]) {
      expect(await compare({ response: { errors: [{ code }] } })).toBe('ENV_READ_TIMEOUT')
    }
    let deep: unknown = 'Forbidden'
    for (let i = 0; i < 8; i++) {
      deep = { cause: deep }
    }
    expect(await compare(deep)).toBe('ENV_READ_DENIED')
    expect(await compare({ cause: deep })).toBe('ENV_READ_FAILED')
    expect(await compare([...Array.from({ length: 512 }, () => null), 403])).toBe('ENV_READ_FAILED')
    expect(await compare({ stack: 'fn@x.ts:403:11' })).toBe('ENV_READ_FAILED')
    expect(
      await compare({
        get stack() {
          throw new Error('Forbidden')
        },
      }),
    ).toBe('ENV_READ_FAILED')
  })

  it('refuses to infer a complete closure from malformed or unbound steps and tasks', async () => {
    for (const [rootUdoType, metaData] of [
      ['ORCH', { orchestrationSteps: [null] }],
      ['ORCH', { orchestrationSteps: ['x'] }],
      ['ORCH', { orchestrationSteps: [], steps: [{ type: 'FormRequest' }] }],
      ['ORCH', { steps: [{ type: 'FormRequest' }] }],
      ['ORCH', { steps: [{ type: 'Rule', udoName: 'B', trueActions: [null] }] }],
      ['WORKFLOW', { workflowTasks: [null] }],
      ['WORKFLOW', { tasks: [{}] }],
      ['WORKFLOW', { workflowTasks: [{ orchestrationName: '  ' }] }],
    ] as const) {
      const client = createMemoryEnvSource(
        'JDV920',
        { A: { ...snapshot('A', rootUdoType), metaData } },
        { A: [{ ...uses('Z'), direction: 'usedBy' }] },
      )
      const report = await compareEnvironmentClosure({
        ...root,
        rootUdoType,
        sourceClient: client,
        targetClient: client,
      })
      expect(report.readyToPromote).toBe(false)
      expect(report.hazards.map((h) => h.code)).toEqual(['ENV_REVERSE_ONLY'])
      expect(report.unresolved).toMatchObject([{ cause: 'incomplete_closure', omwObjectName: 'A' }])
    }
  })

  it('blocks a root timeout even with no dependencies', async () => {
    const report = await compareEnvironmentClosure({
      ...root,
      sourceClient: { ...env, getSingleUdo: timeout },
      targetClient,
    })
    expect(report.readyToPromote).toBe(false)
    expect(report.hazards).toContainEqual({
      severity: 'error',
      code: 'ENV_READ_TIMEOUT',
      udoName: 'A',
      message: 'Could not read ORCH:A in JDV920. Check access and try again.',
    })
    expect(report.manifest.objectsToPromote).toEqual([])
  })

  it('keeps the requested root when only a child can be read', async () => {
    const sourceClient = createMemoryEnvSource('JDV920', { B: snapshot('B') }, { A: [uses('B')] })
    const report = await compareEnvironmentClosure({
      ...root,
      sourceClient: {
        ...sourceClient,
        async getSingleUdo(type, id) {
          return id === 'A' ? timeout() : sourceClient.getSingleUdo(type, id)
        },
      },
      targetClient,
    })
    expect(report.manifest.rootName).toBe('A')
    expect(report.entries.map((e) => e.name)).toEqual(['Object B'])
    expect(report.readyToPromote).toBe(false)
  })

  it('blocks a confirmed missing source dependency', async () => {
    const sourceClient = createMemoryEnvSource('JDV920', { A: snapshot('A') }, { A: [uses('B')] })
    const report = await compareEnvironmentClosure({ ...root, sourceClient, targetClient })
    expect(report.readyToPromote).toBe(false)
    expect(report.hazards).toContainEqual({
      severity: 'error',
      code: 'ENV_MISSING_IN_SOURCE',
      udoName: 'B',
      message: 'ORCH:B is missing in JDV920. Check the source dependencies.',
    })
  })

  it.each([
    ['Request timed out', 'ENV_READ_TIMEOUT'],
    ['A missing in JPY920', 'ENV_READ_FAILED'],
    ['Permission denied', 'ENV_READ_DENIED'],
  ])('never plans a create on target failure (%s)', async (message, code) => {
    const report = await compareEnvironmentClosure({
      ...root,
      sourceClient: env,
      targetClient: {
        ...targetClient,
        async getSingleUdo() {
          throw new Error(message)
        },
      },
    })
    expect(report.readyToPromote).toBe(false)
    expect(report.hazards.map((h) => h.code)).toEqual([code])
    expect(report.manifest.objectsToPromote).toEqual([])
  })

  it('requires absence evidence for the requested type and ID', async () => {
    for (const other of [snapshot('B'), snapshot('A', 'SREQ')]) {
      const report = await compareEnvironmentClosure({
        ...root,
        sourceClient: env,
        targetClient: {
          ...targetClient,
          async getSingleUdo() {
            throw Object.assign(new Error('Missing'), { code: 'UDO_NOT_FOUND', ...other })
          },
        },
      })
      expect(report.readyToPromote).toBe(false)
      expect(report.hazards.map((h) => h.code)).toEqual(['ENV_READ_FAILED'])
      expect(report.manifest.objectsToPromote).toEqual([])
    }
  })

  it('blocks a failed dependency lookup', async () => {
    const report = await compareEnvironmentClosure({
      ...root,
      sourceClient: { ...env, getDependencies: timeout },
      targetClient,
    })
    expect(report.readyToPromote).toBe(false)
    expect(report.hazards).toContainEqual({
      severity: 'error',
      code: 'ENV_DEPENDENCIES_TIMEOUT',
      udoName: 'A',
      message: 'Could not read dependencies for ORCH:A in JDV920. Check access and try again.',
    })
  })

  it('checks boundary dependencies before declaring the closure complete', async () => {
    const records = Object.fromEntries(Array.from('ABCDEF', (id) => [id, snapshot(id)]))
    const sourceClient = createMemoryEnvSource(
      'JDV920',
      {
        ...records,
        F: { ...snapshot('F'), metaData: { endpoint: 'http://dv920' } },
      },
      { A: [uses('B')], B: [uses('C')], C: [uses('D')], D: [uses('E')], E: [uses('F')] },
    )
    const report = await compareEnvironmentClosure({ ...root, sourceClient, targetClient })
    expect(report.readyToPromote).toBe(false)
    expect(report.hazards).toContainEqual({
      severity: 'error',
      code: 'ENV_CLOSURE_LIMIT',
      udoName: 'E',
      message:
        'The comparison reached its depth limit at ORCH:E. Check the remaining dependencies before promotion.',
    })
    expect(report.entries.map((e) => e.omwObjectName)).toEqual(Array.from('ABCDE'))
    const deeper = await compareEnvironmentClosure({
      ...root,
      sourceClient,
      targetClient,
      maxDepth: 5,
    })
    expect(deeper.hazards.filter((h) => h.severity === 'error').map((h) => h.code)).toEqual([
      'ENV_HARDCODED_DV_REF',
    ])
  })

  it('accepts a verified leaf or cycle at the depth boundary', async () => {
    for (const edges of [[], [uses('A')]]) {
      const sourceClient = createMemoryEnvSource('JDV920', { A: snapshot('A') }, { A: edges })
      const report = await compareEnvironmentClosure({
        ...root,
        sourceClient,
        targetClient,
        maxDepth: 0,
      })
      expect(report.readyToPromote).toBe(true)
      expect(report.entries).toHaveLength(1)
    }
  })

  it.each([NaN, Infinity, -1, 1.5])('rejects invalid depth %s', async (maxDepth) => {
    await expect(
      compareEnvironmentClosure({ ...root, sourceClient: env, targetClient, maxDepth }),
    ).rejects.toThrow('Comparison depth must be a non-negative safe integer.')
  })

  it('bounds both distinct nodes and repeated dependency work', async () => {
    for (const repeated of [false, true]) {
      const edges = Array.from({ length: 4097 }, (_, i) => uses(repeated ? 'A' : String(i)))
      const sourceClient = {
        ...env,
        async getDependencies(_type: string, id: string) {
          return id === 'A' ? edges : []
        },
        async getSingleUdo(_type: string, id: string) {
          return snapshot(id)
        },
      }
      const report = await compareEnvironmentClosure({
        ...root,
        sourceClient,
        targetClient: sourceClient,
      })
      expect(report.readyToPromote).toBe(false)
      expect(report.hazards.map((h) => h.code)).toEqual(['ENV_CLOSURE_LIMIT'])
      expect(report.hazards[0]?.message).toBe(
        repeated
          ? 'The comparison reached its dependency limit at ORCH:A. Check the remaining dependencies before promotion.'
          : 'The comparison reached its object limit at ORCH:A. Check the remaining dependencies before promotion.',
      )
      expect(report.entries).toHaveLength(repeated ? 1 : 256)
    }
  })

  it('blocks reverse-only coverage without traversing callers as dependencies', async () => {
    const sourceClient = createMemoryEnvSource(
      'JDV920',
      {
        A: {
          ...snapshot('A'),
          metaData: { orchestrationSteps: [{ type: 'SREQ', omwObjectName: 'B' }] },
        },
      },
      { A: [{ ...uses('Caller'), direction: 'usedBy' }] },
    )
    const report = await compareEnvironmentClosure({ ...root, sourceClient, targetClient })
    expect(report.readyToPromote).toBe(false)
    expect(report.hazards).toContainEqual({
      severity: 'error',
      code: 'ENV_REVERSE_ONLY',
      udoName: 'A',
      message:
        'JDV920 returned only callers for ORCH:A. Check which objects it uses before promotion.',
    })
    expect(report.entries.map((e) => e.omwObjectName)).toEqual(['A'])
  })

  it('retains both rollback snapshots when different families share an ID', async () => {
    const client: EnvCompareSource = {
      ...env,
      async getDependencies(type) {
        return type === 'ORCH' ? [uses('A', 'SREQ')] : []
      },
      async getSingleUdo(type, id) {
        return { ...snapshot(id, type), metaData: { type } }
      },
    }
    const report = await compareEnvironmentClosure({
      ...root,
      sourceClient: client,
      targetClient: client,
    })
    expect(report.manifest.rollbackSnapshots).toEqual({
      'ORCH:A': { type: 'ORCH' },
      'SREQ:A': { type: 'SREQ' },
    })
  })

  it.each(['sourceClient', 'targetClient'])('blocks wrong IDs and types from %s', async (side) => {
    for (const wrong of [snapshot('B'), snapshot('A', 'SREQ')]) {
      const report = await compareEnvironmentClosure({
        ...root,
        sourceClient: env,
        targetClient,
        [side]: createMemoryEnvSource('BAD', { A: wrong }),
      })
      expect(report.readyToPromote).toBe(false)
      expect(report.hazards).toContainEqual({
        severity: 'error',
        code: 'ENV_IDENTITY_MISMATCH',
        udoName: 'A',
        message: 'BAD returned a different object for ORCH:A. Check the object type and ID.',
      })
      expect(report.manifest.objectsToPromote).toEqual([])
      expect(report.manifest.rollbackSnapshots).toEqual({})
    }
  })

  it('rejects a mismatched standalone pair', () => {
    expect(() => compareUdoSnapshotPair(snapshot('A'), snapshot('B'), 'JPY920')).toThrow(
      'The object type and ID must match for comparison.',
    )
  })

  it.each(['name', 'category', 'productCode', 'description', 'udoSubtype'])(
    'plans an update for envelope-only changes to %s',
    async (field) => {
      const sourceClient = createMemoryEnvSource('JDV920', {
        A: { ...snapshot('A'), [field]: 'Changed' },
      })
      const report = await compareEnvironmentClosure({ ...root, sourceClient, targetClient })
      expect(report.entries[0]?.status).toBe('modified')
      expect(report.entries[0]?.fieldDiffs).toEqual([
        {
          kind: 'changed',
          path: `envelope.${field}`,
          summary: `UDO ${field} changed`,
          before: field === 'name' ? 'Object A' : undefined,
          after: 'Changed',
        },
      ])
      expect(report.manifest.objectsToPromote[0]?.action).toBe('update')
    },
  )

  it('ignores lifecycle alone and detaches nested rollback data for both diff outcomes', async () => {
    for (const modified of [false, true]) {
      const old = { steps: [{ nested: { value: 1 } }] }
      const current = modified ? { steps: [] } : old
      const report = await compareEnvironmentClosure({
        ...root,
        sourceClient: createMemoryEnvSource('JDV920', {
          A: { ...snapshot('A'), metaData: current },
        }),
        targetClient: createMemoryEnvSource('JPY920', {
          A: { ...snapshot('A'), lifecycle: 'personal', metaData: old },
        }),
      })
      expect(report.entries[0]?.status).toBe(modified ? 'modified' : 'identical')
      old.steps[0]!.nested.value = 2
      current.steps.length = 0
      const expected = { steps: [{ nested: { value: 1 } }] }
      expect(report.entries[0]?.targetRollbackSnapshot).toEqual(expected)
      expect(report.manifest.rollbackSnapshots['ORCH:A']).toEqual(expected)
    }
  })
})

describe('bidirectional promotion coverage', () => {
  it('reports detached target-only dependencies and still blocks broken source references', async () => {
    const id = 'SREQ_TARGET_ONLY'
    const child = { ...snapshot(id, 'SREQ'), metaData: { pageSize: 42 } }
    const target = createMemoryEnvSource(
      'JPY920',
      { A: snapshot('A'), B: snapshot('B'), [id]: child },
      { A: [uses('B')], B: [uses(id, 'SREQ')], [id]: [uses('A')] },
    )
    const report = await compareEnvironmentClosure({
      ...root,
      sourceClient: env,
      targetClient: target,
    })
    expect(report.entries.map((e) => e.omwObjectName)).toEqual(['A', 'B', id])
    child.metaData.pageSize = 7
    expect(report.entries[2]).toMatchObject({
      status: 'missing_in_source',
      targetFingerprint: expect.any(String),
      targetLifecycle: 'shared',
      targetRollbackSnapshot: { pageSize: 42 },
      fieldDiffs: [{ kind: 'removed', path: id, summary: 'UDO exists only in JPY920' }],
    })
    expect(report.manifest.rollbackSnapshots['SREQ:' + id]).toEqual({ pageSize: 42 })
    expect(report.manifest.objectsToPromote[2]?.action).toBe('skip')
    expect(report.readyToPromote).toBe(true)
    const broken = await compareEnvironmentClosure({
      ...root,
      sourceClient: createMemoryEnvSource(
        'JDV920',
        { A: snapshot('A') },
        { A: [uses(id, 'SREQ')] },
      ),
      targetClient: target,
    })
    expect(broken.hazards.map((h) => h.code)).toEqual(['ENV_MISSING_IN_SOURCE'])
    expect(broken.readyToPromote).toBe(false)
  })

  it('blocks a dangling target reference absent in both environments', async () => {
    const report = await compareEnvironmentClosure({
      ...root,
      sourceClient: env,
      targetClient: createMemoryEnvSource('JPY920', { A: snapshot('A') }, { A: [uses('B')] }),
    })
    expect(report.readyToPromote).toBe(false)
    expect(report.hazards).toContainEqual({
      severity: 'error',
      code: 'ENV_MISSING_IN_TARGET',
      udoName: 'B',
      message: 'ORCH:B is missing in JPY920. Check the target dependencies.',
    })
    expect(report.entries.map((e) => e.omwObjectName)).toEqual(['A'])
  })

  it('identifies the environment and object for every traversal bound', async () => {
    for (const side of ['targetClient', 'sourceClient']) {
      for (const limit of ['depth', 'object', 'dependency']) {
        const edges = Array.from({ length: limit === 'depth' ? 1 : 4097 }, (_, i) =>
          uses(limit === 'dependency' ? 'A' : String(i)),
        )
        const client = {
          ...env,
          environment: 'BOUNDED',
          async getDependencies() {
            return edges
          },
          async getSingleUdo(_type: string, id: string) {
            return snapshot(id)
          },
        }
        const report = await compareEnvironmentClosure({
          ...root,
          sourceClient: env,
          targetClient,
          [side]: client,
          maxDepth: limit === 'depth' ? 0 : 1,
        })
        expect(report.truncated).toBe(true)
        expect(report.truncationNotices).toEqual([
          expect.stringMatching(new RegExp('BOUNDED.*' + limit + ' limit at ORCH:A')),
        ])
        expect(report.readyToPromote).toBe(false)
        expect(report.entries).toHaveLength(limit === 'object' ? 256 : 1)
      }
    }
  })

  it('derives forward dependencies from live fetched UDO definitions when /udo/dependencies is reverse-only and still catches missing targets', async () => {
    const topMeta = {
      name: 'ORCH_TopLevel',
      orchestrationSteps: [{ type: 'FormRequest', omwObjectName: 'SREQ_MISSING_IN_PY' }],
    }
    const makeLive = (environment: string, includeForm: boolean) =>
      createStudioReadClient({
        session: {
          endpoint: 'https://ais.example.test',
          token: 'tok',
          username: 'JDE',
          environment,
          role: '*ALL',
        },
        fetch: async (url) => {
          const path = String(url)
          if (path.includes('/udo/dependencies/')) {
            // Live 9.2.26.2 returns bare [] when a top-level orchestration has zero callers.
            return new Response('[]', { status: 200 })
          }
          if (path.endsWith('/ORCH/ORCH_TOP')) {
            return Response.json({
              omwObjectName: 'ORCH_TOP',
              name: 'ORCH_TopLevel',
              udoType: 'ORCH',
              group: 'Shared',
              metaData: JSON.stringify(topMeta),
            })
          }
          if (includeForm && path.endsWith('/SREQ/SREQ_MISSING_IN_PY')) {
            return Response.json({
              omwObjectName: 'SREQ_MISSING_IN_PY',
              name: 'SREQ_Missing',
              udoType: 'SREQ',
              subType: 'FORM_REQUEST',
              group: 'Shared',
              metaData: JSON.stringify({ name: 'SREQ_Missing' }),
            })
          }
          return new Response(JSON.stringify({ message: 'Not found' }), { status: 404 })
        },
      })
    const missingReport = await compareEnvironmentClosure({
      sourceClient: makeLive('JDV920', true),
      targetClient: makeLive('JPY920', false),
      rootUdoType: 'ORCH',
      rootOmwObjectName: 'ORCH_TOP',
    })
    expect(missingReport.entries).toContainEqual(
      expect.objectContaining({
        omwObjectName: 'SREQ_MISSING_IN_PY',
        status: 'missing_in_target',
      }),
    )
    expect(missingReport.manifest.objectsToPromote).toContainEqual(
      expect.objectContaining({
        omwObjectName: 'SREQ_MISSING_IN_PY',
        action: 'create',
      }),
    )

    // When both environments have the derived FormRequest, live reverse-only `/udo/dependencies` reaches readyToPromote: true!
    const greenReport = await compareEnvironmentClosure({
      sourceClient: makeLive('JDV920', true),
      targetClient: makeLive('JPY920', true),
      rootUdoType: 'ORCH',
      rootOmwObjectName: 'ORCH_TOP',
    })
    expect(greenReport.readyToPromote).toBe(true)
    expect(greenReport.truncated).toBe(false)
    expect(greenReport.entries.map((e) => [e.udoType, e.omwObjectName, e.status])).toEqual([
      ['ORCH', 'ORCH_TOP', 'identical'],
      ['SREQ', 'SREQ_MISSING_IN_PY', 'identical'],
    ])
  })

  it('reaches readyToPromote: true on live reverse-only server across orchestration steps, connectors, notifications, and schedules', async () => {
    const records: Readonly<Record<string, Record<string, unknown>>> = {
      'ORCH/ORCH_ROOT': {
        omwObjectName: 'ORCH_ROOT',
        name: 'ORCH_Root',
        udoType: 'ORCH',
        group: 'Shared',
        metaData: JSON.stringify({
          name: 'ORCH_Root',
          orchestrationSteps: [
            {
              id: '1',
              type: 'Rule',
              omwObjectName: 'RULE_CHECK',
              trueActions: [
                {
                  id: '2',
                  type: 'ServiceRequest',
                  subType: 'CONNECTOR',
                  omwObjectName: 'SREQ_CONN',
                },
                { id: '3', type: 'Notification', omwObjectName: 'NTF_DONE' },
              ],
              falseActions: [
                {
                  id: '4',
                  type: 'ServiceRequest',
                  subType: 'DATA_REQUEST',
                  omwObjectName: 'SREQ_DATA',
                },
                { id: '5', type: 'WhiteList', omwObjectName: 'WLST_ALLOW' },
              ],
            },
          ],
        }),
      },
      'RULE/RULE_CHECK': {
        omwObjectName: 'RULE_CHECK',
        name: 'RULE_Check',
        udoType: 'RULE',
        group: 'Shared',
        metaData: JSON.stringify({ name: 'RULE_Check', matchType: 'matchAll', conditions: [] }),
      },
      'SREQ/SREQ_CONN': {
        omwObjectName: 'SREQ_CONN',
        name: 'SREQ_Conn',
        udoType: 'SREQ',
        subType: 'CONNECTOR',
        group: 'Shared',
        metaData: JSON.stringify({
          name: 'SREQ_Conn',
          serviceRequestSteps: [
            { connectorRequest: { connectionName: 'CONN_EXT', connectorType: 'rest' } },
          ],
        }),
      },
      'CONNECTIONS/CONN_EXT': {
        omwObjectName: 'CONN_EXT',
        name: 'CONN_Ext',
        udoType: 'CONNECTIONS',
        subType: 'CONNECTION',
        group: 'Shared',
        metaData: JSON.stringify({ name: 'CONN_Ext', endpoint: 'https://api.example.com' }),
      },
      'NTF/NTF_DONE': {
        omwObjectName: 'NTF_DONE',
        name: 'NTF_Done',
        udoType: 'NTF',
        group: 'Shared',
        metaData: JSON.stringify({ name: 'NTF_Done', scheduleUDOName: 'SCHD_NIGHTLY' }),
      },
      'SCHEDULE/SCHD_NIGHTLY': {
        omwObjectName: 'SCHD_NIGHTLY',
        name: 'SCHD_Nightly',
        udoType: 'SCHEDULE',
        group: 'Shared',
        metaData: JSON.stringify({ name: 'SCHD_Nightly', orchestrationName: 'ORCH_ROOT' }),
      },
      'SREQ/SREQ_DATA': {
        omwObjectName: 'SREQ_DATA',
        name: 'SREQ_Data',
        udoType: 'SREQ',
        subType: 'DATA_REQUEST',
        group: 'Shared',
        metaData: JSON.stringify({ name: 'SREQ_Data', dataRequest: { tableName: 'F0101' } }),
      },
      'WLST/WLST_ALLOW': {
        omwObjectName: 'WLST_ALLOW',
        name: 'WLST_Allow',
        udoType: 'WLST',
        group: 'Shared',
        metaData: JSON.stringify({ name: 'WLST_Allow', entries: ['ITEM1'] }),
      },
    }
    const makeLive = (environment: string) =>
      createStudioReadClient({
        session: {
          endpoint: 'https://ais.example.test',
          token: 'tok',
          username: 'JDE',
          environment,
          role: '*ALL',
        },
        fetch: async (url) => {
          const path = String(url)
          if (path.includes('/udo/dependencies/')) {
            // Live JDE Studio only returns reverse where-used callers!
            return Response.json([{ id: 'ORCH_CALLER', typeCode: 'ORCH', group: 4 }])
          }
          const match = /\/udo\/getSingle\/([^/]+)\/([^/]+)$/.exec(path)
          const rec = match ? records[`${match[1]}/${match[2]}`] : undefined
          return rec ? Response.json(rec) : new Response('Not found', { status: 404 })
        },
      })
    const report = await compareEnvironmentClosure({
      sourceClient: makeLive('JDV920'),
      targetClient: makeLive('JPY920'),
      rootUdoType: 'ORCH',
      rootOmwObjectName: 'ORCH_ROOT',
    })
    expect(report.readyToPromote).toBe(true)
    expect(report.hazards.filter((h) => h.severity === 'error')).toEqual([])
    expect(report.entries.map((e) => `${e.udoType}:${e.omwObjectName}`).sort()).toEqual([
      'CONNECTIONS:CONN_EXT',
      'NTF:NTF_DONE',
      'ORCH:ORCH_ROOT',
      'RULE:RULE_CHECK',
      'SCHEDULE:SCHD_NIGHTLY',
      'SREQ:SREQ_CONN',
      'SREQ:SREQ_DATA',
      'WLST:WLST_ALLOW',
    ])
  })

  it('still emits ENV_REVERSE_ONLY for opaque UDOs on bare-array or ambiguous { dependencies: [] } replies, accepts { uses: [], usedBy: [caller] }, and blocks clients without getDependenciesWithCoverage', async () => {
    const makeLive = (
      environment: string,
      depsBody: unknown,
      udo: { readonly udoType: string; readonly omwObjectName: string; readonly metaData: object },
    ) =>
      createStudioReadClient({
        session: {
          endpoint: 'https://ais.example.test',
          token: 'tok',
          username: 'JDE',
          environment,
          role: '*ALL',
        },
        fetch: async (url) => {
          const path = String(url)
          if (path.includes('/udo/dependencies/')) {
            return Response.json(depsBody)
          }
          if (path.endsWith(`/${udo.udoType}/${udo.omwObjectName}`)) {
            return Response.json({
              omwObjectName: udo.omwObjectName,
              name: udo.omwObjectName,
              udoType: udo.udoType,
              group: 'Shared',
              metaData: JSON.stringify(udo.metaData),
            })
          }
          return new Response(JSON.stringify({ message: 'Not found' }), { status: 404 })
        },
      })

    const opaqueWorkflow = {
      udoType: 'WORKFLOW',
      omwObjectName: 'WF_APPROVAL',
      metaData: { processName: 'K0401' },
    }
    // (a) Opaque UDO with bare-array (no typeCode) or ambiguous { dependencies: [] } still blocks with ENV_REVERSE_ONLY.
    for (const ambiguousDeps of [[{ id: 'ORCH_CALLER', name: 'Caller' }], { dependencies: [] }]) {
      const opaqueReport = await compareEnvironmentClosure({
        sourceClient: makeLive('JDV920', ambiguousDeps, opaqueWorkflow),
        targetClient: makeLive('JPY920', { uses: [], usedBy: [] }, opaqueWorkflow),
        rootUdoType: 'WORKFLOW',
        rootOmwObjectName: 'WF_APPROVAL',
      })
      expect(opaqueReport.readyToPromote).toBe(false)
      expect(opaqueReport.hazards).toContainEqual(
        expect.objectContaining({
          severity: 'error',
          code: 'ENV_REVERSE_ONLY',
          udoName: 'WF_APPROVAL',
        }),
      )
    }

    // (b) Object reply with empty forward key and non-empty callers has direction 'both' and is ready to promote.
    const leafOrch = {
      udoType: 'ORCH',
      omwObjectName: 'ORCH_LEAF',
      metaData: { name: 'ORCH_Leaf', orchestrationSteps: [] },
    }
    const leafWithCallerReport = await compareEnvironmentClosure({
      sourceClient: makeLive(
        'JDV920',
        { uses: [], usedBy: [{ id: 'ORCH_CALLER', typeCode: 'ORCH' }] },
        leafOrch,
      ),
      targetClient: makeLive(
        'JPY920',
        { uses: [], usedBy: [{ id: 'ORCH_CALLER', typeCode: 'ORCH' }] },
        leafOrch,
      ),
      rootUdoType: 'ORCH',
      rootOmwObjectName: 'ORCH_LEAF',
    })
    expect(leafWithCallerReport.readyToPromote).toBe(true)
    expect(leafWithCallerReport.hazards.filter((h) => h.severity === 'error')).toEqual([])

    // (c) Client implementing only getDependencies (without getDependenciesWithCoverage) cannot make readyToPromote true.
    const bareGetDepsClient = (environment: string): EnvCompareSource => ({
      environment,
      async getSingleUdo(_type, id) {
        return snapshot(id)
      },
      async getDependencies() {
        return []
      },
    })
    const uncoveredReport = await compareEnvironmentClosure({
      sourceClient: bareGetDepsClient('JDV920'),
      targetClient: bareGetDepsClient('JPY920'),
      rootUdoType: 'ORCH',
      rootOmwObjectName: 'A',
    })
    expect(uncoveredReport.readyToPromote).toBe(false)
    expect(uncoveredReport.truncated).toBe(true)
    expect(uncoveredReport.hazards).toContainEqual(
      expect.objectContaining({
        severity: 'error',
        code: 'ENV_DEPENDENCIES_INCOMPLETE',
        udoName: 'A',
      }),
    )
  })

  it('blocks incomplete covered reads on either side while retaining reported dependencies', async () => {
    for (const side of ['sourceClient', 'targetClient']) {
      for (const status of ['truncated', 'denied', 'malformed', 'unreachable'] as const) {
        const client: EnvCompareSource = {
          ...createMemoryEnvSource('PARTIAL', { A: snapshot('A'), B: snapshot('B') }),
          async getDependenciesWithCoverage(_type, id) {
            return {
              items: id === 'A' ? [uses('B')] : [],
              coverage: {
                status: id === 'A' ? status : 'empty',
                scope: id,
                provenance: 'live',
                skippedCount: 0,
                diagnostic: '',
                direction: 'forward',
              },
            }
          },
        }
        const report = await compareEnvironmentClosure({
          ...root,
          sourceClient: env,
          targetClient,
          [side]: client,
        })
        expect(report.truncated).toBe(true)
        expect(report.readyToPromote).toBe(false)
        expect(report.entries.map((e) => e.omwObjectName)).toEqual(['A', 'B'])
        expect(report.truncationNotices).toEqual([expect.stringContaining('PARTIAL')])
        expect(report.hazards).toContainEqual(
          expect.objectContaining({
            severity: 'error',
            udoName: 'A',
            message: expect.stringContaining(status),
          }),
        )
      }
    }
  })

  it('flags a failed target dependency read without disclosing the exception', async () => {
    const report = await compareEnvironmentClosure({
      ...root,
      sourceClient: env,
      targetClient: { ...targetClient, getDependencies: timeout },
    })
    expect(report.truncated).toBe(true)
    expect(report.truncationNotices).toEqual([
      'Could not read dependencies for ORCH:A in JPY920. Check access and try again.',
    ])
    expect(report.readyToPromote).toBe(false)
  })
})

it('labels component wire changes with their native schema fields', () => {
  const cases = [
    [
      'SREQ',
      'DATA_REQUEST',
      { tableName: 'F0101', pageSize: 5 },
      { tableName: 'F4101', pageSize: 10 },
      [
        ['tableName', 'Target Name'],
        ['pageSize', 'Page Size'],
      ],
    ],
    [
      'SREQ',
      'FORM_REQUEST',
      { formName: 'W1', serviceRequestSteps: [{ appOID: 'P1' }] },
      { formName: 'W2', serviceRequestSteps: [{ appOID: 'P2' }] },
      [
        ['formName', 'Form Name'],
        ['serviceRequestSteps[0].appOID', 'Forms › App OID'],
      ],
    ],
    [
      'LEX',
      undefined,
      { statements: [{ id: 's', name: 'A' }] },
      { statements: [{ id: 's', name: 'B' }] },
      [['statements[0].name', 'Statements']],
    ],
    [
      'RULE',
      undefined,
      { conditions: [{ value1: { value: 'X' } }] },
      { conditions: [{ value1: { value: 'Y' } }] },
      [['conditions[0].value1.value', 'Conditions › Left']],
    ],
    ['SREQ', undefined, { unknown: 'X' }, { unknown: 'Y' }, [['unknown', 'Unknown']]],
  ] as const
  for (const [type, udoSubtype, before, after, fields] of cases) {
    const common = { ...snapshot('A', type), udoSubtype }
    const { entry } = compareUdoSnapshotPair(
      { ...common, metaData: after },
      { ...common, metaData: before },
      'JPY920',
    )
    expect(entry.status).toBe('modified')
    expect(entry.fieldDiffs.map((d) => d.path)).toEqual(fields.map(([path]) => path))
    for (const [path, label] of fields) {
      expect(entry.fieldDiffs).toContainEqual(
        expect.objectContaining({ kind: 'changed', path, summary: label + ' changed' }),
      )
    }
    if (udoSubtype === 'DATA_REQUEST') {
      expect(entry.fieldDiffs[1]).toMatchObject({ before: '5', after: '10' })
    }
  }
})

describe('change rows in plain words', () => {
  const orchestration = (description: string, metaData: Readonly<Record<string, unknown>>) => ({
    ...snapshot('A'),
    description,
    metaData: { name: 'Object A', ...metaData },
  })
  const rows = (source: UdoSnapshotRecord, target: UdoSnapshotRecord) =>
    compareUdoSnapshotPair(source, target, 'JPY920').entry.fieldDiffs.map((diff) => [
      diff.path,
      diff.summary,
    ])

  it('reports a description that the UDO record and its metadata share once', () => {
    const source = orchestration('New text', { shortDesc: 'New text' })
    const target = orchestration('Old text', { shortDesc: 'Old text' })
    expect(rows(source, target)).toEqual([['envelope.description', 'UDO description changed']])
  })

  it('keeps a metadata description that differs from the UDO record, in plain words', () => {
    const source = orchestration('New text', { shortDesc: 'Other new text' })
    const target = orchestration('Old text', { shortDesc: 'Old text' })
    expect(rows(source, target)).toEqual([
      ['envelope.description', 'UDO description changed'],
      ['meta.description', 'Orchestration description changed'],
    ])
    const same = orchestration('Old text', { shortDesc: 'Other new text' })
    expect(rows(same, target)).toEqual([['meta.description', 'Orchestration description changed']])
  })

  it('reports a component description once when its metadata drops the old text', () => {
    const request = (description: string, metaData: Readonly<Record<string, unknown>>) => ({
      ...snapshot('A', 'SREQ'),
      udoSubtype: 'FORM_REQUEST',
      description,
      metaData: { formName: 'W1', ...metaData },
    })
    const target = request('Old text', { description: 'Old text' })
    expect(rows(request('New text', {}), target)).toEqual([
      ['envelope.description', 'UDO description changed'],
    ])
    expect(rows(request('New text', { description: 'Else' }), target)).toEqual([
      ['envelope.description', 'UDO description changed'],
      ['description', 'Description changed'],
    ])
    expect(rows(request('Old text', {}), target)).toEqual([['description', 'Description removed']])
  })

  it('names inputs, steps, branch steps and unlabelled settings without dot paths', () => {
    const step = (name: string, more: Readonly<Record<string, unknown>> = {}) => ({
      name,
      type: 'ServiceRequest',
      ...more,
    })
    const rule = (inner: string) => ({
      name: 'Check stock',
      type: 'Rule',
      trueActions: [step('Post v1.2', { detail: inner })],
    })
    const source = orchestration('Same', {
      inputs: [{ name: 'Branch', type: 'String' }],
      orchestrationSteps: [step('Read item', { detail: 'b' }), rule('b')],
      vendorBlob: { retryLimit: [1, 3] },
    })
    const target = orchestration('Same', {
      inputs: [],
      orchestrationSteps: [step('Read item', { detail: 'a' }), rule('a')],
      vendorBlob: { retryLimit: [1, 2] },
    })
    const summaries = rows(source, target).map(([, summary]) => summary)
    expect(summaries).toEqual([
      'Input "Branch" added',
      'Step "Read item" changed',
      'Step "Post v1.2" changed',
      'Vendor blob retry limit 2 changed',
    ])
  })
})

describe('cross-engine Error metadata keys, non-not-found error messages, and conflicting dual aliases', () => {
  it('accepts Safari/Firefox/Bun own Error metadata keys on confirmed UDO_NOT_FOUND while still rejecting hidden status or non-Error name', async () => {
    const engineError = Object.assign(new Error('Not found'), {
      code: 'UDO_NOT_FOUND',
      udoType: 'ORCH',
      omwObjectName: 'A',
      line: 12,
      column: 4,
      sourceURL: 'studio.js',
      originalLine: 12,
      originalColumn: 4,
      fileName: 'studio.js',
      lineNumber: 12,
      columnNumber: 4,
    })
    const okReport = await compareEnvironmentClosure({
      sourceClient: env,
      targetClient: {
        ...targetClient,
        async getSingleUdo() {
          throw engineError
        },
      },
      rootUdoType: 'ORCH',
      rootOmwObjectName: 'A',
    })
    expect(okReport.entries[0]?.status).toBe('missing_in_target')
    expect(okReport.readyToPromote).toBe(true)

    for (const bad of [
      Object.assign(new Error('Not found'), {
        name: 'SessionExpiredError',
        code: 'UDO_NOT_FOUND',
        udoType: 'ORCH',
        omwObjectName: 'A',
      }),
      Object.assign(new Error('HTTP 503'), {
        code: 'UDO_NOT_FOUND',
        udoType: 'ORCH',
        omwObjectName: 'A',
      }),
      Object.assign(new Error('Session expired'), {
        code: 'UDO_NOT_FOUND',
        udoType: 'ORCH',
        omwObjectName: 'A',
      }),
      Object.assign(new Error('fetch failed'), {
        code: 'UDO_NOT_FOUND',
        udoType: 'ORCH',
        omwObjectName: 'A',
      }),
    ]) {
      const badReport = await compareEnvironmentClosure({
        sourceClient: env,
        targetClient: {
          ...targetClient,
          async getSingleUdo() {
            throw bad
          },
        },
        rootUdoType: 'ORCH',
        rootOmwObjectName: 'A',
      })
      expect(badReport.entries[0]?.status).toBe('unverified')
      expect(badReport.readyToPromote).toBe(false)
    }
  })

  it('marks conflicting dual step or workflow task aliases as opaque under reverse-only server deps', async () => {
    const cases: readonly {
      readonly udoType: 'ORCH' | 'WORKFLOW'
      readonly metaData: Record<string, unknown>
    }[] = [
      {
        udoType: 'ORCH',
        metaData: {
          name: 'A',
          orchestrationSteps: [{ type: 'Pause', name: 'Wait' }],
          steps: [{ type: 'FormRequest', omwObjectName: 'B' }],
        },
      },
      {
        udoType: 'ORCH',
        metaData: { name: 'A', orchestrationSteps: [], steps: 'x' },
      },
      {
        udoType: 'WORKFLOW',
        metaData: { name: 'A', workflowTasks: [], tasks: [{ orchestrationName: 'B' }] },
      },
    ]
    for (const c of cases) {
      const rec = { ...snapshot('A', c.udoType), metaData: c.metaData }
      const client: EnvCompareSource = {
        environment: 'JDV920',
        async getSingleUdo() {
          return rec
        },
        async getDependencies() {
          return []
        },
        async getDependenciesWithCoverage() {
          return {
            items: [],
            coverage: {
              scope: `${c.udoType}/A`,
              status: 'empty',
              provenance: 'live',
              skippedCount: 0,
              diagnostic: '',
              direction: 'reverse',
            },
          }
        },
      }
      const report = await compareEnvironmentClosure({
        sourceClient: client,
        targetClient: { ...client, environment: 'JPY920' },
        rootUdoType: c.udoType,
        rootOmwObjectName: 'A',
      })
      expect(report.readyToPromote).toBe(false)
      expect(report.hazards.map((h) => h.code)).toContain('ENV_REVERSE_ONLY')
    }
  })
})

describe('supplemental forward dependency evidence', () => {
  const from = { udoType: 'ORCH', omwObjectName: 'A' } as const
  const edge = {
    from,
    to: { ...from, omwObjectName: 'B' },
    source: 'OMW review 17',
    verifiedBy: 'CNC',
    verifiedAt: '2026-12-28T14:30:00Z',
    scope: 'edge',
  } as const
  const step = { type: 'Orchestration', omwObjectName: 'B' }
  const nested = { steps: [{ ...step, falseActions: [{ type: 'Orchestration', udoName: 'C' }] }] }

  function complete(metaData: Record<string, unknown>, id = 'B') {
    return {
      ...edge,
      to: { ...from, omwObjectName: id },
      scope: 'complete-forward' as const,
      sourceFingerprint: computeSourceFingerprint(metaData),
    }
  }

  function clients(
    metaData: Record<string, unknown>,
    coverage: 'reverse' | 'failed' | 'partial' = 'failed',
  ) {
    const records = {
      A: { ...snapshot('A'), metaData },
      B: snapshot('B'),
      C: snapshot('C'),
      D: snapshot('D'),
    }
    const source = createMemoryEnvSource('JDV920', records, {
      A: coverage === 'reverse' ? [{ ...uses('Caller'), direction: 'usedBy' }] : [uses('D')],
    })
    const sourceClient: EnvCompareSource = {
      ...source,
      async getDependenciesWithCoverage(type, id) {
        if (id === 'A' && coverage === 'failed') {
          return timeout()
        }
        const read = await source.getDependenciesWithCoverage!(type, id)
        return id === 'A' && coverage === 'partial'
          ? { ...read, coverage: { ...read.coverage, skippedCount: 1 } }
          : read
      },
    }
    return { ...root, sourceClient, targetClient: createMemoryEnvSource('JPY920', records) }
  }

  it('traverses verified edges without clearing source coverage errors', async () => {
    for (const [coverage, code, ids] of [
      ['failed', 'ENV_DEPENDENCIES_TIMEOUT', ['A', 'B']],
      ['partial', 'ENV_DEPENDENCIES_INCOMPLETE', ['A', 'D', 'B']],
      ['reverse', 'ENV_REVERSE_ONLY', ['A', 'C', 'B']],
    ] as const) {
      const report = await compareEnvironmentClosure({
        ...clients({ steps: [{ ...step, omwObjectName: 'C' }] }, coverage),
        supplementalDependencies: [edge],
      })
      expect(report.entries.map((e) => e.omwObjectName)).toEqual(ids)
      expect(report.supplementedEdges).toEqual([edge])
      expect(report.hazards).toMatchObject([{ severity: 'error', code, udoName: 'A' }])
      expect(report.unresolved).toMatchObject([{ environment: 'JDV920', code }])
      expect(report.readyToPromote).toBe(false)
      expect(report.manifest.status).toBe('withheld')
    }
  })

  it('substitutes fingerprinted coverage for all nested references while preserving reported edges', async () => {
    for (const coverage of ['failed', 'partial', 'reverse'] as const) {
      const supplementalDependencies = [
        complete(nested),
        { ...complete(nested, 'C'), verifiedBy: 'Review team' },
      ]
      const report = await compareEnvironmentClosure({
        ...clients(nested, coverage),
        supplementalDependencies,
      })
      expect(report.entries.map((e) => e.omwObjectName).sort()).toEqual(
        coverage === 'partial' ? ['A', 'B', 'C', 'D'] : ['A', 'B', 'C'],
      )
      expect(report.supplementedEdges).toEqual(supplementalDependencies)
      expect(report.hazards).toEqual([])
      expect(report.unresolved).toEqual([])
      expect(report.truncated).toBe(false)
      expect(report.readyToPromote).toBe(true)
      expect(report.manifest.status).toBe('ready')
    }
  })

  it('retains the verified step subtype for downstream reverse-only reads', async () => {
    const metaData = { steps: [{ type: 'FormRequest', omwObjectName: 'B' }] }
    const records = { A: { ...snapshot('A'), metaData }, B: snapshot('B', 'SREQ') }
    const callers = [{ ...uses('Caller'), direction: 'usedBy' as const }]
    const report = await compareEnvironmentClosure({
      ...root,
      sourceClient: createMemoryEnvSource('JDV920', records, { A: callers, B: callers }),
      targetClient: createMemoryEnvSource('JPY920', records),
      supplementalDependencies: [
        { ...complete(metaData), to: { udoType: 'SREQ', omwObjectName: 'B' } },
      ],
    })
    expect(report.unresolved).toEqual([])
    expect(report.entries.map((e) => e.omwObjectName)).toEqual(['A', 'B'])
    expect(report.readyToPromote).toBe(true)
  })

  it('rejects stale, incomplete, opaque, unbound and ambiguous forward evidence as a set', async () => {
    for (const metaData of [
      nested,
      { steps: [{ type: 'FormRequest', omwObjectName: 'B' }] },
      { steps: [step, { type: 'Unknown' }] },
      { steps: [{ ...step, trueActions: [{ type: 'Rule' }] }] },
      { steps: [step], orchestrationSteps: [] },
      { steps: [{ ...step, udoName: 'C' }] },
      { steps: [step], description: 'changed' },
    ]) {
      const report = await compareEnvironmentClosure({
        ...clients(metaData),
        supplementalDependencies: [
          complete('description' in metaData ? { steps: [step] } : metaData),
        ],
      })
      expect(report.hazards).toContainEqual({
        severity: 'error',
        code: 'ENV_SUPPLEMENT_REJECTED',
        udoName: 'A',
        message:
          'Could not verify all dependencies for ORCH:A in JDV920. Check the source version and dependency list.',
      })
      expect(report.unresolved).toContainEqual({
        ...from,
        environment: 'JDV920',
        code: 'ENV_SUPPLEMENT_REJECTED',
        cause: 'incomplete_closure',
      })
      expect(report.supplementedEdges).toEqual([])
      expect(report.readyToPromote).toBe(false)
      expect(report.manifest.status).toBe('withheld')
    }
  })

  it('keeps target coverage errors and warns for evidence reached only in the target', async () => {
    const options = clients(nested)
    const report = await compareEnvironmentClosure({
      ...options,
      targetClient: {
        ...options.targetClient,
        async getDependencies(_type, id) {
          if (id === 'D') {
            return timeout()
          }
          return id === 'A' ? [uses('D')] : []
        },
      },
      supplementalDependencies: [
        complete(nested),
        complete(nested, 'C'),
        { ...edge, from: { ...from, omwObjectName: 'D' } },
      ],
    })
    expect(report.hazards).toContainEqual({
      severity: 'warning',
      code: 'ENV_SUPPLEMENT_UNREACHED',
      udoName: 'D',
      message: 'The source comparison did not reach ORCH:D. Check the supplied dependency list.',
    })
    expect(report.unresolved).toMatchObject([
      { environment: 'JPY920', omwObjectName: 'D', code: 'ENV_DEPENDENCIES_TIMEOUT' },
    ])
    expect(report.supplementedEdges).toHaveLength(2)
    expect(report.readyToPromote).toBe(false)
  })

  it('rejects malformed or contradictory supplemental evidence before any environment read', async () => {
    let reads = 0
    const client: EnvCompareSource = {
      ...env,
      async getSingleUdo(type, id) {
        reads++
        return snapshot(id, type)
      },
      async getDependencies() {
        reads++
        return []
      },
    }
    const full = complete(nested)
    for (const input of [
      null,
      {},
      [null],
      [edge, null],
      ...[
        { from: null },
        { to: undefined },
        { from: { ...from, udoType: 'OTHER' } },
        { to: { ...from, udoType: 'orch' } },
        { to: { ...from, omwObjectName: '  ' } },
        { from: { ...from, omwObjectName: '' } },
        { source: ' ' },
        { verifiedBy: undefined },
        { verifiedAt: '' },
        { verifiedAt: 'January 1, 2027' },
        { verifiedAt: '2026-02-29T00:00:00Z' },
        { scope: 'forward' },
        { scope: 'complete-forward' },
        { sourceFingerprint: ' ' },
      ].map((change) => [{ ...edge, ...change }]),
      [edge, full],
      [full, { ...complete(nested, 'C'), sourceFingerprint: 'other' }],
    ]) {
      await expect(
        compareEnvironmentClosure({
          ...root,
          sourceClient: client,
          targetClient: { ...client, environment: 'JPY920' },
          supplementalDependencies: input as (typeof edge)[],
        }),
      ).rejects.toThrow(TypeError)
      expect(reads).toBe(0)
    }
  })

  it('counts supplemental edges against closure limits and reports only applied edges', async () => {
    const report = await compareEnvironmentClosure({
      ...root,
      sourceClient: env,
      targetClient,
      maxDepth: 0,
      supplementalDependencies: [edge],
    })
    expect(report.hazards).toMatchObject([{ code: 'ENV_CLOSURE_LIMIT' }])
    expect(report.supplementedEdges).toEqual([])
    expect(report.readyToPromote).toBe(false)
  })

  it('requires step error handlers, ORCH root schedules, NTF rules, LEX opacity, and bound connector/schedule/workflow targets across object families (R10.6)', async () => {
    const mkEdge = (
      fromNode: {
        readonly udoType: 'ORCH' | 'SREQ' | 'SCHEDULE' | 'NTF' | 'WORKFLOW'
        readonly omwObjectName: string
      },
      toNode: {
        readonly udoType: 'ORCH' | 'NTF' | 'CONNECTIONS' | 'SREQ' | 'SCHEDULE' | 'RULE'
        readonly omwObjectName: string
      },
      metaData: Record<string, unknown>,
    ) => ({
      from: fromNode,
      to: toNode,
      source: 'git-export',
      verifiedBy: 'qa@example.test',
      verifiedAt: '2027-01-01T12:00:00Z',
      scope: 'complete-forward' as const,
      sourceFingerprint: computeSourceFingerprint(metaData),
    })

    const rejectionCases: readonly {
      readonly label: string
      readonly rootType: 'ORCH' | 'SREQ' | 'SCHEDULE' | 'NTF' | 'WORKFLOW'
      readonly rootSubtype?: string
      readonly metaData: Record<string, unknown>
      readonly toNode: {
        readonly udoType: 'ORCH' | 'CONNECTIONS' | 'SCHEDULE' | 'RULE'
        readonly omwObjectName: string
      }
    }[] = [
      {
        label: 'untyped step errorHandler',
        rootType: 'ORCH',
        metaData: {
          steps: [{ type: 'Orchestration', omwObjectName: 'B', errorHandler: 'NTF_Fail' }],
        },
        toNode: { udoType: 'ORCH', omwObjectName: 'B' },
      },
      {
        label: 'typed step exceptionProcess omitted from supplements',
        rootType: 'ORCH',
        metaData: {
          steps: [
            {
              type: 'Orchestration',
              omwObjectName: 'B',
              exceptionProcessType: 'NTF',
              exceptionProcess: { omwObjectName: 'NTF_Fail' },
            },
          ],
        },
        toNode: { udoType: 'ORCH', omwObjectName: 'B' },
      },
      {
        label: 'ORCH root scheduleUDOName omitted from supplements',
        rootType: 'ORCH',
        metaData: {
          scheduleUDOName: 'SCH_GONE',
          steps: [{ type: 'Orchestration', omwObjectName: 'B' }],
        },
        toNode: { udoType: 'ORCH', omwObjectName: 'B' },
      },
      {
        label: 'ORCH root untyped errorHandler',
        rootType: 'ORCH',
        metaData: {
          errorHandler: 'NTF_Fail',
          steps: [{ type: 'Orchestration', omwObjectName: 'B' }],
        },
        toNode: { udoType: 'ORCH', omwObjectName: 'B' },
      },
      {
        label: 'ORCH step with whileActions',
        rootType: 'ORCH',
        metaData: {
          steps: [
            {
              type: 'Orchestration',
              omwObjectName: 'B',
              whileActions: [{ type: 'Orchestration', omwObjectName: 'C' }],
            },
          ],
        },
        toNode: { udoType: 'ORCH', omwObjectName: 'B' },
      },
      {
        label: 'NTF ruleUDOName omitted from supplements',
        rootType: 'NTF',
        metaData: { scheduleUDOName: 'SCHD_1', ruleUDOName: 'RUL_GONE' },
        toNode: { udoType: 'SCHEDULE', omwObjectName: 'SCHD_1' },
      },
      {
        label: 'NTF ruleObjectName alias omitted from supplements',
        rootType: 'NTF',
        metaData: { scheduleUDOName: 'SCHD_1', ruleObjectName: 'RUL_GONE' },
        toNode: { udoType: 'SCHEDULE', omwObjectName: 'SCHD_1' },
      },
      {
        label: 'LEX logic extension rejected as opaque for complete-forward',
        rootType: 'SREQ',
        rootSubtype: 'LOGIC_EXTENSION',
        metaData: { lexDefinition: { statements: [{ type: 'orchestration', name: 'B' }] } },
        toNode: { udoType: 'ORCH', omwObjectName: 'B' },
      },
      {
        label: 'orchestration connector without endpointOMWObjectName',
        rootType: 'SREQ',
        rootSubtype: 'CONNECTOR',
        metaData: { connectorType: 'orchestration', connectionName: 'L', endpoint: 'C' },
        toNode: { udoType: 'CONNECTIONS', omwObjectName: 'L' },
      },
      {
        label: 'non-orchestration connector with unrecognized endpointOMWObjectName target',
        rootType: 'SREQ',
        rootSubtype: 'CONNECTOR',
        metaData: { connectorType: 'ntf', connectionName: 'L', endpointOMWObjectName: 'NTF_1' },
        toNode: { udoType: 'CONNECTIONS', omwObjectName: 'L' },
      },
      {
        label: 'connector without connectionName',
        rootType: 'SREQ',
        rootSubtype: 'CONNECTOR',
        metaData: { connectorType: 'rest' },
        toNode: { udoType: 'CONNECTIONS', omwObjectName: 'L' },
      },
      {
        label: 'schedule without orchestrationName',
        rootType: 'SCHEDULE',
        metaData: { name: 'SCHD_A' },
        toNode: { udoType: 'ORCH', omwObjectName: 'B' },
      },
      {
        label: 'workflow task missing orchestrationName',
        rootType: 'WORKFLOW',
        metaData: { workflowTasks: [{ name: 'T1' }] },
        toNode: { udoType: 'ORCH', omwObjectName: 'B' },
      },
      {
        label: 'conflicting handler omwObjectName and udoName IDs',
        rootType: 'ORCH',
        metaData: {
          steps: [
            {
              type: 'Orchestration',
              omwObjectName: 'B',
              exceptionProcessType: 'NTF',
              exceptionProcess: { omwObjectName: 'N1', udoName: 'N2' },
            },
          ],
        },
        toNode: { udoType: 'ORCH', omwObjectName: 'B' },
      },
      {
        label: 'opaque handler hidden by blank omwObjectName with unknown key',
        rootType: 'ORCH',
        metaData: {
          steps: [
            {
              type: 'Orchestration',
              omwObjectName: 'B',
              exceptionProcessType: 'NONE',
              exceptionProcess: { omwObjectName: '', id: 'N2' },
            },
          ],
        },
        toNode: { udoType: 'ORCH', omwObjectName: 'B' },
      },
      {
        label: 'step whileLoop array with child step',
        rootType: 'ORCH',
        metaData: {
          steps: [
            {
              type: 'Rule',
              omwObjectName: 'B',
              whileLoop: [{ type: 'Orchestration', omwObjectName: 'GONE' }],
            },
          ],
        },
        toNode: { udoType: 'RULE', omwObjectName: 'B' },
      },
      {
        label: 'root whileActions array',
        rootType: 'ORCH',
        metaData: {
          steps: [{ type: 'Orchestration', omwObjectName: 'B' }],
          whileActions: [{ type: 'Orchestration', omwObjectName: 'GONE' }],
        },
        toNode: { udoType: 'ORCH', omwObjectName: 'B' },
      },
      {
        label: 'ORCH display-name-only scheduleName without scheduleUDOName',
        rootType: 'ORCH',
        metaData: {
          scheduleName: 'Nightly',
          steps: [{ type: 'Orchestration', omwObjectName: 'B' }],
        },
        toNode: { udoType: 'ORCH', omwObjectName: 'B' },
      },
      {
        label: 'ORCH non-string scheduleUDOName',
        rootType: 'ORCH',
        metaData: {
          scheduleUDOName: { omwObjectName: 'SCH_1' },
          steps: [{ type: 'Orchestration', omwObjectName: 'B' }],
        },
        toNode: { udoType: 'ORCH', omwObjectName: 'B' },
      },
      {
        label: 'NTF missing inputOrchestration',
        rootType: 'NTF',
        metaData: { scheduleUDOName: 'S1', inputOrchestration: 'GONE' },
        toNode: { udoType: 'SCHEDULE', omwObjectName: 'S1' },
      },
      {
        label: 'NTF missing watchlistRequest object',
        rootType: 'NTF',
        metaData: { scheduleUDOName: 'S1', watchlistRequest: { omwObjectName: 'GONE' } },
        toNode: { udoType: 'SCHEDULE', omwObjectName: 'S1' },
      },
      {
        label: 'NTF missing watchlist shorthand string',
        rootType: 'NTF',
        metaData: { scheduleUDOName: 'S1', watchlist: 'GONE' },
        toNode: { udoType: 'SCHEDULE', omwObjectName: 'S1' },
      },
      {
        label: 'NTF display-name-only scheduleName without scheduleUDOName',
        rootType: 'NTF',
        metaData: { scheduleName: 'Nightly', ruleUDOName: 'R1' },
        toNode: { udoType: 'RULE', omwObjectName: 'R1' },
      },
      {
        label: 'NTF conflicting ruleUDOName and ruleObjectName',
        rootType: 'NTF',
        metaData: { ruleUDOName: 'R1', ruleObjectName: 'R2' },
        toNode: { udoType: 'RULE', omwObjectName: 'R1' },
      },
      {
        label: 'NTF display-name-only ruleName without rule ID',
        rootType: 'NTF',
        metaData: { scheduleUDOName: 'S1', ruleName: 'My Rule' },
        toNode: { udoType: 'SCHEDULE', omwObjectName: 'S1' },
      },
      {
        label: 'connector with ntfn type and only endpoint set',
        rootType: 'SREQ',
        rootSubtype: 'CONNECTOR',
        metaData: { connectorType: 'ntfn', connectionName: 'L', endpoint: 'NTF_1' },
        toNode: { udoType: 'CONNECTIONS', omwObjectName: 'L' },
      },
      {
        label: 'connector with missing type and endpoint set',
        rootType: 'SREQ',
        rootSubtype: 'CONNECTOR',
        metaData: { connectionName: 'L', endpoint: 'NTF_1' },
        toNode: { udoType: 'CONNECTIONS', omwObjectName: 'L' },
      },
      {
        label: 'connector in serviceRequestSteps container with orchestrationName',
        rootType: 'SREQ',
        rootSubtype: 'CONNECTOR',
        metaData: {
          serviceRequestSteps: [
            { connectorRequest: { connectionKey: 'L', orchestrationName: 'GONE' } },
          ],
        },
        toNode: { udoType: 'CONNECTIONS', omwObjectName: 'L' },
      },
    ]

    for (const c of rejectionCases) {
      const rootNode = { udoType: c.rootType, omwObjectName: 'A' }
      const records: Record<string, UdoSnapshotRecord> = {
        A: {
          ...snapshot('A', c.rootType),
          metaData: c.metaData,
          ...(c.rootSubtype ? { udoSubtype: c.rootSubtype } : {}),
        },
        [c.toNode.omwObjectName]: snapshot(c.toNode.omwObjectName, c.toNode.udoType),
      }
      const baseSrc = createMemoryEnvSource('JDV920', records)
      const src: EnvCompareSource = {
        ...baseSrc,
        async getDependencies(type, id) {
          if (id === 'A') {
            return timeout()
          }
          return baseSrc.getDependencies(type, id)
        },
      }
      const tgt = createMemoryEnvSource('JPY920', records)
      const report = await compareEnvironmentClosure({
        sourceClient: src,
        targetClient: tgt,
        rootUdoType: c.rootType,
        rootOmwObjectName: 'A',
        supplementalDependencies: [mkEdge(rootNode, c.toNode, c.metaData)],
      })
      expect(report.readyToPromote, c.label).toBe(false)
      expect(report.manifest.status, c.label).toBe('withheld')
      expect(report.hazards, c.label).toContainEqual(
        expect.objectContaining({ severity: 'error', code: 'ENV_SUPPLEMENT_REJECTED' }),
      )
    }

    // Positive controls: typed exceptionProcess with ID+display name, NONE + { omwObjectName: '' },
    // exceptionProcessType: null, root scheduleUDOName, NTF schedule+watchlist ID/name pair + rule, and dedup.
    const typedHandlerMeta = {
      scheduleUDOName: 'SCHD_ROOT',
      steps: [
        {
          type: 'Orchestration',
          omwObjectName: 'B',
          exceptionProcessType: 'NTF',
          exceptionProcess: { omwObjectName: 'NTF_Fail', name: 'Failure Alert' },
        },
        {
          type: 'Orchestration',
          omwObjectName: 'C',
          exceptionProcessType: 'NONE',
          exceptionProcess: { omwObjectName: '' },
        },
        {
          type: 'Orchestration',
          omwObjectName: 'D',
          exceptionProcessType: null,
          whileLoop: true,
          whileActions: [],
        },
      ],
    }
    const ntfMeta = {
      scheduleUDOName: 'SCHD_NTF',
      scheduleName: 'Hourly',
      watchlistUDOName: 'WL_1',
      watchlistName: 'Held Orders',
      ruleUDOName: 'RULE_1',
      inputOrchestration: 'B',
    }
    const handlerRecords: Record<string, UdoSnapshotRecord> = {
      A: { ...snapshot('A', 'ORCH'), metaData: typedHandlerMeta },
      B: snapshot('B', 'ORCH'),
      C: snapshot('C', 'ORCH'),
      D: snapshot('D', 'ORCH'),
      SCHD_ROOT: { ...snapshot('SCHD_ROOT', 'SCHEDULE'), metaData: { orchestrationName: 'A' } },
      NTF_Fail: { ...snapshot('NTF_Fail', 'NTF'), metaData: ntfMeta },
      SCHD_NTF: { ...snapshot('SCHD_NTF', 'SCHEDULE'), metaData: { orchestrationName: 'A' } },
      WL_1: { ...snapshot('WL_1', 'SREQ'), udoSubtype: 'WATCHLIST_REQUEST' },
      RULE_1: snapshot('RULE_1', 'RULE'),
    }
    const baseHandlerSrc = createMemoryEnvSource('JDV920', handlerRecords)
    const handlerSrc: EnvCompareSource = {
      ...baseHandlerSrc,
      async getDependencies(type, id) {
        if (id === 'A' || id === 'NTF_Fail') {
          return timeout()
        }
        return baseHandlerSrc.getDependencies(type, id)
      },
    }
    const handlerEdgeB = mkEdge(
      { udoType: 'ORCH', omwObjectName: 'A' },
      { udoType: 'ORCH', omwObjectName: 'B' },
      typedHandlerMeta,
    )
    const okReport = await compareEnvironmentClosure({
      sourceClient: handlerSrc,
      targetClient: createMemoryEnvSource('JPY920', handlerRecords),
      rootUdoType: 'ORCH',
      rootOmwObjectName: 'A',
      supplementalDependencies: [
        handlerEdgeB,
        handlerEdgeB,
        mkEdge(
          { udoType: 'ORCH', omwObjectName: 'A' },
          { udoType: 'ORCH', omwObjectName: 'C' },
          typedHandlerMeta,
        ),
        mkEdge(
          { udoType: 'ORCH', omwObjectName: 'A' },
          { udoType: 'ORCH', omwObjectName: 'D' },
          typedHandlerMeta,
        ),
        mkEdge(
          { udoType: 'ORCH', omwObjectName: 'A' },
          { udoType: 'NTF', omwObjectName: 'NTF_Fail' },
          typedHandlerMeta,
        ),
        mkEdge(
          { udoType: 'ORCH', omwObjectName: 'A' },
          { udoType: 'SCHEDULE', omwObjectName: 'SCHD_ROOT' },
          typedHandlerMeta,
        ),
        mkEdge(
          { udoType: 'NTF', omwObjectName: 'NTF_Fail' },
          { udoType: 'SCHEDULE', omwObjectName: 'SCHD_NTF' },
          ntfMeta,
        ),
        mkEdge(
          { udoType: 'NTF', omwObjectName: 'NTF_Fail' },
          { udoType: 'SREQ', omwObjectName: 'WL_1' },
          ntfMeta,
        ),
        mkEdge(
          { udoType: 'NTF', omwObjectName: 'NTF_Fail' },
          { udoType: 'RULE', omwObjectName: 'RULE_1' },
          ntfMeta,
        ),
        mkEdge(
          { udoType: 'NTF', omwObjectName: 'NTF_Fail' },
          { udoType: 'ORCH', omwObjectName: 'B' },
          ntfMeta,
        ),
      ],
    })
    expect(okReport.readyToPromote).toBe(true)
    expect(okReport.manifest.status).toBe('ready')
    expect(okReport.supplementedEdges).toHaveLength(9)
    expect(okReport.entries.map((e) => e.omwObjectName).sort()).toEqual([
      'A',
      'B',
      'C',
      'D',
      'NTF_Fail',
      'RULE_1',
      'SCHD_NTF',
      'SCHD_ROOT',
      'WL_1',
    ])
  })
})
