import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it } from 'vite-plus/test'

import { defaultTitleFor, parsePageArgs, scaffoldPage } from './new-page.ts'

describe('page scaffolder arguments', () => {
  it('derives a title from kebab-case when omitted', () => {
    expect(defaultTitleFor('order-lookup')).toBe('Order Lookup')
    expect(parsePageArgs(['order-lookup'])).toEqual({
      slug: 'order-lookup',
      title: 'Order Lookup',
    })
  })

  it('accepts an explicit title', () => {
    expect(parsePageArgs(['po-check', 'PO Check'])).toEqual({
      slug: 'po-check',
      title: 'PO Check',
    })
  })

  it.each([[[]], [['BadName']], [['123page']], [['a_b']], [['ok', 'Title', 'extra']]])(
    'refuses invalid arguments %j',
    (args) => {
      expect(typeof parsePageArgs(args)).toBe('string')
    },
  )
})

describe('scaffoldPage', () => {
  const dirs: string[] = []
  afterEach(() => {
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('creates a Classic Page app wired to shared workspace packages and refuses overwrites', () => {
    const root = mkdtempSync(join(tmpdir(), 'e1-new-page-'))
    dirs.push(root)
    const files = scaffoldPage({ root, slug: 'order-lookup', title: 'Order Lookup' })
    expect(files).toContain('apps/order-lookup/package.json')
    expect(files).toContain('apps/order-lookup/vite.config.ts')
    expect(files).toContain('apps/order-lookup/index.html')
    expect(existsSync(join(root, 'apps/order-lookup/app/order-lookup/App.tsx'))).toBe(true)

    const manifest = JSON.parse(
      readFileSync(join(root, 'apps/order-lookup/package.json'), 'utf8'),
    ) as { name: string; dependencies: Record<string, string> }
    expect(manifest.name).toBe('@tamesystems/rondo-order-lookup')
    expect(manifest.dependencies['@tamesystems/rondo-host']).toBe('workspace:*')
    expect(manifest.dependencies['@tamesystems/rondo-ui']).toBe('workspace:*')

    expect(() => scaffoldPage({ root, slug: 'order-lookup', title: 'Order Lookup' })).toThrow(
      /already exists/,
    )
  })
})
