// What EnterpriseOne accepts in an "Upload HTML Content" zip. See docs/JDE_CLASSIC_PAGES.md.
// Kept pure (zero `node:*` imports) because `browser-zip.ts` (`@tamesystems/rondo-packager/browser`)
// is bundled into browser apps (`apps/studio`), whereas `@tamesystems/jde-classic-page` imports
// `node:fs` and `node:path`. Node-side packaging in `index.ts` delegates to `@tamesystems/jde-classic-page`.

/**
 * Oracle's 9.2 docs still name this file. Only its 9.1 guide states that it must be at the zip root.
 * @see https://docs.oracle.com/en/applications/jd-edwards/administration/9.2.x/eotsc/system-defined-inclusion-list.html
 * @see https://docs.oracle.com/cd/E24705_01/doc.91/e24262/admin_design_eone_pages.htm
 */
const ENTRY_FILE = 'home.html'

/** Classic Page zip entry that carries the deployment-time Ed25519 trust manifest. */
export const CLASSIC_PAGE_TRUST_FILE = 'trust-manifest.js'

const TRUST_SCRIPT_TAG = `<script src="./${CLASSIC_PAGE_TRUST_FILE}"></script>`

/** Injects the trust manifest script before the app module (or into `<head>`). */
export function injectTrustManifestScriptTag(html: string): string {
  if (html.includes(CLASSIC_PAGE_TRUST_FILE)) {
    return html
  }
  const moduleScript = /<script\b[^>]*\btype=["']module["'][^>]*>/i.exec(html)
  if (moduleScript?.index !== undefined) {
    return `${html.slice(0, moduleScript.index)}    ${TRUST_SCRIPT_TAG}\n    ${html.slice(moduleScript.index)}`
  }
  const headEnd = /<\/head>/i.exec(html)
  if (headEnd?.index !== undefined) {
    return `${html.slice(0, headEnd.index)}    ${TRUST_SCRIPT_TAG}\n  ${html.slice(headEnd.index)}`
  }
  return `${TRUST_SCRIPT_TAG}\n${html}`
}

/**
 * Oracle's default E1PageContentExtensionList. Administrators can change it per installation.
 * @see https://docs.oracle.com/en/applications/jd-edwards/administration/9.2.x/eotsc/user-defined-inclusion-list.html
 */
const ALLOWED_EXTENSIONS: ReadonlySet<string> = new Set(
  'asp bmp css dat dip gif htm html ico img jfif jpe jpeg jpg js mf pdf png svg tif tiff xml'.split(
    ' ',
  ),
)

/** @see https://docs.oracle.com/en/applications/jd-edwards/administration/9.2.x/eotsc/additional-rules-and-restrictions-for-uploading-files.html */
function problemWith(path: string): string | undefined {
  const name = path.split('/').pop() ?? path
  if (/[;:]/.test(name)) {
    return `${path}: names can't contain a semicolon or colon`
  }
  const [stem, extension, ...extra] = name.split('.')
  if (!stem || !extension || extra.length > 0) {
    return `${path}: names need exactly one extension`
  }
  if (ALLOWED_EXTENSIONS.has(extension.toLowerCase())) {
    return undefined
  }
  return `${path}: .${extension} isn't on the default list`
}

/**
 * What can be checked from paths relative to the zip root: the entry file, names, and the default
 * extension list. An installation's own settings and Oracle's scan of file contents aren't covered.
 */
export function findPackageProblems(paths: readonly string[]): string[] {
  const problems = paths.flatMap((path) => problemWith(path) ?? [])
  if (!paths.includes(ENTRY_FILE)) {
    problems.unshift(`${ENTRY_FILE} must be at the root of the zip`)
  }
  return problems
}
