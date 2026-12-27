// @vitest-environment happy-dom
import { createRoot } from 'remix/component'
import { afterEach, beforeAll, describe, expect, it } from 'vite-plus/test'

import type { StackSpec } from '@tamesystems/rondo-stacks'

import { IgnitionStackHost, type E1StackPlayerProps } from './index.ts'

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

function buildSpec(id: string, title: string): StackSpec {
  return {
    version: 1,
    meta: { id, title, targets: ['ignition'] },
    orchestrations: {
      postComplete: {
        name: 'ORCH_POST_COMPLETE',
        label: 'Post Complete',
        mode: 'mutation',
        inputFormat: 'inputs',
      },
    },
    initialState: { notes: '' },
    initialCard: 'main',
    cards: [
      {
        id: 'main',
        title: 'Main',
        blocks: [
          {
            kind: 'facts',
            id: 'facts',
            items: [{ label: 'Note', value: { $state: 'notes' } }],
          },
          {
            kind: 'actions',
            id: 'actions',
            buttons: [
              {
                id: 'post',
                label: 'Post Completion',
                variant: 'primary',
                actions: [
                  {
                    type: 'callOrchestration',
                    binding: 'postComplete',
                    inputs: { Note: { $state: 'notes' } },
                  },
                ],
              },
            ],
          },
        ],
      },
    ],
  }
}

function urlOf(input: RequestInfo | URL): string {
  if (typeof input === 'string') {
    return input
  }
  return input instanceof URL ? input.toString() : input.url
}

async function flush(turns = 8): Promise<void> {
  for (let i = 0; i < turns; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0))
  }
}

function mount(props: E1StackPlayerProps): {
  readonly container: HTMLDivElement
  readonly root: ReturnType<typeof createRoot>
} {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  root.render(<IgnitionStackHost playerProps={props} />)
  root.flush()
  return { container, root }
}

function findButton(container: HTMLElement, text: string): HTMLButtonElement {
  const found = Array.from(container.querySelectorAll('button')).find((button) =>
    button.textContent?.includes(text),
  )
  if (found === undefined) {
    throw new Error(`Button "${text}" not found`)
  }
  return found
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

type CheckpointMap = Map<string, { value: string; revision: string }>

function listCheckpoints(checkpoints: CheckpointMap, prefix: string): Response {
  const entries = [...checkpoints.entries()]
    .filter(([key]) => key.startsWith(prefix))
    .map(([key, entry]) => ({ key, value: entry.value, revision: entry.revision }))
  return jsonResponse({ entries, dispatches: [] })
}

function writeCheckpoint(
  checkpoints: CheckpointMap,
  url: URL,
  init: RequestInit | undefined,
): Response {
  const raw = typeof init?.body === 'string' ? init.body : '{}'
  const parsed = JSON.parse(raw) as { value?: string; nextRevision?: string }
  const entry = { value: parsed.value ?? '', revision: parsed.nextRevision ?? 'rev-1' }
  checkpoints.set(url.pathname, entry)
  return jsonResponse({ ok: true, revision: entry.revision })
}

function handleCheckpoint(
  checkpoints: CheckpointMap,
  url: URL,
  init: RequestInit | undefined,
): Response {
  const method = init?.method ?? 'GET'
  if (method === 'PUT') {
    return writeCheckpoint(checkpoints, url, init)
  }
  if (method === 'DELETE') {
    checkpoints.delete(url.pathname)
    return new Response('', { status: 204 })
  }
  if (method === 'GET' && url.searchParams.has('prefix')) {
    return listCheckpoints(checkpoints, url.searchParams.get('prefix') ?? '')
  }
  if (method === 'GET') {
    const entry = checkpoints.get(url.pathname)
    return entry === undefined ? new Response('', { status: 404 }) : jsonResponse(entry)
  }
  return jsonResponse({ ok: true })
}

function createHostFetch(
  checkpoints: Map<string, { value: string; revision: string }>,
): typeof fetch {
  return async (input, init) => {
    const url = urlOf(input)
    if (url.endsWith('/trust')) {
      return new Response('', { status: 404 })
    }
    if (url.includes('/checkpoints/')) {
      return handleCheckpoint(checkpoints, new URL(url, 'http://localhost'), init)
    }
    if (url.includes('/locks/')) {
      return jsonResponse({
        ok: true,
        acquired: true,
        ownerId: 'sess::op',
        fenceToken: 'ft-witness',
      })
    }
    if (url.includes('/stations/') && url.endsWith('/fence')) {
      return jsonResponse({
        stationKey: 'line-01',
        sessionId: 'sess-1',
        generation: 1,
        updatedAtMs: 1,
      })
    }
    if (url.endsWith('/ais/reauth')) {
      return jsonResponse({ userId: 'OP01', environment: 'JPD920' })
    }
    if (url.endsWith('/ais/invoke')) {
      return jsonResponse({ errorCode: 'SESSION_EXPIRED' }, 444)
    }
    return jsonResponse({ ok: true })
  }
}

describe('R8 Ignition Player screens witness', () => {
  it('renders the catalog selector, host stage, host content and inline reauth modal', async () => {
    const specA = buildSpec('ign-a', 'Line A Completion')
    const specB = buildSpec('ign-b', 'Line B Completion')
    const mockFetch = createHostFetch(new Map())
    const { container, root } = mount({
      mode: 'catalog',
      catalogSpecs: [specA, specB],
      user: { userId: 'OP01', environment: 'JPD920' },
      stationKey: 'line-01',
      fetch: mockFetch,
    })
    await flush()
    expect(container.textContent).toContain('Active Stack')
    expect(container.textContent).toContain('Line A Completion')

    const postButton = findButton(container, 'Post Completion')
    postButton.click()
    await flush()
    expect(container.textContent).toContain('JD Edwards session expired')
    const password = container.querySelector<HTMLInputElement>('#e1-ign-reauth-pass')
    expect(password).not.toBeNull()
    if (password !== null) {
      password.value = 'pw123'
      password.dispatchEvent(new Event('input', { bubbles: true }))
    }
    root.flush()
    findButton(container, 'Cancel').click()
    root.flush()
    expect(container.textContent).not.toContain('JD Edwards session expired')
    root.dispose()
  })

  it('negative control: an invalid Gateway trust configuration refuses catalog rendering', async () => {
    const spec = buildSpec('ign-a', 'Line A Completion')
    const mockFetch: typeof fetch = async (input) => {
      const url = urlOf(input)
      if (url.endsWith('/trust')) {
        return new Response(
          JSON.stringify({
            version: 1,
            publicKeys: { 'pd-key': 'too-short' },
            allowedEnvironments: ['JPD920'],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )
      }
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    }
    const { container, root } = mount({
      mode: 'catalog',
      catalogSpecs: [spec],
      user: { userId: 'OP01', environment: 'JPD920' },
      stationKey: 'line-01',
      fetch: mockFetch,
    })
    await flush()
    expect(container.textContent).toContain('Ignition trust configuration is invalid')
    expect(container.textContent).toContain('64-character hex Ed25519 public key')
    expect(container.textContent).not.toContain('Post Completion')
    root.dispose()
  })
})
