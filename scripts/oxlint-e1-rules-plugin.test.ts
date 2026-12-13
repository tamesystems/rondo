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

  it('flags Promise.all combining multiple fetch calls in UI files', () => {
    const rule = plugin.rules['no-blocking-multi-fetch-in-ui']
    const makeCall = (name: string) => ({
      type: 'CallExpression',
      callee: {
        type: 'MemberExpression',
        computed: false,
        object: { type: 'Identifier', name: 'client' },
        property: { type: 'Identifier', name },
      },
      arguments: [],
    })
    expect(
      runRule(rule, 'CallExpression', {
        callee: {
          type: 'MemberExpression',
          computed: false,
          object: { type: 'Identifier', name: 'Promise' },
          property: { type: 'Identifier', name: 'all' },
        },
        arguments: [
          {
            type: 'ArrayExpression',
            elements: [makeCall('getSingleUdo'), makeCall('getDependencies')],
          },
        ],
      }),
    ).toEqual(['blockingMultiFetch'])
    expect(
      runRule(rule, 'CallExpression', {
        callee: {
          type: 'MemberExpression',
          computed: false,
          object: { type: 'Identifier', name: 'Promise' },
          property: { type: 'Identifier', name: 'all' },
        },
        arguments: [
          {
            type: 'ArrayExpression',
            elements: [makeCall('getSingleUdo')],
          },
        ],
      }),
    ).toEqual([])
  })

  it('flags loading state trapped only in an empty branch when aria-busy is absent', () => {
    const rule = plugin.rules['no-hidden-loading-in-empty-branch']
    const emptyBranchLoading = {
      type: 'ConditionalExpression',
      test: { type: 'Identifier', name: 'draft' },
      consequent: { type: 'JSXElement', children: [] },
      alternate: {
        type: 'JSXElement',
        children: [
          {
            type: 'JSXExpressionContainer',
            expression: {
              type: 'ConditionalExpression',
              test: {
                type: 'MemberExpression',
                computed: false,
                object: { type: 'Identifier', name: 'st' },
                property: { type: 'Identifier', name: 'loadingItem' },
              },
              consequent: { type: 'Literal', value: 'Loading…' },
              alternate: { type: 'Literal', value: 'Empty' },
            },
          },
        ],
      },
    }

    const reportedWithoutBusy: string[] = []
    const h1 = rule.create({ report: (e) => reportedWithoutBusy.push(e.messageId) })
    h1['ConditionalExpression']?.(emptyBranchLoading)
    h1['Program:exit']?.({})
    expect(reportedWithoutBusy).toEqual(['hiddenLoading'])

    const reportedWithBusy: string[] = []
    const h2 = rule.create({ report: (e) => reportedWithBusy.push(e.messageId) })
    h2['JSXAttribute']?.({ name: { type: 'JSXIdentifier', name: 'aria-busy' } })
    h2['ConditionalExpression']?.(emptyBranchLoading)
    h2['Program:exit']?.({})
    expect(reportedWithBusy).toEqual([])
  })

  it('flags raw <select>, <dialog>, and non-file <input> elements outside rondo-ui', () => {
    const rule = plugin.rules['no-raw-native-controls']
    const makeTypeAttr = (val: string) => ({
      type: 'JSXAttribute',
      name: { type: 'JSXIdentifier', name: 'type' },
      value: { type: 'Literal', value: val },
    })
    expect(
      runRule(rule, 'JSXOpeningElement', {
        name: { type: 'JSXIdentifier', name: 'select' },
        attributes: [],
      }),
    ).toEqual(['rawSelect'])
    expect(
      runRule(rule, 'JSXOpeningElement', {
        name: { type: 'JSXIdentifier', name: 'dialog' },
        attributes: [],
      }),
    ).toEqual(['rawDialog'])
    expect(
      runRule(rule, 'JSXOpeningElement', {
        name: { type: 'JSXIdentifier', name: 'input' },
        attributes: [makeTypeAttr('date')],
      }),
    ).toEqual(['rawDateInput'])
    expect(
      runRule(rule, 'JSXOpeningElement', {
        name: { type: 'JSXIdentifier', name: 'input' },
        attributes: [makeTypeAttr('checkbox')],
      }),
    ).toEqual(['rawCheckboxInput'])
    expect(
      runRule(rule, 'JSXOpeningElement', {
        name: { type: 'JSXIdentifier', name: 'input' },
        attributes: [makeTypeAttr('text')],
      }),
    ).toEqual(['rawInput'])
    expect(
      runRule(rule, 'JSXOpeningElement', {
        name: { type: 'JSXIdentifier', name: 'input' },
        attributes: [makeTypeAttr('file')],
      }),
    ).toEqual([])
    expect(
      runRule(rule, 'JSXOpeningElement', {
        name: { type: 'JSXIdentifier', name: 'Select' },
        attributes: [],
      }),
    ).toEqual([])
  })

  it('flags raw <button aria-pressed> and <button role="tab"> while allowing disclosure <button aria-expanded>', () => {
    const rule = plugin.rules['no-adhoc-toggle-or-tab']
    expect(
      runRule(rule, 'JSXOpeningElement', {
        name: { type: 'JSXIdentifier', name: 'button' },
        attributes: [
          { type: 'JSXAttribute', name: { type: 'JSXIdentifier', name: 'aria-pressed' } },
        ],
      }),
    ).toEqual(['adhocToggle'])
    expect(
      runRule(rule, 'JSXOpeningElement', {
        name: { type: 'JSXIdentifier', name: 'button' },
        attributes: [
          {
            type: 'JSXAttribute',
            name: { type: 'JSXIdentifier', name: 'role' },
            value: { type: 'Literal', value: 'tab' },
          },
        ],
      }),
    ).toEqual(['adhocTab'])
    expect(
      runRule(rule, 'JSXOpeningElement', {
        name: { type: 'JSXIdentifier', name: 'button' },
        attributes: [
          { type: 'JSXAttribute', name: { type: 'JSXIdentifier', name: 'aria-expanded' } },
        ],
      }),
    ).toEqual([])
    expect(
      runRule(rule, 'JSXOpeningElement', {
        name: { type: 'JSXIdentifier', name: 'ToggleButton' },
        attributes: [
          { type: 'JSXAttribute', name: { type: 'JSXIdentifier', name: 'aria-pressed' } },
        ],
      }),
    ).toEqual([])
  })
})
