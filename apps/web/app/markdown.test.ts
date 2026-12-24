import { describe, expect, it } from 'vite-plus/test'

import {
  DOC_ENTRIES,
  DOC_SECTIONS,
  findDocEntry,
  resolveDocImage,
  resolveDocLink,
} from './docs-catalog.ts'
import { parseMarkdown } from './markdown.ts'
import { docHref, parseRoute, STUDIO_IMPACT_HREF, studioHref } from './router.ts'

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

describe('documentation images', () => {
  it('keeps an HTML image as a block and drops the picture wrapper around it', () => {
    const parsed = parseMarkdown(
      [
        '<p align="left">',
        '  <picture>',
        '    <source media="(prefers-color-scheme: dark)" srcset="./docs/images/impact-map-dark.png" />',
        '    <img alt="Rondo’s map" src="./docs/images/impact-map.png" width="820" />',
        '  </picture>',
        '</p>',
        '',
        'After the picture.',
      ].join('\n'),
    )
    expect(parsed.blocks).toEqual([
      {
        kind: 'image',
        src: './docs/images/impact-map.png',
        darkSrc: './docs/images/impact-map-dark.png',
        alt: 'Rondo’s map',
      },
      { kind: 'paragraph', children: [{ kind: 'text', text: 'After the picture.' }] },
    ])
  })

  it('keeps no dark variant for a picture whose only source is light', () => {
    const parsed = parseMarkdown(
      [
        '<picture>',
        '  <source media="(prefers-color-scheme: dark)" srcset="./a-dark.png" />',
        '  <img alt="A" src="./a.png" />',
        '</picture>',
        '<picture>',
        '  <source media="(prefers-color-scheme: light)" srcset="./b.png" />',
        '  <img alt="B" src="./b.png" />',
        '</picture>',
      ].join('\n'),
    )
    expect(parsed.blocks).toEqual([
      { kind: 'image', src: './a.png', darkSrc: './a-dark.png', alt: 'A' },
      { kind: 'image', src: './b.png', darkSrc: undefined, alt: 'B' },
    ])
  })

  it('serves a bundled picture and, as a negative control, no picture it does not bundle', () => {
    expect(resolveDocImage('README.md', './docs/images/impact-map.png')).toContain('impact-map')
    expect(resolveDocImage('docs/TESTING.md', './images/impact-map.png')).toContain('impact-map')
    expect(resolveDocImage('README.md', './docs/images/impact-map-dark.png')).toContain(
      'impact-map-dark',
    )
    expect(resolveDocImage('README.md', './docs/brand/rondo-lockup.svg')).toBeUndefined()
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
    expect(resolveDocLink('docs/ARCHITECTURE.md', './TESTING.md#rules')).toEqual({
      kind: 'internal',
      href: '/docs/testing#rules',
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
    expect(STUDIO_IMPACT_HREF).toBe('/studio?mode=orchestrator&tab=impact')
    expect(docHref('overview')).toBe('/docs')
    expect(docHref('jde-sdk')).toBe('/docs/jde-sdk')
  })
})

describe('public docs navigation', () => {
  it('groups guides by practitioner job, starting with understanding what you own', () => {
    expect(DOC_SECTIONS.map((section) => section.title)).toEqual([
      'Start by understanding',
      'CNC, security & governance',
      'Build apps, handhelds & HMIs',
      'SDK & reference',
    ])
    // Section order is pager order, so previous/next never jumps between jobs.
    expect(DOC_ENTRIES.map((entry) => `${entry.section}/${entry.slug}`)).toEqual([
      'understand/overview',
      'understand/tao-of-jde',
      'understand/orchestrator-sdk',
      'governance/classic-pages',
      'governance/setup-kit',
      'governance/security',
      'build/ba-workflows',
      'build/android-handheld',
      'build/ignition-setup',
      'reference/jde-sdk',
      'reference/ecosystem-packages',
      'reference/architecture',
      'reference/design',
      'reference/testing',
      'reference/roadmap',
    ])
  })

  it('negative control: contributor-only guides are not public pages and link out to the repository', () => {
    for (const slug of ['brand', 'writing-style', 'releasing']) {
      expect(findDocEntry(slug), slug).toBeUndefined()
    }
    expect(resolveDocLink('docs/ARCHITECTURE.md', '../WRITING_STYLE.md#rules')).toEqual({
      kind: 'external',
      href: 'https://github.com/tamesystems/rondo/blob/main/WRITING_STYLE.md#rules',
    })
    expect(resolveDocLink('README.md', './docs/brand/BRAND.md').kind).toBe('external')
  })
})
