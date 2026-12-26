import {
  DATA_SERVICE,
  DISCOVER_SERVICE,
  executeWidget,
  FORM_SERVICE,
  WIDGET_EXECUTE_SERVICE,
} from '@tamesystems/rondo-host'
import { createFakeOrchestrationClient } from '@tamesystems/rondo-host/testing'
import type { StackSpec } from '@tamesystems/rondo-stacks'
import { describe, expect, it } from 'vite-plus/test'

import { resolveRunConnectionLabel } from './App.tsx'
import { resolveSimulatedMode } from './RunSimulatorBar.tsx'
import { createReadOnlyPreviewHost } from './studio/VisualStudio.tsx'

describe('GC-1.4: preview /widget.ais closure and honest live-vs-simulated classification', () => {
  it('defaults unknown AIS services and /widget.ais to write mode in RunSimulatorBar', () => {
    expect(
      resolveSimulatedMode({
        kind: 'service',
        target: WIDGET_EXECUTE_SERVICE,
        payload: { id: 'WGT_1' },
      }),
    ).toBe('write')
    expect(
      resolveSimulatedMode({
        kind: 'service',
        target: '/jderest/v2/custom/write.ais',
        payload: {},
      }),
    ).toBe('write')
    expect(
      resolveSimulatedMode({
        kind: 'service',
        target: FORM_SERVICE,
        payload: { formServiceAction: 'C' },
      }),
    ).toBe('write')
    expect(
      resolveSimulatedMode({
        kind: 'service',
        target: FORM_SERVICE,
        payload: { formServiceAction: 'R' },
      }),
    ).toBe('read')
    expect(
      resolveSimulatedMode({
        kind: 'service',
        target: DATA_SERVICE,
        payload: { dataServiceType: 'BROWSE' },
      }),
    ).toBe('read')
    expect(
      resolveSimulatedMode({
        kind: 'service',
        target: DATA_SERVICE,
        payload: { dataServiceType: 'MUTATE' },
      }),
    ).toBe('write')
    expect(
      resolveSimulatedMode({
        kind: 'service',
        target: DISCOVER_SERVICE,
      }),
    ).toBe('read')
  })

  it('blocks /widget.ais inside createReadOnlyPreviewHost with zero underlying calls', async () => {
    const { client, serviceCalls } = createFakeOrchestrationClient(() => ({}), {
      serviceHandler: () => ({ value: 99 }),
    })
    const spec: StackSpec = {
      version: 1,
      meta: { id: 'widget-preview-test', title: 'Widget Preview' },
      initialCard: 'main',
      initialState: {},
      orchestrations: {},
      cards: [{ id: 'main', title: 'Main', blocks: [] }],
    }
    const preview = createReadOnlyPreviewHost(
      { client, user: { userId: 'BA', environment: 'JDV920' } },
      spec,
    )
    const reply = await executeWidget(preview.client, 'WGT_MUTATING')
    expect(reply).toMatchObject({
      jde__status: 'ERROR',
      simulated: true,
      message: expect.stringMatching(/blocked \(simulated\)/i),
    })
    expect(serviceCalls).toEqual([])
  })

  it('never labels a live non-mock Run session as sample data', () => {
    expect(resolveRunConnectionLabel(false, false)).toBe('Live E1 session')
    expect(resolveRunConnectionLabel(false, true)).toBe('Live AIS')
    expect(resolveRunConnectionLabel(true, false)).toBe('Offline Sandbox · sample data')
    expect(resolveRunConnectionLabel(true, true)).toBe('Offline Sandbox · sample data')
  })
})
