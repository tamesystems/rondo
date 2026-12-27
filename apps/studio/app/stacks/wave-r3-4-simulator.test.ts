import { describe, expect, it } from 'vite-plus/test'

import { OutcomeUnknownError, type EnterpriseOne } from '@tamesystems/rondo-host'
import {
  isReadOnlyHost,
  StackSession,
  toReadOnlyClient,
  type StackSpec,
} from '@tamesystems/rondo-stacks'
import { createMemoryStackRuntimeEnv } from '../../../../packages/rondo-stacks/src/testing.ts'

import {
  defaultSimulatorConfig,
  wrapSimulatedEnterpriseOne,
  type SimulatedNetworkMode,
  type SimulatorCallTrace,
} from './RunSimulatorBar.tsx'

// An EnterpriseOne page session with no AIS service channel: table reads are refused before send.
const sessionOnly: EnterpriseOne = {
  user: { userId: 'ATLAS_BA', environment: 'JDV920' },
  client: { invoke: async () => ({ jde__status: 'SUCCESS' }) },
}
const TABLE_READ = { targetName: 'F4108', targetType: 'table', dataServiceType: 'BROWSE' }

function simulate(network: SimulatedNetworkMode, traces: SimulatorCallTrace[] = []) {
  return wrapSimulatedEnterpriseOne(
    sessionOnly,
    { ...defaultSimulatorConfig(sessionOnly), network },
    undefined,
    (trace) => traces.push(trace),
  )
}

describe('Wave R3-4 AT1: the simulator answers table reads the session cannot send', () => {
  it('returns the simulated JDE rejection for a table read instead of the "can\'t read tables" refusal', async () => {
    const traces: SimulatorCallTrace[] = []
    const reply = await toReadOnlyClient(simulate('error', traces).client).callDataService(
      TABLE_READ,
    )
    expect(reply).toMatchObject({
      status: 'ERROR',
      message: 'Simulated JDE error from /dataservice.ais (F4108).',
    })
    expect(traces.map((trace) => [trace.orchestration, trace.mode, trace.status])).toEqual([
      ['/dataservice.ais (F4108)', 'read', 'error'],
    ])
  })

  it('times out a table read as unconfirmed under the timeout simulation', async () => {
    const traces: SimulatorCallTrace[] = []
    const read = toReadOnlyClient(simulate('unknown', traces).client).callDataService(TABLE_READ)
    await expect(read).rejects.toBeInstanceOf(OutcomeUnknownError)
    await expect(read).rejects.toThrow('Simulated network timeout from /dataservice.ais (F4108).')
    expect(traces.map((trace) => trace.status)).toEqual(['unknown'])
  })

  it.each(['normal', 'dryRun', 'slow', 'empty'] as const)(
    'keeps the honest refusal under "%s", where the session itself would have to answer',
    async (network) => {
      const reads = toReadOnlyClient(simulate(network).client)
      expect(reads.hasServiceSupport).toBe(false)
      await expect(reads.callDataService(TABLE_READ)).rejects.toThrow(
        "This EnterpriseOne session can't read tables directly. Connect AIS to load live rows.",
      )
    },
  )

  it('still sends table reads through a connection that has an AIS service channel', async () => {
    const sent: string[] = []
    const live: EnterpriseOne = {
      ...sessionOnly,
      client: {
        ...sessionOnly.client,
        callAISService: async (service) => {
          sent.push(service)
          return { rows: [{ id: 1 }] }
        },
      },
    }
    const config = defaultSimulatorConfig(live)
    const wrapped = wrapSimulatedEnterpriseOne(live, { ...config, network: 'error' })
    expect(await toReadOnlyClient(wrapped.client).callDataService(TABLE_READ)).toMatchObject({
      status: 'ERROR',
    })
    expect(sent).toEqual([])
    const passthrough = wrapSimulatedEnterpriseOne(live, { ...config, userId: 'OTHER_BA' })
    expect(isReadOnlyHost(passthrough)).toBe(true)
    expect(await toReadOnlyClient(passthrough.client).callDataService(TABLE_READ)).toEqual({
      rows: [{ id: 1 }],
    })
    expect(sent).toEqual(['/dataservice.ais'])

    // Sprint 6.1 SOL-02: simulator identity override preserves ReadOnlyHost branding AND
    // STRIPPED_SHELL_CAPS so shell actions report "Blocked (simulated)" instead of missing-JAS-host
    const openMessageCenter = () => true
    const liveWithShell: EnterpriseOne = { ...live, openMessageCenter }
    const simHost = wrapSimulatedEnterpriseOne(liveWithShell, { ...config, userId: 'OTHER_BA' })
    expect(isReadOnlyHost(simHost)).toBe(true)
    expect(simHost.openMessageCenter).toBeUndefined()
    const previewEnv = createMemoryStackRuntimeEnv('https://ais.local/jderest', {
      effectMode: 'preview',
    })
    const shellSpec: StackSpec = {
      version: 1,
      meta: { id: 'sim-shell-cap-test', title: 'Sim Shell Cap Test' },
      initialCard: 'main',
      initialState: {},
      orchestrations: {},
      cards: [{ id: 'main', title: 'Main', blocks: [] }],
    }
    const simSession = new StackSession(() => {}, previewEnv)
    simSession.sync(shellSpec, simHost)
    await simSession.runActions([{ type: 'openMessageCenter' }])
    expect(simSession.snapshot.notice?.guidance).toMatch(/blocked \(simulated\)/i)
    simSession.dispose()
  })
})

describe('Wave R3-4 AT1: simulated replies name the binding label, not the orchestration ID', () => {
  const bindings: StackSpec['orchestrations'] = {
    updateRecord: {
      name: 'ORCH_UPDATE_RECORD',
      label: 'Update record',
      mode: 'mutation',
      inputFormat: 'inputs',
    },
  }
  function simulateBound(network: SimulatedNetworkMode, traces: SimulatorCallTrace[] = []) {
    return wrapSimulatedEnterpriseOne(
      sessionOnly,
      { ...defaultSimulatorConfig(sessionOnly), network },
      new Set(['ORCH_UPDATE_RECORD']),
      (trace) => traces.push(trace),
      bindings,
    )
  }

  it('says "Simulated network timeout from Update record." and keeps the ID on the trace', async () => {
    const traces: SimulatorCallTrace[] = []
    const failure = await simulateBound('unknown', traces)
      .client.invoke('ORCH_UPDATE_RECORD', {})
      .then(
        () => undefined,
        (caught: unknown) => caught,
      )
    expect(failure).toBeInstanceOf(OutcomeUnknownError)
    expect((failure as Error).message).toBe('Simulated network timeout from Update record.')
    // The call log still matches the trace to its binding by orchestration name.
    expect(traces.map((trace) => [trace.orchestration, trace.mode, trace.errorMessage])).toEqual([
      ['ORCH_UPDATE_RECORD', 'write', 'Simulated network timeout from Update record.'],
    ])
  })

  it('names the label in a simulated rejection and in a blocked dry-run write', async () => {
    const rejected = await simulateBound('error').client.invoke('ORCH_UPDATE_RECORD', {})
    expect(rejected).toMatchObject({
      message: 'Simulated JDE error from Update record.',
      sysErrors: [{ TITLE: 'Simulated failure', DESC: 'Rejected Update record for testing.' }],
    })
    const blocked = await simulateBound('dryRun').client.invoke('ORCH_UPDATE_RECORD', {})
    expect(blocked).toMatchObject({
      orchestration: 'ORCH_UPDATE_RECORD',
      message: 'Dry-run simulated Update record (no live JD Edwards write was sent).',
    })
  })

  it('falls back to the orchestration name for a call no binding describes', async () => {
    await expect(simulateBound('unknown').client.invoke('ORCH_OTHER', {})).rejects.toThrow(
      'Simulated network timeout from ORCH_OTHER.',
    )
  })
})
