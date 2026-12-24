import { describe, expect, it } from 'vite-plus/test'

import type { EnterpriseOne } from '@tamesystems/rondo-host'

import { runJdeSetupHealthCheck } from './jde-health.ts'

function discovered(name: string) {
  return { name, description: '', inputFormat: 'inputs' as const, inputs: [], outputs: [] }
}

describe('runJdeSetupHealthCheck without an AIS connection', () => {
  it('reports every check as unavailable with a fix, and the report as disconnected', async () => {
    const e1: EnterpriseOne = {
      user: { userId: 'ATLAS_BA', environment: 'JDV920' },
      client: { invoke: async () => ({}) },
    }

    const report = await runJdeSetupHealthCheck(e1)

    expect(report.overall).toBe('disconnected')
    expect(report.checks.map((check) => check.status)).toEqual([
      'unavailable',
      'unavailable',
      'unavailable',
      'unavailable',
      'unavailable',
    ])
    for (const check of report.checks) {
      expect(check.fix, check.id).toMatch(/\S/)
    }
    expect(report.checks.find((check) => check.id === 'catalog')?.label).toBe(
      'Rondo Player catalog orchestrations',
    )
    expect(report.checks.find((check) => check.id === 'databrowse')?.label).toBe(
      'Table reads and UDCs (F0005)',
    )
  })

  it('stays partial, not disconnected, when some checks ran and names a fix for the missing catalog', async () => {
    const e1: EnterpriseOne = {
      user: { userId: 'ATLAS_BA', environment: 'JDV920' },
      client: {
        invoke: async () => ({}),
        capabilities: async () => ({ capabilities: ['orchestrator'] }),
        discover: async () => [discovered('E1STACKS_ORCH_USERROLES')],
      },
    }

    const report = await runJdeSetupHealthCheck(e1)

    expect(report.overall).toBe('partial')
    const byId = new Map(report.checks.map((check) => [check.id, check]))
    expect(byId.get('capabilities')?.status).toBe('pass')
    expect(byId.get('capabilities')?.fix).toBeUndefined()
    expect(byId.get('catalog')?.status).toBe('warn')
    expect(byId.get('catalog')?.fix).toContain('docs/jde-setup-kit/')
    expect(byId.get('databrowse')?.status).toBe('unavailable')
    expect(byId.get('mediaObjects')?.status).toBe('unavailable')
  })

  it('says "Not run" for every skipped check instead of failure wording', async () => {
    const disconnected = await runJdeSetupHealthCheck({
      user: { userId: 'ATLAS_BA', environment: 'JDV920' },
      client: { invoke: async () => ({}) },
    })
    expect(disconnected.checks.map((check) => check.detail)).toEqual([
      'Not run',
      'Not run',
      'Not run',
      'Not run',
      'Not run',
    ])

    const partial = await runJdeSetupHealthCheck({
      user: { userId: 'ATLAS_BA', environment: 'JDV920' },
      client: {
        invoke: async () => ({}),
        capabilities: async () => ({ capabilities: ['orchestrator'] }),
        discover: async () => [discovered('E1STACKS_ORCH_USERROLES')],
      },
    })
    for (const check of partial.checks) {
      expect(check.detail === 'Not run', check.id).toBe(check.status === 'unavailable')
      expect(check.detail, check.id).not.toContain('cannot')
    }
  })

  it('gives a failed check a fix line and blocks the report', async () => {
    const e1: EnterpriseOne = {
      user: { userId: 'ATLAS_BA', environment: 'JDV920' },
      client: {
        invoke: async () => ({}),
        capabilities: async () => {
          throw new Error('HTTP 403 Forbidden')
        },
      },
    }

    const report = await runJdeSetupHealthCheck(e1)

    expect(report.overall).toBe('blocked')
    const capabilities = report.checks.find((check) => check.id === 'capabilities')
    expect(capabilities?.status).toBe('fail')
    expect(capabilities?.fix).toMatch(/\S/)
  })
})
