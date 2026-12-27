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

/** HTML `<meta>` name stamped on baked Classic Pages so boot fails closed if `./stack.js` is missing or invalid. */
export const BAKED_PAGE_META_NAME = 'rondo-baked'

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
function bytesToBase64(bytes: Uint8Array): string {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
  let out = ''
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i] ?? 0
    const b = bytes[i + 1] ?? 0
    const c = bytes[i + 2] ?? 0
    const triple = (a << 16) | (b << 8) | c
    out += alphabet[(triple >> 18) & 0x3f]
    out += alphabet[(triple >> 12) & 0x3f]
    out += i + 1 < bytes.length ? alphabet[(triple >> 6) & 0x3f] : '='
    out += i + 2 < bytes.length ? alphabet[triple & 0x3f] : '='
  }
  return out
}

/** Computes a W3C Subresource Integrity `sha384-...` digest using Web Crypto. */
export async function computeSubresourceIntegrity(bytes: Uint8Array): Promise<string | undefined> {
  const subtle = globalThis.crypto?.subtle
  if (typeof subtle?.digest !== 'function') {
    return undefined
  }
  const copy = new Uint8Array(bytes.byteLength)
  copy.set(bytes)
  const hash = await subtle.digest('SHA-384', copy)
  return `sha384-${bytesToBase64(new Uint8Array(hash))}`
}

export function renderBakedHomeHtml(options: {
  readonly title: string
  readonly version: string
  readonly entryScriptPath: string
  readonly trustManifest?: boolean | undefined
  readonly trustManifestIntegrity?: string | undefined
  readonly stackIntegrity?: string | undefined
  readonly entryScriptIntegrity?: string | undefined
}): string {
  const title = escapeHtml(options.title)
  const version = escapeHtml(options.version)
  const scriptSrc = escapeHtml(
    options.entryScriptPath.startsWith('./')
      ? options.entryScriptPath
      : `./${options.entryScriptPath}`,
  )
  const stackIntegrityAttr =
    options.stackIntegrity !== undefined ? ` integrity="${escapeHtml(options.stackIntegrity)}"` : ''
  const entryIntegrityAttr =
    options.entryScriptIntegrity !== undefined
      ? ` integrity="${escapeHtml(options.entryScriptIntegrity)}"`
      : ''
  const html = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta name="stacks-version" content="${version}" />
    <meta name="${BAKED_PAGE_META_NAME}" content="1" />
    <link rel="icon" type="image/svg+xml" href="./favicon.svg" />
    <title>JDE ${title}</title>
    <script src="./stack.js"${stackIntegrityAttr}></script>
    <script type="module" src="${scriptSrc}"${entryIntegrityAttr}></script>
  </head>
  <body style="margin: 0">
    <p id="stacks-boot" style="margin: 24px; font-family: system-ui, sans-serif">
      Loading ${title}… If this stays here, clear your browser cache and reload the page.
    </p>
    <div id="stacks"></div>
  </body>
</html>
`
  if (options.trustManifest !== true) {
    return html
  }
  const withTrust = injectTrustManifestScriptTag(html)
  if (options.trustManifestIntegrity === undefined) {
    return withTrust
  }
  return withTrust.replace(
    `<script src="./${CLASSIC_PAGE_TRUST_FILE}"></script>`,
    `<script src="./${CLASSIC_PAGE_TRUST_FILE}" integrity="${escapeHtml(options.trustManifestIntegrity)}"></script>`,
  )
}

function encodeOptionalTrustManifestBytes(
  rawTrustManifest: StackTrustManifest | undefined,
  encoder: TextEncoder,
): Uint8Array | undefined {
  if (rawTrustManifest === undefined) {
    return undefined
  }
  const parsed = parseStackTrustManifest(rawTrustManifest)
  if (!parsed.ok) {
    throw new Error(parsed.error)
  }
  return encoder.encode(renderStackTrustManifestScript(parsed.manifest))
}

function optionalSubresourceIntegrity(bytes: Uint8Array | undefined): Promise<string | undefined> {
  return bytes !== undefined ? computeSubresourceIntegrity(bytes) : Promise.resolve(undefined)
}

/** Validates Oracle Classic Page upload rules and zips a baked standalone Stack archive with SRI hashes. */
export async function bakeStackClassicPageZip(options: BakedClassicPageOptions): Promise<{
  readonly bytes: Uint8Array
  readonly files: readonly string[]
  readonly stackIntegrity?: string | undefined
  readonly entryScriptIntegrity?: string | undefined
  readonly trustManifestIntegrity?: string | undefined
}> {
  const encoder = new TextEncoder()
  const stackBytes = encoder.encode(renderBakedStackScript(options.spec))
  const trustBytes = encodeOptionalTrustManifestBytes(options.trustManifest, encoder)
  const normalizedEntryPath = options.entryScriptPath.replace(/^\.\//, '')
  const entryAsset = options.extraAssets.find(
    (entry) => entry.path.replace(/^\.\//, '') === normalizedEntryPath,
  )
  const [stackIntegrity, entryScriptIntegrity, trustManifestIntegrity] = await Promise.all([
    computeSubresourceIntegrity(stackBytes),
    optionalSubresourceIntegrity(entryAsset?.data),
    optionalSubresourceIntegrity(trustBytes),
  ])
  const extraAssets = options.extraAssets.filter(
    (entry) => trustBytes === undefined || entry.path !== CLASSIC_PAGE_TRUST_FILE,
  )
  const entries: BrowserZipEntry[] = [
    {
      path: 'home.html',
      data: encoder.encode(
        renderBakedHomeHtml({
          title: options.title,
          version: options.version,
          entryScriptPath: options.entryScriptPath,
          trustManifest: trustBytes !== undefined,
          trustManifestIntegrity,
          stackIntegrity,
          entryScriptIntegrity,
        }),
      ),
    },
    { path: 'stack.js', data: stackBytes },
    ...extraAssets,
    ...(trustBytes !== undefined ? [{ path: CLASSIC_PAGE_TRUST_FILE, data: trustBytes }] : []),
  ]
  const files = entries.map((entry) => entry.path)
  const problems = findPackageProblems(files)
  if (problems.length > 0) {
    throw new Error(`Classic Page package check failed: ${problems.join('; ')}`)
  }
  const bytes = await createBrowserZip(entries)
  return {
    bytes,
    files,
    ...(stackIntegrity !== undefined ? { stackIntegrity } : {}),
    ...(entryScriptIntegrity !== undefined ? { entryScriptIntegrity } : {}),
    ...(trustManifestIntegrity !== undefined ? { trustManifestIntegrity } : {}),
  }
}

const ROOT_GENERATED_SCRIPTS: ReadonlySet<string> = new Set(['stack.js', CLASSIC_PAGE_TRUST_FILE])

const RELATIVE_JS_CHUNK_IMPORT_RE =
  /(?<![.$\w])(?:import\s*\(\s*|import\s*|from\s*)(["'`])(\.\/(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_-]+\.js)\1/g

/**
 * Extracts deduplicated relative JS chunk specifiers referenced by static or dynamic ESM
 * imports and re-exports in a built bundle, excluding root-generated Classic Page scripts.
 */
export function extractRelativeJsChunkRefs(source: string): string[] {
  const refs: string[] = []
  const seen = new Set<string>()
  for (const match of source.matchAll(RELATIVE_JS_CHUNK_IMPORT_RE)) {
    const specifier = match[2]
    if (specifier === undefined || seen.has(specifier)) {
      continue
    }
    const fileName = specifier.slice(specifier.lastIndexOf('/') + 1)
    if (ROOT_GENERATED_SCRIPTS.has(fileName)) {
      continue
    }
    seen.add(specifier)
    refs.push(specifier)
  }
  return refs
}

function resolveRelativeAssetPath(fromAssetPath: string, relativeSpecifier: string): string {
  const dirEnd = fromAssetPath.lastIndexOf('/')
  const dirPrefix = dirEnd >= 0 ? fromAssetPath.slice(0, dirEnd + 1) : ''
  return `${dirPrefix}${relativeSpecifier.slice(2)}`
}

async function fetchRuntimeChunk(chunkPath: string, chunkUrl: string): Promise<BrowserZipEntry> {
  let response: Response
  try {
    response = await fetch(chunkUrl)
  } catch (cause: unknown) {
    const reason = cause instanceof Error ? cause.message : String(cause)
    throw new Error(`Could not fetch runtime chunk "${chunkPath}": ${reason}.`, { cause })
  }
  if (!response.ok) {
    const detail = response.statusText
      ? `HTTP ${response.status} ${response.statusText}`
      : `HTTP ${response.status}`
    throw new Error(`Could not fetch runtime chunk "${chunkPath}" (${detail}).`)
  }
  try {
    return { path: chunkPath, data: new Uint8Array(await response.arrayBuffer()) }
  } catch (cause: unknown) {
    const reason = cause instanceof Error ? cause.message : String(cause)
    throw new Error(`Could not read runtime chunk "${chunkPath}": ${reason}.`, { cause })
  }
}

interface RuntimeChunkTarget {
  readonly path: string
  readonly url: string
}

function collectNewChunkTargets(
  chunkPath: string,
  chunkUrl: string,
  source: string,
  visited: Set<string>,
): RuntimeChunkTarget[] {
  const targets: RuntimeChunkTarget[] = []
  for (const ref of extractRelativeJsChunkRefs(source)) {
    const nextPath = resolveRelativeAssetPath(chunkPath, ref)
    if (!visited.has(nextPath)) {
      visited.add(nextPath)
      targets.push({ path: nextPath, url: new URL(ref, chunkUrl).href })
    }
  }
  return targets
}

async function collectTransitiveRuntimeChunks(
  entryPath: string,
  entryUrl: string,
  entryBytes: Uint8Array,
): Promise<BrowserZipEntry[]> {
  const decoder = new TextDecoder()
  const entries: BrowserZipEntry[] = [{ path: entryPath, data: entryBytes }]
  const visited = new Set<string>([entryPath])
  let frontier: { readonly path: string; readonly url: string; readonly bytes: Uint8Array }[] = [
    { path: entryPath, url: entryUrl, bytes: entryBytes },
  ]
  while (frontier.length > 0) {
    const pending = frontier.flatMap((chunk) =>
      collectNewChunkTargets(chunk.path, chunk.url, decoder.decode(chunk.bytes), visited),
    )
    if (pending.length === 0) {
      break
    }
    const fetched = await Promise.all(
      pending.map(async (item) => ({
        entry: await fetchRuntimeChunk(item.path, item.url),
        url: item.url,
      })),
    )
    frontier = fetched.map(({ entry, url }) => {
      entries.push(entry)
      return { path: entry.path, url, bytes: entry.data }
    })
  }
  return entries
}

/**
 * Inspects the currently running built Classic Page to collect its `./assets/*.js` runtime graph
 * and `./favicon.svg`, then bakes a standalone `.zip` for the given Stack directly in the browser.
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
  const rawSrc = builtScript.getAttribute('src') ?? ''
  const entryScriptPath = rawSrc.replace(/^\.?\//, '')
  const entryScriptUrl = new URL(builtScript.src || rawSrc, document.baseURI).href
  const [entryChunk, iconRes] = await Promise.all([
    fetchRuntimeChunk(entryScriptPath, entryScriptUrl),
    fetch(new URL('./favicon.svg', document.baseURI).href).catch(() => undefined),
  ])
  const extraAssets = await collectTransitiveRuntimeChunks(
    entryScriptPath,
    entryScriptUrl,
    entryChunk.data,
  )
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
