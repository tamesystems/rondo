// Zero-dependency Markdown AST parser for bundling repo documentation safely without innerHTML.

export type InlineNode =
  | { readonly kind: 'text'; readonly text: string }
  | { readonly kind: 'code'; readonly code: string }
  | { readonly kind: 'strong'; readonly children: readonly InlineNode[] }
  | { readonly kind: 'em'; readonly children: readonly InlineNode[] }
  | { readonly kind: 'strike'; readonly children: readonly InlineNode[] }
  | { readonly kind: 'link'; readonly href: string; readonly children: readonly InlineNode[] }

export interface ListItemNode {
  readonly checked?: boolean | undefined
  readonly children: readonly InlineNode[]
}

export type BlockNode =
  | {
      readonly kind: 'heading'
      readonly level: 1 | 2 | 3 | 4
      readonly id: string
      readonly text: string
      readonly children: readonly InlineNode[]
    }
  | { readonly kind: 'paragraph'; readonly children: readonly InlineNode[] }
  | { readonly kind: 'code'; readonly language: string; readonly code: string }
  | { readonly kind: 'blockquote'; readonly blocks: readonly BlockNode[] }
  | { readonly kind: 'list'; readonly ordered: boolean; readonly items: readonly ListItemNode[] }
  | {
      readonly kind: 'table'
      readonly headers: readonly (readonly InlineNode[])[]
      readonly rows: readonly (readonly (readonly InlineNode[])[])[]
    }
  | { readonly kind: 'hr' }
  | {
      readonly kind: 'image'
      readonly src: string
      readonly darkSrc: string | undefined
      readonly alt: string
    }

export interface TocHeading {
  readonly id: string
  readonly level: 2 | 3
  readonly text: string
}

export interface ParsedMarkdown {
  readonly blocks: readonly BlockNode[]
  readonly toc: readonly TocHeading[]
}

export function slugifyHeading(text: string): string {
  const base = text
    .toLowerCase()
    .replaceAll(/`[^`]*`/g, (segment) => segment.slice(1, -1))
    .replaceAll(/[^a-z0-9\s-]/g, '')
    .trim()
    .replaceAll(/\s+/g, '-')
    .replaceAll(/-+/g, '-')
  return base === '' ? 'section' : base
}

function stripInlineMarkdown(text: string): string {
  return text
    .replaceAll(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replaceAll(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replaceAll(/[`*_~]/g, '')
    .trim()
}

function findClosingDelimiter(text: string, delimiter: string, from: number): number {
  const idx = text.indexOf(delimiter, from)
  return idx > from ? idx : -1
}

function parseLinkAt(
  text: string,
  index: number,
): { readonly node: InlineNode; readonly nextIndex: number } | undefined {
  const closeBracket = text.indexOf(']', index + 1)
  if (closeBracket === -1 || text[closeBracket + 1] !== '(') {
    return undefined
  }
  const closeParen = text.indexOf(')', closeBracket + 2)
  if (closeParen === -1) {
    return undefined
  }
  const label = text.slice(index + 1, closeBracket)
  const rawHref = text.slice(closeBracket + 2, closeParen).trim()
  const href = rawHref.split(/\s+/, 1)[0] ?? rawHref
  return {
    node: { kind: 'link', href, children: parseInlines(label) },
    nextIndex: closeParen + 1,
  }
}

function delimiterKind(delimiter: '**' | '~~' | '*' | '_'): 'strong' | 'strike' | 'em' {
  if (delimiter === '**') {
    return 'strong'
  }
  if (delimiter === '~~') {
    return 'strike'
  }
  return 'em'
}

function parseWrappedAt(
  text: string,
  index: number,
  delimiter: '**' | '~~' | '*' | '_',
): { readonly node: InlineNode; readonly nextIndex: number } | undefined {
  const start = index + delimiter.length
  const close = findClosingDelimiter(text, delimiter, start)
  if (close === -1) {
    return undefined
  }
  const inner = text.slice(start, close)
  if (inner.trim() === '') {
    return undefined
  }
  const children = parseInlines(inner)
  return { node: { kind: delimiterKind(delimiter), children }, nextIndex: close + delimiter.length }
}

function matchSpecialInline(
  text: string,
  index: number,
): { readonly node: InlineNode; readonly nextIndex: number } | undefined {
  const ch = text[index]
  if (ch === '`') {
    const close = findClosingDelimiter(text, '`', index + 1)
    if (close !== -1) {
      return { node: { kind: 'code', code: text.slice(index + 1, close) }, nextIndex: close + 1 }
    }
  }
  if (ch === '[') {
    return parseLinkAt(text, index)
  }
  if (text.startsWith('**', index)) {
    return parseWrappedAt(text, index, '**')
  }
  if (text.startsWith('~~', index)) {
    return parseWrappedAt(text, index, '~~')
  }
  if (ch === '*' || ch === '_') {
    return parseWrappedAt(text, index, ch)
  }
  return undefined
}

export function parseInlines(raw: string): InlineNode[] {
  const text = raw.replaceAll(/<br\s*\/?>/gi, ' ').replaceAll(/&amp;/g, '&')
  const nodes: InlineNode[] = []
  let buffer = ''
  let i = 0
  const flush = () => {
    if (buffer !== '') {
      nodes.push({ kind: 'text', text: buffer })
      buffer = ''
    }
  }
  while (i < text.length) {
    if (text[i] === '!' && text[i + 1] === '[') {
      const img = parseLinkAt(text, i + 1)
      if (img !== undefined) {
        i = img.nextIndex
        continue
      }
    }
    const special = matchSpecialInline(text, i)
    if (special !== undefined) {
      flush()
      nodes.push(special.node)
      i = special.nextIndex
      continue
    }
    buffer += text[i] ?? ''
    i += 1
  }
  flush()
  return nodes
}

function isSkippableHtmlBlock(line: string): boolean {
  const trimmed = line.trim()
  return (
    /^<(?:p\s+align|\/p|picture|\/picture|source\s|img\s|details|\/details|summary|\/summary)/i.test(
      trimmed,
    ) || trimmed.startsWith('<!--')
  )
}

/** A `<picture>` names its dark variant in a `<source>` line above the `<img>` it wraps. */
function parseDarkSource(line: string): string | undefined {
  return /^\s*<source\s[^>]*prefers-color-scheme:\s*dark/i.test(line)
    ? /\bsrcset="([^"]+)"/i.exec(line)?.[1]
    : undefined
}

/** READMEs embed pictures as HTML `<img>` lines; the `<picture>` wrapper around one is skipped. */
function parseImage(line: string, darkSrc: string | undefined): BlockNode | undefined {
  const src = /^\s*<img\s[^>]*\bsrc="([^"]+)"/i.exec(line)?.[1]
  if (src === undefined) {
    return undefined
  }
  return { kind: 'image', src, darkSrc, alt: /\balt="([^"]*)"/i.exec(line)?.[1] ?? '' }
}

function isTableDivider(line: string): boolean {
  const trimmed = line.trim()
  return trimmed.includes('|') && /^\|?[\s:|-]+\|?$/.test(trimmed) && trimmed.includes('-')
}

function splitTableRow(line: string): string[] {
  let trimmed = line.trim()
  if (trimmed.startsWith('|')) {
    trimmed = trimmed.slice(1)
  }
  if (trimmed.endsWith('|')) {
    trimmed = trimmed.slice(0, -1)
  }
  return trimmed.split('|').map((cell) => cell.trim())
}

function isHorizontalRule(line: string): boolean {
  return /^(?:-{3,}|\*{3,}|_{3,})$/.test(line.trim())
}

function isListLine(line: string): { ordered: boolean; content: string; checked?: boolean } | null {
  const unordered = /^\s*[-*+]\s+(.*)$/.exec(line)
  if (unordered?.[1] !== undefined) {
    const task = /^\[([ xX])\]\s+(.*)$/.exec(unordered[1])
    if (task?.[1] !== undefined && task[2] !== undefined) {
      return { ordered: false, content: task[2], checked: task[1].toLowerCase() === 'x' }
    }
    return { ordered: false, content: unordered[1] }
  }
  const ordered = /^\s*\d+\.\s+(.*)$/.exec(line)
  if (ordered?.[1] !== undefined) {
    return { ordered: true, content: ordered[1] }
  }
  return null
}

function parseFencedCode(
  lines: readonly string[],
  start: number,
): { readonly block: BlockNode; readonly nextIndex: number } {
  const header = (lines[start] ?? '').trim()
  const fence = header.startsWith('~~~') ? '~~~' : '```'
  const language = header.slice(fence.length).trim()
  const codeLines: string[] = []
  let i = start + 1
  while (i < lines.length && !(lines[i] ?? '').trim().startsWith(fence)) {
    codeLines.push(lines[i] ?? '')
    i += 1
  }
  return {
    block: { kind: 'code', language, code: codeLines.join('\n') },
    nextIndex: i < lines.length ? i + 1 : i,
  }
}

function parseTableBlock(
  lines: readonly string[],
  start: number,
): { readonly block: BlockNode; readonly nextIndex: number } {
  const headers = splitTableRow(lines[start] ?? '').map((cell) => parseInlines(cell))
  const rows: InlineNode[][][] = []
  let i = start + 2
  while (i < lines.length) {
    const raw = lines[i] ?? ''
    if (raw.trim() === '' || !raw.includes('|')) {
      break
    }
    rows.push(splitTableRow(raw).map((cell) => parseInlines(cell)))
    i += 1
  }
  return { block: { kind: 'table', headers, rows }, nextIndex: i }
}

function parseListBlock(
  lines: readonly string[],
  start: number,
  ordered: boolean,
): { readonly block: BlockNode; readonly nextIndex: number } {
  const items: ListItemNode[] = []
  let i = start
  while (i < lines.length) {
    const parsed = isListLine(lines[i] ?? '')
    if (parsed === null || parsed.ordered !== ordered) {
      break
    }
    items.push({ checked: parsed.checked, children: parseInlines(parsed.content) })
    i += 1
  }
  return { block: { kind: 'list', ordered, items }, nextIndex: i }
}

function parseBlockquote(
  lines: readonly string[],
  start: number,
): { readonly block: BlockNode; readonly nextIndex: number } {
  const inner: string[] = []
  let i = start
  while (i < lines.length && /^\s*>/.test(lines[i] ?? '')) {
    inner.push((lines[i] ?? '').replace(/^\s*>\s?/, ''))
    i += 1
  }
  const nested = parseMarkdown(inner.join('\n'))
  return { block: { kind: 'blockquote', blocks: nested.blocks }, nextIndex: i }
}

function isBlockStart(lines: readonly string[], index: number): boolean {
  const raw = lines[index] ?? ''
  const trimmed = raw.trim()
  if (trimmed === '' || isSkippableHtmlBlock(raw) || isHorizontalRule(raw)) {
    return true
  }
  if (/^#{1,6}\s+/.test(trimmed) || trimmed.startsWith('```') || trimmed.startsWith('~~~')) {
    return true
  }
  if (/^\s*>/.test(raw) || isListLine(raw) !== null) {
    return true
  }
  return raw.includes('|') && isTableDivider(lines[index + 1] ?? '')
}

function parseParagraph(
  lines: readonly string[],
  start: number,
): { readonly block: BlockNode; readonly nextIndex: number } {
  const parts: string[] = []
  let i = start
  while (i < lines.length && (i === start || !isBlockStart(lines, i))) {
    parts.push((lines[i] ?? '').trim())
    i += 1
  }
  return { block: { kind: 'paragraph', children: parseInlines(parts.join(' ')) }, nextIndex: i }
}

function uniqueSlug(base: string, counts: Map<string, number>): string {
  const seen = counts.get(base) ?? 0
  counts.set(base, seen + 1)
  return seen === 0 ? base : `${base}-${seen + 1}`
}

function parseHeading(
  trimmed: string,
  slugCounts: Map<string, number>,
  toc: TocHeading[],
): BlockNode | undefined {
  const match = /^(#{1,6})\s+(.+?)\s*#*$/.exec(trimmed)
  if (match?.[1] === undefined || match[2] === undefined) {
    return undefined
  }
  const level = Math.min(4, match[1].length) as 1 | 2 | 3 | 4
  const text = stripInlineMarkdown(match[2])
  const id = uniqueSlug(slugifyHeading(text), slugCounts)
  if (level === 2 || level === 3) {
    toc.push({ id, level, text })
  }
  return { kind: 'heading', level, id, text, children: parseInlines(match[2]) }
}

function parseNextBlock(
  lines: readonly string[],
  i: number,
  slugCounts: Map<string, number>,
  toc: TocHeading[],
): { readonly block: BlockNode; readonly nextIndex: number } {
  const raw = lines[i] ?? ''
  const trimmed = raw.trim()
  if (trimmed.startsWith('```') || trimmed.startsWith('~~~')) {
    return parseFencedCode(lines, i)
  }
  const heading = parseHeading(trimmed, slugCounts, toc)
  if (heading !== undefined) {
    return { block: heading, nextIndex: i + 1 }
  }
  if (isHorizontalRule(raw)) {
    return { block: { kind: 'hr' }, nextIndex: i + 1 }
  }
  if (/^\s*>/.test(raw)) {
    return parseBlockquote(lines, i)
  }
  if (raw.includes('|') && isTableDivider(lines[i + 1] ?? '')) {
    return parseTableBlock(lines, i)
  }
  const listStart = isListLine(raw)
  if (listStart !== null) {
    return parseListBlock(lines, i, listStart.ordered)
  }
  return parseParagraph(lines, i)
}

export function parseMarkdown(source: string): ParsedMarkdown {
  const lines = source.replaceAll('\r\n', '\n').split('\n')
  const blocks: BlockNode[] = []
  const toc: TocHeading[] = []
  const slugCounts = new Map<string, number>()
  let darkSrc: string | undefined
  let i = 0
  while (i < lines.length) {
    const raw = lines[i] ?? ''
    const image = parseImage(raw, darkSrc)
    if (image !== undefined) {
      blocks.push(image)
    }
    darkSrc = image === undefined ? (parseDarkSource(raw) ?? darkSrc) : undefined
    if (raw.trim() === '' || isSkippableHtmlBlock(raw)) {
      i += 1
      continue
    }
    const parsed = parseNextBlock(lines, i, slugCounts, toc)
    blocks.push(parsed.block)
    i = parsed.nextIndex
  }
  return { blocks, toc }
}
