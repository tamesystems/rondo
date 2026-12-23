import { describe, expect, it, vi } from 'vite-plus/test'

import {
  DATA_SERVICE,
  OutcomeUnknownError,
  REPORT_DOWNLOAD_SERVICE,
  REPORT_EXECUTE_SERVICE,
  type EnterpriseOne,
} from '@tamesystems/rondo-host'

import type { StackRuntimeEnv } from './bulk-recovery.ts'
import type { StackSpec } from './spec.ts'
import { StackSession } from './stack-session.ts'
import { createMemoryJournalStore, createMemoryStackRuntimeEnv } from './testing.ts'

function buildUbeSpec(): StackSpec {
  return {
    version: 1,
    meta: { id: 'ube-job-tracking-test', title: 'UBE Job Tracking Regression' },
    orchestrations: {},
    initialState: { ubeJob: null },
    initialCard: 'main',
    cards: [
      {
        id: 'main',
        title: 'Main',
        blocks: [
          {
            kind: 'actions',
            id: 'act',
            buttons: [
              {
                id: 'run',
                label: 'Run Invoice Batch',
                actions: [
                  {
                    type: 'runUbe',
                    reportName: 'R42565',
                    reportVersion: 'ZJDE0001',
                    label: 'Print Invoices',
                    targetStateKey: 'ubeJob',
                    downloadPdf: true,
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

function createFastStrictEnv(ownerId: string): {
  readonly env: StackRuntimeEnv
  readonly scheduledDelays: number[]
} {
  const scheduledDelays: number[] = []
  const store = createMemoryJournalStore({ durability: 'strict' })
  const base = createMemoryStackRuntimeEnv(ownerId, {
    mutationDurability: 'strict',
    effectMode: 'live',
  })
  const env: StackRuntimeEnv = {
    ...base,
    journalStore: store,
    mutationDurability: 'strict',
    effectMode: 'live',
    setTimeout: (fn, ms) => {
      scheduledDelays.push(ms)
      return globalThis.setTimeout(fn, 0)
    },
    clearTimeout: (handle) => globalThis.clearTimeout(handle),
  }
  return { env, scheduledDelays }
}

function f986110Reply(
  jobNumber: string,
  statusCode: string,
  executionServer = 'ENT01',
  fn = 'R42565_ZJDE0001',
) {
  return {
    fs_DATABROWSE_F986110: {
      data: {
        gridData: {
          rowset: [
            {
              F986110_JCJOBNBR: jobNumber,
              F986110_JCJOBSTS: statusCode,
              F986110_JCFNDFUF2: fn,
              F986110_JCEXEHOST: executionServer,
            },
          ],
        },
      },
    },
  }
}

describe('PR-1.3 UBE job tracking and isolated submission / poll / PDF stages', () => {
  it('AT1: records jobNumber immediately after submission, polls W -> P -> D, then downloads PDF and marks completed', async () => {
    const spec = buildUbeSpec()
    const { env, scheduledDelays } = createFastStrictEnv('ube-at1')
    const pdfBytes = new TextEncoder().encode('%PDF-1.4\n1 0 obj<<>>endobj\n%%EOF')
    const pollStatuses = ['W', 'P', 'D']
    let pollCalls = 0
    let stateSeenBeforeFirstPoll: unknown
    let downloadCalledAtPollCount = -1

    const session = new StackSession(() => undefined, env)
    const e1: EnterpriseOne = {
      user: { userId: 'OP01', environment: 'JPD920' },
      client: {
        invoke: vi.fn(async () => ({})),
        callAISService: vi.fn(async (service: string) => {
          if (service === REPORT_EXECUTE_SERVICE) {
            return { jobNumber: '77001', executionServer: 'ENT01' }
          }
          if (service === DATA_SERVICE) {
            if (pollCalls === 0) {
              stateSeenBeforeFirstPoll = session.snapshot.state['ubeJob']
            }
            const nextStatus = pollStatuses[pollCalls] ?? 'D'
            pollCalls += 1
            return f986110Reply('77001', nextStatus, 'ENT01')
          }
          if (service === REPORT_DOWNLOAD_SERVICE) {
            downloadCalledAtPollCount = pollCalls
            return {
              bytes: pdfBytes,
              mimeType: 'application/pdf',
              fileName: 'R42565_77001.pdf',
            }
          }
          return {}
        }),
      },
    }

    session.sync(spec, e1)
    const outcome = await session.runActions([
      {
        type: 'runUbe',
        reportName: 'R42565',
        reportVersion: 'ZJDE0001',
        label: 'Print Invoices',
        targetStateKey: 'ubeJob',
        downloadPdf: true,
      },
    ])

    expect(outcome).toBe('completed')
    // jobNumber recorded in session state immediately after submit, before polling finishes
    expect(stateSeenBeforeFirstPoll).toMatchObject({
      jobNumber: '77001',
      executionServer: 'ENT01',
      status: 'submitted',
    })
    expect(pollCalls).toBe(3)
    expect(scheduledDelays.length).toBe(2)
    expect(downloadCalledAtPollCount).toBe(3)
    expect(session.snapshot.state['ubeJob']).toMatchObject({
      jobNumber: '77001',
      executionServer: 'ENT01',
      reportName: 'R42565',
      reportVersion: 'ZJDE0001',
      status: 'completed',
      pdfFileName: 'R42565_77001.pdf',
    })
    expect(
      (session.snapshot.state['ubeJob'] as { pdfDataUri?: string }).pdfDataUri?.startsWith(
        'data:application/pdf;base64,',
      ),
    ).toBe(true)
    expect(session.snapshot.notice?.status).toBe('success')
    expect(session.snapshot.notice?.headline).toBe('PDF ready: R42565_77001.pdf')
    expect(session.snapshot.activePdfPreview).toMatchObject({
      fileName: 'R42565_77001.pdf',
      jobNumber: '77001',
      reportName: 'R42565',
    })
    session.dispose()
  })

  it('AT2a: slow job remaining W/P until poll bound preserves jobNumber as running, skips premature PDF download, and directs to WSJ', async () => {
    const spec = buildUbeSpec()
    const { env } = createFastStrictEnv('ube-at2-slow')
    let pollCalls = 0
    let downloadCalls = 0

    const e1: EnterpriseOne = {
      user: { userId: 'OP01', environment: 'JPD920' },
      client: {
        invoke: vi.fn(async () => ({})),
        callAISService: vi.fn(async (service: string) => {
          if (service === REPORT_EXECUTE_SERVICE) {
            return { jobNumber: '77002', executionServer: 'ENT01' }
          }
          if (service === DATA_SERVICE) {
            pollCalls += 1
            return f986110Reply('77002', pollCalls === 1 ? 'W' : 'P', 'ENT01')
          }
          if (service === REPORT_DOWNLOAD_SERVICE) {
            downloadCalls += 1
            throw new Error('PDF not generated yet')
          }
          return {}
        }),
      },
    }

    const session = new StackSession(() => undefined, env)
    session.sync(spec, e1)
    const outcome = await session.runActions([
      {
        type: 'runUbe',
        reportName: 'R42565',
        reportVersion: 'ZJDE0001',
        label: 'Print Invoices',
        targetStateKey: 'ubeJob',
        downloadPdf: true,
      },
    ])

    expect(outcome).toBe('completed')
    expect(pollCalls).toBeGreaterThan(1)
    expect(downloadCalls).toBe(0)
    expect(session.snapshot.state['ubeJob']).toMatchObject({
      jobNumber: '77002',
      executionServer: 'ENT01',
      status: 'running',
    })
    expect(session.snapshot.notice?.status).not.toBe('failure')
    expect(session.snapshot.notice?.headline).not.toMatch(/Could not (?:run|submit)/i)
    expect(session.snapshot.notice?.guidance).toMatch(/Submitted Jobs \(WSJ\)/i)
    expect(session.snapshot.notice?.guidance).toContain('77002')
    session.dispose()
  })

  it('AT2b: poll exception after confirmed submit preserves jobNumber with diagnostic pollError, skips PDF download, and never reports submission failure', async () => {
    const spec = buildUbeSpec()
    const { env } = createFastStrictEnv('ube-at2-poll-err')
    let downloadCalls = 0

    const e1: EnterpriseOne = {
      user: { userId: 'OP01', environment: 'JPD920' },
      client: {
        invoke: vi.fn(async () => ({})),
        callAISService: vi.fn(async (service: string) => {
          if (service === REPORT_EXECUTE_SERVICE) {
            return { jobNumber: '77002', executionServer: 'ENT01' }
          }
          if (service === DATA_SERVICE) {
            throw new Error('AIS F986110 browse timed out')
          }
          if (service === REPORT_DOWNLOAD_SERVICE) {
            downloadCalls += 1
            throw new Error('PDF not generated yet')
          }
          return {}
        }),
      },
    }

    const session = new StackSession(() => undefined, env)
    session.sync(spec, e1)
    const outcome = await session.runActions([
      {
        type: 'runUbe',
        reportName: 'R42565',
        reportVersion: 'ZJDE0001',
        label: 'Print Invoices',
        targetStateKey: 'ubeJob',
        downloadPdf: true,
      },
    ])

    expect(outcome).toBe('completed')
    expect(downloadCalls).toBe(0)
    expect(session.snapshot.state['ubeJob']).toMatchObject({
      jobNumber: '77002',
      executionServer: 'ENT01',
      status: 'submitted',
      pollError: 'AIS F986110 browse timed out',
    })
    expect(session.snapshot.notice?.status).not.toBe('failure')
    expect(session.snapshot.notice?.headline).not.toMatch(/Could not (?:run|submit)/i)
    expect(session.snapshot.notice?.guidance).toMatch(/Submitted Jobs \(WSJ\)/i)
    expect(session.snapshot.notice?.guidance).toContain('77002')
    session.dispose()
  })

  it('AT3: PDF download failure after completed job preserves jobNumber and executionServer as pdf-unavailable with pdfError', async () => {
    const spec = buildUbeSpec()
    const { env } = createFastStrictEnv('ube-at3-pdf-err')

    const e1: EnterpriseOne = {
      user: { userId: 'OP01', environment: 'JPD920' },
      client: {
        invoke: vi.fn(async () => ({})),
        callAISService: vi.fn(async (service: string) => {
          if (service === REPORT_EXECUTE_SERVICE) {
            return { jobNumber: '77003', executionServer: 'ENT02' }
          }
          if (service === DATA_SERVICE) {
            return f986110Reply('77003', 'D', 'ENT02')
          }
          if (service === REPORT_DOWNLOAD_SERVICE) {
            throw new Error('PDF spool file not available on ENT02')
          }
          return {}
        }),
      },
    }

    const session = new StackSession(() => undefined, env)
    session.sync(spec, e1)
    const outcome = await session.runActions([
      {
        type: 'runUbe',
        reportName: 'R42565',
        reportVersion: 'ZJDE0001',
        label: 'Print Invoices',
        targetStateKey: 'ubeJob',
        downloadPdf: true,
      },
    ])

    expect(outcome).toBe('completed')
    expect(session.snapshot.state['ubeJob']).toMatchObject({
      jobNumber: '77003',
      executionServer: 'ENT02',
      status: 'pdf-unavailable',
      pdfError: 'PDF spool file not available on ENT02',
    })
    expect(session.snapshot.activePdfPreview).toBeUndefined()
    expect(session.snapshot.notice?.status).not.toBe('failure')
    expect(session.snapshot.notice?.headline).not.toMatch(/Could not (?:run|submit)/i)
    expect(session.snapshot.notice?.headline).toMatch(/PDF unavailable/i)
    expect(session.snapshot.notice?.guidance).toContain('77003')
    session.dispose()
  })

  it('AT3b: empty/unreadable PDF response after completed job settles to pdf-unavailable without reporting submission failure', async () => {
    const spec = buildUbeSpec()
    const { env } = createFastStrictEnv('ube-at3-pdf-empty')

    const e1: EnterpriseOne = {
      user: { userId: 'OP01', environment: 'JPD920' },
      client: {
        invoke: vi.fn(async () => ({})),
        callAISService: vi.fn(async (service: string) => {
          if (service === REPORT_EXECUTE_SERVICE) {
            return { jobNumber: '77003', executionServer: 'ENT02' }
          }
          if (service === DATA_SERVICE) {
            return f986110Reply('77003', 'D', 'ENT02')
          }
          if (service === REPORT_DOWNLOAD_SERVICE) {
            return { bytes: new Uint8Array(0), mimeType: 'application/pdf', fileName: '' }
          }
          return {}
        }),
      },
    }

    const session = new StackSession(() => undefined, env)
    session.sync(spec, e1)
    const outcome = await session.runActions([
      {
        type: 'runUbe',
        reportName: 'R42565',
        reportVersion: 'ZJDE0001',
        label: 'Print Invoices',
        targetStateKey: 'ubeJob',
        downloadPdf: true,
      },
    ])

    expect(outcome).toBe('completed')
    expect(session.snapshot.state['ubeJob']).toMatchObject({
      jobNumber: '77003',
      executionServer: 'ENT02',
      status: 'pdf-unavailable',
    })
    expect((session.snapshot.state['ubeJob'] as { pdfError?: string }).pdfError).toBeTruthy()
    expect(session.snapshot.notice?.status).not.toBe('failure')
    session.dispose()
  })

  it('AT4: F986110 E (error) preserves jobNumber as failed, skips PDF download, and reports execution failure rather than submission failure', async () => {
    const spec = buildUbeSpec()
    const { env } = createFastStrictEnv('ube-at4-job-error')
    let downloadCalls = 0

    const e1: EnterpriseOne = {
      user: { userId: 'OP01', environment: 'JPD920' },
      client: {
        invoke: vi.fn(async () => ({})),
        callAISService: vi.fn(async (service: string) => {
          if (service === REPORT_EXECUTE_SERVICE) {
            return { jobNumber: '77004', executionServer: 'ENT01' }
          }
          if (service === DATA_SERVICE) {
            return f986110Reply('77004', 'E', 'ENT01')
          }
          if (service === REPORT_DOWNLOAD_SERVICE) {
            downloadCalls += 1
            return {}
          }
          return {}
        }),
      },
    }

    const session = new StackSession(() => undefined, env)
    session.sync(spec, e1)
    const outcome = await session.runActions([
      {
        type: 'runUbe',
        reportName: 'R42565',
        reportVersion: 'ZJDE0001',
        label: 'Print Invoices',
        targetStateKey: 'ubeJob',
        downloadPdf: true,
      },
    ])

    expect(outcome).toBe('halted')
    expect(downloadCalls).toBe(0)
    expect(session.snapshot.state['ubeJob']).toMatchObject({
      jobNumber: '77004',
      executionServer: 'ENT01',
      status: 'failed',
      statusCode: 'E',
    })
    expect(session.snapshot.notice?.status).toBe('failure')
    expect(session.snapshot.notice?.headline).toContain('77004')
    expect(session.snapshot.notice?.headline).not.toMatch(/Could not (?:run|submit)/i)
    expect(session.snapshot.notice?.guidance).toMatch(/EnterpriseOne execution/i)
    session.dispose()
  })

  it('AT5: rejected, uncertain, or thrown submission skips polling and PDF download, preserves guarded-write notice, and halts', async () => {
    const spec = buildUbeSpec()

    // 1. Rejected submission
    {
      const { env } = createFastStrictEnv('ube-at5-rejected')
      const calls: string[] = []
      const e1: EnterpriseOne = {
        user: { userId: 'OP01', environment: 'JPD920' },
        client: {
          invoke: vi.fn(async () => ({})),
          callAISService: vi.fn(async (service: string) => {
            calls.push(service)
            return { status: 'ERROR', message: 'Version ZJDE0001 not found' }
          }),
        },
      }
      const session = new StackSession(() => undefined, env)
      session.sync(spec, e1)
      const outcome = await session.runActions([
        {
          type: 'runUbe',
          reportName: 'R42565',
          reportVersion: 'ZJDE0001',
          targetStateKey: 'ubeJob',
          downloadPdf: true,
        },
      ])
      expect(outcome).toBe('halted')
      expect(calls).toEqual([REPORT_EXECUTE_SERVICE])
      expect(session.snapshot.state['ubeJob']).toBeNull()
      expect(session.snapshot.notice?.status).toBe('failure')
      expect(session.snapshot.notice?.headline).toBe('Could not submit R42565')
      session.dispose()
    }

    // 2. Uncertain submission (no jobNumber)
    {
      const { env } = createFastStrictEnv('ube-at5-uncertain')
      const calls: string[] = []
      const e1: EnterpriseOne = {
        user: { userId: 'OP01', environment: 'JPD920' },
        client: {
          invoke: vi.fn(async () => ({})),
          callAISService: vi.fn(async (service: string) => {
            calls.push(service)
            return {}
          }),
        },
      }
      const session = new StackSession(() => undefined, env)
      session.sync(spec, e1)
      const outcome = await session.runActions([
        {
          type: 'runUbe',
          reportName: 'R42565',
          reportVersion: 'ZJDE0001',
          targetStateKey: 'ubeJob',
          downloadPdf: true,
        },
      ])
      expect(outcome).toBe('halted')
      expect(calls).toEqual([REPORT_EXECUTE_SERVICE])
      expect(session.snapshot.state['ubeJob']).toBeNull()
      expect(session.snapshot.notice?.status).toBe('unknown')
      expect(session.snapshot.pendingReconcile?.status).toBe('uncertain')
      session.dispose()
    }

    // 3. Thrown submission
    {
      const { env } = createFastStrictEnv('ube-at5-thrown')
      const calls: string[] = []
      const e1: EnterpriseOne = {
        user: { userId: 'OP01', environment: 'JPD920' },
        client: {
          invoke: vi.fn(async () => ({})),
          callAISService: vi.fn(async (service: string) => {
            calls.push(service)
            throw new OutcomeUnknownError('Connection dropped during UBE submit')
          }),
        },
      }
      const session = new StackSession(() => undefined, env)
      session.sync(spec, e1)
      const outcome = await session.runActions([
        {
          type: 'runUbe',
          reportName: 'R42565',
          reportVersion: 'ZJDE0001',
          targetStateKey: 'ubeJob',
          downloadPdf: true,
        },
      ])
      expect(outcome).toBe('halted')
      expect(calls).toEqual([REPORT_EXECUTE_SERVICE])
      expect(session.snapshot.state['ubeJob']).toBeNull()
      expect(session.snapshot.notice?.status).toBe('unknown')
      expect(session.snapshot.pendingReconcile?.status).toBe('uncertain')
      session.dispose()
    }
  })

  it('openE1Ube: distinguishes JAS host launch refusal from missing JAS host preview', async () => {
    const spec = buildUbeSpec()
    const { env } = createFastStrictEnv('ube-open-e1-ube-refusal')
    const runUbe = vi.fn(() => false)
    const e1: EnterpriseOne = {
      user: { userId: 'OP01', environment: 'JPD920' },
      client: { invoke: vi.fn(async () => ({})), callAISService: vi.fn(async () => ({})) },
      runUbe,
    }
    const session = new StackSession(() => undefined, env)
    session.sync(spec, e1)
    const outcome = await session.runActions([
      { type: 'openE1Ube', ubeId: 'R42565', version: 'ZJDE0001', syncRecent: true },
    ])
    expect(outcome).toBe('halted')
    expect(runUbe).toHaveBeenCalledTimes(1)
    expect(session.snapshot.notice?.status).toBe('unknown')
    expect(session.snapshot.notice?.headline).not.toContain('preview')
    expect(session.snapshot.notice?.guidance).toMatch(/Submitted Jobs \(WSJ\)/i)
    session.dispose()
  })

  it('completes without downloading PDF when downloadPdf is false and preserves running status when a later poll fails', async () => {
    const spec = buildUbeSpec()

    // downloadPdf: false -> polls W -> D, never calls /report/download.ais
    {
      const { env } = createFastStrictEnv('ube-no-pdf')
      let pollCalls = 0
      let downloadCalls = 0
      const e1: EnterpriseOne = {
        user: { userId: 'OP01', environment: 'JPD920' },
        client: {
          invoke: vi.fn(async () => ({})),
          callAISService: vi.fn(async (service: string) => {
            if (service === REPORT_EXECUTE_SERVICE) {
              return { jobNumber: '77005', executionServer: 'ENT01' }
            }
            if (service === DATA_SERVICE) {
              pollCalls += 1
              return f986110Reply('77005', pollCalls === 1 ? 'W' : 'D', 'ENT01')
            }
            if (service === REPORT_DOWNLOAD_SERVICE) {
              downloadCalls += 1
            }
            return {}
          }),
        },
      }
      const session = new StackSession(() => undefined, env)
      session.sync(spec, e1)
      const outcome = await session.runActions([
        {
          type: 'runUbe',
          reportName: 'R42565',
          reportVersion: 'ZJDE0001',
          label: 'Print Invoices',
          targetStateKey: 'ubeJob',
          downloadPdf: false,
        },
      ])
      expect(outcome).toBe('completed')
      expect(pollCalls).toBe(2)
      expect(downloadCalls).toBe(0)
      expect(session.snapshot.state['ubeJob']).toMatchObject({
        jobNumber: '77005',
        status: 'completed',
      })
      expect(session.snapshot.notice?.status).toBe('success')
      expect(session.snapshot.notice?.headline).toBe('Completed Print Invoices')
      session.dispose()
    }

    // Poll 1 observes W, poll 2 throws -> preserves status: 'running' + pollError
    {
      const { env } = createFastStrictEnv('ube-running-then-err')
      let pollCalls = 0
      const e1: EnterpriseOne = {
        user: { userId: 'OP01', environment: 'JPD920' },
        client: {
          invoke: vi.fn(async () => ({})),
          callAISService: vi.fn(async (service: string) => {
            if (service === REPORT_EXECUTE_SERVICE) {
              return { jobNumber: '77006', executionServer: 'ENT01' }
            }
            if (service === DATA_SERVICE) {
              pollCalls += 1
              if (pollCalls === 1) {
                return f986110Reply('77006', 'W', 'ENT01')
              }
              throw new Error('Transient AIS gateway 503')
            }
            return {}
          }),
        },
      }
      const session = new StackSession(() => undefined, env)
      session.sync(spec, e1)
      const outcome = await session.runActions([
        {
          type: 'runUbe',
          reportName: 'R42565',
          reportVersion: 'ZJDE0001',
          label: 'Print Invoices',
          targetStateKey: 'ubeJob',
          downloadPdf: true,
        },
      ])
      expect(outcome).toBe('completed')
      expect(session.snapshot.state['ubeJob']).toMatchObject({
        jobNumber: '77006',
        status: 'running',
        pollError: 'Transient AIS gateway 503',
      })
      expect(session.snapshot.notice?.status).toBe('unknown')
      expect(session.snapshot.notice?.technicalDetail).toBe('Transient AIS gateway 503')
      session.dispose()
    }
  })

  it('aborts in-flight polling cleanly when session switches spec or disposes without polluting new session state', async () => {
    const specA = buildUbeSpec()
    const specB: StackSpec = {
      ...specA,
      meta: { id: 'other-stack', title: 'Other Stack' },
      initialState: { ubeJob: 'UNTOUCHED' },
    }
    const { env } = createFastStrictEnv('ube-epoch-abort')
    let resolvePoll!: (value: unknown) => void
    let downloadCalls = 0

    const e1: EnterpriseOne = {
      user: { userId: 'OP01', environment: 'JPD920' },
      client: {
        invoke: vi.fn(async () => ({})),
        callAISService: vi.fn((service: string) => {
          if (service === REPORT_EXECUTE_SERVICE) {
            return Promise.resolve({ jobNumber: '77007', executionServer: 'ENT01' })
          }
          if (service === DATA_SERVICE) {
            return new Promise((resolve) => {
              resolvePoll = resolve
            })
          }
          if (service === REPORT_DOWNLOAD_SERVICE) {
            downloadCalls += 1
          }
          return Promise.resolve({})
        }),
      },
    }

    const session = new StackSession(() => undefined, env)
    session.sync(specA, e1)
    const runPromise = session.runActions([
      {
        type: 'runUbe',
        reportName: 'R42565',
        reportVersion: 'ZJDE0001',
        targetStateKey: 'ubeJob',
        downloadPdf: true,
      },
    ])

    await vi.waitFor(() => {
      expect(resolvePoll).toBeDefined()
    })
    // Confirm jobNumber was recorded on specA before switching
    expect(session.snapshot.state['ubeJob']).toMatchObject({
      jobNumber: '77007',
      status: 'submitted',
    })

    // Switch session to specB while poll is in flight
    session.sync(specB, e1)
    resolvePoll(f986110Reply('77007', 'D', 'ENT01'))

    const outcome = await runPromise
    expect(outcome).toBe('halted')
    expect(downloadCalls).toBe(0)
    expect(session.snapshot.state['ubeJob']).toBe('UNTOUCHED')
    session.dispose()
  })
})
