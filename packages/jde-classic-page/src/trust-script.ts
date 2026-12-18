/** Classic Page entry carrying the deployment-time Ed25519 trust manifest.
 * @public
 */
export const CLASSIC_PAGE_TRUST_FILE = 'trust-manifest.js'

const trustSource = `./${CLASSIC_PAGE_TRUST_FILE}`
const trustTag = `<script src="${trustSource}"></script>`

/** Find tags in built HTML, skipping comments, attributes, and raw text as complete tokens. */
function* tags(html: string) {
  const token =
    /<!--[^]*?(?:--!?>|$)|<![^>]*(?:>|$)|<(\/?)([a-z][^\s/>]*)(?=[\s/>])((?:[^'">]|"[^"]*"|'[^']*')*)>/gi
  let templateDepth = 0
  for (let match = token.exec(html); match !== null; match = token.exec(html)) {
    const name = match[2]?.toLowerCase()
    if (name === undefined) {
      continue
    }
    const closing = match[1] === '/'
    if (name === 'template') {
      templateDepth = Math.max(0, templateDepth + (closing ? -1 : 1))
    }
    if (
      !closing &&
      /^(script|style|title|textarea|xmp|iframe|noembed|noframes|noscript|plaintext)$/.test(name)
    ) {
      const end = new RegExp(`</${name}\\s*>`, 'ig')
      end.lastIndex = token.lastIndex
      token.lastIndex = name !== 'plaintext' && end.exec(html) ? end.lastIndex : html.length
    }
    if (templateDepth === 0) {
      yield {
        name: match[1] + name,
        attributes: match[3] ?? '',
        start: match.index,
        end: token.lastIndex,
      }
    }
  }
}

function scriptAttributes(source: string): Map<string, string> {
  const attrs = new Map<string, string>()
  for (const attr of source.matchAll(/([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g)) {
    const key = attr[1]?.toLowerCase()
    if (key && !attrs.has(key)) {
      attrs.set(key, attr[2] ?? attr[3] ?? attr[4] ?? '')
    }
  }
  return attrs
}

function scriptKind(source: string): 'data' | 'trust' | 'app' {
  const attrs = scriptAttributes(source)
  const type = attrs.get('type')?.trim().toLowerCase() ?? ''
  if (type && type !== 'module' && !/^(?:text|application)\/(?:java|ecma)script$/.test(type)) {
    return 'data'
  }
  const src = attrs.get('src')?.trim()
  if (
    (src === trustSource || src === CLASSIC_PAGE_TRUST_FILE) &&
    type !== 'module' &&
    !['nomodule', 'async', 'defer'].some((attribute) => attrs.has(attribute))
  ) {
    return 'trust'
  }
  return 'app'
}

/** Injects a parser-blocking trust manifest before the first executable app script.
 * @public
 */
export function injectTrustManifestScriptTag(html: string): string {
  let startup: number | undefined
  let headEnd = 0
  for (const tag of tags(html)) {
    if (tag.name === '/head') {
      headEnd = tag.start
    }
    if (['svg', 'math'].includes(tag.name)) {
      startup ??= tag.start
      break
    }
    if (tag.name !== 'script') {
      continue
    }
    const kind = scriptKind(tag.attributes)
    if (kind === 'data') {
      continue
    }
    if (kind === 'trust') {
      if (startup === undefined) {
        return html
      }
      return (
        html.slice(0, startup) +
        html.slice(tag.start, tag.end) +
        '\n' +
        html.slice(startup, tag.start) +
        html.slice(tag.end)
      )
    }
    startup ??= tag.start
  }
  const insert = startup ?? headEnd
  return html.slice(0, insert) + trustTag + '\n' + html.slice(insert)
}
