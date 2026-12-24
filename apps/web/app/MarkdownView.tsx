import { css, on, type Handle, type RemixNode } from 'remix/component'

import {
  Button,
  color,
  density,
  font,
  Icon,
  requestRender,
  tokens,
  typeScale,
  type ThemeMode,
} from '@tamesystems/rondo-ui'

import { resolveDocImage, resolveDocLink } from './docs-catalog.ts'
import type { BlockNode, InlineNode, ListItemNode } from './markdown.ts'
import { MermaidDiagram } from './MermaidDiagram.tsx'
import { isModifiedClick } from './router.ts'

export interface MarkdownViewProps {
  readonly blocks: readonly BlockNode[]
  readonly repoPath: string
  readonly theme: ThemeMode
  readonly onNavigate: (href: string) => void
}

interface CodeBlockProps {
  readonly language: string
  readonly code: string
}

function CopyableCodeBlock(handle: Handle<CodeBlockProps>) {
  let copied = false
  let timer: ReturnType<typeof setTimeout> | undefined
  handle.signal.addEventListener(
    'abort',
    () => {
      if (timer !== undefined) {
        clearTimeout(timer)
      }
    },
    { once: true },
  )
  const copy = () => {
    const text = handle.props.code
    if (typeof navigator !== 'undefined' && navigator.clipboard !== undefined) {
      void navigator.clipboard.writeText(text).catch(() => undefined)
    }
    copied = true
    requestRender(handle)
    if (timer !== undefined) {
      clearTimeout(timer)
    }
    timer = setTimeout(() => {
      copied = false
      requestRender(handle)
    }, 1_800)
  }

  return () => {
    const { language, code } = handle.props
    return (
      <div mix={codeCard}>
        <div mix={codeHeader}>
          <span mix={codeLang}>{language || 'text'}</span>
          <Button size="sm" variant="ghost" onPress={copy}>
            <Icon name={copied ? 'check' : 'copy'} size={13} />
            {copied ? 'Copied' : 'Copy'}
          </Button>
        </div>
        <pre mix={codePre}>
          <code mix={codeText}>{code}</code>
        </pre>
      </div>
    )
  }
}

function renderInlines(
  nodes: readonly InlineNode[],
  repoPath: string,
  onNavigate: (href: string) => void,
  keyPrefix: string,
): RemixNode[] {
  return nodes.map((node, idx) => {
    const key = `${keyPrefix}-${idx}`
    switch (node.kind) {
      case 'text':
        return node.text
      case 'code':
        return (
          <code key={key} mix={inlineCode}>
            {node.code}
          </code>
        )
      case 'strong':
        return (
          <strong key={key}>
            {renderInlines(node.children, repoPath, onNavigate, `${key}-s`)}
          </strong>
        )
      case 'em':
        return <em key={key}>{renderInlines(node.children, repoPath, onNavigate, `${key}-e`)}</em>
      case 'strike':
        return <del key={key}>{renderInlines(node.children, repoPath, onNavigate, `${key}-d`)}</del>
      case 'link': {
        const resolved = resolveDocLink(repoPath, node.href)
        const children = renderInlines(node.children, repoPath, onNavigate, `${key}-a`)
        if (resolved.kind === 'external') {
          return (
            <a
              key={key}
              href={resolved.href}
              target="_blank"
              rel="noopener noreferrer"
              mix={proseLink}
            >
              {children}
            </a>
          )
        }
        if (resolved.kind === 'hash') {
          return (
            <a key={key} href={resolved.href} mix={proseLink}>
              {children}
            </a>
          )
        }
        return (
          <a
            key={key}
            href={resolved.href}
            mix={[
              proseLink,
              on('click', (event) => {
                if (isModifiedClick(event)) {
                  return
                }
                event.preventDefault()
                onNavigate(resolved.href)
              }),
            ]}
          >
            {children}
          </a>
        )
      }
    }
  })
}

function renderHeading(
  block: Extract<BlockNode, { kind: 'heading' }>,
  repoPath: string,
  onNavigate: (href: string) => void,
  key: string,
): RemixNode {
  const content = renderInlines(block.children, repoPath, onNavigate, `${key}-h`)
  if (block.level === 1) {
    return (
      <h1 key={key} id={block.id} mix={h1Style}>
        {content}
      </h1>
    )
  }
  if (block.level === 2) {
    return (
      <h2 key={key} id={block.id} mix={h2Style}>
        {content}
      </h2>
    )
  }
  if (block.level === 3) {
    return (
      <h3 key={key} id={block.id} mix={h3Style}>
        {content}
      </h3>
    )
  }
  return (
    <h4 key={key} id={block.id} mix={h4Style}>
      {content}
    </h4>
  )
}

function renderListItem(
  item: ListItemNode,
  repoPath: string,
  onNavigate: (href: string) => void,
  key: string,
): RemixNode {
  return (
    <li key={key} mix={item.checked !== undefined ? taskItem : listItem}>
      {item.checked !== undefined ? (
        <span mix={taskIcon} aria-label={item.checked ? 'Done' : 'Open'}>
          <Icon
            name={item.checked ? 'checkCircle' : 'dot'}
            size={15}
            color={item.checked ? color.success : color.textSecondary}
          />
        </span>
      ) : null}
      <span>{renderInlines(item.children, repoPath, onNavigate, `${key}-i`)}</span>
    </li>
  )
}

/** In the dark theme a picture uses its dark variant when the site ships one. */
function imageSource(
  block: Extract<BlockNode, { kind: 'image' }>,
  repoPath: string,
  theme: ThemeMode,
): string | undefined {
  const dark = theme === 'dark' && block.darkSrc !== undefined ? block.darkSrc : block.src
  return resolveDocImage(repoPath, dark) ?? resolveDocImage(repoPath, block.src)
}

function renderBlock(
  block: BlockNode,
  repoPath: string,
  theme: ThemeMode,
  onNavigate: (href: string) => void,
  key: string,
): RemixNode {
  switch (block.kind) {
    case 'heading':
      return renderHeading(block, repoPath, onNavigate, key)
    case 'paragraph':
      return (
        <p key={key} mix={paraStyle}>
          {renderInlines(block.children, repoPath, onNavigate, `${key}-p`)}
        </p>
      )
    case 'code':
      return block.language.toLowerCase() === 'mermaid' ? (
        <MermaidDiagram key={key} code={block.code} />
      ) : (
        <CopyableCodeBlock key={key} language={block.language} code={block.code} />
      )
    case 'blockquote':
      return (
        <blockquote key={key} mix={quoteStyle}>
          {block.blocks.map((child, idx) =>
            renderBlock(child, repoPath, theme, onNavigate, `${key}-q-${idx}`),
          )}
        </blockquote>
      )
    case 'list': {
      const rendered = block.items.map((item, idx) =>
        renderListItem(item, repoPath, onNavigate, `${key}-li-${idx}`),
      )
      return block.ordered ? (
        <ol key={key} mix={orderedList}>
          {rendered}
        </ol>
      ) : (
        <ul key={key} mix={unorderedList}>
          {rendered}
        </ul>
      )
    }
    case 'table':
      return (
        <div key={key} mix={tableWrap}>
          <table mix={tableStyle}>
            <thead>
              <tr>
                {block.headers.map((cell, cIdx) => (
                  <th key={`${key}-th-${cIdx}`} mix={thStyle}>
                    {renderInlines(cell, repoPath, onNavigate, `${key}-th-${cIdx}`)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {block.rows.map((row, rIdx) => (
                <tr key={`${key}-tr-${rIdx}`} mix={trStyle}>
                  {row.map((cell, cIdx) => (
                    <td key={`${key}-td-${rIdx}-${cIdx}`} mix={tdStyle}>
                      {renderInlines(cell, repoPath, onNavigate, `${key}-td-${rIdx}-${cIdx}`)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )
    case 'hr':
      return <hr key={key} mix={hrStyle} />
    case 'image': {
      const src = imageSource(block, repoPath, theme)
      return src === undefined ? null : <img key={key} src={src} alt={block.alt} mix={imageStyle} />
    }
  }
}

export function MarkdownView(handle: Handle<MarkdownViewProps>) {
  return () => {
    const { blocks, repoPath, theme, onNavigate } = handle.props
    return (
      <div mix={proseRoot}>
        {blocks.map((block, idx) => {
          const next = blocks[idx + 1]
          // An h2 draws its own top rule, so a rule right before one would double the line.
          return block.kind === 'hr' && next?.kind === 'heading' && next.level === 2
            ? null
            : renderBlock(block, repoPath, theme, onNavigate, `b-${idx}`)
        })}
      </div>
    )
  }
}

const proseRoot = css({
  display: 'grid',
  gap: '14px',
  minWidth: 0,
  color: color.text,
  fontSize: typeScale.md,
  lineHeight: 1.65,
  '& > :where(p, ul, ol, blockquote)': { maxWidth: '72ch' },
})

const h1Style = css({
  margin: '0 0 4px',
  fontSize: tokens['font.size.heading.lg'],
  fontWeight: 700,
  lineHeight: 1.18,
  letterSpacing: '-0.02em',
  color: color.text,
  scrollMarginTop: '72px',
})

const h2Style = css({
  margin: '20px 0 2px',
  paddingTop: '14px',
  borderTop: `1px solid ${color.border}`,
  fontSize: tokens['font.size.heading.sm'],
  fontWeight: 700,
  lineHeight: 1.25,
  letterSpacing: '-0.015em',
  color: color.text,
  scrollMarginTop: '72px',
})

const h3Style = css({
  margin: '14px 0 0',
  fontSize: tokens['font.size.heading.xs'],
  fontWeight: 600,
  lineHeight: 1.3,
  color: color.text,
  scrollMarginTop: '72px',
})

const h4Style = css({
  margin: '10px 0 0',
  fontSize: typeScale.md,
  fontWeight: 600,
  lineHeight: 1.35,
  color: color.text,
  scrollMarginTop: '72px',
})

const paraStyle = css({
  margin: 0,
  color: color.text,
})

const inlineCode = css({
  fontFamily: font.mono,
  fontSize: typeScale.sm,
  padding: '1px 5px',
  borderRadius: '4px',
  background: color.surfaceSubtle,
  border: `1px solid ${color.border}`,
  color: color.text,
})

const proseLink = css({
  color: color.brand,
  fontWeight: 600,
  textDecoration: 'underline',
  textUnderlineOffset: '2px',
  '&:hover': { color: color.brandHover },
  '&:focus-visible': { outline: `2px solid ${color.focus}`, outlineOffset: '2px' },
})

const codeCard = css({
  borderRadius: density.radiusCard,
  border: `1px solid ${color.border}`,
  background: color.surfaceSubtle,
  overflow: 'hidden',
  minWidth: 0,
})

const codeHeader = css({
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  padding: '4px 10px 4px 14px',
  borderBottom: `1px solid ${color.border}`,
  background: color.surface,
})

const codeLang = css({
  fontFamily: font.mono,
  fontSize: typeScale.xs,
  color: color.textSecondary,
  textTransform: 'uppercase',
  letterSpacing: '0.04em',
})

const codePre = css({
  margin: 0,
  padding: '14px 16px',
  overflowX: 'auto',
})

const codeText = css({
  fontFamily: font.mono,
  fontSize: typeScale.sm,
  lineHeight: 1.55,
  color: color.text,
  whiteSpace: 'pre',
})

const quoteStyle = css({
  margin: 0,
  padding: '10px 16px',
  borderLeft: `3px solid ${color.brand}`,
  background: color.brandTint,
  borderRadius: '0 6px 6px 0',
  display: 'grid',
  gap: '8px',
})

const unorderedList = css({
  margin: 0,
  paddingLeft: '22px',
  display: 'grid',
  gap: '6px',
})

const orderedList = css({
  margin: 0,
  paddingLeft: '22px',
  display: 'grid',
  gap: '6px',
})

const listItem = css({
  lineHeight: 1.6,
})

const taskItem = css({
  listStyle: 'none',
  marginLeft: '-22px',
  display: 'flex',
  alignItems: 'flex-start',
  gap: '8px',
  lineHeight: 1.6,
})

const taskIcon = css({
  display: 'inline-flex',
  paddingTop: '4px',
  flexShrink: 0,
})

const tableWrap = css({
  overflowX: 'auto',
  borderRadius: density.radiusCard,
  border: `1px solid ${color.border}`,
  background: color.surface,
})

const tableStyle = css({
  width: '100%',
  borderCollapse: 'collapse',
  fontSize: typeScale.sm,
  lineHeight: 1.45,
})

const thStyle = css({
  textAlign: 'left',
  padding: '10px 12px',
  background: color.surfaceSubtle,
  borderBottom: `1px solid ${color.border}`,
  fontWeight: 600,
  color: color.text,
  whiteSpace: 'nowrap',
})

const trStyle = css({
  '&:not(:last-child) td': { borderBottom: `1px solid ${color.border}` },
})

const tdStyle = css({
  padding: '9px 12px',
  verticalAlign: 'top',
  color: color.text,
})

const imageStyle = css({ maxWidth: '100%', height: 'auto', borderRadius: density.radiusCard })

const hrStyle = css({
  border: 0,
  borderTop: `1px solid ${color.border}`,
  margin: '8px 0',
})
