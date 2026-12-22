// @vitest-environment happy-dom

import { createRoot } from 'remix/component'
import { describe, expect, it } from 'vite-plus/test'

import {
  MEDIA_OBJECT_LIST_SERVICE,
  MEDIA_OBJECT_TEXT_SERVICE,
  type EnterpriseOne,
} from '@tamesystems/rondo-host'
import { createFakeOrchestrationClient } from '@tamesystems/rondo-host/testing'

import { StackRenderer, StackSession, type StackSpec } from './index.ts'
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

function makeSession(reply: (call: unknown) => unknown): {
  readonly session: StackSession
  readonly e1: EnterpriseOne
} {
  const { client } = createFakeOrchestrationClient((call) => reply(call))
  const e1: EnterpriseOne = {
    user: { userId: 'OP1', environment: 'JDV920' },
    client,
  }
  const session = new StackSession(
    () => {},
    createMemoryStackRuntimeEnv(undefined, { effectMode: 'live' }),
  )
  return { session, e1 }
}

async function flushUi(ms = 30): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms))
}

function scanSpec(qty: unknown): StackSpec {
  return {
    version: 1,
    meta: { id: 'r9-scan-quantity', title: 'Scan Quantity' },
    orchestrations: {},
    initialState: {
      scanned: '',
      openLines: [{ lineNo: '1', item: 'ITEM-A', qty }],
      matchedLine: null,
      matchedQty: 0,
      staged: [],
    },
    initialCard: 'main',
    cards: [{ id: 'main', title: 'Main', blocks: [] }],
  }
}

describe('R9 M4 item 19 — configured scanMatch row quantity fails closed', () => {
  it('halts and stages nothing for a missing, malformed, zero or negative configured row quantity', async () => {
    const badQuantities: readonly unknown[] = [undefined, null, '', '   ', 'abc', 0, '0', -3, '-3']
    for (const bad of badQuantities) {
      const { session, e1 } = makeSession(() => ({}))
      session.sync(scanSpec(bad), e1)
      const outcome = await session.runActions([
        {
          type: 'scanMatch',
          value: 'ITEM-A',
          rowsPath: 'openLines',
          keys: ['item'],
          quantityFrom: 'qty',
          targetStateKey: 'matchedLine',
          quantityStateKey: 'matchedQty',
          onMatch: [
            {
              type: 'collection',
              op: 'append',
              target: 'staged',
              values: { item: { $item: 'item' }, qty: { $state: 'matchedQty' } },
            },
          ],
        },
        { type: 'setState', key: 'afterScan', value: true },
      ])
      expect(outcome).toBe('halted')
      expect(session.snapshot.notice?.status).toBe('failure')
      expect(session.snapshot.notice?.guidance).toContain('quantity')
      expect(session.snapshot.state.matchedLine).toBeNull()
      expect(session.snapshot.state.matchedQty).toBe(0)
      expect(session.snapshot.state.staged).toEqual([])
      expect(session.snapshot.state.afterScan).toBeUndefined()
    }
  })

  it('keeps the legitimate configured quantity and the explicitly unconfigured default of 1', async () => {
    const { session, e1 } = makeSession(() => ({}))
    session.sync(scanSpec('2.5'), e1)

    const configured = await session.runActions([
      {
        type: 'scanMatch',
        value: 'ITEM-A',
        rowsPath: 'openLines',
        keys: ['item'],
        quantityFrom: 'qty',
        quantityStateKey: 'matchedQty',
        onMatch: [
          {
            type: 'collection',
            op: 'append',
            target: 'staged',
            values: { item: { $item: 'item' }, qty: { $state: 'matchedQty' } },
          },
        ],
      },
    ])
    expect(configured).toBe('completed')
    expect(session.snapshot.state.matchedQty).toBe(2.5)
    expect(session.snapshot.state.staged).toEqual([{ item: 'ITEM-A', qty: 2.5 }])

    const unconfigured = await session.runActions([
      {
        type: 'scanMatch',
        value: 'ITEM-A',
        rowsPath: 'openLines',
        keys: ['item'],
        quantityStateKey: 'matchedQty',
        onMatch: [
          {
            type: 'collection',
            op: 'append',
            target: 'staged',
            values: { item: { $item: 'item' }, qty: { $state: 'matchedQty' } },
          },
        ],
      },
    ])
    expect(unconfigured).toBe('completed')
    expect(session.snapshot.state.matchedQty).toBe(1)
    expect(session.snapshot.state.staged).toEqual([
      { item: 'ITEM-A', qty: 2.5 },
      { item: 'ITEM-A', qty: 1 },
    ])
  })
})

describe('R9 M4 item 20 — auto-loaded attachment failures stay visible', () => {
  function attachmentSpec(): StackSpec {
    return {
      version: 1,
      meta: { id: 'r9-attachments', title: 'Attachments' },
      orchestrations: {
        loadAttachments: {
          name: 'ORCH_LOAD_ATTACHMENTS',
          label: 'Load attachments',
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
              id: 'files',
              title: 'Invoice attachments',
              binding: 'loadAttachments',
              inputs: { DocNo: { $state: 'docNo' } },
              autoLoad: true,
            },
          ],
        },
      ],
    }
  }

  it('shows a failure notice and does not apply a failed reply as empty attachments', async () => {
    const { session, e1 } = makeSession(() => ({
      status: 'ERROR',
      message: 'Unable to read attachments',
    }))
    session.sync(attachmentSpec(), e1)
    session.startCurrentCard()
    await flushUi()

    expect(session.snapshot.notice?.status).toBe('failure')
    expect(session.snapshot.notice?.guidance).toContain('Unable to read attachments')
    expect(session.snapshot.state['__attachments_files']).toBeUndefined()
  })

  it('renders the failure banner and attachment error state instead of an empty successful panel', async () => {
    const { client } = createFakeOrchestrationClient(() => ({
      status: 'ERROR',
      message: 'Unable to read attachments',
    }))
    const e1: EnterpriseOne = {
      user: { userId: 'OP1', environment: 'JDV920' },
      client,
    }
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    root.render(<StackRenderer effectMode="live" spec={attachmentSpec()} enterpriseOne={e1} />)
    await flushUi(50)

    const text = container.textContent ?? ''
    expect(text).toContain('Unable to read attachments')
    expect(text).toContain('Couldn’t load attachments')
    expect(text).not.toContain('No notes or attachments found for this record.')
    container.remove()
  })

  function keyedAttachmentSpec(mediaObject: boolean): StackSpec {
    return {
      version: 1,
      meta: {
        id: mediaObject ? 'r9-native-attachments' : 'r9-orch-attachments',
        title: 'Attachments',
      },
      orchestrations: {
        loadAttachments: {
          name: 'ORCH_LOAD_ATTACHMENTS',
          label: 'Load attachments',
          mode: 'query',
          inputFormat: 'inputs',
        },
      },
      initialState: { docNo: 'DOC-A' },
      initialCard: 'review',
      cards: [
        {
          id: 'review',
          title: 'Review',
          blocks: [
            {
              kind: 'form',
              id: 'keys',
              fields: [{ id: 'doc-no', kind: 'text', label: 'Document', stateKey: 'docNo' }],
              actions: [],
            },
            {
              kind: 'attachments',
              id: 'files',
              title: 'Invoice attachments',
              binding: 'loadAttachments',
              inputs: { DocNo: { $state: 'docNo' } },
              ...(mediaObject
                ? { mediaObject: { structure: 'GT0411', keyInputs: [{ $state: 'docNo' }] } }
                : {}),
              preview: 'list',
              autoLoad: true,
            },
          ],
        },
      ],
    }
  }

  function nativeClient(): EnterpriseOne['client'] {
    return {
      async invoke() {
        return {}
      },
      async callAISService(service, payload) {
        const key = (payload as { readonly moKey?: readonly string[] }).moKey?.[0]
        if (key === 'DOC-B') {
          throw new Error('Media objects unavailable for DOC-B')
        }
        if (service === MEDIA_OBJECT_TEXT_SERVICE) {
          return { text: 'Record A native note' }
        }
        if (service === MEDIA_OBJECT_LIST_SERVICE) {
          return {
            mediaObjects: [{ sequence: 1, itemName: 'record-a.pdf', moType: 'FILE' }],
          }
        }
        return {}
      },
    }
  }

  it('clears record A orchestration attachments when record B auto-load fails', async () => {
    const { session, e1 } = makeSession((call) => {
      if (JSON.stringify(call).includes('DOC-B')) {
        return { status: 'ERROR', message: 'Unable to read record B attachments' }
      }
      return {
        text: 'Record A secret note',
        attachments: [{ name: 'record-a.pdf', url: 'https://jde.example/record-a.pdf' }],
      }
    })
    session.sync(keyedAttachmentSpec(false), e1)
    session.startCurrentCard()
    await flushUi()
    expect(session.snapshot.state['__attachments_files']).toMatchObject({
      text: 'Record A secret note',
    })

    session.setState('docNo', 'DOC-B')
    await flushUi()

    expect(session.snapshot.notice?.status).toBe('failure')
    expect(session.snapshot.notice?.guidance).toContain('Unable to read record B attachments')
    expect(session.snapshot.state['__attachments_files']).toBeUndefined()
    expect(JSON.stringify(session.snapshot.state)).not.toContain('Record A')
    expect(JSON.stringify(session.snapshot.state)).not.toContain('record-a.pdf')
  })

  it('clears record A native media object attachments when record B auto-load fails', async () => {
    const e1: EnterpriseOne = {
      user: { userId: 'OP1', environment: 'JDV920' },
      client: nativeClient(),
    }
    const session = new StackSession(
      () => {},
      createMemoryStackRuntimeEnv(undefined, { effectMode: 'live' }),
    )
    session.sync(keyedAttachmentSpec(true), e1)
    session.startCurrentCard()
    await flushUi()
    expect(session.snapshot.state['__attachments_files']).toMatchObject({
      text: 'Record A native note',
    })

    session.setState('docNo', 'DOC-B')
    await flushUi()

    expect(session.snapshot.notice?.status).toBe('failure')
    expect(session.snapshot.notice?.guidance).toContain('Media objects unavailable for DOC-B')
    expect(session.snapshot.state['__attachments_files']).toBeUndefined()
    expect(JSON.stringify(session.snapshot.state)).not.toContain('Record A')
    expect(JSON.stringify(session.snapshot.state)).not.toContain('record-a.pdf')
  })

  it('renders record B failure instead of record A orchestration attachments after the key changes', async () => {
    const { client } = createFakeOrchestrationClient((call) => {
      if (JSON.stringify(call).includes('DOC-B')) {
        return { status: 'ERROR', message: 'Unable to read record B attachments' }
      }
      return {
        text: 'Record A secret note',
        attachments: [{ name: 'record-a.pdf', url: 'https://jde.example/record-a.pdf' }],
      }
    })
    const e1: EnterpriseOne = { user: { userId: 'OP1', environment: 'JDV920' }, client }
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    root.render(
      <StackRenderer effectMode="live" spec={keyedAttachmentSpec(false)} enterpriseOne={e1} />,
    )
    await flushUi(50)
    expect(container.textContent).toContain('Record A secret note')
    expect(container.textContent).toContain('record-a.pdf')

    const input = container.querySelector('input')
    expect(input).not.toBeNull()
    input!.value = 'DOC-B'
    input!.dispatchEvent(new Event('input', { bubbles: true }))
    await flushUi(50)

    const text = container.textContent ?? ''
    expect(text).toContain('Unable to read record B attachments')
    expect(text).toContain('Couldn’t load attachments')
    expect(text).not.toContain('Record A secret note')
    expect(text).not.toContain('record-a.pdf')
    container.remove()
  })

  it('renders record B failure instead of record A native attachments after the key changes', async () => {
    const e1: EnterpriseOne = {
      user: { userId: 'OP1', environment: 'JDV920' },
      client: nativeClient(),
    }
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    root.render(
      <StackRenderer effectMode="live" spec={keyedAttachmentSpec(true)} enterpriseOne={e1} />,
    )
    await flushUi(50)
    expect(container.textContent).toContain('Record A native note')
    expect(container.textContent).toContain('record-a.pdf')

    const input = container.querySelector('input')
    expect(input).not.toBeNull()
    input!.value = 'DOC-B'
    input!.dispatchEvent(new Event('input', { bubbles: true }))
    await flushUi(50)

    const text = container.textContent ?? ''
    expect(text).toContain('Media objects unavailable for DOC-B')
    expect(text).toContain('Couldn’t load attachments')
    expect(text).not.toContain('Record A native note')
    expect(text).not.toContain('record-a.pdf')
    container.remove()
  })
})

describe('R9 M4 item 21 — incomplete pagination replies without a next link show a notice', () => {
  function browseSpec(): StackSpec {
    return {
      version: 1,
      meta: { id: 'r9-pagination', title: 'Pagination' },
      orchestrations: {
        browse: {
          name: 'ORCH_BROWSE',
          label: 'Browse orders',
          mode: 'query',
          inputFormat: 'inputs',
          resultPath: 'rowset',
        },
      },
      initialState: { rows: [] },
      initialCard: 'main',
      cards: [{ id: 'main', title: 'Main', blocks: [] }],
    }
  }

  it('shows an incomplete notice naming the shown count when moreRecords has no next link', async () => {
    const { session, e1 } = makeSession(() => ({
      jde__status: 'SUCCESS',
      moreRecords: true,
      rowset: [{ doco: '1' }, { doco: '2' }, { doco: '3' }],
    }))
    session.sync(browseSpec(), e1)
    const outcome = await session.runActions([
      { type: 'callOrchestration', binding: 'browse', inputs: {}, targetStateKey: 'rows' },
    ])

    expect(outcome).toBe('completed')
    expect(session.snapshot.state.rows).toHaveLength(3)
    expect(session.hasMoreRows('rows')).toBe(false)
    const notice = session.snapshot.notice
    expect(notice?.status).toBe('unknown')
    expect(notice?.headline).toBe('Incomplete results — showing the first 3 rows')
    expect(notice?.guidance).toContain('JD Edwards reported more records')
    expect(notice?.guidance).toContain('no way to load them')
    expect(notice?.guidance).toContain('Refresh or narrow the query.')
  })

  it('omits the row count when the rendered rows path is not an array', async () => {
    const { session, e1 } = makeSession(() => ({
      jde__status: 'SUCCESS',
      moreRecords: true,
      payload: { rowset: [{ doco: '1' }, { doco: '2' }, { doco: '3' }] },
    }))
    const spec: StackSpec = {
      ...browseSpec(),
      orchestrations: {
        browse: {
          name: 'ORCH_BROWSE',
          label: 'Browse orders',
          mode: 'query',
          inputFormat: 'inputs',
          resultPath: 'payload',
        },
      },
    }
    session.sync(spec, e1)
    await session.runActions([
      { type: 'callOrchestration', binding: 'browse', inputs: {}, targetStateKey: 'rows' },
    ])

    const notice = session.snapshot.notice
    expect(notice?.status).toBe('unknown')
    expect(notice?.headline).toBe('Incomplete results')
    expect(notice?.headline).not.toContain('0')
    expect(notice?.headline).not.toContain('3')
    expect(notice?.guidance).toContain('no way to load them')
  })

  it('omits the row count when the extracted value contains no rendered rows', async () => {
    const { session, e1 } = makeSession(() => ({
      jde__status: 'SUCCESS',
      moreRecords: true,
      rowset: [],
    }))
    session.sync(browseSpec(), e1)
    await session.runActions([
      { type: 'callOrchestration', binding: 'browse', inputs: {}, targetStateKey: 'rows' },
    ])

    const notice = session.snapshot.notice
    expect(notice?.status).toBe('unknown')
    expect(notice?.headline).toBe('Incomplete results')
    expect(notice?.headline).not.toContain('0')
  })

  it('does not warn on complete replies or on incomplete replies with a next-page link', async () => {
    const complete = makeSession(() => ({
      jde__status: 'SUCCESS',
      moreRecords: false,
      rowset: [{ doco: '1' }],
    }))
    complete.session.sync(browseSpec(), complete.e1)
    await complete.session.runActions([
      { type: 'callOrchestration', binding: 'browse', inputs: {}, targetStateKey: 'rows' },
    ])
    expect(complete.session.snapshot.notice).toBeUndefined()

    const paged = makeSession(() => ({
      jde__status: 'SUCCESS',
      moreRecords: true,
      rowset: [{ doco: '1' }],
      links: [{ rel: 'next', href: '/dataservice/next.ais?page=2' }],
    }))
    paged.session.sync(browseSpec(), paged.e1)
    await paged.session.runActions([
      { type: 'callOrchestration', binding: 'browse', inputs: {}, targetStateKey: 'rows' },
    ])
    expect(paged.session.snapshot.notice).toBeUndefined()
    expect(paged.session.hasMoreRows('rows')).toBe(true)
  })
})
