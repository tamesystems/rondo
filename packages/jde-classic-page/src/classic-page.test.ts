import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it } from 'vite-plus/test'

import {
  CLASSIC_PAGE_ENTRY_FILE,
  DEFAULT_ALLOWED_EXTENSIONS,
  injectTrustManifestScriptTag,
  validateClassicPageDirectory,
  validateClassicPageFiles,
} from './classic-page.ts'

const validBuild = ['home.html', 'favicon.svg', 'assets/index-CbvxzYLw.js', 'assets/style.css']

describe('validateClassicPageFiles', () => {
  it('accepts a build with home.html at the root and listed file types', () => {
    expect(CLASSIC_PAGE_ENTRY_FILE).toBe('home.html')
    expect(DEFAULT_ALLOWED_EXTENSIONS.has('html')).toBe(true)
    expect(validateClassicPageFiles(validBuild)).toEqual([])
  })

  it.each([
    ['no entry file', ['index.html'], /home\.html must be at the root/],
    ['a nested entry file', ['dist/home.html'], /home\.html must be at the root/],
    ['an unlisted extension', [...validBuild, 'manifest.json'], /\.json isn't on the default list/],
    ['two extensions', [...validBuild, 'main.abc.js'], /one extension/],
    ['no extension', [...validBuild, 'README'], /one extension/],
    ['a dotfile', [...validBuild, '.env'], /one extension/],
    ['a colon', [...validBuild, 'a:b.js'], /semicolon or colon/],
    ['a semicolon', [...validBuild, 'a;b.js'], /semicolon or colon/],
    ['parent traversal', [...validBuild, '../escape.js'], /without traversal/],
    ['leading slash', [...validBuild, '/assets/app.js'], /without traversal/],
    ['backslash path', [...validBuild, 'assets\\app.js'], /without traversal/],
  ])('rejects %s', (_, paths, message) => {
    expect(validateClassicPageFiles(paths).join('\n')).toMatch(message)
  })

  it('supports custom entryFile and allowedExtensions lists', () => {
    expect(
      validateClassicPageFiles(['start.html', 'data/info.json'], {
        entryFile: 'start.html',
        allowedExtensions: ['html', '.JSON'],
      }),
    ).toEqual([])
  })
})

describe('validateClassicPageDirectory', () => {
  const dirs: string[] = []

  afterEach(() => {
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('validates a directory tree and checks optional maxTotalBytes', () => {
    const dir = mkdtempSync(join(tmpdir(), 'jde-classic-validate-'))
    dirs.push(dir)
    mkdirSync(join(dir, 'assets'), { recursive: true })
    writeFileSync(join(dir, 'home.html'), '<!doctype html><title>Page</title>')
    writeFileSync(join(dir, 'assets', 'app.js'), 'console.error("ok")')

    const okResult = validateClassicPageDirectory(dir)
    expect(okResult.ok).toBe(true)
    expect(okResult.files).toEqual(['assets/app.js', 'home.html'])
    expect(okResult.totalBytes).toBeGreaterThan(20)
    expect(okResult.problems).toEqual([])

    const oversized = validateClassicPageDirectory(dir, { maxTotalBytes: 10 })
    expect(oversized.ok).toBe(false)
    expect(oversized.problems.join('\n')).toMatch(/exceeds limit of 10 bytes/)
  })
})

it('leaves the validation defaults independent of the exported set', () => {
  const exported = DEFAULT_ALLOWED_EXTENSIONS as Set<string>
  exported.delete('html')
  try {
    expect(validateClassicPageFiles(['home.html'])).toEqual([])
  } finally {
    exported.add('html')
  }
})

it('rejects a drive-qualified archive path', () => {
  expect(validateClassicPageFiles(['home.html', 'C:/assets/app.js']).join(' ')).toMatch(/relative/)
})

it('requires the configured entry at the root', () => {
  expect(
    validateClassicPageFiles(['sub/start.html'], { entryFile: 'sub/start.html' }).join(' '),
  ).toMatch(/start.html must be at the root/)
})

it('allows extensionless files when noext is configured', () => {
  expect(
    validateClassicPageFiles(['home.html', 'README'], { allowedExtensions: ['html', 'noext'] }),
  ).toEqual([])
})

it('reports the custom extension policy that rejected the asset', () => {
  expect(
    validateClassicPageFiles(['home.html', 'app.js'], { allowedExtensions: ['html'] }).join(' '),
  ).toMatch(/allowed.*html/)
})

it.each([
  '<!-- trust-manifest.js -->',
  '<!-- <script type="module"></script> -->',
  '<title>trust-manifest.js</title>',
  '<script type="application/json">"trust-manifest.js"</script>',
  '<script type="application/json" src="./trust-manifest.js"></script>',
  '<template><script src="./trust-manifest.js"></script></template>',
])('loads trust before startup with inert markup %s', (prefix) => {
  const app = '<script type="module" src="./app.js"></script>'
  const tag = '<script src="./trust-manifest.js"></script>'
  const injected = injectTrustManifestScriptTag(prefix + app)
  expect(injected).toContain(prefix)
  expect(injected.replace(prefix, '').replaceAll(/>\s+</g, '><').trim()).toBe(tag + app)
  expect(injectTrustManifestScriptTag(injected)).toBe(injected)
})
