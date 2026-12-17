import { describe, expect, it } from 'vite-plus/test'

import { resolveDocLink } from './docs-catalog.ts'
import { parseMarkdown } from './markdown.ts'
import { docHref, parseRoute, studioHref } from './router.ts'

describe('markdown parser', () => {
  it('extracts headings, TOC, code fences, tables, lists, and blockquotes', () => {
    const md = [
      '# Rondo Overview',
      '',
      'Intro with `inline` and **bold** and [Arch](./docs/ARCHITECTURE.md).',
      '',
      '## Key Features',
      '',
      '- [x] Classic Pages',
      '- [ ] Hardware sign-off',
      '',
      '```sh',
      'pnpm add @tamesystems/jde',
      '```',
      '',
      '| Target | Mode |',
      '| --- | --- |',
      '| E1 | Classic Page |',
      '',
      '> Fail-closed durability.',
    ].join('\n')

    const parsed = parseMarkdown(md)
    expect(parsed.toc).toEqual([{ id: 'key-features', level: 2, text: 'Key Features' }])
    expect(parsed.blocks.map((block) => block.kind)).toEqual([
      'heading',
      'paragraph',
      'heading',
      'list',
      'code',
      'table',
      'blockquote',
    ])
  })
})

describe('router and doc link resolution', () => {
  it('parses home, docs, studio deep links, and not-found routes', () => {
    expect(parseRoute('/')).toEqual({ kind: 'home' })
    expect(parseRoute('/docs')).toEqual({ kind: 'docs', slug: 'overview' })
    expect(parseRoute('/docs/classic-pages')).toEqual({ kind: 'docs', slug: 'classic-pages' })
    expect(parseRoute('/studio', '?mode=orchestrator&preview=ignition&stack=held-orders')).toEqual({
      kind: 'studio',
      mode: 'orchestrator',
      preview: 'ignition',
      stack: 'held-orders',
    })
    expect(parseRoute('/unknown')).toEqual({ kind: 'not-found', path: '/unknown' })
  })

  it('resolves relative repository doc links into internal SPA routes', () => {
    expect(resolveDocLink('README.md', './docs/ARCHITECTURE.md')).toEqual({
      kind: 'internal',
      href: '/docs/architecture',
    })
    expect(resolveDocLink('docs/ARCHITECTURE.md', '../WRITING_STYLE.md#rules')).toEqual({
      kind: 'internal',
      href: '/docs/writing-style#rules',
    })
    expect(resolveDocLink('docs/ROADMAP.md', './JDE_CLASSIC_PAGES.md')).toEqual({
      kind: 'internal',
      href: '/docs/classic-pages',
    })
    expect(resolveDocLink('README.md', './LICENSE')).toEqual({
      kind: 'external',
      href: 'https://github.com/tamesystems/rondo/blob/main/LICENSE',
    })
  })

  it('builds canonical studio and doc hrefs', () => {
    expect(studioHref()).toBe('/studio')
    expect(studioHref({ mode: 'orchestrator' })).toBe('/studio?mode=orchestrator')
    expect(studioHref({ mode: 'orchestrator', orchestratorTab: 'impact' })).toBe(
      '/studio?mode=orchestrator&tab=impact',
    )
    expect(docHref('overview')).toBe('/docs')
    expect(docHref('jde-sdk')).toBe('/docs/jde-sdk')
  })
})
