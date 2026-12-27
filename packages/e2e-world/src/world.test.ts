import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { parseStackTrustManifestScript } from '@tamesystems/rondo-host'
import { afterEach, describe, expect, it } from 'vite-plus/test'

import { createWorld, createWorldCatalogClient, listWorldBehaviors, type World } from './testing.ts'

const worlds: World[] = []
const tempDirs: string[] = []

function makeDist(): { readonly studio: string; readonly player: string } {
  const root = mkdtempSync(join(tmpdir(), 'e2e-world-test-'))
  tempDirs.push(root)
  const studio = join(root, 'studio')
  const player = join(root, 'player')
  mkdirSync(studio, { recursive: true })
  mkdirSync(player, { recursive: true })
  writeFileSync(join(studio, 'home.html'), '<!doctype html><title>Studio</title>')
  writeFileSync(join(player, 'home.html'), '<!doctype html><title>Player</title>')
  return { studio, player }
}

async function startWorld(options?: Parameters<typeof createWorld>[0]): Promise<World> {
  const world = await createWorld({ dist: makeDist(), ...options })
  worlds.push(world)
  return world
}

async function postJson(world: World, path: string, body: unknown): Promise<Response> {
  return fetch(world.url(path), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
}

function inputs(values: Readonly<Record<string, string>>): {
  inputs: readonly { name: string; value: string }[]
} {
  return { inputs: Object.entries(values).map(([name, value]) => ({ name, value })) }
}

afterEach(async () => {
  for (const world of worlds.splice(0)) {
    await world.close()
  }
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('strict in-process E2E World', () => {
  it('records unexpected requests with method, path, body summary and fails assertions', async () => {
    const world = await startWorld()
    const response = await postJson(world, '/unexpected/path', {
      inputs: [{ name: 'NOTE', value: 'BODY-SENTINEL' }],
    })
    expect(response.status).toBe(500)
    const body = await response.text()
    expect(body).toContain('Unexpected request POST /unexpected/path')
    expect(body).toContain('BODY-SENTINEL')

    const unknownOrch = await postJson(world, '/jderest/orchestrator/NOT_A_REAL_ORCH', {})
    expect(unknownOrch.status).toBe(500)
    expect(await unknownOrch.text()).toContain('Unexpected orchestration')

    expect(world.violations).toHaveLength(2)
    expect(world.violations[0]?.method).toBe('POST')
    expect(world.violations[0]?.path).toBe('/unexpected/path')
    expect(world.violations[0]?.bodySummary).toContain('BODY-SENTINEL')
    expect(() => world.assertNoViolations()).toThrow(/Unexpected request POST \/unexpected\/path/)
    expect(world.wireLog.some((event) => event.kind === 'commit')).toBe(false)
  })

  it('commits publish state with separate accept, commit and reply events and exact byte readback', async () => {
    const world = await startWorld()
    const specJson = '{"format":"e1-signed-stack-v1","raw":"bytes-stored-verbatim"}'
    const publish = await postJson(
      world,
      '/jderest/orchestrator/E1STACKS_ORCH_PUBLISH',
      inputs({
        STACK_ID: 'j1-stock',
        STACK_TITLE: 'J1 Stock',
        STACK_DESC: 'Distinctive J1 stock lookup',
        CATEGORY: 'Operations',
        ROLE: '*ALL',
        VERSION: '1.2.3',
        MODE: 'QUERY',
        STATUS: 'PUBLISHED',
        NOTES: 'J1 release',
        SPEC_JSON: specJson,
      }),
    )
    expect(publish.status).toBe(200)
    expect(await publish.json()).toEqual({ jde__status: 'SUCCESS' })

    const events = world.wireLog.filter(
      (event) => event.path === '/jderest/orchestrator/E1STACKS_ORCH_PUBLISH',
    )
    expect(events.map((event) => event.kind)).toEqual(['accept', 'commit', 'reply'])
    expect(events[0]?.bodySummary).toContain('STACK_ID')
    expect(events[0]?.bodySummary).toContain('VERSION')
    expect(events[1]?.commit?.resource).toBe('catalog-publish')
    expect(events[1]?.commit?.['mediaObjectKey']).toBe('j1-stock_v1.2.3')
    expect(events[2]?.provenanceId).toBe('catalog.orch.publish')

    const stored = world.state.readMediaObjectBytes('GT55STACKS', ['j1-stock_v1.2.3'])
    expect(stored).toBeInstanceOf(Uint8Array)
    expect(new TextDecoder().decode(stored)).toBe(specJson)
    expect(world.state.readMediaObjectText('GT55STACKS', ['j1-stock'])).toBe(specJson)
    expect(world.state.catalogEntries()).toEqual([
      {
        stackId: 'j1-stock',
        role: '*ALL',
        title: 'J1 Stock',
        subtitle: 'Distinctive J1 stock lookup',
        category: 'Operations',
        mediaObjectKey: 'j1-stock_v1.2.3',
        mode: 'QUERY',
        status: 'PUBLISHED',
        version: '1.2.3',
        notes: 'J1 release',
      },
    ])

    const getSpec = await postJson(
      world,
      '/jderest/orchestrator/E1STACKS_ORCH_GETSPEC',
      inputs({ NAME: 'j1-stock_v1.2.3' }),
    )
    expect(await getSpec.json()).toEqual({ text: specJson })

    const roles = await postJson(
      world,
      '/jderest/orchestrator/E1STACKS_ORCH_USERROLES',
      inputs({ USER: 'J1_USER' }),
    )
    expect(await roles.json()).toEqual({
      ServiceRequest1: {
        fs_DATABROWSE_V95921: { data: { gridData: { rowset: [{ F95921_FRROLE: '*ALL' }] } } },
      },
    })

    const list = await postJson(
      world,
      '/jderest/orchestrator/E1STACKS_ORCH_STACKLIST',
      inputs({ ROLE: '*ALL' }),
    )
    const listBody = (await list.json()) as {
      ServiceRequest1: {
        fs_DATABROWSE_F55STACKS: { data: { gridData: { rowset: Record<string, string>[] } } }
      }
    }
    expect(listBody.ServiceRequest1.fs_DATABROWSE_F55STACKS.data.gridData.rowset[0]).toMatchObject({
      F55STACKS_KY: 'j1-stock',
      F55STACKS_OBNM: 'j1-stock_v1.2.3',
      F55STACKS_STAT: 'PUBLISHED',
      F55STACKS_VER: '1.2.3',
    })

    const stock = await postJson(world, '/jderest/orchestrator/ORCH_STOCK_LOOKUP', inputs({}))
    const stockBody = (await stock.json()) as { fs_DATABROWSE_F41021: unknown }
    expect(stockBody.fs_DATABROWSE_F41021).toBeDefined()
    expect(world.wireLog.some((e) => e.provenanceId === 'catalog.orch.getspec')).toBe(true)
    expect(world.wireLog.some((e) => e.provenanceId === 'catalog.orch.stacklist')).toBe(true)
    expect(world.wireLog.some((e) => e.provenanceId === 'demo.query.stock-lookup')).toBe(true)
    world.assertNoViolations()
  })

  it('serves catalog live reads, versioned writes and read-back through the stateful catalog client', async () => {
    const world = await startWorld()
    const client = createWorldCatalogClient({ state: world.state })
    const empty = await client.invoke('E1STACKS_ORCH_GETSPEC', inputs({ NAME: 'stack-a' }))
    expect(empty).toEqual({ text: '' })

    const specJson = '{"format":"e1-signed-stack-v2","stored":"verbatim"}'
    const published = await client.invoke(
      'E1STACKS_ORCH_PUBLISH',
      inputs({
        STACK_ID: 'stack-a',
        STACK_TITLE: 'Stack A',
        STACK_DESC: 'Catalog client test',
        CATEGORY: 'Operations',
        ROLE: '*ALL',
        VERSION: '2.0.0',
        MODE: 'QUERY',
        STATUS: 'PUBLISHED',
        NOTES: 'catalog client',
        SPEC_JSON: specJson,
      }),
    )
    expect(published).toEqual({ jde__status: 'SUCCESS' })
    expect(await client.invoke('E1STACKS_ORCH_GETSPEC', inputs({ NAME: 'stack-a' }))).toEqual({
      text: specJson,
    })
    expect(
      await client.invoke('E1STACKS_ORCH_GETSPEC', inputs({ NAME: 'stack-a_v2.0.0' })),
    ).toEqual({ text: specJson })
    expect(world.state.catalogEntries()[0]).toMatchObject({
      stackId: 'stack-a',
      mediaObjectKey: 'stack-a_v2.0.0',
      version: '2.0.0',
    })
    world.assertNoViolations()
  })

  it('serves token, Media Object get/add/list endpoints from shared state', async () => {
    const world = await startWorld()
    const tokenResponse = await postJson(world, '/jderest/v2/tokenrequest', {
      deviceName: 'e2e-world',
      username: 'J1_USER',
      password: 'secret',
      environment: 'JPD920',
      role: '*ALL',
    })
    expect(tokenResponse.status).toBe(200)
    const tokenBody = (await tokenResponse.json()) as {
      username: string
      environment: string
      userInfo: { token: string }
    }
    expect(tokenBody.username).toBe('J1_USER')
    expect(tokenBody.environment).toBe('JPD920')
    expect(tokenBody.userInfo.token).toContain('J1_USER')

    const add = await postJson(world, '/jderest/v2/file/addtext.ais', {
      moStructure: 'gt55stacks',
      moKey: ['note-key'],
      inputText: 'hello media',
    })
    expect(add.status).toBe(200)
    const addBody = (await add.json()) as { addTextStatus: string; sequence: number }
    expect(addBody.addTextStatus).toBe('Success')
    expect(addBody.sequence).toBe(1)
    const commit = world.wireLog.find((e) => e.kind === 'commit')
    expect(commit?.commit?.resource).toBe('media-object-addtext')

    const get = await postJson(world, '/jderest/v2/file/gettext.ais', {
      moStructure: 'GT55STACKS',
      moKey: ['note-key'],
    })
    expect(await get.json()).toEqual({ text: 'hello media', isRTF: false })

    const list = await postJson(world, '/jderest/v2/file/list.ais', {
      moStructure: 'GT55STACKS',
      moKey: ['note-key'],
    })
    expect(await list.json()).toMatchObject({
      mediaObjects: [
        {
          sequence: 1,
          itemName: 'Note',
          moType: 'TEXT',
          isText: true,
          text: 'hello media',
        },
      ],
    })
    world.assertNoViolations()
  })

  it('serves recorded AIS Data Service F0005/F4108 fixtures and rejects unexpected targets', async () => {
    const world = await startWorld()
    const f0005 = await postJson(world, '/jderest/v2/dataservice', { targetName: 'F0005' })
    expect(f0005.status).toBe(200)
    const f0005Body = (await f0005.json()) as {
      fs_DATABROWSE_F0005?: { data?: { gridData?: { rowset?: unknown[] } } }
    }
    expect(f0005Body.fs_DATABROWSE_F0005?.data?.gridData?.rowset?.length).toBeGreaterThan(0)

    const f4108 = await postJson(world, '/jderest/v2/dataservice', { targetName: 'F4108' })
    expect(f4108.status).toBe(200)
    const f4108Body = (await f4108.json()) as {
      fs_DATABROWSE_F4108?: { data?: { gridData?: { rowset?: unknown[] } } }
    }
    expect(f4108Body.fs_DATABROWSE_F4108?.data?.gridData?.rowset?.length).toBeGreaterThan(0)
    expect(world.wireLog.some((event) => event.provenanceId === 'ais.dataservice.f0005')).toBe(true)
    expect(world.wireLog.some((event) => event.provenanceId === 'ais.dataservice.f4108')).toBe(true)

    const unknown = await postJson(world, '/jderest/v2/dataservice', { targetName: 'F99999' })
    expect(unknown.status).toBe(500)
    expect(await unknown.text()).toContain('Unexpected AIS Data Service target')
    expect(() => world.assertNoViolations()).toThrow(/F99999/)
  })

  it('serves the built Classic Page shell and deploys trust-manifest.js into home.html before boot', async () => {
    const dist = makeDist()
    const world = await startWorld({
      dist,
      environment: 'JPD920',
      userId: 'J1_USER',
      role: '*ALL',
      trust: {
        version: 1,
        publicKeys: { 'pd-key': 'aa'.repeat(32) },
        allowedEnvironments: ['JPD920'],
      },
    })
    const shellUrl = world.jasUrl('player', {
      environment: 'JPD920',
      userId: 'J1_USER',
      role: '*ALL',
      stackId: 'j1-stock',
    })
    const shell = await fetch(shellUrl)
    expect(shell.status).toBe(200)
    const html = await shell.text()
    expect(html).toContain('/jde/e1pages/player/home.html?stack=j1-stock')
    expect(html).toContain('window.AISProxy = realProxy')
    expect(html).toContain('window.callAISService')
    expect(html).toContain('window.getUserId')
    expect(html).toContain('JPD920')
    expect(html).not.toContain('__E1PAGES_STACK_TRUST__')
    expect(html).not.toContain('__RONDO_TRUST_MANIFEST_JSON__')

    const deployedHome = await fetch(world.url('/jde/e1pages/player/home.html'))
    expect(deployedHome.status).toBe(200)
    const deployedHtml = await deployedHome.text()
    expect(deployedHtml).toContain('<!doctype html><title>Player</title>')
    expect(deployedHtml).toContain('<script src="./trust-manifest.js"></script>')
    expect(deployedHtml).not.toContain('__E1PAGES_STACK_TRUST__')

    const trustScript = await fetch(world.url('/jde/e1pages/player/trust-manifest.js'))
    expect(trustScript.status).toBe(200)
    const parsedScript = parseStackTrustManifestScript(await trustScript.text())
    expect(parsedScript.ok, parsedScript.ok ? '' : parsedScript.error).toBe(true)
    if (parsedScript.ok) {
      expect(parsedScript.manifest.publicKeys).toEqual({ 'pd-key': 'aa'.repeat(32) })
      expect(parsedScript.manifest.allowedEnvironments).toEqual(['JPD920'])
    }

    const missing = await fetch(world.url('/jde/e1pages/player/missing.js'))
    expect(missing.status).toBe(500)
    expect(() => world.assertNoViolations()).toThrow(/missing\.js/)
  })

  it('publishes a provenance registry covering every behaviour with valid recorded fixtures', () => {
    const behaviors = listWorldBehaviors()
    expect(behaviors.length).toBeGreaterThan(10)
    const ids = new Set<string>()
    for (const behavior of behaviors) {
      expect(ids.has(behavior.id)).toBe(false)
      ids.add(behavior.id)
      expect(behavior.description.length).toBeGreaterThan(10)
      if (behavior.provenance.startsWith('recorded:')) {
        const fixturePath = behavior.provenance.slice('recorded:'.length)
        expect(fixturePath.startsWith('fixtures/jde/')).toBe(true)
        expect(existsSync(join(process.cwd(), fixturePath))).toBe(true)
      } else {
        expect(['documented', 'assumed']).toContain(behavior.provenance)
      }
    }
    expect(ids.has('catalog.orch.publish')).toBe(true)
    expect(ids.has('catalog.orch.rollback')).toBe(true)
    expect(ids.has('demo.mutation.f4211-add-line')).toBe(true)
    expect(ids.has('demo.query.f4211-lines')).toBe(true)
    expect(ids.has('fault.drop-reply-after-commit')).toBe(true)
    expect(ids.has('fault.drop-before-route')).toBe(true)
    expect(ids.has('fault.http-status')).toBe(true)
    expect(ids.has('fault.barrier-hold')).toBe(true)
    expect(ids.has('studio.version')).toBe(true)
    expect(ids.has('studio.action-security')).toBe(true)
    expect(ids.has('studio.tree-list')).toBe(true)
    expect(ids.has('studio.single-udo')).toBe(true)
    expect(ids.has('studio.dependencies')).toBe(true)
    expect(ids.has('studio.scheduler')).toBe(true)
    expect(ids.has('studio.available-outputs')).toBe(true)
    expect(ids.has('studio.udo.save')).toBe(true)
    expect(ids.has('studio.udo.export-zip')).toBe(true)
    expect(ids.has('demo.query.customer-lookup')).toBe(true)
    expect(ids.has('jas.host-shell')).toBe(true)
    expect(ids.has('ais.media.gettext')).toBe(true)
  })

  it('supports http-status/drop-before-route faults with skipCount, deterministic barriers, and Studio UDO routes', async () => {
    const world = await startWorld()
    world.armFault({
      kind: 'http-status',
      path: '/jderest/orchestrator/ORCH_F4211_ADD_LINE',
      status: 444,
      body: { message: 'Session expired (444)' },
      skipCount: 1,
      times: 1,
    })
    const first = await postJson(
      world,
      '/jderest/orchestrator/ORCH_F4211_ADD_LINE',
      inputs({ F4211_DOCO: '280001', F4211_LITM: 'ITEM-1', F4211_UORG: '2' }),
    )
    expect(first.status).toBe(200)
    expect(world.state.f4211Rows()).toHaveLength(1)

    const second = await postJson(
      world,
      '/jderest/orchestrator/ORCH_F4211_ADD_LINE',
      inputs({ F4211_DOCO: '280002', F4211_LITM: 'ITEM-2', F4211_UORG: '3' }),
    )
    expect(second.status).toBe(444)
    expect(world.state.f4211Rows()).toHaveLength(1)
    expect(world.wireLog.some((e) => e.provenanceId === 'fault.http-status')).toBe(true)

    world.armFault({
      kind: 'drop-before-route',
      path: '/jderest/orchestrator/ORCH_F4211_GET_LINES',
      times: 1,
    })
    await expect(
      postJson(world, '/jderest/orchestrator/ORCH_F4211_GET_LINES', inputs({})),
    ).rejects.toThrow()
    expect(world.wireLog.some((e) => e.provenanceId === 'fault.drop-before-route')).toBe(true)

    const barrier = world.armBarrier({
      path: '/jderest/orchestrator/ORCH_F4211_ADD_LINE',
      phase: 'after-commit',
    })
    const inflight = postJson(
      world,
      '/jderest/orchestrator/ORCH_F4211_ADD_LINE',
      inputs({ F4211_DOCO: '280003', F4211_LITM: 'ITEM-3', F4211_UORG: '4' }),
    )
    const entered = await barrier.waitEntered(5_000)
    expect(entered.kind).toBe('commit')
    expect(world.state.f4211Rows()).toHaveLength(2)
    barrier.release()
    const released = await inflight
    expect(released.status).toBe(200)

    const tree = await postJson(world, '/jderest/studio/udo/getTreeList/ORCH', {})
    expect(tree.status).toBe(200)
    expect(JSON.stringify(await tree.json())).toContain('ORCH_CustomerLookup')

    const single = await postJson(world, '/jderest/studio/udo/getSingle/ORCH/ORCH_260101003', {})
    expect(single.status).toBe(200)
    expect((await single.json()) as Record<string, unknown>).toMatchObject({
      omwObjectName: 'ORCH_260101003',
      name: 'ORCH_CustomerLookup',
    })

    const exported = await fetch(world.url('/jderest/studio/importexport/export/true'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: 'omwObjectName=ORCH_260101003&type=ORCH',
    })
    expect(exported.status).toBe(200)
    const zipBytes = new Uint8Array(await exported.arrayBuffer())
    expect(String.fromCharCode(...zipBytes.subarray(0, 4))).toBe('PK\x05\x06')

    const customer = await postJson(world, '/jderest/orchestrator/ORCH_CustomerLookup', {})
    expect(customer.status).toBe(200)
    expect((await customer.json()) as Record<string, unknown>).toMatchObject({
      jde__status: 'SUCCESS',
      AlphaName: 'ACME_CUSTOMER_ORCH_A',
    })
    world.assertNoViolations()
  })

  it('rolls back F55STACKS and active GT55STACKS bytes to an archived revision', async () => {
    const world = await startWorld()
    const rev1 = '{"rev":1}'
    const rev2 = '{"rev":2}'
    await postJson(
      world,
      '/jderest/orchestrator/E1STACKS_ORCH_PUBLISH',
      inputs({
        STACK_ID: 'j3-stack',
        STACK_TITLE: 'J3 Rev 1',
        ROLE: '*ALL',
        VERSION: '1.0.0',
        STATUS: 'PUBLISHED',
        SPEC_JSON: rev1,
      }),
    )
    await postJson(
      world,
      '/jderest/orchestrator/E1STACKS_ORCH_PUBLISH',
      inputs({
        STACK_ID: 'j3-stack',
        STACK_TITLE: 'J3 Rev 2',
        ROLE: '*ALL',
        VERSION: '2.0.0',
        STATUS: 'PUBLISHED',
        SPEC_JSON: rev2,
      }),
    )
    expect(world.state.catalogEntries()[0]).toMatchObject({
      title: 'J3 Rev 2',
      version: '2.0.0',
      mediaObjectKey: 'j3-stack_v2.0.0',
    })

    const rev1Sha = createHash('sha256').update(rev1, 'utf8').digest('hex')
    const missingDigest = await postJson(
      world,
      '/jderest/orchestrator/E1STACKS_ORCH_ROLLBACK',
      inputs({ STACK_ID: 'j3-stack', TARGET_VERSION: '1.0.0', REASON: 'missing archive sha' }),
    )
    expect(missingDigest.status).toBe(200)
    expect(await missingDigest.json()).toMatchObject({ jde__status: 'ERROR' })

    const rollback = await postJson(
      world,
      '/jderest/orchestrator/E1STACKS_ORCH_ROLLBACK',
      inputs({
        STACK_ID: 'j3-stack',
        TARGET_VERSION: '1.0.0',
        REASON: 'restore rev 1',
        EXPECTED_ARCHIVE_SHA256: rev1Sha,
      }),
    )
    expect(rollback.status).toBe(200)
    expect(await rollback.json()).toEqual({ jde__status: 'SUCCESS' })
    expect(world.state.catalogEntries()[0]).toMatchObject({
      title: 'J3 Rev 1',
      version: '1.0.0',
      mediaObjectKey: 'j3-stack_v1.0.0',
    })
    expect(world.state.readMediaObjectText('GT55STACKS', ['j3-stack'])).toBe(rev1)
    expect(world.state.readMediaObjectText('GT55STACKS', ['j3-stack_v1.0.0'])).toBe(rev1)

    const missing = await postJson(
      world,
      '/jderest/orchestrator/E1STACKS_ORCH_ROLLBACK',
      inputs({
        STACK_ID: 'j3-stack',
        TARGET_VERSION: '9.9.9',
        REASON: 'missing',
        EXPECTED_ARCHIVE_SHA256: rev1Sha,
      }),
    )
    expect(missing.status).toBe(200)
    expect(await missing.json()).toMatchObject({ jde__status: 'ERROR' })
    world.assertNoViolations()
  })

  it('commits F4211 rows and supports drop-reply-after-commit fault windows and baked pages', async () => {
    const dist = makeDist()
    const baked = join(dist.studio, '..', 'baked')
    mkdirSync(baked, { recursive: true })
    writeFileSync(join(baked, 'home.html'), '<!doctype html><title>Baked</title>')
    const world = await startWorld({ dist: { ...dist, baked } })

    world.armFault({
      kind: 'drop-reply-after-commit',
      path: '/jderest/orchestrator/ORCH_F4211_ADD_LINE',
      times: 1,
    })
    await expect(
      postJson(
        world,
        '/jderest/orchestrator/ORCH_F4211_ADD_LINE',
        inputs({ F4211_DOCO: '240901', F4211_LITM: 'ITEM-1001', F4211_UORG: '5' }),
      ),
    ).rejects.toThrow()

    expect(world.state.f4211Rows()).toHaveLength(1)
    expect(world.state.f4211Rows()[0]).toMatchObject({
      doco: '240901',
      litm: 'ITEM-1001',
      uorg: '5',
    })
    expect(
      world.wireLog.some((event) => event.provenanceId === 'fault.drop-reply-after-commit'),
    ).toBe(true)

    const lines = await postJson(
      world,
      '/jderest/orchestrator/ORCH_F4211_GET_LINES',
      inputs({ F4211_DOCO: '240901' }),
    )
    const linesBody = (await lines.json()) as {
      ServiceRequest1: {
        fs_DATABROWSE_F4211: { data: { gridData: { rowset: Record<string, string>[] } } }
      }
    }
    expect(linesBody.ServiceRequest1.fs_DATABROWSE_F4211.data.gridData.rowset).toHaveLength(1)

    const bakedShell = await fetch(world.jasUrl('baked', { environment: 'JDV920' }))
    expect(bakedShell.status).toBe(200)
    expect(await bakedShell.text()).toContain('/jde/e1pages/baked/home.html')
    const bakedHome = await fetch(world.url('/jde/e1pages/baked/home.html'))
    expect(bakedHome.status).toBe(200)
    expect(await bakedHome.text()).toBe('<!doctype html><title>Baked</title>')
    world.assertNoViolations()
  })
})
