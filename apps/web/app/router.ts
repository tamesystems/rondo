import type { StagePreviewMode, WorkbenchMode } from '@tamesystems/rondo-studio/workbench'

export type WebRoute =
  | { readonly kind: 'home' }
  | { readonly kind: 'docs'; readonly slug: string }
  | {
      readonly kind: 'studio'
      readonly mode?: WorkbenchMode | undefined
      readonly tab?: 'impact' | undefined
      readonly preview?: StagePreviewMode | undefined
      readonly stack?: string | undefined
    }
  | { readonly kind: 'not-found'; readonly path: string }

export const DEFAULT_DOC_SLUG = 'overview'

function parseStudioMode(raw: string | null): WorkbenchMode | undefined {
  if (raw === 'run' || raw === 'design' || raw === 'orchestrator' || raw === 'json') {
    return raw
  }
  return undefined
}

function parseStudioPreview(raw: string | null): StagePreviewMode | undefined {
  if (raw === 'desktop' || raw === 'cafeone' || raw === 'handheld' || raw === 'ignition') {
    return raw
  }
  return undefined
}

export function normalizePathname(pathname: string): string {
  const trimmed = pathname.replace(/\/+$/, '')
  return trimmed === '' ? '/' : trimmed
}

function parseStudioRoute(search: string): WebRoute {
  const params = new URLSearchParams(search)
  // A bare Studio URL opens the read-only impact map, as every public entry point does.
  const bare = params.size === 0
  return {
    kind: 'studio',
    mode: bare ? 'orchestrator' : parseStudioMode(params.get('mode')),
    tab: bare || params.get('tab') === 'impact' ? 'impact' : undefined,
    preview: parseStudioPreview(params.get('preview')),
    stack: params.get('stack') ?? undefined,
  }
}

export function parseRoute(pathname: string, search = ''): WebRoute {
  const path = normalizePathname(pathname)
  if (path === '/' || path === '/home' || path === '/index.html') {
    return { kind: 'home' }
  }
  if (path === '/docs') {
    return { kind: 'docs', slug: DEFAULT_DOC_SLUG }
  }
  if (path.startsWith('/docs/')) {
    const slug = decodeURIComponent(path.slice('/docs/'.length)).replace(/\/+$/, '')
    return { kind: 'docs', slug: slug === '' ? DEFAULT_DOC_SLUG : slug }
  }
  if (path === '/studio' || path === '/playground') {
    return parseStudioRoute(search)
  }
  return { kind: 'not-found', path }
}

export function studioHref(options?: {
  readonly mode?: WorkbenchMode | undefined
  readonly preview?: StagePreviewMode | undefined
  readonly stack?: string | undefined
  readonly orchestratorTab?: 'impact' | undefined
}): string {
  const params = new URLSearchParams()
  if (options?.mode !== undefined) {
    params.set('mode', options.mode)
  }
  if (options?.preview !== undefined) {
    params.set('preview', options.preview)
  }
  if (options?.stack !== undefined) {
    params.set('stack', options.stack)
  }
  if (options?.orchestratorTab !== undefined) {
    params.set('tab', options.orchestratorTab)
  }
  const query = params.toString()
  return query === '' ? '/studio' : `/studio?${query}`
}

/** Every public Studio entry point lands on the read-only impact map, not app-builder Run mode. */
export const STUDIO_IMPACT_HREF = studioHref({ mode: 'orchestrator', orchestratorTab: 'impact' })

export function docHref(slug: string, hash?: string): string {
  const base = slug === DEFAULT_DOC_SLUG ? '/docs' : `/docs/${encodeURIComponent(slug)}`
  return hash ? `${base}#${encodeURIComponent(hash)}` : base
}

export function isModifiedClick(event: MouseEvent): boolean {
  return event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0
}
