import { describe, expect, it } from 'vite-plus/test'

import {
  compareEnvironmentClosure,
  compareUdoSnapshotPair,
  type EnvCompareSource,
  type UdoDependencyRef,
  type UdoSnapshotRecord,
} from './index.ts'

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
  it('blocks a root timeout even with no dependencies', async () => {
    const report = await compareEnvironmentClosure({
      ...root,
      sourceClient: { ...env, getSingleUdo: timeout },
      targetClient,
    })
    expect(report.readyToPromote).toBe(false)
    expect(report.hazards).toContainEqual({
      severity: 'error',
      code: 'ENV_READ_FAILED',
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

  it.each(['Request timed out', 'A missing in JPY920', 'Permission denied'])(
    'never plans a create on target failure (%s)',
    async (message) => {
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
      expect(report.hazards.map((h) => h.code)).toEqual(['ENV_READ_FAILED'])
      expect(report.manifest.objectsToPromote).toEqual([])
    },
  )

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
      code: 'ENV_DEPENDENCIES_FAILED',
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
