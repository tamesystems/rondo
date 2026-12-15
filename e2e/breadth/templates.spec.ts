import { test, expect } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

import { createWorld } from '@tamesystems/e2e-world/testing'

const ROOT = resolve(process.cwd())
const STUDIO_DIST = resolve(ROOT, 'apps', 'studio', 'dist')
const PLAYER_DIST = resolve(ROOT, 'apps', 'player', 'dist')

interface InventoryItem {
  readonly id: string
  readonly category: string
  readonly label?: string
  readonly stackTitle?: string
}

interface InventoryFile {
  readonly items: readonly InventoryItem[]
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function templateTitles(): readonly {
  readonly id: string
  readonly title: string
  readonly stackTitle: string
}[] {
  const inventory = JSON.parse(
    readFileSync(resolve(ROOT, 'e2e', 'inventory', 'inventory.json'), 'utf8'),
  ) as InventoryFile
  return inventory.items
    .filter((item) => item.category === 'template')
    .map((item) => {
      if (item.label === undefined || item.stackTitle === undefined) {
        throw new Error(`Template inventory item ${item.id} is missing its label or stack title.`)
      }
      return { id: item.id, title: item.label, stackTitle: item.stackTitle }
    })
}

test('templates: every shipped template loads, renders in Run mode, and causes zero World effects', async ({
  browser,
}) => {
  const world = await createWorld({
    dist: { studio: STUDIO_DIST, player: PLAYER_DIST },
    environment: 'JDV920',
    userId: 'INV_USER',
    role: '*ALL',
  })
  const context = await browser.newContext({ viewport: { width: 1000, height: 900 } })
  const page = await context.newPage()
  page.setDefaultTimeout(8_000)
  const templates = templateTitles()
  expect(templates.length).toBeGreaterThan(0)
  try {
    await page.goto(
      world.jasUrl('studio', { environment: 'JDV920', userId: 'INV_USER', role: '*ALL' }),
    )
    const app = page.frameLocator('#e1-classic-page')
    await app.getByRole('tab', { name: 'Run' }).waitFor()
    for (const template of templates) {
      await app.getByRole('button', { name: '+ New' }).click()
      await expect(app.getByRole('heading', { name: 'Create a new Stack' })).toBeVisible()
      await app.getByLabel('Search templates').fill(template.title)
      const card = app.getByRole('button').filter({ hasText: template.title }).first()
      await expect(card).toBeVisible()
      await card.click()
      await expect(app.getByRole('tab', { name: 'Run' })).toHaveAttribute('aria-selected', 'true')
      const heading = app.getByRole('heading', {
        name: new RegExp(escapeRegExp(template.stackTitle)),
      })
      await expect(heading.first()).toBeVisible()
      // Visit Design and back so any template auto-load has a render barrier before the next one.
      await app.getByRole('tab', { name: 'Design' }).click()
      await expect(app.getByRole('region', { name: 'Visual Studio' })).toBeVisible()
      await app.getByRole('tab', { name: 'Run' }).click()
      await expect(heading.first()).toBeVisible()
      const commits = world.wireLog.filter((event) => event.kind === 'commit')
      expect(commits, `template ${template.id} caused an effect in World`).toEqual([])
    }
    world.assertNoViolations()
  } finally {
    await context.close()
    await world.close()
  }
})

test('templates negative control: an unexpected mutation request in the World fails the zero-effects assertion', async () => {
  const world = await createWorld({
    dist: { studio: STUDIO_DIST, player: PLAYER_DIST },
    environment: 'JDV920',
    userId: 'INV_USER',
    role: '*ALL',
  })
  try {
    const response = await fetch(world.url('/jderest/orchestrator/TEMPLATE_UNEXPECTED_MUTATION'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ inputs: [] }),
    })
    expect(response.status).toBe(500)
    expect(world.violations.length).toBeGreaterThan(0)
    expect(() => world.assertNoViolations()).toThrow(/TEMPLATE_UNEXPECTED_MUTATION/)
  } finally {
    await world.close()
  }
})
