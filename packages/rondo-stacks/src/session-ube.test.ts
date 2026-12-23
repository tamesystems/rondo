import { describe, expect, it, vi } from 'vite-plus/test'

import type { EnterpriseOne } from '@tamesystems/rondo-host'

import type { SessionControllerHost } from './session-controller-host.ts'
import { downloadSessionUbePdf, pollSessionUbeJob } from './session-ube.ts'

function hostReplying(reply: unknown) {
  const callAISService = vi.fn(async () => reply)
  const e1: EnterpriseOne = {
    user: { userId: 'OP01', environment: 'JPD920' },
    client: { invoke: vi.fn(async () => ({})), callAISService },
  }
  const host = {
    isDisposed: () => false,
    getEnterpriseOne: () => e1,
    env: { setTimeout: (fn: () => void) => globalThis.setTimeout(fn, 0) },
  } as unknown as SessionControllerHost
  return { host, callAISService }
}

describe('session UBE controller fails closed', () => {
  it.each(['', '   '])('polls nothing for the blank job number "%s"', async (jobNumber) => {
    const { host, callAISService } = hostReplying({})
    expect(await pollSessionUbeJob(host, jobNumber)).toMatchObject({
      kind: 'poll-error',
      latest: undefined,
      error: 'A valid batch job number is required to check job status.',
    })
    expect(callAISService).not.toHaveBeenCalled()
  })

  it('returns a diagnostic, not a preview, for an HTML page served as the PDF', async () => {
    const { host } = hostReplying(new TextEncoder().encode('<html>Error</html>'))
    expect(
      await downloadSessionUbePdf(host, { jobNumber: '42001', executionServer: 'ENT01' }),
    ).toEqual({
      ok: false,
      error: 'EnterpriseOne returned an HTML or XML page instead of the PDF for job 42001.',
    })
  })
})
