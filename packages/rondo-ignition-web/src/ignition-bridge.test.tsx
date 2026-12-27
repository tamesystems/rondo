// @vitest-environment happy-dom
import { tokens, typeScale, zIndex } from '@tamesystems/rondo-ui'
import { createRoot } from 'remix/component'
import { afterEach, beforeAll, describe, expect, it } from 'vite-plus/test'

import {
  generateEd25519SigningKeyPair,
  signStackSpecEd25519,
  type StackSpec,
} from '@tamesystems/rondo-stacks'

import {
  createIgnitionRuntimeEnv,
  createPerspectiveTagBridge,
  E1_STACK_PLAYER_META,
  E1StackPlayerPerspectiveMeta,
  IgnitionStackHost,
  loadIgnitionTrustConfig,
  registerE1StackPlayerComponent,
  type E1StackPlayerProps,
} from './index.ts'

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

function buildSampleMesSpec(): StackSpec {
  return {
    version: 1,
    meta: {
      id: 'ign-bridge-test',
      title: 'Line 1 Completion',
      targets: ['ignition'],
    },
    tags: {
      scaleWeight: {
        label: 'Net Scale Weight',
        defaultPath: '[default]Line1/Scale/NetWeight',
        mode: 'read',
        dataType: 'number',
      },
      completeAck: {
        label: 'Complete Ack',
        defaultPath: '[default]Line1/MES/CompleteAck',
        mode: 'write',
        dataType: 'boolean',
      },
    },
    orchestrations: {
      postComplete: {
        name: 'ORCH_P31114_WO_Complete',
        label: 'Complete WO',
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
            id: 'scale-facts',
            items: [
              { label: 'Weight', value: { $tag: 'scaleWeight' } },
              { label: 'Quality', value: { $tagQuality: 'scaleWeight' } },
            ],
          },
          {
            kind: 'form',
            id: 'entry-form',
            fields: [
              {
                id: 'f-notes',
                kind: 'text',
                label: 'Operator Note',
                stateKey: 'notes',
              },
            ],
            actions: [
              {
                id: 'btn-submit',
                label: 'Confirm Completion',
                variant: 'primary',
                actions: [
                  {
                    type: 'callOrchestration',
                    binding: 'postComplete',
                    inputs: {
                      weight: { $tag: 'scaleWeight' },
                      notes: { $state: 'notes' },
                    },
                    onSuccess: [{ type: 'writeTag', tag: 'completeAck', value: true }],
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

function bodyTextOf(body: BodyInit | null | undefined): string {
  return typeof body === 'string' ? body : '{}'
}

describe('Ignition Perspective Phase I-2: bridge, runtime env & inline 444 re-auth', () => {
  it('exposes Ignition Designer component metadata and Perspective tag bridge normalization', async () => {
    expect(E1_STACK_PLAYER_META.componentType).toBe('e1.stacks.player')
    expect(E1_STACK_PLAYER_META.supportedEvents).toContain('onMutationUnconfirmed')

    const writes: { tagKey: string; value: unknown }[] = []
    const bridge = createPerspectiveTagBridge((tagKey, value) => {
      writes.push({ tagKey, value })
      return { status: 'confirmed' }
    })
    let notifications = 0
    const unsub = bridge.subscribe(() => {
      notifications += 1
    })
    bridge.syncInputs({
      scaleWeight: { value: 1200, quality: 'Good_InitialData' },
    })
    expect(bridge.getSnapshot().scaleWeight?.quality).toBe('uncertain')
    expect(notifications).toBe(1)

    // Exact Good (192 / "Good") promotes to good and notifies
    bridge.syncInputs({
      scaleWeight: { value: 1200, quality: 'Good' },
    })
    expect(bridge.getSnapshot().scaleWeight?.quality).toBe('good')
    expect(notifications).toBe(2)

    // Duplicate snapshot does not re-notify
    bridge.syncInputs({
      scaleWeight: { value: 1200, quality: 192 },
    })
    expect(notifications).toBe(2)

    // Bad quality update notifies
    bridge.syncInputs({
      scaleWeight: { value: 1200, quality: 'Bad_Stale' },
    })
    expect(bridge.getSnapshot().scaleWeight?.quality).toBe('bad')
    expect(notifications).toBe(3)

    await bridge.writeTag('completeAck', true)
    expect(writes).toEqual([{ tagKey: 'completeAck', value: true }])
    unsub()
  })

  it('persists durable checkpoints via Gateway SQLite REST endpoints', async () => {
    const store = new Map<string, string>()
    const mockFetch: typeof fetch = async (input, init) => {
      const url = urlOf(input)
      const method = init?.method ?? 'GET'
      if (url.includes('/checkpoints/')) {
        if (method === 'PUT') {
          const parsed = JSON.parse(bodyTextOf(init?.body)) as { value?: string }
          store.set(url, parsed.value ?? '')
          return new Response(JSON.stringify({ ok: true }), { status: 200 })
        }
        if (method === 'GET') {
          const val = store.get(url)
          return val !== undefined
            ? new Response(JSON.stringify({ value: val }), { status: 200 })
            : new Response('', { status: 404 })
        }
        if (method === 'DELETE') {
          store.delete(url)
          return new Response('', { status: 204 })
        }
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 })
    }

    const env = createIgnitionRuntimeEnv({
      stationKey: 'line-01',
      csrfToken: 'tok-1',
      fetch: mockFetch,
    })
    const storage = env.storage()
    expect(storage).toBeDefined()
    await storage?.setItem('cp-1', '{"status":"in-flight"}')
    expect(await storage?.getItem('cp-1')).toBe('{"status":"in-flight"}')
    await storage?.removeItem('cp-1')
    expect(await storage?.getItem('cp-1')).toBeNull()
  })

  it('mounts IgnitionStackHost, syncs dark theme & tags, fires Perspective events, and preserves form state across 444 re-auth', async () => {
    const spec = buildSampleMesSpec()
    let return444 = true
    const writes: { tagKey: string; value: unknown }[] = []
    const events: { name: string; payload: Readonly<Record<string, unknown>> }[] = []

    const checkpointStore = new Map<string, { value: string; revision: string }>()
    const handleCheckpoint = (url: string, method: string, body?: BodyInit | null): Response => {
      const parsedUrl = new URL(url, 'http://localhost')
      const baseKey = parsedUrl.pathname
      if (method === 'GET' && parsedUrl.searchParams.has('prefix')) {
        const prefix = parsedUrl.searchParams.get('prefix') ?? ''
        const stationPrefix = `${baseKey}/`
        const entries = Array.from(checkpointStore.entries())
          .filter(([k]) => k.startsWith(stationPrefix))
          .map(([k, entry]) => ({
            key: decodeURIComponent(k.slice(stationPrefix.length)),
            value: entry.value,
            revision: entry.revision,
          }))
          .filter((entry) => entry.key.startsWith(prefix))
        return new Response(JSON.stringify({ entries, dispatches: [] }), { status: 200 })
      }
      if (method === 'PUT') {
        const parsed = JSON.parse(bodyTextOf(body)) as {
          value?: string
          nextRevision?: string
        }
        const value = parsed.value ?? ''
        const revision = parsed.nextRevision ?? ''
        checkpointStore.set(baseKey, { value, revision })
        return new Response(JSON.stringify({ ok: true, revision }), { status: 200 })
      }
      if (method === 'GET') {
        const entry = checkpointStore.get(baseKey)
        return entry !== undefined
          ? new Response(JSON.stringify({ value: entry.value, revision: entry.revision }), {
              status: 200,
            })
          : new Response('', { status: 404 })
      }
      if (method === 'DELETE') {
        checkpointStore.delete(baseKey)
        return new Response('', { status: 204 })
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 })
    }
    const handleLock = (url: string, init?: RequestInit): Response => {
      if ((init?.method ?? 'GET') === 'POST' && !url.endsWith('/renew')) {
        const parsed = JSON.parse(bodyTextOf(init?.body)) as { ownerId?: string }
        return new Response(
          JSON.stringify({
            acquired: true,
            ownerId: `sess-test::${parsed.ownerId ?? 'client'}`,
            fenceToken: `ft-test-${Math.random().toString(36).slice(2, 10)}`,
          }),
          { status: 200 },
        )
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 })
    }
    const mockFetch: typeof fetch = async (input, init) => {
      const url = urlOf(input)
      if (url.includes('/checkpoints/')) {
        return handleCheckpoint(url, init?.method ?? 'GET', init?.body)
      }
      if (url.includes('/locks/')) {
        return handleLock(url, init)
      }
      if (url.endsWith('/ais/reauth')) {
        return444 = false
        return new Response(JSON.stringify({ userId: 'OP01', environment: 'JPD920' }), {
          status: 200,
        })
      }
      if (url.endsWith('/fence')) {
        return new Response(
          JSON.stringify({
            stationKey: 'line-01',
            sessionId: 'sess-1',
            generation: 1,
            updatedAtMs: 1,
          }),
          { status: 200 },
        )
      }
      if (url.endsWith('/ais/invoke')) {
        if (return444) {
          return new Response(JSON.stringify({ errorCode: 'SESSION_EXPIRED' }), { status: 444 })
        }
        const parsed = JSON.parse(bodyTextOf(init?.body)) as { name?: string }
        return new Response(JSON.stringify({ jde__status: 'SUCCESS', name: parsed.name }), {
          status: 200,
        })
      }
      if (url.endsWith('/trust')) {
        return new Response('', { status: 404 })
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 })
    }

    const container = document.createElement('div')
    document.body.appendChild(container)
    const root = createRoot(container)
    let registeredAcquireFence: (() => Promise<number | undefined>) | undefined
    const baseProps: E1StackPlayerProps = {
      mode: 'baked',
      bakedSpec: spec,
      theme: 'dark-cool',
      stationKey: 'line-01',
      user: { userId: 'OP01', environment: 'JPD920' },
      tagInputs: {
        scaleWeight: { value: 1420.5, quality: 'Good' },
      },
      registerAcquireStationFence: (fn) => {
        registeredAcquireFence = fn
      },
      onWriteTag: (tagKey, value) => {
        writes.push({ tagKey, value })
        return { status: 'confirmed' }
      },
      fetch: mockFetch,
    }

    root.render(
      <IgnitionStackHost
        playerProps={baseProps}
        emitEvent={(name, payload) => events.push({ name, payload })}
      />,
    )
    root.flush()

    expect(container.querySelector('[data-e1-ignition-theme="dark"]')).not.toBeNull()
    expect(container.textContent).toContain('1420.5')

    // Operator enters a note before hitting Submit
    const noteInput = container.querySelector<HTMLInputElement>('input[type="text"]')
    expect(noteInput).not.toBeNull()
    if (noteInput) {
      noteInput.value = 'Shift 2 coil'
      noteInput.dispatchEvent(new Event('input', { bubbles: true }))
    }
    root.flush()

    // Click Submit while Gateway returns 444 → inline re-auth modal opens, note input preserved!
    const submitBtn = Array.from(container.querySelectorAll('button')).find((btn) =>
      btn.textContent?.includes('Confirm Completion'),
    )
    expect(submitBtn).toBeDefined()
    submitBtn?.click()
    await new Promise((resolve) => setTimeout(resolve, 25))
    root.flush()

    expect(container.textContent).toContain('JD Edwards session expired')
    expect(container.querySelector<HTMLInputElement>('input[type="text"]')?.value).toBe(
      'Shift 2 coil',
    )

    // Complete inline re-auth modal
    const passInput = container.querySelector<HTMLInputElement>('#e1-ign-reauth-pass')
    expect(passInput).not.toBeNull()
    if (passInput) {
      passInput.value = 'pw123'
      passInput.dispatchEvent(new Event('input', { bubbles: true }))
    }
    root.flush()
    const resumeBtn = Array.from(container.querySelectorAll('button')).find((btn) =>
      btn.textContent?.includes('Sign in & resume'),
    )
    resumeBtn?.click()
    await new Promise((resolve) => setTimeout(resolve, 25))
    root.flush()
    expect(container.textContent).not.toContain('JD Edwards session expired')
    // Round 15 P1-6: Inline reauth must rebind registerAcquireStationFence so Perspective tag writes
    // continue receiving a valid positive stationFenceGeneration!
    expect(registeredAcquireFence).toBeDefined()
    expect(await registeredAcquireFence?.()).toBeGreaterThan(0)

    // Now re-submit with valid session → succeeds, writes PLC ack tag, fires onMutationSuccess!
    const retryBtn = Array.from(container.querySelectorAll('button')).find((btn) =>
      btn.textContent?.includes('Confirm Completion'),
    )
    retryBtn?.click()
    await new Promise((resolve) => setTimeout(resolve, 25))
    root.flush()

    expect(writes).toEqual([{ tagKey: 'completeAck', value: true }])
    expect(events.some((ev) => ev.name === 'onMutationSuccess')).toBe(true)

    // Flip Perspective tag to Bad quality → inline tag fault banner appears
    root.render(
      <IgnitionStackHost
        playerProps={{
          ...baseProps,
          tagInputs: { scaleWeight: { value: 1420.5, quality: 'Bad_Stale' } },
        }}
        emitEvent={(name, payload) => events.push({ name, payload })}
      />,
    )
    root.flush()
    expect(container.textContent).toContain('PLC tag quality fault')

    root.dispose()
  })

  it('registers Perspective ComponentMeta and reduces PropertyTree props cleanly', () => {
    const registered: E1StackPlayerPerspectiveMeta[] = []
    const ok = registerE1StackPlayerComponent({
      ComponentRegistry: {
        register(meta) {
          registered.push(meta as E1StackPlayerPerspectiveMeta)
        },
      },
    })
    expect(ok).toBe(true)
    expect(registered).toHaveLength(1)
    const meta = registered[0]!
    expect(meta.getComponentType()).toBe('e1.stacks.player')
    expect(meta.getDefaultSize()).toEqual({ width: 1024, height: 720 })

    const rawProps: Record<string, unknown> = {
      mode: 'catalog',
      stackId: 'wo-complete',
      viewport: 'hmi',
      theme: 'dark',
      connectionProfile: 'plant-pd',
      stationKey: 'line-02',
      gatewayConnected: false,
      tagInputs: { scaleWeight: { value: 99, quality: 'Good' } },
    }
    const reduced = meta.getPropsReducer({
      read: (path) => (path ? rawProps[path] : rawProps),
      readString: (path, def = '') => {
        const val = rawProps[path]
        return typeof val === 'string' ? val : def
      },
    })
    expect(reduced.mode).toBe('catalog')
    expect(reduced.stackId).toBe('wo-complete')
    expect(reduced.connectionProfile).toBe('plant-pd')
    expect(reduced.gatewayConnected).toBe(false)
    expect(reduced.tagInputs?.scaleWeight).toEqual({ value: 99, quality: 'Good' })
  })

  it('dynamically loads role-scoped Mode A catalog stacks when catalogSpecs prop is omitted', async () => {
    const container = document.createElement('div')
    document.body.appendChild(container)
    const fakeFetch: typeof globalThis.fetch = async (input, init) => {
      let url: string
      if (typeof input === 'string') {
        url = input
      } else {
        url = input instanceof URL ? input.href : input.url
      }
      if (url.endsWith('/fence')) {
        return new Response(
          JSON.stringify({
            stationKey: 'line-01',
            sessionId: 'sess-1',
            generation: 1,
            updatedAtMs: 1,
          }),
          { status: 200 },
        )
      }
      if (url.endsWith('/ais/invoke')) {
        const rawBody = typeof init?.body === 'string' ? init.body : '{}'
        const body = JSON.parse(rawBody) as { name?: string }
        if (body.name === 'E1STACKS_ORCH_USERROLES') {
          return new Response(
            JSON.stringify({
              ServiceRequest1: {
                fs_DATABROWSE_V95921: {
                  data: { gridData: { rowset: [{ F95921_FRROLE: 'PLANT_OP' }] } },
                },
              },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          )
        }
        if (body.name === 'E1STACKS_ORCH_STACKLIST') {
          return new Response(
            JSON.stringify({
              ServiceRequest1: {
                fs_DATABROWSE_F55STACKS: {
                  data: {
                    gridData: {
                      rowset: [
                        {
                          F55STACKS_KY: 'wo-complete-live',
                          F55STACKS_DL01: 'Live Plant Completion',
                          F55STACKS_OBNM: 'wo-complete-live_v1.0.0',
                          F55STACKS_CAT: 'Manufacturing',
                          F55STACKS_MODE: 'MUTATION',
                          F55STACKS_STAT: 'PUBLISHED',
                          F55STACKS_VER: '1.0.0',
                        },
                      ],
                    },
                  },
                },
              },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          )
        }
        if (body.name === 'E1STACKS_ORCH_GETSPEC') {
          const base = buildSampleMesSpec()
          return new Response(
            JSON.stringify({
              text: JSON.stringify({
                ...base,
                meta: { ...base.meta, id: 'wo-complete-live', title: 'Live Plant Completion' },
              }),
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          )
        }
      }
      return new Response(JSON.stringify({ value: null }), { status: 404 })
    }

    const root = createRoot(container)
    root.render(
      <IgnitionStackHost
        playerProps={{
          mode: 'catalog',
          viewport: 'hmi',
          user: { userId: 'LINE_OP', environment: 'JDV920', role: 'PLANT_OP' },
          tagInputs: { scaleWeight: { value: 980, quality: 'Good' } },
          fetch: fakeFetch,
          csrfToken: 'csrf-1',
        }}
      />,
    )
    root.flush()
    await new Promise((r) => setTimeout(r, 40))
    root.flush()
    expect(container.textContent).toContain('Live Plant Completion')
    expect(container.textContent).toContain('980')
    expect(container.querySelector('[data-e1-ignition-density="hmi"]')).not.toBeNull()
    const tagStrip = container.querySelector('[data-hmi-tag-strip="true"]')
    expect(tagStrip).not.toBeNull()
    expect(tagStrip?.textContent).toContain('980')
    expect(tagStrip?.textContent).toContain('GOOD')
    expect(typeScale).toEqual({
      xxs: tokens['font.size.body.2xs'],
      xs: tokens['font.size.body.xs'],
      sm: tokens['font.size.body.sm'],
      md: tokens['font.size.body.md'],
      lg: tokens['font.size.body.lg'],
      xl: tokens['font.size.heading.xs'],
      xxl: tokens['font.size.heading.sm'],
    })
    expect(zIndex.modal).toBe(Number(tokens['zIndex.dialog']))
    expect(zIndex.modal).toBeGreaterThan(zIndex.drawer)
    root.dispose()
    container.remove()
  })

  it('loads Gateway-side trust pins and rejects malformed Gateway trust configuration', async () => {
    const publicKeyHex = 'c'.repeat(64)
    const manifest = {
      version: 1,
      publicKeys: { 'pd-key-2026': publicKeyHex },
      allowedEnvironments: ['JPD920'],
    }
    const absent = await loadIgnitionTrustConfig({
      basePath: '/data/e1-stacks',
      fetch: async () => new Response('', { status: 404 }),
    })
    expect(absent.status).toBe('absent')

    const ok = await loadIgnitionTrustConfig({
      basePath: '/data/e1-stacks',
      fetch: async () => new Response(JSON.stringify(manifest), { status: 200 }),
    })
    expect(ok.status).toBe('ok')
    if (ok.status === 'ok') {
      expect(ok.verifyOptions.publicKeys).toEqual({ 'pd-key-2026': publicKeyHex })
      expect(ok.verifyOptions.allowedEnvironments).toEqual(['JPD920'])
    }

    const malformed = await loadIgnitionTrustConfig({
      basePath: '/data/e1-stacks',
      fetch: async () =>
        new Response(
          JSON.stringify({
            version: 1,
            publicKeys: { 'pd-key-2026': 'too-short' },
            allowedEnvironments: ['JPD920'],
          }),
          { status: 200 },
        ),
    })
    expect(malformed.status).toBe('invalid')
    if (malformed.status === 'invalid') {
      expect(malformed.error).toMatch(/64-character hex Ed25519 public key/i)
    }
  })

  it('uses Gateway trust pins ahead of page-provided verifyOptions for signed catalog Stacks', async () => {
    const keys = generateEd25519SigningKeyPair()
    const otherKeys = generateEd25519SigningKeyPair()
    const baseSpec = buildSampleMesSpec()
    const liveSpec: StackSpec = {
      ...baseSpec,
      meta: { ...baseSpec.meta, id: 'wo-complete-live', title: 'Live Plant Completion' },
    }
    const envelope = signStackSpecEd25519(liveSpec, {
      privateKeyHex: keys.privateKeyHex,
      keyId: 'pd-key-2026',
      version: '1.0.0',
      environment: 'JPD920',
    })
    const fakeFetch: typeof globalThis.fetch = async (input, init) => {
      const url = urlOf(input)
      if (url.endsWith('/trust')) {
        return new Response(
          JSON.stringify({
            version: 1,
            publicKeys: { 'pd-key-2026': keys.publicKeyHex },
            allowedEnvironments: ['JPD920'],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )
      }
      if (url.endsWith('/fence')) {
        return new Response(
          JSON.stringify({
            stationKey: 'line-01',
            sessionId: 'sess-1',
            generation: 1,
            updatedAtMs: 1,
          }),
          { status: 200 },
        )
      }
      if (url.endsWith('/ais/invoke')) {
        const rawBody = typeof init?.body === 'string' ? init.body : '{}'
        const body = JSON.parse(rawBody) as { name?: string }
        if (body.name === 'E1STACKS_ORCH_USERROLES') {
          return new Response(
            JSON.stringify({
              ServiceRequest1: {
                fs_DATABROWSE_V95921: {
                  data: { gridData: { rowset: [{ F95921_FRROLE: 'PLANT_OP' }] } },
                },
              },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          )
        }
        if (body.name === 'E1STACKS_ORCH_STACKLIST') {
          return new Response(
            JSON.stringify({
              ServiceRequest1: {
                fs_DATABROWSE_F55STACKS: {
                  data: {
                    gridData: {
                      rowset: [
                        {
                          F55STACKS_KY: 'wo-complete-live',
                          F55STACKS_DL01: 'Live Plant Completion',
                          F55STACKS_OBNM: 'wo-complete-live_v1.0.0',
                          F55STACKS_CAT: 'Manufacturing',
                          F55STACKS_MODE: 'MUTATION',
                          F55STACKS_STAT: 'PUBLISHED',
                          F55STACKS_VER: '1.0.0',
                        },
                      ],
                    },
                  },
                },
              },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          )
        }
        if (body.name === 'E1STACKS_ORCH_GETSPEC') {
          return new Response(JSON.stringify({ text: JSON.stringify(envelope) }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          })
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
          verifyOptions: { publicKeys: { 'pd-key-2026': otherKeys.publicKeyHex } },
        }}
      />,
    )
    root.flush()
    await new Promise((r) => setTimeout(r, 60))
    root.flush()
    expect(container.textContent).not.toContain('Ignition trust configuration is invalid')
    expect(container.textContent).toContain('Live Plant Completion')
    root.dispose()
    container.remove()
  })

  it('propagates Gateway checkpoint GET/PUT/DELETE errors while returning null only on 404', async () => {
    const respondForCheckpoint = (url: string, method: string): Response => {
      if (method === 'PUT') {
        return new Response('disk error', { status: 500 })
      }
      if (method === 'DELETE') {
        return new Response('service unavailable', { status: 503 })
      }
      if (url.includes('server-err')) {
        return new Response('sqlite busy', { status: 500 })
      }
      if (url.includes('net-err')) {
        throw new Error('Gateway socket closed')
      }
      return new Response('', { status: 404 })
    }
    const failingCheckpointEnv = createIgnitionRuntimeEnv({
      stationKey: 'line-fail',
      fetch: async (input, init) => respondForCheckpoint(urlOf(input), init?.method ?? 'GET'),
    })
    expect(await failingCheckpointEnv.storage()?.getItem('missing')).toBeNull()
    await expect(failingCheckpointEnv.storage()?.getItem('server-err')).rejects.toThrow(/HTTP 500/)
    await expect(failingCheckpointEnv.storage()?.getItem('net-err')).rejects.toThrow(
      /Gateway socket closed/,
    )
    await expect(failingCheckpointEnv.storage()?.setItem('k1', 'v1')).rejects.toThrow(/HTTP 500/)
    await expect(failingCheckpointEnv.storage()?.removeItem('k1')).rejects.toThrow(/HTTP 503/)
  })

  it('fails closed on blocking 409/network/local re-entry locks and aborts on lease renewal loss', async () => {
    // Non-OK HTTP statuses (401, 409, 423, 500, 503):
    // - ifAvailable: true probes receive null (fail-closed busy/held)
    // - ifAvailable: false blocking locks THROW and NEVER invoke callback(null)
    for (const status of [401, 409, 423, 500, 503]) {
      const env = createIgnitionRuntimeEnv({
        stationKey: 'line-lock',
        fetch: async () => new Response('denied', { status }),
      })
      const granted = await env
        .locks()
        ?.request('bulk-1', { ifAvailable: true }, (lock) => lock !== null)
      expect(granted).toBe(false)

      let blockingCbCalls = 0
      await expect(
        env.locks()?.request('bulk-1', { ifAvailable: false }, () => {
          blockingCbCalls += 1
          return true
        }),
      ).rejects.toThrow(new RegExp(`HTTP ${status}`))
      expect(blockingCbCalls).toBe(0)
    }

    const networkErrorEnv = createIgnitionRuntimeEnv({
      stationKey: 'line-net',
      fetch: async () => {
        throw new Error('Gateway unreachable')
      },
    })
    let netCbCalls = 0
    await expect(
      networkErrorEnv.locks()?.request('bulk-1', { ifAvailable: false }, () => {
        netCbCalls += 1
        return true
      }),
    ).rejects.toThrow(/Gateway unreachable/)
    expect(netCbCalls).toBe(0)

    // Explicit dev-only opt-in allows local fallback on network error.
    const devFallbackEnv = createIgnitionRuntimeEnv({
      stationKey: 'line-dev',
      allowInsecureLocalLockFallback: true,
      fetch: async () => {
        throw new Error('Gateway unreachable')
      },
    })
    expect(
      await devFallbackEnv
        .locks()
        ?.request('bulk-1', { ifAvailable: true }, (lock) => lock !== null),
    ).toBe(true)

    // Overlapping acquisitions contend directly on the Gateway with distinct client nonces (no localLocks special case):
    // - ifAvailable: true probe receives null on 409
    // - ifAvailable: false blocking acquisition THROWS and NEVER invokes callback(null)
    // - Distinct createIgnitionRuntimeEnv instances mint unique UUID-based ownerIds (never frame-2 collisions)
    const envA = createIgnitionRuntimeEnv({
      stationKey: 'line-id',
      fetch: async () => new Response('', { status: 404 }),
    })
    const envB = createIgnitionRuntimeEnv({
      stationKey: 'line-id',
      fetch: async () => new Response('', { status: 404 }),
    })
    expect(envA.ownerId).not.toBe(envB.ownerId)
    expect(envA.ownerId).not.toMatch(/^frame-\d+$/)

    const seenOwners: string[] = []
    const heldByName = new Map<string, { ownerId: string; fenceToken: string }>()
    let fenceSeq = 0
    let releaseFirst!: () => void
    const firstHold = new Promise<void>((res) => {
      releaseFirst = res
    })
    const handleOverlapAcquire = (
      lockKey: string,
      bodyRaw: BodyInit | null | undefined,
    ): Response => {
      const body = JSON.parse(bodyTextOf(bodyRaw)) as { ownerId?: string }
      if (body.ownerId) {
        seenOwners.push(body.ownerId)
      }
      if (heldByName.has(lockKey)) {
        return new Response(JSON.stringify({ error: 'LOCKED' }), { status: 409 })
      }
      fenceSeq += 1
      const lease = {
        ownerId: `sess-1::${body.ownerId ?? 'anon'}`,
        fenceToken: `ft-overlap-${fenceSeq}`,
      }
      heldByName.set(lockKey, lease)
      return new Response(JSON.stringify({ acquired: true, ...lease }), { status: 200 })
    }
    const handleOverlapRelease = (lockKey: string, url: string): Response => {
      const parsedUrl = new URL(url, 'http://localhost')
      const ownerParam = parsedUrl.searchParams.get('ownerId')
      const fenceParam = parsedUrl.searchParams.get('fenceToken')
      const current = heldByName.get(lockKey)
      if (current && current.ownerId === ownerParam && current.fenceToken === fenceParam) {
        heldByName.delete(lockKey)
      }
      return new Response(JSON.stringify({ released: true }), { status: 200 })
    }
    const overlapEnv = createIgnitionRuntimeEnv({
      stationKey: 'line-overlap',
      fetch: async (input, init) => {
        const url = urlOf(input)
        const method = init?.method ?? 'GET'
        const lockKey = /\/locks\/[^/]+\/([^/?]+)/.exec(url)?.[1] ?? 'default'
        if (method === 'POST' && !url.endsWith('/renew')) {
          return handleOverlapAcquire(lockKey, init?.body)
        }
        if (method === 'DELETE') {
          return handleOverlapRelease(lockKey, url)
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 })
      },
    })
    const firstLockPromise = overlapEnv
      .locks()
      ?.request('station-write', { ifAvailable: false }, async (lock) => {
        expect(lock).not.toBeNull()
        const probeGranted = await overlapEnv
          .locks()
          ?.request('station-write', { ifAvailable: true }, (inner) => inner !== null)
        expect(probeGranted).toBe(false)

        let innerCbCalls = 0
        await expect(
          overlapEnv.locks()?.request('station-write', { ifAvailable: false }, () => {
            innerCbCalls += 1
            return true
          }),
        ).rejects.toThrow(/HTTP 409/)
        expect(innerCbCalls).toBe(0)

        await firstHold
        return true
      })
    releaseFirst()
    expect(await firstLockPromise).toBe(true)
    // Wait a tick for async DELETE release to complete on mock Gateway.
    await new Promise((resolve) => setTimeout(resolve, 10))
    await overlapEnv.locks()?.request('station-write', { ifAvailable: true }, (lock) => {
      expect(lock).not.toBeNull()
    })
    expect(seenOwners.length).toBeGreaterThanOrEqual(3)
    expect(new Set(seenOwners).size).toBe(seenOwners.length)

    // Lease-renewal HTTP 409/500 failure aborts the lock signal, propagates through
    // JournalDispatchOwnership.hold, and blocks fenced checkpoint writes.
    const lostEvents: string[] = []
    const checkpointHeaders: Headers[] = []
    const renewFailEnv = createIgnitionRuntimeEnv({
      stationKey: 'line-lease-lost',
      lockRenewIntervalMs: 10,
      onLeaseLost: (lockName, reason) => {
        lostEvents.push(`${lockName}:${reason.message}`)
      },
      fetch: async (input, init) => {
        const url = urlOf(input)
        if (url.endsWith('/renew') && init?.method === 'POST') {
          return new Response('lease expired', { status: 409 })
        }
        if (url.includes('/checkpoints/') && init?.method === 'PUT') {
          checkpointHeaders.push(new Headers(init.headers))
          return new Response(JSON.stringify({ ok: true }), { status: 200 })
        }
        if (url.includes('/locks/') && init?.method === 'POST') {
          return new Response(
            JSON.stringify({ acquired: true, ownerId: 'sess-1::n1', fenceToken: 'ft-renew-1' }),
            { status: 200 },
          )
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 })
      },
    })
    let observedSignal: { readonly aborted: boolean } | undefined
    await renewFailEnv.journalStore?.ownership.hold('scope:att-1', async (signal, fence) => {
      observedSignal = signal
      expect(signal?.aborted).toBe(false)
      expect(fence?.fenceToken).toBe('ft-renew-1')
      await renewFailEnv.storage()?.setItem('fenced-key', '{"v":1}', { fence })
      expect(checkpointHeaders[0]?.get('X-E1-Lock-Fence')).toBe('ft-renew-1')
      await new Promise((resolve) => setTimeout(resolve, 35))
      expect(signal?.aborted).toBe(true)
      await expect(
        renewFailEnv.storage()?.setItem('fenced-key', '{"v":2}', { fence }),
      ).rejects.toThrow(/lease.*lost/i)
    })
    expect(observedSignal?.aborted).toBe(true)
    expect(lostEvents).toHaveLength(1)
    expect(lostEvents[0]).toContain('scope:att-1')
    expect(lostEvents[0]).toContain('HTTP 409')
  })

  it('wires Gateway JournalStore and periodically renews long-running lock leases with fencing token until release', async () => {
    const renewCalls: string[] = []
    const releasedUrls: string[] = []
    const env = createIgnitionRuntimeEnv({
      stationKey: 'line-renew',
      csrfToken: 'csrf-renew',
      lockRenewIntervalMs: 15,
      fetch: async (input, init) => {
        const url = urlOf(input)
        if (url.endsWith('/renew') && init?.method === 'POST') {
          renewCalls.push(bodyTextOf(init.body))
          return new Response(JSON.stringify({ renewed: true }), { status: 200 })
        }
        if (url.includes('/locks/') && init?.method === 'POST') {
          return new Response(
            JSON.stringify({
              acquired: true,
              ownerId: 'sess-renew::n1',
              fenceToken: 'ft-long-bulk-1',
            }),
            { status: 200 },
          )
        }
        if (url.includes('/locks/') && init?.method === 'DELETE') {
          releasedUrls.push(url)
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 })
      },
    })

    expect(env.journalStore).toBeDefined()
    expect(env.journalStore?.durability).toBe('strict')
    expect(env.mutationDurability).toBeUndefined()
    await env.locks()?.request('long-bulk', { ifAvailable: true }, async (lock) => {
      expect(lock).not.toBeNull()
      await new Promise((resolve) => setTimeout(resolve, 45))
    })

    expect(renewCalls.length).toBeGreaterThanOrEqual(1)
    expect(renewCalls[0]).toContain('"fenceToken":"ft-long-bulk-1"')
    expect(releasedUrls).toHaveLength(1)
    expect(releasedUrls[0]).toContain('ownerId=')
    expect(releasedUrls[0]).toContain('fenceToken=ft-long-bulk-1')
  })
})
