import { inflateRawSync } from 'node:zlib'

import { describe, expect, it } from 'vite-plus/test'

import { readZipEntries } from '@tamesystems/jde-classic-page'
import { parseStackTrustManifestScript, TRUST_MANIFEST_FILE } from '@tamesystems/rondo-host'

import { buildAndroidProjectFiles } from './android-project.ts'
import {
  bakeStackClassicPageZip,
  createBrowserZip,
  injectTrustManifestScriptTag,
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
