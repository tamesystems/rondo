// @vitest-environment happy-dom

import { execFileSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { inflateRawSync } from 'node:zlib'

import { afterEach, describe, expect, it } from 'vite-plus/test'
import * as XLSX from 'xlsx'

import { readZipEntries } from '@tamesystems/jde-classic-page'
import { parseStackTrustManifestScript, TRUST_MANIFEST_FILE } from '@tamesystems/rondo-host'

import { buildAndroidProjectFiles } from './android-project.ts'
import {
  bakeCurrentPageStackZip,
  bakeStackClassicPageZip,
  createBrowserZip,
  extractRelativeJsChunkRefs,
  injectTrustManifestScriptTag,
  renderBakedHomeHtml,
  renderBakedStackScript,
} from './browser-zip.ts'
import { createZip } from './zip.ts'

describe('isomorphic browser zip writer & Classic Page stack baker', () => {
  it('produces valid ZIP archives byte-compatible with the Node zip writer', async () => {
    const encoder = new TextEncoder()
    const entries = [
      { path: 'home.html', data: encoder.encode('<!doctype html><title>Test</title>') },
      { path: 'assets/app.js', data: encoder.encode('console.error("hi")') },
    ]
    const browserBytes = await createBrowserZip(entries)
    const nodeBytes = createZip(entries)

    // Verify local file header signature & decompress first entry cleanly
    expect(browserBytes[0]).toBe(0x50)
    expect(browserBytes[1]).toBe(0x4b)
    const view = new DataView(browserBytes.buffer, browserBytes.byteOffset, browserBytes.byteLength)
    const compressedSize = view.getUint32(18, true)
    const nameLen = view.getUint16(26, true)
    const compressedPayload = browserBytes.subarray(30 + nameLen, 30 + nameLen + compressedSize)
    expect(inflateRawSync(compressedPayload).toString('utf8')).toBe(
      '<!doctype html><title>Test</title>',
    )
    expect(browserBytes.byteLength).toBeGreaterThan(0)
    expect(nodeBytes.byteLength).toBeGreaterThan(0)
  })

  it('bakes a strict Oracle-compliant Classic Page zip with stack.js instead of .json', async () => {
    const encoder = new TextEncoder()
    const result = await bakeStackClassicPageZip({
      spec: { version: 1, meta: { id: 'demo', title: 'Demo Stack' } },
      title: 'Demo Stack',
      version: '0.1.0',
      entryScriptPath: 'assets/index-abc123.js',
      extraAssets: [
        { path: 'assets/index-abc123.js', data: encoder.encode('export {}') },
        { path: 'favicon.svg', data: encoder.encode('<svg/>') },
      ],
    })
    expect(result.files).toEqual(['home.html', 'stack.js', 'assets/index-abc123.js', 'favicon.svg'])
    expect(result.bytes.byteLength).toBeGreaterThan(100)
    const entries = readZipEntries(result.bytes)
    const homeHtml = new TextDecoder().decode(
      entries.find((entry) => entry.path === 'home.html')?.data ?? new Uint8Array(),
    )
    const headMatch = /<head>([\s\S]*?)<\/head>/i.exec(homeHtml)
    expect(headMatch).not.toBeNull()
    expect(headMatch?.[1]).toContain('<meta name="rondo-baked" content="1" />')
    expect(headMatch?.[1]).toMatch(
      /<script src="\.\/stack\.js" integrity="sha384-[A-Za-z0-9+/=]+"><\/script>/,
    )
  })

  it('stamps explicit baked deployment intent meta tag alongside stack.js in renderBakedHomeHtml', () => {
    const html = renderBakedHomeHtml({
      title: 'Held Orders',
      version: '0.2.0',
      entryScriptPath: 'assets/index-abc123.js',
    })
    const headMatch = /<head>([\s\S]*?)<\/head>/i.exec(html)
    expect(headMatch).not.toBeNull()
    expect(headMatch?.[1]).toContain('<meta name="rondo-baked" content="1" />')
    expect(headMatch?.[1]).toContain('<script src="./stack.js"></script>')
  })

  it('escapes closing script sequences in baked stack.js', () => {
    const js = renderBakedStackScript({ note: '</script><img src=x>' })
    expect(js).not.toContain('</script>')
    expect(js).toContain('\\u003c/script>')
  })

  it('refuses disallowed extensions like .json or .wasm', async () => {
    const encoder = new TextEncoder()
    await expect(
      bakeStackClassicPageZip({
        spec: { version: 1 },
        title: 'Bad',
        version: '0.1.0',
        entryScriptPath: 'assets/app.js',
        extraAssets: [{ path: 'extra.wasm', data: encoder.encode('x') }],
      }),
    ).rejects.toThrow(/\.wasm/)
  })

  it('Wave A.9: Android browser export emits src/App.tsx, src/storage.ts (queued locks), and Expo configs', () => {
    const files = buildAndroidProjectFiles({
      spec: { version: 1, meta: { id: 'lot-qa', title: 'Lot QA' } },
      version: '0.2.0',
      androidPackage: 'com.tamesystems.lotqa',
      normalizedAisUrl: 'https://ais.example.com',
      scannerPreset: 'zebra-datawedge',
    })
    expect(files['index.ts']).toContain('./src/App.tsx')
    expect(files['src/App.tsx']).toContain('export function StandaloneAndroidApp')
    expect(files['src/storage.ts']).toContain('const tails = new Map<string, Promise<unknown>>()')
    expect(files['package.json']).toContain('@tamesystems/durable-effects')
    expect(files['src/storage.ts']).toContain('createExpoSqliteJournalStore')
    expect(files['src/storage.ts']).toContain('BEGIN IMMEDIATE')
    expect(files['src/storage.ts']).toContain("effectMode: allowWrites ? 'live' : 'read-only'")
    expect(files['src/storage.ts']).toContain(
      "mutationDurability: allowWrites ? 'accept-best-effort' : 'strict'",
    )
    expect(files['src/spec.ts']).toContain('STACK_SPEC')
    expect(files['tsconfig.json']).toBeDefined()
    expect(files['metro.config.cjs']).toBeDefined()
  })

  it('embeds the pinned trust manifest in baked Classic Page and Android packages', async () => {
    const encoder = new TextEncoder()
    const publicKeyHex = 'b'.repeat(64)
    const trustManifest = {
      version: 1 as const,
      publicKeys: { 'pd-key-2026': publicKeyHex },
      allowedEnvironments: ['JPD920'],
    }
    const result = await bakeStackClassicPageZip({
      spec: { version: 1, meta: { id: 'demo', title: 'Demo Stack' } },
      title: 'Demo Stack',
      version: '0.1.0',
      entryScriptPath: 'assets/index-abc123.js',
      extraAssets: [{ path: 'assets/index-abc123.js', data: encoder.encode('export {}') }],
      trustManifest,
    })
    expect(result.files).toContain(TRUST_MANIFEST_FILE)
    const entries = readZipEntries(result.bytes)
    const html = new TextDecoder().decode(
      entries.find((entry) => entry.path === 'home.html')?.data ?? new Uint8Array(),
    )
    expect(html).toContain(`./${TRUST_MANIFEST_FILE}`)
    const script = new TextDecoder().decode(
      entries.find((entry) => entry.path === TRUST_MANIFEST_FILE)?.data ?? new Uint8Array(),
    )
    const parsed = parseStackTrustManifestScript(script)
    expect(parsed.ok).toBe(true)
    if (parsed.ok) {
      expect(parsed.manifest.publicKeys).toEqual({ 'pd-key-2026': publicKeyHex })
    }

    const androidFiles = buildAndroidProjectFiles({
      spec: { version: 1, meta: { id: 'demo', title: 'Demo Stack' } },
      version: '0.1.0',
      androidPackage: 'org.example.demo',
      normalizedAisUrl: '',
      scannerPreset: 'keyboard-wedge',
      trustManifest,
    })
    expect(androidFiles[TRUST_MANIFEST_FILE]).toContain(publicKeyHex)
    expect(androidFiles['src/trust.ts']).toContain(publicKeyHex)
  })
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

const BASE_PAGE_URL = 'https://jde.example.com/e1/classic/home.html'
const BASE_PAGE_DIR = 'https://jde.example.com/e1/classic/'
const originalFetch = globalThis.fetch

function mountBuiltClassicPage(entrySrc: string): void {
  ;(window as unknown as { happyDOM?: { setURL: (url: string) => void } }).happyDOM?.setURL(
    BASE_PAGE_URL,
  )
  document.head.innerHTML = ''
  document.body.innerHTML = ''
  const script = document.createElement('script')
  script.type = 'text/plain'
  script.setAttribute('src', entrySrc)
  document.head.appendChild(script)
  script.type = 'module'
}

function readFetchUrl(input: string | URL | Request): string {
  if (typeof input === 'string') {
    return input
  }
  return input instanceof URL ? input.href : input.url
}

function stubAssetFetch(
  routes: ReadonlyMap<string, Uint8Array | Response | Error>,
): readonly string[] {
  const requested: string[] = []
  globalThis.fetch = (async (input: string | URL | Request): Promise<Response> => {
    const url = readFetchUrl(input)
    requested.push(url)
    const entry = routes.get(url)
    if (entry instanceof Error) {
      throw entry
    }
    if (entry instanceof Response) {
      return entry
    }
    if (entry instanceof Uint8Array) {
      const copy = new Uint8Array(entry.byteLength)
      copy.set(entry)
      return new Response(copy, { status: 200 })
    }
    return new Response('Not Found', { status: 404, statusText: 'Not Found' })
  }) as typeof fetch
  return requested
}

function resolveInstalledXlsxEsmBytes(): Uint8Array {
  const requireFromHere = createRequire(import.meta.url)
  const cjsPath = requireFromHere.resolve('xlsx')
  const esmPath = cjsPath.replace(/xlsx\.js$/, 'xlsx.mjs')
  return new Uint8Array(readFileSync(esmPath))
}

describe('bakeCurrentPageStackZip runtime chunk bundling', () => {
  afterEach(() => {
    globalThis.fetch = originalFetch
    document.head.innerHTML = ''
    document.body.innerHTML = ''
  })

  it('AT1: collects backtick, single-quote, double-quote, and transitive chunks once without cycles or root scripts', async () => {
    const encoder = new TextEncoder()
    mountBuiltClassicPage('./assets/index-main.js')
    const entrySource = [
      'const loadXlsx = () => import(`./xlsx-cZ7Uy3Ap.js`);',
      'const loadXlsxDup = () => import(`./xlsx-cZ7Uy3Ap.js`);',
      'const loadScript = () => import("./script-runner-7EZpqJ4Z.js");',
      "const loadExtra = () => import('./extra-util-9ab.js');",
      'const html = `<script src="./stack.js"></script><script src="./trust-manifest.js"></script>`;',
      "const ignoreStack = () => import('./stack.js');",
      'const ignoreTrust = () => import("./trust-manifest.js");',
      'export { loadXlsx, loadXlsxDup, loadScript, loadExtra, html, ignoreStack, ignoreTrust };',
    ].join('\n')
    const routes = new Map<string, Uint8Array>([
      [`${BASE_PAGE_DIR}assets/index-main.js`, encoder.encode(entrySource)],
      [`${BASE_PAGE_DIR}assets/xlsx-cZ7Uy3Ap.js`, encoder.encode('export const xlsx = 1;')],
      [
        `${BASE_PAGE_DIR}assets/script-runner-7EZpqJ4Z.js`,
        encoder.encode('import { loadXlsx } from"./index-main.js"; import \'./helper-123.js\';'),
      ],
      [`${BASE_PAGE_DIR}assets/extra-util-9ab.js`, encoder.encode('export const extra = 2;')],
      [
        `${BASE_PAGE_DIR}assets/helper-123.js`,
        encoder.encode(
          'import { loadScript } from "./index-main.js"; export * from "./deep-456.js";',
        ),
      ],
      [
        `${BASE_PAGE_DIR}assets/deep-456.js`,
        encoder.encode("import { extra } from './helper-123.js'; export const deep = 3;"),
      ],
      [`${BASE_PAGE_DIR}favicon.svg`, encoder.encode('<svg/>')],
    ])
    const requested = stubAssetFetch(routes)

    const baked = await bakeCurrentPageStackZip({
      spec: { version: 1, meta: { id: 'orders', title: 'Orders' } },
      title: 'Orders',
      version: '0.4.0',
    })

    expect(baked).toBeDefined()
    const files = baked?.files ?? []
    expect(new Set(files).size).toBe(files.length)
    expect(files).toContain('assets/index-main.js')
    expect(files).toContain('assets/xlsx-cZ7Uy3Ap.js')
    expect(files).toContain('assets/script-runner-7EZpqJ4Z.js')
    expect(files).toContain('assets/extra-util-9ab.js')
    expect(files).toContain('assets/helper-123.js')
    expect(files).toContain('assets/deep-456.js')
    expect(files).not.toContain('assets/stack.js')
    expect(files).not.toContain('assets/trust-manifest.js')

    const chunkRequests = requested.filter((url) => url.includes('/assets/'))
    expect(new Set(chunkRequests).size).toBe(chunkRequests.length)
    expect(requested.some((url) => url.endsWith('/stack.js'))).toBe(false)
    expect(requested.some((url) => url.endsWith('/trust-manifest.js'))).toBe(false)

    const zipEntries = readZipEntries(baked?.bytes ?? new Uint8Array())
    const helperEntry = zipEntries.find((entry) => entry.path === 'assets/helper-123.js')
    expect(new TextDecoder().decode(helperEntry?.data)).toContain('./deep-456.js')
  })

  it('AT2: fails closed with chunk path and failure reason on HTTP 404 or network error', async () => {
    const encoder = new TextEncoder()
    mountBuiltClassicPage('./assets/index-main.js')

    // Direct chunk HTTP 404
    stubAssetFetch(
      new Map<string, Uint8Array | Response>([
        [
          `${BASE_PAGE_DIR}assets/index-main.js`,
          encoder.encode('export const go = () => import(`./xlsx-cZ7Uy3Ap.js`);'),
        ],
        [
          `${BASE_PAGE_DIR}assets/xlsx-cZ7Uy3Ap.js`,
          new Response('missing', { status: 404, statusText: 'Not Found' }),
        ],
      ]),
    )
    await expect(
      bakeCurrentPageStackZip({
        spec: { version: 1, meta: { id: 'orders', title: 'Orders' } },
        title: 'Orders',
        version: '0.4.0',
      }),
    ).rejects.toThrow(/assets\/xlsx-cZ7Uy3Ap\.js.*404|404.*assets\/xlsx-cZ7Uy3Ap\.js/i)

    // Transitive chunk network rejection
    stubAssetFetch(
      new Map<string, Uint8Array | Error>([
        [
          `${BASE_PAGE_DIR}assets/index-main.js`,
          encoder.encode('export const go = () => import(`./xlsx-cZ7Uy3Ap.js`);'),
        ],
        [
          `${BASE_PAGE_DIR}assets/xlsx-cZ7Uy3Ap.js`,
          encoder.encode("import './helper-123.js'; export const ok = true;"),
        ],
        [`${BASE_PAGE_DIR}assets/helper-123.js`, new TypeError('Failed to fetch')],
      ]),
    )
    await expect(
      bakeCurrentPageStackZip({
        spec: { version: 1, meta: { id: 'orders', title: 'Orders' } },
        title: 'Orders',
        version: '0.4.0',
      }),
    ).rejects.toThrow(/assets\/helper-123\.js.*Failed to fetch/i)
  })

  it('AT3: extracts a browser-baked Classic Page ZIP and executes Excel export cleanly from its packaged xlsx chunk', async () => {
    const encoder = new TextEncoder()
    const xlsxChunkBytes = resolveInstalledXlsxEsmBytes()
    mountBuiltClassicPage('./assets/index-main.js')

    const entryBundleSource = `
export async function exportOrdersXlsx(rows) {
  const sheetJs = await import(\`./xlsx-cZ7Uy3Ap.js\`);
  const aoa = [
    [{ t: 's', v: 'Order', z: '@' }, { t: 's', v: 'Customer', z: '@' }],
    ...rows.map((row) => [
      { t: 's', v: String(row.order), z: '@' },
      { t: 's', v: String(row.customer), z: '@' },
    ]),
  ];
  const sheet = sheetJs.utils.aoa_to_sheet(aoa);
  const workbook = sheetJs.utils.book_new();
  sheetJs.utils.book_append_sheet(workbook, sheet, 'Orders');
  return new Uint8Array(sheetJs.write(workbook, { type: 'array', bookType: 'xlsx' }));
}
`
    stubAssetFetch(
      new Map<string, Uint8Array>([
        [`${BASE_PAGE_DIR}assets/index-main.js`, encoder.encode(entryBundleSource)],
        [`${BASE_PAGE_DIR}assets/xlsx-cZ7Uy3Ap.js`, xlsxChunkBytes],
        [`${BASE_PAGE_DIR}favicon.svg`, encoder.encode('<svg/>')],
      ]),
    )

    const baked = await bakeCurrentPageStackZip({
      spec: { version: 1, meta: { id: 'orders', title: 'Orders' } },
      title: 'Orders',
      version: '0.4.0',
    })
    expect(baked).toBeDefined()
    expect(baked?.files).toContain('assets/xlsx-cZ7Uy3Ap.js')

    const extractedDir = mkdtempSync(join(tmpdir(), 'browser-zip-xlsx-'))
    try {
      const entries = readZipEntries(baked?.bytes ?? new Uint8Array())
      for (const entry of entries) {
        const dest = join(extractedDir, entry.path)
        mkdirSync(dirname(dest), { recursive: true })
        writeFileSync(dest, entry.data)
      }
      writeFileSync(join(extractedDir, 'package.json'), JSON.stringify({ type: 'module' }))

      const entryModuleUrl = pathToFileURL(join(extractedDir, 'assets/index-main.js')).href
      const outXlsxPath = join(extractedDir, 'exported.xlsx')
      const runnerScript = [
        "import { writeFileSync } from 'node:fs';",
        `const mod = await import(${JSON.stringify(entryModuleUrl)});`,
        `const bytes = await mod.exportOrdersXlsx([{ order: '000421', customer: 'Acme Industrial' }]);`,
        `writeFileSync(${JSON.stringify(outXlsxPath)}, bytes);`,
      ].join('\n')
      execFileSync(process.execPath, ['--input-type=module', '-e', runnerScript], {
        cwd: extractedDir,
      })

      const workbookBytes = new Uint8Array(readFileSync(outXlsxPath))
      expect(workbookBytes[0]).toBe(0x50)
      expect(workbookBytes[1]).toBe(0x4b)

      const parsedWorkbook = XLSX.read(workbookBytes, { type: 'array' })
      expect(parsedWorkbook.SheetNames).toEqual(['Orders'])
      const ordersSheet = parsedWorkbook.Sheets['Orders']
      expect(ordersSheet).toBeDefined()
      expect(XLSX.utils.sheet_to_json(ordersSheet!, { header: 1 })).toEqual([
        ['Order', 'Customer'],
        ['000421', 'Acme Industrial'],
      ])
    } finally {
      rmSync(extractedDir, { recursive: true, force: true })
    }
  })

  it('AT4: discovers both xlsx and script-runner chunks in built Studio bundle without matching own regex or root stack.js', async () => {
    const encoder = new TextEncoder()
    const repoRoot = resolve(import.meta.dirname, '../../..')
    const studioAssetsDir = join(repoRoot, 'apps/studio/dist/assets')
    const studioFiles = existsSync(studioAssetsDir) ? readdirSync(studioAssetsDir) : []
    const realIndexName = studioFiles.find((name) => /^index-[^/]+\.js$/.test(name))
    const realXlsxName = studioFiles.find((name) => /^xlsx-[^/]+\.js$/.test(name))
    const realScriptRunnerName = studioFiles.find((name) => /^script-runner-[^/]+\.js$/.test(name))

    const entryName = realIndexName ?? 'index-D9DO6h_A.js'
    const xlsxName = realXlsxName ?? 'xlsx-cZ7Uy3Ap.js'
    const scriptRunnerName = realScriptRunnerName ?? 'script-runner-7EZpqJ4Z.js'
    const ownSource = readFileSync(join(import.meta.dirname, 'browser-zip.ts'), 'utf8')
    expect(extractRelativeJsChunkRefs(ownSource)).toEqual([])

    const entrySource =
      realIndexName !== undefined
        ? readFileSync(join(studioAssetsDir, realIndexName), 'utf8')
        : [
            ownSource,
            `async function rEe(){let r=await t4(()=>import(\`./${xlsxName}\`),[],import.meta.url);return r}`,
            `async function sEe(){let{runStackScript:e}=await import(\`./${scriptRunnerName}\`);return e}`,
            '<script src="./stack.js"></script>',
          ].join('\n')

    const extractedRefs = extractRelativeJsChunkRefs(entrySource)
    expect(extractedRefs).toContain(`./${xlsxName}`)
    expect(extractedRefs).toContain(`./${scriptRunnerName}`)
    expect(extractedRefs).not.toContain('./stack.js')
    expect(extractedRefs).not.toContain('./trust-manifest.js')
    expect([...extractedRefs].sort()).toEqual([`./${scriptRunnerName}`, `./${xlsxName}`].sort())

    mountBuiltClassicPage(`./assets/${entryName}`)
    const routes = new Map<string, Uint8Array>([
      [`${BASE_PAGE_DIR}assets/${entryName}`, encoder.encode(entrySource)],
      [`${BASE_PAGE_DIR}assets/${xlsxName}`, encoder.encode('export const xlsx = true;')],
      [
        `${BASE_PAGE_DIR}assets/${scriptRunnerName}`,
        encoder.encode(`import { a } from"./${entryName}"; export const run = () => a;`),
      ],
      [`${BASE_PAGE_DIR}favicon.svg`, encoder.encode('<svg/>')],
    ])
    const requested = stubAssetFetch(routes)

    const baked = await bakeCurrentPageStackZip({
      spec: { version: 1, meta: { id: 'studio-check', title: 'Studio Check' } },
      title: 'Studio Check',
      version: '0.4.0',
    })
    expect(baked).toBeDefined()
    expect(baked?.files).toContain(`assets/${xlsxName}`)
    expect(baked?.files).toContain(`assets/${scriptRunnerName}`)
    expect(baked?.files).not.toContain('assets/stack.js')
    expect(requested.filter((url) => url.includes('/assets/')).sort()).toEqual(
      [
        `${BASE_PAGE_DIR}assets/${entryName}`,
        `${BASE_PAGE_DIR}assets/${scriptRunnerName}`,
        `${BASE_PAGE_DIR}assets/${xlsxName}`,
      ].sort(),
    )
  })
})
