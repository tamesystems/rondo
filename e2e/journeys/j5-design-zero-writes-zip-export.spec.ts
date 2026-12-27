import { test, expect, type Page } from '@playwright/test'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { inflateRawSync } from 'node:zlib'

import { createWorld, type World } from '@tamesystems/e2e-world/testing'

// J5: Studio Design mode sends 0 writes while exercising controls/previews; switching to Run
// mode lands >= 1 write in World state; downloading the Classic Page ZIP export from Studio
// and unpacking/serving it unchanged in a clean iframe & clean origin runs standalone and
// executes cleanly against the World. Negative control removes stack.js from the unpacked ZIP
// and proves the exported Classic Page fails closed with zero AIS dispatch.

const ROOT = resolve(process.cwd())
const STUDIO_DIST = resolve(ROOT, 'apps', 'studio', 'dist')
const PLAYER_DIST = resolve(ROOT, 'apps', 'player', 'dist')
const STACK_ID = 'e2e-j5-order-entry'
const ADD_LINE_ORCH = '/jderest/orchestrator/ORCH_F4211_ADD_LINE'
const GET_LINES_ORCH = '/jderest/orchestrator/ORCH_F4211_GET_LINES'

function buildJ5OrderStackSpec(): Record<string, unknown> {
  return {
    version: 1,
    meta: {
      id: STACK_ID,
      title: 'J5 Order Entry',
      subtitle: 'Design zero-writes and standalone Classic Page ZIP witness',
      targets: ['e1'],
    },
    orchestrations: {
      getOrderLines: {
        name: 'ORCH_F4211_GET_LINES',
        label: 'Refresh lines',
        mode: 'query',
        inputFormat: 'inputs',
        resultPath: 'ServiceRequest1.fs_DATABROWSE_F4211.data.gridData.rowset',
      },
      addOrderLine: {
        name: 'ORCH_F4211_ADD_LINE',
        label: 'Add order line',
        mode: 'mutation',
        inputFormat: 'inputs',
        confirmationEvidence: { requiredKeys: ['F4211_LNID'] },
        confirmTitle: 'Confirm J5 F4211 write',
        confirmMessage: 'Write this sales order line into JD Edwards F4211?',
        confirmActionLabel: 'Confirm J5 write',
      },
    },
    initialState: {
      orderNumber: '250501',
      itemNumber: 'ITEM-J5',
      quantity: '3',
      orderLines: [],
    },
    initialCard: 'main',
    cards: [
      {
        id: 'main',
        title: 'J5 Order Entry',
        blocks: [
          {
            kind: 'section',
            id: 'entry-section',
            title: 'Order line entry',
            blocks: [
              {
                kind: 'form',
                id: 'entry-form',
                columns: 2,
                fields: [
                  {
                    id: 'order-number',
                    label: 'Order Number',
                    stateKey: 'orderNumber',
                    kind: 'text',
                    required: true,
                  },
                  {
                    id: 'item-number',
                    label: 'Item Number',
                    stateKey: 'itemNumber',
                    kind: 'text',
                    required: true,
                  },
                  {
                    id: 'quantity',
                    label: 'Quantity',
                    stateKey: 'quantity',
                    kind: 'text',
                    required: true,
                  },
                ],
                actions: [
                  {
                    id: 'add-order-line',
                    label: 'Add order line',
                    variant: 'primary',
                    actions: [
                      {
                        type: 'callOrchestration',
                        binding: 'addOrderLine',
                        inputs: {
                          F4211_DOCO: { $state: 'orderNumber' },
                          F4211_DCTO: 'SO',
                          F4211_LITM: { $state: 'itemNumber' },
                          F4211_MCU: '00030',
                          F4211_UORG: { $state: 'quantity' },
                        },
                        onFailure: [
                          {
                            type: 'callOrchestration',
                            binding: 'getOrderLines',
                            inputs: {
                              F4211_DOCO: { $state: 'orderNumber' },
                            },
                            targetStateKey: 'orderLines',
                          },
                        ],
                      },
                    ],
                  },
                  {
                    id: 'refresh-lines',
                    label: 'Refresh lines',
                    variant: 'secondary',
                    actions: [
                      {
                        type: 'callOrchestration',
                        binding: 'getOrderLines',
                        inputs: {
                          F4211_DOCO: { $state: 'orderNumber' },
                        },
                        targetStateKey: 'orderLines',
                      },
                    ],
                  },
                ],
              },
              {
                kind: 'table',
                id: 'lines-table',
                title: 'Order lines',
                rowsPath: 'orderLines',
                emptyMessage: 'No order lines loaded.',
                columns: [
                  { key: 'F4211_DOCO', label: 'Order' },
                  { key: 'F4211_LITM', label: 'Item' },
                  { key: 'F4211_UORG', label: 'Quantity' },
                ],
              },
            ],
          },
        ],
      },
    ],
  }
}

const EOCD_SIG = 0x06054b50
const CENTRAL_SIG = 0x02014b50
const LOCAL_SIG = 0x04034b50

function findEocdOffset(zip: Buffer): number {
  for (let pos = zip.length - 22; pos >= Math.max(0, zip.length - 65_557); pos -= 1) {
    if (zip.readUInt32LE(pos) === EOCD_SIG) {
      return pos
    }
  }
  throw new Error('Downloaded Classic Page ZIP is missing its End of Central Directory record.')
}

function unpackZipToDir(zip: Buffer, targetDir: string): string[] {
  const eocdOffset = findEocdOffset(zip)
  const entryCount = zip.readUInt16LE(eocdOffset + 10)
  let offset = zip.readUInt32LE(eocdOffset + 16)
  const extracted: string[] = []
  const root = resolve(targetDir)

  for (let index = 0; index < entryCount; index += 1) {
    if (zip.readUInt32LE(offset) !== CENTRAL_SIG) {
      throw new Error(`Invalid central directory header at byte ${offset}.`)
    }
    const method = zip.readUInt16LE(offset + 10)
    const compressedSize = zip.readUInt32LE(offset + 20)
    const nameLen = zip.readUInt16LE(offset + 28)
    const extraLen = zip.readUInt16LE(offset + 30)
    const commentLen = zip.readUInt16LE(offset + 32)
    const localHeaderOffset = zip.readUInt32LE(offset + 42)
    const name = zip.subarray(offset + 46, offset + 46 + nameLen).toString('utf8')
    offset += 46 + nameLen + extraLen + commentLen

    if (zip.readUInt32LE(localHeaderOffset) !== LOCAL_SIG) {
      throw new Error(`Invalid local file header for "${name}".`)
    }
    const localNameLen = zip.readUInt16LE(localHeaderOffset + 26)
    const localExtraLen = zip.readUInt16LE(localHeaderOffset + 28)
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen
    const raw = zip.subarray(dataStart, dataStart + compressedSize)
    const bytes = method === 0 ? raw : inflateRawSync(raw)

    const outPath = resolve(root, name)
    const rel = relative(root, outPath)
    if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) {
      throw new Error(`Refusing unsafe ZIP entry path "${name}".`)
    }
    mkdirSync(dirname(outPath), { recursive: true })
    writeFileSync(outPath, bytes)
    extracted.push(name)
  }
  return extracted
}

async function importJ5Stack(app: ReturnType<Page['frameLocator']>): Promise<void> {
  const more = app.getByLabel('More Stack tools')
  await expect(more).toBeVisible()
  await more.click()
  await app.getByRole('button', { name: 'Import .stack.json' }).click()
  const dialog = app.getByRole('dialog', { name: /Import \.stack\.json/ })
  await expect(dialog).toBeVisible()
  await dialog.locator('input[type="file"]').setInputFiles({
    name: `${STACK_ID}.stack.json`,
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(buildJ5OrderStackSpec(), null, 2)),
  })
  await expect(dialog.getByText('J5 Order Entry')).toBeVisible()
  await expect(dialog.getByText('Valid Stack')).toBeVisible()
  await dialog.getByRole('button', { name: 'Import Stack' }).click()
  await expect(app.getByText('Imported J5 Order Entry')).toBeVisible()
  if (await app.getByRole('button', { name: 'Import .stack.json' }).isVisible()) {
    await more.click()
  }
}

async function exerciseDesignModeWithoutWrites(
  app: ReturnType<Page['frameLocator']>,
  world: World,
): Promise<void> {
  await expect(app.getByRole('tab', { name: 'Design' })).toHaveAttribute('aria-selected', 'true')
  await expect(app.getByRole('region', { name: 'Visual Studio' })).toBeVisible()
  const sinceDesign = world.wireLog.length

  // Toggle structure outline and flow map, open/close preflight, click the mutation button
  // on the Design canvas, and insert + undo a block while staying in Design mode.
  const outlineToggle = app.getByRole('button', { name: 'Toggle structure outline' })
  if ((await outlineToggle.getAttribute('aria-pressed')) !== 'true') {
    await outlineToggle.click()
  }
  await expect(app.getByLabel('App outline and resources')).toBeVisible()
  await app.getByRole('button', { name: 'Toggle workflow flow map' }).click()
  await expect(app.getByRole('region', { name: 'Workflow flow map' })).toBeVisible()
  await app.getByRole('button', { name: 'Toggle workflow flow map' }).click()

  await app.locator('[aria-label^="Safety preflight:"]').click()
  await expect(app.getByRole('dialog', { name: 'Safety preflight checklist' })).toBeVisible()
  await app.getByLabel('Close preflight checklist').click()

  await app.getByRole('button', { name: 'Add order line' }).first().click()

  await app.getByRole('button', { name: '+ Add block' }).first().click()
  const addBlock = app.getByRole('dialog', { name: 'Add a block' })
  await addBlock.locator('[data-block-picker-option="banner"]').click()
  await expect(addBlock).toHaveCount(0)
  await app.getByRole('button', { name: 'Undo last change' }).click()

  const designWriteEvents = world.wireLog.filter(
    (event) =>
      event.seq > sinceDesign &&
      (event.kind === 'commit' || (event.kind === 'accept' && event.path === ADD_LINE_ORCH)),
  )
  expect(designWriteEvents, 'Design mode must send 0 writes to the World').toEqual([])
  expect(world.state.f4211Rows()).toEqual([])
}

async function exportClassicPageZipFromStudio(
  studioPage: Page,
  studioApp: ReturnType<Page['frameLocator']>,
): Promise<Buffer> {
  await studioApp.getByRole('button', { name: 'Export / Deploy' }).click()
  const exportDialog = studioApp.getByRole('dialog', { name: /^Export / })
  await expect(exportDialog).toBeVisible()

  const downloadPromise = studioPage.waitForEvent('download')
  await exportDialog.getByRole('button', { name: 'Download Classic Page' }).click()
  const download = await downloadPromise
  expect(download.suggestedFilename()).toBe(`${STACK_ID}-classic-page.zip`)
  await expect(exportDialog.getByText(`Exported ${STACK_ID}-classic-page.zip`)).toBeVisible()
  const downloadPath = await download.path()
  if (downloadPath === null) {
    throw new Error('Playwright did not persist the downloaded Classic Page ZIP to disk.')
  }
  return readFileSync(downloadPath)
}

async function verifyBakedZipRunsInCleanIframe(bakedPage: Page, bakedWorld: World): Promise<void> {
  const consoleErrors: string[] = []
  const pageErrors: string[] = []
  bakedPage.on('console', (msg) => {
    if (msg.type() === 'error') {
      consoleErrors.push(msg.text())
    }
  })
  bakedPage.on('pageerror', (err) => {
    pageErrors.push(err.message)
  })

  await bakedPage.goto(
    bakedWorld.jasUrl('baked', {
      environment: 'JDV920',
      userId: 'J5_OPERATOR',
      role: '*ALL',
    }),
  )
  const bakedApp = bakedPage.frameLocator('#e1-classic-page')
  await expect(bakedApp.getByText('J5 Order Entry', { exact: true }).first()).toBeVisible()
  // Confirm this is the standalone baked Classic Page, not the Studio workbench.
  await expect(bakedApp.getByRole('tab', { name: 'Design' })).toHaveCount(0)
  await expect(bakedApp.getByRole('tab', { name: 'JSON' })).toHaveCount(0)

  const sinceWrite = bakedWorld.wireLog.length
  const writeCommit = bakedWorld.waitForEvent(
    'commit',
    (event) => event.path === ADD_LINE_ORCH && event.commit?.resource === 'f4211-write',
    { sinceSeq: sinceWrite },
  )
  await bakedApp.getByRole('button', { name: 'Add order line' }).click()
  const confirmDialog = bakedApp.getByRole('dialog', { name: 'Confirm J5 F4211 write' })
  await expect(confirmDialog).toBeVisible()
  await confirmDialog.getByRole('button', { name: 'Confirm J5 write' }).click()
  await writeCommit
  await bakedWorld.waitForEvent(
    'reply',
    (event) => event.path === ADD_LINE_ORCH && event.status === 200,
    { sinceSeq: sinceWrite, timeoutMs: 10_000 },
  )

  expect(bakedWorld.state.f4211Rows()).toEqual([
    {
      doco: '250501',
      dcto: 'SO',
      lnid: '1000',
      litm: 'ITEM-J5',
      mcu: '00030',
      uorg: '3',
    },
  ])

  const sinceRefresh = bakedWorld.wireLog.length
  await bakedApp.getByRole('button', { name: 'Refresh lines' }).click()
  await bakedWorld.waitForEvent(
    'reply',
    (event) => event.path === GET_LINES_ORCH && event.status === 200,
    { sinceSeq: sinceRefresh, timeoutMs: 10_000 },
  )
  await expect(bakedApp.getByText('250501', { exact: true }).first()).toBeVisible()
  await expect(bakedApp.getByText('ITEM-J5', { exact: true }).first()).toBeVisible()
  expect(consoleErrors).toEqual([])
  expect(pageErrors).toEqual([])
}

test('J5: Design sends 0 writes, Run lands >= 1 write, and downloaded Classic Page ZIP runs unchanged in a clean iframe', async ({
  browser,
}) => {
  const studioWorld = await createWorld({
    dist: { studio: STUDIO_DIST, player: PLAYER_DIST },
    environment: 'JDV920',
    userId: 'J5_AUTHOR',
    role: '*ALL',
  })
  const unpackDir = mkdtempSync(join(tmpdir(), 'rondo-j5-zip-'))
  const studioContext = await browser.newContext({ acceptDownloads: true })
  let bakedWorld: World | undefined
  try {
    const studioPage = await studioContext.newPage()
    const studioApp = studioPage.frameLocator('#e1-classic-page')
    await studioPage.goto(
      studioWorld.jasUrl('studio', {
        environment: 'JDV920',
        userId: 'J5_AUTHOR',
        role: '*ALL',
      }),
    )
    await importJ5Stack(studioApp)

    // 1. Design mode: 0 writes hit World dispatch log or state.
    await exerciseDesignModeWithoutWrites(studioApp, studioWorld)

    // 2. Run mode: >= 1 write lands cleanly in World state.
    await studioApp.getByRole('tab', { name: 'Run' }).click()
    const sinceRun = studioWorld.wireLog.length
    const runCommit = studioWorld.waitForEvent(
      'commit',
      (event) => event.path === ADD_LINE_ORCH && event.commit?.resource === 'f4211-write',
      { sinceSeq: sinceRun },
    )
    await studioApp.getByRole('button', { name: 'Add order line' }).click()
    const runConfirm = studioApp.getByRole('dialog', { name: 'Confirm J5 F4211 write' })
    await expect(runConfirm).toBeVisible()
    await runConfirm.getByRole('button', { name: 'Confirm J5 write' }).click()
    await runCommit
    await studioWorld.waitForEvent(
      'reply',
      (event) => event.path === ADD_LINE_ORCH && event.status === 200,
      { sinceSeq: sinceRun, timeoutMs: 10_000 },
    )
    expect(studioWorld.state.f4211Rows().length).toBeGreaterThanOrEqual(1)
    expect(studioWorld.state.f4211Rows()[0]).toMatchObject({
      doco: '250501',
      litm: 'ITEM-J5',
      uorg: '3',
    })

    // 3. Export Classic Page ZIP from Studio, unpack unchanged, serve in a clean origin + iframe.
    const zipBytes = await exportClassicPageZipFromStudio(studioPage, studioApp)
    const files = unpackZipToDir(zipBytes, unpackDir)
    expect(files).toContain('home.html')
    expect(files).toContain('stack.js')
    expect(files.some((file) => /^assets\/.+\.js$/.test(file))).toBe(true)
    const bakedHtml = readFileSync(join(unpackDir, 'home.html'), 'utf8')
    expect(bakedHtml).toContain('<meta name="rondo-baked" content="1" />')
    expect(bakedHtml).toMatch(
      /<script src="\.\/stack\.js"(?: integrity="sha384-[A-Za-z0-9+/=]+")?><\/script>/,
    )
    studioWorld.assertNoViolations()
    await studioContext.close()

    bakedWorld = await createWorld({
      dist: { studio: STUDIO_DIST, player: PLAYER_DIST, baked: unpackDir },
      environment: 'JDV920',
      userId: 'J5_OPERATOR',
      role: '*ALL',
    })
    expect(bakedWorld.origin).not.toBe(studioWorld.origin)
    expect(bakedWorld.state.f4211Rows()).toEqual([])

    const bakedContext = await browser.newContext()
    try {
      await verifyBakedZipRunsInCleanIframe(await bakedContext.newPage(), bakedWorld)
      bakedWorld.assertNoViolations()
    } finally {
      await bakedContext.close()
    }

    // Negative control: corrupting stack.js in the unpacked Classic Page fails closed with zero AIS dispatch.
    writeFileSync(
      join(unpackDir, 'stack.js'),
      'globalThis.__E1_BAKED_STACK__ = { version: 999 };\n',
    )
    const brokenContext = await browser.newContext()
    try {
      const brokenPage = await brokenContext.newPage()
      const sinceBroken = bakedWorld.wireLog.length
      await brokenPage.goto(
        bakedWorld.jasUrl('baked', {
          environment: 'JDV920',
          userId: 'J5_OPERATOR',
          role: '*ALL',
        }),
      )
      const brokenApp = brokenPage.frameLocator('#e1-classic-page')
      await expect(
        brokenApp.getByText(/Classic Page stack (?:package is missing|configuration is invalid)/),
      ).toBeVisible()
      await expect(brokenApp.getByRole('button', { name: 'Add order line' })).toHaveCount(0)
      expect(
        bakedWorld.wireLog.some(
          (event) => event.seq > sinceBroken && event.path.startsWith('/jderest/'),
        ),
        'broken baked Classic Page must dispatch zero AIS requests',
      ).toBe(false)
      bakedWorld.assertNoViolations()
    } finally {
      await brokenContext.close()
    }
  } finally {
    await studioContext.close().catch(() => undefined)
    if (bakedWorld !== undefined) {
      await bakedWorld.close()
    }
    await studioWorld.close()
    rmSync(unpackDir, { recursive: true, force: true })
  }
})
