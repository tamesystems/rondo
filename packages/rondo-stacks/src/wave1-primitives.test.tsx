// @vitest-environment happy-dom

import { createRoot } from 'remix/component'
import { describe, expect, it } from 'vite-plus/test'

import {
  MEDIA_OBJECT_DOWNLOAD_SERVICE,
  MEDIA_OBJECT_LIST_SERVICE,
  MEDIA_OBJECT_TEXT_SERVICE,
  connectHost,
  parseCafeOneMessagePayload,
  type EnterpriseOne,
  type EnterpriseOneHost,
} from '@tamesystems/rondo-host'

import {
  lintStackSpec,
  parseStackSpec,
  StackRenderer,
  StackSession,
  type StackSpec,
} from './index.ts'
import { createMemoryStackRuntimeEnv } from './testing.ts'

// happy-dom can't parse `@layer` rules Remix inserts for `css()`; styles aren't under test here.
// oxlint-disable-next-line typescript/unbound-method -- re-bound below with .call(this)
const insertRule = CSSStyleSheet.prototype.insertRule
CSSStyleSheet.prototype.insertRule = function (this: CSSStyleSheet, rule: string, index?: number) {
  try {
    return insertRule.call(this, rule, index)
  } catch {
    return 0
  }
}

async function flushUi(ms = 25): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms))
}

describe('Phase 20 Wave 1 — Reactive resources, live CafeOne signals, and inline DocumentViewer', () => {
  it('enforces same-origin filtering and parses live CafeOne postMessage interconnects in rondo-host', () => {
    expect(parseCafeOneMessagePayload({ cafeOneParams: { CO: '00020', DOCO: 240118 } })).toEqual({
      CO: '00020',
      DOCO: '240118',
    })
    expect(parseCafeOneMessagePayload({ type: 'e1:cafeone', params: { AN8: '004242' } })).toEqual({
      AN8: '004242',
    })
    expect(parseCafeOneMessagePayload({ unrelated: true })).toBeUndefined()

    let registeredHandler: ((event: MessageEvent) => void) | undefined
    const host: EnterpriseOneHost = {
      AISProxy: { callOrchestration: () => {} },
      getUserId: () => 'JDE',
    }
    const e1 = connectHost(host, {
      pageWindow: {
        location: { origin: 'https://jas.example.com' },
        addEventListener: (_type, listener) => {
          registeredHandler = listener
        },
        removeEventListener: () => {
          registeredHandler = undefined
        },
      },
    })

    const received: Readonly<Record<string, string>>[] = []
    const unsub = e1.subscribeCafeOneInterconnect!((params) => received.push(params))
    expect(registeredHandler).toBeDefined()

    // Cross-origin payload must be ignored
    registeredHandler!({
      origin: 'https://evil.example.net',
      data: { cafeOneParams: { CO: '99999' } },
    } as MessageEvent)
    expect(received).toHaveLength(0)

    // Same-origin payload updates live listeners
    registeredHandler!({
      origin: 'https://jas.example.com',
      data: { formInterconnect: { CO: '00030' } },
    } as MessageEvent)
    expect(received).toEqual([{ CO: '00030' }])

    unsub()
    expect(registeredHandler).toBeUndefined()
  })

  it('auto-fetches reactive resources, discards stale replies, and reacts to live CafeOne parent-row signals', async () => {
    const spec: StackSpec = {
      version: 1,
      meta: { id: 'wave1-reactive', title: 'Reactive CafeOne Stack' },
      orchestrations: {
        loadOrders: {
          name: 'ORCH_ORDERS',
          label: 'Load Orders',
          mode: 'query',
          inputFormat: 'inputs',
          resultPath: 'rows',
        },
        releaseOrder: {
          name: 'ORCH_RELEASE',
          label: 'Release Order',
          mode: 'mutation',
          inputFormat: 'inputs',
          confirmMessage: 'Release?',
        },
      },
      resources: {
        orders: {
          binding: 'loadOrders',
          params: { Company: { $state: 'companyCode' } },
          enabled: { op: 'nonEmpty', value: { $state: 'companyCode' } },
        },
      },
      signals: {
        cafeOneCompany: {
          label: 'Parent Company',
          source: 'cafeone',
          key: 'CO',
          targetStateKey: 'companyCode',
        },
      },
      initialState: { companyCode: '00001', orders: [] },
      initialCard: 'home',
      cards: [
        {
          id: 'home',
          title: 'Home',
          blocks: [
            {
              kind: 'table',
              id: 't1',
              title: 'Orders',
              rowsPath: 'orders',
              columns: [{ key: 'DOCO', label: 'Order' }],
            },
          ],
        },
      ],
    }

    expect(parseStackSpec(spec).ok).toBe(true)
    expect(lintStackSpec(spec)).toEqual([])

    // Linter forbids mutation orchestration inside reactive resource
    const badSpec: StackSpec = {
      ...spec,
      resources: { bad: { binding: 'releaseOrder' } },
    }
    expect(lintStackSpec(badSpec).some((f) => f.code === 'RESOURCE_MUTATION_FORBIDDEN')).toBe(true)

    let cafeOneListener: ((params: Readonly<Record<string, string>>) => void) | undefined
    const seenCompanies: string[] = []
    let resolveSlow00001: ((val: unknown) => void) | undefined

    const e1: EnterpriseOne = {
      user: { userId: 'BA_USER', environment: 'JDV920' },
      subscribeCafeOneInterconnect: (listener) => {
        cafeOneListener = listener
        return () => {
          cafeOneListener = undefined
        }
      },
      client: {
        async invoke(orch, payload) {
          if (orch === 'ORCH_ORDERS') {
            const inputs = (payload as { inputs: { name: string; value: string }[] }).inputs
            const co = inputs.find((i) => i.name === 'Company')?.value ?? ''
            seenCompanies.push(co)
            if (co === '00001') {
              return new Promise((resolve) => {
                resolveSlow00001 = resolve
              })
            }
            return { rows: [{ DOCO: `SO-${co}` }] }
          }
          return { jde__status: 'SUCCESS' }
        },
      },
    }

    const session = new StackSession(
      () => {},
      createMemoryStackRuntimeEnv(undefined, { effectMode: 'live' }),
    )
    session.sync(spec, e1)
    session.startCurrentCard()
    expect(seenCompanies).toEqual(['00001'])

    // Live CafeOne parent row click arrives while 00001 is still in flight
    cafeOneListener!({ CO: '00020' })
    await flushUi()
    expect(session.snapshot.state['companyCode']).toBe('00020')
    expect(session.snapshot.state['orders']).toEqual([{ DOCO: 'SO-00020' }])

    // Late stale reply for 00001 must NOT overwrite 00020
    resolveSlow00001!({ rows: [{ DOCO: 'SO-00001-STALE' }] })
    await flushUi()
    expect(session.snapshot.state['orders']).toEqual([{ DOCO: 'SO-00020' }])

    // Setting same companyCode again does not re-fetch (signature dedupe)
    session.setState('companyCode', '00020')
    await flushUi()
    expect(seenCompanies).toEqual(['00001', '00020'])

    session.dispose()
    expect(cafeOneListener).toBeUndefined()
  })

  it('auto-loads F00165 attachments and renders the inline PDF DocumentViewer with zoom, rotate, and close controls', async () => {
    const spec: StackSpec = {
      version: 1,
      meta: { id: 'wave1-doc-viewer', title: 'AP Invoice Viewer' },
      orchestrations: {
        loadNotes: {
          name: 'ORCH_GET_NOTES',
          label: 'Load Notes',
          mode: 'query',
          inputFormat: 'inputs',
        },
      },
      initialState: { docNo: '550112' },
      initialCard: 'review',
      cards: [
        {
          id: 'review',
          title: 'Review',
          blocks: [
            {
              kind: 'attachments',
              id: 'inv-mo',
              title: 'Invoice Attachments',
              binding: 'loadNotes',
              inputs: { DocNo: { $state: 'docNo' } },
              mediaObject: {
                structure: 'GT0411',
                keyInputs: [{ $state: 'docNo' }],
              },
              preview: 'split',
              autoLoad: true,
            },
          ],
        },
      ],
    }

    const e1: EnterpriseOne = {
      user: { userId: 'AP_CLERK', environment: 'JDV920' },
      client: {
        async invoke() {
          return {}
        },
        async callAISService(service) {
          if (service === MEDIA_OBJECT_TEXT_SERVICE) {
            return { text: 'Verified supplier invoice variance.' }
          }
          if (service === MEDIA_OBJECT_LIST_SERVICE) {
            return {
              mediaObjects: [{ sequence: 1, itemName: 'Invoice_550112.pdf', moType: 'FILE' }],
            }
          }
          if (service === MEDIA_OBJECT_DOWNLOAD_SERVICE) {
            return new TextEncoder().encode(
              '%PDF-1.4\n1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n2 0 obj << /Type /Pages /Kids [] /Count 0 >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF\n',
            )
          }
          return {}
        },
      },
    }

    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    root.render(<StackRenderer effectMode="live" spec={spec} enterpriseOne={e1} />)
    await flushUi(40)

    // Auto-loaded without clicking "Load attachments"
    expect(container.textContent).toContain('Verified supplier invoice variance.')
    expect(container.textContent).toContain('Invoice_550112.pdf')

    // Click "Preview" to render inline PDF viewer directly attached to the file row
    const previewBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Preview'),
    )
    expect(previewBtn).toBeDefined()
    previewBtn!.click()
    await flushUi(40)

    const pdfFrame = container.querySelector('iframe[aria-label*="Invoice_550112.pdf"]')
    expect(pdfFrame).not.toBeNull()
    expect(pdfFrame?.getAttribute('src')).toMatch(/^(blob:|data:application\/pdf;base64,)/)

    // Click "Expand" to open full Document Viewer modal with Zoom + Rotate controls
    const expandBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Expand',
    )
    expandBtn!.click()
    await flushUi(20)
    const zoomInBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === '+',
    )
    zoomInBtn!.click()
    await flushUi(20)
    expect(container.textContent).toContain('125%')

    const hideBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Hide preview',
    )
    hideBtn!.click()
    await flushUi(20)
    expect(container.querySelector('iframe[aria-label*="Invoice_550112.pdf"]')).toBeNull()

    root.dispose()
    container.remove()
  })
})
