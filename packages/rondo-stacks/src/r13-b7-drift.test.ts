import { describe, expect, it, vi } from 'vite-plus/test'

import { checkCatalogDrift, checkStackBindingDrift } from './drift.ts'
import { DEFAULT_STACK_CATALOG_CONFIG, type CatalogStackEntry } from './jde-catalog.ts'
import { generateEd25519SigningKeyPair, signStackSpecEd25519 } from './spec-signing.ts'
import type { MutationBinding, StackSpec } from './spec.ts'

const mutation: MutationBinding = {
  name: 'ORCH_WSJ_SUBMIT_UBE_JOB',
  label: 'Submit batch job',
  mode: 'mutation',
  inputFormat: 'inputs',
  declaredInputs: [
    { name: 'ReportName', type: 'String', required: true },
    { name: 'Version', type: 'string', required: true },
  ],
  declaredOutputs: [
    { name: 'jobNumber', type: 'string' },
    { name: 'rowsUpdated', type: 'number' },
  ],
  confirmationEvidence: { minAffectedRows: 1, requiredKeys: ['jobNumber'] },
}

const spec: StackSpec = {
  version: 1,
  meta: { id: 'drift-stack', title: 'Scheduled jobs' },
  initialCard: 'main',
  initialState: {},
  cards: [{ id: 'main', title: 'Jobs', blocks: [] }],
  orchestrations: {},
}

const user = { userId: 'DRIFT' }

describe('R13.B7 binding drift', () => {
  it('compares registered mutation contracts without dispatching a write', async () => {
    const invoke = vi.fn(async () => ({}))
    const reports = await checkStackBindingDrift(
      {
        ...spec,
        orchestrations: {
          correct: mutation,
          weakEvidence: { ...mutation, confirmationEvidence: { requiredKeys: ['jobNumber'] } },
          drifted: {
            ...mutation,
            declaredInputs: [
              { name: 'ReportName', type: 'number' },
              { name: 'JobQueue', type: 'string', required: true },
              { name: 'Invented', type: 'string' },
            ],
            declaredOutputs: [{ name: 'jobNumber', type: 'number' }, { name: 'submitted' }],
            confirmationEvidence: {
              minAffectedRows: 1,
              affectedRowsPath: 'submitted',
              expectFields: { jobNumber: null },
            },
          },
        },
      },
      { client: { invoke }, user },
    )

    expect(invoke).not.toHaveBeenCalled()
    expect(reports).toMatchObject([
      { bindingKey: 'correct', status: 'ok' },
      {
        bindingKey: 'weakEvidence',
        status: 'drift',
        contractIssues: ['Confirmation evidence must require at least 1 affected rows.'],
      },
      {
        bindingKey: 'drifted',
        status: 'drift',
        contractIssues: expect.arrayContaining([
          'Required input "Version" is missing.',
          'Input "ReportName" has type "number"; expected "string".',
          'Input "Invented" is not registered.',
          'Input "JobQueue" is registered as optional.',
          'Required output "rowsUpdated" is missing.',
          'Output "jobNumber" has type "number"; expected "string".',
          'Output "submitted" is not registered.',
          'Confirmation evidence must require "jobNumber".',
          'Confirmation evidence row count "submitted" is not a registered numeric output.',
        ]),
      },
    ])
  })

  it('refuses to dispatch a registered write misdeclared as a query', async () => {
    const invoke = vi.fn(async () => ({}))
    const reports = await checkStackBindingDrift(
      {
        ...spec,
        orchestrations: {
          bogusRead: {
            name: mutation.name,
            label: mutation.label,
            mode: 'query',
            inputFormat: 'inputs',
          },
        },
      },
      { client: { invoke }, user },
    )
    expect(invoke).not.toHaveBeenCalled()
    expect(reports).toMatchObject([{ bindingKey: 'bogusRead', status: 'drift' }])
  })

  it('reports below-floor AIS and mismatched Tools releases using numeric release parts', async () => {
    const capabilities = vi.fn(async () => ({
      capabilities: [],
      aisVersion: 'EnterpriseOne 9.2.9.0',
      toolsVersion: '9.2.26.3',
    }))
    const reports = await checkStackBindingDrift(
      spec,
      { client: { invoke: vi.fn(), capabilities }, user },
      { aisVersion: { minimum: '9.2.10' }, toolsVersion: { expected: '9.2.26.2' } },
    )
    expect(capabilities).toHaveBeenCalledTimes(1)
    expect(reports).toMatchObject([
      {
        bindingKey: 'aisVersion',
        status: 'version-drift',
        errorMessage: expect.stringContaining('9.2.10'),
      },
      {
        bindingKey: 'toolsVersion',
        status: 'version-drift',
        errorMessage: expect.stringContaining('9.2.26.2'),
      },
    ])
  })

  it('reports missing, invalid and throwing capability discovery as errors', async () => {
    const requirements = {
      aisVersion: { minimum: '9.2.10' },
      toolsVersion: { expected: '9.2.26.2' },
    }
    const invoke = vi.fn()
    const reports = await checkStackBindingDrift(
      spec,
      {
        client: {
          invoke,
          capabilities: async () => ({ capabilities: [], toolsVersion: 'unknown' }),
        },
        user,
      },
      requirements,
    )
    expect(reports).toMatchObject([
      {
        bindingKey: 'aisVersion',
        status: 'error',
        errorMessage: expect.stringContaining('unreadable'),
      },
      {
        bindingKey: 'toolsVersion',
        status: 'error',
        errorMessage: expect.stringContaining('unknown'),
      },
    ])
    const undiscoverable = await checkStackBindingDrift(
      spec,
      { client: { invoke }, user },
      requirements,
    )
    expect(undiscoverable).toHaveLength(2)
    expect(undiscoverable.every((report) => report.status === 'error')).toBe(true)

    const failed = await checkStackBindingDrift(
      spec,
      {
        client: {
          invoke,
          async capabilities() {
            throw new Error('discovery denied')
          },
        },
        user,
      },
      requirements,
    )
    expect(failed).toMatchObject([
      {
        bindingKey: 'aisVersion',
        status: 'error',
        errorMessage: expect.stringContaining('discovery denied'),
      },
      {
        bindingKey: 'toolsVersion',
        status: 'error',
        errorMessage: expect.stringContaining('discovery denied'),
      },
    ])
    expect(invoke).not.toHaveBeenCalled()
  })

  it('accepts matching releases and refuses an unreadable declared version', async () => {
    const capabilities = async () => ({
      capabilities: [],
      aisVersion: 'EnterpriseOne 9.2.26.2',
      toolsVersion: '9.2.26.0',
    })
    const reports = await checkStackBindingDrift(
      spec,
      { client: { invoke: vi.fn(), capabilities }, user },
      {
        aisVersion: { minimum: 'not a version' },
        toolsVersion: { minimum: '9.2.9', expected: '9.2.26' },
      },
    )
    expect(reports).toMatchObject([
      {
        bindingKey: 'aisVersion',
        status: 'error',
        errorMessage: expect.stringContaining('Declared minimum'),
      },
      { bindingKey: 'toolsVersion', status: 'ok' },
    ])
  })

  it('reports rejected and thrown query replies and continues to the next binding', async () => {
    const invoke = vi.fn(async (name: string) => {
      if (name === 'THROW') {
        throw new Error('query offline')
      }
      if (name === 'UNREADABLE') {
        return null
      }
      return name === 'REJECT' ? { jde__status: 'ERROR', message: 'query denied' } : { rowset: [] }
    })
    const query = { mode: 'query', inputFormat: 'inputs' } as const
    const reports = await checkStackBindingDrift(
      {
        ...spec,
        orchestrations: {
          thrown: { ...query, name: 'THROW', label: 'Thrown query' },
          rejected: { ...query, name: 'REJECT', label: 'Rejected query' },
          unreadable: { ...query, name: 'UNREADABLE', label: 'Unreadable query' },
          good: { ...query, name: 'GOOD', label: 'Working query' },
        },
      },
      { client: { invoke }, user },
    )
    expect(reports).toMatchObject([
      {
        bindingKey: 'thrown',
        status: 'error',
        errorMessage: expect.stringContaining('query offline'),
      },
      {
        bindingKey: 'rejected',
        status: 'error',
        errorMessage: expect.stringContaining('query denied'),
      },
      { bindingKey: 'unreadable', status: 'error' },
      { bindingKey: 'good', status: 'ok' },
    ])
  })

  it('checks verified catalog entries and keeps their load errors isolated', async () => {
    const entry: CatalogStackEntry = {
      id: spec.meta.id,
      title: spec.meta.title,
      subtitle: '',
      category: 'Batch',
      mediaObjectKey: 'signed-spec',
      mutating: false,
      version: '1.0.0',
    }
    const other = { ...entry, id: 'wrong-stack' }
    const unavailable = { ...entry, mediaObjectKey: 'unavailable-spec' }
    const { privateKeyHex, publicKeyHex } = generateEd25519SigningKeyPair()
    const readonlySpec: StackSpec = {
      ...spec,
      orchestrations: {
        read: { mode: 'query', inputFormat: 'inputs', name: 'READ_QUEUE', label: 'Read queue' },
      },
      resources: { startup: { binding: 'read' } },
    }
    const signed = signStackSpecEd25519(readonlySpec, {
      privateKeyHex,
      keyId: 'test',
      version: '1.0.0',
    })
    const invoke = vi.fn(async (name: string, payload: unknown) => {
      if (name === DEFAULT_STACK_CATALOG_CONFIG.stackSpecOrchestration) {
        if (JSON.stringify(payload).includes('unavailable-spec')) {
          throw new Error('catalog unavailable')
        }
        return { text: JSON.stringify(signed) }
      }
      return { rowset: [] }
    })
    const results = await checkCatalogDrift(
      [unavailable, other, entry],
      { client: { invoke }, user },
      {
        verify: { requireSignature: true, publicKeys: { test: publicKeyHex } },
      },
    )
    expect(results).toMatchObject([
      {
        entry: unavailable,
        status: 'error',
        errorMessage: expect.stringContaining('catalog unavailable'),
      },
      {
        entry: other,
        status: 'error',
        errorMessage: expect.stringContaining('does not match loaded Stack'),
      },
      { entry, status: 'checked', reports: [{ bindingKey: 'read', status: 'ok' }] },
    ])
    expect(invoke.mock.calls.map(([name]) => name)).toEqual([
      DEFAULT_STACK_CATALOG_CONFIG.stackSpecOrchestration,
      DEFAULT_STACK_CATALOG_CONFIG.stackSpecOrchestration,
      DEFAULT_STACK_CATALOG_CONFIG.stackSpecOrchestration,
      'READ_QUEUE',
    ])
  })
})
