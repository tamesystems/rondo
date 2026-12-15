import {
  parseStackTrustManifest,
  renderStackTrustManifestScript,
  type StackTrustManifest,
} from '@tamesystems/rondo-host'

import {
  CLASSIC_PAGE_TRUST_FILE,
  findPackageProblems,
  injectTrustManifestScriptTag,
} from './classic-page.ts'

// Zero-dependency isomorphic ZIP writer and Classic Page Stack baker.
// Uses Web standard `CompressionStream('deflate-raw')` (Chrome/Edge/Firefox/Safari + Node 24)
// so a BA can export an Oracle-compliant Classic Page `.zip` directly in the browser with no server.

const LOCAL_HEADER_SIGNATURE = 0x04034b50
const CENTRAL_HEADER_SIGNATURE = 0x02014b50
const END_OF_DIRECTORY_SIGNATURE = 0x06054b50
const ZIP_VERSION = 20
const DEFLATE_METHOD = 8
const UTF8_NAMES_FLAG = 0x0800
/** 1980-01-01, matching packages/rondo-packager/src/zip.ts for deterministic archives. */
const FIXED_DOS_DATE = 0x0021
const ENTRY_COUNT_MAX = 0xffff

export interface BrowserZipEntry {
  readonly path: string
  readonly data: Uint8Array
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let i = 0; i < 256; i += 1) {
    let crc = i
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc & 1) !== 0 ? 0xedb88320 ^ (crc >>> 1) : crc >>> 1
    }
    table[i] = crc >>> 0
  }
  return table
})()

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff
  for (const byte of bytes) {
    crc = (CRC_TABLE[(crc ^ byte) & 0xff] ?? 0) ^ (crc >>> 8)
  }
  return (crc ^ 0xffffffff) >>> 0
}

async function deflateRaw(data: Uint8Array): Promise<Uint8Array> {
  const copy = new Uint8Array(data.byteLength)
  copy.set(data)
  const stream = new Blob([copy]).stream().pipeThrough(new CompressionStream('deflate-raw'))
  return new Uint8Array(await new Response(stream).arrayBuffer())
}

function concatBytes(chunks: readonly Uint8Array[]): Uint8Array {
  let total = 0
  for (const chunk of chunks) {
    total += chunk.byteLength
  }
  const output = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    output.set(chunk, offset)
    offset += chunk.byteLength
  }
  return output
}

function commonFields(name: Uint8Array, data: Uint8Array, compressed: Uint8Array): Uint8Array {
  const bytes = new Uint8Array(26)
  const view = new DataView(bytes.buffer)
  view.setUint16(0, ZIP_VERSION, true)
  view.setUint16(2, UTF8_NAMES_FLAG, true)
  view.setUint16(4, DEFLATE_METHOD, true)
  view.setUint16(6, 0, true)
  view.setUint16(8, FIXED_DOS_DATE, true)
  view.setUint32(10, crc32(data), true)
  view.setUint32(14, compressed.byteLength, true)
  view.setUint32(18, data.byteLength, true)
  view.setUint16(22, name.byteLength, true)
  view.setUint16(24, 0, true)
  return bytes
}

function localHeader(fields: Uint8Array): Uint8Array {
  const sig = new Uint8Array(4)
  new DataView(sig.buffer).setUint32(0, LOCAL_HEADER_SIGNATURE, true)
  return concatBytes([sig, fields])
}

function centralHeader(fields: Uint8Array, offsetBytes: number): Uint8Array {
  const start = new Uint8Array(6)
  const startView = new DataView(start.buffer)
  startView.setUint32(0, CENTRAL_HEADER_SIGNATURE, true)
  startView.setUint16(4, ZIP_VERSION, true)
  const end = new Uint8Array(14)
  new DataView(end.buffer).setUint32(10, offsetBytes, true)
  return concatBytes([start, fields, end])
}

function endOfDirectory(
  entryCount: number,
  directoryBytes: number,
  offsetBytes: number,
): Uint8Array {
  const record = new Uint8Array(22)
  const view = new DataView(record.buffer)
  view.setUint32(0, END_OF_DIRECTORY_SIGNATURE, true)
  view.setUint16(8, entryCount, true)
  view.setUint16(10, entryCount, true)
  view.setUint32(12, directoryBytes, true)
  view.setUint32(16, offsetBytes, true)
  return record
}

/** Creates a deterministic ZIP archive in browsers or Node without external dependencies. */
export async function createBrowserZip(entries: readonly BrowserZipEntry[]): Promise<Uint8Array> {
  if (entries.length > ENTRY_COUNT_MAX) {
    throw new Error('Too many files for a zip archive')
  }
  const encoder = new TextEncoder()
  const body: Uint8Array[] = []
  const directory: Uint8Array[] = []
  let offsetBytes = 0
  for (const { path, data } of entries) {
    const name = encoder.encode(path)
    const compressed = await deflateRaw(data)
    const fields = commonFields(name, data, compressed)
    const record = concatBytes([localHeader(fields), name, compressed])
    body.push(record)
    directory.push(centralHeader(fields, offsetBytes), name)
    offsetBytes += record.byteLength
  }
  const directoryBuffer = concatBytes(directory)
  const end = endOfDirectory(entries.length, directoryBuffer.byteLength, offsetBytes)
  return concatBytes([...body, directoryBuffer, end])
}

function escapeHtml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
}

/** Formats a Stack JSON payload as a standalone `.js` file (Oracle rejects `.json` by default). */
export function renderBakedStackScript(spec: unknown): string {
  const safeJson = JSON.stringify(spec, null, 2).replaceAll('<', '\\u003c')
  return `globalThis.__E1_BAKED_STACK__ = ${safeJson};\n`
}

export interface BakedClassicPageOptions {
  readonly spec: unknown
  readonly title: string
  readonly version: string
  readonly entryScriptPath: string
  readonly extraAssets: readonly BrowserZipEntry[]
  readonly trustManifest?: StackTrustManifest | undefined
}

/** Renders a CSP-clean `home.html` that boots a single baked Stack via `./stack.js`. */
export function renderBakedHomeHtml(options: {
  readonly title: string
  readonly version: string
  readonly entryScriptPath: string
  readonly trustManifest?: boolean | undefined
}): string {
  const title = escapeHtml(options.title)
  const version = escapeHtml(options.version)
  const scriptSrc = escapeHtml(
    options.entryScriptPath.startsWith('./')
      ? options.entryScriptPath
      : `./${options.entryScriptPath}`,
  )
  const html = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta name="stacks-version" content="${version}" />
    <link rel="icon" type="image/svg+xml" href="./favicon.svg" />
    <title>JDE ${title}</title>
    <script src="./stack.js"></script>
    <script type="module" src="${scriptSrc}"></script>
  </head>
  <body style="margin: 0">
    <p id="stacks-boot" style="margin: 24px; font-family: system-ui, sans-serif">
      Loading ${title}… If this stays here, clear your browser cache and reload the page.
    </p>
    <div id="stacks"></div>
  </body>
</html>
`
  return options.trustManifest === true ? injectTrustManifestScriptTag(html) : html
}

/** Validates Oracle Classic Page upload rules and zips a baked standalone Stack archive. */
export async function bakeStackClassicPageZip(
  options: BakedClassicPageOptions,
): Promise<{ readonly bytes: Uint8Array; readonly files: readonly string[] }> {
  const encoder = new TextEncoder()
  const trustManifest =
    options.trustManifest !== undefined ? parseStackTrustManifest(options.trustManifest) : undefined
  if (trustManifest !== undefined && !trustManifest.ok) {
    throw new Error(trustManifest.error)
  }
  const entries: BrowserZipEntry[] = [
    {
      path: 'home.html',
      data: encoder.encode(
        renderBakedHomeHtml({
          title: options.title,
          version: options.version,
          entryScriptPath: options.entryScriptPath,
          trustManifest: trustManifest?.ok === true,
        }),
      ),
    },
    {
      path: 'stack.js',
      data: encoder.encode(renderBakedStackScript(options.spec)),
    },
    ...options.extraAssets.filter(
      (entry) => trustManifest?.ok !== true || entry.path !== CLASSIC_PAGE_TRUST_FILE,
    ),
    ...(trustManifest?.ok === true
      ? [
          {
            path: CLASSIC_PAGE_TRUST_FILE,
            data: encoder.encode(renderStackTrustManifestScript(trustManifest.manifest)),
          },
        ]
      : []),
  ]
  const files = entries.map((entry) => entry.path)
  const problems = findPackageProblems(files)
  if (problems.length > 0) {
    throw new Error(`Classic Page package check failed: ${problems.join('; ')}`)
  }
  const bytes = await createBrowserZip(entries)
  return { bytes, files }
}

function specHasScripts(spec: unknown): boolean {
  if (typeof spec !== 'object' || spec === null || !('scripts' in spec)) {
    return false
  }
  const scripts = (spec as { scripts?: unknown }).scripts
  return (
    typeof scripts === 'object' &&
    scripts !== null &&
    Object.keys(scripts as Record<string, unknown>).length > 0
  )
}

async function fetchOptionalScriptChunk(
  bundleBytes: Uint8Array,
  spec: unknown,
): Promise<BrowserZipEntry | undefined> {
  if (!specHasScripts(spec)) {
    return undefined
  }
  const bundleText = new TextDecoder().decode(bundleBytes)
  const chunkMatch = /"\.\/(script-runner-[A-Za-z0-9_-]+\.js)"/.exec(bundleText)
  if (chunkMatch?.[1] === undefined) {
    return undefined
  }
  const chunkPath = `assets/${chunkMatch[1]}`
  const chunkRes = await fetch(new URL(`./${chunkPath}`, document.baseURI).href)
  return chunkRes.ok
    ? { path: chunkPath, data: new Uint8Array(await chunkRes.arrayBuffer()) }
    : undefined
}

/**
 * Inspects the currently running built Classic Page to collect its `./assets/*.js` runtime and
 * `./favicon.svg`, then bakes a standalone `.zip` for the given Stack directly in the browser.
 * Returns `undefined` in unbundled `vp dev` mode where no built `./assets/` script exists.
 */
export async function bakeCurrentPageStackZip(options: {
  readonly spec: unknown
  readonly title: string
  readonly version: string
  readonly trustManifest?: StackTrustManifest | undefined
}): Promise<{ readonly bytes: Uint8Array; readonly files: readonly string[] } | undefined> {
  const scripts = [...document.querySelectorAll<HTMLScriptElement>('script[type="module"][src]')]
  const builtScript = scripts.find((el) =>
    /^\.?\/?assets\/[^/]+\.js$/.test(el.getAttribute('src') ?? ''),
  )
  if (builtScript === undefined) {
    return undefined
  }
  const entryScriptPath = (builtScript.getAttribute('src') ?? '').replace(/^\.\//, '')
  const [bundleRes, iconRes] = await Promise.all([
    fetch(builtScript.src),
    fetch(new URL('./favicon.svg', document.baseURI).href).catch(() => undefined),
  ])
  if (!bundleRes.ok) {
    throw new Error(`Could not read runtime bundle (${bundleRes.status}).`)
  }
  const bundleBytes = new Uint8Array(await bundleRes.arrayBuffer())
  const extraAssets: BrowserZipEntry[] = [{ path: entryScriptPath, data: bundleBytes }]
  const scriptChunk = await fetchOptionalScriptChunk(bundleBytes, options.spec)
  if (scriptChunk !== undefined) {
    extraAssets.push(scriptChunk)
  }
  if (iconRes?.ok) {
    extraAssets.push({ path: 'favicon.svg', data: new Uint8Array(await iconRes.arrayBuffer()) })
  }
  return bakeStackClassicPageZip({
    spec: options.spec,
    title: options.title,
    version: options.version,
    entryScriptPath,
    extraAssets,
    ...(options.trustManifest !== undefined ? { trustManifest: options.trustManifest } : {}),
  })
}

export { CLASSIC_PAGE_TRUST_FILE, findPackageProblems, injectTrustManifestScriptTag }
