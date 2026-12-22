/** @jsxImportSource react */
import { act } from 'react'
import { createRoot, type Root, type TestInstance } from 'test-renderer'
import { describe, expect, it, vi } from 'vite-plus/test'

import {
  MEDIA_OBJECT_DOWNLOAD_SERVICE,
  MEDIA_OBJECT_LIST_SERVICE,
  MEDIA_OBJECT_TEXT_SERVICE,
  MEDIA_OBJECT_UPLOAD_SERVICE,
  type EnterpriseOne,
} from '@tamesystems/rondo-host'
import { type StackSpec } from '@tamesystems/rondo-stacks/core'

import { NativeStackRenderer } from './NativeStackRenderer.tsx'
import { NativeThemeProvider } from './theme.tsx'
import { createMemoryStackRuntimeEnv } from '@tamesystems/rondo-stacks/testing'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

function findByTestId(root: Root, testID: string): TestInstance {
  const matches = root.container.queryAll((node) => node.props['testID'] === testID)
  if (matches.length === 0) {
    throw new Error(`No node found with testID="${testID}"`)
  }
  return matches[0]!
}

function textOf(node: TestInstance): string {
  const parts: string[] = []
  const visit = (cur: TestInstance | string) => {
    if (typeof cur === 'string') {
      parts.push(cur)
      return
    }
    for (const child of cur.children) {
      visit(child as TestInstance | string)
    }
  }
  visit(node)
  return parts.join(' ')
}

async function flushMicrotasks(turns = 10): Promise<void> {
  for (let i = 0; i < turns; i += 1) {
    await Promise.resolve()
  }
}

describe('Phase 13 — Native zero-orchestration binary Media Object photo upload & preview', () => {
  it('captures a JPEG photo directly to JDE F00165 via /file/upload.ais and previews it via /file/download.ais', async () => {
    const jpegBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0])
    const uploadedFiles: string[] = []

    const callAISService = vi.fn(async (service: string) => {
      if (service === MEDIA_OBJECT_UPLOAD_SERVICE) {
        uploadedFiles.push('damage.jpg')
        return { sequence: 1 }
      }
      if (service === MEDIA_OBJECT_LIST_SERVICE) {
        return {
          mediaObjects: uploadedFiles.map((name, idx) => ({
            sequence: idx + 1,
            itemName: name,
            moType: 'FILE',
          })),
        }
      }
      if (service === MEDIA_OBJECT_TEXT_SERVICE) {
        return { text: '' }
      }
      if (service === MEDIA_OBJECT_DOWNLOAD_SERVICE) {
        return { bytes: jpegBytes, mimeType: 'image/jpeg', fileName: 'damage.jpg' }
      }
      return {}
    })

    const spec: StackSpec = {
      version: 1,
      meta: { id: 'po-photo', title: 'PO Receiving Photos', targets: ['android'] },
      initialCard: 'main',
      initialState: { orderNumber: '45001' },
      orchestrations: {
        noopQuery: {
          name: 'ORCH_NOOP',
          label: 'Noop',
          mode: 'query',
          inputFormat: 'inputs',
        },
      },
      cards: [
        {
          id: 'main',
          title: 'Photos',
          blocks: [
            {
              kind: 'attachments',
              id: 'att1',
              title: 'Receiving Photos',
              binding: 'noopQuery',
              inputs: {},
              mediaObject: {
                structure: 'GT4311',
                keyInputs: [{ $state: 'orderNumber' }],
              },
            },
          ],
        },
      ],
    }

    const e1: EnterpriseOne = {
      user: { userId: 'REC_OP' },
      client: { invoke: vi.fn(), callAISService },
    }

    const root = createRoot()
    await act(async () => {
      root.render(
        <NativeThemeProvider>
          <NativeStackRenderer
            enterpriseOne={e1}
            runtimeEnv={createMemoryStackRuntimeEnv(undefined, { effectMode: 'live' })}
            onCapturePhoto={async () => ({
              fileName: 'damage.jpg',
              mimeType: 'image/jpeg',
              bytes: jpegBytes,
            })}
            spec={spec}
          />
        </NativeThemeProvider>,
      )
      await flushMicrotasks(8)
    })

    // Tap Capture Photo Attachment -> uploads directly to /file/upload.ais with zero orchestration!
    await act(async () => {
      findByTestId(root, 'btn-capture-photo-att1').props['onPress']()
      await flushMicrotasks(12)
    })
    expect(callAISService).toHaveBeenCalledWith(
      MEDIA_OBJECT_UPLOAD_SERVICE,
      expect.objectContaining({ moStructure: 'GT4311', moKey: ['45001'] }),
      expect.objectContaining({ payloadField: 'moAdd' }),
    )
    expect(textOf(findByTestId(root, 'mo-item-att1-0'))).toContain('damage.jpg')

    // Tap Preview on the uploaded photo -> downloads via /file/download.ais & renders preview card
    const previewBtn = findByTestId(root, 'mo-item-att1-0').queryAll(
      (node) => typeof node.props['onPress'] === 'function',
    )[0]
    await act(async () => {
      previewBtn?.props['onPress']()
      await flushMicrotasks(10)
    })
    expect(textOf(findByTestId(root, 'mo-preview-att1'))).toContain('Downloaded: damage.jpg')
    expect(textOf(findByTestId(root, 'mo-preview-att1'))).toContain('image/jpeg')
    act(() => root.unmount())
  })

  it('auto-loads Media Object notes and shows an unavailable error instead of the previous record when the next load fails', async () => {
    const callAISService = vi.fn(async (service: string, payload: unknown) => {
      const key = (payload as { readonly moKey?: readonly string[] }).moKey?.[0]
      if (key === 'DOC-B') {
        throw new Error('Media objects unavailable for DOC-B')
      }
      if (service === MEDIA_OBJECT_TEXT_SERVICE) {
        return { text: 'Record A native note' }
      }
      if (service === MEDIA_OBJECT_LIST_SERVICE) {
        return { mediaObjects: [{ sequence: 1, itemName: 'record-a.pdf', moType: 'FILE' }] }
      }
      return {}
    })
    const spec: StackSpec = {
      version: 1,
      meta: { id: 'native-attachment-failure', title: 'Attachments', targets: ['android'] },
      initialCard: 'main',
      initialState: { docNo: 'DOC-A' },
      orchestrations: {
        noopQuery: {
          name: 'ORCH_NOOP',
          label: 'Noop',
          mode: 'query',
          inputFormat: 'inputs',
        },
      },
      cards: [
        {
          id: 'main',
          title: 'Attachments',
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
              title: 'Receiving Photos',
              binding: 'noopQuery',
              inputs: {},
              mediaObject: {
                structure: 'GT4311',
                keyInputs: [{ $state: 'docNo' }],
              },
              autoLoad: true,
            },
          ],
        },
      ],
    }
    const e1: EnterpriseOne = {
      user: { userId: 'REC_OP' },
      client: { invoke: vi.fn(), callAISService },
    }
    const root = createRoot()
    await act(async () => {
      root.render(
        <NativeThemeProvider>
          <NativeStackRenderer
            enterpriseOne={e1}
            runtimeEnv={createMemoryStackRuntimeEnv(undefined, { effectMode: 'live' })}
            spec={spec}
          />
        </NativeThemeProvider>,
      )
      await flushMicrotasks(20)
    })
    expect(textOf(root.container)).toContain('Record A native note')
    expect(textOf(root.container)).toContain('record-a.pdf')

    await act(async () => {
      ;(findByTestId(root, 'field-doc-no').props['onChangeText'] as (value: string) => void)(
        'DOC-B',
      )
      await flushMicrotasks(20)
    })
    const text = textOf(root.container)
    expect(text).toContain('Media objects unavailable for DOC-B')
    expect(text).toContain('Couldn’t load attachments')
    expect(text).not.toContain('Record A native note')
    expect(text).not.toContain('record-a.pdf')
    act(() => root.unmount())
  })
})
