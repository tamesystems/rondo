import { test, expect, type Browser, type Page } from '@playwright/test'
import { resolve } from 'node:path'

import { createWorld, type World } from '@tamesystems/e2e-world/testing'

const ROOT = resolve(process.cwd())
const STUDIO_DIST = resolve(ROOT, 'apps', 'studio', 'dist')
const PLAYER_DIST = resolve(ROOT, 'apps', 'player', 'dist')
const STACK_ID = 'r8-player-stack'

function playerStackSpec(): Record<string, unknown> {
  return {
    version: 1,
    meta: {
      id: STACK_ID,
      title: 'R8 Player Stack',
      subtitle: 'Player witness stack',
      targets: ['e1'],
    },
    orchestrations: {},
    initialState: { count: '0' },
    initialCard: 'main',
    cards: [
      {
        id: 'main',
        title: 'Main',
        blocks: [
          {
            kind: 'banner',
            id: 'welcome',
            tone: 'info',
            message: 'R8 Player banner',
          },
          {
            kind: 'facts',
            id: 'counter',
            title: 'Counter',
            items: [{ label: 'Count', value: { $state: 'count' } }],
          },
          {
            kind: 'actions',
            id: 'actions',
            buttons: [
              {
                id: 'increment',
                label: 'Increment',
                variant: 'primary',
                actions: [{ type: 'setState', key: 'count', value: '1' }],
              },
            ],
          },
        ],
      },
    ],
  }
}

async function startPlayer(browser: Browser): Promise<{
  readonly world: World
  readonly page: Page
  readonly app: ReturnType<Page['frameLocator']>
}> {
  const world = await createWorld({
    dist: { studio: STUDIO_DIST, player: PLAYER_DIST },
    environment: 'JDV920',
    userId: 'PLAYER_OP',
    role: '*ALL',
  })
  world.state.seedPublishedStack({
    stackId: STACK_ID,
    title: 'R8 Player Stack',
    subtitle: 'Player witness stack',
    category: 'Operations',
    role: '*ALL',
    mode: 'QUERY',
    status: 'PUBLISHED',
    version: '1.0.0',
    specBytes: JSON.stringify(playerStackSpec()),
  })
  const context = await browser.newContext({ viewport: { width: 1000, height: 900 } })
  const page = await context.newPage()
  page.setDefaultTimeout(8_000)
  await page.goto(
    world.jasUrl('player', { environment: 'JDV920', userId: 'PLAYER_OP', role: '*ALL' }),
  )
  const app = page.frameLocator('#e1-classic-page')
  await expect(app.getByText('R8 Player Stack', { exact: true }).first()).toBeVisible()
  return { world, page, app }
}

test('Classic Player screens: launcher, rendered Stack, personalize panel and embedded view render', async ({
  browser,
}) => {
  const session = await startPlayer(browser)
  try {
    const { app, page, world } = session
    await expect(app.getByRole('button', { name: 'Open', exact: true })).toBeVisible()
    await expect(app.getByRole('button', { name: 'Pin' })).toBeVisible()
    await expect(app.getByRole('button', { name: 'Copy link' })).toBeVisible()
    await expect(app.getByLabel('Find an app by name or category')).toBeVisible()

    await app.getByLabel('Find an app by name or category').fill('zzz-no-match')
    await expect(app.getByText('No matching apps')).toBeVisible()
    await app.getByLabel('Find an app by name or category').fill('R8 Player')
    await app.getByRole('button', { name: 'Open', exact: true }).click()

    await expect(app.getByText('R8 Player banner')).toBeVisible()
    const factsRegion = app.getByText('Counter').first()
    await expect(factsRegion).toBeVisible()
    await expect(app.getByText('Count', { exact: true })).toBeVisible()
    await expect(app.getByText('0', { exact: true }).first()).toBeVisible()
    await app.getByRole('button', { name: 'Increment' }).click()
    await expect(app.getByText('1', { exact: true }).first()).toBeVisible()

    await app.getByRole('button', { name: 'Personalize' }).click()
    await expect(app.getByText('Personalize this view (your browser only)')).toBeVisible()
    await app.getByLabel('Your title for this page').fill('Custom Player Title')
    await expect(app.getByLabel('Your title for this page')).toHaveValue('Custom Player Title')
    await app.getByRole('button', { name: 'Reset to default' }).click()
    await expect(app.getByLabel('Your title for this page')).toHaveValue('')

    const embeddedPage = await page.context().newPage()
    embeddedPage.setDefaultTimeout(8_000)
    await embeddedPage.goto(
      world.jasUrl('player', {
        environment: 'JDV920',
        userId: 'PLAYER_OP',
        role: '*ALL',
        stackId: STACK_ID,
        embed: true,
      }),
    )
    const embedded = embeddedPage.frameLocator('#e1-classic-page')
    await expect(embedded.locator('[data-embed-mode="cafeone"]')).toBeVisible()
    await expect(embedded.getByText('R8 Player banner')).toBeVisible()
    await expect(embedded.getByRole('button', { name: 'All apps' })).toHaveCount(0)
    await embeddedPage.close()
    world.assertNoViolations()
  } finally {
    await session.page.context().close()
    await session.world.close()
  }
})

test('Classic Player negative control: an invalid trust manifest refuses boot with an explanation', async ({
  browser,
}) => {
  const world = await createWorld({
    dist: { studio: STUDIO_DIST, player: PLAYER_DIST },
    environment: 'JDV920',
    userId: 'PLAYER_OP',
    role: '*ALL',
  })
  world.state.seedPublishedStack({
    stackId: STACK_ID,
    title: 'R8 Player Stack',
    role: '*ALL',
    specBytes: JSON.stringify(playerStackSpec()),
  })
  world.setTrustScript('globalThis.__RONDO_TRUST_MANIFEST_JSON__ = "{\\"version\\":1}";\n')
  const context = await browser.newContext({ viewport: { width: 1000, height: 900 } })
  const page = await context.newPage()
  page.setDefaultTimeout(8_000)
  try {
    await page.goto(
      world.jasUrl('player', { environment: 'JDV920', userId: 'PLAYER_OP', role: '*ALL' }),
    )
    const app = page.frameLocator('#e1-classic-page')
    await expect(app.getByText('Player trust configuration is invalid')).toBeVisible()
    await expect(
      app.getByText(/Re-package the Classic Page with a valid trust manifest/),
    ).toBeVisible()
    await expect(app.getByRole('button', { name: 'Open', exact: true })).toHaveCount(0)
  } finally {
    await context.close()
    await world.close()
  }
})
