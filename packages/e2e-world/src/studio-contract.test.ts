import { afterEach, describe, expect, it } from 'vite-plus/test'

import {
  createStudioReadClient,
  createStudioWriteClient,
  STUDIO_AUTH_DEVICE,
} from '../../jde-orchestrator/src/studio.ts'
import { runStudioContractSuite } from '../../jde-orchestrator/src/testing.ts'

import { createWorld, type World } from './testing.ts'

const activeWorlds: World[] = []

afterEach(async () => {
  while (activeWorlds.length > 0) {
    const world = activeWorlds.pop()
    if (world !== undefined) {
      await world.close()
    }
  }
})

async function startWorld(): Promise<World> {
  const world = await createWorld()
  activeWorlds.push(world)
  return world
}

describe('Studio contract suite against hermetic e2e-world (bidirectional parity with live JDE)', () => {
  it('passes every read, semantic input/output, scheduler, lint, and zero-residue write check against e2e-world', async () => {
    const world = await startWorld()
    const origin = new URL(world.url('/')).origin
    const session = {
      endpoint: origin,
      token: 'world-contract-token',
      username: 'JDE_WORLD',
      environment: 'JDV920',
      role: '*ALL',
      deviceName: STUDIO_AUTH_DEVICE,
    }
    const readClient = createStudioReadClient({ session, allowInsecureHttp: true })
    const writeClient = createStudioWriteClient({ session, readClient, allowInsecureHttp: true })

    const report = await runStudioContractSuite({
      readClient,
      writeClient,
      deleteProbeUdo: async ({ omwObjectName, name, tokenProjectName }) => {
        const res = await fetch(
          world.url(`/jderest/studio/udo/delete/ORCH/${encodeURIComponent(omwObjectName)}`),
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ name, user: session.username, tokenProjectName }),
          },
        )
        expect(res.ok).toBe(true)
        await fetch(world.url('/jderest/studio/clearAllUserCaches'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: '{}',
        })
      },
    })

    expect(report.checks.filter((c) => c.status === 'fail')).toEqual([])
    expect(report.passed).toBe(true)
    expect(report.checks.map((c) => c.id)).toEqual(
      expect.arrayContaining([
        'studio-version-and-security',
        'scheduler-data-contract',
        'catalog-tree-coverage',
        'semantic-orch-inputs',
        'available-outputs-tree',
        'semantic-step-inputs',
        'dependencies-direction-contract',
        'catalog-roundtrip-and-lint',
        'write-create-server-stamps',
        'write-stale-fingerprint-conflict',
        'write-update-and-reconcile',
        'write-zero-residue',
      ]),
    )
    const provenanceIds = new Set(world.wireLog.map((e) => e.provenanceId).filter(Boolean))
    for (const expectedId of [
      'studio.version',
      'studio.action-security',
      'studio.tree-list',
      'studio.single-udo',
      'studio.dependencies',
      'studio.scheduler',
      'studio.available-outputs',
      'studio.udo.save',
    ] as const) {
      expect(provenanceIds.has(expectedId)).toBe(true)
    }
    world.assertNoViolations()
  })

  it('negative control: e2e-world enforces EnterpriseOne { genericInput } framing on getAvailableOutputs', async () => {
    const world = await startWorld()
    const badRes = await fetch(world.url('/jderest/studio/orchestrator/getAvailableOutputs'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'ORCH_CustomerLookup' }),
    })
    expect(badRes.status).toBe(500)
    const body = (await badRes.json()) as { exception?: string; message?: string }
    expect(body.exception).toBe('IllegalArgumentException')
    expect(body.message).toContain('content')
  })
})
