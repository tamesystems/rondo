// @vitest-environment happy-dom
import { createRoot } from 'remix/component'
import { afterEach, beforeAll, describe, expect, it } from 'vite-plus/test'

import {
  DEFAULT_STACK_CATALOG_CONFIG,
  generateEd25519SigningKeyPair,
  signStackSpecEd25519,
  type StackSpec,
} from '@tamesystems/rondo-stacks'

import { IgnitionStackHost } from './index.ts'

beforeAll(() => {
  const desc = Object.getOwnPropertyDescriptor(CSSStyleSheet.prototype, 'insertRule')
  const originalInsertRule = desc?.value as
    | ((this: CSSStyleSheet, rule: string, index?: number) => number)
    | undefined
  CSSStyleSheet.prototype.insertRule = function patchedInsertRule(
    rule: string,
    index?: number,
  ): number {
    try {
      return originalInsertRule ? originalInsertRule.call(this, rule, index) : 0
    } catch {
      return 0
    }
  }
})

afterEach(() => {
  document.body.innerHTML = ''
})

function makeSpec(id: string, title: string): StackSpec {
  return {
    version: 1,
    meta: { id, title, targets: ['ignition'] },
    orchestrations: {},
    initialState: {},
    initialCard: 'main',
    cards: [
      {
        id: 'main',
        title: 'Main',
        blocks: [
          {
            kind: 'facts',
            id: 'facts',
            items: [{ label: 'Title', value: title }],
          },
        ],
      },
    ],
  }
}

describe('R9 item 17: Ignition catalog verifies entry identity', () => {
  it('refuses a catalog entry for stack-a that serves a validly signed stack-b', async () => {
    const keys = generateEd25519SigningKeyPair()
    const signedB = signStackSpecEd25519(makeSpec('stack-b', 'Stack B'), {
      privateKeyHex: keys.privateKeyHex,
      keyId: 'pd-key-2026',
      version: '1.0.0',
      environment: 'JPD920',
    })
    const fakeFetch: typeof globalThis.fetch = async (input, init) => {
      let url: string
      if (typeof input === 'string') {
        url = input
      } else {
        url = input instanceof URL ? input.href : input.url
      }
      if (url.endsWith('/trust')) {
        return new Response('', { status: 404 })
      }
      if (url.endsWith('/ais/invoke')) {
        const rawBody = typeof init?.body === 'string' ? init.body : '{}'
        const body = JSON.parse(rawBody) as { name?: string }
        if (body.name === DEFAULT_STACK_CATALOG_CONFIG.userRolesOrchestration) {
          return Response.json({
            ServiceRequest1: {
              fs_DATABROWSE_V95921: {
                data: { gridData: { rowset: [{ F95921_FRROLE: 'PLANT_OP' }] } },
              },
            },
          })
        }
        if (body.name === DEFAULT_STACK_CATALOG_CONFIG.stackListOrchestration) {
          return Response.json({
            ServiceRequest1: {
              fs_DATABROWSE_F55STACKS: {
                data: {
                  gridData: {
                    rowset: [
                      {
                        F55STACKS_KY: 'stack-a',
                        F55STACKS_DL01: 'Stack A',
                        F55STACKS_OBNM: 'MO-A',
                        F55STACKS_CAT: 'Operations',
                        F55STACKS_MODE: 'QUERY',
                        F55STACKS_STAT: 'PUBLISHED',
                        F55STACKS_VER: '1.0.0',
                      },
                    ],
                  },
                },
              },
            },
          })
        }
        if (body.name === DEFAULT_STACK_CATALOG_CONFIG.stackSpecOrchestration) {
          return Response.json({ text: JSON.stringify(signedB) })
        }
      }
      return new Response('', { status: 404 })
    }

    const container = document.createElement('div')
    document.body.appendChild(container)
    const root = createRoot(container)
    root.render(
      <IgnitionStackHost
        playerProps={{
          mode: 'catalog',
          viewport: 'hmi',
          user: { userId: 'LINE_OP', environment: 'JPD920', role: 'PLANT_OP' },
          fetch: fakeFetch,
          verifyOptions: { publicKeys: { 'pd-key-2026': keys.publicKeyHex } },
        }}
      />,
    )
    root.flush()
    await new Promise((resolve) => setTimeout(resolve, 60))
    root.flush()

    expect(container.textContent).toContain('Catalog entry "stack-a"')
    expect(container.textContent).toContain('Stack "stack-b"')
    expect(container.textContent).toMatch(/refused/i)
    expect(container.textContent).not.toContain('Stack B')
    root.dispose()
    container.remove()
  })
})
