import { AisSessionExpiredError, OutcomeUnknownError } from '@tamesystems/jde-ais'
import { describe, expect, it, vi } from 'vite-plus/test'

import {
  computeSourceFingerprint,
  parseOrchestrationMetadata,
  serializeOrchestrationMetadata,
} from './graph-ir.ts'
import {
  assertOutgoingMetaDataSafe,
  createOfflineStudioWriteClient,
  createStudioWriteClient,
  type StudioWriteClientOptions,
  type StudioWriteClient,
  isAllowedStudioWritePath,
  isLiveExecutionAllowedEnvironment,
  isWriteAllowedEnvironment,
  reconcileAmbiguousStudioWrite,
  StudioConflictError,
  type StudioReadClient,
} from './studio.ts'
import { MASKED_SERVER_SECRET_LABEL } from './wire-patch.ts'

function readMetadata(metaData: Record<string, unknown>): Pick<StudioReadClient, 'getSingleUdo'> {
  return {
    async getSingleUdo(udoType, omwObjectName) {
      return {
        udoType,
        omwObjectName,
        name: 'Example',
        description: '',
        productCode: '',
        lifecycle: 'personal',
        metaData,
        rawEnvelope: {},
      }
    },
  }
}

describe('Gate 3 Orchestrator Studio write adapter & Oracle 9.2.26.2 wire contracts', () => {
  it.each([
    [15, 'not_committed'],
    [30, 'committed'],
    [45, 'diverged'],
  ] as const)(
    'reconciles the intended schedule against a server interval of %i',
    async (interval, status) => {
      const baseline = { name: 'Example', interval: 15, intervalType: 'Minutes' }
      const intended = { ...baseline, interval: 30 }
      const doc = parseOrchestrationMetadata(baseline, { omwObjectName: 'SCH_1' })
      const read = readMetadata({ ...baseline, interval })
      const result = await reconcileAmbiguousStudioWrite(read, 'SCHEDULE', 'SCH_1', doc, intended)
      expect(result.status).toBe(status)
      const editedDoc = { ...doc, rawSnapshot: intended }
      const implicit = await reconcileAmbiguousStudioWrite(read, 'SCHEDULE', 'SCH_1', editedDoc)
      // An edited snapshot alone no longer proves the pre-save wire.
      expect(implicit.status).toBe('diverged')
    },
  )

  it('requires exact evidence for a transformation edit outside the orchestration summary', async () => {
    const baseline = {
      name: 'Example',
      orchestrationSteps: [
        {
          name: 'Lookup',
          type: 'ServiceRequest',
          subType: 'DATA_REQUEST',
          transformations: [{ input: 'Before', output: 'Item' }],
        },
      ],
    }
    const doc = parseOrchestrationMetadata(baseline, { omwObjectName: 'ORC_1' })
    const edited = {
      ...doc,
      steps: doc.steps.map((step) => ({
        ...step,
        transformations: step.transformations.map((t) => ({ ...t, source: 'After' })),
      })),
    }
    const intended = serializeOrchestrationMetadata(edited)
    expect(intended).not.toEqual(baseline)
    const reconcile = (server: Record<string, unknown>) =>
      reconcileAmbiguousStudioWrite(readMetadata(server), 'ORCH', 'ORC_1', edited)
    expect((await reconcile(baseline)).status).toBe('not_committed')
    expect((await reconcile(intended)).status).toBe('committed')
    expect((await reconcile({ ...baseline, updateTime: 42 })).status).toBe('diverged')
  })

  it('does not accept the intended payload from a different server object', async () => {
    const doc = parseOrchestrationMetadata(
      { name: 'Example', interval: 15 },
      { omwObjectName: 'SCH_1' },
    )
    const intended = { name: 'Example', interval: 30 }
    const read = readMetadata(intended)
    const result = await reconcileAmbiguousStudioWrite(
      { getSingleUdo: (type) => read.getSingleUdo(type, 'SCH_2') },
      'SCHEDULE',
      'SCH_1',
      doc,
      intended,
    )
    expect(result.status).toBe('diverged')
  })

  it('preserves Jackson polymorphic ServiceRequest wire type and shortDesc on round-trip', () => {
    const rawMeta: Readonly<Record<string, unknown>> = {
      omwObjectName: 'ORC_2104140001JDE',
      studioVersion: '9.2.26.2',
      name: 'Automated Package Build',
      shortDesc: 'Automate the Package Build Process',
      productCode: '99TS',
      updateTime: 1619546668832,
      inputTypes: [{ name: 'Package_Name', type: 'String', required: false }],
      orchestrationSteps: [
        {
          id: 'step_1',
          name: 'OpenP9621',
          type: 'ServiceRequest',
          subType: 'FormRequest',
          udoName: 'SREQ_P9621',
        },
      ],
    }

    const parsed = parseOrchestrationMetadata(rawMeta, {
      omwObjectName: 'ORC_2104140001JDE',
      lifecycle: 'shared',
    })
    expect(parsed.description).toBe('Automate the Package Build Process')
    expect(parsed.steps[0]?.type).toBe('FormRequest')

    const serialized = serializeOrchestrationMetadata({
      ...parsed,
      description: 'Updated Short Desc',
    })
    expect(serialized['shortDesc']).toBe('Updated Short Desc')
    const steps = serialized['orchestrationSteps'] as readonly Record<string, unknown>[]
    expect(steps[0]?.['type']).toBe('ServiceRequest')
    expect(steps[0]?.['subType']).toBe('FormRequest')
    expect(steps[0]?.['_jdeWireType']).toBeUndefined()
    expect(steps[0]?.['_jdeWireSubType']).toBeUndefined()
  })

  it('reconciles committed vs diverged even when Oracle stamps a new updateTime on save', async () => {
    const baselineMeta: Readonly<Record<string, unknown>> = {
      name: 'ZZ_PROBE',
      shortDesc: 'Initial description',
      updateTime: 1000,
      inputTypes: [{ name: 'Key', type: 'String' }],
      orchestrationSteps: [],
    }
    const baselineDoc = parseOrchestrationMetadata(baselineMeta, {
      omwObjectName: 'ORC_PROBE',
      productCode: '55',
      lifecycle: 'personal',
    })
    const editedDoc = {
      ...baselineDoc,
      description: 'Updated description',
    }
    const serverAfterSave: Readonly<Record<string, unknown>> = {
      ...baselineMeta,
      shortDesc: 'Updated description',
      updateTime: 999999999,
    }

    const stubRead = {
      async getSingleUdo() {
        return {
          omwObjectName: 'ORC_PROBE',
          name: 'ZZ_PROBE',
          description: 'Updated description',
          productCode: '55',
          udoType: 'ORCH' as const,
          lifecycle: 'personal' as const,
          metaData: serverAfterSave,
          rawEnvelope: {},
        }
      },
    }

    const committed = await reconcileAmbiguousStudioWrite(stubRead, 'ORCH', 'ORC_PROBE', editedDoc)
    expect(committed.status).toBe('committed')

    const diverged = await reconcileAmbiguousStudioWrite(stubRead, 'ORCH', 'ORC_PROBE', baselineDoc)
    expect(diverged.status).toBe('diverged')
  })

  it('accepts Oracle 9.2.26.2 server stamps on create (omwObjectName, studioVersion, productCode, updateTime) while rejecting mismatched stamps', async () => {
    const newDoc = parseOrchestrationMetadata(
      {
        omwObjectName: '',
        name: 'ZZ_LIVE_STAMP',
        shortDesc: 'Initial',
        studioVersion: '9.2.5.3',
        productCode: '99TS',
        updateTime: 1000,
        orchestrationSteps: [],
      },
      {
        omwObjectName: '',
        name: 'ZZ_LIVE_STAMP',
        description: 'Initial',
        productCode: '55',
        category: '',
        lifecycle: 'personal',
      },
    )
    let serverMeta: Record<string, unknown> = {
      omwObjectName: 'ORC_2612250001CUST',
      name: 'ZZ_LIVE_STAMP',
      shortDesc: 'Initial',
      studioVersion: '9.2.26.2',
      productCode: '55',
      updateTime: 1798216560673,
      orchestrationSteps: [],
    }
    const stubRead: StudioWriteClientOptions['readClient'] = {
      ...reader,
      async getSingleUdo(udoType, id) {
        return {
          udoType,
          omwObjectName: id,
          name: 'ZZ_LIVE_STAMP',
          description: 'Initial',
          productCode: '55',
          category: '',
          lifecycle: 'personal',
          metaData: serverMeta,
          rawEnvelope: {},
        }
      },
    }
    const writer = createStudioWriteClient({
      session,
      readClient: stubRead,
      fetch: async () =>
        ({
          ok: true,
          status: 200,
          headers: { get: () => 'application/json' },
          async text() {
            return JSON.stringify({ omwObjectName: 'ORC_2612250001CUST' })
          },
        }) as unknown as Response,
    })

    const saved = await writer.saveUdo('ORCH', newDoc)
    expect(saved.omwObjectName).toBe('ORC_2612250001CUST')
    expect(saved.newFingerprint).toBe(computeSourceFingerprint(serverMeta))

    // Negative control: server returning a different productCode than submitted must fail closed.
    serverMeta = { ...serverMeta, productCode: '56' }
    await expect(writer.saveUdo('ORCH', newDoc)).rejects.toBeInstanceOf(OutcomeUnknownError)
  })

  it('enforces environment guard, path allowlist, and optimistic fingerprint conflict', async () => {
    expect(isWriteAllowedEnvironment('JDV920')).toBe(true)
    expect(isWriteAllowedEnvironment(' ', { allowedEnvironmentPattern: /.*/ })).toBe(false)
    expect(isWriteAllowedEnvironment('', { allowNonDevEnvironments: true })).toBe(false)
    expect(isWriteAllowedEnvironment('JPD920')).toBe(false)
    expect(isWriteAllowedEnvironment('JPY920')).toBe(false)
    expect(isLiveExecutionAllowedEnvironment('JDV920')).toBe(true)
    expect(isLiveExecutionAllowedEnvironment('')).toBe(false)
    expect(isLiveExecutionAllowedEnvironment('JPD920', { allowNonDevEnvironments: true })).toBe(
      false,
    )
    expect(isLiveExecutionAllowedEnvironment('JPY920', { allowNonDevEnvironments: true })).toBe(
      false,
    )
    expect(isLiveExecutionAllowedEnvironment('JPD920', { allowedEnvironmentPattern: /.*/ })).toBe(
      false,
    )
    expect(
      isLiveExecutionAllowedEnvironment('JPD920', { allowLiveExecutionEnvironments: ['JPY920'] }),
    ).toBe(false)
    expect(
      isLiveExecutionAllowedEnvironment('JPY920', { allowLiveExecutionEnvironments: ['jpy920'] }),
    ).toBe(true)
    expect(
      isLiveExecutionAllowedEnvironment('JPD920', { allowLiveExecutionEnvironments: ['JPD920'] }),
    ).toBe(true)
    expect(isAllowedStudioWritePath('/jderest/studio/udo/save/ORCH')).toBe(true)
    expect(isAllowedStudioWritePath('/jderest/studio/udo/save/../delete/ORCH')).toBe(false)

    const writer = createOfflineStudioWriteClient('JDV920')
    const doc = parseOrchestrationMetadata(
      { name: 'ORCH_TEST', shortDesc: 'v1', orchestrationSteps: [] },
      { omwObjectName: 'ORC_1', lifecycle: 'personal' },
    )
    const saved = await writer.saveUdo('ORCH', doc)
    expect(saved.newFingerprint).not.toBe('')

    await expect(
      writer.saveUdo('ORCH', { ...doc, sourceFingerprint: 'stale-fp' }),
    ).rejects.toBeInstanceOf(StudioConflictError)
  })
})

const session = {
  endpoint: '/',
  token: 'TOK',
  username: 'JDE',
  environment: 'JDV920',
  role: '*ALL',
}
const base = { name: 'A', shortDesc: 'old', stateful: false, updateTime: 1 }
const a = parseOrchestrationMetadata(base, { omwObjectName: 'A', productCode: '55' })
const copy = {
  sourceOmwObjectName: 'A',
  newName: 'B',
  description: 'copy',
  productCode: '55',
  udoType: 'ORCH',
  doc: a,
} as const
const reader: StudioWriteClientOptions['readClient'] = {
  async getActionSecurity(udoType) {
    return {
      udoType,
      objectTypeEnabled: true,
      createAuthority: true,
      reserveAuthority: true,
      publishAuthority: true,
    }
  },
  async getSingleUdo(udoType, omwObjectName) {
    return {
      udoType,
      omwObjectName,
      name: 'A',
      description: 'old',
      productCode: '55',
      lifecycle: 'personal',
      metaData: base,
      rawEnvelope: {},
    }
  },
}

function writer(
  fetch: StudioWriteClientOptions['fetch'],
  overrides: Partial<StudioWriteClientOptions> = {},
) {
  return createStudioWriteClient({ session, readClient: reader, fetch, ...overrides })
}

describe('Studio save baselines', () => {
  it.each([
    ['new', false, 'diverged'],
    ['old', true, 'diverged'],
    ['new', true, 'committed'],
    ['old', false, 'not_committed'],
  ] as const)(
    'compares the complete wire for shortDesc=%s and stateful=%s',
    async (shortDesc, stateful, status) => {
      const baseline = { name: 'A', shortDesc: 'old', stateful: false }
      const doc = parseOrchestrationMetadata(baseline, { omwObjectName: 'A', productCode: '55' })
      const read = {
        async getSingleUdo() {
          return {
            ...(await reader.getSingleUdo('ORCH', 'A')),
            description: shortDesc,
            metaData: { name: 'A', shortDesc, stateful },
          }
        },
      }
      const result = await reconcileAmbiguousStudioWrite(read, 'ORCH', 'A', {
        ...doc,
        description: 'new',
        stateful: true,
      })
      expect(result.status).toBe(status)
    },
  )

  it.each([
    ['Old', 'New', 'not_committed'],
    ['New', 'New', 'committed'],
    ['Other', 'New', 'diverged'],
    ['Old', 'Old', 'diverged'],
  ] as const)(
    'checks schedule description %s against intent %s',
    async (description, intended, status) => {
      const metaData = { interval: 15 }
      const doc = parseOrchestrationMetadata(metaData, {
        omwObjectName: 'A',
        description: 'Old',
        productCode: '55',
      })
      const read = {
        async getSingleUdo() {
          return { ...(await reader.getSingleUdo('SCHEDULE', 'A')), description, metaData }
        },
      }
      const result = await reconcileAmbiguousStudioWrite(read, 'SCHEDULE', 'A', {
        ...doc,
        description: intended,
      })
      expect(result.status).toBe(status)
      if (status === 'diverged') {
        expect(result.detail).toBe(
          'Studio could not confirm the save. Reload and compare the changes before retrying.',
        )
      }
    },
  )

  it.each([
    { omwObjectName: 'B' },
    { udoType: 'SREQ' },
    { category: 'other' },
    { name: 'B' },
    { description: 'other' },
    { productCode: '42' },
  ])('blocks a save when only the preflight envelope differs by %j', async (change) => {
    const live = await reader.getSingleUdo('ORCH', 'A')
    const readClient = {
      ...reader,
      async getSingleUdo() {
        return { ...live, ...change }
      },
    }
    const fetch = vi.fn(async () => Response.json({ success: true }))
    await expect(writer(fetch, { readClient }).saveUdo('ORCH', a)).rejects.toMatchObject({
      name: 'StudioConflictError',
      message:
        'Studio returned a different object or changed fields for A. Refresh and review changes before retrying.',
    })
    expect(fetch).not.toHaveBeenCalled()
  })

  it('does not ignore nested stamps, opaque data, or a stale envelope on a stamped save', async () => {
    const doc = { ...a, category: 'new' }
    const intended = { ...base, vendor: { updateTime: 5, enabled: true } }
    const live = await reader.getSingleUdo('ORCH', 'A')
    const reconcile = (category: string, vendor: Record<string, unknown>) =>
      reconcileAmbiguousStudioWrite(
        {
          async getSingleUdo() {
            return { ...live, category, metaData: { ...base, updateTime: 2, vendor } }
          },
        },
        'ORCH',
        'A',
        doc,
        intended,
      )
    expect((await reconcile('new', { enabled: true, updateTime: 5 })).status).toBe('committed')
    expect((await reconcile('', intended.vendor)).status).toBe('diverged')
    expect((await reconcile('new', { ...intended.vendor, updateTime: 6 })).status).toBe('diverged')
    expect((await reconcile('new', { ...intended.vendor, enabled: false })).status).toBe('diverged')
  })

  it('checks the original catalog fields before submitting an envelope edit', async () => {
    const metaData = { interval: 15 }
    const doc = parseOrchestrationMetadata(metaData, {
      omwObjectName: 'A',
      productCode: '55',
      description: 'old',
      category: 'one',
    })
    const live = await reader.getSingleUdo('SCHEDULE', 'A')
    let category = 'one'
    const readClient = {
      ...reader,
      async getSingleUdo() {
        return { ...live, metaData, category }
      },
    }
    const client = writer(
      async (_url, init) => {
        const body = JSON.parse(String(init?.body)) as { category: string }
        category = body.category
        return Response.json({ success: true })
      },
      { readClient },
    )
    await client.saveUdo('SCHEDULE', { ...doc, category: 'two' })
    expect(category).toBe('two')
  })

  it.each(['unreadable', 'object', 'type', 'envelope', 'metadata'])(
    'keeps a mismatched or unavailable post-save read uncertain (%s)',
    async (scenario) => {
      const live = await reader.getSingleUdo('ORCH', 'A')
      const fetch = vi.fn(async () => Response.json({ success: true }))
      const readClient = {
        ...reader,
        async getSingleUdo() {
          if (!fetch.mock.calls.length) {
            return live
          }
          if (scenario === 'unreadable') {
            throw new Error('offline')
          }
          return {
            ...live,
            omwObjectName: scenario === 'object' ? 'B' : 'A',
            udoType: scenario === 'type' ? 'SREQ' : 'ORCH',
            category: scenario === 'envelope' ? 'other' : '',
            metaData: { ...base, stateful: scenario === 'metadata' },
          }
        },
      }
      await expect(writer(fetch, { readClient }).saveUdo('ORCH', a)).rejects.toMatchObject({
        name: 'OutcomeUnknownError',
        message:
          scenario === 'unreadable'
            ? 'Could not read the saved object. Check JD Edwards before retrying.'
            : 'The saved object differs from the submission. Reload and review the changes before retrying.',
      })
      expect(fetch).toHaveBeenCalledOnce()
    },
  )

  it('uses the observed updateTime for two consecutive saves', async () => {
    const live = { ...(await reader.getSingleUdo('ORCH', 'A')) }
    const readClient = {
      ...reader,
      async getSingleUdo() {
        return live
      },
    }
    let stamp = 1
    const client = writer(
      async (_url, init) => {
        const body = JSON.parse(String(init?.body)) as { metaData: string }
        const submitted = JSON.parse(body.metaData) as Record<string, unknown>
        live.metaData = { ...submitted, updateTime: ++stamp }
        return Response.json({ success: true })
      },
      { readClient },
    )
    const first = await client.saveUdo('ORCH', a)
    const second = await client.saveUdo('ORCH', {
      ...a,
      sourceFingerprint: first.newFingerprint,
      stateful: true,
    })
    expect(first.newFingerprint).toBe(computeSourceFingerprint({ ...base, updateTime: 2 }))
    expect(second.newFingerprint).toBe(
      computeSourceFingerprint({ ...base, stateful: true, updateTime: 3 }),
    )
  })
})

describe('Live Studio write evidence', () => {
  it.each(['fetch', 'text', '503 text'])(
    'keeps a lost %s uncertain after one dispatch',
    async (failure) => {
      const lost = async (): Promise<never> => {
        throw new TypeError('connection lost')
      }
      const fetch = vi.fn(async () =>
        failure === 'fetch'
          ? lost()
          : {
              status: failure === 'text' ? 200 : 503,
              ok: failure === 'text',
              headers: new Headers(),
              text: lost,
            },
      )
      await expect(writer(fetch).saveUdo('ORCH', a)).rejects.toBeInstanceOf(OutcomeUnknownError)
      expect(fetch).toHaveBeenCalledTimes(1)
    },
  )

  it.each([401, 444])(
    'reports HTTP %i before reading the body even if the observer throws',
    async (status) => {
      const text = vi.fn(async () => {
        if (status === 444) {
          throw new Error('lost')
        }
        return ''
      })
      const onSessionExpired = vi.fn(() => {
        throw new Error('observer')
      })
      const client = writer(async () => ({ status, ok: false, headers: new Headers(), text }), {
        onSessionExpired,
      })
      await expect(client.saveUdo('ORCH', a)).rejects.toMatchObject({
        name: 'AisSessionExpiredError',
        status,
        dispatch: 'not-sent',
      })
      expect(text).not.toHaveBeenCalled()
      expect(onSessionExpired).toHaveBeenCalledWith(expect.any(AisSessionExpiredError))
    },
  )

  it('reports invalid-token replies separately from sent write uncertainty', async () => {
    const onSessionExpired = vi.fn(() => {
      throw new Error('observer')
    })
    const client = writer(async () => Response.json({ message: 'Invalid token' }), {
      onSessionExpired,
    })
    await expect(client.saveUdo('ORCH', a)).rejects.toMatchObject({
      name: 'OutcomeUnknownError',
      cause: expect.objectContaining({ dispatch: 'sent' }),
    })
    expect(onSessionExpired).toHaveBeenCalledWith(expect.any(AisSessionExpiredError))
  })

  it.each(['save fetch', 'save body', 'export fetch', 'export body'])(
    'bounds a non-cooperative %s',
    async (scenario) => {
      vi.useFakeTimers()
      try {
        const stall = () => new Promise<never>(() => {})
        const fetch = vi.fn(async () =>
          scenario.endsWith('fetch')
            ? stall()
            : { status: 200, ok: true, headers: new Headers(), text: stall, arrayBuffer: stall },
        )
        const client = writer(fetch, { timeoutMs: 10 })
        const rejected = vi.fn()
        const operation = scenario.startsWith('save')
          ? client.saveUdo('ORCH', a)
          : client.exportUdoZip(['A'], true)
        void operation.catch(rejected)
        await vi.advanceTimersByTimeAsync(10)
        expect(fetch).toHaveBeenCalledTimes(1)
        expect(rejected).toHaveBeenCalledWith(expect.any(OutcomeUnknownError))
      } finally {
        vi.useRealTimers()
      }
    },
  )

  const mutations: Record<string, (client: StudioWriteClient) => Promise<unknown>> = {
    reserve: (c) => c.reserveUdo('ORCH', a),
    unreserve: (c) => c.unreserveUdo('ORCH', a),
    publish: (c) => c.requestPublish('ORCH', a, 'approve'),
    update: (c) => c.updateNote('ORCH', 'A', 'note'),
    delete: (c) => c.deleteNote('ORCH', 'A'),
    stage: (c) => c.stageImportFile('a.zip', 'uid', 'data'),
    commit: (c) => c.commitStagedImport('uid', ['A']),
  }
  it.each(Object.entries(mutations))('requires positive evidence for %s', async (_name, run) => {
    for (const reply of [
      { success: false, errors: ['invalid'] },
      '',
      'bad json',
      { success: true, warnings: ['partial'] },
      { activeObject: { processing: true } },
    ]) {
      await expect(
        run(
          writer(async () =>
            typeof reply === 'string' ? new Response(reply) : Response.json(reply),
          ),
        ),
      ).rejects.toBeInstanceOf(OutcomeUnknownError)
    }
  })

  it('does not invent a note identity or accept different note text', async () => {
    const client = writer(async () => Response.json({ success: true }))
    await expect(client.updateNote('ORCH', 'A', 'new')).rejects.toBeInstanceOf(OutcomeUnknownError)
    const stale = writer(async () => Response.json({ success: true, noteId: 'n1', text: 'old' }))
    await expect(stale.updateNote('ORCH', 'A', 'new')).rejects.toBeInstanceOf(OutcomeUnknownError)
  })

  it.each([
    { fileList: ['A', 'A'] },
    { fileList: ['A', 'B'], uploadComplete: false },
    { fileList: ['A', 'B'], uniqueId: 'other' },
  ])('rejects an inconsistent import reply %j', async (reply) => {
    const client = writer(async () => Response.json(reply))
    await expect(client.commitStagedImport('uid', ['A', 'B'])).rejects.toBeInstanceOf(
      OutcomeUnknownError,
    )
  })

  it('accepts confirmed lifecycle, note and import replies', async () => {
    const client = writer(async (path) => {
      if (path.includes('importexport')) {
        return Response.json({ uploadComplete: true, fileList: ['A'] })
      }
      if (path.includes('updatenote')) {
        return Response.json({ success: true, noteId: 'n1', noteSequence: 4, note: 'note' })
      }
      return Response.json({ success: true, omwObjectName: 'A' })
    })
    await expect(client.reserveUdo('ORCH', a)).resolves.toMatchObject({ lifecycle: 'reserved' })
    await expect(client.unreserveUdo('ORCH', a)).resolves.toMatchObject({ lifecycle: 'personal' })
    await expect(client.requestPublish('ORCH', a, 'approve')).resolves.toMatchObject({
      lifecycle: 'pendingApproval',
    })
    await expect(client.updateNote('ORCH', 'A', 'note')).resolves.toMatchObject({
      text: 'note',
      noteId: 'n1',
      noteSequence: 4,
    })
    await expect(client.deleteNote('ORCH', 'A')).resolves.toBeUndefined()
    await expect(client.stageImportFile('a.zip', 'uid', 'data')).resolves.toEqual({
      uniqueId: 'uid',
      uploadComplete: true,
      fileList: ['A'],
    })
    await expect(client.commitStagedImport('uid', ['A'])).resolves.toEqual(['A'])
  })

  it('rejects evidence for a different operation, object, sequence or file', async () => {
    const client = writer(async () =>
      Response.json({
        success: true,
        activeObject: { omwObjectName: 'A', group: 'Personal' },
        noteSequence: 3,
        fileList: ['B'],
      }),
    )
    await expect(client.reserveUdo('ORCH', a)).rejects.toBeInstanceOf(OutcomeUnknownError)
    await expect(client.unreserveUdo('ORCH', { ...a, omwObjectName: 'B' })).rejects.toBeInstanceOf(
      OutcomeUnknownError,
    )
    await expect(client.requestPublish('ORCH', a, 'approve')).rejects.toBeInstanceOf(
      OutcomeUnknownError,
    )
    await expect(client.deleteNote('ORCH', 'A', { noteSequence: 4 })).rejects.toBeInstanceOf(
      OutcomeUnknownError,
    )
    await expect(client.stageImportFile('a.zip', 'uid', 'data')).rejects.toBeInstanceOf(
      OutcomeUnknownError,
    )
    await expect(client.commitStagedImport('uid', ['A'])).rejects.toBeInstanceOf(
      OutcomeUnknownError,
    )
  })

  it.each([
    { success: false, activeObject: { omwObjectName: 'A' } },
    { success: true, activeObject: { omwObjectName: 'A' } },
    { omwObjectName: 'C', activeObject: { omwObjectName: 'B' } },
    { omwObjectName: 'B', warnings: ['partial'] },
  ])('does not confirm a contradictory copy %j', async (reply) => {
    await expect(writer(async () => Response.json(reply)).saveAsUdo(copy)).rejects.toBeInstanceOf(
      OutcomeUnknownError,
    )
  })
  it('retains the outer copy ID with an empty activeObject', async () => {
    const metaData = { ...base, name: 'B', shortDesc: 'copy', updateTime: 2 }
    const readClient: StudioWriteClientOptions['readClient'] = {
      ...reader,
      async getSingleUdo(type, id) {
        return {
          ...(await reader.getSingleUdo(type, id)),
          name: 'B',
          description: 'copy',
          metaData,
        }
      },
    }
    await expect(
      writer(async () => Response.json({ omwObjectName: 'B', activeObject: {} }), {
        readClient,
      }).saveAsUdo(copy),
    ).resolves.toMatchObject({
      omwObjectName: 'B',
      newFingerprint: computeSourceFingerprint(metaData),
    })
  })

  it.each([
    ['ORCH', { orchestrationSteps: [{ type: ' Rule ' }, null] }],
    ['ORCH', { orchestrationSteps: [null] }],
    ['ORCH', { steps: [{ type: ' Rule ' }] }],
    ['ORCH', { steps: [{ type: 'Rule', trueActions: {} }] }],
    ['ORCH', { orchestrationSteps: {} }],
    ['SREQ', { steps: [{ type: 'Rule' }] }],
  ] as const)(
    'refuses malformed or misplaced %s steps %j before dispatch',
    async (udoType, metaData) => {
      const fetch = vi.fn(async () => Response.json({ success: true }))
      await expect(writer(fetch).saveUdo(udoType, a, undefined, { metaData })).rejects.toThrow(
        /Refused to save/,
      )
      expect(fetch).not.toHaveBeenCalled()
    },
  )

  it('validates serialized branches and leaves component-specific steps alone', async () => {
    const fetch = vi.fn(async () => Response.json({ success: true }))
    const metaData = { steps: [{ type: 'component' }] }
    const readClient = {
      ...reader,
      async getSingleUdo() {
        return {
          ...(await reader.getSingleUdo('SREQ', 'A')),
          metaData: fetch.mock.calls.length ? metaData : base,
        }
      },
    }
    const client = writer(fetch, { readClient })
    const hidden = { type: 'Rule', toJSON: () => ({ type: 'Rule', falseActions: [null] }) }
    await expect(client.saveAsUdo({ ...copy, metaData: { steps: [hidden] } })).rejects.toThrow(
      /Refused to save/,
    )
    await expect(
      client.saveUdo('ORCH', a, undefined, { metaData: { value: 1n } }),
    ).rejects.toBeInstanceOf(TypeError)
    expect(fetch).not.toHaveBeenCalled()
    await expect(client.saveUdo('SREQ', a, undefined, { metaData })).resolves.toMatchObject({
      omwObjectName: 'A',
    })
  })

  it('checks export expiry before reading bytes and accepts a ZIP signature', async () => {
    const onSessionExpired = vi.fn()
    const arrayBuffer = vi.fn(async () => new ArrayBuffer(0))
    const expired = writer(
      async () => ({
        status: 401,
        ok: false,
        headers: new Headers(),
        text: async () => '',
        arrayBuffer,
      }),
      { onSessionExpired },
    )
    await expect(expired.exportUdoZip(['A'], true)).rejects.toBeInstanceOf(AisSessionExpiredError)
    expect(arrayBuffer).not.toHaveBeenCalled()
    expect(onSessionExpired).toHaveBeenCalledOnce()
    const bytes = new Uint8Array([0x50, 0x4b, 3, 4])
    await expect(
      writer(async () => new Response(bytes)).exportUdoZip(['A'], true),
    ).resolves.toEqual(bytes)
  })

  it('reports an expired session in a binary export envelope', async () => {
    const onSessionExpired = vi.fn()
    const client = writer(
      async () =>
        new Response('  {"code":"SESSION_EXPIRED"}', {
          headers: { 'Content-Type': 'application/octet-stream' },
        }),
      { onSessionExpired },
    )
    await expect(client.exportUdoZip(['A'], true)).rejects.toBeInstanceOf(AisSessionExpiredError)
    expect(onSessionExpired).toHaveBeenCalledOnce()
  })

  it('rejects JSON business errors served as binary ZIP files', async () => {
    const client = writer(
      async () =>
        new Response('{"error":"invalid"}', {
          headers: { 'Content-Type': 'application/octet-stream' },
        }),
    )
    await expect(client.exportUdoZip(['A'], true)).rejects.toThrow(/ZIP/)
  })
  it('marks JSON writes and binary exports as Studio requests', async () => {
    const sent: unknown[] = []
    const client = writer(async (url, init) => {
      sent.push(init?.headers)
      return url.includes('/importexport/export/')
        ? new Response(new Uint8Array([0x50, 0x4b, 3, 4]))
        : Response.json({ success: true })
    })
    await client.reserveUdo('ORCH', a)
    await client.exportUdoZip(['A'], true)
    expect(sent).toHaveLength(2)
    for (const headers of sent) {
      expect(headers).toMatchObject({ 'X-Rondo-Studio-Request': '1' })
    }
    const directSent: unknown[] = []
    const directClient = createStudioWriteClient({
      readClient: reader,
      session: {
        endpoint: 'https://ais.example.com/jderest',
        token: 'tok',
        username: 'JDE_DEV',
        environment: 'JDV920',
        role: '*ALL',
      },
      fetch: async (_url, init) => {
        directSent.push(init?.headers)
        return Response.json({ success: true })
      },
    })
    await directClient.reserveUdo('ORCH', a)
    expect(directSent).toHaveLength(1)
    expect(directSent[0]).not.toHaveProperty('X-Rondo-Studio-Request')
  })
  it('honors an explicit ban on relative mounts', () => {
    expect(() => writer(undefined, { allowRelative: false })).toThrow()
  })
  it('joins a root mount with one slash', async () => {
    const fetch = vi.fn(async () => Response.json({ success: true }))
    await writer(fetch).saveUdo('ORCH', a)
    expect(fetch).toHaveBeenCalledWith('/jderest/studio/udo/save/ORCH', expect.anything())
  })
  it.each([/^JDV/g, /^JDV/y])(
    'does not advance the environment policy %s',
    async (allowedEnvironmentPattern) => {
      const client = writer(async () => Response.json({ success: true }), {
        policy: { allowedEnvironmentPattern },
      })
      expect(client.canWriteInEnvironment).toBe(true)
      await expect(client.reserveUdo('ORCH', a)).resolves.toMatchObject({ lifecycle: 'reserved' })
      expect(allowedEnvironmentPattern.lastIndex).toBe(0)
    },
  )
})

describe('Offline Studio sandbox', () => {
  const revision = { ...a, description: 'B' }

  it('keeps the saved revision across a stale reservation', async () => {
    const client = createOfflineStudioWriteClient()
    const saved = await client.saveUdo('ORCH', revision)
    const reserved = await client.reserveUdo('ORCH', a)
    await expect(
      client.saveUdo('ORCH', { ...a, sourceFingerprint: reserved.newFingerprint }),
    ).rejects.toMatchObject({
      name: 'StudioConflictError',
      actualFingerprint: saved.newFingerprint,
      serverDoc: { description: 'B', lifecycle: 'reserved' },
    })
  })

  it('reports the saved document on conflict and rejects stale publication before adding a note', async () => {
    const client = createOfflineStudioWriteClient()
    const saved = await client.saveUdo('ORCH', revision)
    const conflict = {
      name: 'StudioConflictError',
      expectedFingerprint: a.sourceFingerprint,
      actualFingerprint: saved.newFingerprint,
      serverDoc: {
        omwObjectName: 'A',
        description: 'B',
        rawSnapshot: { ...base, shortDesc: 'B' },
        sourceFingerprint: saved.newFingerprint,
      },
    }
    await expect.soft(client.saveUdo('ORCH', a)).rejects.toMatchObject(conflict)
    await expect.soft(client.requestPublish('ORCH', a, 'stale')).rejects.toMatchObject(conflict)
    expect(await client.getNotes('ORCH', 'A')).toEqual([])
    await expect(
      client.requestPublish('ORCH', { ...revision, sourceFingerprint: saved.newFingerprint }, ''),
    ).resolves.toMatchObject({ lifecycle: 'pendingApproval' })
  })

  it('isolates families and snapshots explicit metadata independently of caller edits', async () => {
    const client = createOfflineStudioWriteClient()
    await client.saveUdo('ORCH', revision)
    const metaData = { vendor: { interval: 15 } }
    const schedule = parseOrchestrationMetadata({ interval: 5 }, { omwObjectName: 'A' })
    await client.saveUdo('SCHEDULE', schedule, undefined, { metaData })
    metaData.vendor.interval = 30
    await expect(client.saveUdo('SCHEDULE', schedule)).rejects.toMatchObject({
      serverDoc: { rawSnapshot: { vendor: { interval: 15 } } },
    })
    await expect(client.saveUdo('ORCH', a)).rejects.toMatchObject({
      serverDoc: { description: 'B' },
    })
  })

  it('rejects a stale catalog envelope even when the metadata is unchanged', async () => {
    const client = createOfflineStudioWriteClient()
    const schedule = parseOrchestrationMetadata(
      { interval: 15 },
      {
        omwObjectName: 'A',
        description: 'old',
      },
    )
    const saved = await client.saveUdo('SCHEDULE', { ...schedule, description: 'new' })
    expect(saved.newFingerprint).toBe(schedule.sourceFingerprint)
    await expect(client.requestPublish('SCHEDULE', schedule, 'stale')).rejects.toMatchObject({
      name: 'StudioConflictError',
      serverDoc: { description: 'new', rawSnapshot: { interval: 15 } },
    })
  })

  it('assigns distinct identities to blank IDs', async () => {
    const client = createOfflineStudioWriteClient()
    const draft = { ...a, omwObjectName: '' }
    const first = await client.saveUdo('ORCH', draft)
    const second = await client.saveUdo('ORCH', { ...draft, description: 'B' })
    expect(first.omwObjectName.trim()).not.toBe('')
    expect(second.omwObjectName.trim()).not.toBe('')
    expect(second.omwObjectName).not.toBe(first.omwObjectName)
    await expect(
      client.saveUdo('ORCH', { ...a, omwObjectName: first.omwObjectName }),
    ).resolves.toMatchObject({ newFingerprint: first.newFingerprint })
  })

  it('allocates separate copies and hashes the same renamed wire as live Save As', async () => {
    const client = createOfflineStudioWriteClient()
    const b = await client.saveAsUdo(copy)
    const c = await client.saveAsUdo({ ...copy, newName: 'C' })
    expect.soft(b.omwObjectName).not.toBe(c.omwObjectName)
    expect(b.omwObjectName).not.toBe('A')
    const expected = { ...base, name: 'B', shortDesc: 'copy' }
    const live = writer(
      async (_url, init) => {
        const body = JSON.parse(String(init?.body)) as { metaData: string }
        expect(JSON.parse(body.metaData)).toEqual(expected)
        return Response.json({ success: true, omwObjectName: 'B_ID' })
      },
      {
        readClient: {
          ...reader,
          async getSingleUdo() {
            return {
              ...(await reader.getSingleUdo('ORCH', 'B_ID')),
              name: 'B',
              description: 'copy',
              metaData: expected,
            }
          },
        },
      },
    )
    expect(b.newFingerprint).toBe((await live.saveAsUdo(copy)).newFingerprint)
    expect(c.newFingerprint).toBe(computeSourceFingerprint({ ...expected, name: 'C' }))
    await expect(
      client.saveUdo('ORCH', { ...a, omwObjectName: b.omwObjectName }),
    ).rejects.toMatchObject({
      serverDoc: { omwObjectName: b.omwObjectName, name: 'B', rawSnapshot: expected },
    })
  })

  it('keeps explicit copy metadata and avoids collisions with existing IDs', async () => {
    const client = createOfflineStudioWriteClient()
    const occupied = (await createOfflineStudioWriteClient().saveAsUdo(copy)).omwObjectName
    await client.reserveUdo('ORCH', { ...a, omwObjectName: occupied })
    const metaData = { vendor: true }
    const result = await client.saveAsUdo({
      ...copy,
      metaData,
      productCode: '41',
      category: 'custom',
    })
    expect(result.omwObjectName).not.toBe(occupied)
    expect(result.newFingerprint).toBe(computeSourceFingerprint(metaData))
    await expect(
      client.saveUdo('ORCH', { ...a, omwObjectName: result.omwObjectName }),
    ).rejects.toMatchObject({
      serverDoc: { name: 'B', productCode: '41', category: 'custom', rawSnapshot: metaData },
    })
  })

  it('never reuses deleted note numbers and replaces only the addressed note', async () => {
    const client = createOfflineStudioWriteClient()
    await client.updateNote('ORCH', 'A', 'one')
    const two = await client.updateNote('ORCH', 'A', 'two')
    await client.deleteNote('ORCH', 'A', { noteSequence: 1 })
    const three = await client.updateNote('ORCH', 'A', 'three')
    expect.soft(three).toMatchObject({ noteId: 'note_3', noteSequence: 3 })
    const edited = await client.updateNote('ORCH', 'A', 'edited', { noteSequence: 2 })
    expect.soft(edited).toMatchObject({ noteId: two.noteId, noteSequence: 2, text: 'edited' })
    expect.soft(await client.getNotes('ORCH', 'A')).toEqual([edited, three])
    await client.deleteNote('ORCH', 'A', { noteSequence: 2 })
    expect(await client.getNotes('ORCH', 'A')).toEqual([three])
    await client.deleteNote('ORCH', 'A', { noteSequence: 3 })
    await expect(client.updateNote('ORCH', 'A', 'stale', { noteSequence: 3 })).rejects.toThrow(
      'This note no longer exists. Reload the notes and try again.',
    )
    expect(await client.updateNote('ORCH', 'A', 'four')).toMatchObject({ noteSequence: 4 })
  })

  it('shares note numbering with publication per family and requires a deletion target', async () => {
    const client = createOfflineStudioWriteClient()
    const note = await client.updateNote('ORCH', 'A', 'one')
    await client.requestPublish('ORCH', a, 'Ready')
    await expect.soft(client.deleteNote('ORCH', 'A')).rejects.toThrow('Select a note to delete.')
    expect(await client.getNotes('ORCH', 'A')).toEqual([
      note,
      expect.objectContaining({ noteSequence: 2, noteId: 'note_2', text: 'OMW Request: Ready' }),
    ])
    expect(await client.getNotes('SREQ', 'A')).toEqual([])
    await client.deleteNote('ORCH', 'A', { noteSequence: 2 })
    expect(await client.getNotes('ORCH', 'A')).toEqual([note])
  })

  it('reports ZIP export as unsupported in the sandbox', async () => {
    await expect(createOfflineStudioWriteClient().exportUdoZip(['A'], true)).rejects.toThrow(
      'ZIP export is unavailable in the offline sandbox. Connect to JD Edwards to export.',
    )
  })
})

describe('Workflow lifecycle write routes', () => {
  const workflowReq = {
    action: 'activate' as const,
    processName: 'K0801',
    version: '1',
    omwObjectName: 'WF_K0801',
  }

  it('allows dedicated workflow lifecycle paths and rejects traversal or non-allowlisted paths', () => {
    for (const allowed of [
      '/jderest/studio/workflow/create',
      '/jderest/studio/workflow/activate',
      '/jderest/studio/workflow/deactivate',
    ]) {
      expect(isAllowedStudioWritePath(allowed)).toBe(true)
    }
    for (const denied of [
      '/jderest/studio/workflow/delete',
      '/jderest/studio/workflow/create/extra',
      '/jderest/studio/workflow/create/../delete',
      '/jderest/studio/workflow/../udo/save/WORKFLOW',
      '/jderest/studio/workflow/activate\\extra',
      '/jderest/studio/workflow/deactivate\r\nX-Test: 1',
      '/jderest/studio/workflow/activate?force=true',
    ]) {
      expect(isAllowedStudioWritePath(denied)).toBe(false)
    }
  })

  it('blocks workflow create, activate and deactivate on PY, PD and blank environments before dispatch', async () => {
    for (const environment of ['JPY920', 'JPD920', '', '   ']) {
      const getActionSecurity = vi.fn(reader.getActionSecurity)
      const fetch = vi.fn(async () => Response.json({ success: true }))
      const live = createStudioWriteClient({
        session: { ...session, environment },
        readClient: { ...reader, getActionSecurity },
        fetch,
      })
      const offline = createOfflineStudioWriteClient(environment)
      expect(live.canWriteInEnvironment).toBe(false)
      expect(offline.canWriteInEnvironment).toBe(false)
      for (const action of ['create', 'activate', 'deactivate'] as const) {
        const req = { ...workflowReq, action }
        await expect(live.dispatchWorkflowAction(req)).rejects.toThrow(/blocked/)
        await expect(offline.dispatchWorkflowAction(req)).rejects.toThrow(/blocked/)
      }
      expect(getActionSecurity).not.toHaveBeenCalled()
      expect(fetch).not.toHaveBeenCalled()
    }
  })

  it('enforces WORKFLOW action security and posts to dedicated workflow routes in JDV920', async () => {
    for (const [action, deniedFlags, allowedFlags] of [
      [
        'create',
        { objectTypeEnabled: true, createAuthority: false, publishAuthority: true },
        { objectTypeEnabled: true, createAuthority: true, publishAuthority: false },
      ],
      [
        'activate',
        { objectTypeEnabled: true, createAuthority: true, publishAuthority: false },
        { objectTypeEnabled: true, createAuthority: false, publishAuthority: true },
      ],
      [
        'deactivate',
        { objectTypeEnabled: true, createAuthority: true, publishAuthority: false },
        { objectTypeEnabled: true, createAuthority: false, publishAuthority: true },
      ],
    ] as const) {
      const disabledFetch = vi.fn(async () => Response.json({ success: true }))
      const disabledClient = writer(disabledFetch, {
        readClient: {
          ...reader,
          getActionSecurity: vi.fn(async (udoType) => ({
            udoType,
            objectTypeEnabled: false,
            createAuthority: true,
            reserveAuthority: true,
            publishAuthority: true,
          })),
        },
      })
      await expect(
        disabledClient.dispatchWorkflowAction({ ...workflowReq, action }),
      ).rejects.toThrow(/disabled/)
      expect(disabledFetch).not.toHaveBeenCalled()

      const deniedFetch = vi.fn(async () => Response.json({ success: true }))
      const deniedClient = writer(deniedFetch, {
        readClient: {
          ...reader,
          getActionSecurity: vi.fn(async (udoType) => ({
            udoType,
            ...deniedFlags,
            reserveAuthority: true,
          })),
        },
      })
      await expect(deniedClient.dispatchWorkflowAction({ ...workflowReq, action })).rejects.toThrow(
        /lacks/,
      )
      expect(deniedFetch).not.toHaveBeenCalled()

      const getActionSecurity = vi.fn(async (udoType: 'WORKFLOW') => ({
        udoType,
        ...allowedFlags,
        reserveAuthority: false,
      }))
      const fetch = vi.fn(async () =>
        Response.json({
          success: true,
          processName: 'K0801',
          version: '1',
          omwObjectName: 'WF_K0801',
          active: action === 'activate',
        }),
      )
      const client = writer(fetch, {
        readClient: {
          ...reader,
          getActionSecurity:
            getActionSecurity as StudioWriteClientOptions['readClient']['getActionSecurity'],
        },
      })
      const result = await client.dispatchWorkflowAction({
        ...workflowReq,
        action,
        description: 'Approval workflow',
        productCode: '55',
        tokenProjectName: 'PRJ_WF',
        metaData: { processName: 'K0801' },
      })
      expect(getActionSecurity).toHaveBeenCalledWith('WORKFLOW')
      expect(fetch).toHaveBeenCalledWith(
        `/jderest/studio/workflow/${action}`,
        expect.objectContaining({ method: 'POST' }),
      )
      expect(result).toMatchObject({
        action,
        processName: 'K0801',
        version: '1',
        omwObjectName: 'WF_K0801',
        active: action === 'activate',
      })
      expect(result.message).not.toBe('')
    }
  })

  it('throws OutcomeUnknownError on empty HTTP 200 or unconfirmed workflow replies', async () => {
    for (const action of ['create', 'activate', 'deactivate'] as const) {
      const otherAction = action === 'activate' ? 'deactivate' : 'activate'
      for (const reply of [
        {},
        { processName: 'K0801', version: '1' },
        { success: false },
        { success: true, warnings: ['partial'] },
        { success: true, processName: 'OTHER' },
        { success: true, version: '99' },
        { success: true, action: otherAction },
        { success: true, omwObjectName: 'WF_OTHER' },
      ]) {
        const client = writer(async () => Response.json(reply))
        await expect(
          client.dispatchWorkflowAction({ ...workflowReq, action }),
        ).rejects.toBeInstanceOf(OutcomeUnknownError)
      }
    }
    await expect(
      writer(async () => Response.json({ success: true, active: false })).dispatchWorkflowAction({
        ...workflowReq,
        action: 'activate',
      }),
    ).rejects.toBeInstanceOf(OutcomeUnknownError)
    await expect(
      writer(async () => Response.json({ success: true, active: true })).dispatchWorkflowAction({
        ...workflowReq,
        action: 'deactivate',
      }),
    ).rejects.toBeInstanceOf(OutcomeUnknownError)
  })

  it('rejects bare { success: true } workflow replies without target+state confirmation unless readback verifies the saved workflow, and enforces beforeSend + sourceFingerprint', async () => {
    // 1. Bare { success: true } with non-matching server readback -> OutcomeUnknownError
    const bareClient = writer(async () => Response.json({ success: true }))
    for (const action of ['create', 'activate', 'deactivate'] as const) {
      await expect(
        bareClient.dispatchWorkflowAction({ ...workflowReq, action }),
      ).rejects.toBeInstanceOf(OutcomeUnknownError)
    }

    // 2. Bare { success: true } with matching verified readback -> confirmed
    const verifiedReadClient = {
      ...reader,
      getSingleUdo: vi.fn(async () => ({
        udoType: 'WORKFLOW' as const,
        omwObjectName: 'WF_K0801',
        name: 'K0801',
        description: '',
        productCode: '55',
        lifecycle: 'shared' as const,
        metaData: { processName: 'K0801', version: '1', status: 'Active' },
        rawEnvelope: {},
      })),
    }
    const readbackClient = writer(async () => Response.json({ success: true }), {
      readClient: verifiedReadClient,
    })
    await expect(
      readbackClient.dispatchWorkflowAction({ ...workflowReq, action: 'activate' }),
    ).resolves.toMatchObject({ action: 'activate', active: true, omwObjectName: 'WF_K0801' })

    // 3. beforeSend aborts right before HTTP dispatch after getActionSecurity resolves
    const fetchSpy = vi.fn(async () =>
      Response.json({ success: true, processName: 'K0801', version: '1', active: true }),
    )
    const beforeSendClient = writer(fetchSpy)
    await expect(
      beforeSendClient.dispatchWorkflowAction({
        ...workflowReq,
        beforeSend: () => {
          throw new Error('Admission revoked right before send')
        },
      }),
    ).rejects.toThrow('Admission revoked right before send')
    expect(fetchSpy).not.toHaveBeenCalled()

    // 4. Stale sourceFingerprint throws StudioConflictError before HTTP dispatch
    const conflictClient = writer(fetchSpy, { readClient: verifiedReadClient })
    await expect(
      conflictClient.dispatchWorkflowAction({
        ...workflowReq,
        sourceFingerprint: 'stale-fp-mismatch',
      }),
    ).rejects.toBeInstanceOf(StudioConflictError)
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it('validates workflow identifiers before dispatch and supports offline sandbox workflow actions', async () => {
    const fetch = vi.fn(async () => Response.json({ success: true }))
    const live = writer(fetch)
    await expect(
      live.dispatchWorkflowAction({ action: 'create', processName: ' ', version: '1' }),
    ).rejects.toThrow()
    await expect(
      live.dispatchWorkflowAction({ action: 'activate', processName: 'K0801', version: '' }),
    ).rejects.toThrow()
    expect(fetch).not.toHaveBeenCalled()

    const offline = createOfflineStudioWriteClient('JDV920')
    await expect(
      offline.dispatchWorkflowAction({ ...workflowReq, action: 'create' }),
    ).resolves.toMatchObject({
      action: 'create',
      processName: 'K0801',
      version: '1',
      active: false,
    })
    await expect(
      offline.dispatchWorkflowAction({ ...workflowReq, action: 'activate' }),
    ).resolves.toMatchObject({
      action: 'activate',
      processName: 'K0801',
      version: '1',
      active: true,
    })
    await expect(
      offline.dispatchWorkflowAction({ ...workflowReq, action: 'deactivate' }),
    ).resolves.toMatchObject({
      action: 'deactivate',
      processName: 'K0801',
      version: '1',
      active: false,
    })
  })

  it('enforces per-object-type assertActionAuthority on stageImportFile and commitStagedImport', async () => {
    function buildMinimalZipBase64(entryNames: readonly string[]): string {
      const encoder = new TextEncoder()
      const chunks: Uint8Array[] = []
      for (const name of entryNames) {
        const nameBytes = encoder.encode(name)
        const header = new Uint8Array(30 + nameBytes.length)
        const view = new DataView(header.buffer)
        view.setUint32(0, 0x04034b50, true)
        view.setUint16(26, nameBytes.length, true)
        header.set(nameBytes, 30)
        chunks.push(header)
      }
      const total = chunks.reduce((sum, c) => sum + c.length, 0)
      const joined = new Uint8Array(total)
      let offset = 0
      for (const c of chunks) {
        joined.set(c, offset)
        offset += c.length
      }
      return Buffer.from(joined).toString('base64')
    }

    const fetchSpy = vi.fn(async () =>
      Response.json({
        uploadComplete: true,
        fileList: ['ORCH/ORCH_1.xml', 'CONNECTIONS/CONN_1.xml'],
      }),
    )
    const checkedTypes: string[] = []
    const readClient: Pick<StudioReadClient, 'getSingleUdo' | 'getActionSecurity'> = {
      ...reader,
      async getActionSecurity(udoType) {
        checkedTypes.push(udoType)
        return {
          udoType,
          objectTypeEnabled: true,
          createAuthority: udoType !== 'CONNECTIONS',
          publishAuthority: true,
          reserveAuthority: true,
        }
      },
    }
    const client = writer(fetchSpy, { readClient })
    const mixedZip = buildMinimalZipBase64(['ORCH/ORCH_1.xml', 'CONNECTIONS/CONN_1.xml'])
    await expect(client.stageImportFile('mixed.zip', 'uid-mixed', mixedZip)).rejects.toThrow(
      /CONNECTIONS/,
    )
    expect(fetchSpy).not.toHaveBeenCalled()
    expect(checkedTypes).toContain('ORCH')
    expect(checkedTypes).toContain('CONNECTIONS')

    await expect(
      client.commitStagedImport('uid-mixed', ['ORCH/ORCH_1.xml', 'CONNECTIONS/CONN_1.xml']),
    ).rejects.toThrow(/CONNECTIONS/)
    expect(fetchSpy).not.toHaveBeenCalled()
  })
})

describe('Outgoing metadata masked-placeholder safety guard (A10-3b)', () => {
  function connectionBaseline(): Record<string, unknown> {
    return {
      name: 'CONN_Vault',
      connectionType: 'REST',
      endpoint: 'https://vault.example.com/v2',
      environment: 'JDV920',
      password: '****',
      apiKey: '••••',
      oauth: {
        enabled: true,
        tokenUrl: 'https://vault.example.com/oauth/token',
        clientSecret: '[masked]',
        accessToken: '****',
      },
      proxy: {
        enabled: true,
        host: 'proxy.corp.example.com',
        proxyPassword: { value: 'opaque-proxy-ref', isMasked: true, keyVersion: 4 },
      },
      provider: {
        providerType: 'CUSTOM',
        properties: [
          { key: 'region', value: 'us-east-1' },
          { key: 'webhookSecret', value: '****', refId: 'srv-1' },
          { key: 'plainToken', value: 'old-real-token' },
        ],
      },
    }
  }

  function makeConnectionClient(
    baseline: Record<string, unknown>,
    fetchFn: StudioWriteClientOptions['fetch'],
    afterSaveMeta?: () => Record<string, unknown>,
  ) {
    let saved = false
    const readClient: StudioWriteClientOptions['readClient'] = {
      ...reader,
      async getSingleUdo(udoType, omwObjectName) {
        return {
          udoType,
          omwObjectName,
          name: 'CONN_Vault',
          description: '',
          productCode: '55',
          lifecycle: 'personal',
          metaData: saved && afterSaveMeta ? afterSaveMeta() : baseline,
          rawEnvelope: {},
        }
      },
    }
    const wrappedFetch: StudioWriteClientOptions['fetch'] = async (input, init) => {
      saved = true
      return fetchFn!(input, init)
    }
    return writer(wrappedFetch, { readClient })
  }

  it('AT1: blocks CONNECTIONS saveUdo with UI masked-secret label or newly injected masked placeholder before fetch', async () => {
    const baseline = connectionBaseline()
    const doc = parseOrchestrationMetadata(baseline, {
      omwObjectName: 'CONN_1',
      name: 'CONN_Vault',
      productCode: '55',
      lifecycle: 'personal',
    })
    const fetchSpy = vi.fn(async () => Response.json({ success: true, omwObjectName: 'CONN_1' }))
    const client = makeConnectionClient(baseline, fetchSpy)

    const badPayloads: readonly Record<string, unknown>[] = [
      { ...baseline, password: MASKED_SERVER_SECRET_LABEL },
      { ...baseline, apiKey: 'Masked on server — enter a new value to replace' },
      {
        ...baseline,
        oauth: {
          ...(baseline['oauth'] as Record<string, unknown>),
          clientSecret: '********',
        },
      },
      {
        ...baseline,
        provider: {
          providerType: 'CUSTOM',
          properties: [
            { key: 'region', value: 'us-east-1' },
            { key: 'webhookSecret', value: '********', refId: 'srv-1' },
            { key: 'plainToken', value: 'old-real-token' },
          ],
        },
      },
      {
        ...baseline,
        provider: {
          providerType: 'CUSTOM',
          properties: [
            { key: 'region', value: 'us-east-1' },
            { key: 'webhookSecret', value: '****', refId: 'srv-1' },
            { key: 'plainToken', value: '********' },
          ],
        },
      },
      {
        ...baseline,
        provider: {
          providerType: 'CUSTOM',
          properties: [
            { key: 'region', value: 'us-east-1' },
            { key: 'webhookSecret', value: MASKED_SERVER_SECRET_LABEL, refId: 'srv-1' },
            { key: 'plainToken', value: 'old-real-token' },
          ],
        },
      },
    ]

    for (const metaData of badPayloads) {
      await expect(client.saveUdo('CONNECTIONS', doc, 'CONNECTION', { metaData })).rejects.toThrow(
        /Refused to save CONNECTIONS metadata/,
      )
    }
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it('AT2: blocks CONNECTIONS saveAsUdo containing any server-masked secret sentinel before fetch', async () => {
    const baseline = connectionBaseline()
    const doc = parseOrchestrationMetadata(baseline, {
      omwObjectName: 'CONN_1',
      name: 'CONN_Vault',
      productCode: '55',
      lifecycle: 'personal',
    })
    const fetchSpy = vi.fn(async () =>
      Response.json({ success: true, omwObjectName: 'CONN_1_COPY' }),
    )
    const client = makeConnectionClient(baseline, fetchSpy)

    const maskedCopies: readonly Record<string, unknown>[] = [
      baseline,
      { name: 'CONN_Copy', endpoint: 'https://vault.example.com', password: '****' },
      {
        name: 'CONN_Copy',
        endpoint: 'https://vault.example.com',
        proxy: { proxyPassword: { value: 'opaque-proxy-ref', isMasked: true } },
      },
      {
        name: 'CONN_Copy',
        endpoint: 'https://vault.example.com',
        provider: { properties: [{ key: 'webhookSecret', value: '[masked]' }] },
      },
    ]

    for (const metaData of maskedCopies) {
      await expect(
        client.saveAsUdo({
          sourceOmwObjectName: 'CONN_1',
          newName: 'CONN_Vault_Copy',
          description: 'copy',
          productCode: '55',
          udoType: 'CONNECTIONS',
          subType: 'CONNECTION',
          metaData,
          doc,
        }),
      ).rejects.toThrow(/Refused to save CONNECTIONS metadata/)
    }
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it('AT3: allows valid CONNECTIONS saveUdo with untouched baseline masked secrets and real replaced secrets', async () => {
    const baseline = connectionBaseline()
    const doc = parseOrchestrationMetadata(baseline, {
      omwObjectName: 'CONN_1',
      name: 'CONN_Vault',
      productCode: '55',
      lifecycle: 'personal',
    })
    const validUpdate: Record<string, unknown> = {
      ...baseline,
      endpoint: 'https://vault.example.com/v3',
      oauth: {
        ...(baseline['oauth'] as Record<string, unknown>),
        clientSecret: 'rotated-oauth-secret-2026',
      },
      proxy: {
        ...(baseline['proxy'] as Record<string, unknown>),
        proxyPassword: { value: 'rotated-proxy-secret-2026', isMasked: true, keyVersion: 4 },
      },
      provider: {
        providerType: 'CUSTOM',
        properties: [
          { key: 'webhookSecret', value: '****', refId: 'srv-1' },
          { key: 'plainToken', value: 'rotated-token-value' },
        ],
      },
    }
    const fetchSpy = vi.fn(async () => Response.json({ success: true, omwObjectName: 'CONN_1' }))
    const client = makeConnectionClient(baseline, fetchSpy, () => validUpdate)

    const saved = await client.saveUdo('CONNECTIONS', doc, 'CONNECTION', { metaData: validUpdate })
    expect(saved.omwObjectName).toBe('CONN_1')
    expect(fetchSpy).toHaveBeenCalledOnce()
  })

  it('AT4: blocks CONNECTIONS saveUdo when a non-secret property row carries a masked placeholder sentinel before fetch', async () => {
    const baseline = connectionBaseline()
    const doc = parseOrchestrationMetadata(baseline, {
      omwObjectName: 'CONN_1',
      name: 'CONN_Vault',
      productCode: '55',
      lifecycle: 'personal',
    })
    const fetchSpy = vi.fn(async () => Response.json({ success: true, omwObjectName: 'CONN_1' }))
    const client = makeConnectionClient(baseline, fetchSpy)

    for (const badRegionValue of ['********', MASKED_SERVER_SECRET_LABEL, '****', '[masked]']) {
      const metaData: Record<string, unknown> = {
        ...baseline,
        provider: {
          providerType: 'CUSTOM',
          properties: [
            { key: 'region', value: badRegionValue },
            { key: 'webhookSecret', value: '****', refId: 'srv-1' },
            { key: 'plainToken', value: 'old-real-token' },
          ],
        },
      }
      await expect(client.saveUdo('CONNECTIONS', doc, 'CONNECTION', { metaData })).rejects.toThrow(
        /Refused to save CONNECTIONS metadata/,
      )
    }
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it('enforces identity matching, secret-key mismatch, non-CONN recursive secret checks, and offline sandbox parity via assertOutgoingMetaDataSafe', async () => {
    const baseline = connectionBaseline()

    // Secret-key mismatch (renamed masked property row) is rejected
    expect(() =>
      assertOutgoingMetaDataSafe(
        'CONNECTIONS',
        {
          ...baseline,
          provider: {
            providerType: 'CUSTOM',
            properties: [{ key: 'renamedWebhookSecret', value: '****', refId: 'srv-1' }],
          },
        },
        baseline,
      ),
    ).toThrow(/property "renamedWebhookSecret"/)

    // Duplicating a single baseline masked property row is rejected
    expect(() =>
      assertOutgoingMetaDataSafe(
        'CONNECTIONS',
        {
          ...baseline,
          provider: {
            providerType: 'CUSTOM',
            properties: [
              { key: 'webhookSecret', value: '****', refId: 'srv-1' },
              { key: 'webhookSecret', value: '****', refId: 'srv-1' },
            ],
          },
        },
        baseline,
      ),
    ).toThrow(/property "webhookSecret"/)

    // Non-secret field carrying a masked sentinel in CONNECTIONS is rejected
    expect(() =>
      assertOutgoingMetaDataSafe('CONNECTIONS', { ...baseline, endpoint: '****' }, baseline),
    ).toThrow(/non-secret field "endpoint"/)

    // Wrapped secret object replaced with a masked sentinel is rejected
    expect(() =>
      assertOutgoingMetaDataSafe(
        'CONNECTIONS',
        {
          ...baseline,
          proxy: {
            ...(baseline['proxy'] as Record<string, unknown>),
            proxyPassword: { value: '********', isMasked: true, keyVersion: 4 },
          },
        },
        baseline,
      ),
    ).toThrow(/secret field "proxy\.proxyPassword"/)

    // Recursive secret-named field and properties[] check on non-CONNECTIONS UDOs
    expect(() =>
      assertOutgoingMetaDataSafe('ORCH', {
        name: 'ORCH_1',
        nested: { apiKey: MASKED_SERVER_SECRET_LABEL },
      }),
    ).toThrow(/Refused to save ORCH metadata/)
    expect(() =>
      assertOutgoingMetaDataSafe('SREQ', {
        name: 'SREQ_1',
        config: { proxyPassword: '********' },
      }),
    ).toThrow(/Refused to save SREQ metadata/)
    expect(() =>
      assertOutgoingMetaDataSafe('SREQ', {
        name: 'SREQ_1',
        properties: [{ key: 'region', value: '********' }],
      }),
    ).toThrow(/non-secret property "region"/)

    // Circular structures do not crash direct calls
    const cyclic: Record<string, unknown> = { name: 'CONN_Cycle', endpoint: 'https://example.com' }
    cyclic['self'] = cyclic
    expect(() => assertOutgoingMetaDataSafe('CONNECTIONS', cyclic)).not.toThrow()

    // Offline sandbox enforces the same guard on saveUdo and saveAsUdo
    const offline = createOfflineStudioWriteClient('JDV920')
    const doc = parseOrchestrationMetadata(baseline, {
      omwObjectName: 'CONN_1',
      name: 'CONN_Vault',
      productCode: '55',
      lifecycle: 'personal',
    })
    await expect(
      offline.saveUdo('CONNECTIONS', doc, 'CONNECTION', {
        metaData: { ...baseline, password: MASKED_SERVER_SECRET_LABEL },
      }),
    ).rejects.toThrow(/Refused to save CONNECTIONS metadata/)
    await expect(
      offline.saveAsUdo({
        sourceOmwObjectName: 'CONN_1',
        newName: 'CONN_Vault_Copy',
        description: 'copy',
        productCode: '55',
        udoType: 'CONNECTIONS',
        doc,
      }),
    ).rejects.toThrow(/Refused to save CONNECTIONS metadata/)
  })

  it('A14-5: runs saveUdo beforeSend after authority and baseline reads and blocks the POST when revoked', async () => {
    const baseline = { name: 'ORCH_SaveBarrier', orchestrationSteps: [] }
    const doc = parseOrchestrationMetadata(baseline, {
      omwObjectName: 'ORCH_BARRIER_1',
      name: 'ORCH_SaveBarrier',
      productCode: '55',
      lifecycle: 'personal',
    })
    const events: string[] = []
    const fetchSpy = vi.fn(async () => {
      events.push('post')
      return Response.json({ success: true, omwObjectName: 'ORCH_BARRIER_1' })
    })
    const readClient = {
      ...reader,
      getActionSecurity: vi.fn(async () => {
        events.push('authority')
        return reader.getActionSecurity('ORCH')
      }),
      getSingleUdo: vi.fn(async () => {
        events.push('baseline')
        return {
          udoType: 'ORCH' as const,
          omwObjectName: 'ORCH_BARRIER_1',
          name: 'ORCH_SaveBarrier',
          description: '',
          productCode: '55',
          lifecycle: 'personal' as const,
          metaData: baseline,
          rawEnvelope: {},
        }
      }),
    }
    const client = writer(fetchSpy, { readClient })
    await expect(
      client.saveUdo('ORCH', doc, undefined, {
        beforeSend: () => {
          events.push('beforeSend')
          throw new Error('Ticket switched during baseline read')
        },
      }),
    ).rejects.toThrow('Ticket switched during baseline read')
    expect(events).toEqual(['authority', 'baseline', 'beforeSend'])
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it('A14-7: redacts echoed connection secrets and Authorization headers from Studio write errors', async () => {
    const serverMeta = {
      name: 'CONN_Echo',
      endpoint: 'https://api.example.com',
      password: { value: '********', isMasked: true },
    }
    const outgoingMeta = {
      name: 'CONN_Echo',
      endpoint: 'https://api.example.com',
      password: 'top-secret-password-99',
    }
    const doc = parseOrchestrationMetadata(serverMeta, {
      omwObjectName: 'CONN_ECHO_1',
      name: 'CONN_Echo',
      productCode: '55',
      lifecycle: 'personal',
    })
    const readClient = {
      ...reader,
      getSingleUdo: vi.fn(async () => ({
        udoType: 'CONNECTIONS' as const,
        omwObjectName: 'CONN_ECHO_1',
        name: 'CONN_Echo',
        description: '',
        productCode: '55',
        lifecycle: 'personal' as const,
        metaData: serverMeta,
        rawEnvelope: {},
      })),
    }
    const client = writer(
      async () =>
        Response.json({
          error:
            'Rejected payload password=top-secret-password-99 Authorization: Basic dXNlcjp0b3Atc2VjcmV0',
        }),
      { readClient },
    )
    let caught: unknown
    try {
      await client.saveUdo('CONNECTIONS', doc, 'CONNECTION', { metaData: outgoingMeta })
    } catch (err: unknown) {
      caught = err
    }
    expect(caught).toBeInstanceOf(OutcomeUnknownError)
    const message = (caught as Error).message
    expect(message).not.toContain('top-secret-password-99')
    expect(message).not.toContain('dXNlcjp0b3Atc2VjcmV0')
    expect(message).toContain('[REDACTED]')
  })
})
