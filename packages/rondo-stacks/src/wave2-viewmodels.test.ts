import { describe, expect, it } from 'vite-plus/test'

import {
  resolveAttachmentsStatusViewModel,
  resolveTableStatusViewModel,
  type StackBlock,
} from './core.ts'

const TABLE_BLOCK: Extract<StackBlock, { kind: 'table' }> = {
  kind: 'table',
  id: 'tbl_orders',
  title: 'Held Orders',
  rowsPath: 'orders',
  columns: [{ key: 'DOCO', label: 'Order' }],
  emptyMessage: 'No held orders found.',
}

const ATTACHMENTS_BLOCK: Extract<StackBlock, { kind: 'attachments' }> = {
  kind: 'attachments',
  id: 'att_order',
  title: 'Order Attachments',
  binding: 'getAttachments',
  inputs: {},
}

describe('Wave 2 shared Web↔Native table and attachment status view models', () => {
  it('keeps ready rows visible during refresh and never masks load errors as empty results', () => {
    const readyRefreshing = resolveTableStatusViewModel({
      block: TABLE_BLOCK,
      totalRowCount: 4,
      visibleRowCount: 4,
      busy: true,
      hasLoadError: false,
    })
    expect(readyRefreshing).toEqual({ status: 'ready', refreshing: true, emptyMessage: '' })

    const loadError = resolveTableStatusViewModel({
      block: TABLE_BLOCK,
      totalRowCount: 0,
      visibleRowCount: 0,
      busy: false,
      hasLoadError: true,
    })
    expect(loadError.status).toBe('error')
    expect(loadError.emptyMessage).toContain('Couldn’t load data')

    const filteredEmpty = resolveTableStatusViewModel({
      block: TABLE_BLOCK,
      totalRowCount: 4,
      visibleRowCount: 0,
      searchQuery: '99999',
      busy: false,
      hasLoadError: false,
    })
    expect(filteredEmpty).toEqual({
      status: 'filteredEmpty',
      refreshing: false,
      emptyMessage: 'No rows match "99999".',
    })

    const initialLoading = resolveTableStatusViewModel({
      block: TABLE_BLOCK,
      totalRowCount: 0,
      visibleRowCount: 0,
      busy: true,
      hasLoadError: false,
    })
    expect(initialLoading).toEqual({
      status: 'loading',
      refreshing: true,
      emptyMessage: 'Loading data…',
    })

    const trueEmpty = resolveTableStatusViewModel({
      block: TABLE_BLOCK,
      totalRowCount: 0,
      visibleRowCount: 0,
      busy: false,
      hasLoadError: false,
    })
    expect(trueEmpty).toEqual({
      status: 'empty',
      refreshing: false,
      emptyMessage: 'No held orders found.',
    })
  })

  it('distinguishes unloaded, loading, error, empty, and ready attachment states and strips unsafe URLs', () => {
    const unloaded = resolveAttachmentsStatusViewModel({
      block: ATTACHMENTS_BLOCK,
      loaded: undefined,
      busy: false,
      hasLoadError: false,
    })
    expect(unloaded.status).toBe('unloaded')
    expect(unloaded.actionLabel).toBe('Load attachments')

    const errorState = resolveAttachmentsStatusViewModel({
      block: ATTACHMENTS_BLOCK,
      loaded: undefined,
      busy: false,
      hasLoadError: true,
    })
    expect(errorState.status).toBe('error')
    expect(errorState.emptyMessage).toContain('Couldn’t load attachments')

    const loadedEmpty = resolveAttachmentsStatusViewModel({
      block: ATTACHMENTS_BLOCK,
      loaded: { text: '', attachments: [] },
      busy: false,
      hasLoadError: false,
    })
    expect(loadedEmpty.status).toBe('empty')
    expect(loadedEmpty.actionLabel).toBe('Refresh')
    expect(loadedEmpty.emptyMessage).toBe('No notes or attachments found for this record.')

    const readyNativeShape = resolveAttachmentsStatusViewModel({
      block: ATTACHMENTS_BLOCK,
      loaded: {
        text: 'Check pallet seal',
        items: [
          {
            itemName: 'PackingSlip.pdf',
            moType: 'FILE',
            sequence: 2,
            url: 'https://jde.example/1',
          },
          { fileName: 'BadLink.html', url: 'javascript:alert(1)' },
        ],
      },
      busy: true,
      hasLoadError: false,
    })
    expect(readyNativeShape.status).toBe('ready')
    expect(readyNativeShape.refreshing).toBe(true)
    expect(readyNativeShape.noteText).toBe('Check pallet seal')
    expect(readyNativeShape.items).toEqual([
      { name: 'PackingSlip.pdf', url: 'https://jde.example/1', sequence: 2, type: 'FILE' },
      { name: 'BadLink.html' },
    ])
  })
})
