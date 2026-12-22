import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

import { checkProductionConfig as jdeCheckProductionConfig } from '@tamesystems/jde-classic-page'
import { afterEach, describe, expect, it } from 'vite-plus/test'

import { createValueDependencyGraph } from '../../../scripts/tier0-purity.ts'
import * as indexBarrel from './index.ts'
import type { ProductionConfigCheckOptions } from './index.ts'
import * as testingBarrel from './testing.ts'
import {
  renderInteractiveE1Shell,
  startInteractiveE1Shell,
  type CapturedStep,
  type HeadlessCaptureOptions,
  type HeadlessSmokeOptions,
  type InteractiveShellOptions,
  type InteractiveShellServerOptions,
  type ReviewGalleryOptions,
} from './testing.ts'

describe('E1 Shell iframe harness', () => {
  const dirs: string[] = []
  afterEach(() => {
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('renders an EnterpriseOne shell pointing at the page under /jde/e1pages/<page>/home.html', () => {
    const html = renderInteractiveE1Shell({
      page: 'stacks',
      pagePath: '/jde/e1pages/stacks/',
      userId: 'OPERATOR1',
    })
    expect(html).toContain('/jde/e1pages/stacks/home.html')
    expect(html).toContain('window.AISProxy = realProxy')
    expect(html).toContain('callService(input, service, reply, version)')
    expect(html).toContain('window.getUserInfo = () =>')
    expect(html).toContain('OPERATOR1')
  })

  it('serves the interactive shell and static page assets while blocking path traversal', async () => {
    const distDir = mkdtempSync(join(tmpdir(), 'e1-shell-dist-'))
    dirs.push(distDir)
    writeFileSync(join(distDir, 'home.html'), '<!doctype html><p>Hello E1</p>')

    const shell = await startInteractiveE1Shell({ page: 'demo', distDir, port: 0 })
    try {
      const rootRes = await fetch(shell.url)
      expect(rootRes.status).toBe(200)
      expect(await rootRes.text()).toContain('/jde/e1pages/demo/home.html')

      const pageRes = await fetch(`${shell.url}jde/e1pages/demo/home.html`)
      expect(pageRes.status).toBe(200)
      expect(pageRes.headers.get('content-type')).toBe('text/html')
      expect(await pageRes.text()).toContain('Hello E1')

      const escapedRes = await fetch(`${shell.url}jde/e1pages/demo/../../etc/passwd`)
      expect(escapedRes.status).toBe(404)
    } finally {
      await shell.close()
    }
  })
})

const REPO_ROOT = resolve(import.meta.dirname, '../../..')
const TESTING_FILE_PATTERN = /(?:^|\/)testing\.tsx?$/
const TESTING_SPECIFIER_PATTERN = /(?:^|\/)testing(?:\.tsx?)?(?:\/|$)/

describe('production vs testing barrel isolation', () => {
  it('keeps /testing files and specifiers unreachable from packages/rondo-packager/src/index.ts', () => {
    const graph = createValueDependencyGraph(REPO_ROOT)
    const closure = graph.getValueClosure('packages/rondo-packager/src/index.ts')

    expect(closure.parseErrors).toEqual([])
    expect(closure.missingFiles).toEqual([])

    const testingFiles = closure.files.filter((file) => TESTING_FILE_PATTERN.test(file))
    expect(testingFiles).toEqual([])

    const testingSpecifiers: string[] = []
    for (const file of closure.files) {
      const mod = graph.getModule(file)
      for (const edge of mod?.valueImports ?? []) {
        if (TESTING_SPECIFIER_PATTERN.test(edge.specifier)) {
          testingSpecifiers.push(`${file} -> ${edge.specifier}`)
        }
      }
    }
    for (const edge of closure.unresolved) {
      if (TESTING_SPECIFIER_PATTERN.test(edge.specifier)) {
        testingSpecifiers.push(`${edge.fromFile} -> ${edge.specifier}`)
      }
    }
    expect(testingSpecifiers).toEqual([])

    for (const name of [
      'runInHeadlessE1Shell',
      'captureInHeadlessE1Shell',
      'startInteractiveE1Shell',
      'renderInteractiveE1Shell',
      'renderReviewGallery',
      'serveStaticDist',
      'findChrome',
    ]) {
      expect(Reflect.get(indexBarrel, name)).toBeUndefined()
    }
  })

  it('exports ./testing in package.json, exposes the harness symbols on ./testing.ts, and routes script callers through it', () => {
    const pkg = JSON.parse(
      readFileSync(resolve(REPO_ROOT, 'packages/rondo-packager/package.json'), 'utf8'),
    ) as { exports?: Record<string, string> }
    expect(pkg.exports?.['./testing']).toBe('./src/testing.ts')

    expect(typeof testingBarrel.runInHeadlessE1Shell).toBe('function')
    expect(typeof testingBarrel.findChrome).toBe('function')
    expect(typeof testingBarrel.renderInteractiveE1Shell).toBe('function')
    expect(typeof testingBarrel.serveStaticDist).toBe('function')
    expect(typeof testingBarrel.startInteractiveE1Shell).toBe('function')
    expect(typeof testingBarrel.captureInHeadlessE1Shell).toBe('function')
    expect(typeof testingBarrel.renderReviewGallery).toBe('function')

    const step: CapturedStep = {
      number: 1,
      id: 'initial',
      title: 'Initial load',
      action: 'Open page',
      check: 'Renders heading',
      file: 'screenshots/01-initial.png',
      width: 1000,
      height: 800,
    }
    const galleryOptions: ReviewGalleryOptions = {
      title: 'Rondo Review',
      description: 'Smoke gallery',
      viewport: '1000x800',
      capturedOn: '2026-12-22',
      steps: [step],
    }
    const galleryHtml = testingBarrel.renderReviewGallery(galleryOptions)
    expect(galleryHtml).toContain('Rondo Review')
    expect(galleryHtml).toContain('screenshots/01-initial.png')

    const shellOptions: InteractiveShellOptions = {
      page: 'stacks',
      pagePath: '/jde/e1pages/stacks/',
    }
    expect(testingBarrel.renderInteractiveE1Shell(shellOptions)).toContain(
      '/jde/e1pages/stacks/home.html',
    )

    // Type-level checks for remaining re-exported option types on ./testing.ts
    const _typeCheck: readonly [
      HeadlessCaptureOptions | undefined,
      HeadlessSmokeOptions | undefined,
      InteractiveShellServerOptions | undefined,
    ] = [undefined, undefined, undefined]
    expect(_typeCheck).toHaveLength(3)

    for (const scriptPath of [
      'scripts/browser-explore.ts',
      'scripts/browser-ltl.ts',
      'scripts/e1-shell.ts',
      'scripts/shots.ts',
      'scripts/smoke-player.ts',
      'scripts/smoke-stacks.ts',
    ]) {
      const source = readFileSync(resolve(REPO_ROOT, scriptPath), 'utf8')
      expect(source).toContain('../packages/rondo-packager/src/testing.ts')
    }
  })

  it('keeps checkProductionConfig exported directly from @tamesystems/jde-classic-page on the root barrel', () => {
    const graph = createValueDependencyGraph(REPO_ROOT)
    const closure = graph.getValueClosure('packages/rondo-packager/src/index.ts')

    expect(closure.files).not.toContain('packages/rondo-packager/src/e1-shell.ts')
    expect(closure.files).not.toContain('packages/rondo-packager/src/e1-capture.ts')
    expect(indexBarrel.checkProductionConfig).toBe(jdeCheckProductionConfig)
    const options: ProductionConfigCheckOptions = {
      appDir: REPO_ROOT,
      sentinels: ['https://sentinel.invalid'],
      env: { VITE_AIS_URL: 'https://sentinel.invalid' },
    }
    expect(() => indexBarrel.checkProductionConfig(options)).toThrow(/buildCommand or vpBin/)
  })
})
