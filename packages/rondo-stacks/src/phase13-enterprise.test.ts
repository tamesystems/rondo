import { describe, expect, it, vi } from 'vite-plus/test'

import {
  FORM_SERVICE,
  MEDIA_OBJECT_ADDTEXT_SERVICE,
  MEDIA_OBJECT_DOWNLOAD_SERVICE,
  MEDIA_OBJECT_LIST_SERVICE,
  MEDIA_OBJECT_TEXT_SERVICE,
  MEDIA_OBJECT_UPLOAD_SERVICE,
  NOTIFICATIONS_SERVICE,
  REPORT_DOWNLOAD_SERVICE,
  REPORT_EXECUTE_SERVICE,
  WATCHLIST_SERVICE,
  DATA_SERVICE,
  type EnterpriseOne,
} from '@tamesystems/rondo-host'

import { createWatchlistAlertMonitor } from './alerts.ts'
import { createMemoryStackRuntimeEnv } from './bulk-recovery.ts'
import { lintStackSpec } from './lint.ts'
import type { StackSpec } from './spec.ts'
import { StackSession } from './stack-session.ts'

function createFormServiceSpec(): StackSpec {
  return {
    version: 1,
    meta: { id: 'p4113-direct', title: 'Direct Transfer (Form Service)' },
    initialCard: 'main',
    initialState: { item: 'PART-10', qty: '5', rows: [] },
    orchestrations: {
      transferForm: {
        name: 'P4113_DIRECT',
        label: 'Transfer Form',
        mode: 'mutation',
        inputFormat: 'inputs',
        confirmMessage: 'Post inventory transfer directly via P4113?',
        formService: {
          formName: 'P4113_W4113A',
          version: 'ZJDE0001',
          formServiceAction: 'C',
          controlMap: { Item: '18', Qty: '26' },
          submitControlId: '12',
        },
      },
    },
    cards: [
      {
        id: 'main',
        title: 'Transfer',
        blocks: [
          {
            kind: 'actions',
            id: 'a1',
            buttons: [
              {
                id: 'go',
                label: 'Post',
                actions: [
                  {
                    type: 'callOrchestration',
                    binding: 'transferForm',
                    inputs: { Item: { $state: 'item' }, Qty: { $state: 'qty' } },
                    targetStateKey: 'lastResult',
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

describe('Phase 13 — Form Service bindings, Binary Media Objects, UBE polling & Watchlist alerts', () => {
  it('validates formService bindings during preflight lint', () => {
    const valid = createFormServiceSpec()
    expect(lintStackSpec(valid).filter((f) => f.severity === 'error')).toHaveLength(0)

    const invalid: StackSpec = {
      ...valid,
      orchestrations: {
        transferForm: {
          ...valid.orchestrations.transferForm!,
          mode: 'query',
          formService: {
            formName: 'BAD_NAME',
            formServiceAction: 'C',
          },
        } as unknown as StackSpec['orchestrations'][string],
      },
    }
    const findings = lintStackSpec(invalid)
    expect(findings.some((f) => f.code === 'INVALID_FORM_SERVICE')).toBe(true)
    expect(findings.some((f) => f.code === 'FORM_SERVICE_MISSING_SUBMIT')).toBe(true)
  })

  it('executes zero-orchestration formService bindings in StackSession and surfaces JDE edit-rule errors', async () => {
    let shouldFail = false
    const callAISService = vi.fn(async (service: string) => {
      if (service === FORM_SERVICE) {
        if (shouldFail) {
          return {
            fs_P4113_W4113A: {
              title: 'Inventory Transfers',
              data: {},
              errors: [
                { CODE: '0123', TITLE: 'Insufficient Qty', DESC: 'Not enough on-hand stock' },
              ],
            },
          }
        }
        return {
          fs_P4113_W4113A: {
            title: 'Inventory Transfers',
            data: { txtDocNo_15: { value: '88210' } },
            errors: [],
          },
        }
      }
      return {}
    })
    const e1: EnterpriseOne = {
      user: { userId: 'WH_OP' },
      client: { invoke: vi.fn(), callAISService },
    }
    const spec = createFormServiceSpec()
    const session = new StackSession(
      () => undefined,
      createMemoryStackRuntimeEnv(undefined, { effectMode: 'live' }),
    )
    session.sync(spec, e1)

    // Success path (confirm modal queued first because mutation has confirmMessage)
    await session.runActions([
      {
        type: 'callOrchestration',
        binding: 'transferForm',
        inputs: { Item: { $state: 'item' }, Qty: { $state: 'qty' } },
        targetStateKey: 'lastResult',
      },
    ])
    session.snapshot.pendingConfirm?.onConfirm()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(callAISService).toHaveBeenCalledWith(
      FORM_SERVICE,
      expect.objectContaining({
        formName: 'P4113_W4113A',
        formServiceAction: 'C',
        formActions: [
          { command: 'SetControlValue', controlID: '18', value: 'PART-10' },
          { command: 'SetControlValue', controlID: '26', value: '5' },
          { command: 'DoAction', controlID: '12' },
        ],
      }),
      { version: 'v2' },
    )
    expect(session.snapshot.notice?.status).toBe('success')

    // JDE form validation error path
    shouldFail = true
    await session.runActions([
      {
        type: 'callOrchestration',
        binding: 'transferForm',
        inputs: { Item: { $state: 'item' }, Qty: { $state: 'qty' } },
        targetStateKey: 'lastResult',
      },
    ])
    session.snapshot.pendingConfirm?.onConfirm()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(session.snapshot.notice?.status).toBe('failure')
    expect(session.snapshot.notice?.guidance).toContain('Not enough on-hand stock')
  })

  it('uploads/downloads binary Media Objects and runs/polls/downloads UBE PDFs through StackSession', async () => {
    const imgBytes = new Uint8Array([137, 80, 78, 71])
    const pdfBytes = new TextEncoder().encode('%PDF-1.7')
    const callAISService = vi.fn(async (service: string) => {
      if (service === MEDIA_OBJECT_UPLOAD_SERVICE) {
        return { sequence: 3 }
      }
      if (service === MEDIA_OBJECT_ADDTEXT_SERVICE) {
        return { addTextStatus: 'Success', sequence: 4 }
      }
      if (service === MEDIA_OBJECT_LIST_SERVICE) {
        return { mediaObjects: [{ sequence: 3, itemName: 'damage.png', moType: 'FILE' }] }
      }
      if (service === MEDIA_OBJECT_TEXT_SERVICE) {
        return { text: 'Damaged carton' }
      }
      if (service === MEDIA_OBJECT_DOWNLOAD_SERVICE) {
        return { bytes: imgBytes, mimeType: 'image/png', fileName: 'damage.png' }
      }
      if (service === REPORT_EXECUTE_SERVICE) {
        return { jobNumber: '77001', executionServer: 'ENT01' }
      }
      if (service === DATA_SERVICE) {
        return {
          fs_DATABROWSE_F986110: {
            data: {
              gridData: {
                rowset: [
                  {
                    F986110_JCJOBNBR: '77001',
                    F986110_JCJOBSTS: 'D',
                    F986110_JCFNDFUF2: 'R43500_ZJDE0001',
                  },
                ],
              },
            },
          },
        }
      }
      if (service === REPORT_DOWNLOAD_SERVICE) {
        return { bytes: pdfBytes, mimeType: 'application/pdf', fileName: 'R43500_77001.pdf' }
      }
      return {}
    })
    const e1: EnterpriseOne = {
      user: { userId: 'REC_OP' },
      client: { invoke: vi.fn(), callAISService },
    }
    const session = new StackSession(
      () => undefined,
      createMemoryStackRuntimeEnv(undefined, { effectMode: 'live' }),
    )
    session.sync(createFormServiceSpec(), e1)

    const uploaded = await session.uploadNativeAttachmentFile('__mo_1', 'GT4311', ['1001'], {
      fileName: 'damage.png',
      mimeType: 'image/png',
      bytes: imgBytes,
    })
    expect(uploaded).toBe(true)
    expect(session.snapshot.notice?.status).toBe('success')

    const downloaded = await session.downloadNativeAttachmentFile('__mo_1', 'GT4311', ['1001'], 3)
    expect(downloaded?.dataUri.startsWith('data:image/png;base64,')).toBe(true)
    expect(session.snapshot.state['__mo_preview___mo_1']).toMatchObject({
      fileName: 'damage.png',
      mimeType: 'image/png',
    })

    // Adding a note preserves an already-open inline preview
    const addedNote = await session.addNativeAttachmentNote(
      '__mo_1',
      'GT4311',
      ['1001'],
      'Verified pallet photo',
      '__mo_draft_1',
    )
    expect(addedNote).toBe(true)
    expect(session.snapshot.state['__mo_preview___mo_1']).toMatchObject({
      fileName: 'damage.png',
    })

    // Truncated/corrupt PDF bytes trigger a themed previewError instead of feeding Chrome's broken PDF canvas
    callAISService.mockImplementationOnce(async () => ({
      bytes: new TextEncoder().encode('%PDF-1.4\n% truncated\n'),
      mimeType: 'application/pdf',
      fileName: 'broken.pdf',
    }))
    await session.downloadNativeAttachmentFile('__mo_1', 'GT4311', ['1001'], 99, 'broken.pdf')
    expect(
      (session.snapshot.state['__mo_preview___mo_1'] as { previewError?: string } | undefined)
        ?.previewError,
    ).toContain('incomplete')

    const job = await session.runUbeReport({ reportName: 'R43500', reportVersion: 'ZJDE0001' })
    expect(job?.jobNumber).toBe('77001')
    const status = await session.checkUbeJobStatus('77001')
    expect(status?.status).toBe('done')
    const pdf = await session.fetchUbePdf({
      jobNumber: '77001',
      executionServer: 'ENT01',
      reportName: 'R43500',
    })
    expect(pdf?.mimeType).toBe('application/pdf')
  })

  it('deduplicates Watchlist threshold escalations and JDE notifications in createWatchlistAlertMonitor', async () => {
    let wlCount = 4
    const callAISService = vi.fn(async (service: string) => {
      if (service === WATCHLIST_SERVICE) {
        return { records: wlCount, warningThreshold: 3, criticalThreshold: 8 }
      }
      if (service === NOTIFICATIONS_SERVICE) {
        return {
          notifications: [
            { id: 'N1', subject: 'Quality Hold', body: 'Lot 88A held', unread: true },
          ],
        }
      }
      return {}
    })
    const onWatchlistAlert = vi.fn()
    const onNotification = vi.fn()
    const monitor = createWatchlistAlertMonitor({
      client: { invoke: vi.fn(), callAISService },
      watchlists: [{ watchlistId: 'WL_QA', label: 'QA Holds' }],
      includeNotifications: true,
      onWatchlistAlert,
      onNotification,
    })

    await monitor.pollOnce()
    expect(onWatchlistAlert).toHaveBeenCalledTimes(1)
    expect(onNotification).toHaveBeenCalledTimes(1)

    // Repeat poll with identical data -> deduplicated (no duplicate alerts!)
    await monitor.pollOnce()
    expect(onWatchlistAlert).toHaveBeenCalledTimes(1)
    expect(onNotification).toHaveBeenCalledTimes(1)

    // Watchlist count increases -> fires new escalation alert
    wlCount = 9
    await monitor.pollOnce()
    expect(onWatchlistAlert).toHaveBeenCalledTimes(2)
  })
})
