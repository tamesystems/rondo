import { describe, expect, it } from 'vite-plus/test'

import { readHostOperatingContext } from './host-context.ts'

describe('readHostOperatingContext', () => {
  it('parses host-owned operating context from the JAS user profile', () => {
    const host = {
      getUserInfo: () => ({
        userId: 'OP1',
        branchPlant: 'M30',
        employeeId: '00421',
        workCenter: 'DOCK-A',
        entitlements: ['RECEIVING'],
        authorizedBranches: [{ code: 'M30', label: 'Plant 30' }, { code: 'M40' }],
      }),
    }
    expect(readHostOperatingContext(host)).toEqual({
      branchPlant: 'M30',
      employeeId: '00421',
      workCenter: 'DOCK-A',
      entitlements: ['RECEIVING'],
      authorizedBranches: [{ code: 'M30', label: 'Plant 30' }, { code: 'M40' }],
    })
  })

  it('rejects malformed or throwing host context without crashing', () => {
    expect(readHostOperatingContext({})).toBeUndefined()
    expect(
      readHostOperatingContext({
        getUserInfo: () => ({ branchPlant: 42, authorizedBranches: 'M40' }),
      }),
    ).toBeUndefined()
    expect(
      readHostOperatingContext({ getUserInfo: () => ({ entitlements: ['OK', 1] }) }),
    ).toBeUndefined()
    expect(
      readHostOperatingContext({
        getUserInfo: () => {
          throw new Error('host unavailable')
        },
      }),
    ).toBeUndefined()
  })

  it('reads an optional nested operatingContext record', () => {
    expect(
      readHostOperatingContext({
        getUserInfo: () => ({
          userId: 'OP1',
          operatingContext: { branchPlant: 'M40', authorizedBranches: [{ code: 'M40' }] },
        }),
      }),
    ).toEqual({ branchPlant: 'M40', authorizedBranches: [{ code: 'M40' }] })
  })
})
