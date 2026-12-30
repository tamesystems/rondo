import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vite-plus/test'

import {
  deriveFeatureInventory,
  InventoryShapeError,
  inventorySummary,
} from '../e2e/inventory/derive.ts'

const ROOT = resolve(import.meta.dirname, '..')
const tempDirs: string[] = []
const SOURCE_FILES = [
  'apps/studio/app/stacks/App.tsx',
  'apps/studio/app/stacks/DiscoverPanel.tsx',
  'apps/studio/app/stacks/workbench-overlay.ts',
  'apps/studio/app/stacks/studio/studio-overlay.ts',
  'apps/studio/app/stacks/templates.ts',
  'apps/studio/app/stacks/handheld-templates.ts',
  'apps/studio/app/stacks/ignition-templates.ts',
  'apps/studio/app/stacks/lighthouse-templates.ts',
  'apps/studio/app/stacks/lighthouse-wave3-templates.ts',
  'packages/rondo-stacks/src/spec.ts',
  'packages/rondo-stacks/src/session-types.ts',
  'packages/rondo-stacks/src/stack-session.ts',
  'apps/player/app/player/App.tsx',
  'packages/rondo-ignition-web/src/IgnitionStackHost.tsx',
  'apps/web/app/router.ts',
]
const SOURCE_DIRS = ['apps/player-android/src']

function copySources(): string {
  const temp = mkdtempSync(join(tmpdir(), 'rondo-inventory-'))
  tempDirs.push(temp)
  for (const file of SOURCE_FILES) {
    const target = join(temp, file)
    mkdirSync(dirname(target), { recursive: true })
    cpSync(join(ROOT, file), target, { recursive: false })
  }
  for (const dir of SOURCE_DIRS) {
    cpSync(join(ROOT, dir), join(temp, dir), { recursive: true })
  }
  return temp
}

function replaceOnce(path: string, search: string, replacement: string): void {
  const source = readFileSync(path, 'utf8')
  const index = source.indexOf(search)
  if (index < 0) {
    throw new Error(`Fixture marker not found: ${search}`)
  }
  writeFileSync(
    path,
    `${source.slice(0, index)}${replacement}${source.slice(index + search.length)}`,
  )
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('code-derived feature inventory', () => {
  it('derives every required category with stable ids from the real product source', () => {
    const inventory = deriveFeatureInventory(ROOT)
    const summary = inventorySummary(inventory)
    expect(summary['studio-screen']).toBeGreaterThan(0)
    expect(summary['studio-modal']).toBeGreaterThan(0)
    expect(summary['block']).toBe(15)
    expect(summary['action']).toBeGreaterThan(20)
    expect(summary['template']).toBe(23)
    expect(summary['command']).toBe(11)
    expect(summary['player-classic']).toBeGreaterThan(0)
    expect(summary['player-ignition']).toBeGreaterThan(0)
    expect(summary['player-android']).toBeGreaterThan(0)
    expect(summary['web-page']).toBe(4)
    const ids = inventory.items.map((item) => item.id)
    expect(new Set(ids).size).toBe(ids.length)
    expect(ids).toContain('block:decisionBar')
    expect(ids).toContain('template:blank')
    expect(ids).toContain('command:reconcile-checkpoint')
    expect(ids).toContain('web:page:docs')
    expect(ids).toContain('studio:modal:publish')
    expect(ids).toContain('studio:modal:promotion')
    expect(ids).toContain('player:android:SignInScreen')
  })

  it('fails loudly when a source no longer has the expected shape', () => {
    const temp = copySources()
    writeFileSync(join(temp, 'packages/rondo-stacks/src/spec.ts'), 'export const moved = true\n')
    expect(() => deriveFeatureInventory(temp)).toThrow(InventoryShapeError)
    expect(() => deriveFeatureInventory(temp)).toThrow(/StackBlock/)
  })

  it('shows a newly added block kind, template and web route automatically in a temp fixture', () => {
    const temp = copySources()
    const specPath = join(temp, 'packages/rondo-stacks/src/spec.ts')
    replaceOnce(
      specPath,
      '\n\nexport interface StackCardGuard',
      "\n  | { readonly kind: 'marquee'; readonly id: string }\n\nexport interface StackCardGuard",
    )
    const templatesPath = join(temp, 'apps/studio/app/stacks/templates.ts')
    const templatesSource = readFileSync(templatesPath, 'utf8')
    const closing = templatesSource.indexOf('\n]\n\nfunction buildHandheldTransferFormBlock')
    if (closing < 0) {
      throw new Error('Templates fixture closing marker not found')
    }
    const entry = `\n  {\n    id: 'temp-template',\n    title: 'Temp Template',\n    category: 'Test',\n    icon: 'plus',\n    description: 'Fixture template',\n    build: buildBlankStack,\n  },`
    writeFileSync(
      templatesPath,
      `${templatesSource.slice(0, closing)}${entry}${templatesSource.slice(closing)}`,
    )
    const routerPath = join(temp, 'apps/web/app/router.ts')
    replaceOnce(
      routerPath,
      "  | { readonly kind: 'not-found'; readonly path: string }",
      "  | { readonly kind: 'not-found'; readonly path: string }\n  | { readonly kind: 'changelog' }",
    )

    const inventory = deriveFeatureInventory(temp)
    const ids = inventory.items.map((item) => item.id)
    expect(ids).toContain('block:marquee')
    expect(ids).toContain('template:temp-template')
    expect(ids).toContain('web:page:changelog')
  })
})
