import { describe, expect, it } from 'vite-plus/test'

import plugin from './oxlint-e1-rules-plugin.mjs'

type Report = { messageId: string }

function runRule(
  rule: {
    create(context: { report(entry: Report): void }): Record<string, (node: unknown) => void>
  },
  visitor: string,
  node: unknown,
): string[] {
  const reported: string[] = []
  const handlers = rule.create({
    report: (entry) => reported.push(entry.messageId),
  })
  handlers[visitor]?.(node)
  return reported
}

describe('e1-rules oxlint plugin', () => {
  it('flags process.env reads', () => {
    const rule = plugin.rules['no-process-env']
    expect(
      runRule(rule, 'MemberExpression', {
        computed: false,
        object: { type: 'Identifier', name: 'process' },
        property: { type: 'Identifier', name: 'env' },
      }),
    ).toEqual(['forbidden'])
  })

  it('flags TLS verification disabling', () => {
    const rule = plugin.rules['no-tls-disable']
    expect(
      runRule(rule, 'Property', {
        computed: false,
        key: { type: 'Identifier', name: 'rejectUnauthorized' },
        value: { type: 'Literal', value: false },
      }),
    ).toEqual(['forbidden'])
    const tlsKey = ['NODE', 'TLS', 'REJECT', 'UNAUTHORIZED'].join('_')
    expect(
      runRule(rule, 'Literal', {
        type: 'Literal',
        value: `${tlsKey}=0`,
      }),
    ).toEqual(['forbidden'])
  })

  it('flags ASCII ellipsis, vague buttons, and generic errors in UI copy', () => {
    const rule = plugin.rules['operator-copy-hygiene']
    expect(runRule(rule, 'JSXText', { value: 'Loading...' })).toEqual(['asciiEllipsis'])
    expect(runRule(rule, 'JSXText', { value: 'Something went wrong.' })).toEqual(['genericError'])
    expect(runRule(rule, 'JSXText', { value: 'Loading…' })).toEqual([])
    expect(
      runRule(rule, 'JSXElement', {
        openingElement: { name: { type: 'JSXIdentifier', name: 'button' } },
        children: [{ type: 'JSXText', value: ' OK ' }],
      }),
    ).toEqual(['vagueButton'])
    expect(
      runRule(rule, 'JSXElement', {
        openingElement: { name: { type: 'JSXIdentifier', name: 'button' } },
        children: [{ type: 'JSXText', value: 'Submit' }],
      }),
    ).toEqual([])
  })

  it('flags hiddenFileInput css declarations using display: none', () => {
    const rule = plugin.rules['no-hidden-file-input']
    expect(
      runRule(rule, 'VariableDeclarator', {
        id: { type: 'Identifier', name: 'hiddenFileInput' },
        init: {
          type: 'CallExpression',
          callee: { type: 'Identifier', name: 'css' },
          arguments: [
            {
              type: 'ObjectExpression',
              properties: [
                {
                  type: 'Property',
                  computed: false,
                  key: { type: 'Identifier', name: 'display' },
                  value: { type: 'Literal', value: 'none' },
                },
              ],
            },
          ],
        },
      }),
    ).toEqual(['forbidden'])
    expect(
      runRule(rule, 'VariableDeclarator', {
        id: { type: 'Identifier', name: 'hiddenFileInput' },
        init: {
          type: 'CallExpression',
          callee: { type: 'Identifier', name: 'css' },
          arguments: [
            {
              type: 'ObjectExpression',
              properties: [
                {
                  type: 'Property',
                  computed: false,
                  key: { type: 'Identifier', name: 'opacity' },
                  value: { type: 'Literal', value: 0 },
                },
              ],
            },
          ],
        },
      }),
    ).toEqual([])
  })

  it('flags raw hex color literals outside SVG data URIs', () => {
    const rule = plugin.rules['no-raw-hex-colors']
    expect(runRule(rule, 'Literal', { type: 'Literal', value: '#003B8E' })).toEqual(['forbidden'])
    expect(runRule(rule, 'Literal', { type: 'Literal', value: '1px solid #d4cfca' })).toEqual([
      'forbidden',
    ])
    expect(
      runRule(rule, 'Literal', {
        type: 'Literal',
        value: 'url("data:image/svg+xml,%3Csvg stroke=\'%235c5651\'/%3E")',
      }),
    ).toEqual([])
    expect(runRule(rule, 'Literal', { type: 'Literal', value: 'var(--e1-brand)' })).toEqual([])
  })
})
