import { expect, it, vi } from 'vite-plus/test'
import { OutcomeUnknownError } from '@tamesystems/rondo-host'
import { postSchedulerJobAction } from './debugger-scheduler.ts'
import { assertDebugEnvironment } from './test-suites.ts'

function scheduler(environment: string, body: unknown) {
  const fetch = vi.fn(async () =>
    typeof body === 'string' ? new Response(body) : Response.json(body),
  )
  const session = {
    endpoint: 'https://ais.example.test',
    environment,
    username: 'JDE',
    token: 'test',
    role: '*ALL',
  }
  return { fetch, session }
}

const authoringOnly = { allowNonDevEnvironments: true }
const livePolicy = (environment: string) => ({ allowLiveExecutionEnvironments: [environment] })

it.each(['JPY920', 'JPD920'])(
  'requires explicit live-execution opt-in for debugging in %s',
  (environment) => {
    expect(() => assertDebugEnvironment(environment)).toThrow(/blocked/)
    expect(() => assertDebugEnvironment(environment, authoringOnly)).toThrow(/blocked/)
    expect(() =>
      assertDebugEnvironment(environment, {
        allowLiveExecutionEnvironments: [environment === 'JPD920' ? 'JPY920' : 'JPD920'],
      }),
    ).toThrow(/blocked/)
    expect(() => assertDebugEnvironment(environment, livePolicy(environment))).not.toThrow()
  },
)

it.each(['JPY920', 'JPD920'])(
  'blocks both scheduler actions before sending in %s unless explicitly allowed for live execution',
  async (environment) => {
    const options = scheduler(environment, { success: true })
    for (const action of ['pause', 'resume'] as const) {
      await expect(postSchedulerJobAction(options, 'Job', action)).rejects.toThrow(
        /protected environment/,
      )
      await expect(
        postSchedulerJobAction({ ...options, policy: authoringOnly }, 'Job', action),
      ).rejects.toThrow(/protected environment/)
    }
    expect(options.fetch).not.toHaveBeenCalled()
    await postSchedulerJobAction({ ...options, policy: livePolicy(environment) }, 'Job', 'pause')
    expect(options.fetch).toHaveBeenCalledTimes(1)
  },
)

it('treats missing, mismatched or unreadable acknowledgements as unconfirmed', async () => {
  for (const body of [
    {},
    'not JSON',
    null,
    { jobName: 'Job' },
    { started: true },
    { status: 'SCHEDULED' },
    { jobName: 'Other', status: 'PAUSED' },
  ]) {
    await expect(
      postSchedulerJobAction(scheduler('JDV920', body), 'Job', 'pause'),
    ).rejects.toBeInstanceOf(OutcomeUnknownError)
  }
})

it('rejects application errors even with positive signals', async () => {
  for (const body of [
    { error: 'denied' },
    { status: 'ERROR' },
    { success: false },
    { error: 'denied', stopped: true },
    { status: 'ERROR', success: true },
    { status: 'OK', success: false },
    { errorMessage: 'Denied', status: 'SUCCESS' },
    { jde__status: 'ERROR', status: 'SUCCESS' },
    { errors: ['Denied'], success: true },
  ]) {
    await expect(
      postSchedulerJobAction(scheduler('JDV920', body), 'Job', 'pause'),
    ).rejects.toThrow()
  }
})

it('accepts explicit success and action-specific acknowledgements', async () => {
  for (const body of [
    { status: 'SUCCESS' },
    { status: 'OK' },
    { success: true },
    { stopped: true },
    { status: 'STOPPED' },
    { jobName: 'Job', status: 'PAUSED' },
  ]) {
    await postSchedulerJobAction(scheduler('JDV920', body), 'Job', 'pause')
  }
  for (const body of [
    { started: true },
    { status: 'STARTED' },
    { status: 'SCHEDULED' },
    { job: { jobName: 'Job', status: 'SCHEDULED' } },
  ]) {
    await postSchedulerJobAction(scheduler('JDV920', body), 'Job', 'resume')
  }
})
